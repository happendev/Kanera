import type { CompactCardCustomFieldValue, CompactCardSummary, WireCardSummary } from "@kanera/shared/events";
import { compactCardCustomFieldValue } from "@kanera/shared/events";
import type { cardSummaryView } from "@kanera/shared/schema";
import { sql, type SQL } from "drizzle-orm";
import { planCachedDb } from "../db.js";
import { eqAnyUuid } from "./sql-arrays.js";
import { signedAttachmentMediaUrl } from "./attachment-media.js";

// Summary consumers use signed URLs and geometry, never storage keys or MIME. Keep the row
// type honest when omitting those columns from the database-to-API transfer.
type CardSummaryRow<Value extends CompactCardCustomFieldValue = WireCardSummary["customFieldValues"][number]> = Omit<
  typeof cardSummaryView.$inferSelect,
  "customFieldValues" | "coverFileKey" | "coverThumbnailFileKey" | "coverImageFileKey"
> & { customFieldValues: Value[] };

function completedVisibilityPredicate(options: {
  includeCompleted: boolean;
  includeArchived: boolean;
  completedCardsActiveDays: number;
  completedFrom?: Date | null;
  completedTo?: Date | null;
}): SQL {
  if (options.completedFrom || options.completedTo) {
    const rangeParts: SQL[] = [sql`c.completed_at is not null`];
    if (options.completedFrom) rangeParts.push(sql`c.completed_at >= ${options.completedFrom}`);
    if (options.completedTo) rangeParts.push(sql`c.completed_at <= ${options.completedTo}`);
    return sql`(c.completed_at is null or (${sql.join(rangeParts, sql` and `)}))`;
  }
  // The archived view is a separate axis from completion age: archived cards live until the
  // archived-card retention sweep (keyed on archived_at, not completed_at), and a card is
  // usually completed well before it is archived. So the archived view must surface every
  // archived card regardless of how long ago it was completed — the completed-age cutoff only
  // applies to the active (non-archived) view.
  if (options.includeCompleted || options.includeArchived) return sql`true`;
  const completedCutoff = new Date(Date.now() - options.completedCardsActiveDays * 24 * 60 * 60 * 1000);
  return sql`(c.completed_at is null or c.completed_at >= ${completedCutoff})`;
}

