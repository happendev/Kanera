import { z } from "zod";
import {
  CARD_RECURRENCE_FREQUENCIES,
  CARD_RECURRENCE_MAX_COUNT,
  CARD_RECURRENCE_MAX_INTERVAL,
  CARD_RECURRENCE_MONTH_WEEKS,
  type CardRecurrence,
} from "../lib/recurrence.js";
import type { CardRecurrenceRunReason, CardRecurrenceRunStatus, CardRecurrenceStopReason } from "../schema/card-recurrence.js";
import { calendarDate } from "./_dates.js";

const interval = z.number().int().min(1).max(CARD_RECURRENCE_MAX_INTERVAL).default(1);
const weekday = z.number().int().min(0).max(6);

const monthlyOn = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("day"), day: z.number().int().min(1).max(31) }),
  z.strictObject({ type: z.literal("weekday"), week: z.literal(CARD_RECURRENCE_MONTH_WEEKS), weekday }),
  z.strictObject({ type: z.literal("lastWorkingDay") }),
]);

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export const cardRecurrencePattern = z.discriminatedUnion("frequency", [
  z.strictObject({ frequency: z.literal("daily"), interval }),
  z.strictObject({
    frequency: z.literal("weekly"),
    interval,
    weekdays: z.array(weekday).min(1).max(7).transform((days) => [...new Set(days)].sort((a, b) => a - b)),
  }),
  z.strictObject({ frequency: z.literal("monthly"), interval, on: monthlyOn }),
  z.strictObject({
    frequency: z.literal("yearly"),
    interval,
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
  }).refine((value) => value.day <= DAYS_IN_MONTH[value.month - 1]!, { path: ["day"], message: "that month does not have this day" }),
]);

export const cardRecurrenceInterval = z.strictObject({ frequency: z.enum(CARD_RECURRENCE_FREQUENCIES), interval });

const cardRecurrenceEnd = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("never") }),
  z.strictObject({ type: z.literal("after"), count: z.number().int().min(1).max(CARD_RECURRENCE_MAX_COUNT) }),
  z.strictObject({ type: z.literal("on"), date: calendarDate }),
]);

const recurrenceOptions = {
  workingDaysOnly: z.boolean().default(false),
  ends: cardRecurrenceEnd.default({ type: "never" }),
  skipIfOpen: z.boolean().default(false),
  /** Defaults to the rule's current list, or the card's list for a new rule. */
  listId: z.uuid().optional(),
};

/**
 * Sets a card's whole repeat rule. The time zone is the caller's own (like a due date's) and a schedule's
 * "every N" counts from the card's due date, start date or today, so neither is sent. A weekday or day
 * of the month is refused in completion mode, which counts from the day the card is completed.
 */
export const setCardRecurrenceBody = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("schedule").default("schedule"), pattern: cardRecurrencePattern, ...recurrenceOptions }),
  z.strictObject({ mode: z.literal("completion"), pattern: cardRecurrenceInterval, ...recurrenceOptions }),
]);
export type SetCardRecurrenceBody = z.infer<typeof setCardRecurrenceBody>;

export interface CardRecurrenceRunRow {
  /** The date this run was for. */
  date: string;
  status: CardRecurrenceRunStatus;
  reason: CardRecurrenceRunReason | null;
  /** The card it created, by key only: the reader may not have access to it any more. */
  card: { id: string; key: string; url: string } | null;
  createdAt: string;
}

/** `GET /cards/:id/recurrence`: the rule and its history, seen from any card of the series. */
export interface CardRecurrenceDetail {
  recurrence: (CardRecurrence & {
    /** Cards created since the rule was set. */
    created: number;
    /** Why the series no longer creates cards; null while it is active. */
    stopped: CardRecurrenceStopReason | null;
  }) | null;
  /** The card the rule now sits on, when it has moved on from this one. */
  currentCard: { id: string; key: string; url: string } | null;
  /** Newest first. */
  runs: CardRecurrenceRunRow[];
}
