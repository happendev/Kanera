import type { z } from "zod";
import type {
  bulkArchiveCardsBody, bulkCreateCardsBody, bulkPatchCardAssigneesBody, bulkPatchCardLabelsBody,
  bulkSetCardCustomFieldBody, bulkUpdateChecklistItemsBody, createCardBody, createChecklistBody, createChecklistItemBody,
  createChecklistItemsBody, moveCardBody, setCustomFieldValueBody, updateCardBody, updateChecklistItemBody,
  updateChecklistItemsBody,
} from "@kanera/shared/dto";
import type { createCardPriorityBody, moveCardPriorityBody, setCardRecurrenceBody, setCardReminderBody, CardRecurrenceDetail as SharedCardRecurrenceDetail } from "@kanera/shared/dto";
import type { addCardRelationBody, dependencyGraphBody } from "@kanera/shared/dto";
import type { CardRelationDirection as SharedCardRelationDirection } from "@kanera/shared/card-relations";
import type { createCommentBody } from "@kanera/shared/dto";
import type { startAgentRunBody, updateAgentRunBody } from "@kanera/shared/dto";
import type { createNoteBody, updateNoteBody } from "@kanera/shared/dto";
import type { createSeparatorBody, moveSeparatorBody, reorderLaneBody, ReorderLaneResponse, updateSeparatorBody } from "@kanera/shared/dto";
import type { agentSearchQueryBody } from "@kanera/shared/dto";
import type { workFiltersSchema, workScopeSchema, WorkSort as SharedWorkSort } from "@kanera/shared/dto";
import type {
  scheduleAttentionBody, scheduleBody,
  ScheduleAttentionResponse as SharedScheduleAttention, ScheduleResponse as SharedSchedule,
} from "@kanera/shared/dto";
import type {
  createBoardBody,
  createWorkspaceBody,
  createWorkspaceTemplateBody,
  replaceWorkspaceTemplateContentBody,
  updateWorkspaceTemplateBody,
  WorkspaceTemplateOmission as SharedWorkspaceTemplateOmission,
  workspaceTemplateContent,
} from "@kanera/shared/dto";
import type { createWebhookEndpointBody, updateWebhookEndpointBody } from "@kanera/shared/dto";
import type { archiveListCardsBody, moveListCardsBody } from "@kanera/shared/dto";
import type { WorkspaceTemplateId as SharedWorkspaceTemplateId } from "@kanera/shared/workspace-templates";
import type {
  BulkCreateCardInput, ChecklistItemUpdate, CreateCardInput, CreateChecklistInput, CreateChecklistItemInput, CustomFieldValueInput,
  NewChecklistItemInput, UpdateAllChecklistItemsInput, UpdateCardInput, UpdateChecklistItemInput,
} from "./resources/cards.js";
import type { CreateNoteInput, UpdateNoteInput } from "./resources/notes.js";
import type { StartRunInput, UpdateRunInput } from "./resources/runs.js";
import type { CardRecurrenceDetail, CardRecurrenceInput } from "./types.js";
import type { SearchInput } from "./resources/search.js";
import type { ScheduleScope } from "./resources/work.js";
import type { UpdateSeparatorInput } from "./resources/separators.js";
import type { Lists, ReorderLaneResult } from "./resources/boards.js";
import type { CreateWebhookEndpointInput, UpdateWebhookEndpointInput } from "./resources/webhook-endpoints.js";
import type {
  CardRelationDirection, CreateBoardInput, CreateWorkspaceInput, CreateWorkspaceTemplateInput, LaneItemReference, Schedule, ScheduleAttention, UpdateWorkspaceTemplateInput,
  WorkFilters, WorkScope, WorkSort, WorkspaceTemplateContent, WorkspaceTemplateId, WorkspaceTemplateOmission, WorkspaceTemplateSource,
} from "./types.js";

/**
 * Compile-time drift guard.
 *
 * The SDK is deliberately self-contained — it must publish with no workspace dependency — so its
 * input types are hand-written copies of shapes the API validates with Zod. This file imports the
 * real schemas as a devDependency, type-only, and asserts each SDK input is still something the API
 * would accept. Renaming or tightening a field in packages/shared breaks `pnpm lint` here rather
 * than breaking an integrator at runtime.
 *
 * The comparison is against `z.input`, not `z.infer`: defaults are applied during parsing, so the
 * post-parse type marks fields required that a caller may legitimately omit.
 */
type Extends<Actual extends Expected, Expected> = Actual;
type AssertAssignable<Actual extends Expected, Expected> = Extends<Actual, Expected>;

