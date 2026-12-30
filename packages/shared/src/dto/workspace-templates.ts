import { z } from "zod";
import type { AUTOMATION_ACTION_TYPES, AUTOMATION_TRIGGER_TYPES } from "../schema/automation.js";
import { createIconSchema, DEFAULT_WORKSPACE_ICON, updateIconSchema } from "./_icons.js";
import { WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "./name-limits.js";
import type { WorkspaceTemplateContent } from "./workspaces.js";

/** Saved templates per organisation, on every deployment. */
export const WORKSPACE_TEMPLATE_LIMIT = 50;
export const WORKSPACE_TEMPLATE_DESCRIPTION_MAX_LENGTH = 300;

// The name also becomes the first board's name when setup creates one, so it shares that limit.
const templateName = z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH);
const templateDescription = z.string().trim().max(WORKSPACE_TEMPLATE_DESCRIPTION_MAX_LENGTH);

const templateSource = {
  /** The standard workspace, or a standalone board's own workspace, to copy the setup from. */
  workspaceId: z.uuid(),
  /** Also copy this board's open cards. Omit or null to save the setup only. */
  cardsFromBoardId: z.uuid().nullable().optional(),
};

export const createWorkspaceTemplateBody = z.object({
  ...templateSource,
  name: templateName,
  description: templateDescription.default(""),
  icon: createIconSchema(DEFAULT_WORKSPACE_ICON),
});
export type CreateWorkspaceTemplateBody = z.infer<typeof createWorkspaceTemplateBody>;

export const replaceWorkspaceTemplateContentBody = z.object(templateSource);
export type ReplaceWorkspaceTemplateContentBody = z.infer<typeof replaceWorkspaceTemplateContentBody>;

export const updateWorkspaceTemplateBody = z
  .object({
    name: templateName.optional(),
    description: templateDescription.optional(),
    icon: updateIconSchema(DEFAULT_WORKSPACE_ICON),
  })
  .refine((value) => value.name !== undefined || value.description !== undefined || value.icon !== undefined, "provide a field to update");
export type UpdateWorkspaceTemplateBody = z.infer<typeof updateWorkspaceTemplateBody>;

export const workspaceTemplatePreviewQuery = z.object({ cardsFromBoardId: z.uuid().optional() });

export type WorkspaceTemplateSection = "lists" | "customFields" | "labels" | "checklistTemplates" | "automations" | "cards";
export type WorkspaceTemplateCounts = Record<WorkspaceTemplateSection, number>;

/** Names an automation the way a person finds it: its place in the list and what starts it. */
interface OmittedAutomation {
  number: number;
  triggerType: (typeof AUTOMATION_TRIGGER_TYPES)[number];
  /** The list, label or field the trigger names, when it has one. */
  target: string | null;
}

/**
 * Something the template does not carry over exactly. Codes rather than sentences, so each client
 * words them in its own language.
 */
export type WorkspaceTemplateOmission =
  | {
    kind: "automation";
    automation: OmittedAutomation;
    /**
     * `no_steps`: every one of its steps was left out, or it never had any. `missing_item`: it uses
     * a list, label, field, option or checklist that was deleted or did not fit in the template.
     */
    reason: "people" | "missing_item" | "no_steps";
  }
  | {
    kind: "automation_step";
    automation: OmittedAutomation;
    actionType: (typeof AUTOMATION_ACTION_TYPES)[number];
    reason: "people" | "webhook" | "missing_item";
  }
  /** The step stays, but its @mentions become plain names. */
  | { kind: "mentions"; automation: OmittedAutomation }
  | { kind: "over_limit"; section: WorkspaceTemplateSection; count: number; limit: number }
  /** Names must be unique and fit today's length limits, so this one is saved under another name. */
  | { kind: "renamed"; section: "lists" | "customFields" | "labels" | "checklistTemplates" | "fieldOptions"; from: string; to: string }
  | { kind: "completed_cards"; count: number };

export interface WorkspaceTemplatePreview {
  counts: WorkspaceTemplateCounts;
  leftOut: WorkspaceTemplateOmission[];
}

/** A saved template without its content; listing never loads the (possibly large) content. */
export interface WorkspaceTemplateSummary {
  id: string;
  name: string;
  description: string;
  icon: string;
  listNames: string[];
  counts: WorkspaceTemplateCounts;
  createdAt: string | Date;
  updatedAt: string | Date;
}

export interface WorkspaceTemplateDetail extends WorkspaceTemplateSummary {
  content: WorkspaceTemplateContent;
}

export interface SavedWorkspaceTemplate {
  template: WorkspaceTemplateSummary;
  leftOut: WorkspaceTemplateOmission[];
}
