import { createComponentFixture } from "../../../test/component-fixture";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { WireCardSummary } from "@kanera/shared/events";
import { describe, expect, it } from "vitest";
import { NotificationsService } from "../../core/notifications/notifications.service";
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
  async function configure() {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        BoardMenuCoordinator,
        provideRouter([]),
        { provide: BoardState, useValue: boardStateStub() },
        { provide: NotificationsService, useValue: { isWatchingCard: () => false, reminderFor: () => null, isWatchingBoard: () => false, cardUnreadCount: () => 0 } },
        { provide: WorkspaceService, useValue: { workspaceIdForBoard: () => "workspace-1" } },
      ],
    }).overrideComponent(CardComponent, { set: { template: "", imports: [] } });
    await TestBed.compileComponents();
  }

  it("uses source-card permission and workspace overrides on consolidated boards", async () => {
    await configure();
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

  it("does not mark completed due dates as overdue", async () => {
    await configure();
    const fixture = createComponentFixture(CardComponent);
    fixture.componentRef.setInput("card", card({ completedAt: new Date("2026-05-21T10:00:00.000Z") }));

    expect(fixture.componentInstance.dueDateOverdue()).toBe(false);
  });

  it("memoizes custom-field badge view models with narrow fields before wide text values", async () => {
    await configure();
    const fixture = createComponentFixture(CardComponent);
    fixture.componentRef.setInput("card", card());
    fixture.componentRef.setInput("customFields", [
      { id: "f-wide", workspaceId: "workspace-1", name: "Branch", icon: "git-branch", type: "text", allowMultiple: false, position: "1", showOnCard: true, archivedAt: null, createdAt: new Date(), updatedAt: new Date(), options: [] },
      { id: "f-sel", workspaceId: "workspace-1", name: "Priority", icon: "flag", type: "select", allowMultiple: false, position: "2", showOnCard: true, archivedAt: null, createdAt: new Date(), updatedAt: new Date(), options: [{ id: "opt-1", fieldId: "f-sel", label: "High", color: "red", position: "1", archivedAt: null, createdAt: new Date(), updatedAt: new Date() }] },
      { id: "f-hidden", workspaceId: "workspace-1", name: "Hidden", icon: "eye-off", type: "text", allowMultiple: false, position: "3", showOnCard: false, archivedAt: null, createdAt: new Date(), updatedAt: new Date(), options: [] },
    ]);
    fixture.componentRef.setInput("customFieldValuesByField", new Map([
      ["f-wide", { cardId: "card-1", fieldId: "f-wide", valueText: "feature/very-long-branch-name", valueNumber: null, valueCheckbox: null, valueDate: null, valueUrl: null, valueOptionIds: null, valueUserIds: null, updatedAt: new Date() }],
      ["f-sel", { cardId: "card-1", fieldId: "f-sel", valueText: null, valueNumber: null, valueCheckbox: null, valueDate: null, valueUrl: null, valueOptionIds: ["opt-1"], valueUserIds: null, updatedAt: new Date() }],
      ["f-hidden", { cardId: "card-1", fieldId: "f-hidden", valueText: "secret", valueNumber: null, valueCheckbox: null, valueDate: null, valueUrl: null, valueOptionIds: null, valueUserIds: null, updatedAt: new Date() }],
    ]));

    const badges = fixture.componentInstance.badgeViewModels();
    expect(badges.map((b) => b.field.id)).toEqual(["f-sel", "f-wide"]);
    expect(badges[0]!.tooltip).toBe("Priority · High");
    expect(badges[0]!.selectedOptions.map((o) => o.id)).toEqual(["opt-1"]);
    expect(badges[1]!.wide).toBe(true);
    expect(badges[1]!.tooltip).toBe("Branch · feature/very-long-branch-name");
    expect(fixture.componentInstance.wideBadgeBreakIndex()).toBe(1);
  });
});
