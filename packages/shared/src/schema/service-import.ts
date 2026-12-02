import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { valueIn } from "./_value-check.js";
import { clients } from "./client.js";
import { users } from "./user.js";
import { workspaces } from "./workspace.js";

/** Every place a board can be imported from; analytics, the completion email and the wizard share it. */
export const IMPORT_SOURCES = ["trello", "kanera", "csv", "excel", "azure-devops", "clickup", "github"] as const;
export type ImportSourceName = (typeof IMPORT_SOURCES)[number];

/** Sources read live from another service's API with a user-supplied token rather than a file. */
export const SERVICE_IMPORT_PROVIDERS = ["azure-devops", "clickup", "github"] as const;
export type ServiceImportProvider = (typeof SERVICE_IMPORT_PROVIDERS)[number];

export const SERVICE_IMPORT_STATUSES = ["analyzing", "ready", "importing", "completed", "failed"] as const;
export type ServiceImportStatus = (typeof SERVICE_IMPORT_STATUSES)[number];

/**
 * A board read from a connected service, normalised into a Kanera board archive by a background
 * analysis (rate-limited APIs can take minutes). The access token is never stored: analysis holds it
 * in memory, and commit receives it again in a header for authenticated attachment downloads.
 */
export const serviceImports = pgTable(
  "service_import",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    createdById: uuid("created_by_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    provider: text("provider", { enum: SERVICE_IMPORT_PROVIDERS }).notNull(),
    status: text("status", { enum: SERVICE_IMPORT_STATUSES }).notNull().default("analyzing"),
    /** Human description of what was read, e.g. "contoso / Fabrikam Fiber". */
    sourceName: text("source_name").notNull(),
    /** Null until background analysis finishes. */
    manifest: jsonb("manifest"),
    source: jsonb("source"),
    mappings: jsonb("mappings"),
    /** Analysis progress while analyzing, then the import summary once completed. */
    result: jsonb("result"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("service_imports_provider_ck", valueIn(t.provider, SERVICE_IMPORT_PROVIDERS)),
    check("service_imports_status_ck", valueIn(t.status, SERVICE_IMPORT_STATUSES)),
    index("service_import_workspace_created_at_idx").on(t.workspaceId, t.createdAt),
  ],
);

export type ServiceImport = typeof serviceImports.$inferSelect;
