import { and, asc, gt, inArray, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Db } from "../db.js";

export const DEFAULT_RETENTION_DELETE_BATCH_SIZE = 5_000;

/**
 * Use only where an index serves `predicate`: each batch re-runs the `SELECT ... LIMIT`, which is a
 * cheap index range scan there but a fresh sequential scan of the table otherwise. For predicates no
 * index serves, use {@link deleteInBatchesByKey}.
 *
 * Deletes rows matching `predicate` in bounded chunks so large retention backlogs do not hold
 * long locks, exceed `PG_STATEMENT_TIMEOUT_MS`, or pull thousands of UUIDs into Node heap via
 * `RETURNING id`. Uses `rowCount` per batch instead of transferring deleted keys back.
 */
export async function deleteInBatches<TTable extends PgTable>(
  executor: Db,
  table: TTable,
  idColumn: PgColumn,
  predicate: SQL | undefined,
  batchSize = DEFAULT_RETENTION_DELETE_BATCH_SIZE,
): Promise<number> {
  let total = 0;
  for (;;) {
    const batch = executor
      .select({ id: idColumn })
      .from(table as PgTable)
      .where(predicate)
      .limit(batchSize);
    const result = await executor
      .delete(table)
      .where(inArray(idColumn, batch));
    const count = result.rowCount ?? 0;
    total += count;
    if (count < batchSize) break;
  }
  return total;
}

/**
 * Chunked variant for tables where the caller needs minimal deleted metadata (for example,
 * notification `{ id, userId }` pairs for realtime deletion fan-out). Processes each batch via
 * `onBatch` so memory stays bounded regardless of total rows purged.
 */
export async function deleteInBatchesReturning<TTable extends PgTable, TRow extends Record<string, unknown>>(
  executor: Db,
  table: TTable,
  idColumn: PgColumn,
  predicate: SQL | undefined,
  returning: Record<string, PgColumn>,
  onBatch: (rows: TRow[]) => Promise<void> | void,
  batchSize = DEFAULT_RETENTION_DELETE_BATCH_SIZE,
): Promise<number> {
  let total = 0;
  for (;;) {
    const batch = executor
      .select({ id: idColumn })
      .from(table as PgTable)
      .where(predicate)
      .limit(batchSize);
    const rows = (await executor
      .delete(table)
      .where(inArray(idColumn, batch))
      .returning(returning)) as TRow[];
    if (rows.length > 0) {
      await onBatch(rows);
      total += rows.length;
    }
    if (rows.length < batchSize) break;
  }
  return total;
}

/**
 * Bounded-chunk delete for predicates no index serves (terminal-timestamp ORs on token tables, for
 * example). Rather than re-running the predicate from the start of the table for every batch, it walks
 * the primary key forward from the last id it saw, so a whole backlog costs one pass over the table
 * in total while each statement still touches at most `batchSize` rows. `idColumn` must be the
 * table's primary key (or another unique, indexed column).
 */
export async function deleteInBatchesByKey<TTable extends PgTable>(
  executor: Db,
  table: TTable,
  idColumn: PgColumn,
  predicate: SQL | undefined,
  batchSize = DEFAULT_RETENTION_DELETE_BATCH_SIZE,
): Promise<number> {
  let total = 0;
  let lastId: unknown = null;
  for (;;) {
    const rows: Array<{ id: unknown }> = await executor
      .select({ id: idColumn })
      .from(table as PgTable)
      .where(lastId === null ? predicate : and(predicate, gt(idColumn, lastId)))
      .orderBy(asc(idColumn))
      .limit(batchSize);
    if (rows.length === 0) break;
    const result = await executor
      .delete(table)
      .where(inArray(idColumn, rows.map((row) => row.id)));
    total += result.rowCount ?? 0;
    // Advance past every id selected, even ones a concurrent sweep deleted first, so the walk never
    // revisits the same range and always terminates.
    lastId = rows[rows.length - 1]!.id;
    if (rows.length < batchSize) break;
  }
  return total;
}
