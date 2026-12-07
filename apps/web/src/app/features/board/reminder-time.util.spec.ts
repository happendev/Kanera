import { describe, expect, it } from "vitest";
import { parseTimeInput, stepTime } from "./reminder-time.util";

describe("parseTimeInput", () => {
  it.each([
    ["1430", 14 * 60 + 30],
    ["9am", 9 * 60],
    ["2.30p", 14 * 60 + 30],
    ["12am", 0],
  ])("reads %s", (text, minutes) => {
    expect(parseTimeInput(text)).toBe(minutes);
  });

  it.each(["24:00", "9:60", "13pm"])("rejects %s", (text) => {
    expect(parseTimeInput(text)).toBeNull();
  });
});

describe("stepTime", () => {
  it("wraps around midnight", () => {
    expect(stepTime(23 * 60 + 50, 1)).toBe(0);
    expect(stepTime(5, -1)).toBe(0);
    expect(stepTime(0, -1)).toBe(23 * 60 + 45);
  });
});
