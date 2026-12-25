import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WorkCatalogPerson, WorkDoneEvent, WorkPriorityQueue } from "@kanera/shared/dto";
import { expandCardSummary, type CompactCardSummary, type WireCardSummary } from "@kanera/shared/events";
import type { CdkDrag, CdkDragDrop, CdkDropList } from "@angular/cdk/drag-drop";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { CachedViewService } from "../../core/offline/cached-view.service";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { TeamOverviewComponent } from "./team-overview.component";

/**
 * The overview's per-person derivation, rendered without its template: what each section lists
 * and what the header claims. Failure modes covered here:
 * - the Up next rows are subtracted from Assigned while the inline Up next section is hidden
 *   because the queue is docked, so the panel silently drops the person's top-ranked cards;
 * - "No activity in 7 days" sits directly above a non-zero Done 7d.
 * - the Up next section stops at a head of the queue instead of listing every visible entry;
 * - a drop into the inline Up next section anchors on the wrong entry: an index past its rows
 *   must mean "after the last visible row", not the queue's end;
 * - a section accepts a card its person's queue would reject (already queued, or a queued row of
 *   someone else's section), which the server then refuses after the row has moved;
 * - a row's remove button removes a different entry, or a row offers a move or remove for a card
 *   whose workspace the viewer cannot curate for that person, which the server refuses.
 */

const USER = "60000000-0000-4000-8000-000000000001";
const BOARD = "30000000-0000-4000-8000-000000000001";
const WORKSPACE = "20000000-0000-4000-8000-000000000001";
const LIST = "50000000-0000-4000-8000-000000000001";

const person: WorkCatalogPerson = {
  userId: USER,
  organisationId: "10000000-0000-4000-8000-000000000001",
  displayName: "Priya Nair",
  avatarUrl: null,
  boardIds: [BOARD],
  guestBoardIds: [],
};

function card(n: number, overrides: Partial<CompactCardSummary> = {}): WireCardSummary {
  return expandCardSummary({
    id: `40000000-0000-4000-8000-00000000000${n}`,
    workspaceId: WORKSPACE,
    organisationKey: "0123456789ABCDEF",
    number: n,
    key: `DEV-${n}`,
    listId: LIST,
    boardId: BOARD,
    title: `Card ${n}`,
    position: `${n}000.0000000000`,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date(`2026-07-0${n}T00:00:00.000Z`),
    assigneeIds: [USER],
    ...overrides,
  } as CompactCardSummary);
}

const cards = [1, 2, 3, 4, 5].map((n) => card(n));

/** Every open card queued, in number order. */
const queue: WorkPriorityQueue = {
  target: { userId: USER, displayName: person.displayName, email: "priya@kanera.test", self: true, workspaceIds: [WORKSPACE], queueSize: 5 },
  queue: {
    targetUserId: USER,
    items: cards.map((item, index) => ({
      id: `p${index + 1}`,
      position: `${index + 1}000.0000000000`,
      rank: index + 1,
      card: item,
      context: { boardName: "Platform", boardIcon: null, boardIconColor: null, listName: "Backlog", listIcon: null, listColor: null, workspaceName: "Dev", labels: [] },
    })) as unknown as WorkPriorityQueue["queue"]["items"],
    totalCount: 5,
    hiddenCount: 0,
    canReorder: true,
    reorderableWorkspaceIds: [WORKSPACE],
  },
};

function setup() {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiClient, useValue: {} },
      // Reads never settle: these tests drive the activity feed through `events` directly.
      { provide: CachedViewService, useValue: { online: () => true, read: () => new Promise(() => undefined) } },
      { provide: CardKeyDisplayService, useValue: { showCardKeys: () => true } },
    ],
  });
  TestBed.overrideComponent(TeamOverviewComponent, { set: { template: "", imports: [] } });
  const fixture = TestBed.createComponent(TeamOverviewComponent);
  fixture.componentRef.setInput("lens", "my");
  fixture.componentRef.setInput("people", [person]);
  fixture.componentRef.setInput("cards", cards);
  fixture.componentRef.setInput("queues", [queue]);
  fixture.componentRef.setInput("focusedUserId", USER);
  fixture.detectChanges();
  return fixture;
}

