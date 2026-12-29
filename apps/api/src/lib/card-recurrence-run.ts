import { SERVER_EVENTS } from "@kanera/shared/events";
import { nextRecurrenceDate, recurrenceDateAfterCompletion, recurrenceIsOver } from "@kanera/shared/recurrence";
import { ACTIVITY_ACTION, boardMembers, boards, cardAssignees, cardCustomFieldValues, cardLabelAssignments, cardRecurrenceRuns, cardRecurrences, cards, lists, users, workspaceMembers, workspaces, type ActivityEvent, type CardRecurrenceRunReason, type CardRecurrenceSeries } from "@kanera/shared/schema";
import { and, asc, eq, gt, isNull, lte, ne } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { AuthClaims } from "../auth/plugin.js";
import { db, type Tx, type TxOnly } from "../db.js";
import { env } from "../env.js";
import { duplicateCardInto, emitDuplicatedCardIntoBoard } from "../modules/cards/duplicate-card.js";
import { emitToBoard } from "../realtime/emit.js";
import { emitActivityFeedItem, recordActivity } from "./activity.js";
import { enqueueCardAssignedEmails } from "./assignee-email-notifications.js";
import { autoQueueCards } from "./auto-queue.js";
import { emitAutomationEffects, runCreatedCardAutomations, type AutomationEffects } from "./automations.js";
import { emitLaneRebalanced, positionForLaneInsert, rebalanceBoardLane } from "./board-lane.js";
import { emitRecurrenceCard, laterDate, occurrenceDates, occurrenceRunAt, publishedRecurrence, publishOnCard, recordSeriesStopped, refreshScheduledRunTimes, seriesStateAfter, writeSeries } from "./card-recurrence.js";
import { lockWorkspaceRelations } from "./card-relations.js";
import { localDateInTimezone } from "./due-date.js";
import type { Mailer } from "./mailer.js";
import { startSweepScheduler } from "./sweep-scheduler.js";
import { toWireCard } from "./wire-card.js";

type Card = typeof cards.$inferSelect;
type DueSeries = { series: CardRecurrenceSeries; card: Card; clientId: string };

const POLL_MS = 5_000;
const REFRESH_MS = 60_000;
const BATCH_SIZE = 50;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 15 * 60_000;
/** After a long outage the history says dates were missed; it does not need hundreds of rows to say it. */
const MAX_MISSED_RUNS = 50;

/** The card or its series changed since it was read. Nothing was written; the next sweep looks again. */
class SeriesChanged extends Error {}

/**
 * Creates the next card of every series that is due. The new card is an ordinary copy made by the
 * duplicate engine, and the series moves to it in the same transaction: the run row's primary key and
 * the move together are the latch, so neither a crash, a retry nor a second worker can create a date's
 * card twice.
 */
export async function runDueCardRecurrences({ mailer, log, now = new Date() }: { mailer: Mailer; log?: FastifyBaseLogger; now?: Date }): Promise<number> {
  const due: DueSeries[] = await db
    .select({ series: cardRecurrences, card: cards, clientId: workspaces.clientId })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    // An archived board pauses its series: restoring it makes one catch-up card, like downtime does.
    // Archived cards are not filtered out: their series is stopped, unless one more card is owed.
    .where(and(lte(cardRecurrences.nextRunAt, now), isNull(cardRecurrences.stoppedReason), isNull(boards.archivedAt), isNull(workspaces.archivedAt)))
    .orderBy(asc(cardRecurrences.nextRunAt), asc(cardRecurrences.id))
    .limit(BATCH_SIZE);
  for (const row of due) {
    try {
      await runSeries(row, { mailer, now });
    } catch (err) {
      if (err instanceof SeriesChanged) continue;
      log?.warn({ err, recurrenceId: row.series.id, cardId: row.card.id }, "repeating card run failed");
      await recordFailedAttempt(row, now).catch((failure: unknown) => log?.error({ err: failure, recurrenceId: row.series.id }, "failed to record repeating card failure"));
    }
  }
  return due.length;
}

