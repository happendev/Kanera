import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { tsvector } from "./_tsvector.js";
import { valueIn } from "./_value-check.js";
import { boards } from "./board.js";
import { clients } from "./client.js";
import { lists } from "./list.js";
import { users } from "./user.js";
import { workspaces } from "./workspace.js";
import { CARD_DUE_DATE_SLOTS, type CardDueDateSlot } from "../lib/due-date-slots.js";
import type { CardRecurrence } from "../lib/recurrence.js";

// Re-exported so existing `@kanera/shared/schema` consumers are unaffected; the values live in
// the dependency-free lib module because the web bundle and MCP server need them without drizzle.
export { CARD_DUE_DATE_SLOTS, type CardDueDateSlot };

export const cards = pgTable(
  "card",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    clientToken: uuid("client_token"),
    // Owned by card/detail-child triggers: advances in the transaction of every write to the card or
    // its detail rows (a read's background link repair included), never on a read itself. A per-card
    // counter stays far below 2^53, so a plain number is safe; the wire carries it as a string.
    detailRevision: bigint("detail_revision", { mode: "number" }).notNull().default(1),
    // Direct insert tooling may omit these fields; a BEFORE INSERT trigger derives and allocates
    // them atomically. Product paths use the range allocator and provide all three explicitly.
    workspaceId: uuid("workspace_id").notNull().default(sql`null`).references(() => workspaces.id, { onDelete: "cascade" }),
    // Denormalized immutable routing namespace. Keeping it on the card makes every API, realtime,
    // export, and notification shape capable of constructing the canonical URL without extra joins.
    organisationKey: text("organisation_key").notNull().default(sql`null`).references(() => clients.routeKey),
    number: integer("number").notNull().default(sql`null`),
    key: text("key").notNull().default(sql`null`),
    listId: uuid("list_id")
      .notNull()
      .references(() => lists.id, { onDelete: "cascade" }),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    position: numeric("position", { precision: 20, scale: 10 }).notNull(),
    dueDateLocalDate: date("due_date_local_date", { mode: "string" }),
    dueDateSlot: text("due_date_slot", { enum: CARD_DUE_DATE_SLOTS }),
    dueDateTimezone: text("due_date_timezone"),
    // Planned start, as a calendar date with no time of day. The Timeline view draws a card as a bar
    // from here to its due date and the scheduling engine measures durations between the two, so
    // the API never lets a start land after the due date: an explicit later start is rejected and a
    // due date moved before the start pulls the start with it (see apps/api/src/lib/due-date.ts).
    // A card with a due date and no start is a point in time, as every card was before this column.
    startDateLocalDate: date("start_date_local_date", { mode: "string" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    // Time in progress is tracked as finished stints plus the running one, both owned by the
    // `card_track_in_progress` / `list_backfill_in_progress` triggers so every write path (app,
    // public API, automations, imports, board transfers) agrees.
    //
    // `inProgressSince` is the start of the running stint: set while the card is *actively* in
    // progress (enabled by its organisation and board, in a progress list, open and not archived),
    // null otherwise. Disabling banks the current stint; enabling starts from now. Moving between two
    // in-progress lists keeps the original start; leaving, completing or archiving ends the stint.
    inProgressSince: timestamp("in_progress_since", { withTimezone: true }),
    // Tracked seconds from every finished stint. A stint's time is banked here when it ends, so a
    // card's total survives it leaving progress, being completed, reopened or re-entering progress.
    // Tracked, not wall-clock: only working hours count (09:00-17:00, Monday to Friday, in the
    // workspace's time zone; see `@kanera/shared/time-in-progress`), so the running stint adds its
    // working time, not `now - inProgressSince`.
    inProgressSeconds: integer("in_progress_seconds").notNull().default(0),
    // When the card entered its current list, maintained by the same trigger on every list change.
    // Flagging a list in progress starts each card's clock from here, so the start is exact even for
    // paths that record no per-card move activity (bulk list moves) or after activity retention.
    // The trigger fills it (an insert may supply an earlier value, as imports do); the null default
    // only lets inserts omit it. Internal: not part of the wire card.
    listEnteredAt: timestamp("list_entered_at", { withTimezone: true }).notNull().default(sql`null`),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // The active repeat rule sitting on this card, copied from `card_recurrence` so every card shape and
    // event carries it. Written only by apps/api/src/lib/card-recurrence.ts; card copies start without one.
    recurrence: jsonb("recurrence").$type<CardRecurrence>(),
    createdById: uuid("created_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    coverAttachmentId: uuid("cover_attachment_id"),
    // Full-text search vector: title weighted above description for ranking.
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(description, '')), 'B')`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("cards_start_before_due_ck", sql`${t.startDateLocalDate} is null or ${t.dueDateLocalDate} is null or ${t.startDateLocalDate} <= ${t.dueDateLocalDate}`),
    check("cards_due_date_slot_ck", valueIn(t.dueDateSlot, CARD_DUE_DATE_SLOTS)),
    check("cards_number_ck", sql`${t.number} > 0`),
    check("cards_in_progress_seconds_ck", sql`${t.inProgressSeconds} >= 0`),
    check("cards_key_ck", sql`${t.key} ~ '^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$'`),
    uniqueIndex("cards_workspace_id_number_key").on(t.workspaceId, t.number),
    uniqueIndex("cards_organisation_key_key_key").on(t.organisationKey, t.key),
    foreignKey({
      columns: [t.workspaceId, t.boardId],
      foreignColumns: [boards.workspaceId, boards.id],
      name: "cards_workspace_board_fk",
    }).onDelete("cascade"),
    uniqueIndex("cards_client_token_key")
      .on(t.clientToken)
      .where(sql`${t.clientToken} is not null`),
    index("cards_search_vector_idx").using("gin", t.searchVector),
    // Search combines full-text matching with a partial-title fallback. The trigram side keeps
    // that OR indexable instead of forcing a scan that bypasses the full-text GIN index too.
    index("cards_title_trgm_idx").using("gin", sql`lower(${t.title}) gin_trgm_ops`),
    index("cards_board_list_position_idx").on(t.boardId, t.listId, t.position),
    index("cards_board_id_idx").on(t.boardId),
    index("cards_list_id_idx").on(t.listId),
    // Cards currently in progress: the "longest in progress" sort, the in-progress filter and the
    // card_in_progress_too_long sweep all read only this small subset.
    index("cards_in_progress_since_idx").on(t.inProgressSince).where(sql`${t.inProgressSince} is not null`),
    index("cards_active_board_list_position_idx")
      .on(t.boardId, t.listId, t.position)
      .where(sql`${t.archivedAt} is null`),
    index("cards_active_list_position_idx")
      .on(t.listId, t.position)
      .where(sql`${t.archivedAt} is null`),
    index("cards_active_board_position_idx")
      .on(t.boardId, t.position)
      .where(sql`${t.archivedAt} is null`),
    index("cards_active_incomplete_due_date_idx")
      .on(t.dueDateLocalDate, t.id)
      .where(sql`${t.dueDateLocalDate} is not null and ${t.completedAt} is null and ${t.archivedAt} is null`),
    // The start_date_arrives automation sweep pages open cards by planned start, as the due-date
    // sweeps do above.
    index("cards_active_incomplete_start_date_idx")
      .on(t.startDateLocalDate, t.id)
      .where(sql`${t.startDateLocalDate} is not null and ${t.completedAt} is null and ${t.archivedAt} is null`),
    // Inactivity automations page candidates by the canonical card-activity clock.
    index("cards_active_incomplete_updated_at_idx")
      .on(t.updatedAt, t.id)
      .where(sql`${t.completedAt} is null and ${t.archivedAt} is null`),
    // Archived-card retention is global rather than board/list scoped.
    index("cards_archived_at_idx")
      .on(t.archivedAt)
      .where(sql`${t.archivedAt} is not null`),
    index("cards_completed_history_idx")
      .on(t.boardId, sql`${t.completedAt} desc`, t.id)
      .where(sql`${t.completedAt} is not null and ${t.archivedAt} is null`),
    index("cards_completed_history_list_idx")
      .on(t.boardId, t.listId, sql`${t.completedAt} desc`, t.id)
      .where(sql`${t.completedAt} is not null and ${t.archivedAt} is null`),
  ],
);

export type Card = typeof cards.$inferSelect;

// Durable notification latch: activity retention must never rearm an already flagged card.
export const cardInProgressAlerts = pgTable("card_in_progress_alert", {
  cardId: uuid("card_id").primaryKey().references(() => cards.id, { onDelete: "cascade" }),
  firedAt: timestamp("fired_at", { withTimezone: true }).notNull().defaultNow(),
});
