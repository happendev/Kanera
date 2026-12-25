import { expect, test } from "./support/fixtures";
import { cardTile, createCard, expectBoardLoaded, openBoard, scrollBoardToEnd, workspaceSettingsHref } from "./support/ui";
import type { Locator, Page } from "@playwright/test";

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

async function dragBelow(page: Page, row: Locator, target: Locator, boardId: string) {
  await target.scrollIntoViewIfNeeded();
  await row.scrollIntoViewIfNeeded();
  const grip = (await row.locator(".grip").boundingBox())!;
  const destination = (await target.boundingBox())!;
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y + 8, { steps: 4 });
  await page.mouse.move(x, destination.y + destination.height * 0.8, { steps: 20 });
  const saved = page.waitForResponse((response) => response.url().endsWith(`/boards/${boardId}/move`) && response.request().method() === "POST");
  await page.mouse.up();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  return response.request().postDataJSON() as { afterBoardId: string };
}

test("workspace settings follow navigation board order with group headings and scoped drags", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("kanera-theme", "dark"));
  const api = await apiAs("amelia");
  const name = uniqueName("Board ordering");
  const created = await api.post("/api/workspaces", { data: {
    name, initialBoard: { name: "Ungrouped first" }, listNames: ["To do", "Done"], customFields: [],
  } });
  expect(created.ok(), await created.text()).toBe(true);
  const workspace = await created.json() as { id: string; initialBoard: { id: string } };
  try {
    const groups: Record<string, string> = {};
    for (const title of ["Zulu", "Alpha", "Empty"]) {
      const response = await api.post(`/api/workspaces/${workspace.id}/board-groups`, { data: { title } });
      expect(response.ok(), await response.text()).toBe(true);
      groups[title] = (await response.json() as { id: string }).id;
    }
    expect((await api.post(`/api/board-groups/${groups.Alpha}/move`, { data: { beforeGroupId: groups.Zulu } })).ok()).toBe(true);
    const ids: Record<string, string> = { "Ungrouped first": workspace.initialBoard.id };
    // Deliberately interleave global positions across groups and put ungrouped boards first.
    for (const [boardName, groupId] of [
      ["Zulu first", groups.Zulu], ["Alpha first", groups.Alpha], ["Zulu second", groups.Zulu],
      ["Ungrouped second", null], ["Alpha second", groups.Alpha],
    ] as const) {
      const response = await api.post(`/api/workspaces/${workspace.id}/boards`, { data: { name: boardName, groupId } });
      expect(response.ok(), await response.text()).toBe(true);
      ids[boardName] = (await response.json() as { id: string }).id;
    }
    await signIn(page, "amelia");
    await page.goto(`/w/${workspace.id}/settings/boards`);
    const settings = page.locator("k-workspace-settings-boards");
    const names = settings.locator(".board-row .board-name");
    const nav = page.locator(".ws-group").filter({ has: page.locator(`a[href="/w/${workspace.id}/settings"]`) });
    const navNames = nav.locator('.board-link[href^="/b/"] .nav-label');
    const expected = ["Alpha first", "Alpha second", "Zulu first", "Zulu second", "Ungrouped first", "Ungrouped second"];
    await expect(names).toHaveText(expected);
    await expect(settings.getByRole("heading", { level: 3 })).toHaveText(["Alpha", "Zulu", "Ungrouped"]);
    await expect(navNames).toHaveText(expected);
    const row = (boardName: string) => settings.locator(".board-row").filter({ has: page.getByText(boardName, { exact: true }) });
    expect(await dragBelow(page, row("Alpha first"), row("Alpha second"), ids["Alpha first"]!)).toEqual({ afterBoardId: ids["Alpha second"] });
    expected.splice(0, 2, "Alpha second", "Alpha first");
    await expect(names).toHaveText(expected);
    await expect(navNames).toHaveText(expected);
    expect(await dragBelow(page, row("Ungrouped first"), row("Ungrouped second"), ids["Ungrouped first"]!)).toEqual({ afterBoardId: ids["Ungrouped second"] });
    expected.splice(4, 2, "Ungrouped second", "Ungrouped first");
    await expect(names).toHaveText(expected);
    await expect(navNames).toHaveText(expected);

    // A remote group move must update both mounted surfaces without a refresh.
    expect((await api.post(`/api/board-groups/${groups.Zulu}/move`, { data: { beforeGroupId: groups.Alpha } })).ok()).toBe(true);
    const reordered = ["Zulu first", "Zulu second", ...expected.slice(0, 2), ...expected.slice(4)];
    await expect(names).toHaveText(reordered);
    await expect(navNames).toHaveText(reordered);
    await expect(settings.getByRole("heading", { level: 3 })).toHaveText(["Zulu", "Alpha", "Ungrouped"]);
    const saved = page.waitForResponse((response) => response.url().endsWith(`/boards/${ids["Zulu second"]}`) && response.request().method() === "PATCH");
    await row("Zulu second").getByRole("combobox", { name: "Board group" }).selectOption(groups.Alpha!);
    expect((await saved).ok()).toBe(true);
    await expect(names).toHaveText(reordered);
    await expect(navNames).toHaveText(reordered);
    await expect(settings.locator(".board-section").nth(0).locator(".board-name")).toHaveText(["Zulu first"]);
    await expect(settings.locator(".board-section").nth(1).locator(".board-name")).toHaveText(["Zulu second", "Alpha second", "Alpha first"]);
    await expect(nav.locator(".board-nav-group").filter({ has: page.locator(".board-group-toggle span").filter({ hasText: /^Alpha$/ }) }).locator(".nav-label"))
      .toHaveText(["Zulu second", "Alpha second", "Alpha first"]);
    await page.reload();
    await expect(names).toHaveText(reordered);
    await expect(navNames).toHaveText(reordered);
    await page.screenshot({ path: testInfo.outputPath("workspace-board-order-desktop.png"), fullPage: true, animations: "disabled" });
  } finally {
    expect((await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: name } })).ok()).toBe(true);
  }
});

