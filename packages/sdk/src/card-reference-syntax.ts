// Card reference syntax, shared with the Kanera MCP server (apps/mcp imports this file from source
// through a tsconfig path alias). Keep it dependency-free and transport-agnostic: resolution, caching
// and error types differ between the SDK and MCP on purpose, but which strings name a card must not.

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
export const CARD_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$/iu;
export const ORGANISATION_KEY_PATTERN = /^[A-F0-9]{16}$/iu;

export interface CanonicalCardReference {
  organisationKey: string;
  cardKey: string;
}

/** Parse a canonical Kanera card URL (`…/o/{organisationKey}/c/{CARD-KEY}`). */
export function parseCardUrl(value: string): CanonicalCardReference | null {
  if (!value.startsWith("/") && !/^https?:\/\//iu.test(value)) return null;
  try {
    const url = new URL(value, "https://kanera.invalid");
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const segments = url.pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
    if (segments.length !== 4 || segments[0] !== "o" || segments[2] !== "c") return null;
    if (!ORGANISATION_KEY_PATTERN.test(segments[1]!) || !CARD_KEY_PATTERN.test(segments[3]!)) return null;
    return { organisationKey: segments[1]!.toUpperCase(), cardKey: segments[3]!.toUpperCase() };
  } catch {
    return null;
  }
}

/** True for a card UUID, a human key such as `MKT-42`, or a canonical card URL. */
export function isCardReference(value: string): boolean {
  const trimmed = value.trim();
  return UUID_PATTERN.test(trimmed) || CARD_KEY_PATTERN.test(trimmed) || parseCardUrl(trimmed) !== null;
}
