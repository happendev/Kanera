import "../test/setup.integration.js";
import { insertTestUsers } from "../test/user-fixtures.js";
import { asyncLocalStorage, requestContext } from "@fastify/request-context";
import { boardMembers, boards, cardAssignees, cardChecklistItems, cardChecklists, cards, clientMembers, clients, lists, workspaceMembers, workspaces } from "@kanera/shared/schema";
import assert from "node:assert/strict";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import { db } from "../db.js";
import { env } from "../env.js";
import "../test/integration.js";
import { AppError } from "./errors.js";
import { assertBatchCardVisibility, assertBoardAccess, assertBoardManageAccess, assertCardAccess, assertOrgRole, assertWorkspaceAccess, assertWriteCapableCredential, isOrgAdmin, orgRoleRanksAdmin } from "./access.js";
import { effectiveMcpPolicy } from "./mcp-policy.js";

const fixture = {
  clientId: "00000000-0000-0000-0000-000000000101",
  userId: "00000000-0000-0000-0000-000000000102",
  workspaceId: "00000000-0000-0000-0000-000000000103",
  boardId: "00000000-0000-0000-0000-000000000104",
  visibleBoardId: "00000000-0000-0000-0000-000000000105",
};

// A separate organisation with an identity that has no membership in org A. Multi-org identities
// are valid, but absence of membership or a board guest grant must still deny cross-tenant access.
const otherOrg = {
  clientId: "00000000-0000-0000-0000-0000000002a1",
  userId: "00000000-0000-0000-0000-0000000002a2",
};

const claims = {
  sub: fixture.userId,
  cid: fixture.clientId,
  role: "member" as const,
};

const otherOrgClaims = {
  sub: otherOrg.userId,
  cid: otherOrg.clientId,
  role: "member" as const,
};

// A personal API key acts as its owner: it carries authKind "apiKey" + apiKeyKind "personal" and no
// workspace pin, so access.ts evaluates it through the owner's real memberships (board content only).
const personalKeyClaims = {
  ...claims,
  authKind: "apiKey" as const,
  apiKeyKind: "personal" as const,
  apiKeyId: "00000000-0000-0000-0000-0000000000ff",
};

async function assertForbidden(promise: Promise<unknown>) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${String(err)}`);
    // Cross-tenant access must be denied, never silently granted. Either a 403 (resource visible
    // but not the caller's org) or a 404 (resource hidden) is acceptable; a 2xx is the failure.
    assert.ok(err.statusCode === 403 || err.statusCode === 404, `expected 403/404, got ${err.statusCode}`);
    return true;
  });
}

async function assertStatus(promise: Promise<unknown>, statusCode: number) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${String(err)}`);
    assert.equal(err.statusCode, statusCode);
    return true;
  });
}

async function runWithRequestContext(requestId: string, callback: () => Promise<void>) {
  await asyncLocalStorage.run({} as Parameters<typeof asyncLocalStorage.run>[0], async () => {
    requestContext.set("requestId", requestId);
    await callback();
  });
}

async function seedAccessFixture() {
  await db.insert(clients).values({ id: fixture.clientId, name: "Acme" });
  await insertTestUsers(db, {
    id: fixture.userId,
    clientId: fixture.clientId,
    email: "member@example.com",
    passwordHash: "hash",
    displayName: "Member",
  });
  await db.insert(workspaces).values({
    id: fixture.workspaceId,
    clientId: fixture.clientId,
    name: "Delivery",
  });
}

void test("assertBoardAccess stores workspaceId in request context", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({
    id: fixture.boardId,
    workspaceId: fixture.workspaceId,
    name: "Project board",
    position: "1000.0000000000",
  });
  await db.insert(workspaceMembers).values({
    workspaceId: fixture.workspaceId,
    userId: fixture.userId,
    role: "member",
  });
  // Board membership is the access model, so a board_member row is required for access.
  await db.insert(boardMembers).values({
    boardId: fixture.boardId,
    userId: fixture.userId,
    role: "editor",
  });

  await runWithRequestContext("request-board", async () => {
    const ctx = await assertBoardAccess(claims, fixture.boardId);

    assert.equal(ctx.workspaceId, fixture.workspaceId);
    assert.equal(ctx.role, "editor");
    assert.equal(ctx.source, "board");
    assert.equal(ctx.canAccessWorkspace, true);
    assert.equal(requestContext.get("workspaceId"), fixture.workspaceId);
  });
});

