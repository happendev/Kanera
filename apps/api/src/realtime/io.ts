import { dto } from "@kanera/shared";
import type { FastifyInstance } from "fastify";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server } from "socket.io";
import { and, eq, gt, isNull, notExists } from "drizzle-orm";
import { CLIENT_EVENTS, SERVER_EVENTS, type ClientToServerEvents, type ServerToClientEvents } from "@kanera/shared/events";
import { boardMembers, boards, clientMembers, clients, supportSessions, users, workspaceMembers, workspaces, type ClientRole } from "@kanera/shared/schema";
import { db } from "../db.js";
import { env } from "../env.js";
import type { AuthClaims } from "../auth/plugin.js";
import { assertBoardAccess, isOrgAdmin } from "../lib/access.js";
import { setRealtimeMetricsLogger } from "./metrics.js";
import { PresenceTracker } from "./presence.js";
import { createAdapterPair } from "../redis.js";
import { broadcastPresenceToWorkspace, invalidateRestrictedBoardMembersCache, subscribeRestrictedBoardMembersInvalidation } from "./broadcast.js";
import { boardVisibleWorkspaceRoom } from "./rooms.js";
import { eqAnyUuid } from "../lib/sql-arrays.js";

export type IoServer = Server<ClientToServerEvents, ServerToClientEvents, never, SocketData>;
interface SocketData {
  userId: string;
  clientId: string;
  role: ClientRole;
  // Set only for sockets opened with a support-session token, so ending that session can
  // disconnect exactly its sockets without kicking the impersonated owner's own sessions.
  supportSessionId?: string;
}

function claimsFromSocket(data: SocketData): AuthClaims {
  return { sub: data.userId, cid: data.clientId, role: data.role };
}

let io: IoServer | null = null;
let presence: PresenceTracker | null = null;
let closeAdapterPair: (() => Promise<void>) | null = null;
let closeMembersInvalidation: (() => Promise<void>) | null = null;

export async function recordPresenceOffline(event: Parameters<ServerToClientEvents["presence:changed"]>[0]): Promise<Parameters<ServerToClientEvents["presence:changed"]>[0]> {
  if (event.online) return event;
  const lastOnlineAt = new Date();
  await db.update(users).set({ lastOnlineAt, updatedAt: lastOnlineAt }).where(eq(users.id, event.userId));
  return { ...event, lastOnlineAt: lastOnlineAt.toISOString() };
}

export function maybeGetIo(): IoServer | null {
  return io;
}

// Admin and public-API processes hold no sockets and must keep emitting through the outbox (giving
// them `io` would make broadcast.ts dispatch directly). They still revoke access, so they get an
// adapter-only server used solely to reach sockets held by the app processes for eviction.
let evictionIo: IoServer | null = null;
let closeEvictionAdapterPair: (() => Promise<void>) | null = null;

export async function setupEvictionIo(): Promise<void> {
  await closeEvictionIo();
  const server = new Server<ClientToServerEvents, ServerToClientEvents, never, SocketData>();
  const adapterPair = await createAdapterPair();
  closeEvictionAdapterPair = adapterPair.close;
  server.adapter(createAdapter(adapterPair.pubClient, adapterPair.subClient));
  evictionIo = server;
}

export async function closeEvictionIo(): Promise<void> {
  const server = evictionIo;
  const closeAdapter = closeEvictionAdapterPair;
  evictionIo = null;
  closeEvictionAdapterPair = null;
  try {
    // Adapter-only server: no engine, so Socket.IO's close() would throw (see closeRealtimeIo).
    if (server) await server.sockets.adapter.close();
  } finally {
    await closeAdapter?.();
  }
}

function serverForEviction(): IoServer | null {
  return io ?? evictionIo;
}

export function disconnectUserRealtimeSockets(userId: string): void {
  const server = serverForEviction();
  if (!server) return;
  // Existing sockets keep their joined rooms and handshake claims until a reconnect. Force any
  // access-sensitive membership or role change through the normal handshake/join authorization path.
  for (const socket of server.sockets.sockets.values()) {
    if (socket.data.userId === userId) socket.disconnect(true);
  }
  // Room-targeted remote disconnect avoids broadcasting fetchSockets() across every replica.
  server.in(`user:${userId}`).disconnectSockets(true);
}

