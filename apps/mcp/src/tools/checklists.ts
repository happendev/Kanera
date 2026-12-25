// Checklist trees: reads, atomic batch creation and edits, and text-based item targeting.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { KaneraApiError, type KaneraClient } from "../kanera-client.js";
import { registerKaneraTool, type KaneraMcpContext } from "./registry.js";
import { cardDueDate, cardDueDateSlot, cardReference, DUE_DATE_INPUT, dueDateSlot, formatIssuePath, localDateInput, positionAnchor, resolveCardReference, uuid, validationError } from "./shared.js";

const checklistText = z.string().trim().min(1).max(2000).describe("Non-empty checklist-item text, up to 2,000 characters.");
const checklistDescription = z.string().max(50000).nullable().describe("Markdown item description, or null to clear it.");
const checklistCompleted = z.boolean().describe("Whether the checklist item is complete.");
const checklistAssigneeId = uuid.nullable().describe("Assignee user UUID, or null to unassign the item.");
const checklistItemFields = z.strictObject({
  text: checklistText.optional(),
  description: checklistDescription.optional(),
  completed: checklistCompleted.optional(),
  assigneeId: checklistAssigneeId.optional(),
  dueDateLocalDate: cardDueDate.optional(),
  dueDateSlot: cardDueDateSlot.optional(),
});
const bulkChecklistItemFields = z.strictObject({
  assigneeId: checklistAssigneeId.optional(),
  dueDateLocalDate: cardDueDate.optional(),
  dueDateSlot: cardDueDateSlot.optional(),
});
const bulkChecklistItemChanges = z.union([
  bulkChecklistItemFields.extend({ assigneeId: checklistAssigneeId }),
  bulkChecklistItemFields.extend({ dueDateLocalDate: cardDueDate }),
]);
// Checklist trees for agents. The product allows exactly one nesting level: top-level items may own
// sub-checklists, and sub-checklist items are leaves with text and completion only. Encoding that
// in the item schemas (strict leaf objects with no subChecklists field) lets a model see the rule
// before submitting instead of discovering it from a rejection.
const CHECKLIST_DEPTH_RULES = "One nesting level: only top-level items own sub-checklists; sub-checklist items take only text and completed.";
const CHECKLIST_BATCH_RULES = "Validated in full before writing; errors name the field, e.g. items[2].subChecklists[0].items[1].text. Reuse the idempotencyKey when retrying.";
const CHECKLIST_TARGETING_RULES = "Target the checklist by checklistId (preferred) or exact checklistTitle; an ambiguous title is rejected, never guessed.";
const CHECKLIST_ITEM_TARGETING_RULES = "Target items by itemId (preferred) or exact itemText, optionally scoped by checklistId; ambiguous text is rejected with candidate ids, never guessed.";

const checklistTitleInput = z.string().trim().min(1).max(500).describe("Checklist title, up to 500 characters.");
const subChecklistItemInput = z.strictObject({
  text: checklistText,
  completed: checklistCompleted.optional(),
}).describe("Leaf item: text and completed only.");
const subChecklistInput = z.strictObject({
  title: checklistTitleInput,
  items: z.array(subChecklistItemInput).max(200).optional().describe("Leaf items in order."),
}).describe("Sub-checklist owned by the new item.");
const newChecklistItemShape = {
  text: checklistText,
  description: z.string().max(50000).optional().describe("Markdown description."),
  completed: checklistCompleted.optional(),
  assigneeId: uuid.optional().describe("Assignee user UUID; a non-observer board member."),
  dueDateLocalDate: localDateInput.optional().describe(`${DUE_DATE_INPUT}.`),
  dueDateSlot: dueDateSlot.optional().describe("Due-time slot; needs dueDateLocalDate."),
  subChecklists: z.array(subChecklistInput).max(20).optional().describe("Sub-checklists to create under this item, in order."),
};
const newChecklistItemInput = z.strictObject(newChecklistItemShape).describe("New item; only text is required.");
const checklistTargetShape = {
  checklistId: uuid.optional().describe("Target checklist UUID (preferred), or use checklistTitle."),
  checklistTitle: z.string().trim().min(1).max(500).optional().describe("Exact target checklist title, case-insensitive."),
};
const itemTargetShape = {
  itemId: uuid.optional().describe("Checklist-item UUID (preferred), or use itemText."),
  itemText: z.string().trim().min(1).max(2000).optional().describe("Exact item text, case-insensitive."),
  checklistId: uuid.optional().describe("Optional checklist that must contain the item; scopes itemText."),
};
const optionalItemAnchor = positionAnchor.optional().describe("Insertion point among the checklist's items; omit to append.");

