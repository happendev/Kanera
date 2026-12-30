// Session, discovery, workspace and board bootstrap, configuration reads, automations and search.
import type { ReplaceWorkspaceTemplateContentBody, SavedWorkspaceTemplate, WorkspaceTemplateDetail, WorkspaceTemplatePreview, WorkspaceTemplateSummary } from "@kanera/shared/dto";
import type { WorkspaceTemplateSeed } from "@kanera/shared/workspace-templates";
import { z } from "zod";
import { docsSearchClient } from "../docs-search.js";
import { KaneraApiError, type KaneraClient } from "../kanera-client.js";
import { cachedToolGroup, registerKaneraTool } from "./registry.js";
import { boundedConfiguration, collectionPageSchema, colorToken, compactBody, remoteCollectionPage, standardWorkspaceContext, uuid, validationError, workScope, type WorkspaceDetail } from "./shared.js";

const { AUTOMATION_ACTION_LIMIT, SEARCH_RESULT_TYPES, WORKSPACE_ENTITY_NAME_MAX_LENGTH, WORKSPACE_TEMPLATE_DESCRIPTION_MAX_LENGTH, automationInProgressThresholdSource, automationInProgressThresholdUnit, automationTriggerCustomFieldValue, automationTriggerType } = await import("@kanera/shared/dto");
const { AUTOMATION_ACTION_TYPES, CUSTOM_FIELD_TYPES } = await import("@kanera/shared/schema");
const { WORKSPACE_TEMPLATES, DEFAULT_WORKSPACE_TEMPLATE } = await import("@kanera/shared/workspace-templates");
const { describeWorkspaceTemplateAutomation, findWorkspaceTemplate, standaloneBoardCreatePayload, workspaceTemplateSeedPayload } = await import("@kanera/shared/workspace-template-payload");

const searchResultBase = {
  id: uuid,
  matchContext: z.string(),
  workspaceId: uuid,
  workspaceName: z.string(),
  boardId: uuid.nullable(),
  boardName: z.string().nullable(),
  url: z.url(),
};
const cardSearchResultFields = {
  ...searchResultBase,
  boardId: uuid,
  boardName: z.string(),
  cardId: uuid,
  cardKey: z.string(),
  cardTitle: z.string(),
  listName: z.string(),
};
const searchOutputSchema = z.object({
  query: z.string(),
  results: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("card"), ...cardSearchResultFields }),
    z.object({ type: z.literal("comment"), ...cardSearchResultFields }),
    z.object({ type: z.literal("note"), ...searchResultBase, title: z.string() }),
    z.object({ type: z.literal("attachment"), ...cardSearchResultFields, fileName: z.string() }),
  ])),
});

