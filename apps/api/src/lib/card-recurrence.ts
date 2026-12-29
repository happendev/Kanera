import { SERVER_EVENTS } from "@kanera/shared/events";
import { nextRecurrenceDate, recurrenceDateAfterCompletion, recurrenceIsOver, shiftDateWith, type CardRecurrence, type CardRecurrenceRule } from "@kanera/shared/recurrence";
import { ACTIVITY_ACTION, boards, cardRecurrences, cards, workspaces, type ActivityEvent, type CardRecurrenceSeries, type CardRecurrenceStopReason } from "@kanera/shared/schema";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Tx } from "../db.js";
import { emitToBoard } from "../realtime/emit.js";
import { emitActivityFeedItem, recordActivity } from "./activity.js";
import { wallTimeToInstant } from "./date-time-formatter.js";
import { localDateInTimezone } from "./due-date.js";
import type { MediaTenants } from "./media-keys.js";
import { hasRepeatingCardSlot } from "./tier-limits.js";
import { toWireCard } from "./wire-card.js";

/**
 * The state of a repeating series, and every write to it apart from creating the next card
 * (card-recurrence-run.ts). `card_recurrence` is the source of truth; `card.recurrence` is the copy
 * card shapes and events carry, and is only ever written here, together with its series.
 *
 * Locks: callers hold the workspace graph lock, then the card row, before the series row.
 */

type Card = typeof cards.$inferSelect;
type CardDates = Pick<Card, "dueDateLocalDate" | "startDateLocalDate">;

/** Scheduled cards appear at the start of the day they are for, in the rule's own time zone. */
const CREATE_AT_HOUR = 7;
/** Completing is easy to do by mistake, so the next card waits this long for a reopen. */
const COMPLETION_DELAY_MS = 10_000;

/** The instant a scheduled occurrence is created: 07:00 on its start date, or on its own date if it has none. */
export function occurrenceRunAt(rule: CardRecurrenceRule, card: CardDates, lastDate: string, occurrence: string): Date {
  const date = occurrenceDates(card, lastDate, occurrence).startDateLocalDate ?? occurrence;
  return wallTimeToInstant(Date.parse(`${date}T00:00:00Z`) + CREATE_AT_HOUR * 3_600_000, rule.timezone);
}

/**
 * The dates of the next card. The occurrence becomes its due date and the start date keeps its distance;
 * a card with only a start date starts on the occurrence, and an undated card stays undated.
 */
export function occurrenceDates(card: CardDates, lastDate: string, occurrence: string): CardDates & { shift: (date: string) => string } {
  const from = card.dueDateLocalDate ?? card.startDateLocalDate ?? lastDate;
  const shift = (date: string) => shiftDateWith(date, from, occurrence);
  if (!card.dueDateLocalDate) return { dueDateLocalDate: null, startDateLocalDate: card.startDateLocalDate && occurrence, shift };
  return { dueDateLocalDate: occurrence, startDateLocalDate: card.startDateLocalDate && shift(card.startDateLocalDate), shift };
}

type SeriesState = Pick<CardRecurrenceSeries, "lastDate" | "nextDate" | "nextRunAt" | "stoppedReason" | "attempts">;

/** Where a series stands once `lastDate` is dealt with. */
export function seriesStateAfter({ rule, card, lastDate, created, now }: {
  rule: CardRecurrenceRule;
  card: CardDates & Pick<Card, "completedAt">;
  lastDate: string;
  created: number;
  now: Date;
}): SeriesState {
  // Completion mode cannot create a card for an earlier date than completing this one today would.
  const next = rule.mode === "completion" ? recurrenceDateAfterCompletion(rule, localDateInTimezone(now, rule.timezone)) : nextRecurrenceDate(rule, lastDate);
  if (recurrenceIsOver(rule.ends, created, next)) return { lastDate, nextDate: null, nextRunAt: null, stoppedReason: "ended", attempts: 0 };
  // Completion mode has no date to announce: it depends on when the card is completed. A card that
  // already is complete will not be completed again, so it counts as completed now.
  if (rule.mode === "completion") return { lastDate, nextDate: null, nextRunAt: card.completedAt ? new Date(now.getTime() + COMPLETION_DELAY_MS) : null, stoppedReason: null, attempts: 0 };
  return { lastDate, nextDate: next, nextRunAt: occurrenceRunAt(rule, card, lastDate, next), stoppedReason: null, attempts: 0 };
}

