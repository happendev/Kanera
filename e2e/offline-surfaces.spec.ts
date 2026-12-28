import { json as result } from "./support/helpers";
import type { Locator } from "@playwright/test";
import { test, expect } from "./support/fixtures";
import { SocketLink } from "./support/socket";

async function readOnly(queue: Locator, title: string) {
  await expect(queue).toContainText(title);
  const rows = queue.locator(".panel-row");
  expect(await rows.count()).toBeGreaterThan(0);
  for (const row of await rows.all()) await expect(row).toHaveClass(/cdk-drag-disabled/);
  await rows.first().dispatchEvent("contextmenu");
  await expect(queue.locator("k-card-actions-menu")).toHaveCount(0);
  await expect(queue.locator(".row-tools")).toHaveCount(0);
  await expect(queue.getByRole("button", { name: /Add card/ })).toHaveCount(0);
}

test("Up next restores the latest saved queue offline without editing, then refreshes on reconnect", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const me = await result<{ id: string; clientId: string; activeClientId?: string }>(await api.get("/api/me"));
  const workspace = await result<{ id: string; initialBoard: { id: string } }>(await api.post("/api/workspaces", {
    data: { name: uniqueName("Offline queue"), initialBoard: { name: uniqueName("Offline queue board") } },
  }));
  const board = await result<{ lists: { id: string }[] }>(await api.get(`/api/boards/${workspace.initialBoard.id}?includeCards=false`));
  const title = uniqueName("Cached next task");
  const updatedTitle = uniqueName("Latest next task");
  const reconnectedTitle = uniqueName("Updated while disconnected");
  const card = await result<{ id: string }>(await api.post(`/api/boards/${workspace.initialBoard.id}/lists/${board.lists[0]!.id}/cards`, {
    data: { title, assigneeIds: [me.id] },
  }));
  await result(await api.post(`/api/work/priorities/${me.id}/cards`, { data: { cardId: card.id, beforeId: null } }));
  const socket = await SocketLink.install(page.context());
  const drawer = page.getByRole("dialog", { name: "Up next", exact: true });
  const cachedKey = `${me.activeClientId ?? me.clientId}:${me.id}`;
  try {
    await signIn(page, "amelia");
    await expect(page.locator("k-home k-priority-queue")).toContainText(title);
    // Warm the route and lazy drawer: the dev server has no production service-worker asset cache.
    await page.locator('aside.sidebar a[href="/my-cards"]').click();
    await expect(page.locator("k-global-work")).toBeVisible();
    await page.getByRole("button", { name: "Board view", exact: true }).click();
    await page.keyboard.press("u");
    await expect(drawer).toContainText(title);
    await result(await api.patch(`/api/cards/${card.id}`, { data: { title: updatedTitle } }));
    await expect(drawer).toContainText(updatedTitle);
    // Require the realtime update to reach IndexedDB before destroying the entire Angular session.
    await expect.poll(() => page.evaluate(async ({ key, cardId }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("kanera-offline");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Could not open offline cache"));
      });
      try {
        return await new Promise<string | null>((resolve) => {
          if (!db.objectStoreNames.contains("priorityQueues")) return resolve(null);
          const request = db.transaction("priorityQueues").objectStore("priorityQueues").get(key);
          request.onsuccess = () => {
            const saved = request.result as { response: { items: { card: { id: string; title: string } | null }[] } } | undefined;
            resolve(saved?.response.items.find((item) => item.card?.id === cardId)?.card?.title ?? null);
          };
        });
      } finally { db.close(); }
    }, { key: cachedKey, cardId: card.id })).toBe(updatedTitle);
    await page.keyboard.press("Escape");
    await socket.cut();
    await expect.poll(() => socket.refusedAttempts).toBeGreaterThan(0);
    // Permit static dev assets for a cold reload while all API and realtime traffic is unavailable.
    await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }));
    await page.reload();
    await expect(page.locator("k-app-shell")).toBeVisible();
    await page.getByRole("button", { name: /^Up next/ }).first().click();
    await readOnly(drawer, updatedTitle);
    await expect(drawer).toContainText("Offline copy from");
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: testInfo.outputPath(`offline-up-next-${width}.png`), animations: "disabled" });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    const dockToggle = page.locator("k-global-work .up-next-toggle");
    await expect(dockToggle).toBeEnabled();
    const dock = page.locator("k-up-next-panel");
    if (!await dock.isVisible()) await dockToggle.click();
    await readOnly(dock, updatedTitle);
    await expect(dock).toContainText("Offline copy from");
    await page.screenshot({ path: testInfo.outputPath("offline-up-next-my-cards.png"), animations: "disabled" });
    await dock.getByRole("button", { name: "Close Up next", exact: true }).click();
    await page.locator('aside.sidebar a.nav-item[href="/"]').click();
    await readOnly(page.locator("k-home k-priority-queue"), updatedTitle);
    // Server changes made during the outage replace the snapshot when connectivity returns.
    await result(await api.patch(`/api/cards/${card.id}`, { data: { title: reconnectedTitle } }));
    await page.unroute("**/api/**");
    socket.restore();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
      window.dispatchEvent(new Event("online"));
    });
    await page.keyboard.press("u");
    await expect(drawer).toContainText(reconnectedTitle);
    await expect(drawer.locator(".panel-row").filter({ hasText: reconnectedTitle })).not.toHaveClass(/cdk-drag-disabled/);
    await expect(drawer).not.toContainText("Offline copy from");
  } finally {
    socket.restore();
    await page.unroute("**/api/**");
    await api.delete(`/api/workspaces/${workspace.id}`);
  }
});

