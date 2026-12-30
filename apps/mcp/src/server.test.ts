import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { env } from "./env.js";
import { clearCardReferenceCache, createKaneraMcpServer } from "./server.js";
const { DEFAULT_WORKSPACE_TEMPLATE } = await import("@kanera/shared/workspace-templates");

// Card key resolutions are cached per credential across calls; each test stubs its own upstream.
beforeEach(() => clearCardReferenceCache());

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const BOARD_ID = "22222222-2222-4222-8222-222222222222";
const CARD_ID = "33333333-3333-4333-8333-333333333333";
const ORGANISATION_KEY = "0123456789ABCDEF";

type RegisteredTool = {
  handler: (args: unknown) => Promise<CallToolResult>;
};

function fetchInputUrl(input: Parameters<typeof fetch>[0]) {
  if (input instanceof URL) return input.toString();
  if (input instanceof Request) return input.url;
  return input;
}

function toolHandler(name: string, apiKey = "kanera_live_test") {
  const server = createKaneraMcpServer({
    apiKey,
    publicApiUrl: "https://api.example.test",
  });
  const tools = (server as unknown as { _registeredTools: Record<string, RegisteredTool> })._registeredTools;
  const tool = tools[name];
  assert.ok(tool, `expected ${name} to be registered`);
  return tool.handler;
}

function parseToolText(result: CallToolResult) {
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  if (structured && "result" in structured) return structured.result;
  if (structured) {
    const keys = Object.keys(structured);
    if (keys.length === 1 && "items" in structured) return structured.items;
    return structured;
  }
  const item = result.content[0];
  assert.equal(item?.type, "text");
  return JSON.parse(item.text) as unknown;
}

async function withFetchStub<T>(fetchImpl: typeof fetch, callback: () => Promise<T>) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

void test("oversized tool results fail with a bounded corrective error", async () => {
  const previousLimit = env.MCP_TOOL_OUTPUT_MAX_BYTES;
  env.MCP_TOOL_OUTPUT_MAX_BYTES = 16;
  try {
    const result = await withFetchStub(
      async () => new Response(JSON.stringify({ value: "x".repeat(100) }), { status: 200 }),
      () => toolHandler("session.get")({}),
    );
    assert.equal(result.isError, true);
    assert.deepEqual(parseToolText(result), {
      error: {
        status: 413,
        code: "RESPONSE_TOO_LARGE",
        message: "Kanera returned too much data for one MCP response; narrow the query or request a smaller page",
      },
    });
  } finally {
    env.MCP_TOOL_OUTPUT_MAX_BYTES = previousLimit;
  }
});

void test("notes.list rejects ambiguous target before calling the public API", async () => {
  let fetchCalls = 0;
  const result = await withFetchStub(async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify([]), { status: 200 });
  }, () => toolHandler("notes.list")({ workspaceId: WORKSPACE_ID, boardId: BOARD_ID, scope: "team" }));

  assert.equal(fetchCalls, 0);
  assert.equal(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    error: {
      status: 400,
      code: "VALIDATION_ERROR",
      message: "provide exactly one of workspaceId or boardId",
    },
  });
});

void test("directory cursors page results and reject cross-query reuse", async () => {
  const handler = toolHandler("notes.list");
  const result = await withFetchStub(async (input) => {
    const url = new URL(fetchInputUrl(input));
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 25);
    return new Response(JSON.stringify([
      { id: "note-1", content: "large body one" },
      { id: "note-2", content: "large body two" },
    ].slice(offset, offset + limit)), { status: 200 });
  }, async () => {
    const first = parseToolText(await handler({ workspaceId: WORKSPACE_ID, scope: "team", limit: 1 })) as {
      items: Array<Record<string, unknown>>;
      nextCursor: string;
    };
    assert.deepEqual(first.items, [{ id: "note-1" }]);
    const second = parseToolText(await handler({ workspaceId: WORKSPACE_ID, scope: "team", limit: 1, cursor: first.nextCursor }));
    const mismatch = await handler({ boardId: BOARD_ID, scope: "team", limit: 1, cursor: first.nextCursor });
    return { second, mismatch };
  });

  assert.deepEqual(result.second, { items: [{ id: "note-2" }], nextCursor: null });
  assert.equal(result.mismatch.isError, true);
  assert.deepEqual(parseToolText(result.mismatch), {
    error: {
      status: 400,
      code: "VALIDATION_ERROR",
      message: "collection cursor does not match this query",
    },
  });
});

void test("cards.list returns bounded pages from exactly one list", async () => {
  const backlogId = "33333333-3333-4333-8333-333333333333";
  const completedId = "44444444-4444-4444-8444-444444444444";
  let requestedUrl: string | null = null;
  const fetchBoard = async (input: Parameters<typeof fetch>[0]) => {
    requestedUrl = fetchInputUrl(input);
    const url = new URL(requestedUrl);
    const offset = Number(url.searchParams.get("cardOffset") ?? 0);
    const limit = Number(url.searchParams.get("cardLimit") ?? 25);
    const backlogCards = [
      { id: "55555555-5555-4555-8555-555555555555", listId: backlogId, title: "Next" },
      { id: "77777777-7777-4777-8777-777777777777", listId: backlogId, title: "Later" },
    ];
    return new Response(JSON.stringify({
      cards: backlogCards.slice(offset, offset + limit),
      cardPage: { offset, limit, hasMore: offset + limit < backlogCards.length },
      lists: [{ id: backlogId }, { id: completedId }],
    }), { status: 200 });
  };
  const firstResult = await withFetchStub(fetchBoard, () => toolHandler("cards.list")({
    boardId: BOARD_ID,
    listId: backlogId,
    limit: 1,
  }));

  assert.equal(requestedUrl, `https://api.example.test/api/v1/boards/${BOARD_ID}/open?includeCompleted=true&archived=false&listId=${backlogId}&cardLimit=1&cardOffset=0`);
  const firstPage = parseToolText(firstResult) as { cards: unknown[]; nextCursor: string | null };
  assert.deepEqual(firstPage.cards, [
    { id: "55555555-5555-4555-8555-555555555555", listId: backlogId, title: "Next" },
  ]);
  assert.equal(typeof firstPage.nextCursor, "string");

  const secondResult = await withFetchStub(fetchBoard, () => toolHandler("cards.list")({
    boardId: BOARD_ID,
    listId: backlogId,
    cursor: firstPage.nextCursor,
    limit: 1,
  }));
  assert.deepEqual(parseToolText(secondResult), {
    cards: [{ id: "77777777-7777-4777-8777-777777777777", listId: backlogId, title: "Later" }],
    nextCursor: null,
  });
});

void test("standard workspace tools reject a standalone configuration id", async () => {
  const result = await withFetchStub(async () => new Response(JSON.stringify({
    workspace: { id: WORKSPACE_ID, kind: "board", name: "Solo" },
    role: "admin",
  }), { status: 200 }), () => toolHandler("workspaces.get")({ workspaceId: WORKSPACE_ID }));

  assert.equal(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    error: {
      status: 400,
      code: "VALIDATION_ERROR",
      message: "workspaceId must identify a standard workspace; for a standalone board's configuration call workspaces.get with its boardId",
    },
  });
});

