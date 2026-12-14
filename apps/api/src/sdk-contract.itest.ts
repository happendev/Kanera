import "./test/setup.integration.js";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Kanera } from "../../../packages/sdk/src/index.js";
import { buildPublicApiServer } from "./public-api-server.js";
import { seedWorkspace, signupOwner } from "./test/api-fixtures.js";
import { buildIntegrationServer } from "./test/integration.js";

async function setup(t: TestContext) {
  const app = await buildIntegrationServer();
  const owner = await signupOwner(app);
  const workspace = await seedWorkspace(app, owner);
  const response = await app.inject({ method: "POST", url: "/me/api-keys", headers: owner.auth, payload: { label: "SDK" } });
  assert.equal(response.statusCode, 201, response.body);
  const server = await buildPublicApiServer({ logger: false });
  t.after(() => server.close());
  const baseUrl = await server.listen({ host: "127.0.0.1", port: 0 });
  const sdk = new Kanera({ apiKey: response.json<{ secret: string }>().secret, baseUrl, maxRetries: 0 });
  return { sdk, ownerId: owner.user.id, ...workspace };
}

void test("SDK mixed-lane anchors place cards and separators on the requested side", async (t) => {
  const { sdk, boardId, listId } = await setup(t);
  const card = await sdk.cards.create(boardId, listId, { title: "Work" });
  const divider = await sdk.separators.create(boardId, listId, {
    title: "This week", color: "blue", anchor: { side: "before", item: { type: "card", id: card.id } },
  });
  assert.ok(Number(divider.position) < Number(card.position));
  const updated = await sdk.separators.update(divider.id, { title: "Next week", color: null });
  assert.equal(updated.title, "Next week");
  assert.equal(updated.color, null);
  const other = await sdk.separators.create(boardId, listId, { title: "Later" });
  const moved = await sdk.separators.move(divider.id, {
    listId, anchor: { side: "after", item: { type: "separator", id: other.id } },
  });
  assert.ok(Number(moved.position) > Number(other.position));
  const reordered = await sdk.cards.move(card.id, {
    listId, anchor: { side: "after", item: { type: "separator", id: divider.id } },
  });
  assert.ok(Number(reordered.position) > Number(moved.position));
  await sdk.separators.delete(divider.id);
  await assert.rejects(sdk.separators.update(divider.id, { title: "Missing" }), { status: 404 });
});

void test("SDK schedule accepts both scopes and attention queries with and without a limit", async (t) => {
  const { sdk, ownerId, boardId, listId, id: workspaceId } = await setup(t);
  const other = await sdk.boards.create(workspaceId, { name: "Other schedule" });
  // Two boards expose ignored scopes. Two late assignments expose an ignored limit.
  const first = await sdk.cards.create(boardId, listId, {
    title: "First", startDateLocalDate: "2020-05-04", assigneeIds: [ownerId],
  });
  const second = await sdk.cards.create(other.id, listId, {
    title: "Second", startDateLocalDate: "2020-05-05", assigneeIds: [ownerId],
  });
  const board = await sdk.work.schedule({ boardId });
  assert.deepEqual(board.cards.map(row => row.title), [first.title]);
  const workspace = await sdk.work.schedule({ workspaceId });
  assert.deepEqual(workspace.cards.map(row => row.title).sort(), [first.title, second.title]);
  const all = await sdk.work.scheduleAttention();
  assert.deepEqual(all.lateToStart.map(row => row.id), [first.id, second.id]);
  const limited = await sdk.work.scheduleAttention({ limit: 1 });
  assert.deepEqual(limited.lateToStart.map(row => row.id), [first.id]);
});