// Ending a support session revokes its HTTP token on the next request (the tenant plugin re-checks
// the row), but an already-open socket would otherwise keep receiving tenant events until JWT expiry.
// Match by session id, not user id: the operator acts as the org owner, whose real sockets must stay.
export function disconnectSupportSessionSockets(sessionId: string): void {
  const server = serverForEviction();
  if (!server) return;
  for (const socket of server.sockets.sockets.values()) {
    if (socket.data.supportSessionId === sessionId) socket.disconnect(true);
  }
  server.in(`support:${sessionId}`).disconnectSockets(true);
}

export async function closeRealtimeIo(): Promise<void> {
  const server = io;
  const activePresence = presence;
  const closeAdapter = closeAdapterPair;
  const closeInvalidation = closeMembersInvalidation;
  io = null;
  presence = null;
  closeAdapterPair = null;
  closeMembersInvalidation = null;

  try {
    if (server && activePresence) {
      const events = await activePresence.close();
      for (const event of events) {
        const payload = await recordPresenceOffline(event);
        server.to(`workspace:${payload.workspaceId}`).emit(SERVER_EVENTS.PRESENCE_CHANGED, payload);
      }
    } else {
      await activePresence?.close();
    }
  } finally {
    try {
      // Socket.IO unsubscribes its adapter while closing. Keep Valkey connected until that
      // finishes, even if presence cleanup failed because Postgres or Valkey stopped first.
      if (server) {
        const hasEngine = Boolean((server as unknown as { engine?: unknown }).engine);
        if (hasEngine) await server.close();
        // Broadcast-only servers have no engine; Socket.IO's close() would throw there.
        else await server.sockets.adapter.close();
      }
    } finally {
      await Promise.all([closeAdapter?.(), closeInvalidation?.()]);
    }
  }
}

