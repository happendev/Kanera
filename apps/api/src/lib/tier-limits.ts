import type { Entitlements, PlanUsageMeter, PlanUsageResponse } from "@kanera/shared/dto";
import { automationMonthlyUsage, automations, boards, cardRecurrences, cards, clientGuestSeats, clientMembers, clients, users, workspaces, type ClientBillingStatus, type ClientPlan } from "@kanera/shared/schema";
import { and, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { db, type Tx } from "../db.js";
import { env, type Env } from "../env.js";
import { AppError } from "./errors.js";
import { hasPaidPlanEntitlement } from "./entitlements.js";

type TierLimitEnv = Pick<
  Env,
  | "KANERA_DEPLOYMENT_MODE"
  | "HOSTED_FREE_MAX_BOARDS"
  | "HOSTED_FREE_MAX_ORG_MEMBERS"
  | "HOSTED_FREE_MAX_ENABLED_AUTOMATIONS"
  | "HOSTED_FREE_MAX_AUTOMATION_EXECUTIONS_MONTHLY"
  | "HOSTED_FREE_MAX_REPEATING_CARDS"
  | "HOSTED_FREE_API_RATE_LIMIT_PER_SECOND"
  | "HOSTED_FREE_API_RATE_LIMIT_PER_MINUTE"
  | "PUBLIC_API_KEY_RATE_LIMIT_PER_SECOND"
  | "PUBLIC_API_KEY_RATE_LIMIT_PER_MINUTE"
>;

export type FreePlanLimits = {
  maxBoards: number;
  maxOrgMembers: number;
  maxEnabledAutomations: number;
  maxAutomationExecutionsPerMonth: number;
  maxRepeatingCards: number;
  apiRequestsPerSecond: number;
  apiRequestsPerMinute: number;
};

type FreePlanLimitEnv = Omit<TierLimitEnv, "KANERA_DEPLOYMENT_MODE" | "PUBLIC_API_KEY_RATE_LIMIT_PER_SECOND" | "PUBLIC_API_KEY_RATE_LIMIT_PER_MINUTE">;

export function getFreePlanLimits(config: FreePlanLimitEnv = env): FreePlanLimits {
  return {
    maxBoards: config.HOSTED_FREE_MAX_BOARDS,
    maxOrgMembers: config.HOSTED_FREE_MAX_ORG_MEMBERS,
    maxEnabledAutomations: config.HOSTED_FREE_MAX_ENABLED_AUTOMATIONS,
    maxAutomationExecutionsPerMonth: config.HOSTED_FREE_MAX_AUTOMATION_EXECUTIONS_MONTHLY,
    maxRepeatingCards: config.HOSTED_FREE_MAX_REPEATING_CARDS,
    apiRequestsPerSecond: config.HOSTED_FREE_API_RATE_LIMIT_PER_SECOND,
    apiRequestsPerMinute: config.HOSTED_FREE_API_RATE_LIMIT_PER_MINUTE,
  };
}

// Thrown when a hosted free-tier org exceeds a product cap. The `details` carry a machine-readable
// shape (limit name, current usage, max, upgradePlan) so the web app and a future upgrade flow can
// react without parsing the message string.
function planLimitError(limit: string, current: number, max: number): AppError {
  return new AppError(403, "PLAN_LIMIT", `Your plan's ${limit} limit has been reached. Upgrade to add more.`, {
    limit,
    current,
    max,
    upgradePlan: "paid",
  });
}

async function planStateFor(clientId: string, tx: Tx = db): Promise<{ plan: ClientPlan; billingStatus: ClientBillingStatus } | null> {
  const [row] = await tx
    .select({ plan: clients.plan, billingStatus: clients.billingStatus })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  return row ?? null;
}

// Returns true when free-tier caps do not apply: self-hosted always, and hosted trial/paid orgs.
async function isUnlimited(clientId: string, tx: Tx, config: TierLimitEnv): Promise<boolean> {
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted") return true;
  const state = await planStateFor(clientId, tx);
  return hasPaidPlanEntitlement(state?.plan, state?.billingStatus);
}

// Serialize concurrent create operations for a tenant so a count(*) cap check cannot race a
// concurrent insert past the free cap. Taking a FOR UPDATE row lock on the tenant's clients row
// makes same-tenant creates queue; the lock is released when the surrounding transaction commits.
// Only meaningful when the caller runs the assert + insert inside one transaction.
export async function lockTenant(clientId: string, tx: Tx): Promise<void> {
  await tx.execute(sql`select 1 from ${clients} where ${clients.id} = ${clientId} for update`);
}

// The counters below are the single definition of what each cap counts. Enforcement and the plan
// usage meters (getPlanUsage) both read them, so a meter at its limit means the next create fails.

// Workspaces are unlimited on Free, so the board cap is org-wide rather than workspace-local.
// Archived boards free their slot; standalone boards (hidden board workspaces) count like any other.
async function countLiveBoards(clientId: string, tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(boards)
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(and(eq(workspaces.clientId, clientId), isNull(boards.archivedAt)));
  return row?.count ?? 0;
}

// Accepted, active members only; pending invites, suspended members (disabled by a prior downgrade),
// and removed member tombstones do not occupy a slot (mirrors paid-guest-seats).
async function countActiveOrgMembers(clientId: string, tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(clientMembers)
    .where(and(eq(clientMembers.clientId, clientId), isNull(clientMembers.suspendedAt), isNull(clientMembers.removedAt)));
  return row?.count ?? 0;
}

// Guests holding a paid seat draw from the same pool as members on a Pro subscription.
async function countPaidGuestSeats(clientId: string, tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(clientGuestSeats)
    .innerJoin(users, eq(users.id, clientGuestSeats.userId))
    .where(and(eq(clientGuestSeats.clientId, clientId), isNull(users.deletedAt)));
  return row?.count ?? 0;
}

async function countEnabledAutomations(clientId: string, tx: Tx, excludeId?: string): Promise<number> {
  const conditions = [eq(workspaces.clientId, clientId), eq(automations.enabled, true)];
  if (excludeId) conditions.push(ne(automations.id, excludeId));
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(automations)
    .innerJoin(workspaces, eq(workspaces.id, automations.workspaceId))
    .where(and(...conditions));
  return row?.count ?? 0;
}

// Active series on live boards. A stopped series (ended, archived card, over the plan) frees its slot.
async function countRepeatingCards(clientId: string, tx: Tx, excludeCardId?: string): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(cardRecurrences)
    .innerJoin(cards, eq(cards.id, cardRecurrences.currentCardId))
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .where(and(
      eq(workspaces.clientId, clientId),
      isNull(cardRecurrences.stoppedReason),
      isNull(boards.archivedAt),
      excludeCardId ? ne(cards.id, excludeCardId) : undefined,
    ));
  return row?.count ?? 0;
}

