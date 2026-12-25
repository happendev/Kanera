import type { CardFeedItem } from "@kanera/shared/events";

export interface FeedRunGroup {
  runId: string;
  /** Null when the run's start row is not loaded yet (older feed page) or was never recorded. */
  startedAt: number | null;
  /** Null while the run is live. */
  endedAt: number | null;
}

export type FeedRunArrangement =
  | { item: CardFeedItem; role: "plain" }
  | { item: CardFeedItem; role: "header"; run: FeedRunGroup };

interface RunWindow {
  runId: string;
  /** Null when the writer is unknown to run grouping: only rows that name the run can then join it. */
  key: string | null;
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
  if (item.type === "comment") return null;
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
 * Replaces the rows an agent run produced with one row for the run, which links to the whole run in the
 * Agents tab: its outcome once it has ended, or its newest progress note while it is live.
 *
 * Activity rows do not carry a run id. A run's start and end rows do (payload.runId), and they are
 * recorded with the same attribution as everything else the agent writes in that session, so a
 * row belongs to an ended run when the same writer produced it between the run's start and end. A
 * live run takes in only its own progress notes, which name it.
 *
 * A row matching two windows (the same agent running twice at once for the same person on one
 * card) goes to the run that ended first. With no start row loaded, the window reaches back
 * without limit, so older rows drop out as more pages load.
 *
 * `all` must include rows the feed hides (agentRun:started), since start times come from them.
 * Progress notes (agentRun:progress) carry their run id and join that run directly.
 *
 * Card moves and comments never join a run. The run's row stands in for the rest, and these are what a
 * person following the card must always see, whoever made them: the card changing list, and the agent's
 * question or outcome addressed to them. They stay in the main feed at their own time.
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
    windows.push({ runId, key, startedAt: start ? time(start.data.createdAt) : null, endedAt: time(end.data.createdAt) });
  }
  windows.sort((a, b) => a.endedAt - b.endedAt);

  const folded = new Set<CardFeedItem>();
  const windowById = new Map(windows.map((w) => [w.runId, w]));
  // `visible` is newest first, so the first progress note of a live run becomes its header.
  const liveHeaders = new Map<string, CardFeedItem>();
  for (const item of visible) {
    if (item.type === "comment") continue;
    const ownRunId = payloadRunId(item);
    if (ownRunId && item.data.action === "agentRun:progress" && !endRows.has(ownRunId)) {
      if (!liveHeaders.has(ownRunId)) liveHeaders.set(ownRunId, item);
      else folded.add(item);
      continue;
    }
    if (ownRunId && item.data.action !== "agentRun:progress") continue;
    if (item.data.action === "moved") continue;
    // Progress notes name their run, so they need no time matching.
    if (ownRunId ? windowById.has(ownRunId) : findWindow(windows, item)) folded.add(item);
  }

  return visible.filter((item) => !folded.has(item)).map((item): FeedRunArrangement => {
    const runId = payloadRunId(item);
    const start = runId ? startRows.get(runId) : undefined;
    const run = !runId ? undefined
      : liveHeaders.get(runId) === item ? { runId, startedAt: start ? time(start.data.createdAt) : null, endedAt: null }
      : item.type === "activity" && item.data.action === "agentRun:ended" ? windowById.get(runId) : undefined;
    return run ? { item, role: "header", run: { runId: run.runId, startedAt: run.startedAt, endedAt: run.endedAt } } : { item, role: "plain" };
  });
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
