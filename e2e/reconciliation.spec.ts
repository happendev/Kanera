import { gate, json } from "./support/helpers";
import type { Locator, Page } from "@playwright/test";
import { webOrigin } from "./support/env";
import { expect, test } from "./support/fixtures";
import { SocketLink } from "./support/socket";
import { cardTile, expectBoardLoaded, openBoard, openCard } from "./support/ui";

// Optimistic writes and their settlement must never undo state the viewer has since received. Each
// test holds the viewer's own request at the browser boundary while a teammate's newer write lands
// over realtime, then releases it and checks the view against the durable API.

function tableRow(page: Page, cardId: string): Locator {
  return page.locator(`k-board-table-view .tv-row[data-card-id="${cardId}"]`);
}

async function showTable(page: Page, surface: "board" | "global work", boardId: string, boardName: string) {
  if (surface === "board") {
    await page.goto(`/b/${boardId}`);
    await expectBoardLoaded(page, boardName);
  } else {
    await page.goto("/my-cards");
  }
  await page.getByRole("button", { name: "Table view", exact: true }).click();
  await expect(page.getByRole("button", { name: "Table view", exact: true })).toHaveAttribute("aria-pressed", "true");
}

/**
 * Where the viewer moves the card from, and where its list is read back. The board's table groups
 * by list (no status cell), so the board moves through card detail and reads the tile's lane; Global
 * Work uses its table's status cell. Both reach the surface's one optimistic move path.
 */
async function openMoveSurface(page: Page, surface: "board" | "global work", boardId: string, boardName: string, card: { id: string; title: string }) {
  if (surface === "board") {
    await page.goto(`/b/${boardId}`);
    await expectBoardLoaded(page, boardName);
    const detail = await openCard(page, card.title);
    return {
      list: page.locator("k-list").filter({ has: cardTile(page, card.title) }).locator(".list-header h3"),
      moveTo: async (listName: string) => {
        await detail.locator(".move-list-btn").visible().first().click();
        await detail.locator(".move-list-popover .move-list-option").filter({ hasText: listName }).click();
      },
    };
  }
  await showTable(page, surface, boardId, boardName);
  const status = tableRow(page, card.id).locator('[data-col="status"]');
  return {
    list: status,
    moveTo: async (listName: string) => {
      await status.locator("button").click();
      await page.locator("k-anchored-picker .pl-row").filter({ hasText: listName }).click();
    },
  };
}

const OUTCOMES = [
  { name: "a move that fails does not undo a teammate's newer move", request: "fails", teammateMoves: true, settlesIn: "In Progress" },
  { name: "a move that succeeds late does not undo a teammate's newer move", request: "succeeds late", teammateMoves: true, settlesIn: "In Progress" },
  { name: "a move that fails with nothing newer returns the card to its list", request: "fails", teammateMoves: false, settlesIn: "Backlog" },
] as const;

