import { createCardApi } from "./support/helpers";
import { expect, test } from "./support/fixtures";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { openBoard, expectBoardLoaded } from "./support/ui";

test("overview filters retain overdue, unassigned and inactive drill-downs", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const boardName = uniqueName("E2E card counts");
  const workspaceName = uniqueName("E2E overview workspace");
  const created = await api.post("/api/workspaces", { data: {
    name: workspaceName, initialBoard: { name: boardName },
    listNames: ["To do", "Done"], customFields: [],
  } });
  expect(created.ok(), await created.text()).toBe(true);
  const workspace = await created.json() as { id: string; initialBoard: { id: string } };
  const boardId = workspace.initialBoard.id;
  const boardResponse = await api.get(`/api/boards/${boardId}?includeCards=false`);
  expect(boardResponse.ok()).toBe(true);
  const board = await boardResponse.json() as { lists: { id: string }[] };
  const me = await (await api.get("/api/me")).json() as { id?: string; user?: { id: string } };
  const ownerId = me.user?.id ?? me.id!;
  const titles = ["Overdue owned", "Unassigned backlog", "Completed owned"].map((title) => uniqueName(title));
  const ids: string[] = [];
  for (const [index, title] of titles.entries()) {
    const response = await api.post(`/api/boards/${boardId}/lists/${board.lists[0]!.id}/cards`, {
      data: { title, assigneeIds: index === 1 ? [] : [ownerId] },
    });
    expect(response.ok(), await response.text()).toBe(true);
    ids.push((await response.json() as { id: string }).id);
  }
  expect((await api.patch(`/api/cards/${ids[0]}`, { data: { dueDateLocalDate: "2020-01-01", dueDateSlot: "anyTime" } })).ok()).toBe(true);
  expect((await api.patch(`/api/cards/${ids[2]}/completion`, { data: { completed: true } })).ok()).toBe(true);
  await signIn(page, "amelia");
  await page.goto(`/w/${workspace.id}/settings/general`);
  await expect(page.getByRole("heading", { name: `${workspaceName} Settings`, exact: true })).toBeVisible();
  // Use the visible setting to make inactivity deterministic, without ageing data in SQL.
  const inactiveField = page.locator("label").filter({ hasText: "Mark cards inactive after" }).getByRole("spinbutton");
  const saved = page.waitForResponse((response) => response.url().endsWith(`/workspaces/${workspace.id}`) && response.request().method() === "PATCH" && response.ok());
  await inactiveField.fill("0");
  await inactiveField.blur();
  await saved;
  await page.reload();
  await expect(inactiveField).toHaveValue("0");
  await page.goto(`/b/${boardId}`);
  await expect(page.getByRole("heading", { level: 1, name: boardName })).toBeVisible();
  // Board overview lives in the board's ··· menu.
  await page.getByRole("button", { name: "Board menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Board overview", exact: true }).click();
  const overview = page.getByRole("region", { name: "Board overview", exact: true });
  const overdue = overview.getByRole("button", { name: "Overdue 1", exact: true });
  const unassigned = overview.getByRole("button", { name: "Unassigned 1", exact: true });
  const inactive = overview.getByRole("button", { name: "Inactive 2", exact: true });
  await expect(overview.getByRole("button", { name: "Active 2", exact: true })).toBeVisible();
  await expect(overdue).toBeVisible();
  await expect(unassigned).toBeVisible();
  await expect(inactive).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  // Resizing schedules responsive layout and panel placement asynchronously. Read the settled
  // bounds rather than asserting against the desktop geometry in the first frame after resize.
  await expect.poll(async () => {
    const bounds = await overview.boundingBox();
    return bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= 390;
  }).toBe(true);
  // On a phone Board overview and Watch board open from the "Board view ▾" menu, so they sit below its button
  // rather than over the header.
  const boardMenu = page.getByRole("button", { name: "Board view", exact: true });
  const gapBelowMenu = async (panel: Locator) => {
    const [bounds, trigger] = [await panel.boundingBox(), await boardMenu.boundingBox()];
    return bounds && trigger ? bounds.y - (trigger.y + trigger.height) : -1;
  };
  await expect.poll(() => gapBelowMenu(overview)).toBeGreaterThanOrEqual(0);
  await boardMenu.click();
  await expect(overview).toBeHidden();
  await page.getByRole("menuitem", { name: "Watch board", exact: true }).click();
  const watchers = page.locator("k-watcher-popover");
  await expect.poll(() => gapBelowMenu(watchers)).toBeGreaterThanOrEqual(0);
  await page.screenshot({ path: testInfo.outputPath("phone-watchers-below-header.png") });
  await boardMenu.click();
  await expect(watchers).toBeHidden();
  await page.getByRole("menuitem", { name: "Board overview", exact: true }).click();
  await expect.poll(() => gapBelowMenu(overview)).toBeGreaterThanOrEqual(0);
  const tiles = page.locator("k-card");
  await overdue.click();
  await expect(tiles).toHaveCount(1);
  await expect(tiles).toContainText(titles[0]!);
  await unassigned.click();
  await expect(tiles).toHaveCount(1);
  await expect(tiles).toContainText(titles[1]!);
  await inactive.click();
  await expect(tiles).toHaveCount(2);
  await expect(tiles.filter({ hasText: titles[2]! })).toHaveCount(0);
  await inactive.click();
  await expect(tiles).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath("overview-card-filters.png") });
});

