import { expect, test } from "./support/fixtures";
import { boardHref, cardTile, createCard, expectBoardLoaded, moveCardToBoard, moveCardToList, openCard } from "./support/ui";

test.use({ workspaceOptions: {
  lists: [{ name: "Backlog" }, { name: "Wishlist" }, { name: "In Progress", inProgress: true }, { name: "Ready for QA" }, { name: "Done" }],
} });

test("a card moved across lists and boards converges in Kanban and table", async ({ testWorkspace, page, signIn, uniqueName }) => {
  await testWorkspace.addBoard("E2E secondary board");
  const title = uniqueName("E2E moving card");
  await signIn(page, "amelia");
  const sourceHref = await boardHref(page, testWorkspace.boardName);
  const targetHref = await boardHref(page, "E2E secondary board");
  await page.goto(sourceHref);
  await expectBoardLoaded(page, testWorkspace.boardName);
  await createCard(page, title);

  const detail = await openCard(page, title);
  await detail.locator(".move-list-btn").visible().first().click();
  await detail.locator(".move-list-popover .move-list-option").filter({ hasText: "In Progress" }).click();
  await expect(detail.locator(".move-list-btn").visible().first()).toContainText("In Progress");
  await expect(detail.locator(".activity-item").filter({ hasText: "moved from" })).toHaveCount(1);

  await moveCardToBoard(detail, "E2E secondary board");
  await expect(cardTile(page, title)).toHaveCount(0);
  await page.goto(targetHref);
  await expectBoardLoaded(page, "E2E secondary board");
  await expect(page.locator("k-list").filter({ hasText: "In Progress" }).locator("k-card").filter({ hasText: title })).toHaveCount(1);
  await page.reload();
  await expectBoardLoaded(page, "E2E secondary board");
  await expect(cardTile(page, title)).toHaveCount(1);
  await page.getByRole("button", { name: "Table view" }).click();
  const row = page.locator("k-board-table-view .tv-row").filter({ hasText: title });
  await expect(row).toHaveCount(1);
  // The default table groups by list and hides Status; the row's group names its list.
  const group = page.locator("k-board-table-view .tv-run").filter({ hasText: title });
  await expect(group.locator(".tv-run-head")).toContainText("In Progress");
  await row.getByRole("button", { name: "Open card" }).click();
  const movedDetail = page.getByRole("dialog", { name: `Card detail: ${title}` });
  // The destination feed records the transfer once; the earlier list move belongs to the source board.
  await expect(movedDetail.locator(".activity-item").filter({ hasText: "moved from" })).toHaveCount(1);
});

type MoveNotification = {
  id: string;
  cardId: string | null;
  activity: { action: string; payload: { fromListId?: string; toListId?: string } } | null;
};

