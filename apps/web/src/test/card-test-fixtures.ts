import type { CardAttachmentRow } from "@kanera/shared/dto";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { ActivityFeedEvent, WireAgentRun, WireCard, WireCardDetail, WireCardLabel, WireChecklistTemplate, WireComment } from "@kanera/shared/events";
import { afterEach, beforeEach, vi } from "vitest";
import { ApiClient } from "../app/core/api/api.client";
import type { AuthUser } from "../app/core/auth/auth.service";
import { AuthService } from "../app/core/auth/auth.service";
import { STORAGE_KEYS } from "../app/core/browser/browser-contracts";
import { NotificationsService } from "../app/core/notifications/notifications.service";
import { OfflineCacheService } from "../app/core/offline/offline-cache.service";
import { PresenceService } from "../app/core/realtime/presence.service";
import { SocketStub } from "./socket-stub";
import { SocketService } from "../app/core/realtime/socket.service";
import { WorkspaceService } from "../app/core/workspace/workspace.service";
import { BoardState } from "../app/features/board/board-state";
import { CardDetailPersistence } from "../app/features/board/card-detail-persistence.service";
import { ImageLightboxService } from "../app/features/board/image-lightbox.service";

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

export function createCard(overrides: Partial<WireCard> = {}): WireCard {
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
    recurrence: null,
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

export function createComment(overrides: Partial<WireComment> = {}): WireComment {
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

export function createActivity(overrides: Partial<ActivityFeedEvent> = {}): ActivityFeedEvent {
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

export function createCardDetail(overrides: Partial<WireCardDetail> = {}): WireCardDetail {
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

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

export function useCardTestBed() {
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

  beforeEach(() => {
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

    TestBed.configureTestingModule({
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
            agentRunsForCard: vi.fn((): WireAgentRun[] => []),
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
    });
  });

  afterEach(() => {
    localStorage.removeItem(STORAGE_KEYS.COLLAPSED_CHECKLISTS);
    localStorage.removeItem(STORAGE_KEYS.EDITOR_DRAFTS);
    vi.useRealTimers();
    document.querySelectorAll(".cdk-overlay-container").forEach((el) => el.remove());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  return () => ({ api, offlineCache, notifications, socket, socketService, viewerRole, viewerIsWorkspaceAdmin, canEditLive, boardStateDetail });
}
