import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_KEY_PATTERN, isCardReference, parseCardUrl, UUID_PATTERN } from "./card-reference-syntax.js";

// This syntax is shared with the MCP server, so these cases pin what both accept as a card reference.
const ORG = "0123456789ABCDEF";
const UUID = "0190f5a2-7b3c-7d4e-8f90-1234567890ab";

void test("parseCardUrl accepts absolute and root-relative canonical card URLs only", () => {
  assert.deepEqual(parseCardUrl(`https://board.example/o/${ORG.toLowerCase()}/c/mkt-42`), { organisationKey: ORG, cardKey: "MKT-42" });
  assert.deepEqual(parseCardUrl(`http://localhost:4200/o/${ORG}/c/MKT-42`), { organisationKey: ORG, cardKey: "MKT-42" });
  assert.deepEqual(parseCardUrl(`/o/${ORG}/c/MKT-42`), { organisationKey: ORG, cardKey: "MKT-42" });
  assert.equal(parseCardUrl(`see https://board.example/o/${ORG}/c/MKT-42`), null);
  // A path without a leading slash or scheme is not a URL, even if it would parse relative to a base.
  assert.equal(parseCardUrl(`o/${ORG}/c/MKT-42`), null);
  assert.equal(parseCardUrl(`o/${ORG}/c/MKT-42/`), null);
  assert.equal(parseCardUrl(`javascript:/o/${ORG}/c/MKT-42`), null);
  assert.equal(parseCardUrl(`/o/${ORG}/c/MKT-42/extra`), null);
  assert.equal(parseCardUrl(`/o/${ORG}0/c/MKT-42`), null);
  assert.equal(parseCardUrl(`/x/${ORG}/c/MKT-42`), null);
});

void test("the key and UUID patterns match whole values, not substrings", () => {
  assert.equal(CARD_KEY_PATTERN.test("MKT-42"), true);
  assert.equal(CARD_KEY_PATTERN.test("MKT-42x"), false);
  assert.equal(CARD_KEY_PATTERN.test("-MKT-42"), false);
  assert.equal(UUID_PATTERN.test(UUID), true);
  assert.equal(UUID_PATTERN.test(`${UUID}0`), false);
  assert.equal(UUID_PATTERN.test(`0${UUID}`), false);
});

void test("isCardReference trims and accepts a UUID, a key or a canonical URL", () => {
  assert.equal(isCardReference(` ${UUID} `), true);
  assert.equal(isCardReference(" MKT-42 "), true);
  assert.equal(isCardReference(` /o/${ORG}/c/MKT-42 `), true);
  assert.equal(isCardReference("not a card"), false);
});
