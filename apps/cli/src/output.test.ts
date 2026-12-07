import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./output.js";

void test("renders a table from a list-shaped result and surfaces the cursor", () => {
  const text = render("human", {
    ok: true,
    data: { cards: [{ key: "MKT-1", title: "One" }, { key: "MKT-2", title: "Two" }], nextCursor: "abc" },
  });
  assert.match(text, /KEY\s+TITLE/u);
  assert.match(text, /MKT-2\s+Two/u);
  // A paginated result the caller cannot continue is a silent truncation.
  assert.match(text, /--cursor abc/u);
});

void test("quiet mode emits only the data, so it can be piped", () => {
  assert.equal(render("quiet", { ok: true, tool: "session.get", data: { scope: "read" } }), '{"scope":"read"}');
});

void test("json mode wraps the result in an envelope", () => {
  const envelope = JSON.parse(render("json", { ok: true, tool: "cards.get", data: { id: "c1" } })) as { ok: boolean; tool: string };
  assert.equal(envelope.ok, true);
  assert.equal(envelope.tool, "cards.get");
});

void test("structured and human errors preserve retry guidance", () => {
  const envelope = {
    ok: false,
    error: { code: "RATE_LIMITED", message: "slow down", exitCode: 6, retryable: true, retryAfter: "30" },
  } as const;
  assert.match(render("human", envelope), /Retry after: 30/u);
  assert.equal((JSON.parse(render("json", envelope)) as { error: { retryable: boolean } }).error.retryable, true);
});

void test("a created entity carrying one empty collection is not reported as \"No results.\"", () => {
  const text = render("human", {
    ok: true,
    data: { id: "cm1", cardId: "c1", body: "Shipped.", attachments: [], createdAt: "2026-01-01T00:00:00Z" },
  });
  assert.doesNotMatch(text, /No results/u);
  assert.match(text, /Shipped\./u);
});

void test("an empty list payload still reports no results", () => {
  assert.match(render("human", { ok: true, data: { comments: [], nextCursor: null } }), /No results/u);
});
