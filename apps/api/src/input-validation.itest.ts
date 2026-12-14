import "./test/setup.integration.js";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { httpFixture } from "./test/http-fixtures.js";
import { pool } from "./db.js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const v1 = "/api/v1";

void test("card key lookups reject oversized numbers and resolve lowercase keys", async (t) => {
  const { api, workspace, publicClient } = await httpFixture(t);
  const key = await (await api.post("/me/api-keys", { data: { label: "logged errors" } })).json() as { id: string; secret: string };
  const publicApi = await publicClient(key.secret);
  try {
    const created = await api.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: { title: "API validation" } });
    expect(created.status()).toBe(201);
    const card = await created.json() as { id: string; key: string; organisationKey: string };
    for (const client of [api, publicApi]) {
      const prefix = client === api ? "" : v1;
      const lookup = `${prefix}/organisations/${card.organisationKey}/cards/by-key`;
      for (const invalidKey of ["prompt-1794732052269", "PROMPT-1794732052269", "AB-2147483648", `AB-${"9".repeat(80)}`]) {
        const response = await client.get(`${lookup}/${invalidKey}`);
        expect(response.status(), await response.text()).toBe(404);
      }
      expect(await (await client.get(`${lookup}/${card.key.toLowerCase()}`)).json()).toMatchObject({ id: card.id });
    }
  } finally {
    await api.delete(`/me/api-keys/${key.id}`);
  }
});

void test("corrupt JPEG uploads leave no attachment or stored file and valid uploads still work", async (t) => {
  const { api, workspace, publicClient } = await httpFixture(t);
  const key = await (await api.post("/me/api-keys", { data: { label: "image validation" } })).json() as { id: string; secret: string };
  const publicApi = await publicClient(key.secret);
  try {
    const created = await api.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: { title: "Corrupt image" } });
    expect(created.status()).toBe(201);
    const card = await created.json() as { id: string };
    const jpeg = readFileSync(path.join(import.meta.dirname, "../../../e2e/fixtures/sample.jpg"));
    const me = await (await api.get("/me")).json() as { clientId: string };
    const uploadRoot = path.join(process.env.UPLOADS_DIR!, me.clientId);
    const storedFiles = () => existsSync(uploadRoot)
      ? readdirSync(uploadRoot, { recursive: true, withFileTypes: true })
        .filter(file => file.isFile()).map(file => path.join(file.parentPath, file.name)).sort()
      : [];
    const before = storedFiles();
    for (const client of [api, publicApi]) {
      const prefix = client === api ? "" : v1;
      const response = await client.post(`${prefix}/cards/${card.id}/attachments`, { multipart: {
        file: { name: "truncated.jpg", mimeType: "image/jpeg", buffer: jpeg.subarray(0, Math.floor(jpeg.length / 2)) },
      } });
      expect(response.status(), await response.text()).toBe(400);
    }
    expect(storedFiles()).toEqual(before);
    expect((await (await api.get(`/cards/${card.id}/attachments`)).json() as unknown[])).toEqual([]);
    const valid = await publicApi.post(`${v1}/cards/${card.id}/attachments`, { multipart: {
      file: { name: "valid.jpg", mimeType: "image/jpeg", buffer: jpeg },
    } });
    expect(valid.status(), await valid.text()).toBe(201);
  } finally {
    await api.delete(`/me/api-keys/${key.id}`);
  }
});

