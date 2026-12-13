import type { OnDestroy } from "@angular/core";
import { ElementRef, Injectable, inject, signal, type WritableSignal } from "@angular/core";
import {
  clampWidth,
  columnWidthsEqual,
  cssEscape,
  distributeColumnSlack,
  gridTemplateFrom,
  lendSpareWidthToFirst,
  measuredColumnContentWidth,
  measuredColumnContentWidths,
} from "./table-columns.util";
import {
  ACTIONS_COLUMN_WIDTH,
  AUTO_FIT_SLACK,
  COMPACT_TITLE_WIDTH,
  TABLE_PAN_STOP_SELECTOR,
  TABLE_RUN_INSET,
  TITLE_COLUMN_ID,
  TITLE_MAX_SHEET_SHARE,
  TITLE_OPEN_RESERVE,
  TITLE_SHEET_RESERVE,
} from "./table-text.util";
import type { ColumnWidths } from "./view-preference";

const DEFAULT_COLUMN_WIDTHS: Record<string, number> = {
  // The title cell also carries the card key as an inline prefix, so it needs more room than the
  // title text alone would suggest before it starts ellipsing. 480 leaves a ~13-character key and
  // still around 45 characters of title (most titles, whole) at the default type size, while a
  // 1440px desktop keeps the default Labels column in view beside it; at 560 the title kept a
  // few more characters but Labels was cut at the viewport edge. `titleWidthCap` shrinks it on
  // narrower sheets.
  title: 480,
  // Wide enough for the icon plus a two-word list name ("Awaiting Feedback", "Planning /
  // Review"): status is a scanning column and an ellipsed status is worth little.
  status: 176,
  // Fits two faces plus two first names ("Omar, Priya"), or one face and a full name.
  assignees: 150,
  // Dates render as a short day-month ("17 Nov"); these fit that plus the icon with room to spare.
  start: 120,
  due: 120,
  // Sized by its header rather than its values ("45h"): the header label, icon and drag grip
  // must fit without ellipsing, since a truncated header leaves the column unnamed.
  inProgress: 160,
  priority: 112,
  // Two typical chips side by side ("Reporting", "Feature / Enhancement") without clipping either.
  labels: 250,
  checklist: 110,
  created: 120,
  updated: 120,
};

/**
 * Owns DOM geometry for a single `BoardTableViewComponent`: scrollport observation, content-width
 * measurement, column slack distribution, pointer resize, double-click auto-fit, and background pan.
 */
@Injectable()
export class TableLayoutService implements OnDestroy {
  private readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * The scrollport's inner width, tracked so the columns can spend whatever the sheet is not using.
   * Zero until the observer has reported once, which the distribution below reads as "unknown" and
   * falls back to the natural widths — the sheet must never render narrower than its content just
   * because a measurement has not arrived yet.
   */
  readonly scrollportWidth = signal(0);
  /** Intrinsic widths of the currently mounted header and values, refreshed after their DOM renders. */
  readonly measuredContentWidths = signal<Record<string, number>>({});

  private scrollportEl: HTMLElement | null = null;
  private visibleColumnsGetter: () => string[] = () => [];
  private scrollportObserver: ResizeObserver | null = null;
  private contentObserver: MutationObserver | null = null;
  private contentMeasurementFrame: number | null = null;

  private resizingColumn: {
    id: string;
    startX: number;
    startWidth: number;
    removeListeners: () => void;
  } | null = null;

  private backgroundPan: { el: HTMLElement; startX: number; startScrollLeft: number } | null = null;
  private readonly onPanMove = (event: MouseEvent) => {
    const pan = this.backgroundPan;
    if (!pan) return;
    // Text would otherwise be range-selected across the rows the pointer sweeps over.
    event.preventDefault();
    pan.el.scrollLeft = pan.startScrollLeft - (event.clientX - pan.startX);
  };
  private readonly onPanEnd = () => this.endBackgroundPan();

