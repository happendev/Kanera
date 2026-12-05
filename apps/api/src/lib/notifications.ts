import type { NotificationCardThumbnail, NotificationRow } from "@kanera/shared/dto";
import {
  ACTIVITY_ACTION,
  ACTIVITY_COALESCE_KEY,
  ACTIVITY_ENTITY_TYPE,
  NOTIFICATION_REASON,
  activityEvents,
  boardMembers,
  boardWatchers,
  boards,
  cardAssignees,
  cardAttachments,
  cardChecklistItems,
  cardMentions,
  cardWatchers,
  cards,
  clientMembers,
  clients,
  commentReactions,
  comments,
  directRealtimeOutbox,
  lists,
  notifications,
  users,
  workspaces,
  type ActivityAction,
  type ActivityEvent,
  type NotificationReason,
} from "@kanera/shared/schema";
import { and, desc, eq, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Tx } from "../db.js";
import { db as dbSingleton, planCachedDb } from "../db.js";
import { signedAvatarUrl, signEmbeddedMediaUrls, withSignedMedia } from "./media-keys.js";
import { emitToUser, emitToUsersDurable } from "../realtime/emit.js";
import { inboxVisibleNotificationCondition } from "./notification-visibility.js";
export { inboxVisibleNotificationCondition } from "./notification-visibility.js";
import { assignedCardVisibility } from "./access.js";
import { createKeyedTaskQueue } from "./keyed-task-queue.js";
import { enqueueWatchedActivityOutbound } from "./watched-activity-push.js";
import { eqAnyUuid } from "./sql-arrays.js";

// Per-source cap on notification recipients. See resolveRecipients for rationale.
const RECIPIENT_FANOUT_LIMIT = 1000;
// Watchers are for high-signal progress: comments/discussion, card movement,
// completion/status changes, assignee changes, and overdue-style attention
// events. Card metadata churn below still matters to the people assigned to the
// work, but it should not turn every passive watcher into an inbox recipient.
const ASSIGNEES_ONLY_CARD_ACTIONS = new Set<ActivityAction>([
  // New attachments are a visible collaboration update, so both card and board
  // watchers receive them; removal and cover churn remain assignee-only metadata.
  ACTIVITY_ACTION.ATTACHMENT_REMOVED,
  ACTIVITY_ACTION.COVER_REMOVED,
  ACTIVITY_ACTION.COVER_SET,
  ACTIVITY_ACTION.CUSTOM_FIELD_VALUE_CLEARED,
  ACTIVITY_ACTION.CUSTOM_FIELD_VALUE_SET,
  ACTIVITY_ACTION.CHECKLIST_ITEM_UPDATED,
  ACTIVITY_ACTION.CHECKLIST_ITEM_DESCRIPTION_SET,
  ACTIVITY_ACTION.LABELS_SET,
]);
const AUTOMATION_ASSIGNEES_ONLY_CARD_ACTIONS = new Set<ActivityAction>([
  ACTIVITY_ACTION.MOVED,
  ACTIVITY_ACTION.COMPLETED,
  ACTIVITY_ACTION.UNCOMPLETED,
  ACTIVITY_ACTION.COMPLETION_SET,
]);

const fanoutErrors: unknown[] = [];
type FanoutOptions = { kind?: "created" | "updated" | "hidden"; suppressUserId?: string | null };
const fanoutQueue = createKeyedTaskQueue<{ activity: ActivityEvent; options?: FanoutOptions }>(2,
  ({ activity, options }) => runWithNotificationFanoutRetry(() => fanoutNotificationsForActivity(activity, options)),
  (error) => {
    if (process.env.NODE_ENV === "test") fanoutErrors.push(error);
    else console.warn("notification fanout failed", error);
  },
);
const notificationUsers = alias(users, "notification_users");
const notificationClientMembers = alias(clientMembers, "notification_client_members");

function isRetryablePostgresConflict(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  const code = (error as { code?: unknown }).code;
  return code === "40P01" || code === "40001";
}

async function runWithNotificationFanoutRetry(task: () => Promise<void>): Promise<void> {
  const maxAttempts = process.env.NODE_ENV === "test" ? 3 : 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await task();
      return;
    } catch (error) {
      if (!isRetryablePostgresConflict(error) || attempt === maxAttempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 25));
    }
  }
}

export function notificationActorSuppressionId(activity: ActivityEvent): string | null {
  // API keys borrow the creator's user id for tenancy/audit ownership, but the
  // trigger can be an external system. Keep the creator eligible for notifications
  // when they otherwise match as a watcher, assignee, or mention recipient.
  // The same applies to agents: the owner did not perform the action themselves, and what their
  // agent did on their behalf is exactly what they most need to review, so never self-suppress it.
  return activity.actorKind === "apiKey" || activity.actorKind === "agent" ? null : activity.actorId;
}

export function queueNotificationFanout(activity: ActivityEvent, options?: FanoutOptions): void {
  // Coalescing targets one activity/notification key. Keep that key ordered while unrelated
  // activities use the other slot; retain only the latest pending state during a burst. Updated
  // fanout creates missing recipients too, and hidden fanout deletes them, so queued intermediate
  // snapshots are unnecessary. This bounds active work, not durability: the queue is process-local.
  fanoutQueue.enqueue(activity.id, { activity, options });
}

