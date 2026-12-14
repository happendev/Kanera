import { CARD_DUE_DATE_SLOTS } from "@kanera/shared/due-date-slots";
import type { AutomationActionBody, DueDateSlot } from "@kanera/shared/dto";
import type { WireAutomation, WireAutomationAction, WireChecklistTemplate, WireCustomField } from "@kanera/shared/events";
import { byPosition } from "../../../shared/position-sort";
import { isRecord } from "../workspace-settings.types";
import type { PopulateTextDateFormat } from "./automation-presentation.util";

export type PopulateCustomFieldAction = Extract<AutomationActionBody, { type: "populate_custom_field" }>;
export type PopulateCustomFieldValue = PopulateCustomFieldAction["config"]["value"];
export type PopulateTextSource = "text" | "current_date";
export type PopulateDateSource = "fixed" | "current";
export type AutomationDueDatePreset = "0" | "1" | "2" | "7" | "custom";

export const automationTextDateFormats = [
  "date",
  "month",
  "month_long_short_year",
  "month_long_year",
  "datetime",
] as const satisfies readonly PopulateTextDateFormat[];

export const automationDueDatePresets = [
  { value: "0", label: $localize`:Automation due date option:Today` },
  { value: "1", label: $localize`:Automation due date option:Tomorrow` },
  { value: "2", label: $localize`:Automation due date option:In 2 days` },
  { value: "7", label: $localize`:Automation due date option:In 1 week` },
  { value: "custom", label: $localize`:Automation due date option — enter a number of days:Custom...` },
] as const satisfies readonly { value: AutomationDueDatePreset; label: string }[];

export const automationDueDatePresetOffsets = new Set<number>(
  automationDueDatePresets.filter((option) => option.value !== "custom").map((option) => Number(option.value)),
);

