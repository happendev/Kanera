import "./test/setup.integration.js";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { httpFixture } from "./test/http-fixtures.js";
import { pool } from "./db.js";
import type { APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

function sourceArchive(listId: string, authorId: string) {
  const cardId = randomUUID(), fieldId = randomUUID(), commentId = randomUUID();
  return {
    format: "kanera.board.export", version: 1, exportedAt: new Date().toISOString(),
    board: { id: randomUUID(), workspaceId: randomUUID(), name: "Imported source" },
    lists: [{ id: listId, name: "Todo", position: "1000" }], labels: [], members: [],
    cards: [{ id: cardId, listId, title: "Imported card", position: "1000", dueDateLocalDate: "2026-11-01", dueDateSlot: "anyTime", dueDateTimezone: "Europe/Dublin" }],
    customFields: [{ id: fieldId, name: "Imported select", type: "select", options: [
      { id: randomUUID(), label: "Explicit position", position: "42.125" },
      { id: randomUUID(), label: "Legacy default" },
    ] }],
    cardAssignees: [], cardLabelAssignments: [], cardCustomFieldValues: [], cardWatchers: [], attachments: [],
    checklists: [{ id: randomUUID(), cardId, title: "Imported checklist", position: "1000", items: [
      { id: randomUUID(), text: "Imported item", position: "1000", dueDateLocalDate: "2026-11-01", dueDateSlot: "anyTime", dueDateTimezone: "UTC" },
      { id: randomUUID(), text: "Legacy undated item", position: "2000", dueDateTimezone: null },
    ] }],
    comments: [{ id: commentId, cardId, authorId, body: "Imported comment", editedAt: "2026-11-01T12:30:00Z" }],
    commentReactions: [{ commentId, userId: authorId, reactionType: "thumbs_up" }],
  };
}

function analyze(api: APIRequestContext, workspaceId: string, archive: unknown) {
  return api.post(`/workspaces/${workspaceId}/imports/kanera-board/analyze`, {
    multipart: { file: { name: "review-regression.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(archive)) } },
  });
}

function commitBody(archive: ReturnType<typeof sourceArchive>, authorId: string, name: string) {
  return {
    board: { name }, lists: { [archive.lists[0]!.id]: { action: "map", targetListId: archive.lists[0]!.id } }, labels: {},
    customFields: { [archive.customFields[0]!.id]: { action: "create" } }, members: { [authorId]: authorId },
    options: { includeArchived: true, importComments: true, importCustomFields: true, attachmentCopyMode: "skip" },
  };
}

// Older ready plans can contain inputs accepted before validation was tightened. Only fixture
// setup uses SQL; both analysis rejection and commit rejection go through the real API processes.
async function replaceStoredSource(importId: string, source: unknown) {
  await pool.query("update kanera_board_import set source=$1::jsonb where id=$2", [JSON.stringify(source), importId]);
}

void test("archive scalars are rejected at analysis and legacy-plan commit without creating a board", async (t) => {
  const { api, workspace } = await httpFixture(t);
  const me = await (await api.get("/me")).json() as { id: string };
  const archive = sourceArchive(workspace.listId, me.id);
  const before: unknown = await (await api.get(`/workspaces/${workspace.id}/boards`)).json();
  const invalid: Record<string, unknown>[] = [
    { cards: [{ ...archive.cards[0], dueDateTimezone: "Not/AZone" }] },
    ...["10000000000"].map((position) => ({ customFields: [{ ...archive.customFields[0], options: [{ ...archive.customFields[0]!.options[0], position }] }] })),
  ];
  for (const change of invalid) {
    const malformed = { ...archive, ...change };
    const rejected = await analyze(api, workspace.id, malformed);
    expect(rejected.status(), await rejected.text()).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "VALIDATION" });

    const ready = await analyze(api, workspace.id, archive);
    expect(ready.status(), await ready.text()).toBe(201);
    const { importId } = await ready.json() as { importId: string };
    await replaceStoredSource(importId, malformed);
    const committed = await api.post(`/imports/kanera-board/${importId}/commit`, { data: commitBody(archive, me.id, "Rejected import") });
    expect(committed.status(), await committed.text()).toBe(400);
    expect(await committed.json()).toMatchObject({ code: "VALIDATION" });
  }
  expect(await (await api.get(`/workspaces/${workspace.id}/boards`)).json()).toEqual(before);
  const query = await api.post("/work/cards/query", { data: { lens: "portfolio", filters: { overdueOnly: true } } });
  expect(query.status(), await query.text()).toBe(200);
});

void test("valid archived timezones, option positions and reactions still round-trip", async (t) => {
  const { api, workspace } = await httpFixture(t);
  const me = await (await api.get("/me")).json() as { id: string };
  const archive = sourceArchive(workspace.listId, me.id);
  const ready = await analyze(api, workspace.id, archive);
  expect(ready.status(), await ready.text()).toBe(201);
  const { importId } = await ready.json() as { importId: string };
  const committed = await api.post(`/imports/kanera-board/${importId}/commit`, { data: commitBody(archive, me.id, "Valid import") });
  expect(committed.status(), await committed.text()).toBe(200);
  const { createdBoardId } = await committed.json() as { createdBoardId: string };
  const exported = await api.get(`/boards/${createdBoardId}/export`);
  expect(exported.status()).toBe(200);
  const restored = await exported.json() as ReturnType<typeof sourceArchive>;
  expect(restored.cards[0]).toMatchObject({ dueDateTimezone: "Europe/Dublin", dueDateLocalDate: "2026-11-01" });
  expect(restored.checklists[0]!.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: "Imported item", dueDateTimezone: "UTC" }),
    expect.objectContaining({ text: "Legacy undated item", dueDateTimezone: null }),
  ]));
  const options = restored.customFields.find(field => field.name === "Imported select")!.options;
  expect(Number(options.find(option => option.label === "Explicit position")!.position)).toBe(42.125);
  expect(Number(options.find(option => option.label === "Legacy default")!.position)).toBeGreaterThan(0);
  expect(restored.commentReactions).toHaveLength(1);
  expect(restored.commentReactions[0]!.reactionType).toBe("thumbs_up");
  expect(restored.comments[0]!.editedAt).toBe("2026-11-01T12:30:00.000Z");
  const query = await api.post("/work/cards/query", { data: { lens: "portfolio", filters: { overdueOnly: true } } });
  expect(query.status(), await query.text()).toBe(200);
});
