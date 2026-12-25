import "../../test/setup.integration.js";
import { activityEvents, boardWatchers, cardAssignees, cardChecklistItems, cardChecklists, cardWatchers, cards, notifications, users } from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { createOverdueNotificationsForCards, createOverdueNotificationsForChecklistItems, runOverdueNotificationSweep } from "../../lib/overdue-notifications.js";
import { seed } from "../../test/notifications-fixtures.js";

async function overdueRowsForCard(cardId: string) {
  return db
    .select()
    .from(notifications)
    .where(and(eq(notifications.cardId, cardId), eq(notifications.reason, "overdue")));
}

async function overdueActivitiesForCard(cardId: string) {
  return db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityType, "card"), eq(activityEvents.entityId, cardId), eq(activityEvents.action, "overdue")));
}

function userIds(rows: { userId: string }[]) {
  return rows.map((row) => row.userId).sort();
}

void test("overdue notification sweep ignores completed cards", async () => {
  const f = await seed();
  const [completedOverdue] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Done late",
      position: "2000.0000000000",
      createdById: f.owner.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
      completedAt: new Date("2026-05-21T10:00:00.000Z"),
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: completedOverdue!.id, userId: f.member.id });

  const inserted = await runOverdueNotificationSweep();
  assert.equal(inserted, 0);

  const rows = await db.select().from(notifications).where(eq(notifications.cardId, completedOverdue!.id));
  assert.equal(rows.length, 0);
});

void test("overdue notification sweep notifies assignees, card watchers, and board watchers once per user", async () => {
  const f = await seed();

  const [overdueCard] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Late watched task",
      position: "2000.0000000000",
      createdById: f.owner.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: overdueCard!.id, userId: f.member.id });
  await db.insert(cardWatchers).values({ cardId: overdueCard!.id, userId: f.member.id });
  await db.insert(cardWatchers).values({ cardId: overdueCard!.id, userId: f.other.id });
  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.owner.id });
  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.other.id });

  const inserted = await runOverdueNotificationSweep();
  assert.equal(inserted, 3);

  const rows = await overdueRowsForCard(overdueCard!.id);
  assert.deepEqual(userIds(rows), [f.member.id, f.other.id, f.owner.id].sort());
});

void test("overdue notification sweep records one system activity per card due date", async () => {
  const f = await seed();

  const [overdueCard] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Late activity task",
      position: "2000.0000000000",
      createdById: f.owner.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "morning",
      dueDateTimezone: "Europe/Dublin",
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: overdueCard!.id, userId: f.member.id });

  assert.equal(await runOverdueNotificationSweep(), 1);
  assert.equal(await runOverdueNotificationSweep(), 0);

  const activities = await overdueActivitiesForCard(overdueCard!.id);
  assert.equal(activities.length, 1);
  assert.equal(activities[0]!.actorKind, "system");
  assert.equal(activities[0]!.actorId, null);
  assert.equal(activities[0]!.boardId, f.publicBoard.id);
  assert.equal(activities[0]!.workspaceId, f.workspace.id);
  assert.deepEqual(activities[0]!.payload, {
    dueDateLocalDate: "2026-05-20",
    dueDateSlot: "morning",
    dueDateTimezone: "Europe/Dublin",
  });
});

void test("overdue notification checks use the card due date timezone, not the recipient timezone", async () => {
  const f = await seed();

  const [card] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Late in Los Angeles",
      position: "3000.0000000000",
      createdById: f.owner.id,
      dueDateLocalDate: "2026-05-24",
      dueDateSlot: "anyTime",
      dueDateTimezone: "America/Los_Angeles",
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: card!.id, userId: f.member.id });

  assert.equal(await createOverdueNotificationsForCards(db, [card!.id], new Date("2026-05-25T03:59:00Z")), 0);
  assert.equal(await createOverdueNotificationsForCards(db, [card!.id], new Date("2026-05-25T04:00:00Z")), 1);
});

void test("setting and clearing a card due date stores the actor timezone", async () => {
  const f = await seed();
  await db.update(users).set({ timezone: "America/New_York" }).where(eq(users.id, f.member.id));

  const setRes = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.publicCard.id}`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { dueDateLocalDate: "2026-05-26", dueDateSlot: "morning" },
  });
  assert.equal(setRes.statusCode, 200);
  assert.equal(setRes.json().dueDateTimezone, "America/New_York");

  const clearRes = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.publicCard.id}`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { dueDateLocalDate: null, dueDateSlot: null },
  });
  assert.equal(clearRes.statusCode, 200);
  assert.equal(clearRes.json().dueDateTimezone, null);
});

