import type { CreateWorkspaceBody } from "@kanera/shared/dto";
import { cardChecklistItems, cardChecklists, type automations } from "@kanera/shared/schema";
import type { Tx } from "../../db.js";
import { badRequest } from "../../lib/errors.js";
import { positionAtIndex } from "../../lib/position.js";

type SeedAutomationTrigger = NonNullable<CreateWorkspaceBody["automations"]>[number]["trigger"];
type SeedCardChecklist = NonNullable<NonNullable<CreateWorkspaceBody["cards"]>[number]["checklists"]>[number];
type AutomationTriggerColumns = Omit<typeof automations.$inferInsert, "id" | "workspaceId" | "enabled" | "position">;

/** Looks up the rows just created for a seed name. */
interface SeedLookups {
  list: (name: string) => string | undefined;
  label: (name: string) => string | undefined;
  field: (name: string) => string | undefined;
  option: (fieldId: string, label: string) => string | undefined;
}

function resolved(id: string | undefined, what: string, name: string): string {
  if (!id) throw badRequest(`automation trigger ${what} not found: ${name}`);
  return id;
}

/** Turns a name-referenced seed trigger into the automation row's trigger columns. */
export function resolveSeedAutomationTrigger(trigger: SeedAutomationTrigger, lookups: SeedLookups): AutomationTriggerColumns {
  const triggerType = trigger.type;
  switch (trigger.type) {
    case "card_enters_list":
      return {
        triggerType,
        triggerListId: resolved(lookups.list(trigger.listName), "list", trigger.listName),
        applyOnCreate: trigger.applyOnCreate,
        applyOnMove: trigger.applyOnMove,
      };
    case "card_leaves_list":
      return { triggerType, triggerListId: resolved(lookups.list(trigger.listName), "list", trigger.listName) };
    case "card_label_set":
      return { triggerType, triggerLabelId: resolved(lookups.label(trigger.labelName), "label", trigger.labelName) };
    case "due_date_approaching":
      return { triggerType, triggerDaysBefore: trigger.daysBefore };
    case "card_in_progress_too_long": {
      const threshold = trigger.threshold;
      return {
        triggerType,
        triggerIncludeExisting: trigger.includeExisting ?? false,
        ...(threshold && { triggerThresholdSource: threshold.source }),
        ...(threshold?.source === "fixed" && { triggerThresholdAmount: threshold.amount, triggerThresholdUnit: threshold.unit }),
        ...(threshold?.source === "custom_field" && {
          triggerCustomFieldId: resolved(lookups.field(threshold.fieldName), "custom field", threshold.fieldName),
          triggerThresholdUnit: threshold.unit,
        }),
      };
    }
    case "custom_field_value_changed": {
      const triggerCustomFieldId = resolved(lookups.field(trigger.fieldName), "custom field", trigger.fieldName);
      const { value } = trigger;
      return {
        triggerType,
        triggerCustomFieldId,
        triggerCustomFieldValue: value.kind === "select"
          ? { kind: "select", optionId: resolved(lookups.option(triggerCustomFieldId, value.optionLabel), "custom field option", value.optionLabel) }
          : value,
      };
    }
    default:
      return { triggerType };
  }
}

/**
 * Writes a starter card's own checklists, one insert per level. Like the rest of the seed content
 * they are committed before the board is announced, so they emit no realtime events of their own.
 */
export async function insertSeedCardChecklists(
  tx: Tx,
  { cardId, checklists, startIndex }: { cardId: string; checklists: SeedCardChecklist[]; startIndex: number },
): Promise<void> {
  const checklistRows = await tx.insert(cardChecklists)
    .values(checklists.map((checklist, index) => ({ cardId, title: checklist.title, position: positionAtIndex(startIndex + index) })))
    .returning({ id: cardChecklists.id });
  const items = checklists.flatMap((checklist, index) =>
    checklist.items.map((item, itemIndex) => ({ item, checklistId: checklistRows[index]!.id, position: positionAtIndex(itemIndex) })));
  if (items.length === 0) return;
  const itemRows = await tx.insert(cardChecklistItems)
    .values(items.map(({ item, checklistId, position }) => ({ checklistId, text: item.text, description: item.description ?? null, position })))
    .returning({ id: cardChecklistItems.id });

  const subChecklists = items.flatMap(({ item }, index) =>
    (item.subChecklists ?? []).map((sub, subIndex) => ({ sub, parentItemId: itemRows[index]!.id, position: positionAtIndex(subIndex) })));
  if (subChecklists.length === 0) return;
  const subRows = await tx.insert(cardChecklists)
    .values(subChecklists.map(({ sub, parentItemId, position }) => ({ cardId, parentItemId, title: sub.title, position })))
    .returning({ id: cardChecklists.id });
  const subItems = subChecklists.flatMap(({ sub }, index) =>
    sub.items.map((item, itemIndex) => ({ checklistId: subRows[index]!.id, text: item.text, position: positionAtIndex(itemIndex) })));
  if (subItems.length > 0) await tx.insert(cardChecklistItems).values(subItems);
}
