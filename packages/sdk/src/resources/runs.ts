import type { AgentRun, AgentRunStatus, AgentRunStepStatus, AgentRunUpdate, Uuid } from "../types.js";
import type { CallOptions, ResourceContext } from "./base.js";

export interface RunStepInput {
  /** Keep the title unchanged between updates; it identifies the step. */
  title: string;
  status: AgentRunStepStatus;
  /** Name of the subagent doing this step, listed after the step it helps with. */
  agent?: string | null;
  /** Short state, e.g. "13 of 15 checks passed". */
  detail?: string | null;
}

export interface StartRunInput {
  /** Short description of the work, e.g. "Implementing OAuth refresh". */
  title: string;
  /** Optional opening note, kept in the run's log. */
  summary?: string;
  /** What is happening right now. Replaced on each update, never kept as history. */
  now?: string | null;
  steps?: RunStepInput[];
  /** Where a person can watch or resume the work: a pull request, session log, or chat thread. */
  externalUrl?: string | null;
}

export interface UpdateRunInput {
  status?: AgentRunStatus;
  title?: string;
  /** A milestone for the card's history; every changed summary is kept. Null clears it. */
  summary?: string | null;
  /** What is happening right now. Replaced on each update, never kept as history. */
  now?: string | null;
  /** The whole step list; replaces the previous one. */
  steps?: RunStepInput[];
  externalUrl?: string | null;
}

/**
 * Agent runs: tell Kanera that an agent is working on a card so people see it live.
 *
 * ```ts
 * const run = await kanera.runs.start("MKT-42", {
 *   title: "Drafting launch copy",
 *   steps: [{ title: "Draft copy", status: "running" }, { title: "Check facts", status: "pending" }],
 * });
 * // ... every few minutes while working:
 * await kanera.runs.update(run.id, { now: "Writing the second section" });
 * await kanera.runs.finish(run.id, "succeeded", { summary: "Draft posted as a comment." });
 * ```
 *
 * Any update is a heartbeat. Send `summary` only for milestones: each one is kept in the card's history. A live run with no heartbeat for 15 minutes is marked `stalled`.
 */
export class Runs {
  constructor(private readonly ctx: ResourceContext) {}

  async list(
    card: string,
    options: { includeEnded?: boolean; limit?: number } & CallOptions = {},
  ): Promise<{ runs: AgentRun[] }> {
    const { includeEnded, limit, ...call } = options;
    return this.ctx.http.get(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/agent-runs`, { ...call, query: { includeEnded, limit } });
  }

  /** Not idempotent; pass `idempotencyKey` if you may retry after an ambiguous failure. */
  async start(card: string, input: StartRunInput, options: CallOptions = {}): Promise<AgentRun> {
    return this.ctx.http.post<AgentRun>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/agent-runs`, input, options);
  }

  get(runId: Uuid, options: CallOptions = {}): Promise<AgentRun> {
    return this.ctx.http.get<AgentRun>(`/api/v1/agent-runs/${runId}`, options);
  }

  /** The milestone notes a run reported while it was working, newest first. */
  updates(runId: Uuid, options: CallOptions = {}): Promise<{ updates: AgentRunUpdate[] }> {
    return this.ctx.http.get(`/api/v1/agent-runs/${runId}/updates`, options);
  }

  update(runId: Uuid, input: UpdateRunInput, options: CallOptions = {}): Promise<AgentRun> {
    return this.ctx.http.patch<AgentRun>(`/api/v1/agent-runs/${runId}`, input, options);
  }

  /** Keep a long run alive without changing anything. */
  heartbeat(runId: Uuid, options: CallOptions = {}): Promise<AgentRun> {
    return this.update(runId, {}, options);
  }

  finish(
    runId: Uuid,
    status: Extract<AgentRunStatus, "succeeded" | "failed" | "cancelled">,
    input: Omit<UpdateRunInput, "status"> = {},
    options: CallOptions = {},
  ): Promise<AgentRun> {
    return this.update(runId, { ...input, status }, options);
  }
}
