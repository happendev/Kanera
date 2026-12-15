import { provideZonelessChangeDetection, signal } from "@angular/core";
import type { ComponentFixture } from "@angular/core/testing";
import { TestBed } from "@angular/core/testing";
import type { GlobalWorkDoneQuery, WorkDoneEvent, WorkDoneResponse } from "@kanera/shared/dto";
import type { WireCardSummary } from "@kanera/shared/events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../../core/api/api.client";
import { BoardMenuCoordinator } from "../board-menu-coordinator.service";
import { BoardState } from "../board-state";
import { WorkDoneViewComponent } from "./work-done-view.component";

function cardSummary(overrides: Partial<WireCardSummary> & { id: string; title: string }): WireCardSummary {
  return {
    listId: "list-1",
    boardId: "board-1",
    position: "1000.0000000000",
    dueDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    completedAt: null,
    archivedAt: null,
    coverAttachmentId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    hasDescription: false,
    commentCount: 0,
    attachmentCount: 0,
    checklistDoneCount: 0,
    checklistTotalCount: 0,
    coverUrl: null,
    labelIds: [],
    assigneeIds: [],
    customFieldValues: [],
    ...overrides,
  } as WireCardSummary;
}

/**
 * Events must be stamped in the runner's local zone: the view buckets rows by local calendar day, so
 * a hardcoded UTC string would land on a different day depending on where the suite runs.
 */
function todayAt(hour: number, minute = 0): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).toISOString();
}

