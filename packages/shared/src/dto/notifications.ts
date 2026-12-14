import { offsetTimestamp } from "./_dates.js";
import { z } from "zod";
import { ianaTimeZone } from "./_time-zone.js";
import type { ActivityEvent } from "../schema/activity-event.js";
import type { Notification, NotificationReason } from "../schema/notification.js";
import type { CardDueDateSlot } from "../lib/due-date-slots.js";

export const NOTIFICATION_SETTING_TYPES = [
  "cardAssigned",
  "cardCommentAdded",
  "commentMentioned",
  "cardDueDateChanged",
  "cardOverdue",
  "cardReminder",
  "reactionAdded",
  "cardDependency",
] as const;
export type NotificationSettingType = (typeof NOTIFICATION_SETTING_TYPES)[number];

export const notificationChannelSettings = z.object({
  email: z.boolean(),
  push: z.boolean(),
  ntfy: z.boolean(),
  gotify: z.boolean(),
  webhook: z.boolean(),
});

export const notificationSettingsMatrix = z.object({
  cardAssigned: notificationChannelSettings,
  cardCommentAdded: notificationChannelSettings,
  commentMentioned: notificationChannelSettings,
  cardDueDateChanged: notificationChannelSettings,
  cardOverdue: notificationChannelSettings,
  cardReminder: notificationChannelSettings,
  reactionAdded: notificationChannelSettings,
  cardDependency: notificationChannelSettings,
});

export const notificationWorkspaceRule = z.object({
  workspaceId: z.uuid(),
  paused: z.boolean(),
  types: notificationSettingsMatrix,
});
export type NotificationWorkspaceRule = z.infer<typeof notificationWorkspaceRule>;

export const putNotificationWorkspaceRuleBody = notificationWorkspaceRule.omit({ workspaceId: true });
export type PutNotificationWorkspaceRuleBody = z.infer<typeof putNotificationWorkspaceRuleBody>;

export const updateNotificationSettingsBody = z.object({
  emailEnabled: z.boolean().optional(),
  pushEnabled: z.boolean().optional(),
  watchedActivityOutbound: z.boolean().optional(),
  lifecycleEmail: z.boolean().optional(),
  personalChannels: z.object({
    ntfy: z.object({
      enabled: z.boolean().optional(),
      serverUrl: z.string().trim().max(2048).nullable().optional(),
      topic: z.string().trim().max(256).nullable().optional(),
      token: z.string().max(4096).nullable().optional(),
    }).optional(),
    gotify: z.object({
      enabled: z.boolean().optional(),
      serverUrl: z.string().trim().max(2048).nullable().optional(),
      token: z.string().max(4096).nullable().optional(),
    }).optional(),
    webhook: z.object({
      enabled: z.boolean().optional(),
      url: z.string().trim().max(2048).nullable().optional(),
    }).optional(),
  }).optional(),
  types: z.object({
    cardAssigned: notificationChannelSettings.partial().optional(),
    cardCommentAdded: notificationChannelSettings.partial().optional(),
    commentMentioned: notificationChannelSettings.partial().optional(),
    cardDueDateChanged: notificationChannelSettings.partial().optional(),
    cardOverdue: notificationChannelSettings.partial().optional(),
    cardReminder: notificationChannelSettings.partial().optional(),
    reactionAdded: notificationChannelSettings.partial().optional(),
    cardDependency: notificationChannelSettings.partial().optional(),
  }).optional(),
});
export type UpdateNotificationSettingsBody = z.infer<typeof updateNotificationSettingsBody>;

export const notificationSettingsResponse = z.object({
  userId: z.uuid(),
  emailEnabled: z.boolean(),
  pushEnabled: z.boolean(),
  watchedActivityOutbound: z.boolean(),
  lifecycleEmail: z.boolean(),
  types: notificationSettingsMatrix,
  push: z.object({
    status: z.enum(["enabled", "org-disabled", "system-disabled"]),
    registrationEnabled: z.boolean(),
    enabled: z.boolean(),
    publicKey: z.string().min(1).nullable(),
  }),
  personalChannels: z.object({
    destinationPolicy: z.enum(["public-https", "private-network-allowed"]),
    ntfy: z.object({
      enabled: z.boolean(),
      configured: z.boolean(),
      serverUrl: z.string().nullable(),
      topic: z.string().nullable(),
      tokenConfigured: z.boolean(),
    }),
    gotify: z.object({
      enabled: z.boolean(),
      configured: z.boolean(),
      serverUrl: z.string().nullable(),
      tokenConfigured: z.boolean(),
    }),
    webhook: z.object({
      enabled: z.boolean(),
      configured: z.boolean(),
      url: z.string().nullable(),
      secretConfigured: z.boolean(),
    }),
  }),
  generatedWebhookSecret: z.string().optional(),
  workspaceRules: z.array(notificationWorkspaceRule),
});

