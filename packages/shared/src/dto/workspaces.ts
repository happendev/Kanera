import { calendarDate } from "./_dates.js";
import { z } from "zod";
import { WORKSPACE_ROLES } from "../schema/member-roles.js";
import { WORKSPACE_KINDS } from "../schema/workspace.js";
import { isKnownTimeZone } from "../lib/time-in-progress.js";
import {
  createIconSchema,
  DEFAULT_BOARD_ICON,
  DEFAULT_CUSTOM_FIELD_ICON,
  DEFAULT_LIST_ICON,
  DEFAULT_WORKSPACE_ICON,
  updateIconSchema,
} from "./_icons.js";
import { AUTOMATION_ACTION_LIMIT, AUTOMATION_LIMIT } from "../automation-limits.js";
import { automationInProgressThresholdUnit, automationTriggerFieldValueLiterals, automationMovePlacement, currentDateTextFormat, inProgressThresholdAmount } from "./automations.js";
import { colorTokenSchema } from "./_colors.js";
import { CHECKLIST_ITEM_TEXT_MAX_LENGTH, dueDateSlot } from "./cards.js";
import { customFieldTypeSchema } from "./custom-fields.js";
import { CARD_LABEL_NAME_MAX_LENGTH, COMMENT_BODY_MAX_LENGTH, CUSTOM_FIELD_OPTION_LABEL_MAX_LENGTH, GENERAL_NAME_MAX_LENGTH, WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "./name-limits.js";

const normalizeWorkspaceCustomFieldName = (name: string) => name.trim().toLocaleLowerCase();
const normalizeWorkspaceSeedName = (name: string) => name.trim().toLocaleLowerCase();

/** How much one creation request, and so one saved template, can seed. */
export const WORKSPACE_SEED_LIMITS = {
  lists: 32,
  customFields: 32,
  labels: 64,
  checklistTemplates: 32,
  cards: 64,
  automations: AUTOMATION_LIMIT,
} as const;

const initialChecklistTemplate = z.object({
  title: z.string().trim().min(1).max(500),
  items: z.array(z.string().trim().min(1).max(2000)).max(200),
});

// Checklists written straight onto a starter card. Unlike `checklistTemplateTitles` they need no
// reusable checklist template, may hold item descriptions, and nest one level like the product does.
const initialChecklistItemText = z.string().trim().min(1).max(CHECKLIST_ITEM_TEXT_MAX_LENGTH);
const initialCardChecklist = z.object({
  title: z.string().trim().min(1).max(500),
  items: z.array(z.object({
    text: initialChecklistItemText,
    description: z.string().max(50000).optional(),
    subChecklists: z.array(z.object({
      title: z.string().trim().min(1).max(500),
      items: z.array(z.object({ text: initialChecklistItemText })).max(500),
    })).max(50).optional(),
  })).max(500),
});

const initialCard = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(50000).optional(),
  listName: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
  labelNames: z.array(z.string().trim().min(1).max(CARD_LABEL_NAME_MAX_LENGTH)).max(WORKSPACE_SEED_LIMITS.labels).optional(),
  checklistTemplateTitles: z.array(z.string().trim().min(1).max(500)).max(16).optional(),
  checklists: z.array(initialCardChecklist).max(50).optional(),
});

const initialFieldName = z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH);

// People are never seedable: a user id only means something in the workspace it came from.
const initialAutomationTriggerFieldValue = z.discriminatedUnion("kind", [
  ...automationTriggerFieldValueLiterals,
  z.object({ kind: z.literal("select"), optionLabel: z.string().trim().min(1).max(CUSTOM_FIELD_OPTION_LABEL_MAX_LENGTH) }),
]);

