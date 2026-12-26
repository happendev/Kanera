import "../../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIVITY_ACTION, activityEvents, agentRuns, boards, cardWatchers, cards, eventOutbox, lists, notifications } from "@kanera/shared/schema";
import { SERVER_EVENTS } from "@kanera/shared/events";
import { and, eq } from "drizzle-orm";
import { db } from "../../db.js";
import { AGENT_RUN_STALL_AFTER_MS, sweepStalledAgentRuns } from "../../lib/agent-runs.js";
import { waitForNotificationFanoutForTests } from "../../lib/notifications.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { buildIntegrationServer, testUploadsDir } from "../../test/integration.js";

interface RunRow {
  id: string;
  cardId: string;
  status: string;
  title: string;
  summary: string | null;
  externalUrl: string | null;
  agentName: string;
  agentGrantId: string | null;
  heartbeatAt: string;
  endedAt: string | null;
}

async function setup() {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Delivery" } });
  assert.equal(created.statusCode, 201);
  const workspaceId = created.json<{ id: string }>().id;
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspaceId)).limit(1);
  assert.ok(list);
  const [board] = await db.insert(boards).values({ workspaceId, name: "Roadmap", position: "1000.0000000000" }).returning();
  assert.ok(board);
  const workspace = { id: workspaceId, boardId: board.id, listId: list.id };
  const [card] = await db.insert(cards).values({
    listId: workspace.listId,
    boardId: workspace.boardId,
    title: "Agent target",
    position: "1000.0000000000",
    createdById: owner.user.id,
  }).returning();
  assert.ok(card);
  return { app, owner, workspace, card };
}

async function cardActivity(cardId: string, action: string) {
  return db.select().from(activityEvents)
    .where(and(eq(activityEvents.entityType, "card"), eq(activityEvents.entityId, cardId), eq(activityEvents.action, action)));
}

