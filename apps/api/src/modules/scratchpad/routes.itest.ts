import "../../test/setup.integration.js";
import type { ServerEventName, WireScratchpadNote } from "@kanera/shared/events";
import {
  clientMembers,
  clients,
  directRealtimeOutbox,
  eventOutbox,
  scratchpadNoteAttachments,
  scratchpadNotes,
} from "@kanera/shared/schema";
import { asc, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { getOrgStorageUsage } from "../../lib/entitlements.js";
import { getStorageForClient } from "../../lib/storage/index.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

/**
 * Two users in ONE organisation, one of them the org owner.
 *
 * Same-org is the load-bearing part of this fixture: the privacy tests below have to prove that
 * `client_id` grants nothing. A cross-org pair would pass those assertions for the wrong reason
 * (ordinary tenancy), leaving the scratchpad's actual privacy rule — the `user_id` half of
 * `(user_id, client_id)` ownership — untested.
 */
async function setup() {
  const app = await buildIntegrationServer();

  const signup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: {
      orgName: "Acme Scratchpad",
      email: "owner-scratchpad@example.com",
      password: "Abc12345",
      displayName: "Owner",
    },
  });
  assert.equal(signup.statusCode, 200);
  const { accessToken: ownerToken, user: owner } = signup
    .json<{ accessToken: string; user: { id: string; clientId: string } }>();

  const [colleague] = await insertTestUsers(db, {
    clientId: owner.clientId,
    email: "colleague-scratchpad@example.com",
    passwordHash: "x",
    displayName: "Colleague",
  }).returning();
  assert.ok(colleague);
  // Deliberately an org *owner* token: the highest authority the product has must still be refused.
  const colleagueToken = app.jwt.sign({ sub: colleague.id, cid: owner.clientId, role: "owner" });

  return { app, owner, ownerToken, colleague, colleagueToken };
}

async function createNote(
  app: Awaited<ReturnType<typeof buildIntegrationServer>>,
  token: string,
  title?: string,
): Promise<WireScratchpadNote> {
  const response = await app.inject({
    method: "POST",
    url: "/scratchpad/notes",
    headers: auth(token),
    payload: title === undefined ? {} : { title },
  });
  assert.equal(response.statusCode, 201);
  return response.json();
}

async function listNotes(
  app: Awaited<ReturnType<typeof buildIntegrationServer>>,
  token: string,
): Promise<WireScratchpadNote[]> {
  const response = await app.inject({ method: "GET", url: "/scratchpad/notes", headers: auth(token) });
  assert.equal(response.statusCode, 200);
  return response.json();
}

function textForm(fileName: string, body: string) {
  const form = new FormData();
  form.append("file", new Blob([body], { type: "text/plain" }), fileName);
  return form;
}

async function directEvents(eventType: ServerEventName) {
  return db
    .select({ id: directRealtimeOutbox.id, userId: directRealtimeOutbox.userId, payload: directRealtimeOutbox.payload })
    .from(directRealtimeOutbox)
    .where(eq(directRealtimeOutbox.eventType, eventType))
    .orderBy(asc(directRealtimeOutbox.id));
}

void test("autosave advances updatedAt even when the content is unchanged", async () => {
  const { app, ownerToken } = await setup();
  const note = await createNote(app, ownerToken);

  const first = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${note.id}`,
    headers: auth(ownerToken),
    payload: { content: "same text" },
  });
  assert.equal(first.statusCode, 200);
  const firstSavedAt = new Date(first.json<WireScratchpadNote>().updatedAt).getTime();

  const second = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${note.id}`,
    headers: auth(ownerToken),
    payload: { content: "same text" },
  });
  assert.equal(second.statusCode, 200);
  // The client uses `updatedAt` as its echo watermark. A byte-identical retry that left the timestamp
  // behind would leave the watermark stale and make a later genuine remote edit look like an echo.
  assert.ok(new Date(second.json<WireScratchpadNote>().updatedAt).getTime() >= firstSavedAt);
});

