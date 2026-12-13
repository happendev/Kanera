import assert from "node:assert/strict";
import { test } from "node:test";
import { errorMessage } from "./error-message.js";

void test("errorMessage reads errors and strings, and uses the fallback only for other values", () => {
  assert.equal(errorMessage(new Error("boom")), "boom");
  assert.equal(errorMessage(new Error("boom"), "fallback"), "boom");
  assert.equal(errorMessage("plain"), "plain");
  assert.equal(errorMessage("plain", "fallback"), "plain");
  assert.equal(errorMessage({ code: 1 }, "fallback"), "fallback");
  assert.equal(errorMessage({ code: 1 }), "{\"code\":1}");
  assert.equal(errorMessage(undefined), "undefined");
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(errorMessage(circular), "Unknown error");
});
