import assert from "node:assert/strict";
import test from "node:test";
import { paginateCursor, paginateOffset } from "./pagination.js";

void test("cursor pagination follows nextCursor until it is null", async () => {
  const pages = [
    { items: ["a", "b"], nextCursor: "c1" },
    { items: ["c"], nextCursor: null },
  ];
  const seen: (string | undefined)[] = [];
  const iterator = paginateCursor<string>((cursor) => {
    seen.push(cursor);
    return Promise.resolve(pages[seen.length - 1]!);
  });
  assert.deepEqual(await iterator.all(), ["a", "b", "c"]);
  assert.deepEqual(seen, [undefined, "c1"]);
});

void test("offset pagination stops on a short page without an extra request", async () => {
  // There is no total count to compare against, so a short page is the only end-of-set signal.
  let requests = 0;
  const iterator = paginateOffset<number>((limit, offset) => {
    requests += 1;
    return Promise.resolve([1, 2, 3].slice(offset, offset + limit));
  }, 2);
  assert.deepEqual(await iterator.all(), [1, 2, 3]);
  assert.equal(requests, 2);
});