  /**
   * Columns absorb the leftover width instead of leaving it to the trailing filler track, so a sheet
   * with a handful of narrow columns fills the pane rather than stranding half of it empty.
   *
   * Only the space the row actually has is shared out: the scrollport less the run inset the bands pay
   * as padding and the fixed actions column, both of which sit in the same grid. When the columns
   * already exceed that, there is no slack and the sheet keeps its natural width and scrolls.
   */
  computeColumnTrackWidths(visibleColumns: string[], columnWidths: ColumnWidths) {
    const ids = [TITLE_COLUMN_ID, ...visibleColumns];
    const available = this.scrollportWidth() - TABLE_RUN_INSET * 2 - ACTIONS_COLUMN_WIDTH;
    const measured = this.measuredContentWidths();
    // A width the viewer dragged (or auto-fitted) is theirs; growing or trimming it would undo the gesture.
    const isPinned = (id: string) => columnWidths[id] !== undefined;
    // A missing first-render measurement means "stay at the natural width", never "grow blindly".
    const targetFor = (id: string) => Math.max(
      this.widthForColumn(id, columnWidths),
      measured[id] === undefined
        ? 0
        : Math.ceil(measured[id]) + AUTO_FIT_SLACK + (id === TITLE_COLUMN_ID ? TITLE_OPEN_RESERVE : 0),
    );
    const slackWidths = distributeColumnSlack({
      ids,
      available,
      baseFor: (id) => this.widthForColumn(id, columnWidths),
      isPinned,
      targetFor,
    });
    // Title is the flexible column: once the sheet has no free width left, a still-truncated title
    // takes the room the visible secondary columns are not using, down to their own content. Capped at
    // the Title column's resize maximum so it never outgrows what a drag could make it.
    const widths = lendSpareWidthToFirst({
      ids,
      widths: slackWidths,
      available,
      targetFor: (id) => this.clampColumn(id, targetFor(id)),
      floorFor: (id) => measured[id] === undefined
        ? Number.POSITIVE_INFINITY
        : this.clampColumn(id, Math.ceil(measured[id]) + AUTO_FIT_SLACK),
      isPinned,
    });
    return {
      ids,
      widthFor: (id: string) => widths[id] ?? this.widthForColumn(id, columnWidths),
      gridTemplate: gridTemplateFrom(ids, (id) => widths[id] ?? this.widthForColumn(id, columnWidths), [ACTIONS_COLUMN_WIDTH]),
      compactTitle: (widths[TITLE_COLUMN_ID] ?? this.widthForColumn(TITLE_COLUMN_ID, columnWidths)) < COMPACT_TITLE_WIDTH,
    };
  }

  /**
   * Watches the scrollport so the columns can re-spend the slack whenever the pane changes width —
   * a window resize, the sidebar collapsing, the Up next dock opening beside a board.
   *
   * `clientWidth` deliberately, not the observer's `contentRect`: the border box reported there still
   * counts a vertical scrollbar that the columns cannot lay out under, which on an overlay-scrollbar
   * platform is nothing and on a classic one is ~15px of phantom slack that would make the sheet
   * scroll horizontally by exactly that much.
   */
  observeScrollport(el: HTMLElement, visibleColumns: () => string[]): void {
    this.scrollportEl = el;
    this.visibleColumnsGetter = visibleColumns;
    this.scrollportWidth.set(el.clientWidth);
    if (typeof ResizeObserver !== "undefined") {
      this.scrollportObserver?.disconnect();
      this.scrollportObserver = new ResizeObserver(() => {
        this.scrollportWidth.set(el.clientWidth);
        this.scheduleContentMeasurement();
      });
      this.scrollportObserver.observe(el);
    }
    if (typeof MutationObserver !== "undefined") {
      this.contentObserver?.disconnect();
      this.contentObserver = new MutationObserver(() => this.scheduleContentMeasurement());
      // Async rows, filters and realtime updates can arrive after the initial scheduled measure. Watch
      // structural/text changes only: observing the grid's style attributes would make the measured
      // width write observe its own layout update and create a feedback loop.
      this.contentObserver.observe(el, { subtree: true, childList: true, characterData: true });
    }
    this.scheduleContentMeasurement();
  }

  /**
   * Grab-and-drag the empty space to pan the grid sideways, the same gesture `k-board-canvas` gives
   * the kanban background. Only the space outside the grid qualifies: inside a row the drag belongs
   * to text selection and cell editing, and the header strip owns column resizing.
   */
  startBackgroundPan(el: HTMLElement, event: MouseEvent): void {
    if (event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest(TABLE_PAN_STOP_SELECTOR)) return;
    if (el.scrollWidth <= el.clientWidth) return;
    this.endBackgroundPan();
    this.backgroundPan = { el, startX: event.clientX, startScrollLeft: el.scrollLeft };
    el.classList.add("is-panning");
    window.addEventListener("mousemove", this.onPanMove);
    window.addEventListener("mouseup", this.onPanEnd, { once: true });
  }

