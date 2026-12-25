import { env } from "../../env.js";
import { runCardUnblockedAutomations } from "../../lib/automations.js";
import { recordBlockersCleared, notifyDependencyHandoffs } from "../../lib/dependency-notifications.js";
import { dto } from "@kanera/shared";
import { inProgressClockOf, type InProgressClock } from "@kanera/shared/events";
import { IN_PROGRESS_CLOCK_COLUMNS } from "../../lib/in-progress-clock.js";
import type { DeletionImpactResponse, MoveListCardsResponse } from "@kanera/shared/dto";
import { cards, lists } from "@kanera/shared/schema";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { assertBoardAccess, assertWorkspaceAccess, assignedCardVisibility } from "../../lib/access.js";
import { recordActivity, recordCoalescedActivity } from "../../lib/activity.js";
import { collectCardAttachmentFiles, deleteTenantStorageFiles } from "../../lib/attachment-cleanup.js";
import { emitAutomationEffects, hasCardMoveAutomations, runCardMoveAutomations, type AutomationEffects } from "../../lib/automations.js";
import { applyCardArchiveTransition, emitCardArchiveTransition } from "../../lib/card-archive.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { between, workspaceNeighbourPositions } from "../../lib/position.js";
import { rebalanceLists } from "../../lib/rebalance.js";
import { emitManyToBoard, emitToWorkspace } from "../../realtime/emit.js";
import { lockCardsForWrite } from "../../lib/card-write-lock.js";
import { captureBlockedDependents, emitBlockedByCountChanged, emitRelationNeighboursChanged, lockWorkspaceRelations, relationNeighbourIds } from "../../lib/card-relations.js";
import { requestScheduleRecheckForCards } from "../../lib/schedule-events.js";
import { emitLaneReordered, reorderLane } from "./reorder-lane.js";
import { boardMediaTenants } from "../../lib/media-keys.js";
import { nextWorkspacePosition } from "../../lib/workspace-position.js";
import { moveOrderedEntity } from "../../lib/move-ordered-entity.js";

// Reorder requests only need the anchor and its immediate neighbor. Keep this
// as targeted indexed probes so large workspaces do not pay for a full list scan.
const neighbourPositions = workspaceNeighbourPositions(lists, "List");
// Cards per batched position UPDATE in a whole-list move (3 bind parameters each).
const LIST_MOVE_CHUNK_SIZE = 1_000;
// Far below the usual 1000 step, so a nudged card stays next to the slot it is restored to.
const RESTORE_NUDGE = 0.001;

function listUpdateActivityValue(name: string, icon: string | null, color: string | null, inProgress: boolean) {
  return { name, icon, color, inProgress };
}

