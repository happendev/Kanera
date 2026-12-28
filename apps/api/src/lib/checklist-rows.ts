import type { WireCardChecklist } from "@kanera/shared/events";
import { cardChecklistItems, cardChecklists } from "@kanera/shared/schema";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "../db.js";

const singleCardChecklistsQuery = db
  .select()
  .from(cardChecklists)
  .where(eq(cardChecklists.cardId, sql.placeholder("cardId")))
  .orderBy(asc(cardChecklists.position))
  .prepare("cardDetailChecklists");

const singleCardChecklistItemsQuery = db
  .select({ item: cardChecklistItems, checklistId: cardChecklistItems.checklistId })
  .from(cardChecklistItems)
  .innerJoin(cardChecklists, eq(cardChecklists.id, cardChecklistItems.checklistId))
  .where(eq(cardChecklists.cardId, sql.placeholder("cardId")))
  .orderBy(asc(cardChecklists.position), asc(cardChecklistItems.position))
  .prepare("cardDetailChecklistItems");

export async function loadChecklistsForCards(cardIds: readonly string[], tx: Tx = db): Promise<Map<string, WireCardChecklist[]>> {
  if (cardIds.length === 0) return new Map();
  // A transaction handle uses one pg client; keep its queries sequential.
  const checklistRows = await tx.select().from(cardChecklists).where(inArray(cardChecklists.cardId, cardIds)).orderBy(asc(cardChecklists.cardId), asc(cardChecklists.position));
  if (checklistRows.length === 0) return new Map();
  const itemRows = await tx
    .select({ item: cardChecklistItems, checklistId: cardChecklistItems.checklistId })
    .from(cardChecklistItems)
    .innerJoin(cardChecklists, eq(cardChecklists.id, cardChecklistItems.checklistId))
    .where(inArray(cardChecklists.cardId, cardIds))
    .orderBy(asc(cardChecklists.cardId), asc(cardChecklists.position), asc(cardChecklistItems.position));
  const itemsByChecklist = new Map<string, typeof cardChecklistItems.$inferSelect[]>();
  for (const row of itemRows) {
    const items = itemsByChecklist.get(row.checklistId);
    if (items) items.push(row.item);
    else itemsByChecklist.set(row.checklistId, [row.item]);
  }
  const checklistsByCard = new Map<string, WireCardChecklist[]>();
  for (const checklist of checklistRows) {
    const checklists = checklistsByCard.get(checklist.cardId) ?? [];
    checklists.push({ ...checklist, items: itemsByChecklist.get(checklist.id) ?? [] });
    checklistsByCard.set(checklist.cardId, checklists);
  }
  return checklistsByCard;
}

export async function loadChecklistsForCard(cardId: string, tx: Tx = db): Promise<WireCardChecklist[]> {
  if (tx !== db) return (await loadChecklistsForCards([cardId], tx)).get(cardId) ?? [];
  const checklistRows = await singleCardChecklistsQuery.execute({ cardId });
  if (checklistRows.length === 0) return [];
  const itemRows = await singleCardChecklistItemsQuery.execute({ cardId });
  const itemsByChecklist = new Map<string, typeof cardChecklistItems.$inferSelect[]>();
  for (const row of itemRows) {
    const items = itemsByChecklist.get(row.checklistId);
    if (items) items.push(row.item);
    else itemsByChecklist.set(row.checklistId, [row.item]);
  }
  return checklistRows.map((checklist) => ({ ...checklist, items: itemsByChecklist.get(checklist.id) ?? [] }));
}
