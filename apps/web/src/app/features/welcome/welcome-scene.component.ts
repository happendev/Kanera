import { A11yModule } from "@angular/cdk/a11y";
import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, type ElementRef, Injector, afterNextRender, computed, inject, input, output, signal, viewChild } from "@angular/core";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";

/**
 * The welcome scene a person sees the first time they sign in: one self-playing SVG, about 52
 * seconds, in the spirit of the workspace explainer in onboarding and the illustrated scenes on
 * kanera-site. It tells the product's story in beats:
 *   0. The Kanera mark assembles and greets the person by name.
 *   1. The mark's three cards fly into a board; a card is dragged from To do to Done.
 *   2. The camera pulls back: two more boards join a workspace with one shared setup, and a single
 *      change to that setup lands on every board at once.
 *   3. The boards step aside and cards from all three fly into one personal list.
 *   4. That list folds into its place in Team overview: everyone's work side by side, a comment,
 *      a notification, something overdue, a card finished. Then the notifications drawer opens over
 *      it and fills with what needs the person: a comment, a mention, a moved card, an assignment
 *      and a due date coming up; opening one marks it read.
 *   5. Work done: the activity grid fills in and the finished card joins today's completed work.
 *   6. AI agents connect to Kanera, pick up cards on a board, post progress and finish work, and
 *      every view (your work, Team overview, Work done) updates at the same moment.
 *   7. Everything folds back into the mark, with the way in.
 *
 * Like the workspace explainer, it is pure CSS keyframes over a fixed layout: every element is drawn
 * where it rests and the keyframes only say how it gets there, so nothing reflows. Unlike that
 * explainer it plays once, all on one shared timeline (see the stylesheet), and holds on its last
 * frame, which is also what reduced motion shows straight away. The drawing is decorative; the
 * heading and captions stay in the DOM so screen readers get the same story as text.
 */

/** Board-local geometry, shared by all three boards. A board is drawn at 150,70 and is 660 × 360. */
const COLUMN_X: readonly number[] = [166, 382, 598];
const ROW_Y: readonly number[] = [166, 220, 274, 328];
const CARD_INSET = 10;

/** Board placement in the "one view" beat: a column on the left, each board at 0.26 scale. */
const COLUMN_SCALE = 0.26;
const COLUMN_OFFSET_X = -3;
const COLUMN_OFFSET_Y: readonly number[] = [59.8, 167.8, 275.8];

/** Rows in the personal list panel. */
const PANEL_ROW_X = 268;
const PANEL_ROW_Y0 = 128;
const PANEL_ROW_STEP = 62;
const PANEL_ROW_W = 632;
const PANEL_ROW_H = 52;
const CARD_W = 176;
const CARD_H = 46;

interface SceneCard {
  col: number;
  row: number;
  /** Title and second-line bar widths, so the cards don't all look the same. */
  title: number;
  sub: number;
  /** Label pill colour. */
  label: string;
  who: string;
  /** Cover colour: the three cards the Kanera mark turns into. */
  cover?: string;
  /** Animation hook for cards that make room while another moves. */
  shift?: "todo" | "doing" | "done";
  /** Index in the cascade as the board fills. */
  i: number;
}

const card = (col: number, row: number, title: number, sub: number, label: string, who: string, extra: Partial<SceneCard> = {}, i = 0): SceneCard =>
  ({ col, row, title, sub, label, who, i, ...extra });

/** The first board. The card the scene drags from To do to Done (the mark's teal card) is drawn on its own. */
const MAIN_CARDS: readonly SceneCard[] = [
  card(0, 1, 118, 64, "var(--color-amber)", "var(--color-rose)", { shift: "todo" }, 0),
  card(0, 2, 96, 80, "var(--color-blue)", "var(--color-green)", { shift: "todo" }, 1),
  card(1, 0, 132, 70, "var(--color-violet)", "var(--color-amber)", { cover: "var(--kw-sky)", shift: "doing" }),
  card(1, 1, 104, 58, "var(--color-rose)", "var(--color-blue)", { shift: "doing" }, 2),
  card(2, 0, 112, 84, "var(--color-green)", "var(--color-violet)", { cover: "var(--kw-indigo)", shift: "done" }),
  card(2, 1, 124, 52, "var(--color-blue)", "var(--color-rose)", { shift: "done" }, 3),
];

