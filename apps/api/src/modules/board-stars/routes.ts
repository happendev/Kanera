import { dto } from "@kanera/shared";
import type { StarredBoardsResponse } from "@kanera/shared/dto";
import { boardStars, MAX_STARRED_BOARDS_PER_USER } from "@kanera/shared/schema";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AuthClaims } from "../../auth/plugin.js";
import { db, type Tx } from "../../db.js";
import { assertBoardAccess } from "../../lib/access.js";
import { badRequest, conflict, forbidden } from "../../lib/errors.js";
import { emitToUser } from "../../realtime/emit.js";

/**
 * Starred boards: one person's ordered shortcut list in the sidebar.
 *
 * App API only. Starring is navigation chrome for a person using the web client; no integration
 * acts on it. Like following, none of these routes records an activity row (starring changes
 * nothing about the board, and activity is board-visible history), and the realtime event goes to
 * the user room only, so teammates never learn what someone bookmarks.
 */
export async function boardStarRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  app.addHook("preHandler", async (req) => assertPersonalCredential(req.auth));

  app.put("/boards/:id/star", async (req): Promise<StarredBoardsResponse> => {
    const { id } = dto.uuidParams("id").parse(req.params);
    // Reading the board is the whole test: a star is the viewer's bookmark, not a change to it.
    await assertBoardAccess(req.auth, id);
    const boardIds = await db.transaction(async (tx) => {
      // Serialise one user's star writes so the count check and the max + 1 append cannot race a
      // second tab into a duplicate position or past the cap.
      await lockUserStars(tx, req.auth.sub);
      const current = await loadStarredBoardIds(tx, req.auth.sub);
      if (current.includes(id)) return current;
      if (current.length >= MAX_STARRED_BOARDS_PER_USER) throw conflict("starred board limit reached");
      const [nextRow] = await tx
        .select({ next: sql<number>`coalesce(max(${boardStars.position}), -1) + 1` })
        .from(boardStars)
        .where(eq(boardStars.userId, req.auth.sub));
      // New stars join the bottom of the list: the order the user arranged stays where they put it.
      await tx.insert(boardStars).values({ userId: req.auth.sub, boardId: id, position: Number(nextRow?.next ?? 0) });
      return [...current, id];
    });
    emitToUser(req.auth.sub, "board:stars:changed", { boardIds });
    return { boardIds };
  });

  app.delete("/boards/:id/star", async (req): Promise<StarredBoardsResponse> => {
    const { id } = dto.uuidParams("id").parse(req.params);
    // No access check: removing your own bookmark must work after access to the board has gone,
    // and it reveals nothing about the board.
    const boardIds = await db.transaction(async (tx) => {
      await lockUserStars(tx, req.auth.sub);
      await tx.delete(boardStars).where(and(eq(boardStars.userId, req.auth.sub), eq(boardStars.boardId, id)));
      return loadStarredBoardIds(tx, req.auth.sub);
    });
    emitToUser(req.auth.sub, "board:stars:changed", { boardIds });
    return { boardIds };
  });

  app.put("/me/starred-boards/order", async (req): Promise<StarredBoardsResponse> => {
    const body = dto.reorderStarredBoardsBody.parse(req.body);
    const requested = [...new Set(body.boardIds)];
    if (requested.length !== body.boardIds.length) throw badRequest("boardIds must be unique");
    const boardIds = await db.transaction(async (tx) => {
      await lockUserStars(tx, req.auth.sub);
      const rows = await tx
        .select({ boardId: boardStars.boardId, position: boardStars.position })
        .from(boardStars)
        .where(and(eq(boardStars.userId, req.auth.sub), inArray(boardStars.boardId, requested)));
      // Every id must be one of the caller's own stars; a stale client gets a clean refusal and
      // re-reads, rather than a partial reorder.
      if (rows.length !== requested.length) throw conflict("starred boards changed");
      // The client only sees the current organisation's stars. Hand those boards the slots they
      // already hold, in the new order, so stars in other organisations keep their places.
      const slots = rows.map((row) => row.position).sort((a, b) => a - b);
      if (requested.length > 0) {
        const cases = requested.map((boardId, index) => sql`when ${boardId} then ${slots[index]!}::integer`);
        await tx.update(boardStars)
          .set({ position: sql`case ${boardStars.boardId} ${sql.join(cases, sql` `)} end` })
          .where(and(eq(boardStars.userId, req.auth.sub), inArray(boardStars.boardId, requested)));
      }
      return loadStarredBoardIds(tx, req.auth.sub);
    });
    emitToUser(req.auth.sub, "board:stars:changed", { boardIds });
    return { boardIds };
  });
}

/** Every star the user holds, in sidebar order. The home directory filters these to visible boards. */
export async function loadStarredBoardIds(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ boardId: boardStars.boardId })
    .from(boardStars)
    .where(eq(boardStars.userId, userId))
    .orderBy(asc(boardStars.position), asc(boardStars.createdAt));
  return rows.map((row) => row.boardId);
}

async function lockUserStars(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`board_star:${userId}`}, 0))`);
}

/** A workspace-scoped key acts for the workspace, so it has no person whose sidebar it could star into. */
function assertPersonalCredential(auth: AuthClaims): void {
  if (auth.authKind === "apiKey" && auth.apiKeyKind !== "personal") throw forbidden();
}
