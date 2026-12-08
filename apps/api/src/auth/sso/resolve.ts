import { clients, inviteTokens, refreshTokens, ssoConnections, userSsoIdentities, users, type AuthProviderFlow } from "@kanera/shared/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { db } from "../../db.js";
import { notifyAccountSecurityChange } from "../../lib/account-security-notices.js";
import { AppError } from "../../lib/errors.js";
import type { Mailer } from "../../lib/mailer.js";
import { activeInviteCondition } from "../create-account.js";
import { ProviderFlowError, type FlowResult } from "../providers/flow.js";
import { emitJoinedOrganisationThroughSso, joinOrganisationThroughSso, ssoMembershipOf } from "./join.js";
import type { SsoProfile } from "./oidc.js";
import { isVerifiedDomainOf, ssoAvailableForPlan } from "./policy.js";

export async function loadFlowSsoConnection(connectionId: string | null) {
  if (!connectionId) return null;
  const [row] = await db
    .select({ connection: ssoConnections, orgName: clients.name, plan: clients.plan, billingStatus: clients.billingStatus })
    .from(ssoConnections)
    .innerJoin(clients, eq(clients.id, ssoConnections.clientId))
    .where(and(eq(ssoConnections.id, connectionId), isNull(clients.suspendedAt), isNull(clients.deletedAt)))
    .limit(1);
  if (!row || !row.connection.enabled || !ssoAvailableForPlan(row.plan, row.billingStatus)) return null;
  return row;
}

async function inviteIsForOrganisation(inviteToken: string | null, clientId: string): Promise<boolean> {
  if (!inviteToken) return false;
  const [invite] = await db
    .select({ id: inviteTokens.id })
    .from(inviteTokens)
    .where(and(activeInviteCondition(inviteToken), eq(inviteTokens.clientId, clientId)))
    .limit(1);
  return !!invite;
}

/**
 * Decides who an organisation IdP sign-in is. Trust rules:
 * - The IdP is chosen by an organisation admin, so its email claim is trusted only inside a domain
 *   that organisation verified; anything else is refused rather than linked or created.
 * - A first link to an account that already exists always needs the emailed code, whatever the IdP
 *   says about the address: the IdP is the organisation admin's, and that account may also belong
 *   to other organisations. A brand-new account has nothing to take over, so there the IdP's
 *   verified claim is enough.
 * - Once linked, a subject is immutable, including if its former address is reassigned to another
 *   person. Only an organisation admin can clear a link (see resetSsoLink) so the member can link
 *   a recreated IdP account.
 * - Membership: existing members sign in; others join only through automatic membership or an
 *   invitation to this organisation, and are refused otherwise.
 */
