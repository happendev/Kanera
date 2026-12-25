import { NgOptimizedImage } from "@angular/common";
import type { OnDestroy } from "@angular/core";
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from "@angular/core";
import { Router } from "@angular/router";
import type { PublicClientResponse } from "@kanera/shared/dto";
import { DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS, DEFAULT_INACTIVE_CARDS_DAYS } from "@kanera/shared/workspace-defaults";
import { ApiClient } from "../../../core/api/api.client";
import { AuthService, type AuthUser } from "../../../core/auth/auth.service";
import { visibleSignedMediaUrl } from "../../../core/media/signed-media-url";
import { OfflineCacheService } from "../../../core/offline/offline-cache.service";
import { SocketService } from "../../../core/realtime/socket.service";
import { AutosaveStatusComponent } from "../../../shared/autosave-status.component";
import { AutosaveTracker } from "../../../shared/autosave-tracker";
import { ConfirmService } from "../../../shared/confirm.service";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { ToastService } from "../../../shared/toast.service";
import { AccountSettingsContext, extractAccountSettingsError } from "../account-settings.context";

const WORKSPACE_DEFAULTS_SAVE_DEBOUNCE_MS = 300;

/** Organisation → General: identity, new-workspace defaults, navigation options and deletion. */
@Component({
  selector: "k-account-settings-org",
  standalone: true,
  imports: [AutosaveStatusComponent, DocsLinkComponent, NgOptimizedImage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./org.page.html",
})
export class AccountSettingsOrgPage implements OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);
  private readonly offlineCache = inject(OfflineCacheService);
  private readonly router = inject(Router);
  private readonly sockets = inject(SocketService);
  protected readonly ctx = inject(AccountSettingsContext);

  readonly orgName = signal("");
  readonly orgNameSaving = signal(false);
  readonly logoUploading = signal(false);
  readonly logoError = signal<string | null>(null);

  readonly defaultCompletedCardsActiveDays = signal(DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS);
  readonly defaultInactiveCardsDays = signal(DEFAULT_INACTIVE_CARDS_DAYS);
  readonly cardTimingDefaultsSaving = signal(false);
  readonly cardTimingDefaultsError = signal<string | null>(null);
  /** The new-workspace defaults save on blur/toggle with no button, so they report through a chip. */
  readonly cardTimingDefaultsAutosave = new AutosaveTracker(inject(DestroyRef));
  private cardTimingDefaultsSaveTimer: ReturnType<typeof setTimeout> | null = null;

  readonly inProgressEnabledDraft = signal(true);
  readonly inProgressEnabledSaving = signal(false);
  readonly inProgressEnabledError = signal<string | null>(null);

  readonly dependenciesEnabledDraft = signal(true);
  readonly timelineEnabledDraft = signal(true);
  readonly planningFeatureSaving = signal(false);
  readonly planningFeatureError = signal<string | null>(null);

  readonly organisationDeleteBusy = signal(false);
  readonly organisationDeleteError = signal<string | null>(null);

  // Suppress an expired signed logo URL (e.g. from a cached settings payload) so
  // the preview falls back to the placeholder icon instead of a broken image.
  protected readonly visibleLogoUrl = computed(() => visibleSignedMediaUrl(this.ctx.client()?.logoUrl ?? null));

  constructor() {
    this.ctx.selectedTab.set("org");
    effect(() => {
      const client = this.ctx.client();
      if (!client) return;
      this.orgName.set(client.name);
      this.defaultCompletedCardsActiveDays.set(client.defaultCompletedCardsActiveDays);
      this.defaultInactiveCardsDays.set(client.defaultInactiveCardsDays);
      this.inProgressEnabledDraft.set(client.inProgressEnabled);
      this.dependenciesEnabledDraft.set(client.dependenciesEnabled);
      this.timelineEnabledDraft.set(client.timelineEnabled);
    });
  }

  ngOnDestroy(): void {
    this.saveCardTimingDefaultsNow();
  }

  async saveOrgName(): Promise<void> {
    const next = this.orgName().trim();
    const current = this.ctx.client();
    if (!current || !next || next === current.name) return;
    this.orgNameSaving.set(true);
    this.ctx.orgError.set(null);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { name: next });
      this.ctx.applyClient(updated);
      this.toasts.success($localize`Organisation name saved.`);
      this.auth.updateUser((u) => ({ ...u, orgName: updated.name }));
    } catch (err) {
      this.ctx.orgError.set(extractAccountSettingsError(err));
    } finally {
      this.orgNameSaving.set(false);
    }
  }

  async saveCardTimingDefaults(): Promise<void> {
    this.clearCardTimingDefaultsSaveTimer();
    const current = this.ctx.client();
    if (!current || this.cardTimingDefaultsSaving()) return;
    const defaultCompletedCardsActiveDays = Math.max(0, Math.min(365, Math.trunc(this.defaultCompletedCardsActiveDays())));
    const defaultInactiveCardsDays = Math.max(0, Math.min(365, Math.trunc(this.defaultInactiveCardsDays())));
    this.defaultCompletedCardsActiveDays.set(defaultCompletedCardsActiveDays);
    this.defaultInactiveCardsDays.set(defaultInactiveCardsDays);
    if (current.defaultCompletedCardsActiveDays === defaultCompletedCardsActiveDays && current.defaultInactiveCardsDays === defaultInactiveCardsDays) return;

    this.cardTimingDefaultsSaving.set(true);
    this.cardTimingDefaultsAutosave.markSaving();
    this.cardTimingDefaultsError.set(null);
    try {
      this.ctx.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", {
        defaultCompletedCardsActiveDays,
        defaultInactiveCardsDays,
      }));
      this.cardTimingDefaultsAutosave.markSaved();
    } catch (err) {
      this.defaultCompletedCardsActiveDays.set(current.defaultCompletedCardsActiveDays);
      this.defaultInactiveCardsDays.set(current.defaultInactiveCardsDays);
      this.cardTimingDefaultsAutosave.markError();
      this.cardTimingDefaultsError.set(extractAccountSettingsError(err));
    } finally {
      this.cardTimingDefaultsSaving.set(false);
    }
  }

  queueCardTimingDefaultsSave(): void {
    this.clearCardTimingDefaultsSaveTimer();
    this.cardTimingDefaultsSaveTimer = setTimeout(() => {
      this.cardTimingDefaultsSaveTimer = null;
      void this.saveCardTimingDefaults();
    }, WORKSPACE_DEFAULTS_SAVE_DEBOUNCE_MS);
  }

  saveCardTimingDefaultsNow(): void {
    if (!this.cardTimingDefaultsSaveTimer) return;
    this.clearCardTimingDefaultsSaveTimer();
    void this.saveCardTimingDefaults();
  }

  private clearCardTimingDefaultsSaveTimer(): void {
    if (!this.cardTimingDefaultsSaveTimer) return;
    clearTimeout(this.cardTimingDefaultsSaveTimer);
    this.cardTimingDefaultsSaveTimer = null;
  }

  async saveInProgressEnabled(next: boolean): Promise<void> {
    const current = this.ctx.client();
    if (!current || current.inProgressEnabled === next) return;
    this.inProgressEnabledDraft.set(next);
    this.inProgressEnabledSaving.set(true);
    this.inProgressEnabledError.set(null);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { inProgressEnabled: next });
      this.ctx.applyClient(updated);
      // Board events propagate the effective setting to other members and external guests.
      this.auth.updateUser((u) => ({ ...u, inProgressEnabled: updated.inProgressEnabled }));
    } catch (err) {
      this.inProgressEnabledDraft.set(current.inProgressEnabled);
      this.inProgressEnabledError.set(extractAccountSettingsError(err));
    } finally {
      this.inProgressEnabledSaving.set(false);
    }
  }

  /**
   * Organisation master switches for dependencies and the timeline. Workspaces can also turn either
   * off for themselves; board events carry the new effective setting to every open board.
   */
  async savePlanningFeature(key: "dependenciesEnabled" | "timelineEnabled", next: boolean): Promise<void> {
    const current = this.ctx.client();
    if (!current || current[key] === next) return;
    const draft = key === "dependenciesEnabled" ? this.dependenciesEnabledDraft : this.timelineEnabledDraft;
    draft.set(next);
    this.planningFeatureSaving.set(true);
    this.planningFeatureError.set(null);
    try {
      this.ctx.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", { [key]: next }));
    } catch (err) {
      draft.set(current[key]);
      this.planningFeatureError.set(extractAccountSettingsError(err));
    } finally {
      this.planningFeatureSaving.set(false);
    }
  }

  async uploadLogo(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    this.logoError.set(null);

    if (file.size > 2 * 1024 * 1024) {
      this.logoError.set($localize`Logo must be 2MB or smaller.`);
      input.value = "";
      return;
    }

    const form = new FormData();
    form.append("file", file, file.name);

    this.logoUploading.set(true);
    try {
      const updated = await this.api.request<PublicClientResponse>("/clients/me/logo", {
        method: "POST",
        body: form,
      });
      this.ctx.applyClient(updated);
      this.auth.updateUser((u) => ({ ...u, logoUrl: updated.logoUrl }));
    } catch (err) {
      this.logoError.set(extractAccountSettingsError(err));
    } finally {
      this.logoUploading.set(false);
      input.value = "";
    }
  }

  async deleteLogo(): Promise<void> {
    this.logoError.set(null);
    this.logoUploading.set(true);
    try {
      const updated = await this.api.delete<PublicClientResponse>("/clients/me/logo");
      this.ctx.applyClient(updated);
      this.auth.updateUser((u) => ({ ...u, logoUrl: updated.logoUrl }));
    } catch (err) {
      this.logoError.set(extractAccountSettingsError(err));
    } finally {
      this.logoUploading.set(false);
    }
  }

  async deleteOrganisation(): Promise<void> {
    const client = this.ctx.client();
    if (!client || !this.ctx.isOrgOwner() || this.organisationDeleteBusy()) return;
    if (!await this.confirm.open({
      title: $localize`Delete organisation "${client.name}:organisation:"?`,
      message: $localize`This permanently deletes every workspace, standalone board, card, setting, and stored file.`,
      confirmLabel: $localize`:Confirm button:Delete organisation`,
      confirmationText: client.name,
    })) return;

    this.organisationDeleteBusy.set(true);
    this.organisationDeleteError.set(null);
    try {
      const result = await this.api.delete<
        | { status: "logged_out" }
        | { status: "authenticated"; accessToken: string; user: AuthUser }
      >("/clients/me", { confirmationName: client.name });
      this.sockets.disconnect();
      // Organisation data can remain in permission-sensitive IndexedDB projections even though
      // the server purge is deliberately asynchronous. Clear them before rendering the fallback
      // organisation so no deleted board can flash from an offline shell or remain readable.
      await this.offlineCache.clearAll().catch(() => undefined);
      if (result.status === "authenticated") {
        this.auth.setSession(result.accessToken, result.user);
        window.location.assign("/");
        return;
      }
      this.auth.broadcastLogout();
      await this.auth.clearSession({ disableRefresh: true });
      await this.router.navigateByUrl("/login", { replaceUrl: true });
    } catch (error) {
      this.organisationDeleteError.set(extractAccountSettingsError(error));
    } finally {
      this.organisationDeleteBusy.set(false);
    }
  }
}
