import "../../test/setup.integration.js";
import { githubApp, githubAppInstallations } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, test } from "node:test";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { encryptSecret } from "../../lib/secrets.js";
import { signupOwner } from "../../test/api-fixtures.js";

type GitHubInstallationResponse = {
  accountLogin: string;
  repositorySelection: string;
  repositories: Array<{ owner: string; name: string; fullName: string; private: boolean }>;
};

const originalEnv = {
  mode: env.KANERA_DEPLOYMENT_MODE,
  appId: env.GITHUB_APP_ID,
  appSlug: env.GITHUB_APP_SLUG,
  privateKey: env.GITHUB_APP_PRIVATE_KEY,
  clientId: env.GITHUB_APP_CLIENT_ID,
  clientSecret: env.GITHUB_APP_CLIENT_SECRET,
};
const originalFetch = globalThis.fetch;

afterEach(() => {
  env.KANERA_DEPLOYMENT_MODE = originalEnv.mode;
  env.GITHUB_APP_ID = originalEnv.appId;
  env.GITHUB_APP_SLUG = originalEnv.appSlug;
  env.GITHUB_APP_PRIVATE_KEY = originalEnv.privateKey;
  env.GITHUB_APP_CLIENT_ID = originalEnv.clientId;
  env.GITHUB_APP_CLIENT_SECRET = originalEnv.clientSecret;
  globalThis.fetch = originalFetch;
});

function configureHostedGitHubApp() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.GITHUB_APP_ID = "3906152";
  env.GITHUB_APP_SLUG = "kanera-board";
  env.GITHUB_APP_PRIVATE_KEY = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  env.GITHUB_APP_CLIENT_ID = "Iv1.kanera";
  env.GITHUB_APP_CLIENT_SECRET = "kanera-client-secret";
}

