import assert from "node:assert/strict";
import { test } from "node:test";
import { rewriteAttachmentUrls } from "./kanera-importer.js";

void test("rewrites every spelling of a copied attachment URL in markdown", () => {
  const urlMap = new Map([
    ["https://old.example/api/media/c1/cards/x/a.png?sig=1", "/api/media/c2/cards/y/b.png"],
    ["https://old.example/api/media/c1/cards/x/a.png", "/api/media/c2/cards/y/b.png"],
    ["/api/media/c1/cards/x/a.png", "/api/media/c2/cards/y/b.png"],
  ]);
  assert.equal(
    rewriteAttachmentUrls("![a](https://old.example/api/media/c1/cards/x/a.png) and ![b](/api/media/c1/cards/x/a.png) and (https://old.example/api/media/c1/cards/x/a.png?sig=1)", urlMap),
    "![a](/api/media/c2/cards/y/b.png) and ![b](/api/media/c2/cards/y/b.png) and (/api/media/c2/cards/y/b.png)",
  );
  assert.equal(rewriteAttachmentUrls("no links", urlMap), "no links");
  assert.equal(rewriteAttachmentUrls("a.b?c", new Map([["a.b?c", "ok"]])), "ok");
});
