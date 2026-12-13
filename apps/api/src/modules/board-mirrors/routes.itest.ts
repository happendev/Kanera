import "../../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { activityEvents, boardMembers, boardMirrors, boards, cards, clientMembers, clients, directRealtimeOutbox, eventOutbox, externalLinks, lists, users } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { processBoardMirrors } from "../../lib/board-mirror/drain.js";
import { convertClientPlan } from "../../lib/plan-conversion.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";

async function setup() {
  const app = await buildIntegrationServer();
  const { accessToken, user } = await signupOwner(app, { orgName: "Mirror Org", email: "mirror-owner@example.com", displayName: "Owner" });
  const workspaceResponse = await app.inject({ method: "POST", url: "/workspaces", headers: { authorization: `Bearer ${accessToken}` }, payload: { name: "Delivery" } });
  assert.equal(workspaceResponse.statusCode, 201);
  const workspace = workspaceResponse.json<{ id: string }>();
  const workspaceLists = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).orderBy(lists.position);
  assert.ok(workspaceLists.length >= 2);
  const createdBoards = await db.insert(boards).values([
    { workspaceId: workspace.id, name: "Source", position: "1000.0000000000" },
    { workspaceId: workspace.id, name: "Target", position: "2000.0000000000" },
    { workspaceId: workspace.id, name: "Third", position: "3000.0000000000" },
  ]).returning();
  return { app, accessToken, user, workspace, source: createdBoards[0]!, target: createdBoards[1]!, third: createdBoards[2]!, sourceList: workspaceLists[0]!, otherList: workspaceLists[1]! };
}

