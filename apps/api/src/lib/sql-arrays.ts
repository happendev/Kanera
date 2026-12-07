import { Placeholder, sql, type SQL, type SQLWrapper } from "drizzle-orm";

// `inArray` writes one parameter per value, so its SQL text changes with the list's length. Such a
// query can never reuse a prepared statement (see `planCachedDb` in db.ts), and PostgreSQL keeps a
// separate plan per length. Binding the whole list as one array parameter keeps the text stable for
// any number of ids. An empty list matches nothing, like `inArray(column, [])`.

function uuidArrayParam(ids: readonly string[] | Placeholder): SQL {
  return sql`${ids instanceof Placeholder ? ids : sql.param(ids)}::uuid[]`;
}

/** `column = any($1::uuid[])`: `inArray` for uuid columns, with stable SQL text. */
export function eqAnyUuid(column: SQLWrapper, ids: readonly string[] | Placeholder): SQL {
  return sql`${column} = any(${uuidArrayParam(ids)})`;
}

/** `column <> all($1::uuid[])`: `notInArray` for non-null uuid columns, with stable SQL text. */
export function neAllUuid(column: SQLWrapper, ids: readonly string[] | Placeholder): SQL {
  return sql`${column} <> all(${uuidArrayParam(ids)})`;
}