async function loadCardSummariesFromFilteredCards<Compact extends boolean>(
  whereClause: SQL,
  page: { limit: number; offset: number } | undefined,
  shownCustomFieldsOnly: boolean,
  compactCustomFields: Compact,
  rootChecklistsOnly = false,
): Promise<CardSummaryRow<Compact extends true ? CompactCardCustomFieldValue : WireCardSummary["customFieldValues"][number]>[]> {
  // Compact consumers can omit null value properties before transfer and decoding. Full
  // summaries retain every property, including nulls, rather than widening their contract.
  // Planning this CTE costs PostgreSQL more than running it on a typical board, and it is behind
  // every board open and Global Work page, so it runs as a cached prepared statement. Its text has
  // a handful of shapes (the option flags below); id lists are bound as one array.
  const result = await planCachedDb.execute<CardSummaryRow<Compact extends true ? CompactCardCustomFieldValue : WireCardSummary["customFieldValues"][number]>>(sql`
    with filtered_cards as materialized (
      -- Explicit column list, not c.*: this CTE is materialized, so every listed column is copied
      -- into a tuplestore for the whole matched set. c.* dragged the full description text and the
      -- generated search_vector through it on a board where the only thing either is used for is
      -- the hasDescription flag below, which is why that is projected as a boolean here instead.
      select
        c.id,
        c.workspace_id,
        c.organisation_key,
        c.number,
        c.key,
        c.list_id,
        c.board_id,
        c.title,
        c.position,
        c.due_date_local_date,
        c.due_date_slot,
        c.due_date_timezone,
        c.start_date_local_date,
        c.completed_at,
        c.archived_at,
        c.cover_attachment_id,
        c.in_progress_since,
        c.in_progress_seconds,
        c.recurrence,
        c.created_at,
        c.updated_at,
        (c.description is not null) as has_description
      from card c
      where ${whereClause}
      ${page ? sql`order by c.position, c.id limit ${page.limit} offset ${page.offset}` : sql``}
    ),
    comment_counts as (
      select cm.card_id, count(*)::integer as comment_count
      from comment cm
      inner join filtered_cards fc on fc.id = cm.card_id
      group by cm.card_id
    ),
    attachment_counts as (
      select ca.card_id, count(*)::integer as attachment_count
      from card_attachment ca
      inner join filtered_cards fc on fc.id = ca.card_id
      group by ca.card_id
    ),
    checklist_counts as (
      select
        cl.card_id,
        count(*)::integer as total_count,
        count(*) filter (where ci.completed_at is not null)::integer as done_count
      from card_checklist cl
      inner join filtered_cards fc on fc.id = cl.card_id
      inner join card_checklist_item ci on ci.checklist_id = cl.id
      ${rootChecklistsOnly ? sql`where cl.parent_item_id is null` : sql``}
      group by cl.card_id
    ),
    workspace_features as (
      -- Optional planning features a workspace switched off (lib/workspace-features.ts) are masked
      -- here, the one query behind board, Global Work and agent card lists: the rows stay stored,
      -- but a disabled workspace reports no blockers and no start dates.
      select w.id,
        (o.dependencies_enabled and w.dependencies_enabled) as dependencies,
        (o.timeline_enabled and w.timeline_enabled) as timeline
      from workspace w
      inner join client o on o.id = w.client_id
      where w.id in (select distinct fc.workspace_id from filtered_cards fc)
    ),
    blocker_counts as (
      -- Open blockers, hidden ones included (see card_summary_view.blocked_by_count). Served by
      -- card_relations_target_idx; most cards have no row here, so this stays a cheap anti-join.
      select cr.target_card_id as card_id, count(*)::integer as blocked_by_count
      from card_relation cr
      inner join filtered_cards fc on fc.id = cr.target_card_id
      inner join card blocker on blocker.id = cr.source_card_id
      where cr.kind = 'blocks'
        and blocker.completed_at is null
        and blocker.archived_at is null
      group by cr.target_card_id
    ),
    label_ids as (
      -- JSON uses the driver's native JSON.parse path instead of its JavaScript PostgreSQL-array
      -- decoder, reducing event-loop work on large boards while preserving UUID strings and order.
      select cla.card_id, json_agg(cla.label_id order by cla.assigned_at, cla.label_id) as label_ids
      from card_label_assignment cla
      inner join filtered_cards fc on fc.id = cla.card_id
      group by cla.card_id
    ),
    assignee_ids as (
      select ca.card_id, json_agg(ca.user_id order by ca.assigned_at, ca.user_id) as assignee_ids
      from card_assignee ca
      inner join filtered_cards fc on fc.id = ca.card_id
      group by ca.card_id
    ),
    ${shownCustomFieldsOnly ? sql`shown_fields as materialized (
      select cf.id, cf.workspace_id
      from custom_field cf
      where cf.show_on_card = true
        and cf.archived_at is null
        and cf.workspace_id in (select distinct fc.workspace_id from filtered_cards fc)
    ),` : sql``}
    custom_field_values as (
      select
        cfv.card_id,
        json_agg(
          ${compactCustomFields ? sql`json_object(
            'cardId': cfv.card_id,
            'fieldId': cfv.field_id,
            'valueText': cfv.value_text,
            'valueNumber': cfv.value_number::text,
            'valueCheckbox': cfv.value_checkbox,
            'valueDate': cfv.value_date,
            'valueUrl': cfv.value_url,
            'valueOptionIds': cfv.value_option_ids,
            'valueUserIds': cfv.value_user_ids,
            'updatedAt': cfv.updated_at
            ABSENT ON NULL
          )` : sql`json_build_object(
            'cardId', cfv.card_id,
            'fieldId', cfv.field_id,
            'valueText', cfv.value_text,
            'valueNumber', cfv.value_number::text,
            'valueCheckbox', cfv.value_checkbox,
            'valueDate', cfv.value_date,
            'valueUrl', cfv.value_url,
            'valueOptionIds', cfv.value_option_ids,
            'valueUserIds', cfv.value_user_ids,
            'updatedAt', cfv.updated_at
          )`}
          order by cfv.field_id
        ) as custom_field_values
      from card_custom_field_value cfv
      inner join filtered_cards fc on fc.id = cfv.card_id
      ${shownCustomFieldsOnly ? sql`where cfv.field_id in (
        select sf.id from shown_fields sf where sf.workspace_id = fc.workspace_id
      )` : sql``}
      group by cfv.card_id
    )
    select
      fc.id,
      fc.workspace_id as "workspaceId",
      fc.organisation_key as "organisationKey",
      fc.number,
      fc.key,
      fc.list_id as "listId",
      fc.board_id as "boardId",
      fc.title,
      fc.position,
      fc.due_date_local_date as "dueDateLocalDate",
      fc.due_date_slot as "dueDateSlot",
      fc.due_date_timezone as "dueDateTimezone",
      case when coalesce(wf.timeline, true) then fc.start_date_local_date end as "startDateLocalDate",
      fc.completed_at as "completedAt",
      fc.archived_at as "archivedAt",
      fc.cover_attachment_id as "coverAttachmentId",
      fc.in_progress_since as "inProgressSince",
      fc.in_progress_seconds as "inProgressSeconds",
      fc.recurrence,
      fc.created_at as "createdAt",
      fc.updated_at as "updatedAt",
      fc.has_description as "hasDescription",
      coalesce(comment_counts.comment_count, 0)::integer as "commentCount",
      coalesce(attachment_counts.attachment_count, 0)::integer as "attachmentCount",
      coalesce(checklist_counts.done_count, 0)::integer as "checklistDoneCount",
      coalesce(checklist_counts.total_count, 0)::integer as "checklistTotalCount",
      case when coalesce(wf.dependencies, true) then coalesce(blocker_counts.blocked_by_count, 0) else 0 end::integer as "blockedByCount",
      coalesce(label_ids.label_ids, '[]'::json) as "labelIds",
      coalesce(assignee_ids.assignee_ids, '[]'::json) as "assigneeIds",
      coalesce(custom_field_values.custom_field_values, '[]'::json) as "customFieldValues",
      cover.url as "coverUrl",
      cover.thumbnail_url as "coverThumbnailUrl",
      cover.cover_image_url as "coverImageUrl",
      cover.cover_image_width as "coverImageWidth",
      cover.cover_image_height as "coverImageHeight",
      cover.cover_image_color as "coverImageColor"
    from filtered_cards fc
    left join card_attachment cover on cover.id = fc.cover_attachment_id
    left join comment_counts on comment_counts.card_id = fc.id
    left join attachment_counts on attachment_counts.card_id = fc.id
    left join checklist_counts on checklist_counts.card_id = fc.id
    left join blocker_counts on blocker_counts.card_id = fc.id
    left join workspace_features wf on wf.id = fc.workspace_id
    left join label_ids on label_ids.card_id = fc.id
    left join assignee_ids on assignee_ids.card_id = fc.id
    left join custom_field_values on custom_field_values.card_id = fc.id
    order by fc.position, fc.id
  `);
  return result.rows;
}

