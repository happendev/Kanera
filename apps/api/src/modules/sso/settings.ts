import type { dto } from "@kanera/shared";
import { clients, refreshTokens, ssoConnections, ssoDomains, userSsoIdentities, users, type SsoConnection, type SsoDomain } from "@kanera/shared/schema";
import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import { isUniqueViolation } from "../../auth/create-account.js";
import type { AuthClaims } from "../../auth/plugin.js";
import { domainPublishesToken, ssoTxtRecord } from "../../auth/sso/domains.js";
import { discoverSsoIssuer, ssoCallbackUrl } from "../../auth/sso/oidc.js";
import { ssoAvailableForPlan } from "../../auth/sso/policy.js";
import { db } from "../../db.js";
import { recordActivity } from "../../lib/activity.js";
import { AppError, badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { encryptSecret } from "../../lib/secrets.js";
import { assertSsoIssuerUrlAllowed } from "../../lib/ssrf.js";
import { newOpaqueToken } from "../../lib/tokens.js";

/**
 * SSO settings change how every member signs in, so only an interactive admin session may change
 * them; API keys and agents cannot.
 */
export function assertSsoAdmin(auth: AuthClaims) {
  if (auth.authKind !== "user" || (auth.role !== "owner" && auth.role !== "admin")) throw forbidden();
}

async function assertSsoAvailable(clientId: string) {
  const [client] = await db.select({ plan: clients.plan, billingStatus: clients.billingStatus }).from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!ssoAvailableForPlan(client?.plan, client?.billingStatus)) {
    throw new AppError(403, "PLAN_LIMIT", "Single sign-on is available on Pro. Upgrade to set it up.", { limit: "sso", upgradePlan: "paid" });
  }
}

function toDomainResponse(row: SsoDomain): dto.SsoDomainResponse {
  const txt = ssoTxtRecord(row.domain, row.verificationToken);
  return {
    id: row.id,
    domain: row.domain,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    txtName: txt.name,
    txtValue: txt.value,
  };
}

function toConnectionResponse(row: SsoConnection | undefined): dto.SsoSettingsResponse["connection"] {
  if (!row) return null;
  return {
    issuer: row.issuer,
    clientId: row.oidcClientId,
    tokenAuthMethod: row.tokenAuthMethod,
    enabled: row.enabled,
    autoJoin: row.autoJoin,
    requireSso: row.requireSso,
    lastSignInAt: row.lastSignInAt?.toISOString() ?? null,
  };
}

export async function loadSsoSettings(auth: AuthClaims): Promise<dto.SsoSettingsResponse> {
  const [[client], [connection], domains] = await Promise.all([
    db.select({ plan: clients.plan, billingStatus: clients.billingStatus }).from(clients).where(eq(clients.id, auth.cid)).limit(1),
    db.select().from(ssoConnections).where(eq(ssoConnections.clientId, auth.cid)).limit(1),
    db.select().from(ssoDomains).where(eq(ssoDomains.clientId, auth.cid)).orderBy(asc(ssoDomains.createdAt)),
  ]);
  return {
    available: ssoAvailableForPlan(client?.plan, client?.billingStatus),
    redirectUri: ssoCallbackUrl(),
    connection: toConnectionResponse(connection),
    domains: domains.map(toDomainResponse),
    signedInWithSso: auth.amr === "sso" && !!connection && auth.ssoc === connection.id,
  };
}

