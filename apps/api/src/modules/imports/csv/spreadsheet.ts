import { MAX_CSV_IMPORT_COLUMNS, MAX_CSV_IMPORT_ROWS } from "@kanera/shared/dto";
import ExcelJS from "exceljs";
import { AppError, badRequest } from "../../../lib/errors.js";
import { assertStorageSafeInput } from "../../../lib/input-text.js";
import { checkWorkbookSize } from "./workbook-size.js";
import { finalizeRows, type CsvSource } from "./parse.js";

/** An .xlsx file is a zip archive; checking the magic number avoids trusting the file extension. */
export function isXlsxBuffer(buffer: Buffer): boolean {
  return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/**
 * Renders one cell the way the CSV pipeline expects text. Excel stores dates as wall-clock serials
 * with no zone, and exceljs surfaces them as UTC `Date`s, so the UTC parts are the wall clock the
 * user typed. Emitting them without an offset lets the wizard's timezone choice apply, exactly as
 * for a CSV date.
 */
export function spreadsheetCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  // 15 significant digits is what Excel displays; it hides binary noise like 0.30000000000000004.
  if (typeof value === "number") return Number.isFinite(value) ? String(Number(value.toPrecision(15))) : "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const date = `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
    const hasTime = value.getUTCHours() || value.getUTCMinutes() || value.getUTCSeconds();
    return hasTime ? `${date} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}` : date;
  }
  if ("richText" in value) return value.richText.map((run) => run.text).join("");
  // Linked text keeps its visible text: a linked title must stay a title, not become its URL.
  if ("hyperlink" in value) return spreadsheetCellText(value.text as ExcelJS.CellValue) || value.hyperlink;
  if ("formula" in value || "sharedFormula" in value) return spreadsheetCellText((value as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
  // Error values (#N/A, #REF!) are not data.
  return "";
}

function sheetRows(sheet: ExcelJS.Worksheet): string[][] {
  if (sheet.actualRowCount > MAX_CSV_IMPORT_ROWS + 1) throw badRequest(`spreadsheet exceeds the ${MAX_CSV_IMPORT_ROWS.toLocaleString()} row limit`);
  const rows: string[][] = [];
  sheet.eachRow((row) => {
    const cells: string[] = [];
    row.eachCell((cell, column) => {
      const text = spreadsheetCellText(cell.value);
      if (!text.trim()) return;
      // Sparse sheets can have just two populated columns thousands of cells apart.
      if (column > MAX_CSV_IMPORT_COLUMNS) throw badRequest(`spreadsheet exceeds the ${MAX_CSV_IMPORT_COLUMNS} column limit`);
      cells[column - 1] = text;
    });
    rows.push(Array.from(cells, (cell) => cell ?? ""));
  });
  return rows;
}

/**
 * Reads one worksheet of an .xlsx workbook as a CSV source, so mapping and import are shared. Without a
 * requested sheet, the first visible sheet with data is used; the sheet list lets the wizard offer
 * the others.
 */
export async function parseSpreadsheet(buffer: Buffer, requestedSheet?: string): Promise<CsvSource> {
  const workbook = new ExcelJS.Workbook();
  try {
    await checkWorkbookSize(buffer);
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw badRequest("could not read the spreadsheet");
  }
  const visible = workbook.worksheets.filter((sheet) => sheet.state === "visible" && sheet.actualRowCount > 0);
  const sheets = visible.map((sheet) => ({ name: sheet.name, rowCount: sheet.actualRowCount }));
  const sheet = requestedSheet === undefined
    ? visible[0]
    : visible.find((candidate) => candidate.name === requestedSheet);
  if (requestedSheet !== undefined && !sheet) throw badRequest(`sheet ${requestedSheet} was not found in the spreadsheet`);
  if (!sheet) throw badRequest("spreadsheet did not contain any rows");
  const cells = sheetRows(sheet);
  assertStorageSafeInput(cells.flat().join("\n"));
  return { ...finalizeRows(cells), delimiter: "", encoding: "xlsx", sheets, sheetName: sheet.name };
}