for (const surface of ["board", "global work"] as const) {
  // Global Work reaches the same optimistic move path as the board; its plain rollback case would
  // repeat the board's, so it keeps only the races against a teammate's newer move.
  for (const outcome of surface === "board" ? OUTCOMES : OUTCOMES.filter((candidate) => candidate.teammateMoves)) {
    test(`on the ${surface}, ${outcome.name}`, async ({ page, testWorkspace, signIn, apiAs, uniqueName }, testInfo) => {
      const api = await apiAs("amelia");
      const teammate = await apiAs("marcus");
      const me = await json<{ id?: string; user?: { id: string } }>(await api.get("/api/me"));
      const title = uniqueName("Reconcile move");
      const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
        data: { title, assigneeIds: [me.user?.id ?? me.id!] },
      }));
      await signIn(page, "amelia");
      const view = await openMoveSurface(page, surface, testWorkspace.boardId, testWorkspace.boardName, { id: card.id, title });
      const status = view.list;
      await expect(status).toContainText("Backlog");

      const captured = gate();
      const release = gate();
      await page.route(`**/api/cards/${card.id}/move`, async (route) => {
        // "succeeds late": the move commits now, but its response reaches the page only after the
        // teammate's newer move has. "fails": the request never reaches the server.
        const response = outcome.request === "succeeds late" ? await route.fetch() : null;
        captured.release();
        await release.promise;
        if (response) await route.fulfill({ response });
        else await route.fulfill({ status: 409, json: { message: "Move rejected" } });
      });
      await view.moveTo("Done");
      await expect(status).toContainText("Done");
      await captured.promise;

      if (outcome.teammateMoves) {
        await json(await teammate.post(`/api/cards/${card.id}/move`, { data: { listId: testWorkspace.lists.get("In Progress"), beforeCardId: null } }));
        await expect(status).toContainText("In Progress");
      }
      // Let Global Work's debounced background refresh (180ms) settle first, so nothing scheduled
      // after the release can mask a wrong settlement.
      await page.waitForTimeout(600);
      const settled = page.waitForResponse((response) => response.url().endsWith(`/cards/${card.id}/move`));
      release.release();
      await settled;
      await page.waitForTimeout(600);
      await expect(status).toContainText(outcome.settlesIn, { timeout: 1_000 });
      const server = await json<{ card: { listId: string } }>(await api.get(`/api/cards/${card.id}/detail`));
      expect(server.card.listId).toBe(testWorkspace.lists.get(outcome.settlesIn));
      if (outcome.request === "fails") {
        // The rejected move is reported to the user with the server's reason; it must not escape as
        // an unhandled rejection (runtimeGuard fails the test on any page error).
        await expect(page.locator('.toast[data-variant="error"]').filter({ hasText: "Move rejected" })).toBeVisible();
      }
      await page.screenshot({ path: testInfo.outputPath(`${surface.replace(" ", "-")}-${outcome.request.replace(" ", "-")}${outcome.teammateMoves ? "" : "-alone"}.png`) });
    });
  }
}

test("a disconnected board and Global Work converge on a public API edit after reconnecting", async ({ testWorkspace, pageAs, apiAs, playwright, uniqueName }, testInfo) => {
  const api = await apiAs("marcus");
  const me = await json<{ id?: string; user?: { id: string } }>(await api.get("/api/me"));
  const title = uniqueName("Reconnect public edit");
  const renamed = `${title} renamed`;
  const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
    data: { title, assigneeIds: [me.user?.id ?? me.id!] },
  }));
  const key = await json<{ id: string; secret: string }>(await api.post("/api/me/api-keys", { data: { label: uniqueName("Reconnect key"), scope: "write" } }));
  const publicApi = await playwright.request.newContext({ baseURL: webOrigin, extraHTTPHeaders: { authorization: `Bearer ${key.secret}` } });
  try {
    let link!: SocketLink;
    const board = await pageAs("marcus", { beforeSignIn: async (context) => { link = await SocketLink.install(context); } });
    const work = await board.context().newPage();
    await showTable(board, "board", testWorkspace.boardId, testWorkspace.boardName);
    await showTable(work, "global work", testWorkspace.boardId, testWorkspace.boardName);
    for (const page of [board, work]) await expect(tableRow(page, card.id).locator('[data-col="title"]')).toContainText(title);

    await link.cut();
    await expect.poll(() => link.refusedAttempts).toBeGreaterThan(0);
    await json(await publicApi.patch(`/public-api/api/v1/cards/${card.id}`, { data: { title: renamed } }));
    // Bounded negative check: live delivery lands well inside this window, so seeing the rename
    // here would mean the cut leaked and the rest of the test proves nothing.
    await board.waitForTimeout(3_000);
    for (const page of [board, work]) await expect(tableRow(page, card.id).locator('[data-col="title"]')).not.toContainText("renamed");

    link.restore();
    // Socket.IO connection-state recovery is off, so the missed card:updated is gone; both views
    // converge only by refetching after they rejoin their rooms.
    for (const page of [board, work]) await expect(tableRow(page, card.id).locator('[data-col="title"]')).toContainText(renamed);
    await work.screenshot({ path: testInfo.outputPath("global-work-reconnected.png") });
  } finally {
    await publicApi.dispose();
    expect.soft((await api.delete(`/api/me/api-keys/${key.id}`)).ok()).toBe(true);
  }
});

