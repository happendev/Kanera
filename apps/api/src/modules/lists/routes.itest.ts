import "../../test/setup.integration.js";
import { insertTestNotifications } from "../../test/notification-fixtures.js";
import { ACTIVITY_ACTION, NOTIFICATION_REASON, activityEvents, boardMembers, boardSeparators, boards, cardAssignees, cardAttachments, cards, eventOutbox, lists, notifications } from "@kanera/shared/schema";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { holdWorkspaceGraphLock } from "../../test/graph-lock.js";
import { unsignedMediaUrl } from "../../lib/media-keys.js";
import { getStorageForClient } from "../../lib/storage/index.js";

// Emits are fire-and-forget (emitToBoard -> void publishRealtimeEvent), so the
// outbox rows land after the HTTP response. Poll until the expected count appears.
async function waitForBoardOutboxEvents(boardId: string, eventType: string, minCount: number) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const rows = await db
      .select({ eventType: eventOutbox.eventType, payload: eventOutbox.payload })
      .from(eventOutbox)
      .where(eq(eventOutbox.boardId, boardId))
      .orderBy(asc(eventOutbox.id));
    if (rows.filter((row) => row.eventType === eventType).length >= minCount) return rows;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return db
    .select({ eventType: eventOutbox.eventType, payload: eventOutbox.payload })
    .from(eventOutbox)
    .where(eq(eventOutbox.boardId, boardId))
    .orderBy(asc(eventOutbox.id));
}

// Card order is workspace-list-scoped, so merging lists must thread one insertion
// cursor across boards. The pre-fix per-board logic minted overlapping positions
// (each board restarted from the target's own top), scrambling cross-board priority.
void test("merging a list threads one cursor so cross-board cards keep order without colliding", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme Merge Lists", email: "owner-merge-lists@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();

  // Two boards share the workspace-scoped lists.
  const [boardA, boardB] = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "A", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "B", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(boardA);
  assert.ok(boardB);

  const [sourceList, targetList] = await db
    .insert(lists)
    .values([
      { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Target", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(sourceList);
  assert.ok(targetList);

  // Source list interleaves cards from both boards by position.
  await db.insert(cards).values([
    { listId: sourceList.id, boardId: boardA.id, title: "S-A1", position: "1000.0000000000", createdById: user.id },
    { listId: sourceList.id, boardId: boardB.id, title: "S-B1", position: "2000.0000000000", createdById: user.id },
    { listId: sourceList.id, boardId: boardA.id, title: "S-A2", position: "3000.0000000000", createdById: user.id },
  ]);
  // Target already holds a card; merged cards must land ahead of it without colliding.
  await db.insert(cards).values([
    { listId: targetList.id, boardId: boardB.id, title: "T-B1", position: "1000.0000000000", createdById: user.id },
  ]);

  const merged = await app.inject({
    method: "POST",
    url: `/lists/${sourceList.id}/cards/move`,
    headers: auth,
    payload: { targetListId: targetList.id },
  });
  assert.equal(merged.statusCode, 200);
  assert.deepEqual(merged.json(), { moved: 3 });

  const targetCards = await db
    .select({ boardId: cards.boardId, title: cards.title, position: cards.position })
    .from(cards)
    .where(and(eq(cards.listId, targetList.id), isNull(cards.archivedAt)))
    .orderBy(asc(cards.position));

  // Every position is unique within the list (no per-board collisions)...
  assert.equal(new Set(targetCards.map((c) => c.position)).size, targetCards.length);
  // ...the merged cards keep their cross-board source order and sit ahead of the
  // pre-existing target card.
  assert.deepEqual(targetCards.map((c) => c.title), ["S-A1", "S-B1", "S-A2", "T-B1"]);

  // Source list is emptied.
  const remaining = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.listId, sourceList.id), isNull(cards.archivedAt)));
  assert.equal(remaining.length, 0);

  // Each board only hears about its own cards' moves: two for board A, one for board B.
  const boardAEvents = await waitForBoardOutboxEvents(boardA.id, "card:moved", 2);
  const boardAMoves = boardAEvents.filter((row) => row.eventType === "card:moved");
  assert.equal(boardAMoves.length, 2);
  assert.ok(boardAMoves.every((row) => (row.payload as { toListId: string }).toListId === targetList.id));

  const boardBEvents = await waitForBoardOutboxEvents(boardB.id, "card:moved", 1);
  assert.equal(boardBEvents.filter((row) => row.eventType === "card:moved").length, 1);
});

