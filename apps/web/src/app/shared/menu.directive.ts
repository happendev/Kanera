import { DestroyRef, Directive, ElementRef, HostListener, inject, input, type AfterViewInit } from "@angular/core";
import { hasCoarsePointer } from "../core/browser/input-modality";

const ITEM_SELECTOR = '.k-menu-item:not([disabled]):not([aria-disabled="true"])';
const FOCUSABLE_SELECTOR =
  'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';
const PANEL_CLASS = "k-anchored-panel";
// A submenu is placed (and made visible) a frame or two after its trigger flips it on, and focusing a
// `visibility: hidden` element is a no-op, so moving focus into it retries for a few frames.
const SUBMENU_FOCUS_FRAMES = 6;

/**
 * Keyboard behaviour for every menu-shaped panel: arrow keys move between `.k-menu-item`s, Home/End
 * jump, typing a letter jumps to the next item starting with it, and focus lands on the first item
 * when the menu opens so the arrows work immediately. Apply alongside the `.k-menu` class; the
 * visual vocabulary lives in styles.scss so panels rendered from any component share one look.
 *
 * Submenus: a row with `aria-haspopup` (and `aria-expanded` bound to its open state) is a submenu
 * trigger. ArrowRight, Enter or Space opens it and moves focus inside; ArrowLeft or Escape closes it
 * and puts focus back on the trigger. A submenu is any `.k-anchored-panel` rendered inside the menu
 * beside its trigger (they share a wrapper element). Its own `.k-menu-item`s get the same arrow and
 * typeahead keys, scoped so they never mix with the parent's rows; a picker without menu rows (a
 * search field, a form) keeps its own keys and Tab order.
 *
 * Escape and outside-click dismissal stay with kAnchoredPanel / the owning component: this directive
 * only owns what happens *inside* the menu, plus where focus goes once a submenu has closed.
 */
