import { createComponentFixture, type HtmlComponentFixture } from "../../../test/component-fixture";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { TooltipDirective } from "../../shared/tooltip.directive";
import type { CardAttachmentRow } from "@kanera/shared/dto";
import type { ActivityFeedEvent, CardFeedItem, WireBoardMemberUser, WireCard, WireCardChecklist, WireCardChecklistItem, WireCardDetail, WireCardLabel, WireChecklistTemplate, WireComment } from "@kanera/shared/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../../core/api/api.client";
import type { AuthUser } from "../../core/auth/auth.service";
import { AuthService } from "../../core/auth/auth.service";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { PresenceService } from "../../core/realtime/presence.service";
import type { AppSocket } from "../../core/realtime/socket.service";
import { SocketService } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { ConfirmService } from "../../shared/confirm.service";
import { ToastService } from "../../shared/toast.service";
import { BoardState } from "./board-state";
import { CardDetailPersistence } from "./card-detail-persistence.service";
import { CardActivityComponent } from "./card-activity.component";
import { UserProfileCardService } from "../../shared/user-profile/user-profile-card.service";
import { CardDetailComponent } from "./card-detail.component";
import { DescriptionEditorComponent } from "./description-editor.component";
import { ImageLightboxService } from "./image-lightbox.service";

class SocketStub {
  connected = true;
  readonly emit = vi.fn(() => this);

  readonly on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    const handlers = this.handlers.get(event) ?? new Set<(...args: unknown[]) => void>();
    handlers.add(handler);
    this.handlers.set(event, handlers);
    return this;
  });

  readonly off = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    this.handlers.get(event)?.delete(handler);
    return this;
  });

  private readonly handlers = new Map<string, Set<(...args: unknown[]) => void>>();

  trigger(event: string, ...args: unknown[]) {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(...args);
    }
  }

  asSocket(): AppSocket {
    return this as unknown as AppSocket;
  }
}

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

class ResizeObserverStub {
  static instances: ResizeObserverStub[] = [];

  readonly observe = vi.fn();
  readonly disconnect = vi.fn();

  constructor(private readonly callback: ResizeObserverCallback) {
    ResizeObserverStub.instances.push(this);
  }

  trigger(width: number) {
    this.callback([
      {
        target: document.createElement("div"),
        contentRect: { width } as DOMRectReadOnly,
        contentBoxSize: [{ inlineSize: width }] as ResizeObserverSize[],
        borderBoxSize: [{ inlineSize: width }] as ResizeObserverSize[],
        devicePixelContentBoxSize: [{ inlineSize: width }] as ResizeObserverSize[],
      } as unknown as ResizeObserverEntry,
    ], this as unknown as ResizeObserver);
  }
}

function createCard(overrides: Partial<WireCard> = {}): WireCard {
  return {
    id: "card-1",
    workspaceId: "workspace-1",
    number: 1,
    key: "WORK-1",
    listId: "list-1",
    boardId: "board-1",
    title: "Ship realtime tests",
    description: null,
    position: "1000.0000000000",
    dueDateLocalDate: null,
    startDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    completedAt: null,
    archivedAt: null,
    inProgressSince: null,
    inProgressSeconds: 0,
    createdById: "user-1",
    coverAttachmentId: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
    organisationKey: overrides.organisationKey ?? "0123456789ABCDEF",
  };
}

function createComment(overrides: Partial<WireComment> = {}): WireComment {
  return {
    id: "comment-1",
    cardId: "card-1",
    authorId: "user-2",
    authorKind: "user",
    apiKeyId: null,
    apiKeyName: null,
    agentName: null,
    authorName: "Ada Lovelace",
    authorAvatarUrl: null,
    body: "Looks good to me.",
    editedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    reactions: [],
    ...overrides,
  };
}

