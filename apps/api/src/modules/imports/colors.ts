import type { ColorToken } from "@kanera/shared/colors";
import type { CustomFieldTypeName } from "@kanera/shared/dto";

const COLOR_MAP: Record<string, ColorToken> = {
  black: "gray",
  blue: "blue",
  green: "green",
  lime: "lime",
  orange: "orange",
  pink: "pink",
  purple: "purple",
  red: "red",
  sky: "sky",
  yellow: "yellow",
};

const FIELD_TYPE_MAP: Record<string, CustomFieldTypeName> = {
  checkbox: "checkbox",
  date: "date",
  list: "select",
  number: "number",
  text: "text",
};

export function trelloColorToToken(color: string | null | undefined): ColorToken {
  if (!color) return "gray";
  const normalized = color.replace(/_(dark|light)$/u, "");
  return Object.hasOwn(COLOR_MAP, normalized) ? COLOR_MAP[normalized]! : "gray";
}

export function trelloCustomFieldTypeToKanera(type: string | null | undefined): CustomFieldTypeName {
  return type && Object.hasOwn(FIELD_TYPE_MAP, type) ? FIELD_TYPE_MAP[type]! : "text";
}

// Approximate hue (degrees) of each saturated token, used to pick the nearest token for a source's
// free-form hex colour. Gray, olive and brown are chosen by saturation/lightness instead.
const TOKEN_HUES: Array<[ColorToken, number]> = [
  ["red", 358], ["orange", 25], ["amber", 40], ["yellow", 52], ["lime", 85], ["green", 140],
  ["emerald", 160], ["teal", 174], ["cyan", 189], ["sky", 199], ["blue", 217], ["indigo", 239],
  ["violet", 258], ["purple", 272], ["fuchsia", 292], ["pink", 330], ["rose", 344],
];

/** Nearest Kanera colour token for a hex colour such as Azure DevOps' "007acc" or ClickUp's "#d3d3d3". */
export function hexColorToToken(hex: string | null | undefined): ColorToken | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex?.trim() ?? "");
  if (!match) return null;
  const digits = match[1]!.length === 3 ? match[1]!.replace(/./g, (c) => c + c) : match[1]!;
  const [r, g, b] = [0, 2, 4].map((offset) => parseInt(digits.slice(offset, offset + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  if (saturation < 0.15 || lightness < 0.08 || lightness > 0.95) return "gray";
  let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  hue = (hue * 60 + 360) % 360;
  if (lightness < 0.35 && hue >= 15 && hue < 45) return "brown";
  if (lightness < 0.35 && hue >= 45 && hue < 90) return "olive";
  let best: ColorToken = "gray";
  let bestDistance = Infinity;
  for (const [token, tokenHue] of TOKEN_HUES) {
    const distance = Math.min(Math.abs(hue - tokenHue), 360 - Math.abs(hue - tokenHue));
    if (distance < bestDistance) {
      best = token;
      bestDistance = distance;
    }
  }
  return best;
}
