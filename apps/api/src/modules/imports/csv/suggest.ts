import type { CsvColumnMapping, CsvColumnTarget, CsvCustomFieldType } from "@kanera/shared/dto";
import { CSV_SINGLE_TARGETS } from "@kanera/shared/dto";
import { inferDateOrder, parseCsvDate } from "./dates.js";
import { parsedNumber } from "./derive.js";

function normalizeHeader(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

const TRUE_FALSE = new Set(["true", "false", "yes", "no", "y", "n", "1", "0", "on", "off", "done", "open", "completed", "incomplete"]);

export function inferCustomFieldType(cells: string[]): CsvCustomFieldType {
  const values = cells.map((cell) => cell.trim()).filter(Boolean);
  if (values.length === 0) return "text";
  if (values.every((value) => parsedNumber(value) !== null)) return "number";
  if (values.every((value) => TRUE_FALSE.has(value.toLocaleLowerCase()))) return "checkbox";
  // Infer the day/month order once; doing it inside every() made an all-date column quadratic.
  const dateOrder = inferDateOrder(values).order;
  if (values.every((value) => !!parseCsvDate(value, dateOrder))) return "date";
  if (values.every((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  })) return "url";
  const distinct = new Set(values.map((value) => value.toLocaleLowerCase())).size;
  if (distinct <= 30 && values.length >= distinct * 2) return "select";
  return "text";
}

function suggestMultiValueDelimiter(cells: string[]): CsvColumnMapping["multiValueDelimiter"] {
  const candidates: Array<{ delimiter: CsvColumnMapping["multiValueDelimiter"]; token: string }> = [
    { delimiter: "newline", token: "\n" },
    { delimiter: ";", token: ";" },
    { delimiter: "|", token: "|" },
    { delimiter: ",", token: "," },
  ];
  let best = candidates[candidates.length - 1]!;
  let bestCount = 0;
  for (const candidate of candidates) {
    const count = cells.reduce((total, cell) => total + (cell.includes(candidate.token) ? 1 : 0), 0);
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best.delimiter;
}

// Header vocabulary covers generic spreadsheets plus the exports people migrate from most: Jira,
// Azure DevOps ("Work Item Type", "Title 1", "Target Date"), ClickUp ("Task Name", "Task Content",
// "Date Created") and Asana/Monday-style "Section"/"Group" columns.
function targetForHeader(header: string, values: string[], repeatedCardIds: boolean, headers: Set<string>): CsvColumnTarget | null {
  const name = normalizeHeader(header);
  // ClickUp pairs each date with a human-readable "<name> Text" copy; the raw column is the one to map.
  const textTwin = /^(.*) text$/.exec(name);
  if (textTwin && headers.has(textTwin[1]!)) return { target: "ignore" };
  if (["title", "name", "summary", "subject", "task name", "task", "item name", "card name", "work item title"].includes(name)) return { target: "title" };
  // Tree-query exports put each row's title in the column for its depth.
  if (/^title \d+$/.test(name)) return { target: "title" };
  if (["description", "desc", "notes", "details", "task content", "content", "body"].includes(name)) return { target: "description" };
  if (["list", "status", "column", "stage", "state", "board column", "section", "group", "list name"].includes(name) && !(name === "list name" && headers.has("status"))) return { target: "list" };
  if (/^(labels?|tags?|categories|components|work item type|issue type|type)$/.test(name)) return { target: "labels" };
  if (/^(assignees?|owners?|members?|assigned to|assignee name|responsible)$/.test(name)) return { target: "assignees" };
  if (name === "due" || name.includes("due date") || name.includes("deadline") || name === "target date" || name === "finish date" || name === "end date") return { target: "dueDate" };
  if (name === "start" || name === "start date" || name === "begin date") return { target: "startDate" };
  if (/^(done|completed|resolved)$/.test(name) || name.includes("completed at") || ["closed date", "date closed", "resolved date", "date done", "completed date", "completion date"].includes(name)) return { target: "completed" };
  if (/^(archived|closed)$/.test(name) || name.includes("archived at")) return { target: "archived" };
  if (name === "created" || name.includes("created at") || name.includes("created date") || name === "date created") return { target: "createdAt" };
  if (/^comments?$/.test(name)) return { target: "comment" };
  if (/^(checklist|checklist items?|sub ?tasks?)$/.test(name)) return { target: "checklistItem" };
  // `Parent` is deliberately excluded: sub-tasks share a parent key, so grouping on it would merge
  // sibling tasks into one card.
  if (repeatedCardIds && /^(id|key|issue key|card id|task id)$/.test(name)) return { target: "cardId" };
  if (values.every((value) => !value.trim())) return { target: "ignore" };
  return null;
}

export function suggestColumnMapping(rows: string[][], hasHeaderRow: boolean): CsvColumnMapping {
  const columnCount = rows[0]?.length ?? 0;
  const dataRows = hasHeaderRow ? rows.slice(1) : rows;
  const headers = hasHeaderRow ? rows[0]! : Array.from({ length: columnCount }, (_, index) => `Column ${index + 1}`);
  const allCells = dataRows.flat();
  const headerNames = new Set(headers.map(normalizeHeader));
  const columns: Record<string, CsvColumnTarget> = {};
  let usedTitle = false;
  const pendingTitleIndexes: number[] = [];

  for (let index = 0; index < columnCount; index += 1) {
    const values = dataRows.map((row) => row[index] ?? "");
    const nonBlank = values.map((value) => value.trim()).filter(Boolean);
    const repeated = nonBlank.length > new Set(nonBlank.map((value) => value.toLocaleLowerCase())).size;
    let target = hasHeaderRow ? targetForHeader(headers[index] ?? "", values, repeated, headerNames) : null;
    if (target?.target === "title") {
      // Only depth columns (Title 1, Title 2) share the title; a second "Name" column is data.
      if (usedTitle && !/^title \d+$/.test(normalizeHeader(headers[index] ?? ""))) target = null;
      else usedTitle = true;
    }
    // Single targets keep their first column; later duplicates become custom fields.
    if (target && (CSV_SINGLE_TARGETS as readonly string[]).includes(target.target) && Object.values(columns).some((entry) => entry.target === target!.target)) target = null;
    if (!target) {
      if (values.every((value) => !value.trim())) target = { target: "ignore" };
      else {
        target = { target: "customField", name: (headers[index] ?? `Column ${index + 1}`).trim().slice(0, 35) || `Column ${index + 1}`, type: inferCustomFieldType(values) };
        pendingTitleIndexes.push(index);
      }
    }
    columns[String(index)] = target;
  }

  if (!usedTitle && columnCount > 0) {
    const index = pendingTitleIndexes[0] ?? 0;
    columns[String(index)] = { target: "title" };
  }
  return {
    hasHeaderRow,
    multiValueDelimiter: suggestMultiValueDelimiter(allCells),
    dateOrder: "auto",
    timezone: "UTC",
    columns,
  };
}
