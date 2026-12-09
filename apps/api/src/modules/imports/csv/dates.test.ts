import assert from "node:assert/strict";
import { test } from "node:test";
import { inferDateOrder, parseCsvDate, toInstant, toLocalDate } from "./dates.js";

void test("parseCsvDate accepts ISO, named, Jira, numeric, and Excel dates", () => {
  assert.equal(toLocalDate(parseCsvDate("2025-01-01", "dmy")!, "UTC"), "2025-01-01");
  assert.equal(toLocalDate(parseCsvDate("2025/01/01", "dmy")!, "UTC"), "2025-01-01");
  assert.equal(toLocalDate(parseCsvDate("1 Jan 2025", "dmy")!, "UTC"), "2025-01-01");
  assert.equal(toLocalDate(parseCsvDate("Jan 1, 2025", "mdy")!, "UTC"), "2025-01-01");
  assert.equal(parseCsvDate("01/Jan/25 1:30 pm", "dmy")?.hour, 13);
  assert.equal(toLocalDate(parseCsvDate("45658", "dmy")!, "UTC"), "2025-01-01");
  assert.equal(parseCsvDate("1/1/70", "dmy")?.year, 1970);
  assert.equal(parseCsvDate("1/1/69", "dmy")?.year, 2069);
});

void test("inferDateOrder identifies dmy, mdy, and ambiguous columns", () => {
  assert.deepEqual(inferDateOrder(["31/01/2025"]), { order: "dmy", ambiguous: false });
  assert.deepEqual(inferDateOrder(["01/31/2025"]), { order: "mdy", ambiguous: false });
  assert.deepEqual(inferDateOrder(["01/02/2025"]), { order: "dmy", ambiguous: true });
});

void test("offset ISO instants use the selected timezone for the local day", () => {
  const parsed = parseCsvDate("2025-01-01T23:30:00Z", "dmy")!;
  assert.equal(toLocalDate(parsed, "Pacific/Auckland"), "2025-01-02");
});

void test("date-only timestamps resolve at noon in the selected timezone", () => {
  assert.equal(toInstant(parseCsvDate("2025-01-01", "dmy")!, "Pacific/Auckland").toISOString(), "2024-12-31T23:00:00.000Z");
});

void test("parseCsvDate maps every month name, in either order", () => {
  const names = ["Jan", "February", "Mar", "April", "May", "June", "Jul", "August", "Sept", "October", "Nov", "December"];
  names.forEach((name, index) => {
    assert.equal(parseCsvDate(`5 ${name} 2025`, "dmy")?.month, index + 1, name);
    assert.equal(parseCsvDate(`${name} 5, 2025`, "mdy")?.month, index + 1, name);
  });
  assert.equal(parseCsvDate("5 Foo 2025", "dmy"), null);
});

void test("parseCsvDate rejects dates that do not exist instead of rolling them over", () => {
  for (const raw of ["2025-02-29", "2025-02-30", "31/04/2025", "2025/13/01", "31 Feb 2025", "Feb 30, 2025", "2025-01-01T24:00"]) {
    assert.equal(parseCsvDate(raw, "dmy"), null, raw);
  }
  assert.equal(parseCsvDate("2024-02-29", "dmy")?.day, 29);
});

void test("parseCsvDate converts 12-hour times at the noon and midnight boundaries", () => {
  assert.equal(parseCsvDate("2025-01-01 12:15 pm", "dmy")?.hour, 12);
  assert.equal(parseCsvDate("2025-01-01 12:15 am", "dmy")?.hour, 0);
  assert.equal(parseCsvDate("2025-01-01 11:59 pm", "dmy")?.hour, 23);
  assert.equal(parseCsvDate("2025-01-01 1:00 am", "dmy")?.hour, 1);
});

void test("parseCsvDate records whether the value carried a time", () => {
  assert.equal(parseCsvDate("2025-01-01", "dmy")?.hasTime, false);
  assert.equal(parseCsvDate("2025-01-01 09:30", "dmy")?.hasTime, true);
  assert.equal(parseCsvDate("5 Jan 2025", "dmy")?.hasTime, false);
  assert.equal(parseCsvDate("5 Jan 2025 9:30", "dmy")?.hasTime, true);
});