const initialAutomationTrigger = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("card_enters_list"),
    listName: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
    applyOnCreate: z.boolean().default(true),
    applyOnMove: z.boolean().default(true),
  }),
  z.object({ type: z.literal("card_leaves_list"), listName: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH) }),
  z.object({ type: z.literal("due_date_arrives") }),
  z.object({ type: z.literal("due_date_approaching"), daysBefore: z.number().int().min(1).max(3650) }),
  z.object({ type: z.literal("start_date_arrives") }),
  z.object({ type: z.literal("card_becomes_inactive") }),
  z.object({
    type: z.literal("card_in_progress_too_long"),
    // Omitted follows the workspace's own alert setting.
    threshold: z.discriminatedUnion("source", [
      z.object({ source: z.literal("workspace") }),
      z.object({ source: z.literal("fixed"), amount: inProgressThresholdAmount, unit: automationInProgressThresholdUnit }),
      z.object({ source: z.literal("custom_field"), fieldName: initialFieldName, unit: automationInProgressThresholdUnit }),
    ]).optional(),
    includeExisting: z.boolean().optional(),
  }),
  z.object({ type: z.literal("custom_field_value_changed"), fieldName: initialFieldName, value: initialAutomationTriggerFieldValue }),
  z.object({ type: z.literal("all_checklist_items_complete") }),
  z.object({ type: z.literal("card_marked_complete") }),
  z.object({ type: z.literal("card_unblocked") }),
  z.object({ type: z.literal("card_blocked") }),
  z.object({ type: z.literal("scheduling_conflict_appears") }),
  z.object({ type: z.literal("critical_path_slips") }),
  z.object({
    type: z.literal("card_label_set"),
    labelName: z.string().trim().min(1).max(CARD_LABEL_NAME_MAX_LENGTH),
  }),
]);

const initialPopulateCustomFieldValue = z.union([
  z.object({ kind: z.literal("text"), text: z.string().trim().min(1).max(20000) }),
  z.object({
    kind: z.literal("text_current_date"),
    format: currentDateTextFormat,
  }),
  z.object({ kind: z.literal("number"), number: z.number() }),
  z.object({
    kind: z.literal("date"),
    source: z.literal("fixed"),
    date: calendarDate,
  }),
  z.object({ kind: z.literal("date"), source: z.literal("current") }),
  z.object({ kind: z.literal("checkbox"), checked: z.boolean() }),
  z.object({
    kind: z.literal("select"),
    optionLabels: z.array(z.string().trim().min(1).max(CUSTOM_FIELD_OPTION_LABEL_MAX_LENGTH)).min(1).max(100),
  }),
  // Copies another field of the same type, resolved per card when the rule runs.
  z.object({ kind: z.literal("field"), sourceFieldName: initialFieldName }),
]);

const initialAutomationAction = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("add_labels"),
    labelNames: z.array(z.string().trim().min(1).max(CARD_LABEL_NAME_MAX_LENGTH)).min(1).max(100),
  }),
  z.object({
    type: z.literal("remove_labels"),
    labelNames: z.array(z.string().trim().min(1).max(CARD_LABEL_NAME_MAX_LENGTH)).min(1).max(100),
  }),
  z.object({
    type: z.literal("apply_checklists"),
    checklistTemplateTitles: z.array(z.string().trim().min(1).max(500)).min(1).max(100),
  }),
  z.object({
    type: z.literal("set_due_date"),
    offsetDays: z.number().int().min(-3650).max(3650),
    slot: dueDateSlot.default("anyTime"),
  }),
  z.object({ type: z.literal("clear_due_date") }),
  z.object({ type: z.literal("set_completion"), completed: z.boolean() }),
  z.object({
    type: z.literal("move_to_list"),
    listName: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
    placement: automationMovePlacement,
  }),
  z.object({ type: z.literal("move_to_top") }),
  z.object({ type: z.literal("move_to_bottom") }),
  z.object({
    type: z.literal("populate_custom_field"),
    fieldName: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
    onlyIfEmpty: z.boolean().default(true),
    value: initialPopulateCustomFieldValue,
  }),
  z.object({ type: z.literal("post_comment"), template: z.string().trim().min(1).max(COMMENT_BODY_MAX_LENGTH) }),
]);

