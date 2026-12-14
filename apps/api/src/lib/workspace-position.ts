import { desc, eq } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Tx } from "../db.js";
import { between } from "./position.js";

/** A workspace-scoped table ordered by a `position` column (lists, labels, fields, boards…). */
type WorkspaceOrderedTable = PgTable & { workspaceId: AnyPgColumn; position: AnyPgColumn };

/** The highest position in the workspace. Archived rows count: they keep their slot when restored. */
export async function lastWorkspacePosition(executor: Tx, table: WorkspaceOrderedTable, workspaceId: string): Promise<string | null> {
  const [last] = await executor
    .select({ position: table.position })
    .from(table)
    .where(eq(table.workspaceId, workspaceId))
    .orderBy(desc(table.position))
    .limit(1);
  return (last?.position as string | null | undefined) ?? null;
}

/** The position that appends a new row to the end of the workspace's ordering. */
export async function nextWorkspacePosition(executor: Tx, table: WorkspaceOrderedTable, workspaceId: string): Promise<string> {
  return between(await lastWorkspacePosition(executor, table, workspaceId), null).position;
}
