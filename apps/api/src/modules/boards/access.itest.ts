import "../../test/setup.integration.js";
import { insertTestNotifications } from "../../test/notification-fixtures.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { activityEvents, boardInvitations, boardMembers, boards, cardAssignees, cardChecklistItems, cardChecklists, checklistTemplates, cards, emailQueue, eventOutbox, lists, notifications, users, workspaceMembers, boardInvitationGrants, inviteBoardGrants, inviteTokens } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import type { BoardResponse, WorkspaceResponse } from "../../test/boards-fixtures.js";

void test("board open derives the viewer role from the board_member grant", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user: owner } = await signupOwner(app, { orgName: "Acme Role", email: "role-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [ownerRow] = await db.select({ clientId: users.clientId }).from(users).where(eq(users.id, owner.id)).limit(1);
  assert.ok(ownerRow);
  const [member] = await insertTestUsers(db, {
      clientId: ownerRow.clientId,
      email: "workspace-observer@example.com",
      passwordHash: "hash",
      displayName: "Workspace Observer",
      clientRole: "member",
    })
    .returning();
  assert.ok(member);

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  // Board membership is the sole access model: the board_member role is authoritative even when the
  // workspace role differs (here a plain workspace member but a board editor).
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: member.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: board.id, userId: member.id, role: "editor" });

  const memberToken = app.jwt.sign({ sub: member.id, cid: ownerRow.clientId, role: "member" });
  const open = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/open`,
    headers: { authorization: `Bearer ${memberToken}` },
    payload: {},
  });
  assert.equal(open.statusCode, 200);
  const body = open.json<BoardResponse>();
  assert.equal(body.viewerRole, "editor");
  const memberPayload = body.members?.find((m) => m.userId === member.id);
  assert.ok(memberPayload);
  assert.equal(memberPayload.role, "editor");
  assert.equal(memberPayload.source, "board");
});

void test("board observers cannot mutate cards or move lists", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user: owner } = await signupOwner(app, { orgName: "Acme Observer Guard", email: "observer-guard-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [ownerRow] = await db.select({ clientId: users.clientId }).from(users).where(eq(users.id, owner.id)).limit(1);
  assert.ok(ownerRow);
  const [observer] = await insertTestUsers(db, {
      clientId: ownerRow.clientId,
      email: "guarded-observer@example.com",
      passwordHash: "hash",
      displayName: "Guarded Observer",
      clientRole: "member",
    })
    .returning();
  assert.ok(observer);

  const [firstList] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(firstList);
  const [secondList] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Later", position: "2000.0000000000" })
    .returning();
  assert.ok(secondList);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({
      listId: firstList.id,
      boardId: board.id,
      title: "Do not edit",
      position: "1000.0000000000",
      createdById: owner.id,
    })
    .returning();
  assert.ok(card);
  // A plain workspace member who is a board observer: board membership gates card/comment mutations
  // (observer is read-only) and workspace-scoped list moves require workspace admin, so a member is
  // blocked there too — this actor must be blocked on all of them.
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: observer.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: board.id, userId: observer.id, role: "observer" });

  const observerToken = app.jwt.sign({ sub: observer.id, cid: ownerRow.clientId, role: "member" });
  const headers = { authorization: `Bearer ${observerToken}` };

  const home = await app.inject({ method: "GET", url: "/home/boards", headers });
  assert.equal(home.statusCode, 200);
  const homeBoard = home
    .json<{ groups: { boards: { id: string; viewerRole: string }[] }[] }>()
    .groups.flatMap((group) => group.boards)
    .find((candidate) => candidate.id === board.id);
  assert.equal(homeBoard?.viewerRole, "observer");

  const editCard = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}`,
    headers,
    payload: { title: "Edited by observer" },
  });
  assert.equal(editCard.statusCode, 403);

  const moveCard = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/move`,
    headers,
    payload: { listId: secondList.id, beforeCardId: null },
  });
  assert.equal(moveCard.statusCode, 403);

  const moveList = await app.inject({
    method: "POST",
    url: `/lists/${firstList.id}/move`,
    headers,
    payload: { beforeListId: null },
  });
  assert.equal(moveList.statusCode, 403);

  const bulkMoveCards = await app.inject({
    method: "POST",
    url: `/lists/${firstList.id}/cards/move`,
    headers,
    payload: { targetListId: secondList.id },
  });
  assert.equal(bulkMoveCards.statusCode, 403);

  const exportBoard = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/export`,
    headers,
  });
  assert.equal(exportBoard.statusCode, 403);

  const [unchangedCard] = await db.select().from(cards).where(eq(cards.id, card.id)).limit(1);
  assert.equal(unchangedCard?.title, "Do not edit");
  assert.equal(unchangedCard?.listId, firstList.id);
  const [unchangedList] = await db.select().from(lists).where(eq(lists.id, firstList.id)).limit(1);
  assert.equal(unchangedList?.position, firstList.position);
});

