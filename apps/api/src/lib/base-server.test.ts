import assert from "node:assert/strict";
import Fastify from "fastify";
import { Writable } from "node:stream";
import { test } from "node:test";
import { requestContext } from "@fastify/request-context";
import { createBaseApiServer, defaultLoggerOptions, REQUEST_ID_HEADER, requestContextLogMixin } from "./base-server.js";

function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  return { lines, stream };
}

void test("every API process redacts the same secrets", async () => {
  const { lines, stream } = captureLogs();
  const { app } = await createBaseApiServer({
    // The production logger config with only the destination swapped, so this checks the real list.
    logger: { ...defaultLoggerOptions(requestContextLogMixin(["requestId", "userId", "adminUserId"])), level: "info", stream },
    trustProxy: false,
    slowRequestLogMs: 0,
    logContextKeys: ["requestId"],
    helmet: {},
    cors: { origin: false },
  });
  app.get("/probe", async (req) => {
    requestContext.set("userId", "user-1");
    req.log.info({ body: { password: "hunter2", refresh_token: "rt", otpauthUri: "otpauth://x", name: "kept" } }, "probe");
    return { ok: true };
  });
  try {
    const response = await app.inject({ method: "GET", url: "/probe" });
    assert.ok(response.headers[REQUEST_ID_HEADER], "request id header is set");
    const probe = lines.find((line) => line.msg === "probe");
    assert.deepEqual(probe?.body, { password: "[REDACTED]", refresh_token: "[REDACTED]", otpauthUri: "[REDACTED]", name: "kept" });
    // Request identity rides on every line; unset keys are left off rather than logged empty.
    assert.equal(probe?.requestId, response.headers[REQUEST_ID_HEADER]);
    assert.equal(probe?.userId, "user-1");
    assert.equal("adminUserId" in probe!, false);
  } finally {
    await app.close();
  }
});

void test("the slow-request log carries the server's extra fields", async () => {
  const { lines, stream } = captureLogs();
  const { app } = await createBaseApiServer({
    logger: { level: "info", stream },
    trustProxy: false,
    slowRequestLogMs: 1,
    logContextKeys: ["requestId"],
    slowRequestFields: () => ({ rateLimitWaitMs: 7 }),
    helmet: {},
    cors: { origin: false },
  });
  app.get("/slow", async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { ok: true };
  });
  try {
    const before = performance.now();
    await app.inject({ method: "GET", url: "/slow" });
    const elapsed = performance.now() - before;
    const slow = lines.find((line) => line.msg === "slow request");
    assert.equal(slow?.url, "/slow");
    assert.equal(slow?.statusCode, 200);
    assert.equal(slow?.rateLimitWaitMs, 7);
    assert.ok(typeof slow?.durationMs === "number" && slow.durationMs >= 1 && slow.durationMs <= Math.ceil(elapsed), "duration is the elapsed time");
  } finally {
    await app.close();
  }
});

void test("fast requests and a zero threshold write no slow-request line, and context defaults apply", async () => {
  for (const slowRequestLogMs of [0, 60_000]) {
    const { lines, stream } = captureLogs();
    const { app } = await createBaseApiServer({
      logger: { level: "info", stream },
      trustProxy: false,
      slowRequestLogMs,
      logContextKeys: ["requestId"],
      requestContextDefaults: () => ({ realtimeOutboxOnly: true }),
      helmet: {},
      cors: { origin: false },
    });
    app.get("/ctx", async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
      return { outboxOnly: requestContext.get("realtimeOutboxOnly") ?? null };
    });
    try {
      const response = await app.inject({ method: "GET", url: "/ctx" });
      assert.deepEqual(response.json(), { outboxOnly: true });
      assert.equal(lines.some((line) => line.msg === "slow request"), false, `threshold ${slowRequestLogMs}`);
    } finally {
      await app.close();
    }
  }
});

void test("logged error codes stay readable while other `code` fields stay redacted", () => {
  const { lines, stream } = captureLogs();
  const log = Fastify({ logger: { ...defaultLoggerOptions(), level: "info", stream } }).log;
  log.error({ err: Object.assign(new Error("connect refused"), { code: "ECONNREFUSED" }) }, "with err");
  log.error({ error: Object.assign(new Error("deadlock"), { code: 40001 }) }, "with error");
  log.warn({ body: { code: "123456" } }, "with body code");
  log.warn({ err: new Error("no code") }, "without code");
  log.warn({ errorCode: "SMTP_550", err: Object.assign(new Error("rejected"), { code: "EENVELOPE" }) }, "explicit code");

  const line = (msg: string) => lines.find((entry) => entry.msg === msg)!;
  assert.equal(line("with err").errorCode, "ECONNREFUSED");
  assert.equal((line("with err").err as { code: string }).code, "[REDACTED]", "the redaction path itself is unchanged");
  assert.equal(line("with error").errorCode, 40001);
  // A plain object's `code` (an MFA or OAuth code) is never lifted out of redaction.
  assert.equal(line("with body code").errorCode, undefined);
  assert.deepEqual(line("with body code").body, { code: "[REDACTED]" });
  assert.equal(line("without code").errorCode, undefined);
  assert.equal(line("explicit code").errorCode, "SMTP_550", "a caller's own errorCode wins");
});