void test("workspace discovery never exposes a standalone backing workspace", async () => {
  const result = await withFetchStub(async () => new Response(JSON.stringify([
    { id: WORKSPACE_ID, kind: "standard", name: "Delivery" },
    { id: BOARD_ID, kind: "board", name: "Solo" },
  ]), { status: 200 }), () => toolHandler("workspaces.list")({ limit: 25 }));

  assert.deepEqual(parseToolText(result), {
    items: [{ id: WORKSPACE_ID, kind: "standard", name: "Delivery" }],
    nextCursor: null,
  });
});

void test("card tools resolve a current human key before calling an id-based public API route", async () => {
  const requests: string[] = [];
  const result = await withFetchStub(async (input, init) => {
    const url = new URL(fetchInputUrl(input));
    requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    if (url.pathname === "/api/v1/search") {
      return new Response(JSON.stringify({
        cards: [{ cardId: CARD_ID, cardKey: "DEV-9", organisationKey: ORGANISATION_KEY }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: CARD_ID, key: "DEV-9", title: "Updated" }), { status: 200 });
  }, () => toolHandler("cards.update")({ cardId: "dev-9", changes: { title: "Updated" } }));

  assert.deepEqual(requests, [
    "GET /api/v1/search?q=dev-9&limit=20",
    `PATCH /api/v1/cards/${CARD_ID}`,
  ]);
  assert.deepEqual(parseToolText(result), { id: CARD_ID, key: "DEV-9", title: "Updated" });
});

void test("card tools resolve a historical human key through its accessible organisation", async () => {
  const requests: string[] = [];
  const result = await withFetchStub(async (input, init) => {
    const url = new URL(fetchInputUrl(input));
    requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    if (url.pathname === "/api/v1/search") {
      return new Response(JSON.stringify({
        cards: [{ cardId: CARD_ID, cardKey: "OPS-9", organisationKey: ORGANISATION_KEY }],
      }), { status: 200 });
    }
    if (url.pathname === `/api/v1/organisations/${ORGANISATION_KEY}/cards/by-key/DEV-9`) {
      return new Response(JSON.stringify({ id: CARD_ID, key: "OPS-9" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: CARD_ID, key: "OPS-9", completedAt: "2026-08-01T00:00:00.000Z" }), { status: 200 });
  }, () => toolHandler("cards.set_completion")({ cardId: "DEV-9", completed: true }));

  assert.deepEqual(requests, [
    "GET /api/v1/search?q=DEV-9&limit=20",
    `GET /api/v1/organisations/${ORGANISATION_KEY}/cards/by-key/DEV-9`,
    `PATCH /api/v1/cards/${CARD_ID}/completion`,
  ]);
  assert.equal(result.isError, undefined);
});

void test("a resolved card key is reused across tool calls for the same credential only", async () => {
  const requests: string[] = [];
  await withFetchStub(async (input, init) => {
    const url = new URL(fetchInputUrl(input));
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === "/api/v1/search") {
      return new Response(JSON.stringify({ cards: [{ cardId: CARD_ID, cardKey: "DEV-9", organisationKey: ORGANISATION_KEY }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: CARD_ID, key: "DEV-9" }), { status: 200 });
  }, async () => {
    // Separate tool calls (separate server instances, as the stateless HTTP transport creates).
    await toolHandler("cards.get")({ cardId: "DEV-9" });
    await toolHandler("cards.get")({ cardId: "dev-9" });
    // Another credential must resolve for itself: a cached id is never shared across credentials.
    await toolHandler("cards.get", "kanera_live_other")({ cardId: "DEV-9" });
  });

  assert.deepEqual(requests, [
    "GET /api/v1/search",
    `GET /api/v1/cards/${CARD_ID}/detail`,
    `GET /api/v1/cards/${CARD_ID}/detail`,
    "GET /api/v1/search",
    `GET /api/v1/cards/${CARD_ID}/detail`,
  ]);
});

void test("canonical card URLs disambiguate keys without global search", async () => {
  const requests: string[] = [];
  const result = await withFetchStub(async (input, init) => {
    const url = new URL(fetchInputUrl(input));
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname === `/api/v1/organisations/${ORGANISATION_KEY}/cards/by-key/DEV-9`) {
      return new Response(JSON.stringify({ id: CARD_ID, key: "OPS-9" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: CARD_ID, key: "OPS-9" }), { status: 200 });
  }, () => toolHandler("cards.get")({
    cardId: `https://app.kanera.test/o/${ORGANISATION_KEY.toLowerCase()}/c/dev-9`,
  }));

  assert.deepEqual(requests, [
    `GET /api/v1/organisations/${ORGANISATION_KEY}/cards/by-key/DEV-9`,
    `GET /api/v1/cards/${CARD_ID}/detail`,
  ]);
  assert.equal(result.isError, undefined);
});

void test("plain card keys fail safely when accessible organisations make them ambiguous", async () => {
  const secondOrganisationKey = "FEDCBA9876543210";
  const result = await withFetchStub(async () => new Response(JSON.stringify({
    cards: [
      { cardId: CARD_ID, cardKey: "DEV-9", organisationKey: ORGANISATION_KEY },
      { cardId: "44444444-4444-4444-8444-444444444444", cardKey: "DEV-9", organisationKey: secondOrganisationKey },
    ],
  }), { status: 200 }), () => toolHandler("cards.archive")({ cardId: "DEV-9", archived: true }));

  assert.equal(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    error: {
      status: 400,
      code: "VALIDATION_ERROR",
      message: "card key DEV-9 is ambiguous across accessible organisations; use a canonical Kanera card URL or UUID",
    },
  });
});

void test("bulk card tools preserve input order when repeated human keys resolve to one card", async () => {
  let mutationBody: unknown;
  const result = await withFetchStub(async (input, init) => {
    const url = new URL(fetchInputUrl(input));
    if (url.pathname === "/api/v1/search") {
      return new Response(JSON.stringify({
        cards: [{ cardId: CARD_ID, cardKey: "DEV-9", organisationKey: ORGANISATION_KEY }],
      }), { status: 200 });
    }
    const body = init?.body;
    if (typeof body !== "string") assert.fail("expected JSON request body");
    mutationBody = JSON.parse(body);
    return new Response(JSON.stringify({ updated: 2 }), { status: 200 });
  }, () => toolHandler("cards.bulk_set_completion")({
    boardId: BOARD_ID,
    cardIds: ["DEV-9", "dev-9"],
    completed: true,
  }));

  assert.deepEqual(mutationBody, { cardIds: [CARD_ID, CARD_ID], completed: true });
  assert.deepEqual(parseToolText(result), { updated: 2 });
});

void test("workspaces.create narrows template seed content to the lists the caller kept", async () => {
  let body: Record<string, unknown> | undefined;
  const result = await withFetchStub(async (_input, init) => {
    body = JSON.parse(init?.body as string) as Record<string, unknown>;
    return new Response(JSON.stringify({ id: WORKSPACE_ID, kind: "standard", initialBoard: { id: BOARD_ID } }), { status: 201 });
  }, () => toolHandler("workspaces.create")({
    name: "Delivery",
    templateId: "project-delivery",
    // Drop the template's Review/Blocked/Done lanes: cards and automations that depend on them must vanish.
    lists: [{ name: "Planned" }, { name: "Backlog" }],
  }));

  assert.ok(body);
  assert.equal(body.kind, "standard");
  assert.deepEqual(body.lists, [{ name: "Planned" }, { name: "Backlog" }]);
  // Explicit lists replace the template's, but the untouched template fields and labels remain.
  assert.ok((body.customFields as unknown[]).length > 0);
  assert.ok((body.labels as unknown[]).length > 0);
  const cards = body.cards as Array<{ listName: string }>;
  assert.equal(cards.length, 3, "starter cards survive only for lists that were kept");
  assert.ok(cards.every((card) => ["planned", "backlog"].includes(card.listName.toLowerCase())));
  const automations = body.automations as Array<{ trigger: { type: string; listName?: string }; actions: Array<{ type: string; listName?: string }> }>;
  assert.equal(automations.length, 0, "every template rule depended on a removed lane");
  // Starter cards need a board, so the template's board is supplied when the caller omits one.
  assert.deepEqual(body.initialBoard, { name: "Delivery Plan", icon: "clipboard-check" });
  assert.deepEqual(parseToolText(result), { id: WORKSPACE_ID, kind: "standard", initialBoard: { id: BOARD_ID }, templateId: "project-delivery" });
});

void test("boards.create refuses a standalone backing workspace without writing", async () => {
  const requests: string[] = [];
  const result = await withFetchStub(async (input, init) => {
    requests.push(`${init?.method ?? "GET"} ${fetchInputUrl(input)}`);
    // Localised message on purpose: the tool must branch on `reason`, not on English text.
    return new Response(JSON.stringify({ code: "BAD_REQUEST", message: "独立看板不能包含另一个看板", reason: "standalone_workspace" }), { status: 400 });
  }, () => toolHandler("boards.create")({ workspaceId: WORKSPACE_ID, name: "Second" }));

  assert.deepEqual(requests, [`POST https://api.example.test/api/v1/workspaces/${WORKSPACE_ID}/boards`]);
  assert.equal(result.isError, true);
  const payload = parseToolText(result) as { error: { code: string; message: string } };
  assert.equal(payload.error.code, "VALIDATION_ERROR");
  assert.match(payload.error.message, /omit workspaceId and pass templateId/);
});

void test("boards.create makes a standalone board only when asked, and never mixes the two kinds", async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    // A forgotten workspaceId must not create an organisation-level standalone board.
    [{ name: "Launch" }, /pass workspaceId to add a workspace board, or templateId/],
    [{ workspaceId: WORKSPACE_ID, name: "Launch", templateId: "blank" }, /omit them with workspaceId/],
    [{ workspaceId: WORKSPACE_ID, name: "Launch", seedAutomations: false }, /omit them with workspaceId/],
    [{ templateId: "blank", name: "Launch", description: "Plan" }, /description is only supported with workspaceId/],
  ];
  for (const [args, message] of cases) {
    const requests: string[] = [];
    const result = await withFetchStub(async (input, init) => {
      requests.push(`${init?.method ?? "GET"} ${fetchInputUrl(input)}`);
      return new Response("{}", { status: 200 });
    }, () => toolHandler("boards.create")(args));
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match((parseToolText(result) as { error: { message: string } }).error.message, message);
    assert.deepEqual(requests, [], "refused before any write");
  }

  // Setup fields alone ask for a standalone board seeded from the default template.
  let body: Record<string, unknown> | undefined;
  const result = await withFetchStub(async (_input, init) => {
    body = JSON.parse(init?.body as string) as Record<string, unknown>;
    return new Response(JSON.stringify({ id: WORKSPACE_ID, initialBoard: { id: BOARD_ID } }), { status: 200 });
  }, () => toolHandler("boards.create")({ name: "Solo", lists: [{ name: "Todo" }, { name: "Done" }] }));
  assert.equal(result.isError, undefined);
  assert.equal(body?.kind, "board");
  assert.deepEqual(body?.lists, [{ name: "Todo" }, { name: "Done" }]);
  assert.equal((parseToolText(result) as { templateId: string }).templateId, DEFAULT_WORKSPACE_TEMPLATE.id);
});

void test("a standalone boards.create seeds the template's cards and rules unless told not to", async () => {
  let body: { cards?: unknown[]; automations?: unknown[] } | undefined;
  await withFetchStub(async (_input, init) => {
    body = JSON.parse(init?.body as string) as typeof body;
    return new Response(JSON.stringify({ id: WORKSPACE_ID, initialBoard: { id: BOARD_ID } }), { status: 200 });
  }, () => toolHandler("boards.create")({ name: "Solo", templateId: DEFAULT_WORKSPACE_TEMPLATE.id }));
  assert.equal(body?.cards?.length, DEFAULT_WORKSPACE_TEMPLATE.cards?.length);
  assert.ok(body?.cards?.length, "the default template has starter cards to seed");
  assert.ok(body?.automations?.length, "the default template's rules are seeded");
});

const CUSTOM_TEMPLATE_ID = "55555555-5555-4555-8555-555555555555";

void test("creating from a custom template seeds its saved content, and explicit lists still win", async () => {
  const content = {
    lists: [{ name: "Only list" }],
    customFields: [{ name: "Size", type: "text", showOnCard: true }],
    labels: [{ name: "Bug", color: "red" }],
    checklistTemplates: [],
    cards: [{ title: "First", listName: "Only list" }],
    automations: [],
  };
  for (const [tool, args, expected] of [
    ["boards.create", { name: "Solo", templateId: CUSTOM_TEMPLATE_ID }, { kind: "board", initialBoard: { name: "Solo", icon: "star" }, lists: content.lists, cards: content.cards }],
    // Its starter cards need a board, which takes the template's name.
    ["workspaces.create", { name: "Team", templateId: CUSTOM_TEMPLATE_ID }, { kind: "standard", initialBoard: { name: "Ours", icon: "star" }, lists: content.lists, cards: content.cards }],
    ["boards.create", { name: "Solo", templateId: CUSTOM_TEMPLATE_ID, lists: [{ name: "Mine" }] }, { kind: "board", initialBoard: { name: "Solo", icon: "star" }, lists: [{ name: "Mine" }], cards: [] }],
  ] as const) {
    const requests: string[] = [];
    let body: Record<string, unknown> = {};
    const result = await withFetchStub(async (input, init) => {
      const method = init?.method ?? "GET";
      requests.push(`${method} ${new URL(fetchInputUrl(input)).pathname}`);
      if (method === "GET") return new Response(JSON.stringify({ id: CUSTOM_TEMPLATE_ID, name: "Ours", icon: "star", content }), { status: 200 });
      body = JSON.parse(init?.body as string) as Record<string, unknown>;
      return new Response(JSON.stringify({ id: WORKSPACE_ID, initialBoard: { id: BOARD_ID } }), { status: 200 });
    }, () => toolHandler(tool)(args));
    assert.equal(result.isError, undefined, JSON.stringify(parseToolText(result)));
    assert.deepEqual(requests, [`GET /api/v1/workspace-templates/${CUSTOM_TEMPLATE_ID}`, "POST /api/v1/workspaces"]);
    assert.deepEqual(
      { kind: body.kind, initialBoard: body.initialBoard, lists: body.lists, cards: body.cards },
      expected,
    );
    assert.deepEqual(body.customFields, content.customFields);
    assert.equal((parseToolText(result) as { templateId: string }).templateId, CUSTOM_TEMPLATE_ID);
  }
});

void test("workspaces.list_templates puts custom templates first and falls back to built-in ones for non-admins", async () => {
  const list = async (response: Response) => parseToolText(await withFetchStub(async () => response, () => toolHandler("workspaces.list_templates")({}))) as { items: Array<{ id: string; source: string; lists?: unknown }>; error?: { status: number } };
  const summary = { id: CUSTOM_TEMPLATE_ID, name: "Ours", description: "", icon: "star", listNames: ["Todo"], counts: { lists: 1 }, createdAt: "x", updatedAt: "y" };
  const admin = await list(new Response(JSON.stringify([summary]), { status: 200 }));
  assert.deepEqual(admin.items[0], { id: CUSTOM_TEMPLATE_ID, source: "custom", name: "Ours", description: "", icon: "star", lists: ["Todo"], counts: { lists: 1 } });
  assert.equal(admin.items[1]?.source, "built_in");

  const member = await list(new Response(JSON.stringify({ code: "FORBIDDEN", message: "Admins only" }), { status: 403 }));
  assert.ok(member.items.length > 1 && member.items.every((item) => item.source === "built_in"));
  // Any other failure is reported: hiding it would read as "you have no templates".
  const failed = await list(new Response(JSON.stringify({ code: "BAD_REQUEST", message: "no" }), { status: 400 }));
  assert.equal(failed.error?.status, 400);
});

void test("workspaces.save_template refuses an unclear request before writing", async () => {
  for (const [args, message] of [
    [{ name: "Ours" }, /exactly one of workspaceId/],
    [{ workspaceId: WORKSPACE_ID, boardId: BOARD_ID, name: "Ours" }, /exactly one of workspaceId/],
    [{ workspaceId: WORKSPACE_ID }, /pass name for a new template/],
    [{ workspaceId: WORKSPACE_ID, name: "Ours", replaceTemplateId: CUSTOM_TEMPLATE_ID }, /replaceTemplateId keeps the existing/],
  ] as const) {
    const result = await withFetchStub(async () => { throw new Error("no request expected"); }, () => toolHandler("workspaces.save_template")(args));
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match((parseToolText(result) as { error: { message: string } }).error.message, message);
  }
});

void test("workspaces.save_template previews without saving, saves by default, and replaces in place", async () => {
  const leftOut = [{ kind: "completed_cards", count: 2 }];
  const template = { id: CUSTOM_TEMPLATE_ID, name: "Ours", description: "", icon: "star", listNames: ["Todo"], counts: { lists: 1 }, createdAt: "x", updatedAt: "y" };
  const save = async (args: Record<string, unknown>, response: object) => {
    const requests: { method: string; path: string; body: unknown }[] = [];
    const result = await withFetchStub(async (url, init) => {
      const { pathname, search } = new URL(url instanceof Request ? url.url : url);
      requests.push({ method: init?.method ?? "GET", path: pathname + search, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify(response), { status: 200 });
    }, () => toolHandler("workspaces.save_template")(args));
    return { requests, result: parseToolText(result) };
  };

  const preview = await save({ workspaceId: WORKSPACE_ID, cardsFromBoardId: BOARD_ID, preview: true }, { counts: { lists: 1 }, leftOut });
  assert.deepEqual(preview.requests, [{ method: "GET", path: `/api/v1/workspaces/${WORKSPACE_ID}/template-preview?cardsFromBoardId=${BOARD_ID}`, body: undefined }]);
  assert.deepEqual(preview.result, { saved: false, counts: { lists: 1 }, leftOut });

  const saved = await save({ workspaceId: WORKSPACE_ID, name: "Ours" }, { template, leftOut });
  assert.deepEqual(saved.requests, [{ method: "POST", path: "/api/v1/workspace-templates", body: { workspaceId: WORKSPACE_ID, name: "Ours" } }]);
  assert.deepEqual(saved.result, {
    saved: true,
    template: { id: CUSTOM_TEMPLATE_ID, source: "custom", name: "Ours", description: "", icon: "star", lists: ["Todo"], counts: { lists: 1 } },
    leftOut,
  });

  const replaced = await save({ workspaceId: WORKSPACE_ID, replaceTemplateId: CUSTOM_TEMPLATE_ID }, { template, leftOut });
  assert.deepEqual(replaced.requests, [{ method: "PUT", path: `/api/v1/workspace-templates/${CUSTOM_TEMPLATE_ID}/content`, body: { workspaceId: WORKSPACE_ID } }]);
});

void test("boards.create passes on errors other than a standalone workspace unchanged", async () => {
  const result = await withFetchStub(
    async () => new Response(JSON.stringify({ code: "FORBIDDEN", message: "Workspace admin required" }), { status: 403 }),
    () => toolHandler("boards.create")({ workspaceId: WORKSPACE_ID, name: "Second" }),
  );
  assert.equal(result.isError, true);
  assert.equal((parseToolText(result) as { error: { status: number } }).error.status, 403);
});

void test("merged tools refuse ambiguous or conflicting targets before any request", async () => {
  const NOTE_ID = "44444444-4444-4444-8444-444444444444";
  const CHECKLIST_ID = "55555555-5555-4555-8555-555555555555";
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ["workspaces.get", {}, /exactly one of workspaceId .* or boardId/],
    ["workspaces.get", { workspaceId: WORKSPACE_ID, boardId: BOARD_ID }, /exactly one of workspaceId .* or boardId/],
    ["checklists.update_items", { cardId: CARD_ID }, /exactly one of updates .* or everyItem/],
    ["checklists.update_items", {
      cardId: CARD_ID,
      updates: [{ itemId: CHECKLIST_ID, changes: { completed: true } }],
      everyItem: { checklistId: CHECKLIST_ID, changes: { assigneeId: null } },
    }, /exactly one of updates .* or everyItem/],
    ["notes.update", { noteId: NOTE_ID, changes: { content: "New", appendContent: "More" } }, /content to replace the note or appendContent to add to it, not both/],
  ];
  for (const [tool, args, message] of cases) {
    const requests: string[] = [];
    const result = await withFetchStub(async (input, init) => {
      requests.push(`${init?.method ?? "GET"} ${fetchInputUrl(input)}`);
      return new Response("{}", { status: 200 });
    }, () => toolHandler(tool)(args));
    assert.equal(result.isError, true, `${tool} ${JSON.stringify(args)}`);
    assert.match((parseToolText(result) as { error: { message: string } }).error.message, message);
    assert.deepEqual(requests, [], `${tool} refused before any request`);
  }
});

void test("workspaces.get reads a standalone board's configuration with the board, and refuses a workspace board", async () => {
  const configuration = (kind: string) => async (input: Parameters<typeof fetch>[0]) => fetchInputUrl(input).endsWith(`/boards/${BOARD_ID}`)
    ? new Response(JSON.stringify({ id: BOARD_ID, workspaceId: WORKSPACE_ID, name: "Solo" }), { status: 200 })
    : new Response(JSON.stringify({ workspace: { id: WORKSPACE_ID, kind, name: "Solo" }, lists: [{ id: "l1" }] }), { status: 200 });

  const standalone = await withFetchStub(configuration("board"), () => toolHandler("workspaces.get")({ boardId: BOARD_ID }));
  const read = parseToolText(standalone) as { board?: { id: string }; lists?: unknown[] };
  assert.equal(read.board?.id, BOARD_ID);
  assert.deepEqual(read.lists, [{ id: "l1" }]);

  const workspaceBoard = await withFetchStub(configuration("standard"), () => toolHandler("workspaces.get")({ boardId: BOARD_ID }));
  assert.equal(workspaceBoard.isError, true);
  assert.match((parseToolText(workspaceBoard) as { error: { message: string } }).error.message, /boardId must identify a standalone board/);
});

void test("boards.list_accessible cursors stay with the listing that issued them", async () => {
  const OTHER_WORKSPACE_ID = "66666666-6666-4666-8666-666666666666";
  const twoBoards = async () => new Response(JSON.stringify([{ id: BOARD_ID }, { id: CARD_ID }]), { status: 200 });
  const pageCursor = async (args: Record<string, unknown>) => {
    const page = await withFetchStub(twoBoards, () => toolHandler("boards.list_accessible")({ ...args, limit: 1 }));
    return (parseToolText(page) as { nextCursor: string }).nextCursor;
  };
  // A cursor is an offset into one directory; replaying it against another would skip or repeat boards.
  const refusals: Array<[Record<string, unknown>, Record<string, unknown>]> = [
    [{}, { workspaceId: WORKSPACE_ID }],
    [{ workspaceId: WORKSPACE_ID }, {}],
    [{ workspaceId: WORKSPACE_ID }, { workspaceId: OTHER_WORKSPACE_ID }],
  ];
  for (const [issuedBy, replayedOn] of refusals) {
    const cursor = await pageCursor(issuedBy);
    const replay = await withFetchStub(twoBoards, () => toolHandler("boards.list_accessible")({ ...replayedOn, cursor, limit: 1 }));
    assert.equal(replay.isError, true, `${JSON.stringify(issuedBy)} cursor on ${JSON.stringify(replayedOn)}`);
  }
});

void test("notes.update appendContent keeps the note's leading text and drops only trailing space", async () => {
  const NOTE_ID = "44444444-4444-4444-8444-444444444444";
  let patched: { content?: string } | undefined;
  await withFetchStub(async (_input, init) => {
    if (init?.method === "PATCH") {
      patched = JSON.parse(init.body as string) as typeof patched;
      return new Response("{}", { status: 200 });
    }
    return new Response(JSON.stringify({ id: NOTE_ID, content: "  Indented intro  \n\n", updatedAt: "2026-06-30T00:00:00.000Z" }), { status: 200 });
  }, () => toolHandler("notes.update")({ noteId: NOTE_ID, changes: { appendContent: "Next step" } }));
  assert.equal(patched?.content, "  Indented intro\n\nNext step");
});

void test("workspace directory tools point a standalone board's caller at workspaces.get with its boardId", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [
    ["boards.list_accessible", { workspaceId: WORKSPACE_ID }],
    ["workspaces.list_members", { workspaceId: WORKSPACE_ID }],
  ];
  for (const [tool, args] of calls) {
    const result = await withFetchStub(
      async () => new Response(JSON.stringify({ code: "BAD_REQUEST", message: "workspace must be a standard workspace", reason: "standalone_workspace" }), { status: 400 }),
      () => toolHandler(tool)(args),
    );
    assert.equal(result.isError, true, tool);
    const payload = parseToolText(result) as { error: { code: string; message: string } };
    assert.equal(payload.error.code, "VALIDATION_ERROR", tool);
    assert.match(payload.error.message, /workspaces\.get with its boardId/, tool);
  }
});

