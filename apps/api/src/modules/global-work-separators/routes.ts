import { dto } from "@kanera/shared";
import { SERVER_EVENTS } from "@kanera/shared/events";
import {
  ACTIVITY_ACTION,
  ACTIVITY_ENTITY_TYPE,
  boardMembers,
  boards,
  cardAssignees,
  cardSummaryView,
  globalWorkSeparators,
  lists,
  workspaceMembers,
  workspaces,
} from "@kanera/shared/schema";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AuthClaims } from "../../auth/plugin.js";
import { db, type Tx } from "../../db.js";
import { assertWorkspaceAccess, isOrgAdmin } from "../../lib/access.js";
import { recordActivity } from "../../lib/activity.js";
import { activeCompletedCardPredicate } from "../../lib/completed-card-visibility.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import { between } from "../../lib/position.js";
import { emitWorkspaceLaneRebalanced, rebalanceWorkspaceLane, type WorkspaceLaneRebalanceResult } from "../../lib/board-lane.js";
import { emitToGlobalWorkSeparatorAudience } from "../../realtime/emit.js";
import { resolveNeighbourPositions } from "../../lib/lane-neighbours.js";
import { eqAnyUuid } from "../../lib/sql-arrays.js";

type GlobalWorkLaneItemType = "card" | "separator";
type GlobalWorkLaneAnchor = { type: GlobalWorkLaneItemType; id: string };
type GlobalWorkLaneItem = { type: GlobalWorkLaneItemType; id: string; position: string };

async function accessibleGlobalWorkBoardIds(auth: AuthClaims, workspaceId: string, tx: Tx = db): Promise<string[]> {
  // A Global Work lane can merge cards from every board the viewer can see in this workspace. The
  // position helper must use that same access boundary or an invisible card could become an anchor.
  const orgAdmin = isOrgAdmin(auth);
  const boardRows = await tx
    .select({
      id: boards.id,
      explicitMemberId: boardMembers.userId,
    })
    .from(boards)
    .leftJoin(boardMembers, and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, auth.sub)))
    .where(and(eq(boards.workspaceId, workspaceId), isNull(boards.archivedAt)));

  return boardRows.filter((board) => orgAdmin || board.explicitMemberId).map((board) => board.id);
}

export async function assertGlobalWorkSeparatorContext(options: {
  auth: AuthClaims;
  workspaceId: string;
  targetUserId: string;
  listId?: string;
}) {
  // These separators organise one person's cross-board lane. Aggregate team and portfolio queries
  // deliberately have no target id and therefore cannot reach this route.
  const ctx = await assertWorkspaceAccess(options.auth, options.workspaceId, "member");
  if (options.targetUserId !== options.auth.sub && ctx.role !== "admin") throw forbidden();
  const [targetMembership] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, options.workspaceId), eq(workspaceMembers.userId, options.targetUserId)))
    .limit(1);
  if (!targetMembership) throw notFound("target user not found");

  if (options.listId) {
    const [list] = await db.select().from(lists).where(eq(lists.id, options.listId)).limit(1);
    if (!list || list.workspaceId !== options.workspaceId) throw badRequest("target list not in workspace");
  }

  return ctx;
}

