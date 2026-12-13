import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { ACTIVITY_ACTION, ACTIVITY_ENTITY_TYPE, NOTIFICATION_REASON, activityEvents, boardMembers, boards, boardWatchers, cardChecklistItems, cardChecklists, cardLabelAssignments, cardLabels, cards, cardAssignees, cardWatchers, lists, notifications, workspaceMembers, type ActivityAction } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db } from "../../db.js";
import { queueNotificationFanout, waitForNotificationFanoutForTests } from "../../lib/notifications.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { buildIntegrationServer, testUploadsDir } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";

async function seedAssigneeActivityFixture(testName: string) {
  const app = await buildIntegrationServer();
  const { accessToken, user } = await signupOwner(app, { orgName: `Acme ${testName}`, email: `owner-${testName}@example.com`, displayName: "Owner" });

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
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Assignment card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const seededCard = card;
  const [jacques, amelia] = await insertTestUsers(db, [
      { clientId: user.clientId, email: `jacques-${testName}@example.com`, passwordHash: "x", displayName: "Jacques Nieuwoudt" },
      { clientId: user.clientId, email: `amelia-${testName}@example.com`, passwordHash: "x", displayName: "Amelia Stone" },
    ])
    .returning();
  assert.ok(jacques);
  assert.ok(amelia);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: jacques.id, role: "member" },
    { workspaceId: workspace.id, userId: amelia.id, role: "member" },
  ]);
  // Board membership is the access model, and only non-observer board members can be assigned work.
  await db.insert(boardMembers).values([
    { boardId: board.id, userId: jacques.id, role: "editor" },
    { boardId: board.id, userId: amelia.id, role: "editor" },
  ]);

  async function setAssignees(userIds: string[]) {
    const response = await app.inject({
      method: "PUT",
      url: `/cards/${seededCard.id}/assignees`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { userIds },
    });
    assert.equal(response.statusCode, 200);
  }

  async function assigneeActivityRows() {
    return db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, seededCard.id), eq(activityEvents.action, "assignees:set")));
  }

  return { card: seededCard, jacques, amelia, setAssignees, assigneeActivityRows };
}

async function seedLabelActivityFixture(testName: string) {
  const app = await buildIntegrationServer();
  const { accessToken, user } = await signupOwner(app, { orgName: `Acme ${testName}`, email: `owner-${testName}@example.com`, displayName: "Owner" });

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
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Label card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const seededCard = card;
  const [bug, urgent] = await db
    .insert(cardLabels)
    .values([
      { workspaceId: workspace.id, name: "Bug", color: "rose", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Urgent", color: "amber", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(bug);
  assert.ok(urgent);

  async function setLabels(labelIds: string[]) {
    const response = await app.inject({
      method: "PUT",
      url: `/cards/${seededCard.id}/labels`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { labelIds },
    });
    assert.equal(response.statusCode, 200);
  }

  async function labelActivityRows() {
    return db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, seededCard.id), eq(activityEvents.action, "labels:set")));
  }

  return { card: seededCard, bug, urgent, setLabels, labelActivityRows };
}

void test("public API card creation and edits do not auto-watch as the API key owner", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Public Cards", email: "owner-public-cards@example.com", displayName: "Owner" });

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
    .values({
      workspaceId: workspace.id,
      name: "Board",
      position: "1000.0000000000",
    })
    .returning();
  assert.ok(board);

  const key = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Import sync", scope: "write" },
  });
  assert.equal(key.statusCode, 201);
  const secret = key.json<{ secret: string }>().secret;

  const publicApi = await buildPublicApiServer({
    logger: false,
    uploadsDir: testUploadsDir("test-public-uploads"),
  });
  try {
    const created = await publicApi.inject({
      method: "POST",
      url: `/api/v1/boards/${board.id}/lists/${list.id}/cards`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { title: "Imported card" },
    });
    assert.equal(created.statusCode, 201);
    const card = created.json<{ id: string }>();

    const watchesAfterCreate = await db
      .select()
      .from(cardWatchers)
      .where(eq(cardWatchers.cardId, card.id));
    assert.deepEqual(watchesAfterCreate, []);

    const updated = await publicApi.inject({
      method: "PATCH",
      url: `/api/v1/cards/${card.id}`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { title: "Imported card, renamed" },
    });
    assert.equal(updated.statusCode, 200);

    const watchesAfterUpdate = await db
      .select()
      .from(cardWatchers)
      .where(eq(cardWatchers.cardId, card.id));
    assert.deepEqual(watchesAfterUpdate, []);

    const [source] = await db
      .insert(cards)
      .values({
        listId: list.id,
        boardId: board.id,
        title: "Source card",
        position: "2000.0000000000",
        createdById: user.id,
      })
      .returning();
    assert.ok(source);

    const duplicated = await publicApi.inject({
      method: "POST",
      url: `/api/v1/cards/${source.id}/duplicate`,
      headers: { authorization: `Bearer ${secret}` },
      payload: {},
    });
    assert.equal(duplicated.statusCode, 201);
    const duplicate = duplicated.json<{ id: string }>();

    const watchesAfterDuplicate = await db
      .select()
      .from(cardWatchers)
      .where(eq(cardWatchers.cardId, duplicate.id));
    assert.deepEqual(watchesAfterDuplicate, []);
  } finally {
    await publicApi.close();
  }
});

