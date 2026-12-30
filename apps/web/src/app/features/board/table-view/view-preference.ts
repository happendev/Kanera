import type { GradientToken } from "@kanera/shared/colors";
import { GRADIENT_TOKENS } from "@kanera/shared/colors";
import { viewPreferenceKey } from "../../../core/browser/browser-contracts";
import { stringArray } from "../../../shared/parse.util";
import type { CfFilterCondition, CfFilterOperator } from "./filter.types";
import type { AggregateConfig, AggregateMetric, ColumnVisibility, GroupBy, SortBy } from "./table-view.types";

// Global Work also has a read-only "table" display mode. It is a separate product surface and
// deliberately keeps its own union rather than coupling board navigation to that preference.
export type ViewMode = "board" | "table" | "notes" | "calendar" | "timeline" | "history" | "dependencies";
export type ColumnWidths = Record<string, number>;
export type CompletedFilter = { from: string; to: string };

/**
 * The sticky, per-scope filter set persisted alongside group/sort/aggregate prefs.
 * The `completed` range keeps its own key (it triggers a server reload) and `archived`
 * stays session-only, so neither is stored here.
 */
export interface StoredFilters {
  boardIds: string[];
  labelIds: string[];
  memberIds: string[];
  listIds: string[];
  cfConditions: CfFilterCondition[];
  showUnreadOnly: boolean;
  showOverdueOnly: boolean;
  showInactiveOnly: boolean;
  showInProgressOnly: boolean;
  showPrioritySetOnly: boolean;
  showReminderSetOnly: boolean;
  showBlockedOnly: boolean;
  showRepeatingOnly: boolean;
  hideCompleted: boolean;
}

const CF_FILTER_OPERATORS: readonly CfFilterOperator[] = [
  "contains", "equals",
  "eq", "neq", "gt", "gte", "lt", "lte",
  "on", "before", "after", "between",
  "checked", "unchecked",
  "isAnyOf", "isNoneOf",
  "isEmpty", "isNotEmpty",
];

