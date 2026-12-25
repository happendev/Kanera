/**
 * Local calendar-day helpers shared by every surface that groups timestamps into days.
 *
 * Day keys are always YYYY-MM-DD in the *viewer's* zone, matching the `timeZone` the work-done
 * queries send to the server. Grouping must never go through `toISOString()`, which is
 * UTC: an evening event would jump to the next day for anyone east of UTC.
 */

/** Local YYYY-MM-DD key for a Date. */
export function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Parses a YYYY-MM-DD key back to a Date anchored at local noon.
 *
 * Noon rather than midnight so a DST transition — which can shift a local midnight onto the previous
 * day — cannot move the date the caller reads back out.
 */
export function parseDateKey(key: string): Date {
  return new Date(`${key}T12:00:00`);
}

/**
 * Parses a YYYY-MM-DD input value to a local-midnight Date, or null when the text is not a real
 * calendar date (Feb 30 rolls over in `new Date`, so the parts are checked after construction).
 */
export function parseDateInputValue(value: string): Date | null {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

/** The viewer's IANA zone, as sent to any server query that buckets by calendar day. */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Start of a local day (midnight), for range boundaries sent to the server. */
export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Adds (or subtracts) whole days, staying on local calendar days across DST shifts. */
export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/** Parses a Date or ISO timestamp string into epoch milliseconds, returning null when absent or invalid. */
export function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

const DAY_MS = 86_400_000;

/** Whole calendar days from `from` to `to` (YYYY-MM-DD keys), clamped at 0 when `to` precedes `from`. */
export function daysBetweenKeys(from: string, to: string): number {
  return Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS));
}

/** Inclusive count of calendar days covered by `[from, to]`. */
export function inclusiveDaysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;
}
