import { z } from "zod";
import { AGENT_RUN_STATUSES, AGENT_RUN_STEP_STATUSES, AGENT_RUN_TERMINAL_STATUSES, type AgentRun } from "../schema/agent-run.js";

const runTitle = z.string().trim().min(1).max(200);
const runSummary = z.string().trim().max(4000);
const runNow = z.string().trim().max(300);
const runStep = z.object({
  title: z.string().trim().min(1).max(120),
  status: z.enum(AGENT_RUN_STEP_STATUSES),
  agent: z.string().trim().min(1).max(80).nullable().optional(),
  detail: z.string().trim().max(200).nullable().optional(),
});
// Always the whole list: partial step patches would need ids and make an agent's retry ambiguous.
const runSteps = z.array(runStep).max(30);
export type AgentRunStepInput = z.infer<typeof runStep>;
const runExternalUrl = z.url({ protocol: /^https?$/ }).max(2000);

/**
 * Start a run on a card. Status begins as "running"; the agent later reports progress with the
 * update body and closes the run with a terminal status. Runs are per-agent-per-card work sessions,
 * not tasks: a long job may heartbeat many times and post several summaries before it ends.
 */
export const startAgentRunBody = z.object({
  title: runTitle,
  summary: runSummary.optional(),
  now: runNow.nullable().optional(),
  steps: runSteps.optional(),
  externalUrl: runExternalUrl.nullable().optional(),
});
export type StartAgentRunBody = z.infer<typeof startAgentRunBody>;

// Any update counts as a heartbeat, so a bare `{}` body is a legitimate "still alive" ping. A
// terminal status ends the run; any update to a stalled run resumes it, but ended runs are immutable.
export const updateAgentRunBody = z.object({
  status: z.enum(AGENT_RUN_STATUSES).optional(),
  title: runTitle.optional(),
  summary: runSummary.nullable().optional(),
  now: runNow.nullable().optional(),
  steps: runSteps.optional(),
  externalUrl: runExternalUrl.nullable().optional(),
});
export type UpdateAgentRunBody = z.infer<typeof updateAgentRunBody>;

export const listAgentRunsQuery = z.object({
  // Default to live runs only; card detail asks for everything.
  // z.coerce.boolean() would turn the query string "false" into true; parse the literal instead.
  includeEnded: z.stringbool().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListAgentRunsQuery = z.infer<typeof listAgentRunsQuery>;

export function isTerminalAgentRunStatus(status: AgentRun["status"]): boolean {
  return (AGENT_RUN_TERMINAL_STATUSES as readonly string[]).includes(status);
}

export type AgentRunRow = AgentRun;

/** One milestone note from a run's log. `stepId` is the step it was reported against, when there was one. */
export interface AgentRunUpdateRow {
  id: string;
  summary: string;
  /** The run's status when it sent the note, so a reader can see since when it has been blocked. */
  status: AgentRun["status"];
  stepId: string | null;
  createdAt: string;
}
export interface AgentRunUpdatesResponse {
  updates: AgentRunUpdateRow[];
}
