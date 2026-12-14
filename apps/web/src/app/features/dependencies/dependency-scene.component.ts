import { ChangeDetectionStrategy, Component } from "@angular/core";
import { translateTemplateText } from "../../core/i18n/workspace-template.messages";

/**
 * Animated explainer for the Dependencies view's empty state: what a blocking chain is, drawn as
 * the map itself will draw it.
 *
 * One SVG plays a single loop by itself (CSS keyframes, no timers or paging), in the same spirit as
 * onboarding's workspace scene. Three map tiles sit in a row, left to right as the map lays out a
 * chain:
 *   1. The link handle on the first card is dragged to the second, then from the second to the
 *      third. Each link draws a connector and the card it lands on turns blocked (lock, wash, pill)
 *      and dims, while the first card becomes the one to start with.
 *   2. The blocked cards' locks shake: they wait on the card before them.
 *   3. The first card is completed; the connector after it clears and the second card turns ready.
 *
 * It ends on done → ready → blocked, which is the whole idea in one frame, so that is the resting
 * style and what reduced motion shows. Tiles, icons, washes and status pills use the map's own
 * vocabulary (dependency-map.component.scss) so the explainer previews what the view becomes.
 * Every element is drawn in its final place and the keyframes only say how it arrives, so the page
 * height never changes. The SVG is decorative; the captions under it stay in the DOM as text.
 */

type SceneStatus = "open" | "starter" | "blocked" | "ready" | "done";

interface SceneTile {
  id: "a" | "b" | "c";
  /** A plausible card key. Keys are identifiers, not copy, so they are not translated. */
  key: string;
  title: string;
  /** Left edge in SVG units; tiles are 100 wide with 42 between them for the connectors. */
  x: number;
  /** The statuses the tile passes through, in order; the last is where it rests. */
  statuses: readonly SceneStatus[];
}

// Card titles reuse the workspace templates' list and label names, which are already translated.
const TILES: readonly SceneTile[] = [
  { id: "a", key: "WEB-4", title: translateTemplateText("Design"), x: 8, statuses: ["open", "starter", "done"] },
  { id: "b", key: "WEB-7", title: translateTemplateText("Build"), x: 150, statuses: ["open", "blocked", "ready"] },
  { id: "c", key: "WEB-9", title: translateTemplateText("Launch"), x: 292, statuses: ["open", "blocked"] },
];

// The map's own tile status words (dependency-map.component.ts statusLabel), so these reuse its
// translations: same text, no meaning, same message id.
const PILL_LABELS: Partial<Record<SceneStatus, string>> = {
  blocked: $localize`:Dependencies view tile status - an open blocker still holds the card:Blocked`,
  ready: $localize`:Dependencies view tile status - every blocker is done:Ready`,
  done: $localize`:Dependencies view tile status - the card is completed:Done`,
};

const CAPTIONS: readonly string[] = [
  $localize`:Dependencies view empty state animation caption, step 1 of 3:Link cards that depend on each other.`,
  $localize`:Dependencies view empty state animation caption, step 2 of 3:Blocked cards wait until the cards blocking them are done.`,
  $localize`:Dependencies view empty state animation caption, step 3 of 3:Finish a card and the next one is ready to start.`,
];

/** Inner right edge of a tile (100 wide, 10 padding): status pills right-align to it, as on the map. */
const PILL_RIGHT = 90;
/** The widest pill that still clears the tile's left padding. */
const PILL_MAX = 80;

/**
 * SVG text has no intrinsic box, so a pill's width is estimated from its label: about 6 units per
 * Latin character and 10 per CJK one at the pill's 10px semibold, plus 7 of padding each side.
 * Generous on purpose; a slightly roomy pill reads fine, a clipped one doesn't.
 */
function pillWidth(label: string): number {
  let width = 14;
  for (const char of label) width += (char.codePointAt(0) ?? 0) >= 0x2e80 ? 10 : 6;
  return Math.min(PILL_MAX, width);
}

interface ScenePill {
  status: SceneStatus;
  label: string;
  x: number;
  width: number;
}

@Component({
  selector: "k-dependency-scene",
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./dependency-scene.component.html",
  styleUrl: "./dependency-scene.component.scss",
})
export class DependencySceneComponent {
  protected readonly tiles = TILES;
  protected readonly captions = CAPTIONS;
  protected readonly pills = new Map<string, readonly ScenePill[]>(
    TILES.map((tile) => [
      tile.id,
      tile.statuses.flatMap((status) => {
        const label = PILL_LABELS[status];
        if (!label) return [];
        const width = pillWidth(label);
        return [{ status, label, width, x: PILL_RIGHT - width }];
      }),
    ]),
  );
  protected readonly washes = (tile: SceneTile) => tile.statuses.filter((status) => status === "blocked" || status === "ready" || status === "done");
  protected readonly isFinal = (tile: SceneTile, status: SceneStatus) => tile.statuses[tile.statuses.length - 1] === status;
}
