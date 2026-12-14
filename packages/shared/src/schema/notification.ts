import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { valueIn } from "./_value-check.js";
import { activityEvents } from "./activity-event.js";
import { boards } from "./board.js";
import { cards } from "./card.js";
import { cardChecklistItems } from "./card-checklist.js";
import { clients } from "./client.js";
import { lists } from "./list.js";
import { users } from "./user.js";
import { workspaces } from "./workspace.js";

export const NOTIFICATION_REASONS = ["assigned", "watching", "mentioned", "overdue", "checklist_item_overdue", "board_member_left", "reminder", "reacted", "dependency"] as const;
export type NotificationReason = (typeof NOTIFICATION_REASONS)[number];
export const NOTIFICATION_REASON = {
  BOARD_MEMBER_LEFT: "board_member_left",
  ASSIGNED: "assigned",
  WATCHING: "watching",
  MENTIONED: "mentioned",
  OVERDUE: "overdue",
  CHECKLIST_ITEM_OVERDUE: "checklist_item_overdue",
  REMINDER: "reminder",
  REACTED: "reacted",
  // A watched card was marked as blocked by another card, or as blocking one; or an assigned or
  // watched card's last blocker closed, handing the work over (activity `blockers:cleared`), or a
  // blocker was reopened so the card is blocked again (`blockers:reopened`).
  DEPENDENCY: "dependency",
} as const satisfies Record<string, NotificationReason>;

export const notifications = pgTable(
  "notification",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    activityId: uuid("activity_id")
      .references(() => activityEvents.id, { onDelete: "cascade" }),
    cardId: uuid("card_id").references(() => cards.id, { onDelete: "cascade" }),
    checklistItemId: uuid("checklist_item_id").references(() => cardChecklistItems.id, { onDelete: "cascade" }),
    listId: uuid("list_id").references(() => lists.id, { onDelete: "set null" }),
    boardId: uuid("board_id").references(() => boards.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    reason: text("reason", { enum: NOTIFICATION_REASONS }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("notifications_reason_ck", valueIn(t.reason, NOTIFICATION_REASONS)),
    // Include the UUID tie-break so LIMIT can stop on the exact inbox ordering. Replace the
    // shorter user/time index rather than maintaining two indexes with the same leading columns.
    index("notifications_user_id_created_at_id_idx").on(t.userId, t.createdAt.desc(), t.id.desc()),
    index("notifications_user_id_unread_idx")
      .on(t.userId, t.createdAt)
      .where(sql`${t.readAt} is null`),
    index("notifications_user_client_created_idx").on(t.userId, t.clientId, t.createdAt),
    index("notifications_user_client_unread_idx")
      .on(t.userId, t.clientId, t.createdAt)
      .where(sql`${t.readAt} is null`),
    // Activity coalescing and retention delete by activity id without a recipient filter.
    index("notifications_activity_id_idx")
      .on(t.activityId)
      .where(sql`${t.activityId} is not null`),
    // Card archive/delete cleanup clears every recipient's rows in one operation.
    index("notifications_card_id_idx")
      .on(t.cardId)
      .where(sql`${t.cardId} is not null`),
    // Checklist completion/deletion likewise clears notifications across recipients.
    index("notifications_checklist_item_id_idx")
      .on(t.checklistItemId)
      .where(sql`${t.checklistItemId} is not null`),
    // Retention sweeps prune by read_at and created_at without a recipient filter, and board/workspace
    // cascades otherwise scan notifications when a board or workspace is deleted.
    index("notifications_created_at_idx").on(t.createdAt),
    index("notifications_read_at_idx")
      .on(t.readAt)
      .where(sql`${t.readAt} is not null`),
    index("notifications_board_id_idx")
      .on(t.boardId)
      .where(sql`${t.boardId} is not null`),
    index("notifications_workspace_id_idx").on(t.workspaceId),
    uniqueIndex("notifications_user_activity_uniq").on(t.userId, t.activityId),
    uniqueIndex("notifications_overdue_user_card_uniq")
      .on(t.userId, t.cardId)
      .where(sql`${t.reason} = 'overdue' and ${t.cardId} is not null`),
    uniqueIndex("notifications_checklist_item_overdue_uniq")
      .on(t.userId, t.checklistItemId)
      .where(sql`${t.reason} = 'checklist_item_overdue' and ${t.checklistItemId} is not null`),
  ],
);

export type Notification = typeof notifications.$inferSelect;
