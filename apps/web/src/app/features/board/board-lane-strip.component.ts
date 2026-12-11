import type { ElementRef } from "@angular/core";
import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked, viewChild } from "@angular/core";
import { CardDragCoordinator, type DropBarTarget } from "./card-drag-coordinator.service";
import { BoardLaneNavigator, type BoardLane } from "./board-lane-navigator";

const CANCEL_TARGET = "\u0000cancel";

/**
 * The phone board's list strip, rendered by `k-board` directly above its lanes.
 *
 * Browsing, it names every list with its card count, highlights the one in view and scrolls the
 * board to a list when tapped. While a finger drags a card it becomes the drop bar: a top bar
 * saying what is moving with Cancel, over the same lists as drop targets ("pills"). Releasing on a
 * pill moves the card to that list without carrying it across the board; the drag owner reads the
 * target through `CardDragCoordinator.dropBarTargetAt` when CDK reports the release.
 *
 * The bar is fixed to the top of the viewport, over the page header, because the finger needs a
 * target that stays put while the lanes edge-scroll beneath it.
 */
@Component({
  selector: "k-board-lane-strip",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.is-shown]": "shown()" },
  template: `
    @if (shown()) {
    <nav #strip class="strip" aria-label="Lists" i18n-aria-label>
      @for (lane of nav.lanes(); track lane.id) {
      <button type="button" class="strip-tab" [class.is-active]="lane.id === nav.activeId()" [attr.aria-current]="lane.id === nav.activeId() ? 'true' : null"
        [attr.data-lane-id]="lane.id" (click)="nav.reveal(lane.id)">
        <span class="strip-name">{{ lane.name }}</span>
        @if (lane.count !== null) {
        <span class="strip-count">{{ lane.count }}</span>
        }
      </button>
      }
    </nav>
    }
    @if (dragging()) {
    @if (nav.edgeScroll() === -1) {
    <div class="edge-cue is-left" aria-hidden="true"><i class="ti ti-arrow-left" aria-hidden="true"></i></div>
    } @else if (nav.edgeScroll() === 1) {
    <div class="edge-cue is-right" aria-hidden="true"><i class="ti ti-arrow-right" aria-hidden="true"></i></div>
    }
    <div #bar class="drop-bar">
      <div class="drop-bar-head">
        <i class="ti ti-arrows-move" aria-hidden="true"></i>
        <span class="drop-bar-title" role="status" i18n="Phone drop bar heading while a card is being dragged; the placeholder is the card's key, or its title when keys are off">Moving {{ movingLabel() // i18n(ph="card") }}</span>
        <!-- pointerdown, not click: a second finger taps this while the first still holds the card,
             and the drag must end before that finger lifts. Releasing the card over it cancels too. -->
        <button type="button" class="drop-bar-cancel" data-drop-cancel [class.is-over]="over() === cancelTarget" (pointerdown)="cancel($event)" (click)="cancel($event)" i18n>Cancel</button>
      </div>
      <p class="drop-bar-hint" i18n="Hint in the phone drop bar while a card is being dragged">Drop on a list name to move it there</p>
      <!-- Hidden from assistive tech: these are pointer drop targets only. A screen-reader user moves
           a card with the card menu's Move to list. -->
      <div #pills class="drop-pills" aria-hidden="true">
        @for (lane of nav.lanes(); track lane.id) {
        <span class="drop-pill" [class.is-over]="over() === lane.id" [class.is-unavailable]="!canDrop(lane)" [attr.data-drop-lane]="canDrop(lane) ? lane.id : null">{{ lane.name }}</span>
        }
      </div>
    </div>
    }
  `,
  styles: `
    :host {
      display: none;
      flex: none;
      min-width: 0;
    }

    :host(.is-shown) {
      display: block;
    }

    .strip {
      display: flex;
      gap: 4px;
      padding: 0 8px;
      overflow-x: auto;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
      border-bottom: 1px solid var(--border);
    }

    .strip::-webkit-scrollbar {
      display: none;
    }

    button.strip-tab {
      display: inline-flex;
      flex: none;
      align-items: center;
      gap: 6px;
      height: 44px;
      padding: 0 8px;
      color: var(--text-muted);
      font-size: var(--text-md);
      font-weight: 500;
      white-space: nowrap;
      background: transparent;
      border: 0;
      border-bottom: 2px solid transparent;
      border-radius: 0;
      box-shadow: none;
      transition: color var(--motion-fast), border-color var(--motion-fast);
    }

    button.strip-tab:hover:not(:disabled),
    button.strip-tab:active:not(:disabled) {
      color: var(--text);
      background: transparent;
    }

    button.strip-tab:focus-visible {
      outline: none;
      box-shadow: inset 0 0 0 2px var(--accent);
      border-radius: var(--radius-sm);
    }

    button.strip-tab.is-active {
      color: var(--text);
      font-weight: 600;
      border-bottom-color: var(--accent);
    }

    .strip-name {
      max-width: 160px;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .strip-count {
      color: var(--text-muted);
      font-size: var(--text-sm);
      font-weight: 500;
      font-variant-numeric: tabular-nums;
    }

    .is-active .strip-count {
      color: var(--accent);
    }

    /* --z-drawer: above the sticky page header and the board's own layers, below the CDK overlay
       container (toasts) and the drag preview, which CDK raises into the top layer. */
    .drop-bar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: var(--z-drawer, 400);
      padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      box-shadow: var(--shadow-pop);
      animation: drop-bar-in var(--dur) var(--ease-out);
    }

    .drop-bar-head {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 56px;
      padding: 0 12px;
      background: var(--accent-soft);
    }

    .drop-bar-head > i {
      flex: none;
      color: var(--accent);
      font-size: var(--text-lg);
    }

    .drop-bar-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      color: var(--text);
      font-size: var(--text-md);
      font-weight: 600;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    button.drop-bar-cancel {
      flex: none;
      height: 44px;
      padding: 0 14px;
      color: var(--text);
      font-size: var(--text-base);
      font-weight: 500;
      background: var(--surface);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius);
    }

    button.drop-bar-cancel:hover:not(:disabled),
    button.drop-bar-cancel:active:not(:disabled) {
      background: var(--surface);
      color: var(--text);
    }

    button.drop-bar-cancel.is-over {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px var(--accent-soft);
    }

    .drop-bar-hint {
      margin: 8px 12px 6px;
      color: var(--text-muted);
      font-size: var(--text-sm);
      font-weight: 500;
    }

    /* Wrapped rather than one scrolling row: the finger holding the card cannot also scroll a row of
       pills, so every list has to be on screen at once. */
    .drop-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 0 12px 10px;
    }

    .drop-pill {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      min-height: 36px;
      padding: 0 12px;
      overflow: hidden;
      color: var(--text);
      font-size: var(--text-base);
      white-space: nowrap;
      text-overflow: ellipsis;
      border: 1px dashed var(--border-strong);
      border-radius: 999px;
      transition: background-color var(--motion-fast), border-color var(--motion-fast), color var(--motion-fast);
    }

    .drop-pill.is-unavailable {
      color: var(--text-4);
      border-style: solid;
      border-color: var(--border);
    }

    .drop-pill.is-over {
      color: var(--accent-fg);
      font-weight: 600;
      background: var(--accent);
      border: 1px solid var(--accent);
    }

    /* Edge auto-scroll cue. Painted below the bar (earlier in the DOM, same layer) and click-through,
       so it never covers a pill or takes a drop. A gradient has no wash token to reach for. */
    .edge-cue {
      position: fixed;
      top: 0;
      bottom: 0;
      z-index: var(--z-drawer, 400);
      display: flex;
      align-items: center;
      width: 44px;
      color: var(--accent);
      font-size: 20px;
      pointer-events: none;
    }

    .edge-cue.is-left {
      left: 0;
      justify-content: flex-start;
      padding-left: 6px;
      background: linear-gradient(to right, color-mix(in srgb, var(--accent) 30%, transparent), transparent);
    }

    .edge-cue.is-right {
      right: 0;
      justify-content: flex-end;
      padding-right: 6px;
      background: linear-gradient(to left, color-mix(in srgb, var(--accent) 30%, transparent), transparent);
    }

    @keyframes drop-bar-in {
      from {
        opacity: 0;
        transform: translateY(-8px);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .drop-bar {
        animation: none;
      }
    }
  `,
})
export class BoardLaneStripComponent {
  protected readonly nav = inject(BoardLaneNavigator);
  private readonly drag = inject(CardDragCoordinator);
  private readonly stripEl = viewChild<ElementRef<HTMLElement>>("strip");
  private readonly barEl = viewChild<ElementRef<HTMLElement>>("bar");
  private readonly pillsEl = viewChild<ElementRef<HTMLElement>>("pills");
  protected readonly cancelTarget = CANCEL_TARGET;
  private barBottom = 0;

