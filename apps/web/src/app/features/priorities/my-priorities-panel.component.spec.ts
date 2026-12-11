import { provideZonelessChangeDetection, signal } from "@angular/core";
import { ApiClient } from "../../core/api/api.client";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, Router } from "@angular/router";
import type { WorkPrioritiesResponse, WorkPriorityItem } from "@kanera/shared/dto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MyPrioritiesService } from "../../core/priorities/my-priorities.service";
import { MyPrioritiesPanelComponent } from "./my-priorities-panel.component";

const VIEWER_ID = "60000000-0000-4000-8000-000000000001";

type EntryCard = NonNullable<WorkPriorityItem["card"]>;

function entry(id: string, rank: number, card: Partial<EntryCard> = {}): WorkPriorityItem {
  return {
    id,
    position: `${rank * 1000}.0000000000`,
    rank,
    card: {
      id: `card-${rank}`,
      number: rank,
      key: `WORK-${rank}`,
      organisationKey: "0123456789ABCDEF",
      boardId: `board-${rank}`,
      workspaceId: "20000000-0000-4000-8000-000000000001",
      listId: "list-1",
      title: `Ranked ${rank}`,
      position: "1000.0000000000",
      createdAt: new Date("2026-07-01T00:00:00.000Z"),
      updatedAt: new Date("2026-07-01T00:00:00.000Z"),
      ...card,
    },
    context: { boardName: "Roadmap", boardIcon: null, boardIconColor: null, listName: "Doing", listIcon: null, listColor: null, workspaceName: "Delivery", labels: [] },
  };
}

function queue(items = [entry("p1", 1), entry("p2", 2)]): WorkPrioritiesResponse {
  return {
    targetUserId: VIEWER_ID,
    items,
    totalCount: items.length,
    hiddenCount: 0,
    canReorder: true,
    reorderableWorkspaceIds: ["20000000-0000-4000-8000-000000000001"],
  };
}

/**
 * A hand-rolled service stub rather than the real one: this spec is about the drawer's chrome —
 * when it opens, what it shows in each state, and what it asks the service to do — not about the
 * queue mechanics, which `my-priorities.service.spec.ts` covers.
 */
function setup(options: {
  queue?: WorkPrioritiesResponse | null;
  online?: boolean;
  loading?: boolean;
  loadError?: string | null;
  addCandidatesLoading?: boolean;
  addCandidatesLoadError?: string | null;
} = {}) {
  const queueSignal = signal<WorkPrioritiesResponse | null>(options.queue === undefined ? queue() : options.queue);
  const online = signal(options.online ?? true);
  const navigate = vi.fn(async () => true);
  const service = {
    queue: queueSignal,
    items: () => queueSignal()?.items ?? [],
    totalCount: () => queueSignal()?.totalCount ?? 0,
    loading: signal(options.loading ?? false),
    loadError: signal<string | null>(options.loadError ?? null),
    online,
    canEdit: online,
    offlineMessage: signal("Offline copy from just now"),
    addableCards: signal<{ id: string }[]>([]),
    addCandidatesLoading: signal(options.addCandidatesLoading ?? false),
    addCandidatesLoadError: signal<string | null>(options.addCandidatesLoadError ?? null),
    changedSinceSeen: signal(false),
    initialise: vi.fn(),
    refresh: vi.fn(async () => undefined),
    loadAddCandidates: vi.fn(async () => undefined),
    markSeen: vi.fn(),
    movePriority: vi.fn(async () => undefined),
    removePriority: vi.fn(async () => undefined),
    addPriority: vi.fn(async () => undefined),
    setCardCompleted: vi.fn(async () => undefined),
    cardBrowserUrl: (cardId: string) => `/o/0123456789ABCDEF/c/WORK-${cardId.slice(-1)}`,
  };

  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: MyPrioritiesService, useValue: service },
      { provide: ApiClient, useValue: { patch: vi.fn() } },
      // RouterLink only needs enough Router/ActivatedRoute to build the hrefs in the empty states.
      { provide: Router, useValue: { navigate, createUrlTree: () => ({}), serializeUrl: () => "/my-cards", events: { subscribe: () => ({ unsubscribe() {} }) } } },
      { provide: ActivatedRoute, useValue: {} },
    ],
  });
  const fixture = TestBed.createComponent(MyPrioritiesPanelComponent);
  fixture.detectChanges();
  return { fixture, service, navigate, online, queueSignal };
}

const host = (fixture: { nativeElement: unknown }) => fixture.nativeElement as HTMLElement;

describe("MyPrioritiesPanelComponent", () => {
  beforeEach(() => TestBed.resetTestingModule());

  /**
   * The header's overdue count and the rows' lateness words are checked together: the count has to
   * equal the number of rows actually marked late, or the header tells a different story from the
   * queue beneath it.
   */
  it("summarises due pressure, counting exactly what the rows colour", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-08-09T12:00:00.000Z"));
    try {
      const f = setup({
        queue: queue([
          entry("p1", 1, { dueDateLocalDate: "2026-08-01", dueDateSlot: "anyTime", dueDateTimezone: "UTC" }),
          entry("p2", 2, { dueDateLocalDate: "2026-08-09", dueDateSlot: "endOfWorkDay", dueDateTimezone: "UTC" }),
          entry("p3", 3, { dueDateLocalDate: "2026-09-30", dueDateSlot: "anyTime", dueDateTimezone: "UTC" }),
          // Long overdue, but done: it carries no pressure and must not be counted or coloured.
          entry("p4", 4, {
            dueDateLocalDate: "2026-08-01",
            dueDateSlot: "anyTime",
            dueDateTimezone: "UTC",
            completedAt: new Date("2026-08-09T09:00:00.000Z"),
          }),
        ]),
      });
      f.fixture.componentInstance.toggle();
      f.fixture.detectChanges();

      expect(f.fixture.componentInstance.duePressure()).toEqual({ overdue: 1, dueSoon: 1 });
      const summary = host(f.fixture).querySelector(".title-summary");
      expect(summary?.textContent?.replace(/\s+/g, " ").trim()).toBe("4 cards · 1 overdue");
      // p1 heads the queue, so its lateness is on the now card; p2 is the first next row.
      expect(host(f.fixture).querySelectorAll(".now-due.overdue, .row-due.is-late")).toHaveLength(1);
      expect(host(f.fixture).querySelectorAll(".now-due.due-soon, .row-due.is-soon")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces a failed gesture in the drawer rather than silently reverting", async () => {
    const f = setup();
    f.service.movePriority.mockRejectedValueOnce(new Error("offline"));
    f.fixture.componentInstance.toggle();
    f.fixture.detectChanges();

    f.fixture.componentInstance.onReordered({ priorityId: "p1", beforeId: null });
    await vi.waitFor(() => expect(f.fixture.componentInstance.actionError()).toContain("couldn’t reorder"));
  });
});
