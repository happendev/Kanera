import "./setup.integration.js";
import { insertTestNotifications } from "./notification-fixtures.js";
import { insertTestUsers } from "./user-fixtures.js";
import { activityEvents, boardMembers, boards, cards, lists, workspaceMembers } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { db } from "../db.js";
import { setupIo } from "../realtime/io.js";
import { buildIntegrationServer } from "./integration.js";
import { signupOwner } from "./api-fixtures.js";

export async function seed() {
  const app = await buildIntegrationServer();
  await setupIo(app);

  const { accessToken: ownerToken, user: owner } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const wsCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(wsCreated.statusCode, 201);
  const workspace = wsCreated.json<{ id: string; clientId: string }>();

  const [member] = await insertTestUsers(db, { clientId: owner.clientId, email: "member@example.com", passwordHash: "x", displayName: "Member" })
    .returning();
  const [other] = await insertTestUsers(db, { clientId: owner.clientId, email: "other@example.com", passwordHash: "x", displayName: "Other" })
    .returning();
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: member!.id, role: "member" },
    { workspaceId: workspace.id, userId: other!.id, role: "member" },
  ]);
  const memberToken = app.jwt.sign({ sub: member!.id, cid: owner.clientId, role: "member" });
  const otherToken = app.jwt.sign({ sub: other!.id, cid: owner.clientId, role: "member" });

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [publicBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Public", position: "1000.0000000000" })
    .returning();
  const [privateBoard] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Private", position: "2000.0000000000" })
    .returning();
  // Board membership is the access model. Both members belong to the shared board; only `member`
  // belongs to the restricted one, so `other` must not see its cards/notifications.
  await db.insert(boardMembers).values([
    { boardId: publicBoard!.id, userId: member!.id, role: "editor" },
    { boardId: publicBoard!.id, userId: other!.id, role: "editor" },
    { boardId: privateBoard!.id, userId: member!.id, role: "editor" },
  ]);

  const [publicCard] = await db
    .insert(cards)
    .values({ listId: list!.id, boardId: publicBoard!.id, title: "Public card", position: "1000.0000000000", createdById: owner.id })
    .returning();
  const [privateCard] = await db
    .insert(cards)
    .values({ listId: list!.id, boardId: privateBoard!.id, title: "Private card", position: "1000.0000000000", createdById: owner.id })
    .returning();

  const [activity] = await db
    .insert(activityEvents)
    .values({
      boardId: publicBoard!.id,
      workspaceId: workspace.id,
      actorId: owner.id,
      entityType: "card",
      entityId: publicCard!.id,
      action: "updated",
      payload: { title: "Public card" },
    })
    .returning();

  const now = new Date();
  const [unread] = await insertTestNotifications(db, {
      userId: member!.id,
      activityId: activity!.id,
      cardId: publicCard!.id,
      listId: list!.id,
      boardId: publicBoard!.id,
      workspaceId: workspace.id,
      reason: "watching",
      createdAt: now,
    })
    .returning();
  const [recentRead] = await insertTestNotifications(db, {
      userId: member!.id,
      cardId: publicCard!.id,
      listId: list!.id,
      boardId: publicBoard!.id,
      workspaceId: workspace.id,
      reason: "assigned",
      readAt: now,
      createdAt: new Date(now.getTime() - 24 * 60 * 60 * 1000),
    })
    .returning();
  const [oldRead] = await insertTestNotifications(db, {
      userId: member!.id,
      cardId: publicCard!.id,
      listId: list!.id,
      boardId: publicBoard!.id,
      workspaceId: workspace.id,
      reason: "watching",
      readAt: now,
      createdAt: new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000),
    })
    .returning();
  const [otherUnread] = await insertTestNotifications(db, {
      userId: other!.id,
      cardId: publicCard!.id,
      listId: list!.id,
      boardId: publicBoard!.id,
      workspaceId: workspace.id,
      reason: "overdue",
      createdAt: now,
    })
    .returning();

  return {
    app,
    workspace,
    owner,
    ownerToken,
    member: member!,
    other: other!,
    memberToken,
    otherToken,
    publicBoard: publicBoard!,
    privateBoard: privateBoard!,
    publicCard: publicCard!,
    privateCard: privateCard!,
    unread: unread!,
    recentRead: recentRead!,
    oldRead: oldRead!,
    otherUnread: otherUnread!,
  };
}
