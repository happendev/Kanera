import { nextRecurrenceDate, recurrenceDateAfterCompletion, recurrenceIsOver, shiftDateWith, type CardRecurrencePattern } from "@kanera/shared/recurrence";
import assert from "node:assert/strict";
import { test } from "node:test";
import { wallTimeToInstant } from "./date-time-formatter.js";

function dates(pattern: CardRecurrencePattern, startsOn: string, count: number, options: { workingDaysOnly?: boolean; after?: string } = {}): string[] {
  const rule = { pattern, startsOn, workingDaysOnly: options.workingDaysOnly ?? false };
  const found: string[] = [];
  let after = options.after ?? startsOn;
  while (found.length < count) found.push(after = nextRecurrenceDate(rule, after));
  return found;
}

void test("daily and every N days count from the start date", () => {
  assert.deepEqual(dates({ frequency: "daily", interval: 1 }, "2026-02-27", 3), ["2026-02-28", "2026-03-01", "2026-03-02"]);
  assert.deepEqual(dates({ frequency: "daily", interval: 3 }, "2026-01-01", 2, { after: "2026-01-05" }), ["2026-01-07", "2026-01-10"]);
});

void test("weekly uses the chosen days, in Monday-to-Sunday weeks", () => {
  // 2026-01-07 is a Wednesday. Sunday closes its own week rather than opening the next.
  assert.deepEqual(dates({ frequency: "weekly", interval: 1, weekdays: [0, 1] }, "2026-01-07", 4), ["2026-01-11", "2026-01-12", "2026-01-18", "2026-01-19"]);
  assert.deepEqual(dates({ frequency: "weekly", interval: 2, weekdays: [1, 4] }, "2026-01-07", 4), ["2026-01-08", "2026-01-19", "2026-01-22", "2026-02-02"]);
});

void test("monthly by day uses the last day of shorter months and returns to the chosen day", () => {
  const on = { type: "day", day: 31 } as const;
  assert.deepEqual(dates({ frequency: "monthly", interval: 1, on }, "2026-01-31", 4), ["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
  assert.deepEqual(dates({ frequency: "monthly", interval: 3, on }, "2027-11-30", 2), ["2028-02-29", "2028-05-31"]);
});

void test("monthly by weekday finds the first and the last of the month", () => {
  assert.deepEqual(dates({ frequency: "monthly", interval: 1, on: { type: "weekday", week: 1, weekday: 1 } }, "2026-01-05", 3), ["2026-02-02", "2026-03-02", "2026-04-06"]);
  assert.deepEqual(dates({ frequency: "monthly", interval: 1, on: { type: "weekday", week: -1, weekday: 5 } }, "2026-01-01", 3), ["2026-01-30", "2026-02-27", "2026-03-27"]);
});

void test("the last working day skips a weekend at the end of the month", () => {
  // 31 January and 28 February 2026 are both Saturdays, and 31 May is a Sunday.
  assert.deepEqual(dates({ frequency: "monthly", interval: 1, on: { type: "lastWorkingDay" } }, "2026-01-01", 5), ["2026-01-30", "2026-02-27", "2026-03-31", "2026-04-30", "2026-05-29"]);
});

void test("yearly keeps 29 February for leap years", () => {
  assert.deepEqual(dates({ frequency: "yearly", interval: 1, month: 2, day: 29 }, "2026-03-01", 3), ["2027-02-28", "2028-02-29", "2029-02-28"]);
});

void test("working days only moves a weekend date to Monday without repeating it", () => {
  // Saturday 10 and Sunday 11 January 2026 both move to Monday 12, which already has its own date.
  assert.deepEqual(dates({ frequency: "daily", interval: 1 }, "2026-01-08", 3, { workingDaysOnly: true }), ["2026-01-09", "2026-01-12", "2026-01-13"]);
  // The date before `after` still counts when it moves past it.
  assert.deepEqual(dates({ frequency: "monthly", interval: 1, on: { type: "day", day: 10 } }, "2026-01-01", 1, { workingDaysOnly: true, after: "2026-01-11" }), ["2026-01-12"]);
});

void test("completion mode counts from the day the card was completed", () => {
  const after = (frequency: "daily" | "weekly" | "monthly" | "yearly", interval: number, completedOn: string, workingDaysOnly = false) =>
    recurrenceDateAfterCompletion({ pattern: { frequency, interval }, workingDaysOnly }, completedOn);
  assert.equal(after("daily", 3, "2026-02-27"), "2026-03-02");
  assert.equal(after("weekly", 2, "2026-01-07"), "2026-01-21");
  assert.equal(after("monthly", 3, "2026-03-28"), "2026-06-28");
  assert.equal(after("monthly", 1, "2026-01-31"), "2026-02-28");
  assert.equal(after("yearly", 1, "2028-02-29"), "2029-02-28");
  // Friday 9 January 2026 plus one day is a Saturday.
  assert.equal(after("daily", 1, "2026-01-09", true), "2026-01-12");
});

void test("completing twice on one day never dates two cards the same", () => {
  const next = (taken: string[], workingDaysOnly = false) => recurrenceDateAfterCompletion({ pattern: { frequency: "daily", interval: 1 }, workingDaysOnly }, "2026-01-09", new Set(taken));
  assert.equal(next(["2026-01-10"]), "2026-01-11");
  // Saturday, Sunday and Monday all land on Monday, which is taken.
  assert.equal(next(["2026-01-12"], true), "2026-01-13");
});

void test("a rule ends after its count or its last date", () => {
  assert.equal(recurrenceIsOver({ type: "never" }, 500, "2099-01-01"), false);
  assert.equal(recurrenceIsOver({ type: "after", count: 2 }, 1, "2026-01-01"), false);
  assert.equal(recurrenceIsOver({ type: "after", count: 2 }, 2, "2026-01-01"), true);
  assert.equal(recurrenceIsOver({ type: "on", date: "2026-01-05" }, 0, "2026-01-05"), false);
  assert.equal(recurrenceIsOver({ type: "on", date: "2026-01-05" }, 0, "2026-01-06"), true);
});

void test("other dates keep their weekday over whole weeks and their working-day gap otherwise", () => {
  assert.equal(shiftDateWith("2026-01-08", "2026-01-12", "2026-01-26"), "2026-01-22");
  // Thursday is two working days before Monday, so it is two working days before Friday too.
  assert.equal(shiftDateWith("2026-01-08", "2026-01-12", "2026-01-30"), "2026-01-28");
  assert.equal(shiftDateWith("2026-01-13", "2026-01-12", "2026-01-30"), "2026-02-02");
  assert.equal(shiftDateWith("2026-01-12", "2026-01-12", "2026-01-30"), "2026-01-30");
  // A weekend date has no working-day gap to keep.
  assert.equal(shiftDateWith("2026-01-10", "2026-01-12", "2026-01-30"), "2026-01-28");
});

void test("07:00 stays 07:00 on both sides of a daylight-saving change", () => {
  const at = (date: string, zone: string) => wallTimeToInstant(Date.parse(`${date}T07:00:00Z`), zone).toISOString();
  assert.equal(at("2026-03-28", "Europe/London"), "2026-03-28T07:00:00.000Z");
  assert.equal(at("2026-03-29", "Europe/London"), "2026-03-29T06:00:00.000Z");
  assert.equal(at("2026-10-25", "Europe/London"), "2026-10-25T07:00:00.000Z");
  assert.equal(at("2026-04-05", "Pacific/Auckland"), "2026-04-04T19:00:00.000Z");
});
