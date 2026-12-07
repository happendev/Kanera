import { dto } from "@kanera/shared";
import type { HomeCounts, HomeDueBucket, HomeItem, HomeItemLabel, HomeProUsageSummary, HomeTodayResponse } from "@kanera/shared/dto";
import { HOME_HORIZON_LIMIT, HOME_TREND_DAYS } from "@kanera/shared/dto";
import {
  activityEvents,
  boards,
  cardAssignees,
  cardChecklistItems,
  cardChecklists,
  cardLabelAssignments,
  cardLabels,
  cardSummaryView,
  cards,
  lists,
  users,
} from "@kanera/shared/schema";
import { and, asc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { AuthClaims } from "../../auth/plugin.js";
import { db, planCachedDb } from "../../db.js";
import { env } from "../../env.js";
import { workspaceFeatureEnabledSql } from "../../lib/workspace-features.js";
import { loadAccessibleBoards, type AccessibleBoard } from "../../lib/accessible-boards.js";
import { loadAssignedChecklistItems } from "../../lib/assigned-checklist-items.js";
import { eqAnyUuid } from "../../lib/sql-arrays.js";
import { DUE_DATE_SLOT_RANK, type CardDueDateSlot } from "@kanera/shared/due-date-slots";
import { cardAccessCondition, cardSummaryDueColumns, overdueChecklistItemSql, overdueSql, slotRankCaseSql } from "../../lib/card-due-sql.js";
import { addDays, isDueDateOverdue, localDateInTimezone } from "../../lib/due-date.js";
import { activityCompletedPredicate, activityDayExpr } from "../../lib/work-done.js";
import { getAutomationExecutionsRemaining } from "../../lib/tier-limits.js";
import { loadProUsage } from "./pro-usage.js";

/** Bucket precedence: overdue always wins, then the calendar buckets in date order. */
const BUCKET_RANK: Record<HomeDueBucket, number> = {
  overdue: 0,
  today: 1,
  tomorrow: 2,
  laterThisWeek: 3,
};

const EMPTY_COUNTS: HomeCounts = {
  overdueCards: 0,
  overdueChecklistItems: 0,
  dueTodayCards: 0,
  dueTodayChecklistItems: 0,
  dueTomorrowCards: 0,
  dueTomorrowChecklistItems: 0,
  dueLaterThisWeekCards: 0,
  dueLaterThisWeekChecklistItems: 0,
  dueWithin7DaysCards: 0,
  dueWithin7DaysChecklistItems: 0,
  assignedCards: 0,
  assignedChecklistItems: 0,
  blockedCards: 0,
  blockedDueWithin7DaysCards: 0,
};

/** Sort key for a slot, used both in SQL and when merging the two item streams in JS. */
function slotRank(slot: CardDueDateSlot | null): number {
  return DUE_DATE_SLOT_RANK[slot ?? "anyTime"];
}

/**
 * Which bucket a dated, non-overdue item falls in, in the *viewer's* zone.
 *
 * `dueDateLocalDate` is a wall-clock date, not an instant, so this is a string comparison — never
 * convert it. Returns null for work outside the 7-day horizon, which the agenda does not show.
 */
function calendarBucket(
  dueDateLocalDate: string,
  today: string,
  tomorrow: string,
  horizonEnd: string,
): HomeDueBucket | null {
  if (dueDateLocalDate === today) return "today";
  if (dueDateLocalDate === tomorrow) return "tomorrow";
  if (dueDateLocalDate > tomorrow && dueDateLocalDate <= horizonEnd) return "laterThisWeek";
  return null;
}

/**
 * Start of the trend window as a timestamptz, computed entirely in SQL.
 *
 * Deliberately not the JS form (`Date.now() - 28 * 86400000`): that starts mid-day, so the oldest
 * heatmap column would be a partial day and silently under-report. `date_trunc` in the viewer's
 * zone anchors the window to a local midnight, then converting back to timestamptz makes it
 * comparable with the `created_at` / `completed_at` instants.
 */
function trendWindowStartSql(timeZone: string): SQL {
  return sql`(
    date_trunc('day', now() at time zone ${timeZone}::text) - make_interval(days => ${HOME_TREND_DAYS - 1})
  ) at time zone ${timeZone}::text`;
}

function emptyResponse(
  timeZone: string,
  today: string,
  horizonEnd: string,
  automationExecutionsRemaining: number | null,
  proUsage: HomeProUsageSummary | null,
): HomeTodayResponse {
  return {
    timeZone,
    today,
    horizonEnd,
    counts: { ...EMPTY_COUNTS },
    items: [],
    itemsTruncated: false,
    trend: {
      days: HOME_TREND_DAYS,
      byDay: [],
      thisWeek: { completedCards: 0 },
      lastWeek: { completedCards: 0 },
    },
    boardCount: 0,
    automationExecutionsRemaining,
    proUsage,
  };
}

/**
 * The signed-in user's day: what is overdue or due within a week, and how much they have
 * completed recently. `query` is the raw, unparsed request query.
 */
export async function loadHomeToday({ auth, query: rawQuery, log }: { auth: AuthClaims; query: unknown; log: FastifyBaseLogger }): Promise<HomeTodayResponse> {
    const startedAt = performance.now();
    const query = dto.homeTodayQuery.parse(rawQuery ?? {});
    const userId = auth.sub;

    const [accessibleBoards, userRows, automationExecutionsRemaining, proUsage] = await Promise.all([
      loadAccessibleBoards(auth),
      db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1),
      // Only organisation owners see commercial allowance details. Avoid the billing/usage reads
      // entirely for admins and members rather than relying on the web app to hide the value.
      auth.role === "owner" ? getAutomationExecutionsRemaining(auth.cid) : Promise.resolve(null),
      auth.role === "owner" && env.KANERA_DEPLOYMENT_MODE === "hosted"
        ? loadProUsage(auth.cid)
        : Promise.resolve(null),
    ]);

    // Request zone wins so a client that knows the browser zone is authoritative; the profile zone
    // is the fallback because it is what the daily digest and overdue emails already use, keeping
    // home's "today" aligned with the mail when the client sends nothing.
    const timeZone = query.timeZone ?? userRows[0]?.timezone ?? "UTC";
    const today = localDateInTimezone(new Date(), timeZone);
    const tomorrow = addDays(today, 1);
    const horizonEnd = addDays(today, 7);

    // New user, or a guest whose last board access was revoked. Returning the zeroed payload here
    // also sidesteps building `inArray(x, [])` predicates below.
    if (accessibleBoards.length === 0) {
      log.info({
        event: "home_today_loaded",
        durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
        boardCount: 0,
        itemCount: 0,
        overdueCount: 0,
        trendDayCount: 0,
        timeZone,
        timeZoneSource: query.timeZone ? "request" : "profile",
        accessFilteredSources: 0,
      });
      return emptyResponse(timeZone, today, horizonEnd, automationExecutionsRemaining, proUsage);
    }

    const boardIds = accessibleBoards.map((board) => board.id);
    const boardsById = new Map(accessibleBoards.map((board) => [board.id, board]));
    const overdue = overdueSql(cardSummaryDueColumns);
    const cardAccess = cardAccessCondition(userId, accessibleBoards, cardSummaryDueColumns);
    const windowStart = trendWindowStartSql(timeZone);

    /**
     * Active assigned cards, driven from `card_assignee`.
     *
     * The drive order is load-bearing: `card_summary_view.assignee_ids` is produced by a lateral
     * aggregate, so `$me = any(assignee_ids)` cannot use an index and Postgres would scan every
     * card on every accessible board. Starting from `card_assignee` lets
     * `card_assignees_user_card_idx (user_id, card_id)` bound the scan to the viewer's own rows
     * before the view expands anything. This is the same drive order `/home/boards` uses, and it
     * is why this endpoint needs no new index.
     *
     * `cardAccess` is technically redundant here — filtering to the viewer's own assignments is
     * strictly stronger than the assigned-items-only boundary — but it is kept as belt and braces:
     * the planner folds it away, and a future relaxation of the assignee join then cannot silently
     * leak cards on restricted boards.
     */
    const activeAssignedCards = and(
      eq(cardAssignees.userId, userId),
      cardAccess,
      isNull(cardSummaryDueColumns.archivedAt),
      isNull(cardSummaryDueColumns.completedAt),
      isNull(lists.archivedAt),
    );

    // A workspace with dependencies switched off has no blocked cards to count.
    const blockedCountsSql = workspaceFeatureEnabledSql("dependencies", cardSummaryView.workspaceId);
    const [cardCountRows, horizonCardRows, checklistItems, checklistCountRows, cardTrendRows] = await Promise.all([
      // Q1: every count in one pass of `count(*) filter`.
      db
        .select({
          assigned: sql<number>`count(*)::integer`,
          overdue: sql<number>`count(*) filter (where ${overdue})::integer`,
          dueToday: sql<number>`count(*) filter (where not ${overdue} and ${cardSummaryDueColumns.dueDateLocalDate} = ${today})::integer`,
          dueTomorrow: sql<number>`count(*) filter (where not ${overdue} and ${cardSummaryDueColumns.dueDateLocalDate} = ${tomorrow})::integer`,
          dueLaterThisWeek: sql<number>`count(*) filter (where not ${overdue} and ${cardSummaryDueColumns.dueDateLocalDate} > ${tomorrow} and ${cardSummaryDueColumns.dueDateLocalDate} <= ${horizonEnd})::integer`,
          // The view's open-blocker count, so home agrees with the board's Blocked filter. Overdue
          // dates are all before the horizon, so the second count includes them.
          blocked: sql<number>`count(*) filter (where ${cardSummaryView.blockedByCount} > 0 and ${blockedCountsSql})::integer`,
          blockedDueWithin7Days: sql<number>`count(*) filter (where ${cardSummaryView.blockedByCount} > 0 and ${blockedCountsSql} and ${cardSummaryDueColumns.dueDateLocalDate} <= ${horizonEnd})::integer`,
        })
        .from(cardAssignees)
        .innerJoin(cardSummaryView, eq(cardSummaryView.id, cardAssignees.cardId))
        .innerJoin(lists, eq(lists.id, cardSummaryView.listId))
        .where(activeAssignedCards),

      // Q2: the card half of the agenda. Narrow projection on purpose — `toWireCardSummary` would
      // sign cover media and carry labels and custom-field values that a due list never renders.
      db
        .select({
          id: cardSummaryView.id,
          organisationKey: cardSummaryView.organisationKey,
          cardKey: cardSummaryView.key,
          title: cardSummaryView.title,
          boardId: cardSummaryView.boardId,
          listId: cardSummaryView.listId,
          listName: lists.name,
          dueDateLocalDate: cardSummaryView.dueDateLocalDate,
          dueDateSlot: cardSummaryView.dueDateSlot,
          dueDateTimezone: cardSummaryView.dueDateTimezone,
          // Reuse the same predicate that drove the counts so bucket assignment can never
          // re-derive overdue-ness slightly differently from the tile above it.
          isOverdue: sql<boolean>`${overdue}`,
        })
        .from(cardAssignees)
        .innerJoin(cardSummaryView, eq(cardSummaryView.id, cardAssignees.cardId))
        .innerJoin(lists, eq(lists.id, cardSummaryView.listId))
        .where(and(
          activeAssignedCards,
          or(
            overdue,
            and(
              gte(cardSummaryDueColumns.dueDateLocalDate, today),
              lte(cardSummaryDueColumns.dueDateLocalDate, horizonEnd),
            ),
          ),
        ))
        // Prefix of the final total order: overdue first, then by date and slot. The board
        // `navigationOrder` and kind tiebreaks are applied in JS after the two streams merge,
        // since navigation order is not a column.
        .orderBy(
          sql`${overdue} desc`,
          sql`${cardSummaryDueColumns.dueDateLocalDate} asc`,
          sql`${slotRankCaseSql(cardSummaryDueColumns.dueDateSlot)} asc`,
          sql`${cardSummaryView.id} asc`,
        )
        .limit(HOME_HORIZON_LIMIT),

      // Q3: assigned checklist items. The full accessible board set is safe to pass because
      // `assigneeIds: [userId]` *is* the assignee branch of `assignedCardVisibility` — the
      // assigned-items-only boundary is satisfied by construction. (`checklistAssignments()` in
      // work/routes.ts has to split restricted from unrestricted only because it serves other
      // people's items.) `requireDueDate: false` so undated items still reach `assignedChecklistItems`,
      // matching `assignedCards`; they are skipped when building the horizon below.
      // The loader is intentionally bounded because only a top-N agenda is rendered. The exact
      // aggregate below owns every count, so a pathological personal backlog cannot truncate tiles.
      loadAssignedChecklistItems(db, {
        assigneeIds: [userId],
        boardIds,
        requireDueDate: false,
      }),

      // Q4: exact checklist counts, driven by the partial assignee index and grouped in one pass.
      // This stays separate from the bounded display loader so response size and count correctness
      // are independent. Planning it costs more than running it, so it is a cached prepared statement.
      planCachedDb
        .select({
          assigned: sql<number>`count(*)::integer`,
          overdue: sql<number>`count(*) filter (where ${overdueChecklistItemSql()})::integer`,
          dueToday: sql<number>`count(*) filter (where not ${overdueChecklistItemSql()} and ${cardChecklistItems.dueDateLocalDate} = ${today})::integer`,
          dueTomorrow: sql<number>`count(*) filter (where not ${overdueChecklistItemSql()} and ${cardChecklistItems.dueDateLocalDate} = ${tomorrow})::integer`,
          dueLaterThisWeek: sql<number>`count(*) filter (where not ${overdueChecklistItemSql()} and ${cardChecklistItems.dueDateLocalDate} > ${tomorrow} and ${cardChecklistItems.dueDateLocalDate} <= ${horizonEnd})::integer`,
        })
        .from(cardChecklistItems)
        .innerJoin(cardChecklists, eq(cardChecklists.id, cardChecklistItems.checklistId))
        .innerJoin(cards, eq(cards.id, cardChecklists.cardId))
        .innerJoin(lists, eq(lists.id, cards.listId))
        .innerJoin(boards, eq(boards.id, cards.boardId))
        .where(and(
          eq(cardChecklistItems.assigneeId, userId),
          eqAnyUuid(cards.boardId, boardIds),
          isNull(cardChecklistItems.completedAt),
          isNull(cards.archivedAt),
          isNull(cards.completedAt),
          isNull(lists.archivedAt),
          isNull(boards.archivedAt),
        )),

      // Q5: cards the viewer completed, per viewer-local day.
      //
      // `count(*)`, never `sum(coalesced_count)`: a coalesced row's count includes the toggles and
      // un-completions folded into it, so summing it would credit un-completing a card as work.
      //
      // `actor_kind` is deliberately not filtered, matching `loadWorkDone`: an integration acting
      // with a personal API key credits the human whose id it borrows. Changing that here alone
      // would make home and the work-done timeline disagree.
      //
      // `completed_cards_active_days` deliberately does NOT apply. That workspace setting answers
      // "does this completed card still render on a board", not "did I finish it" — the trend
      // counts completion events over a fixed window and must ignore it.
      db
        .select({
          date: activityDayExpr(activityEvents.createdAt, timeZone),
          count: sql<number>`count(*)::integer`,
        })
        .from(activityEvents)
        .innerJoin(cardSummaryView, eq(cardSummaryView.id, activityEvents.entityId))
        .where(and(
          eq(activityEvents.entityType, "card"),
          // My Cards history includes suppressed/coalesced rows and performs its own event
          // interpretation, so Home must use the same source boundary to keep the strips aligned.
          // A "move to Done" automation records its completion with no person behind it; like My
          // Cards history, credit it to the card's assignees, or Home reads 0 on boards that complete
          // cards that way.
          or(
            eq(activityEvents.actorId, userId),
            and(
              eq(activityEvents.actorKind, "system"),
              sql`exists (
                select 1 from card_assignee home_trend_assignee
                where home_trend_assignee.card_id = ${cardSummaryView.id}
                  and home_trend_assignee.user_id = ${userId}
              )`,
            ),
          ),
          activityCompletedPredicate(),
          eqAnyUuid(activityEvents.boardId, boardIds),
          gte(activityEvents.createdAt, windowStart),
          // Historical completion credit ends when the card is archived, matching My Cards.
          isNull(cardSummaryDueColumns.archivedAt),
          // Unlike Q1/Q2 this is NOT redundant: on a restricted board the viewer may have
          // completed a card they are no longer assigned to.
          cardAccess,
        ))
        // Grouped by output ordinal: repeating the expression would emit fresh parameter
        // placeholders for the zone, and Postgres then no longer recognises it as the same
        // grouped expression.
        .groupBy(sql`1`)
        .orderBy(sql`1`),
    ]);

    const cardItems: HomeItem[] = [];
    for (const row of horizonCardRows) {
      const board = boardsById.get(row.boardId);
      // Undated cards never enter the horizon, and the board must be one we resolved above.
      if (!board || !row.dueDateLocalDate) continue;
      const bucket = row.isOverdue
        ? "overdue"
        : calendarBucket(row.dueDateLocalDate, today, tomorrow, horizonEnd);
      if (!bucket) continue;
      cardItems.push({
        kind: "card",
        id: row.id,
        cardId: row.id,
        cardKey: row.cardKey,
        organisationKey: row.organisationKey,
        title: row.title,
        cardTitle: null,
        bucket,
        listId: row.listId,
        listName: row.listName,
        // Filled in by the labels statement below, once the horizon is known.
        labels: [],
        dueDateLocalDate: row.dueDateLocalDate,
        dueDateSlot: row.dueDateSlot,
        dueDateTimezone: row.dueDateTimezone,
        ...boardFields(board, auth.cid),
      });
    }

    const checklistItemRows: HomeItem[] = [];
    for (const item of checklistItems) {
      const board = boardsById.get(item.boardId);
      if (!board || !item.dueDateLocalDate) continue;
      // Overdue-ness uses the item's *own* stored zone with the same slot cut-offs as cards;
      // `isDueDateOverdue` is the documented app-level twin of `overdueChecklistSql`.
      const bucket = isDueDateOverdue(item)
        ? "overdue" as const
        : calendarBucket(item.dueDateLocalDate, today, tomorrow, horizonEnd);
      if (!bucket) continue;
      checklistItemRows.push({
        kind: "checklistItem",
        id: item.itemId,
        cardId: item.cardId,
        cardKey: item.cardKey,
        organisationKey: item.organisationKey,
        title: item.text,
        cardTitle: item.cardTitle,
        bucket,
        listId: item.listId,
        listName: item.listName,
        labels: [],
        dueDateLocalDate: item.dueDateLocalDate,
        dueDateSlot: item.dueDateSlot,
        dueDateTimezone: item.dueDateTimezone,
        ...boardFields(board, auth.cid),
      });
    }

    // Labels for exactly the cards that made the horizon, in one bounded follow-up statement.
    //
    // Dependent on Q2/Q3 rather than folded into them: the card half could use a lateral, but the
    // checklist half would then need a second definition of the same join, and a checklist row
    // shows its *parent card's* labels. At most HOME_HORIZON_LIMIT cards are involved. No extra
    // access check is needed — these are labels on cards the two queries above already cleared.
    const labelledCardIds = [...new Set([
      ...cardItems.map((item) => item.cardId),
      ...checklistItemRows.map((item) => item.cardId),
    ])];
    const labelsByCardId = new Map<string, HomeItemLabel[]>();
    if (labelledCardIds.length > 0) {
      const labelRows = await db
        .select({
          cardId: cardLabelAssignments.cardId,
          id: cardLabels.id,
          name: cardLabels.name,
          color: cardLabels.color,
        })
        .from(cardLabelAssignments)
        .innerJoin(cardLabels, eq(cardLabels.id, cardLabelAssignments.labelId))
        .where(inArray(cardLabelAssignments.cardId, labelledCardIds))
        .orderBy(asc(cardLabelAssignments.assignedAt), asc(cardLabels.id));
      for (const row of labelRows) {
        const existing = labelsByCardId.get(row.cardId) ?? [];
        existing.push({ id: row.id, name: row.name, color: row.color });
        labelsByCardId.set(row.cardId, existing);
      }
    }
    for (const item of [...cardItems, ...checklistItemRows]) {
      item.labels = labelsByCardId.get(item.cardId) ?? [];
    }

    const cardCounts = cardCountRows[0] ?? { assigned: 0, overdue: 0, dueToday: 0, dueTomorrow: 0, dueLaterThisWeek: 0, blocked: 0, blockedDueWithin7Days: 0 };
    const checklistCounts = checklistCountRows[0] ?? { assigned: 0, overdue: 0, dueToday: 0, dueTomorrow: 0, dueLaterThisWeek: 0 };
    const counts: HomeCounts = {
      overdueCards: cardCounts.overdue,
      overdueChecklistItems: checklistCounts.overdue,
      dueTodayCards: cardCounts.dueToday,
      dueTodayChecklistItems: checklistCounts.dueToday,
      dueTomorrowCards: cardCounts.dueTomorrow,
      dueTomorrowChecklistItems: checklistCounts.dueTomorrow,
      dueLaterThisWeekCards: cardCounts.dueLaterThisWeek,
      dueLaterThisWeekChecklistItems: checklistCounts.dueLaterThisWeek,
      dueWithin7DaysCards: cardCounts.dueToday + cardCounts.dueTomorrow + cardCounts.dueLaterThisWeek,
      dueWithin7DaysChecklistItems: checklistCounts.dueToday + checklistCounts.dueTomorrow + checklistCounts.dueLaterThisWeek,
      assignedCards: cardCounts.assigned,
      assignedChecklistItems: checklistCounts.assigned,
      blockedCards: cardCounts.blocked,
      blockedDueWithin7DaysCards: cardCounts.blockedDueWithin7Days,
    };

    // Total order, no ties: bucket → date → slot → board navigation order (the canonical sidebar
    // order, so the agenda and the sidebar agree) → kind (cards before checklist items) → id.
    const merged = [...cardItems, ...checklistItemRows].sort((a, b) =>
      BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket]
      || a.dueDateLocalDate.localeCompare(b.dueDateLocalDate)
      || slotRank(a.dueDateSlot) - slotRank(b.dueDateSlot)
      || (boardsById.get(a.boardId)?.navigationOrder ?? 0) - (boardsById.get(b.boardId)?.navigationOrder ?? 0)
      || (a.kind === b.kind ? 0 : a.kind === "card" ? -1 : 1)
      || a.id.localeCompare(b.id)
    );

    // Capped after merging both streams so the list is a true top-N of the combined agenda.
    // Known boundary imprecision: Q2 already capped cards at HOME_HORIZON_LIMIT pre-merge, so with
    // more than that many cards *and* many checklist items, a checklist item can displace a card
    // that was already cut. Pathological, and the counts stay exact either way.
    const items = merged.slice(0, HOME_HORIZON_LIMIT);
    const totalHorizon = counts.overdueCards + counts.overdueChecklistItems
      + counts.dueWithin7DaysCards + counts.dueWithin7DaysChecklistItems;

    const byDay = cardTrendRows.map((row) => ({ date: row.date, completedCards: row.count }));

    // Rolling 7-day windows ending today rather than calendar weeks: no Monday cliff, and no third
    // and fourth boundary definition that could drift from the heatmap the delta sits beside.
    const sumWindow = (fromDate: string, toDate: string) => ({
      completedCards: byDay.reduce(
        (sum, day) => sum + (day.date >= fromDate && day.date <= toDate ? day.completedCards : 0),
        0,
      ),
    });

    const response: HomeTodayResponse = {
      timeZone,
      today,
      horizonEnd,
      counts,
      items,
      itemsTruncated: totalHorizon > items.length,
      trend: {
        days: HOME_TREND_DAYS,
        byDay,
        thisWeek: sumWindow(addDays(today, -6), today),
        lastWeek: sumWindow(addDays(today, -13), addDays(today, -7)),
      },
      boardCount: accessibleBoards.length,
      automationExecutionsRemaining,
      proUsage,
    };

    log.info({
      event: "home_today_loaded",
      durationMs: Math.round((performance.now() - startedAt) * 10) / 10,
      boardCount: accessibleBoards.length,
      itemCount: items.length,
      overdueCount: counts.overdueCards + counts.overdueChecklistItems,
      trendDayCount: byDay.length,
      timeZone,
      timeZoneSource: query.timeZone ? "request" : "profile",
      // Home has no scope selector, so nothing is ever filtered out of the accessible set.
      // Reported anyway to keep the work-read log schema uniform.
      accessFilteredSources: 0,
    });

    return response;
}

/** Board, workspace and guest-organisation display fields, resolved once from the access list. */
function boardFields(board: AccessibleBoard, viewerClientId: string) {
  return {
    boardId: board.id,
    boardName: board.name,
    boardIcon: board.icon,
    boardIconColor: board.iconColor,
    workspaceId: board.workspaceId,
    workspaceName: board.workspaceName,
    // Only cross-organisation guest boards carry an owning-org label; own-org boards would just
    // repeat the viewer's own organisation name on every row.
    guestOrganisationName: board.clientId !== viewerClientId ? board.clientName : null,
  };
}
