import { ToastService } from "../../shared/toast.service";
import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WireCardSummary } from "@kanera/shared/events";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { BoardState } from "./board-state";
import { BulkCardActionsMenuPopover } from "./bulk-card-actions-menu.popover";

function card(id: string, boardId: string, listId = "list-1"): WireCardSummary {
  return {
    id,
    workspaceId: "workspace-1",
    organisationKey: "0123456789ABCDEF",
    number: 1,
    key: "WORK-1",
    boardId,
    listId,
    title: id,
    position: "1000.0000000000",
    dueDateLocalDate: null,
    startDateLocalDate: null,
    recurrence: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    completedAt: null,
    archivedAt: null,
    inProgressSince: null,
    inProgressSeconds: 0,
    coverAttachmentId: null,
    createdAt: new Date("2026-06-09T00:00:00.000Z"),
    updatedAt: new Date("2026-06-09T00:00:00.000Z"),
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
}

describe("BulkCardActionsMenuPopover", () => {
  async function createComponent(options: {
    patch?: ReturnType<typeof vi.fn>;
  } = {}) {
    const patch = options.patch ?? vi.fn(() => Promise.resolve({ cards: [] }));
    TestBed.overrideComponent(BulkCardActionsMenuPopover, { set: { template: "", imports: [] } });
    await TestBed.configureTestingModule({
      imports: [BulkCardActionsMenuPopover],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { patch, post: vi.fn(() => Promise.resolve({ cards: [] })), get: vi.fn(() => Promise.resolve([])) } },
        {
          provide: BoardState,
          useValue: {
            updateCard: vi.fn(),
            labelIdsForCard: vi.fn(() => []),
            assigneeIdsForCard: vi.fn(() => []),
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(BulkCardActionsMenuPopover);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("cardIds", ["card-1", "card-2", "card-3"]);
    fixture.componentRef.setInput("cards", [card("card-1", "board-1"), card("card-2", "board-2"), card("card-3", "board-1")]);
    fixture.componentRef.setInput("lists", []);
    fixture.componentRef.setInput("labels", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("sourceWorkspaceId", "workspace-1");
    fixture.componentRef.setInput("currentUserId", null);
    fixture.componentRef.setInput("anchorPoint", { x: 20, y: 20 });
    fixture.detectChanges();
    return { fixture, patch };
  }

  it("confirms only after all board batches succeed", async () => {
    let finish!: (value: { cards: never[] }) => void;
    const patch = vi.fn().mockResolvedValueOnce({ cards: [] }).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { fixture } = await createComponent({ patch });
    const toasts = TestBed.inject(ToastService);
    const pending = fixture.componentInstance.archive(new MouseEvent("click"));
    await Promise.resolve();
    expect(toasts.messages().map((toast) => toast.variant)).toEqual(["loading"]);
    const loadingId = toasts.messages()[0]!.id;
    finish({ cards: [] });
    await pending;
    expect(toasts.messages().map((toast) => toast.message)).toEqual(["3 cards archived."]);
    expect(toasts.messages()[0]!.id).toBe(loadingId);
    // Bulk archive cannot restore: Undo uses the supported single-card endpoint for each id.
    expect(toasts.messages()[0]!.action?.label).toBe("Undo");
    patch.mockResolvedValue(card("restored", "board-1"));
    toasts.messages()[0]!.action!.run();
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(5));
    expect(patch.mock.calls.slice(2)).toEqual([
      ["/cards/card-1/archive", { archived: false }],
      ["/cards/card-3/archive", { archived: false }],
      ["/cards/card-2/archive", { archived: false }],
    ]);
    expect(toasts.messages()).toEqual([]);
  });

  it("does not announce success when a later board batch fails", async () => {
    const patch = vi.fn().mockResolvedValueOnce({ cards: [] }).mockRejectedValueOnce(new Error("Failed"));
    const { fixture } = await createComponent({ patch });
    await fixture.componentInstance.archive(new MouseEvent("click"));
    expect(TestBed.inject(ToastService).messages().map((toast) => toast.variant)).toEqual(["error"]);
    expect(TestBed.inject(ToastService).messages()[0]!.action).toBeUndefined();
  });

  it("splits board-scoped bulk requests when selected cards span boards", async () => {
    const patch = vi.fn(() => Promise.resolve({ cards: [] }));
    const { fixture } = await createComponent({ patch });

    await fixture.componentInstance.setCompletion({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent, true);

    expect(patch).toHaveBeenCalledWith("/boards/board-1/cards/bulk/completion", { cardIds: ["card-1", "card-3"], completed: true });
    expect(patch).toHaveBeenCalledWith("/boards/board-2/cards/bulk/completion", { cardIds: ["card-2"], completed: true });
  });

  it("batches list-wide selections to the API bulk limit", async () => {
    const patch = vi.fn((_url: string, _body: unknown) => Promise.resolve({ cards: [] }));
    const { fixture } = await createComponent({ patch });
    const cards = Array.from({ length: 201 }, (_, i) => card(`card-${i}`, "board-1"));
    fixture.componentRef.setInput("cardIds", cards.map((item) => item.id));
    fixture.componentRef.setInput("cards", cards);

    await fixture.componentInstance.setCompletion({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent, true);

    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[0]?.[1]).toEqual({ cardIds: cards.slice(0, 200).map((item) => item.id), completed: true });
    expect(patch.mock.calls[1]?.[1]).toEqual({ cardIds: ["card-200"], completed: true });
  });
});
