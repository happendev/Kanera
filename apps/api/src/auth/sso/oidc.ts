import type { SsoConnection } from "@kanera/shared/schema";
import { z } from "zod";
import * as oidc from "openid-client";
import { env } from "../../env.js";
import { outboundHttpClient } from "../../lib/outbound-http.js";
import { badRequest } from "../../lib/errors.js";
import { decryptSecret } from "../../lib/secrets.js";

/** Every organisation registers this one redirect URI with its IdP. */
export function ssoCallbackUrl(): string {
  // Served through the web origin's /api proxy, like the Google/Microsoft/GitHub callbacks.
  return `${env.API_PUBLIC_URL}/api/auth/sso/callback`;
}

type SsoConnectionCredentials = Pick<SsoConnection, "issuer" | "oidcClientId" | "oidcClientSecret" | "tokenAuthMethod">;

/** What Kanera keeps from an organisation IdP sign-in. */
export type SsoProfile = { subject: string; email: string | null; emailVerified: boolean; displayName: string | null };

/**
 * The issuer is chosen by an organisation admin, so every request it causes (discovery, JWKS, token)
 * goes through the SSRF-guarded outbound client: no redirects, bounded bodies, and a pinned address.
 */
const guardedFetch: oidc.CustomFetch = (url, options) => {
  const body = options.body;
  return outboundHttpClient.fetch(url, {
    method: options.method,
    headers: options.headers,
    redirect: options.redirect,
    signal: options.signal,
    body: body == null ? undefined
      : typeof body === "string" ? body
      : body instanceof URLSearchParams ? body.toString()
      : body instanceof Uint8Array ? Buffer.from(body)
      : body instanceof ArrayBuffer ? Buffer.from(new Uint8Array(body))
      // Streams are never produced for the grants used here.
      : (() => { throw new TypeError("unsupported identity provider request body"); })(),
  }, { policy: "sso", timeoutMs: 10_000, maxResponseBytes: 512 * 1024 });
};

function registeredClientAuth(server: oidc.ServerMetadata, preference: SsoConnectionCredentials["tokenAuthMethod"]) {
  // Retain POST for existing registrations when both are advertised. OIDC defaults to Basic
  // when discovery omits the list. An explicit registration setting takes precedence.
  const supported = server.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
  const method = preference ?? (supported.includes("client_secret_post") ? "client_secret_post" : "client_secret_basic");
  if (!supported.includes(method)) throw badRequest("The identity provider does not support this token endpoint authentication method.");
  return method === "client_secret_basic" ? oidc.ClientSecretBasic() : oidc.ClientSecretPost();
}

/**
 * Fetches the issuer's discovery document. Not cached: sign-in is rare per organisation, and a fresh
 * read picks up key rotation and endpoint changes without an invalidation path.
 */
export async function discoverSsoIssuer(connection: SsoConnectionCredentials): Promise<oidc.Configuration> {
  const config = await oidc.discovery(
    new URL(connection.issuer),
    connection.oidcClientId,
    { client_secret: decryptSecret(connection.oidcClientSecret) },
    (server, client, body, headers) => registeredClientAuth(server, connection.tokenAuthMethod)(server, client, body, headers),
    {
      [oidc.customFetch]: guardedFetch,
      // Local development and the E2E stub IdP speak plain http; production never does (the outbound
      // guard rejects http there regardless).
      ...(env.NODE_ENV !== "production" ? { execute: [oidc.allowInsecureRequests] } : {}),
    },
  );
  // Detect unsupported registration settings while saving, before a member attempts to sign in.
  registeredClientAuth(config.serverMetadata(), connection.tokenAuthMethod);
  return config;
}

export function ssoAuthorizationUrl(config: oidc.Configuration, params: { state: string; codeChallenge: string; nonce: string; loginHint: string }): URL {
  return oidc.buildAuthorizationUrl(config, {
    redirect_uri: ssoCallbackUrl(),
    scope: "openid email profile",
    response_type: "code",
    code_challenge: params.codeChallenge,
    code_challenge_method: "S256",
    state: params.state,
    nonce: params.nonce,
    // Saves typing the address twice on IdPs that honour it.
    login_hint: params.loginHint,
  });
}

export const ssoChallengeFor = oidc.calculatePKCECodeChallenge;
export const newSsoNonce = oidc.randomNonce;

/**
 * Redeems the code and validates the ID token (issuer, audience,
 * expiry, nonce). `callbackQuery` is the raw query string the IdP sent, forwarded whole so response
 * parameters such as RFC 9207 `iss` are checked too.
 */
export async function exchangeSsoCode(
  config: oidc.Configuration,
  callbackQuery: string,
  checks: { state: string; codeVerifier: string; nonce: string },
): Promise<SsoProfile> {
  const currentUrl = new URL(`${ssoCallbackUrl()}?${callbackQuery}`);
  const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: checks.codeVerifier,
    expectedState: checks.state,
    expectedNonce: checks.nonce,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims?.sub) throw new Error("identity provider returned no subject");
  // Code-flow providers may return scoped profile claims only at UserInfo. openid-client checks
  // its sub against the ID token and uses the same guarded transport as the token exchange.
  const profile = !claims.email && config.serverMetadata().userinfo_endpoint
    ? await oidc.fetchUserInfo(config, tokens.access_token, claims.sub)
    : claims;
  const email = z.email().max(254).safeParse(typeof profile.email === "string" ? profile.email.trim().toLowerCase() : null);
  const name = profile.name ?? claims.name;
  return {
    subject: claims.sub,
    email: email.success ? email.data : null,
    emailVerified: profile.email_verified === true,
    displayName: typeof name === "string" && name.trim() ? name.trim() : null,
  };
}