@Directive({
  selector: "[kMenu]",
  standalone: true,
  host: { class: "k-menu" },
})
export class MenuDirective implements AfterViewInit {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Set false for menus that open from a text field and must not steal its caret. */
  readonly kMenuAutofocus = input(true);
  private typeahead = "";
  private typeaheadTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // PanelStackService handles Escape on the document in the capture phase and stops it there, so
    // the menu never sees that keypress bubble. This listener runs beside it (same node, same phase)
    // only to remember which submenu trigger should get focus back once the submenu is gone.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !this.el.nativeElement.contains(active)) return;
      const trigger = this.triggerOf(this.scopeOf(active));
      if (trigger) this.restoreFocusAfterClose(trigger);
    };
    document.addEventListener("keydown", onEscape, true);
    inject(DestroyRef).onDestroy(() => document.removeEventListener("keydown", onEscape, true));
  }

  ngAfterViewInit(): void {
    if (!this.kMenuAutofocus()) return;
    // Next frame: anchored panels position themselves after first paint, and focusing an element that
    // is still `visibility: hidden` is a no-op.
    requestAnimationFrame(() => {
      const host = this.el.nativeElement;
      if (host.contains(document.activeElement)) return;
      // Touch: focus the menu itself, not its first row. A focused row wears the hover wash, so on a
      // phone the first action looked pre-selected before anything was touched. Focus still moves
      // into the menu (screen readers announce it, and an attached keyboard's arrows start from
      // here: onKeydown treats "no row focused" as before the first row).
      if (hasCoarsePointer()) {
        if (!host.hasAttribute("tabindex")) host.setAttribute("tabindex", "-1");
        host.focus({ preventScroll: true });
        return;
      }
      this.items(host)[0]?.focus({ preventScroll: true });
    });
  }

  /** The menu itself, or the innermost submenu panel inside it that contains `node`. */
  private scopeOf(node: Element): HTMLElement {
    const host = this.el.nativeElement;
    for (let el: Element | null = node; el && el !== host; el = el.parentElement) {
      if (el.classList.contains(PANEL_CLASS) && host.contains(el)) return el as HTMLElement;
    }
    return host;
  }

  /** Rows belonging to `scope` itself, not to a submenu open inside it. */
  private items(scope: HTMLElement): HTMLElement[] {
    return [...scope.querySelectorAll<HTMLElement>(ITEM_SELECTOR)].filter((item) => this.scopeOf(item) === scope);
  }

  /** The row that opened a submenu panel: it sits beside the panel in a shared wrapper. */
  private triggerOf(scope: HTMLElement): HTMLElement | null {
    if (scope === this.el.nativeElement) return null;
    return scope.parentElement?.querySelector<HTMLElement>(":scope > [aria-haspopup]") ?? null;
  }

  private submenuOf(trigger: HTMLElement): HTMLElement | null {
    return trigger.parentElement?.querySelector<HTMLElement>(`:scope > .${PANEL_CLASS}`) ?? null;
  }

  private focusIntoSubmenu(trigger: HTMLElement, framesLeft = SUBMENU_FOCUS_FRAMES): void {
    requestAnimationFrame(() => {
      const panel = this.submenuOf(trigger);
      // A submenu that focuses its own field on open (a search box) keeps that focus.
      if (panel?.contains(document.activeElement)) return;
      const target = panel && (this.items(panel)[0] ?? panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR));
      target?.focus({ preventScroll: true });
      if (document.activeElement !== target && framesLeft > 1 && trigger.isConnected) {
        this.focusIntoSubmenu(trigger, framesLeft - 1);
      }
    });
  }

  private restoreFocusAfterClose(trigger: HTMLElement): void {
    requestAnimationFrame(() => {
      if (!trigger.isConnected || this.submenuOf(trigger)) return;
      // Only when focus went down with the submenu; never pull it back from wherever the user moved it.
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) trigger.focus({ preventScroll: true });
    });
  }

  @HostListener("keydown", ["$event"])
  onKeydown(event: KeyboardEvent): void {
    // A submenu that owns the key (a calendar grid, a time stepper) has already handled it.
    if (event.defaultPrevented) return;
    const target = event.target instanceof HTMLElement ? event.target : this.el.nativeElement;
    // Arrows and letters inside a text field move the caret and type; they are not menu navigation.
    if (target.matches("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;

    const scope = this.scopeOf(target);
    const items = this.items(scope);
    const current = items.findIndex((item) => item === target || item.contains(target));
    const row = current >= 0 ? items[current] : null;

    if (row?.hasAttribute("aria-haspopup")) {
      const expanded = row.getAttribute("aria-expanded") === "true";
      if (event.key === "ArrowRight") {
        event.preventDefault();
        if (!expanded) row.click();
        this.focusIntoSubmenu(row);
        return;
      }
      // Enter and Space keep their native click (which toggles the submenu); opening one by keyboard
      // also moves focus inside, the way ArrowRight does.
      if ((event.key === "Enter" || event.key === " ") && !expanded) {
        this.focusIntoSubmenu(row);
        return;
      }
    }

    if (event.key === "ArrowLeft") {
      const trigger = this.triggerOf(scope);
      if (!trigger) return;
      event.preventDefault();
      // The trigger toggles, so clicking it closes this submenu without closing the whole menu.
      if (trigger.getAttribute("aria-expanded") === "true") trigger.click();
      trigger.focus({ preventScroll: true });
      return;
    }

    if (!items.length) return;
    const focus = (index: number) => {
      event.preventDefault();
      items[(index + items.length) % items.length]?.focus({ preventScroll: true });
    };
    switch (event.key) {
      case "ArrowDown": return focus(current + 1);
      // From the menu container (nothing focused yet) Up wraps to the last row, not the one above it.
      case "ArrowUp": return focus(current < 0 ? items.length - 1 : current - 1);
      case "Home": return focus(0);
      case "End": return focus(items.length - 1);
    }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && event.key !== " ") {
      this.typeahead += event.key.toLowerCase();
      if (this.typeaheadTimer) clearTimeout(this.typeaheadTimer);
      this.typeaheadTimer = setTimeout(() => (this.typeahead = ""), 600);
      const start = current + 1;
      for (let i = 0; i < items.length; i++) {
        const item = items[(start + i) % items.length];
        if (item.textContent?.trim().toLowerCase().startsWith(this.typeahead)) {
          focus(start + i);
          return;
        }
      }
    }
  }
}
