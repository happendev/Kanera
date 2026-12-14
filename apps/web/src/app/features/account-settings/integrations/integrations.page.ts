import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from "@angular/core";
import type { PublicClientResponse } from "@kanera/shared/dto";
import type { SmtpConfig } from "@kanera/shared/schema";
import { ApiClient } from "../../../core/api/api.client";
import { icu } from "../../../core/i18n/icu";
import { AnchoredPanelDirective } from "../../../shared/anchored-panel.directive";
import { ConfirmService } from "../../../shared/confirm.service";
import { ToastService } from "../../../shared/toast.service";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import {
  AccountSettingsContext,
  extractAccountSettingsError,
  type GitHubAppConfig,
  type GitHubAppInstallationRow,
} from "../account-settings.context";

type GitHubManifestResponse = {
  actionUrl: string;
  manifest: string;
  state: string;
};

const OPENING_GITHUB_TEXT = $localize`:Shown in the pop-up window while it redirects to GitHub:Opening GitHub...`;

/** Organisation → Integrations: GitHub, and on self-hosted deployments the push and SMTP plumbing. */
@Component({
  selector: "k-account-settings-integrations",
  standalone: true,
  imports: [AnchoredPanelDirective, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./integrations.page.html",
})
export class AccountSettingsIntegrationsPage {
  private readonly api = inject(ApiClient);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);
  protected readonly ctx = inject(AccountSettingsContext);

  protected readonly savedUsernamePlaceholder = $localize`:Placeholder for a saved SMTP username:Saved, leave blank to keep`;
  protected readonly savedPasswordPlaceholder = $localize`:Placeholder for a saved SMTP password:•••••••• (saved, leave blank to keep)`;
  protected readonly showPasswordLabel = $localize`:Button — reveal the typed password:Show password`;
  protected readonly hidePasswordLabel = $localize`:Button — mask the typed password:Hide password`;
  protected readonly smtpPanelPlacement = { width: 320, maxHeight: 360, minHeight: 190 } as const;

  readonly pushEnabledDraft = signal(false);
  readonly pushSaving = signal(false);
  readonly pushError = signal<string | null>(null);

  readonly githubAccountLogin = signal("");
  readonly githubManifestStarting = signal(false);

  readonly smtpHost = signal("");
  readonly smtpPort = signal(587);
  readonly smtpSecurity = signal<"none" | "starttls" | "tls">("starttls");
  readonly smtpUsername = signal("");
  readonly smtpUsernameIsSaved = signal(false);
  readonly smtpPassword = signal("");
  readonly showSmtpPassword = signal(false);
  readonly smtpTestTo = signal("");
  readonly smtpFromEmail = signal("");
  readonly smtpFromName = signal("");
  readonly smtpPasswordIsSaved = signal(false);
  readonly smtpConfigSource = signal<"env" | "client" | null>(null);
  readonly smtpFromEnv = computed(() => this.smtpConfigSource() === "env");
  readonly smtpTestOpen = signal(false);
  readonly smtpSaving = signal(false);
  readonly smtpTesting = signal(false);
  readonly smtpError = signal<string | null>(null);
  readonly smtpTestError = signal<string | null>(null);

  private syncedClient: PublicClientResponse | null = null;

  constructor() {
    this.ctx.selectedTab.set("integrations");
    effect(() => {
      const c = this.ctx.client();
      if (!c || c === this.syncedClient) return;
      this.syncedClient = c;
      // Read draft fields and auth user untracked so typing into GitHub/test-recipient inputs or a
      // session renewal replacing the user object never wipes unsaved SMTP edits.
      untracked(() => {
        if (!this.githubAccountLogin()) {
          this.githubAccountLogin.set(c.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, ""));
        }
        this.pushEnabledDraft.set(c.pushEnabled);

        const smtp = c.smtpConfig;
        this.smtpConfigSource.set(c.smtpConfigSource);
        if (smtp) {
          this.smtpHost.set(smtp.host);
          this.smtpPort.set(smtp.port);
          this.smtpSecurity.set(smtp.security);
          this.smtpUsername.set(smtp.username === "***" ? "" : smtp.username ?? "");
          this.smtpUsernameIsSaved.set(smtp.username === "***");
          this.smtpPassword.set("");
          if (!this.smtpTestTo()) this.smtpTestTo.set(this.ctx.user()?.email ?? "");
          this.smtpPasswordIsSaved.set(smtp.password === "***");
          this.smtpFromEmail.set(smtp.fromEmail);
          this.smtpFromName.set(smtp.fromName ?? "");
        } else {
          this.smtpHost.set("");
          this.smtpPort.set(587);
          this.smtpSecurity.set("starttls");
          this.smtpUsername.set("");
          this.smtpUsernameIsSaved.set(false);
          this.smtpPassword.set("");
          if (!this.smtpTestTo()) this.smtpTestTo.set(this.ctx.user()?.email ?? "");
          this.smtpPasswordIsSaved.set(false);
          this.smtpFromEmail.set("");
          this.smtpFromName.set("");
        }
      });
    });
  }

  githubInstallHref(): string | null {
    return this.ctx.githubInstallHrefFromConfig(this.ctx.githubAppConfig());
  }

  githubRepositoryAccessLabel(installation: GitHubAppInstallationRow): string {
    if (installation.repositorySelection === "all") return $localize`All repositories`;
    const count = installation.repositories.length;
    if (count === 0) return $localize`No private repositories selected`;
    return icu($localize`{count, plural, one {# selected repository} other {# selected repositories}}`, { count });
  }

  async createGitHubAppFromManifest(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.ctx.isSelfHosted()) return;
    const accountLogin = this.githubAccountLogin().trim();
    if (!accountLogin) return;
    const popup = window.open("", "_blank");
    if (!popup) {
      this.ctx.githubError.set($localize`Your browser blocked the GitHub setup window. Allow pop-ups for Kanera and try again.`);
      return;
    }
    popup.document.title = $localize`:Title of the pop-up window while it redirects to GitHub:Opening GitHub`;
    popup.document.body.textContent = OPENING_GITHUB_TEXT;

    this.githubManifestStarting.set(true);
    this.ctx.githubError.set(null);
    try {
      const response = await this.api.post<GitHubManifestResponse>("/clients/me/github-app/manifest", { accountLogin });
      this.submitGitHubManifest(response, popup);
    } catch (error) {
      popup.close();
      this.ctx.githubError.set(extractAccountSettingsError(error));
    } finally {
      this.githubManifestStarting.set(false);
    }
  }

  private submitGitHubManifest(manifestForm: GitHubManifestResponse, targetWindow: Window): void {
    const doc = targetWindow.document;
    doc.body.textContent = OPENING_GITHUB_TEXT;

    const form = doc.createElement("form");
    form.method = "POST";
    form.action = manifestForm.actionUrl;
    form.target = "_self";
    form.style.display = "none";

    const input = doc.createElement("input");
    input.type = "hidden";
    input.name = "manifest";
    input.value = manifestForm.manifest;
    form.appendChild(input);

    doc.body.appendChild(form);
    HTMLFormElement.prototype.submit.call(form);
  }

  async disconnectGitHub(): Promise<void> {
    const installation = this.ctx.githubInstallation();
    if (!installation) return;
    if (!await this.confirm.open({
      title: $localize`Disconnect GitHub from ${installation.accountLogin}:account:?`,
      message: $localize`Kanera will keep the GitHub App configured so you can reinstall it without setting it up again.`,
    })) return;
    this.ctx.githubError.set(null);
    try {
      await this.api.delete("/clients/me/github-app/installation");
      this.ctx.githubInstallation.set(null);
      const config = await this.api.get<GitHubAppConfig>("/clients/me/github-app/config");
      this.ctx.githubAppConfig.set(config);
    } catch (error) {
      this.ctx.githubError.set(extractAccountSettingsError(error));
    }
  }

  // Only available for self-hosted deployments that bootstrapped the app via the
  // manifest flow; env-configured deployments manage credentials through the environment.
  canForgetGitHubApp(): boolean {
    return this.ctx.isSelfHosted() && this.ctx.githubAppConfig()?.source === "manifest";
  }

  async forgetGitHubApp(): Promise<void> {
    if (!this.ctx.isSelfHosted()) return;
    if (!await this.confirm.open({
      title: $localize`Forget GitHub App setup?`,
      message: $localize`This removes the stored GitHub App credentials from Kanera. You will need to set up a new GitHub App to reconnect.`,
    })) return;
    this.ctx.githubError.set(null);
    try {
      await this.api.delete("/clients/me/github-app");
      this.ctx.githubInstallation.set(null);
      this.ctx.githubAppConfig.set({ configured: false, installUrl: null, appSlug: null, source: null });
    } catch (error) {
      this.ctx.githubError.set(extractAccountSettingsError(error));
    }
  }

  async savePushEnabled(): Promise<void> {
    const current = this.ctx.client();
    const next = this.pushEnabledDraft();
    if (!current || current.pushEnabled === next) return;

    this.pushSaving.set(true);
    this.pushError.set(null);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { pushEnabled: next });
      this.ctx.applyClient(updated);
      this.toasts.success(updated.pushEnabled ? $localize`Browser push enabled for this organisation.` : $localize`Browser push disabled for this organisation.`);
    } catch (err) {
      this.pushEnabledDraft.set(current.pushEnabled);
      this.pushError.set(extractAccountSettingsError(err));
    } finally {
      this.pushSaving.set(false);
    }
  }

  async saveSmtp(): Promise<void> {
    if (!this.ctx.isSelfHosted()) return;
    const smtpConfig = this.buildSmtpConfig();
    if (!smtpConfig) return;
    this.smtpError.set(null);
    this.smtpSaving.set(true);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { smtpConfig });
      this.ctx.applyClient(updated);
      this.toasts.success($localize`SMTP settings saved.`);
    } catch (err) {
      this.smtpError.set(extractAccountSettingsError(err));
    } finally {
      this.smtpSaving.set(false);
    }
  }

  async resetSmtpToEnv(): Promise<void> {
    if (!this.ctx.isSelfHosted()) return;
    this.smtpError.set(null);
    this.smtpSaving.set(true);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { smtpConfig: null });
      this.ctx.applyClient(updated);
      this.toasts.success(updated.smtpConfigSource === "env" ? $localize`Using Docker environment SMTP settings.` : $localize`SMTP settings cleared.`);
    } catch (err) {
      this.smtpError.set(extractAccountSettingsError(err));
    } finally {
      this.smtpSaving.set(false);
    }
  }

  async testSmtp(): Promise<void> {
    if (!this.ctx.isSelfHosted()) return;
    const smtpConfig = this.smtpFromEnv() ? null : this.buildSmtpConfig("test");
    if (!this.smtpFromEnv() && !smtpConfig) return;
    const to = this.smtpTestTo().trim();
    if (!to) {
      this.smtpTestError.set($localize`Test recipient is required.`);
      return;
    }
    this.smtpTestError.set(null);
    this.smtpTesting.set(true);
    try {
      await this.api.post("/clients/me/smtp/test", smtpConfig ? { smtpConfig, to } : { to });
      this.toasts.success($localize`Test email sent to ${to}:email:.`, "mail-check");
    } catch (err) {
      this.smtpTestError.set(extractAccountSettingsError(err));
    } finally {
      this.smtpTesting.set(false);
    }
  }

  toggleSmtpTestPopover(): void {
    if (this.smtpTesting()) return;
    this.smtpTestOpen.update((open) => !open);
    if (!this.smtpTestTo()) this.smtpTestTo.set(this.ctx.user()?.email ?? "");
    this.smtpTestError.set(null);
  }

  private buildSmtpConfig(errorTarget: "settings" | "test" = "settings"): SmtpConfig | null {
    const host = this.smtpHost().trim();
    const port = Number(this.smtpPort());
    const username = this.smtpUsername().trim();
    const password = this.smtpPassword();
    const fromEmail = this.smtpFromEmail().trim();
    const fromName = this.smtpFromName().trim();
    if (!host || !port || !fromEmail) {
      this.setSmtpError(errorTarget, $localize`Host, port, and from email are required.`);
      return null;
    }
    if ((username || this.smtpUsernameIsSaved()) && !password && !this.smtpPasswordIsSaved()) {
      this.setSmtpError(errorTarget, $localize`SMTP password is required when a username is set.`);
      return null;
    }
    return {
      host,
      port,
      security: this.smtpSecurity(),
      ...(username || this.smtpUsernameIsSaved() ? { username: username || "***" } : {}),
      ...(password || this.smtpPasswordIsSaved() ? { password: password || "***" } : {}),
      fromEmail,
      ...(fromName ? { fromName } : {}),
    };
  }

  private setSmtpError(target: "settings" | "test", message: string): void {
    if (target === "test") this.smtpTestError.set(message);
    else this.smtpError.set(message);
  }
}
