import assert from "node:assert/strict";
import test from "node:test";
import { applyPositionals, COMMAND_ALIASES, matchAlias } from "./aliases.js";
import { coerceArguments, coerceToSchema, openToolSession, type ToolSession } from "./tools.js";

void test("a two-word alias is not shadowed by its one-word prefix", () => {
  assert.equal(matchAlias(["card", "done", "MKT-42"])?.alias.tool, "cards.set_completion");
  assert.deepEqual(matchAlias(["card", "done", "MKT-42"])?.rest, ["MKT-42"]);
  assert.equal(matchAlias(["card", "MKT-42"])?.alias.tool, "cards.get");
});

void test("dependency aliases read left to right and unblock removes the same relation", () => {
  const block = matchAlias(["card", "block", "API-12", "WEB-40"])!;
  assert.equal(block.alias.tool, "cards.set_relations");
  assert.deepEqual(applyPositionals(block.alias, block.rest), { direction: "blocks", cardId: "API-12", otherCardIds: "WEB-40" });
  const unblock = matchAlias(["card", "unblock", "API-12", "WEB-40"])!;
  assert.deepEqual(applyPositionals(unblock.alias, unblock.rest), { direction: "blocks", remove: true, cardId: "API-12", otherCardIds: "WEB-40" });
});

/**
 * The alias table is hand-written against tool schemas that live in @kanera/mcp. This is the test
 * that keeps the two honest: renaming a tool or one of its arguments breaks the build here rather
 * than at a user's terminal. The session needs no network — listTools is answered in process.
 */
void test("every alias targets a real tool and only maps real arguments", async () => {
  const session: ToolSession = await openToolSession({
    apiKey: "kanera_u_offline_catalog_probe",
    publicApiUrl: "http://127.0.0.1:9",
  });
  try {
    for (const alias of COMMAND_ALIASES) {
      const tool = session.tools.find((entry) => entry.name === alias.tool);
      assert.ok(tool, `alias "${alias.path.join(" ")}" targets unknown tool ${alias.tool}`);
      const properties = Object.keys(tool.inputSchema.properties ?? {});
      for (const name of [...(alias.positionals ?? []), ...Object.keys(alias.defaults ?? {})]) {
        assert.ok(properties.includes(name), `alias "${alias.path.join(" ")}" maps ${name}, which ${alias.tool} does not accept`);
      }
    }
  } finally {
    await session.close();
  }
});

void test("shell strings are coerced by the schema, not by how they look", () => {
  // A card key can look numeric and an id can look boolean; only the schema may decide.
  assert.equal(coerceToSchema("25", { type: "integer" }), 25);
  assert.equal(coerceToSchema("true", { type: "boolean" }), true);
  assert.equal(coerceToSchema("42", { type: "string" }), "42");
  // Arrays of objects: one JSON-array flag, or one JSON object per repeated flag.
  const items = { type: "array", items: { type: "object", properties: { text: { type: "string" }, completed: { type: "boolean" } } } };
  assert.deepEqual(coerceToSchema('[{"text":"a"},{"text":"b","completed":true}]', items), [{ text: "a" }, { text: "b", completed: true }]);
  assert.deepEqual(coerceToSchema(['{"text":"a"}', '{"text":"b"}'], items), [{ text: "a" }, { text: "b" }]);
  // A string list keeps a lone value that only looks like JSON as one entry.
  assert.deepEqual(coerceToSchema("[draft] notes", { type: "array", items: { type: "string" } }), ["[draft] notes"]);
  assert.deepEqual(coerceToSchema('["a","b"]', { type: "array", items: { type: "string" } }), ["a", "b"]);
  assert.deepEqual(coerceToSchema("a", { type: "array", items: { type: "string" } }), ["a"]);
  assert.deepEqual(coerceToSchema(["1", "2"], { type: "array", items: { type: "number" } }), [1, 2]);
  assert.deepEqual(coerceToSchema({ limit: "5" }, { type: "object", properties: { limit: { type: "number" } } }), { limit: 5 });
});

void test("the text null clears a nullable field and stays text where null is not allowed", () => {
  // `kanera remind MKT-42 null` and `--changes.dueDate null`: the shell can only send the word.
  const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
  assert.equal(coerceToSchema("null", nullableString), null);
  assert.equal(coerceToSchema("null", { type: ["integer", "null"] }), null);
  // An array member must not wrap the word as a one-element list before null is considered.
  assert.equal(coerceToSchema("null", { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] }), null);
  assert.deepEqual(
    coerceToSchema({ dueDate: "null" }, { type: "object", properties: { dueDate: { $ref: "#/$defs/date" } }, $defs: { date: nullableString } }),
    { dueDate: null },
  );
  assert.equal(coerceToSchema("null", { type: "string" }), "null");
  assert.equal(coerceToSchema("friday", nullableString), "friday");
});

void test("tool arguments reject unknown and missing top-level fields as usage errors", async () => {
  const session = await openToolSession({
    apiKey: "kanera_u_offline_catalog_probe",
    publicApiUrl: "http://127.0.0.1:9",
  });
  try {
    const tool = session.tool("cards.get");
    assert.throws(() => coerceArguments(tool, {}), /missing required argument/u);
    assert.throws(() => coerceArguments(tool, { cardId: "MKT-42", typo: true }), /unknown argument/u);
  } finally {
    await session.close();
  }
});
