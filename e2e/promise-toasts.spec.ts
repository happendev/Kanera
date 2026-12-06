import type { APIRequestContext, APIResponse, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { cardTile, expectBoardLoaded } from "./support/ui";

async function result<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function createWorkspace(api: APIRequestContext, name: string) {
  return result<{ id: string; name: string }>(await api.post("/api/workspaces", {
    data: { name, lists: [{ name: "Todo" }, { name: "Doing" }] },
  }));
}

function gate() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
}

async function selectCards(page: Page, titles: string[]) {
  for (const title of titles) await cardTile(page, title).click({ modifiers: ["ControlOrMeta"] });
  await page.locator(".bulk-selection-trigger").click();
}

test("bulk moves and archive settle in place, preserve Undo, and report failure", async ({ page, signIn, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const ws = await createWorkspace(api, uniqueName("Promise bulk"));
  try {
    const board = await result<{ id: string; name: string }>(await api.post(`/api/workspaces/${ws.id}/boards`, { data: { name: uniqueName("Promise board") } }));
    const detail = await result<{ lists: { id: string; name: string }[] }>(await api.get(`/api/boards/${board.id}?includeCards=false`));
    const [todo, doing] = detail.lists;
    const titles = [uniqueName("First card"), uniqueName("Second card")];
    const cards = [];
    for (const title of titles) cards.push(await result<{ id: string }>(await api.post(`/api/boards/${board.id}/lists/${todo!.id}/cards`, { data: { title } })));
    await signIn(page, "amelia");
    await page.goto(`/b/${board.id}`);
    await expectBoardLoaded(page, board.name);
    const move = gate();
    await page.route(`**/boards/${board.id}/cards/bulk/move`, async (route) => {
      const response = await route.fetch();
      await move.pending;
      await route.fulfill({ response });
    });
    await selectCards(page, titles);
    await page.getByRole("button", { name: "Move to list" }).click();
    await page.locator(".bcam-picker").getByRole("button", { name: doing!.name }).click();
    await expect(page.locator('.toast').filter({ hasText: "Updating cards…" })).toBeVisible();
    move.release();
    const settled = page.locator('.toast[data-variant="success"]').filter({ hasText: "2 cards moved" });
    await expect(settled).toBeVisible();
    await settled.getByRole("button", { name: "Dismiss notification" }).click();
    await selectCards(page, titles);
    const archive = gate();
    await page.route(`**/boards/${board.id}/cards/bulk/archive`, async (route) => {
      const response = await route.fetch();
      await archive.pending;
      await route.fulfill({ response });
    });
    await page.getByRole("button", { name: "Archive cards" }).click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.locator('.toast[data-variant="loading"]')).toBeVisible();
    archive.release();
    const archived = page.locator('.toast[data-variant="success"]').filter({ hasText: "2 cards archived" });
    await expect(archived.getByRole("button", { name: "Undo" })).toBeVisible();
    await archived.getByRole("button", { name: "Undo" }).click();
    for (const title of titles) await expect(cardTile(page, title)).toBeVisible();
    await page.route(`**/boards/${board.id}/cards/bulk/move`, (route) => route.fulfill({ status: 409, json: { message: "Move rejected" } }));
    await selectCards(page, titles);
    await page.getByRole("button", { name: "Move to list" }).click();
    await page.locator(".bcam-picker").getByRole("button", { name: todo!.name }).click();
    const failed = page.locator('.toast[data-variant="error"]');
    await expect(failed).toContainText("Couldn't update all selected cards.");
    await expect(failed.getByRole("button", { name: "Undo" })).toHaveCount(0);
    for (const card of cards) {
      const saved = await result<{ card: { listId: string; archivedAt: string | null } }>(await api.get(`/api/cards/${card.id}/detail`));
      expect(saved.card).toMatchObject({ listId: doing!.id, archivedAt: null });
    }
  } finally {
    await api.delete(`/api/workspaces/${ws.id}`, { data: { confirmationName: ws.name } });
  }
});
