import type { BrowserContextOptions } from "@playwright/test";
import ports from "../ports.json";

export const webOrigin = `http://localhost:${ports.web}`;

// Test-only identities are recreated for every test by the accounts fixture.
// Parallel workers share one stack, so each worker's identities live under their own email domains.
// A per-worker local part is not enough: sso.spec verifies its organisation's domain for SSO, and SSO
// matches whole domains, so a shared kanera.test would force SSO on every other worker's users while
// that spec runs. Worker 0 keeps the canonical domains.
export const TEST_PASSWORD = "Abc12345";
const workerIndex = process.env.TEST_PARALLEL_INDEX;
const workerLabel = workerIndex && workerIndex !== "0" ? `w${workerIndex}.` : "";
/** The domain this worker's own accounts use, and the one sso.spec verifies. */
export const userDomain = `${workerLabel}kanera.test`;
/** The cross-organisation guest's domain for this worker. */
export const externalDomain = `${workerLabel}external.test`;

export const users = {
  amelia: { email: `e2e-amelia@${userDomain}`, name: "Amelia Hart" },
  marcus: { email: `e2e-marcus@${userDomain}`, name: "Marcus Cole" },
  priya: { email: `e2e-priya@${userDomain}`, name: "Priya Nair" },
  maya: { email: `e2e-maya@${externalDomain}`, name: "Maya Chen" },
} as const;
export type TestUser = keyof typeof users;

// Relative dates and "today"/overdue views depend on the browser zone.
// Pin both so a run in CI and on a laptop in another zone render the same data.
export const contextDefaults = {
  baseURL: webOrigin,
  viewport: { width: 1440, height: 900 },
  timezoneId: "UTC",
  // The source language, so selectors read the copy as written (UK English) with no translation in
  // between. The app picks its language from the browser for accounts that never chose one.
  locale: "en-GB",
} satisfies BrowserContextOptions;
