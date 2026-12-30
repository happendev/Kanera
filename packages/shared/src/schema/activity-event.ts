import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { valueIn } from "./_value-check.js";
import { boards } from "./board.js";
import { clients } from "./client.js";
import { oauthGrants } from "./oauth.js";
import { supportSessions } from "./support-session.js";
import { users } from "./user.js";
import { workspaceApiKeys } from "./workspace-api-key.js";
import { workspaces } from "./workspace.js";

export const ACTIVITY_ENTITY_TYPES = [
  "client",
  "board",
  "boardGroup",
  "standaloneBoardGroup",
  "list",
  "card",
  "separator",
  // A personal priority-queue entry. Deliberately its own entity type rather than "card": the card
  // feed queries entity_type='card' AND entity_id=cardId with no board filter, so reusing it would
  // publish one manager's private sequencing to every board member, including cross-org guests.
  "cardPriority",
  "comment",
  "customField",
  "cardLabel",
  "workspace",
  "workspaceMember",
  // An organisation's saved starting point for new workspaces, so its rows carry no workspace.
  "workspaceTemplate",
] as const;
export type ActivityEntityType = (typeof ACTIVITY_ENTITY_TYPES)[number];
export const ACTIVITY_ENTITY_TYPE = {
  BOARD: "board",
  BOARD_GROUP: "boardGroup",
  STANDALONE_BOARD_GROUP: "standaloneBoardGroup",
  LIST: "list",
  CARD: "card",
  SEPARATOR: "separator",
  CARD_PRIORITY: "cardPriority",
  COMMENT: "comment",
  CUSTOM_FIELD: "customField",
  CARD_LABEL: "cardLabel",
  WORKSPACE: "workspace",
  WORKSPACE_MEMBER: "workspaceMember",
  WORKSPACE_TEMPLATE: "workspaceTemplate",
} as const satisfies Record<string, ActivityEntityType>;

