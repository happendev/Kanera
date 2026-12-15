import "../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityEvents,
  boardMembers,
  boards,
  cardAssignees,
  cardPriorities,
  cards,
  clients,
  directRealtimeOutbox,
  lists,
  users,
  workspaceMembers,
  workspaces,
} from "@kanera/shared/schema";
import { SERVER_EVENTS } from "@kanera/shared/events";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db.js";
import { buildIntegrationServer } from "../test/integration.js";
import { insertTestUsers } from "../test/user-fixtures.js";
import { runAutoQueueDueSweep } from "./auto-queue.js";
import { addDays, localDateInTimezone } from "./due-date.js";

const today = () => localDateInTimezone(new Date(), "UTC");

async function seed(name: string, autoQueueEnabled = true) {
  const app = await buildIntegrationServer();
  const [client] = await db.insert(clients).values({ name }).returning();
  const [manager, target, other] = await insertTestUsers(db, [
    { clientId: client!.id, email: `manager@${name}.test`, passwordHash: "x", displayName: "Manager", clientRole: "member" },
    { clientId: client!.id, email: `target@${name}.test`, passwordHash: "x", displayName: "Target", clientRole: "member" },
    { clientId: client!.id, email: `other@${name}.test`, passwordHash: "x", displayName: "Other", clientRole: "member" },
  ]).returning();
  const [workspace] = await db.insert(workspaces).values({ clientId: client!.id, name: "Delivery", autoQueueEnabled }).returning();
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace!.id, userId: manager!.id, role: "admin" },
    { workspaceId: workspace!.id, userId: target!.id, role: "member" },
    { workspaceId: workspace!.id, userId: other!.id, role: "member" },
  ]);
  const [list] = await db.insert(lists).values({ workspaceId: workspace!.id, name: "To do", position: "1000.0000000000" }).returning();
  const [board] = await db.insert(boards).values({ workspaceId: workspace!.id, name: "Board", position: "1000.0000000000" }).returning();
  await db.insert(boardMembers).values([manager!, target!, other!].map((user) => ({ boardId: board!.id, userId: user.id, role: "editor" as const })));

  let nextPosition = 1000;
  async function card(title: string, opts: { due?: string; inProgress?: boolean; queued?: boolean; assignees?: string[]; completed?: boolean; queuePosition?: string } = {}) {
    nextPosition += 1000;
    const [row] = await db.insert(cards).values({
      boardId: board!.id,
      listId: list!.id,
      title,
      position: `${nextPosition}.0000000000`,
      createdById: manager!.id,
      dueDateLocalDate: opts.due ?? null,
      dueDateSlot: opts.due ? "anyTime" : null,
      dueDateTimezone: opts.due ? "UTC" : null,
    }).returning();
    if (opts.inProgress) await db.update(cards).set({ inProgressSince: new Date() }).where(eq(cards.id, row!.id));
    if (opts.completed) await db.update(cards).set({ completedAt: new Date() }).where(eq(cards.id, row!.id));
    const assignees = opts.assignees ?? [target!.id];
    if (assignees.length > 0) await db.insert(cardAssignees).values(assignees.map((userId) => ({ cardId: row!.id, userId })));
    if (opts.queued !== false && assignees.includes(target!.id)) {
      await db.insert(cardPriorities).values({ targetUserId: target!.id, cardId: row!.id, position: opts.queuePosition ?? `${nextPosition}.0000000000`, createdById: manager!.id });
    }
    return row!;
  }

  async function queueTitles(userId = target!.id) {
    const rows = await db
      .select({ title: cards.title })
      .from(cardPriorities)
      .innerJoin(cards, eq(cards.id, cardPriorities.cardId))
      .where(eq(cardPriorities.targetUserId, userId))
      .orderBy(asc(cardPriorities.position), asc(cardPriorities.cardId));
    return rows.map((row) => row.title);
  }

  const managerToken = app.jwt.sign({ sub: manager!.id, cid: client!.id, role: "member" });
  const targetToken = app.jwt.sign({ sub: target!.id, cid: client!.id, role: "member" });
  return { app, workspace: workspace!, manager: manager!, target: target!, other: other!, card, queueTitles, managerToken, targetToken };
}

