import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { ApiClient } from "../../../core/api/api.client";
import { AuthService } from "../../../core/auth/auth.service";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { AccountSettingsContext, extractAccountSettingsError } from "../account-settings.context";

@Component({
  selector: "k-account-settings-preferences",
  standalone: true,
  imports: [DocsLinkComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./preferences.page.html",
})
export class AccountSettingsPreferencesPage {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  protected readonly ctx = inject(AccountSettingsContext);

  readonly cardKeysSaving = signal(false);
  readonly cardKeysError = signal<string | null>(null);
  readonly scratchpadVisibilitySaving = signal(false);
  readonly scratchpadVisibilityError = signal<string | null>(null);

  constructor() {
    this.ctx.selectedTab.set("preferences");
  }

  // Optimistic rather than save-then-apply: the control's own state is the preference, so waiting
  // on the round trip would leave the checkbox visibly lagging. Rollback uses the captured value,
  // not the possibly-updated session, so a failed request restores exactly what the user had.
  async setShowCardKeys(next: boolean): Promise<void> {
    const current = this.ctx.user();
    if (!current) return;
    const previous = current.showCardKeys ?? true;
    if (next === previous) return;

    this.cardKeysSaving.set(true);
    this.cardKeysError.set(null);
    this.auth.updateUser((user) => ({ ...user, showCardKeys: next }));
    try {
      await this.api.patch("/auth/me", { showCardKeys: next });
    } catch (err) {
      this.auth.updateUser((user) => ({ ...user, showCardKeys: previous }));
      this.cardKeysError.set(extractAccountSettingsError(err));
    } finally {
      this.cardKeysSaving.set(false);
    }
  }

  async setShowScratchpad(next: boolean): Promise<void> {
    const current = this.ctx.user();
    if (!current) return;
    const previous = current.showScratchpad ?? true;
    if (next === previous) return;

    this.scratchpadVisibilitySaving.set(true);
    this.scratchpadVisibilityError.set(null);
    this.auth.updateUser((user) => ({ ...user, showScratchpad: next }));
    try {
      await this.api.patch("/auth/me", { showScratchpad: next });
    } catch (err) {
      this.auth.updateUser((user) => ({ ...user, showScratchpad: previous }));
      this.scratchpadVisibilityError.set(extractAccountSettingsError(err));
    } finally {
      this.scratchpadVisibilitySaving.set(false);
    }
  }
}
