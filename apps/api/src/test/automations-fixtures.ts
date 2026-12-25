import "./setup.integration.js";
import { insertTestUsers } from "./user-fixtures.js";
import { automationRunStats, boardMembers, boards, lists, workspaceMembers } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { db } from "../db.js";
import { buildIntegrationServer } from "./integration.js";
import { signupOwner } from "./api-fixtures.js";

export async function setupWorkspace(email: string) {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Acme Automation", email, displayName: "Owner" });

  const created = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Delivery" } });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  return { app, auth, user, workspace, list, board };
}

export async function addWorkspaceMember(f: Awaited<ReturnType<typeof setupWorkspace>>, email: string, displayName: string) {
  const [user] = await insertTestUsers(db, { clientId: f.user.clientId, email, passwordHash: "x", displayName })
    .returning();
  assert.ok(user);
  await db.insert(workspaceMembers).values({ workspaceId: f.workspace.id, userId: user.id, role: "member" });
  // Board membership is the access model: seed a board_member row so the member can act on, be
  // assigned to, and be notified about the fixture board (mirrors seeding on real board creation).
  await db.insert(boardMembers).values({ boardId: f.board.id, userId: user.id, role: "editor" });
  const token = f.app.jwt.sign({ sub: user.id, cid: f.user.clientId, role: "member" });
  return { user, auth: { authorization: `Bearer ${token}` } };
}

export async function loadAutomationRunStats(automationId: string) {
  const [stats] = await db.select().from(automationRunStats).where(eq(automationRunStats.automationId, automationId)).limit(1);
  return stats;
}
