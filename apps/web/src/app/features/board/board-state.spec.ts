import { TestBed } from "@angular/core/testing";
import { SERVER_EVENTS, compactCardSummary, expandCardSummary } from "@kanera/shared/events";
import type { CardAttachmentRow, WireBoardMemberUser, WireCard, WireCardChecklist, WireCardDetail, WireCardLabel, WireCardSummary, WireComment, WireCustomField, WireList, WireSeparator } from "@kanera/shared/events";
import type { Board, Card, CardCustomFieldValue, CardLabel, List } from "@kanera/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineBoardSnapshot } from "../../core/offline/offline-cache.service";
import { SocketService, type AppSocket } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { BoardSocketBridge } from "./board-socket-bridge";
import { BoardState, type AnyCard } from "./board-state";

class SocketStub {
  connected = true;
  readonly emit = vi.fn((event: string, ...args: unknown[]) => {
    if (event === "board:join") {
      const ack = args[1];
      if (typeof ack === "function") {
        (ack as (ok: boolean) => void)(true);
      }
    }
    return this;
  });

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

function createBoard(overrides: Partial<Board> = {}): Board {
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

function createList(overrides: Partial<List> = {}): WireList {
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

function createCard(overrides: Partial<Card> = {}): WireCard {
  return {
    id: "card-1",
    workspaceId: "workspace-1",
    number: 1,
    key: "PROJ-1",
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

function createSeparator(overrides: Partial<WireSeparator> = {}): WireSeparator {
  return {
    id: "separator-1",
    boardId: "board-1",
    listId: "list-1",
    title: "Lane break",
    color: null,
    position: "1500.0000000000",
    createdById: "user-1",
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  } as WireSeparator;
}

function createCardSummary(overrides: Partial<WireCardSummary> = {}): WireCardSummary {
  return {
    id: "card-1",
    workspaceId: "workspace-1",
    number: 1,
    key: "PROJ-1",
    listId: "list-1",
    boardId: "board-1",
    title: "Ship realtime tests",
    position: "1000.0000000000",
    dueDateLocalDate: null,
    startDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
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

function createComment(overrides: Partial<WireComment> = {}): WireComment {
  return {
    id: "comment-1",
    cardId: "card-1",
    authorId: "user-1",
    authorKind: "user",
    apiKeyId: null,
    apiKeyName: null,
    agentName: null,
    body: "Looks good.",
    editedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    authorName: "Ada Lovelace",
    authorAvatarUrl: null,
    reactions: [],
    ...overrides,
  };
}

function createChecklist(overrides: Partial<WireCardChecklist> = {}): WireCardChecklist {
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
    fileName: "brief.pdf",
    mimeType: "application/pdf",
    byteSize: 1200,
    url: "/files/brief.pdf",
    thumbnailUrl: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    uploadedById: "user-1",
    uploadedByName: "Ada Lovelace",
    uploadedByAvatarUrl: null,
    source: "attachment",
    commentId: null,
    ...overrides,
  };
}

function createCardLabel(overrides: Partial<CardLabel> = {}): WireCardLabel {
  return {
    id: "label-1",
    workspaceId: "workspace-1",
    name: "Blocked",
    color: "rose",
    position: "1000.0000000000",
    archivedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function createMember(overrides: Partial<WireBoardMemberUser> = {}): WireBoardMemberUser {
  return {
    userId: "user-1",
    displayName: "Ada Lovelace",
    avatarUrl: null,
    role: "editor",
    source: "workspace",
    ...overrides,
  };
}

function createCustomField(overrides: Partial<WireCustomField> = {}): WireCustomField {
  return {
    id: "field-1",
    workspaceId: "workspace-1",
    name: "Owner",
    icon: "forms",
    type: "user",
    allowMultiple: false,
    position: "1000.0000000000",
    showOnCard: true,
    archivedAt: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    options: [],
    ...overrides,
  };
}

function createCustomFieldValue(overrides: Partial<CardCustomFieldValue> = {}): CardCustomFieldValue {
  return {
    cardId: "card-1",
    fieldId: "field-1",
    valueText: null,
    valueNumber: null,
    valueCheckbox: null,
    valueDate: null,
    valueUrl: null,
    valueOptionIds: null,
    valueUserIds: null,
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

function expectCardStateInvariants(state: BoardState) {
  const cards = state.cards();
  expect(state.cardsById().size).toBe(cards.length);

  for (const card of cards) {
    expect(state.cardById(card.id)).toBe(card);
    expect(state.hasCard(card.id)).toBe(true);
    if ("attachmentCount" in card) {
      expect(state.attachmentCountForCard(card.id)).toBe(card.attachmentCount);
    }
  }

  for (const list of state.lists()) {
    const expected = cards
      .filter((card) => card.listId === list.id && !card.archivedAt)
      .sort((a, b) => Number(a.position) - Number(b.position));
    expect(state.cardsForList(list.id)).toEqual(expected);
  }
}

describe("card summary wire compaction", () => {

  it("preserves non-default values through a round trip", () => {
    const populated = createCardSummary({
      dueDateLocalDate: "2026-06-10",
      dueDateSlot: "morning",
      completedAt: new Date("2026-05-21T10:00:00.000Z"),
      coverUrl: "/media/cover.png",
      coverImageWidth: 1200,
      coverImageHeight: 600,
      coverImageColor: "#123456",
      hasDescription: true,
      commentCount: 3,
      checklistTotalCount: 2,
      labelIds: ["label-1"],
      assigneeIds: ["user-1"],
      customFieldValues: [createCustomFieldValue()],
    });

    expect(expandCardSummary(compactCardSummary(populated))).toEqual(populated);
  });
});

describe("BoardState realtime regressions", () => {
  let state: BoardState;
  let bridge: BoardSocketBridge;
  let workspaceService: { cacheLists: ReturnType<typeof vi.fn>; registerBoards: ReturnType<typeof vi.fn> };
  let releaseRoom: ReturnType<typeof vi.fn>;
  let sockets: { joinBoard: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    workspaceService = { cacheLists: vi.fn(), registerBoards: vi.fn() };
    releaseRoom = vi.fn();
    sockets = { joinBoard: vi.fn(() => releaseRoom) };

    TestBed.configureTestingModule({
      providers: [
        BoardState,
        BoardSocketBridge,
        { provide: WorkspaceService, useValue: workspaceService },
        { provide: SocketService, useValue: sockets },
      ],
    });

    state = TestBed.inject(BoardState);
    bridge = TestBed.inject(BoardSocketBridge);
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCard()],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
  });

  // Force exact publication/read ordering; these interleavings cannot be timed reliably with
  // concurrent HTTP alone. The E2E revision test separately exercises the real outbox processes.
  it("hydrates an initial stale response and replays newer checklist events without double-counting", () => {
    state.cards.set([createCardSummary({ checklistTotalCount: 0, checklistDoneCount: 0 })]);
    const socket = new SocketStub();
    bridge.attach(socket.asSocket(), "board-1");
    const read = state.beginCardDetailRead("card-1");
    const checklist = createChecklist();
    socket.trigger(SERVER_EVENTS.CARD_CHECKLIST_CREATED, { boardId: "board-1", cardId: "card-1", checklist, detailRevision: "12" });
    const result = read.apply(createCardDetail({ revision: "10", checklists: [] }));
    expect(result.checklists).toEqual([checklist]);
    expect(result.revision).toBe("12");
    expect(state.cardById("card-1")).toMatchObject({ checklistTotalCount: checklist.items.length });
  });

  it("keeps a response that already includes a racing publication instead of replaying its older payload", () => {
    const socket = new SocketStub();
    bridge.attach(socket.asSocket(), "board-1");
    const read = state.beginCardDetailRead("card-1");
    socket.trigger(SERVER_EVENTS.CARD_UPDATED, { boardId: "board-1", card: createCard({ title: "Intermediate" }), detailRevision: "11" });
    const result = read.apply(createCardDetail({ revision: "12", card: createCard({ title: "Latest" }) }));
    expect(result.card.title).toBe("Latest");
  });

  it("applies a response below the cached revision, so a restored server never pins stale data", () => {
    state.setCardDetail(createCardDetail({ revision: "20", card: createCard({ title: "Current" }) }));
    const read = state.beginCardDetailRead("card-1");
    expect(read.apply(createCardDetail({ revision: "19", card: createCard({ title: "Restored" }) })).card.title).toBe("Restored");
  });

  it("uses each card's own revision for a rebalance racing two detail reads", () => {
    state.cards.set([createCard(), createCard({ id: "card-2" })]);
    const socket = new SocketStub();
    bridge.attach(socket.asSocket(), "board-1");
    const first = state.beginCardDetailRead("card-1");
    const second = state.beginCardDetailRead("card-2");
    socket.trigger(SERVER_EVENTS.CARD_REBALANCED, {
      boardId: "board-1",
      listId: "list-1",
      positions: [{ id: "card-1", position: "100" }, { id: "card-2", position: "200" }],
      detailRevisions: { "card-1": "2", "card-2": "200" },
    });
    expect(first.apply(createCardDetail({ revision: "3", card: createCard({ position: "300" }) })).card.position).toBe("300");
    expect(second.apply(createCardDetail({ revision: "199", card: createCard({ id: "card-2", position: "0" }) })).card.position).toBe("200");
    expect(state.cardById("card-1")?.position).toBe("300");
  });

  it("keeps every separator in a lane when the supplied card set is filtered", () => {
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [
        createCard({ id: "card-a", position: "1000.0000000000" }),
        createCard({ id: "card-b", position: "4000.0000000000" }),
      ],
      separators: [
        createSeparator({ id: "separator-a", position: "2000.0000000000" }),
        createSeparator({ id: "separator-b", position: "3000.0000000000" }),
      ],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });

    const itemIds = (cards: AnyCard[]) => state.itemsForList("list-1", cards)
      .map((item) => item.kind === "card" ? item.card.id : item.separator.id);

    expect(itemIds([state.cardById("card-a")!])).toEqual(["card-a", "separator-a", "separator-b"]);
    expect(itemIds([])).toEqual(["separator-a", "separator-b"]);
  });

  it("holds the board room through the ref-counted SocketService and never emits a raw leave", () => {
    const socket = new SocketStub();

    const detach = bridge.attach(socket.asSocket(), "board-1");
    expect(sockets.joinBoard).toHaveBeenCalledWith("board-1");

    detach();

    // Another watcher (My Priorities, the app shell) may still hold this room; only the shared
    // ref-count may decide to leave it.
    expect(releaseRoom).toHaveBeenCalledTimes(1);
    expect(socket.emit).not.toHaveBeenCalledWith("board:leave", "board-1");
  });

  it("leaves room membership alone when the caller manages the room", () => {
    const socket = new SocketStub();

    bridge.attach(socket.asSocket(), "board-1", { manageRoom: false })();

    expect(sockets.joinBoard).not.toHaveBeenCalled();
    expect(socket.emit).not.toHaveBeenCalledWith("board:leave", "board-1");
  });

  it("notifies after each successful board join", () => {
    const socket = new SocketStub();
    const onJoined = vi.fn();

    bridge.attach(socket.asSocket(), "board-1", { onJoined });

    expect(onJoined).toHaveBeenCalledTimes(1);

    socket.trigger("connect");

    expect(onJoined).toHaveBeenCalledTimes(2);
  });

  it("applies board role changes to the roster and the active viewer in realtime", () => {
    const socket = new SocketStub();
    const viewer = createMember({ userId: "user-1", role: "editor", source: "board" });
    const teammate = createMember({ userId: "user-2", role: "editor", source: "board" });
    state.members.set([viewer, teammate]);
    state.assignableMembers.set([viewer, teammate]);
    bridge.attach(socket.asSocket(), "board-1", { viewerUserId: "user-1" });

    const emitRoleUpdate = (boardId: string, user: WireBoardMemberUser) => socket.trigger(
      SERVER_EVENTS.BOARD_MEMBER_UPDATED,
      {
        boardId,
        member: { boardId, userId: user.userId, role: user.role, pinned: false, addedAt: new Date() },
        user,
      },
    );

    emitRoleUpdate("board-1", { ...viewer, role: "observer" });
    expect(state.viewerRole()).toBe("observer");
    expect(state.canEditRole()).toBe(false);
    expect(state.members().find((member) => member.userId === "user-1")?.role).toBe("observer");
    expect(state.assignableMembers().find((member) => member.userId === "user-1")?.role).toBe("observer");

    emitRoleUpdate("board-1", { ...viewer, role: "editor" });
    expect(state.viewerRole()).toBe("editor");
    expect(state.canEditRole()).toBe(true);

    emitRoleUpdate("board-1", { ...teammate, role: "observer" });
    expect(state.viewerRole()).toBe("editor");
    expect(state.members().find((member) => member.userId === "user-2")?.role).toBe("observer");
    expect(state.assignableMembers().find((member) => member.userId === "user-2")?.role).toBe("observer");

    emitRoleUpdate("board-2", { ...viewer, role: "observer" });
    expect(state.viewerRole()).toBe("editor");
    expect(state.members().find((member) => member.userId === "user-1")?.role).toBe("editor");
  });

  it("applies the authoritative membership fields when a board member is added", () => {
    const socket = new SocketStub();
    bridge.attach(socket.asSocket(), "board-1");
    const user = createMember({ userId: "user-2", role: "editor", source: "board" });

    socket.trigger(SERVER_EVENTS.BOARD_MEMBER_ADDED, {
      boardId: "board-1",
      member: {
        boardId: "board-1",
        userId: "user-2",
        role: "observer",
        pinned: true,
        assignedItemsOnly: true,
        addedAt: new Date(),
      },
      user,
    });

    expect(state.members()).toContainEqual(expect.objectContaining({
      userId: "user-2",
      role: "observer",
      source: "board",
      pinned: true,
      assignedItemsOnly: true,
    }));
    expect(state.assignableMembers()).toEqual(state.members());
  });

  it("clears card and checklist assignments as soon as board membership is removed", () => {
    const socket = new SocketStub();
    const removed = createMember({ userId: "user-2" });
    state.members.set([createMember({ userId: "user-1" }), removed]);
    state.assignableMembers.set([createMember({ userId: "user-1" }), removed]);
    state.setCardAssignees("card-1", ["user-1", "user-2"]);
    state.detailedCards.set(new Map([["card-1", createCardDetail({
      checklists: [createChecklist({
        items: [{
          id: "item-1", checklistId: "checklist-1", text: "Review", position: "1000.0000000000",
          description: null,
          assigneeId: "user-2", dueDateLocalDate: null, dueDateSlot: null, dueDateTimezone: null,
          completedAt: null, completedById: null, createdAt: new Date(), updatedAt: new Date(),
        }],
      })],
    })]]));
    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger(SERVER_EVENTS.BOARD_MEMBER_REMOVED, { boardId: "board-1", userId: "user-2" });

    expect(state.members().map((member) => member.userId)).toEqual(["user-1"]);
    expect(state.assignableMembers().map((member) => member.userId)).toEqual(["user-1"]);
    expect(state.assigneeIdsForCard("card-1")).toEqual(["user-1"]);
    expect(state.checklistsForCard("card-1")[0]?.items[0]?.assigneeId).toBeNull();
  });

  it("advances the card detail revision for realtime moves and rebalances", () => {
    const socket = new SocketStub();
    bridge.attach(socket.asSocket(), "board-1");
    const inactiveAt = new Date(state.cardById("card-1")!.updatedAt).getTime();

    expect(state.cardDetailRealtimeRevision("card-1")).toBe(0);
    socket.trigger(SERVER_EVENTS.CARD_MOVED, {
      boardId: "board-1",
      cardId: "card-1",
      fromListId: "list-1",
      toListId: "list-1",
      position: "2000.0000000000",
      prevPosition: "1000.0000000000",
    });
    expect(state.cardDetailRealtimeRevision("card-1")).toBe(1);
    expect(new Date(state.cardById("card-1")!.updatedAt).getTime()).toBeGreaterThan(inactiveAt);

    socket.trigger(SERVER_EVENTS.CARD_REBALANCED, {
      boardId: "board-1",
      positions: [{ id: "card-1", position: "1000.0000000000" }],
    });
    expect(state.cardDetailRealtimeRevision("card-1")).toBe(2);
  });

  it("ignores workspace membership changes for board member state", () => {
    const socket = new SocketStub();
    state.members.set([createMember({ userId: "board-user" })]);
    state.setCardAssignees("card-1", ["board-user"]);
    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger(SERVER_EVENTS.WORKSPACE_MEMBER_ADDED, {
      workspaceId: "workspace-1",
      member: {
        workspaceId: "workspace-1",
        userId: "user-2",
        role: "editor",
        displayName: "Grace Hopper",
        avatarUrl: null,
        lastOnlineAt: null,
        addedAt: new Date("2026-06-01T00:00:00.000Z"),
      },
    });

    expect(state.members().map((member) => member.userId)).toEqual(["board-user"]);

    socket.trigger(SERVER_EVENTS.WORKSPACE_MEMBER_UPDATED, {
      workspaceId: "workspace-1",
      member: {
        workspaceId: "workspace-1",
        userId: "user-2",
        role: "observer",
        addedAt: new Date("2026-06-01T00:00:00.000Z"),
      },
    });
    expect(state.members()[0]?.role).toBe("editor");

    socket.trigger(SERVER_EVENTS.WORKSPACE_MEMBER_REMOVED, { workspaceId: "workspace-1", userId: "user-2" });
    expect(state.members().map((member) => member.userId)).toEqual(["board-user"]);
    expect(state.assigneeIdsForCard("card-1")).toEqual(["board-user"]);
  });

  it("drops a deleted workspace label from every card's assignments", () => {
    const socket = new SocketStub();
    state.setCardLabels("card-1", ["label-gone", "label-kept"]);
    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger(SERVER_EVENTS.CARD_LABEL_DELETED, { workspaceId: "workspace-1", labelId: "label-gone" });

    expect(state.labelIdsForCard("card-1")).toEqual(["label-kept"]);
  });

  it("applies custom field value set and clear events to board and list card state", () => {
    const socket = new SocketStub();
    state.customFields.set([createCustomField()]);
    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger(SERVER_EVENTS.CARD_CUSTOM_FIELD_VALUE_SET, {
      boardId: "board-1",
      cardId: "card-1",
      fieldId: "field-1",
      valueText: "Realtime value",
    });

    expect(state.customFieldValuesForCard("card-1").get("field-1")?.valueText).toBe("Realtime value");

    socket.trigger(SERVER_EVENTS.CARD_CUSTOM_FIELD_VALUE_CLEARED, {
      boardId: "board-1",
      cardId: "card-1",
      fieldId: "field-1",
    });

    expect(state.customFieldValuesForCard("card-1").has("field-1")).toBe(false);
  });

  it("preserves present card details and prunes stale details when hydrating summaries", () => {
    const checklist = createChecklist();
    state.setCardDetail(createCardDetail({ checklists: [checklist] }));
    state.setCardDetail(createCardDetail({
      card: createCard({ id: "card-stale", position: "2000.0000000000" }),
      checklists: [createChecklist({ id: "checklist-stale", cardId: "card-stale" })],
    }));

    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary({ id: "card-1", checklistTotalCount: 1 })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });

    expect(state.checklistsForCard("card-1")).toEqual([checklist]);
    expect(state.detailForCard("card-stale")).toBeNull();
  });

  it("keeps an open card's attachments when a reconnect re-hydrates summaries", () => {
    // Regression: the summary payload from /boards/:id/open carries only an attachment
    // count, never the rows. A reconnect/desync refresh re-runs hydrate while a card
    // detail can be open, and previously blanked cardAttachments wholesale — making the
    // open card's attachments vanish until /cards/:id/detail refetched (forced by a
    // manual close/reopen). Rows for cards whose detail we retain must survive.
    const attachment = createAttachment();
    state.setCardDetail(createCardDetail({ attachments: [attachment] }));
    state.setCardDetail(createCardDetail({
      card: createCard({ id: "card-stale", position: "2000.0000000000" }),
      attachments: [createAttachment({ id: "attachment-stale", cardId: "card-stale" })],
    }));

    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      // card-1 keeps its loaded detail; card-stale is gone from the payload.
      cards: [createCardSummary({ id: "card-1", attachmentCount: 1 })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });

    expect(state.attachmentsForCard("card-1")).toEqual([attachment]);
    expect(state.attachmentCountForCard("card-1")).toBe(1);
    // The pruned card's detail and its orphaned attachment rows are dropped.
    expect(state.detailForCard("card-stale")).toBeNull();
    expect(state.attachmentsForCard("card-stale")).toEqual([]);
  });

  it("keeps an open card's hidden custom field values when a reconnect re-hydrates summaries", () => {
    // The board-open payload inlines only showOnCard field values. A reconnect re-hydrate
    // must not drop an open card detail's non-showOnCard values (loaded via setCardDetail)
    // or they blank until /cards/:id/detail refetches.
    const shownValue = createCustomFieldValue({ fieldId: "field-shown", valueText: "shown" });
    const hiddenValue = createCustomFieldValue({ fieldId: "field-hidden", valueText: "hidden" });
    state.setCardDetail(createCardDetail({ customFieldValues: [shownValue, hiddenValue] }));

    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      // Summary re-hydrate carries only the showOnCard value for the still-present card.
      cards: [createCardSummary({ id: "card-1", customFieldValues: [shownValue] })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
      customFieldValuesComplete: false,
    });

    const values = state.customFieldValuesForCard("card-1");
    expect(values.get("field-shown")?.valueText).toBe("shown");
    expect(values.get("field-hidden")?.valueText).toBe("hidden");
  });

  it("funnels card rebalance, delete, and attachment count mutations through BoardState", () => {
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [
        createCardSummary({ id: "card-a", position: "1000.0000000000", attachmentCount: 1 }),
        createCardSummary({ id: "card-b", position: "2000.0000000000", attachmentCount: 0 }),
      ],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    expectCardStateInvariants(state);

    state.rebalanceCards([
      { id: "card-a", position: "3000.0000000000" },
      { id: "card-hidden", position: "3500.0000000000" },
      { id: "card-b", position: "4000.0000000000" },
    ]);
    expect(state.cardById("card-a")?.position).toBe("3000.0000000000");
    expect(state.cardById("card-b")?.position).toBe("4000.0000000000");
    expect(state.hasCard("card-hidden")).toBe(false);
    expectCardStateInvariants(state);

    state.incrementAttachmentCount("card-a");
    expect(state.attachmentCountForCard("card-a")).toBe(2);
    expectCardStateInvariants(state);

    state.decrementAttachmentCount("card-a");
    state.decrementAttachmentCount("card-a");
    state.decrementAttachmentCount("card-a");
    expect(state.attachmentCountForCard("card-a")).toBe(0);
    expectCardStateInvariants(state);

    state.removeCard("card-b");
    expect(state.hasCard("card-b")).toBe(false);
    expect(state.cards().map((card) => card.id)).toEqual(["card-a"]);
    expectCardStateInvariants(state);
  });

  it("resolves rendered-slice boundary drops against hidden cards in the full list", () => {
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: Array.from({ length: 75 }, (_, i) =>
        createCardSummary({
          id: `card-${i}`,
          position: `${(i + 1) * 1000}.0000000000`,
        }),
      ),
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });

    const position = state.positionForCardDrop("card-0", "list-1", undefined, "card-29");

    expect(Number(position)).toBeGreaterThan(30000);
    expect(Number(position)).toBeLessThan(31000);
  });

  it("keeps completed cards in list cards when they are in active state", () => {
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [
        createCardSummary({ id: "card-open", position: "2000.0000000000" }),
        createCardSummary({ id: "card-completed", position: "1000.0000000000", completedAt: new Date("2026-05-21T10:00:00.000Z") }),
      ],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });

    expect(state.cardsForList("list-1").map((card) => card.id)).toEqual(["card-completed", "card-open"]);
  });

  it("requests a resync when a board event references missing local state", () => {
    const socket = new SocketStub();
    socket.connected = false;
    const onDesync = vi.fn();

    bridge.attach(socket.asSocket(), "board-1", { onDesync });

    socket.trigger("card:moved", {
      boardId: "board-1",
      cardId: "missing-card",
      fromListId: "list-1",
      toListId: "list-1",
      position: "2000.0000000000",
      prevPosition: "1000.0000000000",
    });

    expect(onDesync).toHaveBeenCalledTimes(1);
    expect(state.cards().map((card) => card.id)).toEqual(["card-1"]);
  });

  it("does not desync a detail-only state for assignment or mention activity on another card", () => {
    const socket = new SocketStub();
    socket.connected = false;
    const onDesync = vi.fn();

    bridge.attach(socket.asSocket(), "board-1", { onDesync, partialCardId: "card-1" });

    socket.trigger(SERVER_EVENTS.CARD_ASSIGNEES_SET, {
      boardId: "board-1",
      cardId: "card-2",
      assigneeIds: ["user-1"],
    });
    socket.trigger(SERVER_EVENTS.COMMENT_CREATED, {
      boardId: "board-1",
      cardId: "card-2",
      comment: createComment({ id: "comment-2", cardId: "card-2" }),
    });
    // Assigned-items-only viewers also receive this before the notification when another card is
    // assigned to them; it belongs to the parent collection, not the already-open detail.
    socket.trigger(SERVER_EVENTS.CARD_VISIBILITY_GRANTED, {
      boardId: "board-1",
      cardId: "card-2",
    });

    expect(onDesync).not.toHaveBeenCalled();
    expect(state.cards().map((card) => card.id)).toEqual(["card-1"]);
    expect(state.commentCounts().size).toBe(0);
  });

  it("still desyncs a detail-only state when the open card is revoked", () => {
    const socket = new SocketStub();
    socket.connected = false;
    const onDesync = vi.fn();

    bridge.attach(socket.asSocket(), "board-1", { onDesync, partialCardId: "card-1" });
    socket.trigger(SERVER_EVENTS.CARD_VISIBILITY_REVOKED, {
      boardId: "board-1",
      cardId: "card-1",
    });

    expect(onDesync).toHaveBeenCalledTimes(1);
    expect(state.cards()).toEqual([]);
  });

  it("applies card rebalance and delete socket events through board state", () => {
    const socket = new SocketStub();
    socket.connected = false;
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [
        createCardSummary({ id: "card-a", position: "1000.0000000000" }),
        createCardSummary({ id: "card-b", position: "2000.0000000000" }),
      ],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger("card:rebalanced", {
      boardId: "board-1",
      positions: [
        { id: "card-a", position: "3000.0000000000" },
        { id: "card-b", position: "4000.0000000000" },
      ],
    });
    expect(state.cardById("card-a")?.position).toBe("3000.0000000000");
    expect(state.cardById("card-b")?.position).toBe("4000.0000000000");

    socket.trigger("card:deleted", { boardId: "board-1", cardId: "card-b" });

    expect(state.hasCard("card-b")).toBe(false);
    expect(state.cards().map((card) => card.id)).toEqual(["card-a"]);
  });

  it("ignores list events from a different workspace", () => {
    const socket = new SocketStub();
    socket.connected = false;

    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger("list:created", {
      workspaceId: "workspace-2",
      list: createList({ id: "list-2", workspaceId: "workspace-2", name: "Elsewhere" }),
    });

    expect(state.lists().map((list) => list.id)).toEqual(["list-1"]);

    socket.trigger("list:created", {
      workspaceId: "workspace-1",
      list: createList({ id: "list-2", name: "Review" }),
    });

    expect(state.lists().map((list) => list.id)).toEqual(["list-1", "list-2"]);
  });

  it("ignores label events from a different workspace", () => {
    const socket = new SocketStub();
    socket.connected = false;

    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger("cardLabel:created", {
      workspaceId: "workspace-2",
      cardLabel: createCardLabel({ id: "label-2", workspaceId: "workspace-2", name: "Foreign" }),
    });

    expect(state.cardLabels()).toEqual([]);

    socket.trigger("cardLabel:created", {
      workspaceId: "workspace-1",
      cardLabel: createCardLabel({ id: "label-2", name: "Ready" }),
    });

    expect(state.cardLabels().map((label) => label.id)).toEqual(["label-2"]);
  });

  it("does not double-count duplicate comment create or delete events", () => {
    const socket = new SocketStub();
    socket.connected = false;
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary({ commentCount: 1 })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    const comment = createComment({ id: "comment-2" });
    socket.trigger("comment:created", { boardId: "board-1", cardId: "card-1", comment });
    socket.trigger("comment:created", { boardId: "board-1", cardId: "card-1", comment });

    expect(state.commentCountForCard("card-1")).toBe(2);

    socket.trigger("comment:deleted", { boardId: "board-1", cardId: "card-1", commentId: "comment-2" });
    socket.trigger("comment:deleted", { boardId: "board-1", cardId: "card-1", commentId: "comment-2" });

    expect(state.commentCountForCard("card-1")).toBe(1);
  });

  it("does not double-count duplicate attachment create or delete events", () => {
    const socket = new SocketStub();
    socket.connected = false;
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary()],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    const attachment = createAttachment();
    socket.trigger("card:attachment:created", { boardId: "board-1", cardId: "card-1", attachment });
    socket.trigger("card:attachment:created", { boardId: "board-1", cardId: "card-1", attachment });

    expect(state.attachmentsForCard("card-1").map((row) => row.id)).toEqual(["attachment-1"]);
    expect(state.attachmentCountForCard("card-1")).toBe(1);

    socket.trigger("card:attachment:deleted", { boardId: "board-1", cardId: "card-1", attachmentId: "attachment-1" });
    socket.trigger("card:attachment:deleted", { boardId: "board-1", cardId: "card-1", attachmentId: "attachment-1" });

    expect(state.attachmentsForCard("card-1")).toEqual([]);
    expect(state.attachmentCountForCard("card-1")).toBe(0);
  });

  // The uploader applies its own response as well as the realtime echo, so a missed socket event
  // can't hide a finished upload. Either arrival order must count once, and a delete that beats
  // the slow upload response must not be undone by it.
  it("counts an upload once whichever of its response and realtime echo lands first", () => {
    const socket = new SocketStub();
    socket.connected = false;
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary()],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    const attachment = createAttachment();
    state.applyAttachmentCreated(attachment, "upload");
    socket.trigger("card:attachment:created", { boardId: "board-1", cardId: "card-1", attachment });
    expect(state.attachmentsForCard("card-1").map((row) => row.id)).toEqual(["attachment-1"]);
    expect(state.attachmentCountForCard("card-1")).toBe(1);

    const second = createAttachment({ id: "attachment-2" });
    socket.trigger("card:attachment:created", { boardId: "board-1", cardId: "card-1", attachment: second });
    state.applyAttachmentCreated(second, "upload");
    expect(state.attachmentsForCard("card-1").map((row) => row.id)).toEqual(["attachment-1", "attachment-2"]);
    expect(state.attachmentCountForCard("card-1")).toBe(2);

    socket.trigger("card:attachment:deleted", { boardId: "board-1", cardId: "card-1", attachmentId: "attachment-2" });
    state.applyAttachmentCreated(second, "upload");
    expect(state.attachmentsForCard("card-1").map((row) => row.id)).toEqual(["attachment-1"]);
    expect(state.attachmentCountForCard("card-1")).toBe(1);
  });

  it("updates checklist progress counts from item realtime events", () => {
    const socket = new SocketStub();
    socket.connected = false;
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary({ checklistDoneCount: 1, checklistTotalCount: 2 })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    const createdItem = {
      id: "item-3",
      checklistId: "checklist-1",
      text: "Ship it",
      position: "3000.0000000000",
      completedAt: null,
      completedById: null,
      createdAt: new Date("2026-05-21T00:00:00.000Z"),
      updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    };

    socket.trigger("card:checklistItem:created", { boardId: "board-1", cardId: "card-1", cardTitle: "Card 1", listId: "list-1", checklistId: "checklist-1", checklistParentItemId: null, item: createdItem });
    expect(state.cards()[0]).toMatchObject({ checklistDoneCount: 1, checklistTotalCount: 3 });

    socket.trigger("card:checklistItem:updated", {
      boardId: "board-1",
      cardId: "card-1",
      cardTitle: "Card 1",
      listId: "list-1",
      checklistId: "checklist-1",
      checklistParentItemId: null,
      prevCompletedAt: null,
      item: { ...createdItem, completedAt: new Date("2026-05-21T01:00:00.000Z"), completedById: "user-1" },
    });
    expect(state.cards()[0]).toMatchObject({ checklistDoneCount: 2, checklistTotalCount: 3 });

    socket.trigger("card:checklistItem:deleted", { boardId: "board-1", cardId: "card-1", checklistId: "checklist-1", checklistParentItemId: null, itemId: "item-3", completedAt: new Date("2026-05-21T01:00:00.000Z") });
    expect(state.cards()[0]).toMatchObject({ checklistDoneCount: 1, checklistTotalCount: 2 });
  });

  it("removes a deleted checklist's items from the progress badge without cached card detail", () => {
    const socket = new SocketStub();
    socket.connected = false;
    // The card was never opened in this tab: no checklist detail is cached, so the only source for
    // the subtraction is the counts carried by the deletion event itself.
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary({ checklistDoneCount: 1, checklistTotalCount: 3 })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger("card:checklist:deleted", { boardId: "board-1", cardId: "card-1", checklistId: "checklist-1", checklistParentItemId: null, itemCount: 3, completedItemCount: 1 });
    expect(state.cards()[0]).toMatchObject({ checklistDoneCount: 0, checklistTotalCount: 0 });
  });

  it("ignores a deleted nested checklist's counts for the card progress badge", () => {
    const socket = new SocketStub();
    socket.connected = false;
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary({ checklistDoneCount: 1, checklistTotalCount: 3 })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    socket.trigger("card:checklist:deleted", { boardId: "board-1", cardId: "card-1", checklistId: "nested-1", checklistParentItemId: "item-1", itemCount: 2, completedItemCount: 2 });
    expect(state.cards()[0]).toMatchObject({ checklistDoneCount: 1, checklistTotalCount: 3 });
  });

  // The badge-drift bug: when the card detail isn't cached locally, the client can't look up the
  // containing checklist's parentItemId, so it must trust the event's checklistParentItemId to tell
  // nested sub-items (excluded from the badge) from top-level items (counted). Without setCardDetail
  // here, the old cache-defaulting logic wrongly counted the nested item.
  it("uses checklistParentItemId to keep nested item events off the badge when the card detail is not cached", () => {
    const socket = new SocketStub();
    socket.connected = false;
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards: [createCardSummary({ checklistDoneCount: 1, checklistTotalCount: 2 })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    bridge.attach(socket.asSocket(), "board-1");

    const nestedItem = {
      id: "nested-item-1",
      checklistId: "nested-1",
      text: "Nested step",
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
    };

    // Nested item (checklistParentItemId set): must not touch the top-level badge.
    socket.trigger(SERVER_EVENTS.CARD_CHECKLIST_ITEM_CREATED, { boardId: "board-1", cardId: "card-1", cardTitle: "Card 1", listId: "list-1", checklistId: "nested-1", checklistParentItemId: "item-1", item: nestedItem });
    socket.trigger(SERVER_EVENTS.CARD_CHECKLIST_ITEM_UPDATED, {
      boardId: "board-1",
      cardId: "card-1",
      cardTitle: "Card 1",
      listId: "list-1",
      checklistId: "nested-1",
      checklistParentItemId: "item-1",
      prevCompletedAt: null,
      item: { ...nestedItem, completedAt: new Date("2026-05-21T01:00:00.000Z") },
    });
    socket.trigger(SERVER_EVENTS.CARD_CHECKLIST_ITEM_DELETED, { boardId: "board-1", cardId: "card-1", checklistId: "nested-1", checklistParentItemId: "item-1", itemId: "nested-item-1", completedAt: new Date("2026-05-21T01:00:00.000Z") });
    expect(state.cards()[0]).toMatchObject({ checklistDoneCount: 1, checklistTotalCount: 2 });

    // Top-level item (checklistParentItemId null): still counted even with no cached detail.
    socket.trigger(SERVER_EVENTS.CARD_CHECKLIST_ITEM_CREATED, { boardId: "board-1", cardId: "card-1", cardTitle: "Card 1", listId: "list-1", checklistId: "checklist-1", checklistParentItemId: null, item: { ...nestedItem, id: "top-item-1", checklistId: "checklist-1" } });
    expect(state.cards()[0]).toMatchObject({ checklistDoneCount: 1, checklistTotalCount: 3 });
  });

});

