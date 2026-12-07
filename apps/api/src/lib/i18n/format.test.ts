import assert from "node:assert/strict";
import { test } from "node:test";
import { richHtml, strong } from "../email-templates/layout.js";

// Catalog text is plain text but some sentences carry markup (a bold board name). The markup slot
// must stay intact while both the catalog text and user content around it are escaped.
void test("rich catalog sentences escape text and keep only the template's markup", () => {
  const html = richHtml(
    (s) => `${s.name} & <co> gave you ${s.board}`,
    { name: "<b>not bold</b>".replace(/</g, "&lt;").replace(/>/g, "&gt;"), board: strong("Q3 <Launch>") },
  );
  assert.equal(
    html,
    "&lt;b&gt;not bold&lt;/b&gt; &amp; &lt;co&gt; gave you <strong style=\"color:#0f172a;\">Q3 &lt;Launch&gt;</strong>",
  );
});