export async function waitForNotificationFanoutForTests(): Promise<void> {
  if (process.env.NODE_ENV !== "test") return;
  await fanoutQueue.idle();
  if (fanoutErrors.length > 0) {
    const errors = fanoutErrors.splice(0);
    throw new AggregateError(errors, "notification fanout failed");
  }
}

interface CardContext {
  cardId: string;
  listId: string;
  boardId: string;
  workspaceId: string;
  clientId: string;
}

function deriveCardId(activity: ActivityEvent): string | null {
  if (activity.entityType === ACTIVITY_ENTITY_TYPE.CARD) return activity.entityId;
  if (activity.entityType === ACTIVITY_ENTITY_TYPE.COMMENT) {
    const payload = activity.payload as { cardId?: string };
    return payload?.cardId ?? null;
  }
  return null;
}

async function loadCardContext(tx: Tx, cardId: string): Promise<CardContext | null> {
  const [row] = await tx
    .select({
      cardId: cards.id,
      listId: cards.listId,
      boardId: cards.boardId,
      workspaceId: lists.workspaceId,
      clientId: workspaces.clientId,
      archivedAt: cards.archivedAt,
    })
    .from(cards)
    .innerJoin(lists, eq(lists.id, cards.listId))
    .innerJoin(workspaces, eq(workspaces.id, lists.workspaceId))
    .where(eq(cards.id, cardId))
    .limit(1);
  if (!row || row.archivedAt) return null;
  return row;
}

async function resolveRecipients(
  tx: Tx,
  ctx: CardContext,
  activity: ActivityEvent,
  options?: { suppressUserId?: string | null },
): Promise<Map<string, NotificationReason>> {
  const assigneesOnly = shouldNotifyAssigneesOnly(activity);
  // Circuit breaker on each recipient source. Watcher/assignee counts are bounded by
  // workspace membership, so this cap should never bite in practice; it only stops one
  // pathological card from fanning out an unbounded notification insert + emit.
  const [assignees, cardWatcherRows, boardWatcherRows, mentions] = await Promise.all([
    tx
      .select({ userId: cardAssignees.userId })
      .from(cardAssignees)
      .where(eq(cardAssignees.cardId, ctx.cardId))
      .limit(RECIPIENT_FANOUT_LIMIT),
    assigneesOnly
      ? Promise.resolve([])
      : tx
        .select({ userId: cardWatchers.userId })
        .from(cardWatchers)
        .where(eq(cardWatchers.cardId, ctx.cardId))
        .limit(RECIPIENT_FANOUT_LIMIT),
    assigneesOnly
      ? Promise.resolve([])
      : tx
        .select({ userId: boardWatchers.userId })
        .from(boardWatchers)
        .where(eq(boardWatchers.boardId, ctx.boardId))
        .limit(RECIPIENT_FANOUT_LIMIT),
    activity.entityType === ACTIVITY_ENTITY_TYPE.COMMENT
      ? tx
        .select({ userId: cardMentions.userId })
        .from(cardMentions)
        .where(and(
          eq(cardMentions.cardId, ctx.cardId),
          eq(cardMentions.commentId, activity.entityId),
          eq(cardMentions.source, ACTIVITY_ENTITY_TYPE.COMMENT),
        ))
        .limit(RECIPIENT_FANOUT_LIMIT)
      : Promise.resolve([]),
  ]);
  // System-authored automation activity can still be caused by a user action;
  // suppress that optional initiating user via suppressUserId.
  const suppressedUserIds = new Set([notificationActorSuppressionId(activity), options?.suppressUserId].filter((id): id is string => Boolean(id)));
  const recipients = new Map<string, NotificationReason>();
  for (const w of cardWatcherRows) {
    if (!suppressedUserIds.has(w.userId)) recipients.set(w.userId, NOTIFICATION_REASON.WATCHING);
  }
  for (const w of boardWatcherRows) {
    if (!suppressedUserIds.has(w.userId)) recipients.set(w.userId, NOTIFICATION_REASON.WATCHING);
  }
  // Assignment reason takes precedence over watcher reason so the UI can show
  // "you were assigned" rather than the more passive "watching this list".
  for (const a of assignees) {
    if (!suppressedUserIds.has(a.userId)) recipients.set(a.userId, NOTIFICATION_REASON.ASSIGNED);
  }
  // Mentions are explicit asks for attention, so they take precedence over
  // assignment/list-watch reasons for the same comment activity.
  for (const m of mentions) {
    if (!suppressedUserIds.has(m.userId)) recipients.set(m.userId, NOTIFICATION_REASON.MENTIONED);
  }
  return recipients;
}

