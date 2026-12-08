import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { citext } from "./_citext.js";
import { valueIn } from "./_value-check.js";
import { clients } from "./client.js";
import { users } from "./user.js";

export const SSO_CLIENT_AUTH_METHODS = ["client_secret_basic", "client_secret_post"] as const;

/**
 * An organisation's own OpenID Connect identity provider (Okta, Entra ID, Google Workspace,
 * Keycloak...). One per organisation. A Pro feature on hosted; self-hosted has no plan gates.
 *
 * Unlike the deployment-wide Google/Microsoft/GitHub sign-in, the issuer here is chosen by an
 * organisation admin, so nothing it asserts is trusted beyond the email domains that organisation
 * has proven it owns (see `sso_domain`).
 */
export const ssoConnections = pgTable(
  "sso_connection",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    // Discovery base URL. A replacement issuer gets a fresh connection ID so old identity links,
    // sign-in attempts and refresh tokens cannot be used with the replacement.
    issuer: text("issuer").notNull(),
    oidcClientId: text("oidc_client_id").notNull(),
    // Null selects from discovery; a registration can require one method even if its issuer offers both.
    tokenAuthMethod: text("token_auth_method", { enum: SSO_CLIENT_AUTH_METHODS }),
    // encryptSecret() ciphertext; never returned to the web app.
    oidcClientSecret: text("oidc_client_secret").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    // Someone the IdP signs in with a verified-domain email who is not yet a member joins as a member
    // (seat permitting). Off: they need an invitation first.
    autoJoin: boolean("auto_join").notNull().default(false),
    // Members (not owners, not outside-domain members, not guests) must sign in through this IdP.
    requireSso: boolean("require_sso").notNull().default(false),
    lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sso_connection_client_uq").on(t.clientId),
    check("sso_connection_token_auth_method_ck", valueIn(t.tokenAuthMethod, SSO_CLIENT_AUTH_METHODS)),
  ],
);

export type SsoConnection = typeof ssoConnections.$inferSelect;

/**
 * An email domain an organisation claims for SSO, proven with a DNS TXT record. Verified domains
 * route "Continue with SSO" to the organisation's IdP and are the only addresses its IdP may vouch
 * for, so an organisation can never sign in (or auto-join) an address it does not control.
 */
export const ssoDomains = pgTable(
  "sso_domain",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    domain: citext("domain").notNull(),
    // Published by the admin as `_kanera-verification.<domain> TXT kanera-verification=<token>`.
    verificationToken: text("verification_token").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sso_domain_client_domain_uq").on(t.clientId, t.domain),
    // Any number of organisations may start claiming a domain; only one can hold it verified.
    uniqueIndex("sso_domain_verified_domain_uq").on(t.domain).where(sql`${t.verifiedAt} is not null`),
  ],
);

export type SsoDomain = typeof ssoDomains.$inferSelect;

/** A Kanera account's link to a subject at an organisation's IdP. */
export const userSsoIdentities = pgTable(
  "user_sso_identity",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => ssoConnections.id, { onDelete: "cascade" }),
    // The IdP's stable `sub`. Later sign-ins match on it, never on the email.
    subject: text("subject").notNull(),
    email: citext("email").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("user_sso_identity_subject_uq").on(t.connectionId, t.subject),
    uniqueIndex("user_sso_identity_user_uq").on(t.connectionId, t.userId),
    index("user_sso_identity_user_idx").on(t.userId),
  ],
);

export type UserSsoIdentity = typeof userSsoIdentities.$inferSelect;
