import assert from "node:assert/strict";
import test from "node:test";
import { KaneraApiError, KaneraClient } from "./kanera-client.js";

void test("maps public API auth errors without leaking response bodies", async () => {
  const client = new KaneraClient({
    baseUrl: "https://api.example.test",
    apiKey: "kanera_live_test",
    fetchImpl: async () => new Response(JSON.stringify({ code: "FORBIDDEN", message: "forbidden" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    }),
  });

  await assert.rejects(
    client.get("/api/v1/workspaces"),
    (error) => error instanceof KaneraApiError && error.status === 403 && error.code === "FORBIDDEN",
  );
});

void test("maps non-JSON public API failures to structured errors", async () => {
  const client = new KaneraClient({
    baseUrl: "https://api.example.test",
    apiKey: "kanera_live_test",
    fetchImpl: async () => new Response("<html>bad gateway</html>", {
      status: 502,
      statusText: "Bad Gateway",
      headers: { "content-type": "text/html", "retry-after": "30" },
    }),
  });

  await assert.rejects(
    client.get("/api/v1/workspaces"),
    (error) =>
      error instanceof KaneraApiError
      && error.status === 502
      && error.code === "PUBLIC_API_ERROR"
      && error.message === "Bad Gateway"
      && error.retryAfter === "30",
  );
});

void test("marks public API requests as official MCP traffic", async () => {
  const requestedHeaders: Headers[] = [];
  const client = new KaneraClient({
    baseUrl: "https://api.example.test",
    apiKey: "kanera_live_test",
    fetchImpl: async (_input, init) => {
      requestedHeaders.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  await client.post("/api/v1/workspaces", { name: "Delivery" });

  assert.equal(requestedHeaders[0]?.get("x-kanera-client"), "mcp");
  assert.equal(requestedHeaders[0]?.get("authorization"), "Bearer kanera_live_test");
});

void test("propagates replay protection only to JSON mutations", async () => {
  const requestedHeaders: Headers[] = [];
  const client = new KaneraClient({
    baseUrl: "https://api.example.test",
    apiKey: "kanera_live_test",
    idempotencyKey: "33333333-3333-4333-8333-333333333333",
    fetchImpl: async (_input, init) => {
      requestedHeaders.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  await client.get("/api/v1/session");
  await client.post("/api/v1/workspaces", { name: "Delivery" });

  assert.equal(requestedHeaders[0]?.get("idempotency-key"), null);
  assert.equal(requestedHeaders[1]?.get("idempotency-key"), "33333333-3333-4333-8333-333333333333");
});

void test("each write in one tool call gets its own replay key, re-derived identically on retry", async () => {
  const keysFor = async () => {
    const keys: Array<string | null> = [];
    const client = new KaneraClient({
      baseUrl: "https://api.example.test",
      apiKey: "kanera_live_test",
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      fetchImpl: async (_input, init) => {
        keys.push(new Headers(init?.headers).get("idempotency-key"));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    // cards.create with relations: the create, then one POST per relation and a cleanup DELETE.
    await client.post("/api/v1/cards", { title: "A" });
    await client.get("/api/v1/cards/x");
    await client.post("/api/v1/cards/x/relations", { targetCardId: "y" });
    await client.post("/api/v1/cards/x/relations", { targetCardId: "z" });
    await client.delete("/api/v1/cards/x/relations/r");
    return keys;
  };

  const first = await keysFor();
  const base = "33333333-3333-4333-8333-333333333333";
  assert.deepEqual(first, [base, null, `${base}.1`, `${base}.2`, `${base}.3`]);
  assert.deepEqual(await keysFor(), first, "a retried call replays the same per-step keys");
});

void test("maps network failures and client cancellation to actionable MCP errors", async () => {
  const unavailable = new KaneraClient({
    baseUrl: "https://api.example.test",
    apiKey: "kanera_live_test",
    fetchImpl: async () => { throw new TypeError("fetch failed"); },
  });
  await assert.rejects(
    unavailable.get("/api/v1/session"),
    (error) => error instanceof KaneraApiError && error.status === 503 && error.code === "UPSTREAM_UNAVAILABLE",
  );

  const controller = new AbortController();
  controller.abort();
  const cancelled = new KaneraClient({
    baseUrl: "https://api.example.test",
    apiKey: "kanera_live_test",
    signal: controller.signal,
    fetchImpl: async () => { throw new DOMException("aborted", "AbortError"); },
  });
  await assert.rejects(
    cancelled.get("/api/v1/session"),
    (error) => error instanceof KaneraApiError && error.status === 499 && error.code === "REQUEST_CANCELLED",
  );
});

void test("maps interrupted response bodies with the same network, timeout and cancellation semantics", async () => {
  // Fetch has delivered headers; failing the body stream exercises a different boundary from a
  // rejected fetch promise. A raw rejection here would bypass batch partial-success handling.
  for (const scenario of [
    { error: new TypeError("socket terminated"), status: 503, code: "UPSTREAM_UNAVAILABLE", cancelled: false },
    { error: new DOMException("timed out", "TimeoutError"), status: 504, code: "UPSTREAM_TIMEOUT", cancelled: false },
    { error: new DOMException("aborted", "AbortError"), status: 499, code: "REQUEST_CANCELLED", cancelled: true },
  ]) {
    const controller = new AbortController();
    const client = new KaneraClient({
      baseUrl: "https://api.example.test",
      apiKey: "kanera_live_test",
      signal: controller.signal,
      fetchImpl: async () => new Response(new ReadableStream({
        pull(stream) {
          if (scenario.cancelled) controller.abort();
          stream.error(scenario.error);
        },
      }), { status: 200 }),
    });
    await assert.rejects(client.get("/api/v1/session"), (error) => error instanceof KaneraApiError
      && error.status === scenario.status && error.code === scenario.code, scenario.code);
  }
});

