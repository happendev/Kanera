import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { resolveClientIp } from "@kanera/shared/client-ip";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { env } from "./env.js";
import { McpDistributedRateLimiter, type DistributedRateLimitResult } from "./distributed-rate-limit.js";
import { initMcpMetrics, mcpAuthFailures, mcpMetricsResponse, observeMcpHttpRequest, trackActiveMcpRequest } from "./metrics.js";
import { KaneraApiError, KaneraClient } from "./kanera-client.js";
import { createKaneraMcpServer, credentialCatalog, sdkLogger } from "./server.js";
import { MCP_RESOURCE_SCOPES, mcpAuthorizationChallenge, mcpResourceIdentifier, type McpToolNameStyle } from "./oauth.js";

export { mcpAuthorizationChallenge } from "./oauth.js";

const require = createRequire(import.meta.url);
const mcpPackage = require("../package.json") as { version: string };

class RequestBodyError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 413,
  ) {
    super(message);
  }
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;
    const contentLength = Number(req.headers["content-length"]);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      reject(new RequestBodyError("request body too large", 413));
      return;
    }
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        req.pause();
        reject(new RequestBodyError("request body too large", 413));
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (!body) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(body) as unknown);
      } catch (error) {
        reject(new RequestBodyError(error instanceof Error ? error.message : String(error), 400));
      }
    });
    req.on("error", reject);
  });
}

/** Null for a request target the URL parser rejects (`//`, `//[`), which must not reach routing. */
export function mcpRequestPathname(url: string | undefined) {
  try {
    return new URL(url ?? "/", "http://localhost").pathname;
  } catch {
    return null;
  }
}

/**
 * `?tool_names=underscore` on the endpoint URL serves cards_get instead of cards.get, for hosts
 * that reject dots in tool names (Google Antigravity). A query flag rather than a header because
 * every host lets the user paste a URL, while custom headers are not universal. Anything else
 * keeps the canonical dotted names.
 */
function mcpToolNameStyle(url: string | undefined): McpToolNameStyle | undefined {
  try {
    return new URL(url ?? "/", "http://localhost").searchParams.get("tool_names") === "underscore" ? "underscore" : undefined;
  } catch {
    return undefined;
  }
}

type RateLimitEntry = { count: number; resetAt: number };

type McpTokenExchange = (token: string, resource: string) => Promise<string>;

export class McpTokenExchangeError extends Error {
  constructor(readonly retryable: boolean) {
    super(retryable ? "MCP token exchange temporarily unavailable" : "invalid or expired MCP access token");
  }
}