type BoardSummaryOptions = {
  boardId: string;
  includeCompleted: boolean;
  includeArchived: boolean;
  completedCardsActiveDays: number;
  completedFrom?: Date | null;
  completedTo?: Date | null;
  assignedUserId?: string;
  listId?: string;
  limit?: number;
  offset?: number;
  /** Board-open only: avoid aggregating and transferring values its compact payload discards. */
  shownCustomFieldsOnly?: boolean;
};

export function loadBoardCardSummaries(options: BoardSummaryOptions & { projection: "board-open" }): Promise<CardSummaryRow<CompactCardCustomFieldValue>[]>;
export function loadBoardCardSummaries(options: BoardSummaryOptions & { projection?: "full" }): Promise<CardSummaryRow[]>;
export function loadBoardCardSummaries(options: BoardSummaryOptions & { projection?: "full" | "board-open" }): Promise<CardSummaryRow<CompactCardCustomFieldValue>[]> {
  return loadCardSummariesFromFilteredCards(sql`
    c.board_id = ${options.boardId}
    and ${options.listId ? sql`c.list_id = ${options.listId}` : sql`true`}
    and ${options.includeArchived ? sql`c.archived_at is not null` : sql`c.archived_at is null`}
    and ${completedVisibilityPredicate(options)}
    and ${options.assignedUserId ? sql`(
      exists (select 1 from card_assignee va where va.card_id = c.id and va.user_id = ${options.assignedUserId})
      or exists (
        select 1 from card_checklist_item vi
        inner join card_checklist vc on vc.id = vi.checklist_id
        where vc.card_id = c.id and vi.assignee_id = ${options.assignedUserId}
      )
    )` : sql`true`}
  `, options.limit === undefined ? undefined : { limit: options.limit, offset: options.offset ?? 0 }, options.projection === "board-open" || Boolean(options.shownCustomFieldsOnly), options.projection === "board-open");
}