void test("cards.dependency_graph walks the focus card's chains and counts blockers that are not on the map", async () => {
  // done → upstream → focus → next → last; upstream also blocks sibling, which is neither side of
  // focus's chain. focus has one more open blocker on a board the caller cannot open.
  const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${String(n).repeat(12)}`;
  const [done, upstream, next, last, sibling, related] = [4, 5, 6, 7, 8, 9].map(id);
  const card = (cardId: string, key: string, extra: Record<string, unknown> = {}) => ({
    id: cardId, key, title: key, url: `https://board.example.test/o/${ORGANISATION_KEY}/c/${key}`, boardId: BOARD_ID, listId: WORKSPACE_ID, inScope: true, ...extra,
  });
  let body: unknown;
  const result = await withFetchStub(async (_input, init) => {
    body = JSON.parse(init?.body as string);
    return new Response(JSON.stringify({
      cards: [
        card(done!, "API-1", { completedAt: "2026-10-01T00:00:00.000Z", inScope: false }),
        card(upstream!, "API-2"),
        card(CARD_ID, "API-3", { blockedByCount: 2, assigneeIds: [WORKSPACE_ID], labelIds: [BOARD_ID], startDateLocalDate: "2026-10-12", dueDateLocalDate: "2026-10-16" }),
        card(next!, "API-4", { blockedByCount: 1 }),
        card(last!, "API-5", { blockedByCount: 1 }),
        card(sibling!, "API-6", { blockedByCount: 1 }),
        card(related!, "API-7"),
      ],
      edges: [
        { id: id(1), sourceCardId: done, targetCardId: upstream, kind: "blocks" },
        { id: id(2), sourceCardId: upstream, targetCardId: CARD_ID, kind: "blocks" },
        { id: id(3), sourceCardId: CARD_ID, targetCardId: next, kind: "blocks" },
        { id: id(4), sourceCardId: next, targetCardId: last, kind: "blocks" },
        { id: id(5), sourceCardId: upstream, targetCardId: sibling, kind: "blocks" },
        { id: id(6), sourceCardId: CARD_ID, targetCardId: related, kind: "relates_to" },
      ],
      boards: [{ id: BOARD_ID, name: "Platform", icon: null, iconColor: null }],
      lists: [{ id: WORKSPACE_ID, name: "Doing" }],
      labels: [{ id: BOARD_ID, name: "Risk", color: null }],
      people: [{ userId: WORKSPACE_ID, displayName: "Priya", avatarUrl: null }],
      truncated: false,
    }), { status: 200 });
  }, () => toolHandler("cards.dependency_graph")({ cardId: CARD_ID }));

  assert.deepEqual(body, { cardIds: [CARD_ID] });
  const output = parseToolText(result) as { focus: Record<string, unknown>; cards: Array<Record<string, unknown>> };
  assert.deepEqual(output.focus, {
    cardId: CARD_ID, onMap: true, blockedBy: [upstream], blocks: [next], upstream: [upstream, done], downstream: [next, last], relatedTo: [related],
  });
  const focus = output.cards.find((entry) => entry.id === CARD_ID)!;
  assert.equal(focus.openBlockerCount, 2);
  assert.equal(focus.offMapBlockerCount, 1, "the private blocker is counted, not shown");
  assert.deepEqual([focus.boardName, focus.listName, focus.labels, focus.assignees], ["Platform", "Doing", ["Risk"], [{ userId: WORKSPACE_ID, displayName: "Priya" }]]);
  assert.deepEqual([focus.startDateLocalDate, focus.dueDateLocalDate], ["2026-10-12", "2026-10-16"]);
  assert.equal(output.cards.find((entry) => entry.id === upstream)!.startDateLocalDate, undefined, "an unset start date is left out");
  // upstream's only blocker is completed, so nothing holds it up and nothing is off the map.
  const upstreamCard = output.cards.find((entry) => entry.id === upstream)!;
  assert.equal(upstreamCard.openBlockerCount, undefined);
  assert.equal(upstreamCard.offMapBlockerCount, undefined);
  assert.equal(output.cards.find((entry) => entry.id === sibling)!.offMapBlockerCount, undefined);
});

