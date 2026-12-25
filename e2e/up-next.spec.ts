import { json as result } from "./support/helpers";
import { test, expect } from "./support/fixtures";
import { openBoard, workspaceSettingsHref } from "./support/ui";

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

// Auto-queue writes into someone else's queue from a card edit or the worker's due sweep, so the
// owner only learns of it through the user-scoped realtime path the worker drains.
test("auto-queue (on by default) puts a newly dated card into an assignee's Up next in due-date order, live", async ({ page, signIn, pageAs, apiAs, testWorkspace, uniqueName }, testInfo) => {
  const manager = await apiAs("amelia");
  const owner = await apiAs("priya");
  const me = await result<{ id: string }>(await owner.get("/api/me"));
  const cardsUrl = `/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")!}/cards`;
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const titles = { doing: uniqueName("Doing"), handPicked: uniqueName("Hand picked"), later: uniqueName("Later"), fresh: uniqueName("Fresh"), dueToday: uniqueName("Due today") };
  const create = async (title: string, extra: Record<string, unknown> = {}) =>
    result<{ id: string }>(await manager.post(cardsUrl, { data: { title, assigneeIds: [me.id], ...extra } }));
  const queueUrl = `/api/work/priorities/${me.id}/cards`;
  const doing = await result<{ id: string }>(await manager.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("In Progress")!}/cards`, { data: { title: titles.doing, assigneeIds: [me.id] } }));
  const handPicked = await create(titles.handPicked);
  const later = await create(titles.later);
  for (const card of [doing, handPicked, later]) await result(await owner.post(queueUrl, { data: { cardId: card.id, beforeId: null } }));
  await result(await manager.patch(`/api/cards/${later.id}`, { data: { dueDateLocalDate: inDays(20) } }));

  // Auto-queue is on for every workspace unless an admin turns it off.
  await signIn(page, "amelia");
  const settingsHref = await workspaceSettingsHref(page, testWorkspace.boardName);
  await page.goto(settingsHref);
  const toggle = page.getByRole("checkbox", { name: "Auto-queue by due date" });
  await expect(toggle).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("auto-queue-setting-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("auto-queue-setting-phone.png") });

  const priya = await pageAs("priya");
  const upNext = priya.locator("aside.sidebar .utility-row").getByRole("button", { name: /^Up next/ });
  await expect(upNext).toHaveAccessibleName(/^Up next \(3 cards\)/);
  await upNext.click();
  const drawer = priya.getByRole("dialog", { name: "Up next", exact: true });
  // The card in progress heads the queue in its own "Now" panel; the rest are plain rows.
  const rows = drawer.locator(".now-title, .row-title");
  await expect(rows).toHaveText([titles.doing, titles.handPicked, titles.later].map((title) => new RegExp(title)));

  // Dating an unqueued card slots it before the later-dated one, below the hand-picked work.
  const fresh = await create(titles.fresh);
  await result(await manager.patch(`/api/cards/${fresh.id}`, { data: { dueDateLocalDate: inDays(5) } }));
  await expect(rows).toHaveText([titles.doing, titles.handPicked, titles.fresh, titles.later].map((title) => new RegExp(title)));

  // A card created due today joins straight below the in-progress card, never above it.
  await create(titles.dueToday, { dueDateLocalDate: inDays(0) });
  await expect(rows).toHaveText([titles.doing, titles.dueToday, titles.handPicked, titles.fresh, titles.later].map((title) => new RegExp(title)));
  await priya.screenshot({ path: testInfo.outputPath("auto-queue-up-next-desktop.png") });

  // Turned off, dating a card leaves the queue alone.
  await page.setViewportSize({ width: 1280, height: 800 });
  const saved = page.waitForResponse((response) => response.url().endsWith(`/api/workspaces/${testWorkspace.id}`) && response.request().method() === "PATCH");
  await toggle.uncheck();
  expect((await saved).ok()).toBe(true);
  const unqueued = await create(uniqueName("Not queued"));
  await result(await manager.patch(`/api/cards/${unqueued.id}`, { data: { dueDateLocalDate: inDays(1) } }));
  await expect.poll(async () => (await result<{ totalCount: number }>(await owner.get(`/api/work/priorities/${me.id}`))).totalCount).toBe(5);
  await expect(rows).toHaveCount(5);
});
