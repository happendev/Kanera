import { createCardApi, gate, json as result } from "./support/helpers";
import { expect, test } from "./support/fixtures";
import { cardTile, expectBoardLoaded, openBoard, openCard } from "./support/ui";
import type { APIRequestContext, Page } from "@playwright/test";

// The whole-list archive and its Undo run the same archive transition as one card's archive: each
// card's own history records both, and another member's open board follows both live.
test("archiving a whole list records each card's history, and Undo restores the cards live", async ({ page, testWorkspace, signIn, pageAs, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const listId = testWorkspace.lists.get("Wishlist")!;
  const titles = [uniqueName("List archive first"), uniqueName("List archive second")];
  for (const title of titles) {
    const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/cards`, { data: { title } });
    expect(created.ok(), await created.text()).toBe(true);
  }
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);
  const member = await pageAs("marcus");
  await openBoard(member, testWorkspace.boardName);
  for (const title of titles) await expect(cardTile(member, title)).toBeVisible();

  const list = page.locator("k-list").filter({ hasText: "Wishlist" });
  // The list menu button is revealed on hover.
  await list.locator(".list-header").hover();
  await list.getByRole("button", { name: "List options" }).click();
  await page.getByRole("button", { name: "Archive all cards" }).click();
  for (const title of titles) {
    await expect(cardTile(page, title)).toHaveCount(0);
    await expect(cardTile(member, title)).toHaveCount(0);
  }

  // Undo previously sent archived:false to the bulk endpoint, which accepts only archived:true.
  const toast = page.locator(".toast").filter({ hasText: "Cards in Wishlist archived." });
  await toast.getByRole("button", { name: "Undo" }).click();
  for (const title of titles) {
    await expect(cardTile(page, title)).toBeVisible();
    await expect(cardTile(member, title)).toBeVisible();
  }

  const detail = await openCard(member, titles[0]!);
  // The leading word boundary keeps "unarchived this card" from also counting as an archive row.
  // No trailing one: the row's text runs straight into its timestamp ("…this card1m ago").
  await expect(detail.locator(".activity-item").filter({ hasText: /\barchived this card/ })).toHaveCount(1);
  await expect(detail.locator(".activity-item").filter({ hasText: /\bunarchived this card/ })).toHaveCount(1);
});

async function createWorkspace(api: APIRequestContext, name: string) {
  return result<{ id: string; name: string }>(await api.post("/api/workspaces", {
    data: { name, lists: [{ name: "Todo" }, { name: "Doing" }] },
  }));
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
      await move.promise;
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
      await archive.promise;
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

// An agent often sets the title and the description in one update, which records one history row.
// The row used to say only "renamed this card to …", so its "View changes" button opened a
// description diff the line never mentioned.
test("one update that renames a card and edits its description names both changes", async ({ page, testWorkspace, signIn, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const listId = testWorkspace.lists.get("Wishlist")!;
  const card = await createCardApi(api, testWorkspace.boardId, listId, uniqueName("Combined edit"));
  // The diff button needs an earlier description to compare against.
  const seeded = await api.patch(`/api/cards/${card.id}`, { data: { description: "Old description" } });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  const renamed = uniqueName("Combined edit renamed");
  const updated = await api.patch(`/api/cards/${card.id}`, { data: { title: renamed, description: "New description" } });
  expect(updated.ok(), await updated.text()).toBe(true);

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);
  const detail = await openCard(page, renamed);
  const row = detail.locator(".activity-item").filter({ hasText: `renamed this card to ${renamed} and updated the description` });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("button", { name: "View changes" })).toBeVisible();
});
