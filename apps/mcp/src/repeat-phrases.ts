/**
 * Reads the repeat phrases people say to an agent ("every other friday", "last working day of the
 * month") into the public API's structured pattern. Like relative-dates.ts it accepts only phrases
 * with one reading: "every second friday" could be fortnightly or monthly, and "biweekly" twice a
 * week or every two weeks, so both are refused with the accepted forms rather than guessed.
 */
import type { CardRecurrenceInterval, CardRecurrenceMonthlyOn, CardRecurrenceMonthWeek, CardRecurrencePattern } from "@kanera/shared/recurrence";
import { MONTHS, prefixMatch, WEEKDAYS } from "./relative-dates.js";

export const REPEAT_PHRASE_FORMS = "\"daily\", \"every 3 days\", \"weekdays\", \"every mon and thu\", \"every other friday\", \"every 2 weeks on tue\", \"monthly on the 15th\", \"every 3 months\", \"last friday of the month\", \"last working day of the month\", \"yearly on 15 march\"";

export interface RepeatPhrase {
  /** Set when the phrase names no day, which is all "when completed" can use: it counts from the day the card is done. */
  every: CardRecurrenceInterval | null;
  /** The phrase names no day, so the pattern takes it from the card's own date. */
  needsAnchor: boolean;
  /** `anchor` (YYYY-MM-DD) is only read when `needsAnchor` is true. */
  pattern: (anchor: string) => CardRecurrencePattern;
}

const ALIASES: Record<string, string> = {
  daily: "every day",
  weekly: "every week",
  fortnightly: "every 2 week",
  monthly: "every month",
  quarterly: "every 3 month",
  yearly: "every year",
  annually: "every year",
};
const MONTH_WEEKS: Record<string, CardRecurrenceMonthWeek> = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, last: -1 };
const WORKING_WEEK = [1, 2, 3, 4, 5];

function weekdayOf(word: string): number {
  // "fridays" and "tues" both lose their last letter and still match.
  return prefixMatch(word.replace(/s$/u, ""), WEEKDAYS);
}

function weekdays(text: string): number[] | undefined {
  if (/^(?:weekday|(?:working|business) day)s?$/u.test(text)) return WORKING_WEEK;
  if (/^weekends?$/u.test(text)) return [0, 6];
  const days = text.split(" ").filter((word) => word !== "and").map(weekdayOf);
  // The API sorts them and drops repeats.
  return days.length > 0 && days.every((day) => day >= 0) ? days : undefined;
}

function monthlyOn(text: string): CardRecurrenceMonthlyOn | undefined {
  if (text === "last day") return { type: "day", day: 31 };
  if (/^last (?:weekday|(?:working|business) day)$/u.test(text)) return { type: "lastWorkingDay" };
  const day = /^(?:day )?(\d{1,2})(?:st|nd|rd|th)?$/u.exec(text);
  if (day) return Number(day[1]) >= 1 && Number(day[1]) <= 31 ? { type: "day", day: Number(day[1]) } : undefined;
  const [ordinal, name, ...rest] = text.split(" ");
  const week = MONTH_WEEKS[ordinal!];
  const weekday = name ? weekdayOf(name) : -1;
  return week !== undefined && weekday >= 0 && rest.length === 0 ? { type: "weekday", week, weekday } : undefined;
}

function yearlyOn(text: string): { month: number; day: number } | undefined {
  const monthFirst = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?$/u.exec(text);
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]+)$/u.exec(text);
  const month = prefixMatch(monthFirst?.[1] ?? dayFirst?.[2] ?? "", MONTHS) + 1;
  // A day the month does not have is left for the API, which names the field.
  return month > 0 ? { month, day: Number(monthFirst?.[2] ?? dayFirst![1]) } : undefined;
}

const fixed = (pattern: CardRecurrencePattern): RepeatPhrase => ({ every: pattern.frequency === "daily" ? pattern : null, needsAnchor: false, pattern: () => pattern });
const anchored = (every: CardRecurrenceInterval, pattern: RepeatPhrase["pattern"]): RepeatPhrase => ({ every, needsAnchor: true, pattern });

export function parseRepeatPhrase(input: string): RepeatPhrase | undefined {
  const words = input.toLowerCase().replace(/[,&.]/gu, (mark) => (mark === "&" ? " and " : " ")).trim().split(/\s+/u);
  const text = [ALIASES[words[0]!] ?? words[0]!, ...words.slice(1)].join(" ")
    .replace(/^each /u, "every ")
    .replace(/^every other /u, "every 2 ")
    .replace(/\b(?:on|the) /gu, "");

  const inMonth = /^(?:every )?(.+) (?:of|in) (?:(?:every|each) )?month$/u.exec(text);
  if (inMonth) {
    const on = monthlyOn(inMonth[1]!);
    return on && fixed({ frequency: "monthly", interval: 1, on });
  }
  if (weekdays(text) === WORKING_WEEK) return fixed({ frequency: "weekly", interval: 1, weekdays: WORKING_WEEK });

  const every = /^every (?:(\d{1,2}) )?(.+)$/u.exec(text);
  if (!every) return undefined;
  const interval = every[1] === undefined ? 1 : Number(every[1]);
  const unit = /^(day|week|month|year)s?(?: (.+))?$/u.exec(every[2]!);
  if (interval >= 1 && unit) {
    const rest = unit[2];
    switch (unit[1]) {
      case "day":
        return rest ? undefined : fixed({ frequency: "daily", interval });
      case "week": {
        if (!rest) return anchored({ frequency: "weekly", interval }, (anchor) => ({ frequency: "weekly", interval, weekdays: [new Date(`${anchor}T00:00:00Z`).getUTCDay()] }));
        const days = weekdays(rest);
        return days && fixed({ frequency: "weekly", interval, weekdays: days });
      }
      case "month": {
        if (!rest) return anchored({ frequency: "monthly", interval }, (anchor) => ({ frequency: "monthly", interval, on: { type: "day", day: Number(anchor.slice(8)) } }));
        const on = monthlyOn(rest);
        return on && fixed({ frequency: "monthly", interval, on });
      }
      default: {
        if (!rest) return anchored({ frequency: "yearly", interval }, (anchor) => ({ frequency: "yearly", interval, month: Number(anchor.slice(5, 7)), day: Number(anchor.slice(8)) }));
        const on = yearlyOn(rest);
        return on && fixed({ frequency: "yearly", interval, ...on });
      }
    }
  }
  const days = interval >= 1 ? weekdays(every[2]!) : undefined;
  return days && fixed({ frequency: "weekly", interval, weekdays: days });
}