const initialAutomation = z.object({
  /** Rules saved while switched off stay off; hosted Free seeds every rule off regardless. */
  enabled: z.boolean().optional(),
  trigger: initialAutomationTrigger,
  actions: z.array(initialAutomationAction).min(1).max(AUTOMATION_ACTION_LIMIT),
});

/** The IANA zone whose working hours time in progress counts (see `@kanera/shared/time-in-progress`). */
export const workspaceTimeZoneSchema = z.string().trim().min(1).max(64).refine(isKnownTimeZone, "Unknown time zone");

const workspaceSeedFields = {
  lists: z.array(z.object({
    name: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
    icon: createIconSchema(DEFAULT_LIST_ICON),
    color: colorTokenSchema.nullable().optional(),
    inProgress: z.boolean().optional(),
  }))
    .max(WORKSPACE_SEED_LIMITS.lists)
    .optional(),
  customFields: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
        icon: createIconSchema(DEFAULT_CUSTOM_FIELD_ICON),
        type: customFieldTypeSchema,
        allowMultiple: z.boolean().default(false),
        showOnCard: z.boolean().optional(),
        options: z.array(z.object({
          label: z.string().min(1).max(CUSTOM_FIELD_OPTION_LABEL_MAX_LENGTH),
          color: colorTokenSchema.nullable().optional(),
        })).max(500).optional(),
      }),
    )
    .max(WORKSPACE_SEED_LIMITS.customFields)
    .optional(),
  labels: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(CARD_LABEL_NAME_MAX_LENGTH),
        color: colorTokenSchema.nullable().optional(),
      }),
    )
    .max(WORKSPACE_SEED_LIMITS.labels)
    .optional(),
  checklistTemplates: z.array(initialChecklistTemplate).max(WORKSPACE_SEED_LIMITS.checklistTemplates).optional(),
  cards: z.array(initialCard).max(WORKSPACE_SEED_LIMITS.cards).optional(),
  automations: z.array(initialAutomation).max(WORKSPACE_SEED_LIMITS.automations).optional(),
};

type WorkspaceSeed = z.infer<z.ZodObject<typeof workspaceSeedFields>> & { listNames?: string[] };

type SeedField = NonNullable<WorkspaceSeed["customFields"]>[number];

const findSeedField = (fields: SeedField[], name: string): SeedField | undefined =>
  fields.find((field) => normalizeWorkspaceCustomFieldName(field.name) === normalizeWorkspaceCustomFieldName(name));

const hasSeedOption = (field: SeedField | undefined, label: string): boolean =>
  (field?.options ?? []).some((option) => normalizeWorkspaceSeedName(option.label) === normalizeWorkspaceSeedName(label));

/**
 * Seed content refers to lists, labels, fields and checklists by name, so names must be unique and
 * every reference must resolve. Shared by the creation request and saved template content, so a
 * template that saves is one that can be created from.
 */
