import { DUE_DATE_SLOT_RANK, DUE_DATE_SLOT_TIMES } from "@kanera/shared/due-date-slots";
import { cards, cardChecklistItems, cardSummaryView } from "@kanera/shared/schema";
import { and, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { workspaceFeatureEnabledSql } from "./workspace-features.js";
import { assignedCardVisibility } from "./access.js";
import { eqAnyUuid, neAllUuid } from "./sql-arrays.js";
import type { AccessibleBoard } from "./accessible-boards.js";

/**
 * The subset of card columns every cross-board due/overdue projection needs.
 *
 * Declared as a type rather than referencing `cardSummaryView` directly so the same predicates can
 * be pointed at an aliased or narrowed projection. Shared by global work, the portfolio, and home,
 * which must never disagree about what "overdue" or "due soon" means.
 */
export type CardDueColumns = {
  id: AnyPgColumn;
  boardId: AnyPgColumn;
  listId: AnyPgColumn;
  title: AnyPgColumn;
  dueDateLocalDate: AnyPgColumn;
  dueDateSlot: AnyPgColumn;
  dueDateTimezone: AnyPgColumn;
  completedAt: AnyPgColumn;
  archivedAt: AnyPgColumn;
  createdAt: AnyPgColumn;
  updatedAt: AnyPgColumn;
  inProgressSince: AnyPgColumn;
  recurrence: AnyPgColumn;
};

export const cardSummaryDueColumns: CardDueColumns = {
  id: cardSummaryView.id,
  boardId: cardSummaryView.boardId,
  listId: cardSummaryView.listId,
  title: cardSummaryView.title,
  dueDateLocalDate: cardSummaryView.dueDateLocalDate,
  dueDateSlot: cardSummaryView.dueDateSlot,
  dueDateTimezone: cardSummaryView.dueDateTimezone,
  completedAt: cardSummaryView.completedAt,
  archivedAt: cardSummaryView.archivedAt,
  createdAt: cardSummaryView.createdAt,
  updatedAt: cardSummaryView.updatedAt,
  inProgressSince: cardSummaryView.inProgressSince,
  recurrence: cardSummaryView.recurrence,
};

/** Narrow-table counterpart used to page/filter ids before hydrating the rich summary view. */
export const cardDueColumns: CardDueColumns = {
  id: cards.id,
  boardId: cards.boardId,
  listId: cards.listId,
  title: cards.title,
  dueDateLocalDate: cards.dueDateLocalDate,
  dueDateSlot: cards.dueDateSlot,
  dueDateTimezone: cards.dueDateTimezone,
  completedAt: cards.completedAt,
  archivedAt: cards.archivedAt,
  createdAt: cards.createdAt,
  updatedAt: cards.updatedAt,
  inProgressSince: cards.inProgressSince,
  recurrence: cards.recurrence,
};

/**
 * The `case` mapping a slot column to its overdue cut-off time.
 *
 * Generated from `DUE_DATE_SLOT_TIMES` so the three SQL predicates below and the TypeScript
 * check in `lib/due-date.ts` cannot drift: changing a slot time is a one-line edit in
 * `@kanera/shared/due-date-slots`. `anyTime` is the `else` branch because the column is
 * nullable and `coalesce` already maps null to it.
 */
function slotCutoffCaseSql(slotColumn: AnyPgColumn | SQL): SQL {
  const branch = (slot: "morning" | "afternoon" | "endOfWorkDay") => {
    const { hour, minute } = DUE_DATE_SLOT_TIMES[slot];
    const literal = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    // Slot names come from a closed union, never user input, so emitting them as literals is
    // safe and keeps the generated SQL byte-identical to the hand-written CASE it replaced.
    return sql.raw(`when '${slot}' then time '${literal}'`);
  };
  const fallback = DUE_DATE_SLOT_TIMES.anyTime;
  const fallbackLiteral = `${String(fallback.hour).padStart(2, "0")}:${String(fallback.minute).padStart(2, "0")}`;
  return sql`case coalesce(${slotColumn}, 'anyTime')
      ${branch("morning")}
      ${branch("afternoon")}
      ${branch("endOfWorkDay")}
      else time ${sql.raw(`'${fallbackLiteral}'`)}
    end`;
}

/**
 * The `case` ordering a slot column for agenda-style sorts, generated from `DUE_DATE_SLOT_RANK`.
 *
 * `anyTime` is the `else` branch: the column is nullable and an unset slot sorts last.
 */
export function slotRankCaseSql(slotColumn: AnyPgColumn | SQL): SQL {
  const branch = (slot: "morning" | "afternoon" | "endOfWorkDay") =>
    sql.raw(`when '${slot}' then ${DUE_DATE_SLOT_RANK[slot]}`);
  return sql`case coalesce(${slotColumn}, 'anyTime')
      ${branch("morning")}
      ${branch("afternoon")}
      ${branch("endOfWorkDay")}
      else ${sql.raw(String(DUE_DATE_SLOT_RANK.anyTime))}
    end`;
}

function currentLocalDateSql(columns: CardDueColumns): SQL {
  // Stored zones come from the user's IANA timezone setting. Falling back for null/empty values
  // mirrors the application overdue helper while keeping the global query index-friendly.
  return sql`(now() at time zone coalesce(nullif(${columns.dueDateTimezone}, ''), 'UTC'))::date`;
}

export function overdueSql(columns: CardDueColumns): SQL {
  const localDate = currentLocalDateSql(columns);
  const localTime = sql`(now() at time zone coalesce(nullif(${columns.dueDateTimezone}, ''), 'UTC'))::time`;
  return sql`(
    ${columns.dueDateLocalDate} is not null
    and (
      ${localDate} > ${columns.dueDateLocalDate}
      or (
        ${localDate} = ${columns.dueDateLocalDate}
        and ${localTime} >= ${slotCutoffCaseSql(columns.dueDateSlot)}
      )
    )
  )`;
}

export function dueSoonSql(columns: CardDueColumns): SQL {
  const localDate = currentLocalDateSql(columns);
  return sql`(
    ${columns.dueDateLocalDate} is not null
    and ${columns.dueDateLocalDate} >= ${localDate}
    and ${columns.dueDateLocalDate} <= ${localDate} + 7
  )`;
}

/** Overdue predicate for a checklist-item row, matching the card slot cut-offs exactly. */
export function overdueChecklistItemSql(): SQL {
  return sql`(
    ${cardChecklistItems.dueDateLocalDate} is not null
    and (
      (now() at time zone coalesce(nullif(${cardChecklistItems.dueDateTimezone}, ''), 'UTC'))::date > ${cardChecklistItems.dueDateLocalDate}
      or (
        (now() at time zone coalesce(nullif(${cardChecklistItems.dueDateTimezone}, ''), 'UTC'))::date = ${cardChecklistItems.dueDateLocalDate}
        and (now() at time zone coalesce(nullif(${cardChecklistItems.dueDateTimezone}, ''), 'UTC'))::time >=
          ${slotCutoffCaseSql(cardChecklistItems.dueDateSlot)}
      )
    )
  )`;
}

export function overdueChecklistSql(cardId: AnyPgColumn, assigneeId?: string): SQL {
  // Checklist due dates use the same slot cut-offs as cards. Keep this projection in SQL so a
  // portfolio metric and its card drill-down are defined by the same predicate.
  return sql`exists (
    select 1
    from card_checklist_item work_item
    inner join card_checklist work_checklist on work_checklist.id = work_item.checklist_id
    where work_checklist.card_id = ${cardId}
      and work_item.assignee_id is not null
      ${assigneeId ? sql`and work_item.assignee_id = ${assigneeId}` : sql``}
      and work_item.completed_at is null
      and work_item.due_date_local_date is not null
      and (
        (now() at time zone coalesce(nullif(work_item.due_date_timezone, ''), 'UTC'))::date > work_item.due_date_local_date
        or (
          (now() at time zone coalesce(nullif(work_item.due_date_timezone, ''), 'UTC'))::date = work_item.due_date_local_date
          and (now() at time zone coalesce(nullif(work_item.due_date_timezone, ''), 'UTC'))::time >=
            ${slotCutoffCaseSql(sql`work_item.due_date_slot`)}
        )
      )
  )`;
}

/**
 * Board scope plus the assigned-items-only boundary, as one predicate.
 *
 * `assignedItemsOnly` board members may only see cards assigned to them directly or via a checklist
 * item, so every cross-board card read must carry this. Shared rather than copied: a surface that
 * reimplemented it and got the restricted-board branch wrong would leak card titles across a
 * boundary the board settings promise.
 */
export function cardAccessCondition(
  authUserId: string,
  scopeBoards: AccessibleBoard[],
  columns: CardDueColumns,
): SQL {
  const boardIds = scopeBoards.map((board) => board.id);
  if (boardIds.length === 0) return sql`false`;
  const restrictedBoardIds = scopeBoards.filter((board) => board.assignedItemsOnly).map((board) => board.id);
  return and(
    // Arrays, not `inArray`: this predicate is in most cross-board reads, and a stable statement
    // text lets those run as cached prepared statements (`planCachedDb`).
    eqAnyUuid(columns.boardId, boardIds),
    restrictedBoardIds.length
      ? or(
          neAllUuid(columns.boardId, restrictedBoardIds),
          assignedCardVisibility(authUserId, columns.id),
        )
      : undefined,
  )!;
}

/** The instant a card falls due: its local date at the slot's cut-off, in the card's own zone. */
function dueInstantSql(columns: CardDueColumns): SQL {
  return sql`((${columns.dueDateLocalDate} + ${slotCutoffCaseSql(columns.dueDateSlot)}) at time zone coalesce(nullif(${columns.dueDateTimezone}, ''), 'UTC'))`;
}

const riskBlocker = alias(cards, "risk_blocker");
const riskBlockerColumns: CardDueColumns = {
  id: riskBlocker.id,
  boardId: riskBlocker.boardId,
  listId: riskBlocker.listId,
  title: riskBlocker.title,
  dueDateLocalDate: riskBlocker.dueDateLocalDate,
  dueDateSlot: riskBlocker.dueDateSlot,
  dueDateTimezone: riskBlocker.dueDateTimezone,
  completedAt: riskBlocker.completedAt,
  archivedAt: riskBlocker.archivedAt,
  createdAt: riskBlocker.createdAt,
  updatedAt: riskBlocker.updatedAt,
  inProgressSince: riskBlocker.inProgressSince,
  recurrence: riskBlocker.recurrence,
};

/**
 * An at-risk dependency, the Dependencies view's rule (`edgeRisk` in the web dependency map): an
 * open blocker that is already overdue, or due after the card it blocks, so that card cannot finish
 * on time even if the blocker does. Unlike the Blocked count, only blockers the viewer can see
 * count: the map can only judge the blockers it draws, and a hidden card's due date is not the
 * viewer's to infer. Callers add the "dependent not completed" condition.
 */
export function dependencyAtRiskSql(authUserId: string, visibleBoards: AccessibleBoard[], dependent: CardDueColumns): SQL {
  return sql`exists (
    select 1 from card_relation risk_link
    inner join card risk_blocker on ${riskBlocker.id} = risk_link.source_card_id
    where risk_link.target_card_id = ${dependent.id}
      and risk_link.kind = 'blocks'
      and ${workspaceFeatureEnabledSql("dependencies", sql`risk_link.workspace_id`)}
      and ${riskBlocker.completedAt} is null
      and ${riskBlocker.archivedAt} is null
      and ${cardAccessCondition(authUserId, visibleBoards, riskBlockerColumns)}
      and (
        ${overdueSql(riskBlockerColumns)}
        or (${dependent.dueDateLocalDate} is not null and ${dueInstantSql(riskBlockerColumns)} > ${dueInstantSql(dependent)})
      )
  )`;
}
