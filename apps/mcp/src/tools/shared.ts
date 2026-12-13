// Primitives shared by more than one tool module: common input schemas, card-reference
// resolution, collection paging, bounded configuration reads and the user's date context.
// Domain-specific schemas and helpers live with their tools in the sibling modules.
import {
  CARD_KEY_PATTERN, isCardReference, parseCardUrl, UUID_PATTERN, type CanonicalCardReference,
} from "@kanera/sdk/card-reference-syntax";
import { z } from "zod";
import { KaneraApiError, type KaneraClient } from "../kanera-client.js";
import type { DateContext } from "../relative-dates.js";

// Shared vocabularies are loaded with dynamic imports: the MCP typecheck stays scoped to this
// package while the CLI build still bundles the runtime sources instead of depending on private
// workspace packages. Every tool module follows the same rule.
const { colorTokenSchema } = await import("@kanera/shared/dto");
const { CARD_DUE_DATE_SLOTS } = await import("@kanera/shared/due-date-slots");
export const { CARD_RELATION_DIRECTIONS } = await import("@kanera/shared/card-relations");

export const uuid = z.uuid();
export const colorToken = colorTokenSchema;
export const pageLimit = z.number().int().min(1).max(100).default(25);
// Date inputs take ISO values or the phrases relative-dates.ts reads; the tool wrapper resolves
// phrases in the user's zone before the handler runs, so the public API only ever sees ISO.
export const localDateInput = z.string().trim().min(1).max(60);
export const instantInput = z.string().trim().min(1).max(60);
export const DUE_DATE_INPUT = "YYYY-MM-DD or a phrase like \"tomorrow 1pm\"; a time sets the slot";
// The planned start is date-only and the API refuses one after the due date (moving the due date
// earlier clamps the start instead), so say so here rather than letting a model learn it from a 400.
export const START_DATE_INPUT = "Planned start, YYYY-MM-DD or a phrase such as \"next monday\"; on or before the due date";
export const fileBase64 = z.string()
  .min(1)
  .max(700_000)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u);
export const workScope = z.strictObject({
  allAccessible: z.boolean().default(false).describe("true includes every accessible board and ignores the ID filters."),
  organisationIds: z.array(uuid).max(20).default([]).describe("Organisation UUIDs to include."),
  workspaceIds: z.array(uuid).max(100).default([]).describe("Workspace UUIDs to include."),
  boardIds: z.array(uuid).max(500).default([]).describe("Board UUIDs to include."),
}).optional().describe("Omit for every accessible board; otherwise the listed IDs define the scope unless allAccessible is true.");

export const dueDateSlot = z.enum(CARD_DUE_DATE_SLOTS);
export const cardDueDate = localDateInput.nullable().describe(`${DUE_DATE_INPUT}, or null to clear it.`);
export const cardDueDateSlot = dueDateSlot.nullable().describe("Named due-time slot, or null to clear it.");

// Every Kanera anchor shares one edge convention, and it is the opposite of the intuitive reading:
// a null anchor with side "after" means "after nothing", which is the TOP, and side "before" means
// "before nothing", which is the BOTTOM. State the direction in each description; a model that
// guesses gets the inverse and silently misplaces the entity.
export const NULL_ANCHOR_EDGES = "Pass null for an edge: side \"after\" with null means the top, side \"before\" with null means the bottom.";
export const positionAnchor = z.strictObject({
  side: z.enum(["after", "before"]).describe("Place the entity after or before the anchor id."),
  id: uuid.nullable().describe(`Anchor entity id. ${NULL_ANCHOR_EDGES}`),
});
export const laneItemReference = z.strictObject({
  type: z.enum(["card", "separator"]).describe("Kind of board-lane item used as the anchor."),
  id: uuid.describe("Card or separator UUID returned by cards.list or boards.get."),
});
export const lanePositionAnchor = z.strictObject({
  side: z.enum(["after", "before"]).describe("Place the item after or before the selected lane item."),
  item: laneItemReference.nullable().describe(`Card or separator anchor. ${NULL_ANCHOR_EDGES}`),
});

export function formatIssuePath(path: ReadonlyArray<PropertyKey>): string {
  return path.reduce<string>((out, segment) =>
    typeof segment === "number" ? `${out}[${segment}]` : out ? `${out}.${String(segment)}` : String(segment), "");
}

export function compactBody<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

export function validationError(message: string): never {
  throw new KaneraApiError(400, "VALIDATION_ERROR", message);
}

export const cardReference = z.string().trim().refine(isCardReference, {
  message: "use a card UUID, human key such as PROJ-123, or canonical Kanera card URL",
}).describe("Card UUID, human key such as PROJ-123, or canonical Kanera card URL. Use the URL when the same key is visible in more than one organisation.");

type CardSearchReferenceRow = {
  cardId: string;
  cardKey: string;
  organisationKey: string;
};

