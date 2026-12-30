import { dto } from "@kanera/shared";
import type { FastifyInstance } from "fastify";
import type { AuthClaims } from "../../auth/plugin.js";
import { assertOrgRole, assertWorkspaceAccess } from "../../lib/access.js";
import { assertCustomTemplatesAllowed } from "../../lib/tier-limits.js";
import {
  createWorkspaceTemplate,
  deleteWorkspaceTemplate,
  listWorkspaceTemplates,
  loadWorkspaceTemplate,
  previewWorkspaceTemplate,
  replaceWorkspaceTemplateContent,
  updateWorkspaceTemplate,
} from "./manage-templates.js";

/**
 * Saving needs an admin of the organisation that owns the workspace. The role is checked second
 * because a personal API key only takes on that organisation, and the role held there, once the
 * workspace is resolved. Checking first would let an admin of one organisation save templates for
 * another where they only administer a workspace.
 */
async function assertTemplateSource(auth: AuthClaims, workspaceId: string) {
  await assertWorkspaceAccess(auth, workspaceId, "admin");
  assertOrgRole(auth, "admin");
}

/**
 * An organisation's own workspace templates, for its owners and admins. On hosted plans saving and
 * using them needs Pro. After a downgrade they stay listed and can still be renamed or deleted, so
 * nothing is lost and upgrading again brings them back.
 */
export async function workspaceTemplateRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/workspace-templates", async (req) => {
    assertOrgRole(req.auth, "admin");
    return listWorkspaceTemplates(req.auth.cid);
  });

  app.get("/workspace-templates/:id", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    assertOrgRole(req.auth, "admin");
    await assertCustomTemplatesAllowed(req.auth.cid);
    return loadWorkspaceTemplate(req.auth.cid, id);
  });

  app.get("/workspaces/:id/template-preview", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const { cardsFromBoardId } = dto.workspaceTemplatePreviewQuery.parse(req.query ?? {});
    await assertTemplateSource(req.auth, id);
    await assertCustomTemplatesAllowed(req.auth.cid);
    return previewWorkspaceTemplate({ workspaceId: id, cardsFromBoardId });
  });

  app.post("/workspace-templates", async (req, reply) => {
    const body = dto.createWorkspaceTemplateBody.parse(req.body);
    await assertTemplateSource(req.auth, body.workspaceId);
    await assertCustomTemplatesAllowed(req.auth.cid);
    return reply.status(201).send(await createWorkspaceTemplate({ auth: req.auth, body }));
  });

  app.put("/workspace-templates/:id/content", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.replaceWorkspaceTemplateContentBody.parse(req.body);
    await assertTemplateSource(req.auth, body.workspaceId);
    await assertCustomTemplatesAllowed(req.auth.cid);
    return replaceWorkspaceTemplateContent({ auth: req.auth, id, body });
  });

  app.patch("/workspace-templates/:id", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    assertOrgRole(req.auth, "admin");
    const body = dto.updateWorkspaceTemplateBody.parse(req.body);
    return updateWorkspaceTemplate({ auth: req.auth, id, body });
  });

  app.delete("/workspace-templates/:id", async (req, reply) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    assertOrgRole(req.auth, "admin");
    await deleteWorkspaceTemplate({ auth: req.auth, id });
    return reply.status(204).send();
  });
}
