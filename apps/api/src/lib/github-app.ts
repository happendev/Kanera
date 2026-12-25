import type { GitHubInstalledRepository } from "@kanera/shared/schema";
import { createPrivateKey, sign } from "node:crypto";
import { env } from "../env.js";
import { ExpiringCache } from "./expiring-cache.js";

const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2026-03-10";
const TOKEN_REFRESH_SKEW_MS = 60_000; // 60 seconds

const installationTokenCache = new ExpiringCache<string>(1_000);
const inFlightInstallationTokens = new Map<string, Promise<string | null>>();

export type GitHubAppCredentials = {
  appId: string;
  appSlug: string;
  privateKey: string;
  // OAuth client credentials; present when the App can verify user authorization during install.
  clientId?: string | null;
  clientSecret?: string | null;
};

export type GitHubInstallationInfo = {
  installationId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  repositories: GitHubInstalledRepository[];
};

export function githubAppConfigured(): boolean {
  return Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_SLUG && env.GITHUB_APP_PRIVATE_KEY);
}

export function envGitHubAppCredentials(): GitHubAppCredentials | null {
  if (!githubAppConfigured()) return null;
  return {
    appId: env.GITHUB_APP_ID!,
    appSlug: env.GITHUB_APP_SLUG!,
    privateKey: env.GITHUB_APP_PRIVATE_KEY!,
    clientId: env.GITHUB_APP_CLIENT_ID ?? null,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET ?? null,
  };
}

export function githubUserAuthorizationConfigured(credentials: GitHubAppCredentials | null): credentials is GitHubAppCredentials & { clientId: string; clientSecret: string } {
  return Boolean(credentials?.clientId && credentials.clientSecret);
}

export function githubAppInstallUrl(credentials: Pick<GitHubAppCredentials, "appSlug"> | null = envGitHubAppCredentials()): string | null {
  return credentials?.appSlug ? `https://github.com/apps/${encodeURIComponent(credentials.appSlug)}/installations/new` : null;
}

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function githubPrivateKey(credentials: GitHubAppCredentials): string {
  return credentials.privateKey.replace(/\\n/g, "\n");
}

function createGitHubAppJwt(credentials = envGitHubAppCredentials(), nowMs = Date.now()): string {
  if (!credentials) {
    throw new Error("GitHub App is not configured");
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  const header = base64urlJson({ alg: "RS256", typ: "JWT" });
  const payload = base64urlJson({
    iat: nowSeconds - 60,
    exp: nowSeconds + 9 * 60,
    iss: credentials.appId,
  });
  const body = `${header}.${payload}`;
  const key = createPrivateKey(githubPrivateKey(credentials));
  const signature = sign("RSA-SHA256", Buffer.from(body), key).toString("base64url");
  return `${body}.${signature}`;
}

async function githubJson<T>(path: string, token?: string, init: RequestInit = {}): Promise<T | null> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/vnd.github+json");
  headers.set("X-GitHub-Api-Version", GITHUB_API_VERSION);
  headers.set("User-Agent", "Kanera");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`${GITHUB_API}${path}`, { ...init, headers });
  if (!response.ok) return null;
  return response.json() as Promise<T>;
}

export async function createInstallationAccessToken(installationId: string, credentials = envGitHubAppCredentials()): Promise<string | null> {
  if (!credentials) return null;

  const cacheKey = `${credentials.appId}:${installationId}`;
  const cached = installationTokenCache.get(cacheKey);
  if (cached) return cached;

  const existing = inFlightInstallationTokens.get(cacheKey);
  if (existing) return existing;

  const pending = (async () => {
    const jwt = createGitHubAppJwt(credentials);
    const response = await githubJson<{ token: string; expires_at: string }>(
      `/app/installations/${installationId}/access_tokens`,
      jwt,
      { method: "POST" },
    );
    if (!response?.token) return null;

    installationTokenCache.set(cacheKey, response.token, new Date(response.expires_at).getTime() - TOKEN_REFRESH_SKEW_MS);
    return response.token;
  })().finally(() => {
    inFlightInstallationTokens.delete(cacheKey);
  });

  inFlightInstallationTokens.set(cacheKey, pending);
  return pending;
}

type GitHubInstallationApiResponse = {
  id: number;
  account?: { login?: string; type?: string };
  repository_selection?: string;
};

type GitHubInstallationRepositoriesResponse = {
  repositories?: Array<{
    name: string;
    full_name: string;
    private: boolean;
    owner?: { login?: string };
  }>;
};

export async function loadInstallationInfo(installationId: string, credentials = envGitHubAppCredentials()): Promise<GitHubInstallationInfo | null> {
  if (!credentials) return null;
  const appJwt = createGitHubAppJwt(credentials);
  const installation = await githubJson<GitHubInstallationApiResponse>(`/app/installations/${installationId}`, appJwt);
  if (!installation?.account?.login) return null;

  const token = await createInstallationAccessToken(installationId, credentials);
  const reposResponse = token
    ? await githubJson<GitHubInstallationRepositoriesResponse>("/installation/repositories?per_page=100", token)
    : null;
  const repositories = (reposResponse?.repositories ?? []).map((repo) => ({
    owner: repo.owner?.login ?? repo.full_name.split("/")[0] ?? installation.account!.login!,
    name: repo.name,
    fullName: repo.full_name,
    private: repo.private,
  }));

  return {
    installationId: String(installation.id),
    accountLogin: installation.account.login,
    accountType: installation.account.type ?? "Organization",
    repositorySelection: installation.repository_selection ?? "selected",
    repositories,
  };
}

export async function githubApi<T>(path: string, token?: string): Promise<T | null> {
  return githubJson<T>(path, token);
}

export type GitHubManifestConversionResponse = {
  id: number;
  slug: string;
  pem: string;
  client_id?: string;
  client_secret?: string;
  webhook_secret?: string;
  html_url?: string;
};

/**
 * Exchange the `code` GitHub appends to the post-install redirect (when the App requests user
 * authorization during installation) for a user access token. Returns null when GitHub rejects
 * the code, including replayed or expired codes.
 */
export async function exchangeGitHubUserCode(code: string, credentials: GitHubAppCredentials): Promise<string | null> {
  if (!githubUserAuthorizationConfigured(credentials)) return null;
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "Kanera" },
    body: JSON.stringify({ client_id: credentials.clientId, client_secret: credentials.clientSecret, code }),
  });
  if (!response.ok) return null;
  const payload = (await response.json().catch(() => null)) as { access_token?: string; error?: string } | null;
  return payload?.access_token && !payload.error ? payload.access_token : null;
}

type GitHubUserInstallationsResponse = { installations?: Array<{ id: number }> };

/**
 * True when the authenticated GitHub user can see `installationId` in `GET /user/installations`.
 * This is what ties an installation to the person binding it: installation ids are small sequential
 * integers and the App can read any of its installations, so the App JWT alone proves nothing
 * about who is asking.
 */
export async function githubUserCanAccessInstallation(userToken: string, installationId: string): Promise<boolean> {
  for (let page = 1; page <= 5; page += 1) {
    const response = await githubJson<GitHubUserInstallationsResponse>(`/user/installations?per_page=100&page=${page}`, userToken);
    const installations = response?.installations ?? [];
    if (installations.some((installation) => String(installation.id) === installationId)) return true;
    if (installations.length < 100) return false;
  }
  return false;
}

export async function convertGitHubManifest(code: string): Promise<GitHubManifestConversionResponse | null> {
  return githubJson<GitHubManifestConversionResponse>(`/app-manifests/${encodeURIComponent(code)}/conversions`, undefined, {
    method: "POST",
  });
}