void test("a workspace admin adds a same-org member, changes their role, and cannot change a pinned admin's board role", async () => {
  const app = await buildIntegrationServer();

  const { user: owner, auth: auth } = await signupOwner(app, { orgName: "Acme Access", email: "access-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" } });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  // Create the board through the API. The creator is a workspace admin, so board creation
  // materializes a pinned editor row for them (workspace admins are on every board).
  const boardCreated = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/boards`,
    headers: auth,
    payload: { name: "Roadmap" },
  });
  assert.equal(boardCreated.statusCode, 201);
  const board = boardCreated.json<{ id: string }>();
  const [ownerMember] = await db.select().from(boardMembers).where(and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, owner.id)));
  assert.equal(ownerMember?.role, "editor", "creator is seeded as a board editor");
  assert.equal(ownerMember?.pinned, true, "workspace admin's board row is pinned");

  // A same-org workspace member (not an org admin) who is not yet on the board.
  const [ownerRow] = await db.select({ clientId: users.clientId }).from(users).where(eq(users.id, owner.id)).limit(1);
  assert.ok(ownerRow);
  const [member] = await insertTestUsers(db, { clientId: ownerRow.clientId, email: "access-member@example.com", passwordHash: "hash", displayName: "Member", clientRole: "member" })
    .returning();
  assert.ok(member);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: member.id, role: "member" });

  // POST /boards/:id/members now accepts same-org users (previously rejected).
  const added = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/members`,
    headers: auth,
    payload: { userId: member.id, role: "editor" },
  });
  assert.equal(added.statusCode, 201);

  // PATCH changes the member's board role (editor -> observer) and emits board:member:updated.
  const patched = await app.inject({
    method: "PATCH",
    url: `/boards/${board.id}/members/${member.id}`,
    headers: auth,
    payload: { role: "observer" },
  });
  assert.equal(patched.statusCode, 200);
  const [updatedMember] = await db.select().from(boardMembers).where(and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, member.id)));
  assert.equal(updatedMember?.role, "observer");
  // The board:member:updated emit is fire-and-forget, so poll the durable outbox for it.
  let sawUpdatedEvent = false;
  for (let attempt = 0; attempt < 20 && !sawUpdatedEvent; attempt++) {
    const rows = await db.select().from(eventOutbox).where(and(eq(eventOutbox.boardId, board.id), eq(eventOutbox.eventType, "board:member:updated")));
    sawUpdatedEvent = rows.length >= 1;
    if (!sawUpdatedEvent) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(sawUpdatedEvent, "board:member:updated is published to the outbox");

  // PATCH on a user with no board_member row is a 404.
  const missing = await app.inject({
    method: "PATCH",
    url: `/boards/${board.id}/members/00000000-0000-4000-8000-0000000009f9`,
    headers: auth,
    payload: { role: "editor" },
  });
  assert.equal(missing.statusCode, 404);

  // The creator's row is pinned because they are a workspace admin; a pinned row's board role
  // cannot be changed board-by-board, so downgrading them to observer is rejected.
  const demoteOwner = await app.inject({
    method: "PATCH",
    url: `/boards/${board.id}/members/${owner.id}`,
    headers: auth,
    payload: { role: "observer" },
  });
  assert.equal(demoteOwner.statusCode, 400);
  const [stillOwner] = await db.select().from(boardMembers).where(and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, owner.id)));
  assert.equal(stillOwner?.role, "editor");
  assert.equal(stillOwner?.pinned, true);

  const [boardList] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(boardList);
  const [assignedCard] = await db.insert(cards).values({ boardId: board.id, listId: boardList.id, title: "Assigned before removal", position: "1000.0000000000", createdById: owner.id }).returning();
  assert.ok(assignedCard);
  await db.insert(cardAssignees).values({ cardId: assignedCard.id, userId: member.id });
  const [checklist] = await db.insert(cardChecklists).values({ cardId: assignedCard.id, title: "Release", position: "1000.0000000000" }).returning();
  assert.ok(checklist);
  const [checklistItem] = await db.insert(cardChecklistItems).values({ checklistId: checklist.id, text: "Member task", position: "1000.0000000000", assigneeId: member.id }).returning();
  assert.ok(checklistItem);
  const [notification] = await insertTestNotifications(db, {
    userId: member.id,
    cardId: assignedCard.id,
    listId: boardList.id,
    boardId: board.id,
    workspaceId: workspace.id,
    reason: "assigned",
  }).returning();
  assert.ok(notification);

  const removed = await app.inject({
    method: "DELETE",
    url: `/boards/${board.id}/members/${member.id}`,
    headers: auth,
  });
  assert.equal(removed.statusCode, 204);
  assert.equal(await db.$count(cardAssignees, and(eq(cardAssignees.cardId, assignedCard.id), eq(cardAssignees.userId, member.id))), 0);
  const [unassignedChecklistItem] = await db.select({ assigneeId: cardChecklistItems.assigneeId }).from(cardChecklistItems).where(eq(cardChecklistItems.id, checklistItem.id));
  assert.equal(unassignedChecklistItem?.assigneeId, null);
  assert.equal(await db.$count(notifications, eq(notifications.id, notification.id)), 0);
  const cleanupActivities = await db
    .select({ action: activityEvents.action })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, assignedCard.id), inArray(activityEvents.action, ["assignees:set", "checklistItem:assignee:set"])));
  assert.deepEqual(new Set(cleanupActivities.map((row) => row.action)), new Set(["assignees:set", "checklistItem:assignee:set"]));

  const readded = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/members`,
    headers: auth,
    payload: { userId: member.id, role: "editor" },
  });
  assert.equal(readded.statusCode, 201);
  assert.equal(await db.$count(cardAssignees, and(eq(cardAssignees.cardId, assignedCard.id), eq(cardAssignees.userId, member.id))), 0, "removed assignments do not return with membership");
  const [stillUnassignedChecklistItem] = await db.select({ assigneeId: cardChecklistItems.assigneeId }).from(cardChecklistItems).where(eq(cardChecklistItems.id, checklistItem.id));
  assert.equal(stillUnassignedChecklistItem?.assigneeId, null, "removed checklist assignments do not return with membership");
});

void test("cross-org board guests open workspace boards through explicit membership", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: ownerToken, user: owner } = await signupOwner(app, { orgName: "Host Org", email: "guest-host-owner@example.com", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Shared Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Guest Org", email: "external-board-guest@external.test", displayName: "External Guest" });
  assert.notEqual(guest.clientId, owner.clientId);

  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.id, role: "editor" });
  const [template] = await db.insert(checklistTemplates).values({
    workspaceId: workspace.id,
    title: "Guest-visible template",
    position: "1000.0000000000",
  }).returning();
  const [editorTarget, observerTarget, inaccessibleTarget] = await db.insert(boards).values([
    { workspaceId: workspace.id, name: "Editor target", position: "2000.0000000000" },
    { workspaceId: workspace.id, name: "Observer target", position: "3000.0000000000" },
    { workspaceId: workspace.id, name: "Private target", position: "4000.0000000000" },
  ]).returning();
  assert.ok(template && editorTarget && observerTarget && inaccessibleTarget);
  await db.insert(boardMembers).values([
    { boardId: editorTarget.id, userId: guest.id, role: "editor" },
    { boardId: observerTarget.id, userId: guest.id, role: "observer" },
  ]);

  const open = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/open`,
    headers: { authorization: `Bearer ${guestToken}` },
    payload: {},
  });
  assert.equal(open.statusCode, 200);
  const body = open.json<BoardResponse>();
  assert.equal(body.viewerRole, "editor");
  assert.equal(body.viewerSource, "board");
  assert.equal(body.viewerCanAccessWorkspace, false);
  assert.deepEqual(body.checklistTemplates?.map((row) => row.title), ["Guest-visible template"]);
  const guestMember = body.members?.find((m) => m.userId === guest.id);
  assert.ok(guestMember);
  assert.equal(guestMember.source, "board");

  const hostWorkspaces = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/members`,
    headers: { authorization: `Bearer ${guestToken}` },
  });
  assert.equal(hostWorkspaces.statusCode, 403);

  const targets = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/transfer-targets`,
    headers: { authorization: `Bearer ${guestToken}` },
  });
  assert.equal(targets.statusCode, 200);
  assert.deepEqual(
    targets.json<{ id: string }[]>().map((target) => target.id),
    [editorTarget.id],
  );

});

