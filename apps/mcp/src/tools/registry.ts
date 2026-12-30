// Tool registration: per-credential context, safety annotations, catalog schema shaping, result and
// error mapping, relative-date resolution and per-call telemetry. Every tool module registers
// through registerKaneraTool so these rules hold for the whole catalog.
import type { McpServer, CallToolResult, ToolAnnotations } from "@modelcontextprotocol/server";
import { z } from "zod";
import mcpPackage from "../../package.json" with { type: "json" };
import { env } from "../env.js";
import { credentialDigest, KaneraApiError, KaneraClient, type UpstreamTiming } from "../kanera-client.js";
import { mcpToolDuration, observeUpstreamRequest } from "../metrics.js";
import { MCP_RESOURCE_SCOPES, mcpAuthorizationChallenge } from "../oauth.js";
import { hasRelativeDates, RelativeDateError, resolveRelativeDates } from "../relative-dates.js";
import { formatIssuePath, NULL_ANCHOR_EDGES, START_DATE_INPUT, userDateContext, validationError } from "./shared.js";

export type ToolArgs<T extends z.ZodRawShape> = z.infer<z.ZodObject<T>>;

// Tool schemas are also user-facing API documentation. Keep this fallback map centralized so
// reused validation primitives (for example `uuid` and `pageLimit`) never lose their meaning when
// a new tool is registered, while allowing a tool to override a description with narrower context.
const inputParameterDescriptions: Record<string, string> = {
  active: "Whether the selected state should be active (true) or removed (false).",
  afterNoteId: "Sibling note UUID to place this note after; omit or pass null when unused.",
  anchor: `Explicit before/after position anchor. ${NULL_ANCHOR_EDGES}`,
  archived: "Whether the card should be archived (true) or active (false).",
  attachmentId: "Attachment UUID; pass null only where removing the current cover is supported.",
  attachmentIds: "Attachment UUIDs already uploaded to the card and owned by the acting user.",
  atTop: "Whether to place the created or duplicated card at the top of its destination list.",
  automationId: "Automation rule UUID returned by an automation list or create operation.",
  beforeNoteId: "Sibling note UUID to place this note before; omit or pass null when unused.",
  boardId: "Board UUID returned by board discovery or a board read.",
  body: "Non-empty Markdown comment text, up to 20,000 characters.",
  cardIds: "One or more card UUIDs, human keys, or canonical Kanera card URLs.",
  changes: "Non-empty object containing only the fields to update.",
  checklistId: "Checklist UUID returned in card detail.",
  color: "Kanera color token, or null to clear the color.",
  commentId: "Comment UUID returned by a card comment or activity read.",
  completed: "Whether the selected card or checklist item should be complete.",
  cursor: "Opaque nextCursor from the previous page; omit for the first page.",
  days: "Number of calendar days to include in the portfolio activity window, from 1 to 60.",
  description: "Markdown description text; omit when no description should be set.",
  dueDateLocalDate: "YYYY-MM-DD or a phrase like \"tomorrow 1pm\"; null clears.",
  dueDateSlot: "Named Kanera due-time slot, or null to clear the time slot.",
  enabled: "Whether the automation rule should be enabled.",
  fieldId: "Custom-field UUID returned by board or workspace configuration.",
  fileBase64: "Base64-encoded file bytes, limited to roughly 512 KiB decoded.",
  fileName: "Original file name including its extension, up to 255 characters.",
  filters: "Optional card filters; omit to include all cards allowed by the selected lens and scope.",
  from: "Inclusive ISO 8601 start instant or date phrase (start of that day); provide together with to and not with preset.",
  icon: "Tabler icon slug; omit to use the applicable default icon.",
  iconColor: "Kanera color token, or null to use no explicit icon color.",
  itemId: "Checklist-item UUID returned in card detail.",
  label: "Optional human-readable Markdown link label; defaults to the URL when omitted.",
  labelIds: "Label UUIDs returned by board or workspace configuration.",
  limit: "Maximum number of results to return in this page, within the schema's stated bounds.",
  listId: "Workflow-list UUID returned by boards.get.",
  mimeType: "File media type such as image/png or application/pdf.",
  mode: "Operation mode selected from the advertised enum values.",
  name: "Human-readable name within the length constraints shown in the schema.",
  noteId: "Note UUID returned by a note list, search, or note read.",
  parentNoteId: "Parent-note UUID, or null to place the note at the collection root.",
  period: "Calendar period selected from the advertised enum values.",
  preset: "Calendar range preset; omit when providing both from and to.",
  priorityId: "Priority-entry UUID returned by priorities.list.",
  q: "Optional case-insensitive text query for narrowing matching records.",
  query: "Non-empty search text within the maximum length shown in the schema.",
  scope: "Explicit organisation, workspace, board, or note visibility scope described by the schema.",
  sort: "Result ordering selected from the advertised enum values.",
  source: "Attachment placement or origin selected from the advertised enum values.",
  sourceListId: "Source workflow-list UUID returned by boards.get.",
  startDateLocalDate: `${START_DATE_INPUT}; null clears.`,
  separatorId: "Board separator UUID returned by boards.get or separators.create.",
  target: "Destination kind and matching workspace or board UUID.",
  targetBoardId: "Destination board UUID; omit to keep the source board.",
  targetListId: "Destination workflow-list UUID returned by boards.get.",
  text: "Non-empty checklist-item text, up to 2,000 characters.",
  timeZone: "IANA time-zone name such as America/New_York; omit for the user's own zone (session.get).",
  title: "Human-readable title within the maximum length shown in the schema.",
  to: "Exclusive ISO 8601 end instant or date phrase (start of that day); provide together with from and not with preset.",
  type: "Value type selected from the advertised enum values.",
  url: "Absolute HTTP or HTTPS URL.",
  userIds: "User UUIDs returned by board members or workspaces.list_members.",
  value: "Typed custom-field value matching the selected discriminator.",
  valueCheckbox: "Checkbox value, or null to clear it.",
  valueDate: "Date: YYYY-MM-DD or a phrase such as \"next friday\", or null to clear it.",
  valueNumber: "Finite numeric value as a number or numeric string, or null to clear it.",
  valueOptionIds: "Select-option UUIDs, or null to clear the value.",
  valueText: "Text value up to 20,000 characters, or null to clear it.",
  valueUrl: "HTTP(S) URL value, or null to clear it.",
  valueUserIds: "User UUIDs, or null to clear the value.",
  workspaceId: "Standard-workspace UUID returned by workspaces.list.",
};

