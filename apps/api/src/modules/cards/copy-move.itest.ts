import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { ACTIVITY_ACTION, ACTIVITY_ENTITY_TYPE, activityEvents, boardMembers, boards, boardWatchers, cardChecklistItems, cardChecklists, cardCustomFieldValues, cards, customFields, directRealtimeOutbox, lists, notifications, workspaceMembers } from "@kanera/shared/schema";
import { and, asc, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { queueNotificationFanout, waitForNotificationFanoutForTests } from "../../lib/notifications.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { waitForBoardOutboxEvents } from "../../test/cards-fixtures.js";

void test("cross-board card copy and move place the card at the top of the destination list", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Board Transfers", email: "owner-board-transfers@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [sourceBoard, targetBoard] = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Target", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(sourceBoard);
  assert.ok(targetBoard);
  const [source, movedSource, existing] = await db
    .insert(cards)
    .values([
      { listId: list.id, boardId: sourceBoard.id, title: "Copy source", position: "1000.0000000000", createdById: user.id },
      { listId: list.id, boardId: sourceBoard.id, title: "Move source", position: "2000.0000000000", createdById: user.id },
      { listId: list.id, boardId: targetBoard.id, title: "Existing target", position: "1000.0000000000", createdById: user.id },
    ])
    .returning();
  assert.ok(source);
  assert.ok(movedSource);
  assert.ok(existing);

  const [watcher] = await insertTestUsers(db, {
      clientId: user.clientId,
      email: "watcher-board-transfers@example.com",
      passwordHash: "x",
      displayName: "Watcher",
    })
    .returning();
  assert.ok(watcher);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: watcher.id, role: "member" });
  await db.insert(boardMembers).values([
    { boardId: sourceBoard.id, userId: watcher.id, role: "observer" },
    { boardId: targetBoard.id, userId: watcher.id, role: "observer" },
  ]);
  await db.insert(boardWatchers).values({ boardId: sourceBoard.id, userId: watcher.id });
  const [createdActivity] = await db
    .insert(activityEvents)
    .values({
      boardId: sourceBoard.id,
      workspaceId: workspace.id,
      actorId: user.id,
      entityType: ACTIVITY_ENTITY_TYPE.CARD,
      entityId: movedSource.id,
      action: ACTIVITY_ACTION.CREATED,
      payload: {},
    })
    .returning();
  assert.ok(createdActivity);
  queueNotificationFanout(createdActivity);
  await waitForNotificationFanoutForTests();
  const [createdNotification] = await db
    .select()
    .from(notifications)
    .where(and(
      eq(notifications.activityId, createdActivity.id),
      eq(notifications.userId, watcher.id),
    ))
    .limit(1);
  assert.ok(createdNotification);

  const copied = await app.inject({
    method: "POST",
    url: `/cards/${source.id}/duplicate`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { boardId: targetBoard.id },
  });
  assert.equal(copied.statusCode, 201);
  const copy = copied.json<{ id: string }>();

  let targetCards = await db
    .select({ id: cards.id })
    .from(cards)
    .where(eq(cards.boardId, targetBoard.id))
    .orderBy(asc(cards.position));
  assert.equal(targetCards[0]?.id, copy.id);

  const moved = await app.inject({
    method: "POST",
    url: `/cards/${movedSource.id}/move-to-board`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { boardId: targetBoard.id },
  });
  assert.equal(moved.statusCode, 200);

  targetCards = await db
    .select({ id: cards.id })
    .from(cards)
    .where(eq(cards.boardId, targetBoard.id))
    .orderBy(asc(cards.position));
  assert.equal(targetCards[0]?.id, movedSource.id);

  const [relocatedNotification] = await db
    .select({
      boardId: notifications.boardId,
      listId: notifications.listId,
      readAt: notifications.readAt,
    })
    .from(notifications)
    .where(eq(notifications.id, createdNotification.id))
    .limit(1);
  assert.deepEqual(relocatedNotification, {
    boardId: targetBoard.id,
    listId: list.id,
    readAt: null,
  });

  const watcherToken = app.jwt.sign({ sub: watcher.id, cid: user.clientId, role: "member" });
  const unreadCounts = await app.inject({
    method: "GET",
    url: "/notifications/board-unread-counts",
    headers: { authorization: `Bearer ${watcherToken}` },
  });
  assert.equal(unreadCounts.statusCode, 200);
  assert.deepEqual(unreadCounts.json(), [{ boardId: targetBoard.id, count: 1 }]);

  for (let attempt = 0; attempt < 40; attempt += 1) {
    const count = await db.$count(
      directRealtimeOutbox,
      and(
        eq(directRealtimeOutbox.userId, watcher.id),
        eq(directRealtimeOutbox.eventType, "notification:updated"),
      ),
    );
    if (count > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const relocatedEvents = await db
    .select({ payload: directRealtimeOutbox.payload })
    .from(directRealtimeOutbox)
    .where(and(
      eq(directRealtimeOutbox.userId, watcher.id),
      eq(directRealtimeOutbox.eventType, "notification:updated"),
    ));
  assert.ok(relocatedEvents.some((event) => {
    const payload = event.payload as { notification?: { id?: string; boardId?: string } };
    return payload.notification?.id === createdNotification.id
      && payload.notification.boardId === targetBoard.id;
  }));
});

