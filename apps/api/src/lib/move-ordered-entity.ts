import { eq } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { db, type TxOnly as Tx } from "../db.js";
import { recordActivity, recordCoalescedActivity, type ActivityInput, type CoalescedActivityInput } from "./activity.js";
import { between, type Neighbours } from "./position.js";
import type { RebalancedPosition } from "./rebalance.js";

export interface MoveOrderedEntityResult {
  /** The committed position, already reconciled against a rebalance if one ran. */
  position: string;
  /** Non-null only when a rebalance ran; emit `*:rebalanced` with it before `*:moved`. */
  rebalancedPositions: RebalancedPosition[] | null;
}

/**
 * The shared write half of every "reorder one row in a positioned list" route.
 *
 * Reordering a label, custom field, field option, checklist template, board, board group, or
 * automation is the same steps each time — resolve a position between the neighbours, renumber
 * the siblings first if the gap between them is exhausted, write the position, and record the
 * audit row. Copying those steps per entity is what let two of them drift: checklist templates
 * recorded no activity at all, and field options recorded theirs against the pre-rebalance
 * position.
 *
 * All of it runs in one transaction so the recorded position always describes the committed
 * order: the activity row is built from the position actually written, after any renumbering.
 *
 * Emitting stays with the caller: the event names, payload keys, and audiences differ per entity
 * (workspace, workspace admins, board audience). Callers must emit `*:rebalanced` before
 * `*:moved` so clients replay normalised positions before applying the move.
 */
export async function moveOrderedEntity(options: {
  table: PgTable;
  idColumn: AnyPgColumn;
  id: string;
  /** Resolved neighbours, from `neighbourPositions`. */
  neighbours: Neighbours;
  /** Renumber the siblings sharing this row's scope. Must accept the enclosing transaction. */
  rebalance: (tx: Tx) => Promise<RebalancedPosition[]>;
  /**
   * Built from the final position, so the audit row cannot record a pre-rebalance value. Return a
   * coalesced input for entities dragged through several positions in one gesture (lists), whose
   * feed should show the settled move rather than every hop.
   */
  activity: (position: string) => ActivityInput | CoalescedActivityInput;
}): Promise<MoveOrderedEntityResult> {
  const { table, idColumn, id, neighbours, rebalance, activity } = options;
  const result = between(neighbours.prev, neighbours.next);

  return db.transaction(async (tx) => {
    let position = result.position;
    let rebalancedPositions: RebalancedPosition[] | null = null;
    if (result.needsRebalance) {
      // Renumber before placing the row. The midpoint of an exhausted gap can round onto a
      // neighbour's stored value, and renumbering a tie puts the row on whichever side the tie
      // sorts. Renumbering first opens a full step between the two anchors, and they are found
      // again by id because the renumbering moved them.
      rebalancedPositions = await rebalance(tx);
      const renumbered = new Map(rebalancedPositions.map((row) => [row.id, row.position]));
      const positionOf = (rowId: string | null, previous: string | null) => (rowId ? renumbered.get(rowId) ?? previous : null);
      position = between(positionOf(neighbours.prevId, neighbours.prev), positionOf(neighbours.nextId, neighbours.next)).position;
      // The renumbering gave this row a slot it is about to leave; report where it ends up instead.
      rebalancedPositions = rebalancedPositions.map((row) => (row.id === id ? { id, position } : row));
    }
    await tx.update(table).set({ position, updatedAt: new Date() }).where(eq(idColumn, id));

    const input = activity(position);
    if ("coalesceKey" in input) await recordCoalescedActivity(tx, input);
    else await recordActivity(tx, input);
    return { position, rebalancedPositions };
  });
}