  readonly shown = computed(() => this.nav.phone() && this.nav.lanes().length > 1);
  /** Finger drags of a card only: a mouse on a touch laptop keeps the ordinary drag, and a separator cannot change list through a pill. */
  readonly dragging = computed(() => this.shown() && this.nav.ownsDrag() && this.drag.touch() && this.drag.card() !== null);
  readonly movingLabel = computed(() => this.drag.card()?.label ?? "");
  /** The pill (or Cancel) under the finger, lit as the place the card will go. */
  readonly over = computed(() => {
    const target = this.dragging() ? this.drag.dropBarTargetAt(this.drag.pointer()) : null;
    if (!target) return null;
    return target.kind === "cancel" ? CANCEL_TARGET : target.id;
  });

  constructor() {
    effect((onCleanup) => {
      const bar = this.barEl()?.nativeElement;
      if (!bar) return;
      // The bar is pinned to the top, so its height is the band the finger can drop into. Measured
      // here and on resize rather than per pointer move: CDK moves the preview on every frame, and a
      // layout read after each of those writes would force a style flush per move.
      this.barBottom = bar.getBoundingClientRect().bottom;
      const observer = typeof ResizeObserver === "function"
        ? new ResizeObserver(() => { this.barBottom = bar.getBoundingClientRect().bottom; })
        : null;
      observer?.observe(bar);
      this.drag.attachDropBar({ contains: (point) => point.y <= this.barBottom, targetAt: (point) => this.targetAt(point) });
      onCleanup(() => {
        observer?.disconnect();
        this.drag.attachDropBar(null);
        this.barBottom = 0;
      });
    });

    // Over the bar, the lifted card would sit on top of the very pills the finger is choosing
    // between (it hangs around the grab point). Fade it there so the lit pill shows through. The
    // class is styled with the preview in list.component.scss and board-group-column.component.scss.
    effect(() => {
      const overBar = this.dragging() && this.drag.isOverDropBar(this.drag.pointer());
      document.querySelector(".cdk-drag-preview")?.classList.toggle("is-over-drop-bar", overBar);
    });

    // Keep the highlighted list visible as the board is swiped. Only the strip's own scroller
    // moves: scrollIntoView would also nudge the page and the canvas.
    effect((onCleanup) => {
      const id = this.nav.activeId();
      const strip = this.stripEl()?.nativeElement;
      if (!id || !strip) return;
      const frame = untracked(() => requestAnimationFrame(() => {
        const tab = strip.querySelector<HTMLElement>(`[data-lane-id="${CSS.escape(id)}"]`);
        if (!tab) return;
        const left = tab.offsetLeft - strip.offsetLeft;
        const right = left + tab.offsetWidth;
        const behavior: ScrollBehavior = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "auto" : "smooth";
        if (left < strip.scrollLeft + 8) strip.scrollTo({ left: Math.max(0, left - 8), behavior });
        else if (right > strip.scrollLeft + strip.clientWidth - 8) strip.scrollTo({ left: right - strip.clientWidth + 8, behavior });
      }));
      onCleanup(() => cancelAnimationFrame(frame));
    });
  }

