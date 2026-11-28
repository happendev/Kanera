import { DestroyRef, Directive, ElementRef, effect, inject, input } from "@angular/core";
import { ApiClient } from "../core/api/api.client";

/** How long the content must go without DOM changes or API requests before the held height is let go. */
const SETTLE_QUIET_MS = 150;
/** Never hold longer than this, so a slow request or a tab that keeps updating still gets its real height. */
const SETTLE_MAX_MS = 2000;

/**
 * Keeps a tabbed card from shrinking and growing back when its tab changes.
 *
 * Most settings tabs render a short loading state first and their real content a moment later. On
 * the way, the card collapsed and re-expanded: the page bounced, and where the short state fitted the
 * viewport the scrollbar vanished and came back, shifting everything sideways. Users and Storage list
 * an unknown number of rows, so no per-tab placeholder can predict the final height.
 *
 * So on a switch, the card keeps its previous height as a minimum until the new tab has settled: no
 * API request in flight and no DOM change for a moment (or a hard cap passes). Then it drops it once:
 * a taller tab grows straight to its height, a shorter one shrinks a single time. DOM quiet alone is
 * not enough, since a tab waiting on the network is quiet too and was let go too early.
 */
@Directive({
  selector: "[kHoldHeightOnSwitch]",
  standalone: true,
})
export class HoldHeightOnSwitchDirective {
  /** The selected tab; the hold starts whenever it changes. */
  readonly kHoldHeightOnSwitch = input.required<unknown>();

  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly api = inject(ApiClient);
  private lastHeight = 0;
  private holding = false;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private capTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // ResizeObserver reports after layout, so when the tab input changes (during change detection,
    // before the browser lays out the new tab) lastHeight still holds the outgoing tab's height.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (!this.holding) this.lastHeight = this.el.offsetHeight;
    });
    resize?.observe(this.el);
    const mutations = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      if (this.holding) this.restartQuietTimer();
    });
    mutations?.observe(this.el, { childList: true, subtree: true, characterData: true });

    let previous: unknown = undefined;
    let first = true;
    effect(() => {
      const tab = this.kHoldHeightOnSwitch();
      if (first) {
        first = false;
        previous = tab;
        return;
      }
      if (tab === previous) return;
      previous = tab;
      this.hold();
    });

    inject(DestroyRef).onDestroy(() => {
      resize?.disconnect();
      mutations?.disconnect();
      this.clearTimers();
    });
  }

  private hold(): void {
    if (!this.lastHeight) return;
    this.holding = true;
    this.el.style.minHeight = `${this.lastHeight}px`;
    this.restartQuietTimer();
    if (this.capTimer) clearTimeout(this.capTimer);
    this.capTimer = setTimeout(() => this.release(), SETTLE_MAX_MS);
  }

  private restartQuietTimer(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    // Still loading: check again later. The response's render is itself a DOM change, which restarts
    // this timer, so release waits for the content the request brought.
    this.quietTimer = setTimeout(() => (this.api.inFlight > 0 ? this.restartQuietTimer() : this.release()), SETTLE_QUIET_MS);
  }

  private release(): void {
    this.clearTimers();
    this.holding = false;
    this.el.style.minHeight = "";
    this.lastHeight = this.el.offsetHeight;
  }

  private clearTimers(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    if (this.capTimer) clearTimeout(this.capTimer);
    this.quietTimer = this.capTimer = null;
  }
}
