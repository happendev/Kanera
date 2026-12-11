import type { APIResponse } from "@playwright/test";
import { expect, test } from "./support/fixtures";

// The Unread inbox: notifications split by who caused them (people above Kanera's own reminders), and
// one row per card however many unread updates it has. A reminder firing is a worker-to-browser hop,
// so it is checked here rather than in an isolated test, as is Snooze, which rides on the reminder API.

async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

type NotificationRow = { id: string; cardId: string | null; readAt: string | null; reason: string };

test("unread notifications show one row per card, people above Kanera reminders", async ({ page, signIn, apiAs, testWorkspace, uniqueName }, testInfo) => {
  const amelia = await apiAs("amelia");
  const marcusApi = await apiAs("marcus");
  const marcus = await json<{ id: string }>(await marcusApi.get("/api/me"));
  const listId = testWorkspace.lists.get("Backlog")!;
  const assignedTitle = uniqueName("Inbox assigned card");
  const remindedTitle = uniqueName("Inbox reminded card");
  const assigned = await json<{ id: string }>(await amelia.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/cards`, {
    data: { title: assignedTitle, assigneeIds: [marcus.id] },
  }));
  const reminded = await json<{ id: string }>(await amelia.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/cards`, {
    data: { title: remindedTitle },
  }));
  // A second update from a person on the assigned card: two unread notifications, one card.
  await json(await amelia.post(`/api/cards/${assigned.id}/comments`, { data: { body: "Can you take a look?" } }));
  // Marcus's own reminder, fired by the worker's sweep (30s cadence): Kanera, not a person, raises it.
  await json(await marcusApi.put(`/api/cards/${reminded.id}/reminder`, { data: { remindAt: new Date(Date.now() + 3_000).toISOString() } }));

  const unreadFor = async (cardId: string) => (await json<{ items: NotificationRow[] }>(await marcusApi.get("/api/notifications/unread?limit=100")))
    .items.filter((n) => n.cardId === cardId);
  await expect.poll(async () => (await unreadFor(assigned.id)).length, { timeout: 30_000 }).toBe(2);
  await expect.poll(async () => (await unreadFor(reminded.id)).map((n) => n.reason), { timeout: 60_000 }).toEqual(["reminder"]);

  await signIn(page, "marcus");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const drawer = page.getByRole("dialog", { name: "Notifications", exact: true });
  const people = drawer.locator(".inbox-section").filter({ has: page.getByRole("heading", { name: /From people/ }) });
  const kanera = drawer.locator(".inbox-section").filter({ has: page.getByRole("heading", { name: /Kanera reminders/ }) });

  // One row for the assigned card, under people, in today's band: it leads with the latest update
  // and always lists the earlier one under it.
  const assignedRow = people.locator(".notif-item").filter({ hasText: assignedTitle });
  await expect(assignedRow).toHaveCount(1);
  await expect(kanera.locator(".notif-item").filter({ hasText: assignedTitle })).toHaveCount(0);
  await expect(assignedRow.locator(".notif-entry")).toHaveCount(1);
  await expect(people.locator(".notif-group").filter({ has: page.getByRole("button", { name: /^Today/ }) }).locator(".notif-item").filter({ hasText: assignedTitle })).toHaveCount(1);

  // The reminder sits under Kanera reminders, in words.
  const remindedRow = kanera.locator(".notif-item").filter({ hasText: remindedTitle });
  await expect(remindedRow).toHaveCount(1);
  await expect(remindedRow.locator(".notif-status")).toHaveText("Your reminder");
  await expect(people.locator(".notif-item").filter({ hasText: remindedTitle })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("inbox-sections-desktop.png"), animations: "disabled" });

  // Mark read clears every update on the card at once.
  await assignedRow.hover();
  await assignedRow.getByRole("button", { name: "Mark as read" }).click();
  await expect(assignedRow).toHaveCount(0);
  await expect.poll(async () => (await unreadFor(assigned.id)).length).toBe(0);

  // Snooze 1 day: the row goes, and a reminder for tomorrow brings the card back.
  await remindedRow.hover();
  await remindedRow.getByRole("button", { name: "Snooze 1 day" }).click();
  await expect(remindedRow).toHaveCount(0);
  await expect.poll(async () => (await unreadFor(reminded.id)).length).toBe(0);
  const follow = await json<{ reminder: { remindAt: string; firedAt: string | null } | null }>(await marcusApi.get(`/api/cards/${reminded.id}/follow`));
  expect(follow.reminder?.firedAt ?? null).toBeNull();
  const tomorrow = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 1); return d.toDateString(); });
  expect(await page.evaluate((iso) => new Date(iso).toDateString(), follow.reminder!.remindAt)).toBe(tomorrow);

  await json(await marcusApi.delete(`/api/cards/${reminded.id}/reminder`));
});
