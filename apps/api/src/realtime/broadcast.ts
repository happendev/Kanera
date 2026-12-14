import { SERVER_EVENTS, type ServerToClientEvents } from "@kanera/shared/events";
import { boardMembers, boards } from "@kanera/shared/schema";
import { requestContext } from "@fastify/request-context";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db.js";
import { ExpiringCache } from "../lib/expiring-cache.js";
import { getRedis, subscribeToChannel } from "../redis.js";
import { maybeGetIo } from "./io.js";
import { logRealtimeEmit } from "./metrics.js";
import { boardVisibleWorkspaceRoom } from "./rooms.js";

// Short TTL cache avoids running a board_member query on every single board emit for the common
// case (no assigned-items-only members). Invalidated on membership mutations and whenever a
// restricted member joins a board via Socket.IO, in this process and, through the Valkey channel
// below, in every other process that broadcasts. The short TTL only bounds a lost message.
const RESTRICTED_MEMBERS_CACHE_TTL_MS = 3_000;
const restrictedBoardMembersCache = new ExpiringCache<string[]>(10_000);

// Process-to-process only: never a client event. Membership can change in any process (app replica,
// public API, admin) while only Socket.IO-holding processes cache the list, so without this a member
// just made assigned-items-only elsewhere would miss their card events until the TTL lapsed.
const RESTRICTED_MEMBERS_INVALIDATE_CHANNEL = "kanera:restricted-board-members:invalidate";

export function invalidateRestrictedBoardMembersCache(boardId: string): void {
  restrictedBoardMembersCache.delete(boardId);
  try {
    // Best effort and never awaited by the mutation: a lost publish costs at most the TTL.
    void getRedis().publish(RESTRICTED_MEMBERS_INVALIDATE_CHANNEL, boardId).catch(() => undefined);
  } catch {
    // Valkey is not initialised (isolated unit tests); the local delete above is all there is to do.
  }
}

/** Called by processes that broadcast, so membership changes made elsewhere drop their cached list. */
export function subscribeRestrictedBoardMembersInvalidation(): Promise<() => Promise<void>> {
  return subscribeToChannel(RESTRICTED_MEMBERS_INVALIDATE_CHANNEL, (boardId) => {
    restrictedBoardMembersCache.delete(boardId);
  });
}

export function clearRestrictedBoardMembersCache(): void {
  restrictedBoardMembersCache.clear();
}

async function getRestrictedBoardMembers(boardId: string, fresh = false): Promise<string[]> {
  const cached = fresh ? undefined : restrictedBoardMembersCache.get(boardId);
  if (cached !== undefined) return cached;
  const rows = await db.select({ userId: boardMembers.userId })
    .from(boardMembers)
    .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.assignedItemsOnly, true)));
  const memberIds = rows.map((row) => row.userId);
  restrictedBoardMembersCache.set(boardId, memberIds, Date.now() + RESTRICTED_MEMBERS_CACHE_TTL_MS);
  return memberIds;
}

function shouldUseOutboxOnly(): boolean {
  return requestContext.get("realtimeOutboxOnly") === true;
}

/**
 * Workspace-scoped entities that a board-open response already exposes to every board viewer.
 *
 * Board guests deliberately do not join the workspace event room, because membership and other
 * workspace-wide events are outside their access boundary. Lists, labels, and custom fields are
 * different: they are shared by every board in the workspace, so a guest's open board and Global
 * Work projection both need their updates. Keep this allowlist narrow so adding a new workspace
 * event never silently broadens guest visibility.
 */
const BOARD_VISIBLE_WORKSPACE_EVENTS = new Set<keyof ServerToClientEvents>([
  SERVER_EVENTS.LIST_CREATED,
  SERVER_EVENTS.LIST_UPDATED,
  SERVER_EVENTS.LIST_MOVED,
  SERVER_EVENTS.LIST_REBALANCED,
  SERVER_EVENTS.LIST_DELETED,
  SERVER_EVENTS.CARD_LABEL_CREATED,
  SERVER_EVENTS.CARD_LABEL_UPDATED,
  SERVER_EVENTS.CARD_LABEL_MOVED,
  SERVER_EVENTS.CARD_LABEL_REBALANCED,
  SERVER_EVENTS.CARD_LABEL_DELETED,
  SERVER_EVENTS.CUSTOM_FIELD_CREATED,
  SERVER_EVENTS.CUSTOM_FIELD_UPDATED,
  SERVER_EVENTS.CUSTOM_FIELD_MOVED,
  SERVER_EVENTS.CUSTOM_FIELD_REBALANCED,
  SERVER_EVENTS.CUSTOM_FIELD_DELETED,
  SERVER_EVENTS.CUSTOM_FIELD_OPTION_CREATED,
  SERVER_EVENTS.CUSTOM_FIELD_OPTION_UPDATED,
  SERVER_EVENTS.CUSTOM_FIELD_OPTION_MOVED,
  SERVER_EVENTS.CUSTOM_FIELD_OPTION_REBALANCED,
  SERVER_EVENTS.CUSTOM_FIELD_OPTION_DELETED,
]);