export async function saveSsoConnection({ auth, body }: { auth: AuthClaims; body: dto.SsoConnectionBody }) {
  await assertSsoAvailable(auth.cid);
  assertSsoIssuerUrlAllowed(body.issuer);
  const issuer = body.issuer.trim();
  const [current] = await db.select().from(ssoConnections).where(eq(ssoConnections.clientId, auth.cid)).limit(1);
  const tokenAuthMethod = body.tokenAuthMethod === undefined ? current?.tokenAuthMethod ?? null : body.tokenAuthMethod;
  // Compared as URLs, so a bare host re-saved with or without its trailing slash is no change.
  const issuerChanged = !current || new URL(current.issuer).href !== new URL(issuer).href;
  // Subjects belong to the issuer and, at providers with pairwise subjects such as Microsoft Entra
  // ID, to the client registration too. Either changing means stored links no longer name the same
  // people, so the connection is replaced rather than edited.
  const replaced = issuerChanged || body.clientId !== current?.oidcClientId;
  if (replaced && !body.clientSecret) throw badRequest("A client secret is required.");
  const oidcClientSecret = body.clientSecret ? encryptSecret(body.clientSecret) : current!.oidcClientSecret;

  if (body.requireSso && (replaced || !current?.requireSso)) {
    const [verified] = await db.select({ id: ssoDomains.id }).from(ssoDomains)
      .where(and(eq(ssoDomains.clientId, auth.cid), isNotNull(ssoDomains.verifiedAt))).limit(1);
    if (!body.enabled || !verified) throw badRequest("Turn on single sign-on and verify a domain before requiring it.");
    // Owners are exempt, so they can always turn it on. An admin is not exempt: requiring it from a
    // password session would end that admin's own session at the next refresh, so the admin must
    // first prove the IdP works for them by signing in through it. A replaced connection has not
    // signed anyone in yet, so an admin cannot keep the requirement on while replacing it.
    if (auth.role !== "owner" && (replaced || auth.amr !== "sso" || auth.ssoc !== current?.id)) {
      throw forbidden("Sign in with single sign-on before requiring it, so you can't lock yourself out.");
    }
  }

  // Proves the issuer answers before anyone is sent to it. Only on a change: a later outage must not
  // stop an admin from turning settings off.
  if (replaced || body.clientSecret || tokenAuthMethod !== current?.tokenAuthMethod) {
    try {
      await discoverSsoIssuer({ issuer, oidcClientId: body.clientId, oidcClientSecret, tokenAuthMethod });
    } catch (err) {
      if (err instanceof AppError && err.message === "The identity provider does not support this token endpoint authentication method.") throw err;
      throw badRequest("Couldn't reach the identity provider. Check the issuer URL.");
    }
  }

  const values = {
    issuer,
    oidcClientId: body.clientId,
    oidcClientSecret,
    tokenAuthMethod,
    enabled: body.enabled,
    autoJoin: body.autoJoin,
    requireSso: body.requireSso,
    updatedAt: new Date(),
  };
  await db.transaction(async (tx) => {
    if (current && !replaced) {
      await tx.update(ssoConnections).set(values).where(eq(ssoConnections.id, current.id));
    } else {
      // A new issuer or client registration gets a fresh connection ID. Cascades retire links,
      // pending handoffs and refresh families atomically. Signed MFA challenges also refer to the
      // retired ID.
      if (current) await tx.delete(ssoConnections).where(eq(ssoConnections.id, current.id));
      await tx.insert(ssoConnections).values({ clientId: auth.cid, ...values });
    }
    await recordActivity(tx, {
      boardId: null, workspaceId: null, clientId: auth.cid, actorId: auth.sub,
      entityType: "client", entityId: auth.cid, action: "updated",
      payload: { sso: { issuer, enabled: body.enabled, autoJoin: body.autoJoin, requireSso: body.requireSso } },
    });
  });
  return loadSsoSettings(auth);
}

export async function deleteSsoConnection({ auth }: { auth: AuthClaims }) {
  await db.transaction(async (tx) => {
    const removed = await tx.delete(ssoConnections).where(eq(ssoConnections.clientId, auth.cid)).returning({ id: ssoConnections.id });
    if (removed.length === 0) throw notFound("single sign-on is not set up");
    await recordActivity(tx, {
      boardId: null, workspaceId: null, clientId: auth.cid, actorId: auth.sub,
      entityType: "client", entityId: auth.cid, action: "updated",
      payload: { sso: null },
    });
  });
  return loadSsoSettings(auth);
}

/**
 * Clears a member's link to their subject at the IdP, for when the IdP account was recreated and
 * now signs in under a new subject. Links are otherwise immutable, so this is the organisation's
 * explicit decision that the person now holding the address is the same member. Their SSO sessions
 * end with the link; the next sign-in proves the mailbox by emailed code and links the new subject.
 */
