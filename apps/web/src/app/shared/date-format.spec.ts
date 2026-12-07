import { describe, expect, it } from "vitest";
import { appLocale } from "../core/i18n/locale";
import { formatDate, formatDateTime, formatFeedTime, formatRelativeTime, formatTime } from "./date-format";

// Expectations are computed through Intl in the interface language rather than hardcoded.
const d = (opts: Intl.DateTimeFormatOptions, date: Date) => new Intl.DateTimeFormat(appLocale(), opts).format(date);

describe("date-format", () => {
  const now = new Date(2026, 8, 6, 10, 0);
  const thisYear = new Date(2026, 2, 4, 14, 32);

  it("treats YYYY-MM-DD strings as local calendar days", () => {
    expect(formatDate("2026-03-04", "medium", { now })).toBe(d({ day: "numeric", month: "short", year: "numeric" }, new Date(2026, 2, 4)));
  });

  it("compact shows a time today and a date otherwise", () => {
    const today = new Date(2026, 8, 6, 8, 5);
    expect(formatDateTime(today, "compact", { now })).toBe(formatTime(today));
    expect(formatDateTime(thisYear, "compact", { now })).toBe(formatDate(thisYear, "short", { now }));
  });

  it("renders a day key as the same calendar day regardless of the requested zone", () => {
    expect(formatDate("2026-03-04", "medium", { now, timeZone: "Pacific/Kiritimati" })).toBe(formatDate("2026-03-04", "medium", { now }));
    expect(formatDate("2026-03-04", "medium", { now, timeZone: "Pacific/Pago_Pago" })).toBe(formatDate("2026-03-04", "medium", { now }));
  });

  it("applies the requested zone to instants", () => {
    const lateEvening = new Date("2026-12-31T23:30:00Z");
    expect(formatDateTime(lateEvening, "medium", { now, timeZone: "Asia/Tokyo" })).toBe(`${d({ day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Tokyo" }, lateEvening)}, ${d({ hour: "numeric", minute: "2-digit", timeZone: "Asia/Tokyo" }, lateEvening)}`);
    // Same instant, different calendar year across the two zones: the short style adds the year only where needed.
    expect(formatDate(lateEvening, "short", { now: new Date(2026, 11, 31), timeZone: "Asia/Tokyo" })).toContain("2027");
    expect(formatDate(lateEvening, "short", { now: new Date(2026, 11, 31), timeZone: "UTC" })).not.toContain("2027");
  });

  it("relative and feed times agree under an hour and diverge after", () => {
    const fiveMinutes = new Date(now.getTime() - 5 * 60_000);
    const threeDays = new Date(now.getTime() - 3 * 86_400_000);
    expect(formatRelativeTime(fiveMinutes, { now })).toBe("5m ago");
    expect(formatFeedTime(fiveMinutes, { now })).toBe("5m ago");
    expect(formatRelativeTime(threeDays, { now })).toBe("3d ago");
    expect(formatFeedTime(threeDays, { now })).toBe(formatDateTime(threeDays, "short", { now }));
  });
});
