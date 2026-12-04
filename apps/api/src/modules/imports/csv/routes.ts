import { assertStorageSafeInput } from "../../../lib/input-text.js";
import { requestLocale } from "../../../lib/i18n/request-locale.js";
import { dto } from "@kanera/shared";
import type { AnalyzeCsvImportResponse, CsvColumnMapping } from "@kanera/shared/dto";
import { CSV_PREVIEW_ROWS, MAX_CSV_IMPORT_BYTES } from "@kanera/shared/dto";
import { csvImports } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../../db.js";
import { assertWorkspaceAccess } from "../../../lib/access.js";
import { badRequest, conflict, notFound } from "../../../lib/errors.js";
import { getStorageForClient } from "../../../lib/storage/index.js";
import { runKaneraBoardImport } from "../kanera-importer.js";
import { publishCompletedImport } from "../route-helpers.js";
import { resolveImportTargetBoard } from "../target-board.js";
import { deriveCsvImport } from "./derive.js";
import { detectHeaderRow, parseCsv, type CsvSource } from "./parse.js";
import { isXlsxBuffer, parseSpreadsheet } from "./spreadsheet.js";
import { suggestColumnMapping } from "./suggest.js";

/** CSV and .xlsx uploads share this pipeline; the workbook is told apart by content, not name. */
async function parseUpload(buffer: Buffer, sheet?: string): Promise<CsvSource> {
  return isXlsxBuffer(buffer) ? parseSpreadsheet(buffer, sheet) : parseCsv(buffer);
}

function analysisResponse(importId: string, source: CsvSource, ctx: { actorId: string; workspaceId: string; fileName: string; now: Date }) {
  const hasHeaderRow = detectHeaderRow(source.rows);
  const suggestedMapping = suggestColumnMapping(source.rows, hasHeaderRow);
  const derived = deriveCsvImport(source, suggestedMapping, ctx);
  const sampleRows = hasHeaderRow ? source.rows.slice(1) : source.rows;
  const columns = Array.from({ length: source.columnCount }, (_, index) => ({
    index,
    name: hasHeaderRow ? source.rows[0]?.[index] ?? `Column ${index + 1}` : `Column ${index + 1}`,
    samples: sampleRows.map((row) => row[index]?.trim() ?? "").filter(Boolean).slice(0, 3),
  }));
  const response: AnalyzeCsvImportResponse = {
    importId,
    preview: {
      columns,
      firstRows: source.rows.slice(0, CSV_PREVIEW_ROWS),
      rowCount: sampleRows.length,
      delimiter: source.delimiter,
      encoding: source.encoding,
      sheets: source.sheets,
      sheetName: source.sheetName,
      suggestedMapping,
    },
    manifest: derived.manifest,
    issues: derived.issues,
  };
  return response;
}

