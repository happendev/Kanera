import { SocketLink } from "./support/socket";
import type { APIRequestContext, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./support/fixtures";

async function drafts(page: Page) {
  return page.evaluate(() => localStorage.getItem("kanera:editor-drafts") ?? "{}");
}

for (const surface of ["description", "comment-new", "comment-edit"] as const) {
  test(`${surface}: saving in another tab cannot clear this tab's draft`, async ({ page, signIn, apiAs, testWorkspace }) => {
    const api = await apiAs("amelia");
    const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
      data: { title: "Draft ownership", description: "Original text" },
    });
    expect(created.ok()).toBe(true);
    const card = await created.json() as { id: string };
    if (surface === "comment-edit") {
      expect((await api.post(`/api/cards/${card.id}/comments`, { data: { body: "Original text" } })).ok()).toBe(true);
    }
    const url = `/b/${testWorkspace.boardId}/c/${card.id}`;
    await signIn(page, "amelia", url);
    const other = await page.context().newPage();
    await other.goto(url);
    const host = (tab: Page) => tab.locator(surface === "description" ? "k-card-detail-description" : surface === "comment-new" ? ".comment-form" : ".comment").first();
    const start = (tab: Page) => surface === "description"
      ? host(tab).locator(".description-viewer-wrap")
      : host(tab).getByRole("button", { name: surface === "comment-new" ? "Write a comment..." : "Edit", exact: true });
    // Finish mounting both tabs before writing the first draft; otherwise the second tab may
    // restore it automatically during startup and already be editing when we try to click Edit.
    await expect(start(other)).toBeVisible();
    for (const tab of [page, other]) {
      await start(tab).click();
      await host(tab).locator(".tiptap").fill(tab === page ? "First tab draft" : "Published from second tab");
    }
    // The first tab's latest work is the shared recovery copy when the second tab saves.
    const text = "First tab draft continued";
    await host(page).locator(".tiptap").fill(text);
    await expect.poll(() => drafts(page)).toContain(text);
    await host(other).getByRole("button", { name: surface === "comment-new" ? "Send" : "Save", exact: true }).click();
    await expect(host(other).locator(".tiptap")).toHaveCount(0);
    await expect.poll(() => drafts(page)).toContain(text);
    page.once("dialog", (dialog) => void dialog.accept());
    await page.reload();
    await expect(host(page)).toContainText(text);
  });
}

