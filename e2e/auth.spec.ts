import { TEST_PASSWORD, userDomain, users, webOrigin, contextDefaults } from "./support/env";
import { expect, test } from "./support/fixtures";
import type { BrowserContext, Page } from "@playwright/test";
import { totpCode } from "./support/totp";
import { expectBoardLoaded, skipOnboardingInvite, skipWelcome } from "./support/ui";

// The only spec that signs in through the form; every other spec uses the API sign-in fixture.
test("password sign-in survives reload through the refresh cookie and log out ends the session", async ({ page }) => {
  await page.goto("/login");
  await page.locator("#email").fill(users.amelia.email);
  await page.locator("#password").fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("k-app-shell")).toBeVisible();

  // The access token lives only in memory, so this reload is signed in only if the httpOnly
  // refresh cookie reached /api/auth/refresh through the same-origin path rewrite.
  await page.reload();
  await expect(page.locator("k-app-shell")).toBeVisible();
  await expect(page.getByRole("button", { name: users.amelia.name })).toBeVisible();

  await page.getByRole("button", { name: users.amelia.name }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.locator("k-app-shell")).toHaveCount(0);
});

test("a wrong password is rejected without creating a session", async ({ page }) => {
  await page.goto("/login");
  await page.locator("#email").fill(users.amelia.email);
  await page.locator("#password").fill(`${TEST_PASSWORD}-wrong`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".error-banner")).toContainText("Invalid credentials");
  await expect(page).toHaveURL(`${webOrigin}/login`);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
});

for (const reason of ["explicit", "rejected", "another tab"] as const) {
  test(`logout clears private browser data: ${reason}`, async ({ page, signIn }) => {
    await signIn(page, "amelia");
    await expect(page.locator("k-app-shell")).toBeVisible();
    await page.evaluate(async () => {
      localStorage.setItem("kanera:editor-drafts", JSON.stringify({ secret: "Private note" }));
      localStorage.setItem("kanera:card-composer-drafts", JSON.stringify({ secret: "Private card" }));
      localStorage.setItem("kanera:recent-boards:old-org", '["private-board"]');
      localStorage.setItem("kanera.view.filters:board:private-board", "private filter");
      sessionStorage.setItem("kanera.notes.selection:old-user:workspace:personal", "private-note");
      localStorage.setItem("unrelated-app", "preserved");
      localStorage.setItem("kanera-density", "compact");
      const cache = await caches.open("kanera-share-target-v1");
      await cache.put("/share-target-payload/private", new Response("Private share"));
      // Seed every actual store, including normalized note bodies and cache accounting.
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("kanera-offline");
        request.onerror = () => reject(request.error ?? new Error("Could not open offline database"));
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(Array.from(db.objectStoreNames), "readwrite");
          for (const name of Array.from(db.objectStoreNames)) tx.objectStore(name).put({ secret: "Private snapshot" }, "logout-test");
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error ?? new Error("Could not seed offline database"));
        };
      });
    });

    if (reason === "rejected") {
      await page.context().clearCookies();
      await page.reload();
    } else if (reason === "another tab") {
      const other = await page.context().newPage();
      await other.goto("/");
      await expect(other.locator("k-app-shell")).toBeVisible();
      await other.getByRole("button", { name: users.amelia.name }).click();
      await other.getByRole("menuitem", { name: "Log out" }).click();
      await expect(other).toHaveURL(/\/login/);
      await other.close();
    } else {
      await page.getByRole("button", { name: users.amelia.name }).click();
      await page.getByRole("menuitem", { name: "Log out" }).click();
    }
    await expect(page).toHaveURL(/\/login/);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("kanera:session-cleanup"))).toBe("done");
    expect(await page.evaluate(async () => ({
      privateKeys: [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((key) =>
        /drafts|recent-boards|kanera.view|notes.selection|offline-identity/.test(key)),
      share: (await caches.keys()).includes("kanera-share-target-v1"),
      unrelated: localStorage.getItem("unrelated-app"),
      density: localStorage.getItem("kanera-density"),
    }))).toEqual({ privateKeys: [], share: false, unrelated: "preserved", density: "compact" });
    expect(await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const request = indexedDB.open("kanera-offline");
      request.onerror = () => reject(request.error ?? new Error("Could not open offline database"));
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(Array.from(db.objectStoreNames));
        let count = 0;
        for (const name of Array.from(db.objectStoreNames)) {
          const rows = tx.objectStore(name).count();
          rows.onsuccess = () => { count += rows.result; };
        }
        tx.oncomplete = () => { db.close(); resolve(count); };
      };
    }))).toBe(0);
    if (reason === "explicit") {
      await page.locator("#email").fill(users.marcus.email);
      await page.locator("#password").fill(TEST_PASSWORD);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.locator("k-app-shell")).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("kanera:session-cleanup"))).toBeNull();
      expect(await page.evaluate(() => localStorage.getItem("kanera:editor-drafts"))).toBeNull();
    }
  });
}

