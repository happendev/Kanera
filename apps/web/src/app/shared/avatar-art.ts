/**
 * Kanera's generated avatars: the deterministic creature a person gets until they upload a photo.
 *
 * Adapted from blobatar 2.7.0 (MIT, Copyright (c) 2026 Alain, https://github.com/Alain00/blobatar):
 * the superellipse, spline and rounded-polygon path primitives and the eye-fitting arithmetic come
 * from there. Everything Kanera does not use is gone (motion, expressions, framework adapters, trait
 * overrides, the runtime OKLCh palette), and the look is Kanera's own:
 *
 * - Bodies wear a two-stop diagonal gradient from the same family as the logo's stacked cards
 *   (teal→emerald, sky→cyan, indigo→violet, plus the rest of the accent wheel).
 * - Two of the silhouettes are kanban cards: a tilted card, and a card with a second one behind it.
 * - Some creatures smile.
 *
 * The palette is an authored table per theme family rather than computed colour, so a render does
 * no colour maths at all. avatar-art.spec.ts holds every swatch to the eye floor (4.5:1 against both
 * gradient stops) and the surface floor against all four themes' --bg/--surface/--surface-2: an
 * <img> cannot read CSS custom properties, so the swatches have to be safe on every surface of the
 * family by construction. Adding a theme means adding its surfaces to that spec.
 *
 * The SVG is only ever shown through a data: URI in an <img>, which is its own document, so the
 * fixed gradient id cannot collide with another avatar's. Do not inline the markup into the page.
 *
 * ---------------------------------------------------------------------------------------------
 * Portions: MIT License, Copyright (c) 2026 Alain. Permission is hereby granted, free of charge, to
 * any person obtaining a copy of this software and associated documentation files (the "Software"),
 * to deal in the Software without restriction, including without limitation the rights to use, copy,
 * modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
 * persons to whom the Software is furnished to do so, subject to the following conditions: The above
 * copyright notice and this permission notice shall be included in all copies or substantial
 * portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
 * OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 * PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
 * LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
 * IN THE SOFTWARE.
 * ---------------------------------------------------------------------------------------------
 */

export type AvatarThemeFamily = "dark" | "light";

/** `[gradient from, gradient to, eye]`. */
export type AvatarSwatch = readonly [string, string, string];

const INK = "#0b111b"; // dark theme --bg, so dark eyes match the app's own near-black
const SNOW = "#f8fafc";

/**
 * Ten hue families, two tones each, in the same order in both families so a person keeps their
 * hue when they switch theme; only the lightness moves. Dark themes pair a vivid tone with a soft
 * pastel; light themes pair the vivid tone with a deep one, since pastels vanish on near-white.
 * Every hue is a bright one: a quiet slate read as a dark, colourless avatar.
 */
export const AVATAR_SWATCHES: Record<AvatarThemeFamily, readonly AvatarSwatch[]> = {
  dark: [
    ["#2dd4bf", "#34d399", INK], ["#99f6e4", "#a7f3d0", INK], // teal
    ["#38bdf8", "#22d3ee", INK], ["#bae6fd", "#a5f3fc", INK], // sky
    ["#818cf8", "#a78bfa", INK], ["#c7d2fe", "#ddd6fe", INK], // indigo
    ["#fb7185", "#f472b6", INK], ["#fecdd3", "#fbcfe8", INK], // rose
    ["#fbbf24", "#fb923c", INK], ["#fde68a", "#fed7aa", INK], // amber
    ["#a3e635", "#4ade80", INK], ["#d9f99d", "#bbf7d0", INK], // lime
    ["#e879f9", "#c084fc", INK], ["#f5d0fe", "#e9d5ff", INK], // fuchsia
    ["#fb923c", "#f87171", INK], ["#fed7aa", "#fecaca", INK], // coral
    ["#60a5fa", "#818cf8", INK], ["#bfdbfe", "#c7d2fe", INK], // blue
    ["#facc15", "#fbbf24", INK], ["#fef08a", "#fde68a", INK], // yellow
  ],
  light: [
    ["#14b8a6", "#10b981", INK], ["#0f766e", "#047857", SNOW], // teal
    ["#0ea5e9", "#06b6d4", INK], ["#0369a1", "#0e7490", SNOW], // sky
    ["#818cf8", "#a78bfa", INK], ["#4338ca", "#6d28d9", SNOW], // indigo
    ["#f43f5e", "#ec4899", INK], ["#be123c", "#be185d", SNOW], // rose
    ["#f59e0b", "#f97316", INK], ["#b45309", "#c2410c", SNOW], // amber
    ["#84cc16", "#22c55e", INK], ["#4d7c0f", "#15803d", SNOW], // lime
    ["#d946ef", "#a855f7", INK], ["#a21caf", "#7e22ce", SNOW], // fuchsia
    ["#f97316", "#ef4444", INK], ["#c2410c", "#b91c1c", SNOW], // coral
    ["#60a5fa", "#818cf8", INK], ["#1d4ed8", "#4338ca", SNOW], // blue
    // Yellow's deep tone is brown, so its second light tone is a bright gold instead.
    ["#e6ad06", "#f59e0b", INK], ["#ca8a04", "#d97706", INK], // yellow
  ],
};