// Regression coverage for the "created card vanishes, re-added, then duplicated" bug: a stale
// open-board refresh (its GET snapshot predating the create) must not blind-replace away a
// server-confirmed card the client already added. See BoardState.recentlyAddedCardAt.
describe("BoardState recent-card retention across a stale hydrate", () => {
  let state: BoardState;

  const rehydrate = (cards: WireCardSummary[]) =>
    state.hydrate({
      board: createBoard(),
      lists: [createList()],
      cards,
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        BoardState,
        { provide: WorkspaceService, useValue: { cacheLists: vi.fn(), registerBoards: vi.fn(), listsForBoard: vi.fn(() => []) } },
      ],
    });
    state = TestBed.inject(BoardState);
    rehydrate([createCardSummary({ id: "card-1" })]);
  });

  it("keeps a just-added card that a stale refresh payload omits, with its side-state", () => {
    state.addCard(createCardSummary({ id: "card-2", title: "New card" }));
    state.setCardAssignees("card-2", ["user-9"]);
    state.commentCounts.update((counts) => new Map(counts).set("card-2", 4));

    // Refresh whose snapshot predates the create: no card-2 in the payload.
    rehydrate([createCardSummary({ id: "card-1" })]);

    expect(state.hasCard("card-2")).toBe(true);
    expect(state.cardsForList("list-1").map((c) => c.id)).toContain("card-2");
    expect(state.cardAssignees().filter((a) => a.cardId === "card-2").map((a) => a.userId)).toEqual(["user-9"]);
    expect(state.commentCounts().get("card-2")).toBe(4);
  });

  it("stops retaining once the server payload includes the card", () => {
    state.addCard(createCardSummary({ id: "card-2" }));
    // Server caught up: payload now contains card-2, which clears tracking.
    rehydrate([createCardSummary({ id: "card-1" }), createCardSummary({ id: "card-2" })]);
    expect(state.hasCard("card-2")).toBe(true);

    // A later refresh that omits card-2 now reflects a real deletion elsewhere, so it drops.
    rehydrate([createCardSummary({ id: "card-1" })]);
    expect(state.hasCard("card-2")).toBe(false);
  });

  it("stops retaining a card removed locally", () => {
    state.addCard(createCardSummary({ id: "card-2" }));
    state.removeCard("card-2");
    rehydrate([createCardSummary({ id: "card-1" })]);
    expect(state.hasCard("card-2")).toBe(false);
  });

  it("does not resurrect a card archived locally into a filtered (non-archived) payload", () => {
    state.addCard(createCardSummary({ id: "card-2" }));
    // Archive lands via a card update; the archived axis is a legitimate reason to omit it.
    state.updateCard(createCardSummary({ id: "card-2", archivedAt: new Date("2026-05-22T00:00:00.000Z") }));
    rehydrate([createCardSummary({ id: "card-1" })]);
    expect(state.hasCard("card-2")).toBe(false);
  });

  it("flushes retention when hydrating a different board", () => {
    state.addCard(createCardSummary({ id: "card-2" }));
    state.hydrate({
      board: createBoard({ id: "board-2" }),
      lists: [createList()],
      cards: [createCardSummary({ id: "card-9", boardId: "board-2" })],
      customFields: [],
      cardLabels: [],
      members: [],
      viewerRole: "editor",
    });
    expect(state.hasCard("card-2")).toBe(false);
  });

  it("preserves field completeness and treats legacy snapshots as incomplete", () => {
    state.customFieldValuesComplete.set(false);
    const snapshot = { ...state.snapshot(), boardId: "board-1", cachedAt: "2026-05-21T00:00:00.000Z" } as OfflineBoardSnapshot;
    expect(snapshot.customFieldValuesComplete).toBe(false);
    state.restoreSnapshot(snapshot);
    expect(state.customFieldValuesComplete()).toBe(false);
    state.restoreSnapshot({ ...snapshot, customFieldValuesComplete: true });
    expect(state.customFieldValuesComplete()).toBe(true);
    const legacy = { ...snapshot };
    delete legacy.customFieldValuesComplete;
    state.restoreSnapshot(legacy);
    expect(state.customFieldValuesComplete()).toBe(false);
  });

  it("retains a recent card when restoring an older offline snapshot", () => {
    const snapshot = { ...state.snapshot(), boardId: "board-1", cachedAt: "2026-05-21T00:00:00.000Z" } as OfflineBoardSnapshot;
    state.addCard(createCardSummary({ id: "card-2" }));
    state.restoreSnapshot(snapshot);
    expect(state.hasCard("card-2")).toBe(true);
  });

  it("advances cardMutationSeq on local card mutations so a racing refresh can re-converge", () => {
    const before = state.cardMutationSeq();
    state.addCard(createCardSummary({ id: "card-2" }));
    expect(state.cardMutationSeq()).toBeGreaterThan(before);
  });

  it("advances cardMutationSeq when a rebalance moves a known card, so a stale hydrate re-converges", () => {
    const before = state.cardMutationSeq();
    // A rebalance is emitted just before its paired card:moved; without the bump a refresh whose
    // GET predates it could overwrite the new sibling positions with no follow-up refetch.
    state.rebalanceCards([{ id: "card-1", position: "500.0000000000" }]);
    expect(state.cards().find((c) => c.id === "card-1")?.position).toBe("500.0000000000");
    expect(state.cardMutationSeq()).toBeGreaterThan(before);
  });

  it("recomputes loaded summary and detail keys from immutable card numbers", () => {
    const detailCard = createCard({ id: "card-1", number: 42, key: "OLD-42" });
    state.setCardDetail({
      card: detailCard,
      customFieldValues: [],
      labelIds: [],
      assigneeIds: [],
      attachments: [],
      checklists: [],
      appliedChecklistTemplateIds: [],
      linkedNotes: [],
      relations: [],
      hiddenBlockerCount: 0,
    });

    state.updateCardKeyPrefix("NEW");

    expect(state.cardById("card-1")?.key).toBe("NEW-42");
    expect(state.detailForCard("card-1")?.card.key).toBe("NEW-42");
  });
});