// Simulates GitHub for the installation-binding flow: the App JWT can read installations 12345 and
// 777, but the OAuth code "good-code" belongs to a GitHub user who can see installation 12345 only.
function installGitHubFetchStub(requestedPaths: string[]) {
  globalThis.fetch = (async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    const url = new URL(rawUrl);
    requestedPaths.push(url.pathname + url.search);
    if (url.hostname === "github.com" && url.pathname === "/login/oauth/access_token") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { code?: string; client_id?: string; client_secret?: string };
      if (body.client_id !== "Iv1.kanera" || body.client_secret !== "kanera-client-secret") return new Response(null, { status: 401 });
      if (body.code !== "good-code") return Response.json({ error: "bad_verification_code" });
      return Response.json({ access_token: "user-token", token_type: "bearer" });
    }
    if (url.pathname === "/user/installations") {
      const auth = new Headers(init?.headers).get("authorization");
      if (auth !== "Bearer user-token") return new Response(null, { status: 401 });
      return Response.json({ installations: [{ id: 12345 }] });
    }
    if (url.pathname === "/app/installations/12345" || url.pathname === "/app/installations/777") {
      const id = Number(url.pathname.split("/").pop());
      return Response.json({
        id,
        account: { login: id === 12345 ? "acme" : "other-org", type: "Organization" },
        repository_selection: "selected",
      });
    }
    if (url.pathname === "/app/installations/12345/access_tokens") {
      return Response.json({ token: "installation-token", expires_at: new Date(Date.now() + 60_000).toISOString() });
    }
    if (url.pathname === "/installation/repositories") {
      return Response.json({
        repositories: [
          { name: "private-repo", full_name: "acme/private-repo", private: true, owner: { login: "acme" } },
        ],
      });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

void test("GitHub link resolver fetches public repositories and issues without an installation token", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { orgName: "GitHub Org", email: "github-link-resolve-public@example.com", displayName: "GitHub Owner" });
  const repoUrl = "https://github.com/acme/kanera";
  const issueUrl = "https://github.com/EPPlusSoftware/EPPlus/issues/2392";
  const releaseUrl = "https://github.com/EPPlusSoftware/EPPlus/releases/tag/v8.6.1";

  const requestedPaths: string[] = [];
  const authorizationHeaders: Array<string | null> = [];
  globalThis.fetch = (async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    const url = new URL(rawUrl);
    requestedPaths.push(url.pathname + url.search);
    const headers = new Headers(init?.headers);
    authorizationHeaders.push(headers.get("Authorization"));

    if (url.pathname === "/repos/acme/kanera") {
      return Response.json({
        full_name: "acme/kanera",
        name: "kanera",
        private: false,
        description: "Project work, neatly arranged",
        html_url: repoUrl,
        owner: { login: "acme" },
      });
    }
    if (url.pathname === "/repos/EPPlusSoftware/EPPlus/issues/2392") {
      return Response.json({
        number: 2392,
        title: "Support workbook metadata",
        state: "open",
        html_url: issueUrl,
      });
    }
    if (url.pathname === "/repos/EPPlusSoftware/EPPlus/releases/tags/v8.6.1") {
      return Response.json({
        tag_name: "v8.6.1",
        name: "EPPlus 8.6.1",
        draft: false,
        prerelease: false,
        published_at: "2026-06-01T12:00:00Z",
        html_url: releaseUrl,
      });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;

  const response = await app.inject({
    method: "POST",
    url: "/github-links/resolve",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { urls: [repoUrl, issueUrl, releaseUrl] },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual([...requestedPaths].sort(), [
    "/repos/EPPlusSoftware/EPPlus/issues/2392",
    "/repos/EPPlusSoftware/EPPlus/releases/tags/v8.6.1",
    "/repos/acme/kanera",
  ]);
  assert.deepEqual(authorizationHeaders, [null, null, null]);
  assert.deepEqual(response.json(), {
    links: {
      [repoUrl]: {
        kind: "repo",
        owner: "acme",
        repo: "kanera",
        fullName: "acme/kanera",
        title: "acme/kanera",
        description: "Project work, neatly arranged",
        private: false,
        href: repoUrl,
      },
      [issueUrl]: {
        kind: "issue",
        owner: "EPPlusSoftware",
        repo: "EPPlus",
        fullName: "EPPlusSoftware/EPPlus",
        number: 2392,
        title: "Support workbook metadata",
        state: "open",
        href: issueUrl,
      },
      [releaseUrl]: {
        kind: "release",
        owner: "EPPlusSoftware",
        repo: "EPPlus",
        fullName: "EPPlusSoftware/EPPlus",
        tagName: "v8.6.1",
        title: "EPPlus 8.6.1",
        state: "released",
        publishedAt: "2026-06-01T12:00:00Z",
        href: releaseUrl,
      },
    },
  });
});

void test("hosted org admins can complete and disconnect their GitHub App installation", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { orgName: "GitHub Org", email: "hosted-github-install@example.com", displayName: "GitHub Owner" });
  configureHostedGitHubApp();

  const requestedPaths: string[] = [];
  installGitHubFetchStub(requestedPaths);

  // Without the OAuth code the binding is refused outright: existence of the installation is not
  // proof that this organisation may claim it.
  const withoutCode = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { installationId: "12345" },
  });
  assert.equal(withoutCode.statusCode, 400);
  requestedPaths.length = 0;

  const complete = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { installationId: "12345", code: "good-code" },
  });

  assert.equal(complete.statusCode, 200);
  const completedInstallation = complete.json<GitHubInstallationResponse>();
  assert.equal(completedInstallation.accountLogin, "acme");
  assert.equal(completedInstallation.repositorySelection, "selected");
  assert.deepEqual(completedInstallation.repositories, [
    { owner: "acme", name: "private-repo", fullName: "acme/private-repo", private: true },
  ]);
  assert.deepEqual(requestedPaths, [
    "/login/oauth/access_token",
    "/user/installations?per_page=100&page=1",
    "/app/installations/12345",
    "/app/installations/12345/access_tokens",
    "/installation/repositories?per_page=100",
  ]);

  const [stored] = await db
    .select()
    .from(githubAppInstallations)
    .where(eq(githubAppInstallations.clientId, owner.user.clientId))
    .limit(1);
  assert.equal(stored?.installationId, "12345");

  const installation = await app.inject({
    method: "GET",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${owner.accessToken}` },
  });
  assert.equal(installation.statusCode, 200);
  assert.equal(installation.json<GitHubInstallationResponse>().accountLogin, "acme");

  const disconnect = await app.inject({
    method: "DELETE",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${owner.accessToken}` },
  });
  assert.equal(disconnect.statusCode, 204);

  const rows = await db
    .select()
    .from(githubAppInstallations)
    .where(eq(githubAppInstallations.clientId, owner.user.clientId));
  assert.equal(rows.length, 0);
});

void test("an organisation cannot bind a GitHub installation its authorizing user cannot see", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { orgName: "GitHub Org", email: "hosted-github-cross-tenant@example.com", displayName: "GitHub Owner" });
  configureHostedGitHubApp();
  installGitHubFetchStub([]);

  // Installation 777 exists for the App but is not in the authorizing user's /user/installations.
  const foreign = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { installationId: "777", code: "good-code" },
  });
  assert.equal(foreign.statusCode, 403);

  const replayed = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { installationId: "12345", code: "stale-code" },
  });
  assert.equal(replayed.statusCode, 400);

  const rows = await db
    .select()
    .from(githubAppInstallations)
    .where(eq(githubAppInstallations.clientId, owner.user.clientId));
  assert.equal(rows.length, 0);
});