void test("board mirror routes enforce pair/chain invariants and independent governance switches", async () => {
  const fixture = await setup();
  const auth = { authorization: `Bearer ${fixture.accessToken}` };
  const created = await fixture.app.inject({
    method: "POST",
    url: `/boards/${fixture.source.id}/mirrors`,
    headers: auth,
    payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] },
  });
  assert.equal(created.statusCode, 201, created.body);
  const mirror = created.json<{ id: string; lists: Array<{ sourceListId: string; targetListId: string }> }>();
  assert.deepEqual(mirror.lists, [{ sourceListId: fixture.sourceList.id, sourceListName: fixture.sourceList.name, targetListId: fixture.sourceList.id, targetListName: fixture.sourceList.name, targetListArchived: false }]);
  const createdEvents = (await db.select().from(eventOutbox).where(and(
    eq(eventOutbox.eventType, "boardMirror:created"),
    inArray(eventOutbox.scopeId, [fixture.source.id, fixture.target.id]),
  ))).filter((event) => (event.payload as { mirror?: { id?: string } }).mirror?.id === mirror.id);
  assert.deepEqual(new Set(createdEvents.map((event) => event.scopeId)), new Set([fixture.source.id, fixture.target.id]));

  const duplicate = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(duplicate.statusCode, 409);
  const sourceAlreadyTarget = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.target.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.third.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(sourceAlreadyTarget.statusCode, 409);
  const reverse = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.target.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.source.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(reverse.statusCode, 409);
  const targetAlreadySource = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.third.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.source.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(targetAlreadySource.statusCode, 409);

  const mirrorTargetOptions = await fixture.app.inject({ method: "GET", url: `/mirror-target-boards?sourceBoardId=${fixture.target.id}`, headers: auth });
  assert.equal(mirrorTargetOptions.statusCode, 200, mirrorTargetOptions.body);
  assert.deepEqual(mirrorTargetOptions.json(), { targets: [], sourceBlockedByIncomingMirror: true }, "a mirror target cannot also be offered as a source");
  const sourceTargets = await fixture.app.inject({ method: "GET", url: `/mirror-target-boards?sourceBoardId=${fixture.source.id}`, headers: auth });
  assert.equal(sourceTargets.statusCode, 200, sourceTargets.body);
  const sourceTargetBody = sourceTargets.json<{ targets: Array<{ id: string }>; sourceBlockedByIncomingMirror: boolean }>();
  assert.equal(sourceTargetBody.sourceBlockedByIncomingMirror, false);
  assert.deepEqual(sourceTargetBody.targets.map((board) => board.id), [fixture.third.id], "the existing target is not offered twice");
  const sourceStatus = await fixture.app.inject({ method: "GET", url: `/boards/${fixture.source.id}/mirror-status`, headers: auth });
  const targetStatus = await fixture.app.inject({ method: "GET", url: `/boards/${fixture.target.id}/mirror-status`, headers: auth });
  assert.deepEqual(sourceStatus.json(), { count: 1, inboundCount: 0, outboundCount: 1, canManage: true });
  assert.deepEqual(targetStatus.json(), { count: 1, inboundCount: 1, outboundCount: 0, canManage: true });
  const [openedSource, openedTarget, openedUnlinked] = await Promise.all([
    fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/open`, headers: auth }),
    fixture.app.inject({ method: "POST", url: `/boards/${fixture.target.id}/open`, headers: auth }),
    fixture.app.inject({ method: "POST", url: `/boards/${fixture.third.id}/open`, headers: auth }),
  ]);
  assert.equal(openedSource.json<{ hasMirrors: boolean }>().hasMirrors, true);
  assert.equal(openedTarget.json<{ hasMirrors: boolean }>().hasMirrors, true);
  assert.equal(openedUnlinked.json<{ hasMirrors: boolean }>().hasMirrors, false);

  const inbound = await fixture.app.inject({ method: "GET", url: `/boards/${fixture.target.id}/mirrors`, headers: auth });
  assert.equal(inbound.statusCode, 200);
  assert.deepEqual(inbound.json<Array<{ id: string }>>().map((row) => row.id), [mirror.id]);
  const outbound = await fixture.app.inject({ method: "GET", url: `/boards/${fixture.source.id}/outbound-mirrors`, headers: auth });
  assert.equal(outbound.statusCode, 200);
  const outboundRows = outbound.json<Array<{ id: string; lists: Array<{ sourceListId: string }> }>>();
  assert.deepEqual(outboundRows.map((row) => row.id), [mirror.id]);
  assert.deepEqual(outboundRows[0]?.lists.map((list) => list.sourceListId), [fixture.sourceList.id]);

  const sourceUpdated = await fixture.app.inject({
    method: "PATCH",
    url: `/boards/${fixture.source.id}/mirrors/${mirror.id}`,
    headers: auth,
    payload: { lists: [{ sourceListId: fixture.otherList.id }] },
  });
  assert.equal(sourceUpdated.statusCode, 200, sourceUpdated.body);
  assert.deepEqual(sourceUpdated.json<{ lists: Array<{ sourceListId: string }> }>().lists.map((list) => list.sourceListId), [fixture.otherList.id]);
  const updatedEvents = (await db.select().from(eventOutbox).where(and(
    eq(eventOutbox.eventType, "boardMirror:updated"),
    inArray(eventOutbox.scopeId, [fixture.source.id, fixture.target.id]),
  ))).filter((event) => (event.payload as { mirror?: { id?: string } }).mirror?.id === mirror.id);
  assert.deepEqual(new Set(updatedEvents.map((event) => event.scopeId)), new Set([fixture.source.id, fixture.target.id]));
  const sourcePause = await fixture.app.inject({ method: "PATCH", url: `/boards/${fixture.source.id}/mirrors/${mirror.id}`, headers: auth, payload: { paused: true } });
  assert.equal(sourcePause.statusCode, 200, "an admin who owns both sides retains target governance from the source URL");

  const paused = await fixture.app.inject({ method: "PATCH", url: `/boards/${fixture.target.id}/mirrors/${mirror.id}`, headers: auth, payload: { paused: true } });
  assert.equal(paused.statusCode, 200, paused.body);
  assert.ok(paused.json<{ pausedAt: string | null }>().pausedAt);
  const reverseWhilePaused = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.target.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.source.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(reverseWhilePaused.statusCode, 409, "pausing must not allow the board direction to reverse");
  const disabled = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors/${mirror.id}/source-disable`, headers: auth });
  assert.equal(disabled.statusCode, 200);
  const reverseWhileDisabled = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.target.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.source.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(reverseWhileDisabled.statusCode, 409, "source disabling must not allow the board direction to reverse");
  const resumed = await fixture.app.inject({ method: "PATCH", url: `/boards/${fixture.target.id}/mirrors/${mirror.id}`, headers: auth, payload: { paused: false } });
  assert.equal(resumed.statusCode, 200);
  assert.ok(resumed.json<{ sourceDisabledAt: string | null }>().sourceDisabledAt, "target resume must not clear source governance");
  const enabled = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors/${mirror.id}/source-enable`, headers: auth });
  assert.equal(enabled.statusCode, 200);
  const [row] = await db.select().from(boardMirrors).where(eq(boardMirrors.id, mirror.id));
  assert.equal(row?.pausedAt, null);
  assert.equal(row?.sourceDisabledAt, null);
  assert.ok(row?.reconcileRequestedAt);
});

void test("reciprocal mirror creation is serialized by board topology locks", async () => {
  const fixture = await setup();
  const auth = { authorization: `Bearer ${fixture.accessToken}` };
  const [forward, reverse] = await Promise.all([
    fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] } }),
    fixture.app.inject({ method: "POST", url: `/boards/${fixture.target.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.source.id, lists: [{ sourceListId: fixture.sourceList.id }] } }),
  ]);
  assert.deepEqual([forward.statusCode, reverse.statusCode].sort(), [201, 409]);
  assert.equal((await db.select().from(boardMirrors)).length, 1);
});

