import "../../test/setup.integration.js";
import type { CardRecurrenceDetail } from "@kanera/shared/dto";
import { activityEvents, automationActions, automations, boardMembers, boards, cardAssignees, cardAttachments, cardChecklistItems, cardChecklists, cardLabelAssignments, cardRecurrenceRuns, cardRecurrences, cards, clients, comments, emailQueue, lists, cardLabels, notifications, users, workspaceMembers } from "@kanera/shared/schema";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { impactFromPlanActions, previewDowngradeImpact } from "../../lib/billing-emails.js";
import { runDueCardRecurrences } from "../../lib/card-recurrence-run.js";
import { refreshScheduledRunTimes } from "../../lib/card-recurrence.js";
import { convertClientPlan } from "../../lib/plan-conversion.js";
import { waitForNotificationFanoutForTests } from "../../lib/notifications.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { waitForBoardOutboxEvents } from "../../test/cards-fixtures.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";

const DAY = 86_400_000;
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: string, days: number) => isoDate(new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY));
const today = () => isoDate(new Date());
/** 07:00 UTC on a date, plus a minute: when a scheduled card for that date is due. Test users are in UTC. */
const morningOf = (date: string) => new Date(`${date}T07:01:00Z`);

async function setup(seed: string) {
  const app = await buildIntegrationServer();
  const { auth, user } = await signupOwner(app, { seed: `recur-${seed}` });
  await db.update(users).set({ timezone: "UTC" }).where(eq(users.id, user.id));
  const workspace = (await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: `Recur ${seed}` } })).json<{ id: string }>();
  const board = (await app.inject({ method: "POST", url: `/workspaces/${workspace.id}/boards`, headers: auth, payload: { name: "Board" } })).json<{ id: string }>();
  const boardLists = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).orderBy(asc(lists.position));
  const createCard = async (payload: Record<string, unknown> = {}, listId = boardLists[0]!.id) => {
    const res = await app.inject({ method: "POST", url: `/boards/${board.id}/lists/${listId}/cards`, headers: auth, payload: { title: "Weekly report", ...payload } });
    assert.equal(res.statusCode, 201, res.body);
    return res.json<{ id: string; key: string }>();
  };
  const setRule = async (cardId: string, payload: Record<string, unknown>) => app.inject({ method: "PUT", url: `/cards/${cardId}/recurrence`, headers: auth, payload });
  const getRule = async (cardId: string) => (await app.inject({ method: "GET", url: `/cards/${cardId}/recurrence`, headers: auth })).json<CardRecurrenceDetail>();
  const complete = async (cardId: string, completed = true) => {
    const res = await app.inject({ method: "PATCH", url: `/cards/${cardId}/completion`, headers: auth, payload: { completed } });
    assert.ok(res.statusCode < 300, res.body);
  };
  const archive = async (cardId: string, archived = true) => {
    const res = await app.inject({ method: "PATCH", url: `/cards/${cardId}/archive`, headers: auth, payload: { archived } });
    assert.ok(res.statusCode < 300, res.body);
    return res;
  };
  const sweep = (now = new Date()) => runDueCardRecurrences({ mailer: app.mailer, now });
  /** Cards on the board other than the ones named, oldest first. */
  const others = (...ids: string[]) => db.select().from(cards).where(and(eq(cards.boardId, board.id), ...ids.map((id) => ne(cards.id, id)))).orderBy(asc(cards.number));
  const seriesOf = async (cardId: string) => (await db.select().from(cardRecurrences).where(eq(cardRecurrences.currentCardId, cardId)))[0];
  return { app, auth, user, workspace, board, lists: boardLists, createCard, setRule, getRule, complete, archive, sweep, others, seriesOf };
}

const soon = () => new Date(Date.now() + 11_000);
const daily = { pattern: { frequency: "daily", interval: 1 } };
const dailyWhenDone = { ...daily, mode: "completion" };

