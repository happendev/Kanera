import "../test/setup.integration.js";
import { activityEvents, boards, cardAssignees, cards, clientMembers, clients, comments, lists, notifications, oauthGrants, oauthTokens, workspaceMembers, workspaces } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { buildPublicApiServer } from "../public-api-server.js";
import { db } from "../db.js";
import { waitForNotificationFanoutForTests } from "../lib/notifications.js";
import { hashOpaqueToken } from "../lib/tokens.js";
import { buildIntegrationServer } from "../test/integration.js";

const MCP_RESOURCE = "http://localhost:3002/mcp";

async function delegate(publicApi: Awaited<ReturnType<typeof buildPublicApiServer>>, accessToken: string) {
  const response = await publicApi.inject({
    method: "POST",
    url: "/oauth/mcp/delegate",
    headers: { "x-kanera-mcp-secret": process.env.MCP_INTERNAL_SECRET! },
    payload: { token: accessToken, resource: MCP_RESOURCE },
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json<{ accessToken: string }>().accessToken;
}

function form(values: Record<string, string>) {
  return { headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams(values).toString() };
}

async function ownerFixture() {
  const app = await buildIntegrationServer();
  const suffix = randomUUID();
  const signup = await app.inject({
    method: "POST", url: "/auth/signup",
    payload: { orgName: `Agent OAuth ${suffix}`, email: `agent-oauth-${suffix}@example.com`, password: "Abc12345", displayName: "Agent Owner" },
  });
  assert.equal(signup.statusCode, 200);
  const auth = signup.json<{ accessToken: string; user: { id: string } }>();
  const workspaceResponse = await app.inject({
    method: "POST", url: "/workspaces", headers: { authorization: `Bearer ${auth.accessToken}` }, payload: { name: "Agent workspace" },
  });
  assert.equal(workspaceResponse.statusCode, 201);
  return { app, accessToken: auth.accessToken, userId: auth.user.id, workspaceId: workspaceResponse.json<{ id: string }>().id };
}

async function addSecondOrganisation(userId: string) {
  const [client] = await db.insert(clients).values({ name: "OAuth second organisation" }).returning();
  await db.insert(clientMembers).values({ clientId: client!.id, userId, clientRole: "owner" });
  const [workspace] = await db.insert(workspaces).values({
    clientId: client!.id,
    name: "OAuth second workspace",
    cardKeyPrefix: "OAUTHB",
  }).returning();
  await db.insert(workspaceMembers).values({ workspaceId: workspace!.id, userId, role: "admin" });
  const [list] = await db.insert(lists).values({ workspaceId: workspace!.id, name: "Queue", position: "1000.0000000000" }).returning();
  const [board] = await db.insert(boards).values({ workspaceId: workspace!.id, name: "OAuth second board", position: "1000.0000000000" }).returning();
  const [card] = await db.insert(cards).values({
    boardId: board!.id,
    listId: list!.id,
    title: "OAuth cross-organisation card",
    position: "1000.0000000000",
    createdById: userId,
  }).returning();
  return { client: client!, workspace: workspace!, card: card! };
}

void test("OAuth authorization-code, refresh rotation, and service client flows", async () => {
  const fixture = await ownerFixture();
  const publicApi = await buildPublicApiServer({ logger: false, rateLimit: { enabled: false } });
  try {
    const metadata = await publicApi.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
    assert.equal(metadata.statusCode, 200);
    assert.equal(metadata.json<{ code_challenge_methods_supported: string[] }>().code_challenge_methods_supported[0], "S256");

    const claudeRedirectUri = "https://claude.ai/api/mcp/auth_callback";
    const registered = await publicApi.inject({
      method: "POST", url: "/oauth/register",
      payload: {
        client_name: "Claude-compatible test agent",
        redirect_uris: [claudeRedirectUri, "http://127.0.0.1:33418/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        application_type: "web",
        scope: "kanera:read",
      },
    });
    assert.equal(registered.statusCode, 201);
    const registration = registered.json<{
      client_id: string;
      response_types: string[];
      application_type: string;
      scope: string;
    }>();
    assert.deepEqual(registration.response_types, ["code"]);
    assert.equal(registration.application_type, "web");
    assert.equal(registration.scope, "kanera:read kanera:write");
    const clientId = registration.client_id;

    const missingResource = await fixture.app.inject({
      method: "GET",
      url: `/oauth/authorize/context?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: claudeRedirectUri,
        code_challenge: "x".repeat(43),
        code_challenge_method: "S256",
      }).toString()}`,
      headers: { authorization: `Bearer ${fixture.accessToken}` },
    });
    assert.equal(missingResource.statusCode, 400, "authorization requests require an MCP resource");
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authorization = {
      response_type: "code", client_id: clientId, redirect_uri: claudeRedirectUri,
      code_challenge: challenge, code_challenge_method: "S256", scope: "kanera:read kanera:write offline_access", state: "test-state", resource: MCP_RESOURCE,
    };
    const context = await fixture.app.inject({ method: "GET", url: `/oauth/authorize/context?${new URLSearchParams(authorization).toString()}`, headers: { authorization: `Bearer ${fixture.accessToken}` } });
    assert.equal(context.statusCode, 200);
    assert.deepEqual(context.json<{ clientName: string; redirectOrigin: string; isLoopbackRedirect: boolean }>(), {
      clientName: "Claude-compatible test agent",
      scopes: ["kanera:read", "kanera:write", "offline_access"],
      redirectUri: claudeRedirectUri,
      redirectOrigin: "https://claude.ai",
      isLoopbackRedirect: false,
      resource: MCP_RESOURCE,
    });
    // Hosts that reject dotted tool names connect to the MCP address with ?tool_names=underscore
    // and may send it as the resource; it must bind to the plain resource the bridge exchanges.
    // Any other query still names a different resource.
    const flaggedContext = await fixture.app.inject({ method: "GET", url: `/oauth/authorize/context?${new URLSearchParams({ ...authorization, resource: `${MCP_RESOURCE}?tool_names=underscore` }).toString()}`, headers: { authorization: `Bearer ${fixture.accessToken}` } });
    assert.equal(flaggedContext.statusCode, 200);
    assert.equal(flaggedContext.json<{ resource: string }>().resource, MCP_RESOURCE);
    const otherQuery = await fixture.app.inject({ method: "GET", url: `/oauth/authorize/context?${new URLSearchParams({ ...authorization, resource: `${MCP_RESOURCE}?tenant=other` }).toString()}`, headers: { authorization: `Bearer ${fixture.accessToken}` } });
    assert.equal(otherQuery.statusCode, 400);

    const denied = await fixture.app.inject({
      method: "POST",
      url: "/oauth/authorize/deny",
      headers: { authorization: `Bearer ${fixture.accessToken}` },
      payload: authorization,
    });
    assert.equal(denied.statusCode, 200);
    const denial = denied.json<{ redirectUrl: string; redirectOrigin: string; isLoopbackRedirect: boolean }>();
    const denialRedirect = new URL(denial.redirectUrl);
    assert.equal(denialRedirect.origin, "https://claude.ai");
    assert.equal(denialRedirect.searchParams.get("error"), "access_denied");
    assert.equal(denialRedirect.searchParams.get("state"), "test-state");
    assert.equal(denial.redirectOrigin, "https://claude.ai");
    assert.equal(denial.isLoopbackRedirect, false);

    const mismatchedDenial = await fixture.app.inject({
      method: "POST",
      url: "/oauth/authorize/deny",
      headers: { authorization: `Bearer ${fixture.accessToken}` },
      payload: { ...authorization, redirect_uri: "https://attacker.example/callback" },
    });
    assert.equal(mismatchedDenial.statusCode, 400);

    const consent = await fixture.app.inject({ method: "POST", url: "/oauth/authorize/consent", headers: { authorization: `Bearer ${fixture.accessToken}` }, payload: authorization });
    assert.equal(consent.statusCode, 200);
    const redirect = new URL(consent.json<{ redirectUrl: string }>().redirectUrl);
    assert.equal(redirect.searchParams.get("state"), "test-state");
    const code = redirect.searchParams.get("code");
    assert.ok(code);

    const mismatchedExchange = await publicApi.inject({
      method: "POST",
      url: "/oauth/token",
      ...form({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        redirect_uri: authorization.redirect_uri,
        code_verifier: verifier,
        resource: "https://agent.example/not-kanera",
      }),
    });
    assert.equal(mismatchedExchange.statusCode, 400);
    assert.equal(mismatchedExchange.json<{ error: string }>().error, "invalid_target");

    const exchangeRequest = () => publicApi.inject({ method: "POST", url: "/oauth/token", ...form({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: authorization.redirect_uri, code_verifier: verifier, resource: MCP_RESOURCE }) });
    const exchangeAttempts = await Promise.all([exchangeRequest(), exchangeRequest()]);
    assert.deepEqual(exchangeAttempts.map((attempt) => attempt.statusCode).sort(), [200, 401], "one authorization code can mint only one token family under concurrency");
    const exchanged = exchangeAttempts.find((attempt) => attempt.statusCode === 200)!;
    assert.equal(exchanged.statusCode, 200);
    const first = exchanged.json<{ access_token: string; refresh_token: string; expires_in: number }>();
    assert.match(first.access_token, /^kanera_mcp_/);
    assert.equal(first.expires_in, 900);

    const directWorkspaceList = await publicApi.inject({ method: "GET", url: "/api/v1/workspaces", headers: { authorization: `Bearer ${first.access_token}` } });
    assert.equal(directWorkspaceList.statusCode, 401, "MCP-audience token is not a public API bearer token");
    const delegatedAccessToken = await delegate(publicApi, first.access_token);
    const secondOrganisation = await addSecondOrganisation(fixture.userId);
    const workspaceList = await publicApi.inject({ method: "GET", url: "/api/v1/workspaces", headers: { authorization: `Bearer ${delegatedAccessToken}` } });
    assert.equal(workspaceList.statusCode, 200);
    assert.ok(workspaceList.json<Array<{ id: string }>>().some((workspace) => workspace.id === secondOrganisation.workspace.id));

    const crossOrganisationUpdate = await publicApi.inject({
      method: "PATCH",
      url: `/api/v1/cards/${secondOrganisation.card.id}`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { title: "Updated through the same MCP authorization" },
    });
    assert.equal(crossOrganisationUpdate.statusCode, 200, crossOrganisationUpdate.body);

    // Interactive write grants act as their owner. Keep the public-API permission checks as the
    // authority so an owner's live organisation/workspace admin role also governs MCP admin tools.
    const oauthWorkspaceCreated = await publicApi.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { name: "OAuth-created workspace" },
    });
    assert.equal(oauthWorkspaceCreated.statusCode, 201);

    const oauthBoardCreated = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${fixture.workspaceId}/boards`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { name: "OAuth admin board", description: "Managed by an agent" },
    });
    assert.equal(oauthBoardCreated.statusCode, 201);
    const oauthBoard = oauthBoardCreated.json<{ id: string }>();

    const oauthListCreated = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${fixture.workspaceId}/lists`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { name: "Agent queue" },
    });
    assert.equal(oauthListCreated.statusCode, 201);
    const oauthList = oauthListCreated.json<{ id: string }>();
    const oauthListRenamed = await publicApi.inject({
      method: "PATCH",
      url: `/api/v1/lists/${oauthList.id}`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { name: "Agent ready" },
    });
    assert.equal(oauthListRenamed.statusCode, 200);
    assert.equal(oauthListRenamed.json<{ name: string }>().name, "Agent ready");

    const oauthFieldCreated = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${fixture.workspaceId}/custom-fields`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { name: "Agent priority", type: "select", options: [{ label: "High" }] },
    });
    assert.equal(oauthFieldCreated.statusCode, 201);
    const oauthField = oauthFieldCreated.json<{ id: string }>();
    const oauthOptionCreated = await publicApi.inject({
      method: "POST",
      url: `/api/v1/custom-fields/${oauthField.id}/options`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { label: "Normal" },
    });
    assert.equal(oauthOptionCreated.statusCode, 201);

    const oauthLabelCreated = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${fixture.workspaceId}/card-labels`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { name: "Agent managed" },
    });
    assert.equal(oauthLabelCreated.statusCode, 201);

    const [list] = await db.select().from(lists).where(eq(lists.workspaceId, fixture.workspaceId)).limit(1);
    assert.ok(list);
    const [card] = await db.insert(cards).values({
      boardId: oauthBoard.id,
      listId: list.id,
      title: "Comment through OAuth",
      position: "1000.0000000000",
      createdById: fixture.userId,
    }).returning();
    assert.ok(card);
    // The owner is assigned so they qualify as a notification recipient for their own agent's comment.
    await db.insert(cardAssignees).values({ cardId: card.id, userId: fixture.userId });
    const createdComment = await publicApi.inject({
      method: "POST",
      url: `/api/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
      payload: { body: "Comment from a personal OAuth connection" },
    });
    assert.equal(createdComment.statusCode, 201);
    // An interactive agent grant acts *for* the user but is recorded as the agent: the comment
    // belongs to the person (authorId) yet is labelled agent-written with the OAuth client's name.
    const oauthComment = createdComment.json<{ id: string; authorId: string; authorKind: string; apiKeyId: string | null; agentName: string | null; authorName: string }>();
    assert.equal(oauthComment.authorKind, "agent");
    assert.equal(oauthComment.authorId, fixture.userId);
    assert.equal(oauthComment.agentName, "Claude-compatible test agent");
    assert.equal(oauthComment.apiKeyId, null);
    const [storedComment] = await db.select().from(comments).where(eq(comments.id, oauthComment.id)).limit(1);
    assert.equal(storedComment?.apiKeyId, null);
    assert.ok(storedComment?.agentGrantId, "agent comments reference the grant they were made through");
    const [commentActivity] = await db.select().from(activityEvents)
      .where(eq(activityEvents.entityId, oauthComment.id)).limit(1);
    assert.equal(commentActivity?.actorKind, "agent");
    assert.equal(commentActivity?.actorId, fixture.userId);
    assert.equal(commentActivity?.agentGrantId, storedComment?.agentGrantId);
    assert.equal(commentActivity?.agentName, "Claude-compatible test agent");
    // The person is NOT self-suppressed for their agent's actions: what the agent did on their
    // behalf is exactly what they need to review.
    await waitForNotificationFanoutForTests();
    const ownerNotifications = await db.select().from(notifications)
      .where(eq(notifications.activityId, commentActivity!.id));
    assert.ok(ownerNotifications.some((row) => row.userId === fixture.userId), "the owner is notified about their own agent's comment");
    // The owner can still edit their agent's comment.
    const editedByOwner = await fixture.app.inject({
      method: "PATCH",
      url: `/comments/${oauthComment.id}`,
      headers: { authorization: `Bearer ${fixture.accessToken}` },
      payload: { body: "Edited by the person the agent acted for" },
    });
    assert.equal(editedByOwner.statusCode, 200, editedByOwner.body);

    const narrowedVerifier = randomBytes(48).toString("base64url");
    const narrowedAuthorization = {
      ...authorization,
      code_challenge: createHash("sha256").update(narrowedVerifier).digest("base64url"),
      scope: "kanera:read",
      state: "client-requested-read-state",
    };
    const normalizedAuthorizationRedirect = await publicApi.inject({
      method: "GET",
      url: `/oauth/authorize?${new URLSearchParams(narrowedAuthorization).toString()}`,
    });
    assert.equal(normalizedAuthorizationRedirect.statusCode, 302);
    const consentLocation = new URL(normalizedAuthorizationRedirect.headers.location!);
    assert.equal(consentLocation.searchParams.get("scope"), "kanera:read kanera:write");
    const narrowedContext = await fixture.app.inject({
      method: "GET",
      url: `/oauth/authorize/context?${new URLSearchParams(narrowedAuthorization).toString()}`,
      headers: { authorization: `Bearer ${fixture.accessToken}` },
    });
    assert.equal(narrowedContext.statusCode, 200);
    assert.deepEqual(narrowedContext.json<{ scopes: string[] }>().scopes, ["kanera:read", "kanera:write"]);
    const narrowedConsent = await fixture.app.inject({
      method: "POST",
      url: "/oauth/authorize/consent",
      headers: { authorization: `Bearer ${fixture.accessToken}` },
      payload: narrowedAuthorization,
    });
    assert.equal(narrowedConsent.statusCode, 200);
    const narrowedCode = new URL(narrowedConsent.json<{ redirectUrl: string }>().redirectUrl).searchParams.get("code");
    assert.ok(narrowedCode);
    const narrowedExchange = await publicApi.inject({
      method: "POST",
      url: "/oauth/token",
      ...form({ grant_type: "authorization_code", client_id: clientId, code: narrowedCode, redirect_uri: authorization.redirect_uri, code_verifier: narrowedVerifier, resource: MCP_RESOURCE }),
    });
    assert.equal(narrowedExchange.statusCode, 200);
    const narrowedToken = narrowedExchange.json<{ access_token: string; refresh_token: string; scope: string }>();
    assert.equal(narrowedToken.scope, "kanera:read kanera:write");
    assert.match(narrowedToken.refresh_token, /^kanera_refresh_/);
    // Simulate an access token minted before full interactive scopes became mandatory. Delegation
    // must apply the current MCP policy immediately instead of waiting for reconnection or refresh.
    await db.update(oauthTokens).set({ scopes: ["kanera:read"] })
      .where(eq(oauthTokens.tokenHash, hashOpaqueToken(narrowedToken.access_token)));
    const narrowedDelegation = await delegate(publicApi, narrowedToken.access_token);
    const narrowedCommentAttempt = await publicApi.inject({
      method: "POST",
      url: `/api/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${narrowedDelegation}` },
      payload: { body: "Created even when the client requested only the read scope" },
    });
    assert.equal(narrowedCommentAttempt.statusCode, 201, narrowedCommentAttempt.body);
    const narrowedAdminAttempt = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${fixture.workspaceId}/lists`,
      headers: { authorization: `Bearer ${narrowedDelegation}` },
      payload: { name: "Created from normalized MCP scopes" },
    });
    assert.equal(narrowedAdminAttempt.statusCode, 201, narrowedAdminAttempt.body);

    const refreshRequest = () => publicApi.inject({ method: "POST", url: "/oauth/token", ...form({ grant_type: "refresh_token", client_id: clientId, refresh_token: first.refresh_token, resource: MCP_RESOURCE }) });
    const refreshAttempts = await Promise.all([refreshRequest(), refreshRequest()]);
    assert.deepEqual(refreshAttempts.map((attempt) => attempt.statusCode).sort(), [200, 401], "concurrent refresh reuse is detected and cannot mint two live families");
    const refreshed = refreshAttempts.find((attempt) => attempt.statusCode === 200)!;
    const second = refreshed.json<{ refresh_token: string }>();
    assert.notEqual(second.refresh_token, first.refresh_token);
    const reused = await refreshRequest();
    assert.equal(reused.statusCode, 401);
    // RFC 8707 leaves `resource` optional on refresh (Antigravity omits it), but a resource that is
    // sent must still be Kanera's MCP resource.
    const wrongResourceRefresh = await publicApi.inject({ method: "POST", url: "/oauth/token", ...form({ grant_type: "refresh_token", client_id: clientId, refresh_token: narrowedToken.refresh_token, resource: "https://other.example.test/mcp" }) });
    assert.equal(wrongResourceRefresh.statusCode, 400);
    assert.equal(wrongResourceRefresh.json<{ error: string }>().error, "invalid_target");
    const refreshWithoutResource = await publicApi.inject({ method: "POST", url: "/oauth/token", ...form({ grant_type: "refresh_token", client_id: clientId, refresh_token: narrowedToken.refresh_token }) });
    assert.equal(refreshWithoutResource.statusCode, 200, refreshWithoutResource.body);
    assert.match(refreshWithoutResource.json<{ access_token: string }>().access_token, /^kanera_mcp_/);

    const service = await fixture.app.inject({
      method: "POST", url: `/workspaces/${fixture.workspaceId}/agent-connections`, headers: { authorization: `Bearer ${fixture.accessToken}` }, payload: { name: "CI agent", scope: "write" },
    });
    assert.equal(service.statusCode, 201);
    const serviceCredential = service.json<{ clientId: string; clientSecret: string }>();
    const serviceToken = await publicApi.inject({
      method: "POST", url: "/oauth/token",
      ...form({ grant_type: "client_credentials", client_id: serviceCredential.clientId, client_secret: serviceCredential.clientSecret, scope: "kanera:write", resource: MCP_RESOURCE }),
    });
    assert.equal(serviceToken.statusCode, 200);
    const serviceAccessToken = serviceToken.json<{ access_token: string }>().access_token;
    assert.match(serviceAccessToken, /^kanera_mcp_/);
    const serviceDelegation = await delegate(publicApi, serviceAccessToken);
    const pinnedWorkspaceUpdate = await publicApi.inject({
      method: "PATCH",
      url: `/api/v1/cards/${card.id}`,
      headers: { authorization: `Bearer ${serviceDelegation}` },
      payload: { title: "Updated by the pinned service connection" },
    });
    assert.equal(pinnedWorkspaceUpdate.statusCode, 200, pinnedWorkspaceUpdate.body);
    const serviceCrossOrganisationAttempt = await publicApi.inject({
      method: "PATCH",
      url: `/api/v1/cards/${secondOrganisation.card.id}`,
      headers: { authorization: `Bearer ${serviceDelegation}` },
      payload: { title: "Must remain unchanged" },
    });
    assert.equal(serviceCrossOrganisationAttempt.statusCode, 403, serviceCrossOrganisationAttempt.body);
  } finally {
    await Promise.all([publicApi.close(), fixture.app.close()]);
  }
});