void test("inactive organisation members cannot fall through to retained workspace or board grants", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({
    id: fixture.boardId,
    workspaceId: fixture.workspaceId,
    name: "Restorable board",
    position: "1000.0000000000",
  });
  await db.insert(workspaceMembers).values({ workspaceId: fixture.workspaceId, userId: fixture.userId, role: "member" });
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: fixture.userId, role: "editor" });

  for (const inactive of [{ suspendedAt: new Date(), removedAt: null }, { suspendedAt: null, removedAt: new Date() }]) {
    await db.update(clientMembers).set(inactive).where(and(
      eq(clientMembers.clientId, fixture.clientId),
      eq(clientMembers.userId, fixture.userId),
    ));
    await runWithRequestContext(`request-inactive-${inactive.suspendedAt ? "suspended" : "removed"}`, async () => {
      await assertForbidden(assertWorkspaceAccess(claims, fixture.workspaceId));
      await assertForbidden(assertBoardAccess(claims, fixture.boardId));
    });
  }
});

void test("personal credentials rebase to another active organisation without reauthentication", async () => {
  await seedAccessFixture();
  await db.insert(clients).values({ id: otherOrg.clientId, name: "Other org" });
  await insertTestUsers(db, {
    id: otherOrg.userId,
    clientId: otherOrg.clientId,
    email: "other-member@example.com",
    passwordHash: "hash",
    displayName: "Other member",
  });
  await db.insert(clientMembers).values({ clientId: fixture.clientId, userId: otherOrg.userId, clientRole: "member" });
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Shared board", position: "1000.0000000000" });
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: otherOrg.userId, role: "editor" });

  const keyClaims = { ...otherOrgClaims, authKind: "apiKey" as const, apiKeyKind: "personal" as const };
  await runWithRequestContext("request-personal-other-org-member", async () => {
    const ctx = await assertBoardAccess(keyClaims, fixture.boardId, "editor");
    assert.equal(ctx.clientId, fixture.clientId);
    assert.equal(keyClaims.cid, fixture.clientId);
    assert.equal(keyClaims.role, "member");
  });
});

void test("assertBoardAccess forbids a workspace member with no board_member row", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({
    id: fixture.boardId,
    workspaceId: fixture.workspaceId,
    name: "Project board",
    position: "1000.0000000000",
  });
  // A workspace member no longer gets implicit board access: without an explicit board_member
  // row (and not being an org admin) they must be forbidden.
  await db.insert(workspaceMembers).values({
    workspaceId: fixture.workspaceId,
    userId: fixture.userId,
    role: "member",
  });

  await runWithRequestContext("request-board-no-membership", async () => {
    await assertForbidden(assertBoardAccess(claims, fixture.boardId));
  });
});

void test("assertBoardAccess hides archived boards from direct access", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({
    id: fixture.boardId,
    workspaceId: fixture.workspaceId,
    name: "Archived board",
    position: "1000.0000000000",
    archivedAt: new Date("2026-01-10T00:00:00.000Z"),
  });
  await db.insert(boardMembers).values({
    boardId: fixture.boardId,
    userId: fixture.userId,
    role: "editor",
  });

  await runWithRequestContext("request-archived-board", async () => {
    await assertForbidden(assertBoardAccess(claims, fixture.boardId));
  });
});

