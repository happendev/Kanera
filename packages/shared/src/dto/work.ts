import { isoTimestamp, calendarDate } from "./_dates.js";
import { z } from "zod";
import type { CompactCardSummary, WireChecklistAssignment, WireCustomField, WireGlobalWorkSeparator } from "../events/index.js";
import type { ColorToken } from "../lib/colors.js";
import type { ScheduleHealth } from "./schedule.js";
import { WORK_VIEW_LENSES, WORK_VIEW_VISIBILITIES } from "../schema/work-view.js";
import { ianaTimeZone } from "./_time-zone.js";

import {
  DEFAULT_WORK_COMPLETION,
  WORK_COMPLETION_FILTERS,
  WORK_CUSTOM_FIELD_CONDITION_OPS,
  WORK_DISPLAY_MODES,
  WORK_GROUP_BY_VALUES,
  WORK_SORT_VALUES,
} from "../work-vocabulary.js";
export {
  WORK_COMPLETION_FILTERS,
  WORK_CUSTOM_FIELD_CONDITION_OPS,
  WORK_SORT_VALUES,
} from "../work-vocabulary.js";
export type { WorkCompletionFilter, WorkDisplayMode, WorkGroupBy, WorkSort } from "../work-vocabulary.js";

const tableDimensionSchema = z.union([
  z.enum(["organisation", "workspace", "board", "assignee", "list", "label", "dueDate", "completion", "none"]),
  z.string().regex(/^cf:[0-9a-f-]{36}$/i),
]);
const tableColumnVisibilitySchema = z
  .record(z.string().min(1).max(100), z.boolean())
  .refine((value) => Object.keys(value).length <= 100, "Too many table column visibility entries");
const tableColumnWidthsSchema = z
  .record(z.string().min(1).max(100), z.number().min(48).max(1200))
  .refine((value) => Object.keys(value).length <= 100, "Too many table column width entries");
// Keyed by a number custom field's id, or by "inProgress" for tracked time in progress (the table
// column id, which aggregates alongside number fields).
const tableAggregatesSchema = z
  .record(z.union([z.uuid(), z.literal("inProgress")]), z.array(z.enum(["sum", "avg"])).max(1))
  .refine((value) => Object.keys(value).length <= 100, "Too many table aggregate entries");

/**
 * The table-only part of a Global Work saved view.
 *
 * Grouping and sorting remain on `WorkViewDefinition` because calendar and board displays share
 * them. Everything here belongs specifically to the table and must travel with a shared saved view,
 * rather than leaking between views through one browser's localStorage.
 */
export const workTablePresentationSchema = z.object({
  columnVisibility: tableColumnVisibilitySchema.default({}),
  columnOrder: z.array(z.string().min(1).max(100)).max(100).default([]),
  columnWidths: tableColumnWidthsSchema.default({}),
  aggregates: tableAggregatesSchema.default({}),
  aggregateSplitBy: tableDimensionSchema.default("none"),
  collapsedGroupKeys: z.array(z.string().min(1).max(200)).max(500).default([]),
});
export type WorkTablePresentation = z.infer<typeof workTablePresentationSchema>;

export const workScopeSchema = z.object({
  allAccessible: z.boolean().default(true),
  organisationIds: z.array(z.uuid()).max(20).default([]),
  workspaceIds: z.array(z.uuid()).max(100).default([]),
  boardIds: z.array(z.uuid()).max(500).default([]),
});
export type WorkScope = z.infer<typeof workScopeSchema>;

export const workCustomFieldConditionSchema = z.object({
  workspaceId: z.uuid(),
  fieldId: z.uuid(),
  op: z.enum(WORK_CUSTOM_FIELD_CONDITION_OPS),
  value: z.string().max(500).optional(),
  value2: z.string().max(500).optional(),
  ids: z.array(z.uuid()).max(100).optional(),
});
export type WorkCustomFieldCondition = z.infer<typeof workCustomFieldConditionSchema>;