void test("a scheduled card is created at 07:00 on its start date with its dates, content and series moved on", async () => {
  const ctx = await setup("schedule");
  const due = addDays(today(), 2);
  const [assignee, departed] = await insertTestUsers(db, [
    { clientId: ctx.user.clientId, email: "recur-assignee@example.com", passwordHash: "x", displayName: "Assignee" },
    { clientId: ctx.user.clientId, email: "recur-departed@example.com", passwordHash: "x", displayName: "Departed" },
  ]).returning();
  await db.insert(workspaceMembers).values([assignee!, departed!].map(({ id }) => ({ workspaceId: ctx.workspace.id, userId: id, role: "member" as const })));
  await db.insert(boardMembers).values([assignee!, departed!].map(({ id }) => ({ boardId: ctx.board.id, userId: id, role: "editor" as const })));
  const source = await ctx.createCard({ dueDateLocalDate: due, dueDateSlot: "morning", startDateLocalDate: addDays(due, -1) }, ctx.lists[1]!.id);
  const [label] = await db.insert(cardLabels).values({ workspaceId: ctx.workspace.id, name: "Finance", color: "blue", position: "1000.0000000000" }).returning();
  await db.insert(cardLabelAssignments).values({ cardId: source.id, labelId: label!.id });
  await db.insert(cardAssignees).values([assignee!, departed!].map(({ id }) => ({ cardId: source.id, userId: id })));
  await db.insert(comments).values({ cardId: source.id, authorId: ctx.user.id, body: "Not copied" });
  const [checklist] = await db.insert(cardChecklists).values({ cardId: source.id, title: "Steps", position: "1000.0000000000" }).returning();
  await db.insert(cardChecklistItems).values({ checklistId: checklist!.id, text: "Collect", position: "1000.0000000000", completedAt: new Date(), dueDateLocalDate: due, dueDateSlot: "endOfWorkDay", dueDateTimezone: "UTC" });
  await db.insert(cardAttachments).values({ clientId: ctx.user.clientId, cardId: source.id, uploadedById: ctx.user.id, fileName: "old.txt", fileKey: "missing/old.txt", mimeType: "text/plain", byteSize: 3, url: "/api/media/old.txt" });

  const set = await ctx.setRule(source.id, { pattern: { frequency: "weekly", weekdays: [new Date(`${due}T00:00:00Z`).getUTCDay()] } });
  assert.equal(set.statusCode, 200, set.body);
  const nextDue = addDays(due, 7);
  assert.equal(set.json<CardRecurrenceDetail>().recurrence?.nextDate, nextDue);
  // Someone who has since left the board is not assigned again.
  await db.delete(boardMembers).where(and(eq(boardMembers.boardId, ctx.board.id), eq(boardMembers.userId, departed!.id)));

  await ctx.sweep(new Date(`${addDays(nextDue, -1)}T06:59:00Z`));
  assert.equal((await ctx.others(source.id)).length, 0);
  await ctx.sweep(morningOf(addDays(nextDue, -1)));
  const [next, ...extra] = await ctx.others(source.id);
  assert.ok(next);
  assert.equal(extra.length, 0);
  assert.equal(next.title, "Weekly report");
  assert.equal(next.dueDateLocalDate, nextDue);
  assert.equal(next.dueDateSlot, "morning");
  assert.equal(next.startDateLocalDate, addDays(nextDue, -1));
  assert.equal(next.listId, ctx.lists[1]!.id);
  assert.equal(next.createdById, ctx.user.id);
  assert.equal(next.completedAt, null);
  assert.deepEqual((await db.select().from(cardLabelAssignments).where(eq(cardLabelAssignments.cardId, next.id))).map((row) => row.labelId), [label!.id]);
  assert.deepEqual((await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, next.id))).map((row) => row.userId), [assignee!.id]);
  assert.equal((await db.select().from(comments).where(eq(comments.cardId, next.id))).length, 0);
  assert.equal((await db.select().from(cardAttachments).where(eq(cardAttachments.cardId, next.id))).length, 0);
  const [item] = await db.select({ item: cardChecklistItems }).from(cardChecklistItems).innerJoin(cardChecklists, eq(cardChecklists.id, cardChecklistItems.checklistId)).where(eq(cardChecklists.cardId, next.id));
  assert.equal(item!.item.completedAt, null);
  assert.equal(item!.item.dueDateLocalDate, nextDue);

  // The series follows the new card, and the old one can still find it.
  const [old] = await db.select().from(cards).where(eq(cards.id, source.id));
  assert.equal(old!.recurrence, null);
  assert.equal(next.recurrence?.nextDate, addDays(nextDue, 7));
  const fromOld = await ctx.getRule(source.id);
  assert.equal(fromOld.currentCard?.id, next.id);
  assert.equal(fromOld.recurrence?.created, 1);
  assert.deepEqual(fromOld.runs.map((run) => [run.date, run.status, run.card?.key]), [[nextDue, "created", next.key]]);

  // The person given the card hears about it from Kanera; nobody hears about the bookkeeping.
  await waitForNotificationFanoutForTests();
  const told = await db.select({ userId: notifications.userId, cardId: notifications.cardId }).from(notifications).where(inArray(notifications.cardId, [source.id, next.id]));
  assert.deepEqual(told.filter((row) => row.userId === assignee!.id).map((row) => row.cardId), [next.id]);
  const mail = await db.select().from(emailQueue).where(and(eq(emailQueue.toEmail, assignee!.email), eq(emailQueue.type, "card_assigned")));
  assert.equal(mail.length, 1);
  assert.equal((mail[0]!.data as { actorName: string }).actorName, "Kanera");
  const [createdRow] = await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, next.id), eq(activityEvents.action, "created")));
  assert.equal(createdRow!.actorKind, "system");
  assert.equal((createdRow!.payload as { repeatedFromKey: string }).repeatedFromKey, source.key);

  const events = await waitForBoardOutboxEvents(ctx.board.id, ["card:created"]);
  const created = events.map((row) => row.payload as { card?: { id: string; recurrence: { nextDate: string } | null } }).filter((payload) => payload.card?.id === next.id);
  assert.equal(created[0]!.card!.recurrence?.nextDate, addDays(nextDue, 7));

  // Nothing more is due, however often the worker looks.
  await ctx.sweep(morningOf(addDays(nextDue, -1)));
  assert.equal((await ctx.others(source.id)).length, 1);
});