function shouldNotifyAssigneesOnly(activity: ActivityEvent): boolean {
  if (activity.entityType !== ACTIVITY_ENTITY_TYPE.CARD) return false;
  const payload = activity.payload as { automationActionId?: unknown };
  // Automation move/completion activity is useful for the people assigned to the
  // card, but passive watchers do not need inbox noise for system follow-up actions.
  if (
    activity.actorKind === "system" &&
    typeof payload?.automationActionId === "string" &&
    AUTOMATION_ASSIGNEES_ONLY_CARD_ACTIONS.has(activity.action as ActivityAction)
  ) {
    return true;
  }
  // Some card activity is useful context for the people assigned to do the work
  // but too noisy for passive card/board watchers.
  return (activity.action === ACTIVITY_ACTION.UPDATED && activity.coalesceKey === ACTIVITY_COALESCE_KEY.CARD_DESCRIPTION)
    || ASSIGNEES_ONLY_CARD_ACTIONS.has(activity.action as ActivityAction);
}

async function fanoutNotificationsForActivity(
  activity: ActivityEvent,
  options?: { kind?: "created" | "updated" | "hidden"; suppressUserId?: string | null },
): Promise<void> {
  const kind = options?.kind ?? "created";
  if (kind === "hidden") {
    const deleted = await dbSingleton
      .delete(notifications)
      .where(eq(notifications.activityId, activity.id))
      .returning({ id: notifications.id, userId: notifications.userId });
    emitDeletedNotifications(deleted);
    return;
  }

  const cardId = deriveCardId(activity);
  if (!cardId) return;

  const [currentActivity] = await dbSingleton
    .select({ feedVisible: activityEvents.feedVisible })
    .from(activityEvents)
    .where(eq(activityEvents.id, activity.id))
    .limit(1);
  if (!activity.feedVisible || currentActivity?.feedVisible === false) {
    return;
  }

  const ctx = await loadCardContext(dbSingleton, cardId);
  if (!ctx) return;

  const recipients = await resolveRecipients(dbSingleton, ctx, activity, { suppressUserId: options?.suppressUserId });
  if (recipients.size === 0 && kind !== "updated") return;

  if (kind === "updated") {
    // For coalesced bursts the row may already exist. Emit an "updated" so the
    // client can bump the entry to the top of the list with the latest payload.
    const existing = await dbSingleton
      .select({ id: notifications.id, userId: notifications.userId })
      .from(notifications)
      .where(eq(notifications.activityId, activity.id));
    const suppressedUserIds = new Set([notificationActorSuppressionId(activity), options?.suppressUserId].filter((id): id is string => Boolean(id)));
    const suppressedExisting = existing.filter((row) => suppressedUserIds.has(row.userId));
    if (suppressedExisting.length > 0) {
      // Coalesced activity can be updated by a different actor inside the same
      // window; re-apply suppression so the current actor/triggering user does
      // not get their own completion notification resurfaced.
      await dbSingleton
        .delete(notifications)
        .where(inArray(notifications.id, suppressedExisting.map((row) => row.id)));
      emitDeletedNotifications(suppressedExisting);
    }
    const visibleExisting = existing.filter((row) => !suppressedUserIds.has(row.userId));
    const existingUserIds = new Set(existing.map((row) => row.userId));
    const newRecipients = Array.from(recipients.entries()).filter(
      ([userId]) => !existingUserIds.has(userId),
    );
    if (newRecipients.length > 0) {
      const inserted = await dbSingleton
        .insert(notifications)
        .values(
          newRecipients.map(([userId, reason]) => ({
            userId,
            clientId: ctx.clientId,
            activityId: activity.id,
            cardId,
            listId: ctx.listId,
            boardId: ctx.boardId,
            workspaceId: ctx.workspaceId,
            reason,
          })),
        )
        .onConflictDoNothing({ target: [notifications.userId, notifications.activityId] })
        .returning();
      // Enrich all newly inserted rows in one multi-join query rather than one per
      // recipient — a busy card can fan out to dozens of watchers/assignees.
      const enriched = await enrichNotifications(dbSingleton, inserted.map((row) => row.id));
      await emitToUsersDurable("notification:created", enriched.map((row) => ({ userId: row.userId, payload: { notification: row } })));
      // Only the rows just inserted - a watcher who started watching mid-burst. Rows that already
      // existed are handled by the visibleExisting branch below, which deliberately does not push.
      await enqueueWatchedActivityOutbound(dbSingleton, ctx, enriched);
    }
    if (visibleExisting.length > 0) {
      // Re-fetch all existing rows so the emit carries the fresh activity payload.
      const ids = visibleExisting.map((row) => row.id);
      const enriched = await enrichNotifications(dbSingleton, ids);
      // Updated activity should re-surface the notification even if it was previously marked read by
      // the user. One statement for the whole audience, not one per recipient: this branch re-fires
      // on every tick of a coalescing window, so a busy card multiplied the round-trips by the
      // number of watchers on every single tick.
      if (enriched.length > 0) {
        await dbSingleton
          .update(notifications)
          .set({ readAt: null })
          .where(inArray(notifications.id, enriched.map((row) => row.id)));
      }
      await emitToUsersDurable("notification:updated", enriched.map((row) => ({
        userId: row.userId, payload: { notification: { ...row, readAt: null } },
      })));
      // Intentionally no watched-activity push here. This branch re-fires on every tick of a
      // coalescing window for rows that already exist, so pushing would send one notification per
      // burst update. The drawer resurfaces the entry; the device stays quiet after the first push.
    }
    return;
  }

  // kind === "created"
  const inserted = await dbSingleton
    .insert(notifications)
    .values(
      Array.from(recipients.entries()).map(([userId, reason]) => ({
        userId,
        clientId: ctx.clientId,
        activityId: activity.id,
        cardId,
        listId: ctx.listId,
        boardId: ctx.boardId,
        workspaceId: ctx.workspaceId,
        reason,
      })),
    )
    .onConflictDoNothing({ target: [notifications.userId, notifications.activityId] })
    .returning();

  if (inserted.length === 0) return;
  const enriched = await enrichNotifications(
    dbSingleton,
    inserted.map((row) => row.id),
  );
  await emitToUsersDurable("notification:created", enriched.map((row) => ({ userId: row.userId, payload: { notification: row } })));
  // Reuses the rows just enriched for the socket emit: actor name, card/board/list names and the
  // activity payload are all resolved there already, so the push body costs no extra queries.
  // On a fanout retry `onConflictDoNothing` leaves `inserted` empty, so this cannot double-enqueue.
  await enqueueWatchedActivityOutbound(dbSingleton, ctx, enriched);
}