void test("card relationship status hides retained links whose counterpart was purged", async () => {
  const fixture = await setup();
  const auth = { authorization: `Bearer ${fixture.accessToken}` };
  const created = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  const mirror = created.json<{ id: string }>();
  const [sourceCard, targetCard] = await db.insert(cards).values([
    { listId: fixture.sourceList.id, boardId: fixture.source.id, title: "Source", position: "1000.0000000000", createdById: fixture.user.id },
    { listId: fixture.sourceList.id, boardId: fixture.target.id, title: "Copy", position: "1000.0000000000", createdById: fixture.user.id },
  ]).returning();
  await db.insert(externalLinks).values({ workspaceId: fixture.workspace.id, provider: `mirror:${mirror.id}`, externalType: "card", externalId: sourceCard!.id, entityType: "card", entityId: targetCard!.id });

  const live = await fixture.app.inject({ method: "GET", url: `/cards/${sourceCard!.id}/mirrors`, headers: auth });
  assert.equal(live.statusCode, 200, live.body);
  assert.deepEqual(live.json<{ asSource: Array<{ cardId: string }> }>().asSource.map((row) => row.cardId), [targetCard!.id]);

  await db.delete(cards).where(eq(cards.id, targetCard!.id));
  assert.equal((await db.select().from(externalLinks).where(eq(externalLinks.externalId, sourceCard!.id))).length, 1, "the recreation tombstone remains durable");
  const purged = await fixture.app.inject({ method: "GET", url: `/cards/${sourceCard!.id}/mirrors`, headers: auth });
  assert.deepEqual(purged.json(), { asSource: [], asTarget: [] });
});

void test("deleting a mirror removes worker links but leaves target copies", async () => {
  const fixture = await setup();
  const auth = { authorization: `Bearer ${fixture.accessToken}` };
  const created = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(created.statusCode, 201);
  const mirror = created.json<{ id: string }>();
  const [sourceCard, targetCard] = await db.insert(cards).values([
    { listId: fixture.sourceList.id, boardId: fixture.source.id, title: "Source", position: "1000.0000000000", createdById: fixture.user.id },
    { listId: fixture.sourceList.id, boardId: fixture.target.id, title: "Copy", position: "1000.0000000000", createdById: fixture.user.id },
  ]).returning();
  await db.insert(externalLinks).values({ workspaceId: fixture.workspace.id, provider: `mirror:${mirror.id}`, externalType: "card", externalId: sourceCard!.id, entityType: "card", entityId: targetCard!.id });
  const deleted = await fixture.app.inject({ method: "DELETE", url: `/boards/${fixture.source.id}/mirrors/${mirror.id}`, headers: auth });
  assert.equal(deleted.statusCode, 204, deleted.body);
  assert.equal((await db.select().from(cards).where(eq(cards.id, targetCard!.id))).length, 1);
  assert.equal((await db.select().from(externalLinks).where(and(eq(externalLinks.workspaceId, fixture.workspace.id), eq(externalLinks.provider, `mirror:${mirror.id}`)))).length, 0);
  const deletedEvents = (await db.select().from(eventOutbox).where(and(
    eq(eventOutbox.eventType, "boardMirror:deleted"),
    inArray(eventOutbox.scopeId, [fixture.source.id, fixture.target.id]),
  ))).filter((event) => (event.payload as { mirrorId?: string }).mirrorId === mirror.id);
  assert.deepEqual(new Set(deletedEvents.map((event) => event.scopeId)), new Set([fixture.source.id, fixture.target.id]));
});

