import { describe, expect, it } from "vitest";
import type { AgentRunUpdateRow } from "@kanera/shared/dto";
import type { WireAgentRun } from "@kanera/shared/events";
import type { AgentRunStep } from "@kanera/shared/schema";
import { blockedSinceMs, groupRunSteps, mergeRunNotes, openRuns, runDurationMs, sectionRuns, stepDurationMs, timelineSegments, timelineTicks } from "./agent-run-view";

const at = (hour: number, minute = 0) => new Date(2026, 0, 1, hour, minute).getTime();
const iso = (hour: number, minute = 0) => new Date(at(hour, minute)).toISOString();
const step = (id: string, overrides: Partial<AgentRunStep> = {}): AgentRunStep => ({ id, title: id, status: "done", agent: null, detail: null, attempts: [], ...overrides });
const run = (overrides: Partial<Record<keyof WireAgentRun, unknown>>) => ({ status: "running", startedAt: iso(9), heartbeatAt: iso(10), endedAt: null, ...overrides }) as WireAgentRun;
const note = (id: string, minute: number, status: AgentRunUpdateRow["status"] = "running"): AgentRunUpdateRow => ({ id, summary: id, status, stepId: null, createdAt: iso(9, minute) });

describe("agent run view", () => {
  it("nests subagent steps under the lead step before them, and keeps leaderless ones on their own", () => {
    const groups = groupRunSteps([step("early", { agent: "Scout" }), step("a"), step("a1", { agent: "Scout" }), step("a2", { agent: "Tester" }), step("b")]);
    expect(groups.map((group) => [group.step.id, group.subagents.map((sub) => sub.id)])).toEqual([["early", []], ["a", ["a1", "a2"]], ["b", []]]);
    expect(groupRunSteps([step("one", { agent: "Scout" }), step("two", { agent: "Tester" })]).map((group) => group.step.id)).toEqual(["one", "two"]);
  });

  it("stops a run's clock at its end, and a stalled run's at its last check-in", () => {
    const now = at(15);
    expect(runDurationMs(run({}), now)).toBe(at(15) - at(9));
    expect(runDurationMs(run({ status: "blocked" }), now)).toBe(at(15) - at(9));
    expect(runDurationMs(run({ status: "succeeded", endedAt: iso(11) }), now)).toBe(at(11) - at(9));
    expect(runDurationMs(run({ status: "stalled", endedAt: iso(12) }), now)).toBe(at(10) - at(9));
  });

  it("keeps a stalled run open until a newer run starts or the card is closed", () => {
    const ids = (statuses: WireAgentRun["status"][], closed = false) => openRuns(statuses.map((status) => run({ status })), closed).map(({ status }) => status);
    expect(ids(["stalled", "running", "succeeded"])).toEqual(["stalled", "running"]);
    expect(ids(["succeeded", "stalled"])).toEqual([]);
    expect(ids(["running", "stalled", "blocked"])).toEqual(["running", "blocked"]);
    expect(ids(["stalled", "blocked"], true)).toEqual(["blocked"]);
  });

  it("falls back to the latest finished run on the card, open or closed, and to nothing older", () => {
    const ids = (statuses: WireAgentRun["status"][], closed = false) => sectionRuns(statuses.map((status) => run({ status })), closed).map(({ status }) => status);
    expect(ids(["succeeded", "running", "failed"])).toEqual(["running"]);
    expect(ids(["succeeded", "failed"])).toEqual(["succeeded"]);
    expect(ids(["failed", "succeeded"], true)).toEqual(["failed"]);
    expect(ids(["stalled", "succeeded"], true)).toEqual([]);
    expect(ids([])).toEqual([]);
  });

  it("adds up a step's attempts without the gaps between them", () => {
    const attempts: AgentRunStep["attempts"] = [
      { startedAt: iso(9), endedAt: iso(9, 10), status: "failed" },
      { startedAt: iso(9, 30), endedAt: null, status: "running" },
    ];
    expect(stepDurationMs(step("a", { attempts }), at(9, 35))).toBe(15 * 60_000);
    expect(stepDurationMs(step("a"), at(10))).toBeNull();
  });

  it("joins loaded and live notes once each, newest first", () => {
    expect(mergeRunNotes([note("b", 2), note("a", 1)], [note("c", 3), note("b", 2)]).map((n) => n.id)).toEqual(["c", "b", "a"]);
  });

  it("counts a wait from the first of the latest blocked notes", () => {
    expect(blockedSinceMs([note("d", 9, "blocked"), note("c", 7, "blocked"), note("b", 5), note("a", 1, "blocked")])).toBe(at(9, 7));
    expect(blockedSinceMs([note("b", 5), note("a", 1, "blocked")])).toBeNull();
  });

  it("puts axis marks on round local times, however long the run", () => {
    const hourly = timelineTicks(at(9, 28), at(16, 49), 8);
    expect(hourly.map((tick) => new Date(tick).getHours())).toEqual([10, 11, 12, 13, 14, 15, 16]);
    expect(hourly.every((tick) => new Date(tick).getMinutes() === 0)).toBe(true);
    expect(timelineTicks(at(9), at(9, 4), 8).map((tick) => new Date(tick).getMinutes())).toEqual([0, 1, 2, 3, 4]);
    expect(timelineTicks(at(9), at(9) + 40 * 86_400_000, 8)).toHaveLength(8);
  });

  it("places attempts within the run and never outside it", () => {
    const attempts: AgentRunStep["attempts"] = [
      { startedAt: iso(9), endedAt: iso(10), status: "failed" },
      { startedAt: iso(12), endedAt: null, status: "running" },
      { startedAt: iso(20), endedAt: iso(21), status: "done" },
    ];
    expect(timelineSegments(step("a", { attempts }), at(9), at(13)).map(({ number, left, width }) => [number, left, width])).toEqual([[1, 0, 25], [2, 75, 25], [3, 100, 0]]);
  });
});
