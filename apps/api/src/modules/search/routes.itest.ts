import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { cardPath } from "@kanera/shared/card-links";
import type { AgentSearchResponse, WireSearchResults } from "@kanera/shared/dto";
import {
  boardMembers,
  boards,
  cardAttachments,
  cards,
  clientMembers,
  clients,
  comments,
  lists,
  notes,
  workspaceMembers,
  workspaces,
} from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { buildIntegrationServer } from "../../test/integration.js";

// Seeds an org with: a plain-member searcher (userA), a second member (userB),
// two workspace boards with cards
// with a card, a workspace-level team note, and a personal note owned by userB.
async function seed() {
  const [client] = await db.insert(clients).values({ name: "Acme" }).returning();
  const [userA] = await insertTestUsers(db, { clientId: client!.id, clientRole: "member", email: "a@example.com", passwordHash: "x", displayName: "User A" })
    .returning();
  const [userB] = await insertTestUsers(db, { clientId: client!.id, clientRole: "member", email: "b@example.com", passwordHash: "x", displayName: "User B" })
    .returning();
  const [workspace] = await db.insert(workspaces).values({ clientId: client!.id, name: "Delivery" }).returning();
  await db.insert(workspaceMembers).values({ workspaceId: workspace!.id, userId: userA!.id, role: "member" });

  const [publicBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace!.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  const [privateBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace!.id, name: "Secrets", position: "2000.0000000000" })
    .returning();
  // Board membership is the access model: the searcher must belong to each board to see its content.
  await db.insert(boardMembers).values([
    { boardId: publicBoard!.id, userId: userA!.id, role: "editor" },
    { boardId: privateBoard!.id, userId: userA!.id, role: "editor" },
  ]);
  const [list] = await db
    .insert(lists)
    .values({ workspaceId: workspace!.id, name: "Todo", position: "1000.0000000000" })
    .returning();

  const [publicCard] = await db.insert(cards).values({
    listId: list!.id,
    boardId: publicBoard!.id,
    title: "Synergy onboarding flow",
    position: "1000.0000000000",
    createdById: userA!.id,
  }).returning();
  const [privateCard] = await db.insert(cards).values({
    listId: list!.id,
    boardId: privateBoard!.id,
    title: "Synergy secret roadmap",
    position: "2000.0000000000",
    createdById: userB!.id,
  }).returning();

  await db.insert(cardAttachments).values({
    cardId: publicCard!.id,
    clientId: workspace!.clientId,
    uploadedById: userA!.id,
    fileName: "Launch-checklist.pdf",
    mimeType: "application/pdf",
    byteSize: 1024,
    fileKey: "attachments/launch-checklist.pdf",
    url: "https://cdn.example.test/launch-checklist.pdf",
  });
  await db.insert(cardAttachments).values({
    cardId: privateCard!.id,
    clientId: workspace!.clientId,
    uploadedById: userB!.id,
    fileName: "Launch-secret.pdf",
    mimeType: "application/pdf",
    byteSize: 2048,
    fileKey: "attachments/launch-secret.pdf",
    url: "https://cdn.example.test/launch-secret.pdf",
  });

  await db.insert(notes).values({
    workspaceId: workspace!.id,
    scope: "team",
    ownerId: userB!.id,
    lastEditedById: userB!.id,
    title: "Synergy team note",
    content: "shared planning",
    position: "1000.0000000000",
  });
  await db.insert(notes).values({
    workspaceId: workspace!.id,
    scope: "personal",
    ownerId: userB!.id,
    lastEditedById: userB!.id,
    title: "Synergy personal note",
    content: "private thoughts",
    position: "2000.0000000000",
  });

  return { client: client!, userA: userA!, workspace: workspace!, publicCard: publicCard! };
}

