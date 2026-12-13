import { createComponentFixture } from "../../../test/component-fixture";
import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { BoardState } from "./board-state";
import { CardQuickEditPopover } from "./card-quick-edit.popover";

function boardState(overrides: Partial<BoardState> = {}) {
  return {
    updateCard: vi.fn(),
    workspaceKind: signal<"standard" | "board" | null>("standard"),
    setCardAssignees: vi.fn(),
    setCardLabels: vi.fn(),
    labelIdsForCard: vi.fn(() => ["label-1"]),
    assigneeIdsForCard: vi.fn(() => ["user-1"]),
    cardLabels: signal([
      { id: "label-1", workspaceId: "workspace-1", name: "Urgent", color: "red", position: "1000.0000000000", archivedAt: null, createdAt: new Date(), updatedAt: new Date() },
      { id: "label-2", workspaceId: "workspace-1", name: "Backend", color: "blue", position: "2000.0000000000", archivedAt: null, createdAt: new Date(), updatedAt: new Date() },
    ]),
    members: signal([
      { userId: "user-1", displayName: "Me User", avatarUrl: null, role: "editor", source: "workspace" },
      { userId: "user-2", displayName: "Ada", avatarUrl: null, role: "editor", source: "workspace" },
    ]),
    assignableMembers: signal([
      { userId: "user-1", displayName: "Me User", avatarUrl: null, role: "editor", source: "workspace" },
      { userId: "user-2", displayName: "Ada", avatarUrl: null, role: "editor", source: "workspace" },
    ]),
    ...overrides,
  };
}

describe("CardQuickEditPopover assignee rollback", () => {
  it("toggles members optimistically and rolls back on failure", async () => {
    const api = { put: vi.fn(() => Promise.reject(new Error("nope"))), patch: vi.fn() };
    const state = boardState({ assigneeIdsForCard: vi.fn(() => ["user-1"]) } as Partial<BoardState>);
    TestBed.overrideComponent(CardQuickEditPopover, { set: { template: "", imports: [] } });
    TestBed.configureTestingModule({
      imports: [CardQuickEditPopover],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
        { provide: AuthService, useValue: { user: signal({ id: "user-1" }) } },
        { provide: BoardState, useValue: state },
      ],
    });

    const fixture = createComponentFixture(CardQuickEditPopover);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("title", "Ship tests");
    fixture.detectChanges();

    await expect(fixture.componentInstance.toggleAssignee("user-2")).rejects.toThrow("nope");

    expect(state.setCardAssignees).toHaveBeenNthCalledWith(1, "card-1", ["user-1", "user-2"]);
    expect(state.setCardAssignees).toHaveBeenNthCalledWith(2, "card-1", ["user-1"]);
  });

  it("does not submit stale removed assignee ids from quick edit", async () => {
    const api = { put: vi.fn(() => Promise.resolve({ assigneeIds: ["user-2"] })), patch: vi.fn() };
    const state = boardState({
      assigneeIdsForCard: vi.fn(() => ["removed-user", "user-1"]),
      assignableMembers: signal([
        { userId: "user-1", displayName: "Me User", avatarUrl: null, role: "editor", source: "board" },
        { userId: "user-2", displayName: "Ada", avatarUrl: null, role: "editor", source: "workspace" },
      ]),
    } as Partial<BoardState>);
    TestBed.overrideComponent(CardQuickEditPopover, { set: { template: "", imports: [] } });
    TestBed.configureTestingModule({
      imports: [CardQuickEditPopover],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
        { provide: AuthService, useValue: { user: signal({ id: "user-1" }) } },
        { provide: BoardState, useValue: state },
      ],
    });

    const fixture = createComponentFixture(CardQuickEditPopover);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("title", "Ship tests");
    fixture.detectChanges();

    await fixture.componentInstance.toggleAssignee("user-2");

    expect(api.put).toHaveBeenCalledWith("/cards/card-1/assignees", { userIds: ["user-1", "user-2"] });
    expect(state.setCardAssignees).toHaveBeenCalledWith("card-1", ["user-1", "user-2"]);
  });
});
