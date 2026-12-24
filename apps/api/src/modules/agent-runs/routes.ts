import { dto } from "@kanera/shared";
import { SERVER_EVENTS } from "@kanera/shared/events";
import { ACTIVITY_ACTION, agentRuns, cards, type AgentRun } from "@kanera/shared/schema";
import { and, desc, eq, getTableColumns, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { assignedCardVisibility, assertBoardAccess, assertCardAccess } from "../../lib/access.js";
import { mergeRunSteps } from "../../lib/agent-run-steps.js";
import { listAgentRunUpdates, recordAgentRunActivity, toWireAgentRun } from "../../lib/agent-runs.js";
import { assertCardActive } from "../../lib/card-guards.js";
import { notFound } from "../../lib/errors.js";
import { emitToBoard } from "../../realtime/emit.js";
import { updateAgentRun } from "./update-agent-run.js";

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
      now: body.now || null,
      steps: mergeRunSteps([], body.steps ?? [], new Date()),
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

  // A run's milestone notes, oldest rows included. The card feed pages through everything on the card,
  // so a long run's notes span pages there; the run card needs them all to file them under steps.
  app.get("/agent-runs/:runId/updates", async (req): Promise<dto.AgentRunUpdatesResponse> => {
    const { runId } = dto.uuidParams("runId").parse(req.params);
    const run = await loadRun(runId);
    await assertCardAccess(req.auth, { id: run.cardId, boardId: run.boardId });
    return { updates: await listAgentRunUpdates(run) };
  });

  app.patch("/agent-runs/:runId", async (req) => {
    const { runId } = dto.uuidParams("runId").parse(req.params);
    const body = dto.updateAgentRunBody.parse(req.body);
    const existing = await loadRun(runId);
    await assertCardAccess(req.auth, { id: existing.cardId, boardId: existing.boardId }, "editor");
    const { run, activity } = await updateAgentRun({ runId, body });
    if (activity?.kind === "ended") await recordAgentRunActivity(run, ACTIVITY_ACTION.AGENT_RUN_ENDED);
    else if (activity) await recordAgentRunActivity(run, ACTIVITY_ACTION.AGENT_RUN_PROGRESS, { stepId: activity.stepId });
    await emitToBoard(run.boardId, SERVER_EVENTS.AGENT_RUN_UPDATED, { boardId: run.boardId, cardId: run.cardId, run: toWireAgentRun(run) });
    return toWireAgentRun(run);
  });
}

async function loadRun(runId: string): Promise<AgentRun> {
  const [run] = await db.select(runColumns).from(agentRuns)
    .innerJoin(cards, eq(cards.id, agentRuns.cardId))
    .where(eq(agentRuns.id, runId)).limit(1);
  if (!run) throw notFound("agent run not found");
  return run;
}