test("agent badges, My Cards and Team Cards recover updates missed during one outage", async ({ page, context, signIn, apiAs, testWorkspace, uniqueName }) => {
  const link = await SocketLink.install(context);
  const api = await apiAs("amelia");
  const title = uniqueName("Agent recovery");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")!}/cards`, { data: { title } });
  expect(created.ok()).toBeTruthy();
  const card = await created.json() as { id: string };
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const badge = cardTile(page, title).locator(".card-agent-run");
  await expect(badge).toHaveCount(0);
  const started = await api.post(`/api/cards/${card.id}/agent-runs`, { data: { title: "Working" } });
  expect(started.ok()).toBeTruthy();
  const run = await started.json() as { id: string };
  await expect(badge).toBeVisible();
  const blocked = await api.patch(`/api/agent-runs/${run.id}`, { data: { status: "blocked" } });
  expect(blocked.ok()).toBeTruthy();
  await expect(badge).toHaveClass(/is-blocked/);
  // Cut all three open views together so recovery only waits for one reconnect watchdog.
  const lenses = [];
  for (const lens of ["my", "team"] as const) {
    // Team Cards excludes the viewer; use a real teammate assignment for that lens.
    const assigneeApi = await apiAs(lens === "team" ? "priya" : "amelia");
    const assigneeResponse = await assigneeApi.get("/api/me");
    expect(assigneeResponse.ok()).toBe(true);
    const assignee = await assigneeResponse.json() as { id: string };
    const title = uniqueName(`Foreground ${lens} work`);
    const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")!}/cards`, {
      data: { title, assigneeIds: [assignee.id] },
    });
    expect(created.ok()).toBe(true);
    const card = await created.json() as { id: string };
    const work = await context.newPage();
    await work.goto(`/${lens}-cards`);
    const cardTitle = (value: string) => work.getByText(value, { exact: true }).first();
    await expect(cardTitle(title)).toBeVisible();
    // A live edit proves the realtime subscription is up before it is cut.
    const liveTitle = `${title} live`;
    expect((await api.patch(`/api/cards/${card.id}`, { data: { title: liveTitle } })).ok()).toBe(true);
    await expect(cardTitle(liveTitle)).toBeVisible();

    lenses.push({ card, cardTitle, title, liveTitle });
  }
  await link.cut();
  await expect.poll(() => link.refusedAttempts).toBeGreaterThan(0);
  const ended = await api.patch(`/api/agent-runs/${run.id}`, { data: { status: "succeeded" } });
  expect(ended.ok()).toBeTruthy();
  for (const view of lenses) {
    const changed = await api.patch(`/api/cards/${view.card.id}`, { data: { title: `${view.title} recovered` } });
    expect(changed.ok()).toBe(true);
  }
  await page.waitForTimeout(1_000);
  await expect(badge).toBeVisible();
  for (const view of lenses) await expect(view.cardTitle(view.liveTitle)).toBeVisible();
  link.restore();
  await expect(badge).toHaveCount(0, { timeout: 30_000 });
  for (const view of lenses) await expect(view.cardTitle(`${view.title} recovered`)).toBeVisible({ timeout: 30_000 });
});

test("returning to a suspended tab reconnects without an offline notice, and a lasting outage still shows one", async ({ page, context, signIn, testWorkspace }, testInfo) => {
  const link = await SocketLink.install(context);
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await expect.poll(() => link.connectionCount).toBeGreaterThan(0);
  const setVisibility = (value: DocumentVisibilityState) => page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
  const notice = page.locator(".toast").filter({ hasText: /You're offline - reconnecting|Disconnected - retrying/ });
  // Record every appearance: a brief flash on return is the regression, and polling could miss it.
  await page.evaluate(() => {
    const seen = window as Window & { offlineNoticeSeen?: boolean };
    new MutationObserver(() => {
      if (/You're offline - reconnecting|Disconnected - retrying/.test(document.body.textContent ?? "")) seen.offlineNoticeSeen = true;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const noticeSeen = () => page.evaluate(() => (window as Window & { offlineNoticeSeen?: boolean }).offlineNoticeSeen ?? false);

  await setVisibility("hidden");
  await link.cut();
  // Longer than the notice delay, so background time must not count towards it.
  await page.waitForTimeout(7_500);
  // Restore first: a refused attempt closes before the handshake, which Socket.IO does not retry, so
  // recovery would wait for the 15s watchdog rather than the reconnect made on return.
  link.restore();
  await setVisibility("visible");
  await expect.poll(() => link.connectionCount, { timeout: 20_000 }).toBeGreaterThan(0);
  expect(await noticeSeen()).toBe(false);

  await link.cut();
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: testInfo.outputPath("offline-notice.png") });
  link.restore();
  await expect(notice).toHaveCount(0, { timeout: 30_000 });
});