export interface NotificationSettingsResponse {
  emailEnabled: boolean;
  pushEnabled: boolean;
  watchedActivityOutbound: boolean;
  lifecycleEmail: boolean;
  types: z.infer<typeof notificationSettingsMatrix>;
  push: {
    status: "enabled" | "org-disabled" | "system-disabled";
    registrationEnabled: boolean;
    enabled: boolean;
    publicKey: string | null;
  };
  personalChannels: {
    destinationPolicy: "public-https" | "private-network-allowed";
    ntfy: { enabled: boolean; configured: boolean; serverUrl: string | null; topic: string | null; tokenConfigured: boolean };
    gotify: { enabled: boolean; configured: boolean; serverUrl: string | null; tokenConfigured: boolean };
    webhook: { enabled: boolean; configured: boolean; url: string | null; secretConfigured: boolean };
  };
  generatedWebhookSecret?: string;
  workspaceRules: NotificationWorkspaceRule[];
}

export const personalNotificationChannel = z.enum(["ntfy", "gotify", "webhook"]);
export type PersonalNotificationChannel = z.infer<typeof personalNotificationChannel>;

export const personalNotificationTestResponse = z.object({
  channel: personalNotificationChannel,
  delivered: z.boolean(),
  error: z.string().nullable(),
});
export type PersonalNotificationTestResponse = z.infer<typeof personalNotificationTestResponse>;

// Accept previously issued timestamp-only and empty-id cursors, but never pass an
// empty string into a PostgreSQL UUID comparison. Keep the wire value opaque.
const notificationCursor = z.string().min(1).max(200).superRefine((raw, ctx) => {
  const parts = raw.split("|");
  if (parts.length > 2 || !offsetTimestamp.safeParse(parts[0]).success
    || (parts[1] && !z.uuid().safeParse(parts[1]).success)) {
    ctx.addIssue({ code: "custom" });
  }
});

export function decodeNotificationCursor(raw: string): { createdAt: Date; timestamp: string; id: string | null } {
  const [timestamp, id] = notificationCursor.parse(raw).split("|");
  return { createdAt: new Date(timestamp!), timestamp: timestamp!, id: id || null };
}