describe("TeamOverviewComponent", () => {
  beforeEach(() => TestBed.resetTestingModule());

  it("lists the whole queue inline, leaving it out of Assigned only while that section is shown", () => {
    const fixture = setup();
    const overview = () => fixture.componentInstance.overviews()[0]!;
    const assignedTitles = () => overview().assigned.map((row) => row.card.title);

    // The whole queue, not a head, and none of it repeated under Assigned.
    expect(overview().upNext?.rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(assignedTitles()).toEqual([]);

    // Docked: the dock is a separate pane and the inline section is not rendered, so the panel's
    // own sections must still list the queued cards rather than dropping them.
    fixture.componentRef.setInput("upNextOpen", true);
    fixture.detectChanges();
    // A focused lane lists every card at once: nothing waits behind a "+n more".
    expect(assignedTitles()).toHaveLength(5);
    expect(overview().assignedMore).toBe(0);
  });

  it("does not claim no activity above a Done 7d credited from a hands-off completion", () => {
    const fixture = setup();
    const component = fixture.componentInstance;
    const done = card(6, { completedAt: new Date("2026-07-06T00:00:00.000Z") });
    component.events.set([{
      id: "e1",
      type: "completed",
      at: "2026-07-06T00:00:00.000Z",
      card: done,
      boardId: BOARD,
      listId: LIST,
      actorUserId: null,
      actorAvatarUserId: null,
      actorName: "Automation",
      actorAvatarUrl: null,
      agentName: null,
    } satisfies WorkDoneEvent]);
    const overview = component.overviews()[0]!;

    expect(overview.done).toBe(1);
    expect(overview.lastActiveAt).toBeNull();
    expect(component.showLastActive(overview)).toBe(false);

    // With nothing done either, "No activity in 7 days" is simply true and still shows.
    component.events.set([{
      id: "e2",
      type: "moved",
      at: "2026-07-06T00:00:00.000Z",
      card: done,
      boardId: BOARD,
      listId: LIST,
      actorUserId: null,
      actorAvatarUserId: null,
      actorName: "API",
      actorAvatarUrl: null,
      agentName: null,
      listPath: [LIST],
    } satisfies WorkDoneEvent]);
    expect(component.showLastActive(component.overviews()[0]!)).toBe(true);
  });

  it("anchors drops into the Up next section on its visible rows, and only takes cards the queue would", () => {
    const fixture = setup();
    const component = fixture.componentInstance;
    // Cards 1–3 queued; 4 and 5 assigned but not queued.
    const head = { ...queue, queue: { ...queue.queue, items: queue.queue.items.slice(0, 3), totalCount: 3 } };
    fixture.componentRef.setInput("queues", [head]);
    fixture.componentRef.setInput("queueEditable", true);
    fixture.detectChanges();
    const added = vi.fn<(event: unknown) => void>();
    const moved = vi.fn<(event: unknown) => void>();
    component.upNextAdded.subscribe(added);
    component.upNextMoved.subscribe(moved);
    const rows = component.overviews()[0]!.upNext!.rows;
    expect(component.overviews()[0]!.upNext!.editable).toBe(true);

    const list = { data: USER } as CdkDropList<string>;
    const other = { data: "someone-else" } as CdkDropList<string>;
    const drop = (data: unknown, previousIndex: number, currentIndex: number, from = list) => component.onUpNextDropped(USER, rows, {
      item: { data },
      container: list,
      previousContainer: from,
      previousIndex,
      currentIndex,
    } as unknown as CdkDragDrop<string, unknown, never>);

    // Reorder: down to the last place is after the last visible entry, up to the top is before the first.
    drop({ kind: "priority", priorityId: "p1", card: cards[0] }, 0, 2);
    drop({ kind: "priority", priorityId: "p3", card: cards[2] }, 2, 0);
    drop({ kind: "priority", priorityId: "p2", card: cards[1] }, 1, 1);
    expect(moved.mock.calls.map(([event]) => event)).toEqual([
      { userId: USER, priorityId: "p1", afterId: "p3" },
      { userId: USER, priorityId: "p3", beforeId: "p1" },
    ]);

    // A card dropped between two rows, and one below the last row.
    drop({ kind: "card", card: cards[3] }, 0, 1, other);
    drop({ kind: "card", card: cards[4] }, 0, 3, other);
    // Already queued: refused even if the drag got this far.
    drop({ kind: "card", card: cards[0] }, 0, 0, other);
    expect(added.mock.calls.map(([event]) => event)).toEqual([
      { userId: USER, cardId: cards[3]!.id, beforeId: "p2" },
      { userId: USER, cardId: cards[4]!.id, afterId: "p3" },
    ]);

    const drag = (data: unknown, dropContainer: CdkDropList<string>) => ({ data, dropContainer }) as CdkDrag<never>;
    expect(component.canEnterUpNext(drag({ kind: "card", card: cards[3] }, other), list)).toBe(true);
    expect(component.canEnterUpNext(drag({ kind: "card", card: cards[0] }, other), list)).toBe(false);
    expect(component.canEnterUpNext(drag({ kind: "card", card: cards[3] }, other), other)).toBe(false);
    // A queued row reorders in its own section only.
    expect(component.canEnterUpNext(drag({ kind: "priority", priorityId: "p1", card: cards[0] }, list), list)).toBe(true);
    expect(component.canEnterUpNext(drag({ kind: "priority", priorityId: "p1", card: cards[0] }, other), list)).toBe(false);
    expect(component.isRowDraggable(cards[3]!.id)).toBe(true);
    expect(component.isRowDraggable(cards[0]!.id)).toBe(false);

    // A queued row's x takes that entry out of this person's queue (the button itself is in E2E).
    const removed = vi.fn();
    component.upNextRemoved.subscribe(removed);
    component.onUpNextRemoved(USER, rows[1]!.priorityId);
    expect(removed.mock.calls).toEqual([[{ userId: USER, priorityId: "p2" }]]);

    // A queued card in a workspace this viewer cannot curate for the person stays put: no drag, no
    // remove, as the server's per-card check would refuse both; the rest of the queue stays editable.
    const mixed = { ...head, queue: { ...head.queue, items: head.queue.items.map((item, index) => index === 1 && item.card ? { ...item, card: { ...item.card, workspaceId: "elsewhere" } } : item) } };
    fixture.componentRef.setInput("queues", [mixed]);
    fixture.detectChanges();
    expect(component.overviews()[0]!.upNext!.rows.map((row) => row.locked)).toEqual([false, true, false]);
    fixture.componentRef.setInput("queues", [head]);
    fixture.detectChanges();

    // Offline copy or not yet interactive: nothing in the panels takes or starts a queue drag.
    fixture.componentRef.setInput("queueEditable", false);
    fixture.detectChanges();
    expect(component.overviews()[0]!.upNext!.editable).toBe(false);
    expect(component.overviews()[0]!.upNext!.rows.every((row) => row.locked)).toBe(true);
    expect(component.isRowDraggable(cards[3]!.id)).toBe(false);
  });
});