test("a checklist description save cannot clear a newer edit after reopening its drawer", async ({ page, signIn, apiAs, testWorkspace }) => {
  const api = await apiAs("amelia");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title: "Checklist recovery" } });
  expect(created.ok()).toBe(true);
  const card = await created.json() as { id: string };
  const checklistResponse = await api.post(`/api/cards/${card.id}/checklists`, { data: { title: "Checklist" } });
  expect(checklistResponse.ok()).toBe(true);
  const checklist = await checklistResponse.json() as { id: string };
  const itemResponse = await api.post(`/api/cards/${card.id}/checklists/${checklist.id}/items`, { data: { text: "Item" } });
  expect(itemResponse.ok()).toBe(true);
  const item = await itemResponse.json() as { id: string };
  const endpoint = `/api/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`;
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}/c/${card.id}`);
  const panel = page.locator(".checklist-item-panel");
  const open = async () => {
    await page.locator(".checklist-item-text").filter({ hasText: /^Item$/ }).click();
    await expect(panel.locator(".tiptap").or(panel.locator(".description-viewer-wrap"))).toBeVisible();
    if (!await panel.locator(".tiptap").isVisible()) await panel.locator(".description-viewer-wrap").click();
    await expect(panel.locator(".tiptap")).toBeEditable();
  };
  await open();
  await panel.locator(".tiptap").fill("First submitted text");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  await page.route(`**${endpoint}`, async (route) => {
    if (held || route.request().method() !== "PATCH") return route.continue();
    const response = await route.fetch();
    held = true;
    await pending;
    await route.fulfill({ response });
  });
  try {
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => held).toBe(true);
    page.once("dialog", (dialog) => void dialog.accept());
    await panel.getByRole("button", { name: "Back to card", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await open();
    const text = "Newer checklist description";
    await panel.locator(".tiptap").fill(text);
    const acknowledged = page.waitForResponse((response) => response.url().endsWith(endpoint) && response.request().method() === "PATCH");
    release();
    expect((await acknowledged).ok()).toBe(true);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(panel.locator(".tiptap")).toHaveText(text);
    await expect.poll(() => drafts(page)).toContain(text);
    page.once("dialog", (dialog) => void dialog.accept());
    await page.reload();
    await open();
    await expect(panel.locator(".tiptap")).toHaveText(text);
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(panel.locator(".tiptap")).toHaveCount(0);
    await expect(panel).toContainText(text);
  } finally {
    release();
  }
});

async function savedContent(api: APIRequestContext, id: string): Promise<string | undefined> {
  const response = await api.get("/api/scratchpad/notes");
  expect(response.ok(), await response.text()).toBe(true);
  const notes = await response.json() as { id: string; content: string }[];
  return notes.find((note) => note.id === id)?.content;
}

async function scratchpadDrafts(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("kanera:editor-drafts") ?? "{}") as unknown);
}

test("a single docked scratchpad preserves text across late foreground reads and reconnect", async ({ page, signIn, apiAs }, info) => {
  const api = await apiAs("amelia");
  const created = await api.post("/api/scratchpad/notes", { data: { title: "Existing page" } });
  expect(created.ok()).toBe(true);
  const note = await created.json() as { id: string };
  expect((await api.patch(`/api/scratchpad/notes/${note.id}`, { data: { content: "Original text" } })).ok()).toBe(true);
  const link = await SocketLink.install(page.context());
  await signIn(page, "amelia");
  await page.getByRole("button", { name: "Scratchpad", exact: true }).click();
  const editor = page.locator("k-scratchpad-panel .ProseMirror");
  await expect(editor).toHaveText("Original text");
  let release!: () => void;
  let held = false;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/scratchpad/notes", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    held = true;
    await pending;
    await route.fulfill({ response });
  });
  try {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => held).toBe(true);
    await editor.fill("Original text with my morning notes");
    await expect.poll(() => savedContent(api, note.id)).toBe("Original text with my morning notes");
    await expect.poll(() => scratchpadDrafts(page)).toEqual({});
    const refreshed = page.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith("/api/scratchpad/notes"));
    release();
    await refreshed;
    await expect(editor).toHaveText("Original text with my morning notes");
    await page.unrouteAll({ behavior: "wait" });
    await link.cut();
    await expect.poll(() => link.refusedAttempts).toBeGreaterThan(0);
    // Cutting realtime leaves HTTP available. Refuse saves too, otherwise a fast PATCH clears
    // the recovery draft before we can observe the unsaved text.
    const saveUrl = `**/api/scratchpad/notes/${note.id}`;
    await page.route(saveUrl, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      await route.abort("connectionreset");
    });
    await editor.fill("Original text with my morning notes and offline additions");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    // The client may reject the save before HTTP once its offline indicator catches up.
    await expect(page.locator("k-scratchpad-panel").getByRole("status")).toHaveText("Not saved");
    await expect.poll(async () => JSON.stringify(await scratchpadDrafts(page))).toContain("offline additions");
    expect(await savedContent(api, note.id)).toBe("Original text with my morning notes");
    await page.unroute(saveUrl);
    link.restore();
    // A refused handshake can recover through the 15-second reconnect watchdog.
    await expect.poll(() => link.connectionCount, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => savedContent(api, note.id)).toBe("Original text with my morning notes and offline additions");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(editor).toHaveText("Original text with my morning notes and offline additions");
    await page.screenshot({ path: info.outputPath("single-tab-foreground.png") });
  } finally {
    release();
    link.restore();
  }
});

test("an idle scratchpad session cannot autosave received text over a newer edit", async ({ page, signIn, pageAs, apiAs, uniqueName }, info) => {
  const api = await apiAs("amelia");
  const created = await api.post("/api/scratchpad/notes", { data: { title: uniqueName("Scratchpad save recovery") } });
  expect(created.ok(), await created.text()).toBe(true);
  const note = await created.json() as { id: string };
  await signIn(page, "amelia");
  await page.goto("/scratchpad");
  const other = await pageAs("amelia");
  await other.goto("/scratchpad");
  const editor = page.locator("k-scratchpad-panel .ProseMirror");
  const otherEditor = other.locator("k-scratchpad-panel .ProseMirror");
  await expect(editor).toBeVisible();
  await expect(otherEditor).toBeVisible();

  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const idleWrites: unknown[] = [];
  await other.route(`**/api/scratchpad/notes/${note.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    idleWrites.push(route.request().postDataJSON());
    await pending;
    await route.continue();
  });
  try {
    await editor.fill("First thought");
    await expect.poll(() => savedContent(api, note.id)).toBe("First thought");
    await expect(otherEditor).toHaveText("First thought");
    // Bound the observation past the 600 ms autosave debounce. Only the writing session may
    // issue a PATCH; the idle session must treat incoming text as already persisted.
    await other.waitForTimeout(900);
    await editor.fill("First thought and the important new notes");
    await expect.poll(() => savedContent(api, note.id)).toBe("First thought and the important new notes");
    await expect.poll(() => scratchpadDrafts(page)).toEqual({});
    release();
    // Allow a mistakenly queued idle write to commit and fan out through the real outbox.
    await other.waitForTimeout(1500);
    await info.attach("save-recovery-evidence.json", {
      body: JSON.stringify({ idleWrites, persisted: await savedContent(api, note.id), writerText: await editor.innerText(), writerDrafts: await scratchpadDrafts(page), idleDrafts: await scratchpadDrafts(other) }, null, 2),
      contentType: "application/json",
    });
    await page.screenshot({ path: info.outputPath("scratchpad-recovery-desktop.png"), animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: info.outputPath("scratchpad-recovery-phone.png"), animations: "disabled" });
    expect(idleWrites).toEqual([]);
    await expect.poll(() => savedContent(api, note.id)).toBe("First thought and the important new notes");
    await expect(editor).toHaveText("First thought and the important new notes");
    await expect(otherEditor).toHaveText("First thought and the important new notes");
  } finally {
    release();
    await other.unrouteAll({ behavior: "wait" });
  }
});

