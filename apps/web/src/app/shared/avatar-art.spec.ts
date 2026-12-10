import { describe, expect, it } from "vitest";
import { AVATAR_SWATCHES, avatarArt, avatarArtUri, type AvatarThemeFamily } from "./avatar-art";

// Failure modes these catch, none of which E2E would notice (it only ever sees a handful of seeded
// people, and a faint or clipped avatar still "renders"):
// - a swatch edit leaves eyes unreadable, or a body that vanishes into one of the theme surfaces;
// - a shape edit pushes part of a figure outside the 100×100 frame, where the <img> crops it;
// - the hash stops being deterministic, or a theme switch changes a person's hue or silhouette.

/**
 * --bg, --surface and --surface-2 per theme, from styles.scss. Avatars sit on all three, and an
 * <img> cannot follow CSS variables, so a new theme or a retuned surface must be added here.
 */
const THEME_SURFACES: Record<string, { family: AvatarThemeFamily; surfaces: string[] }> = {
  dark: { family: "dark", surfaces: ["#0b111b", "#171f2e", "#212d43"] },
  carbon: { family: "dark", surfaces: ["#0d1117", "#151b23", "#1e242c"] },
  light: { family: "light", surfaces: ["#e8ecf2", "#fcfdff", "#f3f5f9"] },
  paper: { family: "light", surfaces: ["#edeae4", "#fdfcfa", "#f7f5f1"] },
};

/** Eyes are small marks that must read at 20px: the WCAG text floor. */
const EYE_FLOOR = 4.5;
/** The body only has to stand off the page as a shape, not carry text. */
const SURFACE_FLOOR = 1.6;

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The visible frame: avatar-art.ts crops the viewBox to the middle 90 units. */
const FRAME_MIN = 5;
const FRAME_MAX = 95;

/** The coordinate pairs in SVG path data, resolving H and V against the current point. */
function points(d: string): [number, number][] {
  const out: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (const [, cmd, args] of d.matchAll(/([MCQLHVZ])([^MCQLHVZ]*)/g)) {
    const n = (args!.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    if (cmd === "H") x = n[0]!;
    else if (cmd === "V") y = n[0]!;
    else for (let i = 0; i + 1 < n.length; i += 2) [x, y] = [n[i]!, n[i + 1]!];
    if (cmd !== "Z") {
      if (cmd === "H" || cmd === "V") out.push([x, y]);
      else for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i]!, n[i + 1]!]);
    }
  }
  return out;
}

function widen(b: { x0: number; x1: number; y0: number; y1: number }, x: number, y: number, r: number) {
  b.x0 = Math.min(b.x0, x - r);
  b.x1 = Math.max(b.x1, x + r);
  b.y0 = Math.min(b.y0, y - r);
  b.y1 = Math.max(b.y1, y + r);
}

const seeds = Array.from({ length: 3000 }, (_, i) => `0193${i.toString(16).padStart(4, "0")}-7c1a-7d22-9f00-${i}`);

describe("avatar swatches", () => {
  it("keep eyes readable against both gradient stops", () => {
    for (const [family, swatches] of Object.entries(AVATAR_SWATCHES)) {
      for (const [from, to, eye] of swatches) {
        expect(contrast(eye, from), `${family} ${from} eye`).toBeGreaterThanOrEqual(EYE_FLOOR);
        expect(contrast(eye, to), `${family} ${to} eye`).toBeGreaterThanOrEqual(EYE_FLOOR);
      }
    }
  });

  it("stand off every surface of every theme in their family", () => {
    for (const [theme, { family, surfaces }] of Object.entries(THEME_SURFACES)) {
      for (const [from, to] of AVATAR_SWATCHES[family]) {
        for (const surface of surfaces) {
          expect(contrast(from, surface), `${theme} ${from} on ${surface}`).toBeGreaterThanOrEqual(SURFACE_FLOOR);
          expect(contrast(to, surface), `${theme} ${to} on ${surface}`).toBeGreaterThanOrEqual(SURFACE_FLOOR);
        }
      }
    }
  });

  it("line up by hue across families, so a theme switch keeps a person's colour", () => {
    expect(AVATAR_SWATCHES.dark.length).toBe(AVATAR_SWATCHES.light.length);
  });
});

