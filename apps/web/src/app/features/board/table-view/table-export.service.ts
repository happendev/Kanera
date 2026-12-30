import { Injectable, inject } from "@angular/core";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { downloadTextFile } from "../../../core/browser/download";
import { GettingStartedService } from "../../../core/getting-started/getting-started.service";
import { MinuteClockService } from "../../../shared/minute-clock.service";
import { ToastService } from "../../../shared/toast.service";
import { describeRecurrence } from "../card-recurrence.util";
import { hasTimeInProgress, timeInProgressMs } from "../time-in-progress.util";
import {
  buildBoardExportPayload,
  buildWorkbookExport,
  IN_PROGRESS_COLUMN_ID,
  REPEATS_EXPORT_ID,
  REPEATS_EXPORT_LABEL,
  IN_PROGRESS_EXPORT_LABEL,
  neutraliseSpreadsheetFormula,
  sanitizeExportFileName,
  styledSheetData,
  timestampForFileName,
} from "./export.util";
import { isoTimestamp, TITLE_COLUMN_ID } from "./table-text.util";
import type {
  AggregateConfig,
  AnyCard,
  AnyCustomField,
  AnyLabel,
  AnyList,
  AnyMember,
  CardGroup,
  GroupBy,
  SourceBoardRef,
} from "./table-view.types";

export interface TableExportContext {
  boardId: string;
  boardName: string;
  crossBoard: boolean;
  inProgressEnabled: boolean;
  groupByLabel: string;
  sortByLabel: string;
  splitByLabel: string;
  aggregateConfig: AggregateConfig;
  aggregateSplitBy: GroupBy;
  visibleColumns: string[];
  exportRows: AnyCard[];
  groups: CardGroup[];
  bulkSelectedCardIds: Set<string>;
  lists: AnyList[];
  cardLabels: AnyLabel[];
  labelsByCard: Map<string, AnyLabel[]>;
  assigneesByCard: Map<string, AnyMember[]>;
  customFields: AnyCustomField[];
  members: AnyMember[];
  customFieldValuesByCardAndField: Map<string, Map<string, CardCustomFieldValue>>;
  sourceBoards: SourceBoardRef[];
  priorityRanksByCard: Map<string, number>;
  priorityRanksByGroup: ReadonlyMap<string, ReadonlyMap<string, number>>;
  currentUserId: string | null;
  columnLabel: (id: string) => string;
  customFieldForColumn: (id: string) => AnyCustomField | null;
  valueFor: (cardId: string, fieldId: string) => CardCustomFieldValue | undefined;
  displayValue: (card: AnyCard, field: AnyCustomField) => string;
  listName: (card: AnyCard) => string;
  boardFor: (card: AnyCard) => SourceBoardRef | null;
  assigneesForCard: (cardId: string) => AnyMember[];
  labelsForCard: (cardId: string) => AnyLabel[];
  formattedStart: (card: AnyCard) => string;
  formattedDue: (card: AnyCard) => string;
  checklistSummary: (card: AnyCard) => { done: number; total: number; progress: number };
  progressEnabledFor: (card: AnyCard) => boolean;
  timeZoneFor: (card: AnyCard) => string;
}

/**
 * Exports a `BoardTableViewComponent`'s active view or bulk selection to CSV, JSON, or a styled
 * multi-sheet Excel workbook.
 */
@Injectable()
export class TableExportService {
  private readonly toasts = inject(ToastService);
  private readonly gettingStarted = inject(GettingStartedService);
  private readonly clock = inject(MinuteClockService);

  exportCsv(ctx: TableExportContext): Promise<void> {
    return this.runExport(() => {
      const columns = [TITLE_COLUMN_ID, ...this.exportColumns(ctx, ctx.exportRows)];
      const rows = [
        columns.map((column) => this.csvCell(this.exportColumnLabel(ctx, column))),
        ...ctx.exportRows.map((card) => columns.map((column) => this.csvCell(this.exportCell(ctx, card, column)))),
      ];
      downloadTextFile(rows.map((row) => row.join(",")).join("\n"), "text/csv;charset=utf-8", this.exportFileName(ctx.boardName, "csv"));
    });
  }