export function readFilters(scope: string): StoredFilters | null {
  const raw = readString(viewPreferenceKey("filters", scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const filters: StoredFilters = {
      boardIds: stringArray(obj["boardIds"]),
      labelIds: stringArray(obj["labelIds"]),
      memberIds: stringArray(obj["memberIds"]),
      listIds: stringArray(obj["listIds"]),
      cfConditions: cfConditions(obj["cfConditions"]),
      showUnreadOnly: obj["showUnreadOnly"] === true,
      showOverdueOnly: obj["showOverdueOnly"] === true,
      showInactiveOnly: obj["showInactiveOnly"] === true,
      showInProgressOnly: obj["showInProgressOnly"] === true,
      showPrioritySetOnly: obj["showPrioritySetOnly"] === true,
      showReminderSetOnly: obj["showReminderSetOnly"] === true,
      showBlockedOnly: obj["showBlockedOnly"] === true,
      showRepeatingOnly: obj["showRepeatingOnly"] === true,
      hideCompleted: obj["hideCompleted"] === true,
    };
    return hasAnyFilter(filters) ? filters : null;
  } catch {
    // Discard malformed JSON; fall back to no persisted filters.
    return null;
  }
}

export function writeFilters(scope: string, value: StoredFilters | null): void {
  const key = viewPreferenceKey("filters", scope);
  if (!value || !hasAnyFilter(value)) removeString(key);
  else writeString(key, JSON.stringify(value));
}

function hasAnyFilter(f: StoredFilters): boolean {
  return (
    f.boardIds.length > 0 ||
    f.labelIds.length > 0 ||
    f.memberIds.length > 0 ||
    f.listIds.length > 0 ||
    f.cfConditions.length > 0 ||
    f.showUnreadOnly ||
    f.showOverdueOnly ||
    f.showInactiveOnly ||
    f.showInProgressOnly ||
    f.showPrioritySetOnly ||
    f.showReminderSetOnly ||
    f.showBlockedOnly ||
    f.showRepeatingOnly ||
    f.hideCompleted
  );
}

function cfConditions(value: unknown): CfFilterCondition[] {
  if (!Array.isArray(value)) return [];
  const result: CfFilterCondition[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const fieldId = obj["fieldId"];
    const op = obj["op"];
    if (typeof fieldId !== "string") continue;
    if (typeof op !== "string" || !CF_FILTER_OPERATORS.includes(op as CfFilterOperator)) continue;
    const condition: CfFilterCondition = { fieldId, op: op as CfFilterOperator };
    const value = obj["value"];
    const value2 = obj["value2"];
    const ids = obj["ids"];
    if (typeof value === "string") condition.value = value;
    if (typeof value2 === "string") condition.value2 = value2;
    if (Array.isArray(ids)) condition.ids = stringArray(ids);
    result.push(condition);
  }
  return result;
}

export function readCompletedFilter(scope: string): CompletedFilter | null {
  const raw = readString(viewPreferenceKey("completed", scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CompletedFilter>;
    const from = typeof parsed?.from === "string" ? parsed.from : "";
    const to = typeof parsed?.to === "string" ? parsed.to : "";
    return from || to ? { from, to } : null;
  } catch {
    return null;
  }
}

export function writeCompletedFilter(scope: string, value: CompletedFilter | null): void {
  const key = viewPreferenceKey("completed", scope);
  if (!value?.from && !value?.to) removeString(key);
  else writeString(key, JSON.stringify(value));
}

/** Which view was last open in this scope. */
export function readViewMode(scope: string): ViewMode | null {
  return readString(viewPreferenceKey("mode", scope)) as ViewMode | null;
}

export function writeViewMode(scope: string, mode: ViewMode): void {
  writeString(viewPreferenceKey("mode", scope), mode);
}


/** Group-by axis selected for the table view in this scope. */
export function readGroupBy(scope: string): GroupBy | null {
  return readString(viewPreferenceKey("groupBy", scope)) as GroupBy | null;
}

export function writeGroupBy(scope: string, value: GroupBy): void {
  writeString(viewPreferenceKey("groupBy", scope), value);
}

export function readCompactCards(scope: string): boolean {
  return readString(viewPreferenceKey("compactCards", scope)) === "1";
}

export function writeCompactCards(scope: string, value: boolean): void {
  const key = viewPreferenceKey("compactCards", scope);
  if (value) writeString(key, "1");
  else removeString(key);
}

/**
 * Page background for collections that have no board row to persist one on (My Cards, Team Cards).
 * A board's background is a shared board property; these are per-lens, per-device choices, so they
 * live beside the other view preferences rather than on the server.
 */
export function readBackground(scope: string): GradientToken | null {
  const raw = readString(viewPreferenceKey("background", scope));
  return raw && (GRADIENT_TOKENS as readonly string[]).includes(raw) ? raw as GradientToken : null;
}

export function writeBackground(scope: string, value: GradientToken | null): void {
  const key = viewPreferenceKey("background", scope);
  if (value) writeString(key, value);
  else removeString(key);
}

export function readSortBy(scope: string): SortBy | null {
  return readString(viewPreferenceKey("sort", scope)) as SortBy | null;
}

export function writeSortBy(scope: string, value: SortBy): void {
  writeString(viewPreferenceKey("sort", scope), value);
}


export function readAggregateConfig(scope: string): AggregateConfig | null {
  const raw = readString(viewPreferenceKey("aggregates", scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const config: AggregateConfig = {};
    for (const [fieldId, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const metrics = value.filter(isAggregateMetric);
      if (metrics.length) config[fieldId] = [...new Set(metrics)];
    }
    return config;
  } catch {
    // Discard malformed JSON; fall back to no aggregates.
  }
  return null;
}

export function writeAggregateConfig(scope: string, value: AggregateConfig): void {
  writeString(viewPreferenceKey("aggregates", scope), JSON.stringify(value));
}

/**
 * Secondary "break down by" dimension for aggregates: each group's aggregate is broken down by this
 * dimension (a label/select/etc.), producing the Client × Dev-Type style cross-tab. "none" means
 * no split. Stored as the raw GroupBy string, validated on read the same way group-by is.
 */
export function readAggregateSplitBy(scope: string): GroupBy | null {
  const value = readString(viewPreferenceKey("aggregateSplit", scope));
  if (!value) return null;
  return isGroupBy(value) ? value : null;
}

export function writeAggregateSplitBy(scope: string, value: GroupBy): void {
  const key = viewPreferenceKey("aggregateSplit", scope);
  if (value === "none") removeString(key);
  else writeString(key, value);
}

function isGroupBy(value: string): value is GroupBy {
  return (
    value === "list" ||
    value === "assignee" ||
    value === "label" ||
    value === "dueDate" ||
    value === "completion" ||
    value === "none" ||
    value === "board" ||
    value === "workspace" ||
    value === "organisation" ||
    value.startsWith("cf:")
  );
}

export function readColumnVisibility(scope: string): ColumnVisibility | null {
  const raw = readString(viewPreferenceKey("columns", scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") return parsed as ColumnVisibility;
  } catch {
    // Discard malformed JSON; fall back to default visibility.
  }
  return null;
}

export function writeColumnVisibility(scope: string, value: ColumnVisibility): void {
  writeString(viewPreferenceKey("columns", scope), JSON.stringify(value));
}

export function readColumnOrder(scope: string): string[] | null {
  const raw = readString(viewPreferenceKey("columnOrder", scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) return parsed;
  } catch {
    // Discard malformed JSON; fall back to default order.
  }
  return null;
}

export function writeColumnOrder(scope: string, value: string[]): void {
  writeString(viewPreferenceKey("columnOrder", scope), JSON.stringify(value));
}

export function readColumnWidths(scope: string): ColumnWidths | null {
  const raw = readString(viewPreferenceKey("columnWidths", scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const widths: ColumnWidths = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value)) widths[key] = value;
    }
    return widths;
  } catch {
    // Discard malformed JSON; fall back to default widths.
  }
  return null;
}

export function writeColumnWidths(scope: string, value: ColumnWidths): void {
  writeString(viewPreferenceKey("columnWidths", scope), JSON.stringify(value));
}

function readString(key: string): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeString(key: string, value: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore — quota or privacy mode
  }
}

function removeString(key: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore — quota or privacy mode
  }
}

function isAggregateMetric(value: unknown): value is AggregateMetric {
  return value === "sum" || value === "avg";
}
