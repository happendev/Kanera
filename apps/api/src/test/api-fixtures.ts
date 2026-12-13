import type { AuthResponse } from "@kanera/shared/dto";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { lists, oauthClients, oauthGrants, oauthTokens } from "@kanera/shared/schema";
import { asc, eq } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "../db.js";
import { hashOpaqueToken } from "../lib/tokens.js";

/**
 * Integration-test factories for the "sign up, get a workspace, get a board" preamble.
 *
 * Roughly 200 copies of this preamble were written by hand across the `.itest.ts` suites, which
 * made the actual assertions hard to find and meant a change to the signup or workspace-creation
 * contract had to be applied in ~50 files. These helpers assert the same status codes the inline
 * copies did, so a broken contract still fails loudly — just in one place.
 *
 * Deliberately thin: they return plain data, never hold state between tests, and do not wrap the
 * request under test. Only the setup collapses.
 */

/** The password every integration fixture uses; it only has to satisfy the signup policy. */
export const TEST_PASSWORD = "Abc12345";

export type SignupResponse = AuthResponse;

export interface SignedUpOwner extends SignupResponse {
  /** Ready-to-spread request headers: `headers: owner.auth`. */
  auth: { authorization: string };
  refreshCookie: string | undefined;
  email: string;
  orgName: string;
}

/**
 * Create an organisation and return its owner's credentials.
 *
 * Pass explicit `orgName`/`email` when a test asserts on them, or `seed` to derive both — email is
 * globally unique, so two tests sharing one address collide.
 */
export async function signupOwner(
  app: FastifyInstance,
  options: {
    orgName?: string;
    email?: string;
    displayName?: string;
    password?: string;
    seed?: string;
    /** Board-invite signup flow: accepts the invite as part of creating the account. */
    boardInviteToken?: string;
  } = {},
): Promise<SignedUpOwner> {
  const suffix = options.seed ? `-${options.seed}` : "";
  const orgName = options.orgName ?? `Acme${suffix ? ` ${options.seed}` : ""}`;
  const email = options.email ?? `owner${suffix}@example.com`;
  const response = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: {
      orgName,
      email,
      password: options.password ?? TEST_PASSWORD,
      displayName: options.displayName ?? "Owner",
      ...(options.boardInviteToken ? { boardInviteToken: options.boardInviteToken } : {}),
    },
  });
  assert.equal(response.statusCode, 200);
  const { accessToken, user } = response.json<SignupResponse>();
  const refreshCookie = response.cookies.find(cookie => cookie.name === "kanera_rt")?.value;
  return { accessToken, refreshCookie, auth: { authorization: `Bearer ${accessToken}` }, user, email, orgName };
}

export interface SeededWorkspace {
  id: string;
  cardKeyPrefix: string;
  /** The board created for this fixture. */
  boardId: string;
  boardName: string;
  /** The workspace's first default list, in position order. */
  listId: string;
}

/** Create a board in a fresh workspace and select its leftmost seeded list. */
export async function seedWorkspace(
  app: FastifyInstance,
  owner: Pick<SignedUpOwner, "auth">,
  name = "Delivery",
): Promise<SeededWorkspace> {
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name } });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<{ id: string; cardKeyPrefix: string }>();

  const [list] = await db
    .select()
    .from(lists)
    .where(eq(lists.workspaceId, workspace.id))
    .orderBy(asc(lists.position))
    .limit(1);
  assert.ok(list, "workspace should be seeded with at least one list");

  const createdBoard = await app.inject({
    method: "POST", url: `/workspaces/${workspace.id}/boards`, headers: owner.auth, payload: { name: "Roadmap" },
  });
  assert.equal(createdBoard.statusCode, 201, createdBoard.body);
  const board = createdBoard.json<{ id: string; name: string }>();

  return { id: workspace.id, cardKeyPrefix: workspace.cardKeyPrefix, boardId: board.id, boardName: board.name, listId: list.id };
}

/**
 * A public-API bearer for an interactive AI agent grant acting for `user`, as the MCP server would
 * obtain it: an MCP-audience access token bound to a grant, exchanged at /oauth/mcp/delegate. Skips
 * the browser consent flow, which oauth/routes.itest.ts covers.
 */
export async function mintAgentToken(
  publicApi: FastifyInstance,
  user: { id: string; clientId: string },
  agentName = "Claude",
): Promise<{ authorization: string; grantId: string }> {
  const resource = "http://localhost:3002/mcp";
  const clientId = `test_agent_${randomUUID()}`;
  await db.insert(oauthClients).values({ clientId, kind: "public", name: agentName, grantTypes: ["authorization_code"] });
  const [grant] = await db.insert(oauthGrants).values({
    clientId,
    userId: user.id,
    orgClientId: user.clientId,
    scopes: ["kanera:read", "kanera:write"],
    resource,
  }).returning();
  assert.ok(grant);
  const raw = `kanera_mcp_${randomBytes(32).toString("base64url")}`;
  await db.insert(oauthTokens).values({
    kind: "access",
    tokenHash: hashOpaqueToken(raw),
    clientId,
    grantId: grant.id,
    userId: user.id,
    familyId: randomUUID(),
    scopes: ["kanera:read", "kanera:write"],
    resource,
    expiresAt: new Date(Date.now() + 15 * 60_000),
  });
  const delegated = await publicApi.inject({
    method: "POST",
    url: "/oauth/mcp/delegate",
    headers: { "x-kanera-mcp-secret": process.env.MCP_INTERNAL_SECRET! },
    payload: { token: raw, resource },
  });
  assert.equal(delegated.statusCode, 200, delegated.body);
  return { authorization: `Bearer ${delegated.json<{ accessToken: string }>().accessToken}`, grantId: grant.id };
}

export function svgForm(fileName: string): FormData {
  const form = new FormData();
  form.append(
    "file",
    new Blob([
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>',
    ], { type: "image/svg+xml" }),
    fileName,
  );
  return form;
}

export function textForm(fileName: string, body: string): FormData {
  const form = new FormData();
  form.append("file", new Blob([body], { type: "text/plain" }), fileName);
  return form;
}
