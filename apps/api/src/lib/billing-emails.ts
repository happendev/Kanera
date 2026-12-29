import type { Locale } from "@kanera/shared/locales";
import {
  automations,
  boardInvitations,
  boardMembers,
  boards,
  cardRecurrences,
  cards,
  clientMembers,
  clients,
  emailQueue,
  planActions,
  users,
  webhookEndpoints,
  workspaceApiKeys,
  workspaces,
  type BillingEmailQueueData,
  type BillingImpactSummary,
  type BillingUsageSummary,
  type EmailQueueType,
} from "@kanera/shared/schema";
import { and, asc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { db, type Tx } from "../db.js";
import { env, type Env } from "../env.js";
import type { BillingEmailParams } from "./email-templates/index.js";
import { formatDate } from "./i18n/format.js";
import { serverMessages } from "./i18n/messages/index.js";
import { recipientLocale } from "./i18n/request-locale.js";
import { canAddPaidSeat, isPaidTier } from "./entitlements.js";
import type { Mailer } from "./mailer.js";
import { getFreePlanLimits } from "./tier-limits.js";
import { pendingGuestInviteCondition } from "./pending-guest-invites.js";

type BillingEmailKind =
  | "pro_trial_started"
  | "pro_trial_warning"
  | "downgraded_to_free"
  | "upgraded_to_pro"
  | "welcome_to_pro"
  | "billing_changed"
  | "billing_renewed"
  | "billing_payment_failed"
  | "billing_payment_recovered"
  | "seat_billed"
  | "seat_capacity_reduced"
  | "pro_cancellation_scheduled"
  | "pro_cancellation_reversed"
  | "pro_cancelled";

type BillingEmailEnv = Pick<
  Env,
  | "KANERA_DEPLOYMENT_MODE"
  | "WEB_ORIGIN"
  | "HOSTED_FREE_MAX_BOARDS"
  | "HOSTED_FREE_MAX_ORG_MEMBERS"
  | "HOSTED_FREE_MAX_ENABLED_AUTOMATIONS"
  | "HOSTED_FREE_MAX_AUTOMATION_EXECUTIONS_MONTHLY"
  | "HOSTED_FREE_MAX_REPEATING_CARDS"
  | "HOSTED_FREE_API_RATE_LIMIT_PER_SECOND"
  | "HOSTED_FREE_API_RATE_LIMIT_PER_MINUTE"
>;

export type BillingEmailContext = {
  clientId: string;
  kind: BillingEmailKind;
  daysRemaining?: number | null;
  trialEndsAt?: Date | null;
  impact?: BillingImpactSummary | null;
  /** An extra summary line, written per recipient in their language. */
  billingSummary?: ((locale: Locale) => string) | null;
  billingInterval?: "monthly" | "annual" | null;
  purchasedSeatCount?: number | null;
  previousPurchasedSeatCount?: number | null;
  periodEnd?: Date | null;
  seatKind?: "member" | "guest" | null;
  billedUserEmail?: string | null;
  billedUserName?: string | null;
  activeSeatCount?: number | null;
  usage?: BillingUsageSummary | null;
  dedupeKey?: string | null;
};

export type SeatCapacityEmailContext = {
  clientId: string;
  previousSeatLimit: number;
  seatLimit: number;
  dedupeKey: string;
};

// Sent when an admin changes purchased capacity. The pre-purchased pool model has no per-assignment
// charge, so these messages describe the explicit pool change, not a specific member or guest.
export async function sendHostedSeatCapacityEmail(
  mailer: Mailer,
  context: SeatCapacityEmailContext,
  options: { log?: FastifyBaseLogger; tx?: Tx; config?: BillingEmailEnv } = {},
): Promise<number> {
  const config = options.config ?? env;
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted") return 0;
  const database = options.tx ?? db;
  const [client] = await database
    .select({
      billingStatus: clients.billingStatus,
      stripeSubscriptionItemId: clients.stripeSubscriptionItemId,
    })
    .from(clients)
    .where(eq(clients.id, context.clientId))
    .limit(1);
  const increased = context.seatLimit > context.previousSeatLimit;
  if (!client?.stripeSubscriptionItemId || (increased ? !canAddPaidSeat(client.billingStatus) : !isPaidTier(client.billingStatus))) return 0;
  return sendHostedBillingEmail(mailer, {
    clientId: context.clientId,
    kind: increased ? "seat_billed" : "seat_capacity_reduced",
    activeSeatCount: context.seatLimit,
    purchasedSeatCount: context.seatLimit,
    previousPurchasedSeatCount: context.previousSeatLimit,
    billingSummary: increased ? (locale) => serverMessages(locale).email.billing.seatPurchase.capacityAvailable : null,
    dedupeKey: context.dedupeKey,
    impact: null,
  }, options);
}

export async function sendHostedBillingEmail(
  mailer: Mailer,
  context: BillingEmailContext,
  options: { log?: FastifyBaseLogger; tx?: Tx; config?: BillingEmailEnv } = {},
): Promise<number> {
  const config = options.config ?? env;
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted") return 0;
  const database = options.tx ?? db;

  const [client] = await database
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(eq(clients.id, context.clientId))
    .limit(1);
  if (!client) return 0;

  const recipients = await database
    .select({ email: users.email, displayName: users.displayName, locale: users.locale })
    .from(clientMembers)
    .innerJoin(users, eq(users.id, clientMembers.userId))
    .where(and(
      eq(clientMembers.clientId, context.clientId),
      inArray(clientMembers.clientRole, ["owner", "admin"]),
      isNull(clientMembers.suspendedAt),
      isNull(clientMembers.removedAt),
      isNull(users.deletedAt),
    ));
  if (recipients.length === 0) return 0;

  const impact = context.impact === undefined ? await previewDowngradeImpact(context.clientId, database, config) : context.impact;
  // Everything except wording and dates is shared; those follow each recipient's language below.
  const paramsBase: Omit<BillingEmailQueueData, "displayName" | "trialEndsAtLabel" | "periodEndLabel" | "billingSummary"> = {
    clientId: context.clientId,
    dedupeKey: context.dedupeKey ?? null,
    orgName: client.name,
    settingsUrl: `${config.WEB_ORIGIN}/settings/account-plan`,
    daysRemaining: context.daysRemaining ?? null,
    impact: impact ?? null,
    limits: getFreePlanLimits(config),
    billingInterval: context.billingInterval ?? null,
    purchasedSeatCount: context.purchasedSeatCount ?? null,
    previousPurchasedSeatCount: context.previousPurchasedSeatCount ?? null,
    seatKind: context.seatKind ?? null,
    billedUserEmail: context.billedUserEmail ?? null,
    billedUserName: context.billedUserName ?? null,
    activeSeatCount: context.activeSeatCount ?? null,
    usage: context.usage ?? null,
  };

  let sent = 0;
  for (const recipient of recipients) {
    if (context.dedupeKey && await hasBillingEmail(recipient.email, context.kind, context.clientId, context.dedupeKey, database)) {
      continue;
    }
    const locale = recipientLocale(recipient.locale);
    const params: BillingEmailParams = {
      ...paramsBase,
      locale,
      displayName: recipient.displayName,
      trialEndsAtLabel: context.trialEndsAt ? billingDate(locale, context.trialEndsAt) : null,
      periodEndLabel: context.periodEnd ? billingDate(locale, context.periodEnd) : null,
      billingSummary: context.billingSummary?.(locale) ?? null,
    };
    await sendByKind(mailer, context.kind, recipient.email, params);
    sent += 1;
  }
  if (sent > 0) options.log?.info({ clientId: context.clientId, kind: context.kind, sent }, "queued hosted billing emails");
  return sent;
}

export async function previewDowngradeImpact(
  clientId: string,
  database: Tx = db,
  config: BillingEmailEnv = env,
): Promise<BillingImpactSummary> {
  const impact = emptyImpact();

  const enabledAutomations = await database
    .select({ id: automations.id })
    .from(automations)
    .innerJoin(workspaces, eq(workspaces.id, automations.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), eq(automations.enabled, true)))
    .orderBy(asc(automations.createdAt));
  impact.automationsDisabled = Math.max(0, enabledAutomations.length - config.HOSTED_FREE_MAX_ENABLED_AUTOMATIONS);

  const enabledWebhooks = await database
    .select({ id: webhookEndpoints.id })
    .from(webhookEndpoints)
    .innerJoin(workspaces, eq(workspaces.id, webhookEndpoints.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), eq(webhookEndpoints.enabled, true)));
  impact.webhooksDisabled = enabledWebhooks.length;

  // Only workspace keys (which also back unattended agent connections) are revoked on downgrade;
  // personal keys stay usable on Free under fair-use limits. Must match plan-conversion.ts.
  const activeWorkspaceApiKeys = await database
    .select({ id: workspaceApiKeys.id })
    .from(workspaceApiKeys)
    .innerJoin(workspaces, eq(workspaces.id, workspaceApiKeys.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), isNull(workspaceApiKeys.revokedAt)));
  impact.apiKeysRevoked = activeWorkspaceApiKeys.length;

  const guestMembers = await database
    .selectDistinct({ userId: boardMembers.userId })
    .from(boardMembers)
    .innerJoin(boards, eq(boards.id, boardMembers.boardId))
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .innerJoin(users, eq(users.id, boardMembers.userId))
    .where(and(
      eq(workspaces.clientId, clientId),
      notExists(database.select({ userId: clientMembers.userId }).from(clientMembers).where(and(
        eq(clientMembers.clientId, clientId),
        eq(clientMembers.userId, users.id),
      ))),
    ));
  // The email reports people affected, not board-membership rows: one guest can lose access to many
  // boards during the same downgrade and must still appear as one guest in the summary.
  impact.guestMembersRemoved = guestMembers.length;

  const pendingInvites = await database
    .select({ id: boardInvitations.id })
    .from(boardInvitations)
    .innerJoin(boards, eq(boards.id, boardInvitations.boardId))
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(pendingGuestInviteCondition(clientId));
  impact.guestInvitesRevoked = pendingInvites.length;

  // Workspaces are unlimited on Free; only boards are capped, and that cap is org-wide.
  const liveBoards = await database
    .select({ id: boards.id })
    .from(boards)
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), isNull(workspaces.archivedAt), isNull(boards.archivedAt)))
    .orderBy(asc(boards.createdAt));
  impact.boardsArchived += Math.max(0, liveBoards.length - config.HOSTED_FREE_MAX_BOARDS);

  // Counted without the boards about to be archived: their cards free up places under the cap.
  const archivingBoards = new Set(liveBoards.slice(config.HOSTED_FREE_MAX_BOARDS).map((board) => board.id));
  const repeating = await database
    .select({ boardId: cards.boardId })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), isNull(cardRecurrences.stoppedReason), isNull(boards.archivedAt)));
  impact.repeatingCardsStopped = Math.max(0, repeating.filter((card) => !archivingBoards.has(card.boardId)).length - config.HOSTED_FREE_MAX_REPEATING_CARDS);

  const members = await database
    .select({ id: clientMembers.userId, role: clientMembers.clientRole, createdAt: clientMembers.addedAt })
    .from(clientMembers)
    .where(and(eq(clientMembers.clientId, clientId), isNull(clientMembers.suspendedAt), isNull(clientMembers.removedAt)))
    .orderBy(asc(clientMembers.addedAt));
  const owners = members.filter((m) => m.role === "owner");
  const protectedOwnerId = owners[0]?.id ?? null;
  const candidates = members.filter((m) => m.id !== protectedOwnerId);
  impact.usersSuspended = Math.max(0, candidates.length - Math.max(0, config.HOSTED_FREE_MAX_ORG_MEMBERS - (protectedOwnerId ? 1 : 0)));

  return impact;
}