const DUE_DATE_SLOTS: readonly DueDateSlot[] = CARD_DUE_DATE_SLOTS;

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return typeof value === "string" && value.length > 0 ? [value] : [];
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function numberValue(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function defaultPopulateValueForField(
  field: WireCustomField | null,
  defaultUserId?: string,
): PopulateCustomFieldValue {
  if (!field || field.type === "text") return { kind: "text", text: "" };
  if (field.type === "number") return { kind: "number", number: 0 };
  if (field.type === "date") return { kind: "date", source: "current" };
  if (field.type === "checkbox") return { kind: "checkbox", checked: true };
  if (field.type === "select") return { kind: "select", optionIds: field.options[0]?.id ? [field.options[0].id] : [] };
  if (field.type === "user") return { kind: "user", userIds: defaultUserId ? [defaultUserId] : [] };
  return { kind: "text", text: "" };
}

function populateValueFromUnknown(
  value: unknown,
  field: WireCustomField | null,
  defaultUserId?: string,
): PopulateCustomFieldValue {
  if (!isRecord(value)) return defaultPopulateValueForField(field, defaultUserId);
  const kind = value["kind"];
  if (kind === "text") return { kind, text: stringValue(value["text"], "") };
  if (kind === "number") return { kind, number: typeof value["number"] === "number" && Number.isFinite(value["number"]) ? value["number"] : 0 };
  if (kind === "text_current_date") {
    const format = automationTextDateFormats.includes(value["format"] as PopulateTextDateFormat)
      ? (value["format"] as PopulateTextDateFormat)
      : "date";
    return { kind, format };
  }
  if (kind === "date") {
    return value["source"] === "fixed"
      ? { kind, source: "fixed", date: stringValue(value["date"], "") }
      : { kind, source: "current" };
  }
  if (kind === "checkbox") return { kind, checked: booleanValue(value["checked"], true) };
  if (kind === "select") return { kind, optionIds: stringList(value["optionIds"]) };
  if (kind === "user") return { kind, userIds: stringList(value["userIds"]) };
  if (kind === "field") return { kind, sourceFieldId: stringValue(value["sourceFieldId"], "") };
  return defaultPopulateValueForField(field, defaultUserId);
}

export function automationActionBody(
  action: WireAutomationAction,
  fields: readonly WireCustomField[],
  defaultUserId?: string,
): AutomationActionBody {
  const actionWithUnknowns = action as WireAutomationAction & Record<string, unknown>;
  const config: Record<string, unknown> = isRecord(action.config) ? action.config : actionWithUnknowns;
  if (action.type === "add_labels" || action.type === "remove_labels") {
    return { type: action.type, config: { labelIds: stringList(config["labelIds"] ?? config["labelId"]) } };
  }
  if (action.type === "add_assignees" || action.type === "remove_assignees") {
    return { type: action.type, config: { userIds: stringList(config["userIds"] ?? config["userId"]) } };
  }
  if (action.type === "apply_checklists") {
    return { type: "apply_checklists", config: { templateIds: stringList(config["templateIds"] ?? config["templateId"]) } };
  }
  if (action.type === "set_due_date") {
    const slotValue = config["slot"];
    const offsetDays = numberValue(config["offsetDays"], 0);
    const slot = DUE_DATE_SLOTS.includes(slotValue as DueDateSlot) ? (slotValue as DueDateSlot) : "anyTime";
    return { type: "set_due_date", config: { offsetDays, slot } };
  }
  if (action.type === "set_completion") {
    const completedValue = config["completed"];
    const completed = typeof completedValue === "boolean" ? completedValue : completedValue === "false" ? false : true;
    return { type: "set_completion", config: { completed } };
  }
  if (action.type === "move_to_list") {
    const listId = stringValue(config["listId"], "");
    const placement = config["placement"] === "top" ? "top" : "bottom";
    return { type: "move_to_list", config: { listId, placement } };
  }
  if (action.type === "populate_custom_field") {
    const fieldId = stringValue(config["fieldId"], "");
    const value = populateValueFromUnknown(config["value"], fields.find((field) => field.id === fieldId) ?? null, defaultUserId);
    return {
      type: "populate_custom_field",
      config: {
        fieldId,
        onlyIfEmpty: config["onlyIfEmpty"] !== false,
        value,
      },
    };
  }
  if (action.type === "move_to_top") return { type: "move_to_top", config: {} };
  if (action.type === "move_to_bottom") return { type: "move_to_bottom", config: {} };
  if (action.type === "post_comment") return { type: "post_comment", config: { template: stringValue(config["template"], "") } };
  if (action.type === "call_webhook") return { type: "call_webhook", config: { endpointId: stringValue(config["endpointId"], "") } };
  const emptyConfig: Record<string, never> = {};
  return { type: "clear_due_date", config: emptyConfig };
}

export function normalizeAutomation(
  automation: WireAutomation,
  fields: readonly WireCustomField[],
  defaultUserId?: string,
): WireAutomation {
  return {
    ...automation,
    triggerType:
      automation.triggerType === "card_leaves_list"
      || automation.triggerType === "due_date_arrives"
      || automation.triggerType === "due_date_approaching"
      || automation.triggerType === "start_date_arrives"
      || automation.triggerType === "card_becomes_inactive"
      || automation.triggerType === "card_in_progress_too_long"
      || automation.triggerType === "all_checklist_items_complete"
      || automation.triggerType === "card_assigned_to_user"
      || automation.triggerType === "card_marked_complete"
      || automation.triggerType === "card_unblocked"
      || automation.triggerType === "card_blocked"
      || automation.triggerType === "scheduling_conflict_appears"
      || automation.triggerType === "critical_path_slips"
      || automation.triggerType === "card_label_set"
      || automation.triggerType === "custom_field_value_changed"
        ? automation.triggerType
        : "card_enters_list",
    triggerListId: automation.triggerType === "card_enters_list" || automation.triggerType === "card_leaves_list" ? automation.triggerListId : null,
    triggerUserIds: automation.triggerType === "card_assigned_to_user" ? stringList(automation.triggerUserIds) : null,
    triggerLabelId: automation.triggerType === "card_label_set" ? automation.triggerLabelId : null,
    triggerCustomFieldId:
      automation.triggerType === "custom_field_value_changed"
      || (automation.triggerType === "card_in_progress_too_long" && automation.triggerThresholdSource === "custom_field")
        ? automation.triggerCustomFieldId
        : null,
    triggerCustomFieldValue: automation.triggerType === "custom_field_value_changed" ? automation.triggerCustomFieldValue : null,
    triggerDaysBefore: automation.triggerType === "due_date_approaching" ? automation.triggerDaysBefore : null,
    triggerThresholdSource: automation.triggerType === "card_in_progress_too_long" ? automation.triggerThresholdSource ?? null : null,
    triggerThresholdAmount: automation.triggerType === "card_in_progress_too_long" ? automation.triggerThresholdAmount ?? null : null,
    triggerThresholdUnit: automation.triggerType === "card_in_progress_too_long" ? automation.triggerThresholdUnit ?? null : null,
    triggerIncludeExisting: automation.triggerType === "card_in_progress_too_long" && automation.triggerIncludeExisting === true,
    actions: automation.actions.map((action) => {
      const body = automationActionBody(action, fields, defaultUserId);
      return { ...action, ...body };
    }),
  };
}

export function sortAutomations(items: WireAutomation[]): WireAutomation[] {
  return [...items].sort((a, b) => byPosition(a, b) || a.id.localeCompare(b.id));
}

export function sortTemplates(items: WireChecklistTemplate[]): WireChecklistTemplate[] {
  return [...items]
    .sort(byPosition)
    .map((template) => ({
      ...template,
      items: [...template.items].sort(byPosition),
    }));
}
