import type { KaneraHttpClient, RequestOptions } from "./client.js";
import { KaneraApiError } from "./errors.js";
import type { Uuid } from "./types.js";
import { CARD_KEY_PATTERN, parseCardUrl, UUID_PATTERN, type CanonicalCardReference } from "./card-reference-syntax.js";

/** Per-call controls honoured while a card reference is being resolved. */
export type ResolveCardOptions = Pick<RequestOptions, "signal" | "timeoutMs">;

async function resolveInOrganisation(
  http: KaneraHttpClient,
  reference: CanonicalCardReference,
  options: ResolveCardOptions,
): Promise<Uuid | null> {
  try {
    const card = await http.get<{ id: Uuid }>(
      `/api/v1/organisations/${encodeURIComponent(reference.organisationKey)}/cards/by-key/${encodeURIComponent(reference.cardKey)}`,
      options,
    );
    return card.id;
  } catch (error) {
    if (error instanceof KaneraApiError && error.isNotFound) return null;
    throw error;
  }
}

/**
 * Turn a card UUID, human key, or canonical URL into the UUID the API's card routes take.
 *
 * A key prefix is unique only within one organisation, and a personal credential can see several.
 * So a bare key is resolved by searching every accessible organisation for candidates, then asking
 * each candidate organisation to confirm an exact current-or-historical key match — search alone
 * would also return incidental title and content hits. An ambiguous key is rejected rather than
 * guessed at, because picking the wrong organisation's card is a tenancy error, not a near miss.
 */
export async function resolveCardReference(
  http: KaneraHttpClient,
  rawReference: string,
  options: ResolveCardOptions = {},
): Promise<Uuid> {
  const { signal, timeoutMs } = options;
  const call: ResolveCardOptions = { signal, timeoutMs };
  const reference = rawReference.trim();
  if (UUID_PATTERN.test(reference)) return reference;

  const canonical = parseCardUrl(reference);
  if (canonical) {
    const id = await resolveInOrganisation(http, canonical, call);
    if (id) return id;
    throw new KaneraApiError(404, "NOT_FOUND", `card ${canonical.cardKey} was not found or is not accessible`);
  }
  if (!CARD_KEY_PATTERN.test(reference)) {
    throw new KaneraApiError(400, "VALIDATION_ERROR", "use a card UUID, a key such as MKT-42, or a canonical Kanera card URL");
  }

  const result = await http.get<{ cards: { cardId: Uuid; cardKey: string; organisationKey: string }[] }>(
    "/api/v1/search",
    { ...call, query: { q: reference, limit: 20 } },
  );
  const candidateIds = new Set<Uuid>();
  const currentMatches = result.cards.filter((card) => card.cardKey.toUpperCase() === reference.toUpperCase());
  for (const card of currentMatches) candidateIds.add(card.cardId);

  // A card renamed into a new prefix keeps its old key resolvable, but search indexes only the
  // current one — so organisations that surfaced for other reasons are still asked directly.
  const currentOrganisations = new Set(currentMatches.map((card) => card.organisationKey.toUpperCase()));
  const otherOrganisations = [...new Set(
    result.cards
      .map((card) => card.organisationKey.toUpperCase())
      .filter((organisationKey) => !currentOrganisations.has(organisationKey)),
  )];
  const historical = await Promise.all(otherOrganisations.map((organisationKey) =>
    resolveInOrganisation(http, { organisationKey, cardKey: reference.toUpperCase() }, call)));
  for (const id of historical) if (id) candidateIds.add(id);

  if (candidateIds.size === 1) return candidateIds.values().next().value!;
  if (candidateIds.size > 1) {
    throw new KaneraApiError(
      400,
      "VALIDATION_ERROR",
      `card key ${reference.toUpperCase()} is ambiguous across accessible organisations; use a canonical card URL or UUID`,
    );
  }
  throw new KaneraApiError(404, "NOT_FOUND", `card ${reference.toUpperCase()} was not found or is not accessible`);
}

/**
 * Memoising resolver. Resolution costs a search round trip, and bulk operations routinely name the
 * same card more than once; the cache holds the promise so concurrent callers share one request.
 */
export function createCardReferenceResolver(
  http: KaneraHttpClient,
): (reference: string, options?: ResolveCardOptions) => Promise<Uuid> {
  // Long-lived importers can visit millions of cards. Bound reference memoization; UUIDs already
  // name their destination and must not consume cache space merely for passing through the SDK.
  const maximumEntries = 1_000;
  const cache = new Map<string, Promise<Uuid>>();
  return (reference, options = {}) => {
    const normalized = reference.trim();
    if (UUID_PATTERN.test(normalized)) return Promise.resolve(normalized);
    const canonical = parseCardUrl(normalized);
    const cacheKey = canonical
      ? `${canonical.organisationKey}/${canonical.cardKey}`
      : CARD_KEY_PATTERN.test(normalized)
        ? normalized.toUpperCase()
        : normalized.toLowerCase();
    let pending = cache.get(cacheKey);
    if (!pending) {
      // The shared lookup deliberately runs without any one caller's signal: other callers may be
      // awaiting it, and one of them cancelling must not fail the rest. Each caller's own signal
      // ends only its own wait (below); the first caller's timeout bounds the shared request.
      pending = resolveCardReference(http, normalized, { timeoutMs: options.timeoutMs });
      cache.set(cacheKey, pending);
      if (cache.size > maximumEntries) cache.delete(cache.keys().next().value!);
      // Only successful resolutions are worth remembering. A not-found or transient failure must not
      // pin the instance to that answer once the card exists, access is granted, or the API is back.
      pending.catch(() => {
        if (cache.get(cacheKey) === pending) cache.delete(cacheKey);
      });
    } else {
      // Keep frequently used references warm while a large batch streams past them.
      cache.delete(cacheKey);
      cache.set(cacheKey, pending);
    }
    return options.signal ? abortable(pending, options.signal) : pending;
  };
}

/** Settle with the signal's reason as soon as it aborts, without cancelling the shared work. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
