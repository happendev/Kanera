import { badRequest } from "../../../lib/errors.js";
import { localDateParts } from "../../../lib/local-date.js";
import { outboundHttpClient } from "../../../lib/outbound-http.js";

const MAX_RETRIES = 6;
const MAX_NETWORK_RETRIES = 3;
const NETWORK_RETRY_BASE_MS = 1_000;
const MAX_WAIT_MS = 65_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_JSON_BYTES = 32 * 1024 * 1024;

export interface ServiceRequest {
  method?: "GET" | "POST";
  headers: Record<string, string>;
  body?: unknown;
  maxBytes?: number;
}

/** Thrown for a refused token so the caller can tell users to check it rather than retry. */
export class ServiceAuthError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const TRANSIENT_NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ERR_STREAM_PREMATURE_CLOSE"]);

function isTransientNetworkError(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 4; current = current.cause, depth += 1) {
    if (current.name === "AbortError" || current.name === "TimeoutError") return true;
    const code = (current as NodeJS.ErrnoException).code;
    if (code && TRANSIENT_NETWORK_CODES.has(code)) return true;
  }
  return false;
}

/**
 * How long a rate-limited service asked us to wait. Azure DevOps sends `Retry-After` (seconds), and
 * may send it on a delayed 200 too; ClickUp and GitHub send `X-RateLimit-Reset` (epoch seconds).
 */
function retryDelayMs(response: Response, attempt: number): number {
  const retryAfter = Number(response.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1_000, MAX_WAIT_MS);
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return Math.min(Math.max(reset * 1_000 - Date.now(), 1_000), MAX_WAIT_MS);
  return Math.min(1_000 * 2 ** attempt, MAX_WAIT_MS);
}

/**
 * One request to a connected service's public API. Destinations are fixed public hosts built by the
 * connectors, and still go through the SSRF-guarded client (no redirects: a redirect would carry
 * the user's token to wherever it pointed). Rate limits and transient 5xx responses are retried;
 * long analyses are expected to spend most of their time here waiting on a rate limit.
 */
export async function serviceFetch(url: string, request: ServiceRequest): Promise<Response> {
  const init: RequestInit = {
    method: request.method ?? "GET",
    headers: { Accept: "application/json", ...request.headers, ...(request.body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
  };
  for (let attempt = 0, networkFailures = 0; ;) {
    let response: Response;
    try {
      response = await outboundHttpClient.fetch(url, init, { timeoutMs: REQUEST_TIMEOUT_MS, maxResponseBytes: request.maxBytes ?? MAX_JSON_BYTES });
    } catch (error) {
      // A long analysis makes thousands of requests, and one dropped connection or timeout would
      // otherwise throw away hours of reading. Every request here is a read, so repeating it is
      // safe. Refusals by the outbound guard are deliberate and are not retried.
      if (!isTransientNetworkError(error) || networkFailures >= MAX_NETWORK_RETRIES) throw error;
      networkFailures += 1;
      await sleep(NETWORK_RETRY_BASE_MS * 2 ** (networkFailures - 1));
      continue;
    }
    // GitHub signals both its primary and secondary rate limits with a 403 that carries a wait hint;
    // only a 403 without one is a refused token.
    const rateLimited403 = response.status === 403 && (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0");
    const retryable = rateLimited403 || response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
    if (retryable && attempt < MAX_RETRIES) {
      await sleep(retryDelayMs(response, attempt));
      attempt += 1;
      continue;
    }
    if (response.status === 401 || (response.status === 403 && !rateLimited403)) throw new ServiceAuthError(`HTTP ${response.status}`);
    return response;
  }
}

export async function serviceJson<T>(url: string, request: ServiceRequest): Promise<{ data: T; headers: Headers }> {
  const response = await serviceFetch(url, request);
  // Azure DevOps answers an unrecognised token with a 203 and its HTML sign-in page.
  const type = response.headers.get("content-type") ?? "";
  if (response.status === 203 || (response.ok && !type.includes("json"))) throw new ServiceAuthError(`HTTP ${response.status}`);
  if (response.status === 404) throw badRequest("the requested item was not found in the connected service");
  if (!response.ok) throw new Error(`service request failed with HTTP ${response.status}`);
  return { data: await response.json() as T, headers: response.headers };
}

/** Local calendar date of an instant in the importer's time zone, for due/start/date fields. */
export function localDate(instant: Date | null, timezone: string): string | null {
  if (!instant || Number.isNaN(instant.getTime())) return null;
  return localDateParts(instant, timezone).date;
}

/** A service field as text; objects (identities, links) have their own readers and read as "". */
export function scalarText(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

export function parseInstant(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const date = typeof value === "number" || /^\d+$/.test(value) ? new Date(Number(value)) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** PostgreSQL numeric input for a finite number, or null. */
export function numericValue(value: unknown): string | null {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && Math.abs(number) < 1e15 ? String(Number(number.toPrecision(15))) : null;
}
