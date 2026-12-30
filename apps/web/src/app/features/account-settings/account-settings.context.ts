import type { OnDestroy } from "@angular/core";
import { Injectable, computed, effect, inject, signal, untracked } from "@angular/core";
import { Router } from "@angular/router";
import type { BillingInfoResponse, PublicClientResponse } from "@kanera/shared/dto";
import type { ServerToClientEvents } from "@kanera/shared/events";
import { ApiClient } from "../../core/api/api.client";
import { extractErrorMessage as extractApiError } from "../../core/api/api-error.util";
import { AuthService } from "../../core/auth/auth.service";
import { BrowserPushService } from "../../core/notifications/browser-push.service";
import { SocketService } from "../../core/realtime/socket.service";

// Two groups: the signed-in person's own settings, then organisation settings for owners and admins.
// "org" is the organisation's General tab; its path predates the split and is linked from emails.
const ACCOUNT_TABS = ["profile", "account-security", "preferences", "notifications", "api-keys"] as const;
const ORG_TABS = ["org", "users", "security", "board-templates", "integrations", "storage", "account-plan"] as const;
export type AccountSettingsTab = (typeof ACCOUNT_TABS)[number] | (typeof ORG_TABS)[number];
export const ALL_ACCOUNT_SETTINGS_TABS: readonly string[] = [...ACCOUNT_TABS, ...ORG_TABS];

export type BillingPortalIntent = "home" | "invoices" | "cancel_subscription" | "payment_method";

export type GitHubAppInstallationRow = {
  id: string;
  clientId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  repositories: { owner: string; name: string; fullName: string; private: boolean }[];
  createdAt: string | Date;
  updatedAt: string | Date;
};

export type GitHubAppConfig = {
  configured: boolean;
  installUrl: string | null;
  appSlug: string | null;
  source: "env" | "manifest" | null;
  pendingInstallation?: boolean;
};

export interface OrgRealtimeListener {
  onProfileUpdated?: (payload: Parameters<ServerToClientEvents["user:profile:updated"]>[0]) => void;
  onUserAdded?: () => void;
  onUserRoleChanged?: () => void;
  onUserRemoved?: () => void;
  onInviteCreated?: (invite: Parameters<ServerToClientEvents["client:invite:created"]>[0]) => void;
  onInviteRevoked?: (payload: Parameters<ServerToClientEvents["client:invite:revoked"]>[0]) => void;
}

export function extractAccountSettingsError(err: unknown): string {
  return extractApiError(err, { includeStatusFallback: true });
}

/**
 * Route-scoped shared state for `/settings/*`.
 * Provided on `AccountSettingsPage` so every lazy child tab reads the same organisation, billing,
 * session, one-time secret, and realtime signals without pulling any other tab's code into its bundle.
 */
