import "../../test/setup.integration.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { boardStars, directRealtimeOutbox } from "@kanera/shared/schema";
import { db } from "../../db.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { buildIntegrationServer } from "../../test/integration.js";

/**
 * Failure modes covered:
 * - starring a board the caller cannot open (tenancy leak through the bookmark list);
 * - a repeated star duplicating a row or moving the board;
 * - a reorder from one organisation reshuffling stars that belong to another;
 * - a reorder naming a board that is not starred applying partially;
 * - the home directory disclosing stars for boards outside the viewer's current directory;
 * - other sessions never hearing about the change (no user-scoped realtime event).
 */
void test("starred boards: access, ordering across organisations, directory filtering and realtime", async () => {
  const app = await buildIntegrationServer();
  const { user: owner, auth } = await signupOwner(app, { orgName: "Stars", email: "stars-owner@example.com", displayName: "Owner" });
  const ws = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Stars" } });
  assert.equal(ws.statusCode, 201);
  const workspaceId = ws.json<{ id: string }>().id;
  const boardIds: string[] = [];
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    const created = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/boards`, headers: auth, payload: { name } });
    assert.equal(created.statusCode, 201);
    boardIds.push(created.json<{ id: string }>().id);
  }
  const [alpha, beta, gamma] = boardIds as [string, string, string];

  const { auth: outsiderAuth } = await signupOwner(app, { orgName: "Elsewhere", email: "stars-outsider@example.com", displayName: "Outsider" });
  const outsiderWs = await app.inject({ method: "POST", url: "/workspaces", headers: outsiderAuth, payload: { name: "Elsewhere" } });
  const foreign = await app.inject({ method: "POST", url: `/workspaces/${outsiderWs.json<{ id: string }>().id}/boards`, headers: outsiderAuth, payload: { name: "Foreign" } });
  const foreignBoardId = foreign.json<{ id: string }>().id;

  // A board outside the caller's reach cannot be starred, and nothing is written.
  const denied = await app.inject({ method: "PUT", url: `/boards/${foreignBoardId}/star`, headers: auth });
  assert.ok(denied.statusCode === 403 || denied.statusCode === 404, `expected refusal, got ${denied.statusCode}`);
  assert.equal(await db.$count(boardStars, eq(boardStars.userId, owner.id)), 0);

  const star = (boardId: string) => app.inject({ method: "PUT", url: `/boards/${boardId}/star`, headers: auth });
  assert.deepEqual((await star(alpha)).json(), { boardIds: [alpha] });
  // Stands in for a star placed while the owner was in another organisation: the row exists, but
  // this organisation's directory cannot show the board.
  await db.insert(boardStars).values({ userId: owner.id, boardId: foreignBoardId, position: 1 });
  assert.deepEqual((await star(beta)).json(), { boardIds: [alpha, foreignBoardId, beta] });
  assert.deepEqual((await star(gamma)).json(), { boardIds: [alpha, foreignBoardId, beta, gamma] });
  // Starring again is a no-op, not a second row or a move to the bottom.
  assert.deepEqual((await star(alpha)).json(), { boardIds: [alpha, foreignBoardId, beta, gamma] });
  assert.equal(await db.$count(boardStars, eq(boardStars.userId, owner.id)), 4);

  const home = await app.inject({ method: "GET", url: "/home/boards", headers: auth });
  assert.equal(home.statusCode, 200);
  assert.deepEqual(home.json<{ starredBoardIds: string[] }>().starredBoardIds, [alpha, beta, gamma], "the directory shows only boards it holds");

  // Reorder what this organisation shows; the foreign star keeps its slot (second).
  const reorder = (ids: string[]) => app.inject({ method: "PUT", url: "/me/starred-boards/order", headers: auth, payload: { boardIds: ids } });
  const reordered = await reorder([gamma, alpha, beta]);
  assert.equal(reordered.statusCode, 200);
  assert.deepEqual(reordered.json(), { boardIds: [gamma, foreignBoardId, alpha, beta] });

  // A stale list naming a board that is not starred is refused whole.
  const unstarredBoard = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/boards`, headers: auth, payload: { name: "Delta" } });
  const stale = await reorder([unstarredBoard.json<{ id: string }>().id, gamma]);
  assert.equal(stale.statusCode, 409);
  assert.deepEqual((await app.inject({ method: "GET", url: "/home/boards", headers: auth })).json<{ starredBoardIds: string[] }>().starredBoardIds, [gamma, alpha, beta]);

  const unstarred = await app.inject({ method: "DELETE", url: `/boards/${alpha}/star`, headers: auth });
  assert.deepEqual(unstarred.json(), { boardIds: [gamma, foreignBoardId, beta] });
  // A board's deletion takes its stars with it.
  assert.equal((await app.inject({ method: "DELETE", url: `/boards/${beta}`, headers: auth })).statusCode < 300, true);
  assert.equal(await db.$count(boardStars, and(eq(boardStars.userId, owner.id), eq(boardStars.boardId, beta))), 0);

  // Each write reaches the user's other sessions through the user-scoped outbox.
  let events = 0;
  for (let attempt = 0; attempt < 20 && events < 6; attempt++) {
    events = await db.$count(directRealtimeOutbox, and(eq(directRealtimeOutbox.userId, owner.id), eq(directRealtimeOutbox.eventType, "board:stars:changed")));
    if (events < 6) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  // Three stars, the idempotent re-star, one reorder and one unstar; the refused reorder emits nothing.
  assert.equal(events, 6);

  await app.close();
});
