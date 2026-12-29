import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { ToastService, UNDO_WINDOW_MS } from "./toast.service";
import { ToastComponent } from "./toast.component";

@Component({
  // Renders the ToastService queue. Mounted once in the root component so toasts survive route
  // changes and menu teardown.
  selector: "k-toast-stack",
  standalone: true,
  imports: [ToastComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (toast of toasts.rendered(); track toast.id) {
      <k-toast [transient]="true" [show]="!toast.leaving" [icon]="toast.icon" [variant]="toast.variant" [message]="toast.message"
        [countdownMs]="toast.action ? undoWindowMs : 0" (engage)="toasts.hold()" (disengage)="toasts.release($event)">
        @if (toast.action; as action) {
          <button type="button" class="action" (click)="action.run()">{{ action.label }}</button>
        }
        <button type="button" class="close" aria-label="Dismiss notification" i18n-aria-label="Close button on a toast message" (click)="toasts.dismiss(toast.id)">
          <i class="ti ti-x" aria-hidden="true"></i>
        </button>
      </k-toast>
    }
  `,
  styles: `
    button { display: flex; align-items: center; justify-content: center; flex: none; border: 0; border-radius: var(--radius); cursor: pointer; }
    .close { width: var(--h-sm); height: var(--h-sm); padding: 0; background: transparent; color: var(--text-muted); font-size: 16px; }
    .close:hover:not(:disabled) { color: var(--text); background: color-mix(in srgb, var(--text) 12%, transparent); }
    /* The undo affordance is the toast's primary action. It is tinted from the text colour because
       the opposite theme has its own accent and fills, which clash with the page and the toast. */
    .action { height: var(--h-md); padding: 0 var(--space-3); border: 1px solid color-mix(in srgb, var(--text) 24%, transparent); background: color-mix(in srgb, var(--text) 8%, transparent);
      font-size: var(--text-base); font-weight: 600; color: var(--text); }
    .action:hover:not(:disabled) { color: var(--text); background: color-mix(in srgb, var(--text) 16%, transparent); }

    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .action { height: 44px; }
      /* The negative margin spends the toast's own padding, so the 44px target does not make it taller. */
      .close { width: 44px; height: 44px; margin: -8px -8px -8px -4px; }
    }
  `,
})
export class ToastStackComponent {
  readonly toasts = inject(ToastService);
  protected readonly undoWindowMs = UNDO_WINDOW_MS;
}