async function runSeries(row: DueSeries, { mailer, now }: { mailer: Mailer; now: Date }): Promise<void> {
  const { series, card, clientId } = row;
  const { rule } = series;
  const occurrence = await dueOccurrence(series, card, now);
  if (occurrence.kind === "wait") {
    await db.update(cardRecurrences).set({ nextRunAt: occurrence.nextRunAt }).where(and(eq(cardRecurrences.id, series.id), eq(cardRecurrences.currentCardId, card.id), eq(cardRecurrences.nextRunAt, series.nextRunAt!)));
    return;
  }
  if (occurrence.kind === "over") {
    const ended = await db.transaction(async (tx) => {
      await claimSeries(tx, row);
      const updated = await writeSeries(tx, { ...series, nextDate: null, nextRunAt: null, stoppedReason: "ended", attempts: 0 }, now);
      return { card: updated, activity: await recordSeriesStopped(tx, updated, "ended") };
    });
    await emitRecurrenceCard(ended.card, ended.activity, clientId);
    return;
  }

  const { date, missed } = occurrence;
  const settle = (reason: CardRecurrenceRunReason) => passOver(row, { date, missed, status: reason === "previousOpen" ? "skipped" : "failed", reason, now });
  if (rule.mode === "schedule" && rule.skipIfOpen && !card.completedAt) return settle("previousOpen");
  const listId = await targetListFor(rule.listId, card.workspaceId);
  if (!listId) return settle("noList");
  const ownerId = await ownerFor(series.createdById, card);
  if (!ownerId) return settle("noOwner");

  // Like a board mirror's, this actor only attributes and authorises rows inside the board's own
  // organisation: the series belongs to the card, so whoever set it up may since have left.
  const actor: AuthClaims = { sub: ownerId, cid: clientId, role: "admin", authKind: "apiKey", apiKeyName: "Kanera" };
  const { shift, ...shifted } = occurrenceDates(card, series.lastDate, date);
  // The date is all that says when a card repeated on completion comes round, so one without dates gets it.
  const dates = rule.mode === "completion" && !shifted.dueDateLocalDate && !shifted.startDateLocalDate
    ? { dueDateLocalDate: date, startDateLocalDate: null, dueDateSlot: "anyTime" as const, dueDateTimezone: rule.timezone }
    : shifted;
  const { position, needsRebalance } = await positionForLaneInsert({ boardId: card.boardId, listId, afterItem: null });
  let moved: { previous: Card; series: CardRecurrenceSeries; effects: AutomationEffects } | undefined;
  const activities: { card: Card; activity: ActivityEvent }[] = [];
  const created = await duplicateCardInto({
    source: { ...card, ...dates },
    srcCtx: { workspaceId: card.workspaceId, clientId },
    dstCtx: { boardId: card.boardId, workspaceId: card.workspaceId, clientId, role: "editor", source: "workspace", canAccessWorkspace: true, isWorkspaceAdmin: true, assignedItemsOnly: false },
    targetBoardId: card.boardId,
    targetListId: listId,
    position,
    actor,
    includeActivityHistory: false,
    includeComments: false,
    // Pictures in the description are part of it; files attached to the card are not carried over.
    attachments: "embedded",
    autoWatch: false,
    resetChecklistItemCompletion: true,
    resolveChecklistAssigneesIndependently: true,
    resolveCustomFieldUsersFromWorkspace: true,
    shiftChecklistDueDate: shift,
    activityActorKind: "system",
    // Nobody created this card, so nobody is left out of its notifications.
    createdActivityActorId: null,
    createdActivityPayload: { repeatedFromId: card.id, repeatedFromKey: card.key },
    beforeWrite: (tx) => claimSeries(tx, row),
    withinTx: async (tx, { newCard }) => {
      const createdCount = series.occurrencesCreated + 1;
      const next: CardRecurrenceSeries = { ...series, ...seriesStateAfter({ rule, card: newCard, lastDate: laterDate(series.lastDate, date), created: createdCount, now }), currentCardId: newCard.id, occurrencesCreated: createdCount };
      await recordMissed(tx, series.id, card.id, missed);
      await recordRun(tx, { recurrenceId: series.id, occurrenceDate: date, status: "created", reason: null, sourceCardId: card.id, cardId: newCard.id });
      const previous = await publishOnCard(tx, card.id, null, now);
      await writeSeries(tx, next, now);
      activities.push({
        card,
        activity: await recordActivity(tx, {
          boardId: card.boardId, workspaceId: card.workspaceId, actorId: null, actorKind: "system", entityType: "card", entityId: card.id,
          action: ACTIVITY_ACTION.RECURRENCE_CONTINUED, payload: { cardId: newCard.id, cardKey: newCard.key, date },
        }),
      });
      if (next.stoppedReason) activities.push({ card: newCard, activity: await recordSeriesStopped(tx, newCard, next.stoppedReason) });
      const assignees = await tx.select({ userId: cardAssignees.userId }).from(cardAssignees).where(eq(cardAssignees.cardId, newCard.id));
      const labels = await tx.select({ labelId: cardLabelAssignments.labelId }).from(cardLabelAssignments).where(eq(cardLabelAssignments.cardId, newCard.id));
      const effects = await runCreatedCardAutomations(tx, {
        cardId: newCard.id, listId, boardId: newCard.boardId, workspaceId: newCard.workspaceId, clientId, triggerActorId: null,
        fieldValues: await tx.select().from(cardCustomFieldValues).where(eq(cardCustomFieldValues.cardId, newCard.id)),
        assigneeIds: assignees.map((row) => row.userId),
        labelIds: labels.map((row) => row.labelId),
      });
      // A rule that completes new cards ("entering Done completes") would have queued yet another card
      // here, and that one the next, forever. The series waits for a person to reopen and complete it.
      if (rule.mode === "completion") await tx.update(cardRecurrences).set({ nextRunAt: null }).where(eq(cardRecurrences.id, series.id));
      moved = { previous, series: next, effects };
    },
  });
  if (!moved) throw new Error("repeating card committed without its series");

  const rebalanced = needsRebalance ? await rebalanceBoardLane(listId, card.boardId) : null;
  if (rebalanced) await emitLaneRebalanced(card.boardId, listId, rebalanced);
  await emitDuplicatedCardIntoBoard({
    actor,
    boardId: card.boardId,
    media: clientId,
    // The copy was read before the series moved to it.
    card: { ...created.newCard, recurrence: publishedRecurrence(moved.series) },
    activity: created.activity,
    labelIds: created.labelIds,
    assigneeIds: created.assigneeIds,
    customFieldValues: created.customFieldValues,
    attachmentRows: created.attachmentRows,
  });
  await emitToBoard(card.boardId, SERVER_EVENTS.CARD_UPDATED, { boardId: card.boardId, card: toWireCard(moved.previous, clientId) });
  // Repeating is routine: only being given the new card notifies anyone, through its created activity.
  for (const { card: on, activity } of activities) await emitActivityFeedItem(on.boardId, on.id, activity, { notify: false });
  if (created.assigneeIds.length > 0) {
    await enqueueCardAssignedEmails({ tx: db, mailer, webOrigin: env.WEB_ORIGIN, cardId: created.newCard.id, actorId: null, recipientUserIds: created.assigneeIds });
  }
  await emitAutomationEffects(moved.effects);
  if (created.assigneeIds.length > 0 && created.newCard.dueDateLocalDate) {
    await autoQueueCards({ cardIds: [created.newCard.id], userIds: created.assigneeIds, actorId: null });
  }
}