void test("a guest editor can move all cards on their board without moving other boards' cards", async () => {
  const app = await buildIntegrationServer();
  const ownerSignup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Bulk Move Host", email: "bulk-move-host@example.com", password: "Abc12345", displayName: "Host" },
  });
  assert.equal(ownerSignup.statusCode, 200);
  const owner = ownerSignup.json<{ accessToken: string; user: { id: string } }>();
  const workspaceResponse = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { name: "Shared delivery" },
  });
  assert.equal(workspaceResponse.statusCode, 201);
  const workspace = workspaceResponse.json<{ id: string }>();

  const guestSignup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Guest Org", email: "bulk-move-guest@example.com", password: "Abc12345", displayName: "Guest" },
  });
  assert.equal(guestSignup.statusCode, 200);
  const guest = guestSignup.json<{ accessToken: string; user: { id: string } }>();

  const [guestBoard, otherBoard] = await db.insert(boards).values([
    { workspaceId: workspace.id, name: "Guest board", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Other board", position: "2000.0000000000" },
  ]).returning();
  assert.ok(guestBoard && otherBoard);
  await db.insert(boardMembers).values({ boardId: guestBoard.id, userId: guest.user.id, role: "editor" });
  const [sourceList, targetList] = await db.insert(lists).values([
    { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Target", position: "2000.0000000000" },
  ]).returning();
  assert.ok(sourceList && targetList);
  const [guestCard, otherCard] = await db.insert(cards).values([
    { listId: sourceList.id, boardId: guestBoard.id, title: "Guest card", position: "1000.0000000000", createdById: owner.user.id },
    { listId: sourceList.id, boardId: otherBoard.id, title: "Other card", position: "2000.0000000000", createdById: owner.user.id },
  ]).returning();
  assert.ok(guestCard && otherCard);

  const moved = await app.inject({
    method: "POST",
    url: `/lists/${sourceList.id}/cards/move`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
    payload: { targetListId: targetList.id, boardId: guestBoard.id },
  });

  assert.equal(moved.statusCode, 200);
  assert.deepEqual(moved.json(), { moved: 1 });
  const [movedGuestCard] = await db.select({ listId: cards.listId }).from(cards).where(eq(cards.id, guestCard.id));
  const [untouchedOtherCard] = await db.select({ listId: cards.listId }).from(cards).where(eq(cards.id, otherCard.id));
  assert.equal(movedGuestCard?.listId, targetList.id);
  assert.equal(untouchedOtherCard?.listId, sourceList.id);

  const [guestArchiveCard] = await db.insert(cards).values({
    listId: sourceList.id,
    boardId: guestBoard.id,
    title: "Archive guest card",
    position: "3000.0000000000",
    createdById: owner.user.id,
  }).returning();
  assert.ok(guestArchiveCard);
  const archived = await app.inject({
    method: "PATCH",
    url: `/lists/${sourceList.id}/cards/archive`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
    payload: { boardId: guestBoard.id },
  });
  assert.equal(archived.statusCode, 200);
  assert.deepEqual(archived.json(), { archived: 1 });
  const [archivedGuestCard] = await db.select({ archivedAt: cards.archivedAt }).from(cards).where(eq(cards.id, guestArchiveCard.id));
  const [stillActiveOtherCard] = await db.select({ archivedAt: cards.archivedAt }).from(cards).where(eq(cards.id, otherCard.id));
  assert.ok(archivedGuestCard?.archivedAt);
  assert.equal(stillActiveOtherCard?.archivedAt, null);

  await db.update(boardMembers)
    .set({ role: "observer" })
    .where(and(eq(boardMembers.boardId, guestBoard.id), eq(boardMembers.userId, guest.user.id)));
  const forbiddenArchive = await app.inject({
    method: "PATCH",
    url: `/lists/${sourceList.id}/cards/archive`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
    payload: { boardId: guestBoard.id },
  });
  assert.equal(forbiddenArchive.statusCode, 403);
});

