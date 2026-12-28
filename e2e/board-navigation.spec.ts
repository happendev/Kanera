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
  await page.getByRole("button", { name: "Board overview", exact: true }).click();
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
  // On a phone Board overview and Watch board open from the board menu, so they sit below its button
  // rather than over the header.
  const boardMenu = page.getByRole("button", { name: "Board menu", exact: true });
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

test.describe("phone navigation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("unread notifications are one tap away on a phone", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
    await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
    await expectBoardLoaded(page, testWorkspace.boardName);
    const bell = page.locator("k-page-header").first().locator(".ph-bell");
    const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
    await expect(bell).toHaveCount(0);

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

  test("back closes the notifications and Up next drawers before leaving the page", async ({ page, signIn, apiAs, testWorkspace, uniqueName }, testInfo) => {
    const title = uniqueName("E2E drawer back card");
    const amelia = await (await (await apiAs("amelia")).get("/api/me")).json() as { id: string };
    const created = await (await apiAs("marcus")).post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
      data: { title, assigneeIds: [amelia.id] },
    });
    expect(created.ok(), await created.text()).toBe(true);

    await signIn(page, "amelia");
    const homeUrl = page.url();
    await openBoard(page, testWorkspace.boardName);
    const boardUrl = page.url();
    const bell = page.locator("k-page-header").first().locator(".ph-bell");
    const notifications = page.getByRole("dialog", { name: "Notifications", exact: true });
    const upNext = page.getByRole("dialog", { name: "Up next", exact: true });
    const openUpNext = async () => {
      await page.locator(".ph-menu").filter({ visible: true }).first().click();
      await page.locator(".utility-row, .sidebar").getByRole("button", { name: /^Up next/ }).first().click();
      await expect(upNext).toBeVisible();
    };

    // Phones swipe back through browser history, which is what page.goBack() drives.
    await bell.click();
    await expect(notifications).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("notifications-phone.png") });
    await page.goBack();
    await expect(notifications).toBeHidden();
    await expectBoardLoaded(page, testWorkspace.boardName);
    expect(page.url()).toBe(boardUrl);

    await openUpNext();
    await page.goBack();
    await expect(upNext).toBeHidden();
    await expectBoardLoaded(page, testWorkspace.boardName);
    expect(page.url()).toBe(boardUrl);

    // A card opened from the drawer takes the drawer's place in history: one back returns to the board.
    await bell.click();
    await notifications.locator(".notif-card-link").first().click();
    const detail = page.getByRole("dialog", { name: `Card detail: ${title}` });
    await expect(detail).toBeVisible();
    await expect(notifications).toBeHidden();
    await page.goBack();
    await expect(detail).toBeHidden();
    await expect(notifications).toBeHidden();
    expect(page.url()).toBe(boardUrl);

    // Closing with the button uses up the drawer's history entry, so the next back leaves the board.
    await openUpNext();
    await upNext.getByRole("button", { name: "Close Up next", exact: true }).click();
    await expect(upNext).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(homeUrl);
  });
});
