import cookie from "@fastify/cookie";
import cors, { type FastifyCorsOptions } from "@fastify/cors";
import helmet, { type FastifyHelmetOptions } from "@fastify/helmet";
import { fastifyRequestContext, requestContext, type RequestContextData } from "@fastify/request-context";
import sensible from "@fastify/sensible";
import Fastify from "fastify";
import type { FastifyError, FastifyReply, FastifyRequest, FastifyServerOptions, RawServerDefault } from "fastify";
import type { ResSerializerReply } from "fastify/types/logger.js";
import { randomUUID } from "node:crypto";
import { env } from "../env.js";
import { registerSecurityHeaderFallbacks } from "./security-headers.js";

declare module "@fastify/request-context" {
  interface RequestContextData {
    requestId: string;
    requestStartedAt?: number;
    clientId?: string;
    userId?: string;
    // Admin request tracing. Distinct from the tenant clientId/userId keys: an admin request has an
    // adminUserId, not a tenant identity.
    adminUserId?: string;
  }
}

export const REQUEST_ID_HEADER = "x-request-id";
const DEFAULT_BODY_LIMIT_BYTES = 1024 * 1024;
const DEFAULT_LOG_LEVEL = env.NODE_ENV === "development" ? "debug" : "info";

/**
 * One redaction list for every process (app, public API, admin, worker). The processes reuse the
 * same route modules and auth helpers, so any field one of them may log is a field all of them may
 * log; per-server lists drifted apart and left some secrets unredacted on some surfaces. App DTOs use
 * camelCase, OAuth form bodies snake_case. The cookie header carries refresh tokens (tenant and admin),
 * which are bearer-equivalent credentials.
 */
const LOGGER_REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers[\"x-kanera-mcp-secret\"]",
  "*.authorization",
  "*.password",
  "*.secret",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.resetUrl",
  "*.code",
  "*.generatedWebhookSecret",
  "*.otpauthUri",
  "*.recoveryCodes",
  "*.access_token",
  "*.refresh_token",
  "*.device_code",
  "*.client_secret",
  "*.code_verifier",
] as const;

const DEVELOPMENT_LOG_SERIALIZERS = {
  err(error: FastifyError) {
    return {
      type: error.name,
      message: error.message,
      stack: error.stack ?? "",
      ...(error.code ? { code: error.code } : {}),
      ...(error.statusCode ? { statusCode: error.statusCode } : {}),
    };
  },
  req(request: FastifyRequest) {
    return { method: request.method, url: request.url };
  },
  res(reply: ResSerializerReply<RawServerDefault, FastifyReply>) {
    return { statusCode: reply.statusCode, method: reply.request?.method, url: reply.request?.url };
  },
};

/**
 * `*.code` must stay redacted (OAuth authorization codes, MFA codes), but that path also matches the
 * `code` of a logged error (`err.code`, `error.code`), hiding ECONNREFUSED, SQLSTATE and SMTP codes
 * that diagnose most failures. Error codes are not secrets, so lift them to a top-level `errorCode`
 * before redaction runs. Only Error instances qualify, so a plain object's `code` is never copied.
 */
function liftErrorCode(object: Record<string, unknown>): Record<string, unknown> {
  if ("errorCode" in object) return object;
  for (const key of ["err", "error"]) {
    const value = object[key];
    if (!Error.isError(value)) continue;
    const code = (value as Error & { code?: unknown }).code;
    if (typeof code === "string" || typeof code === "number") return { ...object, errorCode: code };
  }
  return object;
}

/** Logger options shared by every process; `mixin` adds per-request identity from request context. */
export function defaultLoggerOptions(mixin?: () => Record<string, unknown>) {
  return {
    level: DEFAULT_LOG_LEVEL,
    ...(env.NODE_ENV === "development"
      ? { transport: { target: "pino-pretty" }, serializers: DEVELOPMENT_LOG_SERIALIZERS }
      : {}),
    redact: { paths: [...LOGGER_REDACT_PATHS], censor: "[REDACTED]" },
    formatters: { log: liftErrorCode },
    ...(mixin ? { mixin } : {}),
  } satisfies Exclude<FastifyServerOptions["logger"], boolean | undefined>;
}

type ContextKey = "requestId" | "clientId" | "userId" | "adminUserId";

/** Stamps the given request-context keys on every log line written while they are set. */
export function requestContextLogMixin(keys: readonly ContextKey[]) {
  return () => {
    const fields: Record<string, unknown> = {};
    for (const key of keys) {
      const value = requestContext.get(key);
      if (value) fields[key] = value;
    }
    return fields;
  };
}

export interface BaseApiServerOptions {
  /** Test override; undefined selects the shared default logger. */
  logger?: FastifyServerOptions["logger"];
  trustProxy: FastifyServerOptions["trustProxy"];
  slowRequestLogMs: number;
  /** Request-context keys stamped on every log line, when set. */
  logContextKeys: readonly ContextKey[];
  /** Extra request-context defaults (realtime routing, analytics country, …). */
  requestContextDefaults?: (req: FastifyRequest) => Partial<RequestContextData>;
  /** Extra fields for the slow-request log line. */
  slowRequestFields?: (req: FastifyRequest) => Record<string, unknown>;
  helmet: FastifyHelmetOptions;
  cors: FastifyCorsOptions;
}

/**
 * Fastify instance with the bootstrap every API process needs, in one order: logger and redaction,
 * request ids, request context, the slow-request log, security headers, CORS, cookies and sensible.
 * Each server adds its own auth, body parsers, error handler and routes after this.
 */
export async function createBaseApiServer(options: BaseApiServerOptions) {
  const app = Fastify({
    bodyLimit: DEFAULT_BODY_LIMIT_BYTES,
    trustProxy: options.trustProxy,
    logger: options.logger ?? defaultLoggerOptions(requestContextLogMixin(options.logContextKeys)),
    genReqId: () => randomUUID(),
    requestIdHeader: REQUEST_ID_HEADER,
  });

  await app.register(fastifyRequestContext, {
    defaultStoreValues: (req) => ({
      requestId: req.id,
      requestStartedAt: performance.now(),
      ...options.requestContextDefaults?.(req),
    }),
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header(REQUEST_ID_HEADER, req.id);
    return payload;
  });
  app.addHook("onResponse", async (req, reply) => {
    const started = requestStartedAt();
    if (options.slowRequestLogMs === 0 || started === undefined) return;
    const durationMs = performance.now() - started;
    if (durationMs < options.slowRequestLogMs) return;
    // Per-request forensic record (exact url + requestId), shipped to Loki by Alloy. Aggregate latency
    // alerting lives in Grafana (p95 rule); we deliberately do NOT also fire a per-request ops webhook,
    // which would be noisy and overlap the metric. See DEPLOY.md "Monitoring".
    req.log.warn({
      durationMs: Math.round(durationMs),
      method: req.method,
      url: req.url,
      statusCode: reply.statusCode,
      ...options.slowRequestFields?.(req),
    }, "slow request");
  });

  /** When the current request started, for handler timing (stamped as its request context opens). */
  function requestStartedAt(): number | undefined {
    return requestContext.get("requestStartedAt");
  }

  await app.register(helmet, options.helmet);
  registerSecurityHeaderFallbacks(app);
  await app.register(cors, options.cors);
  await app.register(cookie);
  await app.register(sensible);

  return { app, requestStartedAt };
}