void test("a restricted editor bulk-moves and archives only cards assigned to them", async () => {
  const app = await buildIntegrationServer();
  const ownerSignup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Restricted Host", email: "restricted-host@example.com", password: "Abc12345", displayName: "Host" },
  });
  assert.equal(ownerSignup.statusCode, 200);
  const owner = ownerSignup.json<{ accessToken: string; user: { id: string } }>();
  const workspaceResponse = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { name: "Restricted delivery" },
  });
  assert.equal(workspaceResponse.statusCode, 201);
  const workspace = workspaceResponse.json<{ id: string }>();

  const guestSignup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Restricted Guest Org", email: "restricted-guest@example.com", password: "Abc12345", displayName: "Guest" },
  });
  assert.equal(guestSignup.statusCode, 200);
  const guest = guestSignup.json<{ accessToken: string; user: { id: string } }>();

  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" }).returning();
  assert.ok(board);
  // Restricted editor: full editor role but may only see/act on cards assigned to them. The
  // whole-list ops must apply the same assigned-visibility filter as the single-card ops.
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "editor", assignedItemsOnly: true });
  const [sourceList, targetList] = await db.insert(lists).values([
    { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Target", position: "2000.0000000000" },
  ]).returning();
  assert.ok(sourceList && targetList);
  const [assignedCard, unassignedCard] = await db.insert(cards).values([
    { listId: sourceList.id, boardId: board.id, title: "Assigned", position: "1000.0000000000", createdById: owner.user.id },
    { listId: sourceList.id, boardId: board.id, title: "Unassigned", position: "2000.0000000000", createdById: owner.user.id },
  ]).returning();
  assert.ok(assignedCard && unassignedCard);
  await db.insert(cardAssignees).values({ cardId: assignedCard.id, userId: guest.user.id });

  const moved = await app.inject({
    method: "POST",
    url: `/lists/${sourceList.id}/cards/move`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
    payload: { targetListId: targetList.id, boardId: board.id },
  });
  assert.equal(moved.statusCode, 200);
  assert.deepEqual(moved.json(), { moved: 1 });
  const [movedAssigned] = await db.select({ listId: cards.listId }).from(cards).where(eq(cards.id, assignedCard.id));
  const [untouchedUnassigned] = await db.select({ listId: cards.listId }).from(cards).where(eq(cards.id, unassignedCard.id));
  assert.equal(movedAssigned?.listId, targetList.id, "assigned card moves");
  assert.equal(untouchedUnassigned?.listId, sourceList.id, "unassigned card the restricted editor cannot see is left in place");

  // A second assigned card in the source list confirms archive is filtered the same way.
  const [assignedToArchive] = await db.insert(cards).values({
    listId: sourceList.id, boardId: board.id, title: "Assigned to archive", position: "3000.0000000000", createdById: owner.user.id,
  }).returning();
  assert.ok(assignedToArchive);
  await db.insert(cardAssignees).values({ cardId: assignedToArchive.id, userId: guest.user.id });

  const archived = await app.inject({
    method: "PATCH",
    url: `/lists/${sourceList.id}/cards/archive`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
    payload: { boardId: board.id },
  });
  assert.equal(archived.statusCode, 200);
  assert.deepEqual(archived.json(), { archived: 1 });
  const [archivedAssigned] = await db.select({ archivedAt: cards.archivedAt }).from(cards).where(eq(cards.id, assignedToArchive.id));
  const [stillActiveUnassigned] = await db.select({ archivedAt: cards.archivedAt }).from(cards).where(eq(cards.id, unassignedCard.id));
  assert.ok(archivedAssigned?.archivedAt, "assigned card is archived");
  assert.equal(stillActiveUnassigned?.archivedAt, null, "unassigned card the restricted editor cannot see is not archived");

  await app.close();
});

