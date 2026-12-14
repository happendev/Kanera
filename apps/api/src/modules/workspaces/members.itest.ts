import "../../test/setup.integration.js";
import { insertTestNotifications } from "../../test/notification-fixtures.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type Stripe from "stripe";
import { boardInvitationGrants, boardInvitations, boardMembers, boardWatchers, boards, cardAssignees, cardChecklistItems, cardChecklists, cardMentions, cardWatchers, cards, clientGuestSeats, clientMembers, clients, directRealtimeOutbox, emailQueue, eventOutbox, lists, notifications, workspaceMembers, workspaces, users } from "@kanera/shared/schema";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { setStripeClientForTests } from "../../lib/billing.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import type { WorkspaceResponse } from "../../test/workspaces-fixtures.js";

type WorkspaceGuestsResponse = {
  acceptedGuests: { userId: string }[];
  boards: { id: string }[];
  pendingInvites?: { id: string; boards?: { boardId: string }[] }[];
};
type GuestInviteResponse = { status: "added" | "invited"; token?: string; invite?: { id: string; boards?: { boardId: string }[] } };
void test("adding a workspace member emits directly to the newly added user", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Workspace Add Realtime Org", email: "workspace-add-owner@example.com", displayName: "Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Realtime Workspace" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<WorkspaceResponse>();

  const [member] = await insertTestUsers(db, {
      clientId: user.clientId,
      email: "workspace-add-member@example.com",
      passwordHash: "hash",
      displayName: "Member",
      clientRole: "admin",
    })
    .returning();
  assert.ok(member);

  const add = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/members`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { userId: member.id, role: "member" },
  });
  assert.equal(add.statusCode, 200);
  const addedAdmin = add.json<{ role: string; orgRole: string }>();
  assert.equal(addedAdmin.role, "admin");
  assert.equal(addedAdmin.orgRole, "admin");

  const listedMembers = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/members`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(listedMembers.statusCode, 200);
  const inheritedRows = listedMembers.json<{ userId: string; role: string; orgRole: string }[]>();
  assert.ok(inheritedRows.some((row) => row.userId === user.id && row.role === "admin" && row.orgRole === "owner"));
  assert.ok(inheritedRows.some((row) => row.userId === member.id && row.role === "admin" && row.orgRole === "admin"));

  const downgradeInheritedAdmin = await app.inject({
    method: "PATCH",
    url: `/workspaces/${workspace.id}/members/${member.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { role: "member" },
  });
  assert.equal(downgradeInheritedAdmin.statusCode, 400);

  const removeInheritedAdmin = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/members/${member.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(removeInheritedAdmin.statusCode, 400);

  let directRows: { userId: string | null; eventType: string; payload: unknown }[] = [];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    directRows = await db
      .select({ userId: directRealtimeOutbox.userId, eventType: directRealtimeOutbox.eventType, payload: directRealtimeOutbox.payload })
      .from(directRealtimeOutbox)
      .where(and(eq(directRealtimeOutbox.scope, "user"), eq(directRealtimeOutbox.userId, member.id), eq(directRealtimeOutbox.eventType, "workspace:member:added")));
    if (directRows.length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(directRows.length, 1);
  const payload = directRows[0]!.payload as { workspaceId: string; member: { workspaceId: string; userId: string; role: string; email: string; displayName: string } };
  assert.equal(payload.workspaceId, workspace.id);
  assert.equal(payload.member.workspaceId, workspace.id);
  assert.equal(payload.member.userId, member.id);
  assert.equal(payload.member.role, "admin");
  assert.equal(payload.member.email, "workspace-add-member@example.com");
  assert.equal(payload.member.displayName, "Member");

  const [ordinaryMember] = await insertTestUsers(db, {
    clientId: user.clientId,
    email: "workspace-role-member@example.com",
    passwordHash: "hash",
    displayName: "Workspace Role Member",
    clientRole: "member",
  }).returning();
  const [roleBoard] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Role Board", position: "1000.0000000000" }).returning();
  assert.ok(ordinaryMember && roleBoard);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: ordinaryMember.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: roleBoard.id, userId: ordinaryMember.id, role: "observer", assignedItemsOnly: true });

  const promoteWorkspaceAdmin = await app.inject({
    method: "PATCH",
    url: `/workspaces/${workspace.id}/members/${ordinaryMember.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { role: "admin" },
  });
  assert.equal(promoteWorkspaceAdmin.statusCode, 200);
  const demoteWorkspaceMember = await app.inject({
    method: "PATCH",
    url: `/workspaces/${workspace.id}/members/${ordinaryMember.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { role: "member" },
  });
  assert.equal(demoteWorkspaceMember.statusCode, 200);
  const [retainedBoardAccess] = await db.select({ role: boardMembers.role, pinned: boardMembers.pinned, assignedItemsOnly: boardMembers.assignedItemsOnly })
    .from(boardMembers)
    .where(and(eq(boardMembers.boardId, roleBoard.id), eq(boardMembers.userId, ordinaryMember.id)))
    .limit(1);
  assert.deepEqual(retainedBoardAccess, { role: "editor", pinned: false, assignedItemsOnly: false });
});

void test("removing a workspace member clears live board access, assignments, watches, mentions, and workspace notifications", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Workspace Remove Cleanup Org", email: "workspace-remove-owner@example.com", displayName: "Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Cleanup Workspace" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<WorkspaceResponse>();

  const [member] = await insertTestUsers(db, {
      clientId: user.clientId,
      email: "workspace-remove-member@example.com",
      passwordHash: "hash",
      displayName: "Member",
      clientRole: "member",
    })
    .returning();
  assert.ok(member);
  const [boardRow] = await db.insert(boards).values({ workspaceId: workspace.id, name: "Private Board", position: "1000.0000000000" }).returning();
  const [list] = await db.insert(lists).values({ workspaceId: workspace.id, name: "Todo", position: "1000.0000000000" }).returning();
  const [card] = await db.insert(cards).values({ boardId: boardRow!.id, listId: list!.id, title: "Assigned", position: "1000.0000000000", createdById: user.id }).returning();
  const [otherWorkspace] = await db.insert(workspaces).values({ clientId: user.clientId, name: "Other Workspace" }).returning();
  const [otherBoard] = await db.insert(boards).values({ workspaceId: otherWorkspace!.id, name: "Other Board", position: "1000.0000000000" }).returning();
  const [otherList] = await db.insert(lists).values({ workspaceId: otherWorkspace!.id, name: "Todo", position: "1000.0000000000" }).returning();
  const [otherCard] = await db.insert(cards).values({ boardId: otherBoard!.id, listId: otherList!.id, title: "Still visible", position: "1000.0000000000", createdById: user.id }).returning();

  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: member.id, role: "member" });
  await db.insert(workspaceMembers).values({ workspaceId: otherWorkspace!.id, userId: member.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: boardRow!.id, userId: member.id, role: "editor" });
  await db.insert(boardWatchers).values({ boardId: boardRow!.id, userId: member.id });
  await db.insert(cardAssignees).values({ cardId: card!.id, userId: member.id });
  const [removedChecklist] = await db.insert(cardChecklists).values({ cardId: card!.id, title: "Removed workspace", position: "1000.0000000000" }).returning();
  const [removedChecklistItem] = await db.insert(cardChecklistItems).values({ checklistId: removedChecklist!.id, text: "Assigned", position: "1000.0000000000", assigneeId: member.id }).returning();
  const [retainedChecklist] = await db.insert(cardChecklists).values({ cardId: otherCard!.id, title: "Other workspace", position: "1000.0000000000" }).returning();
  const [retainedChecklistItem] = await db.insert(cardChecklistItems).values({ checklistId: retainedChecklist!.id, text: "Still assigned", position: "1000.0000000000", assigneeId: member.id }).returning();
  await db.insert(cardWatchers).values({ cardId: card!.id, userId: member.id });
  await db.insert(cardMentions).values({ cardId: card!.id, userId: member.id, source: "description" });
  const [removedWorkspaceNotification] = await insertTestNotifications(db, {
    userId: member.id,
    cardId: card!.id,
    listId: list!.id,
    boardId: boardRow!.id,
    workspaceId: workspace.id,
    reason: "assigned",
  }).returning();
  const [retainedWorkspaceNotification] = await insertTestNotifications(db, {
    userId: member.id,
    cardId: otherCard!.id,
    listId: otherList!.id,
    boardId: otherBoard!.id,
    workspaceId: otherWorkspace!.id,
    reason: "assigned",
  }).returning();

  const removed = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/members/${member.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(removed.statusCode, 204);
  assert.equal(await db.$count(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, member.id))), 0);
  assert.equal(await db.$count(boardMembers, and(eq(boardMembers.boardId, boardRow!.id), eq(boardMembers.userId, member.id))), 0);
  assert.equal(await db.$count(boardWatchers, and(eq(boardWatchers.boardId, boardRow!.id), eq(boardWatchers.userId, member.id))), 0);
  assert.equal(await db.$count(cardAssignees, and(eq(cardAssignees.cardId, card!.id), eq(cardAssignees.userId, member.id))), 0);
  assert.equal((await db.select({ assigneeId: cardChecklistItems.assigneeId }).from(cardChecklistItems).where(eq(cardChecklistItems.id, removedChecklistItem!.id)))[0]?.assigneeId, null);
  assert.equal((await db.select({ assigneeId: cardChecklistItems.assigneeId }).from(cardChecklistItems).where(eq(cardChecklistItems.id, retainedChecklistItem!.id)))[0]?.assigneeId, member.id);
  assert.equal(await db.$count(cardWatchers, and(eq(cardWatchers.cardId, card!.id), eq(cardWatchers.userId, member.id))), 0);
  assert.equal(await db.$count(cardMentions, and(eq(cardMentions.cardId, card!.id), eq(cardMentions.userId, member.id))), 0);
  assert.equal(await db.$count(notifications, eq(notifications.id, removedWorkspaceNotification!.id)), 0);
  assert.equal(await db.$count(notifications, eq(notifications.id, retainedWorkspaceNotification!.id)), 1);
  let notificationDeletedRows: { payload: unknown }[] = [];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    notificationDeletedRows = await db
      .select({ payload: directRealtimeOutbox.payload })
      .from(directRealtimeOutbox)
      .where(and(eq(directRealtimeOutbox.scope, "user"), eq(directRealtimeOutbox.userId, member.id), eq(directRealtimeOutbox.eventType, "notification:deleted")));
    if (notificationDeletedRows.length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(notificationDeletedRows.some((row) => {
    const payload = row.payload as { notificationIds?: string[] };
    return payload.notificationIds?.includes(removedWorkspaceNotification!.id) === true
      && payload.notificationIds.includes(retainedWorkspaceNotification!.id) === false;
  }));

  const readded = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/members`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { userId: member.id, role: "member" },
  });
  assert.equal(readded.statusCode, 200);
  assert.equal(await db.$count(cardAssignees, and(eq(cardAssignees.cardId, card!.id), eq(cardAssignees.userId, member.id))), 0);
  assert.equal((await db.select({ assigneeId: cardChecklistItems.assigneeId }).from(cardChecklistItems).where(eq(cardChecklistItems.id, removedChecklistItem!.id)))[0]?.assigneeId, null);
});

