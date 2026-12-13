import { ApiError } from "./api.client";

export interface ApiErrorIssue {
  path?: (string | number)[];
  message?: string;
}

export interface ApiErrorBody {
  message?: unknown;
  code?: string;
  limit?: string;
  current?: number;
  issues?: ApiErrorIssue[];
  [key: string]: unknown;
}

const DEFAULT_ERROR_MESSAGE = $localize`Something went wrong.`;

/** Returns the parsed object body of an ApiError, or undefined for non-object / non-API errors. */
export function apiErrorBody<T extends Record<string, unknown> = ApiErrorBody>(error: unknown): T | undefined {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object") return undefined;
  return error.body as T;
}

/** Extracts a trimmed non-empty `message` string from an unknown response body object. */
export function extractBodyMessage(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const message = (body as { message?: unknown }).message;
  return typeof message === "string" && message.trim() ? message : null;
}

/** Extracts a trimmed non-empty `message` string from an ApiError, else null. */
export function extractApiMessage(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  return extractBodyMessage(error.body);
}

/**
 * Extracts the API's own message when present, otherwise returns `fallback` without leaking raw
 * non-API `Error.message` internals.
 */
export function extractApiOrFallback(error: unknown, fallback: string): string {
  return extractApiMessage(error) ?? fallback;
}

export interface ExtractErrorOptions {
  /** Fallback used when an ApiError has no message (or when `error` is not an Error). */
  fallback?: string;
  /** Fallback used specifically when an ApiError has no body message (takes precedence over `fallback`). */
  apiFallback?: string;
  /** Optional mapper for known server error codes/messages on ApiError responses. */
  mapApiMessage?: (message: string | null, error: ApiError) => string | null | undefined;
  /** Include validation `issues` joined with `"; "` before falling back to `body.message`. */
  includeIssues?: boolean;
  /** Custom formatter for validation `issues` entries when `includeIssues` is true. */
  formatIssue?: (issue: ApiErrorIssue) => string | null | undefined;
  /** When true and `apiFallback` is omitted, falls back to `Request failed (<status>)` for ApiErrors without a message. */
  includeStatusFallback?: boolean;
}

/**
 * Shared user-facing error extractor for API calls. Handles `ApiError` bodies (optional validation
 * issues and message mapping), `Error` instances, and unknown thrown values.
 */
export function extractErrorMessage(error: unknown, options: ExtractErrorOptions = {}): string {
  const fallback = options.fallback ?? DEFAULT_ERROR_MESSAGE;
  if (error instanceof ApiError) {
    const body = apiErrorBody(error);
    if (options.includeIssues && body?.issues?.length) {
      const formatter = options.formatIssue ?? ((issue: ApiErrorIssue) => issue.message);
      const issueMessages = body.issues.map(formatter).filter((m): m is string => Boolean(m));
      if (issueMessages.length > 0) return issueMessages.join("; ");
    }
    const rawMessage = extractBodyMessage(body);
    const mapped = options.mapApiMessage?.(rawMessage, error);
    if (mapped) return mapped;
    if (rawMessage) return rawMessage;
    if (options.apiFallback) return options.apiFallback;
    if (options.includeStatusFallback) return $localize`Request failed (${error.status}:status:)`;
    return fallback;
  }
  if (error instanceof Error) return error.message;
  return fallback;
}