const SIDE_CARDS = {
  b: [
    card(0, 0, 120, 70, "var(--color-blue)", "var(--color-green)"),
    card(0, 1, 98, 60, "var(--color-rose)", "var(--color-amber)"),
    card(1, 0, 128, 76, "var(--color-amber)", "var(--color-blue)"),
    card(2, 0, 104, 66, "var(--color-green)", "var(--color-rose)"),
    card(2, 1, 116, 50, "var(--color-violet)", "var(--color-green)"),
  ],
  c: [
    card(0, 0, 110, 80, "var(--color-violet)", "var(--color-amber)"),
    card(1, 0, 124, 62, "var(--color-green)", "var(--color-rose)"),
    card(1, 1, 96, 72, "var(--color-blue)", "var(--color-violet)"),
    card(1, 2, 130, 54, "var(--color-amber)", "var(--color-green)"),
    card(2, 0, 108, 68, "var(--color-rose)", "var(--color-blue)"),
  ],
} satisfies Record<string, readonly SceneCard[]>;

interface SceneBoard {
  key: "a" | "b" | "c";
  color: string;
  /** Board name placeholder width: values are bars, never invented text. */
  name: number;
  /** Cards for the second and third boards; the first board's are drawn with their animations. */
  cards: readonly SceneCard[];
}

const BOARDS: readonly SceneBoard[] = [
  { key: "a", color: "var(--color-teal)", name: 118, cards: [] },
  { key: "b", color: "var(--color-violet)", name: 96, cards: SIDE_CARDS.b },
  { key: "c", color: "var(--color-orange)", name: 132, cards: SIDE_CARDS.c },
];

/** The workspace's lists, in shared-setup order. To do changes colour in the "one change" beat. */
const LISTS: readonly { color: string; recolor?: boolean }[] = [
  { color: "var(--color-gray)", recolor: true },
  { color: "var(--color-blue)" },
  { color: "var(--color-green)" },
];

interface PanelRow {
  /** Which board (0–2) the card flies out of, and where it sits on that board. */
  board: number;
  col: number;
  row: number;
  title: number;
  sub: number;
  due: "today" | "overdue" | "later";
  who: string;
}

const PANEL_ROWS: readonly PanelRow[] = [
  { board: 0, col: 1, row: 1, title: 210, sub: 120, due: "today", who: "var(--color-rose)" },
  { board: 1, col: 0, row: 0, title: 168, sub: 96, due: "overdue", who: "var(--color-blue)" },
  { board: 2, col: 1, row: 0, title: 190, sub: 140, due: "later", who: "var(--color-green)" },
  // The main board's first To do card, after the dragged card left and it moved up.
  { board: 0, col: 0, row: 0, title: 150, sub: 110, due: "today", who: "var(--color-amber)" },
  { board: 1, col: 1, row: 0, title: 200, sub: 84, due: "later", who: "var(--color-violet)" },
];

/**
 * Each panel row starts as the card it came from, inside its shrunken board on the left, and grows
 * into its row. The offsets are the start transform for a top-left origin in stage units.
 */
const flyFrom = (row: PanelRow, index: number) => {
  const scale = COLUMN_SCALE;
  const startX = COLUMN_OFFSET_X + scale * (COLUMN_X[row.col] + CARD_INSET);
  const startY = COLUMN_OFFSET_Y[row.board] + scale * ROW_Y[row.row];
  const endY = PANEL_ROW_Y0 + index * PANEL_ROW_STEP;
  const sx = (scale * CARD_W) / PANEL_ROW_W;
  const sy = (scale * CARD_H) / PANEL_ROW_H;
  return {
    "--fx": `${(startX - sx * PANEL_ROW_X).toFixed(2)}px`,
    "--fy": `${(startY - sy * endY).toFixed(2)}px`,
    "--fsx": sx.toFixed(4),
    "--fsy": sy.toFixed(4),
  };
};