type WorkspaceTemplate = (typeof WORKSPACE_TEMPLATES)[number];
type WorkspaceTemplateId = WorkspaceTemplate["id"];
// Built-in templates have fixed slugs; an organisation's own templates are addressed by UUID.
const workspaceTemplateId = z.union([
  z.enum(WORKSPACE_TEMPLATES.map((template) => template.id) as [WorkspaceTemplateId, ...WorkspaceTemplateId[]]),
  uuid,
]);
const iconSlug = z.string().trim().min(1).max(100).describe("Tabler icon slug such as \"rocket\"; omit for the default.");
const seedName = z.string().trim().min(1).max(100).describe("Non-empty name, up to 100 characters.");
const seedList = z.strictObject({
  name: seedName,
  icon: iconSlug.optional(),
  inProgress: z.boolean().optional().describe("Mark lists where work is actively happening; cards entering one start a time-in-progress stint (inProgressSince); finished stints accumulate in inProgressSeconds."),
});
const seedCustomField = z.strictObject({
  name: seedName,
  icon: iconSlug.optional(),
  type: z.enum(CUSTOM_FIELD_TYPES).describe("Custom-field value type."),
  allowMultiple: z.boolean().optional().describe("Whether select or user fields accept multiple values."),
  showOnCard: z.boolean().optional().describe("Whether the value shows on card faces."),
  options: z.array(z.strictObject({
    label: z.string().trim().min(1).max(100).describe("Non-empty select-option label."),
    color: colorToken.nullable().optional().describe("Kanera color token, or null for no color."),
  })).max(100).optional().describe("Select options; valid only for select fields."),
});
const seedLabel = z.strictObject({ name: seedName, color: colorToken.nullable().optional().describe("Kanera color token, or null for no color.") });
const seedCard = z.strictObject({
  title: z.string().trim().min(1).max(500).describe("Card title."),
  description: z.string().max(50000).optional().describe("Markdown card description."),
  listName: seedName.describe("Name of one of the workspace's lists (the template's, or your explicit lists)."),
  labelNames: z.array(seedName).max(16).optional().describe("Names of the workspace's labels to apply."),
});
// Shared by workspace and standalone-board bootstrap. Explicit arrays replace the template's; the
// template's starter cards and automations are then narrowed to whatever survived (see
// workspaceTemplateSeedPayload) so an agent trimming a template cannot produce an invalid request.
const bootstrapConfigurationFields = {
  lists: z.array(seedList).max(32).optional().describe("Ordered workflow lists. Replaces the template's lists."),
  customFields: z.array(seedCustomField).max(32).optional().describe("Replaces the template's custom fields."),
  labels: z.array(seedLabel).max(64).optional().describe("Replaces the template's labels."),
  cards: z.array(seedCard).max(64).optional().describe("Your own cards for the initial board, top to bottom per list, matched to lists and labels by name. Replaces the template's starter cards; use cards.bulk_create afterwards for assignees or due dates."),
  seedStarterCards: z.boolean().default(true).describe("Seed the template's example cards into the initial board. Ignored when cards is given."),
  seedAutomations: z.boolean().default(true).describe("Seed the template's automation rules. On hosted Free they are always created disabled."),
};
type BootstrapConfiguration = z.infer<z.ZodObject<typeof bootstrapConfigurationFields>>;
// boards.create makes a standalone board only on request, so its seed flags stay optional instead of
// defaulted: a workspace board call that sets one is refused rather than silently ignoring it.
const standaloneSetupFields = {
  ...bootstrapConfigurationFields,
  seedStarterCards: z.boolean().optional().describe("Standalone boards: seed the template's example cards (default true). Ignored when cards is given."),
  seedAutomations: z.boolean().optional().describe("Standalone boards: seed the template's automation rules (default true). On hosted Free they are always created disabled."),
};
const ORGANISATION_ADMIN_CREDENTIAL = "Requires an organisation admin or owner with a write-capable personal key or OAuth grant; workspace credentials, read-only keys, and organisations limiting AI agents get 403. Creates in session.get's organisationId (check credentialKind is not \"workspace\" and scope is not \"read\"). Hosted Free board limits apply.";


type SetupTemplate = WorkspaceTemplateSeed & { icon: string; initialBoardName: string };

/** Built-in templates come from bundled data; an organisation's own are read by id. */
async function resolveTemplate(api: KaneraClient, templateId: string): Promise<SetupTemplate> {
  const builtIn = findWorkspaceTemplate(templateId);
  if (builtIn) return builtIn;
  const { content, icon, name } = await withOrganisationAdminHint(() => api.get<WorkspaceTemplateDetail>(`/api/v1/workspace-templates/${templateId}`));
  return { ...content, icon, initialBoardName: name };
}

function bootstrapWorkspaceConfiguration(template: SetupTemplate | undefined, args: BootstrapConfiguration) {
  const lists = args.lists ?? template?.lists;
  const customFields = args.customFields ?? template?.customFields;
  const labels = args.labels ?? template?.labels;
  if (args.cards) assertSeedCardsMatch(args.cards, lists, labels);
  // Without a template the keys stay absent so the API applies its own workspace defaults.
  if (!template) return { lists, customFields, labels, cards: args.cards };
  const seed = workspaceTemplateSeedPayload(
    template,
    (lists ?? []).map((list) => list.name),
    (labels ?? []).map((label) => label.name),
    (customFields ?? []).map((field) => ({ name: field.name, options: field.options?.map((option) => option.label) ?? [] })),
  );
  return {
    lists,
    customFields,
    labels,
    checklistTemplates: seed.checklistTemplates,
    // The agent's own plan replaces the template's examples outright; mixing the two would leave
    // sample cards the user never asked for alongside real work.
    cards: args.cards ?? (args.seedStarterCards !== false ? seed.cards : []),
    automations: args.seedAutomations !== false ? seed.automations : [],
  };
}

const normalizeSeedName = (name: string) => name.trim().toLocaleLowerCase();

/**
 * Mirrors the API's by-name resolution so a typo fails before the request, with the names that would
 * have matched. Unknown lists (no template, no explicit lists) are left to the API's defaults.
 */
function assertSeedCardsMatch(
  cards: z.infer<typeof seedCard>[],
  lists: readonly { name: string }[] | undefined,
  labels: readonly { name: string }[] | undefined,
) {
  const listNames = lists ? new Set(lists.map((list) => normalizeSeedName(list.name))) : null;
  const labelNames = new Set((labels ?? []).map((label) => normalizeSeedName(label.name)));
  for (const [index, card] of cards.entries()) {
    if (listNames && !listNames.has(normalizeSeedName(card.listName))) {
      validationError(`cards[${index}].listName "${card.listName}" is not one of the lists: ${lists!.map((list) => list.name).join(", ")}`);
    }
    for (const labelName of card.labelNames ?? []) {
      if (!labelNames.has(normalizeSeedName(labelName))) {
        validationError(`cards[${index}].labelNames "${labelName}" is not one of the labels: ${(labels ?? []).map((label) => label.name).join(", ") || "(none)"}`);
      }
    }
  }
}