export async function impactFromPlanActions(clientId: string, database: Tx = db): Promise<BillingImpactSummary> {
  const actions = await database.select({ kind: planActions.kind, payload: planActions.payload }).from(planActions).where(eq(planActions.clientId, clientId));
  const impact = emptyImpact();
  const removedGuestIds = new Set<string>();
  for (const action of actions) {
    if (action.kind === "board_archived") impact.boardsArchived += 1;
    else if (action.kind === "user_suspended") impact.usersSuspended += 1;
    else if (action.kind === "automation_disabled") impact.automationsDisabled += 1;
    else if (action.kind === "webhook_disabled") impact.webhooksDisabled += 1;
    else if (action.kind === "api_key_revoked") impact.apiKeysRevoked += 1;
    else if (action.kind === "guest_member_removed") removedGuestIds.add((action.payload as { userId: string }).userId);
    else if (action.kind === "guest_invitation_revoked") impact.guestInvitesRevoked += 1;
  }
  // A plan action is stored per board so access can be restored precisely, while the customer-facing
  // impact summary counts each affected guest only once.
  impact.guestMembersRemoved = removedGuestIds.size;
  // A repeating card has no plan action: its series records that the plan stopped it. An archived
  // card is left out, because it starts again when it is restored rather than on upgrade.
  const [stopped] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), eq(cardRecurrences.stoppedReason, "plan"), isNull(cards.archivedAt)));
  impact.repeatingCardsStopped = stopped?.count ?? 0;
  return impact;
}