async function exchangeMcpToken(token: string, resource: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(new URL("/oauth/mcp/delegate", env.KANERA_PUBLIC_API_URL), {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-kanera-mcp-secret": env.MCP_INTERNAL_SECRET,
      },
      body: JSON.stringify({ token, resource }),
      signal: AbortSignal.timeout(env.MCP_UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    throw new McpTokenExchangeError(true);
  }
  if (!response.ok) throw new McpTokenExchangeError(response.status === 429 || response.status >= 500);
  const payload = await response.json() as { accessToken?: unknown };
  if (typeof payload.accessToken !== "string" || !payload.accessToken.startsWith("kanera_delegate_")) {
    throw new Error("invalid MCP token exchange response");
  }
  return payload.accessToken;
}

/**
 * The client address under the API's trusted-proxy model (Fastify `trustProxy`): `true` takes the
 * leftmost X-Forwarded-For entry, a hop count N walks N trusted proxies back from the socket peer.
 * Proxies append to the header, so its leftmost entry is whatever the client sent; only a proxy
 * that replaces the header makes `true` safe, and the hop count is the setting for the rest.
 */
function trustedProxyIp(req: IncomingMessage, trustProxy: boolean | number) {
  const peer = req.socket.remoteAddress ?? "unknown";
  const forwardedFor = req.headers["x-forwarded-for"];
  if (!trustProxy || typeof forwardedFor !== "string") return peer;
  const forwarded = forwardedFor.split(",").map((entry) => entry.trim()).filter(Boolean);
  if (trustProxy === true) return forwarded[0] ?? peer;
  // Hop 0 is the socket peer; each trusted hop vouches for the address appended just before it.
  const chain = [peer, ...forwarded.reverse()];
  return chain[Math.min(trustProxy, chain.length - 1)]!;
}

export function mcpClientIp(req: IncomingMessage, trustProxy: boolean | number) {
  const proxyResolvedIp = trustedProxyIp(req, trustProxy);
  return resolveClientIp({
    headers: req.headers,
    remoteAddress: req.socket.remoteAddress,
    fallbackIp: proxyResolvedIp,
  });
}

// Deliberately uncached on read: the contract (and the lifecycle itest) is that a revoked credential
// gets the 401 challenge on its very next discovery, so a remembered "valid" verdict would be a
// window in which a revoked key still receives a capability list. When the probe succeeds it also
// returns the catalog metadata from the same /session response so discovery never makes two
// consecutive /session roundtrips.
async function probeDiscoveryCredential(
  token: string,
  publicApiUrl: string | undefined,
): Promise<{ revoked: true } | { revoked: false; catalog?: CachedCatalog }> {
  try {
    const session = await new KaneraClient({ baseUrl: publicApiUrl ?? env.KANERA_PUBLIC_API_URL, apiKey: token, timeoutMs: env.MCP_UPSTREAM_TIMEOUT_MS })
      .get<{ scope?: string | null; deploymentMode?: string }>("/api/v1/session");
    return {
      revoked: false,
      catalog: {
        readOnly: session.scope === "read",
        ...(session.deploymentMode !== undefined && { hosted: session.deploymentMode === "hosted" }),
      },
    };
  } catch (error) {
    if (error instanceof KaneraApiError && error.status === 401) return { revoked: true };
    return { revoked: false };
  }
}

// A credential's own scope is fixed for its lifetime (keys and OAuth grants are reissued, never
// re-scoped), but an organisation's AI agent access setting can change its effective scope, so the
// verdict is only remembered for the TTL below. Neither revocation nor the policy depends on this
// cache: the public API enforces both on every call regardless of the catalog the client saw.
// The deployment mode rides along: it never changes for a running API, and the API refuses
// Cloud-only operations on self-hosted whatever the catalog showed.
const SCOPE_CACHE_TTL_MS = 5 * 60_000;
const SCOPE_CACHE_LIMIT = 10_000;
type CachedCatalog = { readOnly: boolean; hosted?: boolean };
const scopeCache = new Map<string, CachedCatalog & { expiresAt: number }>();

function cacheCatalogEntry(key: string, catalog: CachedCatalog, now: number): void {
  scopeCache.delete(key);
  scopeCache.set(key, { ...catalog, expiresAt: now + SCOPE_CACHE_TTL_MS });
  if (scopeCache.size > SCOPE_CACHE_LIMIT) scopeCache.delete(scopeCache.keys().next().value!);
}

async function cachedCatalog(bearerToken: string, downstreamToken: string, publicApiUrl: string | undefined, now: number): Promise<CachedCatalog> {
  const key = createHash("sha256").update(bearerToken).digest("base64url");
  const cached = scopeCache.get(key);
  if (cached && cached.expiresAt > now) return cached;
  const catalog = await credentialCatalog(downstreamToken, publicApiUrl);
  if (catalog === undefined) return { readOnly: false };
  cacheCatalogEntry(key, catalog, now);
  return catalog;
}

export function createMcpHttpHandler(options: {
  bodyMaxBytes?: number;
  publicApiUrl?: string;
  ipRateLimitPerMinute?: number;
  keyRateLimitPerMinute?: number;
  rateLimitWindowMs?: number;
  trustProxy?: boolean | number;
  tokenExchange?: McpTokenExchange;
  rateLimitCheck?: (key: string, limit: number, windowMs: number, now: number) => Promise<DistributedRateLimitResult | null>;
} = {}) {
  const bodyMaxBytes = options.bodyMaxBytes ?? env.MCP_BODY_MAX_BYTES;
  const ipRateLimitPerMinute = options.ipRateLimitPerMinute ?? env.PUBLIC_API_IP_RATE_LIMIT_PER_MINUTE;
  const keyRateLimitPerMinute = options.keyRateLimitPerMinute ?? env.PUBLIC_API_KEY_RATE_LIMIT_PER_MINUTE;
  const rateLimitWindowMs = options.rateLimitWindowMs ?? env.PUBLIC_API_RATE_LIMIT_WINDOW_MS;
  const trustProxy = options.trustProxy ?? env.MCP_TRUST_PROXY;
  const tokenExchange = options.tokenExchange ?? exchangeMcpToken;
  const requestBuckets = new Map<string, RateLimitEntry>();
  let nextBucketSweepAt = 0;
  // One SDK entry serves both protocol eras from the same per-request server factory: 2026-07-28
  // requests (per-request _meta envelope) statelessly with the spec's header validation, and
  // 2025-era initialize-based clients through the SDK's stateless legacy fallback. Bearer
  // verification and token exchange happen above it; the factory receives the downstream token
  // as pass-through authInfo and never derives credentials from request headers itself.
  const mcpHandler = createMcpHandler(({ authInfo, era }) => createKaneraMcpServer({
    apiKey: authInfo!.token,
    publicApiUrl: options.publicApiUrl,
    readOnly: !authInfo!.scopes.includes(MCP_RESOURCE_SCOPES[1]),
    hosted: typeof authInfo!.extra?.hosted === "boolean" ? authInfo!.extra.hosted : undefined,
    toolNames: authInfo!.extra?.toolNames === "underscore" ? "underscore" : undefined,
    // The events draft is defined against 2026-07-28 only. Keeping it off the legacy era leaves
    // what existing 2025-era clients (Claude, Codex, Cursor, opencode, ...) see unchanged.
    events: era === "modern",
  }), { legacy: "stateless", maxRequestBodySize: bodyMaxBytes, logger: sdkLogger });
  const serveMcp = toNodeHandler(mcpHandler, { maxRequestBodySize: bodyMaxBytes });

  const localRateLimit = (bucketKey: string, limit: number, now: number) => {
    if (now >= nextBucketSweepAt) {
      for (const [key, entry] of requestBuckets) if (entry.resetAt <= now) requestBuckets.delete(key);
      nextBucketSweepAt = now + rateLimitWindowMs;
    }
    const current = requestBuckets.get(bucketKey);
    const rate = !current || current.resetAt <= now ? { count: 1, resetAt: now + rateLimitWindowMs } : { ...current, count: current.count + 1 };
    if (!current && requestBuckets.size >= 10_000) {
      const oldestKey = requestBuckets.keys().next().value as string | undefined;
      if (oldestKey) requestBuckets.delete(oldestKey);
    }
    requestBuckets.set(bucketKey, rate);
    return rate;
  };

  return async (req: IncomingMessage, res: ServerResponse) => {
    const startedAt = performance.now();
    const finishActiveRequest = trackActiveMcpRequest();
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-kanera-mcp-version", mcpPackage.version);
    const pathname = mcpRequestPathname(req.url);
    if (pathname === null) {
      // This handler is async and Node does not catch its rejections: an unparseable request
      // target has to be answered here, or one unauthenticated request ends the process.
      finishActiveRequest();
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "bad request" }));
      return;
    }
    const metricRoute = pathname === "/mcp" || pathname === "/health" || pathname === "/metrics"
      ? pathname
      : pathname.startsWith("/.well-known/") ? "/.well-known/*" : "unmatched";
    res.once("finish", () => {
      finishActiveRequest();
      if (metricRoute !== "/metrics") observeMcpHttpRequest(req.method ?? "UNKNOWN", metricRoute, res.statusCode, performance.now() - startedAt);
    });
    res.once("close", finishActiveRequest);
    if (pathname === "/metrics") {
      const metrics = await mcpMetricsResponse(req.headers.authorization);
      if (!metrics) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      res.writeHead(200, { "content-type": metrics.contentType });
      res.end(metrics.body);
      return;
    }
    if (pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "mcp", version: mcpPackage.version }));
      return;
    }
    // Domain verification is public and must return only the configured token, without OAuth
    // or JSON wrapping. Unconfigured deployments retain the normal not-found response.
    if (pathname === "/.well-known/openai-apps-challenge" && env.OPENAI_APPS_CHALLENGE_TOKEN) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { allow: "GET, HEAD" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(req.method === "HEAD" ? undefined : env.OPENAI_APPS_CHALLENGE_TOKEN);
      return;
    }
    const resource = env.MCP_SERVER_PUBLIC_URL ?? `http://${req.headers.host ?? `localhost:${env.MCP_PORT}`}/mcp`;
    const toolNames = mcpToolNameStyle(req.url);
    const resourceMetadataPath = `/.well-known/oauth-protected-resource${new URL(resource).pathname === "/" ? "" : new URL(resource).pathname}`;
    if (pathname === "/.well-known/oauth-protected-resource" || pathname === resourceMetadataPath) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        resource: mcpResourceIdentifier(resource, toolNames),
        authorization_servers: [env.OAUTH_ISSUER_URL],
        // offline_access belongs to the authorization server's refresh flow, not the protected
        // resource's own capability set.
        scopes_supported: [...MCP_RESOURCE_SCOPES],
        bearer_methods_supported: ["header"],
      }));
      return;
    }
    if (pathname !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    const now = Date.now();
    // Keep raw-node MCP attribution identical to Fastify: CF-Connecting-IP wins only for a direct
    // Cloudflare peer; otherwise the server's trusted-proxy result is used as the fallback.
    const clientIp = mcpClientIp(req, trustProxy);
    const authorization = req.headers.authorization;
    const bearerToken = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : null;
    const isStaticApiKey = !!bearerToken && /^kanera_(?:(?:u_)?(?:live|stg|dev|test))_[A-Za-z0-9_-]{43}$/u.test(bearerToken);
    const isMcpToken = !!bearerToken && /^kanera_mcp_[A-Za-z0-9_-]{43}$/u.test(bearerToken);
    const isBearerCredential = isStaticApiKey || isMcpToken;
    // Match the public API policy: malformed/missing auth is IP-bucketed, while key-shaped auth gets
    // the higher per-key allowance. The downstream public API remains authoritative and applies its
    // separate 10/minute failed-key IP bucket when a shaped token does not authenticate.
    const bucketKey = isBearerCredential
      ? `apiKey:${createHash("sha256").update(bearerToken!).digest("base64url")}`
      : `ip:${clientIp}`;
    const rateLimit = isBearerCredential ? keyRateLimitPerMinute : ipRateLimitPerMinute;
    const rate = await options.rateLimitCheck?.(bucketKey, rateLimit, rateLimitWindowMs, now)
      ?? localRateLimit(bucketKey, rateLimit, now);
    if (rate.count > rateLimit) {
      res.setHeader("retry-after", String(Math.max(1, Math.ceil((rate.resetAt - now) / 1_000))));
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "too many requests" }));
      return;
    }
    // Generated keys contain a known environment prefix and a 32-byte base64url secret. Rejecting
    // prefix-only fakes before reading the body prevents unauthenticated streams consuming memory.
    if (!authorization || !bearerToken || !isBearerCredential) {
      mcpAuthFailures.inc({ reason: authorization ? "invalid_token_shape" : "missing_token" });
      if (env.MCP_SERVER_PUBLIC_URL) {
        res.setHeader("www-authenticate", mcpAuthorizationChallenge(env.MCP_SERVER_PUBLIC_URL, authorization ? "invalid_token" : undefined, toolNames));
      }
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "missing or invalid Kanera bearer token" }));
      return;
    }
    try {
      let downstreamToken = bearerToken;
      if (isMcpToken) {
        // Exchanged on every request, never cached: delegation tokens are verified downstream by
        // signature alone, so this exchange is the only per-request check that the OAuth grant is
        // still live and the user still holds their membership and role. Caching it would let a
        // revoked grant or a removed member keep calling tools until the cached token expired.
        try {
          downstreamToken = await tokenExchange(bearerToken, resource);
        } catch (error) {
          const unavailable = error instanceof McpTokenExchangeError && error.retryable;
          mcpAuthFailures.inc({ reason: unavailable ? "token_exchange_unavailable" : "token_exchange" });
          if (unavailable) {
            res.setHeader("retry-after", "1");
            res.writeHead(503, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "MCP authentication is temporarily unavailable" }));
            return;
          }
          if (env.MCP_SERVER_PUBLIC_URL) {
            res.setHeader("www-authenticate", mcpAuthorizationChallenge(env.MCP_SERVER_PUBLIC_URL, "invalid_token", toolNames));
          }
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid or expired MCP access token" }));
          return;
        }
      }
      // Read the body only after the exchange has accepted the token, so an expired or forged MCP
      // token is refused without buffering what it sent.
      const body = req.method === "POST" ? await readBody(req, bodyMaxBytes) : undefined;
      const isDiscovery = (body as { method?: unknown } | undefined)?.method === "server/discover";
      // Token shape alone is not authentication, and the SDK answers server/discover itself. Check
      // discovery against the public API (live revocation for static keys and delegated OAuth) so
      // a revoked credential gets the 401 challenge instead of a capability list. Only a definite
      // 401 short-circuits: discovery carries nothing credential-specific, and failing it on an
      // upstream outage would make negotiating clients abort the connection (a 5xx probe is a
      // connect error, not an era verdict) when the outage may be brief.
      let catalog: CachedCatalog | undefined;
      if (isDiscovery) {
        const probe = await probeDiscoveryCredential(downstreamToken, options.publicApiUrl);
        if (probe.revoked) {
          scopeCache.delete(createHash("sha256").update(bearerToken).digest("base64url"));
          mcpAuthFailures.inc({ reason: "revoked" });
          if (env.MCP_SERVER_PUBLIC_URL) res.setHeader("www-authenticate", mcpAuthorizationChallenge(env.MCP_SERVER_PUBLIC_URL, "invalid_token", toolNames));
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid or revoked Kanera credential" }));
          return;
        }
        if (probe.catalog) {
          cacheCatalogEntry(createHash("sha256").update(bearerToken).digest("base64url"), probe.catalog, now);
          catalog = probe.catalog;
        }
      }
      const resolvedCatalog = catalog ?? await cachedCatalog(bearerToken, downstreamToken, options.publicApiUrl, now);
      const scopes = resolvedCatalog.readOnly ? [MCP_RESOURCE_SCOPES[0]] : [...MCP_RESOURCE_SCOPES];
      const extra = {
        ...(resolvedCatalog.hosted !== undefined && { hosted: resolvedCatalog.hosted }),
        ...(toolNames && { toolNames }),
      };
      await serveMcp(Object.assign(req, { auth: { token: downstreamToken, clientId: "kanera-mcp", scopes, ...(Object.keys(extra).length > 0 && { extra }) } }), res, body);
    } catch (error) {
      if (!res.headersSent) {
        const statusCode = error instanceof RequestBodyError ? error.statusCode : 500;
        res.writeHead(statusCode, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: statusCode === 500 ? "internal server error" : error instanceof Error ? error.message : "invalid request" }));
      }
    }
  };
}

