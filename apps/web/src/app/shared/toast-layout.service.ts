import { Injectable, computed, signal } from "@angular/core";

const DEFAULT_TOAST_HEIGHT = 52;
const TOAST_GAP_PX = 8;
/** Newest transient toasts shown in full. Older ones tuck behind them so a burst can't cover the board. */
const MAX_FULL_TOASTS = 3;
/** Tucked toasts whose top edge still shows, as a hint that there are more. */
const MAX_PEEKING_TOASTS = 2;
const PEEK_PX = 8;

type ToastEntry = {
  id: symbol;
  height: number;
  transient: boolean;
};

export interface ToastPlacement {
  /** Distance between the bottom of the toast and the bottom of the stack. */
  y: number;
  /** 0 when shown in full, otherwise how many steps behind the last full toast it sits. */
  depth: number;
  hidden: boolean;
  /** How much of a tall tucked toast would stick out below the one covering it. */
  clip: number;
}

/**
 * Places every toast in the one bottom-right stack. Persistent status (offline, update available)
 * holds the corner because it outlives everything else. Above it, the newest transient toast always
 * lands in the same spot and lifts the older ones.
 */
@Injectable({ providedIn: "root" })
export class ToastLayoutService {
  private readonly entries = signal<ToastEntry[]>([]);
  /** Fans the tucked toasts out while the user is pointing at or focused in the stack. */
  readonly expanded = signal(false);

  private readonly placements = computed(() => {
    const entries = this.entries();
    const placements = new Map<symbol, ToastPlacement>();
    let y = 0;
    let cover = { y: 0, height: 0 };
    const place = (entry: ToastEntry) => {
      placements.set(entry.id, { y, depth: 0, hidden: false, clip: 0 });
      cover = { y, height: entry.height };
      y += entry.height + TOAST_GAP_PX;
    };
    entries.filter((entry) => !entry.transient).forEach(place);
    const transients = entries.filter((entry) => entry.transient).reverse();
    const full = this.expanded() ? transients.length : MAX_FULL_TOASTS;
    transients.slice(0, full).forEach(place);
    transients.slice(full).forEach((entry, index) => {
      const depth = Math.min(index + 1, MAX_PEEKING_TOASTS);
      // Line up top edges, not bottoms, so the peek is the same whatever height each toast is.
      const top = cover.y + cover.height + depth * PEEK_PX;
      const tuckedY = top - entry.height;
      placements.set(entry.id, { y: tuckedY, depth, hidden: index >= MAX_PEEKING_TOASTS, clip: Math.max(0, cover.y - tuckedY) });
    });
    return placements;
  });

  register(id: symbol, transient: boolean): void {
    this.entries.update((entries) => entries.some((entry) => entry.id === id) ? entries : [...entries, { id, height: DEFAULT_TOAST_HEIGHT, transient }]);
  }

  unregister(id: symbol): void {
    this.entries.update((entries) => entries.some((entry) => entry.id === id) ? entries.filter((entry) => entry.id !== id) : entries);
  }

  updateHeight(id: symbol, height: number): void {
    const measuredHeight = Math.ceil(height) || DEFAULT_TOAST_HEIGHT;
    this.entries.update((entries) => {
      const entry = entries.find((item) => item.id === id);
      if (!entry || entry.height === measuredHeight) return entries;
      return entries.map((item) => item.id === id ? { ...item, height: measuredHeight } : item);
    });
  }

  placementFor(id: symbol): ToastPlacement | undefined {
    return this.placements().get(id);
  }
}
