import "../../test/setup.integration.js";
import { insertTestNotifications } from "../../test/notification-fixtures.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import type { ServerEventName } from "@kanera/shared/events";
import type { NotificationsPage } from "@kanera/shared/dto";
import { activityEvents, boardMembers, boardWatchers, boards, cardAssignees, cardAttachments, cardChecklistItems, cardChecklists, cardWatchers, cards, clients, comments, directRealtimeOutbox, lists, notifications, users, workspaceApiKeys, workspaces } from "@kanera/shared/schema";
import { and, eq, isNull } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { db } from "../../db.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { clearNotificationsForRevokedAccess, waitForNotificationFanoutForTests } from "../../lib/notifications.js";
import { hashOpaqueToken } from "../../lib/tokens.js";
import { seed } from "../../test/notifications-fixtures.js";

async function waitForDirectNotificationOutboxRows(userId: string, eventType: ServerEventName, count: number) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const rows = await db
      .select()
      .from(directRealtimeOutbox)
      .where(and(
        eq(directRealtimeOutbox.scope, "user"),
        eq(directRealtimeOutbox.userId, userId),
        eq(directRealtimeOutbox.eventType, eventType),
      ));
    if (rows.length >= count) return rows;
    await sleep(25);
  }
  return db
    .select()
    .from(directRealtimeOutbox)
    .where(and(
      eq(directRealtimeOutbox.scope, "user"),
      eq(directRealtimeOutbox.userId, userId),
      eq(directRealtimeOutbox.eventType, eventType),
    ));
}

void test("restricted notifications disappear from the inbox and every aggregate until assigned", async () => {
  const f = await seed();
  await db.update(boardMembers).set({ assignedItemsOnly: true }).where(and(eq(boardMembers.boardId, f.publicBoard.id), eq(boardMembers.userId, f.member.id)));
  const headers = { authorization: `Bearer ${f.memberToken}` };
  const paths = ["/notifications/unread", "/notifications?includeRead=true", "/notifications/unread-count", "/notifications/org-unread-counts", "/notifications/board-unread-counts", "/notifications/card-unread-counts", "/notifications/group-counts", "/notifications/agent-counts", "/notifications/mention-counts", "/notifications/boards", "/notifications/users"];
  for (const path of paths) {
    const response = await f.app.inject({ method: "GET", url: path, headers });
    assert.equal(response.statusCode, 200, path);
    const body = response.json<Record<string, unknown> | unknown[]>();
    if (Array.isArray(body)) assert.deepEqual(body, [], path);
    else if (path.includes("group-counts")) assert.deepEqual(body.groups, [], path);
    else if (path.endsWith("-counts") && !path.includes("unread")) assert.deepEqual(body, { total: 0, unread: 0 }, path);
    else if (path.endsWith("unread-count")) assert.equal(body.count, 0, path);
    else { assert.deepEqual(body.items, [], path); assert.equal(body.unreadCount, 0, path); }
  }
  await db.insert(cardAssignees).values({ cardId: f.publicCard.id, userId: f.member.id });
  const visible = await f.app.inject({ method: "GET", url: "/notifications/unread", headers });
  assert.equal(visible.json<NotificationsPage>().items.length, 1);
  assert.equal(visible.json<NotificationsPage>().unreadCount, 1);
});

void test("legacy notifications with revoked board access cannot leave a phantom badge", async () => {
  const f = await seed();
  await db.delete(boardMembers).where(and(eq(boardMembers.boardId, f.publicBoard.id), eq(boardMembers.userId, f.member.id)));
  const headers = { authorization: `Bearer ${f.memberToken}` };
  const page = await f.app.inject({ method: "GET", url: "/notifications/unread", headers });
  assert.deepEqual(page.json<NotificationsPage>().items, []);
  assert.equal(page.json<NotificationsPage>().unreadCount, 0);
  const count = await f.app.inject({ method: "GET", url: "/notifications/unread-count", headers });
  assert.equal(count.json<{ count: number }>().count, 0);
});

void test("notification cleanup queues deletions atomically with the transaction", async () => {
  const f = await seed();
  await assert.rejects(db.transaction(async (tx) => {
    await clearNotificationsForRevokedAccess(tx, { userId: f.member.id, boardIds: [f.publicBoard.id] });
    const rows = await tx.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.userId, f.member.id));
    assert.ok(rows.some((row) => row.eventType === "notification:deleted"));
    const outside = await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.userId, f.member.id));
    assert.equal(outside.length, 0, "cleanup must not broadcast or publish before commit");
    throw new Error("rollback cleanup");
  }), /rollback cleanup/);
  assert.equal((await db.select().from(notifications).where(eq(notifications.id, f.unread.id))).length, 1);
  assert.equal((await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.userId, f.member.id))).length, 0);
  await db.transaction((tx) => clearNotificationsForRevokedAccess(tx, { userId: f.member.id, boardIds: [f.publicBoard.id] }));
  const [event] = await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.userId, f.member.id));
  assert.equal(event?.eventType, "notification:deleted");
});

