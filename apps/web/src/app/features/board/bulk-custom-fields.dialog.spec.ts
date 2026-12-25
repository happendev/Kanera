import { createComponentFixture } from "../../../test/component-fixture";
import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { BoardState } from "./board-state";
import { BulkCustomFieldsDialogComponent } from "./bulk-custom-fields.dialog";

function value(cardId: string, fieldId: string, patch: Partial<CardCustomFieldValue>): CardCustomFieldValue {
  return {
    cardId,
    fieldId,
    valueText: null,
    valueNumber: null,
    valueCheckbox: null,
    valueDate: null,
    valueUrl: null,
    valueOptionIds: null,
    valueUserIds: null,
    updatedAt: new Date("2026-06-09T00:00:00.000Z"),
    ...patch,
  };
}

function textField() {
  return { id: "f1", name: "Notes", type: "text", icon: "forms", allowMultiple: false };
}

describe("BulkCustomFieldsDialogComponent", () => {
  let upsertCustomFieldValue: ReturnType<typeof vi.fn>;
  let clearCustomFieldValue: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    upsertCustomFieldValue = vi.fn();
    clearCustomFieldValue = vi.fn();
  });

  async function createComponent(options: { patch?: ReturnType<typeof vi.fn> } = {}) {
    const patch = options.patch ?? vi.fn(() => Promise.resolve({ values: [], clearedCardIds: [], skippedCardIds: [], updated: 0 }));
    TestBed.overrideComponent(BulkCustomFieldsDialogComponent, { set: { template: "", imports: [] } });
    await TestBed.configureTestingModule({
      imports: [BulkCustomFieldsDialogComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { patch, post: vi.fn(() => Promise.resolve({ customFieldValues: [] })), get: vi.fn() } },
        {
          provide: BoardState,
          useValue: {
            customFieldValuesForCard: () => new Map(),
            hasFullCfValuesForBoard: () => true,
            markCfValuesLoadedForBoard: vi.fn(),
            mergeCustomFieldValues: vi.fn(),
            upsertCustomFieldValue,
            clearCustomFieldValue,
          },
        },
      ],
    }).compileComponents();

    const fixture = createComponentFixture(BulkCustomFieldsDialogComponent);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("cardIds", ["card-1", "card-2", "card-3"]);
    fixture.componentRef.setInput("cards", [
      { id: "card-1", boardId: "board-1" },
      { id: "card-2", boardId: "board-1" },
      { id: "card-3", boardId: "board-1" },
    ]);
    fixture.componentRef.setInput("customFields", [textField()]);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("currentUserId", null);
    fixture.detectChanges();
    return { fixture, patch };
  }

  it("optimistically pushes returned values into board state and emits done", async () => {
    const returned = value("card-1", "f1", { valueText: "hello" });
    const patch = vi.fn(() => Promise.resolve({ values: [returned], clearedCardIds: ["card-2"], skippedCardIds: [], updated: 2 }));
    const { fixture } = await createComponent({ patch });
    const field = fixture.componentInstance.fields()[0]!;
    let doneEmitted = false;
    fixture.componentInstance.done.subscribe(() => (doneEmitted = true));

    fixture.componentInstance.stageScalar(field, "valueText", "hello");
    await fixture.componentInstance.apply();

    expect(upsertCustomFieldValue).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card-1", fieldId: "f1", valueText: "hello" }));
    expect(clearCustomFieldValue).toHaveBeenCalledWith("card-2", "f1");
    expect(doneEmitted).toBe(true);
  });
});
