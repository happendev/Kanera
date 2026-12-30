import { registerInputTextValidation } from "./lib/input-text.js";
import multipart from "@fastify/multipart";
import { clients } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import rawBody from "fastify-raw-body";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import { mkdir } from "node:fs/promises";
import authPlugin from "./auth/plugin.js";
import { authRoutes } from "./auth/routes.js";
import { db } from "./db.js";
import { env } from "./env.js";
import { startCompletedPriorityCleanupScheduler } from "./lib/completed-priority-cleanup.js";
import { createBaseApiServer } from "./lib/base-server.js";
import { registerErrorHandler } from "./lib/errors.js";
import { registerMetrics } from "./lib/metrics.js";
import mailerPlugin from "./lib/mailer-plugin.js";
import { helmetSecurityOptions } from "./lib/security-headers.js";
import { startSeatReconcileScheduler } from "./lib/seat-reconcile.js";
import { resolveLocalUploadsRoot } from "./lib/storage/local.js";
import { productAnalytics } from "./lib/product-analytics.js";
import { ensureSystemWebPushConfig } from "./lib/web-push.js";
import { activityRoutes } from "./modules/activity/routes.js";
import { automationRoutes } from "./modules/automations/routes.js";
import { boardInvitationRoutes } from "./modules/board-invitations/routes.js";
import { boardMirrorRoutes } from "./modules/board-mirrors/routes.js";
import { billingRoutes } from "./modules/billing/routes.js";
import { boardRoutes } from "./modules/boards/routes.js";
import { cardLabelRoutes } from "./modules/card-labels/routes.js";
import { cardAttachmentRoutes } from "./modules/cards/attachments.routes.js";
import { cardAttachmentReactionRoutes } from "./modules/cards/attachment-reactions.routes.js";
import { cardRoutes } from "./modules/cards/routes.js";
import { clientRoutes } from "./modules/clients/routes.js";
import { checklistTemplateRoutes } from "./modules/checklist-templates/routes.js";
import { clientStorageRoutes } from "./modules/clients/storage.js";
import { clientUserRoutes } from "./modules/clients/users.js";
import { commentRoutes } from "./modules/comments/routes.js";
import { customFieldRoutes } from "./modules/custom-fields/routes.js";
import { agentRunRoutes } from "./modules/agent-runs/routes.js";
import { externalLinkRoutes } from "./modules/external-links/routes.js";
import { githubLinkRoutes } from "./modules/github-links/routes.js";
import { githubWebhookRoutes } from "./modules/github-links/webhook.routes.js";
import { importRoutes } from "./modules/imports/routes.js";
import { inviteRoutes } from "./modules/invites/routes.js";
import { integrationRoutes } from "./modules/integrations/routes.js";
import { oauthUserRoutes } from "./oauth/routes.js";
import { internalLinkRoutes } from "./modules/internal-links/routes.js";
import { listRoutes } from "./modules/lists/routes.js";
import { mediaRoutes } from "./modules/media/routes.js";
import { noteRoutes } from "./modules/notes/routes.js";
import { followRoutes } from "./modules/notifications/follow.routes.js";
import { boardStarRoutes } from "./modules/board-stars/routes.js";
import { emailPreferencePublicRoutes, notificationsRoutes, pushPublicRoutes } from "./modules/notifications/routes.js";
import { searchRoutes } from "./modules/search/routes.js";
import { separatorRoutes } from "./modules/separators/routes.js";
import { ssoRoutes } from "./modules/sso/routes.js";
import { workspaceRoutes } from "./modules/workspaces/routes.js";
import { workspaceTemplateRoutes } from "./modules/workspace-templates/routes.js";
import { homeRoutes } from "./modules/home/routes.js";
import { dependencyGraphRoutes } from "./modules/cards/dependency-graph.routes.js";
import { scheduleRoutes } from "./modules/cards/schedule.routes.js";
import { userRoutes } from "./modules/users/routes.js";
import { scratchpadRoutes } from "./modules/scratchpad/routes.js";
import { agentWorkRoutes, workRoutes } from "./modules/work/routes.js";
import { globalWorkSeparatorRoutes } from "./modules/global-work-separators/routes.js";
import { cardPriorityRoutes, cardPrioritySeenRoutes } from "./modules/card-priorities/routes.js";
import { setupIo } from "./realtime/io.js";
import { setRealtimeLogger } from "./realtime/metrics.js";
import { initRedis } from "./redis.js";
import { visitorCountryFromHeaders } from "./lib/visitor-country.js";