void test("cross-workspace card copy without listId uses one same-name target list", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme Cross Workspace Copy Match", email: "owner-cross-workspace-copy-match@example.com", displayName: "Owner" });

  const sourceWorkspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Source workspace" } });
  const targetWorkspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Target workspace" } });
  assert.equal(sourceWorkspaceCreated.statusCode, 201);
  assert.equal(targetWorkspaceCreated.statusCode, 201);
  const sourceWorkspace = sourceWorkspaceCreated.json<{ id: string }>();
  const targetWorkspace = targetWorkspaceCreated.json<{ id: string }>();

  const [sourceList] = await db.select().from(lists).where(eq(lists.workspaceId, sourceWorkspace.id)).orderBy(asc(lists.position)).limit(1);
  assert.ok(sourceList);
  const [targetList] = await db.select().from(lists).where(and(eq(lists.workspaceId, targetWorkspace.id), eq(lists.name, sourceList.name))).limit(1);
  assert.ok(targetList);
  const [sourceBoard, targetBoard] = await db
    .insert(boards)
    .values([
      { workspaceId: sourceWorkspace.id, name: "Source", position: "1000.0000000000" },
      { workspaceId: targetWorkspace.id, name: "Target", position: "1000.0000000000" },
    ])
    .returning();
  assert.ok(sourceBoard);
  assert.ok(targetBoard);
  const [source] = await db
    .insert(cards)
    .values({ listId: sourceList.id, boardId: sourceBoard.id, title: "Copy source", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(source);

  const copied = await app.inject({
    method: "POST",
    url: `/cards/${source.id}/duplicate`,
    headers: auth,
    payload: { boardId: targetBoard.id },
  });
  assert.equal(copied.statusCode, 201);
  const copy = copied.json<{ listId: string }>();
  assert.equal(copy.listId, targetList.id);
});

void test("card duplicate preserves nested checklist detail and item descriptions", async () => {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme Duplicate Detail", email: "owner-duplicate-detail@example.com", displayName: "Owner" });
  const workspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" } });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).orderBy(asc(lists.position)).limit(1);
  assert.ok(list);
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" }).returning();
  assert.ok(board);
  const [source] = await db.insert(cards).values({ listId: list.id, boardId: board.id, title: "Detailed card", position: "1000.0000000000", createdById: user.id }).returning();
  assert.ok(source);
  // Top-level item carrying a description plus its own nested (item-detail) checklist.
  const [topChecklist] = await db.insert(cardChecklists).values({ cardId: source.id, title: "Top", position: "1000.0000000000" }).returning();
  assert.ok(topChecklist);
  const [parentItem] = await db.insert(cardChecklistItems).values({ checklistId: topChecklist.id, text: "Parent item", description: "**Detailed** notes", position: "1000.0000000000" }).returning();
  assert.ok(parentItem);
  const [nestedChecklist] = await db.insert(cardChecklists).values({ cardId: source.id, parentItemId: parentItem.id, title: "Sub steps", position: "1000.0000000000" }).returning();
  assert.ok(nestedChecklist);
  await db.insert(cardChecklistItems).values({ checklistId: nestedChecklist.id, text: "Sub item", position: "1000.0000000000" });

  const duplicated = await app.inject({ method: "POST", url: `/cards/${source.id}/duplicate`, headers: auth, payload: {} });
  assert.equal(duplicated.statusCode, 201);
  const duplicate = duplicated.json<{ id: string }>();

  const copyChecklists = await db.select().from(cardChecklists).where(eq(cardChecklists.cardId, duplicate.id));
  const copyTop = copyChecklists.find((c) => c.title === "Top");
  const copyNested = copyChecklists.find((c) => c.title === "Sub steps");
  assert.ok(copyTop);
  assert.ok(copyNested);

  // Top-level checklist stays top-level; its duplicated item keeps the markdown description.
  assert.equal(copyTop.parentItemId, null);
  const copyTopItems = await db.select().from(cardChecklistItems).where(eq(cardChecklistItems.checklistId, copyTop.id));
  const copyParentItem = copyTopItems.find((i) => i.text === "Parent item");
  assert.ok(copyParentItem);
  assert.equal(copyParentItem.description, "**Detailed** notes");

  // Nested checklist re-parents onto the *new* item id rather than flattening to top-level or dropping.
  assert.equal(copyNested.parentItemId, copyParentItem.id);
  const copySubItems = await db.select().from(cardChecklistItems).where(eq(cardChecklistItems.checklistId, copyNested.id));
  assert.deepEqual(copySubItems.map((i) => i.text), ["Sub item"]);
});

void test("copied support-session card history labels the acted-as user, not the support operator", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme Copied Support History", email: "bernard-copied-support-history@example.com", displayName: "Bernard Van Erk" });

  const sourceWorkspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Source workspace" } });
  const targetWorkspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Target workspace" } });
  assert.equal(sourceWorkspaceCreated.statusCode, 201);
  assert.equal(targetWorkspaceCreated.statusCode, 201);
  const sourceWorkspace = sourceWorkspaceCreated.json<{ id: string }>();
  const targetWorkspace = targetWorkspaceCreated.json<{ id: string }>();

  const [sourceList] = await db.select().from(lists).where(eq(lists.workspaceId, sourceWorkspace.id)).orderBy(asc(lists.position)).limit(1);
  assert.ok(sourceList);
  const [sourceBoard, targetBoard] = await db
    .insert(boards)
    .values([
      { workspaceId: sourceWorkspace.id, name: "Source", position: "1000.0000000000" },
      { workspaceId: targetWorkspace.id, name: "Target", position: "1000.0000000000" },
    ])
    .returning();
  assert.ok(sourceBoard);
  assert.ok(targetBoard);
  const [source] = await db
    .insert(cards)
    .values({ listId: sourceList.id, boardId: sourceBoard.id, title: "Support history source", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(source);
  await db.insert(activityEvents).values({
    boardId: sourceBoard.id,
    workspaceId: sourceWorkspace.id,
    actorId: user.id,
    actorKind: "support",
    supportActorEmail: "dylan@happen.software",
    entityType: "card",
    entityId: source.id,
    action: "completed",
    payload: {},
    createdAt: new Date("2026-07-03T10:48:00.000Z"),
  });

  const copied = await app.inject({
    method: "POST",
    url: `/cards/${source.id}/duplicate`,
    headers: auth,
    payload: { boardId: targetBoard.id },
  });
  assert.equal(copied.statusCode, 201);
  const copy = copied.json<{ id: string }>();

  const [copiedHistorical] = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.boardId, targetBoard.id), eq(activityEvents.entityId, copy.id), eq(activityEvents.action, "completed")))
    .limit(1);
  assert.ok(copiedHistorical);
  assert.equal(copiedHistorical.actorKind, "system");
  assert.equal(copiedHistorical.supportActorEmail, null);
  const payload = copiedHistorical.payload as { copiedActorName?: string };
  assert.equal(payload.copiedActorName, "Bernard Van Erk");
});

