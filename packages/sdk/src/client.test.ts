import assert from "node:assert/strict";
import test from "node:test";
import { KaneraHttpClient } from "./client.js";
import { KaneraApiError, KaneraConnectionError } from "./errors.js";
import { WorkspaceTemplates } from "./resources/workspace-templates.js";

interface Call { url: string; init: RequestInit }

function stub(responses: (Response | (() => Response))[]) {
  const calls: Call[] = [];
  let index = 0;
  const fetchImpl = ((url: string | URL, init?: RequestInit) => {
    calls.push({ url: url instanceof URL ? url.toString() : url, init: init ?? {} });
    const next = responses[Math.min(index++, responses.length - 1)]!;
    const response = typeof next === "function" ? next() : next;
    return Promise.resolve(response);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function client(fetchImpl: typeof fetch, overrides = {}) {
  return new KaneraHttpClient({ apiKey: "kanera_u_test", baseUrl: "https://api.example.test", fetch: fetchImpl, maxRetries: 2, ...overrides });
}

void test("sends the credential, accept, and provenance headers", async () => {
  const { calls, fetchImpl } = stub([json({ ok: true })]);
  await client(fetchImpl).get("/api/v1/session");
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer kanera_u_test");
  assert.equal(headers["x-kanera-client"], "sdk");
  assert.match(headers["user-agent"]!, /^kanera-sdk\//u);
});

void test("a problem document becomes a typed error", async () => {
  const { fetchImpl } = stub([json({ code: "FORBIDDEN", message: "write-capable credential required" }, 403)]);
  const error = await client(fetchImpl).patch("/api/v1/cards/x", { title: "y" }).catch((e: unknown) => e);
  assert.ok(error instanceof KaneraApiError);
  assert.equal(error.code, "FORBIDDEN");
  assert.ok(error.isForbidden);
  assert.equal(error.isRetryable, false);
});

void test("a mutation without an idempotency key is never retried", async () => {
  // Retrying an unkeyed POST after an ambiguous failure would post the comment twice.
  const { calls, fetchImpl } = stub([json({ code: "INTERNAL", message: "boom" }, 500)]);
  await client(fetchImpl).post("/api/v1/cards/x/comments", { body: "hi" }).catch(() => undefined);
  assert.equal(calls.length, 1);
});

void test("a mutation with an idempotency key is retried and forwards the key", async () => {
  const { calls, fetchImpl } = stub([
    () => json({ code: "INTERNAL", message: "boom" }, 500),
    () => json({ id: "c1" }),
  ]);
  const result = await client(fetchImpl).post<{ id: string }>("/api/v1/cards/x/comments", { body: "hi" }, {
    idempotencyKey: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(result.id, "c1");
  assert.equal(calls.length, 2);
  assert.equal((calls[0]!.init.headers as Record<string, string>)["idempotency-key"], "11111111-1111-4111-8111-111111111111");
});

// Transport-only failure modes need a controlled fetch: a real server cannot reliably lose a
// committed response. An empty key must not authorize retries; header casing must not replace or
// duplicate the configured credential. These are client guarantees before any API handler runs.
void test("an empty idempotency key does not retry an ambiguous mutation failure", async () => {
  const calls: RequestInit[] = [];
  const fetchImpl = ((_url: string | URL, init: RequestInit) => {
    calls.push(init);
    return Promise.reject(new TypeError("connection lost after write"));
  }) as typeof fetch;
  await assert.rejects(client(fetchImpl).post("/api/v1/cards/x/comments", { body: "hi" }, { idempotencyKey: "" }), KaneraConnectionError);
  assert.equal(calls.length, 1);
});

void test("extra headers cannot replace or duplicate the configured authorization", async () => {
  for (const name of ["authorization", "Authorization", "AUTHORIZATION"]) {
    const { calls, fetchImpl } = stub([json({ ok: true })]);
    await client(fetchImpl).get("/api/v1/session", { headers: { [name]: "Bearer another-account" } });
    assert.equal(new Headers(calls[0]!.init.headers).get("authorization"), "Bearer kanera_u_test");
  }
});

void test("a caller's own abort surfaces as itself, not as a Kanera timeout", async () => {
  const controller = new AbortController();
  const aborted = new Error("aborted");
  const fetchImpl = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(aborted));
  })) as unknown as typeof fetch;
  const pending = client(fetchImpl, { maxRetries: 0 }).get("/api/v1/session", { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: unknown) => error === aborted);
});

void test("retryAfterMs accepts both delta-seconds and HTTP-date", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(new KaneraApiError(429, "RATE_LIMITED", "", { retryAfter: "30" }).retryAfterMs(now), 30_000);
  assert.equal(
    new KaneraApiError(429, "RATE_LIMITED", "", { retryAfter: "Thu, 01 Jan 2026 00:00:10 GMT" }).retryAfterMs(now),
    10_000,
  );
  assert.equal(new KaneraApiError(429, "RATE_LIMITED", "", {}).retryAfterMs(now), null);
});

void test("a body that fails mid-stream is a retryable connection error, not a raw stream error", async () => {
  // Headers can arrive before the body does; a connection dropped or stalled while the body streams
  // is the same transport failure as one before the headers, and a read deserves its retry.
  const broken = () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("terminated")); } }));
  const { calls, fetchImpl } = stub([broken, () => json({ ok: true })]);
  assert.deepEqual(await client(fetchImpl, { maxRetries: 1 }).get("/api/v1/session"), { ok: true });
  assert.equal(calls.length, 2);

  const once = stub([broken]);
  await assert.rejects(client(once.fetchImpl, { maxRetries: 0 }).get("/api/v1/session"), KaneraConnectionError);
});

