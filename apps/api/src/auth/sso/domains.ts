import { resolveTxt } from "node:dns/promises";
import { dto } from "@kanera/shared";
import { env } from "../../env.js";

/** The domain part of an address, lowercased; null for anything without one. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  return email.slice(at + 1).trim().toLowerCase();
}

export function ssoTxtRecord(domain: string, token: string): { name: string; value: string } {
  return { name: `${dto.SSO_DOMAIN_TXT_PREFIX}.${domain}`, value: `${dto.SSO_DOMAIN_TXT_VALUE_PREFIX}${token}` };
}

/** Replaceable in integration tests; E2E uses KANERA_TEST_DNS_TXT_URL instead. */
export const ssoDns = {
  async resolveTxt(name: string): Promise<string[]> {
    if (env.KANERA_TEST_DNS_TXT_URL && env.NODE_ENV !== "production") {
      const url = new URL(env.KANERA_TEST_DNS_TXT_URL);
      url.searchParams.set("name", name);
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      return res.ok ? await res.json() as string[] : [];
    }
    // A TXT record may be split into several strings; DNS clients concatenate them.
    return (await resolveTxt(name)).map((chunks) => chunks.join(""));
  },
};

/**
 * Whether the domain publishes this organisation's verification record. Lookup failures (NXDOMAIN,
 * timeouts) read as "not yet": the admin retries once DNS has propagated.
 */
export async function domainPublishesToken(domain: string, token: string): Promise<boolean> {
  const expected = ssoTxtRecord(domain, token);
  try {
    const records = await ssoDns.resolveTxt(expected.name);
    return records.some((record) => record.trim() === expected.value);
  } catch {
    return false;
  }
}