export async function csvImportRoutes(app: FastifyInstance): Promise<void> {
  app.post("/workspaces/:id/imports/csv/analyze", async (req, reply) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    await resolveImportTargetBoard(workspaceId);
    const file = await req.file({ limits: { fileSize: MAX_CSV_IMPORT_BYTES, files: 1 } });
    if (!file) throw badRequest("upload a CSV file");
    assertStorageSafeInput(file.filename);
    const buffer = await file.toBuffer();
    const source = await parseUpload(buffer);
    const now = new Date();
    const importId = crypto.randomUUID();
    const response = analysisResponse(importId, source, { actorId: req.auth.sub, workspaceId, fileName: file.filename, now });
    const extension = source.sheets ? "xlsx" : "csv";
    const sourceFileKey = `imports/csv/${importId}/source.${extension}`;
    const storage = await getStorageForClient(req.auth.cid);
    await storage.put(sourceFileKey, buffer, file.mimetype || (source.sheets ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv"));

    await db.insert(csvImports).values({
      id: importId,
      workspaceId,
      clientId: req.auth.cid,
      createdById: req.auth.sub,
      status: "analyzed",
      sourceFileKey,
      sourceFileName: file.filename,
      manifest: response.manifest,
      source,
      columnMapping: null,
      createdAt: now,
      updatedAt: now,
    });
    return reply.status(201).send(response);
  });

  // Switching worksheet re-reads the stored workbook rather than re-uploading it; the column
  // mapping belongs to the old sheet's columns, so it is cleared and suggested afresh.
  app.post("/imports/csv/:importId/sheet", async (req) => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const { sheet } = dto.csvSheetBody.parse(req.body);
    const [row] = await db.select().from(csvImports).where(eq(csvImports.id, importId)).limit(1);
    if (!row) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, row.workspaceId, "admin");
    if (!["analyzed", "ready", "failed"].includes(row.status)) throw conflict("import columns cannot be changed now");
    if (!(row.source as CsvSource).sheets) throw badRequest("only spreadsheet imports have sheets");
    const storage = await getStorageForClient(row.clientId);
    const source = await parseSpreadsheet(await storage.get(row.sourceFileKey), sheet);
    const response = analysisResponse(importId, source, { actorId: req.auth.sub, workspaceId: row.workspaceId, fileName: row.sourceFileName, now: row.createdAt });
    await db.update(csvImports).set({
      source,
      manifest: response.manifest,
      columnMapping: null,
      status: "analyzed",
      error: null,
      updatedAt: new Date(),
    }).where(eq(csvImports.id, importId));
    return response;
  });

  app.post("/imports/csv/:importId/columns", async (req) => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const mapping = dto.csvColumnMapping.parse(req.body);
    const [row] = await db.select().from(csvImports).where(eq(csvImports.id, importId)).limit(1);
    if (!row) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, row.workspaceId, "admin");
    if (!["analyzed", "ready", "failed"].includes(row.status)) throw conflict("import columns cannot be changed now");

    const derived = deriveCsvImport(row.source as CsvSource, mapping, {
      actorId: req.auth.sub,
      workspaceId: row.workspaceId,
      fileName: row.sourceFileName,
      now: row.createdAt,
    });
    if (mapping.dateOrder === "auto" && derived.issues.ambiguousDateColumns.length > 0) {
      throw badRequest("choose a day/month order for ambiguous dates");
    }
    await db.update(csvImports).set({
      columnMapping: mapping,
      manifest: derived.manifest,
      status: "ready",
      error: null,
      updatedAt: new Date(),
    }).where(eq(csvImports.id, importId));
    return { manifest: derived.manifest, issues: derived.issues };
  });

  app.post("/imports/csv/:importId/commit", async (req) => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const body = dto.commitImportBody.parse(req.body);
    // Only the access check needs the row here; the guarded update below returns the full row
    // (including the parsed `source` jsonb), so avoid reading that blob twice per commit.
    const [current] = await db.select({ workspaceId: csvImports.workspaceId }).from(csvImports).where(eq(csvImports.id, importId)).limit(1);
    if (!current) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    const targetBoardId = await resolveImportTargetBoard(current.workspaceId);

    const [row] = await db.update(csvImports)
      .set({ status: "importing", mappings: body, error: null, updatedAt: new Date() })
      .where(and(eq(csvImports.id, importId), inArray(csvImports.status, ["ready", "failed"])))
      .returning();
    if (!row || !row.columnMapping) throw conflict("import is not ready to commit");

    const importSource = (row.source as CsvSource).sheets ? "excel" : "csv";
    let result: Awaited<ReturnType<typeof runKaneraBoardImport>>;
    try {
      const mapping = dto.csvColumnMapping.parse(row.columnMapping) as CsvColumnMapping;
      const derived = deriveCsvImport(row.source as CsvSource, mapping, {
        actorId: req.auth.sub,
        workspaceId: row.workspaceId,
        fileName: row.sourceFileName,
        // Stable injected time keeps every synthetic source id and timestamp identical to mapping.
        now: row.createdAt,
      });
      const storage = await getStorageForClient(req.auth.cid);
      result = await db.transaction(async (tx) => {
        const imported = await runKaneraBoardImport(tx, {
          locale: requestLocale(req),
          source: derived.archive,
          body,
          workspaceId: row.workspaceId,
          auth: req.auth,
          targetBoardId,
          storage,
          sourceLabel: importSource,
        });
        // Completed in the same transaction as the board: an import whose cards exist can never
        // read as failed, which would invite a retry that imports everything twice.
        await tx.update(csvImports)
          .set({ status: "completed", result: imported.summary, mappings: body, error: null, updatedAt: new Date() })
          .where(eq(csvImports.id, importId));
        return imported;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "import failed";
      await db.update(csvImports).set({ status: "failed", error: message, updatedAt: new Date() })
        .where(and(eq(csvImports.id, importId), eq(csvImports.status, "importing")));
      throw error;
    }

    await publishCompletedImport(req, importId, result, row.workspaceId, targetBoardId, importSource);
    return result.summary;
  });
}