void test("an installation already bound to another organisation cannot be rebound", async () => {
  const app = await buildIntegrationServer();
  const first = await signupOwner(app, { orgName: "GitHub Org", email: "hosted-github-first@example.com", displayName: "GitHub Owner" });
  const second = await signupOwner(app, { orgName: "GitHub Org", email: "hosted-github-second@example.com", displayName: "GitHub Owner" });
  configureHostedGitHubApp();
  installGitHubFetchStub([]);

  const bound = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${first.accessToken}` },
    payload: { installationId: "12345", code: "good-code" },
  });
  assert.equal(bound.statusCode, 200);

  // Even with a valid authorization, the same installation cannot be held by two organisations,
  // and the failure is indistinguishable from an unknown installation.
  const rebound = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/installation",
    headers: { authorization: `Bearer ${second.accessToken}` },
    payload: { installationId: "12345", code: "good-code" },
  });
  assert.equal(rebound.statusCode, 400);
  const rows = await db.select().from(githubAppInstallations).where(eq(githubAppInstallations.installationId, "12345"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.clientId, first.user.clientId);
});

void test("hosted mode still blocks GitHub App credential bootstrap routes", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { orgName: "GitHub Org", email: "hosted-github-manifest@example.com", displayName: "GitHub Owner" });
  configureHostedGitHubApp();

  const createManifest = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/manifest",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { accountLogin: "acme" },
  });
  assert.equal(createManifest.statusCode, 400);

  const completeManifest = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/manifest/complete",
    headers: { authorization: `Bearer ${owner.accessToken}` },
    payload: { code: "manifest-code", state: `${owner.user.clientId}:state` },
  });
  assert.equal(completeManifest.statusCode, 400);

  const forgetApp = await app.inject({
    method: "DELETE",
    url: "/clients/me/github-app",
    headers: { authorization: `Bearer ${owner.accessToken}` },
  });
  assert.equal(forgetApp.statusCode, 400);
});

/**
 * Failure mode (self-hosted): the manifest app is one row for the whole deployment, yet any
 * organisation's admin could overwrite or forget it, breaking every other organisation's installation
 * or swapping in an App they own on GitHub.
 */
void test("self-hosted: an organisation admin cannot replace or forget an app other organisations use", async () => {
  const app = await buildIntegrationServer();
  const user = await signupOwner(app, { orgName: "GitHub Org", email: "selfhost-github-user@example.com", displayName: "GitHub Owner" });
  const other = await signupOwner(app, { orgName: "GitHub Org", email: "selfhost-github-other@example.com", displayName: "GitHub Owner" });
  env.KANERA_DEPLOYMENT_MODE = "self_hosted";
  env.GITHUB_APP_ID = undefined;
  env.GITHUB_APP_SLUG = undefined;
  env.GITHUB_APP_PRIVATE_KEY = undefined;
  env.GITHUB_APP_CLIENT_ID = undefined;
  env.GITHUB_APP_CLIENT_SECRET = undefined;
  globalThis.fetch = (async () => new Response(null, { status: 500 })) as typeof fetch;

  await db.insert(githubApp).values({
    encryptedAppId: encryptSecret("3906152"),
    appSlug: "kanera-selfhost",
    encryptedPrivateKey: encryptSecret("not-a-real-key"),
  });
  await db.insert(githubAppInstallations).values({
    clientId: user.user.clientId,
    installationId: "12345",
    accountLogin: "acme",
    accountType: "Organization",
    repositorySelection: "all",
  });

  const asOther = { authorization: `Bearer ${other.accessToken}` };
  const start = await app.inject({ method: "POST", url: "/clients/me/github-app/manifest", headers: asOther, payload: { accountLogin: "intruder" } });
  assert.equal(start.statusCode, 403, start.body);
  const complete = await app.inject({
    method: "POST",
    url: "/clients/me/github-app/manifest/complete",
    headers: asOther,
    payload: { code: "manifest-code", state: `${other.user.clientId}:state` },
  });
  assert.equal(complete.statusCode, 403, complete.body);
  const forget = await app.inject({ method: "DELETE", url: "/clients/me/github-app", headers: asOther });
  assert.equal(forget.statusCode, 403, forget.body);
  const [kept] = await db.select({ appSlug: githubApp.appSlug }).from(githubApp);
  assert.equal(kept?.appSlug, "kanera-selfhost", "the shared app is untouched");

  // The only organisation using it may still forget it.
  const ownForget = await app.inject({ method: "DELETE", url: "/clients/me/github-app", headers: { authorization: `Bearer ${user.accessToken}` } });
  assert.equal(ownForget.statusCode, 204, ownForget.body);
});