export async function syncDirectNotificationForActivity(params: {
  userId: string | null;
  activity: ActivityEvent;
  reason: NotificationReason;
}): Promise<void> {
  const obsolete = await dbSingleton
    .delete(notifications)
    .where(and(
      eq(notifications.activityId, params.activity.id),
      params.userId ? sql`${notifications.userId} <> ${params.userId}` : sql`true`,
    ))
    .returning({ id: notifications.id, userId: notifications.userId });
  emitDeletedNotifications(obsolete);

  if (!params.userId || params.userId === notificationActorSuppressionId(params.activity) || !params.activity.feedVisible) return;

  const cardId = deriveCardId(params.activity);
  if (!cardId) return;
  const ctx = await loadCardContext(dbSingleton, cardId);
  if (!ctx) return;

  const [row] = await dbSingleton
    .insert(notifications)
    .values({
      userId: params.userId,
      clientId: ctx.clientId,
      activityId: params.activity.id,
      cardId,
      listId: ctx.listId,
      boardId: ctx.boardId,
      workspaceId: ctx.workspaceId,
      reason: params.reason,
    })
    .onConflictDoUpdate({
      target: [notifications.userId, notifications.activityId],
      set: { readAt: null, reason: params.reason },
    })
    .returning();
  if (!row) return;

  const enriched = await enrichNotification(dbSingleton, row.id);
  if (enriched) emitToUser(params.userId, "notification:updated", { notification: enriched });
}

/**
 * The file a notification is about, so the drawer can preview it: an upload, or a thumbs-up on one
 * (whose activity sits on the card with the file in its payload).
 */
function notificationAttachmentId(row: { activity_action: string | null; activity_payload: unknown }): string | null {
  if (row.activity_action !== ACTIVITY_ACTION.ATTACHMENT_ADDED && row.activity_action !== ACTIVITY_ACTION.REACTION_ADDED) return null;
  return (row.activity_payload as { attachmentId?: string } | null)?.attachmentId ?? null;
}

async function enrichNotification(tx: Tx, notificationId: string): Promise<NotificationRow | null> {
  const rows = await enrichNotifications(tx, [notificationId]);
  return rows[0] ?? null;
}