export const listNotificationsQuery = z.object({
  cursor: notificationCursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  includeRead: z.preprocess((value) => value === "true" ? true : value === "false" ? false : value, z.boolean()).default(false),
  // The drawer's Agent tab: only notifications whose activity was performed by an AI agent acting
  // for someone. Combines with includeRead so the tab can show the agent's read history too.
  agentOnly: z.preprocess((value) => value === "true" ? true : value === "false" ? false : value, z.boolean()).default(false),
  // The drawer's Mentions tab: only notifications that exist because someone @-mentioned the viewer
  // (reason `mentioned`), read and unread, so the tab doubles as a history of who asked for them.
  mentionsOnly: z.preprocess((value) => value === "true" ? true : value === "false" ? false : value, z.boolean()).default(false),
  boardId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  q: z.string().trim().min(1).max(200).optional(),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuery>;

// Public-API inbox for agents that poll instead of holding a socket or webhook. It reads forward from
// an opaque cursor (oldest first), so a poll loop never misses or repeats a row.
export const notificationInboxQuery = z.object({
  since: notificationCursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  includeSelf: z.preprocess((value) => value === "true" ? true : value === "false" ? false : value, z.boolean()).default(false),
});
export type NotificationInboxQuery = z.infer<typeof notificationInboxQuery>;

export interface NotificationInboxItem {
  id: string;
  createdAt: string;
  reason: NotificationReason;
  read: boolean;
  /** One line, the same wording as the web inbox and push: "Priya commented: …". */
  summary: string;
  action: string | null;
  actor: {
    userId: string | null;
    name: string | null;
    kind: string;
    /** Set when an AI agent acted for the named person. */
    agentName: string | null;
    /** The polling connection caused this itself. */
    self: boolean;
  } | null;
  card: { id: string; key: string; title: string; url: string } | null;
  board: { id: string; name: string | null } | null;
  commentExcerpt: string | null;
}

export interface NotificationInboxPage {
  items: NotificationInboxItem[];
  /** Pass back as `since` on the next poll. Always present, even when items is empty. */
  cursor: string;
  hasMore: boolean;
}

export const notificationGroupBy = z.enum(["day", "board", "user", "organisation"]);
export type NotificationGroupBy = z.infer<typeof notificationGroupBy>;

export const notificationGroupCountsQuery = listNotificationsQuery
  .omit({ cursor: true, limit: true })
  .extend({
    groupBy: notificationGroupBy.default("day"),
    timeZone: ianaTimeZone,
  });
export type NotificationGroupCountsQuery = z.infer<typeof notificationGroupCountsQuery>;

export interface NotificationGroupCount {
  key: string;
  count: number;
}

export interface NotificationGroupCountsResponse {
  groups: NotificationGroupCount[];
}

export const markNotificationsReadBody = z.object({
  notificationIds: z.array(z.uuid()).min(1),
});
export type MarkNotificationsReadBody = z.infer<typeof markNotificationsReadBody>;

export const markAllNotificationsReadBody = z.object({
  // The drawer's Agent and Mentions tabs clear only the notifications they list, matching the feed's
  // `agentOnly` / `mentionsOnly` filters; every other tab clears the whole inbox.
  agentOnly: z.boolean().default(false),
  mentionsOnly: z.boolean().default(false),
});
export type MarkAllNotificationsReadBody = z.infer<typeof markAllNotificationsReadBody>;

// One drawer band's "mark read" (a day, board, person or organisation). It carries the drawer's current
// tab and filters so it clears exactly what the band lists, the band's key as `group-counts` returns
// it, and the viewer's time zone so a day band's midnight is the one the band was drawn with.
export const markNotificationGroupReadBody = listNotificationsQuery
  .pick({ agentOnly: true, mentionsOnly: true, boardId: true, actorId: true, q: true })
  .extend({
    groupBy: notificationGroupBy,
    key: z.string().min(1).max(300),
    timeZone: ianaTimeZone,
  });
export type MarkNotificationGroupReadBody = z.infer<typeof markNotificationGroupReadBody>;

export interface NotificationCardThumbnail {
  id: string;
  url: string;
  thumbnailUrl: string | null;
  mimeType: string;
  fileName: string;
}

export type NotificationRow = Notification & {
  /** The server matched this row against the active search, including historical card-key aliases. */
  searchMatched?: boolean;
  reason: NotificationReason;
  activity: ActivityEvent | null;
  actorName: string | null;
  actorAvatarUrl: string | null;
  cardTitle: string | null;
  cardKey: string | null;
  organisationKey: string | null;
  cardCompletedAt: Date | null;
  cardArchivedAt: Date | null;
  cardDueDateLocalDate: string | null;
  cardDueDateSlot: CardDueDateSlot | null;
  cardDueDateTimezone: string | null;
  checklistItemText: string | null;
  checklistItemDueDateLocalDate: string | null;
  checklistItemDueDateSlot: CardDueDateSlot | null;
  checklistItemDueDateTimezone: string | null;
  viewerRole: "editor" | "observer" | null;
  listName: string | null;
  listColor: string | null;
  listIcon: string | null;
  boardName: string | null;
  boardIcon: string | null;
  boardIconColor: string | null;
  workspaceName: string | null;
  workspaceIcon: string | null;
  workspaceAccentColor: string | null;
  orgName: string;
  orgLogoUrl: string | null;
  attachment: NotificationCardThumbnail | null;
  commentBody: string | null;
  /** The recipient has given the notification's comment a thumbs-up. Always false without a comment. */
  viewerThumbsUp: boolean;
};

export interface NotificationsPage {
  items: NotificationRow[];
  nextCursor: string | null;
  unreadCount: number;
}

export interface WatcherUser {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
}

/** Drives the Agent and Mentions tabs in the notifications drawer: each is hidden entirely while its `total` is 0. */
export interface NotificationFeedCounts {
  total: number;
  unread: number;
}

/** Combined notification badge/drawer counts returned in one round trip instead of six parallel requests. */
export interface NotificationSummaryResponse {
  unreadCount: number;
  boardUnreadCounts: Array<{ boardId: string; count: number }>;
  cardUnreadCounts: Array<{ cardId: string; count: number }>;
  mentionCounts: NotificationFeedCounts;
  agentCounts: NotificationFeedCounts;
  orgUnreadCounts: Array<{ clientId: string; count: number }>;
}

export const emailUnsubscribeBody = z.object({
  token: z.string().min(1).max(512),
});
export type EmailUnsubscribeBody = z.infer<typeof emailUnsubscribeBody>;
