import { CARD_TITLE_MAX_LENGTH } from "@kanera/shared/card-value-limits";
import { SERVER_EVENTS, type WireCard } from "@kanera/shared/events";
import { cardChecklistItems, cardChecklists, cards } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import type { AuthClaims } from "../../auth/plugin.js";
import { lockCardsForWrite } from "../../lib/card-write-lock.js";
import { loadChecklistsForCard } from "../../lib/checklist-rows.js";
import { notFound } from "../../lib/errors.js";
import type { Mailer } from "../../lib/mailer.js";
import { emitToBoard } from "../../realtime/emit.js";
import type { loadChecklistItemTarget } from "./card-checklist-items.js";
import { createCard, emitCardCreate, prepareCardCreate } from "./create-card.js";

type ChecklistItemTarget = Awaited<ReturnType<typeof loadChecklistItemTarget>>;

/**
 * Turns a checklist item into a card of its own, placed directly below the item's card in the same
 * list. The item's text, description, assignee and due date carry over, and its sub-checklists
 * become the new card's checklists. The item is removed in the same transaction as the create, so
 * a failure leaves neither a stray card nor a lost item.
 */
export async function convertChecklistItemToCard({ auth, target }: { auth: AuthClaims; target: ChecklistItemTarget }) {
  const { card: source, checklist, current: item } = target;
  // Item text allows more than a card title. A long item keeps a shortened title and its full
  // text at the top of the description, so nothing is lost.
  const fitsTitle = item.text.length <= CARD_TITLE_MAX_LENGTH;
  const title = fitsTitle ? item.text : `${item.text.slice(0, CARD_TITLE_MAX_LENGTH - 1)}…`;
  const description = [fitsTitle ? null : item.text, item.description].filter(Boolean).join("\n\n") || undefined;

  const prepared = await prepareCardCreate({
    auth,
    boardId: source.boardId,
    listId: source.listId,
    body: {
      title,
      description,
      afterItem: { type: "card", id: source.id },
      assigneeIds: item.assigneeId ? [item.assigneeId] : undefined,
      dueDateLocalDate: item.dueDateLocalDate ?? undefined,
      dueDateSlot: item.dueDateSlot ?? undefined,
    },
    allowGlobalWorkLayoutMoves: false,
  });
  // No clientToken is sent, so a create can never be a replay.
  if (prepared.kind !== "ready") throw new Error("checklist item conversion unexpectedly replayed a card create");
  const { plan } = prepared;
  // Keep the zone the item's due date was set in rather than the converting user's, so the card
  // turns overdue at the same moment the item would have.
  if (plan.dueDate && item.dueDateTimezone) plan.dueDate = { ...plan.dueDate, dueDateTimezone: item.dueDateTimezone };

  const result = await createCard({
    auth,
    plan,
    withinTransaction: async (tx, created) => {
      await lockCardsForWrite(tx, [source.id]);
      // Re-home the sub-checklists before the delete, whose cascade would otherwise remove them.
      // Sub-checklists are one level deep, so they become ordinary top-level checklists.
      await tx
        .update(cardChecklists)
        .set({ cardId: created.id, parentItemId: null, updatedAt: new Date() })
        .where(eq(cardChecklists.parentItemId, item.id));
      const [deleted] = await tx.delete(cardChecklistItems).where(eq(cardChecklistItems.id, item.id)).returning({ id: cardChecklistItems.id });
      // Someone deleted the item since it was loaded: roll the new card back with it.
      if (!deleted) throw notFound("checklist item not found");
      await tx.update(cards).set({ updatedAt: new Date() }).where(eq(cards.id, source.id));
    },
  });
  if (result.kind !== "created") throw new Error("checklist item conversion unexpectedly replayed a card create");
  const movedChecklists = await loadChecklistsForCard(result.card.id);
  return { source, checklist, item, result, movedChecklists };
}

export async function emitChecklistItemConversion({ auth, mailer, converted }: {
  auth: AuthClaims;
  mailer: Mailer;
  converted: Awaited<ReturnType<typeof convertChecklistItemToCard>>;
}): Promise<WireCard> {
  const { source, checklist, item, result, movedChecklists } = converted;
  const { boardId } = source;
  // Item removal first: clients drop the item's sub-checklists with it, before the same
  // checklists arrive on the new card.
  await emitToBoard(boardId, SERVER_EVENTS.CARD_CHECKLIST_ITEM_DELETED, {
    boardId, cardId: source.id, checklistId: checklist.id, checklistParentItemId: checklist.parentItemId, itemId: item.id, completedAt: item.completedAt,
  });
  const card = await emitCardCreate({ auth, mailer, result });
  for (const moved of movedChecklists) {
    await emitToBoard(boardId, SERVER_EVENTS.CARD_CHECKLIST_CREATED, { boardId, cardId: card.id, checklist: moved });
  }
  return card;
}
