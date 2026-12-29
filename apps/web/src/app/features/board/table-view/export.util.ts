import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { cardPath } from "@kanera/shared/card-links";
import type { WireCardSummary } from "@kanera/shared/events";
import type { Cell, SheetData } from "write-excel-file/browser";
import { groupCards } from "./group-by.util";
import type {
  AggregateConfig,
  AggregateMetric,
  AnyCard,
  AnyCustomField,
  AnyLabel,
  AnyList,
  AnyMember,
  CardGroup,
  GroupBy,
} from "./table-view.types";
import { formatDateTime } from "../../../shared/date-format";
import { icu } from "../../../core/i18n/icu";
import { describeRecurrence } from "../card-recurrence.util";
import { hasTimeInProgress, timeInProgressMs } from "../time-in-progress.util";

// Workbook headings are written in the viewer's language. The row objects below are keyed by these
// same header strings, so every lookup goes through the constants rather than literal English.
const GROUP_HEADER = $localize`:Spreadsheet export column header - the group a card row belongs to:Group`;
const KEY_HEADER = $localize`:Spreadsheet export column header - the card key, e.g. ENG-12:Key`;
const TITLE_HEADER = $localize`:Spreadsheet export column header - card title:Title`;
const CARD_DETAIL_LINK_HEADER = $localize`:Spreadsheet export column header - link to open the card:Card detail link`;
// "Overall" is also the group value the Report sheet's formulas look up on the Summary sheet, so it
// must be the same string in both places.
const OVERALL_GROUP = $localize`:Spreadsheet export row label for totals across every group:Overall`;
const SUMMARY_ROW = $localize`:Spreadsheet export row label for a group's aggregate values:Summary`;
const TOTAL_ROW = $localize`:Spreadsheet export row label for a group's total:Total`;
const SPLIT_HEADER = $localize`:Spreadsheet export column header - the second dimension aggregates are split by:Split`;
const NO_BREAKDOWN = $localize`:Spreadsheet export note - the aggregates are not broken down by a second dimension:No breakdown`;
// Metric names are written into the Summary sheet and matched by the Report sheet's SUMIFS criteria,
// so the cell and the formula both use this table.
const METRIC_LABEL: Record<AggregateMetric, string> = {
  sum: $localize`:Spreadsheet export metric name - total of a number field:sum`,
  avg: $localize`:Spreadsheet export metric name - average of a number field:avg`,
};

function cardCountLabel(count: number): string {
  return icu($localize`:Spreadsheet export - number of cards in a group:{count, plural, one {# card} other {# cards}}`, { count });
}

function groupedByLabel(dimension: string): string {
  return $localize`:Spreadsheet export note - the dimension cards are grouped by:Grouped by ${dimension}:dimension:`;
}

function breakDownByLabel(dimension: string): string {
  return $localize`:Spreadsheet export note - the second dimension aggregates are split by:Break down by ${dimension}:dimension:`;
}

export interface BoardExportSummary {
  id: string;
  name: string;
}

export interface BoardExportColumn {
  id: string;
  label: string;
}

export interface BoardExportContext {
  board: BoardExportSummary;
  exportedAt: string;
  groupBy: string;
  sortBy: string;
  columns: BoardExportColumn[];
  aggregateConfig: AggregateConfig;
  // Secondary dimension each group's aggregate is broken down by ("none" = no breakdown). Its
  // human label for display lives in metadata; the raw GroupBy here drives the sub-partition.
  aggregateSplitBy: GroupBy;
  aggregateSplitLabel: string;
  groups: CardGroup[];
  lists: AnyList[];
  cardLabels: AnyLabel[];
  labelsByCard: Map<string, AnyLabel[]>;
  assigneesByCard: Map<string, AnyMember[]>;
  customFields: AnyCustomField[];
  members: AnyMember[];
  customFieldValuesByCardAndField: Map<string, Map<string, CardCustomFieldValue>>;
  commentCounts: Map<string, number>;
  attachmentCountByCard: Map<string, number>;
  boardSummariesById: Map<string, BoardExportSummary> | null;
  /** Personal ranks for board tables, with group-specific ranks taking precedence where supplied. */
  priorityRanksByCard?: ReadonlyMap<string, number>;
  priorityRanksByGroup?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  currentUserId: string | null;
  cardLinkBaseUrl?: string;
  /** Disabled boards retain history but exclude it from visible exports and aggregates. */
  inProgressEnabledForCard?: (card: AnyCard) => boolean;
  /** Each card's workspace time zone, whose working hours time in progress counts. Default UTC. */
  timeZoneForCard?: (card: AnyCard) => string;
}