// Both cards of a history row go in one cascade. Two foreign keys to `card` made that a 500.
void test("a board whose repeating card has already repeated can be deleted", async () => {
  const ctx = await setup("deleteboard");
  const due = addDays(today(), 1);
  const source = await ctx.createCard({ dueDateLocalDate: due });
  await ctx.setRule(source.id, { pattern: { frequency: "daily" } });
  await ctx.sweep(morningOf(addDays(due, 1)));
  assert.equal((await ctx.others(source.id)).length, 1);
  await db.delete(boards).where(eq(boards.id, ctx.board.id));
  assert.equal((await db.select().from(cardRecurrenceRuns)).length, 0);
});

void test("two workers on the same date create one card", async () => {
  const ctx = await setup("race");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, daily);
  await Promise.all([ctx.sweep(morningOf(addDays(today(), 1))), ctx.sweep(morningOf(addDays(today(), 1)))]);
  assert.equal((await ctx.others(source.id)).length, 1);
});

void test("downtime makes one catch-up card and records the dates it missed", async () => {
  const ctx = await setup("downtime");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, daily);
  await ctx.sweep(morningOf(addDays(today(), 4)));
  const created = await ctx.others(source.id);
  assert.equal(created.length, 1);
  assert.equal(created[0]!.dueDateLocalDate, null);
  const { runs } = await ctx.getRule(created[0]!.id);
  assert.deepEqual(runs.map((run) => [run.date, run.status, run.reason]), [
    [addDays(today(), 4), "created", null],
    [addDays(today(), 3), "skipped", "missed"],
    [addDays(today(), 2), "skipped", "missed"],
    [addDays(today(), 1), "skipped", "missed"],
  ]);
});

void test("skip while open passes over a date and stays on the same card", async () => {
  const ctx = await setup("skip");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, { ...daily, skipIfOpen: true });
  await ctx.sweep(morningOf(addDays(today(), 1)));
  assert.equal((await ctx.others(source.id)).length, 0);
  assert.equal((await ctx.getRule(source.id)).recurrence?.nextDate, addDays(today(), 2));
  await ctx.complete(source.id);
  await ctx.sweep(morningOf(addDays(today(), 2)));
  const [next] = await ctx.others(source.id);
  assert.ok(next);
  assert.deepEqual((await ctx.getRule(next.id)).runs.map((run) => [run.status, run.reason]), [["created", null], ["skipped", "previousOpen"]]);
});