// The execution allowance is a UTC calendar month, keyed by its first day.
function automationPeriodStart(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

async function countAutomationExecutions(clientId: string, tx: Tx, now: Date): Promise<number> {
  const [usage] = await tx
    .select({ executionCount: automationMonthlyUsage.executionCount })
    .from(automationMonthlyUsage)
    .where(and(eq(automationMonthlyUsage.clientId, clientId), eq(automationMonthlyUsage.periodStart, automationPeriodStart(now))))
    .limit(1);
  return usage?.executionCount ?? 0;
}

export async function assertBoardLimit(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  await lockTenant(clientId, tx);
  const current = await countLiveBoards(clientId, tx);
  if (current >= config.HOSTED_FREE_MAX_BOARDS) throw planLimitError("boards", current, config.HOSTED_FREE_MAX_BOARDS);
}

export async function assertOrgMemberLimit(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  await lockTenant(clientId, tx);
  const current = await countActiveOrgMembers(clientId, tx);
  if (current >= config.HOSTED_FREE_MAX_ORG_MEMBERS) throw planLimitError("members", current, config.HOSTED_FREE_MAX_ORG_MEMBERS);
}

// Thrown when assigning a member/guest would exceed the org's purchased seat pool. The admin must buy
// more seats first (block-until-buy). Carries the seat pool shape so the web app can route to the buy flow.
function seatLimitError(current: number, max: number): AppError {
  return new AppError(402, "SEAT_LIMIT_REACHED", "All purchased seats are in use. Buy more seats to add this person.", {
    limit: "seats",
    current,
    max,
    upgradePlan: "paid",
  });
}

// Enforces the purchased seat pool on paid subscription orgs: a new member or paid guest seat may only be
// assigned when used seats < seat_limit. Trials are intentionally unlimited until checkout; free tier is
// governed by assertOrgMemberLimit/assertGuestsAllowed, and self-hosted has no pool. Must run inside the
// same locked transaction as the insert so the count check cannot race a concurrent assignment.
export async function assertSeatPoolAvailable(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted") return;
  const state = await planStateFor(clientId, tx);
  if (!hasPaidPlanEntitlement(state?.plan, state?.billingStatus)) return;
  const billingStatus = state!.billingStatus;
  if (billingStatus !== "active" && billingStatus !== "past_due") return;
  await lockTenant(clientId, tx);
  const [seatRow] = await tx.select({ seatLimit: clients.seatLimit }).from(clients).where(eq(clients.id, clientId)).limit(1);
  const seatLimit = seatRow?.seatLimit ?? 1;
  const used = (await countActiveOrgMembers(clientId, tx)) + (await countPaidGuestSeats(clientId, tx));
  if (used >= seatLimit) throw seatLimitError(used, seatLimit);
}

export async function assertEnabledAutomationLimit(
  clientId: string,
  options: { excludeId?: string } = {},
  tx: Tx = db,
  config: TierLimitEnv = env,
): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  await lockTenant(clientId, tx);
  // When toggling an existing automation on, exclude it from the count so re-enabling the only
  // allowed automation does not trip the limit against itself.
  const current = await countEnabledAutomations(clientId, tx, options.excludeId);
  if (current >= config.HOSTED_FREE_MAX_ENABLED_AUTOMATIONS) {
    throw planLimitError("enabled automations", current, config.HOSTED_FREE_MAX_ENABLED_AUTOMATIONS);
  }
}