  protected canDrop(lane: BoardLane): boolean {
    return lane.acceptsCardDrop && lane.id !== this.drag.sourceListId();
  }

  protected cancel(event: Event): void {
    event.preventDefault();
    this.drag.requestCancel();
  }

  private targetAt(point: { x: number; y: number }): DropBarTarget | null {
    const bar = this.barEl()?.nativeElement;
    if (!bar || point.y > this.barBottom) return null;
    // The drag preview ignores pointer events, so this hits whatever is under the finger.
    const hit = document.elementFromPoint(point.x, point.y);
    if (!hit || !bar.contains(hit)) return null;
    if (hit.closest("[data-drop-cancel]")) return { kind: "cancel" };
    const pill = hit.closest<HTMLElement>("[data-drop-lane]");
    if (pill?.dataset["dropLane"]) return { kind: "lane", id: pill.dataset["dropLane"] };
    // A fingertip covers more than the 6px between two pills; inside the pill rows, take the nearest
    // pill rather than dropping nowhere.
    const pills = this.pillsEl()?.nativeElement;
    if (!pills?.contains(hit)) return null;
    let nearest: { id: string; distance: number } | null = null;
    for (const candidate of Array.from(pills.querySelectorAll<HTMLElement>("[data-drop-lane]"))) {
      const rect = candidate.getBoundingClientRect();
      const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
      const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
      const distance = Math.hypot(dx, dy);
      if (distance <= 12 && (!nearest || distance < nearest.distance)) nearest = { id: candidate.dataset["dropLane"]!, distance };
    }
    return nearest ? { kind: "lane", id: nearest.id } : null;
  }
}