export interface BoardExportPayload {
  metadata: {
    boardId: string;
    boardName: string;
    exportedAt: string;
    groupBy: string;
    sortBy: string;
    columns: BoardExportColumn[];
    aggregateConfig: AggregateConfig;
    aggregateSplitBy: string;
  };
  groups: BoardExportGroup[];
  /**
   * Aggregates in tidy/long form (one row per group × field × metric × split bucket) so the
   * workbook's Summary sheet is directly usable in Excel PivotTables, SUMIFS and AutoFilter —
   * unlike embedding aggregate values as columns on the grouped Cards sheet, which cannot be
   * filtered or referenced cleanly.
   */
  summary: AggregateSummaryRow[];
  /** Overall aggregates across the deduplicated exported cards, matching the table-view total row. */
  overallSummary: AggregateSummaryRow[];
}

export interface BoardExportGroup {
  key: string;
  label: string;
  cardCount: number;
  cards: BoardExportCard[];
}

export interface AggregateSummaryRow {
  /** Top-level group value, e.g. the Client. */
  group: string;
  /** Split-dimension bucket (e.g. Dev Type), or null when no split is active. */
  split: string | null;
  /** Numeric field name being aggregated, e.g. "Billing Hours". */
  field: string;
  metric: AggregateMetric;
  /** Group-level total for this field/metric when a breakdown is active. */
  total: number | null;
  value: number;
}

export type BoardExportCard = Record<string, string | number | boolean | null>;

export interface WorkbookRows {
  headers: string[];
  rows: BoardExportCard[];
}

export type WorkbookPrimitiveCell = string | number | boolean | null;

export interface WorkbookFormulaCell {
  type: "Formula";
  value: string;
}

export type WorkbookCell = WorkbookPrimitiveCell | WorkbookFormulaCell;

export interface WorkbookSheet {
  name: string;
  rows: WorkbookCell[][];
  columnWidths: number[];
  boldRows: number[];
  autoFilterRange?: string;
}

export interface WorkbookExport {
  sheets: WorkbookSheet[];
}

export interface BoardExportSnapshot {
  cards: AnyCard[];
  customFieldValuesByCardAndField: Map<string, Map<string, CardCustomFieldValue>>;
  labelsByCard: Map<string, AnyLabel[]>;
  assigneesByCard: Map<string, AnyMember[]>;
  commentCounts: Map<string, number>;
  attachmentCountByCard: Map<string, number>;
}

// Lookups built once per export instead of re-scanning ctx arrays for every card/field/group.
// Each cell resolution would otherwise be O(lists + customFields + members), making a full
// export O(cards × fields × (lists + customFields + members)) on large boards.
interface ExportIndex {
  listById: Map<string, AnyList>;
  customFieldById: Map<string, AnyCustomField>;
  memberNameById: Map<string, string>;
  optionLabelById: Map<string, string>;
}

function buildExportIndex(ctx: BoardExportContext): ExportIndex {
  // Select-option ids are globally unique, so a single label map across all fields is safe.
  const optionLabelById = new Map<string, string>();
  for (const field of ctx.customFields) {
    if ("options" in field && field.options) {
      for (const option of field.options) optionLabelById.set(option.id, option.label);
    }
  }
  return {
    listById: new Map(ctx.lists.map((list) => [list.id, list])),
    customFieldById: new Map(ctx.customFields.map((field) => [field.id, field])),
    memberNameById: new Map(ctx.members.map((member) => [member.userId, member.displayName])),
    optionLabelById,
  };
}

export function buildBoardExportPayload(ctx: BoardExportContext): BoardExportPayload {
  const index = buildExportIndex(ctx);
  return {
    metadata: {
      boardId: ctx.board.id,
      boardName: ctx.board.name,
      exportedAt: ctx.exportedAt,
      groupBy: ctx.groupBy,
      sortBy: ctx.sortBy,
      columns: ctx.columns,
      aggregateConfig: ctx.aggregateConfig,
      aggregateSplitBy: ctx.aggregateSplitLabel,
    },
    groups: ctx.groups.map((group) => ({
      key: group.key,
      label: group.label,
      cardCount: group.cards.length,
      cards: group.cards.map((card) => exportCardForGroup(group, card, ctx, index)),
    })),
    summary: buildSummaryRows(ctx, index),
    overallSummary: buildOverallSummaryRows(ctx, index),
  };
}

