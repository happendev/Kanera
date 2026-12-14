import { cardDetailRevisionForEvent, cardDetailRevisionsForEvents } from "../lib/card-detail-revision.js";
import { compactWireCard, SERVER_EVENTS, type ServerToClientEvents } from "@kanera/shared/events";
import { boardMembers, boards, clientMembers, users, workspaceMembers, workspaces } from "@kanera/shared/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db.js";
import { loadOwnPriorityQueueSnapshot } from "../lib/card-priority-queue.js";
import { enqueuePriorityQueueMcpEvents } from "../lib/mcp-events.js";
import { broadcastManyToBoard, broadcastToBoard, broadcastToClient, broadcastToUser, broadcastToWorkspace } from "./broadcast.js";
import { logRealtimePublishFailure } from "./metrics.js";
import { currentOutboxActor, publishDirectRealtimeEvent, publishUserRealtimeEvents, publishRealtimeEvent, publishRealtimeEvents } from "./outbox.js";
import { eqAnyUuid } from "../lib/sql-arrays.js";

type EventPayload<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>[0];
type BoardLifecycleEvent =
  | typeof SERVER_EVENTS.BOARD_CREATED
  | typeof SERVER_EVENTS.BOARD_UPDATED
  | typeof SERVER_EVENTS.BOARD_MOVED
  | typeof SERVER_EVENTS.BOARD_DELETED;
type BoardRebalancedPayload = EventPayload<typeof SERVER_EVENTS.BOARD_REBALANCED>;
type UserPayload<E extends keyof ServerToClientEvents> = {
  userId: string;
  payload: EventPayload<E>;
};

function compactBoardRealtimePayload<E extends keyof ServerToClientEvents>(
  event: E,
  payload: Parameters<ServerToClientEvents[E]>[0],
): Parameters<ServerToClientEvents[E]>[0] {
  if (event !== SERVER_EVENTS.CARD_CREATED && event !== SERVER_EVENTS.CARD_UPDATED) return payload;
  const cardPayload = payload as Parameters<ServerToClientEvents[typeof SERVER_EVENTS.CARD_CREATED]>[0];
  return { ...cardPayload, card: compactWireCard(cardPayload.card) } as Parameters<ServerToClientEvents[E]>[0];
}

// Mutation callers await board/workspace publication so the outbox write finishes before the
// response or a dependent event. Awaiting preserves fail-open behavior: publish failures are logged.
export async function emitToBoard<E extends keyof ServerToClientEvents>(
  boardId: string,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
) {
  const revisions = await cardDetailRevisionForEvent(boardId, event, args[0]).catch((err: unknown) => {
    // Revision metadata must not change the existing fail-open publication contract. Older or
    // unstamped events still reconcile conservatively through the client's pending-read journal.
    logRealtimePublishFailure(err, { scope: "board", scopeId: boardId, event });
    return {};
  });
  const payload = { ...compactBoardRealtimePayload(event, args[0]), ...revisions };
  const realtimeDispatched = broadcastToBoard(boardId, event, payload);
  return publishRealtimeEvent("board", boardId, event, payload, { realtimeDispatched })
    .catch((err) => {
      logRealtimePublishFailure(err, { scope: "board", scopeId: boardId, event });
      return null;
    });
}

export type BoardEvent = { [E in keyof ServerToClientEvents]: { event: E; payload: EventPayload<E> } }[keyof ServerToClientEvents];

// Bounds the SQL parameters and JSON held per statement.
const BOARD_EVENT_BATCH = 100;

/**
 * `emitToBoard` for a long run of one board's events, such as an import replaying a whole board.
 * Each event keeps the same contract (revision stamp, inline broadcast, its own durable outbox row,
 * fail-open) and the run keeps its order, but a hundred events cost three statements, not three
 * each: an import of thousands of cards otherwise spends minutes publishing before it can answer.
 */