function describeInputParameters<T extends z.ZodRawShape>(inputSchema: T): T {
  return Object.fromEntries(Object.entries(inputSchema).map(([name, schema]) => {
    const parameterSchema = schema as z.ZodType;
    return [
      name,
      parameterSchema.description?.trim()
        ? parameterSchema
        : parameterSchema.describe(inputParameterDescriptions[name] ?? `Accepted ${name} value.`),
    ];
  })) as unknown as T;
}

export interface KaneraMcpContext {
  apiKey: string;
  publicApiUrl?: string;
  docsSearchUrl?: string;
  /**
   * Emit the per-call JSON telemetry line to stdout. Defaults to on, which is correct for the HTTP
   * and stdio servers where stdout is a log stream. In-process hosts such as the CLI set this false
   * because their stdout is the command's result and callers parse it.
   */
  logToolCalls?: boolean;
  /**
   * Register the MCP events methods (events/list, events/subscribe, events/unsubscribe). Only the
   * remote HTTP endpoint enables them: webhook delivery targets the hosted callback a client such
   * as ChatGPT registers, which a local stdio or CLI session has no use for.
   */
  events?: boolean;
  /**
   * The credential's scope is "read" (session.get). Write tools are then left out of the catalog
   * entirely: a host that never sees them cannot plan around a write it would only be refused.
   * Unset means the full catalog; the public API still refuses every write a read-only key makes.
   */
  readOnly?: boolean;
  /**
   * The public API reports a hosted deployment (session.get deploymentMode). False hides Kanera
   * Cloud-only tools (feedback.report): a self-hosted operator is not the Kanera team, so the tool
   * could only fail there. Unset keeps them, so a failed lookup never shrinks the catalog.
   */
  hosted?: boolean;
  /**
   * How tool names appear on the wire. Unset serves the canonical dotted names (cards.get).
   * "underscore" serves cards_get for hosts whose validators accept only letters, digits, `_` and
   * `-` even though MCP allows dots (Google Antigravity greys out every dotted tool). It renames
   * only what the host sees; handlers, annotations and telemetry keep the dotted name.
   */
  toolNames?: "underscore";
}