export const workFiltersSchema = z.object({
  q: z.string().trim().max(200).default(""),
  assigneeIds: z.array(z.uuid()).max(100).default([]),
  listIds: z.array(z.uuid()).max(200).default([]),
  labelIds: z.array(z.uuid()).max(200).default([]),
  customFieldConditions: z.array(workCustomFieldConditionSchema).max(50).default([]),
  completion: z.enum(WORK_COMPLETION_FILTERS).default(DEFAULT_WORK_COMPLETION),
  unassignedOnly: z.boolean().default(false),
  inactiveOnly: z.boolean().default(false),
  // Open cards currently in an In progress list (each carries a time-in-progress start). Completed
  // cards in such a list are finished work and excluded, like the board's live-work quick filters.
  inProgressOnly: z.boolean().default(false),
  // Open cards whose current in-progress stint has run past their workspace's inProgressAlertDays
  // (never while that setting is 0): exactly the cards whose clock turns amber on the board.
  inProgressTooLongOnly: z.boolean().default(false),
  // Open cards with at least one open blocker, hidden blockers included (the count never reveals
  // titles). Completed cards are done whatever blocked them, like the board's Blocked quick filter.
  blockedOnly: z.boolean().default(false),
  // Cards with an active repeat rule. A series sits on its latest card, so earlier ones do not count.
  repeatingOnly: z.boolean().default(false),
  // Open cards with a visible open blocker that is overdue or due after them: the Dependencies
  // view's "at risk". Hidden blockers do not count, since judging them would reveal their dates.
  atRiskOnly: z.boolean().default(false),
  dueFrom: calendarDate.nullable().default(null),
  dueTo: calendarDate.nullable().default(null),
  overdueOnly: z.boolean().default(false),
  // Open cards due from today through the next seven days in their own zone: exactly the cards the
  // Global Work totals strip counts as "due next 7 days", so clicking that count lists them.
  dueSoonOnly: z.boolean().default(false),
  // Completed cards within the current completion filter: under the default that is the recently
  // completed cards still listed, matching the totals strip's "completed" count.
  completedOnly: z.boolean().default(false),
  overdueChecklistOnly: z.boolean().default(false),
  unreadOnly: z.boolean().default(false),
  prioritySetOnly: z.boolean().default(false),
  archived: z.boolean().default(false),
  completedFrom: isoTimestamp.nullable().default(null),
  completedTo: isoTimestamp.nullable().default(null),
  // Agent/reporting projections use these to find stale work without enumerating card histories.
  // They remain optional on the app surface and compose with the existing card filters.
  lastActivityBefore: isoTimestamp.nullable().default(null),
  lastMovedBefore: isoTimestamp.nullable().default(null),
});
export type WorkFilters = z.infer<typeof workFiltersSchema>;

export const workViewDefinitionSchema = z.object({
  scope: workScopeSchema.default({ allAccessible: true, organisationIds: [], workspaceIds: [], boardIds: [] }),
  filters: workFiltersSchema.default({
    q: "",
    assigneeIds: [],
    listIds: [],
    labelIds: [],
    customFieldConditions: [],
    completion: DEFAULT_WORK_COMPLETION,
    unassignedOnly: false,
    inactiveOnly: false,
    inProgressOnly: false,
    inProgressTooLongOnly: false,
    blockedOnly: false,
    repeatingOnly: false,
    atRiskOnly: false,
    dueFrom: null,
    dueTo: null,
    overdueOnly: false,
    dueSoonOnly: false,
    completedOnly: false,
    overdueChecklistOnly: false,
    unreadOnly: false,
    prioritySetOnly: false,
    archived: false,
    completedFrom: null,
    completedTo: null,
    lastActivityBefore: null,
    lastMovedBefore: null,
  }),
  groupBy: z.enum(WORK_GROUP_BY_VALUES).default("dueDate"),
  sort: z.enum(WORK_SORT_VALUES).default("dueAsc"),
  display: z.enum(WORK_DISPLAY_MODES).default("table"),
  columns: z.array(z.string().min(1).max(100)).max(50).default([]),
  table: workTablePresentationSchema.default({
    columnVisibility: {},
    columnOrder: [],
    columnWidths: {},
    aggregates: {},
    aggregateSplitBy: "none",
    collapsedGroupKeys: [],
  }),
  // Collapse state is view layout, not transient component state: saved views and per-lens browser
  // preferences restore the same workspace/section shape the user was looking at.
  collapsedWorkspaceIds: z.array(z.uuid()).max(100).default([]),
  collapsedSectionIds: z.array(z.string().min(1).max(100)).max(500).default([]),
});
export type WorkViewDefinition = z.infer<typeof workViewDefinitionSchema>;

/**
 * Lenses a card query accepts. "my" and "team" are the saved-view lenses; "portfolio" is the
 * ownerless projection (every accessible card, no assignee required) behind the Team overview's
 * unowned section, agent reporting and the portfolio rollup's drill-downs.
 */
export const WORK_QUERY_LENSES = [...WORK_VIEW_LENSES, "portfolio"] as const;
export type WorkQueryLens = (typeof WORK_QUERY_LENSES)[number];

