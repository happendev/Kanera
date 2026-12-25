import { createComponentFixture, type HtmlComponentFixture } from "../../../test/component-fixture";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import { Dialog } from "@angular/cdk/dialog";
import { DeferBlockBehavior, TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import type { Entitlements } from "@kanera/shared/dto";
import type { Board, Workspace } from "@kanera/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ORGANISATION_SWITCH_NAVIGATOR } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import type { AuthOrganisation } from "../../core/auth/auth.service";
import { BrowserPushService } from "../../core/notifications/browser-push.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { OfflineCacheService, type GuestHomeGroup, type HomeGroup, type HomeResponse } from "../../core/offline/offline-cache.service";
import { SocketStub } from "../../../test/socket-stub";
import { SocketService } from "../../core/realtime/socket.service";
import { ThemeService } from "../../core/theme/theme.service";
import { UpdatesService } from "../../core/updates/updates.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { AppShellComponent } from "./app-shell.component";

function workspace(overrides: Partial<Workspace & { role: string }> = {}): Workspace & { role: string } {
  return {
    id: "workspace-1",
    clientId: "client-1",
    name: "Delivery",
    cardKeyPrefix: "DELIVERY",
    lastCardNumber: 0,
    kind: "standard",
    icon: null,
    accentColor: null,
    completedCardsActiveDays: 35,
    inactiveCardsDays: 14,
    inProgressAlertDays: 7, timeZone: "UTC",
    boardLinkingEnabled: true,
    notesEnabled: true,
    dependenciesEnabled: true,
    timelineEnabled: true,
    inProgressEnabled: true,
    autoQueueEnabled: false,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    archivedAt: null,
    role: "admin",
    ...overrides,
  };
}

function board(overrides: Partial<Board & { disabledByPlan?: boolean }> = {}): Board & { disabledByPlan?: boolean } {
  return {
    id: "board-1",
    workspaceId: "workspace-1",
    groupId: null,
    standaloneGroupId: null,
    name: "Roadmap",
    description: null,
    icon: null,
    iconColor: null,
    backgroundGradient: null,
    inProgressEnabled: true,
    inProgressResumedAt: null,
    position: "1000.0000000000",
    archivedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function group(overrides: Partial<HomeGroup> = {}): HomeGroup {
  const ws = overrides.workspace ?? workspace();
  return {
    workspace: ws,
    boardGroups: [],
    boards: [
      board({ id: "board-1", workspaceId: ws.id, name: "Roadmap", position: "1000.0000000000" }),
      board({ id: "board-2", workspaceId: ws.id, name: "Hiring Plan", position: "2000.0000000000" }),
    ],
    members: [
      {
        userId: "user-1",
        displayName: "Me User",
        avatarUrl: null,
        role: "admin",
      },
      {
        userId: "user-2",
        displayName: "Ada",
        avatarUrl: null,
        role: "member",
      },
    ],
    ...overrides,
  };
}

function guestGroup(overrides: Partial<GuestHomeGroup> = {}): GuestHomeGroup {
  const ws = overrides.workspace ?? workspace({ id: "guest-workspace-1", clientId: "client-2", name: "Client Delivery", role: "guest" });
  return {
    workspace: ws,
    clientName: "Client Co",
    boardGroups: [],
    boards: [
      {
        ...board({ id: "guest-board-1", workspaceId: ws.id, name: "Shared Launch", position: "1000.0000000000" }),
        myCards: 0,
        myOverdue: 0,
      },
    ],
    ...overrides,
  };
}

describe("AppShellComponent board search", () => {
  let fixture: HtmlComponentFixture<AppShellComponent>;
  let component: AppShellComponent;

  function renderWithoutTemplate(...args: Parameters<typeof render>) {
    TestBed.overrideComponent(AppShellComponent, { set: { template: "", imports: [] } });
    return render(...args);
  }

  async function render(
    response: HomeResponse = { groups: [group()], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 },
    options: {
      notificationSettings?: { push: { enabled: boolean; registrationEnabled: boolean }; pushEnabled: boolean };
      browserPush?: Partial<BrowserPushService>;
      user?: Partial<{
        id: string;
        clientId: string;
        email: string;
        displayName: string;
        avatarUrl: string | null;
        orgName: string;
        logoUrl: string | null;
        deploymentMode: "self_hosted" | "hosted";
        kaneraEnvironment: "development" | "test" | "staging" | "production";
        hasWorkspace: boolean;
        role: string;
        timezone: string;
        activeClientId: string;
        organisations: AuthOrganisation[];
        canCreateOrganisation: boolean;
        showScratchpad: boolean;
      }>;
      isOrgAdmin?: boolean;
      maxBoards?: number | null;
      entitlements?: Entitlements | null;
      workspaceAccents?: Record<string, string>;
    } = {},
  ) {
    const socket = new SocketStub();
    const joinBoard = vi.fn(() => vi.fn());
    const joinWorkspace = vi.fn(() => vi.fn());
    const notificationSettings = options.notificationSettings ?? { push: { enabled: false, registrationEnabled: false }, pushEnabled: false };
    const subscribed = signal(false);
    const browserPush = {
      initialise: vi.fn(() => Promise.resolve()),
      unsupportedReason: signal("unsupported"),
      permission: signal("default"),
      subscribed,
      subscribe: vi.fn(() => {
        subscribed.set(true);
        return Promise.resolve();
      }),
      unsubscribeForLogout: vi.fn(() => Promise.resolve()),
      ...options.browserPush,
    };
    const api = {
      post: vi.fn().mockResolvedValue({ id: "board-2", position: "500.0000000000" }),
      get: vi.fn((path: string) => {
        if (path === "/home/boards") return Promise.resolve(response);
        // A closed checklist keeps the account menu to the items these tests assert on.
        if (path === "/home/getting-started") return Promise.resolve({ dismissed: true, hidden: false, steps: [], teamTarget: null, notesWorkspaceId: null });
        return Promise.resolve(notificationSettings);
      }),
      patch: vi.fn(() => Promise.resolve({ push: { enabled: true, registrationEnabled: true }, pushEnabled: true })),
      request: vi.fn(() => Promise.resolve({})),
    };
    const notifications = {
      initialise: vi.fn(),
      teardown: vi.fn(),
      items: signal([]),
      unreadCount: signal(0),
      unreadCardCount: signal(0),
      feedMode: signal<"unread" | "mentions" | "agent" | "all">("unread"),
      agentCounts: signal({ total: 0, unread: 0 }),
      hasAgentNotifications: signal(false),
      mentionCounts: signal({ total: 0, unread: 0 }),
      hasMentionNotifications: signal(false),
      organisationUnreadCounts: signal<Record<string, number>>({}),
      boardUnreadCounts: signal<Record<string, number>>({}),
      includeRead: signal(false),
      online: signal(true),
      loading: signal(false),
      loadError: signal<string | null>(null),
      hasMore: signal(false),
      boardFilter: signal(null),
      userFilter: signal(null),
      searchQuery: signal(""),
      groupBy: signal<"day" | "board" | "user" | "organisation">("day"),
      groupCounts: signal<Record<string, number>>({}),
      notificationUserOptions: signal([]),
      openInbox: vi.fn(() => Promise.resolve()),
      loadFirstPage: vi.fn(() => Promise.resolve()),
      setIncludeRead: vi.fn(() => Promise.resolve()),
      setFeedMode: vi.fn(() => Promise.resolve()),
      setBoardFilter: vi.fn(() => Promise.resolve()),
      setUserFilter: vi.fn(() => Promise.resolve()),
      setSearchQuery: vi.fn(() => Promise.resolve()),
      setGroupBy: vi.fn(() => Promise.resolve()),
      clearNotificationFilters: vi.fn(() => Promise.resolve()),
      groupKey: vi.fn(() => "day:2026-07-16"),
      groupCount: vi.fn(() => 0),
      loadMore: vi.fn(() => Promise.resolve()),
      markRead: vi.fn(() => Promise.resolve()),
      markUnread: vi.fn(() => Promise.resolve()),
      markAllRead: vi.fn(() => Promise.resolve()),
      markBoardNotificationsRead: vi.fn(() => Promise.resolve()),
    };
    const workspaceService = {
      activeAccentColor: signal(null),
      notificationBoardOptions: signal([]),
      notificationUserOptions: signal([]),
      registerBoards: vi.fn(),
      upsertBoard: vi.fn(),
      removeBoard: vi.fn(),
      registerMembers: vi.fn(),
      upsertMember: vi.fn(),
      removeMember: vi.fn(),
      updateMemberProfile: vi.fn(),
      loadLists: vi.fn(() => Promise.resolve()),
      accentColorForWorkspace: vi.fn((workspaceId: string): string | null => options.workspaceAccents?.[workspaceId] ?? null),
      updateAccentColor: vi.fn(),
      removeWorkspace: vi.fn(),
      clear: vi.fn(),
    };
    const authUser = signal({
      id: "user-1",
      clientId: "client-1",
      email: "me@example.com",
      displayName: "Me User",
      avatarUrl: null,
      orgName: "Kanera",
      logoUrl: null,
      deploymentMode: "self_hosted" as const,
      hasWorkspace: true,
      role: "member",
      timezone: "UTC",
      ...options.user,
    });
    const entitlements = signal<Entitlements | null>(options.entitlements ?? {
      tier: "free",
      trialEndsAt: null,
      limited: options.maxBoards !== undefined,
      maxBoards: options.maxBoards ?? null,
      maxOrgMembers: null,
      maxEnabledAutomations: null,
      maxAutomationExecutionsPerMonth: null,
      guestsAllowed: true,
      serviceAgentsAllowed: true,
      apiRequestsPerSecond: 20,
      apiRequestsPerMinute: 400,
      webhooksAllowed: true,
      boardSyncAllowed: true,
    });
    const switchOrg = vi.fn(async (clientId: string) => ({
      ...authUser(),
      clientId,
      activeClientId: clientId,
      orgName: authUser().organisations?.find((organisation) => organisation.clientId === clientId)?.name ?? authUser().orgName,
    }));
    const pauseForOrganisationSwitch = vi.fn();
    const resumeAfterOrganisationSwitch = vi.fn();
    const navigateAfterOrganisationSwitch = vi.fn();
    const dialog = { open: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [AppShellComponent],
      deferBlockBehavior: DeferBlockBehavior.Manual,
      providers: [
        provideZonelessChangeDetection(),
        { provide: Dialog, useValue: dialog },
        provideRouter([]),
        {
          provide: ApiClient,
          useValue: api,
        },
        { provide: ORGANISATION_SWITCH_NAVIGATOR, useValue: navigateAfterOrganisationSwitch },
        {
          provide: AuthService,
          useValue: {
            user: authUser,
            updateUser: (update: (user: ReturnType<typeof authUser>) => ReturnType<typeof authUser>) => authUser.update(update),
            isOrgAdmin: signal(options.isOrgAdmin ?? false),
            maxBoards: signal(options.maxBoards ?? null),
            // UpgradePromptService reads this on every open. Without it the shell's board-limit path
            // rejects into an unhandled promise that fails the whole vitest run while its own
            // assertions still pass, so the stub has to answer even where the test ignores it.
            entitlements,
            supportSession: signal(null),
            getAccessToken: vi.fn(() => "token"),
            switchOrg,
            setSession: vi.fn(),
            broadcastLogout: vi.fn(),
            clearSession: vi.fn(),
          },
        },
        {
          provide: BrowserPushService,
          useValue: browserPush,
        },
        {
          provide: OfflineCacheService,
          useValue: {
            savePriorityQueue: vi.fn(async () => undefined),
            loadPriorityQueue: vi.fn(async () => null),
            saveShell: vi.fn(() => Promise.resolve()),
            loadShell: vi.fn(() => Promise.resolve(null)),
            revokeBoardAccess: vi.fn(() => Promise.resolve()),
            clearAll: vi.fn(() => Promise.resolve()),
          },
        },
        {
          provide: SocketService,
          useValue: {
            activeWorkspaceIds: signal(new Set<string>()),
            connect: vi.fn(() => socket.asSocket()),
            joinWorkspace,
            joinBoard,
            disconnect: vi.fn(),
            pauseForOrganisationSwitch,
            resumeAfterOrganisationSwitch,
            online: signal(true),
            displayedOnline: signal(true),
            reconnecting: signal(false),
            accessRefreshing: signal(false),
          },
        },
        {
          provide: UpdatesService,
          useValue: {
            updateAvailable: signal(false),
            applyUpdate: vi.fn(() => Promise.resolve()),
          },
        },
        {
          provide: NotificationsService,
          useValue: notifications,
        },
        { provide: ThemeService, useValue: { theme: signal("light"), isDark: signal(false) } },
        {
          provide: WorkspaceService,
          useValue: workspaceService,
        },
      ],
    }).compileComponents();

    fixture = createComponentFixture(AppShellComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { api, browserPush, authUser, dialog, notifications, socket, joinBoard, joinWorkspace, workspaceService, switchOrg, pauseForOrganisationSwitch, resumeAfterOrganisationSwitch, navigateAfterOrganisationSwitch };
  }

  it("settles a drop immediately, saves without reloading and rolls back a rejected move", async () => {
    const boards = [board(), board({ id: "board-2", position: "2000.0000000000" })];
    const home = group({ boards });
    const { api } = await renderWithoutTemplate({ groups: [home], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 });
    const homeReads = api.get.mock.calls.filter(([path]) => path === "/home/boards").length;
    const container = {};
    const event = { previousIndex: 1, currentIndex: 0, container, previousContainer: container } as CdkDragDrop<unknown>;
    let finish!: (value: { id: string; position: string }) => void;
    api.post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const saving = component.dropNavBoard(event, boards, home.workspace);
    expect(component.filteredBoards(component.groups()[0]).map((board) => board.id)).toEqual(["board-2", "board-1"]);
    expect(api.post).toHaveBeenCalledWith("/boards/board-2/move", { beforeBoardId: "board-1" });
    finish({ id: "board-2", position: "500.0000000000" });
    await saving;
    expect(component.filteredBoards(component.groups()[0]).map((board) => board.id)).toEqual(["board-2", "board-1"]);
    expect(api.get.mock.calls.filter(([path]) => path === "/home/boards")).toHaveLength(homeReads);
    api.post.mockRejectedValueOnce(new Error("offline"));
    await component.dropNavBoard(event, component.filteredBoards(component.groups()[0]), home.workspace);
    expect(component.boardReorderError()).toContain("Could not save");
    expect(component.filteredBoards(component.groups()[0]).map((board) => board.id)).toEqual(["board-2", "board-1"]);
    expect(component.boardReorderPending()).toBe(false);
  });

  it("holds standalone order through partial rebalance echoes until the save reconciles all positions", async () => {
    const first = group({ workspace: workspace({ kind: "board" }), boards: [board({ name: "Alpha", position: "1000" })] });
    const second = group({ workspace: workspace({ kind: "board", id: "workspace-2" }), boards: [board({ id: "board-2", workspaceId: "workspace-2", name: "Beta", position: "1000" })] });
    const { api, socket } = await renderWithoutTemplate({ groups: [first, second], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 }, { isOrgAdmin: true });
    const container = {};
    const event = { previousIndex: 1, currentIndex: 0, container, previousContainer: container } as CdkDragDrop<unknown>;
    let finish!: (value: unknown) => void;
    api.post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const saving = component.dropNavBoard(event, component.ownUngroupedStandaloneBoards());
    const names = () => component.ownUngroupedStandaloneBoards().map((item) => item.board.name);
    expect(names()).toEqual(["Beta", "Alpha"]);
    socket.emitServer("board:rebalanced", { workspaceId: "workspace-2", positions: [{ id: "board-2", position: "2000" }] });
    expect(names()).toEqual(["Beta", "Alpha"]);
    finish({ id: "board-2", position: "500", positions: [{ id: "board-1", position: "1000" }] });
    await saving;
    expect(names()).toEqual(["Beta", "Alpha"]);
  });

  it("restricts ordering to admins and disables ambiguous search results", async () => {
    await renderWithoutTemplate(undefined, { isOrgAdmin: false });
    expect(component.canReorderBoards(workspace({ role: "member" }))).toBe(false);
    expect(component.canReorderBoards(workspace({ role: "admin" }))).toBe(true);
    expect(component.canReorderBoards()).toBe(false);
    component.boardSearch.set("Roadmap");
    expect(component.canReorderBoards(workspace())).toBe(false);
  });

  function text(): string {
    return (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, " ").trim() ?? "";
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
    Object.defineProperty(window, "innerWidth", { value: 1200, writable: true, configurable: true });
    Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", configurable: true });
    Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true });
    Object.defineProperty(window.navigator, "maxTouchPoints", { value: 0, configurable: true });
  });

  it("retains navigation links and local state through session renewal and a delayed reconnect refresh", async () => {
    const { api, authUser, socket } = await render();
    const root = fixture.nativeElement as HTMLElement;
    const link = root.querySelector<HTMLAnchorElement>('a.board-link[href="/b/board-1"]');
    expect(link).not.toBeNull();
    component.userMenuOpen.set(true);
    component.collapsed.set({ "other-workspace": true });
    authUser.update((user) => ({ ...user }));
    fixture.detectChanges();

    let resolveRefresh!: (response: HomeResponse) => void;
    const defaultGet = api.get.getMockImplementation()!;
    api.get.mockImplementation((path: string) => {
      if (path === "/home/boards") {
        api.get.mockImplementation(defaultGet);
        return new Promise<HomeResponse>((resolve) => { resolveRefresh = resolve; });
      }
      return defaultGet(path);
    });
    socket.emitServer("connect", undefined);
    fixture.detectChanges();
    expect(root.querySelector('a.board-link[href="/b/board-1"]')).toBe(link);
    expect(component.userMenuOpen()).toBe(true);
    expect(component.collapsed()).toEqual({ "other-workspace": true });

    resolveRefresh({
      groups: [group({ boards: [board({ name: "Renamed roadmap" })] })],
      guestGroups: [], dueSoon: [], overdueChecklistItems: 0,
    });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('a.board-link[href="/b/board-1"]')).toBe(link);
    expect(link?.textContent).toContain("Renamed roadmap");
    expect(component.userMenuOpen()).toBe(true);
    expect(component.collapsed()).toEqual({ "other-workspace": true });
  });

  it("renders organisation memberships and reconnects org-scoped state when switching", async () => {
    const organisations: AuthOrganisation[] = [
      { clientId: "client-1", name: "Kanera", logoUrl: null, role: "owner", plan: "paid", billingStatus: "active", hasWorkspace: true, isHome: true, unreadCount: 0 },
      { clientId: "client-2", name: "Client Two", logoUrl: null, role: "member", plan: "free", billingStatus: "none", hasWorkspace: true, isHome: false, unreadCount: 7 },
    ];
    const result = await render(undefined, { user: { activeClientId: "client-1", organisations, canCreateOrganisation: false } });
    result.notifications.organisationUnreadCounts.set({ "client-2": 9 });
    component.userMenuOpen.set(true);
    fixture.detectChanges();

    // The switcher is collapsed behind one row: the active organisation shows, the rest of the list
    // and the create/join actions only exist once the flyout opens.
    expect(text()).toContain("Kanera");
    expect(text()).not.toContain("Client Two");
    expect((fixture.nativeElement as HTMLElement).querySelectorAll(".organisation-action")).toHaveLength(0);

    component.toggleOrganisationMenu();
    fixture.detectChanges();

    expect(text()).toContain("Organisations");
    expect(text()).toContain("Client Two");
    // Switching organisation is not a notification surface, so no row in here carries an unread count.
    expect(text()).not.toContain("9");
    expect((fixture.nativeElement as HTMLElement).querySelectorAll(".organisation-unread")).toHaveLength(0);
    // Older cached sessions may still carry the retired one-org capability as false. Creation is
    // now always available because every organisation owns its plan and billing independently.
    expect(text()).toContain("Create organisation");
    expect((fixture.nativeElement as HTMLElement).querySelectorAll(".organisation-action")).toHaveLength(2);

    // Closing the account menu must not leave the submenu anchored to a trigger that no longer exists.
    component.toggleUserMenu();
    fixture.detectChanges();
    expect(component.organisationMenuOpen()).toBe(false);
    component.userMenuOpen.set(true);
    fixture.detectChanges();

    // Avoid jsdom navigation while still exercising the shell's failure-safe reconnect path; the
    // AuthService spec covers installation of the successful replacement session.
    result.switchOrg.mockRejectedValueOnce(new Error("test navigation boundary"));
    await component.switchOrganisation("client-2");
    expect(result.switchOrg).toHaveBeenCalledWith("client-2");
    expect(result.notifications.teardown).toHaveBeenCalledTimes(1);
    expect(result.workspaceService.clear).toHaveBeenCalledTimes(1);
    expect(result.pauseForOrganisationSwitch).toHaveBeenCalledTimes(1);
    expect(result.resumeAfterOrganisationSwitch).toHaveBeenCalledTimes(1);
    expect(result.notifications.initialise).toHaveBeenCalled();
  });

  it("keeps the old socket paused after a successful organisation switch", async () => {
    const result = await renderWithoutTemplate(undefined, { user: { activeClientId: "client-1" } });

    await component.switchOrganisation("client-2");

    expect(result.switchOrg).toHaveBeenCalledWith("client-2");
    expect(result.pauseForOrganisationSwitch).toHaveBeenCalledTimes(1);
    expect(result.navigateAfterOrganisationSwitch).toHaveBeenCalledWith("/");
    expect(result.resumeAfterOrganisationSwitch).not.toHaveBeenCalled();
  });

  it("keeps plan-disabled boards visible, clearly labelled, and non-navigable", async () => {
    const disabledBoard = board({
      id: "board-disabled",
      name: "Retained roadmap",
      archivedAt: new Date("2026-07-20T00:00:00.000Z"),
      disabledByPlan: true,
    });
    const { workspaceService } = await render({
      groups: [group({ boards: [board(), disabledBoard] })],
      guestGroups: [],
      dueSoon: [],
      overdueChecklistItems: 0,
    });

    const row = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(".board-link.is-plan-disabled");
    expect(row?.textContent).toContain("Retained roadmap");
    expect(row?.textContent).toContain("Disabled");
    expect(row?.getAttribute("aria-disabled")).toBe("true");
    expect(row?.getAttribute("aria-label")).toContain("safely stored");
    expect(row?.getAttribute("href")).toBeNull();
    expect(component.ownBoardCount()).toBe(1);
    expect(workspaceService.registerBoards).toHaveBeenCalledWith(
      "workspace-1",
      [expect.objectContaining({ id: "board-1" })],
      null,
    );
  });

  it("renders guest boards in the sidebar when the user has no workspace access", async () => {
    await render({
      groups: [],
      guestGroups: [guestGroup()],
      dueSoon: [], overdueChecklistItems: 0,
    }, { user: { hasWorkspace: false } });

    const content = text();
    expect(content).toContain("Guest boards");
    // A lone guest board sits directly under its organisation, without the workspace heading.
    expect(content).not.toContain("Client Delivery");
    expect(content).toContain("Client Co");
    expect(content).toContain("Shared Launch");
    expect(content).not.toContain("No workspaces yet");
    expect(content).not.toContain("No workspace access");
    expect(fixture.nativeElement.querySelector(".guest-ws-group .ws-subhead-toggle")).toBeNull();
  });

  it("refreshes sidebar guest boards when the current user is added to a board", async () => {
    const initial: HomeResponse = {
      groups: [],
      guestGroups: [guestGroup()],
      dueSoon: [],
      overdueChecklistItems: 0,
    };
    const refreshed: HomeResponse = {
      groups: [],
      guestGroups: [guestGroup({ boards: [
        { ...board({ id: "guest-board-1", workspaceId: "guest-workspace-1", name: "Shared Launch", position: "1000.0000000000" }), myCards: 0, myOverdue: 0 },
        { ...board({ id: "guest-board-2", workspaceId: "guest-workspace-1", name: "Second Board", position: "2000.0000000000" }), myCards: 0, myOverdue: 0 },
      ] })],
      dueSoon: [],
      overdueChecklistItems: 0,
    };
    const { api, socket, joinBoard, workspaceService } = await render(initial, { user: { hasWorkspace: false } });
    api.get.mockImplementation((path: string) => {
      if (path === "/home/boards") return Promise.resolve(refreshed);
      return Promise.resolve({ push: { enabled: false, registrationEnabled: false }, pushEnabled: false });
    });

    socket.emitServer("board:member:added", {
      boardId: "guest-board-2",
      member: { boardId: "guest-board-2", userId: "user-1", role: "editor", addedAt: new Date() },
      user: { userId: "user-1", displayName: "Me User", avatarUrl: null, role: "editor", source: "board" },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(joinBoard).toHaveBeenCalledWith("guest-board-2");
    expect(text()).toContain("Second Board");
    expect(workspaceService.registerBoards).toHaveBeenCalledWith(
      "guest-workspace-1",
      expect.arrayContaining([expect.objectContaining({ id: "guest-board-2", name: "Second Board" })]),
      null,
    );
  });

  it("joins and refreshes when the current user is added to a workspace", async () => {
    const initial: HomeResponse = {
      groups: [],
      guestGroups: [],
      dueSoon: [],
      overdueChecklistItems: 0,
    };
    const refreshed: HomeResponse = {
      groups: [group({
        workspace: workspace({ id: "workspace-2", name: "New Workspace", role: "member" }),
        boards: [board({ id: "board-3", workspaceId: "workspace-2", name: "New Board", position: "1000.0000000000" })],
        members: [{ userId: "user-1", displayName: "Me User", avatarUrl: null, role: "member" }],
      })],
      guestGroups: [],
      dueSoon: [],
      overdueChecklistItems: 0,
    };
    const { api, authUser, socket, joinWorkspace, workspaceService } = await render(initial, { user: { hasWorkspace: false } });
    api.get.mockImplementation((path: string) => {
      if (path === "/home/boards") return Promise.resolve(refreshed);
      return Promise.resolve({ push: { enabled: false, registrationEnabled: false }, pushEnabled: false });
    });

    socket.emitServer("workspace:member:added", {
      workspaceId: "workspace-2",
      member: {
        workspaceId: "workspace-2",
        userId: "user-1",
        role: "member",
        displayName: "Me User",
        avatarUrl: null,
        addedAt: new Date(),
      },
    });
    await fixture.whenStable();
    await vi.waitFor(() => expect(authUser()?.hasWorkspace).toBe(true));
    fixture.detectChanges();

    expect(joinWorkspace).toHaveBeenCalledWith("workspace-2");
    expect(text()).toContain("New Workspace");
    expect(text()).toContain("New Board");
    expect(workspaceService.registerBoards).toHaveBeenCalledWith(
      "workspace-2",
      expect.arrayContaining([expect.objectContaining({ id: "board-3", name: "New Board" })]),
      null,
    );
    expect(workspaceService.registerMembers).toHaveBeenCalledWith(
      "workspace-2",
      expect.arrayContaining([expect.objectContaining({ userId: "user-1", displayName: "Me User" })]),
    );
  });

  it("does not count a standalone board membership as onboarding workspace access", async () => {
    const initial: HomeResponse = { groups: [], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 };
    const refreshed: HomeResponse = {
      groups: [group({
        workspace: workspace({ id: "standalone-workspace-1", name: "Solo", kind: "board", role: "admin" }),
        boards: [board({ id: "standalone-board-1", workspaceId: "standalone-workspace-1", name: "Solo" })],
      })],
      guestGroups: [],
      dueSoon: [],
      overdueChecklistItems: 0,
    };
    const { api, authUser, socket } = await renderWithoutTemplate(initial, { user: { hasWorkspace: false } });
    api.get.mockImplementation((path: string) => {
      if (path === "/home/boards") return Promise.resolve(refreshed);
      return Promise.resolve({ push: { enabled: false, registrationEnabled: false }, pushEnabled: false });
    });

    socket.emitServer("workspace:member:added", {
      workspaceId: "standalone-workspace-1",
      member: {
        workspaceId: "standalone-workspace-1",
        userId: "user-1",
        role: "admin",
        displayName: "Me User",
        avatarUrl: null,
        addedAt: new Date(),
      },
    });
    await fixture.whenStable();
    await vi.waitFor(() => expect(component.standaloneGroups()).toHaveLength(1));

    expect(authUser()?.hasWorkspace).toBe(false);
  });

  it("removes a same-org board from navigation when the current user's membership is revoked", async () => {
    const { socket, workspaceService } = await render({ groups: [group()], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 });
    expect(text()).toContain("Roadmap");

    socket.emitServer("board:member:removed", { boardId: "board-1", userId: "user-1" });
    fixture.detectChanges();

    expect(text()).not.toContain("Roadmap");
    expect(workspaceService.removeBoard).toHaveBeenCalledWith("board-1");
  });

  it("refreshes navigation and workspace controls when my workspace role changes", async () => {
    const initial = { groups: [group({ workspace: workspace({ role: "member" }), boards: [board({ id: "board-1" })] })], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 };
    const promoted = { groups: [group({ workspace: workspace({ role: "admin" }) })], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 };
    const { api, socket } = await renderWithoutTemplate(initial);
    api.get.mockResolvedValueOnce(promoted);

    socket.emitServer("workspace:member:updated", {
      workspaceId: "workspace-1",
      member: { workspaceId: "workspace-1", userId: "user-1", role: "admin", addedAt: new Date() },
    });
    await vi.waitFor(() => expect(component.groups()[0]?.boards).toHaveLength(2));

    expect(component.groups()[0]?.workspace.role).toBe("admin");
    expect(component.canManageWorkspace(component.groups()[0]!.workspace)).toBe(true);
  });

  it("rejoins when a current-user workspace add arrives for an already listed workspace", async () => {
    const existingGroup = group({ workspace: workspace({ id: "workspace-2", name: "Existing Workspace", role: "member" }) });
    const response: HomeResponse = {
      groups: [existingGroup],
      guestGroups: [],
      dueSoon: [],
      overdueChecklistItems: 0,
    };
    const { api, socket, joinWorkspace } = await renderWithoutTemplate(response);
    api.get.mockResolvedValueOnce(response);
    joinWorkspace.mockClear();

    socket.emitServer("workspace:member:added", {
      workspaceId: "workspace-2",
      member: {
        workspaceId: "workspace-2",
        userId: "user-1",
        role: "member",
        displayName: "Me User",
        avatarUrl: null,
        addedAt: new Date(),
      },
    });
    await fixture.whenStable();

    expect(joinWorkspace).toHaveBeenCalledWith("workspace-2");
    expect(api.get).toHaveBeenCalledWith("/home/boards");
  });

  it("shows board-limit feedback instead of opening onboarding from the sidebar", async () => {
    await render(undefined, { isOrgAdmin: true, maxBoards: 2 });
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, "navigateByUrl");

    component.newWorkspace();
    fixture.detectChanges();

    expect(navigate).not.toHaveBeenCalled();
    expect(text()).toContain("Your plan allows 2 boards");
  });

  it("shows Account Plan in the user popover for hosted admins", async () => {
    await render(undefined, { isOrgAdmin: true, user: { deploymentMode: "hosted", role: "admin" } });

    component.userMenuOpen.set(true);
    fixture.detectChanges();

    const link = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLAnchorElement>(".user-popover .popover-item"))
      .find((candidate) => candidate.textContent?.trim().toLocaleLowerCase() === "account plan");
    expect(link).toBeTruthy();
    expect(link?.getAttribute("href")).toBe("/settings/account-plan");
  });

  it("hides Account Plan in the user popover for hosted members", async () => {
    await render(undefined, { isOrgAdmin: false, user: { deploymentMode: "hosted", role: "member" } });

    component.userMenuOpen.set(true);
    fixture.detectChanges();

    expect(text().toLocaleLowerCase()).not.toContain("account plan");
  });

  it("hides Account Plan in the user popover for self-hosted admins", async () => {
    await render(undefined, { isOrgAdmin: true, user: { deploymentMode: "self_hosted", role: "admin" } });

    component.userMenuOpen.set(true);
    fixture.detectChanges();

    expect(text().toLocaleLowerCase()).not.toContain("account plan");
  });

  it("asks for browser push and enables the user preference when org push is enabled", async () => {
    const { api, browserPush } = await renderWithoutTemplate(
      { groups: [group()], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 },
      {
        notificationSettings: { push: { enabled: true, registrationEnabled: true }, pushEnabled: false },
        browserPush: { unsupportedReason: signal(null) },
      },
    );

    expect(browserPush.initialise).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(browserPush.subscribe).toHaveBeenCalled());
    await vi.waitFor(() => expect(api.patch).toHaveBeenCalledWith("/notifications/settings", { pushEnabled: true }));
  });

  it("registers identity-wide browser push when the active organisation has delivery disabled", async () => {
    const { api, browserPush } = await renderWithoutTemplate(
      { groups: [group()], guestGroups: [], dueSoon: [], overdueChecklistItems: 0 },
      {
        notificationSettings: { push: { enabled: false, registrationEnabled: true }, pushEnabled: false },
        browserPush: { unsupportedReason: signal(null) },
      },
    );

    expect(browserPush.initialise).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(browserPush.subscribe).toHaveBeenCalled());
    await vi.waitFor(() => expect(api.patch).toHaveBeenCalledWith("/notifications/settings", { pushEnabled: true }));
  });
});