export async function enrichNotifications(
  tx: Tx,
  ids: string[],
): Promise<NotificationRow[]> {
  if (ids.length === 0) return [];
  // Hydration runs for every notification page and realtime notification, and planning this
  // many-join read costs PostgreSQL more than running it. Outside a transaction it runs as a cached
  // prepared statement; the ids are bound as one array so the statement text never varies.
  const database = tx === dbSingleton ? planCachedDb : tx;
  const baseRows = await database
    .select({
      // notification columns
      id: notifications.id,
      userId: notifications.userId,
      clientId: notifications.clientId,
      activityId: notifications.activityId,
      cardId: notifications.cardId,
      checklistItemId: notifications.checklistItemId,
      listId: notifications.listId,
      boardId: notifications.boardId,
      workspaceId: notifications.workspaceId,
      reason: notifications.reason,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      // activity columns (re-select via inner join)
      activity_id: activityEvents.id,
      activity_actorId: activityEvents.actorId,
      activity_actorKind: activityEvents.actorKind,
      activity_apiKeyId: activityEvents.apiKeyId,
      activity_apiKeyName: activityEvents.apiKeyName,
      activity_supportSessionId: activityEvents.supportSessionId,
      activity_supportActorEmail: activityEvents.supportActorEmail,
      activity_agentGrantId: activityEvents.agentGrantId,
      activity_agentName: activityEvents.agentName,
      activity_boardId: activityEvents.boardId,
      activity_clientId: activityEvents.clientId,
      activity_workspaceId: activityEvents.workspaceId,
      activity_entityType: activityEvents.entityType,
      activity_entityId: activityEvents.entityId,
      activity_action: activityEvents.action,
      activity_payload: activityEvents.payload,
      activity_feedVisible: activityEvents.feedVisible,
      activity_coalesceKey: activityEvents.coalesceKey,
      activity_coalescedCount: activityEvents.coalescedCount,
      activity_coalescedUntil: activityEvents.coalescedUntil,
      activity_createdAt: activityEvents.createdAt,
      activity_updatedAt: activityEvents.updatedAt,
      actorName: sql<string | null>`
        case
          when ${activityEvents.actorKind} = 'apiKey' then coalesce(${activityEvents.apiKeyName}, 'API key')
          when ${activityEvents.actorKind} = 'system' then 'Kanera'
          else ${users.displayName}
        end
      `,
      actorAvatarUrl: sql<string | null>`case when ${activityEvents.actorKind} in ('apiKey', 'system') then null else ${users.avatarUrl} end`,
      actorClientId: users.clientId,
      cardTitle: cards.title,
      cardKey: cards.key,
      organisationKey: cards.organisationKey,
      cardCompletedAt: cards.completedAt,
      cardArchivedAt: cards.archivedAt,
      cardDueDateLocalDate: cards.dueDateLocalDate,
      cardDueDateSlot: cards.dueDateSlot,
      cardDueDateTimezone: cards.dueDateTimezone,
      checklistItemText: cardChecklistItems.text,
      checklistItemDueDateLocalDate: cardChecklistItems.dueDateLocalDate,
      checklistItemDueDateSlot: cardChecklistItems.dueDateSlot,
      checklistItemDueDateTimezone: cardChecklistItems.dueDateTimezone,
      // Board membership is the access model, so the recipient's effective role on the notified
      // board is their board_member role (editor/observer) — except org admins, who hold implicit
      // full access and are treated as editors. A null role (no board_member row) means the
      // recipient can no longer act on the board's cards.
      viewerRole: sql<"editor" | "observer" | null>`
        case
          when ${notificationClientMembers.clientRole} in ('owner', 'admin')
            and ${notificationClientMembers.suspendedAt} is null
            and ${notificationClientMembers.removedAt} is null
            then 'editor'
          else ${boardMembers.role}
        end
      `,
      listName: lists.name,
      listColor: lists.color,
      listIcon: lists.icon,
      boardName: boards.name,
      boardIcon: boards.icon,
      boardIconColor: boards.iconColor,
      workspaceName: workspaces.name,
      workspaceIcon: workspaces.icon,
      workspaceAccentColor: workspaces.accentColor,
      workspaceClientId: workspaces.clientId,
      orgName: clients.name,
      orgLogoUrl: clients.logoUrl,
    })
    .from(notifications)
    .leftJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .leftJoin(users, eq(users.id, activityEvents.actorId))
    .innerJoin(notificationUsers, eq(notificationUsers.id, notifications.userId))
    .innerJoin(clients, eq(clients.id, notifications.clientId))
    .leftJoin(notificationClientMembers, and(
      eq(notificationClientMembers.clientId, notifications.clientId),
      eq(notificationClientMembers.userId, notifications.userId),
    ))
    .leftJoin(cards, eq(cards.id, notifications.cardId))
    .leftJoin(cardChecklistItems, eq(cardChecklistItems.id, notifications.checklistItemId))
    .leftJoin(lists, eq(lists.id, notifications.listId))
    .leftJoin(boards, eq(boards.id, notifications.boardId))
    .innerJoin(workspaces, eq(workspaces.id, notifications.workspaceId))
    .leftJoin(
      boardMembers,
      and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, notifications.userId)),
    )
    .where(eqAnyUuid(notifications.id, ids))
    // Tie-break on id so the display order matches the keyset page query in the
    // notifications routes (createdAt alone is not unique).
    .orderBy(desc(notifications.createdAt), desc(notifications.id));

  if (baseRows.length === 0) return [];

  // Attachments and comments are fetched in a follow-up pass so the join above
  // stays a single row per notification.
  const attachmentIds = baseRows
    .map(notificationAttachmentId)
    .filter((v): v is string => Boolean(v));
  const commentIds = baseRows
    .filter((r) => r.activity_entityType === ACTIVITY_ENTITY_TYPE.COMMENT && r.activity_entityId)
    .map((r) => r.activity_entityId!);
  const recipientIds = [...new Set(baseRows.map((r) => r.userId))];
  const [attachmentRows, commentRows, thumbsUpRows] = await Promise.all([
    attachmentIds.length > 0 ? tx
      .select({
        id: cardAttachments.id,
        url: cardAttachments.url,
        thumbnailUrl: cardAttachments.thumbnailUrl,
        mimeType: cardAttachments.mimeType,
        fileName: cardAttachments.fileName,
      })
      .from(cardAttachments)
      .where(inArray(cardAttachments.id, attachmentIds)) : [],
    commentIds.length > 0 ? tx
      .select({ id: comments.id, body: comments.body })
      .from(comments)
      .where(inArray(comments.id, commentIds)) : [],
    // Drives the drawer's one-tap thumbs-up on a comment notification. Only the recipient's own
    // reaction matters there: the button is lit when they reacted (here or from the card), never
    // because someone else did.
    commentIds.length > 0 ? tx
      .select({ commentId: commentReactions.commentId, userId: commentReactions.userId })
      .from(commentReactions)
      .where(and(
        inArray(commentReactions.commentId, commentIds),
        inArray(commentReactions.userId, recipientIds),
        eq(commentReactions.reactionType, "thumbs_up"),
      )) : [],
  ]);
  const attachmentMap = new Map<string, NotificationCardThumbnail>(attachmentRows.map((row) => [row.id, row]));
  const commentBodyMap = new Map(commentRows.map((row) => [row.id, row.body]));
  const thumbsUpKeys = new Set(thumbsUpRows.map((row) => `${row.commentId}|${row.userId}`));

  return baseRows.map((r) => {
    const attachmentId = notificationAttachmentId(r);
    const attachment = attachmentId ? attachmentMap.get(attachmentId) ?? null : null;
    const signedAttachment = attachment ? withSignedMedia(r.workspaceClientId, attachment) : null;
    const commentBody = r.activity_entityType === ACTIVITY_ENTITY_TYPE.COMMENT && r.activity_entityId
      ? commentBodyMap.get(r.activity_entityId) ?? null
      : null;
    // Comment notifications render markdown directly in the drawer, so pasted
    // inline media needs the same signed URL treatment as card descriptions.
    const signedCommentBody = signEmbeddedMediaUrls(commentBody, r.workspaceClientId);
    return withSignedMedia(r.workspaceClientId, {
      id: r.id,
      userId: r.userId,
      clientId: r.clientId,
      activityId: r.activityId,
      cardId: r.cardId,
      checklistItemId: r.checklistItemId,
      listId: r.listId,
      boardId: r.boardId,
      workspaceId: r.workspaceId,
      reason: r.reason,
      readAt: r.readAt,
      createdAt: r.createdAt,
      activity: r.activity_id
        ? {
          id: r.activity_id,
          actorId: r.activity_actorId!,
          actorKind: r.activity_actorKind!,
          apiKeyId: r.activity_apiKeyId,
          apiKeyName: r.activity_apiKeyName,
          supportSessionId: r.activity_supportSessionId,
          supportActorEmail: r.activity_supportActorEmail,
          agentGrantId: r.activity_agentGrantId,
          agentName: r.activity_agentName,
          boardId: r.activity_boardId,
          clientId: r.activity_clientId,
          workspaceId: r.activity_workspaceId!,
          entityType: r.activity_entityType!,
          entityId: r.activity_entityId!,
          action: r.activity_action!,
          payload: r.activity_payload!,
          feedVisible: r.activity_feedVisible!,
          coalesceKey: r.activity_coalesceKey,
          coalescedCount: r.activity_coalescedCount!,
          coalescedUntil: r.activity_coalescedUntil,
          createdAt: r.activity_createdAt!,
          updatedAt: r.activity_updatedAt!,
        }
        : null,
      actorName: r.actorName,
      actorAvatarUrl: r.actorClientId ? signedAvatarUrl(r.actorClientId, r.actorAvatarUrl) : null,
      cardTitle: r.cardTitle,
      cardKey: r.cardKey,
      organisationKey: r.organisationKey,
      cardCompletedAt: r.cardCompletedAt,
      cardArchivedAt: r.cardArchivedAt,
      cardDueDateLocalDate: r.cardDueDateLocalDate,
      cardDueDateSlot: r.cardDueDateSlot,
      cardDueDateTimezone: r.cardDueDateTimezone,
      checklistItemText: r.checklistItemText,
      checklistItemDueDateLocalDate: r.checklistItemDueDateLocalDate,
      checklistItemDueDateSlot: r.checklistItemDueDateSlot,
      checklistItemDueDateTimezone: r.checklistItemDueDateTimezone,
      viewerRole: r.viewerRole,
      listName: r.listName,
      listColor: r.listColor,
      listIcon: r.listIcon,
      boardName: r.boardName,
      boardIcon: r.boardIcon,
      boardIconColor: r.boardIconColor,
      workspaceName: r.workspaceName,
      workspaceIcon: r.workspaceIcon,
      workspaceAccentColor: r.workspaceAccentColor,
      orgName: r.orgName,
      orgLogoUrl: withSignedMedia(r.clientId, { logoUrl: r.orgLogoUrl }).logoUrl,
      attachment: signedAttachment,
      commentBody: signedCommentBody,
      viewerThumbsUp: commentBody !== null && thumbsUpKeys.has(`${r.activity_entityId}|${r.userId}`),
    });
  });
}

