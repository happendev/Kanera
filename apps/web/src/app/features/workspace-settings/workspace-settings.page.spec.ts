import { provideZonelessChangeDetection, signal, type ProviderToken } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { provideRouter, Router, withComponentInputBinding } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { AUTOMATION_LIMIT } from "@kanera/shared/automation-limits";
import type { Board, BoardGroup, List, Workspace, WorkspaceMember } from "@kanera/shared/schema";
import type { WireAutomation, WireCardLabel, WireCustomField } from "@kanera/shared/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { SocketStub } from "../../../test/socket-stub";
import { SocketService } from "../../core/realtime/socket.service";
import { AppTitleService } from "../../core/title/app-title.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { ToastService } from "../../shared/toast.service";
import { ConfirmService } from "../../shared/confirm.service";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { WorkspaceSettingsAutomationsPage } from "./automations/automations.page";
import { AutomationsSettingsService } from "./automations/automations-settings.service";
import { WorkspaceSettingsBoardsPage } from "./boards/boards.page";
import { BoardsSettingsService } from "./boards/boards-settings.service";
import { WorkspaceSettingsGeneralPage } from "./general/general.page";
import { GeneralSettingsService } from "./general/general-settings.service";
import { WorkspaceSettingsGuestsPage } from "./guests/guests.page";
import { GuestsSettingsService } from "./guests/guests-settings.service";
import { WorkspaceSettingsListsPage } from "./lists/lists.page";
import { ListsSettingsService } from "./lists/lists-settings.service";
import { WorkspaceSettingsMembersPage } from "./members/members.page";
import { MembersSettingsService } from "./members/members-settings.service";
import { WorkspaceSettingsContext } from "./workspace-settings.context";
import { WorkspaceSettingsPage } from "./workspace-settings.page";
import { STANDALONE_BOARD_SETTINGS_CHILD_ROUTES, WORKSPACE_SETTINGS_CHILD_ROUTES } from "./workspace-settings.routes";
import type { WorkspaceSettingsTab } from "./workspace-settings.types";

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
    inProgressAlertDays: 7,
    timeZone: "UTC",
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

