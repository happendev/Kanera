import assert from "node:assert/strict";
import { test } from "node:test";
import { hexColorToToken, trelloColorToToken, trelloCustomFieldTypeToKanera } from "./colors.js";

void test("maps Trello colors to Kanera color tokens", () => {
  assert.equal(trelloColorToToken("green"), "green");
  assert.equal(trelloColorToToken("black_dark"), "gray");
  assert.equal(trelloColorToToken("sky_light"), "sky");
  assert.equal(trelloColorToToken(null), "gray");
  assert.equal(trelloColorToToken("unknown"), "gray");
});

void test("maps Trello custom field types to Kanera custom field types", () => {
  assert.equal(trelloCustomFieldTypeToKanera("text"), "text");
  assert.equal(trelloCustomFieldTypeToKanera("number"), "number");
  assert.equal(trelloCustomFieldTypeToKanera("date"), "date");
  assert.equal(trelloCustomFieldTypeToKanera("checkbox"), "checkbox");
  assert.equal(trelloCustomFieldTypeToKanera("list"), "select");
  assert.equal(trelloCustomFieldTypeToKanera("mystery"), "text");
});

void test("maps free-form hex colours to the nearest token", () => {
  assert.equal(hexColorToToken("#d3d3d3"), "gray");
  assert.equal(hexColorToToken("007acc"), "sky");
  assert.equal(hexColorToToken("CC293D"), "red");
  assert.equal(hexColorToToken("#339933"), "green");
  assert.equal(hexColorToToken("#7b68ee"), "violet");
  assert.equal(hexColorToToken("#f9d900"), "yellow");
  assert.equal(hexColorToToken("not a colour"), null);
});