function describeWorkspaceTemplate(template: WorkspaceTemplate) {
  return {
    id: template.id,
    source: "built_in" as const,
    name: template.name,
    description: template.description,
    icon: template.icon,
    workspaceName: template.workspaceName,
    initialBoardName: template.initialBoardName,
    lists: template.lists.map((list) => list.name),
    inProgressLists: template.lists.filter((list) => list.inProgress).map((list) => list.name),
    customFields: template.customFields.map((field) => ({ name: field.name, type: field.type })),
    labels: template.labels.map((label) => label.name),
    checklistTemplateCount: template.checklistTemplates?.length ?? 0,
    starterCardCount: template.cards?.length ?? 0,
    automationCount: template.automations?.length ?? 0,
    automations: (template.automations ?? []).map(describeWorkspaceTemplateAutomation),
  };
}

function describeCustomTemplate({ id, name, description, icon, listNames, counts }: WorkspaceTemplateSummary) {
  return { id, source: "custom" as const, name, description, icon, lists: listNames, counts };
}

/** Only organisation admins can read these. Anyone else still gets the built-in templates. */
async function customTemplates(api: KaneraClient) {
  try {
    return (await api.get<WorkspaceTemplateSummary[]>("/api/v1/workspace-templates")).map(describeCustomTemplate);
  } catch (error) {
    if (error instanceof KaneraApiError && error.status === 403) return [];
    throw error;
  }
}

