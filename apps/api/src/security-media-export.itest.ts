import "./test/setup.integration.js";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { httpFixture } from "./test/http-fixtures.js";
import type { APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";

// The test server mounts /media directly. Preserve the signed path and query while
// removing the web proxy prefix and always send the request to the local listener.
function mediaPath(value: string) {
  const url = new URL(value);
  expect(url.pathname).toMatch(/^\/api\/media\//);
  return url.pathname.slice("/api".length) + url.search;
}

async function result<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

// A workspace member without a board grant must not leak through alternate board representations.
void test("board-only guest export excludes unrelated workspace members", async (t) => {
  const { api: owner, workspace, teammate, outsider } = await httpFixture(t);
  const guest = await outsider();
  const priya = await result<{ id: string }>(await (await teammate("member")).get("/me"));
  await result(await owner.patch(`/workspaces/${workspace.id}/members/${priya.id}`, { data: { role: "member" } }));
  expect((await owner.delete(`/boards/${workspace.boardId}/members/${priya.id}`)).status()).toBe(204);
  await result(await owner.post(`/workspaces/${workspace.id}/guests/invitations`, {
    data: { boardId: workspace.boardId, email: "guest@example.com", role: "editor" },
  }));
  expect((await guest.get(`/workspaces/${workspace.id}/members`)).status()).toBe(403);
  const archive = await result<{ members: { email: string }[]; cards: unknown[] }>(await guest.get(`/boards/${workspace.boardId}/export`));
  expect(archive.cards).toEqual([]);
  expect(archive.members.map((member) => member.email)).toContain("guest@example.com");
  expect(archive.members.map((member) => member.email)).not.toContain("member@example.com");
});

void test("media renewal checks current board access and guest storage ownership", async (t) => {
  const { api: owner, workspace, teammate, outsider } = await httpFixture(t);
  const member = await teammate("member");
  const guest = await outsider();
  const priya = await result<{ id: string }>(await member.get("/me"));
  await result(await owner.patch(`/workspaces/${workspace.id}/members/${priya.id}`, { data: { role: "member" } }));
  await result(await owner.post(`/workspaces/${workspace.id}/guests/invitations`, {
    data: { boardId: workspace.boardId, email: "guest@example.com", role: "editor" },
  }));
  const card = await result<{ id: string }>(await owner.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: { title: "Private attachment" } }));
  const upload = async (api: typeof owner) => result<{ url: string }>(await api.post(`/cards/${card.id}/attachments`, {
    multipart: { file: { name: "private.txt", mimeType: "text/plain", buffer: Buffer.from("private fixture content") } },
  }));
  const hostFile = await upload(owner);
  const guestFile = await upload(guest);
  const stale = (url: string) => `${new URL(url).pathname}?t=expired&e=1`;
  const renew = (api: typeof owner, url: string) => api.get("/media/resign", { params: { u: stale(url) } });
  expect((await renew(member, hostFile.url)).status()).toBe(200);
  expect((await renew(guest, guestFile.url)).status()).toBe(200);
  expect((await owner.delete(`/boards/${workspace.boardId}/members/${priya.id}`)).status()).toBe(204);
  expect((await member.get(`/cards/${card.id}`)).ok()).toBe(false);
  expect((await renew(member, hostFile.url)).status()).toBe(404);
  expect((await renew(member, guestFile.url)).status()).toBe(404);
  // The host can renew a guest's upload, and the guest can renew a host upload.
  expect((await renew(owner, guestFile.url)).status()).toBe(200);
  expect((await renew(guest, hostFile.url)).status()).toBe(200);
  // Previously issued bearer capabilities retain their intended lifetime; only renewal is denied.
  expect((await member.get(mediaPath(hostFile.url))).status()).toBe(200);
});