// ─── Seeded randomness ─────────────────────────────────────────────────────────────────────────

/** murmur3 fmix32: full avalanche, so "alex" and "alez" look unrelated. */
function fmix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const utf8 = new TextEncoder();

/**
 * Trait slots. Each trait reads its own numbered slot from the seed, so traits are independent and a
 * new one appended at the end leaves every existing avatar untouched. Never renumber or reuse.
 */
const enum T {
  Swatch, Shape, BodyR, BodyRatio, BodyX, BodyY, BodyN, BodyRot, Pts,
  EyeRx, EyeRatio, EyeScale, EyeStretch, EyeGap, GazeX, GazeY, /** retired */ EyeDy, EyeLean, EyeLean2, EyeN,
  Smile, SmileW, Lobes, Back, PolyRound, GradAngle,
  /** Spline radii and cloud lobes take 8 consecutive slots each from here. */
  Radii = 32, LobeR = 40,
  /** Appended after the 8-slot runs above. */
  Mood = 48, MoodSide, MoodAmt, MoodBend, Tail, Twin, TwinAngle, TwinGap, TwinFade, ThirdCard, TwinSide, Nub, NubAngle, NubSize, NubSide, TailUp,
}

type Rand = (slot: number) => number;

function seeded(identity: string): Rand {
  // UTF-8 bytes rather than UTF-16 units, so names outside the BMP hash the same in every engine.
  const bytes = utf8.encode(identity.normalize("NFC").trim().toLowerCase());
  let h = 0x6a09e667 ^ bytes.length;
  for (const byte of bytes) {
    h = Math.imul(h ^ byte, 0xcc9e2d51);
    h = (h << 13) | (h >>> 19);
  }
  return (slot) => fmix(h ^ Math.imul(slot + 1, 0x9e3779b9)) / 4294967296;
}

// ─── Path primitives (from blobatar) ───────────────────────────────────────────────────────────

const r2 = (v: number) => {
  const s = Math.round(v * 100) / 100;
  return Object.is(s, -0) ? "0" : String(s);
};

interface Ellipse { cx: number; cy: number; rx: number; ry: number }
interface Squircle extends Ellipse { n: number; rot: number }

/** |x/a|^n + |y/b|^n = 1 as four cubics; n=2 an ellipse, n≈4.5 a card corner. */
function superellipse({ cx, cy, rx, ry, n, rot }: Squircle): string {
  // Above n≈5.55 the control offset would exceed the radius and bulge past the bounding box.
  const k = Math.min(1, (8 * Math.pow(2, -1 / n) - 4) / 3);
  const ak = rx * k;
  const bk = ry * k;
  const pts: [number, number][] = [
    [rx, 0], [rx, bk], [ak, ry], [0, ry], [-ak, ry], [-rx, bk], [-rx, 0],
    [-rx, -bk], [-ak, -ry], [0, -ry], [ak, -ry], [rx, -bk], [rx, 0],
  ];
  const t = (rot * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const at = (i: number) => {
    const [x, y] = pts[i]!;
    return `${r2(cx + x * cos - y * sin)} ${r2(cy + x * sin + y * cos)}`;
  };
  let d = `M${at(0)}`;
  for (let i = 1; i < 13; i += 3) d += `C${at(i)} ${at(i + 1)} ${at(i + 2)}`;
  return d + "Z";
}

/** A pebble: radii around a circle joined by a closed Catmull-Rom spline. */
function spline(b: Ellipse, radii: number[]): string {
  const n = radii.length;
  const p = radii.map((m, i): [number, number] => {
    const a = (2 * Math.PI * i) / n;
    return [b.cx + b.rx * m * Math.cos(a), b.cy + b.ry * m * Math.sin(a)];
  });
  const at = (i: number) => p[((i % n) + n) % n]!;
  let d = `M${r2(p[0]![0])} ${r2(p[0]![1])}`;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = at(i - 1);
    const [x1, y1] = at(i);
    const [x2, y2] = at(i + 1);
    const [x3, y3] = at(i + 2);
    d += `C${r2(x1 + (x2 - x0) / 6)} ${r2(y1 + (y2 - y0) / 6)} ${r2(x2 - (x3 - x1) / 6)} ${r2(y2 - (y3 - y1) / 6)} ${r2(x2)} ${r2(y2)}`;
  }
  return d + "Z";
}