async function repeatingCardUsage(clientId: string, options: { excludeCardId?: string }, tx: Tx, config: TierLimitEnv): Promise<{ current: number; max: number } | null> {
  if (await isUnlimited(clientId, tx, config)) return null;
  // Callers already hold a workspace's graph lock. The tenant row lock would invert the order used by
  // automations, whose first run of the month references the tenant row while holding that lock.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`repeating_cards:${clientId}`}))`);
  return { current: await countRepeatingCards(clientId, tx, options.excludeCardId), max: config.HOSTED_FREE_MAX_REPEATING_CARDS };
}

export async function assertRepeatingCardLimit(clientId: string, options: { excludeCardId?: string } = {}, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  const usage = await repeatingCardUsage(clientId, options, tx, config);
  if (usage && usage.current >= usage.max) throw planLimitError("repeating cards", usage.current, usage.max);
}

export async function hasRepeatingCardSlot(clientId: string, options: { excludeCardId?: string } = {}, tx: Tx = db, config: TierLimitEnv = env): Promise<boolean> {
  const usage = await repeatingCardUsage(clientId, options, tx, config);
  return !usage || usage.current < usage.max;
}

export async function claimAutomationExecution(
  clientId: string,
  tx: Tx = db,
  now = new Date(),
  config: TierLimitEnv = env,
): Promise<boolean> {
  if (await isUnlimited(clientId, tx, config)) return true;
  const periodStart = automationPeriodStart(now);
  const max = config.HOSTED_FREE_MAX_AUTOMATION_EXECUTIONS_MONTHLY;
  // The conditional upsert is the quota reservation: concurrent triggers can never increment the
  // same organisation/month past the cap. Keeping it in the action transaction means an execution
  // only consumes allowance when its effects (or no-op result) commit.
  const claimed = await tx
    .insert(automationMonthlyUsage)
    .values({ clientId, periodStart, executionCount: 1, updatedAt: now })
    .onConflictDoUpdate({
      target: [automationMonthlyUsage.clientId, automationMonthlyUsage.periodStart],
      set: {
        executionCount: sql`${automationMonthlyUsage.executionCount} + 1`,
        updatedAt: now,
      },
      setWhere: lt(automationMonthlyUsage.executionCount, max),
    })
    .returning({ executionCount: automationMonthlyUsage.executionCount });
  return claimed.length === 1;
}

export async function getAutomationExecutionsRemaining(
  clientId: string,
  tx: Tx = db,
  now = new Date(),
  config: TierLimitEnv = env,
): Promise<number | null> {
  if (await isUnlimited(clientId, tx, config)) return null;
  return Math.max(0, config.HOSTED_FREE_MAX_AUTOMATION_EXECUTIONS_MONTHLY - (await countAutomationExecutions(clientId, tx, now)));
}

