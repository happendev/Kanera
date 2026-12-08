import { clientMembers, clients, ssoConnections, ssoDomains, userSsoIdentities, users, type AuthMethod, type ClientBillingStatus, type ClientPlan, type ClientRole } from "@kanera/shared/schema";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { hasPaidPlanEntitlement } from "../../lib/entitlements.js";
import { AppError, forbidden, unauthorized } from "../../lib/errors.js";
import { emailDomain } from "./domains.js";

/**
 * Organisation SSO is a Pro feature on hosted and unrestricted when self-hosted. Trials count as Pro.
 * When an organisation loses Pro its settings are kept but sign-in and enforcement stop, so a lapsed
 * subscription can never lock members out behind an IdP they can no longer use.
 */
export function ssoAvailableForPlan(plan: ClientPlan | null | undefined, billingStatus: ClientBillingStatus | null | undefined): boolean {
  return env.KANERA_DEPLOYMENT_MODE !== "hosted" || hasPaidPlanEntitlement(plan, billingStatus);
}

/** The enabled connection that owns an address's verified domain, if any. */
export async function findSsoConnectionForEmail(email: string, database: Pick<typeof db, "select"> = db) {
  const domain = emailDomain(email);
  if (!domain) return null;
  const [row] = await database
    .select({ connection: ssoConnections, orgName: clients.name, plan: clients.plan, billingStatus: clients.billingStatus })
    .from(ssoDomains)
    .innerJoin(ssoConnections, eq(ssoConnections.clientId, ssoDomains.clientId))
    .innerJoin(clients, eq(clients.id, ssoDomains.clientId))
    .where(and(
      eq(ssoDomains.domain, domain),
      isNotNull(ssoDomains.verifiedAt),
      eq(ssoConnections.enabled, true),
      isNull(clients.suspendedAt),
      isNull(clients.deletedAt),
    ))
    .limit(1);
  if (!row || !ssoAvailableForPlan(row.plan, row.billingStatus)) return null;
  return row;
}

/** Whether `email` falls under one of the organisation's verified domains. */
export async function isVerifiedDomainOf(clientId: string, email: string): Promise<boolean> {
  const domain = emailDomain(email);
  if (!domain) return false;
  const [row] = await db
    .select({ id: ssoDomains.id })
    .from(ssoDomains)
    .where(and(eq(ssoDomains.clientId, clientId), eq(ssoDomains.domain, domain), isNotNull(ssoDomains.verifiedAt)))
    .limit(1);
  return !!row;
}

/**
 * Whether any organisation on this deployment can currently be signed in to with SSO, under the
 * same conditions findSsoConnectionForEmail applies, so the sign-in page never offers a button
 * that cannot work for anyone.
 */
export async function anySsoConnectionEnabled(): Promise<boolean> {
  // Distinct plan states, not one row per organisation: the plan gate is evaluated in code.
  const rows = await db
    .selectDistinct({ plan: clients.plan, billingStatus: clients.billingStatus })
    .from(ssoConnections)
    .innerJoin(clients, eq(clients.id, ssoConnections.clientId))
    .where(and(
      eq(ssoConnections.enabled, true),
      isNull(clients.suspendedAt),
      isNull(clients.deletedAt),
      sql`exists (
        select 1 from ${ssoDomains}
        where ${ssoDomains.clientId} = ${ssoConnections.clientId} and ${ssoDomains.verifiedAt} is not null
      )`,
    ));
  return rows.some((row) => ssoAvailableForPlan(row.plan, row.billingStatus));
}

/**
 * Product rule (Require SSO): an organisation that turns it on can only be used through its own IdP
 * by members whose account email is in one of its verified domains. Exempt, so nobody is locked out:
 * owners (the break-glass if the IdP breaks), members on other domains (contractors the IdP cannot
 * sign in), and board guests (not members). Any other sign-in method, including Google/Microsoft
 * sign-in or a session from another organisation's IdP, does not satisfy it.
 */
