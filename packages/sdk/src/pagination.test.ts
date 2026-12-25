import assert from "node:assert/strict";
import test from "node:test";
import { DIRECTORY_OFFSET_MAX_LIMIT, paginateCursor, paginateOffset } from "./pagination.js";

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

void test("offset pagination uses lookahead to stop on exact multiples without an extra request", async () => {
  let requests = 0;
  const iterator = paginateOffset<number>((limit, offset) => {
    requests += 1;
    return Promise.resolve([1, 2, 3, 4].slice(offset, offset + limit));
  }, 2, DIRECTORY_OFFSET_MAX_LIMIT);
  assert.deepEqual(await iterator.all(), [1, 2, 3, 4]);
  assert.equal(requests, 2);
});

void test("offset pagination stops on a short page without an extra request", async () => {
  let requests = 0;
  const iterator = paginateOffset<number>((limit, offset) => {
    requests += 1;
    return Promise.resolve([1, 2, 3].slice(offset, offset + limit));
  }, 2);
  assert.deepEqual(await iterator.all(), [1, 2, 3]);
  assert.equal(requests, 2);
});

void test("all(0) returns immediately without fetching and cursor pagination guards cycles", async () => {
  let fetched = 0;
  const empty = await paginateOffset<number>(() => {
    fetched += 1;
    return Promise.resolve([1, 2]);
  }, 2).all(0);
  assert.deepEqual(empty, []);
  assert.equal(fetched, 0);

  // A repeated cursor would otherwise loop forever or end with a partial set that looks complete.
  let cursorCalls = 0;
  const seen: string[] = [];
  await assert.rejects(async () => {
    for await (const item of paginateCursor<string>(() => {
      cursorCalls += 1;
      return Promise.resolve({ items: ["x"], nextCursor: "same" });
    })) seen.push(item);
  }, /cyclic cursor/);
  assert.deepEqual(seen, ["x", "x"]);
  assert.equal(cursorCalls, 2);
});

void test("cursor pagination fails loudly when it hits maxPages", async () => {
  let page = 0;
  await assert.rejects(
    paginateCursor<number>(() => {
      page += 1;
      return Promise.resolve({ items: [page], nextCursor: `c${page}` });
    }, { maxPages: 3 }).all(),
    /after 3 pages/,
  );
  assert.equal(page, 3);
});

void test("offset pagination never asks for more than the endpoint maximum", async () => {
  const rows = Array.from({ length: 250 }, (_, index) => index);
  const limits: number[] = [];
  const fetchPage = (limit: number, offset: number) => {
    // Mirrors the API rejecting limits above the endpoint cap.
    if (limit > 100) return Promise.reject(new Error(`limit ${limit} rejected`));
    limits.push(limit);
    return Promise.resolve(rows.slice(offset, offset + limit));
  };
  assert.deepEqual(await paginateOffset<number>(fetchPage, 100, 100).all(), rows);
  assert.deepEqual(limits, [100, 100, 100]);

  limits.length = 0;
  assert.deepEqual(await paginateOffset<number>(fetchPage, 99, 100).all(), rows);
  assert.deepEqual(limits, [100, 100, 100]);

  assert.throws(() => paginateOffset<number>(fetchPage, 101, 100), RangeError);
});

void test("offset pagination follows a page's own hasMore without a lookahead row", async () => {
  const rows = [1, 2, 3, 4];
  const limits: number[] = [];
  const iterator = paginateOffset<number>((limit, offset) => {
    limits.push(limit);
    const items = rows.slice(offset, offset + limit);
    return Promise.resolve({ items, hasMore: offset + limit < rows.length });
  }, 2, 2);
  assert.deepEqual(await iterator.all(), rows);
  assert.deepEqual(limits, [2, 2]);
});

void test("offset pagination advances by the rows it yielded, not the lookahead row", async () => {
  const rows = [1, 2, 3, 4, 5];
  const offsets: number[] = [];
  const items = await paginateOffset<number>((limit, offset) => {
    offsets.push(offset);
    return Promise.resolve(rows.slice(offset, offset + limit));
  }, 2, DIRECTORY_OFFSET_MAX_LIMIT).all();
  assert.deepEqual(items, rows);
  assert.deepEqual(offsets, [0, 2, 4]);
});

void test("offset pagination rejects page sizes the endpoint cannot serve", () => {
  const fetchPage = () => Promise.resolve([] as number[]);
  for (const bad of [0, -1, 1.5]) assert.throws(() => paginateOffset(fetchPage, bad), RangeError);
  assert.throws(() => paginateOffset(fetchPage, 60, 50), /at most 50/);
  assert.doesNotThrow(() => paginateOffset(fetchPage, 50, 50));
});

void test("all(limit) stops at exactly limit items", async () => {
  const rows = [1, 2, 3, 4, 5];
  const items = await paginateOffset<number>((limit, offset) => Promise.resolve(rows.slice(offset, offset + limit)), 2).all(3);
  assert.deepEqual(items, [1, 2, 3]);
});

void test("offset pagination without maxLimit never asks for more than pageSize, so a clamping endpoint is read in full", async () => {
  const rows = [1, 2, 3, 4];
  const limits: number[] = [];
  // The endpoint returns at most two rows whatever limit it is sent.
  const items = await paginateOffset<number>((limit, offset) => {
    limits.push(limit);
    return Promise.resolve(rows.slice(offset, offset + Math.min(limit, 2)));
  }, 2).all();
  assert.deepEqual(items, rows);
  assert.deepEqual(limits, [2, 2, 2]);
});