  /**
   * The sheet as structured data: the same payload the workbook is built from, before any of it is
   * laid out for Excel. That is the point of offering it — everything the view knows, in the shape a
   * script can read, rather than a grid a script has to parse back out of.
   */
  exportJson(ctx: TableExportContext): Promise<void> {
    return this.runExport(() => {
      const payload = this.buildExportPayload(ctx);
      downloadTextFile(JSON.stringify(payload, null, 2), "application/json", this.exportFileName(ctx.boardName, "json"));
    });
  }

  /**
   * The full workbook: a grouped Cards sheet, a tidy Summary sheet in the long form Excel
   * PivotTables and SUMIFS expect, and a Report sheet whose totals are live formulas against Summary
   * rather than baked numbers — laid out by whatever grouping, breakdown and columns the view was
   * showing.
   *
   * Loaded on demand. write-excel-file is ~100kB and most sessions never export.
   */
  exportExcel(ctx: TableExportContext): Promise<void> {
    return this.runExport(async () => {
      const payload = this.buildExportPayload(ctx);
      const { default: writeXlsxFile } = await import("write-excel-file/browser");
      const sheets = buildWorkbookExport(payload).sheets;
      await writeXlsxFile(
        sheets.map((sheet) => ({
          data: styledSheetData(sheet),
          sheet: sheet.name,
          columns: sheet.columnWidths.map((width) => ({ width })),
          // Every sheet puts its title block above a header row at row 4.
          stickyRowsCount: 4,
        })),
      ).toFile(this.exportFileName(ctx.boardName, "xlsx"));
      this.gettingStarted.noteUsed("exportExcel");
    });
  }

  private async runExport(operation: () => void | Promise<void>): Promise<void> {
    try {
      await this.toasts.promise(operation, {
        loading: $localize`Preparing export…`,
        success: $localize`Export downloaded.`,
        error: $localize`Couldn't export. Try again.`,
        icon: "download",
      });
    } catch {
      // The toast owns export failure feedback; do not leak a rejected UI event handler.
    }
  }

  private exportCell(ctx: TableExportContext, card: AnyCard, column: string): string {
    switch (column) {
      case TITLE_COLUMN_ID: return card.title;
      case "priority": return this.priorityOrderForFlatExport(ctx, card.id);
      case "status": return ctx.listName(card);
      case "board": return ctx.boardFor(card)?.name ?? "";
      case "assignees": return ctx.assigneesForCard(card.id).map((member) => member.displayName).join(", ");
      case "start": return ctx.formattedStart(card);
      case "due": return ctx.formattedDue(card);
      case REPEATS_EXPORT_ID: return card.recurrence ? describeRecurrence(card.recurrence) : "";
      case "labels": return ctx.labelsForCard(card.id).map((label) => label.name).join(", ");
      case "checklist": {
        const checklist = ctx.checklistSummary(card);
        return checklist.total ? `${checklist.done}/${checklist.total}` : "";
      }
      // Absolute rather than the relative "3d ago" the cell renders, which is meaningless the moment
      // the file is saved.
      case "created": return isoTimestamp(card.createdAt);
      case "updated": return isoTimestamp(card.updatedAt);
      // Hours as of the export rather than the cell's "3d": a number the file can sum, labelled with
      // its unit (see `exportColumnLabel`).
      case IN_PROGRESS_COLUMN_ID: {
        const now = this.clock.now();
        return ctx.progressEnabledFor(card) && hasTimeInProgress(card)
          ? String(Math.round((timeInProgressMs(card, now, ctx.timeZoneFor(card)) / 3_600_000) * 100) / 100)
          : "";
      }
      default: {
        const field = ctx.customFieldForColumn(column);
        if (!field) return "";
        // Dates stay YYYY-MM-DD in the file so a spreadsheet parses them in any locale.
        if (field.type === "date") return ctx.valueFor(card.id, field.id)?.valueDate ?? "";
        const value = ctx.displayValue(card, field);
        return value === "—" ? "" : value;
      }
    }
  }

