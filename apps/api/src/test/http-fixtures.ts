import "./setup.integration.js";
import { request } from "@playwright/test";
import { boardMembers, workspaceMembers } from "@kanera/shared/schema";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { db } from "../db.js";
import { buildPublicApiServer } from "../public-api-server.js";
import { seedWorkspace, signupOwner } from "./api-fixtures.js";
import { buildIntegrationServer } from "./integration.js";
import { insertTestUsers } from "./user-fixtures.js";

// Use the standalone HTTP client for uploads, signed URLs and raw request bodies.
// Each server binds a random loopback port and uses the integration worker's database.
export async function httpFixture(t: TestContext) {
  const app = await buildIntegrationServer({ uploadsDir: process.env.UPLOADS_DIR });
  const baseURL = await app.listen({ port: 0, host: "127.0.0.1" });
  const owner = await signupOwner(app);
  const workspace = await seedWorkspace(app, owner);

  async function client(authorization: string, origin = baseURL) {
    const api = await request.newContext({ baseURL: origin, extraHTTPHeaders: { authorization } });
    t.after(() => api.dispose());
    return api;
  }

  async function publicClient(secret: string) {
    const server = await buildPublicApiServer({ logger: false });
    t.after(() => server.close());
    return client(`Bearer ${secret}`, await server.listen({ port: 0, host: "127.0.0.1" }));
  }

  async function teammate(role: "member" | "admin") {
    const email = `${role}@example.com`;
    const [user] = await insertTestUsers(db, {
      clientId: owner.user.clientId, clientRole: role, email, passwordHash: "unused", displayName: role,
    }).returning();
    assert.ok(user);
    await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id, role });
    await db.insert(boardMembers).values({ boardId: workspace.boardId, userId: user.id, role: "editor" });
    const token = app.jwt.sign({ sub: user.id, cid: user.clientId, role });
    return client(`Bearer ${token}`);
  }

  async function outsider() {
    return client((await signupOwner(app, { email: "guest@example.com", orgName: "Guest" })).auth.authorization);
  }

  return { api: await client(owner.auth.authorization), publicClient, teammate, outsider, workspace };
}