void test("completing creates the next card after ten seconds, and reopening in time prevents it", async () => {
  const ctx = await setup("completion");
  const due = addDays(today(), 3);
  const source = await ctx.createCard({ dueDateLocalDate: due });
  await ctx.setRule(source.id, dailyWhenDone);
  assert.equal((await ctx.getRule(source.id)).recurrence?.nextDate, null);

  await ctx.complete(source.id);
  await ctx.sweep();
  assert.equal((await ctx.others(source.id)).length, 0);
  await ctx.complete(source.id, false);
  await ctx.sweep(soon());
  assert.equal((await ctx.others(source.id)).length, 0);

  await ctx.complete(source.id);
  await ctx.sweep(soon());
  const [next, ...extra] = await ctx.others(source.id);
  assert.ok(next);
  assert.equal(extra.length, 0);
  // Counted from the day it was completed, not from the date it was due.
  assert.equal(next.dueDateLocalDate, addDays(today(), 1));

  // The series has moved on, so completing the old card again makes nothing.
  await ctx.complete(source.id, false);
  await ctx.complete(source.id);
  await ctx.sweep(soon());
  assert.equal((await ctx.others(source.id)).length, 1);
});

void test("a card without dates gets its due date, and a second completion that day gets a later one", async () => {
  const ctx = await setup("undated");
  const source = await ctx.createCard();
  assert.equal((await ctx.setRule(source.id, { mode: "completion", pattern: { frequency: "weekly", interval: 2 } })).statusCode, 200);
  await ctx.complete(source.id);
  await ctx.sweep(soon());
  const [first] = await ctx.others(source.id);
  assert.equal(first!.dueDateLocalDate, addDays(today(), 14));
  assert.equal(first!.dueDateSlot, "anyTime");
  assert.equal(first!.dueDateTimezone, "UTC");
  await ctx.complete(first!.id);
  await ctx.sweep(soon());
  const [second, ...extra] = await ctx.others(source.id, first!.id);
  assert.equal(second!.dueDateLocalDate, addDays(today(), 28));
  assert.equal(extra.length, 0);
  // A schedule taking over must not land on a date that already has its card.
  await ctx.setRule(second!.id, daily);
  assert.equal((await ctx.getRule(second!.id)).recurrence?.nextDate, addDays(today(), 29));
});

void test("completion mode refuses a rule that names a day", async () => {
  const ctx = await setup("shape");
  const source = await ctx.createCard();
  const refused = await ctx.setRule(source.id, { mode: "completion", pattern: { frequency: "weekly", interval: 1, weekdays: [1] } });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.equal((await ctx.setRule(source.id, { mode: "schedule", pattern: { frequency: "weekly", interval: 1 } })).statusCode, 400);
  assert.equal((await ctx.getRule(source.id)).recurrence, null);
});

void test("whole-list completion repeats the card, and archiving straight after does not lose it", async () => {
  const ctx = await setup("bulk");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, dailyWhenDone);
  const listId = ctx.lists[0]!.id;
  const res = await ctx.app.inject({ method: "POST", url: `/boards/${ctx.board.id}/lists/${listId}/cards/completion`, headers: ctx.auth, payload: { completed: true } });
  assert.ok(res.statusCode < 300, res.body);
  await ctx.archive(source.id);
  await ctx.sweep(soon());
  assert.equal((await ctx.others(source.id)).length, 1);
});

void test("an automation that completes new cards does not repeat them forever", async () => {
  const ctx = await setup("loop");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, dailyWhenDone);
  const [rule] = await db.insert(automations).values({ workspaceId: ctx.workspace.id, enabled: true, triggerType: "card_enters_list", triggerListId: ctx.lists[0]!.id, triggerSources: ["create", "move"], position: "1000.0000000000", createdById: ctx.user.id } as typeof automations.$inferInsert).returning();
  await db.insert(automationActions).values({ automationId: rule!.id, type: "set_completion", config: { completed: true }, position: "1000.0000000000" } as typeof automationActions.$inferInsert);
  await ctx.complete(source.id);
  await ctx.sweep(soon());
  const [next] = await ctx.others(source.id);
  assert.ok(next?.completedAt, "the automation ran on the new card");
  await ctx.sweep(new Date(Date.now() + 60_000));
  assert.equal((await ctx.others(source.id)).length, 1);
});

