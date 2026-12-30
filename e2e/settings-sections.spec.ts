import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { json } from "./support/helpers";

// The sections of the selected settings page, listed in the navigation of both settings areas. The
// list is read from the headings the page rendered, so each check compares it with those headings.

const list = (page: Page) => page.getByRole("list", { name: "On this page" });
const sectionNames = (page: Page) => list(page).getByRole("button");

/** Jumping scrolls to the heading and moves focus to it. */
async function expectLandedOn(page: Page, name: string) {
  const heading = page.getByRole("heading", { name, exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
}

async function expectAtTop(page: Page) {
  await expect.poll(() => page.locator(".shell-main").evaluate((el) => el.scrollTop)).toBe(0);
}

test("workspace settings list the selected tab's sections and jump to them", async ({ page, signIn, testWorkspace }, testInfo) => {
  await page.setViewportSize({ width: 1360, height: 800 });
  await signIn(page, "amelia", `/w/${testWorkspace.id}/settings/general`);
  const nav = page.getByRole("navigation", { name: "Workspace settings sections" });
  await expect(nav.getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
  await expect(sectionNames(page)).toHaveText(["Card keys", "Inactive cards", "Planning features", "Time in progress", "Completed cards", "Notes", "Up next", "Board linking", "Danger zone"]);

  const target = page.getByRole("heading", { name: "Completed cards", exact: true });
  await expect(target).not.toBeInViewport();
  await sectionNames(page).filter({ hasText: "Completed cards" }).click();
  await expectLandedOn(page, "Completed cards");
  await page.screenshot({ path: testInfo.outputPath("workspace-sections-desktop.png") });

  // Another tab starts at its top, not where the jump left this one.
  // The list belongs to the selected tab only, and a tab without sections has none.
  await nav.getByRole("link", { name: "Boards" }).click();
  await expect(sectionNames(page)).toHaveText(["Boards", "Groups"]);
  await expectAtTop(page);
  await nav.getByRole("link", { name: "Lists", exact: true }).click();
  await expect(nav.getByRole("link", { name: "Lists", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(list(page)).toHaveCount(0);
});

test("standalone board and account settings list only the sections they show, as they appear", async ({ page, signIn, pageAs, apiAs, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const name = uniqueName("Sections board").slice(0, 35);
  const created = await json<{ initialBoard: { id: string } }>(await api.post("/api/workspaces", { data: { name, kind: "board", initialBoard: { name }, listNames: ["To do", "Done"], customFields: [] } }));
  await page.setViewportSize({ width: 1360, height: 800 });
  await signIn(page, "amelia", `/b/${created.initialBoard.id}/settings/general`);
  await expect(page.getByRole("navigation", { name: "Board settings sections" })).toBeVisible();
  await expect(sectionNames(page).first()).toHaveText("Board group");

  // By keyboard: Enter jumps, and Tab carries on inside the section.
  await page.goto("/settings/profile");
  const language = sectionNames(page).filter({ hasText: "Language" });
  await language.focus();
  await page.keyboard.press("Enter");
  await expectLandedOn(page, "Language");
  await page.keyboard.press("Tab");
  await expect(page.locator("k-language-menu").getByRole("button")).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("account-sections-desktop.png") });

  // Straight from a jump, while it may still be scrolling, to another long tab.
  await sectionNames(page).filter({ hasText: "Email" }).click();
  await expect(page.getByRole("heading", { name: "Email", exact: true })).toBeInViewport();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "General" }).click();
  await expect(sectionNames(page).first()).toHaveText("Organisation name and logo");
  await expectAtTop(page);
  await page.screenshot({ path: testInfo.outputPath("account-general-after-jump.png") });

  // A section that appears after the page loaded joins the list, without its count.
  await page.goto("/settings/users");
  await expect(sectionNames(page).filter({ hasText: "Invite people" })).toBeVisible();
  await expect(sectionNames(page).filter({ hasText: "Pending invites" })).toHaveCount(0);
  await page.locator("form.invite-form").getByRole("button", { name: "Create invite" }).click();
  await expect(sectionNames(page).filter({ hasText: "Pending invites" })).toHaveText("Pending invites");

  // Priya cannot delete the organisation or see its tabs; her own pages still list their sections.
  const priya = await pageAs("priya", { destination: "/settings/preferences" });
  await expect(sectionNames(priya)).toHaveText(["Card keys", "Scratchpad"]);
  await expect(priya.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Storage" })).toHaveCount(0);
});

test("on a phone the sections are a menu under the tab strip", async ({ page, signIn, testWorkspace }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "amelia", `/w/${testWorkspace.id}/settings/general`);
  const trigger = page.getByRole("button", { name: "On this page" });
  const menu = page.getByRole("menu", { name: "On this page" });
  await expect(list(page)).toHaveCount(0);

  await trigger.click();
  await expect(menu.getByRole("menuitem")).toHaveCount(9);
  await page.screenshot({ path: testInfo.outputPath("workspace-sections-phone.png") });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await menu.getByRole("menuitem", { name: "Completed cards" }).click();
  await expect(menu).toHaveCount(0);
  await expectLandedOn(page, "Completed cards");

  await page.goto("/settings/profile");
  await trigger.click();
  await menu.getByRole("menuitem", { name: "Appearance" }).click();
  await expectLandedOn(page, "Appearance");

  // Nothing to jump to, so no button takes up a row.
  await page.goto("/settings/board-templates");
  await expect(page.getByRole("heading", { name: "Board and workspace templates" })).toBeVisible();
  await expect(trigger).toHaveCount(0);
});
