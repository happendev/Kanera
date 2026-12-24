import type { CardFeedItem } from "@kanera/shared/events";

export interface FeedRunGroup {
  runId: string;
  /** Null when the run's start row is not loaded yet (older feed page) or was never recorded. */
  startedAt: number | null;
  /** Null while the run is live. */
  endedAt: number | null;
  /** Rows the run produced, in feed order, without the header row. */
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
 * Folds the rows an agent run produced under one row for the run: its outcome once it has ended, or
 * its newest progress note while it is live.
 *
 * Activity rows do not carry a run id. A run's start and end rows do (payload.runId), and they are
 * recorded with the same attribution as everything else the agent writes in that session, so a
 * row belongs to an ended run when the same writer produced it between the run's start and end. A
 * live run folds only its own progress notes, which name it.
 *
 * A row matching two windows (the same agent running twice at once for the same person on one
 * card) goes to the run that ended first. With no start row loaded, the window reaches back
 * without limit, so older rows fold in as more pages load.
 *
 * `all` must include rows the feed hides (agentRun:started), since start times come from them.
 * Progress notes (agentRun:progress) carry their run id and join that run directly.
 *
 * Card moves and comments never join a run. A run starts collapsed, and these are what a person
 * following the card must always see, whoever made them: the card changing list, and the agent's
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
    if (!key) continue;
    windows.push({ runId, key, startedAt: start ? time(start.data.createdAt) : null, endedAt: time(end.data.createdAt) });
  }
  windows.sort((a, b) => a.endedAt - b.endedAt);

  const members = new Map<string, CardFeedItem[]>();
  const memberOf = new Map<CardFeedItem, string>();
  const windowById = new Map(windows.map((w) => [w.runId, w]));
  // `visible` is newest first, so the first progress note of a live run becomes its header.
  const liveHeaders = new Map<string, CardFeedItem>();
  for (const item of visible) {
    if (item.type === "comment") continue;
    const ownRunId = payloadRunId(item);
    if (ownRunId && item.data.action === "agentRun:progress" && !endRows.has(ownRunId)) {
      if (!liveHeaders.has(ownRunId)) {
        liveHeaders.set(ownRunId, item);
        continue;
      }
      memberOf.set(item, ownRunId);
      members.set(ownRunId, [...(members.get(ownRunId) ?? []), item]);
      continue;
    }
    if (ownRunId && item.data.action !== "agentRun:progress") continue;
    if (item.data.action === "moved") continue;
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
    const start = runId ? startRows.get(runId) : undefined;
    const window = !runId ? undefined
      : liveHeaders.get(runId) === item ? { runId, startedAt: start ? time(start.data.createdAt) : null, endedAt: null }
      : item.type === "activity" && item.data.action === "agentRun:ended" ? windowById.get(runId) : undefined;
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