void test("a scratchpad page is invisible to every other user, including an org owner", async () => {
  const { app, ownerToken, colleagueToken } = await setup();
  const note = await createNote(app, ownerToken, "Private");

  for (const request of [
    { method: "PATCH", url: `/scratchpad/notes/${note.id}`, payload: { title: "Leaked" } },
    { method: "PATCH", url: `/scratchpad/notes/${note.id}/move`, payload: { beforeNoteId: null } },
    { method: "DELETE", url: `/scratchpad/notes/${note.id}` },
    { method: "POST", url: `/scratchpad/notes/${note.id}/attachments` },
  ] as const) {
    const response = await app.inject({ ...request, headers: auth(colleagueToken) });
    assert.equal(response.statusCode, 403, `${request.method} ${request.url}`);
  }

  // Listing is isolated, not merely unwritable: the colleague's own scratchpad is empty.
  assert.deepEqual(await listNotes(app, colleagueToken), []);
  const colleagueNote = await createNote(app, colleagueToken, "Mine");
  assert.deepEqual((await listNotes(app, colleagueToken)).map((n) => n.id), [colleagueNote.id]);
  assert.deepEqual((await listNotes(app, ownerToken)).map((n) => n.id), [note.id]);
});

void test("one user gets a separate scratchpad and attachment quota in each organisation", async () => {
  const { app, owner, ownerToken } = await setup();
  const homeNote = await createNote(app, ownerToken, "Home org page");

  const [otherOrg] = await db.insert(clients).values({ name: "Other Scratchpad Org" }).returning();
  assert.ok(otherOrg);
  await db.insert(clientMembers).values({
    clientId: otherOrg.id,
    userId: owner.id,
    clientRole: "member",
  });
  const switched = await app.inject({
    method: "POST",
    url: "/auth/switch-org",
    headers: auth(ownerToken),
    payload: { clientId: otherOrg.id },
  });
  assert.equal(switched.statusCode, 200, switched.body);
  const otherToken = switched.json<{ accessToken: string }>().accessToken;

  assert.deepEqual(await listNotes(app, otherToken), []);
  const otherNote = await createNote(app, otherToken, "Other org page");
  assert.deepEqual((await listNotes(app, otherToken)).map((note) => note.id), [otherNote.id]);
  assert.deepEqual((await listNotes(app, ownerToken)).map((note) => note.id), [homeNote.id]);

  const crossOrgEdit = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${homeNote.id}`,
    headers: auth(otherToken),
    payload: { title: "Wrong org" },
  });
  assert.equal(crossOrgEdit.statusCode, 403);
  // Move and upload load the page through a different ownership helper than edit, so each needs
  // its own check. A cross-org upload would also be charged to the wrong organisation's storage.
  const crossOrgMove = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${homeNote.id}/move`,
    headers: auth(otherToken),
    payload: { beforeNoteId: null },
  });
  assert.equal(crossOrgMove.statusCode, 403);
  const crossOrgUpload = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${homeNote.id}/attachments`,
    headers: auth(otherToken),
    payload: textForm("wrong-org.txt", "wrong org"),
  });
  assert.equal(crossOrgUpload.statusCode, 403);

  const fileBody = "charged to the active org";
  const uploaded = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${otherNote.id}/attachments`,
    headers: auth(otherToken),
    payload: textForm("quota.txt", fileBody),
  });
  assert.equal(uploaded.statusCode, 201, uploaded.body);
  assert.equal((await getOrgStorageUsage(db, owner.clientId)).usedBytes, 0);
  assert.equal((await getOrgStorageUsage(db, otherOrg.id)).usedBytes, Buffer.byteLength(fileBody));
});

