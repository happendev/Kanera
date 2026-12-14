import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { CardCustomFieldValue, CustomField } from "@kanera/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../../core/api/api.client";
import { NotificationsService } from "../../../core/notifications/notifications.service";
import { MinuteClockService } from "../../../shared/minute-clock.service";
import { ToastService } from "../../../shared/toast.service";
import { BoardMenuCoordinator } from "../board-menu-coordinator.service";
import { BoardState } from "../board-state";
import type { AnyCard, AnyList } from "./table-view.types";
import { BoardTableViewComponent } from "./board-table-view.component";

function card(id: string, position = "1000.0000000000", listId = "list-1"): AnyCard {
  return {
    id,
    boardId: "board-1",
    listId,
    title: `Card ${id}`,
    position,
    dueDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    completedAt: null,
    archivedAt: null,
    coverAttachmentId: null,
    createdById: "user-1",
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as AnyCard;
}

function list(id = "list-1", position = "1000.0000000000"): AnyList {
  return {
    id,
    workspaceId: "workspace-1",
    name: "Todo",
    icon: null,
    color: null,
    position,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as AnyList;
}

function field(overrides: Partial<CustomField> = {}): CustomField {
  return {
    id: "field-1",
    workspaceId: "workspace-1",
    name: "Client",
    icon: "forms",
    type: "text",
    allowMultiple: false,
    position: "1000.0000000000",
    showOnCard: false,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function value(cardId: string, fieldId: string, valueText: string | null): CardCustomFieldValue {
  return {
    cardId,
    fieldId,
    valueText,
    valueNumber: null,
    valueCheckbox: null,
    valueDate: null,
    valueUrl: null,
    valueOptionIds: null,
    valueUserIds: null,
    updatedAt: new Date(),
  };
}

/** Rows actually mounted, across every group the incremental render cap has reached. */
function renderedCount(component: BoardTableViewComponent): number {
  return component.runGroups().reduce((count, group) => count + group.cards.length, 0);
}

describe("BoardTableViewComponent", () => {
  const api = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    createCard: vi.fn(),
  };
  // Moves land in this map so the real BoardState.sendCardMove can see its optimistic placement.
  const movedCards = new Map<string, AnyCard>();
  const state = {
    inProgressEnabled: vi.fn(() => true),
    timelineEnabled: vi.fn(() => true),
    updateCard: vi.fn(),
    cardById: vi.fn((id: string) => movedCards.get(id) ?? card(id)),
    positionForCardDrop: vi.fn(() => "2000.0000000000"),
    moveCard: vi.fn((id: string, listId: string, position: string) => {
      movedCards.set(id, { ...(movedCards.get(id) ?? card(id)), listId, position });
    }),
    sendCardMove: vi.fn((...args: Parameters<BoardState["sendCardMove"]>) => BoardState.prototype.sendCardMove.apply(state, args)),
    setCardAssignees: vi.fn(),
    setCardLabels: vi.fn(),
    board: vi.fn(() => null),
    customFieldValuesForCard: vi.fn(() => new Map()),
    customFieldValueRevision: vi.fn(() => 0),
    upsertCustomFieldValue: vi.fn(),
    clearCustomFieldValue: vi.fn(),
  };

  /** Per-card unread counts the stubbed NotificationsService reports; reset before each test. */
  let unreadCounts: Record<string, number> = {};

  beforeEach(() => {
    localStorage.clear();
    unreadCounts = {};
    movedCards.clear();
    vi.clearAllMocks();
    api.post.mockResolvedValue({});
    api.put.mockResolvedValue({});
    api.patch.mockResolvedValue(card("card-1"));
    api.delete.mockResolvedValue({});
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        BoardMenuCoordinator,
        { provide: ApiClient, useValue: api },
        {
          provide: NotificationsService,
          useValue: { watchCreatedCardLocally: vi.fn(), cardUnreadCount: (id: string) => unreadCounts[id] ?? 0 },
        },
        { provide: BoardState, useValue: state },
      ],
    }).overrideComponent(BoardTableViewComponent, { set: { template: "" } });
  });

  function fixture(cards: AnyCard[] = [card("card-1")], fields: CustomField[] = [field()], lists: AnyList[] = [list()]) {
    const fixture = TestBed.createComponent(BoardTableViewComponent);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("cards", cards);
    fixture.componentRef.setInput("lists", lists);
    fixture.componentRef.setInput("customFields", fields);
    fixture.detectChanges();
    return fixture;
  }

  // `cards.position` is per-list, so manual sort has to order by list before position or the flat
  // grid interleaves lists by a number that only means something inside one.
  it("orders manual sort by list, then by position within the list", () => {
    const lists = [list("list-1", "2000.0000000000"), list("list-2", "1000.0000000000")];
    const cards = [
      card("a-second", "2000.0000000000", "list-1"),
      card("b-first", "1000.0000000000", "list-2"),
      card("a-first", "1000.0000000000", "list-1"),
      card("b-second", "3000.0000000000", "list-2"),
    ];
    const component = fixture(cards, [field()], lists).componentInstance;

    // list-2 sorts first because its own position is lower, even though its cards share the same
    // numeric range as list-1's.
    expect(component.rows().map((row) => row.id)).toEqual(["b-first", "b-second", "a-first", "a-second"]);
  });

  it("sorts a card whose list is missing to the end of manual sort", () => {
    const cards = [card("orphan", "0500.0000000000", "list-gone"), card("known", "9000.0000000000", "list-1")];
    const component = fixture(cards).componentInstance;

    expect(component.rows().map((row) => row.id)).toEqual(["known", "orphan"]);
  });

  it("selects every filtered row from the header checkbox, past the render cap", () => {
    const cards = Array.from({ length: 200 }, (_, index) => card(`card-${index}`, String(index).padStart(4, "0")));
    const view = fixture(cards);
    const component = view.componentInstance;
    const requests: unknown[] = [];
    component.bulkListSelectionRequested.subscribe((payload) => requests.push(payload));

    expect(renderedCount(component)).toBe(80);
    component.toggleSelectAll(new MouseEvent("click"));

    expect(requests).toEqual([{ orderedCardIds: cards.map((item) => item.id), mode: "replace" }]);
  });

  it("exports only selected cards to grid and structured formats", async () => {
    const cards = [
      { ...card("card-1"), key: "DEV-1", organisationKey: "ABCDEF0123456789" },
      { ...card("card-2", "2000.0000000000"), key: "DEV-2", organisationKey: "ABCDEF0123456789" },
    ];
    const view = fixture(cards);
    view.componentRef.setInput("bulkSelectedCardIds", new Set(["card-2"]));
    view.detectChanges();

    const blobs: Blob[] = [];
    const anchor = { click: vi.fn(), setAttribute: vi.fn(), style: {} } as unknown as HTMLAnchorElement;
    vi.spyOn(document, "createElement").mockReturnValue(anchor);
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:x";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    try {
      await view.componentInstance.exportCsv();
      await view.componentInstance.exportJson();
      const csv = await blobs[0]!.text();
      const json = JSON.parse(await blobs[1]!.text()) as { groups: Array<{ cards: unknown[] }> };

      expect(csv).toContain('"Card card-2"');
      expect(csv).not.toContain('"Card card-1"');
      expect(json.groups.flatMap((group) => group.cards)).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  describe("row drag", () => {
    const lists = [list("list-1", "1000.0000000000"), list("list-2", "2000.0000000000")];
    // Two contiguous runs, exactly how manual sort renders them: list-1 then list-2.
    const rows = () => [
      card("a1", "1000.0000000000", "list-1"),
      card("a2", "2000.0000000000", "list-1"),
      card("b1", "1000.0000000000", "list-2"),
      card("b2", "2000.0000000000", "list-2"),
    ];

    function view() {
      const component = fixture(rows(), [field()], lists).componentInstance;
      const dropped: unknown[] = [];
      component.cardDropped.subscribe((payload) => dropped.push(payload));
      return { component, dropped };
    }

    /** CDK compares containers by identity, so a same-block move must pass the very same object. */
    function drop(
      component: BoardTableViewComponent,
      cardId: string,
      to: number,
      opts: { from?: number; toGroup?: number; fromGroup?: number } = {},
    ) {
      const groups = component.runGroups();
      const container = { data: groups[opts.toGroup ?? 0]! };
      const previousContainer = opts.fromGroup === undefined ? container : { data: groups[opts.fromGroup]! };
      component.onRowDrop({
        previousIndex: opts.from ?? 0,
        currentIndex: to,
        item: { data: rows().find((row) => row.id === cardId)! },
        container,
        previousContainer,
      } as never);
    }

    it("skips selected destination rows when moving a group", () => {
      const f = fixture(rows(), [field()], lists);
      f.componentRef.setInput("bulkSelectedCardIds", new Set(["a1", "b1"]));
      const emitted: unknown[] = [];
      f.componentInstance.cardDropped.subscribe((payload) => emitted.push(payload));
      drop(f.componentInstance, "a1", 0, { fromGroup: 0, toGroup: 1 });
      expect(emitted).toEqual([{ cardId: "a1", toListId: "list-2", beforeCardId: "b2" }]);
    });

    it("reorders within a block without changing its list", () => {
      const { component, dropped } = view();

      drop(component, "a2", 0, { from: 1 });

      expect(dropped).toEqual([{ cardId: "a2", toListId: "list-1", beforeCardId: "a1" }]);
    });

    it("moves the card to the target list when dropped into another block", () => {
      const { component, dropped } = view();

      // Released over list-2's block, between b1 and b2.
      drop(component, "a1", 1, { fromGroup: 0, toGroup: 1 });

      expect(dropped).toEqual([{ cardId: "a1", toListId: "list-2", beforeCardId: "b2" }]);
    });

    it("allows sorted cross-list moves while refusing to reorder sorted rows", () => {
      const { component, dropped } = view();
      expect(component.dragEnabled()).toBe(true);

      component.setSort("title-asc");
      drop(component, "a2", 0, { from: 1 });

      expect(component.dragEnabled()).toBe(true);
      expect(dropped).toEqual([]);
      drop(component, "a2", 0, { fromGroup: 0, toGroup: 1 });
      expect(dropped).toEqual([{ cardId: "a2", toListId: "list-2", beforeCardId: null }]);
    });

    // A list is the only bucket a dropped row can be written into; an assignee bucket would have to
    // mean an assignment, which is not what dragging a row promises.
    it("refuses to drag when grouped by anything but list", () => {
      const { component, dropped } = view();

      component.setGroupBy("completion");
      drop(component, "a2", 0, { from: 1 });

      expect(component.dragEnabled()).toBe(false);
      expect(component.dragDisabledHint()).toBe("Drag to reorder works when grouped by status");
      expect(dropped).toEqual([]);
    });

  });

  describe("grouping", () => {
    const hours = field({ id: "hours", name: "Hours", type: "number" });

    function numberValue(cardId: string, valueNumber: string): CardCustomFieldValue {
      return { ...value(cardId, "hours", null), valueNumber } as CardCustomFieldValue;
    }

    /** list-1 holds a completed 10h card and an open 4h card; list-2 holds an open 5h card. */
    function billableBoard() {
      const cards = [
        { ...card("card-1", "1000.0000000000", "list-1"), completedAt: new Date() } as AnyCard,
        card("card-2", "2000.0000000000", "list-1"),
        card("card-3", "1000.0000000000", "list-2"),
      ];
      const view = fixture(cards, [hours], [list("list-1", "1000.0000000000"), list("list-2", "2000.0000000000")]);
      view.componentRef.setInput("customFieldValuesByCardAndField", new Map([
        ["card-1", new Map([["hours", numberValue("card-1", "10")]])],
        ["card-2", new Map([["hours", numberValue("card-2", "4")]])],
        ["card-3", new Map([["hours", numberValue("card-3", "5")]])],
      ]));
      view.detectChanges();
      return view;
    }

    // groupByList only enumerates live lists, so this card belongs to no bucket. Dropping rows out
    // of a table silently is worse than showing an extra block.
    it("collects a card whose list is gone instead of losing it", () => {
      const cards = [card("known", "1000.0000000000", "list-1"), card("orphan", "1000.0000000000", "list-gone")];
      const component = fixture(cards).componentInstance;

      expect(component.runGroups().map((group) => [group.name, group.cards.map((c) => c.id)]))
        .toEqual([["Todo", ["known"]], ["Ungrouped", ["orphan"]]]);
      expect(component.footerCount()).toBe(2);
    });

    // A multi-value dimension draws a card in every bucket it belongs to; every count and every
    // total still has to treat it as one card.
    it("repeats a card across buckets but counts and sums it once", () => {
      const view = billableBoard();
      const component = view.componentInstance;
      const member = (userId: string, displayName: string) => ({ userId, displayName, avatarUrl: null, role: "member" });
      view.componentRef.setInput("members", [member("user-1", "Amelia"), member("user-2", "Ben")]);
      view.componentRef.setInput("assigneesByCard", new Map([
        ["card-1", [member("user-1", "Amelia"), member("user-2", "Ben")]],
      ]));
      view.detectChanges();
      component.setGroupBy("assignee");
      component.setAggregate("hours", "sum");

      expect(component.runGroups().map((group) => [group.name, group.total]))
        .toEqual([["Amelia", 1], ["Ben", 1], ["Unassigned", 2]]);
      expect(component.footerCount()).toBe(3);
      expect(component.aggregateValue("hours")).toBe("19");
    });

  });

  it("deletes a blank text value instead of writing an empty string", async () => {
    const component = fixture().componentInstance;
    void component.editor.beginEdit(card("card-1"), "cf:field-1", "Old");
    component.editor.editDraft.set("");
    await component.editor.commitEdit();

    expect(api.delete).toHaveBeenCalledWith("/cards/card-1/custom-fields/field-1");
    expect(api.put).not.toHaveBeenCalled();
  });

  it("keeps invalid titles and URLs available for correction", async () => {
    const component = fixture([card("card-1")], [field({ type: "url" })]).componentInstance;
    await component.editor.beginEdit(card("card-1"), "title", "Original");
    component.editor.updateEditDraft("  ");
    expect(await component.editor.commitEdit()).toBe(false);
    expect(component.editor.editError()).toBe("Enter a title.");
    expect(component.editor.isEditing("card-1", "title")).toBe(true);
    expect(api.patch).not.toHaveBeenCalled();

    component.editor.cancelEdit();
    await component.editor.beginEdit(card("card-1"), "cf:field-1", "");
    component.editor.updateEditDraft("example");
    expect(await component.editor.commitEdit()).toBe(false);
    expect(component.editor.editDraft()).toBe("example");
    expect(component.editor.editError()).toContain("complete URL");
    expect(api.put).not.toHaveBeenCalled();
    component.editor.updateEditDraft("https://example.com");
    expect(component.editor.editError()).toBeNull();
    expect(await component.editor.commitEdit()).toBe(true);
    expect(api.put).toHaveBeenCalledWith("/cards/card-1/custom-fields/field-1", { valueUrl: "https://example.com" });
  });

  it("retains a failed draft, blocks switching editors, and retries it once", async () => {
    const component = fixture().componentInstance;
    api.put.mockRejectedValueOnce(new Error("offline"));
    await component.editor.beginEdit(card("card-1"), "cf:field-1", "Old");
    component.editor.updateEditDraft("New");
    await component.editor.beginEdit(card("card-1"), "title", "Title");
    expect(component.editor.isEditing("card-1", "cf:field-1")).toBe(true);
    expect(component.editor.editDraft()).toBe("New");
    expect(component.editor.editError()).toContain("Couldn’t save");
    expect(component.editor.savingEdit()).toBe(false);
    expect(await component.editor.commitEdit()).toBe(true);
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(component.editor.editingCell()).toBeNull();
  });

  it("lets Discard receive focus without retrying a failed write on blur", async () => {
    const component = fixture().componentInstance;
    await component.editor.beginEdit(card("card-1"), "title", "Original");
    component.editor.updateEditDraft("Draft");
    api.patch.mockRejectedValueOnce(new Error("offline"));
    await component.editor.commitEdit();
    const feedback = document.createElement("div");
    feedback.className = "tv-edit-feedback";
    const discard = feedback.appendChild(document.createElement("button"));
    component.editor.onEditBlur(new FocusEvent("blur", { relatedTarget: discard }));
    component.editor.cancelEdit();
    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(component.editor.editingCell()).toBeNull();
  });

  it("keeps a pending editor visible and does not pretend Escape cancels a sent write", async () => {
    let resolve!: (value: object) => void;
    api.put.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const component = fixture().componentInstance;
    await component.editor.beginEdit(card("card-1"), "cf:field-1", "Old");
    component.editor.updateEditDraft("New");
    const save = component.editor.commitEdit();
    expect(component.editor.savingEdit()).toBe(true);
    expect(component.editor.isEditing("card-1", "cf:field-1")).toBe(true);
    component.editor.cancelEdit();
    expect(component.editor.isEditing("card-1", "cf:field-1")).toBe(true);
    expect(component.editor.commitEdit()).toBe(save);
    resolve({});
    await save;
    expect(component.editor.savingEdit()).toBe(false);
    expect(component.editor.editingCell()).toBeNull();
  });

  it("allows the same value to be saved again after another user's realtime edit", async () => {
    const view = fixture();
    const component = view.componentInstance;
    await component.editor.beginEdit(card("card-1"), "cf:field-1", "Original");
    component.editor.updateEditDraft("Acme");
    await component.editor.commitEdit();
    view.componentRef.setInput("customFieldValuesByCardAndField", new Map([["card-1", new Map([["field-1", value("card-1", "field-1", "Someone else's edit")]])]]));
    await component.editor.beginEdit(card("card-1"), "cf:field-1", "Someone else's edit");
    component.editor.updateEditDraft("Acme");
    await component.editor.commitEdit();
    expect(api.put).toHaveBeenCalledTimes(2);
  });

  it("does not write an untouched draft over a realtime update", async () => {
    const view = fixture();
    const component = view.componentInstance;
    await component.editor.beginEdit(card("card-1"), "title", "Card card-1");
    view.componentRef.setInput("cards", [{ ...card("card-1"), title: "Changed remotely" }]);
    expect(await component.editor.commitEdit()).toBe(true);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("rechecks edit rights when committing and preserves the draft when access changes", async () => {
    const view = fixture();
    const component = view.componentInstance;
    await component.editor.beginEdit(card("card-1"), "title", "Original");
    component.editor.updateEditDraft("New");
    view.componentRef.setInput("editableCardIds", new Set());
    expect(await component.editor.commitEdit()).toBe(false);
    expect(api.patch).not.toHaveBeenCalled();
    expect(component.editor.editDraft()).toBe("New");
    expect(component.editor.editError()).toContain("no longer editable");
  });

  it("does not offer a custom-field editor for another workspace", async () => {
    const component = fixture([card("card-1")], [field({ workspaceId: "workspace-2" })]).componentInstance;
    expect(component.canEditColumn(card("card-1"), "cf:field-1")).toBe(false);
    await component.editor.beginEdit(card("card-1"), "cf:field-1", "");
    expect(component.editor.editingCell()).toBeNull();
  });

  describe("keyboard cell navigation", () => {
    function keyboardFixture() {
      const view = fixture([card("card-1"), card("card-2")]);
      // Match the mounted cell contract. The presentation deliberately omits collapsed/unmounted
      // cards, contains read-only columns and repeats a card in a second grouping bucket.
      const host = view.nativeElement as HTMLElement;
      host.innerHTML = `
        <div class="tv-row" data-group-key="first">
          <div class="tv-cell" data-col="title"><input class="tv-cell-input" /></div>
          <div class="tv-cell" data-col="created">Yesterday</div>
          <div class="tv-cell" data-col="status"><button class="tv-cell-trigger">Todo</button></div>
        </div>
        <div class="tv-row is-bulk-selected"><div class="tv-cell" data-col="title"><button class="tv-title-trigger">Selected</button></div></div>
        <div class="tv-row"><div class="tv-cell" data-col="title"><button class="tv-title-trigger" disabled>Observer</button></div></div>
        <div class="tv-row" data-group-key="second"><div class="tv-cell" data-col="title"><button class="tv-title-trigger">Next visible title</button></div></div>`;
      // Angular test hosts are connected to the document, as focus requires.
      return { view, component: view.componentInstance, host, input: host.querySelector("input")! };
    }
    it("edits only the chosen copy of a card repeated by grouping", async () => {
      const { component, host } = keyboardFixture();
      const event = new MouseEvent("click");
      Object.defineProperty(event, "target", { value: host.querySelector('[data-group-key="second"] button') });
      await component.editor.beginEdit(card("card-1"), "title", "Original", event);
      expect(component.editor.isEditing("card-1", "title", "first")).toBe(false);
      expect(component.editor.isEditing("card-1", "title", "second")).toBe(true);
    });
  });

  it("restores the original status and position when the optimistic status request fails", async () => {
    api.post.mockRejectedValueOnce(new Error("no access"));
    const component = fixture().componentInstance;
    const toastError = vi.spyOn(TestBed.inject(ToastService), "error");

    // The failure is reported, not left as an unhandled rejection from the status picker.
    await component.editor.setListForCard(card("card-1"), "list-2");
    expect(toastError).toHaveBeenCalledWith("Couldn't move the card. Try again.");
    expect(state.moveCard).toHaveBeenNthCalledWith(1, "card-1", "list-2", "2000.0000000000");
    // The rollback restores the card's own clock rather than re-deriving one.
    expect(state.moveCard).toHaveBeenNthCalledWith(2, "card-1", "list-1", "1000.0000000000", expect.objectContaining({ inProgressSince: null }));
  });

  it("rolls an optimistic assignee change back when the request fails", async () => {
    api.put.mockRejectedValueOnce(new Error("no access"));
    const view = fixture();
    const member = {
      userId: "user-1",
      displayName: "Dylan",
      avatarUrl: null,
      role: "member",
    };
    view.componentRef.setInput("assigneesByCard", new Map([["card-1", [member]]]));
    view.detectChanges();

    await expect(view.componentInstance.editor.toggleAssignee(card("card-1"), "user-1")).rejects.toThrow("no access");
    expect(state.setCardAssignees).toHaveBeenNthCalledWith(1, "card-1", []);
    expect(state.setCardAssignees).toHaveBeenNthCalledWith(2, "card-1", ["user-1"]);
  });

  it("uses realtime-provided custom-field inputs without writing them back", () => {
    const view = fixture();
    const next = new Map([["card-1", new Map([["field-1", value("card-1", "field-1", "Acme")]])]]);
    view.componentRef.setInput("customFieldValuesByCardAndField", next);
    view.detectChanges();

    expect(view.componentInstance.displayValue(card("card-1"), field())).toBe("Acme");
    expect(api.put).not.toHaveBeenCalled();
  });

  // Everything the sheet gains when a host renders it over rows from more than one board.
  describe("cross-board embedding", () => {
    const boards = [
      { id: "board-1", workspaceId: "workspace-1", name: "Delivery", icon: "rocket", iconColor: "blue" },
      { id: "board-2", workspaceId: "workspace-2", name: "Support", icon: null, iconColor: null },
    ];
    const workspaces = [
      { id: "workspace-1", organisationId: "org-1", name: "Acme", icon: null, accentColor: null },
      { id: "workspace-2", organisationId: "org-1", name: "Beta", icon: null, accentColor: null },
    ];

    function crossBoard() {
      const lists = [
        list("list-1", "1000.0000000000"),
        { ...list("list-2", "2000.0000000000"), workspaceId: "workspace-2", name: "Doing" } as AnyList,
      ];
      const cards = [
        card("a", "1000.0000000000", "list-1"),
        { ...card("b", "1000.0000000000", "list-2"), boardId: "board-2" } as AnyCard,
      ];
      const view = fixture(cards, [field(), field({ id: "field-2", workspaceId: "workspace-2" })], lists);
      view.componentRef.setInput("sourceBoards", boards);
      view.componentRef.setInput("sourceWorkspaces", workspaces);
      view.componentRef.setInput("sourceOrganisations", [{ id: "org-1", name: "Acme Group" }]);
      view.detectChanges();
      return view;
    }

    /**
     * Two workspaces means two vocabularies. Every workspace's fields on by default is a wall of
     * columns blank on most rows, and two fields called "Client" would share one heading.
     */

    // Lists are workspace-scoped, so the other workspace's statuses are not legal targets.
    it("scopes the status picker to the card's own workspace", () => {
      const component = crossBoard().componentInstance;

      expect(component.listsForCard(card("a")).map((item) => item.id)).toEqual(["list-1"]);
      expect(component.listsForCard({ ...card("b"), boardId: "board-2" } as AnyCard).map((item) => item.id))
        .toEqual(["list-2"]);
    });

    it("offers no statuses, rather than another workspace's, when the card's workspace has no loaded lists", () => {
      const view = crossBoard();
      view.componentRef.setInput("sourceBoards", [...boards, { id: "board-3", workspaceId: "workspace-3", name: "Ops", icon: null, iconColor: null }]);
      view.detectChanges();

      const groups = view.componentInstance.statusGroupsFor({ ...card("c"), boardId: "board-3" } as AnyCard);
      expect(groups.flatMap((group) => group.options)).toEqual([]);
    });

    it("withholds editing from rows the host did not mark editable", () => {
      const view = crossBoard();
      view.componentRef.setInput("editableCardIds", new Set(["a"]));
      view.detectChanges();

      expect(view.componentInstance.canEditCard(card("a"))).toBe(true);
      expect(view.componentInstance.canEditCard(card("b"))).toBe(false);
      // The page-wide gate still wins over a per-row grant.
      view.componentRef.setInput("canEdit", false);
      view.detectChanges();
      expect(view.componentInstance.canEditCard(card("a"))).toBe(false);
    });

  });

  it("does not read the minute clock on grouped tables without a time-in-progress summary", () => {
    const view = fixture(
      [card("a", "1000.0000000000", "list-1"), card("b", "1000.0000000000", "list-2")],
      [field()],
      [list("list-1", "1000.0000000000"), list("list-2", "2000.0000000000")],
    );
    const component = view.componentInstance;
    const clock = TestBed.inject(MinuteClockService);
    const nowSpy = vi.spyOn(clock, "now");

    component.setGroupBy("list");
    expect(component.runGroups()).toHaveLength(2);
    expect(nowSpy).not.toHaveBeenCalled();
  });
});