export function broadcastToBoard<E extends keyof ServerToClientEvents>(
  boardId: string,
  event: E,
  payload: Parameters<ServerToClientEvents[E]>[0],
): boolean {
  if (shouldUseOutboxOnly()) return false;
  const io = maybeGetIo();
  if (!io) return false;
  const startedAt = performance.now();
  // Typed broadcast to the board room. Socket.IO's generic typing on `.emit` is permissive
  // so we cast here once and let consumers stay strict.
  (io.to(`board:${boardId}`).emit as (e: E, a: Parameters<ServerToClientEvents[E]>[0]) => void)(event, payload);
  // Restricted members never join the unfiltered board room. Re-evaluate card visibility at
  // dispatch time (including outbox replay) and deliver only through their private user rooms.
  void broadcastToRestrictedBoardMembers(boardId, event, payload).catch(() => undefined);
  logRealtimeEmit({
    scope: "board",
    targetId: boardId,
    event,
    payload,
    durationMs: performance.now() - startedAt,
    roomSize: () => io.sockets.adapter.rooms.get(`board:${boardId}`)?.size,
  });
  return true;
}

export function broadcastManyToBoard(
  boardId: string,
  events: { event: keyof ServerToClientEvents; payload: Parameters<ServerToClientEvents[keyof ServerToClientEvents]>[0] }[],
): boolean {
  if (events.length === 0) return false;
  if (shouldUseOutboxOnly()) return false;
  const io = maybeGetIo();
  if (!io) return false;
  const room = `board:${boardId}`;
  const roomEmitter = io.to(room);
  for (const { event, payload } of events) {
    const startedAt = performance.now();
    (roomEmitter.emit as (e: keyof ServerToClientEvents, a: unknown) => void)(event, payload);
    logRealtimeEmit({
      scope: "board",
      targetId: boardId,
      event,
      payload,
      durationMs: performance.now() - startedAt,
      roomSize: () => io.sockets.adapter.rooms.get(room)?.size,
    });
  }
  // Check restricted members once for the entire batch rather than firing N concurrent unawaited
  // DB queries, and resolve card visibility across all distinct cards in a single SQL query.
  void broadcastBatchToRestrictedBoardMembers(boardId, events).catch(() => undefined);
  return true;
}

const VISIBILITY_CHANGED_EVENTS = new Set<string>([
  "card:deleted",
  "card:assignees:set",
  "card:checklistItem:created",
  "card:checklistItem:updated",
  "card:checklistItem:deleted",
]);

