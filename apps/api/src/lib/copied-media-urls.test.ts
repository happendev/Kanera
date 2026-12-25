import assert from "node:assert/strict";
import { test } from "node:test";
import { rewriteCopiedMediaUrls } from "./copied-media-urls.js";

void test("rewrites every mapped spelling of a copied media URL in markdown", () => {
  const urlMap = new Map([
    ["https://old.example/api/media/c1/cards/x/a.png?sig=1", "/api/media/c2/cards/y/b.png"],
    ["https://old.example/api/media/c1/cards/x/a.png", "/api/media/c2/cards/y/b.png"],
    ["/api/media/c1/cards/x/a.png", "/api/media/c2/cards/y/b.png"],
  ]);
  assert.equal(
    rewriteCopiedMediaUrls("![a](https://old.example/api/media/c1/cards/x/a.png) and ![b](/api/media/c1/cards/x/a.png) and (https://old.example/api/media/c1/cards/x/a.png?sig=1)", urlMap),
    "![a](/api/media/c2/cards/y/b.png) and ![b](/api/media/c2/cards/y/b.png) and (/api/media/c2/cards/y/b.png)",
  );
  assert.equal(rewriteCopiedMediaUrls("no links", urlMap), "no links");
  assert.equal(rewriteCopiedMediaUrls("a.b?c", new Map([["a.b?c", "ok"]])), "ok");
});

void test("leaves null and unmapped markdown untouched", () => {
  assert.equal(rewriteCopiedMediaUrls(null, new Map([["a", "b"]])), null);
  assert.equal(rewriteCopiedMediaUrls("a", new Map()), "a");
});

void test("prefers the longest mapped URL when one prefixes another", () => {
  const urls = new Map([
    ["/api/media/c1/cards/x", "/short"],
    ["/api/media/c1/cards/x/a.png", "/long"],
  ]);
  assert.equal(rewriteCopiedMediaUrls("![a](/api/media/c1/cards/x/a.png)", urls), "![a](/long)");
});
