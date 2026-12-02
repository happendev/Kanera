import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlImageSources, htmlToMarkdown } from "./html-to-markdown.js";

void test("converts Azure DevOps rich text to markdown", () => {
  const html = "<div>Steps to <b>reproduce</b>:</div><ol><li>Open <a href=\"https://example.com/a\">the page</a></li><li>Click <i>Save</i><ul><li>nested</li></ul></li></ol><div><br></div><div>Done &amp; dusted&nbsp;now</div>";
  assert.equal(htmlToMarkdown(html), "Steps to **reproduce**:\n\n1. Open [the page](https://example.com/a)\n2. Click *Save*\n  - nested\n\nDone & dusted now");
});

void test("keeps images, code blocks and tables", () => {
  const html = "<p><img src=\"https://dev.azure.com/org/p/_apis/wit/attachments/0b5c1f55-0000-4000-8000-000000000000?fileName=shot.png\" alt=\"shot\"></p><pre>const a = 1;\n  b();</pre><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>x | y</td></tr></table>";
  assert.equal(
    htmlToMarkdown(html),
    "![shot](https://dev.azure.com/org/p/_apis/wit/attachments/0b5c1f55-0000-4000-8000-000000000000?fileName=shot.png)\n\n```\nconst a = 1;\n  b();\n```\n\n| A | B |\n| --- | --- |\n| 1 | x \\| y |",
  );
  assert.deepEqual(htmlImageSources(html), ["https://dev.azure.com/org/p/_apis/wit/attachments/0b5c1f55-0000-4000-8000-000000000000?fileName=shot.png"]);
});

void test("drops scripts, unsafe links and escapes markdown in text", () => {
  assert.equal(htmlToMarkdown("<script>alert(1)</script><a href=\"javascript:alert(1)\">x_y*</a>"), "x\\_y\\*");
  assert.equal(htmlToMarkdown(""), "");
  assert.equal(htmlToMarkdown("plain text"), "plain text");
});
