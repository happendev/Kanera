import type { APIRequestContext, APIResponse } from "@playwright/test";
import { expect, test } from "./support/fixtures";

async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

/** A YYYY-MM-DD date `days` from today in UTC, the zone the suite pins the browser to. */
function isoDay(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function ownBoard(api: APIRequestContext, name: string) {
  const workspace = await json<{ initialBoard: { id: string } }>(await api.post("/api/workspaces", {
    data: { name, initialBoard: { name }, listNames: ["To do", "Done"], customFields: [] },
  }));
  const boardId = workspace.initialBoard.id;
  const board = await json<{ lists: { id: string }[] }>(await api.get(`/api/boards/${boardId}?includeCards=false`));
  const me = await json<{ id?: string; user?: { id: string } }>(await api.get("/api/me"));
  return { boardId, listId: board.lists[0]!.id, userId: me.user?.id ?? me.id! };
}

// The home agenda leads with a summary sentence and a segmented filter, and its overdue rows clear
// without opening the card: Done completes (with undo), Move date reschedules. Both write through the
// card's own endpoints, so the row converges through home's refetch and realtime like any other edit.
test("home's overdue rows complete and reschedule in place", async ({ page, signIn, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const board = await ownBoard(api, uniqueName("Home agenda board"));
  const lateTitle = uniqueName("Late report");
  const laterTitle = uniqueName("Late review");
  const cards: Record<string, string> = {};
  for (const [title, days] of [[lateTitle, -5], [laterTitle, -2]] as const) {
    const card = await json<{ id: string }>(await api.post(`/api/boards/${board.boardId}/lists/${board.listId}/cards`, {
      data: { title, assigneeIds: [board.userId] },
    }));
    await json(await api.patch(`/api/cards/${card.id}`, { data: { dueDateLocalDate: isoDay(days) } }));
    cards[title] = card.id;
  }

  const cardOf = async (id: string) => (await json<{ card: { completedAt: string | null; dueDateLocalDate: string | null } }>(await api.get(`/api/cards/${id}/detail`))).card;

  await signIn(page, "amelia");
  const filter = page.getByRole("group", { name: "Filter your week" });
  const summary = page.locator(".home-summary");
  const row = (title: string) => page.locator("k-agenda-item-row").filter({ hasText: title });
  await expect(summary).toContainText("2 cards are overdue.");
  await expect(filter.getByRole("button", { name: /^Overdue/ })).toHaveAttribute("aria-pressed", "true");
  // Zeros stay in the control, quiet and disabled.
  await expect(filter.getByRole("button", { name: /^Today/ })).toBeDisabled();
  await expect(row(lateTitle).locator(".agenda-due")).toHaveText("5d late");

  // Done: the row leaves at once, the card is complete on the server, and Undo brings it back.
  await row(lateTitle).hover();
  await row(lateTitle).getByRole("button", { name: "Done" }).click();
  await expect(row(lateTitle)).toHaveCount(0);
  await expect(summary).toContainText("1 card is overdue.");
  await expect.poll(async () => (await cardOf(cards[lateTitle]!)).completedAt).not.toBeNull();
  await page.locator(".toast").filter({ hasText: "1 card marked complete." }).getByRole("button", { name: "Undo" }).click();
  await expect(row(lateTitle)).toBeVisible();
  await expect(summary).toContainText("2 cards are overdue.");

  // Move date: the shared date picker, anchored to the row; the card leaves Overdue for the week.
  await row(laterTitle).hover();
  await row(laterTitle).getByRole("button", { name: "Move date" }).click();
  const picker = page.locator("k-date-picker");
  await picker.getByRole("button", { name: /Next week/ }).click();
  await picker.getByRole("button", { name: "Apply" }).click();
  await expect(row(laterTitle)).toHaveCount(0);
  await expect(summary).toContainText("1 card is overdue.");
  await expect.poll(async () => (await cardOf(cards[laterTitle]!)).dueDateLocalDate).toBe(isoDay(7));
  await filter.getByRole("button", { name: /^This week/ }).click();
  await expect(row(laterTitle)).toBeVisible();
});