void test("scratchpad events reach only the owner's user room and never the webhook outbox", async () => {
  const { app, owner, ownerToken } = await setup();
  const note = await createNote(app, ownerToken, "Private");

  const created = await directEvents("scratchpadNote:created");
  assert.equal(created.length, 1);
  assert.equal(created[0]?.userId, owner.id);
  // Other open tabs add the page from this payload alone.
  const createdNote = (created[0]?.payload as { note: WireScratchpadNote }).note;
  assert.deepEqual([createdNote.id, createdNote.title], [note.id, "Private"]);

  await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${note.id}`,
    headers: auth(ownerToken),
    payload: { content: "secret" },
  });
  const updated = await directEvents("scratchpadNote:updated");
  assert.equal(updated.length, 1);
  assert.equal(updated[0]?.userId, owner.id);
  assert.equal((updated[0]?.payload as { note: WireScratchpadNote }).note.content, "secret");

  // The webhook-leak guard. `event_outbox` is what the dispatcher drains into board/workspace rooms
  // AND into webhook deliveries; a single scratchpad row here would publish a private page's full
  // text to every webhook subscriber in the org.
  const outboxRows = await db
    .select({ eventType: eventOutbox.eventType })
    .from(eventOutbox);
  assert.deepEqual(
    outboxRows.filter((row) => row.eventType.startsWith("scratchpadNote:")),
    [],
    "scratchpad events must never be published to event_outbox",
  );

  const deleted = await app.inject({ method: "DELETE", url: `/scratchpad/notes/${note.id}`, headers: auth(ownerToken) });
  assert.equal(deleted.statusCode, 204);
  const deletedEvents = await directEvents("scratchpadNote:deleted");
  assert.equal(deletedEvents.length, 1);
  assert.equal(deletedEvents[0]?.userId, owner.id);
  assert.deepEqual(deletedEvents[0]?.payload, { clientId: owner.clientId, noteId: note.id });
});

void test("moving a scratchpad page reorders it and reports prevPosition", async () => {
  const { app, ownerToken } = await setup();
  const first = await createNote(app, ownerToken, "A");
  const second = await createNote(app, ownerToken, "B");
  const third = await createNote(app, ownerToken, "C");

  const moved = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${third.id}/move`,
    headers: auth(ownerToken),
    payload: { beforeNoteId: first.id },
  });
  assert.equal(moved.statusCode, 200);
  assert.deepEqual((await listNotes(app, ownerToken)).map((note) => note.title), ["C", "A", "B"]);

  const events = await directEvents("scratchpadNote:moved");
  assert.equal(events.length, 1);
  const payload = events[0]?.payload as { noteId: string; position: string; prevPosition: string };
  assert.equal(payload.noteId, third.id);
  assert.equal(payload.prevPosition, third.position);
  assert.notEqual(payload.position, payload.prevPosition);

  // A reorder is not a document edit: `updatedAt` must not move, or every drag would look like a
  // fresh write and would falsely advance the client's echo watermark.
  const [stored] = await db.select().from(scratchpadNotes).where(eq(scratchpadNotes.id, second.id)).limit(1);
  assert.equal(stored?.updatedAt.getTime(), new Date(second.updatedAt).getTime());
});