export function client(ctx: KaneraMcpContext, options: { signal?: AbortSignal; idempotencyKey?: string; onUpstreamRequest?: (timing: UpstreamTiming) => void } = {}) {
  return new KaneraClient({
    baseUrl: ctx.publicApiUrl ?? env.KANERA_PUBLIC_API_URL,
    apiKey: ctx.apiKey,
    timeoutMs: env.MCP_UPSTREAM_TIMEOUT_MS,
    ...options,
  });
}

function structuredData(data: unknown): Record<string, unknown> {
  if (Array.isArray(data)) return { items: data };
  if (data !== null && typeof data === "object") return data as Record<string, unknown>;
  if (data === null || data === undefined) return { ok: true };
  return { value: data };
}

function content(data: unknown): CallToolResult {
  const structuredContent = structuredData(data);
  const serialized = JSON.stringify(structuredContent);
  if (Buffer.byteLength(serialized, "utf8") > env.MCP_TOOL_OUTPUT_MAX_BYTES) {
    throw new KaneraApiError(413, "RESPONSE_TOO_LARGE", "Kanera returned too much data for one MCP response; narrow the query or request a smaller page");
  }
  // MCP clients predating structuredContent only inspect text blocks. Keep the canonical JSON in
  // both representations so Claude, ChatGPT, and older generic hosts observe identical results.
  return {
    content: [{ type: "text" as const, text: serialized }],
    structuredContent,
  };
}

/**
 * Surfaces field-level validation detail from the public API (Zod issues or route-level semantic
 * checks) with dotted/bracketed paths such as items[2].subChecklists[0].items[1].text, so a model
 * can fix the one offending field instead of re-guessing the whole payload.
 */
function validationIssues(details: Record<string, unknown> | undefined): Array<{ path: string; message: string }> | undefined {
  const issues = details?.issues;
  if (!Array.isArray(issues) || issues.length === 0) return undefined;
  return issues.slice(0, 20).flatMap((issue: unknown) => {
    if (!issue || typeof issue !== "object") return [];
    const { path, message } = issue as { path?: unknown; message?: unknown };
    return [{
      path: Array.isArray(path) ? formatIssuePath(path as PropertyKey[]) : "",
      message: typeof message === "string" ? message : "invalid value",
    }];
  });
}

function errorResult(error: unknown, ctx: KaneraMcpContext): CallToolResult {
  const presentText = toolNameText(ctx);
  if (error instanceof KaneraApiError) {
    const issues = validationIssues(error.details);
    const candidates = Array.isArray(error.details?.candidates) ? error.details.candidates : undefined;
    // Error messages point at other tools ("call scratchpad.list for ids"); candidates carry
    // user content and stay untouched.
    const data = { error: { status: error.status, code: error.code, message: presentText(error.message), retryAfter: error.retryAfter ?? undefined, issues, candidates } };
    // Tool-domain failures must be marked as errors so the model can correct its arguments or ask
    // for authorization instead of treating the serialized problem document as a successful read.
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      isError: true,
      // A revoked credential can fail after HTTP authentication, inside the tool call.
      // Signal reauthorization to the host without turning tenant/role denials into login loops.
      ...(error.status === 401 && {
        _meta: {
          "mcp/www_authenticate": [mcpAuthorizationChallenge(
            env.MCP_SERVER_PUBLIC_URL ?? `http://localhost:${env.MCP_PORT}/mcp`,
            "invalid_token",
            ctx.toolNames,
          )],
        },
      }),
    };
  }
  throw error;
}

