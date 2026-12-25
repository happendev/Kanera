import "../../test/setup.integration.js";
import { insertTestNotifications } from "../../test/notification-fixtures.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { ACTIVITY_ACTION, NOTIFICATION_REASON, activityEvents, boardMembers, boards, cardAttachmentReactions, cardAttachments, cardRelations, commentReactions, cardChecklistItems, cardChecklists, cardChecklistTemplateApplications, cardCustomFieldValues, cardLabelAssignments, cardLabels, cardSummaryView, cards, cardAssignees, customFields, checklistTemplates, comments, directRealtimeOutbox, internalLinks, lists, notifications, workspaceMembers, workspaces } from "@kanera/shared/schema";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db } from "../../db.js";
import { cardDetailRevisionForEvent } from "../../lib/card-detail-revision.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { seedChecklistTemplateApplyFixture, seedDescriptionActivityPayloadFixture, waitForBoardOutboxEvents } from "../../test/cards-fixtures.js";

async function latestCardUpdateActivityPayload(cardId: string): Promise<Record<string, unknown>> {
  const [activity] = await db
    .select({ payload: activityEvents.payload })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityType, "card"), eq(activityEvents.entityId, cardId), eq(activityEvents.action, "updated")))
    .orderBy(desc(activityEvents.createdAt))
    .limit(1);
  assert.ok(activity);
  return activity.payload as Record<string, unknown>;
}

