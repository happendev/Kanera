import { AccountSettingsAccountSecurityPage } from "./account-security/account-security.page";
import { AccountSettingsPreferencesPage } from "./preferences/preferences.page";
import type { OnDestroy, OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked, ViewEncapsulation } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, NavigationEnd, Router, RouterLink } from "@angular/router";
import type { BillingInfoResponse, NotificationSettingsResponse, NotificationSettingType, NotificationWorkspaceRule, PersonalNotificationChannel, PersonalNotificationTestResponse, PublicClientResponse, SeatChangeResponse } from "@kanera/shared/dto";
import type { ServerToClientEvents } from "@kanera/shared/events";
import type { ClientMcpPolicy, SmtpConfig, StorageConfig } from "@kanera/shared/schema";
import type { Locale } from "@kanera/shared/locales";
import { DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS, DEFAULT_INACTIVE_CARDS_DAYS } from "@kanera/shared/workspace-defaults";
import { filter } from "rxjs";
import { buildInfo } from "../../../build-info.generated";
import { AnalyticsService } from "../../core/analytics/analytics.service";
import { ApiClient, ApiError } from "../../core/api/api.client";
import type { AuthUser, OrgRole } from "../../core/auth/auth.service";
import { AuthService } from "../../core/auth/auth.service";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { BrowserPushService } from "../../core/notifications/browser-push.service";
import { MentionSoundService } from "../../core/notifications/mention-sound.service";
import { icu } from "../../core/i18n/icu";
import { appLocale, applyLocale } from "../../core/i18n/locale";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { SocketService } from "../../core/realtime/socket.service";
import { DensityService } from "../../core/theme/density.service";
import { ThemeService, type Accent, type Theme } from "../../core/theme/theme.service";
import { AutosaveTracker } from "../../shared/autosave-tracker";
import { ConfirmService } from "../../shared/confirm.service";
import { PageHeaderComponent } from "../../shared/page-header.component";
import { TabStripDirective } from "../../shared/tab-strip.directive";
import { HoldHeightOnSwitchDirective } from "../../shared/hold-height-on-switch.directive";
import { SeatPaymentService } from "../../shared/seat-payment.service";
import { ToastService } from "../../shared/toast.service";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { AccountSettingsPlanPage } from "./account-plan/account-plan.page";
import { AccountSettingsApiKeysPage } from "./api-keys/api-keys.page";
import { AccountSettingsNotificationsPage } from "./notifications/notifications.page";
import { AccountSettingsIntegrationsPage } from "./integrations/integrations.page";
import { AccountSettingsOrgPage } from "./org/org.page";
import { AccountSettingsProfilePage } from "./profile/profile.page";
import { AccountSettingsSecurityPage } from "./security/security.page";
import { AccountSettingsStoragePage } from "./storage/storage.page";
import { AccountSettingsUsersPage } from "./users/users.page";
import { formatDate, formatDateTime } from "../../shared/date-format";

// Two groups: the signed-in person's own settings, then organisation settings for owners and admins.
// "org" is the organisation's General tab; its path predates the split and is linked from emails.
const ACCOUNT_TABS = ["profile", "account-security", "preferences", "notifications", "api-keys"] as const;
const ORG_TABS = ["org", "users", "security", "integrations", "storage", "account-plan"] as const;
type Tab = (typeof ACCOUNT_TABS)[number] | (typeof ORG_TABS)[number];
const ALL_TABS: readonly string[] = [...ACCOUNT_TABS, ...ORG_TABS];
const WORKSPACE_DEFAULTS_SAVE_DEBOUNCE_MS = 300;

type WorkspaceGrant = { workspaceId: string; workspaceName: string; role: "admin" | "member" };
type BoardGrant = { boardId: string; boardName: string; role: "editor" | "observer" };

interface OrgUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  role: OrgRole;
  createdAt: string;
  // Set when the member was suspended by a plan downgrade; they cannot sign in until the org upgrades.
  suspendedAt: string | null;
  workspaces: WorkspaceGrant[];
}

const ORG_ROLE_LABELS: Record<OrgRole, string> = {
  owner: $localize`:Organisation role:Owner`,
  admin: $localize`:Organisation role:Admin`,
  member: $localize`:Organisation role:Member`,
};

const ORG_ROLE_RANK: Record<OrgRole, number> = {
  owner: 0,
  admin: 1,
  member: 2,
};

interface OrgGuestSeat {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  userClientId: string;
  createdAt: string;
  boards: Array<{
    boardId: string;
    boardName: string;
    workspaceId: string;
    workspaceName: string;
    role: "editor" | "observer";
  }>;
}

interface ArchivedWorkspace {
  id: string;
  name: string;
  archivedAt: string;
}

interface OrgInvite {
  id: string;
  email: string | null;
  orgRole: OrgRole;
  expiresAt: string | null;
  createdAt: string;
  createdById: string;
  workspaces: WorkspaceGrant[];
  boards?: BoardGrant[];
  url?: string;
}

interface InviteWorkspaceSelection {
  workspaceId: string;
  workspaceName: string;
  selected: boolean;
  role: "admin" | "member";
}

interface InviteBoardSelection {
  boardId: string;
  boardName: string;
  // Null for standalone boards, whose hidden workspace is never shown to people.
  workspaceName: string | null;
  selected: boolean;
  role: "editor" | "observer";
}

type BillingPortalIntent = "home" | "invoices" | "cancel_subscription" | "payment_method";
type BillingSeatErrorBody = { code?: string; message?: string; portalIntent?: BillingPortalIntent };
type SeatNotice = { kind: "info" | "success" | "warning" | "error"; message: string; action?: "refresh_status" | "refresh_capacity" | "payment_method" };

type GitHubAppInstallationRow = {
  id: string;
  clientId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  repositories: { owner: string; name: string; fullName: string; private: boolean }[];
  createdAt: string | Date;
  updatedAt: string | Date;
};

type GitHubAppConfig = {
  configured: boolean;
  installUrl: string | null;
  appSlug: string | null;
  source: "env" | "manifest" | null;
  pendingInstallation?: boolean;
};

type GitHubManifestResponse = {
  actionUrl: string;
  manifest: string;
  state: string;
};

type AuthConfigResponse = {
  emailVerificationEnabled: boolean;
};

const NOTIFICATION_ROWS: { key: NotificationSettingType; label: string }[] = [
  { key: "cardAssigned", label: $localize`:Notification type:Card assigned` },
  { key: "cardCommentAdded", label: $localize`:Notification type:Card comment added` },
  { key: "commentMentioned", label: $localize`:Notification type:Tagged in a comment` },
  { key: "cardDueDateChanged", label: $localize`:Notification type:Card due date changed` },
  { key: "cardOverdue", label: $localize`:Notification type:Card overdue` },
  { key: "cardReminder", label: $localize`:Notification type:Your card reminders` },
  { key: "reactionAdded", label: $localize`:Notification type; someone gave your comment or uploaded file a thumbs-up:Thumbs-up on your comment or file` },
  { key: "cardDependency", label: $localize`:Notification type - a card you watch became blocked by another card or started blocking one, or a card assigned to you or that you watch lost its last blocker:Card blocked, blocking or ready to start` },
];

interface NotificationBoardOption {
  id: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "standard" | "board";
  clientId: string;
  clientName: string;
}

interface NotificationWorkspaceGroup {
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "standard" | "board";
  clientId: string;
  clientName: string;
  customized: boolean;
}

type WorkspaceNotificationChannel = keyof NotificationSettingsResponse["types"]["cardAssigned"];

const WORKSPACE_NOTIFICATION_CHANNELS = [
  { key: "email", label: $localize`:Notification channel name:Email`, icon: "mail" },
  { key: "push", label: $localize`:Notification channel name (browser push notifications):Push`, icon: "bell" },
  { key: "ntfy", label: "ntfy", icon: "broadcast" },
  { key: "gotify", label: "Gotify", icon: "device-mobile-message" },
  { key: "webhook", label: $localize`:Notification channel name:Webhook`, icon: "webhook" },
] as const satisfies ReadonlyArray<{
  key: WorkspaceNotificationChannel;
  label: string;
  icon: string;
}>;

const OPENING_GITHUB_TEXT = $localize`:Shown in the pop-up window while it redirects to GitHub:Opening GitHub...`;
const ACCOUNT_DEFAULTS_LABEL = $localize`:Workspace notification rule status — follows the account-wide settings:Account defaults`;

function formatBuildDate(value: string) {
  return formatDateTime(value, "medium") || value;
}

/** Display name of a personal notification channel. ntfy and Gotify are product names. */
function personalChannelLabel(channel: PersonalNotificationChannel): string {
  return channel === "ntfy" ? "ntfy" : channel === "gotify" ? "Gotify" : $localize`:Notification channel name:Webhook`;
}

function formatCents(value: number): string {
  const dollars = value / 100;
  // Prices are always charged in USD; only the number formatting follows the interface language.
  return new Intl.NumberFormat(appLocale(), {
    style: "currency",
    currency: "USD",
    // narrowSymbol renders "$" rather than the locale-dependent "US$" some locales use for USD.
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: Number.isInteger(dollars) ? 0 : 2,
  }).format(dollars);
}

