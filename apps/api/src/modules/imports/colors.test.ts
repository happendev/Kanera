import assert from "node:assert/strict";
import { test } from "node:test";
import { hexColorToToken } from "./colors.js";

void test("maps free-form hex colours to the nearest token", () => {
  assert.equal(hexColorToToken("#d3d3d3"), "gray");
  assert.equal(hexColorToToken("007acc"), "sky");
  assert.equal(hexColorToToken("CC293D"), "red");
  assert.equal(hexColorToToken("#339933"), "green");
  assert.equal(hexColorToToken("#7b68ee"), "violet");
  assert.equal(hexColorToToken("#f9d900"), "yellow");
  assert.equal(hexColorToToken("not a colour"), null);
});
