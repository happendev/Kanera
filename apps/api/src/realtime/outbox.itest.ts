import "../test/setup.integration.js";
import { insertTestUsers } from "../test/user-fixtures.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { boardMembers, boards, cards, directRealtimeOutbox, eventOutbox, lists, webhookDeliveries, webhookEndpoints } from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import { db } from "../db.js";
import { encryptSecret } from "../lib/secrets.js";
import { buildIntegrationServer } from "../test/integration.js";
import { emitToBoardAudience } from "./emit.js";
import { processDirectRealtimeOutbox, processRealtimeOutbox, publishDirectRealtimeEvent, publishRealtimeEvent, setRealtimeOutboxDependenciesForTests } from "./outbox.js";
import { signupOwner } from "../test/api-fixtures.js";

void test("public-api style board events are persisted then fan out to webhook delivery", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<{ id: string }>();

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
      title: "External update",
      position: "1000.0000000000",
      createdById: user.id,
    })
    .returning();
  assert.ok(card);

  const [endpoint] = await db
    .insert(webhookEndpoints)
    .values({
      workspaceId: workspace.id,
      createdById: user.id,
      name: "Events",
      url: "https://example.test/webhook",
      encryptedSecret: encryptSecret("secret"),
      eventTypes: ["card:deleted"],
    })
    .returning();
  assert.ok(endpoint);

  const event = await publishRealtimeEvent("board", board.id, "card:deleted", {
    boardId: board.id,
    cardId: card.id,
  });
  assert.ok(event);
  assert.equal(event.workspaceId, workspace.id);
  assert.equal(event.boardId, board.id);
  assert.equal(event.realtimeDispatched, false);
  assert.equal(event.webhooksEnqueued, false);

  await processRealtimeOutbox({ limit: 10 });

  const [processed] = await db.select().from(eventOutbox).where(eq(eventOutbox.id, event.id));
  assert.equal(processed?.realtimeDispatched, true);
  assert.equal(processed?.webhooksEnqueued, true);
  assert.equal(processed?.lastError, null);

  const deliveries = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.outboxEventId, event.id));
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0]?.endpointId, endpoint.id);
  assert.equal(deliveries[0]?.eventType, "card:deleted");
  assert.equal(deliveries[0]?.payload.id, event.id);
  assert.equal(deliveries[0]?.payload.boardId, board.id);
  assert.equal(deliveries[0]?.payload.cardId, card.id);

  await processRealtimeOutbox({ limit: 10 });

  const duplicateCheck = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.outboxEventId, event.id));
  assert.equal(duplicateCheck.length, 1);
});

void test("filtered board events write webhook outbox and io-less direct user outbox without workspace rebroadcast", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Filtered" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<{ id: string }>();

  const [boardMember] = await insertTestUsers(db, {
      clientId: user.clientId,
      clientRole: "member",
      email: "board-member@example.com",
      passwordHash: "x",
      displayName: "Board Member",
    })
    .returning();
  assert.ok(boardMember);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Filtered Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  await db.insert(boardMembers).values({ boardId: board.id, userId: boardMember.id, role: "observer" });

  // Retain the original audience-resolution coverage before testing an explicit stale audience.
  await emitToBoardAudience(board.id, "board:updated", { board });
  const resolvedRows = await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.eventType, "board:updated"));
  assert.deepEqual(resolvedRows.map(row => row.userId).sort(), [user.id, boardMember.id].sort());
  await db.delete(directRealtimeOutbox).where(eq(directRealtimeOutbox.eventType, "board:updated"));
  await db.delete(eventOutbox).where(and(eq(eventOutbox.eventType, "board:updated"), eq(eventOutbox.boardId, board.id)));

  // Cross a bulk-insert boundary and model deletion after audience resolution. Browser E2E cannot
  // deterministically place a deletion between the audience query and its outbox insert.
  const recipients = await insertTestUsers(db, Array.from({ length: 101 }, (_, index) => ({
    clientId: user.clientId, email: `recipient-${index}@example.com`, passwordHash: "x", displayName: `Recipient ${index}`,
  }))).returning();
  const audience = [user.id, boardMember.id, "11111111-1111-4111-8111-111111111111", ...recipients.map(row => row.id), user.id];
  await emitToBoardAudience(board.id, "board:updated", { board }, { audienceUserIds: audience });

  const [event] = await db
    .select()
    .from(eventOutbox)
    .where(and(eq(eventOutbox.eventType, "board:updated"), eq(eventOutbox.boardId, board.id)));
  assert.ok(event);
  assert.equal(event.realtimeDispatched, true);
  assert.equal(event.webhooksEnqueued, false);

  const directRows = await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.eventType, "board:updated"));
  assert.ok(directRows.some((row) => row.userId === user.id));
  assert.ok(directRows.some((row) => row.userId === boardMember.id));
  assert.equal(directRows.length, 103, "every surviving unique recipient gets exactly one row across chunks");
  assert.deepEqual(directRows.map(row => row.userId).sort(), [user.id, boardMember.id, ...recipients.map(row => row.id)].sort());
  assert.ok(directRows.every(row => JSON.stringify(row.payload) === JSON.stringify(directRows[0]!.payload)));

  let workspaceBroadcasts = 0;
  const restore = setRealtimeOutboxDependenciesForTests({
    broadcastToWorkspace: () => {
      workspaceBroadcasts += 1;
      return true;
    },
  });
  try {
    await processRealtimeOutbox({ limit: 10 });
  } finally {
    restore();
  }
  assert.equal(workspaceBroadcasts, 0);

  const [processed] = await db.select().from(eventOutbox).where(eq(eventOutbox.id, event.id));
  assert.equal(processed?.realtimeDispatched, true);
  assert.equal(processed?.webhooksEnqueued, true);
});