  startColumnResize(
    id: string,
    event: PointerEvent,
    columnWidths: WritableSignal<ColumnWidths>,
    onPersist: (widths: ColumnWidths) => void,
  ): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.endColumnResize();
    const onMove = (moveEvent: PointerEvent) => {
      const active = this.resizingColumn;
      if (!active) return;
      const next = {
        ...columnWidths(),
        [active.id]: this.clampColumn(active.id, active.startWidth + moveEvent.clientX - active.startX),
      };
      columnWidths.set(next);
    };
    const onUp = () => {
      onPersist(columnWidths());
      this.endColumnResize();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onUp, { once: true });
    this.resizingColumn = {
      id,
      startX: event.clientX,
      startWidth: this.widthForColumn(id, columnWidths()),
      removeListeners: () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      },
    };
    document.body.classList.add("is-table-column-resizing");
  }

  /**
   * Excel's double-click-the-divider gesture: size the column to its widest value.
   *
   * Measured from the DOM rather than from the data because the rendered width is what actually has
   * to fit — icons, avatar stacks, label chips and the title cell's checkbox gutter all count, and
   * none of them are derivable from the string a cell holds. Only mounted rows are measured, so on a
   * board past the render cap this fits what you can see, which is also what Excel does with a
   * filtered sheet. The result still goes through `clampColumn`, so auto-fit can never produce a
   * width the resize handle could not.
   */
  autoFitColumn(
    id: string,
    event: MouseEvent,
    columnWidths: WritableSignal<ColumnWidths>,
    onPersist: (widths: ColumnWidths) => void,
  ): void {
    event.preventDefault();
    event.stopPropagation();
    const cells = this.hostEl.nativeElement.querySelectorAll<HTMLElement>(`[data-col="${cssEscape(id)}"]`);
    let widest = 0;
    for (const cell of cells) widest = Math.max(widest, measuredColumnContentWidth(cell));
    if (!widest) return;
    const next = { ...columnWidths(), [id]: this.clampColumn(id, Math.ceil(widest) + AUTO_FIT_SLACK) };
    columnWidths.set(next);
    onPersist(next);
  }

  ngOnDestroy(): void {
    this.endColumnResize();
    this.endBackgroundPan();
    this.scrollportObserver?.disconnect();
    this.scrollportObserver = null;
    this.contentObserver?.disconnect();
    this.contentObserver = null;
    if (this.contentMeasurementFrame !== null) cancelAnimationFrame(this.contentMeasurementFrame);
    this.contentMeasurementFrame = null;
  }

  private scheduleContentMeasurement(): void {
    if (this.contentMeasurementFrame !== null || typeof requestAnimationFrame === "undefined") return;
    this.contentMeasurementFrame = requestAnimationFrame(() => {
      this.contentMeasurementFrame = null;
      const root = this.scrollportEl;
      if (!root) return;
      const ids = [TITLE_COLUMN_ID, ...this.visibleColumnsGetter()];
      const next = measuredColumnContentWidths(root, ids);
      if (!columnWidthsEqual(this.measuredContentWidths(), next)) this.measuredContentWidths.set(next);
    });
  }

  private widthForColumn(id: string, columnWidths: ColumnWidths): number {
    const pinned = columnWidths[id];
    if (pinned !== undefined) return this.clampColumn(id, pinned);
    const base = DEFAULT_COLUMN_WIDTHS[id] ?? 180;
    return this.clampColumn(id, id === TITLE_COLUMN_ID ? Math.min(base, this.titleWidthCap()) : base);
  }

  /**
   * Title is the frozen column, so on a narrow sheet (a tablet, or a pane beside the sidebar) its
   * default would cover most of the scrollport and leave only a sliver for the columns scrolling
   * beside it. The default gives way to whichever is larger: a share of the sheet, which governs
   * tablets, or the sheet less a fixed reserve for the other columns, which lets a desktop sheet
   * reach the full default. The two meet smoothly, so the title never jumps as a pane is resized.
   * A width the viewer set by hand is left alone, so a drag always takes. No cap before the first
   * measurement.
   */
  private titleWidthCap(): number {
    const sheet = this.scrollportWidth() - TABLE_RUN_INSET * 2 - ACTIONS_COLUMN_WIDTH;
    if (sheet <= 0) return Number.POSITIVE_INFINITY;
    return Math.round(Math.max(sheet * TITLE_MAX_SHEET_SHARE, sheet - TITLE_SHEET_RESERVE));
  }

  private clampColumn(id: string, value: number): number {
    return clampWidth(value, id === TITLE_COLUMN_ID ? { min: 180, max: 720 } : { min: 90, max: 520 });
  }

  private endColumnResize(): void {
    this.resizingColumn?.removeListeners();
    this.resizingColumn = null;
    document.body.classList.remove("is-table-column-resizing");
  }

  private endBackgroundPan(): void {
    if (!this.backgroundPan) return;
    this.backgroundPan.el.classList.remove("is-panning");
    this.backgroundPan = null;
    window.removeEventListener("mousemove", this.onPanMove);
    window.removeEventListener("mouseup", this.onPanEnd);
  }
}
