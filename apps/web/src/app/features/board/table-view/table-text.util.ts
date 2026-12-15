import { appLocale } from "../../../core/i18n/locale";
import type { AggregateMetric, AnyCard, GroupBy } from "./table-view.types";

export const TITLE_COLUMN_ID = "title";
export const ACTIONS_COLUMN_WIDTH = 38;
/** Mirrors `--tv-run-inset`: the strip the full-width bands pay as inline padding on both sides. */
export const TABLE_RUN_INSET = 10;
/** Most of a narrow sheet the frozen Title column takes by default; see `titleWidthCap`. */
export const TITLE_MAX_SHEET_SHARE = 0.42;
/** Room a wide sheet always keeps for the columns scrolling beside Title; see `titleWidthCap`. */
export const TITLE_SHEET_RESERVE = 560;
/** Title track width below which the grid drops the card-key prefix; see `compactTitle`. */
export const COMPACT_TITLE_WIDTH = 300;
/** Breathing room after an auto-fit, so the widest value does not sit flush against the divider. */
export const AUTO_FIT_SLACK = 4;
/**
 * Mirrors the hover step in `.tv-title-trigger`'s trailing padding (38px over 14px at rest): the title
 * steps clear of the overlaid Open button on hover, so a title sized to fit at rest must also have
 * room for that step or it would ellipse the moment the row is hovered.
 */
export const TITLE_OPEN_RESERVE = 24;
/** Regions where a background pan would steal a gesture that already means something else. */
export const TABLE_PAN_STOP_SELECTOR = ".tv-row, .tv-header, .tv-footer, .tv-sum-row, .tv-new-task";
/** Shared empty slice, so a collapsed group does not allocate a fresh array on every recompute. */
export const EMPTY_CARDS: AnyCard[] = [];
export const INITIAL_ROW_CAP = 80;
export const ROW_CAP_PAGE = 80;
export const GROW_NEAR_BOTTOM_PX = 600;
/** Built-in columns short enough to pair two to a line on the stacked phone card (see `pairedColumns`). */
export const SHORT_BUILT_IN_COLUMNS: ReadonlySet<string> = new Set([
  "priority", "status", "assignees", "start", "due", "checklist", "created", "updated", "inProgress",
]);
/**
 * The longest text value that still fits half the stacked phone card (about 155px at the cell size), so
 * a text field whose every value is this short ("2026-12", a client code) pairs like a number does.
 */
export const SHORT_TEXT_MAX_CHARS = 16;

export interface EditingCell {
  cardId: string;
  col: string;
  /** Multi-value grouping can mount the same card in several runs. Only the chosen copy edits. */
  groupKey?: string;
}

export interface OpenPicker {
  cardId: string;
  col: string;
}

export interface ColumnItem {
  id: string;
  label: string;
  icon: string;
  visible: boolean;
}

/** One group's run of rows, rendered as a bound block with its own drop list. */
export interface TableRunGroup {
  key: string;
  /**
   * Only set when the group *is* a list, which is what makes it a legal drop target and gives it an
   * add row. Grouping by assignee or a select field produces buckets a card cannot simply be dropped
   * into — that would mean an assignment, not a move — so those groups carry null.
   */
  listId: string | null;
  /** Empty when grouping is off, which is what suppresses the run header for the single block. */
  name: string;
  icon: string | null;
  color: string | null;
  avatarUrl: string | null;
  avatarUserId: string | null;
  cards: AnyCard[];
  /** Every card in the group, including rows withheld by collapse or incremental rendering. */
  cardIds: string[];
  /** Cards in the whole group — `cards` above can be truncated by the incremental render cap. */
  total: number;
  /** Subtotal rows rendered beneath this group's cards; empty when nothing is summarised. */
  summaries: TableSummaryRow[];
  collapsed: boolean;
}

export interface HostedTableCardReorder {
  groupKey: string;
  cardId: string;
  previousIndex: number;
  currentIndex: number;
}

/**
 * One line of a summary block: the grand breakdown above the footer, or a group's own subtotals.
 *
 * Values are keyed by column id rather than positional so the row survives a column reorder, and a
 * column with nothing to show is simply absent instead of holding a placeholder.
 */
export interface TableSummaryRow {
  key: string;
  label: string;
  values: Record<string, string>;
}

