import { createComponentFixture, type HtmlComponentFixture } from "../../../test/component-fixture";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, Router } from "@angular/router";
import { AUTOMATION_LIMIT } from "@kanera/shared/automation-limits";
import type { Board, BoardGroup, List, Workspace, WorkspaceMember } from "@kanera/shared/schema";
import type { WireAutomation, WireCardLabel, WireCustomField } from "@kanera/shared/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import type { AppSocket } from "../../core/realtime/socket.service";
import { SocketService } from "../../core/realtime/socket.service";
import { AppTitleService } from "../../core/title/app-title.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { ToastService } from "../../shared/toast.service";
import { ConfirmService } from "../../shared/confirm.service";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { WorkspaceSettingsPage } from "./workspace-settings.page";

class SocketStub {
  private readonly handlers = new Map<string, (...args: unknown[]) => void>();
  readonly on = vi.fn((event: string, handler: (...args: unknown[]) => void) => { this.handlers.set(event, handler); return this; });
  readonly off = vi.fn(() => this);

  trigger(event: string, payload: unknown) { this.handlers.get(event)?.(payload); }

  asSocket(): AppSocket {
    return this as unknown as AppSocket;
  }
}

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
  let fixture: HtmlComponentFixture<WorkspaceSettingsPage>;
  let activeSettingsRoute: string;

  async function flushAsyncEffects() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function render(auth: {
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

    await TestBed.configureTestingModule({
      imports: [WorkspaceSettingsPage],
      providers: [
        provideZonelessChangeDetection(),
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
        {
          provide: ActivatedRoute,
          useValue: {
            get firstChild() {
              return { snapshot: { url: [{ path: activeSettingsRoute }] } };
            },
          },
        },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: UpgradePromptService, useValue: { open: upgradePromptOpen } },
        { provide: SocketService, useValue: { activeWorkspaceIds: signal(new Set<string>()), connect: vi.fn(() => socket.asSocket()), joinWorkspace: vi.fn(() => vi.fn()), displayedOnline: signal(true), reconnecting: signal(false), accessRefreshing: signal(false) } },
        { provide: WorkspaceService, useValue: { setActiveAccentColor: vi.fn(), updateAccentColor: vi.fn() } },
      ],
    }).compileComponents();

    activeSettingsRoute = "boards";
    fixture = createComponentFixture(WorkspaceSettingsPage);
    if (auth.standalone) fixture.componentRef.setInput("boardId", "board-1");
    else fixture.componentRef.setInput("workspaceId", "workspace-1");
    fixture.detectChanges();
    await fixture.whenStable();
    await flushAsyncEffects();
    fixture.componentInstance.selectedTab.set("boards");
    fixture.detectChanges();

    // Board counts load through a POST query during setup; mutation assertions below measure
    // only the action under test, after that initial read has settled.
    api.post.mockClear();

    return {
      api,
      socket,
      router: TestBed.inject(Router) as unknown as { navigate: ReturnType<typeof vi.fn> },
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
    const { api } = await render({ standalone: true });
    vi.useFakeTimers();

    fixture.componentInstance.updateWorkspaceName("Solo Roadmap renamed");
    fixture.componentInstance.saveWorkspaceNameNow();

    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenCalledWith("/boards/board-1", { name: "Solo Roadmap renamed" });
    vi.advanceTimersByTime(300);
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it("confirms the exact board-link count before disabling and deleting links", async () => {
    const { api, confirm } = await render({ boardLinkCount: 2 });

    await fixture.componentInstance.updateBoardLinkingEnabled(false);

    expect(api.get).toHaveBeenCalledWith("/workspaces/workspace-1/mirror-status");
    expect(confirm.open).toHaveBeenCalledWith({
      title: "Disable board linking?",
      message: "2 board links will be deleted. This cannot be undone.",
      confirmLabel: "Disable and delete links",
      danger: true,
    });
    expect(api.patch).toHaveBeenCalledWith("/workspaces/workspace-1", { boardLinkingEnabled: false });
    expect(fixture.componentInstance.workspace()?.boardLinkingEnabled).toBe(false);
  });

  it("keeps board linking enabled when destructive confirmation is cancelled", async () => {
    const { api } = await render({ boardLinkCount: 1, confirmResult: false });
    fixture.componentInstance.selectedTab.set("general");
    fixture.detectChanges();
    const checkbox = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[aria-label="Enable board linking"]');
    expect(checkbox?.checked).toBe(true);

    checkbox?.click();
    expect(checkbox?.checked).toBe(false);
    await vi.waitFor(() => expect(checkbox?.checked).toBe(true));

    expect(api.patch).not.toHaveBeenCalled();
    expect(fixture.componentInstance.workspace()?.boardLinkingEnabled).toBe(true);
    expect(fixture.componentInstance.boardLinkingEnabledDraft()).toBe(true);
  });

  it("asks for confirmation before deleting a workspace from the danger zone", async () => {
    const { api, confirm } = await render({ confirmResult: false });

    await fixture.componentInstance.deleteWorkspace();

    expect(confirm.open).toHaveBeenCalledWith({
      title: 'Delete workspace "Delivery"?',
      message: "This will permanently delete all boards, lists, attachments and cards inside it.",
      confirmLabel: "Delete workspace",
      confirmationText: "Delivery",
    });
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("hides a deleted list at once, names the card count in the undo toast, and deletes only after it", async () => {
    const { api, confirm } = await render({ deletionImpactCount: 2 });
    const component = fixture.componentInstance;
    const list = workspaceList();
    component.lists.set([list]);
    const toasts = TestBed.inject(ToastService);

    await component.archiveList("list-1");

    expect(api.get).toHaveBeenCalledWith("/lists/list-1/deletion-impact");
    expect(confirm.openAfterLoading).not.toHaveBeenCalled();
    expect(component.lists()).toEqual([]);
    expect(api.delete).not.toHaveBeenCalled();
    expect(toasts.messages().map((toast) => toast.message)).toEqual(['List "Inbox" and 2 cards deleted.']);

    // Undo restores the row without a request; letting the toast go commits the DELETE.
    toasts.messages()[0]!.action!.run();
    await Promise.resolve();
    expect(component.lists()).toEqual([list]);
    expect(api.delete).not.toHaveBeenCalled();

    await component.archiveList("list-1");
    toasts.flushPending();
    await Promise.resolve();
    expect(api.delete).toHaveBeenCalledWith("/lists/list-1");
  });

  it("uses singular card wording and does not delete a cancelled board", async () => {
    const { api, confirm, loadedConfirmationMessage } = await render({ confirmResult: false, deletionImpactCount: 1 });

    await fixture.componentInstance.deleteBoard("board-1");

    expect(api.get).toHaveBeenCalledWith("/boards/board-1/deletion-impact");
    expect(confirm.openAfterLoading).toHaveBeenCalledWith({
      title: 'Delete "Roadmap"?',
      loadingMessage: "Checking how many cards will be deleted...",
    }, expect.any(Function));
    expect(loadedConfirmationMessage()).toBe("1 card will also be permanently deleted. Are you sure?");
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("ignores repeated delete clicks while the card count is loading", async () => {
    const { api, confirm } = await render();
    let resolveImpact!: (impact: { cardCount: number }) => void;
    api.get.mockImplementationOnce(() => new Promise((resolve) => { resolveImpact = resolve; }));

    const firstDelete = fixture.componentInstance.deleteBoard("board-1");
    const repeatedDelete = fixture.componentInstance.deleteBoard("board-1");

    expect(confirm.openAfterLoading).toHaveBeenCalledTimes(1);
    expect(api.get.mock.calls.filter(([path]) => path === "/boards/board-1/deletion-impact")).toHaveLength(1);
    await repeatedDelete;
    resolveImpact({ cardCount: 4 });
    await firstDelete;
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it("keeps the board form enabled but blocks an over-limit submission in the handler", async () => {
    const { api, upgradePromptOpen } = await render({ maxBoards: 1 });
    fixture.componentInstance.newBoardName.set("Blocked board");
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button[aria-label="Add board"]')?.disabled).toBe(false);

    await fixture.componentInstance.createBoard(new Event("submit"));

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
    await render({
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

    fixture.componentInstance.selectedTab.set("api");
    fixture.detectChanges();
    let root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("Webhooks aren't available on your plan");
    expect(root.querySelector(".webhook-form")).toBeNull();
    expect(root.querySelector<HTMLButtonElement>('[aria-label="Enable webhook"]')?.disabled).toBe(true);

    fixture.componentInstance.selectedTab.set("integrations");
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("Chat destinations aren't available on your plan");
    expect(root.querySelector(".chat-destination-form")).toBeNull();
    expect(root.querySelector<HTMLButtonElement>('[aria-label="Enable destination"]')?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[aria-label="Send test"]')?.disabled).toBe(true);
  });

  it("allows a just-disabled automation to be enabled again when the enabled limit has headroom", async () => {
    const { api } = await render({ maxEnabledAutomations: 1 });
    const component = fixture.componentInstance;
    const enabled = automation({ id: "automation-1", enabled: true });
    const disabledA = automation({ id: "automation-2", enabled: false, position: "2000.0000000000" });
    const disabledB = automation({ id: "automation-3", enabled: false, position: "3000.0000000000" });
    component.automations.set([enabled, disabledA, disabledB]);

    api.patch.mockResolvedValueOnce({ ...enabled, enabled: false });
    await component.toggleAutomationEnabled(enabled);

    const justDisabled = component.automations().find((item) => item.id === enabled.id)!;
    expect(justDisabled.enabled).toBe(false);
    expect(component.canToggleAutomationEnabled(justDisabled)).toBe(true);
    expect(component.canToggleAutomationEnabled(disabledA)).toBe(true);
    expect(component.canToggleAutomationEnabled(disabledB)).toBe(true);
  });

  it("surfaces a buy-more-seats error without retrying when the seat pool is full", async () => {
    const { api, confirm } = await render();
    const component = fixture.componentInstance;
    component.guestBoards.set([{
      id: "board-2",
      name: "Client Delivery",
      icon: null,
      iconColor: null,
      position: "2000.0000000000",
    }]);
    component.guestBoardId.set("board-2");
    component.guestEmail.set("guest@example.com");
    component.guestRole.set("editor");
    api.post.mockRejectedValueOnce(new ApiError(402, { code: "SEAT_LIMIT_REACHED", message: "All purchased seats are in use." }));

    await component.inviteGuest(new Event("submit"));

    // Block-until-buy: no confirm dialog, no retry — the admin is told to buy more seats first.
    expect(confirm.open).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenNthCalledWith(1, "/workspaces/workspace-1/guests/seat-preview", {
      boardId: "board-2",
      email: "guest@example.com",
      role: "editor",
      assignedItemsOnly: false,
    });
    expect(component.guestError()).toContain("Buy more seats");
  });

  it("updates existing guest rows when a paid external seat is added or removed", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.guestBoards.set([{ id: "board-2", name: "Delivery", icon: null, iconColor: null, position: "2000.0000000000" }]);
    component.guestBoardId.set("board-2");
    component.guestEmail.set("guest@example.com");
    component.acceptedGuests.set([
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

    await component.inviteGuest(new Event("submit"));

    expect(component.acceptedGuests().filter((guest) => guest.userId === "guest-1").every((guest) => guest.paidGuestSeat)).toBe(true);

    api.delete.mockResolvedValueOnce({ paidGuestSeatRemoved: true });
    await component.removeGuest("board-2", "guest-1");
    // The removal is deferred behind an undo toast; the seat flag updates once the DELETE responds.
    expect(component.acceptedGuests().map((guest) => guest.boardId)).toEqual(["board-1"]);
    TestBed.inject(ToastService).flushPending();
    await Promise.resolve();
    await Promise.resolve();

    expect(component.acceptedGuests().map((guest) => guest.boardId)).toEqual(["board-1"]);
    expect(component.acceptedGuests().filter((guest) => guest.userId === "guest-1").every((guest) => guest.paidGuestSeat === false)).toBe(true);
  });

  it("explains paid guest seat allocation before adding the guest", async () => {
    const { api, confirm } = await render({ confirmResult: false });
    const component = fixture.componentInstance;
    component.guestBoards.set([{ id: "board-3", name: "Launch", icon: null, iconColor: null, position: "3000.0000000000" }]);
    component.guestBoardId.set("board-3");
    component.guestEmail.set("guest@example.com");
    component.guestRole.set("editor");
    api.post.mockResolvedValueOnce({ paidGuestSeatRequired: true, paidGuestSeatActive: false });

    await component.inviteGuest(new Event("submit"));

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
    expect(component.acceptedGuests()).toEqual([]);
  });

  it("shows an error instead of resetting when the email already has board access", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.guestBoards.set([{ id: "board-3", name: "Launch", icon: null, iconColor: null, position: "3000.0000000000" }]);
    component.guestBoardId.set("board-3");
    component.guestEmail.set("member@example.com");
    component.guestRole.set("editor");
    api.post.mockRejectedValueOnce(new ApiError(409, { message: "This person already has access to this board." }));

    await component.inviteGuest(new Event("submit"));

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/guests/seat-preview", {
      boardId: "board-3",
      email: "member@example.com",
      role: "editor",
      assignedItemsOnly: false,
    });
    expect(component.guestError()).toBe("This person already has access to this board.");
    expect(component.guestEmail()).toBe("member@example.com");
  });

  it("keeps legacy editor coercions distinct from execution defaults", async () => {
    await render();
    const component = fixture.componentInstance;
    const legacyActions = [
      { type: "add_labels", config: { labelId: "label-1" } },
      { type: "remove_labels", config: undefined, labelId: "label-2" },
      { type: "add_assignees", config: { userId: "user-1" } },
      { type: "remove_assignees", config: { userIds: ["user-2", "", 123] } },
      { type: "set_completion", config: {} },
      { type: "set_completion", config: { completed: "false" } },
      { type: "set_due_date", config: { offsetDays: "6", slot: "unknown" } },
    ].map((action, index) => ({ ...automation().actions[0], ...action, id: `legacy-${index}` })) as WireAutomation["actions"];
    component.automations.set([automation({ actions: legacyActions })]);

    expect(component.automationDraftActions("automation-1")).toEqual([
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
    const { api } = await render();
    const component = fixture.componentInstance;
    const automation = {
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
    component.automations.set([automation]);
    component.toggleAutomationExpanded("automation-1");

    component.updateAutomationActionType("automation-1", 0, "add_labels");
    await flushAsyncEffects();

    expect(api.put).toHaveBeenCalledWith("/automations/automation-1/actions", { actions: [] });
    const draft = component.automationDraftActions("automation-1")[0];
    expect(draft).toEqual({ type: "add_labels", config: { labelIds: [] } });
    expect(component.automationActionSummary(draft!)).toBe("Add label (choose label)");

    (component as unknown as { replaceAutomation: (automation: WireAutomation) => void }).replaceAutomation({
      ...automation,
      actions: [],
    });

    expect(component.automationDraftActions("automation-1")[0]).toEqual({ type: "add_labels", config: { labelIds: [] } });
  });

  it("does not create more than thirty automations", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.lists.set([workspaceList()]);
    component.automations.set(automations(AUTOMATION_LIMIT));
    api.post.mockClear();

    await component.addAutomation(new Event("submit"));

    expect(api.post).not.toHaveBeenCalled();
  });

  it("matches example ingredients at word starts, not inside unrelated words", async () => {
    await render();
    const component = fixture.componentInstance;
    // Each name contains a hint as a substring but means something else: Delivery is not a "live"
    // list, Incomplete is not "complete", and Check-in is not a review step.
    component.lists.set([
      workspaceList({ id: "list-1", name: "Inbox" }),
      workspaceList({ id: "list-2", name: "Check-in", position: "2000.0000000000" }),
      workspaceList({ id: "list-3", name: "Delivery", position: "3000.0000000000" }),
      workspaceList({ id: "list-4", name: "Incomplete", position: "4000.0000000000" }),
      workspaceList({ id: "list-5", name: "Archive", position: "5000.0000000000" }),
    ]);
    component.labels.set([cardLabel({ id: "label-1", name: "Issue" })]);

    const byId = new Map(component.automationRecipes().map((recipe) => [recipe.id, recipe]));
    // No done list by name, and no positional guess: the last list is as often Archive as Done.
    expect(byId.get("finish-cleanly")?.available).toBe(false);
    expect(byId.get("finish-cleanly")?.requirement).toBe("Needs a list named Done, Complete or similar.");
    expect(byId.get("checklists-to-review")?.available).toBe(false);
    expect(byId.get("escalate-consistently")?.available).toBe(false);
  });

  it("only moves ticked work to a done list when there is one way for work to end", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.lists.set([workspaceList({ id: "list-1", name: "To Do" }), workspaceList({ id: "list-2", name: "Done", position: "2000.0000000000" })]);
    api.post.mockClear();
    api.post.mockResolvedValueOnce(automation({ id: "automation-new", enabled: false, triggerType: "card_marked_complete", triggerListId: null }));

    await component.applyAutomationRecipe("complete-to-done");

    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/automations", {
      triggerType: "card_marked_complete",
      actions: [{ type: "move_to_list", config: { listId: "list-2", placement: "top" } }],
    });

    component.lists.update((lists) => [...lists, workspaceList({ id: "list-3", name: "Cancelled", position: "3000.0000000000" })]);
    expect(component.automationRecipes().find((recipe) => recipe.id === "complete-to-done")?.available).toBe(false);
  });

  it("sets a response target only when a request is created, never when it moves back", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.lists.set([workspaceList({ id: "list-1", name: "Support requests" })]);
    api.post.mockClear();
    api.post.mockResolvedValueOnce(automation({ id: "automation-new", enabled: false, triggerListId: "list-1" }));

    await component.applyAutomationRecipe("request-response-target");

    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/automations", expect.objectContaining({ triggerListId: "list-1", applyOnCreate: true, applyOnMove: false }));
  });

  it("hides examples whose trigger needs a planning feature the workspace has switched off", async () => {
    await render();
    const component = fixture.componentInstance;
    component.lists.set([workspaceList({ id: "list-1", name: "Inbox", inProgress: true }), workspaceList({ id: "list-2", name: "Done", position: "2000.0000000000" })]);
    const offered = () => component.automationRecipes().map((recipe) => recipe.id);

    expect(offered()).toEqual(expect.arrayContaining(["flag-long-running", "surface-on-start-date", "pick-up-unblocked", "catch-scheduling-conflicts"]));

    // Conflicts need both: without dependencies nothing chains, so nothing can conflict.
    component.featureDrafts.set({ dependencies: false, timeline: true, inProgress: true });
    expect(offered()).not.toContain("pick-up-unblocked");
    expect(offered()).not.toContain("catch-scheduling-conflicts");
    expect(offered()).toContain("surface-on-start-date");

    // The organisation's master switch wins over the workspace's own.
    component.featureDrafts.set({ dependencies: true, timeline: true, inProgress: true });
    component.organisationFeatures.set({ dependencies: true, timeline: false, inProgress: false });
    expect(offered()).not.toContain("surface-on-start-date");
    expect(offered()).not.toContain("catch-scheduling-conflicts");
    expect(offered()).not.toContain("flag-long-running");
    expect(offered()).toContain("pick-up-unblocked");
  });

  it("does not create a hidden example even when asked for it by id", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.lists.set([workspaceList({ id: "list-1", name: "Inbox" })]);
    component.featureDrafts.set({ dependencies: false, timeline: true, inProgress: true });
    api.post.mockClear();

    await component.applyAutomationRecipe("pick-up-unblocked");

    expect(api.post).not.toHaveBeenCalled();
  });

  it("finds the in-progress list by name once time in progress is switched off", async () => {
    await render();
    const component = fixture.componentInstance;
    // "Inbox" still carries the In progress marking from before the feature was switched off; the
    // admin can no longer see that marking, so the example must not act on it.
    component.lists.set([
      workspaceList({ id: "list-1", name: "Inbox", inProgress: true }),
      workspaceList({ id: "list-2", name: "Doing", position: "2000.0000000000" }),
    ]);
    component.featureDrafts.set({ dependencies: true, timeline: true, inProgress: false });

    const reopen = () => component.automationRecipes().find((recipe) => recipe.id === "reopen-on-return");
    expect(reopen()?.detail).toBe("When a card moves back into Doing, mark it incomplete.");

    component.lists.set([workspaceList({ id: "list-1", name: "Inbox", inProgress: true })]);
    expect(reopen()?.available).toBe(false);
    expect(reopen()?.requirement).toBe("Needs a list named In progress, Doing or similar.");
  });

  it("flushes a queued actions save when the settings page is destroyed", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.fields.set([customField()]);
    component.automations.set([automation()]);
    component.toggleAutomationExpanded("automation-1");
    component.updateAutomationActionType("automation-1", 0, "populate_custom_field");
    await flushAsyncEffects();
    api.put.mockClear();
    vi.useFakeTimers();

    component.updateAutomationPopulateText("automation-1", 0, "Ready to bill");
    // Navigating away mid-edit must not silently drop the pending write.
    component.ngOnDestroy();

    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenLastCalledWith("/automations/automation-1/actions", {
      actions: [{ type: "populate_custom_field", config: { fieldId: "field-1", onlyIfEmpty: true, value: { kind: "text", text: "Ready to bill" } } }],
    });
  });

  it("keeps at least one of Created or Moved on a list-entry rule", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    const onlyCreate = automation({ applyOnCreate: true, applyOnMove: false });
    component.automations.set([onlyCreate]);
    api.patch.mockClear();

    // Clearing the last scope would leave an "Enabled" rule that can never match a card.
    expect(component.canToggleAutomationApply(onlyCreate, "applyOnCreate")).toBe(false);
    expect(component.canToggleAutomationApply(onlyCreate, "applyOnMove")).toBe(true);
    await component.toggleAutomationApply("automation-1", "applyOnCreate");
    expect(api.patch).not.toHaveBeenCalled();

    api.patch.mockResolvedValueOnce({ ...onlyCreate, applyOnMove: true });
    await component.toggleAutomationApply("automation-1", "applyOnMove");
    expect(api.patch).toHaveBeenCalledWith("/automations/automation-1", { applyOnMove: true });
  });

  it("flags a rule as failing only when its most recent run failed", async () => {
    await render();
    const component = fixture.componentInstance;
    const failedAt = new Date("2026-05-22T09:00:00.000Z");
    const recoveredAt = new Date("2026-05-23T09:00:00.000Z");

    const failing = automation({
      runStats: automationRunStats({ failedRunCount: 1, lastFailedRunAt: failedAt, lastRunAt: failedAt, lastFailureMessage: "list not in workspace" }),
    });
    expect(component.automationLastRunFailed(failing)).toBe(true);
    expect(component.automationFailureMessage(failing)).toBe("list not in workspace");

    // lastRunAt is stamped on every outcome, so a later success moves it past lastFailedRunAt.
    const recovered = automation({
      runStats: automationRunStats({ failedRunCount: 1, lastFailedRunAt: failedAt, lastEffectfulRunAt: recoveredAt, lastRunAt: recoveredAt, lastFailureMessage: "list not in workspace" }),
    });
    expect(component.automationLastRunFailed(recovered)).toBe(false);
    expect(component.automationFailureMessage(recovered)).toBeNull();
  });

  it("duplicates a rule with its trigger and complete actions, disabled", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    component.lists.set([workspaceList()]);
    component.labels.set([cardLabel()]);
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
    component.automations.set([source]);
    api.post.mockClear();
    api.post.mockResolvedValueOnce(automation({ id: "automation-2", enabled: false, position: "500.0000000000" }));

    await component.duplicateAutomation("automation-1");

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
    expect(component.automations().map((item) => item.id)).toContain("automation-2");
  });

  it("treats organisation owners and admins as fixed workspace admins", async () => {
    const { api } = await render();
    const component = fixture.componentInstance;
    const inheritedAdmin = member({ userId: "org-admin", role: "admin", orgRole: "admin" });
    component.members.set([inheritedAdmin]);
    api.patch.mockClear();
    api.delete.mockClear();

    expect(component.isInheritedWorkspaceAdmin(inheritedAdmin)).toBe(true);
    await component.updateMemberRole(inheritedAdmin.userId, "member");
    await component.removeMember(inheritedAdmin.userId);

    expect(api.patch).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("navigates out when the current user loses workspace admin access", async () => {
    const { api, socket, router } = await render();
    api.get.mockResolvedValueOnce([member({ role: "member", orgRole: "member" })]);

    socket.trigger("workspace:member:updated", {
      workspaceId: "workspace-1",
      member: { workspaceId: "workspace-1", userId: "user-1", role: "member", addedAt: new Date() },
    });

    await vi.waitFor(() => expect(router.navigate).toHaveBeenCalledWith(["/"]));
  });

});
