import { outboundDns } from "../../lib/ssrf.js";
import { createECDH, randomBytes } from "node:crypto";
import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import type { NotificationWorkspaceRule } from "@kanera/shared/dto";
import { boardMembers, clients, notificationSettings, pushQueue, pushSubscriptions } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { db } from "../../db.js";
import { isEncryptedSecret } from "../../lib/secrets.js";
import { ensureSystemWebPushConfig, webPushClient } from "../../lib/web-push.js";
import { seed } from "../../test/notifications-fixtures.js";

const enabledWorkspaceRuleTypes = (): NotificationWorkspaceRule["types"] => ({
  cardAssigned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
  cardCommentAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
  commentMentioned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
  cardDueDateChanged: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
  cardOverdue: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
  cardReminder: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
  reactionAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
  cardDependency: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
});

async function enableOrgPush(clientId: string) {
  const config = await ensureSystemWebPushConfig();
  await db.update(clients).set({ pushEnabled: true, updatedAt: new Date() }).where(eq(clients.id, clientId));
  return config;
}

// Subscription persistence validates DNS; this fake provider has no external DNS
// service. Keep the policy real while supplying a public, deterministic answer.
const nativeLookup = outboundDns.lookup;
const pushDns = mock.method(outboundDns, "lookup", async (hostname: string) => hostname === "push.example.test"
  ? [{ address: "8.8.8.8", family: 4 }]
  : nativeLookup(hostname, { all: true }));
after(() => pushDns.mock.restore());