for (const failure of ["rejected", "blocked"] as const) {
test(`logout cleanup ${failure}: stays silent, allows sign-in and retries automatically`, async ({ page, signIn }) => {
  await signIn(page, "amelia");
  await expect(page.locator("k-app-shell")).toBeVisible();
  await page.evaluate(async (failure) => {
    const cache = await caches.open("kanera-share-target-v1");
    await cache.put("/share-target-payload/private", new Response("Private share"));
    Object.defineProperty(caches, "delete", { configurable: true, value: () => failure === "rejected"
      ? Promise.reject(new Error("Storage unavailable")) : new Promise(() => undefined) });
  }, failure);
  await page.getByRole("button", { name: users.amelia.name }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.locator("#email")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await page.locator("#email").fill(users.marcus.email);
  await page.locator("#password").fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("k-app-shell")).toBeVisible();
  // The next account can work online while old browser storage remains quarantined.
  expect(await page.evaluate(() => localStorage.getItem("kanera:cleanup-pending"))).toBe("1");
  expect(await page.evaluate(() => localStorage.getItem("kanera:session-cleanup"))).toBeNull();
  await page.reload();
  await expect(page.locator("k-app-shell")).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("kanera:cleanup-pending"))).toBeNull();
  expect(await page.evaluate(() => caches.keys())).not.toContain("kanera-share-target-v1");
});

}

test("a new PWA share survives the login check when already signed out", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator("#email")).toBeVisible();
  await page.evaluate(async () => {
    const cache = await caches.open("kanera-share-target-v1");
    await cache.put("/share-target-payload/incoming", new Response("New incoming share"));
  });
  await page.reload();
  await expect(page.locator("#email")).toBeVisible();
  expect(await page.evaluate(async () => {
    const cache = await caches.open("kanera-share-target-v1");
    return (await cache.match("/share-target-payload/incoming"))?.text();
  })).toBe("New incoming share");
});


test("logout stays signed out after reload when server revocation was unavailable", async ({ page, signIn }) => {
  await signIn(page, "amelia");
  await expect(page.locator("k-app-shell")).toBeVisible();
  await page.route("**/api/auth/logout", (route) => route.abort());
  await page.getByRole("button", { name: users.amelia.name }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("kanera:session-cleanup"))).toBe("done");
  await page.unroute("**/api/auth/logout");
  await page.reload();
  await expect(page.locator("#email")).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.locator("k-app-shell")).toHaveCount(0);
});

// An organisation that requires two-factor authentication must not hand a session to an account
// that joins it through an invitation while that account has no enabled factor. Password login
// already withholds the session; this spec covers the two invitation entry points (a brand-new
// account signing up through the invite and an existing account accepting it), each of which used
// to issue a full session, letting the member open and edit boards until a later refresh refused.
//
// Create the organisations through signup so both invitation entry points exercise real accounts.

function emailFor(name: string) {
  return `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}@${userDomain}`;
}

async function createStandaloneBoard(page: Page, boardName: string): Promise<string> {
  await page.locator(".ob-kind-option").filter({ hasText: "Create a board" }).click();
  await page.getByPlaceholder("e.g. Product launch").fill(boardName);
  await page.locator(".ob-footer").getByRole("button", { name: "Create board" }).click();
  await skipOnboardingInvite(page);
  await expect(page).toHaveURL(/\/b\/[^/]+$/);
  await expectBoardLoaded(page, boardName);
  return new URL(page.url()).pathname.split("/").pop()!;
}