/** A regular polygon with rounded corners; vertex at the top. */
function polygon(b: Ellipse, sides: number, round: number, rot: number): string {
  const k = round / 2;
  const t0 = (rot * Math.PI) / 180 - Math.PI / 2;
  const v = Array.from({ length: sides }, (_, i): [number, number] => {
    const a = t0 + (2 * Math.PI * i) / sides;
    return [b.cx + b.rx * Math.cos(a), b.cy + b.ry * Math.sin(a)];
  });
  const at = (i: number) => v[((i % sides) + sides) % sides]!;
  const cut = (i: number, j: number) => {
    const [x0, y0] = at(i);
    const [x1, y1] = at(j);
    return `${r2(x0 + (x1 - x0) * k)} ${r2(y0 + (y1 - y0) * k)}`;
  };
  let d = `M${cut(0, -1)}`;
  for (let i = 0; i < sides; i++) {
    const [x, y] = at(i);
    d += `Q${r2(x)} ${r2(y)} ${cut(i, i + 1)}L${cut(i + 1, i)}`;
  }
  return d + "Z";
}

const rad = (deg: number) => (deg * Math.PI) / 180;

const circle = (cx: number, cy: number, r: number) => `<circle cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(r)}"/>`;

/**
 * Sometimes a small round nub on one upper shoulder, like an ear, merged into the body's edge at
 * `edge` (a share of the body's radii). Drawn as a path, not a <circle>, so it does not read as a
 * capsule or cloud lobe anywhere circles are counted.
 */
function nub(rand: Rand, b: Ellipse, edge: number): string {
  if (rand(T.Nub) >= 0.25) return "";
  const a = rad(-90 + (rand(T.NubSide) < 0.5 ? -1 : 1) * roll(rand, T.NubAngle, 35, 60));
  const r = Math.min(b.rx, b.ry) * roll(rand, T.NubSize, 0.22, 0.3);
  return `<path d="${superellipse({ cx: b.cx + Math.cos(a) * b.rx * edge, cy: b.cy + Math.sin(a) * b.ry * edge, rx: r, ry: r, n: 2, rot: 0 })}"/>`;
}

// ─── Silhouettes ────────────────────────────────────────────────────────────────────────────────

interface Figure {
  /** Body markup, drawn in the gradient. */
  body: string;
  /** Optional markup drawn behind the body at reduced opacity (the stack's second card). */
  back?: string;
  /** Opacity of `back`; 0.5 unless set. */
  backOpacity?: number;
  /** Optional third layer, fainter still, behind `back`. */
  far?: string;
  /** Where the eyes and mouth must fit. */
  face: Ellipse;
  /** Body half-width, which scales the eyes. */
  scale: number;
}

const roll = (rand: Rand, slot: number, min: number, max: number) => min + rand(slot) * (max - min);
const jitter = (rand: Rand, slot: number, amount: number) => (rand(slot) * 2 - 1) * amount;

/**
 * `[build, upper edge of its band]`. Round and pebble are everyday; the two card shapes are the
 * Kanera signature and come up often enough to be noticed; the rest are finds. The bands partition
 * [0, 1), so any change here re-rolls a share of existing avatars.
 */