void test("cards.set_relations keeps going past a refused card and reports it beside the final relations", async () => {
  const other1 = "44444444-4444-4444-8444-444444444444";
  const other2 = "55555555-5555-4555-8555-555555555555";
  const posted: string[] = [];
  const result = await withFetchStub(async (input, init) => {
    const url = fetchInputUrl(input);
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string) as { targetCardId: string };
      posted.push(body.targetCardId);
      if (body.targetCardId === other1) {
        return new Response(JSON.stringify({ code: "RELATION_CYCLE", message: "would create a cycle" }), { status: 409 });
      }
      return new Response(JSON.stringify({ id: "r1" }), { status: 201 });
    }
    assert.match(url, /\/relations$/u);
    return new Response(JSON.stringify({ relations: [{ id: "r1", direction: "blocks", card: { id: other2 } }] }), { status: 200 });
  }, () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: [other1, other2], remove: false }));

  // The refusal of the first card did not stop the second from being linked.
  assert.deepEqual(posted, [other1, other2]);
  assert.notEqual(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    relations: [{ id: "r1", direction: "blocks", card: { id: other2 } }],
    failed: [{ cardId: other1, status: 409, code: "RELATION_CYCLE", message: "would create a cycle" }],
  });
});

void test("cards.set_relations reports committed adds by id when the final read is rate limited", async () => {
  const other1 = "44444444-4444-4444-8444-444444444444";
  const other2 = "55555555-5555-4555-8555-555555555555";
  const other3 = "66666666-6666-4666-8666-666666666666";
  const result = await withFetchStub(async (input, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string) as { targetCardId: string };
      if (body.targetCardId === other1) return new Response(JSON.stringify({ id: "r1" }), { status: 201 });
      return new Response(JSON.stringify({ code: "RATE_LIMITED", message: "slow down" }), { status: 429 });
    }
    assert.match(fetchInputUrl(input), /\/relations$/u);
    return new Response(JSON.stringify({ code: "RATE_LIMITED", message: "slow down" }), { status: 429 });
  }, () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: [other1, other2, other3], remove: false }));

  // The first add is committed; the 429 stopped the batch and then failed the read too. Neither
  // may hide what was linked.
  assert.notEqual(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    addedCardIds: [other1],
    failed: [{ cardId: other2, status: 429, code: "RATE_LIMITED", message: "slow down" }],
    notAttemptedCardIds: [other3],
    relationsUnavailable: { status: 429, code: "RATE_LIMITED", message: "slow down" },
  });
});