void test("workspace guest management lists, invites, revokes, and removes external board guests", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: hostToken, user: hostUser } = await signupOwner(app, { orgName: "Host Guests", email: "host-guests-owner@gmail.com", displayName: "Host Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<WorkspaceResponse>();

  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Guest Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [secondBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Second Guest Board", position: "2000.0000000000" })
    .returning();
  assert.ok(secondBoard);

  const { user: externalUser } = await signupOwner(app, { orgName: "External Org", email: "external-guest-settings@external.test", displayName: "External Guest" });

  const { user: foreignHomeMember } = await signupOwner(app, { orgName: "Foreign Home Org", email: "foreign-home-host-member@example.com", displayName: "Foreign Home Member" });
  // A user's home organisation no longer determines guest status. This second active membership
  // makes the user a normal Host Guests member even though their identity was created elsewhere.
  await db.insert(clientMembers).values({
    clientId: hostUser.clientId,
    userId: foreignHomeMember.id,
    clientRole: "member",
  });

  const sameOrgUser = await insertTestUsers(db, {
      clientId: hostUser.clientId,
      email: "same-org-board-member@example.com",
      passwordHash: "hash",
      displayName: "Same Org",
      clientRole: "member",
    })
    .returning();
  assert.ok(sameOrgUser[0]);
  await db.insert(boardMembers).values([
    { boardId: board.id, userId: externalUser.id, role: "editor" },
    { boardId: board.id, userId: sameOrgUser[0]!.id, role: "editor" },
    { boardId: board.id, userId: foreignHomeMember.id, role: "editor" },
  ]);
  const [list] = await db.insert(lists).values({ workspaceId: workspace.id, name: "Guest work", position: "1000.0000000000" }).returning();
  const [card] = await db.insert(cards).values({ boardId: board.id, listId: list!.id, title: "Guest assignment", position: "1000.0000000000", createdById: hostUser.id }).returning();
  await db.insert(cardAssignees).values({ cardId: card!.id, userId: externalUser.id });
  const [checklist] = await db.insert(cardChecklists).values({ cardId: card!.id, title: "Guest checklist", position: "1000.0000000000" }).returning();
  const [item] = await db.insert(cardChecklistItems).values({ checklistId: checklist!.id, text: "Guest item", position: "1000.0000000000", assigneeId: externalUser.id }).returning();

  const initial = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/guests`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(initial.statusCode, 200);
  const initialBody = initial.json<WorkspaceGuestsResponse>();
  assert.equal(initialBody.acceptedGuests.length, 1);
  assert.equal(initialBody.acceptedGuests[0]?.userId, externalUser.id);
  assert.equal(initialBody.boards.some((b) => b.id === board.id), true);

  const rejectSameOrgThroughGuestRoute = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/guests/${board.id}/${sameOrgUser[0]!.id}`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(rejectSameOrgThroughGuestRoute.statusCode, 400);
  assert.equal(await db.$count(boardMembers, and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, sameOrgUser[0]!.id))), 1);

  const rejectForeignHomeMemberThroughGuestRoute = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/guests/${board.id}/${foreignHomeMember.id}`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(rejectForeignHomeMemberThroughGuestRoute.statusCode, 400);
  assert.equal(
    await db.$count(boardMembers, and(eq(boardMembers.boardId, board.id), eq(boardMembers.userId, foreignHomeMember.id))),
    1,
  );

  const rejectForeignHomeMemberPreview = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/seat-preview`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: secondBoard.id, email: "foreign-home-host-member@example.com", role: "editor" },
  });
  assert.equal(rejectForeignHomeMemberPreview.statusCode, 400);

  const adminInvite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: board.id, email: "admin-board-guest@example.com", role: "admin" },
  });
  assert.equal(adminInvite.statusCode, 400);

  const sameDomainPreview = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/seat-preview`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: board.id, email: "contractor@gmail.com", role: "editor" },
  });
  assert.equal(sameDomainPreview.statusCode, 200, sameDomainPreview.body);
  assert.deepEqual(sameDomainPreview.json(), { paidGuestSeatRequired: false, paidGuestSeatActive: false });

  const sameDomainInvite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: board.id, email: "contractor@gmail.com", role: "editor" },
  });
  assert.equal(sameDomainInvite.statusCode, 201, sameDomainInvite.body);
  assert.equal(sameDomainInvite.json<GuestInviteResponse>().status, "invited");

  const pending = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: board.id, email: "pending-board-guest@external.test", role: "observer" },
  });
  assert.equal(pending.statusCode, 201);
  const pendingBody = pending.json<GuestInviteResponse>();
  assert.equal(pendingBody.status, "invited");
  assert.equal(typeof pendingBody.token, "string");
  const [invite] = await db.select().from(boardInvitations).where(eq(boardInvitations.email, "pending-board-guest@external.test")).limit(1);
  assert.ok(invite);

  const duplicatePending = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: board.id, email: "pending-board-guest@external.test", role: "observer" },
  });
  assert.equal(duplicatePending.statusCode, 409);
  const pendingInviteRows = await db.select().from(boardInvitations).where(eq(boardInvitations.email, "pending-board-guest@external.test"));
  assert.equal(pendingInviteRows.length, 1);

  const revoke = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/guests/invitations/${invite.id}`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(revoke.statusCode, 204);

  const remove = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/guests/${board.id}/${externalUser.id}`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(remove.statusCode, 200);
  assert.equal(remove.json<{ paidGuestSeatRemoved: boolean }>().paidGuestSeatRemoved, false);
  assert.equal(await db.$count(cardAssignees, and(eq(cardAssignees.cardId, card!.id), eq(cardAssignees.userId, externalUser.id))), 0);
  assert.equal((await db.select({ assigneeId: cardChecklistItems.assigneeId }).from(cardChecklistItems).where(eq(cardChecklistItems.id, item!.id)))[0]?.assigneeId, null);
  const cleanupEvents = await db.select({ eventType: eventOutbox.eventType }).from(eventOutbox)
    .where(and(eq(eventOutbox.boardId, board.id), inArray(eventOutbox.eventType, ["card:assignees:set", "card:checklistItem:updated"])));
  assert.deepEqual(new Set(cleanupEvents.map((row) => row.eventType)), new Set(["card:assignees:set", "card:checklistItem:updated"]));

  const after = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/guests`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(after.statusCode, 200);
  assert.equal(after.json<WorkspaceGuestsResponse>().acceptedGuests.length, 0);
});

