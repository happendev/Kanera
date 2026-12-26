import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { valueIn } from "./_value-check.js";
import { boards } from "./board.js";
import { cards } from "./card.js";
import { oauthGrants } from "./oauth.js";
import { users } from "./user.js";
import { workspaces } from "./workspace.js";

/**
 * Lifecycle of one agent run on a card. `running` and `blocked` are the two live states: a card
 * with a live run shows an "agent working" chip. `blocked` means the agent is waiting on a person
 * (a question, an approval). Terminal states never revert. `stalled` is set by the worker when a
 * live run stops sending heartbeats, so an agent that crashed cannot leave a card "working"
 * forever; any later update from the agent sets it running again, or ends it.
 */
export const AGENT_RUN_STATUSES = ["running", "blocked", "succeeded", "failed", "cancelled", "stalled"] as const;
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];
export const AGENT_RUN_LIVE_STATUSES = ["running", "blocked"] as const satisfies readonly AgentRunStatus[];
export const AGENT_RUN_TERMINAL_STATUSES = ["succeeded", "failed", "cancelled"] as const satisfies readonly AgentRunStatus[];

/** Lifecycle of one step in a run's plan. `skipped` means the agent decided the step was not needed. */
export const AGENT_RUN_STEP_STATUSES = ["pending", "running", "done", "failed", "skipped"] as const;
export type AgentRunStepStatus = (typeof AGENT_RUN_STEP_STATUSES)[number];

/** One stretch of work on a step. A step that failed and was started again has more than one. */
export interface AgentRunStepAttempt {
  startedAt: string;
  endedAt: string | null;
  status: Exclude<AgentRunStepStatus, "pending">;
}

/**
 * A step as Kanera stores it. Agents send only title, status, agent and detail, always as the whole
 * list; ids and attempt times are stamped here so a run's timings never depend on an agent's clock.
 */
export interface AgentRunStep {
  id: string;
  title: string;
  status: AgentRunStepStatus;
  /** Set when a subagent does this step. It belongs to the nearest earlier step without an agent. */
  agent: string | null;
  /** Short state of the step, e.g. "13 of 15 checks passed". */
  detail: string | null;
  attempts: AgentRunStepAttempt[];
}

export const agentRuns = pgTable(
  "agent_run",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    // The person the agent acts for. Authorization for every run mutation is evaluated against this
    // user's live board role, exactly like any other public-API write.
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    // Null for runs started by an API key rather than an OAuth agent grant; agentName is always set
    // so the UI never has to resolve a credential to label the run.
    agentGrantId: uuid("agent_grant_id")
      .references(() => oauthGrants.id, { onDelete: "set null" }),
    agentName: text("agent_name").notNull(),
    status: text("status", { enum: AGENT_RUN_STATUSES }).notNull().default("running"),
    title: text("title").notNull(),
    // Free-text milestone or outcome note. Every distinct note is kept as card activity.
    summary: text("summary"),
    // What the agent is doing this minute. Overwritten in place and never written to card activity,
    // so an agent can keep it fresh without filling the card's history.
    now: text("now_note"),
    steps: jsonb("steps").$type<AgentRunStep[]>().notNull().default(sql`'[]'::jsonb`),
    // Where a person can watch or resume the run (a PR, a session log, a chat thread).
    externalUrl: text("external_url"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("agent_runs_status_ck", valueIn(t.status, AGENT_RUN_STATUSES)),
    index("agent_runs_card_id_started_at_idx").on(t.cardId, t.startedAt),
    index("agent_runs_board_id_started_at_idx").on(t.boardId, t.startedAt),
    // The stall sweep only ever scans live runs, so keep that index tiny.
    index("agent_runs_live_heartbeat_idx").on(t.heartbeatAt).where(sql`${t.status} in ('running', 'blocked')`),
  ],
);

export type AgentRun = typeof agentRuns.$inferSelect;
