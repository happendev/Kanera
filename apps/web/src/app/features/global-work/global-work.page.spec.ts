import { Dialog } from "@angular/cdk/dialog";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import type { WorkDisplayMode, WorkPrioritiesResponse, WorkPriorityQueuesResponse } from "@kanera/shared/dto";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { DEFAULT_COMPLETION } from "./global-work-preference";
import { GlobalWorkPage } from "./global-work.page";
import { GlobalWorkState } from "./global-work.state";

const card = {
  id: "40000000-0000-4000-8000-000000000001",
  number: 1,
  key: "WORK-1",
  organisationKey: "0123456789ABCDEF",
  boardId: "30000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000001",
  listId: "50000000-0000-4000-8000-000000000001",
  title: "Ship it",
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
  createdAt: new Date("2026-07-01T00:00:00.000Z"),
  updatedAt: new Date("2026-07-01T00:00:00.000Z"),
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

describe("GlobalWorkPage card routing", () => {
  it("rejects a bulk move whose selection spans more than one workspace", async () => {
    const moving = [card, { ...card, id: "second", listId: "another-list" }];
    const state = {
      preferencesReady: signal(false),
      cards: signal(moving), moveCards: vi.fn().mockResolvedValue(undefined),
      initialize: vi.fn(), auth: { user: () => null }, focusedTargetUserId: () => null,
    };
    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: {} },
        { provide: Dialog, useValue: {} },
        { provide: Router, useValue: {} },
      ],
    }).overrideComponent(GlobalWorkPage, {
      set: { template: "", providers: [{ provide: GlobalWorkState, useValue: state }] },
    }).compileComponents();
    const fixture = TestBed.createComponent(GlobalWorkPage);
    fixture.componentRef.setInput("lens", "team");
    fixture.changeDetectorRef.detach();
    const component = fixture.componentInstance;
    vi.spyOn(component, "canDragCard").mockReturnValue(true);
    vi.spyOn(component, "listsById").mockReturnValue(new Map([
      ["destination", { id: "destination", workspaceId: card.workspaceId } as never],
    ]));
    component.bulkSelectedCardIds.set(new Set(moving.map((candidate) => candidate.id)));
    state.cards.set([card, { ...moving[1]!, workspaceId: "other-workspace" }]);
    component.onCardDrop({ cardId: card.id, toListId: "destination" }, card.workspaceId);
    expect(state.moveCards).not.toHaveBeenCalled();
    expect(component.moveError()).toContain("one workspace");
  });

  // The gate the table consumes as `editableCardIds`: a cross-board sheet mixes boards the viewer
  // edits with boards they only observe, and every editing affordance in it is per row. Completion
  // is presentation state and must not disable moving a card the viewer can otherwise edit.
  it("allows completed cards from editor boards to remain draggable", async () => {
    const completedCard = {
      ...card,
      completedAt: new Date("2026-08-10T10:00:00.000Z"),
    };
    const catalog = signal({
      organisations: [],
      workspaces: [],
      boards: [{
        id: card.boardId,
        workspaceId: card.workspaceId,
        name: "Observed",
        icon: null,
        iconColor: null,
        viewerRole: "observer" as "editor" | "observer",
        assignedItemsOnly: false,
        timelineEnabled: true,
      }],
      lists: [],
      labels: [],
      customFields: [],
      people: [],
    });
    const setCardCompleted = vi.fn();
    const state = {
      preferencesReady: signal(false),
      auth: { user: () => null },
      focusedTargetUserId: () => null,
      definition: signal({ display: "board" }),
      cards: signal([completedCard]),
      response: signal({
        cards: [completedCard],
        checklistItems: [],
        totals: { cards: 1, overdue: 0, dueSoon: 0, completed: 0, checklistItems: 0, overdueChecklistItems: 0 },
        nextCursor: null,
      }),
      teamPriorities: signal<WorkPriorityQueuesResponse | null>(null),
      catalog,
      interactionReady: signal(true),
      setCardCompleted,
      initialize: vi.fn(() => Promise.resolve()),
    };

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: vi.fn() } },
        { provide: Dialog, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn(() => Promise.resolve(true)) } },
      ],
    })
      .overrideComponent(GlobalWorkPage, {
        set: {
          template: "",
          providers: [{ provide: GlobalWorkState, useValue: state }],
        },
      })
      .compileComponents();

    const fixture = TestBed.createComponent(GlobalWorkPage);
    fixture.componentRef.setInput("lens", "team");
    fixture.detectChanges();
    TestBed.tick();

    expect(fixture.componentInstance.roleEditableCardIds().has(card.id)).toBe(false);
    expect(fixture.componentInstance.draggableCardIds().has(card.id)).toBe(false);

    catalog.update((current) => ({
      ...current,
      boards: current.boards.map((board) => ({ ...board, viewerRole: "editor" as const })),
    }));
    TestBed.tick();
    expect(fixture.componentInstance.roleEditableCardIds().has(card.id)).toBe(true);
    expect(fixture.componentInstance.draggableCardIds().has(card.id)).toBe(true);

    fixture.destroy();
  });

  it("never presents the previous teammate's queue while a new target loads or is forbidden", async () => {
    const firstTargetId = "60000000-0000-4000-8000-000000000001";
    const secondTargetId = "60000000-0000-4000-8000-000000000002";
    const focusedTargetUserId = signal<string | null>(firstTargetId);
    const interactionReady = signal(true);
    const priorities = signal<WorkPrioritiesResponse | null>({
      targetUserId: firstTargetId,
      items: [{
        id: "70000000-0000-4000-8000-000000000001",
        position: "1000.0000000000",
        rank: 1,
        card,
        context: {
          boardName: "Delivery",
          boardIcon: null,
          boardIconColor: null,
          listName: "Doing",
          listIcon: null,
          listColor: null,
          workspaceName: "Product",
          labels: [],
        },
      }],
      totalCount: 1,
      hiddenCount: 0,
      canReorder: true,
      reorderableWorkspaceIds: [card.workspaceId],
    });
    const state = {
      preferencesReady: signal(false),
      auth: { user: () => ({ id: "viewer-1" }) },
      focusedTargetUserId,
      cards: signal([card]),
      response: signal({
        cards: [card],
        checklistItems: [],
        totals: { cards: 1, overdue: 0, dueSoon: 0, completed: 0, checklistItems: 0, overdueChecklistItems: 0 },
        nextCursor: null,
      }),
      definition: signal({ display: "board" }),
      cachedAt: signal<string | null>(null),
      interactionReady,
      priorities,
      upNextPanelOpen: signal(false),
      initialize: vi.fn(() => Promise.resolve()),
    };

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: vi.fn() } },
        { provide: Dialog, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn(() => Promise.resolve(true)) } },
      ],
    })
      .overrideComponent(GlobalWorkPage, {
        set: {
          template: "",
          providers: [{ provide: GlobalWorkState, useValue: state }],
        },
      })
      .compileComponents();

    const fixture = TestBed.createComponent(GlobalWorkPage);
    fixture.componentRef.setInput("lens", "team");
    fixture.detectChanges();
    TestBed.tick();

    expect(fixture.componentInstance.currentPriorities()?.targetUserId).toBe(firstTargetId);
    expect(fixture.componentInstance.upNextCount()).toBe(1);
    expect(fixture.componentInstance.priorityRanksByCard().get(card.id)).toBe(1);
    expect(fixture.componentInstance.upNextPulse()).toBe(true);

    // The filter has named the second person but their request has not landed. The old response is
    // deliberately retained by state until the atomic card+queue refresh completes, so the page
    // must bind it to its target before exposing any queue-derived UI.
    focusedTargetUserId.set(secondTargetId);
    interactionReady.set(false);
    TestBed.tick();
    expect(fixture.componentInstance.currentPriorities()).toBeNull();
    expect(fixture.componentInstance.upNextAvailable()).toBe(false);
    expect(fixture.componentInstance.upNextCount()).toBe(0);
    expect(fixture.componentInstance.priorityRanksByCard().size).toBe(0);
    expect(fixture.componentInstance.priorityAddableCardIds().size).toBe(0);
    expect(fixture.componentInstance.upNextPulse()).toBe(false);
    expect(fixture.componentInstance.upNextUnavailableTooltip()).toBe("Loading Up next…");

    // A forbidden queue resolves to null while the surrounding Team Cards view remains usable.
    priorities.set(null);
    interactionReady.set(true);
    TestBed.tick();
    expect(fixture.componentInstance.currentPriorities()).toBeNull();
    expect(fixture.componentInstance.upNextUnavailableTooltip()).toContain("permission");

    fixture.destroy();
  });

  it("buckets assigned checklist items by urgency, soonest first", async () => {
    const localDate = (offsetDays: number) => {
      const date = new Date();
      date.setDate(date.getDate() + offsetDays);
      return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, "0")}-${`${date.getDate()}`.padStart(2, "0")}`;
    };
    const item = (text: string, dueDateLocalDate: string | null) => ({
      itemId: `item-${text}`,
      text,
      cardId: card.id,
      cardTitle: "Ship it",
      checklistId: "checklist-1",
      listId: card.listId,
      boardId: card.boardId,
      boardName: "Board",
      boardIcon: null,
      assigneeId: "60000000-0000-4000-8000-000000000001",
      dueDateLocalDate,
      dueDateSlot: "anyTime" as const,
      dueDateTimezone: "UTC",
    });
    // Deliberately unsorted, and one bucket holds two items so ordering inside a group is covered.
    const checklistItems = [
      item("later", localDate(30)),
      item("undated", null),
      item("soon-second", localDate(5)),
      item("overdue", localDate(-9)),
      item("soon-first", localDate(3)),
    ];
    const state = {
      preferencesReady: signal(false),
      auth: { user: () => null },
      focusedTargetUserId: () => null,
      cards: signal([]),
      response: signal({
        cards: [],
        checklistItems,
        totals: { cards: 0, overdue: 0, dueSoon: 0, completed: 0, checklistItems: 5, overdueChecklistItems: 1 },
        nextCursor: null,
      }),
      initialize: vi.fn(() => Promise.resolve()),
    };

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: vi.fn() } },
        { provide: Dialog, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn(() => Promise.resolve(true)) } },
      ],
    })
      .overrideComponent(GlobalWorkPage, {
        set: {
          template: "",
          providers: [{ provide: GlobalWorkState, useValue: state }],
        },
      })
      .compileComponents();

    const fixture = TestBed.createComponent(GlobalWorkPage);
    fixture.componentRef.setInput("lens", "my");
    fixture.detectChanges();
    TestBed.tick();

    const groups = fixture.componentInstance.checklistGroups();
    // Empty buckets are dropped, and the surviving ones stay in urgency order.
    expect(groups.map((group) => group.label)).toEqual(["Overdue", "Next 7 days", "Later", "No due date"]);
    expect(groups.map((group) => group.items.map((entry) => entry.text))).toEqual([
      ["overdue"],
      ["soon-first", "soon-second"],
      ["later"],
      ["undated"],
    ]);
    expect(groups[0]!.overdue).toBe(true);
    expect(fixture.componentInstance.overdueChecklistCount()).toBe(1);

    fixture.destroy();
  });

});

describe("GlobalWorkPage toolbar state", () => {
  /**
   * The collapse/dismiss seam moved to k-page-toolbar and is tested in
   * page-toolbar.component.spec.ts. What is still the page's own is deciding *when* the collapsed
   * trigger should be accented, which depends on the whole query definition.
   */
  async function mount() {
    const priorityTargetId = "60000000-0000-4000-8000-000000000001";
    const prioritySecondCard = {
      ...card,
      id: "40000000-0000-4000-8000-000000000002",
      number: 2,
      key: "WORK-2",
      title: "Ship the follow-up",
      position: "2000.0000000000",
    };
    const priorityCandidateCard = {
      ...card,
      id: "40000000-0000-4000-8000-000000000003",
      number: 3,
      key: "WORK-3",
      title: "Pick this next",
      position: "3000.0000000000",
      assigneeIds: [priorityTargetId],
    };
    const definition = signal({
      display: "board" as WorkDisplayMode,
      scope: { allAccessible: true, organisationIds: [], workspaceIds: [], boardIds: [] },
      filters: {
        q: "",
        assigneeIds: [] as string[],
        listIds: [],
        labelIds: [],
        customFieldConditions: [],
        completion: DEFAULT_COMPLETION,
        unassignedOnly: false,
        inactiveOnly: false,
        inProgressOnly: false,
        dueFrom: null,
        dueTo: null,
        overdueOnly: false,
        dueSoonOnly: false,
        completedOnly: false,
        overdueChecklistOnly: false,
        unreadOnly: false,
        prioritySetOnly: false,
        archived: false,
        completedFrom: null,
        completedTo: null,
      },
    });
    const updateFilters = vi.fn();
    const setAssignees = vi.fn((assigneeIds: string[]) => {
      definition.update((current) => ({ ...current, filters: { ...current.filters, assigneeIds } }));
    });
    const moveTeamPriority = vi.fn(() => Promise.resolve());
    const addTeamPriority = vi.fn(() => Promise.resolve());
    const removeTeamPriority = vi.fn(() => Promise.resolve());
    const overviewFocusUserId = signal<string | null>(null);
    const setOverviewFocus = vi.fn((userId: string | null) => overviewFocusUserId.set(userId));
    const state = {
      preferencesReady: signal(false),
      auth: { user: () => null },
      focusedTargetUserId: () => null,
      canLoadMore: signal(false),
      loadingMore: signal(false),
      loading: signal(false),
      lastSyncedAt: signal<string | null>(null),
      cards: signal([card, prioritySecondCard]),
      catalog: signal({
        organisations: [],
        workspaces: [],
        boards: [{
          id: card.boardId,
          workspaceId: card.workspaceId,
          name: "Priority board",
          icon: null,
          iconColor: null,
          viewerRole: "editor" as const,
          assignedItemsOnly: false,
          timelineEnabled: true,
        }],
        lists: [],
        labels: [],
        customFields: [],
        people: [{
          userId: priorityTargetId,
          displayName: "Priority Person",
          avatarUrl: null,
          organisationId: "10000000-0000-4000-8000-000000000001",
          boardIds: [card.boardId],
        }],
      }),
      definition,
      teamPriorityCandidateCards: signal([priorityCandidateCard]),
      teamPriorities: signal<WorkPriorityQueuesResponse>({
        queues: [{
          target: {
            userId: priorityTargetId,
            displayName: "Priority Person",
            email: "priority@example.test",
            self: false,
            workspaceIds: [],
            queueSize: 2,
          },
          queue: {
            targetUserId: priorityTargetId,
            items: [{
              id: "70000000-0000-4000-8000-000000000001",
              position: "1000.0000000000",
              rank: 4,
              card,
              context: {
                boardName: "Priority board",
                boardIcon: null,
                boardIconColor: null,
                listName: "Doing",
                listIcon: null,
                listColor: null,
                workspaceName: "Product",
                labels: [],
              },
            }, {
              id: "70000000-0000-4000-8000-000000000002",
              position: "2000.0000000000",
              rank: 5,
              card: prioritySecondCard,
              context: {
                boardName: "Priority board",
                boardIcon: null,
                boardIconColor: null,
                listName: "Doing",
                listIcon: null,
                listColor: null,
                workspaceName: "Product",
                labels: [],
              },
            }],
            totalCount: 2,
            hiddenCount: 0,
            canReorder: true,
            reorderableWorkspaceIds: [card.workspaceId],
          },
        }],
      }),
      cachedAt: signal<string | null>(null),
      initialize: vi.fn(() => Promise.resolve()),
      interactionReady: signal(true),
      queryFirstPage: vi.fn(() => Promise.resolve()),
      updateFilters,
      setAssignees,
      moveTeamPriority,
      addTeamPriority,
      removeTeamPriority,
      overviewFocusUserId,
      teamPrioritiesCachedAt: signal<string | null>(null),
      prioritiesCachedAt: signal<string | null>(null),
      setOverviewFocus,
    };

    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: vi.fn() } },
        { provide: Dialog, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn(() => Promise.resolve(true)) } },
      ],
    })
      .overrideComponent(GlobalWorkPage, {
        set: {
          template: "",
          providers: [{ provide: GlobalWorkState, useValue: state }],
        },
      })
      .compileComponents();

    const fixture = TestBed.createComponent(GlobalWorkPage);
    fixture.componentRef.setInput("lens", "my");
    fixture.detectChanges();
    TestBed.tick();
    return {
      fixture,
      definition,
      updateFilters,
      priorityTargetId,
      prioritySecondCard,
      priorityCandidateCard,
      moveTeamPriority,
      addTeamPriority,
      removeTeamPriority,
      setOverviewFocus,
      state,
    };
  }

  it("queues every selected card when one of them is dropped onto Up next", () => {
    return mount().then(async ({ fixture, priorityTargetId, priorityCandidateCard, addTeamPriority, state }) => {
      const secondCandidate = {
        ...priorityCandidateCard,
        id: "40000000-0000-4000-8000-000000000004",
        number: 4,
        key: "WORK-4",
        title: "Then this",
        position: "4000.0000000000",
      };
      // Candidates carry assignees; the fixture's board cards are typed with none.
      state.cards.set([...state.cards(), priorityCandidateCard, secondCandidate] as never);
      state.teamPriorityCandidateCards.set([priorityCandidateCard, secondCandidate]);
      fixture.componentRef.setInput("lens", "team");
      state.definition.update((current) => ({ ...current, display: "overview" }));
      TestBed.tick();
      const page = fixture.componentInstance;
      page.setOverviewFocus(priorityTargetId);
      TestBed.tick();
      // The first card is already queued, so it stays put rather than failing the whole drop.
      page.bulkSelectedCardIds.set(new Set([state.cards()[0]!.id, priorityCandidateCard.id, secondCandidate.id]));
      const flush = () => new Promise((resolve) => setTimeout(resolve));

      // Dropped before an entry: the view's order, each just before it.
      page.onUpNextAddFromPanel({ cardId: secondCandidate.id, dropped: true, beforeId: "70000000-0000-4000-8000-000000000002" });
      await flush();
      expect(addTeamPriority.mock.calls).toEqual([
        [priorityTargetId, priorityCandidateCard.id, { beforeId: "70000000-0000-4000-8000-000000000002" }],
        [priorityTargetId, secondCandidate.id, { beforeId: "70000000-0000-4000-8000-000000000002" }],
      ]);

      // Dropped after an entry: each add lands directly after it, so the last card goes in first.
      addTeamPriority.mockClear();
      page.onUpNextAddFromPanel({ cardId: priorityCandidateCard.id, dropped: true, afterId: null });
      await flush();
      expect(addTeamPriority.mock.calls.map((call) => (call as unknown[])[1])).toEqual([secondCandidate.id, priorityCandidateCard.id]);

      // A pick from the Add card menu is one card, whatever the board has selected.
      addTeamPriority.mockClear();
      page.onUpNextAddFromPanel({ cardId: priorityCandidateCard.id, beforeId: null });
      expect(addTeamPriority.mock.calls).toEqual([[priorityTargetId, priorityCandidateCard.id, { beforeId: null }]]);

      fixture.destroy();
    });
  });

  it("docks Up next only for the focused teammate, with no close, and removes from a panel in place", () => {
    return mount().then(async ({ fixture, priorityTargetId, removeTeamPriority, state }) => {
      fixture.componentRef.setInput("lens", "team");
      state.definition.update((current) => ({ ...current, display: "overview" }));
      TestBed.tick();
      const page = fixture.componentInstance;

      // Everyone in view: no dock; the panels' own Up next sections are the way in.
      expect(page.upNextOpen()).toBe(false);
      page.onOverviewQueueRemoved({ userId: priorityTargetId, priorityId: "70000000-0000-4000-8000-000000000002" });
      expect(removeTeamPriority.mock.calls).toEqual([[priorityTargetId, "70000000-0000-4000-8000-000000000002"]]);

      page.setOverviewFocus(priorityTargetId);
      TestBed.tick();
      expect(page.upNextOpen()).toBe(true);
      expect(page.dockTargetName()).not.toBeNull();
      expect((fixture.nativeElement as HTMLElement).querySelector("k-up-next-panel .panel-close")).toBeNull();

      // Nothing the dock emits closes it; everyone again does.
      page.closeUpNextDock();
      TestBed.tick();
      expect(page.upNextOpen()).toBe(true);
      page.setOverviewFocus(null);
      TestBed.tick();
      expect(page.upNextOpen()).toBe(false);

      fixture.destroy();
    });
  });

  it("keeps a priority-queue card actionable before the main card query catches up", () => {
    return mount().then(({ fixture, prioritySecondCard, state }) => {
      // Queue and card-query refreshes are independent. This is the short-lived state after a card
      // is created and its Up next lane has refreshed first.
      state.cards.set([card]);
      TestBed.tick();

      expect(fixture.componentInstance.roleEditableCardIds().has(prioritySecondCard.id)).toBe(true);

      fixture.componentInstance.openCardById(prioritySecondCard.id);
      expect(fixture.componentInstance.selectedCard()?.id).toBe(prioritySecondCard.id);

      fixture.destroy();
    });
  });

  /**
   * The filter panel's "Clear all" must stay inside its own menu. On "my"/"team" the assignee is the
   * page's scope, set by the Teammate trigger beside the Filter button and never shown or counted by
   * the panel; `unassignedOnly` is only ever set by Home's deep links.
   */
  it("leaves the Teammate selection and the unassigned flag alone when clearing filters", () => {
    return mount().then(({ fixture, updateFilters }) => {
      fixture.componentRef.setInput("lens", "team");
      TestBed.tick();
      fixture.componentInstance.workDoneEventType.set("completed");

      fixture.componentInstance.clearFilters();

      const patch = updateFilters.mock.calls.at(-1)![0] as Record<string, unknown>;
      expect(patch).not.toHaveProperty("assigneeIds");
      expect(patch).not.toHaveProperty("unassignedOnly");
      // What the panel does own still resets.
      expect(patch["labelIds"]).toEqual([]);
      expect(patch["listIds"]).toEqual([]);
      expect(patch["overdueOnly"]).toBe(false);
      expect(patch["inactiveOnly"]).toBe(false);
      expect(patch["prioritySetOnly"]).toBe(false);
      expect(fixture.componentInstance.workDoneEventType()).toBeNull();

      fixture.destroy();
    });
  });

});