/**
 * Re-sends a user's own notifications about a comment after they react to it or take the reaction
 * back, so every open drawer (other tabs, other devices) shows their thumbs-up state live. The
 * board's `comment:reaction:*` events only reach people viewing that board, never the inbox.
 */
export async function emitCommentNotificationsUpdated(userId: string, commentId: string): Promise<void> {
  const rows = await dbSingleton
    .select({ id: notifications.id })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .innerJoin(cards, eq(cards.id, notifications.cardId))
    .where(and(
      eq(notifications.userId, userId),
      eq(activityEvents.entityType, ACTIVITY_ENTITY_TYPE.COMMENT),
      eq(activityEvents.entityId, commentId),
      inboxVisibleNotificationCondition(),
    ));
  if (rows.length === 0) return;
  const enriched = await enrichNotifications(dbSingleton, rows.map((row) => row.id));
  await emitToUsersDurable("notification:updated", enriched.map((row) => ({ userId: row.userId, payload: { notification: row } })));
}

export async function clearOverdueNotificationsForCards(
  tx: Tx,
  cardIds: string[],
): Promise<void> {
  if (cardIds.length === 0) return;
  // Completing/archiving a card also clears any of its checklist-item overdue
  // notifications so they don't linger after the card is no longer active.
  const deleted = await tx
    .delete(notifications)
    .where(and(
      inArray(notifications.cardId, cardIds),
      inArray(notifications.reason, [NOTIFICATION_REASON.OVERDUE, NOTIFICATION_REASON.CHECKLIST_ITEM_OVERDUE]),
    ))
    .returning({ id: notifications.id, userId: notifications.userId });
  await enqueueDeletedNotifications(tx, deleted);
}

