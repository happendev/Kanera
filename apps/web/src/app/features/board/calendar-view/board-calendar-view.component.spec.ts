import { createComponentFixture } from "../../../../test/component-fixture";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WireCardSummary } from "@kanera/shared/events";
import { describe, expect, it, vi } from "vitest";
import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import { ApiClient } from "../../../core/api/api.client";
import { TABLE_CARD_STORE, type TableCardStore } from "../table-view/table-card-store";
import { BoardMenuCoordinator } from "../board-menu-coordinator.service";
import { MinuteClockService } from "../../../shared/minute-clock.service";
import { BoardCalendarViewComponent } from "./board-calendar-view.component";

function card(overrides: Partial<WireCardSummary> = {}): WireCardSummary {
  return {
    id: "card-1",
    workspaceId: "workspace-1",
    number: 1,
    key: "WORK-1",
    listId: "list-1",
    boardId: "board-1",
    title: "Ship calendar",
    position: "1000.0000000000",
    dueDateLocalDate: "2026-05-20",
    startDateLocalDate: null,
    recurrence: null,
    dueDateSlot: "anyTime",
    dueDateTimezone: "UTC",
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

describe("BoardCalendarViewComponent", () => {
  async function create(cards = [card()]) {
    await TestBed.configureTestingModule({
      imports: [BoardCalendarViewComponent],
      providers: [provideZonelessChangeDetection(), BoardMenuCoordinator],
    }).compileComponents();
    const fixture = createComponentFixture(BoardCalendarViewComponent);
    fixture.componentRef.setInput("cards", cards);
    fixture.componentInstance.anchorDate.set(new Date(2026, 4, 15));
    fixture.detectChanges();
    return fixture;
  }

  it("turns a tile overdue as time passes, without any card changing", async () => {
    const now = signal(Date.parse("2026-05-14T12:00:00Z"));
    await TestBed.configureTestingModule({
      imports: [BoardCalendarViewComponent],
      providers: [provideZonelessChangeDetection(), BoardMenuCoordinator, { provide: MinuteClockService, useValue: { now } }],
    }).compileComponents();
    const fixture = createComponentFixture(BoardCalendarViewComponent);
    const due = card({ id: "due", dueDateLocalDate: "2026-05-15", dueDateTimezone: "UTC" });
    fixture.componentRef.setInput("cards", [due]);
    fixture.detectChanges();
    expect(fixture.componentInstance.isOverdue(due)).toBe(false);

    now.set(Date.parse("2026-05-16T12:00:00Z"));
    expect(fixture.componentInstance.isOverdue(due)).toBe(true);
  });

  it("groups dated cards into month cells and hides undated cards", async () => {
    const fixture = await create([
      card({ id: "dated", dueDateLocalDate: "2026-05-20" }),
      card({ id: "undated", dueDateLocalDate: null }),
    ]);

    const days = fixture.componentInstance.days();
    expect(days.find((day) => day.key === "2026-05-20")?.cards.map((c) => c.id)).toEqual(["dated"]);
    expect(days.flatMap((day) => day.cards).map((c) => c.id)).not.toContain("undated");
    // Monday-first: May 2026 opens on Friday, so the grid starts on Mon 27 Apr and, because 31 May
    // is itself a Sunday, needs no trailing week.
    expect(days[0].key).toBe("2026-04-27");
    expect(days.at(-1)?.key).toBe("2026-05-31");
  });

  it("stacks one padded month per due date in stacked navigation", async () => {
    const fixture = await create([
      card({ id: "july", dueDateLocalDate: "2026-07-15" }),
      card({ id: "september", dueDateLocalDate: "2026-09-02" }),
      card({ id: "undated", dueDateLocalDate: null }),
    ]);
    fixture.componentRef.setInput("navigation", "stacked");
    fixture.detectChanges();

    const months = fixture.componentInstance.months();
    // August holds nothing, so it is skipped rather than rendered as an empty grid.
    expect(months.map((month) => month.key)).toEqual(["2026-07", "2026-09"]);

    const july = months[0]!;
    expect(july.label).toBe("July 2026");
    expect(july.cardCount).toBe(1);
    // Whole weeks, with the leading blanks that put the 1st under its real weekday.
    expect(july.days.length % 7).toBe(0);
    // 1 July 2026 is a Wednesday, so two Monday-first padding cells precede it.
    expect(july.days.findIndex((day) => !day.isPadding)).toBe(2);
    expect(july.days.filter((day) => !day.isPadding).length).toBe(31);
    expect(july.days.find((day) => day.key === "2026-07-15")?.cards.map((c) => c.id)).toEqual(["july"]);
    expect(july.days.find((day) => day.key === "2026-07-16")?.cards).toEqual([]);
    // Padding cells never repeat the neighbouring month's cards: that month has its own grid below.
    expect(july.days.filter((day) => day.isPadding).every((day) => day.cards.length === 0)).toBe(true);
  });

  it("uses a one-week range in week mode", async () => {
    const fixture = await create([
      card({ id: "in-week", dueDateLocalDate: "2026-05-20" }),
      card({ id: "out-week", dueDateLocalDate: "2026-05-28" }),
    ]);

    fixture.componentInstance.setMode("week");
    fixture.componentInstance.anchorDate.set(new Date(2026, 4, 20));

    expect(fixture.componentInstance.days().map((day) => day.key)).toEqual([
      "2026-05-18",
      "2026-05-19",
      "2026-05-20",
      "2026-05-21",
      "2026-05-22",
      "2026-05-23",
      "2026-05-24",
    ]);
    expect(fixture.componentInstance.days().flatMap((day) => day.cards).map((c) => c.id)).toEqual(["in-week"]);
  });

  describe("rescheduling by drag", () => {
    function drop(card: WireCardSummary, dayKey: string): CdkDragDrop<string, string, WireCardSummary> {
      return { item: { data: card }, container: { data: dayKey } } as unknown as CdkDragDrop<string, string, WireCardSummary>;
    }

    async function createWithStore(patch: ReturnType<typeof vi.fn>, cards = [card()]) {
      const store: TableCardStore = {
        updateCard: vi.fn(),
        setCardAssignees: vi.fn(),
        setCardLabels: vi.fn(),
        captureCustomFieldWrite: vi.fn(() => vi.fn()),
        moveCardToList: vi.fn(),
      };
      await TestBed.configureTestingModule({
        imports: [BoardCalendarViewComponent],
        providers: [
          provideZonelessChangeDetection(),
          BoardMenuCoordinator,
          { provide: ApiClient, useValue: { patch } },
          { provide: TABLE_CARD_STORE, useValue: store },
        ],
      }).compileComponents();
      const fixture = createComponentFixture(BoardCalendarViewComponent);
      fixture.componentRef.setInput("cards", cards);
      fixture.componentInstance.anchorDate.set(new Date(2026, 4, 15));
      fixture.detectChanges();
      return { fixture, store };
    }

    it("moves the card to the released day optimistically, keeps its slot, and settles on the response", async () => {
      const dragged = card({ dueDateSlot: "morning" });
      const settled = { ...dragged, dueDateLocalDate: "2026-05-22" };
      const patch = vi.fn().mockResolvedValue(settled);
      const { fixture, store } = await createWithStore(patch, [dragged]);

      await fixture.componentInstance.onCardDropped(drop(dragged, "2026-05-22"));

      expect(store.updateCard).toHaveBeenNthCalledWith(1, { ...dragged, dueDateLocalDate: "2026-05-22" });
      expect(patch).toHaveBeenCalledWith("/cards/card-1", { dueDateLocalDate: "2026-05-22", dueDateSlot: "morning" });
      expect(store.updateCard).toHaveBeenLastCalledWith(settled);
      expect(fixture.componentInstance.reschedulingCardIds().has("card-1")).toBe(false);
    });

    it("reverts the optimistic move when the request fails", async () => {
      const dragged = card();
      const patch = vi.fn().mockRejectedValue(new Error("offline"));
      const { fixture, store } = await createWithStore(patch, [dragged]);

      await expect(fixture.componentInstance.onCardDropped(drop(dragged, "2026-05-22"))).rejects.toThrow("offline");

      expect(store.updateCard).toHaveBeenLastCalledWith(dragged);
      expect(fixture.componentInstance.reschedulingCardIds().has("card-1")).toBe(false);
    });

    it("ignores a release on the card's own day and cards the viewer cannot edit", async () => {
      const dragged = card();
      const patch = vi.fn();
      const { fixture, store } = await createWithStore(patch, [dragged]);

      await fixture.componentInstance.onCardDropped(drop(dragged, "2026-05-20"));
      fixture.componentRef.setInput("editableCardIds", new Set<string>());
      fixture.detectChanges();
      await fixture.componentInstance.onCardDropped(drop(dragged, "2026-05-22"));

      expect(patch).not.toHaveBeenCalled();
      expect(store.updateCard).not.toHaveBeenCalled();
      // The tile is rendered but not liftable, so the month can still be drag-scrolled from it.
      const tile = (fixture.nativeElement as HTMLElement).querySelector(".cal-card");
      expect(tile?.classList.contains("cdk-drag-disabled")).toBe(true);
    });
  });
});