type ToolBehavior = Pick<ToolAnnotations, "readOnlyHint" | "destructiveHint" | "idempotentHint" | "openWorldHint">;
const READ: ToolBehavior = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const READ_PUBLIC: ToolBehavior = { ...READ, openWorldHint: true };
const ADD: ToolBehavior = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
// Workspace events can publish to arbitrary configured webhook/chat destinations. Even an
// additive record can cause irreversible sends. Automations may change the requested state
// again inside the same call, so their triggering writes cannot promise harmless retries.
const SEND: ToolBehavior = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const CHANGE: ToolBehavior = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
const EXTERNAL_CHANGE: ToolBehavior = { ...CHANGE, openWorldHint: true };

// MCP defines destructiveHint=false as additive-only, not merely "reversible". Keep every tool's
// behavior explicit so a new verb cannot silently inherit incorrect safety metadata from its name.
const toolBehaviors: Record<string, ToolBehavior> = {
  "session.get": READ,
  "workspaces.list": READ,
  "workspaces.list_templates": READ,
  "workspaces.create": ADD,
  "workspaces.save_template": { ...CHANGE, idempotentHint: false },
  "boards.create": SEND,
  "boards.list_accessible": READ,
  "workspaces.get": READ,
  "workspaces.list_members": READ,
  "boards.get": READ,
  "cards.list": READ,
  "automations.list": READ,
  "automations.list_executions": READ,
  "automations.create": SEND,
  "automations.update": SEND,
  "automations.delete": EXTERNAL_CHANGE,
  "search.content": READ,
  "search.docs": READ_PUBLIC,
  "cards.get": READ,
  "cards.get_content": READ,
  "cards.list_history": READ,
  "cards.create": SEND,
  "cards.bulk_create": SEND,
  "cards.update": SEND,
  "cards.move": SEND,
  "cards.duplicate": SEND,
  "cards.move_to_board": SEND,
  "cards.archive": SEND,
  "cards.set_completion": SEND,
  "cards.bulk_set_completion": SEND,
  "cards.bulk_set_due_date": SEND,
  "cards.bulk_patch_labels": SEND,
  "cards.bulk_patch_assignees": SEND,
  "cards.bulk_move": SEND,
  "cards.bulk_archive": SEND,
  "cards.bulk_duplicate": SEND,
  "cards.bulk_set_custom_field": SEND,
  "lists.set_card_completion": SEND,
  "lists.move_cards": SEND,
  "lists.archive_cards": SEND,
  "lists.reorder_items": EXTERNAL_CHANGE,
  "separators.create": SEND,
  "separators.update": SEND,
  "separators.move": EXTERNAL_CHANGE,
  "separators.delete": EXTERNAL_CHANGE,
  "cards.set_assignees": SEND,
  "cards.set_labels": SEND,
  "cards.set_relations": SEND,
  "cards.dependency_graph": READ,
  "cards.set_custom_field_value": SEND,
  "comments.add": SEND,
  "comments.delete": EXTERNAL_CHANGE,
  "checklists.get": READ,
  "checklists.create": SEND,
  "checklists.update": EXTERNAL_CHANGE,
  "checklists.delete": SEND,
  "checklists.move": SEND,
  "checklists.add_items": SEND,
  "checklists.update_items": SEND,
  "checklists.delete_item": EXTERNAL_CHANGE,
  "checklists.move_item": SEND,
  "activity.list": READ,
  "work.query_cards": READ,
  "work.query_history": READ,
  "work.portfolio_summary": READ,
  "work.my_day": READ,
  "work.schedule": READ,
  "priorities.list_targets": READ,
  "priorities.list": READ,
  "priorities.add": SEND,
  "priorities.move": EXTERNAL_CHANGE,
  "priorities.remove": EXTERNAL_CHANGE,
  "notes.list": READ,
  "notes.get": READ,
  "notes.get_backlinks": READ,
  "notes.list_attachments": READ,
  "notes.create": SEND,
  "notes.update": SEND,
  "notes.add_attachment": SEND,
  "notes.duplicate": SEND,
  "notes.move": SEND,
  "scratchpad.capture": ADD,
  "scratchpad.list": READ,
  "scratchpad.get": READ,
  "scratchpad.update": { ...CHANGE, idempotentHint: false },
  "cards.add_attachment": SEND,
  "cards.delete_attachment": EXTERNAL_CHANGE,
  "cards.get_attachment": READ,
  "cards.create_upload_link": ADD,
  "cards.set_cover": SEND,
  "cards.set_watching": CHANGE,
  "cards.set_reminder": SEND,
  "cards.set_recurrence": SEND,
  "cards.clear_recurrence": SEND,
  "reminders.list": READ,
  "notifications.list": READ,
  "comments.update": SEND,
  "comments.set_reaction": EXTERNAL_CHANGE,
  "runs.start": SEND,
  "runs.update": SEND,
  "runs.list": READ,
  "feedback.report": ADD,
};