// These exercise transport failures between independently committed removals. E2E cannot reliably
// arrange a rate-limit boundary or a concurrent deletion between requests without timing races.
void test("cards.set_relations reports removals committed before a batch rate limit", async () => {
  const otherIds = ["44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555", "66666666-6666-4666-8666-666666666666"];
  const relations = otherIds.map((id, index) => ({ id: `r${index}`, direction: "blocks", card: { id } }));
  const deleted: string[] = [];
  let reads = 0;
  const result = await withFetchStub(async (input, init) => {
    if (init?.method === "DELETE") {
      deleted.push(fetchInputUrl(input));
      if (deleted.length === 1) return new Response(null, { status: 204 });
    } else if (reads++ === 0) {
      return new Response(JSON.stringify({ relations, hiddenBlockerCount: 0 }), { status: 200 });
    }
    return new Response(JSON.stringify({ code: "RATE_LIMITED", message: "slow down" }), { status: 429 });
  }, () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: otherIds, remove: true }));

  assert.equal(deleted.length, 2, "the rate limit stops the remaining removals");
  assert.notEqual(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    removedCardIds: [otherIds[0]],
    failed: [{ cardId: otherIds[1], status: 429, code: "RATE_LIMITED", message: "slow down" }],
    notAttemptedCardIds: [otherIds[2]],
    relationsUnavailable: { status: 429, code: "RATE_LIMITED", message: "slow down" },
  });
});

