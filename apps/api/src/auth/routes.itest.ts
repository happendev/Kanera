import "../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMfaChallenge, getMfaCredential, verifyMfaCode } from "./mfa.js";
import sharp from "sharp";
import { getStorageForClient } from "../lib/storage/index.js";
import { storageKeyFromMediaUrl } from "../lib/media-keys.js";
import { and, eq, isNull } from "drizzle-orm";
import { boardMembers, boards, clients, eventOutbox, mfaCredentials, passwordResetTokens, refreshTokens, userAcquisitions, users, workspaces } from "@kanera/shared/schema";
import { db } from "../db.js";
import { env } from "../env.js";
import { buildIntegrationServer } from "../test/integration.js";
import { REFRESH_REUSE_GRACE_MS } from "./jwt.js";
import * as OTPAuth from "otpauth";
import { signupOwner } from "../test/api-fixtures.js";
import { hashOpaqueToken } from "../lib/tokens.js";

type AuthResponse = { accessToken: string; user: { id: string; showCardKeys: boolean } };

function authHeader(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function totp(secret: string, label: string) {
  return new OTPAuth.TOTP({ issuer: "Kanera", label, algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secret) });
}

// A TOTP for the next period. Replay protection rejects any code at or below the last accepted
// timestep, so a login code after enrollment (whose confirm consumed the current step) must come
// from a later step; +30s is within validate()'s ±1 skew window so it is still accepted now.
function nextTotp(secret: string, label: string): string {
  return totp(secret, label).generate({ timestamp: Date.now() + 30_000 });
}

async function signupUser(email = "owner@example.com", password = "Abc12345") {
  const app = await buildIntegrationServer();
  const { accessToken, user } = await signupOwner(app, { orgName: "MFA Co", email, password, displayName: "Owner" });
  return { app, accessToken, userId: user.id, email, password };
}

// Self-service enrollment via the authenticated endpoints, leaving the user with MFA enabled.
async function enrollMfa(app: Awaited<ReturnType<typeof signupUser>>["app"], accessToken: string, email: string, password: string) {
  const started = await app.inject({ method: "POST", url: "/auth/mfa/enroll", headers: authHeader(accessToken), payload: { currentPassword: password } });
  assert.equal(started.statusCode, 200);
  const secret = started.json<{ secret: string }>().secret;
  const confirmed = await app.inject({ method: "POST", url: "/auth/mfa/enroll/confirm", headers: authHeader(accessToken), payload: { code: totp(secret, email).generate() } });
  assert.equal(confirmed.statusCode, 200);
  return { secret, recoveryCodes: confirmed.json<{ recoveryCodes: string[] }>().recoveryCodes };
}

async function startLoginChallenge(app: Awaited<ReturnType<typeof signupUser>>["app"], email: string, password: string): Promise<string> {
  const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email, password } });
  const body = login.json<{ status: string; challengeToken: string }>();
  assert.equal(body.status, "mfa_required");
  assert.equal(login.cookies.some((cookie) => cookie.name === "kanera_rt"), false);
  return body.challengeToken;
}

async function signupAndCookie() {
  const app = await buildIntegrationServer();
  const signup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: {
      orgName: "Refresh Co",
      email: "owner@example.com",
      password: "Abc12345",
      displayName: "Owner",
    },
  });
  assert.equal(signup.statusCode, 200);
  const refreshCookie = signup.cookies.find((cookie) => cookie.name === "kanera_rt");
  assert.ok(refreshCookie);
  return { app, refreshCookie: refreshCookie.value, userId: signup.json<AuthResponse>().user.id };
}

void test("hosted forgot-password requires Turnstile when configured", async () => {
  const app = await buildIntegrationServer();
  const prevMode = env.KANERA_DEPLOYMENT_MODE;
  const prevSiteKey = env.CLOUDFLARE_TURNSTILE_SITE_KEY;
  const prevSecretKey = env.CLOUDFLARE_TURNSTILE_SECRET_KEY;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.CLOUDFLARE_TURNSTILE_SITE_KEY = "site-key";
  env.CLOUDFLARE_TURNSTILE_SECRET_KEY = "secret-key";
  try {
    const response = await app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: "owner@example.com" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.json<{ message: string }>().message, "security challenge required");
  } finally {
    env.KANERA_DEPLOYMENT_MODE = prevMode;
    env.CLOUDFLARE_TURNSTILE_SITE_KEY = prevSiteKey;
    env.CLOUDFLARE_TURNSTILE_SECRET_KEY = prevSecretKey;
  }
});