void test("media renewal preserves personal note and scratchpad privacy", async (t) => {
  const { api: owner, workspace, teammate } = await httpFixture(t);
  const otherAdmin = await teammate("admin");
  await result(await owner.patch(`/workspaces/${workspace.id}`, { data: { notesEnabled: true } }));
  const note = await result<{ id: string }>(await owner.post(`/boards/${workspace.boardId}/notes`, { data: { title: "Private note", scope: "personal" } }));
  const scratchpad = await result<{ id: string }>(await owner.post("/scratchpad/notes", { data: { title: "Private scratchpad" } }));
  for (const path of [`/notes/${note.id}/attachments`, `/scratchpad/notes/${scratchpad.id}/attachments`]) {
    const file = await result<{ url: string }>(await owner.post(path, {
      multipart: { file: { name: "private.txt", mimeType: "text/plain", buffer: Buffer.from("private fixture") } },
    }));
    const params = { u: `${new URL(file.url).pathname}?e=1&t=expired` };
    expect((await owner.get("/media/resign", { params })).status()).toBe(200);
    expect((await otherAdmin.get("/media/resign", { params })).status()).toBe(404);
  }
});

void test("archive copies enforce private-file ownership while accessible expired attachments still import", async (t) => {
  const { api: owner, workspace, teammate } = await httpFixture(t);
  const importer = await teammate("admin");
  await result(await owner.patch(`/workspaces/${workspace.id}`, { data: { notesEnabled: true } }));
  const card = await result<{ id: string }>(await owner.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: { title: "Archive attachment access" } }));
  const note = await result<{ id: string }>(await owner.post(`/boards/${workspace.boardId}/notes`, { data: { title: "Private import source", scope: "personal" } }));
  const scratchpad = await result<{ id: string }>(await owner.post("/scratchpad/notes", { data: { title: "Private import source" } }));
  const attachmentSources = [
    { route: `/cards/${card.id}/attachments`, name: "accessible.txt", body: "accessible card bytes", allowed: true },
    { route: `/notes/${note.id}/attachments`, name: "personal-note.txt", body: "private note bytes", allowed: false },
    { route: `/scratchpad/notes/${scratchpad.id}/attachments`, name: "scratchpad.txt", body: "private scratchpad bytes", allowed: false },
  ];
  const attachments = [];
  for (const source of attachmentSources) {
    const file = await result<{ url: string }>(await owner.post(source.route, {
      multipart: { file: { name: source.name, mimeType: "text/plain", buffer: Buffer.from(source.body) } },
    }));
    // Restore must work after an export's capability expires, but only with current authority.
    const stale = new URL(file.url);
    stale.search = "?e=1&t=expired";
    expect((await importer.get("/media/resign", { params: { u: stale.toString() } })).status()).toBe(source.allowed ? 200 : 404);
    attachments.push({ id: randomUUID(), cardId: card.id, url: stale.toString(), mimeType: "text/plain", fileName: source.name });
  }
  const archive = await result<{ lists: { id: string }[] }>(await owner.get(`/boards/${workspace.boardId}/export`));
  const analyzed = await result<{ importId: string }>(await importer.post(`/workspaces/${workspace.id}/imports/kanera-board/analyze`, {
    multipart: { file: { name: "attachment-access.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ ...archive, attachments })) } },
  }));
  const imported = await result<{ createdBoardId: string; attachments: { imported: number; skipped: number }; warnings: string[] }>(await importer.post(`/imports/kanera-board/${analyzed.importId}/commit`, {
    data: {
      board: { name: "Authorized attachment import" },
      lists: Object.fromEntries(archive.lists.map(list => [list.id, { action: "map", targetListId: list.id }])),
      labels: {}, customFields: {}, members: {},
      options: { includeArchived: true, importComments: false, importCustomFields: false, attachmentCopyMode: "copy" },
    },
  }));
  expect(imported.attachments).toEqual({ imported: 1, skipped: 2 });
  expect(imported.warnings).toHaveLength(2);
  const restored = await result<{ attachments: { fileName: string; url: string }[] }>(await importer.get(`/boards/${imported.createdBoardId}/export`));
  expect(restored.attachments.map(file => file.fileName)).toEqual(["accessible.txt"]);
  const copied = await importer.get(mediaPath(restored.attachments[0]!.url));
  expect(copied.status()).toBe(200);
  expect(await copied.text()).toBe("accessible card bytes");
});
