import { TEST_PASSWORD } from "./support/env";
import { expect, test } from "./support/fixtures";
import { cardTile, createCard, expectBoardLoaded, signUp, skipOnboardingInvite } from "./support/ui";

// Exercise the checklist from a real signup, including its initial onboarding state.
test("the getting started checklist ticks steps from real work and keeps hide and remove on the account", async ({ page, uniqueName }) => {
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
  await expect(setupRing).toHaveCount(0);
  await page.goto("/");
  await expect(card).toHaveCount(0);
  await expect(setupRing).toHaveCount(0);
  await accountMenu.click();
  await expect(ring).toBeVisible();

  // The × in the menu removes it for good: neither home nor the menu shows it again.
  await page.getByRole("menuitem", { name: "Remove getting started" }).click();
  await page.reload();
  await expect(page.getByRole("group", { name: "Filter your week" })).toBeVisible();
  await expect(page.locator("k-getting-started .getting-started")).toHaveCount(0);
  await accountMenu.click();
  await expect(page.getByRole("menuitem", { name: "Profile settings" })).toBeVisible();
  await expect(ring).toHaveCount(0);
});