export async function emitManyToBoard(boardId: string, events: BoardEvent[]): Promise<void> {
  for (let offset = 0; offset < events.length; offset += BOARD_EVENT_BATCH) {
    const batch = events.slice(offset, offset + BOARD_EVENT_BATCH);
    const revisions = await cardDetailRevisionsForEvents(boardId, batch).catch((err: unknown) => {
      logRealtimePublishFailure(err, { scope: "board", scopeId: boardId, event: batch[0]!.event });
      return [];
    });
    const stampedEvents = batch.map(({ event, payload }, index) => ({
      event,
      payload: { ...compactBoardRealtimePayload(event, payload), ...revisions[index] },
    }));
    const realtimeDispatched = broadcastManyToBoard(boardId, stampedEvents);
    const rows = stampedEvents.map(({ event, payload }) => ({
      eventType: event,
      payload,
      realtimeDispatched,
    }));
    await publishRealtimeEvents("board", boardId, rows)
      .catch((err: unknown) => { logRealtimePublishFailure(err, { scope: "board", scopeId: boardId, event: batch[0]!.event }); });
  }
}

export function emitToClient<E extends keyof ServerToClientEvents>(
  clientId: string,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
): void {
  void emitToClientDurable(clientId, event, ...args);
}

export async function emitToClientDurable<E extends keyof ServerToClientEvents>(
  clientId: string,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
): Promise<void> {
  const realtimeDispatched = broadcastToClient(clientId, event, args[0]);
  await publishDirectRealtimeEvent("client", clientId, event, args[0], { realtimeDispatched })
    .catch((err) => { logRealtimePublishFailure(err, { scope: "client", scopeId: clientId, event }); });
}

export function emitClientEntitlementsChanged(clientId: string): void {
  // Client-scoped invalidation only: sessions refresh /me for fresh entitlement UX without exposing
  // billing details or Stripe state over realtime.
  emitToClient(clientId, SERVER_EVENTS.CLIENT_ENTITLEMENTS_CHANGED, { clientId });
}

export function emitToUser<E extends keyof ServerToClientEvents>(
  userId: string,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
): void {
  void emitToUserDurable(userId, event, ...args);
}

export async function emitToUserDurable<E extends keyof ServerToClientEvents>(
  userId: string,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
): Promise<void> {
  const realtimeDispatched = broadcastToUser(userId, event, args[0]);
  await publishDirectRealtimeEvent("user", userId, event, args[0], { realtimeDispatched })
    .catch((err) => { logRealtimePublishFailure(err, { scope: "user", scopeId: userId, event }); });
}

/** Notification payloads are recipient-specific; never broadcast one user's row to an audience. */
export async function emitToUsersDurable<E extends keyof ServerToClientEvents>(
  event: E,
  recipients: UserPayload<E>[],
): Promise<void> {
  const pending = recipients.filter(({ userId, payload }) => !broadcastToUser(userId, event, payload));
  await publishUserRealtimeEvents(event, pending)
    .catch((err) => { logRealtimePublishFailure(err, { scope: "user", scopeId: pending[0]?.userId ?? "", event }); });
}

async function workspaceIdForBoard(boardId: string): Promise<string | null> {
  const [board] = await db.select({ workspaceId: boards.workspaceId }).from(boards).where(eq(boards.id, boardId)).limit(1);
  return board?.workspaceId ?? null;
}

export async function boardRealtimeAudience(boardId: string): Promise<string[]> {
  const rows = await db.execute<{ userId: string }>(sql`
    select distinct "userId" from (
      select bm.user_id as "userId"
      from board_member bm
      where bm.board_id = ${boardId}
      union
      select cm.user_id as "userId"
      from board b
      inner join workspace w on w.id = b.workspace_id
      inner join client_member cm on cm.client_id = w.client_id
      inner join "user" u on u.id = cm.user_id
      where b.id = ${boardId}
        and cm.client_role in ('owner', 'admin')
        and cm.removed_at is null
        and cm.suspended_at is null
        and u.deleted_at is null
    ) audience
  `);
  return rows.rows.map((row) => row.userId);
}

async function workspaceAdminsRealtimeAudience(workspaceIds: string[]): Promise<string[]> {
  if (workspaceIds.length === 0) return [];
  const memberAdmins = db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .innerJoin(clientMembers, and(
      eq(clientMembers.clientId, workspaces.clientId),
      eq(clientMembers.userId, workspaceMembers.userId),
    ))
    .where(and(
      eqAnyUuid(workspaceMembers.workspaceId, workspaceIds),
      eq(workspaceMembers.role, "admin"),
      isNull(clientMembers.removedAt),
      isNull(clientMembers.suspendedAt),
      isNull(users.deletedAt),
    ));
  const orgAdmins = db
    .select({ userId: clientMembers.userId })
    .from(clientMembers)
    .innerJoin(users, eq(users.id, clientMembers.userId))
    .innerJoin(workspaces, eq(workspaces.clientId, clientMembers.clientId))
    .where(and(
      eqAnyUuid(workspaces.id, workspaceIds),
      inArray(clientMembers.clientRole, ["owner", "admin"]),
      isNull(clientMembers.removedAt),
      isNull(clientMembers.suspendedAt),
      isNull(users.deletedAt),
    ));
  const [workspaceRows, orgRows] = await Promise.all([memberAdmins, orgAdmins]);
  return Array.from(new Set([...workspaceRows, ...orgRows].map((row) => row.userId)));
}