void test("setting an already-passed due date does not notify the person who set it", async () => {
  const f = await seed();
  await db.insert(cardWatchers).values({ cardId: f.publicCard.id, userId: f.member.id });
  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.other.id });

  const res = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.publicCard.id}`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { dueDateLocalDate: "2026-05-20", dueDateSlot: "anyTime" },
  });
  assert.equal(res.statusCode, 200);

  await createOverdueNotificationsForCards(db, [f.publicCard.id]);
  const recipients = userIds(await overdueRowsForCard(f.publicCard.id));
  assert.ok(recipients.includes(f.other.id));
  assert.ok(!recipients.includes(f.member.id));
});

void test("a due date set in the future still notifies its setter once it lapses", async () => {
  const f = await seed();
  await db.insert(cardWatchers).values({ cardId: f.publicCard.id, userId: f.member.id });

  const res = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.publicCard.id}`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { dueDateLocalDate: "2099-01-01", dueDateSlot: "anyTime" },
  });
  assert.equal(res.statusCode, 200);

  await createOverdueNotificationsForCards(db, [f.publicCard.id], new Date("2099-01-02T12:00:00Z"));
  assert.ok(userIds(await overdueRowsForCard(f.publicCard.id)).includes(f.member.id));
});

void test("a passed due date set during a support session still notifies the impersonated user", async () => {
  const f = await seed();
  await db.insert(cardWatchers).values({ cardId: f.publicCard.id, userId: f.member.id });
  await db.update(cards).set({ dueDateLocalDate: "2026-05-20", dueDateSlot: "anyTime", dueDateTimezone: "UTC" }).where(eq(cards.id, f.publicCard.id));
  await db.insert(activityEvents).values({
    boardId: f.publicBoard.id,
    workspaceId: f.workspace.id,
    actorId: f.member.id,
    actorKind: "support",
    entityType: "card",
    entityId: f.publicCard.id,
    action: "updated",
    payload: { dueDateLocalDate: "2026-05-20", dueDateSlot: "anyTime", dueDateTimezone: "UTC" },
  });

  await createOverdueNotificationsForCards(db, [f.publicCard.id]);
  assert.ok(userIds(await overdueRowsForCard(f.publicCard.id)).includes(f.member.id));
});