export async function listRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.post("/workspaces/:wsId/lists", async (req, reply) => {
    const { wsId: workspaceId } = dto.uuidParams("wsId").parse(req.params);
    const body = dto.createListBody.parse(req.body);
    await assertWorkspaceAccess(req.auth, workspaceId, "admin");

    const position = await nextWorkspacePosition(db, lists, workspaceId);

    const [list] = await db.insert(lists).values({
      workspaceId,
      name: body.name,
      icon: body.icon ?? null,
      color: body.color ?? null,
      inProgress: body.inProgress ?? false,
      position,
    }).returning();

    await recordActivity(db, {
      boardId: null,
      workspaceId,
      actorId: req.auth.sub,
      entityType: "list",
      entityId: list!.id,
      action: "created",
      payload: { name: list!.name },
    });
    await emitToWorkspace(workspaceId, "list:created", { workspaceId, list: list! });
    return reply.status(201).send(list);
  });

  app.patch("/lists/:id", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.updateListBody.parse(req.body);
    const [current] = await db.select().from(lists).where(eq(lists.id, id)).limit(1);
    if (!current) throw notFound();
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");
    const [list] = await db
      .update(lists)
      .set({
        ...(body.name !== undefined && { name: body.name }),
        ...(body.icon !== undefined && { icon: body.icon }),
        ...(body.color !== undefined && { color: body.color }),
        // Toggling this re-times every card in the list (list_backfill_in_progress trigger).
        ...(body.inProgress !== undefined && { inProgress: body.inProgress }),
        updatedAt: new Date(),
      })
      .where(eq(lists.id, id))
      .returning();

    const fromValue = listUpdateActivityValue(current.name, current.icon, current.color, current.inProgress);
    const toValue = listUpdateActivityValue(
      body.name ?? current.name,
      body.icon !== undefined ? body.icon : current.icon,
      body.color !== undefined ? body.color : current.color,
      body.inProgress ?? current.inProgress,
    );
    // List titles and appearance are easy to tweak repeatedly while setting up
    // a workspace, so keep one visible feed story per edit burst.
    await recordCoalescedActivity(db, {
      boardId: null,
      workspaceId: current.workspaceId,
      actorId: req.auth.sub,
      entityType: "list",
      entityId: id,
      action: "updated",
      coalesceKey: "list:update",
      windowMs: 120_000,
      fromValue,
      toValue,
      payload: body,
    });
    await emitToWorkspace(current.workspaceId, "list:updated", { workspaceId: current.workspaceId, list: list! });
    return list!;
  });

  app.get("/lists/:id/deletion-impact", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const [current] = await db.select({ workspaceId: lists.workspaceId }).from(lists).where(eq(lists.id, id)).limit(1);
    if (!current) throw notFound();
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");

    const [impact] = await db
      .select({ cardCount: sql<number>`count(*)::int` })
      .from(cards)
      .where(eq(cards.listId, id));
    return { cardCount: impact?.cardCount ?? 0 } satisfies DeletionImpactResponse;
  });

  app.delete("/lists/:id", async (req, reply) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const [current] = await db.select().from(lists).where(eq(lists.id, id)).limit(1);
    if (!current) throw notFound();
    const { clientId: workspaceClientId } = await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");

    // Cards outside this list blocked by its cards lose those blockers in the cascade. The card set
    // and the snapshot are both read under the graph lock inside the transaction, so a card moved
    // into the list, or a relation added, while this request waited for the lock is seen too.
    const { handoffs, effects, survivingDependents, neighbours, attachmentFiles } = await db.transaction(async (tx) => {
      await lockWorkspaceRelations(tx, current.workspaceId);
      const listCardIds = new Set((await tx.select({ id: cards.id }).from(cards).where(eq(cards.listId, id))).map((c) => c.id));
      // Attachment rows cascade with their cards, so capture the file keys now and delete the bytes
      // only after commit: a failed or rolled-back delete must not leave rows pointing at nothing.
      const attachmentFiles = await collectCardAttachmentFiles([...listCardIds], tx);
      const before = await captureBlockedDependents(tx, current.workspaceId, [...listCardIds]);
      const survivingDependents = [...new Set(before.map((row) => row.dependentId))].filter((cardId) => !listCardIds.has(cardId));
      // Every surviving related card loses a row from its Dependencies section.
      const neighbours = await relationNeighbourIds(tx, [...listCardIds]);
      // The cascade removes these cards and their edges; the boards they chained into re-place.
      await requestScheduleRecheckForCards(tx, [...listCardIds]);
      await tx.delete(lists).where(eq(lists.id, id));
      const handoffs = await recordBlockersCleared(tx, { before, actorId: req.auth.sub });
      const effects = await runCardUnblockedAutomations(tx, { handoffs, workspaceId: current.workspaceId, clientId: workspaceClientId, triggerActorId: req.auth.sub });
      return { handoffs, effects, survivingDependents, neighbours, attachmentFiles };
    });
    // Each blob from its own tenant's storage: a cross-org guest's uploads live in their home org.
    await deleteTenantStorageFiles(attachmentFiles);
    await notifyDependencyHandoffs({ handoffs, mailer: app.mailer, webOrigin: env.WEB_ORIGIN })
      .catch((err: unknown) => req.log.warn({ err }, "failed to send blockers-cleared notifications"));
    await emitAutomationEffects(effects);
    await emitRelationNeighboursChanged([], neighbours.filter((cardId) => !survivingDependents.includes(cardId)));
    await recordActivity(db, {
      boardId: null,
      workspaceId: current.workspaceId,
      actorId: req.auth.sub,
      entityType: "list",
      entityId: id,
      action: "deleted",
      payload: { name: current.name },
    });
    await emitToWorkspace(current.workspaceId, "list:deleted", { workspaceId: current.workspaceId, listId: id });
    await emitBlockedByCountChanged(survivingDependents, boardMediaTenants(workspaceClientId, req.auth.cid));
    return reply.status(204).send();
  });

  app.post("/lists/:id/cards/move", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.moveListCardsBody.parse(req.body);
    const [source] = await db.select().from(lists).where(eq(lists.id, id)).limit(1);
    if (!source) throw notFound();
    // Restricted board members (assignedItemsOnly) may only act on cards assigned to them; a
    // whole-list move must honor that just like the single-card move does via assertCardAccess.
    // The workspace-admin path (no boardId) is never restricted.
    let assignedItemsOnly = false;
    // Automation quota is charged to the workspace's owning organisation (see the trigger below),
    // so capture it from the access context rather than the caller's home org.
    let owningClientId: string;
    if (body.boardId) {
      const access = await assertBoardAccess(req.auth, body.boardId, "editor");
      if (access.workspaceId !== source.workspaceId) throw badRequest("board not in same workspace");
      assignedItemsOnly = access.assignedItemsOnly;
      owningClientId = access.clientId;
    } else {
      owningClientId = (await assertWorkspaceAccess(req.auth, source.workspaceId, "admin")).clientId;
    }

    if (body.targetListId === id) throw badRequest("targetListId must differ from source list");

    const [target] = await db.select().from(lists).where(eq(lists.id, body.targetListId)).limit(1);
    if (!target || target.workspaceId !== source.workspaceId) throw badRequest("target list not in same workspace");

    type ListCardMove = { id: string; boardId: string; prevPosition: string; position: string; completedAt: Date | null; clock: InProgressClock | null };
    // Automations run inside the write transaction and their effects are emitted after commit,
    // matching the single- and bulk-card move routes. A whole-list merge is still N list entries,
    // so a "when a card enters this list" rule must fire for each moved card or the same user
    // action behaves differently depending on which entry point performed it.
    const restorePositions = body.cards ? new Map(body.cards.map((card) => [card.id, card.position])) : null;
    const { moves, automationEffects } = await db.transaction(async (tx) => {
      // Graph lock first, like the card routes: list-entry automations may complete a blocker.
      await lockWorkspaceRelations(tx, source.workspaceId);
      // Every card mover takes the graph lock, so the source cards and the target's head are read
      // under it. Read before it, a concurrent move into the same list mints the same head
      // positions, and a card another request already moved away is dragged back.
      const sourceCards = await tx
        .select({ id: cards.id, boardId: cards.boardId, position: cards.position, completedAt: cards.completedAt })
        .from(cards)
        // Board guests may bulk-move cards on their board, but must not mutate cards on other boards
        // that happen to share this workspace-scoped list.
        .where(and(
          eq(cards.listId, id),
          isNull(cards.archivedAt),
          body.boardId ? eq(cards.boardId, body.boardId) : undefined,
          assignedItemsOnly ? assignedCardVisibility(req.auth.sub) : undefined,
          // An undo names its cards. Still matching on the list skips any that someone has moved on
          // since, so undoing never drags a card out of a newer placement.
          restorePositions ? inArray(cards.id, [...restorePositions.keys()]) : undefined,
        ))
        .orderBy(asc(cards.position));
      if (sourceCards.length === 0) return { moves: [] as ListCardMove[], automationEffects: [] as AutomationEffects[] };
      // Same lock order as the bulk card move: cards, then the target list row.
      await lockCardsForWrite(tx, sourceCards.map((card) => card.id));
      await tx.select({ id: lists.id }).from(lists).where(eq(lists.id, body.targetListId)).for("update").limit(1);

      const targetPositions = tx
        .select({ position: cards.position })
        .from(cards)
        .where(and(eq(cards.listId, body.targetListId), isNull(cards.archivedAt)))
        .orderBy(asc(cards.position));
      // An undo puts cards back in their old slots, around separators and other boards' cards. A card
      // added to the emptied list meanwhile often holds the first slot, so step past taken positions.
      const taken = restorePositions ? new Set((await targetPositions).map((row) => Number(row.position))) : null;
      const [firstInTarget] = restorePositions ? [] : await targetPositions.limit(1);

      const moves: ListCardMove[] = [];
      let nextPos: string | null = firstInTarget?.position ?? null;
      // Card positions are shared by the whole workspace list. Thread a single
      // insertion cursor so merging lists preserves cross-board priority instead
      // of minting overlapping per-board positions. Every slot is above the current head
      // (no lower neighbour), so the gap is always a full step and never needs a rebalance.
      for (const card of [...sourceCards].reverse()) {
        let { position } = between(null, nextPos);
        const restored = restorePositions?.get(card.id);
        if (restored !== undefined && taken) {
          let slot = Number(restored);
          while (taken.has(slot)) slot = Number((slot + RESTORE_NUDGE).toFixed(10));
          taken.add(slot);
          position = slot.toFixed(10);
        }
        // The time-in-progress clock is filled from the trigger's result when the row is written below.
        moves.push({ id: card.id, boardId: card.boardId, prevPosition: card.position, position, completedAt: card.completedAt, clock: null });
        nextPos = position;
      }

      const collected: AutomationEffects[] = [];
      const moveContext = (m: ListCardMove) => ({
        cardId: m.id,
        fromListId: id,
        toListId: body.targetListId,
        // Cards in a workspace-scoped list can span sibling boards, so the trigger context is
        // per-card rather than the request's optional board filter.
        boardId: m.boardId,
        workspaceId: source.workspaceId,
        // Cross-org guests must not have their home org charged for the host's automations.
        clientId: owningClientId,
        triggerActorId: req.auth.sub,
      });
      if (await hasCardMoveAutomations(tx, source.workspaceId, id, body.targetListId)) {
        // A rule may read list state or touch other cards, so keep the one-card-at-a-time order: each
        // card's automations run right after that card moves and before the next one does.
        for (const m of moves) {
          const [written] = await tx.update(cards)
            .set({ listId: body.targetListId, position: m.position, updatedAt: new Date() })
            .where(eq(cards.id, m.id))
            .returning(IN_PROGRESS_CLOCK_COLUMNS);
          m.clock = written ? inProgressClockOf(written) : null;
          collected.push(await runCardMoveAutomations(tx, moveContext(m)));
        }
      } else {
        // No rule can observe intermediate states, so write the cards in batched statements. Chunks
        // keep each CASE well under Postgres's 65,535 bind-parameter limit (3 per card) and avoid
        // the quadratic CASE scan on very large lists.
        const updatedAt = new Date();
        for (let start = 0; start < moves.length; start += LIST_MOVE_CHUNK_SIZE) {
          const chunk = moves.slice(start, start + LIST_MOVE_CHUNK_SIZE);
          const posCases = chunk.map((m) => sql`when ${m.id} then ${m.position}::numeric`);
          const writtenRows = await tx.update(cards)
            .set({
              listId: body.targetListId,
              position: sql`case ${cards.id} ${sql.join(posCases, sql` `)} end`,
              updatedAt,
            })
            .where(inArray(cards.id, chunk.map((m) => m.id)))
            .returning({ id: cards.id, ...IN_PROGRESS_CLOCK_COLUMNS });
          const clockById = new Map(writtenRows.map((row) => [row.id, inProgressClockOf(row)]));
          for (const m of chunk) m.clock = clockById.get(m.id) ?? null;
        }
      }
      return { moves, automationEffects: collected };
    });
    const response: MoveListCardsResponse = {
      moved: moves.length,
      ...(body.includeCards && { cards: moves.map((m) => ({ id: m.id, position: m.prevPosition })) }),
    };
    if (moves.length === 0) return response;

    await recordActivity(db, {
      boardId: body.boardId ?? null,
      workspaceId: source.workspaceId,
      actorId: req.auth.sub,
      entityType: "list",
      entityId: id,
      action: "updated",
      payload: { cardsMoved: moves.length, toListId: body.targetListId },
    });

    const byBoard = new Map<string, typeof moves>();
    for (const m of moves) {
      const arr = byBoard.get(m.boardId) ?? [];
      arr.push(m);
      byBoard.set(m.boardId, arr);
    }
    for (const [boardId, boardMoves] of byBoard) {
      await emitManyToBoard(boardId, boardMoves.map((m) => ({
        event: "card:moved",
        payload: {
          boardId,
          cardId: m.id,
          fromListId: id,
          toListId: body.targetListId,
          position: m.position,
          prevPosition: m.prevPosition,
          ...(m.clock ?? { inProgressSince: null, inProgressSeconds: 0 }),
        },
      })));
    }
    // After the board rooms so clients apply the move before any automation-driven follow-up
    // (completion, label, assignee) lands on the same card.
    for (const effects of automationEffects) await emitAutomationEffects(effects);
    // Related cards show these cards' list in their Dependencies section.
    await emitRelationNeighboursChanged(moves.map((m) => m.id));
    return response;
  });

  app.patch("/lists/:id/cards/archive", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.archiveListCardsBody.parse(req.body ?? {});
    const [current] = await db.select().from(lists).where(eq(lists.id, id)).limit(1);
    if (!current) throw notFound();
    // Restricted board members (assignedItemsOnly) may only act on cards assigned to them; a
    // whole-list archive must honor that just like the single-card archive does via
    // assertCardAccess. The workspace-admin path (no boardId) is never restricted.
    let assignedItemsOnly = false;
    let clientId: string;
    if (body.boardId) {
      const access = await assertBoardAccess(req.auth, body.boardId, "editor");
      if (access.workspaceId !== current.workspaceId) throw badRequest("board not in same workspace");
      assignedItemsOnly = access.assignedItemsOnly;
      clientId = access.clientId;
    } else {
      clientId = (await assertWorkspaceAccess(req.auth, current.workspaceId, "admin")).clientId;
    }

    // A board-scoped list action must not archive cards belonging to sibling boards that share
    // the workspace list, and a restricted member must not reach cards they are not assigned to.
    // Omitting boardId preserves the public API's workspace-wide behavior for admins.
    const archiveFilter = and(
      eq(cards.listId, id),
      isNull(cards.archivedAt),
      body.boardId ? eq(cards.boardId, body.boardId) : undefined,
      assignedItemsOnly ? assignedCardVisibility(req.auth.sub) : undefined,
    );
    const result = await db.transaction(async (tx) => {
      // Moves also take the graph lock. Select after acquiring it, then archive that exact set, so
      // a blocker arriving while this request waits cannot be archived without its handoff.
      await lockWorkspaceRelations(tx, current.workspaceId);
      const listCards = await tx.select({ id: cards.id }).from(cards).where(archiveFilter);
      // The same transition as the single-card and selection routes, so each card's history reads
      // "archived" whichever control archived it.
      const transition = await applyCardArchiveTransition(tx, {
        cardIds: listCards.map((card) => card.id),
        archived: true,
        workspaceId: current.workspaceId,
        clientId,
        actorId: req.auth.sub,
        bulk: true,
      });
      // The list keeps its own summary of the sweep alongside the per-card rows.
      if (transition.rows.length > 0) await recordActivity(tx, {
        boardId: body.boardId ?? null,
        workspaceId: current.workspaceId,
        actorId: req.auth.sub,
        entityType: "list",
        entityId: id,
        action: "updated",
        payload: { cardsArchived: transition.rows.length },
      });
      return transition;
    });
    await emitCardArchiveTransition(result, { clientId: boardMediaTenants(clientId, req.auth.cid), mailer: app.mailer, log: req.log });
    return { archived: result.rows.length };
  });

  app.post("/boards/:boardId/lists/:listId/reorder", async (req) => {
    const { boardId, listId } = dto.uuidParams("boardId", "listId").parse(req.params);
    const body = dto.reorderLaneBody.parse(req.body);
    const ctx = await assertBoardAccess(req.auth, boardId, "editor");
    const { moves, clocks, response } = await reorderLane({ userId: req.auth.sub, ctx, boardId, listId, items: body.items });
    // An order that already matched changes nothing and emits nothing.
    await emitLaneReordered({ boardId, listId, moves, clocks });
    return response;
  });

  app.post("/lists/:id/move", async (req) => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.moveListBody.parse(req.body);
    const [current] = await db.select().from(lists).where(eq(lists.id, id)).limit(1);
    if (!current) throw notFound();
    await assertWorkspaceAccess(req.auth, current.workspaceId, "admin");

    const prevPosition = current.position;
    const { position, rebalancedPositions } = await moveOrderedEntity({
      table: lists,
      idColumn: lists.id,
      id,
      neighbours: await neighbourPositions(current.workspaceId, body.afterListId, body.beforeListId),
      rebalance: (tx) => rebalanceLists(current.workspaceId, tx),
      // Dragging a list can generate several positions before the user settles on
      // the final order; the activity feed should show the final move, not every hop.
      activity: (position) => ({
        boardId: null,
        workspaceId: current.workspaceId,
        actorId: req.auth.sub,
        entityType: "list",
        entityId: id,
        action: "moved",
        coalesceKey: "list:position",
        preservePayloadKeys: ["prevPosition"],
        windowMs: 60_000,
        fromValue: prevPosition,
        toValue: position,
        payload: { prevPosition, position },
      }),
    });
    // Clients must replay the renumbering before applying the move it made room for.
    if (rebalancedPositions) {
      await emitToWorkspace(current.workspaceId, "list:rebalanced", { workspaceId: current.workspaceId, positions: rebalancedPositions });
    }
    await emitToWorkspace(current.workspaceId, "list:moved", {
      workspaceId: current.workspaceId,
      listId: id,
      position,
      prevPosition,
    });
    return { id, position };
  });
}
