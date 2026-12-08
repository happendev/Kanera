import type { dto } from "@kanera/shared";
import { inProgressClockOf, SERVER_EVENTS, type InProgressClock } from "@kanera/shared/events";
import { ACTIVITY_ACTION, ACTIVITY_ENTITY_TYPE, boardSeparators, cards, lists } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db.js";
import { assignedCardVisibility, type assertBoardAccess } from "../../lib/access.js";
import { recordActivity } from "../../lib/activity.js";
import { moveToLaneTop, type LaneTopMove } from "../../lib/board-lane.js";
import { badRequest } from "../../lib/errors.js";
import { IN_PROGRESS_CLOCK_COLUMNS } from "../../lib/in-progress-clock.js";
import { emitToBoard } from "../../realtime/emit.js";

type BoardAccessContext = Awaited<ReturnType<typeof assertBoardAccess>>;

const NOT_IN_LANE = "every item must be an active card or separator in this board's list";

/**
 * Bulk reorder of one board's lane in one list (`POST /boards/:boardId/lists/:listId/reorder`):
 * the same outcome as a person dragging the listed items to the top of the list one after another,
 * in one transaction instead of one request per item.
 *
 * It deliberately mirrors the single-item moves so a ranking looks the same whoever made it: only
 * listed items change position and they land above every board's cards in the shared workspace
 * list (as in Global Work), cards record no activity and run no automations (same-list moves are
 * reorders), separators record "moved" as a separator drag does, and each item emits its usual
 * `*:moved` event for clients, webhooks and MCP event subscribers.
 */
export async function reorderLane({
  userId,
  ctx,
  boardId,
  listId,
  items,
}: {
  userId: string;
  ctx: BoardAccessContext;
  boardId: string;
  listId: string;
  items: dto.ReorderLaneBody["items"];
}) {
  const [list] = await db.select({ workspaceId: lists.workspaceId }).from(lists).where(eq(lists.id, listId)).limit(1);
  if (!list || list.workspaceId !== ctx.workspaceId) throw badRequest("target list not in board workspace");

  const cardIds = items.filter((item) => item.type === "card").map((item) => item.id);
  if (ctx.assignedItemsOnly && cardIds.length > 0) {
    // Assigned-items-only members may reorder only the cards they can see, as with single moves.
    // The error does not say which item failed, so it reveals nothing about hidden cards.
    const visible = await db
      .select({ id: cards.id })
      .from(cards)
      .where(and(inArray(cards.id, cardIds), assignedCardVisibility(userId)));
    if (visible.length !== cardIds.length) throw badRequest(NOT_IN_LANE);
  }

  const { moves, clocks } = await db.transaction(async (tx) => {
    // Serialise with single card moves into this list, which take the same lock before placing.
    await tx.select({ id: lists.id }).from(lists).where(eq(lists.id, listId)).for("update").limit(1);
    const moves = await moveToLaneTop(listId, boardId, items, tx);
    if (!moves) throw badRequest(NOT_IN_LANE);

    for (const move of moves.filter((m) => m.type === "separator")) {
      await recordActivity(tx, {
        boardId,
        workspaceId: ctx.workspaceId,
        actorId: userId,
        entityType: ACTIVITY_ENTITY_TYPE.SEPARATOR,
        entityId: move.id,
        action: ACTIVITY_ACTION.MOVED,
        payload: { fromListId: listId, toListId: listId, prevPosition: move.prevPosition, position: move.position },
      });
    }

    // `card:moved` carries each card's time-in-progress clock, which a same-list move leaves as is.
    const movedCardIds = moves.filter((m) => m.type === "card").map((m) => m.id);
    const clockRows = movedCardIds.length > 0
      ? await tx.select({ id: cards.id, ...IN_PROGRESS_CLOCK_COLUMNS }).from(cards).where(inArray(cards.id, movedCardIds))
      : [];
    const clocks = new Map(clockRows.map((row) => [row.id, inProgressClockOf(row)]));
    return { moves, clocks };
  });

  // moveToLaneTop moves every listed item or, when the order already matched, none of them.
  const positions = moves.length > 0
    ? new Map(moves.map((move) => [`${move.type}:${move.id}`, move.position]))
    : await currentPositions(items);
  const response: dto.ReorderLaneResponse = {
    boardId,
    listId,
    changed: moves.length,
    items: items.map((item) => {
      const itemKey = `${item.type}:${item.id}`;
      return { type: item.type, id: item.id, position: positions.get(itemKey)! };
    }),
  };
  return { moves, clocks, response };
}

/** Positions of the listed items when the order already matched and nothing moved. */
async function currentPositions(items: dto.ReorderLaneBody["items"]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const cardIds = items.filter((item) => item.type === "card").map((item) => item.id);
  const separatorIds = items.filter((item) => item.type === "separator").map((item) => item.id);
  if (cardIds.length > 0) {
    for (const row of await db.select({ id: cards.id, position: cards.position }).from(cards).where(inArray(cards.id, cardIds))) {
      result.set(`card:${row.id}`, row.position);
    }
  }
  if (separatorIds.length > 0) {
    for (const row of await db.select({ id: boardSeparators.id, position: boardSeparators.position }).from(boardSeparators).where(inArray(boardSeparators.id, separatorIds))) {
      result.set(`separator:${row.id}`, row.position);
    }
  }
  return result;
}

/** Post-commit fanout: one `*:moved` event per moved item, in request order, as drags send them. */
export async function emitLaneReordered({
  boardId,
  listId,
  moves,
  clocks,
}: {
  boardId: string;
  listId: string;
  moves: LaneTopMove[];
  clocks: Map<string, InProgressClock>;
}): Promise<void> {
  for (const move of moves) {
    if (move.type === "card") {
      await emitToBoard(boardId, SERVER_EVENTS.CARD_MOVED, {
        boardId,
        cardId: move.id,
        fromListId: listId,
        toListId: listId,
        position: move.position,
        prevPosition: move.prevPosition,
        ...clocks.get(move.id)!,
      });
    } else {
      await emitToBoard(boardId, SERVER_EVENTS.SEPARATOR_MOVED, {
        boardId,
        separatorId: move.id,
        fromListId: listId,
        toListId: listId,
        position: move.position,
        prevPosition: move.prevPosition,
      });
    }
  }
}