async function broadcastBatchToRestrictedBoardMembers(
  boardId: string,
  events: { event: keyof ServerToClientEvents; payload: unknown }[],
): Promise<void> {
  const server = maybeGetIo();
  if (!server) return;
  // Card events are safe with a cached member list: the visibility query below re-joins
  // board_member, so a just-removed member never matches. Board-level events (no card id) go to every
  // listed member unfiltered, so they read membership fresh. A cached list could otherwise keep
  // delivering them for up to the TTL after a removal made by another process or by workspace or
  // organisation removal, breaking the rule that board access requires a board_members row.
  const hasBoardLevelEvent = events.some(({ event, payload }) => {
    const shaped = payload as { cardId?: string; card?: { id?: string } };
    return !(shaped.cardId ?? shaped.card?.id) && !String(event).startsWith("card:");
  });
  let memberIds = await getRestrictedBoardMembers(boardId, hasBoardLevelEvent);
  if (memberIds.length === 0) return;
  // A visibility-changing event sends `card:visibility:revoked` to every listed member the card is
  // not assigned to. A cached list can still name someone another process just promoted to full
  // access or removed, and that revoke would drop a card they may now see, so re-read the list for
  // these events. Boards with no restricted members never reach this second read.
  if (!hasBoardLevelEvent && events.some(({ event }) => VISIBILITY_CHANGED_EVENTS.has(String(event)))) {
    memberIds = await getRestrictedBoardMembers(boardId, true);
    if (memberIds.length === 0) return;
  }

  const cardIds = new Set<string>();
  for (const { payload } of events) {
    const shaped = payload as { cardId?: string; card?: { id?: string } };
    const cardId = shaped.cardId ?? shaped.card?.id;
    if (cardId) cardIds.add(cardId);
  }

  const visibleByCard = new Map<string, Set<string>>();
  if (cardIds.size > 0) {
    const ids = [...cardIds];
    const visibleRows = await db.execute<{ cardId: string; userId: string }>(sql`
      select ca.card_id as "cardId", bm.user_id as "userId"
      from board_member bm
      inner join card_assignee ca on ca.user_id = bm.user_id
      where bm.board_id = ${boardId}
        and bm.assigned_items_only = true
        and ca.card_id = any(${sql.param(ids)}::uuid[])
      union
      select cc.card_id as "cardId", bm.user_id as "userId"
      from board_member bm
      inner join card_checklist_item ci on ci.assignee_id = bm.user_id
      inner join card_checklist cc on cc.id = ci.checklist_id
      where bm.board_id = ${boardId}
        and bm.assigned_items_only = true
        and cc.card_id = any(${sql.param(ids)}::uuid[])
    `);
    for (const row of visibleRows.rows) {
      let set = visibleByCard.get(row.cardId);
      if (!set) {
        set = new Set();
        visibleByCard.set(row.cardId, set);
      }
      set.add(row.userId);
    }
  }

  for (const { event, payload } of events) {
    const shaped = payload as { cardId?: string; card?: { id?: string } };
    const cardId = shaped.cardId ?? shaped.card?.id;
    const emitToRestrictedUser = (userId: string) => {
      (server.to(`user:${userId}`).emit as (name: keyof ServerToClientEvents, value: unknown) => void)(event, payload);
    };
    if (!cardId) {
      if (String(event).startsWith("card:")) continue;
      for (const userId of memberIds) emitToRestrictedUser(userId);
      continue;
    }
    const visibleIds = visibleByCard.get(cardId);
    const visibilityChanged = VISIBILITY_CHANGED_EVENTS.has(String(event));
    for (const userId of memberIds) {
      if (visibleIds?.has(userId)) {
        emitToRestrictedUser(userId);
        if (visibilityChanged) server.to(`user:${userId}`).emit("card:visibility:granted", { boardId, cardId });
      } else if (visibilityChanged) {
        server.to(`user:${userId}`).emit("card:visibility:revoked", { boardId, cardId });
      }
    }
  }
}

async function broadcastToRestrictedBoardMembers<E extends keyof ServerToClientEvents>(
  boardId: string,
  event: E,
  payload: Parameters<ServerToClientEvents[E]>[0],
): Promise<void> {
  return broadcastBatchToRestrictedBoardMembers(boardId, [{ event, payload }]);
}

export function broadcastToWorkspace<E extends keyof ServerToClientEvents>(
  workspaceId: string,
  event: E,
  payload: Parameters<ServerToClientEvents[E]>[0],
): boolean {
  if (shouldUseOutboxOnly()) return false;
  const io = maybeGetIo();
  if (!io) return false;
  const startedAt = performance.now();
  if (BOARD_VISIBLE_WORKSPACE_EVENTS.has(event)) {
    // One synchronous multi-room emit preserves rebalance-before-move ordering and lets Socket.IO
    // dedupe sockets that are authorized for both rooms. The metadata room is joined only after a
    // workspace- or board-access check in io.ts, including for assigned-items-only guests.
    const rooms = [`workspace:${workspaceId}`, boardVisibleWorkspaceRoom(workspaceId)];
    (io.to(rooms).emit as (name: E, value: Parameters<ServerToClientEvents[E]>[0]) => void)(event, payload);
  } else {
    (io.to(`workspace:${workspaceId}`).emit as (e: E, a: Parameters<ServerToClientEvents[E]>[0]) => void)(event, payload);
  }
  logRealtimeEmit({
    scope: "workspace",
    targetId: workspaceId,
    event,
    payload,
    durationMs: performance.now() - startedAt,
    roomSize: () => io.sockets.adapter.rooms.get(`workspace:${workspaceId}`)?.size,
  });
  return true;
}

