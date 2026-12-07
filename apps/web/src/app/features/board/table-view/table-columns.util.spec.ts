import { describe, expect, it } from "vitest";
import { applySavedColumnOrder } from "./table-columns.util";

describe("table column helpers", () => {
  // A saved order must survive a column being removed or added since it was saved.
  it("applies a saved order, drops unknown ids, and appends new columns", () => {
    expect(applySavedColumnOrder(["status", "due", "cf:new"], ["due", "missing", "status"]))
      .toEqual(["due", "status", "cf:new"]);
  });
});