// Conditional reads must authorize the caller and preserve the card-local revision on a 304.
void test("detail and feed validate unchanged content and changed checklist content invalidates the tag", async () => {
  const f = await seedDescriptionActivityPayloadFixture("detail-conditional");
  try {
    for (const path of [`/cards/${f.card.id}/detail`, `/cards/${f.card.id}/feed?limit=50`]) {
      const first = await f.app.inject({ method: "GET", url: path, headers: f.auth });
      assert.equal(first.statusCode, 200);
      const etag = String(first.headers.etag);
      const second = await f.app.inject({ method: "GET", url: path, headers: { ...f.auth, "if-none-match": etag } });
      assert.equal(second.statusCode, 304);
      assert.equal(second.body, "");
      assert.equal(second.headers["x-card-revision"], first.headers["x-card-revision"]);
      const anonymous = await f.app.inject({ method: "GET", url: path, headers: { "if-none-match": etag } });
      assert.equal(anonymous.statusCode, 401);
    }
    const before = await f.app.inject({ method: "GET", url: `/cards/${f.card.id}/detail`, headers: f.auth });
    const created = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists`, headers: f.auth, payload: { title: "Changed", items: [{ text: "New row" }] } });
    assert.equal(created.statusCode, 201);
    const after = await f.app.inject({ method: "GET", url: `/cards/${f.card.id}/detail`, headers: { ...f.auth, "if-none-match": String(before.headers.etag) } });
    assert.equal(after.statusCode, 200);
    assert.notEqual(after.headers.etag, before.headers.etag);
  } finally {
    await f.app.close();
  }
});

// SQL owns this invariant across transports. Force rollback and concurrent transactions here;
// browser timing cannot reliably prove atomicity, or exercise imports/FK cascades directly.
void test("card revisions follow detail/feed mutations without advancing unrelated cards or clients", async () => {
  const f = await seedDescriptionActivityPayloadFixture("card-revision-owner");
  const other = await seedDescriptionActivityPayloadFixture("card-revision-other-client");
  const [peer] = await db.insert(cards).values({ listId: f.card.listId, boardId: f.card.boardId, title: "Unrelated", position: "2000", createdById: f.card.createdById }).returning();
  const revision = async (id: string) => String((await db.select({ value: cards.detailRevision }).from(cards).where(eq(cards.id, id)))[0]!.value);
  const advance = async (name: string, write: () => Promise<unknown>) => {
    const before = await revision(f.card.id);
    const peerBefore = await revision(peer!.id);
    const otherBefore = await revision(other.card.id);
    const result = await write();
    assert.ok(BigInt(await revision(f.card.id)) > BigInt(before), name);
    assert.equal(await revision(peer!.id), peerBefore, `${name}: same-board card`);
    assert.equal(await revision(other.card.id), otherBefore, `${name}: other client`);
    return result;
  };
  try {
    assert.equal(f.card.detailRevision, 1);
    const unchanged = await revision(f.card.id);
    await db.update(cards).set({ title: f.card.title }).where(eq(cards.id, f.card.id));
    assert.equal(await revision(f.card.id), unchanged, "no-op writes do not advance the card");
    await advance("card", () => db.update(cards).set({ title: "Changed" }).where(eq(cards.id, f.card.id)));
    const [checklist] = await db.insert(cardChecklists).values({ cardId: f.card.id, title: "Steps", position: "1000" }).returning();
    await advance("checklist update", () => db.update(cardChecklists).set({ title: "Revised steps" }).where(eq(cardChecklists.id, checklist!.id)));
    const itemId = randomUUID();
    await advance("item insert", () => db.insert(cardChecklistItems).values({ id: itemId, checklistId: checklist!.id, text: "Step", position: "1000" }));
    await advance("item update", () => db.update(cardChecklistItems).set({ text: "Revised step" }).where(eq(cardChecklistItems.id, itemId)));
    await advance("item delete", () => db.delete(cardChecklistItems).where(eq(cardChecklistItems.id, itemId)));
    const [template] = await db.insert(checklistTemplates).values({ workspaceId: f.card.workspaceId, title: "Template", position: "1000" }).returning();
    await advance("template application", () => db.insert(cardChecklistTemplateApplications).values({ cardId: f.card.id, templateId: template!.id }));
    await advance("template cascade", () => db.delete(checklistTemplates).where(eq(checklistTemplates.id, template!.id)));
    const [field] = await db.insert(customFields).values({ workspaceId: f.card.workspaceId, name: "Field", type: "text", position: "1000" }).returning();
    await advance("custom field value", () => db.insert(cardCustomFieldValues).values({ cardId: f.card.id, fieldId: field!.id, valueText: "value" }));
    await advance("custom field cascade", () => db.delete(customFields).where(eq(customFields.id, field!.id)));
    const [label] = await db.insert(cardLabels).values({ workspaceId: f.card.workspaceId, name: "Label", position: "1000" }).returning();
    await advance("label assignment", () => db.insert(cardLabelAssignments).values({ cardId: f.card.id, labelId: label!.id }));
    await advance("label cascade", () => db.delete(cardLabels).where(eq(cardLabels.id, label!.id)));
    await advance("assignee", () => db.insert(cardAssignees).values({ cardId: f.card.id, userId: f.card.createdById }));
    await advance("assignee removal", () => db.delete(cardAssignees).where(eq(cardAssignees.cardId, f.card.id)));
    const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, f.card.workspaceId));
    const attachmentId = randomUUID();
    await advance("attachment", () => db.insert(cardAttachments).values({ id: attachmentId, cardId: f.card.id, clientId: workspace!.clientId, uploadedById: f.card.createdById, fileName: "file.txt", mimeType: "text/plain", byteSize: 1, fileKey: "revision-test", url: "/revision-test" }));
    await advance("attachment reaction", () => db.insert(cardAttachmentReactions).values({ attachmentId, userId: f.card.createdById }));
    await advance("attachment reaction removal", () => db.delete(cardAttachmentReactions).where(eq(cardAttachmentReactions.attachmentId, attachmentId)));
    await advance("attachment removal", () => db.delete(cardAttachments).where(eq(cardAttachments.id, attachmentId)));
    const commentId = randomUUID();
    await advance("comment", () => db.insert(comments).values({ id: commentId, cardId: f.card.id, authorId: f.card.createdById, body: "Comment" }));
    await advance("comment reaction", () => db.insert(commentReactions).values({ commentId, userId: f.card.createdById }));
    await advance("comment reaction removal", () => db.delete(commentReactions).where(eq(commentReactions.commentId, commentId)));
    await advance("comment removal", () => db.delete(comments).where(eq(comments.id, commentId)));
    const activityId = randomUUID();
    await advance("activity", () => db.insert(activityEvents).values({ id: activityId, boardId: f.card.boardId, workspaceId: f.card.workspaceId, actorId: f.card.createdById, entityType: "card", entityId: f.card.id, action: "updated", payload: {} }));
    await advance("activity coalescing", () => db.update(activityEvents).set({ payload: { title: "Updated" } }).where(eq(activityEvents.id, activityId)));
    await advance("activity deletion", () => db.delete(activityEvents).where(eq(activityEvents.id, activityId)));
    // Relations and internal links intentionally advance both endpoints, including cross-board ones.
    const beforePair = [await revision(f.card.id), await revision(peer!.id)];
    const [relation] = await db.insert(cardRelations).values({ workspaceId: f.card.workspaceId, sourceCardId: f.card.id, targetCardId: peer!.id, kind: "relates_to", createdById: f.card.createdById }).returning();
    assert.ok(BigInt(await revision(f.card.id)) > BigInt(beforePair[0]!));
    assert.ok(BigInt(await revision(peer!.id)) > BigInt(beforePair[1]!));
    await db.delete(cardRelations).where(eq(cardRelations.id, relation!.id));
    const beforeLink = [await revision(f.card.id), await revision(peer!.id)];
    await db.insert(internalLinks).values({ workspaceId: f.card.workspaceId, sourceType: "card", sourceId: f.card.id, targetType: "card", targetId: peer!.id });
    assert.ok(BigInt(await revision(f.card.id)) > BigInt(beforeLink[0]!));
    assert.ok(BigInt(await revision(peer!.id)) > BigInt(beforeLink[1]!));
    const current = await revision(f.card.id);
    assert.deepEqual(await cardDetailRevisionForEvent(f.card.boardId, "card:rebalanced", {
      boardId: f.card.boardId, listId: f.card.listId, positions: [{ id: f.card.id, position: "1000" }, { id: peer!.id, position: "2000" }],
    }), { detailRevisions: { [f.card.id]: current, [peer!.id]: await revision(peer!.id) } });
    assert.deepEqual(await cardDetailRevisionForEvent(f.card.boardId, "card:links:changed", { boardId: f.card.boardId, cardId: f.card.id }), { detailRevision: current });
    assert.deepEqual(await cardDetailRevisionForEvent(other.card.boardId, "card:links:changed", { boardId: other.card.boardId, cardId: f.card.id }), {});
    assert.equal(await revision(f.card.id), current, "publication must never advance a revision");
  } finally { await f.app.close(); await other.app.close(); }
});

void test("card revision increments roll back with writes and serialize concurrent mutations", async () => {
  const f = await seedDescriptionActivityPayloadFixture("card-revision-atomic");
  const [checklist] = await db.insert(cardChecklists).values({ cardId: f.card.id, title: "Steps", position: "1000" }).returning();
  const revision = async () => (await db.select({ value: cards.detailRevision }).from(cards).where(eq(cards.id, f.card.id)))[0]!.value;
  try {
    const before = await revision();
    await assert.rejects(db.transaction(async (tx) => {
      await tx.insert(cardChecklistItems).values({ checklistId: checklist!.id, text: "Rolled back", position: "1000" });
      const [inside] = await tx.select().from(cards).where(eq(cards.id, f.card.id));
      assert.equal(BigInt(inside!.detailRevision), BigInt(before) + 1n);
      assert.equal(await revision(), before, "other connections cannot see uncommitted revisions");
      throw new Error("rollback revision test");
    }), /rollback revision test/);
    assert.equal(await revision(), before);
    await Promise.all([0, 1, 2, 3].map((index) => db.transaction((tx) => tx.insert(cardChecklistItems).values({ checklistId: checklist!.id, text: `Concurrent ${index}`, position: String(1000 + index) }))));
    assert.equal(BigInt(await revision()), BigInt(before) + 4n);
  } finally { await f.app.close(); }
});

void test("workspace members must be added to a board before they can be assigned", async () => {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme readded-private-assignee", email: "owner-readded-private-assignee@example.com", displayName: "Owner" });
  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Private Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Private assignment", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [teammate] = await insertTestUsers(db, { clientId: user.clientId, email: "readded-private-assignee@example.com", passwordHash: "x", displayName: "Teammate" })
    .returning();
  assert.ok(teammate);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: teammate.id, role: "member" });

  // Board membership is the access model: a workspace member who is not on the board cannot be
  // assigned. Assignment never auto-adds them — an admin must add them to the board first.
  const beforeMembership = await app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers: auth,
    payload: { userIds: [teammate.id] },
  });
  assert.equal(beforeMembership.statusCode, 400);
  assert.equal((await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id))).length, 0);
  assert.equal(await db.$count(boardMembers, and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, teammate.id))), 0);

  const added = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/members`,
    headers: auth,
    payload: { userId: teammate.id, role: "editor" },
  });
  assert.equal(added.statusCode, 201);

  const afterMembership = await app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers: auth,
    payload: { userIds: [teammate.id] },
  });
  assert.equal(afterMembership.statusCode, 200);
  const assignments = await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id));
  assert.deepEqual(assignments.map((assignment) => assignment.userId), [teammate.id]);

  const outboxRows = await waitForBoardOutboxEvents(board.id, ["card:assignees:set"]);
  assert.ok(outboxRows.some((row) =>
    row.eventType === "card:assignees:set" &&
    (row.payload as { cardId?: string; assigneeIds?: string[] }).cardId === card.id &&
    ((row.payload as { assigneeIds?: string[] }).assigneeIds?.includes(teammate.id) ?? false)
  ));
});