void test("agent runs: start, heartbeat, block, finish, and refuse edits after the end", async () => {
  const { app, owner, workspace, card } = await setup();

  const started = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/agent-runs`,
    headers: owner.auth,
    payload: { title: "Drafting the launch copy", externalUrl: "https://example.test/session/1" },
  });
  assert.equal(started.statusCode, 201, started.body);
  const run = started.json<RunRow>();
  assert.equal(run.status, "running");
  assert.equal(run.cardId, card.id);
  // A browser session has no agent identity; the run is still labelled so the UI never shows a blank.
  assert.equal(run.agentName, "Manual run");
  assert.equal(run.agentGrantId, null);
  assert.equal((await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_STARTED)).length, 1);

  const boardLive = await app.inject({ method: "GET", url: `/boards/${workspace.boardId}/agent-runs`, headers: owner.auth });
  assert.equal(boardLive.statusCode, 200);
  assert.deepEqual(boardLive.json<{ runs: RunRow[] }>().runs.map((r) => r.id), [run.id]);

  // An empty PATCH is a heartbeat.
  await db.update(agentRuns).set({ heartbeatAt: new Date(Date.now() - 60_000) }).where(eq(agentRuns.id, run.id));
  const beat = await app.inject({ method: "PATCH", url: `/agent-runs/${run.id}`, headers: owner.auth, payload: {} });
  assert.equal(beat.statusCode, 200, beat.body);
  assert.ok(new Date(beat.json<RunRow>().heartbeatAt).getTime() > Date.now() - 5_000);
  assert.equal(beat.json<RunRow>().status, "running");

  const blocked = await app.inject({
    method: "PATCH", url: `/agent-runs/${run.id}`, headers: owner.auth,
    payload: { status: "blocked", summary: "Need a decision on the headline" },
  });
  assert.equal(blocked.statusCode, 200);
  assert.equal(blocked.json<RunRow>().status, "blocked");
  assert.equal(blocked.json<RunRow>().summary, "Need a decision on the headline");
  // Blocked runs are still live.
  const stillLive = await app.inject({ method: "GET", url: `/cards/${card.id}/agent-runs`, headers: owner.auth });
  assert.equal(stillLive.json<{ runs: RunRow[] }>().runs.length, 1);
  assert.equal((await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_ENDED)).length, 0);

  // A changed progress note is kept as card history; the run row only holds the latest one.
  // Heartbeats and a repeat of the same note add nothing.
  const progress = await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_PROGRESS);
  assert.equal(progress.length, 1);
  assert.deepEqual(
    { runId: (progress[0]!.payload as { runId: string }).runId, summary: (progress[0]!.payload as { summary: string }).summary },
    { runId: run.id, summary: "Need a decision on the headline" },
  );
  const repeat = await app.inject({ method: "PATCH", url: `/agent-runs/${run.id}`, headers: owner.auth, payload: { summary: "Need a decision on the headline" } });
  assert.equal(repeat.statusCode, 200);
  await app.inject({ method: "PATCH", url: `/agent-runs/${run.id}`, headers: owner.auth, payload: {} });
  assert.equal((await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_PROGRESS)).length, 1);

  const finished = await app.inject({
    method: "PATCH", url: `/agent-runs/${run.id}`, headers: owner.auth,
    payload: { status: "succeeded", summary: "Posted the draft as a comment." },
  });
  assert.equal(finished.statusCode, 200);
  assert.equal(finished.json<RunRow>().status, "succeeded");
  assert.ok(finished.json<RunRow>().endedAt);
  const ended = await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_ENDED);
  assert.equal(ended.length, 1);
  assert.equal((ended[0]!.payload as { status: string }).status, "succeeded");
  // The closing summary belongs to the end row, not another progress row.
  assert.equal((await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_PROGRESS)).length, 1);

  const liveAfter = await app.inject({ method: "GET", url: `/cards/${card.id}/agent-runs`, headers: owner.auth });
  assert.equal(liveAfter.json<{ runs: RunRow[] }>().runs.length, 0, "ended runs are excluded by default");
  // MCP runs.list always sends the flag; the string "false" must not coerce to true.
  const explicitlyLive = await app.inject({ method: "GET", url: `/cards/${card.id}/agent-runs?includeEnded=false`, headers: owner.auth });
  assert.equal(explicitlyLive.json<{ runs: RunRow[] }>().runs.length, 0, "includeEnded=false excludes ended runs");
  const history = await app.inject({ method: "GET", url: `/cards/${card.id}/agent-runs?includeEnded=true`, headers: owner.auth });
  assert.equal(history.json<{ runs: RunRow[] }>().runs.length, 1);

  // Ended runs are immutable history.
  const reopen = await app.inject({ method: "PATCH", url: `/agent-runs/${run.id}`, headers: owner.auth, payload: { status: "running" } });
  assert.equal(reopen.statusCode, 409);
});

void test("agent runs through the public API are labelled by the credential and stall without heartbeats", async () => {
  const { app, owner, workspace, card } = await setup();
  const key = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: owner.auth,
    payload: { name: "Deploy bot", scope: "write" },
  });
  assert.equal(key.statusCode, 201, key.body);
  const secret = key.json<{ secret: string }>().secret;
  // API-key activity is never self-suppressed, so a watching owner would be notified of anything
  // that fans out. Run start/end must not: it stays in the card feed only.
  await db.insert(cardWatchers).values({ cardId: card.id, userId: owner.user.id });

  const publicApi = await buildPublicApiServer({ logger: false, uploadsDir: testUploadsDir("test-agent-run-uploads"), rateLimit: { enabled: false } });
  try {
    const started = await publicApi.inject({
      method: "POST",
      url: `/api/v1/cards/${card.id}/agent-runs`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { title: "Rolling out v2" },
    });
    assert.equal(started.statusCode, 201, started.body);
    const run = started.json<RunRow>();
    assert.equal(run.agentName, "Deploy bot");
    const [startedActivity] = await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_STARTED);
    assert.equal(startedActivity?.actorKind, "apiKey");

    // A fresh run is not stalled; one whose heartbeat lapsed is, and the stall is recorded as system
    // activity (nobody acted) while the run stays open for the agent to close properly.
    assert.equal(await sweepStalledAgentRuns(), 0);
    await db.update(agentRuns)
      .set({ heartbeatAt: new Date(Date.now() - AGENT_RUN_STALL_AFTER_MS - 1_000) })
      .where(eq(agentRuns.id, run.id));
    assert.equal(await sweepStalledAgentRuns(), 1);
    const [stalled] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    assert.equal(stalled?.status, "stalled");
    assert.equal(stalled?.endedAt, null);
    const ended = await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_ENDED);
    assert.equal(ended.length, 1);
    assert.equal(ended[0]!.actorKind, "system");
    assert.equal((ended[0]!.payload as { status: string; agentName: string }).agentName, "Deploy bot");

    const patchRun = (payload: Record<string, unknown>) => publicApi.inject({
      method: "PATCH", url: `/api/v1/agent-runs/${run.id}`, headers: { authorization: `Bearer ${secret}` }, payload,
    });
    // A bare check-in proves the agent is back, so the run is running again and no longer due a stall.
    const resumed = await patchRun({});
    assert.equal(resumed.statusCode, 200, resumed.body);
    assert.equal(resumed.json<RunRow>().status, "running");
    assert.equal(resumed.json<RunRow>().endedAt, null);
    assert.equal(await sweepStalledAgentRuns(), 0);
    // An update that says otherwise wins, and a check-in leaves a run that never stalled as it was.
    await db.update(agentRuns).set({ status: "stalled" }).where(eq(agentRuns.id, run.id));
    assert.equal((await patchRun({ status: "blocked" })).json<RunRow>().status, "blocked");
    assert.equal((await patchRun({})).json<RunRow>().status, "blocked");
    await db.update(agentRuns).set({ status: "stalled" }).where(eq(agentRuns.id, run.id));

    const closed = await publicApi.inject({
      method: "PATCH",
      url: `/api/v1/agent-runs/${run.id}`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { status: "failed", summary: "Runner lost network." },
    });
    assert.equal(closed.statusCode, 200, closed.body);
    assert.equal(closed.json<RunRow>().status, "failed");
    assert.ok(closed.json<RunRow>().endedAt);

    await waitForNotificationFanoutForTests();
    const inbox = await db.select().from(notifications).where(eq(notifications.cardId, card.id));
    assert.equal(inbox.length, 0, "agent run start/end must not notify watchers");
  } finally {
    await publicApi.close();
  }
});

// Legacy scope drift and a 15-minute timeout cannot be seeded through public E2E endpoints.
// Backdate a real run and corrupt both scope columns: the sweep must repair the persisted row,
// activity and durable socket/webhook payload, leave fresh runs alone, and emit only once.
void test("stalled legacy runs publish the card's current board and workspace", async () => {
  const { app, owner, workspace, card } = await setup();
  const otherWorkspace = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Historical scope" } });
  assert.equal(otherWorkspace.statusCode, 201);
  const [otherBoard] = await db.insert(boards).values({
    workspaceId: otherWorkspace.json<{ id: string }>().id, name: "Historical board", position: "1000",
  }).returning();
  const started = await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "Legacy run" } });
  assert.equal(started.statusCode, 201);
  const run = started.json<RunRow>();
  const fresh = await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "Fresh run" } });
  assert.equal(fresh.statusCode, 201);
  await db.update(agentRuns).set({
    boardId: otherBoard!.id, workspaceId: otherBoard!.workspaceId,
    heartbeatAt: new Date(Date.now() - AGENT_RUN_STALL_AFTER_MS - 1_000),
  }).where(eq(agentRuns.id, run.id));
  assert.equal(await sweepStalledAgentRuns(), 1);
  const [stalled] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
  assert.equal(stalled?.boardId, card.boardId);
  assert.equal(stalled?.workspaceId, workspace.id);
  assert.equal(stalled?.status, "stalled");
  const ended = await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_ENDED);
  assert.equal(ended.length, 1);
  assert.equal(ended[0]!.boardId, card.boardId);
  assert.equal(ended[0]!.workspaceId, workspace.id);
  const events = await db.select().from(eventOutbox).where(eq(eventOutbox.eventType, SERVER_EVENTS.AGENT_RUN_UPDATED));
  assert.equal(events.length, 1);
  assert.equal(events[0]!.scopeId, card.boardId);
  assert.equal(events[0]!.boardId, card.boardId);
  assert.equal(events[0]!.workspaceId, workspace.id);
  // emitToBoard stamps every card-scoped event with the card's committed detail revision.
  const [cardRow] = await db.select({ detailRevision: cards.detailRevision }).from(cards).where(eq(cards.id, card.id));
  assert.deepEqual(events[0]!.payload, {
    boardId: card.boardId, cardId: card.id, run: JSON.parse(JSON.stringify(stalled)) as unknown,
    detailRevision: String(cardRow!.detailRevision),
  });
  assert.equal(await sweepStalledAgentRuns(), 0);
  const [freshRow] = await db.select().from(agentRuns).where(eq(agentRuns.id, fresh.json<RunRow>().id));
  assert.equal(freshRow?.status, "running");
});

void test("agent runs require editor access on the card's board", async () => {
  const { app, card } = await setup();
  const other = await buildIntegrationServer();
  const outsider = await signupOwner(other, { orgName: "Other", email: "outsider@example.com", displayName: "Outsider" });
  const denied = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/agent-runs`,
    headers: outsider.auth,
    payload: { title: "Sneaky" },
  });
  assert.ok(denied.statusCode === 403 || denied.statusCode === 404, `expected access denial, got ${denied.statusCode}`);
});