declare module "@fastify/request-context" {
  interface RequestContextData {
    workspaceId?: string;
    /** Cloudflare's country for browser requests; analytics context only. Null for webhooks. */
    visitorCountry?: string | null;
  }
}

// Provider webhooks (Stripe, GitHub) arrive through Cloudflare from the provider's own servers, so
// their country describes the provider, not the customer the resulting events belong to.
const PROVIDER_WEBHOOK_PATH = /\/webhooks?(?:[/?]|$)/;

export interface BuildServerOptions {
  enableRealtime?: boolean;
  enableCompletedPriorityCleanupScheduler?: boolean;
  enableSeatReconcileScheduler?: boolean;
  logger?: FastifyServerOptions["logger"];
  slowRequestLogMs?: number;
  uploadsDir?: string;
}

async function bootstrapHostedPushMessaging(log: FastifyInstance["log"]) {
  if (env.KANERA_DEPLOYMENT_MODE !== "hosted") return;

  // Hosted deployments own push centrally: keep every tenant enabled and make sure the shared
  // VAPID config exists before clients ask for browser subscription details.
  const vapid = await ensureSystemWebPushConfig();
  const enabledClients = await db
    .update(clients)
    .set({ pushEnabled: true, updatedAt: new Date() })
    .where(eq(clients.pushEnabled, false))
    .returning({ id: clients.id });
  log.info({
    enabledClientCount: enabledClients.length,
    vapidSubject: vapid.subject,
  }, "hosted push messaging bootstrapped");
}