export async function shouldEnableSeededAutomations(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<boolean> {
  // Template recipes should all be visible on Free, but enabling an arbitrary subset during setup
  // would make the chosen workflow unpredictable. Seed the complete set disabled instead; an admin
  // can then choose which recipes occupy the available active-rule slots.
  return isUnlimited(clientId, tx, config);
}

export async function assertGuestsAllowed(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  throw new AppError(403, "PLAN_LIMIT", "Guests are not available on your plan. Upgrade to invite guests.", {
    limit: "guests",
    upgradePlan: "paid",
  });
}

// Personal API keys and interactive agent connections act as a present user, so every plan gets
// them (metered by the fair-use limits). Workspace API keys and OAuth service clients run unattended
// on the organisation's behalf; those remain a Pro capability and are revoked on downgrade.
export async function assertServiceAgentsAllowed(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  throw new AppError(403, "PLAN_LIMIT", "Workspace API keys and unattended AI agents are not available on your plan. Upgrade to create them, or use a personal API key or interactive agent connection.", {
    limit: "serviceAgents",
    upgradePlan: "paid",
  });
}

export async function assertWebhooksAllowed(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  throw new AppError(403, "PLAN_LIMIT", "Webhooks are not available on your plan. Upgrade to create webhooks.", {
    limit: "webhooks",
    upgradePlan: "paid",
  });
}

export async function assertCustomTemplatesAllowed(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  throw new AppError(403, "PLAN_LIMIT", "Custom templates are not available on your plan. Upgrade to save and use your own templates.", {
    limit: "customTemplates",
    upgradePlan: "paid",
  });
}

/** Whether an organisation may participate in board syncing. Self-hosted installations remain unrestricted. */
export function hasBoardSyncEntitlement(
  plan: ClientPlan | null | undefined,
  billingStatus: ClientBillingStatus | null | undefined,
  config: Pick<TierLimitEnv, "KANERA_DEPLOYMENT_MODE"> = env,
): boolean {
  return config.KANERA_DEPLOYMENT_MODE !== "hosted" || hasPaidPlanEntitlement(plan, billingStatus);
}

export async function assertBoardSyncAllowed(clientIds: string[], tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted") return;
  const uniqueClientIds = [...new Set(clientIds)];
  const rows = uniqueClientIds.length > 0
    ? await tx.select({ id: clients.id, plan: clients.plan, billingStatus: clients.billingStatus })
      .from(clients)
      .where(inArray(clients.id, uniqueClientIds))
    : [];
  if (rows.length === uniqueClientIds.length && rows.every((row) => hasPaidPlanEntitlement(row.plan, row.billingStatus))) return;
  // Both board owners benefit from and govern a cross-organisation sync. Checking the participating
  // organisations, rather than the creator's home organisation, prevents a paid guest from keeping
  // a Free organisation's board syncing after its trial expires.
  throw new AppError(403, "PLAN_LIMIT", "Board syncing requires Pro in both participating organisations.", {
    limit: "boardSync",
    upgradePlan: "paid",
  });
}

/** Resolve all workspace owners that may currently run board-sync work in one query. */
export async function boardSyncEligibleWorkspaceIds(workspaceIds: string[], tx: Tx = db, config: TierLimitEnv = env): Promise<Set<string>> {
  const uniqueWorkspaceIds = [...new Set(workspaceIds)];
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted") return new Set(uniqueWorkspaceIds);
  if (uniqueWorkspaceIds.length === 0) return new Set();
  const rows = await tx
    .select({ id: workspaces.id, plan: clients.plan, billingStatus: clients.billingStatus })
    .from(workspaces)
    .innerJoin(clients, eq(clients.id, workspaces.clientId))
    .where(inArray(workspaces.id, uniqueWorkspaceIds));
  return new Set(rows.filter((row) => hasPaidPlanEntitlement(row.plan, row.billingStatus)).map((row) => row.id));
}

export async function assertPersonalNotificationChannelsAllowed(clientId: string, tx: Tx = db, config: TierLimitEnv = env): Promise<void> {
  if (await isUnlimited(clientId, tx, config)) return;
  throw new AppError(403, "PLAN_LIMIT", "Additional notification destinations are not available on your plan. Upgrade to configure ntfy, Gotify, or a personal webhook.", {
    limit: "personalNotificationChannels",
    upgradePlan: "paid",
  });
}

// Pure projection of an org's persisted plan state into the entitlement payload the web app consumes.
// Kept here so route enforcement and the surfaced limits share one definition of "free".
export function getEntitlements(
  plan: ClientPlan | null | undefined,
  billingStatus: ClientBillingStatus | null | undefined,
  currentPeriodEnd: Date | null | undefined,
  config: TierLimitEnv = env,
): Entitlements {
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted" || hasPaidPlanEntitlement(plan, billingStatus)) {
    const tier = config.KANERA_DEPLOYMENT_MODE === "hosted" ? (billingStatus === "trialing" ? "trial" : "paid") : "paid";
    return {
      tier,
      billingStatus: billingStatus ?? "none",
      // Only a trialing org has a meaningful end date; paid/self-hosted have none.
      trialEndsAt: tier === "trial" ? (currentPeriodEnd?.toISOString() ?? null) : null,
      limited: false,
      maxBoards: null,
      maxOrgMembers: null,
      maxEnabledAutomations: null,
      maxAutomationExecutionsPerMonth: null,
      maxRepeatingCards: null,
      guestsAllowed: true,
      serviceAgentsAllowed: true,
      apiRequestsPerSecond: config.PUBLIC_API_KEY_RATE_LIMIT_PER_SECOND,
      apiRequestsPerMinute: config.PUBLIC_API_KEY_RATE_LIMIT_PER_MINUTE,
      webhooksAllowed: true,
      boardSyncAllowed: true,
      customTemplatesAllowed: true,
    };
  }
  return {
    tier: "free",
    billingStatus: billingStatus ?? "none",
    trialEndsAt: null,
    limited: true,
    ...getFreePlanLimits(config),
    guestsAllowed: false,
    serviceAgentsAllowed: false,
    webhooksAllowed: false,
    boardSyncAllowed: false,
    customTemplatesAllowed: false,
  };
}