void test("archiving every card in a list deletes only those cards' notifications", async () => {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme List Archive Notifications", email: "owner-list-archive-notifications@example.com", displayName: "Owner" });
  const workspaceResponse = await app.inject({
    method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" },
  });
  const workspace = workspaceResponse.json<{ id: string }>();
  const [sourceList, otherList] = await db.insert(lists).values([
    { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Other", position: "2000.0000000000" },
  ]).returning();
  const [board] = await db.insert(boards).values({
    workspaceId: workspace.id, name: "Board", position: "1000.0000000000",
  }).returning();
  assert.ok(sourceList && otherList && board);
  const [sourceCard, otherCard] = await db.insert(cards).values([
    { listId: sourceList.id, boardId: board.id, title: "Archive", position: "1000.0000000000", createdById: user.id },
    { listId: otherList.id, boardId: board.id, title: "Keep", position: "1000.0000000000", createdById: user.id },
  ]).returning();
  assert.ok(sourceCard && otherCard);
  await insertTestNotifications(db, [
    { userId: user.id, cardId: sourceCard.id, listId: sourceList.id, boardId: board.id, workspaceId: workspace.id, reason: NOTIFICATION_REASON.ASSIGNED },
    { userId: user.id, cardId: otherCard.id, listId: otherList.id, boardId: board.id, workspaceId: workspace.id, reason: NOTIFICATION_REASON.ASSIGNED },
  ]);

  const archived = await app.inject({
    method: "PATCH", url: `/lists/${sourceList.id}/cards/archive`, headers: auth, payload: {},
  });
  assert.equal(archived.statusCode, 200);
  assert.equal(await db.$count(notifications, eq(notifications.cardId, sourceCard.id)), 0);
  assert.equal(await db.$count(notifications, eq(notifications.cardId, otherCard.id)), 1);
});

// A bulk reorder must behave like dragging each listed item to the top in turn: only listed items
// move, above every board's cards in the shared workspace list; nothing else changes position;
// clients, webhooks and MCP subscribers get the usual per-item move events; only separators record
// activity, as separator drags do.
void test("reordering a list moves only the listed items to the top, as dragging them would", async () => {
  const app = await buildIntegrationServer();
  const { user, auth } = await signupOwner(app, { orgName: "Acme Reorder", email: "owner-reorder@example.com", displayName: "Owner" });
  const workspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" } });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [board, otherBoard] = await db.insert(boards).values([
    { workspaceId: workspace.id, name: "Board", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Other", position: "2000.0000000000" },
  ]).returning();
  const [list] = await db.insert(lists).values({ workspaceId: workspace.id, name: "Backlog", position: "1000.0000000000" }).returning();
  assert.ok(board && otherBoard && list);
  const [a, b, c, d] = await db.insert(cards).values(["A", "B", "C", "D"].map((title, index) => ({
    listId: list.id, boardId: board.id, title, position: `${(index + 1) * 1000}.0000000000`, createdById: user.id,
  }))).returning();
  const [separator] = await db.insert(boardSeparators).values({ boardId: board.id, listId: list.id, title: "", position: "2500.0000000000", createdById: user.id }).returning();
  const [otherCard] = await db.insert(cards).values({ listId: list.id, boardId: otherBoard.id, title: "Other", position: "1500.0000000000", createdById: user.id }).returning();
  assert.ok(a && b && c && d && separator && otherCard);

  // The shared lane: every board's cards in the list plus this board's separators.
  const laneOrder = async () => {
    const cardRows = await db.select({ id: cards.id, position: cards.position }).from(cards).where(eq(cards.listId, list.id));
    const separatorRows = await db.select({ id: boardSeparators.id, position: boardSeparators.position }).from(boardSeparators).where(eq(boardSeparators.boardId, board.id));
    return [...cardRows, ...separatorRows].sort((x, y) => Number(x.position) - Number(y.position)).map((row) => row.id);
  };
  const reorder = (items: { type: "card" | "separator"; id: string }[]) => app.inject({
    method: "POST", url: `/boards/${board.id}/lists/${list.id}/reorder`, headers: auth, payload: { items },
  });

  // Before: A, Other, B, separator, C, D. List D, the separator and B; the rest stay where they are.
  const reordered = await reorder([{ type: "card", id: d.id }, { type: "separator", id: separator.id }, { type: "card", id: b.id }]);
  assert.equal(reordered.statusCode, 200);
  const body = reordered.json<{ changed: number; items: { type: string; id: string; position: string }[] }>();
  assert.deepEqual(await laneOrder(), [d.id, separator.id, b.id, a.id, otherCard.id, c.id]);
  assert.deepEqual(body.items.map((item) => item.id), [d.id, separator.id, b.id]);
  const [stored] = await db.select({ position: cards.position }).from(cards).where(eq(cards.id, d.id));
  assert.equal(body.items[0]?.position, stored?.position, "response positions are the stored ones");
  assert.equal(body.changed, 3);

  const unlisted = await db.select({ id: cards.id, position: cards.position }).from(cards).where(inArray(cards.id, [a.id, c.id, otherCard.id]));
  assert.deepEqual(
    new Map(unlisted.map((row) => [row.id, row.position])),
    new Map([[a.id, "1000.0000000000"], [c.id, "3000.0000000000"], [otherCard.id, "1500.0000000000"]]),
    "unlisted items, including another board's card in the shared list, keep their positions",
  );
  const activity = await db.select({ entityId: activityEvents.entityId, action: activityEvents.action }).from(activityEvents).where(eq(activityEvents.boardId, board.id));
  assert.deepEqual(activity, [{ entityId: separator.id, action: ACTIVITY_ACTION.MOVED }], "only the separator records a move, as a separator drag does");
  const outbox = await waitForBoardOutboxEvents(board.id, "card:moved", 2);
  assert.equal(outbox.filter((row) => row.eventType === "separator:moved").length, 1);
  assert.ok(!outbox.some((row) => row.eventType.endsWith(":rebalanced")), "a reorder sends moves, not rebalances");
  const movedD = outbox.find((row) => row.eventType === "card:moved" && (row.payload as { cardId?: string }).cardId === d.id);
  assert.deepEqual(
    { ...(movedD?.payload as object), position: undefined, detailRevision: undefined },
    { boardId: board.id, cardId: d.id, fromListId: list.id, toListId: list.id, position: undefined, prevPosition: "4000.0000000000", detailRevision: undefined, inProgressSince: null, inProgressSeconds: 0 },
  );

  // Repeating the same order changes nothing and emits nothing more.
  const outboxBefore = await db.$count(eventOutbox, eq(eventOutbox.boardId, board.id));
  const repeated = await reorder([{ type: "card", id: d.id }, { type: "separator", id: separator.id }, { type: "card", id: b.id }]);
  assert.equal(repeated.statusCode, 200);
  assert.equal(repeated.json<{ changed: number }>().changed, 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await db.$count(eventOutbox, eq(eventOutbox.boardId, board.id)), outboxBefore);

  // An item outside this board's lane rejects the whole request before anything is written.
  const foreign = await reorder([{ type: "card", id: a.id }, { type: "card", id: otherCard.id }]);
  assert.equal(foreign.statusCode, 400);
  assert.deepEqual(await laneOrder(), [d.id, separator.id, b.id, a.id, otherCard.id, c.id]);
  const duplicate = await reorder([{ type: "card", id: a.id }, { type: "card", id: a.id }]);
  assert.equal(duplicate.statusCode, 400);

  await app.close();
});