void test("card duplicate drops user field values and checklist completers who cannot access the target board", async () => {
  const app = await buildIntegrationServer();

  const { user, accessToken } = await signupOwner(app, { orgName: "Acme Duplicate Field Tenancy", email: "owner-duplicate-field-tenancy@example.com", displayName: "Owner" });
  const auth = { authorization: `Bearer ${accessToken}` };

  const workspaceCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Tenancy workspace" } });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).orderBy(asc(lists.position)).limit(1);
  assert.ok(list);

  const [sourceBoard, targetBoard] = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Target", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(sourceBoard);
  assert.ok(targetBoard);

  // An outsider is a member of the source board only. Nothing about them should survive a copy
  // onto a board they cannot reach.
  const [outsider] = await insertTestUsers(db, {
      clientId: user.clientId,
      email: "outsider-duplicate-field-tenancy@example.com",
      passwordHash: "x",
      displayName: "Outsider",
    })
    .returning();
  assert.ok(outsider);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: outsider.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: sourceBoard.id, userId: outsider.id, role: "editor" });

  const [userField] = await db
    .insert(customFields)
    .values({ workspaceId: workspace.id, name: "Reviewer", type: "user", position: "1000.0000000000" })
    .returning();
  assert.ok(userField);

  const [source] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: sourceBoard.id, title: "Tenancy source", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(source);
  await db.insert(cardCustomFieldValues).values({ cardId: source.id, fieldId: userField.id, valueUserIds: [outsider.id] });
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: source.id, title: "Steps", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  await db.insert(cardChecklistItems).values({
    checklistId: checklist.id,
    text: "Done by the outsider",
    position: "1000.0000000000",
    completedAt: new Date(),
    completedById: outsider.id,
  });

  const copied = await app.inject({
    method: "POST",
    url: `/cards/${source.id}/duplicate`,
    headers: auth,
    payload: { boardId: targetBoard.id },
  });
  assert.equal(copied.statusCode, 201);
  const copy = copied.json<{ id: string }>();

  // A user-valued custom field must not name someone with no access to the destination board, and
  // a value that would be left empty is dropped rather than written as an empty array.
  const copiedValues = await db.select().from(cardCustomFieldValues).where(eq(cardCustomFieldValues.cardId, copy.id));
  assert.deepEqual(copiedValues, []);

  // The completion timestamp is preserved, but the completer attribution is not: it would credit
  // work to someone the destination board never grants access to.
  const [copiedChecklist] = await db.select().from(cardChecklists).where(eq(cardChecklists.cardId, copy.id)).limit(1);
  assert.ok(copiedChecklist);
  const [copiedItem] = await db.select().from(cardChecklistItems).where(eq(cardChecklistItems.checklistId, copiedChecklist.id)).limit(1);
  assert.ok(copiedItem);
  assert.ok(copiedItem.completedAt);
  assert.equal(copiedItem.completedById, null);
});