const SHAPES: readonly [build: (rand: Rand, cx: number, cy: number, r: number) => Figure, upTo: number, twins?: true][] = [
  // Round: a soft superellipse, between circle and squircle.
  [(rand, cx, cy, r) => {
    const b = { cx, cy, rx: r, ry: r * roll(rand, T.BodyRatio, 0.92, 1.06), n: roll(rand, T.BodyN, 2, 2.6), rot: 0 };
    return { body: `<path d="${superellipse(b)}"/>` + nub(rand, b, 0.95), face: b, scale: r };
  }, 0.23, true],
  // Pebble: lopsided spline.
  [(rand, cx, cy, r) => {
    const b = { cx, cy, rx: r * 0.98, ry: r * 0.98 * roll(rand, T.BodyRatio, 0.92, 1.06) };
    const radii = Array.from({ length: 6 + Math.floor(rand(T.Pts) * 3) }, (_, i) => 1 + jitter(rand, T.Radii + i, 0.14));
    const k = Math.min(...radii) * 0.95;
    // The nub sits on the pebble's narrowest radius, so it always merges with the edge.
    return { body: `<path d="${spline(b, radii)}"/>` + nub(rand, b, k * 1.02), face: { cx, cy, rx: b.rx * k, ry: b.ry * k }, scale: b.rx };
  }, 0.43, true],
  // Card: a kanban card, landscape and gently tilted.
  [(rand, cx, cy, r) => {
    const b = { cx, cy, rx: r * 1.02, ry: r * roll(rand, T.BodyRatio, 0.74, 0.88), n: roll(rand, T.BodyN, 4, 5.2), rot: jitter(rand, T.BodyRot, 9) };
    return { body: `<path d="${superellipse(b)}"/>`, face: { cx, cy, rx: b.rx * 0.8, ry: b.ry * 0.8 }, scale: b.rx };
  }, 0.55, true],
  // Stack: the card with a second one fanned out behind it, like the logo's column of cards.
  [(rand, cx, cy, r) => {
    // Some stacks fan a third card out the other way, so it peeks from behind the front one's
    // opposite top corner. Those stay centred and a little smaller, so both fans fit the frame.
    const fan3 = rand(T.ThirdCard) < 0.35;
    const s = r * (fan3 ? 0.82 : 0.9);
    const tilt = jitter(rand, T.BodyRot, 6);
    const side = rand(T.Back) < 0.5 ? -1 : 1;
    const front = { cx: cx - side * (fan3 ? 0.5 : 3), cy: cy + 4, rx: s, ry: s * roll(rand, T.BodyRatio, 0.74, 0.86), n: roll(rand, T.BodyN, 4, 5.2), rot: tilt };
    const back = { ...front, cx: front.cx + side * 7, cy: front.cy - 9, rot: tilt + side * 9 };
    const third = fan3 ? { ...front, cx: front.cx - side * 6, cy: front.cy - 8, rot: tilt - side * 8 } : null;
    return {
      body: `<path d="${superellipse(front)}"/>`,
      back: `<path d="${superellipse(back)}"/>`,
      ...(third ? { far: `<path d="${superellipse(third)}"/>` } : {}),
      face: { cx: front.cx, cy: front.cy, rx: front.rx * 0.8, ry: front.ry * 0.8 },
      scale: front.rx,
    };
  }, 0.59],
  // Capsule: a wide pill.
  [(rand, cx, cy, r) => {
    const rx = r * 1.04;
    const ry = rx * roll(rand, T.BodyRatio, 0.56, 0.68);
    const run = rx - ry;
    const body = `<path d="M${r2(cx - run)} ${r2(cy - ry)}H${r2(cx + run)}V${r2(cy + ry)}H${r2(cx - run)}Z"/>` + circle(cx - run, cy, ry) + circle(cx + run, cy, ry);
    return { body, face: { cx, cy, rx: rx * 0.9, ry: ry * 0.9 }, scale: rx * 0.9 };
  }, 0.62],
  // Cloud: a pebble with lobes along the top.
  [(rand, cx, cy, r) => {
    const s = r * 0.8;
    const b = { cx, cy: cy + 4, rx: s, ry: s };
    const radii = Array.from({ length: 6 + Math.floor(rand(T.Pts) * 3) }, (_, i) => 1 + jitter(rand, T.Radii + i, 0.1));
    const lobes = 4 + Math.floor(rand(T.Lobes) * 2);
    let body = "";
    for (let i = 0; i < lobes; i++) {
      const a = Math.PI + (Math.PI * (i + 0.5)) / lobes;
      body += circle(b.cx + Math.cos(a) * s * 0.8, b.cy + Math.sin(a) * s * 0.55, s * roll(rand, T.LobeR + i, 0.42, 0.56));
    }
    const k = Math.min(...radii) * 0.92;
    return { body: body + `<path d="${spline(b, radii)}"/>`, face: { cx: b.cx, cy: b.cy, rx: s * k, ry: s * k }, scale: s };
  }, 0.7],
  // Hexagon: rounded, slightly turned.
  [(rand, cx, cy, r) => {
    const b = { cx, cy, rx: r * 1.04, ry: r * 1.04 };
    const body = `<path d="${polygon(b, 6, roll(rand, T.PolyRound, 0.3, 0.55), jitter(rand, T.BodyRot, 10))}"/>`;
    return { body, face: { cx, cy, rx: b.rx * 0.8, ry: b.ry * 0.8 }, scale: b.rx };
  }, 0.77, true],
  // Tumble: a squircle knocked well over, like a card mid-drag.
  [(rand, cx, cy, r) => {
    const side = rand(T.Back) < 0.5 ? -1 : 1;
    const b = { cx, cy, rx: r * 0.86, ry: r * 0.86 * roll(rand, T.BodyRatio, 0.86, 1), n: roll(rand, T.BodyN, 3, 4), rot: side * roll(rand, T.BodyRot, 24, 38) };
    return { body: `<path d="${superellipse(b)}"/>`, face: { cx, cy, rx: b.ry * 0.78, ry: b.ry * 0.78 }, scale: b.ry };
  }, 0.85, true],
  // Gumdrop: a soft triangle resting on its base. Centred on its inscribed circle, then nudged down
  // so the apex and the base sit evenly in the frame.
  [(rand, cx, cy, r) => {
    const R = r * 1.16;
    const b = { cx: cx + jitter(rand, T.BodyRot, 2), cy: cy + R * 0.2, rx: R * roll(rand, T.BodyRatio, 1, 1.1), ry: R };
    const body = `<path d="${polygon(b, 3, roll(rand, T.PolyRound, 0.6, 0.74), 0)}"/>`;
    // The face sits a little above the triangle's centroid, so the eyes land about halfway down the
    // body like the other shapes' eye-line, and stays narrow enough for the sloping sides there.
    return { body, face: { cx: b.cx, cy: b.cy - R * 0.1, rx: R * 0.46, ry: R * 0.42 }, scale: R * 0.66 };
  }, 0.93, true],
  // Teardrop: a round body drawn out to a soft point, either straight up (with a slight wobble) or
  // leaning to the upper left or right.
  [(rand, cx, cy, r) => {
    const R = r * 0.84;
    const tilt = rand(T.TailUp) < 0.4 ? roll(rand, T.Tail, 0, 8) : roll(rand, T.Tail, 15, 35);
    const a = rad(-90 + (rand(T.Back) < 0.5 ? -1 : 1) * tilt);
    const reach = R * 1.5;
    // Shift the body away from the tail so the whole drop stays centred.
    const ox = cx - Math.cos(a) * R * 0.25;
    const oy = cy - Math.sin(a) * R * 0.25;
    const tip: [number, number] = [ox + Math.cos(a) * reach, oy + Math.sin(a) * reach];
    const phi = Math.acos(R / reach);
    const tangent = (sgn: number): [number, number] => [ox + Math.cos(a + sgn * phi) * R, oy + Math.sin(a + sgn * phi) * R];
    const near = ([x, y]: [number, number]): string => `${r2(tip[0] + (x - tip[0]) * 0.2)} ${r2(tip[1] + (y - tip[1]) * 0.2)}`;
    const t1 = tangent(-1);
    const t2 = tangent(1);
    // The circle supplies the round end; the path only adds the tail, closing through the centre.
    const tail = `<path d="M${r2(t1[0])} ${r2(t1[1])}L${near(t1)}Q${r2(tip[0])} ${r2(tip[1])} ${near(t2)}L${r2(t2[0])} ${r2(t2[1])}L${r2(ox)} ${r2(oy)}Z"/>`;
    return { body: circle(ox, oy, R) + tail, face: { cx: ox, cy: oy, rx: R * 0.8, ry: R * 0.8 }, scale: R };
  }, 1],
];