void test("rejected board writes leave the board unchanged, and forged media URLs and outsiders get nothing", async (t) => {
  const { api, workspace, publicClient, outsider: createOutsider } = await httpFixture(t);
  const keyResponse = await api.post("/me/api-keys", { data: { label: "validation" } });
  expect(keyResponse.ok()).toBe(true);
  const key = await keyResponse.json() as { id: string; secret: string };
  const publicApi = await publicClient(key.secret);
  try {
    for (const client of [api, publicApi]) {
      const prefix = client === api ? "" : v1;
      expect((await client.get(`${prefix}/workspaces/${workspace.id}/boards`)).status()).toBe(200);
      expect((await client.get(`${prefix}/workspaces/${randomUUID()}/boards`)).status()).toBe(404);
      const rejected = await client.patch(`${prefix}/boards/${workspace.boardId}`, { data: { name: [] } });
      expect(rejected.status()).toBe(400);
      expect(await (await client.get(`${prefix}/boards/${workspace.boardId}`)).json()).toMatchObject({ name: workspace.boardName });
    }
    for (const u of [`/api/media/${workspace.id}/%`, "/api/media/undefined/file.png"]) {
      expect((await api.get("/media/resign", { params: { u } })).status()).toBe(404);
    }
    expect((await api.get(`/media/${workspace.id}/%25`, { params: { t: "a".repeat(32), e: String(Date.now() + 60_000) } })).status()).toBe(404);
    const outsider = await createOutsider();
    expect([403, 404]).toContain((await outsider.get(`/workspaces/${workspace.id}/boards`)).status());
  } finally {
    await api.delete(`/me/api-keys/${key.id}`);
  }
});

void test("notification cursors survive empty polls and page tied timestamps in both directions", async (t) => {
  const { api, workspace, publicClient } = await httpFixture(t);
  const me = await (await api.get("/me")).json() as { id: string; clientId: string };
  const key = await (await api.post("/me/api-keys", { data: { label: "cursor" } })).json() as { id: string; secret: string };
  const publicApi = await publicClient(key.secret);
  try {
    const empty = await publicApi.get(`${v1}/notifications`);
    expect(empty.status()).toBe(200);
    const baseline = await empty.json() as { items: unknown[]; cursor: string };
    expect(baseline.items).toEqual([]);
    const poll = await publicApi.get(`${v1}/notifications`, { params: { since: baseline.cursor } });
    expect(poll.status(), await poll.text()).toBe(200);
    expect(await poll.json()).toMatchObject({ items: [], cursor: baseline.cursor, hasMore: false });

    // Manufacture exact ties in the isolated test database: real fanout timing cannot reliably
    // create millisecond ties. All rows belong to this test's fixture and are cascade-cleaned.
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
    const timestamp = baseline.cursor.split("|")[0]!;
    for (const id of [me.id, me.clientId, workspace.id, workspace.boardId, ...ids]) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    for (const [index, id] of ids.entries()) {
      await pool.query(`INSERT INTO notification (id,user_id,client_id,workspace_id,board_id,reason,created_at)
        VALUES ($1,$2,$3,$4,$5,'board_member_left',$6::timestamptz + interval '1 microsecond' * $7)`,
        [id, me.id, me.clientId, workspace.id, workspace.boardId, timestamp, Math.min(index, 1)]);
    }
    let cursor = baseline.cursor;
    const forward: string[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await publicApi.get(`${v1}/notifications`, { params: { since: cursor, limit: 1 } });
      expect(response.status(), await response.text()).toBe(200);
      const page = await response.json() as { items: { id: string }[]; cursor: string; hasMore: boolean };
      forward.push(...page.items.map(item => item.id));
      expect(page.hasMore).toBe(i < 2);
      cursor = page.cursor;
    }
    expect(forward).toEqual(ids);
    expect((await (await publicApi.get(`${v1}/notifications`, { params: { since: cursor } })).json() as { items: unknown[] }).items).toEqual([]);
    let reverseCursor: string | undefined;
    const reverse: string[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await api.get("/notifications", { params: { limit: 1, ...(reverseCursor ? { cursor: reverseCursor } : {}) } });
      expect(response.status()).toBe(200);
      const page = await response.json() as { items: { id: string }[]; nextCursor: string };
      reverse.push(...page.items.map(item => item.id));
      reverseCursor = page.nextCursor;
    }
    expect(reverse).toEqual([...ids].reverse());
    const secondsOnly = new Date(Date.parse(timestamp) - 1_000).toISOString().replace(/\.\d+Z$/, "Z");
    for (const legacy of [timestamp, `${timestamp}|`, secondsOnly]) {
      const response = await api.get("/notifications", { params: { cursor: legacy } });
      expect(response.status(), await response.text()).toBe(200);
      expect((await response.json() as { items: unknown[] }).items).toEqual([]);
      const forwardPage = await publicApi.get(`${v1}/notifications`, { params: { since: legacy, limit: 30, includeSelf: false } });
      expect(forwardPage.status(), await forwardPage.text()).toBe(200);
      const body = await forwardPage.json() as { items: { id: string }[]; cursor: string; hasMore: boolean };
      expect(body.items.map(item => item.id)).toEqual(ids);
      expect(body.hasMore).toBe(false);
      expect((await (await publicApi.get(`${v1}/notifications`, { params: { since: body.cursor } })).json() as { items: unknown[] }).items).toEqual([]);
    }
  } finally {
    await api.delete(`/me/api-keys/${key.id}`);
  }
});

