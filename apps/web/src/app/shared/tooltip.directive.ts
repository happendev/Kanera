import type { ConnectedPosition, OverlayRef } from "@angular/cdk/overlay";
import { Overlay } from "@angular/cdk/overlay";
import { ComponentPortal } from "@angular/cdk/portal";
import type { ComponentRef, OnDestroy } from "@angular/core";
import { ChangeDetectionStrategy, Component, Directive, ElementRef, effect, inject, input } from "@angular/core";
import { TOUCH_ONLY_QUERY } from "../core/browser/input-modality";

export type TooltipPosition = "top" | "right" | "bottom" | "left";

const SHOW_DELAY_MS = 300;
/**
 * After one tooltip has just been dismissed, the next shows without the delay. Sweeping the pointer
 * across a toolbar then reads each hint instantly, the way native menus behave, instead of restarting
 * a 300ms wait on every button.
 */
const WARM_WINDOW_MS = 450;
let lastHiddenAt = 0;

/**
 * A tap is not a hover. Mobile browsers synthesise `mouseenter` and move focus on every tap, so
 * without this a tooltip appears *after* the tap's own click has hidden it and then sits over the
 * control until something else is touched — on a view switch it covered the page title. Tooltips
 * are a hover/keyboard affordance; touch users get the visible label or the result of the tap.
 * Recorded at document level because the synthesised events arrive on the tapped element only after
 * its pointerdown, and a tap that moves focus into a different tooltip host must be covered too.
 */
const TOUCH_FOCUS_WINDOW_MS = 1_000;
let lastTouchAt = 0;
/**
 * Focus is a keyboard cue only. A click that opens a dialog or drawer lets it move focus to its first
 * control, and showing that control's tooltip read as a stray popup ("Back to card" over the
 * checklist item drawer). A mouse user already gets tooltips by hovering, so focus that follows a
 * mouse press closely shows nothing. Any key press ends the window, so Tab straight after a click
 * still announces where focus went.
 */
let lastMousePressAt = 0;
if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType === "mouse") lastMousePressAt = Date.now();
      else lastTouchAt = Date.now();
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    "keydown",
    () => {
      lastMousePressAt = 0;
    },
    { capture: true, passive: true },
  );
}

function recentlyTouched(): boolean {
  return Date.now() - lastTouchAt < TOUCH_FOCUS_WINDOW_MS;
}

function recentlyPressedWithMouse(): boolean {
  return Date.now() - lastMousePressAt < TOUCH_FOCUS_WINDOW_MS;
}

/**
 * A device with no hovering pointer at all never shows tooltips, whatever the timing: the window above
 * only covers events that follow a tap closely, and a focus restored later (a panel closing) would
 * otherwise still raise one. TOUCH_ONLY_QUERY, not hasCoarsePointer(): a touchscreen laptop also
 * reports touch points, and its mouse still hovers. Asked on the event rather than held per directive,
 * since a board renders thousands of hosts and only the one under the pointer needs the answer.
 */
function touchOnly(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia(TOUCH_ONLY_QUERY).matches;
}

const AUTO_HIDE_MS = 10_000;
const TOOLTIP_OFFSET = 8;
let nextTooltipId = 0;