export function buildWorkbookExport(payload: BoardExportPayload): WorkbookExport {
  const { headers } = buildWorkbookRows(payload);
  const cardsRows: WorkbookCell[][] = [
    [$localize`:Spreadsheet export title:Kanera export: ${payload.metadata.boardName}:boardName:`],
    [
      $localize`:Spreadsheet export note - when the file was exported:Exported ${formatExportedAt(payload.metadata.exportedAt)}:dateTime:`,
      groupedByLabel(payload.metadata.groupBy),
      $localize`:Spreadsheet export note - the sort order used:Sorted by ${payload.metadata.sortBy}:sortOrder:`,
    ],
    [],
    headers,
  ];
  const headerRowNumber = cardsRows.length;
  const boldRows = [0, 1, headerRowNumber - 1];

  // Aggregates deliberately do NOT sit on this grouped, human-readable sheet — a group-header row
  // carrying summary values can't be filtered, summed or referenced. They live on the Summary sheet.
  for (const group of payload.groups) {
    boldRows.push(cardsRows.length);
    cardsRows.push([group.label, cardCountLabel(group.cardCount)]);
    for (const card of group.cards) {
      cardsRows.push(headers.map((header) => card[header] ?? null));
    }
  }

  const sheets: WorkbookSheet[] = [
    {
      name: $localize`:Spreadsheet sheet name - the list of exported cards:Cards`,
      rows: cardsRows,
      columnWidths: headers.map((header, index) => widthForColumn(header, index, cardsRows)),
      boldRows,
      autoFilterRange: `A${headerRowNumber}:${columnName(headers.length)}${cardsRows.length}`,
    },
  ];

  const summarySheet = buildSummarySheet(payload);
  if (summarySheet) {
    sheets.push(summarySheet);
    sheets.push(buildReportSheet(payload, summarySheet));
  }

  return { sheets };
}

/**
 * Tidy/long summary sheet: dimension columns (group, optional breakdown, field, metric) then a
 * numeric Value column and, when broken down, the group Total. This is the shape Excel PivotTables
 * and SUMIFS expect, so clients can filter and compute against the aggregates directly.
 */
function buildSummarySheet(payload: BoardExportPayload): WorkbookSheet | null {
  const summary = [...payload.summary, ...payload.overallSummary];
  if (!summary.length) return null;
  const splitActive = summary.some((row) => row.split !== null);
  const groupHeader = payload.metadata.groupBy || GROUP_HEADER;
  const splitHeader = payload.metadata.aggregateSplitBy || SPLIT_HEADER;

  const headers: string[] = [groupHeader];
  if (splitActive) headers.push(splitHeader);
  headers.push(
    $localize`:Spreadsheet export column header - the number field being aggregated:Field`,
    $localize`:Spreadsheet export column header - sum or average:Metric`,
    $localize`:Spreadsheet export column header - the aggregate value:Value`,
  );
  if (splitActive) headers.push(TOTAL_ROW);

  const rows: WorkbookCell[][] = [
    [$localize`:Spreadsheet export title of the aggregate summary sheet:Kanera summary: ${payload.metadata.boardName}:boardName:`],
    [groupedByLabel(payload.metadata.groupBy), splitActive ? breakDownByLabel(splitHeader) : NO_BREAKDOWN],
    [],
    headers,
  ];
  const headerRowNumber = rows.length;

  for (const row of summary) {
    const cells: WorkbookCell[] = [row.group];
    if (splitActive) cells.push(row.split ?? "");
    cells.push(row.field, METRIC_LABEL[row.metric], row.value);
    if (splitActive) cells.push(row.total);
    rows.push(cells);
  }

  return {
    name: $localize`:Spreadsheet sheet name - aggregate values per group:Summary`,
    rows,
    columnWidths: headers.map((header, index) => widthForColumn(header, index, rows)),
    boldRows: [0, 1, headerRowNumber - 1],
    autoFilterRange: `A${headerRowNumber}:${columnName(headers.length)}${rows.length}`,
  };
}

