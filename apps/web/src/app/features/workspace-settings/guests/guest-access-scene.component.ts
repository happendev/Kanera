import { ChangeDetectionStrategy, Component } from "@angular/core";

/**
 * Animated explainer for the guests page while a workspace has no guests yet: how board access
 * works for someone from another organisation, against a teammate.
 *
 * One SVG plays a single loop by itself (CSS keyframes, no timers or paging), like the onboarding
 * workspace scene:
 *   1. A workspace with three locked boards. A guest from another organisation is invited to one
 *      board; a connector draws to it and that board unlocks.
 *   2. The other two boards stay locked to them.
 *   3. A teammate arrives. Being in the workspace isn't enough on its own either: their connectors
 *      reach the two boards they're members of, and only those open.
 *   4. The board neither of them was added to stays private.
 *
 * Accuracy (product rule): ordinary users, workspace members and cross-organisation guests alike,
 * need a board membership to open a board; workspace membership alone is not access. Admins get
 * pinned memberships, so "only the boards they're members of" stays true for them too. A lock here
 * means "no one in the picture is a member of this board", which is why a board opens exactly when
 * a connector reaches it and never otherwise.
 *
 * Every element is drawn at its finished position and the keyframes only describe how it gets
 * there, so the page height never changes while it plays. Reduced motion shows that finished
 * picture. The SVG is decorative; the captions under it stay in the DOM, so screen readers read the
 * story as text in one pass.
 */

interface SceneBoard {
  key: "a" | "b" | "c";
  name: string;
  color: string;
  x: number;
  /** Placeholder cards per list. */
  cards: readonly number[];
  /** The guest is a member of this board. */
  guest: boolean;
  /** The teammate is a member of this board. */
  member: boolean;
}

// Three boards of 148 × 112 in one row, 14 apart, inside the 500-wide workspace frame.
// The example board names reuse the onboarding scene's translated "Client A/B/C".
const BOARDS: readonly SceneBoard[] = [
  { key: "a", name: $localize`:Example board name in a diagram:Client A`, color: "var(--color-teal)", x: 24, cards: [2, 1, 2], guest: false, member: true },
  { key: "b", name: $localize`:Example board name in a diagram:Client B`, color: "var(--color-violet)", x: 186, cards: [1, 2, 1], guest: true, member: true },
  { key: "c", name: $localize`:Example board name in a diagram:Client C`, color: "var(--color-blue)", x: 348, cards: [3, 1, 2], guest: false, member: false },
];

/** List header colours, the same on every board (boards in a workspace share lists). */
const LIST_COLORS: readonly string[] = ["var(--color-gray)", "var(--color-blue)", "var(--color-green)"];

const CAPTIONS: readonly string[] = [
  $localize`:Guest access animation caption, step 1 of 4:Invite a guest from another organisation to one board.`,
  $localize`:Guest access animation caption, step 2 of 4:They see that board and nothing else in your workspace.`,
  $localize`:Guest access animation caption, step 3 of 4:Teammates in the workspace also see only the boards they're members of.`,
  $localize`:Guest access animation caption, step 4 of 4:Boards they aren't members of stay private.`,
];

@Component({
  selector: "k-guest-access-scene",
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./guest-access-scene.component.html",
  styleUrl: "./guest-access-scene.component.scss",
})
export class GuestAccessSceneComponent {
  protected readonly boards = BOARDS;
  protected readonly listColors = LIST_COLORS;
  protected readonly captions = CAPTIONS;
  protected readonly cardSlots = [0, 1, 2];
  /** Board-local x of a list column: 38 wide, 7 apart, 10 in from the board's edge. */
  protected readonly listX = (index: number) => 10 + index * 45;
}
