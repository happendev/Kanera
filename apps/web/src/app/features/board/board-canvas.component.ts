import { CdkDropListGroup } from "@angular/cdk/drag-drop";
import type { ComponentRef, OnDestroy } from "@angular/core";
import { ChangeDetectionStrategy, Component, ElementRef, Injector, ViewContainerRef, afterNextRender, effect, inject, output } from "@angular/core";
import { APP_DOM_EVENTS } from "../../core/browser/browser-contracts";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { BoardLaneNavigator } from "./board-lane-navigator";
import { BoardLaneStripComponent } from "./board-lane-strip.component";
import { CardDragCoordinator } from "./card-drag-coordinator.service";
import { cardDragEdgeScrollStep } from "./card-drag-scroll";

/** Below this width the lanes use centered snap points, which is what makes centring worth doing. */
const MOBILE_KANBAN_QUERY = "(max-width: 768px)";
/** How long a strip tap waits for the board to mount a list it has not rendered yet. */
const REVEAL_TIMEOUT_MS = 2000;

/**
 * The reusable kanban surface used by the board route and consolidated work views.
 *
 * Lists remain projected content so every surface can supply its own state adapter while sharing
 * the same scrolling, CDK drop-list group, responsive sizing, and mobile snap behaviour.
 *
 * Card-drag behaviour lives here rather than on each page: the CSS half (releasing scroll snap while
 * a drag is in flight) always did, and older host pages each carried a character-identical copy of
 * the JS half. Owning both means consolidated pages, which mount one canvas per workspace
 * section inside an `@for`, get touch dragging with no page-side code at all.
 */
@Component({
  selector: "k-board",
  standalone: true,
  hostDirectives: [
    CdkDropListGroup,
    { directive: TooltipDirective, inputs: ["kTooltip: tooltip"] },
  ],
  host: {
    class: "lists",
    "(click)": "onClick($event)",
    "(mousedown)": "onMouseDown($event)",
  },
  // Canvas-scoped: the lists projected into this canvas register with it, and the phone strip the
  // canvas renders reads it. Consolidated pages mount one canvas per section, each with its own.
  providers: [BoardLaneNavigator],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: "<ng-content />",
  styles: `
    :host {
      /* Positioned (no z-index) so it paints above the earlier .board-bg layer without becoming a
         stacking context: with one, every popover opened from a card (context menu, Quick edit, the
         reminder picker) was trapped beneath the sticky page toolbar wherever it overlapped it. */
      position: relative;
      display: flex;
      flex: 1 1 auto;
      align-items: flex-start;
      min-width: 0;
      min-height: 0;
      gap: 12px;
      padding: 16px;
      overflow-x: auto;
      overflow-y: hidden;
      overscroll-behavior-x: contain;
    }

    :host(.is-dragging) {
      user-select: none;
    }

    @media (max-width: 480px) {
      :host {
        gap: 8px;
        padding: 10px;
      }

      /* A phone lane leaves a clean peek of the next one rather than a third of it: at a fixed 270px
         a 390px screen showed ~100px of the neighbour, too wide to read as a peek and too narrow to
         read, sliced through its title. 56px is the canvas's 10px inset, the 8px gap and a ~38px
         peek at rest; centred by the snap below, ~20px of each neighbour shows. Set here, for every
         column the canvas projects (lists, value columns, the board's skeletons), so Board, My
         Cards and Team Cards cannot disagree. ::ng-deep for the reason given on the snap rule. */
      :host ::ng-deep :is(k-list, k-board-group-column, .skeleton-list) {
        width: min(360px, calc(100vw - 56px));
        max-width: min(360px, calc(100vw - 56px));
      }
    }

    /* More lists past the right edge: the last visible column was cut through mid-card with nothing
       saying the board goes on. A sticky flex item after the last column, pulled back over it by its
       own width plus the 12px gap so it takes no room, fading to the page behind the lanes.
       Scroll-driven, so it exists only while the canvas overflows (an inactive timeline applies
       nothing) and only until the last 2px of the scroll range; browsers without scroll timelines
       keep the cut. An overlay rather than a mask, which would clip the popovers cards open, and
       pointer-events: none, so drag auto-scroll and drop targets under it are untouched. Phones are
       left out: the snapped peek is the cue there. Global Work's lanes restyle this same element
       (global-work.page.scss) for their own padding. */
    @supports (animation-timeline: scroll()) {
      @media (min-width: 481px) {
        :host::after {
          content: "";
          position: sticky;
          /* Sticky offsets count from the content edge: minus the 16px padding is the real edge. */
          right: -16px;
          flex: none;
          align-self: stretch;
          width: 20px;
          margin-left: -32px;
          pointer-events: none;
          background: linear-gradient(to right, transparent, var(--bg) 70%);
          opacity: 0;
          animation: canvas-more-right linear;
          animation-timeline: scroll(nearest x);
          animation-range: 0% calc(100% - 2px);
        }

        /* A board background has no single colour to fade into, so the edge darkens a little. */
        :host-context(:has(> .board-bg.has-gradient))::after {
          background: linear-gradient(to right, transparent, rgb(0 0 0 / 0.18));
        }
      }
    }

    @keyframes canvas-more-right {
      from,
      to {
        opacity: 1;
      }
    }

    @media (max-width: 768px) {
      :host {
        scroll-snap-type: x proximity;
      }

      :host(.is-card-dragging) {
        scroll-snap-type: none;
      }

      /* Columns are the snap targets: centering each keeps one list focused with a peek of its
         neighbours. ::ng-deep because lists arrive as projected content, outside this component's
         emulated encapsulation — the surrounding page cannot be relied on to declare it, and a page
         that does declare it only repeats this value. A board grouped by something other than its
         lists projects k-board-group-column instead, and snaps identically; loading skeletons too. */
      :host ::ng-deep :is(k-list, k-board-group-column, .skeleton-list) {
        scroll-snap-align: center;
      }

      @supports (-webkit-touch-callout: none) {
        :host {
          scroll-snap-type: x mandatory;
        }
      }
    }
  `,
})
export class BoardCanvasComponent implements OnDestroy {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dragCoordinator = inject(CardDragCoordinator);
  private readonly laneNav = inject(BoardLaneNavigator);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly injector = inject(Injector);
  private strip: ComponentRef<BoardLaneStripComponent> | null = null;
  private measureFrame: number | null = null;
  private revealFrame: number | null = null;
  private scrollDrag: { startX: number; startScrollLeft: number } | null = null;
  readonly backgroundClicked = output<MouseEvent>();
  /**
   * Card drag started/finished *on this canvas*. Board uses it to pause its list-growth preloading
   * and list-title measurement, both of which are too expensive to run during a drag.
   */
  readonly cardDragStateChanged = output<boolean>();
  /** Edge auto-scroll pushed this canvas rightwards; Board uses it to stage the next list column. */
  readonly edgeScrolledRight = output<void>();