// The policy and the invite are set up through the API as the owner, who signed in before the policy
// existed; the owner's own enrollment is covered by the API login tests and is not the subject here.
async function requireMfaAndInvite(page: Page, ownerEmail: string): Promise<string> {
  const login = await page.request.post("/api/auth/login", { data: { email: ownerEmail, password: TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const { accessToken } = (await login.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };
  const policy = await page.request.patch("/api/clients/me", { headers, data: { requireMfa: true } });
  expect(policy.status(), await policy.text()).toBe(200);
  const invite = await page.request.post("/api/clients/me/invites", { headers, data: { orgRole: "admin", workspaces: [] } });
  expect(invite.status(), await invite.text()).toBe(201);
  return ((await invite.json()) as { token: string }).token;
}

async function expectEnrollmentRequired(page: Page) {
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("Two-factor authentication is required by your organisation")).toBeVisible();
  await expect(page.getByRole("img", { name: "Authenticator setup QR code" })).toBeVisible();
  await expect(page.locator("k-app-shell")).toHaveCount(0);
}

// Reads the secret the page shows, answers with a real TOTP and acknowledges the recovery codes, which
// is the only point at which the organisation's session is issued.
async function completeEnrollment(page: Page) {
  const secret = (await page.locator(".auth-card code").innerText()).trim();
  await page.locator("#mfa-code").fill(totpCode(secret));
  await page.getByRole("button", { name: "Enable and continue" }).click();
  await expect(page.locator(".auth-card pre")).toBeVisible();
  await page.getByRole("button", { name: "I saved these codes" }).click();
  await expect(page.locator("k-app-shell")).toBeVisible();
}

test("joining an organisation that requires MFA through an invite withholds the session until enrollment, for new and existing accounts", async ({ page, browser, runtimeGuard, signUp, uniqueName }, testInfo) => {
  const ownerName = uniqueName("E2E MFA owner");
  const boardName = uniqueName("E2E MFA board");
  const ownerEmail = await signUp(page, ownerName);
  const boardId = await createStandaloneBoard(page, boardName);
  const inviteToken = await requireMfaAndInvite(page, ownerEmail);

  const contexts: BrowserContext[] = [];
  try {
    // 1. A brand-new account created through the invite link.
    const newcomerContext = await browser.newContext(contextDefaults);
    contexts.push(newcomerContext);
    runtimeGuard.watchContext(newcomerContext, "newcomer");
    const newcomer = await newcomerContext.newPage();
    const newcomerName = uniqueName("E2E MFA newcomer");
    await newcomer.goto(`/signup?invite=${encodeURIComponent(inviteToken)}`);
    await expect(newcomer.locator(".invite-banner")).toContainText("You've been invited to join");
    await newcomer.locator("#dn").fill(newcomerName);
    await newcomer.locator("#email").fill(emailFor(newcomerName));
    await newcomer.locator("#password").fill(TEST_PASSWORD);
    await newcomer.locator("form").getByRole("button", { name: "Continue" }).click();

    await expectEnrollmentRequired(newcomer);
    await newcomer.screenshot({ path: testInfo.outputPath("newcomer-enrollment-required.png") });
    // Signup set no refresh cookie, so the browser holds nothing that could become a session.
    const newcomerRefresh = await newcomer.request.post("/api/auth/refresh", { data: {} });
    expect(newcomerRefresh.status(), "no refresh cookie was issued to the unenrolled newcomer").toBe(401);

    await completeEnrollment(newcomer);
    await newcomer.goto(`/b/${boardId}`);
    await skipWelcome(newcomer);
    await expectBoardLoaded(newcomer, boardName);
    await newcomer.screenshot({ path: testInfo.outputPath("newcomer-board-after-enrollment.png") });

    // 2. An existing account (its own organisation, no factor) accepting the same invite link.
    const existingContext = await browser.newContext(contextDefaults);
    contexts.push(existingContext);
    runtimeGuard.watchContext(existingContext, "existing");
    const existing = await existingContext.newPage();
    const existingName = uniqueName("E2E MFA existing");
    await signUp(existing, existingName);
    // A cold load of the invite link must hydrate the session from the refresh cookie and offer
    // Join directly, not the signed-out "Create account / Sign in" actions.
    await existing.goto(`/invite?token=${encodeURIComponent(inviteToken)}`);
    await existing.getByRole("button", { name: /Join / }).click();

    // Clearing the old session must preserve the login navigation carrying the MFA challenge.
    // Reaching enrollment directly (without another password login) catches a competing redirect
    // from AuthSync that would discard that one-use navigation state.
    await expectEnrollmentRequired(existing);
    await existing.screenshot({ path: testInfo.outputPath("existing-enrollment-required.png") });
    // The pre-acceptance refresh cookie now points at the MFA organisation and is refused outright.
    const existingRefresh = await existing.request.post("/api/auth/refresh", { data: {} });
    expect(existingRefresh.status(), "the old refresh cookie cannot mint a session for the MFA organisation").toBe(403);

    await completeEnrollment(existing);
    await existing.goto(`/b/${boardId}`);
    await expectBoardLoaded(existing, boardName);
    await existing.screenshot({ path: testInfo.outputPath("existing-board-after-enrollment.png") });
  } finally {
    for (const context of contexts) await context.close();
  }
});