function itemAnchorBody(anchor: z.infer<typeof positionAnchor> | undefined) {
  if (!anchor) return {};
  return anchor.side === "after" ? { afterItemId: anchor.id } : { beforeItemId: anchor.id };
}

type ApiItem = {
  id: string;
  checklistId: string;
  text: string;
  description: string | null;
  assigneeId: string | null;
  dueDateLocalDate: string | null;
  dueDateSlot: string | null;
  completedAt: string | null;
};
type ApiChecklist = { id: string; title: string; parentItemId: string | null; items: ApiItem[] };

type ChecklistTreeLeaf = { id: string; text: string; completed: boolean; completedAt: string | null };
type ChecklistTreeItem = ChecklistTreeLeaf & {
  description: string | null;
  assigneeId: string | null;
  dueDateLocalDate: string | null;
  dueDateSlot: string | null;
  subChecklists: Array<{ id: string; title: string; items: ChecklistTreeLeaf[] }>;
};

function treeLeaf(item: ApiItem): ChecklistTreeLeaf {
  return { id: item.id, text: item.text, completed: item.completedAt !== null, completedAt: item.completedAt };
}

function treeItem(item: ApiItem, subChecklists: readonly ApiChecklist[]): ChecklistTreeItem {
  return {
    ...treeLeaf(item),
    description: item.description,
    assigneeId: item.assigneeId,
    dueDateLocalDate: item.dueDateLocalDate,
    dueDateSlot: item.dueDateSlot,
    subChecklists: subChecklists.map((sub) => ({ id: sub.id, title: sub.title, items: sub.items.map(treeLeaf) })),
  };
}

/**
 * Nests the API's flat checklist array (sub-checklists name their owning item) into the shape a
 * model reads naturally, keeping every id needed for follow-up edits and dropping storage noise
 * such as fractional positions and timestamps. A sub-checklist whose parent is not in the input
 * (a focused read of one sub-checklist) is returned as a root that keeps its parentItemId.
 */
function checklistForest(checklists: readonly ApiChecklist[]) {
  const ids = new Set(checklists.map((checklist) => checklist.id));
  const itemIds = new Set(checklists.flatMap((checklist) => checklist.items.map((item) => item.id)));
  const subsByItem = new Map<string, ApiChecklist[]>();
  for (const checklist of checklists) {
    if (checklist.parentItemId && itemIds.has(checklist.parentItemId)) {
      subsByItem.set(checklist.parentItemId, [...(subsByItem.get(checklist.parentItemId) ?? []), checklist]);
    }
  }
  return checklists
    .filter((checklist) => !checklist.parentItemId || !itemIds.has(checklist.parentItemId))
    .filter((checklist) => ids.has(checklist.id))
    .map((checklist) => ({
      id: checklist.id,
      title: checklist.title,
      parentItemId: checklist.parentItemId,
      items: checklist.parentItemId
        ? checklist.items.map(treeLeaf)
        : checklist.items.map((item) => treeItem(item, subsByItem.get(item.id) ?? [])),
    }));
}

function checklistItemResult(item: ApiItem & { subChecklists?: ApiChecklist[] }) {
  return { checklistId: item.checklistId, ...treeItem(item, item.subChecklists ?? []) };
}

function normalizedTargetText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function targetError(status: 400 | 404, code: string, path: (string | number)[], message: string, extra: Record<string, unknown> = {}): never {
  const field = formatIssuePath(path);
  throw new KaneraApiError(status, code, field ? `${field}: ${message}` : message, null, { issues: [{ path, message }], ...extra });
}

async function cardChecklists(api: KaneraClient, cardId: string): Promise<ApiChecklist[]> {
  return (await api.get<{ checklists: ApiChecklist[] }>(`/api/v1/cards/${cardId}/checklists`)).checklists;
}

