import { cardPath } from "@kanera/shared/card-links";
import type { WireCard } from "@kanera/shared/events";
import type { Card } from "@kanera/shared/schema";
import { clientMembers, workspaceMembers, workspaces } from "@kanera/shared/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Db, TxOnly as Tx } from "../../db.js";

const CHUNK_SIZE = 500;

// External IDs are arbitrary strings. An absent "constructor"/"toString" mapping must not
// inherit Object.prototype and become an implicit create action or a bogus assignee UUID.
export function ownMapping<T>(mappings: Record<string, T>, id: string): T | undefined {
  return Object.hasOwn(mappings, id) ? mappings[id] : undefined;
}

/** Runs `fn` over `items` with at most `limit` in flight, preserving result order. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function chunks<T>(items: T[], size = CHUNK_SIZE): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

/** Inserts in bounded batches so a large import never exceeds Postgres' bind-parameter limit. */
export async function insertMany<T extends Record<string, unknown>, R>(tx: Tx, table: Parameters<Tx["insert"]>[0], rows: T[]): Promise<R[]> {
  const inserted: R[] = [];
  for (const chunk of chunks(rows)) {
    if (chunk.length === 0) continue;
    inserted.push(...await tx.insert(table).values(chunk).returning() as R[]);
  }
  return inserted;
}

/**
 * Import results carry the relative card path rather than an absolute URL: the importer runs inside
 * one transaction and its summary is consumed by the same web origin that requested it.
 */
/**
 * Sets `column` per row id from `pairs` in one statement whose size does not grow with the row count:
 * ids and values travel as two array parameters joined through `unnest`. A `case id when ... end`
 * update costs three bind parameters per row (failing past ~21,800 rows on Postgres's 65,535 limit)
 * and scans every branch for every row; this stays two parameters and one hash join.
 */
export async function updateColumnByIds(
  tx: Tx,
  table: PgTable,
  idColumn: PgColumn,
  column: PgColumn,
  valueType: "text" | "uuid",
  pairs: ReadonlyArray<readonly [id: string, value: string | null]>,
  touchColumn?: PgColumn,
): Promise<void> {
  if (pairs.length === 0) return;
  const ids = pairs.map(([id]) => id);
  const values = pairs.map(([, value]) => value);
  const touch = touchColumn ? sql`, ${sql.identifier(touchColumn.name)} = now()` : sql``;
  await tx.execute(sql`
    update ${table}
    set ${sql.identifier(column.name)} = v.value${touch}
    from unnest(${sql.param(ids)}::uuid[], ${sql.param(values)}::${sql.raw(valueType)}[]) as v(id, value)
    where ${idColumn} = v.id
  `);
}

export function toWireImportedCard(card: Card): WireCard {
  // `listEnteredAt` is the in-progress trigger's bookkeeping, not a client field.
  const { listEnteredAt: _listEnteredAt, ...publicCard } = card;
  return { ...publicCard, url: cardPath(card.organisationKey, card.key) };
}

/**
 * People an import may assign source members to: the workspace roster, plus the organisation's
 * owners and admins, who are workspace admins by inheritance and can open every board. The import
 * wizard offers both (it lists the workspace's effective members), so both must be accepted.
 */
export async function importMemberTargets(tx: Db | Tx, workspaceId: string): Promise<Set<string>> {
  const [explicit, inherited] = await Promise.all([
    tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId)),
    tx.select({ userId: clientMembers.userId }).from(clientMembers)
      .innerJoin(workspaces, eq(workspaces.clientId, clientMembers.clientId))
      .where(and(
        eq(workspaces.id, workspaceId),
        inArray(clientMembers.clientRole, ["owner", "admin"]),
        isNull(clientMembers.suspendedAt),
        isNull(clientMembers.removedAt),
      )),
  ]);
  return new Set([...explicit, ...inherited].map((row) => row.userId));
}