export async function resolveSsoSignIn({ flow, profile, mailboxProven = false, mailer, log }: {
  flow: AuthProviderFlow;
  profile: SsoProfile;
  /** The person has just entered the code emailed to `profile.email` for this attempt. */
  mailboxProven?: boolean;
  mailer: Mailer;
  log: FastifyBaseLogger;
}): Promise<FlowResult> {
  const sso = await loadFlowSsoConnection(flow.ssoConnectionId);
  if (!sso) throw new ProviderFlowError("sso_unavailable");
  const { connection } = sso;
  const clientId = connection.clientId;
  if (!profile.email) throw new ProviderFlowError("email_missing");
  if (!(await isVerifiedDomainOf(clientId, profile.email))) throw new ProviderFlowError("sso_email_domain");
  const email = profile.email;

  const [linked] = await db
    .select({ userId: userSsoIdentities.userId, deletedAt: users.deletedAt })
    .from(userSsoIdentities)
    .innerJoin(users, eq(users.id, userSsoIdentities.userId))
    .where(and(eq(userSsoIdentities.connectionId, connection.id), eq(userSsoIdentities.subject, profile.subject)))
    .limit(1);

  const [existing] = linked ? [] : await db.select({ id: users.id, deletedAt: users.deletedAt })
    .from(users).where(eq(users.email, email)).limit(1);
  if (linked?.deletedAt || existing?.deletedAt) throw new ProviderFlowError("account_unavailable");
  const userId = linked?.userId ?? existing?.id ?? null;
  const invited = await inviteIsForOrganisation(flow.inviteToken, clientId);
  const membership = userId ? await ssoMembershipOf(clientId, userId) : "none";
  if (membership === "suspended" || (membership === "none" && !connection.autoJoin && !invited)) {
    throw new ProviderFlowError("sso_not_member");
  }
  // Checked before any code is emailed, so nobody is asked for a code that cannot work.
  if (existing && await hasOtherSsoIdentity(connection.id, existing.id)) throw new ProviderFlowError("sso_identity_changed");
  if (!linked && !mailboxProven && (existing || !profile.emailVerified)) {
    return { step: "email_code", userId, profile: { ...profile, email } };
  }
  if (linked) {
    await db.update(userSsoIdentities).set({ email, lastUsedAt: new Date() })
      .where(and(eq(userSsoIdentities.connectionId, connection.id), eq(userSsoIdentities.subject, profile.subject)));
  } else if (existing) {
    const inserted = await db.transaction(async (tx) => {
      // Lock the matched address across the link and the verification update.
      const [owner] = await tx.select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt }).from(users)
        .where(and(eq(users.id, existing.id), eq(users.email, email), isNull(users.deletedAt))).for("update");
      if (!owner) throw new ProviderFlowError("account_unavailable");
      const [identity] = await tx.insert(userSsoIdentities)
        .values({ userId: owner.id, connectionId: connection.id, subject: profile.subject, email, lastUsedAt: new Date() })
        .onConflictDoNothing().returning({ id: userSsoIdentities.id });
      if (!identity) {
        const [same] = await tx.select({ id: userSsoIdentities.id }).from(userSsoIdentities)
          .where(and(eq(userSsoIdentities.connectionId, connection.id), eq(userSsoIdentities.subject, profile.subject), eq(userSsoIdentities.userId, owner.id)));
        if (!same) throw new ProviderFlowError("sso_identity_changed");
        return false;
      }
      if (!owner.emailVerifiedAt) {
        // Nobody had proven this mailbox until now, so whoever chose the password or holds a session
        // may not be the address's owner (an account registered ahead of the real person). Keep the
        // account, drop those ways in; the owner can set a new password by email.
        await tx.update(users).set({ emailVerifiedAt: new Date(), passwordHash: null, updatedAt: new Date() }).where(eq(users.id, owner.id));
        await tx.update(refreshTokens).set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.userId, owner.id), isNull(refreshTokens.revokedAt)));
      }
      return true;
    });
    if (inserted) await notifyAccountSecurityChange(mailer, { userId: existing.id, event: "sign_in_method_added", provider: "sso", ssoOrganisation: sso.orgName, log });
  }
  if (!userId) {
    await markSignedIn(connection.id);
    return { step: "signup", profile: { subject: profile.subject, email, emailVerified: true, displayName: profile.displayName }, sso: { clientId, connectionId: connection.id } };
  }

  // A valid invitation applies its own role and grants when the browser returns to accept it.
  if (membership === "none" && !invited) {
    try {
      await emitJoinedOrganisationThroughSso(await joinOrganisationThroughSso({ clientId, userId }));
    } catch (err) {
      if (err instanceof AppError && (err.code === "SEAT_LIMIT_REACHED" || err.code === "PLAN_LIMIT")) throw new ProviderFlowError("sso_no_seat");
      throw err;
    }
  }
  await markSignedIn(connection.id);
  return { step: "sign_in", userId, ssoClientId: clientId };
}

async function hasOtherSsoIdentity(connectionId: string, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: userSsoIdentities.id }).from(userSsoIdentities)
    .where(and(eq(userSsoIdentities.connectionId, connectionId), eq(userSsoIdentities.userId, userId))).limit(1);
  return !!row;
}

async function markSignedIn(connectionId: string) {
  await db.update(ssoConnections).set({ lastSignInAt: sql`now()` }).where(eq(ssoConnections.id, connectionId));
}
