import { execFileSync } from "node:child_process";
import path from "node:path";
import type { APIResponse, APIRequestContext, Browser, Page } from "@playwright/test";
import { totpCode } from "./support/totp";
import ports from "./ports.json";
import { contextDefaults, TEST_PASSWORD, users } from "./support/env";
import { expect, test } from "./support/fixtures";

// Organisation single sign-on (OIDC) end to end, against the stub IdP in support/oidc-stub.mjs. The
// stub signs in whoever the sign-in page names as login_hint unless a test overrides the identity,
// and it serves the TXT records the API checks when an admin verifies a domain.
//
// The E2E accounts share the kanera.test domain, so Amelia's organisation verifies it here. Only one
// organisation can hold a domain verified; the accounts teardown deletes the organisation, which
// removes its SSO connection and domains with it.

const stub = `http://localhost:${ports.oidc}`;
const DOMAIN = "kanera.test";

async function stubControl(request: APIRequestContext, path: string, data?: unknown) {
  const res = await request.post(`${stub}/control/${path}`, { data: data ?? {} });
  expect(res.ok(), await res.text()).toBe(true);
}

async function freshPage(browser: Browser, track: (page: Page) => void): Promise<Page> {
  const context = await browser.newContext(contextDefaults);
  const page = await context.newPage();
  track(page);
  return page;
}

async function continueWithSso(page: Page, email: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with SSO" }).click();
  await page.getByLabel("Work email").fill(email);
  await page.locator(".sso-form").getByRole("button", { name: "Continue" }).click();
}

// Read only the fixture mailbox in the isolated E2E database. This exercises the same one-time code
// the person would receive without adding a test-only verification route.
function emailedCode(email: string): string {
  const code = execFileSync("docker", ["compose", "-p", "kanera-e2e", "-f", path.join(__dirname, "../docker-compose.e2e.yml"),
    "exec", "-T", "postgres", "psql", "-U", "kanera_test", "-d", "kanera_test_e2e", "-At", "-c",
    `select data->>'code' from email_queue where to_email='${email}' and type='email_verification' order by created_at desc limit 1`,
  ], { encoding: "utf8", timeout: 10_000 }).trim();
  expect(code).toMatch(/^\d{6}$/);
  return code;
}

// An account that already exists proves its mailbox the first time it is linked to the IdP, whatever
// the IdP says about the address.
async function confirmEmailCode(page: Page, email: string) {
  await expect(page.getByText("Confirm your email address")).toBeVisible();
  await page.locator("#provider-code").fill(emailedCode(email));
  await page.locator("#provider-code").press("Enter");
}