@Injectable()
export class AccountSettingsContext implements OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly sockets = inject(SocketService);
  readonly browserPush = inject(BrowserPushService);

  private detachOrgSocket: (() => void) | null = null;
  private readonly orgRealtimeListeners = new Set<OrgRealtimeListener>();

  readonly user = this.auth.user;
  // Renewed credentials replace the user object. Reload settings only for a different account
  // or organisation so returning to an idle tab cannot overwrite unsaved drafts.
  readonly settingsScope = computed(() => {
    const user = this.user();
    return user ? `${user.id}:${user.activeClientId ?? user.clientId}` : null;
  });

  readonly isClientAdmin = this.auth.isOrgAdmin;
  readonly isOrgOwner = this.auth.isOrgOwner;
  readonly personalNotificationChannelsAllowed = this.auth.webhooksAllowed;

  readonly selectedTab = signal<AccountSettingsTab>("profile");
  readonly billingQuery = signal<string | undefined>(undefined);

  readonly client = signal<PublicClientResponse | null>(null);
  readonly billingInfo = signal<BillingInfoResponse | null>(null);
  readonly orgError = signal<string | null>(null);
  readonly proPricing = signal<{ monthlyCents: number; annualCents: number } | null>(null);
  readonly billingInterval = signal<"monthly" | "annual">("monthly");

  // One-time revealed secrets and freshly created invite links live on the route-scoped context so
  // switching tabs inside Settings does not discard values the user can never retrieve again.
  readonly revealedPersonalKeySecret = signal<string | null>(null);
  readonly generatedWebhookSecret = signal<string | null>(null);
  readonly createdInviteUrl = signal<string | null>(null);
  readonly inviteCopied = signal(false);

  readonly githubAppConfig = signal<GitHubAppConfig | null>(null);
  readonly githubInstallation = signal<GitHubAppInstallationRow | null>(null);
  readonly githubError = signal<string | null>(null);
  readonly githubCompleting = signal(false);

  readonly isHosted = computed(() => (this.client()?.deploymentMode ?? this.user()?.deploymentMode) === "hosted");
  // Owners get the lifecycle sweep; admins can get the abandoned-checkout follow-up after starting a
  // checkout, so both need the switch the email's footer points to.
  readonly lifecycleEmailAvailable = computed(() => this.isHosted() && this.auth.isOrgAdmin());
  readonly isSelfHosted = computed(() => (this.client()?.deploymentMode ?? this.user()?.deploymentMode) === "self_hosted");
  readonly planTier = computed(() => this.auth.entitlements()?.tier ?? null);
  // Hosted deployments own push and SMTP, so their Integrations tab exists only for the GitHub App.
  readonly integrationsAvailable = computed(() => this.isSelfHosted() || !!this.githubAppConfig()?.configured);

  readonly trialEndsAt = computed(() => {
    const iso = this.auth.entitlements()?.trialEndsAt ?? null;
    return iso ? new Date(iso) : null;
  });
  readonly trialDaysLeft = computed(() => {
    const end = this.trialEndsAt();
    if (!end) return 0;
    return Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86_400_000));
  });

  readonly freePlanMaxBoards = computed(() => this.client()?.freePlanLimits?.maxBoards ?? this.auth.entitlements()?.maxBoards ?? 3);
  readonly freePlanMaxOrgMembers = computed(() => this.client()?.freePlanLimits?.maxOrgMembers ?? this.auth.entitlements()?.maxOrgMembers ?? 5);
  readonly freePlanMaxEnabledAutomations = computed(() => this.client()?.freePlanLimits?.maxEnabledAutomations ?? this.auth.entitlements()?.maxEnabledAutomations ?? 3);
  readonly freePlanMaxRepeatingCards = computed(() => this.client()?.freePlanLimits?.maxRepeatingCards ?? this.auth.entitlements()?.maxRepeatingCards ?? 3);
  readonly freePlanMaxAutomationExecutionsPerMonth = computed(() => this.client()?.freePlanLimits?.maxAutomationExecutionsPerMonth ?? this.auth.entitlements()?.maxAutomationExecutionsPerMonth ?? 100);

  // Seats currently occupied (members + paid guest seats).
  readonly usedSeats = computed(() => this.billingInfo()?.usedSeats ?? this.billingInfo()?.seatCount ?? 1);
  // Effective allowance from /billing/me. For paid it is purchased capacity; for Free it is the member
  // cap; for Trial it mirrors current usage because trials are unlimited until checkout.
  readonly purchasedSeats = computed(() => this.billingInfo()?.seatLimit ?? 1);
  readonly availableSeats = computed(() => Math.max(0, this.purchasedSeats() - this.usedSeats()));

  private lastScope: string | null = null;

  constructor() {
    effect(() => {
      if (this.billingQuery() === "annual") this.billingInterval.set("annual");
    });
    // Clear session-scoped one-time secrets when the signed-in account or active organisation changes,
    // and keep org membership / profile realtime updates active across every settings tab.
    effect(() => {
      const scope = this.settingsScope();
      const admin = this.isClientAdmin();
      untracked(() => {
        if (this.lastScope !== null && scope !== this.lastScope) {
          this.revealedPersonalKeySecret.set(null);
          this.generatedWebhookSecret.set(null);
          this.createdInviteUrl.set(null);
          this.inviteCopied.set(false);
        }
        this.lastScope = scope;
        if (scope && admin) {
          this.attachOrgSocket();
        } else {
          this.detachOrgSocket?.();
        }
      });
    });
  }

  ngOnDestroy(): void {
    this.detachOrgSocket?.();
    this.orgRealtimeListeners.clear();
  }

  init(): void {
    if (this.isClientAdmin()) {
      void this.loadClient();
      this.attachOrgSocket();
    }
    void this.browserPush.initialise();
  }

  registerOrgRealtimeListener(listener: OrgRealtimeListener): () => void {
    this.orgRealtimeListeners.add(listener);
    return () => this.orgRealtimeListeners.delete(listener);
  }

  private attachOrgSocket(): void {
    if (this.detachOrgSocket) return;
    const socket = this.sockets.connect();
    const handlers: Partial<ServerToClientEvents> = {
      "user:profile:updated": (payload) => {
        if (payload.userId === this.user()?.id) {
          this.auth.updateUser((user) => ({ ...user, displayName: payload.displayName, avatarUrl: payload.avatarUrl }));
        }
        for (const listener of this.orgRealtimeListeners) listener.onProfileUpdated?.(payload);
      },
      "client:user:added": () => {
        if (this.isHosted()) void this.loadBillingInfo();
        for (const listener of this.orgRealtimeListeners) listener.onUserAdded?.();
      },
      "client:user:role-changed": () => {
        for (const listener of this.orgRealtimeListeners) listener.onUserRoleChanged?.();
      },
      "client:user:removed": () => {
        if (this.isHosted()) void this.loadBillingInfo();
        for (const listener of this.orgRealtimeListeners) listener.onUserRemoved?.();
      },
      "client:invite:created": (invite) => {
        for (const listener of this.orgRealtimeListeners) listener.onInviteCreated?.(invite);
      },
      "client:invite:revoked": (payload) => {
        for (const listener of this.orgRealtimeListeners) listener.onInviteRevoked?.(payload);
      },
    };
    for (const [event, handler] of Object.entries(handlers)) {
      socket.on(event as keyof ServerToClientEvents, handler as never);
    }
    this.detachOrgSocket = () => {
      for (const [event, handler] of Object.entries(handlers)) {
        socket.off(event as keyof ServerToClientEvents, handler as never);
      }
      this.detachOrgSocket = null;
    };
  }

  tabAllowed(tab: AccountSettingsTab): boolean {
    if ((ORG_TABS as readonly string[]).includes(tab) && !this.isClientAdmin()) return false;
    if (tab === "account-plan" && !this.isHosted()) return false;
    return true;
  }

  async loadClient(): Promise<void> {
    try {
      const c = await this.api.get<PublicClientResponse>("/clients/me");
      this.applyClient(c);
      if (c.deploymentMode === "hosted") {
        await this.loadBillingInfo();
      }
      const [githubConfig, githubInstallation] = await Promise.all([
        this.api.get<GitHubAppConfig>("/clients/me/github-app/config"),
        this.api.get<GitHubAppInstallationRow | null>("/clients/me/github-app/installation"),
      ]);
      this.githubAppConfig.set(githubConfig);
      this.githubInstallation.set(githubInstallation);
      await this.completePendingGitHubInstall();
    } catch (err) {
      this.orgError.set(extractAccountSettingsError(err));
    }
  }

  applyClient(c: PublicClientResponse): void {
    this.client.set(c);
    this.proPricing.set(c.proPricing);
  }

  async loadBillingInfo(): Promise<BillingInfoResponse | null> {
    try {
      const billing = await this.api.get<BillingInfoResponse>("/billing/me");
      this.billingInfo.set(billing);
      this.proPricing.set(billing.proPricing);
      // A contextual upgrade deep-link is authoritative for this visit. AccountSettingsPage is
      // reused between child tabs, so the query-bound input can change without ngOnInit rerunning.
      if (this.billingQuery() !== "annual" && billing.billingInterval) {
        this.billingInterval.set(billing.billingInterval);
      }
      return billing;
    } catch (err) {
      this.orgError.set(extractAccountSettingsError(err));
      return null;
    }
  }

  githubInstallHrefFromConfig(config: GitHubAppConfig | null): string | null {
    const url = config?.installUrl;
    if (!url) return null;
    const next = new URL(url);
    next.searchParams.set("state", "org");
    return next.toString();
  }

  continueToGitHubInstall(config: GitHubAppConfig): void {
    const href = this.githubInstallHrefFromConfig(config);
    if (href) window.location.assign(href);
  }

  async completePendingGitHubInstall(): Promise<void> {
    const urlTree = this.router.parseUrl(this.router.url);
    const code = typeof urlTree.queryParams["code"] === "string" ? urlTree.queryParams["code"] : null;
    const installationId = typeof urlTree.queryParams["installation_id"] === "string" ? urlTree.queryParams["installation_id"] : null;
    if ((!code && !installationId) || this.githubCompleting()) return;
    this.githubCompleting.set(true);
    this.githubError.set(null);
    try {
      // GitHub sends `code` on two different redirects: the manifest conversion redirect (code only)
      // and the post-install redirect when the App requests user authorization (code alongside
      // installation_id). Only the former is a manifest code; the latter is an OAuth code the
      // server needs to verify the installation binding.
      if (code && !installationId) {
        const state = typeof urlTree.queryParams["state"] === "string" ? urlTree.queryParams["state"] : undefined;
        const config = await this.api.post<GitHubAppConfig>("/clients/me/github-app/manifest/complete", {
          code,
          state,
        });
        this.githubAppConfig.set(config);
        if (config.installUrl) {
          this.continueToGitHubInstall(config);
          return;
        }
      }
      if (installationId) {
        const installation = await this.api.post<GitHubAppInstallationRow>("/clients/me/github-app/installation", {
          installationId,
          code: code ?? undefined,
        });
        this.githubInstallation.set(installation);
        const config = await this.api.get<GitHubAppConfig>("/clients/me/github-app/config");
        this.githubAppConfig.set(config);
      }
      await this.router.navigateByUrl(
        this.router.createUrlTree(["/settings", this.selectedTab()], {
          queryParams: { tab: "org" },
        }),
        { replaceUrl: true },
      );
    } catch (error) {
      this.githubError.set(extractAccountSettingsError(error));
    } finally {
      this.githubCompleting.set(false);
    }
  }
}