/** What a series publishes on its current card: the rule while active, nothing once stopped. */
export function publishedRecurrence(series: Pick<CardRecurrenceSeries, "rule" | "nextDate" | "stoppedReason">): CardRecurrence | null {
  return series.stoppedReason ? null : { ...series.rule, nextDate: series.nextDate };
}

/** Writes a series and the copy on its current card together. */
export async function writeSeries(tx: Tx, series: CardRecurrenceSeries, now: Date): Promise<Card> {
  const { id, createdAt: _createdAt, ...values } = series;
  await tx.update(cardRecurrences).set({ ...values, updatedAt: now }).where(eq(cardRecurrences.id, id));
  return publishOnCard(tx, series.currentCardId, publishedRecurrence(series), now);
}

export async function publishOnCard(tx: Tx, cardId: string, recurrence: CardRecurrence | null, now: Date): Promise<Card> {
  const [card] = await tx.update(cards).set({ recurrence, updatedAt: now }).where(eq(cards.id, cardId)).returning();
  return card!;
}

export async function recordSeriesStopped(tx: Tx, card: Card, reason: CardRecurrenceStopReason): Promise<ActivityEvent> {
  return recordActivity(tx, {
    boardId: card.boardId,
    workspaceId: card.workspaceId,
    actorId: null,
    actorKind: "system",
    entityType: "card",
    entityId: card.id,
    action: ACTIVITY_ACTION.RECURRENCE_STOPPED,
    payload: { reason },
  });
}

/**
 * Queues the next card when a "repeat when completed" card is completed, and takes it back when the
 * card is reopened before the worker gets to it. Part of the completion transition's transaction, so
 * every way of completing a card behaves the same and a rolled-back completion queues nothing.
 */
export async function queueRecurrenceOnCompletion(tx: Tx, cardId: string, completed: boolean): Promise<void> {
  await tx
    .update(cardRecurrences)
    .set({ nextRunAt: completed ? new Date(Date.now() + COMPLETION_DELAY_MS) : null, attempts: 0 })
    .where(and(
      eq(cardRecurrences.currentCardId, cardId),
      isNull(cardRecurrences.stoppedReason),
      sql`${cardRecurrences.rule}->>'mode' = 'completion'`,
    ));
}

/**
 * Stops the series of archived cards. The archive's own activity row says so, rather than a second row.
 * A completed card whose next one is already queued is left alone: completing and tidying away within
 * a few seconds must still produce the next card. Returns the cards whose series stopped.
 */
export async function stopArchivedSeries(tx: Tx, cardIds: readonly string[]): Promise<Set<string>> {
  if (cardIds.length === 0) return new Set();
  const stopped = await tx
    .update(cardRecurrences)
    .set({ stoppedReason: "archived", nextRunAt: null, nextDate: null, attempts: 0 })
    .where(and(
      inArray(cardRecurrences.currentCardId, [...cardIds]),
      isNull(cardRecurrences.stoppedReason),
      sql`not (${cardRecurrences.rule}->>'mode' = 'completion' and ${cardRecurrences.nextRunAt} is not null)`,
    ))
    .returning({ cardId: cardRecurrences.currentCardId });
  const stoppedIds = stopped.map((row) => row.cardId);
  if (stoppedIds.length > 0) await tx.update(cards).set({ recurrence: null }).where(inArray(cards.id, stoppedIds));
  return new Set(stoppedIds);
}

/**
 * Starts the series of restored cards again from today, so nothing is caught up for the time they were
 * archived. A series the Free cap has no room for stays stopped, as if the plan had stopped it.
 * Returns the cards whose series resumed.
 */
export async function resumeRestoredSeries(tx: Tx, { cardIds, clientId, now }: { cardIds: readonly string[]; clientId: string; now: Date }): Promise<Set<string>> {
  const resumed = new Set<string>();
  if (cardIds.length === 0) return resumed;
  const rows = await tx
    .select({ series: cardRecurrences, card: cards })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .where(and(inArray(cardRecurrences.currentCardId, [...cardIds]), eq(cardRecurrences.stoppedReason, "archived")))
    .orderBy(asc(cardRecurrences.createdAt));
  for (const { series, card } of rows) {
    if (!await hasRepeatingCardSlot(clientId, {}, tx)) {
      await tx.update(cardRecurrences).set({ stoppedReason: "plan" }).where(eq(cardRecurrences.id, series.id));
      continue;
    }
    const state = resumedState(series, card, now);
    await writeSeries(tx, { ...series, ...state }, now);
    if (!state.stoppedReason) resumed.add(card.id);
  }
  return resumed;
}

