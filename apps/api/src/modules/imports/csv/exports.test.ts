import assert from "node:assert/strict";
import { test } from "node:test";
import { deriveCsvImport } from "./derive.js";
import { parseCsv, type CsvSource } from "./parse.js";
import { suggestColumnMapping } from "./suggest.js";

function source(rows: string[][]): CsvSource {
  return { rows, delimiter: ",", encoding: "utf-8", raggedRows: 0, columnCount: rows[0]!.length };
}
const ctx = { actorId: "actor", workspaceId: "ws", fileName: "export.csv", now: new Date("2026-03-01T00:00:00Z") };

void test("maps an Azure DevOps tree-query export", () => {
  const rows = [
    ["ID", "Work Item Type", "Title 1", "Title 2", "Assigned To", "State", "Tags", "Iteration Path", "Target Date", "Start Date", "Description"],
    ["10", "Feature", "Checkout", "", "Ada Lovelace <ada@example.com>", "Active", "web; payments", "Proj\\Sprint 1", "2026-04-01", "2026-03-20", "<div>Pay <b>now</b></div>"],
    ["11", "User Story", "", "Card form", "", "New", "web", "Proj\\Sprint 2", "", "", ""],
  ];
  const mapping = suggestColumnMapping(rows, true);
  assert.deepEqual(Object.values(mapping.columns).map((column) => column.target), ["customField", "labels", "title", "title", "assignees", "list", "labels", "customField", "dueDate", "startDate", "description"]);
  const { archive, manifest } = deriveCsvImport(source(rows), mapping, ctx);
  assert.deepEqual(archive.cards.map((card) => card.title), ["Checkout", "Card form"]);
  assert.equal(archive.cards[0]!.description, "Pay **now**");
  assert.equal(archive.cards[0]!.startDateLocalDate, "2026-03-20");
  assert.deepEqual(manifest.members.map((member) => [member.fullName, member.email]), [["Ada Lovelace", "ada@example.com"]]);
  assert.deepEqual(manifest.labels.map((label) => label.name).sort(), ["Feature", "User Story", "payments", "web"]);
});

void test("maps a ClickUp workspace export", () => {
  const rows = [
    ["Task ID", "Task Name", "Task Content", "Status", "Date Created", "Date Created Text", "Due Date", "Due Date Text", "Assignees", "Tags", "Priority", "List Name", "Space Name"],
    ["abc", "Write copy", "Draft it", "in progress", "1767225600000", "1/1/26, 12:00 am", "1769904000000", "2/1/26", "[Ada Lovelace,Grace Hopper]", "[content,web]", "high", "Launch", "Marketing"],
    ["def", "Publish", "", "complete", "1767312000000", "1/2/26, 12:00 am", "", "", "[]", "[web]", "low", "Launch", "Marketing"],
  ];
  const mapping = suggestColumnMapping(rows, true);
  const targets = Object.values(mapping.columns).map((column) => column.target);
  assert.deepEqual(targets, ["customField", "title", "description", "list", "createdAt", "ignore", "dueDate", "ignore", "assignees", "labels", "customField", "customField", "customField"]);
  const { archive, manifest, issues } = deriveCsvImport(source(rows), mapping, ctx);
  assert.equal(issues.unparseableDates, 0);
  assert.equal(archive.cards[0]!.dueDateLocalDate, "2026-02-01");
  assert.equal(new Date(archive.cards[0]!.createdAt).toISOString(), "2026-01-01T00:00:00.000Z");
  assert.deepEqual(manifest.members.map((member) => member.fullName), ["Ada Lovelace", "Grace Hopper"]);
  assert.deepEqual(manifest.labels.map((label) => label.name), ["content", "web"]);
  assert.deepEqual(manifest.lists.map((list) => list.name), ["in progress", "complete"]);
});

void test("splits bracketed or semicolon multi-value selects, never plain commas", () => {
  const rows = [["Title", "Platforms", "Client"], ["A", "Web; iOS", "Smith, John"], ["B", "Web", "Smith, John"], ["C", "Android", "Doe, Jane"], ["D", "iOS", "Doe, Jane"]];
  const mapping = { ...suggestColumnMapping(rows, true), multiValueDelimiter: ";" as const };
  mapping.columns["1"] = { target: "customField", name: "Platforms", type: "select" };
  mapping.columns["2"] = { target: "customField", name: "Client", type: "select" };
  const { archive } = deriveCsvImport(source(rows), mapping, ctx);
  const platforms = archive.customFields.find((field) => field.name === "Platforms")!;
  assert.equal(platforms.allowMultiple, true);
  assert.deepEqual(platforms.options.map((option) => option.label), ["Web", "iOS", "Android"]);
  assert.equal(archive.cardCustomFieldValues.find((value) => value.cardId === archive.cards[0]!.id && value.fieldId === platforms.id)?.valueOptionIds?.length, 2);
  const comma = { ...mapping, multiValueDelimiter: "," as const };
  assert.equal(deriveCsvImport(source(rows), comma, ctx).archive.customFields.find((field) => field.name === "Client")!.allowMultiple, false);
});

void test("maps a GitHub project view export", () => {
  // Project views export tab-separated, with commas inside cells (assignees, labels).
  const rows = [
    ["Title", "URL", "Assignees", "Status", "Labels", "Linked pull requests", "Milestone", "Repository", "Priority", "Start date", "End date"],
    ["Fix login", "https://github.com/acme/web/issues/1", "octocat, hubot", "In progress", "bug, auth", "https://github.com/acme/web/pull/7", "v1", "acme/web", "P1", "2026-03-02", "2026-03-09"],
    ["Write docs", "https://github.com/acme/web/issues/2", "", "Todo", "docs", "", "", "acme/web", "P2", "", ""],
  ];
  const parsed = parseCsv(Buffer.from(rows.map((row) => row.join("\t")).join("\n")));
  assert.equal(parsed.delimiter, "\t");
  assert.deepEqual(parsed.rows, rows);
  const mapping = suggestColumnMapping(rows, true);
  assert.deepEqual(Object.values(mapping.columns).map((column) => column.target), ["title", "customField", "assignees", "list", "labels", "customField", "customField", "customField", "customField", "startDate", "dueDate"]);
  assert.equal((mapping.columns["1"] as { type?: string }).type, "url");
  const { archive, manifest } = deriveCsvImport(source(rows), mapping, ctx);
  assert.equal(archive.cards[0]!.startDateLocalDate, "2026-03-02");
  assert.equal(archive.cards[0]!.dueDateLocalDate, "2026-03-09");
  assert.deepEqual(manifest.members.map((member) => member.fullName), ["octocat", "hubot"]);
  assert.deepEqual(manifest.lists.map((list) => list.name), ["In progress", "Todo"]);
});