/**
 * Beat 4, Team overview: four people side by side, you first. Stats are Open, In progress, Overdue
 * and Done this week, as on the real page; each counts up from zero.
 */
const TEAM_X: readonly number[] = [62, 274, 486, 698];

interface TeamCard {
  title: number;
  board: string;
  /** Time-in-progress chip: recent, a while, too long. */
  time: "fresh" | "warm" | "late";
}

interface TeamPerson {
  color: string;
  name: number;
  stats: readonly [number, number, number, number];
  cards: readonly TeamCard[];
  next: TeamCard;
}

const TEAM: readonly TeamPerson[] = [
  {
    color: "var(--accent)", name: 64, stats: [5, 2, 0, 3],
    cards: [{ title: 132, board: "var(--color-teal)", time: "fresh" }, { title: 104, board: "var(--color-violet)", time: "warm" }],
    next: { title: 118, board: "var(--color-orange)", time: "fresh" },
  },
  {
    color: "var(--color-rose)", name: 80, stats: [7, 3, 0, 1],
    cards: [
      { title: 140, board: "var(--color-violet)", time: "warm" },
      { title: 112, board: "var(--color-teal)", time: "fresh" },
      { title: 126, board: "var(--color-orange)", time: "fresh" },
    ],
    next: { title: 98, board: "var(--color-teal)", time: "fresh" },
  },
  {
    // Finishes their card during the beat; it is the new row Work done opens with.
    color: "var(--color-green)", name: 72, stats: [4, 1, 0, 1],
    cards: [{ title: 150, board: "var(--color-teal)", time: "warm" }],
    next: { title: 122, board: "var(--color-violet)", time: "fresh" },
  },
  {
    color: "var(--color-amber)", name: 58, stats: [6, 2, 1, 2],
    cards: [{ title: 118, board: "var(--color-orange)", time: "fresh" }, { title: 136, board: "var(--color-violet)", time: "late" }],
    next: { title: 108, board: "var(--color-teal)", time: "fresh" },
  },
];

/** A count-up: the digits a stat shows on its way to its value, each one shown briefly in turn. */
const ticks = (value: number) => {
  const steps = value <= 4 ? Array.from({ length: value + 1 }, (_, i) => i) : [0, Math.round(value / 3), Math.round((2 * value) / 3), value];
  return steps.map((n, i) => ({ n, i, last: i === steps.length - 1 }));
};

/**
 * The notifications drawer, oldest first: each one arrives at the top and pushes the earlier ones
 * down, so they rest newest first. The kinds are the ones people most often act on.
 */
interface SceneNote {
  kind: "comment" | "mention" | "moved" | "assigned" | "due";
  /** The kind's badge colour. */
  color: string;
  /** Who did it; null for a reminder Kanera sends itself (a due date coming up). */
  who: string | null;
  line: number;
  title: number;
  board: string;
}

const NOTES: readonly SceneNote[] = [
  { kind: "comment", color: "var(--color-blue)", who: "var(--color-rose)", line: 120, title: 150, board: "var(--color-violet)" },
  { kind: "mention", color: "var(--color-teal)", who: "var(--color-green)", line: 96, title: 176, board: "var(--color-teal)" },
  { kind: "moved", color: "var(--color-violet)", who: "var(--color-amber)", line: 132, title: 128, board: "var(--color-orange)" },
  // The one the person opens, which marks it read.
  { kind: "assigned", color: "var(--color-green)", who: "var(--color-rose)", line: 108, title: 160, board: "var(--color-teal)" },
  { kind: "due", color: "var(--color-amber)", who: null, line: 84, title: 142, board: "var(--color-violet)" },
];

/** Beat 5, Work done: the activity grid, eight weeks of card movement and completions. */
const HEAT_COLS = 26;
const heatRow = (row: number) => Array.from({ length: HEAT_COLS }, (_, col) => {
  const wave = Math.sin(col * 1.3 + row * 2.1) + Math.sin(col * 0.45 + row);
  const level = col === HEAT_COLS - 1 ? 4 : Math.max(0, Math.min(4, Math.round(1.2 + wave * 0.9 + col / 12 - row * 0.4)));
  return { x: 300 + col * 22, level, col };
});

