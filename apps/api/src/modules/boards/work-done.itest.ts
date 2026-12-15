import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { activityEvents, boardMembers, boards, cardAssignees, cardChecklistItems, cardChecklists, cardLabelAssignments, cardLabels, cards, lists, users, workspaces } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { localDateInTimezone } from "../../lib/due-date.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";

const DAY_MS = 24 * 60 * 60 * 1000;

interface WorkDoneEvent {
  id: string;
  type: "created" | "moved" | "completed" | "checklistItemCompleted";
  at: string;
  card: { id: string; title: string };
  boardId: string;
  listId: string;
  // Card events
  actorUserId?: string | null;
  actorAvatarUserId?: string | null;
  actorName?: string;
  actorAvatarUrl?: string | null;
  // moved
  listPath?: string[];
  // checklistItemCompleted
  itemId?: string;
  text?: string;
  checklistTitle?: string;
  completedByUserId?: string | null;
  completedByName?: string;
  completedByAvatarUrl?: string | null;
}

void test("work-done emits created/moved/checklist events that day as separate rows", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user: owner } = await signupOwner(app, { orgName: "Acme Work Done", email: "owner-work-done@example.com", displayName: "Owner" });
  await db
    .update(users)
    .set({ avatarUrl: `/api/media/${owner.clientId}/avatars/owner.webp` })
    .where(eq(users.id, owner.id));

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<{ id: string }>();

  const [todoList] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(todoList);
  const [doingList] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Doing", position: "2000.0000000000" })
    .returning();
  assert.ok(doingList);

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  // The card now lives in Doing — it was created in To Do and moved today.
  const [card] = await db
    .insert(cards)
    .values({ listId: doingList.id, boardId: board.id, title: "Ship it", position: "1000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(card);

  const now = new Date();
  await db.insert(activityEvents).values([
    {
      boardId: board.id,
      workspaceId: workspace.id,
      actorId: owner.id,
      entityType: "card",
      entityId: card.id,
      action: "created",
      payload: { listId: todoList.id },
      createdAt: new Date(now.getTime() - 60_000),
      updatedAt: new Date(now.getTime() - 60_000),
    },
    {
      boardId: board.id,
      workspaceId: workspace.id,
      actorId: owner.id,
      entityType: "card",
      entityId: card.id,
      action: "moved",
      payload: { fromListId: todoList.id, toListId: doingList.id },
      createdAt: now,
      updatedAt: now,
    },
  ]);

  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, title: "Release checks", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const [completedItem] = await db
    .insert(cardChecklistItems)
    .values({
      checklistId: checklist.id,
      text: "Verify production deploy",
      position: "1000.0000000000",
      completedAt: now,
      completedById: owner.id,
    })
    .returning();
  assert.ok(completedItem);

  const [otherBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Other", position: "2000.0000000000" })
    .returning();
  assert.ok(otherBoard);
  const [otherCard] = await db
    .insert(cards)
    .values({ listId: doingList.id, boardId: otherBoard.id, title: "Other card", position: "1000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(otherCard);
  const [otherChecklist] = await db
    .insert(cardChecklists)
    .values({ cardId: otherCard.id, title: "Other checks", position: "1000.0000000000" })
    .returning();
  assert.ok(otherChecklist);
  await db.insert(cardChecklistItems).values({
    checklistId: otherChecklist.id,
    text: "Wrong board item",
    position: "1000.0000000000",
    completedAt: now,
    completedById: owner.id,
  });

  const [archivedCard] = await db
    .insert(cards)
    .values({ listId: doingList.id, boardId: board.id, title: "Archived card", position: "2000.0000000000", createdById: owner.id, archivedAt: now })
    .returning();
  assert.ok(archivedCard);
  const [archivedChecklist] = await db
    .insert(cardChecklists)
    .values({ cardId: archivedCard.id, title: "Archived checks", position: "1000.0000000000" })
    .returning();
  assert.ok(archivedChecklist);
  await db.insert(cardChecklistItems).values({
    checklistId: archivedChecklist.id,
    text: "Archived completed item",
    position: "1000.0000000000",
    completedAt: now,
    completedById: owner.id,
  });

  const from = new Date(now.getTime() - DAY_MS / 2).toISOString();
  const to = new Date(now.getTime() + DAY_MS / 2).toISOString();

  const res = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.statusCode, 200);
  const { events } = res.json<{ events: WorkDoneEvent[] }>();
  // created + moved are now separate rows, plus the checklist completion: 3 events.
  assert.equal(events.length, 3);
  // Sorted by `at` descending: the checklist item and move share `now`, the create is older.
  assert.equal(events[events.length - 1]!.type, "created", "oldest event is the create");

  const createdEvent = events.find((e) => e.type === "created");
  assert.ok(createdEvent);
  assert.equal(createdEvent.card.id, card.id);
  assert.equal(createdEvent.listId, doingList.id);
  assert.equal(createdEvent.actorUserId, owner.id);
  assert.equal(createdEvent.actorAvatarUserId, owner.id);
  assert.equal(createdEvent.actorName, "Owner");
  assert.match(createdEvent.actorAvatarUrl ?? "", /^http:\/\/api\.test\/api\/media\/[^/]+\/avatars\/owner\.webp\?t=.+&e=\d+$/);

  const movedEvent = events.find((e) => e.type === "moved");
  assert.ok(movedEvent);
  assert.equal(movedEvent.card.id, card.id);
  assert.deepEqual(movedEvent.listPath, [todoList.id, doingList.id]);
  assert.equal(movedEvent.actorUserId, owner.id);

  const checklistEvent = events.find((e) => e.type === "checklistItemCompleted");
  assert.ok(checklistEvent);
  assert.equal(checklistEvent.itemId, completedItem.id);
  assert.equal(checklistEvent.text, "Verify production deploy");
  assert.equal(checklistEvent.checklistTitle, "Release checks");
  assert.equal(checklistEvent.card.id, card.id);
  assert.equal(checklistEvent.card.title, "Ship it");
  assert.equal(checklistEvent.boardId, board.id);
  assert.equal(checklistEvent.listId, doingList.id);
  assert.equal(checklistEvent.completedByUserId, owner.id);
  assert.equal(checklistEvent.completedByName, "Owner");
  assert.match(checklistEvent.completedByAvatarUrl ?? "", /^http:\/\/api\.test\/api\/media\/[^/]+\/avatars\/owner\.webp\?t=.+&e=\d+$/);

  // Events are sorted by `at` descending.
  for (let i = 1; i < events.length; i += 1) {
    assert.ok(new Date(events[i - 1]!.at).getTime() >= new Date(events[i]!.at).getTime(), "descending by at");
  }

  const searched = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&q=${encodeURIComponent("production")}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(searched.statusCode, 200);
  const searchedBody = searched.json<{ events: WorkDoneEvent[] }>();
  // "production" matches only the checklist item text, not the card title.
  assert.deepEqual(searchedBody.events.map((e) => e.type), ["checklistItemCompleted"]);
  assert.equal(searchedBody.events[0]?.itemId, completedItem.id);

  const keySearch = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&q=${encodeURIComponent(card.key.toLowerCase())}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(keySearch.statusCode, 200);
  assert.deepEqual(new Set(keySearch.json<{ events: WorkDoneEvent[] }>().events.map((event) => event.card.id)), new Set([card.id]));

  const historicalKey = card.key;
  await db.update(workspaces).set({ cardKeyPrefix: "OPS" }).where(eq(workspaces.id, workspace.id));
  const historicalKeySearch = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&q=${encodeURIComponent(historicalKey.toLowerCase())}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(historicalKeySearch.statusCode, 200);
  assert.deepEqual(new Set(historicalKeySearch.json<{ events: WorkDoneEvent[] }>().events.map((event) => event.card.id)), new Set([card.id]));

  // A day with no activity returns no events.
  const quietFrom = new Date(now.getTime() - 5 * DAY_MS).toISOString();
  const quietTo = new Date(now.getTime() - 5 * DAY_MS + DAY_MS / 2).toISOString();
  const quiet = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(quietFrom)}&to=${encodeURIComponent(quietTo)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(quiet.statusCode, 200);
  assert.deepEqual(quiet.json<{ events: WorkDoneEvent[] }>(), { events: [] });

  // Any past day can be opened, however old: a completed-cards grid reaches back a year.
  const oldFrom = new Date(now.getTime() - 300 * DAY_MS).toISOString();
  const oldTo = new Date(now.getTime() - 300 * DAY_MS + DAY_MS / 2).toISOString();
  const old = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(oldFrom)}&to=${encodeURIComponent(oldTo)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(old.statusCode, 200);
  assert.deepEqual(old.json<{ events: WorkDoneEvent[] }>(), { events: [] });

  // A window starting in the future is still rejected.
  const futureFrom = new Date(now.getTime() + DAY_MS).toISOString();
  const futureTo = new Date(now.getTime() + 2 * DAY_MS).toISOString();
  const future = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(futureFrom)}&to=${encodeURIComponent(futureTo)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(future.statusCode, 400);
});

/** Minimal board/list scaffold for the focused coalesce/completion tests below. */
async function seedBoard(email: string) {
  const app = await buildIntegrationServer();
  const { accessToken, user: owner } = await signupOwner(app, { orgName: "Acme", email, displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<{ id: string }>();

  const [todoList] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(todoList);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  return { app, accessToken, owner, workspace, todoList, board };
}

void test("work-done only returns directly or checklist-assigned cards to restricted members", async () => {
  const { app, owner, workspace, todoList, board } = await seedBoard("restricted-work-done@example.com");
  const [workspaceRow] = await db.select({ clientId: workspaces.clientId }).from(workspaces).where(eq(workspaces.id, workspace.id)).limit(1);
  assert.ok(workspaceRow);
  const [restrictedUser] = await insertTestUsers(db, {
    clientId: workspaceRow.clientId,
    email: "restricted-history@example.com",
    passwordHash: "hash",
    displayName: "Restricted",
  }).returning();
  assert.ok(restrictedUser);
  await db.insert(boardMembers).values({ boardId: board.id, userId: restrictedUser.id, role: "observer", assignedItemsOnly: true });

  const [directCard, checklistCard, hiddenCard] = await db.insert(cards).values([
    { listId: todoList.id, boardId: board.id, title: "Direct work", position: "1000.0000000000", createdById: owner.id },
    { listId: todoList.id, boardId: board.id, title: "Checklist work", position: "2000.0000000000", createdById: owner.id },
    { listId: todoList.id, boardId: board.id, title: "Hidden work", position: "3000.0000000000", createdById: owner.id },
  ]).returning();
  assert.ok(directCard && checklistCard && hiddenCard);
  await db.insert(cardAssignees).values({ cardId: directCard.id, userId: restrictedUser.id });
  const [checklist] = await db.insert(cardChecklists).values({ cardId: checklistCard.id, title: "Owned tasks", position: "1000.0000000000" }).returning();
  assert.ok(checklist);
  await db.insert(cardChecklistItems).values({ checklistId: checklist.id, text: "My step", position: "1000.0000000000", assigneeId: restrictedUser.id });

  const now = new Date();
  await db.insert(activityEvents).values([directCard, checklistCard, hiddenCard].map((card) => ({
    boardId: board.id,
    workspaceId: workspace.id,
    actorId: owner.id,
    entityType: "card" as const,
    entityId: card.id,
    action: "created" as const,
    payload: {},
    createdAt: now,
    updatedAt: now,
  })));

  const token = app.jwt.sign({ sub: restrictedUser.id, cid: workspaceRow.clientId, role: "member" });
  const response = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(new Date(now.getTime() - DAY_MS / 2).toISOString())}&to=${encodeURIComponent(new Date(now.getTime() + DAY_MS / 2).toISOString())}`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.statusCode, 200);
  const ids = response.json<{ events: WorkDoneEvent[] }>().events.map((event) => event.card.id).sort();
  assert.deepEqual(ids, [directCard.id, checklistCard.id].sort());
});

void test("work-done draws agent rows as the person without crediting them, and API-key rows as the key", async () => {
  const { app, accessToken, owner, workspace, todoList, board } = await seedBoard("agent-avatar-work-done@example.com");
  const [agentCard] = await db
    .insert(cards)
    .values({ listId: todoList.id, boardId: board.id, title: "Agent card", position: "1000.0000000000", createdById: owner.id })
    .returning();
  const [syncCard] = await db
    .insert(cards)
    .values({ listId: todoList.id, boardId: board.id, title: "Synced card", position: "2000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(agentCard && syncCard);

  const now = new Date();
  await db.insert(activityEvents).values([
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, actorKind: "agent", agentName: "Claude",
      entityType: "card", entityId: agentCard.id, action: "completed", payload: {}, createdAt: now, updatedAt: now,
    },
    {
      // actorId on an API-key row is whoever created the key, not who acted.
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, actorKind: "apiKey", apiKeyName: "Trello Sync",
      entityType: "card", entityId: syncCard.id, action: "completed", payload: {}, createdAt: now, updatedAt: now,
    },
  ]);

  const from = new Date(now.getTime() - DAY_MS / 2).toISOString();
  const to = new Date(now.getTime() + DAY_MS / 2).toISOString();
  const res = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.statusCode, 200);
  const { events } = res.json<{ events: WorkDoneEvent[] }>();
  const agentEvent = events.find((e) => e.card.id === agentCard.id);
  const syncEvent = events.find((e) => e.card.id === syncCard.id);
  assert.ok(agentEvent && syncEvent);
  assert.equal(agentEvent.actorUserId, null);
  assert.equal(agentEvent.actorAvatarUserId, owner.id);
  assert.equal(syncEvent.actorUserId, null);
  assert.equal(syncEvent.actorAvatarUserId, null);
  assert.equal(syncEvent.actorName, "Trello Sync");
});

void test("work-done surfaces cards marked complete (both paths) and ignores un-completions", async () => {
  const { app, accessToken, owner, workspace, todoList, board } = await seedBoard("complete-work-done@example.com");

  // Bulk "complete list" path writes a plain `completed` action.
  const [bulkCard] = await db
    .insert(cards)
    .values({ listId: todoList.id, boardId: board.id, title: "Finish report", position: "1000.0000000000", createdById: owner.id })
    .returning();
  // Single-card toggle writes a coalesced `completion:set` with payload.toValue.
  const [toggledCard] = await db
    .insert(cards)
    .values({ listId: todoList.id, boardId: board.id, title: "Toggled task", position: "2000.0000000000", createdById: owner.id })
    .returning();
  const [reopenedViaSet] = await db
    .insert(cards)
    .values({ listId: todoList.id, boardId: board.id, title: "Reopened via set", position: "3000.0000000000", createdById: owner.id })
    .returning();
  const [uncompletedCard] = await db
    .insert(cards)
    .values({ listId: todoList.id, boardId: board.id, title: "Reopened task", position: "4000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(bulkCard && toggledCard && reopenedViaSet && uncompletedCard);

  const now = new Date();
  await db.insert(activityEvents).values([
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: bulkCard.id,
      action: "completed", payload: {}, createdAt: now, updatedAt: now,
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: toggledCard.id,
      action: "completion:set", payload: { toValue: true }, createdAt: now, updatedAt: now,
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: reopenedViaSet.id,
      action: "completion:set", payload: { toValue: false }, createdAt: now, updatedAt: now,
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: uncompletedCard.id,
      action: "uncompleted", payload: {}, createdAt: now, updatedAt: now,
    },
  ]);

  const from = new Date(now.getTime() - DAY_MS / 2).toISOString();
  const to = new Date(now.getTime() + DAY_MS / 2).toISOString();
  const res = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.statusCode, 200);
  const { events } = res.json<{ events: WorkDoneEvent[] }>();
  // Both completion paths surface; the `completion:set` un-completion and `uncompleted` are excluded.
  assert.ok(events.every((e) => e.type === "completed"));
  assert.deepEqual(
    events.map((e) => e.card.id).sort(),
    [bulkCard.id, toggledCard.id].sort(),
  );
});

void test("work-done coalesces consecutive same-card moves into one row", async () => {
  const { app, accessToken, owner, workspace, todoList, board } = await seedBoard("coalesce-work-done@example.com");

  const [listB] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Doing", position: "2000.0000000000" })
    .returning();
  const [listC] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Review", position: "3000.0000000000" })
    .returning();
  const [listD] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Done", position: "4000.0000000000" })
    .returning();
  assert.ok(listB && listC && listD);

  const [card] = await db
    .insert(cards)
    .values({ listId: listD.id, boardId: board.id, title: "Bounced card", position: "1000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(card);

  const now = new Date();
  await db.insert(activityEvents).values([
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "moved", payload: { fromListId: todoList.id, toListId: listB.id },
      createdAt: new Date(now.getTime() - 30_000), updatedAt: new Date(now.getTime() - 30_000),
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "moved", payload: { fromListId: listB.id, toListId: listC.id },
      createdAt: new Date(now.getTime() - 20_000), updatedAt: new Date(now.getTime() - 20_000),
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "moved", payload: { fromListId: listC.id, toListId: listD.id },
      createdAt: new Date(now.getTime() - 10_000), updatedAt: new Date(now.getTime() - 10_000),
    },
  ]);

  const from = new Date(now.getTime() - DAY_MS / 2).toISOString();
  const to = new Date(now.getTime() + DAY_MS / 2).toISOString();
  const res = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.statusCode, 200);
  const { events } = res.json<{ events: WorkDoneEvent[] }>();
  assert.equal(events.length, 1, "three moves coalesce into one row");
  const moved = events[0]!;
  assert.equal(moved.type, "moved");
  // The row keeps the full journey across every list the card passed through.
  assert.deepEqual(moved.listPath, [todoList.id, listB.id, listC.id, listD.id]);
});

void test("work-done does not coalesce moves that fall on different local days", async () => {
  const { app, accessToken, owner, workspace, todoList, board } = await seedBoard("cross-day-work-done@example.com");

  const [listB] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Doing", position: "2000.0000000000" })
    .returning();
  const [listC] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Done", position: "3000.0000000000" })
    .returning();
  assert.ok(listB && listC);

  const [card] = await db
    .insert(cards)
    .values({ listId: listC.id, boardId: board.id, title: "Two-day card", position: "1000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(card);

  // Two moves 24h apart with nothing between them. Keyed on the card alone, the coalescing run would
  // swallow the first move and report a single row stamped on the second day.
  const dayTwo = new Date();
  dayTwo.setUTCHours(12, 0, 0, 0);
  const dayOne = new Date(dayTwo.getTime() - DAY_MS);
  await db.insert(activityEvents).values([
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "moved", payload: { fromListId: todoList.id, toListId: listB.id },
      createdAt: dayOne, updatedAt: dayOne,
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "moved", payload: { fromListId: listB.id, toListId: listC.id },
      createdAt: dayTwo, updatedAt: dayTwo,
    },
  ]);

  const from = new Date(dayOne.getTime() - DAY_MS).toISOString();
  const to = new Date(dayTwo.getTime() + DAY_MS).toISOString();
  const res = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timeZone=UTC`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(res.statusCode, 200);
  const { events } = res.json<{ events: WorkDoneEvent[] }>();
  assert.equal(events.length, 2, "each day keeps its own move row");
  // Newest first, and each row carries only its own day's journey.
  assert.deepEqual(events[0]!.listPath, [listB.id, listC.id]);
  assert.deepEqual(events[1]!.listPath, [todoList.id, listB.id]);
  assert.notEqual(events[0]!.at.slice(0, 10), events[1]!.at.slice(0, 10));
});

void test("work-done summary buckets every event type into the requested zone's calendar days", async () => {
  const { app, accessToken, owner, workspace, todoList, board } = await seedBoard("summary-work-done@example.com");

  const [doneList] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Done", position: "2000.0000000000" })
    .returning();
  assert.ok(doneList);

  const [card] = await db
    .insert(cards)
    .values({ listId: doneList.id, boardId: board.id, title: "Late night ship", position: "1000.0000000000", createdById: owner.id })
    .returning();
  assert.ok(card);

  // 22:00 UTC on a recent day. In UTC that is still that day; in Pacific/Auckland (UTC+12/13) it is
  // already the next one — the same row must land on a different square depending on the viewer's
  // zone. Anchored to `now` rather than a fixed calendar date because the route rejects any window
  // starting more than WORK_DONE_MAX_DAYS ago, which a hard-coded date silently ages into.
  const at = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
  at.setUTCHours(22, 0, 0, 0);
  const utcDay = at.toISOString().slice(0, 10);
  const aucklandDay = localDateInTimezone(at, "Pacific/Auckland");
  assert.notEqual(utcDay, aucklandDay, "22:00 UTC must fall on the next Auckland day for this test to mean anything");
  await db.insert(activityEvents).values([
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "created", payload: { listId: doneList.id },
      createdAt: at, updatedAt: at,
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "moved", payload: { fromListId: todoList.id, toListId: doneList.id },
      createdAt: at, updatedAt: at,
    },
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "completion:set", payload: { toValue: true },
      createdAt: at, updatedAt: at,
    },
    // An un-completion must never read as delivery.
    {
      boardId: board.id, workspaceId: workspace.id, actorId: owner.id, entityType: "card", entityId: card.id,
      action: "completion:set", payload: { toValue: false },
      createdAt: at, updatedAt: at,
    },
  ]);
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, title: "Release checks", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  await db.insert(cardChecklistItems).values({
    checklistId: checklist.id,
    text: "Verify deploy",
    position: "1000.0000000000",
    completedAt: at,
    completedById: owner.id,
  });

  const from = new Date(at.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString();
  const to = new Date(at.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString();
  const query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

  const utc = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done/summary?${query}&timeZone=UTC`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(utc.statusCode, 200);
  assert.deepEqual(utc.json<{ days: unknown[] }>().days, [{
    date: utcDay,
    created: 1,
    moved: 1,
    completed: 1,
    checklistItemCompleted: 1,
  }]);

  const auckland = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done/summary?${query}&timeZone=${encodeURIComponent("Pacific/Auckland")}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(auckland.statusCode, 200);
  assert.deepEqual(auckland.json<{ days: unknown[] }>().days, [{
    date: aucklandDay,
    created: 1,
    moved: 1,
    completed: 1,
    checklistItemCompleted: 1,
  }]);
});

void test("work-done summary counts exclude cards a restricted member cannot see", async () => {
  const { app, owner, workspace, todoList, board } = await seedBoard("summary-restricted-work-done@example.com");
  const [workspaceRow] = await db.select({ clientId: workspaces.clientId }).from(workspaces).where(eq(workspaces.id, workspace.id)).limit(1);
  assert.ok(workspaceRow);
  const [restrictedUser] = await insertTestUsers(db, {
    clientId: workspaceRow.clientId,
    email: "restricted-summary@example.com",
    passwordHash: "hash",
    displayName: "Restricted",
  }).returning();
  assert.ok(restrictedUser);
  await db.insert(boardMembers).values({ boardId: board.id, userId: restrictedUser.id, role: "observer", assignedItemsOnly: true });

  const [doneList] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Done", position: "2000.0000000000" })
    .returning();
  assert.ok(doneList);

  const [mineCard, hiddenCard] = await db.insert(cards).values([
    { listId: doneList.id, boardId: board.id, title: "Mine", position: "1000.0000000000", createdById: owner.id },
    { listId: doneList.id, boardId: board.id, title: "Hidden", position: "2000.0000000000", createdById: owner.id },
  ]).returning();
  assert.ok(mineCard && hiddenCard);
  await db.insert(cardAssignees).values({ cardId: mineCard.id, userId: restrictedUser.id });

  const at = new Date();
  await db.insert(activityEvents).values([mineCard, hiddenCard].map((card) => ({
    boardId: board.id,
    workspaceId: workspace.id,
    actorId: owner.id,
    entityType: "card" as const,
    entityId: card.id,
    action: "moved" as const,
    payload: { fromListId: todoList.id, toListId: doneList.id },
    createdAt: at,
    updatedAt: at,
  })));

  const restrictedToken = app.jwt.sign({ sub: restrictedUser.id, cid: workspaceRow.clientId, role: "member" });

  const from = new Date(at.getTime() - DAY_MS).toISOString();
  const to = new Date(at.getTime() + DAY_MS).toISOString();
  const res = await app.inject({
    method: "GET",
    url: `/boards/${board.id}/work-done/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timeZone=UTC`,
    headers: { authorization: `Bearer ${restrictedToken}` },
  });
  assert.equal(res.statusCode, 200);
  const { days } = res.json<{ days: { date: string; moved: number; completed: number }[] }>();
  // Only the assigned card contributes: an aggregate that counted the hidden card would let a
  // restricted member infer the volume of work they cannot see.
  assert.equal(days.length, 1);
  assert.equal(days[0]!.moved, 1);
});

void test("work-done summary narrows by list and label like the timeline it sits above", async () => {
  const { app, accessToken, owner, workspace, todoList, board } = await seedBoard("summary-filtered-work-done@example.com");

  const [doneList] = await db
    .insert(lists)
    .values({ workspaceId: workspace.id, name: "Done", position: "2000.0000000000" })
    .returning();
  assert.ok(doneList);
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: workspace.id, name: "Billing", color: "blue", position: "1000.0000000000" })
    .returning();
  assert.ok(label);

  const [labelled, plain] = await db.insert(cards).values([
    { listId: doneList.id, boardId: board.id, title: "Labelled", position: "1000.0000000000", createdById: owner.id },
    { listId: doneList.id, boardId: board.id, title: "Plain", position: "2000.0000000000", createdById: owner.id },
  ]).returning();
  assert.ok(labelled && plain);
  await db.insert(cardLabelAssignments).values({ cardId: labelled.id, labelId: label.id });

  const at = new Date();
  await db.insert(activityEvents).values([labelled, plain].map((card) => ({
    boardId: board.id,
    workspaceId: workspace.id,
    actorId: owner.id,
    entityType: "card" as const,
    entityId: card.id,
    action: "moved" as const,
    payload: { fromListId: todoList.id, toListId: doneList.id },
    createdAt: at,
    updatedAt: at,
  })));

  const window = `from=${encodeURIComponent(new Date(at.getTime() - DAY_MS).toISOString())}`
    + `&to=${encodeURIComponent(new Date(at.getTime() + DAY_MS).toISOString())}&timeZone=UTC`;
  const summary = async (extra: string) => {
    const res = await app.inject({
      method: "GET",
      url: `/boards/${board.id}/work-done/summary?${window}${extra}`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<{ days: { moved: number }[] }>().days;
  };

  // Unfiltered, both cards moved.
  assert.equal((await summary(""))[0]!.moved, 2);
  // A label filter must narrow the aggregate, or the strip would overstate the filtered timeline.
  // A single occurrence arrives as a bare string rather than an array — the common case when
  // filtering by one label — so the contract has to accept both forms.
  assert.equal((await summary(`&labelIds=${label.id}`))[0]!.moved, 1);
  assert.equal((await summary(`&labelIds=${label.id}&labelIds=${crypto.randomUUID()}`))[0]!.moved, 1);
  // A list the cards have left yields no activity at all.
  assert.deepEqual(await summary(`&listIds=${todoList.id}`), []);
  assert.equal((await summary(`&listIds=${doneList.id}`))[0]!.moved, 2);
  // The only actor here is the owner, so filtering to them changes nothing...
  assert.equal((await summary(`&actorIds=${owner.id}`))[0]!.moved, 2);
  // ...while filtering to anyone else empties it.
  assert.deepEqual(await summary(`&actorIds=${crypto.randomUUID()}`), []);

  // A "move to Done" automation completes the card with no actor. Filtered to a person, the strip
  // credits it to the card's assignee, as Home and the profile card do, and to nobody else.
  await db.insert(cardAssignees).values({ cardId: labelled.id, userId: owner.id });
  await db.insert(activityEvents).values({
    boardId: board.id,
    workspaceId: workspace.id,
    actorId: null,
    actorKind: "system",
    entityType: "card",
    entityId: labelled.id,
    action: "completed",
    payload: {},
    createdAt: at,
    updatedAt: at,
  });
  const completedFor = async (extra: string) =>
    ((await summary(extra)) as { completed?: number }[])[0]?.completed ?? 0;
  assert.equal(await completedFor(`&actorIds=${owner.id}`), 1);
  assert.equal(await completedFor(`&actorIds=${crypto.randomUUID()}`), 0);
});