async function ssoRequiredFor(userId: string, active: { clientId: string; role: ClientRole }): Promise<boolean> {
  if (active.role === "owner") return false;
  const [row] = await db
    .select({ plan: clients.plan, billingStatus: clients.billingStatus, email: users.email })
    .from(ssoConnections)
    .innerJoin(clients, eq(clients.id, ssoConnections.clientId))
    .innerJoin(users, eq(users.id, userId))
    .where(and(
      eq(ssoConnections.clientId, active.clientId),
      eq(ssoConnections.enabled, true),
      eq(ssoConnections.requireSso, true),
      sql`exists (
        select 1 from ${ssoDomains}
        where ${ssoDomains.clientId} = ${active.clientId}
          and ${ssoDomains.verifiedAt} is not null
          and ${ssoDomains.domain} = lower(split_part(${users.email}, '@', 2))
      )`,
    ))
    .limit(1);
  return !!row && ssoAvailableForPlan(row.plan, row.billingStatus);
}

/**
 * How long a member can keep using Kanera on the strength of one sign-in at their organisation's
 * IdP. Kanera hears nothing when the IdP removes someone, so without a limit a refreshing browser
 * would keep a removed person signed in forever. Any device's sign-in renews it for all of them.
 */
const SSO_SESSION_MAX_AGE_MS = 7 * 86_400_000;

/**
 * The organisation an SSO session is trusted for; null for other sign-in methods. Resolved from
 * the immutable connection on every issue, refresh, organisation switch and MFA handoff, and
 * refused once the connection is off, the member's link is gone (an admin reset it) or the member
 * last signed in at the IdP too long ago.
 */
export async function sessionSsoOrganisation(userId: string, method: AuthMethod | undefined, connectionId?: string | null) {
  if (method !== "sso") return null;
  if (!connectionId) throw unauthorized();
  const [row] = await db
    .select({ clientId: ssoConnections.clientId, lastUsedAt: userSsoIdentities.lastUsedAt })
    .from(ssoConnections)
    .innerJoin(userSsoIdentities, and(eq(userSsoIdentities.connectionId, ssoConnections.id), eq(userSsoIdentities.userId, userId)))
    .where(and(eq(ssoConnections.id, connectionId), eq(ssoConnections.enabled, true)))
    .limit(1);
  if (!row?.lastUsedAt || row.lastUsedAt.getTime() < Date.now() - SSO_SESSION_MAX_AGE_MS) throw unauthorized();
  return row.clientId;
}

/** Managed membership follows the account across tabs and organisations. A self-service email
 * change must preserve the organisation's ability to authenticate that member. */
export async function assertSsoEmailChangeAllowed(userId: string, previous: string, next: string) {
  if (emailDomain(previous) === emailDomain(next)) return;
  const sso = await findSsoConnectionForEmail(previous);
  if (!sso?.connection.requireSso) return;
  const clientId = sso.connection.clientId;
  const [member] = await db.select({ role: clientMembers.clientRole }).from(clientMembers)
    .where(and(eq(clientMembers.clientId, clientId), eq(clientMembers.userId, userId), isNull(clientMembers.removedAt))).limit(1);
  if (member && member.role !== "owner" && !(await isVerifiedDomainOf(clientId, next))) {
    throw forbidden("Your organisation requires an email address in one of its verified domains.");
  }
}

export function ssoRequiredError(): AppError {
  return new AppError(403, "SSO_REQUIRED", "This organisation requires single sign-on. Continue with SSO to sign in.");
}

/** Refuses a session the active organisation's SSO requirement would not have issued. */
export async function assertSsoSatisfied(
  userId: string,
  active: { clientId: string; role: ClientRole },
  authMethod: AuthMethod | undefined,
  ssoClientId: string | null | undefined,
): Promise<void> {
  if (authMethod === "sso" && ssoClientId === active.clientId) return;
  if (await ssoRequiredFor(userId, active)) throw ssoRequiredError();
}
