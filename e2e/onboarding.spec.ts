import type { Browser, BrowserContext, Page } from "@playwright/test";
import { contextDefaults, TEST_PASSWORD, userDomain, webOrigin } from "./support/env";
import { expect, test } from "./support/fixtures";
import { cardTile, expectBoardLoaded, openBoard, scrollBoardToEnd, createCard, skipOnboardingInvite, skipWelcome } from "./support/ui";

// The Development Team template's example cards, seeded onto every board created from it.
const DEVELOPMENT_EXAMPLE_CARDS = [
  "Plan the next release",
  "Set up the project repository",
  "Fix the login error on Safari",
  "Add CSV export to reports",
];

async function expectExampleCards(page: Page) {
  for (const title of DEVELOPMENT_EXAMPLE_CARDS) await expect(cardTile(page, title)).toHaveCount(1);
}

/** Creates the closing step's invite link and returns it. */
async function createOnboardingInviteLink(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Create invite link" }).click();
  const inviteUrl = await page.locator(".ob-invite-url").inputValue();
  expect(inviteUrl).toContain("/signup?invite=");
  return inviteUrl;
}

async function openInviteAsNewcomer(
  browser: Browser,
  runtimeGuard: { watchContext(context: BrowserContext, label: string): void },
  inviteUrl: string,
) {
  const context = await browser.newContext(contextDefaults);
  runtimeGuard.watchContext(context, "newcomer");
  const newcomer = await context.newPage();
  const url = new URL(inviteUrl);
  await newcomer.goto(url.pathname + url.search);
  return { context, newcomer };
}