void test("OAuth device authorization supports polling, approval, replay protection, and denial", async () => {
  const fixture = await ownerFixture();
  const publicApi = await buildPublicApiServer({ logger: false, rateLimit: { enabled: false } });
  const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
  try {
    const metadata = await publicApi.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
    assert.equal(metadata.statusCode, 200);
    const discovery = metadata.json<{ device_authorization_endpoint: string; grant_types_supported: string[] }>();
    assert.equal(discovery.device_authorization_endpoint.endsWith("/oauth/device/code"), true);
    assert.equal(discovery.grant_types_supported.includes(deviceGrant), true);

    const registered = await publicApi.inject({
      method: "POST",
      url: "/oauth/register",
      payload: {
        client_name: "Headless test agent",
        grant_types: [deviceGrant, "refresh_token"],
        token_endpoint_auth_method: "none",
      },
    });
    assert.equal(registered.statusCode, 201, registered.body);
    const registration = registered.json<{ client_id: string; redirect_uris: string[] }>();
    assert.deepEqual(registration.redirect_uris, []);

    const issued = await publicApi.inject({
      method: "POST",
      url: "/oauth/device/code",
      payload: {
        client_id: registration.client_id,
        scope: "kanera:read kanera:write offline_access",
        resource: MCP_RESOURCE,
      },
    });
    assert.equal(issued.statusCode, 200, issued.body);
    const request = issued.json<{
      device_code: string;
      user_code: string;
      verification_uri: string;
      verification_uri_complete: string;
      expires_in: number;
      interval: number;
    }>();
    assert.match(request.device_code, /^kanera_device_/);
    assert.match(request.user_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(request.expires_in, 600);
    assert.equal(new URL(request.verification_uri_complete).searchParams.get("user_code"), request.user_code);

    const poll = () => publicApi.inject({
      method: "POST",
      url: "/oauth/token",
      ...form({ grant_type: deviceGrant, device_code: request.device_code, client_id: registration.client_id, resource: MCP_RESOURCE }),
    });
    const pending = await poll();
    assert.equal(pending.statusCode, 400);
    assert.equal(pending.json<{ error: string }>().error, "authorization_pending");
    const tooFast = await poll();
    assert.equal(tooFast.statusCode, 400);
    assert.equal(tooFast.json<{ error: string }>().error, "slow_down");

    const context = await fixture.app.inject({
      method: "GET",
      url: `/oauth/device/context?${new URLSearchParams({ user_code: request.user_code }).toString()}`,
      headers: { authorization: `Bearer ${fixture.accessToken}` },
    });
    assert.equal(context.statusCode, 200, context.body);
    assert.equal(context.json<{ clientName: string }>().clientName, "Headless test agent");

    const approved = await fixture.app.inject({
      method: "POST",
      url: "/oauth/device/consent",
      headers: { authorization: `Bearer ${fixture.accessToken}` },
      payload: { user_code: request.user_code, decision: "approve" },
    });
    assert.equal(approved.statusCode, 200, approved.body);
    assert.equal(approved.json<{ approved: boolean }>().approved, true);

    const exchanged = await poll();
    assert.equal(exchanged.statusCode, 200, exchanged.body);
    const tokens = exchanged.json<{ access_token: string; refresh_token: string; expires_in: number }>();
    assert.match(tokens.access_token, /^kanera_mcp_/);
    assert.match(tokens.refresh_token, /^kanera_refresh_/);
    assert.equal(tokens.expires_in, 900);
    const directWorkspaceList = await publicApi.inject({
      method: "GET",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    assert.equal(directWorkspaceList.statusCode, 401);
    const delegatedAccessToken = await delegate(publicApi, tokens.access_token);
    const workspaceList = await publicApi.inject({
      method: "GET",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${delegatedAccessToken}` },
    });
    assert.equal(workspaceList.statusCode, 200);

    const replay = await poll();
    assert.equal(replay.statusCode, 400);
    assert.equal(replay.json<{ error: string }>().error, "expired_token");

    const deniedIssue = await publicApi.inject({
      method: "POST",
      url: "/oauth/device/code",
      payload: { client_id: registration.client_id, scope: "kanera:read", resource: MCP_RESOURCE },
    });
    assert.equal(deniedIssue.statusCode, 200);
    const deniedRequest = deniedIssue.json<{ device_code: string; user_code: string }>();
    const denied = await fixture.app.inject({
      method: "POST",
      url: "/oauth/device/consent",
      headers: { authorization: `Bearer ${fixture.accessToken}` },
      payload: { user_code: deniedRequest.user_code, decision: "deny" },
    });
    assert.equal(denied.statusCode, 200, denied.body);
    const deniedPoll = await publicApi.inject({
      method: "POST",
      url: "/oauth/token",
      ...form({ grant_type: deviceGrant, device_code: deniedRequest.device_code, client_id: registration.client_id, resource: MCP_RESOURCE }),
    });
    assert.equal(deniedPoll.statusCode, 400);
    assert.equal(deniedPoll.json<{ error: string }>().error, "access_denied");
  } finally {
    await Promise.all([publicApi.close(), fixture.app.close()]);
  }
});

// RFC 6749 §2.3.1: a client_secret_basic client sends its id only in the Authorization header, on
// every grant it uses. Requiring `client_id` in the body broke device polling and refresh for it.
void test("client_secret_basic clients poll the device grant and refresh with HTTP Basic alone", async () => {
  const fixture = await ownerFixture();
  const publicApi = await buildPublicApiServer({ logger: false, rateLimit: { enabled: false } });
  const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
  const register = async () => {
    const registered = await publicApi.inject({
      method: "POST", url: "/oauth/register",
      payload: { client_name: "Basic auth agent", grant_types: [deviceGrant, "refresh_token"], token_endpoint_auth_method: "client_secret_basic" },
    });
    assert.equal(registered.statusCode, 201, registered.body);
    const client = registered.json<{ client_id: string; client_secret: string }>();
    return { ...client, basic: `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString("base64")}` };
  };
  const token = (authorization: string, values: Record<string, string>) => publicApi.inject({
    method: "POST", url: "/oauth/token",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization },
    payload: new URLSearchParams({ resource: MCP_RESOURCE, ...values }).toString(),
  });
  try {
    const client = await register();
    const issued = await publicApi.inject({
      method: "POST", url: "/oauth/device/code",
      headers: { authorization: client.basic },
      payload: { scope: "kanera:read kanera:write offline_access", resource: MCP_RESOURCE },
    });
    assert.equal(issued.statusCode, 200, issued.body);
    const request = issued.json<{ device_code: string; user_code: string }>();

    const pending = await token(client.basic, { grant_type: deviceGrant, device_code: request.device_code });
    assert.equal(pending.json<{ error: string }>().error, "authorization_pending", pending.body);
    const approved = await fixture.app.inject({
      method: "POST", url: "/oauth/device/consent",
      headers: { authorization: `Bearer ${fixture.accessToken}` },
      payload: { user_code: request.user_code, decision: "approve" },
    });
    assert.equal(approved.statusCode, 200, approved.body);
    const exchanged = await token(client.basic, { grant_type: deviceGrant, device_code: request.device_code });
    assert.equal(exchanged.statusCode, 200, exchanged.body);
    const refreshToken = exchanged.json<{ refresh_token: string }>().refresh_token;

    // Another client's valid credentials must not stand in for the client named in the body.
    const other = await register();
    const crossClient = await token(other.basic, { grant_type: "refresh_token", client_id: client.client_id, refresh_token: refreshToken });
    assert.equal(crossClient.statusCode, 401, crossClient.body);

    const refreshed = await token(client.basic, { grant_type: "refresh_token", refresh_token: refreshToken });
    assert.equal(refreshed.statusCode, 200, refreshed.body);
    assert.match(refreshed.json<{ refresh_token: string }>().refresh_token, /^kanera_refresh_/);
  } finally {
    await Promise.all([publicApi.close(), fixture.app.close()]);
  }
});

async function registerPublicClient(publicApi: Awaited<ReturnType<typeof buildPublicApiServer>>, redirectUris: string[]) {
  const registered = await publicApi.inject({
    method: "POST", url: "/oauth/register",
    payload: { client_name: "Negative-path agent", redirect_uris: redirectUris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" },
  });
  assert.equal(registered.statusCode, 201, registered.body);
  return registered.json<{ client_id: string }>().client_id;
}

async function authorize(fixture: Awaited<ReturnType<typeof ownerFixture>>, clientId: string, redirectUri: string) {
  const verifier = randomBytes(48).toString("base64url");
  const request = {
    response_type: "code", client_id: clientId, redirect_uri: redirectUri, code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256", scope: "kanera:read kanera:write offline_access", resource: MCP_RESOURCE,
  };
  const consent = await fixture.app.inject({ method: "POST", url: "/oauth/authorize/consent", headers: { authorization: `Bearer ${fixture.accessToken}` }, payload: request });
  assert.equal(consent.statusCode, 200, consent.body);
  return { verifier, request, code: new URL(consent.json<{ redirectUrl: string }>().redirectUrl).searchParams.get("code")! };
}

// The code exchange is what stops an intercepted authorization code (or a code replayed to another
// client) becoming tokens: PKCE, the registered redirect and the issuing client must all match.
void test("OAuth refuses codes with the wrong verifier, redirect or client, and tokens from another client", async () => {
  const fixture = await ownerFixture();
  const publicApi = await buildPublicApiServer({ logger: false, rateLimit: { enabled: false } });
  try {
    const redirectUri = "https://agent.example/callback";
    const otherRedirect = "https://agent.example/other";
    const clientId = await registerPublicClient(publicApi, [redirectUri, otherRedirect]);
    const otherClientId = await registerPublicClient(publicApi, [redirectUri]);
    const user = { authorization: `Bearer ${fixture.accessToken}` };

    // An unregistered redirect never reaches consent, and never turns into a redirect.
    const { request } = await authorize(fixture, clientId, redirectUri);
    const attacker = { ...request, redirect_uri: "https://attacker.example/callback" };
    assert.equal((await fixture.app.inject({ method: "GET", url: `/oauth/authorize/context?${new URLSearchParams(attacker).toString()}`, headers: user })).statusCode, 400);
    assert.equal((await fixture.app.inject({ method: "POST", url: "/oauth/authorize/consent", headers: user, payload: attacker })).statusCode, 400);
    assert.equal((await publicApi.inject({ method: "GET", url: `/oauth/authorize?${new URLSearchParams(attacker).toString()}` })).statusCode, 400);

    const { code, verifier } = await authorize(fixture, clientId, redirectUri);
    const exchange = (values: Record<string, string>) => publicApi.inject({
      method: "POST", url: "/oauth/token",
      ...form({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier, resource: MCP_RESOURCE, ...values }),
    });
    assert.equal((await exchange({ code_verifier: randomBytes(48).toString("base64url") })).statusCode, 401, "wrong PKCE verifier");
    assert.equal((await exchange({ redirect_uri: otherRedirect })).statusCode, 401, "another registered redirect");
    assert.equal((await exchange({ client_id: otherClientId })).statusCode, 401, "another client");
    // Refused attempts do not burn the code, so the legitimate client can still finish.
    const tokens = await exchange({});
    assert.equal(tokens.statusCode, 200, tokens.body);
    const { refresh_token: refreshToken } = tokens.json<{ refresh_token: string }>();

    const refresh = (values: Record<string, string>) => publicApi.inject({
      method: "POST", url: "/oauth/token", ...form({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource: MCP_RESOURCE, ...values }),
    });
    assert.equal((await refresh({ client_id: otherClientId })).statusCode, 401, "a refresh token belongs to its client");
    await db.update(oauthTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthTokens.tokenHash, hashOpaqueToken(refreshToken)));
    assert.equal((await refresh({})).statusCode, 401, "an expired refresh token");
  } finally {
    await Promise.all([publicApi.close(), fixture.app.close()]);
  }
});

void test("service connections need their secret and cannot ask for more than their maximum scope", async () => {
  const fixture = await ownerFixture();
  const publicApi = await buildPublicApiServer({ logger: false, rateLimit: { enabled: false } });
  try {
    const service = await fixture.app.inject({
      method: "POST", url: `/workspaces/${fixture.workspaceId}/agent-connections`, headers: { authorization: `Bearer ${fixture.accessToken}` }, payload: { name: "CI agent", scope: "write" },
    });
    assert.equal(service.statusCode, 201);
    const credential = service.json<{ clientId: string; clientSecret: string }>();
    const token = (values: Record<string, string>) => publicApi.inject({
      method: "POST", url: "/oauth/token",
      ...form({ grant_type: "client_credentials", client_id: credential.clientId, client_secret: credential.clientSecret, scope: "kanera:write", resource: MCP_RESOURCE, ...values }),
    });

    assert.equal((await token({ client_secret: "" })).statusCode, 401, "missing secret");
    assert.equal((await token({ client_secret: `${credential.clientSecret}x` })).statusCode, 401, "wrong secret");
    assert.equal((await token({ scope: "kanera:admin" })).statusCode, 403, "above the connection's maximum");
    assert.equal((await token({ scope: "kanera:read kanera:everything" })).statusCode, 403, "unknown scope");
    assert.equal((await token({ scope: "kanera:read" })).statusCode, 200, "at or below the maximum");
    // HTTP Basic carries the same secret check.
    const basic = (secret: string) => publicApi.inject({
      method: "POST", url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${credential.clientId}:${secret}`).toString("base64")}` },
      payload: new URLSearchParams({ grant_type: "client_credentials", scope: "kanera:write", resource: MCP_RESOURCE }).toString(),
    });
    assert.equal((await basic("wrong")).statusCode, 401);
    assert.equal((await basic(credential.clientSecret)).statusCode, 200);
  } finally {
    await Promise.all([publicApi.close(), fixture.app.close()]);
  }
});

void test("revoking a token or a connection ends the whole grant", async () => {
  const fixture = await ownerFixture();
  const publicApi = await buildPublicApiServer({ logger: false, rateLimit: { enabled: false } });
  try {
    const redirectUri = "https://agent.example/callback";
    const clientId = await registerPublicClient(publicApi, [redirectUri]);
    const user = { authorization: `Bearer ${fixture.accessToken}` };
    const connect = async () => {
      const { code, verifier } = await authorize(fixture, clientId, redirectUri);
      const tokens = await publicApi.inject({ method: "POST", url: "/oauth/token", ...form({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier, resource: MCP_RESOURCE }) });
      assert.equal(tokens.statusCode, 200);
      return tokens.json<{ access_token: string; refresh_token: string }>();
    };
    const delegation = (accessToken: string) => publicApi.inject({
      method: "POST", url: "/oauth/mcp/delegate", headers: { "x-kanera-mcp-secret": process.env.MCP_INTERNAL_SECRET! }, payload: { token: accessToken, resource: MCP_RESOURCE },
    });
    const refresh = (refreshToken: string) => publicApi.inject({ method: "POST", url: "/oauth/token", ...form({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource: MCP_RESOURCE }) });
    const connections = async () => (await fixture.app.inject({ method: "GET", url: "/me/oauth-connections", headers: user })).json<Array<{ id: string; clientName: string }>>();

    // A client signing itself out: revoking the access token also kills its refresh token and grant.
    const first = await connect();
    assert.equal((await connections()).length, 1);
    assert.equal((await connections())[0]!.clientName, "Negative-path agent");
    assert.equal((await publicApi.inject({ method: "POST", url: "/oauth/revoke", ...form({ token: first.access_token }) })).statusCode, 200);
    assert.notEqual((await delegation(first.access_token)).statusCode, 200);
    assert.equal((await refresh(first.refresh_token)).statusCode, 401);
    assert.equal((await connections()).length, 0);
    // Unknown tokens are accepted silently (RFC 7009), revealing nothing.
    assert.equal((await publicApi.inject({ method: "POST", url: "/oauth/revoke", ...form({ token: "kanera_mcp_unknown" }) })).statusCode, 200);

    // The user removing the connection in Settings.
    const second = await connect();
    const [grant] = await connections();
    const stranger = await fixture.app.inject({
      method: "POST", url: "/auth/signup", payload: { orgName: "Stranger", email: `stranger-${randomUUID()}@example.com`, password: "Abc12345", displayName: "Stranger" },
    });
    const strangerAuth = { authorization: `Bearer ${stranger.json<{ accessToken: string }>().accessToken}` };
    assert.equal((await fixture.app.inject({ method: "DELETE", url: `/me/oauth-connections/${grant!.id}`, headers: strangerAuth })).statusCode, 404, "only the owner can remove it");
    assert.equal((await delegation(second.access_token)).statusCode, 200);
    assert.equal((await fixture.app.inject({ method: "DELETE", url: `/me/oauth-connections/${grant!.id}`, headers: user })).statusCode, 204);
    assert.notEqual((await delegation(second.access_token)).statusCode, 200);
    assert.equal((await refresh(second.refresh_token)).statusCode, 401);
    assert.equal((await connections()).length, 0);

    // A revoked grant is authoritative on its own: tokens that escaped token revocation (the window
    // a concurrent refresh used to exploit) can neither authenticate nor refresh.
    const third = await connect();
    const [thirdGrant] = await connections();
    await db.update(oauthGrants).set({ revokedAt: new Date() }).where(eq(oauthGrants.id, thirdGrant!.id));
    assert.notEqual((await delegation(third.access_token)).statusCode, 200);
    assert.equal((await refresh(third.refresh_token)).statusCode, 401);
  } finally {
    await Promise.all([publicApi.close(), fixture.app.close()]);
  }
});

// Each flow belongs to one kind of client. A service connection's secret must not unlock the
// browser authorization flow, and a registered (public) client must not mint unattended tokens.
void test("OAuth flows refuse the wrong kind of client and confidential clients without their secret", async () => {
  const fixture = await ownerFixture();
  const publicApi = await buildPublicApiServer({ logger: false, rateLimit: { enabled: false } });
  try {
    const redirectUri = "https://agent.example/callback";
    const user = { authorization: `Bearer ${fixture.accessToken}` };
    const registered = await publicApi.inject({
      method: "POST", url: "/oauth/register",
      payload: { client_name: "Confidential agent", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "client_secret_post" },
    });
    assert.equal(registered.statusCode, 201, registered.body);
    const confidential = registered.json<{ client_id: string; client_secret: string }>();

    const { code, verifier } = await authorize(fixture, confidential.client_id, redirectUri);
    const exchange = (values: Record<string, string>) => publicApi.inject({
      method: "POST", url: "/oauth/token",
      ...form({ grant_type: "authorization_code", client_id: confidential.client_id, code, redirect_uri: redirectUri, code_verifier: verifier, resource: MCP_RESOURCE, ...values }),
    });
    assert.equal((await exchange({})).statusCode, 401, "no secret");
    assert.equal((await exchange({ client_secret: "wrong" })).statusCode, 401, "wrong secret");
    const tokens = await exchange({ client_secret: confidential.client_secret });
    assert.equal(tokens.statusCode, 200, tokens.body);
    const refresh = (values: Record<string, string>) => publicApi.inject({
      method: "POST", url: "/oauth/token",
      ...form({ grant_type: "refresh_token", client_id: confidential.client_id, refresh_token: tokens.json<{ refresh_token: string }>().refresh_token, resource: MCP_RESOURCE, ...values }),
    });
    assert.equal((await refresh({})).statusCode, 401, "refresh needs the secret too");
    assert.equal((await refresh({ client_secret: confidential.client_secret })).statusCode, 200);

    // A registered client holding a valid secret still cannot use the service-connection grant.
    const unattended = await publicApi.inject({
      method: "POST", url: "/oauth/token",
      ...form({ grant_type: "client_credentials", client_id: confidential.client_id, client_secret: confidential.client_secret, scope: "kanera:read", resource: MCP_RESOURCE }),
    });
    assert.equal(unattended.statusCode, 403, unattended.body);

    // A service connection cannot enter the browser authorization flow.
    const service = await fixture.app.inject({
      method: "POST", url: `/workspaces/${fixture.workspaceId}/agent-connections`, headers: user, payload: { name: "CI agent", scope: "write" },
    });
    assert.equal(service.statusCode, 201);
    const serviceCredential = service.json<{ clientId: string; clientSecret: string }>();
    const request = {
      response_type: "code", client_id: serviceCredential.clientId, redirect_uri: redirectUri, code_challenge: "x".repeat(43),
      code_challenge_method: "S256", scope: "kanera:read", resource: MCP_RESOURCE,
    };
    assert.equal((await publicApi.inject({ method: "GET", url: `/oauth/authorize?${new URLSearchParams(request).toString()}` })).statusCode, 400);
    assert.equal((await fixture.app.inject({ method: "GET", url: `/oauth/authorize/context?${new URLSearchParams(request).toString()}`, headers: user })).statusCode, 400);
    assert.equal((await fixture.app.inject({ method: "POST", url: "/oauth/authorize/consent", headers: user, payload: request })).statusCode, 400);
    assert.equal((await fixture.app.inject({ method: "POST", url: "/oauth/authorize/deny", headers: user, payload: request })).statusCode, 400);
    const serviceCodeExchange = await publicApi.inject({
      method: "POST", url: "/oauth/token",
      ...form({ grant_type: "authorization_code", client_id: serviceCredential.clientId, client_secret: serviceCredential.clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier, resource: MCP_RESOURCE }),
    });
    assert.equal(serviceCodeExchange.statusCode, 401);
  } finally {
    await Promise.all([publicApi.close(), fixture.app.close()]);
  }
});