async function foreground(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function scratchpadEvidence(page: Page, info: TestInfo, name: string, details: unknown) {
  await info.attach(`${name}.json`, { body: JSON.stringify(details, null, 2), contentType: "application/json" });
  await page.screenshot({ path: info.outputPath(`${name}-desktop.png`), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath(`${name}-phone.png`), animations: "disabled" });
  await page.setViewportSize({ width: 1440, height: 900 });
}

for (const saveSucceeds of [true, false]) {
  test(`a single-tab background read failure preserves ${saveSucceeds ? "saved" : "unsaved"} text`, async ({ page, signIn, apiAs }, info) => {
    const api = await apiAs("amelia");
    const created = await api.post("/api/scratchpad/notes", { data: { title: "Morning scratchpad" } });
    expect(created.ok()).toBe(true);
    const note = await created.json() as { id: string };
    expect((await api.patch(`/api/scratchpad/notes/${note.id}`, { data: { content: "Yesterday's notes" } })).ok()).toBe(true);
    await signIn(page, "amelia");
    await page.getByRole("button", { name: "Scratchpad", exact: true }).click();
    const editor = page.locator("k-scratchpad-panel .ProseMirror");
    await expect(editor).toHaveText("Yesterday's notes");
    const morning = "Yesterday's notes plus this morning's work";
    if (!saveSucceeds) {
      await page.route(`**/api/scratchpad/notes/${note.id}`, (route) => route.request().method() === "PATCH"
        ? route.abort("connectionreset") : route.continue());
    }
    await editor.fill(morning);
    if (saveSucceeds) {
      await expect.poll(() => savedContent(api, note.id)).toBe(morning);
      await expect.poll(() => scratchpadDrafts(page)).toEqual({});
    } else {
      await expect.poll(async () => JSON.stringify(await scratchpadDrafts(page))).toContain(morning);
    }

    let failedRead = false;
    await page.route("**/api/scratchpad/notes", async (route) => {
      if (route.request().method() !== "GET" || failedRead) return route.continue();
      failedRead = true;
      await route.abort("connectionreset");
    });
    const failedRequest = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/api/scratchpad/notes") && request.method() === "GET");
    await foreground(page);
    await failedRequest;
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect.poll(() => failedRead).toBe(true);
    // A background read failure must leave the warm editor and its current document mounted.
    await expect(editor).toHaveText(morning);
    // Recovery is another automatic foreground read; no close/reopen, second tab or user retry.
    await foreground(page);
    await expect(editor).toBeVisible();
    const restored = await editor.innerText();
    const persistedBeforeTyping = await savedContent(api, note.id);
    await scratchpadEvidence(page, info, "background-read-recovery", { restored, persistedBeforeTyping, drafts: await scratchpadDrafts(page) });

    // A display-only rollback becomes a destructive write when the user continues typing.
    await editor.press("Control+End");
    await page.keyboard.insertText(" continued");
    if (saveSucceeds) await expect.poll(() => savedContent(api, note.id)).toBe(`${restored} continued`);
    else await expect.poll(async () => JSON.stringify(await scratchpadDrafts(page))).toContain(`${restored} continued`);
    await info.attach("after-next-keystroke.json", {
      body: JSON.stringify({ persisted: await savedContent(api, note.id), drafts: await scratchpadDrafts(page) }, null, 2),
      contentType: "application/json",
    });
    expect(restored).toBe(morning);
    if (saveSucceeds) expect(await savedContent(api, note.id)).toBe(`${morning} continued`);
  });
}

test("a late scratchpad acknowledgement preserves newer work after closing the dock", async ({ page, signIn, apiAs }, info) => {
  const api = await apiAs("amelia");
  const created = await api.post("/api/scratchpad/notes", { data: { title: "Delayed autosave" } });
  expect(created.ok()).toBe(true);
  const note = await created.json() as { id: string };
  await signIn(page, "amelia");
  await page.getByRole("button", { name: "Scratchpad", exact: true }).click();
  const editor = page.locator("k-scratchpad-panel .ProseMirror");
  await expect(editor).toBeVisible();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  let rejected = false;
  await page.route(`**/api/scratchpad/notes/${note.id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    if (held) { rejected = true; return route.abort("connectionreset"); }
    const response = await route.fetch();
    held = true;
    await pending;
    await route.fulfill({ response });
  });
  try {
    await editor.fill("First saved sentence");
    await expect.poll(() => held).toBe(true);
    await editor.fill("First saved sentence with additional unsaved work");
    await page.getByRole("button", { name: "Close scratchpad", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const before = await scratchpadDrafts(page);
    release();
    await expect.poll(() => rejected).toBe(true);
    const after = await scratchpadDrafts(page);
    await scratchpadEvidence(page, info, "late-save-closed-dock", { before, after, persisted: await savedContent(api, note.id) });
    // Reload only after confirming the second save failed: recovery must not depend on RAM.
    await page.unrouteAll({ behavior: "wait" });
    page.once("dialog", (dialog) => void dialog.accept());
    await page.reload();
    await page.getByRole("button", { name: "Scratchpad", exact: true }).click();
    await expect(editor).toBeVisible();
    await scratchpadEvidence(page, info, "late-save-after-reload", { restored: await editor.innerText(), drafts: await scratchpadDrafts(page) });
    expect(JSON.stringify(after)).toContain("additional unsaved work");
    await expect(editor).toHaveText("First saved sentence with additional unsaved work");
  } finally {
    release();
  }
});
