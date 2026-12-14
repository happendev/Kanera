import { dto } from "@kanera/shared";
import type { ServiceImportAnalysisProgress, ServiceImportStatusResponse } from "@kanera/shared/dto";
import { serviceImports, type ServiceImportProvider } from "@kanera/shared/schema";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { db } from "../../../db.js";
import { assertWorkspaceAccess } from "../../../lib/access.js";
import { AppError, badRequest, conflict, notFound } from "../../../lib/errors.js";
import { translateErrorMessage } from "../../../lib/i18n/errors/translate.js";
import { importText } from "../../../lib/i18n/messages/imports.js";
import { requestLocale } from "../../../lib/i18n/request-locale.js";
import { assertStorageSafeInput, storableText } from "../../../lib/input-text.js";
import { getStorageForClient } from "../../../lib/storage/index.js";
import { cleanupPreparedKaneraBoardImport, prepareKaneraBoardImport, writePreparedKaneraBoardImport, type RunKaneraBoardImportArgs } from "../kanera-importer.js";
import { publishCompletedImport } from "../route-helpers.js";
import { resolveImportTargetBoard } from "../target-board.js";
import { analyzeAzureDevOpsProject, azureDevOpsAttachmentFetcher, listAzureDevOpsProjects } from "./azure-devops.js";
import { analyzeClickUpLists, clickUpAttachmentFetcher, listClickUpLists } from "./clickup.js";
import { analyzeGitHubProject, gitHubAttachmentFetcher, listGitHubProjects } from "./github.js";
import { ServiceAuthError } from "./service-http.js";
import type { ServiceAnalysis } from "./types.js";

const TOKEN_REJECTED = "the access token was rejected; check it is correct, unexpired and has read access";
// An analysis is in-process work; if the API restarts mid-way the row would wait forever. Progress
// writes refresh updatedAt, and even a fully rate-limited request is retried well inside this.
const STALE_ANALYSIS_MS = 10 * 60 * 1_000;

/** Turns a connector failure into a message the person running the import can act on. */
function analysisError(error: unknown): string {
  if (error instanceof ServiceAuthError) return TOKEN_REJECTED;
  if (error instanceof AppError) return error.message;
  return "could not read from the connected service; try again in a few minutes";
}

async function connect<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ServiceAuthError) throw badRequest(TOKEN_REJECTED);
    if (error instanceof AppError) throw error;
    throw badRequest("could not read from the connected service; try again in a few minutes");
  }
}

/**
 * Runs an analysis after the request has returned. The token lives only in this closure: it is
 * never written to the import row, logs or progress.
 */
function startAnalysis(importId: string, log: FastifyBaseLogger, analyze: (onProgress: (progress: ServiceImportAnalysisProgress) => Promise<void>) => Promise<ServiceAnalysis>): void {
  let lastWrite = 0;
  const onProgress = async (progress: ServiceImportAnalysisProgress) => {
    // Progress arrives per batch and per comment thread; one write a second is plenty to poll.
    if (Date.now() - lastWrite < 1_000 && progress.processed < progress.total) return;
    lastWrite = Date.now();
    await db.update(serviceImports).set({ result: progress, updatedAt: new Date() }).where(eq(serviceImports.id, importId));
  };
  void (async () => {
    try {
      const analysis = await analyze(onProgress);
      assertStorageSafeInput(analysis.archive);
      if (analysis.manifest.lists.length === 0) throw badRequest("there was nothing to import");
      await db.update(serviceImports).set({
        status: "ready",
        sourceName: storableText(analysis.sourceName, 500),
        manifest: analysis.manifest,
        source: analysis.archive,
        result: null,
        error: null,
        updatedAt: new Date(),
      }).where(eq(serviceImports.id, importId));
    } catch (error) {
      if (!(error instanceof ServiceAuthError) && !(error instanceof AppError)) log.warn({ err: error, importId }, "service import analysis failed");
      await db.update(serviceImports).set({ status: "failed", error: analysisError(error), updatedAt: new Date() }).where(eq(serviceImports.id, importId))
        .catch((err: unknown) => log.error({ err, importId }, "could not record service import failure"));
    }
  })();
}

/** Each service's files need its token to download; see the fetchers for how each one serves them. */
function attachmentFetcher(provider: ServiceImportProvider, token: string, archive: Parameters<typeof clickUpAttachmentFetcher>[1]) {
  if (provider === "azure-devops") return azureDevOpsAttachmentFetcher(token);
  if (provider === "github") return gitHubAttachmentFetcher(token);
  return clickUpAttachmentFetcher(token, archive);
}