void test("cross-org board guests cannot invite other guests even with a board editor role", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: ownerToken } = await signupOwner(app, { orgName: "Guest Invite Host", email: "guest-invite-host-owner@example.com", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Guest Managed Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Guest Invite External", email: "guest-invite-stale-admin@external.test", displayName: "Stale Admin Guest" });

  // Even the highest board role (editor) does not confer board-management authority: inviting is a
  // workspace-admin action, and a cross-org guest is never a workspace admin, so the route must fail
  // closed here.
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.id, role: "editor" });

  const invite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${guestToken}` },
    payload: { boardId: board.id, email: "guest-invite-target@external.test", role: "editor" },
  });
  assert.equal(invite.statusCode, 403);

  const invites = await db.select().from(boardInvitations).where(eq(boardInvitations.boardId, board.id));
  assert.equal(invites.length, 0);
});

void test("a board invitation link is bound to the invited email address", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: ownerToken } = await signupOwner(app, { orgName: "Reusable Board Invite Host", email: "reusable-board-invite-owner@example.com", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Shared Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  const invite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: board.id, email: "shared-link-placeholder@external.test", role: "editor" },
  });
  assert.equal(invite.statusCode, 201);
  const { invite: createdInvite } = invite.json<{ invite: { id: string } }>();
  const invitationId = createdInvite.id;

  const { accessToken } = await signupOwner(app, { orgName: "Wrong Guest Org", email: "wrong-guest@external.test", displayName: "Wrong Guest" });

  const accept = await app.inject({
    method: "POST",
    url: `/board-invitations/${invitationId}/accept`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(accept.statusCode, 403);

  const members = await db.select().from(boardMembers).where(eq(boardMembers.boardId, board.id));
  assert.equal(members.length, 0);
});

void test("same-org users cannot accept board guest invitation links", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: ownerToken, user: owner } = await signupOwner(app, { orgName: "Same Org Board Invite Host", email: "same-org-board-invite-owner@example.com", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Shared Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  const invite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: board.id, email: "same-org-placeholder@external.test", role: "editor" },
  });
  assert.equal(invite.statusCode, 201);
  const { invite: createdInvite } = invite.json<{ invite: { id: string } }>();
  const invitationId = createdInvite.id;

  const [sameOrgUser] = await insertTestUsers(db, {
      clientId: owner.clientId,
      email: "same-org-placeholder@external.test",
      passwordHash: "hash",
      displayName: "Same Org Member",
      clientRole: "member",
    })
    .returning();
  assert.ok(sameOrgUser);
  const sameOrgToken = app.jwt.sign({ sub: sameOrgUser.id, cid: owner.clientId, role: "member" });

  const accept = await app.inject({
    method: "POST",
    url: `/board-invitations/${invitationId}/accept`,
    headers: { authorization: `Bearer ${sameOrgToken}` },
  });
  assert.equal(accept.statusCode, 400);

  const memberships = await db.select().from(boardMembers).where(eq(boardMembers.userId, sameOrgUser.id));
  assert.equal(memberships.length, 0);
});

void test("accepted board guest invitation notifies host organisation owners and marks invite accepted", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: ownerToken } = await signupOwner(app, { orgName: "Board Notify Host", email: "board-notify-owner@gmail.com", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Client Launch", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  const invite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: board.id, email: "board-notify-guest@gmail.com", role: "observer" },
  });
  assert.equal(invite.statusCode, 201);
  const { invite: createdInvite } = invite.json<{ invite: { id: string } }>();
  const invitationId = createdInvite.id;

  const { accessToken: guestToken } = await signupOwner(app, { orgName: "Board Notify Guest Org", email: "board-notify-guest@gmail.com", displayName: "Guest User" });

  const accept = await app.inject({
    method: "POST",
    url: `/board-invitations/${invitationId}/accept`,
    headers: { authorization: `Bearer ${guestToken}` },
  });
  assert.equal(accept.statusCode, 200);

  const rows = await db.select().from(emailQueue).where(eq(emailQueue.type, "invite_accepted"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.toEmail, "board-notify-owner@gmail.com");
  assert.deepEqual(rows[0]!.data, {
    context: "board",
    locale: "en-GB",
    displayName: "Host Owner",
    acceptedByName: "Guest User",
    acceptedByEmail: "board-notify-guest@gmail.com",
    orgName: "Board Notify Host",
    boardName: "Client Launch",
    boardRole: "observer",
    boardUrl: `http://web.test/b/${board.id}`,
  });

  const [acceptedInvite] = await db
    .select({ acceptedAt: boardInvitations.acceptedAt })
    .from(boardInvitations)
    .where(eq(boardInvitations.id, invitationId));
  assert.ok(acceptedInvite?.acceptedAt);

  const pending = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/guests`,
    headers: { authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(pending.statusCode, 200);
  assert.deepEqual(pending.json<{ pendingInvites: unknown[] }>().pendingInvites, []);
});

void test("signup through board invite token notifies host organisation owners", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: ownerToken } = await signupOwner(app, { orgName: "Board Signup Notify Host", email: "board-signup-notify-owner@shared-company.test", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Launch Room", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [secondBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Partner Room", position: "2000.0000000000" })
    .returning();
  assert.ok(secondBoard);

  const invite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: board.id, email: "board-signup-notify-guest@shared-company.test", role: "editor" },
  });
  assert.equal(invite.statusCode, 201);
  const firstInviteBody = invite.json<{ token: string; invite: { id: string } }>();
  const invitationId = firstInviteBody.invite.id;

  const secondInvite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: secondBoard.id, email: "board-signup-notify-guest@shared-company.test", role: "observer" },
  });
  assert.equal(secondInvite.statusCode, 201, secondInvite.body);
  const secondInviteBody = secondInvite.json<{ token: string; invite: { id: string } }>();
  assert.equal(typeof secondInviteBody.token, "string");
  assert.equal(secondInviteBody.invite.id, invitationId);

  const { user: guest } = await signupOwner(app, { orgName: "Board Signup Notify Guest Org", email: "board-signup-notify-guest@shared-company.test", displayName: "New Guest", boardInviteToken: secondInviteBody.token });

  const rows = await db.select().from(emailQueue).where(eq(emailQueue.type, "invite_accepted"));
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.data, {
    context: "board",
    locale: "en-GB",
    displayName: "Host Owner",
    acceptedByName: "New Guest",
    acceptedByEmail: "board-signup-notify-guest@shared-company.test",
    orgName: "Board Signup Notify Host",
    boardName: "Launch Room",
    boardRole: "editor",
    boardUrl: `http://web.test/b/${board.id}`,
  });

  const [acceptedInvite] = await db
    .select({ acceptedAt: boardInvitations.acceptedAt })
    .from(boardInvitations)
    .where(eq(boardInvitations.id, invitationId));
  assert.ok(acceptedInvite?.acceptedAt);

  const memberships = await db.select().from(boardMembers).where(eq(boardMembers.userId, guest.id));
  assert.deepEqual(memberships.map((member) => [member.boardId, member.role]).sort(), [
    [board.id, "editor"],
    [secondBoard.id, "observer"],
  ].sort());
});