void test("forgot-password throttles repeated reset emails to the same recipient", async () => {
  const app = await buildIntegrationServer();
  const signup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Reset Co", email: "reset-owner@example.com", password: "Abc12345", displayName: "Owner" },
  });
  assert.equal(signup.statusCode, 200);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: "RESET-owner@example.com" },
    });
    assert.equal(response.statusCode, 200);
  }

  // An unknown address gets the same answer as a known one, so the endpoint cannot list accounts.
  const unknown = await app.inject({ method: "POST", url: "/auth/forgot-password", payload: { email: "nobody@example.com" } });
  assert.equal(unknown.statusCode, 200);
  assert.deepEqual(unknown.json(), { ok: true });

  const limited = await app.inject({
    method: "POST",
    url: "/auth/forgot-password",
    payload: { email: "reset-owner@example.com" },
  });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.json<{ code: string }>().code, "RATE_LIMITED");

  const rows = await db.select({ id: passwordResetTokens.id }).from(passwordResetTokens);
  assert.equal(rows.length, 3);
});

void test("organisation MFA policy forces enrollment before password login issues a session", async () => {
  const { app, userId } = await signupAndCookie();
  const [user] = await db.select({ clientId: users.clientId }).from(users).where(eq(users.id, userId)).limit(1);
  await db.update(clients).set({ requireMfa: true }).where(eq(clients.id, user!.clientId));

  const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "Abc12345" } });
  const challenge = login.json<{ status: string; challengeToken: string }>();
  assert.equal(challenge.status, "mfa_enrollment_required");
  assert.equal(login.cookies.some((cookie) => cookie.name === "kanera_rt"), false);

  const started = await app.inject({ method: "POST", url: "/auth/mfa/required/enroll", payload: { challengeToken: challenge.challengeToken } });
  const setup = started.json<{ secret: string }>();
  const code = new OTPAuth.TOTP({ issuer: "Kanera", label: "owner@example.com", algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(setup.secret) }).generate();
  const confirmed = await app.inject({ method: "POST", url: "/auth/mfa/required/enroll/confirm", payload: { challengeToken: challenge.challengeToken, code } });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.json<{ recoveryCodes: string[] }>().recoveryCodes.length, 10);
  assert.equal(confirmed.cookies.some((cookie) => cookie.name === "kanera_rt"), false);

  const acknowledged = await app.inject({ method: "POST", url: "/auth/mfa/required/enroll/acknowledge", payload: { challengeToken: challenge.challengeToken } });
  assert.equal(acknowledged.statusCode, 200);
  assert.ok(acknowledged.json<AuthResponse>().accessToken);
  assert.ok(acknowledged.cookies.find((cookie) => cookie.name === "kanera_rt"));
});

void test("required MFA enrollment does not spend the login rate-limit bucket", async () => {
  const { app, userId } = await signupAndCookie();
  const remoteAddress = "198.51.100.30";
  const [user] = await db.select({ clientId: users.clientId }).from(users).where(eq(users.id, userId)).limit(1);
  await db.update(clients).set({ requireMfa: true }).where(eq(clients.id, user!.clientId));

  const login = await app.inject({ method: "POST", url: "/auth/login", remoteAddress, payload: { email: "owner@example.com", password: "Abc12345" } });
  const challenge = login.json<{ status: string; challengeToken: string }>();
  assert.equal(challenge.status, "mfa_enrollment_required");

  const started = await app.inject({ method: "POST", url: "/auth/mfa/required/enroll", remoteAddress, payload: { challengeToken: challenge.challengeToken } });
  const setup = started.json<{ secret: string }>();
  const code = totp(setup.secret, "owner@example.com").generate();
  await app.inject({ method: "POST", url: "/auth/mfa/required/enroll/confirm", remoteAddress, payload: { challengeToken: challenge.challengeToken, code } });
  const acknowledged = await app.inject({ method: "POST", url: "/auth/mfa/required/enroll/acknowledge", remoteAddress, payload: { challengeToken: challenge.challengeToken } });
  const refreshCookie = acknowledged.cookies.find((cookie) => cookie.name === "kanera_rt");
  assert.ok(refreshCookie);
  await app.inject({ method: "POST", url: "/auth/logout", remoteAddress, headers: { cookie: `kanera_rt=${refreshCookie.value}` } });

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const failed = await app.inject({ method: "POST", url: "/auth/login", remoteAddress, payload: { email: "owner@example.com", password: "wrong-password" } });
    assert.equal(failed.statusCode, 401);
    assert.equal(failed.json<{ message: string }>().message, "invalid credentials");
  }
});

void test("a guest must enroll when a board's host organisation requires MFA", async () => {
  const { app, userId } = await signupAndCookie();
  const [host] = await db.insert(clients).values({ name: "Secure Host", requireMfa: true }).returning({ id: clients.id });
  const [workspace] = await db.insert(workspaces).values({ clientId: host!.id, name: "Secure Workspace" }).returning({ id: workspaces.id });
  const [board] = await db.insert(boards).values({ workspaceId: workspace!.id, name: "Guest Board", position: "1000.0000000000" }).returning({ id: boards.id });
  await db.insert(boardMembers).values({ boardId: board!.id, userId });

  const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "Abc12345" } });
  const body = login.json<{ status: string; challengeToken: string }>();
  assert.equal(body.status, "mfa_enrollment_required");
  assert.ok(body.challengeToken);
  assert.equal(login.cookies.some((cookie) => cookie.name === "kanera_rt"), false);

  const enrollment = await app.inject({ method: "POST", url: "/auth/mfa/required/enroll", payload: { challengeToken: body.challengeToken } });
  assert.equal(enrollment.statusCode, 200);
});