// This remains a concurrent-request smoke test, not proof of a forced database interleaving.
// The ordered late heartbeat also checks the terminal-state guard deterministically.
/** Failure mode: an agent started a run (and wrote its activity) on an archived, read-only card. */
void test("agent runs cannot start on an archived card, but a live run can still end", async () => {
  const { app, owner, card } = await setup();
  const live = await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "Before archiving" } });
  assert.equal(live.statusCode, 201, live.body);
  await db.update(cards).set({ archivedAt: new Date() }).where(eq(cards.id, card.id));

  const refused = await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "After archiving" } });
  assert.equal(refused.statusCode, 400, refused.body);
  const runs = await db.select({ title: agentRuns.title }).from(agentRuns).where(eq(agentRuns.cardId, card.id));
  assert.deepEqual(runs.map((run) => run.title), ["Before archiving"]);

  const ended = await app.inject({ method: "PATCH", url: `/agent-runs/${live.json<RunRow>().id}`, headers: owner.auth, payload: { status: "succeeded" } });
  assert.equal(ended.statusCode, 200, ended.body);
});

interface StepRow { id: string; title: string; status: string; agent: string | null; detail: string | null; attempts: { startedAt: string; endedAt: string | null; status: string }[] }
type SteppedRun = RunRow & { now: string | null; steps: StepRow[] };