type DueOccurrence = { kind: "wait"; nextRunAt: Date | null } | { kind: "over" } | { kind: "due"; date: string; missed: string[] };

/** Which date a due series owes, judged from the card as it is now rather than when it was queued. */
async function dueOccurrence(series: CardRecurrenceSeries, card: Card, now: Date): Promise<DueOccurrence> {
  const { rule } = series;
  if (rule.mode === "completion") {
    if (!card.completedAt) return { kind: "wait", nextRunAt: null };
    const completedOn = localDateInTimezone(card.completedAt, rule.timezone);
    const taken = await db
      .select({ date: cardRecurrenceRuns.occurrenceDate })
      .from(cardRecurrenceRuns)
      .where(and(eq(cardRecurrenceRuns.recurrenceId, series.id), eq(cardRecurrenceRuns.status, "created"), gt(cardRecurrenceRuns.occurrenceDate, completedOn)));
    const date = recurrenceDateAfterCompletion(rule, completedOn, new Set(taken.map((run) => run.date)));
    return recurrenceIsOver(rule.ends, series.occurrencesCreated, date) ? { kind: "over" } : { kind: "due", date, missed: [] };
  }
  let date = series.nextDate!;
  // The start date may have moved since; a failed try has already passed this check.
  const runAt = occurrenceRunAt(rule, card, series.lastDate, date);
  if (series.attempts === 0 && runAt > now) return { kind: "wait", nextRunAt: runAt };
  // After downtime only the latest date gets a card; a pile of overdue copies helps nobody.
  const missed: string[] = [];
  for (;;) {
    const next = nextRecurrenceDate(rule, date);
    if (recurrenceIsOver(rule.ends, series.occurrencesCreated, next) || occurrenceRunAt(rule, card, series.lastDate, next) > now) return { kind: "due", date, missed };
    missed.push(date);
    date = next;
  }
}