void test("an exhausted position gap rebalances, and the rebalanced event precedes moved", async () => {
  const { app, ownerToken } = await setup();
  const first = await createNote(app, ownerToken, "A");
  const second = await createNote(app, ownerToken, "B");
  const third = await createNote(app, ownerToken, "C");

  // Force the gap `between()` reports as exhausted (< 1e-6) rather than dragging ~30 times.
  await db.update(scratchpadNotes).set({ position: "1000.0000000000" }).where(eq(scratchpadNotes.id, first.id));
  await db.update(scratchpadNotes).set({ position: "1000.0000001000" }).where(eq(scratchpadNotes.id, second.id));

  const moved = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${third.id}/move`,
    headers: auth(ownerToken),
    payload: { afterNoteId: first.id },
  });
  assert.equal(moved.statusCode, 200);
  // The response must carry the post-rebalance position, not the one computed in the exhausted gap.
  assert.equal(moved.json<{ position: string }>().position, "2000.0000000000");

  const rebalanced = await directEvents("scratchpadNote:rebalanced");
  assert.equal(rebalanced.length, 1);
  const positions = (rebalanced[0]?.payload as { positions: { id: string; position: string }[] }).positions;
  assert.ok(positions.length > 0);

  // Ordering matters: a client that applied `moved` before `rebalanced` would position the page
  // against numbers the rebalance then renumbers, leaving the tab in the wrong slot.
  const movedEvents = await directEvents("scratchpadNote:moved");
  assert.ok(rebalanced[0]!.id < movedEvents[0]!.id, "rebalanced must be published before moved");

  // Post-rebalance the order is still A, C, B and the positions are cleanly spaced again.
  const listed = await listNotes(app, ownerToken);
  assert.deepEqual(listed.map((note) => note.title), ["A", "C", "B"]);
  assert.deepEqual(listed.map((note) => note.position), [
    "1000.0000000000",
    "2000.0000000000",
    "3000.0000000000",
  ]);
});

void test("embedded media URLs are stored unsigned and re-signed on read", async () => {
  const { app, owner, ownerToken } = await setup();
  const note = await createNote(app, ownerToken);

  const upload = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${note.id}/attachments`,
    headers: auth(ownerToken),
    payload: textForm("shot.txt", "twelve bytes"),
  });
  assert.equal(upload.statusCode, 201);
  const uploadedUrl = upload.json<{ url: string }>().url;
  assert.ok(uploadedUrl.includes(`/api/media/${owner.clientId}/scratchpad/${note.id}/`));

  const saved = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${note.id}`,
    headers: auth(ownerToken),
    payload: { content: `![shot](${uploadedUrl})` },
  });
  assert.equal(saved.statusCode, 200);

  // Stored form carries no signature — signatures expire, so a persisted one would rot the image.
  const [stored] = await db.select().from(scratchpadNotes).where(eq(scratchpadNotes.id, note.id)).limit(1);
  assert.ok(stored);
  assert.ok(!stored.content.includes("?t="), `stored content should be unsigned: ${stored.content}`);
  assert.ok(stored.content.includes(`/api/media/${owner.clientId}/scratchpad/${note.id}/`));

  // ...and every read hands back a freshly signed URL (`?t=<token>&e=<expiry>`), on the PATCH
  // response and the list alike.
  assert.match(saved.json<WireScratchpadNote>().content, /\?t=[^&)]+&e=\d+/);
  assert.match((await listNotes(app, ownerToken))[0]?.content ?? "", /\?t=[^&)]+&e=\d+/);
});

void test("deleting a scratchpad page hard-deletes its attachment rows and stored objects", async () => {
  const { app, owner, ownerToken } = await setup();
  const note = await createNote(app, ownerToken);

  const upload = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${note.id}/attachments`,
    headers: auth(ownerToken),
    payload: textForm("shot.txt", "twelve bytes"),
  });
  assert.equal(upload.statusCode, 201);

  const [attachment] = await db
    .select()
    .from(scratchpadNoteAttachments)
    .where(eq(scratchpadNoteAttachments.scratchpadNoteId, note.id))
    .limit(1);
  assert.equal(attachment?.byteSize, 12);
  assert.equal(attachment?.clientId, owner.clientId);
  assert.ok(attachment);
  const storage = await getStorageForClient(owner.clientId);
  assert.equal((await storage.get(attachment.fileKey)).toString(), "twelve bytes");

  // Guards the quota-accounting drift risk: a table missing from `getOrgStorageUsage` is silently
  // free storage with no error anywhere.
  assert.equal((await getOrgStorageUsage(db, owner.clientId)).usedBytes, 12);

  // Uploading must NOT bump the page's updatedAt: the content autosave that carries the embed comes
  // next, and pre-advancing the watermark would make every other session ignore it as an echo.
  const [afterUpload] = await db.select().from(scratchpadNotes).where(eq(scratchpadNotes.id, note.id)).limit(1);
  assert.equal(afterUpload?.updatedAt.getTime(), new Date(note.updatedAt).getTime());

  const deleted = await app.inject({
    method: "DELETE",
    url: `/scratchpad/notes/${note.id}`,
    headers: auth(ownerToken),
  });
  assert.equal(deleted.statusCode, 204);
  assert.deepEqual(
    await db.select().from(scratchpadNoteAttachments).where(eq(scratchpadNoteAttachments.scratchpadNoteId, note.id)),
    [],
  );
  await assert.rejects(storage.get(attachment.fileKey), "scratchpad attachment object should be hard-deleted");
  assert.equal((await getOrgStorageUsage(db, owner.clientId)).usedBytes, 0);
});