export async function clearOverdueChecklistItemNotifications(
  tx: Tx,
  checklistItemIds: string[],
): Promise<void> {
  if (checklistItemIds.length === 0) return;
  const deleted = await tx
    .delete(notifications)
    .where(and(
      inArray(notifications.checklistItemId, checklistItemIds),
      eq(notifications.reason, NOTIFICATION_REASON.CHECKLIST_ITEM_OVERDUE),
    ))
    .returning({ id: notifications.id, userId: notifications.userId });
  await enqueueDeletedNotifications(tx, deleted);
}

export async function clearNotificationsForRevokedAccess(
  tx: Tx,
  params: { userId: string; clientId?: string; workspaceIds?: string[]; boardIds?: string[] },
): Promise<void> {
  const workspaceFilter = params.workspaceIds ? params.workspaceIds.filter(Boolean) : null;
  const boardFilter = params.boardIds ? params.boardIds.filter(Boolean) : null;
  if (workspaceFilter?.length === 0 && boardFilter?.length === 0) return;

  const scopeFilter = params.clientId
    ? eq(notifications.clientId, params.clientId)
    : workspaceFilter || boardFilter
    ? or(
      workspaceFilter?.length ? inArray(notifications.workspaceId, workspaceFilter) : undefined,
      boardFilter?.length ? inArray(notifications.boardId, boardFilter) : undefined,
    )
    : sql`true`;

  // Access revocation is stronger than notification read state: once the user
  // leaves the workspace/org, old card links must disappear from their inbox.
  const deleted = await tx
    .delete(notifications)
    .where(and(
      eq(notifications.userId, params.userId),
      scopeFilter,
    ))
    .returning({ id: notifications.id, userId: notifications.userId });
  await enqueueDeletedNotifications(tx, deleted);
}

/** Capture recipients before a board/workspace cascade erases their notification rows. */
export async function clearNotificationsForScope(tx: Tx, scope: { boardId: string } | { workspaceId: string } | { clientId: string }): Promise<void> {
  const deleted = await tx.delete(notifications)
    .where("boardId" in scope ? eq(notifications.boardId, scope.boardId) : "workspaceId" in scope ? eq(notifications.workspaceId, scope.workspaceId) : eq(notifications.clientId, scope.clientId))
    .returning({ id: notifications.id, userId: notifications.userId });
  await enqueueDeletedNotifications(tx, deleted);
}

/**
 * Comment, mention and reaction notifications all hang off an activity keyed to the comment, and
 * render the comment's current body. Once the comment is gone they would claim someone "commented"
 * with nothing to show, so they leave every inbox with it.
 */
export async function clearNotificationsForComments(tx: Tx, commentIds: string[]): Promise<void> {
  if (commentIds.length === 0) return;
  const deleted = await tx.delete(notifications)
    .where(inArray(notifications.activityId, tx
      .select({ id: activityEvents.id })
      .from(activityEvents)
      .where(and(
        eq(activityEvents.entityType, ACTIVITY_ENTITY_TYPE.COMMENT),
        inArray(activityEvents.entityId, commentIds),
      ))))
    .returning({ id: notifications.id, userId: notifications.userId });
  await enqueueDeletedNotifications(tx, deleted);
}

export type DeletedNotificationRef = { id: string; userId: string };

export type RelocatedNotifications = {
  updatedIds: string[];
  deleted: DeletedNotificationRef[];
};