export const ACTIVITY_ACTIONS = [
  "created",
  "updated",
  "moved",
  "deleted",
  "removed",
  "completed",
  "uncompleted",
  "archived",
  "unarchived",
  "completion:set",
  "overdue",
  "labels:set",
  "assignees:set",
  "customFieldValue:set",
  "customFieldValue:cleared",
  "checklist:created",
  "checklist:renamed",
  "checklist:deleted",
  "checklist:completed",
  "checklistItem:created",
  "checklistItem:updated",
  "checklistItem:deleted",
  "checklistItem:completion",
  "checklistItem:assignee:set",
  "checklistItem:dueDate:set",
  "checklistItem:description:set",
  "checklistTemplate:created",
  "checklistTemplate:updated",
  "checklistTemplate:deleted",
  "automation:created",
  "automation:updated",
  "automation:deleted",
  "attachment_added",
  "attachment_removed",
  "cover_set",
  "cover_removed",
  "added",
  "mirror:created",
  "mirror:updated",
  "mirror:deleted",
  "mirror:disabled",
  "mirror:enabled",
  "agentRun:started",
  // An agent changed its live run's progress note (payload runId, summary). Kept as history so the
  // card feed can show what the run did step by step; the run row itself only holds the latest note.
  "agentRun:progress",
  "agentRun:ended",
  // A workspace admin corrected a card's tracked time in progress (payload fromSeconds/toSeconds).
  "inProgressTime:set",
  // System: the card's current in-progress stint passed its workspace's alert (payload inProgressSince,
  // alertDays). Recorded once per stint by the worker; it notifies assignees and watchers.
  "inProgress:tooLong",
  // A card relation was added to / removed from the card (payload relationId, direction, otherCardId,
  // otherCardKey). Recorded on both cards, each from its own side; the other card is named by key
  // only, since a card's feed may be read by people who cannot open the other card.
  "relation:added",
  "relation:removed",
  // The card's last open blocker was completed or archived, so it is ready to start (payload
  // otherCardId, otherCardKey: the blocker that cleared it). Recorded on the dependent card, by the
  // person who closed the blocker; it carries the handoff notification to assignees and watchers.
  "blockers:cleared",
  // A blocker of the card was reopened or restored while the card had no other open blocker, so it
  // is blocked again (payload otherCardId, otherCardKey). Recorded on the dependent card; it carries
  // the "blocked again" notification to its assignees and watchers.
  "blockers:reopened",
  // System: the card's plan first fell behind one of its blockers, which is planned to finish on or
  // after this card's start (payload otherCardId, otherCardKey, days). Recorded by the schedule
  // recheck worker once per conflict, not per edit; it notifies the card's assignees and watchers.
  "schedule:conflict",
  // Thumbs-up on a comment (entity `comment`) or an attachment (entity `card`, payload.attachmentId).
  // Recorded hidden from feeds: it exists to carry the author's "reacted" notification.
  "reaction:added",
  // System: a GitHub pull request named the card by its key (payload repoFullName, number, title,
  // url, state). Recorded once per card and pull request from the GitHub App's webhooks.
  "githubPull:linked",
  // System: a linked pull request moved between draft, open, merged and closed (payload as above
  // plus fromState). Edits that leave the state alone are not recorded.
  "githubPull:stateChanged",
  // A person set or changed the card's repeat rule (payload recurrence: the rule), or removed it.
  "recurrence:set",
  "recurrence:cleared",
  // System, on the card a series moved away from: it created the next one (payload otherCardId,
  // otherCardKey). Named by key only, like a relation, since the reader may not have access to it.
  "recurrence:continued",
  // System: the series stopped creating cards (payload reason, a CardRecurrenceStopReason). Archiving
  // stops it too, but says so on its own row (payload recurrenceStopped).
  "recurrence:stopped",
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];
export const ACTIVITY_ACTION = {
  CREATED: "created",
  UPDATED: "updated",
  MOVED: "moved",
  DELETED: "deleted",
  REMOVED: "removed",
  COMPLETED: "completed",
  UNCOMPLETED: "uncompleted",
  ARCHIVED: "archived",
  UNARCHIVED: "unarchived",
  COMPLETION_SET: "completion:set",
  OVERDUE: "overdue",
  LABELS_SET: "labels:set",
  ASSIGNEES_SET: "assignees:set",
  CUSTOM_FIELD_VALUE_SET: "customFieldValue:set",
  CUSTOM_FIELD_VALUE_CLEARED: "customFieldValue:cleared",
  CHECKLIST_CREATED: "checklist:created",
  CHECKLIST_RENAMED: "checklist:renamed",
  CHECKLIST_DELETED: "checklist:deleted",
  CHECKLIST_COMPLETED: "checklist:completed",
  CHECKLIST_ITEM_CREATED: "checklistItem:created",
  CHECKLIST_ITEM_UPDATED: "checklistItem:updated",
  CHECKLIST_ITEM_DELETED: "checklistItem:deleted",
  CHECKLIST_ITEM_COMPLETION: "checklistItem:completion",
  CHECKLIST_ITEM_ASSIGNEE_SET: "checklistItem:assignee:set",
  CHECKLIST_ITEM_DUE_DATE_SET: "checklistItem:dueDate:set",
  CHECKLIST_ITEM_DESCRIPTION_SET: "checklistItem:description:set",
  CHECKLIST_TEMPLATE_CREATED: "checklistTemplate:created",
  CHECKLIST_TEMPLATE_UPDATED: "checklistTemplate:updated",
  CHECKLIST_TEMPLATE_DELETED: "checklistTemplate:deleted",
  AUTOMATION_CREATED: "automation:created",
  AUTOMATION_UPDATED: "automation:updated",
  AUTOMATION_DELETED: "automation:deleted",
  ATTACHMENT_ADDED: "attachment_added",
  ATTACHMENT_REMOVED: "attachment_removed",
  COVER_SET: "cover_set",
  COVER_REMOVED: "cover_removed",
  ADDED: "added",
  MIRROR_CREATED: "mirror:created",
  MIRROR_UPDATED: "mirror:updated",
  MIRROR_DELETED: "mirror:deleted",
  MIRROR_DISABLED: "mirror:disabled",
  MIRROR_ENABLED: "mirror:enabled",
  AGENT_RUN_STARTED: "agentRun:started",
  REACTION_ADDED: "reaction:added",
  AGENT_RUN_PROGRESS: "agentRun:progress",
  AGENT_RUN_ENDED: "agentRun:ended",
  IN_PROGRESS_TIME_SET: "inProgressTime:set",
  IN_PROGRESS_TOO_LONG: "inProgress:tooLong",
  RELATION_ADDED: "relation:added",
  RELATION_REMOVED: "relation:removed",
  BLOCKERS_CLEARED: "blockers:cleared",
  BLOCKERS_REOPENED: "blockers:reopened",
  SCHEDULE_CONFLICT: "schedule:conflict",
  GITHUB_PULL_LINKED: "githubPull:linked",
  GITHUB_PULL_STATE_CHANGED: "githubPull:stateChanged",
  RECURRENCE_SET: "recurrence:set",
  RECURRENCE_CLEARED: "recurrence:cleared",
  RECURRENCE_CONTINUED: "recurrence:continued",
  RECURRENCE_STOPPED: "recurrence:stopped",
} as const satisfies Record<string, ActivityAction>;

export const ACTIVITY_COALESCE_KEYS = [
  "card:board",
  "card:assignees",
  "card:completion",
  "card:description",
  "card:labels",
  "card:list",
  "card:title",
  "list:position",
  "list:update",
] as const;
export type ActivityCoalesceKey = (typeof ACTIVITY_COALESCE_KEYS)[number];
export const ACTIVITY_COALESCE_KEY = {
  CARD_BOARD: "card:board",
  CARD_ASSIGNEES: "card:assignees",
  CARD_COMPLETION: "card:completion",
  CARD_DESCRIPTION: "card:description",
  CARD_LABELS: "card:labels",
  CARD_LIST: "card:list",
  CARD_TITLE: "card:title",
  LIST_POSITION: "list:position",
  LIST_UPDATE: "list:update",
} as const satisfies Record<string, ActivityCoalesceKey>;
export type DynamicActivityCoalesceKey =
  | `customField:${string}`
  | `attachment:${string}`
  | `checklist:${string}:title`
  | `checklist:${string}:completed`
  | `checklistItem:${string}:text`
  | `checklistItem:${string}:description`
  | `checklistItem:${string}:assignee`
  | `checklistItem:${string}:dueDate`
  | `checklist:${string}:items:created`
  | `checklist:${string}:items:assignee`
  | `checklist:${string}:items:dueDate`;