void test("a workspace admin turns auto-queue on and the workspace reports it", async () => {
  const { app, workspace, managerToken, targetToken } = await seed("aq-setting", false);
  const denied = await app.inject({ method: "PATCH", url: `/workspaces/${workspace.id}`, headers: { authorization: `Bearer ${targetToken}` }, payload: { autoQueueEnabled: true } });
  assert.equal(denied.statusCode, 403);
  const patched = await app.inject({ method: "PATCH", url: `/workspaces/${workspace.id}`, headers: { authorization: `Bearer ${managerToken}` }, payload: { autoQueueEnabled: true } });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json<{ autoQueueEnabled: boolean }>().autoQueueEnabled, true);
  const read = await app.inject({ method: "GET", url: `/workspaces/${workspace.id}`, headers: { authorization: `Bearer ${targetToken}` } });
  assert.equal(read.json<{ workspace: { autoQueueEnabled: boolean } }>().workspace.autoQueueEnabled, true);
});

void test("giving a card a due date queues it in due-date order below hand-ordered work", async () => {
  const { app, card, queueTitles, managerToken, target, manager } = await seed("aq-insert");
  await card("Undated");
  await card("Later", { due: addDays(today(), 20) });
  const fresh = await card("Fresh", { queued: false });

  const res = await app.inject({ method: "PATCH", url: `/cards/${fresh.id}`, headers: { authorization: `Bearer ${managerToken}` }, payload: { dueDateLocalDate: addDays(today(), 5) } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(await queueTitles(), ["Undated", "Fresh", "Later"]);

  // System-attributed and kept out of board feeds, like a person's queue write.
  const [audit] = await db.select().from(activityEvents).where(and(eq(activityEvents.entityType, "cardPriority"), eq(activityEvents.action, "created")));
  assert.equal(audit?.actorKind, "system");
  assert.equal(audit?.boardId, null);
  assert.equal((audit?.payload as { targetUserId: string; autoQueue: boolean }).targetUserId, target.id);
  assert.equal((audit?.payload as { autoQueue: boolean }).autoQueue, true);
  const [row] = await db.select().from(cardPriorities).where(eq(cardPriorities.cardId, fresh.id));
  assert.equal(row?.createdById, manager.id, "the person whose edit queued it is recorded as its creator");
  const pings = await db.select().from(directRealtimeOutbox).where(and(eq(directRealtimeOutbox.userId, target.id), eq(directRealtimeOutbox.eventType, SERVER_EVENTS.CARD_PRIORITY_INVALIDATED)));
  assert.equal(pings.length, 1, "the owner's open Up next is told to refetch");
});

void test("a card due today joins below in-progress work but above everything else", async () => {
  const { app, card, queueTitles, managerToken } = await seed("aq-due-insert");
  await card("Doing", { inProgress: true });
  await card("Undated");
  const fresh = await card("Due now", { queued: false });
  await app.inject({ method: "PATCH", url: `/cards/${fresh.id}`, headers: { authorization: `Bearer ${managerToken}` }, payload: { dueDateLocalDate: today() } });
  assert.deepEqual(await queueTitles(), ["Doing", "Due now", "Undated"]);
});

void test("the due sweep moves a due card up once, never past in-progress work, and respects a drag back", async () => {
  const { app, card, queueTitles, targetToken } = await seed("aq-sweep");
  await card("First");
  await card("Doing", { inProgress: true });
  await card("Second");
  await card("Due today", { due: today() });
  await card("Due later", { due: addDays(today(), 3) });

  assert.equal(await runAutoQueueDueSweep(), 1);
  assert.deepEqual(await queueTitles(), ["First", "Doing", "Due today", "Second", "Due later"]);
  assert.equal(await runAutoQueueDueSweep(), 0, "a second sweep changes nothing");

  // The person drags it back to the bottom; the rule must not undo their choice today.
  const [entry] = await db.select().from(cardPriorities).innerJoin(cards, eq(cards.id, cardPriorities.cardId)).where(eq(cards.title, "Due today"));
  const [last] = await db.select().from(cardPriorities).innerJoin(cards, eq(cards.id, cardPriorities.cardId)).where(eq(cards.title, "Due later"));
  const moved = await app.inject({ method: "POST", url: `/card-priorities/${entry!.card_priority.id}/move`, headers: { authorization: `Bearer ${targetToken}` }, payload: { afterId: last!.card_priority.id } });
  assert.equal(moved.statusCode, 200);
  assert.equal(await runAutoQueueDueSweep(), 0);
  assert.deepEqual(await queueTitles(), ["First", "Doing", "Second", "Due later", "Due today"]);
});

void test("the due sweep runs in the queue owner's time zone", async () => {
  const { card, queueTitles, target } = await seed("aq-timezone");
  await db.update(users).set({ timezone: "Pacific/Kiritimati" }).where(eq(users.id, target.id));
  await card("Undated");
  await card("Due tomorrow in UTC", { due: addDays(today(), 1) });
  // 12:00 UTC is already the next day at UTC+14.
  const noonUtc = new Date(`${today()}T12:00:00Z`);
  assert.equal(await runAutoQueueDueSweep(noonUtc), 1);
  assert.deepEqual(await queueTitles(), ["Due tomorrow in UTC", "Undated"]);
});

void test("a newly added assignee gets the card, an existing one who removed it does not", async () => {
  const { app, card, queueTitles, managerToken, target, other } = await seed("aq-assignees");
  const shared = await card("Shared", { due: addDays(today(), 4), queued: false });
  await app.inject({ method: "PUT", url: `/cards/${shared.id}/assignees`, headers: { authorization: `Bearer ${managerToken}` }, payload: { userIds: [target.id, other.id] } });
  assert.deepEqual(await queueTitles(other.id), ["Shared"]);
  assert.deepEqual(await queueTitles(target.id), [], "the existing assignee had taken it out of their queue");
});

void test("nothing is queued while the card's workspace has auto-queue off", async () => {
  const { app, card, queueTitles, managerToken, target } = await seed("aq-off", false);
  const fresh = await card("Fresh", { queued: false });
  await app.inject({ method: "PATCH", url: `/cards/${fresh.id}`, headers: { authorization: `Bearer ${managerToken}` }, payload: { dueDateLocalDate: today() } });
  assert.deepEqual(await queueTitles(), []);
  await card("Queued due", { due: today() });
  assert.equal(await runAutoQueueDueSweep(), 0);
  const pings = await db.select().from(directRealtimeOutbox).where(and(eq(directRealtimeOutbox.userId, target.id), eq(directRealtimeOutbox.eventType, SERVER_EVENTS.CARD_PRIORITY_INVALIDATED)));
  assert.equal(pings.length, 0, "an unchanged queue is not pinged");
});

void test("several cards due today move up in due order, each below the one placed before it", async () => {
  const { card, queueTitles } = await seed("aq-several");
  await card("Undated 1");
  await card("Undated 2");
  await card("Due yesterday", { due: addDays(today(), -1) });
  await card("Due today", { due: today() });
  assert.equal(await runAutoQueueDueSweep(), 1);
  assert.deepEqual(await queueTitles(), ["Due yesterday", "Due today", "Undated 1", "Undated 2"]);
});

void test("a completed card left in the queue neither blocks nor anchors placement", async () => {
  const { app, card, queueTitles, managerToken } = await seed("aq-dormant");
  await card("Done but due", { due: today(), completed: true, inProgress: true });
  await card("Undated");
  const fresh = await card("Fresh", { queued: false });
  await app.inject({ method: "PATCH", url: `/cards/${fresh.id}`, headers: { authorization: `Bearer ${managerToken}` }, payload: { dueDateLocalDate: today() } });
  assert.deepEqual(await queueTitles(), ["Fresh", "Done but due", "Undated"]);
});

void test("placement into an exhausted gap rebalances the queue first", async () => {
  const { app, card, queueTitles, managerToken, target } = await seed("aq-rebalance");
  await card("Earlier", { due: addDays(today(), 2), queuePosition: "1000.0000000000" });
  await card("Later", { due: addDays(today(), 9), queuePosition: "1000.0000000001" });
  const fresh = await card("Between", { queued: false });
  await app.inject({ method: "PATCH", url: `/cards/${fresh.id}`, headers: { authorization: `Bearer ${managerToken}` }, payload: { dueDateLocalDate: addDays(today(), 5) } });
  assert.deepEqual(await queueTitles(), ["Earlier", "Between", "Later"]);
  const positions = (await db.select({ position: cardPriorities.position }).from(cardPriorities).where(eq(cardPriorities.targetUserId, target.id))).map((row) => row.position);
  assert.equal(new Set(positions).size, 3, "every entry has a distinct position");
});

void test("a full queue is not auto-filled", async () => {
  const { app, card, queueTitles, managerToken, target } = await seed("aq-full");
  for (let index = 0; index < 50; index += 1) await card(`Queued ${index}`);
  const fresh = await card("One too many", { queued: false });
  await app.inject({ method: "PATCH", url: `/cards/${fresh.id}`, headers: { authorization: `Bearer ${managerToken}` }, payload: { dueDateLocalDate: today() } });
  const titles = await queueTitles(target.id);
  assert.equal(titles.length, 50);
  assert.ok(!titles.includes("One too many"));
});
