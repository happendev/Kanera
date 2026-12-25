import { describe, expect, it } from "vitest";
import type { CardFeedItem } from "@kanera/shared/events";
import { arrangeFeedRuns, foldRepeats } from "./card-feed-runs";

const PERSON = "00000000-0000-0000-0000-000000000001";
let seq = 0;

function activity(minute: number, action: string, attribution: { kind: "user" | "agent" | "system"; agent?: string; actorId?: string }, payload: Record<string, unknown> = {}): CardFeedItem {
  return {
    type: "activity",
    data: {
      id: `a${++seq}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 9, minute)),
      action,
      actorKind: attribution.kind,
      actorId: attribution.kind === "system" ? null : (attribution.actorId ?? PERSON),
      agentName: attribution.agent ?? null,
      apiKeyId: null,
      payload,
    },
  } as unknown as CardFeedItem;
}

function agentComment(minute: number, agent: string): CardFeedItem {
  return {
    type: "comment",
    data: { id: `c${++seq}`, createdAt: new Date(Date.UTC(2026, 0, 1, 9, minute)), authorKind: "agent", authorId: PERSON, agentName: agent, apiKeyId: null },
  } as unknown as CardFeedItem;
}

const claude = { kind: "agent" as const, agent: "Claude" };
const newestFirst = (items: CardFeedItem[]) => [...items].reverse();
const shape = (items: CardFeedItem[], visible = items.filter((i) => i.type === "comment" || i.data.action !== "agentRun:started")) =>
  arrangeFeedRuns(newestFirst(visible), newestFirst(items)).map((row) => `${row.role}:${row.item.data.id}`);

describe("arrangeFeedRuns", () => {
  it("folds the agent's rows between start and end under the outcome row, newest first", () => {
    seq = 0;
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      activity(1, "updated", claude), // a2
      agentComment(2, "Claude"), // c3
      activity(3, "agentRun:ended", claude, { runId: "r1" }), // a4
    ];
    // The comment is the agent talking to people, so a folded run must not hide it.
    expect(shape(items)).toEqual(["header:a4", "plain:c3"]);
  });

  it("keeps a person's own edits during the run and the agent's later writes in the main feed", () => {
    seq = 0;
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      activity(1, "updated", { kind: "user" }), // a2: the person, not the agent
      activity(2, "updated", claude), // a3
      activity(3, "agentRun:ended", claude, { runId: "r1" }), // a4
      activity(4, "moved", claude), // a5: after the run ended
    ];
    expect(shape(items)).toEqual(["plain:a5", "header:a4", "plain:a2"]);
  });

  it("keeps the agent's card moves in the main feed, so a collapsed run never hides them", () => {
    seq = 0;
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      activity(1, "updated", claude), // a2
      activity(2, "moved", claude, { fromListId: "l1", toListId: "l2" }), // a3
      activity(3, "agentRun:ended", claude, { runId: "r1" }), // a4
    ];
    expect(shape(items)).toEqual(["header:a4", "plain:a3"]);
  });

  it("does not mix two agents' runs that overlap in time", () => {
    seq = 0;
    const codex = { kind: "agent" as const, agent: "Codex" };
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      activity(1, "agentRun:started", codex, { runId: "r2" }), // a2
      activity(2, "updated", claude), // a3
      activity(3, "updated", codex), // a4
      activity(4, "agentRun:ended", codex, { runId: "r2" }), // a5
      activity(5, "agentRun:ended", claude, { runId: "r1" }), // a6
    ];
    expect(shape(items)).toEqual(["header:a6", "header:a5"]);
  });

  it("groups a stalled run, whose end row the system recorded, by its start row's writer", () => {
    seq = 0;
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      activity(1, "updated", claude), // a2
      activity(20, "agentRun:ended", { kind: "system" }, { runId: "r1", status: "stalled" }), // a3
    ];
    expect(shape(items)).toEqual(["header:a3"]);
  });

  it("shows a live run as one row at its newest note, and leaves its other rows in the feed", () => {
    seq = 0;
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      activity(1, "agentRun:progress", claude, { runId: "r1", summary: "One" }), // a2
      activity(2, "updated", claude), // a3
      activity(3, "agentRun:progress", claude, { runId: "r1", summary: "Two" }), // a4
      activity(4, "agentRun:progress", claude, { runId: "r1", summary: "Three" }), // a5
    ];
    expect(shape(items)).toEqual(["header:a5", "plain:a3"]);
    const [header] = arrangeFeedRuns(newestFirst(items.slice(1)), newestFirst(items));
    expect(header?.role === "header" && header.run).toMatchObject({ runId: "r1", startedAt: Date.UTC(2026, 0, 1, 9, 0), endedAt: null });
  });

  it("leaves rows flat when the outcome row is filtered out of view", () => {
    seq = 0;
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      agentComment(1, "Claude"), // c2
      activity(2, "agentRun:ended", claude, { runId: "r1" }), // a3
    ];
    const commentsOnly = items.filter((item) => item.type === "comment");
    expect(shape(items, commentsOnly)).toEqual(["plain:c2"]);
  });

  it("folds progress notes into their own run by run id, even when another run of the same agent overlaps", () => {
    seq = 0;
    const items = [
      activity(0, "agentRun:started", claude, { runId: "r1" }), // a1
      activity(1, "agentRun:started", claude, { runId: "r2" }), // a2
      activity(2, "agentRun:progress", claude, { runId: "r2", summary: "Ran the tests" }), // a3
      activity(3, "agentRun:ended", claude, { runId: "r1" }), // a4
      activity(4, "agentRun:ended", claude, { runId: "r2" }), // a5
    ];
    expect(shape(items)).toEqual(["header:a5", "header:a4"]);
  });

  it("stands a run reported under a person's own sign-in on its named rows alone", () => {
    seq = 0;
    const person = { kind: "user" as const };
    const items = [
      activity(0, "agentRun:started", person, { runId: "r1" }), // a1
      activity(1, "agentRun:progress", person, { runId: "r1", summary: "One" }), // a2
      activity(2, "updated", person), // a3: may be the person's own edit
      activity(3, "agentRun:ended", person, { runId: "r1" }), // a4
    ];
    expect(shape(items)).toEqual(["header:a4", "plain:a3"]);
  });
});

describe("foldRepeats", () => {
  const keyOf = (value: string) => (value === "-" ? null : value);
  const shape = (values: string[], minSize = 3) =>
    foldRepeats(values, keyOf, minSize).map((segment) => (segment.kind === "fold" ? `fold(${segment.items.join("")})` : segment.item));

  it("folds a run of at least minSize consecutive items with the same key", () => {
    expect(shape(["a", "a", "a", "b"])).toEqual(["fold(aaa)", "b"]);
  });

  it("leaves runs shorter than minSize as single rows", () => {
    expect(shape(["a", "a", "b", "b", "b"])).toEqual(["a", "a", "fold(bbb)"]);
  });

  it("never folds across an item in between, so history keeps its order", () => {
    expect(shape(["a", "a", "b", "a", "a"])).toEqual(["a", "a", "b", "a", "a"]);
    expect(shape(["a", "a", "-", "a", "a"], 2)).toEqual(["fold(aa)", "-", "fold(aa)"]);
  });

  it("never folds items without a key", () => {
    expect(shape(["-", "-", "-"])).toEqual(["-", "-", "-"]);
  });
});