export type SerializedCompactCardRow = {
  cardJson: string;
  coverUrl: string | null;
};

/**
 * Board-open fast path: builds each compact card JSON object directly in PostgreSQL so Node does
 * not decode ~35 columns + 3 nested JSON blobs + timestamps per card only to immediately re-encode
 * the ~1.5 MiB array in Fastify's serializer. Cover URLs remain signed in Node per request.
 */
export async function loadBoardCardSummariesJson(options: BoardSummaryOptions): Promise<SerializedCompactCardRow[]> {
  const whereClause = sql`
    c.board_id = ${options.boardId}
    and ${options.listId ? sql`c.list_id = ${options.listId}` : sql`true`}
    and ${options.includeArchived ? sql`c.archived_at is not null` : sql`c.archived_at is null`}
    and ${completedVisibilityPredicate(options)}
    and ${options.assignedUserId ? sql`(
      exists (select 1 from card_assignee va where va.card_id = c.id and va.user_id = ${options.assignedUserId})
      or exists (
        select 1 from card_checklist_item vi
        inner join card_checklist vc on vc.id = vi.checklist_id
        where vc.card_id = c.id and vi.assignee_id = ${options.assignedUserId}
      )
    )` : sql`true`}
  `;
  const page = options.limit === undefined ? undefined : { limit: options.limit, offset: options.offset ?? 0 };
  const result = await planCachedDb.execute<SerializedCompactCardRow>(sql`
    with filtered_cards as materialized (
      select
        c.id,
        c.workspace_id,
        c.organisation_key,
        c.number,
        c.key,
        c.list_id,
        c.board_id,
        c.title,
        c.position,
        c.due_date_local_date,
        c.due_date_slot,
        c.due_date_timezone,
        c.start_date_local_date,
        c.completed_at,
        c.archived_at,
        c.cover_attachment_id,
        c.in_progress_since,
        c.in_progress_seconds,
        c.recurrence,
        c.created_at,
        c.updated_at,
        (c.description is not null) as has_description
      from card c
      where ${whereClause}
      ${page ? sql`order by c.position, c.id limit ${page.limit} offset ${page.offset}` : sql``}
    ),
    comment_counts as (
      select cm.card_id, count(*)::integer as comment_count
      from comment cm
      inner join filtered_cards fc on fc.id = cm.card_id
      group by cm.card_id
    ),
    attachment_counts as (
      select ca.card_id, count(*)::integer as attachment_count
      from card_attachment ca
      inner join filtered_cards fc on fc.id = ca.card_id
      group by ca.card_id
    ),
    checklist_counts as (
      select
        cl.card_id,
        count(*)::integer as total_count,
        count(*) filter (where ci.completed_at is not null)::integer as done_count
      from card_checklist cl
      inner join filtered_cards fc on fc.id = cl.card_id
      inner join card_checklist_item ci on ci.checklist_id = cl.id
      group by cl.card_id
    ),
    workspace_features as (
      select w.id,
        (o.dependencies_enabled and w.dependencies_enabled) as dependencies,
        (o.timeline_enabled and w.timeline_enabled) as timeline
      from workspace w
      inner join client o on o.id = w.client_id
      where w.id in (select distinct fc.workspace_id from filtered_cards fc)
    ),
    blocker_counts as (
      select cr.target_card_id as card_id, count(*)::integer as blocked_by_count
      from card_relation cr
      inner join filtered_cards fc on fc.id = cr.target_card_id
      inner join card blocker on blocker.id = cr.source_card_id
      where cr.kind = 'blocks'
        and blocker.completed_at is null
        and blocker.archived_at is null
      group by cr.target_card_id
    ),
    label_ids as (
      select cla.card_id, json_agg(cla.label_id order by cla.assigned_at, cla.label_id) as label_ids
      from card_label_assignment cla
      inner join filtered_cards fc on fc.id = cla.card_id
      group by cla.card_id
    ),
    assignee_ids as (
      select ca.card_id, json_agg(ca.user_id order by ca.assigned_at, ca.user_id) as assignee_ids
      from card_assignee ca
      inner join filtered_cards fc on fc.id = ca.card_id
      group by ca.card_id
    ),
    shown_fields as materialized (
      select cf.id, cf.workspace_id
      from custom_field cf
      where cf.show_on_card = true
        and cf.archived_at is null
        and cf.workspace_id in (select distinct fc.workspace_id from filtered_cards fc)
    ),
    custom_field_values as (
      select
        cfv.card_id,
        json_agg(
          json_object(
            'cardId': cfv.card_id,
            'fieldId': cfv.field_id,
            'valueText': cfv.value_text,
            'valueNumber': cfv.value_number::text,
            'valueCheckbox': cfv.value_checkbox,
            'valueDate': cfv.value_date,
            'valueUrl': cfv.value_url,
            'valueOptionIds': cfv.value_option_ids,
            'valueUserIds': cfv.value_user_ids,
            'updatedAt': cfv.updated_at
            ABSENT ON NULL
          )
          order by cfv.field_id
        ) as custom_field_values
      from card_custom_field_value cfv
      inner join filtered_cards fc on fc.id = cfv.card_id
      where cfv.field_id in (
        select sf.id from shown_fields sf where sf.workspace_id = fc.workspace_id
      )
      group by cfv.card_id
    )
    select
      -- json_object(... ABSENT ON NULL) omits null keys during construction without re-parsing
      -- nested JSON trees (unlike json_strip_nulls, which ~2x slows down large-board SQL).
      json_object(
        'id': fc.id,
        'workspaceId': fc.workspace_id,
        'organisationKey': fc.organisation_key,
        'number': fc.number,
        'key': fc.key,
        'listId': fc.list_id,
        'boardId': fc.board_id,
        'title': fc.title,
        'position': fc.position::text,
        'createdAt': to_char(fc.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'updatedAt': to_char(fc.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'dueDateLocalDate': case when fc.due_date_local_date is not null then to_char(fc.due_date_local_date, 'YYYY-MM-DD') end,
        'dueDateSlot': fc.due_date_slot,
        'dueDateTimezone': fc.due_date_timezone,
        'startDateLocalDate': case when coalesce(wf.timeline, true) and fc.start_date_local_date is not null then to_char(fc.start_date_local_date, 'YYYY-MM-DD') end,
        'completedAt': case when fc.completed_at is not null then to_char(fc.completed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
        'archivedAt': case when fc.archived_at is not null then to_char(fc.archived_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
        'coverAttachmentId': fc.cover_attachment_id,
        'inProgressSince': case when fc.in_progress_since is not null then to_char(fc.in_progress_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
        'inProgressSeconds': nullif(fc.in_progress_seconds, 0),
        'recurrence': fc.recurrence,
        'coverImageWidth': case when fc.cover_attachment_id is not null then cover.cover_image_width end,
        'coverImageHeight': case when fc.cover_attachment_id is not null then cover.cover_image_height end,
        'coverImageColor': case when fc.cover_attachment_id is not null then cover.cover_image_color end,
        'hasDescription': case when fc.has_description then true end,
        'commentCount': nullif(comment_counts.comment_count, 0),
        'attachmentCount': nullif(attachment_counts.attachment_count, 0),
        'checklistDoneCount': nullif(checklist_counts.done_count, 0),
        'checklistTotalCount': nullif(checklist_counts.total_count, 0),
        'blockedByCount': case when coalesce(wf.dependencies, true) then nullif(blocker_counts.blocked_by_count, 0) end,
        'labelIds': label_ids.label_ids,
        'assigneeIds': assignee_ids.assignee_ids,
        'customFieldValues': custom_field_values.custom_field_values
        ABSENT ON NULL
      )::text as "cardJson",
      case when fc.cover_attachment_id is not null
        then coalesce(nullif(cover.thumbnail_url, ''), nullif(cover.cover_image_url, ''), nullif(cover.url, ''))
      end as "coverUrl"
    from filtered_cards fc
    left join card_attachment cover on cover.id = fc.cover_attachment_id
    left join comment_counts on comment_counts.card_id = fc.id
    left join attachment_counts on attachment_counts.card_id = fc.id
    left join checklist_counts on checklist_counts.card_id = fc.id
    left join blocker_counts on blocker_counts.card_id = fc.id
    left join workspace_features wf on wf.id = fc.workspace_id
    left join label_ids on label_ids.card_id = fc.id
    left join assignee_ids on assignee_ids.card_id = fc.id
    left join custom_field_values on custom_field_values.card_id = fc.id
    order by fc.position, fc.id
  `);
  return result.rows;
}