void test("an upload is never retried, even with an idempotency key", async () => {
  // The API skips idempotency for multipart bodies, so the key cannot make a repeat safe: a second
  // attempt after a lost response would attach the file twice.
  const file = { bytes: new Uint8Array([1, 2, 3]), fileName: "a.bin" };
  const key = "11111111-1111-4111-8111-111111111111";
  const failed = stub([json({ code: "INTERNAL", message: "boom" }, 500)]);
  await assert.rejects(client(failed.fetchImpl).upload("/api/v1/cards/x/attachments", file, { idempotencyKey: key }), KaneraApiError);
  assert.equal(failed.calls.length, 1);

  let attempts = 0;
  const dropped = (() => { attempts += 1; return Promise.reject(new TypeError("socket hang up")); }) as unknown as typeof fetch;
  await assert.rejects(client(dropped).upload("/api/v1/cards/x/attachments", file, { idempotencyKey: key }), KaneraConnectionError);
  assert.equal(attempts, 1);
});

void test("an HTTP/2 failure without a reason phrase or problem document still has a message", async () => {
  // HTTP/2 responses carry statusText "" rather than leaving it undefined.
  const { fetchImpl } = stub([new Response("", { status: 502, statusText: "" })]);
  const error = await client(fetchImpl, { maxRetries: 0 }).get("/api/v1/session").catch((e: unknown) => e);
  assert.ok(error instanceof KaneraApiError);
  assert.equal(error.code, "HTTP_502");
  assert.equal(error.message, "the Kanera request failed");
});

void test("workspace template methods call their documented endpoints", async () => {
  const { calls, fetchImpl } = stub([() => json({})]);
  const templates = new WorkspaceTemplates({ http: client(fetchImpl), resolveCard: (reference) => Promise.resolve(reference) });
  const source = { workspaceId: "w1", cardsFromBoardId: "b1" };
  await templates.list();
  await templates.get("t1");
  await templates.preview(source);
  await templates.preview({ workspaceId: "w1" });
  await templates.create({ ...source, name: "Ours" });
  await templates.replaceContent("t1", source);
  await templates.update("t1", { name: "Mine" });
  await templates.delete("t1");
  assert.deepEqual(calls.map(({ url, init }) => [init.method, url.replace("https://api.example.test/api/v1", ""), init.body ?? null]), [
    ["GET", "/workspace-templates", null],
    ["GET", "/workspace-templates/t1", null],
    ["GET", "/workspaces/w1/template-preview?cardsFromBoardId=b1", null],
    ["GET", "/workspaces/w1/template-preview", null],
    ["POST", "/workspace-templates", JSON.stringify({ ...source, name: "Ours" })],
    ["PUT", "/workspace-templates/t1/content", JSON.stringify(source)],
    ["PATCH", "/workspace-templates/t1", JSON.stringify({ name: "Mine" })],
    ["DELETE", "/workspace-templates/t1", null],
  ]);
});