async function loadGlobalWorkLaneItems(options: {
  auth: AuthClaims;
  workspaceId: string;
  targetUserId: string;
  listId: string;
  moving?: GlobalWorkLaneAnchor;
  tx: Tx;
}): Promise<GlobalWorkLaneItem[]> {
  const [workspace] = await options.tx
    .select({ completedCardsActiveDays: workspaces.completedCardsActiveDays })
    .from(workspaces)
    .where(eq(workspaces.id, options.workspaceId))
    .limit(1);
  if (!workspace) throw notFound("workspace not found");

  const boardIds = await accessibleGlobalWorkBoardIds(options.auth, options.workspaceId, options.tx);
  const [cardRows, separatorRows] = await Promise.all([
    boardIds.length === 0
      ? []
      : options.tx
          .select({ id: cardSummaryView.id, position: cardSummaryView.position })
          .from(cardSummaryView)
          .innerJoin(cardAssignees, eq(cardAssignees.cardId, cardSummaryView.id))
          .where(
            and(
              eq(cardAssignees.userId, options.targetUserId),
              eq(cardSummaryView.listId, options.listId),
              eqAnyUuid(cardSummaryView.boardId, boardIds),
              isNull(cardSummaryView.archivedAt),
              activeCompletedCardPredicate(workspace.completedCardsActiveDays),
            ),
          )
          .orderBy(asc(cardSummaryView.position), asc(cardSummaryView.id)),
    options.tx
      .select({ id: globalWorkSeparators.id, position: globalWorkSeparators.position })
      .from(globalWorkSeparators)
      .where(
        and(
          eq(globalWorkSeparators.workspaceId, options.workspaceId),
          eq(globalWorkSeparators.targetUserId, options.targetUserId),
          eq(globalWorkSeparators.listId, options.listId),
        ),
      )
      .orderBy(asc(globalWorkSeparators.position), asc(globalWorkSeparators.id)),
  ]);

  return [
    ...cardRows.map((row): GlobalWorkLaneItem => ({ type: "card", ...row })),
    ...separatorRows.map((row): GlobalWorkLaneItem => ({ type: "separator", ...row })),
  ]
    .filter((item) => item.type !== options.moving?.type || item.id !== options.moving.id)
    .sort((a, b) => Number(a.position) - Number(b.position) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
}

export async function positionForGlobalWorkLaneInsert(options: {
  auth: AuthClaims;
  workspaceId: string;
  targetUserId: string;
  listId: string;
  moving?: GlobalWorkLaneAnchor;
  afterItem?: GlobalWorkLaneAnchor | null;
  beforeItem?: GlobalWorkLaneAnchor | null;
  tx: Tx;
}): Promise<{ position: string; rebalanced: WorkspaceLaneRebalanceResult | null }> {
  const { prev, next } = resolveNeighbourPositions(await loadGlobalWorkLaneItems(options), options);
  const result = between(prev, next);
  if (!result.needsRebalance) return { position: result.position, rebalanced: null };

  // The neighbours tie (typically cards from different boards that share a per-board position), so
  // the midpoint would equal both and the new item would sort after every tied card instead of
  // landing here. Renumber the whole workspace list in its existing order, which leaves every board
  // lane and every Global Work lane visually unchanged, then resolve the anchor again. Callers must
  // emit the returned rebalance before their own created/moved event.
  const rebalanced = await rebalanceWorkspaceLane(options.listId, options.tx);
  const resolved = resolveNeighbourPositions(await loadGlobalWorkLaneItems(options), options);
  return { position: between(resolved.prev, resolved.next).position, rebalanced };
}

export async function globalWorkSeparatorRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.post("/work/workspaces/:workspaceId/users/:userId/lists/:listId/separators", async (req, reply) => {
    const { workspaceId, userId: targetUserId, listId } = dto.uuidParams("workspaceId", "userId", "listId").parse(req.params);
    const body = dto.createSeparatorBody.parse(req.body);
    await assertGlobalWorkSeparatorContext({ auth: req.auth, workspaceId, targetUserId, listId });

    const { separator, rebalanced } = await db.transaction(async (tx) => {
      const { position, rebalanced } = await positionForGlobalWorkLaneInsert({
        auth: req.auth,
        workspaceId,
        targetUserId,
        listId,
        ...(body.afterItem !== undefined
          ? { afterItem: body.afterItem }
          : body.beforeItem !== undefined
            ? { beforeItem: body.beforeItem }
            : body.atTop
              ? { afterItem: null }
              : { beforeItem: null }),
        tx,
      });
      const [created] = await tx
        .insert(globalWorkSeparators)
        .values({
          workspaceId,
          targetUserId,
          listId,
          title: body.title ?? "",
          color: body.color ?? null,
          position,
          createdById: req.auth.sub,
        })
        .returning();
      if (!created) throw notFound();
      await recordActivity(tx, {
        boardId: null,
        workspaceId,
        actorId: req.auth.sub,
        entityType: ACTIVITY_ENTITY_TYPE.SEPARATOR,
        entityId: created.id,
        action: ACTIVITY_ACTION.CREATED,
        payload: { title: created.title, color: created.color, listId, targetUserId, scope: "globalWork" },
      });
      return { separator: created, rebalanced };
    });

    if (rebalanced) await emitWorkspaceLaneRebalanced(listId, rebalanced);

    await emitToGlobalWorkSeparatorAudience(workspaceId, targetUserId, SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_CREATED, {
      workspaceId,
      targetUserId,
      separator,
    });
    return reply.status(201).send(separator);
  });

  app.patch("/global-work-separators/:id", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.updateSeparatorBody.parse(req.body);
    const [current] = await db.select().from(globalWorkSeparators).where(eq(globalWorkSeparators.id, id)).limit(1);
    if (!current) throw notFound();
    await assertGlobalWorkSeparatorContext({
      auth: req.auth,
      workspaceId: current.workspaceId,
      targetUserId: current.targetUserId,
    });

    const [separator] = await db
      .update(globalWorkSeparators)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
        updatedAt: new Date(),
      })
      .where(eq(globalWorkSeparators.id, id))
      .returning();
    if (!separator) throw notFound();
    await recordActivity(db, {
      boardId: null,
      workspaceId: current.workspaceId,
      actorId: req.auth.sub,
      entityType: ACTIVITY_ENTITY_TYPE.SEPARATOR,
      entityId: id,
      action: ACTIVITY_ACTION.UPDATED,
      payload: { title: separator.title, color: separator.color, targetUserId: current.targetUserId, scope: "globalWork" },
    });
    await emitToGlobalWorkSeparatorAudience(current.workspaceId, current.targetUserId, SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_UPDATED, {
      workspaceId: current.workspaceId,
      targetUserId: current.targetUserId,
      separator,
    });
    return separator;
  });

  app.post("/global-work-separators/:id/move", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.moveSeparatorBody.parse(req.body);
    const [current] = await db.select().from(globalWorkSeparators).where(eq(globalWorkSeparators.id, id)).limit(1);
    if (!current) throw notFound();
    await assertGlobalWorkSeparatorContext({
      auth: req.auth,
      workspaceId: current.workspaceId,
      targetUserId: current.targetUserId,
      listId: body.listId,
    });

    const fromListId = current.listId;
    const prevPosition = current.position;
    const { position, noOp, rebalanced } = await db.transaction(async (tx) => {
      const { position: nextPosition, rebalanced } = await positionForGlobalWorkLaneInsert({
        auth: req.auth,
        workspaceId: current.workspaceId,
        targetUserId: current.targetUserId,
        listId: body.listId,
        moving: { type: "separator", id },
        afterItem: body.afterItem,
        beforeItem: body.beforeItem,
        tx,
      });
      // After a rebalance the stored position has moved, so an equal number is no longer a no-op.
      if (!rebalanced && body.listId === fromListId && nextPosition === prevPosition) {
        return { position: prevPosition, noOp: true, rebalanced };
      }
      await tx
        .update(globalWorkSeparators)
        .set({ listId: body.listId, position: nextPosition, updatedAt: new Date() })
        .where(eq(globalWorkSeparators.id, id));
      await recordActivity(tx, {
        boardId: null,
        workspaceId: current.workspaceId,
        actorId: req.auth.sub,
        entityType: ACTIVITY_ENTITY_TYPE.SEPARATOR,
        entityId: id,
        action: ACTIVITY_ACTION.MOVED,
        payload: { fromListId, toListId: body.listId, prevPosition, position: nextPosition, targetUserId: current.targetUserId, scope: "globalWork" },
      });
      return { position: nextPosition, noOp: false, rebalanced };
    });

    if (noOp) return { id, listId: fromListId, position };
    if (rebalanced) await emitWorkspaceLaneRebalanced(body.listId, rebalanced);
    await emitToGlobalWorkSeparatorAudience(current.workspaceId, current.targetUserId, SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_MOVED, {
      workspaceId: current.workspaceId,
      targetUserId: current.targetUserId,
      separatorId: id,
      fromListId,
      toListId: body.listId,
      position,
      prevPosition,
    });
    return { id, listId: body.listId, position };
  });

  app.delete("/global-work-separators/:id", async (req, reply) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const [current] = await db.select().from(globalWorkSeparators).where(eq(globalWorkSeparators.id, id)).limit(1);
    if (!current) throw notFound();
    await assertGlobalWorkSeparatorContext({
      auth: req.auth,
      workspaceId: current.workspaceId,
      targetUserId: current.targetUserId,
    });

    await db.transaction(async (tx) => {
      await tx.delete(globalWorkSeparators).where(eq(globalWorkSeparators.id, id));
      await recordActivity(tx, {
        boardId: null,
        workspaceId: current.workspaceId,
        actorId: req.auth.sub,
        entityType: ACTIVITY_ENTITY_TYPE.SEPARATOR,
        entityId: id,
        action: ACTIVITY_ACTION.DELETED,
        payload: { title: current.title, color: current.color, listId: current.listId, targetUserId: current.targetUserId, scope: "globalWork" },
      });
    });
    await emitToGlobalWorkSeparatorAudience(current.workspaceId, current.targetUserId, SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_DELETED, {
      workspaceId: current.workspaceId,
      targetUserId: current.targetUserId,
      separatorId: id,
    });
    return reply.status(204).send();
  });
}