void test("assertCardAccess enforces direct or checklist assignment for restricted members", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  await db.insert(workspaceMembers).values({ workspaceId: fixture.workspaceId, userId: fixture.userId, role: "member" });
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: fixture.userId, role: "editor", assignedItemsOnly: true });
  const [list] = await db.insert(lists).values({ workspaceId: fixture.workspaceId, name: "Todo", position: "1000.0000000000" }).returning();
  const [direct, checklist, hidden] = await db.insert(cards).values([
    { boardId: fixture.boardId, listId: list!.id, title: "Direct", position: "1000.0000000000", createdById: fixture.userId },
    { boardId: fixture.boardId, listId: list!.id, title: "Checklist", position: "2000.0000000000", createdById: fixture.userId },
    { boardId: fixture.boardId, listId: list!.id, title: "Hidden", position: "3000.0000000000", createdById: fixture.userId },
  ]).returning();
  await db.insert(cardAssignees).values({ cardId: direct!.id, userId: fixture.userId });
  const [checklistRow] = await db.insert(cardChecklists).values({ cardId: checklist!.id, title: "Tasks", position: "1000.0000000000" }).returning();
  await db.insert(cardChecklistItems).values({ checklistId: checklistRow!.id, text: "Owned", position: "1000.0000000000", assigneeId: fixture.userId, completedAt: new Date() });

  await runWithRequestContext("request-restricted-cards", async () => {
    assert.equal((await assertCardAccess(claims, direct!.id, "editor")).assignedItemsOnly, true);
    await assertCardAccess(claims, checklist!.id, "editor");
    await assertForbidden(assertCardAccess(claims, hidden!.id));
  });
});

void test("assertBoardAccess enforces the board_member role rank", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({
    id: fixture.boardId,
    workspaceId: fixture.workspaceId,
    name: "Project board",
    position: "1000.0000000000",
  });
  await db.insert(workspaceMembers).values({
    workspaceId: fixture.workspaceId,
    userId: fixture.userId,
    role: "admin",
  });
  // The effective role comes from the board_member row, independent of the workspace role.
  await db.insert(boardMembers).values({
    boardId: fixture.boardId,
    userId: fixture.userId,
    role: "observer",
  });

  await runWithRequestContext("request-board-observer", async () => {
    const ctx = await assertBoardAccess(claims, fixture.boardId);
    assert.equal(ctx.role, "observer");
    // Observer can read but not act as editor.
    await assertForbidden(assertBoardAccess(claims, fixture.boardId, "editor"));
  });
});

void test("assertBoardAccess grants an org admin implicit access without a board_member row", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({
    id: fixture.boardId,
    workspaceId: fixture.workspaceId,
    name: "Project board",
    position: "1000.0000000000",
  });
  await db.update(clientMembers).set({ clientRole: "admin" }).where(and(eq(clientMembers.clientId, fixture.clientId), eq(clientMembers.userId, fixture.userId)));
  const orgAdminClaims = { ...claims, role: "admin" as const };

  await runWithRequestContext("request-board-org-admin", async () => {
    // Org admins short-circuit to full board access, surfaced as an `editor` role.
    const ctx = await assertBoardAccess(orgAdminClaims, fixture.boardId, "editor");
    assert.equal(ctx.role, "editor");
    assert.equal(ctx.workspaceId, fixture.workspaceId);
  });
});

async function seedCrossTenantFixture() {
  // Org A owns the workspace + boards.
  await seedAccessFixture();
  await db.insert(boards).values([
    {
      id: fixture.boardId,
      workspaceId: fixture.workspaceId,
      name: "Project board",
      position: "1000.0000000000",
    },
    {
      id: fixture.visibleBoardId,
      workspaceId: fixture.workspaceId,
      name: "Workspace board",
      position: "2000.0000000000",
    },
  ]);
  // Org B is a different tenant whose user has no membership in org A.
  await db.insert(clients).values({ id: otherOrg.clientId, name: "Globex" });
  await insertTestUsers(db, {
    id: otherOrg.userId,
    clientId: otherOrg.clientId,
    email: "intruder@example.com",
    passwordHash: "hash",
    displayName: "Intruder",
  });
}

void test("assertWorkspaceAccess denies a user from another org", async () => {
  await seedCrossTenantFixture();
  await runWithRequestContext("request-cross-workspace", async () => {
    await assertForbidden(assertWorkspaceAccess(otherOrgClaims, fixture.workspaceId));
  });
});

void test("assertBoardAccess denies a user from another org on a workspace-visible board", async () => {
  await seedCrossTenantFixture();
  await runWithRequestContext("request-cross-board-visible", async () => {
    await assertForbidden(assertBoardAccess(otherOrgClaims, fixture.visibleBoardId));
  });
});

