import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { RedisClient } from "../redis.js";
import { registerErrorHandler } from "./errors.js";
import { registerPublicApiIdempotency } from "./public-api-idempotency.js";

class MemoryRedis {
  private readonly values = new Map<string, string>();

  async set(key: string, value: string, ...args: string[]) {
    if (args.includes("NX") && this.values.has(key)) return null;
    this.values.set(key, value);
    return "OK";
  }

  async get(key: string) {
    return this.values.get(key) ?? null;
  }

  async del(key: string) {
    return this.values.delete(key) ? 1 : 0;
  }

  async eval(script: string, _numKeys: number, key: string, expectedOwner: string, nextValue?: string, _ttlSeconds?: string) {
    const raw = this.values.get(key);
    if (!raw) return 0;
    const current = JSON.parse(raw) as { state?: string; owner?: string };
    if (current.state !== "pending" || current.owner !== expectedOwner) return 0;
    if (script.includes("redis.call('DEL'")) {
      this.values.delete(key);
      return 1;
    }
    if (nextValue !== undefined) {
      this.values.set(key, nextValue);
      return 1;
    }
    return 0;
  }
}

async function buildServer() {
  const app = Fastify({ logger: false });
  let writes = 0;
  app.addHook("preHandler", async (req) => {
    req.auth = { sub: "user-1", cid: "client-1", role: "member", apiKeyId: "key-1" };
  });
  registerPublicApiIdempotency(app, { redis: new MemoryRedis() as unknown as RedisClient });
  registerErrorHandler(app, { service: "public-api" });
  app.post("/items", async (req, reply) => {
    writes += 1;
    return reply.status(201).send({ writes, body: req.body });
  });
  await app.ready();
  return { app, writes: () => writes };
}

void test("replays an idempotent JSON mutation without running its handler twice", async () => {
  const { app, writes } = await buildServer();
  const request = {
    method: "POST" as const,
    url: "/items",
    headers: { "idempotency-key": "create-item-1" },
    payload: { title: "First" },
  };

  const first = await app.inject(request);
  const replay = await app.inject(request);

  assert.equal(first.statusCode, 201);
  assert.deepEqual(replay.json(), first.json());
  assert.equal(replay.headers["idempotency-replayed"], "true");
  assert.equal(writes(), 1);
  await app.close();
});

void test("rejects reuse of an idempotency key for a different request", async () => {
  const { app, writes } = await buildServer();
  await app.inject({
    method: "POST",
    url: "/items",
    headers: { "idempotency-key": "create-item-1" },
    payload: { title: "First" },
  });
  const conflict = await app.inject({
    method: "POST",
    url: "/items",
    headers: { "idempotency-key": "create-item-1" },
    payload: { title: "Different" },
  });

  assert.equal(conflict.statusCode, 409);
  assert.deepEqual(conflict.json(), { code: "CONFLICT", message: "Idempotency-Key was already used for a different request" });
  assert.equal(writes(), 1);
  await app.close();
});

void test("a rate-limited attempt is not replayed, so a retry with the same key runs", async () => {
  const app = Fastify({ logger: false });
  let calls = 0;
  app.addHook("preHandler", async (req) => {
    req.auth = { sub: "user-1", cid: "client-1", role: "member", apiKeyId: "key-1" };
  });
  registerPublicApiIdempotency(app, { redis: new MemoryRedis() as unknown as RedisClient });
  registerErrorHandler(app, { service: "public-api" });
  app.post("/items", async (_req, reply) => {
    calls += 1;
    // The organisation bucket is charged inside the handler, after the key was claimed.
    if (calls === 1) return reply.status(429).send({ code: "RATE_LIMITED", message: "rate limit exceeded" });
    return reply.status(201).send({ calls });
  });
  await app.ready();
  const request = { method: "POST" as const, url: "/items", headers: { "idempotency-key": "retry-me" }, payload: { title: "x" } };

  assert.equal((await app.inject(request)).statusCode, 429);
  const retried = await app.inject(request);
  assert.equal(retried.statusCode, 201);
  assert.equal(retried.headers["idempotency-replayed"], undefined);
  assert.equal(calls, 2);
  await app.close();
});

void test("a pending claim expires within minutes, not with the 24-hour replay window", async () => {
  const ttls: number[] = [];
  const redis = new MemoryRedis();
  const recording = {
    set: (key: string, value: string, ...args: string[]) => {
      const ex = args.indexOf("EX");
      if (value.includes('"pending"') && ex >= 0) ttls.push(Number(args[ex + 1]));
      return redis.set(key, value, ...args);
    },
    get: (key: string) => redis.get(key),
    del: (key: string) => redis.del(key),
    eval: (script: string, numKeys: number, key: string, expected: string, nextValue?: string, ttlSeconds?: string) =>
      redis.eval(script, numKeys, key, expected, nextValue, ttlSeconds),
  };
  const app = Fastify({ logger: false });
  app.addHook("preHandler", async (req) => {
    req.auth = { sub: "user-1", cid: "client-1", role: "member", apiKeyId: "key-1" };
  });
  registerPublicApiIdempotency(app, { redis: recording as unknown as RedisClient });
  app.post("/items", async (_req, reply) => reply.status(201).send({}));
  await app.ready();
  await app.inject({ method: "POST", url: "/items", headers: { "idempotency-key": "k" }, payload: {} });
  assert.equal(ttls.length, 1);
  assert.ok(ttls[0]! <= 300, `pending TTL was ${ttls[0]}s`);
  await app.close();
});
