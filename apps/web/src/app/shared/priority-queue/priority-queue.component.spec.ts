import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import type { WorkCard, WorkPrioritiesResponse, WorkPriorityItem } from "@kanera/shared/dto";
import { beforeEach, describe, expect, it } from "vitest";
import type { PriorityAddableCard } from "./priority-add-cards";
import { PriorityQueueComponent, type PriorityDatesMoved, type PriorityReorder } from "./priority-queue.component";

function card(id: string, title: string): WorkCard {
  return {
    id,
    number: 1,
    key: `DEV-${id.slice(-1)}`,
    organisationKey: "0123456789ABCDEF",
    boardId: "30000000-0000-4000-8000-000000000001",
    workspaceId: "20000000-0000-4000-8000-000000000001",
    listId: "50000000-0000-4000-8000-000000000001",
    title,
    position: "1000.0000000000",
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
  };
}

function entry(id: string, rank: number, visible: boolean): WorkPriorityItem {
  return {
    id,
    position: `${rank * 1000}.0000000000`,
    rank,
    card: visible ? card(`40000000-0000-4000-8000-00000000000${rank}`, `Ranked ${rank}`) : null,
    context: visible
      ? { boardName: "Roadmap", boardIcon: null, boardIconColor: null, listName: "Doing", listIcon: null, listColor: null, workspaceName: "Delivery", labels: [] }
      : null,
  };
}

/** Ranks 1, 2, 3 with #2 redacted — the manager's view of somebody else's cross-workspace queue. */
const queue: WorkPrioritiesResponse = {
  targetUserId: "60000000-0000-4000-8000-000000000002",
  items: [entry("p1", 1, true), entry("p2", 2, false), entry("p3", 3, true)],
  totalCount: 3,
  hiddenCount: 1,
  canReorder: true,
  reorderableWorkspaceIds: ["20000000-0000-4000-8000-000000000001"],
};

/** A candidate for the Add card picker. Due date and key are what the rows now render. */
function addable(
  id: string,
  title: string,
  where: { boardId: string; boardName: string; listId: string; listName: string },
  due: { dueDateLocalDate?: string | null; dueDateSlot?: null } = {},
): PriorityAddableCard {
  return {
    id,
    title,
    key: `DEV-${id}`,
    boardIcon: null,
    boardIconColor: null,
    listIcon: null,
    listColor: null,
    dueDateLocalDate: due.dueDateLocalDate ?? null,
    dueDateSlot: null,
    dueDateTimezone: "UTC",
    ...where,
  };
}

/** Only the container ids, indices and release point are read, so a minimal stand-in is honest. */
function drop(
  previousIndex: number,
  currentIndex: number,
  options: { releasedInside?: boolean } = {},
): CdkDragDrop<unknown[]> {
  const container = { id: "up-next", element: { nativeElement: document.createElement("div") } };
  return {
    previousContainer: container,
    container,
    previousIndex,
    currentIndex,
    isPointerOverContainer: options.releasedInside ?? true,
  } as unknown as CdkDragDrop<unknown[]>;
}

function setup(overrides: Partial<WorkPrioritiesResponse> = {}) {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
  const fixture = TestBed.createComponent(PriorityQueueComponent);
  fixture.componentRef.setInput("priorities", { ...queue, ...overrides });
  fixture.componentRef.setInput("canDrag", true);
  fixture.detectChanges();
  return fixture;
}

