import assert from "node:assert/strict";
import test from "node:test";
import { cardRecurrencePattern } from "@kanera/shared/dto";
import { parseRepeatPhrase } from "./repeat-phrases.js";

void test("repeat phrases become the pattern a person means", () => {
  const weekly = (interval: number, ...weekdays: number[]) => ({ frequency: "weekly", interval, weekdays });
  const monthly = (interval: number, on: object) => ({ frequency: "monthly", interval, on });
  const cases: Array<[string, object]> = [
    ["daily", { frequency: "daily", interval: 1 }],
    ["Every 3 days", { frequency: "daily", interval: 3 }],
    ["every other day", { frequency: "daily", interval: 2 }],
    ["weekdays", weekly(1, 1, 2, 3, 4, 5)],
    ["every working day", weekly(1, 1, 2, 3, 4, 5)],
    ["every weekend", weekly(1, 0, 6)],
    ["every friday", weekly(1, 5)],
    ["each sunday", weekly(1, 0)],
    ["every tues, thurs", weekly(1, 2, 4)],
    ["every business day", weekly(1, 1, 2, 3, 4, 5)],
    ["every other Friday", weekly(2, 5)],
    ["every 3 fridays", weekly(3, 5)],
    ["every Mon, Wed & Fri", weekly(1, 1, 3, 5)],
    ["weekly on thursdays and tuesdays", weekly(1, 2, 4)],
    ["fortnightly on monday", weekly(2, 1)],
    ["every 2 weeks on tue", weekly(2, 2)],
    ["monthly on the 15th", monthly(1, { type: "day", day: 15 })],
    ["monthly on the 1st", monthly(1, { type: "day", day: 1 })],
    ["monthly on the 31st", monthly(1, { type: "day", day: 31 })],
    ["15th of every month", monthly(1, { type: "day", day: 15 })],
    ["every month on the last day", monthly(1, { type: "day", day: 31 })],
    ["last working day of the month", monthly(1, { type: "lastWorkingDay" })],
    ["every 2 months on the first monday", monthly(2, { type: "weekday", week: 1, weekday: 1 })],
    ["every month on day 7", monthly(1, { type: "day", day: 7 })],
    ["2nd tues of each month", monthly(1, { type: "weekday", week: 2, weekday: 2 })],
    ["third wed of the month", monthly(1, { type: "weekday", week: 3, weekday: 3 })],
    ["4th thursday in the month", monthly(1, { type: "weekday", week: 4, weekday: 4 })],
    ["last weekday of the month", monthly(1, { type: "lastWorkingDay" })],
    ["last friday of the month", monthly(1, { type: "weekday", week: -1, weekday: 5 })],
    ["yearly on 15 march", { frequency: "yearly", interval: 1, month: 3, day: 15 }],
    ["every 2 years on october 1st", { frequency: "yearly", interval: 2, month: 10, day: 1 }],
  ];
  for (const [phrase, expected] of cases) {
    const parsed = parseRepeatPhrase(phrase);
    assert.equal(parsed?.needsAnchor, false, phrase);
    // Parsed by the API's own schema too, so a phrase can never produce a body the API refuses.
    assert.deepEqual(cardRecurrencePattern.parse(parsed.pattern("")), expected, phrase);
  }
});

void test("a phrase without a day takes it from the card's date", () => {
  // 2026-10-09 is a Friday.
  const cases: Array<[string, object]> = [
    ["weekly", { frequency: "weekly", interval: 1, weekdays: [5] }],
    ["every 2 weeks", { frequency: "weekly", interval: 2, weekdays: [5] }],
    ["quarterly", { frequency: "monthly", interval: 3, on: { type: "day", day: 9 } }],
    ["annually", { frequency: "yearly", interval: 1, month: 10, day: 9 }],
  ];
  for (const [phrase, expected] of cases) {
    const parsed = parseRepeatPhrase(phrase);
    assert.equal(parsed?.needsAnchor, true, phrase);
    assert.deepEqual(parsed.pattern("2026-10-09"), expected, phrase);
  }
});

void test("only a phrase without a day can count from completion", () => {
  const every = (phrase: string) => parseRepeatPhrase(phrase)?.every;
  assert.deepEqual(every("every 3 days"), { frequency: "daily", interval: 3 });
  assert.deepEqual(every("fortnightly"), { frequency: "weekly", interval: 2 });
  assert.deepEqual(every("quarterly"), { frequency: "monthly", interval: 3 });
  assert.deepEqual(every("every 2 years"), { frequency: "yearly", interval: 2 });
  for (const phrase of ["every friday", "weekdays", "monthly on the 15th", "last working day of the month", "yearly on 15 march"]) assert.equal(every(phrase), null, phrase);
});

void test("ambiguous and unreadable phrases are refused", () => {
  for (const phrase of ["every second friday", "biweekly", "friday", "every", "every 0 days", "every 100 days", "every day at 9", "monthly on the 32nd", "every month on fri", "last friday of march", "yearly on friday", "now and then", "",
    // Words left over mean the phrase said more than the rule would do.
    "every weekday evening", "every long weekend", "every weekend morning", "every 2 days or so", "every and", "perhaps daily", "not every friday",
    "last weekday morning of the month", "second last working day of the month", "15th or 16th of the month", "around 15 of the month", "first friday morning of the month", "0th of the month",
    "yearly on 15 march or so", "yearly on around 15 march", "yearly on march 15 2027", "yearly on sunny march 15"]) {
    assert.equal(parseRepeatPhrase(phrase), undefined, phrase);
  }
});
