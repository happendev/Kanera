import { describe, expect, it } from "vitest";
import { dayNumber } from "@kanera/shared/schedule";
import type { AnyCard, AnyList } from "../table-view/table-view.types";
import { buildTimelineRows, dayAt, mondayOf, RANGE_GROW_MIN_DAYS, rangeGrowth, scaleTimelineRows, timelineHeader, timelineRange, weekendBands, xOf, type HeaderCell } from "./timeline-layout";

/** Zoom at the day scale, in pixels per day. */
const DAY_PX = 40;
const WEEK_PX = 16;

/**
 * Failure modes, each a pure arithmetic edge the E2E test cannot enumerate:
 * - the scale leaves out today or a bar, so a card has no place to draw;
 * - a pixel maps back to a different day than the one it was drawn at (a drop lands a day off);
 * - cards with no dates mix into a list group instead of the trailing Unscheduled group;
 * - a collapsed group still emits its rows, or a card in two assignee groups is drawn once;
 * - a header or weekend band windowed to the viewport lands at a different x than the whole scale
 *   draws it, or leaves a gap at the viewport's edge;
 * - panning near an edge does not grow the scale, or grows it off a Monday.
 */

const TODAY = "2026-10-21"; // A Wednesday.

function card(id: string, overrides: Partial<AnyCard> = {}): AnyCard {
  return {
    id,
    workspaceId: "ws",
    organisationKey: "ORG",
    number: 1,
    key: `ORG-${id}`,
    listId: "list-a",
    boardId: "board",
    title: id,
    position: "1",
    dueDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    startDateLocalDate: null,
    completedAt: null,
    archivedAt: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    coverAttachmentId: null,
    ...overrides,
  } as AnyCard;
}

const lists: AnyList[] = [
  { id: "list-a", name: "Backlog", icon: "list", color: "blue", position: "1" } as AnyList,
  { id: "list-b", name: "Doing", icon: "run", color: "green", position: "2" } as AnyList,
];

function context(overrides: Partial<Parameters<typeof buildTimelineRows>[4]> = {}): Parameters<typeof buildTimelineRows>[4] {
  return {
    lists,
    labelsByCard: new Map(),
    assigneesByCard: new Map(),
    collapsedGroupKeys: new Set(),
    labels: { unassigned: "Unassigned", noLabel: "No label", allCards: "All cards", unscheduled: "Unscheduled" },
    ...overrides,
  };
}

describe("timelineRange", () => {
  it("starts on a Monday and covers today and every bar", () => {
    const range = timelineRange([{ start: "2026-12-01", end: "2026-12-10" }], TODAY);
    expect(range.startDay).toBe(mondayOf(range.startDay));
    expect((range.endDay - range.startDay + 1) % 7).toBe(0);
    expect(range.startDay).toBeLessThanOrEqual(dayNumber(TODAY));
    expect(range.endDay).toBeGreaterThanOrEqual(dayNumber("2026-12-10"));
  });

  it("maps a pixel back to the day it was drawn at", () => {
    const range = timelineRange([], TODAY);
    const day = dayNumber("2026-10-28");
    const x = xOf(day, range, DAY_PX);
    expect(dayAt(x, range, DAY_PX)).toBe(day);
    expect(dayAt(x + DAY_PX - 1, range, DAY_PX)).toBe(day);
    expect(dayAt(x + DAY_PX, range, DAY_PX)).toBe(day + 1);
    expect(dayAt(-500, range, DAY_PX)).toBe(range.startDay);
  });
});