// POST /workspaces is gated by organisation role, which /session does not report, so a pre-flight
// cannot distinguish a member from an admin. Let the API decide and make its 403 actionable instead.
async function withOrganisationAdminHint<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    // The organisation-policy 403 already names its cause; pointing at the credential would mislead.
    if (error instanceof KaneraApiError && error.status === 403 && error.code === "FORBIDDEN" && !error.message.includes("AI agent access is turned off")) {
      throw new KaneraApiError(403, "FORBIDDEN", `${error.message}. Creating workspaces, standalone boards, and templates requires an organisation admin or owner using a write-capable personal API key or interactive OAuth grant; workspace-scoped and read-only credentials cannot, and an organisation whose AI agent access is read-only blocks it. Check session.get.`, error.retryAfter);
    }
    throw error;
  }
}
const automationActionInput = z.strictObject({
  type: z.enum(AUTOMATION_ACTION_TYPES).describe("Automation action type."),
  config: z.looseObject({}).describe("Config by type: add/remove_labels {labelIds}; add/remove_assignees {userIds}; apply_checklists {templateIds}; set_due_date {offsetDays, slot}; clear_due_date/move_to_top/move_to_bottom {}; set_completion {completed}; move_to_list {listId, placement}; populate_custom_field {fieldId, onlyIfEmpty, value}; post_comment {template} (Markdown with {{card.title}}, {{card.key}}, {{card.url}}, {{card.startDate}}, {{card.dueDate}}, {{list.name}}, {{board.name}}, {{workspace.name}} placeholders); call_webhook {endpointId} (a generic webhook endpoint of the same workspace; delivered through the signed webhook pipeline with retries). IDs are UUID arrays where plural. The public API validates the selected type's exact config."),
});
const automationCreateFields = {
  enabled: z.boolean().default(false).describe("Whether the rule should start running immediately. Enabled rules require at least one action."),
  triggerType: automationTriggerType.describe("The event that starts the rule. List-exit and custom-value rules are transition based; due_date_arrives, due_date_approaching, start_date_arrives (the card's planned start day) and inactivity rules are scheduled and one-shot per event boundary; scheduling_conflict_appears (a card's first open blocker planned to finish on or after its start) and critical_path_slips (a critical-path card's dates moved the board's projected finish later) come from the schedule engine behind work.schedule and the Timeline view."),
  triggerListId: uuid.optional().describe("Required when triggerType is card_enters_list or card_leaves_list."),
  triggerUserIds: z.array(uuid).min(1).max(100).optional().describe("Required when triggerType is card_assigned_to_user."),
  triggerLabelId: uuid.optional().describe("Required when triggerType is card_label_set."),
  triggerCustomFieldId: uuid.optional().describe("Required when triggerType is custom_field_value_changed, or for card_in_progress_too_long with triggerThresholdSource custom_field (a number field)."),
  triggerCustomFieldValue: automationTriggerCustomFieldValue.optional().describe("Typed selected value required when triggerType is custom_field_value_changed."),
  triggerDaysBefore: z.number().int().min(1).max(3650).optional().describe("Lead time required when triggerType is due_date_approaching; due_date_arrives and start_date_arrives take none."),
  triggerThresholdSource: automationInProgressThresholdSource.optional().describe("card_in_progress_too_long limit: workspace (default), fixed, or custom_field (a number field, e.g. an estimate, against tracked working time)."),
  triggerThresholdAmount: z.number().int().min(1).max(87600).optional().describe("Required for a fixed limit."),
  triggerThresholdUnit: automationInProgressThresholdUnit.optional().describe("hours or days (8 working hours for custom_field)."),
  triggerIncludeExisting: z.boolean().default(false).describe("Also run for cards already past the limit when turned on."),
  applyOnCreate: z.boolean().default(true).describe("For card_enters_list, also run when a card is created in the trigger list."),
  applyOnMove: z.boolean().default(true).describe("For card_enters_list, run when a card moves into the trigger list."),
  actions: z.array(automationActionInput).max(AUTOMATION_ACTION_LIMIT).default([]).describe("Ordered action definitions; enabled rules require at least one."),
};
const automationChanges = z.strictObject({
  enabled: z.boolean().optional().describe("Turn the rule on or off, alone or in the same write as other changes. Turning it on requires at least one action in the resulting rule and is subject to plan limits; turning it off does not undo actions already run."),
  triggerType: automationTriggerType.optional().describe("Replacement event that starts the rule. List-exit and custom-value rules are transition based; due_date_arrives, due_date_approaching, start_date_arrives (the card's planned start day) and inactivity rules are scheduled and one-shot per event boundary; scheduling_conflict_appears (a card's first open blocker planned to finish on or after its start) and critical_path_slips (a critical-path card's dates moved the board's projected finish later) come from the schedule engine behind work.schedule and the Timeline view."),
  triggerListId: uuid.nullable().optional().describe("Required when the resulting triggerType is card_enters_list or card_leaves_list."),
  triggerUserIds: z.array(uuid).min(1).max(100).nullable().optional().describe("Required when the resulting triggerType is card_assigned_to_user."),
  triggerLabelId: uuid.nullable().optional().describe("Required when the resulting triggerType is card_label_set."),
  triggerCustomFieldId: uuid.nullable().optional().describe("Required when the resulting triggerType is custom_field_value_changed, or for card_in_progress_too_long with triggerThresholdSource custom_field (a number field)."),
  triggerCustomFieldValue: automationTriggerCustomFieldValue.nullable().optional().describe("Typed selected value required when the resulting triggerType is custom_field_value_changed."),
  triggerDaysBefore: z.number().int().min(1).max(3650).nullable().optional().describe("Lead time required when the resulting triggerType is due_date_approaching; due_date_arrives and start_date_arrives take none."),
  triggerThresholdSource: automationInProgressThresholdSource.nullable().optional().describe("card_in_progress_too_long limit: workspace, fixed, or custom_field. Changing it forgets handled cards."),
  triggerThresholdAmount: z.number().int().min(1).max(87600).nullable().optional().describe("Required for a fixed limit."),
  triggerThresholdUnit: automationInProgressThresholdUnit.nullable().optional().describe("hours or days (8 working hours for custom_field)."),
  triggerIncludeExisting: z.boolean().optional().describe("Also run for cards already past the limit when turned on."),
  applyOnCreate: z.boolean().optional().describe("For card_enters_list, whether card creation can trigger the rule."),
  applyOnMove: z.boolean().optional().describe("For card_enters_list, whether moving a card can trigger the rule."),
  actions: z.array(automationActionInput).max(AUTOMATION_ACTION_LIMIT).optional().describe("Replace the full ordered action list atomically with the trigger changes. An empty list disables the rule."),
}).refine((value) => Object.values(value).some((item) => item !== undefined), "provide at least one automation change");

type BoardRow = { id: string; workspaceId: string; name: string } & Record<string, unknown>;

async function standaloneBoardContext(api: KaneraClient, boardId: string) {
  const board = await api.get<BoardRow>(`/api/v1/boards/${boardId}`);
  const detail = await api.get<WorkspaceDetail>(`/api/v1/workspaces/${board.workspaceId}`);
  if (detail.workspace.kind !== "board") validationError("boardId must identify a standalone board; for a workspace board pass its workspaceId, which boards.get returns");
  // Dedicated standalone admin tools must never mutate an ordinary board merely because its id was
  // supplied accidentally. Resolving the hidden workspace also gives settings/guest routes the id
  // they need without exposing that implementation detail as an MCP argument.
  return { board, detail, workspaceId: board.workspaceId };
}

