import { dto } from "@kanera/shared";
import { agentRuns, cards, type AgentRun } from "@kanera/shared/schema";
import { eq, sql } from "drizzle-orm";
import { db } from "../../db.js";
import { finishRunSteps, mergeRunSteps, milestoneStepId } from "../../lib/agent-run-steps.js";
import { conflict, notFound } from "../../lib/errors.js";

export interface UpdatedAgentRun {
  run: AgentRun;
  /** What the update means for card activity. Check-ins, `now` and step changes alone record nothing. */
  activity: { kind: "ended" } | { kind: "milestone"; stepId: string | null } | null;
}

export async function updateAgentRun({ runId, body }: { runId: string; body: dto.UpdateAgentRunBody }): Promise<UpdatedAgentRun> {
  return db.transaction(async (tx) => {
    // Steps are merged into the stored list, and a run's lead and subagents may report at once, so
    // read under the row lock. It also stops an in-flight heartbeat reopening a finished run.
    const [existing] = await tx.select().from(agentRuns).where(eq(agentRuns.id, runId)).for("update");
    if (!existing) throw notFound("agent run not found");
    // Ended runs are immutable history. Stalled runs are not ended: the agent may come back and
    // close them properly or carry on.
    if (dto.isTerminalAgentRunStatus(existing.status)) throw conflict("agent run has already ended");

    const now = new Date();
    // Hearing from a stalled run at all means its agent is working again. Agents check in without a
    // status, so waiting for an explicit "running" left them "Stalled" beside a fresh check-in time.
    const status = body.status ?? (existing.status === "stalled" ? "running" : existing.status);
    const ends = status === "succeeded" || status === "failed" || status === "cancelled";
    const merged = body.steps ? mergeRunSteps(existing.steps, body.steps, now) : existing.steps;
    const newNote = Boolean(body.summary) && body.summary !== existing.summary;
    // `now` describes this minute, so anything newer the agent says (a note, a block, the end)
    // retires it unless the same update also sends a fresh one.
    const retiresNow = ends || newNote || status !== existing.status;
    const [run] = await tx.update(agentRuns).set({
      status,
      endedAt: ends ? now : null,
      boardId: sql`(select ${cards.boardId} from ${cards} where ${cards.id} = ${agentRuns.cardId})`,
      workspaceId: sql`(select ${cards.workspaceId} from ${cards} where ${cards.id} = ${agentRuns.cardId})`,
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.summary !== undefined ? { summary: body.summary } : {}),
      ...(body.externalUrl !== undefined ? { externalUrl: body.externalUrl } : {}),
      ...(!ends && body.now !== undefined ? { now: body.now || null } : retiresNow ? { now: null } : {}),
      ...(ends ? { steps: finishRunSteps(merged, status, now) } : body.steps ? { steps: merged } : {}),
      // Every update is a heartbeat, including a bare {} keep-alive.
      heartbeatAt: now,
      updatedAt: now,
    }).where(eq(agentRuns.id, runId)).returning();
    return {
      run: run!,
      // A changed note on a run that keeps going is kept as a feed row, so the run's history survives
      // the next overwrite. Each distinct note is its own row (no coalescing): merging would throw
      // away exactly the steps this exists to keep. A closing summary arrives with the end row.
      activity: ends ? { kind: "ended" } : newNote ? { kind: "milestone", stepId: milestoneStepId(existing.steps, merged) } : null,
    };
  });
}
