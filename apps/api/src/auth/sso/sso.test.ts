import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { env } from "../../env.js";
import { assertSsoIssuerUrlAllowed } from "../../lib/ssrf.js";
import { domainPublishesToken, emailDomain, ssoDns } from "./domains.js";
import { ssoAvailableForPlan } from "./policy.js";

// Failure modes covered here, which E2E cannot reach: its stub DNS returns whole records and its
// issuer is plain-http localhost, allowed only outside production.
// - A TXT record split into chunks, or published beside other records, must still verify; a lookup
//   error must read as "not yet" rather than a 500.
// - A domain is the trust boundary for SSO, so `emailDomain` must not match a malformed address.
// - In production an issuer URL must not point at plain http, credentials, metadata addresses or
//   localhost on hosted; self-hosted may use a private-network IdP.
// - SSO is a Pro feature on hosted and ungated on self-hosted.

test("emailDomain returns the lowercased domain and rejects addresses without one", () => {
  assert.equal(emailDomain("Priya@Example.COM"), "example.com");
  assert.equal(emailDomain("odd@name@example.com"), "example.com");
  for (const bad of ["example.com", "@example.com", "priya@"]) assert.equal(emailDomain(bad), null, bad);
});

test("domainPublishesToken matches the exact verification value among other and split records", async (t) => {
  const records = new Map<string, string[]>();
  t.after(() => mock.restoreAll());
  mock.method(ssoDns, "resolveTxt", async (name: string) => records.get(name) ?? []);

  assert.equal(await domainPublishesToken("example.com", "tok"), false);

  records.set("_kanera-verification.example.com", ["v=spf1 -all", "kanera-verification=other"]);
  assert.equal(await domainPublishesToken("example.com", "tok"), false);

  // resolveTxt joins a record's chunks, so a split record arrives whole.
  records.set("_kanera-verification.example.com", ["v=spf1 -all", " kanera-verification=tok "]);
  assert.equal(await domainPublishesToken("example.com", "tok"), true);
  // The record is read from the verified domain's own name, never a parent or sibling.
  assert.equal(await domainPublishesToken("sub.example.com", "tok"), false);
});

test("domainPublishesToken treats lookup failures as not yet published", async (t) => {
  t.after(() => mock.restoreAll());
  mock.method(ssoDns, "resolveTxt", async () => {
    throw Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" });
  });
  assert.equal(await domainPublishesToken("example.com", "tok"), false);
});

test("assertSsoIssuerUrlAllowed limits production issuers to safe https URLs", (t) => {
  const previous = { node: env.NODE_ENV, mode: env.KANERA_DEPLOYMENT_MODE };
  t.after(() => {
    env.NODE_ENV = previous.node;
    env.KANERA_DEPLOYMENT_MODE = previous.mode;
  });
  env.NODE_ENV = "production";
  env.KANERA_DEPLOYMENT_MODE = "hosted";

  assert.doesNotThrow(() => assertSsoIssuerUrlAllowed("https://login.example.com/tenant/v2.0"));
  for (const url of [
    "http://login.example.com",
    "https://user:pass@login.example.com",
    "https://login.example.com/#frag",
    "https://169.254.169.254/latest",
    "https://10.0.0.5/realms/acme",
    "https://localhost/oidc",
    "not a url",
  ]) {
    assert.throws(() => assertSsoIssuerUrlAllowed(url), /identity provider/, url);
  }

  // A self-hosted install may run its IdP on the private network, but never at a metadata address.
  env.KANERA_DEPLOYMENT_MODE = "self_hosted";
  assert.doesNotThrow(() => assertSsoIssuerUrlAllowed("https://10.0.0.5/realms/acme"));
  assert.throws(() => assertSsoIssuerUrlAllowed("https://169.254.169.254/latest"));
  assert.throws(() => assertSsoIssuerUrlAllowed("http://10.0.0.5/realms/acme"));
});

test("ssoAvailableForPlan gates hosted organisations on Pro and leaves self-hosted ungated", (t) => {
  const previous = env.KANERA_DEPLOYMENT_MODE;
  t.after(() => {
    env.KANERA_DEPLOYMENT_MODE = previous;
  });
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  assert.equal(ssoAvailableForPlan("paid", "active"), true);
  assert.equal(ssoAvailableForPlan("paid", "trialing"), true);
  assert.equal(ssoAvailableForPlan("free", "active"), false);
  assert.equal(ssoAvailableForPlan("free", null), false);
  assert.equal(ssoAvailableForPlan(null, null), false);

  env.KANERA_DEPLOYMENT_MODE = "self_hosted";
  assert.equal(ssoAvailableForPlan("free", null), true);
});