void test("a host organisation's MFA policy stops applying once the guest's board there is unreachable", async () => {
  const { app, userId } = await signupAndCookie();
  const [host] = await db.insert(clients).values({ name: "Secure Host", requireMfa: true }).returning({ id: clients.id });
  const [workspace] = await db.insert(workspaces).values({ clientId: host!.id, name: "Secure Workspace" }).returning({ id: workspaces.id });
  const [board] = await db.insert(boards).values({ workspaceId: workspace!.id, name: "Guest Board", position: "1000.0000000000" }).returning({ id: boards.id });
  await db.insert(boardMembers).values({ boardId: board!.id, userId });
  const loginStatus = async () => (await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "Abc12345" } })).json<{ status: string }>().status;

  for (const [label, block, restore] of [
    ["archived board", () => db.update(boards).set({ archivedAt: new Date() }).where(eq(boards.id, board!.id)), () => db.update(boards).set({ archivedAt: null }).where(eq(boards.id, board!.id))],
    ["archived workspace", () => db.update(workspaces).set({ archivedAt: new Date() }).where(eq(workspaces.id, workspace!.id)), () => db.update(workspaces).set({ archivedAt: null }).where(eq(workspaces.id, workspace!.id))],
    ["suspended host", () => db.update(clients).set({ suspendedAt: new Date() }).where(eq(clients.id, host!.id)), () => db.update(clients).set({ suspendedAt: null }).where(eq(clients.id, host!.id))],
    ["deleted host", () => db.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, host!.id)), () => db.update(clients).set({ deletedAt: null }).where(eq(clients.id, host!.id))],
  ] as const) {
    await block();
    assert.equal(await loginStatus(), "authenticated", label);
    await restore();
    assert.equal(await loginStatus(), "mfa_enrollment_required", `${label} restored`);
  }
});

void test("an enrolled user completes login with a TOTP code", async () => {
  const { app, accessToken, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);

  const challengeToken = await startLoginChallenge(app, email, password);
  const verified = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken, code: nextTotp(secret, email) } });

  assert.equal(verified.statusCode, 200);
  assert.ok(verified.json<AuthResponse>().accessToken);
  assert.ok(verified.cookies.find((cookie) => cookie.name === "kanera_rt"));
});

void test("a recovery code authenticates once and cannot be reused", async () => {
  const { app, accessToken, email, password } = await signupUser();
  const { recoveryCodes } = await enrollMfa(app, accessToken, email, password);

  const first = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: recoveryCodes[0]! } });
  assert.equal(first.statusCode, 200);

  const reused = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: recoveryCodes[0]! } });
  assert.equal(reused.statusCode, 401);
});

void test("a TOTP code cannot be replayed at login", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);
  const code = nextTotp(secret, email);

  const first = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code } });
  assert.equal(first.statusCode, 200);

  const replay = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code } });
  assert.equal(replay.statusCode, 401);

  // The replay attempt is a genuine failure and counts toward the lockout counter.
  const [credential] = await db.select({ attempts: mfaCredentials.failedVerifyAttempts }).from(mfaCredentials).where(eq(mfaCredentials.userId, userId)).limit(1);
  assert.equal(credential!.attempts, 1);
});

void test("repeated wrong TOTP codes lock second-factor verification", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);

  for (let i = 0; i < 5; i += 1) {
    const wrong = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: "000000" } });
    assert.equal(wrong.statusCode, 401);
  }

  // A correct code is now rejected because the credential is locked, not because the code is wrong.
  const good = nextTotp(secret, email);
  const locked = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: good } });
  assert.equal(locked.statusCode, 401);

  // Clearing the lock (as an admin reset would, minus deleting the credential) restores access.
  await db.update(mfaCredentials).set({ failedVerifyAttempts: 0, lockedUntil: null }).where(eq(mfaCredentials.userId, userId));
  const recovered = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: good } });
  assert.equal(recovered.statusCode, 200);
});

