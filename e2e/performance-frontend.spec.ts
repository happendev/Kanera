import type { APIRequestContext, APIResponse, Route } from "@playwright/test";
import { expect, test } from "./support/fixtures";

async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function fixture(api: APIRequestContext, name: string) {
  const workspace = await json<{ id: string; initialBoard: { id: string } }>(await api.post("/api/workspaces", {
    data: { name, initialBoard: { name }, listNames: ["To do", "Done"], customFields: [] },
  }));
  const boardId = workspace.initialBoard.id;
  const board = await json<{ lists: { id: string }[] }>(await api.get(`/api/boards/${boardId}?includeCards=false`));
  const me = await json<{ id?: string; user?: { id: string } }>(await api.get("/api/me"));
  return { boardId, workspaceId: workspace.id, listId: board.lists[0]!.id, userId: me.user?.id ?? me.id! };
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

test("Global Work queues events behind one background request and retains the latest edit", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const board = await fixture(api, uniqueName("Serialized Global Work"));
  const prefix = uniqueName("Serialized card");
  const card = await json<{ id: string }>(await api.post(`/api/boards/${board.boardId}/lists/${board.listId}/cards`, { data: { title: prefix, assigneeIds: [board.userId] } }));
  await signIn(page, "amelia");
  await page.goto("/my-cards");
  await page.getByRole("button", { name: "Table view", exact: true }).click();
  // The row is already present before the debounced search completes. Wait for that foreground
  // query before measuring background reconciliation, otherwise the held request can be the search.
  const searched = page.waitForResponse((response) => response.url().endsWith("/api/work/cards/query")
    && (response.request().postDataJSON() as { filters?: { q?: string } }).filters?.q === prefix);
  await page.getByRole("searchbox", { name: "Search cards" }).fill(prefix);
  await (await searched).finished();
  await expect(page.getByRole("button", { name: "New card", exact: true })).toBeEnabled();
  const row = page.locator(`.tv-row[data-card-id="${card.id}"]`);
  await expect(row).toBeVisible();
  const release = gate();
  let requests = 0;
  let active = 0;
  let peakConcurrent = 0;
  let firstResponseHeld = false;
  const completedTitles: string[] = [];
  const pendingHandlers = new Set<Promise<void>>();
  const serveRefresh = async (route: Route) => {
    const requestNumber = ++requests;
    active += 1;
    peakConcurrent = Math.max(peakConcurrent, active);
    try {
      const response = await route.fetch({ timeout: 10_000 });
      const body = await response.json() as { cards: { id: string; title: string }[] };
      if (requestNumber === 1) { firstResponseHeld = true; await release.promise; }
      await route.fulfill({ response });
      completedTitles.push(body.cards.find((entry) => entry.id === card.id)?.title ?? "<missing>");
    } finally { active -= 1; }
  };
  const holdFirstRefresh = (route: Route) => {
    const pending = serveRefresh(route);
    pendingHandlers.add(pending);
    void pending.then(() => pendingHandlers.delete(pending), () => pendingHandlers.delete(pending));
    return pending;
  };
  await page.route("**/api/work/cards/query", holdFirstRefresh);
  try {
    await json(await api.patch(`/api/cards/${card.id}`, { data: { title: `${prefix} first` } }));
    // A broken refresh must fail a bounded assertion, rather than leave an unresolved gate until
    // the whole test times out. Cleanup below releases the response even if setup/assertions fail.
    await expect.poll(() => firstResponseHeld).toBe(true);
    for (const suffix of ["second", "latest"]) {
      await json(await api.patch(`/api/cards/${card.id}`, { data: { title: `${prefix} ${suffix}` } }));
      await expect(row.locator('[data-col="title"]')).toContainText(`${prefix} ${suffix}`);
      // Longer than the 180ms realtime debounce: the original implementation starts overlapping
      // requests here. Holding a real response makes this independent of machine/server speed.
      await page.waitForTimeout(250);
    }
    expect(requests, "later events must wait behind the held background response").toBe(1);
    release.release();
    // Socket patches alone can show the latest title even if the queued refresh was dropped.
    // Require a completed authoritative response containing it, without fixing the final count.
    await expect.poll(() => completedTitles.includes(`${prefix} latest`)).toBe(true);
    await expect.poll(() => active).toBe(0);
    expect(peakConcurrent).toBe(1);
    await expect(row.locator('[data-col="title"]')).toContainText(`${prefix} latest`);
    await expect(page.getByRole("button", { name: "New card", exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath("serialized-global-work-latest-edit.png") });
  } finally {
    release.release();
    // Removing interception before the released handler fulfills can auto-handle its route and
    // obscure the intended failure with "Route is already handled". Drain every active handler,
    // including a queued refresh admitted during the drain, before removing this interception.
    let cleanupTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => { while (pendingHandlers.size) await Promise.allSettled([...pendingHandlers]); })(),
        new Promise<never>((_, reject) => {
          cleanupTimeout = setTimeout(() => reject(new Error("Timed out draining Global Work response handlers")), 12_000);
        }),
      ]);
    } finally {
      clearTimeout(cleanupTimeout);
      await page.unroute("**/api/work/cards/query", holdFirstRefresh);
    }
  }
  await testInfo.attach("reconciliation.json", { body: JSON.stringify({ command: "pnpm test:e2e -- e2e/performance-frontend.spec.ts", boardId: board.boardId, cardId: card.id, requests, peakConcurrent, completedTitles }), contentType: "application/json" });
});