interface DoneRow {
  title: number;
  board: string;
  labels: readonly string[];
  /** Who finished it; null for an AI agent. */
  who: string | null;
}

/** Today's completed work. The first row arrives during the beat: the card finished in Team overview. */
const DONE_TODAY: readonly DoneRow[] = [
  { title: 220, board: "var(--color-teal)", labels: ["var(--color-blue)"], who: "var(--color-green)" },
  { title: 180, board: "var(--color-violet)", labels: ["var(--color-rose)", "var(--color-amber)"], who: null },
  { title: 248, board: "var(--color-orange)", labels: ["var(--color-green)"], who: "var(--color-rose)" },
  { title: 164, board: "var(--color-teal)", labels: [], who: "var(--color-amber)" },
];
const DONE_EARLIER: DoneRow = { title: 204, board: "var(--color-violet)", labels: ["var(--color-blue)"], who: "var(--accent)" };

/**
 * Beat 6: three real AI agents, stacked left of the hub. `mark` names the logo file in
 * public/assets/agents; `color` is the theme hue nearest each brand, for the halo, link sparks and
 * card rings.
 */
const AGENTS: readonly { y: number; color: string; mark: "claude" | "chatgpt" | "antigravity" }[] = [
  { y: 96, color: "var(--color-orange)", mark: "claude" },
  { y: 171, color: "var(--color-green)", mark: "chatgpt" },
  { y: 246, color: "var(--color-blue)", mark: "antigravity" },
];

const PANEL_LIST_COLOR = (row: PanelRow) => (row.col === 0 ? "var(--color-amber)" : LISTS[row.col].color);

/** Confetti for the card that reaches Done: end offset and spin, in stage units. */
const CONFETTI: readonly { x: number; y: number; r: number; color: string; dot?: boolean }[] = [
  { x: -64, y: -46, r: -160, color: "var(--kw-teal)" },
  { x: -30, y: -62, r: 120, color: "var(--kw-sky)", dot: true },
  { x: 8, y: -70, r: -90, color: "var(--kw-indigo)" },
  { x: 44, y: -58, r: 200, color: "var(--color-amber)" },
  { x: 74, y: -34, r: -140, color: "var(--kw-teal)", dot: true },
  { x: 84, y: 6, r: 150, color: "var(--color-rose)" },
  { x: -82, y: -6, r: 100, color: "var(--color-amber)", dot: true },
  { x: -52, y: 30, r: -120, color: "var(--kw-sky)" },
  { x: 58, y: 34, r: 90, color: "var(--kw-indigo)", dot: true },
  { x: 20, y: 42, r: -200, color: "var(--color-green)" },
];

@Component({
  selector: "k-welcome-scene",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [A11yModule, NgTemplateOutlet],
  templateUrl: "./welcome-scene.component.html",
  // On the document, not the dialog: a click on the drawing or the backdrop moves focus to <body>,
  // and Replay re-renders the scene under the focused button. Either way Escape must still close it.
  host: { "(document:keydown.escape)": "dismiss()" },
  styleUrl: "./welcome-scene.component.scss",
})
export class WelcomeSceneComponent {
  private readonly auth = inject(AuthService);
  private readonly api = inject(ApiClient);

  /** A development preview: closing it records nothing on the account. */
  readonly preview = input(false);
  /** The scene has faded out; the root stops rendering it. */
  readonly closed = output();