void test("work history accepts checklist completion keys when paging", async (t) => {
  const { api, workspace } = await httpFixture(t);
  const created = await api.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: { title: "history" } });
  expect(created.status()).toBe(201);
  const card = await created.json() as { id: string };
  const checklistResponse = await api.post(`/cards/${card.id}/checklists`, { data: { title: "History", items: [{ text: "One" }, { text: "Two" }] } });
  expect(checklistResponse.status(), await checklistResponse.text()).toBe(201);
  const checklist = await checklistResponse.json() as { items: { id: string }[] };
  for (const item of checklist.items) {
    expect((await api.patch(`/cards/${card.id}/checklist-items/${item.id}`, { data: { completed: true } })).status()).toBe(200);
  }
  let cursor: string | undefined;
  let usedChecklistCursor = false;
  const seen: string[] = [];
  for (let page = 0; page < 10; page++) {
    if (cursor) usedChecklistCursor ||= (JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { id: string }).id.startsWith("checklistItem:");
    const response = await api.post("/me/work-history", { data: { preset: "today", timeZone: "UTC", limit: 1, ...(cursor ? { cursor } : {}) } });
    expect(response.status(), await response.text()).toBe(200);
    const result = await response.json() as { events: { id: string }[]; nextCursor: string | null };
    seen.push(...result.events.map(event => event.id));
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  expect(usedChecklistCursor).toBe(true);
  expect(new Set(seen).size).toBe(seen.length);
  for (const item of checklist.items) expect(seen).toContain(`checklistItem:${item.id}`);
});

void test("direct writes reject invalid scalar values before mutation or activity", async (t) => {
  const { api, workspace } = await httpFixture(t);
  const created = await api.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: { title: "Scalar boundaries" } });
  expect(created.status()).toBe(201);
  const card = await created.json() as { id: string };
  const numberField = await api.post(`/workspaces/${workspace.id}/custom-fields`, { data: { name: "Number", type: "number" } });
  expect(numberField.status()).toBe(201);
  const field = await numberField.json() as { id: string };
  const urlFieldResponse = await api.post(`/workspaces/${workspace.id}/custom-fields`, { data: { name: "URL", type: "url" } });
  expect(urlFieldResponse.status()).toBe(201);
  const urlField = await urlFieldResponse.json() as { id: string };
  const detailBefore = await api.get(`/cards/${card.id}/detail`);
  expect(detailBefore.status()).toBe(200);
  const before: unknown = await detailBefore.json();
  const feedResponse = await api.get(`/cards/${card.id}/feed`);
  expect(feedResponse.status()).toBe(200);
  const activityBefore: unknown = await feedResponse.json();
  const invalid = [
    ...["javascript:alert(1)", "data:text/html,<script>alert(1)</script>"].map(valueUrl => ({ method: "put" as const, url: `/cards/${card.id}/custom-fields/${urlField.id}`, data: { valueUrl } })),
    ...["1e999999"].map(valueNumber => ({ method: "put" as const, url: `/cards/${card.id}/custom-fields/${field.id}`, data: { valueNumber } })),
    ...["2026-02-30"].map(dueDateLocalDate => ({ method: "patch" as const, url: `/cards/${card.id}`, data: { dueDateLocalDate } })),
  ];
  for (const request of invalid) {
    const response = await api[request.method](request.url, { data: request.data });
    expect(response.status(), `${JSON.stringify(request.data)}: ${await response.text()}`).toBe(400);
  }
  const run = await api.post(`/cards/${card.id}/agent-runs`, { data: { title: "Unsafe run URL", externalUrl: "javascript:alert(1)" } });
  expect(run.status(), await run.text()).toBe(400);
  expect(await (await api.get(`/cards/${card.id}/detail`)).json()).toEqual(before);
  expect(await (await api.get(`/cards/${card.id}/feed`)).json()).toEqual(activityBefore);
  // Decimal/exponent strings preserve the API's string-or-number contract, and leap days remain valid.
  expect((await api.put(`/cards/${card.id}/custom-fields/${field.id}`, { data: { valueNumber: "-1.25e2" } })).status()).toBe(200);
  expect((await api.patch(`/cards/${card.id}`, { data: { dueDateLocalDate: "2028-02-29" } })).status()).toBe(200);
});