function sendByKind(mailer: Mailer, kind: BillingEmailKind, to: string, params: BillingEmailParams) {
  switch (kind) {
    case "pro_trial_started":
      return mailer.sendProTrialStarted(to, params);
    case "pro_trial_warning":
      return mailer.sendProTrialWarning(to, params);
    case "downgraded_to_free":
      return mailer.sendDowngradedToFree(to, params);
    case "upgraded_to_pro":
      return mailer.sendUpgradedToPro(to, params);
    case "welcome_to_pro":
      return mailer.sendWelcomeToPro(to, params);
    case "billing_changed":
      return mailer.sendBillingChanged(to, params);
    case "billing_renewed":
      return mailer.sendBillingRenewed(to, params);
    case "billing_payment_failed":
      return mailer.sendBillingPaymentFailed(to, params);
    case "billing_payment_recovered":
      return mailer.sendBillingPaymentRecovered(to, params);
    case "seat_billed":
      return mailer.sendSeatBilled(to, params);
    case "seat_capacity_reduced":
      return mailer.sendSeatCapacityReduced(to, params);
    case "pro_cancellation_scheduled":
      return mailer.sendProCancellationScheduled(to, params);
    case "pro_cancellation_reversed":
      return mailer.sendProCancellationReversed(to, params);
    case "pro_cancelled":
      return mailer.sendProCancelled(to, params);
  }
}

