import { describe, expect, it } from "vitest";
import { buildProfileActivityGrid } from "./profile-activity-grid";

// Whether the weekend rows show depends on which weekdays fall in the window, and so on the real
// clock in E2E. These pin `today` (Wednesday 16 Dec 2026) so the rule is checked on fixed dates.
const TODAY = "2026-12-16";

describe("buildProfileActivityGrid weekend rows", () => {
  it("drops Saturday and Sunday when no weekend day in the window has work", () => {
    const grid = buildProfileActivityGrid(new Map([["2026-12-14", 2], ["2026-12-04", 1]]), TODAY, 4);
    expect(grid.days).toBe(5);
    expect(grid.weeks.every((week) => week.length === 5)).toBe(true);
    expect(grid.weeks.at(-1)!.map((cell) => cell.date)).toEqual([
      "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18",
    ]);
    expect(grid.total).toBe(3);
  });

  it("keeps all seven rows when one weekend day in the window has work", () => {
    const grid = buildProfileActivityGrid(new Map([["2026-12-06", 1]]), TODAY, 4);
    expect(grid.days).toBe(7);
    expect(grid.weeks.every((week) => week.length === 7)).toBe(true);
  });

  it("ignores weekend work that falls outside the shown weeks", () => {
    // 15 Nov is a Sunday five weeks back: in a 6-week window, not in a 4-week one.
    const counts = new Map([["2026-11-15", 3]]);
    expect(buildProfileActivityGrid(counts, TODAY, 4).days).toBe(5);
    expect(buildProfileActivityGrid(counts, TODAY, 6).days).toBe(7);
  });
});
