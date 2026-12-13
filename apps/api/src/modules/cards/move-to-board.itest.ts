import "../../test/setup.integration.js";
import { boards, cards, lists } from "@kanera/shared/schema";
import { asc, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { holdWorkspaceGraphLock } from "../../test/graph-lock.js";
import { buildIntegrationServer } from "../../test/integration.js";

/**
 * Failure mode: the destination's top position was read before the move's transaction took any lock,
 * so two cards moved to the top of the same list at once landed on the same position.
 */
void test("concurrent moves to another board's list never tie on the top position", async () => {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app, { seed: "concurrent-move-to-board" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Delivery" } });
  assert.equal(created.statusCode, 201, created.body);
  const workspace = created.json<{ id: string }>();
  const [from, to] = await db.insert(boards).values([
    { workspaceId: workspace.id, name: "From", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "To", position: "2000.0000000000" },
  ]).returning();
  const [source, target] = await db.insert(lists).values([
    { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Target", position: "2000.0000000000" },
  ]).returning();
  assert.ok(from && to && source && target);
  const moving = await db.insert(cards).values([
    { listId: source.id, boardId: from.id, title: "One", position: "1000.0000000000", createdById: owner.user.id },
    { listId: source.id, boardId: from.id, title: "Two", position: "2000.0000000000", createdById: owner.user.id },
  ]).returning();
  await db.insert(cards).values({ listId: target.id, boardId: to.id, title: "Head", position: "1000.0000000000", createdById: owner.user.id });

  const lock = await holdWorkspaceGraphLock(workspace.id);
  let responses: Awaited<ReturnType<typeof app.inject>>[];
  try {
    const pending = Promise.all(moving.map((card) => app.inject({
      method: "POST",
      url: `/cards/${card.id}/move-to-board`,
      headers: owner.auth,
      payload: { boardId: to.id, listId: target.id },
    })));
    await lock.waitForWaiters(2);
    await lock.release();
    responses = await pending;
  } catch (error) {
    await lock.release().catch(() => undefined);
    throw error;
  }
  for (const response of responses) assert.equal(response.statusCode, 200, response.body);

  const lane = await db.select({ title: cards.title, position: cards.position }).from(cards)
    .where(eq(cards.listId, target.id)).orderBy(asc(cards.position));
  assert.equal(lane.length, 3);
  assert.equal(new Set(lane.map((card) => card.position)).size, 3, `positions collide: ${JSON.stringify(lane)}`);
  assert.equal(lane.at(-1)?.title, "Head", "both moved cards land above the existing head");
});