// ─── Face ───────────────────────────────────────────────────────────────────────────────────────

/**
 * How a face holds its eyes, `[mood, upper edge of its band]` like SHAPES. Calm is the plain pair;
 * the rest carry the expression in the eyes alone: which way they lean, whether they curve, how
 * they differ in size and where they look.
 */
const enum Mood { Calm, Glance, Curious, Soft, Bold, Wide }
const MOODS: readonly [Mood, number][] = [
  [Mood.Calm, 0.3], [Mood.Glance, 0.5], [Mood.Curious, 0.64], [Mood.Soft, 0.78], [Mood.Bold, 0.88], [Mood.Wide, 1],
];

/** One eye, centred relative to the face. `rot` leans its top clockwise; `bend` bows it sideways. */
interface Eye { x: number; y: number; w: number; h: number; rot: number; bend: number; n: number }

/** Half-extents of an eye's outline, for spacing and fitting. */
function extent(e: Eye): [number, number] {
  const t = rad(e.rot);
  const s = Math.abs(Math.sin(t));
  const c = Math.abs(Math.cos(t));
  return [e.w * c + e.h * s + Math.abs(e.bend), e.h * c + e.w * s + Math.abs(e.bend)];
}

function drawEye(e: Eye, cx: number, cy: number): string {
  const x = cx + e.x;
  const y = cy + e.y;
  if (!e.bend) return `<path d="${superellipse({ cx: x, cy: y, rx: e.w, ry: e.h, n: e.n, rot: e.rot })}"/>`;
  // A bowed capsule: a round-capped stroke along a quadratic. The bow stays under the half-width, so
  // the fill between the chord and the curve stays hidden inside the stroke.
  const t = rad(e.rot);
  const run = Math.max(0, e.h - e.w);
  const [ux, uy] = [Math.sin(t) * run, -Math.cos(t) * run];
  const [px, py] = [Math.cos(t) * e.bend * 2, Math.sin(t) * e.bend * 2];
  return `<path d="M${r2(x - ux)} ${r2(y - uy)}Q${r2(x + px)} ${r2(y + py)} ${r2(x + ux)} ${r2(y + uy)}" stroke-width="${r2(e.w * 2)}" stroke-linecap="round"/>`;
}

