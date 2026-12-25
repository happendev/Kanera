import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { badRequest, conflict } from "./errors.js";
import { getRedis, type RedisClient } from "../redis.js";

const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
// A pending claim only has to outlive one request. If the process dies mid-request the claim must
// lapse quickly, or every retry of that key would be refused as "in progress" for a whole day.
const PENDING_TTL_SECONDS = 120;
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

interface PendingRecord {
  state: "pending";
  fingerprint: string;
  owner: string;
}

interface CompleteRecord {
  state: "complete";
  fingerprint: string;
  statusCode: number;
  contentType?: string;
  location?: string;
  body: string;
}

type IdempotencyRecord = PendingRecord | CompleteRecord;

interface OwnedRequest {
  redisKey: string;
  fingerprint: string;
  owner: string;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}

function requestFingerprint(req: FastifyRequest): string {
  return createHash("sha256")
    .update(req.method)
    .update("\0")
    .update(req.url)
    .update("\0")
    .update(stableJson(req.body))
    .digest("hex");
}

function storageKey(req: FastifyRequest, idempotencyKey: string): string {
  // Keys are identity-scoped so one user's retry token cannot reveal or replay another user's response.
  const principal = `${req.auth.cid}:${req.auth.apiKeyId ?? req.auth.sub}`;
  const digest = createHash("sha256").update(principal).update("\0").update(idempotencyKey).digest("hex");
  return `public-api:idempotency:${digest}`;
}

function parseRecord(value: string | null): IdempotencyRecord | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<IdempotencyRecord>;
    if (parsed.state !== "pending" && parsed.state !== "complete") return null;
    return parsed as IdempotencyRecord;
  } catch {
    return null;
  }
}

function replay(reply: FastifyReply, record: CompleteRecord) {
  reply.header("Idempotency-Replayed", "true");
  if (record.contentType) reply.header("Content-Type", record.contentType);
  if (record.location) reply.header("Location", record.location);
  return reply.status(record.statusCode).send(record.body);
}

export function registerPublicApiIdempotency(app: FastifyInstance, options: { redis?: RedisClient } = {}) {
  const redis = options.redis ?? getRedis();
  const ownedRequests = new WeakMap<FastifyRequest, OwnedRequest>();

  app.addHook("preHandler", async (req, reply) => {
    if (!MUTATION_METHODS.has(req.method) || req.headers["content-type"]?.toLowerCase().startsWith("multipart/form-data")) return;
    const header = req.headers["idempotency-key"];
    if (header === undefined) return;
    if (typeof header !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(header)) {
      throw badRequest("Idempotency-Key must contain 1 to 255 visible ASCII characters");
    }

    const fingerprint = requestFingerprint(req);
    const redisKey = storageKey(req, header);
    const owner = randomUUID();
    const pending: PendingRecord = { state: "pending", fingerprint, owner };
    const claimed = await redis.set(redisKey, JSON.stringify(pending), "EX", PENDING_TTL_SECONDS, "NX");
    if (claimed === "OK") {
      ownedRequests.set(req, { redisKey, fingerprint, owner });
      return;
    }

    const existing = parseRecord(await redis.get(redisKey));
    if (!existing) {
      // An expired or malformed entry is safe to retry as a fresh request.
      const reclaimed = await redis.set(redisKey, JSON.stringify(pending), "EX", PENDING_TTL_SECONDS, "NX");
      if (reclaimed === "OK") {
        ownedRequests.set(req, { redisKey, fingerprint, owner });
        return;
      }
      throw conflict("an idempotent request with this key is already in progress");
    }
    if (existing.fingerprint !== fingerprint) {
      throw conflict("Idempotency-Key was already used for a different request");
    }
    if (existing.state === "pending") {
      throw conflict("an idempotent request with this key is already in progress");
    }
    return replay(reply, existing);
  });

const RELEASE_IF_OWNER_LUA = `
local current = redis.call('GET', KEYS[1])
if not current then return 0 end
local ok, decoded = pcall(cjson.decode, current)
if not ok or decoded.state ~= 'pending' or decoded.owner ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;

const COMPLETE_IF_OWNER_LUA = `
local current = redis.call('GET', KEYS[1])
if not current then return 0 end
local ok, decoded = pcall(cjson.decode, current)
if not ok or decoded.state ~= 'pending' or decoded.owner ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
return 1
`;

  app.addHook("onSend", async (req, reply, payload) => {
    const owned = ownedRequests.get(req);
    if (!owned) return payload;

    if (reply.statusCode >= 500 || reply.statusCode === 429) {
      // Server failures and rate limits (including organisation buckets charged inside handlers)
      // are transient and the write did not happen; release atomically if we still own the lock.
      await redis.eval(RELEASE_IF_OWNER_LUA, 1, owned.redisKey, owned.owner);
      return payload;
    }

    const contentType = reply.getHeader("content-type")?.toString();
    const location = reply.getHeader("location")?.toString();
    const complete: CompleteRecord = {
      state: "complete",
      fingerprint: owned.fingerprint,
      statusCode: reply.statusCode,
      ...(contentType ? { contentType } : {}),
      ...(location ? { location } : {}),
      body: typeof payload === "string" ? payload : payload?.toString() ?? "",
    };
    await redis.eval(
      COMPLETE_IF_OWNER_LUA,
      1,
      owned.redisKey,
      owned.owner,
      JSON.stringify(complete),
      String(IDEMPOTENCY_TTL_SECONDS),
    );
    return payload;
  });
}