void test("outbox retry does not rebroadcast after webhook enqueue fails", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Retry Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<{ id: string }>();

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
      title: "External update",
      position: "1000.0000000000",
      createdById: user.id,
    })
    .returning();
  assert.ok(card);

  const event = await publishRealtimeEvent("board", board.id, "card:deleted", {
    boardId: board.id,
    cardId: card.id,
  });
  assert.ok(event);

  let broadcastCount = 0;
  let enqueueAttempts = 0;
  const restoreDependencies = setRealtimeOutboxDependenciesForTests({
    broadcastToBoard: () => {
      broadcastCount += 1;
      return true;
    },
    enqueueWebhookDeliveriesForOutboxEvent: async () => {
      enqueueAttempts += 1;
      if (enqueueAttempts === 1) throw new Error("webhook enqueue unavailable");
    },
  });

  try {
    await processRealtimeOutbox({ limit: 10 });

    const [failed] = await db.select().from(eventOutbox).where(eq(eventOutbox.id, event.id));
    assert.equal(broadcastCount, 1);
    assert.equal(enqueueAttempts, 1);
    assert.equal(failed?.realtimeDispatched, true);
    assert.equal(failed?.webhooksEnqueued, false);
    assert.equal(failed?.lastError, "webhook enqueue unavailable");

    await processRealtimeOutbox({ limit: 10 });

    const [processed] = await db.select().from(eventOutbox).where(eq(eventOutbox.id, event.id));
    assert.equal(broadcastCount, 1);
    assert.equal(enqueueAttempts, 2);
    assert.equal(processed?.realtimeDispatched, true);
    assert.equal(processed?.webhooksEnqueued, true);
    assert.equal(processed?.lastError, null);
  } finally {
    restoreDependencies();
  }
});

void test("a second dispatcher cannot claim a row while its webhook enqueue is still running", async () => {
  const app = await buildIntegrationServer();
  const { accessToken } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });
  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Lease" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: wsCreated.json<{ id: string }>().id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  const event = await publishRealtimeEvent("board", board!.id, "card:deleted", { boardId: board!.id, cardId: crypto.randomUUID() });
  assert.ok(event);

  let enqueueCalls = 0;
  let concurrentProcessed: number | null = null;
  const restoreDependencies = setRealtimeOutboxDependenciesForTests({
    broadcastToBoard: () => true,
    enqueueWebhookDeliveriesForOutboxEvent: async () => {
      enqueueCalls += 1;
      // Another app process drains while this one is between broadcast and webhook enqueue.
      if (concurrentProcessed === null) concurrentProcessed = (await processRealtimeOutbox({ limit: 10 })).processed;
    },
  });
  try {
    await processRealtimeOutbox({ limit: 10 });
  } finally {
    restoreDependencies();
  }

  assert.equal(concurrentProcessed, 0);
  assert.equal(enqueueCalls, 1);
  const [row] = await db.select().from(eventOutbox).where(eq(eventOutbox.id, event.id));
  assert.equal(row?.webhooksEnqueued, true);
  assert.equal(row?.processingLeaseExpiresAt, null);
});

