import { describe, expect, it } from "vitest";
import { matchSegments } from "./match-highlight.component";

describe("matchSegments", () => {
  it("keeps offsets right after a character whose lower case is longer", () => {
    // "İ".toLowerCase() is two code units; per-character mapping keeps the later match aligned.
    expect(matchSegments("İstanbul team", "team")).toEqual([
      { text: "İstanbul ", match: false },
      { text: "team", match: true },
    ]);
  });

  it("treats markup in the text as plain characters", () => {
    expect(matchSegments("<b>bold</b>", "b>")).toEqual([
      { text: "<", match: false },
      { text: "b>", match: true },
      { text: "bold</", match: false },
      { text: "b>", match: true },
    ]);
  });
});