/**
 * Takes the locks every writer of cards and series shares (graph, card, series) and checks that what
 * was decided still holds: the card may have been reopened, edited, moved or archived meanwhile.
 */
async function claimSeries(tx: TxOnly, { series, card }: DueSeries): Promise<void> {
  await lockWorkspaceRelations(tx, card.workspaceId);
  const [currentCard] = await tx.select({ updatedAt: cards.updatedAt }).from(cards).where(eq(cards.id, card.id)).for("update");
  const [current] = await tx.select().from(cardRecurrences).where(eq(cardRecurrences.id, series.id)).for("update");
  if (!currentCard || !current
    || currentCard.updatedAt.getTime() !== card.updatedAt.getTime()
    || current.currentCardId !== series.currentCardId
    || current.stoppedReason
    || current.nextRunAt?.getTime() !== series.nextRunAt?.getTime()
    || current.updatedAt.getTime() !== series.updatedAt.getTime()) throw new SeriesChanged();
}

/** Records a date that gets no card and moves the series on to the next one. */
async function passOver(row: DueSeries, { date, missed, status, reason, now }: { date: string; missed: string[]; status: "skipped" | "failed"; reason: CardRecurrenceRunReason; now: Date }): Promise<void> {
  const { series, card } = row;
  const result = await db.transaction(async (tx) => {
    await claimSeries(tx, row);
    await recordMissed(tx, series.id, card.id, missed);
    await recordRun(tx, { recurrenceId: series.id, occurrenceDate: date, status, reason, sourceCardId: card.id, cardId: null });
    // In completion mode the card would have to be completed again, so there is no next date to go to.
    if (series.rule.mode === "completion") {
      await tx.update(cardRecurrences).set({ nextRunAt: null, attempts: 0 }).where(eq(cardRecurrences.id, series.id));
      return null;
    }
    const next = { ...series, ...seriesStateAfter({ rule: series.rule, card, lastDate: date, created: series.occurrencesCreated, now }) };
    const updated = await writeSeries(tx, next, now);
    return { card: updated, activity: next.stoppedReason ? await recordSeriesStopped(tx, updated, next.stoppedReason) : null };
  });
  if (result) await emitRecurrenceCard(result.card, result.activity, row.clientId);
}