function refineWorkspaceSeed(value: WorkspaceSeed, ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  for (const [index, field] of (value.customFields ?? []).entries()) {
    const normalizedName = normalizeWorkspaceCustomFieldName(field.name);
    if (seen.has(normalizedName)) {
      ctx.addIssue({
        code: "custom",
        message: "custom field names must be unique within a workspace",
        path: ["customFields", index, "name"],
        input: field.name,
      });
    }
    seen.add(normalizedName);
  }

  const checklistTitles = new Set<string>();
  for (const [index, template] of (value.checklistTemplates ?? []).entries()) {
    const normalizedTitle = normalizeWorkspaceSeedName(template.title);
    if (checklistTitles.has(normalizedTitle)) {
      ctx.addIssue({
        code: "custom",
        message: "checklist template titles must be unique within the seed content",
        path: ["checklistTemplates", index, "title"],
        input: template.title,
      });
    }
    checklistTitles.add(normalizedTitle);
  }

  const explicitListNames = value.lists?.map((list) => list.name) ?? value.listNames;
  const availableLists = explicitListNames
    ? new Set(explicitListNames.map(normalizeWorkspaceSeedName))
    : null;
  const availableLabels = value.labels
    ? new Set(value.labels.map((label) => normalizeWorkspaceSeedName(label.name)))
    : null;
  const hasNamedSeedReferences = (value.cards?.length ?? 0) > 0 || (value.automations?.length ?? 0) > 0;
  if (hasNamedSeedReferences && explicitListNames && availableLists!.size !== explicitListNames.length) {
    ctx.addIssue({
      code: "custom",
      message: "seeded list names must be unique when seed content references them",
      path: [value.lists ? "lists" : "listNames"],
      input: explicitListNames,
    });
  }
  if (hasNamedSeedReferences && value.labels && availableLabels!.size !== value.labels.length) {
    ctx.addIssue({
      code: "custom",
      message: "seeded label names must be unique when seed content references them",
      path: ["labels"],
      input: value.labels,
    });
  }
  for (const [cardIndex, card] of (value.cards ?? []).entries()) {
    if (availableLists && !availableLists.has(normalizeWorkspaceSeedName(card.listName))) {
      ctx.addIssue({
        code: "custom",
        message: "starter card listName must reference a seeded list",
        path: ["cards", cardIndex, "listName"],
        input: card.listName,
      });
    }
    for (const [labelIndex, labelName] of (card.labelNames ?? []).entries()) {
      if (availableLabels && !availableLabels.has(normalizeWorkspaceSeedName(labelName))) {
        ctx.addIssue({
          code: "custom",
          message: "starter card labelNames must reference seeded labels",
          path: ["cards", cardIndex, "labelNames", labelIndex],
          input: labelName,
        });
      }
    }
    const cardLabelNames = (card.labelNames ?? []).map(normalizeWorkspaceSeedName);
    if (new Set(cardLabelNames).size !== cardLabelNames.length) {
      ctx.addIssue({
        code: "custom",
        message: "starter card labelNames must not contain duplicates",
        path: ["cards", cardIndex, "labelNames"],
        input: card.labelNames,
      });
    }
    for (const [templateIndex, title] of (card.checklistTemplateTitles ?? []).entries()) {
      if (!checklistTitles.has(normalizeWorkspaceSeedName(title))) {
        ctx.addIssue({
          code: "custom",
          message: "starter card checklistTemplateTitles must reference a seeded checklist template",
          path: ["cards", cardIndex, "checklistTemplateTitles", templateIndex],
          input: title,
        });
      }
    }
  }

  for (const [automationIndex, automation] of (value.automations ?? []).entries()) {
    const { trigger } = automation;
    if ((trigger.type === "card_enters_list" || trigger.type === "card_leaves_list") && availableLists && !availableLists.has(normalizeWorkspaceSeedName(trigger.listName))) {
      ctx.addIssue({
        code: "custom",
        message: "automation trigger listName must reference a seeded list",
        path: ["automations", automationIndex, "trigger", "listName"],
        input: trigger.listName,
      });
    }
    if (trigger.type === "card_label_set" && availableLabels && !availableLabels.has(normalizeWorkspaceSeedName(trigger.labelName))) {
      ctx.addIssue({
        code: "custom",
        message: "automation trigger labelName must reference a seeded label",
        path: ["automations", automationIndex, "trigger", "labelName"],
        input: trigger.labelName,
      });
    }
    const triggerFieldName = trigger.type === "custom_field_value_changed" ? trigger.fieldName
      : trigger.type === "card_in_progress_too_long" && trigger.threshold?.source === "custom_field" ? trigger.threshold.fieldName
      : null;
    if (triggerFieldName !== null && value.customFields) {
      const field = findSeedField(value.customFields, triggerFieldName);
      const expectedType = trigger.type === "custom_field_value_changed" ? trigger.value.kind : "number";
      const optionMissing = trigger.type === "custom_field_value_changed" && trigger.value.kind === "select"
        && !hasSeedOption(field, trigger.value.optionLabel);
      if (!field || field.type !== expectedType || optionMissing) {
        ctx.addIssue({
          code: "custom",
          message: "automation trigger must reference a seeded custom field of the matching type, and one of its options",
          path: ["automations", automationIndex, "trigger"],
          input: trigger,
        });
      }
    }
    for (const [actionIndex, action] of automation.actions.entries()) {
      if (action.type === "move_to_list" && availableLists && !availableLists.has(normalizeWorkspaceSeedName(action.listName))) {
        ctx.addIssue({
          code: "custom",
          message: "automation action listName must reference a seeded list",
          path: ["automations", automationIndex, "actions", actionIndex, "listName"],
          input: action.listName,
        });
      }
      if (action.type === "add_labels" || action.type === "remove_labels") {
        for (const [labelIndex, labelName] of action.labelNames.entries()) {
          if (availableLabels && !availableLabels.has(normalizeWorkspaceSeedName(labelName))) {
            ctx.addIssue({
              code: "custom",
              message: "automation action labelNames must reference seeded labels",
              path: ["automations", automationIndex, "actions", actionIndex, "labelNames", labelIndex],
              input: labelName,
            });
          }
        }
      }
      if (action.type === "apply_checklists") {
        for (const [templateIndex, title] of action.checklistTemplateTitles.entries()) {
          if (!checklistTitles.has(normalizeWorkspaceSeedName(title))) {
            ctx.addIssue({
              code: "custom",
              message: "automation action checklistTemplateTitles must reference a seeded checklist template",
              path: ["automations", automationIndex, "actions", actionIndex, "checklistTemplateTitles", templateIndex],
              input: title,
            });
          }
        }
      }
      if (action.type === "populate_custom_field" && value.customFields) {
        const field = findSeedField(value.customFields, action.fieldName);
        if (!field) {
          ctx.addIssue({
            code: "custom",
            message: "automation action fieldName must reference a seeded custom field",
            path: ["automations", automationIndex, "actions", actionIndex, "fieldName"],
            input: action.fieldName,
          });
          continue;
        }
        const { value: fieldValue } = action;
        const matchingType =
          ((fieldValue.kind === "text" || fieldValue.kind === "text_current_date") && field.type === "text") ||
          (fieldValue.kind === "number" && field.type === "number") ||
          (fieldValue.kind === "date" && field.type === "date") ||
          (fieldValue.kind === "checkbox" && field.type === "checkbox") ||
          (fieldValue.kind === "select" && field.type === "select") ||
          (fieldValue.kind === "field" && findSeedField(value.customFields, fieldValue.sourceFieldName)?.type === field.type);
        if (!matchingType) {
          ctx.addIssue({
            code: "custom",
            message: "automation custom field value must match the seeded field type",
            path: ["automations", automationIndex, "actions", actionIndex, "value"],
            input: fieldValue,
          });
        }
        if (fieldValue.kind === "select" && field.type === "select") {
          const optionLabels = new Set((field.options ?? []).map((option) => normalizeWorkspaceSeedName(option.label)));
          for (const [optionIndex, optionLabel] of fieldValue.optionLabels.entries()) {
            if (!optionLabels.has(normalizeWorkspaceSeedName(optionLabel))) {
              ctx.addIssue({
                code: "custom",
                message: "automation select optionLabels must reference seeded custom field options",
                path: ["automations", automationIndex, "actions", actionIndex, "value", "optionLabels", optionIndex],
                input: optionLabel,
              });
            }
          }
          if (!field.allowMultiple && fieldValue.optionLabels.length > 1) {
            ctx.addIssue({
              code: "custom",
              message: "automation expected a single option for this custom field",
              path: ["automations", automationIndex, "actions", actionIndex, "value", "optionLabels"],
              input: fieldValue.optionLabels,
            });
          }
        }
      }
    }
  }
}

