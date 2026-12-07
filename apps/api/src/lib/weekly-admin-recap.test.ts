import assert from "node:assert/strict";
import { test } from "node:test";
import { mondayUtc } from "./weekly-admin-recap.js";

void test("mondayUtc returns the reporting week's Monday boundary", () => {
  assert.equal(mondayUtc(new Date("2026-05-25T06:59:00Z")).toISOString(), "2026-05-25T00:00:00.000Z");
  assert.equal(mondayUtc(new Date("2026-05-31T23:59:59Z")).toISOString(), "2026-05-25T00:00:00.000Z");
  assert.equal(mondayUtc(new Date("2026-06-01T00:00:00Z")).toISOString(), "2026-06-01T00:00:00.000Z");
});