void test("agent runs: only a changed summary adds history; check-ins, now and steps do not", async () => {
  const { app, owner, card } = await setup();
  const started = await app.inject({
    method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth,
    payload: { title: "Fix the redirect", summary: "Starting", now: "Reading the code", steps: [{ title: "Fix", status: "running" }, { title: "Test", status: "pending" }] },
  });
  assert.equal(started.statusCode, 201, started.body);
  const run = started.json<SteppedRun>();
  assert.equal(run.now, "Reading the code");
  assert.deepEqual(run.steps.map((step) => [step.title, step.status, step.attempts.length]), [["Fix", "running", 1], ["Test", "pending", 0]]);

  const patch = async (payload: Record<string, unknown>) => {
    const response = await app.inject({ method: "PATCH", url: `/agent-runs/${run.id}`, headers: owner.auth, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<SteppedRun>();
  };
  const checkedIn = await patch({});
  assert.equal(checkedIn.now, "Reading the code");
  assert.deepEqual(checkedIn.steps, run.steps);
  assert.equal((await patch({ now: "Running tests" })).now, "Running tests");
  // Sending the same summary again is a repeat, not news.
  assert.equal((await patch({ summary: "Starting" })).now, "Running tests");
  assert.equal((await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_PROGRESS)).length, 0);

  const moved = await patch({ summary: "Redirect fixed", steps: [{ title: "Fix", status: "done" }, { title: "Test", status: "running" }] });
  assert.equal(moved.now, null, "a newer note retires the old now");
  assert.equal(moved.steps[0]!.id, run.steps[0]!.id);
  const [milestone] = await cardActivity(card.id, ACTIVITY_ACTION.AGENT_RUN_PROGRESS);
  assert.equal((milestone!.payload as { stepId?: string }).stepId, run.steps[0]!.id);

  assert.equal((await patch({ now: "Waiting" })).now, "Waiting");
  assert.equal((await patch({ status: "blocked" })).now, null, "a status change retires now");
  assert.equal((await patch({ status: "running", now: "Back to it" })).now, "Back to it");

  const ended = await patch({ status: "failed", summary: "Tests need a fixture", now: "ignored" });
  assert.equal(ended.now, null);
  assert.deepEqual(ended.steps.map((step) => step.status), ["done", "failed"]);
  assert.ok(ended.steps[1]!.attempts[0]!.endedAt);

  const updates = await app.inject({ method: "GET", url: `/agent-runs/${run.id}/updates`, headers: owner.auth });
  assert.equal(updates.statusCode, 200, updates.body);
  // Newest first. The closing summary is the run's own, so it is not repeated in the log.
  assert.deepEqual(updates.json<{ updates: { summary: string; stepId: string | null; status: string }[] }>().updates.map((u) => [u.summary, u.stepId, u.status]), [
    ["Redirect fixed", run.steps[0]!.id, "running"],
    ["Starting", null, "running"],
  ]);
  await app.close();
});

void test("agent runs: updates list only their own run, and need card access", async () => {
  const { app, owner, card } = await setup();
  const start = async (summary: string) => {
    const response = await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "Run", summary } });
    assert.equal(response.statusCode, 201, response.body);
    return response.json<RunRow>().id;
  };
  await start("First run");
  const second = await start("Second run");
  const listed = await app.inject({ method: "GET", url: `/agent-runs/${second}/updates`, headers: owner.auth });
  assert.deepEqual(listed.json<{ updates: { summary: string }[] }>().updates.map((u) => u.summary), ["Second run"]);

  const outsider = await signupOwner(app, { orgName: "Other", email: "outsider@example.com", displayName: "Outsider" });
  const denied = await app.inject({ method: "GET", url: `/agent-runs/${second}/updates`, headers: outsider.auth });
  assert.equal(denied.statusCode, 403, denied.body);
  await app.close();
});