void test("direct realtime outbox dispatches user and client events without webhooks", async () => {
  const app = await buildIntegrationServer();

  const { user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const userEvent = await publishDirectRealtimeEvent("user", user.id, "notification:read", {
    notificationIds: ["11111111-1111-1111-1111-111111111111"],
    readAt: "2026-05-21T01:00:00.000Z",
  });
  const clientEvent = await publishDirectRealtimeEvent("client", user.clientId, "client:updated", {
    clientId: user.clientId,
    name: "Acme",
    logoUrl: null,
  });
  assert.ok(userEvent);
  assert.ok(clientEvent);

  const broadcasts: Array<{ scope: string; id: string; event: string }> = [];
  const restoreDependencies = setRealtimeOutboxDependenciesForTests({
    broadcastToUser: (id, event) => {
      broadcasts.push({ scope: "user", id, event });
      return true;
    },
    broadcastToClient: (id, event) => {
      broadcasts.push({ scope: "client", id, event });
      return true;
    },
  });

  try {
    const result = await processDirectRealtimeOutbox({ limit: 10 });
    assert.equal(result.processed, 2);
    assert.deepEqual(
      broadcasts.sort((a, b) => a.scope.localeCompare(b.scope)),
      [
        { scope: "client", id: user.clientId, event: "client:updated" },
        { scope: "user", id: user.id, event: "notification:read" },
      ],
    );

    const rows = await db.select().from(directRealtimeOutbox);
    assert.equal(rows.length, 2);
    assert.equal(rows.every((row) => row.realtimeDispatched && row.lastError === null), true);
  } finally {
    restoreDependencies();
  }
});

void test("direct realtime outbox skips rows when inline broadcast already succeeded", async () => {
  const app = await buildIntegrationServer();

  const { user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const event = await publishDirectRealtimeEvent("user", user.id, "notification:allRead", {
    readAt: "2026-05-21T02:00:00.000Z",
  }, { realtimeDispatched: true });
  assert.equal(event, null);

  const rows = await db.select().from(directRealtimeOutbox);
  assert.equal(rows.length, 0);

  const result = await processDirectRealtimeOutbox({ limit: 10 });
  assert.equal(result.processed, 0);
});

void test("direct realtime outbox retries failed broadcasts", async () => {
  const app = await buildIntegrationServer();

  const { user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const event = await publishDirectRealtimeEvent("user", user.id, "notification:allRead", {
    readAt: "2026-05-21T02:00:00.000Z",
  });
  assert.ok(event);

  let attempts = 0;
  const restoreDependencies = setRealtimeOutboxDependenciesForTests({
    broadcastToUser: () => {
      attempts += 1;
      if (attempts === 1) throw new Error("socket adapter unavailable");
      return true;
    },
  });

  try {
    await processDirectRealtimeOutbox({ limit: 10 });

    const [failed] = await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.id, event.id));
    assert.equal(attempts, 1);
    assert.equal(failed?.realtimeDispatched, false);
    assert.equal(failed?.lastError, "socket adapter unavailable");
    assert.equal(failed?.processingLeaseExpiresAt, null);

    await processDirectRealtimeOutbox({ limit: 10 });

    const [processed] = await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.id, event.id));
    assert.equal(attempts, 2);
    assert.equal(processed?.realtimeDispatched, true);
    assert.equal(processed?.lastError, null);
  } finally {
    restoreDependencies();
  }
});

void test("an event for a board deleted after its workspace was cached is skipped quietly", async () => {
  const app = await buildIntegrationServer();
  const { accessToken } = await signupOwner(app, { orgName: "Acme Deleted Board", email: "owner-deleted-board@example.com", displayName: "Owner" });
  const wsCreated = await app.inject({ method: "POST", url: "/workspaces", headers: { authorization: `Bearer ${accessToken}` }, payload: { name: "Delivery" } });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<{ id: string }>();
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Short-lived", position: "1000.0000000000" }).returning();
  assert.ok(board);

  // The first publish caches the board's workspace; deleting the board then leaves the cache stale.
  assert.ok(await publishRealtimeEvent("board", board.id, "board:updated", { board } as never));
  await db.delete(eventOutbox).where(eq(eventOutbox.boardId, board.id));
  await db.delete(boards).where(eq(boards.id, board.id));

  assert.equal(await publishRealtimeEvent("board", board.id, "board:updated", { board } as never), null);
  assert.equal((await db.select().from(eventOutbox).where(eq(eventOutbox.scopeId, board.id))).length, 0);
  await app.close();
});