type PlanUsageCounts = {
  boards: number;
  members: number;
  paidGuestSeats: number;
  enabledAutomations: number;
  automationExecutions: number;
  repeatingCards: number;
};

/**
 * Pure projection of an organisation's counts onto its plan's caps for the usage meters. Limits come
 * from getEntitlements (the same Free definition enforcement uses); the seat pool mirrors
 * assertSeatPoolAvailable, which only caps active and past-due subscriptions, never trials.
 */
export function projectPlanUsage(
  entitlements: Pick<Entitlements, "tier" | "maxBoards" | "maxOrgMembers" | "maxEnabledAutomations" | "maxAutomationExecutionsPerMonth" | "maxRepeatingCards">,
  billing: { billingStatus: ClientBillingStatus | null | undefined; seatLimit: number },
  counts: PlanUsageCounts,
  now: Date,
): PlanUsageResponse {
  const nextPeriod = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const executionLimit = entitlements.maxAutomationExecutionsPerMonth;
  // Free counts members only (guests are not available there). Trial and Pro bill per seat, which
  // includes guests holding a paid seat.
  const people: PlanUsageMeter = entitlements.tier === "free"
    ? { key: "members", used: counts.members, limit: entitlements.maxOrgMembers, resetsAt: null }
    : {
      key: "seats",
      used: counts.members + counts.paidGuestSeats,
      limit: entitlements.tier === "paid" && (billing.billingStatus === "active" || billing.billingStatus === "past_due") ? billing.seatLimit : null,
      resetsAt: null,
    };
  return {
    tier: entitlements.tier,
    meters: [
      { key: "boards", used: counts.boards, limit: entitlements.maxBoards, resetsAt: null },
      people,
      { key: "activeAutomations", used: counts.enabledAutomations, limit: entitlements.maxEnabledAutomations, resetsAt: null },
      // claimAutomationExecution only counts while the plan caps executions, so an uncapped plan
      // has no trustworthy number to show.
      executionLimit === null
        ? { key: "automationExecutions", used: null, limit: null, resetsAt: null }
        : { key: "automationExecutions", used: counts.automationExecutions, limit: executionLimit, resetsAt: nextPeriod.toISOString() },
      { key: "repeatingCards", used: counts.repeatingCards, limit: entitlements.maxRepeatingCards, resetsAt: null },
    ],
  };
}

/** Plan usage meters for an organisation. Self-hosted has no plans, so it reports no meters. */
export async function getPlanUsage(clientId: string, tx: Tx = db, now = new Date(), config: TierLimitEnv = env): Promise<PlanUsageResponse> {
  if (config.KANERA_DEPLOYMENT_MODE !== "hosted") return { tier: null, meters: [] };
  const [state] = await tx
    .select({ plan: clients.plan, billingStatus: clients.billingStatus, currentPeriodEnd: clients.currentPeriodEnd, seatLimit: clients.seatLimit })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  const [boardCount, members, paidGuestSeats, enabledAutomations, automationExecutions, repeatingCards] = await Promise.all([
    countLiveBoards(clientId, tx),
    countActiveOrgMembers(clientId, tx),
    countPaidGuestSeats(clientId, tx),
    countEnabledAutomations(clientId, tx),
    countAutomationExecutions(clientId, tx, now),
    countRepeatingCards(clientId, tx),
  ]);
  return projectPlanUsage(
    getEntitlements(state?.plan, state?.billingStatus, state?.currentPeriodEnd, config),
    { billingStatus: state?.billingStatus, seatLimit: state?.seatLimit ?? 1 },
    { boards: boardCount, members, paidGuestSeats, enabledAutomations, automationExecutions, repeatingCards },
    now,
  );
}
