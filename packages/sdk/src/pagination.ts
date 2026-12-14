import type { CursorPage } from "./types.js";

/**
 * Async iteration over paginated endpoints.
 *
 * Every list endpoint in Kanera is bounded — there is no "give me the whole board" call — so the
 * common integration bug is reading page one and silently treating it as the whole set. These
 * helpers make the loop the default shape rather than something each caller reimplements.
 */

export interface PageIterator<T> extends AsyncIterable<T> {
  /** Collect every page into one array. Only for sets you know are small. */
  all(limit?: number): Promise<T[]>;
}

export interface CursorPaginationOptions {
  /** Safety cap against broken or cyclic cursors. */
  maxPages?: number;
}

function iterator<T>(pages: () => AsyncGenerator<T[], void, undefined>): PageIterator<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for await (const page of pages()) yield* page;
    },
    async all(limit = Infinity) {
      if (limit <= 0) return [];
      const collected: T[] = [];
      for await (const page of pages()) {
        for (const item of page) {
          collected.push(item);
          if (collected.length >= limit) return collected;
        }
      }
      return collected;
    },
  };
}

/** For endpoints returning `{ items, nextCursor }`; the cursor is opaque and passed back unchanged. */
export function paginateCursor<T>(
  fetchPage: (cursor: string | undefined) => Promise<CursorPage<T>>,
  options: CursorPaginationOptions = {},
): PageIterator<T> {
  const maxPages = options.maxPages ?? 10_000;
  return iterator<T>(async function* () {
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    let pagesFetched = 0;
    do {
      if (pagesFetched >= maxPages) {
        // Stopping quietly would hand back a partial set that looks complete, the exact bug this
        // module exists to prevent.
        throw new Error(`Pagination stopped after ${maxPages} pages without reaching the end`);
      }
      const page: CursorPage<T> = await fetchPage(cursor);
      pagesFetched += 1;
      yield page.items;
      const next = page.nextCursor ?? undefined;
      if (next !== undefined) {
        if (seenCursors.has(next)) throw new Error("Pagination cursor repeated; the API returned a cyclic cursor");
        seenCursors.add(next);
      }
      cursor = next;
    } while (cursor);
  });
}

/** A page that says itself whether more rows follow, so no lookahead row is needed. */
export interface OffsetPage<T> {
  items: T[];
  hasMore: boolean;
}

/**
 * Kanera directory endpoints (`offsetPagedQuery`) accept one row above their 100-row page so a
 * caller can detect "has more" without a count query. Pass it as `maxLimit` for those endpoints.
 */
export const DIRECTORY_OFFSET_MAX_LIMIT = 101;

/**
 * For endpoints returning a plain array (or an {@link OffsetPage}) with `limit`/`offset`.
 *
 * Without `maxLimit` every request asks for exactly `pageSize` rows and a short or empty page marks
 * the end, which is safe for any endpoint. Lookahead is opt-in because it is only correct when the
 * endpoint is known to honour `pageSize + 1`: one that silently clamps the limit would look finished
 * after its first full page.
 *
 * With `maxLimit`, plain arrays are read with one lookahead row so an exact multiple of `pageSize`
 * ends without an extra empty request, but only while `pageSize + 1` stays within `maxLimit`.
 */
export function paginateOffset<T>(
  fetchPage: (limit: number, offset: number) => Promise<T[] | OffsetPage<T>>,
  pageSize = 50,
  maxLimit?: number,
): PageIterator<T> {
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new RangeError("pageSize must be a positive integer");
  }
  if (maxLimit !== undefined && pageSize > maxLimit) {
    throw new RangeError(`pageSize must be at most ${maxLimit} for this endpoint`);
  }
  const lookahead = maxLimit !== undefined && pageSize < maxLimit;
  return iterator<T>(async function* () {
    let offset = 0;
    for (;;) {
      const result = await fetchPage(lookahead ? pageSize + 1 : pageSize, offset);
      let page: T[];
      let hasMore: boolean;
      if (Array.isArray(result)) {
        hasMore = lookahead ? result.length > pageSize : result.length >= pageSize;
        page = result.length > pageSize ? result.slice(0, pageSize) : result;
      } else {
        page = result.items;
        hasMore = result.hasMore;
      }
      if (page.length === 0) return;
      yield page;
      if (!hasMore) return;
      offset += page.length;
    }
  });
}
