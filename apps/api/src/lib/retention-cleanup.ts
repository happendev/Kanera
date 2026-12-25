import {
  activityEvents,
  adminAuditLogs,
  adminInvites,
  adminRefreshTokens,
  authProviderFlows,
  boardInvitations,
  emailVerificationCodes,
  inviteTokens,
  notifications,
  oauthAuthorizationCodes,
  oauthClients,
  oauthDeviceCodes,
  oauthGrants,
  oauthTokens,
  passwordResetTokens,
  refreshTokens,
} from "@kanera/shared/schema";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db.js";
import { env } from "../env.js";
import { DEFAULT_RETENTION_DELETE_BATCH_SIZE, deleteInBatches, deleteInBatchesByKey, deleteInBatchesReturning } from "./batch-delete.js";
import { emitDeletedNotifications, enqueueDeletedNotifications } from "./notifications.js";
import { startSweepScheduler } from "./sweep-scheduler.js";

const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 1,440 minutes

export interface RetentionCleanupDeps {
  db: Db;
  log: FastifyBaseLogger;
}

const daysMs = (days: number) => days * 24 * 60 * 60 * 1000;
const cutoffFrom = (now: Date, days: number) => new Date(now.getTime() - daysMs(days));

/**
 * activity_event is the single largest long-term growth source — a row per board/card/list/comment
 * mutation, never otherwise pruned. Notifications reference activity via ON DELETE CASCADE, but this
 * sweep normally runs notification cleanup first with a shorter window. Configurable retention
 * windows still require explicit notification cleanup before cascading the activity rows.
 */
async function runActivityRetentionCleanup({ db, log }: RetentionCleanupDeps, now = new Date()): Promise<number> {
  const cutoff = cutoffFrom(now, env.ACTIVITY_EVENT_RETENTION_DAYS);
  let deletedTotal = 0;
  for (;;) {
    const batchDeleted = await db.transaction(async (tx) => {
      // Purged history is not a change anyone is shown: nothing is published, and a feed re-read
      // validates by content (ETag), not by revision. Skipping the per-row card revision bump keeps
      // this sweep from holding a row lock on every card with old activity until it commits.
      await tx.execute(sql`SET LOCAL kanera.skip_card_detail_revision = 'on'`);
      const batchIds = await tx
        .select({ id: activityEvents.id })
        .from(activityEvents)
        .where(lt(activityEvents.createdAt, cutoff))
        .limit(DEFAULT_RETENTION_DELETE_BATCH_SIZE);
      if (batchIds.length === 0) return 0;
      const ids = batchIds.map((row) => row.id);
      // Retention windows are configurable. Capture remaining inbox recipients before the activity
      // cascade, even when activity retention is shorter than notification retention.
      const removed = await tx.delete(notifications)
        .where(inArray(notifications.activityId, ids))
        .returning({ id: notifications.id, userId: notifications.userId });
      await enqueueDeletedNotifications(tx, removed);
      const res = await tx.delete(activityEvents).where(inArray(activityEvents.id, ids));
      return res.rowCount ?? 0;
    });
    deletedTotal += batchDeleted;
    if (batchDeleted < DEFAULT_RETENTION_DELETE_BATCH_SIZE) break;
  }
  if (deletedTotal > 0) {
    log.info({ deletedCount: deletedTotal, retentionDays: env.ACTIVITY_EVENT_RETENTION_DAYS }, "purged activity events past retention");
  }
  return deletedTotal;
}

/** Admin-console audit trail. Compliance-sensitive, so the default window is long (3 years). */
export async function runAdminAuditRetentionCleanup({ db, log }: RetentionCleanupDeps, now = new Date()): Promise<number> {
  const cutoff = cutoffFrom(now, env.ADMIN_AUDIT_LOG_RETENTION_DAYS);
  const deletedCount = await deleteInBatches(db, adminAuditLogs, adminAuditLogs.id, lt(adminAuditLogs.createdAt, cutoff));
  if (deletedCount > 0) {
    log.info({ deletedCount, retentionDays: env.ADMIN_AUDIT_LOG_RETENTION_DAYS }, "purged admin audit logs past retention");
  }
  return deletedCount;
}

