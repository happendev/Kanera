import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { NotificationRow, NotificationsPage } from "@kanera/shared/dto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/api.client";
import { AuthService } from "../auth/auth.service";
import { organisationStorageKey, STORAGE_KEYS } from "../browser/browser-contracts";
import { SocketStub } from "../../../test/socket-stub";
import { SocketService } from "../realtime/socket.service";
import { MentionSoundService } from "./mention-sound.service";
import { NotificationsService } from "./notifications.service";

function notification(overrides: Partial<NotificationRow> = {}): NotificationRow {
  return {
    id: "notification-1",
    userId: "user-1",
    clientId: "client-1",
    activityId: "activity-1",
    cardId: "card-1",
    checklistItemId: null,
    listId: "list-1",
    boardId: "board-1",
    workspaceId: "workspace-1",
    reason: "watching",
    readAt: null,
    createdAt: new Date(),
    activity: null,
    actorName: "Ada",
    actorAvatarUrl: null,
    cardTitle: "Ship tests",
    cardKey: "WORK-1",
    cardCompletedAt: null,
    cardArchivedAt: null,
    cardDueDateLocalDate: null,
    cardDueDateSlot: null,
    cardDueDateTimezone: null,
    checklistItemText: null,
    checklistItemDueDateLocalDate: null,
    checklistItemDueDateSlot: null,
    checklistItemDueDateTimezone: null,
    viewerRole: "editor",
    listName: "Todo",
    listColor: null,
    listIcon: null,
    boardName: "Board",
    boardIcon: null,
    boardIconColor: null,
    workspaceName: "Workspace",
    workspaceIcon: null,
    workspaceAccentColor: null,
    orgName: "Kanera",
    orgLogoUrl: null,
    attachment: null,
    commentBody: null,
    viewerThumbsUp: false,
    ...overrides,
    organisationKey: overrides.organisationKey ?? "0123456789ABCDEF",
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function page(items: NotificationRow[], nextCursor: string | null = null, unreadCount = items.filter((n) => !n.readAt).length): NotificationsPage {
  return { items, nextCursor, unreadCount };
}

function writeActiveCardView(cardId: string, boardId = "board-1", updatedAt = Date.now(), userId = "user-1"): void {
  localStorage.setItem(STORAGE_KEYS.ACTIVE_CARD_VIEWS, JSON.stringify({
    "other-tab": { cardId, boardId, userId, updatedAt },
  }));
  window.dispatchEvent(new StorageEvent("storage", {
    key: STORAGE_KEYS.ACTIVE_CARD_VIEWS,
    newValue: localStorage.getItem(STORAGE_KEYS.ACTIVE_CARD_VIEWS),
  }));
}

function seedFeed(service: NotificationsService, items: NotificationRow[], nextCursor: string | null = null): void {
  const store = service as unknown as {
    setFeed(mode: ReturnType<NotificationsService["feedMode"]>, items: NotificationRow[], nextCursor: string | null): void;
  };
  store.setFeed(service.feedMode(), items, nextCursor);
}

describe("NotificationsService", () => {
  let api: {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  let socket: SocketStub;
  let online: ReturnType<typeof signal<boolean>>;
  let mentionSound: { playMention: ReturnType<typeof vi.fn> };
  let service: NotificationsService;

  beforeEach(() => {
    localStorage.clear();
    api = {
      get: vi.fn((path: string) => {
        if (path.startsWith("/notifications/group-counts?")) return Promise.resolve({ groups: [{ key: "day:2026-05-21", count: 1 }] });
        if (path === "/notifications/users") return Promise.resolve([{ userId: "guest-1", displayName: "Maya", avatarUrl: null }]);
        if (path === "/notifications/summary") {
          return Promise.resolve({
            unreadCount: 2,
            orgUnreadCounts: [],
            boardUnreadCounts: [{ boardId: "board-1", count: 2 }],
            cardUnreadCounts: [{ cardId: "card-1", count: 2 }],
            mentionCounts: { total: 0, unread: 0 },
            agentCounts: { total: 0, unread: 0 },
          });
        }
        if (path === "/notifications/unread-count") return Promise.resolve({ count: 2 });
        if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
        if (path === "/notifications/board-unread-counts") return Promise.resolve([{ boardId: "board-1", count: 2 }]);
        if (path === "/notifications/card-unread-counts") return Promise.resolve([{ cardId: "card-1", count: 2 }]);
        if (path === "/card-watches") return Promise.resolve([{ cardId: "card-watched" }]);
        if (path === "/board-watches") return Promise.resolve([{ boardId: "board-watched" }]);
        return Promise.resolve(page([notification()]));
      }),
      post: vi.fn(() => Promise.resolve({})),
      put: vi.fn(() => Promise.resolve({})),
      delete: vi.fn(() => Promise.resolve({})),
    };
    socket = new SocketStub();
    online = signal(true);
    mentionSound = { playMention: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        NotificationsService,
        { provide: ApiClient, useValue: api },
        {
          provide: AuthService,
          useValue: {
            user: signal({
              id: "user-1",
              clientId: "client-1",
              displayName: "Me User",
              avatarUrl: "https://example.test/me.png",
            }),
          },
        },
        { provide: MentionSoundService, useValue: mentionSound },
        { provide: SocketService, useValue: { connect: vi.fn(() => socket.asSocket()), displayedOnline: online } },
      ],
    });
    service = TestBed.inject(NotificationsService);
  });

  // The bell and the inbox header count cards. Two updates on one card are one; a notification with no
  // card (someone leaving a board) is its own row, so it still counts.
  it("counts unread cards, with each card-less notification as one", () => {
    service.unreadCount.set(5);
    service.cardUnreadCounts.set({ "card-1": 2, "card-2": 1 });
    expect(service.unreadCardCount()).toBe(4);

    // An optimistic per-card bump can land before the total catches up; never count below the cards.
    service.unreadCount.set(2);
    expect(service.unreadCardCount()).toBe(2);
  });

  it("opens the global bell on the complete unread inbox instead of a remembered filter", async () => {
    service.boardFilter.set("board-hidden");
    service.userFilter.set("user-hidden");
    service.searchQuery.set("old search");
    service.feedMode.set("agent");
    await service.openInbox();
    expect(service.boardFilter()).toBeNull();
    expect(service.userFilter()).toBeNull();
    expect(service.searchQuery()).toBe("");
    expect(service.feedMode()).toBe("unread");
    expect(api.get).toHaveBeenCalledWith("/notifications/unread?limit=25");
  });

  // The drawer paints whatever the cache holds on its first frame, before the reload lands.
  it("reopens on the cached unread feed while revalidating, but never on a filtered one", async () => {
    const pending = deferred<NotificationsPage>();
    api.get.mockImplementation((path: string) => path.startsWith("/notifications/unread?") ? pending.promise : Promise.resolve([]));

    seedFeed(service, [notification({ id: "cached" })]);
    const reopen = service.openInbox();
    expect(service.items().map((n) => n.id)).toEqual(["cached"]);
    pending.resolve(page([notification({ id: "fresh" })]));
    await reopen;
    expect(service.items().map((n) => n.id)).toEqual(["fresh"]);

    service.boardFilter.set("board-2");
    seedFeed(service, [notification({ id: "board-2-only" })]);
    void service.openInbox();
    expect(service.items()).toEqual([]);
  });

  it("falls back to the separate count endpoints when the combined summary fails", async () => {
    const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/summary") return Promise.reject(new Error("one count query failed"));
      if (path === "/notifications/card-unread-counts") return Promise.reject(new Error("still failing"));
      if (path.endsWith("-counts") && path.startsWith("/notifications/m")) return Promise.resolve({ total: 3, unread: 1 });
      if (path === "/notifications/agent-counts") return Promise.resolve({ total: 0, unread: 0 });
      return get(path);
    });
    await service.refreshSummary();
    // Every healthy count still lands; only the failing one's badge stays as it was.
    expect(service.unreadCount()).toBe(2);
    expect(service.boardUnreadCounts()).toEqual({ "board-1": 2 });
    expect(service.mentionCounts()).toEqual({ total: 3, unread: 1 });
    expect(service.cardUnreadCounts()).toEqual({});
  });

  it("ignores count responses overtaken by another refresh or a read-all event", async () => {
    service.initialise();
    await Promise.resolve();
    const older = deferred<{ count: number }>();
    const newer = deferred<{ count: number }>();
    api.get.mockImplementationOnce(() => older.promise).mockImplementationOnce(() => newer.promise);
    const first = service.refreshUnreadCount();
    const second = service.refreshUnreadCount();
    newer.resolve({ count: 1 });
    await second;
    older.resolve({ count: 12 });
    await first;
    expect(service.unreadCount()).toBe(1);

    const pending = deferred<{ count: number }>();
    api.get.mockImplementationOnce(() => pending.promise);
    const refresh = service.refreshUnreadCount();
    socket.trigger("notification:allRead", { readAt: new Date().toISOString() });
    pending.resolve({ count: 12 });
    await refresh;
    expect(service.unreadCount()).toBe(0);
  });

  it("does not resurrect unread rows from a page started before marking all read", async () => {
    const pending = deferred<NotificationsPage>();
    const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
    api.get.mockImplementation((path: string) => path.startsWith("/notifications/unread?") ? pending.promise : get(path));
    const load = service.loadFirstPage();
    await service.markAllRead();
    pending.resolve(page([notification()], null, 12));
    await load;
    expect(service.items()).toEqual([]);
    expect(service.unreadCount()).toBe(0);
    expect(service.loading()).toBe(false);
  });

  it("does not apply a previous session's pending feed or badge requests after teardown", async () => {
    const pending = deferred<NotificationsPage>();
    const count = deferred<{ count: number }>();
    const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
    api.get.mockImplementation((path: string) => path.startsWith("/notifications/unread?") ? pending.promise
      : path === "/notifications/unread-count" ? count.promise : get(path));
    const load = service.loadFirstPage();
    const refresh = service.refreshUnreadCount();
    service.teardown();
    pending.resolve(page([notification()]));
    count.resolve({ count: 12 });
    await Promise.all([load, refresh]);
    expect(service.items()).toEqual([]);
    expect(service.unreadCount()).toBe(0);
  });

  it("does not roll a failed previous-session mutation back into a new session", async () => {
    const pending = deferred<void>();
    api.post.mockImplementationOnce(() => pending.promise.then(() => { throw new Error("connection lost"); }));
    seedFeed(service, [notification()]);
    service.unreadCount.set(1);
    const read = service.markRead("notification-1");
    service.teardown();
    pending.resolve();
    await read;
    expect(service.items()).toEqual([]);
    expect(service.unreadCount()).toBe(0);
  });

  it("clears cached agent rows and agent badges on all-read and deletion events", async () => {
    const row = notification({ activity: { actorKind: "agent" } as NotificationRow["activity"] });
    const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
    api.get.mockImplementation((path: string) => path.startsWith("/notifications?") ? Promise.resolve(page([row])) : get(path));
    service.initialise();
    await service.setFeedMode("agent");
    service.agentCounts.set({ total: 1, unread: 1 });
    socket.trigger("notification:allRead", { readAt: new Date().toISOString() });
    expect(service.items()[0]?.readAt).toBeTruthy();
    expect(service.agentCounts().unread).toBe(0);
    socket.trigger("notification:deleted", { notificationIds: [row.id] });
    expect(service.items()).toEqual([]);
  });

  it("a delayed all-read event preserves notifications created after its database update", async () => {
    service.initialise();
    await service.loadFirstPage();
    service.unreadCount.set(1);
    socket.trigger("notification:created", { notification: notification({ id: "new", cardId: "new-card" }) });
    socket.trigger("notification:allRead", { readAt: new Date().toISOString(), notificationIds: ["notification-1"] });
    expect(service.items().map((row) => row.id)).toEqual(["new"]);
    expect(service.unreadCount()).toBe(1);
  });

  it("reloads an empty previously loaded inbox after a socket reconnect", async () => {
    service.initialise();
    await service.loadFirstPage();
    seedFeed(service, []);
    api.get.mockClear();
    socket.trigger("connect");
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/notifications/unread?limit=25"));
    expect(api.get).toHaveBeenCalledWith("/notifications/summary");
  });

  // These races need deliberately held HTTP responses and explicit signal scheduling. A browser
  // reconnect test cannot reliably position the online effect inside an in-flight recovery batch.
  it("coalesces socket and online recovery while their HTTP requests are pending", async () => {
    vi.useFakeTimers();
    try {
      service.initialise();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(200);
      online.set(false);
      TestBed.tick();
      socket.trigger("disconnect");
      const pending = deferred<{
        unreadCount: number;
        orgUnreadCounts: [];
        boardUnreadCounts: [];
        cardUnreadCounts: [];
        mentionCounts: { total: number; unread: number };
        agentCounts: { total: number; unread: number };
      }>();
      const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
      api.get.mockImplementation((path: string) => path === "/notifications/summary" ? pending.promise : get(path));
      api.get.mockClear();
      socket.trigger("connect");
      online.set(true);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(200);
      pending.resolve({
        unreadCount: 0,
        orgUnreadCounts: [],
        boardUnreadCounts: [],
        cardUnreadCounts: [],
        mentionCounts: { total: 0, unread: 0 },
        agentCounts: { total: 0, unread: 0 },
      });
      await vi.advanceTimersByTimeAsync(200);
      expect(api.get.mock.calls.filter(([path]) => path === "/notifications/summary")).toHaveLength(1);
      expect(api.get.mock.calls.filter(([path]) => path === "/card-watches")).toHaveLength(1);
      expect(service.unreadCount()).toBe(0);
    } finally {
      service.teardown();
      vi.useRealTimers();
    }
  });

  it("refreshes after the first connection if the initial snapshot predates its user-room subscription", async () => {
    vi.useFakeTimers();
    try {
      const summary = (unreadCount: number) => ({
        unreadCount,
        orgUnreadCounts: [],
        boardUnreadCounts: [],
        cardUnreadCounts: [],
        mentionCounts: { total: 0, unread: 0 },
        agentCounts: { total: 0, unread: 0 },
      });
      const pending = deferred<ReturnType<typeof summary>>();
      const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
      let countReads = 0;
      api.get.mockImplementation((path: string) => path === "/notifications/summary"
        ? ++countReads === 1 ? pending.promise : Promise.resolve(summary(1))
        : get(path));
      service.initialise();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(200);
      socket.trigger("connect");
      await vi.advanceTimersByTimeAsync(200);
      expect(countReads).toBe(1);
      pending.resolve(summary(0));
      await vi.advanceTimersByTimeAsync(200);
      expect(countReads).toBe(2);
      expect(service.unreadCount()).toBe(1);
    } finally {
      service.teardown();
      vi.useRealTimers();
    }
  });

  it("queues fresh recovery when another short outage interrupts an in-flight snapshot", async () => {
    vi.useFakeTimers();
    try {
      service.initialise();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(200);
      const summary = (unreadCount: number) => ({
        unreadCount,
        orgUnreadCounts: [],
        boardUnreadCounts: [],
        cardUnreadCounts: [],
        mentionCounts: { total: 0, unread: 0 },
        agentCounts: { total: 0, unread: 0 },
      });
      const pending = deferred<ReturnType<typeof summary>>();
      const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
      let countReads = 0;
      api.get.mockImplementation((path: string) => path === "/notifications/summary"
        ? ++countReads === 1 ? pending.promise : Promise.resolve(summary(1))
        : get(path));
      socket.trigger("disconnect");
      socket.trigger("connect");
      await vi.advanceTimersByTimeAsync(200);
      // displayedOnline stays true throughout both short outages.
      socket.trigger("disconnect");
      socket.trigger("connect");
      await vi.advanceTimersByTimeAsync(200);
      expect(countReads).toBe(1);
      pending.resolve(summary(99));
      await vi.advanceTimersByTimeAsync(200);
      expect(countReads).toBe(2);
      expect(service.unreadCount()).toBe(1);
    } finally {
      service.teardown();
      vi.useRealTimers();
    }
  });

  it("deduplicates realtime notifications even when filters exclude them from cached pages", async () => {
    service.initialise();
    await Promise.resolve();
    service.boardFilter.set("another-board");
    service.unreadCount.set(0);
    const row = notification();
    socket.trigger("notification:created", { notification: row });
    socket.trigger("notification:created", { notification: row });
    expect(service.unreadCount()).toBe(1);
  });

  it("reconciles all badge families after an HTTP read succeeds without a socket echo", async () => {
    vi.useFakeTimers();
    try {
      seedFeed(service, [notification()]);
      await service.markRead("notification-1");
      const get = api.get.getMockImplementation() as (path: string) => Promise<unknown>;
      api.get.mockImplementation((path: string) => path === "/notifications/summary"
        ? Promise.resolve({
            unreadCount: 0,
            orgUnreadCounts: [],
            boardUnreadCounts: [],
            cardUnreadCounts: [],
            mentionCounts: { total: 0, unread: 0 },
            agentCounts: { total: 1, unread: 0 },
          })
        : get(path));
      await vi.advanceTimersByTimeAsync(200);
      expect(service.unreadCount()).toBe(0);
      expect(service.boardUnreadCounts()).toEqual({});
      expect(service.cardUnreadCounts()).toEqual({});
      expect(service.organisationUnreadCounts()).toEqual({});
      expect(service.agentCounts().unread).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps unread and all notification pages separate when switching tabs", async () => {
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
      if (path === "/notifications/unread?limit=25") return Promise.resolve(page([notification({ id: "unread" })], "unread-next", 1));
      if (path === "/notifications?limit=25&includeRead=true") return Promise.resolve(page([notification({ id: "read-only", readAt: new Date() })], "all-next", 1));
      return Promise.resolve([]);
    });

    await service.loadFirstPage();
    expect(service.items().map((n) => n.id)).toEqual(["unread"]);
    expect(service.nextCursor()).toBe("unread-next");

    await service.setIncludeRead(true);
    expect(service.items().map((n) => n.id)).toEqual(["read-only"]);
    expect(service.nextCursor()).toBe("all-next");

    await service.setIncludeRead(false);

    expect(service.items().map((n) => n.id)).toEqual(["unread"]);
    expect(service.nextCursor()).toBe("unread-next");
    expect(service.unreadCount()).toBe(1);
    expect(service.loadError()).toBeNull();
  });

  it("loads the Agent tab as a read-inclusive, agent-only feed and keeps its page separate", async () => {
    const agentActivity = { actorKind: "agent" as const, agentName: "Claude", agentGrantId: "grant-1", actorId: "user-2" };
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
      if (path === "/notifications/agent-counts") return Promise.resolve({ total: 2, unread: 1 });
      if (path === "/notifications/unread?limit=25") return Promise.resolve(page([notification({ id: "unread" })], null, 1));
      if (path === "/notifications?limit=25&includeRead=true&agentOnly=true") {
        return Promise.resolve(page([
          notification({ id: "agent-unread", activity: { ...notification().activity!, ...agentActivity } }),
          notification({ id: "agent-read", readAt: new Date(), activity: { ...notification().activity!, ...agentActivity } }),
        ], null, 1));
      }
      return Promise.resolve([]);
    });

    await service.loadFirstPage();
    expect(service.items().map((n) => n.id)).toEqual(["unread"]);
    expect(service.agentCounts()).toEqual({ total: 2, unread: 1 });
    expect(service.hasAgentNotifications()).toBe(true);

    await service.setFeedMode("agent");
    expect(service.includeRead()).toBe(true);
    expect(service.items().map((n) => n.id)).toEqual(["agent-unread", "agent-read"]);

    await service.setFeedMode("unread");
    expect(service.items().map((n) => n.id)).toEqual(["unread"]);
  });

  it("does not load the first notifications page while offline", async () => {
    online.set(false);
    api.get.mockClear();

    await service.loadFirstPage();

    expect(api.get).not.toHaveBeenCalled();
    expect(service.loading()).toBe(false);
    expect(service.loadError()).toBe("You're offline. Reconnect to refresh notifications.");
  });

  it("tolerates failed optional requests during offline shell startup", async () => {
    api.get.mockRejectedValue(new Error("offline"));
    service.initialise();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/notifications/summary"));
    expect(service.unreadCount()).toBe(0);
  });

  it("resyncs board counts when returning online", async () => {
    service.initialise();
    await Promise.resolve();
    api.get.mockClear();

    online.set(false);
    TestBed.tick();
    online.set(true);
    TestBed.tick();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/notifications/summary"));
  });

  it("searches work-item context and persists grouping without discarding loaded pages", async () => {
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
      if (path.startsWith("/notifications/group-counts?")) return Promise.resolve({ groups: [{ key: "board:board-1", count: 7 }] });
      return Promise.resolve(page([notification()], "cursor-1", 1));
    });

    await service.loadFirstPage();
    await service.setSearchQuery("  Ship tests  ");
    const loadedBeforeGrouping = service.items();
    await service.setGroupBy("board");

    expect(api.get).toHaveBeenCalledWith("/notifications/unread?limit=25&q=Ship+tests");
    expect(api.get).toHaveBeenCalledWith(expect.stringContaining("/notifications/group-counts?"));
    expect(service.items()).toBe(loadedBeforeGrouping);
    expect(service.groupCount("board:board-1")).toBe(7);
    expect(localStorage.getItem(organisationStorageKey(STORAGE_KEYS.NOTIFICATION_GROUP_BY, "client-1"))).toBe("board");
  });

  it("keeps server-matched historical card-key results visible", async () => {
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
      if (path.startsWith("/notifications/group-counts?")) return Promise.resolve({ groups: [] });
      return Promise.resolve(page([notification({ cardKey: "OPS-1", searchMatched: true })], null, 1));
    });

    await service.setSearchQuery("DELIVERY-1");

    expect(service.items().map((item) => item.id)).toEqual(["notification-1"]);
  });

  it("derives stable group keys for boards, users, integrations, system activity, and local days", () => {
    service.groupBy.set("board");
    expect(service.groupKey(notification())).toBe("board:board-1");
    expect(service.groupKey(notification({ boardId: null }))).toBe("workspace:workspace-1");

    service.groupBy.set("user");
    expect(service.groupKey(notification({ activity: {
      id: "activity-1", clientId: null, actorId: "user-2", actorKind: "user", apiKeyId: null, apiKeyName: null, supportSessionId: null, supportActorEmail: null, agentGrantId: null, agentName: null,
      boardId: "board-1", workspaceId: "workspace-1", entityType: "card", entityId: "card-1", action: "updated", payload: {}, feedVisible: true, coalesceKey: null, coalescedCount: 1, coalescedUntil: null, createdAt: new Date(), updatedAt: new Date(),
    } }))).toBe("user:user-2");
    expect(service.groupKey(notification())).toBe("system");
  });

  it("optimistically marks one notification read and rolls back on failure", async () => {
    seedFeed(service, [notification()]);
    service.unreadCount.set(1);
    api.post.mockRejectedValueOnce(new Error("nope"));

    await service.markRead("notification-1");

    expect(api.post).toHaveBeenCalledWith("/notifications/read", { notificationIds: ["notification-1"] });
    expect(service.items()[0]?.readAt).toBeNull();
    expect(service.unreadCount()).toBe(1);
    expect(service.cardUnreadCounts()["card-1"]).toBe(1);
  });

  it("marks a whole card+day block read in one request and rolls back every row on failure", async () => {
    // Three rows on one card, the shape the drawer collapses into a single block.
    const rows = [
      notification({ id: "notification-1" }),
      notification({ id: "notification-2" }),
      notification({ id: "notification-3" }),
    ];
    seedFeed(service, rows);
    service.unreadCount.set(3);
    service.cardUnreadCounts.set({ "card-1": 3 });
    service.boardUnreadCounts.set({ "board-1": 1 });

    await service.markManyRead(["notification-1", "notification-2", "notification-3"]);

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/notifications/read", {
      notificationIds: ["notification-1", "notification-2", "notification-3"],
    });
    expect(service.unreadCount()).toBe(0);
    expect(service.cardUnreadCounts()["card-1"]).toBeUndefined();
    expect(service.boardUnreadCounts()["board-1"]).toBeUndefined();

    api.post.mockClear();
    seedFeed(service, rows);
    service.unreadCount.set(3);
    service.cardUnreadCounts.set({ "card-1": 3 });
    service.boardUnreadCounts.set({ "board-1": 1 });
    api.post.mockRejectedValueOnce(new Error("nope"));

    await service.markManyRead(["notification-1", "notification-2", "notification-3"]);

    expect(service.items().every((item) => item.readAt === null)).toBe(true);
    expect(service.unreadCount()).toBe(3);
    expect(service.cardUnreadCounts()["card-1"]).toBe(3);
    // The board badge counts distinct unread *cards*, so three restored rows on one card must
    // restore exactly one board count, not three.
    expect(service.boardUnreadCounts()["board-1"]).toBe(1);
  });

  it("optimistically marks all notifications read and reloads on failure", async () => {
    seedFeed(service, [notification(), notification({ id: "notification-2" })]);
    service.unreadCount.set(2);
    api.post.mockRejectedValueOnce(new Error("nope"));

    await service.markAllRead();

    expect(api.post).toHaveBeenCalledWith("/notifications/read-all", {});
    expect(api.get).toHaveBeenCalledWith("/notifications/summary");
    expect(api.get).toHaveBeenCalledWith("/notifications/unread?limit=25");
  });

  it("on the Agent tab, marks only agent notifications read", async () => {
    const agentRow = notification({ id: "agent-1", activity: { actorKind: "agent" } as NotificationRow["activity"] });
    const humanRow = notification({ id: "human-1", cardId: "card-2" });
    seedFeed(service, [agentRow, humanRow]);
    service.feedMode.set("agent");
    seedFeed(service, [agentRow]);
    service.unreadCount.set(2);
    service.agentCounts.set({ total: 1, unread: 1 });

    await service.markAllRead();

    expect(api.post).toHaveBeenCalledWith("/notifications/read-all", { agentOnly: true });
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/notifications/summary"));
    expect(service.items().find((n) => n.id === "agent-1")?.readAt).toBeTruthy();
    service.feedMode.set("unread");
    expect(service.items().map((n) => n.id)).toEqual(["human-1"]);
  });

  it("routes a live mention into the Mentions tab and marks only mentions read there", async () => {
    service.initialise();
    await service.setFeedMode("mentions");
    expect(service.hasMentionNotifications()).toBe(true);
    service.unreadCount.set(1);
    // An agent can @-mention too: the row belongs to both filtered tabs and moves both badges.
    const agentMention = notification({ id: "agent-mention", cardId: "card-2", reason: "mentioned", activity: { actorKind: "agent" } as NotificationRow["activity"] });
    socket.trigger("notification:created", { notification: agentMention });
    socket.trigger("notification:created", { notification: notification({ id: "watching", cardId: "card-3" }) });
    expect(service.items().map((n) => n.id)).toEqual(["agent-mention"]);
    expect(service.mentionCounts()).toEqual({ total: 1, unread: 1 });
    expect(service.agentCounts()).toEqual({ total: 1, unread: 1 });

    await service.markAllRead();

    expect(api.post).toHaveBeenCalledWith("/notifications/read-all", { mentionsOnly: true });
    expect(service.items()[0]?.readAt).toBeTruthy();
    expect(service.mentionCounts().unread).toBe(0);
    expect(service.agentCounts().unread).toBe(0);
    service.feedMode.set("unread");
    expect(service.items().map((n) => n.id)).toEqual(["watching"]);
  });

  it("marks only one board's notifications read", async () => {
    seedFeed(service, [
      notification(),
      notification({ id: "notification-2", cardId: "card-2", boardId: "board-2" }),
    ]);
    service.unreadCount.set(2);
    service.boardUnreadCounts.set({ "board-1": 1, "board-2": 1 });

    await service.markBoardNotificationsRead("board-1");

    expect(api.post).toHaveBeenCalledWith("/notifications/boards/board-1/read", {});
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/notifications/summary"));
  });

  it("optimistically marks card notifications read and clears card counts", async () => {
    seedFeed(service, [
      notification(),
      notification({ id: "notification-2", cardId: "card-2", boardId: "board-1" }),
    ]);
    service.unreadCount.set(3);
    service.boardUnreadCounts.set({ "board-1": 2 });
    service.cardUnreadCounts.set({ "card-1": 2, "card-2": 1 });

    await service.markCardNotificationsRead("card-1", "board-1");

    expect(api.post).toHaveBeenCalledWith("/notifications/cards/card-1/read", {});
    expect(service.items().find((n) => n.id === "notification-1")).toBeUndefined();
    expect(service.unreadCount()).toBe(1);
    expect(service.boardUnreadCounts()).toEqual({ "board-1": 1 });
    expect(service.cardUnreadCounts()).toEqual({ "card-2": 1 });
  });

  it("refreshes notification state when marking card notifications read fails", async () => {
    seedFeed(service, [notification()]);
    service.unreadCount.set(1);
    service.boardUnreadCounts.set({ "board-1": 1 });
    service.cardUnreadCounts.set({ "card-1": 1 });
    api.post.mockRejectedValueOnce(new Error("nope"));

    await service.markCardNotificationsRead("card-1", "board-1");

    expect(api.get).toHaveBeenCalledWith("/notifications/summary");
    expect(api.get).toHaveBeenCalledWith("/notifications/unread?limit=25");
  });

  it("does not mutate read or watch state while offline", async () => {
    online.set(false);
    seedFeed(service, [notification()]);
    service.unreadCount.set(1);
    service.cardUnreadCounts.set({ "card-1": 1 });

    await service.markRead("notification-1");
    await service.markUnread("notification-1");
    await service.markAllRead();
    await service.markBoardNotificationsRead("board-1");
    await service.markCardNotificationsRead("card-1", "board-1");
    await service.toggleCardWatch("card-1");
    await service.toggleBoardWatch("board-1");

    expect(api.post).not.toHaveBeenCalled();
    expect(api.put).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
    expect(service.unreadCount()).toBe(1);
    expect(service.cardUnreadCounts()).toEqual({ "card-1": 1 });
  });

  it("applies notification socket events to local state", async () => {
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
      if (path.startsWith("/notifications?") || path.startsWith("/notifications/unread?")) return Promise.resolve(page([notification()], null, 1));
      return Promise.resolve([]);
    });
    service.initialise();
    await Promise.resolve();
    await service.loadFirstPage();
    service.unreadCount.set(1);

    socket.trigger("notification:created", { notification: notification({ id: "notification-2" }) });
    expect(service.items().map((n) => n.id)).toEqual(["notification-2", "notification-1"]);
    expect(service.unreadCount()).toBe(2);
    expect(service.boardUnreadCounts()["board-1"]).toBe(1);
    expect(service.cardUnreadCounts()["card-1"]).toBe(1);

    socket.trigger("notification:created", { notification: notification({ id: "notification-3" }) });
    expect(service.unreadCount()).toBe(3);
    expect(service.boardUnreadCounts()["board-1"]).toBe(1);
    expect(service.cardUnreadCounts()["card-1"]).toBe(2);

    socket.trigger("notification:updated", { notification: notification({ id: "notification-1", cardTitle: "Updated" }) });
    expect(service.items()[0]?.id).toBe("notification-1");
    expect(service.items()[0]?.cardTitle).toBe("Updated");

    socket.trigger("notification:read", { notificationIds: ["notification-1"], readAt: "2026-05-21T01:00:00.000Z" });
    expect(service.items().find((n) => n.id === "notification-1")).toBeUndefined();

    socket.trigger("notification:unread", { notificationIds: ["notification-1"] });
    expect(service.items().find((n) => n.id === "notification-1")?.readAt).toBeNull();

    socket.trigger("notification:allRead", { readAt: "2026-05-21T02:00:00.000Z" });
    expect(service.items()).toEqual([]);
    expect(service.unreadCount()).toBe(0);
    expect(service.boardUnreadCounts()).toEqual({});
    expect(service.cardUnreadCounts()).toEqual({});
  });

  it("removes deleted notifications from both feeds and refreshes every badge aggregate", async () => {
    let deleted = false;
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
      if (path.startsWith("/notifications?")) {
        return Promise.resolve(page([
          ...(!deleted ? [notification({ id: "notification-delete" })] : []),
          notification({ id: "notification-keep", cardId: "card-2" }),
        ], null, deleted ? 1 : 2));
      }
      if (path === "/notifications/summary") {
        return Promise.resolve({
          unreadCount: 1,
          orgUnreadCounts: [],
          boardUnreadCounts: [{ boardId: "board-1", count: 1 }],
          cardUnreadCounts: [{ cardId: "card-2", count: 1 }],
          mentionCounts: { total: 0, unread: 0 },
          agentCounts: { total: 0, unread: 0 },
        });
      }
      return Promise.resolve([]);
    });
    service.initialise();
    await service.setIncludeRead(true);

    deleted = true;
    socket.trigger("notification:deleted", { notificationIds: ["notification-delete"] });
    await vi.waitFor(() => expect(service.unreadCount()).toBe(1));

    expect(service.items().map((item) => item.id)).toEqual(["notification-keep"]);
    expect(service.boardUnreadCounts()).toEqual({ "board-1": 1 });
    expect(service.cardUnreadCounts()).toEqual({ "card-2": 1 });
    expect(api.get).toHaveBeenCalledWith("/notifications/summary");
  });

  it("updates global badge counts for notification socket events hidden by panel filters", async () => {
    service.initialise();
    await Promise.resolve();
    service.boardFilter.set("board-2");
    seedFeed(service, []);
    service.unreadCount.set(2);
    service.boardUnreadCounts.set({ "board-1": 1 });
    service.cardUnreadCounts.set({ "card-1": 2 });

    socket.trigger("notification:created", { notification: notification({ id: "notification-hidden" }) });

    expect(service.items()).toEqual([]);
    expect(service.unreadCount()).toBe(3);
    expect(service.boardUnreadCounts()).toEqual({ "board-1": 1 });
    expect(service.cardUnreadCounts()).toEqual({ "card-1": 3 });
  });

  it("refreshes badge aggregates when an unknown notification moves boards", async () => {
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/summary") {
        return Promise.resolve({
          unreadCount: 1,
          orgUnreadCounts: [],
          boardUnreadCounts: [{ boardId: "board-2", count: 1 }],
          cardUnreadCounts: [{ cardId: "card-1", count: 1 }],
          mentionCounts: { total: 0, unread: 0 },
          agentCounts: { total: 0, unread: 0 },
        });
      }
      return Promise.resolve([]);
    });
    service.initialise();
    await Promise.resolve();
    seedFeed(service, []);
    service.boardUnreadCounts.set({ "board-1": 1 });

    socket.trigger("notification:updated", {
      notification: notification({ id: "relocated", boardId: "board-2" }),
    });

    await vi.waitFor(() => expect(service.boardUnreadCounts()).toEqual({ "board-2": 1 }));
    expect(service.cardUnreadCounts()).toEqual({ "card-1": 1 });
    expect(api.get).toHaveBeenCalledWith("/notifications/summary");
  });

  it("increments the board badge only when a newly unread card appears", async () => {
    service.initialise();
    await Promise.resolve();
    service.boardUnreadCounts.set({ "board-1": 1 });
    service.cardUnreadCounts.set({ "card-1": 2 });

    socket.trigger("notification:created", { notification: notification({ id: "notification-same-card" }) });
    socket.trigger("notification:created", { notification: notification({ id: "notification-new-card", cardId: "card-2" }) });

    expect(service.boardUnreadCounts()).toEqual({ "board-1": 2 });
    expect(service.cardUnreadCounts()).toEqual({ "card-1": 3, "card-2": 1 });
  });

  it("suppresses new unread notifications for a card open in this tab", async () => {
    service.initialise();
    await Promise.resolve();
    const cleanup = service.beginViewingCard("card-1", "board-1");
    await Promise.resolve();
    api.post.mockClear();
    seedFeed(service, []);
    service.unreadCount.set(3);
    service.boardUnreadCounts.set({ "board-1": 1 });
    service.cardUnreadCounts.set({ "card-1": 1 });

    socket.trigger("notification:created", { notification: notification({ id: "notification-open-card", reason: "mentioned" }) });
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith("/notifications/cards/card-1/read", {}));

    expect(service.items()).toEqual([]);
    expect(service.unreadCount()).toBe(2);
    expect(service.boardUnreadCounts()).toEqual({});
    expect(service.cardUnreadCounts()).toEqual({});
    expect(mentionSound.playMention).not.toHaveBeenCalled();

    cleanup();
  });

  it("suppresses new unread notifications for a card open in another tab", async () => {
    service.initialise();
    await Promise.resolve();
    writeActiveCardView("card-1");
    api.post.mockClear();
    seedFeed(service, []);
    service.unreadCount.set(1);
    service.boardUnreadCounts.set({ "board-1": 1 });
    service.cardUnreadCounts.set({ "card-1": 1 });

    socket.trigger("notification:created", { notification: notification({ id: "notification-other-tab", reason: "assigned" }) });
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith("/notifications/cards/card-1/read", {}));

    expect(service.items()).toEqual([]);
    expect(service.unreadCount()).toBe(0);
    expect(service.boardUnreadCounts()).toEqual({});
    expect(service.cardUnreadCounts()).toEqual({});
    expect(mentionSound.playMention).not.toHaveBeenCalled();
  });

  it("does not suppress notifications for a card open by another user in this browser", async () => {
    service.initialise();
    await Promise.resolve();
    writeActiveCardView("card-1", "board-1", Date.now(), "user-2");
    api.post.mockClear();
    seedFeed(service, []);
    service.unreadCount.set(0);
    service.boardUnreadCounts.set({});
    service.cardUnreadCounts.set({});

    socket.trigger("notification:created", { notification: notification({ id: "notification-other-user-open-card", reason: "assigned" }) });

    expect(api.post).not.toHaveBeenCalledWith("/notifications/cards/card-1/read", {});
    expect(service.items().map((n) => n.id)).toEqual(["notification-other-user-open-card"]);
    expect(service.unreadCount()).toBe(1);
    expect(service.boardUnreadCounts()).toEqual({ "board-1": 1 });
    expect(service.cardUnreadCounts()).toEqual({ "card-1": 1 });
    expect(mentionSound.playMention).toHaveBeenCalledTimes(1);
  });

  it("keeps suppressed open-card notifications only in the all/read feed", async () => {
    service.initialise();
    await service.setIncludeRead(true);
    writeActiveCardView("card-1");
    api.post.mockClear();

    socket.trigger("notification:created", { notification: notification({ id: "notification-read-feed" }) });
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith("/notifications/cards/card-1/read", {}));

    expect(service.items()[0]?.id).toBe("notification-read-feed");
    expect(service.items()[0]?.readAt).toBeTruthy();
    expect(service.unreadCount()).toBe(0);
  });

  it("plays the agent sound only for notifications caused by AI agents", async () => {
    service.initialise();
    await Promise.resolve();
    const activity = (actorKind: "user" | "apiKey" | "agent") => ({ entityType: "card", action: "comment.created", payload: {}, actorKind, actorId: "user-2" }) as unknown as NotificationRow["activity"];

    socket.trigger("notification:created", { notification: notification({ id: "agent", reason: "mentioned", activity: activity("agent") }) });
    socket.trigger("notification:created", { notification: notification({ id: "rest", reason: "mentioned", activity: activity("apiKey") }) });
    socket.trigger("notification:created", { notification: notification({ id: "person", reason: "assigned", activity: activity("user") }) });

    expect(mentionSound.playMention.mock.calls).toEqual([["agent"], ["people"], ["people"]]);
  });

  it("does not play the attention sound for passive or non-new notification socket updates", async () => {
    api.get.mockImplementation((path: string) => {
      if (path === "/notifications/org-unread-counts") return Promise.resolve([]);
      if (path.startsWith("/notifications?") || path.startsWith("/notifications/unread?")) return Promise.resolve(page([notification({ id: "duplicate", reason: "mentioned" })], null, 1));
      return Promise.resolve([]);
    });
    service.initialise();
    await Promise.resolve();
    await service.loadFirstPage();

    socket.trigger("notification:created", { notification: notification({ id: "watching", reason: "watching" }) });
    socket.trigger("notification:created", { notification: notification({ id: "board-left", reason: "board_member_left", cardId: null }) });
    socket.trigger("notification:created", { notification: notification({ id: "read-mention", reason: "mentioned", readAt: new Date("2026-05-21T01:00:00.000Z") }) });
    socket.trigger("notification:created", { notification: notification({ id: "duplicate", reason: "mentioned" }) });
    socket.trigger("notification:updated", { notification: notification({ id: "updated-mention", reason: "mentioned" }) });

    expect(mentionSound.playMention).not.toHaveBeenCalled();
  });

  it("rolls card and board watch toggles back when requests fail", async () => {
    service.watchedCards.set(new Set(["card-1"]));
    service.watchedBoards.set(new Set<string>());
    api.delete.mockRejectedValueOnce(new Error("nope"));
    api.put.mockRejectedValueOnce(new Error("nope"));

    await service.toggleCardWatch("card-1");
    await service.toggleBoardWatch("board-1");

    expect(service.isWatchingCard("card-1")).toBe(true);
    expect(service.isWatchingBoard("board-1")).toBe(false);
  });

  it("keeps locally watched created cards when a stale watch load finishes", async () => {
    service.watchCreatedCardLocally("card-new");

    await service.loadWatchedCards();

    expect(service.isWatchingCard("card-new")).toBe(true);
    expect(service.isWatchingCard("card-watched")).toBe(true);
  });

  it("does not restore a created-card watch after the user unwatches it", async () => {
    service.watchCreatedCardLocally("card-new");

    await service.toggleCardWatch("card-new");
    await service.loadWatchedCards();

    expect(api.delete).toHaveBeenCalledWith("/cards/card-new/watch");
    expect(service.isWatchingCard("card-new")).toBe(false);
  });
});