void test("assertBoardAccess denies a user from another org without board guest access", async () => {
  await seedCrossTenantFixture();
  await runWithRequestContext("request-cross-board-private", async () => {
    await assertForbidden(assertBoardAccess(otherOrgClaims, fixture.boardId));
  });
});

void test("an org admin cannot reach another org's workspace or board", async () => {
  await seedCrossTenantFixture();
  // Even an org-level admin is scoped to their own client; the admin bypass requires same cid.
  const otherOrgAdmin = { ...otherOrgClaims, role: "admin" as const };
  await runWithRequestContext("request-cross-admin", async () => {
    await assertForbidden(assertWorkspaceAccess(otherOrgAdmin, fixture.workspaceId));
    await assertForbidden(assertBoardAccess(otherOrgAdmin, fixture.visibleBoardId));
  });
});

void test("a personal key inherits the owner's board and workspace-admin permissions", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  await db.insert(workspaceMembers).values({ workspaceId: fixture.workspaceId, userId: fixture.userId, role: "admin" });
  // Owner is an editor on this board. The personal key should get editor content access...
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: fixture.userId, role: "editor" });

  await runWithRequestContext("request-personal-editor", async () => {
    const ctx = await assertBoardAccess(personalKeyClaims, fixture.boardId, "editor");
    assert.equal(ctx.role, "editor");
    assert.equal(ctx.isWorkspaceAdmin, true);
    await assertBoardManageAccess(personalKeyClaims, fixture.boardId);
  });
});

void test("a write-capable personal OAuth credential is observer-blocked where the user is only an observer", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  await db.insert(workspaceMembers).values({ workspaceId: fixture.workspaceId, userId: fixture.userId, role: "member" });
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: fixture.userId, role: "observer" });

  const oauthWriteClaims = { ...personalKeyClaims, apiKeyScope: "write" as const };
  await runWithRequestContext("request-personal-observer", async () => {
    const ctx = await assertBoardAccess(oauthWriteClaims, fixture.boardId);
    assert.equal(ctx.role, "observer");
    // A write-capable OAuth credential does not bypass the represented user's observer role.
    await assertForbidden(assertBoardAccess(oauthWriteClaims, fixture.boardId, "editor"));
  });
});

void test("a read-scoped personal key can read but cannot write or administer", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  await db.insert(workspaceMembers).values({ workspaceId: fixture.workspaceId, userId: fixture.userId, role: "admin" });
  // Owner is an editor on this board; a read-scoped key must not borrow that for mutations.
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: fixture.userId, role: "editor" });
  const readOnlyPersonalKey = { ...personalKeyClaims, apiKeyScope: "read" as const };

  await runWithRequestContext("request-personal-readonly", async () => {
    // Reads still resolve through the owner's live access.
    const ctx = await assertBoardAccess(readOnlyPersonalKey, fixture.boardId);
    assert.equal(ctx.role, "editor");
    const ws = await assertWorkspaceAccess(readOnlyPersonalKey, fixture.workspaceId);
    assert.equal(ws.role, "admin");
    // Board-editor, board-management, and workspace-admin paths are all downgraded.
    await assertForbidden(assertBoardAccess(readOnlyPersonalKey, fixture.boardId, "editor"));
    await assertForbidden(assertBoardManageAccess(readOnlyPersonalKey, fixture.boardId));
    await assertForbidden(assertWorkspaceAccess(readOnlyPersonalKey, fixture.workspaceId, "admin"));
  });
});