export type PresentText = (text: string) => string;
const keepText: PresentText = (text) => text;
// Whole tool names only: `(?!\w)` keeps cards.get from matching inside cards.get_content, and the
// lookbehind leaves dotted paths that merely end in a tool name alone. Non-tool dotted words such
// as the my_day.ready event or changes.dueDateLocalDate are not in the set, so they never change.
const toolNameMention = new RegExp(`(?<![\\w.])(?:${Object.keys(toolBehaviors).map((name) => name.replace(".", "\\.")).join("|")})(?!\\w)`, "gu");
const underscoreToolNames: PresentText = (text) => text.replace(toolNameMention, (name) => name.replace(".", "_"));

function wireToolName(name: string, ctx: KaneraMcpContext) {
  return ctx.toolNames === "underscore" ? name.replace(".", "_") : name;
}

/** Kanera-authored text (descriptions, instructions, prompts, errors) must name tools as the host lists them. */
export function toolNameText(ctx: KaneraMcpContext): PresentText {
  return ctx.toolNames === "underscore" ? underscoreToolNames : keepText;
}

function toolTitle(name: string) {
  return name
    .split(/[._]/u)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(" ");
}

function toolAnnotations(name: string): ToolAnnotations {
  const behavior = toolBehaviors[name];
  if (!behavior) throw new Error(`missing explicit MCP behavior metadata for ${name}`);
  return {
    title: toolTitle(name),
    ...behavior,
  };
}

/**
 * SDK v1 published tool schemas as JSON Schema draft-07 (nullable fields as `anyOf`); v2 converts
 * to 2020-12 (nullable fields as `type` arrays). Clients and the model providers behind them differ
 * in which dialect they accept (Gemini-backed agents are the strictest), so the SDK upgrade keeps
 * the published schemas exactly as they were. Zod still validates and parses the arguments; only
 * the advertised JSON Schema is pinned.
 */
/**
 * Zod emits a regex `pattern` next to every `format` (uuid, date-time, base64, ...). The UUID regex
 * alone is ~180 characters and appeared 235 times, a fifth of the whole tools/list payload that every
 * host loads into model context. `format` already tells the model what to send, and the Zod schema
 * still enforces the full pattern when the tool is called, so the catalog copy is pure cost.
 * `additionalProperties: false` goes for the same reason: every input object is a Zod strictObject
 * that rejects unknown fields at call time, and the flag on each nested object cost ~3.4k characters.
 */
function stripRedundantKeywords(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripRedundantKeywords);
  if (node === null || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "pattern" && typeof (node as { format?: unknown }).format === "string") continue;
    if (key === "additionalProperties" && value === false) continue;
    out[key] = stripRedundantKeywords(value);
  }
  return out;
}

/** Rewrites only `description` strings, never enum values, defaults or other data. */
function presentDescriptions(node: unknown, presentText: PresentText): unknown {
  if (presentText === keepText) return node;
  if (Array.isArray(node)) return node.map((item) => presentDescriptions(item, presentText));
  if (node === null || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [
    key,
    key === "description" && typeof value === "string" ? presentText(value) : presentDescriptions(value, presentText),
  ]));
}

function draft7Schema<T extends z.ZodType>(schema: T, presentText: PresentText = keepText): T {
  let cachedInput: unknown;
  let cachedOutput: unknown;
  return {
    "~standard": {
      ...schema["~standard"],
      jsonSchema: {
        input: () => (cachedInput ??= presentDescriptions(stripRedundantKeywords(z.toJSONSchema(schema, { target: "draft-7", io: "input" })), presentText)),
        output: () => (cachedOutput ??= presentDescriptions(stripRedundantKeywords(z.toJSONSchema(schema, { target: "draft-7", io: "output" })), presentText)),
      },
    },
  } as unknown as T;
}

