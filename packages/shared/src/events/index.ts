import type { Accent, Theme } from "../appearance.js";
import type { BoardMirrorRow } from "../dto/board-mirrors.js";
import type { WireCardReminder } from "../dto/card-follow.js";
import type { WorkPriorityQueueSnapshot } from "../dto/card-priorities.js";
import type { CardAttachmentRow } from "../dto/card-attachments.js";
import type { ScheduleTransition } from "../dto/schedule.js";
import type { WorkspaceFeatures } from "../lib/workspace-features.js";
import type { NoteAttachmentRow } from "../dto/note-attachments.js";
import type {
  CommentReactionSummary,
  ReactionType,
  ReactionUserSummary,
} from "../dto/comment-reactions.js";
import type { ActivityFeedEvent, CardFeedItem, CommentRow } from "../dto/comments.js";
import type { NotificationRow } from "../dto/notifications.js";
import type {
  AgentRun,
  Board,
  BoardGroup,
  BoardMember,
  Automation,
  AutomationAction,
  AutomationRunStats,
  GlobalWorkSeparator,
  Card,
  CardChecklist,
  CardChecklistItem,
  CardDueDateSlot,
  BoardSeparator,
  ChecklistTemplate,
  ChecklistTemplateItem,
  CardCustomFieldValue,
  CardLabel,
  ClientRole,
  Comment,
  CustomField,
  CustomFieldOption,
  List,
  Note,
  NoteScope,
  ScratchpadNote,
  Workspace,
  WorkspaceMember,
  StandaloneBoardGroup,
} from "../schema/index.js";
import type { LinkedInternalSummary } from "../dto/internal-links.js";
import type { CardRelationSummary } from "../dto/card-relations.js";

export type { ActivityFeedEvent, CardAttachmentRow, CardFeedItem, CommentRow, NoteAttachmentRow };

export type WireList = Omit<List, "position"> & { position: string };
export type WireBoardSeparator = Omit<BoardSeparator, "position"> & { position: string };
export type WireGlobalWorkSeparator = Omit<GlobalWorkSeparator, "position"> & { position: string };
export type WireSeparator = WireBoardSeparator | WireGlobalWorkSeparator;
// clientToken is an internal request-deduplication key, not card data for API or realtime clients.
// `listEnteredAt` is trigger bookkeeping for time in progress (see the card schema), not a client field.
export type WireCard = Omit<Card, "position" | "searchVector" | "clientToken" | "listEnteredAt" | "detailRevision"> & { position: string; url?: string };
/**
 * A card's time-in-progress clock, owned by the `card_track_in_progress` trigger: the running
 * stint's start (null outside progress) and the tracked working seconds banked from finished stints
 * (leaving progress banks the stint that just ended; see `@kanera/shared/time-in-progress`). Moves
 * report it whole.
 */
export type InProgressClock = Pick<WireCard, "inProgressSince" | "inProgressSeconds">;

export function inProgressClockOf(card: InProgressClock): InProgressClock {
  return { inProgressSince: card.inProgressSince, inProgressSeconds: card.inProgressSeconds };
}

export type WireCardChecklistItem = Omit<CardChecklistItem, "position"> & { position: string };
export type WireCardChecklist = Omit<CardChecklist, "position" | "parentItemId"> & {
  position: string;
  parentItemId: string | null;
  items: WireCardChecklistItem[];
};
// Realtime card create/update events use this compact form. Most card events carry repeated
// nullable fields, and the derived `url` is not used by socket consumers, so dropping defaults
// keeps the outbox and websocket frames smaller while clients restore the full object shape.
export type CompactWireCard = Pick<
  WireCard,
  "id" | "workspaceId" | "organisationKey" | "number" | "key" | "listId" | "boardId" | "title" | "position" | "createdById" | "createdAt" | "updatedAt"
> &
  Partial<Omit<WireCard, "id" | "workspaceId" | "organisationKey" | "number" | "key" | "listId" | "boardId" | "title" | "position" | "createdById" | "createdAt" | "updatedAt" | "url">>;

