import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ToastService } from "../../shared/toast.service";
import { Router } from "@angular/router";
import type { WireBoardMemberUser, WireCard, WireCardSummary } from "@kanera/shared/events";
import type { Board, List } from "@kanera/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsService } from "../../core/analytics/analytics.service";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { KeyboardShortcutsService } from "../../core/keyboard/keyboard-shortcuts.service";
import { AuthService } from "../../core/auth/auth.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { MyPrioritiesService } from "../../core/priorities/my-priorities.service";
import { RecentBoardsService } from "../../core/recent-boards/recent-boards.service";
import { SocketStub } from "../../../test/socket-stub";
import { SocketService } from "../../core/realtime/socket.service";
import { AppTitleService } from "../../core/title/app-title.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { BoardPage } from "./board.page";
import type { BoardState } from "./board-state";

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

function list(overrides: Partial<List> = {}): List {
  return {
    id: "list-1",
    workspaceId: "workspace-1",
    name: "Todo",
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

function card(overrides: Partial<WireCardSummary> = {}): WireCardSummary {
  return {
    id: "card-1",
    workspaceId: "workspace-1",
    number: 1,
    key: "WORK-1",
    listId: "list-1",
    boardId: "board-1",
    title: "Ship tests",
    position: "1000.0000000000",
    dueDateLocalDate: "2026-05-20",
    startDateLocalDate: null,
    recurrence: null,
    dueDateSlot: "anyTime",
    dueDateTimezone: "UTC",
    completedAt: null,
    archivedAt: null,
    inProgressSince: null,
    inProgressSeconds: 0,
    coverAttachmentId: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    hasDescription: false,
    commentCount: 0,
    attachmentCount: 0,
    checklistDoneCount: 0,
    checklistTotalCount: 0,
    blockedByCount: 0,
    coverUrl: null,
    coverImageWidth: null,
    coverImageHeight: null,
    coverImageColor: null,
    labelIds: [],
    assigneeIds: [],
    customFieldValues: [],
    ...overrides,
    organisationKey: overrides.organisationKey ?? "0123456789ABCDEF",
  };
}

function member(overrides: Partial<WireBoardMemberUser> = {}): WireBoardMemberUser {
  return {
    userId: "user-1",
    displayName: "Me User",
    avatarUrl: null,
    role: "editor",
    source: "workspace",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("BoardPage", () => {
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  let offlineCache: { saveBoard: ReturnType<typeof vi.fn>; loadBoard: ReturnType<typeof vi.fn>; revokeBoardAccess: ReturnType<typeof vi.fn> };
  let recentBoards: { record: ReturnType<typeof vi.fn> };
  let analytics: { pageCurrentRoute: ReturnType<typeof vi.fn> };
  let priorityRanks: ReturnType<typeof signal<Map<string, number>>>;
  let cardUnreadCounts: ReturnType<typeof signal<Record<string, number>>>;
  let router: { navigate: ReturnType<typeof vi.fn>; navigateByUrl: ReturnType<typeof vi.fn> };
  let socket: SocketStub;

  function boardState(component: BoardPage): BoardState {
    return (component as unknown as { state: BoardState }).state;
  }

  function flushEffects() {
    TestBed.tick();
  }

  function createInitializedBoardPage() {
    const fixture = TestBed.createComponent(BoardPage);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.detectChanges();
    flushEffects();
    return fixture;
  }

  function boardPayload() {
    return {
      board: board(),
      lists: [list()],
      cards: [
        card({ id: "card-1", completedAt: new Date("2026-05-21T10:00:00.000Z") }),
        card({ id: "card-2", title: "Open overdue task", position: "2000.0000000000" }),
      ],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor" as const,
      workspaceClientId: "client-1",
    };
  }

  beforeEach(async () => {
    localStorage.clear();
    api = {
      get: vi.fn(() => Promise.resolve([])),
      post: vi.fn(() => Promise.resolve(boardPayload())),
      patch: vi.fn(() => Promise.resolve(card({ dueDateLocalDate: "2026-05-22", dueDateSlot: "morning" }))),
      put: vi.fn(() => Promise.resolve({})),
      delete: vi.fn(() => Promise.resolve(undefined)),
    };
    offlineCache = {
      saveBoard: vi.fn(() => Promise.resolve()),
      loadBoard: vi.fn(() => Promise.resolve(null)),
      revokeBoardAccess: vi.fn(() => Promise.resolve()),
    };
    recentBoards = { record: vi.fn() };
    analytics = { pageCurrentRoute: vi.fn() };
    cardUnreadCounts = signal<Record<string, number>>({});
    priorityRanks = signal(new Map<string, number>());
    router = { navigate: vi.fn(() => Promise.resolve(true)), navigateByUrl: vi.fn(() => Promise.resolve(true)) };
    socket = new SocketStub({ autoAckEvents: ["board:join"] });

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: AnalyticsService, useValue: analytics },
        { provide: ApiClient, useValue: api },
        { provide: MyPrioritiesService, useValue: { ranksByCardId: priorityRanks.asReadonly() } },
        { provide: AuthService, useValue: { user: signal({ id: "user-1" }), isOrgAdmin: signal(false) } },
        { provide: Router, useValue: router },
        { provide: SocketService, useValue: { connect: vi.fn(() => socket.asSocket()), joinWorkspace: vi.fn(() => vi.fn()), joinBoard: vi.fn(() => vi.fn()), online: signal(true), displayedOnline: signal(true), reconnecting: signal(false), accessRefreshing: signal(false) } },
        { provide: OfflineCacheService, useValue: offlineCache },
        { provide: WorkspaceService, useValue: { registerBoards: vi.fn(), removeBoard: vi.fn(), cacheLists: vi.fn(), accentColorForBoard: vi.fn(() => null), setActiveAccentColor: vi.fn(), listsForBoard: vi.fn(() => [list()]) } },
        { provide: AppTitleService, useValue: { set: vi.fn() } },
        { provide: NotificationsService, useValue: { isWatchingBoard: () => false, cardUnreadCount: (cardId: string) => cardUnreadCounts()[cardId] ?? 0 } },
        { provide: RecentBoardsService, useValue: recentBoards },
      ],
    })
      .overrideComponent(BoardPage, { set: { template: "" } })
      .compileComponents();
  });

  it("keeps target-first creation read-only for a non-admin editor", async () => {
    api.post.mockResolvedValue({ ...boardPayload(), hasMirrors: true });
    api.get.mockImplementation((path: string) => Promise.resolve(
      path === "/boards/board-1/mirror-status" ? { count: 1, inboundCount: 1, outboundCount: 0, canManage: false } : [],
    ));
    const fixture = createInitializedBoardPage();

    await vi.waitFor(() => expect(fixture.componentInstance.mirrorCreateBlocked()).toBe(true));
    expect(fixture.componentInstance.mirrorCreateLabel()).toContain("Only target administrators");
    fixture.componentInstance.openMirrorCreate();
    expect(fixture.componentInstance.mirrorCreateOpen()).toBe(false);
  });

  it("blocks board-sync creation when the board-owning organisation is Free", async () => {
    api.post.mockResolvedValue({ ...boardPayload(), boardSyncAllowed: false });
    const fixture = createInitializedBoardPage();

    await vi.waitFor(() => expect(fixture.componentInstance.mirrorCreateBlocked()).toBe(true));
    expect(fixture.componentInstance.mirrorCreateLabel()).toBe("Board syncing requires Pro");
    fixture.componentInstance.openMirrorCreate();
    expect(fixture.componentInstance.mirrorCreateOpen()).toBe(false);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector(".mirror-menu-trigger")).toBeNull();
  });

  it("does not retain mirror participation when navigating from a linked board to an unlinked board", async () => {
    api.post.mockImplementation((path: string) => {
      const boardId = path.includes("/boards/board-2/") ? "board-2" : "board-1";
      return Promise.resolve({
        ...boardPayload(),
        board: board({ id: boardId }),
        hasMirrors: boardId === "board-1",
      });
    });
    api.get.mockImplementation((path: string) => Promise.resolve(
      path === "/boards/board-1/mirror-status" ? { count: 1, inboundCount: 0, outboundCount: 1 } : [],
    ));
    const fixture = createInitializedBoardPage();
    await vi.waitFor(() => expect(fixture.componentInstance.mirrorCount()).toBe(1));
    api.get.mockClear();

    fixture.componentRef.setInput("boardId", "board-2");
    fixture.detectChanges();
    flushEffects();

    await vi.waitFor(() => expect(boardState(fixture.componentInstance).board()?.id).toBe("board-2"));
    expect(fixture.componentInstance.mirrorCount()).toBe(0);
    expect(api.get).not.toHaveBeenCalledWith("/boards/board-2/mirror-status");
  });

  it("refreshes mirror menus when either participating board emits a lifecycle event", async () => {
    let count = 0;
    api.get.mockImplementation((path: string) => Promise.resolve(
      path === "/boards/board-1/mirror-status" ? { count, inboundCount: 0, outboundCount: count } : [],
    ));
    const fixture = createInitializedBoardPage();
    await vi.waitFor(() => expect(boardState(fixture.componentInstance).board()).not.toBeNull());
    expect(api.get).not.toHaveBeenCalledWith("/boards/board-1/mirror-status");
    count = 2;

    socket.trigger("boardMirror:created", { mirror: { id: "mirror-1", sourceBoardId: "board-1", targetBoardId: "board-2" } });

    await vi.waitFor(() => expect(fixture.componentInstance.mirrorCount()).toBe(2));
    expect(fixture.componentInstance.mirrorRefreshVersion()).toBe(1);
    expect(api.get).toHaveBeenCalledWith("/boards/board-1/mirror-status");
  });

  // E2E cannot hold a filter reload's response open while a teammate's event lands. Without the
  // re-check, the reload's older snapshot reverts the live edit and nothing corrects it.
  it("re-converges when a live card event lands while a filter reload is in flight", async () => {
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    await vi.waitFor(() => expect(boardState(component).board()).not.toBeNull());
    const title = () => boardState(component).cards().find((entry) => entry.id === "card-2")?.title;
    const openCalls = () => api.post.mock.calls.filter(([path]) => String(path).startsWith("/boards/board-1/open")).length;
    const initialOpens = openCalls();

    let releaseStale: (() => void) | null = null;
    const stale = boardPayload();
    api.post.mockImplementationOnce(() => new Promise((resolve) => (releaseStale = () => resolve(stale))));
    const reload = component.applyCompletedRange({ from: "2026-05-01", to: "2026-05-31" });

    const renamed = card({ id: "card-2", title: "Renamed live", position: "2000.0000000000" });
    api.post.mockImplementation(() => Promise.resolve({ ...boardPayload(), cards: [boardPayload().cards[0]!, renamed] }));
    socket.trigger("card:updated", { boardId: "board-1", card: renamed, blockedByCount: 0 });
    expect(title()).toBe("Renamed live");

    releaseStale!();
    await reload;
    await vi.waitFor(() => expect(title()).toBe("Renamed live"));
    expect(openCalls()).toBe(initialOpens + 2);
  });

  it("matches board cards by their human-readable key", () => {
    const fixture = TestBed.createComponent(BoardPage);
    const component = fixture.componentInstance;
    boardState(component).hydrate({
      ...boardPayload(),
      workspaceCardKeyPrefixes: ["OPS", "WORK"],
      cards: [
        card({ id: "card-1", number: 1, key: "OPS-1", title: "Prepare release" }),
        card({ id: "card-2", number: 2, key: "OPS-2", title: "Deploy release" }),
      ],
    });

    component.searchQuery.set("work-2");

    expect(component.filteredCardIds()).toEqual(new Set(["card-2"]));
  });

  it("groups active board cards by list in one sorted result", () => {
    const fixture = TestBed.createComponent(BoardPage);
    const component = fixture.componentInstance;
    boardState(component).hydrate({
      board: board(),
      lists: [list({ id: "list-1" }), list({ id: "list-2", name: "Done", position: "2000.0000000000" })],
      cards: [
        card({ id: "card-1", listId: "list-1", position: "3000.0000000000" }),
        card({ id: "card-2", listId: "list-1", position: "1000.0000000000", completedAt: new Date("2026-05-21T10:00:00.000Z") }),
        card({ id: "card-3", listId: "list-2", position: "2000.0000000000" }),
        card({ id: "card-4", listId: "list-2", position: "1000.0000000000", archivedAt: new Date("2026-05-21T10:00:00.000Z") }),
      ],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });

    expect(component.cardsByList().get("list-1")?.map((c) => c.id)).toEqual(["card-2", "card-1"]);
    expect(component.cardsByList().get("list-2")?.map((c) => c.id)).toEqual(["card-3"]);

    component.showArchived.set(true);
    expect(component.cardsByList().get("list-1")).toEqual([]);
    expect(component.cardsByList().get("list-2")?.map((c) => c.id)).toEqual(["card-4"]);
  });

  it("moves a selection from different lists in order and preserves successful writes on failure", async () => {
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    const state = boardState(component);
    await vi.waitFor(() => expect(state.canEdit()).toBe(true));
    api.post.mockClear();
    state.cards.set([
      card({ id: "card-1", listId: "list-1" }),
      card({ id: "card-2", listId: "list-2" }),
      card({ id: "card-3", listId: "list-4" }),
    ]);
    component.bulkSelectedCardIds.set(new Set(["card-1", "card-2", "card-3"]));
    const first = deferred<{ id: string; listId: string; position: string }>();
    api.post.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("offline"));
    const save = component.onCardDrop({ cardId: "card-2", toListId: "list-3", beforeItem: null });
    // The remaining cards stay in their source lists until the preceding move settles.
    expect(state.cards().map((card) => card.listId)).toEqual(["list-3", "list-2", "list-4"]);
    expect(api.post).toHaveBeenCalledTimes(1);
    const toastError = vi.spyOn(TestBed.inject(ToastService), "error");
    first.resolve({ id: "card-1", listId: "list-3", position: "2000" });
    // The drop reports the failure instead of leaving an unhandled rejection.
    await save;
    expect(toastError).toHaveBeenCalledWith("Couldn't move the card. Try again.");
    expect(api.post).toHaveBeenNthCalledWith(1, "/cards/card-1/move", { listId: "list-3", beforeItem: null });
    expect(api.post).toHaveBeenNthCalledWith(2, "/cards/card-2/move", {
      listId: "list-3", afterItem: { type: "card", id: "card-1" },
    });
    expect(state.cardById("card-1")?.listId).toBe("list-3");
    expect(state.cardById("card-2")?.listId).toBe("list-2");
    expect(state.cardById("card-3")?.listId).toBe("list-4");
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it("steps each selected card one list along from its own list with the list keys", async () => {
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    const state = boardState(component);
    await vi.waitFor(() => expect(state.canEdit()).toBe(true));
    api.post.mockClear();
    state.lists.set([
      list({ id: "list-1", position: "1000" }),
      list({ id: "list-2", position: "2000" }),
      list({ id: "list-3", position: "3000" }),
    ]);
    state.cards.set([
      card({ id: "card-1", listId: "list-1", position: "2000" }),
      card({ id: "card-2", listId: "list-1", position: "1000" }),
      card({ id: "card-3", listId: "list-2", position: "1000" }),
      card({ id: "card-4", listId: "list-3", position: "1000" }),
      card({ id: "card-5", listId: "list-2", position: "5000" }),
    ]);
    component.bulkSelectedCardIds.set(new Set(["card-1", "card-2", "card-3", "card-4"]));
    api.post.mockImplementation((_path: string, body: { cardIds: string[]; listId: string }) =>
      Promise.resolve({ cards: body.cardIds.map((id, index) => ({ ...card({ id, listId: body.listId }), position: String(9000 + index) })) }));

    await component.moveSelectionToAdjacentList(1);

    // One move per target list, each in board order; card-4 is already in the last list.
    expect(api.post.mock.calls).toEqual([
      ["/boards/board-1/cards/bulk/move", { cardIds: ["card-2", "card-1"], listId: "list-2" }],
      ["/boards/board-1/cards/bulk/move", { cardIds: ["card-3"], listId: "list-3" }],
    ]);
    expect(["card-1", "card-2", "card-3", "card-4", "card-5"].map((id) => state.cardById(id)?.listId))
      .toEqual(["list-2", "list-2", "list-3", "list-3", "list-2"]);
    // The selection stays for the next press.
    expect(component.bulkSelectedCount()).toBe(4);

    api.post.mockClear();
    component.bulkSelectedCardIds.set(new Set(["card-4"]));
    state.cards.update((cards) => cards.map((c) => c.id === "card-4" ? { ...c, listId: "list-1" } : c));
    await component.moveSelectionToAdjacentList(-1);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("binds > and < to the selection step on the Board view with edit access", async () => {
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    const state = boardState(component);
    await vi.waitFor(() => expect(state.canEdit()).toBe(true));
    const step = vi.spyOn(component, "moveSelectionToAdjacentList").mockResolvedValue(undefined);
    const binding = (keys: string) => TestBed.inject(KeyboardShortcutsService).bindings().find((entry) => entry.keys === keys)!;

    expect(binding(">").label).toBe("Move selected cards to the next list");
    expect(binding("<").label).toBe("Move selected cards to the previous list");
    // Listed on an editable Board view even before anything is selected.
    expect(binding(">").when?.()).toBe(true);
    expect(binding("<").when?.()).toBe(true);
    component.bulkSelectedCardIds.set(new Set(["card-1"]));
    binding(">").run();
    binding("<").run();
    expect(step.mock.calls).toEqual([[1], [-1]]);
    component.setView("table");
    component.bulkSelectedCardIds.set(new Set(["card-1"]));
    expect(binding(">").when?.()).toBe(false);
    component.setView("board");
    component.bulkSelectedCardIds.set(new Set(["card-1"]));
    expect(binding(">").when?.()).toBe(true);
    state.viewerRole.set("observer");
    expect(binding(">").when?.()).toBe(false);
  });

  it("ignores list-key presses while a step is still saving, then accepts the next one", async () => {
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    const state = boardState(component);
    await vi.waitFor(() => expect(state.canEdit()).toBe(true));
    api.post.mockClear();
    state.lists.set([list({ id: "list-1", position: "1000" }), list({ id: "list-2", position: "2000" }), list({ id: "list-3", position: "3000" })]);
    state.cards.set([card({ id: "card-1", listId: "list-1" })]);
    component.bulkSelectedCardIds.set(new Set(["card-1"]));
    const pending = deferred<{ cards: WireCard[] }>();
    api.post.mockReturnValueOnce(pending.promise);

    const first = component.moveSelectionToAdjacentList(1);
    await component.moveSelectionToAdjacentList(1);
    expect(api.post).toHaveBeenCalledTimes(1);
    pending.resolve({ cards: [{ ...card({ id: "card-1", listId: "list-2" }), position: "1000" } as unknown as WireCard] });
    await first;
    expect(state.cardById("card-1")?.listId).toBe("list-2");

    api.post.mockResolvedValueOnce({ cards: [] });
    await component.moveSelectionToAdjacentList(1);
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post).toHaveBeenLastCalledWith("/boards/board-1/cards/bulk/move", { cardIds: ["card-1"], listId: "list-3" });
  });

  it("allows another list-key step after a failed one", async () => {
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    const state = boardState(component);
    await vi.waitFor(() => expect(state.canEdit()).toBe(true));
    api.post.mockClear();
    state.lists.set([list({ id: "list-1", position: "1000" }), list({ id: "list-2", position: "2000" })]);
    state.cards.set([card({ id: "card-1", listId: "list-1" })]);
    component.bulkSelectedCardIds.set(new Set(["card-1"]));
    api.post.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ cards: [] });

    await component.moveSelectionToAdjacentList(1);
    await component.moveSelectionToAdjacentList(1);
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it("reports a failed list-key step and keeps the selection", async () => {
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    const state = boardState(component);
    await vi.waitFor(() => expect(state.canEdit()).toBe(true));
    api.post.mockClear();
    state.lists.set([list({ id: "list-1", position: "1000" }), list({ id: "list-2", position: "2000" })]);
    state.cards.set([card({ id: "card-1", listId: "list-2" })]);
    component.bulkSelectedCardIds.set(new Set(["card-1"]));
    const toastError = vi.spyOn(TestBed.inject(ToastService), "error");
    api.post.mockRejectedValueOnce(new Error("offline"));

    await component.moveSelectionToAdjacentList(-1);

    expect(toastError).toHaveBeenCalledWith("Couldn't update all selected cards. Refresh to see the current state.");
    expect(state.cardById("card-1")?.listId).toBe("list-2");
    expect(component.bulkSelectedCount()).toBe(1);
  });

  // Mobile drop-target settling moved with the rest of the card-drag plumbing into k-board; it is
  // covered by board-canvas.component.spec.ts, which also exercises the multi-canvas ownership guard
  // that this page-level version could not.

  it("does not request a board export for an observer", async () => {
    const fixture = createInitializedBoardPage();
    boardState(fixture.componentInstance).viewerRole.set("observer");
    api.get.mockClear();

    await fixture.componentInstance.exportBoardJson();

    expect(api.get).not.toHaveBeenCalledWith("/boards/board-1/export");
  });

  it("clears local board state and offline access and navigates home after self-leave", async () => {
    api.post.mockResolvedValueOnce(boardPayload());
    const fixture = createInitializedBoardPage();
    const component = fixture.componentInstance;
    await vi.waitFor(() => expect(boardState(component).board()?.id).toBe("board-1"));
    component.removeBoardMemberFromView("user-1");
    expect(boardState(component).board()).toBeNull();
    expect(offlineCache.revokeBoardAccess).toHaveBeenCalledWith("board-1");
    expect(router.navigateByUrl).toHaveBeenCalledWith("/");
  });

  it("removes a member and their card assignments immediately after the members menu mutation", () => {
    const fixture = TestBed.createComponent(BoardPage);
    const component = fixture.componentInstance;
    const state = boardState(component);
    state.members.set([
      member({ userId: "user-1" }),
      member({ userId: "user-2" }),
    ]);
    state.assignableMembers.set(state.members());
    state.setCardAssignees("card-1", ["user-1", "user-2"]);

    component.removeBoardMemberFromView("user-2");

    // An open-board request that started before the removal may resolve afterward with stale data.
    state.hydrate({
      ...boardPayload(),
      members: [member({ userId: "user-1" }), member({ userId: "user-2" })],
      cards: [card({ assigneeIds: ["user-1", "user-2"] })],
    });

    expect(component.sortedBoardMembers().map((row) => row.userId)).toEqual(["user-1"]);
    expect(component.membersButtonLabel()).toBe("1 board member");
    expect(state.assignableMembers().map((row) => row.userId)).toEqual(["user-1"]);
    expect(state.assigneesForCard("card-1").map((row) => row.userId)).toEqual(["user-1"]);
  });

  it("does not include workspace-only users as assignment candidates", async () => {
    api.post.mockResolvedValueOnce({
      ...boardPayload(),
      members: [
        member({ userId: "user-1", displayName: "Me User", source: "workspace" }),
      ],
    });
    const fixture = TestBed.createComponent(BoardPage);
    fixture.componentRef.setInput("boardId", "board-1");
    const component = fixture.componentInstance;
    fixture.detectChanges();

    await vi.waitFor(() => expect(component.assignableMembers().map((row) => row.userId)).toEqual(["user-1"]));
    expect(boardState(component).assignableMembers().map((row) => row.userId)).toEqual(["user-1"]);
    expect(api.get).not.toHaveBeenCalledWith("/workspaces/workspace-1/members");
  });

  it("ignores stale archived-card loads after toggling archived cards back off", async () => {
    const archivedLoad = deferred<ReturnType<typeof boardPayload>>();
    const activeLoad = deferred<ReturnType<typeof boardPayload>>();
    api.post.mockImplementation((url: string) => {
      if (url.includes("archived=true")) return archivedLoad.promise;
      return activeLoad.promise;
    });
    const fixture = TestBed.createComponent(BoardPage);
    fixture.componentRef.setInput("boardId", "board-1");
    const component = fixture.componentInstance;
    boardState(component).hydrate({
      ...boardPayload(),
      cards: [card({ id: "active-card" })],
    });

    const showArchived = component.toggleArchivedCards();
    const showActive = component.toggleArchivedCards();
    activeLoad.resolve({ ...boardPayload(), cards: [card({ id: "active-card" })] });
    await showActive;
    archivedLoad.resolve({ ...boardPayload(), cards: [card({ id: "archived-card", archivedAt: new Date("2026-05-21T10:00:00.000Z") })] });
    await showArchived;

    expect(component.showArchived()).toBe(false);
    expect(boardState(component).cards().map((c) => c.id)).toEqual(["active-card"]);
    expect(component.cardsByList().get("list-1")?.map((c) => c.id)).toEqual(["active-card"]);
  });

  it("restores cached board data when opening the board fails", async () => {
    const cachedAt = "2026-05-21T12:00:00.000Z";
    api.post.mockRejectedValueOnce(new Error("offline"));
    offlineCache.loadBoard.mockResolvedValueOnce({
      ...boardPayload(),
      boardId: "board-1",
      cachedAt,
      workspaceLists: [list()],
      customFieldValues: [],
      cardLabelAssignments: [],
      cardAssignees: [],
      cardAttachments: [],
      detailedCards: [],
      commentCounts: [],
    });

    const fixture = TestBed.createComponent(BoardPage);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.offlineBoardCachedAt()).toBe(cachedAt));
    expect(boardState(fixture.componentInstance).board()?.id).toBe("board-1");
  });

  // A resume from sleep (or just backgrounding the tab) can leave the socket's own
  // reconnect/rejoin cycle stalled or racing the network coming back up, which would
  // otherwise strand the offline-cache banner on screen indefinitely with no further retry.
  // These tests capture the page's own `document.addEventListener("visibilitychange", ...)`
  // handler and invoke it directly rather than dispatching a real document event, since the
  // handler is registered by an effect with no reset between tests and a global dispatch
  // would also fire every other test's leftover listener.
  it("keeps the loaded board and search when session renewal replaces the same user", async () => {
    const fixture = createInitializedBoardPage();
    const page = fixture.componentInstance;
    const state = boardState(page);
    await vi.waitFor(() => expect(state.board()).not.toBeNull());
    page.setSearchQuery("overdue");
    flushEffects();
    const loadedBoard = state.board();
    const loadedCards = state.cards();
    const clear = vi.spyOn(state, "clear");
    api.post.mockClear();
    recentBoards.record.mockClear();

    // /auth/refresh publishes a new user object even when the identity is unchanged.
    const auth = TestBed.inject(AuthService) as unknown as { user: ReturnType<typeof signal<{ id: string }>> };
    auth.user.set({ ...auth.user() });
    flushEffects();

    expect(clear).not.toHaveBeenCalled();
    expect(state.board()).toBe(loadedBoard);
    expect(state.cards()).toBe(loadedCards);
    expect(page.searchInputValue()).toBe("overdue");
    expect(api.post).not.toHaveBeenCalled();
    expect(recentBoards.record).not.toHaveBeenCalled();
  });

  it("refetches and clears the cached-offline banner when the tab becomes visible again", async () => {
    const cachedAt = "2026-05-21T12:00:00.000Z";
    api.post.mockRejectedValueOnce(new Error("offline"));
    offlineCache.loadBoard.mockResolvedValueOnce({
      ...boardPayload(),
      boardId: "board-1",
      cachedAt,
      workspaceLists: [list()],
      customFieldValues: [],
      cardLabelAssignments: [],
      cardAssignees: [],
      cardAttachments: [],
      detailedCards: [],
      commentCounts: [],
    });
    const addEventListenerSpy = vi.spyOn(document, "addEventListener");

    const fixture = TestBed.createComponent(BoardPage);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.offlineBoardCachedAt()).toBe(cachedAt));

    const onVisibilityChange = addEventListenerSpy.mock.calls.find((call: unknown[]) => call[0] === "visibilitychange")?.[1] as (() => void) | undefined;
    expect(onVisibilityChange).toBeDefined();
    api.post.mockResolvedValue(boardPayload());
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });

    onVisibilityChange!();

    await vi.waitFor(() => expect(fixture.componentInstance.offlineBoardCachedAt()).toBeNull());
    addEventListenerSpy.mockRestore();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });

  it("purges cached board data and navigates away when access is denied", async () => {
    api.post.mockRejectedValueOnce(new ApiError(404, { message: "board not found" }));
    offlineCache.loadBoard.mockResolvedValue({
      ...boardPayload(),
      boardId: "board-1",
      cachedAt: "2026-05-21T12:00:00.000Z",
      workspaceLists: [list()],
      customFieldValues: [],
      cardLabelAssignments: [],
      cardAssignees: [],
      cardAttachments: [],
      detailedCards: [],
      commentCounts: [],
    });

    const fixture = TestBed.createComponent(BoardPage);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.detectChanges();

    await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalledWith("/"));
    expect(offlineCache.revokeBoardAccess).toHaveBeenCalledWith("board-1");
    expect(boardState(fixture.componentInstance).board()).toBeNull();
  });

  it("refreshes the active board when the current user's workspace role changes", async () => {
    const fixture = createInitializedBoardPage();
    await vi.waitFor(() => expect(boardState(fixture.componentInstance).board()?.id).toBe("board-1"));
    api.post.mockResolvedValueOnce({
      ...boardPayload(),
      viewerRole: "editor",
      viewerSource: "workspace",
      viewerIsWorkspaceAdmin: true,
    });

    socket.trigger("workspace:member:updated", {
      workspaceId: "workspace-1",
      member: { workspaceId: "workspace-1", userId: "user-1", role: "admin", addedAt: new Date() },
    });

    await vi.waitFor(() => expect(boardState(fixture.componentInstance).viewerIsWorkspaceAdmin()).toBe(true));
    expect(boardState(fixture.componentInstance).viewerRole()).toBe("editor");
  });

  it("shows a cached board snapshot while the fresh board request is still loading", async () => {
    const cachedAt = "2026-05-21T12:00:00.000Z";
    let resolveOpen!: (payload: ReturnType<typeof boardPayload>) => void;
    api.post.mockReturnValueOnce(new Promise((resolve) => {
      resolveOpen = resolve;
    }));
    offlineCache.loadBoard.mockResolvedValueOnce({
      ...boardPayload(),
      board: board({ name: "Cached roadmap" }),
      boardId: "board-1",
      cachedAt,
      workspaceLists: [list()],
      customFieldValues: [],
      cardLabelAssignments: [],
      cardAssignees: [],
      cardAttachments: [],
      detailedCards: [],
      commentCounts: [],
    });

    const fixture = TestBed.createComponent(BoardPage);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.detectChanges();

    await vi.waitFor(() => expect(boardState(fixture.componentInstance).board()?.name).toBe("Cached roadmap"));
    expect(fixture.componentInstance.offlineBoardCachedAt()).toBe(cachedAt);

    resolveOpen(boardPayload());

    await vi.waitFor(() => expect(boardState(fixture.componentInstance).board()?.name).toBe("Roadmap"));
    expect(fixture.componentInstance.offlineBoardCachedAt()).toBeNull();
  });

  describe("grouped kanban", () => {
    function member(userId: string, displayName: string): WireBoardMemberUser {
      return { userId, displayName, avatarUrl: null, role: "editor", source: "workspace" } as unknown as WireBoardMemberUser;
    }

    async function groupedByAssignee() {
      const fixture = createInitializedBoardPage();
      const component = fixture.componentInstance;
      await vi.waitFor(() => expect(boardState(component).canEdit()).toBe(true));
      boardState(component).members.set([member("user-1", "Alex"), member("user-2", "Blair")]);
      boardState(component).setCardAssignees("card-2", ["user-1"]);
      component.setKanbanGroupBy("assignee");
      return { fixture, component };
    }

    // Assignees are multi-valued, so a drag moves the card between columns: the source's value comes
    // off and the target's goes on, leaving any other assignee alone.
    it("swaps the source assignee for the target one on drop", async () => {
      const { component } = await groupedByAssignee();

      await component.onGroupCardDrop({ cardId: "card-2", toGroupKey: "assignee:user-2", fromGroupKey: "assignee:user-1" });

      expect(api.put).toHaveBeenCalledWith("/cards/card-2/assignees", { userIds: ["user-2"] });
      expect(boardState(component).assigneeIdsForCard("card-2")).toEqual(["user-2"]);
    });

    // Anything less than a full clear and the card bounces straight back out of Unassigned, which
    // reads as the drop having failed.
    it("clears every assignee when dropped into the Unassigned column", async () => {
      const { component } = await groupedByAssignee();
      boardState(component).setCardAssignees("card-2", ["user-1", "user-2"]);

      await component.onGroupCardDrop({ cardId: "card-2", toGroupKey: "assignee:__none__", fromGroupKey: "assignee:user-1" });

      expect(api.put).toHaveBeenCalledWith("/cards/card-2/assignees", { userIds: [] });
    });

    it("rolls the optimistic write back when the request fails", async () => {
      const { component } = await groupedByAssignee();
      api.put.mockRejectedValueOnce(new Error("nope"));

      await component.onGroupCardDrop({ cardId: "card-2", toGroupKey: "assignee:user-2", fromGroupKey: "assignee:user-1" });

      expect(boardState(component).assigneeIdsForCard("card-2")).toEqual(["user-1"]);
    });

  });

});
