import type { APIResponse } from "@playwright/test";
import { test, expect } from "./support/fixtures";
import { openBoard } from "./support/ui";

async function result<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

test("Up next flags a queue someone else changed until its owner opens it", async ({ page, signIn, apiAs, testWorkspace, uniqueName }, testInfo) => {
  const manager = await apiAs("amelia");
  const owner = await apiAs("priya");
  const me = await result<{ id: string }>(await owner.get("/api/me"));
  const cardsUrl = `/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")!}/cards`;
  const [first, second] = await Promise.all(["First", "Second"].map(async (label) =>
    result<{ id: string }>(await manager.post(cardsUrl, { data: { title: uniqueName(label), assigneeIds: [me.id] } }))));
  const queueUrl = `/api/work/priorities/${me.id}/cards`;

  await signIn(page, "priya");
  const button = page.locator("aside.sidebar .utility-row").getByRole("button", { name: /^Up next/ });
  const changed = /changed by someone else/;
  await expect(button).toBeVisible();

  // The owner's own gesture is not news to them.
  await result(await owner.post(queueUrl, { data: { cardId: first!.id, beforeId: null } }));
  await expect(button).toHaveAccessibleName("Up next (1 cards)");
  await expect(button.locator(".utility-badge.is-unread")).toHaveCount(0);

  // A coordinator's change arrives live, without anyone telling them.
  await result(await manager.post(queueUrl, { data: { cardId: second!.id, beforeId: null } }));
  await expect(button).toHaveAccessibleName(changed);
  await expect(button.locator(".utility-badge.is-unread")).toHaveText("2");
  await page.screenshot({ path: testInfo.outputPath("up-next-changed-desktop.png") });

  // Opening the drawer acknowledges it, and the acknowledgement is stored, not per tab.
  await button.click();
  await expect(page.getByRole("dialog", { name: "Up next", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button).not.toHaveAccessibleName(changed);
  await page.reload();
  await expect(button).toHaveAccessibleName("Up next (2 cards)");
});

// Several surfaces hold the same board room at once: Up next joins the board of every queued card
// for the whole session, and the board page joins the board it shows. Leaving the board page must
// release only its own hold. When it left the room outright, Up next stopped hearing about its
// queued cards on that board until the page was reloaded.
test("leaving a board keeps Up next live for its cards on that board", async ({ page, signIn, apiAs, testWorkspace, uniqueName }, testInfo) => {
  const owner = await apiAs("amelia");
  const teammate = await apiAs("marcus");
  const me = await result<{ id: string }>(await owner.get("/api/me"));
  const otherBoardName = uniqueName("Elsewhere");
  await testWorkspace.addBoard(otherBoardName);
  const card = await result<{ id: string }>(await owner.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")!}/cards`, {
    data: { title: uniqueName("Queued"), assigneeIds: [me.id] },
  }));
  await result(await owner.post(`/api/work/priorities/${me.id}/cards`, { data: { cardId: card.id, beforeId: null } }));

  await signIn(page, "amelia");
  const upNext = page.locator("aside.sidebar .utility-row").getByRole("button", { name: /^Up next/ });
  await expect(upNext).toHaveAccessibleName("Up next (1 cards)");

  // In-app navigation keeps the one socket: open the queued card's board, then move to another.
  await openBoard(page, testWorkspace.boardName);
  await openBoard(page, otherBoardName);

  // Opening the drawer refetches the queue, so open it and let that read settle first: after it,
  // only the board-room event can carry the teammate's rename.
  const queueRead = page.waitForResponse((response) => response.url().includes(`/api/work/priorities/${me.id}`) && response.request().method() === "GET");
  await upNext.click();
  await (await queueRead).finished();
  const drawer = page.getByRole("dialog", { name: "Up next", exact: true });
  await expect(drawer).toBeVisible();

  const renamed = uniqueName("Renamed while away");
  await result(await teammate.patch(`/api/cards/${card.id}`, { data: { title: renamed } }));
  await expect(drawer).toContainText(renamed);
  await page.screenshot({ path: testInfo.outputPath("up-next-after-leaving-board.png") });
});
