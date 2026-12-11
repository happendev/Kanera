import { execFileSync } from "node:child_process";
import path from "node:path";
import type { APIResponse, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";

// A band's own mark-read clears that band and only that band. Bands belong to the history tabs (the
// Unread inbox is split by who caused each notification instead), so these run on All, where a cleared
// band stays listed as read. The day test also checks the user's other open tab follows through
// realtime without reloading. Older days need backdated rows, which only
// the database can make, so the setup writes created_at directly.

async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

function psql(statement: string): string {
  return execFileSync("docker", [
    "compose", "-p", "kanera-e2e", "-f", path.join(__dirname, "../docker-compose.e2e.yml"),
    "exec", "-T", "postgres", "psql", "-U", "kanera_test", "-d", "kanera_test_e2e", "-v", "ON_ERROR_STOP=1", "-At", "-c", statement,
  ], { encoding: "utf8", timeout: 10_000 }).trim();
}

type NotificationRow = { id: string; cardId: string | null; readAt: string | null };

test("mark day as read clears one day band and the other tab follows live", async ({ page, signIn, pageAs, apiAs, testWorkspace, uniqueName }) => {
  const amelia = await apiAs("amelia");
  const marcusApi = await apiAs("marcus");
  const marcus = await json<{ id: string }>(await marcusApi.get("/api/me"));
  const listId = testWorkspace.lists.get("Backlog")!;
  const titles = [uniqueName("Older day A"), uniqueName("Older day B"), uniqueName("Today card")];
  const cards: { id: string }[] = [];
  for (const title of titles) {
    cards.push(await json<{ id: string }>(await amelia.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/cards`, {
      data: { title, assigneeIds: [marcus.id] },
    })));
  }

  // Assignment notifications are written asynchronously; wait for all three.
  const unreadFor = async () => (await json<{ items: NotificationRow[] }>(await marcusApi.get("/api/notifications/unread?limit=100")))
    .items.filter((n) => cards.some((card) => card.id === n.cardId));
  await expect.poll(async () => (await unreadFor()).length, { timeout: 30_000 }).toBe(3);
  const rows = await unreadFor();
  const older = rows.filter((n) => n.cardId === cards[0]!.id || n.cardId === cards[1]!.id).map((n) => n.id);
  const today = rows.find((n) => n.cardId === cards[2]!.id)!.id;
  // Two days back at midday UTC (the browser runs in UTC), so the band is unambiguously a past day.
  expect(psql(`UPDATE notification SET created_at = date_trunc('day', now()) - interval '2 days' + interval '12 hours'
    WHERE id IN (${older.map((id) => `'${id}'`).join(",")})`)).toBe("UPDATE 2");

  const band = (target: Page, title: string) => target.locator(".notif-group").filter({ hasText: title });
  const unreadIn = (target: Page, title: string) => band(target, title).locator(".notif-item:not(.is-read)");
  const openDrawer = async (target: Page) => {
    await target.getByRole("button", { name: /^Notifications/ }).click();
    await target.getByRole("group", { name: "Read state" }).getByRole("button", { name: "All", exact: true }).click();
    await expect(band(target, titles[0]!)).toBeVisible();
  };

  const sibling = await pageAs("marcus");
  await openDrawer(sibling);
  await signIn(page, "marcus");
  await openDrawer(page);

  const olderBand = band(page, titles[0]!);
  await expect(olderBand).toContainText(titles[1]!);
  await expect(olderBand).not.toContainText(titles[2]!);
  // Today's band has its own button; the older band's clears only the older day.
  await expect(band(page, titles[2]!).getByRole("button", { name: "Mark day as read" })).toBeVisible();
  await olderBand.getByRole("button", { name: "Mark day as read" }).click();

  // The band stays on All, read, and loses its button; today's band is untouched.
  await expect(unreadIn(page, titles[0]!)).toHaveCount(0);
  await expect(olderBand.getByRole("button", { name: "Mark day as read" })).toHaveCount(0);
  await expect(unreadIn(page, titles[2]!)).toHaveCount(1);
  await expect(unreadIn(sibling, titles[0]!)).toHaveCount(0);
  await expect(unreadIn(sibling, titles[2]!)).toHaveCount(1);

  await expect.poll(async () => (await unreadFor()).map((n) => n.id)).toEqual([today]);
});

test("grouped by board, mark board as read clears that board's band only", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const amelia = await apiAs("amelia");
  const marcusApi = await apiAs("marcus");
  const marcus = await json<{ id: string }>(await marcusApi.get("/api/me"));
  const listId = testWorkspace.lists.get("Backlog")!;
  const otherBoardId = await testWorkspace.addBoard(uniqueName("E2E other board"));
  const titles = [uniqueName("Primary A"), uniqueName("Primary B"), uniqueName("Other board card")];
  const boardIds = [testWorkspace.boardId, testWorkspace.boardId, otherBoardId];
  const cards: { id: string }[] = [];
  for (const [index, title] of titles.entries()) {
    cards.push(await json<{ id: string }>(await amelia.post(`/api/boards/${boardIds[index]}/lists/${listId}/cards`, {
      data: { title, assigneeIds: [marcus.id] },
    })));
  }
  const unreadFor = async () => (await json<{ items: NotificationRow[] }>(await marcusApi.get("/api/notifications/unread?limit=100")))
    .items.filter((n) => cards.some((card) => card.id === n.cardId));
  await expect.poll(async () => (await unreadFor()).length, { timeout: 30_000 }).toBe(3);
  const otherBoardRow = (await unreadFor()).find((n) => n.cardId === cards[2]!.id)!.id;

  await signIn(page, "marcus");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await page.getByRole("group", { name: "Read state" }).getByRole("button", { name: "All", exact: true }).click();
  // Grouping sits behind the Filter button with search and the board and user filters.
  await page.getByRole("dialog", { name: "Notifications", exact: true }).getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("combobox", { name: "Group notifications" }).selectOption("board");
  const band = (title: string) => page.locator(".notif-group").filter({ hasText: title });
  const unreadIn = (title: string) => band(title).locator(".notif-item:not(.is-read)");
  await expect(band(titles[0]!)).toContainText(titles[1]!);
  await expect(band(titles[0]!)).not.toContainText(titles[2]!);

  await band(titles[0]!).getByRole("button", { name: "Mark board as read" }).click();
  await expect(unreadIn(titles[0]!)).toHaveCount(0);
  await expect(band(titles[0]!).getByRole("button", { name: "Mark board as read" })).toHaveCount(0);
  await expect(unreadIn(titles[2]!)).toHaveCount(1);
  await expect.poll(async () => (await unreadFor()).map((n) => n.id)).toEqual([otherBoardRow]);
});
