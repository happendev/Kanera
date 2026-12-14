import "../../test/setup.integration.js";
import { boardInvitations, boardInvitationGrants, boardMembers, boards, clientGuestSeats, clients, emailQueue } from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { setStripeClientForTests } from "../../lib/billing.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import type { WorkspaceResponse } from "../../test/boards-fixtures.js";

void test("cross-org board guest needs a paid guest seat for a second board in the same host org", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  const app = await buildIntegrationServer();
  try {

  const { accessToken: ownerToken, user: owner } = await signupOwner(app, { orgName: "Guest Accept Limit Host", email: "guest-accept-limit-owner@example.com", displayName: "Host Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<WorkspaceResponse>();

  const workspaceBoards = await db
    .insert(boards)
    .values([
      { workspaceId: workspace.id, name: "Shared One", position: "1000.0000000000" },
      { workspaceId: workspace.id, name: "Shared Two", position: "2000.0000000000" },
      { workspaceId: workspace.id, name: "Shared Three", position: "3000.0000000000" },
    ])
    .returning();
  assert.equal(workspaceBoards.length, 3);

  const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Guest Accept Limit External", email: "guest-accept-limit-external@external.test", displayName: "External Guest" });

  await db.insert(boardMembers).values({ boardId: workspaceBoards[0]!.id, userId: guest.id, role: "editor" });

  // Fill the host org's purchased seat pool (just the owner) so crossing the free guest-board cap has
  // no seat to consume — block-until-buy.
  await db.update(clients).set({ billingStatus: "active", seatLimit: 1 }).where(eq(clients.id, owner.clientId));

  const invite = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/guests/invitations`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { boardId: workspaceBoards[1]!.id, email: "guest-accept-limit-external@external.test", role: "editor" },
  });
  assert.equal(invite.statusCode, 402);
  assert.equal(invite.json<{ code: string }>().code, "SEAT_LIMIT_REACHED");

  const [secondBoardInvitation] = await db
    .insert(boardInvitations)
    .values({
      clientId: owner.clientId,
      boardId: workspaceBoards[1]!.id,
      email: "guest-accept-limit-external@external.test",
      role: "editor",
      tokenHash: "accept-limit-seeded-token",
      invitedById: guest.id,
    })
    .returning();
  assert.ok(secondBoardInvitation);
  await db.insert(boardInvitationGrants).values({
    invitationId: secondBoardInvitation.id,
    boardId: workspaceBoards[1]!.id,
    role: "editor",
  });

  // Acceptance past the free cap needs a pooled seat, but the pool is full (1/1) → block-until-buy 402,
  // with no membership and no seat created (the guest is not silently added to a board the host has not
  // bought capacity for).
  const accept = await app.inject({
    method: "POST",
    url: `/board-invitations/${secondBoardInvitation.id}/accept`,
    headers: { authorization: `Bearer ${guestToken}` },
  });
  assert.equal(accept.statusCode, 402);
  assert.equal(accept.json<{ code: string }>().code, "SEAT_LIMIT_REACHED");

  const secondBoardMembership = await db
    .select({ userId: boardMembers.userId })
    .from(boardMembers)
    .where(and(eq(boardMembers.boardId, workspaceBoards[1]!.id), eq(boardMembers.userId, guest.id)));
  assert.equal(secondBoardMembership.length, 0);

  const seatRows = await db
    .select({ userId: clientGuestSeats.userId })
    .from(clientGuestSeats)
    .where(eq(clientGuestSeats.userId, guest.id));
  assert.equal(seatRows.length, 0);

  // Buy another seat (1 → 2): now acceptance succeeds and consumes the pooled seat.
  await db.update(clients).set({ seatLimit: 2 }).where(eq(clients.id, owner.clientId));
  const acceptAfterBuy = await app.inject({
    method: "POST",
    url: `/board-invitations/${secondBoardInvitation.id}/accept`,
    headers: { authorization: `Bearer ${guestToken}` },
  });
  assert.equal(acceptAfterBuy.statusCode, 200);
  assert.equal(
    await db.$count(boardMembers, and(eq(boardMembers.boardId, workspaceBoards[1]!.id), eq(boardMembers.userId, guest.id))),
    1,
  );
  assert.equal(await db.$count(clientGuestSeats, eq(clientGuestSeats.userId, guest.id)), 1);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
});

void test("bundled board invite acceptance crossing the free guest board cap consumes one pooled seat (block-until-buy when full)", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  const app = await buildIntegrationServer();
  try {
    const { accessToken: ownerToken, user: owner } = await signupOwner(app, { orgName: "Bundled Paid Guest Host", email: "bundled-paid-guest-owner@example.com", displayName: "Host Owner" });

    const wsCreated = await app.inject({
      method: "POST",
      url: "/workspaces",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Host Workspace" },
    });
    assert.equal(wsCreated.statusCode, 201);
    const workspace = wsCreated.json<WorkspaceResponse>();

    const workspaceBoards = await db
      .insert(boards)
      .values([
        { workspaceId: workspace.id, name: "Shared One", position: "1000.0000000000" },
        { workspaceId: workspace.id, name: "Shared Two", position: "2000.0000000000" },
        { workspaceId: workspace.id, name: "Shared Three", position: "3000.0000000000" },
      ])
      .returning();
    assert.equal(workspaceBoards.length, 3);

    const invite = await app.inject({
      method: "POST",
      url: `/workspaces/${workspace.id}/guests/invitations`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { boardId: workspaceBoards[0]!.id, email: "bundled-paid-guest@external.test", role: "editor" },
    });
    assert.equal(invite.statusCode, 201, invite.body);
    const invitationId = invite.json<{ invite: { id: string } }>().invite.id;

    for (const board of workspaceBoards.slice(1)) {
      const addBoard = await app.inject({
        method: "POST",
        url: `/workspaces/${workspace.id}/guests/invitations`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { boardId: board.id, email: "bundled-paid-guest@external.test", role: "observer" },
      });
      assert.equal(addBoard.statusCode, 201, addBoard.body);
      assert.equal(addBoard.json<{ invite: { id: string } }>().invite.id, invitationId);
      assert.equal(typeof addBoard.json<{ token?: string }>().token, "string");
    }

    const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Bundled Paid Guest External", email: "bundled-paid-guest@external.test", displayName: "External Guest" });

    // Pool full (seat_limit 1, just the owner): accepting a bundle that crosses the free cap is blocked
    // entirely — no board lands and no seat is created.
    await db.update(clients).set({ billingStatus: "active", seatLimit: 1 }).where(eq(clients.id, owner.clientId));
    const blocked = await app.inject({
      method: "POST",
      url: `/board-invitations/${invitationId}/accept`,
      headers: { authorization: `Bearer ${guestToken}` },
    });
    assert.equal(blocked.statusCode, 402);
    assert.equal(blocked.json<{ code: string }>().code, "SEAT_LIMIT_REACHED");
    assert.equal(await db.$count(boardMembers, eq(boardMembers.userId, guest.id)), 0);
    assert.equal(await db.$count(clientGuestSeats, eq(clientGuestSeats.userId, guest.id)), 0);

    // Buy a seat (1 → 2): the whole 3-board bundle now lands on a single pooled guest seat.
    await db.update(clients).set({ seatLimit: 2 }).where(eq(clients.id, owner.clientId));
    const accept = await app.inject({
      method: "POST",
      url: `/board-invitations/${invitationId}/accept`,
      headers: { authorization: `Bearer ${guestToken}` },
    });
    assert.equal(accept.statusCode, 200, accept.body);
    assert.equal(await db.$count(boardMembers, eq(boardMembers.userId, guest.id)), 3);
    assert.equal(await db.$count(clientGuestSeats, eq(clientGuestSeats.userId, guest.id)), 1);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
});

void test("trial host accepting a bundled guest invite beyond the free guest cap records a guest seat without pool blocking", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  const app = await buildIntegrationServer();
  try {
    const { accessToken: ownerToken, user: owner } = await signupOwner(app, { orgName: "Trial Paid Guest Host", email: "trial-paid-guest-owner@example.com", displayName: "Host Owner" });
    await db.update(clients).set({ seatLimit: 1 }).where(eq(clients.id, owner.clientId));

    const wsCreated = await app.inject({
      method: "POST",
      url: "/workspaces",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Trial Host Workspace" },
    });
    assert.equal(wsCreated.statusCode, 201);
    const workspace = wsCreated.json<WorkspaceResponse>();

    const workspaceBoards = await db
      .insert(boards)
      .values([
        { workspaceId: workspace.id, name: "Trial Shared One", position: "1000.0000000000" },
        { workspaceId: workspace.id, name: "Trial Shared Two", position: "2000.0000000000" },
        { workspaceId: workspace.id, name: "Trial Shared Three", position: "3000.0000000000" },
      ])
      .returning();
    assert.equal(workspaceBoards.length, 3);

    const invite = await app.inject({
      method: "POST",
      url: `/workspaces/${workspace.id}/guests/invitations`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { boardId: workspaceBoards[0]!.id, email: "trial-paid-guest@external.test", role: "editor" },
    });
    assert.equal(invite.statusCode, 201, invite.body);
    const invitationId = invite.json<{ invite: { id: string } }>().invite.id;

    for (const board of workspaceBoards.slice(1)) {
      const addBoard = await app.inject({
        method: "POST",
        url: `/workspaces/${workspace.id}/guests/invitations`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { boardId: board.id, email: "trial-paid-guest@external.test", role: "observer" },
      });
      assert.equal(addBoard.statusCode, 201, addBoard.body);
      assert.equal(addBoard.json<{ invite: { id: string } }>().invite.id, invitationId);
    }

    const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Trial Paid Guest External", email: "trial-paid-guest@external.test", displayName: "External Guest" });

    const accept = await app.inject({
      method: "POST",
      url: `/board-invitations/${invitationId}/accept`,
      headers: { authorization: `Bearer ${guestToken}` },
    });
    assert.equal(accept.statusCode, 200, accept.body);
    assert.equal(await db.$count(boardMembers, eq(boardMembers.userId, guest.id)), 3);
    assert.equal(await db.$count(clientGuestSeats, eq(clientGuestSeats.userId, guest.id)), 1);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
});

void test("crossing the free guest cap consumes a pooled seat without charging Stripe", async () => {
  const previous = {
    mode: env.KANERA_DEPLOYMENT_MODE,
    secret: env.STRIPE_SECRET_KEY,
  };
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.STRIPE_SECRET_KEY = "sk_test_fake";
  let updateCount = 0;
  setStripeClientForTests({
    subscriptionItems: {
      retrieve: async () => ({ id: "si_guest_seat", quantity: 1 }),
      update: async () => {
        updateCount += 1;
        return { id: "si_guest_seat" };
      },
    },
  } as never);
  const app = await buildIntegrationServer();
  try {
    const { accessToken: ownerToken, user: owner } = await signupOwner(app, { orgName: "Paid Guest Seat Host", email: "paid-guest-seat-owner@example.com", displayName: "Host Owner" });
    // Active org with room in its purchased pool (5 seats; only the owner is assigned).
    await db
      .update(clients)
      .set({ billingStatus: "active", stripeSubscriptionItemId: "si_guest_seat", seatLimit: 5 })
      .where(eq(clients.id, owner.clientId));

    const wsCreated = await app.inject({
      method: "POST",
      url: "/workspaces",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Host Workspace" },
    });
    assert.equal(wsCreated.statusCode, 201);
    const workspace = wsCreated.json<WorkspaceResponse>();

    const workspaceBoards = await db
      .insert(boards)
      .values([
        { workspaceId: workspace.id, name: "Shared One", position: "1000.0000000000" },
        { workspaceId: workspace.id, name: "Shared Two", position: "2000.0000000000" },
        { workspaceId: workspace.id, name: "Shared Three", position: "3000.0000000000" },
      ])
      .returning();

    const { accessToken: guestToken, user: guest } = await signupOwner(app, { orgName: "Paid Guest Seat External", email: "paid-guest-seat-external@external.test", displayName: "External Guest" });

    await db.insert(boardMembers).values({ boardId: workspaceBoards[0]!.id, userId: guest.id, role: "editor" });
    const [secondBoardInvitation] = await db
      .insert(boardInvitations)
      .values({
        clientId: owner.clientId,
        boardId: workspaceBoards[1]!.id,
        email: "paid-guest-seat-external@external.test",
        role: "editor",
        tokenHash: "paid-guest-seat-token",
        invitedById: owner.id,
      })
      .returning();
    assert.ok(secondBoardInvitation);
    await db.insert(boardInvitationGrants).values({
      invitationId: secondBoardInvitation.id,
      boardId: workspaceBoards[1]!.id,
      role: "editor",
    });

    const accept = await app.inject({
      method: "POST",
      url: `/board-invitations/${secondBoardInvitation.id}/accept`,
      headers: { authorization: `Bearer ${guestToken}` },
    });
    assert.equal(accept.statusCode, 200, accept.body);
    // The pooled seat is consumed from pre-purchased capacity: no Stripe quantity change and no
    // per-guest billing email (capacity is charged separately via the buy-seats flow).
    assert.equal(updateCount, 0);
    assert.equal(await db.$count(clientGuestSeats, eq(clientGuestSeats.userId, guest.id)), 1);
    const rows = await db.select().from(emailQueue).where(eq(emailQueue.type, "seat_billed"));
    assert.equal(rows.length, 0);
  } finally {
    setStripeClientForTests(null);
    env.KANERA_DEPLOYMENT_MODE = previous.mode;
    env.STRIPE_SECRET_KEY = previous.secret;
  }
});

void test("self-hosted mode allows a cross-org guest to join more than two boards", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "self_hosted";
  const app = await buildIntegrationServer();
  try {
    const { accessToken: ownerToken } = await signupOwner(app, { orgName: "Self Hosted Guest Limit Host", email: "self-hosted-guest-limit-owner@example.com", displayName: "Host Owner" });

    const wsCreated = await app.inject({
      method: "POST",
      url: "/workspaces",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Host Workspace" },
    });
    assert.equal(wsCreated.statusCode, 201);
    const workspace = wsCreated.json<WorkspaceResponse>();

    const workspaceBoards = await db
      .insert(boards)
      .values([
        { workspaceId: workspace.id, name: "Shared One", position: "1000.0000000000" },
        { workspaceId: workspace.id, name: "Shared Two", position: "2000.0000000000" },
        { workspaceId: workspace.id, name: "Shared Three", position: "3000.0000000000" },
      ])
      .returning();
    assert.equal(workspaceBoards.length, 3);

    const { user: guest } = await signupOwner(app, { orgName: "Self Hosted Guest Limit External", email: "self-hosted-guest-limit-external@external.test", displayName: "External Guest" });

    await db.insert(boardMembers).values([
      { boardId: workspaceBoards[0]!.id, userId: guest.id, role: "editor" },
      { boardId: workspaceBoards[1]!.id, userId: guest.id, role: "observer" },
    ]);

    const invite = await app.inject({
      method: "POST",
      url: `/workspaces/${workspace.id}/guests/invitations`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { boardId: workspaceBoards[2]!.id, email: "self-hosted-guest-limit-external@external.test", role: "editor" },
    });
    assert.equal(invite.statusCode, 201);

    const memberships = await db.select().from(boardMembers).where(eq(boardMembers.userId, guest.id));
    assert.equal(memberships.length, 3);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
});