function createActivity(overrides: Partial<ActivityFeedEvent> = {}): ActivityFeedEvent {
  return {
    id: "activity-1",
    boardId: "board-1",
    clientId: null,
    workspaceId: "workspace-1",
    actorId: "user-2",
    actorKind: "user",
    apiKeyId: null,
    apiKeyName: null,
    supportSessionId: null,
    supportActorEmail: null,
    agentGrantId: null,
    agentName: null,
    actorName: "Ada Lovelace",
    actorAvatarUrl: null,
    entityType: "card",
    entityId: "card-1",
    action: "updated",
    payload: { description: "Updated" },
    feedVisible: true,
    coalesceKey: "card:description",
    coalescedCount: 1,
    coalescedUntil: new Date("2026-05-21T00:02:00.000Z"),
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function createCardDetail(overrides: Partial<WireCardDetail> = {}): WireCardDetail {
  return {
    card: createCard(),
    customFieldValues: [],
    labelIds: [],
    assigneeIds: [],
    attachments: [],
    checklists: [],
    appliedChecklistTemplateIds: [],
    linkedNotes: [],
    relations: [],
    hiddenBlockerCount: 0,
    ...overrides,
  };
}

function createAttachment(overrides: Partial<CardAttachmentRow> = {}): CardAttachmentRow {
  return {
    id: "attachment-1",
    cardId: "card-1",
    fileName: "spec.png",
    mimeType: "image/png",
    byteSize: 1024,
    url: "https://example.com/spec.png",
    thumbnailUrl: "https://example.com/spec-thumb.png",
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    uploadedById: "user-1",
    uploadedByName: "Owner",
    uploadedByAvatarUrl: null,
    source: "attachment",
    commentId: null,
    ...overrides,
  };
}

function createChecklistFixture(overrides: Partial<WireCardChecklist> = {}): WireCardChecklist {
  return {
    id: "checklist-1",
    cardId: "card-1",
    parentItemId: null,
    title: "Launch prep",
    position: "1000.0000000000",
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    items: [],
    ...overrides,
  };
}

function createChecklistItemFixture(overrides: Partial<WireCardChecklistItem> = {}): WireCardChecklistItem {
  return {
    id: "item-1",
    checklistId: "checklist-1",
    text: "Confirm launch copy",
    description: null,
    position: "1000.0000000000",
    assigneeId: null,
    dueDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    completedAt: null,
    completedById: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// Let the /cards/:id/detail fetch settle so the gated detail body renders, mirroring production where
// that body only appears after the async load. Flushing microtasks (rather than vi.waitFor) keeps this
// usable under fake timers, since the fetch resolves on the microtask queue, not a timer.
async function settleDetail(fixture: HtmlComponentFixture<CardDetailComponent>) {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  fixture.detectChanges();
}

describe("CardDetailComponent realtime regressions", () => {
  let api: {
    get: ReturnType<typeof vi.fn>;
    request: ReturnType<typeof vi.fn>;
    upload: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  let offlineCache: { loadCardDetail: ReturnType<typeof vi.fn>; saveBoard: ReturnType<typeof vi.fn>; saveCardDetail: ReturnType<typeof vi.fn> };
  let imageLightbox: { open: ReturnType<typeof vi.fn> };
  let notifications: { isWatchingCard: ReturnType<typeof vi.fn>; reminderFor: ReturnType<typeof vi.fn>; isWatchingBoard: ReturnType<typeof vi.fn>; toggleCardWatch: ReturnType<typeof vi.fn>; beginViewingCard: ReturnType<typeof vi.fn> };
  let socket: SocketStub;
  let socketService: { connect: ReturnType<typeof vi.fn>; displayedOnline: ReturnType<typeof signal<boolean>>; joinWorkspace: ReturnType<typeof vi.fn> };
  let viewerRole: ReturnType<typeof signal<"owner" | "admin" | "editor" | "observer" | null>>;
  let viewerIsWorkspaceAdmin: ReturnType<typeof signal<boolean>>;
  let canEditLive: ReturnType<typeof signal<boolean>>;
  let isOrgAdmin: ReturnType<typeof signal<boolean>>;
  let isPlanLimited: ReturnType<typeof signal<boolean>>;
  let authUser: ReturnType<typeof signal<AuthUser | null>>;
  let notificationStateVersion: ReturnType<typeof signal<number>>;
  // Stateful stand-in for BoardState's detail store, kept in lockstep with production: on first open
  // BoardState has no detail (null), the component fetches /cards/:id/detail, and setCardDetail stores
  // the result — which is when the gated detail body (custom fields, checklists, linked items,
  // attachments) becomes visible. Tests that assert on that body therefore drive the same async load
  // via settleDetail(); a card whose detail is already cached is modelled by mockReturnValue.
  let boardStateDetail: ReturnType<typeof signal<WireCardDetail | null>>;
  let workspaceKind: ReturnType<typeof signal<"standard" | "board" | null>>;
  // Mirrors BoardState.cardDetailRealtimeRevision: bumped when a realtime detail mutation is recorded,
  // so tests can simulate a socket update landing mid-/detail-fetch and assert the stale response is
  // not mirrored back over it.
  let cardDetailRevision: number;
  let boardChecklistTemplates: ReturnType<typeof signal<WireChecklistTemplate[]>>;
  let coverAttachmentById: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    boardStateDetail = signal<WireCardDetail | null>(null);
    workspaceKind = signal<"standard" | "board" | null>("standard");
    boardChecklistTemplates = signal<WireChecklistTemplate[]>([]);
    coverAttachmentById = vi.fn(() => new Map());
    cardDetailRevision = 0;
    IntersectionObserverStub.instances = [];
    ResizeObserverStub.instances = [];
    vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    api = {
      get: vi.fn((path: string) =>
        path.endsWith("/detail")
          ? Promise.resolve({ card: createCard(), customFieldValues: [], labelIds: [], assigneeIds: [], attachments: [], checklists: [], appliedChecklistTemplateIds: [], linkedNotes: [], relations: [], hiddenBlockerCount: 0 })
          : path.endsWith("/mirrors")
            ? Promise.resolve({ asSource: [], asTarget: [] })
          : path.endsWith("/github-pulls")
            ? Promise.resolve({ pulls: [] })
          : path === "/workspaces/workspace-1"
            ? Promise.resolve({ checklistTemplates: [] })
            : Promise.resolve({ items: [], nextCursor: null }),
      ),
      request: vi.fn(() => Promise.resolve(createAttachment())),
      upload: vi.fn(() => Promise.resolve(createAttachment())),
      post: vi.fn(),
      patch: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    };
    offlineCache = {
      loadCardDetail: vi.fn(() => Promise.resolve(null)),
      saveBoard: vi.fn(() => Promise.resolve()),
      saveCardDetail: vi.fn(() => Promise.resolve()),
    };
    socket = new SocketStub();
    socketService = { connect: vi.fn(() => socket.asSocket()), displayedOnline: signal(true), joinWorkspace: vi.fn(() => vi.fn()) };
    imageLightbox = { open: vi.fn() };
    notificationStateVersion = signal(0);
    notifications = {
      isWatchingCard: vi.fn(() => false),
      reminderFor: vi.fn(() => null),
      isWatchingBoard: vi.fn(() => false),
      toggleCardWatch: vi.fn(() => Promise.resolve()),
      // Model the real service's synchronous signal reads before returning cleanup.
      beginViewingCard: vi.fn(() => {
        notificationStateVersion();
        return vi.fn();
      }),
    };
    viewerRole = signal<"owner" | "admin" | "editor" | "observer" | null>("editor");
    viewerIsWorkspaceAdmin = signal(false);
    canEditLive = signal(true);
    isOrgAdmin = signal(false);
    isPlanLimited = signal(false);

    authUser = signal<AuthUser | null>({
      id: "user-1",
      clientId: "client-1",
      email: "owner@example.com",
      displayName: "Owner",
      avatarUrl: null,
      orgName: "Kanera",
      logoUrl: null,
      deploymentMode: "self_hosted",
      hasWorkspace: true,
      role: "owner",
      timezone: "UTC",
      storageUsage: {
        usedBytes: 0,
        quotaBytes: null,
        remainingBytes: null,
        limited: false,
        maxFileBytes: 250 * 1024 * 1024,
      },
    });

    await TestBed.configureTestingModule({
      imports: [CardDetailComponent, CardActivityComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
        {
          provide: AuthService,
          useValue: {
            user: authUser.asReadonly(),
            isOrgAdmin,
            isPlanLimited,
            getAccessToken: vi.fn(),
            refresh: vi.fn(),
          },
        },
        { provide: SocketService, useValue: socketService },
        {
          provide: PresenceService,
          useValue: {
            watchWorkspace: vi.fn(() => vi.fn()),
            isOnline: vi.fn((_workspaceId: string | null | undefined, userId: string | null | undefined) => userId === "user-2"),
            lastOnlineAt: vi.fn(() => null),
          },
        },
        { provide: OfflineCacheService, useValue: offlineCache },
        // The drawer provides this itself; the activity panel is also mounted on its own here.
        CardDetailPersistence,
        { provide: ImageLightboxService, useValue: imageLightbox },
        { provide: NotificationsService, useValue: notifications },
        { provide: WorkspaceService, useValue: { workspaceIdForBoard: () => "workspace-1", boardSummaryFor: () => null } },
        {
          provide: BoardState,
          useValue: {
            inProgressEnabled: signal(true),
            timelineEnabled: signal(true),
            dependenciesEnabled: signal(true),
            detailForCard: vi.fn((_cardId: string) => boardStateDetail()),
            detailSnapshotForCard: vi.fn((cardId: string) => TestBed.inject(BoardState).detailForCard(cardId)),
            liveAgentRunsForCard: vi.fn(() => []),
            mergeAgentRuns: vi.fn(),
            setCardDetail: vi.fn((detail: WireCardDetail) => boardStateDetail.set(detail)),
            beginCardDetailRead: vi.fn(() => ({
              cancel: vi.fn(),
              apply: (detail: WireCardDetail) => {
                const state = TestBed.inject(BoardState);
                state.setCardDetail(detail);
                return detail;
              },
            })),
            cardDetailRealtimeRevision: vi.fn(() => cardDetailRevision),
            noteCardDetailRealtimeMutation: vi.fn(() => { cardDetailRevision += 1; }),
            setCardAssignees: vi.fn(),
            updateCard: vi.fn(),
            canEdit: () => canEditLive(),
            canEditRole: () => viewerRole() !== null && viewerRole() !== "observer",
            viewerRole,
            viewerIsWorkspaceAdmin,
            workspaceKind,
            board: () => ({ id: "board-1", workspaceId: "workspace-1" }),
            lists: () => [{ id: "list-1", name: "To do", icon: null, color: null }],
            visibleLists: () => [{ id: "list-1", name: "To do", icon: null, color: null }],
            checklistTemplates: boardChecklistTemplates,
            coverAttachmentById,
            updateChecklistItem: vi.fn(),
            cardLabels: signal<WireCardLabel[]>([]),
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    localStorage.removeItem(STORAGE_KEYS.COLLAPSED_CHECKLISTS);
    localStorage.removeItem(STORAGE_KEYS.EDITOR_DRAFTS);
    vi.useRealTimers();
    document.querySelectorAll(".cdk-overlay-container").forEach((el) => el.remove());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("invalidates an open card mirror badge on relationship realtime events", async () => {
    let status = { asSource: [] as Array<Record<string, string>>, asTarget: [] as Array<Record<string, string>> };
    api.get.mockImplementation((path: string) => path.endsWith("/detail")
      ? Promise.resolve(createCardDetail())
      : path.endsWith("/mirrors")
        ? Promise.resolve(status)
        : Promise.resolve({ items: [], nextCursor: null }));
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    await settleDetail(fixture);

    status = { asSource: [], asTarget: [{ mirrorId: "m1", cardId: "source", boardId: "board-2", boardName: "Source", workspaceName: "Delivery", organisationName: "Kanera" }] };
    socket.trigger("cardMirror:linked", { mirrorId: "m1", sourceCardId: "source", sourceBoardId: "board-2", targetCardId: "card-1", targetBoardId: "board-1" });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.textContent).toContain("Mirrored from Source");
    });
  });

  it("clears stale mirror status immediately when switching cards offline", async () => {
    api.get.mockImplementation((path: string) => path.endsWith("/detail")
      ? Promise.resolve(createCardDetail())
      : path.endsWith("/mirrors")
        ? Promise.resolve({ asTarget: [], asSource: [{ mirrorId: "m1", cardId: "copy", boardId: "board-2", boardName: "Target", workspaceName: "Delivery", organisationName: "Kanera" }] })
        : Promise.resolve({ items: [], nextCursor: null }));
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    await settleDetail(fixture);
    expect(fixture.componentInstance.mirrorStatus()?.asSource).toHaveLength(1);

    socketService.displayedOnline.set(false);
    fixture.componentRef.setInput("card", createCard({ id: "card-2" }));
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.mirrorStatus()).toBeNull());
    expect(host.textContent).not.toContain("Mirrored to Target");
  });

  it("uses restored board detail when opening a card offline", async () => {
    const restoredDetail = {
      card: createCard({ description: "Cached board detail" }),
      customFieldValues: [],
      labelIds: [],
      assigneeIds: [],
      attachments: [],
      checklists: [],
      appliedChecklistTemplateIds: [], linkedNotes: [], relations: [], hiddenBlockerCount: 0,
    };
    const boardState = TestBed.inject(BoardState) as unknown as { detailForCard: ReturnType<typeof vi.fn> };
    boardState.detailForCard.mockReturnValue(restoredDetail);
    socketService.displayedOnline.set(false);

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: null }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(fixture.componentInstance.draftDescription()).toBe("Cached board detail");
    });
    expect(offlineCache.loadCardDetail).not.toHaveBeenCalled();
  });

  it("cleans up the active card view on destroy", async () => {
    const cleanup = vi.fn();
    notifications.beginViewingCard.mockReturnValue(cleanup);
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ id: "card-opened" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(notifications.beginViewingCard).toHaveBeenCalled());
    fixture.destroy();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("moves the active card view when the open card changes", async () => {
    const firstCleanup = vi.fn();
    const secondCleanup = vi.fn();
    notifications.beginViewingCard
      .mockReturnValueOnce(firstCleanup)
      .mockReturnValueOnce(secondCleanup);
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ id: "card-opened" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(notifications.beginViewingCard).toHaveBeenCalledWith("card-opened", "board-1"));

    fixture.componentRef.setInput("card", createCard({ id: "card-next" }));
    fixture.detectChanges();

    await vi.waitFor(() => expect(notifications.beginViewingCard).toHaveBeenCalledWith("card-next", "board-1"));
    expect(firstCleanup).toHaveBeenCalledTimes(1);
    expect(secondCleanup).not.toHaveBeenCalled();
  });

  it("defers oversized card attachments to the server's per-file limit (host-pays)", async () => {
    // Per-file size is no longer pre-blocked client-side: the limit belongs to the board OWNER's org
    // (a free guest may upload large files to a paid host board), so the client sends the file and the
    // server's FILE_TOO_LARGE response — carrying the owner's maxFileBytes — drives the error.
    api.upload.mockRejectedValueOnce(
      new ApiError(400, { code: "FILE_TOO_LARGE", maxFileBytes: 250 * 1024 * 1024 }),
    );
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    const file = new File(["x"], "large.mp4", { type: "video/mp4" });
    Object.defineProperty(file, "size", { value: 250 * 1024 * 1024 + 1 });
    await fixture.componentInstance.onAttachmentSelected({
      target: { files: [file], value: "C:\\fakepath\\large.mp4" },
    } as unknown as Event);

    expect(api.upload).toHaveBeenCalled();
    // The failed upload becomes a retryable queue item carrying the server-driven size message.
    await vi.waitFor(() => expect(fixture.componentInstance.uploads.items()[0]?.error).toBe("File is too large (max 250 MB)"));
  });

  it("does not merge a stale loadMore page into the feed after the card switches", async () => {
    const loadMore = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") {
        return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "activity-card-1" }) }], nextCursor: "cursor-1" });
      }
      if (path === "/cards/card-1/feed?limit=50&cursor=cursor-1") return loadMore.promise;
      if (path === "/cards/card-2/feed?limit=50") {
        return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "activity-card-2" }) }], nextCursor: null });
      }
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-card-1"]));

    // Kick off a next-page load for card-1, then switch to card-2 before it resolves.
    const pending = fixture.componentInstance.loadMoreFeed();
    fixture.componentRef.setInput("cardId", "card-2");
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-card-2"]));

    // The stale page resolves after the switch — it must not append to card-2's feed.
    loadMore.resolve({ items: [{ type: "comment", data: createComment({ id: "comment-card-1-old" }) }], nextCursor: null });
    await pending;

    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-card-2"]);
  });

  it("union-merges the feed page with a realtime item that arrives mid-request", async () => {
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    // A realtime comment lands while the initial feed request is still in flight.
    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "comment", data: createComment({ id: "comment-live" }) },
    });

    // The server page (which predates the live comment) resolves and must not clobber it.
    feed.resolve({ items: [{ type: "activity", data: createActivity({ id: "activity-server" }) }], nextCursor: null });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().length).toBe(2));

    const ids = fixture.componentInstance.feedItems().map((item) => item.data.id);
    expect(ids).toContain("comment-live");
    expect(ids).toContain("activity-server");
  });

  it("applies a realtime reaction that arrives before its comment loads", async () => {
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    const user = { id: "user-3", displayName: "Grace Hopper", avatarUrl: null };
    socket.trigger("comment:reaction:added", {
      boardId: "board-1",
      cardId: "card-1",
      commentId: "comment-1",
      type: "thumbs_up",
      user,
    });

    // The request began before the reaction and returns the old comment snapshot.
    feed.resolve({ items: [{ type: "comment", data: createComment({ id: "comment-1", reactions: [] }) }], nextCursor: null });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().length).toBe(1));

    const [item] = fixture.componentInstance.feedItems();
    if (item?.type !== "comment") throw new Error("Expected comment feed item");
    expect(item.data.reactions).toEqual([{
      type: "thumbs_up",
      count: 1,
      userIds: ["user-3"],
      users: [user],
    }]);
  });

  it("does not let a stale feed page overwrite a realtime comment edit", async () => {
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    // A realtime edit updates the comment body while the initial page request is in flight.
    socket.trigger("card:feedItem:updated", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "comment", data: createComment({ id: "comment-1", body: "Edited live" }) },
    });

    // The page carries the pre-edit body; the current (realtime) value must win on the collision.
    feed.resolve({ items: [{ type: "comment", data: createComment({ id: "comment-1", body: "Stale body" }) }], nextCursor: null });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().length).toBe(1));

    const [item] = fixture.componentInstance.feedItems();
    if (item?.type !== "comment") throw new Error("Expected comment feed item");
    expect(item.data.body).toBe("Edited live");
  });

  it("does not let a stale feed page resurrect a realtime-deleted item", async () => {
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    // A realtime delete removes a comment mid-request. The page still contains it.
    socket.trigger("card:feedItem:deleted", {
      boardId: "board-1",
      cardId: "card-1",
      type: "comment",
      itemId: "comment-gone",
    });

    feed.resolve({
      items: [
        { type: "comment", data: createComment({ id: "comment-gone" }) },
        { type: "activity", data: createActivity({ id: "activity-server" }) },
      ],
      nextCursor: null,
    });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((i) => i.data.id)).toEqual(["activity-server"]));
    expect(fixture.componentInstance.feedItems().some((i) => i.data.id === "comment-gone")).toBe(false);
  });

  it("does not clear the new card's pagination loader when a stale page from the previous card resolves", async () => {
    const loadMoreA = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    const loadMoreB = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "a1" }) }], nextCursor: "cursor-a" });
      if (path === "/cards/card-1/feed?limit=50&cursor=cursor-a") return loadMoreA.promise;
      if (path === "/cards/card-2/feed?limit=50") return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "b1" }) }], nextCursor: "cursor-b" });
      if (path === "/cards/card-2/feed?limit=50&cursor=cursor-b") return loadMoreB.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.feedHasMore()).toBe(true));

    // Start paginating card-1, switch to card-2, then start paginating card-2.
    const pendingA = fixture.componentInstance.loadMoreFeed();
    fixture.componentRef.setInput("cardId", "card-2");
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.feedHasMore()).toBe(true));
    const pendingB = fixture.componentInstance.loadMoreFeed();
    expect(fixture.componentInstance.feedLoadingMore()).toBe(true);

    // card-1's stale page resolves last; it must not release card-2's still-active loader.
    loadMoreA.resolve({ items: [{ type: "comment", data: createComment({ id: "a-old" }) }], nextCursor: null });
    await pendingA;
    expect(fixture.componentInstance.feedLoadingMore()).toBe(true);

    loadMoreB.resolve({ items: [{ type: "comment", data: createComment({ id: "b-old" }) }], nextCursor: null });
    await pendingB;
    expect(fixture.componentInstance.feedLoadingMore()).toBe(false);
  });

  it("persists a newly submitted comment into the offline feed snapshot", async () => {
    const detail = createCardDetail();
    const state = TestBed.inject(BoardState) as unknown as { detailForCard: ReturnType<typeof vi.fn> };
    state.detailForCard.mockReturnValue(detail);
    api.post.mockResolvedValueOnce(createComment({ id: "comment-created", body: "Saved before disconnect" }));

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/cards/card-1/feed?limit=50", { signal: expect.any(AbortSignal) as unknown, conditional: expect.any(Object) as unknown }));
    offlineCache.saveCardDetail.mockClear();

    await fixture.componentInstance.submitComment({ markdown: "Saved before disconnect", attachmentIds: [] });

    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["comment-created"]);
    await vi.waitFor(() => expect(offlineCache.saveCardDetail).toHaveBeenCalledWith(
      "card-1",
      detail,
      [{ type: "comment", data: expect.objectContaining({ id: "comment-created", body: "Saved before disconnect" }) }],
    ));
  });

  it("saves a new comment as a local draft when send is pressed offline", async () => {
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startAddComment();
    socketService.displayedOnline.set(false);
    await fixture.componentInstance.submitComment({ markdown: "Offline comment", attachmentIds: [] });

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(api.post).not.toHaveBeenCalled();
    expect(fixture.componentInstance.addingComment()).toBe(false);
    expect(fixture.componentInstance.recoveredNewCommentDraft()).toBe(true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("Offline comment");
    expect(root.querySelector("k-draft-banner")).not.toBeNull();
    expect(root.textContent).toContain("Saved as draft. Reconnect to publish.");
    expect(store["comment-new:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline comment",
      baseMarkdown: "",
    }));

    socketService.displayedOnline.set(true);
    fixture.detectChanges();
    root.querySelector<HTMLElement>(".comment-body.draft-preview")?.click();
    expect(fixture.componentInstance.newCommentInitialValue()).toBe("Offline comment");
    expect(fixture.componentInstance.addingComment()).toBe(true);
  });

  it("preserves and closes an open new comment composer when the card goes offline", async () => {
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startAddComment();
    fixture.componentInstance.onNewCommentDraftChange("Offline comment");
    socketService.displayedOnline.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.addingComment()).toBe(false));

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(fixture.componentInstance.recoveredNewCommentDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline comment");
    expect(store["comment-new:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline comment",
      baseMarkdown: "",
    }));
  });

  it("saves an edited comment as a local draft when save is pressed offline", async () => {
    const comment = createComment({ id: "comment-1", body: "Saved comment" });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/cards/card-1/feed?limit=50", { signal: expect.any(AbortSignal) as unknown, conditional: expect.any(Object) as unknown }));
    fixture.componentInstance.feedItems.set([{ type: "comment", data: comment }]);

    fixture.componentInstance.startEditComment(comment);
    socketService.displayedOnline.set(false);
    await fixture.componentInstance.saveEditComment(comment.id, { markdown: "Offline edit", attachmentIds: [] });

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(api.patch).not.toHaveBeenCalled();
    expect(fixture.componentInstance.editingCommentId()).toBeNull();
    expect(fixture.componentInstance.recoveredEditCommentDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline edit");
    expect(store["comment-edit:user-1:comment-1"]).toEqual(expect.objectContaining({
      markdown: "Offline edit",
      baseMarkdown: "Saved comment",
    }));

    socketService.displayedOnline.set(true);
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(".comment-body.draft-preview")?.click();
    expect(fixture.componentInstance.editCommentBody()).toBe("Offline edit");
    expect(fixture.componentInstance.editingCommentId()).toBe(comment.id);
  });

  it("preserves and closes an open comment editor when the card goes offline", async () => {
    const comment = createComment({ id: "comment-1", body: "Saved comment" });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/cards/card-1/feed?limit=50", { signal: expect.any(AbortSignal) as unknown, conditional: expect.any(Object) as unknown }));
    fixture.componentInstance.feedItems.set([{ type: "comment", data: comment }]);

    fixture.componentInstance.startEditComment(comment);
    fixture.componentInstance.onEditCommentDraftChange(comment, "Offline edit");
    socketService.displayedOnline.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.editingCommentId()).toBeNull());

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(fixture.componentInstance.recoveredEditCommentDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline edit");
    expect(store["comment-edit:user-1:comment-1"]).toEqual(expect.objectContaining({
      markdown: "Offline edit",
      baseMarkdown: "Saved comment",
    }));
  });

  it("keeps the visible feed when going offline with an empty cached feed", async () => {
    const onlineFeed: CardFeedItem[] = [{ type: "activity", data: createActivity({ id: "activity-online" }) }];
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return Promise.resolve({ items: onlineFeed, nextCursor: null });
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-online"]));

    offlineCache.loadCardDetail.mockResolvedValue({
      cardId: "card-1",
      cachedAt: new Date("2026-05-21T00:00:00.000Z").toISOString(),
      detail: createCardDetail(),
      feed: [],
    });
    socketService.displayedOnline.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(offlineCache.loadCardDetail).toHaveBeenCalledWith("card-1"));
    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-online"]);
    expect(fixture.nativeElement.querySelector(".activity-item")).not.toBeNull();
    expect(fixture.nativeElement.querySelector(".no-activity")).toBeNull();
  });

  it("renders cached activity when opened offline", async () => {
    const cachedFeed: CardFeedItem[] = [{ type: "comment", data: createComment({ id: "comment-cached" }) }];
    socketService.displayedOnline.set(false);
    offlineCache.loadCardDetail.mockResolvedValue({
      cardId: "card-1",
      cachedAt: new Date("2026-05-21T00:00:00.000Z").toISOString(),
      detail: createCardDetail(),
      feed: cachedFeed,
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", false);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["comment-cached"]));
    fixture.detectChanges();

    expect(api.get).not.toHaveBeenCalledWith("/cards/card-1/feed?limit=50");
    expect(fixture.componentInstance.feedHasMore()).toBe(false);
    expect(fixture.nativeElement.querySelector(".comment-author")?.textContent).toContain("Ada Lovelace");
  });

  it("restores a recovered new-comment draft", async () => {
    const key = "comment-new:user-1:card-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "comment-new",
        entityId: "card-1",
        cardId: "card-1",
        markdown: "Recovered comment",
        baseMarkdown: "",
        updatedAt: new Date().toISOString(),
      },
    }));

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    expect(fixture.componentInstance.addingComment()).toBe(true);
    expect(fixture.componentInstance.newCommentInitialValue()).toBe("Recovered comment");
    expect(fixture.nativeElement.textContent).toContain("Unsaved draft.");
  });

  it("restores a recovered edit-comment draft from the loaded feed", async () => {
    const key = "comment-edit:user-1:comment-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "comment-edit",
        entityId: "comment-1",
        cardId: "card-1",
        commentId: "comment-1",
        markdown: "Recovered edit",
        baseMarkdown: "Looks good to me.",
        updatedAt: new Date().toISOString(),
      },
    }));

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    fixture.componentInstance.feedItems.set([{ type: "comment", data: createComment() }]);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.editingCommentId()).toBe("comment-1"));
    expect(fixture.componentInstance.editCommentBody()).toBe("Recovered edit");
    expect(fixture.nativeElement.textContent).toContain("Unsaved draft.");
  });

  it("lets board administrators delete another author's comment without allowing edits", async () => {
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    await fixture.whenStable();
    fixture.componentInstance.feedItems.set([{ type: "comment", data: createComment({ authorId: "user-2" }) }]);
    await fixture.whenStable();

    const actionLabels = () => Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(".comment-actions button"),
      (button) => button.textContent?.trim(),
    );
    expect(actionLabels()).toContain("Reply");
    expect(actionLabels()).not.toContain("Delete");

    viewerIsWorkspaceAdmin.set(true);
    await fixture.whenStable();
    expect(actionLabels()).toContain("Reply");
    expect(actionLabels()).toContain("Delete");
    expect(actionLabels()).not.toContain("Edit");

    const deleteButton = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(".comment-actions button"),
    ).find((button) => button.textContent?.trim() === "Delete");
    deleteButton?.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector(".comment")).toBeNull();
    expect(api.delete).not.toHaveBeenCalled();

    // Deletion stays local until the administrator dismisses the undo toast.
    const toasts = TestBed.inject(ToastService);
    const toast = toasts.messages().find((message) => message.message === "Comment deleted")!;
    expect(toast.action?.label).toBe("Undo");
    toasts.dismiss(toast.id);
    await fixture.whenStable();
    expect(api.delete).toHaveBeenCalledWith("/comments/comment-1");
    expect(fixture.componentInstance.feedItems()).toEqual([]);
  });

  it("lets the person an agent wrote for edit, delete and reply to that comment", async () => {
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    await fixture.whenStable();
    fixture.componentInstance.feedItems.set([
      { type: "comment", data: createComment({ id: "mine", authorId: "user-1", authorKind: "agent", agentName: "Codex" }) },
      { type: "comment", data: createComment({ id: "theirs", authorId: "user-2", authorKind: "agent", agentName: "Codex" }) },
    ]);
    await fixture.whenStable();

    const actionLabels = (index: number) => Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(".comment-actions")[index]!.querySelectorAll("button"),
      (button) => button.textContent?.trim(),
    );
    expect(actionLabels(0)).toEqual(["Reply", "Edit", "Delete"]);
    expect(actionLabels(1)).toEqual(["Reply"]);
  });

  it("shows the planned start beside the due date with its working-day length", async () => {
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ startDateLocalDate: "2026-05-11", dueDateLocalDate: "2026-05-15", dueDateSlot: "anyTime", dueDateTimezone: "UTC" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector(".start-picker-wrap .due-badge")?.textContent).toContain("Start");
    expect(element.querySelector(".due-arrow")).not.toBeNull();
    // Mon 11 May to Fri 15 May 2026: five working days, as the Timeline measures the bar.
    expect(element.querySelector(".due-duration-hint")?.textContent?.trim()).toBe("5 working days");

    api.patch.mockResolvedValueOnce(createCard({ startDateLocalDate: null, dueDateLocalDate: "2026-05-15" }));
    await fixture.componentInstance.setStartDate("");
    expect(api.patch).toHaveBeenCalledWith("/cards/card-1", { startDateLocalDate: null });
  });

  it("does not submit stale removed assignee ids when assigning from card detail", async () => {
    const state = TestBed.inject(BoardState);
    state.viewerRole.set("editor");
    const fixture = createComponentFixture(CardDetailComponent);
    const members: WireBoardMemberUser[] = [
      { userId: "user-1", displayName: "Owner", avatarUrl: null, role: "editor", source: "workspace" },
      { userId: "user-2", displayName: "Ada Lovelace", avatarUrl: null, role: "editor", source: "workspace" },
    ];

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", members);
    fixture.componentRef.setInput("assigneeIds", ["removed-user", "user-1"]);
    fixture.detectChanges();

    await fixture.componentInstance.toggleAssignee("user-2");

    expect(api.put).toHaveBeenCalledWith("/cards/card-1/assignees", { userIds: ["user-1", "user-2"] });
  });

  it("reports failed card actions instead of rejecting, and keeps the drawer on a card that did not move", async () => {
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("assigneeIds", []);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const closed = vi.fn();
    component.close.subscribe(closed);
    const toasts = TestBed.inject(ToastService);
    const errors = () => toasts.messages().filter((toast) => toast.variant === "error").map((toast) => toast.message);
    api.patch.mockRejectedValue(new ApiError(500, null));
    api.post.mockImplementation((path: string) => path === "/cards/completion-warning"
      ? Promise.resolve({ blockedCardCount: 0 })
      : Promise.reject(new ApiError(403, { message: "That board is read-only." })));

    await expect(component.toggleCompletion()).resolves.toBeUndefined();
    expect(component.completionTickedCardId()).toBeNull();
    expect(component.savingCompletion()).toBe(false);

    await expect(component.duplicateCard()).resolves.toBeUndefined();
    expect(component.duplicating()).toBe(false);
    await expect(component.copyToBoard({ boardId: "board-2", listId: "list-2" })).resolves.toBeUndefined();
    await expect(component.moveToBoard({ boardId: "board-2", listId: "list-2" })).resolves.toBeUndefined();

    expect(closed).not.toHaveBeenCalled();
    expect(errors()).toEqual([
      "Couldn't mark the card complete. Try again.",
      "That board is read-only.",
      "That board is read-only.",
      "That board is read-only.",
    ]);
  });

  it("lets only workspace admins create a label from the picker, then applies it to the card", async () => {
    const created = { id: "label-new", workspaceId: "workspace-1", name: "Urgent", color: null, position: "9" } as WireCardLabel;
    api.post.mockResolvedValue(created);
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", ["label-1"]);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const component = fixture.componentInstance;

    expect(component.canCreateLabels()).toBe(false);
    await component.createLabel("Urgent");
    expect(api.post).not.toHaveBeenCalled();

    viewerIsWorkspaceAdmin.set(true);
    expect(component.canCreateLabels()).toBe(true);
    await component.createLabel("Urgent");

    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/card-labels", { name: "Urgent" });
    // Known to BoardState before the assignment echo, so that echo does not force a board resync.
    expect(TestBed.inject(BoardState).cardLabels()).toEqual([created]);
    expect(api.put).toHaveBeenCalledWith("/cards/card-1/labels", { labelIds: ["label-1", "label-new"] });
  });

  it("auto-opens a recovered card description draft and clears it after save", async () => {
    const key = "card-description:user-1:card-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "card-description",
        entityId: "card-1",
        cardId: "card-1",
        markdown: "Recovered description",
        baseMarkdown: "Saved description",
        updatedAt: new Date().toISOString(),
      },
    }));
    api.patch.mockResolvedValueOnce(createCard({ description: "Recovered description" }));

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    expect(fixture.componentInstance.editingDescription()).toBe(true);
    expect(fixture.componentInstance.editorInitialValue()).toBe("Recovered description");
    expect(fixture.nativeElement.textContent).toContain("Unsaved draft.");

    await fixture.componentInstance.onSaveDescription({ markdown: "Recovered description", attachmentIds: [] });

    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toBe("{}");
  });

  it("saves a card description as a local draft when save is pressed offline", async () => {
    // Detail is unloaded on open (default), so the card summary's description is the draft baseline.
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    canEditLive.set(false);
    await fixture.componentInstance.onSaveDescription({ markdown: "Offline description", attachmentIds: [] });

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(api.patch).not.toHaveBeenCalled();
    expect(fixture.componentInstance.editingDescription()).toBe(false);
    expect(fixture.componentInstance.recoveredDescriptionDraft()).toBe(true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("Offline description");
    expect(root.querySelector("k-draft-banner")).not.toBeNull();
    expect(root.textContent).toContain("Saved as draft. Reconnect to publish.");
    expect(store["card-description:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline description",
      baseMarkdown: "Saved description",
    }));

    canEditLive.set(true);
    fixture.detectChanges();
    root.querySelector<HTMLElement>(".description-viewer-wrap")?.click();
    expect(fixture.componentInstance.editingDescription()).toBe(true);
    expect(fixture.componentInstance.editorInitialValue()).toBe("Offline description");
  });

  it("preserves and closes an open card description editor when the card goes offline", async () => {
    // Detail is unloaded on open (default), so the card summary's description is the draft baseline.
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.componentInstance.onDescriptionDraftChange("Offline description");
    canEditLive.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.editingDescription()).toBe(false));

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(fixture.componentInstance.recoveredDescriptionDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline description");
    expect(store["card-description:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline description",
      baseMarkdown: "Saved description",
    }));
  });

  // Closing the drawer asks, and Angular then runs the route's canDeactivate guard for the URL
  // change that close causes — the card id is a path segment, so the guard fires even though the
  // board component is reused. One click must not produce two identical prompts.
  it("prompts once when closing with a dirty description, leaving nothing for the route guard to ask", () => {
    const unsavedWork = TestBed.inject(UnsavedWorkService);
    const fixture = createComponentFixture(CardDetailComponent);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.detectChanges();
    const editor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    editor.setMarkdown("Live draft");
    fixture.detectChanges();
    expect(unsavedWork.hasUnsavedWork()).toBe(true);

    fixture.componentInstance.requestClose();
    fixture.detectChanges();

    expect(confirm).toHaveBeenCalledOnce();
    // Stands in for unsavedWorkCanDeactivateGuard running on the resulting navigation.
    expect(unsavedWork.confirmNavigation()).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("keeps a live card description draft if the editor remounts", async () => {
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.detectChanges();
    const firstEditor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    firstEditor.setMarkdown("Live draft");

    viewerRole.set("observer");
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector("k-description-editor")).toBeNull();

    viewerRole.set("editor");
    fixture.detectChanges();
    const remountedEditor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    expect(fixture.componentInstance.editorInitialValue()).toBe("Live draft");
    expect(remountedEditor.markdown()).toBe("Live draft");
  });

  it("hydrates a clean open description editor when detail arrives late", async () => {
    const detail = deferred<WireCardDetail>();
    api.get.mockImplementation((path: string) =>
      path.endsWith("/github-pulls") ? Promise.resolve({ pulls: [] }) : path.endsWith("/detail")
        ? detail.promise
        : path.endsWith("/mirrors")
          ? Promise.resolve({ asSource: [], asTarget: [] })
          : Promise.resolve({ items: [], nextCursor: null }),
    );

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: null }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.detectChanges();
    const editor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    expect(editor.markdown()).toBe("");

    detail.resolve(createCardDetail({ card: createCard({ description: "Loaded description" }) }));
    await settleDetail(fixture);

    expect(fixture.componentInstance.draftDescription()).toBe("Loaded description");
    expect(fixture.componentInstance.editorInitialValue()).toBe("Loaded description");
    expect(editor.markdown()).toBe("Loaded description");
    expect(editor.isDirty()).toBe(false);
  });

  it("does not let a stale /detail response revert a realtime mutation that landed mid-fetch", async () => {
    const refreshDetail = deferred<WireCardDetail>();
    // Hold the reconnect response after the initial open has settled.
    let deferRefresh = false;
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path.endsWith("/detail")) return deferRefresh ? refreshDetail.promise : Promise.resolve(createCardDetail());
      if (path === "/workspaces/workspace-1") return Promise.resolve({ checklistTemplates: [] });
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await settleDetail(fixture);
    expect(boardStateDetail()).not.toBeNull();

    // Trigger a background refresh (as a reconnect would), which re-fetches /detail.
    deferRefresh = true;
    const coordinator = TestBed.inject(BoardState).beginCardDetailRead as ReturnType<typeof vi.fn>;
    coordinator.mockReturnValueOnce({ cancel: vi.fn(), apply: () => boardStateDetail()! });
    fixture.componentInstance.retryDetail();

    // A realtime label/assignee/etc. event lands while that refresh is in flight: BoardState records
    // the mutation (bumping the revision) and now holds the newer detail.
    const newer = createCardDetail({ card: createCard({ description: "Newer realtime body" }) });
    boardStateDetail.set(newer);
    (TestBed.inject(BoardState) as unknown as { noteCardDetailRealtimeMutation: (id: string) => void })
      .noteCardDetailRealtimeMutation("card-1");

    // The stale response (built before the realtime event) resolves — it must not be mirrored back.
    refreshDetail.resolve(createCardDetail({ card: createCard({ description: "Stale response body" }) }));
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(boardStateDetail()).toBe(newer);
    expect(boardStateDetail()?.card.description).toBe("Newer realtime body");
  });

  it("still confirms before deleting a checklist containing items", async () => {
    const fixture = createComponentFixture(CardDetailComponent);
    const checklist = createChecklistFixture({ items: [createChecklistItemFixture()] });
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), "open").mockResolvedValue(false);
    fixture.componentRef.setInput("card", createCard());

    await fixture.componentInstance.deleteChecklist(checklist);

    expect(confirm).toHaveBeenCalledWith({
      title: `Delete "${checklist.title}"?`,
      message: "Checklist items will be removed from this card.",
      danger: true,
    });
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("confirms before deleting an item that contains detail content", async () => {
    const item = createChecklistItemFixture({ description: "Do not lose this context" });
    const checklist = createChecklistFixture({ items: [item] });
    const nested = createChecklistFixture({ id: "nested-1", parentItemId: item.id });
    const fixture = createComponentFixture(CardDetailComponent);
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), "open")
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist, nested]);
    fixture.detectChanges();
    await settleDetail(fixture);
    fixture.componentRef.setInput("checklists", [checklist, nested]);
    fixture.componentInstance.openChecklistItemDetail(item);
    fixture.detectChanges();

    const deleteButton = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(".checklist-item-panel-delete");
    deleteButton?.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(api.delete).not.toHaveBeenCalled();
    expect(fixture.componentInstance.openChecklistItemId()).toBe(item.id);

    deleteButton?.click();
    await vi.waitFor(() => expect(api.delete).toHaveBeenCalledWith(
      "/cards/card-1/checklists/checklist-1/items/item-1",
    ));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.openChecklistItemId()).toBeNull();
  });

  it("persists checklist item description drafts and guards every drawer close path", async () => {
    const item = createChecklistItemFixture({ description: "Published description" });
    const checklist = createChecklistFixture({ items: [item] });
    const fixture = createComponentFixture(CardDetailComponent);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.detectChanges();
    await settleDetail(fixture);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.componentInstance.openChecklistItemDetail(item);
    fixture.detectChanges();
    fixture.componentInstance.startEditChecklistItemDescription();
    fixture.detectChanges();

    fixture.componentInstance.checklistItemDescriptionEditor()?.setMarkdown("Local item draft");
    fixture.detectChanges();

    const drafts = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(drafts["checklist-item-description:user-1:item-1"]).toEqual(expect.objectContaining({
      markdown: "Local item draft",
      baseMarkdown: "Published description",
    }));
    expect(TestBed.inject(UnsavedWorkService).hasUnsavedWork()).toBe(true);

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(".checklist-item-panel-scrim")?.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.openChecklistItemId()).toBe(item.id);

    fixture.componentInstance.onDocumentKeydown(new KeyboardEvent("keydown", { key: "Escape" }));
    fixture.detectChanges();
    expect(fixture.componentInstance.openChecklistItemId()).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.patch).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toContain("Local item draft");
  });

  it("recovers and publishes a checklist item description draft", async () => {
    const item = createChecklistItemFixture({ description: "Published description" });
    const checklist = createChecklistFixture({ items: [item] });
    const key = "checklist-item-description:user-1:item-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "checklist-item-description",
        entityId: item.id,
        cardId: "card-1",
        markdown: "Recovered item draft",
        baseMarkdown: "Published description",
        updatedAt: new Date().toISOString(),
      },
    }));
    const updated = { ...item, description: "Recovered item draft" };
    api.patch.mockResolvedValueOnce(updated);
    const fixture = createComponentFixture(CardDetailComponent);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.detectChanges();
    await settleDetail(fixture);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.componentInstance.openChecklistItemDetail(item);
    fixture.detectChanges();

    expect(fixture.componentInstance.editingChecklistItemDescription()).toBe(true);
    expect(fixture.componentInstance.checklistItemDescriptionInitialValue()).toBe("Recovered item draft");
    expect((fixture.nativeElement as HTMLElement).textContent).toContain("Unsaved draft.");

    await fixture.componentInstance.saveChecklistItemDescription({ markdown: "Recovered item draft", attachmentIds: [] });

    expect(api.patch).toHaveBeenCalledWith("/cards/card-1/checklists/checklist-1/items/item-1", {
      description: "Recovered item draft",
    });
    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toBe("{}");
    expect(fixture.componentInstance.recoveredChecklistItemDescriptionDraft()).toBe(false);
  });

  it("bulk assigns every checklist item, including completed items hidden by the filter", async () => {
    const itemA = createChecklistItemFixture({ id: "item-1", assigneeId: null });
    const itemB = createChecklistItemFixture({ id: "item-2", assigneeId: "user-2", completedAt: new Date("2026-05-21T01:00:00.000Z") });
    const checklist = createChecklistFixture({ items: [itemA, itemB] });
    const fixture = createComponentFixture(CardDetailComponent);
    const boardState = TestBed.inject(BoardState) as unknown as { updateChecklistItem: ReturnType<typeof vi.fn> };
    api.patch.mockResolvedValue({});

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.detectChanges();
    fixture.componentInstance.hideCompletedChecklistItems.set(true);
    api.patch.mockResolvedValue({
      items: [
        { ...itemA, assigneeId: "user-3" },
        { ...itemB, assigneeId: "user-3" },
      ],
    });

    await fixture.componentInstance.bulkSetChecklistItemAssignee(checklist, "user-3");

    expect(api.patch).toHaveBeenCalledWith("/cards/card-1/checklists/checklist-1/items/bulk", { assigneeId: "user-3" });
    expect(boardState.updateChecklistItem).toHaveBeenCalledWith("card-1", "checklist-1", expect.objectContaining({ id: "item-1", assigneeId: "user-3" }));
    expect(boardState.updateChecklistItem).toHaveBeenCalledWith("card-1", "checklist-1", expect.objectContaining({ id: "item-2", assigneeId: "user-3" }));
  });

  // Clicking an assignee used to unassign them. It now opens their profile card, which carries
  // "Unassign" as an action, so a tap meant to see who someone is can no longer remove them. The
  // original guard here (one tooltip per assignee, never the avatar's and a wrapper's stacked) still
  // applies, so it is kept alongside the new click contract.
  it("opens the assignee's profile with an unassign action instead of unassigning on click", () => {
    const assignee = {
      userId: "user-2",
      displayName: "Ada Lovelace",
      avatarUrl: null,
      role: "editor" as const,
      source: "workspace" as const,
    };
    const fixture = createComponentFixture(CardDetailComponent);
    const profileCards = TestBed.inject(UserProfileCardService);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("assigneeIds", [assignee.userId]);
    fixture.componentRef.setInput("members", [assignee]);
    fixture.componentRef.setInput("checklists", []);
    fixture.detectChanges();

    const wrapper = fixture.nativeElement.querySelector(".member-avatar") as HTMLElement;
    expect(wrapper.tagName).toBe("SPAN");
    const avatar = wrapper.querySelector("k-avatar") as HTMLElement;
    const member = fixture.debugElement.query(By.css(".member-avatar"));
    const tooltips = [member, ...member.queryAll(By.directive(TooltipDirective))]
      .filter((element) => element.providerTokens.includes(TooltipDirective))
      .map((element) => element.injector.get(TooltipDirective).kTooltip())
      .filter(Boolean);
    expect(tooltips).toEqual(["Ada Lovelace"]);

    avatar.click();
    fixture.detectChanges();

    expect(api.put).not.toHaveBeenCalled();
    const request = profileCards.current();
    expect(request?.userId).toBe("user-2");
    expect(request?.anchor).toBe(avatar);
    expect(request?.actions?.map((action) => action.label)).toEqual(["Unassign"]);
    profileCards.close();
  });

  it("replaces and removes realtime activity feed items by id", async () => {
    const fixture = createComponentFixture(CardActivityComponent);

    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalledTimes(1));

    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity() },
    });
    socket.trigger("card:feedItem:updated", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity({ coalescedCount: 3 }) },
    });

    expect(fixture.componentInstance.feedItems()).toHaveLength(1);
    const [item] = fixture.componentInstance.feedItems();
    expect(item?.type).toBe("activity");
    if (item?.type !== "activity") throw new Error("Expected activity feed item");
    expect(item.data.coalescedCount).toBe(3);

    socket.trigger("card:feedItem:deleted", {
      boardId: "board-1",
      cardId: "card-1",
      type: "activity",
      itemId: "activity-1",
    });

    expect(fixture.componentInstance.feedItems()).toEqual([]);
  });

  it("keeps card-created activity before same-timestamp automation activity", async () => {
    const fixture = createComponentFixture(CardActivityComponent);

    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalledTimes(1));

    const createdAt = new Date("2026-05-21T00:00:00.000Z");
    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity({ id: "activity-labels", actorKind: "system", actorName: "Kanera", action: "labels:set", createdAt }) },
    });
    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity({ id: "activity-created", action: "created", createdAt }) },
    });

    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-created", "activity-labels"]);
  });

  it("hides comment reaction controls for observer viewers", async () => {
    viewerRole.set("observer");

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", false);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalledTimes(1));

    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: {
        type: "comment",
        data: createComment({
          reactions: [{
            type: "thumbs_up",
            count: 1,
            userIds: ["user-3"],
            users: [{ id: "user-3", displayName: "Grace Hopper", avatarUrl: null }],
          }],
        }),
      },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.canViewReactions()).toBe(false);
    expect(fixture.componentInstance.canReact(createComment())).toBe(false);
    expect(fixture.nativeElement.querySelector(".reaction-chip")).toBeNull();
    expect(fixture.nativeElement.querySelector(".reaction-add")).toBeNull();
  });

});