void test("MFA management actions share the per-credential verification lockout", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { recoveryCodes } = await enrollMfa(app, accessToken, email, password);
  const headers = authHeader(accessToken);

  await db.update(mfaCredentials).set({ failedVerifyAttempts: 4 }).where(eq(mfaCredentials.userId, userId));
  const rejectedRegeneration = await app.inject({
    method: "POST",
    url: "/auth/mfa/recovery-codes",
    headers,
    payload: { currentPassword: password, code: "000000" },
  });
  assert.equal(rejectedRegeneration.statusCode, 401);
  const lockedRegeneration = await app.inject({
    method: "POST",
    url: "/auth/mfa/recovery-codes",
    headers,
    payload: { currentPassword: password, code: recoveryCodes[0]! },
  });
  assert.equal(lockedRegeneration.statusCode, 401);

  await db.update(mfaCredentials).set({ failedVerifyAttempts: 0, lockedUntil: null }).where(eq(mfaCredentials.userId, userId));
  const regenerated = await app.inject({
    method: "POST",
    url: "/auth/mfa/recovery-codes",
    headers,
    payload: { currentPassword: password, code: recoveryCodes[0]! },
  });
  assert.equal(regenerated.statusCode, 200);
  const replacementCodes = regenerated.json<{ recoveryCodes: string[] }>().recoveryCodes;

  await db.update(mfaCredentials).set({ failedVerifyAttempts: 4 }).where(eq(mfaCredentials.userId, userId));
  const rejectedDisable = await app.inject({
    method: "DELETE",
    url: "/auth/mfa",
    headers,
    payload: { currentPassword: password, code: "000000" },
  });
  assert.equal(rejectedDisable.statusCode, 401);
  const lockedDisable = await app.inject({
    method: "DELETE",
    url: "/auth/mfa",
    headers,
    payload: { currentPassword: password, code: replacementCodes[0]! },
  });
  assert.equal(lockedDisable.statusCode, 401);

  await db.update(mfaCredentials).set({ failedVerifyAttempts: 0, lockedUntil: null }).where(eq(mfaCredentials.userId, userId));
  const disabled = await app.inject({
    method: "DELETE",
    url: "/auth/mfa",
    headers,
    payload: { currentPassword: password, code: replacementCodes[0]! },
  });
  assert.equal(disabled.statusCode, 200);
});

void test("a user cannot disable MFA while their organisation requires it", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { recoveryCodes } = await enrollMfa(app, accessToken, email, password);
  const [user] = await db.select({ clientId: users.clientId }).from(users).where(eq(users.id, userId)).limit(1);
  await db.update(clients).set({ requireMfa: true }).where(eq(clients.id, user!.clientId));

  const blocked = await app.inject({ method: "DELETE", url: "/auth/mfa", headers: authHeader(accessToken), payload: { currentPassword: password, code: recoveryCodes[0]! } });
  assert.equal(blocked.statusCode, 403);

  await db.update(clients).set({ requireMfa: false }).where(eq(clients.id, user!.clientId));
  const allowed = await app.inject({ method: "DELETE", url: "/auth/mfa", headers: authHeader(accessToken), payload: { currentPassword: password, code: recoveryCodes[1]! } });
  assert.equal(allowed.statusCode, 200);
});

void test("POST /auth/refresh rotates a valid refresh token and sets a replacement cookie", async () => {
  const { app, refreshCookie, userId } = await signupAndCookie();

  const refreshed = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });

  assert.equal(refreshed.statusCode, 200);
  assert.ok(refreshed.json<AuthResponse>().accessToken);
  const replacementCookie = refreshed.cookies.find((cookie) => cookie.name === "kanera_rt");
  assert.ok(replacementCookie);
  assert.equal(replacementCookie.path, "/auth");
  assert.equal(replacementCookie.httpOnly, true);
  assert.match(String(replacementCookie.maxAge), /^\d+$/);

  const oldRows = await db.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, hashOpaqueToken(refreshCookie)));
  assert.equal(oldRows.length, 1);
  assert.ok(oldRows[0]!.revokedAt);
  assert.ok(oldRows[0]!.replacedById);

  const activeRows = await db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId));
  assert.equal(activeRows.filter((row) => row.revokedAt === null).length, 1);
});

// HTML attachments run scripts in a sandboxed frame on the app's own site, which sends `Origin: null`.
// If a browser attached the Lax refresh cookie to such a request, it must not rotate or end the session.
void test("POST /auth/refresh and /auth/logout refuse opaque origins without touching the session", async () => {
  const { app, refreshCookie, userId } = await signupAndCookie();
  const headers = { origin: "null" };

  const refreshed = await app.inject({ method: "POST", url: "/auth/refresh", headers, cookies: { kanera_rt: refreshCookie } });
  assert.equal(refreshed.statusCode, 403);
  const loggedOut = await app.inject({ method: "POST", url: "/auth/logout", headers, cookies: { kanera_rt: refreshCookie } });
  assert.equal(loggedOut.statusCode, 403);
  assert.equal(refreshed.cookies.length + loggedOut.cookies.length, 0);

  const rows = await db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId));
  assert.deepEqual(rows.map((row) => row.revokedAt), [null]);
  // The same cookie still works from the app itself.
  const fromApp = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });
  assert.equal(fromApp.statusCode, 200);
});