  protected readonly columnX = COLUMN_X;
  protected readonly rowY = ROW_Y;
  protected readonly inset = CARD_INSET;
  protected readonly boards = BOARDS;
  protected readonly sideBoards = BOARDS.slice(1);
  protected readonly lists = LISTS;
  protected readonly mainCards = MAIN_CARDS;
  protected readonly confetti = CONFETTI;
  protected readonly panelRows = PANEL_ROWS.map((row, index) => ({
    ...row,
    y: PANEL_ROW_Y0 + index * PANEL_ROW_STEP,
    fly: flyFrom(row, index),
    listColor: PANEL_LIST_COLOR(row),
    boardColor: BOARDS[row.board].color,
  }));
  protected readonly panelRow = { x: PANEL_ROW_X, w: PANEL_ROW_W, h: PANEL_ROW_H };
  protected readonly team = TEAM.map((person, index) => ({
    ...person,
    x: TEAM_X[index],
    stats: person.stats.map((value, stat) => ({ value, stat, ticks: ticks(value) })),
  }));
  protected readonly notes = NOTES.map((note, index) => ({ ...note, y: 136 + (NOTES.length - 1 - index) * 62 }));
  protected readonly heat = [heatRow(0), heatRow(1)];
  protected readonly doneToday = DONE_TODAY;
  protected readonly doneEarlier = DONE_EARLIER;
  protected readonly agents = AGENTS;

  /** First word of the display name: a greeting, not a form letter. */
  protected readonly firstName = computed(() => {
    const name = this.auth.user()?.displayName.trim() ?? "";
    return name.split(/\s+/)[0] || name;
  });
  protected readonly initial = computed(() => Array.from(this.firstName())[0]?.toUpperCase() ?? "");

  private readonly motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  /** Live, not read once: the stylesheet follows the setting as it changes, so the controls must too. */
  protected readonly reducedMotion = signal(this.motionQuery?.matches ?? false);

  /** Bumped by Replay; the template keys the scene on it so the CSS animations start over. */
  protected readonly run = signal(0);
  protected readonly runs = computed(() => [this.run()]);
  /** The last frame is up: Skip gives way to Get started. Reduced motion starts there. */
  protected readonly finished = signal(this.reducedMotion());
  /** A hidden tab pauses the scene, so someone who switches away doesn't miss the story. */
  protected readonly paused = signal(typeof document !== "undefined" && document.hidden);
  protected readonly leaving = signal(false);
  private readonly cta = viewChild<ElementRef<HTMLButtonElement>>("cta");
  private readonly skip = viewChild<ElementRef<HTMLButtonElement>>("skip");
  private readonly injector = inject(Injector);

  constructor() {
    const onVisibility = () => this.paused.set(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    // Turning reduced motion off mid-scene restarts the animations, which hide Get started until
    // the end. Without this, Skip (never rendered under reduced motion) would not come back and
    // the person would have no way out for the rest of the scene. Turning it on jumps to the end.
    const onMotion = (event: MediaQueryListEvent) => {
      this.reducedMotion.set(event.matches);
      if (event.matches) this.finished.set(true);
      else this.replay();
    };
    this.motionQuery?.addEventListener("change", onMotion);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener("visibilitychange", onVisibility);
      this.motionQuery?.removeEventListener("change", onMotion);
    });
  }

  protected onAnimationEnd(event: AnimationEvent): void {
    // Only the actions' own entrance marks the end; every other animation bubbles through here too.
    if (event.target !== event.currentTarget) return;
    // Skip leaves with the last frame; if it had focus, hand it to the way in rather than letting
    // it fall out of the dialog.
    const skipFocused = document.activeElement?.classList.contains("kw-skip") ?? false;
    this.finished.set(true);
    if (skipFocused) this.cta()?.nativeElement.focus();
  }

  protected replay(): void {
    this.finished.set(false);
    this.run.update((value) => value + 1);
    // The scene re-renders under the focused Replay button; hand focus to Skip so keyboard and
    // screen-reader users stay inside the dialog.
    afterNextRender(() => this.skip()?.nativeElement.focus(), { injector: this.injector });
  }

  protected dismiss(): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    const preview = this.preview();
    // Recorded on the account, so the scene never plays again on any device. Best effort: if the
    // write fails the person has still dismissed it here, and at worst sees it once more elsewhere.
    if (!preview) void this.api.patch("/auth/me", { welcomed: true }).catch(() => undefined);
    // Let the overlay fade before the root stops rendering it.
    setTimeout(() => {
      if (!preview) this.auth.updateUser((user) => ({ ...user, welcomePending: false }));
      this.closed.emit();
    }, this.reducedMotion() ? 0 : 320);
  }
}