test("Team overview and a teammate's queue survive offline reloads, stay read-only and refresh on reconnect", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const teammate = await apiAs("priya");
  const person = await result<{ id: string; displayName: string }>(await teammate.get("/api/me"));
  const workspace = await result<{ id: string; initialBoard: { id: string } }>(await api.post("/api/workspaces", {
    data: { name: uniqueName("Offline team"), initialBoard: { name: uniqueName("Team cache") } },
  }));
  const socket = await SocketLink.install(page.context());
  try {
    await result(await api.post(`/api/workspaces/${workspace.id}/members`, { data: { userId: person.id, role: "admin" } }));
    const board = await result<{ lists: { id: string }[] }>(await api.get(`/api/boards/${workspace.initialBoard.id}?includeCards=false`));
    const title = uniqueName("Offline team work");
    const make = async (suffix: string, assigneeIds: string[]) => result<{ id: string; title: string }>(await teammate.post(`/api/boards/${workspace.initialBoard.id}/lists/${board.lists[0]!.id}/cards`, { data: { title: `${title} ${suffix}`, assigneeIds } }));
    const queued = await make("queued", [person.id]);
    const active = await make("recently active", [person.id]);
    // Focusing a teammate requires multiple people in the cached overview. Supply the other
    // person explicitly instead of relying on unrelated demo assignments to show the strip.
    const other = await result<{ id: string }>(await (await apiAs("marcus")).get("/api/me"));
    await result(await api.post(`/api/workspaces/${workspace.id}/members`, { data: { userId: other.id, role: "admin" } }));
    await make("other teammate work", [other.id]);
    await result(await api.patch(`/api/lists/${board.lists[1]!.id}`, { data: { inProgress: true } }));
    const unowned = await make("unowned", []);
    await result(await teammate.post(`/api/cards/${unowned.id}/move`, { data: { listId: board.lists[1]!.id, afterCardId: null } }));
    await result(await teammate.post(`/api/work/priorities/${person.id}/cards`, { data: { cardId: queued.id, afterId: null } }));
    await signIn(page, "amelia");
    await page.goto("/team-cards");
    await page.getByRole("searchbox", { name: "Search cards", exact: true }).fill(title);
    await page.getByRole("button", { name: "Team overview", exact: true }).click();
    const overview = page.locator("k-team-overview");
    const dock = page.locator("k-up-next-panel");
    const personPanel = overview.locator("section.person").filter({ has: page.locator(".person-name", { hasText: person.displayName }) });
    await expect(personPanel.locator(".tone-recent")).toContainText(active.title);
    await expect(overview.locator("section.unowned")).toContainText(unowned.title);
    await overview.getByRole("button", { name: `Show only ${person.displayName}`, exact: true }).first().click();
    await expect(dock).toContainText(queued.title);
    await expect(dock.getByRole("button", { name: "Add card to Up next", exact: true })).toBeVisible();
    // Disable an already-open picker in the first rendered offline frame, before the cosmetic
    // connection banner's 1.5-second debounce. A delayed guard leaves a real click window.
    await dock.getByRole("button", { name: "Add card to Up next", exact: true }).click();
    const controlsRemain = await page.evaluate(async () => {
      window.dispatchEvent(new Event("offline"));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return !!document.querySelector('k-up-next-panel [aria-label="Add card to Up next"], k-up-next-panel k-anchored-picker');
    });
    expect(controlsRemain).toBe(false);
    await socket.cut();
    await expect.poll(() => socket.refusedAttempts).toBeGreaterThan(0);
    await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
    const writes: string[] = [];
    page.on("request", (request) => {
      if (["POST", "DELETE", "PATCH"].includes(request.method()) && /\/api\/(?:card-priorities|work\/priorities)\//.test(request.url())) writes.push(request.url());
    });
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(dock.getByRole("button", { name: "Add card to Up next", exact: true })).toHaveCount(0);
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }));
    await page.reload();
    await expect(overview).toBeVisible();
    // One "saved copy" message: the page's banner, not a second note inside the overview.
    await expect(page.locator(".offline-banner")).toHaveCount(1);
    await expect(overview.locator(".overview-offline")).toHaveCount(0);
    await expect(personPanel.locator(".tone-recent")).toContainText(active.title);
    await expect(overview.locator("section.unowned")).toContainText(unowned.title);
    await expect(personPanel.locator(".tone-next")).toContainText(queued.title);
    await overview.getByRole("button", { name: `Show only ${person.displayName}`, exact: true }).first().click();
    await expect(dock).toContainText(queued.title);
    await expect(dock).toContainText("Offline copy from");
    await expect(dock.locator(".panel-row.cdk-drag:not(.cdk-drag-disabled)")).toHaveCount(0);
    await expect(dock.getByRole("button", { name: "Add card to Up next", exact: true })).toHaveCount(0);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: testInfo.outputPath(`offline-team-overview-${width}.png`), animations: "disabled" });
    }
    expect(writes).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await result(await teammate.patch(`/api/cards/${queued.id}`, { data: { title: `${queued.title} updated` } }));
    await page.unroute("**/api/**");
    socket.restore();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
      window.dispatchEvent(new Event("online"));
    });
    await expect(dock).toContainText(`${queued.title} updated`);
    await expect(dock.getByRole("button", { name: "Add card to Up next", exact: true })).toBeVisible();
    // The focused-person Board has its own queue endpoint and must restore that snapshot too.
    await personPanel.getByRole("button", { name: `Open ${person.displayName}’s cards`, exact: true }).click();
    await expect(page).toHaveURL(/[?&]view=board(?:&|$)/);
    // The overview's dock already showed this queue, so its text cannot prove the Board has loaded.
    // Go offline only once the Board's own snapshot, focused on this person, has replaced the
    // overview's; before that a reload correctly restores the whole team.
    await expect.poll(() => page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("kanera-offline");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Could not open the offline cache"));
      });
      try {
        const rows = await new Promise<{ key: string; definition: { display: string; filters: { assigneeIds: string[] } } }[]>((resolve, reject) => {
          const request = db.transaction("globalWork").objectStore("globalWork").getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error("Could not read the offline cache"));
        });
        const team = rows.find((row) => row.key.endsWith(":team"));
        return team ? [team.definition.display, ...team.definition.filters.assigneeIds] : null;
      } finally {
        db.close();
      }
    })).toEqual(["board", person.id]);
    await expect(dock).toContainText(`${queued.title} updated`);
    await socket.cut();
    await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.reload();
    await expect(dock).toContainText(`${queued.title} updated`);
    await expect(dock).toContainText("Offline copy from");
    await expect(dock.getByRole("button", { name: "Add card to Up next", exact: true })).toHaveCount(0);
  } finally {
    socket.restore();
    await page.unroute("**/api/**");
    await api.delete(`/api/workspaces/${workspace.id}`);
  }
});