const pushKeys = { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") };
const updatedPushKeys = { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") };

void test("notification settings default enabled and patch merges type settings", async () => {
  const f = await seed();
  const config = await enableOrgPush(f.owner.clientId);

  const initial = await f.app.inject({
    method: "GET",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json(), {
    userId: f.member.id,
    emailEnabled: true,
    pushEnabled: false,
    watchedActivityOutbound: false,
    lifecycleEmail: true,
    types: {
      cardAssigned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      cardCommentAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      commentMentioned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      cardDueDateChanged: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      cardOverdue: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      cardReminder: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      reactionAdded: { email: false, push: true, ntfy: true, gotify: true, webhook: true },
      cardDependency: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
    },
    push: {
      status: "enabled",
      registrationEnabled: true,
      enabled: true,
      publicKey: config.publicKey,
    },
    personalChannels: {
      destinationPolicy: "private-network-allowed",
      ntfy: { enabled: false, configured: false, serverUrl: null, topic: null, tokenConfigured: false },
      gotify: { enabled: false, configured: false, serverUrl: null, tokenConfigured: false },
      webhook: { enabled: false, configured: false, url: null, secretConfigured: false },
    },
    workspaceRules: [],
  });

  const patched = await f.app.inject({
    method: "PATCH",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: {
      emailEnabled: false,
      types: {
        cardAssigned: { push: false },
      },
    },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().emailEnabled, false);
  assert.equal(patched.json().pushEnabled, false);
  assert.deepEqual(patched.json().types.cardAssigned, { email: true, push: false, ntfy: true, gotify: true, webhook: true });
  assert.deepEqual(patched.json().types.cardCommentAdded, { email: true, push: true, ntfy: true, gotify: true, webhook: true });
  assert.deepEqual(patched.json().types.commentMentioned, { email: true, push: true, ntfy: true, gotify: true, webhook: true });

  const [row] = await db.select().from(notificationSettings).where(eq(notificationSettings.userId, f.member.id)).limit(1);
  assert.equal(row?.emailEnabled, false);
  assert.equal(row?.cardAssignedEmail, true);
  assert.equal(row?.cardAssignedPush, false);
});

void test("cross-organisation board guests can set workspace-wide notification rules", async () => {
  const f = await seed();
  const [guestClient] = await db.insert(clients).values({ name: "Guest org" }).returning();
  const [guest] = await insertTestUsers(db, {
    clientId: guestClient!.id,
    email: "workspace-rule-guest@example.com",
    passwordHash: "x",
    displayName: "Guest",
  }).returning();
  await db.insert(boardMembers).values({ boardId: f.publicBoard.id, userId: guest!.id, role: "editor" });
  const guestToken = f.app.jwt.sign({ sub: guest!.id, cid: guestClient!.id, role: "owner" });

  const response = await f.app.inject({
    method: "PUT",
    url: `/notifications/settings/workspaces/${f.workspace.id}`,
    headers: { authorization: `Bearer ${guestToken}` },
    payload: {
      paused: false,
      types: enabledWorkspaceRuleTypes(),
    },
  });
  assert.equal(response.statusCode, 200);

});

void test("personal notification settings encrypt secrets, redact reads, and rotate webhook signing keys", async () => {
  const f = await seed();
  const configured = await f.app.inject({
    method: "PATCH",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: {
      personalChannels: {
        ntfy: { enabled: true, serverUrl: "http://localhost:18080/ntfy", topic: "kanera", token: "ntfy-secret" },
        gotify: { enabled: true, serverUrl: "http://localhost:18080/gotify", token: "gotify-secret" },
        webhook: { enabled: true, url: "http://localhost:18080/webhook" },
      },
      types: { cardAssigned: { ntfy: false, gotify: false, webhook: false } },
    },
  });
  assert.equal(configured.statusCode, 200);
  const configuredBody = configured.json();
  assert.match(configuredBody.generatedWebhookSecret, /^whsec_/);
  assert.equal(configuredBody.personalChannels.ntfy.tokenConfigured, true);
  assert.equal(configuredBody.personalChannels.gotify.tokenConfigured, true);
  assert.equal(configuredBody.personalChannels.webhook.secretConfigured, true);
  assert.equal(configuredBody.personalChannels.ntfy.token, undefined);
  assert.deepEqual(configuredBody.types.cardAssigned, { email: true, push: true, ntfy: false, gotify: false, webhook: false });

  const [stored] = await db.select().from(notificationSettings).where(eq(notificationSettings.userId, f.member.id)).limit(1);
  assert.ok(stored?.encryptedNtfyToken && isEncryptedSecret(stored.encryptedNtfyToken));
  assert.ok(stored?.encryptedGotifyToken && isEncryptedSecret(stored.encryptedGotifyToken));
  assert.ok(stored?.encryptedWebhookSecret && isEncryptedSecret(stored.encryptedWebhookSecret));
  assert.notEqual(stored.encryptedNtfyToken, "ntfy-secret");
  const originalWebhookSecret = stored.encryptedWebhookSecret;

  const read = await f.app.inject({ method: "GET", url: "/notifications/settings", headers: { authorization: `Bearer ${f.memberToken}` } });
  assert.equal(read.statusCode, 200);
  assert.equal(read.json().generatedWebhookSecret, undefined);

  const retained = await f.app.inject({
    method: "PATCH",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { personalChannels: { ntfy: { topic: "kanera-updated" } } },
  });
  assert.equal(retained.statusCode, 200);
  const [retainedRow] = await db.select().from(notificationSettings).where(eq(notificationSettings.userId, f.member.id)).limit(1);
  assert.equal(retainedRow?.encryptedNtfyToken, stored.encryptedNtfyToken);

  const rotated = await f.app.inject({ method: "POST", url: "/notifications/channels/webhook/secret", headers: { authorization: `Bearer ${f.memberToken}` }, payload: {} });
  assert.equal(rotated.statusCode, 200);
  assert.match(rotated.json().secret, /^whsec_/);
  const [rotatedRow] = await db.select().from(notificationSettings).where(eq(notificationSettings.userId, f.member.id)).limit(1);
  assert.notEqual(rotatedRow?.encryptedWebhookSecret, originalWebhookSecret);

  const cleared = await f.app.inject({
    method: "PATCH",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { personalChannels: { gotify: { token: null } } },
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().personalChannels.gotify.enabled, false);
  assert.equal(cleared.json().personalChannels.gotify.configured, false);
});

void test("push subscription routes upsert the authenticated user's endpoint and scope deletion", async () => {
  const f = await seed();
  await enableOrgPush(f.owner.clientId);
  const endpoint = "https://push.example.test/subscriptions/member-1";

  const firstPut = await f.app.inject({
    method: "PUT",
    url: "/notifications/push/subscription",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: {
      endpoint,
      expirationTime: null,
      deviceLabel: "Pixel 9",
      contentEncoding: "aes128gcm",
      keys: {
        p256dh: pushKeys.p256dh,
        auth: pushKeys.auth,
      },
    },
  });
  assert.equal(firstPut.statusCode, 204);

  const secondPut = await f.app.inject({
    method: "PUT",
    url: "/notifications/push/subscription",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: {
      endpoint,
      expirationTime: null,
      deviceLabel: "Pixel 9 Pro",
      contentEncoding: "aesgcm",
      keys: {
        p256dh: updatedPushKeys.p256dh,
        auth: updatedPushKeys.auth,
      },
    },
  });
  assert.equal(secondPut.statusCode, 204);

  const rows = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.userId, f.member.id);
  assert.equal(rows[0]?.clientId, f.owner.clientId);
  assert.equal(rows[0]?.deviceLabel, "Pixel 9 Pro");
  assert.equal(rows[0]?.contentEncoding, "aesgcm");
  assert.equal(rows[0]?.keyP256dh, updatedPushKeys.p256dh);
  assert.equal(rows[0]?.keyAuth, updatedPushKeys.auth);

  const [registrationOrg] = await db.insert(clients).values({ name: "Registration org" }).returning();
  await db.update(pushSubscriptions).set({ clientId: registrationOrg!.id }).where(eq(pushSubscriptions.endpoint, endpoint));

  const deleteByOther = await f.app.inject({
    method: "DELETE",
    url: "/notifications/push/subscription",
    headers: { authorization: `Bearer ${f.otherToken}` },
    payload: { endpoint },
  });
  assert.equal(deleteByOther.statusCode, 204);

  const stillThere = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  assert.equal(stillThere.length, 1);

  const deleteByOwner = await f.app.inject({
    method: "DELETE",
    url: "/notifications/push/subscription",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { endpoint },
  });
  assert.equal(deleteByOwner.statusCode, 204);

  const deleted = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  assert.equal(deleted.length, 0);
});

void test("push registration is identity-wide even when the active organisation has push disabled", async () => {
  const f = await seed();
  await ensureSystemWebPushConfig();
  await db.update(clients).set({ pushEnabled: false }).where(eq(clients.id, f.owner.clientId));

  const response = await f.app.inject({
    method: "PUT",
    url: "/notifications/push/subscription",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: {
      endpoint: "https://push.example.test/subscriptions/org-disabled-registration",
      keys: { p256dh: pushKeys.p256dh, auth: pushKeys.auth },
    },
  });

  assert.equal(response.statusCode, 204, response.body);
  assert.equal(await db.$count(pushSubscriptions, eq(pushSubscriptions.userId, f.member.id)), 1);
});

void test("subscription rotation requires the old push auth secret and updates the durable endpoint", async () => {
  const f = await seed();
  await ensureSystemWebPushConfig();
  await db.insert(pushSubscriptions).values({
    clientId: f.owner.clientId,
    userId: f.member.id,
    endpoint: "https://push.example.test/subscriptions/rotating-old",
    keyP256dh: "old-p256dh",
    keyAuth: "old-auth",
  });
  const payload = {
    oldEndpoint: "https://push.example.test/subscriptions/rotating-old",
    endpoint: "https://push.example.test/subscriptions/rotating-new",
    keys: { p256dh: updatedPushKeys.p256dh, auth: updatedPushKeys.auth },
  };

  const rejected = await f.app.inject({
    method: "POST",
    url: "/notifications/push/subscription-refresh",
    payload: { ...payload, oldAuth: "wrong-auth" },
  });
  assert.equal(rejected.statusCode, 404);

  const refreshed = await f.app.inject({
    method: "POST",
    url: "/notifications/push/subscription-refresh",
    payload: { ...payload, oldAuth: "old-auth" },
  });
  assert.equal(refreshed.statusCode, 204, refreshed.body);
  const [subscription] = await db.select().from(pushSubscriptions).where(eq(
    pushSubscriptions.endpoint,
    "https://push.example.test/subscriptions/rotating-new",
  ));
  assert.equal(subscription?.keyP256dh, updatedPushKeys.p256dh);
  assert.equal(subscription?.keyAuth, updatedPushKeys.auth);
});

void test("subscription rotation is throttled per IP before the subscription lookup", async () => {
  const f = await seed();
  await ensureSystemWebPushConfig();
  const payload = {
    oldEndpoint: "https://push.example.test/subscriptions/unknown",
    oldAuth: "unknown-auth",
    endpoint: "https://push.example.test/subscriptions/unknown-new",
    keys: { p256dh: updatedPushKeys.p256dh, auth: updatedPushKeys.auth },
  };
  const remoteAddress = "198.51.100.70";
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    const missed = await f.app.inject({ method: "POST", url: "/notifications/push/subscription-refresh", remoteAddress, payload });
    assert.equal(missed.statusCode, 404, `attempt ${attempt}: ${missed.body}`);
  }
  const limited = await f.app.inject({ method: "POST", url: "/notifications/push/subscription-refresh", remoteAddress, payload });
  assert.equal(limited.statusCode, 429);
  assert.ok(limited.headers["retry-after"]);
  // Buckets are per IP, so another client is unaffected.
  const other = await f.app.inject({ method: "POST", url: "/notifications/push/subscription-refresh", remoteAddress: "198.51.100.71", payload });
  assert.equal(other.statusCode, 404);
});

void test("push test sends the authenticated user's active subscriptions", async () => {
  const f = await seed();
  await enableOrgPush(f.owner.clientId);
  const send = mock.method(webPushClient, "sendNotification", async () => undefined as never);
  try {
    await db.insert(pushSubscriptions).values([
      {
        clientId: f.owner.clientId,
        userId: f.member.id,
        endpoint: "https://push.example.test/subscriptions/member-delivery",
        keyP256dh: pushKeys.p256dh,
        keyAuth: pushKeys.auth,
        contentEncoding: "aes128gcm",
      },
      {
        clientId: f.owner.clientId,
        userId: f.member.id,
        endpoint: "https://push.example.test/subscriptions/member-delivery-2",
        keyP256dh: "member-p256dh-2",
        keyAuth: "member-auth-2",
        contentEncoding: "aes128gcm",
      },
    ]);
    const [otherRegistrationOrg] = await db.insert(clients).values({ name: "Other registration org" }).returning();
    await db.update(pushSubscriptions).set({ clientId: otherRegistrationOrg!.id }).where(eq(
      pushSubscriptions.endpoint,
      "https://push.example.test/subscriptions/member-delivery-2",
    ));

    const res = await f.app.inject({
      method: "POST",
      url: "/notifications/push/test",
      headers: { authorization: `Bearer ${f.memberToken}` },
      payload: {
        title: "Kanera push smoke test",
        body: "If you see this, Web Push is working.",
        url: "/my-cards",
      },
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {
      attempted: 2,
      delivered: 2,
      disabled: 0,
      failed: 0,
    });
    assert.equal(send.mock.calls.length, 2);
    assert.deepEqual(send.mock.calls[0]?.arguments[2], {
      TTL: 86_400,
      urgency: "high",
      timeout: 10_000,
      contentEncoding: "aes128gcm",
    });
    assert.deepEqual(JSON.parse(send.mock.calls[0]?.arguments[1] as string), {
      notification: {
        title: "Kanera push smoke test",
        body: "If you see this, Web Push is working.",
        icon: "/assets/favicon/android-chrome-192x192.png",
        badge: "/assets/favicon/notification-badge.png",
        tag: "kanera:notifications:test",
        renotify: true,
        data: {
          kind: "test",
          onActionClick: {
            default: {
              operation: "navigateLastFocusedOrOpen",
              url: "/my-cards",
            },
          },
        },
      },
    });
    const [auditRow] = await db.select().from(pushQueue).where(eq(pushQueue.reason, "test"));
    assert.equal(auditRow?.status, "success");
    assert.equal(auditRow?.processingLeaseExpiresAt, null);
    assert.ok(auditRow?.sentAt);
  } finally {
    send.mock.restore();
  }
});

void test("push test disables subscriptions rejected as gone", async () => {
  const f = await seed();
  await enableOrgPush(f.owner.clientId);
  const send = mock.method(webPushClient, "sendNotification", async () => {
    throw Object.assign(new Error("gone"), { statusCode: 410, body: "expired" });
  });
  try {
    const [subscription] = await db
      .insert(pushSubscriptions)
      .values({
        clientId: f.owner.clientId,
        userId: f.member.id,
        endpoint: "https://push.example.test/subscriptions/member-gone",
        keyP256dh: pushKeys.p256dh,
        keyAuth: pushKeys.auth,
      })
      .returning();

    const res = await f.app.inject({
      method: "POST",
      url: "/notifications/push/test",
      headers: { authorization: `Bearer ${f.memberToken}` },
      payload: {},
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {
      attempted: 1,
      delivered: 0,
      disabled: 1,
      failed: 0,
    });

    const [updated] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, subscription!.id)).limit(1);
    assert.ok(updated?.disabledAt);
    assert.equal(updated?.failureCount, 1);
    assert.equal(updated?.lastError, "status=410: gone: expired");
  } finally {
    send.mock.restore();
  }
});

void test("the watched-activity opt-in round-trips and survives unrelated settings patches", async () => {
  const f = await seed();

  const enabled = await f.app.inject({
    method: "PATCH",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { watchedActivityOutbound: true },
  });
  assert.equal(enabled.statusCode, 200);
  assert.equal(enabled.json<{ watchedActivityOutbound: boolean }>().watchedActivityOutbound, true);

  // The PATCH handler merges field by field, so an unrelated write must not reset the column.
  const unrelated = await f.app.inject({
    method: "PATCH",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
    payload: { types: { cardAssigned: { email: false } } },
  });
  assert.equal(unrelated.statusCode, 200);
  assert.equal(unrelated.json<{ watchedActivityOutbound: boolean }>().watchedActivityOutbound, true);

  const reloaded = await f.app.inject({
    method: "GET",
    url: "/notifications/settings",
    headers: { authorization: `Bearer ${f.memberToken}` },
  });
  assert.equal(reloaded.statusCode, 200);
  assert.equal(reloaded.json<{ watchedActivityOutbound: boolean }>().watchedActivityOutbound, true);
});