export function compactWireCard(card: WireCard | CompactWireCard): CompactWireCard {
  const out: CompactWireCard = {
    id: card.id,
    workspaceId: card.workspaceId,
    organisationKey: card.organisationKey,
    number: card.number,
    key: card.key,
    listId: card.listId,
    boardId: card.boardId,
    title: card.title,
    position: card.position,
    createdById: card.createdById,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
  if (card.description != null) out.description = card.description;
  if (card.dueDateLocalDate != null) out.dueDateLocalDate = card.dueDateLocalDate;
  if (card.dueDateSlot != null) out.dueDateSlot = card.dueDateSlot;
  if (card.dueDateTimezone != null) out.dueDateTimezone = card.dueDateTimezone;
  if (card.startDateLocalDate != null) out.startDateLocalDate = card.startDateLocalDate;
  if (card.completedAt != null) out.completedAt = card.completedAt;
  if (card.archivedAt != null) out.archivedAt = card.archivedAt;
  if (card.coverAttachmentId != null) out.coverAttachmentId = card.coverAttachmentId;
  if (card.inProgressSince != null) out.inProgressSince = card.inProgressSince;
  if (card.inProgressSeconds) out.inProgressSeconds = card.inProgressSeconds;
  if (card.recurrence != null) out.recurrence = card.recurrence;
  return out;
}

export function expandWireCard(card: CompactWireCard): WireCard {
  return {
    id: card.id,
    workspaceId: card.workspaceId,
    organisationKey: card.organisationKey,
    number: card.number,
    key: card.key,
    listId: card.listId,
    boardId: card.boardId,
    title: card.title,
    description: card.description ?? null,
    position: card.position,
    dueDateLocalDate: card.dueDateLocalDate ?? null,
    dueDateSlot: card.dueDateSlot ?? null,
    dueDateTimezone: card.dueDateTimezone ?? null,
    startDateLocalDate: card.startDateLocalDate ?? null,
    completedAt: card.completedAt ?? null,
    archivedAt: card.archivedAt ?? null,
    createdById: card.createdById,
    coverAttachmentId: card.coverAttachmentId ?? null,
    inProgressSince: card.inProgressSince ?? null,
    inProgressSeconds: card.inProgressSeconds ?? 0,
    recurrence: card.recurrence ?? null,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
}
export type WireCardSummary = Pick<
  WireCard,
  | "id"
  | "workspaceId"
  | "organisationKey"
  | "number"
  | "key"
  | "listId"
  | "boardId"
  | "title"
  | "position"
  | "dueDateLocalDate"
  | "dueDateSlot"
  | "dueDateTimezone"
  | "startDateLocalDate"
  | "completedAt"
  | "archivedAt"
  | "coverAttachmentId"
  | "inProgressSince"
  | "inProgressSeconds"
  | "recurrence"
  | "createdAt"
  | "updatedAt"
> & {
  hasDescription: boolean;
  commentCount: number;
  attachmentCount: number;
  checklistDoneCount: number;
  checklistTotalCount: number;
  /**
   * Open (not completed, not archived) cards that block this one, counting blockers on boards the
   * viewer cannot open. The count is viewer-independent, so it can ride board-room events; titles of
   * hidden blockers never do.
   */
  blockedByCount: number;
  coverUrl: string | null;
  coverImageWidth: number | null;
  coverImageHeight: number | null;
  coverImageColor: string | null;
  labelIds: string[];
  assigneeIds: string[];
  customFieldValues: CardCustomFieldValue[];
};
// A single custom-field value carries one populated `value*` field and leaves the other six
// null. On a board with custom fields those nested nulls are the largest remaining slice of the
// open payload, so the wire form drops any null value field; the client restores them on decode.
export type CompactCardCustomFieldValue = Pick<CardCustomFieldValue, "cardId" | "fieldId" | "updatedAt"> &
  Partial<CardCustomFieldValue>;

export function compactCardCustomFieldValue(value: CompactCardCustomFieldValue): CompactCardCustomFieldValue {
  const out: CompactCardCustomFieldValue = {
    cardId: value.cardId,
    fieldId: value.fieldId,
    updatedAt: value.updatedAt,
  };
  // SQL board-open projections may already omit nulls. Accept both forms without restoring
  // defaults, while retaining false, zero, empty strings and empty arrays as meaningful values.
  if (value.valueText != null) out.valueText = value.valueText;
  if (value.valueNumber != null) out.valueNumber = value.valueNumber;
  if (value.valueCheckbox != null) out.valueCheckbox = value.valueCheckbox;
  if (value.valueDate != null) out.valueDate = value.valueDate;
  if (value.valueUrl != null) out.valueUrl = value.valueUrl;
  if (value.valueOptionIds != null) out.valueOptionIds = value.valueOptionIds;
  if (value.valueUserIds != null) out.valueUserIds = value.valueUserIds;
  return out;
}

export function expandCardCustomFieldValue(value: CompactCardCustomFieldValue): CardCustomFieldValue {
  return {
    cardId: value.cardId,
    fieldId: value.fieldId,
    updatedAt: value.updatedAt,
    valueText: value.valueText ?? null,
    valueNumber: value.valueNumber ?? null,
    valueCheckbox: value.valueCheckbox ?? null,
    valueDate: value.valueDate ?? null,
    valueUrl: value.valueUrl ?? null,
    valueOptionIds: value.valueOptionIds ?? null,
    valueUserIds: value.valueUserIds ?? null,
  };
}

// Wire-compacted form of a card summary: only fields that differ from their default are
// present. The board-open payload uses this to shrink large boards (3000+ cards) — repeated
// nulls, empty arrays, and zero counts dominate the raw JSON and its parse cost. Always-present
// identity/ordering fields stay required; everything else is optional and restored on decode.
export type CompactCardSummary = Pick<
  WireCardSummary,
  "id" | "workspaceId" | "organisationKey" | "number" | "key" | "listId" | "boardId" | "title" | "position" | "createdAt" | "updatedAt"
> &
  Partial<Omit<WireCardSummary, "customFieldValues">> & { customFieldValues?: CompactCardCustomFieldValue[] };

export function compactCardSummary(
  card: Omit<WireCardSummary, "customFieldValues"> & { customFieldValues: CompactCardCustomFieldValue[] },
): CompactCardSummary {
  const out: CompactCardSummary = {
    id: card.id,
    workspaceId: card.workspaceId,
    organisationKey: card.organisationKey,
    number: card.number,
    key: card.key,
    listId: card.listId,
    boardId: card.boardId,
    title: card.title,
    position: card.position,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
  };
  if (card.dueDateLocalDate !== null) out.dueDateLocalDate = card.dueDateLocalDate;
  if (card.dueDateSlot !== null) out.dueDateSlot = card.dueDateSlot;
  if (card.dueDateTimezone !== null) out.dueDateTimezone = card.dueDateTimezone;
  if (card.startDateLocalDate !== null) out.startDateLocalDate = card.startDateLocalDate;
  if (card.completedAt !== null) out.completedAt = card.completedAt;
  if (card.archivedAt !== null) out.archivedAt = card.archivedAt;
  if (card.coverAttachmentId !== null) out.coverAttachmentId = card.coverAttachmentId;
  if (card.inProgressSince !== null) out.inProgressSince = card.inProgressSince;
  if (card.inProgressSeconds) out.inProgressSeconds = card.inProgressSeconds;
  if (card.recurrence != null) out.recurrence = card.recurrence;
  if (card.coverUrl !== null) out.coverUrl = card.coverUrl;
  if (card.coverImageWidth !== null) out.coverImageWidth = card.coverImageWidth;
  if (card.coverImageHeight !== null) out.coverImageHeight = card.coverImageHeight;
  if (card.coverImageColor !== null) out.coverImageColor = card.coverImageColor;
  if (card.hasDescription) out.hasDescription = true;
  if (card.commentCount) out.commentCount = card.commentCount;
  if (card.attachmentCount) out.attachmentCount = card.attachmentCount;
  if (card.checklistDoneCount) out.checklistDoneCount = card.checklistDoneCount;
  if (card.checklistTotalCount) out.checklistTotalCount = card.checklistTotalCount;
  if (card.blockedByCount) out.blockedByCount = card.blockedByCount;
  if (card.labelIds.length) out.labelIds = card.labelIds;
  if (card.assigneeIds.length) out.assigneeIds = card.assigneeIds;
  if (card.customFieldValues.length) out.customFieldValues = card.customFieldValues.map(compactCardCustomFieldValue);
  return out;
}

export function expandCardSummary(card: CompactCardSummary): WireCardSummary {
  return {
    id: card.id,
    workspaceId: card.workspaceId,
    organisationKey: card.organisationKey,
    number: card.number,
    key: card.key,
    listId: card.listId,
    boardId: card.boardId,
    title: card.title,
    position: card.position,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    dueDateLocalDate: card.dueDateLocalDate ?? null,
    dueDateSlot: card.dueDateSlot ?? null,
    dueDateTimezone: card.dueDateTimezone ?? null,
    startDateLocalDate: card.startDateLocalDate ?? null,
    completedAt: card.completedAt ?? null,
    archivedAt: card.archivedAt ?? null,
    coverAttachmentId: card.coverAttachmentId ?? null,
    inProgressSince: card.inProgressSince ?? null,
    inProgressSeconds: card.inProgressSeconds ?? 0,
    recurrence: card.recurrence ?? null,
    coverUrl: card.coverUrl ?? null,
    coverImageWidth: card.coverImageWidth ?? null,
    coverImageHeight: card.coverImageHeight ?? null,
    coverImageColor: card.coverImageColor ?? null,
    hasDescription: card.hasDescription ?? false,
    commentCount: card.commentCount ?? 0,
    attachmentCount: card.attachmentCount ?? 0,
    checklistDoneCount: card.checklistDoneCount ?? 0,
    checklistTotalCount: card.checklistTotalCount ?? 0,
    blockedByCount: card.blockedByCount ?? 0,
    labelIds: card.labelIds ?? [],
    assigneeIds: card.assigneeIds ?? [],
    customFieldValues: (card.customFieldValues ?? []).map(expandCardCustomFieldValue),
  };
}

export interface WireCardDetail {
  /** Card-local committed detail/feed revision. Reads never advance it. Decimal integer. */
  revision?: string;
  card: WireCard;
  customFieldValues: CardCustomFieldValue[];
  labelIds: string[];
  assigneeIds: string[];
  attachments: CardAttachmentRow[];
  checklists: WireCardChecklist[];
  appliedChecklistTemplateIds: string[];
  linkedNotes: LinkedInternalSummary[];
  relations: CardRelationSummary[];
  hiddenBlockerCount: number;
}
// agentGrantId is an internal audit link; clients only need agentName to label agent-written comments.
export type WireComment = Omit<Comment, "searchVector" | "agentGrantId"> & {
  authorName: string;
  authorAvatarUrl: string | null;
  reactions: CommentReactionSummary[];
  mirrorId?: string | null;
};
export type WireBoard = Omit<Board, "position"> & { position: string };
export type WireBoardGroup = Omit<BoardGroup, "position"> & { position: string };
export type WireStandaloneBoardGroup = StandaloneBoardGroup;
export type WireBoardMember = BoardMember;
export type WireWorkspace = Omit<Workspace, "lastCardNumber">;
export type WireWorkspaceMember = WorkspaceMember & {
  email?: string;
  displayName?: string;
  avatarUrl?: string | null;
  lastOnlineAt?: string | Date | null;
};
export type WireCustomFieldOption = Omit<CustomFieldOption, "position"> & { position: string };
// Select options travel embedded on the field; other field types carry an empty array.
export type WireCustomField = Omit<CustomField, "position"> & {
  position: string;
  options: WireCustomFieldOption[];
};
export type WireChecklistTemplateItem = Omit<ChecklistTemplateItem, "position"> & { position: string };
export type WireChecklistTemplate = Omit<ChecklistTemplate, "position"> & {
  position: string;
  items: WireChecklistTemplateItem[];
};
export type WireAutomationAction = Omit<AutomationAction, "position"> & { position: string };
// Lifetime run counters from automation_run_stats. The engine has always written these; exposing
// them here is what lets the settings UI say whether a rule has ever actually fired and surface the
// last failure, instead of a silently-broken rule looking identical to a working one.
export type WireAutomationRunStats = Pick<
  AutomationRunStats,
  "runCount" | "effectfulRunCount" | "noopRunCount" | "failedRunCount" | "lastRunAt" | "lastEffectfulRunAt" | "lastFailedRunAt" | "lastFailureMessage"
>;
export type WireAutomation = Omit<Automation, "position"> & {
  position: string;
  actions: WireAutomationAction[];
  // Null until the rule runs for the first time — no stats row exists before then.
  runStats: WireAutomationRunStats | null;
};
export type WireCardLabel = Omit<CardLabel, "position"> & { position: string };
export type WireNote = Omit<Note, "position" | "searchVector"> & {
  position: string;
  lastEditedByName: string;
  lastEditedByAvatarUrl: string | null;
};
/** Position is `numeric(20,10)`, which Drizzle surfaces as a string; the wire type keeps that. */
export type WireScratchpadNote = Omit<ScratchpadNote, "position"> & {
  position: string;
};
export interface WireNoteLock {
  noteId: string;
  editingUserId: string;
  editingUserName: string;
  editingUserAvatarUrl: string | null;
  editingExpiresAt: string;
}
/**
 * One agent's in-flight (or finished) work session on a card. Full entity on every event so a
 * board can render the "agent working" chip from the payload alone, without a detail fetch.
 */
export type WireAgentRun = AgentRun;
export interface WireBoardMemberUser {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  // Board events carry editor/observer roles, while workspace-derived rosters carry admin/member
  // roles. `source` disambiguates which applies.
  role: "admin" | "member" | "editor" | "observer";
  source: "board" | "workspace";
  // True when this is a workspace admin's pinned board row (non-removable/non-editable in the UI).
  pinned?: boolean;
  // Read-only visibility hint for member rosters. Roles still govern mutation rights.
  assignedItemsOnly?: boolean;
  // Server-derived against the board owner's organisation. Home clientId is identity metadata and
  // cannot determine guest status once a person belongs to more than one organisation.
  isOrganisationMember?: boolean;
  clientId?: string;
}

// A checklist item assigned to a user, surfaced as a first-class personal work item.
// Checklist items have no standalone route, so consumers deep-link to the parent card.
export interface WireChecklistAssignment {
  itemId: string;
  text: string;
  cardId: string;
  cardTitle: string;
  cardWorkspaceId: string;
  organisationKey: string;
  cardNumber: number;
  cardKey: string;
  checklistId: string;
  // listId lets consumers resolve the card's list (icon/color/name) from their own list set.
  listId: string;
  boardId: string;
  boardName: string;
  boardIcon: string | null;
  assigneeId: string;
  dueDateLocalDate: string | null;
  dueDateSlot: CardDueDateSlot | null;
  dueDateTimezone: string | null;
}

/**
 * Board events about one card carry that card's committed detail revision, read after the write
 * commits (see cardDetailRevisionForEvent on the server). An open drawer compares it with the
 * revision of a detail response in flight: an event at or below the response is already in it, a
 * newer one is replayed on top. Absent on older servers and when the lookup fails; the client then
 * replays conservatively.
 */
export type Stamped<P> = P & { detailRevision?: string };
/** A rebalance touches many cards, each with its own counter, so the stamp is keyed by card. */
export type StampedPerCard<P> = P & { detailRevisions?: Record<string, string> };

export interface ServerToClientEvents {
  "list:created": (payload: { workspaceId: string; list: WireList }) => void;
  "list:updated": (payload: { workspaceId: string; list: WireList }) => void;
  "list:moved": (payload: {
    workspaceId: string;
    listId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "list:rebalanced": (payload: {
    workspaceId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "list:deleted": (payload: { workspaceId: string; listId: string }) => void;

  "customField:created": (payload: { workspaceId: string; customField: WireCustomField }) => void;
  "customField:updated": (payload: { workspaceId: string; customField: WireCustomField }) => void;
  "customField:moved": (payload: {
    workspaceId: string;
    fieldId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "customField:rebalanced": (payload: {
    workspaceId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "customField:deleted": (payload: { workspaceId: string; fieldId: string }) => void;

  "customFieldOption:created": (payload: {
    workspaceId: string;
    fieldId: string;
    option: WireCustomFieldOption;
  }) => void;
  "customFieldOption:updated": (payload: {
    workspaceId: string;
    fieldId: string;
    option: WireCustomFieldOption;
  }) => void;
  "customFieldOption:moved": (payload: {
    workspaceId: string;
    fieldId: string;
    optionId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "customFieldOption:rebalanced": (payload: {
    workspaceId: string;
    fieldId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "customFieldOption:deleted": (payload: { workspaceId: string; fieldId: string; optionId: string }) => void;

  "checklistTemplate:created": (payload: { workspaceId: string; template: WireChecklistTemplate }) => void;
  "checklistTemplate:updated": (payload: { workspaceId: string; template: WireChecklistTemplate }) => void;
  "checklistTemplate:moved": (payload: {
    workspaceId: string;
    templateId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "checklistTemplate:rebalanced": (payload: {
    workspaceId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "checklistTemplate:deleted": (payload: { workspaceId: string; templateId: string }) => void;

  "automation:created": (payload: { workspaceId: string; automation: WireAutomation }) => void;
  "automation:updated": (payload: { workspaceId: string; automation: WireAutomation }) => void;
  "automation:moved": (payload: {
    workspaceId: string;
    automationId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "automation:rebalanced": (payload: {
    workspaceId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "automation:deleted": (payload: { workspaceId: string; automationId: string }) => void;
  // Emitted by the call_webhook automation action. It rides the board outbox like every other
  // event so the durable delivery pipeline (retries, delivery log) handles it; the webhook enqueue
  // step delivers it to `endpointId` only, ignoring that endpoint's eventTypes filter. Web clients
  // receive and ignore it.
  "automation:webhook:called": (payload: Stamped<{
    boardId: string;
    cardId: string;
    automationId: string;
    endpointId: string;
    card: WireCard;
    list: { id: string; name: string } | null;
  }>) => void;

  // `blockedByCount` rides along when the card already exists elsewhere and arrives on this board
  // (move to board): a brand-new card has no blockers, but a moved one keeps its Blocked chip.
  "card:created": (payload: Stamped<{ boardId: string; card: CompactWireCard; blockedByCount?: number }>) => void;
  // `blockedByCount` is present only when the emit knows the card's open-blocker count changed (a
  // relation was added or removed, or one of its blockers was completed, reopened, archived or
  // deleted). Absent means unchanged: the card row itself does not carry the count.
  // dependencyTransition marks an actual zero/open-blocker boundary, captured with the mutation.
  // Count refreshes omit it; MCP uses it to identify card.blocked/card.unblocked occurrences.
  // scheduleTransition marks a boundary the schedule engine found when a board was rechecked (see
  // apps/api/src/lib/schedule-events.ts); like dependencyTransition it is written for integrations
  // only and is what MCP turns into the schedule.* occurrences. Browsers ignore it.
  "card:updated": (payload: Stamped<{ boardId: string; card: CompactWireCard; blockedByCount?: number; dependencyTransition?: "blocked" | "unblocked"; scheduleTransition?: ScheduleTransition }>) => void;
  "card:moved": (payload: Stamped<{
    boardId: string;
    cardId: string;
    fromListId: string;
    toListId: string;
    position: string;
    prevPosition: string;
    // The card's persisted time-in-progress clock after this move (set by the database trigger;
    // see `InProgressClock`). Clients take it as-is rather than deriving it, so every client and the
    // REST API agree regardless of client clocks or delivery delay.
  } & InProgressClock>) => void;
  "card:rebalanced": (payload: StampedPerCard<{
    boardId: string;
    listId: string;
    positions: { id: string; position: string }[];
  }>) => void;
  "card:deleted": (payload: Stamped<{ boardId: string; cardId: string }>) => void;
  "separator:created": (payload: { boardId: string; separator: WireSeparator }) => void;
  "separator:updated": (payload: { boardId: string; separator: WireSeparator }) => void;
  "separator:moved": (payload: {
    boardId: string;
    separatorId: string;
    fromListId: string;
    toListId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "separator:rebalanced": (payload: {
    boardId: string;
    listId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "separator:deleted": (payload: { boardId: string; separatorId: string }) => void;
  "globalWorkSeparator:created": (payload: { workspaceId: string; targetUserId: string; separator: WireGlobalWorkSeparator }) => void;
  "globalWorkSeparator:updated": (payload: { workspaceId: string; targetUserId: string; separator: WireGlobalWorkSeparator }) => void;
  "globalWorkSeparator:moved": (payload: {
    workspaceId: string;
    targetUserId: string;
    separatorId: string;
    fromListId: string;
    toListId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "globalWorkSeparator:deleted": (payload: { workspaceId: string; targetUserId: string; separatorId: string }) => void;
  /**
   * One person's priority queue changed — refetch it under your own credentials.
   *
   * A deliberate exception to "payloads carry full entities, not diffs". That rule keeps optimistic
   * board stores convergent; it does not fit a confidentiality-filtered personal projection. The
   * queue spans workspaces and its audience is deliberately over-broad (every workspace admin,
   * whether or not they are looking at this person), so a single content payload broadcast to that
   * mixed audience would leak card identity across a tenancy boundary. Per-recipient redaction is
   * possible but is a bespoke fanout whose bugs are silent leaks — and it cannot be done at all for
   * another user, because the server holds no AuthClaims for them.
   *
   * That reasoning holds for every recipient *except the target*, who by construction sees their own
   * whole queue; they additionally receive `cardPriority:queueChanged` with the content. This ping
   * still goes to the target too, so a client can converge on it alone.
   *
   * There is deliberately no `cardPriority:moved` / `:rebalanced` pair, so the
   * rebalance-before-move ordering rule is vacuous here: a rebalance is just different positions
   * behind the same invalidation. That removes a class of ordering bug rather than obeying a rule
   * about it.
   */
  // Only the target receives snapshotAt, correlating this ping with their full snapshot. Its
  // absence preserves the refetch fallback for older servers or failed snapshot construction.
  "cardPriority:invalidated": (payload: { targetUserId: string; snapshotAt?: string }) => void;
  /**
   * Your own priority queue, in full, after it changed. Sent only to `targetUserId`.
   *
   * Accompanies — never replaces — `cardPriority:invalidated`: the ping keeps its exact audience and
   * remains the convergence path for managers and for any client that has not adopted this event, so
   * a partially deployed frontend degrades to refetching rather than to stale ranks.
   */
  "cardPriority:queueChanged": (payload: WorkPriorityQueueSnapshot) => void;
  "card:customFieldValue:set": (payload: Stamped<{
    boardId: string;
    cardId: string;
    fieldId: string;
    valueText?: string | null;
    valueNumber?: string | null;
    valueCheckbox?: boolean | null;
    valueDate?: string | null;
    valueUrl?: string | null;
    valueOptionIds?: string[] | null;
    valueUserIds?: string[] | null;
  }>) => void;
  "card:customFieldValue:cleared": (payload: Stamped<{ boardId: string; cardId: string; fieldId: string }>) => void;
  "card:labels:set": (payload: Stamped<{ boardId: string; cardId: string; labelIds: string[] }>) => void;
  "card:assignees:set": (payload: Stamped<{ boardId: string; cardId: string; assigneeIds: string[] }>) => void;
  "card:visibility:granted": (payload: Stamped<{ boardId: string; cardId: string }>) => void;
  "card:visibility:revoked": (payload: Stamped<{ boardId: string; cardId: string }>) => void;
  // Invalidation only: a card's linked items changed — a link to or from it was added or removed, a
  // linked card/note was renamed, or a card relation (blocks / relates to) involving it changed.
  // Linked items and relations are filtered per viewer by board/note access, so the board room
  // cannot be sent one shared list; clients showing the card re-read GET /cards/:id/linked-items and
  // GET /cards/:id/relations, and re-resolve the link chips in its description.
  "card:links:changed": (payload: Stamped<{ boardId: string; cardId: string }>) => void;
  "card:attachment:created": (payload: Stamped<{ boardId: string; cardId: string; attachment: CardAttachmentRow }>) => void;
  "card:attachment:deleted": (payload: Stamped<{ boardId: string; cardId: string; attachmentId: string }>) => void;
  "card:attachment:reaction:added": (payload: Stamped<{
    boardId: string;
    cardId: string;
    attachmentId: string;
    type: ReactionType;
    user: ReactionUserSummary;
  }>) => void;
  "card:attachment:reaction:removed": (payload: Stamped<{
    boardId: string;
    cardId: string;
    attachmentId: string;
    type: ReactionType;
    userId: string;
  }>) => void;
  "card:checklist:created": (payload: Stamped<{ boardId: string; cardId: string; checklist: WireCardChecklist }>) => void;
  "card:checklist:updated": (payload: Stamped<{ boardId: string; cardId: string; checklist: WireCardChecklist }>) => void;
  "card:checklist:moved": (payload: Stamped<{
    boardId: string;
    cardId: string;
    checklistId: string;
    position: string;
    prevPosition: string;
  }>) => void;
  "card:checklist:rebalanced": (payload: Stamped<{
    boardId: string;
    cardId: string;
    positions: { id: string; position: string }[];
  }>) => void;
  // checklistParentItemId/itemCount/completedItemCount describe the deleted checklist's own (direct)
  // items. A client that has not opened the card holds no checklist detail to subtract from its
  // progress badge, so the event must carry the top-level contribution being removed.
  "card:checklist:deleted": (payload: Stamped<{
    boardId: string;
    cardId: string;
    checklistId: string;
    checklistParentItemId: string | null;
    itemCount: number;
    completedItemCount: number;
  }>) => void;
  // cardTitle/listId are included so assignee-centric consumers can build a
  // checklist work item without an extra fetch; board + list display come from the consumer's
  // own board/list sets.
  // checklistParentItemId is the parentItemId of the *containing* checklist: null for a top-level
  // checklist, the owning item's id for a nested item-detail checklist. It lets a client whose card
  // detail isn't cached tell top-level items (which drive the card's checklist badge) from nested
  // sub-items without having to look the checklist up locally.
  "card:checklistItem:created": (payload: Stamped<{ boardId: string; cardId: string; cardTitle: string; listId: string; checklistId: string; checklistParentItemId: string | null; item: WireCardChecklistItem }>) => void;
  "card:checklistItem:updated": (payload: Stamped<{ boardId: string; cardId: string; cardTitle: string; listId: string; checklistId: string; checklistParentItemId: string | null; item: WireCardChecklistItem; prevCompletedAt?: Date | string | null }>) => void;
  "card:checklistItem:moved": (payload: Stamped<{
    boardId: string;
    cardId: string;
    itemId: string;
    fromChecklistId: string;
    toChecklistId: string;
    position: string;
    prevPosition: string;
  }>) => void;
  "card:checklistItem:rebalanced": (payload: Stamped<{
    boardId: string;
    cardId: string;
    checklistId: string;
    positions: { id: string; position: string }[];
  }>) => void;
  "card:checklistItem:deleted": (payload: Stamped<{ boardId: string; cardId: string; checklistId: string; checklistParentItemId: string | null; itemId: string; completedAt: Date | string | null }>) => void;

  "cardLabel:created": (payload: { workspaceId: string; cardLabel: WireCardLabel }) => void;
  "cardLabel:updated": (payload: { workspaceId: string; cardLabel: WireCardLabel }) => void;
  "cardLabel:moved": (payload: {
    workspaceId: string;
    labelId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "cardLabel:rebalanced": (payload: {
    workspaceId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "cardLabel:deleted": (payload: { workspaceId: string; labelId: string }) => void;

  "comment:created": (payload: Stamped<{ boardId: string; cardId: string; comment: WireComment }>) => void;
  "comment:updated": (payload: Stamped<{ boardId: string; cardId: string; comment: WireComment }>) => void;
  "comment:deleted": (payload: Stamped<{ boardId: string; cardId: string; commentId: string }>) => void;
  "comment:reaction:added": (payload: Stamped<{
    boardId: string;
    cardId: string;
    commentId: string;
    type: ReactionType;
    user: ReactionUserSummary;
  }>) => void;
  "comment:reaction:removed": (payload: Stamped<{
    boardId: string;
    cardId: string;
    commentId: string;
    type: ReactionType;
    userId: string;
  }>) => void;
  "card:feedItem:created": (payload: Stamped<{ boardId: string; cardId: string; item: CardFeedItem }>) => void;
  "card:feedItem:updated": (payload: Stamped<{ boardId: string; cardId: string; item: CardFeedItem }>) => void;
  "card:feedItem:deleted": (payload: Stamped<{ boardId: string; cardId: string; type: CardFeedItem["type"]; itemId: string }>) => void;

  "board:created": (payload: { workspaceId: string; board: WireBoard }) => void;
  // features is present when an organisation or workspace switched an optional planning feature
  // (see @kanera/shared/workspace-features); it is the board's new effective set.
  "board:updated": (payload: { board: WireBoard; organisationInProgressEnabled?: boolean; features?: WorkspaceFeatures }) => void;
  "board:moved": (payload: {
    workspaceId: string;
    boardId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "board:rebalanced": (payload: {
    workspaceId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "board:deleted": (payload: { workspaceId: string; boardId: string }) => void;
  "boardGroup:created": (payload: { workspaceId: string; group: WireBoardGroup }) => void;
  "boardGroup:updated": (payload: { workspaceId: string; group: WireBoardGroup }) => void;
  "boardGroup:moved": (payload: {
    workspaceId: string;
    groupId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "boardGroup:rebalanced": (payload: {
    workspaceId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "boardGroup:deleted": (payload: { workspaceId: string; groupId: string }) => void;
  "standaloneBoardGroup:upserted": (payload: { group: WireStandaloneBoardGroup }) => void;
  "standaloneBoardGroup:deleted": (payload: { clientId: string; groupId: string }) => void;
  "board:member:added": (payload: { boardId: string; member: WireBoardMember; user: WireBoardMemberUser }) => void;
  "board:member:updated": (payload: { boardId: string; member: WireBoardMember; user: WireBoardMemberUser }) => void;
  "board:member:removed": (payload: { boardId: string; userId: string }) => void;
  "boardMirror:created": (payload: { mirror: BoardMirrorRow }) => void;
  "boardMirror:updated": (payload: { mirror: BoardMirrorRow }) => void;
  "boardMirror:deleted": (payload: { mirrorId: string; sourceBoardId: string; targetBoardId: string }) => void;
  "cardMirror:linked": (payload: {
    mirrorId: string;
    sourceCardId: string;
    sourceBoardId: string;
    targetCardId: string;
    targetBoardId: string;
  }) => void;
  "cardMirror:unlinked": (payload: {
    mirrorId: string;
    sourceCardId: string;
    sourceBoardId: string;
    targetCardId: string;
    targetBoardId: string;
  }) => void;
  "client:updated": (payload: { clientId: string; name: string; logoUrl: string | null; inProgressEnabled?: boolean; dependenciesEnabled?: boolean; timelineEnabled?: boolean }) => void;
  "client:entitlements:changed": (payload: { clientId: string }) => void;
  "user:profile:updated": (payload: { userId: string; displayName: string; avatarUrl: string | null }) => void;

  "workspace:updated": (payload: { workspace: WireWorkspace }) => void;
  "workspace:deleted": (payload: { workspaceId: string }) => void;
  "workspace:member:added": (payload: { workspaceId: string; member: WireWorkspaceMember }) => void;
  "workspace:member:updated": (payload: { workspaceId: string; member: WireWorkspaceMember }) => void;
  "workspace:member:removed": (payload: { workspaceId: string; userId: string }) => void;

  "client:user:added": (payload: { clientId: string; user: WireOrgUser }) => void;
  "client:user:role-changed": (payload: { clientId: string; userId: string; role: ClientRole }) => void;
  "client:user:removed": (payload: { clientId: string; userId: string }) => void;
  "client:invite:created": (payload: WireInviteSummary) => void;
  "client:invite:revoked": (payload: { id: string }) => void;

  "note:created": (payload: { scope: NoteScope; note: WireNote }) => void;
  "note:updated": (payload: { note: WireNote }) => void;
  "note:moved": (payload: {
    noteId: string;
    parentNoteId: string | null;
    position: string;
    prevPosition: string;
  }) => void;
  "note:rebalanced": (payload: {
    scope: NoteScope;
    workspaceId: string;
    boardId: string | null;
    parentNoteId: string | null;
    ownerId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "note:deleted": (payload: { noteId: string }) => void;
  // Board-scoped. `started` and `updated` both carry the whole run; a terminal or stalled status in
  // `updated` is how clients learn a run ended (there is no separate ended event, so a client that
  // missed intermediate updates still converges from the last one).
  "agentRun:started": (payload: { boardId: string; cardId: string; run: WireAgentRun }) => void;
  "agentRun:updated": (payload: { boardId: string; cardId: string; run: WireAgentRun }) => void;

  "note:locked": (payload: WireNoteLock) => void;
  "note:unlocked": (payload: { noteId: string }) => void;
  // Invalidation only, the note counterpart of card:links:changed: re-read GET /notes/:id/backlinks
  // and re-resolve the link chips in the note body. Routed like the note's own events.
  "note:links:changed": (payload: { noteId: string }) => void;
  "note:attachment:created": (payload: { note: WireNote; attachment: NoteAttachmentRow }) => void;
  "note:attachment:deleted": (payload: { note: WireNote; attachmentId: string }) => void;

  /**
   * Scratchpad fanout is the privacy guarantee, not just a delivery detail.
   *
   * Every one of these events is emitted with `emitToUser`, which writes a `direct_realtime_outbox`
   * row and broadcasts to `user:${userId}` only. They must NEVER be routed through `emitToBoard` /
   * `emitToWorkspace`: those write `event_outbox`, which the app API drains into board/workspace
   * rooms *and* into webhook deliveries — i.e. a scratchpad page's full text would be pushed to
   * teammates and to every webhook subscriber of the owner's org. The user room is joined
   * unconditionally at connect, so a scratchpad page reaches exactly the owner's own sessions.
   * Every payload also identifies the organisation so a session currently viewing another
   * organisation ignores the event.
   */
  "scratchpadNote:created": (payload: { note: WireScratchpadNote }) => void;
  "scratchpadNote:updated": (payload: { note: WireScratchpadNote }) => void;
  "scratchpadNote:moved": (payload: {
    clientId: string;
    noteId: string;
    position: string;
    prevPosition: string;
  }) => void;
  "scratchpadNote:rebalanced": (payload: {
    clientId: string;
    positions: { id: string; position: string }[];
  }) => void;
  "scratchpadNote:deleted": (payload: { clientId: string; noteId: string }) => void;

  /**
   * Appearance is an account preference, not a device one, so a change on one device has to reach
   * the user's other sessions. Emitted with `emitToUser` for the same reason as the scratchpad
   * events above: it is personal, and a board/workspace room would push it to teammates and to the
   * org's webhook subscribers. No organisation id, unlike the scratchpad payloads — appearance
   * belongs to the identity, so it applies whichever organisation a session is currently viewing.
   * Carries the resulting pair rather than the field that changed, so a session that missed an
   * earlier event still converges.
   */
  "user:appearance:updated": (payload: { theme: Theme | null; accent: Accent | null }) => void;
  /**
   * Starred boards are personal navigation, so this goes to the user room only: a board room would
   * tell teammates (and webhook subscribers) what someone bookmarks. Carries the user's whole
   * ordered star list across organisations rather than the change, so star, unstar and reorder share
   * one convergent event; each session keeps the boards its current directory holds.
   */
  "board:stars:changed": (payload: { boardIds: string[] }) => void;

  /**
   * Following a card or board, and card reminders, are personal state. Emitted with `emitToUser` for
   * the same reason as the scratchpad events: routing them through a board or workspace room would
   * tell teammates (and the organisation's webhook subscribers) who is watching what and when they
   * asked to be reminded. They exist so the user's other sessions, including ones the public API
   * wrote through on their behalf, converge without a reload. Each carries the resulting state, not
   * the change, so a session that missed an earlier event still lands in the right place.
   */
  "watch:changed": (payload: { kind: "card" | "board"; id: string; boardId: string; workspaceId: string; watching: boolean }) => void;
  "cardReminder:updated": (payload: { reminder: WireCardReminder }) => void;
  "cardReminder:deleted": (payload: { cardId: string; reminderId: string }) => void;

  "notification:created": (payload: { notification: NotificationRow }) => void;
  "notification:updated": (payload: { notification: NotificationRow }) => void;
  "notification:deleted": (payload: { notificationIds: string[] }) => void;
  "notification:read": (payload: { notificationIds: string[]; readAt: string }) => void;
  "notification:unread": (payload: { notificationIds: string[] }) => void;
  // Optional during rollout; exact ids preserve notifications created after the read-all update.
  "notification:allRead": (payload: { readAt: string; notificationIds?: string[] }) => void;

  "presence:snapshot": (payload: { workspaceId: string; onlineUserIds: string[] }) => void;
  "presence:changed": (payload: { workspaceId: string; userId: string; online: boolean; lastOnlineAt?: string | Date | null }) => void;
}

export interface WireOrgUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  role: ClientRole;
  createdAt: Date | string;
}

export interface WireInviteSummary {
  id: string;
  clientId: string;
  email: string | null;
  orgRole: ClientRole;
  expiresAt: Date | string | null;
  createdAt: Date | string;
  createdById: string;
  workspaces: { workspaceId: string; role: "admin" | "member" }[];
  boards: { boardId: string; role: "editor" | "observer" }[];
}

export interface ClientToServerEvents {
  "board:join": (boardId: string, ack: (ok: boolean) => void) => void;
  "board:leave": (boardId: string) => void;
  "workspace:join": (workspaceId: string, ack: (ok: boolean) => void) => void;
  "workspace:leave": (workspaceId: string) => void;
}

export type ServerEventName = keyof ServerToClientEvents;
export type ClientEventName = keyof ClientToServerEvents;

export const SERVER_EVENTS = {
  LIST_CREATED: "list:created",
  LIST_UPDATED: "list:updated",
  LIST_MOVED: "list:moved",
  LIST_REBALANCED: "list:rebalanced",
  LIST_DELETED: "list:deleted",
  CUSTOM_FIELD_CREATED: "customField:created",
  CUSTOM_FIELD_UPDATED: "customField:updated",
  CUSTOM_FIELD_MOVED: "customField:moved",
  CUSTOM_FIELD_REBALANCED: "customField:rebalanced",
  CUSTOM_FIELD_DELETED: "customField:deleted",
  CUSTOM_FIELD_OPTION_CREATED: "customFieldOption:created",
  CUSTOM_FIELD_OPTION_UPDATED: "customFieldOption:updated",
  CUSTOM_FIELD_OPTION_MOVED: "customFieldOption:moved",
  CUSTOM_FIELD_OPTION_REBALANCED: "customFieldOption:rebalanced",
  CUSTOM_FIELD_OPTION_DELETED: "customFieldOption:deleted",
  CHECKLIST_TEMPLATE_CREATED: "checklistTemplate:created",
  CHECKLIST_TEMPLATE_UPDATED: "checklistTemplate:updated",
  CHECKLIST_TEMPLATE_MOVED: "checklistTemplate:moved",
  CHECKLIST_TEMPLATE_REBALANCED: "checklistTemplate:rebalanced",
  CHECKLIST_TEMPLATE_DELETED: "checklistTemplate:deleted",
  AUTOMATION_CREATED: "automation:created",
  AUTOMATION_UPDATED: "automation:updated",
  AUTOMATION_MOVED: "automation:moved",
  AUTOMATION_REBALANCED: "automation:rebalanced",
  AUTOMATION_DELETED: "automation:deleted",
  AUTOMATION_WEBHOOK_CALLED: "automation:webhook:called",
  CARD_CREATED: "card:created",
  CARD_UPDATED: "card:updated",
  CARD_MOVED: "card:moved",
  CARD_REBALANCED: "card:rebalanced",
  CARD_DELETED: "card:deleted",
  SEPARATOR_CREATED: "separator:created",
  SEPARATOR_UPDATED: "separator:updated",
  SEPARATOR_MOVED: "separator:moved",
  SEPARATOR_REBALANCED: "separator:rebalanced",
  SEPARATOR_DELETED: "separator:deleted",
  GLOBAL_WORK_SEPARATOR_CREATED: "globalWorkSeparator:created",
  GLOBAL_WORK_SEPARATOR_UPDATED: "globalWorkSeparator:updated",
  GLOBAL_WORK_SEPARATOR_MOVED: "globalWorkSeparator:moved",
  GLOBAL_WORK_SEPARATOR_DELETED: "globalWorkSeparator:deleted",
  CARD_PRIORITY_INVALIDATED: "cardPriority:invalidated",
  CARD_PRIORITY_QUEUE_CHANGED: "cardPriority:queueChanged",
  CARD_CUSTOM_FIELD_VALUE_SET: "card:customFieldValue:set",
  CARD_CUSTOM_FIELD_VALUE_CLEARED: "card:customFieldValue:cleared",
  CARD_LABELS_SET: "card:labels:set",
  CARD_ASSIGNEES_SET: "card:assignees:set",
  CARD_VISIBILITY_GRANTED: "card:visibility:granted",
  CARD_VISIBILITY_REVOKED: "card:visibility:revoked",
  CARD_LINKS_CHANGED: "card:links:changed",
  CARD_ATTACHMENT_CREATED: "card:attachment:created",
  CARD_ATTACHMENT_DELETED: "card:attachment:deleted",
  CARD_ATTACHMENT_REACTION_ADDED: "card:attachment:reaction:added",
  CARD_ATTACHMENT_REACTION_REMOVED: "card:attachment:reaction:removed",
  CARD_CHECKLIST_CREATED: "card:checklist:created",
  CARD_CHECKLIST_UPDATED: "card:checklist:updated",
  CARD_CHECKLIST_MOVED: "card:checklist:moved",
  CARD_CHECKLIST_REBALANCED: "card:checklist:rebalanced",
  CARD_CHECKLIST_DELETED: "card:checklist:deleted",
  CARD_CHECKLIST_ITEM_CREATED: "card:checklistItem:created",
  CARD_CHECKLIST_ITEM_UPDATED: "card:checklistItem:updated",
  CARD_CHECKLIST_ITEM_MOVED: "card:checklistItem:moved",
  CARD_CHECKLIST_ITEM_REBALANCED: "card:checklistItem:rebalanced",
  CARD_CHECKLIST_ITEM_DELETED: "card:checklistItem:deleted",
  CARD_LABEL_CREATED: "cardLabel:created",
  CARD_LABEL_UPDATED: "cardLabel:updated",
  CARD_LABEL_MOVED: "cardLabel:moved",
  CARD_LABEL_REBALANCED: "cardLabel:rebalanced",
  CARD_LABEL_DELETED: "cardLabel:deleted",
  COMMENT_CREATED: "comment:created",
  COMMENT_UPDATED: "comment:updated",
  COMMENT_DELETED: "comment:deleted",
  COMMENT_REACTION_ADDED: "comment:reaction:added",
  COMMENT_REACTION_REMOVED: "comment:reaction:removed",
  CARD_FEED_ITEM_CREATED: "card:feedItem:created",
  CARD_FEED_ITEM_UPDATED: "card:feedItem:updated",
  CARD_FEED_ITEM_DELETED: "card:feedItem:deleted",
  BOARD_CREATED: "board:created",
  BOARD_UPDATED: "board:updated",
  BOARD_MOVED: "board:moved",
  BOARD_REBALANCED: "board:rebalanced",
  BOARD_DELETED: "board:deleted",
  BOARD_GROUP_CREATED: "boardGroup:created",
  BOARD_GROUP_UPDATED: "boardGroup:updated",
  BOARD_GROUP_MOVED: "boardGroup:moved",
  BOARD_GROUP_REBALANCED: "boardGroup:rebalanced",
  BOARD_GROUP_DELETED: "boardGroup:deleted",
  STANDALONE_BOARD_GROUP_UPSERTED: "standaloneBoardGroup:upserted",
  STANDALONE_BOARD_GROUP_DELETED: "standaloneBoardGroup:deleted",
  BOARD_MEMBER_ADDED: "board:member:added",
  BOARD_MEMBER_UPDATED: "board:member:updated",
  BOARD_MEMBER_REMOVED: "board:member:removed",
  BOARD_MIRROR_CREATED: "boardMirror:created",
  BOARD_MIRROR_UPDATED: "boardMirror:updated",
  BOARD_MIRROR_DELETED: "boardMirror:deleted",
  CARD_MIRROR_LINKED: "cardMirror:linked",
  CARD_MIRROR_UNLINKED: "cardMirror:unlinked",
  CLIENT_UPDATED: "client:updated",
  CLIENT_ENTITLEMENTS_CHANGED: "client:entitlements:changed",
  USER_PROFILE_UPDATED: "user:profile:updated",
  USER_APPEARANCE_UPDATED: "user:appearance:updated",
  BOARD_STARS_CHANGED: "board:stars:changed",
  // User-room-only; see the doc comment on the `watch:changed` block in ServerToClientEvents.
  WATCH_CHANGED: "watch:changed",
  CARD_REMINDER_UPDATED: "cardReminder:updated",
  CARD_REMINDER_DELETED: "cardReminder:deleted",
  WORKSPACE_UPDATED: "workspace:updated",
  WORKSPACE_DELETED: "workspace:deleted",
  WORKSPACE_MEMBER_ADDED: "workspace:member:added",
  WORKSPACE_MEMBER_UPDATED: "workspace:member:updated",
  WORKSPACE_MEMBER_REMOVED: "workspace:member:removed",
  CLIENT_USER_ADDED: "client:user:added",
  CLIENT_USER_ROLE_CHANGED: "client:user:role-changed",
  CLIENT_USER_REMOVED: "client:user:removed",
  CLIENT_INVITE_CREATED: "client:invite:created",
  CLIENT_INVITE_REVOKED: "client:invite:revoked",
  NOTE_CREATED: "note:created",
  NOTE_UPDATED: "note:updated",
  NOTE_MOVED: "note:moved",
  NOTE_REBALANCED: "note:rebalanced",
  NOTE_DELETED: "note:deleted",
  AGENT_RUN_STARTED: "agentRun:started",
  AGENT_RUN_UPDATED: "agentRun:updated",
  NOTE_LOCKED: "note:locked",
  NOTE_UNLOCKED: "note:unlocked",
  NOTE_LINKS_CHANGED: "note:links:changed",
  NOTE_ATTACHMENT_CREATED: "note:attachment:created",
  NOTE_ATTACHMENT_DELETED: "note:attachment:deleted",
  // User-room-only; see the doc comment on the `scratchpadNote:*` block in ServerToClientEvents.
  SCRATCHPAD_NOTE_CREATED: "scratchpadNote:created",
  SCRATCHPAD_NOTE_UPDATED: "scratchpadNote:updated",
  SCRATCHPAD_NOTE_MOVED: "scratchpadNote:moved",
  SCRATCHPAD_NOTE_REBALANCED: "scratchpadNote:rebalanced",
  SCRATCHPAD_NOTE_DELETED: "scratchpadNote:deleted",
  NOTIFICATION_CREATED: "notification:created",
  NOTIFICATION_UPDATED: "notification:updated",
  NOTIFICATION_DELETED: "notification:deleted",
  NOTIFICATION_READ: "notification:read",
  NOTIFICATION_UNREAD: "notification:unread",
  NOTIFICATION_ALL_READ: "notification:allRead",
  PRESENCE_SNAPSHOT: "presence:snapshot",
  PRESENCE_CHANGED: "presence:changed",
} as const satisfies Record<string, ServerEventName>;

export const CLIENT_EVENTS = {
  BOARD_JOIN: "board:join",
  BOARD_LEAVE: "board:leave",
  WORKSPACE_JOIN: "workspace:join",
  WORKSPACE_LEAVE: "workspace:leave",
} as const satisfies Record<string, ClientEventName>;