export async function serviceImportRoutes(app: FastifyInstance): Promise<void> {
  const createImport = async (args: { workspaceId: string; clientId: string; actorId: string; provider: ServiceImportProvider; sourceName: string }) => {
    const [row] = await db.insert(serviceImports).values({
      workspaceId: args.workspaceId,
      clientId: args.clientId,
      createdById: args.actorId,
      provider: args.provider,
      status: "analyzing",
      sourceName: args.sourceName.slice(0, 500),
    }).returning({ id: serviceImports.id });
    return row!.id;
  };

  app.post("/workspaces/:id/imports/azure-devops/projects", async (req) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    const body = dto.azureDevOpsConnectBody.parse(req.body);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    return connect(() => listAzureDevOpsProjects(body.organization, body.token));
  });

  app.post("/workspaces/:id/imports/azure-devops/analyze", async (req, reply) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    const body = dto.azureDevOpsAnalyzeBody.parse(req.body);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    await resolveImportTargetBoard(workspaceId);
    const importId = await createImport({ workspaceId, clientId: req.auth.cid, actorId: req.auth.sub, provider: "azure-devops", sourceName: body.organization });
    startAnalysis(importId, req.log, (onProgress) => analyzeAzureDevOpsProject({ ...body, workspaceId, now: new Date(), onProgress }));
    return reply.status(202).send({ importId });
  });

  app.post("/workspaces/:id/imports/clickup/lists", async (req) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    const body = dto.clickUpConnectBody.parse(req.body);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    return connect(() => listClickUpLists(body.token));
  });

  app.post("/workspaces/:id/imports/clickup/analyze", async (req, reply) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    const body = dto.clickUpAnalyzeBody.parse(req.body);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    await resolveImportTargetBoard(workspaceId);
    const importId = await createImport({ workspaceId, clientId: req.auth.cid, actorId: req.auth.sub, provider: "clickup", sourceName: "ClickUp" });
    startAnalysis(importId, req.log, (onProgress) => analyzeClickUpLists({ ...body, workspaceId, now: new Date(), onProgress }));
    return reply.status(202).send({ importId });
  });

  app.post("/workspaces/:id/imports/github/projects", async (req) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    const body = dto.gitHubConnectBody.parse(req.body);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    return connect(() => listGitHubProjects(body.token));
  });

  app.post("/workspaces/:id/imports/github/analyze", async (req, reply) => {
    const { id: workspaceId } = dto.uuidParams("id").parse(req.params);
    const body = dto.gitHubAnalyzeBody.parse(req.body);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    await resolveImportTargetBoard(workspaceId);
    const importId = await createImport({ workspaceId, clientId: req.auth.cid, actorId: req.auth.sub, provider: "github", sourceName: "GitHub" });
    startAnalysis(importId, req.log, (onProgress) => analyzeGitHubProject({ ...body, workspaceId, now: new Date(), onProgress }));
    return reply.status(202).send({ importId });
  });

  app.get("/imports/service/:importId", async (req): Promise<ServiceImportStatusResponse> => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const [row] = await db.select({
      workspaceId: serviceImports.workspaceId,
      provider: serviceImports.provider,
      status: serviceImports.status,
      sourceName: serviceImports.sourceName,
      manifest: serviceImports.manifest,
      result: serviceImports.result,
      error: serviceImports.error,
      updatedAt: serviceImports.updatedAt,
    }).from(serviceImports).where(eq(serviceImports.id, importId)).limit(1);
    if (!row) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, row.workspaceId, "admin");
    const stalled = row.status === "analyzing" && Date.now() - row.updatedAt.getTime() > STALE_ANALYSIS_MS;
    const error = stalled ? "the analysis was interrupted; start the import again" : row.error;
    return {
      provider: row.provider,
      status: stalled ? "failed" : row.status,
      sourceName: row.sourceName,
      error: error ? translateErrorMessage(error, requestLocale(req)) : null,
      analysis: row.status === "analyzing" ? dto.serviceImportAnalysisProgress.safeParse(row.result).data ?? null : null,
      manifest: row.manifest ? dto.serviceImportManifest.parse(row.manifest) : null,
      progress: null,
      result: row.status === "completed" ? dto.importResultSummary.safeParse(row.result).data ?? null : null,
    };
  });

  app.post("/imports/service/:importId/commit", async (req) => {
    const { importId } = dto.uuidParams("importId").parse(req.params);
    const body = dto.commitImportBody.parse(req.body);
    const [current] = await db.select({ workspaceId: serviceImports.workspaceId }).from(serviceImports).where(eq(serviceImports.id, importId)).limit(1);
    if (!current) throw notFound("import not found");
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    const targetBoardId = await resolveImportTargetBoard(current.workspaceId);

    const [row] = await db.update(serviceImports)
      .set({ status: "importing", mappings: body, error: null, updatedAt: new Date() })
      .where(and(eq(serviceImports.id, importId), inArray(serviceImports.status, ["ready", "failed"]), isNotNull(serviceImports.source)))
      .returning();
    if (!row?.source) throw conflict("import is not ready to commit");

    let result: Awaited<ReturnType<typeof writePreparedKaneraBoardImport>>;
    try {
      // The token is transient and is used only for private attachment downloads.
      const token = typeof req.headers["x-service-token"] === "string" ? req.headers["x-service-token"].trim() : "";
      const storage = await getStorageForClient(req.auth.cid);
      const prepared = await prepareKaneraBoardImport({
        locale: requestLocale(req),
        source: row.source as RunKaneraBoardImportArgs["source"],
        body,
        workspaceId: row.workspaceId,
        auth: req.auth,
        targetBoardId,
        storage,
        sourceLabel: row.provider,
        ...(token ? { fetchAttachment: attachmentFetcher(row.provider, token, row.source as Parameters<typeof clickUpAttachmentFetcher>[1]) } : {}),
      });
      result = await db.transaction(async (tx) => {
        try {
          const imported = await writePreparedKaneraBoardImport(tx, prepared);
          const unreadable = dto.serviceImportManifest.safeParse(row.manifest).data?.unreadableItems;
          if (unreadable) imported.summary.warnings.push(importText(requestLocale(req), "unreadableItems", { count: unreadable }));
          // A retry must see the completed session whenever the board or appended cards exist.
          await tx.update(serviceImports)
            .set({ status: "completed", result: imported.summary, error: null, updatedAt: new Date() })
            .where(eq(serviceImports.id, importId));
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
      await db.update(serviceImports).set({ status: "failed", error: message, updatedAt: new Date() })
        .where(and(eq(serviceImports.id, importId), eq(serviceImports.status, "importing")));
      throw error;
    }

    await publishCompletedImport(req, importId, result, row.workspaceId, targetBoardId, row.provider);
    return result.summary;
  });
}
