import { outboundHttpClient } from "../../lib/outbound-http.js";
import "../../test/setup.integration.js";
import { customFields, supportSessions, webhookEndpoints, workspaceApiKeys } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { decryptSecret } from "../../lib/secrets.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { createAdmin } from "../../test/admin-fixtures.js";

type WorkspaceResponse = { id: string };

void test("workspace admins can configure chat destinations without exposing credentials", async () => {
  const app = await buildIntegrationServer();
  const { accessToken } = await signupOwner(app, { orgName: "Acme Chat", email: "chat-owner@example.com", displayName: "Owner User" });
  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Product" },
  });
  const workspace = workspaceCreated.json<WorkspaceResponse>();
  const [priority] = await db.insert(customFields).values({
    workspaceId: workspace.id,
    name: "Priority",
    type: "select",
    position: "1000.0000000000",
  }).returning();
  assert.ok(priority);

  const created = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/chat-destinations`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {
      provider: "slack",
      name: "#product-updates",
      eventTypes: ["card_created", "priority_changed"],
      priorityFieldId: priority.id,
      credentials: { webhookUrl: "https://hooks.slack.com/services/T/B/secret" },
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const createdBody = created.json<{ id: string; provider: string; priorityFieldId: string; connectionSummary: string; encryptedConfig?: string; url?: string }>();
  assert.equal(createdBody.provider, "slack");
  assert.equal(createdBody.priorityFieldId, priority.id);
  assert.equal(createdBody.connectionSummary, "Webhook configured");
  assert.equal(createdBody.encryptedConfig, undefined);
  assert.equal(createdBody.url, undefined);

  const [stored] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, createdBody.id));
  assert.ok(stored?.encryptedConfig);
  assert.doesNotMatch(stored.encryptedConfig, /hooks\.slack/);
  assert.deepEqual(JSON.parse(decryptSecret(stored.encryptedConfig)), { webhookUrl: "https://hooks.slack.com/services/T/B/secret" });

  const listed = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/chat-destinations`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json<unknown[]>().length, 1);

  const genericList = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/webhooks`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(genericList.statusCode, 200);
  assert.deepEqual(genericList.json<unknown[]>(), []);

  const originalFetch = outboundHttpClient.fetch;
  let deliveredBody = "";
  outboundHttpClient.fetch = async (_input, init) => {
    deliveredBody = typeof init?.body === "string" ? init.body : "";
    return new Response("ok", { status: 200 });
  };
  try {
    const testDelivery = await app.inject({
      method: "POST",
      url: `/workspaces/${workspace.id}/chat-destinations/${createdBody.id}/test`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    assert.equal(testDelivery.statusCode, 201, testDelivery.body);
    assert.equal(testDelivery.json<{ status: string; eventType: string }>().status, "success");
    assert.equal(testDelivery.json<{ status: string; eventType: string }>().eventType, "chat:test");
    assert.match(deliveredBody, /connected and ready/);
    assert.doesNotMatch(deliveredBody, /hooks\.slack/);
  } finally {
    outboundHttpClient.fetch = originalFetch;
  }

  const invalidPriority = await app.inject({
    method: "PATCH",
    url: `/workspaces/${workspace.id}/chat-destinations/${createdBody.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { eventTypes: ["priority_changed"], priorityFieldId: null },
  });
  assert.equal(invalidPriority.statusCode, 400);
});

/**
 * Failure mode: a support session minted a workspace API key or an agent connection, leaving a
 * long-lived secret behind after the session ended.
 */
void test("only a person's own session can mint workspace keys and agent connections", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { seed: "credential-minting" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Ops" } });
  assert.equal(created.statusCode, 201, created.body);
  const workspaceId = created.json<{ id: string }>().id;

  const adminKey = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/api-keys`, headers: owner.auth, payload: { name: "Admin key", scope: "admin" } });
  assert.equal(adminKey.statusCode, 201, adminKey.body);

  const adminId = await createAdmin("ops@example.test", "admin-password");
  const [session] = await db.insert(supportSessions).values({
    adminUserId: adminId,
    adminEmail: "ops@example.test",
    targetClientId: owner.user.clientId,
    targetOrgName: owner.orgName,
    targetUserId: owner.user.id,
    targetUserEmail: owner.email,
    reason: "help set up",
    expiresAt: new Date(Date.now() + 60 * 60_000),
  }).returning();
  assert.ok(session);
  const supportToken = app.jwt.sign({
    sub: owner.user.id,
    cid: owner.user.clientId,
    role: "owner",
    authKind: "support",
    support: { sessionId: session.id, byAdminId: adminId, byEmail: "ops@example.test" },
  });
  const support = { authorization: `Bearer ${supportToken}` };
  const sessionWorks = await app.inject({ method: "GET", url: `/workspaces/${workspaceId}/api-keys`, headers: support });
  assert.equal(sessionWorks.statusCode, 200, sessionWorks.body);

  for (const url of [`/workspaces/${workspaceId}/api-keys`, `/workspaces/${workspaceId}/agent-connections`]) {
    const refused = await app.inject({ method: "POST", url, headers: support, payload: { name: "Outlives the session", scope: "write" } });
    assert.equal(refused.statusCode, 403, `${url}: ${refused.body}`);
  }
  const keys = await db.select({ name: workspaceApiKeys.name }).from(workspaceApiKeys).where(eq(workspaceApiKeys.workspaceId, workspaceId));
  assert.deepEqual(keys.map((key) => key.name), ["Admin key"]);
});
