import { requestContext } from "@fastify/request-context";
import { env } from "../env.js";
import { mediaPathFor, signMediaUrl } from "./media-signing.js";

declare module "@fastify/request-context" {
  interface RequestContextData {
    signedMediaCache?: Map<string, string>;
  }
}

const SIGNABLE_FIELDS = [
  "avatarUrl",
  "logoUrl",
  "url",
  "thumbnailUrl",
  "coverImageUrl",
  "uploadedByAvatarUrl",
  "actorAvatarUrl",
  "authorAvatarUrl",
] as const;

type MutableRow = Record<string, unknown>;

export function storageKeyFromMediaUrl(value: string | null | undefined, clientId?: string): string | null {
  if (!value) return null;
  const parsed = parseMediaReference(value, clientId);
  return parsed?.key ?? null;
}

export function unsignedMediaUrl(clientId: string, key: string | null | undefined): string | null {
  return key ? mediaPathFor(clientId, key) : null;
}

export function withSignedMedia<T>(clientId: string, row: T): T {
  if (!row || typeof row !== "object") return row;
  if (Array.isArray(row)) return row.map((item: unknown) => withSignedMedia(clientId, item)) as T;
  const out: MutableRow = { ...(row as MutableRow) };
  for (const field of SIGNABLE_FIELDS) {
    if (typeof out[field] === "string") out[field] = signMediaReference(out[field], clientId);
  }
  return out as T;
}

/** Sign a profile image with the owning user's organisation, not the current viewer's. */
export function signedAvatarUrl(clientId: string, avatarUrl: string | null | undefined): string | null {
  return typeof avatarUrl === "string" ? signMediaReference(avatarUrl, clientId) : null;
}

export function signMediaReference(value: string, clientId: string): string {
  const parsed = parseMediaReference(value, clientId);
  return parsed ? signCachedMediaReference(parsed.clientId, parsed.key) : value;
}

export function signParsedMediaReference(parsed: { clientId: string; key: string }): string {
  return signCachedMediaReference(parsed.clientId, parsed.key);
}

/**
 * The organisations whose media a piece of user-authored text may embed and have signed. Embedded
 * references are author-controlled text, so only listed tenants are signed: anything else stays a
 * bare path the media route refuses. One id, or several for a board shared across organisations.
 */
export type MediaTenants = string | readonly string[];

/**
 * Media tenants for text on a board, as seen by (or written by) the requesting user. Host media
 * lives under the board's organisation; a cross-org guest's own uploads live under the guest's
 * organisation (card-attachment-store.ts keeps bytes with the uploader). Signing for both lets a
 * guest see the host's inline images and their own. In a board-scoped request the requester is
 * both the reader of a response and the actor of any broadcast, so the same pair covers both.
 */
export function boardMediaTenants(boardClientId: string, requesterClientId: string): readonly string[] {
  return boardClientId === requesterClientId ? [boardClientId] : [boardClientId, requesterClientId];
}

function includesTenant(tenants: MediaTenants, clientId: string): boolean {
  return typeof tenants === "string" ? tenants === clientId : tenants.includes(clientId);
}

export function signEmbeddedMediaUrls(html: string | null, clientId: MediaTenants): string | null {
  if (!html) return html;
  // Card descriptions and comments may contain either stored Markdown or
  // already-rendered HTML depending on the call site.
  const withHtmlSources = html.replace(/\bsrc=(["'])([^"']+)\1/g, (match, quote: string, src: string) => {
    const signed = signEmbeddedMediaReference(src, clientId);
    return signed ? `src=${quote}${signed}${quote}` : match;
  });
  return withHtmlSources.replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (match, prefix: string, url: string, suffix: string) => {
    const signed = signEmbeddedMediaReference(url, clientId);
    return signed ? `${prefix}${signed}${suffix}` : match;
  });
}

/**
 * Description activity keeps the description text exactly as stored, where embedded images are
 * bare `/api/media/...` paths that the media route refuses. Sign the before/after text on the way
 * out, like card descriptions and comment bodies, so the change view can show the images.
 * Other activity payloads pass through untouched.
 */