async function hasBillingEmail(toEmail: string, type: EmailQueueType, clientId: string, dedupeKey: string, database: Tx): Promise<boolean> {
  const [existing] = await database
    .select({ id: emailQueue.id })
    .from(emailQueue)
    .where(and(
      eq(emailQueue.toEmail, toEmail),
      eq(emailQueue.type, type),
      sql`${emailQueue.data}->>'clientId' = ${clientId}`,
      sql`${emailQueue.data}->>'dedupeKey' = ${dedupeKey}`,
    ))
    .limit(1);
  return existing !== undefined;
}

function emptyImpact(): BillingImpactSummary {
  return {
    boardsArchived: 0,
    usersSuspended: 0,
    automationsDisabled: 0,
    repeatingCardsStopped: 0,
    webhooksDisabled: 0,
    apiKeysRevoked: 0,
    guestMembersRemoved: 0,
    guestInvitesRevoked: 0,
  };
}

function billingDate(locale: Locale, date: Date): string {
  return formatDate(locale, date, { dateStyle: "medium" });
}

/**
 * Structural "what you built" counts for the trial-warning email: live boards, cards on them, and
 * active members. Counts only, so the summary never quotes or interprets board content.
 */
export async function trialUsageSummary(clientId: string, database: Tx = db): Promise<BillingUsageSummary> {
  const result = await database.execute<BillingUsageSummary>(sql`
    select
      (
        select count(*)::int from ${boards} inner join ${workspaces} on ${workspaces.id} = ${boards.workspaceId}
        where ${workspaces.clientId} = ${clientId} and ${boards.archivedAt} is null and ${workspaces.archivedAt} is null
      ) as boards,
      (
        select count(*)::int from ${cards}
        inner join ${boards} on ${boards.id} = ${cards.boardId}
        inner join ${workspaces} on ${workspaces.id} = ${boards.workspaceId}
        where ${workspaces.clientId} = ${clientId} and ${boards.archivedAt} is null and ${workspaces.archivedAt} is null
      ) as cards,
      (
        select count(*)::int from ${clientMembers}
        where ${clientMembers.clientId} = ${clientId} and ${clientMembers.removedAt} is null and ${clientMembers.suspendedAt} is null
      ) as members
  `);
  const row = result.rows[0];
  return { boards: row?.boards ?? 0, cards: row?.cards ?? 0, members: row?.members ?? 0 };
}