void test("card duplicate persists rebalance before created event", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Duplicate Rebalance", email: "owner-duplicate-rebalance@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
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
  const [source, next] = await db
    .insert(cards)
    .values([
      { listId: list.id, boardId: board.id, title: "Source", position: "1.0000000000", createdById: user.id },
      { listId: list.id, boardId: board.id, title: "Next", position: "1.0000000005", createdById: user.id },
    ])
    .returning();
  assert.ok(source);
  assert.ok(next);

  const duplicated = await app.inject({
    method: "POST",
    url: `/cards/${source.id}/duplicate`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {},
  });
  assert.equal(duplicated.statusCode, 201);
  const duplicate = duplicated.json<{ id: string }>();

  const outboxRows = await waitForBoardOutboxEvents(board.id, ["card:rebalanced", "card:created"]);
  const orderedTypes = outboxRows
    .filter((row) => row.eventType === "card:rebalanced" || ((row.payload as { card?: { id?: string } }).card?.id === duplicate.id && row.eventType === "card:created"))
    .map((row) => row.eventType);
  assert.deepEqual(orderedTypes, ["card:rebalanced", "card:created"]);
});

void test("card move accepts cross-board anchors in the same workspace list", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Cross Board Priority", email: "owner-cross-board-priority@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [boardA, boardB] = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "A", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "B", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(boardA);
  assert.ok(boardB);
  const [after, before, moved] = await db
    .insert(cards)
    .values([
      { listId: list.id, boardId: boardB.id, title: "Board B first", position: "1000.0000000000", createdById: user.id },
      { listId: list.id, boardId: boardB.id, title: "Board B second", position: "3000.0000000000", createdById: user.id },
      { listId: list.id, boardId: boardA.id, title: "Board A moved", position: "5000.0000000000", createdById: user.id },
    ])
    .returning();
  assert.ok(after);
  assert.ok(before);
  assert.ok(moved);

  const reordered = await app.inject({
    method: "POST",
    url: `/cards/${moved.id}/move`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { listId: list.id, afterCardId: after.id, beforeCardId: before.id },
  });
  assert.equal(reordered.statusCode, 200);
  const body = reordered.json<{ position: string }>();
  assert.ok(Number(body.position) > Number(after.position));
  assert.ok(Number(body.position) < Number(before.position));

  const [stored] = await db.select().from(cards).where(eq(cards.id, moved.id)).limit(1);
  assert.equal(stored?.boardId, boardA.id);
  assert.equal(stored?.position, body.position);

  const outboxRows = await waitForBoardOutboxEvents(boardA.id, ["card:moved"]);
  assert.ok(outboxRows.some((row) => row.eventType === "card:moved" && (row.payload as { cardId?: string }).cardId === moved.id));
});

