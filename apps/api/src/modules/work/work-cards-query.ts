import { DEFAULT_IN_PROGRESS_ALERT_DAYS } from "@kanera/shared/workspace-defaults";
import { dto } from "@kanera/shared";
import type { WorkCatalog, WorkFilters, WorkQueryResponse, WorkSort, WorkTotals } from "@kanera/shared/dto";
import {
  ACTIVITY_ACTION,
  activityEvents,
  boardMembers,
  cards,
  cardLabels,
  cardPriorities,
  clientMembers,
  customFieldOptions,
  customFields,
  globalWorkSeparators,
  lists,
  users,
  workspaceMembers,
  workspaces,
} from "@kanera/shared/schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { gunzipSync } from "node:zlib";
import type { AuthClaims } from "../../auth/plugin.js";
import { db, planCachedDb } from "../../db.js";
import { applyWorkScope, type AccessibleBoard } from "../../lib/accessible-boards.js";
import {
  cardAccessCondition as accessCondition,
  cardDueColumns,
  type CardDueColumns,
  cardSummaryDueColumns as cardColumns,
  dependencyAtRiskSql,
  dueSoonSql,
  overdueChecklistSql,
  overdueSql,
} from "../../lib/card-due-sql.js";
import { loadAssignedChecklistItems } from "../../lib/assigned-checklist-items.js";
import { liveQueueRanksByCardId } from "../card-priorities/routes.js";
import { addDays, isDueDateOverdue, localDateInTimezone } from "../../lib/due-date.js";
import { badRequest } from "../../lib/errors.js";
import { isOrgAdmin } from "../../lib/access.js";
import { signedAvatarUrl } from "../../lib/media-keys.js";
import { loadWorkCardSummaries, toCompactWireCardSummary } from "../../lib/card-summary.js";
import { escapedSearchPattern } from "../../lib/search-pattern.js";
import { eqAnyUuid, neAllUuid } from "../../lib/sql-arrays.js";
import { workspaceFeatureEnabledSql } from "../../lib/workspace-features.js";

type WorkKeysetCursor = { asOf: string; sort: WorkSort; key: string | null; id: string };
type WorkSeenCursor = { asOf: string; seenIds: string[] };
type WorkCursor = WorkKeysetCursor | WorkSeenCursor;

// The cursor carries every already-returned id in a compact binary form (16 bytes per UUID, no gzip)
// for as many ids as `dto.workCardsCursor` has always accepted. Re-sorting only the unseen set keeps
// a card edited between pages (common while agents work) from being skipped or repeated when its
// sort key crosses an earlier page boundary. Only past that many cards does the cursor switch to a
// constant-size (sortKey, id) keyset, which cannot give that guarantee but keeps very deep pages
// bounded: 10,000 ids encode to ~213 KB, inside the 500 KB request cursor limit.
const SEEN_IDS_INLINE_LIMIT = 10_000;
const BINARY_SEEN_CURSOR_VERSION = 0x01;

// One array parameter, so a filter's SQL text does not change with how many ids it names.
function uuidArray(ids: readonly string[]): SQL {
  return sql`${sql.param(ids)}::uuid[]`;
}

function encodeUuidBytes(uuid: string, target: Buffer, offset: number): void {
  const hex = uuid.replace(/-/gu, "");
  target.write(hex, offset, 16, "hex");
}

