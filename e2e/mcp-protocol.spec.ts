import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, ProtocolError, StreamableHTTPClientTransport, type JsonSchemaType, type Transport, type VersionNegotiationOptions } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import ports from "./ports.json";
import { expect, test } from "./support/fixtures";
import { cardTile, createWorkspaceApiKey, expectCardTileMounted, openBoard, workspaceSettingsHref, openCard } from "./support/ui";
import { execFileSync } from "node:child_process";

const mcpUrl = `http://localhost:${ports.mcp}/mcp`;
const publicApiOrigin = `http://localhost:${ports.publicApi}`;
// The bundled executable npm ships (built by scripts/test-e2e.sh), not the TypeScript sources.
const cli = path.join(__dirname, "..", "apps", "cli", "dist", "kanera.mjs");

type Era = "modern" | "legacy";
// `pin` makes the client fail loudly unless the server offers 2026-07-28; `legacy` is the plain
// 2025 initialize handshake with no probe, exactly what Claude, Codex and Cursor send today.
const negotiation: Record<Era, VersionNegotiationOptions> = {
  modern: { mode: { pin: "2026-07-28" } },
  legacy: { mode: "legacy" },
};

function httpTransport(apiKey: string): Transport {
  return new StreamableHTTPClientTransport(new URL(mcpUrl), {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${apiKey}`);
      return fetch(input, { ...init, headers });
    },
  });
}

/** `kanera mcp` as an MCP host launches it: an in-process server over stdio, credential from the environment. */
function stdioTransport(apiKey: string, configHome: string): Transport {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  delete env.KANERA_PROFILE;
  delete env.KANERA_MCP_URL;
  env.KANERA_API_KEY = apiKey;
  env.KANERA_PUBLIC_API_URL = publicApiOrigin;
  env.XDG_CONFIG_HOME = configHome;
  return new StdioClientTransport({ command: process.execPath, args: [cli, "mcp"], env, stderr: "pipe" });
}

type Evidence = Record<string, unknown>;

/**
 * The same host-visible surface for every transport and era: discovery, a read, a write, resources,
 * prompts, cancellation and the three error shapes an agent branches on. The write's title is
 * unique per cell so the browser check at the end proves which cells reached the board.
 */
async function exercise(client: Client, cell: string, target: { boardId: string; listId: string; title: string }, evidence: Evidence[]) {
  const record = (step: string, detail: unknown) => evidence.push({ cell, step, detail });
  record("negotiated", { protocolVersion: client.getNegotiatedProtocolVersion(), capabilities: client.getServerCapabilities() });
  expect(client.getServerCapabilities()?.tools, cell).toBeTruthy();

  const tools = await client.listTools();
  const toolNames = tools.tools.map((tool) => tool.name);
  expect(toolNames, cell).toEqual(expect.arrayContaining(["boards.get", "cards.create", "cards.list", "session.get"]));
  // A Draft 7 host must be able to compile the advertised schema and validate real arguments.
  // Both anyOf and type arrays are legal: checking their serialization confuses new nullable
  // fields with a dialect change. Use the official SDK's bundled Draft 7 validator instead.
  const cardsCreate = tools.tools.find((tool) => tool.name === "cards.create")!;
  expect(cardsCreate.inputSchema.$schema, cell).toBe("http://json-schema.org/draft-07/schema#");
  const validateCreate = new AjvJsonSchemaValidator().getValidator(cardsCreate.inputSchema as JsonSchemaType);
  const createArguments = { boardId: target.boardId, listId: target.listId, title: target.title };
  expect(validateCreate(createArguments), cell).toMatchObject({ valid: true });
  const fieldId = randomUUID();
  for (const value of [{ valueNumber: 0 }, { valueNumber: "0.5" }, { valueNumber: null }, { valueCheckbox: false }, { valueCheckbox: null }]) {
    expect(validateCreate({ ...createArguments, customFields: { [fieldId]: value } }), `${cell}: schema accepts ${JSON.stringify(value)}`).toMatchObject({ valid: true });
  }
  for (const invalid of [
    { ...createArguments, boardId: "not-a-uuid" },
    { boardId: target.boardId, title: target.title },
    { ...createArguments, customFields: { [fieldId]: { valueNumber: {} } } },
    { ...createArguments, customFields: { [fieldId]: { valueCheckbox: "false" } } },
  ]) {
    expect(validateCreate(invalid), `${cell}: schema rejects ${JSON.stringify(invalid)}`).toMatchObject({ valid: false });
  }
  record("input-schema", { dialect: cardsCreate.inputSchema.$schema, validArguments: true, invalidArgumentsRejected: true });
  // These operations stay inside a newly-created or private user scope (feedback.report reaches
  // only the Kanera team). Other writes can dispatch the workspace outbox, MCP event callbacks, or
  // previously configured automations.
  const privateWrites = ["workspaces.create", "boards.create_standalone", "cards.create_upload_link", "cards.set_watching", "scratchpad.capture", "scratchpad.update", "feedback.report"];
  const adminReads = ["automations.list", "automations.list_executions"];
  const repeatableWrites = ["automations.delete", "cards.delete_attachment", "cards.set_watching", "checklists.delete_item", "checklists.update", "comments.delete", "comments.set_reaction", "lists.reorder", "priorities.move", "priorities.remove", "separators.delete", "separators.move"];
  for (const tool of tools.tools) {
    expect(tool.annotations?.idempotentHint, `${cell}: ${tool.name} safe repeat guarantee`).toBe(tool.annotations?.readOnlyHint === true || repeatableWrites.includes(tool.name));
    expect(tool.annotations?.openWorldHint, `${cell}: ${tool.name} external delivery boundary`).toBe(
      tool.name === "search.docs" || (tool.annotations?.readOnlyHint === false && !privateWrites.includes(tool.name)),
    );
    const requiresWrite = tool.annotations?.readOnlyHint === false || adminReads.includes(tool.name);
    expect(tool._meta?.securitySchemes, `${cell}: ${tool.name} OAuth scopes`).toEqual([
      { type: "oauth2", scopes: requiresWrite ? ["kanera:read", "kanera:write"] : ["kanera:read"] },
    ]);
    if (tool.annotations?.openWorldHint && tool.annotations.readOnlyHint === false) {
      expect(tool.annotations.destructiveHint, `${cell}: ${tool.name} irreversible deliveries`).toBe(true);
      if (tool.annotations.idempotentHint === false) expect(tool.description, `${cell}: ${tool.name} discloses deliveries`).toContain("webhook");
    }
  }
  for (const name of ["runs.update", "cards.set_reminder", "comments.update", "notes.move", "checklists.move", "separators.update"]) {
    expect(tools.tools.find((tool) => tool.name === name)?.annotations?.idempotentHint, `${cell}: ${name} changes on repeat`).toBe(false);
  }
  // Hosts use these labels to gate irreversible publication and external workflow sends.
  // Check the advertised wire catalog in both eras and transports, not just the registry.
  for (const name of ["comments.add", "automations.create", "automations.update", "automations.set_enabled"]) {
    const tool = tools.tools.find((entry) => entry.name === name)!;
    expect(tool.annotations, `${cell}: ${name}`).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
    expect(tool.description, `${cell}: ${name} discloses fanout`).toContain("webhook");
  }
  expect(cardsCreate.annotations, cell).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  record("safety-annotations", tools.tools.filter((tool) => ["comments.add", "automations.create", "automations.update", "automations.set_enabled"].includes(tool.name)).map((tool) => ({ name: tool.name, annotations: tool.annotations })));
  record("tools/list", { count: toolNames.length });

  const board = await client.callTool({ name: "boards.get", arguments: { boardId: target.boardId } });
  expect(board.isError, cell).not.toBe(true);
  const detail = board.structuredContent as { board: { id: string }; lists: Array<{ id: string }> };
  expect(detail.board.id, cell).toBe(target.boardId);
  expect(detail.lists.some((list) => list.id === target.listId), cell).toBe(true);

  const created = await client.callTool({ name: "cards.create", arguments: createArguments });
  expect(created.isError, cell).not.toBe(true);
  record("cards.create", { id: (created.structuredContent as { id?: string } | undefined)?.id });

  const templates = await client.listResourceTemplates();
  expect(templates.resourceTemplates.map((template) => template.name).sort(), cell).toEqual(["board", "card", "note", "workspace"]);
  const resource = await client.readResource({ uri: `kanera://board/${target.boardId}` });
  const resourceBody = JSON.parse((resource.contents[0] as { text: string }).text) as { board: { id: string }; cards?: unknown };
  expect(resourceBody.board.id, cell).toBe(target.boardId);
  expect(resourceBody.cards, `${cell}: the board resource stays metadata-only`).toBeUndefined();

  const prompts = await client.listPrompts();
  expect(prompts.prompts.map((prompt) => prompt.name).sort(), cell).toEqual(["draft_card_from_notes", "prepare_one_on_one", "prepare_standup_update", "summarize_board_status"]);
  const prompt = await client.getPrompt({ name: "summarize_board_status", arguments: { boardId: target.boardId } });
  expect((prompt.messages[0]!.content as { text: string }).text, cell).toContain(target.boardId);

  // Cancellation: aborting an in-flight request rejects it locally and sends notifications/cancelled;
  // the session must stay usable afterwards.
  const controller = new AbortController();
  const cancelled = client.callTool({ name: "cards.list", arguments: { boardId: target.boardId, listId: target.listId } }, { signal: controller.signal });
  controller.abort(new Error("host cancelled"));
  await expect(cancelled, cell).rejects.toThrow();
  expect((await client.listTools()).tools.length, `${cell}: session survives a cancellation`).toBe(toolNames.length);
  record("cancel", "rejected locally, session reused");

  // Errors an agent must tell apart. Bad arguments come back as a tool result flagged isError (the
  // 2025-06-18+ rule the v2 SDK enforces), an unknown tool is a protocol error, and a domain failure
  // is a tool result carrying the API's problem document.
  const invalid = await client.callTool({ name: "cards.create", arguments: { boardId: target.boardId } });
  expect(invalid.isError, cell).toBe(true);
  expect((invalid.content[0] as { text: string }).text, `${cell}: missing listId names the field`).toMatch(/listId/u);
  const unknown = await client.callTool({ name: "cards.no_such_tool", arguments: {} }).then(() => null, (error: unknown) => error);
  expect(unknown, cell).toBeInstanceOf(ProtocolError);
  expect((unknown as ProtocolError).code, cell).toBe(-32602);
  const missing = await client.callTool({ name: "boards.get", arguments: { boardId: randomUUID() } });
  expect(missing.isError, cell).toBe(true);
  const problem = JSON.parse((missing.content[0] as { text: string }).text) as { error: { status: number; code: string } };
  expect(problem.error.status, cell).toBe(404);
  record("errors", { invalidArguments: (invalid.content[0] as { text: string }).text, unknownTool: (unknown as ProtocolError).code, notFound: problem.error });
}

test("OAuth discovery is public and malformed setup requests are client errors", async ({ request }) => {
  const metadata = await request.get(`${publicApiOrigin}/.well-known/oauth-authorization-server`);
  expect(metadata.status()).toBe(200);
  expect(await metadata.json()).toMatchObject({ registration_endpoint: `${publicApiOrigin}/oauth/register` });

  // These probes run against the separate public API process: its OAuth plugin must inherit the
  // validation handler before registration, otherwise an incomplete setup request becomes a 500.
  const authorization = await request.get(`${publicApiOrigin}/oauth/authorize`);
  expect(authorization.status()).toBe(400);
  expect(await authorization.json()).toMatchObject({ code: "VALIDATION" });
  const registration = await request.post(`${publicApiOrigin}/oauth/register`, { data: {} });
  expect(registration.status()).toBe(400);
  expect(await registration.json()).toMatchObject({ code: "VALIDATION" });
});

test("both protocol eras work over HTTP and stdio: discovery, reads, writes, resources, prompts, cancellation and errors", async ({ testWorkspace, page, signIn, uniqueName }, testInfo) => {
  await signIn(page, "amelia");
  const boardId = testWorkspace.boardId;
  const settings = await workspaceSettingsHref(page, testWorkspace.boardName);
  const apiKey = await createWorkspaceApiKey(page, settings, uniqueName("MCP protocol key"));

  // The board stays open for the whole matrix, so each cell's write must arrive live.
  await openBoard(page, testWorkspace.boardName);
  const probe = new Client({ name: "kanera-e2e-probe", version: "1" }, { versionNegotiation: negotiation.legacy });
  await probe.connect(httpTransport(apiKey));
  const opened = await probe.callTool({ name: "boards.get", arguments: { boardId } });
  const listId = (opened.structuredContent as { lists: Array<{ id: string }> }).lists[0]!.id;
  await probe.close();

  const configHome = mkdtempSync(path.join(tmpdir(), "kanera-mcp-protocol-e2e-"));
  const evidence: Evidence[] = [];
  const titles: Array<[string, string]> = [];
  try {
    for (const transport of ["http", "stdio"] as const) {
      for (const era of ["modern", "legacy"] as const) {
        const cell = `${transport}/${era}`;
        const title = uniqueName(`MCP ${cell} card`);
        titles.push([cell, title]);
        const client = new Client({ name: `kanera-e2e-${cell}`, version: "1" }, { versionNegotiation: negotiation[era] });
        await client.connect(transport === "http" ? httpTransport(apiKey) : stdioTransport(apiKey, configHome));
        try {
          if (era === "modern") expect(client.getNegotiatedProtocolVersion(), cell).toBe("2026-07-28");
          else expect(client.getNegotiatedProtocolVersion(), cell).not.toBe("2026-07-28");
          await exercise(client, cell, { boardId, listId, title }, evidence);
        } finally {
          await client.close();
        }
      }
    }
    for (const [cell, title] of titles) {
      // Mounts the tile first: late cells append past the lane's render window in a full-suite run.
      await expectCardTileMounted(page, title);
      await expect(cardTile(page, title), `${cell} write reached the open board`).toBeVisible();
    }
  } finally {
    // Protocol evidence per cell; the API key never enters the artifact.
    await testInfo.attach("mcp-protocol-matrix.json", { body: JSON.stringify(evidence, null, 2), contentType: "application/json" });
    rmSync(configHome, { recursive: true, force: true });
  }
});

/** Runs `kanera` as a user's shell would: the JSON array is one argv entry, exactly as quoted. */
function runCli(apiKey: string, configHome: string, args: string[]): { ok: boolean; data: unknown } {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  delete env.KANERA_PROFILE;
  delete env.KANERA_MCP_URL;
  env.KANERA_API_KEY = apiKey;
  env.KANERA_PUBLIC_API_URL = `http://localhost:${ports.publicApi}`;
  env.XDG_CONFIG_HOME = configHome;
  return JSON.parse(execFileSync(process.execPath, [cli, ...args, "--json"], { env, encoding: "utf8" })) as { ok: boolean; data: unknown };
}

type Leaf = { id: string; text: string; completed: boolean };
type TreeItem = Leaf & {
  description: string | null;
  assigneeId: string | null;
  dueDateLocalDate: string | null;
  subChecklists: Array<{ id: string; title: string; items: Leaf[] }>;
};
type TreeChecklist = { id: string; title: string; parentItemId: string | null; items: TreeItem[] };
type ToolError = { error: { status: number; code: string; message: string; issues?: Array<{ path: string; message: string }>; candidates?: Array<{ itemId: string }> } };

/**
 * Drives the agent-facing checklist contract end to end: one MCP call builds a nested plan, the
 * open card detail shows it through realtime (no reload), retries with the same idempotency key do
 * not duplicate it, invalid batches name the exact field and write nothing, and selected-item
 * updates, ordering anchors, ambiguity rejection, and audit activity all hold across processes
 * (MCP -> public API -> outbox -> worker -> app Socket.IO -> browser).
 */
test("an agent builds and edits a nested checklist plan through MCP while the card is open", async ({ testWorkspace, page, signIn, uniqueName }, testInfo) => {
  test.setTimeout(120_000);
  const evidence: Array<{ step: string; detail: unknown }> = [];
  const record = (step: string, detail: unknown) => evidence.push({ step, detail });

  await signIn(page, "amelia");
  const boardId = testWorkspace.boardId;
  await page.goto(`${await workspaceSettingsHref(page, testWorkspace.boardName)}/api`);
  await page.locator('input[name="apiKeyName"]').fill(uniqueName("MCP checklist key"));
  await page.locator('select[name="apiKeyScope"]').selectOption("write");
  await page.getByRole("button", { name: "Create API key" }).click();
  const reveal = page.locator(".secret-reveal").filter({ has: page.getByRole("button", { name: "Copy API key" }) });
  await expect(reveal).toBeVisible();
  const apiKey = (await reveal.locator("code").innerText()).trim();

  const client = new Client({ name: "kanera-e2e-checklists", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${apiKey}`);
      return fetch(input, { ...init, headers });
    },
  }));
  const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).not.toBe(true);
    return result.structuredContent as T;
  };
  const callError = async (name: string, args: Record<string, unknown>): Promise<ToolError> => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, `${name} should fail`).toBe(true);
    const text = (result.content[0] as { text: string }).text;
    try {
      return JSON.parse(text) as ToolError;
    } catch {
      // Schema rejections raised by the MCP SDK before the handler runs are plain text.
      return { error: { status: 400, code: "INVALID_PARAMS", message: text } };
    }
  };

  try {
    const board = await call<{ lists: Array<{ id: string }>; members?: Array<{ userId?: string; id?: string; role?: string }> }>("boards.get", { boardId });
    const session = await call<{ userId: string }>("session.get", {});
    const listId = board.lists[0]!.id;
    const assigneeId = session.userId;
    const title = uniqueName("Nested plan card");
    const card = await call<{ id: string }>("cards.create", { boardId, listId, title });

    await openBoard(page, testWorkspace.boardName);
    // Wait for the integration-created tile before opening its detail.
    await expectCardTileMounted(page, title, listId);
    const detail = await openCard(page, title);

    // 1. One call creates the whole tree; ids for every level come back in the result.
    const idempotencyKey = randomUUID();
    const planArgs = {
      cardId: card.id,
      title: "Launch",
      idempotencyKey,
      items: [
        {
          text: "Prepare release",
          description: "Coordinate the release.",
          assigneeId,
          dueDateLocalDate: "2026-12-01",
          subChecklists: [{ title: "Verification", items: [{ text: "Run smoke tests" }, { text: "Confirm rollback procedure" }] }],
        },
        { text: "Announce launch" },
      ],
    };
    const plan = await call<TreeChecklist>("checklists.create", planArgs);
    expect(plan.items.map((item) => item.text)).toEqual(["Prepare release", "Announce launch"]);
    const prepare = plan.items[0]!;
    expect(prepare).toMatchObject({ description: "Coordinate the release.", assigneeId, dueDateLocalDate: "2026-12-01" });
    expect(prepare.subChecklists).toHaveLength(1);
    const verification = prepare.subChecklists[0]!;
    expect(verification.items.map((item) => item.text)).toEqual(["Run smoke tests", "Confirm rollback procedure"]);
    record("checklists.create", plan);

    // 2. A retry with the same key replays the same result instead of creating a second tree.
    const replay = await call<TreeChecklist>("checklists.create", planArgs);
    expect(replay.id).toBe(plan.id);
    expect(replay.items[0]!.subChecklists[0]!.id).toBe(verification.id);
    const afterReplay = await call<{ checklists: TreeChecklist[] }>("checklists.get", { cardId: card.id });
    expect(afterReplay.checklists.filter((checklist) => checklist.title === "Launch")).toHaveLength(1);
    record("retry with same idempotencyKey", { replayedId: replay.id, launchChecklists: afterReplay.checklists.length });

    // The open card detail receives the tree through realtime, in order, without a reload.
    const launch = detail.locator(`[data-checklist-id="${plan.id}"]`);
    await expect(launch.locator(".checklist-title")).toHaveText("Launch");
    await expect(launch.locator(".checklist-item .checklist-item-text")).toHaveText(["Prepare release", "Announce launch"]);
    await expect(detail.locator(".checklist-block")).toHaveCount(1);

    // 3. Invalid batches fail with the exact path and write nothing.
    const nested = await callError("checklists.add_items", {
      cardId: card.id,
      checklistId: plan.id,
      items: [{ text: "Fine" }, { text: "Bad", subChecklists: [{ title: "Leaf rules", items: [{ text: "Leaf", assigneeId }] }] }],
    });
    expect(nested.error.message).toMatch(/items/u);
    expect(nested.error.message).toMatch(/subChecklists/u);
    const notMember = await callError("checklists.add_items", {
      cardId: card.id,
      checklistId: plan.id,
      items: [{ text: "Fine" }, { text: "Owned by a stranger", assigneeId: randomUUID() }],
    });
    expect(notMember.error.issues?.map((issue) => issue.path)).toEqual(["items[1].assigneeId"]);
    const leafRule = await callError("checklists.add_items", { cardId: card.id, checklistId: verification.id, items: [{ text: "Leaf", description: "not allowed" }] });
    expect(leafRule.error.issues?.map((issue) => issue.path)).toEqual(["items[0].description"]);
    const unchanged = await call<{ checklists: TreeChecklist[] }>("checklists.get", { cardId: card.id, checklistId: plan.id });
    expect(unchanged.checklists[0]!.items).toHaveLength(2);
    record("rejected batches", { nested: nested.error, notMember: notMember.error, leafRule: leafRule.error });

    // 4. Batch add at an anchor keeps request order and lands at the top.
    const added = await call<{ items: TreeItem[] }>("checklists.add_items", {
      cardId: card.id,
      checklistTitle: "launch",
      items: [{ text: "Kickoff" }, { text: "Freeze scope", completed: true }],
      anchor: { side: "after", id: null },
      idempotencyKey: randomUUID(),
    });
    expect(added.items.map((item) => item.text)).toEqual(["Kickoff", "Freeze scope"]);
    await expect(launch.locator(".checklist-item .checklist-item-text")).toHaveText(["Kickoff", "Freeze scope", "Prepare release", "Announce launch"]);
    await expect(launch.locator(`[data-checklist-item-id="${added.items[1]!.id}"] .checklist-check`)).toHaveClass(/checked/u);
    record("checklists.add_items at top", added);

    // 5. Selected-item updates: different changes for chosen items, one call, applied atomically.
    const announce = plan.items[1]!;
    const updated = await call<{ items: TreeItem[] }>("checklists.update_items", {
      cardId: card.id,
      updates: [
        { itemId: verification.items[0]!.id, changes: { completed: true } },
        { itemText: "confirm rollback procedure", checklistId: verification.id, changes: { completed: true } },
        { itemId: announce.id, changes: { text: "Announce launch publicly" } },
      ],
    });
    expect(updated.items.map((item) => item.completed)).toEqual([true, true, false]);
    await expect(launch.locator(`[data-checklist-item-id="${announce.id}"] .checklist-item-text`)).toHaveText("Announce launch publicly");
    record("checklists.update_items", updated);

    // The sub-checklist shows both leaves completed in the item's detail drawer.
    await launch.locator(`[data-checklist-item-id="${prepare.id}"] .checklist-item-text`).click();
    const drawer = page.getByRole("dialog", { name: "Checklist item detail: Prepare release" });
    await expect(drawer).toBeVisible();
    const sub = drawer.locator(`[data-checklist-id="${verification.id}"]`);
    await expect(sub.locator(".checklist-title")).toHaveText("Verification");
    await expect(sub.locator(".checklist-item .checklist-item-text")).toHaveText(["Run smoke tests", "Confirm rollback procedure"]);
    await expect(sub.locator(".checklist-item .checklist-check.checked")).toHaveCount(2);
    await testInfo.attach("checklist-item-drawer.png", { body: await page.screenshot(), contentType: "image/png" });
    await drawer.getByRole("button", { name: "Close item detail" }).click();

    // 6. Text targeting never guesses: a duplicate is rejected with candidate ids and no write.
    await call("checklists.add_items", { cardId: card.id, checklistId: plan.id, items: [{ text: "Kickoff" }] });
    const ambiguous = await callError("checklists.update_items", { cardId: card.id, updates: [{ itemText: "kickoff", changes: { completed: true } }] });
    expect(ambiguous.error.code).toBe("AMBIGUOUS_TARGET");
    expect(ambiguous.error.candidates).toHaveLength(2);
    const afterAmbiguous = await call<{ checklists: TreeChecklist[] }>("checklists.get", { cardId: card.id, checklistId: plan.id });
    expect(afterAmbiguous.checklists[0]!.items.filter((item) => item.text === "Kickoff").every((item) => !item.completed)).toBe(true);
    record("ambiguous itemText", ambiguous.error);

    // 7. Audit: every write above left the activity a step-by-step build would.
    const activity = await call<{ items: Array<{ type?: string; data?: { entityId?: string; action?: string; payload?: Record<string, unknown> } }> }>(
      "activity.list",
      { boardId, limit: 100 },
    );
    const actions = activity.items
      .filter((entry) => entry.data?.entityId === card.id && entry.data.action)
      .map((entry) => ({ action: entry.data!.action!, title: entry.data!.payload?.title ?? entry.data!.payload?.text ?? entry.data!.payload?.itemText }));
    const actionNames = actions.map((entry) => entry.action);
    // The Verification sub-checklist was created inside a new item, so its audit row is hidden from
    // the feed: the Launch row announces the whole plan.
    expect(actions.filter((entry) => entry.action === "checklist:created").map((entry) => entry.title)).toEqual(["Launch"]);
    expect(actionNames).toContain("checklistItem:assignee:set");
    expect(actionNames).toContain("checklistItem:dueDate:set");
    // add_items audits each added item: Kickoff and Freeze scope, then the duplicate Kickoff.
    expect(actionNames.filter((action) => action === "checklistItem:created")).toHaveLength(3);
    expect(actionNames).toContain("checklistItem:updated");
    expect(actionNames).toContain("checklist:completed");
    record("activity for card", actions);

    // 8. The CLI is a second transport onto the same tools: a nested plan passed as one JSON-array
    // flag must arrive intact (it used to be wrapped into a nested array and rejected).
    const configHome = mkdtempSync(path.join(tmpdir(), "kanera-cli-checklists-e2e-"));
    try {
      const cliPlan = runCli(apiKey, configHome, [
        "call", "checklists.create", "--cardId", card.id, "--title", "CLI plan",
        "--items", JSON.stringify([{ text: "Draft notes", subChecklists: [{ title: "Review", items: [{ text: "Proofread" }] }] }, { text: "Publish" }]),
      ]);
      expect(cliPlan.ok).toBe(true);
      const cliTree = cliPlan.data as TreeChecklist;
      expect(cliTree.items.map((item) => item.text)).toEqual(["Draft notes", "Publish"]);
      expect(cliTree.items[0]!.subChecklists[0]!.items.map((item) => item.text)).toEqual(["Proofread"]);
      const cliUpdate = runCli(apiKey, configHome, [
        "call", "checklists.update_items", "--cardId", card.id,
        "--updates", JSON.stringify([{ itemId: cliTree.items[1]!.id, changes: { completed: true } }]),
      ]);
      expect((cliUpdate.data as { items: TreeItem[] }).items[0]!.completed).toBe(true);
      const cliBlock = detail.locator(`[data-checklist-id="${cliTree.id}"]`);
      await expect(cliBlock.locator(".checklist-item .checklist-item-text")).toHaveText(["Draft notes", "Publish"]);
      await expect(cliBlock.locator(`[data-checklist-item-id="${cliTree.items[1]!.id}"] .checklist-check`)).toHaveClass(/checked/u);
      record("kanera CLI nested plan", { create: cliTree, update: cliUpdate.data });
    } finally {
      rmSync(configHome, { recursive: true, force: true });
    }
    await expect(detail.locator(".feed")).toContainText("added checklist Launch");
    await testInfo.attach("card-detail.png", { body: await page.screenshot(), contentType: "image/png" });
  } finally {
    await client.close();
    await testInfo.attach("mcp-checklists-evidence.json", { body: JSON.stringify(evidence, null, 2), contentType: "application/json" });
  }
});