/**
 * Two-part notification retention: read notifications are pruned on the short window, and a longer
 * max window clears never-read stragglers so the table can't grow forever for a user who never opens
 * their inbox. Both deletes cascade cleanly since notifications hold no dependents.
 */
export async function runNotificationRetentionCleanup({ db, log }: RetentionCleanupDeps, now = new Date()): Promise<number> {
  const readCutoff = cutoffFrom(now, env.NOTIFICATION_READ_RETENTION_DAYS);
  const maxCutoff = cutoffFrom(now, env.NOTIFICATION_MAX_RETENTION_DAYS);
  const deletedCount = await deleteInBatchesReturning<typeof notifications, { id: string; userId: string }>(
    db,
    notifications,
    notifications.id,
    or(
      and(isNotNull(notifications.readAt), lt(notifications.readAt, readCutoff)),
      lt(notifications.createdAt, maxCutoff),
    ),
    { id: notifications.id, userId: notifications.userId },
    (rows) => { emitDeletedNotifications(rows); },
  );
  if (deletedCount > 0) {
    log.info(
      { deletedCount, readRetentionDays: env.NOTIFICATION_READ_RETENTION_DAYS, maxRetentionDays: env.NOTIFICATION_MAX_RETENTION_DAYS },
      "purged notifications past retention",
    );
  }
  return deletedCount;
}

/**
 * A token/invite is safe to delete once it can no longer be used (expired, or terminal via
 * used/consumed/revoked/accepted) AND that terminal moment is older than the grace window. The grace
 * (a single cutoff) keeps just-expired rows briefly for debugging and avoids racing rows near expiry.
 * `expiresAt` is nullable on invite tables (open-ended invites), so an expiry predicate is only added
 * when the column exists and is non-null.
 */