void test("a read-scoped personal key is capped below its owner's org-admin authority", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  // Owner is an org admin; the read-scoped key must not inherit that authority for writes.
  await db.update(clientMembers).set({ clientRole: "admin" }).where(and(eq(clientMembers.clientId, fixture.clientId), eq(clientMembers.userId, fixture.userId)));
  const orgAdminReadOnlyKey = { ...personalKeyClaims, role: "admin" as const, apiKeyScope: "read" as const };
  const orgAdminWriteKey = { ...personalKeyClaims, role: "admin" as const, apiKeyScope: "write" as const };

  await runWithRequestContext("request-personal-readonly-org-admin", async () => {
    // Reads still reach every org board with the owner's content role.
    const ctx = await assertBoardAccess(orgAdminReadOnlyKey, fixture.boardId);
    assert.equal(ctx.role, "editor");
    // But the credential is capped: no board-management, no org-above-member mutations.
    assert.equal(ctx.isWorkspaceAdmin, false);
    await assertForbidden(assertBoardAccess(orgAdminReadOnlyKey, fixture.boardId, "editor"));
    await assertForbidden(assertWorkspaceAccess(orgAdminReadOnlyKey, fixture.workspaceId, "admin"));
    await assertForbidden(Promise.resolve().then(() => assertOrgRole(orgAdminReadOnlyKey, "admin")));
    // A write-scoped key for the same org-admin owner keeps the full authority.
    const writeCtx = await assertBoardAccess(orgAdminWriteKey, fixture.boardId, "editor");
    assert.equal(writeCtx.isWorkspaceAdmin, true);
    assertOrgRole(orgAdminWriteKey, "admin");
  });
});

void test("a personal key from an org admin inherits organisation-wide workspace-admin power", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  // Owner is an org admin with no board_member row: they can still reach every org board for content.
  await db.update(clientMembers).set({ clientRole: "admin" }).where(and(eq(clientMembers.clientId, fixture.clientId), eq(clientMembers.userId, fixture.userId)));
  const orgAdminPersonalKey = { ...personalKeyClaims, role: "admin" as const };

  await runWithRequestContext("request-personal-org-admin", async () => {
    const boardCtx = await assertBoardAccess(orgAdminPersonalKey, fixture.boardId, "editor");
    assert.equal(boardCtx.role, "editor");
    assert.equal(boardCtx.isWorkspaceAdmin, true);
    const wsCtx = await assertWorkspaceAccess(orgAdminPersonalKey, fixture.workspaceId);
    assert.equal(wsCtx.role, "admin");
    await assertWorkspaceAccess(orgAdminPersonalKey, fixture.workspaceId, "admin");
  });
});

void test("a personal key reaches a cross-org guest board via board membership", async () => {
  await seedCrossTenantFixture();
  // Org B's user is a guest editor on Org A's board. Their personal key must reach it, cross-org.
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: otherOrg.userId, role: "editor" });
  const guestPersonalKey = { ...otherOrgClaims, authKind: "apiKey" as const, apiKeyKind: "personal" as const, apiKeyId: "00000000-0000-0000-0000-0000000000fe" };

  await runWithRequestContext("request-personal-guest", async () => {
    const ctx = await assertBoardAccess(guestPersonalKey, fixture.boardId, "editor");
    assert.equal(ctx.role, "editor");
    // A cross-org guest has no workspace membership, so no workspace-admin power.
    assert.equal(ctx.isWorkspaceAdmin, false);
  });
});

void test("a personal key cannot reach a board the owner has no access to", async () => {
  await seedCrossTenantFixture();
  const intruderPersonalKey = { ...otherOrgClaims, authKind: "apiKey" as const, apiKeyKind: "personal" as const, apiKeyId: "00000000-0000-0000-0000-0000000000fd" };
  await runWithRequestContext("request-personal-intruder", async () => {
    await assertForbidden(assertBoardAccess(intruderPersonalKey, fixture.boardId));
  });
});

// A second workspace (and board) in org A, for checks that a workspace key stays inside its pin.
const secondWorkspace = {
  workspaceId: "00000000-0000-0000-0000-000000000113",
  boardId: "00000000-0000-0000-0000-000000000114",
};

