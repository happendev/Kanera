import assert from "node:assert/strict";
import { test } from "node:test";
import { cards } from "@kanera/shared/schema";
import { PgDialect } from "drizzle-orm/pg-core";
import { historicalCardKeyMatch } from "./card-keys.js";

const dialect = new PgDialect();
const render = (query: string) => dialect.sqlToQuery(historicalCardKeyMatch(query, cards));

void test("an exact card key matches its number under any prefix the workspace has held", () => {
  const { sql, params } = render("  old-12 ");
  assert.match(sql, /card_key_prefix_reservation/);
  assert.deepEqual(params, [12, "OLD"]);
});

void test("text that only contains or resembles a key stays an ordinary search", () => {
  for (const query of ["see OLD-12", "OLD-12 notes", "OLD-1a", "OLD-012", "O-12", "OLD-2147483648"]) {
    assert.deepEqual(render(query), { sql: "false", params: [] }, query);
  }
  assert.deepEqual(render("OLD-2147483647").params, [2147483647, "OLD"]);
});