void test("workspace guest invitations reuse one pending invite per email and acceptance grants all boards", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: hostToken } = await signupOwner(app, { orgName: "Bundled Guest Host", email: "bundled-guest-owner@example.com", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const workspaceBoards = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "Board A", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Board B", position: "2000.0000000000" },
    ])
    .returning();
  assert.equal(workspaceBoards.length, 2);

  const firstInvite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    // The invitee has no account, so the email follows the inviter's on-screen language.
    headers: { authorization: `Bearer ${hostToken}`, "accept-language": "en-US,en;q=0.8" },
    payload: { boardId: workspaceBoards[0]!.id, email: "bundled-guest@external.test", role: "observer" },
  });
  assert.equal(firstInvite.statusCode, 201, firstInvite.body);
  const firstInviteBody = firstInvite.json<GuestInviteResponse>();
  assert.equal(firstInviteBody.status, "invited");
  assert.equal(typeof firstInviteBody.token, "string");

  const secondInvite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "bundled-guest@external.test", role: "editor" },
  });
  assert.equal(secondInvite.statusCode, 201, secondInvite.body);
  const secondInviteBody = secondInvite.json<GuestInviteResponse>();
  assert.equal(secondInviteBody.status, "invited");
  assert.equal(typeof secondInviteBody.token, "string");
  assert.notEqual(secondInviteBody.token, firstInviteBody.token);
  assert.equal(secondInviteBody.invite?.id, firstInviteBody.invite?.id);

  const staleLookup = await app.inject({
    method: "GET",
    url: `/board-invitations/lookup?token=${encodeURIComponent(firstInviteBody.token!)}`,
  });
  assert.equal(staleLookup.statusCode, 404);
  const currentLookup = await app.inject({
    method: "GET",
    url: `/board-invitations/lookup?token=${encodeURIComponent(secondInviteBody.token!)}`,
  });
  assert.equal(currentLookup.statusCode, 200);

  const inviteRows = await db.select().from(boardInvitations).where(eq(boardInvitations.email, "bundled-guest@external.test"));
  assert.equal(inviteRows.length, 1);
  const grantRows = await db.select().from(boardInvitationGrants).where(eq(boardInvitationGrants.invitationId, inviteRows[0]!.id));
  assert.deepEqual(grantRows.map((grant) => grant.boardId).sort(), workspaceBoards.map((board) => board.id).sort());

  const duplicate = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "bundled-guest@external.test", role: "editor" },
  });
  assert.equal(duplicate.statusCode, 409);
  const inviteEmails = await db.select().from(emailQueue).where(eq(emailQueue.type, "board_invite"));
  assert.equal(inviteEmails.length, 2);
  assert.deepEqual(inviteEmails.map((row) => row.data), [
    {
      locale: "en-US",
      boards: [{ boardName: "Board A", role: "observer" }],
      orgName: "Bundled Guest Host",
      invitedByName: "Host Owner",
      acceptUrl: `${env.WEB_ORIGIN}/board-invite?token=${encodeURIComponent(firstInviteBody.token!)}`,
      expiresAtLabel: null,
    },
    {
      locale: "en-GB",
      boards: [
        { boardName: "Board A", role: "observer" },
        { boardName: "Board B", role: "editor" },
      ],
      orgName: "Bundled Guest Host",
      invitedByName: "Host Owner",
      acceptUrl: `${env.WEB_ORIGIN}/board-invite?token=${encodeURIComponent(secondInviteBody.token!)}`,
      expiresAtLabel: null,
    },
  ]);

  const pending = await app.inject({
    method: "GET",
    url: `/workspaces/${workspace.id}/guests`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(pending.statusCode, 200);
  const pendingBody = pending.json<WorkspaceGuestsResponse>();
  assert.equal(pendingBody.pendingInvites?.length, 1);
  assert.equal(pendingBody.pendingInvites?.[0]?.boards?.length, 2);

  const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Bundled Guest External", email: "bundled-guest@external.test", displayName: "Bundled Guest" });

  const accept = await app.inject({
    method: "POST",
    url: `/board-invitations/${firstInviteBody.invite!.id}/accept`,
    headers: { authorization: `Bearer ${guestToken}` },
  });
  assert.equal(accept.statusCode, 200, accept.body);

  const memberships = await db.select().from(boardMembers).where(eq(boardMembers.userId, guest.id));
  assert.deepEqual(memberships.map((member) => [member.boardId, member.role]).sort(), [
    [workspaceBoards[0]!.id, "observer"],
    [workspaceBoards[1]!.id, "editor"],
  ].sort());
});