void test("removed embeds and failed insertions release their attachment quota", async () => {
  const { app, owner, ownerToken } = await setup();
  const note = await createNote(app, ownerToken);

  const embeddedUpload = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${note.id}/attachments`,
    headers: auth(ownerToken),
    payload: textForm("embedded.txt", "embedded"),
  });
  assert.equal(embeddedUpload.statusCode, 201);
  const embedded = embeddedUpload.json<{ id: string; url: string }>();
  const keptUpload = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${note.id}/attachments`,
    headers: auth(ownerToken),
    payload: textForm("kept.txt", "kept"),
  });
  assert.equal(keptUpload.statusCode, 201);
  const kept = keptUpload.json<{ id: string; url: string }>();

  const saveEmbed = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${note.id}`,
    headers: auth(ownerToken),
    payload: { content: `[embedded](${embedded.url}) [kept](${kept.url})` },
  });
  assert.equal(saveEmbed.statusCode, 200);
  const [embeddedRow] = await db
    .select()
    .from(scratchpadNoteAttachments)
    .where(eq(scratchpadNoteAttachments.id, embedded.id));
  assert.ok(embeddedRow);
  const storage = await getStorageForClient(owner.clientId);

  const removeEmbed = await app.inject({
    method: "PATCH",
    url: `/scratchpad/notes/${note.id}`,
    headers: auth(ownerToken),
    payload: { content: `attachment removed [kept](${kept.url})` },
  });
  assert.equal(removeEmbed.statusCode, 200);
  assert.deepEqual(
    await db.select().from(scratchpadNoteAttachments).where(eq(scratchpadNoteAttachments.id, embedded.id)),
    [],
    "saving a body without a previously reachable embed should reclaim its row",
  );
  // Reclaiming the row without deleting the object would leave the file in storage indefinitely.
  await assert.rejects(storage.get(embeddedRow.fileKey), "a removed embed's stored object should be deleted");
  assert.equal(
    (await db.select().from(scratchpadNoteAttachments).where(eq(scratchpadNoteAttachments.id, kept.id))).length,
    1,
    "an embed still in the body must be kept",
  );

  const failedInsertUpload = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${note.id}/attachments`,
    headers: auth(ownerToken),
    payload: textForm("failed.txt", "failed"),
  });
  assert.equal(failedInsertUpload.statusCode, 201);
  const failedInsert = failedInsertUpload.json<{ id: string }>();
  const rollback = await app.inject({
    method: "DELETE",
    url: `/scratchpad/notes/${note.id}/attachments/${failedInsert.id}`,
    headers: auth(ownerToken),
  });
  assert.equal(rollback.statusCode, 204);
  assert.equal((await getOrgStorageUsage(db, owner.clientId)).usedBytes, Buffer.byteLength("kept"));
});

void test("concurrent creates cannot both slip past the page cap", async () => {
  const { app, owner, ownerToken } = await setup();
  await db.insert(scratchpadNotes).values(
    Array.from({ length: 49 }, (_unused, index) => ({
      userId: owner.id,
      clientId: owner.clientId,
      title: `Page ${index}`,
      position: ((index + 1) * 1000).toFixed(10),
    })),
  );

  const responses = await Promise.all([
    app.inject({ method: "POST", url: "/scratchpad/notes", headers: auth(ownerToken), payload: {} }),
    app.inject({ method: "POST", url: "/scratchpad/notes", headers: auth(ownerToken), payload: {} }),
  ]);

  assert.deepEqual(responses.map((response) => response.statusCode).sort(), [201, 400]);
  const listed = await listNotes(app, ownerToken);
  assert.equal(listed.length, 50);
  assert.equal(new Set(listed.map((note) => note.position)).size, 50);
});

/**
 * On the app server, `authenticateApiKey` refuses to authenticate outside `/api/v1/`, so no API key
 * reaches these routes. The public API registers the scratchpad separately, where the handlers'
 * scope and key-kind checks are live; agent-files.itest.ts covers those.
 *
 * This pins the app server's outer layer. Relaxing that URL gate must not silently hand a
 * read-scoped agent credential write access to the owner's private pages.
 */
