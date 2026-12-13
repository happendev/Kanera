import { expect, test } from "./support/scenario";
import type { APIRequestContext, Page } from "@playwright/test";
import { boardHref, openBoard, expectBoardLoaded } from "./support/ui";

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

async function cardForKeyboardReview(page: Page, api: APIRequestContext, title: string) {
  const href = await boardHref(page, "E2E primary board");
  const board = await api.get(`/api/boards/${href.split("/")[2]}?includeCards=false`);
  expect(board.ok()).toBe(true);
  const { lists } = await board.json() as { lists: { id: string }[] };
  const response = await api.post(`/api/boards/${href.split("/")[2]}/lists/${lists[0]!.id}/cards`, {
    data: { title, atTop: true },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const card = await response.json() as { id: string };
  await page.goto(`${href}/c/${card.id}`);
  const detail = page.getByRole("dialog", { name: `Card detail: ${title}`, exact: true });
  await expect(detail.getByRole("button", { name: "Mark complete", exact: true })).toBeEnabled();
  await detail.focus();
  return { ...card, detail };
}

test("shortcut help suspends background board and card actions", async ({ page, signIn, apiAs, uniqueName }) => {
  await signIn(page, "priya");
  await openBoard(page, "E2E primary board");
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
  const card = await cardForKeyboardReview(page, api, uniqueName("Keyboard scope"));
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
});
