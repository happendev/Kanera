import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { webOrigin, TEST_PASSWORD, users } from "./support/env";
import { expect, test } from "./support/fixtures";
import { boardIdOf, createWorkspaceApiKey, openBoard, workspaceSettingsHref, expectBoardLoaded } from "./support/ui";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Kanera, type Card, type CustomFieldValueInput } from "../packages/sdk/src/index";
import ports from "./ports.json";

// Deployed clients reach the public API through the web origin (nginx /public-api/ -> :3001).
const v1 = "/public-api/api/v1";

type Delivery = { headers: IncomingHttpHeaders; body: string };

/** A local webhook receiver. Outside production, webhook URLs may target localhost (lib/ssrf.ts). */
async function startReceiver(): Promise<{ server: Server; url: string; deliveries: Delivery[] }> {
  const deliveries: Delivery[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      deliveries.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/kanera`, deliveries };
}

/** Reads a one-time secret from the settings page's reveal box, identified by its copy button. */
async function revealedSecret(page: Page, copyLabel: string): Promise<string> {
  const reveal = page.locator(".secret-reveal").filter({ has: page.getByRole("button", { name: copyLabel }) });
  await expect(reveal).toBeVisible();
  return (await reveal.locator("code").innerText()).trim();
}

test("a public API write reaches an open board live and a signed webhook", async ({ page, testWorkspace, signIn, pageAs, apiAs, playwright, uniqueName }) => {
  const title = uniqueName("E2E public API card");
  const receiver = await startReceiver();
  const api = await apiAs("amelia");
  let webhookId: string | undefined;
  try {
    await signIn(page, "amelia");
    const boardId = await boardIdOf(page, testWorkspace.boardName);
    const settingsHref = await workspaceSettingsHref(page, testWorkspace.boardName);

    // Credentials are created the way an integrator would: once, from workspace settings.
    const apiKey = await createWorkspaceApiKey(page, settingsHref, uniqueName("E2E key"), "admin");
    expect(apiKey).toMatch(/^kanera_/);

    await page.locator('input[name="webhookName"]').fill(uniqueName("E2E webhook"));
    await page.locator('input[name="webhookUrl"]').fill(receiver.url);
    const addedWebhook = page.waitForResponse((response) => response.request().method() === "POST"
      && response.url().endsWith(`/api/workspaces/${testWorkspace.id}/webhooks`));
    await page.getByRole("button", { name: "Add webhook" }).click();
    const added = await addedWebhook;
    expect(added.ok(), await added.text()).toBe(true);
    webhookId = (await added.json() as { id: string }).id;
    const webhookSecret = await revealedSecret(page, "Copy webhook secret");
    expect(webhookSecret).toMatch(/^whsec_/);

    const member = await pageAs("marcus");
    await openBoard(member, testWorkspace.boardName);

    // The public API runs as its own process. The web client only sees this write if the durable
    // outbox row is drained by the app API and fanned out to the board room.
    const publicApi = await playwright.request.newContext({
      baseURL: webOrigin,
      extraHTTPHeaders: { authorization: `Bearer ${apiKey}` },
    });
    try {
      const board = await publicApi.get(`${v1}/boards/${boardId}?includeCards=false`);
      expect(board.ok(), await board.text()).toBe(true);
      const { lists } = (await board.json()) as { lists: { id: string; name: string }[] };
      const backlog = lists.find((list) => list.name === "Backlog");
      expect(backlog, "owned workspace has a Backlog list").toBeDefined();

      const created = await publicApi.post(`${v1}/boards/${boardId}/lists/${backlog!.id}/cards`, { data: { title } });
      expect(created.ok(), await created.text()).toBe(true);
      const card = (await created.json()) as { id: string };

      await expect(member.locator("k-list").filter({ hasText: "Backlog" }).locator("k-card").filter({ hasText: title })).toHaveCount(1);

      // Webhook delivery is scheduled by the worker process from the same outbox row.
      await expect.poll(() => receiver.deliveries.find((d) => d.body.includes(card.id) && d.body.includes('"card:created"')), { timeout: 30_000 }).toBeTruthy();
      const delivery = receiver.deliveries.find((d) => d.body.includes(card.id) && d.body.includes('"card:created"'))!;
      const timestamp = String(delivery.headers["x-kanera-timestamp"]);
      const expected = `sha256=${createHmac("sha256", webhookSecret).update(`${timestamp}.${delivery.body}`).digest("hex")}`;
      expect(delivery.headers["x-kanera-signature"]).toBe(expected);
      const event = JSON.parse(delivery.body) as { type: string; boardId?: string; cardId?: string };
      expect(event).toMatchObject({ type: "card:created", boardId, cardId: card.id });

      // Board metadata uses private audience rows, drained by the worker and delivered over
      // Valkey to the app API. Its separate webhook row must survive the batched publication.
      const renamedBoard = uniqueName("E2E renamed board");
      const renamed = await publicApi.patch(`${v1}/boards/${boardId}`, { data: { name: renamedBoard } });
      expect(renamed.ok(), await renamed.text()).toBe(true);
      await expect(member.locator("a.board-link").filter({ hasText: renamedBoard })).toBeVisible();
      await expect.poll(() => receiver.deliveries.some((d) => d.body.includes(renamedBoard)
        && d.body.includes('"board:updated"')), { timeout: 30_000 }).toBe(true);
    } finally {
      await publicApi.dispose();
    }
  } finally {
    try {
      // Stop future deliveries before closing the receiver; otherwise later writes leave retries.
      if (webhookId) {
        const removed = await api.delete(`/api/workspaces/${testWorkspace.id}/webhooks/${webhookId}`);
        expect(removed.status()).toBe(204);
      }
    } finally {
      await new Promise<void>((resolve, reject) => receiver.server.close((error) => error ? reject(error) : resolve()));
    }
  }
});

test("invalid realtime payloads and rejected public writes cause no room or board effects", async ({ apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const keyResponse = await api.post("/api/me/api-keys", { data: { label: uniqueName("socket") } });
  expect(keyResponse.status(), await keyResponse.text()).toBe(201);
  const key = await keyResponse.json() as { id: string; secret: string };
  const login = await (await api.post("/api/auth/login", { data: { email: users.amelia.email, password: TEST_PASSWORD } })).json() as { accessToken: string };
  try {
    execFileSync(process.execPath, ["--input-type=module", "-e", String.raw`
      import assert from "node:assert/strict";
      import { io } from "socket.io-client";
      const socket = io(process.env.TEST_ORIGIN, { auth: { token: process.env.TEST_TOKEN }, transports: ["websocket"], reconnection: false });
      try {
        await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("connect_error", reject); });
        for (const value of [null, {}, [], "undefined", "null", ""]) {
          assert.equal(await socket.timeout(3000).emitWithAck("workspace:join", value), false);
          assert.equal(await socket.timeout(3000).emitWithAck("board:join", value), false);
          socket.emit("workspace:leave", value);
          socket.emit("board:leave", value);
        }
        // Missing callbacks must be harmless even with a syntactically valid resource.
        socket.emit("workspace:join", process.env.TEST_WORKSPACE);
        socket.emit("board:join", process.env.TEST_BOARD);
        assert.equal(await socket.timeout(3000).emitWithAck("workspace:join", process.env.TEST_WORKSPACE), true);
        assert.equal(await socket.timeout(3000).emitWithAck("board:join", process.env.TEST_BOARD), true);
        const events = [];
        socket.on("board:updated", data => events.push(data));
        const endpoint = process.env.TEST_ORIGIN + "/public-api/api/v1/boards/" + process.env.TEST_BOARD;
        const patch = name => fetch(endpoint, { method: "PATCH", headers: { authorization: "Bearer " + process.env.TEST_KEY, "content-type": "application/json" }, body: JSON.stringify({ name }) });
        assert.equal((await patch([])).status, 400);
        await new Promise(resolve => setTimeout(resolve, 750));
        assert.equal(events.length, 0);
        const changed = process.env.TEST_NAME + " valid";
        assert.equal((await patch(changed)).status, 200);
        const deadline = Date.now() + 10000;
        while (!events.some(event => JSON.stringify(event).includes(changed)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
        assert.ok(events.some(event => JSON.stringify(event).includes(changed)), "valid control write must arrive through real outbox/socket");
        assert.equal((await patch(process.env.TEST_NAME)).status, 200);
      } finally { socket.close(); }
    `], {
      cwd: path.join(__dirname, "../apps/api"), encoding: "utf8", timeout: 25_000,
      env: { ...process.env, TEST_ORIGIN: webOrigin, TEST_TOKEN: login.accessToken, TEST_KEY: key.secret, TEST_WORKSPACE: testWorkspace.id, TEST_BOARD: testWorkspace.boardId, TEST_NAME: testWorkspace.boardName },
    });
  } finally {
    await api.patch(`/api/boards/${testWorkspace.boardId}`, { data: { name: testWorkspace.boardName } });
    await api.delete(`/api/me/api-keys/${key.id}`);
  }
});

test("single and bulk creation save fields and external references through SDK, MCP and CLI", async ({ page, signIn, apiAs, testWorkspace, uniqueName }, testInfo) => {
  test.setTimeout(120_000);
  const api = await apiAs("amelia");
  const boardId = testWorkspace.boardId;
  const listId = testWorkspace.lists.get("Backlog")!;
  const fields: Record<string, { id: string; options: { id: string }[] }> = {};
  for (const type of ["text", "number", "checkbox", "date", "url", "select", "user"]) {
    const response = await api.post(`/api/workspaces/${testWorkspace.id}/custom-fields`, {
      data: { name: `Alert ${type}`, type, ...(type === "select" && { options: [{ label: "Critical" }, { label: "Minor" }] }) },
    });
    expect(response.ok(), await response.text()).toBe(true);
    fields[type] = await response.json() as { id: string; options: { id: string }[] };
  }
  const me = await (await api.get("/api/me")).json() as { id: string };
  const customFields: Record<string, CustomFieldValueInput> = {
    [fields.text!.id]: { valueText: "production-alert" },
    [fields.number!.id]: { valueNumber: 0.5 },
    [fields.checkbox!.id]: { valueCheckbox: false },
    [fields.date!.id]: { valueDate: "2026-12-01" },
    [fields.url!.id]: { valueUrl: "https://example.com/alert" },
    [fields.select!.id]: { valueOptionIds: [fields.select!.options[0]!.id] },
    [fields.user!.id]: { valueUserIds: [me.id] },
  };
  const frames: string[] = [];
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => frames.push(String(payload))));
  await signIn(page, "amelia");
  const apiKey = await createWorkspaceApiKey(page, await workspaceSettingsHref(page, testWorkspace.boardName), uniqueName("Rich create key"));
  const sdk = new Kanera({ apiKey, baseUrl: `http://localhost:${ports.publicApi}`, maxRetries: 0 });
  const client = new Client({ name: "kanera-e2e-rich-create", version: "1" });
  const configHome = mkdtempSync(path.join(tmpdir(), "kanera-rich-create-"));
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${ports.mcp}/mcp`), {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${apiKey}`);
      return fetch(input, { ...init, headers });
    },
  }));
  const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as T;
  };
  const cli = (args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, KANERA_API_KEY: apiKey, KANERA_PUBLIC_API_URL: `http://localhost:${ports.publicApi}`, XDG_CONFIG_HOME: configHome };
    delete env.KANERA_PROFILE;
    delete env.KANERA_MCP_URL;
    return JSON.parse(execFileSync(process.execPath, [path.join(__dirname, "../apps/cli/dist/kanera.mjs"), ...args, "--json"], { env, encoding: "utf8" })) as { ok: boolean; data: Card | { cards: Card[] } };
  };
  const ref = (id: string) => ({ provider: "alert-test", type: "issue", id });
  const verify = async (card: Card, referenceId: string, expectedFields = customFields) => {
    const detail = await sdk.cards.get(card.id);
    expect(detail.customFieldValues).toHaveLength(Object.keys(expectedFields).length);
    for (const [fieldId, value] of Object.entries(expectedFields)) {
      expect(detail.customFieldValues.find((row) => row.fieldId === fieldId)).toMatchObject({
        ...value, ...(value.valueNumber !== undefined && { valueNumber: String(value.valueNumber) }),
      });
    }
    const links = await sdk.http.get<Array<{ entityId: string; externalId: string }>>(`/api/v1/workspaces/${testWorkspace.id}/external-links`, {
      query: { provider: "alert-test", externalType: "issue", externalId: referenceId },
    });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ entityId: card.id, externalId: referenceId });
  };
  try {
    await openBoard(page, testWorkspace.boardName);
    await expectBoardLoaded(page, testWorkspace.boardName);
    const title = uniqueName("SDK alert");
    const body = { title, customFields, externalRef: ref("sdk-single") };
    const idempotencyKey = randomUUID();
    const card = await sdk.cards.create(boardId, listId, body, { idempotencyKey });
    await verify(card, "sdk-single");
    expect((await sdk.cards.create(boardId, listId, body, { idempotencyKey })).id).toBe(card.id);
    const tile = page.locator("k-card").filter({ hasText: title });
    await expect(tile).toContainText("production-alert");
    await expect.poll(() => frames.some((frame) => frame.includes("card:customFieldValue:set") && frame.includes(card.id) && frame.includes("production-alert"))).toBe(true);
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath("rich-create-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(tile).toContainText("production-alert");
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath("rich-create-phone.png") });

    const sdkBatch = await sdk.cards.bulk.create(boardId, [{ listId, title: uniqueName("SDK batch"), customFields, externalRef: ref("sdk-bulk") }]);
    await verify(sdkBatch.cards[0]!, "sdk-bulk");
    const mcpCard = await call<Card>("cards.create", { boardId, listId, title: uniqueName("MCP alert"), customFields, externalRef: ref("mcp-single") });
    await verify(mcpCard, "mcp-single");
    const mcpBatch = await call<{ cards: Card[] }>("cards.bulk_create", { boardId, cards: [{ listId, title: uniqueName("MCP batch"), customFields, externalRef: ref("mcp-bulk") }] });
    await verify(mcpBatch.cards[0]!, "mcp-bulk");
    const cliCard = cli(["card", "create", uniqueName("CLI alert"), "--boardId", boardId, "--listId", listId,
      `--customFields.${fields.checkbox!.id}.valueCheckbox`, "false", `--customFields.${fields.number!.id}.valueNumber`, "0.5",
      "--externalRef.provider", "alert-test", "--externalRef.type", "issue", "--externalRef.id", "cli-single"]);
    expect(cliCard.ok).toBe(true);
    await verify(cliCard.data as Card, "cli-single", { [fields.checkbox!.id]: { valueCheckbox: false }, [fields.number!.id]: { valueNumber: 0.5 } });
    const cliBatch = cli(["call", "cards.bulk_create", "--boardId", boardId, "--cards", JSON.stringify([{ listId, title: uniqueName("CLI batch"), customFields, externalRef: ref("cli-bulk") }])]);
    expect(cliBatch.ok).toBe(true);
    await verify((cliBatch.data as { cards: Card[] }).cards[0]!, "cli-bulk");

    // Every invalid second entry must leave the valid first entry and its external identity unwritten.
    const invalidItems = [
      { customFields: { [fields.text!.id]: { valueCheckbox: true } } },
      { externalRef: { provider: "mirror:reserved", type: "card", id: "source" } },
    ];
    for (const [index, invalid] of invalidItems.entries()) {
      const referenceId = `invalid-${index}`;
      await expect(sdk.cards.bulk.create(boardId, [
        { listId, title: "Must not be created", customFields, externalRef: ref(referenceId) },
        { listId, title: "Invalid", ...invalid },
      ])).rejects.toMatchObject({ message: expect.stringContaining("cards[1]") });
      const links = await sdk.http.get<unknown[]>(`/api/v1/workspaces/${testWorkspace.id}/external-links`, { query: { externalId: referenceId } });
      expect(links).toEqual([]);
    }
    await expect(sdk.cards.bulk.create(boardId, [
      { listId, title: "Duplicate one", externalRef: ref("batch-duplicate") },
      { listId, title: "Duplicate two", externalRef: ref("batch-duplicate") },
    ])).rejects.toMatchObject({ status: 409 });
    await expect(sdk.cards.create(boardId, listId, { title: "Conflict", customFields, externalRef: ref("sdk-single") })).rejects.toMatchObject({ status: 409 });
    await verify(card, "sdk-single");
    const board = await api.post(`/api/boards/${boardId}/open`);
    expect(board.ok()).toBe(true);
    const stored = await board.json() as { cards: Card[] };
    expect(stored.cards).toHaveLength(6);
    const activity = await (await api.get(`/api/boards/${boardId}/activity`)).json() as Array<{ type: string; data: { entityId: string; action: string; payload: unknown } }>;
    const created = activity.filter((item) => item.type === "activity" && item.data.entityId === card.id);
    expect(created).toHaveLength(1);
    expect(created[0]!.data).toMatchObject({ action: "created", payload: { customFields, externalRef: ref("sdk-single") } });

    // A field-change rule must see initial values, and its newer value must win on an open board.
    const rule = await api.post(`/api/workspaces/${testWorkspace.id}/automations`, { data: {
      enabled: true, triggerType: "custom_field_value_changed", triggerCustomFieldId: fields.number!.id,
      triggerCustomFieldValue: { kind: "number", number: 0.5 },
      actions: [{ type: "populate_custom_field", config: {
        fieldId: fields.text!.id, onlyIfEmpty: false, value: { kind: "text", text: "triaged-alert" },
      } }],
    } });
    expect(rule.ok(), await rule.text()).toBe(true);
    const automatedTitle = uniqueName("Automated alert");
    const automated = await sdk.cards.create(boardId, listId, { title: automatedTitle, customFields, externalRef: ref("automated") });
    await verify(automated, "automated", { ...customFields, [fields.text!.id]: { valueText: "triaged-alert" } });
    const automatedTile = page.locator("k-card").filter({ hasText: automatedTitle });
    await expect(automatedTile).toContainText("triaged-alert");
    await expect(automatedTile).not.toContainText("production-alert");
    const fieldFrames = frames.filter((frame) => frame.includes("card:customFieldValue:set") && frame.includes(automated.id) && frame.includes(fields.text!.id));
    expect(fieldFrames).toHaveLength(2);
    expect(fieldFrames[0]).toContain("production-alert");
    expect(fieldFrames[1]).toContain("triaged-alert");

  } finally {
    await client.close();
    rmSync(configHome, { recursive: true, force: true });
  }
});
