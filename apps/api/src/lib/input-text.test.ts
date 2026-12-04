import assert from "node:assert/strict";
import { test } from "node:test";
import { assertStorageSafeInput, storableText } from "./input-text.js";

void test("storable text survives the storage check however it is cut", () => {
  // Cutting between the halves of an emoji left an unpaired surrogate, which failed a whole import.
  const cut = storableText(`${"a".repeat(9)}\u{1F600}tail`, 10);
  assert.equal(cut, "a".repeat(9));
  assert.equal(storableText(`${"a".repeat(8)}\u{1F600}tail`, 10), `${"a".repeat(8)}\u{1F600}`);
  assert.equal(storableText("nul\0 and \uD83D lone"), "nul and \uFFFD lone");
  assert.equal(storableText("plain", 10), "plain");
  for (const value of [cut, storableText("nul\0 and \uD83D lone"), storableText("\uDE00x\uD83D", 2)]) assert.doesNotThrow(() => assertStorageSafeInput(value));
});
