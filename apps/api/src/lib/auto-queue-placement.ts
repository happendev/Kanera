/**
 * The placement rule behind auto-queue (see auto-queue.ts), kept free of the database so it can be
 * tested on its own.
 */

/** One queue entry, as the placement rule sees it. */
export type PlacementEntry = {
  /** The card's due date, or null for undated, completed, archived or unassigned entries. */
  dueDate: string | null;
  /** In progress, or due today or earlier: a card auto-queue must not move above. */
  protected: boolean;
};

/** Index of the last protected entry before `end`, or -1. */
function lastProtectedBefore(entries: readonly PlacementEntry[], end: number): number {
  for (let index = end - 1; index >= 0; index -= 1) {
    if (entries[index]!.protected) return index;
  }
  return -1;
}

/**
 * Where a dated card not yet in the queue goes, as an index into `entries` to insert before.
 *
 * Never above a protected entry. A due card joins the protected block straight away; otherwise it
 * goes before the first later-dated entry below that block, or last. Equal dates keep arrival order.
 */
export function autoQueueInsertIndex(entries: readonly PlacementEntry[], card: { dueDate: string; due: boolean }): number {
  const floor = lastProtectedBefore(entries, entries.length) + 1;
  if (card.due) return floor;
  for (let index = floor; index < entries.length; index += 1) {
    const dueDate = entries[index]!.dueDate;
    if (dueDate !== null && dueDate > card.dueDate) return index;
  }
  return entries.length;
}

/**
 * Where a queued card that has just become due moves to: straight below the nearest protected entry
 * above it, or the top. Never further down than it already is.
 */
export function autoQueuePromoteIndex(entries: readonly PlacementEntry[], index: number): number {
  return lastProtectedBefore(entries, index) + 1;
}
