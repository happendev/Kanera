import { CdkTrapFocus } from "@angular/cdk/a11y";
import { ChangeDetectionStrategy, Component, input, signal } from "@angular/core";
import { Subject } from "rxjs";

@Component({
  selector: "k-confirm-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(document:keydown.escape)": "onEscape()" },
  imports: [CdkTrapFocus],
  template: `
    <div class="backdrop" (click)="cancel()">
      <div class="dialog" (click)="$event.stopPropagation()" role="dialog" cdkTrapFocus [cdkTrapFocusAutoCapture]="true" [attr.aria-label]="title()" [attr.aria-busy]="loading()">
        <h3 class="title">{{ title() }}</h3>
        @if (message()) {
          <p class="message" [class.loading-message]="loading()">
            @if (loading()) { <i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i> }
            <span>{{ message() }}</span>
          </p>
        }
        @if (confirmationText(); as expected) {
          <label class="confirmation-field">
            <span i18n="Confirm dialog; the placeholder is text the person must type to enable the button">To confirm, type <strong>{{ expected // i18n(ph="text") }}</strong></span>
            <input autofocus autocomplete="off" [value]="enteredText()" (input)="enteredText.set($any($event.target).value)" />
          </label>
        }
        @if (checkboxLabel()) {
          <label class="confirmation-choice"><input type="checkbox" [checked]="checked()" (change)="checked.set($any($event.target).checked)" />{{ checkboxLabel() }}</label>
        }
        <div class="actions">
          <button type="button" class="ghost sm" (click)="cancel()" i18n="Confirm dialog button">Cancel</button>
          @if (!loading()) {
            <button type="button" [class]="'sm' + (danger() ? ' danger' : '')" [disabled]="confirmationText() !== null && enteredText() !== confirmationText()" (click)="confirm()">{{ confirmLabel() }}</button>
          }
        </div>
      </div>
    </div>
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 1000);
      background: rgba(0, 0, 0, 0.5);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      animation: kanera-fade-in 120ms ease;
    }

    .dialog {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
      padding: 24px;
      width: 100%;
      max-width: 400px;
      animation: slide-in 120ms ease;
    }

    .title {
      font-size: 15px;
      font-weight: 600;
      color: var(--text);
      margin: 0 0 8px;
    }

    .message {
      font-size: var(--text-base);
      color: var(--text-muted);
      margin: 0 0 20px;
      line-height: 1.5;
    }

    .loading-message {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .confirmation-field {
      display: grid;
      gap: 8px;
      margin: 0 0 20px;
      color: var(--text-muted);
      font-size: var(--text-base);
    }

    .confirmation-field strong { color: var(--text); }
    .confirmation-field input { width: 100%; }

    .confirmation-choice { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; font-size: var(--text-base); color: var(--text-muted); }
    .confirmation-choice input { width: 16px; height: 16px; flex: none; }
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) { .confirmation-choice { min-height: 44px; } .actions button { min-height: 44px; } }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }

    button.danger {
      background: var(--danger);
      border-color: var(--danger);
      color: var(--accent-fg);
      &:hover { opacity: 0.9; }
      /* The neutral fill of every other disabled action: muted text on the red was unreadable. */
      &:disabled {
        opacity: 1;
        border-color: transparent;
        background: var(--surface-3);
        color: var(--text-muted);
      }
    }

    @keyframes slide-in { from { opacity: 0; transform: scale(0.96) translateY(-4px) } to { opacity: 1; transform: none } }
  `,
})
export class ConfirmDialogComponent {
  readonly title = input.required<string>();
  readonly message = input("");
  readonly confirmLabel = input($localize`:Confirm dialog default confirm button:Delete`);
  readonly danger = input(true);
  readonly loading = input(false);
  readonly confirmationText = input<string | null>(null);
  readonly enteredText = signal("");
  readonly checkboxLabel = input("");
  readonly checked = signal(false);

  readonly result = new Subject<boolean>();

  confirm() {
    if (this.confirmationText() !== null && this.enteredText() !== this.confirmationText()) return;
    this.result.next(true);
    this.result.complete();
  }

  cancel() {
    this.result.next(false);
    this.result.complete();
  }

  onEscape() {
    this.cancel();
  }
}