/** Two eyes in one of the moods, fitted inside the face, then an optional smile beneath them. */
function face(rand: Rand, f: Ellipse, scale: number): string {
  const pick = rand(T.Mood);
  const mood = (MOODS.find(([, upTo]) => pick < upTo) ?? MOODS[MOODS.length - 1]!)[0];
  const side = rand(T.MoodSide) < 0.5 ? -1 : 1;
  const amt = rand(T.MoodAmt);
  const bowed = rand(T.MoodBend);

  const w = roll(rand, T.EyeRx, 0.095, 0.12) * scale;
  const ratio = roll(rand, T.EyeRatio, 1.7, 2.6);
  // The pair stays nearly matched and on one eye-line: wider size gaps and a vertical offset between
  // the eyes made faces look misassembled rather than expressive.
  const eyeScale = roll(rand, T.EyeScale, 0.95, 1.05);
  const stretch = roll(rand, T.EyeStretch, 0.96, 1.04);
  const clearance = roll(rand, T.EyeGap, 0.1, 0.22) * scale;
  const n = roll(rand, T.EyeN, 3.5, 6);
  const lean = jitter(rand, T.EyeLean, 6);
  const lean2 = lean + jitter(rand, T.EyeLean2, 3.5);
  // Bold already reads in its brows, and Curious's uneven eyes leave a smile looking lopsided.
  const smiles = rand(T.Smile) < 0.4 && mood !== Mood.Bold && mood !== Mood.Curious;

  let gx = jitter(rand, T.GazeX, 0.08) * f.rx;
  // Eyes sit on an eye-line in the upper part of the face, not at its middle, where they read as
  // low. A smiling face sits a touch higher still so the mouth has room below.
  let gy = roll(rand, T.GazeY, smiles ? -0.42 : -0.38, smiles ? -0.26 : -0.22) * f.ry;
  // `bend` is a share of the most bow an eye can take: a gentle curve along a long eye reads as a
  // bean, while a strong one on a short eye reads as a bracket.
  const eye = (k: number, rot: number, bend = 0, r = ratio, nn = n): Eye => {
    const ew = w * k;
    return { x: 0, y: 0, w: ew, h: ew * r, rot, bend: bend * Math.min(ew * 0.8, ew * (r - 1) * 0.45), n: nn };
  };

  let pair: [Eye, Eye];
  switch (mood) {
    case Mood.Glance: {
      // Both lean the way they look, and often bow that way too.
      const rot = side * (12 + amt * 14);
      const long = Math.max(ratio, 2.3);
      const bend = bowed < 0.6 ? side * (0.5 + bowed * 0.8) : 0;
      pair = [eye(1, rot, bend, long), eye(eyeScale, rot + jitter(rand, T.EyeLean2, 4), bend, long)];
      if (side < 0) pair.reverse();
      gx = side * (0.16 + amt * 0.12) * f.rx;
      gy = roll(rand, T.GazeY, -0.42, -0.24) * f.ry;
      break;
    }
    case Mood.Curious: {
      // One eye open, the other squinted: same shape and height line, so they still read as a pair,
      // with the squint a little narrower and much shorter. A raised dot beside a tall pill read as
      // punctuation, not eyes.
      const r = Math.max(2.1, Math.min(ratio, 2.5));
      const big = eye(1.05 + amt * 0.08, lean, 0, r);
      // Same width, a quarter shorter, and never under 1.6:1 so it stays a pill: a short squint
      // collapsed into a dot and read as punctuation.
      const small = eye(1, lean, 0, Math.max(1.6, r * 0.75));
      // Rest the squint on the open eye's baseline, like a lowered lid, so both share the eye-line.
      small.y = big.h - small.h;
      pair = side < 0 ? [big, small] : [small, big];
      break;
    }
    case Mood.Soft: {
      // Tops lean in: gentle, pleading.
      const rot = 9 + amt * 12;
      pair = [eye(1, rot), eye(eyeScale, -rot - jitter(rand, T.EyeLean2, 3))];
      break;
    }
    case Mood.Bold: {
      // Tops lean out: determined, up to something.
      const rot = 8 + amt * 9;
      pair = [eye(1, -rot), eye(eyeScale, rot + jitter(rand, T.EyeLean2, 3))];
      gy = roll(rand, T.GazeY, -0.34, -0.2) * f.ry;
      break;
    }
    case Mood.Wide: {
      // Round, open eyes, a little uneven.
      const r = roll(rand, T.EyeRatio, 1.15, 1.5);
      pair = [eye(1.2, lean, 0, r, 2.4), eye(1.2 * eyeScale, lean2, 0, r * stretch, 2.4)];
      gy = roll(rand, T.GazeY, -0.38, -0.22) * f.ry;
      break;
    }
    default:
      pair = [eye(1, lean), eye(eyeScale, lean2, 0, ratio * stretch)];
  }

  // On short faces (capsule, wide card, triangle) full-height eyes fill the face, and fitting them
  // drags them back to its middle. Shorten them instead, so they can sit up on the eye-line.
  for (const e of pair) {
    const cap = f.ry * 0.36;
    if (e.h > cap) {
      e.bend *= cap / e.h;
      e.h = Math.max(cap, e.w * 1.3);
    }
  }

  const [l, r] = pair;
  const dist = extent(l)[0] + extent(r)[0] + clearance;
  l.x = gx - dist / 2;
  r.x = gx + dist / 2;
  l.y += gy;
  r.y += gy;

  // Fit both eyes inside the face: scale everything about the face's centre until each eye's
  // padded bounding box sits within 88% of the face ellipse.
  let worst = 0;
  for (const e of pair) {
    const [ex, ey] = extent(e);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) worst = Math.max(worst, Math.hypot((e.x + sx * ex) / f.rx, (e.y + sy * ey) / f.ry));
  }
  const fit = worst > 0.88 ? 0.88 / worst : 1;
  for (const e of pair) {
    e.x *= fit; e.y *= fit; e.w *= fit; e.h *= fit; e.bend *= fit;
  }

  let out = drawEye(l, f.cx, f.cy) + drawEye(r, f.cx, f.cy);

  if (smiles) {
    // Only where it fits: below the lower eye, inside the face's lower edge.
    const top = f.cy + Math.max(l.y + extent(l)[1], r.y + extent(r)[1]) + scale * 0.08;
    const mx = f.cx + (l.x + r.x) / 2;
    const half = ((r.x - l.x) / 2) * roll(rand, T.SmileW, 0.45, 0.7);
    const depth = half * 0.55;
    const floor = f.cy + f.ry * 0.78;
    if (top + depth <= floor && Math.abs(mx - f.cx) + half <= f.rx * 0.7) {
      out += `<path d="M${r2(mx - half)} ${r2(top)}Q${r2(mx)} ${r2(top + depth * 2)} ${r2(mx + half)} ${r2(top)}" fill="none" stroke-width="${r2(Math.max(2.4, Math.min(l.w, r.w) * 0.9))}" stroke-linecap="round"/>`;
    }
  }
  return out;
}

