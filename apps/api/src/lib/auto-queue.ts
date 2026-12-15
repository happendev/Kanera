import {
  ACTIVITY_ACTION,
  ACTIVITY_ENTITY_TYPE,
  cardAssignees,
  cardPriorities,
  cards,
  MAX_CARD_PRIORITIES_PER_USER,
  users,
  workspaces,
} from "@kanera/shared/schema";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { db, type Tx } from "../db.js";
import { emitCardPriorityInvalidated } from "../realtime/emit.js";
import { recordActivity } from "./activity.js";
import { lockQueueForWrite } from "./card-priority-queue.js";
import { autoQueueInsertIndex, autoQueuePromoteIndex, type PlacementEntry } from "./auto-queue-placement.js";
import { addDays, localDateInTimezone } from "./due-date.js";
import { between } from "./position.js";
import { rebalanceCardPriorities } from "./rebalance.js";
import { startSweepScheduler } from "./sweep-scheduler.js";

/**
 * Auto-queue: due dates feed people's "Up next" queues, so managers stop re-sequencing by hand
 * what a due date already says.
 *
 * Two behaviours, both switched by the *card's* workspace (`workspace.auto_queue_enabled`):
 * - A dated card that is not in an assignee's queue is inserted where its due date puts it.
 * - On the day a queued card is due (or once it is overdue), it moves up.
 *
 * Neither ever moves a card above a *protected* entry: one that is in progress or already due. Those
 * are the work the person is doing or owes today, so a newly due card joins them rather than
 * displacing them. Undated entries carry the manager's hand-made order, so a dated card only ever
 * passes an undated one when it is itself due.
 *
 * "Due" is judged in the queue owner's own time zone (`users.timezone`): it is their day the queue
 * describes, and a card due "today" in another office's zone may already be tomorrow for them.
 *
 * These writes are system-attributed and never stamp the "someone changed your queue" receipt: the
 * change comes from a rule the workspace switched on, not a person re-sequencing someone's work.
 */

type QueueRow = PlacementEntry & {
  id: string;
  cardId: string;
  position: string;
  autoPromotedDueDate: string | null;
  live: boolean;
};

type Candidate = {
  cardId: string;
  workspaceId: string;
  dueDate: string;
  createdById: string;
};

/** The owner's whole queue in canonical order, with what the placement rule needs per entry. */
async function loadQueue(tx: Tx, userId: string, today: string): Promise<QueueRow[]> {
  const rows = await tx
    .select({
      id: cardPriorities.id,
      cardId: cardPriorities.cardId,
      position: cardPriorities.position,
      autoPromotedDueDate: cardPriorities.autoPromotedDueDate,
      dueDate: cards.dueDateLocalDate,
      inProgressSince: cards.inProgressSince,
      completedAt: cards.completedAt,
      archivedAt: cards.archivedAt,
      assigned: sql<boolean>`${cardAssignees.userId} is not null`,
    })
    .from(cardPriorities)
    .innerJoin(cards, eq(cards.id, cardPriorities.cardId))
    .leftJoin(cardAssignees, and(eq(cardAssignees.cardId, cardPriorities.cardId), eq(cardAssignees.userId, userId)))
    .where(eq(cardPriorities.targetUserId, userId))
    .orderBy(asc(cardPriorities.position), asc(cardPriorities.cardId));
  return rows.map((row) => {
    // Dormant rows (done, archived, unassigned) are not in the queue anyone sees, so they neither
    // protect a slot nor anchor a date; they keep their position for the undo they exist for.
    const live = row.assigned && !row.completedAt && !row.archivedAt;
    const dueDate = live ? row.dueDate : null;
    return {
      id: row.id,
      cardId: row.cardId,
      position: row.position,
      autoPromotedDueDate: row.autoPromotedDueDate,
      live,
      dueDate,
      protected: live && (row.inProgressSince !== null || (dueDate !== null && dueDate <= today)),
    };
  });
}

/**
 * The cards auto-queue may act on for this owner: open, dated, still assigned to them, and in a
 * workspace that has auto-queue on. Read inside the queue lock, so a concurrent un-assign or
 * completion is never queued from a stale read.
 */
async function loadCandidates(tx: Tx, userId: string, cardIds: readonly string[]): Promise<Candidate[]> {
  if (cardIds.length === 0) return [];
  const rows = await tx
    .select({
      cardId: cards.id,
      workspaceId: cards.workspaceId,
      dueDate: cards.dueDateLocalDate,
      createdById: cards.createdById,
    })
    .from(cards)
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .innerJoin(cardAssignees, and(eq(cardAssignees.cardId, cards.id), eq(cardAssignees.userId, userId)))
    .where(and(
      inArray(cards.id, [...cardIds]),
      eq(workspaces.autoQueueEnabled, true),
      isNotNull(cards.dueDateLocalDate),
      isNull(cards.completedAt),
      isNull(cards.archivedAt),
    ))
    // Earliest due first, so several cards placed in one pass land in date order among themselves.
    .orderBy(asc(cards.dueDateLocalDate), asc(cards.id));
  return rows.map((row) => ({ ...row, dueDate: row.dueDate! }));
}

