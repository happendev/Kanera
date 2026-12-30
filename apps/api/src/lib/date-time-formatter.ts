/**
 * Reuse ICU formatters across rows and requests, never the date-dependent formatted output.
 *
 * The locale is required: display callers pass the reader's locale (mail and push use the
 * recipient's, via ./i18n/format.ts), and internal calculations use `wallClockParts` below instead of
 * relying on any locale's `.format()` output shape.
 */
export function dateTimeFormatter(options: Intl.DateTimeFormatOptions, locale: string) {
  const formatters = new Map<string, Intl.DateTimeFormat>();
  return (timeZone: string): Intl.DateTimeFormat => {
    const existing = formatters.get(timeZone);
    if (existing) return existing;
    const formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    // Zones may come from imports or profiles. Bound retained ICU objects even when inputs vary;
    // failed construction is not cached so callers retain their existing fallback behavior.
    if (formatters.size >= 128) formatters.delete(formatters.keys().next().value!);
    formatters.set(timeZone, formatter);
    return formatter;
  };
}

// Only the numeric parts are read, never the joined string, so locale date order and punctuation
// cannot leak into keys. Gregorian/Latin digits are pinned because a locale's default calendar or
// numbering system would otherwise change the part values; h23 keeps midnight as 00, not 24.
const wallClockFormatter = dateTimeFormatter({
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
}, "en-US");

export interface WallClockParts {
  /** YYYY-MM-DD */
  date: string;
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
  second: number;
}

// Bounded per-second cache so batch due-date checks (e.g. hundreds of checklist items evaluated
// against the same `now` and timezone) avoid repeating `Intl.DateTimeFormat.formatToParts`.
const wallClockCache = new Map<string, { epochSec: number; parts: WallClockParts }>();

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function utcWallClockParts(date: Date): WallClockParts {
  if (!Number.isFinite(date.getTime())) throw new RangeError("Invalid time value");
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  return {
    date: `${year}-${month}-${day}`,
    year,
    month,
    day,
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

/** Wall-clock parts of an instant in `timeZone`. Throws RangeError for an unknown zone. */
export function wallClockParts(date: Date, timeZone: string): WallClockParts {
  if (timeZone === "UTC" || timeZone === "Etc/UTC" || timeZone === "GMT") {
    return utcWallClockParts(date);
  }
  const epochSec = Math.floor(date.getTime() / 1000);
  const cached = wallClockCache.get(timeZone);
  if (cached && cached.epochSec === epochSec) return cached.parts;

  const rawParts = wallClockFormatter(timeZone).formatToParts(date);
  let year = "";
  let month = "";
  let day = "";
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of rawParts) {
    switch (part.type) {
      case "year": year = part.value.padStart(4, "0"); break;
      case "month": month = part.value; break;
      case "day": day = part.value; break;
      case "hour": hour = Number(part.value); break;
      case "minute": minute = Number(part.value); break;
      case "second": second = Number(part.value); break;
    }
  }
  const result: WallClockParts = {
    date: `${year}-${month}-${day}`,
    year,
    month,
    day,
    hour,
    minute,
    second,
  };
  if (Number.isFinite(epochSec)) {
    if (!cached && wallClockCache.size >= 128) {
      wallClockCache.delete(wallClockCache.keys().next().value!);
    }
    wallClockCache.set(timeZone, { epochSec, parts: result });
  }
  return result;
}

/**
 * The instant at which clocks in `timeZone` show a wall-clock time, given as `Date.UTC` of its fields.
 * The second pass settles times near a daylight-saving change, where the first guess can use the wrong
 * offset; a time the change skips resolves to an instant next to the gap.
 */
export function wallTimeToInstant(wallTimeUtcMs: number, timeZone: string): Date {
  const offsetAt = (date: Date): number => {
    const local = wallClockParts(date, timeZone);
    return Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day), local.hour, local.minute, local.second) - date.getTime();
  };
  const first = new Date(wallTimeUtcMs - offsetAt(new Date(wallTimeUtcMs)));
  return new Date(wallTimeUtcMs - offsetAt(first));
}

/**
 * Like `wallClockParts`, but an unknown, malformed or empty zone falls back to UTC: a bad stored
 * zone must degrade, not take down a read path.
 */
export function wallClockPartsOrUtc(date: Date, timeZone: string): WallClockParts {
  try {
    return wallClockParts(date, timeZone || "UTC");
  } catch {
    return wallClockParts(date, "UTC");
  }
}