async function workspaceAdminRealtimeAudience(workspaceId: string): Promise<string[]> {
  return workspaceAdminsRealtimeAudience([workspaceId]);
}

async function emitDirectUserBatch<E extends keyof ServerToClientEvents>(
  event: E,
  userPayloads: UserPayload<E>[],
): Promise<void> {
  const pending = userPayloads.filter(({ userId, payload }) => !broadcastToUser(userId, event, payload));
  for (let offset = 0; offset < pending.length; offset += 100) {
    const chunk = pending.slice(offset, offset + 100);
    try {
      await publishUserRealtimeEvents(event, chunk);
    } catch (err) {
      const cause: unknown = err instanceof Error ? err.cause : undefined;
      if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "23503") {
        for (const { userId, payload } of chunk) {
          await publishDirectRealtimeEvent("user", userId, event, payload)
            .catch((error) => logRealtimePublishFailure(error, { scope: "user", scopeId: userId, event }));
        }
      } else {
        logRealtimePublishFailure(err, { scope: "user", scopeId: chunk[0]!.userId, event });
      }
    }
  }
}

async function globalWorkSeparatorRealtimeAudience(workspaceId: string, targetUserId: string): Promise<string[]> {
  return Array.from(new Set([targetUserId, ...(await workspaceAdminRealtimeAudience(workspaceId))]));
}

async function emitFilteredUserPayloads<E extends keyof ServerToClientEvents>(
  scope: "workspace" | "board",
  scopeId: string,
  event: E,
  outboxPayload: EventPayload<E>,
  userPayloads: UserPayload<E>[],
) {
  const uniquePayloads = new Map<string, EventPayload<E>>();
  for (const item of userPayloads) uniquePayloads.set(item.userId, item.payload);

  // Filtered fanout is a confidentiality boundary: users receive private user-room/direct events,
  // while the durable workspace/board outbox row is retained only for webhooks and audit replay.
  // Preserve one private payload per recipient, but reuse bounded inserts for io-less publishers.
  // Await the chunks sequentially so a large audience does not fan out database work on the pool.
  const pending = Array.from(uniquePayloads, ([userId, payload]) => ({ userId, payload }))
    .filter(({ userId, payload }) => !broadcastToUser(userId, event, payload));
  for (let offset = 0; offset < pending.length; offset += 100) {
    const chunk = pending.slice(offset, offset + 100);
    try {
      await publishUserRealtimeEvents(event, chunk);
    } catch (err) {
      const cause: unknown = err instanceof Error ? err.cause : undefined;
      if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "23503") {
        // A recipient can disappear after audience resolution. A FK rejection rolls back the
        // entire INSERT, so isolate that recipient without dropping other users' events. Do not
        // retry ambiguous connection failures: the batch might already have committed.
        for (const { userId, payload } of chunk) {
          await publishDirectRealtimeEvent("user", userId, event, payload)
            .catch((error) => logRealtimePublishFailure(error, { scope: "user", scopeId: userId, event }));
        }
      } else {
        logRealtimePublishFailure(err, { scope: "user", scopeId: chunk[0]!.userId, event });
      }
    }
  }
  await publishRealtimeEvent(scope, scopeId, event, outboxPayload, { realtimeDispatched: true })
    .catch((err) => {
      logRealtimePublishFailure(err, { scope, scopeId, event });
      return null;
    });
}

/**
 * Deliver confidential board-scoped metadata through user rooms while retaining the ordinary
 * board outbox row for webhook delivery. The caller owns audience resolution.
 */
export async function emitToFilteredBoardAudience<E extends keyof ServerToClientEvents>(
  boardId: string,
  event: E,
  payload: EventPayload<E>,
  audienceUserIds: string[],
) {
  await emitFilteredUserPayloads("board", boardId, event, payload, audienceUserIds.map((userId) => ({ userId, payload })));
}