void test("decoded text and uploaded archives reject unsafe values before storage", async (t) => {
  const { api, workspace } = await httpFixture(t);
  const boardBefore: unknown = await (await api.get(`/boards/${workspace.boardId}`)).json();
  const nul = await api.patch(`/boards/${workspace.boardId}`, { data: { name: "unsafe\u0000name" } });
  expect(nul.status(), await nul.text()).toBe(400);
  expect(await (await api.get(`/boards/${workspace.boardId}`)).json()).toEqual(boardBefore);
  const exported = await api.get(`/boards/${workspace.boardId}/export`);
  expect(exported.status(), await exported.text()).toBe(200);
  const archive = await exported.json() as { board: Record<string, unknown>; lists: { id: string }[] };
  const fieldId = randomUUID();
  for (const changes of [
    { cardCustomFieldValues: [{ cardId: randomUUID(), fieldId, valueNumber: "NaN" }] },
    { board: { ...archive.board, name: "bad\u0000archive" } },
  ]) {
    const response = await api.post(`/workspaces/${workspace.id}/imports/kanera-board/analyze`, { multipart: { file: { name: `${"invalid"}.json`, mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ ...archive, ...changes })) } } });
    expect(response.status(), await response.text()).toBe(400);
  }
});

void test("public replay fingerprints reject excessive JSON nesting without side effects", async (t) => {
  const { api, workspace, publicClient } = await httpFixture(t);
  const key = await (await api.post("/me/api-keys", { data: { label: "depth" } })).json() as { id: string; secret: string };
  const publicApi = await publicClient(key.secret);
  try {
    const body = '{"name":"Unsafe change","extension":' + '['.repeat(10_000) + 'null' + ']'.repeat(10_000) + '}';
    const response = await publicApi.patch(`${v1}/boards/${workspace.boardId}`, { headers: { "content-type": "application/json", "idempotency-key": randomUUID() }, data: body });
    expect(response.status(), await response.text()).toBe(400);
    expect(await (await api.get(`/boards/${workspace.boardId}`)).json()).toMatchObject({ name: workspace.boardName });
  } finally {
    await api.delete(`/me/api-keys/${key.id}`);
  }
});

void test("text search and external-link decoders handle malformed embedded identifiers", async (t) => {
  const { api, workspace } = await httpFixture(t);
  for (const q of ["AB-2147483648", `AB-${"9".repeat(150)}`]) {
    const response = await api.get("/search", { params: { q } });
    expect(response.status(), await response.text()).toBe(200);
  }
  const created = await api.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: { title: 'validationneedle <a href=javascript:alert(1)>unsafe link</a> remains text' } });
  expect(created.status()).toBe(201);
  const results = await (await api.get("/search", { params: { q: "validationneedle" } })).json() as { cards: { snippet: string }[] };
  expect(results.cards.length).toBeGreaterThan(0);
  for (const result of results.cards) expect(result.snippet).not.toMatch(/<(?!\/?mark>)/);
  const embedded = await api.post(`/boards/${workspace.boardId}/lists/${workspace.listId}/cards`, { data: {
    title: "Malformed internal link remains text", description: `[Example](/w/${workspace.id}/notes?noteId=${"f".repeat(36)})`,
  } });
  expect(embedded.status(), await embedded.text()).toBe(201);
  const github = await api.post("/github-links/resolve", { data: { workspaceId: workspace.id, urls: ["https://github.com/example/repo/releases/tag/%"] } });
  expect(github.status(), await github.text()).toBe(200);
});