export const workCardsQueryBody = z.object({
  lens: z.enum(WORK_QUERY_LENSES),
  scope: workScopeSchema.optional(),
  filters: workFiltersSchema.optional(),
  sort: z.enum(WORK_SORT_VALUES).default("dueAsc"),
  cursor: z.string().min(1).max(500_000).optional(),
  // Bound exhaustive Global Work refreshes without paying access/filter setup every 100 cards.
  limit: z.number().int().min(1).max(500).default(50),
  // Cursor pages only add cards. Callers that already hold first-page metadata can skip the
  // invariant totals, checklist assignments, and separator queries on every continuation.
  includeMetadata: z.boolean().default(true),
});
export type WorkCardsQuery = z.infer<typeof workCardsQueryBody>;

export const workPortfolioQueryBody = z.object({
  scope: workScopeSchema.optional(),
  filters: workFiltersSchema.optional(),
  days: z.number().int().min(1).max(60).default(30),
  // The activity strips bucket events into calendar days, so they must be bucketed in the viewer's
  // zone or a late-evening update lands on the wrong column.
  timeZone: ianaTimeZone,
});
export type WorkPortfolioQuery = z.infer<typeof workPortfolioQueryBody>;

export const globalWorkDoneQueryBody = z.object({
  lens: z.enum(["my", "team"]),
  scope: workScopeSchema.optional(),
  filters: workFiltersSchema.optional(),
  from: isoTimestamp,
  to: isoTimestamp,
  // Needed because the window may now span several days: move coalescing is closed at each local
  // day boundary so a card moved on two days reads as two rows. See lib/work-done.ts.
  timeZone: ianaTimeZone,
});
export type GlobalWorkDoneQuery = z.infer<typeof globalWorkDoneQueryBody>;

/** Per-day activity counts for the global work-done activity strip. */
export const globalWorkDoneSummaryQueryBody = z.object({
  lens: z.enum(["my", "team"]),
  scope: workScopeSchema.optional(),
  filters: workFiltersSchema.optional(),
  from: isoTimestamp,
  to: isoTimestamp,
  timeZone: ianaTimeZone,
});
export type GlobalWorkDoneSummaryQuery = z.infer<typeof globalWorkDoneSummaryQueryBody>;

export const createWorkViewBody = z.object({
  name: z.string().trim().min(1).max(120),
  lens: z.enum(WORK_VIEW_LENSES),
  visibility: z.enum(WORK_VIEW_VISIBILITIES).default("private"),
  definition: workViewDefinitionSchema,
});
export const updateWorkViewBody = createWorkViewBody.partial().refine((body) => Object.keys(body).length > 0);
export const shareWorkViewBody = z.object({ userId: z.uuid() });
export type CreateWorkViewBody = z.infer<typeof createWorkViewBody>;
export type UpdateWorkViewBody = z.infer<typeof updateWorkViewBody>;

export type WorkCatalogOrganisation = {
  id: string;
  name: string;
  external: boolean;
};

export type WorkCatalogWorkspace = {
  id: string;
  organisationId: string;
  name: string;
  icon: string | null;
  accentColor: string | null;
  kind: "standard" | "board";
  viewerCanAccessWorkspace: boolean;
  /** Days in progress after which a card is flagged; 0 means the workspace turned the flag off. */
  inProgressAlertDays: number;
  /** Time in progress counts working hours (09:00-17:00, Monday to Friday) in this IANA zone. */
  timeZone: string;
};

export type WorkCatalogBoard = {
  inProgressEnabled: boolean;
  /** The board's workspace has dependencies on (`@kanera/shared/workspace-features`). */
  dependenciesEnabled: boolean;
  /** The board's workspace has start dates and the timeline on. */
  timelineEnabled: boolean;
  id: string;
  workspaceId: string;
  name: string;
  icon: string | null;
  iconColor: ColorToken | null;
  viewerRole: "editor" | "observer";
  assignedItemsOnly: boolean;
};

export type WorkCatalogList = {
  id: string;
  workspaceId: string;
  name: string;
  icon: string | null;
  color: ColorToken | null;
  position: string;
  inProgress: boolean;
};

export type WorkCatalogLabel = {
  id: string;
  workspaceId: string;
  name: string;
  color: ColorToken | null;
  position: string;
};

export type WorkCatalogPerson = {
  userId: string;
  organisationId: string;
  displayName: string;
  avatarUrl: string | null;
  boardIds: string[];
  /**
   * The subset of `boardIds` where this person is a guest: not a member of the organisation that
   * owns the board. Cross-organisation guests reach boards through `board_members` alone.
   */
  guestBoardIds: string[];
};

export type WorkViewShareCandidate = {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
};

