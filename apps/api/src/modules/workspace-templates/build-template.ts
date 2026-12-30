import {
  CARD_LABEL_NAME_MAX_LENGTH,
  CUSTOM_FIELD_OPTION_LABEL_MAX_LENGTH,
  iconTokenSchema,
  WORKSPACE_ENTITY_NAME_MAX_LENGTH,
  WORKSPACE_SEED_LIMITS,
  workspaceTemplateContent,
  type WorkspaceTemplateContent,
  type WorkspaceTemplateCounts,
  type WorkspaceTemplateOmission,
  type WorkspaceTemplateSection,
} from "@kanera/shared/dto";
import {
  automationActions,
  automations,
  boards,
  cardChecklistItems,
  cardChecklists,
  cardLabelAssignments,
  cardLabels,
  cards,
  customFields,
  lists,
} from "@kanera/shared/schema";
import { and, asc, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { db, type Tx } from "../../db.js";
import { loadChecklistTemplates } from "../../lib/checklist-templates.js";
import { attachFieldOptions } from "../../lib/custom-fields.js";
import { badRequest } from "../../lib/errors.js";
import { templateAutomations } from "./template-automations.js";
import { detachMarkdown } from "./template-markdown.js";
import { uniqueNames } from "./template-names.js";

// Creating from a template sends its content back in one request, and the API reads at most 1 MiB.
const MAX_CONTENT_BYTES = 900 * 1024;
const CHECKLIST_TITLE_MAX_LENGTH = 500;

interface TemplateSource {
  workspaceId: string;
  cardsFromBoardId?: string | null;
}

interface BuiltTemplate {
  content: WorkspaceTemplateContent;
  leftOut: WorkspaceTemplateOmission[];
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/** Icons saved before the catalogue was enforced may be unknown to it; those fall back to the default. */
const knownIcon = (icon: string | null) => (iconTokenSchema.safeParse(icon).success ? icon : null);

export function templateCounts(content: WorkspaceTemplateContent): WorkspaceTemplateCounts {
  return {
    lists: content.lists.length,
    customFields: content.customFields.length,
    labels: content.labels.length,
    checklistTemplates: content.checklistTemplates.length,
    automations: content.automations.length,
    cards: content.cards.length,
  };
}

/**
 * Copies a workspace's setup, and optionally one board's open cards, into template content. Reads
 * one snapshot, so an edit made meanwhile cannot leave a rule naming a list that was not copied.
 */
export function buildTemplate(source: TemplateSource): Promise<BuiltTemplate> {
  return db.transaction((tx) => readTemplate(tx, source), { isolationLevel: "repeatable read", accessMode: "read only" });
}

async function readTemplate(tx: Tx, { workspaceId, cardsFromBoardId }: TemplateSource): Promise<BuiltTemplate> {
  const leftOut: WorkspaceTemplateOmission[] = [];
  const withinLimit = <T>(section: WorkspaceTemplateSection, rows: T[]): T[] => {
    const limit = WORKSPACE_SEED_LIMITS[section];
    if (rows.length > limit) leftOut.push({ kind: "over_limit", section, count: rows.length - limit, limit });
    return rows.slice(0, limit);
  };

  const listRows = withinLimit("lists", await tx.select().from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), isNull(lists.archivedAt))).orderBy(asc(lists.position)));
  const fieldRows = withinLimit("customFields", await attachFieldOptions(await tx.select().from(customFields)
    .where(and(eq(customFields.workspaceId, workspaceId), isNull(customFields.archivedAt))).orderBy(asc(customFields.position)), tx));
  const labelRows = withinLimit("labels", await tx.select().from(cardLabels)
    .where(and(eq(cardLabels.workspaceId, workspaceId), isNull(cardLabels.archivedAt))).orderBy(asc(cardLabels.position)));
  const checklistRows = withinLimit("checklistTemplates", await loadChecklistTemplates(workspaceId, tx));

  const named = <T extends { id: string }>(rows: T[], name: (row: T) => string) => new Map(rows.map((row) => [row.id, name(row)]));
  const listName = uniqueNames("lists", WORKSPACE_ENTITY_NAME_MAX_LENGTH, leftOut);
  const fieldName = uniqueNames("customFields", WORKSPACE_ENTITY_NAME_MAX_LENGTH, leftOut);
  const labelName = uniqueNames("labels", CARD_LABEL_NAME_MAX_LENGTH, leftOut);
  const checklistTitle = uniqueNames("checklistTemplates", CHECKLIST_TITLE_MAX_LENGTH, leftOut);
  const names = {
    lists: named(listRows, (row) => listName(row.name)),
    fields: named(fieldRows, (row) => fieldName(row.name)),
    labels: named(labelRows, (row) => labelName(row.name)),
    checklistTemplates: named(checklistRows, (row) => checklistTitle(row.title)),
    options: new Map(fieldRows.flatMap((field) => {
      const optionLabel = uniqueNames("fieldOptions", CUSTOM_FIELD_OPTION_LABEL_MAX_LENGTH, leftOut);
      return field.options.map((option) => [option.id, optionLabel(option.label)] as const);
    })),
  };

  const ruleRows = withinLimit("automations", await tx.select().from(automations)
    .where(and(eq(automations.workspaceId, workspaceId), isNull(automations.archivedAt))).orderBy(asc(automations.position)));
  const actionRows = ruleRows.length === 0 ? [] : await tx.select().from(automationActions)
    .where(inArray(automationActions.automationId, ruleRows.map((rule) => rule.id))).orderBy(asc(automationActions.position));
  const actionsByRule = groupBy(actionRows, (action) => action.automationId);
  const rules = ruleRows.map((rule) => ({ ...rule, actions: actionsByRule.get(rule.id) ?? [] }));

  const parsed = workspaceTemplateContent.safeParse({
    lists: listRows.map((list) => ({ name: names.lists.get(list.id), icon: knownIcon(list.icon), color: list.color, inProgress: list.inProgress })),
    customFields: fieldRows.map((field) => ({
      name: names.fields.get(field.id),
      icon: knownIcon(field.icon),
      type: field.type,
      allowMultiple: field.allowMultiple,
      showOnCard: field.showOnCard,
      ...(field.type === "select" && {
        options: field.options.map((option) => ({ label: names.options.get(option.id), color: option.color })),
      }),
    })),
    labels: labelRows.map((label) => ({ name: names.labels.get(label.id), color: label.color })),
    checklistTemplates: checklistRows.map((template) => ({
      title: names.checklistTemplates.get(template.id),
      items: template.items.map((item) => item.text),
    })),
    automations: templateAutomations(rules, names, leftOut),
    cards: cardsFromBoardId ? await readCards(tx, { workspaceId, boardId: cardsFromBoardId, names, leftOut }) : [],
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(`This setup cannot be saved as a template: ${issue?.path.join(".")} ${issue?.message}`);
  }
  if (Buffer.byteLength(JSON.stringify(parsed.data)) > MAX_CONTENT_BYTES) {
    throw badRequest("This template is too large to save. Leave the cards out, or shorten their descriptions.");
  }
  return { content: parsed.data, leftOut };
}

