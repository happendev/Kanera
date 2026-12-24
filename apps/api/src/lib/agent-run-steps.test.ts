import assert from "node:assert/strict";
import { test } from "node:test";
import type { dto } from "@kanera/shared";
import { finishRunSteps, mergeRunSteps, milestoneStepId } from "./agent-run-steps.js";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 9, minute));
const iso = (minute: number) => at(minute).toISOString();
const step = (title: string, status: dto.AgentRunStepInput["status"], extra: Partial<dto.AgentRunStepInput> = {}): dto.AgentRunStepInput => ({ title, status, ...extra });

void test("a failed step started again keeps its id and gains an attempt", () => {
  const first = mergeRunSteps([], [step("Pass the gate", "running")], at(0));
  const failed = mergeRunSteps(first, [step("Pass the gate", "failed", { detail: "13 of 15" })], at(5));
  const retried = mergeRunSteps(failed, [step("Pass the gate", "running")], at(6));
  const done = mergeRunSteps(retried, [step("Pass the gate", "done")], at(9));

  assert.equal(done[0]!.id, first[0]!.id);
  assert.equal(failed[0]!.detail, "13 of 15");
  assert.equal(retried[0]!.detail, null);
  assert.deepEqual(done[0]!.attempts, [
    { startedAt: iso(0), endedAt: iso(5), status: "failed" },
    { startedAt: iso(6), endedAt: iso(9), status: "done" },
  ]);
});

void test("repeating a step's status changes no times", () => {
  const running = mergeRunSteps([], [step("Build", "running")], at(0));
  assert.deepEqual(mergeRunSteps(running, [step("Build", "running")], at(4)), running);
  const done = mergeRunSteps(running, [step("Build", "done")], at(5));
  assert.deepEqual(mergeRunSteps(done, [step("Build", "done")], at(8)), done);
});

void test("a step put back to pending closes its attempt, and one never started has none", () => {
  const running = mergeRunSteps([], [step("Build", "running"), step("Ship", "pending")], at(0));
  const [build, ship] = mergeRunSteps(running, [step("Build", "pending"), step("Ship", "done")], at(3));
  assert.deepEqual(build!.attempts, [{ startedAt: iso(0), endedAt: iso(3), status: "skipped" }]);
  assert.deepEqual(ship!.attempts, []);
});

void test("steps with the same title are told apart by agent and order", () => {
  const before = mergeRunSteps([], [step("Test", "running"), step("Test", "running", { agent: "Helper" }), step("Test", "pending")], at(0));
  const after = mergeRunSteps(before, [step("Test", "done"), step("Test", "running", { agent: "Helper" }), step("Test", "running")], at(1));
  assert.deepEqual(after.map((s) => s.id), before.map((s) => s.id));
  assert.equal(new Set(after.map((s) => s.id)).size, 3);
  const swapped = mergeRunSteps(before, [step("Test", "running", { agent: "Helper" }), step("Test", "running")], at(1));
  assert.deepEqual(swapped.map((s) => s.id), [before[1]!.id, before[0]!.id]);
});

void test("the replacing list adds, drops and reorders steps", () => {
  const before = mergeRunSteps([], [step("A", "done"), step("B", "running")], at(0));
  const after = mergeRunSteps(before, [step("B", "running"), step("C", "pending")], at(1));
  assert.deepEqual(after.map((s) => s.title), ["B", "C"]);
  assert.equal(after[0]!.id, before[1]!.id);
});

void test("a step's attempts stay bounded, keeping the latest", () => {
  let steps = mergeRunSteps([], [step("Gate", "running")], at(0));
  for (let i = 1; i <= 60; i++) {
    steps = mergeRunSteps(steps, [step("Gate", "failed")], at(i));
    steps = mergeRunSteps(steps, [step("Gate", "running")], at(i));
  }
  assert.equal(steps[0]!.attempts.length, 50);
  assert.deepEqual(steps[0]!.attempts.at(-1), { startedAt: iso(60), endedAt: null, status: "running" });
});

void test("ending a run settles only the steps still running", () => {
  const steps = mergeRunSteps([], [step("A", "done"), step("B", "running"), step("C", "pending")], at(0));
  assert.deepEqual(finishRunSteps(steps, "succeeded", at(2)).map((s) => s.status), ["done", "done", "pending"]);
  assert.deepEqual(finishRunSteps(steps, "failed", at(2)).map((s) => s.status), ["done", "failed", "pending"]);
  const cancelled = finishRunSteps(steps, "cancelled", at(2));
  assert.deepEqual(cancelled.map((s) => s.status), ["done", "skipped", "pending"]);
  assert.deepEqual(cancelled[1]!.attempts, [{ startedAt: iso(0), endedAt: iso(2), status: "skipped" }]);
});

void test("a note is filed under the step it reports on", () => {
  const none = mergeRunSteps([], [step("A", "pending")], at(0));
  assert.equal(milestoneStepId([], []), null);
  assert.equal(milestoneStepId(none, none), null);

  const before = mergeRunSteps([], [step("A", "running"), step("A helper", "running", { agent: "Helper" }), step("B", "pending")], at(0));
  // Nothing finished: the running step, and a subagent's work counts as its lead step's.
  assert.equal(milestoneStepId(before, before), before[0]!.id);
  // Finishing A while starting B: the note is about A.
  const moved = mergeRunSteps(before, [step("A", "done"), step("A helper", "done", { agent: "Helper" }), step("B", "running")], at(1));
  assert.equal(milestoneStepId(before, moved), moved[0]!.id);
  // Already finished before this update: the note is about B.
  assert.equal(milestoneStepId(moved, moved), moved[2]!.id);
  // A failure is reported against the step that failed.
  const failed = mergeRunSteps(moved, [step("A", "done"), step("A helper", "done", { agent: "Helper" }), step("B", "failed")], at(2));
  assert.equal(milestoneStepId(moved, failed), failed[2]!.id);
  // Steps first sent already done are the plan catching up, not this note's subject.
  const late = mergeRunSteps([], [step("Old", "done"), step("New", "running"), step("Later", "done")], at(3));
  assert.equal(milestoneStepId([], late), late[1]!.id);
  // A subagent step with no lead before it stands on its own.
  const lone = mergeRunSteps([], [step("Solo", "running", { agent: "Helper" })], at(4));
  assert.equal(milestoneStepId([], lone), lone[0]!.id);
});