void test("cards.set_relations preserves removals when the final response body is interrupted", async () => {
  const other = "44444444-4444-4444-8444-444444444444";
  let reads = 0;
  const result = await withFetchStub(async (_input, init) => {
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (reads++ === 0) return new Response(JSON.stringify({ relations: [{ id: "r1", direction: "blocks", card: { id: other } }], hiddenBlockerCount: 0 }), { status: 200 });
    return new Response(new ReadableStream({ pull(stream) { stream.error(new TypeError("socket terminated")); } }), { status: 200 });
  }, () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: [other], remove: true }));

  assert.notEqual(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    removedCardIds: [other],
    relationsUnavailable: { status: 503, code: "UPSTREAM_UNAVAILABLE", message: "Kanera is temporarily unavailable" },
  });
});

void test("cards.set_relations continues after one removal is refused and reports both outcomes", async () => {
  const otherIds = ["44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"];
  const relations = otherIds.map((id, index) => ({ id: `r${index}`, direction: "blocks", card: { id } }));
  let reads = 0;
  const result = await withFetchStub(async (input, init) => {
    if (init?.method === "DELETE") return fetchInputUrl(input).endsWith("/r0")
      ? new Response(JSON.stringify({ code: "FORBIDDEN", message: "forbidden" }), { status: 403 })
      : new Response(null, { status: 204 });
    return new Response(JSON.stringify({ relations: reads++ === 0 ? relations : [relations[0]], hiddenBlockerCount: 0 }), { status: 200 });
  }, () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: otherIds, remove: true }));

  assert.notEqual(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    relations: [relations[0]], hiddenBlockerCount: 0, removedCardIds: [otherIds[1]],
    failed: [{ cardId: otherIds[0], status: 403, code: "FORBIDDEN", message: "forbidden" }],
  });
});