@Component({
  selector: "k-account-settings",
  standalone: true,
  imports: [AccountSettingsAccountSecurityPage, AccountSettingsPreferencesPage, PageHeaderComponent, RouterLink, TabStripDirective, HoldHeightOnSwitchDirective, AccountSettingsProfilePage, AccountSettingsNotificationsPage, AccountSettingsApiKeysPage, AccountSettingsUsersPage, AccountSettingsOrgPage, AccountSettingsSecurityPage, AccountSettingsIntegrationsPage, AccountSettingsStoragePage, AccountSettingsPlanPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  templateUrl: "./account-settings.page.html",
  styleUrl: "./account-settings.page.scss",
})
export class AccountSettingsPage implements OnInit, OnDestroy {
  readonly billing = input<string | undefined>();
  private readonly api = inject(ApiClient);
  private readonly analytics = inject(AnalyticsService);
  private readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);
  private readonly offlineCache = inject(OfflineCacheService);
  private readonly seatPayment = inject(SeatPaymentService);
  private readonly upgradePrompt = inject(UpgradePromptService);
  readonly browserPush = inject(BrowserPushService);
  readonly mentionSound = inject(MentionSoundService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly sockets = inject(SocketService);
  readonly theme = inject(ThemeService);
  // Theme-scoped, not the full vocabulary: the Blue/Green slot shows only the one this theme offers.
  readonly accentOptions = this.theme.accentOptions;
  /** Name of the selected accent, spelled out once beside the row of dots. */
  readonly accentLabel = computed(() => this.accentOptions().find((option) => option.value === this.theme.accent())?.label ?? "");
  readonly density = inject(DensityService);
  private detachSocket: (() => void) | null = null;

  private readonly routeTab = signal<string | undefined>(undefined);

  readonly user = this.auth.user;
  // Renewed credentials replace the user object. Reload settings only for a different account
  // or organisation so returning to an idle tab cannot overwrite unsaved notification drafts.
  private readonly settingsScope = computed(() => {
    const user = this.user();
    return user ? `${user.id}:${user.activeClientId ?? user.clientId}` : null;
  });
  readonly isClientAdmin = this.auth.isOrgAdmin;
  readonly isOrgOwner = this.auth.isOrgOwner;
  readonly personalNotificationChannelsAllowed = this.auth.webhooksAllowed;
  readonly buildVersion = buildInfo.version;
  readonly buildBuiltAt = formatBuildDate(buildInfo.builtAt);

  readonly selectedTab = signal<Tab>("profile");
  readonly notificationRows = NOTIFICATION_ROWS;

  // Users tab
  readonly orgUsers = signal<OrgUser[]>([]);
  readonly orgGuestSeats = signal<OrgGuestSeat[]>([]);
  readonly orgGuestSeatRows = computed(() =>
    this.orgGuestSeats().map((guest) => ({
      ...guest,
      workspaces: Array.from(
        new Map(guest.boards.map((board) => [board.workspaceId, board.workspaceName])).entries(),
        ([workspaceId, workspaceName]) => ({ workspaceId, workspaceName }),
      ),
    })),
  );
  readonly orgUserSearch = signal("");
  readonly filteredOrgUsers = computed(() => {
    const q = this.orgUserSearch().trim().toLowerCase();
    const users = q
      ? this.orgUsers().filter(
        (u) => u.displayName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q),
      )
      : this.orgUsers();
    return [...users].sort(
      (a, b) => ORG_ROLE_RANK[a.role] - ORG_ROLE_RANK[b.role]
        || a.displayName.localeCompare(b.displayName, appLocale(), { sensitivity: "base" }),
    );
  });
  readonly orgInvites = signal<OrgInvite[]>([]);
  readonly orgUsersError = signal<string | null>(null);
  // Workspaces a plan downgrade archived. Hidden everywhere else; shown read-only here so admins can
  // see why they vanished. Restored automatically when the org upgrades, so there is no manual action.
  readonly archivedWorkspaces = signal<ArchivedWorkspace[]>([]);
  // Members suspended by a downgrade are surfaced with a badge and excluded from the active count.
  readonly suspendedMemberCount = computed(() => this.orgUsers().filter((u) => u.suspendedAt).length);
  // Free-tier hosted orgs cap the number of people. Gates the invite form; API still enforces.
  // Counts active members only, matching the server (pending invites and suspended members don't reserve slots).
  readonly memberLimitReached = computed(() => {
    if (!this.isHosted()) return false;
    const max = this.auth.maxOrgMembers();
    return max !== null && this.orgUsers().filter((u) => !u.suspendedAt).length >= max;
  });
  readonly inviteOrgRole = signal<"member" | "admin">("member");
  readonly inviteExpiresInDays = signal<number | null>(7);
  /** Optional: when filled, the API also emails the invite link to this address. */
  readonly inviteEmail = signal("");
  /** The address the last created invite was emailed to, for the confirmation under the form. */
  readonly inviteSentTo = signal<string | null>(null);
  readonly inviteWorkspaces = signal<InviteWorkspaceSelection[]>([]);
  // Workspace membership alone opens no board, so the invite can also name the boards the person
  // will work on. Admin invites skip this: organisation admins already open every board.
  readonly inviteBoards = signal<InviteBoardSelection[]>([]);
  readonly createdInviteUrl = signal<string | null>(null);
  readonly inviteCopied = signal(false);
  readonly inviteBusy = signal(false);
  readonly inviteError = signal<string | null>(null);
  // Per-row copy confirmation for the pending-invite list. The raw token only exists client-side for
  // invites created in this session, so the copy affordance is per-invite rather than page-wide.
  readonly inviteCopiedId = signal<string | null>(null);

  // Profile
  readonly displayName = signal("");
  /** The display name saves on blur/Enter; the chip fed by this is the only confirmation. */
  readonly nameAutosave = new AutosaveTracker(inject(DestroyRef));
  readonly nameError = signal<string | null>(null);
  readonly cardKeysSaving = signal(false);
  readonly cardKeysError = signal<string | null>(null);
  readonly scratchpadVisibilitySaving = signal(false);
  // What this page is rendering in; the account value can only differ for a moment before reload.
  readonly activeLocale = appLocale();
  readonly localeSaving = signal(false);
  readonly localeError = signal<string | null>(null);
  readonly scratchpadVisibilityError = signal<string | null>(null);

  readonly email = signal("");
  readonly emailVerificationEnabled = signal(false);
  readonly emailSaving = signal(false);
  readonly emailError = signal<string | null>(null);
  // Email changes are verified: "idle" shows the address field; after a code is sent we
  // switch to "code" to collect it. The change only applies once the code is confirmed.
  readonly emailStep = signal<"idle" | "code">("idle");
  readonly emailCode = signal("");

  // Notifications
  readonly notificationSettings = signal<NotificationSettingsResponse | null>(null);
  readonly notificationSettingsLoading = signal(false);
  readonly notificationSettingsSaving = signal(false);
  readonly pushOptInAttempted = signal(false);
  readonly notificationSettingsError = signal<string | null>(null);
  /** Toggles on the notifications tab save on change; the chip fed by this is their only confirmation. */
  readonly notificationAutosave = new AutosaveTracker(inject(DestroyRef));
  readonly personalChannelBusy = signal<PersonalNotificationChannel | null>(null);
  readonly ntfyServerUrl = signal("");
  readonly ntfyTopic = signal("");
  readonly ntfyToken = signal("");
  readonly gotifyServerUrl = signal("");
  readonly gotifyToken = signal("");
  readonly personalWebhookUrl = signal("");
  readonly generatedWebhookSecret = signal<string | null>(null);
  readonly notificationBoards = signal<NotificationBoardOption[]>([]);
  readonly workspaceRuleDrafts = signal(new Map<string, NotificationWorkspaceRule>());
  readonly workspaceRuleSaving = signal<string | null>(null);
  /** Every matrix or pause change in the rule editor persists immediately; this chip sits in the editor heading. */
  readonly workspaceRuleAutosave = new AutosaveTracker(inject(DestroyRef));
  // Checkboxes stay enabled while a rule save is in flight so a burst of clicks is not dropped. A
  // change that lands mid-save is queued here and the whole draft is re-sent once the current PUT
  // settles, so the server always ends on the latest matrix.
  private readonly workspaceRuleSaveQueued = new Set<string>();
  readonly workspaceRuleEditorId = signal<string | null>(null);
  readonly workspaceRulePickerOpen = signal(false);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly unsavedSettingsSource = Symbol("account-settings");
  /**
   * Settings autosave by default, so the only edits that can be lost are a display name typed but
   * not yet blurred and personal-channel connection details, which keep an explicit Save because a
   * half-typed URL or token must not be sent to the server. Both feed the shared unsaved-work
   * service so route changes and tab closes prompt while they are pending.
   */
  private readonly settingsDraftDirty = computed(() => {
    const user = this.user();
    const nameDirty = Boolean(user) && this.displayName().trim() !== "" && this.displayName().trim() !== user?.displayName;
    const channels = this.notificationSettings()?.personalChannels;
    const channelDirty = Boolean(channels) && (
      this.ntfyServerUrl().trim() !== (channels?.ntfy.serverUrl ?? "")
      || this.ntfyTopic().trim() !== (channels?.ntfy.topic ?? "")
      || this.ntfyToken() !== ""
      || this.gotifyServerUrl().trim() !== (channels?.gotify.serverUrl ?? "")
      || this.gotifyToken() !== ""
      || this.personalWebhookUrl().trim() !== (channels?.webhook.url ?? "")
    );
    return nameDirty || channelDirty;
  });
  private readonly syncUnsavedSettings = effect((onCleanup) => {
    this.unsavedWork.setDirty(this.unsavedSettingsSource, this.settingsDraftDirty());
    onCleanup(() => this.unsavedWork.setDirty(this.unsavedSettingsSource, false));
  });
  readonly availableWorkspaceNotificationChannels = computed(() => WORKSPACE_NOTIFICATION_CHANNELS.filter((channel) => this.workspaceChannelGloballyAvailable(channel.key)));
  readonly notificationWorkspaceGroups = computed<NotificationWorkspaceGroup[]>(() => {
    const settings = this.notificationSettings();
    const customizedIds = new Set(settings?.workspaceRules.map((rule) => rule.workspaceId) ?? []);
    const groups = new Map<string, NotificationWorkspaceGroup>();
    for (const board of this.notificationBoards()) {
      let group = groups.get(board.workspaceId);
      if (!group) {
        group = {
          workspaceId: board.workspaceId,
          workspaceName: board.workspaceKind === "board" ? board.name : board.workspaceName,
          workspaceKind: board.workspaceKind,
          clientId: board.clientId,
          clientName: board.clientName,
          customized: customizedIds.has(board.workspaceId),
        };
        groups.set(board.workspaceId, group);
      }
    }
    return Array.from(groups.values());
  });
  readonly customizedWorkspaceRuleGroups = computed(() => this.notificationWorkspaceGroups().filter((group) => group.customized && group.workspaceKind === "standard"));
  readonly customizedStandaloneRuleGroups = computed(() => this.notificationWorkspaceGroups().filter((group) => group.customized && group.workspaceKind === "board"));
  readonly inheritedWorkspaceRuleGroups = computed(() => this.notificationWorkspaceGroups().filter((group) => !group.customized));
  readonly workspaceRuleEditorGroup = computed(() => {
    const workspaceId = this.workspaceRuleEditorId();
    return workspaceId ? this.notificationWorkspaceGroups().find((group) => group.workspaceId === workspaceId) ?? null : null;
  });
  readonly pushToggleDisabled = computed(() => {
    const settings = this.notificationSettings();
    if (!settings) return true;
    if (this.notificationSettingsSaving() || !settings.push.enabled) return true;
    if (settings.pushEnabled) return false;
    return this.browserPush.loading() || this.browserPush.busy() || this.browserPush.unsupportedReason() !== null || this.browserPush.permission() === "denied";
  });
  readonly pushToggleHelp = computed(() => {
    const settings = this.notificationSettings();
    if (!settings) return "";
    if (settings.push.status === "org-disabled") return $localize`Push notifications are turned off for this organisation.`;
    if (settings.push.status === "system-disabled") return $localize`Push notifications are not configured for this Kanera deployment yet.`;
    if (settings.pushEnabled || this.pushOptInAttempted() || this.pushToggleDisabled()) return this.browserPush.statusMessage();
    return $localize`Turn on push to receive selected notifications in this browser.`;
  });
  readonly pushStatusTitle = computed(() => `${this.browserPush.statusBadge()} - ${this.browserPush.permissionLabel()}`);

  // Org
  readonly client = signal<PublicClientResponse | null>(null);
  readonly organisationDeleteBusy = signal(false);
  readonly organisationDeleteError = signal<string | null>(null);
  readonly requireMfaDraft = signal(false);
  readonly requireMfaSaving = signal(false);
  readonly requireMfaError = signal<string | null>(null);
  readonly inProgressEnabledDraft = signal(true);
  readonly inProgressEnabledSaving = signal(false);
  readonly inProgressEnabledError = signal<string | null>(null);
  readonly dependenciesEnabledDraft = signal(true);
  readonly timelineEnabledDraft = signal(true);
  readonly planningFeatureSaving = signal(false);
  readonly planningFeatureError = signal<string | null>(null);
  // Hosted-only organisation cap on AI agent (MCP) credentials; the API enforces it per resource.
  readonly mcpPolicyDraft = signal<ClientMcpPolicy>("write");
  readonly mcpPolicySaving = signal(false);
  readonly mcpPolicyError = signal<string | null>(null);
  readonly billingInfo = signal<BillingInfoResponse | null>(null);
  readonly isHosted = computed(() => (this.client()?.deploymentMode ?? this.user()?.deploymentMode) === "hosted");
  // Lifecycle emails are a hosted-only sweep addressed to organisation owners, so the opt-out is
  // shown only to the people who can receive them.
  // Owners get the lifecycle sweep; admins can get the abandoned-checkout follow-up after starting a
  // checkout, so both need the switch the email's footer points to.
  readonly lifecycleEmailAvailable = computed(() => this.isHosted() && this.auth.isOrgAdmin());
  readonly isSelfHosted = computed(() => (this.client()?.deploymentMode ?? this.user()?.deploymentMode) === "self_hosted");
  // Plan/trial state for the hosted-mode Account section. Derived from the org-wide entitlements on
  // /me; the actual purchase + upgrade flow will live in this section later.
  readonly planTier = computed(() => this.auth.entitlements()?.tier ?? null);
  // Hosted deployments own push and SMTP, so their Integrations tab exists only for the GitHub App.
  readonly integrationsAvailable = computed(() => this.isSelfHosted() || !!this.githubAppConfig()?.configured);
  readonly planLabel = computed(() => {
    switch (this.planTier()) {
      case "trial": return $localize`:Plan name:Pro trial`;
      case "paid": return $localize`:Plan name:Pro`;
      case "free": return $localize`:Plan name:Kanera Free`;
      default: return "—";
    }
  });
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
  readonly freePlanMaxAutomationExecutionsPerMonth = computed(() => this.client()?.freePlanLimits?.maxAutomationExecutionsPerMonth ?? this.auth.entitlements()?.maxAutomationExecutionsPerMonth ?? 100);
  readonly proPricing = signal<{ monthlyCents: number; annualCents: number } | null>(null);
  readonly billingInterval = signal<"monthly" | "annual">("monthly");
  readonly upgradeBusy = signal(false);
  readonly upgradeError = signal<string | null>(null);
  readonly billingPortalBusy = signal<BillingPortalIntent | null>(null);
  readonly cancelError = signal<string | null>(null);
  // annualCents is a per-seat yearly total, so the suffix has to follow the selected interval rather
  // than always reading "/mo".
  readonly selectedProPriceLabel = computed(() => {
    const pricing = this.proPricing();
    if (!pricing) return $localize`:Shown instead of a price:Contact us`;
    return this.billingInterval() === "annual"
      ? $localize`:Price per user per year:${formatCents(pricing.annualCents)}:price:/user/yr`
      : $localize`:Price per user per month:${formatCents(pricing.monthlyCents)}:price:/user/mo`;
  });
  // Seats currently occupied (members + paid guest seats).
  readonly usedSeats = computed(() => this.billingInfo()?.usedSeats ?? this.billingInfo()?.seatCount ?? 1);
  // Effective allowance from /billing/me. For paid it is purchased capacity; for Free it is the member
  // cap; for Trial it mirrors current usage because trials are unlimited until checkout.
  readonly purchasedSeats = computed(() => this.billingInfo()?.seatLimit ?? 1);
  readonly availableSeats = computed(() => Math.max(0, this.purchasedSeats() - this.usedSeats()));
  // How many seats the admin wants to buy / provision. Initialised from the current pool on load.
  readonly desiredSeats = signal(1);
  readonly seatBusy = signal(false);
  readonly seatError = signal<string | null>(null);
  readonly seatNotice = signal<SeatNotice | null>(null);
  readonly seatPaymentActionRequired = signal(false);
  // Cost projections track the desired (to-be-purchased) capacity, since that is what Stripe bills.
  readonly checkoutTotalLabel = computed(() => {
    const pricing = this.proPricing();
    if (!pricing) return $localize`:Shown instead of a price:Contact us`;
    const seats = this.desiredSeats();
    if (this.billingInterval() === "annual") {
      return $localize`:Checkout total for annual billing:${formatCents(pricing.annualCents * seats)}:price: billed yearly`;
    }
    return $localize`:Checkout total for monthly billing:${formatCents(pricing.monthlyCents * seats)}:price:/mo total`;
  });
  readonly checkoutSeatLabel = computed(() => {
    const seats = this.desiredSeats();
    return icu($localize`:Number of paid seats:{count, plural, one {# seat} other {# seats}}`, { count: seats });
  });
  readonly checkoutAnnualTotalLabel = computed(() => {
    const pricing = this.proPricing();
    if (!pricing) return "";
    // Rounded because a yearly total need not divide evenly into 12 months.
    return $localize`:Annual price expressed per month:${formatCents(Math.round(pricing.annualCents / 12))}:price:/user/mo equivalent`;
  });
  readonly proSeatPriceLabel = computed(() => {
    const pricing = this.proPricing();
    return pricing ? $localize`:Price per user per month:${formatCents(pricing.monthlyCents)}:price:/user/mo` : $localize`:Fallback inside a sentence when the price is unknown:the Pro seat price`;
  });
  readonly monthlyBillingLabel = computed(() => {
    const monthlyCents = this.proPricing()?.monthlyCents;
    return monthlyCents === undefined ? $localize`Monthly billing` : $localize`:Monthly billing option price:${formatCents(monthlyCents)}:price:/user/month`;
  });
  readonly annualBillingLabel = computed(() => {
    const annualCents = this.proPricing()?.annualCents;
    return annualCents === undefined ? "" : $localize`:Annual billing option price:${formatCents(annualCents)}:price:/user billed yearly`;
  });
  readonly annualSavingsLabel = computed(() => {
    const pricing = this.proPricing();
    if (!pricing) return "";
    const monthlyYearlyCents = pricing.monthlyCents * 12;
    const savingsCents = monthlyYearlyCents - pricing.annualCents;
    if (savingsCents <= 0 || monthlyYearlyCents <= 0) return "";
    const percent = Math.round((savingsCents / monthlyYearlyCents) * 100);
    return $localize`:Annual billing savings:Save ${percent}:percent:% (${formatCents(savingsCents)}:price:/user/year)`;
  });
  readonly orgName = signal("");
  readonly orgNameSaving = signal(false);
  readonly orgError = signal<string | null>(null);
  readonly defaultCompletedCardsActiveDays = signal(DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS);
  readonly defaultInactiveCardsDays = signal(DEFAULT_INACTIVE_CARDS_DAYS);
  readonly cardTimingDefaultsSaving = signal(false);
  readonly cardTimingDefaultsError = signal<string | null>(null);
  /** The new-workspace defaults save on blur/toggle with no button, so they report through a chip. */
  readonly cardTimingDefaultsAutosave = new AutosaveTracker(inject(DestroyRef));
  private cardTimingDefaultsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  readonly pushEnabledDraft = signal(false);
  readonly pushSaving = signal(false);
  readonly pushError = signal<string | null>(null);
  readonly logoUploading = signal(false);
  readonly logoError = signal<string | null>(null);
  readonly githubAppConfig = signal<GitHubAppConfig | null>(null);
  readonly githubInstallation = signal<GitHubAppInstallationRow | null>(null);
  readonly githubError = signal<string | null>(null);
  readonly githubCompleting = signal(false);
  readonly githubAccountLogin = signal("");
  readonly githubManifestStarting = signal(false);

  readonly storageKind = signal<"local" | "s3">("local");
  readonly s3Region = signal("");
  readonly s3Bucket = signal("");
  readonly s3Endpoint = signal("");
  readonly s3AccessKeyId = signal("");
  readonly s3AccessKeyIsSaved = signal(false);
  readonly s3SecretAccessKey = signal("");
  readonly s3PublicUrlPrefix = signal("");
  readonly s3SecretIsSaved = signal(false);
  readonly storageSaving = signal(false);
  readonly storageTesting = signal(false);
  readonly storageError = signal<string | null>(null);
  readonly storageTestError = signal<string | null>(null);
  readonly storageBusy = computed(() => this.storageSaving() || this.storageTesting());
  readonly storageFromEnv = computed(() => this.client()?.storageConfigSource === "env");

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

  constructor() {
    this.updateRouteTab();
    this.router.events
      ?.pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.updateRouteTab());

    effect(() => {
      if (this.billing() === "annual") this.billingInterval.set("annual");
    });

    effect(() => {
      if (!this.user()) return;
      const t = this.routeTab();
      if (t && ALL_TABS.includes(t) && !this.tabAllowed(t as Tab)) {
        this.selectedTab.set("profile");
        void this.router.navigate(["profile"], {
          relativeTo: this.route,
          replaceUrl: true,
        });
      } else if (t && ALL_TABS.includes(t)) {
        this.selectedTab.set(t as Tab);
      } else {
        this.selectedTab.set("profile");
      }
    });

    effect(() => {
      if (this.settingsScope() && this.selectedTab() === "users" && this.isClientAdmin()) {
        void this.loadOrgUsers();
        this.attachOrgSocket();
      }
    });

    effect(() => {
      if (this.settingsScope() && this.selectedTab() === "notifications") {
        untracked(() => void this.loadNotificationSettings());
      }
    });

    effect(() => {
      const tab = this.selectedTab();
      if (!this.user()) return;
      if (!this.tabAllowed(tab)) {
        this.selectTab("profile", true);
      }
    });
  }

  private updateRouteTab() {
    this.routeTab.set(this.route.firstChild?.snapshot?.url?.[0]?.path);
  }

  ngOnInit() {
    const u = this.user();
    if (u) {
      this.displayName.set(u.displayName);
      this.email.set(u.email);
    }

    if (this.isClientAdmin()) void this.loadClient();
    void this.loadAuthConfig();
    void this.browserPush.initialise();
    void this.handleSeatPaymentReturn();
  }

  // If a redirect-wallet authentication (e.g. Revolut Pay) returns with Stripe status params, settle the
  // seat increase and strip the query params so a refresh can't replay it.
  private async handleSeatPaymentReturn() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("seat_payment") !== "return") return;
    const status = params.get("redirect_status");
    window.history.replaceState({}, "", "/settings/account-plan");
    if (status === "succeeded") {
      await this.settleSeatPayment();
    } else if (status === "pending") {
      this.setSeatPaymentPendingNotice($localize`Payment submitted. Revolut is still confirming it with Stripe. We haven't added seats yet, and we'll add them automatically once the payment is fully confirmed.`);
    } else if (status) {
      this.seatNotice.set({ kind: "warning", message: $localize`Payment wasn't completed, so no seats were added.` });
    }
  }

  ngOnDestroy() {
    this.saveCardTimingDefaultsNow();
    this.detachSocket?.();
  }

  private async loadClient() {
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
      this.orgError.set(extractErrorMessage(err));
    }
  }

  private async loadAuthConfig() {
    try {
      const config = await this.api.get<AuthConfigResponse>("/auth/config");
      this.emailVerificationEnabled.set(config.emailVerificationEnabled);
    } catch {
      this.emailVerificationEnabled.set(false);
    }
  }

  private applyClient(c: PublicClientResponse) {
    this.client.set(c);
    this.proPricing.set(c.proPricing);
    this.orgName.set(c.name);
    if (!this.githubAccountLogin()) {
      this.githubAccountLogin.set(c.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, ""));
    }
    this.pushEnabledDraft.set(c.pushEnabled);
    this.requireMfaDraft.set(c.requireMfa);
    this.inProgressEnabledDraft.set(c.inProgressEnabled);
    this.dependenciesEnabledDraft.set(c.dependenciesEnabled);
    this.timelineEnabledDraft.set(c.timelineEnabled);
    this.mcpPolicyDraft.set(c.mcpPolicy);
    this.defaultCompletedCardsActiveDays.set(c.defaultCompletedCardsActiveDays);
    this.defaultInactiveCardsDays.set(c.defaultInactiveCardsDays);
    const sc = c.storageConfig;
    if (sc.kind === "s3") {
      this.storageKind.set("s3");
      this.s3Region.set(sc.region);
      this.s3Bucket.set(sc.bucket);
      this.s3Endpoint.set(sc.endpoint ?? "");
      this.s3AccessKeyId.set(sc.accessKeyId === "***" ? "" : sc.accessKeyId);
      this.s3AccessKeyIsSaved.set(sc.accessKeyId === "***");
      this.s3SecretAccessKey.set("");
      this.s3SecretIsSaved.set(sc.secretAccessKey === "***");
      this.s3PublicUrlPrefix.set(sc.publicUrlPrefix ?? "");
    } else {
      this.storageKind.set("local");
      this.s3AccessKeyIsSaved.set(false);
      this.s3SecretIsSaved.set(false);
    }

    const smtp = c.smtpConfig;
    this.smtpConfigSource.set(c.smtpConfigSource);
    if (smtp) {
      this.smtpHost.set(smtp.host);
      this.smtpPort.set(smtp.port);
      this.smtpSecurity.set(smtp.security);
      this.smtpUsername.set(smtp.username === "***" ? "" : smtp.username ?? "");
      this.smtpUsernameIsSaved.set(smtp.username === "***");
      this.smtpPassword.set("");
      if (!this.smtpTestTo()) this.smtpTestTo.set(this.user()?.email ?? "");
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
      if (!this.smtpTestTo()) this.smtpTestTo.set(this.user()?.email ?? "");
      this.smtpPasswordIsSaved.set(false);
      this.smtpFromEmail.set("");
      this.smtpFromName.set("");
    }
  }

  private async loadBillingInfo() {
    try {
      const billing = await this.api.get<BillingInfoResponse>("/billing/me");
      this.billingInfo.set(billing);
      this.proPricing.set(billing.proPricing);
      // A contextual upgrade deep-link is authoritative for this visit. AccountSettingsPage is
      // reused between child tabs, so the query-bound input can change without ngOnInit rerunning.
      if (this.billing() !== "annual" && billing.billingInterval) this.billingInterval.set(billing.billingInterval);
      const usedSeats = billing.usedSeats ?? billing.seatCount ?? 1;
      // Paid subscriptions edit purchased capacity; Free/Trial checkout starts from actual usage because
      // Free has an effective member cap and Trial is unlimited until checkout.
      this.desiredSeats.set(this.planTier() === "paid" ? Math.max(billing.seatLimit ?? 1, usedSeats) : usedSeats);
    } catch (err) {
      this.orgError.set(extractErrorMessage(err));
    }
  }

  // ─── Profile actions ──────────────────────────────────────────────────────

  setAccent(accent: Accent) {
    this.theme.setAccent(accent);
  }

  setTheme(theme: Theme) {
    this.theme.setTheme(theme);
  }

  private tabAllowed(tab: Tab): boolean {
    if ((ORG_TABS as readonly string[]).includes(tab) && !this.isClientAdmin()) return false;
    if (tab === "account-plan" && !this.isHosted()) return false;
    return true;
  }

  selectTab(tab: Tab, replaceUrl = false) {
    if (!this.tabAllowed(tab)) tab = "profile";
    this.selectedTab.set(tab);
    void this.router.navigate([tab], {
      relativeTo: this.route,
      replaceUrl,
    });
  }

  // ─── Notification actions ────────────────────────────────────────────────

  private async loadNotificationSettings() {
    if (this.notificationSettingsLoading()) return;
    this.notificationSettingsLoading.set(true);
    this.notificationSettingsError.set(null);
    try {
      const [loadedSettings, boards] = await Promise.all([
        this.api.get<NotificationSettingsResponse>("/notifications/settings"),
        this.api.get<NotificationBoardOption[]>("/boards"),
      ]);
      const settings = this.normalizeNotificationSettings(loadedSettings);
      this.notificationSettings.set(settings);
      this.notificationBoards.set(boards);
      this.syncWorkspaceRuleDrafts(settings, boards);
      this.syncPersonalChannelDrafts(settings);
      await this.browserPush.initialise(true);
      await this.resumePendingPushOptIn();
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.notificationSettingsLoading.set(false);
    }
  }

  private syncPersonalChannelDrafts(settings: NotificationSettingsResponse): void {
    this.ntfyServerUrl.set(settings.personalChannels.ntfy.serverUrl ?? "");
    this.ntfyTopic.set(settings.personalChannels.ntfy.topic ?? "");
    this.ntfyToken.set("");
    this.gotifyServerUrl.set(settings.personalChannels.gotify.serverUrl ?? "");
    this.gotifyToken.set("");
    this.personalWebhookUrl.set(settings.personalChannels.webhook.url ?? "");
  }

  private applyNotificationSettings(settings: NotificationSettingsResponse): void {
    const normalized = this.normalizeNotificationSettings(settings);
    this.notificationSettings.set(normalized);
    if (settings.generatedWebhookSecret) this.generatedWebhookSecret.set(settings.generatedWebhookSecret);
    this.syncPersonalChannelDrafts(normalized);
  }

  private defaultWorkspaceRule(workspaceId: string): NotificationWorkspaceRule {
    return {
      workspaceId,
      paused: false,
      types: {
        cardAssigned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardCommentAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        commentMentioned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardDueDateChanged: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardOverdue: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardReminder: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        reactionAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardDependency: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      },
    };
  }

  private normalizeNotificationSettings(settings: NotificationSettingsResponse): NotificationSettingsResponse {
    // Both workspaceRules and their type matrix were added after the original response contract.
    // Defaulting missing data to enabled preserves inheritance during rolling API/web deployments.
    return {
      ...settings,
      workspaceRules: (settings.workspaceRules ?? []).map((rule) => ({
        ...rule,
        types: rule.types ?? this.defaultWorkspaceRule(rule.workspaceId).types,
      })),
    };
  }

  private syncWorkspaceRuleDrafts(settings: NotificationSettingsResponse, boards = this.notificationBoards()): void {
    const stored = new Map(settings.workspaceRules.map((rule) => [rule.workspaceId, rule]));
    const drafts = new Map<string, NotificationWorkspaceRule>();
    for (const workspaceId of new Set(boards.map((board) => board.workspaceId))) {
      const rule = stored.get(workspaceId) ?? this.defaultWorkspaceRule(workspaceId);
      drafts.set(workspaceId, this.cloneWorkspaceRule(rule));
    }
    this.workspaceRuleDrafts.set(drafts);
  }

  workspaceRuleDraft(workspaceId: string): NotificationWorkspaceRule {
    return this.workspaceRuleDrafts().get(workspaceId) ?? this.defaultWorkspaceRule(workspaceId);
  }

  workspaceRuleSummary(group: NotificationWorkspaceGroup): string {
    if (!group.customized) return ACCOUNT_DEFAULTS_LABEL;
    const rule = this.notificationSettings()?.workspaceRules.find((candidate) => candidate.workspaceId === group.workspaceId);
    if (rule?.paused) return $localize`:Workspace notification rule status:Paused`;
    if (!rule) return ACCOUNT_DEFAULTS_LABEL;
    const availableChannels = this.availableWorkspaceNotificationChannels();
    const channelLabels = availableChannels
      // Unavailable account-level providers are omitted from both the editor and its summary. Their
      // stored rule values remain intact so configuring the provider later restores the selection.
      .filter((channel) =>
        NOTIFICATION_ROWS.some(
          (row) => this.workspaceTypeChannelGloballyAvailable(row.key, channel.key) && rule.types[row.key][channel.key],
        ),
      )
      .map((channel) => channel.label);
    const channelSummary = channelLabels.length > 0 ? channelLabels.join(" + ") : $localize`:Workspace notification rule summary:No channels`;
    // Count only types the account defaults deliver somewhere: a rule cannot switch on what is off
    // above, so a type that is off by default (thumbs-up email) must not read as the rule's restriction.
    const deliverableRows = NOTIFICATION_ROWS.filter((row) =>
      availableChannels.some((channel) => this.workspaceTypeChannelGloballyAvailable(row.key, channel.key)),
    );
    const enabledTypeCount = deliverableRows.filter((row) =>
      availableChannels.some(
        (channel) => this.workspaceTypeChannelGloballyAvailable(row.key, channel.key) && rule.types[row.key][channel.key],
      ),
    ).length;
    const typeSummary = enabledTypeCount === deliverableRows.length
      ? ""
      : ` · ${$localize`:Notification types enabled out of the total, e.g. "3/6 types":${enabledTypeCount}:enabled:/${deliverableRows.length}:total: types`}`;
    if (group.workspaceKind === "board") return $localize`:Notification rule summary for a standalone board:${channelSummary}:channels:${typeSummary}:types: · This board`;
    return `${channelSummary}${typeSummary}`;
  }

  workspaceRulePaused(group: NotificationWorkspaceGroup): boolean {
    if (!group.customized) return false;
    return !!this.notificationSettings()?.workspaceRules.find((candidate) => candidate.workspaceId === group.workspaceId)?.paused;
  }

  workspaceRuleContextLabel(group: NotificationWorkspaceGroup): string | null {
    const externalOrganisation = group.clientId !== this.user()?.clientId ? group.clientName : null;
    if (group.workspaceKind === "board") return externalOrganisation ? $localize`:Organisation name, then board kind:${externalOrganisation}:organisation: · Standalone board` : $localize`Standalone board`;
    return externalOrganisation;
  }

  openWorkspaceRulePicker(): void {
    this.workspaceRuleEditorId.set(null);
    this.workspaceRulePickerOpen.set(true);
  }

  editWorkspaceRule(group: NotificationWorkspaceGroup): void {
    // Opening an editor always starts from the persisted rule. Discarding a half-edited form must
    // not leak those values into a different workspace or a later editing session.
    this.restoreWorkspaceRuleDraft(group.workspaceId);
    this.workspaceRulePickerOpen.set(false);
    this.workspaceRuleEditorId.set(group.workspaceId);
    this.notificationSettingsError.set(null);
  }

  closeWorkspaceRuleEditor(): void {
    const workspaceId = this.workspaceRuleEditorId();
    if (workspaceId) this.restoreWorkspaceRuleDraft(workspaceId);
    this.workspaceRuleEditorId.set(null);
    this.workspaceRulePickerOpen.set(false);
    this.notificationSettingsError.set(null);
  }

  private restoreWorkspaceRuleDraft(workspaceId: string): void {
    const stored = this.notificationSettings()?.workspaceRules.find((rule) => rule.workspaceId === workspaceId)
      ?? this.defaultWorkspaceRule(workspaceId);
    this.updateWorkspaceRule(workspaceId, () => this.cloneWorkspaceRule(stored));
  }

  private cloneWorkspaceRule(rule: NotificationWorkspaceRule): NotificationWorkspaceRule {
    return {
      ...rule,
      types: {
        cardAssigned: { ...rule.types.cardAssigned },
        cardCommentAdded: { ...rule.types.cardCommentAdded },
        commentMentioned: { ...rule.types.commentMentioned },
        cardDueDateChanged: { ...rule.types.cardDueDateChanged },
        cardOverdue: { ...rule.types.cardOverdue },
        cardReminder: { ...rule.types.cardReminder },
        reactionAdded: { ...rule.types.reactionAdded },
        cardDependency: { ...rule.types.cardDependency },
      },
    };
  }

  updateWorkspaceRule(
    workspaceId: string,
    update: (rule: NotificationWorkspaceRule) => NotificationWorkspaceRule,
  ): void {
    const drafts = new Map(this.workspaceRuleDrafts());
    drafts.set(workspaceId, update(this.workspaceRuleDraft(workspaceId)));
    this.workspaceRuleDrafts.set(drafts);
  }

  // The rule editor autosaves: each setter updates the draft and persists it. Opening the editor
  // for a workspace on account defaults therefore creates its rule on the first change, which is
  // the intended meaning of "customize".
  setWorkspaceRuleChannel(workspaceId: string, channel: WorkspaceNotificationChannel, checked: boolean): Promise<void> {
    this.updateWorkspaceRule(workspaceId, (rule) => ({
      ...rule,
      types: Object.fromEntries(
        NOTIFICATION_ROWS.map((row) => [row.key, { ...rule.types[row.key], [channel]: checked }]),
      ) as NotificationWorkspaceRule["types"],
    }));
    return this.saveWorkspaceRule(workspaceId);
  }

  setWorkspaceRuleTypeChannel(workspaceId: string, type: NotificationSettingType, channel: WorkspaceNotificationChannel, checked: boolean): Promise<void> {
    this.updateWorkspaceRule(workspaceId, (rule) => ({
      ...rule,
      types: { ...rule.types, [type]: { ...rule.types[type], [channel]: checked } },
    }));
    return this.saveWorkspaceRule(workspaceId);
  }

  setWorkspaceRulePaused(workspaceId: string, paused: boolean): Promise<void> {
    this.updateWorkspaceRule(workspaceId, (rule) => ({ ...rule, paused }));
    return this.saveWorkspaceRule(workspaceId);
  }

  workspaceChannelGloballyAvailable(channel: WorkspaceNotificationChannel): boolean {
    const settings = this.notificationSettings();
    if (!settings) return false;
    if (channel === "email") return settings.emailEnabled;
    if (channel === "push") return settings.pushEnabled && settings.push.enabled;
    return settings.personalChannels[channel].enabled && settings.personalChannels[channel].configured;
  }

  workspaceTypeChannelGloballyAvailable(type: NotificationSettingType, channel: WorkspaceNotificationChannel): boolean {
    const settings = this.notificationSettings();
    return Boolean(settings?.types[type][channel]);
  }

  workspaceRuleChannelChecked(rule: NotificationWorkspaceRule, channel: WorkspaceNotificationChannel): boolean {
    const enabledRows = NOTIFICATION_ROWS.filter((row) => this.workspaceTypeChannelGloballyAvailable(row.key, channel));
    return enabledRows.length > 0 && enabledRows.every((row) => rule.types[row.key][channel]);
  }

  workspaceRuleChannelIndeterminate(rule: NotificationWorkspaceRule, channel: WorkspaceNotificationChannel): boolean {
    const enabledRows = NOTIFICATION_ROWS.filter((row) => this.workspaceTypeChannelGloballyAvailable(row.key, channel));
    const checked = enabledRows.filter((row) => rule.types[row.key][channel]).length;
    return checked > 0 && checked < enabledRows.length;
  }

  async saveWorkspaceRule(workspaceId: string): Promise<void> {
    if (this.workspaceRuleSaving()) {
      this.workspaceRuleSaveQueued.add(workspaceId);
      return;
    }
    const draft = this.workspaceRuleDraft(workspaceId);
    this.workspaceRuleSaving.set(workspaceId);
    this.workspaceRuleAutosave.markSaving();
    this.notificationSettingsError.set(null);
    try {
      const saved = await this.api.put<NotificationWorkspaceRule>(`/notifications/settings/workspaces/${workspaceId}`, {
        paused: draft.paused,
        types: draft.types,
      });
      this.notificationSettings.update((settings) => settings ? {
        ...settings,
        workspaceRules: [...settings.workspaceRules.filter((rule) => rule.workspaceId !== workspaceId), saved],
      } : settings);
      // A change queued mid-flight means the draft is already ahead of this response; syncing it
      // from `saved` would silently drop that click before the queued save re-sends it.
      if (!this.workspaceRuleSaveQueued.has(workspaceId)) this.updateWorkspaceRule(workspaceId, () => this.cloneWorkspaceRule(saved));
      this.workspaceRuleAutosave.markSaved();
    } catch (err) {
      // The compact editor closes and reopens across workspaces, so failed optimistic form state is
      // rolled back explicitly instead of silently reappearing in a later session. Queued changes
      // are dropped with it, since re-sending the restored rule would be a no-op write.
      this.workspaceRuleSaveQueued.delete(workspaceId);
      this.restoreWorkspaceRuleDraft(workspaceId);
      this.workspaceRuleAutosave.markError();
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.workspaceRuleSaving.set(null);
      const queued = [...this.workspaceRuleSaveQueued];
      this.workspaceRuleSaveQueued.clear();
      for (const queuedId of queued) void this.saveWorkspaceRule(queuedId);
    }
  }

  async resetWorkspaceRule(workspaceId: string): Promise<void> {
    if (this.workspaceRuleSaving()) return;
    this.workspaceRuleSaving.set(workspaceId);
    this.notificationSettingsError.set(null);
    try {
      await this.api.delete(`/notifications/settings/workspaces/${workspaceId}`);
      this.notificationSettings.update((settings) => settings ? {
        ...settings,
        workspaceRules: settings.workspaceRules.filter((rule) => rule.workspaceId !== workspaceId),
      } : settings);
      this.updateWorkspaceRule(workspaceId, () => this.defaultWorkspaceRule(workspaceId));
      this.toasts.success($localize`Workspace now uses global notification defaults.`);
      this.workspaceRuleEditorId.set(null);
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.workspaceRuleSaving.set(null);
    }
  }

  async setPersonalChannelEnabled(channel: PersonalNotificationChannel, checked: boolean): Promise<void> {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
        try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        personalChannels: { [channel]: { enabled: checked } },
      });
      this.applyNotificationSettings(updated);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  async savePersonalChannel(channel: PersonalNotificationChannel): Promise<void> {
    if (this.personalChannelBusy()) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const channelUpdate = channel === "ntfy"
        ? { serverUrl: this.ntfyServerUrl().trim() || null, topic: this.ntfyTopic().trim() || null, ...(this.ntfyToken() ? { token: this.ntfyToken() } : {}) }
        : channel === "gotify"
          ? { serverUrl: this.gotifyServerUrl().trim() || null, ...(this.gotifyToken() ? { token: this.gotifyToken() } : {}) }
          : { url: this.personalWebhookUrl().trim() || null };
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        personalChannels: { [channel]: channelUpdate },
      });
      this.applyNotificationSettings(updated);
      this.toasts.success($localize`:Toast; channel is ntfy, Gotify or Webhook:${personalChannelLabel(channel)}:channel: configuration saved.`);
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async clearPersonalChannelToken(channel: "ntfy" | "gotify"): Promise<void> {
    if (this.personalChannelBusy()) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        personalChannels: { [channel]: { token: null } },
      });
      this.applyNotificationSettings(updated);
      this.toasts.success($localize`:Toast; channel is ntfy or Gotify:${personalChannelLabel(channel)}:channel: token removed.`);
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async removePersonalChannel(channel: PersonalNotificationChannel): Promise<void> {
    if (!await this.confirm.open({
      title: channel === "webhook"
        ? $localize`Remove personal webhook configuration?`
        : $localize`:Confirm title; channel is ntfy or Gotify:Remove ${personalChannelLabel(channel)}:channel: configuration?`,
      message: $localize`Pending deliveries for this channel will be cancelled.`,
      confirmLabel: $localize`:Confirm button:Remove`,
      danger: true,
    })) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const channelUpdate = channel === "ntfy"
        ? { enabled: false, serverUrl: null, topic: null, token: null }
        : channel === "gotify"
          ? { enabled: false, serverUrl: null, token: null }
          : { enabled: false, url: null };
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", { personalChannels: { [channel]: channelUpdate } });
      this.generatedWebhookSecret.set(null);
      this.applyNotificationSettings(updated);
      this.toasts.success($localize`Notification channel removed.`);
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async testPersonalChannel(channel: PersonalNotificationChannel): Promise<void> {
    if (this.personalChannelBusy()) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const result = await this.api.post<PersonalNotificationTestResponse>(`/notifications/channels/${channel}/test`, {});
      if (result.delivered) this.toasts.success($localize`:Toast; channel is ntfy, Gotify or Webhook:${personalChannelLabel(channel)}:channel: test delivered.`);
      else this.notificationSettingsError.set(result.error ?? $localize`Test delivery failed.`);
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async rotatePersonalWebhookSecret(): Promise<void> {
    if (this.personalChannelBusy()) return;
    if (!await this.confirm.open({ title: $localize`Rotate the personal webhook secret?`, message: $localize`Deliveries will immediately use the new secret. Update your receiver before sending another notification.`, confirmLabel: $localize`:Confirm button:Rotate secret` })) return;
    this.personalChannelBusy.set("webhook");
    this.notificationSettingsError.set(null);
    try {
      const result = await this.api.post<{ secret: string }>("/notifications/channels/webhook/secret", {});
      this.generatedWebhookSecret.set(result.secret);
      this.notificationSettings.update((settings) => settings ? {
        ...settings,
        personalChannels: { ...settings.personalChannels, webhook: { ...settings.personalChannels.webhook, secretConfigured: true, configured: Boolean(settings.personalChannels.webhook.url) } },
      } : settings);
      this.toasts.success($localize`Webhook secret rotated.`);
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async copyGeneratedWebhookSecret(): Promise<void> {
    const secret = this.generatedWebhookSecret();
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      this.toasts.success($localize`Webhook secret copied.`);
    } catch {
      this.notificationSettingsError.set($localize`Could not copy the webhook secret. Copy it manually.`);
    }
  }

  async setNotificationMaster(channel: "email" | "push", checked: boolean) {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
        try {
      if (channel === "push") {
        this.pushOptInAttempted.set(true);
        if (checked) {
          this.setPendingPushOptIn(true);
          await this.browserPush.subscribe();
          if (!this.browserPush.subscribed()) {
            // Permission denied or dismissed: nothing was sent, so the chip goes quiet rather than "Saved".
            this.notificationSettings.set(current);
            this.notificationAutosave.reset();
            return;
          }
        } else {
          this.setPendingPushOptIn(false);
          await this.browserPush.unsubscribe();
        }
      }
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        [channel === "email" ? "emailEnabled" : "pushEnabled"]: checked,
      });
      this.notificationSettings.set(updated);
      if (channel === "push") this.setPendingPushOptIn(false);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  private async resumePendingPushOptIn(): Promise<void> {
    const settings = this.notificationSettings();
    if (!settings || settings.pushEnabled || !settings.push.enabled || !this.hasPendingPushOptIn()) return;
    if (this.browserPush.loading() || this.browserPush.busy()) return;
    if (this.browserPush.unsupportedReason() !== null || this.browserPush.permission() !== "granted") return;

    this.notificationSettingsSaving.set(true);
    this.notificationSettingsError.set(null);
    this.pushOptInAttempted.set(true);
    try {
      await this.browserPush.subscribe();
      if (!this.browserPush.subscribed()) return;
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", { pushEnabled: true });
      this.notificationSettings.set(updated);
      this.setPendingPushOptIn(false);
      this.toasts.success($localize`Push notifications enabled.`);
    } catch (err) {
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  private hasPendingPushOptIn(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEYS.PUSH_OPT_IN_PENDING) === "1";
    } catch {
      return false;
    }
  }

  private setPendingPushOptIn(pending: boolean): void {
    try {
      if (pending) localStorage.setItem(STORAGE_KEYS.PUSH_OPT_IN_PENDING, "1");
      else localStorage.removeItem(STORAGE_KEYS.PUSH_OPT_IN_PENDING);
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
  }

  /**
   * Opt-in that widens outbound delivery to cards and boards the user only watches. Saved on its
   * own rather than through the type matrix: watching is a notification reason, not one of the five
   * event types the matrix models, so it has no row there.
   */
  async setWatchedActivityOutbound(checked: boolean) {
    await this.patchNotificationFlag({ watchedActivityOutbound: checked });
  }

  /**
   * Onboarding and account-tip emails (the hosted lifecycle sweep). Separate from the type matrix:
   * these are product messages, not notifications about work. The emails' unsubscribe link clears
   * the same flag, so this checkbox is also how someone opts back in.
   */
  async setLifecycleEmail(checked: boolean) {
    await this.patchNotificationFlag({ lifecycleEmail: checked });
  }

  private async patchNotificationFlag(body: { watchedActivityOutbound?: boolean; lifecycleEmail?: boolean }) {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
    try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", body);
      this.notificationSettings.set(updated);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  async setNotificationType(type: NotificationSettingType, channel: "email" | "push" | PersonalNotificationChannel, checked: boolean) {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
        try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        types: { [type]: { [channel]: checked } },
      });
      this.notificationSettings.set(updated);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractErrorMessage(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  setNotificationSound(value: string): void {
    this.mentionSound.setSound(value);
    this.notificationAutosave.markSaved();
    this.notificationSettingsError.set(null);
  }

  // ─── Users tab ─────────────────────────────────────────────────────────────

  private async loadOrgUsers() {
    this.orgUsersError.set(null);
    try {
      const [users, invites, workspaces, archived, boards] = await Promise.all([
        this.api.get<OrgUser[]>("/clients/me/users"),
        this.api.get<OrgInvite[]>("/clients/me/invites"),
        this.api.get<{ id: string; name: string }[]>("/workspaces"),
        this.api.get<ArchivedWorkspace[]>("/clients/me/archived-workspaces"),
        this.api.get<NotificationBoardOption[]>("/boards"),
      ]);
      const guestSeats = this.isHosted() ? await this.api.get<OrgGuestSeat[]>("/clients/me/guest-seats") : [];
      this.orgUsers.set(users);
      this.orgGuestSeats.set(guestSeats);
      this.orgInvites.set(invites);
      this.archivedWorkspaces.set(archived);
      const existing = new Map(this.inviteWorkspaces().map((w) => [w.workspaceId, w]));
      this.inviteWorkspaces.set(
        workspaces.map((w) => existing.get(w.id) ?? { workspaceId: w.id, workspaceName: w.name, selected: false, role: "member" }),
      );
      // /boards spans every organisation the identity belongs to; an invite can only grant this one's.
      const orgBoards = boards.filter((board) => board.clientId === this.user()?.clientId);
      const existingBoards = new Map(this.inviteBoards().map((b) => [b.boardId, b]));
      this.inviteBoards.set(orgBoards.map((board) => existingBoards.get(board.id) ?? {
        boardId: board.id,
        boardName: board.name,
        workspaceName: board.workspaceKind === "board" ? null : board.workspaceName,
        // A single-board organisation (typically one that started with "Create a board") has only one
        // place to invite someone to, so that is the default.
        selected: orgBoards.length === 1,
        role: "editor",
      }));
    } catch (err) {
      this.orgUsersError.set(extractErrorMessage(err));
    }
  }

  orgUserPresenceWorkspaceId(orgUser: OrgUser): string | null {
    // Presence is workspace-scoped, so the org-wide users list subscribes through one shared
    // workspace when available while still using the user-level lastOnlineAt for offline tooltips.
    return orgUser.workspaces[0]?.workspaceId ?? null;
  }

  private attachOrgSocket() {
    if (this.detachSocket) return;
    const socket = this.sockets.connect();
    const handlers: Partial<ServerToClientEvents> = {
      "user:profile:updated": ({ userId, displayName, avatarUrl }) => {
        if (userId === this.user()?.id) this.auth.updateUser((user) => ({ ...user, displayName, avatarUrl }));
        this.orgUsers.update((users) => users.map((user) => user.id === userId ? { ...user, displayName, avatarUrl } : user));
        this.orgGuestSeats.update((guests) => guests.map((guest) => guest.userId === userId ? { ...guest, displayName, avatarUrl } : guest));
      },
      "client:user:added": () => this.refreshOrgMembership(),
      "client:user:role-changed": () => void this.loadOrgUsers(),
      "client:user:removed": () => this.refreshOrgMembership(),
      "client:invite:created": (invite) =>
        this.orgInvites.update((invites) =>
          invites.some((i) => i.id === invite.id) ? invites : [...invites, {
            ...invite,
            expiresAt: invite.expiresAt as string | null,
            createdAt: invite.createdAt as string,
            // The event carries ids only; names come from the pickers this page already loaded.
            workspaces: invite.workspaces.map((w) => ({ ...w, workspaceName: this.inviteWorkspaces().find((row) => row.workspaceId === w.workspaceId)?.workspaceName ?? "" })),
            boards: (invite.boards ?? []).map((b) => ({ ...b, boardName: this.inviteBoards().find((row) => row.boardId === b.boardId)?.boardName ?? "" })),
          }],
        ),
      "client:invite:revoked": ({ id }) =>
        this.orgInvites.update((invites) => invites.filter((i) => i.id !== id)),
    };
    for (const [event, handler] of Object.entries(handlers)) {
      socket.on(event as keyof ServerToClientEvents, handler as never);
    }
    this.detachSocket = () => {
      for (const [event, handler] of Object.entries(handlers)) {
        socket.off(event as keyof ServerToClientEvents, handler as never);
      }
      this.detachSocket = null;
    };
  }

  private refreshOrgMembership(): void {
    // Membership changes affect the roster, workspace grants, possible guest-seat conversion, and
    // hosted seat usage. Reload those authoritative views together for every open admin session.
    void Promise.all([
      this.loadOrgUsers(),
      ...(this.isHosted() ? [this.loadBillingInfo()] : []),
    ]);
  }

  toggleInviteWorkspace(workspaceId: string) {
    this.inviteWorkspaces.update((rows) =>
      rows.map((r) => (r.workspaceId === workspaceId ? { ...r, selected: !r.selected } : r)),
    );
  }

  setInviteWorkspaceRole(workspaceId: string, role: "admin" | "member") {
    this.inviteWorkspaces.update((rows) =>
      rows.map((r) => (r.workspaceId === workspaceId ? { ...r, role } : r)),
    );
  }

  toggleInviteBoard(boardId: string) {
    this.inviteBoards.update((rows) =>
      rows.map((r) => (r.boardId === boardId ? { ...r, selected: !r.selected } : r)),
    );
  }

  setInviteBoardRole(boardId: string, role: "editor" | "observer") {
    this.inviteBoards.update((rows) =>
      rows.map((r) => (r.boardId === boardId ? { ...r, role } : r)),
    );
  }

  async changeOrgRole(userId: string, role: OrgRole) {
    this.orgUsersError.set(null);
    try {
      await this.api.patch(`/clients/me/users/${userId}`, { role });
      await this.loadOrgUsers();
    } catch (err) {
      this.orgUsersError.set(extractErrorMessage(err));
    }
  }

  async removeOrgUser(userId: string) {
    this.orgUsersError.set(null);
    const orgUser = this.orgUsers().find((u) => u.id === userId);
    if (!orgUser) return;
    if (orgUser.role === "owner" && !this.isOrgOwner()) return;
    if (!await this.confirm.open({
      title: $localize`Remove ${orgUser.displayName}:person: from the organisation?`,
      message: $localize`They will lose access to every workspace and board in this organisation.`,
      confirmLabel: $localize`:Confirm button:Remove`,
      danger: true,
    })) return;
    try {
      await this.api.delete(`/clients/me/users/${userId}`);
      this.orgUsers.update((users) => users.filter((u) => u.id !== userId));
      if (this.isHosted()) void this.loadBillingInfo();
    } catch (err) {
      this.orgUsersError.set(extractErrorMessage(err));
    }
  }

  async createInvite(e: Event) {
    e.preventDefault();
    this.inviteError.set(null);
    if (this.memberLimitReached()) {
      // The attempted invite is the commercial context: quote the resulting team, not a generic
      // plan card detached from what the admin was trying to accomplish.
      await this.upgradePrompt.open({ reason: "member", source: "organisation_users", projectedSeats: this.usedSeats() + 1 });
      return;
    }
    // Workspaces and boards are both optional: an organisation that only has standalone boards has
    // no workspace to offer, and an organisation-only invite is a valid starting point.
    this.inviteBusy.set(true);
    try {
      const orgRole = this.inviteOrgRole();
      const email = this.inviteEmail().trim();
      const body = {
        orgRole,
        ...(email ? { email } : {}),
        expiresInDays: this.inviteExpiresInDays(),
        workspaces: this.inviteWorkspaces()
          .filter((w) => w.selected)
          .map((w) => ({ workspaceId: w.workspaceId, role: w.role })),
        boards: orgRole === "admin" ? [] : this.inviteBoards()
          .filter((b) => b.selected)
          .map((b) => ({ boardId: b.boardId, role: b.role })),
      };
      const res = await this.api.post<{ id: string; token: string }>("/clients/me/invites", body);
      const inviteUrl = `${location.origin}/signup?invite=${res.token}`;
      this.createdInviteUrl.set(inviteUrl);
      this.inviteSentTo.set(email || null);
      this.inviteEmail.set("");
      this.inviteCopied.set(false);
      await navigator.clipboard.writeText(inviteUrl).then(() => this.inviteCopied.set(true)).catch(() => { });
      this.inviteWorkspaces.update((rows) => rows.map((r) => ({ ...r, selected: false })));
      this.inviteBoards.update((rows) => rows.map((r) => ({ ...r, selected: rows.length === 1, role: "editor" })));
      await this.loadOrgUsers();
      this.orgInvites.update((invites) => invites.map((i) => (i.id === res.id ? { ...i, url: inviteUrl } : i)));
    } catch (err) {
      this.inviteError.set(extractErrorMessage(err));
    } finally {
      this.inviteBusy.set(false);
    }
  }

  async copyInviteUrl() {
    const url = this.createdInviteUrl();
    if (!url) return;
    await navigator.clipboard.writeText(url).catch(() => { });
    this.inviteCopied.set(true);
  }

  async copyInviteLink(invite: OrgInvite) {
    if (!invite.url) return;
    await navigator.clipboard.writeText(invite.url).catch(() => { });
    this.inviteCopiedId.set(invite.id);
  }

  async revokeInvite(id: string) {
    // Revoking is irreversible and instantly breaks a link that may already be in someone's inbox,
    // so it is confirmed like the other destructive membership actions on this page.
    if (!await this.confirm.open({
      title: $localize`Revoke this invite link?`,
      message: $localize`Anyone who still has the link will no longer be able to join. People who already accepted it keep their access.`,
      confirmLabel: $localize`:Confirm button — revoke an invite link:Revoke`,
      danger: true,
    })) return;
    try {
      await this.api.delete(`/invites/${id}`);
      this.orgInvites.update((invites) => invites.filter((i) => i.id !== id));
    } catch (err) {
      this.orgUsersError.set(extractErrorMessage(err));
    }
  }

  // Pending org invites are link-only (no invitee email), so the row leans on expiry urgency for
  // scannability. The API already filters out expired invites, but an open admin session can hold a
  // row past its expiry, hence the "Expired" branch.
  inviteExpiry(invite: OrgInvite): { label: string; tooltip: string; urgent: boolean } {
    if (!invite.expiresAt) return { label: $localize`:Invite expiry — the link never expires:Never`, tooltip: $localize`This link stays valid until it is revoked.`, urgent: false };
    const expiresAt = new Date(invite.expiresAt);
    const absolute = formatDateTime(expiresAt, "medium");
    const days = Math.ceil((expiresAt.getTime() - Date.now()) / 86_400_000);
    const expiresTooltip = $localize`:Invite expiry tooltip:Expires ${absolute}:date:.`;
    if (days < 0) return { label: $localize`:Invite expiry status:Expired`, tooltip: $localize`:Invite expiry tooltip:Expired ${absolute}:date:.`, urgent: true };
    if (days === 0) return { label: $localize`:Invite expiry — expires today:Today`, tooltip: expiresTooltip, urgent: true };
    if (days === 1) return { label: $localize`:Invite expiry — expires tomorrow:Tomorrow`, tooltip: expiresTooltip, urgent: true };
    return { label: icu($localize`:Invite expiry — days until the link expires:{count, plural, one {In # day} other {In # days}}`, { count: days }), tooltip: expiresTooltip, urgent: days <= 3 };
  }

  // Attribution resolves against the already-loaded roster; falls back to the bare date when the
  // creator has since been removed from the organisation.
  inviteCreatedLabel(invite: OrgInvite): string {
    const created = formatDate(invite.createdAt, "medium");
    const author = this.orgUsers().find((u) => u.id === invite.createdById)?.displayName;
    return author ? $localize`:Invite creation date and creator:Created ${created}:date: by ${author}:person:` : $localize`:Invite creation date:Created ${created}:date:`;
  }

  orgRoleLabel(role: OrgRole): string {
    return ORG_ROLE_LABELS[role];
  }

  /** Runs on blur and Enter. An emptied field is restored rather than saved, since a blank name is invalid. */
  async saveDisplayName(): Promise<void> {
    const next = this.displayName().trim();
    const current = this.user();
    if (!current) return;
    if (!next) {
      this.displayName.set(current.displayName);
      return;
    }
    if (next === current.displayName) return;
    this.nameError.set(null);
    try {
      await this.nameAutosave.track(() => this.api.patch("/auth/me", { displayName: next }));
      this.auth.updateUser((u) => ({ ...u, displayName: next }));
    } catch (err) {
      this.nameError.set(extractErrorMessage(err));
    }
  }

  // Optimistic rather than save-then-apply: the control's own state is the preference, so waiting
  // on the round trip would leave the checkbox visibly lagging. Rollback uses the captured value,
  // not the possibly-updated session, so a failed request restores exactly what the user had.
  async setShowCardKeys(next: boolean) {
    const current = this.user();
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
      this.cardKeysError.set(extractErrorMessage(err));
    } finally {
      this.cardKeysSaving.set(false);
    }
  }

  async setShowScratchpad(next: boolean) {
    const current = this.user();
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
      this.scratchpadVisibilityError.set(extractErrorMessage(err));
    } finally {
      this.scratchpadVisibilitySaving.set(false);
    }
  }

  async setLocale(next: Locale) {
    if (next === (this.user()?.locale ?? appLocale())) return;
    this.localeSaving.set(true);
    this.localeError.set(null);
    try {
      await this.api.patch("/auth/me", { locale: next });
      this.auth.updateUser((user) => ({ ...user, locale: next }));
      // Messages are resolved when the app first runs, so the new language needs a fresh load.
      applyLocale(next);
    } catch (err) {
      this.localeError.set(extractErrorMessage(err));
      this.localeSaving.set(false);
    }
  }

  // Step 1: email a verification code to the new address. We never write the new email
  // until the user proves they control it (step 2).
  async requestEmailChange() {
    const next = this.email().trim();
    const current = this.user();
    if (!current || !next || next === current.email) return;
    this.emailSaving.set(true);
    this.emailError.set(null);
    try {
      if (!this.emailVerificationEnabled()) {
        await this.api.post("/auth/me/email", { email: next });
        this.auth.updateUser((u) => ({ ...u, email: next }));
        this.toasts.success($localize`Email address updated.`);
        return;
      }
      await this.api.post("/auth/me/email/request-verification", { email: next });
      this.emailCode.set("");
      this.emailStep.set("code");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        this.emailError.set($localize`That email address is already registered.`);
      } else {
        this.emailError.set(extractErrorMessage(err));
      }
    } finally {
      this.emailSaving.set(false);
    }
  }

  // Step 2: confirm the code and apply the change.
  async confirmEmailChange() {
    const next = this.email().trim();
    const code = this.emailCode().trim();
    if (!next || !/^\d{6}$/.test(code)) {
      this.emailError.set($localize`Enter the 6-digit code from your email.`);
      return;
    }
    this.emailSaving.set(true);
    this.emailError.set(null);
    try {
      await this.api.post("/auth/me/email", { email: next, code });
      this.auth.updateUser((u) => ({ ...u, email: next }));
      this.emailStep.set("idle");
      this.emailCode.set("");
      this.toasts.success($localize`Email address updated.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        this.emailError.set($localize`That email address is already registered.`);
      } else {
        this.emailError.set(extractErrorMessage(err));
      }
    } finally {
      this.emailSaving.set(false);
    }
  }

  cancelEmailChange() {
    this.emailStep.set("idle");
    this.emailCode.set("");
    this.emailError.set(null);
    // Reset the field back to the current address so an abandoned change doesn't linger.
    this.email.set(this.user()?.email ?? "");
  }

  // ─── Organisation actions ─────────────────────────────────────────────────

  async deleteOrganisation() {
    const client = this.client();
    if (!client || !this.isOrgOwner() || this.organisationDeleteBusy()) return;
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
      this.organisationDeleteError.set(extractErrorMessage(error));
    } finally {
      this.organisationDeleteBusy.set(false);
    }
  }

  async startUpgrade() {
    if (!this.isHosted() || this.upgradeBusy()) return;
    this.upgradeBusy.set(true);
    this.upgradeError.set(null);
    this.cancelError.set(null);
    try {
      const checkout = await this.api.post<{ url: string }>("/billing/checkout", {
        interval: this.billingInterval(),
        seatLimit: Math.max(this.desiredSeats(), this.usedSeats()),
      });
      window.location.assign(checkout.url);
    } catch (err) {
      this.upgradeError.set(extractErrorMessage(err));
    } finally {
      this.upgradeBusy.set(false);
    }
  }

  trackPricingViewed(): void {
    const tier = this.planTier();
    if (!tier) return;
    this.analytics.track("pricing_viewed_in_app", {
      plan_code: tier === "trial" ? "pro_trial" : tier === "paid" ? "pro" : "free",
      trial_days_remaining: this.trialDaysLeft(),
      upgrade_source: "account_plan",
    });
    // Preserve the original coarse event while the new commercial funnel rolls out.
    this.analytics.track("upgrade_page_viewed", { source_surface: "account_settings" });
  }

  // Seat-picker helpers (templates cannot reference Math). The lower bound is the used-seat count so an
  // admin can never pick fewer seats than are already assigned; the server enforces the same floor.
  incDesiredSeats() {
    this.desiredSeats.update((n) => n + 1);
  }
  decDesiredSeats() {
    this.desiredSeats.update((n) => Math.max(this.usedSeats(), n - 1));
  }
  setDesiredSeats(value: number) {
    const floor = this.usedSeats();
    this.desiredSeats.set(Math.max(floor, Math.floor(value) || floor));
  }
  setDesiredSeatsFromInput(event: Event) {
    const input = event.target as HTMLInputElement | null;
    if (!input) return;
    this.setDesiredSeats(+input.value);
    // If the signal was already at the floor, setting it again will not trigger a DOM update. Normalize
    // the input directly so manually typing below used seats snaps back immediately.
    input.value = String(this.desiredSeats());
  }

  // Buy more / reduce seats on an existing paid subscription. The server invoices an increase
  // immediately on an active subscription; trials are unlimited until checkout.
  async updateSeats(next: number) {
    if (!this.isHosted() || this.seatBusy()) return;
    const target = Math.max(1, Math.floor(next));
    if (target < this.usedSeats()) {
      this.seatError.set(icu($localize`{count, plural, one {You have # seat assigned.} other {You have # seats assigned.}} Remove members or guests before reducing capacity.`, { count: this.usedSeats() }));
      this.seatNotice.set(null);
      this.seatPaymentActionRequired.set(false);
      return;
    }
    this.seatBusy.set(true);
    this.seatError.set(null);
    this.seatNotice.set(null);
    this.seatPaymentActionRequired.set(false);
    try {
      const res = await this.api.post<SeatChangeResponse>("/billing/seats", { seatLimit: target });
      // When the proration charge needs the customer to confirm (3DS/SCA or a redirect wallet), Stripe gives
      // us a PaymentIntent client_secret to confirm in-app. seat_limit is only applied after we settle.
      if (res.paymentConfirmation) {
        await this.confirmSeatPayment(res.paymentConfirmation);
        return;
      }
      this.applySeatBilling(res);
      this.setSeatUpdateSuccessNotice(res.seatLimit);
    } catch (err) {
      // A proxy/network timeout is ambiguous: Stripe and Kanera may have completed the idempotent
      // quantity update after the browser lost the response. Read the authoritative capacity back
      // before showing an error so admins do not have to retry a purchase that already succeeded.
      const ambiguousFailure = err instanceof ApiError ? err.status === 0 || err.status >= 500 : true;
      if (ambiguousFailure && await this.recoverCompletedSeatUpdate(target)) return;
      if (ambiguousFailure) {
        this.seatNotice.set({
          kind: "warning",
          message: $localize`We couldn't confirm the seat update yet. Check its status before trying again so you don't submit the same change twice.`,
          action: "refresh_capacity",
        });
        return;
      }
      const body = err instanceof ApiError ? err.body as BillingSeatErrorBody | undefined : undefined;
      // A genuine decline (no usable payment method) still routes the admin to update their payment method.
      this.seatPaymentActionRequired.set(body?.code === "BILLING_PAYMENT_ACTION_REQUIRED" && body?.portalIntent === "payment_method");
      if (this.seatPaymentActionRequired()) {
        this.seatNotice.set({ kind: "error", message: $localize`We couldn't charge your payment method. Update your payment method, then try adding seats again.`, action: "payment_method" });
      } else {
        this.seatError.set(extractErrorMessage(err));
      }
    } finally {
      this.seatBusy.set(false);
    }
  }

  // Confirm the seat-increase proration payment in-app via Stripe.js. Cards authenticate in a 3DS modal;
  // redirect wallets (Revolut Pay) may navigate away and complete asynchronously via Stripe webhooks.
  private async confirmSeatPayment(pc: { clientSecret: string; publishableKey: string }) {
    const result = await this.seatPayment.open({ clientSecret: pc.clientSecret, publishableKey: pc.publishableKey });
    if (result.status === "pending") {
      this.setSeatPaymentPendingNotice($localize`Payment submitted. We're waiting for Stripe to finish confirming it. Seats haven't been added yet, but they'll appear automatically as soon as the payment is fully confirmed.`);
      return;
    }
    if (result.status === "cancelled") {
      this.seatNotice.set({ kind: "warning", message: $localize`Payment wasn't completed, so no seats were added.` });
      return;
    }
    if (result.status === "error") {
      this.seatNotice.set({ kind: "error", message: result.message });
      return;
    }
    await this.settleSeatPayment();
  }

  async refreshSeatPaymentStatus() {
    if (this.seatBusy()) return;
    this.seatBusy.set(true);
    this.seatError.set(null);
    try {
      await this.settleSeatPayment();
    } finally {
      this.seatBusy.set(false);
    }
  }

  async refreshSeatCapacityStatus() {
    if (this.seatBusy()) return;
    const target = this.desiredSeats();
    this.seatBusy.set(true);
    this.seatError.set(null);
    try {
      const billing = await this.api.get<BillingInfoResponse>("/billing/me");
      if (billing.seatLimit === target) {
        this.applySeatBilling(billing);
        this.setSeatUpdateSuccessNotice(billing.seatLimit);
      } else {
        // Keep the requested value in the picker so the admin can check again or deliberately retry,
        // while the summary continues to show the currently confirmed capacity.
        this.billingInfo.set(billing);
        this.seatNotice.set({
          kind: "warning",
          message: $localize`The seat update isn't confirmed yet. Wait a moment and check again before retrying.`,
          action: "refresh_capacity",
        });
      }
    } catch {
      this.seatNotice.set({
        kind: "warning",
        message: $localize`We still couldn't verify the seat update. Wait a moment and check again before retrying.`,
        action: "refresh_capacity",
      });
    } finally {
      this.seatBusy.set(false);
    }
  }

  // Promote the paid-for capacity into seat_limit once the payment is confirmed (idempotent with the
  // invoice.paid webhook), and reflect it in the UI immediately.
  private async settleSeatPayment() {
    try {
      const billing = await this.api.post<BillingInfoResponse>("/billing/seats/confirm", {});
      this.applySeatBilling(billing);
      this.seatError.set(null);
      this.seatNotice.set({ kind: "success", message: $localize`Payment confirmed. Seats have been added.` });
    } catch (err) {
      const body = err instanceof ApiError ? err.body as { code?: string } | undefined : undefined;
      if (body?.code === "BILLING_PAYMENT_INCOMPLETE") {
        this.setSeatPaymentPendingNotice($localize`Payment submitted. We're finalising your invoice with Stripe. Seats haven't been added yet, and we'll add them automatically once the payment is fully confirmed.`);
      } else {
        this.seatError.set(extractErrorMessage(err));
      }
    }
  }

  private applySeatBilling(billing: BillingInfoResponse) {
    this.billingInfo.set(billing);
    this.desiredSeats.set(Math.max(billing.seatLimit, billing.usedSeats));
  }

  private async recoverCompletedSeatUpdate(target: number): Promise<boolean> {
    try {
      const billing = await this.api.get<BillingInfoResponse>("/billing/me");
      if (billing.seatLimit !== target) return false;
      this.applySeatBilling(billing);
      this.setSeatUpdateSuccessNotice(billing.seatLimit);
      return true;
    } catch {
      return false;
    }
  }

  private setSeatUpdateSuccessNotice(seatLimit: number) {
    this.seatError.set(null);
    this.seatNotice.set({
      kind: "success",
      message: icu($localize`Seat update confirmed. Your Pro plan now includes {count, plural, one {# purchased seat} other {# purchased seats}}.`, { count: seatLimit }),
    });
  }

  private setSeatPaymentPendingNotice(message: string) {
    this.seatNotice.set({ kind: "info", message, action: "refresh_status" });
  }

  async manageBilling(intent: BillingPortalIntent = "home") {
    if (!this.isHosted() || this.billingPortalBusy()) return;
    this.billingPortalBusy.set(intent);
    this.cancelError.set(null);
    this.upgradeError.set(null);
    try {
      const portal = await this.api.post<{ url: string }>("/billing/portal", { intent });
      window.location.assign(portal.url);
    } catch (err) {
      this.cancelError.set(extractErrorMessage(err));
    } finally {
      this.billingPortalBusy.set(null);
    }
  }

  async saveOrgName() {
    const next = this.orgName().trim();
    const current = this.client();
    if (!current || !next || next === current.name) return;
    this.orgNameSaving.set(true);
    this.orgError.set(null);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { name: next });
      this.applyClient(updated);
      this.toasts.success($localize`Organisation name saved.`);
      this.auth.updateUser((u) => ({ ...u, orgName: updated.name }));
    } catch (err) {
      this.orgError.set(extractErrorMessage(err));
    } finally {
      this.orgNameSaving.set(false);
    }
  }

  async saveCardTimingDefaults() {
    this.clearCardTimingDefaultsSaveTimer();
    const current = this.client();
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
      this.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", {
        defaultCompletedCardsActiveDays,
        defaultInactiveCardsDays,
      }));
      this.cardTimingDefaultsAutosave.markSaved();
    } catch (err) {
      this.defaultCompletedCardsActiveDays.set(current.defaultCompletedCardsActiveDays);
      this.defaultInactiveCardsDays.set(current.defaultInactiveCardsDays);
      this.cardTimingDefaultsAutosave.markError();
      this.cardTimingDefaultsError.set(extractErrorMessage(err));
    } finally {
      this.cardTimingDefaultsSaving.set(false);
    }
  }

  queueCardTimingDefaultsSave() {
    this.clearCardTimingDefaultsSaveTimer();
    this.cardTimingDefaultsSaveTimer = setTimeout(() => {
      this.cardTimingDefaultsSaveTimer = null;
      void this.saveCardTimingDefaults();
    }, WORKSPACE_DEFAULTS_SAVE_DEBOUNCE_MS);
  }

  saveCardTimingDefaultsNow() {
    if (!this.cardTimingDefaultsSaveTimer) return;
    this.clearCardTimingDefaultsSaveTimer();
    void this.saveCardTimingDefaults();
  }

  private clearCardTimingDefaultsSaveTimer() {
    if (!this.cardTimingDefaultsSaveTimer) return;
    clearTimeout(this.cardTimingDefaultsSaveTimer);
    this.cardTimingDefaultsSaveTimer = null;
  }

  async savePushEnabled() {
    const current = this.client();
    const next = this.pushEnabledDraft();
    if (!current || current.pushEnabled === next) return;

    this.pushSaving.set(true);
    this.pushError.set(null);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { pushEnabled: next });
      this.applyClient(updated);
      this.toasts.success(updated.pushEnabled ? $localize`Browser push enabled for this organisation.` : $localize`Browser push disabled for this organisation.`);
    } catch (err) {
      this.pushEnabledDraft.set(current.pushEnabled);
      this.pushError.set(extractErrorMessage(err));
    } finally {
      this.pushSaving.set(false);
    }
  }

  async saveRequireMfa() {
    const current = this.client();
    if (!current || current.requireMfa === this.requireMfaDraft()) return;
    this.requireMfaSaving.set(true); this.requireMfaError.set(null);
    try { this.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", { requireMfa: this.requireMfaDraft() })); }
    catch (err) { this.requireMfaDraft.set(current.requireMfa); this.requireMfaError.set(extractErrorMessage(err)); }
    finally { this.requireMfaSaving.set(false); }
  }

  async saveInProgressEnabled(next: boolean) {
    const current = this.client();
    if (!current || current.inProgressEnabled === next) return;
    this.inProgressEnabledDraft.set(next);
    this.inProgressEnabledSaving.set(true); this.inProgressEnabledError.set(null);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { inProgressEnabled: next });
      this.applyClient(updated);
      // Board events propagate the effective setting to other members and external guests.
      this.auth.updateUser((u) => ({ ...u, inProgressEnabled: updated.inProgressEnabled }));
    }
    catch (err) { this.inProgressEnabledDraft.set(current.inProgressEnabled); this.inProgressEnabledError.set(extractErrorMessage(err)); }
    finally { this.inProgressEnabledSaving.set(false); }
  }

  /**
   * Organisation master switches for dependencies and the timeline. Workspaces can also turn either
   * off for themselves; board events carry the new effective setting to every open board.
   */
  async savePlanningFeature(key: "dependenciesEnabled" | "timelineEnabled", next: boolean) {
    const current = this.client();
    if (!current || current[key] === next) return;
    const draft = key === "dependenciesEnabled" ? this.dependenciesEnabledDraft : this.timelineEnabledDraft;
    draft.set(next);
    this.planningFeatureSaving.set(true); this.planningFeatureError.set(null);
    try {
      this.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", { [key]: next }));
    }
    catch (err) { draft.set(current[key]); this.planningFeatureError.set(extractErrorMessage(err)); }
    finally { this.planningFeatureSaving.set(false); }
  }

  async saveMcpPolicy() {
    const current = this.client();
    if (!current || current.mcpPolicy === this.mcpPolicyDraft()) return;
    this.mcpPolicySaving.set(true); this.mcpPolicyError.set(null);
    try { this.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", { mcpPolicy: this.mcpPolicyDraft() })); }
    catch (err) { this.mcpPolicyDraft.set(current.mcpPolicy); this.mcpPolicyError.set(extractErrorMessage(err)); }
    finally { this.mcpPolicySaving.set(false); }
  }

  async uploadLogo(e: Event) {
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
      this.applyClient(updated);
      this.auth.updateUser((u) => ({ ...u, logoUrl: updated.logoUrl }));
    } catch (err) {
      this.logoError.set(extractErrorMessage(err));
    } finally {
      this.logoUploading.set(false);
      input.value = "";
    }
  }

  async deleteLogo() {
    this.logoError.set(null);
    this.logoUploading.set(true);
    try {
      const updated = await this.api.delete<PublicClientResponse>("/clients/me/logo");
      this.applyClient(updated);
      this.auth.updateUser((u) => ({ ...u, logoUrl: updated.logoUrl }));
    } catch (err) {
      this.logoError.set(extractErrorMessage(err));
    } finally {
      this.logoUploading.set(false);
    }
  }

  githubInstallHref(): string | null {
    return this.githubInstallHrefFromConfig(this.githubAppConfig());
  }

  githubRepositoryAccessLabel(installation: GitHubAppInstallationRow): string {
    if (installation.repositorySelection === "all") return $localize`All repositories`;
    const count = installation.repositories.length;
    if (count === 0) return $localize`No private repositories selected`;
    return icu($localize`{count, plural, one {# selected repository} other {# selected repositories}}`, { count });
  }

  private githubInstallHrefFromConfig(config: GitHubAppConfig | null): string | null {
    const url = config?.installUrl;
    if (!url) return null;
    const next = new URL(url);
    next.searchParams.set("state", "org");
    return next.toString();
  }

  private continueToGitHubInstall(config: GitHubAppConfig) {
    const href = this.githubInstallHrefFromConfig(config);
    if (href) window.location.assign(href);
  }

  async completePendingGitHubInstall() {
    const code = this.route.snapshot.queryParamMap.get("code");
    const installationId = this.route.snapshot.queryParamMap.get("installation_id");
    if ((!code && !installationId) || this.githubCompleting()) return;
    this.githubCompleting.set(true);
    this.githubError.set(null);
    try {
      // GitHub sends `code` on two different redirects: the manifest conversion redirect (code only)
      // and the post-install redirect when the App requests user authorization (code alongside
      // installation_id). Only the former is a manifest code; the latter is an OAuth code the
      // server needs to verify the installation binding.
      if (code && !installationId) {
        const config = await this.api.post<GitHubAppConfig>("/clients/me/github-app/manifest/complete", {
          code,
          state: this.route.snapshot.queryParamMap.get("state") ?? undefined,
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
      await this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { code: null, installation_id: null, setup_action: null, state: null, tab: "org" },
        queryParamsHandling: "merge",
        replaceUrl: true,
      });
    } catch (error) {
      this.githubError.set(extractErrorMessage(error));
    } finally {
      this.githubCompleting.set(false);
    }
  }

  async createGitHubAppFromManifest(event: Event) {
    event.preventDefault();
    if (!this.isSelfHosted()) return;
    const accountLogin = this.githubAccountLogin().trim();
    if (!accountLogin) return;
    const popup = window.open("", "_blank");
    if (!popup) {
      this.githubError.set($localize`Your browser blocked the GitHub setup window. Allow pop-ups for Kanera and try again.`);
      return;
    }
    popup.document.title = $localize`:Title of the pop-up window while it redirects to GitHub:Opening GitHub`;
    popup.document.body.textContent = OPENING_GITHUB_TEXT;

    this.githubManifestStarting.set(true);
    this.githubError.set(null);
    try {
      const response = await this.api.post<GitHubManifestResponse>("/clients/me/github-app/manifest", { accountLogin });
      this.submitGitHubManifest(response, popup);
    } catch (error) {
      popup.close();
      this.githubError.set(extractErrorMessage(error));
    } finally {
      this.githubManifestStarting.set(false);
    }
  }

  private submitGitHubManifest(manifestForm: GitHubManifestResponse, targetWindow: Window) {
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

  async disconnectGitHub() {
    const installation = this.githubInstallation();
    if (!installation) return;
    if (!await this.confirm.open({ title: $localize`Disconnect GitHub from ${installation.accountLogin}:account:?`, message: $localize`Kanera will keep the GitHub App configured so you can reinstall it without setting it up again.` })) return;
    this.githubError.set(null);
    try {
      await this.api.delete("/clients/me/github-app/installation");
      this.githubInstallation.set(null);
      const config = await this.api.get<GitHubAppConfig>("/clients/me/github-app/config");
      this.githubAppConfig.set(config);
    } catch (error) {
      this.githubError.set(extractErrorMessage(error));
    }
  }

  // Only available for self-hosted deployments that bootstrapped the app via the
  // manifest flow; env-configured deployments manage credentials through the environment.
  canForgetGitHubApp(): boolean {
    return this.isSelfHosted() && this.githubAppConfig()?.source === "manifest";
  }

  async forgetGitHubApp() {
    if (!this.isSelfHosted()) return;
    if (!await this.confirm.open({ title: $localize`Forget GitHub App setup?`, message: $localize`This removes the stored GitHub App credentials from Kanera. You will need to set up a new GitHub App to reconnect.` })) return;
    this.githubError.set(null);
    try {
      await this.api.delete("/clients/me/github-app");
      this.githubInstallation.set(null);
      this.githubAppConfig.set({ configured: false, installUrl: null, appSlug: null, source: null });
    } catch (error) {
      this.githubError.set(extractErrorMessage(error));
    }
  }

  async saveStorage() {
    if (!this.isSelfHosted()) return;
    const storageConfig = this.buildStorageConfig("settings");
    if (!storageConfig) return;

    this.storageError.set(null);
    this.storageSaving.set(true);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { storageConfig });
      this.applyClient(updated);
      this.toasts.success($localize`Storage settings saved.`);
    } catch (err) {
      this.storageError.set(extractErrorMessage(err));
    } finally {
      this.storageSaving.set(false);
    }
  }

  async testStorage() {
    if (!this.isSelfHosted()) return;
    const storageConfig = this.storageFromEnv() ? null : this.buildStorageConfig("test");
    if (!this.storageFromEnv() && (!storageConfig || storageConfig.kind !== "s3")) return;

    this.storageTestError.set(null);
    this.storageTesting.set(true);
    try {
      await this.api.post("/clients/me/storage/test", storageConfig ? { storageConfig } : {});
      this.toasts.success($localize`Storage test passed. Uploaded and deleted a 1KB test file.`);
    } catch (err) {
      this.storageTestError.set(extractErrorMessage(err));
    } finally {
      this.storageTesting.set(false);
    }
  }

  async saveSmtp() {
    if (!this.isSelfHosted()) return;
    const smtpConfig = this.buildSmtpConfig();
    if (!smtpConfig) return;
    this.smtpError.set(null);
    this.smtpSaving.set(true);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { smtpConfig });
      this.applyClient(updated);
      this.toasts.success($localize`SMTP settings saved.`);
    } catch (err) {
      this.smtpError.set(extractErrorMessage(err));
    } finally {
      this.smtpSaving.set(false);
    }
  }

  async resetSmtpToEnv() {
    if (!this.isSelfHosted()) return;
    this.smtpError.set(null);
    this.smtpSaving.set(true);
    try {
      const updated = await this.api.patch<PublicClientResponse>("/clients/me", { smtpConfig: null });
      this.applyClient(updated);
      this.toasts.success(updated.smtpConfigSource === "env" ? $localize`Using Docker environment SMTP settings.` : $localize`SMTP settings cleared.`);
    } catch (err) {
      this.smtpError.set(extractErrorMessage(err));
    } finally {
      this.smtpSaving.set(false);
    }
  }

  async testSmtp() {
    if (!this.isSelfHosted()) return;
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
      this.smtpTestError.set(extractErrorMessage(err));
    } finally {
      this.smtpTesting.set(false);
    }
  }

  toggleSmtpTestPopover() {
    if (this.smtpTesting()) return;
    this.smtpTestOpen.update((open) => !open);
    if (!this.smtpTestTo()) this.smtpTestTo.set(this.user()?.email ?? "");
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

  private buildStorageConfig(errorTarget: "settings" | "test" = "settings"): StorageConfig | null {
    if (this.storageKind() === "local") {
      return { kind: "local" };
    }

    const region = this.s3Region().trim();
    const bucket = this.s3Bucket().trim();
    const accessKeyId = this.s3AccessKeyId().trim();
    const typedSecret = this.s3SecretAccessKey();
    const endpoint = this.s3Endpoint().trim();
    const publicUrlPrefix = this.s3PublicUrlPrefix().trim();

    if (!region || !bucket || (!accessKeyId && !this.s3AccessKeyIsSaved())) {
      this.setStorageError(errorTarget, $localize`Region, bucket, and access key are required.`);
      return null;
    }

    if (!typedSecret && !this.s3SecretIsSaved()) {
      this.setStorageError(errorTarget, $localize`Secret access key is required.`);
      return null;
    }

    return {
      kind: "s3",
      region,
      bucket,
      accessKeyId: accessKeyId || "***",
      secretAccessKey: typedSecret || "***",
      ...(endpoint ? { endpoint } : {}),
      ...(publicUrlPrefix ? { publicUrlPrefix } : {}),
    };
  }

  private setSmtpError(target: "settings" | "test", message: string) {
    if (target === "test") {
      this.smtpTestError.set(message);
    } else {
      this.smtpError.set(message);
    }
  }

  private setStorageError(target: "settings" | "test", message: string) {
    if (target === "test") {
      this.storageTestError.set(message);
    } else {
      this.storageError.set(message);
    }
  }
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const body = err.body as { message?: string } | undefined;
    return body?.message ?? $localize`Request failed (${err.status}:status:)`;
  }
  return err instanceof Error ? err.message : $localize`Something went wrong.`;
}