void test("directly adding an existing external user to a board does not send invite accepted email", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: ownerToken } = await signupOwner(app, { orgName: "Direct Add Host", email: "a@a.com", displayName: "Host Owner" });

  const { user: guest } = await signupOwner(app, { orgName: "Direct Add Guest Org", email: "b@b.com", displayName: "Guest User" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Direct Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  const add = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: board.id, email: "b@b.com", role: "editor" },
  });
  assert.equal(add.statusCode, 201);
  assert.equal(add.json<{ status: string }>().status, "added");

  const acceptedRows = await db.select().from(emailQueue).where(eq(emailQueue.type, "invite_accepted"));
  assert.equal(acceptedRows.length, 0);
  const accessRows = await db.select().from(emailQueue).where(eq(emailQueue.type, "board_access_granted"));
  assert.equal(accessRows.length, 1);
  assert.equal(accessRows[0]?.toEmail, "b@b.com");
  assert.deepEqual(accessRows[0]?.data, {
    locale: "en-GB",
    displayName: "Guest User",
    boardName: "Direct Board",
    orgName: "Direct Add Host",
    invitedByName: "Host Owner",
    role: "editor",
    boardUrl: `${env.WEB_ORIGIN}/b/${board.id}`,
  });

  const [directMemberBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Direct Member Board", position: "2000.0000000000" })
    .returning();
  assert.ok(directMemberBoard);
  const directMemberAdd = await app.inject({
    method: "POST",
    url: `/boards/${directMemberBoard.id}/members`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { userId: guest.id, role: "observer" },
  });
  assert.equal(directMemberAdd.statusCode, 201, directMemberAdd.body);

  const roleUpdate = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: board.id, email: "b@b.com", role: "observer" },
  });
  assert.equal(roleUpdate.statusCode, 409);
  assert.equal(await db.$count(emailQueue, eq(emailQueue.type, "board_access_granted")), 1);
});

