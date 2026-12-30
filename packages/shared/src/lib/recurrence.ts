/**
 * Repeat rules for cards: which dates a rule produces, and how a repeated card's other dates follow.
 *
 * Dependency-free, like `schedule.ts`: the web editor previews the next date, the API stores it and
 * the worker acts on it, so all three must agree. Everything here is plain calendar arithmetic on
 * YYYY-MM-DD dates. Turning a date into the instant a card is created (07:00 in the rule's zone) is
 * the API's job, so no daylight-saving change can move an occurrence.
 */
import { addWorkingDays, dateKeyOf, dayNumber, DEFAULT_WORK_CALENDAR, isWorkingDay, lastWorkingDayOnOrBefore, nextWorkingDayOnOrAfter, workingDaysBetween, type WorkCalendar } from "./schedule.js";

export const CARD_RECURRENCE_FREQUENCIES = ["daily", "weekly", "monthly", "yearly"] as const;
export type CardRecurrenceFrequency = (typeof CARD_RECURRENCE_FREQUENCIES)[number];

/**
 * `schedule` creates each card on its date whatever happened to the previous one. `completion`
 * creates the next card when the current one is completed, dated a set time after that day.
 */
export const CARD_RECURRENCE_MODES = ["schedule", "completion"] as const;
export type CardRecurrenceMode = (typeof CARD_RECURRENCE_MODES)[number];

export const CARD_RECURRENCE_MAX_INTERVAL = 99;
export const CARD_RECURRENCE_MAX_COUNT = 999;

/** Which week of the month a weekday falls in; -1 is the last one. */
export const CARD_RECURRENCE_MONTH_WEEKS = [1, 2, 3, 4, -1] as const;
export type CardRecurrenceMonthWeek = (typeof CARD_RECURRENCE_MONTH_WEEKS)[number];

export type CardRecurrenceMonthlyOn =
  /** A day of the month. Shorter months use their last day, so the 31st becomes 30 April. */
  | { type: "day"; day: number }
  | { type: "weekday"; week: CardRecurrenceMonthWeek; weekday: number }
  | { type: "lastWorkingDay" };

/** Weekdays are numbered as `Date#getUTCDay` does: 0 is Sunday. */
export type CardRecurrencePattern =
  | { frequency: "daily"; interval: number }
  | { frequency: "weekly"; interval: number; weekdays: number[] }
  | { frequency: "monthly"; interval: number; on: CardRecurrenceMonthlyOn }
  /** 29 February becomes 28 February outside leap years. */
  | { frequency: "yearly"; interval: number; month: number; day: number };

/** Completion mode counts from the day the card is completed, so it has no weekday or day of its own. */
export type CardRecurrenceInterval = { frequency: CardRecurrenceFrequency; interval: number };

export type CardRecurrenceEnd =
  | { type: "never" }
  /** Counts the cards the rule creates, not the card it was set on. */
  | { type: "after"; count: number }
  /** No card is created for a date after this one. */
  | { type: "on"; date: string };

export type CardRecurrenceTiming =
  | { mode: "schedule"; pattern: CardRecurrencePattern }
  | { mode: "completion"; pattern: CardRecurrenceInterval };

export type CardRecurrenceRule = CardRecurrenceTiming & CardRecurrenceOptions;

interface CardRecurrenceOptions {
  /** Moves an occurrence that falls on a non-working day to the next working day. */
  workingDaysOnly: boolean;
  ends: CardRecurrenceEnd;
  /** Schedule mode: record an occurrence as skipped while the current card is still open. */
  skipIfOpen: boolean;
  /** Where new cards land, at the top. A list that no longer exists or is archived is replaced at run time. */
  listId: string;
  /** Whose midnight and 07:00 the rule follows: the zone of the person who last set it. */
  timezone: string;
  /** Schedule mode: the date "every N" counts from. */
  startsOn: string;
}

/**
 * The rule as every card shape carries it. Only the card a series currently sits on has one, and only
 * while the series is active, so "this card repeats" is simply `card.recurrence !== null`.
 */
export type CardRecurrence = CardRecurrenceRule & {
  /** The next scheduled date. Null in completion mode, where it depends on when the card is completed. */
  nextDate: string | null;
};

/** Days from Monday to `day`, so weekly patterns count Monday-to-Sunday weeks. */
function daysSinceMonday(day: number): number {
  // Day 0 was a Thursday, three days after its Monday.
  return (((day + 3) % 7) + 7) % 7;
}

function monthIndexOf(day: number): number {
  const [year, month] = dateKeyOf(day).split("-").map(Number);
  return year! * 12 + month! - 1;
}

function lastDayOfMonth(monthIndex: number): number {
  return Math.round(Date.UTC(Math.floor(monthIndex / 12), (monthIndex % 12) + 1, 0) / 86_400_000);
}

function dayInMonth(monthIndex: number, day: number): number {
  const last = lastDayOfMonth(monthIndex);
  const first = lastDayOfMonth(monthIndex - 1) + 1;
  return Math.min(first + day - 1, last);
}