void test("an API key cannot reach the scratchpad at all", async () => {
  const { app, ownerToken } = await setup();
  const note = await createNote(app, ownerToken, "Private");

  const keyCreated = await app.inject({
    method: "POST",
    url: "/me/api-keys",
    headers: auth(ownerToken),
    payload: { label: "Agent", scope: "read" },
  });
  assert.equal(keyCreated.statusCode, 201, keyCreated.body);
  const keyAuth = auth(keyCreated.json<{ secret: string }>().secret);

  // 401, not 403: the credential never authenticates here, so the route guard is never consulted.
  const reads = await app.inject({ method: "GET", url: "/scratchpad/notes", headers: keyAuth });
  assert.equal(reads.statusCode, 401, reads.body);
  const created = await app.inject({ method: "POST", url: "/scratchpad/notes", headers: keyAuth, payload: { title: "Nope" } });
  assert.equal(created.statusCode, 401, created.body);
  const patched = await app.inject({ method: "PATCH", url: `/scratchpad/notes/${note.id}`, headers: keyAuth, payload: { content: "Nope" } });
  assert.equal(patched.statusCode, 401, patched.body);
  const moved = await app.inject({ method: "PATCH", url: `/scratchpad/notes/${note.id}/move`, headers: keyAuth, payload: {} });
  assert.equal(moved.statusCode, 401, moved.body);
  const removed = await app.inject({ method: "DELETE", url: `/scratchpad/notes/${note.id}`, headers: keyAuth });
  assert.equal(removed.statusCode, 401, removed.body);

  // The owner's interactive session is unaffected, and the page survived every attempt.
  const listed = await listNotes(app, ownerToken);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.id, note.id);
});

void test("renaming a page keeps its body and embeds, and editing the body keeps the title", async () => {
  const { app, ownerToken } = await setup();
  const note = await createNote(app, ownerToken, "Draft");
  const upload = await app.inject({
    method: "POST",
    url: `/scratchpad/notes/${note.id}/attachments`,
    headers: auth(ownerToken),
    payload: textForm("embed.txt", "embedded"),
  });
  assert.equal(upload.statusCode, 201);
  const attachment = upload.json<{ id: string; url: string }>();
  const patch = (payload: Record<string, string>) =>
    app.inject({ method: "PATCH", url: `/scratchpad/notes/${note.id}`, headers: auth(ownerToken), payload });

  assert.equal((await patch({ content: `Body [embed](${attachment.url})` })).statusCode, 200);
  const renamed = await patch({ title: "Renamed" });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json<WireScratchpadNote>().title, "Renamed");

  const [afterRename] = await listNotes(app, ownerToken);
  assert.equal(afterRename?.title, "Renamed");
  assert.ok(afterRename?.content.startsWith("Body [embed]("), "a title-only save must not touch the body");
  assert.equal(
    (await db.select().from(scratchpadNoteAttachments).where(eq(scratchpadNoteAttachments.id, attachment.id))).length,
    1,
    "a title-only save must not reclaim the body's embeds",
  );

  assert.equal((await patch({ content: "New body" })).statusCode, 200);
  const [afterEdit] = await listNotes(app, ownerToken);
  assert.deepEqual([afterEdit?.title, afterEdit?.content], ["Renamed", "New body"]);
});

void test("moves to the front, the end and after the last page land there; an unknown anchor is a 400", async () => {
  const { app, ownerToken } = await setup();
  const first = await createNote(app, ownerToken, "A");
  const second = await createNote(app, ownerToken, "B");
  const third = await createNote(app, ownerToken, "C");
  const move = (id: string, payload: { afterNoteId?: string | null; beforeNoteId?: string | null }) =>
    app.inject({ method: "PATCH", url: `/scratchpad/notes/${id}/move`, headers: auth(ownerToken), payload });
  const titles = async () => (await listNotes(app, ownerToken)).map((note) => note.title);

  // `afterNoteId: null` means "first"; `beforeNoteId: null` means "last".
  assert.equal((await move(third.id, { afterNoteId: null })).statusCode, 200);
  assert.deepEqual(await titles(), ["C", "A", "B"]);
  assert.equal((await move(third.id, { beforeNoteId: null })).statusCode, 200);
  assert.deepEqual(await titles(), ["A", "B", "C"]);
  assert.equal((await move(first.id, { afterNoteId: third.id })).statusCode, 200);
  assert.deepEqual(await titles(), ["B", "C", "A"]);

  for (const payload of [{ afterNoteId: randomUUID() }, { beforeNoteId: randomUUID() }]) {
    const refused = await move(second.id, payload);
    assert.equal(refused.statusCode, 400, JSON.stringify(payload));
    assert.match(refused.body, /anchor page not found/);
  }
  assert.deepEqual(await titles(), ["B", "C", "A"]);
});

