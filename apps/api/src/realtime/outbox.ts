import { AsyncLocalStorage } from "node:async_hooks";
import { requestContext } from "@fastify/request-context";
import type { ServerToClientEvents } from "@kanera/shared/events";
import {
  boards,
  directRealtimeOutbox,
  eventOutbox,
  type DirectRealtimeOutbox,
  type DirectRealtimeOutboxScope,
  type EventOutbox,
  type EventOutboxActor,
  type EventOutboxScope,
  type McpEventSubscription,
  type WebhookEndpoint,
} from "@kanera/shared/schema";
import { and, asc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { db, pool } from "../db.js";
import { env } from "../env.js";
import { deleteInBatches } from "../lib/batch-delete.js";
import { ExpiringCache } from "../lib/expiring-cache.js";
import { loadActiveMcpSubscriptionsByWorkspace } from "../lib/mcp-events.js";
import { startSweepScheduler } from "../lib/sweep-scheduler.js";
import { enqueueWebhookDeliveriesForOutboxEvent, loadEnabledEndpointsByWorkspace } from "../lib/webhooks.js";
import { broadcastToBoard, broadcastToClient, broadcastToUser, broadcastToWorkspace } from "./broadcast.js";
import { startNotifyListener } from "./notify-listener.js";
import { errorMessage } from "../lib/error-message.js";

/** Postgres NOTIFY channel pinged for every board/workspace outbox row; the board-mirror scheduler listens too. */
export const OUTBOX_NOTIFY_CHANNEL = "kanera_event_outbox";
const DIRECT_OUTBOX_NOTIFY_CHANNEL = "kanera_direct_realtime_outbox";
const DEFAULT_PROCESS_LIMIT = 50;
const PROCESSING_LEASE_SECONDS = 30;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 1,440 minutes

type EventPayload<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>[0];
type DirectEventPayload<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>[0];
interface RealtimeOutboxDependencies {
  broadcastToBoard: typeof broadcastToBoard;
  broadcastToWorkspace: typeof broadcastToWorkspace;
  broadcastToUser: typeof broadcastToUser;
  broadcastToClient: typeof broadcastToClient;
  enqueueWebhookDeliveriesForOutboxEvent: typeof enqueueWebhookDeliveriesForOutboxEvent;
}

const defaultDependencies: RealtimeOutboxDependencies = {
  broadcastToBoard,
  broadcastToWorkspace,
  broadcastToUser,
  broadcastToClient,
  enqueueWebhookDeliveriesForOutboxEvent,
};
let dependencies = defaultDependencies;

const OUTBOX_FAILURE_MESSAGE = "event outbox processing failed";

async function notifyOutbox(eventId: string): Promise<void> {
  await pool.query("select pg_notify($1, $2)", [OUTBOX_NOTIFY_CHANNEL, eventId]);
}

async function notifyDirectOutbox(eventId: string): Promise<void> {
  await pool.query("select pg_notify($1, $2)", [DIRECT_OUTBOX_NOTIFY_CHANNEL, eventId]);
}

const BOARD_WORKSPACE_CACHE_TTL_MS = 10 * 60_000;
const boardWorkspaceCache = new ExpiringCache<string>(10_000);

export function clearBoardWorkspaceCache(): void {
  boardWorkspaceCache.clear();
}

const workspaceForBoardQuery = db
  .select({ workspaceId: boards.workspaceId })
  .from(boards)
  .where(eq(boards.id, sql.placeholder("boardId")))
  .limit(1)
  .prepare("workspaceForBoard");

async function workspaceForBoard(boardId: string): Promise<string | null> {
  const cached = boardWorkspaceCache.get(boardId);
  if (cached !== undefined) return cached;
  const [board] = await workspaceForBoardQuery.execute({ boardId });
  if (board?.workspaceId) {
    boardWorkspaceCache.set(boardId, board.workspaceId, Date.now() + BOARD_WORKSPACE_CACHE_TTL_MS);
  }
  return board?.workspaceId ?? null;
}

/**
 * A board-scoped insert that fails its board foreign key: the board was deleted after its workspace
 * was cached. Before the cache, the lookup found no board and the event was skipped silently; a late
 * emit for a just-deleted board must still be a quiet no-op, not a logged publish failure.
 */
function skipDeletedBoard(scope: EventOutboxScope, scopeId: string, err: unknown): boolean {
  if (scope !== "board") return false;
  const cause: unknown = err instanceof Error && err.cause ? err.cause : err;
  if (typeof cause !== "object" || cause === null || !("code" in cause) || cause.code !== "23503") return false;
  boardWorkspaceCache.delete(scopeId);
  return true;
}

// Automation effects are emitted inline, inside the request that triggered them. Without this scope
// they would be attributed to the triggering credential and an MCP subscriber would read an
// automation's comment as its own write.
const automationActorScope = new AsyncLocalStorage<true>();
export function publishAsAutomation<T>(fn: () => Promise<T>): Promise<T> {
  return automationActorScope.run(true, fn);
}

export function currentOutboxActor(): EventOutboxActor {
  const none = { userId: null, apiKeyId: null, agentGrantId: null };
  if (automationActorScope.getStore()) return { kind: "automation", ...none };
  const kind = requestContext.get("authKind");
  // No request context means a worker, sweep or other background job.
  if (!kind) return { kind: "system", ...none };
  return {
    kind,
    userId: requestContext.get("userId") ?? null,
    apiKeyId: requestContext.get("credentialApiKeyId") ?? null,
    agentGrantId: requestContext.get("agentGrantId") ?? null,
    serviceClientId: requestContext.get("credentialServiceClientId") ?? null,
  };
}

export async function publishRealtimeEvent<E extends keyof ServerToClientEvents>(
  scope: EventOutboxScope,
  scopeId: string,
  eventType: E,
  payload: EventPayload<E>,
  options: { realtimeDispatched?: boolean } = {},
): Promise<EventOutbox | null> {
  const workspaceId = scope === "workspace" ? scopeId : await workspaceForBoard(scopeId);
  if (!workspaceId) return null;

  let event: EventOutbox | undefined;
  try {
    [event] = await db
      .insert(eventOutbox)
      .values({
        scope,
        scopeId,
        workspaceId,
        boardId: scope === "board" ? scopeId : null,
        eventType,
        payload,
        actor: currentOutboxActor(),
        realtimeDispatched: options.realtimeDispatched ?? false,
      })
      .returning();
  } catch (err) {
    if (skipDeletedBoard(scope, scopeId, err)) return null;
    throw err;
  }

  if (event) void notifyOutbox(event.id).catch(() => undefined);
  return event ?? null;
}

/**
 * One durable row per event for a run of events in one scope, without an INSERT and NOTIFY round
 * trip each. The dispatcher claims by (created_at, id): rows of one statement share created_at, and
 * their ids come from uuidv7(), which only increases within a backend, so the run keeps its order.
 */
export async function publishRealtimeEvents(
  scope: EventOutboxScope,
  scopeId: string,
  events: { eventType: keyof ServerToClientEvents; payload: EventPayload<keyof ServerToClientEvents>; realtimeDispatched: boolean }[],
): Promise<void> {
  if (!events.length) return;
  const workspaceId = scope === "workspace" ? scopeId : await workspaceForBoard(scopeId);
  if (!workspaceId) return;
  const actor = currentOutboxActor();
  let inserted: { id: string }[];
  try {
    inserted = await db.insert(eventOutbox).values(events.map(({ eventType, payload, realtimeDispatched }) => ({
      scope, scopeId, workspaceId, boardId: scope === "board" ? scopeId : null, eventType, payload, actor, realtimeDispatched,
    }))).returning({ id: eventOutbox.id });
  } catch (err) {
    if (skipDeletedBoard(scope, scopeId, err)) return;
    throw err;
  }
  if (inserted[0]) void notifyOutbox(inserted[0].id).catch(() => undefined);
}

export async function publishDirectRealtimeEvent<E extends keyof ServerToClientEvents>(
  scope: DirectRealtimeOutboxScope,
  scopeId: string,
  eventType: E,
  payload: DirectEventPayload<E>,
  options: { realtimeDispatched?: boolean } = {},
): Promise<DirectRealtimeOutbox | null> {
  // Direct realtime events have no webhook phase and no reconnect replay consumer. The outbox only
  // exists for events an io-less process could not hand to Socket.IO inline, such as public API or
  // MCP-triggered notification fanout.
  if (options.realtimeDispatched) return null;

  const [event] = await db
    .insert(directRealtimeOutbox)
    .values({
      scope,
      userId: scope === "user" ? scopeId : null,
      clientId: scope === "client" ? scopeId : null,
      eventType,
      payload,
      realtimeDispatched: false,
    })
    .returning();

  if (event) void notifyDirectOutbox(event.id).catch(() => undefined);
  return event ?? null;
}

/** Preserve one durable row per recipient while avoiding one INSERT/NOTIFY round trip per user. */
export async function publishUserRealtimeEvents<E extends keyof ServerToClientEvents>(
  eventType: E,
  recipients: { userId: string; payload: DirectEventPayload<E> }[],
): Promise<void> {
  // Keep SQL parameter and JSON allocation sizes bounded even at the notification fanout cap.
  for (let offset = 0; offset < recipients.length; offset += 100) {
    const events = await db.insert(directRealtimeOutbox).values(recipients.slice(offset, offset + 100).map(({ userId, payload }) => ({
      scope: "user" as const, userId, eventType, payload, realtimeDispatched: false,
    }))).returning({ id: directRealtimeOutbox.id });
    if (events[0]) void notifyDirectOutbox(events[0].id).catch(() => undefined);
  }
}

async function processEvent(event: EventOutbox, endpoints: WebhookEndpoint[] | undefined, mcpSubscriptions: McpEventSubscription[]): Promise<void> {
  if (!event.realtimeDispatched) {
    if (event.scope === "board") {
      dependencies.broadcastToBoard(event.scopeId, event.eventType, event.payload);
    } else {
      dependencies.broadcastToWorkspace(event.scopeId, event.eventType, event.payload);
    }
    // Persist realtimeDispatched on its own, immediately after the broadcast, so that if the webhook
    // enqueue below throws, a later retry resumes at webhook enqueue and never rebroadcasts. The
    // final "both flags done" write is batched once per drain by the caller, not per event.
    // The lease stays held: webhook enqueue below is still this drain's work, and clearing it here
    // would let another dispatcher claim the half-processed row and enqueue the same webhooks.
    await db
      .update(eventOutbox)
      .set({
        realtimeDispatched: true,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(eventOutbox.id, event.id));
  }

  if (!event.webhooksEnqueued) {
    await dependencies.enqueueWebhookDeliveriesForOutboxEvent(event, endpoints, mcpSubscriptions);
  }
}

async function processDirectEvent(event: DirectRealtimeOutbox): Promise<void> {
  if (event.realtimeDispatched) return;
  if (event.scope === "user") {
    if (!event.userId) throw new Error("direct realtime user event missing user id");
    dependencies.broadcastToUser(event.userId, event.eventType, event.payload);
  } else {
    if (!event.clientId) throw new Error("direct realtime client event missing client id");
    dependencies.broadcastToClient(event.clientId, event.eventType, event.payload);
  }
}

export function setRealtimeOutboxDependenciesForTests(overrides: Partial<RealtimeOutboxDependencies>): () => void {
  dependencies = { ...defaultDependencies, ...overrides };
  return () => {
    dependencies = defaultDependencies;
  };
}

export interface RealtimeOutboxResult {
  processed: number;
  // True when we claimed a full batch, signalling more rows are likely pending. The
  // dispatcher uses this to keep draining immediately rather than waiting a poll window.
  drainedFull: boolean;
}

export async function processRealtimeOutbox(options: { log?: FastifyBaseLogger; limit?: number } = {}): Promise<RealtimeOutboxResult> {
  const limit = options.limit ?? DEFAULT_PROCESS_LIMIT;
  const events = await db.transaction(async (tx) => {
    // Rows are claimed oldest-first, but retried rows may still be delivered after newer
    // events. Clients must tolerate this via desync/resync handling for ordered pairs such
    // as rebalance-before-*:moved.
    const claimed = await tx.execute<{ id: string }>(sql`
      update event_outbox
      set
        processing_lease_expires_at = now() + (${PROCESSING_LEASE_SECONDS} || ' seconds')::interval,
        attempts = attempts + 1,
        updated_at = now()
      where id in (
        select id
        from event_outbox
        where
          (realtime_dispatched = false or webhooks_enqueued = false)
          and (processing_lease_expires_at is null or processing_lease_expires_at <= now())
        order by created_at, id
        limit ${limit}
        for update skip locked
      )
      returning id
    `);
    const ids = claimed.rows.map((row) => row.id);
    if (ids.length === 0) return [];
    return tx.select().from(eventOutbox).where(inArray(eventOutbox.id, ids)).orderBy(asc(eventOutbox.createdAt), asc(eventOutbox.id));
  });

  if (events.length === 0) return { processed: 0, drainedFull: false };

  // Load enabled webhook endpoints once for the whole batch instead of one SELECT per event. Only
  // workspaces with events still needing webhook enqueue are queried; many drains touch a handful
  // of workspaces, so this collapses N per-event lookups into one.
  const workspacesNeedingWebhooks = [
    ...new Set(events.filter((event) => !event.webhooksEnqueued).map((event) => event.workspaceId)),
  ];
  const endpointsByWorkspace = await loadEnabledEndpointsByWorkspace(workspacesNeedingWebhooks);
  // MCP subscriptions share this batch lookup discipline: adding events must not reintroduce
  // a subscription SELECT for every outbox row, especially on busy boards with no subscribers.
  const mcpSubscriptionsByWorkspace = await loadActiveMcpSubscriptionsByWorkspace(workspacesNeedingWebhooks);

  const completedIds: string[] = [];
  for (const event of events) {
    try {
      // An absent map entry is a cached empty result, not a request to query this workspace again.
      await processEvent(event, endpointsByWorkspace.get(event.workspaceId) ?? [], mcpSubscriptionsByWorkspace.get(event.workspaceId) ?? []);
      completedIds.push(event.id);
    } catch (err) {
      options.log?.error({ err, eventId: event.id, eventType: event.eventType }, "event outbox processing failed");
      await db
        .update(eventOutbox)
        .set({
          lastError: errorMessage(err, OUTBOX_FAILURE_MESSAGE),
          processingLeaseExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(eventOutbox.id, event.id));
    }
  }

  // Mark every fully-processed event done in a single UPDATE rather than one write per event.
  // Failed events are excluded here; their lease/lastError were already set by the catch block.
  if (completedIds.length > 0) {
    await db
      .update(eventOutbox)
      .set({
        realtimeDispatched: true,
        webhooksEnqueued: true,
        lastError: null,
        processingLeaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(inArray(eventOutbox.id, completedIds));
  }

  return { processed: events.length, drainedFull: events.length >= limit };
}

export async function processDirectRealtimeOutbox(options: { log?: FastifyBaseLogger; limit?: number } = {}): Promise<RealtimeOutboxResult> {
  const limit = options.limit ?? DEFAULT_PROCESS_LIMIT;
  const events = await db.transaction(async (tx) => {
    const claimed = await tx.execute<{ id: string }>(sql`
      update direct_realtime_outbox
      set
        processing_lease_expires_at = now() + (${PROCESSING_LEASE_SECONDS} || ' seconds')::interval,
        attempts = attempts + 1,
        updated_at = now()
      where id in (
        select id
        from direct_realtime_outbox
        where
          realtime_dispatched = false
          and (processing_lease_expires_at is null or processing_lease_expires_at <= now())
        order by created_at, id
        limit ${limit}
        for update skip locked
      )
      returning id
    `);
    const ids = claimed.rows.map((row) => row.id);
    if (ids.length === 0) return [];
    return tx.select().from(directRealtimeOutbox).where(inArray(directRealtimeOutbox.id, ids)).orderBy(asc(directRealtimeOutbox.createdAt), asc(directRealtimeOutbox.id));
  });

  if (events.length === 0) return { processed: 0, drainedFull: false };

  const completedIds: string[] = [];
  for (const event of events) {
    try {
      await processDirectEvent(event);
      completedIds.push(event.id);
    } catch (err) {
      options.log?.error({ err, eventId: event.id, eventType: event.eventType, scope: event.scope }, "direct realtime outbox processing failed");
      await db
        .update(directRealtimeOutbox)
        .set({
          lastError: errorMessage(err, OUTBOX_FAILURE_MESSAGE),
          processingLeaseExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(directRealtimeOutbox.id, event.id));
    }
  }

  if (completedIds.length > 0) {
    await db
      .update(directRealtimeOutbox)
      .set({
        realtimeDispatched: true,
        lastError: null,
        processingLeaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(inArray(directRealtimeOutbox.id, completedIds));
  }

  return { processed: events.length, drainedFull: events.length >= limit };
}

/**
 * Purges rows every consumer has finished with, then the stuck backstop. The event outbox waits for
 * both realtime and webhook fan-out; the direct outbox has only the realtime consumer.
 */
async function cleanupOutboxTable(
  table: typeof eventOutbox | typeof directRealtimeOutbox,
  processed: SQL,
  pending: SQL,
  label: "event outbox" | "direct realtime outbox",
  options: { log?: FastifyBaseLogger; now?: Date } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - env.REALTIME_OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const deletedCount = await deleteInBatches(db, table, table.id, and(processed, lt(table.createdAt, cutoff)));
  if (deletedCount > 0) {
    options.log?.info({ deletedCount, retentionDays: env.REALTIME_OUTBOX_RETENTION_DAYS }, `purged processed ${label} rows`);
  }
  const stuck = await purgeStuckOutboxRows(table, pending, now, options.log, label);
  return deletedCount + stuck;
}

function cleanupRealtimeOutbox(options: { log?: FastifyBaseLogger; now?: Date } = {}): Promise<number> {
  return cleanupOutboxTable(
    eventOutbox,
    and(eq(eventOutbox.realtimeDispatched, true), eq(eventOutbox.webhooksEnqueued, true))!,
    or(eq(eventOutbox.realtimeDispatched, false), eq(eventOutbox.webhooksEnqueued, false))!,
    "event outbox",
    options,
  );
}

function cleanupDirectRealtimeOutbox(options: { log?: FastifyBaseLogger; now?: Date } = {}): Promise<number> {
  return cleanupOutboxTable(
    directRealtimeOutbox,
    eq(directRealtimeOutbox.realtimeDispatched, true),
    eq(directRealtimeOutbox.realtimeDispatched, false),
    "direct realtime outbox",
    options,
  );
}

/**
 * Backstop for rows that never dispatch (unhealthy realtime/webhook delivery). Past
 * OUTBOX_STUCK_RETENTION_DAYS a row is deleted regardless of dispatch status — an undelivered realtime
 * event this old is stale (clients have long since reconnected and re-fetched current state) and the
 * webhook side is past any retry horizon. Matching the partial pending index avoids full-scanning
 * 30 days of already-processed outbox history on every daily sweep.
 */
async function purgeStuckOutboxRows(
  table: typeof eventOutbox | typeof directRealtimeOutbox,
  pending: SQL,
  now: Date,
  log: FastifyBaseLogger | undefined,
  label: string,
): Promise<number> {
  const cutoff = new Date(now.getTime() - env.OUTBOX_STUCK_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const deletedCount = await deleteInBatches(db, table, table.id, and(pending, lt(table.createdAt, cutoff)));
  if (deletedCount > 0) {
    log?.warn(
      { deletedCount, retentionDays: env.OUTBOX_STUCK_RETENTION_DAYS },
      `purged stuck (undelivered) ${label} rows past backstop retention`,
    );
  }
  return deletedCount;
}

export function startRealtimeOutboxDispatcher(
  options: { log?: FastifyBaseLogger; pollMs?: number; onDeliveriesEnqueued?: () => void } = {},
): () => Promise<void> {
  const pollMs = options.pollMs ?? env.REALTIME_OUTBOX_POLL_MS;

  // Drain dispatcher: single-flight, and when a run drains a full batch it continues
  // immediately so a backlog of outbox rows isn't paced one batch per poll window. After
  // any run that processed rows we wake the webhook scheduler so deliveries this drain
  // enqueued go out promptly instead of waiting up to a full webhook poll interval.
  const dispatcher = startSweepScheduler({
    name: "realtime-outbox",
    task: async () => {
      const result = await processRealtimeOutbox({ log: options.log });
      // A drain that processed rows may have enqueued webhook deliveries; wake the webhook
      // scheduler now rather than letting them sit until its next poll. Over-triggering when
      // no webhook was actually due is harmless — an empty delivery run is cheap.
      if (result.processed > 0) options.onDeliveriesEnqueued?.();
      return result;
    },
    nextDelayMs: (result) => (result?.drainedFull ? 0 : pollMs),
    log: options.log,
  });

  // Wake on every realtime mutation: NOTIFY collapses the public-API → fanout latency to
  // the insert, with the poll loop as a durability fallback. trigger() respects the
  // dispatcher's single-flight guard, so a NOTIFY mid-run coalesces to one rerun.
  const listener = startNotifyListener({ channel: OUTBOX_NOTIFY_CHANNEL, onNotify: () => dispatcher.trigger(), log: options.log, label: "event outbox" });

  const cleanup = startSweepScheduler({
    name: "realtime-outbox-cleanup",
    task: () => cleanupRealtimeOutbox({ log: options.log }),
    nextDelayMs: CLEANUP_INTERVAL_MS,
    log: options.log,
  });

  return async () => {
    await Promise.all([dispatcher.stop(), cleanup.stop(), listener.release()]);
  };
}

export function startDirectRealtimeOutboxDispatcher(
  options: { log?: FastifyBaseLogger; pollMs?: number } = {},
): () => Promise<void> {
  const pollMs = options.pollMs ?? env.REALTIME_OUTBOX_POLL_MS;

  const dispatcher = startSweepScheduler({
    name: "direct-realtime-outbox",
    task: () => processDirectRealtimeOutbox({ log: options.log }),
    nextDelayMs: (result) => (result?.drainedFull ? 0 : pollMs),
    log: options.log,
  });

  const listener = startNotifyListener({ channel: DIRECT_OUTBOX_NOTIFY_CHANNEL, onNotify: () => dispatcher.trigger(), log: options.log, label: "direct realtime outbox" });

  const cleanup = startSweepScheduler({
    name: "direct-realtime-outbox-cleanup",
    task: () => cleanupDirectRealtimeOutbox({ log: options.log }),
    nextDelayMs: CLEANUP_INTERVAL_MS,
    log: options.log,
  });

  return async () => {
    await Promise.all([dispatcher.stop(), cleanup.stop(), listener.release()]);
  };
}
