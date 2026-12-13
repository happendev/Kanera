import { and, asc, desc, eq, gt, isNull, lt, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "../db.js";
import { badRequest } from "./errors.js";

// Fractional position helper. Positions are stored as numeric(20,10) strings; we work in
// JS numbers for arithmetic. If two neighbours get within EPS, the caller should renumber
// the list — return value `needsRebalance: true` signals that.

const STEP = 1000;
const EPS = 1e-6;

export interface PositionResult {
  position: string;
  needsRebalance: boolean;
}

export function between(prev: string | null, next: string | null): PositionResult {
  const p = prev === null ? null : Number(prev);
  const n = next === null ? null : Number(next);

  let pos: number;
  if (p === null && n === null) pos = STEP;
  else if (p === null && n !== null) pos = n - STEP;
  else if (p !== null && n === null) pos = p + STEP;
  else pos = ((p as number) + (n as number)) / 2;

  const gap =
    p !== null && n !== null ? Math.abs(n - p) : p !== null ? STEP : n !== null ? STEP : STEP;

  return { position: pos.toFixed(10), needsRebalance: gap < EPS };
}

export function positionAtIndex(index: number): string {
  return ((index + 1) * STEP).toFixed(10);
}

/**
 * The positions a moved row goes between, plus the rows holding them. The ids let a mover find
 * those rows again after a rebalance has renumbered them.
 */
export interface Neighbours {
  prev: string | null;
  next: string | null;
  prevId: string | null;
  nextId: string | null;
}

/**
 * Resolve an `{ afterId, beforeId }` anchor to the pair of positions a new position sits between.
 *
 * Every reorderable workspace entity — lists, labels, custom fields and their options, checklist
 * templates, automations, boards and board groups — resolves anchors identically, so the query
 * shape lives here once. `scope` carries the tenancy predicate (and the `archivedAt is null`
 * filter where the table has one); it is reused verbatim for both the anchor-row lookup and the
 * neighbour probe, which is what keeps a caller from anchoring to a row outside its own workspace.
 *
 * The four branches are distinguished by `null` vs `undefined`, not falsiness: `afterId: null`
 * means "move to the head" while `afterId: undefined` means "not specified", and collapsing the
 * two would turn a head-move into a no-op.
 */
export async function neighbourPositions(options: {
  table: PgTable;
  id: AnyPgColumn;
  position: AnyPgColumn;
  scope: SQL | undefined;
  afterId?: string | null;
  beforeId?: string | null;
  /** DTO field names, so the 400 still names the field the client actually sent. */
  afterLabel: string;
  beforeLabel: string;
}): Promise<Neighbours> {
  const { table, id, position, scope, afterId, beforeId, afterLabel, beforeLabel } = options;
  const rowOf = async (where: SQL | undefined, order: SQL) => {
    const [row] = await db.select({ id, position }).from(table).where(where).orderBy(order).limit(1);
    return row ? { id: row.id as string, position: row.position as string } : null;
  };

  let prev: { id: string; position: string } | null = null;
  let next: { id: string; position: string } | null = null;

  if (afterId === null && beforeId === undefined) {
    next = await rowOf(scope, asc(position));
  } else if (beforeId === null && afterId === undefined) {
    prev = await rowOf(scope, desc(position));
  } else if (afterId) {
    prev = await rowOf(and(eq(id, afterId), scope), asc(position));
    if (prev === null) throw badRequest(`${afterLabel} not found`);
    next = await rowOf(and(scope, gt(position, prev.position)), asc(position));
  } else if (beforeId) {
    next = await rowOf(and(eq(id, beforeId), scope), asc(position));
    if (next === null) throw badRequest(`${beforeLabel} not found`);
    prev = await rowOf(and(scope, lt(position, next.position)), desc(position));
  }

  return { prev: prev?.position ?? null, next: next?.position ?? null, prevId: prev?.id ?? null, nextId: next?.id ?? null };
}

/**
 * `neighbourPositions` for a workspace-scoped, soft-deletable table whose rows are ordered by
 * `position`: lists, custom fields, labels, boards, automations and checklist templates all share
 * that shape. `noun` names the DTO anchor fields (`after${noun}Id` / `before${noun}Id`) in 400s.
 */
export function workspaceNeighbourPositions<
  T extends PgTable & { id: AnyPgColumn; position: AnyPgColumn; workspaceId: AnyPgColumn; archivedAt: AnyPgColumn },
>(table: T, noun: string) {
  return (workspaceId: string, afterId?: string | null, beforeId?: string | null) =>
    neighbourPositions({
      table,
      id: table.id,
      position: table.position,
      scope: and(eq(table.workspaceId, workspaceId), isNull(table.archivedAt)),
      afterId,
      beforeId,
      afterLabel: `after${noun}Id`,
      beforeLabel: `before${noun}Id`,
    });
}