/**
 * What a saved template holds: the seed content of a creation request with every section present,
 * so it can be sent back to `POST /workspaces` as it is.
 */
export const workspaceTemplateContent = z.object({
  lists: workspaceSeedFields.lists.unwrap(),
  customFields: workspaceSeedFields.customFields.unwrap(),
  labels: workspaceSeedFields.labels.unwrap(),
  checklistTemplates: workspaceSeedFields.checklistTemplates.unwrap(),
  cards: workspaceSeedFields.cards.unwrap(),
  automations: workspaceSeedFields.automations.unwrap(),
}).superRefine(refineWorkspaceSeed);
export type WorkspaceTemplateContent = z.infer<typeof workspaceTemplateContent>;

export const createWorkspaceBody = z
  .object({
    name: z.string().min(1).max(GENERAL_NAME_MAX_LENGTH),
    cardKeyPrefix: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,9}$/).transform((value) => value.toUpperCase()).optional(),
    kind: z.enum(WORKSPACE_KINDS).default("standard"),
    icon: createIconSchema(DEFAULT_WORKSPACE_ICON),
    /** Defaults to the creating user's time zone. */
    timeZone: workspaceTimeZoneSchema.optional(),
    initialBoard: z.object({
      name: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
      icon: createIconSchema(DEFAULT_BOARD_ICON),
      iconColor: colorTokenSchema.nullable().optional(),
    }).optional(),
    listNames: z.array(z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH)).min(2).max(32).optional(),
    ...workspaceSeedFields,
  })
  .superRefine((value, ctx) => {
    if (value.kind === "board" && !value.initialBoard) {
      ctx.addIssue({
        code: "custom",
        message: "initialBoard is required for a standalone board",
        path: ["initialBoard"],
        input: value.initialBoard,
      });
    }
    if ((value.cards?.length ?? 0) > 0 && !value.initialBoard) {
      ctx.addIssue({
        code: "custom",
        message: "initialBoard is required when seeding cards",
        path: ["initialBoard"],
        input: value.initialBoard,
      });
    }
    refineWorkspaceSeed(value, ctx);
  });
