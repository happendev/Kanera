import { describe, expect, it } from "vitest";
import { autoTitleFromMarkdown, scratchpadMatchLine, scratchpadPlainLines } from "./scratchpad-text";

// Pure string edge cases: a wrong strip shows up as a page named "- [ ] **Call**" or a search that
// misses words behind Markdown syntax, neither of which an E2E run would exercise across these shapes.
describe("scratchpad text", () => {
  it("names a page after its first line without Markdown syntax", () => {
    expect(autoTitleFromMarkdown("# Weekly *plan*\n\nbody")).toBe("Weekly plan");
    expect(autoTitleFromMarkdown("- [ ] Call **Sam** about [the deck](https://x.test)")).toBe("Call Sam about the deck");
    expect(autoTitleFromMarkdown("1. First\n2. Second")).toBe("First");
    expect(autoTitleFromMarkdown("> quoted `code`")).toBe("quoted code");
    expect(autoTitleFromMarkdown("  - [x] done item")).toBe("done item");
  });

  it("keeps identifiers that only look like emphasis", () => {
    expect(autoTitleFromMarkdown("rename user_id to owner_id")).toBe("rename user_id to owner_id");
    expect(autoTitleFromMarkdown("2*3 is 6")).toBe("2*3 is 6");
  });

  it("skips lines with no words: images, fences, blank lines", () => {
    expect(autoTitleFromMarkdown("![shot](https://x.test/a.png)\n\nAfter the image")).toBe("After the image");
    expect(autoTitleFromMarkdown("```\nconst a = 1;\n```")).toBe("const a = 1;");
    expect(autoTitleFromMarkdown("")).toBe("");
    expect(autoTitleFromMarkdown("![only an image](https://x.test/a.png)")).toBe("");
  });

  it("shortens a long first line at a word boundary", () => {
    const long = "word ".repeat(40).trim();
    const title = autoTitleFromMarkdown(long);
    expect(title.length).toBeLessThanOrEqual(81);
    expect(title.endsWith("word…")).toBe(true);
  });

  it("reads table rows as words and drops the rule line", () => {
    expect(scratchpadPlainLines("| a | b |\n| --- | --- |\n| c | d |")).toEqual(["a b", "c d"]);
  });

  it("finds the line that holds every search word", () => {
    const markdown = "Groceries\n\n- [ ] oat milk\n- [ ] call the **bank** about fees";
    expect(scratchpadMatchLine(markdown, ["bank", "fees"])).toBe("call the bank about fees");
    expect(scratchpadMatchLine(markdown, ["milk", "fees"])).toBeNull();
    expect(scratchpadMatchLine(markdown, [])).toBeNull();
  });
});
