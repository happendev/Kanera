import type { APIResponse } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { openCard, cardTile, expectBoardLoaded } from "./support/ui";

async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as T;
}

// Use owned fixtures for live writes: a broken copy loop, stale source edits or a lost internal
// note must be caught using this test's own boards and workspace.
test("client comments and files arrive live while delivery discussion stays internal", async ({ page, apiAs, signIn, testWorkspace, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const targetName = uniqueName("Internal delivery");
  const targetId = await testWorkspace.addBoard(targetName);
  const listId = testWorkspace.lists.get("Backlog")!;
  await json(await api.post(`/api/boards/${testWorkspace.boardId}/mirrors`, {
    data: { targetBoardId: targetId, lists: [{ sourceListId: listId, targetListId: listId }] },
  }));
  await signIn(page, "amelia", `/b/${targetId}`);
  await expectBoardLoaded(page, targetName);
  const title = uniqueName("Billing export duplicates invoice rows");
  const source = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/cards`, { data: { title, dueDateLocalDate: "2030-04-03", dueDateTimezone: "UTC" } }));
  await expect(cardTile(page, title)).toHaveCount(1);
  const dialog = await openCard(page, title);
  const targetBoard = await json<{ cards: { id: string; title: string }[] }>(await api.post(`/api/boards/${targetId}/open`));
  const copy = targetBoard.cards.find((card) => card.title === title)!;
  const privateNote = "Internal: add a regression fixture before merging the export query fix.";
  const privateComment = await json<{ createdAt: string }>(await api.post(`/api/cards/${copy.id}/comments`, { data: { body: privateNote } }));
  const priya = await apiAs("priya");
  const owner = await json<{ id: string }>(await priya.get("/api/me"));
  await json(await api.put(`/api/cards/${copy.id}/assignees`, { data: { userIds: [owner.id] } }));
  await json(await api.patch(`/api/cards/${copy.id}`, { data: { dueDateLocalDate: "2030-04-05", dueDateSlot: null, dueDateTimezone: "UTC" } }));
  const field = await json<{ id: string }>(await api.post(`/api/workspaces/${testWorkspace.id}/custom-fields`, {
    data: { name: uniqueName("Implementation branch"), type: "text" },
  }));
  await json(await api.put(`/api/cards/${copy.id}/custom-fields/${field.id}`, { data: { valueText: "fix/northstar-invoice-export" } }));
  const commentBody = "Finance confirms the tax column is duplicated too. Please check the revised example.";
  const comment = await json<{ id: string; createdAt: string }>(await api.post(`/api/cards/${source.id}/comments`, { data: { body: commentBody } }));
  await expect(dialog.locator(".comment").filter({ hasText: commentBody })).toHaveCount(1);
  const fileName = "northstar-revised-export.csv";
  const bytes = Buffer.from("invoice_number,net,tax,gross\nNS-1048,1200.00,240.00,1440.00\n");
  const upload = await json<{ createdAt: string }>(await api.post(`/api/cards/${source.id}/attachments`, {
    multipart: { file: { name: fileName, mimeType: "text/csv", buffer: bytes } },
  }));
  await expect(dialog.locator("li.attach-row").filter({ hasText: fileName })).toHaveCount(1);
  expect(Date.parse(privateComment.createdAt)).toBeLessThan(Date.parse(comment.createdAt));
  expect(Date.parse(privateComment.createdAt)).toBeLessThan(Date.parse(upload.createdAt));
  // Exercise a managed core facet as well: it must refresh the description without resetting
  // the destination's independent owner, delivery date, private fields or conversation.
  await json(await api.patch(`/api/cards/${source.id}`, { data: { description: "The revised reproduction includes the duplicated tax column." } }));
  const revised = `${commentBody} The attached CSV has the expected totals.`;
  await json(await api.patch(`/api/comments/${comment.id}`, { data: { body: revised } }));
  await expect(dialog.locator(".comment").filter({ hasText: revised })).toHaveCount(1);
  await expect(dialog.locator(".comment").filter({ hasText: privateNote })).toHaveCount(1);
  const sourceFeed = await json<{ items: { type: string; data: { body?: string } }[] }>(await api.get(`/api/cards/${source.id}/feed?limit=100`));
  expect(sourceFeed.items.some((item) => item.data.body?.includes(privateNote))).toBe(false);
  const detail = await json<{ card: { description: string; dueDateLocalDate: string }; assigneeIds: string[];
    customFieldValues: { fieldId: string; valueText: string | null }[]; attachments: { url: string; fileName: string }[] }>(await api.get(`/api/cards/${copy.id}/detail`));
  await expect.poll(async () => (await json<typeof detail>(await api.get(`/api/cards/${copy.id}/detail`))).card.description)
    .toBe("The revised reproduction includes the duplicated tax column.");
  const settled = await json<typeof detail>(await api.get(`/api/cards/${copy.id}/detail`));
  expect(settled.assigneeIds).toEqual([owner.id]);
  expect(settled.card.dueDateLocalDate).toBe("2030-04-05");
  expect(settled.customFieldValues).toContainEqual(expect.objectContaining({ fieldId: field.id, valueText: "fix/northstar-invoice-export" }));
  const sourceDetail = await json<typeof detail>(await api.get(`/api/cards/${source.id}/detail`));
  expect(sourceDetail.assigneeIds).not.toContain(owner.id);
  expect(sourceDetail.card.dueDateLocalDate).toBe("2030-04-03");
  expect(sourceDetail.customFieldValues.some((value) => value.fieldId === field.id)).toBe(false);
  const copiedFile = detail.attachments.find((file) => file.fileName === fileName)!;
  const downloaded = await api.get(copiedFile.url);
  expect(downloaded.ok()).toBe(true);
  expect(await downloaded.body()).toEqual(bytes);
  await page.screenshot({ path: testInfo.outputPath("live-client-sync.png") });
});

test("idle board mirrors wake, publish live updates and reconcile a paused interval", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const sourceName = uniqueName("Async source");
  const targetName = uniqueName("Async destination");
  const workspace = await json<{ id: string; initialBoard: { id: string } }>(await api.post("/api/workspaces", {
    data: { name: sourceName, initialBoard: { name: sourceName }, listNames: ["Queue", "Done"], customFields: [] },
  }));
  await json(await api.patch(`/api/workspaces/${workspace.id}`, { data: { boardLinkingEnabled: true } }));
  const sourceId = workspace.initialBoard.id;
  const target = await json<{ id: string }>(await api.post(`/api/workspaces/${workspace.id}/boards`, { data: { name: targetName } }));
  const witness = await json<{ id: string }>(await api.post(`/api/workspaces/${workspace.id}/boards`, { data: { name: uniqueName("Worker witness") } }));
  const board = await json<{ lists: { id: string }[] }>(await api.get(`/api/boards/${sourceId}?includeCards=false`));
  const create = (title: string) => api.post(`/api/boards/${sourceId}/lists/${board.lists[0]!.id}/cards`, { data: { title } }).then(json<{ id: string }>);
  const oldTitle = uniqueName("Existing before mirror");
  await create(oldTitle);
  const mirror = await json<{ id: string; lastSyncAt: string }>(await api.post(`/api/boards/${sourceId}/mirrors`, {
    data: { targetBoardId: target.id, lists: [{ sourceListId: board.lists[0]!.id }] },
  }));
  await json(await api.post(`/api/boards/${sourceId}/mirrors`, {
    data: { targetBoardId: witness.id, lists: [{ sourceListId: board.lists[0]!.id }] },
  }));
  const mirrorRows = () => api.get(`/api/boards/${target.id}/mirrors`).then(json<Array<{ id: string; lastSyncAt: string | null; reconcileRequestedAt: string | null; lastError: string | null }>>);
  await signIn(page, "amelia");
  await page.goto(`/b/${target.id}`);
  await expectBoardLoaded(page, targetName);
  // Observe a worker checkpoint before introducing new work. A fixed sleep cannot prove the
  // worker ran on a loaded CI host. Empty-poll write counts are covered by drain.itest.ts.
  await expect.poll(async () => Date.parse((await mirrorRows()).find((row) => row.id === mirror.id)?.lastSyncAt ?? "")).toBeGreaterThan(Date.parse(mirror.lastSyncAt));
  await expect(cardTile(page, oldTitle)).toHaveCount(0);
  const idle = (await mirrorRows()).find((row) => row.id === mirror.id)!;

  const title = uniqueName("Created after idle");
  const sourceCard = await create(title);
  await expect(cardTile(page, title)).toHaveCount(1);
  const renamed = uniqueName("Live mirror rename");
  await json(await api.patch(`/api/cards/${sourceCard.id}`, { data: { title: renamed } }));
  await expect(cardTile(page, renamed)).toHaveCount(1);
  const detail = await openCard(page, renamed);
  const comment = uniqueName("Live mirrored discussion");
  await json(await api.post(`/api/cards/${sourceCard.id}/comments`, { data: { body: comment } }));
  await expect(detail.locator(".comment").filter({ hasText: comment })).toHaveCount(1);
  await page.keyboard.press("Escape");

  await json(await api.patch(`/api/boards/${target.id}/mirrors/${mirror.id}`, { data: { paused: true } }));
  const pausedTitle = uniqueName("Updated during pause");
  await json(await api.patch(`/api/cards/${sourceCard.id}`, { data: { title: pausedTitle } }));
  const createdDuringPause = uniqueName("Created during pause");
  await create(createdDuringPause);
  // The unpaused witness proves the real worker processed this source event before we assert
  // the paused destination stayed unchanged; elapsed time alone would allow a stalled worker
  // to make the negative assertion pass. This query also verifies persisted convergence.
  await expect.poll(async () => {
    const snapshot = await json<{ cards: { title: string }[] }>(await api.post(`/api/boards/${witness.id}/open`));
    return snapshot.cards.map((card) => card.title);
  }).toContain(createdDuringPause);
  const pausedSnapshot = await json<{ cards: { title: string }[] }>(await api.post(`/api/boards/${target.id}/open`));
  expect(pausedSnapshot.cards.map((card) => card.title)).toEqual([renamed]);
  await expect(cardTile(page, renamed)).toHaveCount(1);
  await expect(cardTile(page, pausedTitle)).toHaveCount(0);
  await expect(cardTile(page, createdDuringPause)).toHaveCount(0);

  // Resume resets the event cursor past the paused card events and requests reconciliation.
  // The remaining mirror metadata events carry no card facets, so replay alone cannot recover
  // the rename/new card: the optimized worker must still honor the reconciliation request.
  await json(await api.patch(`/api/boards/${target.id}/mirrors/${mirror.id}`, { data: { paused: false } }));
  await expect(cardTile(page, pausedTitle)).toHaveCount(1);
  await expect(cardTile(page, createdDuringPause)).toHaveCount(1);
  await expect(cardTile(page, oldTitle)).toHaveCount(0);
  await expect.poll(async () => (await mirrorRows()).find((row) => row.id === mirror.id)?.reconcileRequestedAt).toBeNull();
  const resumed = (await mirrorRows()).find((row) => row.id === mirror.id)!;
  expect(resumed.lastError).toBeNull();
  await page.reload();
  await expectBoardLoaded(page, targetName);
  await expect(cardTile(page, pausedTitle)).toHaveCount(1);
  await expect(cardTile(page, createdDuringPause)).toHaveCount(1);
  await expect(cardTile(page, oldTitle)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("async-mirror-reconciled.png") });
  await testInfo.attach("async-mirror-evidence.json", {
    body: JSON.stringify({ reproduce: "pnpm test:e2e -- board-mirrors.spec.ts", workspaceId: workspace.id, sourceId, targetId: target.id, witnessId: witness.id, mirrorId: mirror.id, sourceCardId: sourceCard.id, idle, pausedSnapshot, resumed }, null, 2),
    contentType: "application/json",
  });
});