void test("board watchers are notified when another user completes a card", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Completion Watchers", email: "owner-completion-watchers@example.com", displayName: "Owner" });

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
  const [actor] = await insertTestUsers(db, { clientId: user.clientId, email: "actor-completion-watchers@example.com", passwordHash: "x", displayName: "Actor" })
    .returning();
  assert.ok(actor);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: actor.id, role: "member" });
  // Board membership is the access model: the actor needs an explicit board_member row to act.
  await db.insert(boardMembers).values({ boardId: board.id, userId: actor.id, role: "editor" });
  const actorAuth = { authorization: `Bearer ${app.jwt.sign({ sub: actor.id, cid: user.clientId, role: "member" })}` };
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Complete me", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  await db.insert(boardWatchers).values([
    { boardId: board.id, userId: user.id },
    { boardId: board.id, userId: actor.id },
  ]);

  const completed = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/completion`,
    headers: actorAuth,
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({ userId: notifications.userId, action: activityEvents.action, reason: notifications.reason })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.action, "completion:set")));
  assert.deepEqual(rows, [{ userId: user.id, action: "completion:set", reason: "watching" }]);
});

void test("description edits notify assignees but not card or board watchers", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Description Notifications", email: "owner-description-notifications@example.com", displayName: "Owner" });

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
    .values({ listId: list.id, boardId: board.id, title: "Describe me", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [assignee, cardWatcher, boardWatcher] = await insertTestUsers(db, [
      { clientId: user.clientId, email: "assignee-description-notifications@example.com", passwordHash: "x", displayName: "Assignee" },
      { clientId: user.clientId, email: "card-watcher-description-notifications@example.com", passwordHash: "x", displayName: "Card Watcher" },
      { clientId: user.clientId, email: "board-watcher-description-notifications@example.com", passwordHash: "x", displayName: "Board Watcher" },
    ])
    .returning();
  assert.ok(assignee);
  assert.ok(cardWatcher);
  assert.ok(boardWatcher);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: assignee.id, role: "member" },
    { workspaceId: workspace.id, userId: cardWatcher.id, role: "member" },
    { workspaceId: workspace.id, userId: boardWatcher.id, role: "member" },
  ]);
  await db.insert(cardAssignees).values({ cardId: card.id, userId: assignee.id });
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.id });
  await db.insert(boardWatchers).values({ boardId: board.id, userId: boardWatcher.id });

  const updated = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}`,
    headers: ownerAuth,
    payload: { description: "A more useful description." },
  });
  assert.equal(updated.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({
      userId: notifications.userId,
      action: activityEvents.action,
      coalesceKey: activityEvents.coalesceKey,
      reason: notifications.reason,
    })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.coalesceKey, "card:description")));
  assert.deepEqual(rows, [{
    userId: assignee.id,
    action: "updated",
    coalesceKey: "card:description",
    reason: "assigned",
  }]);
});