void test("cards.set_relations removes duplicate references once and preserves missing cards", async () => {
  const other = "44444444-4444-4444-8444-444444444444";
  const missing = "55555555-5555-4555-8555-555555555555";
  let deletes = 0;
  let reads = 0;
  const result = await withFetchStub(async (_input, init) => {
    if (init?.method === "DELETE") {
      deletes++;
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ relations: reads++ === 0 ? [{ id: "r1", direction: "blocks", card: { id: other } }] : [], hiddenBlockerCount: 2 }), { status: 200 });
  }, () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: [other, missing, other, missing], remove: true }));

  assert.equal(deletes, 1);
  assert.deepEqual(parseToolText(result), { relations: [], hiddenBlockerCount: 2, removedCardIds: [other], notFoundCardIds: [missing] });
});

void test("cards.set_relations treats a concurrently removed relation as already absent", async () => {
  const other = "44444444-4444-4444-8444-444444444444";
  let reads = 0;
  const result = await withFetchStub(async (_input, init) => {
    if (init?.method === "DELETE") return new Response(JSON.stringify({ code: "NOT_FOUND", message: "relation not found" }), { status: 404 });
    return new Response(JSON.stringify({ relations: reads++ === 0 ? [{ id: "r1", direction: "blocks", card: { id: other } }] : [], hiddenBlockerCount: 0 }), { status: 200 });
  }, () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: [other], remove: true }));

  assert.notEqual(result.isError, true);
  assert.deepEqual(parseToolText(result), { relations: [], hiddenBlockerCount: 0, notFoundCardIds: [other] });
});

void test("cards.set_relations is an error when every attempted removal is refused", async () => {
  const other = "44444444-4444-4444-8444-444444444444";
  const result = await withFetchStub(async (_input, init) => init?.method === "DELETE"
    ? new Response(JSON.stringify({ code: "FORBIDDEN", message: "forbidden" }), { status: 403 })
    : new Response(JSON.stringify({ relations: [{ id: "r1", direction: "blocks", card: { id: other } }], hiddenBlockerCount: 0 }), { status: 200 }),
  () => toolHandler("cards.set_relations")({ cardId: CARD_ID, direction: "blocks", otherCardIds: [other], remove: true }));

  assert.equal(result.isError, true);
  assert.equal((parseToolText(result) as { error: { code: string } }).error.code, "FORBIDDEN");
});

// Result shaping, bounded reads, upload decoding, key-cache expiry and replay keys below were
// unpinned by any test (mutation testing let their boundaries flip unnoticed) and are MCP-local
// rules that E2E reaches only on their happy paths.

void test("tool results are wrapped as objects whatever JSON shape the public API returns", async () => {
  const structured = async (body: string) => (await withFetchStub(
    async () => new Response(body, { status: 200 }),
    () => toolHandler("session.get")({}),
  )).structuredContent;
  assert.deepEqual(await structured("[1,2]"), { items: [1, 2] });
  assert.deepEqual(await structured("{\"userId\":\"u\"}"), { userId: "u" });
  assert.deepEqual(await structured("\"text\""), { value: "text" });
  assert.deepEqual(await structured("7"), { value: 7 });
  assert.deepEqual(await structured(""), { ok: true });
});

void test("a tool result exactly at the output limit is returned, one byte over is refused", async () => {
  const body = { value: "x".repeat(100) };
  const previousLimit = env.MCP_TOOL_OUTPUT_MAX_BYTES;
  const call = (limit: number) => {
    env.MCP_TOOL_OUTPUT_MAX_BYTES = limit;
    return withFetchStub(async () => new Response(JSON.stringify(body), { status: 200 }), () => toolHandler("session.get")({}));
  };
  try {
    const size = Buffer.byteLength(JSON.stringify(body), "utf8");
    assert.notEqual((await call(size)).isError, true);
    assert.equal((await call(size - 1)).isError, true);
  } finally {
    env.MCP_TOOL_OUTPUT_MAX_BYTES = previousLimit;
  }
});

void test("public API validation issues reach the model with readable paths, bounded and sanitised", async () => {
  const issues = [
    { path: ["cards", 2, "title"], message: "Too long" },
    "not an issue",
    { path: "not-an-array", message: 42 },
    ...Array.from({ length: 30 }, (_, index) => ({ path: ["items", index], message: "bad" })),
  ];
  const result = await withFetchStub(
    async () => new Response(JSON.stringify({ code: "VALIDATION_ERROR", message: "invalid body", issues }), { status: 400 }),
    () => toolHandler("session.get")({}),
  );
  assert.equal(result.isError, true);
  const error = (parseToolText(result) as { error: { issues: Array<{ path: string; message: string }> } }).error;
  // The first 20 entries are read; the non-object one is skipped, so 19 remain.
  assert.equal(error.issues.length, 19);
  assert.deepEqual(error.issues.slice(0, 3), [
    { path: "cards[2].title", message: "Too long" },
    { path: "", message: "invalid value" },
    { path: "items[0]", message: "bad" },
  ]);
});

void test("an empty validation issue list is left out of the error", async () => {
  const result = await withFetchStub(
    async () => new Response(JSON.stringify({ code: "VALIDATION_ERROR", message: "invalid body", issues: [] }), { status: 400 }),
    () => toolHandler("session.get")({}),
  );
  assert.deepEqual(parseToolText(result), { error: { status: 400, code: "VALIDATION_ERROR", message: "invalid body" } });
});

void test("board configuration reads cap each collection at 100 and report what was cut", async () => {
  const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `row-${index}` }));
  const result = await withFetchStub(async () => new Response(JSON.stringify({
    id: BOARD_ID,
    name: "Board",
    lists: rows(101),
    cardLabels: rows(100),
    customFields: [
      { id: "field-with-options", options: rows(101) },
      { id: "field-without-options" },
      { id: "field-at-limit", options: rows(100) },
      ...rows(98),
    ],
    extras: rows(150),
  }), { status: 200 }), () => toolHandler("boards.get")({ boardId: BOARD_ID }));
  const board = parseToolText(result) as {
    name: string;
    lists: unknown[];
    cardLabels: unknown[];
    customFields: Array<{ id: string; options?: unknown[]; optionsTruncated?: boolean; optionCount?: number }>;
    extras: unknown[];
    truncatedCollections: unknown;
  };
  assert.equal(board.name, "Board");
  assert.equal(board.lists.length, 100);
  assert.equal(board.cardLabels.length, 100);
  assert.equal(board.customFields[0]!.options!.length, 100);
  assert.equal(board.customFields[0]!.optionsTruncated, true);
  assert.equal(board.customFields[0]!.optionCount, 101);
  assert.deepEqual(board.customFields[1], { id: "field-without-options" });
  assert.equal(board.customFields[2]!.options!.length, 100);
  assert.equal(board.customFields[2]!.optionsTruncated, undefined, "exactly 100 options is not truncated");
  assert.equal(board.customFields.length, 100);
  assert.equal(board.extras.length, 150, "only known configuration collections are bounded");
  assert.deepEqual(board.truncatedCollections, [{ field: "lists", total: 101, returned: 100 }, { field: "customFields", total: 101, returned: 100 }]);
});