export type WorkCatalog = {
  organisations: WorkCatalogOrganisation[];
  workspaces: WorkCatalogWorkspace[];
  boards: WorkCatalogBoard[];
  lists: WorkCatalogList[];
  labels: WorkCatalogLabel[];
  customFields: WireCustomField[];
  people: WorkCatalogPerson[];
};

export type WorkCard = CompactCardSummary & {
  workspaceId: string;
  /**
   * 1-based rank in the *requesting viewer's own* "Up next" queue, null when the card is not in it.
   * Always the caller's queue regardless of lens — a manager reading team cards sees their own
   * sequencing, never the assignee's (that would leak another person's curation; read it via the
   * priorities endpoint instead). Optional because the priorities endpoint's own items omit it:
   * there the entry already wears its rank.
   */
  viewerPriorityRank?: number | null;
};

export type WorkTotals = {
  /** The size of the filtered list. */
  cards: number;
  /**
   * `overdue`, `dueSoon` and `completed` are counted before the overdueOnly / dueSoonOnly /
   * completedOnly quick filters apply, so with one on the others still say what switching shows.
   */
  overdue: number;
  dueSoon: number;
  completed: number;
  checklistItems: number;
  overdueChecklistItems: number;
};

export type WorkQueryResponse = {
  cards: WorkCard[];
  /** Present only when My Cards or one teammate supplies a stable owner for the merged lanes. */
  separators: WireGlobalWorkSeparator[];
  /** Workspaces where the viewer may create or mutate the returned personal separators. */
  separatorWorkspaceIds: string[];
  checklistItems: WireChecklistAssignment[];
  totals: WorkTotals;
  nextCursor: string | null;
};

export type PortfolioBucket = {
  organisationId: string;
  organisationName: string;
  workspaceId: string;
  workspaceName: string;
  boardId: string;
  boardName: string;
  active: number;
  overdue: number;
  dueSoon: number;
  unassigned: number;
  inactive: number;
  /** Open cards with a running time-in-progress clock. */
  inProgress: number;
  /** Of those, the cards whose current stint has passed the workspace's in-progress alert. */
  inProgressTooLong: number;
  /** Open cards waiting on at least one open blocker. */
  blocked: number;
  /** Of those, the cards with a visible blocker that is overdue or due after them. */
  atRisk: number;
  completed: number;
  overdueChecklistItems: number;
  /**
   * The schedule engine's verdict for this board's open cards (`POST /cards/schedule`). Computed
   * only for boards with an open `blocks` edge or a card with both dates; every other board reports
   * zeroes. Optional because offline snapshots predate it.
   */
  schedule?: ScheduleHealth;
};

/**
 * One day of the portfolio activity heatmaps. `date` is a local calendar day (YYYY-MM-DD).
 * Movement and completion are reported separately: a busy board that ships nothing and a quiet board
 * that closes work steadily are different stories, and one blended count hides both.
 */
export type PortfolioActivityDay = {
  date: string;
  moved: number;
  completed: number;
};

/**
 * Open cards per workflow list. Lists are workspace-scoped, so a portfolio spanning workspaces
 * carries one row per (workspace, list); the client draws one bar per workspace. Rows follow the
 * workspace's navigation order, then list position, and only unarchived lists with at least one
 * open card are sent.
 */
export type PortfolioListCount = {
  workspaceId: string;
  workspaceName: string;
  listId: string;
  name: string;
  icon: string | null;
  color: string | null;
  inProgress: boolean;
  open: number;
};

export type PortfolioSummary = {
  days: number;
  totals: Omit<WorkTotals, "checklistItems"> & {
    unassigned: number; inactive: number; inProgress: number; inProgressTooLong: number; blocked: number; atRisk: number;
    /** Sums of the buckets' `schedule` counts. Optional for offline snapshots that predate them. */
    scheduleConflicts?: number;
    criticalCards?: number;
  };
  buckets: PortfolioBucket[];
  /** Optional for older offline snapshots, which predate it. */
  lists?: PortfolioListCount[];
  /** Length of the heatmap window in days. Fixed, and independent of the `days` reporting period. */
  activityDays: number;
  /** Only days with activity are sent; the client fills the rest of the window with zeroes. */
  activity: PortfolioActivityDay[];
};

export type SavedWorkView = {
  id: string;
  clientId: string;
  ownerId: string;
  ownerName: string;
  name: string;
  lens: (typeof WORK_VIEW_LENSES)[number];
  visibility: (typeof WORK_VIEW_VISIBILITIES)[number];
  definitionVersion: number;
  definition: WorkViewDefinition;
  editable: boolean;
  sharedUserIds: string[];
  createdAt: string | Date;
  updatedAt: string | Date;
};
