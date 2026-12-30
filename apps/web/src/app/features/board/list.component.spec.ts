import { createComponentFixture, type HtmlComponentFixture } from "../../../test/component-fixture";
import { CdkDrag } from "@angular/cdk/drag-drop";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { provideRouter } from "@angular/router";
import type { WireCardSummary } from "@kanera/shared/events";
import type { List } from "@kanera/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { BoardState, type BoardLaneItem } from "./board-state";
import { BoardMenuCoordinator } from "./board-menu-coordinator.service";
import { ListComponent } from "./list.component";

function laneCardIds(items: BoardLaneItem[]): string[] {
  return items.map((item) => (item.kind === "card" ? item.card.id : item.separator.id));
}

function summaryCard(id: string): WireCardSummary {
  return {
    id,
    workspaceId: "workspace-1",
    organisationKey: "0123456789ABCDEF",
    number: 1,
    key: "WORK-1",
    listId: "list-1",
    boardId: "board-1",
    title: `Card ${id}`,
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
  };
}

function list(overrides: Partial<List> = {}): List {
  return {
    id: "list-1",
    workspaceId: "workspace-1",
    name: "Done",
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

describe("ListComponent", () => {
  let api: {
    patch: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    createCard: ReturnType<typeof vi.fn>;
    sockets: { online: ReturnType<typeof signal<boolean>> };
  };
  let notifications: { watchCreatedCardLocally: ReturnType<typeof vi.fn> };
  const checklistExpanded = signal(false);
  let closeCardChecklists: ReturnType<typeof vi.fn>;
  let fixture: HtmlComponentFixture<ListComponent>;

  beforeEach(async () => {
    const post = vi.fn((_path: string, _body: unknown) => Promise.resolve({}));
    api = {
      patch: vi.fn(() => Promise.resolve({})),
      post,
      createCard: vi.fn((path: string, body: unknown) => post(path, body)),
      sockets: { online: signal(true) },
    };
    notifications = { watchCreatedCardLocally: vi.fn() };
    checklistExpanded.set(false);
    closeCardChecklists = vi.fn(() => checklistExpanded.set(false));

    await TestBed.configureTestingModule({
      imports: [ListComponent],
      providers: [
        provideZonelessChangeDetection(),
        BoardMenuCoordinator,
        provideRouter([]),
        { provide: ApiClient, useValue: api },
        { provide: NotificationsService, useValue: { ...notifications, isWatchingCard: () => false, reminderFor: () => null, isWatchingBoard: () => false, cardUnreadCount: () => 0 } },
        // Child k-card components inject these; lightweight mocks keep the list spec isolated.
        { provide: BoardState, useValue: { inProgressEnabled: signal(true), canEdit: signal(false), canEditRole: signal(false), inactiveCardsDays: signal(14), isCardChecklistExpanded: () => checklistExpanded(), checklistsForCard: () => [], liveAgentRunsForCard: () => [], closeCardChecklists } },
        { provide: WorkspaceService, useValue: { workspaceIdForBoard: () => "workspace-1" } },
      ],
    }).compileComponents();

    fixture = createComponentFixture(ListComponent);
    fixture.componentRef.setInput("list", list());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("allLists", [list(), list({ id: "list-2", name: "Todo" })]);
    fixture.componentRef.setInput("cards", []);
  });

  it("offers an in-between add only to card creators and anchors it after the hovered item", () => {
    fixture.componentRef.setInput("cards", [summaryCard("first"), summaryCard("second"), summaryCard("third")]);
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("canEditRole", true);
    fixture.componentRef.setInput("canCreateCards", true);
    fixture.detectChanges();

    const emitted: unknown[] = [];
    fixture.componentInstance.startAdd.subscribe((payload) => emitted.push(payload));
    // One strip per gap; the lane footer already covers "after the last card".
    const strips = fixture.debugElement.queryAll(By.css(".lane-insert-card"));
    expect(strips).toHaveLength(2);
    (strips[0].nativeElement as HTMLButtonElement).click();
    expect(emitted).toEqual([{ listId: "list-1", atTop: false, afterItem: { type: "card", id: "first" } }]);

    // Readers and view-only members never see the affordance.
    fixture.componentRef.setInput("canCreateCards", false);
    fixture.detectChanges();
    expect(fixture.debugElement.queryAll(By.css(".lane-insert-card"))).toHaveLength(0);
  });

  it("keeps observer-source cards read-only inside an otherwise editable consolidated list", () => {
    fixture.componentRef.setInput("cards", [summaryCard("editable"), summaryCard("observer")]);
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("canEditRole", true);
    fixture.componentRef.setInput("editableCardIds", new Set(["editable"]));
    fixture.componentRef.setInput("roleEditableCardIds", new Set(["editable"]));
    fixture.componentRef.setInput("draggableCardIds", new Set(["editable"]));
    fixture.detectChanges();

    expect(fixture.componentInstance.canEditCard("editable")).toBe(true);
    expect(fixture.componentInstance.canDragCard("editable")).toBe(true);
    expect(fixture.componentInstance.canEditCard("observer")).toBe(false);
    expect(fixture.componentInstance.canEditCardRole("observer")).toBe(false);
    expect(fixture.componentInstance.canDragCard("observer")).toBe(false);

    const drags = fixture.debugElement.queryAll(By.directive(CdkDrag));
    expect(drags.map((node) => node.injector.get(CdkDrag).disabled)).toEqual([false, true]);
  });

  it("renders every filtered card so narrowed results are not hidden behind the cap", () => {
    const cards = Array.from({ length: 75 }, (_, i) => summaryCard(`card-${i}`));
    fixture.componentRef.setInput("cards", cards);
    fixture.componentRef.setInput("filteredCardIds", new Set(cards.map((card) => card.id)));
    fixture.detectChanges();

    expect(fixture.componentInstance.renderedCards().length).toBe(75);
    expect(fixture.componentInstance.hiddenCardCount()).toBe(0);
  });

  it("selects every matching card, including cards beyond the rendered scroll slice", () => {
    const cards = Array.from({ length: 75 }, (_, i) => summaryCard(`card-${i}`));
    const matchingIds = new Set(cards.filter((_, i) => i % 2 === 0).map((card) => card.id));
    const emitted: unknown[] = [];
    fixture.componentRef.setInput("cards", cards);
    fixture.componentRef.setInput("filteredCardIds", matchingIds);
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentInstance.bulkListSelectionRequested.subscribe((event) => emitted.push(event));
    fixture.detectChanges();

    fixture.componentInstance.selectAllCards(new MouseEvent("click", { shiftKey: true }));

    expect(emitted).toEqual([{
      orderedCardIds: cards.filter((card) => matchingIds.has(card.id)).map((card) => card.id),
      mode: "add",
    }]);
  });

  it.each(["board", "global-work"])("keeps only separators touching filtered cards in %s lanes", async (surface) => {
    const cards = ["match-a", "hidden", "match-b"].map(summaryCard);
    const separator = (id: string): BoardLaneItem => ({ kind: "separator", separator: {
      id, boardId: "board-1", listId: "list-1", title: "Section", color: null,
      position: "1500", createdById: "user-1", createdAt: new Date(), updatedAt: new Date(),
    } });
    const items: BoardLaneItem[] = [
      separator("leading-empty"), separator("before-a"), { kind: "card", card: cards[0]! },
      separator("after-a"), { kind: "card", card: cards[1]! }, separator("middle-empty"),
      separator("before-b"), { kind: "card", card: cards[2]! },
      separator("after-b"), separator("trailing-empty"),
    ];
    const matches = new Set(["match-a", "match-b"]);
    // Boards filter locally; Global Work supplies cards already filtered by the API.
    fixture.componentRef.setInput("cards", surface === "board" ? cards : cards.filter(card => matches.has(card.id)));
    fixture.componentRef.setInput("items", surface === "board" ? items : items.filter(item => item.kind !== "card" || matches.has(item.card.id)));
    fixture.componentRef.setInput("filteredCardIds", surface === "board" ? matches : null);
    fixture.componentRef.setInput("hideDetachedSeparators", true);
    await fixture.whenStable();
    expect(laneCardIds(fixture.componentInstance.renderedItems())).toEqual([
      "before-a", "match-a", "after-a", "before-b", "match-b", "after-b",
    ]);
    expect(fixture.debugElement.queryAll(By.css("k-separator"))).toHaveLength(4);

    fixture.componentRef.setInput("items", [...items]);
    fixture.componentRef.setInput("cards", []);
    fixture.componentRef.setInput("filteredCardIds", null);
    await fixture.whenStable();
    expect(fixture.componentInstance.renderedItems()).toEqual([]);
    expect(fixture.debugElement.queryAll(By.css("k-separator"))).toHaveLength(0);

    fixture.componentRef.setInput("hideDetachedSeparators", false);
    fixture.componentRef.setInput("cards", cards);
    await fixture.whenStable();
    expect(laneCardIds(fixture.componentInstance.renderedItems())).toEqual(laneCardIds(items));

    fixture.componentRef.setInput("hideDetachedSeparators", true);
    await fixture.whenStable();
    const emitted: unknown[] = [];
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentInstance.cardDropped.subscribe(event => emitted.push(event));
    const container = { data: fixture.componentInstance.renderedItems() };
    fixture.componentInstance.onDrop({
      item: { data: { kind: "card", card: cards[0] } },
      previousContainer: { data: [] }, container, previousIndex: 0, currentIndex: 0,
    } as never);
    expect(emitted).toEqual([{ cardId: "match-a", toListId: "list-1", beforeItem: { type: "separator", id: "before-a" } }]);
  });

  it("allows selected cards to drag and skips selected destination anchors", async () => {
    const cards = ["card-a", "card-b", "card-c"].map(summaryCard);
    fixture.componentRef.setInput("cards", cards);
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("bulkSelectedCardIds", new Set(["card-a", "card-b", "other-lane-card"]));
    const emitted: unknown[] = [];
    fixture.componentInstance.cardDropped.subscribe((event) => emitted.push(event));
    await fixture.whenStable();
    expect(fixture.debugElement.queryAll(By.directive(CdkDrag))[0]!.injector.get(CdkDrag).disabled).toBe(false);
    const container = { data: fixture.componentInstance.renderedItems() };
    fixture.componentInstance.onDrop({
      item: { data: { kind: "card", card: cards[0] } },
      previousContainer: container, container, previousIndex: 0, currentIndex: 0,
    } as never);
    expect(emitted).toEqual([{
      cardId: "card-a", toListId: "list-1", beforeItem: { type: "card", id: "card-c" },
    }]);
  });

  it("uses the end of an empty destination for a selected group", async () => {
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("bulkSelectedCardIds", new Set(["card-a", "card-b"]));
    const emitted: unknown[] = [];
    fixture.componentInstance.cardDropped.subscribe((event) => emitted.push(event));
    await fixture.whenStable();
    fixture.componentInstance.onDrop({
      item: { data: { kind: "card", card: summaryCard("card-a") } },
      previousContainer: { data: [] }, container: { data: [] }, previousIndex: 0, currentIndex: 0,
    } as never);
    expect(emitted).toEqual([{ cardId: "card-a", toListId: "list-1", beforeItem: null }]);
  });

  it("emits the rendered-slice boundary neighbor when dropping at the visible end", () => {
    const cards = Array.from({ length: 75 }, (_, i) => summaryCard(`card-${i}`));
    const emitted: unknown[] = [];
    fixture.componentRef.setInput("cards", cards);
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentInstance.cardDropped.subscribe((event) => emitted.push(event));
    fixture.detectChanges();

    // The lane renders BoardLaneItems and emits typed anchors, so the drop event carries the
    // wrapped card item and the container holds the interleaved rendered items.
    const container = { data: fixture.componentInstance.renderedItems() };
    fixture.componentInstance.onDrop({
      item: { data: { kind: "card", card: cards[0] } },
      previousContainer: container,
      container,
      previousIndex: 0,
      currentIndex: 14,
    } as never);

    expect(emitted).toEqual([{
      cardId: "card-0",
      toListId: "list-1",
      afterItem: { type: "card", id: "card-14" },
    }]);
  });

  it("keeps the committed placeholder order while a same-list drop is handed to parent state", () => {
    const cards = ["card-a", "card-b", "card-c", "card-d"].map(summaryCard);
    const emitted: unknown[] = [];
    fixture.componentRef.setInput("cards", cards);
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentInstance.cardDropped.subscribe((event) => emitted.push(event));
    fixture.detectChanges();

    const container = { data: fixture.componentInstance.renderedItems(), id: "dl-list-1" };
    fixture.componentInstance.onDrop({
      item: { data: { kind: "card", card: cards[0] } },
      previousContainer: container,
      container,
      previousIndex: 0,
      currentIndex: 2,
    } as never);
    fixture.detectChanges();

    // The committed placeholder order is held on renderedItems() (the rendered lane), not the
    // card-only renderedCards() helper used for capping.
    expect(laneCardIds(fixture.componentInstance.renderedItems())).toEqual(["card-b", "card-c", "card-a", "card-d"]);
    expect(emitted).toEqual([{
      cardId: "card-a",
      toListId: "list-1",
      beforeItem: { type: "card", id: "card-d" },
    }]);
  });

  it("scopes moving all cards to the current board", async () => {
    api.post.mockResolvedValueOnce({ moved: 2 });

    await fixture.componentInstance.moveAllCards("list-2");

    expect(api.post).toHaveBeenCalledWith("/lists/list-1/cards/move", {
      targetListId: "list-2",
      boardId: "board-1",
      includeCards: true,
    });
  });

  it("scopes archiving all cards to the current board", async () => {
    api.patch.mockResolvedValueOnce({ archived: 2 });

    await fixture.componentInstance.archiveCards();

    expect(api.patch).toHaveBeenCalledWith("/lists/list-1/cards/archive", { boardId: "board-1" });
  });
});