void test("notifications list defaults to unread, supports includeRead, cursor pagination, and unread count", async () => {
  const f = await seed();
  const [attachment] = await db
    .insert(cardAttachments)
    .values({
      cardId: f.publicCard.id,
      clientId: f.workspace.clientId,
      uploadedById: f.owner.id,
      fileName: "proof.jpg",
      mimeType: "image/jpeg",
      byteSize: 123,
      fileKey: `cards/${f.publicCard.id}/proof.jpg`,
      url: `/api/media/${f.owner.clientId}/cards/${f.publicCard.id}/proof.jpg`,
      thumbnailFileKey: `cards/${f.publicCard.id}/proof_thumb.jpg`,
      thumbnailUrl: `/api/media/${f.owner.clientId}/cards/${f.publicCard.id}/proof_thumb.jpg`,
    })
    .returning();
  const [attachmentActivity] = await db
    .insert(activityEvents)
    .values({
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      actorId: f.owner.id,
      entityType: "card",
      entityId: f.publicCard.id,
      action: "attachment_added",
      payload: { attachmentId: attachment!.id, fileName: "proof.jpg", mimeType: "image/jpeg" },
    })
    .returning();
  const [attachmentNotification] = await insertTestNotifications(db, {
      userId: f.member.id,
      activityId: attachmentActivity!.id,
      cardId: f.publicCard.id,
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      reason: "watching",
      createdAt: new Date(Date.now() + 1000),
    })
    .returning();
  const [comment] = await db
    .insert(comments)
    .values({
      cardId: f.publicCard.id,
      authorId: f.owner.id,
      body: `![image.png](/api/media/${f.owner.clientId}/cards/${f.publicCard.id}/pasted-image.png)`,
    })
    .returning();
  const [commentActivity] = await db
    .insert(activityEvents)
    .values({
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      actorId: f.owner.id,
      entityType: "comment",
      entityId: comment!.id,
      action: "created",
      payload: {},
    })
    .returning();
  const [commentNotification] = await insertTestNotifications(db, {
      userId: f.member.id,
      activityId: commentActivity!.id,
      cardId: f.publicCard.id,
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      reason: "watching",
      createdAt: new Date(Date.now() + 2000),
    })
    .returning();

  const unreadOnly = await f.app.inject({ method: "GET", url: "/notifications?limit=1", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(unreadOnly.statusCode, 200);
  const unreadOnlyBody = unreadOnly.json();
  assert.deepEqual(unreadOnlyBody.items.map((n: { id: string }) => n.id), [commentNotification!.id]);
  assert.equal(unreadOnlyBody.unreadCount, 3);
  assert.ok(unreadOnlyBody.nextCursor);
  assert.match(unreadOnlyBody.items[0].commentBody, /^!\[image\.png\]\(https?:\/\/.+\/api\/media\/.+pasted-image\.png\?t=.+&e=\d+\)$/);

  const unreadEndpoint = await f.app.inject({ method: "GET", url: "/notifications/unread?limit=1", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(unreadEndpoint.statusCode, 200);
  const unreadEndpointBody = unreadEndpoint.json();
  assert.deepEqual(unreadEndpointBody.items.map((n: { id: string }) => n.id), [commentNotification!.id]);
  assert.equal(unreadEndpointBody.unreadCount, 3);
  assert.ok(unreadEndpointBody.nextCursor);

  const withRead = await f.app.inject({ method: "GET", url: "/notifications?includeRead=true&limit=1", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(withRead.statusCode, 200);
  const firstPage = withRead.json();
  assert.equal(firstPage.items.length, 1);
  assert.equal(firstPage.items[0].id, commentNotification!.id);
  assert.equal(firstPage.items[0].viewerRole, "editor");
  assert.equal(firstPage.items[0].cardCompletedAt, null);
  assert.equal(firstPage.items[0].cardArchivedAt, null);
  assert.equal(firstPage.items[0].cardDueDateLocalDate, null);
  assert.equal(firstPage.items[0].cardDueDateSlot, null);
  assert.equal(firstPage.items[0].cardDueDateTimezone, null);
  assert.ok(firstPage.nextCursor);

  const secondPage = await f.app.inject({ method: "GET", url: `/notifications?includeRead=true&limit=10&cursor=${encodeURIComponent(firstPage.nextCursor)}`, headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(secondPage.statusCode, 200);
  const secondPageBody = secondPage.json();
  const ids = secondPageBody.items.map((n: { id: string }) => n.id);
  assert.deepEqual(ids, [attachmentNotification!.id, f.unread.id, f.recentRead.id]);
  const attachmentItem = secondPageBody.items.find((n: { id: string }) => n.id === attachmentNotification!.id);
  assert.ok(attachmentItem);
  assert.match(attachmentItem.attachment.url, /^https?:\/\/.+\/api\/media\/.+\?t=.+&e=\d+$/);
  assert.match(attachmentItem.attachment.thumbnailUrl, /^https?:\/\/.+\/api\/media\/.+_thumb\.jpg\?t=.+&e=\d+$/);
  assert.ok(!ids.includes(f.oldRead.id));

  const count = await f.app.inject({ method: "GET", url: "/notifications/unread-count", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(count.statusCode, 200);
  assert.equal(count.json().count, 3);
});

void test("the Agent tab: agentOnly filters to agent-attributed activity and agent-counts drives the tab", async () => {
  const f = await seed();
  // Nothing agent-related yet: the drawer must not offer the tab.
  const before = await f.app.inject({ method: "GET", url: "/notifications/agent-counts", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(before.statusCode, 200);
  assert.deepEqual(before.json(), { total: 0, unread: 0 });

  const [agentActivity] = await db.insert(activityEvents).values({
    boardId: f.publicBoard.id,
    workspaceId: f.workspace.id,
    actorId: f.owner.id,
    actorKind: "agent",
    agentName: "Claude",
    entityType: "card",
    entityId: f.publicCard.id,
    action: "completed",
    payload: {},
  }).returning();
  const [agentUnread] = await insertTestNotifications(db, {
    userId: f.member.id,
    activityId: agentActivity!.id,
    cardId: f.publicCard.id,
    listId: f.publicCard.listId,
    boardId: f.publicBoard.id,
    workspaceId: f.workspace.id,
    reason: "watching",
    createdAt: new Date(Date.now() + 3000),
  }).returning();
  // One notification per (user, activity), so the read row needs its own agent activity.
  const [agentReadActivity] = await db.insert(activityEvents).values({
    boardId: f.publicBoard.id,
    workspaceId: f.workspace.id,
    actorId: f.owner.id,
    actorKind: "agent",
    agentName: "Claude",
    entityType: "card",
    entityId: f.publicCard.id,
    action: "moved",
    payload: {},
  }).returning();
  const [agentRead] = await insertTestNotifications(db, {
    userId: f.member.id,
    activityId: agentReadActivity!.id,
    cardId: f.publicCard.id,
    listId: f.publicCard.listId,
    boardId: f.publicBoard.id,
    workspaceId: f.workspace.id,
    reason: "watching",
    readAt: new Date(),
    createdAt: new Date(Date.now() + 2000),
  }).returning();

  const counts = await f.app.inject({ method: "GET", url: "/notifications/agent-counts", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.deepEqual(counts.json(), { total: 2, unread: 1 });

  // The Agent tab is read-inclusive and excludes every human/system notification in the seed.
  const agentTab = await f.app.inject({ method: "GET", url: "/notifications?includeRead=true&agentOnly=true", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(agentTab.statusCode, 200);
  assert.deepEqual(agentTab.json().items.map((n: { id: string }) => n.id), [agentUnread!.id, agentRead!.id]);
  assert.equal(agentTab.json().items[0].activity.actorKind, "agent");
  assert.equal(agentTab.json().items[0].activity.agentName, "Claude");

  // Unread stays exactly as before, agent rows included, so the badge math is unchanged.
  const unread = await f.app.inject({ method: "GET", url: "/notifications/unread?limit=10", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.ok(unread.json().items.some((n: { id: string }) => n.id === agentUnread!.id));
  assert.ok(unread.json().items.some((n: { id: string }) => n.id === f.unread.id));

  // Group-by-user keys agent rows as "agent:<grant or name>:<person>", never as "system".
  const groups = await f.app.inject({
    method: "GET",
    url: `/notifications/group-counts?groupBy=user&includeRead=true&agentOnly=true&timeZone=${encodeURIComponent("UTC")}`,
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(groups.statusCode, 200);
  assert.deepEqual(groups.json().groups, [{ key: `agent:Claude:${f.owner.id}`, count: 2 }]);

  // Mark all read from the Agent tab clears only agent rows; the human unread stays for the inbox.
  const agentReadAll = await f.app.inject({
    method: "POST",
    url: "/notifications/read-all",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { agentOnly: true },
  });
  assert.equal(agentReadAll.statusCode, 200);
  assert.deepEqual(agentReadAll.json().readIds, [agentUnread!.id]);
  const [humanUnread] = await db.select().from(notifications).where(eq(notifications.id, f.unread.id)).limit(1);
  assert.equal(humanUnread?.readAt, null);
  const afterCounts = await f.app.inject({ method: "GET", url: "/notifications/agent-counts", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.deepEqual(afterCounts.json(), { total: 2, unread: 0 });
});

void test("read-group clears one viewer-local day band under the drawer's filters, and nothing else", async () => {
  const f = await seed();
  const headers = { authorization: `Bearer ${f.memberToken}` };
  const base = { userId: f.member.id, cardId: f.publicCard.id, listId: f.publicCard.listId, boardId: f.publicBoard.id, workspaceId: f.workspace.id };
  // Auckland is UTC+13 in January: 12:00Z on the 10th is already the 11th there, 09:00Z is still the 10th.
  // A UTC day boundary would put these on the wrong bands.
  const [lateWatching, earlyWatching, lateMention] = await insertTestNotifications(db, [
    { ...base, reason: "watching" as const, createdAt: new Date("2026-01-10T12:00:00Z") },
    { ...base, reason: "watching" as const, createdAt: new Date("2026-01-10T09:00:00Z") },
    { ...base, reason: "mentioned" as const, createdAt: new Date("2026-01-10T12:30:00Z") },
  ]).returning();
  const day = { groupBy: "day", key: "day:2026-01-11", timeZone: "Pacific/Auckland" };

  // The Mentions tab's band clears only its mention.
  const mentions = await f.app.inject({ method: "POST", url: "/notifications/read-group", headers, payload: { ...day, mentionsOnly: true } });
  assert.equal(mentions.statusCode, 200);
  assert.deepEqual(mentions.json().readIds, [lateMention!.id]);

  const all = await f.app.inject({ method: "POST", url: "/notifications/read-group", headers, payload: day });
  assert.equal(all.statusCode, 200);
  assert.deepEqual(all.json().readIds, [lateWatching!.id]);

  const stillUnread = await db.select({ id: notifications.id }).from(notifications)
    .where(and(eq(notifications.userId, f.member.id), isNull(notifications.readAt)));
  const unreadIds = new Set(stillUnread.map((row) => row.id));
  assert.ok(unreadIds.has(earlyWatching!.id), "the previous local day stays unread");
  assert.ok(unreadIds.has(f.unread.id), "today stays unread");

  const badZone = await f.app.inject({ method: "POST", url: "/notifications/read-group", headers, payload: { ...day, timeZone: "Not/AZone" } });
  assert.equal(badZone.statusCode, 400);
});

void test("read-group clears a board band or a person band using the same keys as group-counts", async () => {
  const f = await seed();
  const headers = { authorization: `Bearer ${f.memberToken}` };
  const unreadIds = async () => new Set((await db.select({ id: notifications.id }).from(notifications)
    .where(and(eq(notifications.userId, f.member.id), isNull(notifications.readAt)))).map((row) => row.id));
  const [privateRow] = await insertTestNotifications(db, {
    userId: f.member.id, cardId: f.privateCard.id, listId: f.privateCard.listId, boardId: f.privateBoard.id, workspaceId: f.workspace.id, reason: "watching",
  }).returning();
  const [byOther] = await db.insert(activityEvents).values({
    boardId: f.publicBoard.id, workspaceId: f.workspace.id, actorId: f.other.id, entityType: "card", entityId: f.publicCard.id, action: "updated", payload: {},
  }).returning();
  const [otherRow] = await insertTestNotifications(db, {
    userId: f.member.id, activityId: byOther!.id, cardId: f.publicCard.id, listId: f.publicCard.listId, boardId: f.publicBoard.id, workspaceId: f.workspace.id, reason: "watching",
  }).returning();

  // The person band's key comes straight from group-counts, so the client and server can't disagree on it.
  const counts = await f.app.inject({ method: "GET", url: "/notifications/group-counts?groupBy=user&timeZone=UTC", headers });
  const ownerKey = `user:${f.owner.id}`;
  assert.ok(counts.json().groups.some((group: { key: string }) => group.key === ownerKey));
  const byOwner = await f.app.inject({ method: "POST", url: "/notifications/read-group", headers, payload: { groupBy: "user", key: ownerKey, timeZone: "UTC" } });
  assert.equal(byOwner.statusCode, 200);
  assert.deepEqual(byOwner.json().readIds, [f.unread.id]);
  let unread = await unreadIds();
  assert.ok(unread.has(otherRow!.id) && unread.has(privateRow!.id), "other people's bands stay unread");

  const board = await f.app.inject({ method: "POST", url: "/notifications/read-group", headers, payload: { groupBy: "board", key: `board:${f.publicBoard.id}`, timeZone: "UTC" } });
  assert.equal(board.statusCode, 200);
  assert.deepEqual(board.json().readIds, [otherRow!.id]);
  unread = await unreadIds();
  assert.ok(unread.has(privateRow!.id), "other boards stay unread");
});

void test("keyset pagination does not skip notifications that share a createdAt across a page boundary", async () => {
  const f = await seed();
  // Three unread notifications at the exact same instant, older than the seeded
  // `unread` row. With a createdAt-only cursor, paging past the first tie-row
  // would `lt(createdAt, cursor)` and silently drop the remaining ties.
  const tie = new Date(Date.now() - 60 * 60 * 1000);
  const tied = await insertTestNotifications(db, [0, 1, 2].map(() => ({
      userId: f.member.id,
      cardId: f.publicCard.id,
      listId: null,
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      reason: "watching" as const,
      createdAt: tie,
    })))
    .returning({ id: notifications.id });

  // member's unread set = seeded `unread` (newer) + these 3 ties = 4 rows.
  const expected = new Set([f.unread.id, ...tied.map((r) => r.id)]);

  // Helper parameter (not closure) breaks the cursor→url→res→cursor inference cycle.
  const fetchUnreadPage = async (pageCursor: string | null) => {
    const url = `/notifications/unread?limit=2${pageCursor ? `&cursor=${encodeURIComponent(pageCursor)}` : ""}`;
    const res = await f.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${f.memberToken}` } });
    assert.equal(res.statusCode, 200);
    return res.json() as { items: Array<{ id: string }>; nextCursor: string | null };
  };

  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let guard = 0; guard < 10; guard += 1) {
    const body = await fetchUnreadPage(cursor);
    for (const item of body.items) {
      assert.ok(!seen.has(item.id), `notification ${item.id} returned on more than one page`);
      seen.add(item.id);
    }
    cursor = body.nextCursor;
    if (!cursor) break;
  }

  assert.deepEqual([...seen].sort(), [...expected].sort());
});

void test("notification search matches work-item context but not actor names", async () => {
  const f = await seed();
  const [checklist] = await db.insert(cardChecklists).values({ cardId: f.publicCard.id, title: "Release", position: "1000.0000000000" }).returning();
  const [item] = await db.insert(cardChecklistItems).values({ checklistId: checklist!.id, text: "Verify launch needle", position: "1000.0000000000" }).returning();
  const [itemNotification] = await insertTestNotifications(db, {
    userId: f.member.id,
    checklistItemId: item!.id,
    cardId: f.publicCard.id,
    listId: f.publicCard.listId,
    boardId: f.publicBoard.id,
    workspaceId: f.workspace.id,
    reason: "checklist_item_overdue",
  }).returning();

  const headers = { authorization: `Bearer ${f.memberToken}` };
  const [cardMatch, keyMatch, checklistMatch, actorMiss] = await Promise.all([
    f.app.inject({ method: "GET", url: "/notifications?q=PUBLIC", headers }),
    f.app.inject({ method: "GET", url: `/notifications?q=${encodeURIComponent(f.publicCard.key.toLowerCase())}`, headers }),
    f.app.inject({ method: "GET", url: "/notifications?q=needle", headers }),
    f.app.inject({ method: "GET", url: "/notifications?q=Owner", headers }),
  ]);

  assert.equal(cardMatch.statusCode, 200);
  assert.ok(cardMatch.json<{ items: { id: string }[] }>().items.some((row) => row.id === f.unread.id));
  assert.ok(keyMatch.json<{ items: { id: string }[] }>().items.some((row) => row.id === f.unread.id));
  assert.deepEqual(checklistMatch.json<{ items: { id: string }[] }>().items.map((row) => row.id), [itemNotification!.id]);
  assert.deepEqual(actorMiss.json<{ items: unknown[] }>().items, []);

  const historicalKey = f.publicCard.key;
  await db.update(workspaces).set({ cardKeyPrefix: "OPS" }).where(eq(workspaces.id, f.workspace.id));
  const historicalKeyMatch = await f.app.inject({
    method: "GET",
    url: `/notifications?q=${encodeURIComponent(historicalKey.toLowerCase())}`,
    headers,
  });
  assert.ok(historicalKeyMatch.json<{ items: { id: string }[] }>().items.some((row) => row.id === f.unread.id));
});

void test("notification group counts are exact beyond the current page and respect grouping, search, and time zone", async () => {
  const f = await seed();
  const [secondActivity] = await db.insert(activityEvents).values({
    boardId: f.publicBoard.id,
    workspaceId: f.workspace.id,
    actorId: f.owner.id,
    entityType: "card",
    entityId: f.publicCard.id,
    action: "moved",
    payload: {},
  }).returning();
  await insertTestNotifications(db, [
    {
      userId: f.member.id,
      activityId: secondActivity!.id,
      cardId: f.publicCard.id,
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      reason: "watching",
      createdAt: new Date("2026-07-16T01:00:00.000Z"),
    },
    {
      userId: f.member.id,
      cardId: f.privateCard.id,
      listId: f.privateCard.listId,
      boardId: f.privateBoard.id,
      workspaceId: f.workspace.id,
      reason: "overdue",
      createdAt: new Date("2026-07-16T01:00:00.000Z"),
    },
  ]);
  const headers = { authorization: `Bearer ${f.memberToken}` };

  const oneRowPage = await f.app.inject({ method: "GET", url: "/notifications?limit=1", headers });
  assert.equal(oneRowPage.json<{ items: unknown[] }>().items.length, 1);

  const boardGroups = await f.app.inject({ method: "GET", url: "/notifications/group-counts?groupBy=board", headers });
  assert.equal(boardGroups.statusCode, 200);
  assert.deepEqual(new Map(boardGroups.json<{ groups: { key: string; count: number }[] }>().groups.map((group) => [group.key, group.count])), new Map([
    [`board:${f.publicBoard.id}`, 2],
    [`board:${f.privateBoard.id}`, 1],
  ]));

  const allBoardGroups = await f.app.inject({ method: "GET", url: "/notifications/group-counts?groupBy=board&includeRead=true", headers });
  assert.equal(allBoardGroups.json<{ groups: { key: string; count: number }[] }>().groups.find((group) => group.key === `board:${f.publicBoard.id}`)?.count, 3);

  const userGroups = await f.app.inject({ method: "GET", url: "/notifications/group-counts?groupBy=user", headers });
  assert.deepEqual(new Map(userGroups.json<{ groups: { key: string; count: number }[] }>().groups.map((group) => [group.key, group.count])), new Map([
    [`user:${f.owner.id}`, 2],
    ["system", 1],
  ]));

  const searchedGroups = await f.app.inject({ method: "GET", url: "/notifications/group-counts?groupBy=board&q=Public", headers });
  assert.deepEqual(searchedGroups.json(), { groups: [{ key: `board:${f.publicBoard.id}`, count: 2 }] });

  const dayGroups = await f.app.inject({ method: "GET", url: "/notifications/group-counts?groupBy=day&timeZone=America%2FLos_Angeles&q=Private", headers });
  const dayCounts = new Map(dayGroups.json<{ groups: { key: string; count: number }[] }>().groups.map((group) => [group.key, group.count]));
  assert.equal(dayCounts.get("day:2026-07-15"), 1);
});

void test("completed-card normal notifications stay unread while completed overdue notifications are hidden", async () => {
  const f = await seed();
  await db.update(cards).set({ completedAt: new Date("2026-05-21T10:00:00.000Z") }).where(eq(cards.id, f.publicCard.id));
  const [completedWatching] = await insertTestNotifications(db, {
      userId: f.member.id,
      cardId: f.publicCard.id,
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      reason: "watching",
      createdAt: new Date(Date.now() + 1000),
    })
    .returning();
  const [completedOverdue] = await insertTestNotifications(db, {
      userId: f.member.id,
      cardId: f.publicCard.id,
      listId: f.publicCard.listId,
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      reason: "overdue",
      createdAt: new Date(Date.now() + 2000),
    })
    .returning();
  assert.ok(completedWatching);
  assert.ok(completedOverdue);

  const list = await f.app.inject({
    method: "GET",
    url: "/notifications?limit=10",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(list.statusCode, 200);
  const listedIds = list.json<{ items: { id: string }[]; unreadCount: number }>().items.map((row) => row.id);
  assert.ok(listedIds.includes(completedWatching!.id));
  assert.ok(!listedIds.includes(completedOverdue!.id));
  assert.equal(list.json<{ unreadCount: number }>().unreadCount, 2);

  const unreadList = await f.app.inject({
    method: "GET",
    url: "/notifications/unread?limit=10",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(unreadList.statusCode, 200);
  const unreadListedIds = unreadList.json<{ items: { id: string }[] }>().items.map((row) => row.id);
  assert.ok(unreadListedIds.includes(completedWatching!.id));
  assert.ok(!unreadListedIds.includes(completedOverdue!.id));

  const unreadCount = await f.app.inject({ method: "GET", url: "/notifications/unread-count", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(unreadCount.statusCode, 200);
  assert.equal(unreadCount.json().count, 2);

  const boardCounts = await f.app.inject({ method: "GET", url: "/notifications/board-unread-counts", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(boardCounts.statusCode, 200);
  assert.deepEqual(boardCounts.json(), [{ boardId: f.publicBoard.id, count: 1 }]);

  const cardCounts = await f.app.inject({ method: "GET", url: "/notifications/card-unread-counts", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(cardCounts.statusCode, 200);
  assert.deepEqual(cardCounts.json(), [{ cardId: f.publicCard.id, count: 2 }]);
});

void test("legacy notification rows linked to archived cards are hidden from feeds and every unread aggregate", async () => {
  const f = await seed();
  await db.update(cards).set({ archivedAt: new Date() }).where(eq(cards.id, f.publicCard.id));
  const headers = { authorization: `Bearer ${f.memberToken}` };

  const [all, unread, total, boards, cardsById] = await Promise.all([
    f.app.inject({ method: "GET", url: "/notifications?limit=10&includeRead=true", headers }),
    f.app.inject({ method: "GET", url: "/notifications/unread?limit=10", headers }),
    f.app.inject({ method: "GET", url: "/notifications/unread-count", headers }),
    f.app.inject({ method: "GET", url: "/notifications/board-unread-counts", headers }),
    f.app.inject({ method: "GET", url: "/notifications/card-unread-counts", headers }),
  ]);
  assert.ok([all, unread, total, boards, cardsById].every((response) => response.statusCode === 200));
  assert.deepEqual(all.json<{ items: unknown[] }>().items, []);
  assert.deepEqual(unread.json<{ items: unknown[] }>().items, []);
  assert.equal(total.json<{ count: number }>().count, 0);
  assert.deepEqual(boards.json(), []);
  assert.deepEqual(cardsById.json(), []);
});

void test("notification filter options are sorted by board and user display names", async () => {
  const f = await seed();
  await db.update(users).set({ displayName: "Zed" }).where(eq(users.id, f.owner.id));
  await db.update(users).set({ displayName: "Ada" }).where(eq(users.id, f.other.id));
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, f.workspace.id)).limit(1);
  assert.ok(list);
  const [zuluBoard] = await db
    .insert(boards)
    .values({ workspaceId: f.workspace.id, name: "Zulu", position: "3000.0000000000" })
    .returning();
  const [alphaBoard] = await db
    .insert(boards)
    .values({ workspaceId: f.workspace.id, name: "Alpha", position: "4000.0000000000" })
    .returning();
  const [zuluCard] = await db
    .insert(cards)
    .values({ listId: list!.id, boardId: zuluBoard!.id, title: "Zulu card", position: "1000.0000000000", createdById: f.owner.id })
    .returning();
  const [alphaCard] = await db
    .insert(cards)
    .values({ listId: list!.id, boardId: alphaBoard!.id, title: "Alpha card", position: "1000.0000000000", createdById: f.other.id })
    .returning();
  await db.insert(boardMembers).values([
    { boardId: alphaBoard!.id, userId: f.member.id, role: "editor" },
    { boardId: zuluBoard!.id, userId: f.member.id, role: "editor" },
  ]);
  const [zuluActivity] = await db
    .insert(activityEvents)
    .values({
      boardId: zuluBoard!.id,
      workspaceId: f.workspace.id,
      actorId: f.owner.id,
      entityType: "card",
      entityId: zuluCard!.id,
      action: "updated",
      payload: { title: "Zulu card" },
    })
    .returning();
  const [alphaActivity] = await db
    .insert(activityEvents)
    .values({
      boardId: alphaBoard!.id,
      workspaceId: f.workspace.id,
      actorId: f.other.id,
      entityType: "card",
      entityId: alphaCard!.id,
      action: "updated",
      payload: { title: "Alpha card" },
    })
    .returning();
  const [guestClient] = await db.insert(clients).values({ name: "Guest organisation" }).returning();
  const [maya] = await insertTestUsers(db, {
    clientId: guestClient!.id,
    email: "maya-notification-guest@example.com",
    passwordHash: "x",
    displayName: "Maya",
    avatarUrl: `/api/media/${guestClient!.id}/avatars/maya.webp`,
  }).returning();
  await db.insert(boardMembers).values({ boardId: alphaBoard!.id, userId: maya!.id, role: "editor" });
  await db.insert(boardWatchers).values({ boardId: alphaBoard!.id, userId: maya!.id });
  await db.insert(cardWatchers).values({ cardId: alphaCard!.id, userId: maya!.id });
  const [mayaActivity] = await db.insert(activityEvents).values({
    boardId: alphaBoard!.id,
    workspaceId: f.workspace.id,
    actorId: maya!.id,
    entityType: "card",
    entityId: alphaCard!.id,
    action: "moved",
    payload: {},
  }).returning();
  await insertTestNotifications(db, [
    {
      userId: f.member.id,
      activityId: zuluActivity!.id,
      cardId: zuluCard!.id,
      listId: list!.id,
      boardId: zuluBoard!.id,
      workspaceId: f.workspace.id,
      reason: "watching",
    },
    {
      userId: f.member.id,
      activityId: alphaActivity!.id,
      cardId: alphaCard!.id,
      listId: list!.id,
      boardId: alphaBoard!.id,
      workspaceId: f.workspace.id,
      reason: "watching",
    },
    {
      userId: f.member.id,
      activityId: mayaActivity!.id,
      cardId: alphaCard!.id,
      listId: list!.id,
      boardId: alphaBoard!.id,
      workspaceId: f.workspace.id,
      reason: "watching",
    },
  ]);

  const boardOptions = await f.app.inject({
    method: "GET",
    url: "/notifications/boards",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(boardOptions.statusCode, 200);
  assert.deepEqual(
    boardOptions.json<{ boardName: string }[]>().map((row) => row.boardName),
    ["Alpha", "Public", "Zulu"],
  );

  const userOptions = await f.app.inject({
    method: "GET",
    url: "/notifications/users",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(userOptions.statusCode, 200);
  const notificationUsers = userOptions.json<{ displayName: string; avatarUrl: string | null }[]>();
  assert.deepEqual(
    notificationUsers.map((row) => row.displayName),
    ["Ada", "Maya", "Zed"],
  );
  const mayaOptionAvatar = new URL(notificationUsers.find((row) => row.displayName === "Maya")?.avatarUrl ?? "");
  assert.equal(mayaOptionAvatar.pathname, `/api/media/${guestClient!.id}/avatars/maya.webp`);
  assert.ok(mayaOptionAvatar.searchParams.get("t"));
  assert.ok(mayaOptionAvatar.searchParams.get("e"));

  const notificationPage = await f.app.inject({
    method: "GET",
    url: "/notifications?limit=50",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(notificationPage.statusCode, 200);
  const mayaNotification = notificationPage
    .json<{ items: { actorName: string | null; actorAvatarUrl: string | null }[] }>()
    .items.find((item) => item.actorName === "Maya");
  assert.ok(mayaNotification);
  const mayaNotificationAvatar = new URL(mayaNotification.actorAvatarUrl ?? "");
  assert.equal(mayaNotificationAvatar.pathname, `/api/media/${guestClient!.id}/avatars/maya.webp`);
  assert.ok(mayaNotificationAvatar.searchParams.get("t"));
  assert.ok(mayaNotificationAvatar.searchParams.get("e"));

  for (const url of [`/boards/${alphaBoard!.id}/watchers`, `/cards/${alphaCard!.id}/watchers`]) {
    const watchersResponse = await f.app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${f.ownerToken}` },
    });
    assert.equal(watchersResponse.statusCode, 200);
    const mayaWatcher = watchersResponse
      .json<{ displayName: string; avatarUrl: string | null }[]>()
      .find((watcher) => watcher.displayName === "Maya");
    assert.ok(mayaWatcher);
    const mayaWatcherAvatar = new URL(mayaWatcher.avatarUrl ?? "");
    assert.equal(mayaWatcherAvatar.pathname, `/api/media/${guestClient!.id}/avatars/maya.webp`);
    assert.ok(mayaWatcherAvatar.searchParams.get("t"));
    assert.ok(mayaWatcherAvatar.searchParams.get("e"));
  }
});

void test("board unread counts group authenticated user attention by distinct card per board", async () => {
  const f = await seed();
  await db.update(cards).set({ completedAt: new Date() }).where(eq(cards.id, f.privateCard.id));
  const [privateUnread] = await insertTestNotifications(db, {
      userId: f.member.id,
      cardId: f.privateCard.id,
      listId: f.publicCard.listId,
      boardId: f.privateBoard.id,
      workspaceId: f.workspace.id,
      reason: "assigned",
    })
    .returning();
  const [completedOverdue] = await insertTestNotifications(db, {
      userId: f.member.id,
      cardId: f.privateCard.id,
      listId: f.publicCard.listId,
      boardId: f.privateBoard.id,
      workspaceId: f.workspace.id,
      reason: "overdue",
    })
    .returning();
  const [boardOnlyUnread] = await insertTestNotifications(db, {
      userId: f.member.id,
      boardId: f.publicBoard.id,
      workspaceId: f.workspace.id,
      reason: "watching",
    })
    .returning();
  assert.ok(privateUnread);
  assert.ok(completedOverdue);
  assert.ok(boardOnlyUnread);

  const res = await f.app.inject({
    method: "GET",
    url: "/notifications/board-unread-counts",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    res.json().sort((a: { boardId: string }, b: { boardId: string }) => a.boardId.localeCompare(b.boardId)),
    [
      { boardId: f.privateBoard.id, count: 1 },
      { boardId: f.publicBoard.id, count: 1 },
    ].sort((a, b) => a.boardId.localeCompare(b.boardId)),
  );
});

void test("public API mutations update distinct-card board unread counts through notification fanout", async () => {
  const f = await seed();
  const rawKey = "kanera_live_public_api_notifications_test";
  await db.insert(workspaceApiKeys).values({
    workspaceId: f.workspace.id,
    createdById: f.owner.id,
    name: "Public API",
    keyPrefix: "kanera_live_public",
    keyHash: hashOpaqueToken(rawKey),
    scope: "write",
  });
  await db.insert(cardWatchers).values({ cardId: f.publicCard.id, userId: f.member.id });
  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.owner.id });
  const publicApi = await buildPublicApiServer({ enableWebhookDeliveryScheduler: false });
  try {
    const created = await publicApi.inject({
      method: "POST",
      url: `/api/v1/cards/${f.publicCard.id}/comments`,
      headers: { authorization: `Bearer ${rawKey}` },
      payload: { body: "Synced from public API" },
    });
    assert.equal(created.statusCode, 201);
    await waitForNotificationFanoutForTests();

    const counts = await f.app.inject({
      method: "GET",
      url: "/notifications/board-unread-counts",
      headers: { authorization: `Bearer ${f.memberToken}` },
    });

    assert.equal(counts.statusCode, 200);
    const boardCount = counts.json().find((row: { boardId: string }) => row.boardId === f.publicBoard.id);
    assert.equal(boardCount?.count, 1);

    const ownerNotifications = await f.app.inject({
      method: "GET",
      url: "/notifications",
      headers: { authorization: `Bearer ${f.ownerToken}` },
    });
    assert.equal(ownerNotifications.statusCode, 200);
    const ownerCommentNotification = ownerNotifications
      .json<{ items: Array<{ boardId: string | null; reason: string; activity: { actorKind: string; action: string } | null }> }>()
      .items.find((row) => row.boardId === f.publicBoard.id && row.activity?.action === "created");
    assert.ok(ownerCommentNotification);
    assert.equal(ownerCommentNotification.reason, "watching");
    assert.equal(ownerCommentNotification.activity?.actorKind, "apiKey");

    const memberOutboxRows = await waitForDirectNotificationOutboxRows(f.member.id, "notification:created", 1);
    assert.ok(
      memberOutboxRows.some((row) => (row.payload as { notification?: { boardId?: string } }).notification?.boardId === f.publicBoard.id),
      "public API notification fanout should persist user-scoped realtime events for durable dispatch",
    );
  } finally {
    await publicApi.close();
  }
});

void test("renaming a checklist records activity but notifies no assignee or watcher", async () => {
  const f = await seed();
  await db.insert(cardAssignees).values({ cardId: f.publicCard.id, userId: f.member.id });
  await db.insert(cardWatchers).values({ cardId: f.publicCard.id, userId: f.other.id });
  await db.insert(boardWatchers).values({ boardId: f.publicBoard.id, userId: f.member.id });
  const [checklist] = await db.insert(cardChecklists).values({ cardId: f.publicCard.id, title: "Release", position: "1000.0000000000" }).returning();

  const renamed = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.publicCard.id}/checklists/${checklist!.id}`,
    headers: { authorization: `Bearer ${f.ownerToken}` },
    payload: { title: "Launch" },
  });
  assert.equal(renamed.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const [activity] = await db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, f.publicCard.id), eq(activityEvents.action, "checklist:renamed")));
  assert.ok(activity, "the rename stays in the card's activity feed");
  assert.deepEqual(await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.activityId, activity.id)), []);
});

void test("mark read and mark all read only mutate the authenticated user's unread notifications", async () => {
  const f = await seed();

  const marked = await f.app.inject({
    method: "POST",
    url: "/notifications/read",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { notificationIds: [f.unread.id, f.otherUnread.id] },
  });
  assert.equal(marked.statusCode, 200);
  assert.deepEqual(marked.json().readIds, [f.unread.id]);

  const [memberUnread] = await db.select().from(notifications).where(eq(notifications.id, f.unread.id)).limit(1);
  const [otherUnread] = await db.select().from(notifications).where(eq(notifications.id, f.otherUnread.id)).limit(1);
  assert.ok(memberUnread?.readAt);
  assert.equal(otherUnread?.readAt, null);

  const allRead = await f.app.inject({
    method: "POST",
    url: "/notifications/read-all",
    headers: { authorization: `Bearer ${f.otherToken}` },
    payload: {},
  });
  assert.equal(allRead.statusCode, 200);
  assert.deepEqual(allRead.json().readIds, [f.otherUnread.id]);
});

void test("mark card notifications read only mutates authenticated user's accessible card notifications", async () => {
  const f = await seed();
  const [otherCardUnread] = await insertTestNotifications(db, {
      userId: f.member.id,
      cardId: f.privateCard.id,
      listId: f.privateCard.listId,
      boardId: f.privateBoard.id,
      workspaceId: f.workspace.id,
      reason: "assigned",
    })
    .returning();
  assert.ok(otherCardUnread);

  const marked = await f.app.inject({
    method: "POST",
    url: `/notifications/cards/${f.publicCard.id}/read`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: {},
  });
  assert.equal(marked.statusCode, 200);
  const markedBody = marked.json<{ readIds: string[]; readAt: string }>();
  assert.deepEqual(markedBody.readIds, [f.unread.id]);
  assert.ok(markedBody.readAt);

  const [memberCardUnread] = await db.select().from(notifications).where(eq(notifications.id, f.unread.id)).limit(1);
  const [otherUserSameCard] = await db.select().from(notifications).where(eq(notifications.id, f.otherUnread.id)).limit(1);
  const [memberOtherCard] = await db.select().from(notifications).where(eq(notifications.id, otherCardUnread!.id)).limit(1);
  assert.ok(memberCardUnread?.readAt);
  assert.equal(otherUserSameCard?.readAt, null);
  assert.equal(memberOtherCard?.readAt, null);

  // `other` is not a member of the restricted board, so board-membership access control forbids
  // them from marking its card notifications read at all.
  const otherRestrictedBoard = await f.app.inject({
    method: "POST",
    url: `/notifications/cards/${f.privateCard.id}/read`,
    headers: { authorization: `Bearer ${f.otherToken}` },
    payload: {},
  });
  assert.equal(otherRestrictedBoard.statusCode, 403);
});

void test("mark board notifications read only mutates the authenticated user's notifications on that board", async () => {
  const f = await seed();
  const [privateBoardUnread] = await insertTestNotifications(db, {
      userId: f.member.id,
      cardId: f.privateCard.id,
      listId: f.privateCard.listId,
      boardId: f.privateBoard.id,
      workspaceId: f.workspace.id,
      reason: "assigned",
    })
    .returning();
  assert.ok(privateBoardUnread);

  const marked = await f.app.inject({
    method: "POST",
    url: `/notifications/boards/${f.publicBoard.id}/read`,
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: {},
  });
  assert.equal(marked.statusCode, 200);
  assert.deepEqual(marked.json<{ readIds: string[] }>().readIds, [f.unread.id]);

  const [publicUnread] = await db.select().from(notifications).where(eq(notifications.id, f.unread.id)).limit(1);
  const [privateUnread] = await db.select().from(notifications).where(eq(notifications.id, privateBoardUnread!.id)).limit(1);
  const [otherUserUnread] = await db.select().from(notifications).where(eq(notifications.id, f.otherUnread.id)).limit(1);
  assert.ok(publicUnread?.readAt);
  assert.equal(privateUnread?.readAt, null);
  assert.equal(otherUserUnread?.readAt, null);

  const forbidden = await f.app.inject({
    method: "POST",
    url: `/notifications/boards/${f.privateBoard.id}/read`,
    headers: { authorization: `Bearer ${f.otherToken}` },
    payload: {},
  });
  assert.equal(forbidden.statusCode, 403);
});

void test("mark unread only mutates the authenticated user's read notifications", async () => {
  const f = await seed();

  const marked = await f.app.inject({
    method: "POST",
    url: "/notifications/unread",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { notificationIds: [f.recentRead.id, f.unread.id, f.otherUnread.id] },
  });
  assert.equal(marked.statusCode, 200);
  assert.deepEqual(marked.json().unreadIds, [f.recentRead.id]);

  const [memberRecent] = await db.select().from(notifications).where(eq(notifications.id, f.recentRead.id)).limit(1);
  const [memberUnread] = await db.select().from(notifications).where(eq(notifications.id, f.unread.id)).limit(1);
  const [otherUnread] = await db.select().from(notifications).where(eq(notifications.id, f.otherUnread.id)).limit(1);
  assert.equal(memberRecent?.readAt, null);
  assert.equal(memberUnread?.readAt, null);
  assert.equal(otherUnread?.readAt, null);
});
