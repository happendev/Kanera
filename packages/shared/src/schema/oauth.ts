import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { valueIn } from "./_value-check.js";
import { clients } from "./client.js";
import { users } from "./user.js";
import { workspaceApiKeys } from "./workspace-api-key.js";
import { workspaces } from "./workspace.js";

export const OAUTH_CLIENT_KINDS = ["public", "service"] as const;
export const OAUTH_TOKEN_KINDS = ["access", "refresh"] as const;
export const OAUTH_DEVICE_CODE_STATUSES = ["pending", "approved", "denied", "consumed"] as const;

export const oauthClients = pgTable("oauth_client", {
  clientId: text("client_id").primaryKey(),
  kind: text("kind", { enum: OAUTH_CLIENT_KINDS }).notNull(),
  name: text("name").notNull(),
  clientSecretHash: text("client_secret_hash"),
  redirectUris: text("redirect_uris").array().notNull().default(sql`'{}'::text[]`),
  grantTypes: text("grant_types").array().notNull(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  apiKeyId: uuid("api_key_id").references(() => workspaceApiKeys.id, { onDelete: "cascade" }),
  createdById: uuid("created_by_id").references(() => users.id, { onDelete: "cascade" }),
  maxScope: text("max_scope"),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("oauth_clients_kind_ck", valueIn(t.kind, OAUTH_CLIENT_KINDS)),
  index("oauth_clients_workspace_idx").on(t.workspaceId, t.createdAt),
  index("oauth_clients_creator_idx").on(t.createdById, t.createdAt),
  index("oauth_clients_revoked_at_idx")
    .on(t.revokedAt)
    .where(sql`${t.revokedAt} is not null`),
]);

export const oauthGrants = pgTable("oauth_grant", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  clientId: text("client_id").notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Distinct from clientId (the OAuth application's id): this records the Kanera organisation in
  // which a personal grant was authorized and provides its default context. The user's live
  // memberships, not this issuance value, determine which organisations the grant can access.
  orgClientId: uuid("org_client_id").notNull().references(() => clients.id),
  scopes: text("scopes").array().notNull(),
  // OAuth grants are bound to one protected resource. The binding migration revokes pre-binding
  // credentials so every surviving and newly issued row can enforce this at the database layer.
  resource: text("resource").notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("oauth_grants_user_idx").on(t.userId, t.createdAt),
  index("oauth_grants_client_idx").on(t.clientId, t.createdAt),
  index("oauth_grants_revoked_at_idx")
    .on(t.revokedAt)
    .where(sql`${t.revokedAt} is not null`),
]);

export const oauthAuthorizationCodes = pgTable("oauth_authorization_code", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  codeHash: text("code_hash").notNull().unique(),
  clientId: text("client_id").notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
  grantId: uuid("grant_id").notNull().references(() => oauthGrants.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scopes: text("scopes").array().notNull(),
  resource: text("resource").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("oauth_codes_client_idx").on(t.clientId, t.createdAt),
  index("oauth_codes_grant_idx").on(t.grantId),
]);

export const oauthDeviceCodes = pgTable("oauth_device_code", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  deviceCodeHash: text("device_code_hash").notNull(),
  userCodeHash: text("user_code_hash").notNull(),
  clientId: text("client_id").notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
  grantId: uuid("grant_id").references(() => oauthGrants.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  scopes: text("scopes").array().notNull(),
  resource: text("resource").notNull(),
  status: text("status", { enum: OAUTH_DEVICE_CODE_STATUSES }).notNull().default("pending"),
  pollingInterval: integer("polling_interval").notNull(),
  lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("oauth_device_codes_status_ck", valueIn(t.status, OAUTH_DEVICE_CODE_STATUSES)),
  uniqueIndex("oauth_device_codes_device_code_uidx").on(t.deviceCodeHash),
  uniqueIndex("oauth_device_codes_user_code_uidx").on(t.userCodeHash),
  index("oauth_device_codes_client_idx").on(t.clientId, t.createdAt),
  index("oauth_device_codes_user_idx").on(t.userId, t.createdAt),
  index("oauth_device_codes_expiry_idx").on(t.expiresAt),
]);

export const oauthTokens = pgTable("oauth_token", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`),
  kind: text("kind", { enum: OAUTH_TOKEN_KINDS }).notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  clientId: text("client_id").notNull().references(() => oauthClients.clientId, { onDelete: "cascade" }),
  grantId: uuid("grant_id").references(() => oauthGrants.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  apiKeyId: uuid("api_key_id").references(() => workspaceApiKeys.id, { onDelete: "cascade" }),
  familyId: uuid("family_id").notNull(),
  scopes: text("scopes").array().notNull(),
  resource: text("resource").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check("oauth_tokens_kind_ck", valueIn(t.kind, OAUTH_TOKEN_KINDS)),
  index("oauth_tokens_family_idx").on(t.familyId),
  index("oauth_tokens_user_idx").on(t.userId, t.createdAt),
  index("oauth_tokens_api_key_idx").on(t.apiKeyId, t.createdAt),
  index("oauth_tokens_grant_idx")
    .on(t.grantId)
    .where(sql`${t.grantId} is not null`),
  index("oauth_tokens_expiry_idx").on(t.expiresAt),
  index("oauth_tokens_revoked_at_idx")
    .on(t.revokedAt)
    .where(sql`${t.revokedAt} is not null`),
]);

export type OauthClient = typeof oauthClients.$inferSelect;
