import { ChangeDetectionStrategy, Component } from "@angular/core";

/**
 * Animated explainer for an empty Up next queue, shown above the drawer's empty-state copy.
 *
 * One SVG plays a single loop by itself (CSS keyframes, no timers or paging), the same approach as
 * onboarding's workspace scene. It tells what the queue is in four beats:
 *   1. Cards assigned to you sit on three different boards.
 *   2. A copy of each flies into one numbered personal list, Up next. The cards stay on their
 *      boards: queueing only orders them for you, it doesn't move them.
 *   3. The third card is dragged to the top; the others shift down. The top card is what you work
 *      on next, and it shows as being worked on.
 *   4. It is completed (completing drops a card out of the queue, see
 *      `MyPrioritiesService.setCardCompleted`) and the next card moves up to the top.
 *
 * Every element is drawn at its finished position and the keyframes only describe how it gets
 * there, so the layout never moves and the drawer's height stays fixed while it plays. Reduced
 * motion drops the animation and shows that finished picture. The SVG is decorative; the captions
 * under it stay in the DOM, so screen readers get the whole story as text in one pass.
 */

interface SceneBoard {
  key: "a" | "b" | "c";
  color: string;
  /** Left edge in the view box; the three boards fill the 320-wide stage with 8-unit gutters. */
  x: number;
  /** Placeholder cards per column. */
  cards: readonly number[];
  /** Column and slot of the card assigned to you, which is the one that joins Up next. */
  mine: readonly [column: number, slot: number];
}

// Board-local geometry: a board is 96 × 72, with two 38-wide columns from y 28 and 15-unit card
// slots. Keep these in step with the fly-in offsets in the scss, which start each queue row over
// its board's assigned card.
const COLUMN_X = [8, 50];
const CARD_Y0 = 32;
const CARD_STEP = 15;

const BOARDS: readonly SceneBoard[] = [
  { key: "a", color: "var(--color-teal)", x: 8, cards: [2, 1], mine: [0, 1] },
  { key: "b", color: "var(--color-violet)", x: 112, cards: [1, 2], mine: [1, 0] },
  { key: "c", color: "var(--color-orange)", x: 216, cards: [2, 2], mine: [0, 0] },
];

interface SceneRow {
  key: "a" | "b" | "c";
  color: string;
  /** Top of the slot the row is drawn in: where it finally rests (C rests where it is completed). */
  y: number;
  /** Width of the title placeholder, so the three rows read as different cards. */
  titleWidth: number;
}

// Queue slots sit 42 apart from y 134. A lands in slot 1, B in slot 2 and C in slot 3; C is then
// dragged to slot 1, worked on and completed, and A and B move back up.
const ROWS: readonly SceneRow[] = [
  { key: "a", color: "var(--color-teal)", y: 134, titleWidth: 118 },
  { key: "b", color: "var(--color-violet)", y: 176, titleWidth: 92 },
  { key: "c", color: "var(--color-orange)", y: 134, titleWidth: 106 },
];

const RANK_Y = [134, 176, 218];

const CAPTIONS: readonly string[] = [
  $localize`:Up next animation caption, step 1 of 4:Cards assigned to you are spread across your boards.`,
  $localize`:Up next animation caption, step 2 of 4; Up next is the personal queue's name:Up next lines them up in one personal queue, from any board.`,
  $localize`:Up next animation caption, step 3 of 4:Drag to set the order. The top card is what you work on next.`,
  $localize`:Up next animation caption, step 4 of 4:Complete it and the next card moves up.`,
];

@Component({
  selector: "k-up-next-scene",
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./up-next-scene.component.html",
  styleUrl: "./up-next-scene.component.scss",
})
export class UpNextSceneComponent {
  protected readonly boards = BOARDS;
  protected readonly rows = ROWS;
  protected readonly rankY = RANK_Y;
  protected readonly captions = CAPTIONS;
  protected readonly cardSlots = [0, 1];
  protected readonly columnX = COLUMN_X;
  protected readonly cardY = (slot: number) => CARD_Y0 + slot * CARD_STEP;
  protected readonly isMine = (board: SceneBoard, column: number, slot: number) =>
    board.mine[0] === column && board.mine[1] === slot;
}