// A workspace key acts with its scope's role, never its creator's. Seeded so the creator is a
// workspace admin and board editor in BOTH workspaces: any check that fell back to the creator's own
// grants would succeed, so a denial below can only come from the key's pin or scope.
async function seedWorkspaceKeyFixture() {
  await seedAccessFixture();
  await db.insert(workspaces).values({ id: secondWorkspace.workspaceId, clientId: fixture.clientId, name: "Second" });
  await db.insert(boards).values([
    { id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Pinned board", position: "1000.0000000000" },
    { id: secondWorkspace.boardId, workspaceId: secondWorkspace.workspaceId, name: "Other board", position: "1000.0000000000" },
  ]);
  await db.insert(workspaceMembers).values([
    { workspaceId: fixture.workspaceId, userId: fixture.userId, role: "admin" },
    { workspaceId: secondWorkspace.workspaceId, userId: fixture.userId, role: "admin" },
  ]);
  await db.insert(boardMembers).values([
    { boardId: fixture.boardId, userId: fixture.userId, role: "editor" },
    { boardId: secondWorkspace.boardId, userId: fixture.userId, role: "editor" },
  ]);
}

function workspaceKey(scope: "read" | "write" | "admin", overrides: { role?: "member" | "admin" | "owner" } = {}) {
  return {
    ...claims,
    ...overrides,
    authKind: "apiKey" as const,
    apiKeyKind: "workspace" as const,
    apiKeyWorkspaceId: fixture.workspaceId,
    apiKeyScope: scope,
    apiKeyId: "00000000-0000-0000-0000-0000000000fc",
  };
}

void test("a workspace key cannot reach another workspace its creator can", async () => {
  await seedWorkspaceKeyFixture();
  const key = workspaceKey("admin");
  await runWithRequestContext("request-workspace-key-pin", async () => {
    const board = await assertBoardAccess(key, fixture.boardId, "editor");
    assert.equal(board.source, "workspace", "workspace keys resolve through their pin, not the creator's board row");
    await assertWorkspaceAccess(key, fixture.workspaceId, "admin");

    await assertForbidden(assertWorkspaceAccess(key, secondWorkspace.workspaceId));
    await assertForbidden(assertBoardAccess(key, secondWorkspace.boardId));
  });
});

void test("a workspace key acts with its scope's role, not its creator's", async () => {
  await seedWorkspaceKeyFixture();
  await runWithRequestContext("request-workspace-key-scope", async () => {
    const read = workspaceKey("read");
    assert.equal((await assertBoardAccess(read, fixture.boardId)).role, "observer");
    await assertStatus(assertBoardAccess(read, fixture.boardId, "editor"), 403);
    assert.equal((await assertWorkspaceAccess(read, fixture.workspaceId)).role, "member");

    // Write edits content but is not workspace admin, though its creator is.
    const write = workspaceKey("write");
    const writeCtx = await assertBoardAccess(write, fixture.boardId, "editor");
    assert.equal(writeCtx.role, "editor");
    assert.equal(writeCtx.isWorkspaceAdmin, false);
    await assertForbidden(assertBoardManageAccess(write, fixture.boardId));
    await assertForbidden(assertWorkspaceAccess(write, fixture.workspaceId, "admin"));

    const admin = workspaceKey("admin");
    assert.equal((await assertBoardAccess(admin, fixture.boardId)).isWorkspaceAdmin, true);
    await assertBoardManageAccess(admin, fixture.boardId);
  });
});

void test("a workspace key stops working when its creator leaves the workspace", async () => {
  await seedWorkspaceKeyFixture();
  await db.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, fixture.workspaceId), eq(workspaceMembers.userId, fixture.userId)));
  const key = workspaceKey("admin");
  await runWithRequestContext("request-workspace-key-orphan", async () => {
    await assertForbidden(assertWorkspaceAccess(key, fixture.workspaceId));
    await assertForbidden(assertBoardAccess(key, fixture.boardId));
  });
});

void test("a workspace key never borrows its creator's organisation authority", async () => {
  await seedWorkspaceKeyFixture();
  const ownerKey = workspaceKey("admin", { role: "owner" });
  assert.equal(isOrgAdmin(ownerKey), false);
  assert.throws(() => assertOrgRole(ownerKey, "member"), (err: unknown) => err instanceof AppError && err.statusCode === 403);

  // The same role on an interactive session or a personal key does carry organisation authority.
  assert.equal(isOrgAdmin({ ...claims, role: "owner" }), true);
  assert.equal(isOrgAdmin({ ...claims, role: "admin" }), true);
  assert.equal(isOrgAdmin({ ...claims, role: "member" }), false);
  assert.equal(isOrgAdmin({ ...personalKeyClaims, role: "admin" }), true);
  assert.equal(orgRoleRanksAdmin("owner"), true);
  assert.equal(orgRoleRanksAdmin("admin"), true);
  assert.equal(orgRoleRanksAdmin("member"), false);
});