// Workspace and board bootstrap. Seed content is name-referenced; both directions of the template
// id union are asserted so adding a template in packages/shared shows up here.
type _CreateWorkspace = AssertAssignable<CreateWorkspaceInput, z.input<typeof createWorkspaceBody>>;
// Both directions, so a trigger, step or setting added to templates shows up here.
type _TemplateContentForward = AssertAssignable<WorkspaceTemplateContent, z.input<typeof workspaceTemplateContent>>;
type _TemplateContentBackward = AssertAssignable<z.input<typeof workspaceTemplateContent>, Partial<WorkspaceTemplateContent>>;
type _CreateTemplate = AssertAssignable<CreateWorkspaceTemplateInput, z.input<typeof createWorkspaceTemplateBody>>;
type _ReplaceTemplate = AssertAssignable<WorkspaceTemplateSource, z.input<typeof replaceWorkspaceTemplateContentBody>>;
type _UpdateTemplate = AssertAssignable<UpdateWorkspaceTemplateInput, z.input<typeof updateWorkspaceTemplateBody>>;
type _TemplateOmissionForward = AssertAssignable<SharedWorkspaceTemplateOmission, WorkspaceTemplateOmission>;
type _CreateBoard = AssertAssignable<CreateBoardInput, z.input<typeof createBoardBody>>;
type _TemplateIdForward = AssertAssignable<WorkspaceTemplateId, SharedWorkspaceTemplateId>;
type _TemplateIdBackward = AssertAssignable<SharedWorkspaceTemplateId, WorkspaceTemplateId>;

// Cards.
type _CreateCard = AssertAssignable<CreateCardInput, z.input<typeof createCardBody>>;
type _BulkCreateCards = AssertAssignable<{ cards: BulkCreateCardInput[] }, z.input<typeof bulkCreateCardsBody>>;
type _UpdateCard = AssertAssignable<UpdateCardInput, z.input<typeof updateCardBody>>;
type _AddRelation = AssertAssignable<{ targetCardId: string; direction: CardRelationDirection }, z.input<typeof addCardRelationBody>>;
type _RelationDirectionBackward = AssertAssignable<SharedCardRelationDirection, CardRelationDirection>;
// dependencyGraph() sends its `cards` scope as resolved `cardIds`.
type _DependencyGraphScope = AssertAssignable<{ boardId: string } | { workspaceId: string } | { cardIds: string[] }, z.input<typeof dependencyGraphBody>>;
// move() translates its PositionAnchor into the anchor fields the API expects.
type _MoveCard = AssertAssignable<{ listId: string; beforeCardId: string | null }, z.input<typeof moveCardBody>>;
type _MoveCardBySeparator = AssertAssignable<
  { listId: string; afterItem: { type: "separator"; id: string } },
  z.input<typeof moveCardBody>
>;

// Repeat rules, both ways: what the SDK sends must validate and what it reads must match.
type _SetRecurrence = AssertAssignable<CardRecurrenceInput, z.input<typeof setCardRecurrenceBody>>;
type _RecurrenceDetail = AssertAssignable<SharedCardRecurrenceDetail, CardRecurrenceDetail>;

// Reminders. setReminder() serialises a Date to the ISO instant the API validates.
type _SetReminder = AssertAssignable<{ remindAt: string }, z.input<typeof setCardReminderBody>>;

// Separators. create() and move() translate the SDK's one-anchor shape into these API fields.
type _CreateSeparator = AssertAssignable<
  { title: string; color: null; beforeItem: { type: "card"; id: string } },
  z.input<typeof createSeparatorBody>
>;
type _UpdateSeparator = AssertAssignable<UpdateSeparatorInput, z.input<typeof updateSeparatorBody>>;
type _MoveSeparator = AssertAssignable<
  { listId: string; afterItem: { type: "separator"; id: string } },
  z.input<typeof moveSeparatorBody>
>;
// Lists.reorder() sends its items as-is, and its result type mirrors the shared response both ways.
type _ReorderLane = AssertAssignable<{ items: LaneItemReference[] }, z.input<typeof reorderLaneBody>>;
type _ReorderLaneForward = AssertAssignable<ReorderLaneResult, ReorderLaneResponse>;
type _ReorderLaneBackward = AssertAssignable<ReorderLaneResponse, ReorderLaneResult>;

// Checklists. The item label is `text`; a live run against the API is what caught `title` here.
type _CreateChecklist = AssertAssignable<CreateChecklistInput, z.input<typeof createChecklistBody>>;
type _CreateItem = AssertAssignable<CreateChecklistItemInput, z.input<typeof createChecklistItemBody>>;
type _CreateItems = AssertAssignable<{ items: NewChecklistItemInput[]; afterItemId?: string | null }, z.input<typeof createChecklistItemsBody>>;
type _UpdateItem = AssertAssignable<UpdateChecklistItemInput, z.input<typeof updateChecklistItemBody>>;
type _UpdateItems = AssertAssignable<{ updates: ChecklistItemUpdate[] }, z.input<typeof updateChecklistItemsBody>>;
// The bulk route applies to every item and is strict, so the SDK input must not carry a selector.
type _UpdateAllItems = AssertAssignable<UpdateAllChecklistItemsInput, z.input<typeof bulkUpdateChecklistItemsBody>>;