async function resolveChecklistTarget(api: KaneraClient, cardId: string, target: { checklistId?: string; checklistTitle?: string }): Promise<string> {
  if (target.checklistId && target.checklistTitle) validationError("provide checklistId or checklistTitle, not both");
  if (target.checklistId) return target.checklistId;
  if (!target.checklistTitle) validationError("provide checklistId (preferred) or checklistTitle");
  const wanted = normalizedTargetText(target.checklistTitle);
  const matches = (await cardChecklists(api, cardId)).filter((checklist) => normalizedTargetText(checklist.title) === wanted);
  if (matches.length === 0) targetError(404, "NOT_FOUND", ["checklistTitle"], `no checklist on this card is titled "${target.checklistTitle}"`);
  if (matches.length > 1) {
    targetError(400, "AMBIGUOUS_TARGET", ["checklistTitle"], `${matches.length} checklists are titled "${target.checklistTitle}"; pass checklistId`, {
      candidates: matches.map((checklist) => ({ checklistId: checklist.id, title: checklist.title, parentItemId: checklist.parentItemId })),
    });
  }
  return matches[0]!.id;
}

/**
 * Resolves item targets to UUIDs. UUIDs stay authoritative: text is matched only when no id is
 * given, exactly (case- and whitespace-insensitive), and a match count other than one fails with
 * the entry's path instead of picking a candidate. One checklist read serves the whole batch, and
 * it is skipped entirely when every target is already a UUID with no checklist to verify.
 */
async function resolveItemTargets(
  api: KaneraClient,
  cardId: string,
  targets: ReadonlyArray<{ itemId?: string; itemText?: string; checklistId?: string }>,
  pathFor: (index: number) => (string | number)[],
  options: { verifyChecklistIds?: boolean } = {},
): Promise<string[]> {
  targets.forEach((target, index) => {
    if (target.itemId && target.itemText) targetError(400, "VALIDATION_ERROR", [...pathFor(index), "itemText"], "provide itemId or itemText, not both");
    if (!target.itemId && !target.itemText) targetError(400, "VALIDATION_ERROR", [...pathFor(index), "itemId"], "provide itemId (preferred) or itemText");
  });
  const needsRead = targets.some((target) => target.itemText || (options.verifyChecklistIds && target.checklistId));
  if (!needsRead) return targets.map((target) => target.itemId!);
  const checklists = await cardChecklists(api, cardId);
  const items = checklists.flatMap((checklist) => checklist.items.map((item) => ({ item, checklist })));
  return targets.map((target, index) => {
    if (target.itemId) {
      if (target.checklistId && options.verifyChecklistIds) {
        const found = items.find((entry) => entry.item.id === target.itemId);
        if (!found || found.checklist.id !== target.checklistId) {
          targetError(404, "NOT_FOUND", [...pathFor(index), "itemId"], "checklist item is not in the given checklist on this card");
        }
      }
      return target.itemId;
    }
    const wanted = normalizedTargetText(target.itemText!);
    const matches = items.filter((entry) =>
      normalizedTargetText(entry.item.text) === wanted && (!target.checklistId || entry.checklist.id === target.checklistId));
    if (matches.length === 0) targetError(404, "NOT_FOUND", [...pathFor(index), "itemText"], `no checklist item on this card matches "${target.itemText}"`);
    if (matches.length > 1) {
      targetError(400, "AMBIGUOUS_TARGET", [...pathFor(index), "itemText"], `${matches.length} checklist items match "${target.itemText}"; pass itemId or scope with checklistId`, {
        candidates: matches.map(({ item, checklist }) => ({ itemId: item.id, text: item.text, checklistId: checklist.id, checklistTitle: checklist.title })),
      });
    }
    return matches[0]!.item.id;
  });
}

