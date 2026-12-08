// Stub OpenID Connect identity provider and DNS TXT source for organisation SSO tests.
//
// The API is configured with KANERA_TEST_DNS_TXT_URL=<origin>/dns, and an organisation points its
// SSO issuer at <origin>/oidc. Tests steer it through /control:
//   POST /control/dns       { name, values }           publishes TXT records
//   POST /control/identity  { email, sub?, name? }     the next sign-in for that login_hint
//                                                      returns this identity instead
//   POST /control/reset                                 forgets both
// Without an override, /authorize signs in `login_hint` as itself (sub "sub:<email>").
// The authorize step redirects straight back, like an IdP with an existing session.
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.env.OIDC_STUB_PORT ?? process.argv[2] ?? 3114);
const origin = `http://localhost:${port}`;

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = "stub-key";
const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };

const dns = new Map();
const identities = new Map();
const codes = new Map();
const profiles = new Map();

const b64url = (value) => Buffer.from(value).toString("base64url");

function signIdToken(claims) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const payload = b64url(JSON.stringify(claims));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKey).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

function clientCredentials(req, form) {
  const basic = req.headers.authorization?.match(/^Basic (.+)$/)?.[1];
  if (basic) {
    const [id, secret] = Buffer.from(basic, "base64").toString("utf8").split(":").map(decodeURIComponent);
    return { id, secret };
  }
  return { id: form.get("client_id"), secret: form.get("client_secret") };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", origin);
  // Model Basic-only and POST-only issuers, plus a Basic registration at a provider offering both.
  const path = url.pathname.replace(/^\/oidc-(?:alt|mixed)(?=\/)/, "/oidc");
  const alternate = url.pathname.startsWith("/oidc-alt/");
  const mixed = url.pathname.startsWith("/oidc-mixed/");
  const issuer = origin + "/" + url.pathname.split("/")[1];
  try {
    if (url.pathname === "/health") return json(res, 200, { ok: true });

    if (url.pathname === "/dns") return json(res, 200, dns.get(url.searchParams.get("name")) ?? []);

    if (req.method === "POST" && url.pathname === "/control/dns") {
      const { name, values } = JSON.parse(await readBody(req));
      dns.set(name, values);
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/control/identity") {
      const { loginHint, email, sub, name, verified = true, userInfoOnly, userInfoSubject } = JSON.parse(await readBody(req));
      identities.set(loginHint, { email, sub: sub ?? `sub:${email}`, name: name ?? null, verified, userInfoOnly, userInfoSubject });
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/control/reset") {
      dns.clear();
      identities.clear();
      profiles.clear();
      codes.clear();
      return json(res, 200, { ok: true });
    }

    if (path === "/oidc/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        userinfo_endpoint: `${issuer}/userinfo`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: mixed ? ["client_secret_post", "client_secret_basic"] : [alternate ? "client_secret_post" : "client_secret_basic"],
        scopes_supported: ["openid", "email", "profile"],
      });
    }
    if (path === "/oidc/userinfo") {
      const profile = profiles.get(req.headers.authorization);
      return profile ? json(res, 200, profile) : json(res, 401, { error: "invalid_token" });
    }
    if (path === "/oidc/jwks") return json(res, 200, { keys: [jwk] });

    if (path === "/oidc/authorize") {
      const p = url.searchParams;
      const redirect = new URL(p.get("redirect_uri"));
      const hint = p.get("login_hint") ?? "";
      const identity = identities.get(hint) ?? { email: hint, sub: `sub:${hint}`, name: null, verified: true };
      identities.delete(hint);
      const code = randomBytes(16).toString("base64url");
      codes.set(code, {
        identity, issuer,
        clientId: p.get("client_id"),
        nonce: p.get("nonce"),
        challenge: p.get("code_challenge"),
        redirectUri: p.get("redirect_uri"),
      });
      redirect.searchParams.set("code", code);
      redirect.searchParams.set("state", p.get("state") ?? "");
      res.writeHead(302, { location: redirect.toString() });
      return res.end();
    }

    if (req.method === "POST" && path === "/oidc/token") {
      const form = new URLSearchParams(await readBody(req));
      const grant = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      const client = clientCredentials(req, form);
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (!grant || grant.issuer !== issuer || Boolean(req.headers.authorization) === alternate || grant.challenge !== challenge || grant.redirectUri !== form.get("redirect_uri")
        || grant.clientId !== client.id || client.secret !== "stub-secret") {
        return json(res, 400, { error: "invalid_grant" });
      }
      const now = Math.floor(Date.now() / 1000);
      const accessToken = randomBytes(16).toString("base64url");
      const emailClaims = { email: grant.identity.email, email_verified: grant.identity.verified };
      profiles.set(`Bearer ${accessToken}`, { ...emailClaims, sub: grant.identity.userInfoSubject ?? grant.identity.sub });
      return json(res, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 300,
        id_token: signIdToken({
          iss: issuer,
          aud: grant.clientId,
          sub: grant.identity.sub,
          ...(grant.identity.userInfoOnly ? {} : emailClaims),
          ...(grant.identity.name ? { name: grant.identity.name } : {}),
          nonce: grant.nonce,
          iat: now,
          exp: now + 300,
        }),
      });
    }

    res.writeHead(404).end();
  } catch (err) {
    json(res, 500, { error: String(err) });
  }
});

server.listen(port, () => console.log(`oidc stub listening on ${origin}`));