// Bulk mutations and priority anchors. Both were wrong on the first live run — the bulk endpoints
// take a `mode` plus one id list, and priority anchors are bare `afterId`/`beforeId`.
type _BulkLabels = AssertAssignable<
  { cardIds: string[]; mode: "add" | "remove"; labelIds: string[] },
  z.input<typeof bulkPatchCardLabelsBody>
>;
type _BulkAssignees = AssertAssignable<
  { cardIds: string[]; mode: "add" | "remove"; userIds: string[] },
  z.input<typeof bulkPatchCardAssigneesBody>
>;
type _BulkArchive = AssertAssignable<{ cardIds: string[]; archived: true }, z.input<typeof bulkArchiveCardsBody>>;
// Custom field values are column-shaped (`{ valueText }`), never bare values; both the single-card
// PUT and the bulk endpoint take the same columns.
type _CustomFieldValue = AssertAssignable<CustomFieldValueInput, z.input<typeof setCustomFieldValueBody>>;
type _BulkCustomField = AssertAssignable<
  { cardIds: string[]; fieldId: string; mode: "setAll" | "fillEmpty" | "add" | "remove" | "clear" } & CustomFieldValueInput,
  z.input<typeof bulkSetCardCustomFieldBody>
>;
type _CreatePriority = AssertAssignable<{ cardId: string; beforeId: string | null }, z.input<typeof createCardPriorityBody>>;
type _MovePriority = AssertAssignable<{ afterId: string | null }, z.input<typeof moveCardPriorityBody>>;

// Comments.
type _CreateComment = AssertAssignable<{ body: string; attachmentIds?: string[] }, z.input<typeof createCommentBody>>;

// Notes. create() supplies the `scope` default before sending, which is why the SDK input may omit it.
type _CreateNote = AssertAssignable<CreateNoteInput & { scope: "personal" | "team" }, z.input<typeof createNoteBody>>;
type _UpdateNote = AssertAssignable<UpdateNoteInput, z.input<typeof updateNoteBody>>;

// Search and work.
type _Search = AssertAssignable<SearchInput, z.input<typeof agentSearchQueryBody>>;
type _WorkScope = AssertAssignable<WorkScope, z.input<typeof workScopeSchema>>;
type _WorkFilters = AssertAssignable<WorkFilters, z.input<typeof workFiltersSchema>>;
type _WorkSortForward = AssertAssignable<WorkSort, SharedWorkSort>;
type _WorkSortBackward = AssertAssignable<SharedWorkSort, WorkSort>;
// Schedules. The responses are hand-copied interfaces, so both directions are asserted: a field the
// engine adds or renames in packages/shared shows up here before an integrator reads undefined.
type _ScheduleScope = AssertAssignable<ScheduleScope, z.input<typeof scheduleBody>>;
type _ScheduleAttentionInput = AssertAssignable<{ limit?: number; timeZone?: string }, z.input<typeof scheduleAttentionBody>>;
type _ScheduleForward = AssertAssignable<Schedule, SharedSchedule>;
type _ScheduleBackward = AssertAssignable<SharedSchedule, Schedule>;
type _ScheduleAttentionForward = AssertAssignable<ScheduleAttention, SharedScheduleAttention>;
type _ScheduleAttentionBackward = AssertAssignable<SharedScheduleAttention, ScheduleAttention>;

// Agent runs.
type _StartRun = AssertAssignable<StartRunInput, z.input<typeof startAgentRunBody>>;
type _UpdateRun = AssertAssignable<UpdateRunInput, z.input<typeof updateAgentRunBody>>;

// Webhook endpoints.
type _CreateWebhookEndpoint = AssertAssignable<CreateWebhookEndpointInput, z.input<typeof createWebhookEndpointBody>>;
type _UpdateWebhookEndpoint = AssertAssignable<UpdateWebhookEndpointInput, z.input<typeof updateWebhookEndpointBody>>;

// Whole-list card actions. Zod strips unknown keys, so an SDK field the API does not read (the old
// `atTop`) would be silently ignored; asserting strict key equality catches that as well.
type MoveListCardsInput = Parameters<Lists["moveCards"]>[1];
type _MoveListCards = AssertAssignable<MoveListCardsInput, z.input<typeof moveListCardsBody>>;
type _MoveListCardsKeys = AssertAssignable<keyof MoveListCardsInput, keyof z.input<typeof moveListCardsBody>>;
type _ArchiveListCardsKeys = AssertAssignable<"boardId", keyof z.input<typeof archiveListCardsBody>>;