void test("rapid card renames refresh one notification per recipient and undo removes them", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Title Notifications", email: "owner-title-notifications@example.com", displayName: "Owner" });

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
    .values({ listId: list.id, boardId: board.id, title: "Original title", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const cardId = card.id;
  const [assignee, cardWatcher, boardWatcher] = await insertTestUsers(db, [
      { clientId: user.clientId, email: "assignee-title-notifications@example.com", passwordHash: "x", displayName: "Assignee" },
      { clientId: user.clientId, email: "card-watcher-title-notifications@example.com", passwordHash: "x", displayName: "Card Watcher" },
      { clientId: user.clientId, email: "board-watcher-title-notifications@example.com", passwordHash: "x", displayName: "Board Watcher" },
    ])
    .returning();
  assert.ok(assignee);
  assert.ok(cardWatcher);
  assert.ok(boardWatcher);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: assignee.id, role: "member" },
    { workspaceId: workspace.id, userId: cardWatcher.id, role: "member" },
    { workspaceId: workspace.id, userId: boardWatcher.id, role: "member" },
  ]);
  await db.insert(cardAssignees).values({ cardId: card.id, userId: assignee.id });
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.id });
  await db.insert(boardWatchers).values({ boardId: board.id, userId: boardWatcher.id });

  async function renameCard(title: string): Promise<void> {
    const response: { statusCode: number } = await app.inject({
      method: "PATCH",
      url: `/cards/${cardId}`,
      headers: ownerAuth,
      payload: { title },
    });
    assert.equal(response.statusCode, 200);
    await waitForNotificationFanoutForTests();
  }

  await renameCard("Working title");
  await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.cardId, card.id));
  await renameCard("Final title");

  const rows = await db
    .select({
      userId: notifications.userId,
      activityId: notifications.activityId,
      title: activityEvents.payload,
      coalescedCount: activityEvents.coalescedCount,
      readAt: notifications.readAt,
    })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.coalesceKey, "card:title")));
  assert.equal(rows.length, 3);
  assert.deepEqual(new Set(rows.map((row) => row.userId)), new Set([assignee.id, cardWatcher.id, boardWatcher.id]));
  assert.equal(new Set(rows.map((row) => row.activityId)).size, 1);
  assert.equal(rows.every((row) => row.coalescedCount === 2), true);
  assert.equal(rows.every((row) => (row.title as { title?: string }).title === "Final title"), true);
  assert.equal(rows.every((row) => row.readAt === null), true);

  const undone = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}`,
    headers: ownerAuth,
    payload: { title: "Original title" },
  });
  assert.equal(undone.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const [activity] = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), eq(activityEvents.coalesceKey, "card:title")));
  assert.ok(activity);
  assert.equal(activity.feedVisible, false);
  assert.equal(activity.coalescedCount, 3);
  assert.equal(await db.$count(notifications, eq(notifications.activityId, activity.id)), 0);
});

void test("checklist item text edits notify assignees but not card or board watchers", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Checklist Item Notifications", email: "owner-checklist-item-notifications@example.com", displayName: "Owner" });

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
    .values({ listId: list.id, boardId: board.id, title: "Checklist card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, title: "Tasks", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const [item] = await db
    .insert(cardChecklistItems)
    .values({ checklistId: checklist.id, text: "1fetch", position: "1000.0000000000" })
    .returning();
  assert.ok(item);
  const [assignee, cardWatcher, boardWatcher] = await insertTestUsers(db, [
      { clientId: user.clientId, email: "assignee-checklist-item-notifications@example.com", passwordHash: "x", displayName: "Assignee" },
      { clientId: user.clientId, email: "card-watcher-checklist-item-notifications@example.com", passwordHash: "x", displayName: "Card Watcher" },
      { clientId: user.clientId, email: "board-watcher-checklist-item-notifications@example.com", passwordHash: "x", displayName: "Board Watcher" },
    ])
    .returning();
  assert.ok(assignee);
  assert.ok(cardWatcher);
  assert.ok(boardWatcher);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: assignee.id, role: "member" },
    { workspaceId: workspace.id, userId: cardWatcher.id, role: "member" },
    { workspaceId: workspace.id, userId: boardWatcher.id, role: "member" },
  ]);
  await db.insert(cardAssignees).values({ cardId: card.id, userId: assignee.id });
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.id });
  await db.insert(boardWatchers).values({ boardId: board.id, userId: boardWatcher.id });

  const updated = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`,
    headers: ownerAuth,
    payload: { text: "1Fetch" },
  });
  assert.equal(updated.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({
      userId: notifications.userId,
      action: activityEvents.action,
      coalesceKey: activityEvents.coalesceKey,
      reason: notifications.reason,
    })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.coalesceKey, `checklistItem:${item.id}:text`)));
  assert.deepEqual(rows, [{
    userId: assignee.id,
    action: "checklistItem:updated",
    coalesceKey: `checklistItem:${item.id}:text`,
    reason: "assigned",
  }]);
});

