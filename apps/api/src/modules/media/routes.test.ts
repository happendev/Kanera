import assert from "node:assert/strict";
import test from "node:test";
import { mediaContentTypeForKey } from "./routes.js";

void test("mediaContentTypeForKey keeps unknown attachments download-only", () => {
  assert.equal(mediaContentTypeForKey("cards/card-1/archive.bin"), "application/octet-stream");
});
