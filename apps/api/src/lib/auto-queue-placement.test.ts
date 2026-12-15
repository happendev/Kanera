import assert from "node:assert/strict";
import { test } from "node:test";
import { autoQueueInsertIndex, autoQueuePromoteIndex, type PlacementEntry } from "./auto-queue-placement.js";

const undated: PlacementEntry = { dueDate: null, protected: false };
const dated = (dueDate: string): PlacementEntry => ({ dueDate, protected: false });
const protectedEntry = (dueDate: string | null = null): PlacementEntry => ({ dueDate, protected: true });

void test("a dated card goes before the first later-dated entry, keeping undated hand order above it", () => {
  const queue = [undated, dated("2026-12-20"), dated("2026-12-28")];
  assert.equal(autoQueueInsertIndex(queue, { dueDate: "2026-12-22", due: false }), 2);
  assert.equal(autoQueueInsertIndex(queue, { dueDate: "2026-12-18", due: false }), 1);
});

void test("equal due dates keep arrival order and a latest card goes last", () => {
  const queue = [dated("2026-12-20"), dated("2026-12-28")];
  assert.equal(autoQueueInsertIndex(queue, { dueDate: "2026-12-20", due: false }), 1);
  assert.equal(autoQueueInsertIndex(queue, { dueDate: "2027-01-05", due: false }), 2);
  assert.equal(autoQueueInsertIndex([], { dueDate: "2027-01-05", due: false }), 0);
});

void test("a dated card never goes above an in-progress or due entry", () => {
  // The in-progress entry sits below a later-dated card; the new card may not pass it.
  const queue = [dated("2026-12-30"), protectedEntry(), dated("2026-12-31")];
  assert.equal(autoQueueInsertIndex(queue, { dueDate: "2026-12-20", due: false }), 2);
});

void test("a due card joins straight below the protected block, above undated work", () => {
  const queue = [protectedEntry(), protectedEntry("2026-12-14"), undated, dated("2026-12-20")];
  assert.equal(autoQueueInsertIndex(queue, { dueDate: "2026-12-15", due: true }), 2);
  assert.equal(autoQueueInsertIndex([undated, undated], { dueDate: "2026-12-15", due: true }), 0);
});

void test("a newly due card moves up past unprotected entries only", () => {
  // [A, B in progress, C, D] with D now due: D lands below B, not at the top.
  const queue = [undated, protectedEntry(), undated, dated("2026-12-15")];
  assert.equal(autoQueuePromoteIndex(queue, 3), 2);
  assert.equal(autoQueuePromoteIndex([undated, undated, dated("2026-12-15")], 2), 0);
});

void test("promotion never moves a card down", () => {
  const queue = [undated, protectedEntry(), dated("2026-12-15")];
  assert.equal(autoQueuePromoteIndex(queue, 2), 2);
  assert.equal(autoQueuePromoteIndex([dated("2026-12-15")], 0), 0);
});
