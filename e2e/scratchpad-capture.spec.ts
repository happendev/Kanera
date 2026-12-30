import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";

type SavedPage = { id: string; title: string; content: string };

async function savedPages(api: APIRequestContext): Promise<SavedPage[]> {
  const response = await api.get("/api/scratchpad/notes");
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as SavedPage[];
}

async function openScratchpad(page: Page) {
  await page.getByRole("button", { name: "Scratchpad", exact: true }).click();
  return page.getByRole("dialog", { name: "Scratchpad", exact: true });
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

/** Freeze a drawer early in its slide and report whether it is painted over the sidebar. */
async function coversSidebarWhileOpening(drawer: Locator) {
  return drawer.evaluate((element: HTMLElement) => {
    element.style.animation = "none";
    void element.offsetWidth;
    element.style.animation = "";
    const slide = element.getAnimations()[0]!;
    slide.pause();
    slide.currentTime = 40;
    const box = element.getBoundingClientRect();
    const sidebar = document.querySelector(".sidebar")!.getBoundingClientRect();
    const overlaps = box.left < sidebar.right - 20;
    const covers = element.contains(document.elementFromPoint(sidebar.right - 10, 400));
    slide.finish();
    return { overlaps, covers };
  });
}

test("the scratchpad opens as a drawer beside the sidebar, one at a time with notifications", async ({ page, signIn, apiAs }, info) => {
  const api = await apiAs("amelia");
  const created = await api.post("/api/scratchpad/notes", { data: { title: "Drawer page" } });
  expect(created.ok(), await created.text()).toBe(true);
  await signIn(page, "amelia");
  const url = page.url();
  const trigger = page.getByRole("button", { name: "Scratchpad", exact: true });
  const notificationsTrigger = page.getByRole("button", { name: /^Notifications/ }).first();
  const notifications = page.getByRole("dialog", { name: "Notifications", exact: true });
  const main = page.locator(".shell-main");
  const pageBox = await main.boundingBox();

  await notificationsTrigger.click();
  await expect(notifications).toBeVisible();
  await expect.poll(async () => (await notifications.boundingBox())?.x).toBe(pageBox!.x);
  const drawerBox = await notifications.boundingBox();
  expect(await coversSidebarWhileOpening(notifications)).toEqual({ overlaps: true, covers: false });

  // Opens in the same place, replaces the other drawer, and leaves the page's width alone.
  const panel = await openScratchpad(page);
  await expect(notifications).toHaveCount(0);
  await expect(panel.locator(".ProseMirror")).toBeVisible();
  await expect.poll(() => panel.boundingBox()).toEqual(drawerBox);
  expect(await main.boundingBox()).toEqual(pageBox);
  // It emerges from behind the sidebar like the other drawers, rather than sweeping across it.
  expect(await coversSidebarWhileOpening(panel)).toEqual({ overlaps: true, covers: false });
  await shoot(page, (name) => info.outputPath(name), "scratchpad-drawer");

  await notificationsTrigger.click();
  await expect(panel).toHaveCount(0);
  await expect(notifications).toBeVisible();
  await trigger.click();
  await expect(notifications).toHaveCount(0);

  // The handle on the right edge widens it, and the width survives a reload; being open does not.
  await panel.getByRole("separator", { name: "Resize scratchpad" }).focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await panel.boundingBox())?.width).toBe(drawerBox!.width + 40);
  await page.reload();
  await expect(trigger).toBeVisible();
  await expect(panel).toHaveCount(0);
  await trigger.click();
  await expect.poll(async () => (await panel.boundingBox())?.width).toBe(drawerBox!.width + 40);

  // Escape closes an open menu first, then the drawer, and focus returns to the button.
  await panel.getByRole("button", { name: "Scratchpad options", exact: true }).click();
  await expect(page.getByRole("menu", { name: "Scratchpad options" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Scratchpad options" })).toHaveCount(0);
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // The shortcut toggles it; a click on the page and the back gesture close it without navigating.
  await page.keyboard.press(".");
  await expect(panel).toBeVisible();
  // Focus lands on Close mid-slide; a tooltip there would be left hanging over the sidebar.
  await expect(panel.getByRole("button", { name: "Close scratchpad", exact: true })).toBeFocused();
  await page.waitForTimeout(600); // Longer than the tooltip delay, or the check passes before one could show.
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.press(".");
  await expect(panel).toHaveCount(0);
  await trigger.click();
  await expect(panel).toBeVisible();
  await page.mouse.click(1300, 500);
  await expect(panel).toHaveCount(0);
  await trigger.click();
  await expect(panel).toBeVisible();
  await page.goBack();
  await expect(panel).toHaveCount(0);
  expect(page.url()).toBe(url);
});

test("the scratchpad pops out in one click and docks back into the drawer", async ({ page, signIn, apiAs }, info) => {
  const api = await apiAs("amelia");
  const created = await api.post("/api/scratchpad/notes", { data: { title: "Pop out" } });
  expect(created.ok(), await created.text()).toBe(true);
  await signIn(page, "amelia");
  const url = page.url();
  const panel = await openScratchpad(page);
  await panel.locator(".ProseMirror").fill("Written in the drawer");
  await shoot(page, (name) => info.outputPath(name), "scratchpad-pop-out-button");

  const popup = page.waitForEvent("popup");
  await panel.getByRole("button", { name: "Open in a new tab", exact: true }).click();
  const popped = await popup;
  await expect(popped).toHaveURL(/\/scratchpad$/);
  // Text typed just before popping out is flushed, not lost, and the page behind stays put.
  await expect(popped.locator(".ProseMirror")).toHaveText("Written in the drawer");
  await expect(panel).toHaveCount(0);
  expect(page.url()).toBe(url);

  await popped.getByRole("button", { name: "Scratchpad options", exact: true }).click();
  const closed = popped.waitForEvent("close");
  await popped.getByRole("menuitem", { name: "Dock back in the app" }).click();
  await closed;
  await expect(panel.locator(".ProseMirror")).toHaveText("Written in the drawer");
});

for (const from of ["the board", "another page"] as const) {
  test(`a scratchpad line opens the card composer from ${from}`, async ({ page, signIn, apiAs, testWorkspace }, info) => {
    const api = await apiAs("amelia");
    const created = await api.post("/api/scratchpad/notes", { data: { title: "Ideas" } });
    const note = await created.json() as { id: string };
    expect((await api.patch(`/api/scratchpad/notes/${note.id}`, { data: { content: "Order new badges" } })).ok()).toBe(true);
    await signIn(page, "amelia", from === "the board" ? `/b/${testWorkspace.boardId}` : "/");
    const panel = await openScratchpad(page);
    await panel.locator(".ProseMirror p").click();
    await panel.getByRole("button", { name: "Scratchpad options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Create card from this line" }).click();

    // The drawer has to be out of the way: its scrim and focus trap would sit over the composer.
    await expect(panel).toHaveCount(0);
    const title = page.getByRole("dialog").locator("input, textarea").first();
    await expect(title).toHaveValue("Order new badges");
    await expect(title).toBeFocused();
    await expect(page).toHaveURL(new RegExp(testWorkspace.boardId));
    await page.screenshot({ path: info.outputPath("scratchpad-line-composer.png"), animations: "disabled" });
  });
}
