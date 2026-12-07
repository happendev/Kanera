import { afterEach, describe, expect, it, vi } from "vitest";
import { isSignedMediaUrlExpired, visibleSignedMediaUrl } from "./signed-media-url";

// All timestamps are anchored to a fixed "now" so the 5-minute skew window is
// deterministic regardless of when the suite runs.
const NOW = Date.parse("2026-06-26T12:00:00.000Z");
const MINUTE = 60_000;

function signed(expiryMs: number, opts: { share?: boolean } = {}): string {
  const share = opts.share ? "&s=share" : "";
  return `https://board.kanera.app/api/media/client-1/cards/card-1/cover.png?t=token&e=${expiryMs}${share}`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("isSignedMediaUrlExpired", () => {
  it("treats a near-expiry token (within the skew window) as stale", () => {
    vi.useFakeTimers().setSystemTime(NOW);
    // 1 minute of life left is inside the 5-minute skew margin, so it would race
    // into a 404 by the time the request reaches the origin.
    expect(isSignedMediaUrlExpired(signed(NOW + MINUTE))).toBe(true);
  });
});

describe("visibleSignedMediaUrl", () => {
  it("returns a valid signed URL but suppresses an expired one", () => {
    vi.useFakeTimers().setSystemTime(NOW);
    const valid = signed(NOW + 60 * MINUTE);
    expect(visibleSignedMediaUrl(valid)).toBe(valid);
    expect(visibleSignedMediaUrl(signed(NOW - MINUTE))).toBeNull();
  });
});
