import { dto } from "@kanera/shared";
import { customFieldOptions, customFields } from "@kanera/shared/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { assertWorkspaceAccess } from "../../lib/access.js";
import { recordActivity } from "../../lib/activity.js";
import { disableAutomationsReferencingCustomField, disableAutomationsReferencingCustomFieldOption, loadAutomation } from "../../lib/automations.js";
import { loadFieldOptions } from "../../lib/custom-fields.js";
import { badRequest, conflict, notFound } from "../../lib/errors.js";
import { moveOrderedEntity } from "../../lib/move-ordered-entity.js";
import { between, neighbourPositions as resolveNeighbourPositions, workspaceNeighbourPositions } from "../../lib/position.js";
import { rebalanceCustomFieldOptions, rebalanceCustomFields } from "../../lib/rebalance.js";
import { emitToWorkspace, emitToWorkspaceAdmins } from "../../realtime/emit.js";

// Reorder requests only need the anchor and its immediate neighbor. Keep this
// as targeted indexed probes so fields with many select options stay cheap to reorder.
function optionNeighbourPositions(fieldId: string, afterId?: string | null, beforeId?: string | null) {
  return resolveNeighbourPositions({
    table: customFieldOptions,
    id: customFieldOptions.id,
    position: customFieldOptions.position,
    scope: and(eq(customFieldOptions.fieldId, fieldId), isNull(customFieldOptions.archivedAt)),
    afterId,
    beforeId,
    afterLabel: "afterOptionId",
    beforeLabel: "beforeOptionId",
  });
}

const normalizeCustomFieldName = (name: string) => name.trim().toLocaleLowerCase();

async function assertUniqueCustomFieldName(workspaceId: string, name: string, excludeId?: string) {
  const rows = await db
    .select({ id: customFields.id, name: customFields.name })
    .from(customFields)
    .where(and(eq(customFields.workspaceId, workspaceId), isNull(customFields.archivedAt)));

  const normalizedName = normalizeCustomFieldName(name);
  const hasConflict = rows.some((row) => row.id !== excludeId && normalizeCustomFieldName(row.name) === normalizedName);
  if (hasConflict) throw conflict("custom field names must be unique within a workspace");
}

// Reorder requests only need the anchor and its immediate neighbor. Keep this
// as targeted indexed probes so large workspaces do not pay for a full custom-field scan.
const neighbourPositions = workspaceNeighbourPositions(customFields, "Field");

