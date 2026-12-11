import { provideZonelessChangeDetection, signal } from "@angular/core";
import type { ComponentFixture} from "@angular/core/testing";
import { TestBed } from "@angular/core/testing";
import { DefaultUrlSerializer, Router } from "@angular/router";
import type { NotificationRow } from "@kanera/shared/dto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ORGANISATION_SWITCH_NAVIGATOR } from "../../core/api/api.client";
import { AuthService, type AuthUser } from "../../core/auth/auth.service";
import { SocketService } from "../../core/realtime/socket.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { CardActionsMenuPopover } from "../board/card-actions-menu.popover";
import { NotificationsPanelComponent } from "./notifications-panel.component";

class IntersectionObserverStub {
  static instances: IntersectionObserverStub[] = [];
  readonly observe = vi.fn();
  readonly disconnect = vi.fn();

  constructor(private readonly callback: IntersectionObserverCallback) {
    IntersectionObserverStub.instances.push(this);
  }

  trigger(isIntersecting = true) {
    this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}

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
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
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

describe("NotificationsPanelComponent", () => {
  let fixture: ComponentFixture<NotificationsPanelComponent>;
  let component: NotificationsPanelComponent;
  let service: {
    items: ReturnType<typeof signal<NotificationRow[]>>;
    unreadCount: ReturnType<typeof signal<number>>;
    unreadCardCount: ReturnType<typeof signal<number>>;
    includeRead: ReturnType<typeof signal<boolean>>;
    feedMode: ReturnType<typeof signal<"unread" | "mentions" | "agent" | "all">>;
    agentCounts: ReturnType<typeof signal<{ total: number; unread: number }>>;
    hasAgentNotifications: ReturnType<typeof signal<boolean>>;
    mentionCounts: ReturnType<typeof signal<{ total: number; unread: number }>>;
    hasMentionNotifications: ReturnType<typeof signal<boolean>>;
    online: ReturnType<typeof signal<boolean>>;
    loading: ReturnType<typeof signal<boolean>>;
    loadError: ReturnType<typeof signal<string | null>>;
    hasMore: ReturnType<typeof signal<boolean>>;
    boardFilter: ReturnType<typeof signal<string | null>>;
    userFilter: ReturnType<typeof signal<string | null>>;
    searchQuery: ReturnType<typeof signal<string>>;
    groupBy: ReturnType<typeof signal<"day" | "board" | "user" | "organisation">>;
    groupCounts: ReturnType<typeof signal<Record<string, number>>>;
    notificationUserOptions: ReturnType<typeof signal<{ userId: string; displayName: string; avatarUrl: string | null }[]>>;
    initialise: ReturnType<typeof vi.fn>;
    openInbox: ReturnType<typeof vi.fn>;
    loadFirstPage: ReturnType<typeof vi.fn>;
    setIncludeRead: ReturnType<typeof vi.fn>;
    setFeedMode: ReturnType<typeof vi.fn>;
    setBoardFilter: ReturnType<typeof vi.fn>;
    setUserFilter: ReturnType<typeof vi.fn>;
    setSearchQuery: ReturnType<typeof vi.fn>;
    setGroupBy: ReturnType<typeof vi.fn>;
    clearNotificationFilters: ReturnType<typeof vi.fn>;
    groupKey: ReturnType<typeof vi.fn>;
    groupCount: ReturnType<typeof vi.fn>;
    loadMore: ReturnType<typeof vi.fn>;
    markRead: ReturnType<typeof vi.fn>;
    markManyRead: ReturnType<typeof vi.fn>;
    markUnread: ReturnType<typeof vi.fn>;
    markAllRead: ReturnType<typeof vi.fn>;
    isWatchingCard: ReturnType<typeof vi.fn>;
    reminderFor: ReturnType<typeof vi.fn>;
    isWatchingBoard: ReturnType<typeof vi.fn>;
    toggleCardWatch: ReturnType<typeof vi.fn>;
  };
  let router: {
    url: string;
    navigate: ReturnType<typeof vi.fn>;
    navigateByUrl: ReturnType<typeof vi.fn>;
    parseUrl: (url: string) => ReturnType<DefaultUrlSerializer["parse"]>;
    createUrlTree: ReturnType<typeof vi.fn>;
    serializeUrl: ReturnType<typeof vi.fn>;
  };
  let api: { post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  let authUser: ReturnType<typeof signal<AuthUser | null>>;
  let switchOrg: ReturnType<typeof vi.fn>;
  let pauseForOrganisationSwitch: ReturnType<typeof vi.fn>;
  let resumeAfterOrganisationSwitch: ReturnType<typeof vi.fn>;
  let navigateAfterOrganisationSwitch: ReturnType<typeof vi.fn>;
  let workspaceService: {
    activeAccentColor: ReturnType<typeof signal<string | null>>;
    notificationBoardOptions: ReturnType<typeof signal<{ boardId: string; boardName: string; boardIcon: string | null; boardIconColor: string | null }[]>>;
    notificationUserOptions: ReturnType<typeof signal<{ userId: string; displayName: string; avatarUrl: string | null }[]>>;
    registerBoards: ReturnType<typeof vi.fn>;
    cacheLists: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    IntersectionObserverStub.instances = [];
    vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
    service = {
      items: signal<NotificationRow[]>([]),
      unreadCount: signal(0),
      unreadCardCount: signal(0),
      includeRead: signal(false),
      feedMode: signal<"unread" | "mentions" | "agent" | "all">("unread"),
      agentCounts: signal({ total: 0, unread: 0 }),
      hasAgentNotifications: signal(false),
      mentionCounts: signal({ total: 0, unread: 0 }),
      hasMentionNotifications: signal(false),
      online: signal(true),
      loading: signal(false),
      loadError: signal<string | null>(null),
      hasMore: signal(true),
      boardFilter: signal(null),
      userFilter: signal(null),
      searchQuery: signal(""),
      groupBy: signal<"day" | "board" | "user" | "organisation">("day"),
      groupCounts: signal<Record<string, number>>({}),
      notificationUserOptions: signal([]),
      initialise: vi.fn(),
      openInbox: vi.fn(() => Promise.resolve()),
      loadFirstPage: vi.fn(() => Promise.resolve()),
      setIncludeRead: vi.fn((value: boolean) => {
        service.includeRead.set(value);
        service.feedMode.set(value ? "all" : "unread");
        return Promise.resolve();
      }),
      setFeedMode: vi.fn((mode: "unread" | "mentions" | "agent" | "all") => {
        service.feedMode.set(mode);
        service.includeRead.set(mode !== "unread");
        return Promise.resolve();
      }),
      setBoardFilter: vi.fn((value: string | null) => {
        service.boardFilter.set(value);
        return Promise.resolve();
      }),
      setUserFilter: vi.fn((value: string | null) => {
        service.userFilter.set(value);
        return Promise.resolve();
      }),
      setSearchQuery: vi.fn((value: string) => {
        service.searchQuery.set(value.trim());
        return Promise.resolve();
      }),
      setGroupBy: vi.fn((value: "day" | "board" | "user" | "organisation") => {
        service.groupBy.set(value);
        return Promise.resolve();
      }),
      clearNotificationFilters: vi.fn(() => {
        service.boardFilter.set(null);
        service.userFilter.set(null);
        service.searchQuery.set("");
        return Promise.resolve();
      }),
      groupKey: vi.fn((value: NotificationRow) => {
        if (service.groupBy() === "board") return value.boardId ? `board:${value.boardId}` : `workspace:${value.workspaceId}`;
        if (service.groupBy() === "user") return value.activity?.actorId ? `user:${value.activity.actorId}` : "system";
        if (service.groupBy() === "organisation") return `organisation:${value.clientId}`;
        return "day:2026-05-21";
      }),
      groupCount: vi.fn((key: string) => service.groupCounts()[key] ?? 0),
      loadMore: vi.fn(() => Promise.resolve()),
      markRead: vi.fn(() => Promise.resolve()),
      markManyRead: vi.fn(() => Promise.resolve()),
      markUnread: vi.fn(() => Promise.resolve()),
      markAllRead: vi.fn(() => Promise.resolve()),
      isWatchingCard: vi.fn(() => false),
      reminderFor: vi.fn(() => null),
      isWatchingBoard: vi.fn(() => false),
      toggleCardWatch: vi.fn(() => Promise.resolve()),
    };
    const serializer = new DefaultUrlSerializer();
    router = {
      url: "/",
      navigate: vi.fn(() => Promise.resolve(true)),
      navigateByUrl: vi.fn(() => Promise.resolve(true)),
      parseUrl: (url: string) => serializer.parse(url),
      createUrlTree: vi.fn(() => ({})),
      serializeUrl: vi.fn(() => "/c/WORK-1"),
    };
    api = {
      post: vi.fn(() => Promise.resolve({
        board: { id: "board-1", workspaceId: "workspace-1", groupId: null, standaloneGroupId: null, name: "Board", description: null, icon: null, iconColor: null, backgroundGradient: null, inProgressEnabled: true, inProgressResumedAt: null, position: "1000", archivedAt: null, createdAt: new Date(), updatedAt: new Date() },
        lists: [{ id: "list-1", workspaceId: "workspace-1", name: "Todo", color: null, icon: null, position: "1000", archivedAt: null, createdAt: new Date(), updatedAt: new Date() }],
        cards: [{ id: "card-1", boardId: "board-1", listId: "list-1", title: "Ship tests", position: "1000", dueDateLocalDate: null, dueDateSlot: null, dueDateTimezone: null, completedAt: null, archivedAt: null, labelIds: ["label-1"], assigneeIds: ["user-1"], customFieldValues: [], attachmentCount: 0, commentCount: 0, coverUrl: null, createdAt: new Date(), updatedAt: new Date() }],
        customFields: [],
        cardLabels: [{ id: "label-1", workspaceId: "workspace-1", name: "Urgent", color: "red", position: "1000", archivedAt: null, createdAt: new Date(), updatedAt: new Date() }],
        members: [{ userId: "user-1", displayName: "Me User", avatarUrl: null, role: "editor", source: "workspace", clientId: "client-1" }],
        viewerRole: "editor",
        viewerSource: "workspace",
      })),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    };
    workspaceService = {
      activeAccentColor: signal(null),
      notificationBoardOptions: signal([]),
      notificationUserOptions: signal([]),
      registerBoards: vi.fn(),
      cacheLists: vi.fn(),
    };
    authUser = signal<AuthUser | null>({
      id: "user-1",
      clientId: "client-1",
      activeClientId: "client-1",
      email: "me@example.com",
      displayName: "Me User",
      avatarUrl: null,
      orgName: "Kanera",
      logoUrl: null,
      deploymentMode: "hosted",
      hasWorkspace: true,
      role: "member",
      timezone: "UTC",
    });
    switchOrg = vi.fn(() => Promise.resolve(authUser()!));
    pauseForOrganisationSwitch = vi.fn();
    resumeAfterOrganisationSwitch = vi.fn();
    navigateAfterOrganisationSwitch = vi.fn();

    await TestBed.configureTestingModule({
      imports: [NotificationsPanelComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
        { provide: ORGANISATION_SWITCH_NAVIGATOR, useValue: navigateAfterOrganisationSwitch },
        { provide: AuthService, useValue: { user: authUser.asReadonly(), switchOrg } },
        { provide: NotificationsService, useValue: service },
        { provide: Router, useValue: router },
        {
          provide: SocketService,
          // connect/joinWorkspace are for PresenceService: a k-avatar with [showPresence] installs
          // the shared presence listeners, which the block's actor stack and any user-activity row
          // both do.
          useValue: {
            activeWorkspaceIds: signal(new Set<string>()),
            online: signal(true),
            pauseForOrganisationSwitch,
            resumeAfterOrganisationSwitch,
            connect: () => ({ on: vi.fn(), off: vi.fn(), emit: vi.fn() }),
            joinWorkspace: () => vi.fn(),
          },
        },
        { provide: WorkspaceService, useValue: workspaceService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(NotificationsPanelComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    document.body.classList.remove("k-no-scroll");
    vi.unstubAllGlobals();
  });

  it("labels organisation groups and switches before opening a foreign-org notification", async () => {
    const foreign = notification({ clientId: "client-2", orgName: "Client Two", orgLogoUrl: null });
    service.groupBy.set("organisation");
    service.items.set([foreign]);
    component.toggle();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).textContent).toContain("Client Two");
    switchOrg.mockRejectedValueOnce(new Error("stop before jsdom navigation"));
    await component.openNotification(foreign);

    expect(switchOrg).toHaveBeenCalledWith("client-2");
    expect(pauseForOrganisationSwitch).toHaveBeenCalledTimes(1);
    expect(resumeAfterOrganisationSwitch).toHaveBeenCalledTimes(1);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("does not open card actions for observer notifications", () => {
    service.items.set([notification({ viewerRole: "observer" })]);
    component.toggle();
    fixture.detectChanges();

    const item = (fixture.nativeElement as HTMLElement).querySelector(".notif-item") as HTMLElement;
    item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 80 }));
    fixture.detectChanges();

    expect(component.actionsMenuNotificationId()).toBeNull();
    expect(fixture.debugElement.query((de) => de.componentInstance instanceof CardActionsMenuPopover)).toBeFalsy();
  });
});