  private cardDragActive = false;
  private cardDropTargetListId: string | null = null;
  private cardDragSession = 0;
  private edgeScrollFrame: number | null = null;

  constructor() {
    document.addEventListener(APP_DOM_EVENTS.CARD_DROP_TARGET, this.onCardDropTarget);
    this.laneNav.connect({ reveal: (id) => this.revealLane(id), measure: () => this.scheduleActiveLaneMeasure() });
    // A plain listener, not a host one: scrolling must not run change detection on every frame. The
    // measure it schedules writes a signal only when the lane in view changes.
    this.nativeElement.addEventListener("scroll", this.onScroll, { passive: true });
    afterNextRender(() => this.mountLaneStrip());
    effect(() => {
      const active = this.dragCoordinator.active();
      // Read inside the effect so the two always change together: `end()` clears the source id in the
      // same update that flips `active`, so an owning canvas never misses its own drag ending.
      const sourceListId = this.dragCoordinator.sourceListId();
      this.applyCardDragState(active, sourceListId);
    });
  }

  get nativeElement(): HTMLElement {
    return this.element.nativeElement;
  }

  private readonly onScroll = (): void => this.scheduleActiveLaneMeasure();

  onClick(event: MouseEvent): void {
    this.backgroundClicked.emit(event);
  }

  private readonly onWindowMouseMove = (event: MouseEvent): void => {
    this.onMouseMove(event);
  };

  private readonly onWindowMouseUp = (): void => {
    this.onMouseUp();
  };

  onMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest("k-list, k-board-group-column") || target.closest(".add-list")) return;
    this.scrollDrag = { startX: event.clientX, startScrollLeft: this.nativeElement.scrollLeft };
    this.nativeElement.classList.add("is-dragging");
    // Attach window move/up listeners only while a background pan-drag is active so normal mouse
    // movement never triggers Angular host-listener change detection across mounted canvases.
    window.addEventListener("mousemove", this.onWindowMouseMove);
    window.addEventListener("mouseup", this.onWindowMouseUp);
  }

  onMouseMove(event: MouseEvent): void {
    if (!this.scrollDrag) return;
    event.preventDefault();
    this.nativeElement.scrollLeft = this.scrollDrag.startScrollLeft - (event.clientX - this.scrollDrag.startX);
  }

  onMouseUp(): void {
    this.endScrollDrag();
  }

  /**
   * Mobile kanban uses centered snap points. When the user taps Add on a peeking adjacent column,
   * center that column before opening the composer so the textarea is fully usable.
   */
  centerListForMobile(listId: string, behavior: ScrollBehavior = "smooth"): void {
    if (!window.matchMedia?.(MOBILE_KANBAN_QUERY).matches) return;
    this.listElement(listId)?.scrollIntoView({ behavior, block: "nearest", inline: "center" });
  }

  ngOnDestroy(): void {
    document.removeEventListener(APP_DOM_EVENTS.CARD_DROP_TARGET, this.onCardDropTarget);
    this.nativeElement.removeEventListener("scroll", this.onScroll);
    this.endScrollDrag();
    this.stopEdgeScrollLoop();
    this.nativeElement.classList.remove("is-card-dragging");
    if (this.measureFrame !== null) window.cancelAnimationFrame(this.measureFrame);
    if (this.revealFrame !== null) window.cancelAnimationFrame(this.revealFrame);
    // The strip lives in this canvas's view container, which Angular tears down with the canvas; its
    // host was moved in front of the canvas, so remove it explicitly as well.
    (this.strip?.location.nativeElement as HTMLElement | undefined)?.remove();
    this.strip = null;
  }

  /**
   * The list strip sits above the lanes, outside this scroller: inside it, it would scroll away
   * sideways with them. It is created in this canvas's view container (so it shares the canvas's
   * injector and lifetime) and its host moved to just before the canvas, which every page that
   * mounts a canvas lays out as a block or column flow. Pages need no markup of their own.
   */
  private mountLaneStrip(): void {
    const host = this.nativeElement;
    if (this.strip || !host.parentNode) return;
    // This canvas's own injector: the view container's default one resolves from outside the
    // canvas and so cannot see the navigator the canvas provides.
    this.strip = this.viewContainer.createComponent(BoardLaneStripComponent, { injector: this.injector });
    host.parentNode.insertBefore(this.strip.location.nativeElement as HTMLElement, host);
    this.scheduleActiveLaneMeasure();
  }

  private scheduleActiveLaneMeasure(): void {
    if (this.measureFrame !== null || !this.laneNav.phone()) return;
    this.measureFrame = window.requestAnimationFrame(() => {
      this.measureFrame = null;
      this.measureActiveLane();
    });
  }

  /** The strip highlights the lane showing the most of itself, which is the snapped one at rest. */
  private measureActiveLane(): void {
    const el = this.nativeElement;
    const bounds = el.getBoundingClientRect();
    let activeId: string | null = null;
    let mostVisible = 0;
    for (const lane of Array.from(el.querySelectorAll<HTMLElement>(":scope > [data-list-id]"))) {
      const rect = lane.getBoundingClientRect();
      const visible = Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left);
      if (visible > mostVisible) {
        mostVisible = visible;
        activeId = lane.dataset["listId"] ?? null;
      }
    }
    this.laneNav.activeId.set(activeId);
  }

  /**
   * A strip tap. The board mounts list columns progressively as the canvas nears its right edge, so
   * a list far along may not exist yet: keep pushing the canvas to its end, which is what makes the
   * board stage the next column, until the list appears or the wait runs out.
   */
  private revealLane(listId: string): void {
    if (this.revealFrame !== null) window.cancelAnimationFrame(this.revealFrame);
    this.revealFrame = null;
    const behavior: ScrollBehavior = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "auto" : "smooth";
    const target = this.listElement(listId);
    if (target) {
      target.scrollIntoView({ behavior, block: "nearest", inline: "center" });
      return;
    }
    const el = this.nativeElement;
    const deadline = performance.now() + REVEAL_TIMEOUT_MS;
    const step = () => {
      this.revealFrame = null;
      const lane = this.listElement(listId);
      if (lane) {
        lane.scrollIntoView({ behavior, block: "nearest", inline: "center" });
        return;
      }
      if (performance.now() > deadline) return;
      const end = el.scrollWidth - el.clientWidth;
      if (el.scrollLeft < end - 1) el.scrollLeft = end;
      this.revealFrame = window.requestAnimationFrame(step);
    };
    step();
  }

  private endScrollDrag(): void {
    if (!this.scrollDrag) return;
    this.scrollDrag = null;
    window.removeEventListener("mousemove", this.onWindowMouseMove);
    window.removeEventListener("mouseup", this.onWindowMouseUp);
    this.nativeElement.classList.remove("is-dragging");
  }

  /**
   * Consolidated pages mount one canvas per workspace section, and CDK drags are announced globally.
   * Only the canvas that actually holds the dragged card may react: any other canvas would scroll its
   * own lanes sideways for a drag happening elsewhere on the page, and each extra edge-scroll loop
   * would add another `window.scrollBy()` to the same frame, multiplying vertical auto-scroll speed
   * by the number of mounted sections.
   *
   * `cardDragActive` is therefore only ever true on the owning canvas, which is what makes the
   * teardown branch below safe to run unguarded.
   */
  private applyCardDragState(active: boolean, sourceListId: string | null): void {
    if (active) {
      if (this.cardDragActive || !sourceListId || !this.listElement(sourceListId)) return;
      this.beginCardDrag();
    } else if (this.cardDragActive) {
      this.endCardDrag();
    }
  }

  private beginCardDrag(): void {
    const el = this.nativeElement;
    this.cardDragActive = true;
    // Mobile scroll snapping otherwise pulls each small edge-scroll nudge back to the current
    // column, making lists beyond the viewport unreachable during a card drag.
    el.classList.add("is-card-dragging");
    // A new drag owns its own destination. Clear any stale target and stop a previous smooth snap
    // animation before edge scrolling starts, otherwise consecutive drops can compete.
    this.cardDropTargetListId = null;
    this.cardDragSession += 1;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ left: el.scrollLeft, behavior: "auto" });
    }
    this.cardDragStateChanged.emit(true);
    this.laneNav.ownsDrag.set(true);
    this.startEdgeScrollLoop();
  }

  private endCardDrag(): void {
    this.cardDragActive = false;
    this.laneNav.ownsDrag.set(false);
    this.laneNav.edgeScroll.set(0);
    this.nativeElement.classList.remove("is-card-dragging");
    this.stopEdgeScrollLoop();
    this.scheduleDropTargetSnap();
    this.cardDragStateChanged.emit(false);
  }

  private readonly onCardDropTarget = (event: Event): void => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
    // A drop that landed in another section's canvas is none of this canvas's business.
    if (!this.listElement(event.detail)) return;
    this.cardDropTargetListId = event.detail;
    this.scheduleDropTargetSnap();
  };

  private scheduleDropTargetSnap(): void {
    if (!this.cardDropTargetListId || this.cardDragActive) return;
    const targetListId = this.cardDropTargetListId;
    const dragSession = this.cardDragSession;
    this.cardDropTargetListId = null;
    // CDK's touch path can emit dragEnded either before or after dropListDropped. Defer until
    // both have arrived, then center only if another drag has not taken ownership of the lane.
    queueMicrotask(() => {
      if (dragSession === this.cardDragSession && !this.cardDragActive) {
        this.centerListForMobile(targetListId);
      }
    });
  }

  private startEdgeScrollLoop(): void {
    if (this.edgeScrollFrame !== null) return;
    const el = this.nativeElement;

    // While a card drag is in flight, nudge this canvas horizontally and the page vertically when the
    // pointer sits near a viewport edge.
    const tick = () => {
      this.edgeScrollFrame = window.requestAnimationFrame(tick);
      const pointer = this.dragCoordinator.pointer();
      if (!pointer) return;
      // A finger lining up a pill on the phone drop bar is not asking to scroll the board.
      if (this.dragCoordinator.isOverDropBar(pointer)) {
        this.laneNav.edgeScroll.set(0);
        return;
      }

      const xStep = cardDragEdgeScrollStep(pointer.x, window.innerWidth);
      // Read before writing so the check costs no forced layout; the cue only shows while the
      // canvas can actually move that way.
      const canMove = xStep > 0 ? el.scrollLeft < el.scrollWidth - el.clientWidth - 1 : xStep < 0 && el.scrollLeft > 0;
      this.laneNav.edgeScroll.set(canMove ? (xStep > 0 ? 1 : -1) : 0);
      if (xStep !== 0) {
        el.scrollLeft += xStep;
        if (xStep > 0) this.edgeScrolledRight.emit();
      }

      const yStep = cardDragEdgeScrollStep(pointer.y, window.innerHeight);
      if (yStep !== 0) {
        window.scrollBy({ top: yStep, left: 0 });
      }
    };

    this.edgeScrollFrame = window.requestAnimationFrame(tick);
  }

  private stopEdgeScrollLoop(): void {
    if (this.edgeScrollFrame === null) return;
    window.cancelAnimationFrame(this.edgeScrollFrame);
    this.edgeScrollFrame = null;
  }

  /**
   * A lane column, whether it is a list (`k-list`) or a grouped bucket
   * (`k-board-group-column`). Both stamp `data-list-id`, so matching on the attribute keeps
   * edge-scroll arming and mobile snapping working on either grouping without this component
   * knowing which one the page chose to project.
   */
  private listElement(listId: string): HTMLElement | null {
    return this.nativeElement.querySelector<HTMLElement>(`[data-list-id="${CSS.escape(listId)}"]`);
  }
}