async function resolveCardInOrganisation(api: KaneraClient, reference: CanonicalCardReference): Promise<string | null> {
  try {
    const card = await api.get<{ id: string }>(
      `/api/v1/organisations/${encodeURIComponent(reference.organisationKey)}/cards/by-key/${encodeURIComponent(reference.cardKey)}`,
    );
    return card.id;
  } catch (error) {
    if (error instanceof KaneraApiError && error.status === 404) return null;
    throw error;
  }
}

// Agents usually address cards by human key (PROJ-123) or URL on every call, and each such call
// used to pay a search request (plus by-key lookups) before its real work: about half of a typical
// checklist call's server time. Successful resolutions are cached per credential for a short TTL.
// This is safe because a card id never changes and workspace card numbers are never reused, so a key
// can never come to mean a different card. The only staleness is a card moved to another workspace:
// its old key stops resolving, but a cached entry keeps reaching that same card until it expires.
// Access is still enforced by the request that uses the id, so a cached entry never grants anything
// a fresh lookup would not. Ambiguous and missing references are never cached. The HTTP transport is stateless, so the cache lives at
// module scope; it is bounded and evicts oldest-first.
const CARD_REFERENCE_CACHE_TTL_MS = 10 * 60_000;
const CARD_REFERENCE_CACHE_LIMIT = 10_000;
const cardReferenceCache = new Map<string, { id: string; expiresAt: number }>();

function cardReferenceCacheKey(api: KaneraClient, reference: string): string {
  const canonical = parseCardUrl(reference);
  const normalized = canonical ? `url:${canonical.organisationKey}/${canonical.cardKey}` : `key:${reference.toUpperCase()}`;
  return `${api.credentialScope}\0${normalized}`;
}

/** Test hook: tool tests stub fetch per case, so cached resolutions must not leak between them. */
export function clearCardReferenceCache() {
  cardReferenceCache.clear();
}

export async function resolveCardReference(api: KaneraClient, rawReference: string): Promise<string> {
  const reference = rawReference.trim();
  if (UUID_PATTERN.test(reference)) return reference;
  const cacheKey = cardReferenceCacheKey(api, reference);
  const cached = cardReferenceCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.id;
  cardReferenceCache.delete(cacheKey);
  // Key and URL lookups are attributed separately in tool timing so cache misses stay visible.
  const id = await api.resolvingCards(() => resolveCardKeyOrUrl(api, reference));
  cardReferenceCache.set(cacheKey, { id, expiresAt: Date.now() + CARD_REFERENCE_CACHE_TTL_MS });
  if (cardReferenceCache.size > CARD_REFERENCE_CACHE_LIMIT) cardReferenceCache.delete(cardReferenceCache.keys().next().value!);
  return id;
}

async function resolveCardKeyOrUrl(api: KaneraClient, reference: string): Promise<string> {

  const canonical = parseCardUrl(reference);
  if (canonical) {
    const id = await resolveCardInOrganisation(api, canonical);
    if (id) return id;
    throw new KaneraApiError(404, "NOT_FOUND", "card reference was not found or is not accessible");
  }

  // Prefixes are unique only inside an organisation. Search discovers every accessible organisation
  // that may own the key, then the organisation-scoped resolver distinguishes an exact current or
  // historical key from an incidental title/content match without weakening tenant isolation.
  const result = await api.get<{ cards: CardSearchReferenceRow[] }>("/api/v1/search", { q: reference, limit: 20 });
  const candidateIds = new Set<string>();
  const currentMatches = result.cards.filter((card) => card.cardKey.toUpperCase() === reference.toUpperCase());
  for (const card of currentMatches) candidateIds.add(card.cardId);

  const currentOrganisations = new Set(currentMatches.map((card) => card.organisationKey.toUpperCase()));
  const otherOrganisations = Array.from(new Set(
    result.cards
      .map((card) => card.organisationKey.toUpperCase())
      .filter((organisationKey) => !currentOrganisations.has(organisationKey)),
  ));
  const historicalMatches = await Promise.all(otherOrganisations.map((organisationKey) =>
    resolveCardInOrganisation(api, { organisationKey, cardKey: reference })));
  for (const id of historicalMatches) if (id) candidateIds.add(id);

  if (candidateIds.size === 1) return candidateIds.values().next().value!;
  if (candidateIds.size > 1) {
    validationError(`card key ${reference.toUpperCase()} is ambiguous across accessible organisations; use a canonical Kanera card URL or UUID`);
  }
  throw new KaneraApiError(404, "NOT_FOUND", "card reference was not found or is not accessible");
}

export function cardReferenceResolver(api: KaneraClient) {
  const cache = new Map<string, Promise<string>>();
  return (reference: string): Promise<string> => {
    const normalized = reference.trim();
    const canonical = parseCardUrl(normalized);
    const cacheKey = canonical
      ? `${canonical.organisationKey}/${canonical.cardKey}`
      : CARD_KEY_PATTERN.test(normalized)
        ? normalized.toUpperCase()
        : normalized.toLowerCase();
    let pending = cache.get(cacheKey);
    if (!pending) {
      pending = resolveCardReference(api, normalized);
      cache.set(cacheKey, pending);
    }
    return pending;
  };
}

