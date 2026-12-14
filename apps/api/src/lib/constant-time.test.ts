import assert from "node:assert/strict";
import { test } from "node:test";
import { constantTimeEqual } from "./constant-time.js";

void test("constantTimeEqual matches equal strings and buffers, and refuses different or differently sized ones", () => {
  assert.equal(constantTimeEqual("sha256=abc", "sha256=abc"), true);
  assert.equal(constantTimeEqual(Buffer.from("abc"), "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  // timingSafeEqual itself throws on a length mismatch; the helper must refuse instead.
  assert.equal(constantTimeEqual("abc", "abcd"), false);
  assert.equal(constantTimeEqual("", "a"), false);
  // Length is compared in bytes, so a multi-byte character cannot slip past a character count.
  assert.equal(constantTimeEqual("é", "e"), false);
});