function buildReportSheet(payload: BoardExportPayload, summarySheet: WorkbookSheet): WorkbookSheet {
  const summary = payload.summary;
  const splitActive = summary.some((row) => row.split !== null);
  const groupHeader = payload.metadata.groupBy || GROUP_HEADER;
  const splitHeader = payload.metadata.aggregateSplitBy || SPLIT_HEADER;
  const aggregateKeys = uniqueSummaryKeys(summary);
  const aggregateHeaders = aggregateKeys.map((key) => aggregateHeader(key));
  const headers = [groupHeader, TITLE_HEADER, ...(splitActive ? [splitHeader] : []), ...aggregateHeaders];
  const rows: WorkbookCell[][] = [
    [$localize`:Spreadsheet export title of the report sheet:Kanera report: ${payload.metadata.boardName}:boardName:`],
    [
      groupedByLabel(payload.metadata.groupBy),
      splitActive ? breakDownByLabel(payload.metadata.aggregateSplitBy) : NO_BREAKDOWN,
    ],
    [],
    headers,
  ];

  for (const group of unique(summary.map((row) => row.group))) {
    const groupRows = summary.filter((row) => row.group === group);
    const exportGroup = payload.groups.find((item) => item.label === group);
    for (const card of exportGroup?.cards ?? []) {
      const row: WorkbookCell[] = [group, card[TITLE_HEADER] ?? ""];
      if (splitActive) row.push(card[splitHeader] ?? "");
      row.push(...aggregateKeys.map((key) => card[key.field] ?? null));
      rows.push(row);
    }

    // Keep the presentation sheet tied to the tidy Summary table with formulas, so the workbook has
    // one aggregate source of truth while still offering a client-friendly single-sheet layout.
    const breakdowns = splitActive ? unique(groupRows.map((row) => row.split ?? "")) : [""];
    for (const breakdown of breakdowns) {
      const rowNumber = rows.length + 1;
      const row: WorkbookCell[] = [group, SUMMARY_ROW];
      if (splitActive) row.push(breakdown);
      row.push(
        ...aggregateKeys.map((key) => ({
          type: "Formula" as const,
          value: summaryLookupFormula({
            summarySheet,
            rowNumber,
            splitActive,
            field: key.field,
            metric: key.metric,
          }),
        })),
      );
      rows.push(row);
    }
    rows.push([
      group,
      TOTAL_ROW,
      ...(splitActive ? [""] : []),
      ...aggregateKeys.map((key) => ({
        type: "Formula" as const,
        value: totalFormula({
          summarySheet,
          group,
          splitActive,
          field: key.field,
          metric: key.metric,
        }),
      })),
    ]);
    rows.push([]);
  }

  if (payload.overallSummary.length) {
    rows.push(...overallReportRows(payload, aggregateKeys, summarySheet, splitActive, rows.length + 1));
  }

  return {
    name: $localize`:Spreadsheet sheet name - per-group report with cards and totals:Report`,
    rows,
    columnWidths: headers.map((header, index) => widthForColumn(header, index, rows)),
    boldRows: [0, 1, 3],
    autoFilterRange: `A4:${columnName(headers.length)}${Math.max(4, rows.length)}`,
  };
}

function overallReportRows(
  payload: BoardExportPayload,
  aggregateKeys: { field: string; metric: AggregateMetric }[],
  summarySheet: WorkbookSheet,
  splitActive: boolean,
  startRowNumber: number,
): WorkbookCell[][] {
  const rows: WorkbookCell[][] = [];
  const summary = payload.overallSummary;
  const breakdowns = splitActive ? unique(summary.map((row) => row.split ?? "")) : [""];
  const cardCount = dedupedExportCardCount(payload.groups);
  rows.push([$localize`:Spreadsheet export heading for totals across every group:Overall totals`, cardCountLabel(cardCount)]);
  let rowNumber = startRowNumber + 1;
  for (const breakdown of breakdowns) {
    const row: WorkbookCell[] = [OVERALL_GROUP, splitActive ? SUMMARY_ROW : TOTAL_ROW];
    if (splitActive) row.push(breakdown);
    row.push(
      ...aggregateKeys.map((key) => ({
        type: "Formula" as const,
        value: summaryLookupFormula({
          summarySheet,
          rowNumber,
          splitActive,
          field: key.field,
          metric: key.metric,
        }),
      })),
    );
    rows.push(row);
    rowNumber += 1;
  }
  if (splitActive) {
    rows.push([
      OVERALL_GROUP,
      TOTAL_ROW,
      "",
      ...aggregateKeys.map((key) => ({
        type: "Formula" as const,
        value: totalFormula({
          summarySheet,
          group: OVERALL_GROUP,
          splitActive,
          field: key.field,
          metric: key.metric,
        }),
      })),
    ]);
  }
  return rows;
}

function buildWorkbookRows(payload: BoardExportPayload): WorkbookRows {
  const headers = [
    GROUP_HEADER,
    KEY_HEADER,
    TITLE_HEADER,
    ...payload.metadata.columns.map((column) => column.label),
    CARD_DETAIL_LINK_HEADER,
  ];

  const rows: BoardExportCard[] = [];
  for (const group of payload.groups) {
    rows.push({
      [GROUP_HEADER]: group.label,
      [TITLE_HEADER]: cardCountLabel(group.cardCount),
    });
    rows.push(...group.cards);
  }

  return { headers, rows };
}

