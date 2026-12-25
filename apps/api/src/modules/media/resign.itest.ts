import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { boards, cardAttachments, cards, clients, lists, noteAttachments, scratchpadNoteAttachments, users } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { verifyMediaToken } from "../../lib/media-signing.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { mediaContentTypeForKey } from "./routes.js";

async function seedClient(name: string, email: string) {
  const [client] = await db.insert(clients).values({ name }).returning();
  const [user] = await insertTestUsers(db, { clientId: client!.id, clientRole: "member", email, passwordHash: "x", displayName: name })
    .returning();
  return { client: client!, user: user! };
}

void test("/media/resign returns a fresh, verifiable URL for the caller's own media", async () => {
  const app = await buildIntegrationServer();
  const { client, user } = await seedClient("Acme", "a@example.com");
  const token = app.jwt.sign({ sub: user.id, cid: client.id, role: "member" });

  // The old signature may expire; renewal authorises the current published profile image.
  const key = `avatars/${user.id}/image.jpg`;
  await db.update(users).set({ avatarUrl: `/api/media/${client.id}/${key}` }).where(eq(users.id, user.id));
  const stale = `/api/media/${client.id}/${key}?t=stale&e=1`;

  const res = await app.inject({
    method: "GET",
    url: `/media/resign?u=${encodeURIComponent(stale)}`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.statusCode, 200);

  const { url } = res.json<{ url: string }>();
  const parsed = new URL(url);
  assert.equal(parsed.pathname, `/api/media/${client.id}/${key}`);
  assert.equal(verifyMediaToken({
    clientId: client.id,
    key,
    t: parsed.searchParams.get("t")!,
    e: parsed.searchParams.get("e")!,
  }), true);
});

void test("/media/resign 404s for media belonging to a different tenant", async () => {
  const app = await buildIntegrationServer();
  const { client: caller, user } = await seedClient("Acme", "a@example.com");
  const { client: other } = await seedClient("Globex", "b@example.com");
  const token = app.jwt.sign({ sub: user.id, cid: caller.id, role: "member" });

  const foreign = `/api/media/${other.id}/cards/card-1/image.jpg?t=stale&e=1`;
  const res = await app.inject({
    method: "GET",
    url: `/media/resign?u=${encodeURIComponent(foreign)}`,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(res.statusCode, 404);
});

void test("/media/resign requires authentication", async () => {
  const app = await buildIntegrationServer();
  const { client } = await seedClient("Acme", "a@example.com");
  const reference = `/api/media/${client.id}/cards/card-1/image.jpg?t=stale&e=1`;
  const res = await app.inject({
    method: "GET",
    url: `/media/resign?u=${encodeURIComponent(reference)}`,
  });
  assert.equal(res.statusCode, 401);
});

void test("/media/resign renews attachment URLs only for callers who can still open the attachment", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { seed: "media-attachments" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Delivery" } });
  assert.equal(created.statusCode, 201);
  const workspaceId = created.json<{ id: string }>().id;
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspaceId)).limit(1);
  const [board] = await db.insert(boards).values({ workspaceId, name: "Roadmap", position: "1000.0000000000" }).returning();
  const clientId = owner.user.clientId;
  // A colleague in the same organisation (same storage tenant) who is not on the board and does
  // not own the scratchpad: the storage namespace alone must not authorise renewal.
  const [colleague] = await insertTestUsers(db, { clientId, clientRole: "member", email: "colleague@example.com", passwordHash: "x", displayName: "Colleague" }).returning();
  const colleagueAuth = { authorization: `Bearer ${app.jwt.sign({ sub: colleague!.id, cid: clientId, role: "member" })}` };

  const [card] = await db.insert(cards).values({ boardId: board!.id, listId: list!.id, title: "Card", position: "1000.0000000000", createdById: owner.user.id }).returning();
  const note = await app.inject({ method: "POST", url: `/boards/${board!.id}/notes`, headers: owner.auth, payload: { scope: "team", title: "Board note" } });
  assert.equal(note.statusCode, 201, note.body);
  const page = await app.inject({ method: "POST", url: "/scratchpad/notes", headers: owner.auth, payload: { title: "Mine" } });
  assert.equal(page.statusCode, 201, page.body);

  const file = (key: string) => ({ clientId, uploadedById: owner.user.id, fileName: "f.png", mimeType: "image/png", byteSize: 1, fileKey: key, url: `/api/media/${clientId}/${key}` });
  const keys = { card: `cards/${card!.id}/a.png`, note: `notes/${note.json<{ id: string }>().id}/a.png`, scratchpad: `scratchpad/${owner.user.id}/a.png` };
  await db.insert(cardAttachments).values({ ...file(keys.card), cardId: card!.id });
  await db.insert(noteAttachments).values({ ...file(keys.note), noteId: note.json<{ id: string }>().id });
  await db.insert(scratchpadNoteAttachments).values({ ...file(keys.scratchpad), scratchpadNoteId: page.json<{ id: string }>().id });

  const resign = (headers: Record<string, string>, reference: string) =>
    app.inject({ method: "GET", url: `/media/resign?u=${encodeURIComponent(`${reference}?t=stale&e=1`)}`, headers });

  for (const [kind, key] of Object.entries(keys)) {
    const renewed = await resign(owner.auth, `/api/media/${clientId}/${key}`);
    assert.equal(renewed.statusCode, 200, `${kind}: ${renewed.body}`);
    assert.equal(new URL(renewed.json<{ url: string }>().url).pathname, `/api/media/${clientId}/${key}`);
    assert.equal((await resign(colleagueAuth, `/api/media/${clientId}/${key}`)).statusCode, 404, `${kind} is private to who can open it`);
  }

  // The same object key requested under another organisation's storage prefix names a different
  // object: the owner's card access must not renew it.
  const other = await signupOwner(app, { seed: "media-other" });
  assert.equal((await resign(owner.auth, `/api/media/${other.user.clientId}/${keys.card}`)).statusCode, 404);
});

void test("/media/resign renews only the currently published organisation logo", async () => {
  const app = await buildIntegrationServer();
  const { client, user } = await seedClient("Acme", "a@example.com");
  const auth = { authorization: `Bearer ${app.jwt.sign({ sub: user.id, cid: client.id, role: "member" })}` };
  const logo = `logos/${client.id}/logo.png`;
  await db.update(clients).set({ logoUrl: `/api/media/${client.id}/${logo}` }).where(eq(clients.id, client.id));

  const current = await app.inject({ method: "GET", url: `/media/resign?u=${encodeURIComponent(`/api/media/${client.id}/${logo}`)}`, headers: auth });
  assert.equal(current.statusCode, 200);
  const replaced = await app.inject({ method: "GET", url: `/media/resign?u=${encodeURIComponent(`/api/media/${client.id}/logos/${client.id}/old.png`)}`, headers: auth });
  assert.equal(replaced.statusCode, 404);
});

void test("mediaContentTypeForKey keeps unknown attachments download-only", () => {
  assert.equal(mediaContentTypeForKey("cards/card-1/archive.bin"), "application/octet-stream");
});