void test("label changes notify assignees but not card or board watchers", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Label Notifications", email: "owner-label-notifications@example.com", displayName: "Owner" });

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
    .values({ listId: list.id, boardId: board.id, title: "Label me", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: workspace.id, name: "Blocked", color: "red", position: "1000.0000000000" })
    .returning();
  assert.ok(label);
  const [assignee, cardWatcher, boardWatcher] = await insertTestUsers(db, [
      { clientId: user.clientId, email: "assignee-label-notifications@example.com", passwordHash: "x", displayName: "Assignee" },
      { clientId: user.clientId, email: "card-watcher-label-notifications@example.com", passwordHash: "x", displayName: "Card Watcher" },
      { clientId: user.clientId, email: "board-watcher-label-notifications@example.com", passwordHash: "x", displayName: "Board Watcher" },
    ])
    .returning();
  assert.ok(assignee);
  assert.ok(cardWatcher);
  assert.ok(boardWatcher);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: assignee.id, role: "member" },
    { workspaceId: workspace.id, userId: cardWatcher.id, role: "member" },
    { workspaceId: workspace.id, userId: boardWatcher.id, role: "member" },
  ]);
  await db.insert(cardAssignees).values({ cardId: card.id, userId: assignee.id });
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.id });
  await db.insert(boardWatchers).values({ boardId: board.id, userId: boardWatcher.id });

  const updated = await app.inject({
    method: "PUT",
    url: `/cards/${card.id}/labels`,
    headers: ownerAuth,
    payload: { labelIds: [label.id] },
  });
  assert.equal(updated.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({
      userId: notifications.userId,
      action: activityEvents.action,
      reason: notifications.reason,
    })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.action, "labels:set")));
  assert.deepEqual(rows, [{
    userId: assignee.id,
    action: "labels:set",
    reason: "assigned",
  }]);
});

void test("attachment additions notify assignees and watchers while other metadata activity remains assignee-only", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Metadata Notifications", email: "owner-metadata-notifications@example.com", displayName: "Owner" });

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
    .values({ listId: list.id, boardId: board.id, title: "Metadata card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [assignee, cardWatcher, boardWatcher] = await insertTestUsers(db, [
      { clientId: user.clientId, email: "assignee-metadata-notifications@example.com", passwordHash: "x", displayName: "Assignee" },
      { clientId: user.clientId, email: "card-watcher-metadata-notifications@example.com", passwordHash: "x", displayName: "Card Watcher" },
      { clientId: user.clientId, email: "board-watcher-metadata-notifications@example.com", passwordHash: "x", displayName: "Board Watcher" },
    ])
    .returning();
  assert.ok(assignee);
  assert.ok(cardWatcher);
  assert.ok(boardWatcher);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: assignee.id, role: "member" },
    { workspaceId: workspace.id, userId: cardWatcher.id, role: "member" },
    { workspaceId: workspace.id, userId: boardWatcher.id, role: "member" },
  ]);
  await db.insert(cardAssignees).values({ cardId: card.id, userId: assignee.id });
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.id });
  await db.insert(boardWatchers).values({ boardId: board.id, userId: boardWatcher.id });

  const actions = [
    ACTIVITY_ACTION.ATTACHMENT_ADDED,
    ACTIVITY_ACTION.ATTACHMENT_REMOVED,
    ACTIVITY_ACTION.COVER_REMOVED,
    ACTIVITY_ACTION.COVER_SET,
    ACTIVITY_ACTION.CUSTOM_FIELD_VALUE_CLEARED,
    ACTIVITY_ACTION.CUSTOM_FIELD_VALUE_SET,
  ] satisfies ActivityAction[];
  const insertedActivities = await db
    .insert(activityEvents)
    .values(actions.map((action) => ({
      boardId: board.id,
      workspaceId: workspace.id,
      actorId: user.id,
      entityType: ACTIVITY_ENTITY_TYPE.CARD,
      entityId: card.id,
      action,
      payload: action === ACTIVITY_ACTION.ATTACHMENT_ADDED ? { attachmentId: randomUUID() } : {},
    })))
    .returning();
  for (const activity of insertedActivities) queueNotificationFanout(activity);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({
      userId: notifications.userId,
      action: activityEvents.action,
      reason: notifications.reason,
    })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), inArray(activityEvents.action, actions)));
  assert.deepEqual(
    rows
      .map((row) => ({ userId: row.userId, action: row.action, reason: row.reason }))
      .sort((a, b) => `${a.action}:${a.userId}`.localeCompare(`${b.action}:${b.userId}`)),
    [
      ...actions.map((action) => ({ userId: assignee.id, action, reason: NOTIFICATION_REASON.ASSIGNED })),
      { userId: cardWatcher.id, action: ACTIVITY_ACTION.ATTACHMENT_ADDED, reason: NOTIFICATION_REASON.WATCHING },
      { userId: boardWatcher.id, action: ACTIVITY_ACTION.ATTACHMENT_ADDED, reason: NOTIFICATION_REASON.WATCHING },
    ].sort((a, b) => `${a.action}:${a.userId}`.localeCompare(`${b.action}:${b.userId}`)),
  );
});

