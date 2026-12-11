import type { CardFeedItem } from "@kanera/shared/events";

export interface FeedRunGroup {
  runId: string;
  /** Null when the run's start row is not loaded yet (older feed page) or was never recorded. */
  startedAt: number | null;
  endedAt: number;
  /** Rows the run produced, in feed order. */
  members: CardFeedItem[];
}

export type FeedRunArrangement =
  | { item: CardFeedItem; role: "plain" }
  | { item: CardFeedItem; role: "header"; run: FeedRunGroup }
  | { item: CardFeedItem; role: "member"; runId: string; last: boolean };

interface RunWindow {
  runId: string;
  key: string;
  startedAt: number | null;
  endedAt: number;
}

const time = (value: string | Date) => new Date(value).getTime();

function payloadRunId(item: CardFeedItem): string | null {
  if (item.type !== "activity") return null;
  const runId = (item.data.payload as Record<string, unknown>)["runId"];
  return typeof runId === "string" ? runId : null;
}

/**
 * Who wrote a row, as far as run grouping cares. Only agent and API-key writes can belong to a
 * run: a person's own edits during a run stay in the main feed. The agent acts for a person, so
 * the person is part of the key; two agents with the same name working for different people never
 * share a run.
 */
function writerKey(item: CardFeedItem): string | null {
  if (item.type === "comment") {
    const c = item.data;
    if (c.authorKind === "agent") return `agent|${c.authorId}|${c.agentName ?? ""}`;
    if (c.authorKind === "apiKey" && c.apiKeyId) return `apiKey|${c.apiKeyId}`;
    return null;
  }
  const a = item.data;
  if (a.actorKind === "agent") return `agent|${a.actorId ?? ""}|${a.agentName ?? ""}`;
  if (a.actorKind === "apiKey" && a.apiKeyId) return `apiKey|${a.apiKeyId}`;
  return null;
}

function findWindow(windows: readonly RunWindow[], item: CardFeedItem): RunWindow | undefined {
  const key = writerKey(item);
  if (!key) return undefined;
  const t = time(item.data.createdAt);
  return windows.find((w) => w.key === key && t <= w.endedAt && (w.startedAt === null || t >= w.startedAt));
}

/**
 * Folds the rows an agent run produced under that run's outcome row.
 *
 * Activity rows do not carry a run id. A run's start and end rows do (payload.runId), and they are
 * recorded with the same attribution as everything else the agent writes in that session, so a
 * row belongs to a run when the same writer produced it between the run's start and end. Only
 * ended runs group: while a run is live the run block above the fields already shows it, and the
 * feed stays flat until the outcome row arrives.
 *
 * A row matching two windows (the same agent running twice at once for the same person on one
 * card) goes to the run that ended first. With no start row loaded, the window reaches back
 * without limit, so older rows fold in as more pages load.
 *
 * `all` must include rows the feed hides (agentRun:started), since start times come from them.
 * Progress notes (agentRun:progress) carry their run id and join that run directly.
 *
 * Card moves never join a run. A run starts collapsed, and a card changing list is the one change a
 * person following the card must always see, whoever made it; the move stays in the main feed at
 * its own time.
 */
export function arrangeFeedRuns(visible: readonly CardFeedItem[], all: readonly CardFeedItem[]): FeedRunArrangement[] {
  const startRows = new Map<string, CardFeedItem>();
  const endRows = new Map<string, CardFeedItem>();
  for (const item of all) {
    if (item.type !== "activity") continue;
    const runId = payloadRunId(item);
    if (!runId) continue;
    if (item.data.action === "agentRun:started") startRows.set(runId, item);
    else if (item.data.action === "agentRun:ended") endRows.set(runId, item);
  }

  const visibleIds = new Set(visible.map((item) => `${item.type}:${item.data.id}`));
  const windows: RunWindow[] = [];
  for (const [runId, end] of endRows) {
    if (!visibleIds.has(`activity:${end.data.id}`)) continue;
    const start = startRows.get(runId);
    // A stalled run's end row is recorded by the system, so the start row identifies the writer.
    const key = (start && writerKey(start)) ?? writerKey(end);
    if (!key) continue;
    windows.push({ runId, key, startedAt: start ? time(start.data.createdAt) : null, endedAt: time(end.data.createdAt) });
  }
  if (!windows.length) return visible.map((item) => ({ item, role: "plain" }));
  windows.sort((a, b) => a.endedAt - b.endedAt);

  const members = new Map<string, CardFeedItem[]>();
  const memberOf = new Map<CardFeedItem, string>();
  const windowById = new Map(windows.map((w) => [w.runId, w]));
  for (const item of visible) {
    const ownRunId = payloadRunId(item);
    if (ownRunId && item.type === "activity" && item.data.action !== "agentRun:progress") continue;
    if (item.type === "activity" && item.data.action === "moved") continue;
    // Progress notes name their run, so they need no time matching.
    const run = ownRunId ? windowById.get(ownRunId) : findWindow(windows, item);
    if (!run) continue;
    memberOf.set(item, run.runId);
    members.set(run.runId, [...(members.get(run.runId) ?? []), item]);
  }

  const arranged: FeedRunArrangement[] = [];
  for (const item of visible) {
    if (memberOf.has(item)) continue;
    const runId = payloadRunId(item);
    const window = runId && item.type === "activity" && item.data.action === "agentRun:ended" ? windowById.get(runId) : undefined;
    if (!window) {
      arranged.push({ item, role: "plain" });
      continue;
    }
    const runMembers = members.get(window.runId) ?? [];
    arranged.push({ item, role: "header", run: { runId: window.runId, startedAt: window.startedAt, endedAt: window.endedAt, members: runMembers } });
    runMembers.forEach((member, index) => {
      arranged.push({ item: member, role: "member", runId: window.runId, last: index === runMembers.length - 1 });
    });
  }
  return arranged;
}

export type FoldSegment<T> = { kind: "single"; item: T } | { kind: "fold"; items: T[] };

/**
 * Folds back-to-back items that share a fold key into one segment, keeping feed order.
 *
 * A person adding five checklists in a row leaves five near-identical rows that push the comments
 * out of view; the feed shows them as one "added 5 checklists" row instead. Only consecutive items
 * fold: anything in between (a comment, another person's change) ends the run, so the feed never
 * reorders history. A null key never folds, and runs shorter than `minSize` stay as single rows,
 * because folding two rows saves nothing.
 */
export function foldRepeats<T>(items: readonly T[], keyOf: (item: T) => string | null, minSize = 3): FoldSegment<T>[] {
  const segments: FoldSegment<T>[] = [];
  let run: T[] = [];
  let runKey: string | null = null;
  const flush = () => {
    if (run.length >= minSize) segments.push({ kind: "fold", items: run });
    else for (const item of run) segments.push({ kind: "single", item });
    run = [];
    runKey = null;
  };
  for (const item of items) {
    const key = keyOf(item);
    if (key === null) {
      flush();
      segments.push({ kind: "single", item });
      continue;
    }
    if (key !== runKey) flush();
    run.push(item);
    runKey = key;
  }
  flush();
  return segments;
}