  /** Everything the exports share: the view's grouping, breakdown, columns, sort and export scope. */
  private buildExportPayload(ctx: TableExportContext) {
    const selected = ctx.bulkSelectedCardIds;
    const groups = selected.size
      ? ctx.groups
        .map((group) => ({ ...group, cards: group.cards.filter((card) => selected.has(card.id)) }))
        .filter((group) => group.cards.length > 0)
      : ctx.groups;
    return buildBoardExportPayload({
      board: { id: ctx.boardId, name: ctx.boardName },
      exportedAt: new Date().toISOString(),
      groupBy: ctx.groupByLabel,
      sortBy: ctx.sortByLabel,
      columns: this.exportColumns(ctx, groups.flatMap((group) => group.cards)).map((id) => ({ id, label: this.exportColumnLabel(ctx, id) })),
      aggregateConfig: Object.fromEntries(Object.entries(ctx.aggregateConfig).filter(([key]) => key !== IN_PROGRESS_COLUMN_ID || ctx.inProgressEnabled)),
      aggregateSplitBy: ctx.aggregateSplitBy,
      aggregateSplitLabel: ctx.splitByLabel,
      groups,
      lists: ctx.lists,
      cardLabels: ctx.cardLabels,
      labelsByCard: ctx.labelsByCard,
      assigneesByCard: ctx.assigneesByCard,
      customFields: ctx.customFields,
      members: ctx.members,
      customFieldValuesByCardAndField: ctx.customFieldValuesByCardAndField,
      // Neither is a table column, so nothing in the export reads them.
      commentCounts: new Map(),
      attachmentCountByCard: new Map(),
      // Null on a board, where every card belongs to the one board named in the metadata. A
      // cross-board sheet resolves each row's own source instead, so the Board column exports the
      // board the card is actually in rather than the sheet's name repeated down the sheet.
      boardSummariesById: ctx.crossBoard
        ? new Map(ctx.sourceBoards.map((board) => [board.id, { id: board.id, name: board.name }]))
        : null,
      priorityRanksByCard: ctx.priorityRanksByCard,
      priorityRanksByGroup: ctx.priorityRanksByGroup,
      currentUserId: ctx.currentUserId,
      cardLinkBaseUrl: window.location.origin,
      timeZoneForCard: (card) => ctx.timeZoneFor(card),
      inProgressEnabledForCard: (card) => ctx.progressEnabledFor(card),
    });
  }

  /** Exports carry time in progress in hours, so its header names the unit. */
  private exportColumnLabel(ctx: TableExportContext, id: string): string {
    if (id === REPEATS_EXPORT_ID) return REPEATS_EXPORT_LABEL;
    return id === IN_PROGRESS_COLUMN_ID ? IN_PROGRESS_EXPORT_LABEL : ctx.columnLabel(id);
  }

  private exportColumns(ctx: TableExportContext, cards: readonly AnyCard[]): string[] {
    return cards.some((card) => card.recurrence) ? [...ctx.visibleColumns, REPEATS_EXPORT_ID] : [...ctx.visibleColumns];
  }

  private exportFileName(boardName: string, extension: "csv" | "xlsx" | "json"): string {
    return `${sanitizeExportFileName(boardName)}-table-${timestampForFileName(new Date().toISOString())}.${extension}`;
  }

  private csvCell(value: string): string {
    return `"${neutraliseSpreadsheetFormula(value).replaceAll('"', '""')}"`;
  }

  /**
   * CSV is flat and has no group column, unlike the structured exports. Preserve a single personal
   * rank directly; if the same card has different ranks in several people's queues, include each
   * distinct order rather than silently choosing one person's value.
   */
  private priorityOrderForFlatExport(ctx: TableExportContext, cardId: string): string {
    const direct = ctx.priorityRanksByCard.get(cardId);
    if (direct !== undefined) return String(direct);
    const ranks = new Set<number>();
    for (const byCard of ctx.priorityRanksByGroup.values()) {
      const rank = byCard.get(cardId);
      if (rank !== undefined) ranks.add(rank);
    }
    return [...ranks].sort((a, b) => a - b).join("; ");
  }
}