function decodeUuidBytes(source: Buffer, offset: number): string {
  const hex = source.subarray(offset, offset + 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function encodeSeenCursor(asOf: Date, seenIds: readonly string[]): string {
  const buf = Buffer.allocUnsafe(1 + 8 + seenIds.length * 16);
  buf[0] = BINARY_SEEN_CURSOR_VERSION;
  buf.writeDoubleBE(asOf.getTime(), 1);
  for (let i = 0; i < seenIds.length; i += 1) {
    encodeUuidBytes(seenIds[i]!, buf, 9 + i * 16);
  }
  return buf.toString("base64url");
}

function encodeKeysetCursor(cursor: WorkKeysetCursor): string {
  // Constant-size keyset cursor (~120 bytes) needs no synchronous gzip/gunzip on the event loop.
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string | undefined, expectedSort: WorkSort): WorkCursor | null {
  if (!raw) return null;
  try {
    const buf = Buffer.from(raw, "base64url");
    if (buf.length >= 9 && buf[0] === BINARY_SEEN_CURSOR_VERSION && (buf.length - 9) % 16 === 0) {
      const count = (buf.length - 9) / 16;
      if (count > SEEN_IDS_INLINE_LIMIT) throw new Error("too many seen ids");
      const asOfMs = buf.readDoubleBE(1);
      if (!Number.isFinite(asOfMs)) throw new Error("invalid timestamp");
      const seenIds: string[] = [];
      for (let i = 0; i < count; i += 1) seenIds.push(decodeUuidBytes(buf, 9 + i * 16));
      return { asOf: new Date(asOfMs).toISOString(), seenIds };
    }
    // Support legacy gzipped seenIds cursors seamlessly alongside plain JSON keyset cursors.
    const text = (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
      ? gunzipSync(buf, { maxOutputLength: 1_000_000 })
      : buf).toString("utf8");
    const parsed = dto.workCardsCursor.parse(JSON.parse(text));
    if ("sort" in parsed && parsed.sort !== expectedSort) {
      throw badRequest("invalid work cursor");
    }
    return parsed;
  } catch {
    throw badRequest("invalid work cursor");
  }
}

function sortKeySelectExpression(sort: WorkSort, columns = cardColumns): SQL<string | null> {
  switch (sort) {
    case "dueAsc":
    case "dueDesc":
      // to_char, not ::text, so the key reads back as ISO whatever the session's DateStyle is.
      return sql<string | null>`to_char(${columns.dueDateLocalDate}, 'YYYY-MM-DD')`;
    case "titleAsc":
    case "titleDesc":
      return sql<string | null>`lower(${columns.title})`;
    case "createdAsc":
    case "createdDesc":
      return sql<string | null>`to_char(${columns.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    case "updatedAsc":
    case "updatedDesc":
      return sql<string | null>`to_char(${columns.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    case "inProgressAsc":
    case "inProgressDesc":
      return sql<string | null>`case when ${columns.inProgressSince} is null then null else to_char(${columns.inProgressSince} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end`;
  }
}

function keysetCursorCondition(cursor: WorkKeysetCursor, columns = cardColumns): SQL {
  const expr = sortExpression(cursor.sort, columns);
  const nullable = cursor.sort === "dueAsc" || cursor.sort === "dueDesc" || cursor.sort === "inProgressAsc" || cursor.sort === "inProgressDesc";
  if (cursor.key === null) {
    return sql`(${expr} is null and ${columns.id} > ${cursor.id}::uuid)`;
  }
  const typedKey = cursor.sort === "dueAsc" || cursor.sort === "dueDesc"
    ? sql`${cursor.key}::date`
    : cursor.sort === "titleAsc" || cursor.sort === "titleDesc"
      ? sql`${cursor.key}::text`
      : sql`${cursor.key}::timestamptz`;
  const cmp = cursor.sort.endsWith("Asc")
    ? sql`(${expr} > ${typedKey} or (${expr} = ${typedKey} and ${columns.id} > ${cursor.id}::uuid))`
    : sql`(${expr} < ${typedKey} or (${expr} = ${typedKey} and ${columns.id} > ${cursor.id}::uuid))`;
  return nullable ? sql`(${expr} is null or ${cmp})` : cmp;
}

function customFieldValueCondition(condition: WorkFilters["customFieldConditions"][number], cardId: typeof cardColumns.id): SQL {
  const ids = condition.ids ?? [];
  const rawValue = condition.value ?? "";
  const exists = (predicate?: SQL) => sql`exists (
    select 1
    from card_custom_field_value work_cfv
    where work_cfv.card_id = ${cardId}
      and work_cfv.field_id = ${condition.fieldId}
      ${predicate ? sql`and ${predicate}` : sql``}
  )`;
  const populated = sql`(
    work_cfv.value_text is not null
    or work_cfv.value_number is not null
    or work_cfv.value_checkbox is not null
    or work_cfv.value_date is not null
    or work_cfv.value_url is not null
    or cardinality(coalesce(work_cfv.value_option_ids, '{}'::uuid[])) > 0
    or cardinality(coalesce(work_cfv.value_user_ids, '{}'::uuid[])) > 0
  )`;

  switch (condition.op) {
    case "contains":
      return exists(sql`lower(coalesce(work_cfv.value_text, work_cfv.value_url, '')) like ${escapedSearchPattern(rawValue)} escape '\\'`);
    case "equals":
      return exists(sql`lower(coalesce(work_cfv.value_text, work_cfv.value_url, '')) = ${rawValue.toLowerCase()}`);
    case "eq":
    case "neq":
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const value = Number(rawValue);
      if (!Number.isFinite(value)) return sql`false`;
      const operator = {
        eq: sql`=`,
        neq: sql`<>`,
        gt: sql`>`,
        gte: sql`>=`,
        lt: sql`<`,
        lte: sql`<=`,
      }[condition.op];
      return exists(sql`work_cfv.value_number ${operator} ${value}`);
    }
    case "on":
      return exists(sql`work_cfv.value_date = ${rawValue}`);
    case "before":
      return exists(sql`work_cfv.value_date < ${rawValue}`);
    case "after":
      return exists(sql`work_cfv.value_date > ${rawValue}`);
    case "between":
      return exists(sql`work_cfv.value_date >= ${rawValue} and work_cfv.value_date <= ${condition.value2 ?? rawValue}`);
    case "checked":
      return exists(sql`work_cfv.value_checkbox = true`);
    case "unchecked":
      return exists(sql`work_cfv.value_checkbox = false`);
    case "isAnyOf":
      return ids.length
        ? exists(sql`(
            coalesce(work_cfv.value_option_ids, '{}'::uuid[]) && ${uuidArray(ids)}
            or coalesce(work_cfv.value_user_ids, '{}'::uuid[]) && ${uuidArray(ids)}
          )`)
        : sql`false`;
    case "isNoneOf":
      return ids.length
        ? sql`not ${exists(sql`(
            coalesce(work_cfv.value_option_ids, '{}'::uuid[]) && ${uuidArray(ids)}
            or coalesce(work_cfv.value_user_ids, '{}'::uuid[]) && ${uuidArray(ids)}
          )`)}`
        : sql`true`;
    case "isEmpty":
      return sql`not ${exists(populated)}`;
    case "isNotEmpty":
      return exists(populated);
  }
}

function customFieldConditions(filters: WorkFilters, cardId: typeof cardColumns.id): SQL | undefined {
  if (filters.customFieldConditions.length === 0) return undefined;
  const grouped = new Map<string, WorkFilters["customFieldConditions"]>();
  for (const condition of filters.customFieldConditions) {
    const rows = grouped.get(condition.workspaceId) ?? [];
    rows.push(condition);
    grouped.set(condition.workspaceId, rows);
  }
  // Conditions describe distinct native vocabularies: cards match the AND-set for their own
  // workspace, while configured workspaces form an OR-union in the consolidated result.
  return or(...[...grouped].map(([workspaceId, conditions]) => and(
    eq(workspaces.id, workspaceId),
    ...conditions.map((condition) => customFieldValueCondition(condition, cardId)),
  )));
}

/**
 * The overdue / due-soon / completed quick filters, which are also the totals the strip counts.
 * The due ones drop completed cards, like the board's Overdue filter and the totals: a finished
 * card is not overdue work, whatever its date says.
 */
function totalsFilterConditions(filters: WorkFilters, columns: CardDueColumns): SQL[] {
  const conditions: SQL[] = [];
  if (filters.overdueOnly) conditions.push(overdueSql(columns), isNull(columns.completedAt));
  if (filters.dueSoonOnly) conditions.push(dueSoonSql(columns), isNull(columns.completedAt));
  if (filters.completedOnly) conditions.push(isNotNull(columns.completedAt));
  return conditions;
}

export function baseCardConditions(
  authUserId: string,
  scopeBoards: AccessibleBoard[],
  rawFilters: unknown,
  // `blockerBoards`: every board the viewer can read, for judging at-risk blockers outside the scope.
  options: { teamUserIds?: string[]; forceUserId?: string; portfolio?: boolean; blockerBoards?: AccessibleBoard[] } = {},
  columns = cardColumns,
): SQL[] {
  const filters = dto.workFiltersSchema.parse(rawFilters ?? {});
  const conditions: SQL[] = [
    accessCondition(authUserId, scopeBoards, columns),
    filters.archived ? isNotNull(columns.archivedAt) : isNull(columns.archivedAt),
  ];

  if (filters.completion === "active") conditions.push(isNull(columns.completedAt));
  else if (filters.completion === "completed") conditions.push(isNotNull(columns.completedAt));
  else if (filters.completion === "activeAndRecentlyCompleted") {
    // The default view mirrors a board's active view (see completedVisibilityPredicate in
    // lib/card-summary.ts): a completed card stays listed until it is older than its own
    // workspace's completed-card window, so completing a card does not make it vanish. The window
    // is per workspace, which is why this reads the joined workspace row rather than one constant.
    conditions.push(sql`(
      ${columns.completedAt} is null
      or ${columns.completedAt} >= now() - make_interval(days => ${workspaces.completedCardsActiveDays})
    )`);
  }
  if (filters.unassignedOnly) conditions.push(sql`not exists (
    select 1 from card_assignee work_unassigned
    where work_unassigned.card_id = ${columns.id}
  )`);
  if (filters.inactiveOnly) {
    // `updatedAt` is the canonical card-activity clock (child-resource changes touch it too), so the
    // drill-down returns exactly the cards counted by Board overview and Portfolio.
    conditions.push(sql`${columns.updatedAt} <= now() - make_interval(days => ${workspaces.inactiveCardsDays})`);
  }
  // Open work in an In progress list. The start is trigger-maintained and non-null exactly while
  // the card sits in one; a completed card there is finished work, not work in progress.
  if (filters.inProgressOnly) conditions.push(isNotNull(columns.inProgressSince), isNull(columns.completedAt));
  if (filters.inProgressTooLongOnly) conditions.push(isNull(columns.completedAt), inProgressTooLongSql(columns.inProgressSince));
  if (filters.blockedOnly) conditions.push(isNull(columns.completedAt), hasOpenBlockerSql(columns.id));
  if (filters.repeatingOnly) conditions.push(isNotNull(columns.recurrence));
  if (filters.atRiskOnly) conditions.push(isNull(columns.completedAt), dependencyAtRiskSql(authUserId, options.blockerBoards ?? scopeBoards, columns));
  if (filters.completedFrom) conditions.push(gte(columns.completedAt, new Date(filters.completedFrom)));
  if (filters.completedTo) conditions.push(lte(columns.completedAt, new Date(filters.completedTo)));
  if (filters.dueFrom) conditions.push(gte(columns.dueDateLocalDate, filters.dueFrom));
  if (filters.dueTo) conditions.push(lte(columns.dueDateLocalDate, filters.dueTo));
  conditions.push(...totalsFilterConditions(filters, columns));
  if (filters.lastActivityBefore) {
    conditions.push(sql`not exists (
      select 1 from activity_event work_activity
      where (
        (work_activity.entity_type = 'card' and work_activity.entity_id = ${columns.id})
        or work_activity.payload->>'cardId' = ${columns.id}::text
      )
        and work_activity.feed_visible = true
        and work_activity.created_at >= ${new Date(filters.lastActivityBefore)}
    )`);
  }
  if (filters.lastMovedBefore) {
    conditions.push(sql`not exists (
      select 1 from activity_event work_move
      where work_move.entity_type = 'card'
        and work_move.entity_id = ${columns.id}
        and work_move.action = ${ACTIVITY_ACTION.MOVED}
        and work_move.feed_visible = true
        and work_move.created_at >= ${new Date(filters.lastMovedBefore)}
    )`);
  }
  if (filters.overdueChecklistOnly) {
    const restrictedBoardIds = scopeBoards.filter((board) => board.assignedItemsOnly).map((board) => board.id);
    conditions.push(restrictedBoardIds.length
      ? or(
          neAllUuid(columns.boardId, restrictedBoardIds),
          and(
            eqAnyUuid(columns.boardId, restrictedBoardIds),
            overdueChecklistSql(columns.id, authUserId),
          ),
        )!
      : overdueChecklistSql(columns.id));
  }
  if (filters.q) conditions.push(sql`lower(${columns.title}) like ${escapedSearchPattern(filters.q)} escape '\\'`);
  if (filters.listIds.length) conditions.push(eqAnyUuid(columns.listId, filters.listIds));
  if (filters.labelIds.length) {
    conditions.push(sql`exists (
      select 1 from card_label_assignment work_cla
      where work_cla.card_id = ${columns.id}
        and work_cla.label_id = any(${uuidArray(filters.labelIds)})
    )`);
  }
  if (filters.unreadOnly) {
    conditions.push(sql`exists (
      select 1 from notification work_notification
      where work_notification.card_id = ${columns.id}
        and work_notification.user_id = ${authUserId}
        and work_notification.read_at is null
    )`);
  }
  // "In Up next" always means the signed-in viewer's own queue, matching the same quick filter on
  // boards. Global Work may be focused on a teammate, but that changes the assignee scope only; it
  // must not silently change whose personal priority relation this filter reads.
  if (filters.prioritySetOnly && !filters.archived) {
    conditions.push(sql`exists (
      select 1 from ${cardPriorities} work_priority
      where work_priority.card_id = ${columns.id}
        and work_priority.target_user_id = ${authUserId}
    )`);
  }

  const fieldConditions = customFieldConditions(filters, columns.id);
  if (fieldConditions) conditions.push(fieldConditions);

  const requestedAssignees = options.forceUserId
    ? [options.forceUserId]
    : options.teamUserIds
      ? options.teamUserIds
      : filters.assigneeIds;
  if (requestedAssignees.length) {
    conditions.push(sql`exists (
      select 1 from card_assignee work_assignee
      where work_assignee.card_id = ${columns.id}
        and work_assignee.user_id = any(${uuidArray(requestedAssignees)})
    )`);
  } else if (!options.portfolio) {
    // Team with no visible teammate has no rows; this must not degrade to every card.
    conditions.push(sql`false`);
  }

  return conditions;
}

function sortExpression(sort: WorkSort, columns = cardColumns): SQL {
  switch (sort) {
    case "dueAsc":
    case "dueDesc":
      return sql`${columns.dueDateLocalDate}`;
    case "titleAsc":
    case "titleDesc":
      return sql`lower(${columns.title})`;
    case "createdAsc":
    case "createdDesc":
      return sql`${columns.createdAt}`;
    case "updatedAsc":
    case "updatedDesc":
      return sql`${columns.updatedAt}`;
    case "inProgressAsc":
    case "inProgressDesc":
      return sql`${columns.inProgressSince}`;
  }
}

function orderExpressions(sort: WorkSort, columns = cardColumns): SQL[] {
  const expression = sortExpression(sort, columns);
  // Nullable keys sort their nulls last in both directions: undated cards after dated ones, and
  // cards that are not in progress after the ones that are.
  const nullable = sort === "dueAsc" || sort === "dueDesc" || sort === "inProgressAsc" || sort === "inProgressDesc";
  const direction = sort.endsWith("Asc") ? asc(expression) : desc(expression);
  return [
    ...(nullable ? [sql`${expression} is null`] : []),
    direction,
    asc(columns.id),
  ];
}

const visibleTeamUsersQuery = db
  .selectDistinct({ userId: boardMembers.userId })
  .from(boardMembers)
  .where(and(
    sql`${boardMembers.boardId} = any(${sql.placeholder("boardIds")}::uuid[])`,
    sql`${boardMembers.userId} <> ${sql.placeholder("currentUserId")}`,
  ))
  .prepare("workVisibleTeamUsers");

export async function visibleTeamUsers(boardIds: string[], currentUserId: string): Promise<string[]> {
  if (boardIds.length === 0) return [];
  const rows = await visibleTeamUsersQuery.execute({ boardIds, currentUserId });
  return rows.map((row) => row.userId);
}

// Prepared once at module load so `/work/catalog` never rebuilds Drizzle SQL ASTs per request.
const catalogListsQuery = db
  .select()
  .from(lists)
  .where(and(sql`${lists.workspaceId} = any(${sql.placeholder("workspaceIds")}::uuid[])`, isNull(lists.archivedAt)))
  .orderBy(asc(lists.position))
  .prepare("workCatalogLists");

const catalogLabelsQuery = db
  .select()
  .from(cardLabels)
  .where(and(sql`${cardLabels.workspaceId} = any(${sql.placeholder("workspaceIds")}::uuid[])`, isNull(cardLabels.archivedAt)))
  .orderBy(asc(cardLabels.position))
  .prepare("workCatalogLabels");

const catalogFieldsQuery = db
  .select()
  .from(customFields)
  .where(and(sql`${customFields.workspaceId} = any(${sql.placeholder("workspaceIds")}::uuid[])`, isNull(customFields.archivedAt)))
  .orderBy(asc(customFields.position))
  .prepare("workCatalogFields");

// Fetch options directly by workspace via custom_field so they load in parallel with fields
// instead of waiting for a second round-trip.
const catalogFieldOptionsQuery = db
  .select({
    id: customFieldOptions.id,
    fieldId: customFieldOptions.fieldId,
    label: customFieldOptions.label,
    color: customFieldOptions.color,
    position: customFieldOptions.position,
    archivedAt: customFieldOptions.archivedAt,
    createdAt: customFieldOptions.createdAt,
    updatedAt: customFieldOptions.updatedAt,
  })
  .from(customFieldOptions)
  .innerJoin(customFields, eq(customFields.id, customFieldOptions.fieldId))
  .where(and(
    sql`${customFields.workspaceId} = any(${sql.placeholder("workspaceIds")}::uuid[])`,
    isNull(customFields.archivedAt),
    isNull(customFieldOptions.archivedAt),
  ))
  .orderBy(asc(customFieldOptions.position))
  .prepare("workCatalogFieldOptions");

const catalogWorkspacesQuery = db
  .select({ id: workspaces.id, inProgressAlertDays: workspaces.inProgressAlertDays, timeZone: workspaces.timeZone })
  .from(workspaces)
  .where(sql`${workspaces.id} = any(${sql.placeholder("workspaceIds")}::uuid[])`)
  .prepare("workCatalogWorkspaces");

// Aggregate board memberships per user in SQL so a 49-board catalog transfers one row per person
// instead of repeating user identity columns for every board they belong to.
const catalogMembersQuery = db
  .select({
    userId: users.id,
    displayName: users.displayName,
    avatarUrl: users.avatarUrl,
    clientId: users.clientId,
    boardIds: sql<string[]>`array_agg(${boardMembers.boardId})`,
  })
  .from(boardMembers)
  .innerJoin(users, eq(users.id, boardMembers.userId))
  .where(sql`${boardMembers.boardId} = any(${sql.placeholder("boardIds")}::uuid[])`)
  .groupBy(users.id, users.displayName, users.avatarUrl, users.clientId)
  .prepare("workCatalogMembers");

const catalogClientMembersQuery = db
  .select({ userId: clientMembers.userId, clientId: clientMembers.clientId })
  .from(clientMembers)
  .where(and(
    sql`${clientMembers.userId} = any(${sql.placeholder("userIds")}::uuid[])`,
    sql`${clientMembers.clientId} = any(${sql.placeholder("clientIds")}::uuid[])`,
    isNull(clientMembers.removedAt),
  ))
  .prepare("workCatalogClientMembers");

export async function loadCatalog(scopeBoards: AccessibleBoard[], viewerClientId: string): Promise<WorkCatalog> {
  const workspaceIds = [...new Set(scopeBoards.map((board) => board.workspaceId))];
  const workspaceOrder = new Map(workspaceIds.map((workspaceId, index) => [workspaceId, index]));
  const boardIds = scopeBoards.map((board) => board.id);
  // Independent catalog tables load in two compact waves so we avoid waiting on field ids for
  // options while keeping per-request pool fan-out bounded.
  const [listRows, labelRows, fieldRows, optionRows, alertRows, memberRows] = await Promise.all([
    workspaceIds.length ? catalogListsQuery.execute({ workspaceIds }) : [],
    workspaceIds.length ? catalogLabelsQuery.execute({ workspaceIds }) : [],
    workspaceIds.length ? catalogFieldsQuery.execute({ workspaceIds }) : [],
    workspaceIds.length ? catalogFieldOptionsQuery.execute({ workspaceIds }) : [],
    workspaceIds.length ? catalogWorkspacesQuery.execute({ workspaceIds }) : [],
    boardIds.length ? catalogMembersQuery.execute({ boardIds }) : [],
  ]);
  const alertDaysByWorkspace = new Map(alertRows.map((row) => [row.id, row.inProgressAlertDays]));
  const timeZoneByWorkspace = new Map(alertRows.map((row) => [row.id, row.timeZone]));
  const boardClientIds = new Map(scopeBoards.map((board) => [board.id, board.clientId]));
  const memberUserIds = memberRows.map((member) => member.userId);
  const membershipRows = memberUserIds.length
    ? await catalogClientMembersQuery.execute({
        userIds: memberUserIds,
        clientIds: [...new Set(boardClientIds.values())],
      })
    : [];
  const memberships = new Set(membershipRows.map((row) => `${row.userId}:${row.clientId}`));

  const optionsByField = new Map<string, (typeof optionRows)[number][]>();
  for (const option of optionRows) {
    const list = optionsByField.get(option.fieldId);
    if (list) list.push(option);
    else optionsByField.set(option.fieldId, [option]);
  }
  const wireFields = fieldRows.map((field) => ({ ...field, options: optionsByField.get(field.id) ?? [] }));

  const organisations = new Map<string, WorkCatalog["organisations"][number]>();
  const workspaceMap = new Map<string, WorkCatalog["workspaces"][number]>();
  for (const board of scopeBoards) {
    organisations.set(board.clientId, {
      id: board.clientId,
      name: board.clientName,
      external: board.clientId !== viewerClientId,
    });
    workspaceMap.set(board.workspaceId, {
      id: board.workspaceId,
      organisationId: board.clientId,
      name: board.workspaceName,
      icon: board.workspaceIcon,
      accentColor: board.workspaceAccentColor,
      kind: board.workspaceKind,
      viewerCanAccessWorkspace: board.canAccessWorkspace,
      inProgressAlertDays: alertDaysByWorkspace.get(board.workspaceId) ?? DEFAULT_IN_PROGRESS_ALERT_DAYS,
      timeZone: timeZoneByWorkspace.get(board.workspaceId) ?? "UTC",
    });
  }

  const people: WorkCatalog["people"] = memberRows.map((member) => {
    const guestBoardIds: string[] = [];
    for (const boardId of member.boardIds) {
      // Guest is relative to each board's organisation, not the person's home one: a user can belong
      // to several organisations, and users.clientId is only their storage anchor.
      if (!memberships.has(`${member.userId}:${boardClientIds.get(boardId)}`)) guestBoardIds.push(boardId);
    }
    return {
      userId: member.userId,
      organisationId: member.clientId,
      displayName: member.displayName,
      avatarUrl: signedAvatarUrl(member.clientId, member.avatarUrl),
      boardIds: member.boardIds,
      guestBoardIds,
    };
  });
  const byWorkspaceAndPosition = (
    a: { id: string; workspaceId: string; position: string },
    b: { id: string; workspaceId: string; position: string },
  ) =>
    (workspaceOrder.get(a.workspaceId) ?? Number.MAX_SAFE_INTEGER)
    - (workspaceOrder.get(b.workspaceId) ?? Number.MAX_SAFE_INTEGER)
    || Number(a.position) - Number(b.position)
    || a.id.localeCompare(b.id);

  return {
    organisations: [...organisations.values()].sort((a, b) => Number(a.external) - Number(b.external) || a.name.localeCompare(b.name)),
    // scopeBoards already follows the sidebar's canonical source order. Map insertion preserves
    // the first accessible board for each workspace, including standalone and guest sections.
    workspaces: [...workspaceMap.values()],
    boards: scopeBoards.map((board) => ({
      id: board.id,
      workspaceId: board.workspaceId,
      name: board.name,
      icon: board.icon,
      iconColor: board.iconColor,
      viewerRole: board.viewerRole,
      assignedItemsOnly: board.assignedItemsOnly,
      inProgressEnabled: board.inProgressEnabled,
      dependenciesEnabled: board.dependenciesEnabled,
      timelineEnabled: board.timelineEnabled,
    })),
    // Native metadata follows the sidebar's workspace sequence first, then its own position inside
    // that workspace. Comparing position globally would interleave unrelated workspace vocabularies.
    lists: listRows.sort(byWorkspaceAndPosition).map((list) => ({
      id: list.id,
      workspaceId: list.workspaceId,
      name: list.name,
      icon: list.icon,
      color: list.color,
      position: list.position,
      inProgress: list.inProgress,
    })),
    labels: labelRows.sort(byWorkspaceAndPosition).map((label) => ({
      id: label.id,
      workspaceId: label.workspaceId,
      name: label.name,
      color: label.color,
      position: label.position,
    })),
    customFields: wireFields.sort(byWorkspaceAndPosition),
    people: people.sort((a, b) => a.displayName.localeCompare(b.displayName)),
  };
}

/**
 * Card ids, from `cardIds`, whose card survives the view's card-level filters.
 *
 * A checklist item is its own work item but it inherits its card's context, so a filtered view must
 * drop items whose card the filters exclude — label, list, custom field, unread state, completion
 * and card visibility all apply. Reusing `baseCardConditions` is what keeps that in step with the
 * card query instead of a second filter chain that silently drifts.
 *
 * Three filters are deliberately dropped:
 * - card assignees: an item assigned to you routinely lives on a card that is not assigned to you;
 * - due date / overdue: the item carries its own due date, applied to the item by the caller;
 * - free text: the caller matches it against the item's text as well as its card's title.
 *
 * `unassignedOnly` goes with the assignee filters: "cards nobody owns" cannot sensibly select items
 * that are, by definition, assigned to someone.
 */
async function visibleChecklistCardIds(
  authUserId: string,
  scopeBoards: AccessibleBoard[],
  filters: WorkFilters,
  cardIds: string[],
): Promise<Set<string>> {
  const unique = [...new Set(cardIds)];
  if (unique.length === 0) return new Set();
  const conditions = baseCardConditions(
    authUserId,
    scopeBoards,
    {
      ...filters,
      q: "",
      assigneeIds: [],
      unassignedOnly: false,
      dueFrom: null,
      dueTo: null,
      overdueOnly: false,
      dueSoonOnly: false,
      overdueChecklistOnly: false,
    },
    // portfolio: true only means "do not require a card assignee"; the assignee filters are cleared
    // above, so this asks purely "would this card be listed under the current filters?".
    { portfolio: true },
    cardDueColumns,
  );
  // Query `card` directly (not `card_summary_view`): only the card id is needed here, and the view
  // computes comment/attachment/checklist/label/custom-field lateral aggregates for every row.
  const rows = await planCachedDb
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .where(and(...conditions, eqAnyUuid(cards.id, unique)));
  return new Set(rows.map((row) => row.id));
}

/** An item's own due date falls today through seven days out in its zone, as `dueSoonSql` does for cards. */
function isDueDateSoon(row: { dueDateLocalDate: string | null; dueDateTimezone: string | null }): boolean {
  if (!row.dueDateLocalDate) return false;
  const today = localDateInTimezone(new Date(), row.dueDateTimezone || "UTC");
  return row.dueDateLocalDate >= today && row.dueDateLocalDate <= addDays(today, 7);
}

async function checklistAssignments(
  authUserId: string,
  scopeBoards: AccessibleBoard[],
  targetUserIds: string[] | null,
  filters: WorkFilters,
  includeAllVisible = false,
) {
  // Checklist rows are open items to do, so a completed-only query has none to list.
  if ((!targetUserIds?.length && !includeAllVisible) || filters.archived || filters.completion === "completed" || filters.completedOnly) {
    return [];
  }
  const unrestrictedBoardIds = scopeBoards.filter((board) => !board.assignedItemsOnly).map((board) => board.id);
  const restrictedBoardIds = scopeBoards.filter((board) => board.assignedItemsOnly).map((board) => board.id);
  const rowGroups = await Promise.all([
    loadAssignedChecklistItems(db, {
      ...(targetUserIds ? { assigneeIds: targetUserIds } : {}),
      boardIds: unrestrictedBoardIds,
      requireDueDate: false,
      includeCompletedCards: true,
    }),
    // Restricted guest boards never contribute another person's checklist assignment to a
    // consolidated response, even when a portfolio drill-down requests all visible people.
    targetUserIds?.includes(authUserId) || includeAllVisible
      ? loadAssignedChecklistItems(db, {
          assigneeIds: [authUserId],
          boardIds: restrictedBoardIds,
          requireDueDate: false,
          includeCompletedCards: true,
        })
      : Promise.resolve([]),
  ]);
  // Item-level filters first: they need no extra query, and they shrink the id set we ask about.
  const rows = rowGroups.flat()
    .filter((row) => !filters.q || row.text.toLowerCase().includes(filters.q.toLowerCase()) || row.cardTitle.toLowerCase().includes(filters.q.toLowerCase()))
    .filter((row) => !filters.dueFrom || Boolean(row.dueDateLocalDate && row.dueDateLocalDate >= filters.dueFrom))
    .filter((row) => !filters.dueTo || Boolean(row.dueDateLocalDate && row.dueDateLocalDate <= filters.dueTo))
    .filter((row) => !filters.overdueOnly || isDueDateOverdue(row))
    .filter((row) => !filters.dueSoonOnly || isDueDateSoon(row))
    .filter((row) => !filters.overdueChecklistOnly || isDueDateOverdue(row));
  const visibleCardIds = await visibleChecklistCardIds(
    authUserId,
    scopeBoards,
    filters,
    rows.map((row) => row.cardId),
  );
  return rows
    .filter((row) => visibleCardIds.has(row.cardId))
    .map((row) => ({
      itemId: row.itemId,
      text: row.text,
      cardId: row.cardId,
      cardTitle: row.cardTitle,
      cardWorkspaceId: row.cardWorkspaceId,
      organisationKey: row.organisationKey,
      cardNumber: row.cardNumber,
      cardKey: row.cardKey,
      checklistId: row.checklistId,
      listId: row.listId,
      boardId: row.boardId,
      boardName: row.boardName,
      boardIcon: row.boardIcon,
      assigneeId: row.assigneeId,
      dueDateLocalDate: row.dueDateLocalDate,
      dueDateSlot: row.dueDateSlot,
      dueDateTimezone: row.dueDateTimezone,
    }));
}

const separatorMembershipsQuery = db
  .select({ workspaceId: workspaceMembers.workspaceId, role: workspaceMembers.role })
  .from(workspaceMembers)
  .where(and(
    eq(workspaceMembers.userId, sql.placeholder("userId")),
    sql`${workspaceMembers.workspaceId} = any(${sql.placeholder("workspaceIds")}::uuid[])`,
  ))
  .prepare("workSeparatorMemberships");

const separatorTargetWorkspacesQuery = db
  .select({ workspaceId: workspaceMembers.workspaceId })
  .from(workspaceMembers)
  .where(and(
    eq(workspaceMembers.userId, sql.placeholder("userId")),
    sql`${workspaceMembers.workspaceId} = any(${sql.placeholder("workspaceIds")}::uuid[])`,
  ))
  .prepare("workSeparatorTargetWorkspaces");

const visibleGlobalWorkSeparatorsQuery = db
  .select()
  .from(globalWorkSeparators)
  .where(and(
    eq(globalWorkSeparators.targetUserId, sql.placeholder("targetUserId")),
    sql`${globalWorkSeparators.workspaceId} = any(${sql.placeholder("workspaceIds")}::uuid[])`,
  ))
  .orderBy(asc(globalWorkSeparators.position), asc(globalWorkSeparators.id))
  .prepare("workVisibleSeparators");

async function loadVisibleGlobalWorkSeparators(
  auth: AuthClaims,
  targetUserId: string | null,
  scopeBoards: AccessibleBoard[],
) {
  if (!targetUserId) return { separators: [], workspaceIds: [] };
  const workspaceIds = Array.from(new Set(scopeBoards.map((board) => board.workspaceId)));
  if (workspaceIds.length === 0) return { separators: [], workspaceIds: [] };

  // Match the mutation boundary up front so an empty lane still knows whether its Add separator
  // affordance is valid. Another person's layout additionally requires admin authority.
  // When querying oneself, membershipRows and targetRows are identical; and owned workspaces are
  // already known from `scopeBoards` without hitting `workspace`.
  const isSelf = targetUserId === auth.sub;
  let resolvedMemberships: { workspaceId: string; role: string }[];
  let resolvedTargets: { workspaceId: string }[];
  if (isSelf) {
    resolvedMemberships = await separatorMembershipsQuery.execute({ userId: auth.sub, workspaceIds });
    resolvedTargets = resolvedMemberships;
  } else {
    [resolvedMemberships, resolvedTargets] = await Promise.all([
      separatorMembershipsQuery.execute({ userId: auth.sub, workspaceIds }),
      separatorTargetWorkspacesQuery.execute({ userId: targetUserId, workspaceIds }),
    ]);
  }
  const targetWorkspaceIds = new Set(resolvedTargets.map((row) => row.workspaceId));
  const eligibleWorkspaceIds = new Set<string>();
  if (isOrgAdmin(auth)) {
    for (const board of scopeBoards) {
      if (board.clientId === auth.cid) eligibleWorkspaceIds.add(board.workspaceId);
    }
  }
  for (const membership of resolvedMemberships) {
    if (isSelf || membership.role === "admin") {
      eligibleWorkspaceIds.add(membership.workspaceId);
    }
  }
  const visibleWorkspaceIds = [...eligibleWorkspaceIds].filter((workspaceId) => targetWorkspaceIds.has(workspaceId));
  if (visibleWorkspaceIds.length === 0) return { separators: [], workspaceIds: [] };

  const separators = await visibleGlobalWorkSeparatorsQuery.execute({
    targetUserId,
    workspaceIds: visibleWorkspaceIds,
  });
  return { separators, workspaceIds: visibleWorkspaceIds };
}

function matchedSortKeySql(sort: WorkSort): SQL {
  switch (sort) {
    case "dueAsc":
    case "dueDesc":
      return sql`to_char(m.due_date_local_date, 'YYYY-MM-DD')`;
    case "titleAsc":
    case "titleDesc":
      return sql`lower(m.title)`;
    case "createdAsc":
    case "createdDesc":
      return sql`to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    case "updatedAsc":
    case "updatedDesc":
      return sql`to_char(m.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    case "inProgressAsc":
    case "inProgressDesc":
      return sql`case when m.in_progress_since is null then null else to_char(m.in_progress_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end`;
  }
}

function matchedOrderBySql(sort: WorkSort): SQL {
  switch (sort) {
    case "dueAsc": return sql`m.due_date_local_date is null, m.due_date_local_date asc, m.id asc`;
    case "dueDesc": return sql`m.due_date_local_date is null, m.due_date_local_date desc, m.id asc`;
    case "titleAsc": return sql`lower(m.title) asc, m.id asc`;
    case "titleDesc": return sql`lower(m.title) desc, m.id asc`;
    case "createdAsc": return sql`m.created_at asc, m.id asc`;
    case "createdDesc": return sql`m.created_at desc, m.id asc`;
    case "updatedAsc": return sql`m.updated_at asc, m.id asc`;
    case "updatedDesc": return sql`m.updated_at desc, m.id asc`;
    case "inProgressAsc": return sql`m.in_progress_since is null, m.in_progress_since asc, m.id asc`;
    case "inProgressDesc": return sql`m.in_progress_since is null, m.in_progress_since desc, m.id asc`;
  }
}

type CombinedWorkPageRow = {
  cards: number;
  overdue: number;
  dueSoon: number;
  completed: number;
  pageRows: { id: string; workspaceId: string; sortKey: string | null }[];
};

const cardActivityBatchQuery = db
  .select({
    cardId: sql<string>`case when ${activityEvents.entityType} = 'card' then ${activityEvents.entityId}::text else ${activityEvents.payload}->>'cardId' end`,
    lastActivityAt: sql<Date | null>`max(${activityEvents.createdAt})`,
    lastMovedAt: sql<Date | null>`max(${activityEvents.createdAt}) filter (where ${activityEvents.entityType} = 'card' and ${activityEvents.action} = ${ACTIVITY_ACTION.MOVED})`,
  })
  .from(activityEvents)
  .where(and(
    eq(activityEvents.feedVisible, true),
    sql`(case when ${activityEvents.entityType} = 'card' then ${activityEvents.entityId}::text else ${activityEvents.payload}->>'cardId' end) = any(${sql.placeholder("cardIds")}::text[])`,
  ))
  .groupBy(sql`case when ${activityEvents.entityType} = 'card' then ${activityEvents.entityId}::text else ${activityEvents.payload}->>'cardId' end`)
  .prepare("workCardActivityBatch");

/** `query` is the parsed `workCardsQueryBody`; callers parse once because they also read its scope. */
export async function workCards(auth: AuthClaims, allBoards: AccessibleBoard[], query: dto.WorkCardsQuery): Promise<WorkQueryResponse> {
  const authUserId = auth.sub;
  const scopeBoards = applyWorkScope(allBoards, query.scope);
  const boardIds = scopeBoards.map((board) => board.id);
  const filters = dto.workFiltersSchema.parse(query.filters ?? {});
  const visibleTeamUserIds = query.lens === "team" ? await visibleTeamUsers(boardIds, authUserId) : [];
  const requestedTeamIds = filters.assigneeIds.length
    ? filters.assigneeIds.filter((id) => visibleTeamUserIds.includes(id))
    : visibleTeamUserIds;
  const conditionOptions = {
    forceUserId: query.lens === "my" ? authUserId : undefined,
    teamUserIds: query.lens === "team" ? requestedTeamIds : undefined,
    portfolio: query.lens === "portfolio",
    blockerBoards: allBoards,
  };
  const conditions = baseCardConditions(authUserId, scopeBoards, filters, conditionOptions, cardDueColumns);
  // The overdue / due-soon / completed totals are counted before their own quick filters apply, so
  // with one on the others still say what switching to them would show. `cards` stays the size of
  // the filtered list, which paging and "Showing N of M" rely on.
  const totalsFilters = totalsFilterConditions(filters, cardDueColumns);
  const totalsConditions = totalsFilters.length
    ? baseCardConditions(authUserId, scopeBoards, { ...filters, overdueOnly: false, dueSoonOnly: false, completedOnly: false }, conditionOptions, cardDueColumns)
    : conditions;
  const cursor = decodeCursor(query.cursor, query.sort);
  const asOf = cursor ? new Date(cursor.asOf) : new Date();
  // Seen-id cursors exclude every card already returned and re-sort only the unseen set, so a card
  // updated between pages is neither duplicated nor skipped when its sort key crosses an earlier page
  // boundary. Beyond SEEN_IDS_INLINE_LIMIT cards the keyset cursor takes over to keep cursor size
  // bounded. The creation cut-off excludes brand-new cards until the viewer refreshes.
  const pageConditions = [
    ...conditions,
    lte(cards.createdAt, asOf),
    ...(cursor
      ? "seenIds" in cursor
        ? (cursor.seenIds.length ? [neAllUuid(cards.id, cursor.seenIds)] : [])
        : [keysetCursorCondition(cursor, cardDueColumns)]
      : []),
  ];

  // When loading the first page with metadata and no quick-filter split between totals and page,
  // both read the exact same matched card set. A single CTE scans `card` heap blocks once instead
  // of twice and holds one pool connection instead of two.
  let pageRows: { id: string; workspaceId: string; sortKey: string | null }[];
  let totalsRow: { cards: number; overdue: number; dueSoon: number; completed: number }[];
  if (query.includeMetadata && !cursor && totalsFilters.length === 0) {
    const matchedWhere = and(...conditions) ?? sql`true`;
    const combinedResult = await planCachedDb.execute<CombinedWorkPageRow>(sql`
      with matched as materialized (
        select
          ${cards.id} as id,
          ${workspaces.id} as workspace_id,
          ${cards.title} as title,
          ${cards.dueDateLocalDate} as due_date_local_date,
          ${cards.dueDateSlot} as due_date_slot,
          ${cards.dueDateTimezone} as due_date_timezone,
          ${cards.completedAt} as completed_at,
          ${cards.createdAt} as created_at,
          ${cards.updatedAt} as updated_at,
          ${cards.inProgressSince} as in_progress_since,
          (${overdueSql(cardDueColumns)} and ${cards.completedAt} is null) as is_overdue,
          (${dueSoonSql(cardDueColumns)} and ${cards.completedAt} is null) as is_due_soon
        from ${cards}
        inner join ${workspaces} on ${eq(workspaces.id, cards.workspaceId)}
        where ${matchedWhere}
      ),
      page as (
        select
          m.id,
          m.workspace_id as "workspaceId",
          ${matchedSortKeySql(query.sort)} as "sortKey"
        from matched m
        where m.created_at <= ${asOf}
        order by ${matchedOrderBySql(query.sort)}
        limit ${query.limit + 1}
      )
      select
        count(*)::integer as cards,
        count(*) filter (where m.is_overdue)::integer as overdue,
        count(*) filter (where m.is_due_soon)::integer as "dueSoon",
        count(*) filter (where m.completed_at is not null)::integer as completed,
        coalesce((select json_agg(json_build_object('id', p.id, 'workspaceId', p."workspaceId", 'sortKey', p."sortKey")) from page p), '[]'::json) as "pageRows"
      from matched m
    `);
    const combined = combinedResult.rows[0];
    pageRows = combined?.pageRows ?? [];
    totalsRow = combined ? [{ cards: combined.cards, overdue: combined.overdue, dueSoon: combined.dueSoon, completed: combined.completed }] : [];
  } else {
    // Planning the page and totals queries costs PostgreSQL more than running them, so they run as
    // cached prepared statements. Every id list in the conditions is bound as one array, so the text
    // varies only with the filters, sort and lens in use.
    [pageRows, totalsRow] = await Promise.all([
      planCachedDb
        .select({
          id: cards.id,
          workspaceId: workspaces.id,
          sortKey: sortKeySelectExpression(query.sort, cardDueColumns),
        })
        .from(cards)
        .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
        .where(and(...pageConditions))
        .orderBy(...orderExpressions(query.sort, cardDueColumns))
        .limit(query.limit + 1),
      query.includeMetadata ? planCachedDb
        .select({
          cards: totalsFilters.length
            ? sql<number>`count(*) filter (where ${and(...totalsFilters)})::integer`
            : sql<number>`count(*)::integer`,
          overdue: sql<number>`count(*) filter (where ${overdueSql(cardDueColumns)} and ${cards.completedAt} is null)::integer`,
          dueSoon: sql<number>`count(*) filter (where ${dueSoonSql(cardDueColumns)} and ${cards.completedAt} is null)::integer`,
          completed: sql<number>`count(*) filter (where ${cards.completedAt} is not null)::integer`,
        })
        .from(cards)
        .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
        .where(and(...totalsConditions)) : Promise.resolve([]),
    ]);
  }

  const page = pageRows.slice(0, query.limit);
  // Checklist items are only listed for one person at a time: yourself on My Cards, or the single
  // teammate in focus on Team Cards. Across the whole team the section becomes unusable, and the
  // cards above already carry the team-wide picture. Portfolio has no owner in focus either, so it
  // only surfaces items for its overdue-checklist drill-down, which passes includeAllVisible.
  const singleTeammateInFocus = filters.assigneeIds.length === 1 && requestedTeamIds.length === 1;
  const separatorTargetUserId = query.lens === "my"
    ? authUserId
    : query.lens === "team" && singleTeammateInFocus
      ? requestedTeamIds[0] ?? null
      : null;
  const checklistAssigneeIds = query.lens === "my"
    ? [authUserId]
    : query.lens === "team" && singleTeammateInFocus
      ? requestedTeamIds
      : null;
  const pageCardIds = page.map((row) => row.id);
  const [richRows, checklistItems, separatorResult, activityRows, viewerQueueRanks] = await Promise.all([
    pageCardIds.length
      ? loadWorkCardSummaries(pageCardIds)
      : Promise.resolve([]),
    query.includeMetadata ? checklistAssignments(
      authUserId,
      scopeBoards,
      checklistAssigneeIds,
      filters,
      query.lens === "portfolio" && filters.overdueChecklistOnly,
    ) : Promise.resolve([]),
    query.includeMetadata
      ? loadVisibleGlobalWorkSeparators(auth, separatorTargetUserId, scopeBoards)
      : Promise.resolve({ separators: [], workspaceIds: [] }),
    pageCardIds.length
      ? cardActivityBatchQuery.execute({ cardIds: pageCardIds })
      : Promise.resolve([]),
    // The caller's own queue only, whatever the lens: skip the query altogether on an empty page.
    pageCardIds.length
      ? liveQueueRanksByCardId(authUserId)
      : Promise.resolve(new Map<string, number>()),
  ]);
  const richByCardId = new Map(richRows.map((row) => [row.id, row]));
  const activityByCardId = new Map(activityRows.map((row) => [row.cardId, row]));
  const totals: WorkTotals = {
    cards: totalsRow[0]?.cards ?? 0,
    overdue: totalsRow[0]?.overdue ?? 0,
    dueSoon: totalsRow[0]?.dueSoon ?? 0,
    completed: totalsRow[0]?.completed ?? 0,
    checklistItems: checklistItems.length,
    overdueChecklistItems: checklistItems.filter((item) => isDueDateOverdue(item)).length,
  };

  return {
    // Hydrate only the authorized page. Grouped aggregates and compact JSON reduce driver work
    // without expanding every accessible card or omitting fields needed by Global Work tables.
    cards: page.flatMap((row) => {
      const rich = richByCardId.get(row.id);
      return rich ? [{
        ...toCompactWireCardSummary(rich, true),
        workspaceId: row.workspaceId,
        lastActivityAt: activityByCardId.get(row.id)?.lastActivityAt ?? null,
        lastMovedAt: activityByCardId.get(row.id)?.lastMovedAt ?? null,
        viewerPriorityRank: viewerQueueRanks.get(row.id) ?? null,
      }] : [];
    }),
    separators: separatorResult.separators,
    separatorWorkspaceIds: separatorResult.workspaceIds,
    checklistItems,
    totals,
    nextCursor: pageRows.length > query.limit && page.length > 0
      ? (() => {
          const priorSeenIds = cursor && "seenIds" in cursor ? cursor.seenIds : cursor ? null : [];
          if (priorSeenIds !== null && priorSeenIds.length + pageCardIds.length <= SEEN_IDS_INLINE_LIMIT) {
            return encodeSeenCursor(asOf, [...priorSeenIds, ...pageCardIds]);
          }
          return encodeKeysetCursor({
            asOf: asOf.toISOString(),
            sort: query.sort,
            key: page[page.length - 1]!.sortKey ?? null,
            id: page[page.length - 1]!.id,
          });
        })()
      : null,
  };
}

/**
 * A running in-progress stint past its workspace's alert (`inProgressAlertDays`, 0 = off): the same
 * rule as the board's amber clock and the card_in_progress_too_long sweep. It reads the current
 * stint's start, not the lifetime total. Needs the card's workspace row joined.
 */
export function inProgressTooLongSql(inProgressSince: SQLWrapper) {
  return sql`(${workspaces.inProgressAlertDays} > 0 and ${inProgressSince} <= now() - make_interval(days => ${workspaces.inProgressAlertDays}))`;
}

/**
 * Same definition as card_summary_view.blocked_by_count and lib/card-relations.ts: open blockers
 * only, including ones on boards the viewer cannot open. Callers add the "not completed" condition:
 * a done card is not waiting on anything.
 */
export function hasOpenBlockerSql(cardId: SQLWrapper) {
  return sql`exists (
    select 1 from card_relation work_blocker_link
    inner join card work_blocker on work_blocker.id = work_blocker_link.source_card_id
    where work_blocker_link.target_card_id = ${cardId}
      and work_blocker_link.kind = 'blocks'
      and work_blocker.completed_at is null
      and work_blocker.archived_at is null
      and ${workspaceFeatureEnabledSql("dependencies", sql`work_blocker_link.workspace_id`)}
  )`;
}

/**
 * `POST /work/cards/query` on the app server: the access-filtered card query plus the scope
 * figures its request log reports.
 */
export async function queryWorkCardsForApp({
  auth,
  accessibleBoards,
  body,
}: {
  auth: AuthClaims;
  accessibleBoards: AccessibleBoard[];
  body: unknown;
}): Promise<{ result: WorkQueryResponse; lens: dto.WorkCardsQuery["lens"]; scopedCount: number }> {
  const query = dto.workCardsQueryBody.parse(body);
  const result = await workCards(auth, accessibleBoards, query);
  const scopedCount = applyWorkScope(accessibleBoards, query.scope).length;
  return { result, lens: query.lens, scopedCount };
}
