import { createComponentFixture } from "../../../test/component-fixture";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { WireCardSummary } from "@kanera/shared/events";
import { describe, expect, it } from "vitest";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { BoardState } from "./board-state";
import { BoardMenuCoordinator } from "./board-menu-coordinator.service";
import { CardComponent } from "./card.component";

function card(overrides: Partial<WireCardSummary> = {}): WireCardSummary {
  return {
    id: "card-1",
    workspaceId: "workspace-1",
    number: 1,
    key: "WORK-1",
    listId: "list-1",
    boardId: "board-1",
    title: "Ship tests",
    position: "1000.0000000000",
    dueDateLocalDate: "2026-05-20",
    startDateLocalDate: null,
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

function boardStateStub() {
  return {
    inProgressEnabled: signal(true),
    canEdit: signal(false),
    canEditRole: signal(false),
    inactiveCardsDays: signal(14),
    isCardChecklistExpanded: () => false,
    checklistsForCard: () => [],
    liveAgentRunsForCard: () => [],
  };
}

describe("CardComponent", () => {
  function configure() {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        BoardMenuCoordinator,
        provideRouter([]),
        { provide: BoardState, useValue: boardStateStub() },
        { provide: NotificationsService, useValue: { isWatchingCard: () => false, reminderFor: () => null, isWatchingBoard: () => false, cardUnreadCount: () => 0 } },
        { provide: WorkspaceService, useValue: { workspaceIdForBoard: () => "workspace-1" } },
      ],
    });
  }

  it("uses source-card permission and workspace overrides on consolidated boards", () => {
    configure();
    const fixture = createComponentFixture(CardComponent);
    fixture.componentRef.setInput("card", card());
    fixture.componentRef.setInput("canEditOverride", true);
    fixture.componentRef.setInput("canEditRoleOverride", true);
    fixture.componentRef.setInput("workspaceIdOverride", "source-workspace");
    fixture.componentRef.setInput("sourceListsOverride", [{ id: "source-list", name: "Source list" }]);
    fixture.detectChanges();

    expect(fixture.componentInstance.canEdit()).toBe(true);
    expect(fixture.componentInstance.canEditRole()).toBe(true);
    expect(fixture.componentInstance.workspaceId()).toBe("source-workspace");
    expect(fixture.componentInstance.sourceLists()).toEqual([{ id: "source-list", name: "Source list" }]);
  });

  it("does not mark completed due dates as overdue", () => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        BoardMenuCoordinator,
        { provide: BoardState, useValue: boardStateStub() },
        { provide: NotificationsService, useValue: { isWatchingCard: () => false, reminderFor: () => null, isWatchingBoard: () => false, cardUnreadCount: () => 0 } },
        { provide: WorkspaceService, useValue: { workspaceIdForBoard: () => "workspace-1" } },
      ],
    })
      .overrideComponent(CardComponent, { set: { template: "" } });

    const fixture = createComponentFixture(CardComponent);
    fixture.componentRef.setInput("card", card({ completedAt: new Date("2026-05-21T10:00:00.000Z") }));

    expect(fixture.componentInstance.dueDateOverdue()).toBe(false);
  });

  // Days late counts calendar days, not elapsed 24-hour periods: an "any time" due date only falls
  // due at the end of its day, so elapsed time alone reads one day short.
  it("says how many calendar days late an overdue card is", () => {
    const now = signal(new Date(2026, 4, 20, 9, 0).getTime());
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        BoardMenuCoordinator,
        { provide: BoardState, useValue: boardStateStub() },
        { provide: MinuteClockService, useValue: { now } },
        { provide: NotificationsService, useValue: { isWatchingCard: () => false, reminderFor: () => null, isWatchingBoard: () => false, cardUnreadCount: () => 0 } },
        { provide: WorkspaceService, useValue: { workspaceIdForBoard: () => "workspace-1" } },
      ],
    })
      .overrideComponent(CardComponent, { set: { template: "" } });

    const fixture = createComponentFixture(CardComponent);
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    fixture.componentRef.setInput("card", card({ dueDateLocalDate: "2026-05-10", dueDateSlot: "anyTime", dueDateTimezone: timezone }));
    expect(fixture.componentInstance.dueLabel()).toBe("10 days late");
    expect(fixture.componentInstance.dueTooltip()).toContain("Due ");

    fixture.componentRef.setInput("card", card({ dueDateLocalDate: "2026-05-19", dueDateSlot: "anyTime", dueDateTimezone: timezone }));
    expect(fixture.componentInstance.dueLabel()).toBe("1 day late");

    // Not yet due: the date itself, with no tooltip repeating it.
    fixture.componentRef.setInput("card", card({ dueDateLocalDate: "2026-05-25", dueDateSlot: "anyTime", dueDateTimezone: timezone }));
    expect(fixture.componentInstance.dueLabel()).not.toMatch(/late/);
    expect(fixture.componentInstance.dueTooltip()).toBeNull();
  });
});