test("an admin sets up OIDC single sign-on, and members sign in, join and are held to it", async ({ page, browser, signIn, runtimeGuard, uniqueName }, testInfo) => {
  const pages: Page[] = [];
  const track = (p: Page) => {
    pages.push(p);
    runtimeGuard.watchContext(p.context(), "sso");
  };
  await stubControl(page.request, "reset");

  try {
    // 1. Amelia (owner) proves the domain through DNS, then connects the identity provider.
    await signIn(page, "amelia", "/settings/security");
    await expect(page.getByRole("link", { name: "Learn about requiring two-factor authentication" })).toHaveAttribute(
      "href", "https://www.kanera.app/docs/profile-security#require-mfa-for-an-organisation",
    );
    await page.screenshot({ path: testInfo.outputPath("organisation-security-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath("organisation-security-phone.png"), animations: "disabled" });
    await page.setViewportSize(contextDefaults.viewport);
    const sso = page.locator("k-sso-settings");
    await expect(sso.getByRole("heading", { name: "Single sign-on (SSO)" })).toBeVisible();
    await expect(sso.getByRole("link", { name: "Single sign-on setup guide" })).toHaveAttribute(
      "href", "https://www.kanera.app/docs/organisation-sso",
    );

    await sso.getByRole("textbox", { name: "Domain" }).fill(DOMAIN);
    await sso.getByRole("button", { name: "Add domain" }).click();
    const domainRow = sso.locator(".sso-domain").filter({ hasText: DOMAIN });
    await expect(domainRow.getByText("Not verified")).toBeVisible();

    // Before the record exists, verification fails and the domain stays unverified.
    await domainRow.getByRole("button", { name: "Verify" }).click();
    await expect(sso.getByText("The verification record wasn't found yet.")).toBeVisible();
    await expect(domainRow.getByText("Not verified")).toBeVisible();

    const [txtName, txtValue] = await domainRow.locator("code.sso-value").allInnerTexts();
    await stubControl(page.request, "dns", { name: txtName!.trim(), values: [txtValue!.trim()] });
    await domainRow.getByRole("button", { name: "Verify" }).click();
    await expect(domainRow.getByText("Verified", { exact: true })).toBeVisible();

    await sso.getByLabel("Issuer URL").fill(`${stub}/oidc-mixed`);
    await sso.getByLabel("Token endpoint authentication").selectOption("client_secret_basic");
    await sso.getByLabel("Client ID").fill("kanera-e2e");
    await sso.getByLabel("Client secret").fill("stub-secret");
    await sso.getByRole("checkbox", { name: /Turn on single sign-on/ }).check();
    await sso.getByRole("button", { name: "Save single sign-on" }).click();
    await expect(sso.getByRole("button", { name: "Remove single sign-on" })).toBeVisible();
    await expect(sso.getByLabel("Client secret")).toHaveAttribute("placeholder", "Saved. Leave blank to keep it.");
    const method = sso.getByLabel("Token endpoint authentication");
    await expect(method).toHaveValue("client_secret_basic");
    await method.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("sso-settings-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await method.scrollIntoViewIfNeeded();
    await expect(method).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("sso-settings-phone.png") });
    await page.setViewportSize(contextDefaults.viewport);

    // 2. Priya, an existing member, signs in through the IdP without a password.
    const priya = await freshPage(browser, track);
    await continueWithSso(priya, users.priya.email);
    await confirmEmailCode(priya, users.priya.email);
    await expect(priya.locator("k-app-shell")).toBeVisible();

    // 3. An address outside the verified domains has no SSO to start.
    const outsider = await freshPage(browser, track);
    await continueWithSso(outsider, users.maya.email);
    await expect(outsider.getByText("Single sign-on isn't set up for that email domain.")).toBeVisible();
    await expect(outsider.locator("k-app-shell")).toHaveCount(0);

    // 4. The IdP answering with an address outside the verified domains is refused, even though the
    //    sign-in started from an address inside one.
    await stubControl(page.request, "identity", { loginHint: users.marcus.email, email: "marcus@elsewhere.test", sub: "sub:marcus-elsewhere" });
    const mismatched = await freshPage(browser, track);
    await continueWithSso(mismatched, users.marcus.email);
    await expect(mismatched.getByText("outside your organisation's verified domains")).toBeVisible();
    await expect(mismatched.locator("k-app-shell")).toHaveCount(0);

    // 5. A new person at the domain needs an invitation until automatic membership is on.
    const newcomerEmail = `${uniqueName("e2e-sso-new").toLowerCase().replace(/[^a-z0-9]+/g, "-")}@${DOMAIN}`;
    const refused = await freshPage(browser, track);
    await continueWithSso(refused, newcomerEmail);
    await expect(refused.getByText("You're not a member of this organisation yet.")).toBeVisible();

    await sso.getByRole("checkbox", { name: /Add new people automatically/ }).check();
    await sso.getByRole("button", { name: "Save single sign-on" }).click();
    await expect(sso.getByRole("button", { name: "Save single sign-on" })).toBeEnabled();
    await expect(sso.locator(".form-error")).toHaveCount(0);

    const newcomer = await freshPage(browser, track);
    await continueWithSso(newcomer, newcomerEmail);
    await expect(newcomer.getByText("You're joining")).toBeVisible();
    await newcomer.locator("#provider-name").fill("Sam Newcomer");
    await newcomer.getByRole("button", { name: "Create account" }).click();
    // A member of Amelia's organisation, not the owner of a new one.
    const shell = newcomer.locator("k-app-shell");
    await expect(shell).toBeVisible();
    await expect(shell.getByText("Sam Newcomer", { exact: true })).toBeVisible();
    await expect(shell.getByText("E2E Organisation", { exact: true })).toBeVisible();

    // 6. Requiring SSO stops Marcus (admin) from signing in with his password, and the sign-in page
    //    hands him straight to SSO. Owners stay exempt so the organisation can't be locked out.
    await sso.getByRole("checkbox", { name: /Require single sign-on/ }).check();
    await sso.getByRole("button", { name: "Save single sign-on" }).click();
    await expect(sso.getByRole("button", { name: "Save single sign-on" })).toBeEnabled();
    await expect(sso.locator(".form-error")).toHaveCount(0);

    const marcus = await freshPage(browser, track);
    await marcus.goto("/login");
    await marcus.locator("#email").fill(users.marcus.email);
    await marcus.locator("#password").fill(TEST_PASSWORD);
    await marcus.locator("form").getByRole("button", { name: "Sign in" }).click();
    await expect(marcus.getByText("Your organisation requires single sign-on.")).toBeVisible();
    await expect(marcus.getByLabel("Work email")).toHaveValue(users.marcus.email);
    await marcus.locator(".sso-form").getByRole("button", { name: "Continue" }).click();
    await confirmEmailCode(marcus, users.marcus.email);
    await expect(marcus.locator("k-app-shell")).toBeVisible();

    const ownerLogin = await page.request.post("/api/auth/login", { data: { email: users.amelia.email, password: TEST_PASSWORD } });
    expect(ownerLogin.status(), await ownerLogin.text()).toBe(200);
  } finally {
    await Promise.all(pages.map((p) => p.context().close()));
    await stubControl(page.request, "reset");
  }
});

async function successful<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

const connection = {
  issuer: stub + "/oidc", clientId: "kanera-e2e", clientSecret: "stub-secret",
  enabled: true, autoJoin: true, requireSso: true,
};

async function configureSso(admin: APIRequestContext, domain = DOMAIN) {
  const settings = await successful<{ domains: { id: string; txtName: string; txtValue: string }[] }>(
    await admin.post("/api/clients/me/sso/domains", { data: { domain } }),
  );
  const record = settings.domains[0]!;
  await stubControl(admin, "dns", { name: record.txtName, values: [record.txtValue] });
  await successful(await admin.post(`/api/clients/me/sso/domains/${record.id}/verify`));
  await successful(await admin.put("/api/clients/me/sso", { data: connection }));
}

// Follow the ordinary provider redirects in one cookie jar. Stopping at the web handoff lets
// the tests assert which step the API permits and change settings between callback and completion.
async function ssoCallback(client: APIRequestContext, email: string, inviteToken?: string) {
  const { authorizeUrl } = await successful<{ authorizeUrl: string }>(await client.post("/api/auth/sso/begin", { data: { email, inviteToken } }));
  const provider = await client.get(authorizeUrl, { maxRedirects: 0 });
  expect(provider.status()).toBe(302);
  const callback = await client.get(provider.headers().location!, { maxRedirects: 0 });
  expect(callback.status()).toBe(302);
  return new URL(callback.headers().location!).searchParams;
}

async function handoff(client: APIRequestContext, email: string, invite?: string) {
  const params = await ssoCallback(client, email, invite);
  expect(params.get("error")).toBeNull();
  expect(params.get("h")).toBeTruthy();
  return params.get("h")!;
}

type Session = { status: string; accessToken: string; user: { clientId: string; role: string; email: string } };

async function complete(client: APIRequestContext, h: string, extra: Record<string, unknown> = {}) {
  return client.post("/api/auth/providers/complete", { data: { handoff: h, ...extra } });
}

// Signs an existing account in, entering the emailed code when this is its first link.
async function signInThroughSso(client: APIRequestContext, email: string, invite?: string) {
  const h = await handoff(client, email, invite);
  const first = await successful<{ status: string }>(await complete(client, h));
  if (first.status !== "email_code_required") return first as Session;
  return successful<Session>(await complete(client, h, { code: emailedCode(email) }));
}

async function orgInvite(admin: APIRequestContext, role: "admin" | "member" = "member") {
  return (await successful<{ token: string }>(await admin.post("/api/clients/me/invites", {
    data: { orgRole: role, workspaces: [] },
  }))).token;
}

function bearer(session: Session) {
  return { authorization: `Bearer ${session.accessToken}` };
}

test("first links verify the mailbox, check the UserInfo subject and preserve an established identity", async ({ apiAs, request }) => {
  const admin = await apiAs("amelia");
  await configureSso(admin);
  const email = users.priya.email;
  await stubControl(request, "identity", { loginHint: email, email, userInfoOnly: true, userInfoSubject: "different-person" });
  expect((await ssoCallback(request, email)).get("error")).toBe("failed");

  // The IdP calling the address verified is not enough for an account that already exists.
  const first = await handoff(request, email);
  expect(await successful(await complete(request, first))).toEqual({ status: "email_code_required", email });
  expect((await successful<Session>(await complete(request, first, { code: emailedCode(email) }))).user.email).toBe(email);
  // Once linked, the same subject signs straight in.
  expect((await successful<Session>(await complete(request, await handoff(request, email)))).user.email).toBe(email);

  // A different subject with the same address is refused before any code is sent...
  const replacement = { loginHint: email, email, sub: "replacement-employee" };
  await stubControl(request, "identity", replacement);
  expect((await ssoCallback(request, email)).get("error")).toBe("sso_identity_changed");
  // ...until an admin resets the link, which also ends the sessions the old subject signed in.
  expect((await admin.post("/api/clients/me/sso/reset-link", { data: { email: users.maya.email } })).status()).toBe(404);
  await successful(await admin.post("/api/clients/me/sso/reset-link", { data: { email } }));
  expect((await request.post("/api/auth/refresh")).status()).toBe(401);
  await stubControl(request, "identity", replacement);
  const relinked = await handoff(request, email);
  expect(await successful(await complete(request, relinked))).toEqual({ status: "email_code_required", email });
  expect((await successful<Session>(await complete(request, relinked, { code: emailedCode(email) }))).user.email).toBe(email);
  // The original subject no longer reaches the account.
  expect((await ssoCallback(request, email)).get("error")).toBe("sso_identity_changed");
});

test("issuer or client replacement and removal retire refresh tokens and pending sign-ins", async ({ apiAs, request }) => {
  const admin = await apiAs("amelia");
  await configureSso(admin);
  const email = users.priya.email;
  const old = await signInThroughSso(request, email);
  const pending = await handoff(request, email);
  await successful(await admin.put("/api/clients/me/sso", { data: { ...connection, issuer: stub + "/oidc-alt" } }));
  expect((await complete(request, pending)).status()).toBe(401);
  expect((await request.post("/api/auth/refresh")).status()).toBe(401);
  expect((await request.post("/api/auth/switch-org", { headers: bearer(old), data: { clientId: old.user.clientId } })).status()).toBe(401);
  // The replacement accepts client_secret_post only. The original accepts Basic only. Links belong
  // to the retired connection, so the account proves its mailbox again.
  const fresh = await signInThroughSso(request, email);
  expect(fresh.user.clientId).toBe(old.user.clientId);
  await successful(await request.post("/api/auth/refresh"));

  // A different client registration at the same issuer can mean different subjects (pairwise
  // providers), so it is a replacement too and needs the secret again.
  const otherClient = { ...connection, issuer: stub + "/oidc-alt", clientId: "kanera-e2e-next" };
  expect((await admin.put("/api/clients/me/sso", { data: { ...otherClient, clientSecret: undefined } })).status()).toBe(400);
  await successful(await request.post("/api/auth/refresh"));
  await successful(await admin.put("/api/clients/me/sso", { data: otherClient }));
  expect((await request.post("/api/auth/refresh")).status()).toBe(401);
  await signInThroughSso(request, email);
  await successful(await request.post("/api/auth/refresh"));

  // Only an owner may keep Require SSO on while replacing the connection: an admin could not have
  // signed in through the replacement yet.
  const marcus = await signInThroughSso(request, users.marcus.email);
  const byAdmin = await request.put("/api/clients/me/sso", { headers: bearer(marcus), data: { ...otherClient, clientId: "kanera-e2e-third" } });
  expect(byAdmin.status()).toBe(403);

  await successful(await admin.delete("/api/clients/me/sso"));
  expect((await request.post("/api/auth/refresh")).status()).toBe(401);
});

test("managed invitees use SSO before signup and keep their organisation's verified address", async ({ apiAs, request }) => {
  const admin = await apiAs("amelia");
  await configureSso(admin);
  const email = "invited-employee@kanera.test";
  const inviteToken = await orgInvite(admin, "admin");
  const denied = await request.post("/api/auth/signup", { data: { email, inviteToken, displayName: "Employee", password: TEST_PASSWORD } });
  expect(denied.status()).toBe(403);
  expect(((await denied.json()) as { code: string }).code).toBe("SSO_REQUIRED");
  expect((await request.post("/api/auth/refresh")).status()).toBe(401);
  const h = await handoff(request, email, inviteToken);
  expect((await successful<{ status: string }>(await complete(request, h))).status).toBe("signup_details_required");
  const joined = await successful<Session>(await complete(request, h, { signup: { displayName: "Employee" } }));
  expect(joined.user.role).toBe("admin");
  const changed = await request.post("/api/auth/me/email", { headers: bearer(joined), data: { email: "private@external.test" } });
  expect(changed.status()).toBe(403);
  expect((await successful<Session>(await request.post("/api/auth/refresh"))).user.email).toBe(email);
});

test("an explicit invite keeps its role under auto-join and personal MFA returns to the selected organisation", async ({ apiAs, request }) => {
  const admin = await apiAs("amelia");
  const maya = await apiAs("maya");
  const home = await successful<{ clientId: string }>(await maya.get("/api/me"));
  await configureSso(admin, "external.test");
  const token = await orgInvite(admin, "admin");
  const signedIn = await signInThroughSso(request, users.maya.email, token);
  expect(signedIn.user.clientId).toBe(home.clientId);
  const joined = await successful<Session>(await request.post("/api/invites/accept", { headers: bearer(signedIn), data: { token } }));
  expect(joined.user.clientId).not.toBe(home.clientId);
  expect(joined.user.role).toBe("admin");

  // Only the organisation that chose this connection accepts it in place of its own MFA.
  await successful(await maya.patch("/api/clients/me", { data: { requireMfa: true } }));
  const targetHome = { clientId: home.clientId };
  expect((await request.post("/api/auth/switch-org", { headers: bearer(joined), data: targetHome })).status()).toBe(403);
  expect((await request.post("/api/auth/refresh", { data: targetHome })).status()).toBe(403);
  const { secret } = await successful<{ secret: string }>(await maya.post("/api/auth/mfa/enroll", { data: { currentPassword: TEST_PASSWORD } }));
  const { recoveryCodes } = await successful<{ recoveryCodes: string[] }>(await maya.post("/api/auth/mfa/enroll/confirm", { data: { code: totpCode(secret) } }));
  await successful(await request.post("/api/auth/switch-org", { headers: bearer(joined), data: { clientId: home.clientId } }));
  const challenge = await successful<{ status: string; challengeToken: string }>(await complete(request, await handoff(request, users.maya.email)));
  expect(challenge.status).toBe("mfa_required");
  const verified = await successful<Session>(await request.post("/api/auth/mfa/verify", { data: { challengeToken: challenge.challengeToken, code: recoveryCodes[0] } }));
  expect(verified.user.clientId).toBe(joined.user.clientId);
  const pending = await successful<{ challengeToken: string }>(await complete(request, await handoff(request, users.maya.email)));
  await successful(await admin.put("/api/clients/me/sso", { data: { ...connection, issuer: stub + "/oidc-alt" } }));
  expect((await request.post("/api/auth/mfa/verify", { data: { challengeToken: pending.challengeToken, code: recoveryCodes[1] } })).status()).toBe(401);
  // The SSO requirement is checked before the personal second factor, so a password sign-in it
  // refuses never asks for (and spends) a code.
  const password = await request.post("/api/auth/login", { data: { email: users.maya.email, password: TEST_PASSWORD } });
  expect(password.status()).toBe(403);
  expect(((await password.json()) as { code: string }).code).toBe("SSO_REQUIRED");
});

test("board guests can use home SSO and must satisfy the host organisation's MFA policy", async ({ apiAs, page, request, testWorkspace }, testInfo) => {
  const host = await apiAs("amelia");
  const home = await apiAs("maya");
  await configureSso(home, "external.test");
  const email = "guest-employee@external.test";
  const invite = await successful<{ token: string }>(await host.post(`/api/workspaces/${testWorkspace.id}/guests/invitations`, {
    data: { boardId: testWorkspace.boardId, email, role: "observer" },
  }));
  const employee = await successful<Session>(await complete(request, await handoff(request, email), { signup: { displayName: "Guest employee" } }));
  await page.goto(`/board-invite?token=${invite.token}`);
  const button = page.getByRole("button", { name: "Continue with SSO" });
  await expect(button).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("guest-sso-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(button).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("guest-sso-phone.png") });
  await button.click();
  await page.getByLabel("Work email").fill(email);
  await page.locator(".sso-form").getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Accept/ }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${testWorkspace.boardId}$`));
  await successful(await host.patch("/api/clients/me", { data: { requireMfa: true } }));
  expect((await request.post("/api/auth/refresh")).status()).toBe(403);
  const challenge = await successful<{ status: string; challengeToken: string }>(await complete(request, await handoff(request, email)));
  expect(challenge.status).toBe("mfa_enrollment_required");
  const data = { challengeToken: challenge.challengeToken };
  const enrollment = await successful<{ secret: string }>(await request.post("/api/auth/mfa/required/enroll", { data }));
  await successful(await request.post("/api/auth/mfa/required/enroll/confirm", { data: { ...data, code: totpCode(enrollment.secret) } }));
  const enrolled = await successful<Session>(await request.post("/api/auth/mfa/required/enroll/acknowledge", { data }));
  expect(enrolled.user.clientId).toBe(employee.user.clientId);
  await successful(await request.post("/api/auth/refresh"));
});
