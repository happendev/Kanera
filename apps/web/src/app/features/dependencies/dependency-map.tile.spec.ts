import { expandCardSummary, type WireCustomField } from "@kanera/shared/events";
import { describe, expect, it } from "vitest";
import { tileContent } from "./dependency-map.tile";

/**
 * Failure mode: a tile shows a field from another workspace (tenancy leak), or an unchecked
 * checkbox / empty value that should be hidden.
 */

const NOW = new Date("2026-10-19T12:00:00Z");

function field(id: string, type: WireCustomField["type"], extra: Partial<WireCustomField> = {}): WireCustomField {
  return {
    id, workspaceId: "ws", name: id, icon: "forms", type, allowMultiple: false, position: "1", showOnCard: true,
    archivedAt: null, createdAt: NOW, updatedAt: NOW, options: [], ...extra,
  };
}

function card(values: Record<string, Partial<{ valueText: string; valueNumber: string; valueCheckbox: boolean; valueOptionIds: string[] }>>, labelIds: string[] = []) {
  return expandCardSummary({
    id: "c", workspaceId: "ws", organisationKey: "acme", number: 1, key: "K-1", listId: "l", boardId: "b", title: "Card",
    position: "1", createdAt: NOW, updatedAt: NOW, labelIds,
    customFieldValues: Object.entries(values).map(([fieldId, value]) => ({ cardId: "c", fieldId, updatedAt: NOW, ...value })),
  });
}

describe("tileContent", () => {
  const labels = new Map([["red", { id: "red", name: "Urgent", color: "red" }]]);

  it("shows only fields with a value, from the card's own workspace, in field order", () => {
    const fields = new Map([
      ["ws", [field("done", "checkbox"), field("todo", "checkbox"), field("size", "number"), field("note", "text"), field("stage", "select", {
        options: [{ id: "o1", fieldId: "stage", label: "Beta", color: "blue", position: "1", archivedAt: null, createdAt: NOW, updatedAt: NOW }],
      })]],
      ["other", [field("foreign", "text", { workspaceId: "other" })]],
    ]);
    const content = tileContent(card({
      done: { valueCheckbox: true }, todo: { valueCheckbox: false }, size: { valueNumber: "1500" }, note: { valueText: "  " },
      stage: { valueOptionIds: ["o1"] }, foreign: { valueText: "leak" },
    }, ["red", "gone"]), labels, fields);
    expect(content.labels.map((label) => label.name)).toEqual(["Urgent"]);
    expect(content.fields.map((entry) => entry.id)).toEqual(["done", "size", "stage"]);
    expect(content.fields[0]!.text).toBeNull();
    expect(content.fields[2]!.chips).toEqual([{ id: "o1", label: "Beta", color: "blue" }]);
  });
});