// ─── Render ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The frame is cropped to the middle 90 units: figures reach at most ~45 from the centre, and a
 * 100-unit frame left a margin that made them read small beside photos. The spec holds every figure
 * inside the crop.
 */
const VIEW_BOX = "5 5 90 90";

/** The avatar as SVG markup. Same identity and family, same bytes. */
export function avatarArt(identity: string, family: AvatarThemeFamily): string {
  const rand = seeded(identity);
  const swatches = AVATAR_SWATCHES[family];
  const [from, to, eye] = swatches[Math.floor(rand(T.Swatch) * swatches.length)]!;
  const pick = rand(T.Shape);
  const [build, , twins] = SHAPES.find(([, upTo]) => pick < upTo) ?? SHAPES[SHAPES.length - 1]!;
  const cx = 50 + jitter(rand, T.BodyX, 1.5);
  const cy = 50 + jitter(rand, T.BodyY, 1.5);
  const r = roll(rand, T.BodyR, 33, 38);
  let fig: Figure;
  if (twins && rand(T.Twin) < 0.1) {
    // A faded twin behind the body, the stack's idea applied to the other solid shapes. Both are
    // built from the same seed, so they match; shrunk so the pair still fits the frame, and pulled
    // apart mostly upwards so the twin peeks over a shoulder.
    const a = ((-90 + (rand(T.TwinSide) < 0.5 ? -1 : 1) * roll(rand, T.TwinAngle, 25, 75)) * Math.PI) / 180;
    const d = r * roll(rand, T.TwinGap, 0.13, 0.18);
    const k = 0.82;
    const front = build(rand, cx - Math.cos(a) * d, cy - Math.sin(a) * d, r * k);
    const twin = build(rand, cx + Math.cos(a) * d, cy + Math.sin(a) * d, r * k);
    fig = { ...front, back: twin.body, backOpacity: roll(rand, T.TwinFade, 0.35, 0.55) };
  } else {
    fig = build(rand, cx, cy, r);
  }

  // The gradient runs corner to corner across the frame, so every part of the figure (lobes, the
  // stacked card) shares one continuous wash, like the logo's cards. Its angle wanders a little.
  const a = (roll(rand, T.GradAngle, 30, 60) * Math.PI) / 180;
  const dx = Math.cos(a) * 40;
  const dy = Math.sin(a) * 40;
  const grad =
    `<linearGradient id="k" gradientUnits="userSpaceOnUse" x1="${r2(50 - dx)}" y1="${r2(50 - dy)}" x2="${r2(50 + dx)}" y2="${r2(50 + dy)}">` +
    `<stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;
  const back =
    (fig.far ? `<g fill="url(#k)" opacity=".28">${fig.far}</g>` : "") +
    (fig.back ? `<g fill="url(#k)" opacity="${r2(fig.backOpacity ?? 0.5)}">${fig.back}</g>` : "");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEW_BOX}"><defs>${grad}</defs>${back}` +
    `<g fill="url(#k)">${fig.body}</g>` +
    `<g fill="${eye}" stroke="${eye}" stroke-width="0">${face(rand, fig.face, fig.scale)}</g></svg>`
  );
}

/** A data: URI for `<img src>`. Percent-encodes only what breaks inside an attribute (smaller than base64). */
export function avatarArtUri(identity: string, family: AvatarThemeFamily): string {
  return "data:image/svg+xml," + avatarArt(identity, family).replace(/"/g, "'").replace(/[%#<>{}|\\^[\]`]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}
