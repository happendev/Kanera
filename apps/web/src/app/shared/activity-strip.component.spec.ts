import { describe, expect, it } from "vitest";
import { buildActivityStripCells, type ActivityStripSeries } from "./activity-strip.component";
import { addDays, localDateKey } from "./day-key.util";

function series(counts: Record<string, number>): ActivityStripSeries {
  return {
    key: "moved",
    label: "Card movement",
    noun: "move",
    counts: new Map(Object.entries(counts)),
  };
}

describe("buildActivityStripCells", () => {
  it("lays out one column per day, oldest first, ending on the end date", () => {
    const today = new Date();
    const todayKey = localDateKey(today);
    const yesterdayKey = localDateKey(addDays(today, -1));
    const cells = buildActivityStripCells(series({ [todayKey]: 8, [yesterdayKey]: 2 }), 60, today);

    expect(cells).toHaveLength(60);
    expect(cells.at(-1)!.date).toBe(todayKey);
    expect(cells.at(-2)!.date).toBe(yesterdayKey);
    expect(cells[0]!.date).toBe(localDateKey(addDays(today, -59)));
  });
});