test("signup creates a workspace whose lists and fields belong to a second board", async ({ page, browser, runtimeGuard, signUp, uniqueName }, testInfo) => {
  const workspaceName = uniqueName("E2E Workspace");
  const listName = uniqueName("E2E List");
  const fieldName = uniqueName("E2E Field");
  const secondBoard = uniqueName("E2E Second Board");

  await signUp(page, uniqueName("E2E workspace signup"));
  await page.locator(".ob-kind-option").filter({ hasText: "Create a workspace" }).click();
  await page.getByRole("button", { name: "Set up workspace" }).last().click();
  await page.locator(".ob-template-option").filter({ hasText: "Development Team" }).click();
  // The template grid is several screens tall on a phone; Continue stays pinned in view.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".ob-footer").getByRole("button", { name: "Continue" })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("workspace-template-step-phone.png"), animations: "disabled" });
  await page.setViewportSize(contextDefaults.viewport);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator('input[name="name"]').fill(workspaceName);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.screenshot({ path: test.info().outputPath("template-list-colors-desktop.png"), fullPage: true });
  const desktopViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: test.info().outputPath("template-list-colors-phone.png"), fullPage: true });
  await page.setViewportSize(desktopViewport);
  await page.getByPlaceholder("New list name").fill(listName);
  await page.getByRole("button", { name: "Add list" }).click();
  // The Development Team template marks "In Progress" as active work; a custom list can opt in too.
  await expect(page.getByRole("button", { name: "Unmark In Progress as in progress", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Mark Backlog as in progress", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: `Mark ${listName} as in progress`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Unmark ${listName} as in progress`, exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByPlaceholder("Field name").fill(fieldName);
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  // Setup closes on the invite step. Its link grants the new workspace and its board.
  await expect(page.getByRole("heading", { name: "Who works on this with you?" })).toBeVisible();
  const inviteUrl = await createOnboardingInviteLink(page);
  await page.screenshot({ path: testInfo.outputPath("workspace-invite-step-desktop.png"), fullPage: true });
  await page.locator(".ob-footer").getByRole("button", { name: "Go to board" }).click();
  await expectBoardLoaded(page, "Engineering");
  await expectExampleCards(page);
  await expect(page.locator("k-app-shell")).toBeVisible();
  await expect(page).not.toHaveURL(/\/onboarding/);

  const firstBoard = page.locator("a.board-link").filter({ hasText: "Engineering" }).first();
  await expect(firstBoard).toBeVisible();
  await firstBoard.click();
  await expectBoardLoaded(page, "Engineering");
  await scrollBoardToEnd(page);
  await expect(page.locator("k-list").filter({ hasText: listName })).toHaveCount(1);
  // Both flags reached the created workspace: the list headers wear the in-progress marker.
  await expect(page.locator("k-list").filter({ hasText: listName }).locator(".list-in-progress")).toHaveCount(1);
  await expect(page.locator("k-list").filter({ has: page.locator(".list-header h3", { hasText: /^\s*\d*\s*In Progress/ }) }).locator(".list-in-progress")).toHaveCount(1);
  await expect(page.locator("k-list").filter({ has: page.locator(".list-header h3", { hasText: "Backlog" }) }).locator(".list-in-progress")).toHaveCount(0);
  const settingsHref = await page.locator("a.ws-settings").filter({ visible: true }).first().getAttribute("href");
  expect(settingsHref).toMatch(/^\/w\/[^/]+\/settings$/);
  await page.goto(`${settingsHref}/boards`);
  await page.getByPlaceholder("Board name").fill(secondBoard);
  await page.getByRole("button", { name: "Add board" }).click();
  const secondLink = page.locator("a.board-link").filter({ hasText: secondBoard }).first();
  await expect(secondLink).toBeVisible();
  await secondLink.click();
  await expectBoardLoaded(page, secondBoard);
  await scrollBoardToEnd(page);
  // Lists and custom fields are workspace-scoped: a board created later inherits both.
  await expect(page.locator("k-list").filter({ hasText: listName })).toHaveCount(1);
  await page.getByRole("button", { name: "Table view" }).click();
  await expect(page.locator("k-board-table-view")).toContainText(fieldName);
  await page.reload();
  await expect(page.locator("k-board-table-view")).toContainText(fieldName);
  await page.goto("/");
  await expect(page).toHaveURL(`${webOrigin}/`);
  await expect(page.locator("k-app-shell")).toBeVisible();

  // Workspace membership alone opens no board, so someone joining through the onboarding link must
  // also be able to open the workspace's board.
  const { context, newcomer } = await openInviteAsNewcomer(browser, runtimeGuard, inviteUrl);
  try {
    const newcomerName = uniqueName("E2E onboarding invitee");
    await newcomer.locator("#dn").fill(newcomerName);
    await newcomer.locator("#email").fill(`${newcomerName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}@${userDomain}`);
    await newcomer.locator("#password").fill(TEST_PASSWORD);
    await newcomer.locator("form").getByRole("button", { name: "Continue" }).click();
    await skipWelcome(newcomer);
    await expect(newcomer.locator("k-app-shell")).toBeVisible();
    await expect(newcomer).not.toHaveURL(/\/onboarding/);
    await openBoard(newcomer, "Engineering");
    await expectBoardLoaded(newcomer, "Engineering");
    await expectExampleCards(newcomer);
  } finally {
    await context.close();
  }
});

test("signup can start with a standalone board without completing workspace onboarding", async ({ page, browser, runtimeGuard, signUp, uniqueName }, testInfo) => {
  const boardName = uniqueName("E2E Solo");
  const orgName = uniqueName("E2E Studio");
  await signUp(page, uniqueName("E2E standalone signup"));
  await page.locator(".ob-kind-option").filter({ hasText: "Create a board" }).click();
  await page.getByPlaceholder("e.g. Product launch").fill(boardName);
  const desktopViewport = page.viewportSize()!;
  const createBoard = page.locator(".ob-footer").getByRole("button", { name: "Create board" });
  // On a phone the twelve templates fill several screens; the footer stays pinned in view.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(createBoard).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("board-step-phone.png"), animations: "disabled" });
  await page.setViewportSize(desktopViewport);
  await page.screenshot({ path: testInfo.outputPath("board-step-desktop.png") });
  await createBoard.click();

  // The closing step: the organisation is still named by signup's placeholder until the owner renames it.
  await expect(page.getByRole("heading", { name: "Who works on this with you?" })).toBeVisible();
  const orgNameInput = page.getByLabel("Organisation name");
  await expect(orgNameInput).toHaveValue("Private");
  await orgNameInput.fill(orgName);
  const inviteUrl = await createOnboardingInviteLink(page);
  await page.screenshot({ path: testInfo.outputPath("invite-step-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".ob-footer").getByRole("button", { name: "Go to board" })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("invite-step-phone.png"), fullPage: true });
  await page.setViewportSize(desktopViewport);
  await page.locator(".ob-footer").getByRole("button", { name: "Go to board" }).click();
  await expect(page).toHaveURL(/\/b\/[^/]+$/);
  await expectBoardLoaded(page, boardName);
  await expectExampleCards(page);
  await page.screenshot({ path: testInfo.outputPath("board-with-example-cards-desktop.png") });

  // The rename was saved, so the invite names the organisation rather than the placeholder.
  const { context, newcomer } = await openInviteAsNewcomer(browser, runtimeGuard, inviteUrl);
  try {
    await expect(newcomer.locator(".invite-banner")).toContainText(`You've been invited to join ${orgName}`);
  } finally {
    await context.close();
  }
  await page.reload();
  await expectBoardLoaded(page, boardName);
  await page.goto("/onboarding");
  // A standalone board remains independent: it does not turn hasWorkspace on.
  await expect(page.getByRole("heading", { name: "How do you want to start?" })).toBeVisible();
});

// The welcome plays once per account: over onboarding at first sign-in, never again after it is
// dismissed, on any device.
test("a new account's first sign-in plays the welcome once and remembers it on the account", async ({ page, browser, runtimeGuard, signUp, uniqueName }, testInfo) => {
  // The greeting uses the first word of the display name.
  const email = await signUp(page, uniqueName("Robin E2E welcome"), { keepWelcome: true });
  const welcome = page.locator("k-welcome-scene");
  const dialog = welcome.getByRole("dialog", { name: "Welcome to Kanera, Robin" });
  await expect(dialog).toBeVisible();
  // Onboarding is already underneath, waiting.
  await expect(page.getByRole("heading", { name: "How do you want to start?" })).toBeAttached();
  await expect(welcome.getByRole("button", { name: "Get started" })).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("welcome-opening.png") });

  // Play to the end: Skip gives way to Get started, which takes focus from it.
  await welcome.getByRole("button", { name: "Skip intro" }).focus();
  await page.evaluate(() => {
    for (const animation of document.querySelector("k-welcome-scene")!.getAnimations({ subtree: true })) animation.finish();
  });
  const getStarted = welcome.getByRole("button", { name: "Get started" });
  await expect(getStarted).toBeVisible();
  await expect(getStarted).toBeFocused();
  await expect(welcome.getByRole("button", { name: "Skip intro" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("welcome-finished-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath("welcome-finished-phone.png") });
  await page.setViewportSize(contextDefaults.viewport);

  // Replay re-renders the scene under the focused button; focus moves to Skip, not out of the dialog.
  await welcome.getByRole("button", { name: "Replay" }).click();
  await expect(welcome.getByRole("button", { name: "Skip intro" })).toBeFocused();
  await page.evaluate(() => {
    for (const animation of document.querySelector("k-welcome-scene")!.getAnimations({ subtree: true })) animation.finish();
  });
  await expect(getStarted).toBeVisible();

  await getStarted.click();
  await expect(welcome).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "How do you want to start?" })).toBeVisible();

  // Recorded on the account: not on reload, and not in a fresh browser either.
  await page.reload();
  await expect(page.getByRole("heading", { name: "How do you want to start?" })).toBeVisible();
  await expect(welcome).toHaveCount(0);
  const context = await browser.newContext(contextDefaults);
  runtimeGuard.watchContext(context, "second-device");
  try {
    const second = await context.newPage();
    await second.goto("/login");
    await second.locator("#email").fill(email);
    await second.locator("#password").fill(TEST_PASSWORD);
    await second.locator("form").getByRole("button", { name: "Sign in" }).click();
    await expect(second.getByRole("heading", { name: "How do you want to start?" })).toBeVisible();
    await expect(second.locator("k-welcome-scene")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

// Reduced motion opens on the last frame. The faded-out intro line and captions rest over Get
// started there, and once took every click meant for it, leaving the person stuck.
test("with reduced motion the welcome opens on Get started and a click closes it", async ({ page, signUp, uniqueName }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signUp(page, uniqueName("Ival E2E welcome"), { keepWelcome: true });
  const welcome = page.locator("k-welcome-scene");
  await expect(welcome.getByRole("dialog", { name: "Welcome to Kanera, Ival" })).toBeVisible();
  await expect(welcome.getByRole("button", { name: "Skip intro" })).toHaveCount(0);
  await expect(welcome.getByRole("button", { name: "Replay" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("welcome-reduced-motion.png") });
  // Turning reduced motion off mid-scene restarts the animations, which hide Get started until the
  // end, so Skip must come back; turning it on again jumps to the last frame.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(welcome.getByRole("button", { name: "Skip intro" })).toBeVisible();
  await expect(welcome.getByRole("button", { name: "Get started" })).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(welcome.getByRole("button", { name: "Skip intro" })).toHaveCount(0);
  // A real pointer click: Playwright refuses it if anything else would receive it.
  await welcome.getByRole("button", { name: "Get started" }).click();
  await expect(welcome).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "How do you want to start?" })).toBeVisible();
});

// Exercise the checklist from a real signup, including its initial onboarding state.
test("the getting started checklist ticks steps from real work and keeps hide and remove on the account", async ({ page, signUp, uniqueName }) => {
  const boardName = uniqueName("E2E Checklist board");
  const email = await signUp(page, uniqueName("E2E checklist signup"));
  await page.locator(".ob-kind-option").filter({ hasText: "Create a board" }).click();
  await page.getByPlaceholder("e.g. Product launch").fill(boardName);
  await page.locator(".ob-footer").getByRole("button", { name: "Create board" }).click();
  await skipOnboardingInvite(page);
  await expectBoardLoaded(page, boardName);

  await page.goto("/");
  const card = page.locator("k-getting-started .getting-started");
  const step = (title: string) => card.locator(".gs-step").filter({ has: page.locator(".gs-label", { hasText: title }) });
  await expect(card.getByRole("heading", { name: "Getting started" })).toBeVisible();
  // Template starter cards do not count as the user's first card: nothing is done yet.
  await expect(card.locator(".gs-step.is-done")).toHaveCount(0);

  // Steps done on the board itself tick when the user comes back home.
  await card.getByRole("link", { name: "Open a board" }).click();
  await expectBoardLoaded(page, boardName);
  const firstCard = uniqueName("E2E first card");
  await createCard(page, firstCard);
  // Quick edit leaves no row behind, so the web stamps it when the panel opens from a right-click.
  await cardTile(page, firstCard).click({ button: "right" });
  await page.locator("k-card-actions-menu").getByRole("button", { name: /Quick edit/ }).click();
  await expect(page.locator("k-card-quick-edit")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/");
  await expect(step("Create your first card")).toHaveClass(/is-done/);
  await expect(step("Quick edit a card")).toHaveClass(/is-done/);

  // A step done somewhere else (the API here, as another tab or the CLI would) ticks when the user
  // comes back to the tab, with nothing marked by hand.
  const login = await page.request.post("/api/auth/login", { data: { email, password: TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const { accessToken } = (await login.json()) as { accessToken: string };
  const invite = await page.request.post("/api/clients/me/invites", {
    headers: { authorization: `Bearer ${accessToken}` },
    data: { orgRole: "member", workspaces: [] },
  });
  expect(invite.status(), await invite.text()).toBe(201);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(step("Invite your team")).toHaveClass(/is-done/);
  await expect(card.locator(".gs-count")).toHaveText(/^3\//);

  // The setup ring beside the greeting folds the checklist away and opens it again, and the choice
  // sticks on this device across a reload.
  const setupRing = page.locator("k-getting-started-ring").getByRole("button", { name: /^Getting started, 3 of \d+ steps done/ });
  await expect(setupRing).toHaveAttribute("aria-expanded", "true");
  await setupRing.click();
  await expect(card).toHaveCount(0);
  await expect(setupRing).toHaveAttribute("aria-expanded", "false");
  await expect(setupRing).toContainText(/Setup 3 of \d+/);
  await page.reload();
  await expect(card).toHaveCount(0);
  await setupRing.click();
  await expect(card.getByRole("heading", { name: "Getting started" })).toBeVisible();

  // The account menu carries the checklist's progress while it has steps left.
  const accountMenu = page.locator(".user-trigger");
  const ring = page.getByRole("menuitem", { name: /^Getting started/ });
  await accountMenu.click();
  await expect(ring).toBeVisible();
  await page.keyboard.press("Escape");

  // Hiding on home is stored on the account, so it stays hidden after a reload while the menu keeps it.
  await card.getByRole("button", { name: "Hide getting started" }).click();
  await expect(card).toHaveCount(0);
  await page.goto("/");
  await expect(card).toHaveCount(0);
  await expect(setupRing).toHaveCount(0);
  await accountMenu.click();
  await expect(ring).toBeVisible();

  // The × in the menu removes it for good: neither home nor the menu shows it again.
  await page.getByRole("menuitem", { name: "Remove getting started" }).click();
  await page.reload();
  await expect(page.getByRole("group", { name: "Filter your week" })).toBeVisible();
  await expect(setupRing).toHaveCount(0);
  await expect(page.locator("k-getting-started .getting-started")).toHaveCount(0);
  await accountMenu.click();
  await expect(page.getByRole("menuitem", { name: "Profile settings" })).toBeVisible();
  await expect(ring).toHaveCount(0);
});
