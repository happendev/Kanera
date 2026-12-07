import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WorkCard, WorkPrioritiesResponse, WorkPriorityItem } from "@kanera/shared/dto";
import { beforeEach, describe, expect, it } from "vitest";
import { UpNextPanelComponent, type UpNextAddableCard } from "./up-next-panel.component";

function addable(id: string, boardId: string, boardName: string, dueDateLocalDate: string | null): UpNextAddableCard {
  return {
    id,
    title: `Card ${id}`,
    key: `DEV-${id}`,
    boardId,
    boardName,
    boardIcon: null,
    boardIconColor: null,
    listId: "50000000-0000-4000-8000-000000000001",
    listName: "Backlog",
    listIcon: null,
    listColor: null,
    dueDateLocalDate,
    dueDateSlot: null,
    dueDateTimezone: "UTC",
  };
}

/**
 * Row behaviour — anchors, drags, removal, the inline Add card — belongs to the shared
 * `k-priority-queue` and is covered in `shared/priority-queue/priority-queue.component.spec.ts`.
 * What is left here is this dock's own chrome: the header, its "+" picker, the error banner, and
 * the Not queued list under the queue.
 */

function card(id: string, title: string): WorkCard {
  return {
    id,
    number: 1,
    key: "DEV-1",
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

function entry(id: string, rank: number): WorkPriorityItem {
  return {
    id,
    position: `${rank * 1000}.0000000000`,
    rank,
    card: card(`40000000-0000-4000-8000-00000000000${rank}`, `Ranked ${rank}`),
    context: { boardName: "Roadmap", boardIcon: null, boardIconColor: null, listName: "Doing", listIcon: null, listColor: null, workspaceName: "Delivery", labels: [] },
  };
}

const queue: WorkPrioritiesResponse = {
  targetUserId: "60000000-0000-4000-8000-000000000002",
  items: [entry("p1", 1), entry("p2", 2)],
  totalCount: 2,
  hiddenCount: 0,
  canReorder: true,
  reorderableWorkspaceIds: ["20000000-0000-4000-8000-000000000001"],
};

function setup() {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
  const fixture = TestBed.createComponent(UpNextPanelComponent);
  fixture.componentRef.setInput("priorities", queue);
  fixture.componentRef.setInput("canDrag", true);
  fixture.detectChanges();
  return fixture;
}

describe("UpNextPanelComponent", () => {
  beforeEach(() => TestBed.resetTestingModule());

  // Sorting is the list's whole job: what is due soonest is what gets queued next. A board's undated
  // cards must not jump ahead of its dated ones, and boards must keep the sidebar order supplied.
  it("lists Not queued cards by board, soonest due first, and adds one to the end", () => {
    const fixture = setup();
    fixture.componentRef.setInput("addableCards", [
      addable("a", "b1", "Roadmap", null),
      addable("b", "b1", "Roadmap", "2026-11-02"),
      addable("c", "b2", "Ops", null),
      addable("d", "b1", "Roadmap", "2026-10-20"),
    ]);
    fixture.detectChanges();
    const panel = fixture.componentInstance;
    expect(panel.notQueuedGroups().map((group) => [group.boardName, group.rows.map((row) => row.card.id)]))
      .toEqual([["Roadmap", ["d", "b", "a"]], ["Ops", ["c"]]]);

    const added: unknown[] = [];
    panel.added.subscribe((event) => added.push(event));
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(".not-queued-add")!.click();
    expect(added).toEqual([{ cardId: "d", beforeId: null }]);
  });
});
