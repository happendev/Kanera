import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import type { BoardExportArchive } from "@kanera/shared/dto";
import { expandCardCustomFieldValue } from "@kanera/shared/events";
import { DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS } from "@kanera/shared/workspace-defaults";
import { boardMembers, boards, cardAssignees, cardAttachments, cardChecklistItems, cardChecklists, cardCustomFieldValues, cardLabelAssignments, cardLabels, cardWatchers, cards, clients, commentReactions, comments, customFields, lists, planActions, workspaceMembers, workspaces, activityEvents, eventOutbox } from "@kanera/shared/schema";
import { and, asc, eq, isNull, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import type { BoardCardSummaryResponse, BoardResponse, WorkspaceResponse } from "../../test/boards-fixtures.js";
import type { BoardTileSummary } from "@kanera/shared/dto";
import { randomUUID } from "node:crypto";
import { addDays, localDateInTimezone } from "../../lib/due-date.js";

type CustomFieldValuesResponse = {
  customFieldValues: { cardId: string; fieldId: string; valueText: string | null }[];
};

void test("standalone boards enforce one board, mirror renames, support guests, and delete their hidden workspace", async () => {
  const app = await buildIntegrationServer();
  const { user: owner, auth: ownerAuth } = await signupOwner(app, { orgName: "Standalone Board Host", email: "standalone-board-owner@example.com", displayName: "Owner" });
  const [organisationAdmin] = await insertTestUsers(db, {
      clientId: owner.clientId,
      email: "standalone-org-admin@example.com",
      passwordHash: "hash",
      displayName: "Organisation Admin",
      clientRole: "admin",
    })
    .returning();
  assert.ok(organisationAdmin);
  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: ownerAuth,
    payload: {
      kind: "board",
      name: "Standalone",
      initialBoard: { name: "Standalone" },
      lists: [{ name: "Todo" }, { name: "Done" }],
    },
  });
  assert.equal(created.statusCode, 201);
  const standalone = created.json<{ id: string; initialBoard: { id: string } }>();

  const inheritedAdmins = await app.inject({
    method: "GET",
    url: `/boards/${standalone.initialBoard.id}/members`,
    headers: ownerAuth,
  });
  assert.equal(inheritedAdmins.statusCode, 200);
  const inheritedAdminRows = inheritedAdmins.json<Array<{ userId: string; role: string; pinned: boolean }>>();
  assert.deepEqual(
    inheritedAdminRows
      .filter((member) => member.userId === owner.id || member.userId === organisationAdmin.id)
      .map((member) => ({ userId: member.userId, role: member.role, pinned: member.pinned }))
      .sort((a, b) => a.userId.localeCompare(b.userId)),
    [owner.id, organisationAdmin.id]
      .sort((a, b) => a.localeCompare(b))
      .map((userId) => ({ userId, role: "editor", pinned: true })),
    "standalone boards materialize every organisation owner/admin as a pinned editor",
  );

  const [organisationMember] = await insertTestUsers(db, {
      clientId: owner.clientId,
      email: "standalone-org-member@example.com",
      passwordHash: "hash",
      displayName: "Organisation Member",
      clientRole: "member",
    })
    .returning();
  assert.ok(organisationMember);
  const candidates = await app.inject({
    method: "GET",
    url: `/boards/${standalone.initialBoard.id}/member-candidates`,
    headers: ownerAuth,
  });
  assert.equal(candidates.statusCode, 200);
  const candidateBody = candidates.json<{ scope: string; members: { userId: string }[] }>();
  assert.equal(candidateBody.scope, "organisation");
  assert.ok(candidateBody.members.some((member) => member.userId === organisationMember.id));
  assert.ok(!candidateBody.members.some((member) => member.userId === organisationAdmin.id));

  const redundantAdminAdd = await app.inject({
    method: "POST",
    url: `/boards/${standalone.initialBoard.id}/members`,
    headers: ownerAuth,
    payload: { userId: organisationAdmin.id, role: "observer" },
  });
  assert.equal(redundantAdminAdd.statusCode, 400);

  const removeInheritedAdmin = await app.inject({
    method: "DELETE",
    url: `/boards/${standalone.initialBoard.id}/members/${organisationAdmin.id}`,
    headers: ownerAuth,
  });
  assert.equal(removeInheritedAdmin.statusCode, 400);

  const addedOrganisationMember = await app.inject({
    method: "POST",
    url: `/boards/${standalone.initialBoard.id}/members`,
    headers: ownerAuth,
    payload: { userId: organisationMember.id, role: "editor" },
  });
  assert.equal(addedOrganisationMember.statusCode, 201);
  assert.equal(
    await db.$count(workspaceMembers, and(eq(workspaceMembers.workspaceId, standalone.id), eq(workspaceMembers.userId, organisationMember.id))),
    1,
    "standalone board permission materializes the hidden membership needed for home discovery",
  );
  const organisationMemberAuth = {
    authorization: `Bearer ${app.jwt.sign({ sub: organisationMember.id, cid: owner.clientId, role: "member" })}`,
  };
  const organisationMemberHome = await app.inject({ method: "GET", url: "/home/boards", headers: organisationMemberAuth });
  assert.equal(organisationMemberHome.statusCode, 200);
  const organisationMemberGroup = organisationMemberHome
    .json<{ groups: { workspace: { id: string; kind: string }; boards: { id: string; viewerRole: string }[] }[] }>()
    .groups.find((group) => group.workspace.id === standalone.id);
  assert.ok(organisationMemberGroup);
  assert.equal(organisationMemberGroup.workspace.kind, "board");
  assert.deepEqual(organisationMemberGroup.boards.map((board) => board.id), [standalone.initialBoard.id]);
  assert.equal(organisationMemberGroup.boards[0]?.viewerRole, "editor");
  const organisationMemberMe = await app.inject({ method: "GET", url: "/me", headers: organisationMemberAuth });
  assert.equal(organisationMemberMe.statusCode, 200);
  assert.equal(organisationMemberMe.json<{ hasWorkspace: boolean }>().hasWorkspace, false);

  const secondBoard = await app.inject({
    method: "POST",
    url: `/workspaces/${standalone.id}/boards`,
    headers: ownerAuth,
    payload: { name: "Not allowed" },
  });
  assert.equal(secondBoard.statusCode, 400);
  assert.match(secondBoard.json<{ message: string }>().message, /standalone/i);
  // MCP branches on this tag, since the message is localised.
  assert.equal(secondBoard.json<{ reason?: string }>().reason, "standalone_workspace");
  for (const directory of ["boards", "members"]) {
    const standardOnly = await app.inject({ method: "GET", url: `/workspaces/${standalone.id}/${directory}?standardOnly=true`, headers: ownerAuth });
    assert.equal(standardOnly.statusCode, 400, directory);
    assert.equal(standardOnly.json<{ reason?: string }>().reason, "standalone_workspace", directory);
  }

  const lightweight = await app.inject({ method: "GET", url: `/boards/${standalone.initialBoard.id}`, headers: ownerAuth });
  assert.equal(lightweight.statusCode, 200);
  assert.equal(lightweight.json<{ workspaceId: string }>().workspaceId, standalone.id);

  const renamed = await app.inject({
    method: "PATCH",
    url: `/boards/${standalone.initialBoard.id}`,
    headers: ownerAuth,
    payload: { name: "Renamed from board", icon: "flag", iconColor: "orange" },
  });
  assert.equal(renamed.statusCode, 200);
  const [mirroredWorkspace] = await db
    .select({ name: workspaces.name, icon: workspaces.icon, accentColor: workspaces.accentColor })
    .from(workspaces)
    .where(eq(workspaces.id, standalone.id))
    .limit(1);
  assert.equal(mirroredWorkspace?.name, "Renamed from board");
  assert.equal(mirroredWorkspace?.icon, "flag");
  assert.equal(mirroredWorkspace?.accentColor, "orange");

  const importForm = new FormData();
  importForm.append("file", new Blob([JSON.stringify({
    id: "trello-board",
    name: "Standalone import",
    lists: [{ id: "trello-list", name: "Todo", closed: false, pos: 1000 }],
    cards: [],
  })], { type: "application/json" }), "trello.json");
  const importAnalyzed = await app.inject({
    method: "POST",
    url: `/workspaces/${standalone.id}/imports/trello/analyze`,
    headers: ownerAuth,
    payload: importForm,
  });
  assert.equal(importAnalyzed.statusCode, 201);

  const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Standalone Guest Org", email: "standalone-board-guest@example.com", displayName: "Guest" });
  await db.insert(boardMembers).values({ boardId: standalone.initialBoard.id, userId: guest.id, role: "editor" });

  const guestOpen = await app.inject({
    method: "POST",
    url: `/boards/${standalone.initialBoard.id}/open`,
    headers: { authorization: `Bearer ${guestToken}` },
    payload: {},
  });
  assert.equal(guestOpen.statusCode, 200);
  assert.equal(guestOpen.json<{ workspaceKind: string }>().workspaceKind, "board");
  const guestHome = await app.inject({ method: "GET", url: "/home/boards", headers: { authorization: `Bearer ${guestToken}` } });
  assert.equal(guestHome.statusCode, 200);
  const guestGroup = guestHome.json<{ guestGroups: { workspace: { id: string; kind: string }; boards: { id: string; viewerRole: string }[] }[] }>()
    .guestGroups.find((group) => group.workspace.id === standalone.id);
  assert.ok(guestGroup);
  assert.equal(guestGroup.workspace.kind, "board");
  assert.deepEqual(guestGroup.boards.map((board) => board.id), [standalone.initialBoard.id]);
  assert.equal(guestGroup.boards[0]?.viewerRole, "editor");

  const removedOrganisationMember = await app.inject({
    method: "DELETE",
    url: `/boards/${standalone.initialBoard.id}/members/${organisationMember.id}`,
    headers: ownerAuth,
  });
  assert.equal(removedOrganisationMember.statusCode, 204);
  assert.equal(
    await db.$count(workspaceMembers, and(eq(workspaceMembers.workspaceId, standalone.id), eq(workspaceMembers.userId, organisationMember.id))),
    0,
    "removing standalone board permission removes its hidden membership",
  );

  const deleted = await app.inject({ method: "DELETE", url: `/boards/${standalone.initialBoard.id}`, headers: ownerAuth });
  assert.equal(deleted.statusCode, 204);
  assert.equal(await db.$count(boards, eq(boards.id, standalone.initialBoard.id)), 0);
  assert.equal(await db.$count(workspaces, eq(workspaces.id, standalone.id)), 0);
});