describe("avatarArt", () => {
  it("is deterministic and normalises the identity", () => {
    expect(avatarArt("Priya@Kanera.test ", "dark")).toBe(avatarArt("priya@kanera.test", "dark"));
    // Precomposed and decomposed spellings of the same name are the same person.
    expect(avatarArt("René", "light")).toBe(avatarArt("René", "light"));
    expect(avatarArt("alex", "dark")).not.toBe(avatarArt("alez", "dark"));
  });

  it("keeps the silhouette when the theme family changes; only colours move", () => {
    const stripColour = (svg: string) => svg.replace(/#[0-9a-f]{6}/g, "#");
    for (const seed of seeds.slice(0, 200)) {
      expect(stripColour(avatarArt(seed, "dark"))).toBe(stripColour(avatarArt(seed, "light")));
    }
  });

  it("keeps every figure inside the cropped frame", () => {
    const escapes: string[] = [];
    // The silhouette is family-independent (asserted above), so one family covers the geometry.
    for (const seed of [...seeds, "日本語", "🦊", ""]) {
      const svg = avatarArt(seed, "dark");
      const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
      // Bézier and quadratic curves stay inside their control points' hull, so the extremes of the
      // path data bound the drawn outline.
      for (const [, d] of svg.matchAll(/ d="([^"]+)"/g)) {
        for (const [x, y] of points(d!)) widen(b, x, y, 0);
      }
      for (const [, cx, cy, r] of svg.matchAll(/cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)) widen(b, +cx!, +cy!, +r!);
      if (b.x0 < FRAME_MIN || b.y0 < FRAME_MIN || b.x1 > FRAME_MAX || b.y1 > FRAME_MAX) escapes.push(`${seed} ${JSON.stringify(b)}`);
    }
    expect(escapes).toEqual([]);
  });

  it("uses every swatch and every silhouette across a realistic crowd", () => {
    const fills = new Set<string>();
    let layered = 0;
    let capsules = 0;
    let clouds = 0;
    let smiles = 0;
    for (const seed of seeds) {
      const svg = avatarArt(seed, "dark");
      fills.add(/stop-color="(#[0-9a-f]{6})"/.exec(svg)![1]!);
      const circles = (svg.match(/<circle/g) ?? []).length;
      if (svg.includes('opacity="')) layered++;
      if (circles === 2) capsules++;
      if (circles > 2) clouds++;
      if (svg.includes('fill="none"')) smiles++;
    }
    expect(fills.size).toBe(AVATAR_SWATCHES.dark.length);
    // Rough band shares (capsule 3%, cloud 8%); a broken band table lands far off.
    expect(capsules / seeds.length).toBeGreaterThan(0.01);
    expect(capsules / seeds.length).toBeLessThan(0.06);
    expect(clouds / seeds.length).toBeGreaterThan(0.04);
    expect(clouds / seeds.length).toBeLessThan(0.16);
    // A back layer is an occasional accent: every stack (4%) plus faded twins on 10% of the shapes
    // that take one.
    expect(layered / seeds.length).toBeGreaterThan(0.06);
    expect(layered / seeds.length).toBeLessThan(0.2);
    // 40% ask for a smile; some faces have no room for one.
    expect(smiles / seeds.length).toBeGreaterThan(0.15);
  });

  it("encodes to a data URI that survives an attribute", () => {
    const uri = avatarArtUri("priya@kanera.test", "light");
    expect(uri.startsWith("data:image/svg+xml,")).toBe(true);
    expect(uri).not.toMatch(/["<>#]/);
  });
});