void test("workspace guest management emails an existing external user for every newly granted board", async () => {
  const app = await buildIntegrationServer();

  const { accessToken: hostToken } = await signupOwner(app, { orgName: "Existing Guest Host", email: "existing-guest-host@example.com", displayName: "Host Owner" });

  const workspaceResponse = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(workspaceResponse.statusCode, 201);
  const workspace = workspaceResponse.json<WorkspaceResponse>();
  const workspaceBoards = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "First Guest Board", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Second Guest Board", position: "2000.0000000000" },
    ])
    .returning();

  await signupOwner(app, { orgName: "Existing Guest Org", email: "existing-guest@external.test", displayName: "Existing Guest" });

  for (const [index, board] of workspaceBoards.entries()) {
    const add = await app.inject({
      method: "POST",
      url: `/workspaces/${workspace.id}/guests/invitations`,
      headers: { authorization: `Bearer ${hostToken}` },
      payload: { boardId: board.id, email: "existing-guest@external.test", role: index === 0 ? "observer" : "editor" },
    });
    assert.equal(add.statusCode, 201, add.body);
    assert.equal(add.json<GuestInviteResponse>().status, "added");
  }

  const accessEmails = await db
    .select()
    .from(emailQueue)
    .where(eq(emailQueue.type, "board_access_granted"));
  assert.equal(accessEmails.length, 2);
  assert.deepEqual(accessEmails.map((row) => row.data), [
    {
      locale: "en-GB",
      displayName: "Existing Guest",
      boardName: "First Guest Board",
      orgName: "Existing Guest Host",
      invitedByName: "Host Owner",
      role: "observer",
      boardUrl: `${env.WEB_ORIGIN}/b/${workspaceBoards[0]!.id}`,
    },
    {
      locale: "en-GB",
      displayName: "Existing Guest",
      boardName: "Second Guest Board",
      orgName: "Existing Guest Host",
      invitedByName: "Host Owner",
      role: "editor",
      boardUrl: `${env.WEB_ORIGIN}/b/${workspaceBoards[1]!.id}`,
    },
  ]);

  const duplicate = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "existing-guest@external.test", role: "observer" },
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(await db.$count(emailQueue, eq(emailQueue.type, "board_access_granted")), 2);
});