void test("agent runs: concurrent step updates from a lead and its helper keep every attempt", async () => {
  const { app, owner, card } = await setup();
  const steps = [{ title: "Gate", status: "running" }];
  const started = await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "Run", steps } });
  const { id } = started.json<RunRow>();
  const patch = (payload: Record<string, unknown>) => app.inject({ method: "PATCH", url: `/agent-runs/${id}`, headers: owner.auth, payload });
  await patch({ steps: [{ title: "Gate", status: "failed" }] });
  const results = await Promise.all([patch({ steps }), patch({ steps }), patch({ steps })]);
  assert.deepEqual(results.map((r) => r.statusCode), [200, 200, 200]);
  const [stored] = await db.select().from(agentRuns).where(eq(agentRuns.id, id));
  assert.equal(stored!.steps[0]!.attempts.length, 2, "one retry, however many times it was reported");
  await app.close();
});

void test("agent runs: step limits are enforced", async () => {
  const { app, owner, card } = await setup();
  const post = async (payload: Record<string, unknown>) => (await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "Run", ...payload } })).statusCode;
  assert.equal(await post({ steps: Array.from({ length: 31 }, (_, i) => ({ title: `Step ${i}`, status: "pending" })) }), 400);
  assert.equal(await post({ steps: [{ title: "Step", status: "finished" }] }), 400);
  assert.equal(await post({ steps: [{ title: " ", status: "pending" }] }), 400);
  assert.equal(await post({ now: "x".repeat(301) }), 400);
  await app.close();
});

void test("agent runs: an update changes only the fields it sends, and cancelling ends the run", async () => {
  const { app, owner, card } = await setup();
  const created = await app.inject({ method: "POST", url: `/cards/${card.id}/agent-runs`, headers: owner.auth, payload: { title: "First title", summary: "Opening note", externalUrl: "https://example.com/1" } });
  const { id } = created.json<{ id: string }>();
  const patch = async (payload: Record<string, unknown>) => {
    const res = await app.inject({ method: "PATCH", url: `/agent-runs/${id}`, headers: owner.auth, payload });
    assert.equal(res.statusCode, 200, res.body);
    const run = res.json<{ title: string; summary: string | null; externalUrl: string | null; status: string; endedAt: string | null }>();
    return [run.title, run.summary, run.externalUrl, run.status, run.endedAt !== null];
  };
  assert.deepEqual(await patch({}), ["First title", "Opening note", "https://example.com/1", "running", false]);
  assert.deepEqual(await patch({ title: "Second title" }), ["Second title", "Opening note", "https://example.com/1", "running", false]);
  assert.deepEqual(await patch({ externalUrl: "https://example.com/2" }), ["Second title", "Opening note", "https://example.com/2", "running", false]);
  assert.deepEqual(await patch({ status: "cancelled" }), ["Second title", "Opening note", "https://example.com/2", "cancelled", true]);
  await app.close();
});