export async function resolveCardReferences(api: KaneraClient, references: string[]): Promise<string[]> {
  const resolve = cardReferenceResolver(api);
  return Promise.all(references.map(resolve));
}

type CollectionCursor = { scope: string; offset: number };

function encodeCollectionCursor(cursor: CollectionCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCollectionCursor(value: string | undefined, scope: string): CollectionCursor {
  if (!value) return { scope, offset: 0 };
  try {
    const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<CollectionCursor>;
    if (cursor.scope !== scope || !Number.isSafeInteger(cursor.offset) || cursor.offset! < 0) {
      validationError("collection cursor does not match this query");
    }
    return cursor as CollectionCursor;
  } catch (error) {
    if (error instanceof KaneraApiError) throw error;
    validationError("invalid collection cursor");
  }
}

export async function remoteCollectionPage<T, U = T>(
  api: KaneraClient,
  path: string,
  params: Record<string, string | number | boolean | null | undefined>,
  limit: number | undefined,
  cursorValue: string | undefined,
  scope: string,
  transform: (row: T) => U = ((row: T) => row as unknown as U),
) {
  const cursor = decodeCollectionCursor(cursorValue, scope);
  const pageSize = limit ?? 25;
  const rows = await api.get<T[]>(path, { ...params, limit: pageSize + 1, offset: cursor.offset });
  const items = rows.slice(0, pageSize).map(transform);
  const nextOffset = cursor.offset + items.length;
  return {
    items,
    nextCursor: rows.length > pageSize ? encodeCollectionCursor({ scope, offset: nextOffset }) : null,
  };
}

export const collectionPageSchema = {
  cursor: z.string().min(1).max(1000).optional().describe("Opaque nextCursor returned by the previous page."),
  limit: pageLimit,
};

export function boundedConfiguration<T extends Record<string, unknown>>(value: T, limit = 100): T {
  const result: Record<string, unknown> = { ...value };
  const truncatedCollections: Array<{ field: string; total: number; returned: number }> = [];
  for (const field of ["lists", "customFields", "cardLabels", "checklistTemplates", "members", "automations", "boards", "notes", "attachments", "cards", "separators"] as const) {
    const fieldValue = result[field];
    if (!Array.isArray(fieldValue)) continue;
    const rows: unknown[] = fieldValue;
    const boundedRows = field === "customFields"
      ? rows.slice(0, limit).map((entry) => {
          if (!entry || typeof entry !== "object" || !Array.isArray((entry as { options?: unknown }).options)) return entry;
          const options = (entry as { options: unknown[] }).options;
          return { ...entry, options: options.slice(0, limit), ...(options.length > limit ? { optionsTruncated: true, optionCount: options.length } : {}) };
        })
      : rows.slice(0, limit);
    result[field] = boundedRows;
    if (rows.length > limit) truncatedCollections.push({ field, total: rows.length, returned: limit });
  }
  if (truncatedCollections.length > 0) result.truncatedCollections = truncatedCollections;
  return result as T;
}

export function decodeBase64File(value: string): Uint8Array {
  const bytes = Buffer.from(value, "base64");
  const canonical = bytes.toString("base64").replace(/=+$/u, "");
  if (canonical !== value.replace(/=+$/u, "")) validationError("fileBase64 must be canonical base64");
  return bytes;
}

export type WorkspaceDetail = {
  workspace: { id: string; kind: "standard" | "board"; name: string } & Record<string, unknown>;
  role: "admin" | "member";
  lists?: Array<{ id: string } & Record<string, unknown>>;
  customFields?: Array<{
    id: string;
    options?: Array<{ id: string } & Record<string, unknown>>;
  } & Record<string, unknown>>;
  cardLabels?: Array<{ id: string } & Record<string, unknown>>;
} & Record<string, unknown>;

/** Wall-clock YYYY-MM-DD in an IANA zone, assembled from parts so no locale's date order applies. */
function localDateIn(timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date());
    const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
    return `${value("year").padStart(4, "0")}-${value("month")}-${value("day")}`;
  } catch {
    return validationError(`unknown time zone ${timeZone}`);
  }
}

export function addLocalDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

type SessionClock = { userId: string; timeZone?: string; today?: string };

/** The user's own zone and today's date there, which every relative date resolves against. */
export async function userDateContext(api: KaneraClient, explicitTimeZone?: string): Promise<DateContext> {
  if (explicitTimeZone) return { timeZone: explicitTimeZone, today: localDateIn(explicitTimeZone) };
  const session = await api.get<SessionClock>("/api/v1/session");
  const timeZone = session.timeZone ?? "UTC";
  return { timeZone, today: session.today ?? localDateIn(timeZone) };
}

export async function standardWorkspaceContext(api: KaneraClient, workspaceId: string) {
  const detail = await api.get<WorkspaceDetail>(`/api/v1/workspaces/${workspaceId}`);
  if (detail.workspace.kind !== "standard") validationError("workspaceId must identify a standard workspace; for a standalone board use boards.get_standalone_settings with its boardId");
  return { detail, workspaceId };
}
