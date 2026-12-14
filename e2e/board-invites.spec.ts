import type { BrowserContext } from "@playwright/test";
import { contextDefaults, TEST_PASSWORD, userDomain } from "./support/env";
import { expect, test } from "./support/fixtures";
import { expectBoardLoaded, openBoard, skipOnboardingInvite, skipWelcome } from "./support/ui";

// A brand-new owner opening their board's members menu has nobody in the organisation to add. The
// menu must offer the next step instead of a dead end: an invite link that grants this board, which
// a newcomer can follow straight onto it.

function emailFor(name: string) {
  return `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}@${userDomain}`;
}

test("a board-only owner invites someone by link from the board members menu", async ({ page, browser, runtimeGuard, signUp, uniqueName }, testInfo) => {
  const boardName = uniqueName("E2E link board");
  await signUp(page, uniqueName("E2E link owner"));
  await page.locator(".ob-kind-option").filter({ hasText: "Create a board" }).click();
  await page.getByPlaceholder("e.g. Product launch").fill(boardName);
  await page.locator(".ob-footer").getByRole("button", { name: "Create board" }).click();
  await skipOnboardingInvite(page);
  await expect(page).toHaveURL(/\/b\/[^/]+$/);
  await expectBoardLoaded(page, boardName);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: contextDefaults.baseURL });

  const menu = page.locator("k-board-members-menu");
  const invite = menu.locator(".bmp-invite");

  await page.locator(".board-members-trigger").click();
  // The invite action defaults to Editor.
  await expect(invite.getByRole("combobox", { name: "Role for people who join with the link" })).toHaveValue("editor");
  await invite.getByRole("button", { name: "Invite by link" }).click();

  const linkField = invite.getByRole("textbox", { name: "Invite link" });
  await expect(linkField).toHaveValue(/\/signup\?invite=/);
  const inviteUrl = await linkField.inputValue();
  await expect(invite).toContainText("Anyone with this link can join this board as an editor. It expires on");
  await expect(invite.getByRole("button", { name: "Copy invite link" })).toContainText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(inviteUrl);
  // The live link is listed with the board's pending invites, so it can be found and withdrawn later.
  await expect(menu.locator(".bmp-invites")).toContainText("Invite link");
  await menu.screenshot({ path: testInfo.outputPath("members-invite-link-desktop.png") });


  const contexts: BrowserContext[] = [];
  try {
    const newcomerContext = await browser.newContext(contextDefaults);
    contexts.push(newcomerContext);
    runtimeGuard.watchContext(newcomerContext, "newcomer");
    const newcomer = await newcomerContext.newPage();
    const newcomerName = uniqueName("E2E link newcomer");
    await newcomer.goto(new URL(inviteUrl).pathname + new URL(inviteUrl).search);
    await expect(newcomer.locator(".invite-banner")).toContainText("You've been invited to join");
    await newcomer.locator("#dn").fill(newcomerName);
    await newcomer.locator("#email").fill(emailFor(newcomerName));
    await newcomer.locator("#password").fill(TEST_PASSWORD);
    await newcomer.locator("form").getByRole("button", { name: "Continue" }).click();

    await skipWelcome(newcomer);
    await expect(newcomer.locator("k-app-shell")).toBeVisible();
    await expect(newcomer).not.toHaveURL(/\/onboarding/);
    await openBoard(newcomer, boardName);
    await newcomer.screenshot({ path: testInfo.outputPath("newcomer-board.png") });

    // The owner's open menu picks the newcomer up live, as an editor.
    await expect(menu).toContainText(newcomerName);
    await menu.screenshot({ path: testInfo.outputPath("owner-roster-desktop.png") });
  } finally {
    for (const context of contexts) await context.close();
  }
});

// An account that started with "Create a board" has a standalone board and no workspace. Its owner
// must still be able to invite someone, and the invite must carry board access: workspace
// membership alone opens no board, so an invite without it lands the person on an empty Home.



test("a standalone-board owner invites someone onto that board and the newcomer lands with it", async ({ page, browser, runtimeGuard, signUp, uniqueName }, testInfo) => {
  const boardName = uniqueName("E2E invited board");
  await signUp(page, uniqueName("E2E board owner"));
  await page.locator(".ob-kind-option").filter({ hasText: "Create a board" }).click();
  await page.getByPlaceholder("e.g. Product launch").fill(boardName);
  await page.locator(".ob-footer").getByRole("button", { name: "Create board" }).click();
  await skipOnboardingInvite(page);
  await expect(page).toHaveURL(/\/b\/[^/]+$/);
  await expectBoardLoaded(page, boardName);

  await page.goto("/settings/users");
  const form = page.locator("form.invite-form");
  // No workspace to pick, and the only board is the default.
  await expect(form.getByText("Workspace access")).toHaveCount(0);
  await expect(form.getByText("Board access")).toBeVisible();
  const boardRow = form.locator(".ws-grant-row").filter({ hasText: boardName });
  await expect(boardRow.getByRole("checkbox")).toBeChecked();
  await expect(boardRow.getByRole("combobox")).toHaveValue("editor");
  await form.screenshot({ path: testInfo.outputPath("invite-form-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await form.screenshot({ path: testInfo.outputPath("invite-form-phone.png") });
  await page.setViewportSize(contextDefaults.viewport);

  await form.getByRole("button", { name: "Create invite" }).click();
  const inviteUrl = (await page.locator(".invite-url-text").innerText()).trim();
  expect(inviteUrl).toContain("/signup?invite=");
  await expect(page.locator(".invite-row").filter({ hasText: boardName })).toBeVisible();

  // Watch the owner's open roster: the grant fans out as an ordinary board member add.
  await openBoard(page, boardName);
  await page.locator(".board-members-trigger").click();

  const contexts: BrowserContext[] = [];
  try {
    const newcomerContext = await browser.newContext(contextDefaults);
    contexts.push(newcomerContext);
    runtimeGuard.watchContext(newcomerContext, "newcomer");
    const newcomer = await newcomerContext.newPage();
    const newcomerName = uniqueName("E2E invited newcomer");
    await newcomer.goto(new URL(inviteUrl).pathname + new URL(inviteUrl).search);
    await expect(newcomer.locator(".invite-banner")).toContainText("You've been invited to join");
    await newcomer.locator("#dn").fill(newcomerName);
    await newcomer.locator("#email").fill(emailFor(newcomerName));
    await newcomer.locator("#password").fill(TEST_PASSWORD);
    await newcomer.locator("form").getByRole("button", { name: "Continue" }).click();

    // A member lands on Home, never onboarding, and the granted board is in their navigation.
    await skipWelcome(newcomer);
    await expect(newcomer.locator("k-app-shell")).toBeVisible();
    await expect(newcomer).not.toHaveURL(/\/onboarding/);
    await openBoard(newcomer, boardName);
    await newcomer.screenshot({ path: testInfo.outputPath("newcomer-board.png") });

    await expect(page.locator("k-board-members-menu")).toContainText(newcomerName);
    await page.screenshot({ path: testInfo.outputPath("owner-roster.png") });
  } finally {
    for (const context of contexts) await context.close();
  }
});