export function serializeCompactCardSummariesJson(rows: readonly SerializedCompactCardRow[]): string {
  if (rows.length === 0) return "[]";
  const parts = new Array<string>(rows.length);
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    if (row.coverUrl !== null) {
      const signed = signedAttachmentMediaUrl(row.coverUrl);
      if (signed !== null) {
        // `cardJson` is always a non-empty RFC 8259 JSON object (`{...}`) emitted by PostgreSQL.
        parts[i] = `${row.cardJson.slice(0, -1)},"coverUrl":${JSON.stringify(signed)}}`;
        continue;
      }
    }
    parts[i] = row.cardJson;
  }
  return `[${parts.join(",")}]`;
}

/** Hydrate only the already-authorized page; Global Work needs all custom fields for its table. */
export async function loadWorkCardSummaries(cardIds: string[]): Promise<CardSummaryRow<CompactCardCustomFieldValue>[]> {
  if (cardIds.length === 0) return [];
  const rows = await loadCardSummariesFromFilteredCards(
    eqAnyUuid(sql`c.id`, cardIds),
    undefined, false, true, true,
  );
  // The view query used Drizzle's timestamp mapping. Raw SQL preserves PG timestamp text, so
  // restore that mapping here to keep the existing Work response's ISO date representation.
  return rows.map((row) => ({
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
    completedAt: row.completedAt ? new Date(row.completedAt) : null,
    archivedAt: row.archivedAt ? new Date(row.archivedAt) : null,
  }));
}

