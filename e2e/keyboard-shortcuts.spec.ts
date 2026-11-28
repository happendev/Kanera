import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./support/scenario";
import { boardHref, cardTile, openBoard } from "./support/ui";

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

test("search over a card keeps Tab focus inside the top dialog", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  await signIn(page, "priya");
  const api = await apiAs("priya");
  const card = await cardForKeyboardReview(page, api, uniqueName("Keyboard focus"));
  try {
    await page.keyboard.press("ControlOrMeta+k");
    const search = page.getByRole("dialog", { name: "Search", exact: true });
    await expect(search.getByRole("combobox", { name: "Search", exact: true })).toBeFocused();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const key of ["Tab", "Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        await expect.poll(() => search.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      }
      await page.screenshot({ path: testInfo.outputPath(`search-over-card-${width}.png`) });
    }
  } finally {
    expect((await api.patch(`/api/cards/${card.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
  }
});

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

test("the title shortcut focuses the input on boards and Team Cards", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  await signIn(page, "priya");
  const api = await apiAs("priya");
  const card = await cardForKeyboardReview(page, api, uniqueName("Keyboard title"));
  try {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await card.detail.focus();
      await page.keyboard.press("e");
      const title = card.detail.locator("input.title-input");
      await expect(title).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath(`title-focus-${width}.png`) });
      // Commit the unchanged title. The second pass exercises the shared drawer in Global Work.
      await page.keyboard.press("Enter");
      if (width === 1280) {
        await page.goto(`/team-cards/c/${card.id}`);
        await expect(card.detail.getByRole("button", { name: "Mark complete", exact: true })).toBeEnabled();
      }
    }
  } finally {
    expect((await api.patch(`/api/cards/${card.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
  }
});

test("a pending navigation sequence cannot consume input text", async ({ page, signIn }) => {
  await signIn(page, "priya");
  await openBoard(page, "E2E primary board");
  const url = page.url();
  await page.keyboard.press("g");
  const search = page.getByRole("searchbox", { name: "Search cards", exact: true });
  await search.focus();
  await page.keyboard.press("h");
  await expect(search).toHaveValue("h");
  await expect(page).toHaveURL(url);
  await search.fill("");
});

test("utility shortcuts can still close the drawer that owns them", async ({ page, signIn }) => {
  await signIn(page, "priya");
  for (const [key, name, closeLabel] of [["n", "Notifications", "Close notifications"], ["u", "Up next", "Close Up next"]]) {
    await page.keyboard.press(key!);
    const drawer = page.getByRole("dialog", { name, exact: true });
    await expect(drawer.getByRole("button", { name: closeLabel, exact: true })).toBeFocused();
    await page.keyboard.press(key!);
    await expect(drawer).toHaveCount(0);
  }
});

test("menu submenus open with ArrowRight and close back to their row with ArrowLeft or Escape", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  await signIn(page, "priya");
  const api = await apiAs("priya");
  const title = uniqueName("Keyboard submenu");
  const href = await boardHref(page, "E2E primary board");
  const boardId = href.split("/")[2]!;
  const board = await api.get(`/api/boards/${boardId}?includeCards=false`);
  expect(board.ok()).toBe(true);
  const { lists } = await board.json() as { lists: { id: string }[] };
  const created = await api.post(`/api/boards/${boardId}/lists/${lists[0]!.id}/cards`, { data: { title, atTop: true } });
  expect(created.ok(), await created.text()).toBe(true);
  const card = await created.json() as { id: string };
  const cleanup = [card.id];
  try {
    await openBoard(page, "E2E primary board");
    const tile = cardTile(page, title);
    await tile.click({ button: "right" });
    await expect(page.getByRole("button", { name: "Open in new tab", exact: true })).toBeFocused();

    // Type-to-select lands on the submenu row; ArrowRight opens it and focus follows inside.
    await page.keyboard.press("q");
    const quickEdit = page.getByRole("button", { name: "Quick edit…", exact: true });
    await expect(quickEdit).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(quickEdit).toHaveAttribute("aria-expanded", "true");
    const panel = page.locator("k-card-quick-edit");
    await expect.poll(() => panel.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("card-menu-submenu-open.png") });

    // Escape closes only the submenu, and focus returns to the row that opened it.
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(quickEdit).toBeFocused();
    await expect(quickEdit).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(quickEdit).toHaveCount(0);

    // A submenu of menu rows: arrows stay inside it, ArrowLeft closes it back to its row.
    const list = page.locator("k-list").filter({ has: tile });
    // The list menu button is revealed on hover.
    await list.locator(".list-header").hover();
    await list.getByRole("button", { name: "List options" }).click();
    const moveAll = page.getByRole("button", { name: "Move all cards to…", exact: true });
    await moveAll.focus();
    await page.keyboard.press("ArrowRight");
    const subRows = page.locator(".menu-sub-panel .k-menu-item");
    await expect(subRows.first()).toBeFocused();
    const rowCount = await subRows.count();
    for (let i = 0; i < rowCount; i++) await page.keyboard.press("ArrowDown");
    await expect(subRows.first()).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".menu-sub-panel")).toHaveCount(0);
    await expect(moveAll).toBeFocused();
    await page.keyboard.press("Escape");

    // The bulk menu shares the same keys.
    const otherTitle = uniqueName("Keyboard submenu other");
    const other = await api.post(`/api/boards/${boardId}/lists/${lists[0]!.id}/cards`, { data: { title: otherTitle, atTop: true } });
    expect(other.ok(), await other.text()).toBe(true);
    cleanup.push((await other.json() as { id: string }).id);
    await tile.click({ modifiers: ["ControlOrMeta"] });
    await cardTile(page, otherTitle).click({ modifiers: ["ControlOrMeta"] });
    await page.getByRole("button", { name: "2 selected", exact: true }).click();
    const bulk = page.locator("k-bulk-card-actions-menu");
    await expect(bulk.getByRole("button", { name: "Mark complete", exact: true })).toBeFocused();
    await page.keyboard.type("mo");
    const moveToList = bulk.getByRole("button", { name: "Move to list", exact: true });
    await expect(moveToList).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(bulk.locator(".bcam-picker-row").first()).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath("bulk-menu-submenu-open.png") });
    await page.keyboard.press("ArrowLeft");
    await expect(bulk.locator(".bcam-picker")).toHaveCount(0);
    await expect(moveToList).toBeFocused();
    await page.keyboard.press("Escape");
  } finally {
    for (const id of cleanup) {
      expect((await api.patch(`/api/cards/${id}/archive`, { data: { archived: true } })).ok()).toBe(true);
    }
  }
});