export function startMcpHttpServer() {
  initMcpMetrics();
  const distributedRateLimiter = new McpDistributedRateLimiter(env.REDIS_URL);
  const handler = createMcpHttpHandler({
    rateLimitCheck: (key, limit, windowMs, now) => distributedRateLimiter.check(key, limit, windowMs, now),
  });
  // Node ignores the promise an async request listener returns, so anything the handler does not
  // answer itself would surface as an unhandled rejection and end the process for every client.
  const httpServer = createServer((req, res) => {
    handler(req, res).catch((error: unknown) => {
      console.error("MCP HTTP request failed", error);
      if (res.headersSent) res.destroy();
      else {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "internal error" }));
      }
    });
  });
  httpServer.requestTimeout = env.MCP_REQUEST_TIMEOUT_MS;
  httpServer.headersTimeout = env.MCP_HEADERS_TIMEOUT_MS;
  httpServer.keepAliveTimeout = env.MCP_KEEP_ALIVE_TIMEOUT_MS;
  httpServer.listen(env.MCP_PORT, () => {
    console.log(`Kanera MCP server listening on http://localhost:${env.MCP_PORT}/mcp`);
  });
  httpServer.once("close", () => distributedRateLimiter.close());
  return httpServer;
}

export function installMcpGracefulShutdown(httpServer: ReturnType<typeof createServer>) {
  let shutdownStarted = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shutdownStarted) {
      console.error(`Received a second ${signal}; forcing MCP server exit`);
      process.exit(1);
    }
    shutdownStarted = true;
    console.log(`Received ${signal}; draining MCP HTTP server`);
    httpServer.close((error) => {
      if (error) {
        console.error("MCP HTTP server shutdown failed", error);
        process.exitCode = 1;
      }
    });
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const httpServer = startMcpHttpServer();
  installMcpGracefulShutdown(httpServer);
}
