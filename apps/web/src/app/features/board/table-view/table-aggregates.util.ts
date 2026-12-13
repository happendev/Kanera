import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { formatTrackedDuration, hasTimeInProgress, timeInProgressMs } from "../time-in-progress.util";
import { IN_PROGRESS_COLUMN_ID } from "./export.util";
import { groupCards, type GroupingContext } from "./group-by.util";
import { formatAggregate, TABLE_TEXT, type TableSummaryRow } from "./table-text.util";
import type { AggregateConfig, AggregateMetric, AnyCard, AnyCustomField, GroupBy } from "./table-view.types";

export interface TableAggregateInputs {
  aggregateConfig: AggregateConfig;
  aggregateSplitBy: GroupBy;
  groupingContext: GroupingContext;
  now: number;
  customFieldForColumn: (column: string) => AnyCustomField | null;
  valueFor: (cardId: string, fieldId: string) => CardCustomFieldValue | undefined;
  progressEnabledFor: (card: AnyCard) => boolean;
  timeZoneFor: (card: AnyCard) => string;
}

/**
 * The aggregate key a column summarises under: a number field's id, or time in progress's column
 * id. Null for columns that cannot be summarised.
 */
export function aggregateKeyForColumn(
  column: string,
  customFieldForColumn: (column: string) => AnyCustomField | null,
): string | null {
  if (column === IN_PROGRESS_COLUMN_ID) return IN_PROGRESS_COLUMN_ID;
  const field = customFieldForColumn(column);
  return field?.type === "number" ? field.id : null;
}

function formatAggregateFor(key: string, value: number): string {
  return key === IN_PROGRESS_COLUMN_ID ? formatTrackedDuration(value) : formatAggregate(value);
}

/**
 * Sum or average over the given cards, or null when none hold a value. For time in progress the
 * value is each card's tracked total in ms (live, from the minute clock); cards with no tracked
 * time hold no value, so an average is per card that was actually worked on.
 */
function computeMetricOver(
  cards: AnyCard[],
  key: string,
  metric: AggregateMetric,
  inputs: Pick<TableAggregateInputs, "now" | "valueFor" | "progressEnabledFor" | "timeZoneFor">,
): number | null {
  let sum = 0;
  let count = 0;
  for (const card of cards) {
    let value: number;
    if (key === IN_PROGRESS_COLUMN_ID) {
      value = inputs.progressEnabledFor(card) && hasTimeInProgress(card)
        ? timeInProgressMs(card, inputs.now, inputs.timeZoneFor(card))
        : Number.NaN;
    } else {
      const raw = inputs.valueFor(card.id, key)?.valueNumber;
      value = raw === null || raw === undefined || raw === "" ? Number.NaN : Number(raw);
    }
    if (!Number.isFinite(value)) continue;
    sum += value;
    count += 1;
  }
  if (!count) return null;
  return metric === "avg" ? sum / count : sum;
}

/** The sticky footer's grand totals for summarised columns, over the distinct cards in the view. */
export function computeAggregateValues(
  rows: AnyCard[],
  inputs: Pick<TableAggregateInputs, "aggregateConfig" | "now" | "valueFor" | "progressEnabledFor" | "timeZoneFor">,
): Map<string, string> {
  const values = new Map<string, string>();
  for (const [key, metrics] of Object.entries(inputs.aggregateConfig)) {
    const metric = metrics?.[0];
    if (!metric) continue;
    const value = computeMetricOver(rows, key, metric, inputs);
    values.set(key, value === null ? "—" : formatAggregateFor(key, value));
  }
  return values;
}

function computeSummaryValues(
  cards: AnyCard[],
  columns: string[],
  inputs: TableAggregateInputs,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const column of columns) {
    const key = aggregateKeyForColumn(column, inputs.customFieldForColumn);
    const metric = key ? inputs.aggregateConfig[key]?.[0] ?? null : null;
    if (!key || !metric) continue;
    const value = computeMetricOver(cards, key, metric, inputs);
    if (value !== null) values[column] = formatAggregateFor(key, value);
  }
  return values;
}

/**
 * A summary block: one row per breakdown bucket, then the total for the whole set.
 *
 * Buckets come from the same `groupCards` the sheet's own grouping uses, so a bucket here is
 * labelled and ordered exactly as it would be if you grouped by that dimension instead — the two
 * controls stay legible against each other. A bucket holding no value in any summarised column is
 * dropped rather than printed as a row of dashes.
 */
export function computeSummaryRowsFor(
  cards: AnyCard[],
  columns: string[],
  keyPrefix: string,
  inputs: TableAggregateInputs,
  withTotal = true,
): TableSummaryRow[] {
  if (!columns.length || !cards.length) return [];
  const rows: TableSummaryRow[] = [];
  if (inputs.aggregateSplitBy !== "none") {
    // "position" because bucket order comes from the dimension itself; the sort inside a bucket
    // cannot change a sum.
    for (const bucket of groupCards(cards, inputs.aggregateSplitBy, "position", inputs.groupingContext)) {
      const values = computeSummaryValues(bucket.cards, columns, inputs);
      if (Object.keys(values).length) rows.push({ key: `${keyPrefix}:${bucket.key}`, label: bucket.label, values });
    }
    // A breakdown that produced one bucket has already printed the total, under a more specific
    // name. Sum or average, one bucket over the same cards is the same number either way.
    if (rows.length === 1) return rows;
  }
  if (withTotal) {
    const values = computeSummaryValues(cards, columns, inputs);
    if (Object.keys(values).length) rows.push({ key: `${keyPrefix}:total`, label: TABLE_TEXT.total, values });
  }
  return rows;
}