void test("a restricted editor reorders only cards assigned to them", async () => {
  const app = await buildIntegrationServer();
  const { user: owner, auth } = await signupOwner(app, { orgName: "Reorder Host", email: "reorder-host@example.com", displayName: "Host" });
  const { user: guest, auth: guestAuth } = await signupOwner(app, { orgName: "Reorder Guest Org", email: "reorder-guest@example.com", displayName: "Guest" });
  const workspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Restricted" } });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" }).returning();
  const [list] = await db.insert(lists).values({ workspaceId: workspace.id, name: "Backlog", position: "1000.0000000000" }).returning();
  assert.ok(board && list);
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.id, role: "editor", assignedItemsOnly: true });
  const [hidden, assigned] = await db.insert(cards).values([
    { listId: list.id, boardId: board.id, title: "Hidden", position: "1000.0000000000", createdById: owner.id },
    { listId: list.id, boardId: board.id, title: "Assigned", position: "2000.0000000000", createdById: owner.id },
  ]).returning();
  assert.ok(hidden && assigned);
  await db.insert(cardAssignees).values({ cardId: assigned.id, userId: guest.id });
  const reorder = (cardId: string) => app.inject({
    method: "POST", url: `/boards/${board.id}/lists/${list.id}/reorder`, headers: guestAuth, payload: { items: [{ type: "card", id: cardId }] },
  });

  assert.equal((await reorder(hidden.id)).statusCode, 400, "a card the restricted editor cannot see is refused");
  assert.equal((await reorder(assigned.id)).statusCode, 200);
  const rows = await db.select({ id: cards.id }).from(cards).where(eq(cards.listId, list.id)).orderBy(asc(cards.position));
  assert.deepEqual(rows.map((row) => row.id), [assigned.id, hidden.id]);

  await app.close();
});

