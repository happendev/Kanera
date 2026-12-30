import type { CardRecurrencePattern, CardRecurrenceRule, CardRecurrenceTiming } from "@kanera/shared/recurrence";
import { describe, expect, it } from "vitest";
import { describeRecurrence, nextRecurrenceLabel, recurrenceTooltip } from "./card-recurrence.util";

const rule = (timing: CardRecurrenceTiming, workingDaysOnly = false): CardRecurrenceRule => ({
  ...timing, workingDaysOnly, ends: { type: "never" }, skipIfOpen: false, listId: "list-1", timezone: "Europe/London", startsOn: "2020-01-01",
});
const describePattern = (pattern: CardRecurrencePattern, workingDaysOnly = false) => describeRecurrence(rule({ mode: "schedule", pattern }, workingDaysOnly));

describe("repeat rule wording", () => {
  // Rules count weekdays from Sunday and the app lists them from Monday: an off-by-one names the wrong day.
  it.each<[CardRecurrencePattern, string]>([
    [{ frequency: "daily", interval: 1 }, "Every day"],
    [{ frequency: "daily", interval: 3 }, "Every 3 days"],
    [{ frequency: "weekly", interval: 1, weekdays: [0] }, "Every week on Sunday"],
    [{ frequency: "weekly", interval: 2, weekdays: [0, 1, 5] }, "Every 2 weeks on Mon, Fri and Sun"],
    [{ frequency: "monthly", interval: 1, on: { type: "day", day: 15 } }, "Every month on day 15"],
    [{ frequency: "monthly", interval: 3, on: { type: "lastWorkingDay" } }, "Every 3 months on the last working day"],
    [{ frequency: "monthly", interval: 1, on: { type: "weekday", week: 1, weekday: 1 } }, "Every month on the first Monday"],
    [{ frequency: "monthly", interval: 1, on: { type: "weekday", week: 2, weekday: 2 } }, "Every month on the second Tuesday"],
    [{ frequency: "monthly", interval: 1, on: { type: "weekday", week: 3, weekday: 3 } }, "Every month on the third Wednesday"],
    [{ frequency: "monthly", interval: 1, on: { type: "weekday", week: 4, weekday: 4 } }, "Every month on the fourth Thursday"],
    [{ frequency: "monthly", interval: 1, on: { type: "weekday", week: -1, weekday: 6 } }, "Every month on the last Saturday"],
    [{ frequency: "yearly", interval: 1, month: 2, day: 29 }, "Every year on 29 February"],
  ])("describes %j", (pattern, text) => {
    expect(describePattern(pattern)).toBe(text);
  });

  it("says working day only when every working day gets a card", () => {
    expect(describePattern({ frequency: "daily", interval: 1 }, true)).toBe("Every working day");
    expect(describePattern({ frequency: "daily", interval: 2 }, true)).toBe("Every 2 days");
  });

  it.each([
    ["daily", 1, "When completed, due 1 day later"],
    ["weekly", 2, "When completed, due 2 weeks later"],
    ["monthly", 1, "When completed, due 1 month later"],
    ["yearly", 3, "When completed, due 3 years later"],
  ] as const)("says a %s rule in completion mode counts from completing the card", (frequency, interval, text) => {
    expect(describeRecurrence(rule({ mode: "completion", pattern: { frequency, interval } }))).toBe(text);
  });

  it("adds the next date only when there is one", () => {
    expect(nextRecurrenceLabel({ nextDate: null })).toBeNull();
    expect(nextRecurrenceLabel({ nextDate: "2020-01-06" })).toContain("next 6 Jan");
    const pattern = { frequency: "daily", interval: 1 } as const;
    expect(recurrenceTooltip({ ...rule({ mode: "completion", pattern }), nextDate: null })).toBe("Repeats: When completed, due 1 day later");
    expect(recurrenceTooltip({ ...rule({ mode: "schedule", pattern }), nextDate: "2020-01-06" })).toMatch(/^Repeats: Every day · next 6 Jan/);
  });
});