void test("disabling workspace board linking deletes its mirrors and blocks new linking", async () => {
  const fixture = await setup();
  const auth = { authorization: `Bearer ${fixture.accessToken}` };
  const created = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(created.statusCode, 201, created.body);
  const mirror = created.json<{ id: string }>();
  const [sourceCard, targetCard] = await db.insert(cards).values([
    { listId: fixture.sourceList.id, boardId: fixture.source.id, title: "Source", position: "1000.0000000000", createdById: fixture.user.id },
    { listId: fixture.sourceList.id, boardId: fixture.target.id, title: "Copy", position: "1000.0000000000", createdById: fixture.user.id },
  ]).returning();
  await db.insert(externalLinks).values({ workspaceId: fixture.workspace.id, provider: `mirror:${mirror.id}`, externalType: "card", externalId: sourceCard!.id, entityType: "card", entityId: targetCard!.id });

  const status = await fixture.app.inject({ method: "GET", url: `/workspaces/${fixture.workspace.id}/mirror-status`, headers: auth });
  assert.equal(status.statusCode, 200, status.body);
  assert.deepEqual(status.json(), { count: 1 });

  const disabled = await fixture.app.inject({ method: "PATCH", url: `/workspaces/${fixture.workspace.id}`, headers: auth, payload: { boardLinkingEnabled: false } });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.equal(disabled.json<{ boardLinkingEnabled: boolean }>().boardLinkingEnabled, false);
  assert.equal((await db.select().from(boardMirrors).where(eq(boardMirrors.id, mirror.id))).length, 0);
  assert.equal((await db.select().from(externalLinks).where(eq(externalLinks.provider, `mirror:${mirror.id}`))).length, 0);
  assert.equal((await db.select().from(cards).where(eq(cards.id, targetCard!.id))).length, 1, "disabling leaves target copies in place");
  const deletedEvents = (await db.select().from(eventOutbox).where(and(
    eq(eventOutbox.eventType, "boardMirror:deleted"),
    inArray(eventOutbox.scopeId, [fixture.source.id, fixture.target.id]),
  ))).filter((event) => (event.payload as { mirrorId?: string }).mirrorId === mirror.id);
  assert.deepEqual(new Set(deletedEvents.map((event) => event.scopeId)), new Set([fixture.source.id, fixture.target.id]));

  const targets = await fixture.app.inject({ method: "GET", url: `/mirror-target-boards?sourceBoardId=${fixture.source.id}`, headers: auth });
  assert.equal(targets.statusCode, 200, targets.body);
  assert.deepEqual(targets.json(), { targets: [], sourceBlockedByIncomingMirror: false });
  const recreated = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(recreated.statusCode, 400, recreated.body);

  const opened = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/open`, headers: auth });
  assert.equal(opened.statusCode, 200, opened.body);
  assert.equal(opened.json<{ boardLinkingEnabled: boolean }>().boardLinkingEnabled, false);
});

void test("mirror target discovery identifies standalone backing workspaces", async () => {
  const fixture = await setup();
  const auth = { authorization: `Bearer ${fixture.accessToken}` };
  const createStandalone = (name: string) => fixture.app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { kind: "board", name, initialBoard: { name } },
  });
  // Create these in reverse alphabetical order. The sidebar sorts ungrouped standalone boards by
  // name, and candidate discovery must use that visible order rather than wrapper creation time.
  const standaloneTwoResponse = await createStandalone("Standalone 2");
  const standaloneOneResponse = await createStandalone("Standalone 1");
  assert.equal(standaloneTwoResponse.statusCode, 201, standaloneTwoResponse.body);
  assert.equal(standaloneOneResponse.statusCode, 201, standaloneOneResponse.body);
  const standaloneOne = standaloneOneResponse.json<{ id: string; initialBoard: { id: string } }>();

  const targetsResponse = await fixture.app.inject({ method: "GET", url: `/mirror-target-boards?sourceBoardId=${fixture.source.id}`, headers: auth });
  assert.equal(targetsResponse.statusCode, 200, targetsResponse.body);
  const targets = targetsResponse.json<{
    targets: Array<{ id: string; name: string; workspaceId: string; workspaceKind: string; organisationId: string; organisationName: string; standaloneGroupId: string | null; standaloneGroupTitle: string | null }>;
  }>().targets;
  assert.deepEqual(targets.filter((candidate) => candidate.workspaceKind === "board").map((candidate) => candidate.name), ["Standalone 1", "Standalone 2"]);
  const target = targets.find((candidate) => candidate.id === standaloneOne.initialBoard.id);
  assert.ok(target);
  assert.equal(target.workspaceId, standaloneOne.id);
  assert.equal(target.organisationId, fixture.user.clientId);
  assert.equal(target.organisationName, "Mirror Org");
  assert.equal(target.standaloneGroupId, null);
  assert.equal(target.standaloneGroupTitle, null);
});

void test("deleting a participating board emits mirror removal to the surviving board", async () => {
  const fixture = await setup();
  const auth = { authorization: `Bearer ${fixture.accessToken}` };
  const created = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: auth, payload: { targetBoardId: fixture.target.id, lists: [{ sourceListId: fixture.sourceList.id }] } });
  assert.equal(created.statusCode, 201, created.body);
  const mirror = created.json<{ id: string }>();

  const deleted = await fixture.app.inject({ method: "DELETE", url: `/boards/${fixture.source.id}`, headers: auth });
  assert.equal(deleted.statusCode, 204, deleted.body);
  assert.equal((await db.select().from(boardMirrors).where(eq(boardMirrors.id, mirror.id))).length, 0);
  const survivingEvents = (await db.select().from(eventOutbox).where(and(
    eq(eventOutbox.eventType, "boardMirror:deleted"),
    eq(eventOutbox.scopeId, fixture.target.id),
  ))).filter((event) => (event.payload as { mirrorId?: string }).mirrorId === mirror.id);
  assert.equal(survivingEvents.length, 1);

  const targetStatus = await fixture.app.inject({ method: "GET", url: `/boards/${fixture.target.id}/mirror-status`, headers: auth });
  assert.deepEqual(targetStatus.json(), { count: 0, inboundCount: 0, outboundCount: 0, canManage: false });
});

void test("cross-organisation mirror metadata follows ownership and either side can govern from the opposite board", async () => {
  const app = await buildIntegrationServer();
  const signup = async (orgName: string, email: string, displayName: string) => {
    const response = await app.inject({ method: "POST", url: "/auth/signup", payload: { orgName, email, password: "Abc12345", displayName } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<{ accessToken: string; user: { id: string; clientId: string } }>();
  };
  const createWorkspace = async (token: string, name: string) => {
    const response = await app.inject({ method: "POST", url: "/workspaces", headers: { authorization: `Bearer ${token}` }, payload: { name } });
    assert.equal(response.statusCode, 201, response.body);
    return response.json<{ id: string }>();
  };

  const orgAOwner = await signup("Target Org A", "mirror-org-a-owner@example.com", "Org A owner");
  const temporaryAdmin = await signup("Temporary Admin Org", "mirror-org-a-admin@example.com", "Org A admin");
  await db.insert(clientMembers).values({ clientId: orgAOwner.user.clientId, userId: temporaryAdmin.user.id, clientRole: "admin" });
  await db.update(users).set({ activeClientId: orgAOwner.user.clientId }).where(eq(users.id, temporaryAdmin.user.id));
  const adminLogin = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "mirror-org-a-admin@example.com", password: "Abc12345" } });
  assert.equal(adminLogin.statusCode, 200, adminLogin.body);
  const orgAAdmin = { ...temporaryAdmin, accessToken: adminLogin.json<{ accessToken: string }>().accessToken };
  const orgB = await signup("Source Org B", "mirror-org-b-owner@example.com", "Org B owner");
  const orgC = await signup("Unrelated Org C", "mirror-org-c-owner@example.com", "Org C guest");

  const targetWorkspace = await createWorkspace(orgAOwner.accessToken, "Target workspace");
  const sourceWorkspace = await createWorkspace(orgB.accessToken, "Source workspace");
  const [targetBoard] = await db.insert(boards).values({ workspaceId: targetWorkspace.id, name: "Target", position: "1000.0000000000" }).returning();
  const [sourceBoard, secondSourceBoard] = await db.insert(boards).values([
    { workspaceId: sourceWorkspace.id, name: "Source one", position: "1000.0000000000" },
    { workspaceId: sourceWorkspace.id, name: "Source two", position: "2000.0000000000" },
  ]).returning();
  assert.ok(targetBoard && sourceBoard && secondSourceBoard);
  const targetLists = await db.select().from(lists).where(eq(lists.workspaceId, targetWorkspace.id)).orderBy(lists.position);
  const sourceLists = await db.select().from(lists).where(eq(lists.workspaceId, sourceWorkspace.id)).orderBy(lists.position);
  assert.ok(targetLists[0] && sourceLists[0] && sourceLists[1]);

  await db.insert(boardMembers).values([
    { boardId: targetBoard.id, userId: orgAOwner.user.id, role: "editor" },
    { boardId: targetBoard.id, userId: orgAAdmin.user.id, role: "editor" },
    { boardId: targetBoard.id, userId: orgB.user.id, role: "editor" },
    { boardId: targetBoard.id, userId: orgC.user.id, role: "editor" },
    { boardId: sourceBoard.id, userId: orgAOwner.user.id, role: "editor" },
    { boardId: sourceBoard.id, userId: orgAAdmin.user.id, role: "editor" },
    { boardId: sourceBoard.id, userId: orgB.user.id, role: "editor" },
    { boardId: secondSourceBoard.id, userId: orgAOwner.user.id, role: "editor" },
    { boardId: secondSourceBoard.id, userId: orgAAdmin.user.id, role: "editor" },
    { boardId: secondSourceBoard.id, userId: orgB.user.id, role: "editor" },
  ]);

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  const created = await app.inject({
    method: "POST",
    url: `/boards/${sourceBoard.id}/mirrors`,
    headers: auth(orgAAdmin.accessToken),
    payload: { targetBoardId: targetBoard.id, lists: [{ sourceListId: sourceLists[0].id, targetListId: targetLists[0].id }] },
  });
  assert.equal(created.statusCode, 201, created.body);
  const mirror = created.json<{ id: string; manageSource: boolean; manageTarget: boolean }>();
  assert.equal(mirror.manageSource, false);
  assert.equal(mirror.manageTarget, true);

  const [orgAStatus, orgBStatus, orgCStatus] = await Promise.all([
    app.inject({ method: "GET", url: `/boards/${targetBoard.id}/mirror-status`, headers: auth(orgAOwner.accessToken) }),
    app.inject({ method: "GET", url: `/boards/${targetBoard.id}/mirror-status`, headers: auth(orgB.accessToken) }),
    app.inject({ method: "GET", url: `/boards/${targetBoard.id}/mirror-status`, headers: auth(orgC.accessToken) }),
  ]);
  assert.deepEqual(orgAStatus.json(), { count: 1, inboundCount: 1, outboundCount: 0, canManage: true });
  assert.deepEqual(orgBStatus.json(), { count: 1, inboundCount: 1, outboundCount: 0, canManage: true });
  assert.deepEqual(orgCStatus.json(), { count: 0, inboundCount: 0, outboundCount: 0, canManage: false });

  const [orgAOpen, orgBOpen, orgCOpen] = await Promise.all([
    app.inject({ method: "POST", url: `/boards/${sourceBoard.id}/open`, headers: auth(orgAOwner.accessToken) }),
    app.inject({ method: "POST", url: `/boards/${targetBoard.id}/open`, headers: auth(orgB.accessToken) }),
    app.inject({ method: "POST", url: `/boards/${targetBoard.id}/open`, headers: auth(orgC.accessToken) }),
  ]);
  assert.equal(orgAOpen.json<{ hasMirrors: boolean }>().hasMirrors, true);
  assert.equal(orgBOpen.json<{ hasMirrors: boolean }>().hasMirrors, true);
  assert.equal(orgCOpen.json<{ hasMirrors: boolean }>().hasMirrors, false);

  const targetAdminPauseFromSource = await app.inject({ method: "PATCH", url: `/boards/${sourceBoard.id}/mirrors/${mirror.id}`, headers: auth(orgAAdmin.accessToken), payload: { paused: true } });
  assert.equal(targetAdminPauseFromSource.statusCode, 200, targetAdminPauseFromSource.body);
  const targetAdminSourceDisable = await app.inject({ method: "POST", url: `/boards/${sourceBoard.id}/mirrors/${mirror.id}/source-disable`, headers: auth(orgAAdmin.accessToken), payload: {} });
  assert.equal(targetAdminSourceDisable.statusCode, 403);
  const sourceAdminDisableFromTarget = await app.inject({ method: "POST", url: `/boards/${targetBoard.id}/mirrors/${mirror.id}/source-disable`, headers: auth(orgB.accessToken), payload: {} });
  assert.equal(sourceAdminDisableFromTarget.statusCode, 200, sourceAdminDisableFromTarget.body);
  const sourceAdminPause = await app.inject({ method: "PATCH", url: `/boards/${targetBoard.id}/mirrors/${mirror.id}`, headers: auth(orgB.accessToken), payload: { paused: false } });
  assert.equal(sourceAdminPause.statusCode, 403);

  const sourceOptions = await app.inject({ method: "GET", url: `/mirror-source-boards?targetBoardId=${targetBoard.id}`, headers: auth(orgAAdmin.accessToken) });
  assert.equal(sourceOptions.statusCode, 200, sourceOptions.body);
  const sourceOptionIds = sourceOptions.json<{ sources: Array<{ id: string }> }>().sources.map((board) => board.id);
  assert.ok(sourceOptionIds.includes(secondSourceBoard.id), "editable guest boards are eligible inbound sources");
  assert.equal(sourceOptionIds.includes(sourceBoard.id), false, "the existing source/target pair is not offered twice");
  const secondCreated = await app.inject({
    method: "POST",
    url: `/boards/${secondSourceBoard.id}/mirrors`,
    headers: auth(orgAAdmin.accessToken),
    payload: { targetBoardId: targetBoard.id, lists: [{ sourceListId: sourceLists[1].id, targetListId: targetLists[0].id }] },
  });
  assert.equal(secondCreated.statusCode, 201, secondCreated.body);

  const [sourceCard, targetCard] = await db.insert(cards).values([
    { listId: sourceLists[0].id, boardId: sourceBoard.id, title: "Source card", position: "1000.0000000000", createdById: orgB.user.id },
    { listId: targetLists[0].id, boardId: targetBoard.id, title: "Target card", position: "1000.0000000000", createdById: orgAOwner.user.id },
  ]).returning();
  assert.ok(sourceCard && targetCard);
  await db.insert(externalLinks).values({ workspaceId: targetWorkspace.id, provider: `mirror:${mirror.id}`, externalType: "card", externalId: sourceCard.id, entityType: "card", entityId: targetCard.id });
  const [orgAProvenance, orgBProvenance, orgCProvenance] = await Promise.all([
    app.inject({ method: "GET", url: `/cards/${targetCard.id}/mirrors`, headers: auth(orgAOwner.accessToken) }),
    app.inject({ method: "GET", url: `/cards/${targetCard.id}/mirrors`, headers: auth(orgB.accessToken) }),
    app.inject({ method: "GET", url: `/cards/${targetCard.id}/mirrors`, headers: auth(orgC.accessToken) }),
  ]);
  assert.equal(orgAProvenance.json<{ asTarget: unknown[] }>().asTarget.length, 1);
  assert.equal(orgBProvenance.json<{ asTarget: unknown[] }>().asTarget.length, 1);
  assert.deepEqual(orgCProvenance.json(), { asSource: [], asTarget: [] });

  const orgCActivity = await app.inject({ method: "GET", url: `/boards/${targetBoard.id}/activity`, headers: auth(orgC.accessToken) });
  assert.equal(orgCActivity.statusCode, 200, orgCActivity.body);
  assert.equal(orgCActivity.json<Array<{ type: string; data: { action: string } }>>().some((item) => item.data.action.startsWith("mirror:")), false);
  const mirrorActivities = await db.select({ id: activityEvents.id }).from(activityEvents).where(eq(activityEvents.action, "mirror:created"));
  assert.ok(mirrorActivities.length >= 4, "both creations retain source and target audit rows");

  const directEvents = (await db.select().from(directRealtimeOutbox).where(eq(directRealtimeOutbox.eventType, "boardMirror:created")))
    .filter((event) => (event.payload as { mirror?: { id?: string } }).mirror?.id === mirror.id);
  const directAudience = new Set(directEvents.map((event) => event.userId));
  assert.ok(directAudience.has(orgAOwner.user.id));
  assert.ok(directAudience.has(orgAAdmin.user.id));
  assert.ok(directAudience.has(orgB.user.id));
  assert.equal(directAudience.has(orgC.user.id), false);
  const durableEvents = (await db.select().from(eventOutbox).where(eq(eventOutbox.eventType, "boardMirror:created")))
    .filter((event) => (event.payload as { mirror?: { id?: string } }).mirror?.id === mirror.id);
  assert.deepEqual(new Set(durableEvents.map((event) => event.scopeId)), new Set([sourceBoard.id, targetBoard.id]));
});

void test("a guest-created board sync is plan-blocked when either participating organisation becomes Free", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  try {
    const app = await buildIntegrationServer();
    const signup = async (orgName: string, email: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/auth/signup",
        payload: { orgName, email, password: "Abc12345", displayName: `${orgName} owner` },
      });
      assert.equal(response.statusCode, 200, response.body);
      return response.json<{ accessToken: string; user: { id: string; clientId: string } }>();
    };
    const sourceOwner = await signup("Expiring Trial Source", "mirror-expiring-source@example.com");
    const targetOwner = await signup("Paid Sync Target", "mirror-paid-target@example.com");
    await convertClientPlan(targetOwner.user.clientId, { plan: "paid", billingStatus: "active" });
    const auth = (token: string) => ({ authorization: `Bearer ${token}` });
    const createWorkspace = async (token: string, name: string) => {
      const response = await app.inject({ method: "POST", url: "/workspaces", headers: auth(token), payload: { name } });
      assert.equal(response.statusCode, 201, response.body);
      return response.json<{ id: string }>();
    };
    const sourceWorkspace = await createWorkspace(sourceOwner.accessToken, "Trial source workspace");
    const targetWorkspace = await createWorkspace(targetOwner.accessToken, "Paid target workspace");
    const [sourceBoard, freeCandidateSource, freeCandidateTarget] = await db.insert(boards).values([
      { workspaceId: sourceWorkspace.id, name: "Source", position: "1000.0000000000" },
      { workspaceId: sourceWorkspace.id, name: "Free candidate source", position: "2000.0000000000" },
      { workspaceId: sourceWorkspace.id, name: "Free candidate target", position: "3000.0000000000" },
    ]).returning();
    const [targetBoard] = await db.insert(boards).values({ workspaceId: targetWorkspace.id, name: "Target", position: "1000.0000000000" }).returning();
    assert.ok(sourceBoard && freeCandidateSource && freeCandidateTarget && targetBoard);
    const [sourceList] = await db.select().from(lists).where(eq(lists.workspaceId, sourceWorkspace.id)).orderBy(lists.position).limit(1);
    const [targetList] = await db.select().from(lists).where(eq(lists.workspaceId, targetWorkspace.id)).orderBy(lists.position).limit(1);
    assert.ok(sourceList && targetList);
    await db.insert(boardMembers).values({ boardId: sourceBoard.id, userId: targetOwner.user.id, role: "editor" });

    const created = await app.inject({
      method: "POST",
      url: `/boards/${sourceBoard.id}/mirrors`,
      headers: auth(targetOwner.accessToken),
      payload: { targetBoardId: targetBoard.id, lists: [{ sourceListId: sourceList.id, targetListId: targetList.id }] },
    });
    assert.equal(created.statusCode, 201, created.body);
    const mirror = created.json<{ id: string; planBlocked: boolean }>();
    assert.equal(mirror.planBlocked, false);

    // Leave a source event queued before expiry. The plan transition, not creator membership, must
    // be the worker boundary: this event remains pending while either board owner is Free.
    const queuedCard = await app.inject({
      method: "POST",
      url: `/boards/${sourceBoard.id}/lists/${sourceList.id}/cards`,
      headers: auth(sourceOwner.accessToken),
      payload: { title: "Queued before trial expiry" },
    });
    assert.equal(queuedCard.statusCode, 201, queuedCard.body);
    const queuedCardId = queuedCard.json<{ id: string }>().id;

    await convertClientPlan(sourceOwner.user.clientId, { plan: "free", billingStatus: "none" });
    assert.equal(await db.$count(boardMembers, and(eq(boardMembers.boardId, sourceBoard.id), eq(boardMembers.userId, targetOwner.user.id))), 0, "the Free conversion removes the creator's guest membership");
    assert.equal(await db.$count(boardMirrors, eq(boardMirrors.id, mirror.id)), 1, "the board-owned sync configuration is retained");

    const freeCreate = await app.inject({
      method: "POST",
      url: `/boards/${freeCandidateSource.id}/mirrors`,
      headers: auth(sourceOwner.accessToken),
      payload: { targetBoardId: freeCandidateTarget.id, lists: [{ sourceListId: sourceList.id }] },
    });
    assert.equal(freeCreate.statusCode, 403, freeCreate.body);
    assert.equal(freeCreate.json<{ code: string; limit: string }>().limit, "boardSync");

    const blockedRun = await processBoardMirrors();
    assert.equal(blockedRun.mirrors, 0);
    assert.equal(await db.$count(externalLinks, and(eq(externalLinks.provider, `mirror:${mirror.id}`), eq(externalLinks.externalId, queuedCardId))), 0);
    const blockedStatus = await app.inject({ method: "GET", url: `/boards/${targetBoard.id}/mirrors`, headers: auth(targetOwner.accessToken) });
    assert.equal(blockedStatus.statusCode, 200, blockedStatus.body);
    assert.equal(blockedStatus.json<Array<{ planBlocked: boolean }>>()[0]?.planBlocked, true);

    await convertClientPlan(sourceOwner.user.clientId, { plan: "paid", billingStatus: "active" });
    const resumedRun = await processBoardMirrors();
    assert.equal(resumedRun.mirrors, 1);
    assert.ok(resumedRun.tailedEvents > 0, "the retained cursor catches up on source events after upgrade");
    assert.ok(resumedRun.appliedCards > 0, "caught-up source events are applied after upgrade");
    assert.equal(await db.$count(externalLinks, and(eq(externalLinks.provider, `mirror:${mirror.id}`), eq(externalLinks.externalId, queuedCardId))), 1, "an otherwise-active sync catches up after both owners regain Pro");
    const resumedStatus = await app.inject({ method: "GET", url: `/boards/${targetBoard.id}/mirrors`, headers: auth(targetOwner.accessToken) });
    assert.equal(resumedStatus.json<Array<{ planBlocked: boolean }>>()[0]?.planBlocked, false);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
});

// Failure this catches: the mirror worker copies every card in the mapped lists with system
// authority, so a member limited to their assigned items could export the whole board through it.
void test("a member limited to assigned items cannot mirror the board out", async () => {
  const fixture = await setup();
  const guest = await signupOwner(fixture.app, { orgName: "Guest Org", email: "mirror-restricted-guest@example.com", displayName: "Guest" });
  const guestAuth = { authorization: `Bearer ${guest.accessToken}` };
  const guestWorkspace = await fixture.app.inject({ method: "POST", url: "/workspaces", headers: guestAuth, payload: { name: "Guest workspace" } });
  assert.equal(guestWorkspace.statusCode, 201, guestWorkspace.body);
  const guestWorkspaceId = guestWorkspace.json<{ id: string }>().id;
  const [guestBoard] = await db.insert(boards).values({ workspaceId: guestWorkspaceId, name: "Guest target", position: "1000.0000000000" }).returning();
  const [guestList] = await db.select().from(lists).where(eq(lists.workspaceId, guestWorkspaceId)).orderBy(lists.position).limit(1);
  await db.insert(boardMembers).values({ boardId: fixture.source.id, userId: guest.user.id, role: "editor", assignedItemsOnly: true });
  const payload = { targetBoardId: guestBoard!.id, lists: [{ sourceListId: fixture.sourceList.id, targetListId: guestList!.id }] };

  const blocked = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: guestAuth, payload });
  assert.equal(blocked.statusCode, 403, blocked.body);
  const discovery = await fixture.app.inject({ method: "GET", url: `/mirror-target-boards?sourceBoardId=${fixture.source.id}`, headers: guestAuth });
  assert.equal(discovery.statusCode, 403, discovery.body);
  assert.equal((await db.select().from(boardMirrors).where(eq(boardMirrors.sourceBoardId, fixture.source.id))).length, 0);
  const sourceOptionIds = async () => {
    const res = await fixture.app.inject({ method: "GET", url: `/mirror-source-boards?targetBoardId=${guestBoard!.id}`, headers: guestAuth });
    assert.equal(res.statusCode, 200, res.body);
    return res.json<{ sources: Array<{ id: string }> }>().sources.map((board) => board.id);
  };
  assert.equal((await sourceOptionIds()).includes(fixture.source.id), false, "restricted editors are not offered the board as a source");

  // Control: the same editor without the restriction may create it.
  await db.update(boardMembers).set({ assignedItemsOnly: false }).where(and(eq(boardMembers.boardId, fixture.source.id), eq(boardMembers.userId, guest.user.id)));
  assert.equal((await sourceOptionIds()).includes(fixture.source.id), true);
  // A suspended host organisation's boards drop out of the picker.
  await db.update(clients).set({ suspendedAt: new Date() }).where(eq(clients.id, fixture.user.clientId));
  assert.equal((await sourceOptionIds()).includes(fixture.source.id), false, "suspended organisations are not disclosed");
  await db.update(clients).set({ suspendedAt: null }).where(eq(clients.id, fixture.user.clientId));
  const allowed = await fixture.app.inject({ method: "POST", url: `/boards/${fixture.source.id}/mirrors`, headers: guestAuth, payload });
  assert.equal(allowed.statusCode, 201, allowed.body);
});