export function toWireCardSummary<Value extends CompactCardCustomFieldValue>(
  row: CardSummaryRow<Value>,
  _clientId: string,
  // When provided, only inline custom-field values for these field ids. The board-open
  // payload uses this to ship just the values rendered as card badges (showOnCard fields);
  // the full set loads lazily for filters and the Table. Pass null/undefined to inline all.
  customFieldIds?: ReadonlySet<string> | null,
): Omit<WireCardSummary, "customFieldValues"> & { customFieldValues: Value[] } {
  // Board summaries feed compact card tiles, so prefer the 400px derivative. Card detail loads
  // attachment rows separately and continues to use the full original/large image.
  // Sign only the derivative that is returned. Eagerly signing all three media references wastes
  // URL parsing and HMAC work for two discarded URLs on every covered card in a board/work page.
  const summaryCoverUrl = row.coverAttachmentId
    ? signedAttachmentMediaUrl(row.coverThumbnailUrl)
      ?? signedAttachmentMediaUrl(row.coverImageUrl)
      ?? signedAttachmentMediaUrl(row.coverUrl)
    : null;

  return {
    id: row.id,
    workspaceId: row.workspaceId,
    organisationKey: row.organisationKey,
    number: row.number,
    key: row.key,
    listId: row.listId,
    boardId: row.boardId,
    title: row.title,
    position: row.position,
    dueDateLocalDate: row.dueDateLocalDate,
    dueDateSlot: row.dueDateSlot,
    dueDateTimezone: row.dueDateTimezone,
    startDateLocalDate: row.startDateLocalDate,
    completedAt: row.completedAt,
    archivedAt: row.archivedAt,
    coverAttachmentId: row.coverAttachmentId,
    inProgressSince: row.inProgressSince,
    inProgressSeconds: row.inProgressSeconds,
    recurrence: row.recurrence,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    hasDescription: row.hasDescription,
    commentCount: row.commentCount,
    attachmentCount: row.attachmentCount,
    checklistDoneCount: row.checklistDoneCount,
    checklistTotalCount: row.checklistTotalCount,
    blockedByCount: row.blockedByCount,
    coverUrl: row.coverAttachmentId ? summaryCoverUrl : null,
    // Geometry is meaningful only alongside a selected cover. Nullable legacy rows intentionally
    // keep the fixed-height client fallback instead of triggering storage reads during board load.
    coverImageWidth: row.coverAttachmentId ? row.coverImageWidth : null,
    coverImageHeight: row.coverAttachmentId ? row.coverImageHeight : null,
    coverImageColor: row.coverAttachmentId ? row.coverImageColor : null,
    labelIds: row.labelIds,
    assigneeIds: row.assigneeIds,
    customFieldValues: customFieldIds
      ? row.customFieldValues.filter((value) => customFieldIds.has(value.fieldId))
      : row.customFieldValues,
  };
}

