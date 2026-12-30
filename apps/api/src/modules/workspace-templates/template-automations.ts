import type { AutomationActionBody, WorkspaceTemplateContent, WorkspaceTemplateOmission } from "@kanera/shared/dto";
import type { Automation, AutomationAction } from "@kanera/shared/schema";
import { mentionsAsText } from "./template-markdown.js";

type TemplateAutomation = WorkspaceTemplateContent["automations"][number];
type TemplateTrigger = TemplateAutomation["trigger"];
type TemplateAction = TemplateAutomation["actions"][number];
type OmittedAutomation = Extract<WorkspaceTemplateOmission, { kind: "automation" }>["automation"];

/** Template names by source id. An id that is missing was deleted, or did not fit in the template. */
export interface TemplateNames {
  lists: ReadonlyMap<string, string>;
  labels: ReadonlyMap<string, string>;
  fields: ReadonlyMap<string, string>;
  options: ReadonlyMap<string, string>;
  checklistTemplates: ReadonlyMap<string, string>;
}

const namesOf = (ids: readonly string[] | undefined, names: ReadonlyMap<string, string>): string[] =>
  [...new Set(ids ?? [])].flatMap((id) => names.get(id) ?? []);

function templateTrigger(rule: Automation, names: TemplateNames): TemplateTrigger | "people" | "missing_item" {
  const listName = names.lists.get(rule.triggerListId ?? "");
  const fieldName = names.fields.get(rule.triggerCustomFieldId ?? "");
  switch (rule.triggerType) {
    // Always names the people it watches for, so there is nothing left of it without them.
    case "card_assigned_to_user":
      return "people";
    case "card_enters_list":
      return listName ? { type: rule.triggerType, listName, applyOnCreate: rule.applyOnCreate, applyOnMove: rule.applyOnMove } : "missing_item";
    case "card_leaves_list":
      return listName ? { type: rule.triggerType, listName } : "missing_item";
    case "card_label_set": {
      const labelName = names.labels.get(rule.triggerLabelId ?? "");
      return labelName ? { type: rule.triggerType, labelName } : "missing_item";
    }
    case "due_date_approaching":
      return { type: rule.triggerType, daysBefore: rule.triggerDaysBefore ?? 1 };
    case "card_in_progress_too_long": {
      const base = { type: rule.triggerType, includeExisting: rule.triggerIncludeExisting };
      const unit = rule.triggerThresholdUnit ?? "days";
      if (rule.triggerThresholdSource === "fixed" && rule.triggerThresholdAmount) {
        return { ...base, threshold: { source: "fixed", amount: rule.triggerThresholdAmount, unit } };
      }
      if (rule.triggerThresholdSource === "custom_field") {
        return fieldName ? { ...base, threshold: { source: "custom_field", fieldName, unit } } : "missing_item";
      }
      return { ...base, threshold: { source: "workspace" } };
    }
    case "custom_field_value_changed": {
      const value = rule.triggerCustomFieldValue;
      if (value?.kind === "user") return "people";
      if (!fieldName || !value) return "missing_item";
      if (value.kind !== "select") return { type: rule.triggerType, fieldName, value };
      const optionLabel = names.options.get(value.optionId);
      return optionLabel ? { type: rule.triggerType, fieldName, value: { kind: "select", optionLabel } } : "missing_item";
    }
    default:
      return { type: rule.triggerType };
  }
}

function templateAction(action: AutomationActionBody, names: TemplateNames): TemplateAction | "people" | "webhook" | "missing_item" {
  switch (action.type) {
    case "add_assignees":
    case "remove_assignees":
      return "people";
    case "call_webhook":
      return "webhook";
    case "add_labels":
    case "remove_labels": {
      const labelNames = namesOf(action.config.labelIds, names.labels);
      return labelNames.length > 0 ? { type: action.type, labelNames } : "missing_item";
    }
    case "apply_checklists": {
      const checklistTemplateTitles = namesOf(action.config.templateIds, names.checklistTemplates);
      return checklistTemplateTitles.length > 0 ? { type: action.type, checklistTemplateTitles } : "missing_item";
    }
    case "set_due_date":
      return { type: action.type, offsetDays: action.config.offsetDays, slot: action.config.slot ?? "anyTime" };
    case "set_completion":
      return { type: action.type, completed: action.config.completed };
    case "move_to_list": {
      const listName = names.lists.get(action.config.listId);
      return listName ? { type: action.type, listName, placement: action.config.placement ?? "bottom" } : "missing_item";
    }
    case "post_comment":
      return { type: action.type, template: mentionsAsText(action.config.template) };
    case "populate_custom_field": {
      const { value } = action.config;
      if (value.kind === "user") return "people";
      const fieldName = names.fields.get(action.config.fieldId);
      if (!fieldName) return "missing_item";
      const base = { type: action.type, fieldName, onlyIfEmpty: action.config.onlyIfEmpty ?? true };
      if (value.kind === "select") {
        const optionLabels = namesOf(value.optionIds, names.options);
        return optionLabels.length > 0 ? { ...base, value: { kind: "select", optionLabels } } : "missing_item";
      }
      if (value.kind === "field") {
        const sourceFieldName = names.fields.get(value.sourceFieldId);
        return sourceFieldName ? { ...base, value: { kind: "field", sourceFieldName } } : "missing_item";
      }
      return { ...base, value };
    }
    default:
      return { type: action.type };
  }
}

function triggerTarget(rule: Automation, names: TemplateNames): string | null {
  return names.lists.get(rule.triggerListId ?? "")
    ?? names.labels.get(rule.triggerLabelId ?? "")
    ?? names.fields.get(rule.triggerCustomFieldId ?? "")
    ?? null;
}

/**
 * Rewrites a workspace's rules by name. Anything that only makes sense where it came from (specific
 * people, webhooks, deleted items) is dropped and reported rather than saved half-working, and a
 * rule left with no steps goes entirely.
 */
export function templateAutomations(
  rules: readonly (Automation & { actions: readonly AutomationAction[] })[],
  names: TemplateNames,
  leftOut: WorkspaceTemplateOmission[],
): TemplateAutomation[] {
  return rules.flatMap((rule, index) => {
    const automation: OmittedAutomation = { number: index + 1, triggerType: rule.triggerType, target: triggerTarget(rule, names) };
    const trigger = templateTrigger(rule, names);
    if (typeof trigger === "string") {
      leftOut.push({ kind: "automation", automation, reason: trigger });
      return [];
    }
    const actions = rule.actions.flatMap((row) => {
      // Stored rows are validated on write; the few older shapes without defaults are handled above.
      const source = { type: row.type, config: row.config } as AutomationActionBody;
      const action = templateAction(source, names);
      if (typeof action === "string") {
        leftOut.push({ kind: "automation_step", automation, actionType: row.type, reason: action });
        return [];
      }
      if (source.type === "post_comment" && mentionsAsText(source.config.template) !== source.config.template) {
        leftOut.push({ kind: "mentions", automation });
      }
      return [action];
    });
    if (actions.length === 0) {
      leftOut.push({ kind: "automation", automation, reason: "no_steps" });
      return [];
    }
    return [{ enabled: rule.enabled, trigger, actions }];
  });
}