export function withSignedDescriptionChange<T extends { payload: unknown }>(event: T, clientId: MediaTenants): T {
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || !("description" in payload)) return event;
  const signed: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  for (const field of ["fromValue", "toValue"] as const) {
    if (typeof signed[field] === "string") signed[field] = signEmbeddedMediaUrls(signed[field], clientId);
  }
  return { ...event, payload: signed };
}

export function stripSignedEmbeddedMediaUrls(html: string | null, clientId: MediaTenants): string | null {
  if (!html) return html;
  const withHtmlSources = html.replace(/\bsrc=(["'])([^"']+)\1/g, (match, quote: string, src: string) => {
    const unsigned = unsignedEmbeddedMediaReference(src, clientId);
    return unsigned ? `src=${quote}${unsigned}${quote}` : match;
  });
  return withHtmlSources.replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (match, prefix: string, url: string, suffix: string) => {
    const unsigned = unsignedEmbeddedMediaReference(url, clientId);
    return unsigned ? `${prefix}${unsigned}${suffix}` : match;
  });
}

export function externalEmbeddedMediaReferences(html: string | null | undefined, clientId: MediaTenants): string[] {
  if (!html) return [];
  const refs = new Set<string>();
  const isLocal = (value: string) => {
    const parsed = parseMediaReference(value);
    return Boolean(parsed && includesTenant(clientId, parsed.clientId));
  };
  html.replace(/\bsrc=(["'])([^"']+)\1/g, (_match, _quote: string, src: string) => {
    if (!isLocal(src)) refs.add(src);
    return "";
  });
  html.replace(/(!\[[^\]]*\]\()([^)\s]+)(\))/g, (_match, _prefix: string, url: string) => {
    if (!isLocal(url)) refs.add(url);
    return "";
  });
  return [...refs];
}

function signEmbeddedMediaReference(value: string, clientId: MediaTenants): string | null {
  const parsed = parseMediaReference(value);
  return parsed && includesTenant(clientId, parsed.clientId) ? signCachedMediaReference(parsed.clientId, parsed.key) : null;
}

function unsignedEmbeddedMediaReference(value: string, clientId: MediaTenants): string | null {
  const parsed = parseMediaReference(value);
  return parsed && includesTenant(clientId, parsed.clientId) ? mediaPathFor(parsed.clientId, parsed.key) : null;
}

export function parseMediaReference(value: string, expectedClientId?: string): { clientId: string; key: string } | null {
  // Fast reject: almost all static/external URLs (e.g. `/assets/...`) lack `/api/media/`, so skip
  // allocating a WHATWG `URL` object when the marker is not present at all.
  if (!value.includes("/api/media/")) return null;
  const path = pathFromValue(value);
  const media = /^\/api\/media\/([^/]+)\/(.+)$/.exec(path);
  if (media) {
    try {
      const clientId = decodeURIComponent(media[1]!);
      if (expectedClientId && clientId !== expectedClientId) return null;
      return { clientId, key: decodeKey(media[2]!) };
    } catch (error) {
      // References can come from user-authored HTML/Markdown or stale URLs. A malformed
      // escape is an unrecognised reference, not a failure to render the containing item.
      if (error instanceof URIError) return null;
      throw error;
    }
  }
  return null;
}

function pathFromValue(value: string): string {
  // Relative `/api/media/...` paths without dots/backslashes do not need full URL parsing.
  if (value.startsWith("/api/media/") && !value.includes("..") && !value.includes("\\")) {
    const queryIdx = value.indexOf("?");
    const hashIdx = value.indexOf("#");
    const end = queryIdx === -1 ? hashIdx : hashIdx === -1 ? queryIdx : Math.min(queryIdx, hashIdx);
    return end === -1 ? value : value.slice(0, end);
  }
  try {
    return new URL(value, env.API_PUBLIC_URL).pathname;
  } catch {
    return value.split("?")[0] ?? value;
  }
}

function decodeKey(value: string): string {
  return value.split("/").map((part) => decodeURIComponent(part)).join("/");
}

function signCachedMediaReference(clientId: string, key: string): string {
  const cacheKey = `${clientId}:${key}`;
  let cache = requestContext.get("signedMediaCache");
  if (!cache) {
    cache = new Map<string, string>();
    requestContext.set("signedMediaCache", cache);
  }
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const signed = signMediaUrl({ clientId, key });
  cache.set(cacheKey, signed);
  return signed;
}
