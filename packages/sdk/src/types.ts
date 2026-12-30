/**
 * Entity shapes returned by the Kanera public API.
 *
 * These describe the fields the API is documented to return. Responses may carry additional
 * fields — TypeScript interfaces are structurally open, so extra data is passed through untouched
 * even when it is not typed here. Where a response is large and variable (board detail,
 * work-query rollups), the collections are typed and the outer envelope stays honest about what
 * it guarantees.
 */

export type Uuid = string;

/** The closed palette Kanera assigns to lists, separators, labels, notes, and custom-field options. */
export type ColorToken =
  | "rose" | "pink" | "red" | "orange" | "amber" | "yellow"
  | "lime" | "green" | "emerald" | "teal" | "cyan" | "sky" | "blue" | "indigo"
  | "violet" | "purple" | "fuchsia" | "gray" | "olive" | "brown";
/** ISO-8601 instant, for example `2026-08-29T00:26:24.421Z`. */
export type Timestamp = string;
/** `YYYY-MM-DD`, with no timezone. Card due dates are local dates by design. */
export type LocalDate = string;

export type CredentialKind = "personal" | "workspace" | "user";
export type CredentialScope = "read" | "write" | "admin";

export interface Session {
  userId: Uuid;
  organisationId: Uuid;
  organisationName: string | null;
  organisationLogoUrl: string | null;
  credentialKind: CredentialKind;
  organisationScope: "identity-wide" | "workspace-pinned";
  /**
   * What this credential may do. `read` means every mutation will be refused — check it once at
   * start-up rather than discovering it on the first write.
   */
  scope: CredentialScope | null;
  /** Set only for workspace credentials, which are pinned to one workspace. */
  workspaceId: Uuid | null;
  /** Origin of the web app, for building links a human can open. */
  webUrl: string;
  /** IANA zone of the credential's user (a workspace key's creator); due dates are set in it. */
  timeZone: string;
  /** Today's date in `timeZone`, for resolving "today" or "tomorrow" without a clock of your own. */
  today: LocalDate;
  /** `hosted` on Kanera Cloud; Cloud-only operations such as feedback are unavailable on `self_hosted`. */
  deploymentMode: "hosted" | "self_hosted";
}

export type WorkspaceKind = "standard" | "board";

