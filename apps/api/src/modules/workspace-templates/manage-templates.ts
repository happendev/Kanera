import {
  WORKSPACE_TEMPLATE_LIMIT,
  workspaceTemplateContent,
  type CreateWorkspaceTemplateBody,
  type ReplaceWorkspaceTemplateContentBody,
  type SavedWorkspaceTemplate,
  type UpdateWorkspaceTemplateBody,
  type WorkspaceTemplateDetail,
  type WorkspaceTemplatePreview,
  type WorkspaceTemplateSummary,
} from "@kanera/shared/dto";
import { workspaceTemplates, type WorkspaceTemplateRow } from "@kanera/shared/schema";
import { and, asc, count, eq, sql } from "drizzle-orm";
import type { AuthClaims } from "../../auth/plugin.js";
import { db, type Tx } from "../../db.js";
import { recordActivity } from "../../lib/activity.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { assertCustomTemplatesAllowed, lockTenant } from "../../lib/tier-limits.js";
import { buildTemplate, templateCounts } from "./build-template.js";

const ownTemplate = (clientId: string, id: string) => and(eq(workspaceTemplates.id, id), eq(workspaceTemplates.clientId, clientId));

function toSummary({ content, ...row }: WorkspaceTemplateRow): WorkspaceTemplateSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    icon: row.icon,
    listNames: content.lists.map((list) => list.name),
    counts: templateCounts(content),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const sectionCount = (section: string) => sql<number>`jsonb_array_length(${workspaceTemplates.content} -> ${sql.raw(`'${section}'`)})`;

/** Summaries are worked out in the database, so listing never reads up to 50 templates' cards. */
export async function listWorkspaceTemplates(clientId: string): Promise<WorkspaceTemplateSummary[]> {
  return db.select({
    id: workspaceTemplates.id,
    name: workspaceTemplates.name,
    description: workspaceTemplates.description,
    icon: workspaceTemplates.icon,
    listNames: sql<string[]>`jsonb_path_query_array(${workspaceTemplates.content}, '$.lists[*].name')`,
    counts: {
      lists: sectionCount("lists"),
      customFields: sectionCount("customFields"),
      labels: sectionCount("labels"),
      checklistTemplates: sectionCount("checklistTemplates"),
      automations: sectionCount("automations"),
      cards: sectionCount("cards"),
    },
    createdAt: workspaceTemplates.createdAt,
    updatedAt: workspaceTemplates.updatedAt,
  })
    .from(workspaceTemplates)
    .where(eq(workspaceTemplates.clientId, clientId))
    .orderBy(asc(sql`lower(${workspaceTemplates.name})`), asc(workspaceTemplates.id));
}

export async function loadWorkspaceTemplate(clientId: string, id: string): Promise<WorkspaceTemplateDetail> {
  const [row] = await db.select().from(workspaceTemplates).where(ownTemplate(clientId, id)).limit(1);
  if (!row) throw notFound("template not found");
  // Parsed on the way out as well, so a template saved by an older version gains today's defaults.
  return { ...toSummary(row), content: workspaceTemplateContent.parse(row.content) };
}

export async function previewWorkspaceTemplate(source: ReplaceWorkspaceTemplateContentBody): Promise<WorkspaceTemplatePreview> {
  const { content, leftOut } = await buildTemplate(source);
  return { counts: templateCounts(content), leftOut };
}

// Templates belong to the organisation and no page keeps them open, so changes are audited but
// need no realtime event: dialogs load the list each time they open.
function recordTemplateActivity(tx: Tx, auth: AuthClaims, template: { id: string; name: string }, action: "created" | "updated" | "deleted", payload: Record<string, unknown> = {}) {
  return recordActivity(tx, {
    boardId: null, workspaceId: null, clientId: auth.cid, actorId: auth.sub,
    entityType: "workspaceTemplate", entityId: template.id, action, payload: { name: template.name, ...payload },
  });
}

export async function createWorkspaceTemplate({ auth, body }: { auth: AuthClaims; body: CreateWorkspaceTemplateBody }): Promise<SavedWorkspaceTemplate> {
  const { content, leftOut } = await buildTemplate(body);
  return db.transaction(async (tx) => {
    // The lock also serialises the count below against another save in this organisation.
    await lockTenant(auth.cid, tx);
    await assertCustomTemplatesAllowed(auth.cid, tx);
    const [saved] = await tx.select({ count: count() }).from(workspaceTemplates).where(eq(workspaceTemplates.clientId, auth.cid));
    if (saved!.count >= WORKSPACE_TEMPLATE_LIMIT) {
      throw badRequest(`Organisations can have up to ${WORKSPACE_TEMPLATE_LIMIT} saved templates. Delete or replace one first.`);
    }
    const [row] = await tx.insert(workspaceTemplates)
      .values({ clientId: auth.cid, name: body.name, description: body.description, icon: body.icon, content, createdById: auth.sub })
      .returning();
    await recordTemplateActivity(tx, auth, row!, "created", { sourceWorkspaceId: body.workspaceId });
    return { template: toSummary(row!), leftOut };
  });
}

export async function replaceWorkspaceTemplateContent({ auth, id, body }: { auth: AuthClaims; id: string; body: ReplaceWorkspaceTemplateContentBody }): Promise<SavedWorkspaceTemplate> {
  const { content, leftOut } = await buildTemplate(body);
  return db.transaction(async (tx) => {
    const [row] = await tx.update(workspaceTemplates).set({ content, updatedAt: new Date() }).where(ownTemplate(auth.cid, id)).returning();
    if (!row) throw notFound("template not found");
    await recordTemplateActivity(tx, auth, row, "updated", { contentReplaced: true, sourceWorkspaceId: body.workspaceId });
    return { template: toSummary(row), leftOut };
  });
}

export async function updateWorkspaceTemplate({ auth, id, body }: { auth: AuthClaims; id: string; body: UpdateWorkspaceTemplateBody }): Promise<WorkspaceTemplateSummary> {
  return db.transaction(async (tx) => {
    const [row] = await tx.update(workspaceTemplates).set({ ...body, updatedAt: new Date() }).where(ownTemplate(auth.cid, id)).returning();
    if (!row) throw notFound("template not found");
    await recordTemplateActivity(tx, auth, row, "updated", { fields: Object.keys(body) });
    return toSummary(row);
  });
}

export async function deleteWorkspaceTemplate({ auth, id }: { auth: AuthClaims; id: string }): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(workspaceTemplates).where(ownTemplate(auth.cid, id)).returning({ id: workspaceTemplates.id, name: workspaceTemplates.name });
    if (!row) throw notFound("template not found");
    await recordTemplateActivity(tx, auth, row, "deleted");
  });
}