describe("PriorityQueueComponent", () => {
  beforeEach(() => TestBed.resetTestingModule());

  it("reorders a drop with the anchor for where the pointer released it", () => {
    const fixture = setup();
    const emitted: PriorityReorder[] = [];
    fixture.componentInstance.reordered.subscribe((event) => emitted.push(event));

    // Move #3 to the very top: the head needs no anchor row at all.
    fixture.componentInstance.onDrop(drop(2, 0));
    expect(emitted[0]).toEqual({ priorityId: "p3", afterId: null });

    // Move #1 to the end. With #1 lifted out the remaining list is [p2(hidden), p3], so index 2 is
    // past the last row and needs no anchor either.
    fixture.componentInstance.onDrop(drop(0, 2));
    expect(emitted[1]).toEqual({ priorityId: "p1", beforeId: null });
  });

  it("never anchors on a redacted entry, since the server refuses a blind anchor", () => {
    const fixture = setup();
    const emitted: PriorityReorder[] = [];
    fixture.componentInstance.reordered.subscribe((event) => emitted.push(event));

    // Dropping #1 at index 1 lands it directly below the placeholder. Anchoring `after` the
    // placeholder would be rejected, so it anchors `before` the next visible entry instead.
    fixture.componentInstance.onDrop(drop(0, 1));
    expect(emitted[0]).toEqual({ priorityId: "p1", beforeId: "p3" });
  });

  it("steps a row up or down with the same anchor frame a drop uses", () => {
    const fixture = setup();
    const emitted: PriorityReorder[] = [];
    fixture.componentInstance.reordered.subscribe((event) => emitted.push(event));

    // #3 one step up crosses the redacted row's slot; the anchor resolves to the visible #1.
    fixture.componentInstance.moveBy(queue.items[2]!, -1);
    expect(emitted[0]).toEqual({ priorityId: "p3", afterId: "p1" });

    // The first row cannot go higher: clamped, so nothing is emitted.
    fixture.componentInstance.moveBy(queue.items[0]!, -1);
    expect(emitted).toHaveLength(1);

    fixture.componentInstance.moveBy(queue.items[0]!, 1);
    expect(emitted[1]).toEqual({ priorityId: "p1", beforeId: "p3" });
  });

  it("removes via the row tool and via dragging a row out of the surface", () => {
    const fixture = setup();
    const removed: { priorityId: string }[] = [];
    const reordered: PriorityReorder[] = [];
    fixture.componentInstance.removed.subscribe((event) => removed.push(event));
    fixture.componentInstance.reordered.subscribe((event) => reordered.push(event));

    const host = fixture.nativeElement as HTMLElement;
    host.querySelector<HTMLButtonElement>(".row-remove")?.click();
    expect(removed).toEqual([{ priorityId: "p1" }]);

    // A row released outside the surface is the same removal, not a reorder — even when CDK reports
    // an in-list index shift from where the pointer last hovered.
    fixture.componentInstance.onDrop(drop(2, 0, { releasedInside: false }));
    expect(removed).toEqual([{ priorityId: "p1" }, { priorityId: "p3" }]);
    expect(reordered).toEqual([]);
  });

  describe("with a multi-row selection", () => {
    const five: WorkPrioritiesResponse = {
      ...queue,
      items: [1, 2, 3, 4, 5].map((rank) => entry(`p${rank}`, rank, true)),
      totalCount: 5,
      hiddenCount: 0,
    };

    function selectable() {
      const fixture = setup(five);
      fixture.componentRef.setInput("multiSelect", true);
      fixture.detectChanges();
      const component = fixture.componentInstance;
      const click = (id: string, init: MouseEventInit) => {
        const row = component.rows().find((candidate) => candidate.entry.id === id)!;
        component.onRowMainClick(row, row.card!, new MouseEvent("click", init));
      };
      const steps: PriorityReorder[][] = [];
      const single: PriorityReorder[] = [];
      component.reorderedMany.subscribe((event) => steps.push(event));
      component.reordered.subscribe((event) => single.push(event));
      return { fixture, component, click, steps, single };
    }


    it("moves the selection to the top in queue order, each step anchored on the last", () => {
      const { component, click, steps, single } = selectable();
      click("p4", { ctrlKey: true });
      click("p2", { ctrlKey: true });

      component.moveToTop(five.items[3]!);
      expect(steps).toEqual([[{ priorityId: "p2", afterId: null }, { priorityId: "p4", afterId: "p2" }]]);

      // An unselected row still moves on its own.
      component.moveToTop(five.items[4]!);
      expect(single).toEqual([{ priorityId: "p5", afterId: null }]);
      // Already heading the queue: nothing to do.
      expect(component.isAtTop(five.items[0]!)).toBe(true);
    });

    it("drops a dragged selection as one block, skipping slots its own rows occupy", () => {
      const { component, click, steps } = selectable();
      click("p2", { ctrlKey: true });
      click("p4", { ctrlKey: true });

      // Dragging p2: CDK counts [p1, p3, p4, p5]. Slot 3 is before p5.
      component.onDrop(drop(1, 3));
      // Slot 2 is p4's own place, which travels with the drag, so it lands before p5 too.
      component.onDrop(drop(1, 2));
      const block = [{ priorityId: "p2", afterId: "p3" }, { priorityId: "p4", afterId: "p2" }];
      expect(steps).toEqual([block, block]);

      // Released outside: the whole selection leaves the queue.
      const removed: string[] = [];
      component.removed.subscribe((event) => removed.push(event.priorityId));
      component.onDrop(drop(1, 0, { releasedInside: false }));
      expect(removed).toEqual(["p2", "p4"]);
      expect(component.selection()).toEqual([]);
    });
  });




  /**
   * A run of redacted entries renders as one row, so rendered indices stop matching queue indices.
   * The failure this guards: a drop or step resolving against the wrong entry, sending the server an
   * anchor that lands the card a few places away from where it was released.
   */
  describe("with a run of locked entries", () => {
    const run = {
      items: [entry("p1", 1, true), entry("p2", 2, false), entry("p3", 3, false), entry("p4", 4, false), entry("p5", 5, true)],
      totalCount: 5,
      hiddenCount: 3,
    };


    it("maps drops and steps across the collapsed row back to queue anchors", () => {
      const fixture = setup(run);
      const emitted: PriorityReorder[] = [];
      fixture.componentInstance.reordered.subscribe((event) => emitted.push(event));

      // #5 dropped between #1 and the locked row: above the whole run.
      fixture.componentInstance.onDrop(drop(2, 1));
      expect(emitted.at(-1)).toEqual({ priorityId: "p5", afterId: "p1" });
      // #1 dropped between the locked row and #5: below the whole run.
      fixture.componentInstance.onDrop(drop(0, 1));
      expect(emitted.at(-1)).toEqual({ priorityId: "p1", beforeId: "p5" });
      // One step passes the whole run, never splitting it.
      fixture.componentInstance.moveBy(run.items[0]!, 1);
      expect(emitted.at(-1)).toEqual({ priorityId: "p1", beforeId: "p5" });
      fixture.componentInstance.moveBy(run.items[4]!, -1);
      expect(emitted.at(-1)).toEqual({ priorityId: "p5", afterId: "p1" });
    });

  });

  it("is read-only when the viewer may not curate this queue", () => {
    const fixture = setup({ canReorder: false });
    expect(fixture.componentInstance.canReorder()).toBe(false);
    expect(fixture.componentInstance.isDraggable(queue.items[0]!)).toBe(false);
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector(".row-tools")).toBeNull();
  });

  it("refuses to drag rows from workspaces the viewer may not curate", () => {
    const fixture = setup({ reorderableWorkspaceIds: [] });
    expect(fixture.componentInstance.isDraggable(queue.items[0]!)).toBe(false);
  });




  it("accepts an eligible board tile dropped in, anchored where it landed", () => {
    const fixture = setup();
    fixture.componentRef.setInput("acceptExternalCardDrops", true);
    const tile = {
      kind: "card",
      card: card("70000000-0000-4000-8000-000000000001", "Dragged in"),
    };
    fixture.componentRef.setInput("addableCards", [
      addable(tile.card.id, tile.card.title, { boardId: tile.card.boardId, boardName: "Roadmap", listId: "l1", listName: "Doing" }),
    ]);
    fixture.detectChanges();

    const added: object[] = [];
    fixture.componentInstance.added.subscribe((event) => added.push(event));

    // Cross-container drop at index 1: directly below rank #1, so it anchors after p1.
    const foreign = { id: "dl-list-1", element: { nativeElement: document.createElement("div") } };
    const container = { id: "up-next-drop", element: { nativeElement: document.createElement("div") } };
    fixture.componentInstance.onDrop({
      previousContainer: foreign,
      container,
      previousIndex: 0,
      currentIndex: 1,
      item: { data: tile },
    } as never);
    expect(added).toEqual([{ cardId: tile.card.id, dropped: true, afterId: "p1" }]);

    // A tile the server would reject (not in the addable set) may not even enter.
    const ineligible = { data: { kind: "card", card: card("70000000-0000-4000-8000-000000000002", "Not yours") } };
    expect(fixture.componentInstance.canEnterFromBoard(ineligible as never)).toBe(false);
    expect(fixture.componentInstance.canEnterFromBoard({ data: tile } as never)).toBe(true);
  });


  it("opens the card actions menu on right-click, but only for rows the viewer may edit", () => {
    const fixture = setup();
    const rows = fixture.componentInstance.rows();
    const editableCard = rows[0]!.card!;
    fixture.componentRef.setInput("editableCardIds", new Set([editableCard.id]));

    const contextEvent = (x: number, y: number) =>
      ({ clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} }) as unknown as MouseEvent;

    // Editable row: the menu anchors at the cursor.
    fixture.componentInstance.onRowContextMenu(rows[0]!, contextEvent(40, 60));
    expect(fixture.componentInstance.actionsMenu()[0]?.card.id).toBe(editableCard.id);
    expect(fixture.componentInstance.actionsMenu()[0]?.point).toEqual({ x: 40, y: 60 });
    fixture.componentInstance.closeActionsMenu();
    expect(fixture.componentInstance.actionsMenu()).toEqual([]);

    // A redacted row has no card to act on; a visible-but-uneditable row keeps the browser menu
    // rather than opening one whose every action the server would refuse.
    fixture.componentInstance.onRowContextMenu(rows[1]!, contextEvent(0, 0));
    expect(fixture.componentInstance.actionsMenu()).toEqual([]);
    fixture.componentInstance.onRowContextMenu(rows[2]!, contextEvent(0, 0));
    expect(fixture.componentInstance.actionsMenu()).toEqual([]);
  });

  // The drawer and Home read a queue response that carries no board role, so they have nothing to

  // The stack dismisses the open menu from a capture-phase contextmenu listener, before the row
  // handler that opens the next one. Both land in one tick, so the view must be keyed by the
  // opening — a reused instance is left unregistered and `visibility: hidden`.
  it("rebuilds the actions menu view on every right-click, including the same row twice", async () => {
    const fixture = setup();
    const rows = fixture.componentInstance.rows();
    fixture.componentRef.setInput("editableCardIds", new Set(rows.flatMap((row) => (row.card ? [row.card.id] : []))));
    const contextEvent = () =>
      ({ clientX: 10, clientY: 10, preventDefault() {}, stopPropagation() {} }) as unknown as MouseEvent;

    fixture.componentInstance.onRowContextMenu(rows[0]!, contextEvent());
    const first = fixture.componentInstance.actionsMenu()[0]!.token;

    fixture.componentInstance.onRowContextMenu(rows[2]!, contextEvent());
    expect(fixture.componentInstance.actionsMenu()[0]!.token).not.toBe(first);

    const second = fixture.componentInstance.actionsMenu()[0]!.token;
    fixture.componentInstance.onRowContextMenu(rows[2]!, contextEvent());
    expect(fixture.componentInstance.actionsMenu()[0]!.token).not.toBe(second);
  });


  it("truncates to visibleLimit as a prefix, keeping drop indices and ranks honest", () => {
    const fixture = setup();
    fixture.componentRef.setInput("visibleLimit", 2);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll(".panel-row")).toHaveLength(2);
    // "1 more" — the block must say what it is not showing, or #1–#2 reads as the whole queue.
    expect(host.querySelector(".panel-more")?.textContent).toContain("1 more");

    // Anchors are still computed over the full queue, so a step down off the visible tail lands
    // exactly where the untruncated surface would put it.
    const emitted: PriorityReorder[] = [];
    fixture.componentInstance.reordered.subscribe((event) => emitted.push(event));
    fixture.componentInstance.moveBy(queue.items[0]!, 1);
    expect(emitted[0]).toEqual({ priorityId: "p1", beforeId: "p3" });
  });

  // Also the regression test for the injector: `k-card-labels` injects the *root* display service,
  // not the route-scoped BoardMenuCoordinator, which the shell drawer cannot provide. Every existing
  // case in this file has label-free fixtures, so `@if` never instantiates the chips and none of
  // them would have caught a NullInjectorError here.
  it("renders the server-resolved labels a row carries, capped with an overflow chip", () => {
    const labelled = entry("p1", 1, true);
    labelled.context!.labels = [
      { id: "l1", name: "Bug", color: "rose" },
      { id: "l2", name: "Backend", color: null },
      { id: "l3", name: "Chore", color: "teal" },
      { id: "l4", name: "Spillover", color: "blue" },
    ];
    const fixture = setup({ items: [labelled, entry("p3", 2, true)] });
    const host = fixture.nativeElement as HTMLElement;

    const chips = [...host.querySelectorAll<HTMLElement>(".row-labels .label-chip")];
    expect(chips.slice(0, 3).map((chip) => chip.textContent?.trim())).toEqual(["Bug", "Backend", "Chore"]);
    // Capped at three named chips; the rest are summarised rather than pushing the trail off the row.
    expect(chips.at(-1)?.classList.contains("is-overflow")).toBe(true);
    expect(chips.at(-1)?.textContent?.trim()).toBe("+1");

    // `.row-main` is a <button>, so the chips must stay presentational — an interactive chip renders
    // role="button" and would be interactive content nested inside it.
    expect(host.querySelector(".row-labels .label-chip[role=\"button\"]")).toBeNull();

    // A row without labels renders no bar at all, rather than an empty box under the trail.
    expect(host.querySelectorAll(".row-labels")).toHaveLength(1);
    // Its own row under the board › list line, never inside it: sharing that line is what clipped a
    // chip down to a sliver.
    expect(host.querySelector(".row-context .row-labels")).toBeNull();
    expect(host.querySelector(".row-main > .row-labels")).not.toBeNull();
  });

  // "Which list" is the queued card's state, and the row's whole reason for a second line. It has to
  // arrive from the server's `context` — Home mounts this component with no work catalog to resolve a



  /**
   * The focus layout's banner offers to move every late card at once. Failure modes: offering it for
   * a single late card (the now card's Move date covers that), counting a done card as late, or
   * rescheduling cards that were not late.
   */
  it("offers the overdue banner only when most of the queue is late, and reschedules just those cards", () => {
    const late = (rank: number, overrides: Partial<WorkCard> = {}): WorkPriorityItem => {
      const item = entry(`p${rank}`, rank, true);
      return { ...item, card: { ...item.card!, dueDateLocalDate: "2026-01-05", dueDateSlot: "anyTime", dueDateTimezone: "UTC", ...overrides } as WorkCard };
    };
    const fixture = setup({ items: [late(1), entry("p2", 2, true), late(3, { completedAt: new Date("2026-07-01T00:00:00.000Z") })], totalCount: 3, hiddenCount: 0 });
    fixture.componentRef.setInput("layout", "focus");
    fixture.componentRef.setInput("canMoveDates", true);
    fixture.componentRef.setInput("dueReferenceTime", Date.parse("2026-08-01T12:00:00.000Z"));
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    // One open card late (the done one carries no pressure): no banner.
    expect(host.querySelector(".panel-row.is-now")).not.toBeNull();
    expect(fixture.componentInstance.showOverdueBanner()).toBe(false);

    fixture.componentRef.setInput("priorities", { ...queue, items: [late(1), late(2), entry("p3", 3, true)], totalCount: 3, hiddenCount: 0 });
    fixture.detectChanges();
    expect(host.querySelector(".overdue-banner")?.textContent).toContain("2 of 3 queued cards are overdue.");

    const emitted: PriorityDatesMoved[] = [];
    fixture.componentInstance.datesMoved.subscribe((event) => emitted.push(event));
    fixture.componentInstance.onDatePicked(fixture.componentInstance.overdueCards(), { value: "2026-08-10", slot: "anyTime" });
    expect(emitted[0]?.cards.map((card) => card.id)).toEqual([entry("p1", 1, true).card!.id, entry("p2", 2, true).card!.id]);
    expect(emitted[0]).toMatchObject({ dueDateLocalDate: "2026-08-10", dueDateSlot: "anyTime" });
  });
});