type CompiledToolConfig = {
  wireName: string;
  title: string;
  description: string;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType<Record<string, unknown>>;
  annotations: ToolAnnotations;
  _meta: Record<string, unknown>;
};

const compiledToolCache = new Map<string, CompiledToolConfig>();

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Per-call latency breakdown for the tool log line. totalMs is time inside upstream requests;
 * appMs is the public API's own handler time (Server-Timing), so totalMs - appMs approximates
 * network and proxy overhead, and the tool's durationMs - totalMs is MCP-side work. Resolution
 * is the share spent turning card keys or URLs into UUIDs.
 */
function summarizeUpstream(timings: readonly UpstreamTiming[]) {
  const sum = (rows: readonly UpstreamTiming[], pick: (row: UpstreamTiming) => number | null) =>
    roundMs(rows.reduce((total, row) => total + (pick(row) ?? 0), 0));
  const resolution = timings.filter((timing) => timing.phase === "card_resolution");
  return {
    requests: timings.length,
    totalMs: sum(timings, (row) => row.durationMs),
    appMs: sum(timings, (row) => row.appMs),
    resolutionRequests: resolution.length,
    resolutionMs: sum(resolution, (row) => row.durationMs),
    // Bounded detail for slow-call forensics; templated routes never contain ids or keys.
    calls: timings.slice(0, 10).map((row) => ({
      method: row.method,
      route: row.route,
      status: row.status,
      phase: row.phase,
      ms: roundMs(row.durationMs),
      ...(row.appMs !== null && { appMs: row.appMs }),
    })),
  };
}

// Time between one tool call finishing and the same credential's next call starting approximates
// agent think time plus host transport. The HTTP transport is stateless, so this is tracked per
// process and per credential digest; it is diagnostic only and bounded so it cannot grow unbounded.
const CALL_GAP_TRACKING_LIMIT = 5_000;
const CALL_GAP_MAX_MS = 10 * 60_000;
const lastCallFinishedAt = new Map<string, number>();

function callGapMs(apiKey: string, now: number): number | null {
  const finishedAt = lastCallFinishedAt.get(credentialDigest(apiKey));
  if (finishedAt === undefined) return null;
  const gap = now - finishedAt;
  return gap >= 0 && gap <= CALL_GAP_MAX_MS ? gap : null;
}

function noteCallFinished(apiKey: string, now: number) {
  const key = credentialDigest(apiKey);
  lastCallFinishedAt.delete(key);
  lastCallFinishedAt.set(key, now);
  if (lastCallFinishedAt.size > CALL_GAP_TRACKING_LIMIT) {
    lastCallFinishedAt.delete(lastCallFinishedAt.keys().next().value!);
  }
}

/**
 * A handler result that is already a complete MCP tool result, for tools that return non-text
 * content blocks such as images. Its structuredContent must still be a small JSON summary: the SDK
 * requires one whenever an output schema is declared.
 */
export class RawToolResult {
  constructor(readonly result: CallToolResult) {}
}

const EMPTY_OUTPUT_SCHEMA = z.looseObject({});

type RegisterToolFn = (
  toolName: string,
  config: {
    title: string;
    description: string;
    inputSchema: z.ZodType;
    outputSchema: z.ZodType<Record<string, unknown>>;
    annotations: ToolAnnotations;
    _meta: Record<string, unknown>;
  },
  callback: (args: unknown, handlerCtx?: { mcpReq: { signal: AbortSignal } }) => Promise<CallToolResult>,
) => void;

type CapturedToolDef = {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  outputSchema: z.ZodType<Record<string, unknown>>;
  handler: (args: unknown, api: KaneraClient, ctx: KaneraMcpContext) => Promise<unknown>;
  requiresWriteScope: boolean;
  hostedOnly: boolean;
  compiledDotted?: CompiledToolConfig;
  compiledUnderscore?: CompiledToolConfig;
};