// Imported or rebalanced lanes can hold tied positions; the requested order must still come out
// strictly ordered, since the listed items are stacked rather than slotted between neighbours.
void test("reordering a list with tied positions still applies the requested order", async () => {
  const app = await buildIntegrationServer();
  const { user, auth } = await signupOwner(app, { orgName: "Acme Ties", email: "owner-reorder-ties@example.com", displayName: "Owner" });
  const workspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Ties" } });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" }).returning();
  const [list] = await db.insert(lists).values({ workspaceId: workspace.id, name: "Backlog", position: "1000.0000000000" }).returning();
  assert.ok(board && list);
  const [a, b, c] = await db.insert(cards).values(["A", "B", "C"].map((title) => ({
    listId: list.id, boardId: board.id, title, position: "1000.0000000000", createdById: user.id,
  }))).returning();
  assert.ok(a && b && c);

  const reordered = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/reorder`,
    headers: auth,
    payload: { items: [{ type: "card", id: c.id }, { type: "card", id: a.id }, { type: "card", id: b.id }] },
  });
  assert.equal(reordered.statusCode, 200);
  const rows = await db.select({ id: cards.id, position: cards.position }).from(cards).where(eq(cards.listId, list.id)).orderBy(asc(cards.position));
  assert.deepEqual(rows.map((row) => row.id), [c.id, a.id, b.id]);
  assert.equal(new Set(rows.map((row) => row.position)).size, 3, "positions are distinct after the reorder");

  await app.close();
});

async function seedMergeWorkspace(seed: string) {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { seed });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Delivery" } });
  assert.equal(created.statusCode, 201, created.body);
  const workspace = created.json<{ id: string }>();
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" }).returning();
  assert.ok(board);
  return { app, owner, workspace, board };
}

/**
 * Failure mode: positions for a whole-list move were computed before the transaction took any lock,
 * so two merges into the same list both read the same head and minted the same positions.
 */
void test("concurrent whole-list moves into one list never mint the same position", async () => {
  const { app, owner, workspace, board } = await seedMergeWorkspace("concurrent-merge");
  const [sourceA, sourceB, target] = await db.insert(lists).values([
    { workspaceId: workspace.id, name: "Source A", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Source B", position: "2000.0000000000" },
    { workspaceId: workspace.id, name: "Target", position: "3000.0000000000" },
  ]).returning();
  assert.ok(sourceA && sourceB && target);
  await db.insert(cards).values([
    { listId: sourceA.id, boardId: board.id, title: "A1", position: "1000.0000000000", createdById: owner.user.id },
    { listId: sourceA.id, boardId: board.id, title: "A2", position: "2000.0000000000", createdById: owner.user.id },
    { listId: sourceB.id, boardId: board.id, title: "B1", position: "1000.0000000000", createdById: owner.user.id },
    { listId: sourceB.id, boardId: board.id, title: "B2", position: "2000.0000000000", createdById: owner.user.id },
    { listId: target.id, boardId: board.id, title: "T1", position: "1000.0000000000", createdById: owner.user.id },
  ]);

  // Hold the graph lock so both requests have done everything they do before it when released.
  const lock = await holdWorkspaceGraphLock(workspace.id);
  let responses: Awaited<ReturnType<typeof app.inject>>[];
  try {
    const pending = Promise.all([sourceA, sourceB].map((source) => app.inject({
      method: "POST",
      url: `/lists/${source.id}/cards/move`,
      headers: owner.auth,
      payload: { targetListId: target.id },
    })));
    await lock.waitForWaiters(2);
    await lock.release();
    responses = await pending;
  } catch (error) {
    await lock.release().catch(() => undefined);
    throw error;
  }
  for (const response of responses) assert.equal(response.statusCode, 200, response.body);

  const merged = await db.select({ title: cards.title, position: cards.position }).from(cards)
    .where(eq(cards.listId, target.id)).orderBy(asc(cards.position));
  assert.equal(merged.length, 5);
  assert.equal(new Set(merged.map((card) => card.position)).size, 5, `positions collide: ${JSON.stringify(merged)}`);
  assert.equal(merged.at(-1)?.title, "T1", "both merges land above the existing head");
});

/**
 * Failure modes: attachment bytes were deleted before the list delete's transaction (so a delete
 * that waits, fails or rolls back has already destroyed files its surviving rows point at), and
 * from the deleting user's storage rather than the uploader's, leaking a cross-org guest's bytes.
 */
void test("deleting a list removes attachment bytes after commit, each from its uploader's storage", async () => {
  const { app, owner, workspace, board } = await seedMergeWorkspace("list-delete-files");
  const guestOrg = await signupOwner(app, { seed: "list-delete-files-guest" });
  const [list] = await db.insert(lists).values({ workspaceId: workspace.id, name: "Doomed", position: "1000.0000000000" }).returning();
  assert.ok(list);
  const [card] = await db.insert(cards).values({ listId: list.id, boardId: board.id, title: "Has files", position: "1000.0000000000", createdById: owner.user.id }).returning();
  assert.ok(card);

  const hostClientId = owner.user.clientId;
  const guestClientId = guestOrg.user.clientId;
  const hostStorage = await getStorageForClient(hostClientId);
  const guestStorage = await getStorageForClient(guestClientId);
  const hostKey = `attachments/${card.id}/host.txt`;
  const hostThumbKey = `attachments/${card.id}/host-thumb.txt`;
  const guestKey = `attachments/${card.id}/guest.txt`;
  await hostStorage.put(hostKey, Buffer.from("host"), "text/plain");
  await hostStorage.put(hostThumbKey, Buffer.from("thumb"), "text/plain");
  await guestStorage.put(guestKey, Buffer.from("guest"), "text/plain");
  // The row is charged to the host organisation either way; only the URL names where the bytes live.
  await db.insert(cardAttachments).values([
    { cardId: card.id, clientId: hostClientId, uploadedById: owner.user.id, fileName: "host.txt", mimeType: "text/plain", byteSize: 4, fileKey: hostKey, url: unsignedMediaUrl(hostClientId, hostKey)!, thumbnailFileKey: hostThumbKey },
    { cardId: card.id, clientId: hostClientId, uploadedById: guestOrg.user.id, fileName: "guest.txt", mimeType: "text/plain", byteSize: 5, fileKey: guestKey, url: unsignedMediaUrl(guestClientId, guestKey)! },
  ]);
  const exists = async (storage: typeof hostStorage, key: string) => storage.get(key).then(() => true, () => false);

  const lock = await holdWorkspaceGraphLock(workspace.id);
  let deleted: Awaited<ReturnType<typeof app.inject>>;
  try {
    const pending = app.inject({ method: "DELETE", url: `/lists/${list.id}`, headers: owner.auth });
    await lock.waitForWaiters(1);
    assert.ok(await exists(hostStorage, hostKey), "bytes survive while the delete has not committed");
    await lock.release();
    deleted = await pending;
  } catch (error) {
    await lock.release().catch(() => undefined);
    throw error;
  }
  assert.equal(deleted.statusCode, 204, deleted.body);
  assert.equal(await exists(hostStorage, hostKey), false, "host upload deleted");
  assert.equal(await exists(hostStorage, hostThumbKey), false, "host thumbnail deleted");
  assert.equal(await exists(guestStorage, guestKey), false, "guest upload deleted from the guest's own storage");
});

// A list move writes its position, any rebalance and the coalesced activity row in one transaction,
// then emits the rebalance before the move it made room for, which clients apply in that order.
void test("moving a list into an exhausted gap rebalances first and coalesces a drag into one activity row", async () => {
  const app = await buildIntegrationServer();
  const { auth } = await signupOwner(app, { orgName: "Acme Move Lists", email: "owner-move-lists@example.com", displayName: "Owner" });
  const workspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Ordering" } });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [first, second, moving] = await db
    .insert(lists)
    .values([
      { workspaceId: workspace.id, name: "First", position: "1000.0000000000" },
      // Below the rebalance threshold yet with a representable midpoint, so the moved row never ties a neighbour.
      { workspaceId: workspace.id, name: "Second", position: "1000.0000005000" },
      { workspaceId: workspace.id, name: "Moving", position: "3000.0000000000" },
    ])
    .returning();
  assert.ok(first && second && moving);

  // A new list appends one step after the workspace's highest position (seeded defaults included).
  const [highest] = await db.select({ position: lists.position }).from(lists).where(eq(lists.workspaceId, workspace.id)).orderBy(desc(lists.position)).limit(1);
  const appended = await app.inject({ method: "POST", url: `/workspaces/${workspace.id}/lists`, headers: auth, payload: { name: "Appended" } });
  assert.equal(appended.statusCode, 201);
  assert.equal(appended.json<{ position: string }>().position, (Number(highest!.position) + 1000).toFixed(10));

  const squeezed = await app.inject({ method: "POST", url: `/lists/${moving.id}/move`, headers: auth, payload: { afterListId: first.id, beforeListId: second.id } });
  assert.equal(squeezed.statusCode, 200);
  // Workspace creation seeds default lists; only the relative order of these three matters.
  const order = await db.select({ id: lists.id, position: lists.position }).from(lists).where(inArray(lists.id, [first.id, second.id, moving.id])).orderBy(asc(lists.position));
  assert.deepEqual(order.map((list) => list.id), [first.id, moving.id, second.id]);
  // The response reports the post-rebalance position, not the one written before renumbering.
  assert.equal(squeezed.json<{ position: string }>().position, order[1]!.position);

  let events: { eventType: string; payload: unknown }[] = [];
  for (let attempt = 0; attempt < 40 && events.filter((row) => row.eventType === "list:moved").length < 1; attempt += 1) {
    events = await db.select({ eventType: eventOutbox.eventType, payload: eventOutbox.payload }).from(eventOutbox).where(eq(eventOutbox.workspaceId, workspace.id)).orderBy(asc(eventOutbox.id));
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const listEvents = events.filter((row) => row.eventType.startsWith("list:"));
  assert.deepEqual(listEvents.slice(-2).map((row) => row.eventType), ["list:rebalanced", "list:moved"]);
  // The renumbering lists the moved row at its final position, so replaying it alone is already right.
  const rebalanced = listEvents.at(-2)!.payload as { positions: { id: string; position: string }[] };
  assert.equal(rebalanced.positions.find((row) => row.id === moving.id)?.position, order[1]!.position);
  const committed = await db.select({ id: lists.id, position: lists.position }).from(lists).where(eq(lists.workspaceId, workspace.id));
  assert.deepEqual(
    rebalanced.positions.map((row) => [row.id, row.position]).sort(),
    committed.filter((row) => rebalanced.positions.some((entry) => entry.id === row.id)).map((row) => [row.id, row.position]).sort(),
  );
  assert.ok(rebalanced.positions.length > 1);

  // A second hop within the coalescing window extends the same row and keeps the original origin.
  const back = await app.inject({ method: "POST", url: `/lists/${moving.id}/move`, headers: auth, payload: { afterListId: second.id, beforeListId: appended.json<{ id: string }>().id } });
  assert.equal(back.statusCode, 200);
  // That gap was a full step wide, so nothing was renumbered.
  const rebalanceCount = (await db.select({ eventType: eventOutbox.eventType }).from(eventOutbox).where(and(eq(eventOutbox.workspaceId, workspace.id), eq(eventOutbox.eventType, "list:rebalanced")))).length;
  assert.equal(rebalanceCount, 1);
  const moves = await db
    .select({ payload: activityEvents.payload })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, moving.id), eq(activityEvents.action, ACTIVITY_ACTION.MOVED), eq(activityEvents.feedVisible, true)));
  assert.equal(moves.length, 1);
  const payload = moves[0]!.payload as { prevPosition?: string; position?: string };
  assert.equal(payload.prevPosition, "3000.0000000000");
  assert.equal(payload.position, back.json<{ position: string }>().position);
});

// When neighbours are one storage unit apart, the midpoint rounds onto one of them. Renumbering
// must still put the moved row between the two anchors, not wherever the tie happens to sort.
void test("a move into a gap too small to split still lands between its anchors", async () => {
  const app = await buildIntegrationServer();
  const { auth } = await signupOwner(app, { orgName: "Acme Tight Lists", email: "owner-tight-lists@example.com", displayName: "Owner" });
  const workspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Tight" } });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  // Inserted last, the moving row has the highest uuidv7, so an id tiebreak would sort it after "Second".
  const [first, second, moving] = await db
    .insert(lists)
    .values([
      { workspaceId: workspace.id, name: "First", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Second", position: "1000.0000000001" },
      { workspaceId: workspace.id, name: "Moving", position: "3000.0000000000" },
    ])
    .returning();
  assert.ok(first && second && moving);

  const ids = { first: first.id, second: second.id, moving: moving.id };
  const moveAndCheck = async (payload: Record<string, string>): Promise<void> => {
    await db.update(lists).set({ position: "3000.0000000000" }).where(eq(lists.id, ids.moving));
    await db.update(lists).set({ position: "1000.0000000000" }).where(eq(lists.id, ids.first));
    await db.update(lists).set({ position: "1000.0000000001" }).where(eq(lists.id, ids.second));
    const moved = await app.inject({ method: "POST", url: `/lists/${ids.moving}/move`, headers: auth, payload });
    assert.equal(moved.statusCode, 200);
    const order = await db.select({ id: lists.id, position: lists.position }).from(lists).where(inArray(lists.id, Object.values(ids))).orderBy(asc(lists.position));
    assert.deepEqual(order.map((list) => list.id), [ids.first, ids.moving, ids.second], JSON.stringify(payload));
    assert.equal(new Set(order.map((list) => list.position)).size, 3, "positions must stay distinct");
    assert.equal(moved.json<{ position: string }>().position, order[1]!.position);
  };
  await moveAndCheck({ afterListId: ids.first });
  await moveAndCheck({ beforeListId: ids.second });
});