async function dragAbove(page: Page, row: Locator, target: Locator) {
  const source = (await row.boundingBox())!;
  const destination = (await target.boundingBox())!;
  const x = source.x + source.width / 2;
  const y = source.y + source.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 4, y + 4, { steps: 4 });
  await page.mouse.move(x, destination.y + destination.height * 0.2, { steps: 20 });
  const saved = page.waitForResponse((response) => response.url().endsWith("/me/starred-boards/order") && response.request().method() === "PUT");
  await page.mouse.up();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  return response.request().postDataJSON() as { boardIds: string[] };
}

/**
 * Covers what only a real browser and the real cross-process fanout can: the header star and the
 * sidebar section staying in step, a star made in another session (here the API, through the user
 * room) arriving without a reload, a sidebar drag persisting, and unstarring from the context menu.
 */
test("starred boards: star from the header, live sync, reorder by drag and unstar from the sidebar", async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const name = uniqueName("Starred boards");
  const created = await api.post("/api/workspaces", { data: {
    name, initialBoard: { name: "Roadmap" }, listNames: ["To do", "Done"], customFields: [],
  } });
  expect(created.ok(), await created.text()).toBe(true);
  const workspace = await created.json() as { id: string; initialBoard: { id: string } };
  const ids: Record<string, string> = { Roadmap: workspace.initialBoard.id };
  try {
    for (const boardName of ["Launch", "Support"]) {
      const response = await api.post(`/api/workspaces/${workspace.id}/boards`, { data: { name: boardName } });
      expect(response.ok(), await response.text()).toBe(true);
      ids[boardName] = (await response.json() as { id: string }).id;
    }
    await signIn(page, "amelia");
    await page.goto(`/b/${ids.Roadmap}`);
    const starred = page.locator(".starred-board-list .nav-label");
    // Nothing starred yet: the section is absent rather than an empty heading.
    await expect(page.locator(".starred-section-label")).toHaveCount(0);

    const starButton = page.getByRole("button", { name: "Star board" });
    await starButton.click();
    await expect(page.getByRole("button", { name: "Unstar board" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".starred-section-label")).toHaveText("Starred");
    await expect(starred).toHaveText(["Roadmap"]);

    // Another session stars a board; this one hears it through the user room, without a reload.
    expect((await api.put(`/api/boards/${ids.Launch}/star`, { data: {} })).ok()).toBe(true);
    await expect(starred).toHaveText(["Roadmap", "Launch"]);

    const row = (boardName: string) => page.locator(".starred-board-link").filter({ has: page.getByText(boardName, { exact: true }) });
    expect(await dragAbove(page, row("Launch"), row("Roadmap"))).toEqual({ boardIds: [ids.Launch, ids.Roadmap] });
    await expect(starred).toHaveText(["Launch", "Roadmap"]);
    await page.reload();
    await expect(starred).toHaveText(["Launch", "Roadmap"]);
    await page.screenshot({ path: testInfo.outputPath("starred-boards-desktop.png"), animations: "disabled" });

    // Collapsed, the rail lists the starred boards first and only once: the workspace's own tiles
    // below leave them out. "[" toggles the sidebar both ways, so the second press restores it.
    await page.keyboard.press("[");
    await expect(page.locator("aside.sidebar")).toHaveClass(/collapsed/);
    await expect(starred).toHaveText(["Launch", "Roadmap"]);
    const railTile = (boardName: string) => page.locator(`aside.sidebar .ws-group a.board-link[href="/b/${ids[boardName]}"]`);
    await expect(railTile("Support")).toHaveCount(1);
    await expect(railTile("Launch")).toHaveCount(0);
    await expect(railTile("Roadmap")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("starred-boards-rail.png"), animations: "disabled" });
    await page.keyboard.press("[");
    await expect(page.locator("aside.sidebar")).not.toHaveClass(/collapsed/);

    // The context menu offers the opposite action, and unstarring updates the header star live.
    await row("Roadmap").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unstar" }).click();
    await expect(starred).toHaveText(["Launch"]);
    await expect(page.getByRole("button", { name: "Star board" })).toHaveAttribute("aria-pressed", "false");

    // Phones fold the star into the "Board view ▾" menu under the title, beside overview and watch,
    // so the title keeps its width.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Star board" })).toHaveCount(0);
    await page.getByRole("button", { name: "Board view", exact: true }).click();
    await page.getByRole("menuitem", { name: "Star board" }).click();
    await expect(starred).toHaveText(["Launch", "Roadmap"]);
    await page.getByRole("button", { name: "Board view", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Unstar board" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: testInfo.outputPath("starred-boards-phone.png"), animations: "disabled" });
  } finally {
    for (const boardId of Object.values(ids)) await api.delete(`/api/boards/${boardId}/star`);
    expect((await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: name } })).ok()).toBe(true);
  }
});