const TOOL_COLLECTOR = Symbol("kaneraToolCollector");
type ToolCollector = { [TOOL_COLLECTOR]: CapturedToolDef[] };

function isToolCollector(value: unknown): value is ToolCollector {
  return typeof value === "object" && value !== null && TOOL_COLLECTOR in value;
}

function compileToolDef(def: CapturedToolDef, toolNames: KaneraMcpContext["toolNames"]): CompiledToolConfig {
  const cached = toolNames === "underscore" ? def.compiledUnderscore : def.compiledDotted;
  if (cached) return cached;

  const { name, description, inputSchema, outputSchema, requiresWriteScope } = def;
  const cacheKey = `${name}:${toolNames ?? "dotted"}`;
  let compiled = compiledToolCache.get(cacheKey);
  if (!compiled) {
    const annotations = toolAnnotations(name);
    const supportsReplayProtection = toolBehaviors[name]?.idempotentHint === false
      && name !== "cards.add_attachment"
      && name !== "notes.add_attachment";
    const registeredInputSchema = supportsReplayProtection && !("idempotencyKey" in inputSchema)
      ? {
          ...inputSchema,
          idempotencyKey: z.uuid().optional().describe("Same-write UUID (24h)."),
        }
      : inputSchema;
    const deliveryNote = annotations.openWorldHint && !annotations.readOnlyHint && !annotations.idempotentHint && !description.includes("webhook")
      ? " May send webhooks."
      : "";
    const styleCtx: KaneraMcpContext = { apiKey: "", toolNames };
    const presentText = toolNameText(styleCtx);
    compiled = {
      wireName: wireToolName(name, styleCtx),
      title: toolTitle(name),
      // A creation remains non-idempotent without its optional replay key; avoid contradictory
      // retry guidance while keeping the discovery catalog within the host's size budget.
      description: presentText((supportsReplayProtection
        ? description.replace("This is not idempotent; do not retry after an ambiguous success.", "Without idempotencyKey, do not retry after ambiguous success.")
        : description) + deliveryNote),
      // Input objects are strict at every level: a misspelled or invented field (say `dueDate` for
      // `dueDateLocalDate`) must fail loudly rather than be stripped, or the model believes it set a
      // value that was never written. stripRedundantKeywords keeps the catalog free of the matching
      // additionalProperties: false; enforcement happens here at call time.
      inputSchema: draft7Schema(z.strictObject(describeInputParameters(registeredInputSchema)), presentText),
      outputSchema: draft7Schema(outputSchema, presentText),
      annotations,
      // SDK 2 serializes _meta but drops a top-level securitySchemes registration field.
      // OpenAI's compatibility location keeps the policy visible on tools/list in both eras.
      _meta: {
        securitySchemes: [{
          type: "oauth2",
          scopes: requiresWriteScope ? [...MCP_RESOURCE_SCOPES] : [MCP_RESOURCE_SCOPES[0]],
        }],
      },
    };
    compiledToolCache.set(cacheKey, compiled);
  }
  if (toolNames === "underscore") def.compiledUnderscore = compiled;
  else def.compiledDotted = compiled;
  return compiled;
}

