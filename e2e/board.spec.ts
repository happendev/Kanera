import { expect, test } from "./support/fixtures";
import { cardTile, createCard, expectBoardLoaded, openBoard, scrollBoardToEnd, workspaceSettingsHref } from "./support/ui";

test("a created card reaches another workspace member and survives reload", async ({ page, testWorkspace, signIn, pageAs, uniqueName }) => {
  const title = uniqueName("E2E live card");
  await signIn(page, "amelia");
  const member = await pageAs("marcus");
  await openBoard(page, testWorkspace.boardName);
  await openBoard(member, testWorkspace.boardName);

  await createCard(page, title);

  // The second browser is already on the board: this assertion exercises room delivery, not a reload.
  await expect(cardTile(member, title)).toBeVisible();
  await member.reload();
  await expectBoardLoaded(member, testWorkspace.boardName);
  await expect(cardTile(member, title)).toBeVisible();
});

test("workspace lists reach another board without a refresh", async ({ page, testWorkspace, signIn, pageAs, uniqueName }) => {
  const name = uniqueName("E2E shared list");
  // This test covers list fanout. Set up both boards before the sidebars load, so opening the
  // target cannot race the initial board catalogue and the board-created subscription.
  const otherBoard = uniqueName("Other board");
  await testWorkspace.addBoard(otherBoard);
  await signIn(page, "amelia");
  const member = await pageAs("marcus");
  await openBoard(member, otherBoard);

  const settingsHref = await workspaceSettingsHref(page, testWorkspace.boardName);
  await page.goto(`${settingsHref}/lists`);
  await page.getByPlaceholder("List name").fill(name);
  await page.getByRole("button", { name: "Add list" }).click();
  await expect(page.getByRole("button", { name: `Rename ${name}` })).toBeVisible();

  // The member stays on a different board. This checks workspace room fanout and board state.
  await scrollBoardToEnd(member);
  await expect(member.locator("k-list .list-header h3").filter({ hasText: name })).toBeVisible();
  await member.reload();
  await expectBoardLoaded(member, otherBoard);
  await scrollBoardToEnd(member);
  await expect(member.locator("k-list .list-header h3").filter({ hasText: name })).toBeVisible();
});

test("a deleted standalone board leaves the sidebar even when a home refresh reads it before the delete commits", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const boardName = uniqueName("E2E standalone delete");
  const created = await api.post("/api/workspaces", { data: { name: boardName, kind: "board", initialBoard: { name: boardName }, listNames: ["To do", "Done"], customFields: [] } });
  expect(created.ok(), await created.text()).toBe(true);
  const boardId = (await created.json() as { initialBoard: { id: string } }).initialBoard.id;

  await signIn(page, "amelia");
  await page.goto(`/b/${boardId}/settings/general`);
  const navLink = page.locator(`a.board-link[href="/b/${boardId}"]`);
  await expect(navLink).toHaveCount(1);

  // The API announces board:deleted and workspace:deleted before its delete transaction commits,
  // and board:deleted schedules a shell directory refresh. Serve that refresh the pre-delete
  // directory so the race is deterministic instead of depending on how long the cascade takes.
  const staleHome = await (await api.get("/api/home/boards")).text();
  await page.route("**/api/home/boards", (route) => route.fulfill({ status: 200, contentType: "application/json", body: staleHome }));
  const refreshed = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/home/boards");

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill(boardName);
  await dialog.getByRole("button", { name: "Delete board" }).click();
  await refreshed;
  await expect(page).toHaveURL(/\/$/);
  await expect(navLink).toHaveCount(0);
  // Let the scheduled shell refresh land on top of the live removal.
  await page.waitForTimeout(500);
  await expect(navLink).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("standalone-board-deleted.png") });

  await page.unroute("**/api/home/boards");
  await page.reload();
  // The home workspace's sidebar row comes from the same directory read as the board links, so it
  // proves the directory loaded before the absence check below can mean anything.
  await expect(page.locator("aside.sidebar .ws-toggle").first()).toBeAttached();
  await expect(navLink).toHaveCount(0);
});