void test("direct organisation configuration rejects header and protocol injection", async (t) => {
  const { api } = await httpFixture(t);
  const before: unknown = await (await api.get("/clients/me")).json();
  const smtp = { host: "mail.example.test", port: 587, security: "starttls", fromEmail: "sender@example.test" };
  for (const data of [
    { smtpConfig: { ...smtp, fromName: "Sender\r\nBcc: injected@example.test" } },
    { smtpConfig: { ...smtp, host: "mail.example.test\r\nMAIL FROM: x" } },
    { storageConfig: { kind: "s3", endpoint: "file:///etc/passwd", region: "test", bucket: "test", accessKeyId: "test", secretAccessKey: "test" } },
  ]) {
    const response = await api.patch("/clients/me", { data });
    expect(response.status(), await response.text()).toBe(400);
  }
  expect(await (await api.get("/clients/me")).json()).toEqual(before);
});

void test("external import identifiers cannot inherit mappings from object prototypes", async (t) => {
  const { api, workspace } = await httpFixture(t);
  const source = {
    id: "board", name: "Imported board",
    lists: [{ id: "constructor", name: "Must stay skipped" }, { id: "safe", name: "Imported list" }],
    labels: [{ id: "label", name: "Prototype color", color: "constructor" }],
    customFields: [{ id: "field", name: "Prototype type", type: "constructor" }],
    cards: [{ id: "card", idList: "safe", name: "Imported card", idMembers: ["constructor"] }],
    actions: [{ id: "comment", type: "commentCard", date: "0000-01-01T00:00:00Z", data: { card: { id: "card" }, text: "Legacy invalid timestamp" } }],
  };
  const analyzed = await api.post(`/workspaces/${workspace.id}/imports/trello/analyze`, { multipart: {
    file: { name: "prototype-ids.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(source)) },
  } });
  expect(analyzed.status(), await analyzed.text()).toBe(201);
  const plan = await analyzed.json() as { importId: string; manifest: { labels: { suggestedToken: string }[]; customFields: { suggestedType: string }[] } };
  expect(plan.manifest.labels[0]?.suggestedToken).toBe("gray");
  expect(plan.manifest.customFields[0]?.suggestedType).toBe("text");
  const committed = await api.post(`/imports/${plan.importId}/commit`, { data: {
    board: { name: "Import mappings" }, lists: { safe: { action: "create" } },
    labels: { label: { action: "create" } }, customFields: { field: { action: "create" } }, members: {}, options: { attachmentCopyMode: "skip" },
  } });
  expect(committed.status(), await committed.text()).toBe(200);
  expect(await committed.json()).toMatchObject({ lists: { created: 1 }, labels: { created: 1 }, customFields: { created: 1 }, cards: { created: 1 }, comments: 1 });
});

void test("direct board, notification and work-history searches never cast oversized key-like text to int4", async (t) => {
  const { api, workspace } = await httpFixture(t);
  const q = `AB-${"9".repeat(150)}`;
  const from = new Date(Date.now() - 86_400_000).toISOString();
  const to = new Date(Date.now() + 86_400_000).toISOString();
  const responses = await Promise.all([
    api.get("/notifications", { params: { q } }),
    api.get(`/boards/${workspace.boardId}/completed`, { params: { q } }),
    api.get(`/boards/${workspace.boardId}/work-done`, { params: { q, from, to, timeZone: "UTC" } }),
    api.get(`/boards/${workspace.boardId}/work-done/summary`, { params: { q, from, to, timeZone: "UTC" } }),
  ]);
  const statuses: number[] = [];
  for (const response of responses) {
    statuses.push(response.status());
    await response.body();
  }
  expect(statuses).toEqual([200, 200, 200, 200]);
});