describe("buildTimelineRows", () => {
  const dated = card("a", { startDateLocalDate: "2026-10-19", dueDateLocalDate: "2026-10-23" });
  const later = card("b", { listId: "list-b", startDateLocalDate: "2026-10-26", dueDateLocalDate: "2026-10-30", position: "2" });
  const undated = card("c", { position: "3" });
  const range = timelineRange([{ start: "2026-10-19", end: "2026-10-30" }], TODAY);

  it("groups dated cards by list and sends undated ones to a trailing Unscheduled group", () => {
    const rows = buildTimelineRows([undated, later, dated], "list", range, WEEK_PX, context());
    expect(rows.map((row) => row.id)).toEqual(["group:list:list-a", "list:list-a/a", "group:list:list-b", "list:list-b/b", "group:unscheduled", "unscheduled/c"]);
    const unscheduled = rows.find((row) => row.kind === "card" && row.card.id === "c");
    expect(unscheduled?.kind === "card" && unscheduled.bar).toBeNull();
  });

  it("spans a group over all its bars and hides rows of a collapsed group", () => {
    const sameList = card("d", { startDateLocalDate: "2026-11-02", dueDateLocalDate: "2026-11-06" });
    const rows = buildTimelineRows([dated, sameList], "list", range, WEEK_PX, context({ collapsedGroupKeys: new Set(["list:list-a"]) }));
    expect(rows).toHaveLength(1);
    const group = rows[0];
    expect(group?.kind === "group" && group.span).toEqual({ start: "2026-10-19", end: "2026-11-06" });
    expect(group?.kind === "group" && group.collapsed).toBe(true);
  });

  it("draws a card with two assignees in both of their groups", () => {
    const assignees = new Map([["a", [
      { userId: "u1", displayName: "Ada", avatarUrl: null },
      { userId: "u2", displayName: "Ben", avatarUrl: null },
    ]]]);
    const rows = buildTimelineRows([dated], "assignee", range, WEEK_PX, context({ assigneesByCard: assignees as never }));
    expect(rows.filter((row) => row.kind === "card")).toHaveLength(2);
    expect(rows.filter((row) => row.kind === "group").map((row) => row.kind === "group" && row.label)).toEqual(["Ada", "Ben"]);
  });
});

describe("windowed header and bands", () => {
  // A year of scale, as panning grows it; the viewport sees a few weeks in the middle.
  const range = { startDay: mondayOf(dayNumber("2026-01-05")), endDay: mondayOf(dayNumber("2026-12-28")) + 6 };
  const visible = { from: dayNumber("2026-06-10"), to: dayNumber("2026-07-20") };
  const covers = (cells: readonly HeaderCell[], px: number) => {
    const fromX = xOf(visible.from, range, px);
    const toX = xOf(visible.to + 1, range, px);
    expect(cells[0]!.x).toBeLessThanOrEqual(fromX);
    expect(cells.at(-1)!.x + cells.at(-1)!.width).toBeGreaterThanOrEqual(toX);
    for (let index = 1; index < cells.length; index++) expect(cells[index]!.x).toBe(cells[index - 1]!.x + cells[index - 1]!.width);
  };

  it.each([["day", DAY_PX], ["week", WEEK_PX], ["month", 3]])("draws the %s scale's cells where the whole scale does, without gaps", (_, px) => {
    const whole = timelineHeader(range, px, TODAY);
    const windowed = timelineHeader(range, px, TODAY, visible);
    expect(windowed.minor.length).toBeLessThan(whole.minor.length);
    for (const tier of ["major", "minor"] as const) {
      const byKey = new Map(whole[tier].map((cell) => [cell.key, cell]));
      for (const cell of windowed[tier]) expect(cell).toEqual(byKey.get(cell.key));
      covers(windowed[tier], px);
    }
  });

  it("never draws past either end of the scale, whatever the window asks for", () => {
    const wide = { from: range.startDay - 90, to: range.endDay + 90 };
    for (const px of [DAY_PX, WEEK_PX, 3]) expect(timelineHeader(range, px, TODAY, wide)).toEqual(timelineHeader(range, px, TODAY));
    expect(weekendBands(range, DAY_PX, wide)).toEqual(weekendBands(range, DAY_PX));
  });

  it("draws the month, year and weekend that begin on the window's last day", () => {
    const july = dayNumber("2026-07-01");
    expect(timelineHeader(range, DAY_PX, TODAY, { from: visible.from, to: july }).major.at(-1)?.key).toBe("2026-07");
    expect(timelineHeader(range, 3, TODAY, { from: visible.from, to: july }).minor.at(-1)?.key).toBe("2026-07");
    const saturday = dayNumber("2026-06-13");
    expect(weekendBands(range, DAY_PX, { from: visible.from, to: saturday }).at(-1)?.x).toBe(xOf(saturday, range, DAY_PX));
    const twoYears = { startDay: range.startDay, endDay: mondayOf(dayNumber("2027-06-28")) + 6 };
    const newYear = dayNumber("2027-01-01");
    expect(timelineHeader(twoYears, 3, TODAY, { from: visible.from, to: newYear }).major.at(-1)?.key).toBe("2027");
  });

  it("starts a year cell at its 1 January when the window opens later that year", () => {
    const twoYears = { startDay: range.startDay, endDay: mondayOf(dayNumber("2027-12-27")) + 6 };
    const year = timelineHeader(twoYears, 3, TODAY, { from: dayNumber("2027-06-10"), to: dayNumber("2027-07-20") }).major;
    expect(year.map((cell) => cell.key)).toEqual(["2027"]);
    expect(year[0]!.x).toBe(xOf(dayNumber("2027-01-01"), twoYears, 3));
  });

  it("keeps a month cell whole when the window starts inside it", () => {
    const june = timelineHeader(range, DAY_PX, TODAY, visible).major[0]!;
    expect(june.key).toBe("2026-06");
    expect(june.x).toBe(xOf(dayNumber("2026-06-01"), range, DAY_PX));
  });

  it("only bands the weekends in the window", () => {
    const bands = weekendBands(range, DAY_PX, visible);
    expect(bands.length).toBeGreaterThan(0);
    expect(bands.length).toBeLessThan(weekendBands(range, DAY_PX).length);
    for (const band of bands) {
      expect(band.x).toBeGreaterThanOrEqual(xOf(visible.from, range, DAY_PX));
      expect(band.x).toBeLessThanOrEqual(xOf(visible.to, range, DAY_PX));
    }
  });
});

