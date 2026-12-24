import { randomUUID } from "node:crypto";
import type { dto } from "@kanera/shared";
import type { AgentRunStatus, AgentRunStep, AgentRunStepAttempt } from "@kanera/shared/schema";

// A step stuck in a fail/retry loop must not grow its run row (sent whole on every update) without limit.
const MAX_ATTEMPTS = 50;

function closeAttempt(attempts: AgentRunStepAttempt[], status: AgentRunStepAttempt["status"], at: string): AgentRunStepAttempt[] {
  return attempts.map((attempt) => (attempt.endedAt === null ? { ...attempt, endedAt: at, status } : attempt));
}

/**
 * Applies an agent's whole step list to the stored one. Steps are matched by title and agent, in
 * order, so an agent never handles ids; a renamed step counts as a new one. Attempts open when a step
 * starts running and close when it stops, which is how a retry (failed, then running again) is counted.
 */
export function mergeRunSteps(previous: readonly AgentRunStep[], incoming: readonly dto.AgentRunStepInput[], now: Date): AgentRunStep[] {
  const at = now.toISOString();
  const unmatched = [...previous];
  return incoming.map((step) => {
    const agent = step.agent ?? null;
    const index = unmatched.findIndex((candidate) => candidate.title === step.title && candidate.agent === agent);
    const existing = index === -1 ? undefined : unmatched.splice(index, 1)[0];
    let attempts = existing?.attempts ?? [];
    if (step.status === "running") {
      if (!attempts.some((attempt) => attempt.endedAt === null)) attempts = [...attempts, { startedAt: at, endedAt: null, status: "running" }];
    } else {
      attempts = closeAttempt(attempts, step.status === "pending" ? "skipped" : step.status, at);
    }
    return {
      id: existing?.id ?? randomUUID(),
      title: step.title,
      status: step.status,
      agent,
      detail: step.detail || null,
      attempts: attempts.slice(-MAX_ATTEMPTS),
    };
  });
}

/**
 * Settles steps still running when a run ends, because agents often close the run without a last
 * step update and an ended run must not show work in progress. Pending steps stay pending: nothing
 * says they were done.
 */
export function finishRunSteps(steps: readonly AgentRunStep[], status: Extract<AgentRunStatus, "succeeded" | "failed" | "cancelled">, now: Date): AgentRunStep[] {
  const outcome = status === "succeeded" ? "done" : status === "failed" ? "failed" : "skipped";
  return steps.map((step) => step.status === "running"
    ? { ...step, status: outcome, attempts: closeAttempt(step.attempts, outcome, now.toISOString()) }
    : step);
}

/** A subagent's step reads as part of the lead's step above it, so notes are filed there. */
function owningStepId(steps: readonly AgentRunStep[], index: number): string {
  for (let i = index; i >= 0; i--) if (steps[i]!.agent === null) return steps[i]!.id;
  return steps[index]!.id;
}

/**
 * The step a milestone note belongs to. A step that finished or failed in the same update wins over
 * the one now running: "tests pass" sent together with the move to the next step is about the tests.
 */
export function milestoneStepId(previous: readonly AgentRunStep[], next: readonly AgentRunStep[]): string | null {
  const settled = (step: AgentRunStep) => step.status === "done" || step.status === "failed";
  const before = new Map(previous.map((step) => [step.id, step]));
  // Steps first seen already finished are the agent catching the list up, not news in this note.
  const lastIndex = (matches: (step: AgentRunStep) => boolean) => next.map(matches).lastIndexOf(true);
  const justSettled = lastIndex((step) => {
    const old = before.get(step.id);
    return settled(step) && old !== undefined && old.status !== step.status;
  });
  if (justSettled !== -1) return owningStepId(next, justSettled);
  const running = lastIndex((step) => step.status === "running");
  return running === -1 ? null : owningStepId(next, running);
}
