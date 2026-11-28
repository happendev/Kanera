import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";

type SavedPage = { id: string; title: string; content: string };

async function savedPages(api: APIRequestContext): Promise<SavedPage[]> {
  const response = await api.get("/api/scratchpad/notes");
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as SavedPage[];
}

async function openScratchpad(page: Page) {
  await page.getByRole("button", { name: "Scratchpad", exact: true }).click();
  return page.getByRole("complementary", { name: "Scratchpad", exact: true });
}

async function shoot(page: Page, path: (name: string) => string, name: string) {
  await page.screenshot({ path: path(`${name}-desktop.png`), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path(`${name}-phone.png`), animations: "disabled" });
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("typing into an empty scratchpad keeps every keystroke and names the page after its first line", async ({ page, signIn, apiAs }, info) => {
  const api = await apiAs("amelia");
  await signIn(page, "amelia");
  const panel = await openScratchpad(page);

  // The empty state is a button while the first page is created. Real keydowns, typed at once: any
  // letter that escaped to the page would be lost and could fire a single-key shortcut (u, n, …).
  await panel.getByRole("button", { name: /Start typing/ }).click();
  await page.keyboard.type("Ask Sam about the release next week");

  const editor = panel.locator(".ProseMirror");
  await expect(editor).toHaveText("Ask Sam about the release next week");
  await expect(editor).toBeFocused();
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Ask Sam about the release next week");
  await expect.poll(async () => (await savedPages(api)).map(({ title, content }) => ({ title, content }))).toEqual([
    { title: "Ask Sam about the release next week", content: "Ask Sam about the release next week" },
  ]);
  await expect(page.getByRole("dialog", { name: "Notifications", exact: true })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Up next", exact: true })).toHaveCount(0);

  // A second page opens straight into its editor rather than a name field.
  await panel.getByRole("button", { name: "New page", exact: true }).click();
  await expect(editor).toBeFocused();
  await expect(panel.locator(".page-rename")).toHaveCount(0);
  await shoot(page, (name) => info.outputPath(name), "scratchpad-first-line-title");
});

test("search over the page list finds a page by its text and shows the matching line", async ({ page, signIn, apiAs }) => {
  const api = await apiAs("amelia");
  for (let index = 1; index <= 6; index += 1) {
    const content = index === 4 ? "Groceries\n\n- [ ] oat milk\n- [ ] coffee beans" : `Page ${index} body`;
    const created = await api.post("/api/scratchpad/notes", { data: { title: `Page ${index}`, content } });
    expect(created.ok(), await created.text()).toBe(true);
  }
  await signIn(page, "amelia");
  const panel = await openScratchpad(page);
  await panel.getByRole("button", { name: /Page 1/ }).click();
  await page.getByRole("searchbox").fill("coffee");

  const list = page.getByRole("dialog", { name: "Scratchpad pages", exact: true });
  // Page rows only; the list's own "New page" item is always there.
  const rows = list.getByRole("menuitem").filter({ hasNotText: "New page" });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Page 4");
  await expect(rows).toContainText("coffee beans");
});

test("the command palette captures its query to the scratchpad Inbox, live in an open panel", async ({ page, signIn, apiAs }, info) => {
  const api = await apiAs("amelia");
  await signIn(page, "amelia");
  const panel = await openScratchpad(page);

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search", exact: true });
  await search.getByRole("combobox", { name: "Search", exact: true }).fill("renew the domain");
  const capture = search.getByRole("option", { name: /Add to scratchpad/ });
  await expect(capture).toBeVisible();
  await capture.click();

  await expect(page.getByText("Added to your scratchpad Inbox.")).toBeVisible();
  // Arrives through realtime, without reopening the panel.
  await expect(panel.locator(".ProseMirror")).toContainText("renew the domain");
  await expect.poll(async () => (await savedPages(api)).map(({ title, content }) => ({ title, content }))).toEqual([
    { title: "Inbox", content: "- [ ] renew the domain" },
  ]);
  await shoot(page, (name) => info.outputPath(name), "scratchpad-palette-capture");
});

test("a scratchpad line becomes a new card's title, on the board and from elsewhere", async ({ page, signIn, apiAs, testWorkspace }, info) => {
  const api = await apiAs("amelia");
  const created = await api.post("/api/scratchpad/notes", { data: { title: "Plans", content: "Plans\n\nShip the release notes" } });
  expect(created.ok(), await created.text()).toBe(true);
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  const panel = await openScratchpad(page);

  await panel.locator(".ProseMirror p", { hasText: "Ship the release notes" }).click();
  await panel.getByRole("button", { name: "Scratchpad options", exact: true }).click();
  await page.getByRole("menuitem", { name: "Create card from this line" }).click();
  const title = page.getByPlaceholder("What needs doing?");
  await expect(title).toHaveValue("Ship the release notes");
  await shoot(page, (name) => info.outputPath(name), "scratchpad-line-to-card");
  await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
  await expect(title).toHaveCount(0);

  // Off a board, the composer opens on the most recent board, still carrying the line.
  await page.goto("/");
  await panel.locator(".ProseMirror p", { hasText: "Ship the release notes" }).click();
  await panel.getByRole("button", { name: "Scratchpad options", exact: true }).click();
  await page.getByRole("menuitem", { name: "Create card from this line" }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${testWorkspace.boardId}$`));
  await expect(title).toHaveValue("Ship the release notes");
});