void test("workspace guest management gives one free board, then uses one reusable paid guest seat", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const previousStripeSecret = env.STRIPE_SECRET_KEY;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.STRIPE_SECRET_KEY = "sk_test_fake";
  const app = await buildIntegrationServer();
  try {

  const { accessToken: hostToken } = await signupOwner(app, { orgName: "Guest Limit Host", email: "guest-limit-owner@example.com", displayName: "Host Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { name: "Limited Workspace" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<WorkspaceResponse>();
  // Host org is active with a purchased pool of exactly 1 seat (the owner), so the pool is full.
  await db
    .update(clients)
    .set({ billingStatus: "active", stripeSubscriptionItemId: "si_guest_limit", seatLimit: 1 })
    .where(eq(clients.id, workspace.clientId));
  // Guest assignment/removal must never touch Stripe under the pre-purchased pool model — capacity is
  // bought separately via setSeatCapacity. Any call here is a regression.
  setStripeClientForTests({
    subscriptionItems: {
      retrieve: async () => { throw new Error("Stripe should not be called during guest assignment"); },
      update: async () => { throw new Error("Stripe should not be called during guest assignment"); },
    },
  } as unknown as Stripe);

  const workspaceBoards = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "Guest One", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Guest Two", position: "2000.0000000000" },
      { workspaceId: workspace.id, name: "Guest Three", position: "3000.0000000000" },
      { workspaceId: workspace.id, name: "Guest Four", position: "4000.0000000000" },
    ])
    .returning();
  assert.equal(workspaceBoards.length, 4);

  const { user: externalUser } = await signupOwner(app, { orgName: "Guest Limit External", email: "guest-limit-external@external.test", displayName: "External Guest" });

  const firstBoard = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[0]!.id, email: "guest-limit-external@external.test", role: "editor" },
  });
  assert.equal(firstBoard.statusCode, 201, firstBoard.body);
  assert.equal(firstBoard.json<{ guest?: { paidGuestSeat?: boolean } }>().guest?.paidGuestSeat, false);
  assert.equal(await db.$count(clientGuestSeats, and(eq(clientGuestSeats.clientId, workspace.clientId), eq(clientGuestSeats.userId, externalUser.id))), 0);

  // The first board is free. Adding a second needs a pool seat, but the pool is full (1/1) →
  // block-until-buy 402 SEAT_LIMIT_REACHED, and nothing is assigned.
  const poolFull = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "guest-limit-external@external.test", role: "editor" },
  });
  assert.equal(poolFull.statusCode, 402);
  assert.equal(poolFull.json<{ code: string }>().code, "SEAT_LIMIT_REACHED");
  assert.equal(await db.$count(clientGuestSeats, and(eq(clientGuestSeats.clientId, workspace.clientId), eq(clientGuestSeats.userId, externalUser.id))), 0);
  assert.equal(await db.$count(boardMembers, eq(boardMembers.userId, externalUser.id)), 1);

  // Admin buys another seat (capacity 1 → 2). Now there is room for the guest's pooled seat. Simulated
  // with a direct seat_limit bump (the buy flow itself is covered by the billing tests).
  await db.update(clients).set({ seatLimit: 2 }).where(eq(clients.id, workspace.clientId));

  const secondBoard = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "guest-limit-external@external.test", role: "editor" },
  });
  assert.equal(secondBoard.statusCode, 201);
  const secondBody = secondBoard.json<{ status: string; guest?: { paidGuestSeat?: boolean } }>();
  assert.equal(secondBody.status, "added");
  assert.equal(secondBody.guest?.paidGuestSeat, true);
  assert.equal(await db.$count(clientGuestSeats, and(eq(clientGuestSeats.clientId, workspace.clientId), eq(clientGuestSeats.userId, externalUser.id))), 1);
  assert.equal(await db.$count(boardMembers, eq(boardMembers.userId, externalUser.id)), 2);

  const thirdBoard = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[2]!.id, email: "guest-limit-external@external.test", role: "observer" },
  });
  assert.equal(thirdBoard.statusCode, 201);
  assert.equal(await db.$count(clientGuestSeats, and(eq(clientGuestSeats.clientId, workspace.clientId), eq(clientGuestSeats.userId, externalUser.id))), 1);

  const removeThird = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/guests/${workspaceBoards[2]!.id}/${externalUser.id}`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(removeThird.statusCode, 200);
  assert.equal(removeThird.json<{ paidGuestSeatRemoved: boolean }>().paidGuestSeatRemoved, false);
  assert.equal(await db.$count(clientGuestSeats, and(eq(clientGuestSeats.clientId, workspace.clientId), eq(clientGuestSeats.userId, externalUser.id))), 1);

  const removeSecond = await app.inject({
    method: "DELETE",
    url: `/workspaces/${workspace.id}/guests/${workspaceBoards[1]!.id}/${externalUser.id}`,
    headers: { authorization: `Bearer ${hostToken}` },
  });
  assert.equal(removeSecond.statusCode, 200);
  assert.equal(removeSecond.json<{ paidGuestSeatRemoved: boolean }>().paidGuestSeatRemoved, true);
  assert.equal(await db.$count(clientGuestSeats, and(eq(clientGuestSeats.clientId, workspace.clientId), eq(clientGuestSeats.userId, externalUser.id))), 0);

  const pendingOne = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[0]!.id, email: "pending-limit@external.test", role: "editor" },
  });
  assert.equal(pendingOne.statusCode, 201);

  await db.update(clients).set({ seatLimit: 1 }).where(eq(clients.id, workspace.clientId));
  const fullPendingSecondBoardPreview = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/seat-preview`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "pending-limit@external.test", role: "observer" },
  });
  assert.equal(fullPendingSecondBoardPreview.statusCode, 402);
  assert.equal(fullPendingSecondBoardPreview.json<{ code: string }>().code, "SEAT_LIMIT_REACHED");
  assert.equal(await db.$count(clientGuestSeats, eq(clientGuestSeats.clientId, workspace.clientId)), 0, "pending invitations do not reserve a seat");

  // The mutation repeats the preview gate: callers cannot bypass it and create an invite that is
  // already impossible to accept while the purchased pool is full.
  const fullPendingSecondBoardInvite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "pending-limit@external.test", role: "observer" },
  });
  assert.equal(fullPendingSecondBoardInvite.statusCode, 402);
  assert.equal(fullPendingSecondBoardInvite.json<{ code: string }>().code, "SEAT_LIMIT_REACHED");
  const blockedInviteGrants = await db
    .select({ boardId: boardInvitationGrants.boardId })
    .from(boardInvitationGrants)
    .innerJoin(boardInvitations, eq(boardInvitations.id, boardInvitationGrants.invitationId))
    .where(eq(boardInvitations.email, "pending-limit@external.test"));
  assert.deepEqual(blockedInviteGrants.map((grant) => grant.boardId), [workspaceBoards[0]!.id]);

  await db.update(clients).set({ seatLimit: 2 }).where(eq(clients.id, workspace.clientId));
  const pendingSecondBoardPreview = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/seat-preview`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "pending-limit@external.test", role: "observer" },
  });
  assert.equal(pendingSecondBoardPreview.statusCode, 200, pendingSecondBoardPreview.body);
  assert.deepEqual(pendingSecondBoardPreview.json(), { paidGuestSeatRequired: true, paidGuestSeatActive: false });

  const pendingTwo = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "pending-limit@external.test", role: "observer" },
  });
  assert.equal(pendingTwo.statusCode, 201);

  const pendingThird = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { boardId: workspaceBoards[2]!.id, email: "pending-limit@external.test", role: "editor" },
  });
  assert.equal(pendingThird.statusCode, 201);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
    env.STRIPE_SECRET_KEY = previousStripeSecret;
    setStripeClientForTests(null);
  }
});

// Regression: a plain member of one organisation who also owns workspaces in another organisation
// (e.g. an invited user who later created a personal organisation with a standalone board) must not
// see the other organisation's workspaces in organisation-scoped listings. The shell prefetches
// every /home/boards group on boot; a leaked foreign workspace answers WRONG_ORG (409) and the
// client's recovery path then auto-switches the user back into the other organisation — which made
// switching organisations impossible for exactly this shape of user.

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