void test("board payload enriches card summaries from the card summary view", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  const [card] = await db
    .insert(cards)
    .values({
      listId: list!.id,
      boardId: board!.id,
      title: "Hydrate board",
      description: "Detailed task",
      position: "1000.0000000000",
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "morning",
      createdById: user.id,
    })
    .returning();
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: workspace.id, name: "Blocked", color: "rose", position: "1000.0000000000" })
    .returning();
  const [field] = await db
    .insert(customFields)
    .values({ workspaceId: workspace.id, name: "Priority", type: "text", position: "1000.0000000000" })
    .returning();
  await db.insert(cardAssignees).values({ cardId: card!.id, userId: user.id });
  await db.insert(cardLabelAssignments).values({ cardId: card!.id, labelId: label!.id });
  await db.insert(cardCustomFieldValues).values({ cardId: card!.id, fieldId: field!.id, valueText: "High" });
  await db.insert(comments).values({ cardId: card!.id, authorId: user.id, body: "Heads up" });
  const [checklist] = await db.insert(cardChecklists).values({ cardId: card!.id, title: "Steps", position: "1000.0000000000" }).returning();
  assert.ok(checklist);
  await db.insert(cardChecklistItems).values({ checklistId: checklist.id, text: "Done", position: "1000.0000000000", completedAt: new Date("2026-05-23T10:00:00.000Z"), completedById: user.id });
  await db.insert(cardChecklistItems).values({ checklistId: checklist.id, text: "Todo", position: "2000.0000000000" });
  const [cover] = await db
    .insert(cardAttachments)
    .values({
      cardId: card!.id,
      clientId: user.clientId,
      uploadedById: user.id,
      fileName: "cover.png",
      mimeType: "image/png",
      byteSize: 1234,
      fileKey: "covers/cover.png",
      url: "/media/covers/cover.png",
      coverImageFileKey: "covers/cover-small.png",
      coverImageUrl: "/media/covers/cover-small.png",
    })
    .returning();
  await db.update(cards).set({ coverAttachmentId: cover!.id }).where(eq(cards.id, card!.id));

  const res = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(res.statusCode, 200);
  const body = res.json<BoardResponse>();
  // Organisation owners/admins have board-management rights across every workspace in their org,
  // even when their authority is implicit rather than a workspace_members row.
  assert.equal(body.viewerIsWorkspaceAdmin, true);
  assert.ok(body.workspaceCardKeyPrefixes?.includes(card!.key.split("-")[0]!));
  const enriched = body.cards.find((c) => c.id === card!.id);
  assert.ok(enriched);
  assert.equal(enriched.organisationKey, card!.organisationKey);
  assert.equal(enriched.key, card!.key);
  assert.deepEqual(enriched.labelIds, [label!.id]);
  assert.deepEqual(enriched.assigneeIds, [user.id]);
  assert.equal(enriched.customFieldValues.length, 1);
  const fieldValue = enriched.customFieldValues[0];
  assert.ok(fieldValue);
  assert.equal(fieldValue.fieldId, field!.id);
  assert.equal(fieldValue.valueText, "High");
  assert.equal(enriched.commentCount, 1);
  assert.equal(enriched.attachmentCount, 1);
  assert.equal(enriched.checklistDoneCount, 1);
  assert.equal(enriched.checklistTotalCount, 2);
  assert.equal(enriched.hasDescription, true);
  assert.equal(enriched.dueDateLocalDate, "2026-05-20");
  assert.equal(enriched.dueDateSlot, "morning");
  assert.equal(typeof enriched.coverUrl, "string");
  assert.ok(enriched.coverUrl);
  assert.ok(enriched.coverUrl.length > 0);

  const lightweightGet = await app.inject({
    method: "GET",
    url: `/boards/${board!.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(lightweightGet.statusCode, 200);
  assert.equal(lightweightGet.json<{ id: string }>().id, board!.id);

  const oldVisit = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/visit`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(oldVisit.statusCode, 404);
});