/** The board's open cards in reading order: list by list, top to bottom. */
async function readCards(tx: Tx, { workspaceId, boardId, names, leftOut }: {
  workspaceId: string;
  boardId: string;
  names: { lists: ReadonlyMap<string, string>; labels: ReadonlyMap<string, string> };
  leftOut: WorkspaceTemplateOmission[];
}) {
  const [board] = await tx.select({ id: boards.id }).from(boards)
    .where(and(eq(boards.id, boardId), eq(boards.workspaceId, workspaceId), isNull(boards.archivedAt))).limit(1);
  if (!board) throw badRequest("board not in workspace");
  const listIds = [...names.lists.keys()];
  if (listIds.length === 0) return [];

  const onBoard = and(eq(cards.boardId, boardId), inArray(cards.listId, listIds), isNull(cards.archivedAt));
  const [open] = await tx.select({ count: count() }).from(cards).where(and(onBoard, isNull(cards.completedAt)));
  const [completed] = await tx.select({ count: count() }).from(cards).where(and(onBoard, isNotNull(cards.completedAt)));
  const limit = WORKSPACE_SEED_LIMITS.cards;
  if (open!.count > limit) leftOut.push({ kind: "over_limit", section: "cards", count: open!.count - limit, limit });
  if (completed!.count > 0) leftOut.push({ kind: "completed_cards", count: completed!.count });

  const cardRows = await tx.select({ id: cards.id, title: cards.title, description: cards.description, listId: cards.listId })
    .from(cards)
    .innerJoin(lists, eq(lists.id, cards.listId))
    .where(and(onBoard, isNull(cards.completedAt)))
    .orderBy(asc(lists.position), asc(cards.position), asc(cards.id))
    .limit(limit);
  if (cardRows.length === 0) return [];
  const cardIds = cardRows.map((card) => card.id);

  const labelRows = await tx.select({ cardId: cardLabelAssignments.cardId, labelId: cardLabelAssignments.labelId })
    .from(cardLabelAssignments)
    .innerJoin(cardLabels, eq(cardLabels.id, cardLabelAssignments.labelId))
    .where(inArray(cardLabelAssignments.cardId, cardIds))
    .orderBy(asc(cardLabels.position));
  const checklistRows = await tx.select().from(cardChecklists)
    .where(inArray(cardChecklists.cardId, cardIds)).orderBy(asc(cardChecklists.position));
  const itemRows = checklistRows.length === 0 ? [] : await tx
    .select({ id: cardChecklistItems.id, checklistId: cardChecklistItems.checklistId, text: cardChecklistItems.text, description: cardChecklistItems.description })
    .from(cardChecklistItems)
    .where(inArray(cardChecklistItems.checklistId, checklistRows.map((checklist) => checklist.id)))
    .orderBy(asc(cardChecklistItems.position));

  const itemsByChecklist = groupBy(itemRows, (item) => item.checklistId);
  const subChecklistsByItem = groupBy(checklistRows.filter((checklist) => checklist.parentItemId), (checklist) => checklist.parentItemId);
  const checklistsByCard = groupBy(checklistRows.filter((checklist) => !checklist.parentItemId), (checklist) => checklist.cardId);
  const labelsByCard = groupBy(labelRows, (row) => row.cardId);

  return cardRows.map((card) => ({
    title: card.title,
    ...(card.description && { description: detachMarkdown(card.description) }),
    listName: names.lists.get(card.listId),
    labelNames: (labelsByCard.get(card.id) ?? []).flatMap((row) => names.labels.get(row.labelId) ?? []),
    // Checklists start unticked, and without the assignees and due dates of the original work.
    checklists: (checklistsByCard.get(card.id) ?? []).map((checklist) => ({
      title: checklist.title,
      items: (itemsByChecklist.get(checklist.id) ?? []).map((item) => ({
        text: item.text,
        ...(item.description && { description: detachMarkdown(item.description) }),
        subChecklists: (subChecklistsByItem.get(item.id) ?? []).map((sub) => ({
          title: sub.title,
          items: (itemsByChecklist.get(sub.id) ?? []).map((subItem) => ({ text: subItem.text })),
        })),
      })),
    })),
  }));
}