void test("global search covers every workspace board and respects note ownership", async () => {
  const app = await buildIntegrationServer();
  const { client, userA } = await seed();

  // Mint a JWT for the plain-member searcher (org members, not admins).
  const token = app.jwt.sign({ sub: userA.id, cid: client.id, role: "member" });

  const res = await app.inject({
    method: "GET",
    url: "/search?q=synergy",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json<WireSearchResults>();

  const cardTitles = body.cards.map((c) => c.cardTitle).sort();
  assert.deepEqual(cardTitles, ["Synergy onboarding flow", "Synergy secret roadmap"]);

  const noteTitles = body.notes.map((n) => n.title).sort();
  // Team note is visible; another user's personal note is excluded.
  assert.deepEqual(noteTitles, ["Synergy team note"]);
});

void test("workspace notes stay hidden once the organisation membership or organisation is inactive", async () => {
  const app = await buildIntegrationServer();
  const { client, userA } = await seed();
  const [otherOrg] = await db.insert(clients).values({ name: "Elsewhere" }).returning();
  await db.insert(clientMembers).values({ clientId: otherOrg!.id, userId: userA.id, clientRole: "member" });
  const noteTitles = async (cid: string) => {
    const token = app.jwt.sign({ sub: userA.id, cid, role: "member" });
    const res = await app.inject({ method: "GET", url: "/search?q=synergy&types=note", headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<WireSearchResults>().notes.map((n) => n.title);
  };

  assert.deepEqual(await noteTitles(client.id), ["Synergy team note"]);
  // Another active organisation does not carry this organisation's workspace notes with it.
  assert.deepEqual(await noteTitles(otherOrg!.id), []);

  // A retained workspace_members row must not outlive the organisation membership.
  await db.update(clientMembers).set({ removedAt: new Date() })
    .where(and(eq(clientMembers.clientId, client.id), eq(clientMembers.userId, userA.id)));
  assert.deepEqual(await noteTitles(otherOrg!.id), []);
  await db.update(clientMembers).set({ removedAt: null })
    .where(and(eq(clientMembers.clientId, client.id), eq(clientMembers.userId, userA.id)));

  await db.update(clients).set({ suspendedAt: new Date() }).where(eq(clients.id, client.id));
  assert.deepEqual(await noteTitles(otherOrg!.id), []);
});

void test("global search ranks current and historical keys and returns the current key", async () => {
  const app = await buildIntegrationServer();
  const { client, userA, workspace, publicCard } = await seed();
  const token = app.jwt.sign({ sub: userA.id, cid: client.id, role: "member" });
  const oldKey = publicCard.key;

  await db.update(workspaces).set({ cardKeyPrefix: "OPS" }).where(eq(workspaces.id, workspace.id));
  for (const query of ["OPS-1", oldKey.toLowerCase()]) {
    const res = await app.inject({
      method: "GET",
      url: `/search?q=${encodeURIComponent(query)}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json<WireSearchResults>();
    assert.equal(body.cards[0]?.id, publicCard.id);
    assert.equal(body.cards[0]?.cardKey, "OPS-1");
    assert.equal(body.cards[0]?.webUrl, new URL(cardPath(publicCard.organisationKey, "OPS-1"), "http://web.test").toString());
  }
});

void test("relation search puts the source card's board first, then title matches, newest first", async () => {
  const app = await buildIntegrationServer();
  const { client, userA, publicCard } = await seed();
  const token = app.jwt.sign({ sub: userA.id, cid: client.id, role: "member" });
  // Same board as the source card. The description-only hit repeats the term so plain ts_rank
  // would put it first; the other board's card is the newest of all.
  await db.insert(cards).values([
    { listId: publicCard.listId, boardId: publicCard.boardId, title: "Old synergy plan", position: "3000.0000000000", createdById: userA.id, updatedAt: new Date("2026-01-01T00:00:00Z") },
    { listId: publicCard.listId, boardId: publicCard.boardId, title: "Recent synergy plan", position: "4000.0000000000", createdById: userA.id, updatedAt: new Date("2026-06-01T00:00:00Z") },
    { listId: publicCard.listId, boardId: publicCard.boardId, title: "Unrelated", description: "synergy synergy synergy", position: "5000.0000000000", createdById: userA.id, updatedAt: new Date("2026-10-01T00:00:00Z") },
  ]);

  const res = await app.inject({
    method: "GET",
    url: `/search?q=synergy&relationCardId=${publicCard.id}&relationDirection=relates_to`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json<WireSearchResults>().cards.map((c) => c.cardTitle), [
    "Recent synergy plan",
    "Old synergy plan",
    "Unrelated",
    "Synergy secret roadmap",
  ]);
});

void test("agent search returns one typed, scoped, linked result stream across all content types", async () => {
  const app = await buildIntegrationServer();
  const { client, userA, workspace, publicCard } = await seed();
  const token = app.jwt.sign({ sub: userA.id, cid: client.id, role: "member" });
  await db.update(cards).set({ title: "Write the campaign landing-page copy" }).where(eq(cards.id, publicCard.id));
  await db.insert(comments).values({ cardId: publicCard.id, authorId: userA.id, body: "Amelia reviewed the landing-page copy" });
  await db.insert(notes).values({
    workspaceId: workspace.id,
    scope: "team",
    ownerId: userA.id,
    lastEditedById: userA.id,
    title: "Campaign content",
    content: "Landing-page copy follow-up",
    position: "3000.0000000000",
  });
  await db.insert(cardAttachments).values({
    cardId: publicCard.id,
    clientId: workspace.clientId,
    uploadedById: userA.id,
    fileName: "landing-page copy brief.pdf",
    mimeType: "application/pdf",
    byteSize: 512,
    fileKey: "attachments/landing-page-copy-brief.pdf",
    url: "https://cdn.example.test/landing-page-copy-brief.pdf",
  });

  const res = await app.inject({
    method: "POST",
    url: "/search/query",
    headers: { authorization: `Bearer ${token}` },
    payload: {
      query: "landing-page copy",
      scope: { allAccessible: false, workspaceIds: [workspace.id] },
      limit: 25,
    },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json<AgentSearchResponse>();
  assert.deepEqual(new Set(body.results.map((result) => result.type)), new Set(["card", "comment", "note", "attachment"]));
  assert.ok(body.results.every((result) => result.workspaceId === workspace.id));
  assert.ok(body.results.every((result) => result.url.startsWith("http://web.test/")));
  assert.ok(body.results.every((result) => !result.matchContext.includes("<mark>")));

  const limited = await app.inject({
    method: "POST",
    url: "/search/query",
    headers: { authorization: `Bearer ${token}` },
    payload: { query: "landing-page copy", limit: 2 },
  });
  assert.equal(limited.statusCode, 200, limited.body);
  assert.equal(limited.json<AgentSearchResponse>().results.length, 2);
});

void test("global search lets board-only guests find only their explicit board content", async () => {
  const app = await buildIntegrationServer();
  const [hostClient] = await db.insert(clients).values({ name: "Host" }).returning();
  const [guestClient] = await db.insert(clients).values({ name: "Guest Org" }).returning();
  const [owner] = await insertTestUsers(db, { clientId: hostClient!.id, clientRole: "owner", email: "host-search@example.com", passwordHash: "x", displayName: "Host" })
    .returning();
  const [guest] = await insertTestUsers(db, { clientId: guestClient!.id, clientRole: "member", email: "guest-search@example.com", passwordHash: "x", displayName: "Guest" })
    .returning();
  const [workspace] = await db.insert(workspaces).values({ clientId: hostClient!.id, name: "Host Workspace" }).returning();
  const [list] = await db
    .insert(lists)
    .values({ workspaceId: workspace!.id, name: "Todo", position: "1000.0000000000" })
    .returning();
  const [guestBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace!.id, name: "Guest Board", position: "1000.0000000000" })
    .returning();
  const [otherBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace!.id, name: "Other Board", position: "2000.0000000000" })
    .returning();
  await db.insert(boardMembers).values({ boardId: guestBoard!.id, userId: guest!.id, role: "observer" });

  const [guestCard] = await db.insert(cards).values({
    listId: list!.id,
    boardId: guestBoard!.id,
    title: "Guestonly shared task",
    position: "1000.0000000000",
    createdById: owner!.id,
  }).returning();
  const [otherCard] = await db.insert(cards).values({
    listId: list!.id,
    boardId: otherBoard!.id,
    title: "Guestonly hidden task",
    position: "2000.0000000000",
    createdById: owner!.id,
  }).returning();
  await db.insert(comments).values([
    { cardId: guestCard!.id, authorId: owner!.id, body: "Guestonly visible comment" },
    { cardId: otherCard!.id, authorId: owner!.id, body: "Guestonly hidden comment" },
  ]);
  await db.insert(cardAttachments).values([
    {
      cardId: guestCard!.id,
      clientId: workspace!.clientId,
      uploadedById: owner!.id,
      fileName: "guestonly-visible.pdf",
      mimeType: "application/pdf",
      byteSize: 1024,
      fileKey: "attachments/guestonly-visible.pdf",
      url: "https://cdn.example.test/guestonly-visible.pdf",
    },
    {
      cardId: otherCard!.id,
      clientId: workspace!.clientId,
      uploadedById: owner!.id,
      fileName: "guestonly-hidden.pdf",
      mimeType: "application/pdf",
      byteSize: 1024,
      fileKey: "attachments/guestonly-hidden.pdf",
      url: "https://cdn.example.test/guestonly-hidden.pdf",
    },
  ]);
  await db.insert(notes).values([
    {
      workspaceId: workspace!.id,
      boardId: guestBoard!.id,
      scope: "team",
      ownerId: owner!.id,
      lastEditedById: owner!.id,
      title: "Guestonly visible board note",
      content: "",
      position: "1000.0000000000",
    },
    {
      workspaceId: workspace!.id,
      scope: "team",
      ownerId: owner!.id,
      lastEditedById: owner!.id,
      title: "Guestonly hidden workspace note",
      content: "",
      position: "2000.0000000000",
    },
    {
      workspaceId: workspace!.id,
      boardId: otherBoard!.id,
      scope: "team",
      ownerId: owner!.id,
      lastEditedById: owner!.id,
      title: "Guestonly hidden board note",
      content: "",
      position: "3000.0000000000",
    },
  ]);

  const token = app.jwt.sign({ sub: guest!.id, cid: guestClient!.id, role: "member" });
  const res = await app.inject({
    method: "GET",
    url: "/search?q=guestonly",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json<WireSearchResults>();

  assert.deepEqual(body.cards.map((c) => c.cardTitle), ["Guestonly shared task"]);
  assert.deepEqual(body.comments.map((c) => c.cardTitle), ["Guestonly shared task"]);
  assert.deepEqual(body.attachments.map((a) => a.fileName), ["guestonly-visible.pdf"]);
  assert.deepEqual(body.notes.map((n) => n.title), ["Guestonly visible board note"]);
});

void test("an exact card key finds an archived card while text search stays live-only", async () => {
  // SDK, MCP and CLI resolve bare keys through this route. Archived cards must stay addressable by
  // their advertised key so `cards.setArchived(key, false)` can restore them; ordinary text and
  // title matches keep excluding archived content as before.
  const app = await buildIntegrationServer();
  const { client, userA, publicCard } = await seed();
  const token = app.jwt.sign({ sub: userA.id, cid: client.id, role: "member" });
  await db.update(cards).set({ archivedAt: new Date() }).where(eq(cards.id, publicCard.id));

  const byKey = await app.inject({ method: "GET", url: `/search?q=${encodeURIComponent(publicCard.key)}`, headers: { authorization: `Bearer ${token}` } });
  assert.equal(byKey.statusCode, 200, byKey.body);
  assert.deepEqual(byKey.json<WireSearchResults>().cards.map((card) => card.id), [publicCard.id]);

  const byTitle = await app.inject({ method: "GET", url: "/search?q=onboarding", headers: { authorization: `Bearer ${token}` } });
  assert.equal(byTitle.statusCode, 200, byTitle.body);
  assert.deepEqual(byTitle.json<WireSearchResults>().cards, []);
});
