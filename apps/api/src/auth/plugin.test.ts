import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import Fastify from "fastify";
import "../test/setup.js";
import { trackTestServer } from "../test/server.js";

async function buildAuthPluginTestServer() {
  const [{ default: authPlugin }, { registerErrorHandler }] = await Promise.all([
    import("./plugin.js"),
    import("../lib/errors.js"),
  ]);
  const app = trackTestServer(Fastify({ logger: false }));
  await app.register(authPlugin);
  registerErrorHandler(app);
  app.get("/protected", { preHandler: app.authenticate }, async (req) => ({ auth: req.auth }));
  return app;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signJwtWithSecret(payload: Record<string, unknown>, secret: string): string {
  const encodedHeader = base64UrlJson({ alg: "HS256", typ: "JWT" });
  const encodedPayload = base64UrlJson(payload);
  const signature = crypto.createHmac("sha256", secret).update(`${encodedHeader}.${encodedPayload}`).digest("base64url");
  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

// The web client renews on any 401, so the reason is what lets logs and metrics tell routine
// five-minute expiry apart from a request that never carried, or carried a forged, credential.
void test("protected routes distinguish expired credentials from invalid tokens", async () => {
  const app = await buildAuthPluginTestServer();
  const { env } = await import("../env.js");
  const invalid = await app.inject({ method: "GET", url: "/protected", headers: { authorization: "Bearer not-a-jwt" } });
  assert.equal(invalid.statusCode, 401);
  assert.equal(invalid.json().reason, "token_invalid");
  const issuedAt = Math.floor(Date.now() / 1000) - 600;
  const expiredToken = signJwtWithSecret(
    { sub: "user-1", cid: "client-1", role: "member", iat: issuedAt, exp: issuedAt + 300 },
    env.JWT_SECRET,
  );

  const response = await app.inject({
    method: "GET",
    url: "/protected",
    headers: { authorization: `Bearer ${expiredToken}` },
  });

  assert.equal(response.statusCode, 401);
  assert.deepEqual(response.json(), { code: "UNAUTHORIZED", message: "unauthorized", reason: "token_expired" });
});
