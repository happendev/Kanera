import { computed, provideZonelessChangeDetection, signal, type WritableSignal } from "@angular/core";
import type { ComponentFixture } from "@angular/core/testing";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { provideRouter, Router, withComponentInputBinding } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import type { Entitlements, NotificationSettingsResponse, PlanUsageResponse, SignInMethodsResponse, StorageFilesResponse, StorageOverviewResponse } from "@kanera/shared/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../../core/api/api.client";
import type { AuthUser } from "../../core/auth/auth.service";
import { AuthService } from "../../core/auth/auth.service";
import { PublicAuthClient } from "../../core/auth/public-auth.client";
import { BrowserPushService } from "../../core/notifications/browser-push.service";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { SocketStub } from "../../../test/socket-stub";
import { SocketService } from "../../core/realtime/socket.service";
import { ThemeService } from "../../core/theme/theme.service";
import { ConfirmService } from "../../shared/confirm.service";
import { SeatPaymentService } from "../../shared/seat-payment.service";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { AccountSettingsPage } from "./account-settings.page";
import { ACCOUNT_SETTINGS_CHILD_ROUTES } from "./account-settings.routes";
import { AccountSettingsNotificationsPage } from "./notifications/notifications.page";
import { AccountSettingsUsersPage } from "./users/users.page";
import { AccountSettingsPlanPage } from "./account-plan/account-plan.page";
import { AccountSettingsOrgPage } from "./org/org.page";
import { AccountSettingsProfilePage } from "./profile/profile.page";
import { AccountSettingsIntegrationsPage } from "./integrations/integrations.page";

