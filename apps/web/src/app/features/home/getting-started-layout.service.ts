import { Injectable, computed, effect, inject, signal } from "@angular/core";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { GettingStartedService } from "../../core/getting-started/getting-started.service";

/**
 * Past this share of steps done, the checklist starts folded into home's setup ring rather than open
 * as the full list: by then the viewer knows it, and twenty-odd rows of mostly ticked steps are what
 * push the agenda below the fold.
 */
const AUTO_COLLAPSE_SHARE = 0.4;

type LayoutPreference = "expanded" | "collapsed";

function readLayoutPreference(): LayoutPreference | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.GETTING_STARTED_LAYOUT);
    return stored === "expanded" || stored === "collapsed" ? stored : null;
  } catch {
    return null;
  }
}

/**
 * Whether home's Getting started checklist is open, shared by the two places that show it: the setup
 * ring in the greeting's corner (the toggle) and the checklist panel under the greeting.
 *
 * Root-provided because those are two components in different parts of home's template, and the
 * preference is per device rather than per visit. It holds no subscriptions of its own.
 */
@Injectable({ providedIn: "root" })
export class GettingStartedLayout {
  private readonly service = inject(GettingStartedService);

  /** The viewer's own open or close, which always wins and sticks on this device. */
  private readonly preference = signal<LayoutPreference | null>(readLayoutPreference());

  private readonly progress = computed(() => {
    const steps = this.service.state()?.steps ?? [];
    const done = steps.filter((step) => step.done).length;
    return { done, total: steps.length, percent: steps.length ? Math.round((done / steps.length) * 100) : 0 };
  });

  readonly done = computed(() => this.progress().done);
  readonly total = computed(() => this.progress().total);
  readonly percent = computed(() => this.progress().percent);
  readonly allDone = computed(() => this.total() > 0 && this.done() === this.total());

  /**
   * Folded into the ring. Without a preference the checklist folds itself past AUTO_COLLAPSE_SHARE,
   * so a new account still opens on the full list. A finished checklist never folds: "You're all
   * set" is its whole message, and the ring has nothing left to count.
   */
  readonly collapsed = computed(() => {
    if (this.allDone()) return false;
    const preference = this.preference();
    if (preference) return preference === "collapsed";
    const total = this.total();
    return total > 0 && this.done() / total > AUTO_COLLAPSE_SHARE;
  });

  /**
   * The ring is the checklist's handle on home while steps are left. Hidden (moved to the account
   * menu) and dismissed checklists have no place on home, so neither shows a ring.
   */
  readonly showRing = computed(() => {
    const state = this.service.state();
    return !!state && !state.dismissed && !state.hidden && this.total() > 0 && !this.allDone();
  });

  constructor() {
    // "Getting started" in the account menu puts a hidden checklist back on home and goes there;
    // arriving to find it still folded into the ring would read as the menu doing nothing.
    let wasHidden = this.service.state()?.hidden ?? false;
    effect(() => {
      const hidden = this.service.state()?.hidden ?? false;
      if (wasHidden && !hidden) this.preference.set("expanded");
      wasHidden = hidden;
    });
  }

  toggle(): void {
    this.setPreference(this.collapsed() ? "expanded" : "collapsed");
  }

  private setPreference(next: LayoutPreference): void {
    this.preference.set(next);
    try {
      localStorage.setItem(STORAGE_KEYS.GETTING_STARTED_LAYOUT, next);
    } catch {
      // Private mode or blocked storage: the choice holds for this visit only.
    }
  }
}