void test("capture appends to the page whose title matches and adds new pages last, up to the cap", async () => {
  const { app, owner, ownerToken } = await setup();
  const inbox = await createNote(app, ownerToken, "Inbox");
  const errands = await createNote(app, ownerToken, "Errands");
  // Stored titles are free text, so matching ignores surrounding space and case.
  await db.update(scratchpadNotes).set({ title: "  Errands " }).where(eq(scratchpadNotes.id, errands.id));
  const capture = (payload: Record<string, string>) =>
    app.inject({ method: "POST", url: "/scratchpad/capture", headers: auth(ownerToken), payload });

  const appended = await capture({ text: "Buy milk", pageTitle: "errands" });
  assert.equal(appended.statusCode, 200, appended.body);
  const appendedBody = appended.json<{ note: WireScratchpadNote; created: boolean }>();
  assert.deepEqual([appendedBody.note.id, appendedBody.created], [errands.id, false]);
  assert.equal(appendedBody.note.content, "- [ ] Buy milk");

  const added = await capture({ text: "Plan trip", pageTitle: "Travel" });
  assert.equal(added.statusCode, 201, added.body);
  assert.deepEqual((await listNotes(app, ownerToken)).map((note) => note.id), [
    inbox.id,
    errands.id,
    added.json<{ note: WireScratchpadNote }>().note.id,
  ]);

  // Fill to the 50-page cap: a new title is refused, an existing one still takes the item.
  await db.insert(scratchpadNotes).values(
    Array.from({ length: 47 }, (_unused, index) => ({
      userId: owner.id,
      clientId: owner.clientId,
      title: `Filler ${index}`,
      position: ((index + 100) * 1000).toFixed(10),
    })),
  );
  const refused = await capture({ text: "One too many", pageTitle: "Another" });
  assert.equal(refused.statusCode, 400);
  assert.equal((await capture({ text: "Passport", pageTitle: "travel" })).statusCode, 200);
  assert.equal((await listNotes(app, ownerToken)).length, 50);
});

void test("a full organisation rejects a scratchpad upload before reading it", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const previousQuota = env.HOSTED_FREE_STORAGE_QUOTA_BYTES;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.HOSTED_FREE_STORAGE_QUOTA_BYTES = 12;
  try {
    const { app, owner, ownerToken } = await setup();
    await db.update(clients).set({ plan: "free", billingStatus: "none" }).where(eq(clients.id, owner.clientId));
    const note = await createNote(app, ownerToken);
    const upload = (name: string, body: string) =>
      app.inject({
        method: "POST",
        url: `/scratchpad/notes/${note.id}/attachments`,
        headers: auth(ownerToken),
        payload: textForm(name, body),
      });

    assert.equal((await upload("fill.txt", "exactly12345")).statusCode, 201);
    const blocked = await upload("more.txt", "x");
    assert.equal(blocked.statusCode, 403);
    assert.equal(blocked.json<{ code: string }>().code, "STORAGE_QUOTA_EXCEEDED");
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
    env.HOSTED_FREE_STORAGE_QUOTA_BYTES = previousQuota;
  }
});

void test("an unknown page or attachment id is a 404, not a server error", async () => {
  const { app, ownerToken } = await setup();
  const note = await createNote(app, ownerToken);
  const missing = randomUUID();
  for (const request of [
    { method: "PATCH", url: `/scratchpad/notes/${missing}`, payload: { title: "Gone" } },
    { method: "PATCH", url: `/scratchpad/notes/${missing}/move`, payload: { beforeNoteId: null } },
    { method: "POST", url: `/scratchpad/notes/${missing}/attachments`, payload: textForm("gone.txt", "gone") },
    { method: "DELETE", url: `/scratchpad/notes/${note.id}/attachments/${missing}` },
  ] as const) {
    const response = await app.inject({ ...request, headers: auth(ownerToken) });
    assert.equal(response.statusCode, 404, `${request.method} ${request.url}`);
  }
});
