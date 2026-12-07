import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closeRedis, initRedis } from "../redis.js";
import { FixedWindowRateLimiter } from "./rate-limit.js";

async function limiter() {
  await initRedis();
  return new FixedWindowRateLimiter();
}

void test("wouldLimit reports the next request without consuming the bucket", async () => {
  const rateLimiter = await limiter();
  const key = `api-key-failure:${randomUUID()}`;

  try {
    const policy = { limit: 1, windowMs: 60_000 };
    const preview = await rateLimiter.wouldLimit(key, policy);
    assert.equal(preview.allowed, true);
    assert.equal(preview.remaining, 0);

    const first = await rateLimiter.check(key, policy);
    assert.equal(first.allowed, true);
    assert.equal(first.remaining, 0);

    const second = await rateLimiter.check(key, policy);
    assert.equal(second.allowed, false);
    assert.equal(second.remaining, 0);
  } finally {
    await rateLimiter.close();
  }
});

void test("a queue size of zero rejects over-limit requests immediately", async () => {
  const rateLimiter = await limiter();
  const key = `queued:${randomUUID()}`;
  const policy = { limit: 1, windowMs: 1_000 };
  const options = { queueSize: 0, expiresAt: Date.now() + 10_000 };
  assert.equal((await rateLimiter.queue(key, policy, options)).allowed, true);
  assert.equal((await rateLimiter.queue(key, policy, options)).allowed, false);
});

void test("penalty counts a request without rejecting it", async () => {
  const rateLimiter = await limiter();
  const key = `penalty:${randomUUID()}`;
  const policy = { limit: 1, windowMs: 60_000 };
  await rateLimiter.penalty(key, policy);
  await rateLimiter.penalty(key, policy);
  assert.equal((await rateLimiter.check(key, policy)).allowed, false);
});

after(async () => {
  await closeRedis();
});