void test("file uploads refuse non-canonical base64 before any upload request", async () => {
  const requests: string[] = [];
  const upload = (fileBase64: string) => withFetchStub(async (input, init) => {
    requests.push(`${init?.method ?? "GET"} ${new URL(fetchInputUrl(input)).pathname}`);
    return new Response(JSON.stringify({ id: "attachment" }), { status: 201 });
  }, () => toolHandler("cards.add_attachment")({ cardId: CARD_ID, fileName: "a.txt", mimeType: "text/plain", fileBase64, source: "attachment" }));

  // "QR==" decodes to "A" too, but only "QQ==" is its canonical form; accepting both would let
  // two different payloads store the same file and hide truncated input.
  const refused = await upload("QR==");
  assert.equal(refused.isError, true);
  assert.equal((parseToolText(refused) as { error: { message: string } }).error.message, "fileBase64 must be canonical base64");
  assert.deepEqual(requests, []);
  assert.notEqual((await upload("QQ==")).isError, true);
  assert.deepEqual(requests, [`POST /api/v1/cards/${CARD_ID}/attachments`]);
});

void test("a cached card key expires after ten minutes and is resolved again", async (t) => {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  const requests: string[] = [];
  await withFetchStub(async (input) => {
    const url = new URL(fetchInputUrl(input));
    requests.push(url.pathname);
    if (url.pathname === "/api/v1/search") {
      return new Response(JSON.stringify({ cards: [{ cardId: CARD_ID, cardKey: "DEV-9", organisationKey: ORGANISATION_KEY }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: CARD_ID }), { status: 200 });
  }, async () => {
    await toolHandler("cards.get")({ cardId: "DEV-9" });
    now += 10 * 60_000 - 1;
    await toolHandler("cards.get")({ cardId: "DEV-9" });
    now += 1;
    await toolHandler("cards.get")({ cardId: "DEV-9" });
  });
  const detail = `/api/v1/cards/${CARD_ID}/detail`;
  assert.deepEqual(requests, ["/api/v1/search", detail, detail, "/api/v1/search", detail]);
});

void test("an unknown card key is not found, even when search returns near matches elsewhere", async () => {
  const requests: string[] = [];
  const result = await withFetchStub(async (input) => {
    const url = new URL(fetchInputUrl(input));
    requests.push(url.pathname);
    if (url.pathname === "/api/v1/search") {
      return new Response(JSON.stringify({ cards: [{ cardId: CARD_ID, cardKey: "DEV-90", organisationKey: ORGANISATION_KEY }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ code: "NOT_FOUND", message: "card not found" }), { status: 404 });
  }, () => toolHandler("cards.get")({ cardId: "DEV-9" }));

  assert.equal(result.isError, true);
  assert.deepEqual(parseToolText(result), {
    error: { status: 404, code: "NOT_FOUND", message: "card reference was not found or is not accessible" },
  });
  // The near match's organisation is asked for the key as a historical one; nothing else runs.
  assert.deepEqual(requests, ["/api/v1/search", `/api/v1/organisations/${ORGANISATION_KEY}/cards/by-key/DEV-9`]);
});

void test("a replay key travels as a header and never reaches the request body", async () => {
  const idempotencyKey = "99999999-9999-4999-8999-999999999999";
  let headers: Headers | undefined;
  let body: unknown;
  const result = await withFetchStub(async (_input, init) => {
    headers = new Headers(init?.headers);
    body = JSON.parse(init?.body as string);
    return new Response(JSON.stringify({ id: "automation" }), { status: 201 });
  }, () => toolHandler("automations.create")({ workspaceId: WORKSPACE_ID, enabled: false, triggerType: "card_enters_list", actions: [], idempotencyKey }));

  assert.notEqual(result.isError, true);
  assert.equal(headers?.get("idempotency-key"), idempotencyKey);
  assert.deepEqual(body, { enabled: false, triggerType: "card_enters_list", actions: [] });
});

void test("a canonical card URL that no longer resolves is not found rather than a missing id", async () => {
  const result = await withFetchStub(
    async () => new Response(JSON.stringify({ code: "NOT_FOUND", message: "card not found" }), { status: 404 }),
    () => toolHandler("cards.get")({ cardId: `https://app.kanera.test/o/${ORGANISATION_KEY.toLowerCase()}/c/dev-9` }),
  );
  assert.deepEqual(parseToolText(result), {
    error: { status: 404, code: "NOT_FOUND", message: "card reference was not found or is not accessible" },
  });
});

void test("a failing historical key lookup surfaces its error instead of reading as not found", async () => {
  const result = await withFetchStub(async (input) => {
    const url = new URL(fetchInputUrl(input));
    if (url.pathname === "/api/v1/search") {
      return new Response(JSON.stringify({ cards: [{ cardId: CARD_ID, cardKey: "DEV-90", organisationKey: ORGANISATION_KEY }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ code: "INTERNAL", message: "lookup failed" }), { status: 500 });
  }, () => toolHandler("cards.get")({ cardId: "DEV-9" }));
  assert.deepEqual(parseToolText(result), { error: { status: 500, code: "INTERNAL", message: "lookup failed" } });
});

void test("scratchpad.get reports another user's page as not found but keeps a credential refusal", async () => {
  const noteId = "66666666-6666-4666-8666-666666666666";
  const forbidden = () => new Response(JSON.stringify({ code: "FORBIDDEN", message: "forbidden" }), { status: 403 });
  // The page read is refused but the caller's own list loads: the page belongs to someone else.
  const foreign = await withFetchStub(async (input) => fetchInputUrl(input).endsWith(`/notes/${noteId}`)
    ? forbidden()
    : new Response(JSON.stringify([]), { status: 200 }), () => toolHandler("scratchpad.get")({ noteId }));
  assert.equal(foreign.isError, true);
  assert.match(JSON.stringify(foreign), /scratchpad page not found; call scratchpad\.list for ids/);

  // A credential that may not use the scratchpad is refused on the list too and stays a 403.
  const refused = await withFetchStub(async () => forbidden(), () => toolHandler("scratchpad.get")({ noteId }));
  assert.equal(refused.isError, true);
  assert.doesNotMatch(JSON.stringify(refused), /scratchpad page not found/);
  assert.match(JSON.stringify(refused), /FORBIDDEN/);
});