// "agent" marks a mutation made by an AI agent connected through an interactive OAuth grant (the
// "Connect an AI agent" flow). actorId still holds the person the agent acts for, so permissions,
// entity references, and "my work" queries keep working; agentGrantId/agentName record which agent
// did it so the feed, notifications, and Work Done can tell agent output from the human's own.
export const ACTIVITY_ACTOR_KINDS = ["user", "apiKey", "agent", "system", "support"] as const;

export const activityEvents = pgTable(
  "activity_event",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .references(() => clients.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .references(() => users.id, { onDelete: "restrict" }),
    // "support" marks a mutation made during a superadmin support session. actorId still holds the
    // impersonated (acted-as) user so entity references stay valid; the operator's real identity lives
    // in supportSessionId + supportActorEmail so audit history never falsely reads as the owner acting.
    actorKind: text("actor_kind", { enum: ACTIVITY_ACTOR_KINDS }).notNull().default("user"),
    apiKeyId: uuid("api_key_id")
      .references(() => workspaceApiKeys.id, { onDelete: "set null" }),
    apiKeyName: text("api_key_name"),
    // Set only for support-session actions. The FK uses SET NULL (not cascade) so the durable
    // support_session audit row can be pruned without destroying operational activity; the email
    // snapshot keeps the operator identifiable even then.
    supportSessionId: uuid("support_session_id")
      .references(() => supportSessions.id, { onDelete: "set null" }),
    supportActorEmail: text("support_actor_email"),
    // Set only for actorKind "agent". SET NULL so revoking/pruning a grant never destroys history;
    // the name snapshot keeps the row attributable after the grant row is gone.
    agentGrantId: uuid("agent_grant_id")
      .references(() => oauthGrants.id, { onDelete: "set null" }),
    agentName: text("agent_name"),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    action: text("action").notNull(),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    feedVisible: boolean("feed_visible").notNull().default(true),
    coalesceKey: text("coalesce_key"),
    coalescedCount: integer("coalesced_count").notNull().default(1),
    coalescedUntil: timestamp("coalesced_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("activity_events_actor_kind_ck", valueIn(t.actorKind, ACTIVITY_ACTOR_KINDS)),
    index("activity_events_created_at_idx").on(t.createdAt),
    index("activity_events_board_id_created_at_idx").on(t.boardId, t.createdAt),
    index("activity_events_workspace_id_created_at_idx").on(t.workspaceId, t.createdAt),
    index("activity_events_client_id_created_at_idx").on(t.clientId, t.createdAt),
    // Foreign keys with ON DELETE SET NULL otherwise full-scan activity_event when an API key,
    // OAuth grant or support session is removed.
    index("activity_events_agent_grant_id_idx")
      .on(t.agentGrantId)
      .where(sql`${t.agentGrantId} is not null`),
    index("activity_events_api_key_id_idx")
      .on(t.apiKeyId)
      .where(sql`${t.apiKeyId} is not null`),
    index("activity_events_support_session_id_idx")
      .on(t.supportSessionId)
      .where(sql`${t.supportSessionId} is not null`),
    // Comment mirror provenance and direct card activity filters know the entity, not its board.
    // Keeping entity identity first avoids scanning every tenant's audit history on a comment read.
    index("activity_events_entity_created_at_idx").on(t.entityType, t.entityId, t.createdAt),
    // Inactivity includes both direct entities and payload references, including historical card
    // events with a cardId payload. Index both arms without narrowing that established OR rule.
    index("activity_events_payload_card_created_at_idx")
      .on(sql`(${t.payload}->>'cardId')`, t.createdAt)
      .where(sql`${t.feedVisible} = true and ${t.payload}->>'cardId' is not null`),
    // Global Work annotates a page of cards from both direct card events and child-entity events
    // whose parent card id is stored in payload. Match that CASE expression exactly so the bounded
    // page lookup does not scan the full visible activity feed.
    index("activity_events_card_lookup_created_at_idx")
      .on(
        sql`(case when ${t.entityType} = 'card' then ${t.entityId}::text else ${t.payload}->>'cardId' end)`,
        sql`${t.createdAt} desc`,
      )
      .where(sql`${t.feedVisible} = true`),
    index("activity_events_coalesce_probe_idx").on(
      t.workspaceId,
      t.actorId,
      t.actorKind,
      t.apiKeyId,
      t.entityType,
      t.entityId,
      t.action,
      t.coalesceKey,
      t.updatedAt,
    ),
  ],
);

export type ActivityEvent = typeof activityEvents.$inferSelect;