describe("AccountSettingsPage", () => {
  let harness: RouterTestingHarness;
  let fixture: ComponentFixture<unknown>;
  let entitlements: WritableSignal<Entitlements>;
  let maxOrgMembers: WritableSignal<number | null>;
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  let confirmOpen: ReturnType<typeof vi.fn>;
  let seatPaymentOpen: ReturnType<typeof vi.fn>;
  let authRefresh: ReturnType<typeof vi.fn>;
  let authSetSession: ReturnType<typeof vi.fn>;
  let socketDisconnect: ReturnType<typeof vi.fn>;
  let socket: SocketStub;
  let user: WritableSignal<AuthUser | null>;
  let isOrgAdmin: WritableSignal<boolean>;
  let routerNavigate: ReturnType<typeof vi.fn>;
  let offlineCacheClear: ReturnType<typeof vi.fn>;
  let upgradePromptOpen: ReturnType<typeof vi.fn>;
  let activeSettingsRoute: string;
  let currentClient: unknown;
  let billingSeatCount: number;
  let billingSeatLimit: number;
  let orgUsersResponse: unknown[];
  let orgGuestSeatsResponse: unknown[];
  let archivedWorkspacesResponse: unknown[];
  let storageOverviewResponse: StorageOverviewResponse;
  let planUsageResponse: PlanUsageResponse;
  let storageFilesResponse: StorageFilesResponse;
  let emailVerificationEnabled: boolean;
  let githubConfigResponse: unknown;
  let githubInstallationResponse: unknown;
  let notificationSettingsResponse: NotificationSettingsResponse;
  let workspacesResponse: Array<{ id: string; name: string }>;
  let notificationBoardsResponse: Array<{
    id: string;
    name: string;
    workspaceId: string;
    workspaceName: string;
    workspaceKind: "standard" | "board";
    clientId: string;
    clientName: string;
  }>;

  const hostedClient = {
    id: "client-1",
    name: "Acme",
    logoUrl: null,
    deploymentMode: "hosted" as const,
    pushEnabled: false,
    requireMfa: false,
    defaultCompletedCardsActiveDays: 35,
    defaultInactiveCardsDays: 14,
    storageConfig: { kind: "local" as const },
    storageConfigSource: "env" as const,
    smtpConfig: null,
    smtpConfigSource: null,
    // annualCents is the per-seat yearly total, not a monthly equivalent.
    proPricing: { monthlyCents: 500, annualCents: 4900 },
    freePlanLimits: { maxBoards: 3, maxOrgMembers: 4, maxEnabledAutomations: 3, maxRepeatingCards: 3, maxAutomationExecutionsPerMonth: 100 },
  };
  const selfHostedClient = {
    ...hostedClient,
    deploymentMode: "self_hosted" as const,
    proPricing: null,
    freePlanLimits: null,
  };

  beforeEach(async () => {
    user = signal<AuthUser | null>({
      id: "user-1",
      clientId: "client-1",
      email: "owner@example.com",
      displayName: "Owner",
      avatarUrl: null,
      orgName: "Acme",
      logoUrl: null,
      deploymentMode: "hosted",
      hasWorkspace: true,
      role: "owner",
      timezone: "UTC",
      storageUsage: {
        usedBytes: 512 * 1024 * 1024,
        quotaBytes: 1024 * 1024 * 1024,
        remainingBytes: 512 * 1024 * 1024,
        limited: true,
        maxFileBytes: 250 * 1024 * 1024,
      },
    });
    entitlements = signal<Entitlements>({
      tier: "trial",
      trialEndsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      limited: false,
      maxBoards: null,
      maxOrgMembers: null,
      maxEnabledAutomations: null,
      maxRepeatingCards: null,
      maxAutomationExecutionsPerMonth: null,
      guestsAllowed: true,
      serviceAgentsAllowed: true,
      apiRequestsPerSecond: 20,
      apiRequestsPerMinute: 400,
      webhooksAllowed: true,
    });
    maxOrgMembers = signal<number | null>(null);
    isOrgAdmin = signal(true);
    routerNavigate = vi.fn();
    offlineCacheClear = vi.fn(async () => undefined);
    currentClient = hostedClient;
    billingSeatCount = 1;
    billingSeatLimit = billingSeatCount;
    orgUsersResponse = [];
    orgGuestSeatsResponse = [];
    archivedWorkspacesResponse = [];
    storageOverviewResponse = {
      usage: { usedBytes: 210 * 1024 * 1024, quotaBytes: 250 * 1024 * 1024, remainingBytes: 40 * 1024 * 1024, limited: true, maxFileBytes: 5 * 1024 * 1024 },
      warningPercent: 80,
      categories: [
        { key: "cards", bytes: 200 * 1024 * 1024, count: 12 },
        { key: "notes", bytes: 9 * 1024 * 1024, count: 2 },
        { key: "personal", bytes: 1024 * 1024, count: 1 },
      ],
      workspaces: [{ workspaceId: "workspace-1", name: "Workspace", kind: "standard", bytes: 209 * 1024 * 1024, count: 14 }],
    };
    // Tests that exercise the meters set their own payload; the rest render no usage block.
    planUsageResponse = { tier: null, meters: [] };
    storageFilesResponse = {
      total: 1,
      totalBytes: 40 * 1024 * 1024,
      items: [{
        kind: "card",
        id: "019ed5a7-8b12-7e60-8599-3f0069ce7281",
        fileName: "launch-video.mp4",
        mimeType: "video/mp4",
        byteSize: 40 * 1024 * 1024,
        createdAt: "2026-01-02T10:00:00.000Z",
        uploadedByName: "Priya",
        workspaceId: "workspace-1",
        workspaceName: "Workspace",
        workspaceKind: "standard",
        boardId: "019ed5a7-8b12-7e60-8599-3f0069ce7282",
        boardName: "Roadmap",
        cardId: "019ed5a7-8b12-7e60-8599-3f0069ce7283",
        cardKey: "DEV-7",
        organisationKey: "0123456789ABCDEF",
        cardTitle: "Launch",
        noteId: null,
        noteTitle: null,
        archived: true,
      }],
    };
    emailVerificationEnabled = false;
    githubConfigResponse = { configured: false, installUrl: null, appSlug: null, source: null };
    githubInstallationResponse = null;
    notificationSettingsResponse = {
      emailEnabled: true,
      pushEnabled: false,
      watchedActivityOutbound: false,
      lifecycleEmail: true,
      push: { status: "system-disabled", registrationEnabled: false, enabled: false, publicKey: null },
      personalChannels: {
        destinationPolicy: "public-https",
        ntfy: { enabled: false, configured: false, serverUrl: null, topic: null, tokenConfigured: false },
        gotify: { enabled: false, configured: false, serverUrl: null, tokenConfigured: false },
        webhook: { enabled: false, configured: false, url: null, secretConfigured: false },
      },
      types: {
        cardAssigned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardCommentAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        commentMentioned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardDueDateChanged: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardOverdue: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardReminder: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        reactionAdded: { email: false, push: true, ntfy: true, gotify: true, webhook: true },
        cardDependency: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      },
      workspaceRules: [],
    };
    workspacesResponse = [{ id: "workspace-1", name: "Workspace" }];
    notificationBoardsResponse = [{
      id: "board-1",
      name: "Roadmap",
      workspaceId: "workspace-1",
      workspaceName: "Workspace",
      workspaceKind: "standard",
      clientId: "client-1",
      clientName: "Acme",
    }];
    api = {
      get: vi.fn(async (path: string) => {
        if (path === "/auth/config") return { emailVerificationEnabled };
        if (path === "/auth/mfa") return { enabled: false };
        if (path === "/auth/me/sign-in-methods") return { hasPassword: true, identities: [] } satisfies SignInMethodsResponse;
        if (path === "/clients/me") return currentClient;
        if (path === "/billing/me") {
          return {
            billingStatus: entitlements().tier === "paid" ? "active" : entitlements().tier === "trial" ? "trialing" : "none",
            billingInterval: "monthly",
            seatCount: billingSeatCount,
            usedSeats: billingSeatCount,
            seatLimit: billingSeatLimit,
            hasStripeCustomer: entitlements().tier === "paid",
            hasStripeSubscription: entitlements().tier === "paid",
            currentPeriodEnd: null,
            proPricing: hostedClient.proPricing,
          };
        }
        if (path === "/clients/me/users") return orgUsersResponse;
        if (path === "/clients/me/guest-seats") return orgGuestSeatsResponse;
        if (path === "/clients/me/invites") return [];
        if (path === "/workspaces") return workspacesResponse;
        if (path === "/clients/me/archived-workspaces") return archivedWorkspacesResponse;
        if (path === "/clients/me/storage") return storageOverviewResponse;
        if (path === "/clients/me/plan-usage") return planUsageResponse;
        if (path.startsWith("/clients/me/storage/files")) return storageFilesResponse;
        if (path === "/clients/me/github-app/config") return githubConfigResponse;
        if (path === "/clients/me/github-app/installation") return githubInstallationResponse;
        if (path === "/notifications/settings") return notificationSettingsResponse;
        if (path === "/boards") return notificationBoardsResponse;
        return [];
      }),
      post: vi.fn(async () => ({ url: "https://checkout.stripe.test/session" })),
      patch: vi.fn(async (path: string) => path === "/notifications/settings" ? notificationSettingsResponse : {}),
      put: vi.fn(async (_path: string, body: Record<string, unknown>) => ({ workspaceId: "workspace-1", ...body })),
      delete: vi.fn(async () => ({})),
    };
    authRefresh = vi.fn(async () => "fresh-token");
    authSetSession = vi.fn();
    socketDisconnect = vi.fn();
    socket = new SocketStub();
    confirmOpen = vi.fn(async () => true);
    seatPaymentOpen = vi.fn(async () => ({ status: "succeeded" }));
    upgradePromptOpen = vi.fn(async () => undefined);

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter(
          [
            { path: "settings", component: AccountSettingsPage, children: ACCOUNT_SETTINGS_CHILD_ROUTES },
            { path: "login", component: AccountSettingsPage },
          ],
          withComponentInputBinding(),
        ),
        { provide: ApiClient, useValue: api },
        { provide: PublicAuthClient, useValue: { get: vi.fn(async () => Response.json({ signInProviders: [] })) } },
        {
          provide: AuthService,
          useValue: {
            user: user.asReadonly(),
            isOrgAdmin: isOrgAdmin.asReadonly(),
            isOrgOwner: signal(true).asReadonly(),
            entitlements: entitlements.asReadonly(),
            webhooksAllowed: computed(() => entitlements().webhooksAllowed),
            maxBoards: signal(null).asReadonly(),
            maxOrgMembers: maxOrgMembers.asReadonly(),
            updateUser: vi.fn(),
            refresh: authRefresh,
            setSession: authSetSession,
            broadcastLogout: vi.fn(),
            clearSession: vi.fn(),
          },
        },
        { provide: ConfirmService, useValue: { open: confirmOpen } },
        { provide: OfflineCacheService, useValue: { clearAll: offlineCacheClear } },
        { provide: SeatPaymentService, useValue: { open: seatPaymentOpen } },
        { provide: UpgradePromptService, useValue: { open: upgradePromptOpen } },
        {
          provide: BrowserPushService,
          useValue: {
            initialise: vi.fn(),
            loading: signal(false),
            busy: signal(false),
            unsupportedReason: signal(null),
            permission: signal("default"),
            statusMessage: vi.fn(() => ""),
            statusBadge: vi.fn(() => ""),
            permissionLabel: vi.fn(() => ""),
          },
        },
        { provide: SocketService, useValue: { activeWorkspaceIds: signal(new Set<string>()), connect: vi.fn(() => socket.asSocket()), joinWorkspace: vi.fn(() => vi.fn()), disconnect: socketDisconnect } },
        { provide: ThemeService, useValue: { theme: signal("dark"), accent: signal("default"), accentOptions: signal([]), isDark: signal(true), setTheme: vi.fn(), setAccent: vi.fn() } },
      ],
    }).compileComponents();
    const router = TestBed.inject(Router);
    routerNavigate = vi.spyOn(router, "navigate") as unknown as ReturnType<typeof vi.fn>;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function settingsPage(): AccountSettingsPage {
    return fixture.debugElement.query(By.directive(AccountSettingsPage)).componentInstance as AccountSettingsPage;
  }

  function notificationsTab() {
    return (fixture.debugElement.query(By.directive(AccountSettingsNotificationsPage)).componentInstance as AccountSettingsNotificationsPage).settings;
  }

  function usersTab() {
    return (fixture.debugElement.query(By.directive(AccountSettingsUsersPage)).componentInstance as AccountSettingsUsersPage).settings;
  }

  function planTab() {
    return (fixture.debugElement.query(By.directive(AccountSettingsPlanPage)).componentInstance as AccountSettingsPlanPage).settings;
  }

  function orgTab() {
    return fixture.debugElement.query(By.directive(AccountSettingsOrgPage)).componentInstance as AccountSettingsOrgPage;
  }

  function profileTab() {
    return fixture.debugElement.query(By.directive(AccountSettingsProfilePage)).componentInstance as AccountSettingsProfilePage;
  }

  function integrationsTab() {
    return fixture.debugElement.query(By.directive(AccountSettingsIntegrationsPage)).componentInstance as AccountSettingsIntegrationsPage;
  }

  async function createPage() {
    harness = await RouterTestingHarness.create(`/settings/${activeSettingsRoute}`);
    fixture = harness.fixture;
    harness.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(settingsPage().client()).not.toBeNull());
    if (currentClient === hostedClient) {
      await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/billing/me"));
    }
    harness.detectChanges();
    await fixture.whenStable();
    harness.detectChanges();
  }

  async function navigateToSettingsRoute(route: string) {
    activeSettingsRoute = route;
    await harness.navigateByUrl(`/settings/${route}`);
    harness.detectChanges();
    await fixture.whenStable();
    harness.detectChanges();
  }

  it("preserves notification drafts when the session renews but reloads for a different organisation", async () => {
    activeSettingsRoute = "notifications";
    await createPage();
    const page = notificationsTab();
    await vi.waitFor(() => expect(page.notificationSettingsLoading()).toBe(false));
    page.ntfyTopic.set("unsaved-topic");
    api.get.mockClear();

    user.update((current) => ({ ...current!, displayName: "Updated name" }));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(api.get).not.toHaveBeenCalledWith("/notifications/settings");
    expect(page.notificationSettingsLoading()).toBe(false);
    expect(page.ntfyTopic()).toBe("unsaved-topic");

    user.update((current) => ({ ...current!, activeClientId: "client-2" }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(api.get).toHaveBeenCalledWith("/notifications/settings");
  });

  it("renders, saves, and resets a workspace notification rule", async () => {
    activeSettingsRoute = "notifications";
    await createPage();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/boards"));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("Workspace rules");
    expect(root.textContent).toContain("Using account defaults");
    expect(root.textContent).toContain("Add workspace rule");
    expect(root.querySelector(".workspace-rule-editor")).toBeNull();
    expect(root.querySelector(".workspace-rule-card")).toBeNull();

    const component = notificationsTab();
    const group = component.notificationWorkspaceGroups()[0]!;
    component.editWorkspaceRule(group);
    // Each change autosaves. The second change lands while the first PUT is in flight, so it is
    // queued and the full draft is re-sent once the first settles.
    const first = component.setWorkspaceRuleChannel(group.workspaceId, "push", false);
    const second = component.setWorkspaceRuleTypeChannel(group.workspaceId, "cardAssigned", "email", false);
    fixture.detectChanges();
    expect(root.textContent).toContain("This rule applies to every board in the workspace");
    expect(root.textContent).toContain("Done");
    expect(root.textContent).not.toContain("Save rule");
    await Promise.all([first, second]);
    await fixture.whenStable();

    expect(api.put).toHaveBeenLastCalledWith("/notifications/settings/workspaces/workspace-1", {
      paused: false,
      types: {
        cardAssigned: { email: false, push: false, ntfy: true, gotify: true, webhook: true },
        cardCommentAdded: { email: true, push: false, ntfy: true, gotify: true, webhook: true },
        commentMentioned: { email: true, push: false, ntfy: true, gotify: true, webhook: true },
        cardDueDateChanged: { email: true, push: false, ntfy: true, gotify: true, webhook: true },
        cardOverdue: { email: true, push: false, ntfy: true, gotify: true, webhook: true },
        cardReminder: { email: true, push: false, ntfy: true, gotify: true, webhook: true },
        reactionAdded: { email: true, push: false, ntfy: true, gotify: true, webhook: true },
        cardDependency: { email: true, push: false, ntfy: true, gotify: true, webhook: true },
      },
    });
    expect(component.notificationSettings()?.workspaceRules).toHaveLength(1);
    fixture.detectChanges();
    expect(root.textContent).toContain("6/7 types");

    await component.resetWorkspaceRule(group.workspaceId);
    expect(api.delete).toHaveBeenCalledWith("/notifications/settings/workspaces/workspace-1");
    expect(component.notificationSettings()?.workspaceRules).toEqual([]);
  });

  it("rolls a workspace rule draft back when saving fails", async () => {
    activeSettingsRoute = "notifications";
    await createPage();
    const component = notificationsTab();
    const group = component.notificationWorkspaceGroups()[0]!;
    api.put.mockRejectedValueOnce(new Error("Save failed"));

    await component.setWorkspaceRuleTypeChannel(group.workspaceId, "cardAssigned", "email", false);

    expect(component.workspaceRuleDraft(group.workspaceId).types.cardAssigned.email).toBe(true);
    expect(component.notificationSettingsError()).toBe("Save failed");
    expect(component.workspaceRuleAutosave.state()).toBe("error");
  });

  it("keeps an annual deep-link selected when the reused settings parent loads monthly billing", async () => {
    activeSettingsRoute = "account-plan";
    await createPage();
    expect(settingsPage().billingInterval()).toBe("monthly");

    await harness.navigateByUrl("/settings/account-plan?billing=annual");
    fixture.detectChanges();
    await fixture.whenStable();

    expect(settingsPage().billingInterval()).toBe("annual");
  });

  it("blocks an over-limit invite in the handler and opens the five-person annual prompt", async () => {
    entitlements.update((current) => ({ ...current, tier: "free", trialEndsAt: null, limited: true, maxOrgMembers: 4 }));
    maxOrgMembers.set(4);
    billingSeatCount = 4;
    billingSeatLimit = 4;
    orgUsersResponse = Array.from({ length: 4 }, (_, index) => ({
      id: `user-${index + 1}`,
      email: `person-${index + 1}@example.com`,
      displayName: `Person ${index + 1}`,
      avatarUrl: null,
      role: index === 0 ? "owner" : "member",
      createdAt: new Date().toISOString(),
      suspendedAt: null,
      workspaces: [],
    }));
    activeSettingsRoute = "users";
    await createPage();
    await vi.waitFor(() => expect(usersTab().memberLimitReached()).toBe(true));
    const createInviteButton = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button[type="submit"]')]
      .find((button) => button.textContent?.includes("Create invite"));
    expect(createInviteButton?.disabled).toBe(false);
    api.post.mockClear();

    await usersTab().createInvite(new Event("submit"));

    expect(api.post).not.toHaveBeenCalled();
    expect(upgradePromptOpen).toHaveBeenCalledWith({ reason: "member", source: "organisation_users", projectedSeats: 5 });
  });

  it("creates an invite for a standalone-board organisation with its only board preselected and no workspace", async () => {
    // A "Create a board" onboarding leaves the organisation with one standalone board and no
    // workspace. The invite must still be creatable, and default to that board.
    notificationBoardsResponse = [{
      id: "board-solo",
      name: "Launch plan",
      workspaceId: "hidden-workspace",
      workspaceName: "Launch plan",
      workspaceKind: "board",
      clientId: "client-1",
      clientName: "Acme",
    }, {
      id: "board-elsewhere",
      name: "Other organisation board",
      workspaceId: "workspace-x",
      workspaceName: "Elsewhere",
      workspaceKind: "standard",
      clientId: "client-2",
      clientName: "Other",
    }];
    workspacesResponse = [];
    api.post.mockImplementation(async () => ({ id: "invite-1", token: "raw-token" }));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => undefined) } });
    activeSettingsRoute = "users";
    await createPage();
    const page = usersTab();
    await vi.waitFor(() => expect(page.inviteBoards()).toHaveLength(1));
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.textContent).toContain("Board access");
    expect(host.textContent).not.toContain("Workspace access");
    expect(host.textContent).not.toContain("Other organisation board");
    const boardCheckbox = [...host.querySelectorAll<HTMLLabelElement>(".ws-grant-check")]
      .find((label) => label.textContent?.includes("Launch plan"))!.querySelector("input")!;
    expect(boardCheckbox.checked).toBe(true);
    // A standalone board's hidden workspace is never named.
    expect(host.querySelector(".ws-grant-context")).toBeNull();

    await page.createInvite(new Event("submit"));

    expect(page.inviteError()).toBeNull();
    expect(api.post).toHaveBeenCalledWith("/clients/me/invites", {
      orgRole: "member",
      expiresInDays: 7,
      workspaces: [],
      boards: [{ boardId: "board-solo", role: "editor" }],
    });
    expect(page.createdInviteUrl()).toContain("/signup?invite=raw-token");
    // The single board stays the default for the next invite.
    expect(page.inviteBoards()[0]!.selected).toBe(true);
  });

  it("grants chosen boards with their role and leaves boards off admin invites", async () => {
    notificationBoardsResponse = [
      { id: "board-a", name: "Roadmap", workspaceId: "workspace-1", workspaceName: "Workspace", workspaceKind: "standard", clientId: "client-1", clientName: "Acme" },
      { id: "board-b", name: "Hiring", workspaceId: "hidden-b", workspaceName: "Hiring", workspaceKind: "board", clientId: "client-1", clientName: "Acme" },
    ];
    api.post.mockImplementation(async () => ({ id: "invite-1", token: "raw-token" }));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => undefined) } });
    activeSettingsRoute = "users";
    await createPage();
    const page = usersTab();
    await vi.waitFor(() => expect(page.inviteBoards()).toHaveLength(2));
    // With more than one board nothing is assumed.
    expect(page.inviteBoards().every((board) => !board.selected)).toBe(true);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector(".ws-grant-context")?.textContent).toBe("Workspace");

    page.toggleInviteBoard("board-b");
    page.setInviteBoardRole("board-b", "observer");
    await page.createInvite(new Event("submit"));
    expect(api.post).toHaveBeenLastCalledWith("/clients/me/invites", expect.objectContaining({
      orgRole: "member",
      workspaces: [],
      boards: [{ boardId: "board-b", role: "observer" }],
    }));

    page.inviteOrgRole.set("admin");
    page.toggleInviteBoard("board-a");
    fixture.detectChanges();
    expect(host.textContent).toContain("Organisation admins can open every board.");
    expect(host.textContent).not.toContain("Board access");
    await page.createInvite(new Event("submit"));
    expect(api.post).toHaveBeenLastCalledWith("/clients/me/invites", expect.objectContaining({ orgRole: "admin", boards: [] }));
  });

  it("starts Free checkout from used seats instead of the Free allowance", async () => {
    billingSeatCount = 2;
    billingSeatLimit = 4;
    activeSettingsRoute = "account-plan";
    entitlements.set({
      tier: "free",
      trialEndsAt: null,
      limited: true,
      maxBoards: 3,
      maxOrgMembers: 4,
      maxEnabledAutomations: 1,
      maxRepeatingCards: 1,
      maxAutomationExecutionsPerMonth: 100,
      guestsAllowed: false,
      serviceAgentsAllowed: false,
      apiRequestsPerSecond: 5,
      apiRequestsPerMinute: 60,
      webhooksAllowed: false,
    });
    await createPage();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("$10/mo total");
    expect(root.textContent).toContain("2 seats at $5/user/mo");

    const upgrade = Array.from(root.querySelectorAll("button")).find((button) => button.textContent?.includes("Upgrade to Pro")) as HTMLButtonElement;
    upgrade.click();
    await fixture.whenStable();

    expect(api.post).toHaveBeenCalledWith("/billing/checkout", { interval: "monthly", seatLimit: 2 });
  });

  it("does not allow manually entering fewer seats than are already used", async () => {
    activeSettingsRoute = "account-plan";
    billingSeatCount = 4;
    billingSeatLimit = 5;
    await createPage();
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    await navigateToSettingsRoute("account-plan");

    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>("input[aria-label='Purchased seats']");
    expect(input).toBeTruthy();
    expect(input!.min).toBe("4");

    planTab().decDesiredSeats();
    fixture.detectChanges();
    expect(planTab().desiredSeats()).toBe(4);
    expect(input!.value).toBe("4");

    input!.value = "1";
    input!.dispatchEvent(new Event("input"));
    fixture.detectChanges();

    expect(planTab().desiredSeats()).toBe(4);
    expect(input!.value).toBe("4");
  });

  it("offers payment-method recovery when a seat increase needs payment action", async () => {
    activeSettingsRoute = "account-plan";
    billingSeatCount = 2;
    billingSeatLimit = 2;
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    api.post
      .mockRejectedValueOnce(new ApiError(402, {
        code: "BILLING_PAYMENT_ACTION_REQUIRED",
        message: "Your payment method needs attention before we can add seats. Update your payment method, then try again.",
        portalIntent: "payment_method",
      }))
      .mockResolvedValueOnce({ url: "https://billing.stripe.test/payment-method" });
    await createPage();
    await navigateToSettingsRoute("account-plan");

    planTab().incDesiredSeats();
    fixture.detectChanges();
    const updateButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Update seats"));
    expect(updateButton).toBeTruthy();
    updateButton!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("We couldn't charge your payment method.");
    expect(planTab().seatNotice()?.kind).toBe("error");
    expect(planTab().seatNotice()?.action).toBe("payment_method");
    const paymentButton = Array.from(root.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Update payment method"));
    expect(paymentButton).toBeTruthy();

    paymentButton!.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(api.post).toHaveBeenNthCalledWith(1, "/billing/seats", { seatLimit: 3 });
    expect(api.post).toHaveBeenNthCalledWith(2, "/billing/portal", { intent: "payment_method" });
  });

  it("recognises a completed seat update after a gateway timeout", async () => {
    activeSettingsRoute = "account-plan";
    billingSeatCount = 2;
    billingSeatLimit = 2;
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    api.post.mockImplementationOnce(async () => {
      // The proxy loses the mutation response after the server has persisted the new capacity.
      billingSeatLimit = 3;
      throw new ApiError(504, { message: "Gateway Timeout" });
    });
    await createPage();
    await navigateToSettingsRoute("account-plan");

    planTab().incDesiredSeats();
    await planTab().updateSeats(planTab().desiredSeats());
    fixture.detectChanges();

    expect(api.get).toHaveBeenCalledWith("/billing/me");
    expect(planTab().purchasedSeats()).toBe(3);
    expect(planTab().seatError()).toBeNull();
    expect(planTab().seatNotice()).toEqual({
      kind: "success",
      message: "Seat update confirmed. Your Pro plan now includes 3 purchased seats.",
    });
  });

  it("confirms a paid seat increase before updating purchased seats", async () => {
    activeSettingsRoute = "account-plan";
    billingSeatCount = 2;
    billingSeatLimit = 2;
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    api.post
      .mockResolvedValueOnce({
        billingStatus: "active",
        billingInterval: "monthly",
        seatCount: 2,
        usedSeats: 2,
        seatLimit: 2,
        hasStripeCustomer: true,
        hasStripeSubscription: true,
        currentPeriodEnd: null,
        proPricing: hostedClient.proPricing,
        paymentConfirmation: { clientSecret: "pi_secret", publishableKey: "pk_test" },
      })
      .mockResolvedValueOnce({
        billingStatus: "active",
        billingInterval: "monthly",
        seatCount: 2,
        usedSeats: 2,
        seatLimit: 3,
        hasStripeCustomer: true,
        hasStripeSubscription: true,
        currentPeriodEnd: null,
        proPricing: hostedClient.proPricing,
      });
    await createPage();
    await navigateToSettingsRoute("account-plan");

    planTab().incDesiredSeats();
    fixture.detectChanges();
    const updateButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Update seats"));
    updateButton!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.post).toHaveBeenNthCalledWith(1, "/billing/seats", { seatLimit: 3 });
    expect(seatPaymentOpen).toHaveBeenCalledWith(expect.objectContaining({ clientSecret: "pi_secret", publishableKey: "pk_test" }));
    expect(api.post).toHaveBeenNthCalledWith(2, "/billing/seats/confirm", {});
    expect(planTab().purchasedSeats()).toBe(3);
    expect(planTab().seatError()).toBeNull();
    expect(planTab().seatNotice()).toEqual({ kind: "success", message: "Payment confirmed. Seats have been added." });
  });

  it("keeps purchased seats unchanged while a seat payment is pending", async () => {
    activeSettingsRoute = "account-plan";
    billingSeatCount = 2;
    billingSeatLimit = 2;
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    seatPaymentOpen.mockResolvedValueOnce({ status: "pending" });
    api.post
      .mockResolvedValueOnce({
        billingStatus: "active",
        billingInterval: "monthly",
        seatCount: 2,
        usedSeats: 2,
        seatLimit: 2,
        hasStripeCustomer: true,
        hasStripeSubscription: true,
        currentPeriodEnd: null,
        proPricing: hostedClient.proPricing,
        paymentConfirmation: { clientSecret: "pi_secret", publishableKey: "pk_test" },
      })
      .mockResolvedValueOnce({
        billingStatus: "active",
        billingInterval: "monthly",
        seatCount: 2,
        usedSeats: 2,
        seatLimit: 3,
        hasStripeCustomer: true,
        hasStripeSubscription: true,
        currentPeriodEnd: null,
        proPricing: hostedClient.proPricing,
      });
    await createPage();
    await navigateToSettingsRoute("account-plan");

    planTab().incDesiredSeats();
    fixture.detectChanges();
    const updateButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Update seats"));
    updateButton!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/billing/seats", { seatLimit: 3 });
    expect(planTab().purchasedSeats()).toBe(2);
    expect(planTab().seatError()).toBeNull();
    expect(planTab().seatNotice()?.kind).toBe("info");
    expect(planTab().seatNotice()?.action).toBe("refresh_status");
    expect((fixture.nativeElement as HTMLElement).textContent).toContain("Payment submitted.");

    const refreshButton = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.includes("Refresh status"));
    expect(refreshButton).toBeTruthy();
    refreshButton!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.post).toHaveBeenNthCalledWith(2, "/billing/seats/confirm", {});
    expect(planTab().purchasedSeats()).toBe(3);
    expect(planTab().seatNotice()).toEqual({ kind: "success", message: "Payment confirmed. Seats have been added." });
  });

  it("keeps hosted billing out of the Organisation tab", async () => {
    activeSettingsRoute = "org";
    await createPage();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("Organisation name");
    expect(text).not.toContain("GitHub App");
    expect(text).not.toContain("Enable push message");
    expect(text).not.toContain("Allow browser push for this organisation");
    expect(text).not.toContain("Current plan");
    expect(text).not.toContain("Upgrade to Pro");
    expect(text).not.toContain("Cancel plan");
  });

  it("requires the organisation name before requesting permanent deletion", async () => {
    activeSettingsRoute = "org";
    confirmOpen.mockResolvedValueOnce(false);
    await createPage();
    api.delete.mockClear();

    await orgTab().deleteOrganisation();

    expect(confirmOpen).toHaveBeenCalledWith({
      title: 'Delete organisation "Acme"?',
      message: "This permanently deletes every workspace, standalone board, card, setting, and stored file.",
      confirmLabel: "Delete organisation",
      confirmationText: "Acme",
    });
    expect(api.delete).not.toHaveBeenCalled();
    expect(offlineCacheClear).not.toHaveBeenCalled();
  });

  it("clears offline organisation data before rendering the fallback organisation", async () => {
    activeSettingsRoute = "org";
    const fallbackUser = { ...user()!, clientId: "client-2", activeClientId: "client-2", orgName: "Fallback" };
    api.delete.mockResolvedValueOnce({ status: "authenticated", accessToken: "fallback-token", user: fallbackUser });
    await createPage();

    await orgTab().deleteOrganisation();

    expect(api.delete).toHaveBeenCalledWith("/clients/me", { confirmationName: "Acme" });
    expect(socketDisconnect).toHaveBeenCalledOnce();
    expect(offlineCacheClear).toHaveBeenCalledOnce();
    expect(authSetSession).toHaveBeenCalledWith("fallback-token", fallbackUser);
  });

  it("refreshes the member roster and seat usage when an invite is accepted", async () => {
    activeSettingsRoute = "users";
    billingSeatCount = 1;
    billingSeatLimit = 2;
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    await createPage();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain("1 seat available");
    orgUsersResponse = [{
      id: "user-2",
      email: "invitee@example.com",
      displayName: "Invitee",
      avatarUrl: null,
      lastOnlineAt: null,
      role: "member",
      createdAt: new Date().toISOString(),
      suspendedAt: null,
      workspaces: [{ workspaceId: "workspace-1", workspaceName: "Workspace", role: "member" }],
    }];
    billingSeatCount = 2;

    socket.emitServer("client:user:added", {
      clientId: "client-1",
      user: {
        id: "user-2",
        email: "invitee@example.com",
        displayName: "Invitee",
        avatarUrl: null,
        role: "member",
        createdAt: new Date().toISOString(),
      },
    });

    await vi.waitFor(() => expect(usersTab().orgUsers()).toHaveLength(1));
    await vi.waitFor(() => expect(usersTab().usedSeats()).toBe(2));
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("Invitee");
    expect(text).toContain("0 seats available");
    expect(text).toContain("2 of 2 used");
  });

  it("requires confirmation before removing an organisation user", async () => {
    activeSettingsRoute = "users";
    orgUsersResponse = [
      {
        id: "user-2",
        email: "member@example.com",
        displayName: "Member",
        avatarUrl: null,
        role: "member",
        createdAt: new Date().toISOString(),
        suspendedAt: null,
        workspaces: [{ workspaceId: "workspace-1", workspaceName: "Workspace", role: "editor" }],
      },
    ];
    await createPage();

    confirmOpen.mockResolvedValueOnce(false);
    await usersTab().removeOrgUser("user-2");
    expect(confirmOpen).toHaveBeenCalledWith({
      title: "Remove Member from the organisation?",
      message: "They will lose access to every workspace and board in this organisation.",
      confirmLabel: "Remove",
      danger: true,
    });
    expect(api.delete).not.toHaveBeenCalled();

    confirmOpen.mockResolvedValueOnce(true);
    await usersTab().removeOrgUser("user-2");
    expect(api.delete).toHaveBeenCalledWith("/clients/me/users/user-2");
    expect(usersTab().orgUsers()).toEqual([]);
  });

  it("hides hosted account management and plan-limit messaging in self-hosted mode", async () => {
    currentClient = selfHostedClient;
    user.update((current) => current ? { ...current, deploymentMode: "self_hosted" } : current);
    maxOrgMembers.set(1);
    orgUsersResponse = [
      {
        id: "user-1",
        email: "owner@example.com",
        displayName: "Owner",
        avatarUrl: null,
        role: "owner",
        createdAt: new Date().toISOString(),
        suspendedAt: null,
        workspaces: [{ workspaceId: "workspace-1", workspaceName: "Workspace", role: "owner" }],
      },
      {
        id: "user-2",
        email: "suspended@example.com",
        displayName: "Suspended User",
        avatarUrl: null,
        role: "member",
        createdAt: new Date().toISOString(),
        suspendedAt: new Date().toISOString(),
        workspaces: [],
      },
    ];
    archivedWorkspacesResponse = [{ id: "archived-1", name: "Archived", archivedAt: new Date().toISOString() }];

    activeSettingsRoute = "org";
    await createPage();

    let text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(api.get).not.toHaveBeenCalledWith("/billing/me");
    expect(text).not.toContain("Account Plan");
    expect(text).not.toContain("Current plan");
    expect(text).not.toContain("Upgrade to Pro");
    expect(text).not.toContain("Cancel plan");
    expect(text).toContain("Organisation name");

    await navigateToSettingsRoute("integrations");
    text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("GitHub App");
    expect(text).toContain("Enable push message");
    expect(text).toContain("Allow browser push for this organisation");
    expect(text).toContain("SMTP");

    await navigateToSettingsRoute("storage");
    text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("Storage backend");

    await navigateToSettingsRoute("users");

    text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).not.toContain("You've reached your plan's member limit");
    expect(text).not.toContain("suspended by your plan");
    expect((fixture.nativeElement as HTMLElement).querySelector(".org-user-suspended-badge")).toBeNull();
    expect(text).not.toContain("Archived workspaces");
    expect(text).not.toContain("Stripe prorates them on your current billing plan");
    expect(text).toContain("Create invite");
  });

  it("redirects unavailable Account Plan deep links to Profile", async () => {
    currentClient = selfHostedClient;
    user.update((current) => current ? { ...current, deploymentMode: "self_hosted" } : current);

    activeSettingsRoute = "account-plan";
    await createPage();

    let text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("Profile picture");
    expect(text).not.toContain("Account Plan");
    expect(TestBed.inject(Router).url).toBe("/settings/profile");

    isOrgAdmin.set(false);
    user.update((current) => current ? { ...current, deploymentMode: "hosted", role: "member" } : current);
    currentClient = hostedClient;
    routerNavigate.mockClear();

    await navigateToSettingsRoute("account-plan");

    text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("Profile picture");
    expect(text).not.toContain("Account Plan");
    expect(TestBed.inject(Router).url).toBe("/settings/profile");
  });

  it("verifies a new email before applying the change", async () => {
    emailVerificationEnabled = true;
    activeSettingsRoute = "profile";
    await createPage();
    const page = profileTab();
    const auth = TestBed.inject(AuthService) as unknown as { updateUser: ReturnType<typeof vi.fn> };

    // Step 1: requesting a code must not apply the change yet.
    page.email.set("new@example.com");
    await page.requestEmailChange();
    expect(api.post).toHaveBeenCalledWith("/auth/me/email/request-verification", { email: "new@example.com" });
    expect(page.emailStep()).toBe("code");
    expect(auth.updateUser).not.toHaveBeenCalled();

    // Step 2: confirming with the code applies it.
    page.emailCode.set("123456");
    await page.confirmEmailChange();
    expect(api.post).toHaveBeenCalledWith("/auth/me/email", { email: "new@example.com", code: "123456" });
    expect(auth.updateUser).toHaveBeenCalled();
    expect(page.emailStep()).toBe("idle");
    expect(page.emailError()).toBeNull();
  });

  it("shows storage usage near the limit and deletes the selected files", async () => {
    activeSettingsRoute = "storage";
    await createPage();
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector(".storage-file")).not.toBeNull();
    });

    const text = root.textContent ?? "";
    expect(text).toContain("210.0 MB");
    expect(text).toContain("of 250.0 MB used");
    expect(text).toContain("84%");
    expect(text).toContain("close to its storage limit");
    expect(text).toContain("launch-video.mp4");
    expect(text).toContain("DEV-7 Launch");
    expect(text).toContain("Archived");
    expect(api.get).toHaveBeenCalledWith("/clients/me/storage/files?sort=largest&limit=50&offset=0");

    const checkbox = root.querySelector<HTMLInputElement>(".storage-file input[type=checkbox]")!;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change"));
    fixture.detectChanges();
    api.post.mockResolvedValueOnce({ deletedCount: 1, freedBytes: 40 * 1024 * 1024 });
    root.querySelector<HTMLButtonElement>(".storage-delete-button")!.click();

    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith("/clients/me/storage/files/delete", {
      files: [{ kind: "card", id: "019ed5a7-8b12-7e60-8599-3f0069ce7281" }],
    }));
    expect(confirmOpen).toHaveBeenCalledWith(expect.objectContaining({ title: "Delete this file?", danger: true }));
  });

  it("keeps unsaved SMTP edits when typing test recipient, GitHub login, or renewing the session", async () => {
    currentClient = selfHostedClient;
    user.update((current) => current ? { ...current, deploymentMode: "self_hosted" } : current);
    activeSettingsRoute = "integrations";
    await createPage();
    const tab = integrationsTab();

    tab.smtpHost.set("smtp.custom.test");
    tab.smtpPort.set(465);
    tab.smtpUsername.set("mailer");
    tab.smtpPassword.set("secret-pass");

    // Typing and clearing smtpTestTo or githubAccountLogin must not reset SMTP edits.
    tab.smtpTestTo.set("other@example.com");
    tab.githubAccountLogin.set("my-org");
    fixture.detectChanges();
    tab.smtpTestTo.set("");
    fixture.detectChanges();

    // A session renewal replacing the user object reference must not wipe unsaved SMTP edits either.
    user.set({ ...user()! });
    fixture.detectChanges();

    expect(tab.smtpHost()).toBe("smtp.custom.test");
    expect(tab.smtpPort()).toBe(465);
    expect(tab.smtpUsername()).toBe("mailer");
    expect(tab.smtpPassword()).toBe("secret-pass");
    expect(tab.smtpTestTo()).toBe("");
  });

  it("preserves the requested seat count when refreshing pending seat capacity", async () => {
    activeSettingsRoute = "account-plan";
    billingSeatCount = 2;
    billingSeatLimit = 2;
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    api.post.mockResolvedValueOnce({
      billingStatus: "active",
      billingInterval: "monthly",
      seatCount: 2,
      usedSeats: 2,
      seatLimit: 2,
      hasStripeCustomer: true,
      hasStripeSubscription: true,
      currentPeriodEnd: null,
      proPricing: hostedClient.proPricing,
    });
    await createPage();
    const plan = planTab();

    plan.incDesiredSeats();
    expect(plan.desiredSeats()).toBe(3);

    await plan.refreshSeatCapacityStatus();
    fixture.detectChanges();

    // Seat capacity has not yet updated to 3, so desiredSeats must stay at 3 for retry.
    expect(plan.desiredSeats()).toBe(3);
  });

  it("blocks forbidden org tabs before mounting them and avoids 403 fetches", async () => {
    isOrgAdmin.set(false);
    user.update((current) => current ? { ...current, role: "member" } : current);
    activeSettingsRoute = "storage";
    harness = await RouterTestingHarness.create("/settings/storage");
    fixture = harness.fixture;
    harness.detectChanges();
    await fixture.whenStable();
    harness.detectChanges();

    expect(TestBed.inject(Router).url).toBe("/settings/profile");
    expect(api.get).not.toHaveBeenCalledWith("/clients/me/storage");
    expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining("/clients/me/storage/files"));
  });

  it("preserves a freshly created invite URL across tab switches and keeps org realtime live", async () => {
    activeSettingsRoute = "users";
    billingSeatCount = 1;
    billingSeatLimit = 3;
    entitlements.update((current) => ({ ...current, tier: "paid", trialEndsAt: null }));
    api.post.mockResolvedValueOnce({ id: "inv-1", token: "one-time-token" });
    await createPage();

    usersTab().inviteEmail.set("guest@example.com");
    await usersTab().createInvite(new Event("submit"));
    const expectedInviteUrl = `${window.location.origin}/signup?invite=one-time-token`;
    expect(usersTab().createdInviteUrl()).toBe(expectedInviteUrl);

    // Switching away and back preserves the one-time invite URL on the route-scoped context.
    await navigateToSettingsRoute("profile");
    api.get.mockClear();
    // Org realtime stays active across tabs and refreshes billing when a member joins.
    socket.emitServer("client:user:added", {
      clientId: "client-1",
      user: {
        id: "user-3",
        email: "newbie@example.com",
        displayName: "Newbie",
        avatarUrl: null,
        role: "member",
        createdAt: new Date().toISOString(),
      },
    });
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/billing/me"));

    await navigateToSettingsRoute("users");
    expect(usersTab().createdInviteUrl()).toBe(expectedInviteUrl);
  });

});
