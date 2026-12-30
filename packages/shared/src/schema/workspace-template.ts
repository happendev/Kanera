import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { WorkspaceTemplateContent } from "../dto/workspaces.js";
import { iconText } from "./_icon-text.js";
import { clients } from "./client.js";
import { users } from "./user.js";

/**
 * An organisation's own starting points for new workspaces and standalone boards. `content` is a
 * snapshot in the shape `POST /workspaces` accepts, referring to everything by name, so it holds no
 * link to the workspace it was saved from or to those created from it. Not to be confused with
 * `checklist_template`, which is a reusable checklist inside one workspace.
 */
export const workspaceTemplates = pgTable(
  "workspace_template",
  {
    id: uuid("id").primaryKey().default(sql`uuidv7()`),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    icon: iconText("icon", "rocket").notNull().default("rocket"),
    content: jsonb("content").notNull().$type<WorkspaceTemplateContent>(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("workspace_templates_client_id_idx").on(t.clientId),
    index("workspace_templates_created_by_id_idx").on(t.createdById),
  ],
);

export type WorkspaceTemplateRow = typeof workspaceTemplates.$inferSelect;
