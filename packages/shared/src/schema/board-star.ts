import { index, integer, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { boards } from "./board.js";
import { users } from "./user.js";

/**
 * A person's starred boards: their own shortcut list, shown above the workspaces in the sidebar.
 *
 * Personal navigation state in the `board_watcher` family, keyed by (user, board) and carrying no
 * tenancy column: a guest can star a board in another organisation, and the sidebar only ever shows
 * the stars whose board is in the viewer's current directory. A star therefore outlives a lapse in
 * access harmlessly (it is filtered on read) and returns with the access, like a bookmark.
 *
 * `position` orders one user's stars across every organisation they belong to. It is a plain
 * integer, not the fractional `numeric` the shared lists use: a reorder only ever permutes the
 * positions the user's visible stars already hold (see the reorder route), and a new star appends
 * at max + 1, so no midpoint arithmetic or rebalancing is ever needed.
 */
export const boardStars = pgTable(
  "board_star",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.boardId] }),
    index("board_stars_user_position_idx").on(t.userId, t.position),
    index("board_stars_board_id_idx").on(t.boardId),
  ],
);

/** A shortcut list long past the point of scanning it; keeps the sidebar section and every write bounded. */
export const MAX_STARRED_BOARDS_PER_USER = 100;

export type BoardStar = typeof boardStars.$inferSelect;
