import "../../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { boardInvitations, boardMembers, boards, users } from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import { db } from "../../db.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { buildIntegrationServer } from "../../test/integration.js";

/**
 * Failure modes: inviting the email of a deleted account attached the board to that dead account
 * (and mailed it), and an existing account was missed when the invite used different letter case.
 */
void test("guest invitations find accounts case-insensitively and refuse deleted accounts", async () => {
  const app = await buildIntegrationServer();
  const host = await signupOwner(app, { seed: "guest-invite-host" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: host.auth, payload: { name: "Client work" } });
  assert.equal(created.statusCode, 201, created.body);
  const workspaceId = created.json<{ id: string }>().id;
  const [board] = await db.insert(boards).values({ workspaceId, name: "Shared", position: "1000.0000000000" }).returning();
  assert.ok(board);
  const guest = await signupOwner(app, { seed: "guest-invite-guest" });
  const gone = await signupOwner(app, { seed: "guest-invite-gone" });
  await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, gone.user.id));

  const invite = (email: string) => app.inject({
    method: "POST",
    url: `/workspaces/${workspaceId}/guests/invitations`,
    headers: host.auth,
    payload: { boardId: board.id, email, role: "editor" },
  });

  const added = await invite(guest.email.toUpperCase());
  assert.equal(added.statusCode, 201, added.body);
  assert.equal(added.json<{ status: string }>().status, "added", "the existing account is found whatever the case");

  const preview = await app.inject({
    method: "POST",
    url: `/workspaces/${workspaceId}/guests/seat-preview`,
    headers: host.auth,
    payload: { boardId: board.id, email: gone.email, role: "editor" },
  });
  assert.equal(preview.statusCode, 404, preview.body);
  const refused = await invite(gone.email);
  assert.equal(refused.statusCode, 404, refused.body);
  const goneMembership = await db.select().from(boardMembers).where(and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, gone.user.id)));
  assert.deepEqual(goneMembership, [], "the deleted account gets no board access");
  const pending = await db.select().from(boardInvitations).where(eq(boardInvitations.email, gone.email));
  assert.deepEqual(pending, [], "nor an invitation it could never accept");
});