void test("a workspace key from another active organisation is refused, not offered an organisation switch", async () => {
  await seedWorkspaceKeyFixture();
  // The key's creator belongs to org A too, but the key was issued in org B. Interactive users get
  // 409 WRONG_ORG so the app can switch; an unattended key must simply be refused.
  await db.insert(clients).values({ id: otherOrg.clientId, name: "Globex" });
  const foreignKey = { ...workspaceKey("admin"), cid: otherOrg.clientId };
  await runWithRequestContext("request-workspace-key-wrong-org", async () => {
    await assertStatus(assertBoardAccess(foreignKey, fixture.boardId), 403);
    await assertStatus(assertBoardAccess({ ...claims, cid: otherOrg.clientId }, fixture.boardId), 409);
  });
});

void test("hosted workspace keys work only while their organisation is on a paid plan", async () => {
  await seedWorkspaceKeyFixture();
  // An organisation MCP policy caps personal agent credentials only; it must not touch admin-issued
  // workspace keys, so a read-only policy here still lets the write key edit.
  await db.update(clients).set({ mcpPolicy: "read" }).where(eq(clients.id, fixture.clientId));
  const key = workspaceKey("write");
  const previous = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  try {
    await runWithRequestContext("request-workspace-key-unpaid", async () => {
      await assertForbidden(assertBoardAccess(key, fixture.boardId));
      // A personal key acts as its owner and keeps working on a Free organisation.
      await assertBoardAccess(personalKeyClaims, fixture.boardId);
    });
    await db.update(clients).set({ billingStatus: "active", plan: "paid" }).where(eq(clients.id, fixture.clientId));
    await runWithRequestContext("request-workspace-key-paid", async () => {
      assert.equal((await assertBoardAccess(workspaceKey("write"), fixture.boardId, "editor")).role, "editor");
    });
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previous;
  }
});

void test("a suspended or deleted organisation denies even its owners", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  await db.update(clientMembers).set({ clientRole: "owner" }).where(and(eq(clientMembers.clientId, fixture.clientId), eq(clientMembers.userId, fixture.userId)));
  const owner = { ...claims, role: "owner" as const };

  for (const inactive of [{ suspendedAt: new Date(), deletedAt: null }, { suspendedAt: null, deletedAt: new Date() }]) {
    await db.update(clients).set(inactive).where(eq(clients.id, fixture.clientId));
    await runWithRequestContext(`request-org-${inactive.suspendedAt ? "suspended" : "deleted"}`, async () => {
      await assertForbidden(assertWorkspaceAccess(owner, fixture.workspaceId));
      await assertForbidden(assertBoardAccess(owner, fixture.boardId));
    });
  }
});

void test("organisation owners administer every workspace without a workspace membership", async () => {
  await seedAccessFixture();
  await db.update(clientMembers).set({ clientRole: "owner" }).where(and(eq(clientMembers.clientId, fixture.clientId), eq(clientMembers.userId, fixture.userId)));
  await runWithRequestContext("request-org-owner-workspace", async () => {
    const ctx = await assertWorkspaceAccess({ ...claims, role: "owner" }, fixture.workspaceId, "admin");
    assert.equal(ctx.role, "admin");
    // A plain member with no workspace row is refused.
    await db.update(clientMembers).set({ clientRole: "member" }).where(and(eq(clientMembers.clientId, fixture.clientId), eq(clientMembers.userId, fixture.userId)));
    await assertForbidden(assertWorkspaceAccess(claims, fixture.workspaceId));
  });
});

void test("a same-organisation board member outside the workspace cannot reach workspace routes", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  await db.insert(boardMembers).values({ boardId: fixture.boardId, userId: fixture.userId, role: "editor" });
  await runWithRequestContext("request-board-only-member", async () => {
    const ctx = await assertBoardAccess(claims, fixture.boardId, "editor");
    assert.equal(ctx.canAccessWorkspace, false);
    assert.equal(ctx.isWorkspaceAdmin, false);
  });
});

void test("missing workspaces, boards and cards are 404s", async () => {
  await seedAccessFixture();
  const missing = "00000000-0000-0000-0000-0000000009ff";
  await runWithRequestContext("request-missing", async () => {
    await assertStatus(assertWorkspaceAccess(claims, missing), 404);
    await assertStatus(assertBoardAccess(claims, missing), 404);
    await assertStatus(assertCardAccess(claims, missing), 404);
  });
});