async function cardForKeyboardReview(page: Page, api: APIRequestContext, boardId: string, listId: string, title: string) {
  const href = `/b/${boardId}`;
  const card = await createCardApi(api, boardId, listId, title, { atTop: true });
  await page.goto(`${href}/c/${card.id}`);
  const detail = page.getByRole("dialog", { name: `Card detail: ${title}`, exact: true });
  await expect(detail.getByRole("button", { name: "Mark complete", exact: true })).toBeEnabled();
  await detail.focus();
  return { ...card, detail };
}

test("shortcut help suspends background board and card actions", async ({ testWorkspace, page, signIn, apiAs, uniqueName }) => {
  await signIn(page, "priya");
  await openBoard(page, testWorkspace.boardName);
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true });
  await expect(help.getByRole("searchbox")).toBeFocused();
  await page.keyboard.press("Tab");
  const close = help.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press("c");
  await expect(close).toBeFocused();
  await expect(page.getByRole("dialog", { name: "New card", exact: true })).toHaveCount(0);
  await close.click();

  const api = await apiAs("priya");
  const card = await cardForKeyboardReview(page, api, testWorkspace.boardId, testWorkspace.lists.get("Backlog")!, uniqueName("Keyboard scope"));
  try {
    // Help remains deliberately available from a card; card mutations do not remain available
    // from help's search input, even though modifier chords normally work inside text fields.
    await page.keyboard.press("?");
    await expect(help.getByRole("searchbox")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Enter");
    await close.click();
    await expect(card.detail.getByRole("button", { name: "Mark complete", exact: true })).toBeVisible();
    const saved = await api.get(`/api/cards/${card.id}/detail`);
    expect(saved.ok()).toBe(true);
    expect((await saved.json() as { card: { completedAt: string | null } }).card.completedAt).toBeNull();
  } finally {
    expect((await api.patch(`/api/cards/${card.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
  }
});

/**
 * A finger drag through CDP's touch input: CDK starts a touch drag only after the 600ms long-press
 * (card-drag-scroll.ts) and a move past its threshold, and Playwright's mouse never produces touches.
 */
async function touchDrag(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  let at = { x: 0, y: 0 };
  return {
    async press(point: { x: number; y: number }) {
      at = point;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await page.waitForTimeout(750);
    },
    async moveTo(point: { x: number; y: number }, steps = 12) {
      const from = at;
      for (let step = 1; step <= steps; step += 1) {
        at = { x: from.x + ((point.x - from.x) * step) / steps, y: from.y + ((point.y - from.y) * step) / steps };
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at] });
      }
    },
    async release() {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    },
  };
}

test.describe("phone navigation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("unread notifications are one tap away on a phone", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
    await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
    await expectBoardLoaded(page, testWorkspace.boardName);
    const bell = page.locator("k-page-header").first().locator(".ph-bell");
    const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
    // The board's phone header ends its row with the bell at all times, so it has a fixed place; with
    // nothing unread it is the plain bell with no count.
    await expect(bell).toBeVisible();
    await expect(bell).toHaveAccessibleName("Notifications");
    await expect(bell.locator(".ph-bell-count")).toHaveCount(0);

    // Arrives over realtime while the board is open: Marcus assigns Amelia a card.
    const amelia = await (await (await apiAs("amelia")).get("/api/me")).json() as { id: string };
    const created = await (await apiAs("marcus")).post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
      data: { title: uniqueName("E2E phone bell card"), assigneeIds: [amelia.id] },
    });
    expect(created.ok(), await created.text()).toBe(true);
    await expect(bell).toBeVisible();
    await expect(bell).toHaveAccessibleName("Notifications (1 unread)");
    await expect(bell.locator(".ph-bell-count")).toHaveText("1");

    await bell.click();
    await expect(panel).toBeVisible();
  });

  test("the phone drawer's tools row opens search, and workspace actions are visible without hover", async ({ page, signIn, testWorkspace }, testInfo) => {
    await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
    await expectBoardLoaded(page, testWorkspace.boardName);
    await page.locator("k-page-header").first().getByRole("button", { name: "Expand sidebar" }).click();
    const drawer = page.locator("aside.sidebar");
    await expect(drawer).toHaveClass(/mobile-open/);

    // Search, scratchpad, Up next and notifications share one row under the logo.
    const tools = drawer.getByRole("toolbar", { name: "Personal tools" });
    await expect(tools.getByRole("button", { name: "Search", exact: true })).toBeVisible();
    await expect(tools.getByRole("button", { name: /^Up next/ })).toBeVisible();
    await expect(tools.getByRole("button", { name: /^Notifications/ })).toBeVisible();

    // The workspace's actions sit on its row; touch has no hover to reveal them, so they always show.
    // Its Notes keep their own row under it.
    const group = drawer.locator(".ws-group").filter({ has: page.locator(`a.board-link[href="/b/${testWorkspace.boardId}"]`) });
    const settings = group.locator("a.ws-settings");
    await expect(settings).toBeVisible();
    await expect(settings).toHaveCSS("opacity", "1");
    await expect(group.locator(".ws-me a.board-link", { hasText: "Notes" })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("phone-drawer.png"), animations: "disabled" });

    // The drawer stacks above the search dialog, so it closes as search opens.
    await tools.getByRole("button", { name: "Search", exact: true }).click();
    await expect(drawer).not.toHaveClass(/mobile-open/);
    await expect(page.getByRole("dialog", { name: "Search", exact: true })).toBeVisible();
  });

  test("a card dragged onto a list name in the phone drop bar moves to the top of that list", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
    const api = await apiAs("amelia");
    const backlog = testWorkspace.lists.get("Backlog")!;
    const done = testWorkspace.lists.get("Done")!;
    const title = uniqueName("E2E phone pill card");
    const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${backlog}/cards`, { data: { title } });
    expect(created.ok(), await created.text()).toBe(true);
    const { id: cardId } = await created.json() as { id: string };
    // The destination already holds a card, so "top of the list" is a real position.
    const waiting = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${done}/cards`, { data: { title: uniqueName("E2E phone waiting card") } });
    expect(waiting.ok(), await waiting.text()).toBe(true);

    await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
    await expectBoardLoaded(page, testWorkspace.boardName);

    // Browsing: the strip names every list, and the lane in view is the current one.
    const strip = page.getByRole("navigation", { name: "Lists", exact: true });
    await expect(strip.getByRole("button")).toHaveText([/Backlog/, /Wishlist/, /In Progress/, /Done/]);
    await expect(strip.getByRole("button", { name: /Backlog/ })).toHaveAttribute("aria-current", "true");

    // Long-press lifts the card; the drop bar replaces the header with the list names as targets.
    // Done is three lists away: the pill gets it there without carrying it across the board.
    const tile = page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title });
    const box = (await tile.boundingBox())!;
    const finger = await touchDrag(page);
    await finger.press({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await finger.moveTo({ x: box.x + box.width / 2 + 10, y: box.y + box.height / 2 + 30 }, 4);
    const bar = page.locator(".drop-bar");
    await expect(bar).toBeVisible();
    await expect(bar).toContainText("Moving");
    await expect(bar).toContainText("Drop on a list name to move it there");
    // The card's own list is not a target.
    await expect(bar.locator(".drop-pill", { hasText: "Backlog" })).toHaveClass(/is-unavailable/);

    const pill = bar.locator(".drop-pill", { hasText: "Done" });
    const pillBox = (await pill.boundingBox())!;
    await finger.moveTo({ x: pillBox.x + pillBox.width / 2, y: pillBox.y + pillBox.height / 2 });
    await expect(pill).toHaveClass(/is-over/);
    const moved = page.waitForResponse((response) => response.url().endsWith(`/api/cards/${cardId}/move`) && response.request().method() === "POST");
    await finger.release();
    expect((await moved).ok()).toBe(true);
    await expect(bar).toHaveCount(0);

    // It left Backlog and sits above the card that was already waiting in Done.
    await expect(page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title })).toHaveCount(0);
    await expect(page.locator(`[id="dl-${done}"] k-card`).first()).toContainText(title);
    const stored = await (await api.get(`/api/cards/${cardId}/detail`)).json() as { card: { listId: string } };
    expect(stored.card.listId).toBe(done);

    // The toast says where it went and Undo brings it back.
    const toast = page.locator(".toast").filter({ hasText: "Moved to Done." });
    const restored = page.waitForResponse((response) => response.url().endsWith(`/api/cards/${cardId}/move`) && response.request().method() === "POST");
    await toast.getByRole("button", { name: "Undo" }).click();
    expect((await restored).ok()).toBe(true);
    await expect(page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title })).toHaveCount(1);
  });

  test("Cancel in the phone drop bar returns the card without moving it", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
    const api = await apiAs("amelia");
    const backlog = testWorkspace.lists.get("Backlog")!;
    const title = uniqueName("E2E phone cancel card");
    const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${backlog}/cards`, { data: { title } });
    expect(created.ok(), await created.text()).toBe(true);

    await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
    await expectBoardLoaded(page, testWorkspace.boardName);
    const tile = page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title });
    const box = (await tile.boundingBox())!;
    let moveRequests = 0;
    page.on("request", (request) => { if (/\/api\/cards\/[^/]+\/move$/.test(request.url())) moveRequests += 1; });

    const finger = await touchDrag(page);
    await finger.press({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await finger.moveTo({ x: box.x + box.width / 2 + 10, y: box.y + box.height / 2 + 30 }, 4);
    const cancel = page.locator(".drop-bar").getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeVisible();
    const cancelBox = (await cancel.boundingBox())!;
    // Releasing the card on Cancel is the one-finger way to call the drag off.
    await finger.moveTo({ x: cancelBox.x + cancelBox.width / 2, y: cancelBox.y + cancelBox.height / 2 });
    await finger.release();
    await expect(page.locator(".drop-bar")).toHaveCount(0);
    await expect(tile).toHaveCount(1);
    expect(moveRequests).toBe(0);
  });
});