export async function relocateNotificationsForCard(
  tx: Tx,
  params: {
    cardId: string;
    boardId: string;
    listId: string;
    workspaceId: string;
    clientId: string;
  },
): Promise<RelocatedNotifications> {
  // Watches and existing inbox rows must obey the same destination viewing rights. Observer
  // watches remain valid; assignment eligibility would incorrectly remove them. Inactive org
  // membership overrides a stale board grant, matching assertBoardAccess.
  const eligibleViewers = tx.select({ userId: users.id }).from(users)
    .leftJoin(clientMembers, and(eq(clientMembers.clientId, params.clientId), eq(clientMembers.userId, users.id)))
    .leftJoin(boardMembers, and(eq(boardMembers.boardId, params.boardId), eq(boardMembers.userId, users.id)))
    .where(and(
      isNull(clientMembers.suspendedAt),
      isNull(clientMembers.removedAt),
      or(
        inArray(clientMembers.clientRole, ["owner", "admin"]),
        and(isNotNull(boardMembers.role), or(
          eq(boardMembers.assignedItemsOnly, false),
          assignedCardVisibility(users.id, sql`${params.cardId}`),
        )),
      ),
    ));
  // Remove subscriptions even when the watcher has no inbox rows yet; otherwise the next comment
  // or due-date sweep can create a notification for a card they can no longer open.
  await tx.delete(cardWatchers).where(and(
    eq(cardWatchers.cardId, params.cardId), notInArray(cardWatchers.userId, eligibleViewers),
  ));
  const candidates = await tx.select({
    id: notifications.id,
    canView: sql<boolean>`${notifications.userId} in (${eligibleViewers})`,
  }).from(notifications).where(eq(notifications.cardId, params.cardId));
  const retainedIds = candidates.filter((row) => row.canView).map((row) => row.id);
  const removedIds = candidates.filter((row) => !row.canView).map((row) => row.id);

  // Notification scope is actionable card context, not immutable event history. Moving a card
  // must move its existing inbox rows too, otherwise the source board keeps a badge whose link
  // points at a card that is no longer there. Board-specific guests lose the rows instead.
  const deleted = removedIds.length > 0
    ? await tx
      .delete(notifications)
      .where(inArray(notifications.id, removedIds))
      .returning({ id: notifications.id, userId: notifications.userId })
    : [];
  const updated = retainedIds.length > 0
    ? await tx
      .update(notifications)
      .set({
        clientId: params.clientId,
        boardId: params.boardId,
        listId: params.listId,
        workspaceId: params.workspaceId,
      })
      .where(inArray(notifications.id, retainedIds))
      .returning({ id: notifications.id })
    : [];
  return { updatedIds: updated.map((row) => row.id), deleted };
}

export async function emitRelocatedNotifications(result: RelocatedNotifications): Promise<void> {
  emitDeletedNotifications(result.deleted);
  const updated = await enrichNotifications(dbSingleton, result.updatedIds);
  for (const notification of updated) {
    emitToUser(notification.userId, "notification:updated", { notification });
  }
}

export async function clearNotificationsForCards(tx: Tx, cardIds: string[]): Promise<DeletedNotificationRef[]> {
  const uniqueCardIds = [...new Set(cardIds.filter(Boolean))];
  if (uniqueCardIds.length === 0) return [];

  // Archiving is deletion-equivalent: remove the rows rather than marking them
  // read so they also disappear from the recipient's "All" notification feed.
  // The caller emits these refs only after its transaction commits; broadcasting
  // here would let clients refresh badge counts while the deleted rows are visible.
  return tx
    .delete(notifications)
    .where(inArray(notifications.cardId, uniqueCardIds))
    .returning({ id: notifications.id, userId: notifications.userId });
}

export function emitDeletedNotifications(deleted: DeletedNotificationRef[]): void {
  if (deleted.length === 0) return;
  const deletedIdsByUser = new Map<string, string[]>();
  for (const row of deleted) {
    const ids = deletedIdsByUser.get(row.userId) ?? [];
    ids.push(row.id);
    deletedIdsByUser.set(row.userId, ids);
  }
  for (const [userId, notificationIds] of deletedIdsByUser) {
    emitToUser(userId, "notification:deleted", { notificationIds });
  }
}

export async function enqueueDeletedNotifications(tx: Tx, deleted: DeletedNotificationRef[]): Promise<void> {
  const byUser = new Map<string, string[]>();
  // A retained activity can own thousands of inbox rows. Append in place so a cleanup does not
  // copy a growing recipient array on every row (quadratic allocation on one large inbox).
  for (const row of deleted) {
    const ids = byUser.get(row.userId);
    if (ids) ids.push(row.id);
    else byUser.set(row.userId, [row.id]);
  }
  if (byUser.size === 0) return;
  // Persist with the deletion: the dispatcher cannot see this event until commit, and rollback
  // removes it too. Broadcasting inside the transaction let badge refreshes read pre-delete rows.
  // These are deletions, not reads; they must disappear from All and Agent as well as Unread.
  await tx.insert(directRealtimeOutbox).values([...byUser].map(([userId, notificationIds]) => ({
    scope: "user" as const, userId, eventType: "notification:deleted" as const,
    payload: { notificationIds },
  })));
}

// The unread badge is polled by every open tab, so its query is prepared once rather than rebuilt
// by drizzle on each request (see the matching badge queries in notification-feed.ts).
const unreadNotificationCountQuery = dbSingleton
  .select({ c: sql<number>`count(*)::int` })
  .from(notifications)
  .leftJoin(cards, eq(cards.id, notifications.cardId))
  .where(and(
    eq(notifications.userId, sql.placeholder("userId")),
    sql`${notifications.readAt} is null`,
    inboxVisibleNotificationCondition(),
  ))
  .prepare("unreadNotificationCount");

export async function countUnreadNotifications(userId: string): Promise<number> {
  const [row] = await unreadNotificationCountQuery.execute({ userId });
  return row?.c ?? 0;
}