void test("archiving stops the series and restoring resumes it from today", async () => {
  const ctx = await setup("archive");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, daily);
  await ctx.archive(source.id);
  assert.equal((await ctx.getRule(source.id)).recurrence?.stopped, "archived");
  assert.equal((await db.select().from(cards).where(eq(cards.id, source.id)))[0]!.recurrence, null);
  await ctx.sweep(morningOf(addDays(today(), 3)));
  assert.equal((await ctx.others(source.id)).length, 0);
  const [archived] = await db.select().from(activityEvents).where(and(eq(activityEvents.entityId, source.id), eq(activityEvents.action, "archived")));
  assert.equal((archived!.payload as { recurrenceStopped?: boolean }).recurrenceStopped, true);

  const restored = await ctx.archive(source.id, false);
  assert.equal(restored.json<{ recurrence: { nextDate: string } }>().recurrence.nextDate, addDays(today(), 1));
  await ctx.sweep(morningOf(addDays(today(), 1)));
  assert.equal((await ctx.others(source.id)).length, 1);
});

void test("an archived target list is replaced by the first list", async () => {
  const ctx = await setup("list");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, { ...daily, listId: ctx.lists[1]!.id });
  await db.update(lists).set({ archivedAt: new Date() }).where(eq(lists.id, ctx.lists[1]!.id));
  await ctx.sweep(morningOf(addDays(today(), 1)));
  assert.equal((await ctx.others(source.id))[0]?.listId, ctx.lists[0]!.id);
});

void test("moving the card to another board takes the series along", async () => {
  const ctx = await setup("move");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, daily);
  const other = (await ctx.app.inject({ method: "POST", url: `/workspaces/${ctx.workspace.id}/boards`, headers: ctx.auth, payload: { name: "Other" } })).json<{ id: string }>();
  const moved = await ctx.app.inject({ method: "POST", url: `/cards/${source.id}/move-to-board`, headers: ctx.auth, payload: { boardId: other.id } });
  assert.ok(moved.statusCode < 300, moved.body);
  await ctx.sweep(morningOf(addDays(today(), 1)));
  assert.equal((await ctx.others()).length, 0);
  assert.equal((await db.select().from(cards).where(eq(cards.boardId, other.id))).length, 2);
});

void test("the rule ends after its number of new cards and can be set again", async () => {
  const ctx = await setup("ends");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, { ...daily, ends: { type: "after", count: 1 } });
  await ctx.sweep(morningOf(addDays(today(), 1)));
  const [last] = await ctx.others(source.id);
  assert.equal(last!.recurrence, null);
  assert.equal((await ctx.getRule(last!.id)).recurrence?.stopped, "ended");
  await ctx.sweep(morningOf(addDays(today(), 2)));
  assert.equal((await ctx.others(source.id)).length, 1);
  const again = await ctx.setRule(last!.id, { ...daily, ends: { type: "after", count: 1 } });
  assert.equal(again.statusCode, 200, again.body);
  assert.equal(again.json<CardRecurrenceDetail>().recurrence?.created, 0);
  const tooLate = await ctx.setRule(last!.id, { ...daily, ends: { type: "on", date: today() } });
  assert.equal(tooLate.statusCode, 400);
});

void test("moving the start date moves when the next card appears", async () => {
  const ctx = await setup("refresh");
  const due = addDays(today(), 10);
  const source = await ctx.createCard({ dueDateLocalDate: due });
  await ctx.setRule(source.id, { pattern: { frequency: "weekly", weekdays: [new Date(`${due}T00:00:00Z`).getUTCDay()] } });
  assert.equal((await ctx.seriesOf(source.id))!.nextRunAt?.toISOString(), `${addDays(due, 7)}T07:00:00.000Z`);
  await ctx.app.inject({ method: "PATCH", url: `/cards/${source.id}`, headers: ctx.auth, payload: { startDateLocalDate: addDays(due, -7) } });
  await refreshScheduledRunTimes(db, new Date(Date.now() + 1000));
  assert.equal((await ctx.seriesOf(source.id))!.nextRunAt?.toISOString(), `${due}T07:00:00.000Z`);
});

void test("with no list left, the date is recorded as failed and the series moves on", async () => {
  const ctx = await setup("failure");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, daily);
  await db.update(lists).set({ archivedAt: new Date() }).where(eq(lists.workspaceId, ctx.workspace.id));
  await ctx.sweep(morningOf(addDays(today(), 1)));
  assert.deepEqual((await ctx.getRule(source.id)).runs.map((run) => [run.status, run.reason]), [["failed", "noList"]]);
  assert.equal((await ctx.getRule(source.id)).recurrence?.nextDate, addDays(today(), 2));
});