describe("rangeGrowth", () => {
  const view = { chartViewport: 1000, chartWidth: 10_000 };

  it("grows only the edge the viewport is within one viewport of", () => {
    expect(rangeGrowth({ ...view, scrollLeft: 5000 }, WEEK_PX)).toEqual({ before: 0, after: 0 });
    expect(rangeGrowth({ ...view, scrollLeft: 999 }, WEEK_PX).after).toBe(0);
    expect(rangeGrowth({ ...view, scrollLeft: 999 }, WEEK_PX).before).toBeGreaterThan(0);
    expect(rangeGrowth({ ...view, scrollLeft: 1000 }, WEEK_PX).before).toBe(0);
    expect(rangeGrowth({ ...view, scrollLeft: 8000 }, WEEK_PX).after).toBe(0);
    expect(rangeGrowth({ ...view, scrollLeft: 8001 }, WEEK_PX).after).toBeGreaterThan(0);
  });

  it("grows by whole weeks covering two viewports, and at least four weeks", () => {
    const { before } = rangeGrowth({ ...view, scrollLeft: 0 }, WEEK_PX);
    expect(before % 7).toBe(0);
    expect(before * WEEK_PX).toBeGreaterThanOrEqual(2 * view.chartViewport);
    expect(before * WEEK_PX).toBeLessThan(2 * view.chartViewport + 7 * WEEK_PX);
    expect(rangeGrowth({ ...view, scrollLeft: 0 }, 80).before).toBe(RANGE_GROW_MIN_DAYS);
  });

  it("does nothing before the chart has a width", () => {
    expect(rangeGrowth({ chartViewport: 0, chartWidth: 0, scrollLeft: 0 }, WEEK_PX)).toEqual({ before: 0, after: 0 });
  });
});

describe("scaleTimelineRows", () => {
  it("shifts rows right by the days the scale grew earlier", () => {
    const range = timelineRange([{ start: "2026-10-19", end: "2026-10-23" }], TODAY);
    const rows = buildTimelineRows([card("a", { startDateLocalDate: "2026-10-19", dueDateLocalDate: "2026-10-23" })], "none", range, 1, context());
    const grown = { ...range, startDay: range.startDay - 14 };
    const [row] = scaleTimelineRows(rows, WEEK_PX, 14);
    expect(row?.x).toBe(xOf(dayNumber("2026-10-19"), grown, WEEK_PX));
    expect(row?.width).toBe(5 * WEEK_PX);
  });

  it("leaves an undated row without a place however far the scale grew", () => {
    const range = timelineRange([], TODAY);
    const rows = buildTimelineRows([card("u")], "list", range, 1, context());
    const undated = scaleTimelineRows(rows, WEEK_PX, 14).find((row) => row.kind === "card");
    expect(undated?.x).toBeNull();
    expect(undated?.width).toBeNull();
  });
});