void test("card creation is idempotent, assigns eligible users, and rejects unassignable users", async () => {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme create-assigned-card", email: "owner-create-assigned-card@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [assignee, observer] = await insertTestUsers(db, [
      { clientId: user.clientId, email: "assignee-create-card@example.com", passwordHash: "x", displayName: "Assignee" },
      { clientId: user.clientId, email: "observer-create-card@example.com", passwordHash: "x", displayName: "Observer" },
    ])
    .returning();
  assert.ok(assignee);
  assert.ok(observer);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: assignee.id, role: "member" },
    { workspaceId: workspace.id, userId: observer.id, role: "member" },
  ]);
  // Assignability is gated on non-observer board membership: the editor can own work, the board
  // observer cannot.
  await db.insert(boardMembers).values([
    { boardId: board.id, userId: assignee.id, role: "editor" },
    { boardId: board.id, userId: observer.id, role: "observer" },
  ]);

  const clientToken = randomUUID();
  const created = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: "Assigned from work", assigneeIds: [assignee.id], atTop: true, clientToken },
  });
  assert.equal(created.statusCode, 201, created.body);
  const card = created.json<{ id: string; workspaceId: string; organisationKey: string; number: number; key: string; url: string }>();
  assert.equal(card.workspaceId, workspace.id);
  assert.equal(card.number, 1);
  assert.equal(card.key, "DELIVERY-1");
  assert.equal(card.url, `http://web.test/o/${card.organisationKey}/c/DELIVERY-1`);

  const replayed = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: "Assigned from work", assigneeIds: [assignee.id], atTop: true, clientToken },
  });
  assert.equal(replayed.statusCode, 201);
  assert.equal(replayed.json<{ id: string }>().id, card.id);
  assert.equal(await db.$count(cards, eq(cards.listId, list.id)), 1);

  const resolved = await app.inject({
    method: "GET",
    url: `/organisations/${card.organisationKey}/cards/by-key/delivery-1`,
    headers: auth,
  });
  assert.equal(resolved.statusCode, 200, resolved.body);
  assert.equal(resolved.json<{ id: string; key: string }>().id, card.id);

  const renamed = await app.inject({
    method: "PATCH",
    url: `/workspaces/${workspace.id}`,
    headers: auth,
    payload: { cardKeyPrefix: "OPS" },
  });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json<{ cardKeyPrefix: string }>().cardKeyPrefix, "OPS");
  const aliasResolved = await app.inject({
    method: "GET",
    url: `/organisations/${card.organisationKey}/cards/by-key/DELIVERY-1`,
    headers: auth,
  });
  assert.equal(aliasResolved.statusCode, 200, aliasResolved.body);
  assert.deepEqual(aliasResolved.json<{ id: string; number: number; key: string }>(), {
    id: card.id,
    workspaceId: workspace.id,
    organisationKey: card.organisationKey,
    boardId: board.id,
    listId: list.id,
    number: 1,
    key: "OPS-1",
    url: `http://web.test/o/${card.organisationKey}/c/OPS-1`,
  });

  const assignments = await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id));
  assert.deepEqual(assignments.map((assignment) => assignment.userId), [assignee.id]);
  const creationActivities = await db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(and(
      eq(activityEvents.entityId, card.id),
      eq(activityEvents.action, ACTIVITY_ACTION.CREATED),
    ));
  assert.equal(creationActivities.length, 1);

  const outboxRows = await waitForBoardOutboxEvents(board.id, ["card:created", "card:assignees:set"]);
  assert.equal(outboxRows.filter((row) => row.eventType === "card:created" && (row.payload as { card?: { id?: string } }).card?.id === card.id).length, 1);
  assert.equal(outboxRows.filter((row) => row.eventType === "card:assignees:set" && (row.payload as { cardId?: string }).cardId === card.id).length, 1);

  const differentTokenCreate = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: "Another token", clientToken: randomUUID() },
  });
  assert.equal(differentTokenCreate.statusCode, 201);
  assert.notEqual(differentTokenCreate.json<{ id: string }>().id, card.id);
  assert.equal(await db.$count(cards, eq(cards.listId, list.id)), 2);

  const tokenlessCreate = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: "Older client create" },
  });
  assert.equal(tokenlessCreate.statusCode, 201);
  assert.equal(await db.$count(cards, eq(cards.listId, list.id)), 3);

  const rejected = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: "Observer work", assigneeIds: [observer.id] },
  });
  assert.equal(rejected.statusCode, 400);

  const concurrent = await Promise.all(Array.from({ length: 10 }, (_, index) => app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: `Concurrent ${index}`, clientToken: randomUUID() },
  })));
  assert.ok(concurrent.every((response) => response.statusCode === 201));
  assert.deepEqual(
    concurrent.map((response) => response.json<{ number: number }>().number).sort((a, b) => a - b),
    Array.from({ length: 10 }, (_, index) => index + 4),
  );
  const [counter] = await db.select({ lastCardNumber: workspaces.lastCardNumber }).from(workspaces).where(eq(workspaces.id, workspace.id));
  assert.equal(counter?.lastCardNumber, 13);

  const deletedWorkspace = await app.inject({ method: "DELETE", url: `/workspaces/${workspace.id}`, headers: auth, payload: { confirmationName: "Delivery" } });
  assert.equal(deletedWorkspace.statusCode, 204, deletedWorkspace.body);
  const tombstoneCollision = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { name: "Replacement", cardKeyPrefix: "OPS" },
  });
  assert.equal(tombstoneCollision.statusCode, 409, tombstoneCollision.body);
  const deletedAlias = await app.inject({
    method: "GET",
    url: `/organisations/${card.organisationKey}/cards/by-key/DELIVERY-1`,
    headers: auth,
  });
  assert.equal(deletedAlias.statusCode, 404);
});