test("rapid list reversals clean activity and notifications while forward moves stay separate", async ({ page, signIn, pageAs, apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const watcherApi = await apiAs("marcus");
  const boardId = testWorkspace.boardId;
  const listId = (name: string) => testWorkspace.lists.get(name)!;
  const title = uniqueName("E2E rapid list moves");
  const created = await api.post(`/api/boards/${boardId}/lists/${listId("Backlog")}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: cardId } = await created.json() as { id: string };
  expect((await watcherApi.put(`/api/cards/${cardId}/watch`)).ok()).toBe(true);

  const viewer = await pageAs("marcus");
  await viewer.goto(`/b/${boardId}`);
  const viewerDetail = await openCard(viewer, title);
  const inbox = await pageAs("marcus");
  await inbox.getByRole("button", { name: /^Notifications/ }).click();
  // Viewing the card in Marcus's other session can mark its notifications read.
  await inbox.getByRole("group", { name: "Read state" }).getByRole("button", { name: "All" }).click();
  const notice = inbox.locator(".notif-item").filter({ hasText: title });
  const moves = viewerDetail.locator(".activity-item").filter({ hasText: "moved from" });
  const savedMoves = async () => {
    const response = await watcherApi.get("/api/notifications?includeRead=true&limit=100");
    expect(response.ok()).toBe(true);
    const { items } = await response.json() as { items: MoveNotification[] };
    return items.filter((row) => row.cardId === cardId && row.activity?.action === "moved");
  };
  const bulkMove = async (name: string) => {
    const response = await api.post(`/api/boards/${boardId}/cards/bulk/move`, { data: { cardIds: [cardId], listId: listId(name) } });
    expect(response.ok(), await response.text()).toBe(true);
  };

  await signIn(page, "amelia", `/b/${boardId}`);
  const detail = await openCard(page, title);
  await moveCardToList(detail, "In Progress");
  await expect(moves).toHaveCount(1);
  await expect(notice).toHaveCount(1);
  await expect.poll(async () => (await savedMoves()).length).toBe(1);
  const firstNoticeId = (await savedMoves())[0]!.id;

  // Forward transitions remain distinct, including when mixing individual and bulk moves.
  await bulkMove("Ready for QA");
  await expect(moves).toHaveCount(2);
  // Both moves are listed: as two rows once read, or while unread as one card row that leads with the
  // latest move and lists the earlier one under it.
  await expect(notice.locator(".notif-action")).toHaveCount(2);
  await expect.poll(async () => (await savedMoves()).length).toBe(2);
  expect((await savedMoves()).map((row) => [row.activity?.payload.fromListId, row.activity?.payload.toListId]))
    .toEqual(expect.arrayContaining([[listId("Backlog"), listId("In Progress")], [listId("In Progress"), listId("Ready for QA")]]));

  // Undo just the last transition; the earlier forward move and its notification survive.
  await moveCardToList(detail, "In Progress");
  await expect(moves).toHaveCount(1);
  await expect(moves).toContainText("Backlog");
  await expect(moves).toContainText("In Progress");
  await expect(moves).not.toContainText("Ready for QA");
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText("In Progress");
  await expect.poll(async () => (await savedMoves()).map((row) => [row.id, row.activity?.payload.fromListId, row.activity?.payload.toListId]))
    .toEqual([[firstNoticeId, listId("Backlog"), listId("In Progress")]]);
  await viewer.screenshot({ path: test.info().outputPath("reversed-list-moves-desktop.png") });
  // Below 1400px card detail puts Activity behind a tab; the reloaded checks below use it.
  await viewer.setViewportSize({ width: 390, height: 844 });
  await viewerDetail.getByRole("button", { name: "Activity", exact: true }).click();
  await moves.scrollIntoViewIfNeeded();

  await moveCardToList(detail, "Backlog");
  await expect(moves).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect.poll(async () => (await savedMoves()).length).toBe(0);

  // A new edit after the cancellation starts a fresh visible story, which bulk undo removes too.
  await bulkMove("Wishlist");
  await expect(moves).toHaveCount(1);
  await expect(notice).toHaveCount(1);
  await expect.poll(async () => (await savedMoves()).length).toBe(1);
  expect((await savedMoves())[0]!.id).not.toBe(firstNoticeId);
  await bulkMove("Backlog");
  await expect(moves).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect.poll(async () => (await savedMoves()).length).toBe(0);
  await viewer.reload();
  const reloadedDetail = viewer.getByRole("dialog", { name: `Card detail: ${title}` });
  await expect(reloadedDetail).toBeVisible();
  await reloadedDetail.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(reloadedDetail.locator(".activity-item").filter({ hasText: "created this card" })).toBeVisible();
  await expect(reloadedDetail.locator(".activity-item").filter({ hasText: "moved from" })).toHaveCount(0);
});

test("the card's next and previous list keys move it through the board's list order and persist", async ({ testWorkspace, page, signIn, uniqueName }) => {
  const title = uniqueName("E2E keyboard list move");
  await signIn(page, "amelia");
  await page.goto(await boardHref(page, testWorkspace.boardName));
  await expectBoardLoaded(page, testWorkspace.boardName);
  await createCard(page, title);
  const lane = (name: string) => page.locator("k-list").filter({ hasText: name }).locator("k-card").filter({ hasText: title });
  await expect(lane("Backlog")).toHaveCount(1);

  const detail = await openCard(page, title);
  const listButton = detail.locator(".move-list-btn").visible().first();
  // Card shortcuts only run while focus is inside the card dialog, which focuses itself on open.
  await expect.poll(() => detail.evaluate((panel) => panel.contains(document.activeElement))).toBe(true);
  const moves: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/cards\/[^/]+\/move$/.test(new URL(request.url()).pathname)) moves.push(request.postData() ?? "");
  });

  // "<" on the first list is a no-op, not a wrap to the last list.
  await page.keyboard.press("<");
  await page.keyboard.press(">");
  await expect(listButton).toContainText("Wishlist");
  await page.keyboard.press(">");
  await expect(listButton).toContainText("In Progress");
  await page.keyboard.press("<");
  await expect(listButton).toContainText("Wishlist");
  await expect.poll(() => moves.length).toBe(3);
  await expect(lane("Wishlist")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await page.reload();
  await expectBoardLoaded(page, testWorkspace.boardName);
  await expect(lane("Wishlist")).toHaveCount(1);
  await expect(lane("Backlog")).toHaveCount(0);
});

test("next and previous list keys step every selected card from its own list and keep the selection", async ({ testWorkspace, page, signIn, uniqueName }) => {
  const first = uniqueName("E2E selection step A");
  const second = uniqueName("E2E selection step B");
  await signIn(page, "amelia");
  await page.goto(await boardHref(page, testWorkspace.boardName));
  await expectBoardLoaded(page, testWorkspace.boardName);
  await createCard(page, first);
  await createCard(page, second);
  const detail = await openCard(page, second);
  await moveCardToList(detail, "Wishlist");
  await page.keyboard.press("Escape");
  const lane = (name: string, title: string) => page.locator("k-list").filter({ hasText: name }).locator("k-card").filter({ hasText: title });
  await expect(lane("Wishlist", second)).toHaveCount(1);

  for (const title of [first, second]) await cardTile(page, title).click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".bulk-selection-trigger")).toBeVisible();
  const moves: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/cards/bulk/move")) moves.push(request.postData() ?? "");
  });

  // A press is ignored while the previous step is still saving, and the live update can paint a card
  // before its request returns, so the lanes alone do not say the next press will be taken.
  let saved = 0;
  page.on("requestfinished", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/cards/bulk/move")) saved += 1;
  });
  const stepSaved = async (total: number) => {
    await expect.poll(() => saved).toBe(total);
    // One frame for the page to handle the last response and accept the next press.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
  };

  // Each card steps from its own list: Backlog → Wishlist and Wishlist → In Progress.
  await page.keyboard.press(">");
  await expect(lane("Wishlist", first)).toHaveCount(1);
  await expect(lane("In Progress", second)).toHaveCount(1);
  await stepSaved(2);
  // The selection stays, so the next press keeps stepping; a card already in the first list stays put.
  await page.keyboard.press("<");
  await expect(lane("Backlog", first)).toHaveCount(1);
  await expect(lane("Wishlist", second)).toHaveCount(1);
  await stepSaved(4);
  await page.keyboard.press("<");
  await expect(lane("Backlog", second)).toHaveCount(1);
  await expect(lane("Backlog", first)).toHaveCount(1);
  await expect(page.locator(".bulk-selection-trigger")).toBeVisible();
  // Two target lists, then two, then one: the step for a card at the end sends nothing.
  await expect.poll(() => moves.length).toBe(5);

  await page.reload();
  await expectBoardLoaded(page, testWorkspace.boardName);
  await expect(lane("Backlog", first)).toHaveCount(1);
  await expect(lane("Backlog", second)).toHaveCount(1);
});
