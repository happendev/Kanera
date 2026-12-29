import { sql } from "drizzle-orm";
import { check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { CardRecurrenceRule } from "../lib/recurrence.js";
import { valueIn } from "./_value-check.js";
import { cards } from "./card.js";
import { users } from "./user.js";

/** `ended`: the rule ran out. `archived`: its card was archived. `plan`: the organisation is over its plan's limit. */
export const CARD_RECURRENCE_STOP_REASONS = ["ended", "archived", "plan"] as const;
export type CardRecurrenceStopReason = (typeof CARD_RECURRENCE_STOP_REASONS)[number];

export const CARD_RECURRENCE_RUN_STATUSES = ["created", "skipped", "failed"] as const;
export type CardRecurrenceRunStatus = (typeof CARD_RECURRENCE_RUN_STATUSES)[number];

/**
 * Skipped: `previousOpen` (the rule waits for the current card), `missed` (Kanera was not running, and
 * a later date made the catch-up card). Failed: `noList` (the workspace has no active list), `noOwner`
 * (nobody is left to own the card), `error` (gave up after retries).
 */
export const CARD_RECURRENCE_RUN_REASONS = ["previousOpen", "missed", "noList", "noOwner", "error"] as const;
export type CardRecurrenceRunReason = (typeof CARD_RECURRENCE_RUN_REASONS)[number];

/**
 * A repeating series. It belongs to one card at a time, the latest occurrence, and moves to each new
 * card as it is created, so edits to the latest card carry forward. Its board and workspace are always
 * that card's, never stored here, which is what lets a card take its series to another board.
 *
 * `card.recurrence` is the published copy of `rule` for card shapes and events. Only
 * apps/api/src/lib/card-recurrence.ts writes either, so they cannot drift.
 */
export const cardRecurrences = pgTable(
  "card_recurrence",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    currentCardId: uuid("current_card_id")
      .notNull()
      .unique("card_recurrences_current_card_key")
      .references(() => cards.id, { onDelete: "cascade" }),
    rule: jsonb("rule").$type<CardRecurrenceRule>().notNull(),
    // The latest date settled. A schedule's next one is always after it, even if the card is completed
    // early, so a series never makes two cards for one date.
    lastDate: date("last_date", { mode: "string" }).notNull(),
    // The next scheduled date; null in completion mode until the card is completed.
    nextDate: date("next_date", { mode: "string" }),
    // When the worker acts next; null when nothing is due (stopped, or waiting for a completion).
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    // Failed tries for `nextDate`, so a passing fault is retried before the date is given up.
    attempts: integer("attempts").notNull().default(0),
    occurrencesCreated: integer("occurrences_created").notNull().default(0),
    stoppedReason: text("stopped_reason", { enum: CARD_RECURRENCE_STOP_REASONS }),
    createdById: uuid("created_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Also when the worker last checked the card's dates against `nextRunAt`.
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("card_recurrences_stopped_reason_ck", valueIn(t.stoppedReason, CARD_RECURRENCE_STOP_REASONS)),
    // The sweep polls every few seconds and only ever reads what is due.
    index("card_recurrences_next_run_idx").on(t.nextRunAt).where(sql`${t.nextRunAt} is not null`),
  ],
);

/** One row per series and date. The key is the latch that keeps a retried or repeated run from creating twice. */
export const cardRecurrenceRuns = pgTable(
  "card_recurrence_run",
  {
    recurrenceId: uuid("recurrence_id")
      .notNull()
      .references(() => cardRecurrences.id, { onDelete: "cascade" }),
    occurrenceDate: date("occurrence_date", { mode: "string" }).notNull(),
    status: text("status", { enum: CARD_RECURRENCE_RUN_STATUSES }).notNull(),
    reason: text("reason", { enum: CARD_RECURRENCE_RUN_REASONS }),
    // The card the series sat on, which is how an earlier occurrence finds its series again. No foreign
    // key: with two of them, deleting both cards at once (a board or workspace) updates this row twice,
    // and Postgres then rechecks `recurrenceId` against a series the same delete already removed.
    sourceCardId: uuid("source_card_id"),
    cardId: uuid("card_id").references(() => cards.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.recurrenceId, t.occurrenceDate] }),
    check("card_recurrence_runs_status_ck", valueIn(t.status, CARD_RECURRENCE_RUN_STATUSES)),
    check("card_recurrence_runs_reason_ck", valueIn(t.reason, CARD_RECURRENCE_RUN_REASONS)),
    // Reading a card's series looks up the first; deleting a card follows the second.
    index("card_recurrence_runs_source_card_idx").on(t.sourceCardId),
    index("card_recurrence_runs_card_idx").on(t.cardId),
  ],
);

export type CardRecurrenceSeries = typeof cardRecurrences.$inferSelect;
