import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlImageSources, htmlImagesToMarkdown, htmlToMarkdown } from "./html-to-markdown.js";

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

void test("keeps stray brackets, unclosed comments and self-closing tags as the text they are", () => {
  assert.equal(htmlToMarkdown("a < b and <b>c</b>"), "a < b and **c**");
  assert.equal(htmlToMarkdown("x <!-- gone --> y <!-- never closed"), "x  y <!-- never closed");
  assert.equal(htmlToMarkdown("line<br/>next <img src=\"https://example.com/a.png\"/> <unclosed"), "line  \nnext ![](https://example.com/a.png) <unclosed");
  assert.equal(htmlImagesToMarkdown("see <img src=\"https://example.com/a.png\" alt=\"a\"> and <img src="), "see ![a](https://example.com/a.png) and <img src=");
});

void test("hostile markup converts in linear time", () => {
  // Each of these made a pattern scan to the end of the input once per tag: 200 KB took over ten
  // seconds on the API's event loop. A generous bound still fails any return to quadratic time.
  const size = 200_000;
  const inputs = ["<img ".repeat(size / 5), "<!--".repeat(size / 4), "<div>".repeat(size / 10) + "</x>".repeat(size / 10), `<span><pre>${" ".repeat(size)}x</pre></span>`];
  const started = performance.now();
  for (const html of inputs) {
    htmlToMarkdown(html);
    htmlImageSources(html);
    htmlImagesToMarkdown(html);
  }
  assert.ok(performance.now() - started < 3_000);
});