/**
 * Direct compact wire shaping for queries (`board-open`, `work-cards-query`) whose SQL already
 * filtered and compacted `customFieldValues` with `ABSENT ON NULL`. Avoids allocating an
 * intermediate full `WireCardSummary` and re-cloning every custom-field value object per card.
 */
export function toCompactWireCardSummary(
  row: CardSummaryRow<CompactCardCustomFieldValue>,
  alreadyCompactCustomFields = true,
): CompactCardSummary {
  const out: CompactCardSummary = {
    id: row.id,
    workspaceId: row.workspaceId,
    organisationKey: row.organisationKey,
    number: row.number,
    key: row.key,
    listId: row.listId,
    boardId: row.boardId,
    title: row.title,
    position: row.position,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (row.dueDateLocalDate !== null) out.dueDateLocalDate = row.dueDateLocalDate;
  if (row.dueDateSlot !== null) out.dueDateSlot = row.dueDateSlot;
  if (row.dueDateTimezone !== null) out.dueDateTimezone = row.dueDateTimezone;
  if (row.startDateLocalDate !== null) out.startDateLocalDate = row.startDateLocalDate;
  if (row.completedAt !== null) out.completedAt = row.completedAt;
  if (row.archivedAt !== null) out.archivedAt = row.archivedAt;
  if (row.coverAttachmentId !== null) {
    out.coverAttachmentId = row.coverAttachmentId;
    const summaryCoverUrl = signedAttachmentMediaUrl(row.coverThumbnailUrl)
      ?? signedAttachmentMediaUrl(row.coverImageUrl)
      ?? signedAttachmentMediaUrl(row.coverUrl);
    if (summaryCoverUrl !== null) out.coverUrl = summaryCoverUrl;
    if (row.coverImageWidth !== null) out.coverImageWidth = row.coverImageWidth;
    if (row.coverImageHeight !== null) out.coverImageHeight = row.coverImageHeight;
    if (row.coverImageColor !== null) out.coverImageColor = row.coverImageColor;
  }
  if (row.inProgressSince !== null) out.inProgressSince = row.inProgressSince;
  if (row.inProgressSeconds) out.inProgressSeconds = row.inProgressSeconds;
  if (row.hasDescription) out.hasDescription = true;
  if (row.commentCount) out.commentCount = row.commentCount;
  if (row.attachmentCount) out.attachmentCount = row.attachmentCount;
  if (row.checklistDoneCount) out.checklistDoneCount = row.checklistDoneCount;
  if (row.checklistTotalCount) out.checklistTotalCount = row.checklistTotalCount;
  if (row.blockedByCount) out.blockedByCount = row.blockedByCount;
  if (row.labelIds.length) out.labelIds = row.labelIds;
  if (row.assigneeIds.length) out.assigneeIds = row.assigneeIds;
  if (row.customFieldValues.length) {
    out.customFieldValues = alreadyCompactCustomFields
      ? row.customFieldValues
      : row.customFieldValues.map(compactCardCustomFieldValue);
  }
  return out;
}
