import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component } from "@angular/core";

/**
 * Animated explainer for onboarding's workspace step: standalone boards first, then what a
 * workspace adds.
 *
 * One SVG plays a single loop by itself (CSS keyframes, no timers or paging), in the spirit of the
 * illustrated scenes on kanera-site. It opens the way most people already know boards from other
 * tools, then moves to the workspace and two of its benefits:
 *   1. Three standalone boards, each with its own setup (lists, fields, labels, automations).
 *   2. Their setups have drifted: the lists that differ between boards pulse.
 *   3. A workspace draws in around them; the three setups merge into one shared setup and every
 *      board's lists come into line with it.
 *   4. A list is added once in the workspace and lands on every board together.
 *   5. Because the boards match, the same list lights up on every board and a cross-board count
 *      appears beside the workspace heading.
 *
 * Every element is drawn at its finished position and the keyframes only describe how it gets
 * there, so the layout never moves and the page height stays fixed while it plays. Reduced motion
 * drops the animation and shows that finished picture. The SVG is decorative; the captions under it
 * all stay in the DOM, so screen readers get the whole story as text in one pass.
 */

interface SceneList {
  color: string;
  /** Column x inside a board. */
  x: number;
  /** Arrives in beat 4, when the shared setup changes. */
  added?: boolean;
  /** Shift from this column's three-list position to its four-list one, for the squeeze. */
  dx: number;
}

// Board-local geometry (a board is 160 × 150, columns span 136 with 6 gaps). Columns are drawn at
// their four-list size; until the new list arrives the first three are stretched to fill the board
// (see wms-col-squeeze), so no empty slot gives the ending away.
const COLUMN_X0 = 12;
const COLUMN_STEP = 35.5;
const THREE_COLUMN_STEP = (136 + 6) / 3;

/** The workspace's shared lists, which every board ends up with. */
const LISTS: readonly SceneList[] = [
  { color: "var(--color-gray)" },
  { color: "var(--color-blue)" },
  { color: "var(--color-green)" },
  { color: "var(--color-amber)", added: true },
].map((list, index) => ({
  ...list,
  x: COLUMN_X0 + index * COLUMN_STEP,
  dx: index * (THREE_COLUMN_STEP - COLUMN_STEP),
}));

interface SceneBoard {
  key: "a" | "b" | "c";
  name: string;
  color: string;
  x: number;
  /** Placeholder cards per column, so the boards share lists but not their work. */
  cards: readonly number[];
  /** The board's own list colours while it stands alone; where one differs, it has drifted. */
  ownColors: readonly string[];
}

// Client A's own lists already match what becomes the shared setup; B and C have drifted, so the
// merge visibly brings them into line.
const BOARDS: readonly SceneBoard[] = [
  {
    key: "b", name: $localize`:Example board name in a diagram:Client B`, color: "var(--color-violet)", x: 40, cards: [1, 2, 1, 1],
    ownColors: ["var(--color-gray)", "var(--color-orange)", "var(--color-green)"],
  },
  {
    key: "a", name: $localize`:Example board name in a diagram:Client A`, color: "var(--color-teal)", x: 220, cards: [2, 1, 2, 1],
    ownColors: ["var(--color-gray)", "var(--color-blue)", "var(--color-green)"],
  },
  {
    key: "c", name: $localize`:Example board name in a diagram:Client C`, color: "var(--color-orange)", x: 400, cards: [3, 1, 1, 1],
    ownColors: ["var(--color-rose)", "var(--color-blue)", "var(--color-teal)"],
  },
];

const CAPTIONS: readonly string[] = [
  $localize`:Onboarding animation caption, step 1 of 5:A board on its own keeps its own lists, fields and labels.`,
  $localize`:Onboarding animation caption, step 2 of 5:Set up separately, boards drift apart and are hard to compare.`,
  $localize`:Onboarding animation caption, step 3 of 5:A workspace gives all its boards one shared setup.`,
  $localize`:Onboarding animation caption, step 4 of 5:Change the setup once and every board updates together.`,
  $localize`:Onboarding animation caption, step 5 of 5:Because every board matches, you can filter and report across all of them.`,
];

// Shared-setup bar contents, in SVG units: the list swatches, then field, label and automation glyphs.
const SWATCH_X0 = 186;
const SWATCH_STEP = 36;

@Component({
  selector: "k-workspace-model-scene",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  templateUrl: "./workspace-model-scene.component.html",
  styleUrl: "./workspace-model-scene.component.scss",
})
export class WorkspaceModelSceneComponent {
  protected readonly lists = LISTS;
  protected readonly boards = BOARDS;
  protected readonly ownBarBoards = BOARDS.filter((board) => board.key !== "a");
  protected readonly captions = CAPTIONS;
  protected readonly cardSlots = [0, 1, 2];
  /** Cards in the highlighted list (the second) across every board, for the report beat. */
  protected readonly reportCount = BOARDS.reduce((sum, board) => sum + board.cards[1], 0);
  protected readonly swatchX = (index: number) => SWATCH_X0 + index * SWATCH_STEP;
  /** Where a board's own list colour differs from the shared one. */
  protected readonly drifted = (board: SceneBoard, index: number) =>
    index < board.ownColors.length && board.ownColors[index] !== LISTS[index].color;
}