void test("POST /auth/refresh throttles rejected cookies per IP without counting successful refreshes", async () => {
  const { app, refreshCookie } = await signupAndCookie();
  const remoteAddress = "198.51.100.40";

  // Well over the failure limit of successful rotations from one IP, as a many-tab browser produces.
  let cookie = refreshCookie;
  for (let attempt = 1; attempt <= 35; attempt += 1) {
    const refreshed = await app.inject({ method: "POST", url: "/auth/refresh", remoteAddress, cookies: { kanera_rt: cookie } });
    assert.equal(refreshed.statusCode, 200, `attempt ${attempt}: ${refreshed.body}`);
    cookie = refreshed.cookies.find((c) => c.name === "kanera_rt")?.value ?? cookie;
  }

  for (let attempt = 1; attempt <= 30; attempt += 1) {
    const rejected = await app.inject({ method: "POST", url: "/auth/refresh", remoteAddress, cookies: { kanera_rt: `bogus-${attempt}` } });
    assert.equal(rejected.statusCode, 401, `attempt ${attempt}: ${rejected.body}`);
  }
  const limited = await app.inject({ method: "POST", url: "/auth/refresh", remoteAddress, cookies: { kanera_rt: "bogus-31" } });
  assert.equal(limited.statusCode, 429);
  assert.ok(limited.headers["retry-after"]);
  // A missing cookie is answered before any lookup and is neither counted nor throttled.
  const missing = await app.inject({ method: "POST", url: "/auth/refresh", remoteAddress: "198.51.100.41" });
  assert.equal(missing.statusCode, 401);
  // The valid session from another IP is untouched.
  const elsewhere = await app.inject({ method: "POST", url: "/auth/refresh", remoteAddress: "198.51.100.41", cookies: { kanera_rt: cookie } });
  assert.equal(elsewhere.statusCode, 200, elsewhere.body);
});

void test("POST /auth/refresh accepts immediate reuse of a just-rotated token without revoking the active session", async () => {
  const { app, refreshCookie, userId } = await signupAndCookie();

  const first = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });
  assert.equal(first.statusCode, 200);

  const second = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });

  assert.equal(second.statusCode, 200);
  assert.ok(second.json<AuthResponse>().accessToken);
  assert.equal(second.cookies.some((cookie) => cookie.name === "kanera_rt"), false);

  const activeRows = await db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId));
  assert.equal(activeRows.filter((row) => row.revokedAt === null).length, 1);
});

void test("POST /auth/refresh treats old rotated token reuse outside the grace window as theft", async () => {
  const { app, refreshCookie, userId } = await signupAndCookie();

  const first = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });
  assert.equal(first.statusCode, 200);

  const staleRevokedAt = new Date(Date.now() - REFRESH_REUSE_GRACE_MS - 1_000);
  await db
    .update(refreshTokens)
    .set({ revokedAt: staleRevokedAt })
    .where(eq(refreshTokens.tokenHash, hashOpaqueToken(refreshCookie)));

  const reused = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });

  assert.equal(reused.statusCode, 401);
  const activeRows = await db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId));
  assert.equal(activeRows.filter((row) => row.revokedAt === null).length, 0);

  const stillActive = await db.select().from(refreshTokens).where(isNull(refreshTokens.revokedAt));
  assert.equal(stillActive.length, 0);
});

// A signed-out token was revoked without a successor. Presenting it again is a stale cookie, not
// theft, so it must not take the theft path and sign the user out of their other sessions.
void test("POST /auth/refresh rejects a signed-out token without revoking the user's other sessions", async () => {
  const { app, refreshCookie, userId } = await signupAndCookie();
  const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "Abc12345" } });
  const otherCookie = login.cookies.find((cookie) => cookie.name === "kanera_rt")?.value;
  assert.ok(otherCookie, login.body);

  const logout = await app.inject({ method: "POST", url: "/auth/logout", cookies: { kanera_rt: refreshCookie } });
  assert.equal(logout.statusCode, 200);

  const stale = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });
  assert.equal(stale.statusCode, 401);
  const live = await db.select().from(refreshTokens).where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
  assert.equal(live.length, 1, "the other session is untouched");
  const other = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: otherCookie } });
  assert.equal(other.statusCode, 200, other.body);
});

// The grace window only covers a race with a rotation that is still live. Once its successor was
// signed out, the old token has nothing to stand in for and is treated as reuse.
void test("POST /auth/refresh gives no grace when the just-rotated token's successor was signed out", async () => {
  const { app, refreshCookie } = await signupAndCookie();
  const first = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });
  const successor = first.cookies.find((cookie) => cookie.name === "kanera_rt")?.value;
  assert.ok(successor, first.body);
  const logout = await app.inject({ method: "POST", url: "/auth/logout", cookies: { kanera_rt: successor } });
  assert.equal(logout.statusCode, 200);

  const reused = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });
  assert.equal(reused.statusCode, 401);
});

// Enrollment replaces the stored credential, so without this gate a stolen session plus password
// could silently strip an enabled second factor by starting and abandoning a new enrollment.
void test("POST /auth/mfa/enroll requires a valid code before replacing an enabled factor", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);
  const [before] = await db.select().from(mfaCredentials).where(eq(mfaCredentials.userId, userId));
  assert.ok(before?.enabledAt);

  const withoutCode = await app.inject({ method: "POST", url: "/auth/mfa/enroll", headers: authHeader(accessToken), payload: { currentPassword: password } });
  assert.equal(withoutCode.statusCode, 401);
  const wrongCode = await app.inject({ method: "POST", url: "/auth/mfa/enroll", headers: authHeader(accessToken), payload: { currentPassword: password, code: "000000" } });
  assert.equal(wrongCode.statusCode, 401);
  const [unchanged] = await db.select().from(mfaCredentials).where(eq(mfaCredentials.userId, userId));
  assert.equal(unchanged?.id, before.id, "the enabled credential survives rejected attempts");
  assert.ok(unchanged?.enabledAt);

  const withCode = await app.inject({ method: "POST", url: "/auth/mfa/enroll", headers: authHeader(accessToken), payload: { currentPassword: password, code: nextTotp(secret, email) } });
  assert.equal(withCode.statusCode, 200);
  const [replaced] = await db.select().from(mfaCredentials).where(eq(mfaCredentials.userId, userId));
  assert.notEqual(replaced?.id, before.id);
  assert.equal(replaced?.enabledAt, null, "a fresh enrollment starts unconfirmed");
});