export async function resetSsoLink({ auth, body }: { auth: AuthClaims; body: dto.SsoResetLinkBody }) {
  await db.transaction(async (tx) => {
    const [link] = await tx
      .select({ id: userSsoIdentities.id, userId: userSsoIdentities.userId, connectionId: userSsoIdentities.connectionId })
      .from(userSsoIdentities)
      .innerJoin(ssoConnections, eq(ssoConnections.id, userSsoIdentities.connectionId))
      .innerJoin(users, eq(users.id, userSsoIdentities.userId))
      // Scoped to this organisation's own connection: a link to another organisation's IdP is not
      // this admin's to clear.
      .where(and(eq(ssoConnections.clientId, auth.cid), eq(users.email, body.email)))
      .limit(1);
    if (!link) throw notFound("no single sign-on link for that email address");
    await tx.delete(userSsoIdentities).where(eq(userSsoIdentities.id, link.id));
    // Deleted, not revoked: a revoked token presented later reads as token theft and would sign the
    // member out everywhere, and a kept family would work again once the new subject is linked.
    await tx.delete(refreshTokens)
      .where(and(eq(refreshTokens.userId, link.userId), eq(refreshTokens.ssoConnectionId, link.connectionId)));
    await recordActivity(tx, {
      boardId: null, workspaceId: null, clientId: auth.cid, actorId: auth.sub,
      entityType: "client", entityId: auth.cid, action: "updated",
      payload: { ssoLinkReset: link.userId },
    });
  });
  return loadSsoSettings(auth);
}

export async function addSsoDomain({ auth, body }: { auth: AuthClaims; body: dto.SsoDomainBody }) {
  await assertSsoAvailable(auth.cid);
  // Generous for real organisations; stops a script from filling the table.
  if (await db.$count(ssoDomains, eq(ssoDomains.clientId, auth.cid)) >= 50) throw badRequest("An organisation can add up to 50 domains.");
  await db.transaction(async (tx) => {
    const inserted = await tx.insert(ssoDomains)
      .values({ clientId: auth.cid, domain: body.domain, verificationToken: newOpaqueToken(24).raw })
      .onConflictDoNothing()
      .returning({ id: ssoDomains.id });
    if (inserted.length === 0) throw conflict("This domain has already been added.");
    await recordActivity(tx, {
      boardId: null, workspaceId: null, clientId: auth.cid, actorId: auth.sub,
      entityType: "client", entityId: auth.cid, action: "updated",
      payload: { ssoDomainAdded: body.domain },
    });
  });
  return loadSsoSettings(auth);
}

export async function verifySsoDomain({ auth, domainId }: { auth: AuthClaims; domainId: string }) {
  await assertSsoAvailable(auth.cid);
  const [row] = await db.select().from(ssoDomains).where(and(eq(ssoDomains.id, domainId), eq(ssoDomains.clientId, auth.cid))).limit(1);
  if (!row) throw notFound("domain not found");
  if (row.verifiedAt) return loadSsoSettings(auth);
  const [taken] = await db.select({ id: ssoDomains.id }).from(ssoDomains)
    .where(and(eq(ssoDomains.domain, row.domain), isNotNull(ssoDomains.verifiedAt), ne(ssoDomains.clientId, auth.cid))).limit(1);
  if (taken) throw conflict("Another organisation has already verified this domain.");
  const published = await domainPublishesToken(row.domain, row.verificationToken);
  await db.update(ssoDomains).set({ lastCheckedAt: new Date() }).where(eq(ssoDomains.id, row.id));
  if (!published) throw badRequest("The verification record wasn't found yet. DNS changes can take a while to appear.");
  try {
    await db.transaction(async (tx) => {
      await tx.update(ssoDomains).set({ verifiedAt: new Date() }).where(eq(ssoDomains.id, row.id));
      await recordActivity(tx, {
        boardId: null, workspaceId: null, clientId: auth.cid, actorId: auth.sub,
        entityType: "client", entityId: auth.cid, action: "updated",
        payload: { ssoDomainVerified: row.domain },
      });
    });
  } catch (err) {
    // The partial unique index is the race boundary between two organisations verifying at once.
    if (isUniqueViolation(err)) {
      throw conflict("Another organisation has already verified this domain.");
    }
    throw err;
  }
  return loadSsoSettings(auth);
}

export async function removeSsoDomain({ auth, domainId }: { auth: AuthClaims; domainId: string }) {
  await db.transaction(async (tx) => {
    const removed = await tx.delete(ssoDomains)
      .where(and(eq(ssoDomains.id, domainId), eq(ssoDomains.clientId, auth.cid)))
      .returning({ domain: ssoDomains.domain });
    if (removed.length === 0) throw notFound("domain not found");
    await recordActivity(tx, {
      boardId: null, workspaceId: null, clientId: auth.cid, actorId: auth.sub,
      entityType: "client", entityId: auth.cid, action: "updated",
      payload: { ssoDomainRemoved: removed[0]!.domain },
    });
  });
  return loadSsoSettings(auth);
}
