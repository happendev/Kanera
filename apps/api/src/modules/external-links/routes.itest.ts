import "../../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { boards, cards, clientMembers, externalLinks, lists, workspaceMembers, workspaces } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import { db } from "../../db.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { buildIntegrationServer, testUploadsDir } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";

async function setupWorkspace() {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<{ id: string }>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  const [card] = await db
    .insert(cards)
    .values({
      listId: list!.id,
      boardId: board!.id,
      title: "Sync me",
      position: "1000.0000000000",
      createdById: user.id,
    })
    .returning();

  return { app, accessToken, workspace, card: card! };
}

void test("public API keys can upsert, lookup, and delete external links", async () => {
  const { app, accessToken, workspace, card } = await setupWorkspace();

  // External links are integration-maintained sync metadata, so write-scoped API keys can mutate
  // them even though human users still need workspace-admin access for workspace-scoped writes.
  const key = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Trello sync", scope: "write" },
  });
  assert.equal(key.statusCode, 201);
  const secret = key.json<{ secret: string }>().secret;

  const publicApi = await buildPublicApiServer({
    logger: false,
    uploadsDir: testUploadsDir("test-public-uploads"),
  });
  try {
    const created = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/external-links`,
      headers: { authorization: `Bearer ${secret}` },
      payload: {
        provider: "trello",
        externalType: "card",
        externalId: "trello-card-123",
        entityType: "card",
        entityId: card.id,
      },
    });
    assert.equal(created.statusCode, 200);
    const link = created.json<{ id: string; entityId: string; provider: string }>();
    assert.equal(link.provider, "trello");
    assert.equal(link.entityId, card.id);

    const lookup = await publicApi.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/external-links?provider=trello&externalType=card&externalId=trello-card-123`,
      headers: { authorization: `Bearer ${secret}` },
    });
    assert.equal(lookup.statusCode, 200);
    const links = lookup.json<Array<{ id: string; entityId: string }>>();
    assert.deepEqual(links.map((item) => item.id), [link.id]);
    assert.equal(links[0]?.entityId, card.id);

    const deleted = await publicApi.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspace.id}/external-links/${link.id}`,
      headers: { authorization: `Bearer ${secret}` },
    });
    assert.equal(deleted.statusCode, 204);

    const remaining = await db.select().from(externalLinks).where(eq(externalLinks.id, link.id));
    assert.equal(remaining.length, 0);
  } finally {
    await publicApi.close();
  }
});

void test("external links require write scope and target entities from the same workspace", async () => {
  const { app, accessToken, workspace, card } = await setupWorkspace();

  const readKey = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Read only", scope: "read" },
  });
  assert.equal(readKey.statusCode, 201);

  const otherWorkspace = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Other" },
  });
  assert.equal(otherWorkspace.statusCode, 201);
  const other = otherWorkspace.json<{ id: string }>();

  const writeKey = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Write", scope: "write" },
  });
  assert.equal(writeKey.statusCode, 201);

  // A write-scope key on the other workspace clears the scope check, so it reaches the
  // entity-belongs-to-workspace validation below.
  const otherWriteKey = await app.inject({
    method: "POST",
    url: `/workspaces/${other.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Other write", scope: "write" },
  });
  assert.equal(otherWriteKey.statusCode, 201);

  const publicApi = await buildPublicApiServer({
    logger: false,
    uploadsDir: testUploadsDir("test-public-uploads"),
  });
  try {
    const readForbidden = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/external-links`,
      headers: { authorization: `Bearer ${readKey.json<{ secret: string }>().secret}` },
      payload: {
        provider: "trello",
        externalType: "card",
        externalId: "trello-card-123",
        entityType: "card",
        entityId: card.id,
      },
    });
    assert.equal(readForbidden.statusCode, 403);

    const writeAllowed = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/external-links`,
      headers: { authorization: `Bearer ${writeKey.json<{ secret: string }>().secret}` },
      payload: {
        provider: "trello",
        externalType: "card",
        externalId: "trello-card-456",
        entityType: "card",
        entityId: card.id,
      },
    });
    assert.equal(writeAllowed.statusCode, 200);

    const reservedProvider = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/external-links`,
      headers: { authorization: `Bearer ${writeKey.json<{ secret: string }>().secret}` },
      payload: {
        provider: "mirror:00000000-0000-0000-0000-000000000000",
        externalType: "card",
        externalId: "forged-source",
        entityType: "card",
        entityId: card.id,
      },
    });
    assert.equal(reservedProvider.statusCode, 400);
    assert.equal(reservedProvider.json<{ message: string }>().message, "the mirror provider namespace is reserved");

    const wrongWorkspace = await publicApi.inject({
      method: "POST",
      url: `/api/v1/workspaces/${other.id}/external-links`,
      headers: { authorization: `Bearer ${otherWriteKey.json<{ secret: string }>().secret}` },
      payload: {
        provider: "trello",
        externalType: "card",
        externalId: "trello-card-123",
        entityType: "card",
        entityId: card.id,
      },
    });
    assert.equal(wrongWorkspace.statusCode, 400);
    assert.equal(wrongWorkspace.json<{ message: string }>().message, "entityId is not a card in this workspace");
  } finally {
    await publicApi.close();
  }
});

// Failure this catches: mirror links are the sync worker's idempotency records; deleting one
// through this route makes the next converge duplicate or resurrect cards.
void test("worker-owned mirror links cannot be deleted through the external-links route", async () => {
  const { app, accessToken, workspace, card } = await setupWorkspace();
  const [mirrorLink] = await db.insert(externalLinks).values({
    workspaceId: workspace.id,
    provider: "mirror:00000000-0000-7000-8000-000000000001",
    externalType: "card",
    externalId: "source-card",
    entityType: "card",
    entityId: card.id,
  }).returning();
  const response = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/external-links/${mirrorLink!.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(response.statusCode, 404, response.body);
  assert.equal((await db.select().from(externalLinks).where(eq(externalLinks.id, mirrorLink!.id))).length, 1);
});

void test("external-link reads need workspace-wide reach and hide mirror provenance", async () => {
  const { app, accessToken, workspace, card } = await setupWorkspace();
  const [mirrorLink] = await db.insert(externalLinks).values({
    workspaceId: workspace.id,
    provider: "mirror:00000000-0000-7000-8000-000000000001",
    externalType: "card",
    externalId: "source-card",
    entityType: "card",
    entityId: card.id,
  }).returning();

  const list = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/external-links`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(list.statusCode, 200, list.body);
  assert.deepEqual(list.json(), []);
  const single = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/external-links/${mirrorLink!.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(single.statusCode, 404, single.body);

  // A plain workspace member without board membership must not enumerate board entity links.
  const { user: member } = await signupOwner(app, { orgName: "Other", email: "member@example.com", displayName: "Member" });
  const owner = await db.select({ clientId: workspaces.clientId }).from(workspaces).where(eq(workspaces.id, workspace.id));
  await db.insert(clientMembers).values({ clientId: owner[0]!.clientId, userId: member.id, clientRole: "member" });
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: member.id, role: "member" });
  const memberToken = app.jwt.sign({ sub: member.id, cid: owner[0]!.clientId, role: "member" });
  const forbidden = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/external-links`,
    headers: { authorization: `Bearer ${memberToken}` },
  });
  assert.equal(forbidden.statusCode, 403, forbidden.body);
});
