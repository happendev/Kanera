import { DOCUMENT } from "@angular/common";
import { DestroyRef, effect, inject, Injectable, untracked, type Signal } from "@angular/core";
import { Router } from "@angular/router";

/** History-state key marking the same-URL entry pushed while a shell drawer is open. */
const DRAWER_HISTORY_KEY = "kShellDrawer";

type DrawerHistorySource = {
  /** True while any of the drawers is open and not already closing. */
  open: Signal<boolean>;
  close: () => void;
};

/**
 * Lets the browser/OS back gesture close the shell's modal drawers (notifications, Up next, scratchpad) instead
 * of navigating the page behind them.
 *
 * An open drawer owns one same-URL history entry carrying a marker. Popping it closes the drawer;
 * closing the drawer any other way steps back over it. Angular's router sees an unchanged URL either
 * way and leaves the page mounted. The drawers share the entry, so switching between them adds none.
 */
@Injectable({ providedIn: "root" })
export class DrawerHistoryService {
  private readonly router = inject(Router);
  private readonly view = inject(DOCUMENT).defaultView;
  /** Our own history.back() is asynchronous; true until its popstate arrives. */
  private ownBackPending = false;

  /** Call from an injection context; disconnects when that context is destroyed. */
  connect(source: DrawerHistorySource): void {
    const view = this.view;
    if (!view) return;
    const onPopState = () => {
      if (this.ownBackPending) {
        this.ownBackPending = false;
        // A drawer reopened while we were stepping back still needs its entry.
        this.sync(untracked(source.open));
      } else if (untracked(source.open) && !this.ownsCurrentEntry()) {
        source.close();
      }
    };
    view.addEventListener("popstate", onPopState);
    inject(DestroyRef).onDestroy(() => view.removeEventListener("popstate", onPopState));

    effect(() => {
      const open = source.open();
      // Stepping back during a navigation would cancel it, or undo the page it just pushed. This
      // re-runs once the navigation settles, by when the marker is normally gone (navigationExtras).
      if (this.router.currentNavigation()) return;
      this.sync(open);
    });
  }

  /**
   * Extras for a navigation that leaves an open drawer: the new page takes over the drawer's entry,
   * so back from it returns to the page the drawer was opened on in one step.
   */
  navigationExtras(): { replaceUrl?: true } {
    return this.ownsCurrentEntry() ? { replaceUrl: true } : {};
  }

  private sync(open: boolean): void {
    if (!this.view || this.ownBackPending || open === this.ownsCurrentEntry()) return;
    const history = this.view.history;
    if (open) {
      // Keep the router's own state (navigationId, internal URL) so it treats this as the same page.
      history.pushState({ ...(history.state as object | null), [DRAWER_HISTORY_KEY]: true }, "");
    } else {
      this.ownBackPending = true;
      history.back();
    }
  }

  private ownsCurrentEntry(): boolean {
    const state = this.view?.history.state as Record<string, unknown> | null | undefined;
    return state?.[DRAWER_HISTORY_KEY] === true;
  }
}