void test("two concurrent verifications of the same TOTP code accept exactly one", async () => {
  // Both verifiers hold the same pre-read credential, so both pass the in-memory "step is newer"
  // check; the database claim of the timestep is what must decide the race. Before the claim was
  // conditional, both UPDATEs succeeded and the one-time code authenticated twice.
  const { app, accessToken, userId, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);
  const credential = await getMfaCredential({ kind: "user", id: userId });
  assert.ok(credential);
  const code = nextTotp(secret, email);

  const results = await Promise.all([verifyMfaCode(credential, code), verifyMfaCode(credential, code)]);
  assert.deepEqual(results.sort(), [false, true]);

  // A sequential replay with a fresh read is still rejected.
  const reread = await getMfaCredential({ kind: "user", id: userId });
  assert.equal(await verifyMfaCode(reread!, code), false);
});

// The browser cannot read this private table. Exercise the real signup transaction, its public
// response, and the no-consent/self-hosted boundaries against the throwaway integration DB.
void test("signup persists consent-stamped acquisition privately only on hosted accounts", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const app = await buildIntegrationServer();
  const attribution = {
    source: "google", medium: "cpc", campaign: "launch", content: "video-a",
    gclid: "private-click-id", landing_page: "/pricing", consent_version: 1,
    captured_at: new Date().toISOString(), consented_at: new Date().toISOString(),
  };
  try {
    for (const [mode, consented] of [["hosted", true], ["hosted", false], ["self_hosted", true]] as const) {
      env.KANERA_DEPLOYMENT_MODE = mode;
      const response = await app.inject({ method: "POST", url: "/auth/signup", payload: {
        orgName: "Attribution Co", displayName: "Owner", password: "Abc12345",
        email: `attribution-${mode}-${consented}@example.com`,
        analyticsAttribution: consented ? attribution : { source: "google", medium: "cpc", campaign: "launch" },
      } });
      assert.equal(response.statusCode, 200, response.body);
      const { user, accessToken } = response.json<{ user: { id: string }; accessToken: string }>();
      const rows = await db.select().from(userAcquisitions).where(eq(userAcquisitions.userId, user.id));
      assert.equal(rows.length, mode === "hosted" && consented ? 1 : 0);
      if (rows.length) assert.deepEqual(rows[0]!.attribution, attribution);
      assert.equal(response.body.includes("private-click-id"), false);
      const me = await app.inject({ method: "GET", url: "/me", headers: authHeader(accessToken) });
      assert.equal(me.statusCode, 200);
      assert.equal(me.body.includes("private-click-id"), false);
    }
  } finally { env.KANERA_DEPLOYMENT_MODE = previousMode; }
});

// The challenge token is the only proof that the password step passed. Anything other than an
// untampered, unexpired, login-purpose user challenge must be refused before a code is even checked.
void test("an MFA challenge must be genuine, current and issued for this step", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);
  const verify = (challengeToken: string, code = nextTotp(secret, email)) =>
    app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken, code } });

  const genuine = await startLoginChallenge(app, email, password);
  const [payload, signature] = genuine.split(".");
  const other = await signupOwner(app, { seed: "mfa-other" });
  const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")), id: other.user.id })).toString("base64url");
  const flipped = `${signature!.slice(0, -2)}${signature!.endsWith("AA") ? "BB" : "AA"}`;

  for (const [label, token] of [
    ["no signature", payload!],
    ["altered signature", `${payload}.${flipped}`],
    ["payload naming another user", `${forgedPayload}.${signature}`],
    ["enrollment challenge", createMfaChallenge({ kind: "user", id: userId }, "enroll")],
    ["platform-admin challenge", createMfaChallenge({ kind: "admin", id: userId }, "verify")],
  ] as const) {
    const res = await verify(token);
    assert.equal(res.statusCode, 401, label);
    assert.equal(res.cookies.some((cookie) => cookie.name === "kanera_rt"), false, label);
  }

  // Challenges last five minutes. Six minutes on, even a correct code for that moment is refused.
  const stale = await startLoginChallenge(app, email, password);
  const realNow = Date.now;
  const later = realNow() + 6 * 60_000;
  Date.now = () => later;
  try {
    assert.equal((await verify(stale, totp(secret, email).generate({ timestamp: later + 30_000 }))).statusCode, 401);
  } finally {
    Date.now = realNow;
  }

  assert.equal((await verify(genuine)).statusCode, 200);
});

