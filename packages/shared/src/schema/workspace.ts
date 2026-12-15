import { iconText } from "./_icon-text.js";
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { COLOR_TOKENS } from "../lib/colors.js";
import { DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS, DEFAULT_IN_PROGRESS_ALERT_DAYS, DEFAULT_INACTIVE_CARDS_DAYS } from "../lib/workspace-defaults.js";
import { valueIn } from "./_value-check.js";
import { clients } from "./client.js";

export const WORKSPACE_KINDS = ["standard", "board"] as const;
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number];

export const CARD_KEY_PREFIX_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;

export const workspaces = pgTable(
  "workspace",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // The empty defaults are consumed by the database insert trigger for internal/test tooling that
    // inserts workspaces directly. Product creation routes reserve an explicit prefix first.
    cardKeyPrefix: text("card_key_prefix").notNull().default(""),
    // Allocation is intentionally internal: API workspace shapes omit this monotonically increasing
    // counter while the database locks the row to hand out contiguous ranges.
    lastCardNumber: integer("last_card_number").notNull().default(0),
    // kind='board' is a hidden one-board workspace presented as a standalone board. The one-board
    // invariant is enforced in routes because a boards constraint cannot reference workspace.kind;
    // kind stays flippable so a future conversion can expose the workspace without restructuring it.
    kind: text("kind", { enum: WORKSPACE_KINDS }).notNull().default("standard"),
    icon: iconText("icon", "rocket").default("rocket"),
    accentColor: text("accent_color", { enum: COLOR_TOKENS }),
    completedCardsActiveDays: integer("completed_cards_active_days").notNull().default(DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS),
    inactiveCardsDays: integer("inactive_cards_days").notNull().default(DEFAULT_INACTIVE_CARDS_DAYS),
    // Time in progress past this many days is flagged on cards and table rows, and fires the
    // card_in_progress_too_long automation trigger. Workspace-wide rather than per list because a
    // card's time in progress is one continuous stint across every in-progress list. 0 turns it off.
    inProgressAlertDays: integer("in_progress_alert_days").notNull().default(DEFAULT_IN_PROGRESS_ALERT_DAYS),
    // IANA time zone whose working hours (09:00-17:00, Monday to Friday) time in progress counts.
    // Defaults to the creator's zone; the database falls back to UTC for a zone it does not know.
    timeZone: text("time_zone").notNull().default("UTC"),
    // Board linking is configured on the workspace so standard workspaces and the hidden workspace
    // behind a standalone board follow the same governance and cleanup path.
    boardLinkingEnabled: boolean("board_linking_enabled").notNull().default(true),
    // Notes follow the same pattern: one switch on the workspace covers its boards' notes and, for a
    // standalone board, the hidden workspace's. Disabling hides notes everywhere and blocks the notes
    // API, but keeps every row so re-enabling restores them untouched.
    notesEnabled: boolean("notes_enabled").notNull().default(true),
    // Optional planning features (see `@kanera/shared/workspace-features`). Each is effective only
    // while the organisation's switch of the same name is also on; off hides the feature and closes
    // its API but keeps the data. In progress has a third, per-board switch beneath this one.
    dependenciesEnabled: boolean("dependencies_enabled").notNull().default(true),
    timelineEnabled: boolean("timeline_enabled").notNull().default(true),
    inProgressEnabled: boolean("in_progress_enabled").notNull().default(true),
    // Auto-queue: due dates feed assignees' "Up next" queues (see `apps/api/src/lib/auto-queue.ts`).
    // Keyed on the *card's* workspace, not the queue's owner, because one queue holds cards from
    // many workspaces (and guest organisations); each workspace decides for its own cards. On by
    // default, existing workspaces included: due dates already imply the order, and an admin can
    // turn it off where people curate their queues entirely by hand.
    autoQueueEnabled: boolean("auto_queue_enabled").notNull().default(true),
    // Set when a downgrade-to-free archives a workspace beyond the free cap (mirrors boards.archivedAt).
    // Archived workspaces are hidden from listings and excluded from plan-limit counts.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("workspaces_kind_ck", valueIn(t.kind, WORKSPACE_KINDS)),
    check("workspaces_card_key_prefix_ck", sql`${t.cardKeyPrefix} ~ '^[A-Z][A-Z0-9]{1,9}$'`),
    check("workspaces_last_card_number_ck", sql`${t.lastCardNumber} >= 0`),
    check("workspaces_accent_color_ck", valueIn(t.accentColor, COLOR_TOKENS)),
    // Human prefixes only compete with workspaces in the same organisation. The organisation's
    // opaque route key supplies the globally unambiguous part of a copied card URL.
    uniqueIndex("workspaces_client_id_card_key_prefix_key").on(t.clientId, t.cardKeyPrefix),
    index("workspaces_client_id_idx").on(t.clientId),
  ],
);

export type Workspace = typeof workspaces.$inferSelect;