async function createStandaloneBoard(
  api: KaneraClient,
  a: BootstrapConfiguration & { name: string; templateId: string; icon?: string; iconColor?: z.infer<typeof colorToken> | null },
) {
  const template = await resolveTemplate(api, a.templateId);
  const configuration = bootstrapWorkspaceConfiguration(template, a);
  const body = compactBody({
    ...standaloneBoardCreatePayload(a.name, template, { icon: a.icon, iconColor: a.iconColor }),
    ...configuration,
  });
  const created = await withOrganisationAdminHint(() =>
    api.post<{ id?: string; cardKeyPrefix?: string; initialBoard?: Record<string, unknown> }>("/api/v1/workspaces", body));
  return {
    board: created.initialBoard ?? null,
    workspaceId: created.id ?? null,
    cardKeyPrefix: created.cardKeyPrefix ?? null,
    templateId: a.templateId,
  };
}

/**
 * The API tags "this is a standalone board's workspace" with `reason: "standalone_workspace"`, so
 * tools can branch on it without matching an English message the API may localise.
 */
function isStandaloneWorkspaceError(error: unknown): boolean {
  return error instanceof KaneraApiError && error.status === 400 && error.details?.reason === "standalone_workspace";
}

/** Directory tools for standard workspaces point a standalone board's caller at the tool that fits. */
async function withStandaloneHint<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isStandaloneWorkspaceError(error)) {
      validationError("workspaceId must identify a standard workspace; for a standalone board's configuration call workspaces.get with its boardId");
    }
    throw error;
  }
}