function attachToolDef(server: McpServer, def: CapturedToolDef, ctx: KaneraMcpContext) {
  if (ctx.readOnly && def.requiresWriteScope) return;
  if (ctx.hosted === false && def.hostedOnly) return;
  const compiled = compileToolDef(def, ctx.toolNames);
  const { name, handler } = def;
  // The SDK infers handler argument types per tool; this registry erases them on purpose so one
  // wrapper can strip idempotencyKey and map errors for every tool. The schema passed below is a
  // z.object (the current overload); the deprecated raw-shape overload is never used.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  (server.registerTool as unknown as RegisterToolFn)(compiled.wireName, compiled, async (args, handlerCtx): Promise<CallToolResult> => {
    const startedAt = performance.now();
    const logToolCalls = ctx.logToolCalls !== false && env.NODE_ENV !== "test" && process.env.NODE_TEST_CONTEXT === undefined;
    const gapSinceLastCallMs = callGapMs(ctx.apiKey, Date.now());
    const upstream: UpstreamTiming[] = [];
    const onUpstreamRequest = (timing: UpstreamTiming) => {
      upstream.push(timing);
      observeUpstreamRequest(timing);
    };
    const logCall = (outcome: "success" | "error", errorCode?: string) => {
      noteCallFinished(ctx.apiKey, Date.now());
      if (!logToolCalls) return;
      console.info(JSON.stringify({
        event: "mcp_tool_call",
        tool: name,
        ...(ctx.toolNames && { toolNames: ctx.toolNames }),
        version: mcpPackage.version,
        durationMs: roundMs(performance.now() - startedAt),
        outcome,
        ...(errorCode && { errorCode }),
        ...(gapSinceLastCallMs !== null && { gapSinceLastCallMs }),
        upstream: summarizeUpstream(upstream),
      }));
    };
    try {
      const record = args as Record<string, unknown>;
      const idempotencyKey = typeof record.idempotencyKey === "string" ? record.idempotencyKey : undefined;
      const api = client(ctx, { signal: handlerCtx?.mcpReq.signal, idempotencyKey, onUpstreamRequest });
      let handlerArgs = idempotencyKey
        ? Object.fromEntries(Object.entries(record).filter(([key]) => key !== "idempotencyKey"))
        : record;
      // The session read happens only when a phrase is present, so ISO-only calls cost nothing extra.
      if (hasRelativeDates(handlerArgs)) {
        const explicitTimeZone = typeof handlerArgs.timeZone === "string" ? handlerArgs.timeZone : undefined;
        try {
          handlerArgs = resolveRelativeDates(handlerArgs, await userDateContext(api, explicitTimeZone));
        } catch (error) {
          if (error instanceof RelativeDateError) validationError(error.message);
          throw error;
        }
      }
      const output = await handler(handlerArgs, api, ctx);
      const result = output instanceof RawToolResult ? output.result : content(output);
      logCall("success");
      mcpToolDuration.observe({ tool: name, outcome: "success", error_code: "none" }, (performance.now() - startedAt) / 1_000);
      return result;
    } catch (error) {
      const errorCode = error instanceof KaneraApiError ? error.code : "INTERNAL";
      logCall("error", errorCode);
      mcpToolDuration.observe({ tool: name, outcome: "error", error_code: errorCode }, (performance.now() - startedAt) / 1_000);
      return errorResult(error, ctx);
    }
  });
}

/**
 * Captures a tool module's definitions once on first use so stateless HTTP requests do not
 * reconstruct hundreds of Zod schemas per request only to discard them on `compiledToolCache` hit.
 */
export function cachedToolGroup(
  define: (server: McpServer, ctx: KaneraMcpContext) => void,
): (server: McpServer, ctx: KaneraMcpContext) => void {
  let defs: CapturedToolDef[] | undefined;
  return (server, ctx) => {
    if (!defs) {
      const collected: CapturedToolDef[] = [];
      const collector: ToolCollector = { [TOOL_COLLECTOR]: collected };
      define(collector as unknown as McpServer, { apiKey: "" });
      defs = collected;
    }
    for (const def of defs) {
      attachToolDef(server, def, ctx);
    }
  };
}

export function registerKaneraTool<T extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: T,
  handler: (args: ToolArgs<T>, api: KaneraClient, ctx: KaneraMcpContext) => Promise<unknown>,
  ctx: KaneraMcpContext,
  outputSchema: z.ZodType<Record<string, unknown>> = EMPTY_OUTPUT_SCHEMA,
) {
  const annotations = toolAnnotations(name);
  // The automation catalog is read-only business behavior, but its admin API deliberately
  // requires a write-capable credential. Keep OAuth requirements separate from safety hints.
  const requiresWriteScope = annotations.readOnlyHint !== true
    || name === "automations.list" || name === "automations.list_executions";
  const def: CapturedToolDef = {
    name,
    description,
    inputSchema,
    outputSchema,
    handler: handler as CapturedToolDef["handler"],
    requiresWriteScope,
    hostedOnly: name === "feedback.report",
  };
  if (isToolCollector(server)) {
    server[TOOL_COLLECTOR].push(def);
    return;
  }
  attachToolDef(server, def, ctx);
}