export function registerChecklistTools(server: McpServer, ctx: KaneraMcpContext) {
  registerKaneraTool(server, "checklists.get", `Read one card's checklists as a nested tree: checklists > items > sub-checklists > leaf items, with every UUID needed for follow-up edits, in display order. Cheaper than cards.get when only checklists matter. Pass checklistId to return just that checklist and its items' sub-checklists. ${CHECKLIST_DEPTH_RULES}`, {
    cardId: cardReference,
    checklistId: uuid.optional().describe("Return only this checklist (with its items' sub-checklists); omit for all checklists on the card."),
  }, async (a, api) => {
    const cardId = await resolveCardReference(api, a.cardId);
    const result = await api.get<{ checklists: ApiChecklist[] }>(`/api/v1/cards/${cardId}/checklists`, { checklistId: a.checklistId });
    return { cardId, checklists: checklistForest(result.checklists) };
  }, ctx);
  registerKaneraTool(server, "checklists.create", `Create a checklist with its full contents in one call: optional items, each top-level item optionally carrying description, assignee, due date, completion, and its own subChecklists. The server generates and connects all ids atomically and returns the nested tree with them, so no follow-up read is needed. With parentItemId the new checklist is itself a sub-checklist of that top-level item, and its items may set only text and completed. ${CHECKLIST_DEPTH_RULES} ${CHECKLIST_BATCH_RULES} Requires board editor access and a write-capable credential.`, {
    cardId: cardReference,
    title: z.string().trim().min(1).max(500).describe("Checklist title, up to 500 characters."),
    parentItemId: uuid.nullable().optional().describe("Top-level checklist item that owns this sub-checklist; omit or null for a card-level checklist."),
    items: z.array(newChecklistItemInput).max(200).optional().describe("Initial items in display order (up to 200; 500 including sub-checklist items). With parentItemId, items may set only text and completed."),
  }, async (a, api) => {
    const created = await api.post<ApiChecklist & { subChecklists?: ApiChecklist[] }>(
      `/api/v1/cards/${await resolveCardReference(api, a.cardId)}/checklists`,
      { title: a.title, parentItemId: a.parentItemId, ...(a.items && { items: a.items }) },
    );
    return checklistForest([created, ...(created.subChecklists ?? [])])[0]!;
  }, ctx);
  registerKaneraTool(server, "checklists.update", "Rename a checklist. Requires board editor access and a write-capable credential.", { cardId: cardReference, checklistId: uuid, title: z.string().trim().min(1).max(500) }, async (a, api) =>
    api.patch(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/checklists/${a.checklistId}`, { title: a.title }), ctx);
  registerKaneraTool(server, "checklists.delete", "Delete a checklist, its items, and any sub-checklists those items own. This is destructive and requires board editor access with a write-capable credential.", { cardId: cardReference, checklistId: uuid }, async (a, api) =>
    api.delete(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/checklists/${a.checklistId}`), ctx);
  registerKaneraTool(server, "checklists.move", "Reorder a checklist using one explicit before/after anchor; a null anchor id means the top for side \"after\" and the bottom for side \"before\". A sub-checklist reorders only among the sub-checklists of its own parent item. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    checklistId: uuid,
    anchor: positionAnchor,
  }, async (a, api) => api.post(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/checklists/${a.checklistId}/move`,
    a.anchor.side === "after" ? { afterChecklistId: a.anchor.id } : { beforeChecklistId: a.anchor.id }), ctx);
  registerKaneraTool(server, "checklists.add_items", `Add one or more items to one checklist in one atomic call, in request order. Only text is required; a top-level item may also set description, assigneeId, due date, completed, and its own subChecklists. An optional anchor positions the block (default: appended). Returns every created item with its id and sub-checklist ids. ${CHECKLIST_TARGETING_RULES} ${CHECKLIST_DEPTH_RULES} ${CHECKLIST_BATCH_RULES} Requires board editor access and a write-capable credential.`, {
    cardId: cardReference,
    ...checklistTargetShape,
    items: z.array(newChecklistItemInput).min(1).max(200).describe("Items to add in display order (up to 200; 500 including sub-checklist items). Items added to a sub-checklist may set only text and completed."),
    anchor: optionalItemAnchor,
  }, async (a, api) => {
    const cardId = await resolveCardReference(api, a.cardId);
    const target = await resolveChecklistTarget(api, cardId, a);
    const created = await api.post<{ items: Array<ApiItem & { subChecklists?: ApiChecklist[] }> }>(
      `/api/v1/cards/${cardId}/checklists/${target}/items/batch`,
      { items: a.items, ...itemAnchorBody(a.anchor) },
    );
    return { checklistId: target, items: created.items.map(checklistItemResult) };
  }, ctx);
  registerKaneraTool(server, "checklists.update_items", `Update one or more checklist items on one card in one atomic call: text, completed, description, assignee, or due date, with different changes per item (for example completing five chosen steps or giving items different owners). Description, assignee, and due date apply only to top-level items; sub-checklist leaves take text and completed only. Each entry names an item (itemId preferred) and its own changes; the whole batch is validated before anything is written and errors name the entry, such as updates[3].changes.assigneeId. To set or clear the same assignee or due date on EVERY item of one top-level checklist, pass everyItem instead of updates; repeating that is idempotent. ${CHECKLIST_ITEM_TARGETING_RULES} Requires board editor access and a write-capable credential.`, {
    cardId: cardReference,
    updates: z.array(z.strictObject({
      ...itemTargetShape,
      // A flat object rather than a one-arm-per-field union (which would encode "non-empty" but
      // cost ~6k catalog characters). The API rejects an empty object with the entry's path, so the
      // rule is still enforced before anything is written.
      changes: checklistItemFields.describe("Fields to change on this item; at least one."),
    })).min(1).max(200).optional().describe("Up to 200 entries, each naming one distinct item and its changes. Omit when passing everyItem."),
    everyItem: z.strictObject({
      checklistId: uuid.describe("Top-level checklist whose items all change."),
      changes: bulkChecklistItemChanges.describe("assigneeId and/or a due date (null clears), applied to every item."),
    }).optional().describe("Apply the same assignee or due date to every item in one checklist. Omit when passing updates."),
  }, async (a, api) => {
    if ((a.updates === undefined) === (a.everyItem === undefined)) validationError("pass exactly one of updates (per-item changes) or everyItem (one change for a whole checklist)");
    const cardId = await resolveCardReference(api, a.cardId);
    if (a.everyItem) return api.patch(`/api/v1/cards/${cardId}/checklists/${a.everyItem.checklistId}/items/bulk`, a.everyItem.changes);
    // The batch route addresses items by id alone, so an entry's optional checklistId is verified
    // here against the same read that resolves any itemText targets.
    const updates = a.updates!;
    const itemIds = await resolveItemTargets(api, cardId, updates, (index) => ["updates", index], { verifyChecklistIds: true });
    const result = await api.patch<{ items: ApiItem[] }>(`/api/v1/cards/${cardId}/checklist-items`, {
      updates: updates.map((update, index) => ({ itemId: itemIds[index]!, changes: update.changes })),
    });
    return { items: result.items.map(checklistItemResult) };
  }, ctx);
  registerKaneraTool(server, "checklists.delete_item", `Delete a checklist item and any sub-checklists it owns. The server derives the item's checklist; checklistId is optional and, when given, must contain the item. ${CHECKLIST_ITEM_TARGETING_RULES} This is destructive and requires board editor access with a write-capable credential.`, {
    cardId: cardReference,
    ...itemTargetShape,
  }, async (a, api) => {
    const cardId = await resolveCardReference(api, a.cardId);
    const [itemId] = await resolveItemTargets(api, cardId, [a], () => []);
    return api.delete(a.checklistId
      ? `/api/v1/cards/${cardId}/checklists/${a.checklistId}/items/${itemId}`
      : `/api/v1/cards/${cardId}/checklist-items/${itemId}`);
  }, ctx);
  registerKaneraTool(server, "checklists.move_item", "Move or reorder a checklist item, optionally into another checklist, using one explicit anchor. A null anchor id means the top for side \"after\" and the bottom for side \"before\". Items move only within one ownership group: between top-level checklists, or between sub-checklists of the same parent item. An item cannot be promoted into a top-level checklist, demoted into a sub-checklist, or moved under a different parent item; recreate it instead. The server derives the source checklist from itemId. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    checklistId: uuid.optional().describe("Source checklist id; optional because the server derives it from itemId. When given, it must contain the item."),
    itemId: uuid,
    targetChecklistId: uuid.optional().describe("Destination checklist id with the same parent as the source; omit to reorder within the source checklist."),
    anchor: positionAnchor,
  }, async (a, api) => {
    const cardId = await resolveCardReference(api, a.cardId);
    const path = a.checklistId
      ? `/api/v1/cards/${cardId}/checklists/${a.checklistId}/items/${a.itemId}/move`
      : `/api/v1/cards/${cardId}/checklist-items/${a.itemId}/move`;
    return api.post(path, {
      checklistId: a.targetChecklistId,
      ...(a.anchor.side === "after" ? { afterItemId: a.anchor.id } : { beforeItemId: a.anchor.id }),
    });
  }, ctx);
}