export async function runAuthTokenRetentionCleanup({ db, log }: RetentionCleanupDeps, now = new Date()): Promise<number> {
  const cutoff = cutoffFrom(now, env.AUTH_TOKEN_RETENTION_DAYS);

  // Each terminal-timestamp column contributes a `column < cutoff` predicate; a row is purged if any
  // holds (i.e. it went terminal before the grace cutoff). `expiresAt` on the invite tables is
  // nullable, so `lt` naturally skips rows with no expiry — those only clear via revoke/accept.
  const terminalBefore = (columns: PgColumn[]): SQL => {
    const predicates = columns.map((column) => lt(column, cutoff));
    return predicates.length === 1 ? predicates[0]! : or(...predicates)!;
  };

  // Run sequentially in bounded chunks so the daily sweep never saturates WORKER_PG_POOL_MAX
  // ahead of live event_outbox, email, push, or webhook delivery work. Tables whose terminal
  // predicate no index serves walk their primary key (deleteInBatchesByKey) so a large backlog is one
  // pass rather than one sequential scan per batch; index-backed ones (device-code and OAuth-token
  // expiry, grant revocation) use the plain chunked delete.
  const refresh = await deleteInBatchesByKey(db, refreshTokens, refreshTokens.id, terminalBefore([refreshTokens.expiresAt, refreshTokens.revokedAt]));
  const adminRefresh = await deleteInBatchesByKey(db, adminRefreshTokens, adminRefreshTokens.id, terminalBefore([adminRefreshTokens.expiresAt, adminRefreshTokens.revokedAt]));
  const emailCode = await deleteInBatchesByKey(db, emailVerificationCodes, emailVerificationCodes.id, terminalBefore([emailVerificationCodes.expiresAt, emailVerificationCodes.consumedAt]));
  const passwordReset = await deleteInBatchesByKey(db, passwordResetTokens, passwordResetTokens.id, terminalBefore([passwordResetTokens.expiresAt, passwordResetTokens.usedAt]));
  const invite = await deleteInBatchesByKey(db, inviteTokens, inviteTokens.id, terminalBefore([inviteTokens.expiresAt, inviteTokens.revokedAt]));
  const adminInvite = await deleteInBatchesByKey(db, adminInvites, adminInvites.id, terminalBefore([adminInvites.expiresAt, adminInvites.acceptedAt, adminInvites.revokedAt]));
  const boardInvite = await deleteInBatchesByKey(db, boardInvitations, boardInvitations.id, terminalBefore([boardInvitations.expiresAt, boardInvitations.acceptedAt, boardInvitations.revokedAt]));
  const oauthDeviceCode = await deleteInBatches(db, oauthDeviceCodes, oauthDeviceCodes.id, terminalBefore([oauthDeviceCodes.expiresAt]));
  const oauthAuthorizationCode = await deleteInBatchesByKey(db, oauthAuthorizationCodes, oauthAuthorizationCodes.id, terminalBefore([oauthAuthorizationCodes.expiresAt, oauthAuthorizationCodes.consumedAt]));
  const oauthToken = await deleteInBatches(db, oauthTokens, oauthTokens.id, terminalBefore([oauthTokens.expiresAt, oauthTokens.revokedAt]));
  const providerFlow = await deleteInBatchesByKey(db, authProviderFlows, authProviderFlows.id, terminalBefore([authProviderFlows.expiresAt, authProviderFlows.consumedAt]));

  // Grants and dynamically registered public clients are parents of the short-lived rows above.
  // Delete them afterwards so cascades cannot obscure the per-table cleanup counts or race a live
  // refresh family. Service clients are durable workspace configuration and are never aged out here.
  const oauthGrant = await deleteInBatches(db, oauthGrants, oauthGrants.id, lt(oauthGrants.revokedAt, cutoff));
  const oauthClient = await deleteInBatchesByKey(
    db,
    oauthClients,
    oauthClients.clientId,
    and(
      eq(oauthClients.kind, "public"),
      isNull(oauthClients.createdById),
      or(
        lt(oauthClients.revokedAt, cutoff),
        and(isNull(oauthClients.lastUsedAt), lt(oauthClients.createdAt, cutoff)),
        lt(oauthClients.lastUsedAt, cutoff),
      ),
    ),
  );

  const byTable = {
    refresh_token: refresh,
    admin_refresh_token: adminRefresh,
    email_verification_code: emailCode,
    password_reset_token: passwordReset,
    invite_token: invite,
    admin_invite: adminInvite,
    board_invitation: boardInvite,
    oauth_device_code: oauthDeviceCode,
    oauth_authorization_code: oauthAuthorizationCode,
    oauth_token: oauthToken,
    oauth_grant: oauthGrant,
    oauth_client: oauthClient,
    auth_provider_flow: providerFlow,
  };
  const total = Object.values(byTable).reduce((sum, count) => sum + count, 0);
  if (total > 0) {
    log.info({ deletedCount: total, byTable, retentionDays: env.AUTH_TOKEN_RETENTION_DAYS }, "purged terminal auth tokens past retention");
  }
  return total;
}

/**
 * One daily sweep that runs every retention cleanup. Notification cleanup runs before activity cleanup
 * because notifications cascade from activity — pruning notifications first keeps their (shorter)
 * retention window authoritative rather than having them silently vanish with their activity row.
 */
export function startRetentionCleanupScheduler(deps: RetentionCleanupDeps): () => Promise<void> {
  return startSweepScheduler({
    name: "retention-cleanup",
    task: async () => {
      await runNotificationRetentionCleanup(deps);
      await runActivityRetentionCleanup(deps);
      await runAdminAuditRetentionCleanup(deps);
      await runAuthTokenRetentionCleanup(deps);
    },
    nextDelayMs: CLEANUP_INTERVAL_MS,
    log: deps.log,
  }).stop;
}
