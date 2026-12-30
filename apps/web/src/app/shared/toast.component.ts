import type { OverlayRef } from "@angular/cdk/overlay";
import { Overlay } from "@angular/cdk/overlay";
import { TemplatePortal } from "@angular/cdk/portal";
import type { AfterViewInit, EffectRef, OnDestroy, TemplateRef} from "@angular/core";
import { ChangeDetectionStrategy, Component, ViewContainerRef, effect, inject, input, output, signal, viewChild } from "@angular/core";
import { ThemeService, contrastTheme } from "../core/theme/theme.service";
import { ToastLayoutService } from "./toast-layout.service";
import { TOAST_EXIT_MS } from "./toast.service";
import type { ToastVariant } from "./toast.service";

/**
 * The single toast primitive. Declarative hosts bind `show` for persistent status (offline, update
 * available); the `k-toast-stack` renders ToastService's transient queue through the same
 * component, so every toast in the app shares one look, one corner and one stacking order.
 */
@Component({
  selector: "k-toast",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #prompt>
      <div class="toast" [class.transient]="transient()" [attr.data-variant]="variant()" [attr.aria-busy]="variant() === 'loading'" [attr.role]="variant() === 'error' ? 'alert' : 'status'" [attr.aria-live]="variant() === 'error' ? 'assertive' : 'polite'"
        (pointerenter)="engage.emit()" (pointerleave)="disengage.emit($event.pointerType === 'touch')" (focusin)="engage.emit()" (focusout)="disengage.emit(false)">
        <span class="badge"><i [class]="'ti ti-' + icon()" aria-hidden="true"></i></span>
        <span class="message">{{ message() }}</span>
        <ng-content />
        @if (countdownMs(); as ms) {
          <span class="countdown" aria-hidden="true"><span [style.animation-duration.ms]="ms"></span></span>
        }
      </div>
    </ng-template>
  `,
  styles: `
    :host {
      display: contents;
    }

    /* The data-theme attribute (see applySurface) resolves the opposite theme family's tokens for everything in here, so
       its text and controls suit a light surface on dark themes and a dark one on light themes. Cards, columns and
       menus all share the page's own fills, and a toast in those colours vanished on a busy board. */
    .toast {
      --tone: var(--text-muted);
      position: relative;
      max-width: min(380px, calc(100vw - 32px));
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: var(--space-3);
      background: var(--toast-surface);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-toast);
      padding: var(--space-3);
      /* Toasts are transient notices, not content: a drag across one should never start a selection. */
      user-select: none;
      animation: toast-in 460ms var(--ease-toast) both, toast-fade-in 160ms linear both;
    }

    /* One width keeps a stack tidy. Status notices stay content-sized: they can sit there for a long
       time, and on phones they overlap the navigation. */
    .toast.transient { width: 380px; }

    .toast[data-variant="success"] { --tone: var(--success); }
    .toast[data-variant="error"] { --tone: var(--danger); }

    /* A single ring in the toast's tone as it lands, to catch the eye from across the board. */
    .toast.transient::after {
      content: "";
      position: absolute;
      inset: -1px;
      border-radius: inherit;
      box-shadow: 0 0 0 3px var(--tone);
      opacity: 0;
      pointer-events: none;
      animation: toast-ring 700ms ease-out 240ms;
    }

    /* A failure needs action more than a confirmation does, so it pulses twice. */
    .toast[data-variant="error"]::after { animation-iteration-count: 2; }

    /* Exit runs while the layout service has already released the slot, so neighbours close the gap
       as this one leaves sideways. Duration must stay within TOAST_EXIT_MS. */
    .toast.leaving {
      animation: toast-out 240ms cubic-bezier(0.3, 0.1, 0.8, 0.7) both;
      pointer-events: none;
    }

    .badge {
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      flex: none;
      border-radius: 50%;
      background: var(--surface-3);
      color: var(--text);
      font-size: 16px;
    }

    .toast[data-variant="loading"] .badge { background: transparent; font-size: 20px; }
    /* Separate names, so a loading toast that settles restarts the pop when its variant changes. */
    .toast[data-variant="success"] .badge { background: var(--tone); color: var(--surface); animation: badge-pop-success 320ms var(--spring) 200ms both; }
    .toast[data-variant="error"] .badge { background: var(--tone); color: var(--surface); animation: badge-pop-error 320ms var(--spring) 200ms both; }

    .message {
      flex: 1;
      overflow-wrap: anywhere;
      min-width: 0;
      font-size: var(--text-md);
      font-weight: 500;
      line-height: 1.4;
      color: var(--text);
    }

    .countdown {
      position: absolute;
      inset: 0;
      overflow: hidden;
      border-radius: inherit;
      pointer-events: none;
    }

    .countdown > span {
      position: absolute;
      inset: auto 0 0;
      height: 3px;
      background: var(--tone);
      transform-origin: left;
      animation: toast-countdown linear both;
    }

    .held .countdown > span { animation-play-state: paused; }

    @keyframes toast-in {
      from { transform: translateY(calc(100% + 16px)) scale(0.94) }
      to { transform: none }
    }

    /* Apart from the rise, so the spring easing does not make the fade finish in a frame or two. */
    @keyframes toast-fade-in { from { opacity: 0 } to { opacity: 1 } }

    @keyframes toast-out {
      from { opacity: 1; transform: none }
      to { opacity: 0; transform: translateX(calc(100% + 24px)) }
    }

    @keyframes toast-ring {
      from { opacity: 0.7; transform: none }
      to { opacity: 0; transform: scale(1.04, 1.2) }
    }

    @keyframes badge-pop-success { from { transform: scale(0.3) } to { transform: none } }
    @keyframes badge-pop-error { from { transform: scale(0.3) } to { transform: none } }
    @keyframes toast-countdown { from { transform: none } to { transform: scaleX(0) } }

    @media (prefers-reduced-motion: reduce) {
      .toast, .toast.leaving, .toast.transient::after, .toast .badge { animation: none !important; }
      .countdown { display: none; }
    }
  `,
})
export class ToastComponent implements AfterViewInit, OnDestroy {
  private readonly overlay = inject(Overlay);
  private readonly stack = inject(ToastLayoutService);
  private readonly viewContainerRef = inject(ViewContainerRef);
  private readonly toastId = Symbol("toast");
  private readonly viewReady = signal(false);
  private readonly delayedShow = signal(false);
  private readonly overlayRef: OverlayRef;
  private readonly delayEffect: EffectRef;
  private readonly portalEffect: EffectRef;
  private delayTimer: number | null = null;
  private exitTimer: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastY = 0;

  readonly variant = input<ToastVariant>("info");
  readonly show = input(false);
  readonly delayMs = input(0);
  /** Set by the ToastService queue. Status notices leave it off and keep the corner of the stack. */
  readonly transient = input(false);
  /** Draws a bar that empties over this long, so the user can see how much of an undo window is left. */
  readonly countdownMs = input(0);
  readonly icon = input.required<string>();
  readonly message = input.required<string>();
  /** The user is pointing at or focused in this toast. */
  readonly engage = output();
  /** They left it. True when it was a finger, which "leaves" the moment it lifts. */
  readonly disengage = output<boolean>();

  private readonly theme = inject(ThemeService);

  private readonly promptTpl = viewChild.required<TemplateRef<unknown>>("prompt");

  constructor() {
    this.overlayRef = this.overlay.create({
      hasBackdrop: false,
      // Layering lives in styles.scss on this class so it reads on the shared scale rather than as an
      // inline literal. It has to outrank --z-modal: a toast raised from inside a dialog used to be
      // painted under it and was simply invisible.
      panelClass: "k-toast-panel",
      positionStrategy: this.overlay.position().global().right("16px").bottom("calc(16px + env(safe-area-inset-bottom))"),
      scrollStrategy: this.overlay.scrollStrategies.noop(),
    });

    this.delayEffect = effect((onCleanup) => {
      if (!this.viewReady()) return;

      this.clearDelayTimer();
      this.delayedShow.set(false);
      if (!this.show()) return;

      const delayMs = this.delayMs();
      if (delayMs <= 0) {
        this.delayedShow.set(true);
      } else {
        this.delayTimer = window.setTimeout(() => {
          if (this.show()) this.delayedShow.set(true);
        }, delayMs);
      }

      onCleanup(() => this.clearDelayTimer());
    });

    this.portalEffect = effect(() => {
      if (!this.viewReady()) return;

      if (this.delayedShow()) {
        this.cancelExit();
        this.stack.register(this.toastId, this.transient());
        // Before attaching, so a new toast starts in its slot instead of sliding there from the corner.
        this.applyPlacement();
        if (!this.overlayRef.hasAttached()) {
          this.overlayRef.attach(new TemplatePortal(this.promptTpl(), this.viewContainerRef));
          this.watchToastSize();
        }
        this.applySurface();
      } else {
        this.beginExit();
      }
    });
  }

  ngAfterViewInit() {
    this.viewReady.set(true);
  }

  ngOnDestroy() {
    this.portalEffect.destroy();
    this.delayEffect.destroy();
    this.clearDelayTimer();
    this.clearExitTimer();
    this.stack.unregister(this.toastId);
    this.resizeObserver?.disconnect();
    this.overlayRef.dispose();
  }

  /**
   * Hide with an exit animation. The layout slot is released immediately so the toasts above ease
   * down while this one fades; the overlay detaches once the animation has had time to finish.
   */
  private beginExit() {
    this.stack.unregister(this.toastId);
    if (!this.overlayRef.hasAttached() || this.exitTimer !== null) return;
    const toast = this.overlayRef.overlayElement.querySelector<HTMLElement>(".toast");
    toast?.classList.add("leaving");
    const reducedMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.exitTimer = window.setTimeout(() => {
      this.exitTimer = null;
      this.resizeObserver?.disconnect();
      this.overlayRef.detach();
    }, reducedMotion ? 0 : TOAST_EXIT_MS);
  }

  /** Re-shown mid-exit: keep the existing overlay and let it settle back in place. */
  private cancelExit() {
    if (this.exitTimer === null) return;
    this.clearExitTimer();
    this.overlayRef.overlayElement.querySelector<HTMLElement>(".toast")?.classList.remove("leaving");
  }

  private clearExitTimer() {
    if (this.exitTimer === null) return;
    window.clearTimeout(this.exitTimer);
    this.exitTimer = null;
  }

  private clearDelayTimer() {
    if (this.delayTimer === null) return;
    window.clearTimeout(this.delayTimer);
    this.delayTimer = null;
  }

  /** The pane carries the stack position and the toast inside it the entrance and exit, so the two never fight. */
  private applyPlacement() {
    const placement = this.stack.placementFor(this.toastId);
    if (!placement) return;
    const pane = this.overlayRef.overlayElement;
    // Moving down closes the gap a toast is leaving; wait until that one is clear so they don't overlap.
    pane.style.transitionDelay = placement.y < this.lastY ? "150ms" : "0ms";
    this.lastY = placement.y;
    pane.style.transform = `translateY(${-placement.y}px) scale(${1 - placement.depth * 0.04})`;
    pane.style.opacity = placement.hidden ? "0" : "1";
    // Negative insets leave room for the shadow on the sides that are not clipped.
    pane.style.clipPath = placement.clip ? `inset(-48px -48px ${placement.clip}px)` : "";
  }

  /**
   * Written from the effect rather than bound in the template: the overlay view does not reliably
   * refresh for a signal that only it reads, which left open toasts in the previous theme's text colour.
   */
  private applySurface() {
    const theme = contrastTheme(this.theme.theme());
    const held = this.stack.expanded();
    const toast = this.overlayRef.overlayElement.querySelector<HTMLElement>(".toast");
    if (!toast) return;
    toast.dataset["theme"] = theme;
    toast.classList.toggle("held", held);
  }

  private watchToastSize() {
    const toast = this.overlayRef.overlayElement.querySelector<HTMLElement>(".toast");
    if (!toast) return;

    this.measureToast(toast);
    queueMicrotask(() => this.measureToast(toast));
    // Promise settlement can change wrapping or add Undo without replacing the overlay.
    this.resizeObserver?.disconnect();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.measureToast(toast));
      this.resizeObserver.observe(toast);
    }
  }

  private measureToast(toast: HTMLElement) {
    // offsetHeight ignores the scale of the entrance and of a tucked pane; a client rect would not.
    this.stack.updateHeight(this.toastId, toast.offsetHeight);
  }
}
