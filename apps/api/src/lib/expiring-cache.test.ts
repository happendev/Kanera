import assert from "node:assert/strict";
import { test } from "node:test";
import { ExpiringCache } from "./expiring-cache.js";

void test("expired and invalid deadlines never produce a cache hit; clear releases all entries", (t) => {
  const cache = new ExpiringCache<string>(3);
  t.after(() => cache.clear());
  cache.set("a", "value", 100, 0);
  assert.equal(cache.get("a", 100), undefined);
  cache.set("a", "expired", 100, 100);
  cache.set("b", "invalid", NaN, 100);
  assert.equal(cache.size, 0);
  cache.set("a", "value", 200, 100);
  cache.clear();
  assert.equal(cache.get("a", 100), undefined);
  assert.equal(cache.size, 0);
});