export interface Workspace {
  id: Uuid;
  clientId: Uuid;
  name: string;
  kind: WorkspaceKind;
  cardKeyPrefix: string;
  icon: string | null;
  accentColor: ColorToken | null;
  /**
   * Optional planning features this workspace keeps on. Each is effective only while the
   * organisation's switch is also on; requests that need a disabled one fail with 403
   * `DEPENDENCIES_DISABLED`, `TIMELINE_DISABLED` or `IN_PROGRESS_DISABLED`.
   */
  dependenciesEnabled?: boolean;
  timelineEnabled?: boolean;
  inProgressEnabled?: boolean;
  /** Auto-queue (on by default): due dates add this workspace's cards to assignees' Up next and move them up on the due day. */
  autoQueueEnabled?: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Built-in workspace templates; `blank` seeds nothing. */
export type WorkspaceTemplateId =
  | "development-team"
  | "marketing"
  | "simple-todo"
  | "product-team"
  | "sales-crm"
  | "operations-support"
  | "project-delivery"
  | "event-planning"
  | "client-onboarding"
  | "hiring-pipeline"
  | "agent-workflow"
  | "blank";

export type WorkspaceSeedAutomationTrigger =
  | { type: "card_enters_list"; listName: string; applyOnCreate?: boolean; applyOnMove?: boolean }
  | { type: "card_leaves_list"; listName: string }
  | { type: "due_date_arrives" }
  | { type: "due_date_approaching"; daysBefore: number }
  /** Fires on the card's planned start day; takes no lead time. */
  | { type: "start_date_arrives" }
  | { type: "all_checklist_items_complete" }
  | { type: "card_marked_complete" }
  | { type: "card_unblocked" }
  | { type: "card_blocked" }
  | { type: "scheduling_conflict_appears" }
  | { type: "critical_path_slips" }
  | { type: "card_label_set"; labelName: string }
  | { type: "card_becomes_inactive" }
  | {
    type: "card_in_progress_too_long";
    /** Defaults to the workspace's own time-in-progress alert. */
    threshold?:
      | { source: "workspace" }
      | { source: "fixed"; amount: number; unit: "hours" | "days" }
      | { source: "custom_field"; fieldName: string; unit: "hours" | "days" };
    includeExisting?: boolean;
  }
  | { type: "custom_field_value_changed"; fieldName: string; value: WorkspaceSeedTriggerValue };

export type WorkspaceSeedTriggerValue =
  | { kind: "text"; text: string }
  | { kind: "number"; number: number }
  | { kind: "date"; date: string }
  | { kind: "checkbox"; checked: boolean }
  | { kind: "url"; url: string }
  | { kind: "select"; optionLabel: string };

export type WorkspaceSeedCustomFieldValue =
  | { kind: "text"; text: string }
  | { kind: "text_current_date"; format: "date" | "month" | "month_long_short_year" | "month_long_year" | "datetime" }
  | { kind: "number"; number: number }
  | { kind: "date"; source: "fixed"; date: string }
  | { kind: "date"; source: "current" }
  | { kind: "checkbox"; checked: boolean }
  | { kind: "select"; optionLabels: string[] }
  /** Copies another field of the same type. */
  | { kind: "field"; sourceFieldName: string };

export type WorkspaceSeedAutomationAction =
  | { type: "add_labels"; labelNames: string[] }
  | { type: "remove_labels"; labelNames: string[] }
  | { type: "apply_checklists"; checklistTemplateTitles: string[] }
  | { type: "set_due_date"; offsetDays: number; slot?: DueDateSlot }
  | { type: "clear_due_date" }
  | { type: "set_completion"; completed: boolean }
  | { type: "move_to_list"; listName: string; placement?: "top" | "bottom" }
  | { type: "move_to_top" }
  | { type: "move_to_bottom" }
  | { type: "populate_custom_field"; fieldName: string; onlyIfEmpty?: boolean; value: WorkspaceSeedCustomFieldValue }
  /** Markdown, with placeholders such as `{{card.title}}`. */
  | { type: "post_comment"; template: string };

/**
 * One-shot workspace bootstrap. Seed content references lists, labels, fields, and checklist
 * templates by name; the API resolves them inside the same transaction.
 *
 * Requires an organisation admin or owner using a write-capable personal credential; workspace
 * keys cannot create workspaces. Set `kind: "board"` with `initialBoard` for a standalone board.
 */
export interface CreateWorkspaceInput {
  name: string;
  kind?: WorkspaceKind;
  /** Human card-key prefix such as `PROJ`; derived from the name when omitted. */
  cardKeyPrefix?: string;
  icon?: string | null;
  initialBoard?: { name: string; icon?: string | null; iconColor?: ColorToken | null };
  /** Ordered workflow lists. `inProgress` marks active-work lists. */
  lists?: { name: string; icon?: string | null; color?: ColorToken | null; inProgress?: boolean }[];
  /** Plain list names; an alternative to `lists`. */
  listNames?: string[];
  customFields?: {
    name: string;
    icon?: string | null;
    type: CustomFieldType;
    allowMultiple?: boolean;
    showOnCard?: boolean;
    options?: { label: string; color?: ColorToken | null }[];
  }[];
  labels?: { name: string; color?: ColorToken | null }[];
  checklistTemplates?: { title: string; items: string[] }[];
  /** Starter cards; requires `initialBoard`. */
  cards?: {
    title: string;
    description?: string;
    listName: string;
    labelNames?: string[];
    checklistTemplateTitles?: string[];
    /** The card's own checklists, one nested level deep. */
    checklists?: {
      title: string;
      items: {
        text: string;
        description?: string;
        subChecklists?: { title: string; items: { text: string }[] }[];
      }[];
    }[];
  }[];
  /** `enabled: false` creates the rule switched off. Hosted Free always does. */
  automations?: { enabled?: boolean; trigger: WorkspaceSeedAutomationTrigger; actions: WorkspaceSeedAutomationAction[] }[];
}

/** What a saved template seeds. Spread it into {@link CreateWorkspaceInput} to create from it. */
export type WorkspaceTemplateContent = Required<Pick<
  CreateWorkspaceInput,
  "lists" | "customFields" | "labels" | "checklistTemplates" | "cards" | "automations"
>>;

export type WorkspaceTemplateCounts = Record<keyof WorkspaceTemplateContent, number>;

/** One of the organisation's own templates. The built-in ones are not served by the API. */
export interface WorkspaceTemplateSummary {
  id: Uuid;
  name: string;
  description: string;
  icon: string;
  listNames: string[];
  counts: WorkspaceTemplateCounts;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceTemplate extends WorkspaceTemplateSummary {
  content: WorkspaceTemplateContent;
}

/** Names an automation by its place in the list, what starts it, and the list, label or field that names. */
export interface TemplateOmittedAutomation {
  number: number;
  triggerType: string;
  target: string | null;
}

/** Something a template does not carry over exactly. */
export type WorkspaceTemplateOmission =
  | { kind: "automation"; automation: TemplateOmittedAutomation; reason: "people" | "missing_item" | "no_steps" }
  | { kind: "automation_step"; automation: TemplateOmittedAutomation; actionType: string; reason: "people" | "webhook" | "missing_item" }
  | { kind: "mentions"; automation: TemplateOmittedAutomation }
  | { kind: "over_limit"; section: keyof WorkspaceTemplateContent; count: number; limit: number }
  | { kind: "renamed"; section: "lists" | "customFields" | "labels" | "checklistTemplates" | "fieldOptions"; from: string; to: string }
  | { kind: "completed_cards"; count: number };

export interface WorkspaceTemplatePreview {
  counts: WorkspaceTemplateCounts;
  leftOut: WorkspaceTemplateOmission[];
}

export interface SavedWorkspaceTemplate {
  template: WorkspaceTemplateSummary;
  leftOut: WorkspaceTemplateOmission[];
}

export interface WorkspaceTemplateSource {
  /** A standard workspace, or a standalone board's `workspaceId`. */
  workspaceId: Uuid;
  /** Also save this board's open cards. */
  cardsFromBoardId?: Uuid | null;
}

export interface CreateWorkspaceTemplateInput extends WorkspaceTemplateSource {
  name: string;
  description?: string;
  icon?: string;
}

export interface UpdateWorkspaceTemplateInput {
  name?: string;
  description?: string;
  icon?: string;
}

export interface CreatedWorkspace extends Workspace {
  /** Present when the request included `initialBoard`. */
  initialBoard?: Board;
}

export interface CreateBoardInput {
  inProgressEnabled?: boolean;
  name: string;
  groupId?: Uuid | null;
  description?: string;
  icon?: string | null;
  iconColor?: ColorToken | null;
}

export interface List {
  id: Uuid;
  workspaceId: Uuid;
  name: string;
  icon: string | null;
  color: ColorToken | null;
  position: string;
  /** Cards in this list are actively being worked on; entering one starts `Card.inProgressSince`. */
  inProgress: boolean;
  archivedAt: Timestamp | null;
}

/** A titled, optionally colored divider in one board/list's mixed card lane. */
export interface BoardSeparator {
  id: Uuid;
  boardId: Uuid;
  listId: Uuid;
  title: string;
  color: ColorToken | null;
  position: string;
  createdById: Uuid;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Label {
  id: Uuid;
  workspaceId: Uuid;
  name: string;
  color: ColorToken;
}

export type CustomFieldType = "text" | "number" | "checkbox" | "select" | "date" | "url" | "user";

export interface CustomField {
  id: Uuid;
  workspaceId: Uuid;
  name: string;
  type: CustomFieldType;
  allowMultiple: boolean;
  showOnCard: boolean;
  position: string;
  options?: { id: Uuid; name: string; color: ColorToken | null }[];
}

export interface CustomFieldValue {
  cardId: Uuid;
  fieldId: Uuid;
  textValue?: string | null;
  numberValue?: string | null;
  dateValue?: LocalDate | null;
  booleanValue?: boolean | null;
  optionIds?: Uuid[];
  userIds?: Uuid[];
}

/**
 * Workspace membership is two-tier: `admin` manages everything workspace-scoped, `member` has no
 * workspace-scoped mutation rights and exists to be added to boards. Board membership is separate.
 */
export type WorkspaceRole = "admin" | "member";
export type BoardRole = "editor" | "observer";

export interface Member {
  userId: Uuid;
  displayName: string;
  email: string;
  role: WorkspaceRole;
  avatarUrl?: string | null;
}

export interface Board {
  /** Board opt-out. The owning organisation must also enable tracking. */
  inProgressEnabled: boolean;
  inProgressResumedAt: Timestamp | null;
  id: Uuid;
  workspaceId: Uuid;
  name: string;
  description: string | null;
  icon: string | null;
  iconColor: ColorToken | null;
  position: string;
  archivedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** A board as returned by discovery, carrying the workspace context needed to act on it. */
export interface AccessibleBoard extends Board {
  workspaceName: string;
  workspaceKind: WorkspaceKind;
  clientId: Uuid;
}

/**
 * Wall-clock cut-off a due date is measured against; this is what defines "overdue". Mirrors
 * `CARD_DUE_DATE_SLOTS` in the Kanera schema.
 */
export type DueDateSlot = "anyTime" | "morning" | "afternoon" | "endOfWorkDay";

/** Which dates a card repeats on in schedule mode. Weekdays are 0 (Sunday) to 6 (Saturday). */
export type CardRecurrencePattern =
  | { frequency: "daily"; interval: number }
  | { frequency: "weekly"; interval: number; weekdays: number[] }
  | {
    frequency: "monthly";
    interval: number;
    /** A day past the end of a month uses its last day; week -1 is the last one. */
    on: { type: "day"; day: number } | { type: "weekday"; week: 1 | 2 | 3 | 4 | -1; weekday: number } | { type: "lastWorkingDay" };
  }
  | { frequency: "yearly"; interval: number; month: number; day: number };

export type CardRecurrenceEnd = { type: "never" } | { type: "after"; count: number } | { type: "on"; date: LocalDate };

/** How long after completion the next card is for, in completion mode. */
export type CardRecurrenceInterval = { frequency: CardRecurrencePattern["frequency"]; interval: number };

/** `schedule` (default) creates each card on its date; `completion` when this one is completed. */
export type CardRecurrenceInput = CardRecurrenceOptions & (
  | { mode?: "schedule"; pattern: CardRecurrencePattern }
  | { mode: "completion"; pattern: CardRecurrenceInterval }
);

export interface CardRecurrenceOptions {
  /** Move weekend dates to the following Monday. */
  workingDaysOnly?: boolean;
  ends?: CardRecurrenceEnd;
  /** Schedule mode: skip a date while the current card is still open. */
  skipIfOpen?: boolean;
  /** List for new cards; defaults to the current rule's list, or the card's. */
  listId?: Uuid;
}

export type CardRecurrence = Required<CardRecurrenceInput> & {
  timezone: string;
  /** Schedule mode: the date "every N" counts from. */
  startsOn: LocalDate;
  /** Next scheduled date; null in completion mode. */
  nextDate: LocalDate | null;
};

export interface CardRecurrenceRun {
  date: LocalDate;
  status: string;
  reason: string | null;
  card: { id: Uuid; key: string; url: string } | null;
  createdAt: Timestamp;
}

export interface CardRecurrenceDetail {
  recurrence: (CardRecurrence & { created: number; stopped: string | null }) | null;
  /** The card the rule now sits on, when it has moved on from this one. */
  currentCard: { id: Uuid; key: string; url: string } | null;
  /** Newest first, including skipped dates. */
  runs: CardRecurrenceRun[];
}

export interface Card {
  id: Uuid;
  workspaceId: Uuid;
  boardId: Uuid;
  listId: Uuid;
  /** Stable organisation prefix used to disambiguate a human key across organisations. */
  organisationKey: string;
  /** Human-readable key such as `DELIVERY-1`. Accepted anywhere a card id is. */
  key: string;
  number: number;
  title: string;
  description: string | null;
  position: string;
  /** Planned start, date-only; never after `dueDateLocalDate`. */
  startDateLocalDate: LocalDate | null;
  dueDateLocalDate: LocalDate | null;
  dueDateSlot: DueDateSlot | null;
  dueDateTimezone: string | null;
  completedAt: Timestamp | null;
  archivedAt: Timestamp | null;
  createdById: Uuid;
  coverAttachmentId: Uuid | null;
  /**
   * Start of the running in-progress stint: set while the card is open, not archived and in an In
   * progress list; null otherwise. Leaving progress, completing or archiving banks the stint into
   * `inProgressSeconds`.
   */
  inProgressSince: Timestamp | null;
  /**
   * Tracked seconds from finished in-progress stints. Only working time counts (09:00-17:00, Monday
   * to Friday, in the workspace's `timeZone`); a running stint adds its working time since
   * `inProgressSince`.
   */
  inProgressSeconds: number;
  /**
   * Repeat rule, or null when the card does not repeat. It moves to each new card, so only the
   * latest card of a series carries it.
   */
  recurrence: CardRecurrence | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  /** Canonical browser link to the card. */
  url: string;
  /**
   * On board and work card listings only: open (not completed, not archived) cards that block this
   * one, counting blockers on boards you cannot open. Omitted when zero; `listRelations` names them.
   */
  blockedByCount?: number;
}

export interface Attachment {
  id: Uuid;
  fileName: string;
  contentType: string;
  byteSize: number;
  createdAt: Timestamp;
  url?: string;
}

export interface ChecklistItem {
  id: Uuid;
  checklistId: Uuid;
  /** The item's label. A checklist has a `title`; its items have `text`. */
  text: string;
  description: string | null;
  completedAt: Timestamp | null;
  assigneeId: Uuid | null;
  dueDateLocalDate: LocalDate | null;
  dueDateSlot: DueDateSlot | null;
  position: string;
  /** Set when this item owns a nested sub-checklist. */
  parentItemId?: Uuid | null;
}

export interface Checklist {
  id: Uuid;
  cardId: Uuid;
  title: string;
  position: string;
  /** A sub-checklist names the item that owns it; top-level checklists leave this null. */
  parentItemId: Uuid | null;
  items: ChecklistItem[];
}

/** A created checklist plus every sub-checklist created under its initial items. */
export interface CreatedChecklist extends Checklist {
  subChecklists: Checklist[];
}

/** A created item plus the sub-checklists created under it in the same request. */
export interface CreatedChecklistItem extends ChecklistItem {
  subChecklists: Checklist[];
}

/** Your own one-off reminder on a card. You hold at most one per card. */
export interface CardReminder {
  id: Uuid;
  cardId: Uuid;
  /** ISO instant the reminder fires at. */
  remindAt: string;
  /** When it was delivered; `null` while pending. Rescheduling clears it. */
  firedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CardReminderListItem extends CardReminder {
  card: { id: Uuid; key: string; title: string; boardId: Uuid; workspaceId: Uuid; url: string };
}

/** One row of the polled notification inbox; `summary` reads like the web inbox. */
export interface NotificationInboxItem {
  id: Uuid;
  createdAt: string;
  reason: "assigned" | "watching" | "mentioned" | "overdue" | "checklist_item_overdue" | "board_member_left" | "reminder" | "reacted" | "dependency";
  read: boolean;
  summary: string;
  action: string | null;
  /** `self` is true when the polling connection caused the notification. */
  actor: { userId: Uuid | null; name: string | null; kind: string; agentName: string | null; self: boolean } | null;
  card: { id: Uuid; key: string; title: string; url: string } | null;
  board: { id: Uuid; name: string | null } | null;
  commentExcerpt: string | null;
}

export interface NotificationInboxPage {
  items: NotificationInboxItem[];
  /** Pass back as `since` on the next poll. */
  cursor: string;
  hasMore: boolean;
}

/** Whether you watch a card, and your reminder on it. Private to the connected user. */
export interface CardFollowState {
  cardId: Uuid;
  watching: boolean;
  reminder: CardReminder | null;
}

export interface CardDetail {
  /**
   * Card-local revision as a decimal integer string. Every write to the card or one of its detail
   * rows advances it; reads never do. Compare numerically, never lexically.
   */
  revision?: string;
  card: Card;
  customFieldValues: CustomFieldValue[];
  labelIds: Uuid[];
  assigneeIds: Uuid[];
  attachments: Attachment[];
  checklists: Checklist[];
  linkedNotes: { id: Uuid; title: string }[];
  relations: CardRelation[];
  /** Open blockers on cards you cannot open: counted, never listed. */
  hiddenBlockerCount: number;
}

/**
 * How a relation reads from the card it was fetched for: `blocks` (this card blocks `card`),
 * `blocked_by` (`card` blocks this card) or `relates_to`.
 */
export type CardRelationDirection = "blocks" | "blocked_by" | "relates_to";

export interface CardRelation {
  id: Uuid;
  direction: CardRelationDirection;
  createdAt: Timestamp;
  card: {
    id: Uuid;
    organisationKey: string;
    key: string;
    title: string;
    boardId: Uuid;
    boardName: string;
    listName: string;
    completedAt: Timestamp | null;
    archivedAt: Timestamp | null;
    labels: { id: Uuid; name: string; color: ColorToken | null }[];
    assignees: { userId: Uuid; displayName: string; avatarUrl: string | null }[];
  };
}

export interface CardRelations {
  relations: CardRelation[];
  hiddenBlockerCount: number;
}

/** A card on a dependency map. Optional fields are omitted when empty, zero or null. */
export interface DependencyGraphCard {
  id: Uuid;
  workspaceId: Uuid;
  organisationKey: string;
  number: number;
  key: string;
  boardId: Uuid;
  listId: Uuid;
  title: string;
  position: string;
  /** Canonical browser link to the card. */
  url: string;
  /** True for cards the request scoped; false for cards a chain pulled in from elsewhere. */
  inScope: boolean;
  completedAt?: Timestamp;
  startDateLocalDate?: LocalDate;
  dueDateLocalDate?: LocalDate;
  dueDateSlot?: DueDateSlot;
  inProgressSince?: Timestamp;
  /**
   * Open blockers, counting blockers on boards you cannot open. Blockers counted here but missing
   * from `edges` are private to you or beyond the map's edge.
   */
  blockedByCount?: number;
  labelIds?: Uuid[];
  assigneeIds?: Uuid[];
  /** Values of the map's `customFields` only. */
  customFieldValues?: DependencyGraphFieldValue[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** A card-face field value on the dependency map; only the column that is set is present. */
export interface DependencyGraphFieldValue {
  cardId: Uuid;
  fieldId: Uuid;
  updatedAt: Timestamp;
  valueText?: string;
  /** Decimal as a string. */
  valueNumber?: string;
  valueCheckbox?: boolean;
  valueDate?: LocalDate;
  valueUrl?: string;
  valueOptionIds?: Uuid[];
  valueUserIds?: Uuid[];
}

export interface DependencyGraphEdge {
  id: Uuid;
  /** For `blocks`, the blocker. */
  sourceCardId: Uuid;
  /** For `blocks`, the blocked card. */
  targetCardId: Uuid;
  kind: "blocks" | "relates_to";
}

/**
 * Blocking chains around a scope, as you may see them. Cards on boards you cannot open are never
 * included or walked through. The lookups name what the returned cards reference.
 */
export interface DependencyGraph {
  cards: DependencyGraphCard[];
  /** Relations whose two cards are both on the map. */
  edges: DependencyGraphEdge[];
  /** `canEdit`: you may add and remove dependencies of this board's cards. False for a read-only credential. */
  boards: { id: Uuid; name: string; icon: string | null; iconColor: ColorToken | null; canEdit: boolean }[];
  lists: { id: Uuid; name: string }[];
  labels: { id: Uuid; name: string; color: ColorToken | null }[];
  people: { userId: Uuid; displayName: string; avatarUrl: string | null }[];
  /** Custom fields shown on card faces in the workspaces of cards on the map. */
  customFields: CustomField[];
  /** The walk stopped at 400 cards; the map is a partial view of the chains it reached. */
  truncated: boolean;
}

export type CommentAuthorKind = "user" | "apiKey" | "agent" | "system";

export interface Comment {
  id: Uuid;
  cardId: Uuid;
  authorId: Uuid | null;
  authorKind: CommentAuthorKind;
  apiKeyId: Uuid | null;
  apiKeyName: string | null;
  /** Set when `authorKind` is `agent`: the connected agent that wrote this for `authorId`. */
  agentName?: string | null;
  body: string;
  editedAt: Timestamp | null;
  createdAt: Timestamp;
}

/**
 * `running` / `blocked` are live; `succeeded` / `failed` / `cancelled` are terminal and immutable;
 * `stalled` is set by Kanera when a live run stops heartbeating and may still be closed.
 */
export type AgentRunStatus = "running" | "blocked" | "succeeded" | "failed" | "cancelled" | "stalled";

export type AgentRunStepStatus = "pending" | "running" | "done" | "failed" | "skipped";

/** A step in a run's plan. Kanera stamps the id and attempt times; a retried step has more than one attempt. */
export interface AgentRunStep {
  id: Uuid;
  title: string;
  status: AgentRunStepStatus;
  /** The subagent doing this step. It belongs to the nearest earlier step without an agent. */
  agent: string | null;
  detail: string | null;
  attempts: { startedAt: Timestamp; endedAt: Timestamp | null; status: Exclude<AgentRunStepStatus, "pending"> }[];
}

/** A milestone note a run reported while it was working. */
export interface AgentRunUpdate {
  id: Uuid;
  summary: string;
  /** The run's status when it sent this note. */
  status: AgentRunStatus;
  stepId: Uuid | null;
  createdAt: Timestamp;
}

/** One agent's work session on a card. Shows an "agent working" chip on the card while live. */
export interface AgentRun {
  id: Uuid;
  workspaceId: Uuid;
  boardId: Uuid;
  cardId: Uuid;
  /** The person the agent acts for. */
  userId: Uuid;
  agentGrantId: Uuid | null;
  agentName: string;
  status: AgentRunStatus;
  title: string;
  /** Latest milestone note, or the outcome once the run has ended. */
  summary: string | null;
  /** What the agent is doing right now. Never kept as history. */
  now: string | null;
  steps: AgentRunStep[];
  externalUrl: string | null;
  startedAt: Timestamp;
  heartbeatAt: Timestamp;
  endedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type NoteScope = "personal" | "team";

export interface Note {
  id: Uuid;
  workspaceId: Uuid | null;
  boardId: Uuid | null;
  parentNoteId: Uuid | null;
  scope: NoteScope;
  ownerId: Uuid | null;
  title: string;
  icon: string | null;
  color: ColorToken | null;
  position: string;
  lastEditedById: Uuid | null;
  lastEditedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface NoteDetail extends Note {
  /** Markdown body. Omitted from list responses, which return navigation metadata only. */
  content: string;
}

export interface ActivityEvent {
  id: Uuid;
  type: string;
  cardId: Uuid | null;
  boardId: Uuid | null;
  actorId: Uuid | null;
  actorKind: string;
  data: unknown;
  createdAt: Timestamp;
}

export interface PriorityContext {
  boardName: string;
  boardIcon: string | null;
  boardIconColor: ColorToken | null;
  listName: string;
  listIcon: string | null;
  listColor: ColorToken | null;
  workspaceName: string;
  labels: { id: Uuid; name: string; color: ColorToken | null }[];
}

export interface PriorityEntry {
  /** The queue-entry id. This is the handle for move and remove, and the anchor for add. */
  id: Uuid;
  position: string;
  /**
   * 1-based over the *target's* live queue, not the viewer's. A manager who can see 3 of 5 entries
   * reads 1, 2, 5 — so that the manager and the assignee say the same number about the same card.
   */
  rank: number;
  /** Null when the entry is in the queue but its card is not visible to this credential. */
  card: Card | null;
  /** Board, list, and workspace names, redacted alongside `card`. */
  context: PriorityContext | null;
}

export interface PriorityQueue {
  targetUserId: Uuid;
  items: PriorityEntry[];
  /** Live queue length before `limit` was applied. */
  totalCount: number;
  /** Entries whose card is hidden from this credential. Only ever non-zero for managers. */
  hiddenCount: number;
  canReorder: boolean;
  reorderableWorkspaceIds: Uuid[];
}

export interface PriorityTarget {
  userId: Uuid;
  displayName: string;
  email: string;
  /** True for the credential's own queue, which needs no admin authority. */
  self: boolean;
  workspaceIds: Uuid[];
  queueSize: number;
}

/** Anchors in a priority queue are bare entry ids: the lane holds exactly one kind of thing. */
export interface PriorityAnchor {
  side: "before" | "after";
  /** A queue-entry id, or null for that edge of the queue. */
  id: Uuid | null;
}

/** The result of a bulk card mutation. `skippedCardIds` names cards the change did not apply to. */
export interface BulkCardResult {
  updated: number;
  cards: Card[];
  skippedCardIds: Uuid[];
}

/** Bulk archive counts under `archived`, not `updated`. */
export interface BulkArchiveResult {
  archived: number;
  cards: Card[];
  skippedCardIds: Uuid[];
}

/** A page whose continuation token is opaque and must be passed back unchanged. */
export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** Before/after anchors. A null id means the edge of the list. */
export interface PositionAnchor {
  side: "before" | "after";
  /**
   * Anchor id, or null for an edge. The edge follows `side` and it is the inverse of the intuitive
   * reading: `{ side: "after", id: null }` is the TOP, `{ side: "before", id: null }` is the BOTTOM.
   */
  id: Uuid | null;
}

/** A card or separator in a board list's shared ordering lane. */
export interface LaneItemReference {
  type: "card" | "separator";
  id: Uuid;
}

/** Before/after anchor in a mixed card-and-separator lane. */
export interface LanePositionAnchor {
  side: "before" | "after";
  /**
   * Card or separator to anchor against, or null for an edge. As with {@link PositionAnchor}, a
   * null item means the TOP for `side: "after"` and the BOTTOM for `side: "before"`.
   */
  item: LaneItemReference | null;
}

export interface WorkScope {
  allAccessible?: boolean;
  organisationIds?: Uuid[];
  workspaceIds?: Uuid[];
  boardIds?: Uuid[];
}

export interface WorkFilters {
  q?: string;
  assigneeIds?: Uuid[];
  listIds?: Uuid[];
  labelIds?: Uuid[];
  completion?: "activeAndRecentlyCompleted" | "active" | "completed" | "all";
  unassignedOnly?: boolean;
  inactiveOnly?: boolean;
  /** Only open cards in In progress lists (each carries `inProgressSince`). */
  inProgressOnly?: boolean;
  /** Open cards whose current in-progress stint has passed the workspace alert. */
  inProgressTooLongOnly?: boolean;
  /** Only open cards with at least one open blocker (`blockedByCount` > 0). */
  blockedOnly?: boolean;
  /** Only cards with an active repeat rule. */
  repeatingOnly?: boolean;
  /** Only open cards with a visible open blocker that is overdue or due after them. */
  atRiskOnly?: boolean;
  dueFrom?: LocalDate | null;
  dueTo?: LocalDate | null;
  overdueOnly?: boolean;
  overdueChecklistOnly?: boolean;
  archived?: boolean;
  completedFrom?: Timestamp | null;
  completedTo?: Timestamp | null;
}

export type WorkSort =
  | "dueAsc" | "dueDesc" | "titleAsc" | "titleDesc"
  | "createdAsc" | "createdDesc" | "updatedAsc" | "updatedDesc"
  /** By time-in-progress start: `inProgressAsc` is longest in progress first; others sort last. */
  | "inProgressAsc" | "inProgressDesc";

/** Name maps so a caller can render board/list/label/person names without extra lookups. */
export interface WorkSources {
  boards: { id: Uuid; name: string; url: string; workspaceId: Uuid; workspaceName: string; organisationId: Uuid; organisationName: string }[];
  lists: { id: Uuid; workspaceId: Uuid; name: string; inProgress: boolean }[];
  labels: { id: Uuid; workspaceId: Uuid; name: string }[];
  people: { id: Uuid; displayName: string }[];
}

export interface WorkCardsResult {
  cards: Card[];
  checklistItems: { itemId: Uuid; boardId: Uuid; listId: Uuid; assigneeId: Uuid; url: string }[];
  totals: { cards: number; overdue: number; dueSoon: number; completed: number; checklistItems: number; overdueChecklistItems: number };
  sources: WorkSources;
  nextCursor: string | null;
}

/** An open blocker planned to finish on or after the dependent card's planned start. */
export interface ScheduleConflict {
  kind: "blockerFinishesAfterStart";
  edgeId: Uuid;
  blockerId: Uuid;
  /** Working days (Mon–Fri) the card would have to move right for the blocker to finish first. */
  days: number;
}

/** One open card in a schedule, with the engine's verdict beside the dates the card itself holds. */
export interface ScheduleCard {
  id: Uuid;
  key: string;
  title: string;
  url: string;
  boardId: Uuid;
  listId: Uuid;
  labelIds: Uuid[];
  assigneeIds: Uuid[];
  /** The planned bar; null when the card has neither a start nor a due date. */
  plannedStart: LocalDate | null;
  plannedEnd: LocalDate | null;
  /** Working days (Mon–Fri) the bar covers, inclusive; a point is one day. */
  durationDays: number;
  earliestStart: LocalDate | null;
  earliestFinish: LocalDate | null;
  latestStart: LocalDate | null;
  latestFinish: LocalDate | null;
  /** Working days this card can slip without delaying the end of its chain; null when unanchored. */
  slackDays: number | null;
  /** On the critical path: chained to at least one other open card and without slack. */
  critical: boolean;
  conflicts: ScheduleConflict[];
  blockerIds: Uuid[];
  dependentIds: Uuid[];
}

export interface ScheduleSummary {
  /** Open cards with at least one date. */
  scheduledCount: number;
  /** Open cards with neither date; listed but taking no part in the schedule. */
  unscheduledCount: number;
  conflictCount: number;
  criticalCount: number;
  range: { start: LocalDate; end: LocalDate } | null;
  /** When the critical chain is expected to finish; null with no dated cards. */
  projectedFinish: LocalDate | null;
  /** The latest due date among the open dated cards: what the plan promised. */
  latestDue: LocalDate | null;
  /** Working days `projectedFinish` lands after `latestDue`; 0 when the plan still holds. */
  slipDays: number;
}

/**
 * The Timeline view's schedule for a board or workspace, from the same critical-path engine, so an
 * integration and the person looking at the chart never disagree about slack or the critical path.
 */
export interface Schedule {
  cards: ScheduleCard[];
  /** `blocks` edges between two cards in `cards`. */
  edges: { id: Uuid; sourceCardId: Uuid; targetCardId: Uuid }[];
  criticalEdgeIds: Uuid[];
  summary: ScheduleSummary;
  boards: { id: Uuid; name: string; icon: string | null; iconColor: ColorToken | null }[];
  lists: { id: Uuid; name: string }[];
  labels: { id: Uuid; name: string; color: ColorToken | null }[];
  people: { userId: Uuid; displayName: string; avatarUrl: string | null }[];
  /** Reserved for partial responses; complete schedules currently return false. */
  truncated: boolean;
}

/** Schedule health for one board inside a portfolio rollup. */
export interface ScheduleHealth {
  conflictCount: number;
  criticalCount: number;
  projectedFinish: LocalDate | null;
  latestDue: LocalDate | null;
  slipDays: number;
}

export interface ScheduleAttentionCard {
  id: Uuid;
  key: string;
  title: string;
  url: string;
  boardId: Uuid;
  boardName: string;
  listId: Uuid;
  plannedStart: LocalDate | null;
  plannedEnd: LocalDate | null;
  slackDays: number | null;
  critical: boolean;
  conflicts: { blockerId: Uuid; blockerKey: string; blockerTitle: string; days: number }[];
}

/** The credential owner's own open cards that the schedule engine flags, for a morning briefing. */
/** An open card whose planned start has passed but that has never been in progress. */
export interface LateStartCard {
  id: Uuid;
  key: string;
  title: string;
  url: string;
  boardId: Uuid;
  boardName: string;
  listId: Uuid;
  startDate: string;
  dueDate: string | null;
}

export interface ScheduleAttention {
  /** Cards with at least one conflict, soonest planned start first. */
  conflicts: ScheduleAttentionCard[];
  /** Critical-path cards without a conflict, soonest planned end first. */
  critical: ScheduleAttentionCard[];
  /**
   * Cards past their planned start that never went in progress, earliest start first. Only where the
   * workspace tracks time in progress and has an in-progress list; overdue cards are left out.
   */
  lateToStart: LateStartCard[];
  /** Reserved for incomplete evaluations; section limits do not truncate the underlying schedule. */
  truncated: boolean;
}

export type SearchResultType = "card" | "comment" | "note" | "attachment";

export interface SearchResult {
  id: Uuid;
  type: SearchResultType;
  workspaceId: Uuid;
  workspaceName: string;
  boardId: Uuid | null;
  boardName: string | null;
  url: string;
  matchContext: string;
  cardKey?: string;
  cardTitle?: string;
  listName?: string;
}

/**
 * The body Kanera POSTs to a webhook endpoint. `data` varies by `type`; narrow it on `type`
 * before use.
 */
export interface WebhookPayload {
  id: string;
  type: string;
  workspaceId: Uuid;
  boardId?: Uuid;
  cardId?: Uuid;
  occurredAt: Timestamp;
  data: unknown;
}
