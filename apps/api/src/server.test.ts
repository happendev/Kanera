import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTestServer } from "./test/server.js";

void test("GET /health includes browser security headers", async () => {
  const app = await buildTestServer();

  const response = await app.inject({ method: "GET", url: "/health" });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["strict-transport-security"], "max-age=31536000; includeSubDomains");
  assert.equal(response.headers["x-frame-options"], "SAMEORIGIN");
  assert.equal(response.headers["x-content-type-options"], "nosniff");
  assert.equal(response.headers["referrer-policy"], "strict-origin-when-cross-origin");
  assert.match(response.headers["permissions-policy"]?.toString() ?? "", /camera=\(\)/);
  assert.equal(response.headers["content-security-policy"], "default-src 'none';base-uri 'none';frame-ancestors 'self'");
});