void test("assignee changes notify card and board watchers", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Assignee Watcher Notifications", email: "owner-assignee-watcher-notifications@example.com", displayName: "Owner" });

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
    .values({ listId: list.id, boardId: board.id, title: "Assignee card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [assignee, cardWatcher, boardWatcher] = await insertTestUsers(db, [
      { clientId: user.clientId, email: "assignee-watcher-notifications@example.com", passwordHash: "x", displayName: "Assignee" },
      { clientId: user.clientId, email: "card-watcher-assignee-notifications@example.com", passwordHash: "x", displayName: "Card Watcher" },
      { clientId: user.clientId, email: "board-watcher-assignee-notifications@example.com", passwordHash: "x", displayName: "Board Watcher" },
    ])
    .returning();
  assert.ok(assignee);
  assert.ok(cardWatcher);
  assert.ok(boardWatcher);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: assignee.id, role: "member" },
    { workspaceId: workspace.id, userId: cardWatcher.id, role: "member" },
    { workspaceId: workspace.id, userId: boardWatcher.id, role: "member" },
  ]);
  await db.insert(cardAssignees).values({ cardId: card.id, userId: assignee.id });
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.id });
  await db.insert(boardWatchers).values({ boardId: board.id, userId: boardWatcher.id });

  const [activity] = await db
    .insert(activityEvents)
    .values({
      boardId: board.id,
      workspaceId: workspace.id,
      actorId: user.id,
      entityType: ACTIVITY_ENTITY_TYPE.CARD,
      entityId: card.id,
      action: ACTIVITY_ACTION.ASSIGNEES_SET,
      payload: { assigneeIds: [assignee.id] },
    })
    .returning();
  assert.ok(activity);
  queueNotificationFanout(activity);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({
      userId: notifications.userId,
      reason: notifications.reason,
    })
    .from(notifications)
    .where(eq(notifications.activityId, activity.id));
  assert.deepEqual(
    rows.map((row) => ({ userId: row.userId, reason: row.reason })).sort((a, b) => a.userId.localeCompare(b.userId)),
    [
      { userId: assignee.id, reason: NOTIFICATION_REASON.ASSIGNED },
      { userId: boardWatcher.id, reason: NOTIFICATION_REASON.WATCHING },
      { userId: cardWatcher.id, reason: NOTIFICATION_REASON.WATCHING },
    ].sort((a, b) => a.userId.localeCompare(b.userId)),
  );
});

void test("card label activity coalesces quick different-label changes into visible net change", async () => {
  const f = await seedLabelActivityFixture("label-correction-different-labels");
  await db.insert(cardLabelAssignments).values({ cardId: f.card.id, labelId: f.bug.id });

  await f.setLabels([]);
  await f.setLabels([f.urgent.id]);

  const rows = await f.labelActivityRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.feedVisible, true);
  assert.equal(rows[0]!.coalescedCount, 2);
  const payload = rows[0]!.payload as Record<string, unknown>;
  assert.deepEqual(payload.fromValue, [f.bug.id]);
  assert.deepEqual(payload.toValue, [f.urgent.id]);
  assert.deepEqual(payload.addedLabelNames, ["Urgent"]);
  assert.deepEqual(payload.removedLabelNames, ["Bug"]);
});

void test("card assignee activity coalesces quick assignee swaps into net change", async () => {
  const f = await seedAssigneeActivityFixture("assignee-correction-swap");
  await db.insert(cardAssignees).values({ cardId: f.card.id, userId: f.jacques.id });

  await f.setAssignees([]);
  await f.setAssignees([f.amelia.id]);

  const rows = await f.assigneeActivityRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.feedVisible, true);
  assert.equal(rows[0]!.coalescedCount, 2);
  const payload = rows[0]!.payload as Record<string, unknown>;
  assert.deepEqual(payload.fromValue, [f.jacques.id]);
  assert.deepEqual(payload.toValue, [f.amelia.id]);
  assert.deepEqual(payload.assigneeNamesById, {
    [f.jacques.id]: "Jacques Nieuwoudt",
    [f.amelia.id]: "Amelia Stone",
  });
});