describe("WorkDoneViewComponent", () => {
  let fixture: ComponentFixture<WorkDoneViewComponent>;
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    window.localStorage.clear();
    api = { get: vi.fn(), post: vi.fn() };
    const boardState = {
      inProgressEnabled: signal(true),
      cardLabels: signal([{ id: "label-1", name: "Billing", color: "blue" }]),
      members: signal([{ userId: "user-1", displayName: "Ada", avatarUrl: null, role: "editor", source: "workspace" }]),
      customFields: signal([]),
    };

    await TestBed.configureTestingModule({
      imports: [WorkDoneViewComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
        { provide: BoardState, useValue: boardState },
        // Row label chips reuse k-card-labels, which reads the shared compress-labels toggle. All
        // both host pages provide it; the test scope must too.
        BoardMenuCoordinator,
      ],
    }).compileComponents();
  });

  async function render(response: WorkDoneResponse, inputs?: Record<string, unknown>) {
    // Both the timeline and the activity-strip summary go through the same client; the strip's
    // response shape is ignored by these assertions.
    api.get.mockResolvedValue(response);
    api.post.mockResolvedValue(response);
    fixture = TestBed.createComponent(WorkDoneViewComponent);
    fixture.componentRef.setInput("scope", "board");
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("lists", [
      { id: "list-1", name: "To Do", color: null, icon: null },
      { id: "list-2", name: "Done", color: null, icon: null },
    ]);
    for (const [key, value] of Object.entries(inputs ?? {})) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  /** Only the timeline request, ignoring the strip's `/summary` call. */
  function timelineGetUrl(): string | undefined {
    return api.get.mock.calls.map((call) => call[0] as string).find((url) => !url.includes("/summary"));
  }

  const createdEvent: WorkDoneEvent = {
    id: "act-created",
    type: "created",
    at: todayAt(8),
    card: cardSummary({ id: "card-1", title: "Ship it" }),
    boardId: "board-1",
    listId: "list-1",
    actorUserId: "user-1",
    actorAvatarUserId: "user-1",
    actorName: "Ada",
    actorAvatarUrl: null,
    agentName: null,
  };
  const movedEvent: WorkDoneEvent = {
    id: "act-moved",
    type: "moved",
    at: todayAt(9),
    card: cardSummary({ id: "card-1", title: "Ship it", listId: "list-2" }),
    boardId: "board-1",
    listId: "list-2",
    actorUserId: "user-2",
    actorAvatarUserId: "user-2",
    actorName: "Bob",
    actorAvatarUrl: null,
    agentName: null,
    listPath: ["list-1", "list-2"],
  };
  const completedEvent: WorkDoneEvent = {
    id: "act-completed",
    type: "completed",
    at: todayAt(10),
    card: cardSummary({ id: "card-2", title: "Wrap up" }),
    boardId: "board-1",
    listId: "list-2",
    actorUserId: "user-1",
    actorAvatarUserId: "user-1",
    actorName: "Ada",
    actorAvatarUrl: null,
    agentName: null,
  };
  const checklistEvent: WorkDoneEvent = {
    id: "checklistItem:item-1",
    type: "checklistItemCompleted",
    at: todayAt(11),
    card: cardSummary({ id: "card-3", title: "Release" }),
    boardId: "board-1",
    listId: "list-2",
    itemId: "item-1",
    text: "Verify production deploy",
    checklistId: "checklist-1",
    checklistTitle: "Release checks",
    completedByUserId: "user-1",
    completedByName: "Ada",
    completedByAvatarUrl: null,
  };

  it("preserves history on a failed background refresh but shows loading for a new query", async () => {
    const root = await render({ events: [createdEvent] });
    api.get.mockRejectedValue(new Error("offline"));
    fixture.componentRef.setInput("refreshVersion", 1);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.error()).toBeNull();
    expect(root.textContent).toContain("Ship it");

    fixture.componentRef.setInput("searchQuery", "another card");
    fixture.detectChanges();
    expect(fixture.componentInstance.loading()).toBe(true);
    expect(root.querySelector(".wd-skeleton-stream")).not.toBeNull();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.error()).toBe("Work history could not be loaded."));
  });

  it("credits only the people who did the work, never the card's assignees", async () => {
    // Bob did it; Ada owns it. This view answers "what happened", so only Bob is on the row.
    const native = await render({
      events: [{
        ...completedEvent,
        actorUserId: "user-2",
        actorAvatarUserId: "user-2",
        actorName: "Bob",
        card: cardSummary({ id: "card-2", title: "Wrap up", assigneeIds: ["user-1"] }),
      }],
    });

    expect(native.querySelectorAll(".wd-actors k-avatar")).toHaveLength(1);
    expect(native.querySelector(".wd-assignees")).toBeNull();
  });

  it("requests the selected period with the viewer's time zone", async () => {
    await render({ events: [] });

    const url = timelineGetUrl()!;
    const params = new URLSearchParams(url.slice(url.indexOf("?") + 1));
    // The default 7-day preset spans 7 local days, sent as an exclusive upper bound.
    const from = new Date(params.get("from")!);
    const to = new Date(params.get("to")!);
    expect(Math.round((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000))).toBe(7);
    expect(params.get("timeZone")).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("sends list, label and member filters to the strip so it cannot overstate the timeline", async () => {
    await render({ events: [] }, {
      filterListIds: ["list-2"],
      filterLabelIds: ["label-1"],
      filterMemberIds: ["user-1"],
    });

    const summaryUrl = api.get.mock.calls.map((call) => call[0] as string).find((url) => url.includes("/summary"))!;
    const params = new URLSearchParams(summaryUrl.slice(summaryUrl.indexOf("?") + 1));
    // An aggregate cannot be narrowed client-side, so these have to reach the server.
    expect(params.getAll("listIds")).toEqual(["list-2"]);
    expect(params.getAll("labelIds")).toEqual(["label-1"]);
    expect(params.getAll("actorIds")).toEqual(["user-1"]);
  });

  it("loads global work-done with the lens, accessible scope, and current filters", async () => {
    await render({ events: [createdEvent] }, {
      scope: "global",
      boardId: null,
      globalLens: "team",
      globalScope: {
        allAccessible: false,
        organisationIds: [],
        workspaceIds: ["workspace-1"],
        boardIds: [],
      },
      globalFilters: {
        q: "ship",
        assigneeIds: ["user-1"],
        listIds: [],
        labelIds: [],
        customFieldConditions: [],
        completion: "active",
        unassignedOnly: false,
        dueFrom: null,
        dueTo: null,
        overdueOnly: false,
        dueSoonOnly: false,
        completedOnly: false,
        overdueChecklistOnly: false,
        unreadOnly: false,
        archived: false,
        completedFrom: null,
        completedTo: null,
      },
    });

    const call = api.post.mock.calls
      .find(([url]) => url === "/work/work-done/query") as [string, GlobalWorkDoneQuery] | undefined;
    expect(call?.[1].lens).toBe("team");
    expect(call?.[1].scope?.workspaceIds).toEqual(["workspace-1"]);
    expect(call?.[1].filters?.q).toBe("ship");
    expect(call?.[1].filters?.assigneeIds).toEqual(["user-1"]);
    expect(call?.[1].timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    // The strip goes to its own aggregate endpoint under the same lens and scope.
    const summaryCall = api.post.mock.calls.find(([url]) => url === "/work/work-done/summary/query");
    expect(summaryCall).toBeDefined();
  });

  it("member filter keeps card events by actor and checklist events by completedBy", async () => {
    // movedEvent's actor is user-2; created/completed/checklist are user-1.
    const native = await render(
      { events: [checklistEvent, completedEvent, movedEvent, createdEvent] },
      { filterMemberIds: ["user-1"] },
    );

    const titles = Array.from(native.querySelectorAll(".wd-card-title")).map((el) => el.textContent?.trim());
    // Ship it survives via its created event; the moved event (user-2) is filtered out, so its row
    // no longer shows a move path.
    expect(titles).toEqual(["Release", "Wrap up", "Ship it"]);
    expect(native.querySelector(".wd-chip--moved")).toBeNull();
  });

  it("member filter keeps an automation's completion for the card's assignees only", async () => {
    // A "move to Done" automation records the completion with no person behind it; the server
    // credits it to the assignees, so the filtered rows must too or they fall short of the strip.
    type CompletedEvent = Extract<WorkDoneEvent, { type: "completed" }>;
    const automated = (id: string, title: string, assigneeIds: string[]): CompletedEvent => ({
      ...(completedEvent as CompletedEvent),
      id: `act-${id}`,
      card: cardSummary({ id, title, assigneeIds }),
      actorUserId: null,
      actorAvatarUserId: null,
      actorName: "Kanera",
    });
    // An agent's completion is credited to whoever it acted for, never to the card's assignees, and an
    // automation's move is nobody's delivery, so neither stays for user-1.
    const byAgent: CompletedEvent = { ...automated("card-6", "Agent closed mine", ["user-1"]), agentName: "Claude" };
    const automatedMove: WorkDoneEvent = {
      ...(movedEvent as Extract<WorkDoneEvent, { type: "moved" }>),
      id: "act-automated-move",
      card: cardSummary({ id: "card-7", title: "Moved mine by automation", assigneeIds: ["user-1"] }),
      actorUserId: null,
      actorAvatarUserId: null,
      actorName: "Kanera",
    };
    const native = await render(
      { events: [automated("card-4", "Mine by automation", ["user-3", "user-1"]), automated("card-5", "Theirs by automation", ["user-2"]), byAgent, automatedMove] },
      { filterMemberIds: ["user-1"] },
    );

    const titles = Array.from(native.querySelectorAll(".wd-card-title")).map((el) => el.textContent?.trim());
    expect(titles).toEqual(["Mine by automation"]);
  });
});
