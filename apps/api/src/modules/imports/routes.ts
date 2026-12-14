import { assertStorageSafeInput } from "../../lib/input-text.js";
import { requestLocale } from "../../lib/i18n/request-locale.js";
import { dto } from "@kanera/shared";
import { MAX_KANERA_BOARD_IMPORT_BYTES, MAX_TRELLO_IMPORT_BYTES } from "@kanera/shared/dto";
import { kaneraBoardImports, trelloImports } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { assertWorkspaceAccess } from "../../lib/access.js";
import { getUploadEntitlements } from "../../lib/entitlements.js";
import { badRequest, conflict, notFound } from "../../lib/errors.js";
import { getStorageForClient } from "../../lib/storage/index.js";
import { csvImportRoutes } from "./csv/routes.js";
import { serviceImportRoutes } from "./services/routes.js";
import { cleanupPreparedTrelloImport, prepareTrelloImport, writePreparedTrelloImport } from "./importer.js";
import { cleanupPreparedKaneraBoardImport, prepareKaneraBoardImport, writePreparedKaneraBoardImport } from "./kanera-importer.js";
import { parseKaneraBoardExport } from "./kanera-parser.js";
import { parseTrelloExport } from "./parser.js";
import { publishCompletedImport } from "./route-helpers.js";
import { resolveImportTargetBoard } from "./target-board.js";
import type { NormalizedTrelloBoard } from "./types.js";

function jsonErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "invalid JSON";
}

