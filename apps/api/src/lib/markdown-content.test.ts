import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hasMarkdownContent, stripEmptyTaskItems, trimBlankMarkdown } from "@kanera/shared/markdown-content";

describe("hasMarkdownContent", () => {
  test("treats editor artefacts that render as nothing as blank", () => {
    // tiptap-markdown writes a line-ending backslash for each hard break.
    assert.equal(hasMarkdownContent("\\\n\\\n"), false);
    assert.equal(hasMarkdownContent("<br><br/>"), false);
    assert.equal(hasMarkdownContent("&nbsp; "), false);
    assert.equal(hasMarkdownContent("&#160;&#x20;"), false);
    assert.equal(hasMarkdownContent("​⁠﻿"), false);
    assert.equal(hasMarkdownContent("- [ ]"), false);
    assert.equal(hasMarkdownContent("* [x]  "), false);
  });

  test("reports content for anything visible", () => {
    assert.equal(hasMarkdownContent("Hello"), true);
    assert.equal(hasMarkdownContent("\n\n  x  \n"), true);
    // A backslash the user typed is escaped by the serialiser, so one survives the hard-break strip.
    assert.equal(hasMarkdownContent("\\\\"), true);
    assert.equal(hasMarkdownContent("- [ ] todo"), true);
    assert.equal(hasMarkdownContent("![img](kanera-attachment:1)"), true);
  });

  test("removes empty task rows without changing examples in fenced code", () => {
    assert.equal(stripEmptyTaskItems("- [ ]\n- [x] Ship\n- [ ]   \n- [ ] Review"), "- [x] Ship\n- [ ] Review");
    assert.equal(stripEmptyTaskItems("```md\n- [ ]\n```\n\n- [ ]"), "```md\n- [ ]\n```\n\n");
  });
});

describe("trimBlankMarkdown", () => {
  const mention = "[@Ronan O Brien](kanera-user:00000000-0000-4000-8000-000000000001)";

  test("drops the empty paragraphs and spaces the editor saves around a comment", () => {
    // Enter after the last word saves an `&nbsp;` paragraph, which `trim()` leaves in place.
    assert.equal(trimBlankMarkdown(`${mention} great to hear!\n\n&nbsp;\n\n&nbsp;`), `${mention} great to hear!`);
    assert.equal(trimBlankMarkdown("&nbsp;\n\n\\\n  \nHello  \n\n&#160;\n<br>\n​"), "Hello");
    assert.equal(trimBlankMarkdown("\r\n\r\nHello\r\n\r\n"), "Hello");
  });

  test("keeps one blank row where the author spaced paragraphs apart", () => {
    assert.equal(trimBlankMarkdown("One\n\n&nbsp;\n\n&nbsp;\n\n&nbsp;\n\nTwo"), "One\n\n&nbsp;\n\nTwo");
    assert.equal(trimBlankMarkdown("One\n\n\n\nTwo"), "One\n\nTwo");
    // Repeated Shift+Enter inside one paragraph keeps a single empty line.
    assert.equal(trimBlankMarkdown("One\\\n\\\n\\\n\\\nTwo"), "One\\\n\\\nTwo");
  });

  test("leaves ordinary structure and fenced code alone", () => {
    assert.equal(trimBlankMarkdown("- a\n- b\n\n> quote"), "- a\n- b\n\n> quote");
    assert.equal(trimBlankMarkdown("```\n\n&nbsp;\n\n\n```\n\n&nbsp;"), "```\n\n&nbsp;\n\n\n```");
    assert.equal(trimBlankMarkdown("    indented code"), "    indented code");
  });

  test("returns an empty string when nothing visible remains", () => {
    assert.equal(trimBlankMarkdown(""), "");
    assert.equal(trimBlankMarkdown("&nbsp;\n\n\\\n<br/>"), "");
  });
});