void test("different organisations can use the same workspace card prefix", async () => {
  const app = await buildIntegrationServer();
  const createOrganisation = async (suffix: string) => {
    const session = await signupOwner(app, { orgName: "Private", email: `same-prefix-${suffix}@example.com`, displayName: `Owner ${suffix}` });
    const headers = { authorization: `Bearer ${session.accessToken}` };
    const createdWorkspace = await app.inject({
      method: "POST",
      url: "/workspaces",
      headers,
      payload: { name: "Project", cardKeyPrefix: "PROJ" },
    });
    assert.equal(createdWorkspace.statusCode, 201, createdWorkspace.body);
    const workspace = createdWorkspace.json<{ id: string }>();
    const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
    const [board] = await db.insert(boards).values({
      workspaceId: workspace.id,
      name: "Board",
      position: "1000.0000000000",
    }).returning();
    assert.ok(list && board);
    const [card] = await db.insert(cards).values({
      listId: list.id,
      boardId: board.id,
      title: `Card ${suffix}`,
      position: "1000.0000000000",
      createdById: session.user.id,
    }).returning();
    assert.ok(card);
    return { headers, card };
  };

  const first = await createOrganisation("first");
  const second = await createOrganisation("second");
  assert.equal(first.card.key, "PROJ-1");
  assert.equal(second.card.key, "PROJ-1");
  assert.notEqual(first.card.organisationKey, second.card.organisationKey);

  for (const fixture of [first, second]) {
    const resolved = await app.inject({
      method: "GET",
      url: `/organisations/${fixture.card.organisationKey}/cards/by-key/PROJ-1`,
      headers: fixture.headers,
    });
    assert.equal(resolved.statusCode, 200, resolved.body);
    assert.equal(resolved.json<{ id: string }>().id, fixture.card.id);
  }
});

void test("cross-org board guests with editor access are assignable to cards and checklist items", async () => {
  const app = await buildIntegrationServer();
  const { user: owner, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme guest assignment", email: "owner-guest-assignment@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: ownerAuth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Guest work", position: "1000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(card);
  const [checklist] = await db.insert(cardChecklists).values({ cardId: card.id, title: "Steps", position: "1000.0000000000" }).returning();
  assert.ok(checklist);
  const [item] = await db.insert(cardChecklistItems).values({ checklistId: checklist.id, text: "Review", position: "1000.0000000000" }).returning();
  assert.ok(item);

  const { user: guest } = await signupOwner(app, { orgName: "External guest assignment", email: "guest-assignment-editor@external.test", displayName: "Guest Editor" });
  assert.notEqual(guest.clientId, owner.clientId);

  const { user: observer } = await signupOwner(app, { orgName: "External guest observer", email: "guest-assignment-observer@external.test", displayName: "Guest Observer" });
  assert.notEqual(observer.clientId, owner.clientId);

  await db.insert(boardMembers).values([
    { boardId: board.id, userId: guest.id, role: "editor" },
    { boardId: board.id, userId: observer.id, role: "observer" },
  ]);

  const assignCard = await app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers: ownerAuth,
    payload: { userIds: [guest.id] },
  });
  assert.equal(assignCard.statusCode, 200);
  const assignments = await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id));
  assert.deepEqual(assignments.map((assignment) => assignment.userId), [guest.id]);

  const assignChecklistItem = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`,
    headers: ownerAuth,
    payload: { assigneeId: guest.id },
  });
  assert.equal(assignChecklistItem.statusCode, 200);
  const [storedItem] = await db.select().from(cardChecklistItems).where(eq(cardChecklistItems.id, item.id)).limit(1);
  assert.equal(storedItem?.assigneeId, guest.id);

  const rejectObserverCard = await app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers: ownerAuth,
    payload: { userIds: [observer.id] },
  });
  assert.equal(rejectObserverCard.statusCode, 400);

  const rejectObserverChecklist = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`,
    headers: ownerAuth,
    payload: { assigneeId: observer.id },
  });
  assert.equal(rejectObserverChecklist.statusCode, 400);
});