function resumedState(series: CardRecurrenceSeries, card: Card, now: Date): SeriesState {
  const today = localDateInTimezone(now, series.rule.timezone);
  return seriesStateAfter({ rule: series.rule, card, lastDate: laterDate(series.lastDate, today), created: series.occurrencesCreated, now });
}

export function laterDate(...dates: (string | null)[]): string {
  return dates.filter((date) => date !== null).sort().at(-1)!;
}

/** A card whose published rule changed outside a request, for the caller to announce after commit. */
export type RecurrenceCardChange = { card: Card; activity: ActivityEvent | null };

/** Free plan: keeps the organisation's oldest `keep` active series and stops the rest. */
export async function stopSeriesOverPlanLimit(tx: Tx, clientId: string, keep: number, now = new Date()): Promise<RecurrenceCardChange[]> {
  const active = await tx
    .select({ series: cardRecurrences })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), isNull(cardRecurrences.stoppedReason), isNull(boards.archivedAt)))
    .orderBy(asc(cardRecurrences.createdAt), asc(cardRecurrences.id));
  const changes: RecurrenceCardChange[] = [];
  for (const { series } of active.slice(keep)) {
    const card = await writeSeries(tx, { ...series, stoppedReason: "plan", nextDate: null, nextRunAt: null, attempts: 0 }, now);
    changes.push({ card, activity: await recordSeriesStopped(tx, card, "plan") });
  }
  return changes;
}

/** Upgrade: starts every series the plan stopped again, from today. An archived card's waits for its restore. */
export async function resumeSeriesStoppedByPlan(tx: Tx, clientId: string, now = new Date()): Promise<RecurrenceCardChange[]> {
  const stopped = await tx
    .select({ series: cardRecurrences, card: cards })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), eq(cardRecurrences.stoppedReason, "plan")))
    .orderBy(asc(cardRecurrences.id));
  const changes: RecurrenceCardChange[] = [];
  for (const { series, card } of stopped) {
    if (card.archivedAt) {
      await tx.update(cardRecurrences).set({ stoppedReason: "archived" }).where(eq(cardRecurrences.id, series.id));
      continue;
    }
    changes.push({ card: await writeSeries(tx, { ...series, ...resumedState(series, card, now) }, now), activity: null });
  }
  return changes;
}

/**
 * A series' create time follows its card's start date, which people edit through many routes. Rather
 * than hook each of them, the worker re-reads the cards changed since it last looked.
 */
export async function refreshScheduledRunTimes(tx: Tx, now: Date): Promise<void> {
  const changed = await tx
    .select({ series: cardRecurrences, card: { dueDateLocalDate: cards.dueDateLocalDate, startDateLocalDate: cards.startDateLocalDate } })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .where(and(isNotNull(cardRecurrences.nextRunAt), isNotNull(cardRecurrences.nextDate), sql`${cards.updatedAt} > ${cardRecurrences.updatedAt}`));
  for (const { series, card } of changed) {
    // A failed try keeps its later retry time.
    const nextRunAt = series.attempts > 0 ? series.nextRunAt : occurrenceRunAt(series.rule, card, series.lastDate, series.nextDate!);
    await tx
      .update(cardRecurrences)
      .set({ nextRunAt, updatedAt: now })
      .where(and(eq(cardRecurrences.id, series.id), eq(cardRecurrences.nextDate, series.nextDate!), isNull(cardRecurrences.stoppedReason)));
  }
}

/** Announces a card whose rule changed, with its history row. Changing a rule never notifies anyone. */
export async function emitRecurrenceCard(card: Card, activity: ActivityEvent | null, clientId: MediaTenants): Promise<void> {
  await emitToBoard(card.boardId, SERVER_EVENTS.CARD_UPDATED, { boardId: card.boardId, card: toWireCard(card, clientId) });
  if (activity) await emitActivityFeedItem(card.boardId, card.id, activity, { notify: false });
}