async function recordFailedAttempt(row: DueSeries, now: Date): Promise<void> {
  const { series, card } = row;
  if (series.attempts + 1 < MAX_ATTEMPTS) {
    await db
      .update(cardRecurrences)
      .set({ attempts: series.attempts + 1, nextRunAt: new Date(now.getTime() + RETRY_DELAY_MS) })
      .where(and(eq(cardRecurrences.id, series.id), eq(cardRecurrences.nextRunAt, series.nextRunAt!)));
    return;
  }
  const occurrence = await dueOccurrence(series, card, now);
  if (occurrence.kind === "due") await passOver(row, { date: occurrence.date, missed: occurrence.missed, status: "failed", reason: "error", now });
}

async function recordMissed(tx: Tx, recurrenceId: string, sourceCardId: string, missed: string[]): Promise<void> {
  if (missed.length === 0) return;
  await tx
    .insert(cardRecurrenceRuns)
    .values(missed.slice(-MAX_MISSED_RUNS).map((occurrenceDate) => ({ recurrenceId, occurrenceDate, sourceCardId, status: "skipped" as const, reason: "missed" as const })))
    .onConflictDoNothing();
}

/** A date that failed or was skipped may be settled again; one that has its card may not. */
async function recordRun(tx: Tx, run: typeof cardRecurrenceRuns.$inferInsert): Promise<void> {
  const [written] = await tx
    .insert(cardRecurrenceRuns)
    .values(run)
    .onConflictDoUpdate({
      target: [cardRecurrenceRuns.recurrenceId, cardRecurrenceRuns.occurrenceDate],
      set: { status: run.status, reason: run.reason, sourceCardId: run.sourceCardId, cardId: run.cardId, createdAt: new Date() },
      setWhere: ne(cardRecurrenceRuns.status, "created"),
    })
    .returning({ date: cardRecurrenceRuns.occurrenceDate });
  if (!written) throw new SeriesChanged();
}

/** The rule's list, or the workspace's first one if that was archived or the card has changed workspace. */
async function targetListFor(listId: string, workspaceId: string): Promise<string | null> {
  const active = await db.select({ id: lists.id }).from(lists).where(and(eq(lists.workspaceId, workspaceId), isNull(lists.archivedAt))).orderBy(asc(lists.position));
  return (active.find((list) => list.id === listId) ?? active[0])?.id ?? null;
}

/** New cards belong to whoever set the rule while they are still on the board, else the workspace's oldest admin. */
async function ownerFor(createdById: string, card: Card): Promise<string | null> {
  const [creator] = await db
    .select({ id: users.id })
    .from(boardMembers)
    .innerJoin(users, eq(users.id, boardMembers.userId))
    .where(and(eq(boardMembers.boardId, card.boardId), eq(boardMembers.userId, createdById), isNull(users.deletedAt)))
    .limit(1);
  if (creator) return creator.id;
  const [admin] = await db
    .select({ id: users.id })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, card.workspaceId), eq(workspaceMembers.role, "admin"), isNull(users.deletedAt)))
    .orderBy(asc(users.id))
    .limit(1);
  return admin?.id ?? null;
}

export function startCardRecurrenceScheduler({ mailer, log }: { mailer: Mailer; log: FastifyBaseLogger }): () => Promise<void> {
  let refreshedAt = 0;
  const scheduler = startSweepScheduler({
    name: "card-recurrence",
    log,
    task: async () => {
      const now = new Date();
      if (now.getTime() - refreshedAt >= REFRESH_MS) {
        await refreshScheduledRunTimes(db, now);
        refreshedAt = now.getTime();
      }
      return runDueCardRecurrences({ mailer, log, now });
    },
    nextDelayMs: (count) => count === BATCH_SIZE ? 0 : POLL_MS,
  });
  return scheduler.stop;
}