void test("single and bulk card archive delete card notifications and emit recipient-scoped removal events", async () => {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme Archive Notifications", email: "owner-archive-notifications@example.com", displayName: "Owner" });
  const workspaceResponse = await app.inject({
    method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" },
  });
  assert.equal(workspaceResponse.statusCode, 201);
  const workspace = workspaceResponse.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db.insert(boards).values({
    workspaceId: workspace.id, name: "Board", position: "1000.0000000000",
  }).returning();
  assert.ok(board);
  const [recipient] = await insertTestUsers(db, {
    clientId: user.clientId, email: "recipient-archive-notifications@example.com",
    passwordHash: "x", displayName: "Recipient",
  }).returning();
  assert.ok(recipient);
  const [singleCard, bulkCard, unrelatedCard] = await db.insert(cards).values([
    { listId: list.id, boardId: board.id, title: "Single", position: "1000.0000000000", createdById: user.id },
    { listId: list.id, boardId: board.id, title: "Bulk", position: "2000.0000000000", createdById: user.id },
    { listId: list.id, boardId: board.id, title: "Keep", position: "3000.0000000000", createdById: user.id },
  ]).returning();
  assert.ok(singleCard && bulkCard && unrelatedCard);
  const insertedNotifications = await insertTestNotifications(db, [
    { userId: user.id, cardId: singleCard.id, listId: list.id, boardId: board.id, workspaceId: workspace.id, reason: NOTIFICATION_REASON.ASSIGNED },
    { userId: recipient.id, cardId: singleCard.id, listId: list.id, boardId: board.id, workspaceId: workspace.id, reason: NOTIFICATION_REASON.WATCHING },
    { userId: user.id, cardId: bulkCard.id, listId: list.id, boardId: board.id, workspaceId: workspace.id, reason: NOTIFICATION_REASON.ASSIGNED },
    { userId: user.id, cardId: unrelatedCard.id, listId: list.id, boardId: board.id, workspaceId: workspace.id, reason: NOTIFICATION_REASON.ASSIGNED },
  ]).returning();

  const singleArchived = await app.inject({
    method: "PATCH", url: `/cards/${singleCard.id}/archive`, headers: auth, payload: { archived: true },
  });
  assert.equal(singleArchived.statusCode, 200);
  assert.equal(await db.$count(notifications, eq(notifications.cardId, singleCard.id)), 0);

  const bulkArchived = await app.inject({
    method: "PATCH", url: `/boards/${board.id}/cards/bulk/archive`, headers: auth,
    payload: { cardIds: [bulkCard.id], archived: true },
  });
  assert.equal(bulkArchived.statusCode, 200);
  assert.equal(await db.$count(notifications, eq(notifications.cardId, bulkCard.id)), 0);
  assert.equal(await db.$count(notifications, eq(notifications.cardId, unrelatedCard.id)), 1);

  for (let attempt = 0; attempt < 40; attempt += 1) {
    const count = await db.$count(directRealtimeOutbox, eq(directRealtimeOutbox.eventType, "notification:deleted"));
    if (count >= 3) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const deletionEvents = await db
    .select({ userId: directRealtimeOutbox.userId, payload: directRealtimeOutbox.payload })
    .from(directRealtimeOutbox)
    .where(eq(directRealtimeOutbox.eventType, "notification:deleted"));
  const ownerDeletedIds = deletionEvents.filter((event) => event.userId === user.id)
    .flatMap((event) => (event.payload as { notificationIds: string[] }).notificationIds);
  const recipientDeletedIds = deletionEvents.filter((event) => event.userId === recipient.id)
    .flatMap((event) => (event.payload as { notificationIds: string[] }).notificationIds);
  assert.deepEqual(ownerDeletedIds.sort(), [insertedNotifications[0]!.id, insertedNotifications[2]!.id].sort());
  assert.deepEqual(recipientDeletedIds, [insertedNotifications[1]!.id]);
  assert.ok(!ownerDeletedIds.includes(insertedNotifications[3]!.id));

  const unarchived = await app.inject({
    method: "PATCH", url: `/cards/${singleCard.id}/archive`, headers: auth, payload: { archived: false },
  });
  assert.equal(unarchived.statusCode, 200);
  assert.equal(await db.$count(notifications, eq(notifications.cardId, singleCard.id)), 0);
});

void test("selected card content query returns bounded checklist and chronological comment content", async () => {
  const f = await seedDescriptionActivityPayloadFixture("selected-card-content");
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: f.card.id, title: "Creative", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const [item] = await db
    .insert(cardChecklistItems)
    .values({ checklistId: checklist.id, text: "Storyboard", description: null, position: "1000.0000000000" })
    .returning();
  assert.ok(item);
  const earlier = new Date("2026-07-01T10:00:00.000Z");
  const later = new Date("2026-07-01T11:00:00.000Z");
  await db.insert(comments).values([
    { cardId: f.card.id, authorId: f.card.createdById, body: "Later", createdAt: later },
    { cardId: f.card.id, authorId: f.card.createdById, body: "Earlier", createdAt: earlier },
  ]);

  // A best-effort read must return the reachable card and report the unknown id instead of failing
  // the whole batch, so an integration correlating by index can reconcile without a retry.
  const missingId = randomUUID();
  const response = await f.app.inject({
    method: "POST",
    url: `/boards/${f.card.boardId}/cards/content/query`,
    headers: f.auth,
    payload: { cardIds: [f.card.id, missingId] },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json<{
    cards: Array<{
      card: { id: string };
      checklists: Array<{ id: string; items: Array<{ id: string; createdAt: string }> }>;
      comments: Array<{ body: string; createdAt: string }>;
    }>;
    missingCardIds: string[];
    truncatedCardIds: string[];
  }>();
  assert.equal(body.cards.length, 1);
  assert.equal(body.cards[0]?.card.id, f.card.id);
  assert.equal(body.cards[0]?.checklists[0]?.id, checklist.id);
  assert.equal(body.cards[0]?.checklists[0]?.items[0]?.id, item.id);
  assert.deepEqual(body.cards[0]?.comments.map((comment) => comment.body), ["Earlier", "Later"]);
  assert.deepEqual(body.cards[0]?.comments.map((comment) => comment.createdAt), [earlier.toISOString(), later.toISOString()]);
  assert.deepEqual(body.missingCardIds, [missingId]);
  assert.deepEqual(body.truncatedCardIds, []);

  await f.app.close();
});

void test("selected card content query caps comment rows in SQL and reports truncation", async () => {
  const f = await seedDescriptionActivityPayloadFixture("selected-card-content-cap");
  const start = Date.parse("2026-07-01T00:00:00.000Z");
  await db.insert(comments).values(Array.from({ length: 251 }, (_, index) => ({
    cardId: f.card.id,
    authorId: f.card.createdById,
    body: `Comment ${index}`,
    createdAt: new Date(start + index),
  })));

  const response = await f.app.inject({
    method: "POST",
    url: `/boards/${f.card.boardId}/cards/content/query`,
    headers: f.auth,
    payload: { cardIds: [f.card.id] },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json<{ cards: Array<{ comments: Array<{ body: string }> }>; truncatedCardIds: string[] }>();
  assert.equal(body.cards[0]?.comments.length, 250);
  assert.equal(body.cards[0]?.comments[0]?.body, "Comment 0");
  assert.equal(body.cards[0]?.comments[249]?.body, "Comment 249");
  assert.deepEqual(body.truncatedCardIds, [f.card.id]);

  await f.app.close();
});

void test("selected card content query enforces a global comment cap across cards", async () => {
  const f = await seedDescriptionActivityPayloadFixture("selected-card-content-global-cap");
  const [second, third] = await db.insert(cards).values([
    { boardId: f.card.boardId, listId: f.card.listId, title: "Second", position: "2000.0000000000", createdById: f.card.createdById },
    { boardId: f.card.boardId, listId: f.card.listId, title: "Third", position: "3000.0000000000", createdById: f.card.createdById },
  ]).returning();
  assert.ok(second && third);
  const selectedCards = [f.card, second, third];
  const start = Date.parse("2026-07-02T00:00:00.000Z");
  await db.insert(comments).values(selectedCards.flatMap((card) => Array.from({ length: 200 }, (_, index) => ({
    cardId: card.id,
    authorId: card.createdById,
    body: `${card.title} comment ${index}`,
    createdAt: new Date(start + index),
  }))));

  const response = await f.app.inject({
    method: "POST",
    url: `/boards/${f.card.boardId}/cards/content/query`,
    headers: f.auth,
    payload: { cardIds: selectedCards.map((card) => card.id) },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json<{ cards: Array<{ comments: unknown[] }>; truncatedCardIds: string[] }>();
  assert.equal(body.cards.reduce((total, card) => total + card.comments.length, 0), 500);
  assert.deepEqual(body.truncatedCardIds.sort(), selectedCards.map((card) => card.id).sort());

  await f.app.close();
});

void test("cards are created at typed lane anchors and never through Global Work anchors on the public API", async () => {
  const app = await buildIntegrationServer();
  const { auth } = await signupOwner(app, {
    orgName: "Anchored Creates",
    email: "anchored-create-owner@example.com",
    displayName: "Owner",
  });

  const workspaceResponse = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" } });
  assert.equal(workspaceResponse.statusCode, 201);
  const workspace = workspaceResponse.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const boardResponse = await app.inject({ method: "POST", url: `/workspaces/${workspace.id}/boards`, headers: auth, payload: { name: "Launch" } });
  assert.equal(boardResponse.statusCode, 201);
  const board = boardResponse.json<{ id: string }>();

  const createCard = async (payload: Record<string, unknown>) => {
    const response = await app.inject({ method: "POST", url: `/boards/${board.id}/lists/${list.id}/cards`, headers: auth, payload });
    return response;
  };
  const first = (await createCard({ title: "First" })).json<{ id: string; position: string }>();
  const second = (await createCard({ title: "Second" })).json<{ id: string; position: string }>();

  // The board's hover "+" between two cards: the new card lands strictly between its neighbours.
  const betweenResponse = await createCard({ title: "Between", afterItem: { type: "card", id: first.id } });
  assert.equal(betweenResponse.statusCode, 201);
  const between = betweenResponse.json<{ id: string; position: string }>();
  assert.ok(Number(between.position) > Number(first.position));
  assert.ok(Number(between.position) < Number(second.position));

  const beforeResponse = await createCard({ title: "Before first", beforeItem: { type: "card", id: first.id } });
  assert.equal(beforeResponse.statusCode, 201);
  assert.ok(Number(beforeResponse.json<{ position: string }>().position) < Number(first.position));

  const ordered = await db.select({ title: cards.title }).from(cards).where(eq(cards.listId, list.id)).orderBy(asc(cards.position));
  assert.deepEqual(ordered.map((card) => card.title), ["Before first", "First", "Between", "Second"]);

  // Anchors and edges are exclusive, and an unknown anchor is a client error, not a silent bottom insert.
  assert.equal((await createCard({ title: "Conflict", atTop: true, afterItem: { type: "card", id: first.id } })).statusCode, 400);
  assert.equal((await createCard({ title: "Missing", afterItem: { type: "card", id: randomUUID() } })).statusCode, 400);

  // The Global Work lane mode is reserved for the app server; see the identical guard on move.
  const publicApp = await buildPublicApiServer();
  const publicResponse = await publicApp.inject({
    method: "POST",
    url: `/api/v1/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: "Nope", afterItem: { type: "card", id: first.id }, globalWorkUserId: randomUUID() },
  });
  assert.equal(publicResponse.statusCode, 400);

  await publicApp.close();
  await app.close();
});

void test("changing only the due-time slot keeps the card's and checklist item's due date", async () => {
  // A slot-only PATCH is the shape MCP cards.update and the SDK send to "move the time of day".
  // The old derivation coalesced the omitted date to null, so both date and slot were wiped.
  const f = await seedChecklistTemplateApplyFixture("slot-only-due-date");
  const card = async (route: string, payload: Record<string, unknown>) => {
    const response = await f.app.inject({ method: "PATCH", url: `/cards/${f.card.id}${route}`, headers: f.auth, payload });
    return response;
  };

  const dated = await card("", { dueDateLocalDate: "2026-10-20", dueDateSlot: "morning" });
  assert.equal(dated.statusCode, 200, dated.body);

  const slotChanged = await card("", { dueDateSlot: "afternoon" });
  assert.equal(slotChanged.statusCode, 200, slotChanged.body);
  assert.equal(slotChanged.json<{ dueDateLocalDate: string | null }>().dueDateLocalDate, "2026-10-20");
  assert.equal(slotChanged.json<{ dueDateSlot: string | null }>().dueDateSlot, "afternoon");

  const slotCleared = await card("", { dueDateSlot: null });
  assert.equal(slotCleared.statusCode, 200, slotCleared.body);
  assert.deepEqual(
    (({ dueDateLocalDate, dueDateSlot }) => ({ dueDateLocalDate, dueDateSlot }))(slotCleared.json<{ dueDateLocalDate: string | null; dueDateSlot: string | null }>()),
    { dueDateLocalDate: "2026-10-20", dueDateSlot: "anyTime" },
  );

  const cleared = await card("", { dueDateLocalDate: null });
  assert.equal(cleared.statusCode, 200, cleared.body);
  // A slot cannot be attached to a card that has no date.
  const slotWithoutDate = await card("", { dueDateSlot: "morning" });
  assert.equal(slotWithoutDate.statusCode, 400, slotWithoutDate.body);
  const [row] = await db.select({ dueDateLocalDate: cards.dueDateLocalDate, dueDateSlot: cards.dueDateSlot }).from(cards).where(eq(cards.id, f.card.id));
  assert.deepEqual(row, { dueDateLocalDate: null, dueDateSlot: null });

  // Same contract for top-level checklist items.
  const checklistResponse = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists`, headers: f.auth, payload: { title: "Steps" } });
  assert.equal(checklistResponse.statusCode, 201, checklistResponse.body);
  const checklist = checklistResponse.json<{ id: string }>();
  const itemResponse = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists/${checklist.id}/items`, headers: f.auth, payload: { text: "Step one", dueDateLocalDate: "2026-10-21", dueDateSlot: "morning" } });
  assert.equal(itemResponse.statusCode, 201, itemResponse.body);
  const item = itemResponse.json<{ id: string }>();
  for (const route of [`/checklists/${checklist.id}/items/${item.id}`, `/checklist-items/${item.id}`]) {
    const response = await card(route, { dueDateSlot: "endOfWorkDay" });
    assert.equal(response.statusCode, 200, `${route}: ${response.body}`);
    const [itemRow] = await db.select({ dueDateLocalDate: cardChecklistItems.dueDateLocalDate, dueDateSlot: cardChecklistItems.dueDateSlot }).from(cardChecklistItems).where(eq(cardChecklistItems.id, item.id));
    assert.deepEqual(itemRow, { dueDateLocalDate: "2026-10-21", dueDateSlot: "endOfWorkDay" });
  }
});

void test("a card's planned start never sits after its due date", async () => {
  // The Timeline draws a card as a bar from start to due, so an explicit later start is the
  // caller's error and a due date pulled before the stored start drags the start with it.
  const f = await seedChecklistTemplateApplyFixture("start-date-rule");
  const patch = (payload: Record<string, unknown>) => f.app.inject({ method: "PATCH", url: `/cards/${f.card.id}`, headers: f.auth, payload });
  const dates = (body: string) => (({ startDateLocalDate, dueDateLocalDate }) => ({ startDateLocalDate, dueDateLocalDate }))(JSON.parse(body) as { startDateLocalDate: string | null; dueDateLocalDate: string | null });
  const activityCount = () => db.$count(activityEvents, and(eq(activityEvents.entityType, "card"), eq(activityEvents.entityId, f.card.id)));

  // A start on an undated card is a point to start from, with its own history line.
  const started = await patch({ startDateLocalDate: "2026-10-10" });
  assert.equal(started.statusCode, 200, started.body);
  assert.deepEqual(dates(started.body), { startDateLocalDate: "2026-10-10", dueDateLocalDate: null });
  const startPayload = await latestCardUpdateActivityPayload(f.card.id);
  assert.equal(startPayload.startDateLocalDate, "2026-10-10");
  assert.equal("dueDateLocalDate" in startPayload, false);

  const dated = await patch({ dueDateLocalDate: "2026-10-20" });
  assert.equal(dated.statusCode, 200, dated.body);
  assert.deepEqual(dates(dated.body), { startDateLocalDate: "2026-10-10", dueDateLocalDate: "2026-10-20" });

  // After the stored due date: rejected, and after the due date in the same body: rejected.
  const lateStart = await patch({ startDateLocalDate: "2026-10-25" });
  assert.equal(lateStart.statusCode, 400, lateStart.body);
  assert.match(lateStart.body, /startDateLocalDate must be on or before dueDateLocalDate/);
  assert.equal((await patch({ startDateLocalDate: "2026-10-25", dueDateLocalDate: "2026-10-22" })).statusCode, 400);
  assert.deepEqual(
    (await db.select({ startDateLocalDate: cards.startDateLocalDate, dueDateLocalDate: cards.dueDateLocalDate }).from(cards).where(eq(cards.id, f.card.id)))[0],
    { startDateLocalDate: "2026-10-10", dueDateLocalDate: "2026-10-20" },
  );

  // Moving the due date before the start clamps the start, and the history row records both.
  const before = await activityCount();
  const pulled = await patch({ dueDateLocalDate: "2026-10-05" });
  assert.equal(pulled.statusCode, 200, pulled.body);
  assert.deepEqual(dates(pulled.body), { startDateLocalDate: "2026-10-05", dueDateLocalDate: "2026-10-05" });
  assert.equal(await activityCount(), before + 1);
  const clampedPayload = await latestCardUpdateActivityPayload(f.card.id);
  assert.equal(clampedPayload.dueDateLocalDate, "2026-10-05");
  assert.equal(clampedPayload.startDateLocalDate, "2026-10-05");

  // A Timeline drag moves both ends in one request and leaves one "rescheduled" row.
  const beforeDrag = await activityCount();
  const dragged = await patch({ startDateLocalDate: "2026-11-01", dueDateLocalDate: "2026-11-05" });
  assert.equal(dragged.statusCode, 200, dragged.body);
  assert.deepEqual(dates(dragged.body), { startDateLocalDate: "2026-11-01", dueDateLocalDate: "2026-11-05" });
  assert.equal(await activityCount(), beforeDrag + 1);
  const dragPayload = await latestCardUpdateActivityPayload(f.card.id);
  assert.deepEqual([dragPayload.startDateLocalDate, dragPayload.dueDateLocalDate], ["2026-11-01", "2026-11-05"]);

  // Clearing the due date keeps the start; clearing the start never touches the due date.
  assert.deepEqual(dates((await patch({ dueDateLocalDate: null })).body), { startDateLocalDate: "2026-11-01", dueDateLocalDate: null });
  assert.deepEqual(dates((await patch({ dueDateLocalDate: "2026-11-05" })).body), { startDateLocalDate: "2026-11-01", dueDateLocalDate: "2026-11-05" });
  assert.deepEqual(dates((await patch({ startDateLocalDate: null })).body), { startDateLocalDate: null, dueDateLocalDate: "2026-11-05" });
  assert.equal((await latestCardUpdateActivityPayload(f.card.id)).startDateLocalDate, null);

  // Creation takes a start alongside the due date under the same rule, and the board-open summary
  // projection carries it so the Timeline can draw the bar without a per-card read.
  const [list] = await db.select().from(lists).where(eq(lists.id, f.card.listId)).limit(1);
  assert.ok(list);
  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${list.id}/cards`,
    headers: f.auth,
    payload: { title: "Planned", startDateLocalDate: "2026-12-01", dueDateLocalDate: "2026-12-03" },
  });
  assert.equal(created.statusCode, 201, created.body);
  const planned = created.json<{ id: string; startDateLocalDate: string | null }>();
  assert.equal(planned.startDateLocalDate, "2026-12-01");
  const [summary] = await db.select({ startDateLocalDate: cardSummaryView.startDateLocalDate }).from(cardSummaryView).where(eq(cardSummaryView.id, planned.id));
  assert.deepEqual(summary, { startDateLocalDate: "2026-12-01" });
  const inverted = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${list.id}/cards`,
    headers: f.auth,
    payload: { title: "Inverted", startDateLocalDate: "2026-12-05", dueDateLocalDate: "2026-12-03" },
  });
  assert.equal(inverted.statusCode, 400, inverted.body);

  // A duplicate keeps the planned start with the due date.
  const duplicated = await f.app.inject({ method: "POST", url: `/cards/${planned.id}/duplicate`, headers: f.auth, payload: {} });
  assert.equal(duplicated.statusCode, 201, duplicated.body);
  assert.equal(duplicated.json<{ startDateLocalDate: string | null }>().startDateLocalDate, "2026-12-01");

  await f.app.close();
});

void test("bulk due date pulls planned starts that would land after the new due date", async () => {
  const f = await seedChecklistTemplateApplyFixture("start-date-bulk-due");
  const [list] = await db.select().from(lists).where(eq(lists.id, f.card.listId)).limit(1);
  assert.ok(list);
  const [later, earlier] = await db
    .insert(cards)
    .values([
      { listId: list.id, boardId: f.board.id, title: "Starts late", position: "2000.0000000000", createdById: f.card.createdById, startDateLocalDate: "2026-10-10", dueDateLocalDate: "2026-10-20", dueDateSlot: "anyTime", dueDateTimezone: "UTC" },
      { listId: list.id, boardId: f.board.id, title: "Starts early", position: "3000.0000000000", createdById: f.card.createdById, startDateLocalDate: "2026-10-01", dueDateLocalDate: "2026-10-20", dueDateSlot: "anyTime", dueDateTimezone: "UTC" },
    ])
    .returning();
  assert.ok(later && earlier);

  const response = await f.app.inject({
    method: "PATCH",
    url: `/boards/${f.board.id}/cards/bulk/due-date`,
    headers: f.auth,
    payload: { cardIds: [later.id, earlier.id], dueDateLocalDate: "2026-10-05" },
  });
  assert.equal(response.statusCode, 200, response.body);
  const byId = new Map(response.json<{ cards: { id: string; startDateLocalDate: string | null; dueDateLocalDate: string | null }[] }>().cards.map((card) => [card.id, card]));
  assert.deepEqual(
    [byId.get(later.id)?.startDateLocalDate, byId.get(later.id)?.dueDateLocalDate, byId.get(earlier.id)?.startDateLocalDate, byId.get(earlier.id)?.dueDateLocalDate],
    ["2026-10-05", "2026-10-05", "2026-10-01", "2026-10-05"],
  );
  // Only the clamped card's history mentions the start; the other card's start did not change.
  assert.equal((await latestCardUpdateActivityPayload(later.id)).startDateLocalDate, "2026-10-05");
  assert.equal("startDateLocalDate" in await latestCardUpdateActivityPayload(earlier.id), false);

  // Clearing the due date in bulk leaves every start where it was.
  const cleared = await f.app.inject({
    method: "PATCH",
    url: `/boards/${f.board.id}/cards/bulk/due-date`,
    headers: f.auth,
    payload: { cardIds: [later.id, earlier.id], dueDateLocalDate: null },
  });
  assert.equal(cleared.statusCode, 200, cleared.body);
  const rows = await db.select({ id: cards.id, startDateLocalDate: cards.startDateLocalDate, dueDateLocalDate: cards.dueDateLocalDate }).from(cards).where(inArray(cards.id, [later.id, earlier.id]));
  assert.deepEqual(
    rows.sort((a, b) => a.startDateLocalDate!.localeCompare(b.startDateLocalDate!)).map((row) => [row.startDateLocalDate, row.dueDateLocalDate]),
    [["2026-10-01", null], ["2026-10-05", null]],
  );

  await f.app.close();
});