@Component({
  selector: "k-tooltip-content",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="k-tooltip" [id]="id()" role="tooltip">{{ text() }}</div>`,
})
class TooltipContentComponent {
  readonly id = input.required<string>();
  readonly text = input.required<string>();
}

@Directive({
  selector: "[kTooltip]",
  standalone: true,
  host: {
    "(mouseenter)": "onMouseEnter()",
    "(mouseleave)": "onMouseLeave()",
    "(focusin)": "onFocusIn()",
    "(focusout)": "onFocusOut()",
    "(click)": "onClick()",
  },
})
export class TooltipDirective implements OnDestroy {
  private readonly overlay = inject(Overlay);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly tooltipId = `k-tooltip-${++nextTooltipId}`;
  private overlayRef: OverlayRef | null = null;
  private tooltipRef: ComponentRef<TooltipContentComponent> | null = null;
  private showTimer: number | null = null;
  private hideTimer: number | null = null;
  private previousTitle: string | null = null;
  private readonly dismissForDrag = () => this.hide();
  private readonly dismissForScroll = () => this.hide();
  private readonly dismissForEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.hide();
  };
  private dismissListenersAttached = false;

  readonly kTooltip = input<string | null | undefined>("");
  readonly kTooltipPosition = input<TooltipPosition>("top");
  readonly kTooltipDisabled = input(false);
  /**
   * CSS selector for the element whose text may ellipse: a descendant, the host itself when it
   * matches, or `:host`. When set, the tooltip shows only while a matching element is actually
   * overflowing, so a full-name tooltip on every sidebar row costs nothing until a name is cut
   * short. A selector list covers layouts that move the clamp between elements (a checklist row
   * ellipses on its button with a mouse, but line-clamps its inner label on touch screens).
   */
  readonly kTooltipTruncationTarget = input<string | null>(null);

  constructor() {
    effect(() => {
      const text = this.tooltipText();
      const disabled = this.kTooltipDisabled();

      this.stripNativeTitle();
      if (!text || disabled) {
        this.hide();
        return;
      }

      if (this.overlayRef?.hasAttached()) this.renderTooltip(text);
    });
  }

  onMouseEnter() {
    if (recentlyTouched() || touchOnly()) return;
    this.scheduleShow();
  }

  onMouseLeave() {
    this.hide();
  }

  onFocusIn() {
    if (recentlyTouched() || recentlyPressedWithMouse() || touchOnly()) return;
    this.show();
  }

  onFocusOut() {
    this.hide();
  }

  onClick() {
    this.hide();
  }

  ngOnDestroy() {
    this.hide();
    this.overlayRef?.dispose();
    this.restoreNativeTitle();
  }

  // The drag, scroll, and Escape dismissal hooks only matter while this tooltip is on screen, and
  // tooltips are mutually exclusive by hover/focus. Attaching them per-show instead of once per
  // directive instance keeps a 1,000-card board from installing thousands of always-on document
  // listeners. Scroll is captured because nested card-detail scrollers do not bubble scroll events;
  // dismissing also prevents an overlay from floating beyond the clipped container as its origin moves.
  private attachDismissListeners() {
    if (this.dismissListenersAttached) return;
    document.addEventListener("kanera:drag-start", this.dismissForDrag);
    document.addEventListener("scroll", this.dismissForScroll, true);
    // Escape can be consumed by an open menu/dialog during bubbling. Observe it
    // in capture phase so the tooltip is always dismissed with the foreground UI.
    document.addEventListener("keydown", this.dismissForEscape, true);
    this.dismissListenersAttached = true;
  }

  private detachDismissListeners() {
    if (!this.dismissListenersAttached) return;
    document.removeEventListener("kanera:drag-start", this.dismissForDrag);
    document.removeEventListener("scroll", this.dismissForScroll, true);
    document.removeEventListener("keydown", this.dismissForEscape, true);
    this.dismissListenersAttached = false;
  }

  private scheduleShow() {
    if (this.dragActive()) return;
    if (!this.tooltipText() || this.kTooltipDisabled()) return;
    this.clearShowTimer();
    const delay = Date.now() - lastHiddenAt < WARM_WINDOW_MS ? 0 : SHOW_DELAY_MS;
    this.showTimer = window.setTimeout(() => this.show(), delay);
  }

  private truncationTargetOverflows(): boolean {
    const selector = this.kTooltipTruncationTarget();
    if (!selector) return true;
    const host = this.elementRef.nativeElement;
    const targets = selector === ":host"
      ? [host]
      : [...(host.matches(selector) ? [host] : []), ...host.querySelectorAll<HTMLElement>(selector)];
    // No target means nothing can be cut short, so there is nothing the tooltip would add. Height
    // covers a multi-line clamp (-webkit-line-clamp), which cuts text off at the bottom rather than
    // the side; a single-line ellipsis never overflows vertically.
    return targets.some((target) => target.scrollWidth > target.clientWidth + 1 || target.scrollHeight > target.clientHeight + 1);
  }

  private show() {
    this.clearShowTimer();
    if (this.dragActive()) return;
    const text = this.tooltipText();
    if (!text || this.kTooltipDisabled() || !this.truncationTargetOverflows()) return;

    // Only a visible tooltip needs the global dismissal hooks.
    this.attachDismissListeners();

    if (!this.overlayRef) {
      this.overlayRef = this.overlay.create({
        hasBackdrop: false,
        panelClass: ["k-tooltip-panel", `k-tooltip-panel-${this.kTooltipPosition()}`],
        positionStrategy: this.positionStrategy(),
        scrollStrategy: this.overlay.scrollStrategies.reposition(),
      });
      // Layering comes from --z-tooltip on .k-tooltip-panel in styles.scss; tooltips sit above every
      // other floating layer, including toasts and dialogs.
    } else {
      this.overlayRef.updatePositionStrategy(this.positionStrategy());
      this.overlayRef.overlayElement.classList.remove(
        "k-tooltip-panel-top",
        "k-tooltip-panel-right",
        "k-tooltip-panel-bottom",
        "k-tooltip-panel-left",
      );
      this.overlayRef.overlayElement.classList.add(`k-tooltip-panel-${this.kTooltipPosition()}`);
    }

    this.renderTooltip(text);
    this.overlayRef.updatePosition();
    this.elementRef.nativeElement.setAttribute("aria-describedby", this.tooltipId);
    this.scheduleAutoHide();
  }

  private dragActive() {
    return document.body.classList.contains("is-card-dragging") || document.body.classList.contains("is-checklist-dragging");
  }

  private hide() {
    if (this.overlayRef?.hasAttached()) lastHiddenAt = Date.now();
    this.clearShowTimer();
    this.clearHideTimer();
    this.detachDismissListeners();
    this.overlayRef?.detach();
    this.tooltipRef = null;
    this.elementRef.nativeElement.removeAttribute("aria-describedby");
  }

  private renderTooltip(text: string) {
    if (!this.overlayRef) return;
    if (!this.overlayRef.hasAttached()) {
      this.tooltipRef = this.overlayRef.attach(new ComponentPortal(TooltipContentComponent));
    }
    this.tooltipRef?.setInput("id", this.tooltipId);
    this.tooltipRef?.setInput("text", text);
    this.tooltipRef?.changeDetectorRef.detectChanges();
  }

  private positionStrategy() {
    return this.overlay
      .position()
      .flexibleConnectedTo(this.elementRef)
      .withFlexibleDimensions(false)
      .withPush(true)
      .withViewportMargin(8)
      .withPositions(this.positionsFor(this.kTooltipPosition()));
  }

  private positionsFor(position: TooltipPosition): ConnectedPosition[] {
    const positions: Record<TooltipPosition, ConnectedPosition[]> = {
      top: [
        { originX: "center", originY: "top", overlayX: "center", overlayY: "bottom", offsetY: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-top" },
        { originX: "center", originY: "bottom", overlayX: "center", overlayY: "top", offsetY: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-bottom" },
        { originX: "end", originY: "center", overlayX: "start", overlayY: "center", offsetX: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-right" },
        { originX: "start", originY: "center", overlayX: "end", overlayY: "center", offsetX: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-left" },
      ],
      right: [
        { originX: "end", originY: "center", overlayX: "start", overlayY: "center", offsetX: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-right" },
        { originX: "start", originY: "center", overlayX: "end", overlayY: "center", offsetX: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-left" },
        { originX: "center", originY: "top", overlayX: "center", overlayY: "bottom", offsetY: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-top" },
        { originX: "center", originY: "bottom", overlayX: "center", overlayY: "top", offsetY: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-bottom" },
      ],
      bottom: [
        { originX: "center", originY: "bottom", overlayX: "center", overlayY: "top", offsetY: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-bottom" },
        { originX: "center", originY: "top", overlayX: "center", overlayY: "bottom", offsetY: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-top" },
        { originX: "end", originY: "center", overlayX: "start", overlayY: "center", offsetX: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-right" },
        { originX: "start", originY: "center", overlayX: "end", overlayY: "center", offsetX: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-left" },
      ],
      left: [
        { originX: "start", originY: "center", overlayX: "end", overlayY: "center", offsetX: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-left" },
        { originX: "end", originY: "center", overlayX: "start", overlayY: "center", offsetX: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-right" },
        { originX: "center", originY: "top", overlayX: "center", overlayY: "bottom", offsetY: -TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-top" },
        { originX: "center", originY: "bottom", overlayX: "center", overlayY: "top", offsetY: TOOLTIP_OFFSET, panelClass: "k-tooltip-origin-bottom" },
      ],
    };
    return positions[position];
  }

  private tooltipText() {
    return `${this.kTooltip() ?? ""}`.trim();
  }

  private stripNativeTitle() {
    const host = this.elementRef.nativeElement;
    const title = host.getAttribute("title");
    if (title !== null) {
      this.previousTitle = title;
      host.removeAttribute("title");
    }
  }

  private restoreNativeTitle() {
    if (this.previousTitle === null) return;
    this.elementRef.nativeElement.setAttribute("title", this.previousTitle);
  }

  private clearShowTimer() {
    if (this.showTimer === null) return;
    window.clearTimeout(this.showTimer);
    this.showTimer = null;
  }

  private scheduleAutoHide() {
    this.clearHideTimer();
    this.hideTimer = window.setTimeout(() => this.hide(), AUTO_HIDE_MS);
  }

  private clearHideTimer() {
    if (this.hideTimer === null) return;
    window.clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }
}
