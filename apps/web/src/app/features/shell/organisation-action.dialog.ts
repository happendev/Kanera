import { DIALOG_DATA, DialogRef } from "@angular/cdk/dialog";
import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { ApiClient, ApiError } from "../../core/api/api.client";
import type { AuthUser } from "../../core/auth/auth.service";

export type CreateOrganisationDialogData = { hosted: boolean };
export type CreateOrganisationResult = { accessToken: string; user: AuthUser };

const CREATE_FAILED = $localize`Could not create the organisation.`;

const DIALOG_STYLES = `
  :host { display: block; width: min(440px, calc(100vw - 32px)); }
  .organisation-dialog { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: 0 20px 50px rgb(0 0 0 / 18%); padding: 20px; }
  header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
  h2 { margin: 0 0 4px; color: var(--text); font-size: 18px; }
  p { margin: 0; color: var(--text-muted); font-size: var(--text-base); line-height: 1.45; }
  label { display: grid; gap: 7px; color: var(--text); font-size: var(--text-base); font-weight: 600; }
  input { width: 100%; }
  .error { margin-top: 12px; color: var(--danger); }
  footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 22px; }
`;

@Component({
  selector: "k-create-organisation-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="organisation-dialog" aria-labelledby="create-organisation-title">
      <header>
        <div>
          <h2 id="create-organisation-title" i18n="Dialog heading">Create organisation</h2>
          <p>
            @if (data.hosted) {
              <ng-container i18n>This organisation will have its own plan and billing.</ng-container>
            } @else {
              <ng-container i18n>Create another independent organisation.</ng-container>
            }
          </p>
        </div>
        <button type="button" class="ghost icon" (click)="close()" aria-label="Close" i18n-aria-label="Button: close the dialog">
          <i aria-hidden="true" class="ti ti-x"></i>
        </button>
      </header>

      <form (submit)="create(); $event.preventDefault()">
        <label>
          <span i18n="Form field label">Organisation name</span>
          <input autofocus [value]="name()" (input)="name.set($any($event.target).value)" maxlength="120" placeholder="e.g. Acme Studio" i18n-placeholder="Example organisation name" />
        </label>

        @if (error()) {
          <p class="error" role="alert">{{ error() }}</p>
        }

        <footer>
          <button type="button" class="ghost" (click)="close()" i18n="Button: dismiss the dialog">Cancel</button>
          <button type="submit" [disabled]="busy() || !name().trim()">
            @if (busy()) { <ng-container i18n="Button while the organisation is being created">Creating…</ng-container> } @else { <ng-container i18n="Button: submit the create organisation form">Create organisation</ng-container> }
          </button>
        </footer>
      </form>
    </section>
  `,
  styles: [DIALOG_STYLES],
})
export class CreateOrganisationDialogComponent {
  private readonly api = inject(ApiClient);
  private readonly dialogRef = inject<DialogRef<CreateOrganisationResult | undefined>>(DialogRef);
  readonly data = inject<CreateOrganisationDialogData>(DIALOG_DATA);
  readonly name = signal("");
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  close(): void {
    this.dialogRef.close();
  }

  async create(): Promise<void> {
    const name = this.name().trim();
    if (!name || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const session = await this.api.post<CreateOrganisationResult>("/clients", { name });
      this.dialogRef.close(session);
    } catch (error) {
      this.error.set(error instanceof ApiError
        ? ((error.body as { message?: string } | undefined)?.message ?? CREATE_FAILED)
        : CREATE_FAILED);
    } finally {
      this.busy.set(false);
    }
  }
}

@Component({
  selector: "k-join-organisation-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="organisation-dialog" aria-labelledby="join-organisation-title">
      <header>
        <div>
          <h2 id="join-organisation-title" i18n="Dialog heading">Join organisation</h2>
          <p i18n>Enter an organisation invitation link or its invite token.</p>
        </div>
        <button type="button" class="ghost icon" (click)="close()" aria-label="Close" i18n-aria-label="Button: close the dialog">
          <i aria-hidden="true" class="ti ti-x"></i>
        </button>
      </header>

      <form (submit)="join(); $event.preventDefault()">
        <label>
          <span i18n="Form field label">Invitation link or token</span>
          <input autofocus [value]="invite()" (input)="invite.set($any($event.target).value)" autocomplete="off" placeholder="Paste invitation link or token" i18n-placeholder />
        </label>

        <footer>
          <button type="button" class="ghost" (click)="close()" i18n="Button: dismiss the dialog">Cancel</button>
          <button type="submit" [disabled]="!invite().trim()" i18n="Button: submit the invitation">Continue</button>
        </footer>
      </form>
    </section>
  `,
  styles: [DIALOG_STYLES],
})
export class JoinOrganisationDialogComponent {
  private readonly dialogRef = inject<DialogRef<string | undefined>>(DialogRef);
  readonly invite = signal("");

  close(): void {
    this.dialogRef.close();
  }

  join(): void {
    const invite = this.invite().trim();
    if (invite) this.dialogRef.close(invite);
  }
}