/** Position for a slot just before `entries[index]`; `null` when the gap is exhausted. */
function positionAt(entries: readonly QueueRow[], index: number): string | null {
  const result = between(entries[index - 1]?.position ?? null, entries[index]?.position ?? null);
  return result.needsRebalance ? null : result.position;
}

async function recordAutoQueueActivity(
  tx: Tx,
  input: {
    workspaceId: string;
    priorityId: string;
    cardId: string;
    targetUserId: string;
    action: typeof ACTIVITY_ACTION.CREATED | typeof ACTIVITY_ACTION.MOVED;
    payload: Record<string, unknown>;
  },
) {
  // Same audit shape as a person's queue write (see recordPriorityActivity in
  // card-priorities/priority-queue-writes.ts): `boardId: null` and `priorityCardId` keep it out of
  // board feeds and staleness reports. System-attributed because no person made this change.
  await recordActivity(tx, {
    boardId: null,
    workspaceId: input.workspaceId,
    actorId: null,
    actorKind: "system",
    entityType: ACTIVITY_ENTITY_TYPE.CARD_PRIORITY,
    entityId: input.priorityId,
    action: input.action,
    payload: {
      ...input.payload,
      priorityCardId: input.cardId,
      targetUserId: input.targetUserId,
      scope: "globalWork",
      autoQueue: true,
    },
  });
}

/**
 * Apply auto-queue for one owner and the given cards, inside the queue's write lock. Returns whether
 * the queue changed, so the caller only pings audiences for a real change.
 */
async function applyAutoQueueForUser(
  userId: string,
  timezone: string,
  cardIds: readonly string[],
  opts: { now: Date; actorId: string | null },
): Promise<boolean> {
  const today = localDateInTimezone(opts.now, timezone);
  return db.transaction(async (tx) => {
    await lockQueueForWrite(userId, tx);
    const candidates = await loadCandidates(tx, userId, cardIds);
    if (candidates.length === 0) return false;
    let queue = await loadQueue(tx, userId, today);
    let changed = false;

    for (const candidate of candidates) {
      const due = candidate.dueDate <= today;
      let index = queue.findIndex((entry) => entry.cardId === candidate.cardId);

      if (index === -1) {
        // The cap counts live entries, like a person's add; a full queue simply is not auto-filled.
        if (queue.filter((entry) => entry.live).length >= MAX_CARD_PRIORITIES_PER_USER) continue;
        const target = autoQueueInsertIndex(queue, { dueDate: candidate.dueDate, due });
        let position = positionAt(queue, target);
        if (position === null) {
          await rebalanceCardPriorities(userId, tx);
          queue = await loadQueue(tx, userId, today);
          position = positionAt(queue, target)!;
        }
        const [created] = await tx
          .insert(cardPriorities)
          .values({
            targetUserId: userId,
            cardId: candidate.cardId,
            position,
            // Placed as due already counts as this due date's promotion; nothing to move up later.
            autoPromotedDueDate: due ? candidate.dueDate : null,
            // A row needs a creator. The person whose write dated or assigned the card is the honest
            // one; an automation with no triggering person falls back to the card's creator.
            createdById: opts.actorId ?? candidate.createdById,
          })
          .onConflictDoNothing()
          .returning({ id: cardPriorities.id });
        if (!created) continue;
        await recordAutoQueueActivity(tx, {
          workspaceId: candidate.workspaceId,
          priorityId: created.id,
          cardId: candidate.cardId,
          targetUserId: userId,
          action: ACTIVITY_ACTION.CREATED,
          payload: { position },
        });
        queue.splice(target, 0, {
          id: created.id,
          cardId: candidate.cardId,
          position,
          autoPromotedDueDate: due ? candidate.dueDate : null,
          live: true,
          dueDate: candidate.dueDate,
          protected: due,
        });
        changed = true;
        continue;
      }

      // Already queued: only the due-day promotion applies. Re-dating a queued card leaves the
      // person's chosen place alone until the new date arrives.
      const entry = queue[index]!;
      if (!due || entry.autoPromotedDueDate === candidate.dueDate) continue;
      const target = autoQueuePromoteIndex(queue, index);
      if (target >= index) {
        // Nothing above it to pass; record the promotion so a later drag down is respected.
        await tx.update(cardPriorities).set({ autoPromotedDueDate: candidate.dueDate }).where(eq(cardPriorities.id, entry.id));
        entry.autoPromotedDueDate = candidate.dueDate;
        entry.protected = true;
        continue;
      }
      let position = positionAt(queue, target);
      if (position === null) {
        await rebalanceCardPriorities(userId, tx);
        queue = await loadQueue(tx, userId, today);
        index = queue.findIndex((row) => row.cardId === candidate.cardId);
        position = positionAt(queue, target)!;
      }
      const moving = queue[index]!;
      await tx
        .update(cardPriorities)
        .set({ position, autoPromotedDueDate: candidate.dueDate, updatedAt: new Date() })
        .where(eq(cardPriorities.id, moving.id));
      await recordAutoQueueActivity(tx, {
        workspaceId: candidate.workspaceId,
        priorityId: moving.id,
        cardId: candidate.cardId,
        targetUserId: userId,
        action: ACTIVITY_ACTION.MOVED,
        payload: { prevPosition: moving.position, position },
      });
      queue.splice(index, 1);
      queue.splice(target, 0, { ...moving, position, autoPromotedDueDate: candidate.dueDate, protected: true });
      changed = true;
    }
    return changed;
  });
}