export async function buildServer(options: BuildServerOptions = {}) {
  await initRedis();
  const enableRealtime = options.enableRealtime ?? true;
  const enableCompletedPriorityCleanupScheduler = options.enableCompletedPriorityCleanupScheduler ?? true;
  const enableSeatReconcileScheduler = options.enableSeatReconcileScheduler ?? true;
  const slowRequestLogMs = options.slowRequestLogMs ?? env.SLOW_REQUEST_LOG_MS;
  const { app } = await createBaseApiServer({
    logger: options.logger,
    trustProxy: env.API_TRUST_PROXY,
    slowRequestLogMs,
    logContextKeys: ["requestId", "clientId", "userId"],
    requestContextDefaults: (req) => ({
      visitorCountry: PROVIDER_WEBHOOK_PATH.test(req.url) ? null : visitorCountryFromHeaders(req.headers),
    }),
    helmet: helmetSecurityOptions,
    cors: {
      origin: env.WEB_ORIGIN,
      credentials: true,
      methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
      exposedHeaders: ["ETag", "X-Card-Revision"],
      maxAge: 600,
    },
  });
  setRealtimeLogger(app.log);

  await app.register(rawBody, { global: false, encoding: "utf8", runFirst: true });
  await app.register(multipart, { limits: { fileSize: env.ATTACHMENT_MAX_BYTES, files: 1 } });
  await app.register(authPlugin);
  await app.register(mailerPlugin);

  const uploadsRoot = resolveLocalUploadsRoot(options.uploadsDir ?? env.UPLOADS_DIR);
  await mkdir(uploadsRoot, { recursive: true });
  await bootstrapHostedPushMessaging(app.log);

  registerInputTextValidation(app);
  registerErrorHandler(app);

  app.get("/health", { config: { logLevel: "silent" } }, async () => ({ ok: true }));
  registerMetrics(app);

  await app.register(mediaRoutes);
  await app.register(authRoutes);
  await app.register(billingRoutes);
  await app.register(workspaceRoutes);
  await app.register(workspaceTemplateRoutes);
  await app.register(boardRoutes);
  await app.register(importRoutes);
  await app.register(boardInvitationRoutes);
  await app.register(boardMirrorRoutes);
  await app.register(workRoutes);
  await app.register(agentWorkRoutes);
  // Internal Global Work layout API. Public integrations continue to use board separators only.
  await app.register(globalWorkSeparatorRoutes);
  // Priority queues serve both the first-party UI and the public API/MCP through the same handlers,
  // keeping access rules, audit activity and realtime invalidation identical on every surface.
  await app.register(cardPriorityRoutes);
  await app.register(cardPrioritySeenRoutes);
  // Internal only: deliberately not registered on public-api-server.ts, and absent from the
  // hand-maintained public OpenAPI document. Home is a personal view, not a published contract.
  await app.register(homeRoutes);
  // Internal only, like Home: the avatar profile card is a first-party UI projection. Its access
  // rules lean on the interactive session (shared boards, current organisation), not on a key scope.
  await app.register(userRoutes);
  // Internal only, and more strongly than Home: a scratchpad is private to one user, so it is
  // deliberately absent from public-api-server.ts, docs/public-openapi.ts, and the MCP surface.
  // Exposing it on a workspace-scoped credential would hand an org's integration key a member's
  // private pages.
  await app.register(scratchpadRoutes);
  await app.register(listRoutes);
  await app.register(noteRoutes);
  await app.register(cardRoutes, { allowGlobalWorkLayoutMoves: true });
  // Internal only (see the module): the Dependencies view's map, not a published contract.
  await app.register(dependencyGraphRoutes);
  await app.register(scheduleRoutes);
  await app.register(separatorRoutes);
  await app.register(cardAttachmentRoutes);
  await app.register(cardAttachmentReactionRoutes);
  await app.register(customFieldRoutes);
  await app.register(checklistTemplateRoutes);
  await app.register(automationRoutes);
  await app.register(externalLinkRoutes);
  await app.register(agentRunRoutes);
  await app.register(githubLinkRoutes);
  await app.register(githubWebhookRoutes);
  await app.register(cardLabelRoutes);
  await app.register(inviteRoutes);
  await app.register(commentRoutes);
  await app.register(activityRoutes);
  await app.register(notificationsRoutes);
  await app.register(followRoutes);
  await app.register(boardStarRoutes);
  await app.register(pushPublicRoutes);
  await app.register(emailPreferencePublicRoutes);
  await app.register(clientRoutes);
  await app.register(ssoRoutes);
  await app.register(clientUserRoutes);
  await app.register(clientStorageRoutes);
  await app.register(integrationRoutes);
  await app.register(oauthUserRoutes);
  await app.register(internalLinkRoutes);
  await app.register(searchRoutes);

  let stopCompletedPriorityCleanupScheduler: (() => Promise<void>) | null = null;
  let stopSeatReconcileScheduler: (() => Promise<void>) | null = null;
  app.addHook("onClose", async () => stopCompletedPriorityCleanupScheduler?.());
  app.addHook("onClose", async () => stopSeatReconcileScheduler?.());
  app.addHook("onClose", async () => productAnalytics.shutdown());
  app.addHook("onReady", async () => {
    if (enableRealtime) await setupIo(app);
    // Every other background job (outbox dispatch, webhooks, digests, queues, cleanups, expiry) runs
    // only in the worker process; see worker-server.ts. The two below stay here because they guard
    // state this process writes and are cheap enough to run alongside the request path.
    if (enableCompletedPriorityCleanupScheduler) {
      stopCompletedPriorityCleanupScheduler = startCompletedPriorityCleanupScheduler({ db, log: app.log });
    }
    // Safety net that repairs any Stripe seat-quantity drift left by a failed inline removal sync.
    if (enableSeatReconcileScheduler) {
      stopSeatReconcileScheduler = startSeatReconcileScheduler(app.log);
    }
  });

  return app;
}
