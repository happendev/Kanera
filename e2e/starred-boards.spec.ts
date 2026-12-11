import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";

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