export async function importRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  await app.register(csvImportRoutes);
  await app.register(serviceImportRoutes);

  app.get("/imports/trello/auth-config", async () => ({
    enabled: !!env.TRELLO_API_KEY,
    ...(env.TRELLO_API_KEY ? { apiKey: env.TRELLO_API_KEY } : {}),
  }));

  app.get("/imports/:importId/status", async (req) => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const [row] = await db.select().from(trelloImports).where(eq(trelloImports.id, importId)).limit(1);
    if (!row) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, row.workspaceId, "admin");

    const progress = dto.importAttachmentProgress.safeParse(row.result);
    const result = dto.importResultSummary.safeParse(row.result);
    return {
      status: row.status,
      error: row.error,
      progress: progress.success ? progress.data : null,
      result: result.success ? result.data : null,
    };
  });

  app.post("/workspaces/:id/imports/trello/analyze", async (req, reply) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    await resolveImportTargetBoard(workspaceId);
    // Fastify rejects duplicate multipart parser registration across the app
    // encapsulation tree, so the import route raises only this file read's limit.
    const file = await req.file({ limits: { fileSize: MAX_TRELLO_IMPORT_BYTES, files: 1 } });
    if (!file) throw badRequest("upload a Trello JSON export");
    const buf = await file.toBuffer();
    let raw: unknown;
    try {
      raw = JSON.parse(buf.toString("utf8"));
    } catch (error) {
      throw badRequest(`could not parse Trello JSON: ${jsonErrorMessage(error)}`);
    }
    assertStorageSafeInput(raw);
    assertStorageSafeInput(file.filename);
    const parsed = parseTrelloExport(raw);
    if (parsed.manifest.lists.length === 0) throw badRequest("Trello export did not contain any lists");

    const importId = crypto.randomUUID();
    const sourceFileKey = `imports/${importId}/source.json`;
    const storage = await getStorageForClient(req.auth.cid);
    await storage.put(sourceFileKey, buf, "application/json");

    await db.insert(trelloImports).values({
      id: importId,
      workspaceId,
      clientId: req.auth.cid,
      createdById: req.auth.sub,
      status: "ready",
      sourceFileKey,
      sourceFileName: file.filename,
      manifest: parsed.manifest,
      source: parsed.source,
    });

    return reply.status(201).send({ importId, manifest: parsed.manifest });
  });

  app.post("/workspaces/:id/imports/kanera-board/analyze", async (req, reply) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    await resolveImportTargetBoard(workspaceId);
    const file = await req.file({ limits: { fileSize: MAX_KANERA_BOARD_IMPORT_BYTES, files: 1 } });
    if (!file) throw badRequest("upload a Kanera board JSON export");
    const buf = await file.toBuffer();
    let raw: unknown;
    try {
      raw = JSON.parse(buf.toString("utf8"));
    } catch (error) {
      throw badRequest(`could not parse Kanera JSON: ${jsonErrorMessage(error)}`);
    }
    assertStorageSafeInput(raw);
    assertStorageSafeInput(file.filename);
    const parsed = parseKaneraBoardExport(raw);
    if (parsed.manifest.lists.length === 0) throw badRequest("Kanera export did not contain any lists");

    const importId = crypto.randomUUID();
    const sourceFileKey = `imports/kanera-board/${importId}/source.json`;
    const storage = await getStorageForClient(req.auth.cid);
    await storage.put(sourceFileKey, buf, "application/json");

    await db.insert(kaneraBoardImports).values({
      id: importId,
      workspaceId,
      clientId: req.auth.cid,
      createdById: req.auth.sub,
      status: "ready",
      sourceFileKey,
      sourceFileName: file.filename,
      manifest: parsed.manifest,
      source: parsed.source,
    });

    return reply.status(201).send({ importId, manifest: parsed.manifest });
  });

  app.post("/imports/:importId/commit", async (req) => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const body = dto.commitImportBody.parse(req.body);
    const [current] = await db.select().from(trelloImports).where(eq(trelloImports.id, importId)).limit(1);
    if (!current) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    const targetBoardId = await resolveImportTargetBoard(current.workspaceId);

    const [row] = await db.update(trelloImports)
      .set({ status: "importing", mappings: body, error: null, updatedAt: new Date() })
      .where(and(eq(trelloImports.id, importId), inArray(trelloImports.status, ["ready", "failed"])))
      .returning();
    if (!row) throw conflict("import is not ready to commit");

    let result: Awaited<ReturnType<typeof writePreparedTrelloImport>>;
    try {
      // Trello tokens are transient import credentials: accept them only on the commit request and
      // never persist them in the import mappings/source/result rows.
      const trelloToken = typeof req.headers["x-trello-token"] === "string" ? req.headers["x-trello-token"] : null;
      const storage = await getStorageForClient(req.auth.cid);
      const uploadEntitlements = await getUploadEntitlements(db, req.auth.cid);
      // Download and upload attachments outside the DB transaction so slow remote HTTP fetches
      // never hold a Postgres connection or lock open.
      const prepared = await prepareTrelloImport({
        locale: requestLocale(req),
        source: row.source as NormalizedTrelloBoard,
        body,
        workspaceId: row.workspaceId,
        clientId: req.auth.cid,
        actorId: req.auth.sub,
        actorTimezone: "UTC",
        targetBoardId,
        storage,
        trelloApiKey: env.TRELLO_API_KEY ?? null,
        trelloToken,
        uploadEntitlements,
        onAttachmentProgress: async (progress) => {
          await db.update(trelloImports)
            .set({ result: progress, updatedAt: new Date() })
            .where(eq(trelloImports.id, importId));
        },
      });
      result = await db.transaction(async (tx) => {
        try {
          const imported = await writePreparedTrelloImport(tx, prepared);
          // Completed in the same transaction as the board: an import whose cards exist can never
          // read as failed, which would invite a retry that imports everything twice.
          await tx.update(trelloImports)
            .set({ status: "completed", result: imported.summary, mappings: body, error: null, updatedAt: new Date() })
            .where(eq(trelloImports.id, importId));
          return imported;
        } catch (txError) {
          // Clean up only for failures inside the callback, which always roll back. An error
          // from COMMIT itself is ambiguous (the board may be committed and point at these
          // files), so the stored files are kept then rather than risk deleting live ones.
          await cleanupPreparedTrelloImport(prepared);
          throw txError;
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "import failed";
      await db.update(trelloImports)
        .set({ status: "failed", error: message, updatedAt: new Date() })
        .where(and(eq(trelloImports.id, importId), eq(trelloImports.status, "importing")));
      throw error;
    }

    await publishCompletedImport(req, importId, result, row.workspaceId, targetBoardId, "trello");
    return result.summary;
  });

  app.post("/imports/kanera-board/:importId/commit", async (req) => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const body = dto.commitImportBody.parse(req.body);
    const [current] = await db.select().from(kaneraBoardImports).where(eq(kaneraBoardImports.id, importId)).limit(1);
    if (!current) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    const targetBoardId = await resolveImportTargetBoard(current.workspaceId);

    // Plans can predate today's validation rules; revalidate before claiming or writing them.
    assertStorageSafeInput(current.source);
    const source = parseKaneraBoardExport(current.source).source;

    const [row] = await db.update(kaneraBoardImports)
      .set({ status: "importing", mappings: body, error: null, updatedAt: new Date() })
      .where(and(eq(kaneraBoardImports.id, importId), inArray(kaneraBoardImports.status, ["ready", "failed"])))
      .returning();
    if (!row) throw conflict("import is not ready to commit");

    let result: Awaited<ReturnType<typeof writePreparedKaneraBoardImport>>;
    try {
      const storage = await getStorageForClient(req.auth.cid);
      const prepared = await prepareKaneraBoardImport({
        locale: requestLocale(req),
        source,
        body,
        workspaceId: row.workspaceId,
        auth: req.auth,
        targetBoardId,
        storage,
      });
      result = await db.transaction(async (tx) => {
        try {
          const imported = await writePreparedKaneraBoardImport(tx, prepared);
          // See the Trello commit above: completion is recorded with the board, never after it.
          await tx.update(kaneraBoardImports)
            .set({ status: "completed", result: imported.summary, mappings: body, error: null, updatedAt: new Date() })
            .where(eq(kaneraBoardImports.id, importId));
          return imported;
        } catch (txError) {
          // Clean up only for failures inside the callback, which always roll back. An error
          // from COMMIT itself is ambiguous (the board may be committed and point at these
          // files), so the stored files are kept then rather than risk deleting live ones.
          await cleanupPreparedKaneraBoardImport(prepared);
          throw txError;
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "import failed";
      await db.update(kaneraBoardImports)
        .set({ status: "failed", error: message, updatedAt: new Date() })
        .where(and(eq(kaneraBoardImports.id, importId), eq(kaneraBoardImports.status, "importing")));
      throw error;
    }

    await publishCompletedImport(req, importId, result, row.workspaceId, targetBoardId, "kanera");
    return result.summary;
  });
}