/**
 * Run auto-queue after a committed write that dated cards or assigned people to them.
 *
 * `userIds` narrows it to newly added assignees: adding a second person must not re-queue the card
 * for an existing assignee who deliberately took it out of their queue. Fail-open like the other
 * post-commit fanout: the card write already succeeded, and the daily sweep still promotes due work.
 */
export async function autoQueueCards(opts: {
  cardIds: readonly string[];
  userIds?: readonly string[];
  actorId: string | null;
  now?: Date;
}): Promise<void> {
  const cardIds = [...new Set(opts.cardIds.filter(Boolean))];
  if (cardIds.length === 0 || opts.userIds?.length === 0) return;
  try {
    const owners = await db
      .selectDistinct({ userId: cardAssignees.userId, timezone: users.timezone })
      .from(cardAssignees)
      .innerJoin(cards, eq(cards.id, cardAssignees.cardId))
      .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
      .innerJoin(users, eq(users.id, cardAssignees.userId))
      .where(and(
        inArray(cardAssignees.cardId, cardIds),
        eq(workspaces.autoQueueEnabled, true),
        isNotNull(cards.dueDateLocalDate),
        opts.userIds ? inArray(cardAssignees.userId, [...opts.userIds]) : undefined,
      ));
    const now = opts.now ?? new Date();
    for (const owner of owners) {
      if (await applyAutoQueueForUser(owner.userId, owner.timezone, cardIds, { now, actorId: opts.actorId })) {
        await emitCardPriorityInvalidated(owner.userId);
      }
    }
  } catch (err) {
    console.warn("auto-queue failed", { cardIds, err });
  }
}

/**
 * Move up queued cards whose due day has arrived in their owner's time zone.
 *
 * The SQL pre-filter is deliberately loose (due no later than tomorrow in UTC, which covers every
 * zone up to UTC+14) and the exact "today" is decided per owner in JavaScript, where an unknown zone
 * falls back to UTC instead of failing the whole sweep the way `at time zone` would.
 */
export async function runAutoQueueDueSweep(now = new Date()): Promise<number> {
  const horizon = addDays(now.toISOString().slice(0, 10), 1);
  const rows = await db
    .select({ userId: cardPriorities.targetUserId, timezone: users.timezone, cardId: cardPriorities.cardId, dueDate: cards.dueDateLocalDate })
    .from(cardPriorities)
    .innerJoin(cards, eq(cards.id, cardPriorities.cardId))
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .innerJoin(users, eq(users.id, cardPriorities.targetUserId))
    .where(and(
      eq(workspaces.autoQueueEnabled, true),
      isNull(cards.completedAt),
      isNull(cards.archivedAt),
      sql`${cards.dueDateLocalDate} <= ${horizon}::date`,
      sql`${cardPriorities.autoPromotedDueDate} is distinct from ${cards.dueDateLocalDate}`,
    ));

  const byUser = new Map<string, { timezone: string; cardIds: string[] }>();
  for (const row of rows) {
    if (row.dueDate! > localDateInTimezone(now, row.timezone)) continue;
    const owner = byUser.get(row.userId) ?? { timezone: row.timezone, cardIds: [] };
    owner.cardIds.push(row.cardId);
    byUser.set(row.userId, owner);
  }

  let changedQueues = 0;
  for (const [userId, owner] of byUser) {
    try {
      if (await applyAutoQueueForUser(userId, owner.timezone, owner.cardIds, { now, actorId: null })) {
        changedQueues += 1;
        await emitCardPriorityInvalidated(userId);
      }
    } catch (err) {
      // One owner's failure must not hold up everyone else's morning queue.
      console.warn("auto-queue due sweep failed for one queue", { userId, err });
    }
  }
  return changedQueues;
}

// Every 15 minutes, so a queue moves up within a quarter hour of its owner's midnight. The sweep
// is an indexed scan of a small table that writes only what is newly due.
const DUE_SWEEP_INTERVAL_MS = 15 * 60 * 1000;

export function startAutoQueueDueSweepScheduler(log: FastifyBaseLogger): () => Promise<void> {
  return startSweepScheduler({
    name: "auto-queue-due-sweep",
    task: () => runAutoQueueDueSweep(),
    nextDelayMs: DUE_SWEEP_INTERVAL_MS,
    log,
  }).stop;
}