export async function emitToBoardAudience<E extends BoardLifecycleEvent>(
  boardId: string,
  event: E,
  payload: EventPayload<E>,
  options: {
    workspaceId?: string;
    audienceUserIds?: string[];
    outboxScope?: "workspace" | "board";
  } = {},
) {
  const audienceUserIds = options.audienceUserIds ?? await boardRealtimeAudience(boardId);
  const scope = options.outboxScope ?? (event === SERVER_EVENTS.BOARD_DELETED ? "workspace" : "board");
  const workspaceId = options.workspaceId ?? (scope === "workspace" ? await workspaceIdForBoard(boardId) : null);
  const scopeId = scope === "board" ? boardId : workspaceId;
  if (!scopeId) return;
  await emitFilteredUserPayloads(scope, scopeId, event, payload, audienceUserIds.map((userId) => ({ userId, payload })));
}

export async function emitBoardRebalancedToVisibleUsers(
  workspaceId: string,
  payload: BoardRebalancedPayload,
) {
  const boardIds = payload.positions.map((position) => position.id);
  const [adminUserIds, memberRows] = await Promise.all([
    workspaceAdminRealtimeAudience(workspaceId),
    boardIds.length === 0
      ? Promise.resolve([])
      : db
        .select({ boardId: boardMembers.boardId, userId: boardMembers.userId })
        .from(boardMembers)
        .where(eqAnyUuid(boardMembers.boardId, boardIds)),
  ]);
  const adminSet = new Set(adminUserIds);
  const positionsByBoard = new Map(payload.positions.map((position) => [position.id, position]));
  const visibleBoardIdsByUser = new Map<string, Set<string>>();
  for (const row of memberRows) {
    if (adminSet.has(row.userId)) continue;
    const visible = visibleBoardIdsByUser.get(row.userId) ?? new Set<string>();
    visible.add(row.boardId);
    visibleBoardIdsByUser.set(row.userId, visible);
  }

  const userPayloads: UserPayload<typeof SERVER_EVENTS.BOARD_REBALANCED>[] = adminUserIds.map((userId) => ({ userId, payload }));
  for (const [userId, visibleBoardIds] of visibleBoardIdsByUser) {
    const positions = [...visibleBoardIds].flatMap((boardId) => {
      const position = positionsByBoard.get(boardId);
      return position ? [position] : [];
    });
    if (positions.length > 0) userPayloads.push({ userId, payload: { ...payload, positions } });
  }

  await emitFilteredUserPayloads("workspace", workspaceId, SERVER_EVENTS.BOARD_REBALANCED, payload, userPayloads);
}

export async function emitToWorkspaceAdmins<E extends keyof ServerToClientEvents>(
  workspaceId: string,
  event: E,
  payload: EventPayload<E>,
) {
  const audienceUserIds = await workspaceAdminRealtimeAudience(workspaceId);
  await emitFilteredUserPayloads("workspace", workspaceId, event, payload, audienceUserIds.map((userId) => ({ userId, payload })));
}

export async function emitToGlobalWorkSeparatorAudience<E extends keyof ServerToClientEvents>(
  workspaceId: string,
  targetUserId: string,
  event: E,
  payload: EventPayload<E>,
) {
  const audienceUserIds = await globalWorkSeparatorRealtimeAudience(workspaceId, targetUserId);
  // Global Work separators are personal app layout, not workspace data or a public webhook surface.
  // Durable direct-user events keep every eligible session convergent without publishing them into
  // the workspace outbox consumed by public integrations.
  await emitDirectUserBatch(event, audienceUserIds.map((userId) => ({ userId, payload })));
}