function uniqueSummaryKeys(summary: AggregateSummaryRow[]): { field: string; metric: AggregateMetric }[] {
  const seen = new Set<string>();
  const keys: { field: string; metric: AggregateMetric }[] = [];
  for (const row of summary) {
    const key = `${row.field}\u0000${row.metric}`;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push({ field: row.field, metric: row.metric });
  }
  return keys;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function aggregateHeader(key: { field: string; metric: AggregateMetric }): string {
  return key.metric === "sum"
    ? key.field
    : $localize`:Spreadsheet export column header - a number field followed by the metric name:${key.field}:field: ${METRIC_LABEL[key.metric]}:metric:`;
}

function summaryLookupFormula(input: {
  summarySheet: WorkbookSheet;
  rowNumber: number;
  splitActive: boolean;
  field: string;
  metric: AggregateMetric;
}): string {
  const valueColumn = input.splitActive ? "E" : "D";
  const fieldColumn = input.splitActive ? "C" : "B";
  const metricColumn = input.splitActive ? "D" : "C";
  const criteria = [
    `${quotedSheet(input.summarySheet.name)}!$A:$A,$A${input.rowNumber}`,
    ...(input.splitActive ? [`${quotedSheet(input.summarySheet.name)}!$B:$B,$C${input.rowNumber}`] : []),
    `${quotedSheet(input.summarySheet.name)}!$${fieldColumn}:$${fieldColumn},${excelString(input.field)}`,
    `${quotedSheet(input.summarySheet.name)}!$${metricColumn}:$${metricColumn},${excelString(METRIC_LABEL[input.metric])}`,
  ];
  return `SUMIFS(${quotedSheet(input.summarySheet.name)}!$${valueColumn}:$${valueColumn},${criteria.join(",")})`;
}

function totalFormula(input: {
  summarySheet: WorkbookSheet;
  group: string;
  splitActive: boolean;
  field: string;
  metric: AggregateMetric;
}): string {
  const valueColumn = input.splitActive ? "F" : "D";
  const fieldColumn = input.splitActive ? "C" : "B";
  const metricColumn = input.splitActive ? "D" : "C";
  const criteria = [
    `${quotedSheet(input.summarySheet.name)}!$A:$A,${excelString(input.group)}`,
    `${quotedSheet(input.summarySheet.name)}!$${fieldColumn}:$${fieldColumn},${excelString(input.field)}`,
    `${quotedSheet(input.summarySheet.name)}!$${metricColumn}:$${metricColumn},${excelString(METRIC_LABEL[input.metric])}`,
  ];
  // With breakdowns, Summary repeats the true group/overall total on every split bucket row.
  // Use MAXIFS to retrieve that repeated scalar instead of summing buckets or averaging sums.
  const fn = input.splitActive ? "MAXIFS" : input.metric === "avg" ? "AVERAGEIFS" : "SUMIFS";
  return `${fn}(${quotedSheet(input.summarySheet.name)}!$${valueColumn}:$${valueColumn},${criteria.join(",")})`;
}

/**
 * Spreadsheet apps run a CSV cell that starts with =, +, - or @ as a formula, and card titles,
 * names and field values are written by anyone on the board. A leading apostrophe makes the cell
 * plain text. Plain numbers ("-5", "+2.5") are left alone so they still sort and sum.
 */
export function neutraliseSpreadsheetFormula(value: string): string {
  if (!/^[=+\-@\t\r]/.test(value) || /^[+-]?\d+(?:[.,]\d+)?$/.test(value)) return value;
  return `'${value}`;
}

function quotedSheet(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}

function excelString(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function widthForColumn(header: string, index: number, rows: WorkbookCell[][]): number {
  const headerWidth = header.length + 2;
  const contentWidth = rows.reduce((max, row) => {
    return Math.max(max, stringWidth(row[index]));
  }, headerWidth);
  return Math.min(42, Math.max(12, contentWidth + 2));
}

function stringWidth(value: WorkbookCell | undefined): number {
  if (value === null || value === undefined) return 0;
  if (isWorkbookFormulaCell(value)) return 8;
  return String(value).length;
}

function isWorkbookFormulaCell(value: WorkbookCell): value is WorkbookFormulaCell {
  return Boolean(value && typeof value === "object" && "type" in value && value.type === "Formula");
}

/**
 * A built sheet as write-excel-file's own cell matrix.
 *
 * The builders above stay free of any write-excel-file value shape so they remain unit-testable
 * without the library; this is the single place that translation happens, shared by every view that
 * exports a workbook so the two cannot render the same sheet differently.
 */
export function styledSheetData(sheet: WorkbookSheet): SheetData {
  const boldRows = new Set(sheet.boldRows);
  return sheet.rows.map((row, rowIndex) =>
    row.map((value): Cell => {
      if (value === null) return null;
      if (isWorkbookFormulaCell(value)) return { value: value.value, type: "Formula" };
      return boldRows.has(rowIndex) ? { value, fontWeight: "bold" } : value;
    }),
  );
}

function columnName(count: number): string {
  let n = count;
  let name = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    name = String.fromCharCode(65 + r) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function formatExportedAt(value: string): string {
  return formatDateTime(value, "medium") || value;
}

export function sanitizeExportFileName(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 80)
    .trim();
  return cleaned || "board";
}

export function timestampForFileName(value: string): string {
  return value.replace(/[:.]/g, "-");
}

export function boardExportSnapshotFromCards(
  cards: WireCardSummary[],
  labels: AnyLabel[],
  members: AnyMember[],
): BoardExportSnapshot {
  const labelsById = new Map(labels.map((label) => [label.id, label]));
  const membersById = new Map(members.map((member) => [member.userId, member]));
  const customFieldValuesByCardAndField = new Map<string, Map<string, CardCustomFieldValue>>();
  const labelsByCard = new Map<string, AnyLabel[]>();
  const assigneesByCard = new Map<string, AnyMember[]>();
  const commentCounts = new Map<string, number>();
  const attachmentCountByCard = new Map<string, number>();

  for (const card of cards) {
    const valuesByField = new Map<string, CardCustomFieldValue>();
    for (const value of card.customFieldValues) valuesByField.set(value.fieldId, value);
    customFieldValuesByCardAndField.set(card.id, valuesByField);
    labelsByCard.set(card.id, card.labelIds.map((id) => labelsById.get(id)).filter((label): label is AnyLabel => Boolean(label)));
    assigneesByCard.set(card.id, card.assigneeIds.map((id) => membersById.get(id)).filter((member): member is AnyMember => Boolean(member)));
    commentCounts.set(card.id, card.commentCount);
    attachmentCountByCard.set(card.id, card.attachmentCount);
  }

  return {
    cards,
    customFieldValuesByCardAndField,
    labelsByCard,
    assigneesByCard,
    commentCounts,
    attachmentCountByCard,
  };
}

function exportCardForGroup(group: CardGroup, card: AnyCard, ctx: BoardExportContext, index: ExportIndex): BoardExportCard {
  const row: BoardExportCard = {
    [GROUP_HEADER]: group.label,
    [KEY_HEADER]: card.key,
    [TITLE_HEADER]: card.title,
  };
  for (const column of ctx.columns) {
    row[column.label] = valueForColumn(group.key, card, column.id, ctx, index);
  }
  row[CARD_DETAIL_LINK_HEADER] = cardDetailLink(card, ctx);
  return row;
}

function cardDetailLink(card: AnyCard, ctx: BoardExportContext): string {
  const path = cardPath(card.organisationKey, card.key);
  return ctx.cardLinkBaseUrl ? new URL(path, ctx.cardLinkBaseUrl).toString() : path;
}

function valueForColumn(
  groupKey: string,
  card: AnyCard,
  columnId: string,
  ctx: BoardExportContext,
  index: ExportIndex,
): string | number | boolean | null {
  switch (columnId) {
    case "priority":
      return ctx.priorityRanksByGroup?.get(groupKey)?.get(card.id)
        ?? ctx.priorityRanksByCard?.get(card.id)
        ?? null;
    case "status":
      return index.listById.get(card.listId)?.name ?? null;
    case "board":
      return ctx.boardSummariesById?.get(card.boardId)?.name ?? ctx.board.name;
    case "assignees":
      return joinNames(ctx.assigneesByCard.get(card.id)?.map((member) => member.displayName));
    case "start":
      return card.startDateLocalDate ?? null;
    case "due":
      return card.dueDateLocalDate ?? null;
    case REPEATS_EXPORT_ID:
      return card.recurrence ? describeRecurrence(card.recurrence) : null;
    case "labels":
      return joinNames(ctx.labelsByCard.get(card.id)?.map((label) => label.name));
    case "checklist":
      return checklistSummary(card);
    case "updated":
      return formatDateValue(card.updatedAt);
    case "created":
      return formatDateValue(card.createdAt);
    // Tracked time as of the export, in hours: a number a spreadsheet can sum, where the cell's
    // "3d" is text. The header says so (see `IN_PROGRESS_EXPORT_LABEL`).
    case IN_PROGRESS_COLUMN_ID:
      return inProgressHours(card, ctx);
    // Not a Table column — the sheet dropped it, since the row payloads the cross-board views carry
    // only ever had `hasDescription` and the cell was permanently empty. The completed-cards panel
    // still asks for it by id in its own export, where a "Yes" column is worth having.
    case "description":
      return "hasDescription" in card
        ? (card.hasDescription ? $localize`:Spreadsheet cell - the card has a description:Yes` : null)
        : plainText((card as { description?: string | null }).description ?? null);
    default:
      if (columnId.startsWith("cf:")) return customFieldValue(card.id, columnId.slice(3), ctx, index);
      return null;
  }
}

function buildSummaryRows(ctx: BoardExportContext, index: ExportIndex): AggregateSummaryRow[] {
  const rows: AggregateSummaryRow[] = [];
  const splitActive = ctx.aggregateSplitBy !== "none";
  for (const group of ctx.groups) {
    // When splitting, sub-partition this group's cards once (reusing the Table's grouping) so
    // every numeric field shares the same buckets. A card with a multi-value split dimension lands
    // in several buckets, matching how the Table repeats such cards across groups.
    const buckets = splitActive
      ? groupCards(group.cards, ctx.aggregateSplitBy, "position", {
          lists: ctx.lists,
          labels: ctx.cardLabels,
          members: ctx.members,
          customFields: ctx.customFields,
          labelsByCard: ctx.labelsByCard,
          assigneesByCard: ctx.assigneesByCard,
          customFieldValuesByCardAndField: ctx.customFieldValuesByCardAndField,
          currentUserId: ctx.currentUserId,
        })
      : null;

    for (const [fieldId, metrics] of Object.entries(ctx.aggregateConfig)) {
      const target = aggregateTarget(fieldId, ctx, index);
      if (!target) continue;
      for (const metric of metrics) {
        if (buckets) {
          // Keep one row per bucket while carrying the true group total as a column. This preserves
          // tidy summary data without making totals depend on summing bucket values (especially avg).
          const total = metricOver(group.cards, target, metric);
          if (total === null) continue;
          for (const bucket of buckets) {
            const value = metricOver(bucket.cards, target, metric);
            if (value === null) continue;
            rows.push({ group: group.label, split: bucket.label, field: target.name, metric, total, value });
          }
        } else {
          const value = metricOver(group.cards, target, metric);
          if (value === null) continue;
          rows.push({ group: group.label, split: null, field: target.name, metric, total: null, value });
        }
      }
    }
  }
  return rows;
}

function buildOverallSummaryRows(ctx: BoardExportContext, index: ExportIndex): AggregateSummaryRow[] {
  const rows: AggregateSummaryRow[] = [];
  const cards = dedupedCards(ctx.groups);
  const splitActive = ctx.aggregateSplitBy !== "none";
  const buckets = splitActive
    ? groupCards(cards, ctx.aggregateSplitBy, "position", {
        lists: ctx.lists,
        labels: ctx.cardLabels,
        members: ctx.members,
        customFields: ctx.customFields,
        labelsByCard: ctx.labelsByCard,
        assigneesByCard: ctx.assigneesByCard,
        customFieldValuesByCardAndField: ctx.customFieldValuesByCardAndField,
        currentUserId: ctx.currentUserId,
      })
    : null;

  for (const [fieldId, metrics] of Object.entries(ctx.aggregateConfig)) {
    const target = aggregateTarget(fieldId, ctx, index);
    if (!target) continue;
    for (const metric of metrics) {
      if (buckets) {
        const total = metricOver(cards, target, metric);
        if (total === null) continue;
        for (const bucket of buckets) {
          const value = metricOver(bucket.cards, target, metric);
          if (value === null) continue;
          rows.push({ group: OVERALL_GROUP, split: bucket.label, field: target.name, metric, total, value });
        }
      } else {
        const value = metricOver(cards, target, metric);
        if (value === null) continue;
        rows.push({ group: OVERALL_GROUP, split: null, field: target.name, metric, total: null, value });
      }
    }
  }

  return rows;
}

function dedupedCards(groups: CardGroup[]): AnyCard[] {
  const byId = new Map<string, AnyCard>();
  for (const group of groups) {
    for (const card of group.cards) {
      if (!byId.has(card.id)) byId.set(card.id, card);
    }
  }
  return [...byId.values()];
}

function dedupedExportCardCount(groups: BoardExportGroup[]): number {
  const ids = new Set<string>();
  for (const group of groups) {
    for (const card of group.cards) {
      const link = card[CARD_DETAIL_LINK_HEADER];
      if (typeof link === "string") ids.add(link);
      else ids.add(`${group.label}\u0000${String(card[TITLE_HEADER] ?? "")}`);
    }
  }
  return ids.size;
}

/** Sum or average of a numeric field across the given cards, or null when no card holds a value. */
/** The table column id of time in progress, which aggregates alongside number custom fields. */
export const IN_PROGRESS_COLUMN_ID = "inProgress";

/** Not a Table column: exports add it after the visible ones when an exported card repeats. */
export const REPEATS_EXPORT_ID = "repeats";
export const REPEATS_EXPORT_LABEL = $localize`:Spreadsheet export column header - the card's repeat rule:Repeats`;
/** Its exported header: the unit has to travel with the numbers. */
export const IN_PROGRESS_EXPORT_LABEL = $localize`:Spreadsheet export column header - tracked time in progress, in hours:Time in progress (hours)`;

type AggregateTarget = { name: string; valueOf: (card: AnyCard) => number | null };

/**
 * What an aggregate key sums: a number custom field (keyed by its id) or time in progress (keyed by
 * its column id, which cannot collide with a field's uuid). Anything else, such as a field since
 * deleted or retyped, is skipped.
 */
function aggregateTarget(key: string, ctx: BoardExportContext, index: ExportIndex): AggregateTarget | null {
  if (key === IN_PROGRESS_COLUMN_ID) {
    return { name: IN_PROGRESS_EXPORT_LABEL, valueOf: (card) => inProgressHours(card, ctx) };
  }
  const field = index.customFieldById.get(key);
  if (!field || field.type !== "number") return null;
  return {
    name: field.name,
    valueOf: (card) => numberValue(ctx.customFieldValuesByCardAndField.get(card.id)?.get(key)?.valueNumber),
  };
}

/** Tracked hours at `at`, to two decimals; null for a card with no tracked time (so averages skip it). */
function inProgressHours(card: AnyCard, ctx: BoardExportContext): number | null {
  if (ctx.inProgressEnabledForCard?.(card) === false || !hasTimeInProgress(card)) return null;
  const now = new Date(ctx.exportedAt).getTime();
  const timeZone = ctx.timeZoneForCard?.(card) ?? "UTC";
  return Math.round((timeInProgressMs(card, now, timeZone) / 3_600_000) * 100) / 100;
}

function metricOver(cards: CardGroup["cards"], target: AggregateTarget, metric: AggregateMetric): number | null {
  const numbers = cards
    .map((card) => target.valueOf(card))
    .filter((value): value is number => value !== null);
  if (!numbers.length) return null;
  const sum = numbers.reduce((accumulator, value) => accumulator + value, 0);
  return metric === "avg" ? sum / numbers.length : sum;
}

function customFieldValue(cardId: string, fieldId: string, ctx: BoardExportContext, index: ExportIndex): string | number | boolean | null {
  const value = ctx.customFieldValuesByCardAndField.get(cardId)?.get(fieldId);
  if (!value) return null;
  const field = index.customFieldById.get(fieldId);
  switch (field?.type) {
    case "select": {
      const labels = (value.valueOptionIds ?? [])
        .map((id) => index.optionLabelById.get(id))
        .filter((label): label is string => Boolean(label));
      return labels.length ? labels.join(", ") : null;
    }
    case "user": {
      const names = (value.valueUserIds ?? [])
        .map((id) => index.memberNameById.get(id))
        .filter((name): name is string => Boolean(name));
      return names.length ? names.join(", ") : null;
    }
    case "date":
      return value.valueDate?.trim() || null;
    case "url":
      return value.valueUrl?.trim() || null;
    default:
      break;
  }
  if (value.valueCheckbox !== null && value.valueCheckbox !== undefined) return value.valueCheckbox;
  const number = numberValue(value.valueNumber);
  if (number !== null) return number;
  return value.valueText?.trim() || null;
}

function numberValue(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function joinNames(values: string[] | undefined): string | null {
  const names = values?.filter(Boolean) ?? [];
  return names.length ? names.join(", ") : null;
}

function checklistSummary(card: AnyCard): string | null {
  const total = "checklistTotalCount" in card ? card.checklistTotalCount : 0;
  if (!total) return null;
  const done = "checklistDoneCount" in card ? card.checklistDoneCount : 0;
  return `${done}/${total}`;
}

// Created/updated cells stay ISO 8601 so spreadsheets can sort and parse them in any locale.
function formatDateValue(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

export function plainText(value: string | null): string | null {
  const text = value?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() ?? "";
  return text || null;
}