void test("an expired MFA lock no longer blocks, and a correct code clears the failure count", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);
  await db.update(mfaCredentials).set({ failedVerifyAttempts: 5, lockedUntil: new Date(Date.now() - 1000) }).where(eq(mfaCredentials.userId, userId));

  const res = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: nextTotp(secret, email) } });
  assert.equal(res.statusCode, 200);
  const [credential] = await db.select().from(mfaCredentials).where(eq(mfaCredentials.userId, userId));
  assert.equal(credential!.failedVerifyAttempts, 0);
  assert.equal(credential!.lockedUntil, null);
});

void test("a wrong code after an MFA lock lapses starts a fresh failure window instead of re-locking", async () => {
  const { app, accessToken, userId, email, password } = await signupUser();
  const { secret } = await enrollMfa(app, accessToken, email, password);
  await db.update(mfaCredentials).set({ failedVerifyAttempts: 5, lockedUntil: new Date(Date.now() - 1000) }).where(eq(mfaCredentials.userId, userId));

  const typo = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: "000000" } });
  assert.equal(typo.statusCode, 401);
  const [credential] = await db.select().from(mfaCredentials).where(eq(mfaCredentials.userId, userId));
  assert.equal(credential!.failedVerifyAttempts, 1);
  assert.equal(credential!.lockedUntil, null);

  const res = await app.inject({ method: "POST", url: "/auth/mfa/verify", payload: { challengeToken: await startLoginChallenge(app, email, password), code: nextTotp(secret, email) } });
  assert.equal(res.statusCode, 200);
});

void test("an expired refresh token cannot start a session", async () => {
  const { app, refreshCookie } = await signupAndCookie();
  await db.update(refreshTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(refreshTokens.tokenHash, hashOpaqueToken(refreshCookie)));
  const refreshed = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } });
  assert.equal(refreshed.statusCode, 401);
  assert.equal(refreshed.cookies.some((cookie) => cookie.name === "kanera_rt" && cookie.value), false);
});

void test("a deleted account cannot sign in, even with the right password", async () => {
  const { app, userId } = await signupAndCookie();
  await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, userId));
  const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "Abc12345" } });
  assert.equal(login.statusCode, 401);
  // Indistinguishable from a wrong password, so deletion does not reveal that the account exists.
  const wrong = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "Wrong1234" } });
  assert.equal(login.json<{ message: string }>().message, wrong.json<{ message: string }>().message);
});

void test("a reset link sets a new password once, expires, and signs out every session", async () => {
  const { app, refreshCookie, userId } = await signupAndCookie();
  const issue = async (expiresAt: Date) => {
    const raw = `reset-${crypto.randomUUID()}`;
    await db.insert(passwordResetTokens).values({ userId, tokenHash: hashOpaqueToken(raw), expiresAt });
    return raw;
  };
  const reset = (token: string, newPassword: string) =>
    app.inject({ method: "POST", url: "/auth/reset-password", payload: { token, password: newPassword } });
  const login = (pw: string) => app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: pw } });

  assert.equal((await reset("not-a-real-token", "Newpass123")).statusCode, 401);
  assert.equal((await reset(await issue(new Date(Date.now() - 1000)), "Newpass123")).statusCode, 401);
  assert.equal((await login("Abc12345")).statusCode, 200, "failed resets leave the password alone");

  const token = await issue(new Date(Date.now() + 60_000));
  assert.equal((await reset(token, "Newpass123")).statusCode, 200);
  assert.equal((await login("Newpass123")).statusCode, 200);
  assert.equal((await login("Abc12345")).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } })).statusCode, 401, "existing sessions end");

  assert.equal((await reset(token, "Another123")).statusCode, 401, "a link works once");
  assert.equal((await login("Newpass123")).statusCode, 200);
});

void test("changing a password needs the current one and signs out every session", async () => {
  const { app, refreshCookie } = await signupAndCookie();
  const login = (pw: string) => app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: pw } });
  const session = (await login("Abc12345")).json<AuthResponse>().accessToken;
  const change = (payload: Record<string, string>) =>
    app.inject({ method: "POST", url: "/auth/change-password", headers: authHeader(session), payload });

  assert.equal((await change({ newPassword: "Newpass123" })).statusCode, 401);
  assert.equal((await change({ currentPassword: "Wrong1234", newPassword: "Newpass123" })).statusCode, 401);
  assert.equal((await login("Abc12345")).statusCode, 200, "refused changes leave the password alone");

  assert.equal((await change({ currentPassword: "Abc12345", newPassword: "Newpass123" })).statusCode, 200);
  assert.equal((await login("Newpass123")).statusCode, 200);
  assert.equal((await login("Abc12345")).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/auth/refresh", cookies: { kanera_rt: refreshCookie } })).statusCode, 401);
});

