import { DestroyRef, Injectable, computed, inject, signal, type Signal } from "@angular/core";
import type { BoardLaneItem } from "./board-state";

/**
 * Phones and touch tablets: the board canvas gains a list-name strip above the lanes and, during a
 * finger drag, a drop bar whose pills move the card to a list without carrying it across the board.
 * Pointer and width both, so a narrow desktop window (fine pointer) keeps today's board exactly.
 * 768 is the width below which the canvas already snaps lanes.
 */
const PHONE_BOARD_QUERY = "(max-width: 768px) and (pointer: coarse)";

/** One column of the canvas as the strip shows it. */
export interface BoardLane {
  id: string;
  name: string;
  /** Cards shown in the column; null for a list the board has not mounted yet. */
  count: number | null;
  /** False where a dropped card cannot land: a view-only list, or a due-date bucket. */
  acceptsCardDrop: boolean;
}

/** What a mounted column (`k-list` or `k-board-group-column`) tells the navigator about itself. */
interface BoardLaneSource {
  readonly element: HTMLElement;
  readonly lane: Signal<BoardLane>;
  /**
   * Lists only. The board mounts list columns progressively as the canvas nears its right edge, so
   * the strip takes the order and names of every list from a list's `allLists`, not from the columns
   * that happen to be mounted.
   */
  readonly allLanes?: Signal<BoardLane[]>;
  /** Lists only: the column's lane items, which a drop-bar move anchors against. */
  readonly items?: Signal<BoardLaneItem[]>;
}

/**
 * Canvas-scoped state shared by the board canvas, the columns projected into it and the phone strip
 * it renders. Provided by `k-board`, so each canvas on a consolidated page has its own.
 */
@Injectable()
export class BoardLaneNavigator {
  private readonly sources = signal<readonly BoardLaneSource[]>([]);
  /** The column most in view, highlighted in the strip. Maintained by the canvas. */
  readonly activeId = signal<string | null>(null);
  /** Edge auto-scroll currently moving the canvas: -1 leftwards, 1 rightwards. Drives the edge cue. */
  readonly edgeScroll = signal<-1 | 0 | 1>(0);
  /** A card drag started on this canvas (consolidated pages mount several). Set by the canvas. */
  readonly ownsDrag = signal(false);
  readonly phone = phoneBoardSignal();
  private host: { reveal(id: string): void; measure(): void } | null = null;

  readonly lanes = computed<BoardLane[]>(() => {
    const sources = this.sources();
    const mounted = new Map(sources.map((source) => [source.lane().id, source.lane()]));
    const allLanes = sources.find((source) => source.allLanes)?.allLanes?.();
    if (allLanes?.length) return allLanes.map((lane) => mounted.get(lane.id) ?? lane);
    // Value columns are all mounted; DOM order is the board's order.
    return [...sources]
      .sort((a, b) => (a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map((source) => source.lane());
  });

  connect(host: { reveal(id: string): void; measure(): void }): void {
    this.host = host;
  }

  register(source: BoardLaneSource): () => void {
    this.sources.update((sources) => [...sources, source]);
    this.host?.measure();
    return () => this.sources.update((sources) => sources.filter((candidate) => candidate !== source));
  }

  /** Scrolls the canvas to a column, mounting it first if the board has not yet. */
  reveal(id: string): void {
    this.host?.reveal(id);
  }

  /** A mounted list's lane items, or null when the list is not mounted (or is a value column). */
  itemsFor(id: string): BoardLaneItem[] | null {
    const source = this.sources().find((candidate) => candidate.items && candidate.lane().id === id);
    return source?.items?.() ?? null;
  }
}

function phoneBoardSignal(): Signal<boolean> {
  const matches = signal(false);
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return matches.asReadonly();
  const mql = window.matchMedia(PHONE_BOARD_QUERY);
  matches.set(!!mql?.matches);
  // Unit tests stub matchMedia with a bare `{ matches }`; treat a list without listeners as fixed.
  if (typeof mql?.addEventListener !== "function") return matches.asReadonly();
  const onChange = (event: MediaQueryListEvent) => matches.set(event.matches);
  mql.addEventListener("change", onChange);
  inject(DestroyRef).onDestroy(() => mql.removeEventListener("change", onChange));
  return matches.asReadonly();
}
