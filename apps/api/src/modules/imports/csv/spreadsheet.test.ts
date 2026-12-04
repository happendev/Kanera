import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { checkWorkbookSize } from "./workbook-size.js";
import { isXlsxBuffer, parseSpreadsheet, spreadsheetCellText } from "./spreadsheet.js";

async function workbook(build: (workbook: ExcelJS.Workbook) => void): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  build(book);
  return Buffer.from(await book.xlsx.writeBuffer());
}

void test("renders typed cells as the text the CSV pipeline parses", () => {
  assert.equal(spreadsheetCellText(new Date(Date.UTC(2026, 1, 3))), "2026-02-03");
  assert.equal(spreadsheetCellText(new Date(Date.UTC(2026, 1, 3, 14, 5))), "2026-02-03 14:05:00");
  assert.equal(spreadsheetCellText(0.1 + 0.2), "0.3");
  assert.equal(spreadsheetCellText(true), "TRUE");
  assert.equal(spreadsheetCellText({ richText: [{ text: "a" }, { text: "b" }] }), "ab");
  assert.equal(spreadsheetCellText({ text: "Spec", hyperlink: "https://example.com" }), "Spec");
  assert.equal(spreadsheetCellText({ formula: "1+1", result: 2 } as ExcelJS.CellFormulaValue), "2");
  assert.equal(spreadsheetCellText({ error: "#N/A" } as ExcelJS.CellErrorValue), "");
});

void test("reads the first sheet with data and can switch to another", async () => {
  const buffer = await workbook((book) => {
    book.addWorksheet("Empty");
    const tasks = book.addWorksheet("Tasks");
    tasks.addRow(["Title", "Due", "Points"]);
    tasks.addRow(["Write spec", new Date(Date.UTC(2026, 0, 15)), 3]);
    tasks.addRow([]);
    tasks.addRow(["Ship", null, 5]);
    const hidden = book.addWorksheet("Hidden", { state: "hidden" });
    hidden.addRow(["secret"]);
    const other = book.addWorksheet("Other");
    other.addRow(["Name"]);
    other.addRow(["One"]);
  });
  assert.equal(isXlsxBuffer(buffer), true);
  assert.equal(isXlsxBuffer(Buffer.from("Title,Due\n")), false);

  const first = await parseSpreadsheet(buffer);
  assert.equal(first.sheetName, "Tasks");
  assert.deepEqual(first.sheets?.map((sheet) => sheet.name), ["Tasks", "Other"]);
  assert.deepEqual(first.rows, [["Title", "Due", "Points"], ["Write spec", "2026-01-15", "3"], ["Ship", "", "5"]]);
  assert.equal(first.encoding, "xlsx");

  const other = await parseSpreadsheet(buffer, "Other");
  assert.deepEqual(other.rows, [["Name"], ["One"]]);
  await assert.rejects(parseSpreadsheet(buffer, "Hidden"));
  await assert.rejects(parseSpreadsheet(Buffer.from("PK\u0003\u0004 not a zip")));
});

void test("rejects data past column 200 even when the intervening columns are empty", async () => {
  const buffer = await workbook((book) => {
    const tasks = book.addWorksheet("Tasks");
    tasks.getCell(1, 1).value = "Title";
    tasks.getCell(1, 201).value = "Owner";
  });
  await assert.rejects(parseSpreadsheet(buffer), /200 column limit/);
});

void test("counts the expanded size of all sheets before loading a workbook", async () => {
  const buffer = await workbook((book) => {
    book.addWorksheet("Tasks").addRow(["Title"]);
    const hidden = book.addWorksheet("Older tasks", { state: "hidden" });
    for (let index = 0; index < 100; index++) hidden.addRow([index, "An older task"]);
  });
  // This small real workbook fits its compressed budget but its XML does not.
  await assert.rejects(checkWorkbookSize(buffer, buffer.length), /file too large/);
  await checkWorkbookSize(buffer);
});