export async function customFieldRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.post("/workspaces/:wsId/custom-fields", async (req, reply) => {
    const { wsId: workspaceId } = dto.uuidParams("wsId").parse(req.params);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    const body = dto.createCustomFieldBody.parse(req.body);
    await assertUniqueCustomFieldName(workspaceId, body.name);
    const [last] = await db
      .select({ position: customFields.position })
      .from(customFields)
      .where(eq(customFields.workspaceId, workspaceId))
      .orderBy(desc(customFields.position))
      .limit(1);
    const { position } = between(last?.position ?? null, null);
    const { options: optionSeeds, ...fieldValues } = body;
    // One transaction for the field, its seeded options and the activity row: if an option insert
    // fails, a committed field without them would be left behind, and the client's retry would then
    // be refused by the unique-name check above.
    const customField = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(customFields)
        .values({ workspaceId, ...fieldValues, position })
        .returning();
      // Seed select options if provided; ignored for non-select types.
      if (inserted!.type === "select" && optionSeeds?.length) {
        let prev: string | null = null;
        const rows = optionSeeds.map((seed) => {
          const pos = between(prev, null).position;
          prev = pos;
          return { fieldId: inserted!.id, label: seed.label, color: seed.color ?? null, position: pos };
        });
        await tx.insert(customFieldOptions).values(rows);
      }
      await recordActivity(tx, {
        boardId: null,
        workspaceId,
        actorId: req.auth.sub,
        entityType: "customField",
        entityId: inserted!.id,
        action: "created",
        payload: { name: inserted!.name, icon: inserted!.icon, type: inserted!.type },
      });
      return inserted!;
    });
    const options = await loadFieldOptions(customField.id);
    const wireField = { ...customField, options };
    await emitToWorkspace(workspaceId, "customField:created", { workspaceId, customField: wireField });
    return reply.status(201).send(wireField);
  });

  app.patch("/custom-fields/:id", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.updateCustomFieldBody.parse(req.body);
    const [current] = await db.select().from(customFields).where(eq(customFields.id, id)).limit(1);
    if (!current) throw notFound();
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    if (body.name !== undefined) {
      await assertUniqueCustomFieldName(current.workspaceId, body.name, id);
    }
    const [customField] = await db
      .update(customFields)
      .set({
        ...(body.name !== undefined && { name: body.name }),
        ...(body.icon !== undefined && { icon: body.icon }),
        ...(body.showOnCard !== undefined && { showOnCard: body.showOnCard }),
        ...(body.allowMultiple !== undefined && { allowMultiple: body.allowMultiple }),
        updatedAt: new Date(),
      })
      .where(eq(customFields.id, id))
      .returning();
    // Existing stored card values are not rewritten when multi→single; single-value
    // pickers cap display/edit to the first id and new writes are validated to one.
    const options = await loadFieldOptions(id);
    const wireField = { ...customField!, options };
    await recordActivity(db, {
      boardId: null,
      workspaceId: current.workspaceId,
      actorId: req.auth.sub,
      entityType: "customField",
      entityId: id,
      action: "updated",
      payload: body,
    });
    await emitToWorkspace(current.workspaceId, "customField:updated", { workspaceId: current.workspaceId, customField: wireField });
    return wireField;
  });

  app.delete("/custom-fields/:id", async (req, reply) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const [current] = await db.select().from(customFields).where(eq(customFields.id, id)).limit(1);
    if (!current) throw notFound();
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    // Prune populate actions and disable every action or selected-value trigger referencing this
    // field in the same transaction as the delete, so no enabled rule silently becomes inert.
    const disabledAutomationIds = await db.transaction(async (tx) => {
      const affected = await disableAutomationsReferencingCustomField(tx, current.workspaceId, id);
      await tx.delete(customFields).where(eq(customFields.id, id));
      await recordActivity(tx, {
        boardId: null,
        workspaceId: current.workspaceId,
        actorId: req.auth.sub,
        entityType: "customField",
        entityId: id,
        action: "deleted",
        payload: { name: current.name, type: current.type },
      });
      return affected;
    });
    await emitToWorkspace(current.workspaceId, "customField:deleted", { workspaceId: current.workspaceId, fieldId: id });
    // Re-emit each disabled automation so the workspace-settings list reflects the pruned
    // actions and disabled state without a reload (there is no bulk automation event).
    for (const automationId of disabledAutomationIds) {
      const automation = await loadAutomation(automationId);
      if (automation) await emitToWorkspaceAdmins(current.workspaceId, "automation:updated", { workspaceId: current.workspaceId, automation });
    }
    return reply.status(204).send();
  });

  app.post("/custom-fields/:id/move", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.moveCustomFieldBody.parse(req.body);
    const [current] = await db.select().from(customFields).where(eq(customFields.id, id)).limit(1);
    if (!current) throw notFound();
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    const prevPosition = current.position;
    const { position, rebalancedPositions } = await moveOrderedEntity({
      table: customFields,
      idColumn: customFields.id,
      id,
      neighbours: await neighbourPositions(current.workspaceId, body.afterFieldId, body.beforeFieldId),
      rebalance: (tx) => rebalanceCustomFields(current.workspaceId, tx),
      activity: (position) => ({
        boardId: null,
        workspaceId: current.workspaceId,
        actorId: req.auth.sub,
        entityType: "customField",
        entityId: id,
        action: "moved",
        payload: { prevPosition, position },
      }),
    });

    if (rebalancedPositions) {
      await emitToWorkspace(current.workspaceId, "customField:rebalanced", { workspaceId: current.workspaceId, positions: rebalancedPositions });
    }
    await emitToWorkspace(current.workspaceId, "customField:moved", {
      workspaceId: current.workspaceId,
      fieldId: id,
      position,
      prevPosition,
    });
    return { id, position };
  });

  // --- Select field options ---

  app.post("/custom-fields/:id/options", async (req, reply) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.createCustomFieldOptionBody.parse(req.body);
    const [field] = await db.select().from(customFields).where(eq(customFields.id, id)).limit(1);
    if (!field) throw notFound("custom field not found");
    await assertWorkspaceAccess(req.auth, field.workspaceId, "admin");
    if (field.type !== "select") throw badRequest("options are only valid for select fields");
    const [last] = await db
      .select({ position: customFieldOptions.position })
      .from(customFieldOptions)
      .where(and(eq(customFieldOptions.fieldId, id), isNull(customFieldOptions.archivedAt)))
      .orderBy(desc(customFieldOptions.position))
      .limit(1);
    const { position } = between(last?.position ?? null, null);
    const [option] = await db
      .insert(customFieldOptions)
      .values({ fieldId: id, label: body.label, color: body.color ?? null, position })
      .returning();
    await recordActivity(db, {
      boardId: null,
      workspaceId: field.workspaceId,
      actorId: req.auth.sub,
      entityType: "customField",
      entityId: id,
      action: "updated",
      payload: { optionAdded: option!.label },
    });
    await emitToWorkspace(field.workspaceId, "customFieldOption:created", {
      workspaceId: field.workspaceId,
      fieldId: id,
      option: option!,
    });
    return reply.status(201).send(option);
  });

  app.patch("/options/:optionId", async (req) => {
    const { optionId } = dto.uuidParams("optionId").parse(req.params);
    const body = dto.updateCustomFieldOptionBody.parse(req.body);
    const { field, workspaceId } = await loadOptionField(optionId);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    const [option] = await db
      .update(customFieldOptions)
      .set({
        ...(body.label !== undefined && { label: body.label }),
        ...(body.color !== undefined && { color: body.color }),
        updatedAt: new Date(),
      })
      .where(eq(customFieldOptions.id, optionId))
      .returning();
    await recordActivity(db, {
      boardId: null,
      workspaceId,
      actorId: req.auth.sub,
      entityType: "customField",
      entityId: field.id,
      action: "updated",
      payload: { optionUpdated: option!.label, ...body },
    });
    await emitToWorkspace(workspaceId, "customFieldOption:updated", {
      workspaceId,
      fieldId: field.id,
      option: option!,
    });
    return option!;
  });

  app.delete("/options/:optionId", async (req, reply) => {
    const { optionId } = dto.uuidParams("optionId").parse(req.params);
    const { field, workspaceId } = await loadOptionField(optionId);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    // Keep the option for historic card values, but disable selected-value triggers before it is
    // archived so an enabled rule cannot become silently impossible to fire.
    const disabledAutomationIds = await db.transaction(async (tx) => {
      const affected = await disableAutomationsReferencingCustomFieldOption(tx, workspaceId, optionId);
      await tx
        .update(customFieldOptions)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(eq(customFieldOptions.id, optionId));
      await recordActivity(tx, {
        boardId: null,
        workspaceId,
        actorId: req.auth.sub,
        entityType: "customField",
        entityId: field.id,
        action: "updated",
        payload: { optionDeleted: optionId },
      });
      return affected;
    });
    await emitToWorkspace(workspaceId, "customFieldOption:deleted", { workspaceId, fieldId: field.id, optionId });
    for (const automationId of disabledAutomationIds) {
      const automation = await loadAutomation(automationId);
      if (automation) await emitToWorkspaceAdmins(workspaceId, "automation:updated", { workspaceId, automation });
    }
    return reply.status(204).send();
  });

  app.post("/options/:optionId/move", async (req) => {
    const { optionId } = dto.uuidParams("optionId").parse(req.params);
    const body = dto.moveCustomFieldOptionBody.parse(req.body);
    const { field, workspaceId, option: current } = await loadOptionField(optionId);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");
    const prevPosition = current.position;
    const { position, rebalancedPositions } = await moveOrderedEntity({
      table: customFieldOptions,
      idColumn: customFieldOptions.id,
      id: optionId,
      neighbours: await optionNeighbourPositions(field.id, body.afterOptionId, body.beforeOptionId),
      rebalance: (tx) => rebalanceCustomFieldOptions(field.id, tx),
      // Recorded against the post-rebalance position. This route used to write the audit row
      // before renumbering, so `toPosition` disagreed with the committed row whenever the gap
      // between two options collapsed.
      activity: (position) => ({
        boardId: null,
        workspaceId,
        actorId: req.auth.sub,
        entityType: "customField",
        entityId: field.id,
        action: "updated",
        payload: { optionMoved: current.label, optionId, fromPosition: prevPosition, toPosition: position },
      }),
    });

    if (rebalancedPositions) {
      await emitToWorkspace(workspaceId, "customFieldOption:rebalanced", { workspaceId, fieldId: field.id, positions: rebalancedPositions });
    }
    await emitToWorkspace(workspaceId, "customFieldOption:moved", {
      workspaceId,
      fieldId: field.id,
      optionId,
      position,
      prevPosition,
    });
    return { id: optionId, position };
  });
}

/** Load an option plus its owning field/workspace for access checks. */
async function loadOptionField(optionId: string) {
  const [option] = await db
    .select()
    .from(customFieldOptions)
    .where(eq(customFieldOptions.id, optionId))
    .limit(1);
  if (!option) throw notFound("option not found");
  const [field] = await db.select().from(customFields).where(eq(customFields.id, option.fieldId)).limit(1);
  if (!field) throw notFound("custom field not found");
  return { option, field, workspaceId: field.workspaceId };
}