function monthlyDay(monthIndex: number, on: CardRecurrenceMonthlyOn, calendar: WorkCalendar): number {
  if (on.type === "day") return dayInMonth(monthIndex, on.day);
  const last = lastDayOfMonth(monthIndex);
  if (on.type === "lastWorkingDay") return lastWorkingDayOnOrBefore(last, calendar);
  const weekdayOf = (day: number) => (daysSinceMonday(day) + 1) % 7;
  if (on.week === -1) return last - ((weekdayOf(last) - on.weekday + 7) % 7);
  const first = lastDayOfMonth(monthIndex - 1) + 1;
  return first + ((on.weekday - weekdayOf(first) + 7) % 7) + (on.week - 1) * 7;
}

/** The pattern's dates within its `period`-th step from `start`, in order. */
function datesInPeriod(pattern: CardRecurrencePattern, start: number, period: number, calendar: WorkCalendar): number[] {
  const step = period * pattern.interval;
  switch (pattern.frequency) {
    case "daily":
      return [start + step];
    case "weekly": {
      const monday = start - daysSinceMonday(start) + step * 7;
      return pattern.weekdays.map((weekday) => monday + ((weekday + 6) % 7)).sort((a, b) => a - b);
    }
    case "monthly":
      return [monthlyDay(monthIndexOf(start) + step, pattern.on, calendar)];
    case "yearly": {
      const year = Math.floor(monthIndexOf(start) / 12) + step;
      return [dayInMonth(year * 12 + pattern.month - 1, pattern.day)];
    }
  }
}

/** The step `day` falls in, rounded down, so a search can start there instead of at `start`. */
function periodOf(pattern: CardRecurrencePattern, start: number, day: number): number {
  const elapsed = {
    daily: () => day - start,
    weekly: () => Math.floor((day - (start - daysSinceMonday(start))) / 7),
    monthly: () => monthIndexOf(day) - monthIndexOf(start),
    yearly: () => Math.floor(monthIndexOf(day) / 12) - Math.floor(monthIndexOf(start) / 12),
  }[pattern.frequency]();
  return Math.max(0, Math.floor(elapsed / pattern.interval));
}

/** A schedule's first date after `after`. Ignores when the rule ends; see `recurrenceIsOver`. */
export function nextRecurrenceDate(
  rule: { pattern: CardRecurrencePattern } & Pick<CardRecurrenceRule, "workingDaysOnly" | "startsOn">,
  after: string,
  calendar: WorkCalendar = DEFAULT_WORK_CALENDAR,
): string {
  const start = dayNumber(rule.startsOn);
  const afterDay = dayNumber(after);
  // Begin a week early: a weekend date before `after` can still move to a working day after it.
  for (let period = periodOf(rule.pattern, start, afterDay - 7); ; period += 1) {
    for (const day of datesInPeriod(rule.pattern, start, period, calendar)) {
      if (day < start) continue;
      const occurrence = rule.workingDaysOnly ? nextWorkingDayOnOrAfter(day, calendar) : day;
      if (occurrence > afterDay) return dateKeyOf(occurrence);
    }
  }
}

function addInterval(day: number, frequency: CardRecurrenceFrequency, count: number): number {
  switch (frequency) {
    case "daily": return day + count;
    case "weekly": return day + count * 7;
    case "monthly":
    case "yearly": return dayInMonth(monthIndexOf(day) + count * (frequency === "yearly" ? 12 : 1), Number(dateKeyOf(day).slice(8)));
  }
}

/**
 * The date of the card that follows one completed on `completedOn`. A series makes one card per date,
 * so completing two cards on one day dates the second another interval on: `taken` are the dates that
 * already have a card.
 */
export function recurrenceDateAfterCompletion(
  rule: { pattern: CardRecurrenceInterval } & Pick<CardRecurrenceRule, "workingDaysOnly">,
  completedOn: string,
  taken: ReadonlySet<string> = new Set(),
  calendar: WorkCalendar = DEFAULT_WORK_CALENDAR,
): string {
  for (let step = 1; ; step += 1) {
    const day = addInterval(dayNumber(completedOn), rule.pattern.frequency, step * rule.pattern.interval);
    const date = dateKeyOf(rule.workingDaysOnly ? nextWorkingDayOnOrAfter(day, calendar) : day);
    if (!taken.has(date)) return date;
  }
}

/** Whether a rule that has created `created` cards has none left for `nextDate`. */
export function recurrenceIsOver(ends: CardRecurrenceEnd, created: number, nextDate: string): boolean {
  if (ends.type === "after") return created >= ends.count;
  if (ends.type === "on") return nextDate > ends.date;
  return false;
}

/**
 * Moves a date along with the date it is planned around (`from` to `to`), for the start date and
 * checklist dates of a repeated card. Whole weeks keep the weekday. Otherwise the gap in working days
 * is kept, or in calendar days when either date is on a weekend and has no working-day gap to keep.
 */
export function shiftDateWith(date: string, from: string, to: string, calendar: WorkCalendar = DEFAULT_WORK_CALENDAR): string {
  const day = dayNumber(date);
  const fromDay = dayNumber(from);
  const toDay = dayNumber(to);
  const calendarShift = dateKeyOf(day + toDay - fromDay);
  if ((toDay - fromDay) % 7 === 0 || !isWorkingDay(day, calendar) || !isWorkingDay(fromDay, calendar)) return calendarShift;
  const gap = day <= fromDay ? -workingDaysBetween(day + 1, fromDay, calendar) : workingDaysBetween(fromDay + 1, day, calendar);
  return dateKeyOf(addWorkingDays(toDay, gap, calendar));
}