void test("changing a password is throttled per IP", async () => {
  const { app } = await signupAndCookie();
  const session = (await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "Abc12345" } })).json<AuthResponse>().accessToken;
  const statuses: number[] = [];
  for (let i = 0; i <= env.AUTH_RATE_LIMIT_MAX; i += 1) {
    const res = await app.inject({ method: "POST", url: "/auth/change-password", remoteAddress: "198.51.100.40", headers: authHeader(session), payload: { currentPassword: "Wrong1234", newPassword: "Newpass123" } });
    statuses.push(res.statusCode);
  }
  assert.deepEqual(statuses, [...Array<number>(env.AUTH_RATE_LIMIT_MAX).fill(401), 429]);
});

void test("renaming yourself tells collaborators through the workspace event stream", async () => {
  const { app, accessToken, userId } = await signupUser();
  const headers = authHeader(accessToken);
  const created = await app.inject({ method: "POST", url: "/workspaces", headers, payload: { name: "Renames" } });
  assert.equal(created.statusCode, 201, created.body);
  const workspaceId = created.json<{ id: string }>().id;

  assert.equal((await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { displayName: "Renamed" } })).statusCode, 200);
  const events = await db.select().from(eventOutbox).where(and(eq(eventOutbox.workspaceId, workspaceId), eq(eventOutbox.eventType, "user:profile:updated")));
  assert.equal(events.length, 1);
  assert.deepEqual(events[0]!.payload, { userId, displayName: "Renamed", avatarUrl: null });
});

// E2E covers the scene; this pins the two server rules it relies on: dismissal is one-way, and the
// first dismissal's time is kept when another tab or a replay dismisses again.
void test("the first-login welcome stays pending until dismissed, and the first dismissal sticks", async () => {
  const { app, accessToken, userId } = await signupUser();
  const headers = authHeader(accessToken);
  const me = async () => (await app.inject({ method: "GET", url: "/me", headers })).json<{ welcomePending: boolean }>().welcomePending;
  assert.equal(await me(), true);
  // Other profile edits never count as having seen it.
  assert.equal((await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { timezone: "Europe/London" } })).statusCode, 200);
  assert.equal(await me(), true);

  assert.equal((await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { welcomed: false } })).statusCode, 400);
  const dismissed = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { welcomed: true } });
  assert.equal(dismissed.statusCode, 200);
  assert.equal(dismissed.json<{ welcomePending: boolean }>().welcomePending, false);
  const [first] = await db.select({ welcomedAt: users.welcomedAt }).from(users).where(eq(users.id, userId));
  assert.ok(first!.welcomedAt);

  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { welcomed: true } })).statusCode, 200);
  const [again] = await db.select({ welcomedAt: users.welcomedAt }).from(users).where(eq(users.id, userId));
  assert.equal(again!.welcomedAt!.getTime(), first!.welcomedAt.getTime());
  assert.equal(await me(), false);
});

void test("profile edits and avatar upload and removal change only the signed-in account", async () => {
  const { app, accessToken, userId } = await signupUser();
  const headers = authHeader(accessToken);

  // Every field moves off its default, so a field the route forgot to save would show up here.
  const changes = { displayName: "Renamed", timezone: "Africa/Johannesburg", showCardKeys: false, showScratchpad: false, theme: "carbon", accent: "violet", locale: "nl" } as const;
  const patched = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: changes });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json<{ displayName: string }>().displayName, "Renamed");
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  assert.deepEqual(
    { displayName: row!.displayName, timezone: row!.timezone, showCardKeys: row!.showCardKeys, showScratchpad: row!.showScratchpad, theme: row!.theme, accent: row!.accent, locale: row!.locale },
    changes,
  );
  // A partial edit leaves the other fields alone.
  assert.equal((await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { displayName: "Again" } })).statusCode, 200);
  const [partial] = await db.select().from(users).where(eq(users.id, userId));
  assert.equal(partial!.displayName, "Again");
  assert.equal(partial!.theme, "carbon");
  assert.equal(partial!.timezone, "Africa/Johannesburg");

  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();
  const form = (type: string) => {
    const body = new FormData();
    body.append("file", new Blob([new Uint8Array(png)], { type }), "me.png");
    return body;
  };
  assert.equal((await app.inject({ method: "POST", url: "/auth/me/avatar", headers, payload: form("image/gif") })).statusCode, 400);

  const uploaded = await app.inject({ method: "POST", url: "/auth/me/avatar", headers, payload: form("image/png") });
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  const [withAvatar] = await db.select().from(users).where(eq(users.id, userId));
  const key = storageKeyFromMediaUrl(withAvatar!.avatarUrl, withAvatar!.clientId);
  assert.ok(key);
  const storage = await getStorageForClient(withAvatar!.clientId);
  assert.ok(await storage.get(key));

  const removed = await app.inject({ method: "DELETE", url: "/auth/me/avatar", headers });
  assert.equal(removed.statusCode, 200);
  const [withoutAvatar] = await db.select().from(users).where(eq(users.id, userId));
  assert.equal(withoutAvatar!.avatarUrl, null);
  await assert.rejects(storage.get(key));
});