export type CreateWorkspaceBody = z.infer<typeof createWorkspaceBody>;

export const updateWorkspaceBody = z.object({
  name: z.string().min(1).max(GENERAL_NAME_MAX_LENGTH).optional(),
  cardKeyPrefix: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,9}$/).transform((value) => value.toUpperCase()).optional(),
  icon: updateIconSchema(DEFAULT_WORKSPACE_ICON),
  accentColor: colorTokenSchema.nullable().optional(),
  completedCardsActiveDays: z.number().int().min(0).max(365).optional(),
  inactiveCardsDays: z.number().int().min(0).max(365).optional(),
  /** Flag cards in progress for longer than this many days; 0 turns the flag off. */
  inProgressAlertDays: z.number().int().min(0).max(365).optional(),
  timeZone: workspaceTimeZoneSchema.optional(),
  boardLinkingEnabled: z.boolean().optional(),
  notesEnabled: z.boolean().optional(),
  /** Optional planning features (`@kanera/shared/workspace-features`); the organisation's switch wins. */
  dependenciesEnabled: z.boolean().optional(),
  timelineEnabled: z.boolean().optional(),
  inProgressEnabled: z.boolean().optional(),
  /** Auto-queue: due dates place and move up this workspace's cards in assignees' Up next. */
  autoQueueEnabled: z.boolean().optional(),
});
export type UpdateWorkspaceBody = z.infer<typeof updateWorkspaceBody>;

export const deleteWorkspaceBody = z.object({
  confirmationName: z.string().min(1).max(GENERAL_NAME_MAX_LENGTH),
});
export type DeleteWorkspaceBody = z.infer<typeof deleteWorkspaceBody>;

export const updateWorkspaceMemberBody = z.object({
  role: z.enum(WORKSPACE_ROLES),
});
export type UpdateWorkspaceMemberBody = z.infer<typeof updateWorkspaceMemberBody>;

export const addWorkspaceMemberBody = z.object({
  userId: z.uuid(),
  role: z.enum(WORKSPACE_ROLES).default("member"),
});
export type AddWorkspaceMemberBody = z.infer<typeof addWorkspaceMemberBody>;
