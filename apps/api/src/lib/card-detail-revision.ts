import { SERVER_EVENTS, type ServerToClientEvents } from "@kanera/shared/events";
import { cards } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db.js";

/**
 * Publication carries the owning card's committed revision, never a deployment-wide counter.
 * Read after the mutation commits: a detail read at/above this revision includes that write.
 * This is conservative when another write commits before publication; it is not an ordering token
 * for individual event payloads. Non-card board events need no database lookup or revision.
 */
export async function cardDetailRevisionForEvent<E extends keyof ServerToClientEvents>(
  boardId: string, event: E, payload: Parameters<ServerToClientEvents[E]>[0],
): Promise<CardDetailRevisionStamp> {
  return (await cardDetailRevisionsForEvents(boardId, [{ event, payload }]))[0]!;
}

type CardDetailRevisionStamp = { detailRevision?: string; detailRevisions?: Record<string, string> };

function cardIdsForEvent<E extends keyof ServerToClientEvents>(event: E, payload: Parameters<ServerToClientEvents[E]>[0]): string[] {
  if (event === SERVER_EVENTS.CARD_REBALANCED && "positions" in payload) return payload.positions.map(({ id }) => id);
  if ("cardId" in payload && typeof payload.cardId === "string") return [payload.cardId];
  if ("card" in payload && payload.card && "id" in payload.card) return [payload.card.id];
  if ("attachment" in payload && payload.attachment && "cardId" in payload.attachment) return [payload.attachment.cardId];
  return [];
}

/** The same stamp for a run of one board's events, read with a single query. */
export async function cardDetailRevisionsForEvents<E extends keyof ServerToClientEvents>(
  boardId: string, events: { event: E; payload: Parameters<ServerToClientEvents[E]>[0] }[],
): Promise<CardDetailRevisionStamp[]> {
  const cardIdsByEvent = events.map(({ event, payload }) => cardIdsForEvent(event, payload));
  const cardIds = Array.from(new Set(cardIdsByEvent.flat()));
  if (!cardIds.length) return events.map(() => ({}));
  const rows = await db.select({ id: cards.id, revision: cards.detailRevision }).from(cards)
    .where(and(eq(cards.boardId, boardId), inArray(cards.id, cardIds)));
  const revisionByCard = new Map(rows.map(({ id, revision }) => [id, String(revision)]));
  return events.map(({ event }, index): CardDetailRevisionStamp => {
    const ids = cardIdsByEvent[index]!.filter((id) => revisionByCard.has(id));
    if (!cardIdsByEvent[index]!.length) return {};
    if (event === SERVER_EVENTS.CARD_REBALANCED) {
      // A board rebalance spans independent counters; comparing one card's revision with another's
      // would drop valid updates when a quieter card has a smaller number.
      return { detailRevisions: Object.fromEntries(ids.map((id) => [id, revisionByCard.get(id)!])) };
    }
    return ids[0] ? { detailRevision: revisionByCard.get(ids[0])! } : {};
  });
}