void test("cards cannot be assigned to observers", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user: owner } = await signupOwner(app, { orgName: "Acme Assignable", email: "assignable-owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const [ownerRow] = await db.select({ clientId: users.clientId }).from(users).where(eq(users.id, owner.id)).limit(1);
  assert.ok(ownerRow);
  const [observer] = await insertTestUsers(db, {
      clientId: ownerRow.clientId,
      email: "assignee-observer@example.com",
      passwordHash: "hash",
      displayName: "Assignee Observer",
      clientRole: "member",
    })
    .returning();
  assert.ok(observer);

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({
      listId: list.id,
      boardId: board.id,
      title: "Guard assignment",
      position: "1000.0000000000",
      createdById: owner.id,
    })
    .returning();
  assert.ok(card);
  const [checklist] = await db.insert(cardChecklists).values({ cardId: card.id, title: "Steps", position: "1000.0000000000" }).returning();
  assert.ok(checklist);
  const [item] = await db.insert(cardChecklistItems).values({ checklistId: checklist.id, text: "Review", position: "1000.0000000000" }).returning();
  assert.ok(item);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: observer.id, role: "member" });

  const headers = { authorization: `Bearer ${accessToken}` };
  const assignCard = await app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers,
    payload: { userIds: [observer.id] },
  });
  assert.equal(assignCard.statusCode, 400);

  const assignChecklistItem = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`,
    headers,
    payload: { assigneeId: observer.id },
  });
  assert.equal(assignChecklistItem.statusCode, 400);

  const assignments = await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id));
  assert.equal(assignments.length, 0);
  const [unchangedItem] = await db.select().from(cardChecklistItems).where(eq(cardChecklistItems.id, item.id)).limit(1);
  assert.equal(unchangedItem?.assigneeId, null);
});

type MemberRow = { userId: string; pinned: boolean; accessSource: string | null };
type CandidateRow = { userId: string; isGuest: boolean };
type InviteRow = { id: string; kind: "guest" | "member"; email: string | null; role: string };

void test("board members menu data: admin reasons, guest candidates, and per-board invites", async () => {
  const app = await buildIntegrationServer();
  const { user: owner, auth: ownerAuth } = await signupOwner(app, { orgName: "Host", email: "menu-owner@example.com" });
  const { user: outsider } = await signupOwner(app, { orgName: "Client", email: "menu-guest@client.test", displayName: "Client Guest" });
  const ws = await app.inject({ method: "POST", url: "/workspaces", headers: ownerAuth, payload: { name: "Delivery" } });
  assert.equal(ws.statusCode, 201);
  const workspaceId = ws.json<{ id: string }>().id;
  const newBoard = async (name: string) => {
    const res = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/boards`, headers: ownerAuth, payload: { name } });
    assert.equal(res.statusCode, 201);
    return res.json<{ id: string }>().id;
  };
  const boardA = await newBoard("Alpha");
  const boardB = await newBoard("Beta");

  const [orgAdmin, wsAdmin, editor] = await insertTestUsers(db, [
    { clientId: owner.clientId, email: "menu-org-admin@example.com", passwordHash: "hash", displayName: "Org admin", clientRole: "admin" },
    { clientId: owner.clientId, email: "menu-ws-admin@example.com", passwordHash: "hash", displayName: "Workspace admin" },
    { clientId: owner.clientId, email: "menu-editor@example.com", passwordHash: "hash", displayName: "Editor" },
  ]).returning();
  assert.ok(orgAdmin && wsAdmin && editor);
  await db.insert(workspaceMembers).values([
    { workspaceId, userId: wsAdmin.id, role: "admin" },
    { workspaceId, userId: editor.id, role: "member" },
  ]);
  await db.insert(boardMembers).values([
    { boardId: boardA, userId: wsAdmin.id, role: "editor", pinned: true },
    { boardId: boardB, userId: wsAdmin.id, role: "editor", pinned: true },
    { boardId: boardA, userId: orgAdmin.id, role: "editor" },
    { boardId: boardA, userId: editor.id, role: "editor" },
    // The outsider already holds another board here, which makes them a known guest for Alpha.
    { boardId: boardB, userId: outsider.id, role: "observer" },
  ]);
  const wsAdminAuth = { authorization: `Bearer ${app.jwt.sign({ sub: wsAdmin.id, cid: owner.clientId, role: "member" })}` };

  // Pinned rows say where their access comes from, so the menu can point at the right settings page.
  const members = await app.inject({ method: "GET", url: `/boards/${boardA}/members`, headers: ownerAuth });
  assert.equal(members.statusCode, 200);
  const sources = Object.fromEntries(members.json<MemberRow[]>().map((row) => [row.userId, row.accessSource]));
  assert.equal(sources[owner.id], "organisation_owner");
  assert.equal(sources[orgAdmin.id], "organisation_admin");
  assert.equal(sources[wsAdmin.id], "workspace_admin");
  assert.equal(sources[editor.id], null);

  // Existing guests of the organisation are offered by name, flagged so the client can preview the seat.
  const candidatesBefore = await app.inject({ method: "GET", url: `/boards/${boardA}/member-candidates`, headers: wsAdminAuth });
  assert.equal(candidatesBefore.statusCode, 200);
  const offered = candidatesBefore.json<{ members: CandidateRow[] }>().members;
  assert.deepEqual(offered.filter((row) => row.userId === outsider.id), [{ ...offered.find((row) => row.userId === outsider.id), isGuest: true }]);
  assert.equal(offered.find((row) => row.userId === editor.id)?.isGuest, false);
  const addGuest = await app.inject({ method: "POST", url: `/boards/${boardA}/members`, headers: wsAdminAuth, payload: { userId: outsider.id, role: "observer" } });
  assert.equal(addGuest.statusCode, 201);

  // A guest invitation for two boards, and an organisation invite link for Alpha.
  const inviteGuest = (boardId: string) => app.inject({
    method: "POST", url: `/workspaces/${workspaceId}/guests/invitations`, headers: wsAdminAuth,
    payload: { boardId, email: "new-client@client.test", role: "editor", assignedItemsOnly: false },
  });
  assert.equal((await inviteGuest(boardA)).statusCode, 201);
  assert.equal((await inviteGuest(boardB)).statusCode, 201);
  const link = await app.inject({
    method: "POST", url: "/clients/me/invites", headers: ownerAuth,
    payload: { orgRole: "member", workspaces: [], boards: [{ boardId: boardA, role: "observer" }], expiresInDays: 7 },
  });
  assert.equal(link.statusCode, 201);
  const linkId = link.json<{ id: string }>().id;

  const listed = await app.inject({ method: "GET", url: `/boards/${boardA}/invites`, headers: wsAdminAuth });
  assert.equal(listed.statusCode, 200);
  const invites = listed.json<InviteRow[]>();
  assert.deepEqual(invites.map(({ kind, email, role }) => ({ kind, email, role })), [
    { kind: "guest", email: "new-client@client.test", role: "editor" },
    { kind: "member", email: null, role: "observer" },
  ]);
  const guestInvite = invites.find((row) => row.kind === "guest")!;

  // Non-managers see neither the invites nor a way to withdraw them.
  const editorAuth = { authorization: `Bearer ${app.jwt.sign({ sub: editor.id, cid: owner.clientId, role: "member" })}` };
  assert.equal((await app.inject({ method: "GET", url: `/boards/${boardA}/invites`, headers: editorAuth })).statusCode, 403);

  // Withdrawing from Alpha keeps the guest's Beta invitation alive rather than revoking it outright.
  const withdrawGuest = await app.inject({ method: "DELETE", url: `/boards/${boardA}/invites/${guestInvite.id}?kind=guest`, headers: wsAdminAuth });
  assert.equal(withdrawGuest.statusCode, 204);
  const [stillOpen] = await db.select({ revokedAt: boardInvitations.revokedAt }).from(boardInvitations).where(eq(boardInvitations.id, guestInvite.id));
  assert.equal(stillOpen?.revokedAt, null);
  assert.deepEqual((await db.select({ boardId: boardInvitationGrants.boardId }).from(boardInvitationGrants).where(eq(boardInvitationGrants.invitationId, guestInvite.id))).map((row) => row.boardId), [boardB]);
  // Its last board revokes it, so redemption cannot fall back to the primary board.
  assert.equal((await app.inject({ method: "DELETE", url: `/boards/${boardB}/invites/${guestInvite.id}?kind=guest`, headers: wsAdminAuth })).statusCode, 204);
  const [revoked] = await db.select({ revokedAt: boardInvitations.revokedAt }).from(boardInvitations).where(eq(boardInvitations.id, guestInvite.id));
  assert.ok(revoked?.revokedAt);

  // Organisation invites stay an organisation-admin power; the owner can withdraw the link.
  assert.equal((await app.inject({ method: "DELETE", url: `/boards/${boardA}/invites/${linkId}?kind=member`, headers: wsAdminAuth })).statusCode, 403);
  assert.equal((await app.inject({ method: "DELETE", url: `/boards/${boardA}/invites/${linkId}?kind=invalid`, headers: ownerAuth })).statusCode, 400);
  assert.equal((await app.inject({ method: "DELETE", url: `/boards/${boardA}/invites/${linkId}?kind=member`, headers: ownerAuth })).statusCode, 204);
  const [linkRow] = await db.select({ revokedAt: inviteTokens.revokedAt }).from(inviteTokens).where(eq(inviteTokens.id, linkId));
  assert.ok(linkRow?.revokedAt, "an invite left with nothing to grant is revoked");
  assert.equal(await db.$count(inviteBoardGrants, eq(inviteBoardGrants.inviteId, linkId)), 0);
  // An invite id from another board is not reachable through this one.
  assert.equal((await app.inject({ method: "DELETE", url: `/boards/${boardB}/invites/${linkId}?kind=member`, headers: ownerAuth })).statusCode, 404);

  const after = await app.inject({ method: "GET", url: `/boards/${boardA}/invites`, headers: ownerAuth });
  assert.deepEqual(after.json<InviteRow[]>(), []);
  await app.close();
});