void test("card move rejects anchors from another list", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Wrong Anchor List", email: "owner-wrong-anchor-list@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();

  const existingLists = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).orderBy(asc(lists.position));
  const sourceList = existingLists[0];
  assert.ok(sourceList);
  const [otherList] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Other", position: "2000.0000000000" })
    .returning();
  assert.ok(otherList);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [moved, wrongAnchor] = await db
    .insert(cards)
    .values([
      { listId: sourceList.id, boardId: board.id, title: "Moved", position: "1000.0000000000", createdById: user.id },
      { listId: otherList.id, boardId: board.id, title: "Wrong anchor", position: "1000.0000000000", createdById: user.id },
    ])
    .returning();
  assert.ok(moved);
  assert.ok(wrongAnchor);

  const reordered = await app.inject({
    method: "POST",
    url: `/cards/${moved.id}/move`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { listId: sourceList.id, afterCardId: wrongAnchor.id },
  });
  assert.equal(reordered.statusCode, 400);
});

void test("same-list card reorder emits rebalance before moved when neighbours are too close", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Rebalance Route", email: "owner-rebalance-route@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [boardA, boardB] = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "A", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "B", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(boardA);
  assert.ok(boardB);
  const [first, second, moved] = await db
    .insert(cards)
    .values([
      { listId: list.id, boardId: boardB.id, title: "First", position: "1.0000000000", createdById: user.id },
      { listId: list.id, boardId: boardB.id, title: "Second", position: "1.0000000005", createdById: user.id },
      { listId: list.id, boardId: boardA.id, title: "Moved", position: "2000.0000000000", createdById: user.id },
    ])
    .returning();
  assert.ok(first);
  assert.ok(second);
  assert.ok(moved);

  const reordered = await app.inject({
    method: "POST",
    url: `/cards/${moved.id}/move`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { listId: list.id, afterCardId: first.id },
  });
  assert.equal(reordered.statusCode, 200);
  assert.equal(reordered.json<{ position: string }>().position, "2000.0000000000");

  const rows = await db
    .select({ id: cards.id, boardId: cards.boardId, position: cards.position })
    .from(cards)
    .where(eq(cards.listId, list.id))
    .orderBy(asc(cards.position));
  assert.deepEqual(rows.map((row) => row.id), [first.id, moved.id, second.id]);
  assert.deepEqual(rows.map((row) => row.position), ["1000.0000000000", "2000.0000000000", "3000.0000000000"]);

  const boardAOutboxRows = await waitForBoardOutboxEvents(boardA.id, ["card:rebalanced", "card:moved"]);
  assert.deepEqual(boardAOutboxRows.map((row) => row.eventType), ["card:rebalanced", "card:moved"]);
  assert.deepEqual((boardAOutboxRows[0]!.payload as { positions: { id: string; position: string }[] }).positions, [
    { id: moved.id, position: "2000.0000000000" },
  ]);
  assert.equal((boardAOutboxRows[1]!.payload as { cardId: string; position: string; prevPosition: string }).cardId, moved.id);
  assert.equal((boardAOutboxRows[1]!.payload as { cardId: string; position: string; prevPosition: string }).position, "2000.0000000000");

  const boardBOutboxRows = await waitForBoardOutboxEvents(boardB.id, ["card:rebalanced"]);
  assert.deepEqual(boardBOutboxRows.map((row) => row.eventType), ["card:rebalanced"]);
  assert.deepEqual((boardBOutboxRows[0]!.payload as { positions: { id: string; position: string }[] }).positions, [
    { id: first.id, position: "1000.0000000000" },
    { id: second.id, position: "3000.0000000000" },
  ]);
});
