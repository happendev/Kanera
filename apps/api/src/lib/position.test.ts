import assert from "node:assert/strict";
import { test } from "node:test";
import { between } from "./position.js";

void test("between appends and prepends using the standard spacing", () => {
  assert.deepEqual(between("1000.0000000000", null), {
    position: "2000.0000000000",
    needsRebalance: false,
  });
  assert.deepEqual(between(null, "1000.0000000000"), {
    position: "0.0000000000",
    needsRebalance: false,
  });
});

void test("between places items halfway between neighbours", () => {
  assert.deepEqual(between("1000.0000000000", "2000.0000000000"), {
    position: "1500.0000000000",
    needsRebalance: false,
  });
});

void test("between signals rebalance when neighbours are too close", () => {
  assert.deepEqual(between("1.0000000000", "1.0000000005"), {
    position: "1.0000000003",
    needsRebalance: true,
  });
});