test("workspace notes restore the selected cached body offline and refresh on reconnect", async ({ page, signIn, apiAs, testWorkspace, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const response = await api.post(`/api/workspaces/${testWorkspace.id}/notes`, {
    data: { scope: "team", title: uniqueName("Cached workspace note") },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const note = await response.json() as { id: string };
  expect((await api.patch(`/api/notes/${note.id}`, { data: { content: "Cached note body" } })).ok()).toBe(true);
  const socket = await SocketLink.install(page.context());
  await signIn(page, "amelia", `/w/${testWorkspace.id}/notes?noteId=${note.id}`);
  const viewer = page.locator("k-note-editor .ne-viewer");
  await expect(viewer).toContainText("Cached note body");
  await expect.poll(() => page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("kanera-offline");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Could not open offline cache"));
    });
    try {
      return await new Promise<boolean>((resolve) => {
        const request = db.transaction("noteEntries").objectStore("noteEntries").getAll();
        request.onsuccess = () => resolve(request.result.some((row: { note: { id: string; content: string } }) => row.note.id === id && row.note.content === "Cached note body"));
      });
    } finally { db.close(); }
  }, note.id)).toBe(true);
  await socket.cut();
  await expect.poll(() => socket.refusedAttempts).toBeGreaterThan(0);
  await page.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }));
  await page.reload();
  await expect(viewer).toContainText("Cached note body");
  await expect(page).toHaveURL(new RegExp(`noteId=${note.id}`));
  await expect(page.getByRole("button", { name: "New note", exact: true })).toBeDisabled();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: testInfo.outputPath(`offline-notes-${width}.png`), animations: "disabled" });
  }
  expect((await api.patch(`/api/notes/${note.id}`, { data: { content: "Updated while offline" } })).ok()).toBe(true);
  await page.unroute("**/api/**");
  socket.restore();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    window.dispatchEvent(new Event("online"));
  });
  await expect(viewer).toContainText("Updated while offline");
  await expect(page).toHaveURL(new RegExp(`noteId=${note.id}`));
});
