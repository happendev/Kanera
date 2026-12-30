import type { AgentRunUpdateRow } from "@kanera/shared/dto";
import type { CardFeedItem, WireAgentRun } from "@kanera/shared/events";
import type { AgentRunStep, AgentRunStepAttempt } from "@kanera/shared/schema";
import { toTimestampMs } from "../../shared/day-key.util";

/** A step the lead agent does, with the subagent steps that help with it. */
export interface RunStepGroup {
  step: AgentRunStep;
  subagents: AgentRunStep[];
}

export function isLiveRun(run: WireAgentRun): boolean {
  return run.status === "running" || run.status === "blocked";
}

/**
 * The runs a reader still has to know about: those in flight, and a stalled one, which someone may need
 * to restart. Nobody can close a stalled run by hand, so it stops counting once a newer run starts or
 * the card is completed or archived. `runs` is newest first.
 */
export function openRuns(runs: readonly WireAgentRun[], cardClosed: boolean): WireAgentRun[] {
  return runs.filter((run, index) => isLiveRun(run) || (run.status === "stalled" && index === 0 && !cardClosed));
}

/**
 * The runs in the card's Agent runs section: the open ones, or else the latest finished one, so what an
 * agent did is on the card without opening the Agents tab. Completing the card keeps it: that is when
 * people look back. Only the latest, so old outcomes do not pile up above the description.
 */
export function sectionRuns(runs: readonly WireAgentRun[], cardClosed: boolean): WireAgentRun[] {
  const open = openRuns(runs, cardClosed);
  if (open.length) return open;
  return runs.slice(0, 1).filter((run) => run.status !== "stalled");
}

/**
 * Nests subagent steps under the step they help with: the nearest earlier one without an agent. The
 * API files notes by the same rule (`milestoneStepId`), so a note always lands on a group's own step.
 */
export function groupRunSteps(steps: readonly AgentRunStep[]): RunStepGroup[] {
  const groups: RunStepGroup[] = [];
  let lead: RunStepGroup | null = null;
  for (const step of steps) {
    if (step.agent !== null && lead) {
      lead.subagents.push(step);
      continue;
    }
    const group: RunStepGroup = { step, subagents: [] };
    groups.push(group);
    if (step.agent === null) lead = group;
  }
  return groups;
}

/** When the run's clock stopped, or now. A stalled run stops at its last sign of life, not at the sweep that noticed. */
export function runEndMs(run: WireAgentRun, now: number): number {
  if (isLiveRun(run)) return now;
  const heartbeat = toTimestampMs(run.heartbeatAt) ?? now;
  return run.status === "stalled" ? heartbeat : toTimestampMs(run.endedAt) ?? heartbeat;
}

export function runDurationMs(run: WireAgentRun, now: number): number {
  return Math.max(0, runEndMs(run, now) - (toTimestampMs(run.startedAt) ?? now));
}

function attemptEndMs(attempt: AgentRunStepAttempt, endMs: number): number {
  return toTimestampMs(attempt.endedAt) ?? endMs;
}

/** Time spent working on a step, without the gaps between attempts. Null before it has started. */
export function stepDurationMs(step: AgentRunStep, endMs: number): number | null {
  if (!step.attempts.length) return null;
  return step.attempts.reduce((total, attempt) => total + Math.max(0, attemptEndMs(attempt, endMs) - (toTimestampMs(attempt.startedAt) ?? endMs)), 0);
}

/** The run's note a card feed row carries, or null for any other row. */
export function runNoteFromFeed(item: CardFeedItem, runId: string): AgentRunUpdateRow | null {
  if (item.type !== "activity" || (item.data.action !== "agentRun:progress" && item.data.action !== "agentRun:started")) return null;
  const payload = item.data.payload as Record<string, unknown>;
  const { summary, status, stepId } = payload;
  if (payload["runId"] !== runId || typeof summary !== "string" || !summary) return null;
  return { id: item.data.id, summary, status: status as WireAgentRun["status"], stepId: typeof stepId === "string" ? stepId : null, createdAt: String(item.data.createdAt) };
}

/** Joins the notes fetched for a run with those that arrived over the socket since, newest first. */
export function mergeRunNotes(fetched: readonly AgentRunUpdateRow[], live: readonly AgentRunUpdateRow[]): AgentRunUpdateRow[] {
  const byId = new Map([...fetched, ...live].map((note) => [note.id, note]));
  return [...byId.values()].sort((a, b) => (toTimestampMs(b.createdAt) ?? 0) - (toTimestampMs(a.createdAt) ?? 0) || b.id.localeCompare(a.id));
}

/** Since when a blocked run has been waiting: the first of its latest unbroken run of blocked notes. */
export function blockedSinceMs(notes: readonly AgentRunUpdateRow[]): number | null {
  let since: number | null = null;
  for (const note of notes) {
    if (note.status !== "blocked") break;
    since = toTimestampMs(note.createdAt);
  }
  return since;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720].map((minutes) => minutes * MINUTE);

/** Axis marks on round local times ("19:00", not "17:28 plus an hour"), at most `max` of them. */
export function timelineTicks(startMs: number, endMs: number, max: number): number[] {
  const span = Math.max(1, endMs - startMs);
  const step = TICK_STEPS.find((candidate) => span / candidate <= max) ?? DAY * Math.ceil(span / DAY / max);
  // Round in local time, so 6-hour marks land on local midnight rather than UTC's.
  const offset = new Date(startMs).getTimezoneOffset() * MINUTE;
  const ticks: number[] = [];
  for (let at = Math.ceil((startMs - offset) / step) * step + offset; at <= endMs; at += step) ticks.push(at);
  return ticks;
}

export interface TimelineSegment {
  number: number;
  status: AgentRunStepAttempt["status"];
  startMs: number;
  endMs: number;
  /** Position within the run, 0 to 100. */
  left: number;
  width: number;
}

export function timelineSegments(step: AgentRunStep, startMs: number, endMs: number): TimelineSegment[] {
  const span = Math.max(1, endMs - startMs);
  const percent = (ms: number) => Math.min(100, Math.max(0, ((ms - startMs) / span) * 100));
  return step.attempts.map((attempt, index) => {
    const from = toTimestampMs(attempt.startedAt) ?? startMs;
    const to = attemptEndMs(attempt, endMs);
    const left = percent(from);
    return { number: index + 1, status: attempt.status, startMs: from, endMs: to, left, width: Math.max(0, percent(to) - left) };
  });
}