void test("an unexpected error is retried every fifteen minutes, and given up on after three tries", async (t) => {
  const ctx = await setup("retry");
  // The database refuses the new card, as a fault anywhere in the copy would.
  const repair = async () => { await db.execute(sql`drop trigger if exists recur_fault on card`); };
  t.after(repair);
  const breakIt = async () => {
    await db.execute(sql`create or replace function recur_fault() returns trigger language plpgsql as $$ begin raise exception 'test fault'; end $$`);
    await db.execute(sql`create trigger recur_fault before insert on card for each row execute function recur_fault()`);
  };
  const source = await ctx.createCard();
  await ctx.setRule(source.id, daily);
  const [first, second] = [addDays(today(), 1), addDays(today(), 2)];
  const at = (date: string, minutes: number) => new Date(morningOf(date).getTime() + minutes * 60_000);

  await breakIt();
  await ctx.sweep(at(first, 0));
  assert.equal((await ctx.seriesOf(source.id))!.attempts, 1);
  await ctx.sweep(at(first, 14));
  assert.equal((await ctx.seriesOf(source.id))!.attempts, 1, "not tried again before its time");
  await ctx.sweep(at(first, 15));
  assert.equal((await ctx.seriesOf(source.id))!.attempts, 2);
  assert.deepEqual((await ctx.getRule(source.id)).runs, []);
  await ctx.sweep(at(first, 30));
  assert.deepEqual((await ctx.getRule(source.id)).runs.map((run) => [run.date, run.status, run.reason]), [[first, "failed", "error"]]);
  assert.equal((await ctx.seriesOf(source.id))!.nextDate, second);

  // The next date starts afresh, and a try that works leaves one card.
  await ctx.sweep(at(second, 0));
  await repair();
  await ctx.sweep(at(second, 15));
  const created = await ctx.others(source.id);
  assert.equal(created.length, 1);
  assert.equal((await ctx.seriesOf(created[0]!.id))!.attempts, 0);
});

void test("completing a card after its rule's end date ends the series without a new card", async () => {
  const ctx = await setup("over");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, { ...dailyWhenDone, ends: { type: "on", date: addDays(today(), 1) } });
  await ctx.complete(source.id);
  // As if it had been completed two days later, which leaves no room before the end.
  await db.update(cards).set({ completedAt: new Date(Date.now() + 2 * DAY) }).where(eq(cards.id, source.id));
  await ctx.sweep(soon());
  assert.equal((await ctx.others(source.id)).length, 0);
  assert.equal((await ctx.getRule(source.id)).recurrence?.stopped, "ended");
  assert.equal((await db.select().from(cards).where(eq(cards.id, source.id)))[0]!.recurrence, null);
});

void test("the series outlives the person who set it up, and only takes lists of its own workspace", async () => {
  const ctx = await setup("owner");
  const [editor] = await insertTestUsers(db, { clientId: ctx.user.clientId, email: "recur-editor@example.com", passwordHash: "x", displayName: "Editor" }).returning();
  await db.insert(workspaceMembers).values({ workspaceId: ctx.workspace.id, userId: editor!.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: ctx.board.id, userId: editor!.id, role: "editor" });
  const source = await ctx.createCard({ startDateLocalDate: today() });
  const headers = { authorization: `Bearer ${ctx.app.jwt.sign({ sub: editor!.id, cid: ctx.user.clientId, role: "member" })}` };
  const elsewhere = (await ctx.app.inject({ method: "POST", url: "/workspaces", headers: ctx.auth, payload: { name: "Elsewhere" } })).json<{ id: string }>();
  const [foreign] = await db.select().from(lists).where(eq(lists.workspaceId, elsewhere.id)).limit(1);
  const put = (payload: Record<string, unknown>) => ctx.app.inject({ method: "PUT", url: `/cards/${source.id}/recurrence`, headers, payload });
  assert.equal((await put({ ...daily, listId: foreign!.id })).statusCode, 400);
  assert.equal((await put(daily)).statusCode, 200);
  await db.delete(boardMembers).where(eq(boardMembers.userId, editor!.id));
  await ctx.sweep(morningOf(addDays(today(), 1)));
  const [next] = await ctx.others(source.id);
  assert.equal(next!.createdById, ctx.user.id);
  // A card with only a start date keeps to that.
  assert.deepEqual([next!.startDateLocalDate, next!.dueDateLocalDate], [addDays(today(), 1), null]);
});

