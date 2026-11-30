import { describe, expect, it } from "vitest";
import { descriptionDiff, hasDescriptionChanges, markInlineChanges, type DescriptionDiffSegment } from "./description-diff";

function of(segments: DescriptionDiffSegment[], kind: DescriptionDiffSegment["kind"]): string[] {
  return segments.filter((segment) => segment.kind === kind).map((segment) => segment.markdown);
}

function marks(fromHtml: string, toHtml: string) {
  const doc = new DOMParser().parseFromString(markInlineChanges(fromHtml, toHtml), "text/html");
  const texts = (selector: string) => [...doc.querySelectorAll(selector)].map((node) => node.textContent);
  return {
    inserted: texts("ins.k-diff-ins"),
    deleted: texts("del.k-diff-del"),
    changed: [...doc.querySelectorAll(".k-diff-changed")].map((node) => node.tagName),
    text: doc.body.textContent,
  };
}

describe("descriptionDiff", () => {
  it("shows added and removed blocks as rendered Markdown, not lines", () => {
    const added = descriptionDiff("Keep this", "Keep this\n\n## Summary\n\nNew paragraph");
    const removed = descriptionDiff("Keep this\n\nRemove this", "Keep this");

    expect(added.hasChanges).toBe(true);
    expect(of(added.segments, "context")).toEqual(["Keep this"]);
    // Consecutive new blocks are one run; blank lines are not changes of their own.
    expect(of(added.segments, "added")).toEqual(["## Summary\n\nNew paragraph"]);
    expect(of(removed.segments, "removed")).toEqual(["Remove this"]);
  });

  it("pairs an edited paragraph with its earlier version", () => {
    const diff = descriptionDiff("Build the small audit view", "Build the detailed audit view");

    expect(diff.segments).toEqual([
      { kind: "changed", markdown: "Build the detailed audit view", from: "Build the small audit view", formatting: false },
    ]);
  });

  it("shows a rewrite as removed then added rather than an edit", () => {
    const diff = descriptionDiff("Totally different words here", "Nothing in common at all");

    expect(diff.segments.map((segment) => segment.kind)).toEqual(["removed", "added"]);
  });

  it("finds the edited block when new blocks are inserted before it", () => {
    const diff = descriptionDiff("Ship the export flow", "A brand new intro\n\nShip the export flow today");

    expect(diff.segments.map((segment) => segment.kind)).toEqual(["added", "changed"]);
  });

  it("labels styling-only edits as formatting", () => {
    const diff = descriptionDiff("# Release", "## Release");

    expect(diff.segments).toEqual([{ kind: "changed", markdown: "## Release", from: "# Release", formatting: true }]);
  });

  it("ignores Markdown spellings that render the same", () => {
    expect(descriptionDiff("Ship **this**", "Ship __this__").hasChanges).toBe(false);
    expect(descriptionDiff("Keep this", "\n\nKeep this\n").hasChanges).toBe(false);
    expect(hasDescriptionChanges("Ship **this**", "Ship __this__")).toBe(false);
    expect(hasDescriptionChanges("Ship **this**", "Ship _this_")).toBe(true);
  });

  it("collapses long unchanged runs and keeps one block of context", () => {
    const tail = ["A", "B", "C", "D"].map((text) => `Para ${text}`);
    const diff = descriptionDiff(["Old intro", ...tail].join("\n\n"), ["Old intro changed", ...tail].join("\n\n"));

    expect(diff.segments.map((segment) => segment.kind)).toEqual(["changed", "context", "collapsed"]);
    expect(of(diff.segments, "collapsed")).toEqual(["Para B\n\nPara C\n\nPara D"]);
  });

  it("does not hide a single unchanged block behind a button", () => {
    const diff = descriptionDiff("One\n\nTwo\n\nThree", "One changed\n\nTwo\n\nThree changed");

    expect(of(diff.segments, "collapsed")).toEqual([]);
    expect(of(diff.segments, "context")).toEqual(["Two"]);
  });

  it("compares list items one by one and keeps runs as one list", () => {
    const diff = descriptionDiff("- [ ] Ship\n- [ ] Test\n- [ ] Docs", "- [ ] Ship\n- [x] Test\n- [ ] Docs\n- [ ] Release");

    expect(diff.segments.map((segment) => segment.kind)).toEqual(["context", "changed", "context", "added"]);
    expect(diff.segments[1]).toMatchObject({ markdown: "- [x] Test", from: "- [ ] Test", formatting: false });
    expect(of(diff.segments, "added")).toEqual(["- [ ] Release"]);
  });

  it("numbers ordered items drawn apart from their list, without marking renumbered items", () => {
    const diff = descriptionDiff("1. First\n2. Second\n3. Third", "1. Intro\n2. First\n3. Second\n4. Third");

    expect(of(diff.segments, "added")).toEqual(["1. Intro"]);
    expect(of(diff.segments, "context")).toEqual(["2. First"]);
    expect(of(diff.segments, "collapsed")).toEqual(["3. Second\n4. Third"]);
  });

  it("shows added, removed and replaced images", () => {
    const old = "![Chart](https://media.example/chart-v1.png)";
    const replaced = "![Chart](https://media.example/chart-v2.png)";

    expect(descriptionDiff("Intro", `Intro\n\n${old}`).segments.map((segment) => segment.kind)).toEqual(["context", "added"]);
    expect(of(descriptionDiff(`Intro\n\n${old}`, "Intro").segments, "removed")).toEqual([old]);
    expect(descriptionDiff(old, replaced).segments).toEqual([{ kind: "changed", markdown: replaced, from: old, formatting: false }]);
  });

  it("shows code and diagram edits as old then new", () => {
    const diff = descriptionDiff("```mermaid\ngraph TD\nA-->B\n```", "```mermaid\ngraph TD\nA-->C\n```");

    expect(diff.segments.map((segment) => segment.kind)).toEqual(["removed", "added"]);
  });

  it("shows raw HTML blocks as source so the viewer's sanitiser can't blank them", () => {
    const diff = descriptionDiff('<widget data-mode="old">', '<widget data-mode="new">');

    expect(of(diff.segments, "added")).toEqual(['```\n<widget data-mode="new">\n```']);
  });

  it("keeps reference-link definitions available to every run", () => {
    const diff = descriptionDiff("See [docs][d]\n\n[d]: https://old.example", "See [docs][d]\n\n[d]: https://new.example");

    expect(diff.segments).toEqual([{
      kind: "changed",
      markdown: "See [docs][d]\n\n[d]: https://new.example",
      from: "See [docs][d]\n\n[d]: https://old.example",
      formatting: false,
    }]);
  });
});