export const registerBootstrapTools = cachedToolGroup((server, ctx) => {
  registerKaneraTool(server, "session.get", "Describe the current Kanera credential and canonical web URL. Personal OAuth/API credentials are identity-wide across the user's live organisation memberships; service/workspace credentials report their pinned workspace. scope reflects the current organisation's AI agent access setting; other organisations may cap the credential to read-only or deny it.", {}, (_a, api) =>
    api.get("/api/v1/session"), ctx);
  registerKaneraTool(server, "workspaces.list", "List a cursor-paginated directory of accessible standard workspaces. Standalone boards and parent workspaces reached only through board-level guest access are excluded; use boards.list_accessible for complete board discovery. Organisations that turned AI agent access off are omitted. Oldest workspace first.", collectionPageSchema, async (a, api) => {
    // The public API returns a pinned standalone configuration workspace to its own workspace key.
    // The MCP product model keeps this tool consistently standard-workspace-only for every credential.
    const page = await remoteCollectionPage<{ kind?: string } & Record<string, unknown>>(api, "/api/v1/workspaces", {}, a.limit, a.cursor, "workspaces");
    return { ...page, items: page.items.filter((workspace) => workspace.kind !== "board") };
  }, ctx);
  registerKaneraTool(server, "boards.list_accessible", "Discover a cursor-paginated directory of every accessible workspace board, standalone board, and cross-organisation guest board, in sidebar order (navigationOrder). Pass workspaceId to list only one standard workspace's boards instead, in board position order; that directory may include boards you cannot open. Organisations that turned AI agent access off are omitted.", {
    workspaceId: uuid.optional().describe("Standard workspace to list. Omit for every accessible board."),
    ...collectionPageSchema,
  }, async (a, api) => a.workspaceId
    ? withStandaloneHint(() => remoteCollectionPage(api, `/api/v1/workspaces/${a.workspaceId}/boards`, { standardOnly: true }, a.limit, a.cursor, `workspace-boards:${a.workspaceId}`))
    : remoteCollectionPage(api, "/api/v1/boards", {}, a.limit, a.cursor, "accessible-boards"), ctx);
  registerKaneraTool(server, "workspaces.list_templates", `List workspace templates: the built-in ones, with the lists, custom fields, labels, and seed-content counts each provides, and the organisation's own (source "custom", organisation admins only), which are usually the better match when they fit. Call before workspaces.create or a standalone boards.create to choose a templateId; "blank" seeds nothing. Use "agent-workflow" for work handed to AI agents; its lists mirror run states.`, {}, async (_a, api) => ({
    defaultTemplateId: DEFAULT_WORKSPACE_TEMPLATE.id,
    items: [...await customTemplates(api), ...WORKSPACE_TEMPLATES.map(describeWorkspaceTemplate)],
  }), ctx);
  registerKaneraTool(server, "workspaces.save_template", "Save a standard workspace's or standalone board's lists, custom fields, labels, checklist templates, and automations as an organisation template to pass as templateId to workspaces.create or boards.create. It is a copy: later changes to either side do not affect the other. Call with preview true first and tell the user what leftOut lists (automation steps that name people or call webhooks are never saved). replaceTemplateId overwrites a template's content for good, so confirm it with the user. Requires an organisation admin with a write-capable personal key or OAuth grant, and Pro on Kanera Cloud. Not idempotent; do not retry after an ambiguous success.", {
    workspaceId: uuid.optional().describe("Standard workspace to save. Pass exactly one of workspaceId or boardId."),
    boardId: uuid.optional().describe("Standalone board to save."),
    name: z.string().trim().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH).optional().describe("Name of the new template. Required unless previewing or replacing."),
    description: z.string().trim().max(WORKSPACE_TEMPLATE_DESCRIPTION_MAX_LENGTH).optional().describe("What the template is for; new templates only."),
    icon: iconSlug.optional(),
    cardsFromBoardId: uuid.optional().describe("Also save this board's open cards (title, description, labels, checklists; at most 64). Omit to save the setup only."),
    replaceTemplateId: uuid.optional().describe("Existing custom template to overwrite instead of creating one."),
    preview: z.boolean().default(false).describe("Report what would be saved and left out, without saving."),
  }, async (a, api) => {
    if ((a.workspaceId === undefined) === (a.boardId === undefined)) validationError("pass exactly one of workspaceId (a standard workspace) or boardId (a standalone board)");
    if (a.replaceTemplateId && (a.name ?? a.description ?? a.icon) !== undefined) validationError("name, description, and icon are for new templates; replaceTemplateId keeps the existing ones");
    if (!a.preview && !a.replaceTemplateId && !a.name) validationError("pass name for a new template, or replaceTemplateId to overwrite one");
    const workspaceId = a.workspaceId ?? (await standaloneBoardContext(api, a.boardId!)).workspaceId;
    const source: ReplaceWorkspaceTemplateContentBody = { workspaceId, cardsFromBoardId: a.cardsFromBoardId };
    return withOrganisationAdminHint(async () => {
      if (a.preview) {
        const preview = await api.get<WorkspaceTemplatePreview>(`/api/v1/workspaces/${workspaceId}/template-preview`, { cardsFromBoardId: a.cardsFromBoardId });
        return { saved: false, ...preview };
      }
      const { template, leftOut } = a.replaceTemplateId
        ? await api.put<SavedWorkspaceTemplate>(`/api/v1/workspace-templates/${a.replaceTemplateId}/content`, compactBody(source))
        : await api.post<SavedWorkspaceTemplate>("/api/v1/workspace-templates", compactBody({ ...source, name: a.name, description: a.description, icon: a.icon }));
      return { saved: true, template: describeCustomTemplate(template), leftOut };
    });
  }, ctx);
  registerKaneraTool(server, "workspaces.create", `Create a standard workspace whose lists, custom fields, and labels are shared by every board inside it, optionally with an initial board. Choose a templateId from workspaces.list_templates, or supply explicit lists/customFields/labels (they replace the template's; template starter cards and automations that depend on removed items are skipped). Omitting both applies Kanera's default lists, fields, and labels. Pass cards to seed your own plan (up to 64) instead of the template's starter cards. ${ORGANISATION_ADMIN_CREDENTIAL} This is not idempotent; do not retry after an ambiguous success.`, {
    name: seedName.describe("Workspace name."),
    templateId: workspaceTemplateId.optional().describe("Template to seed from: a built-in id or a custom template's UUID. Omit for Kanera defaults; use \"blank\" for nothing."),
    icon: iconSlug.optional(),
    cardKeyPrefix: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,9}$/u).optional().describe("Human card-key prefix such as PROJ. Omit to derive one from the name."),
    initialBoard: z.strictObject({
      name: seedName,
      icon: iconSlug.optional(),
      iconColor: colorToken.nullable().optional().describe("Kanera color token, or null for no icon color."),
    }).optional().describe("First board to create. Defaults to the template's board when starter cards are seeded."),
    ...bootstrapConfigurationFields,
  }, async (a, api) => {
    const template = a.templateId ? await resolveTemplate(api, a.templateId) : undefined;
    const configuration = bootstrapWorkspaceConfiguration(template, a);
    // Starter cards need a board to land in; mirror the web onboarding default rather than failing.
    // Without a template, the agent's cards go on a board named after the workspace.
    const initialBoard = a.initialBoard
      ?? ((configuration.cards?.length ?? 0) > 0 ? { name: template?.initialBoardName ?? a.name, icon: template?.icon } : undefined);
    const body = compactBody({
      kind: "standard" as const,
      name: a.name,
      cardKeyPrefix: a.cardKeyPrefix,
      icon: a.icon ?? template?.icon,
      initialBoard,
      ...configuration,
    });
    const created = await withOrganisationAdminHint(() => api.post<Record<string, unknown>>("/api/v1/workspaces", body));
    return { ...created, templateId: a.templateId ?? null };
  }, ctx);
  registerKaneraTool(server, "boards.create", `Add a board to a standard workspace, or create a standalone board with its own configuration. With workspaceId, add a board to that standard workspace; it shares the workspace's lists, fields, labels, and automations (workspace admin; workspace-scoped admin keys work). Without workspaceId, pass templateId (see workspaces.list_templates; "blank" seeds nothing) and/or lists, customFields, labels, or cards to create a standalone board with its own private configuration, hidden from workspaces.list and listed by boards.list_accessible; read its configuration with workspaces.get and its boardId. ${ORGANISATION_ADMIN_CREDENTIAL} for a standalone board. This is not idempotent; do not retry after an ambiguous success.`, {
    workspaceId: uuid.optional().describe("Standard workspace to add the board to. Omit to create a standalone board."),
    templateId: workspaceTemplateId.optional().describe(`Standalone boards only: built-in id or custom template UUID to seed from (default "${DEFAULT_WORKSPACE_TEMPLATE.id}" when other setup fields are given).`),
    name: seedName.describe("Board name."),
    description: z.string().max(2000).optional().describe("Board description; workspace boards only."),
    icon: iconSlug.optional(),
    iconColor: colorToken.nullable().optional(),
    ...standaloneSetupFields,
  }, async ({ workspaceId, templateId, description, ...rest }, api) => {
    const { name, icon, iconColor, ...setup } = rest;
    const standaloneSetupGiven = templateId !== undefined || Object.values(setup).some((value) => value !== undefined);
    if (workspaceId) {
      if (standaloneSetupGiven) validationError("templateId, lists, customFields, labels, cards, seedStarterCards, and seedAutomations create a standalone board; a workspace board uses its workspace's configuration, so omit them with workspaceId");
      try {
        return await api.post(`/api/v1/workspaces/${workspaceId}/boards`, compactBody({ name, description, icon, iconColor }));
      } catch (error) {
        if (isStandaloneWorkspaceError(error)) {
          validationError("standalone boards own exactly one board; omit workspaceId and pass templateId to create another standalone board");
        }
        throw error;
      }
    }
    // An agent that forgot workspaceId must not get an organisation-level standalone board by
    // accident: standalone creation needs an explicit template or configuration.
    if (!standaloneSetupGiven) validationError("pass workspaceId to add a workspace board, or templateId (\"blank\" for nothing) to create a standalone board");
    // Standalone boards carry no description field at creation; reject rather than silently drop it.
    if (description) validationError("description is only supported with workspaceId");
    return createStandaloneBoard(api, {
      name,
      icon,
      iconColor,
      ...setup,
      templateId: templateId ?? DEFAULT_WORKSPACE_TEMPLATE.id,
      seedStarterCards: setup.seedStarterCards ?? true,
      seedAutomations: setup.seedAutomations ?? true,
    });
  }, ctx);
  registerKaneraTool(server, "workspaces.get", "Read the configuration that boards share: a standard workspace's lists, custom fields, labels, templates, and automations (pass workspaceId), or a standalone board's identity, retention, lists, custom fields, labels, templates, and automations (pass its visible boardId). Pass exactly one. A standalone board's configuration needs access to its settings; board-only cross-organisation guests cannot read it.", {
    workspaceId: uuid.optional().describe("Standard workspace id."),
    boardId: uuid.optional().describe("Standalone board id, as boards.list_accessible returns it."),
  }, async (a, api) => {
    if ((a.workspaceId === undefined) === (a.boardId === undefined)) validationError("pass exactly one of workspaceId (a standard workspace) or boardId (a standalone board)");
    if (a.boardId) {
      const { board, detail } = await standaloneBoardContext(api, a.boardId);
      return boundedConfiguration({ board, ...detail });
    }
    return boundedConfiguration((await standardWorkspaceContext(api, a.workspaceId!)).detail);
  }, ctx);
  registerKaneraTool(server, "automations.list", "List the ordered automation rules and lifetime run statistics for a standard workspace. Requires workspace-admin authority with a write-capable credential; read-only credentials get 403, so use workspaces.get, which returns the rules to any member.", {
    workspaceId: uuid,
  }, (a, api) => api.get(`/api/v1/workspaces/${a.workspaceId}/automations`), ctx);
  registerKaneraTool(server, "automations.list_executions", "List a cursor-paginated history of one automation's retained execution outcomes (effectful, no-op, or failed) with the card acted on, the action type, and any error text, newest first. Requires workspace-admin authority with a write-capable credential.", {
    automationId: uuid,
    ...collectionPageSchema,
  }, (a, api) => remoteCollectionPage(api, `/api/v1/automations/${a.automationId}/executions`, {}, a.limit, a.cursor, `automation-executions:${a.automationId}`), ctx);
  registerKaneraTool(server, "automations.create", "Create a workspace automation with an ordered action list. When enabled, future matching events run these actions; post_comment publishes to the board and call_webhook sends card/list data to a configured external endpoint. At most 30 per workspace; enabled rules are subject to plan limits. Requires workspace-admin authority and a write-capable credential (admin scope for workspace keys). For a rule that runs only when a card moves into a list, use card_enters_list with applyOnCreate=false and applyOnMove=true; add_assignees plus set_due_date implements a review handoff with a relative deadline. This is not idempotent; do not retry after an ambiguous success.", {
    workspaceId: uuid,
    ...automationCreateFields,
  }, ({ workspaceId, ...body }, api) => api.post(`/api/v1/workspaces/${workspaceId}/automations`, body), ctx);
  registerKaneraTool(server, "automations.update", "Atomically update an automation: turn it on or off (enabled), change its trigger settings, and/or replace its full ordered action list, in one write. Inspect the current rule before turning it on. Enabled rules apply their actions to future matching events, including comment publication or sending card/list data to configured external webhook endpoints. Turning a rule off does not undo prior actions. Requires workspace-admin authority and a write-capable credential (admin scope for workspace keys).", {
    automationId: uuid,
    changes: automationChanges,
  }, (a, api) => api.patch(`/api/v1/automations/${a.automationId}`, a.changes), ctx);
  registerKaneraTool(server, "automations.delete", "Delete one workspace automation. This archives the rule and stops future executions; it does not undo actions from prior executions. Requires workspace-admin authority and a write-capable credential (admin scope for workspace keys).", {
    automationId: uuid,
  }, (a, api) => api.delete(`/api/v1/automations/${a.automationId}`), ctx);
  registerKaneraTool(server, "workspaces.list_members", "List a cursor-paginated directory of a standard workspace's members with userId, displayName, email, and role. Use boards.get to resolve assignees for a standalone board. Requires workspace access. Members in join order, then inherited organisation admins.", { workspaceId: uuid, ...collectionPageSchema }, async (a, api) => {
    return withStandaloneHint(() => remoteCollectionPage(api, `/api/v1/workspaces/${a.workspaceId}/members`, { standardOnly: true }, a.limit, a.cursor, `workspace-members:${a.workspaceId}`));
  }, ctx);
  registerKaneraTool(server, "boards.get", "Get a workspace board or standalone board with its workflow lists, members, labels, and custom fields, but without cards. Use the returned list ids with cards.list to retrieve cards only from the lists needed. Lists, labels, fields, and separators are in display order.", {
    boardId: uuid,
  }, async (a, api) => {
    const detail = await api.post<Record<string, unknown>>(`/api/v1/boards/${a.boardId}/open`, undefined, { includeCards: false });
    // Board discovery must not leak the potentially enormous all-list card collection into the
    // MCP result. Keep every other board-detail field aligned with the board-open API payload.
    const { cards: _cards, ...boardWithoutCards } = detail;
    return boundedConfiguration(boardWithoutCards);
  }, ctx);
  registerKaneraTool(server, "search.content", "Use this when you need to find live Kanera content by words, phrases, card keys, or filenames. Searches accessible cards, notes, comments, and attachment filenames and returns one relevance-ranked, bounded result stream with source metadata and canonical links. Without a scope it covers every board and note the credential can access, excluding archived cards except exact card-key matches, so an empty result means nothing accessible matches; report that instead of enumerating boards.", {
    query: z.string().trim().min(1).max(200).describe("Words, quoted phrase, or card key to find, for example landing-page copy or MKT-42."),
    scope: workScope,
    types: z.array(z.enum(SEARCH_RESULT_TYPES)).min(1).max(4).optional().describe("Optional entity types to search; omit to search all supported content."),
    limit: z.number().int().min(1).max(25).default(10).describe("Maximum results across all entity types combined."),
  }, (a, api) => api.post("/api/v1/search/query", a), ctx, searchOutputSchema);
  registerKaneraTool(server, "search.docs", "Search official Kanera documentation for product behavior, setup, permissions, and workflow guidance. Returns relevant sections with concise excerpts and canonical source URLs; this does not search the user's live Kanera data.", {
    query: z.string().trim().min(1).max(200),
    limit: z.number().int().min(1).max(10).default(5),
  }, (a, _api, callCtx) => docsSearchClient(callCtx.docsSearchUrl).search(a.query, a.limit), ctx);
});