export interface GroupByOption {
  value: GroupBy;
  label: string;
  icon: string;
}

/** Absolute local timestamp for CSV, where a relative "3d ago" would rot the moment it is saved.
 *  A fixed machine format (not the interface language), so spreadsheets parse it in any locale. */
export function isoTimestamp(value: Date | string | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16).replace("T", " ");
}

/** Grouped and capped the same way in the footer, in every subtotal and in every breakdown row, so
 *  a number never reads as a different magnitude depending on which row it is printed in.
 *
 *  The formatter is hoisted because this is called once per aggregate cell per change-detection
 *  pass, and constructing an Intl.NumberFormat is far more expensive than the formatting itself. */
const AGGREGATE_FORMAT = new Intl.NumberFormat(appLocale(), { maximumFractionDigits: 2 });

export function formatAggregate(value: number): string {
  return AGGREGATE_FORMAT.format(value);
}

/**
 * Text the template binds rather than writes inline: the half of a ternary, or a sentence around a
 * name. A static attribute is marked in the template with `i18n-<attr>` instead.
 */
export const TABLE_TEXT = {
  total: $localize`:Summary row label - the total of a group:Total`,
  title: $localize`:Table column header - card title:Title`,
  saving: $localize`:Status while an inline table edit is saving:Saving…`,
  clearBreakdown: $localize`:Button that removes the summary breakdown:Clear breakdown`,
  resetGrouping: $localize`:Button that restores the default grouping:Reset grouping`,
  expandAllGroups: $localize`:Button that expands every group in the table:Expand all groups`,
  collapseAllGroups: $localize`:Button that collapses every group in the table:Collapse all groups`,
  expandAll: $localize`:Tooltip - expand every group:Expand all`,
  collapseAll: $localize`:Tooltip - collapse every group:Collapse all`,
  clearSelection: $localize`:Checkbox that clears the row selection:Clear selection`,
  selectAllTasks: $localize`:Checkbox that selects every row in the table:Select all tasks`,
  selectAll: $localize`:Tooltip - select every row:Select all`,
  selectGroup: $localize`:Tooltip - select every row in this group:Select group`,
  deselectGroup: $localize`:Tooltip - deselect every row in this group:Deselect group`,
  selectNamed: (name: string) => $localize`:Checkbox label - select a group or card by its name:Select ${name}:name:`,
  deselectNamed: (name: string) => $localize`:Checkbox label - deselect a group by its name:Deselect ${name}:name:`,
  expandNamed: (name: string) => $localize`:Button label - expand a group by its name:Expand ${name}:name:`,
  collapseNamed: (name: string) => $localize`:Button label - collapse a group by its name:Collapse ${name}:name:`,
  addCard: $localize`:Tooltip - add a card to this Up next group:Add card`,
  noAddableCards: $localize`:Tooltip - no cards can be added to this Up next group:No assigned cards can be added`,
  upNextRank: (rank: number) => $localize`:The card's position in the Up next queue:Up next #${rank}:rank:`,
  openNamed: (name: string) => $localize`:Tooltip - open the named board:Open ${name}:name:`,
  // Kanera has cards, not tasks: the same wording (and message) as the board's grouped columns. The
  // placeholder repeats the button's accessible name so the control reads the same before and after
  // it opens.
  addCardTo: (list: string) => $localize`:Button on a grouped column; the group name (a person, label or value) follows:Add card to ${list}:group:`,
  summarise: (field: string) => $localize`:Tooltip - choose a total or average for a number column:Summarise ${field}:field:`,
  metric: {
    sum: $localize`:Footer label - the column shows a sum:SUM`,
    avg: $localize`:Footer label - the column shows an average:AVG`,
  } satisfies Record<AggregateMetric, string>,
};

export const NO_BREAKDOWN = $localize`:Breakdown option - totals are not split by a second dimension:No breakdown`;
export const UNKNOWN_VALUE = $localize`:Stand-in for a deleted option or a former member in a cell:Unknown`;

/** "Workspace · Field" / "Column · Card title": a name qualified by what it belongs to. */
export function qualifiedName(context: string, name: string): string {
  return $localize`:A name qualified by what it belongs to, e.g. a workspace and one of its fields:${context}:context: · ${name}:name:`;
}