describe("markInlineChanges", () => {
  it("marks inserted and deleted words in place", () => {
    const result = marks("<p>Build the small audit view</p>", "<p>Build the detailed audit view</p>");

    expect(result.inserted).toEqual(["detailed"]);
    expect(result.deleted).toEqual(["small"]);
    expect(result.text).toBe("Build the smalldetailed audit view");
  });

  it("marks words across formatting without breaking it", () => {
    const result = marks("<p>Ship <strong>the export</strong> now</p>", "<p>Ship <strong>the new export</strong> soon</p>");

    expect(result.inserted).toEqual(["new", "soon"]);
    expect(result.deleted).toEqual(["now"]);
  });

  it("rings a link, image or checkbox that changed while its words did not", () => {
    expect(marks('<p><a href="https://old.example">docs</a></p>', '<p><a href="https://new.example">docs</a></p>').changed).toEqual(["A"]);
    expect(marks('<p><img src="old.png"></p>', '<p><img src="new.png"></p>').changed).toEqual(["IMG"]);
    expect(marks('<ul><li><input type="checkbox"> Ship</li></ul>', '<ul><li><input type="checkbox" checked> Ship</li></ul>').changed).toEqual(["INPUT"]);
  });

  it("keeps the replaced image beside its replacement", () => {
    const html = markInlineChanges('<p>See <img src="v1.png" alt="Chart"></p>', '<p>See <img src="v2.png" alt="Chart"></p>');
    const doc = new DOMParser().parseFromString(html, "text/html");

    expect(doc.querySelector("del.k-diff-del img")?.getAttribute("src")).toBe("v1.png");
    expect(doc.querySelector("img.k-diff-changed")?.getAttribute("src")).toBe("v2.png");
  });

  it("reads a multi-word replacement as one edit", () => {
    const result = marks("<p>Northstar received a duplicate billing export</p>", "<p>Northstar received the same billing export</p>");

    expect(result.deleted).toEqual(["a duplicate"]);
    expect(result.inserted).toEqual(["the same"]);
  });

  it("keeps the space before a deletion and marks only changed punctuation", () => {
    const result = marks(
      "<p>Reproduce the sequence and make delivery creation idempotent.</p>",
      "<p>Reproduce the sequence, make delivery creation idempotent, and leave one entry.</p>",
    );

    expect(result.text).not.toMatch(/\S(?:and)(?=,)/);
    expect(result.text).toContain("sequence and, make");
    expect(result.deleted).toEqual(["and"]);
    expect(result.inserted).toEqual([",", ", and leave one entry"]);
  });

  it("does not mark whitespace-only differences", () => {
    const result = marks("<p>Keep\nthis</p>", "<p>Keep this</p>");

    expect(result.inserted).toEqual([]);
    expect(result.deleted).toEqual([]);
  });
});
