import { clientGuestSeats, clientMembers, users } from "@kanera/shared/schema";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db.js";
import { recordActivity } from "../../lib/activity.js";
import { withSignedMedia } from "../../lib/media-keys.js";
import { assertOrgMemberLimit, assertSeatPoolAvailable, lockTenant } from "../../lib/tier-limits.js";
import { emitToClientDurable, emitToUser } from "../../realtime/emit.js";

export type SsoMembership = "active" | "suspended" | "none";

export async function ssoMembershipOf(clientId: string, userId: string): Promise<SsoMembership> {
  const [row] = await db
    .select({
      active: sql<boolean>`${clientMembers.suspendedAt} is null and ${clientMembers.removedAt} is null`,
      suspended: sql<boolean>`${clientMembers.suspendedAt} is not null`,
    })
    .from(clientMembers)
    .where(and(eq(clientMembers.clientId, clientId), eq(clientMembers.userId, userId)))
    .limit(1);
  if (!row) return "none";
  return row.active ? "active" : row.suspended ? "suspended" : "none";
}

/**
 * Organisation SSO automatic membership for an existing account: joins as a member, under the same
 * seat rules and tenant lock as accepting an invitation. A paid guest seat converts into the member
 * seat. Suspended members are refused by the caller, like a reusable invite link refuses them.
 */
export async function joinOrganisationThroughSso({ clientId, userId }: { clientId: string; userId: string }) {
  const user = await db.transaction(async (tx) => {
    await lockTenant(clientId, tx);
    await tx.delete(clientGuestSeats).where(and(eq(clientGuestSeats.clientId, clientId), eq(clientGuestSeats.userId, userId)));
    await assertOrgMemberLimit(clientId, tx);
    await assertSeatPoolAvailable(clientId, tx);
    await tx.insert(clientMembers).values({ clientId, userId, clientRole: "member", createdById: null })
      .onConflictDoUpdate({
        target: [clientMembers.clientId, clientMembers.userId],
        // Only a removed member reaches here (suspended ones are refused first), so this re-adds them.
        set: { clientRole: "member", suspendedAt: null, removedAt: null, createdById: null, addedAt: new Date() },
      });
    await recordActivity(tx, {
      boardId: null,
      workspaceId: null,
      clientId,
      actorId: userId,
      entityType: "workspaceMember",
      entityId: userId,
      action: "added",
      payload: { userId, role: "member", organisationMembership: true, joinedThroughSso: true },
    });
    const [identity] = await tx
      .select({ email: users.email, displayName: users.displayName, avatarUrl: users.avatarUrl, homeClientId: users.clientId })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return identity!;
  });
  return { clientId, userId, ...user };
}

export async function emitJoinedOrganisationThroughSso(result: Awaited<ReturnType<typeof joinOrganisationThroughSso>>) {
  const event = {
    clientId: result.clientId,
    user: withSignedMedia(result.homeClientId, {
      id: result.userId,
      email: result.email,
      displayName: result.displayName,
      avatarUrl: result.avatarUrl,
      role: "member" as const,
      createdAt: new Date(),
    }),
  };
  await emitToClientDurable(result.clientId, "client:user:added", event);
  emitToUser(result.userId, "client:user:added", event);
}
