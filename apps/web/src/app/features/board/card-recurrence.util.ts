import type { CardRecurrenceInterval, CardRecurrenceMonthWeek, CardRecurrencePattern, CardRecurrenceRule } from "@kanera/shared/recurrence";
import { icu } from "../../core/i18n/icu";
import { appLocale } from "../../core/i18n/locale";
import { formatDate, weekdayLabels } from "../../shared/date-format";
import { WEEKDAY_LABELS } from "../../shared/week-start";

/** Rules number weekdays from Sunday as 0; the app lists them from Monday. */
export const WEEKDAYS_MONDAY_FIRST: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

const LONG_WEEKDAYS = weekdayLabels("long");

export function weekdayName(weekday: number, length: "short" | "long" = "long"): string {
  return (length === "long" ? LONG_WEEKDAYS : WEEKDAY_LABELS)[(weekday + 6) % 7]!;
}

/** "4 March". A leap year, so 29 February keeps its name. */
function yearlyDayLabel(month: number, day: number): string {
  return formatDate(new Date(2024, month - 1, day, 12), "dayMonth");
}

/** "on the last Friday". One whole phrase per week: the ordinal's form depends on the language. */
function weekdayOfMonthLabel(week: CardRecurrenceMonthWeek, weekday: number): string {
  const day = weekdayName(weekday);
  switch (week) {
    case 1: return $localize`:Part of a repeat rule, after e.g. Every month; day is a weekday name:on the first ${day}:day:`;
    case 2: return $localize`:Part of a repeat rule, after e.g. Every month; day is a weekday name:on the second ${day}:day:`;
    case 3: return $localize`:Part of a repeat rule, after e.g. Every month; day is a weekday name:on the third ${day}:day:`;
    case 4: return $localize`:Part of a repeat rule, after e.g. Every month; day is a weekday name:on the fourth ${day}:day:`;
    case -1: return $localize`:Part of a repeat rule, after e.g. Every month; day is a weekday name:on the last ${day}:day:`;
  }
}

function everyLabel(pattern: CardRecurrencePattern, workingDaysOnly: boolean): string {
  const count = pattern.interval;
  switch (pattern.frequency) {
    case "daily":
      return count === 1 && workingDaysOnly
        ? $localize`:Repeat rule - Monday to Friday:Every working day`
        : icu($localize`:Repeat rule:{count, plural, =1 {Every day} other {Every # days}}`, { count });
    case "weekly": return icu($localize`:Repeat rule; may be followed by weekdays:{count, plural, =1 {Every week} other {Every # weeks}}`, { count });
    case "monthly": return icu($localize`:Repeat rule; followed by which day of the month:{count, plural, =1 {Every month} other {Every # months}}`, { count });
    case "yearly": return icu($localize`:Repeat rule; followed by a day such as "on 4 March":{count, plural, =1 {Every year} other {Every # years}}`, { count });
  }
}

function onLabel(pattern: CardRecurrencePattern): string | null {
  switch (pattern.frequency) {
    case "daily": return null;
    case "weekly": {
      const days = WEEKDAYS_MONDAY_FIRST.filter((day) => pattern.weekdays.includes(day)).map((day) => weekdayName(day, pattern.weekdays.length > 1 ? "short" : "long"));
      return $localize`:Part of a repeat rule, after e.g. Every week; days is one or more weekday names:on ${new Intl.ListFormat(appLocale(), { type: "conjunction" }).format(days)}:days:`;
    }
    case "monthly":
      if (pattern.on.type === "day") return $localize`:Part of a repeat rule, after e.g. Every month; day is a number from 1 to 31:on day ${pattern.on.day}:day:`;
      return pattern.on.type === "lastWorkingDay"
        ? $localize`:Part of a repeat rule, after e.g. Every month:on the last working day`
        : weekdayOfMonthLabel(pattern.on.week, pattern.on.weekday);
    case "yearly": return $localize`:Part of a repeat rule, after e.g. Every year; date is a day and month:on ${yearlyDayLabel(pattern.month, pattern.day)}:date:`;
  }
}

function afterCompletionLabel({ frequency, interval: count }: CardRecurrenceInterval): string {
  switch (frequency) {
    case "daily": return icu($localize`:Repeat rule - completing the card creates the next one, due this long after:{count, plural, =1 {When completed, due 1 day later} other {When completed, due # days later}}`, { count });
    case "weekly": return icu($localize`:Repeat rule - completing the card creates the next one, due this long after:{count, plural, =1 {When completed, due 1 week later} other {When completed, due # weeks later}}`, { count });
    case "monthly": return icu($localize`:Repeat rule - completing the card creates the next one, due this long after:{count, plural, =1 {When completed, due 1 month later} other {When completed, due # months later}}`, { count });
    case "yearly": return icu($localize`:Repeat rule - completing the card creates the next one, due this long after:{count, plural, =1 {When completed, due 1 year later} other {When completed, due # years later}}`, { count });
  }
}

/** A rule in words, e.g. "Every 2 weeks on Mon and Thu" or "When completed, due 2 weeks later". */
export function describeRecurrence(rule: CardRecurrenceRule): string {
  if (rule.mode === "completion") return afterCompletionLabel(rule.pattern);
  const every = everyLabel(rule.pattern, rule.workingDaysOnly);
  const on = onLabel(rule.pattern);
  return on ? $localize`:Joins the two parts of a repeat rule, e.g. "Every 2 weeks" and "on Monday":${every}:every: ${on}:on:` : every;
}

/** The scheduled date that follows the rule wherever a card shows it. */
export function nextRecurrenceLabel({ nextDate }: { nextDate: string | null }): string | null {
  return nextDate && $localize`:After a repeat rule - the date of the next card:next ${formatDate(nextDate)}:date:`;
}

/** The tile's tooltip: "Repeats: Every week on Monday · next 17 Nov". */
export function recurrenceTooltip(recurrence: CardRecurrenceRule & { nextDate: string | null }): string {
  const next = nextRecurrenceLabel(recurrence);
  if (!next) return $localize`:Tooltip on a card's repeat icon; rule is e.g. "When completed, due 1 week later":Repeats: ${describeRecurrence(recurrence)}:rule:`;
  return $localize`:Tooltip on a card's repeat icon; rule is e.g. "Every week on Monday", next is e.g. "next 17 Nov":Repeats: ${describeRecurrence(recurrence)}:rule: · ${next}:next:`;
}