export async function setupIo(app: FastifyInstance): Promise<IoServer> {
  setRealtimeMetricsLogger(app.log);
  await closeRealtimeIo();
  presence = new PresenceTracker();
  await presence.startHeartbeat();
  io = new Server(app.server, {
    cors: { origin: env.WEB_ORIGIN, credentials: true },
    transports: ["websocket"],
    // ws only honors its compression threshold without server context takeover. Otherwise even
    // tiny presence/move events enter the zlib queue, delaying fanout behind compression work.
    // Fast independent messages keep large updates compressed without spending CPU on tiny ones;
    // the bandwidth tradeoff is intentional. Use transport options: the installed Engine.IO
    // WebSocket sender does not forward Socket.IO's per-packet .compress(false) flag to ws.
    perMessageDeflate: env.REALTIME_WEBSOCKET_COMPRESSION_ENABLED
      ? {
          threshold: env.REALTIME_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES,
          serverNoContextTakeover: true,
          zlibDeflateOptions: { level: 1 },
        }
      : false,
    // Client→server traffic is only room join/leave (a UUID plus an ack); see
    // ClientToServerEvents in @kanera/shared/events. Cap the per-message buffer well below the
    // 1MB default so a misbehaving or malicious client cannot make the engine buffer large frames.
    maxHttpBufferSize: 1e4,
  });
  const adapterPair = await createAdapterPair();
  closeAdapterPair = adapterPair.close;
  io.adapter(createAdapter(adapterPair.pubClient, adapterPair.subClient));
  closeMembersInvalidation = await subscribeRestrictedBoardMembersInvalidation();
  app.addHook("onClose", async () => {
    await closeRealtimeIo();
  });

  io.engine.on("connection", (rawSocket) => {
    (rawSocket as { request: unknown }).request = null;
  });

  io.use((socket, next) => {
    const token = (socket.handshake.auth as { token?: string } | undefined)?.token;
    if (!token) return next(new Error("unauthorized"));
    void (async () => {
      let claims: AuthClaims;
      try {
        claims = app.jwt.verify<AuthClaims>(token);
      } catch {
        return next(new Error("unauthorized"));
      }
      const [currentUser] = await db
        .select({ role: clientMembers.clientRole })
        .from(clientMembers)
        .innerJoin(users, eq(users.id, clientMembers.userId))
        .innerJoin(clients, eq(clients.id, clientMembers.clientId))
        .where(and(
          eq(clientMembers.userId, claims.sub),
          eq(clientMembers.clientId, claims.cid),
          isNull(clientMembers.suspendedAt),
          isNull(clientMembers.removedAt),
          isNull(users.deletedAt),
          isNull(clients.suspendedAt),
          isNull(clients.deletedAt),
        ))
        .limit(1);
      if (!currentUser) return next(new Error("unauthorized"));
      // Mirror the HTTP tenant plugin: a support-session token is only valid while its row is
      // un-ended and unexpired, so a force-ended session cannot reconnect with the same token.
      if (claims.authKind === "support") {
        const support = claims.support;
        if (!support) return next(new Error("unauthorized"));
        const [active] = await db
          .select({ id: supportSessions.id })
          .from(supportSessions)
          .where(and(
            eq(supportSessions.id, support.sessionId),
            eq(supportSessions.adminUserId, support.byAdminId),
            eq(supportSessions.adminEmail, support.byEmail),
            eq(supportSessions.targetClientId, claims.cid),
            eq(supportSessions.targetUserId, claims.sub),
            isNull(supportSessions.endedAt),
            gt(supportSessions.expiresAt, new Date()),
          ))
          .limit(1);
        if (!active) return next(new Error("unauthorized"));
        socket.data.supportSessionId = support.sessionId;
      }
      socket.data.userId = claims.sub;
      socket.data.clientId = claims.cid;
      socket.data.role = currentUser.role;
      next();
    })().catch(() => next(new Error("unauthorized")));
  });

  io.on("connection", (socket) => {
    const claims = claimsFromSocket(socket.data);
    let disconnected = false;
    void socket.join(`client:${socket.data.clientId}`);
    void socket.join(`user:${socket.data.userId}`);
    if (socket.data.supportSessionId) {
      void socket.join(`support:${socket.data.supportSessionId}`);
    }

    void (isOrgAdmin(claims)
      ? db
          .select({ workspaceId: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.clientId, socket.data.clientId))
      : db
          .select({ workspaceId: workspaceMembers.workspaceId })
          .from(workspaceMembers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
          // A user can hold workspace grants in several organisations. Only the active cid may join
          // workspace event rooms; other memberships belong to their own switched socket session.
          .where(and(
            eq(workspaceMembers.userId, socket.data.userId),
            eq(workspaces.clientId, socket.data.clientId),
          ))
    )
      // The initial workspace lookup is async; the socket may disconnect before
      // it resolves. Guard both before and after join so a late callback cannot
      // leave stale online presence behind.
      .then(async (rows) => {
        for (const row of rows) {
          if (disconnected) break;
          await socket.join(`workspace:${row.workspaceId}`);
          if (disconnected) break;
          const event = await presence?.markOnline(row.workspaceId, socket.data.userId, socket.id);
          if (disconnected) break;
          if (event) broadcastPresenceToWorkspace(row.workspaceId, event);
        }
        // The socket can disconnect while markOnline's Valkey writes are in flight. markOnline only
        // populates the in-memory socket→workspaces map after those awaits, so the disconnect
        // handler's removeSocket can run first, find nothing, and leave the user stuck online in the
        // shared presence hash until this process dies. Undo here once the late callback has settled.
        if (disconnected) {
          const offlineEvents = (await presence?.removeSocket(socket.id, socket.data.userId)) ?? [];
          for (const event of offlineEvents) {
            const payload = await recordPresenceOffline(event);
            broadcastPresenceToWorkspace(payload.workspaceId, payload);
          }
        }
      })
      .catch((err: unknown) => app.log.warn({ err, socketId: socket.id }, "failed to join socket workspace rooms"));

    // Join only board rooms for explicit cross-org guests. Workspace rooms carry
    // host-org events that board guests must not receive.
    void db
      .select({
        boardId: boardMembers.boardId,
        workspaceId: boards.workspaceId,
        assignedItemsOnly: boardMembers.assignedItemsOnly,
      })
      .from(boardMembers)
      .innerJoin(boards, eq(boards.id, boardMembers.boardId))
      .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
      .where(and(
        eq(boardMembers.userId, socket.data.userId),
        notExists(db.select({ id: clientMembers.userId }).from(clientMembers).where(and(
          eq(clientMembers.clientId, workspaces.clientId),
          eq(clientMembers.userId, socket.data.userId),
        ))),
      ))
      .then(async (rows) => {
        for (const row of rows) {
          if (disconnected) return;
          await socket.join(boardVisibleWorkspaceRoom(row.workspaceId));
          if (!row.assignedItemsOnly) await socket.join(`board:${row.boardId}`);
        }
      })
      .catch((err: unknown) => app.log.warn({ err, socketId: socket.id }, "failed to join socket cross-org board rooms"));

    socket.on(CLIENT_EVENTS.BOARD_JOIN, async (boardId, ack) => {
      if (!dto.uuidParams("boardId").safeParse({ boardId }).success || typeof ack !== "function") {
        if (typeof ack === "function") ack(false);
        return;
      }
      try {
        const access = await assertBoardAccess(claims, boardId);
        await socket.join(boardVisibleWorkspaceRoom(access.workspaceId));
        if (access.assignedItemsOnly) {
          invalidateRestrictedBoardMembersCache(boardId);
          await socket.leave(`board:${boardId}`);
          return ack(true);
        }
      } catch {
        return ack(false);
      }
      await socket.join(`board:${boardId}`);
      ack(true);
    });

    socket.on(CLIENT_EVENTS.BOARD_LEAVE, async (boardId) => {
      if (!dto.uuidParams("boardId").safeParse({ boardId }).success) {
        return;
      }
      await socket.leave(`board:${boardId}`);
    });

    socket.on(CLIENT_EVENTS.WORKSPACE_JOIN, async (workspaceId, ack) => {
      if (!dto.uuidParams("workspaceId").safeParse({ workspaceId }).success || typeof ack !== "function") {
        if (typeof ack === "function") ack(false);
        return;
      }
      // Socket.IO does not handle a rejected async listener: a database or presence failure would
      // surface as an unhandled rejection and leave the client waiting on an ack that never comes.
      try {
        if (isOrgAdmin(claims)) {
          const [ws] = await db
            .select({ id: workspaces.id })
            .from(workspaces)
            .where(and(eq(workspaces.id, workspaceId), eq(workspaces.clientId, socket.data.clientId)))
            .limit(1);
          if (ws) {
            await joinWorkspaceRoom(workspaceId);
            socket.emit(SERVER_EVENTS.PRESENCE_SNAPSHOT, { workspaceId, onlineUserIds: await presence!.onlineUserIds(workspaceId) });
            return ack(true);
          }
        }
        const [member] = await db
          .select({ userId: workspaceMembers.userId })
          .from(workspaceMembers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
          .where(and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, socket.data.userId),
            eq(workspaces.clientId, socket.data.clientId),
          ))
          .limit(1);
        if (!member) {
          const guestBoards = await db
            .select({ boardId: boards.id })
            .from(boardMembers)
            .innerJoin(boards, eq(boards.id, boardMembers.boardId))
            .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
            .where(and(
              eq(boards.workspaceId, workspaceId),
              eq(boardMembers.userId, socket.data.userId),
              // Memberships in a non-active organisation must switch rather than falling through to
              // the looser true-guest presence path.
              notExists(db.select({ id: clientMembers.userId }).from(clientMembers).where(and(
                eq(clientMembers.clientId, workspaces.clientId),
                eq(clientMembers.userId, socket.data.userId),
              ))),
            ))
          if (guestBoards.length === 0) return ack(false);
          // Board guests need workspace-scoped presence for avatars, but not the workspace
          // event stream. Do not join a workspace-wide room; send a filtered snapshot and
          // rely on board-room fanout for future visible presence changes.
          await joinWorkspaceRoom(workspaceId, { includeWorkspaceEvents: false });
          socket.emit(SERVER_EVENTS.PRESENCE_SNAPSHOT, {
            workspaceId,
            onlineUserIds: await visibleGuestOnlineUserIds(workspaceId, guestBoards),
          });
          return ack(true);
        }
        await joinWorkspaceRoom(workspaceId);
        socket.emit(SERVER_EVENTS.PRESENCE_SNAPSHOT, { workspaceId, onlineUserIds: await presence!.onlineUserIds(workspaceId) });
        ack(true);
      } catch (err) {
        app.log.warn({ err, socketId: socket.id, workspaceId }, "failed to join workspace room");
        ack(false);
      }
    });

    socket.on(CLIENT_EVENTS.WORKSPACE_LEAVE, async (workspaceId) => {
      if (!dto.uuidParams("workspaceId").safeParse({ workspaceId }).success) {
        return;
      }
      try {
        await socket.leave(`workspace:${workspaceId}`);
        await socket.leave(boardVisibleWorkspaceRoom(workspaceId));
        const event = await presence?.markOffline(workspaceId, socket.data.userId, socket.id);
        if (event) {
          const payload = await recordPresenceOffline(event);
          broadcastPresenceToWorkspace(workspaceId, payload);
        }
      } catch (err) {
        app.log.warn({ err, socketId: socket.id, workspaceId }, "failed to leave workspace room");
      }
    });

    socket.on("disconnect", () => {
      disconnected = true;
      void presence?.removeSocket(socket.id, socket.data.userId)
        .then(async (events) => {
          for (const event of events) {
            const payload = await recordPresenceOffline(event);
            broadcastPresenceToWorkspace(payload.workspaceId, payload);
          }
        })
        .catch((err: unknown) => app.log.warn({ err, socketId: socket.id }, "failed to clear socket presence"));
    });

    async function joinWorkspaceRoom(workspaceId: string, options: { includeWorkspaceEvents?: boolean } = {}): Promise<void> {
      if (options.includeWorkspaceEvents === false) {
        await socket.join(boardVisibleWorkspaceRoom(workspaceId));
      } else {
        await socket.join(`workspace:${workspaceId}`);
      }
      const event = await presence?.markOnline(workspaceId, socket.data.userId, socket.id);
      if (event) broadcastPresenceToWorkspace(workspaceId, event);
    }

    async function visibleGuestOnlineUserIds(
      workspaceId: string,
      guestBoards: { boardId: string }[],
    ): Promise<string[]> {
      const visibleUserIds = new Set<string>([socket.data.userId]);
      const boardIds = guestBoards.map((board) => board.boardId);
      // A cross-org guest may only see the presence of users who share one of their boards. Board
      // membership is the access model, so visible users are exactly the union of those boards'
      // members — never the full workspace roster (which a guest cannot see).
      const explicitBoardUsers = boardIds.length > 0
        ? await db.select({ userId: boardMembers.userId }).from(boardMembers).where(eqAnyUuid(boardMembers.boardId, boardIds))
        : [];
      for (const row of explicitBoardUsers) visibleUserIds.add(row.userId);

      return (await presence!.onlineUserIds(workspaceId)).filter((userId) => visibleUserIds.has(userId));
    }
  });

  return io;
}

export async function setupBroadcastIo(): Promise<IoServer> {
  await closeRealtimeIo();
  io = new Server<ClientToServerEvents, ServerToClientEvents, never, SocketData>();
  const adapterPair = await createAdapterPair();
  closeAdapterPair = adapterPair.close;
  io.adapter(createAdapter(adapterPair.pubClient, adapterPair.subClient));
  closeMembersInvalidation = await subscribeRestrictedBoardMembersInvalidation();
  return io;
}
