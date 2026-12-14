import "../test/setup.integration.js";
import { insertTestUsers } from "../test/user-fixtures.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { io as connect, type Socket } from "socket.io-client";
import { boardMembers, boards, clientMembers, workspaceMembers } from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import { db } from "../db.js";
import { getRedis } from "../redis.js";
import { buildIntegrationServer } from "../test/integration.js";
import { broadcastToBoard } from "./broadcast.js";
import { emitBoardRebalancedToVisibleUsers, emitToWorkspace, emitToWorkspaceAdmins } from "./emit.js";
import { signupOwner } from "../test/api-fixtures.js";

async function listenWithRealtime() {
  const app = await buildIntegrationServer({ enableRealtime: true });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind a TCP port");
  return { app, url: `http://127.0.0.1:${address.port}` };
}

async function createWorkspace(app: Awaited<ReturnType<typeof listenWithRealtime>>["app"], accessToken: string): Promise<{ id: string }> {
  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Realtime" },
  });
  assert.equal(created.statusCode, 201);
  return created.json<{ id: string }>();
}

function connectSocket(url: string, token: string): Promise<Socket> {
  const socket = connect(url, {
    auth: { token },
    reconnection: false,
    transports: ["websocket"],
  });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("socket connect timed out")), 2_000);
    socket.once("connect", () => {
      clearTimeout(timeout);
      resolve(socket);
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

function expectConnectError(url: string, token: string): Promise<void> {
  const socket = connect(url, {
    auth: { token },
    reconnection: false,
    transports: ["websocket"],
  });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("socket connect_error timed out"));
    }, 2_000);
    socket.once("connect", () => {
      clearTimeout(timeout);
      socket.close();
      reject(new Error("socket unexpectedly connected"));
    });
    socket.once("connect_error", () => {
      clearTimeout(timeout);
      socket.close();
      resolve();
    });
  });
}

function waitForDisconnect(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("socket disconnect timed out")), 2_000);
    socket.once("disconnect", (reason) => {
      clearTimeout(timeout);
      resolve(reason);
    });
  });
}

function emitWorkspaceJoin(socket: Socket, workspaceId: string): Promise<boolean> {
  return new Promise((resolve) => {
    socket.emit("workspace:join", workspaceId, resolve);
  });
}

function emitBoardJoin(socket: Socket, boardId: string): Promise<boolean> {
  return new Promise((resolve) => {
    socket.emit("board:join", boardId, resolve);
  });
}

function nextPresenceSnapshot(socket: Socket, workspaceId: string): Promise<{ onlineUserIds: string[] }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("presence snapshot timed out")), 2_000);
    socket.on("presence:snapshot", function handler(payload: { workspaceId: string; onlineUserIds: string[] }) {
      if (payload.workspaceId !== workspaceId) return;
      clearTimeout(timeout);
      socket.off("presence:snapshot", handler);
      resolve({ onlineUserIds: payload.onlineUserIds });
    });
  });
}

function nextPresenceChange(socket: Socket, workspaceId: string, userId: string, online: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("presence change timed out")), 2_000);
    socket.on("presence:changed", function handler(payload: { workspaceId: string; userId: string; online: boolean }) {
      if (payload.workspaceId !== workspaceId || payload.userId !== userId || payload.online !== online) return;
      clearTimeout(timeout);
      socket.off("presence:changed", handler);
      resolve();
    });
  });
}

function nextEvent<T = unknown>(socket: Socket, event: string, timeoutMs = 2_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`${event} timed out`));
    }, timeoutMs);
    function handler(payload: T) {
      clearTimeout(timeout);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.once(event, handler);
  });
}

function noEvent(socket: Socket, event: string, timeoutMs = 150): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, timeoutMs);
    function handler() {
      clearTimeout(timeout);
      socket.off(event, handler);
      reject(new Error(`${event} unexpectedly received`));
    }
    socket.once(event, handler);
  });
}

