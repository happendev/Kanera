import { describe, expect, it } from "vitest";
import { matchesCfConditions } from "./filter.util";
import type { CfFilterCondition } from "./filter.types";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import type { AnyCustomField } from "./table-view.types";

const FIELD_ID = "field-1";

function customField(type: AnyCustomField["type"]): AnyCustomField {
  return {
    id: FIELD_ID,
    workspaceId: "w1",
    name: "Field",
    icon: "forms",
    type,
    position: "1000.0000000000",
    showOnCard: true,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as AnyCustomField;
}

function fieldsById(type: AnyCustomField["type"]): Map<string, AnyCustomField> {
  return new Map([[FIELD_ID, customField(type)]]);
}

function fieldValue(value: Partial<CardCustomFieldValue>): CardCustomFieldValue {
  return {
    cardId: "c1",
    fieldId: FIELD_ID,
    valueText: null,
    valueNumber: null,
    valueCheckbox: null,
    valueDate: null,
    valueUrl: null,
    valueOptionIds: null,
    valueUserIds: null,
    updatedAt: new Date(),
    ...value,
  };
}

function valuesFor(value: CardCustomFieldValue | null): Map<string, Map<string, CardCustomFieldValue>> {
  const map = new Map<string, Map<string, CardCustomFieldValue>>();
  if (value) map.set("c1", new Map([[FIELD_ID, value]]));
  return map;
}

/** Evaluate a single condition against one stored value for a field of `type`. */
function match(
  type: AnyCustomField["type"],
  condition: Omit<CfFilterCondition, "fieldId">,
  value: Partial<CardCustomFieldValue> | null,
): boolean {
  return matchesCfConditions(
    "c1",
    [{ fieldId: FIELD_ID, ...condition }],
    fieldsById(type),
    valuesFor(value ? fieldValue(value) : null),
  );
}

describe("matchesCfConditions", () => {
  it("ignores conditions whose field no longer exists", () => {
    const condition: CfFilterCondition = { fieldId: "missing", op: "equals", value: "x" };
    expect(matchesCfConditions("c1", [condition], fieldsById("text"), valuesFor(null))).toBe(true);
  });

  it("ANDs multiple conditions", () => {
    const fields = new Map<string, AnyCustomField>([
      ["a", { ...customField("text"), id: "a" } as AnyCustomField],
      ["b", { ...customField("number"), id: "b" } as AnyCustomField],
    ]);
    const values = new Map([["c1", new Map([
      ["a", fieldValue({ fieldId: "a", valueText: "hi" })],
      ["b", fieldValue({ fieldId: "b", valueNumber: "5" })],
    ])]]);
    const pass: CfFilterCondition[] = [
      { fieldId: "a", op: "contains", value: "hi" },
      { fieldId: "b", op: "gt", value: "3" },
    ];
    const fail: CfFilterCondition[] = [
      { fieldId: "a", op: "contains", value: "hi" },
      { fieldId: "b", op: "gt", value: "10" },
    ];
    expect(matchesCfConditions("c1", pass, fields, values)).toBe(true);
    expect(matchesCfConditions("c1", fail, fields, values)).toBe(false);
  });

  it("text and url contains is case-insensitive, equals is trimmed, and an empty operand is inactive", () => {
    for (const type of ["text", "url"] as const) {
      const column = type === "text" ? "valueText" : "valueUrl";
      expect(match(type, { op: "contains", value: "BRU" }, { [column]: "february bruary" })).toBe(true);
      expect(match(type, { op: "equals", value: "february 2026" }, { [column]: " February 2026 " })).toBe(true);
      expect(match(type, { op: "contains", value: "" }, { [column]: "anything" })).toBe(true);
    }
  });

  it("compares numbers numerically, and a missing value fails a comparison", () => {
    expect(match("number", { op: "gt", value: "9" }, { valueNumber: "10" })).toBe(true);
    expect(match("number", { op: "gt", value: "5" }, null)).toBe(false);
    expect(match("number", { op: "gt", value: "" }, { valueNumber: "1" })).toBe(true);
  });

  it("date between is inclusive at both ends, and a missing date fails", () => {
    expect(match("date", { op: "between", value: "2026-02-01", value2: "2026-02-28" }, { valueDate: "2026-02-01" })).toBe(true);
    expect(match("date", { op: "between", value: "2026-02-01", value2: "2026-02-28" }, { valueDate: "2026-02-28" })).toBe(true);
    expect(match("date", { op: "between", value: "2026-02-01", value2: "2026-02-28" }, { valueDate: "2026-03-01" })).toBe(false);
    expect(match("date", { op: "on", value: "2026-02-01" }, null)).toBe(false);
  });

  it("unchecked matches false or missing, never true", () => {
    expect(match("checkbox", { op: "unchecked" }, { valueCheckbox: false })).toBe(true);
    expect(match("checkbox", { op: "unchecked" }, null)).toBe(true);
    expect(match("checkbox", { op: "unchecked" }, { valueCheckbox: true })).toBe(false);
  });

  it("select and user isAnyOf intersects and isNoneOf excludes", () => {
    for (const type of ["select", "user"] as const) {
      const column = type === "select" ? "valueOptionIds" : "valueUserIds";
      expect(match(type, { op: "isAnyOf", ids: ["a", "b"] }, { [column]: ["b", "c"] })).toBe(true);
      expect(match(type, { op: "isAnyOf", ids: ["a"] }, { [column]: ["b", "c"] })).toBe(false);
      expect(match(type, { op: "isNoneOf", ids: ["b"] }, { [column]: ["b", "c"] })).toBe(false);
    }
  });
});