/**
 * Tell everyone who might be looking at one person's priority queue to refetch it.
 *
 * Carries `targetUserId` and nothing else. The queue is an access-filtered projection — a workspace
 * admin and the target legitimately see different slices of the *same* queue — and this audience is
 * deliberately over-broad (every admin of every workspace the target belongs to, whether or not
 * they are looking at this person). One content payload across that mixed audience would leak card
 * identity across a tenancy boundary, so each client refetches under its own credentials instead.
 *
 * The audience is derived from the *target's workspace memberships*, not from the workspaces of the
 * cards currently queued: the read gate (`reorderableWorkspaceIds`) admits any admin of a workspace
 * the target is a member of, whatever the queue holds — an admin watching an empty or wholly
 * foreign-workspace queue is still a reader whose ranks and `hiddenCount` just changed. Memberships
 * are also stable across a queue mutation, so no before/after union is needed here; callers fire
 * one ping after commit.
 *
 * Direct-user outbox, never the workspace outbox: publishing an `event_outbox` row would push a
 * named person's cross-workspace priority list to every workspace webhook subscriber, and the queue
 * spans workspaces so `publishRealtimeEvent("workspace", scopeId, …)` has no well-defined scopeId —
 * any choice delivers to the wrong subscribers.
 *
 * The target additionally receives their queue in full as `cardPriority:queueChanged`, which the
 * confidentiality argument above permits for exactly one recipient: they already see every entry.
 * That snapshot is an *acceleration*, never a replacement — the ping still goes to the target, so a
 * client that ignores the snapshot converges by refetching exactly as before. *
 * MCP `priorities.changed` subscribers hear about the same change from here, so agents and the web
 * app agree on when a queue changed. Their occurrence is content-free for the same reason as the ping.
 */
export async function emitCardPriorityInvalidated(targetUserId: string): Promise<void> {
  const membershipRows = await db
    .select({ workspaceId: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, targetUserId));
  const adminAudience = await workspaceAdminsRealtimeAudience(membershipRows.map((row) => row.workspaceId));
  const audienceUserIds = new Set([targetUserId, ...adminAudience]);
  // Read after the caller's commit, like the ping itself, so the snapshot describes the queue the
  // mutation produced. Read failures must not swallow the ping: convergence-by-refetch is the
  // fallback the whole design leans on.
  const snapshot = await loadOwnPriorityQueueSnapshot(targetUserId).catch((err) => {
    logRealtimePublishFailure(err, {
      scope: "user",
      scopeId: targetUserId,
      event: SERVER_EVENTS.CARD_PRIORITY_QUEUE_CHANGED,
    });
    return null;
  });
  await Promise.all([
    emitDirectUserBatch(
      SERVER_EVENTS.CARD_PRIORITY_INVALIDATED,
      [...audienceUserIds].map((userId) => ({
        userId,
        payload: {
          targetUserId,
          // Managers still receive only the content-free invalidation. The target can suppress its
          // redundant GET only when the corresponding full snapshot has actually arrived.
          ...(userId === targetUserId && snapshot ? { snapshotAt: snapshot.snapshotAt } : {}),
        },
      })),
    ),
    // A failed enqueue must not fail the caller's already-committed write, like any emit here.
    enqueuePriorityQueueMcpEvents(targetUserId, currentOutboxActor()).catch((err) => {
      logRealtimePublishFailure(err, { scope: "user", scopeId: targetUserId, event: SERVER_EVENTS.CARD_PRIORITY_INVALIDATED });
    }),
    ...(snapshot
      ? [emitToUserDurable(targetUserId, SERVER_EVENTS.CARD_PRIORITY_QUEUE_CHANGED, snapshot)]
      : []),
  ]);
}

/**
 * The target's own queue, to their other sessions only, after they acknowledged it.
 *
 * Not `emitCardPriorityInvalidated`: an acknowledgement changes nothing a manager can see and is no
 * queue change for MCP subscribers, so it must not ping either. The snapshot carries the cleared
 * `unseenChangeAt`, which is what stops the trigger flagging on the user's other devices.
 */
export async function emitOwnPriorityQueueSnapshot(targetUserId: string): Promise<void> {
  try {
    const snapshot = await loadOwnPriorityQueueSnapshot(targetUserId);
    await emitToUserDurable(targetUserId, SERVER_EVENTS.CARD_PRIORITY_QUEUE_CHANGED, snapshot);
  } catch (err) {
    logRealtimePublishFailure(err, { scope: "user", scopeId: targetUserId, event: SERVER_EVENTS.CARD_PRIORITY_QUEUE_CHANGED });
  }
}

export function emitToWorkspace<E extends keyof ServerToClientEvents>(
  workspaceId: string,
  event: E,
  ...args: Parameters<ServerToClientEvents[E]>
) {
  const realtimeDispatched = broadcastToWorkspace(workspaceId, event, args[0]);
  return publishRealtimeEvent("workspace", workspaceId, event, args[0], { realtimeDispatched })
    .catch((err) => {
      logRealtimePublishFailure(err, { scope: "workspace", scopeId: workspaceId, event });
      return null;
    });
}