function board(overrides: Partial<Board> = {}): Board {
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

function boardGroup(overrides: Partial<BoardGroup> = {}): BoardGroup {
  return {
    id: "group-1",
    workspaceId: "workspace-1",
    title: "Product",
    position: "1000.0000000000",
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function member(overrides: Partial<WorkspaceMember & { email: string; displayName: string; avatarUrl: string | null; orgRole?: "owner" | "admin" | "member" }> = {}): WorkspaceMember & { email: string; displayName: string; avatarUrl: string | null; orgRole?: "owner" | "admin" | "member" } {
  return {
    workspaceId: "workspace-1",
    userId: "user-1",
    role: "admin",
    addedAt: new Date("2026-05-21T00:00:00.000Z"),
    email: "me@example.com",
    displayName: "Me User",
    avatarUrl: null,
    ...overrides,
  };
}

function automation(overrides: Partial<WireAutomation> = {}): WireAutomation {
  return {
    id: "automation-1",
    workspaceId: "workspace-1",
    enabled: true,
    position: "1000.0000000000",
    triggerType: "card_enters_list",
    triggerListId: "list-1",
    triggerUserIds: null,
    triggerLabelId: null,
    triggerCustomFieldId: null,
    triggerCustomFieldValue: null,
    triggerDaysBefore: null,
    triggerThresholdSource: null,
    triggerThresholdAmount: null,
    triggerThresholdUnit: null,
    triggerIncludeExisting: false,
    applyOnCreate: true,
    applyOnMove: true,
    archivedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    actions: [{
      id: "action-1",
      automationId: "automation-1",
      type: "set_completion",
      config: { completed: true },
      position: "1000.0000000000",
      createdAt: new Date("2026-05-21T00:00:00.000Z"),
      updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    }],
    runStats: null,
    ...overrides,
  };
}

/** Run counters as the API returns them; `null` on the automation means "has never run". */
function automationRunStats(overrides: Partial<NonNullable<WireAutomation["runStats"]>> = {}): NonNullable<WireAutomation["runStats"]> {
  const ranAt = new Date("2026-05-22T09:00:00.000Z");
  return {
    runCount: 4,
    effectfulRunCount: 3,
    noopRunCount: 1,
    failedRunCount: 0,
    lastRunAt: ranAt,
    lastEffectfulRunAt: ranAt,
    lastFailedRunAt: null,
    lastFailureMessage: null,
    ...overrides,
  };
}

function workspaceList(overrides: Partial<List> = {}): List {
  return {
    id: "list-1",
    workspaceId: "workspace-1",
    name: "Inbox",
    icon: null,
    color: null,
    inProgress: false,
    position: "1000.0000000000",
    archivedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function cardLabel(overrides: Partial<WireCardLabel> = {}): WireCardLabel {
  return {
    id: "label-1",
    workspaceId: "workspace-1",
    name: "Urgent",
    color: "red",
    position: "1000.0000000000",
    archivedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function automations(count: number): WireAutomation[] {
  return Array.from({ length: count }, (_, index) => automation({
    id: `automation-${index + 1}`,
    position: `${index + 1}000.0000000000`,
  }));
}

function customField(overrides: Partial<WireCustomField> = {}): WireCustomField {
  return {
    id: "field-1",
    workspaceId: "workspace-1",
    name: "Billing Month",
    icon: "calendar",
    type: "text",
    showOnCard: true,
    allowMultiple: false,
    position: "1000.0000000000",
    archivedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    options: [],
    ...overrides,
  };
}

describe("WorkspaceSettingsPage", () => {
  let harness: RouterTestingHarness;

  async function flushAsyncEffects() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function render(auth: {
    renderTemplate?: boolean;
    tab?: WorkspaceSettingsTab;
    standalone?: boolean;
    emptyStandaloneGroups?: boolean;
    maxEnabledAutomations?: number | null;
    maxAutomationExecutionsPerMonth?: number | null;
    automationExecutionsRemaining?: number | null;
    maxBoards?: number | null;
    webhooksAllowed?: boolean;
    confirmResult?: boolean;
    deletionImpactCount?: number;
    boardLinkCount?: number;
    apiKeys?: {
      id: string;
      workspaceId: string;
      createdById: string;
      createdByName: string;
      createdByEmail: string;
      name: string;
      keyPrefix: string;
      scope: "read" | "write" | "admin";
      lastUsedAt: string | Date | null;
      createdAt: string | Date;
    }[];
    webhooks?: {
      id: string;
      workspaceId: string;
      name: string;
      url: string;
      eventTypes: string[];
      enabled: boolean;
      lastSuccessfulAt: string | Date | null;
      createdAt: string | Date;
      updatedAt: string | Date;
    }[];
    chatDestinations?: {
      id: string;
      workspaceId: string;
      provider: "slack" | "discord" | "telegram" | "zulip";
      name: string;
      eventTypes: ("card_created" | "status_changed" | "priority_changed" | "title_changed" | "description_changed" | "comment_created")[];
      priorityFieldId: string | null;
      enabled: boolean;
      connectionSummary: string;
      lastSuccessfulAt: string | Date | null;
      createdAt: string | Date;
      updatedAt: string | Date;
    }[];
  } = {}) {
    const group = boardGroup();
    const loadedWorkspace = workspace(auth.standalone ? { kind: "board", name: "Solo Roadmap" } : {});
    const loadedBoard = board(auth.standalone
      ? { name: "Solo Roadmap", standaloneGroupId: auth.emptyStandaloneGroups ? null : group.id }
      : { groupId: group.id });
    const socket = new SocketStub();
    let loadedConfirmationMessage: string | null = null;
    const api = {
      get: vi.fn((path: string) => {
        if (path.endsWith("/deletion-impact")) return Promise.resolve({ cardCount: auth.deletionImpactCount ?? 0 });
        if (path.endsWith("/mirror-status")) return Promise.resolve({ count: auth.boardLinkCount ?? 0 });
        if (path === "/boards/board-1") return Promise.resolve(loadedBoard);
        if (path === "/clients/me/standalone-board-groups") return Promise.resolve(auth.emptyStandaloneGroups ? [] : [
          { id: group.id, clientId: "client-1", title: group.title, createdAt: new Date(), updatedAt: new Date() },
          { id: "standalone-group-2", clientId: "client-1", title: "Operations", createdAt: new Date(), updatedAt: new Date() },
        ]);
        if (path === "/workspaces/workspace-1") return Promise.resolve({ workspace: loadedWorkspace, role: "admin", lists: [], customFields: [], cardLabels: [], checklistTemplates: [], automations: [], automationExecutionsRemaining: auth.automationExecutionsRemaining ?? null });
        if (path === "/workspaces/workspace-1/members") return Promise.resolve([member()]);
        if (path === "/workspaces/workspace-1/member-candidates") return Promise.resolve([]);
        if (path === "/workspaces/workspace-1/boards") return Promise.resolve([loadedBoard]);
        if (path === "/workspaces/workspace-1/board-groups") return Promise.resolve([group]);
        if (path === "/workspaces/workspace-1/api-keys") return Promise.resolve(auth.apiKeys ?? []);
        if (path === "/workspaces/workspace-1/webhooks") return Promise.resolve(auth.webhooks ?? []);
        if (path === "/workspaces/workspace-1/chat-destinations") return Promise.resolve(auth.chatDestinations ?? []);
        if (path === "/workspaces/workspace-1/guests") return Promise.resolve({ boards: [], acceptedGuests: [], pendingInvites: [] });
        return Promise.resolve({});
      }),
      patch: vi.fn((path: string, patch: { name?: string; completedCardsActiveDays?: number; inactiveCardsDays?: number; boardLinkingEnabled?: boolean; groupTitle?: string | null }) => {
        if (path === "/boards/board-1") return Promise.resolve(board({ name: patch.name ?? loadedBoard.name }));
        if (path === "/workspaces/workspace-1") return Promise.resolve(workspace({ name: patch.name ?? loadedWorkspace.name, completedCardsActiveDays: patch.completedCardsActiveDays ?? loadedWorkspace.completedCardsActiveDays, inactiveCardsDays: patch.inactiveCardsDays ?? loadedWorkspace.inactiveCardsDays, boardLinkingEnabled: patch.boardLinkingEnabled ?? loadedWorkspace.boardLinkingEnabled }));
        return Promise.resolve({});
      }),
      post: vi.fn((path: string) => {
        if (path === "/boards/tile-summaries/query") return Promise.resolve([]);
        if (path.endsWith("/guests/seat-preview")) return Promise.resolve({ paidGuestSeatRequired: false, paidGuestSeatActive: false });
        return Promise.resolve({});
      }),
      delete: vi.fn(),
      put: vi.fn(() => Promise.resolve({
        id: "automation-1",
        workspaceId: "workspace-1",
        enabled: true,
        position: "1000.0000000000",
        triggerType: "card_enters_list",
        triggerListId: "list-1",
        triggerUserIds: null,
        triggerLabelId: null,
        triggerCustomFieldId: null,
        triggerCustomFieldValue: null,
        triggerDaysBefore: null,
        triggerThresholdSource: null,
        triggerThresholdAmount: null,
        triggerThresholdUnit: null,
        triggerIncludeExisting: false,
        applyOnCreate: true,
        applyOnMove: true,
        archivedAt: null,
        createdAt: new Date("2026-05-21T00:00:00.000Z"),
        updatedAt: new Date("2026-05-21T00:00:00.000Z"),
        actions: [],
        runStats: null,
      } satisfies WireAutomation)),
    };
    const upgradePromptOpen = vi.fn(async () => undefined);

    if (!auth.renderTemplate) {
      // Keep the outlet so child routes still provide their own settings services.
      TestBed.overrideTemplate(WorkspaceSettingsPage, "<router-outlet />");
      for (const component of [
        WorkspaceSettingsGeneralPage, WorkspaceSettingsListsPage, WorkspaceSettingsBoardsPage,
        WorkspaceSettingsAutomationsPage, WorkspaceSettingsGuestsPage, WorkspaceSettingsMembersPage,
      ]) TestBed.overrideTemplate(component, "");
    }

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: "", component: WorkspaceSettingsPage },
          { path: "w/:workspaceId/settings", component: WorkspaceSettingsPage, children: WORKSPACE_SETTINGS_CHILD_ROUTES },
          { path: "b/:boardId/settings", component: WorkspaceSettingsPage, children: STANDALONE_BOARD_SETTINGS_CHILD_ROUTES },
        ], withComponentInputBinding()),
        { provide: ApiClient, useValue: api },
        { provide: AppTitleService, useValue: { set: vi.fn() } },
        {
          provide: AuthService,
          useValue: {
            user: signal({ id: "user-1", displayName: "Me User" }),
            isOrgAdmin: signal(false),
            guestsAllowed: signal(true),
            serviceAgentsAllowed: signal(true),
            webhooksAllowed: signal(auth.webhooksAllowed ?? true),
            maxBoards: signal(auth.maxBoards ?? null),
            maxOrgMembers: signal(null),
            maxEnabledAutomations: signal(auth.maxEnabledAutomations ?? null),
            maxAutomationExecutionsPerMonth: signal(auth.maxAutomationExecutionsPerMonth ?? null),
          },
        },
        {
          provide: ConfirmService,
          useValue: {
            open: vi.fn(() => Promise.resolve(auth.confirmResult ?? true)),
            openAfterLoading: vi.fn(async (_options: unknown, loadMessage: () => Promise<string>) => {
              loadedConfirmationMessage = await loadMessage();
              return auth.confirmResult ?? true;
            }),
          },
        },
        { provide: UpgradePromptService, useValue: { open: upgradePromptOpen } },
        { provide: SocketService, useValue: { activeWorkspaceIds: signal(new Set<string>()), connect: vi.fn(() => socket.asSocket()), joinWorkspace: vi.fn(() => vi.fn()), displayedOnline: signal(true), reconnecting: signal(false), accessRefreshing: signal(false) } },
        { provide: WorkspaceService, useValue: { setActiveAccentColor: vi.fn(), updateAccentColor: vi.fn() } },
      ],
    }).compileComponents();

    const router = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(router, "navigate");
    const initialTab = auth.tab ?? (auth.standalone ? "general" : "boards");
    const base = auth.standalone ? "/b/board-1/settings" : "/w/workspace-1/settings";
    harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl(`${base}/${initialTab}`, WorkspaceSettingsPage);
    harness.detectChanges();
    await harness.fixture.whenStable();
    await flushAsyncEffects();
    harness.detectChanges();

    const pageDebug = harness.fixture.debugElement.query(By.directive(WorkspaceSettingsPage));
    const ctx = pageDebug.injector.get(WorkspaceSettingsContext);

    async function openTab(tab: WorkspaceSettingsTab) {
      await harness.navigateByUrl(`${base}/${tab}`);
      harness.detectChanges();
      await harness.fixture.whenStable();
      await flushAsyncEffects();
      harness.detectChanges();
    }

    function tabService<T>(componentType: Parameters<typeof By.directive>[0], token: ProviderToken<T>): T {
      const debug = harness.fixture.debugElement.query(By.directive(componentType));
      return debug.injector.get(token);
    }

    // Board counts load through a POST query during setup; mutation assertions below measure
    // only the action under test, after that initial read has settled.
    api.post.mockClear();
    navigateSpy.mockClear();

    return {
      page,
      ctx,
      api,
      socket,
      router,
      navigateSpy,
      openTab,
      tabService,
      root: () => harness.routeNativeElement as HTMLElement,
      group,
      loadedConfirmationMessage: () => loadedConfirmationMessage,
      confirm: TestBed.inject(ConfirmService) as unknown as {
        open: ReturnType<typeof vi.fn>;
        openAfterLoading: ReturnType<typeof vi.fn>;
      },
      upgradePromptOpen,
    };
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves a pending standalone title immediately on Enter without a later duplicate", async () => {
    const { api, tabService } = await render({ standalone: true, tab: "general" });
    const general = tabService(WorkspaceSettingsGeneralPage, GeneralSettingsService);
    vi.useFakeTimers();

    general.updateWorkspaceName("Solo Roadmap renamed");
    general.saveWorkspaceNameNow();

    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenCalledWith("/boards/board-1", { name: "Solo Roadmap renamed" });
    vi.advanceTimersByTime(300);
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it("confirms the exact board-link count before disabling and deleting links", async () => {
    const { api, confirm, tabService } = await render({ tab: "general", boardLinkCount: 2 });
    const general = tabService(WorkspaceSettingsGeneralPage, GeneralSettingsService);

    await general.updateBoardLinkingEnabled(false);

    expect(api.get).toHaveBeenCalledWith("/workspaces/workspace-1/mirror-status");
    expect(confirm.open).toHaveBeenCalledWith({
      title: "Disable board linking?",
      message: "2 board links will be deleted. This cannot be undone.",
      confirmLabel: "Disable and delete links",
      danger: true,
    });
    expect(api.patch).toHaveBeenCalledWith("/workspaces/workspace-1", { boardLinkingEnabled: false });
    expect(general.workspace()?.boardLinkingEnabled).toBe(false);
  });

  it("keeps board linking enabled when destructive confirmation is cancelled", async () => {
    const { api, root, tabService } = await render({ renderTemplate: true, tab: "general", boardLinkCount: 1, confirmResult: false });
    const general = tabService(WorkspaceSettingsGeneralPage, GeneralSettingsService);
    const checkbox = root().querySelector<HTMLInputElement>('[aria-label="Enable board linking"]');
    expect(checkbox?.checked).toBe(true);

    checkbox?.click();
    expect(checkbox?.checked).toBe(false);
    await vi.waitFor(() => expect(checkbox?.checked).toBe(true));

    expect(api.patch).not.toHaveBeenCalled();
    expect(general.workspace()?.boardLinkingEnabled).toBe(true);
    expect(general.boardLinkingEnabledDraft()).toBe(true);
  });

  it("asks for confirmation before deleting a workspace from the danger zone", async () => {
    const { api, confirm, tabService } = await render({ tab: "general", confirmResult: false });
    const general = tabService(WorkspaceSettingsGeneralPage, GeneralSettingsService);

    await general.deleteWorkspace();

    expect(confirm.open).toHaveBeenCalledWith({
      title: 'Delete workspace "Delivery"?',
      message: "This will permanently delete all boards, lists, attachments and cards inside it.",
      confirmLabel: "Delete workspace",
      confirmationText: "Delivery",
    });
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("hides a deleted list at once, names the card count in the undo toast, and deletes only after it", async () => {
    const { api, confirm, ctx, tabService } = await render({ tab: "lists", deletionImpactCount: 2 });
    const lists = tabService(WorkspaceSettingsListsPage, ListsSettingsService);
    const list = workspaceList();
    ctx.lists.set([list]);
    const toasts = TestBed.inject(ToastService);

    await lists.archiveList("list-1");

    expect(api.get).toHaveBeenCalledWith("/lists/list-1/deletion-impact");
    expect(confirm.openAfterLoading).not.toHaveBeenCalled();
    expect(ctx.lists()).toEqual([]);
    expect(api.delete).not.toHaveBeenCalled();
    expect(toasts.messages().map((toast) => toast.message)).toEqual(['List "Inbox" and 2 cards deleted.']);

    // Undo restores the row without a request; letting the toast go commits the DELETE.
    toasts.messages()[0]!.action!.run();
    await Promise.resolve();
    expect(ctx.lists()).toEqual([list]);
    expect(api.delete).not.toHaveBeenCalled();

    await lists.archiveList("list-1");
    toasts.flushPending();
    await Promise.resolve();
    expect(api.delete).toHaveBeenCalledWith("/lists/list-1");
  });

  it("uses singular card wording and does not delete a cancelled board", async () => {
    const { api, confirm, loadedConfirmationMessage, tabService } = await render({ tab: "boards", confirmResult: false, deletionImpactCount: 1 });
    const boards = tabService(WorkspaceSettingsBoardsPage, BoardsSettingsService);

    await boards.deleteBoard("board-1");

    expect(api.get).toHaveBeenCalledWith("/boards/board-1/deletion-impact");
    expect(confirm.openAfterLoading).toHaveBeenCalledWith({
      title: 'Delete "Roadmap"?',
      loadingMessage: "Checking how many cards will be deleted...",
    }, expect.any(Function));
    expect(loadedConfirmationMessage()).toBe("1 card will also be permanently deleted. Are you sure?");
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("ignores repeated delete clicks while the card count is loading", async () => {
    const { api, confirm, tabService } = await render({ tab: "boards" });
    const boards = tabService(WorkspaceSettingsBoardsPage, BoardsSettingsService);
    let resolveImpact!: (impact: { cardCount: number }) => void;
    api.get.mockImplementationOnce(() => new Promise((resolve) => { resolveImpact = resolve; }));

    const firstDelete = boards.deleteBoard("board-1");
    const repeatedDelete = boards.deleteBoard("board-1");

    expect(confirm.openAfterLoading).toHaveBeenCalledTimes(1);
    expect(api.get.mock.calls.filter(([path]) => path === "/boards/board-1/deletion-impact")).toHaveLength(1);
    await repeatedDelete;
    resolveImpact({ cardCount: 4 });
    await firstDelete;
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it("keeps the board form enabled but blocks an over-limit submission in the handler", async () => {
    const { api, upgradePromptOpen, root, tabService } = await render({ renderTemplate: true, tab: "boards", maxBoards: 1 });
    const boards = tabService(WorkspaceSettingsBoardsPage, BoardsSettingsService);
    boards.newBoardName.set("Blocked board");
    harness.detectChanges();

    expect(root().querySelector<HTMLButtonElement>('button[aria-label="Add board"]')?.disabled).toBe(false);

    await boards.createBoard(new Event("submit"));

    expect(api.post).not.toHaveBeenCalled();
    expect(upgradePromptOpen).toHaveBeenCalledWith({
      reason: "board",
      source: "workspace_settings",
      boardCount: 1,
      automationAllowance: undefined,
      currentUsage: undefined,
    });
  });

  it("disables custom webhook and chat destination activation on Free", async () => {
    const { openTab, root } = await render({
      renderTemplate: true,
      tab: "api",
      webhooksAllowed: false,
      webhooks: [{
        id: "webhook-free",
        workspaceId: "workspace-1",
        name: "Paused webhook",
        url: "https://example.com/kanera",
        eventTypes: [],
        enabled: false,
        lastSuccessfulAt: null,
        createdAt: new Date("2026-05-21T00:00:00.000Z"),
        updatedAt: new Date("2026-05-21T00:00:00.000Z"),
      }],
      chatDestinations: [{
        id: "chat-free",
        workspaceId: "workspace-1",
        provider: "slack",
        name: "Paused chat",
        eventTypes: ["card_created"],
        priorityFieldId: null,
        enabled: false,
        connectionSummary: "Webhook configured",
        lastSuccessfulAt: null,
        createdAt: new Date("2026-05-21T00:00:00.000Z"),
        updatedAt: new Date("2026-05-21T00:00:00.000Z"),
      }],
    });

    expect(root().textContent).toContain("Webhooks aren't available on your plan");
    expect(root().querySelector(".webhook-form")).toBeNull();
    expect(root().querySelector<HTMLButtonElement>('[aria-label="Enable webhook"]')?.disabled).toBe(true);

    await openTab("integrations");
    expect(root().textContent).toContain("Chat destinations aren't available on your plan");
    expect(root().querySelector(".chat-destination-form")).toBeNull();
    expect(root().querySelector<HTMLButtonElement>('[aria-label="Enable destination"]')?.disabled).toBe(true);
    expect(root().querySelector<HTMLButtonElement>('[aria-label="Send test"]')?.disabled).toBe(true);
  });

  it("allows a just-disabled automation to be enabled again when the enabled limit has headroom", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations", maxEnabledAutomations: 1 });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    const enabled = automation({ id: "automation-1", enabled: true });
    const disabledA = automation({ id: "automation-2", enabled: false, position: "2000.0000000000" });
    const disabledB = automation({ id: "automation-3", enabled: false, position: "3000.0000000000" });
    ctx.automations.set([enabled, disabledA, disabledB]);

    api.patch.mockResolvedValueOnce({ ...enabled, enabled: false });
    await svc.toggleAutomationEnabled(enabled);

    const justDisabled = ctx.automations().find((item) => item.id === enabled.id)!;
    expect(justDisabled.enabled).toBe(false);
    expect(svc.canToggleAutomationEnabled(justDisabled)).toBe(true);
    expect(svc.canToggleAutomationEnabled(disabledA)).toBe(true);
    expect(svc.canToggleAutomationEnabled(disabledB)).toBe(true);
  });

  it("surfaces a buy-more-seats error without retrying when the seat pool is full", async () => {
    const { api, confirm, ctx, tabService } = await render({ tab: "guests" });
    const guests = tabService(WorkspaceSettingsGuestsPage, GuestsSettingsService);
    ctx.guestBoards.set([{
      id: "board-2",
      name: "Client Delivery",
      icon: null,
      iconColor: null,
      position: "2000.0000000000",
    }]);
    guests.guestBoardId.set("board-2");
    guests.guestEmail.set("guest@example.com");
    guests.guestRole.set("editor");
    api.post.mockRejectedValueOnce(new ApiError(402, { code: "SEAT_LIMIT_REACHED", message: "All purchased seats are in use." }));

    await guests.inviteGuest(new Event("submit"));

    // Block-until-buy: no confirm dialog, no retry — the admin is told to buy more seats first.
    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenNthCalledWith(1, "/workspaces/workspace-1/guests/seat-preview", {
      boardId: "board-2",
      email: "guest@example.com",
      role: "editor",
      assignedItemsOnly: false,
    });
    expect(guests.guestError()).toContain("Buy more seats");
  });

  it("updates existing guest rows when a paid external seat is added or removed", async () => {
    const { api, ctx, tabService } = await render({ tab: "guests" });
    const guests = tabService(WorkspaceSettingsGuestsPage, GuestsSettingsService);
    ctx.guestBoards.set([{ id: "board-2", name: "Delivery", icon: null, iconColor: null, position: "2000.0000000000" }]);
    guests.guestBoardId.set("board-2");
    guests.guestEmail.set("guest@example.com");
    ctx.acceptedGuests.set([
      {
        boardId: "board-1",
        boardName: "Roadmap",
        userId: "guest-1",
        role: "editor",
        addedAt: new Date("2026-05-21T00:00:00.000Z"),
        email: "guest@example.com",
        displayName: "Guest User",
        avatarUrl: null,
        clientId: "external-client",
        paidGuestSeat: false,
      },
    ]);
    api.post.mockResolvedValueOnce({ paidGuestSeatRequired: true, paidGuestSeatActive: false });
    api.post.mockResolvedValueOnce({
      status: "added",
      guest: {
        boardId: "board-2",
        boardName: "Delivery",
        userId: "guest-1",
        role: "editor",
        addedAt: new Date("2026-05-21T00:00:00.000Z"),
        email: "guest@example.com",
        displayName: "Guest User",
        avatarUrl: null,
        clientId: "external-client",
        paidGuestSeat: true,
      },
    });

    await guests.inviteGuest(new Event("submit"));

    expect(ctx.acceptedGuests().filter((guest) => guest.userId === "guest-1").every((guest) => guest.paidGuestSeat)).toBe(true);

    api.delete.mockResolvedValueOnce({ paidGuestSeatRemoved: true });
    await guests.removeGuest("board-2", "guest-1");
    // The removal is deferred behind an undo toast; the seat flag updates once the DELETE responds.
    expect(ctx.acceptedGuests().map((guest) => guest.boardId)).toEqual(["board-1"]);
    TestBed.inject(ToastService).flushPending();
    await Promise.resolve();
    await Promise.resolve();

    expect(ctx.acceptedGuests().map((guest) => guest.boardId)).toEqual(["board-1"]);
    expect(ctx.acceptedGuests().filter((guest) => guest.userId === "guest-1").every((guest) => guest.paidGuestSeat === false)).toBe(true);
  });

  it("explains paid guest seat allocation before adding the guest", async () => {
    const { api, confirm, ctx, tabService } = await render({ tab: "guests", confirmResult: false });
    const guests = tabService(WorkspaceSettingsGuestsPage, GuestsSettingsService);
    ctx.guestBoards.set([{ id: "board-3", name: "Launch", icon: null, iconColor: null, position: "3000.0000000000" }]);
    guests.guestBoardId.set("board-3");
    guests.guestEmail.set("guest@example.com");
    guests.guestRole.set("editor");
    api.post.mockResolvedValueOnce({ paidGuestSeatRequired: true, paidGuestSeatActive: false });

    await guests.inviteGuest(new Event("submit"));

    expect(confirm.open).toHaveBeenCalledWith({
      title: "Use a paid seat for this guest?",
      message: expect.stringContaining("Adding their second board uses one of your purchased seats"),
      confirmLabel: "Use seat",
      danger: false,
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/guests/seat-preview", {
      boardId: "board-3",
      email: "guest@example.com",
      role: "editor",
      assignedItemsOnly: false,
    });
    expect(ctx.acceptedGuests()).toEqual([]);
  });

  it("shows an error instead of resetting when the email already has board access", async () => {
    const { api, ctx, tabService } = await render({ tab: "guests" });
    const guests = tabService(WorkspaceSettingsGuestsPage, GuestsSettingsService);
    ctx.guestBoards.set([{ id: "board-3", name: "Launch", icon: null, iconColor: null, position: "3000.0000000000" }]);
    guests.guestBoardId.set("board-3");
    guests.guestEmail.set("member@example.com");
    guests.guestRole.set("editor");
    api.post.mockRejectedValueOnce(new ApiError(409, { message: "This person already has access to this board." }));

    await guests.inviteGuest(new Event("submit"));

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/guests/seat-preview", {
      boardId: "board-3",
      email: "member@example.com",
      role: "editor",
      assignedItemsOnly: false,
    });
    expect(guests.guestError()).toBe("This person already has access to this board.");
    expect(guests.guestEmail()).toBe("member@example.com");
  });

  it("keeps legacy editor coercions distinct from execution defaults", async () => {
    const { ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    const legacyActions = [
      { type: "add_labels", config: { labelId: "label-1" } },
      { type: "remove_labels", config: undefined, labelId: "label-2" },
      { type: "add_assignees", config: { userId: "user-1" } },
      { type: "remove_assignees", config: { userIds: ["user-2", "", 123] } },
      { type: "set_completion", config: {} },
      { type: "set_completion", config: { completed: "false" } },
      { type: "set_due_date", config: { offsetDays: "6", slot: "unknown" } },
    ].map((action, index) => ({ ...automation().actions[0], ...action, id: `legacy-${index}` })) as WireAutomation["actions"];
    ctx.automations.set([automation({ actions: legacyActions })]);

    expect(svc.automationDraftActions("automation-1")).toEqual([
      { type: "add_labels", config: { labelIds: ["label-1"] } },
      { type: "remove_labels", config: { labelIds: ["label-2"] } },
      { type: "add_assignees", config: { userIds: ["user-1"] } },
      { type: "remove_assignees", config: { userIds: ["user-2"] } },
      { type: "set_completion", config: { completed: true } },
      { type: "set_completion", config: { completed: false } },
      { type: "set_due_date", config: { offsetDays: 6, slot: "anyTime" } },
    ]);
  });

  it("keeps unfinished automation actions as unsaved drafts", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    const rule = {
      id: "automation-1",
      workspaceId: "workspace-1",
      enabled: true,
      position: "1000.0000000000",
      triggerType: "card_enters_list",
      triggerListId: "list-1",
      triggerUserIds: null,
      triggerLabelId: null,
      triggerCustomFieldId: null,
      triggerCustomFieldValue: null,
      triggerDaysBefore: null,
      triggerThresholdSource: null,
      triggerThresholdAmount: null,
      triggerThresholdUnit: null,
      triggerIncludeExisting: false,
      applyOnCreate: true,
      applyOnMove: true,
      archivedAt: null,
      createdAt: new Date("2026-05-21T00:00:00.000Z"),
      updatedAt: new Date("2026-05-21T00:00:00.000Z"),
      actions: [{
        id: "action-1",
        automationId: "automation-1",
        type: "set_completion",
        config: { completed: true },
        position: "1000.0000000000",
        createdAt: new Date("2026-05-21T00:00:00.000Z"),
        updatedAt: new Date("2026-05-21T00:00:00.000Z"),
      }],
      runStats: null,
    } satisfies WireAutomation;
    ctx.automations.set([rule]);
    svc.toggleAutomationExpanded("automation-1");

    svc.updateAutomationActionType("automation-1", 0, "add_labels");
    await flushAsyncEffects();

    expect(api.put).toHaveBeenCalledWith("/automations/automation-1/actions", { actions: [] });
    const draft = svc.automationDraftActions("automation-1")[0];
    expect(draft).toEqual({ type: "add_labels", config: { labelIds: [] } });
    expect(svc.automationActionSummary(draft!)).toBe("Add label (choose label)");

    ctx.applyAutomationUpdated({
      ...rule,
      actions: [],
    });

    expect(svc.automationDraftActions("automation-1")[0]).toEqual({ type: "add_labels", config: { labelIds: [] } });
  });

  it("does not create more than thirty automations", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    ctx.lists.set([workspaceList()]);
    ctx.automations.set(automations(AUTOMATION_LIMIT));
    api.post.mockClear();

    await svc.addAutomation(new Event("submit"));

    expect(api.post).not.toHaveBeenCalled();
  });

  it("matches example ingredients at word starts, not inside unrelated words", async () => {
    const { ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    // Each name contains a hint as a substring but means something else: Delivery is not a "live"
    // list, Incomplete is not "complete", and Check-in is not a review step.
    ctx.lists.set([
      workspaceList({ id: "list-1", name: "Inbox" }),
      workspaceList({ id: "list-2", name: "Check-in", position: "2000.0000000000" }),
      workspaceList({ id: "list-3", name: "Delivery", position: "3000.0000000000" }),
      workspaceList({ id: "list-4", name: "Incomplete", position: "4000.0000000000" }),
      workspaceList({ id: "list-5", name: "Archive", position: "5000.0000000000" }),
    ]);
    ctx.labels.set([cardLabel({ id: "label-1", name: "Issue" })]);

    const byId = new Map(svc.automationRecipes().map((recipe) => [recipe.id, recipe]));
    // No done list by name, and no positional guess: the last list is as often Archive as Done.
    expect(byId.get("finish-cleanly")?.available).toBe(false);
    expect(byId.get("finish-cleanly")?.requirement).toBe("Needs a list named Done, Complete or similar.");
    expect(byId.get("checklists-to-review")?.available).toBe(false);
    expect(byId.get("escalate-consistently")?.available).toBe(false);
  });

  it("only moves ticked work to a done list when there is one way for work to end", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    ctx.lists.set([workspaceList({ id: "list-1", name: "To Do" }), workspaceList({ id: "list-2", name: "Done", position: "2000.0000000000" })]);
    api.post.mockClear();
    api.post.mockResolvedValueOnce(automation({ id: "automation-new", enabled: false, triggerType: "card_marked_complete", triggerListId: null }));

    await svc.applyAutomationRecipe("complete-to-done");

    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/automations", {
      triggerType: "card_marked_complete",
      actions: [{ type: "move_to_list", config: { listId: "list-2", placement: "top" } }],
    });

    ctx.lists.update((lists) => [...lists, workspaceList({ id: "list-3", name: "Cancelled", position: "3000.0000000000" })]);
    expect(svc.automationRecipes().find((recipe) => recipe.id === "complete-to-done")?.available).toBe(false);
  });

  it("sets a response target only when a request is created, never when it moves back", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    ctx.lists.set([workspaceList({ id: "list-1", name: "Support requests" })]);
    api.post.mockClear();
    api.post.mockResolvedValueOnce(automation({ id: "automation-new", enabled: false, triggerListId: "list-1" }));

    await svc.applyAutomationRecipe("request-response-target");

    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/automations", expect.objectContaining({ triggerListId: "list-1", applyOnCreate: true, applyOnMove: false }));
  });

  it("hides examples whose trigger needs a planning feature the workspace has switched off", async () => {
    const { ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    ctx.lists.set([workspaceList({ id: "list-1", name: "Inbox", inProgress: true }), workspaceList({ id: "list-2", name: "Done", position: "2000.0000000000" })]);
    const offered = () => svc.automationRecipes().map((recipe) => recipe.id);

    expect(offered()).toEqual(expect.arrayContaining(["flag-long-running", "surface-on-start-date", "pick-up-unblocked", "catch-scheduling-conflicts"]));

    // Conflicts need both: without dependencies nothing chains, so nothing can conflict.
    ctx.featureDrafts.set({ dependencies: false, timeline: true, inProgress: true });
    expect(offered()).not.toContain("pick-up-unblocked");
    expect(offered()).not.toContain("catch-scheduling-conflicts");
    expect(offered()).toContain("surface-on-start-date");

    // The organisation's master switch wins over the workspace's own.
    ctx.featureDrafts.set({ dependencies: true, timeline: true, inProgress: true });
    ctx.organisationFeatures.set({ dependencies: true, timeline: false, inProgress: false });
    expect(offered()).not.toContain("surface-on-start-date");
    expect(offered()).not.toContain("catch-scheduling-conflicts");
    expect(offered()).not.toContain("flag-long-running");
    expect(offered()).toContain("pick-up-unblocked");
  });

  it("does not create a hidden example even when asked for it by id", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    ctx.lists.set([workspaceList({ id: "list-1", name: "Inbox" })]);
    ctx.featureDrafts.set({ dependencies: false, timeline: true, inProgress: true });
    api.post.mockClear();

    await svc.applyAutomationRecipe("pick-up-unblocked");

    expect(api.post).not.toHaveBeenCalled();
  });

  it("finds the in-progress list by name once time in progress is switched off", async () => {
    const { ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    // "Inbox" still carries the In progress marking from before the feature was switched off; the
    // admin can no longer see that marking, so the example must not act on it.
    ctx.lists.set([
      workspaceList({ id: "list-1", name: "Inbox", inProgress: true }),
      workspaceList({ id: "list-2", name: "Doing", position: "2000.0000000000" }),
    ]);
    ctx.featureDrafts.set({ dependencies: true, timeline: true, inProgress: false });

    const reopen = () => svc.automationRecipes().find((recipe) => recipe.id === "reopen-on-return");
    expect(reopen()?.detail).toBe("When a card moves back into Doing, mark it incomplete.");

    ctx.lists.set([workspaceList({ id: "list-1", name: "Inbox", inProgress: true })]);
    expect(reopen()?.available).toBe(false);
    expect(reopen()?.requirement).toBe("Needs a list named In progress, Doing or similar.");
  });

  it("flushes a queued actions save when the settings page is destroyed", async () => {
    const { api, ctx, page, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    ctx.fields.set([customField()]);
    ctx.automations.set([automation()]);
    svc.toggleAutomationExpanded("automation-1");
    svc.updateAutomationActionType("automation-1", 0, "populate_custom_field");
    await flushAsyncEffects();
    api.put.mockClear();
    vi.useFakeTimers();

    svc.updateAutomationPopulateText("automation-1", 0, "Ready to bill");
    // Navigating away mid-edit must not silently drop the pending write.
    page.ngOnDestroy();

    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenLastCalledWith("/automations/automation-1/actions", {
      actions: [{ type: "populate_custom_field", config: { fieldId: "field-1", onlyIfEmpty: true, value: { kind: "text", text: "Ready to bill" } } }],
    });
  });

  it("keeps at least one of Created or Moved on a list-entry rule", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    const onlyCreate = automation({ applyOnCreate: true, applyOnMove: false });
    ctx.automations.set([onlyCreate]);
    api.patch.mockClear();

    // Clearing the last scope would leave an "Enabled" rule that can never match a card.
    expect(svc.canToggleAutomationApply(onlyCreate, "applyOnCreate")).toBe(false);
    expect(svc.canToggleAutomationApply(onlyCreate, "applyOnMove")).toBe(true);
    await svc.toggleAutomationApply("automation-1", "applyOnCreate");
    expect(api.patch).not.toHaveBeenCalled();

    api.patch.mockResolvedValueOnce({ ...onlyCreate, applyOnMove: true });
    await svc.toggleAutomationApply("automation-1", "applyOnMove");
    expect(api.patch).toHaveBeenCalledWith("/automations/automation-1", { applyOnMove: true });
  });

  it("flags a rule as failing only when its most recent run failed", async () => {
    const { tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    const failedAt = new Date("2026-05-22T09:00:00.000Z");
    const recoveredAt = new Date("2026-05-23T09:00:00.000Z");

    const failing = automation({
      runStats: automationRunStats({ failedRunCount: 1, lastFailedRunAt: failedAt, lastRunAt: failedAt, lastFailureMessage: "list not in workspace" }),
    });
    expect(svc.automationLastRunFailed(failing)).toBe(true);
    expect(svc.automationFailureMessage(failing)).toBe("list not in workspace");

    // lastRunAt is stamped on every outcome, so a later success moves it past lastFailedRunAt.
    const recovered = automation({
      runStats: automationRunStats({ failedRunCount: 1, lastFailedRunAt: failedAt, lastEffectfulRunAt: recoveredAt, lastRunAt: recoveredAt, lastFailureMessage: "list not in workspace" }),
    });
    expect(svc.automationLastRunFailed(recovered)).toBe(false);
    expect(svc.automationFailureMessage(recovered)).toBeNull();
  });

  it("duplicates a rule with its trigger and complete actions, disabled", async () => {
    const { api, ctx, tabService } = await render({ tab: "automations" });
    const svc = tabService(WorkspaceSettingsAutomationsPage, AutomationsSettingsService);
    ctx.lists.set([workspaceList()]);
    ctx.labels.set([cardLabel()]);
    const source = automation({
      applyOnMove: false,
      actions: [{
        id: "action-1",
        automationId: "automation-1",
        type: "add_labels",
        config: { labelIds: ["label-1"] },
        position: "1000.0000000000",
        createdAt: new Date("2026-05-21T00:00:00.000Z"),
        updatedAt: new Date("2026-05-21T00:00:00.000Z"),
      }],
    });
    ctx.automations.set([source]);
    api.post.mockClear();
    api.post.mockResolvedValueOnce(automation({ id: "automation-2", enabled: false, position: "500.0000000000" }));

    await svc.duplicateAutomation("automation-1");

    // No `enabled` in the body: the create DTO defaults it to false so a copy cannot fire unreviewed.
    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/automations", {
      triggerType: "card_enters_list",
      triggerListId: "list-1",
      triggerUserIds: null,
      triggerLabelId: null,
      triggerCustomFieldId: null,
      triggerCustomFieldValue: null,
      triggerDaysBefore: null,
      triggerThresholdSource: null,
      triggerThresholdAmount: null,
      triggerThresholdUnit: null,
      triggerIncludeExisting: false,
      applyOnCreate: true,
      applyOnMove: false,
      actions: [{ type: "add_labels", config: { labelIds: ["label-1"] } }],
    });
    expect(ctx.automations().map((item) => item.id)).toContain("automation-2");
  });

  it("treats organisation owners and admins as fixed workspace admins", async () => {
    const { api, ctx, tabService } = await render({ tab: "members" });
    const members = tabService(WorkspaceSettingsMembersPage, MembersSettingsService);
    const inheritedAdmin = member({ userId: "org-admin", role: "admin", orgRole: "admin" });
    ctx.members.set([inheritedAdmin]);
    api.patch.mockClear();
    api.delete.mockClear();

    expect(members.isInheritedWorkspaceAdmin(inheritedAdmin)).toBe(true);
    await members.updateMemberRole(inheritedAdmin.userId, "member");
    await members.removeMember(inheritedAdmin.userId);

    expect(api.patch).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("navigates out when the current user loses workspace admin access", async () => {
    const { api, socket, navigateSpy } = await render();
    api.get.mockResolvedValueOnce([member({ role: "member", orgRole: "member" })]);

    socket.trigger("workspace:member:updated", {
      workspaceId: "workspace-1",
      member: { workspaceId: "workspace-1", userId: "user-1", role: "member", addedAt: new Date() },
    });

    await vi.waitFor(() => expect(navigateSpy).toHaveBeenCalledWith(["/"]));
  });

  it("flushes a pending workspace rename when leaving the settings page", async () => {
    const { api, page, tabService } = await render({ tab: "general" });
    const general = tabService(WorkspaceSettingsGeneralPage, GeneralSettingsService);
    api.patch.mockClear();
    vi.useFakeTimers();

    general.updateWorkspaceName("Renamed Workspace");
    expect(api.patch).not.toHaveBeenCalled();

    // Leaving before the 300ms debounce fires must still persist the rename.
    page.ngOnDestroy();

    expect(api.patch).toHaveBeenCalledWith("/workspaces/workspace-1", { name: "Renamed Workspace" });
  });

  it("loads a switched workspace once when a rename was still pending", async () => {
    const { api, tabService } = await render({ tab: "general" });
    const general = tabService(WorkspaceSettingsGeneralPage, GeneralSettingsService);
    const workspaceOneGet = api.get.getMockImplementation()!;
    api.get.mockImplementation((path: string) => workspaceOneGet(path.replace("workspace-2", "workspace-1")));
    api.get.mockClear();

    // The pending rename is flushed by the reset that runs inside the route effect. Its reads of the
    // old workspace and draft name must not subscribe that effect, or the load below re-runs it.
    general.updateWorkspaceName("Renamed Workspace");
    await harness.navigateByUrl("/w/workspace-2/settings/general");
    for (let i = 0; i < 3; i++) {
      harness.detectChanges();
      await harness.fixture.whenStable();
      await flushAsyncEffects();
    }

    expect(api.patch).toHaveBeenCalledWith("/workspaces/workspace-1", { name: "Renamed Workspace" });
    expect(api.get.mock.calls.filter(([path]) => path === "/workspaces/workspace-2")).toHaveLength(1);
  });

  it("ignores stale automation:updated echoes even when the Automations tab is not open", async () => {
    const { ctx, socket } = await render({ tab: "general" });
    const newer = automation({
      id: "automation-1",
      enabled: true,
      updatedAt: new Date("2026-05-22T12:00:00.000Z"),
    });
    const stale = automation({
      id: "automation-1",
      enabled: false,
      updatedAt: new Date("2026-05-21T12:00:00.000Z"),
    });
    ctx.automations.set([newer]);

    socket.trigger("automation:updated", { workspaceId: "workspace-1", automation: stale });

    expect(ctx.automations()[0]?.enabled).toBe(true);
  });

});