void test("clearing removes the rule, and only editors may change it", async () => {
  const ctx = await setup("clear");
  const source = await ctx.createCard();
  await ctx.setRule(source.id, daily);
  const [observer] = await insertTestUsers(db, { clientId: ctx.user.clientId, email: "recur-observer@example.com", passwordHash: "x", displayName: "Observer" }).returning();
  await db.insert(workspaceMembers).values({ workspaceId: ctx.workspace.id, userId: observer!.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: ctx.board.id, userId: observer!.id, role: "observer" });
  const observerAuth = { authorization: `Bearer ${ctx.app.jwt.sign({ sub: observer!.id, cid: ctx.user.clientId, role: "member" })}` };
  assert.equal((await ctx.app.inject({ method: "GET", url: `/cards/${source.id}/recurrence`, headers: observerAuth })).statusCode, 200);
  assert.equal((await ctx.app.inject({ method: "PUT", url: `/cards/${source.id}/recurrence`, headers: observerAuth, payload: daily })).statusCode, 403);
  assert.equal((await ctx.app.inject({ method: "DELETE", url: `/cards/${source.id}/recurrence`, headers: observerAuth })).statusCode, 403);

  const cleared = await ctx.app.inject({ method: "DELETE", url: `/cards/${source.id}/recurrence`, headers: ctx.auth });
  assert.deepEqual(cleared.json(), { recurrence: null, currentCard: null, runs: [] });
  assert.equal((await db.select().from(cards).where(eq(cards.id, source.id)))[0]!.recurrence, null);
  assert.equal((await db.select().from(cardRecurrenceRuns).innerJoin(cards, eq(cards.id, cardRecurrenceRuns.sourceCardId)).where(eq(cards.id, source.id))).length, 0);
  await ctx.sweep(morningOf(addDays(today(), 1)));
  assert.equal((await ctx.others(source.id)).length, 0);
});

void test("the Free plan caps repeating cards, stops the newest on downgrade and resumes them on upgrade", async (t) => {
  const mode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  t.after(() => { env.KANERA_DEPLOYMENT_MODE = mode; });
  const ctx = await setup("plan");
  await db.update(clients).set({ plan: "paid", billingStatus: "active", seatLimit: 5 }).where(eq(clients.id, ctx.user.clientId));
  const made: { id: string }[] = [];
  for (let index = 0; index < 4; index++) {
    const card = await ctx.createCard({ title: `Card ${index}` });
    assert.equal((await ctx.setRule(card.id, daily)).statusCode, 200);
    made.push(card);
  }
  // The billing emails name how many stop, before and after the downgrade.
  assert.equal((await previewDowngradeImpact(ctx.user.clientId)).repeatingCardsStopped, 1);
  await convertClientPlan(ctx.user.clientId, { plan: "free", billingStatus: "none" });
  assert.equal((await impactFromPlanActions(ctx.user.clientId)).repeatingCardsStopped, 1);
  const stops = async () => Promise.all(made.map(async (card) => (await ctx.getRule(card.id)).recurrence?.stopped));
  assert.deepEqual(await stops(), [null, null, null, "plan"]);
  const refused = await ctx.setRule(made[3]!.id, daily);
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json<{ code: string }>().code, "PLAN_LIMIT");
  // Editing a rule that already has a slot is not a new one.
  assert.equal((await ctx.setRule(made[0]!.id, { ...daily, skipIfOpen: true })).statusCode, 200);
  // A restored card needs a free slot like a new rule does; the plan, not the archive, now holds it.
  await ctx.archive(made[0]!.id);
  assert.equal((await ctx.setRule(made[3]!.id, daily)).statusCode, 200);
  await ctx.archive(made[0]!.id, false);
  assert.deepEqual(await stops(), ["plan", null, null, null]);
  // An upgrade leaves an archived card alone until someone restores it.
  await ctx.archive(made[0]!.id);
  await convertClientPlan(ctx.user.clientId, { plan: "paid", billingStatus: "active" });
  assert.deepEqual(await stops(), ["archived", null, null, null]);
  await ctx.archive(made[0]!.id, false);
  assert.deepEqual(await stops(), [null, null, null, null]);
});
