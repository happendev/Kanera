import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./support/scenario";
import { boardHref, openBoard } from "./support/ui";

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

