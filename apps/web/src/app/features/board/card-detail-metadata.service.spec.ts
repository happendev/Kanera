import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WireCardSummary } from "@kanera/shared/events";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { CompletionWarningService } from "../../shared/completion-warning.service";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { ToastService } from "../../shared/toast.service";
import { BoardState } from "./board-state";
import { CardDetailMetadataService, type CardDetailMetadataHost } from "./card-detail-metadata.service";

const LISTS = [
  { id: "list-b", name: "Doing", position: "2000" },
  { id: "list-a", name: "To do", position: "1000" },
  { id: "list-c", name: "Done", position: "3000" },
];

function setup(listId: string, canEdit = true) {
  const api = { post: vi.fn(async () => ({})) };
  const sendCardMove = vi.fn(async (_id: string, _listId: string, _position: string, request: () => Promise<unknown>) => request());
  TestBed.configureTestingModule({
    providers: [
      CardDetailMetadataService,
      { provide: ApiClient, useValue: api },
      { provide: MinuteClockService, useValue: { now: signal(0) } },
      { provide: CompletionWarningService, useValue: {} },
      {
        provide: BoardState,
        // Render order, already sorted and without archived lists, as BoardState.visibleLists() returns it.
        useValue: { visibleLists: () => [LISTS[1], LISTS[0], LISTS[2]], lists: () => LISTS, positionForCardDrop: vi.fn(() => "9000"), sendCardMove },
      },
    ],
  });
  const service = TestBed.inject(CardDetailMetadataService);
  service.attach({
    card: signal({ id: "card-1", listId } as WireCardSummary),
    canEdit: signal(canEdit),
  } as unknown as CardDetailMetadataHost);
  return { service, api, sendCardMove };
}

describe("CardDetailMetadataService.moveToAdjacentList", () => {
  it("moves the card to the next and previous list in board order through the picker's move", async () => {
    const next = setup("list-b");
    next.service.moveToAdjacentList(1);
    await vi.waitFor(() => expect(next.api.post).toHaveBeenCalledWith("/cards/card-1/move", { listId: "list-c", beforeCardId: null }));
    expect(next.sendCardMove).toHaveBeenCalledWith("card-1", "list-c", "9000", expect.any(Function));

    TestBed.resetTestingModule();
    const previous = setup("list-b");
    previous.service.moveToAdjacentList(-1);
    await vi.waitFor(() => expect(previous.api.post).toHaveBeenCalledWith("/cards/card-1/move", { listId: "list-a", beforeCardId: null }));
  });

  it("does nothing past either end, for a list the board does not show, or without edit access", () => {
    const first = setup("list-a");
    first.service.moveToAdjacentList(-1);
    expect(first.sendCardMove).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    const last = setup("list-c");
    last.service.moveToAdjacentList(1);
    expect(last.sendCardMove).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    const archived = setup("list-archived");
    archived.service.moveToAdjacentList(1);
    expect(archived.sendCardMove).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    const readOnly = setup("list-a", false);
    readOnly.service.moveToAdjacentList(1);
    expect(readOnly.sendCardMove).not.toHaveBeenCalled();
    expect(TestBed.inject(ToastService).messages()).toEqual([]);
  });
});