void test("a setter is notified when the card's due date has since changed without their write", async () => {
  const f = await seed();
  await db.insert(cardWatchers).values({ cardId: f.publicCard.id, userId: f.member.id });
  const res = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.publicCard.id}`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { dueDateLocalDate: "2026-05-20", dueDateSlot: "anyTime" },
  });
  assert.equal(res.statusCode, 200);
  await db.update(cards).set({ dueDateLocalDate: "2026-05-19" }).where(eq(cards.id, f.publicCard.id));

  await createOverdueNotificationsForCards(db, [f.publicCard.id]);
  assert.ok(userIds(await overdueRowsForCard(f.publicCard.id)).includes(f.member.id));
});

void test("completed cards do not keep overdue notifications visible", async () => {
  const f = await seed();

  const [overdueCard] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Late task",
      position: "2000.0000000000",
      createdById: f.owner.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: overdueCard!.id, userId: f.member.id });

  const inserted = await runOverdueNotificationSweep();
  assert.equal(inserted, 1);

  const before = await f.app.inject({ method: "GET", url: "/notifications", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(before.statusCode, 200);
  assert.ok(before.json().items.some((n: { cardId: string | null; reason: string }) => n.cardId === overdueCard!.id && n.reason === "overdue"));

  const completed = await f.app.inject({
    method: "PATCH",
    url: `/cards/${overdueCard!.id}/completion`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);

  const rows = await db.select().from(notifications).where(eq(notifications.cardId, overdueCard!.id));
  assert.equal(rows.length, 0);

  const after = await f.app.inject({ method: "GET", url: "/notifications?includeRead=true", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(after.statusCode, 200);
  assert.equal(after.json().items.some((n: { cardId: string | null; reason: string }) => n.cardId === overdueCard!.id && n.reason === "overdue"), false);

  const count = await f.app.inject({ method: "GET", url: "/notifications/unread-count", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(count.statusCode, 200);
  assert.equal(count.json().count, 1);
});

void test("uncompleting a still-overdue card immediately recreates overdue notifications for current recipients", async () => {
  const f = await seed();

  const [overdueCard] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Late reopened task",
      position: "2000.0000000000",
      createdById: f.owner.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: overdueCard!.id, userId: f.member.id });
  await db.insert(cardWatchers).values({ cardId: overdueCard!.id, userId: f.other.id });
  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.owner.id });

  assert.equal(await runOverdueNotificationSweep(), 3);
  const beforeComplete = await overdueRowsForCard(overdueCard!.id);
  assert.deepEqual(userIds(beforeComplete), [f.member.id, f.other.id, f.owner.id].sort());

  const completed = await f.app.inject({
    method: "PATCH",
    url: `/cards/${overdueCard!.id}/completion`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);
  assert.equal((await overdueRowsForCard(overdueCard!.id)).length, 0);

  await db.delete(cardWatchers).where(and(eq(cardWatchers.cardId, overdueCard!.id), eq(cardWatchers.userId, f.other.id)));
  const uncompleted = await f.app.inject({
    method: "PATCH",
    url: `/cards/${overdueCard!.id}/completion`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { completed: false },
  });
  assert.equal(uncompleted.statusCode, 200);

  const reopenedRows = await overdueRowsForCard(overdueCard!.id);
  assert.deepEqual(userIds(reopenedRows), [f.member.id, f.owner.id].sort());
  assert.ok(reopenedRows.every((row) => row.readAt === null));

  const activities = await db
    .select({ action: activityEvents.action, coalescedCount: activityEvents.coalescedCount })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityType, "card"), eq(activityEvents.entityId, overdueCard!.id)));
  assert.deepEqual(
    activities.map((row) => ({ action: row.action, coalescedCount: row.coalescedCount })).sort((a, b) => a.action.localeCompare(b.action)),
    [
      { action: "completion:set", coalescedCount: 2 },
      { action: "overdue", coalescedCount: 1 },
    ],
  );
});

void test("bulk uncompletion immediately recreates overdue notifications for still-overdue cards", async () => {
  const f = await seed();

  const [overdueCard] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Late bulk reopened task",
      position: "2000.0000000000",
      createdById: f.owner.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: overdueCard!.id, userId: f.member.id });
  await db.insert(cardWatchers).values({ cardId: overdueCard!.id, userId: f.other.id });
  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.owner.id });

  assert.equal(await runOverdueNotificationSweep(), 3);

  const completed = await f.app.inject({
    method: "POST",
    url: `/boards/${f.publicBoard.id}/lists/${f.publicCard.listId}/cards/completion`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);
  assert.equal((await overdueRowsForCard(overdueCard!.id)).length, 0);

  await db.delete(cardWatchers).where(and(eq(cardWatchers.cardId, overdueCard!.id), eq(cardWatchers.userId, f.other.id)));
  const uncompleted = await f.app.inject({
    method: "POST",
    url: `/boards/${f.publicBoard.id}/lists/${f.publicCard.listId}/cards/completion`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { completed: false },
  });
  assert.equal(uncompleted.statusCode, 200);

  const reopenedRows = await overdueRowsForCard(overdueCard!.id);
  assert.deepEqual(userIds(reopenedRows), [f.member.id, f.owner.id].sort());

  // The whole-list completion route coalesces like the single and bulk routes: completing and
  // then re-opening inside the 60s window collapses to one `completion:set` row, and because the
  // burst ends where it started that row is hidden from the human-facing feed. The overdue row is
  // written by the sweep and never coalesced.
  const activities = await db
    .select({ action: activityEvents.action, feedVisible: activityEvents.feedVisible })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityType, "card"), eq(activityEvents.entityId, overdueCard!.id)));
  assert.deepEqual(activities.map((row) => row.action).sort(), ["completion:set", "overdue"]);
  assert.equal(activities.find((row) => row.action === "completion:set")!.feedVisible, false);
});

void test("card and board watch endpoints enforce access, are idempotent, and delete only the current user's watch", async () => {
  const f = await seed();

  const publicCardWatch = await f.app.inject({ method: "PUT", url: `/cards/${f.publicCard.id}/watch`, headers: { authorization: `Bearer ${f.memberToken}` }, payload: {} });
  assert.equal(publicCardWatch.statusCode, 200);
  const publicCardWatchAgain = await f.app.inject({ method: "PUT", url: `/cards/${f.publicCard.id}/watch`, headers: { authorization: `Bearer ${f.memberToken}` }, payload: {} });
  assert.equal(publicCardWatchAgain.statusCode, 200);
  assert.equal((await db.select().from(cardWatchers).where(eq(cardWatchers.cardId, f.publicCard.id))).length, 1);

  // `other` is not a member of the restricted board, so board-membership access control forbids
  // watching its cards.
  const otherBoardWatch = await f.app.inject({ method: "PUT", url: `/cards/${f.privateCard.id}/watch`, headers: { authorization: `Bearer ${f.otherToken}` }, payload: {} });
  assert.equal(otherBoardWatch.statusCode, 403);

  await db.insert(cardWatchers).values({ cardId: f.publicCard.id, userId: f.other.id });
  const deleteOwn = await f.app.inject({ method: "DELETE", url: `/cards/${f.publicCard.id}/watch`, headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(deleteOwn.statusCode, 200);
  const remainingCardWatches = await db.select().from(cardWatchers).where(eq(cardWatchers.cardId, f.publicCard.id));
  assert.deepEqual(remainingCardWatches.map((w) => w.userId), [f.other.id]);

  const publicBoardWatch = await f.app.inject({ method: "PUT", url: `/boards/${f.publicBoard.id}/watch`, headers: { authorization: `Bearer ${f.memberToken}` }, payload: {} });
  assert.equal(publicBoardWatch.statusCode, 204);
  const publicBoardWatchAgain = await f.app.inject({ method: "PUT", url: `/boards/${f.publicBoard.id}/watch`, headers: { authorization: `Bearer ${f.memberToken}` }, payload: {} });
  assert.equal(publicBoardWatchAgain.statusCode, 204);
  assert.equal((await db.select().from(boardWatchers).where(eq(boardWatchers.boardId, f.publicBoard.id))).length, 1);

  const otherBoardBoardWatch = await f.app.inject({ method: "PUT", url: `/boards/${f.privateBoard.id}/watch`, headers: { authorization: `Bearer ${f.otherToken}` }, payload: {} });
  assert.equal(otherBoardBoardWatch.statusCode, 403);

  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.other.id });
  const deleteBoardOwn = await f.app.inject({ method: "DELETE", url: `/boards/${f.publicBoard.id}/watch`, headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(deleteBoardOwn.statusCode, 204);
  const remainingBoardWatches = await db.select().from(boardWatchers).where(eq(boardWatchers.boardId, f.publicBoard.id));
  assert.deepEqual(remainingBoardWatches.map((w) => w.userId), [f.other.id]);
});

void test("card and board watcher list endpoints enforce access and return sorted watcher users", async () => {
  const f = await seed();
  await db.update(users).set({ displayName: "Zed" }).where(eq(users.id, f.owner.id));
  await db.update(users).set({ displayName: "Ada" }).where(eq(users.id, f.member.id));
  await db.insert(cardWatchers).values([
    { cardId: f.publicCard.id, userId: f.owner.id },
    { cardId: f.publicCard.id, userId: f.member.id },
  ]);
  await db.insert(boardWatchers).values([
    { boardId: f.publicBoard.id, userId: f.owner.id },
    { boardId: f.publicBoard.id, userId: f.member.id },
  ]);

  const cardWatchersResponse = await f.app.inject({ method: "GET", url: `/cards/${f.publicCard.id}/watchers`, headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(cardWatchersResponse.statusCode, 200);
  assert.deepEqual(cardWatchersResponse.json().map((row: { userId: string; displayName: string; avatarUrl: string | null }) => row), [
    { userId: f.member.id, displayName: "Ada", avatarUrl: null },
    { userId: f.owner.id, displayName: "Zed", avatarUrl: null },
  ]);

  const boardWatchersResponse = await f.app.inject({ method: "GET", url: `/boards/${f.publicBoard.id}/watchers`, headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(boardWatchersResponse.statusCode, 200);
  assert.deepEqual(boardWatchersResponse.json().map((row: { userId: string; displayName: string; avatarUrl: string | null }) => row), [
    { userId: f.member.id, displayName: "Ada", avatarUrl: null },
    { userId: f.owner.id, displayName: "Zed", avatarUrl: null },
  ]);

  // A non-member cannot list watchers on a board they cannot access.
  const otherBoardCardWatchers = await f.app.inject({ method: "GET", url: `/cards/${f.privateCard.id}/watchers`, headers: { authorization: `Bearer ${f.otherToken}` } });
  assert.equal(otherBoardCardWatchers.statusCode, 403);
  const otherBoardWatchers = await f.app.inject({ method: "GET", url: `/boards/${f.privateBoard.id}/watchers`, headers: { authorization: `Bearer ${f.otherToken}` } });
  assert.equal(otherBoardWatchers.statusCode, 403);
  const missingCard = await f.app.inject({ method: "GET", url: "/cards/00000000-0000-0000-0000-000000000000/watchers", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(missingCard.statusCode, 404);
});

async function checklistOverdueRowsForItem(itemId: string) {
  return db
    .select()
    .from(notifications)
    .where(and(eq(notifications.checklistItemId, itemId), eq(notifications.reason, "checklist_item_overdue")));
}

async function seedOverdueChecklistItem(f: Awaited<ReturnType<typeof seed>>, overrides?: { assigneeId?: string | null; completedAt?: Date | null }) {
  const [overdueCard] = await db
    .insert(cards)
    .values({
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      title: "Card with checklist",
      position: "3000.0000000000",
      createdById: f.owner.id,
    })
    .returning();
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: overdueCard!.id, title: "Steps", position: "1000.0000000000" })
    .returning();
  const [item] = await db
    .insert(cardChecklistItems)
    .values({
      checklistId: checklist!.id,
      text: "Ship it",
      position: "1000.0000000000",
      assigneeId: overrides && "assigneeId" in overrides ? overrides.assigneeId ?? null : f.member.id,
      completedAt: overrides?.completedAt ?? null,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
      dueDateTimezone: "UTC",
    })
    .returning();
  return { card: overdueCard!, checklist: checklist!, item: item! };
}

const overdueNow = new Date("2026-05-25T12:00:00.000Z");

void test("checklist item overdue sweep notifies only the assigned user", async () => {
  const f = await seed();
  const { card, item } = await seedOverdueChecklistItem(f);
  // A card watcher must NOT receive a checklist-item overdue notification.
  await db.insert(cardWatchers).values({ cardId: card.id, userId: f.other.id });

  const inserted = await createOverdueNotificationsForChecklistItems(db, [item.id], overdueNow);
  assert.equal(inserted, 1);

  const rows = await checklistOverdueRowsForItem(item.id);
  assert.deepEqual(userIds(rows), [f.member.id]);
});

void test("checklist item overdue sweep ignores completed items", async () => {
  const f = await seed();
  const { item } = await seedOverdueChecklistItem(f, { completedAt: new Date("2026-05-21T10:00:00.000Z") });

  const inserted = await createOverdueNotificationsForChecklistItems(db, [item.id], overdueNow);
  assert.equal(inserted, 0);
  assert.equal((await checklistOverdueRowsForItem(item.id)).length, 0);
});

void test("checklist item overdue sweep checks the item due date timezone, not the recipient", async () => {
  const f = await seed();
  const { card, item } = await seedOverdueChecklistItem(f);
  await db
    .update(cardChecklistItems)
    .set({ dueDateTimezone: "America/New_York", dueDateSlot: "endOfWorkDay" })
    .where(eq(cardChecklistItems.id, item.id));
  void card;

  assert.equal(await createOverdueNotificationsForChecklistItems(db, [item.id], new Date("2026-05-20T20:59:00.000Z")), 0);
  assert.equal(await createOverdueNotificationsForChecklistItems(db, [item.id], new Date("2026-05-20T21:00:00.000Z")), 1);
});

void test("completing an overdue checklist item clears its overdue notification", async () => {
  const f = await seed();
  const { card, checklist, item } = await seedOverdueChecklistItem(f);

  assert.equal(await createOverdueNotificationsForChecklistItems(db, [item.id], overdueNow), 1);
  assert.equal((await checklistOverdueRowsForItem(item.id)).length, 1);

  const completed = await f.app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);

  assert.equal((await checklistOverdueRowsForItem(item.id)).length, 0);
});
