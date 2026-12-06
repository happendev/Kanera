import assert from "node:assert/strict";
import { test } from "node:test";
import { startSweepScheduler, type SweepScheduler } from "./sweep-scheduler.js";

// Yield through a full timer phase so the scheduler's setTimeout-based reschedules fire.
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

void test("never overlaps: at most one run in flight even when a run outlives its interval", async () => {
  let active = 0;
  let maxActive = 0;
  let runs = 0;
  const scheduler: SweepScheduler = startSweepScheduler({
    name: "no-overlap",
    nextDelayMs: 0, // continue ASAP — the worst case for overlap
    task: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      runs += 1;
      await tick(); // work that spans the (zero) interval
      active -= 1;
      if (runs >= 5) void scheduler.stop();
    },
  });

  for (let i = 0; i < 30 && runs < 5; i += 1) await tick();
  await scheduler.stop();

  assert.equal(maxActive, 1);
  assert.ok(runs >= 5);
});

void test("stop() waits for an in-flight run to settle", async () => {
  let release!: () => void;
  let stopped = false;
  const scheduler = startSweepScheduler({
    name: "drain-on-stop",
    nextDelayMs: 60_000,
    task: () => new Promise<void>((resolve) => {
      release = resolve;
    }),
  });

  await tick();
  const stopPromise = scheduler.stop().then(() => {
    stopped = true;
  });
  await tick();
  assert.equal(stopped, false);

  release();
  await stopPromise;
  assert.equal(stopped, true);
});
