import { dto } from "@kanera/shared";
import { SERVER_EVENTS } from "@kanera/shared/events";
import { ACTIVITY_ACTION, AGENT_RUN_TERMINAL_STATUSES, agentRuns, cards, type AgentRun } from "@kanera/shared/schema";
import { and, desc, eq, getTableColumns, inArray, notInArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { assignedCardVisibility, assertBoardAccess, assertCardAccess } from "../../lib/access.js";
import { recordAgentRunActivity, toWireAgentRun } from "../../lib/agent-runs.js";
import { assertCardActive } from "../../lib/card-guards.js";
import { conflict, notFound } from "../../lib/errors.js";
import { emitToBoard } from "../../realtime/emit.js";

const LIVE_STATUSES = ["running", "blocked"] as const;
// A run follows its card. Resolve location from the card even for historical rows written before
// board transfers relocated runs; a cached source board must never grant access to moved content.
const runColumns = { ...getTableColumns(agentRuns), boardId: cards.boardId, workspaceId: cards.workspaceId };

/**
 * Who is this run attributed to? Interactive OAuth agents carry a grant + client name; workspace
 * and personal API keys fall back to the key name (or a generic label) so every run has a readable
 * agentName without the UI resolving credentials. A plain browser session may also start a run
 * (e.g. a person tracking a manual hand-off), which is labelled from the session.
 */
function runAgentIdentity(auth: { authKind?: string; apiKeyName?: string; agentGrantId?: string; agentName?: string }) {
  if (auth.agentGrantId) return { agentGrantId: auth.agentGrantId, agentName: auth.agentName ?? "AI agent" };
  if (auth.authKind === "apiKey") return { agentGrantId: null, agentName: auth.apiKeyName ?? "API client" };
  return { agentGrantId: null, agentName: "Manual run" };
}

export async function agentRunRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  // Live runs for every card on a board: the board page fetches this once at open and then keeps it
  // current from agentRun:* events. Kept off the board-open payload so boards without agents pay
  // nothing extra on their hot path.
  app.get("/boards/:boardId/agent-runs", async (req) => {
    const { boardId } = dto.uuidParams("boardId").parse(req.params);
    const ctx = await assertBoardAccess(req.auth, boardId);
    const rows = await db
      .select(runColumns)
      .from(agentRuns)
      .innerJoin(cards, eq(cards.id, agentRuns.cardId))
      .where(and(
        eq(cards.boardId, boardId),
        inArray(agentRuns.status, [...LIVE_STATUSES]),
        ctx.assignedItemsOnly ? assignedCardVisibility(req.auth.sub) : undefined,
      ))
      .orderBy(desc(agentRuns.startedAt))
      .limit(500);
    return { runs: rows.map(toWireAgentRun) };
  });

  app.get("/cards/:cardId/agent-runs", async (req) => {
    const { cardId } = dto.uuidParams("cardId").parse(req.params);
    const query = dto.listAgentRunsQuery.parse(req.query);
    await assertCardAccess(req.auth, cardId);
    const rows = await db
      .select(runColumns)
      .from(agentRuns)
      .innerJoin(cards, eq(cards.id, agentRuns.cardId))
      .where(and(
        eq(agentRuns.cardId, cardId),
        query.includeEnded ? undefined : inArray(agentRuns.status, [...LIVE_STATUSES]),
      ))
      .orderBy(desc(agentRuns.startedAt))
      .limit(query.limit);
    return { runs: rows.map(toWireAgentRun) };
  });

  app.post("/cards/:cardId/agent-runs", async (req, reply) => {
    const { cardId } = dto.uuidParams("cardId").parse(req.params);
    const body = dto.startAgentRunBody.parse(req.body);
    const [card] = await db.select({ id: cards.id, boardId: cards.boardId, archivedAt: cards.archivedAt }).from(cards).where(eq(cards.id, cardId)).limit(1);
    if (!card) throw notFound("card not found");
    const ctx = await assertCardAccess(req.auth, card, "editor");
    // Archived cards are read-only, so no new work starts on one. Updating or ending a run that was
    // already live when its card was archived stays allowed, so the agent can still close it out.
    assertCardActive(card);
    const identity = runAgentIdentity(req.auth);
    const [run] = await db.insert(agentRuns).values({
      workspaceId: ctx.workspaceId,
      boardId: card.boardId,
      cardId,
      userId: req.auth.sub,
      agentGrantId: identity.agentGrantId,
      agentName: identity.agentName,
      title: body.title,
      summary: body.summary ?? null,
      externalUrl: body.externalUrl ?? null,
    }).returning();
    await recordAgentRunActivity(run!, ACTIVITY_ACTION.AGENT_RUN_STARTED);
    await emitToBoard(card.boardId, SERVER_EVENTS.AGENT_RUN_STARTED, { boardId: card.boardId, cardId, run: toWireAgentRun(run!) });
    return reply.status(201).send(toWireAgentRun(run!));
  });

  app.get("/agent-runs/:runId", async (req) => {
    const { runId } = dto.uuidParams("runId").parse(req.params);
    const run = await loadRun(runId);
    await assertCardAccess(req.auth, { id: run.cardId, boardId: run.boardId });
    return toWireAgentRun(run);
  });

  app.patch("/agent-runs/:runId", async (req) => {
    const { runId } = dto.uuidParams("runId").parse(req.params);
    const body = dto.updateAgentRunBody.parse(req.body);
    const existing = await loadRun(runId);
    await assertCardAccess(req.auth, { id: existing.cardId, boardId: existing.boardId }, "editor");
    // Ended runs are immutable history. Stalled runs are not ended: the agent may come back and
    // close them properly (or resume by setting status back to running).
    if (dto.isTerminalAgentRunStatus(existing.status)) throw conflict("agent run has already ended");

    const now = new Date();
    const nextStatus = body.status ?? existing.status;
    const ends = dto.isTerminalAgentRunStatus(nextStatus);
    // Checking the earlier SELECT alone lets an in-flight heartbeat reopen a completed run.
    // Recheck terminal state under the UPDATE's row lock, and leave status untouched on heartbeats.
    const [run] = await db.update(agentRuns).set({
      ...(body.status !== undefined ? { status: nextStatus, endedAt: ends ? now : null } : {}),
      boardId: sql`(select ${cards.boardId} from ${cards} where ${cards.id} = ${agentRuns.cardId})`,
      workspaceId: sql`(select ${cards.workspaceId} from ${cards} where ${cards.id} = ${agentRuns.cardId})`,
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.summary !== undefined ? { summary: body.summary } : {}),
      ...(body.externalUrl !== undefined ? { externalUrl: body.externalUrl } : {}),
      // Every update is a heartbeat, including a bare {} keep-alive.
      heartbeatAt: now,
      updatedAt: now,
    }).where(and(eq(agentRuns.id, runId), notInArray(agentRuns.status, [...AGENT_RUN_TERMINAL_STATUSES]))).returning();
    if (!run) throw conflict("agent run has already ended");
    if (ends) await recordAgentRunActivity(run!, ACTIVITY_ACTION.AGENT_RUN_ENDED);
    // A changed progress note on a run that keeps going is kept as a feed row, so the run's history
    // survives the next overwrite. Each distinct note is its own row (no coalescing): merging would
    // throw away exactly the steps this exists to keep. Heartbeats and repeats of the same note add
    // nothing. A closing summary arrives with the end row instead.
    else if (body.summary && body.summary !== existing.summary) await recordAgentRunActivity(run, ACTIVITY_ACTION.AGENT_RUN_PROGRESS);
    await emitToBoard(run!.boardId, SERVER_EVENTS.AGENT_RUN_UPDATED, { boardId: run!.boardId, cardId: run!.cardId, run: toWireAgentRun(run!) });
    return toWireAgentRun(run!);
  });
}

async function loadRun(runId: string): Promise<AgentRun> {
  const [run] = await db.select(runColumns).from(agentRuns)
    .innerJoin(cards, eq(cards.id, agentRuns.cardId))
    .where(eq(agentRuns.id, runId)).limit(1);
  if (!run) throw notFound("agent run not found");
  return run;
}
