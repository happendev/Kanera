import { z } from "zod";
import { SSO_CLIENT_AUTH_METHODS } from "../schema/sso.js";
import { LOCALES } from "../locales.js";
import { providerSignInBeginBody } from "./auth.js";

// A bare registrable email domain: lowercase labels with at least one dot, no scheme, port or path.
export const ssoDomainName = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/);

/** DNS record an admin publishes to prove an email domain. */
export const SSO_DOMAIN_TXT_PREFIX = "_kanera-verification";
export const SSO_DOMAIN_TXT_VALUE_PREFIX = "kanera-verification=";

export const ssoBeginBody = providerSignInBeginBody
  .pick({ returnUrl: true, inviteToken: true, analyticsAttribution: true })
  .extend({
    email: z.email().max(254),
    locale: z.enum(LOCALES).optional(),
  });
export type SsoBeginBody = z.infer<typeof ssoBeginBody>;

export const ssoConnectionBody = z.object({
  issuer: z.url({ protocol: /^https?$/ }).max(2048),
  clientId: z.string().trim().min(1).max(512),
  tokenAuthMethod: z.enum(SSO_CLIENT_AUTH_METHODS).nullable().optional(),
  // Required when creating the connection or changing its issuer or client ID; omitted keeps the stored secret.
  clientSecret: z.string().min(1).max(2048).optional(),
  enabled: z.boolean(),
  autoJoin: z.boolean(),
  requireSso: z.boolean(),
});
export type SsoConnectionBody = z.infer<typeof ssoConnectionBody>;

export const ssoDomainBody = z.object({ domain: ssoDomainName });
export type SsoDomainBody = z.infer<typeof ssoDomainBody>;

// The account email of the member whose link to the IdP an admin is clearing.
export const ssoResetLinkBody = z.object({ email: z.email().max(254) });
export type SsoResetLinkBody = z.infer<typeof ssoResetLinkBody>;

export const ssoDomainParams = z.object({ domainId: z.uuid() });

export const ssoDomainResponse = z.object({
  id: z.string(),
  domain: z.string(),
  verifiedAt: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  // The TXT record to publish, shown until the domain is verified.
  txtName: z.string(),
  txtValue: z.string(),
});
export type SsoDomainResponse = z.infer<typeof ssoDomainResponse>;

export const ssoSettingsResponse = z.object({
  // False on hosted organisations without Pro. Existing settings are still returned so an admin
  // can see (and remove) them after a downgrade; sign-in and enforcement are off meanwhile.
  available: z.boolean(),
  // The redirect URI admins register with their IdP; the same for every organisation.
  redirectUri: z.string(),
  connection: z.object({
    issuer: z.string(),
    clientId: z.string(),
    tokenAuthMethod: z.enum(SSO_CLIENT_AUTH_METHODS).nullable(),
    enabled: z.boolean(),
    autoJoin: z.boolean(),
    requireSso: z.boolean(),
    lastSignInAt: z.string().nullable(),
  }).nullable(),
  domains: z.array(ssoDomainResponse),
  // Whether this admin's own session already came through the organisation's IdP. Admins who are not
  // owners may only turn Require SSO on from such a session, so they cannot lock themselves out.
  signedInWithSso: z.boolean(),
});
export type SsoSettingsResponse = z.infer<typeof ssoSettingsResponse>;