void test("batch card checks hold restricted members to their assigned cards", async () => {
  await seedAccessFixture();
  await db.insert(boards).values({ id: fixture.boardId, workspaceId: fixture.workspaceId, name: "Project board", position: "1000.0000000000" });
  const [list] = await db.insert(lists).values({ workspaceId: fixture.workspaceId, name: "Todo", position: "1000.0000000000" }).returning();
  const [mine, hidden] = await db.insert(cards).values([
    { boardId: fixture.boardId, listId: list!.id, title: "Mine", position: "1000.0000000000", createdById: fixture.userId },
    { boardId: fixture.boardId, listId: list!.id, title: "Hidden", position: "2000.0000000000", createdById: fixture.userId },
  ]).returning();
  await db.insert(cardAssignees).values({ cardId: mine!.id, userId: fixture.userId });
  const restricted = { assignedItemsOnly: true };

  await assertBatchCardVisibility(claims, restricted, []);
  // Duplicates count once: [mine, mine] is one visible card, not one of two.
  await assertBatchCardVisibility(claims, restricted, [mine!.id, mine!.id]);
  await assertForbidden(assertBatchCardVisibility(claims, restricted, [mine!.id, hidden!.id]));
  // Unrestricted members see every card on the board.
  await assertBatchCardVisibility(claims, { assignedItemsOnly: false }, [mine!.id, hidden!.id]);
});

void test("an organisation that turned agents off blocks personal credentials everywhere they act", async () => {
  const off = { ...personalKeyClaims, role: "admin" as const, apiKeyScope: "write" as const, mcpPolicy: "off" as const };
  assert.equal(isOrgAdmin(off), false);
  assert.throws(() => assertWriteCapableCredential(off), (err: unknown) => err instanceof AppError && err.statusCode === 403);
  assert.throws(() => assertOrgRole(off, "member"), (err: unknown) => err instanceof AppError && err.statusCode === 403);
  // A read-scoped personal key may still do member-level organisation reads.
  assertOrgRole({ ...personalKeyClaims, apiKeyScope: "read" as const }, "member");
  // The stored policy only applies in hosted mode; self-hosted operators gate agents by running MCP.
  assert.equal(effectiveMcpPolicy("off"), "write");
});

void test("one identity resolves independent roles and access in two organisations", async () => {
  const [orgA, orgB] = await db.insert(clients).values([{ name: "Organisation A" }, { name: "Organisation B" }]).returning();
  const [user] = await insertTestUsers(db, {
    clientId: orgA!.id,
    clientRole: "admin",
    email: "multi-org-member@example.com",
    passwordHash: "hash",
    displayName: "Multi Org Member",
  }).returning();
  await db.insert(clientMembers).values({ clientId: orgB!.id, userId: user!.id, clientRole: "member" });

  const [workspaceA, workspaceB] = await db.insert(workspaces).values([
    { clientId: orgA!.id, name: "A workspace" },
    { clientId: orgB!.id, name: "B workspace" },
  ]).returning();
  const [boardA, boardB] = await db.insert(boards).values([
    { workspaceId: workspaceA!.id, name: "A board", position: "1000.0000000000" },
    { workspaceId: workspaceB!.id, name: "B board", position: "1000.0000000000" },
  ]).returning();
  await db.insert(workspaceMembers).values({ workspaceId: workspaceB!.id, userId: user!.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: boardB!.id, userId: user!.id, role: "observer" });

  const claimsA = { sub: user!.id, cid: orgA!.id, role: "admin" as const };
  const claimsB = { sub: user!.id, cid: orgB!.id, role: "member" as const };
  assert.equal((await assertWorkspaceAccess(claimsA, workspaceA!.id, "admin")).role, "admin");
  assert.equal((await assertBoardAccess(claimsA, boardA!.id, "editor")).role, "editor");
  assert.equal((await assertWorkspaceAccess(claimsB, workspaceB!.id)).role, "member");
  assert.equal((await assertBoardAccess(claimsB, boardB!.id)).role, "observer");
});