void test("workspace member removal disconnects the user's live sockets", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-evict-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [member] = await insertTestUsers(db, {
      clientId: owner.user.clientId,
      clientRole: "member",
      email: "socket-evict-member@example.com",
      passwordHash: "x",
      displayName: "Member",
    })
    .returning();
  assert.ok(member);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: member.id, role: "member" });

  const memberToken = app.jwt.sign({ sub: member.id, cid: owner.user.clientId, role: "member" });
  const socket = await connectSocket(url, memberToken);
  const disconnected = waitForDisconnect(socket);

  const removed = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/members/${member.id}`,
    headers: { authorization: `Bearer ${owner.accessToken}` },
  });
  assert.equal(removed.statusCode, 204);
  assert.equal(await disconnected, "io server disconnect");
});

void test("socket handshake uses the current org role instead of stale JWT role claims", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-stale-role-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [member] = await insertTestUsers(db, {
      clientId: owner.user.clientId,
      clientRole: "member",
      email: "socket-stale-role-member@example.com",
      passwordHash: "x",
      displayName: "Member",
    })
    .returning();
  assert.ok(member);

  const staleOwnerToken = app.jwt.sign({ sub: member.id, cid: owner.user.clientId, role: "owner" });
  const socket = await connectSocket(url, staleOwnerToken);
  try {
    assert.equal(await emitWorkspaceJoin(socket, workspace.id), false);
  } finally {
    socket.close();
  }
});

void test("cross-org board guests can join workspace presence without joining workspace event rooms", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-guest-presence-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Guest board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const guest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-guest-presence-guest@external.test" });
  assert.notEqual(guest.user.clientId, owner.user.clientId);
  const outsider = await signupOwner(app, { orgName: "Realtime Test", email: "socket-guest-presence-outsider@external.test" });
  assert.notEqual(outsider.user.clientId, owner.user.clientId);
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "editor" });

  const ownerSocket = await connectSocket(url, owner.accessToken);
  const guestSocket = await connectSocket(url, guest.accessToken);
  const outsiderSocket = await connectSocket(url, outsider.accessToken);
  try {
    const ownerSnapshot = nextPresenceSnapshot(ownerSocket, workspace.id);
    assert.equal(await emitWorkspaceJoin(ownerSocket, workspace.id), true);
    assert.ok((await ownerSnapshot).onlineUserIds.includes(owner.user.id));

    const guestChanged = nextPresenceChange(ownerSocket, workspace.id, guest.user.id, true);
    const guestSnapshot = nextPresenceSnapshot(guestSocket, workspace.id);
    assert.equal(await emitWorkspaceJoin(guestSocket, workspace.id), true);
    assert.ok((await guestSnapshot).onlineUserIds.includes(guest.user.id));
    await guestChanged;

    assert.equal(await emitWorkspaceJoin(outsiderSocket, workspace.id), false);

    const leakedWorkspaceEvent = new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        guestSocket.off("board:created", handler);
        resolve(false);
      }, 150);
      function handler() {
        clearTimeout(timeout);
        resolve(true);
      }
      guestSocket.once("board:created", handler);
    });
    const created = await app.inject({
      method: "POST",
      url: `/workspaces/${workspace.id}/boards`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Workspace-only event" },
    });
    assert.equal(created.statusCode, 201);
    assert.equal(await leakedWorkspaceEvent, false);
  } finally {
    ownerSocket.close();
    guestSocket.close();
    outsiderSocket.close();
  }
});

void test("board-visible workspace metadata reaches ordinary and restricted guests without leaking membership events", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-guest-metadata-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Guest metadata", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const guest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-guest-metadata-member@external.test" });
  const restrictedGuest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-guest-metadata-restricted@external.test" });
  const outsider = await signupOwner(app, { orgName: "Realtime Test", email: "socket-guest-metadata-outsider@external.test" });
  await db.insert(boardMembers).values([
    { boardId: board.id, userId: guest.user.id, role: "observer" },
    {
      boardId: board.id,
      userId: restrictedGuest.user.id,
      role: "observer",
      assignedItemsOnly: true,
    },
  ]);

  const guestSocket = await connectSocket(url, guest.accessToken);
  const restrictedSocket = await connectSocket(url, restrictedGuest.accessToken);
  const outsiderSocket = await connectSocket(url, outsider.accessToken);
  try {
    assert.equal(await emitBoardJoin(guestSocket, board.id), true);
    assert.equal(await emitBoardJoin(restrictedSocket, board.id), true);
    const guestEvent = nextEvent<{ workspaceId: string; listId: string }>(guestSocket, "list:deleted");
    const restrictedEvent = nextEvent<{ workspaceId: string; listId: string }>(restrictedSocket, "list:deleted");
    const outsiderNoEvent = noEvent(outsiderSocket, "list:deleted");
    await emitToWorkspace(workspace.id, "list:deleted", {
      workspaceId: workspace.id,
      listId: "00000000-0000-4000-8000-000000000001",
    });
    assert.equal((await guestEvent).workspaceId, workspace.id);
    assert.equal((await restrictedEvent).workspaceId, workspace.id);
    await outsiderNoEvent;

    const guestNoMembership = noEvent(guestSocket, "workspace:member:removed");
    const restrictedNoMembership = noEvent(restrictedSocket, "workspace:member:removed");
    await emitToWorkspace(workspace.id, "workspace:member:removed", {
      workspaceId: workspace.id,
      userId: owner.user.id,
    });
    await Promise.all([guestNoMembership, restrictedNoMembership]);
  } finally {
    guestSocket.close();
    restrictedSocket.close();
    outsiderSocket.close();
  }
});

void test("board lifecycle events reach only users with board access", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-board-lifecycle-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Private lifecycle", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [workspaceOnly] = await insertTestUsers(db, {
      clientId: owner.user.clientId,
      clientRole: "member",
      email: "socket-board-lifecycle-workspace-only@example.com",
      passwordHash: "x",
      displayName: "Workspace Only",
    })
    .returning();
  const [boardMember] = await insertTestUsers(db, {
      clientId: owner.user.clientId,
      clientRole: "member",
      email: "socket-board-lifecycle-board-member@example.com",
      passwordHash: "x",
      displayName: "Board Member",
    })
    .returning();
  assert.ok(workspaceOnly);
  assert.ok(boardMember);
  const guest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-board-lifecycle-guest@external.test" });
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: workspaceOnly.id, role: "member" },
    { workspaceId: workspace.id, userId: boardMember.id, role: "member" },
  ]);
  await db.insert(boardMembers).values([
    { boardId: board.id, userId: boardMember.id, role: "editor" },
    { boardId: board.id, userId: guest.user.id, role: "observer" },
  ]);

  const workspaceOnlySocket = await connectSocket(url, app.jwt.sign({ sub: workspaceOnly.id, cid: owner.user.clientId, role: "member" }));
  const boardMemberSocket = await connectSocket(url, app.jwt.sign({ sub: boardMember.id, cid: owner.user.clientId, role: "member" }));
  const guestSocket = await connectSocket(url, guest.accessToken);
  try {
    assert.equal(await emitWorkspaceJoin(workspaceOnlySocket, workspace.id), true);
    assert.equal(await emitWorkspaceJoin(boardMemberSocket, workspace.id), true);
    assert.equal(await emitWorkspaceJoin(guestSocket, workspace.id), true);

    const memberUpdated = nextEvent<{ board: { id: string; name: string } }>(boardMemberSocket, "board:updated");
    const guestUpdated = nextEvent<{ board: { id: string; name: string } }>(guestSocket, "board:updated");
    const workspaceOnlyNoUpdate = noEvent(workspaceOnlySocket, "board:updated");
    const updated = await app.inject({
      method: "PATCH",
      url: `/boards/${board.id}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Renamed lifecycle" },
    });
    assert.equal(updated.statusCode, 200);
    assert.equal((await memberUpdated).board.name, "Renamed lifecycle");
    assert.equal((await guestUpdated).board.name, "Renamed lifecycle");
    await workspaceOnlyNoUpdate;

    const memberDeleted = nextEvent<{ boardId: string }>(boardMemberSocket, "board:deleted");
    const guestDeleted = nextEvent<{ boardId: string }>(guestSocket, "board:deleted");
    const workspaceOnlyNoDelete = noEvent(workspaceOnlySocket, "board:deleted");
    const deleted = await app.inject({
      method: "DELETE",
      url: `/boards/${board.id}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    assert.equal(deleted.statusCode, 204);
    assert.equal((await memberDeleted).boardId, board.id);
    assert.equal((await guestDeleted).boardId, board.id);
    await workspaceOnlyNoDelete;
  } finally {
    workspaceOnlySocket.close();
    boardMemberSocket.close();
    guestSocket.close();
  }
});

void test("board rebalance payloads are filtered to each user's visible boards", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-board-rebalance-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [visibleBoard, hiddenBoard] = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "Visible", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Hidden", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(visibleBoard);
  assert.ok(hiddenBoard);
  const guest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-board-rebalance-guest@external.test" });
  await db.insert(boardMembers).values({ boardId: visibleBoard.id, userId: guest.user.id, role: "observer" });

  const ownerSocket = await connectSocket(url, owner.accessToken);
  const guestSocket = await connectSocket(url, guest.accessToken);
  try {
    const ownerEvent = nextEvent<{ positions: { id: string }[] }>(ownerSocket, "board:rebalanced");
    const guestEvent = nextEvent<{ positions: { id: string }[] }>(guestSocket, "board:rebalanced");
    await emitBoardRebalancedToVisibleUsers(workspace.id, {
      workspaceId: workspace.id,
      positions: [
        { id: visibleBoard.id, position: "100.0000000000" },
        { id: hiddenBoard.id, position: "200.0000000000" },
      ],
    });

    assert.deepEqual((await ownerEvent).positions.map((p) => p.id).sort(), [hiddenBoard.id, visibleBoard.id].sort());
    assert.deepEqual((await guestEvent).positions.map((p) => p.id), [visibleBoard.id]);
  } finally {
    ownerSocket.close();
    guestSocket.close();
  }
});

void test("workspace admin filtered events exclude ordinary workspace members", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-admin-filter-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [member] = await insertTestUsers(db, {
      clientId: owner.user.clientId,
      clientRole: "member",
      email: "socket-admin-filter-member@example.com",
      passwordHash: "x",
      displayName: "Member",
    })
    .returning();
  assert.ok(member);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: member.id, role: "member" });

  const ownerSocket = await connectSocket(url, owner.accessToken);
  const memberSocket = await connectSocket(url, app.jwt.sign({ sub: member.id, cid: owner.user.clientId, role: "member" }));
  try {
    const ownerEvent = nextEvent(ownerSocket, "automation:deleted");
    const memberNoEvent = noEvent(memberSocket, "automation:deleted");
    await emitToWorkspaceAdmins(workspace.id, "automation:deleted", { workspaceId: workspace.id, automationId: "00000000-0000-0000-0000-000000000001" });
    await ownerEvent;
    await memberNoEvent;
  } finally {
    ownerSocket.close();
    memberSocket.close();
  }
});

void test("board guests see presence only for members of their shared boards", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-private-guest-presence-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Private guest board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [hiddenMember] = await insertTestUsers(db, {
      clientId: owner.user.clientId,
      clientRole: "member",
      email: "socket-private-guest-hidden@example.com",
      passwordHash: "x",
      displayName: "Hidden Member",
    })
    .returning();
  assert.ok(hiddenMember);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: hiddenMember.id, role: "member" });

  const guest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-private-guest-presence-guest@external.test" });
  // The guest and owner share the board; the hidden member is only a workspace member. Board
  // membership is the access model, so the guest may see the owner's presence but not the hidden
  // member, who shares no board with them.
  await db.insert(boardMembers).values([
    { boardId: board.id, userId: guest.user.id, role: "editor" },
    { boardId: board.id, userId: owner.user.id, role: "editor" },
  ]);

  const ownerSocket = await connectSocket(url, owner.accessToken);
  const hiddenToken = app.jwt.sign({ sub: hiddenMember.id, cid: owner.user.clientId, role: "member" });
  const hiddenSocket = await connectSocket(url, hiddenToken);
  const guestSocket = await connectSocket(url, guest.accessToken);
  try {
    const ownerSnapshot = nextPresenceSnapshot(ownerSocket, workspace.id);
    assert.equal(await emitWorkspaceJoin(ownerSocket, workspace.id), true);
    await ownerSnapshot;

    const hiddenSnapshot = nextPresenceSnapshot(hiddenSocket, workspace.id);
    assert.equal(await emitWorkspaceJoin(hiddenSocket, workspace.id), true);
    await hiddenSnapshot;

    const guestSnapshot = nextPresenceSnapshot(guestSocket, workspace.id);
    assert.equal(await emitWorkspaceJoin(guestSocket, workspace.id), true);
    const onlineUserIds = (await guestSnapshot).onlineUserIds;
    assert.ok(onlineUserIds.includes(guest.user.id));
    assert.ok(onlineUserIds.includes(owner.user.id));
    // The hidden member shares no board with the guest, so their presence must not be visible.
    assert.equal(onlineUserIds.includes(hiddenMember.id), false);
  } finally {
    ownerSocket.close();
    hiddenSocket.close();
    guestSocket.close();
  }
});

void test("socket handshake rejects suspended users", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-suspended-owner@example.com" });
  const [member] = await insertTestUsers(db, {
      clientId: owner.user.clientId,
      clientRole: "member",
      email: "socket-suspended-member@example.com",
      passwordHash: "x",
      displayName: "Suspended",
      suspendedAt: new Date(),
    })
    .returning();
  assert.ok(member);

  const token = app.jwt.sign({ sub: member.id, cid: owner.user.clientId, role: "member" });
  await expectConnectError(url, token);

  const [stillSuspended] = await db.select({ suspendedAt: clientMembers.suspendedAt }).from(clientMembers)
    .where(eq(clientMembers.userId, member.id));
  assert.ok(stillSuspended?.suspendedAt);
});

void test("self-leave reaches board and non-board tabs before disconnecting every departing session", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "leave-realtime-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Leave realtime", position: "1000" }).returning();
  const [member] = await insertTestUsers(db, { clientId: owner.user.clientId, email: "leave-realtime-member@example.com", passwordHash: "x", displayName: "Member" }).returning();
  assert.ok(board && member);
  await db.insert(boardMembers).values({ boardId: board.id, userId: member.id, role: "observer" });
  const token = app.jwt.sign({ sub: member.id, cid: owner.user.clientId, role: "member" });
  const boardTab = await connectSocket(url, token);
  const homeTab = await connectSocket(url, token);
  const adminTab = await connectSocket(url, owner.accessToken);
  try {
    assert.equal(await new Promise<boolean>(resolve => boardTab.emit("board:join", board.id, resolve)), true);
    assert.equal(await new Promise<boolean>(resolve => adminTab.emit("board:join", board.id, resolve)), true);
    const histories = [boardTab, homeTab].map(socket => {
      const events: string[] = [];
      socket.on("board:member:removed", (payload) => {
        assert.deepEqual(payload, { boardId: board.id, userId: member.id });
        events.push("removed");
      });
      socket.on("disconnect", () => events.push("disconnected"));
      return events;
    });
    const boardEvent = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("admin board event timed out")), 2_000);
      adminTab.once("board:member:removed", payload => {
        clearTimeout(timer);
        assert.deepEqual(payload, { boardId: board.id, userId: member.id });
        resolve();
      });
    });
    const disconnected = Promise.all([waitForDisconnect(boardTab), waitForDisconnect(homeTab)]);
    const result = await app.inject({ method: "DELETE", url: `/boards/${board.id}/members/${member.id}`, headers: { authorization: `Bearer ${token}` } });
    assert.equal(result.statusCode, 204, result.body);
    assert.deepEqual(await disconnected, ["io server disconnect", "io server disconnect"]);
    await boardEvent;
    for (const history of histories) {
      assert.equal(history[0], "removed");
      assert.equal(history.at(-1), "disconnected");
    }
    assert.equal(adminTab.connected, true);
  } finally {
    boardTab.close();
    homeTab.close();
    adminTab.close();
  }
});

// The assigned-items-only member list is cached per process for a few seconds. A change made by
// another process (simulated here by writing the row directly) must not make this one tell a member
// who now has full access that a card was hidden from them.
void test("a member promoted to full access elsewhere is not sent a stale card visibility revoke", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-promoted-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Promotion", position: "1000.0000000000" }).returning();
  assert.ok(board);
  const guest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-promoted-guest@external.test" });
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "observer", assignedItemsOnly: true });
  const socket = await connectSocket(url, guest.accessToken);
  const unassignedCard = { boardId: board.id, cardId: "00000000-0000-4000-8000-0000000000c1", assigneeIds: [] };
  try {
    assert.equal(await emitBoardJoin(socket, board.id), true);
    // While restricted, an assignment change on a card that is not theirs revokes it, and caches the list.
    const revoked = nextEvent<{ cardId: string }>(socket, "card:visibility:revoked");
    broadcastToBoard(board.id, "card:assignees:set", unassignedCard as never);
    assert.equal((await revoked).cardId, unassignedCard.cardId);

    await db.update(boardMembers).set({ assignedItemsOnly: false })
      .where(and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, guest.user.id)));
    const noRevoke = noEvent(socket, "card:visibility:revoked", 400);
    broadcastToBoard(board.id, "card:assignees:set", unassignedCard as never);
    await noRevoke;
  } finally {
    socket.close();
  }
});

// Another process restricting a member publishes the board id on the invalidation channel. This
// process must then drop its cached "no restricted members" answer, or the member's card events are
// lost until the cache expires.
void test("a member restricted by another process gets their card events once the invalidation arrives", async () => {
  const { app, url } = await listenWithRealtime();
  const owner = await signupOwner(app, { orgName: "Realtime Test", email: "socket-restricted-elsewhere-owner@example.com" });
  const workspace = await createWorkspace(app, owner.accessToken);
  const [board] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Restriction", position: "1000.0000000000" }).returning();
  assert.ok(board);
  const guest = await signupOwner(app, { orgName: "Realtime Test", email: "socket-restricted-elsewhere-guest@external.test" });
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "observer" });
  const socket = await connectSocket(url, guest.accessToken);
  const unassignedCard = { boardId: board.id, cardId: "00000000-0000-4000-8000-0000000000c2", assigneeIds: [] };
  try {
    // A plain card event caches "no restricted members" for the board.
    const cached = noEvent(socket, "card:visibility:revoked");
    broadcastToBoard(board.id, "card:updated", { boardId: board.id, cardId: unassignedCard.cardId } as never);
    await cached;

    // The other process's write and its published invalidation; nothing here touches the cache directly.
    await db.update(boardMembers).set({ assignedItemsOnly: true })
      .where(and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, guest.user.id)));
    await getRedis().publish("kanera:restricted-board-members:invalidate", board.id);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const revoked = nextEvent<{ cardId: string }>(socket, "card:visibility:revoked");
    broadcastToBoard(board.id, "card:assignees:set", unassignedCard as never);
    assert.equal((await revoked).cardId, unassignedCard.cardId);
  } finally {
    socket.close();
  }
});