// Failure this catches: a direct grant looked the user up by id across every organisation, so a
// known id attached a stranger to a board without an invitation and returned their profile.
void test("a direct board grant needs an existing relationship with the organisation", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { orgName: "Host Org", email: "grant-host@example.com", displayName: "Host" });
  const stranger = await signupOwner(app, { orgName: "Elsewhere", email: "grant-stranger@example.com", displayName: "Stranger" });
  const auth = { authorization: `Bearer ${owner.accessToken}` };
  const workspace = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" } });
  assert.equal(workspace.statusCode, 201, workspace.body);
  const [first, second] = await db.insert(boards).values([
    { workspaceId: workspace.json<{ id: string }>().id, name: "First", position: "1000.0000000000" },
    { workspaceId: workspace.json<{ id: string }>().id, name: "Second", position: "2000.0000000000" },
  ]).returning();

  const refused = await app.inject({ method: "POST", url: `/boards/${first!.id}/members`, headers: auth, payload: { userId: stranger.user.id, role: "observer" } });
  assert.equal(refused.statusCode, 404, refused.body);
  assert.doesNotMatch(refused.body, /Stranger/);

  // Once they are a guest on one of the organisation's boards (through an accepted invitation),
  // an admin may grant them further boards directly.
  await db.insert(boardMembers).values({ boardId: second!.id, userId: stranger.user.id, role: "observer" });
  const granted = await app.inject({ method: "POST", url: `/boards/${first!.id}/members`, headers: auth, payload: { userId: stranger.user.id, role: "observer" } });
  assert.equal(granted.statusCode, 201, granted.body);
});