export function broadcastPresenceToWorkspace(
  workspaceId: string,
  payload: Parameters<ServerToClientEvents["presence:changed"]>[0],
): boolean {
  if (shouldUseOutboxOnly()) return false;
  const io = maybeGetIo();
  if (!io) return false;
  const startedAt = performance.now();
  io.to(`workspace:${workspaceId}`).emit("presence:changed", payload);
  // Board-only guests are intentionally kept out of workspace rooms. They still
  // need avatar presence for users visible on their boards, so fan out the same
  // event to authorized board rooms without exposing workspace-scoped data.
  void broadcastPresenceToVisibleBoardRooms(workspaceId, payload).catch(() => undefined);
  logRealtimeEmit({
    scope: "workspace",
    targetId: workspaceId,
    event: "presence:changed",
    payload,
    durationMs: performance.now() - startedAt,
    roomSize: () => io.sockets.adapter.rooms.get(`workspace:${workspaceId}`)?.size,
  });
  return true;
}

async function broadcastPresenceToVisibleBoardRooms(
  workspaceId: string,
  payload: Parameters<ServerToClientEvents["presence:changed"]>[0],
): Promise<void> {
  const io = maybeGetIo();
  if (!io) return;
  // Board membership is the access model, so a user's presence is only broadcast to the rooms of
  // boards they explicitly belong to.
  const visibleBoards = await db
    .select({ boardId: boards.id })
    .from(boards)
    .innerJoin(
      boardMembers,
      and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, payload.userId)),
    )
    .where(eq(boards.workspaceId, workspaceId));
  const boardIds = Array.from(new Set(visibleBoards.map((row) => row.boardId)));
  if (boardIds.length === 0) return;
  io.to(boardIds.map((boardId) => `board:${boardId}`)).emit("presence:changed", payload);
}

export function broadcastToClient<E extends keyof ServerToClientEvents>(
  clientId: string,
  event: E,
  payload: Parameters<ServerToClientEvents[E]>[0],
): boolean {
  if (shouldUseOutboxOnly()) return false;
  const io = maybeGetIo();
  if (!io) return false;
  const startedAt = performance.now();
  (io.to(`client:${clientId}`).emit as (e: E, a: Parameters<ServerToClientEvents[E]>[0]) => void)(event, payload);
  logRealtimeEmit({
    scope: "client",
    targetId: clientId,
    event,
    payload,
    durationMs: performance.now() - startedAt,
    // `adapter.rooms` only counts sockets local to this process; logged lazily for observability.
    roomSize: () => io.sockets.adapter.rooms.get(`client:${clientId}`)?.size,
  });
  // io.to(...).emit fans out across every process via the Socket.IO Redis adapter, so an io-bearing
  // process delivers globally even when its own room is empty (the recipient's socket may live on
  // another app/worker instance). Report dispatched=true so emit.ts does NOT also persist a direct
  // outbox row: that row would be re-broadcast by the dispatcher and double-deliver. The io-less
  // public API gets durable fanout via the `!io` early return above instead.
  return true;
}

export function broadcastToUser<E extends keyof ServerToClientEvents>(
  userId: string,
  event: E,
  payload: Parameters<ServerToClientEvents[E]>[0],
): boolean {
  if (shouldUseOutboxOnly()) return false;
  const io = maybeGetIo();
  if (!io) return false;
  const startedAt = performance.now();
  (io.to(`user:${userId}`).emit as (e: E, a: Parameters<ServerToClientEvents[E]>[0]) => void)(event, payload);
  logRealtimeEmit({
    scope: "user",
    targetId: userId,
    event,
    payload,
    durationMs: performance.now() - startedAt,
    // `adapter.rooms` only counts sockets local to this process; logged lazily for observability.
    roomSize: () => io.sockets.adapter.rooms.get(`user:${userId}`)?.size,
  });
  // See broadcastToClient: the Redis adapter makes this emit global, so report dispatched=true and
  // let the `!io` early return be the only path that persists a direct outbox row. Returning
  // roomSize>0 here would make a worker- or cross-instance emit also write a row that the dispatcher
  // re-broadcasts, double-delivering to the recipient's socket.
  return true;
}