void test("deleting a live free-plan board reactivates the oldest downgrade-archived board", async () => {
  const previous = {
    mode: env.KANERA_DEPLOYMENT_MODE,
    maxBoards: env.HOSTED_FREE_MAX_BOARDS,
  };
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.HOSTED_FREE_MAX_BOARDS = 2;
  try {
    const app = await buildIntegrationServer();
    const { accessToken, user } = await signupOwner(app, { orgName: "Board Restore Org", email: "board-restore-owner@example.com", displayName: "Owner" });
    await db.update(clients).set({ plan: "free", billingStatus: "none" }).where(eq(clients.id, user.clientId));

    const wsCreated = await app.inject({
      method: "POST",
      url: "/workspaces",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { name: "Delivery" },
    });
    assert.equal(wsCreated.statusCode, 201);
    const workspace = wsCreated.json<WorkspaceResponse>();

    const [liveA, liveB, archivedA, archivedB] = await db.insert(boards).values([
      { workspaceId: workspace.id, name: "Live A", position: "1000.0000000000", createdAt: new Date("2026-01-01T00:00:00.000Z") },
      { workspaceId: workspace.id, name: "Live B", position: "2000.0000000000", createdAt: new Date("2026-01-02T00:00:00.000Z") },
      { workspaceId: workspace.id, name: "Archived A", position: "3000.0000000000", archivedAt: new Date("2026-01-10T00:00:00.000Z"), createdAt: new Date("2026-01-03T00:00:00.000Z") },
      { workspaceId: workspace.id, name: "Archived B", position: "4000.0000000000", archivedAt: new Date("2026-01-11T00:00:00.000Z"), createdAt: new Date("2026-01-04T00:00:00.000Z") },
    ]).returning();
    await db.insert(planActions).values([
      { clientId: user.clientId, kind: "board_archived", payload: { boardId: archivedA!.id } },
      { clientId: user.clientId, kind: "board_archived", payload: { boardId: archivedB!.id } },
    ]);

    const blockedOpen = await app.inject({
      method: "POST",
      url: `/boards/${archivedA!.id}/open`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    assert.equal(blockedOpen.statusCode, 404);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/boards/${liveA!.id}`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(deleted.statusCode, 204);

    const [restored] = await db.select({ archivedAt: boards.archivedAt }).from(boards).where(eq(boards.id, archivedA!.id)).limit(1);
    const [stillArchived] = await db.select({ archivedAt: boards.archivedAt }).from(boards).where(eq(boards.id, archivedB!.id)).limit(1);
    assert.equal(restored?.archivedAt, null, "oldest archived board is reactivated into the freed slot");
    assert.notEqual(stillArchived?.archivedAt, null, "only one board is restored because only one slot was freed");
    assert.equal(await db.$count(planActions, and(eq(planActions.clientId, user.clientId), eq(planActions.kind, "board_archived"))), 1);
    assert.equal(await db.$count(boards, and(eq(boards.workspaceId, workspace.id), isNull(boards.archivedAt))), 2);

    const reopened = await app.inject({
      method: "POST",
      url: `/boards/${archivedA!.id}/open`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    assert.equal(reopened.statusCode, 200);
    assert.equal(reopened.json<{ board: { id: string } }>().board.id, archivedA!.id);
    assert.ok(liveB);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previous.mode;
    env.HOSTED_FREE_MAX_BOARDS = previous.maxBoards;
  }
});

void test("board open omits non-showOnCard custom-field values, which load from the dedicated endpoint", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Hidden CF", email: "hidden-cf-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  const [card] = await db
    .insert(cards)
    .values({ listId: list!.id, boardId: board!.id, title: "Hidden field card", position: "1000.0000000000", createdById: user.id })
    .returning();
  // One field shown on cards, one hidden. Only the shown value belongs in the open payload.
  const [shownField] = await db
    .insert(customFields)
    .values({ workspaceId: workspace.id, name: "Priority", type: "text", position: "1000.0000000000", showOnCard: true })
    .returning();
  const [hiddenField] = await db
    .insert(customFields)
    .values({ workspaceId: workspace.id, name: "Internal", type: "text", position: "2000.0000000000", showOnCard: false })
    .returning();
  await db.insert(cardCustomFieldValues).values({ cardId: card!.id, fieldId: shownField!.id, valueText: "High" });
  await db.insert(cardCustomFieldValues).values({ cardId: card!.id, fieldId: hiddenField!.id, valueText: "Secret" });
  const [unselectedCard] = await db
    .insert(cards)
    .values({ listId: list!.id, boardId: board!.id, title: "Unselected card", position: "2000.0000000000", createdById: user.id })
    .returning();
  await db.insert(cardCustomFieldValues).values({ cardId: unselectedCard!.id, fieldId: hiddenField!.id, valueText: "Do not return" });

  const open = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(open.statusCode, 200);
  const body = open.json<BoardResponse>();
  assert.equal(body.customFieldValuesComplete, false);
  const enriched = body.cards.find((c) => c.id === card!.id);
  assert.ok(enriched);
  assert.equal(enriched.customFieldValues!.length, 1);
  assert.equal(enriched.customFieldValues![0]!.fieldId, shownField!.id);
  // Default/null fields are stripped from the compacted open payload.
  assert.equal("archivedAt" in enriched, false);
  assert.equal("dueDateLocalDate" in enriched, false);
  assert.equal("coverUrl" in enriched, false);

  // The full set, including the hidden field, comes from the on-demand endpoint.
  const full = await app.inject({
    method: "GET",
    url: `/boards/${board!.id}/custom-field-values`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(full.statusCode, 200);
  const fullBody = full.json<CustomFieldValuesResponse>();
  const hiddenValue = fullBody.customFieldValues.find((v) => v.fieldId === hiddenField!.id);
  assert.ok(hiddenValue);
  assert.equal(hiddenValue.valueText, "Secret");
  assert.equal(fullBody.customFieldValues.filter((v) => v.cardId === card!.id).length, 2);

  const selected = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/custom-field-values/query`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { cardIds: [card!.id] },
  });
  assert.equal(selected.statusCode, 200);
  const selectedBody = selected.json<CustomFieldValuesResponse>();
  assert.equal(selectedBody.customFieldValues.length, 2);
  assert.ok(selectedBody.customFieldValues.every((value) => value.cardId === card!.id));

  // The board-open projection is narrowed in SQL; other summary consumers must still get every
  // value. Exercise the loader directly so a later serializer filter cannot hide a regression.
  const { loadBoardCardSummaries } = await import("../../lib/card-summary.js");
  const options = { boardId: board!.id, includeCompleted: true, includeArchived: false, completedCardsActiveDays: 7 };
  const [completeRows, shownRows, compactRows] = await Promise.all([
    loadBoardCardSummaries(options),
    loadBoardCardSummaries({ ...options, shownCustomFieldsOnly: true }),
    loadBoardCardSummaries({ ...options, projection: "board-open" }),
  ]);
  assert.equal(completeRows.find((row) => row.id === card!.id)!.customFieldValues.length, 2);
  assert.deepEqual(shownRows.find((row) => row.id === card!.id)!.customFieldValues.map((value) => value.fieldId), [shownField!.id]);
  const shownValues = shownRows.find((row) => row.id === card!.id)!.customFieldValues;
  const compactValues = compactRows.find((row) => row.id === card!.id)!.customFieldValues;
  assert.equal(shownValues[0]!.valueNumber, null, "full summaries retain nullable properties");
  assert.equal("valueNumber" in compactValues[0]!, false, "board-open SQL omits nulls before driver decoding");
  assert.deepEqual(compactValues.map(expandCardCustomFieldValue), shownValues);
  assert.equal("coverFileKey" in compactRows[0]!, false, "summary SQL omits unused storage keys");
  await db.update(customFields).set({ archivedAt: new Date() }).where(eq(customFields.id, shownField!.id));
  const archivedRows = await loadBoardCardSummaries({ ...options, shownCustomFieldsOnly: true });
  assert.ok(archivedRows.every((row) => row.customFieldValues.length === 0));
});

void test("board export returns a complete all-card archive with signed attachments", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Export", email: "export-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [archivedList] = await db.insert(lists).values({ workspaceId: workspace.id, name: "Archived list", position: "2000.0000000000", archivedAt: new Date() }).returning();
  assert.ok(archivedList);
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" }).returning();
  assert.ok(board);
  const [activeCard] = await db.insert(cards).values({ listId: list!.id, boardId: board.id, title: "Active", description: "Details", position: "1000.0000000000", createdById: user.id }).returning();
  const [completedCard] = await db.insert(cards).values({ listId: list!.id, boardId: board.id, title: "Completed", position: "2000.0000000000", completedAt: new Date("2026-05-22T10:00:00.000Z"), createdById: user.id }).returning();
  const [archivedCard] = await db.insert(cards).values({ listId: archivedList.id, boardId: board.id, title: "Archived", position: "3000.0000000000", archivedAt: new Date("2026-05-22T11:00:00.000Z"), createdById: user.id }).returning();
  assert.ok(activeCard);
  assert.ok(completedCard);
  assert.ok(archivedCard);
  const [label] = await db.insert(cardLabels).values({ workspaceId: workspace.id, name: "Blocked", color: "rose", position: "1000.0000000000" }).returning();
  const [field] = await db.insert(customFields).values({ workspaceId: workspace.id, name: "Hours", type: "number", position: "1000.0000000000", showOnCard: false }).returning();
  assert.ok(label);
  assert.ok(field);
  await db.insert(cardAssignees).values({ cardId: activeCard.id, userId: user.id });
  await db.insert(cardLabelAssignments).values({ cardId: activeCard.id, labelId: label.id });
  await db.insert(cardCustomFieldValues).values({ cardId: activeCard.id, fieldId: field.id, valueNumber: "4.5" });
  const [checklist] = await db.insert(cardChecklists).values({ cardId: activeCard.id, title: "Steps", position: "1000.0000000000" }).returning();
  assert.ok(checklist);
  await db.insert(cardChecklistItems).values({ checklistId: checklist.id, text: "Review", position: "1000.0000000000", completedAt: new Date("2026-05-23T10:00:00.000Z"), completedById: user.id });
  const [comment] = await db.insert(comments).values({ cardId: activeCard.id, authorId: user.id, body: "Looks good" }).returning();
  assert.ok(comment);
  await db.insert(commentReactions).values({ commentId: comment.id, userId: user.id, reactionType: "thumbs_up" });
  await db.insert(cardWatchers).values({ cardId: activeCard.id, userId: user.id });
  await db.insert(cardAttachments).values({
    cardId: activeCard.id,
    clientId: user.clientId,
    uploadedById: user.id,
    fileName: "proof.png",
    mimeType: "image/png",
    byteSize: 42,
    fileKey: "cards/proof.png",
    url: "/api/media/cards/proof.png",
    thumbnailFileKey: "cards/proof_thumb.jpg",
    thumbnailUrl: "/api/media/cards/proof_thumb.jpg",
    coverImageFileKey: "cards/proof_cover.jpg",
    coverImageUrl: "/api/media/cards/proof_cover.jpg",
  });

  const res = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/export`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json<BoardExportArchive>();
  assert.equal(body.format, "kanera.board.export");
  assert.deepEqual(new Set(body.cards.map((card) => card.id)), new Set([activeCard.id, completedCard.id, archivedCard.id]));
  assert.ok(body.lists.some((row) => row.id === archivedList.id));
  assert.equal(body.cardAssignees.length, 1);
  assert.equal(body.cardLabelAssignments.length, 1);
  assert.equal(body.cardCustomFieldValues[0]?.valueNumber, "4.5");
  assert.equal(body.checklists[0]?.items.length, 1);
  assert.equal(body.comments[0]?.body, "Looks good");
  assert.equal(body.commentReactions[0]?.reactionType, "thumbs_up");
  assert.equal(body.cardWatchers[0]?.userId, user.id);
  assert.equal(body.attachments.length, 1);
  assert.match(body.attachments[0]!.url, /^https?:\/\/.+\/api\/media\/.+\?t=.+&e=\d+&fn=proof\.png$/);
  assert.match(body.attachments[0]!.thumbnailUrl ?? "", /^https?:\/\/.+\/api\/media\/.+\?t=.+&e=\d+$/);
  assert.match(body.attachments[0]!.coverImageUrl ?? "", /^https?:\/\/.+\/api\/media\/.+\?t=.+&e=\d+$/);
});

void test("recent completed cards stay in board payloads while older completed cards require explicit include", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Complete", email: "complete-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  const [card] = await db
    .insert(cards)
    .values({
      listId: list!.id,
      boardId: board!.id,
      title: "Finish me",
      position: "1000.0000000000",
      createdById: user.id,
    })
    .returning();

  const completed = await app.inject({
    method: "PATCH",
    url: `/cards/${card!.id}/completion`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);
  assert.ok(completed.json<{ completedAt: string | null }>().completedAt);

  const defaultRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(defaultRes.statusCode, 200);
  assert.equal(defaultRes.json<BoardResponse>().cards.some((c) => c.id === card!.id), true);

  await db.update(cards).set({ completedAt: new Date("2026-01-01T10:00:00.000Z") }).where(eq(cards.id, card!.id));

  const oldDefaultRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(oldDefaultRes.statusCode, 200);
  assert.equal(oldDefaultRes.json<BoardResponse>().cards.some((c) => c.id === card!.id), false);

  const includeRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open?includeCompleted=true`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(includeRes.statusCode, 200);
  const included = includeRes.json<BoardResponse>().cards.find((c) => c.id === card!.id);
  assert.ok(included);
  assert.ok(included.completedAt);

  const withoutCardsRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open?includeCards=false`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(withoutCardsRes.statusCode, 200);
  assert.equal(Object.hasOwn(withoutCardsRes.json<Record<string, unknown>>(), "cards"), false);

  const [activeCard] = await db
    .insert(cards)
    .values({
      listId: list!.id,
      boardId: board!.id,
      title: "Still active",
      position: "2000.0000000000",
      createdById: user.id,
    })
    .returning();

  const pageRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open?includeCompleted=true&listId=${list!.id}&cardLimit=1&cardOffset=1`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(pageRes.statusCode, 200);
  assert.deepEqual(pageRes.json<BoardResponse>().cards.map((item) => item.id), [activeCard!.id]);

  const rangeRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open?completedFrom=2026-01-01&completedTo=2026-01-01`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(rangeRes.statusCode, 200);
  assert.equal(rangeRes.json<BoardResponse>().cards.some((c) => c.id === card!.id), true);
  assert.equal(rangeRes.json<BoardResponse>().cards.some((c) => c.id === activeCard!.id), true);

  const outsideRangeRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open?completedFrom=2026-01-02&completedTo=2026-01-03`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(outsideRangeRes.statusCode, 200);
  assert.equal(outsideRangeRes.json<BoardResponse>().cards.some((c) => c.id === card!.id), false);
  assert.equal(outsideRangeRes.json<BoardResponse>().cards.some((c) => c.id === activeCard!.id), true);

  await db.update(cards).set({ archivedAt: new Date("2026-01-04T10:00:00.000Z") }).where(eq(cards.id, card!.id));
  const archivedRangeRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open?archived=true&completedFrom=2026-01-01&completedTo=2026-01-01`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(archivedRangeRes.statusCode, 200);
  assert.equal(archivedRangeRes.json<BoardResponse>().cards.some((c) => c.id === card!.id), true);
  assert.equal(archivedRangeRes.json<BoardResponse>().cards.some((c) => c.id === activeCard!.id), false);

  // The archived view (no completed range) must surface every archived card regardless of how
  // long ago it was completed — the completed-age cutoff only governs the active board.
  const archivedNoRangeRes = await app.inject({
    method: "POST",
    url: `/boards/${board!.id}/open?archived=true`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(archivedNoRangeRes.statusCode, 200);
  assert.equal(archivedNoRangeRes.json<BoardResponse>().cards.some((c) => c.id === card!.id), true);
});

void test("board completed cards endpoint filters by date and list, paginates, and excludes archived cards", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "completed-history-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();
  const [todo] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(todo);
  const [done] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Done", position: "2000.0000000000" })
    .returning();
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();

  const completedAt = [
    new Date("2026-05-24T10:00:00.000Z"),
    new Date("2026-05-23T10:00:00.000Z"),
    new Date("2026-04-20T10:00:00.000Z"),
  ];
  const inserted = await db
    .insert(cards)
    .values([
      { listId: todo!.id, boardId: board!.id, title: "Newest", position: "1000.0000000000", completedAt: completedAt[0], createdById: user.id },
      { listId: done!.id, boardId: board!.id, title: "Middle", position: "2000.0000000000", completedAt: completedAt[1], createdById: user.id },
      { listId: todo!.id, boardId: board!.id, title: "Older", position: "3000.0000000000", completedAt: completedAt[2], createdById: user.id },
      { listId: todo!.id, boardId: board!.id, title: "Archived", position: "4000.0000000000", completedAt: completedAt[0], archivedAt: new Date("2026-05-25T10:00:00.000Z"), createdById: user.id },
      { listId: todo!.id, boardId: board!.id, title: "Open", position: "5000.0000000000", createdById: user.id },
    ])
    .returning();

  const firstPage = await app.inject({
    method: "GET",
    url: `/boards/${board!.id}/completed?limit=1`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(firstPage.statusCode, 200);
  const first = firstPage.json<{ cards: BoardCardSummaryResponse[]; nextCursor: string | null; completedCardsActiveDays: number }>();
  assert.deepEqual(first.cards.map((card) => card.id), [inserted[0]!.id]);
  assert.ok(first.nextCursor);

  const secondPage = await app.inject({
    method: "GET",
    url: `/boards/${board!.id}/completed?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(secondPage.statusCode, 200);
  const second = secondPage.json<{ cards: BoardCardSummaryResponse[]; nextCursor: string | null }>();
  assert.deepEqual(second.cards.map((card) => card.id), [inserted[1]!.id, inserted[2]!.id]);
  assert.equal(second.nextCursor, null);

  const filtered = await app.inject({
    method: "GET",
    url: `/boards/${board!.id}/completed?from=2026-05-01T00%3A00%3A00.000Z&to=2026-05-23T23%3A59%3A59.999Z&listId=${done!.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(filtered.statusCode, 200);
  assert.deepEqual(filtered.json<{ cards: BoardCardSummaryResponse[] }>().cards.map((card) => card.id), [inserted[1]!.id]);

  // Every page carries the workspace's completed-card window: the panel explains with it why cards
  // leave the board, and reading a stale or default number there would state the wrong rule.
  assert.equal(first.completedCardsActiveDays, DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS);
  await db.update(workspaces).set({ completedCardsActiveDays: 7 }).where(eq(workspaces.id, workspace.id));
  const afterChange = await app.inject({
    method: "GET",
    url: `/boards/${board!.id}/completed?limit=1`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(afterChange.statusCode, 200);
  assert.equal(afterChange.json<{ completedCardsActiveDays: number }>().completedCardsActiveDays, 7);
});

void test("bulk list completion updates every non-archived card of the invoking board in the workspace list", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Bulk", email: "bulk-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [firstBoard, secondBoard] = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "A", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "B", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(firstBoard);
  assert.ok(secondBoard);
  const [firstCard, secondCard, archivedCard] = await db
    .insert(cards)
    .values([
      { listId: list!.id, boardId: firstBoard.id, title: "One", position: "1000.0000000000", createdById: user.id },
      { listId: list!.id, boardId: secondBoard.id, title: "Two", position: "1000.0000000000", createdById: user.id },
      { listId: list!.id, boardId: firstBoard.id, title: "Old", position: "2000.0000000000", archivedAt: new Date(), createdById: user.id },
    ])
    .returning();
  assert.ok(firstCard);
  assert.ok(secondCard);
  assert.ok(archivedCard);

  const res = await app.inject({
    method: "POST",
    url: `/boards/${firstBoard.id}/lists/${list!.id}/cards/completion`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { completed: true },
  });
  assert.equal(res.statusCode, 200);
  // Lists are workspace-scoped, but a whole-list action acts on the board it was invoked from: a
  // board editor must not complete another board's cards that happen to share the list.
  assert.equal(res.json<{ updated: number }>().updated, 1);

  const rows = await db.select().from(cards);
  assert.ok(rows.find((c) => c.id === firstCard.id)?.completedAt);
  assert.equal(rows.find((c) => c.id === secondCard.id)?.completedAt, null);
  assert.equal(rows.find((c) => c.id === archivedCard.id)?.completedAt, null);
});

void test("bulk moving cards places the batch at the top of the target list", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Bulk Top Lists", email: "bulk-top-list-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [todo] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(todo);
  const [doing] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Doing", position: "2000.0000000000" })
    .returning();
  assert.ok(doing);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [firstCard, secondCard, existingTarget] = await db
    .insert(cards)
    .values([
      { listId: todo.id, boardId: board.id, title: "One", position: "1000.0000000000", createdById: user.id },
      { listId: todo.id, boardId: board.id, title: "Two", position: "2000.0000000000", createdById: user.id },
      { listId: doing.id, boardId: board.id, title: "Already doing", position: "1000.0000000000", createdById: user.id },
    ])
    .returning();
  assert.ok(firstCard);
  assert.ok(secondCard);
  assert.ok(existingTarget);

  const moved = await app.inject({
    method: "POST",
    url: `/lists/${todo.id}/cards/move`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { targetListId: doing.id },
  });
  assert.equal(moved.statusCode, 200);

  const rows = await db
    .select({ id: cards.id })
    .from(cards)
    .where(eq(cards.listId, doing.id))
    .orderBy(asc(cards.position));
  assert.deepEqual(rows.map((row) => row.id), [firstCard.id, secondCard.id, existingTarget.id]);
});

void test("board deletion impact counts active, completed, and archived cards", async () => {
  const app = await buildIntegrationServer();
  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Board Impact", email: "owner-board-impact@example.com" });
  const auth = { authorization: `Bearer ${accessToken}` };
  const workspaceResponse = await app.inject({
    method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" },
  });
  const workspace = workspaceResponse.json<WorkspaceResponse>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  const [board] = await db.insert(boards).values({
    workspaceId: workspace.id, name: "Board", position: "1000.0000000000",
  }).returning();
  assert.ok(list && board);
  await db.insert(cards).values([
    { listId: list.id, boardId: board.id, title: "Active", position: "1000.0000000000", createdById: user.id },
    { listId: list.id, boardId: board.id, title: "Completed", position: "2000.0000000000", createdById: user.id, completedAt: new Date() },
    { listId: list.id, boardId: board.id, title: "Archived", position: "3000.0000000000", createdById: user.id, archivedAt: new Date() },
  ]);

  const impact = await app.inject({ method: "GET", url: `/boards/${board.id}/deletion-impact`, headers: auth });

  assert.equal(impact.statusCode, 200);
  assert.deepEqual(impact.json(), { cardCount: 3 });
});

void test("standalone ordering persists across hidden workspaces and rejects foreign anchors", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { seed: "nav-order" });
  const ids: string[] = [];
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    const response = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth,
      payload: { kind: "board", name, initialBoard: { name }, lists: [{ name: "Todo" }, { name: "Done" }] } });
    assert.equal(response.statusCode, 201, response.body);
    ids.push(response.json<{ initialBoard: { id: string } }>().initialBoard.id);
  }
  const [alpha, beta, gamma] = ids;
  assert.ok(alpha && beta && gamma);
  // Older boards share an identical initial position, which must not make anchor moves ambiguous.
  await db.update(boards).set({ position: "1000" }).where(inArray(boards.id, ids));
  const move = async (id: string, body: object) => app.inject({ method: "POST", url: `/boards/${id}/move`, headers: owner.auth, payload: body });
  const order = async () => (await db.select({ id: boards.id }).from(boards).where(inArray(boards.id, ids)).orderBy(asc(boards.position))).map((row) => row.id);
  const moved = await move(gamma, { beforeBoardId: beta });
  assert.equal(moved.statusCode, 200, moved.body);
  assert.deepEqual(await order(), [alpha, gamma, beta]);
  assert.equal((await move(alpha, { afterBoardId: beta })).statusCode, 200);
  assert.deepEqual(await order(), [gamma, beta, alpha]);
  const createStandard = async (auth: typeof owner.auth) => {
    const response = await app.inject({ method: "POST", url: "/workspaces", headers: auth,
      payload: { name: "Standard", initialBoard: { name: "Standard board" } } });
    assert.equal(response.statusCode, 201, response.body);
    return { boardId: response.json<{ initialBoard: { id: string } }>().initialBoard.id };
  };
  const standard = await createStandard(owner.auth);
  assert.equal((await move(alpha, { afterBoardId: standard.boardId })).statusCode, 400);
  const foreign = await signupOwner(app, { seed: "nav-order-foreign" });
  const other = await createStandard(foreign.auth);
  assert.equal((await move(alpha, { beforeBoardId: other.boardId })).statusCode, 400);
  const forbidden = await app.inject({ method: "POST", url: `/boards/${alpha}/move`, headers: foreign.auth, payload: { beforeBoardId: beta } });
  assert.ok([403, 404].includes(forbidden.statusCode));
  const [member] = await insertTestUsers(db, { clientId: owner.user.clientId, email: "nav-member@example.com",
    passwordHash: "hash", displayName: "Member", clientRole: "member" }).returning();
  assert.ok(member);
  const memberAuth = { authorization: `Bearer ${app.jwt.sign({ sub: member.id, cid: owner.user.clientId, role: "member" })}` };
  const denied = await app.inject({ method: "POST", url: `/boards/${alpha}/move`, headers: memberAuth, payload: { beforeBoardId: beta } });
  assert.equal(denied.statusCode, 403);
  const activity = await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, gamma), eq(activityEvents.action, "moved")));
  assert.equal(activity.length, 1);
  const outbox = await db.select().from(eventOutbox);
  assert.ok(outbox.some((row) => JSON.stringify(row).includes('board:moved') && JSON.stringify(row).includes(gamma)));
  await app.close();
});

let position = 0;
async function addCard(fields: { boardId: string; listId: string; title: string; createdById: string; dueDateLocalDate?: string; completedAt?: Date; archivedAt?: Date; assigneeId?: string }) {
  position += 1;
  const [card] = await db.insert(cards).values({
    boardId: fields.boardId,
    listId: fields.listId,
    title: fields.title,
    position: `${position * 1000}.0000000000`,
    createdById: fields.createdById,
    dueDateLocalDate: fields.dueDateLocalDate,
    dueDateSlot: fields.dueDateLocalDate ? "anyTime" : undefined,
    dueDateTimezone: fields.dueDateLocalDate ? "UTC" : undefined,
    completedAt: fields.completedAt,
    archivedAt: fields.archivedAt,
  }).returning();
  if (fields.assigneeId) await db.insert(cardAssignees).values({ cardId: card!.id, userId: fields.assigneeId });
  return card!;
}

async function addChecklist(cardId: string, items: Array<{ text: string; done?: boolean }>) {
  const [checklist] = await db.insert(cardChecklists).values({ cardId, title: "Steps", position: "1000.0000000000" }).returning();
  await db.insert(cardChecklistItems).values(items.map((item, index) => ({
    checklistId: checklist!.id,
    text: item.text,
    position: `${(index + 1) * 1000}.0000000000`,
    completedAt: item.done ? new Date() : undefined,
  })));
}

void test("tile summaries count the Portfolio's cards per board and honour the assigned-items restriction", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { seed: "tile-summaries" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Tiles" } });
  assert.equal(created.statusCode, 201);
  const workspaceId = created.json<{ id: string }>().id;
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspaceId)).orderBy(asc(lists.position)).limit(1);
  assert.ok(list);
  const [mainBoard, emptyBoard] = await db.insert(boards).values([
    { workspaceId, name: "Main", position: "1000.0000000000" },
    { workspaceId, name: "Empty", position: "2000.0000000000" },
  ]).returning();
  const workspace = { boardId: mainBoard!.id, listId: list.id };
  const [teammate, restricted] = await insertTestUsers(db, [
    { clientId: owner.user.clientId, email: "teammate-tile-summaries@example.com", passwordHash: "x", displayName: "Teammate", clientRole: "member" },
    { clientId: owner.user.clientId, email: "restricted-tile-summaries@example.com", passwordHash: "x", displayName: "Restricted", clientRole: "member" },
  ]).returning();
  await db.insert(boardMembers).values([
    { boardId: workspace.boardId, userId: teammate!.id, role: "editor" },
    { boardId: workspace.boardId, userId: restricted!.id, role: "observer", assignedItemsOnly: true },
  ]);

  const today = localDateInTimezone(new Date(), "UTC");
  const base = { boardId: workspace.boardId, listId: workspace.listId, createdById: owner.user.id };
  await addCard({ ...base, title: "Late", dueDateLocalDate: addDays(today, -1), assigneeId: restricted!.id });
  await addCard({ ...base, title: "Soon", dueDateLocalDate: addDays(today, 3) });
  const later = await addCard({ ...base, title: "Later", dueDateLocalDate: addDays(today, 10) });
  await addChecklist(later.id, [{ text: "Draft", done: true }, { text: "Review" }]);
  await addCard({ ...base, title: "No due date" });
  const done = await addCard({ ...base, title: "Done", completedAt: new Date() });
  await addChecklist(done.id, [{ text: "Finished work stays out of the checklist count" }]);
  await addCard({ ...base, title: "Archived", archivedAt: new Date() });

  const query = async (auth: { authorization: string }, boardIds: string[]) => {
    const response = await app.inject({ method: "POST", url: "/boards/tile-summaries/query", headers: auth, payload: { boardIds } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<BoardTileSummary[]>();
  };

  // The owner sees every unarchived card; an unknown id is dropped rather than rejected, so a stale
  // recents entry on the client cannot break the whole strip.
  const ownerRows = await query(owner.auth, [workspace.boardId, emptyBoard!.id, randomUUID()]);
  assert.deepEqual(ownerRows.map((row) => row.boardId).sort(), [workspace.boardId, emptyBoard!.id].sort());
  const main = ownerRows.find((row) => row.boardId === workspace.boardId)!;
  assert.equal(main.open, 4);
  assert.equal(main.completed, 1);
  assert.equal(main.overdue, 1);
  assert.equal(main.checklistDone, 1);
  assert.equal(main.checklistTotal, 2);
  assert.equal(main.nextDueDate, addDays(today, 3));
  assert.ok(main.lastActivityAt && !Number.isNaN(Date.parse(main.lastActivityAt)));
  assert.equal(main.memberCount, main.members.length);
  assert.ok(main.members.length <= 4);
  assert.deepEqual(
    main.members.filter((member) => member.userId !== owner.user.id).map((member) => member.displayName),
    ["Teammate", "Restricted"],
  );

  const empty = ownerRows.find((row) => row.boardId === emptyBoard!.id)!;
  assert.deepEqual(
    { open: empty.open, completed: empty.completed, overdue: empty.overdue, checklistTotal: empty.checklistTotal, nextDueDate: empty.nextDueDate, lastActivityAt: empty.lastActivityAt },
    { open: 0, completed: 0, overdue: 0, checklistTotal: 0, nextDueDate: null, lastActivityAt: null },
  );

  // A restricted member counts only the cards they are assigned to, exactly as the Portfolio does.
  const restrictedAuth = { authorization: `Bearer ${app.jwt.sign({ sub: restricted!.id, cid: owner.user.clientId, role: "member" })}` };
  const restrictedRows = await query(restrictedAuth, [workspace.boardId, emptyBoard!.id]);
  assert.deepEqual(restrictedRows.map((row) => row.boardId), [workspace.boardId]);
  const restrictedMain = restrictedRows[0]!;
  assert.equal(restrictedMain.open, 1);
  assert.equal(restrictedMain.overdue, 1);
  assert.equal(restrictedMain.completed, 0);
  assert.equal(restrictedMain.checklistTotal, 0);
  assert.equal(restrictedMain.nextDueDate, null);
  assert.equal(restrictedMain.memberCount, main.memberCount);

  // Another organisation's owner gets nothing back for a board they cannot open.
  const outsider = await signupOwner(app, { seed: "tile-summaries-outsider" });
  assert.deepEqual(await query(outsider.auth, [workspace.boardId]), []);

  const invalid = await app.inject({ method: "POST", url: "/boards/tile-summaries/query", headers: owner.auth, payload: { boardIds: [] } });
  assert.equal(invalid.statusCode, 400);
});
