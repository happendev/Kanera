import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPublicApiServer, type PublicApiRateLimitOptions } from "./public-api-server.js";
import { trackTestServer } from "./test/server.js";

async function buildPublicTestServer(rateLimit?: PublicApiRateLimitOptions) {
  const app = await buildPublicApiServer({
    enableWebhookDeliveryScheduler: false,
    logger: false,
    rateLimit,
    slowRequestLogMs: -1,
    uploadsDir: ".tmp/test-public-uploads",
  });
  return trackTestServer(app);
}

void test("public API responses include browser security headers without breaking docs CSP", async () => {
  const app = await buildPublicTestServer();

  const jsonResponse = await app.inject({ method: "GET", url: "/openapi.json" });
  assert.equal(jsonResponse.statusCode, 200);
  assert.equal(jsonResponse.headers["strict-transport-security"], "max-age=31536000; includeSubDomains");
  assert.equal(jsonResponse.headers["x-frame-options"], "SAMEORIGIN");
  assert.equal(jsonResponse.headers["x-content-type-options"], "nosniff");
  assert.equal(jsonResponse.headers["referrer-policy"], "strict-origin-when-cross-origin");
  assert.match(jsonResponse.headers["permissions-policy"]?.toString() ?? "", /camera=\(\)/);
  assert.equal(jsonResponse.headers["content-security-policy"], "default-src 'none'; base-uri 'none'; frame-ancestors 'self'");

  const docsResponse = await app.inject({ method: "GET", url: "/docs/" });
  assert.equal(docsResponse.statusCode, 200);
  assert.match(docsResponse.headers["content-type"]?.toString() ?? "", /text\/html/);
  assert.equal(docsResponse.headers["content-security-policy"], undefined);
});

void test("public API exposes board discovery without the app home route", async () => {
  const app = await buildPublicTestServer();

  const boardsResponse = await app.inject({ method: "GET", url: "/api/v1/boards" });
  assert.equal(boardsResponse.statusCode, 401);

  const homeResponse = await app.inject({ method: "GET", url: "/api/v1/home/boards" });
  assert.equal(homeResponse.statusCode, 404);
  const globalWorkQuery = await app.inject({ method: "POST", url: "/api/v1/work/cards/query", payload: {} });
  assert.equal(globalWorkQuery.statusCode, 401);
  const agentSearch = await app.inject({ method: "POST", url: "/api/v1/search/query", payload: {} });
  assert.equal(agentSearch.statusCode, 401);
  const workHistory = await app.inject({ method: "POST", url: "/api/v1/work/history/query", payload: {} });
  assert.equal(workHistory.statusCode, 401);
  const portfolioQuery = await app.inject({ method: "POST", url: "/api/v1/work/portfolio/query", payload: {} });
  assert.equal(portfolioQuery.statusCode, 401);
  const globalWorkSeparators = await app.inject({ method: "GET", url: "/api/v1/global-work-separators/example" });
  assert.equal(globalWorkSeparators.statusCode, 404);
  // Priority ("Up next") queues ARE part of the public surface, unlike the app-layout separators
  // above: integrations and agents are expected to read and curate what a user works on next.
  const cardPriorities = await app.inject({ method: "DELETE", url: "/api/v1/card-priorities/example" });
  assert.equal(cardPriorities.statusCode, 401);
  const workPriorities = await app.inject({ method: "GET", url: "/api/v1/work/priorities/example" });
  assert.equal(workPriorities.statusCode, 401);
});

void test("public helper routes are rate limited by IP with standard headers", async () => {
  const app = await buildPublicTestServer({ ipLimitPerMinute: 1, windowMs: 60_000 });

  const first = await app.inject({ method: "GET", url: "/openapi.json" });
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers["ratelimit-limit"], "1");
  assert.equal(first.headers["ratelimit-remaining"], "0");
  assert.ok(first.headers["ratelimit-reset"]);
  assert.equal(first.headers["retry-after"], undefined);

  const limited = await app.inject({ method: "GET", url: "/webhook-event-types" });
  assert.equal(limited.statusCode, 429);
  assert.deepEqual(limited.json(), { code: "RATE_LIMITED", message: "rate limit exceeded" });
  assert.equal(limited.headers["ratelimit-limit"], "1");
  assert.equal(limited.headers["ratelimit-remaining"], "0");
  assert.ok(limited.headers["ratelimit-reset"]);
  assert.ok(limited.headers["retry-after"]);
});

void test("public API health and OPTIONS requests do not count against rate limits", async () => {
  const app = await buildPublicTestServer({ ipLimitPerMinute: 1, windowMs: 60_000 });

  for (let i = 0; i < 3; i += 1) {
    const health = await app.inject({ method: "GET", url: "/health" });
    assert.equal(health.statusCode, 200);
    assert.equal(health.headers["ratelimit-limit"], undefined);
  }

  const options = await app.inject({ method: "OPTIONS", url: "/openapi.json" });
  assert.notEqual(options.statusCode, 429);

  const firstCounted = await app.inject({ method: "GET", url: "/openapi.json" });
  assert.equal(firstCounted.statusCode, 200);

  const limited = await app.inject({ method: "GET", url: "/webhook-event-types" });
  assert.equal(limited.statusCode, 429);
});

void test("public API requests without API-key auth are rate limited by IP", async () => {
  const app = await buildPublicTestServer({ ipLimitPerMinute: 1, windowMs: 60_000 });

  const first = await app.inject({ method: "GET", url: "/api/v1/workspaces" });
  assert.equal(first.statusCode, 401);
  assert.equal(first.headers["ratelimit-limit"], "1");
  assert.equal(first.headers["ratelimit-remaining"], "0");

  const limited = await app.inject({ method: "GET", url: "/api/v1/workspaces" });
  assert.equal(limited.statusCode, 429);
  assert.deepEqual(limited.json(), { code: "RATE_LIMITED", message: "rate limit exceeded" });
});