test("offline notes keep every body after one note is edited", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const board = await fixture(api, uniqueName("Incremental offline notes"));
  const notes: { id: string; title: string; body: string }[] = [];
  for (let index = 0; index < 4; index += 1) {
    const title = uniqueName(`Complete note ${index}`);
    const created = await json<{ id: string }>(await api.post(`/api/boards/${board.boardId}/notes`, { data: { scope: "team", title } }));
    const body = `Retained content ${index}. ` + Array.from({ length: 500 }, (_, part) => `Complete offline note ${index}, segment ${part}.`).join(" ") + ` End of note ${index}.`;
    await json(await api.patch(`/api/notes/${created.id}`, { data: { content: body } }));
    notes.push({ ...created, title, body });
  }
  const renamed = `${notes[0]!.title} renamed`;
  await signIn(page, "amelia");
  await page.goto(`/b/${board.boardId}?view=notes&noteId=${notes[0]!.id}`);
  const noteBody = page.locator("k-note-editor .ne-viewer .dv-body");
  await expect(noteBody).toHaveText(notes[0]!.body);
  const editResponse = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith(`/api/notes/${notes[0]!.id}`));
  await page.locator("k-note-editor .ne-title").click();
  await page.locator("k-note-editor .ne-title-input").fill(renamed);
  await page.locator("k-note-editor .ne-title-input").press("Enter");
  await (await editResponse).finished();
  await expect(page.locator("k-note-editor .ne-title")).toHaveText(renamed);

  // NotesState is provided by k-notes-view. Prove its old host is destroyed and that a recreated
  // view attempts both network scopes while offline, so existing in-memory notes cannot pass.
  const originalView = await page.locator("k-notes-view").elementHandle();
  const failedOfflineScopes = new Set<string>();
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.pathname === `/api/boards/${board.boardId}/notes`) failedOfflineScopes.add(url.searchParams.get("scope") ?? "");
  });
  await page.context().setOffline(true);
  try {
    await page.getByRole("button", { name: "Board view", exact: true }).click();
    await expect(page.locator("k-notes-view")).toHaveCount(0);
    expect(await originalView!.evaluate((element) => element.isConnected)).toBe(false);
    await page.getByRole("button", { name: "Board Notes", exact: true }).click();
    await expect.poll(() => [...failedOfflineScopes].sort()).toEqual(["personal", "team"]);
    await page.getByRole("group", { name: "Notes" }).getByRole("button", { name: /Team/ }).click();
    for (const [index, note] of notes.entries()) {
      await page.locator("k-notes-tree").getByText(index === 0 ? renamed : note.title, { exact: true }).click();
      await expect(noteBody).toHaveText(note.body);
    }
    await page.screenshot({ path: testInfo.outputPath("complete-notes-offline.png") });
  } finally {
    await page.context().setOffline(false);
    await originalView?.dispose();
  }
  await testInfo.attach("offline-restoration.json", { body: JSON.stringify({ boardId: board.boardId, noteIds: notes.map((note) => note.id), failedOfflineScopes: [...failedOfflineScopes], fullBodiesMatched: notes.length }), contentType: "application/json" });
});
