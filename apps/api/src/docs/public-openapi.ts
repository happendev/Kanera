import { dto } from "@kanera/shared";
import { CARD_DUE_DATE_SLOTS } from "@kanera/shared/due-date-slots";
import { CLIENT_ROUTE_KEY_PATTERN, MAX_CARD_PRIORITIES_PER_USER, NOTIFICATION_REASONS } from "@kanera/shared/schema";
import { z } from "zod";

type HttpMethod = "get" | "post" | "patch" | "put" | "delete";
type Schema = Record<string, unknown>;
type Operation = {
  tags: string[];
  summary: string;
  description?: string;
  operationId: string;
  security?: Array<Record<string, string[]>>;
  parameters?: Schema[];
  requestBody?: Schema;
  responses: Schema;
};

const bearerSecurity: Array<Record<string, string[]>> = [{ BearerAuth: [] }, { KaneraOAuth: ["kanera:read", "kanera:write"] }];

function zodSchema(schema: z.ZodType): Schema {
  const jsonSchema = z.toJSONSchema(schema, { io: "input" }) as Schema;
  delete jsonSchema.$schema;
  return jsonSchema;
}

const idParam = (name = "id", description?: string): Schema => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string", format: "uuid" },
});

const queryParam = (name: string, schema: Schema, description?: string, required = false): Schema => ({
  name,
  in: "query",
  required,
  description,
  schema,
});
// Offset paging shared by every directory-style list: `limit` is one above the page size so callers
// can detect "has more" without a count, matching dto `offsetPagedQuery`.
const pagedQueryParams = (): Schema[] => [
  queryParam("limit", { type: "integer", minimum: 1, maximum: 101 }),
  queryParam("offset", { type: "integer", minimum: 0, maximum: 1_000_000, default: 0 }),
];

const personalOrganisationHeader = (): Schema => ({
  name: "X-Kanera-Organisation-Id",
  in: "header",
  required: false,
  description: "Selects the organisation context for an identity-wide personal API key when the operation has no existing target resource. Resource-addressed operations select their organisation automatically; workspace keys remain pinned.",
  schema: { type: "string", format: "uuid" },
});

const idempotencyKeyHeader = (): Schema => ({
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description: "Makes a JSON mutation safely retryable for 24 hours. Reuse only for the same method, URL, and request body.",
  schema: { type: "string", minLength: 1, maxLength: 255, pattern: "^[\\x21-\\x7E]+$" },
});

const jsonBody = (schema: Schema, description?: string): Schema => ({
  required: true,
  description,
  content: { "application/json": { schema } },
});

const multipartBody = (description: string): Schema => ({
  required: true,
  description,
  content: {
    "multipart/form-data": {
      schema: {
        type: "object",
        required: ["file"],
        properties: {
          file: { type: "string", format: "binary" },
        },
      },
    },
  },
});

const ok = (schema: Schema, description = "Success."): Schema => ({
  description,
  content: { "application/json": { schema } },
});

const created = (schema: Schema): Schema => ok(schema, "Created.");
const noContent: Schema = { description: "Deleted or updated successfully with no response body." };

const errorResponses: Schema = {
  "400": { $ref: "#/components/responses/BadRequest" },
  "401": { $ref: "#/components/responses/Unauthorized" },
  "403": { $ref: "#/components/responses/Forbidden" },
  "404": { $ref: "#/components/responses/NotFound" },
  "409": { $ref: "#/components/responses/Conflict" },
  "429": { $ref: "#/components/responses/TooManyRequests" },
  "500": { $ref: "#/components/responses/Internal" },
};

const authedResponses = (responses: Schema): Schema => ({ ...responses, ...errorResponses });

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const arrayOf = (schema: Schema): Schema => ({ type: "array", items: schema });
const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: "null" }] });

const dateTime = { type: "string", format: "date-time" };
const uuid = { type: "string", format: "uuid" };
const position = { type: "string", example: "1000.0000000000" };

export const publicWebhookEventTypes = [
  "list:created",
  "list:updated",
  "list:moved",
  "list:rebalanced",
  "list:deleted",
  "customField:created",
  "customField:updated",
  "customField:moved",
  "customField:rebalanced",
  "customField:deleted",
  "customFieldOption:created",
  "customFieldOption:updated",
  "customFieldOption:moved",
  "customFieldOption:rebalanced",
  "customFieldOption:deleted",
  "card:created",
  "card:updated",
  "card:moved",
  "card:rebalanced",
  "card:deleted",
  "separator:created",
  "separator:updated",
  "separator:moved",
  "separator:rebalanced",
  "separator:deleted",
  "card:customFieldValue:set",
  "card:customFieldValue:cleared",
  "card:labels:set",
  "card:assignees:set",
  "card:attachment:created",
  "card:attachment:deleted",
  "card:attachment:reaction:added",
  "card:attachment:reaction:removed",
  "card:checklist:created",
  "card:checklist:updated",
  "card:checklist:moved",
  "card:checklist:rebalanced",
  "card:checklist:deleted",
  "card:checklistItem:created",
  "card:checklistItem:updated",
  "card:checklistItem:moved",
  "card:checklistItem:rebalanced",
  "card:checklistItem:deleted",
  "cardLabel:created",
  "cardLabel:updated",
  "cardLabel:moved",
  "cardLabel:rebalanced",
  "cardLabel:deleted",
  "comment:created",
  "comment:updated",
  "comment:deleted",
  "comment:reaction:added",
  "comment:reaction:removed",
  "card:feedItem:created",
  "card:feedItem:updated",
  "card:feedItem:deleted",
  "board:created",
  "board:updated",
  "board:moved",
  "board:rebalanced",
  "board:deleted",
  "board:member:added",
  "board:member:removed",
  "boardMirror:created",
  "boardMirror:updated",
  "boardMirror:deleted",
  "workspace:updated",
  "workspace:deleted",
  "workspace:member:added",
  "workspace:member:updated",
  "workspace:member:removed",
  "user:profile:updated",
  "note:created",
  "note:updated",
  "note:moved",
  "note:rebalanced",
  "note:deleted",
  "note:locked",
  "note:unlocked",
  "agentRun:started",
  "agentRun:updated",
] as const;

function operation(input: Omit<Operation, "security"> & { public?: boolean }): Operation {
  const { public: isPublic, ...rest } = input;
  // Every operation needs a description for generated references and API catalogs to
  // classify the schema as fully documented. Richer, operation-specific descriptions
  // still override this concise baseline.
  const description = rest.description?.trim() || `${rest.summary}.`;
  // Fastify may produce additional transport-level 4xx responses (for example 413 or 415),
  // and the shared error handler normalises those to the same typed envelope.
  const responses = { default: { $ref: "#/components/responses/ApiError" }, ...rest.responses };
  return { ...rest, description, responses, ...(isPublic ? {} : { security: bearerSecurity }) };
}

function pathItem(method: HttpMethod, op: Operation): Record<HttpMethod, Operation> {
  return { [method]: op } as Record<HttpMethod, Operation>;
}

const cursorPaginationParams = [
  queryParam("limit", { type: "integer", minimum: 1, maximum: 100, default: 50 }),
  queryParam("cursor", { type: "string", minLength: 1 }, "Opaque nextCursor from the previous page."),
];

const publicApiDescription = `Kanera's public API lets you build integrations around the same workspace, board, card, separator, note, comment, attachment, activity, and external-link data that users manage in the app.

## Quickstart

1. In Kanera, open **Workspace Settings -> API** as a workspace admin or owner.
2. Create a workspace API key and copy the secret. It is shown once.
3. Send the key as a bearer token:

\`\`\`bash
curl "$KANERA_PUBLIC_API_URL/api/v1/workspaces" \\
  -H "Authorization: Bearer kanera_<env>_..."
\`\`\`

The OpenAPI document at \`/openapi.json\` is the source of truth for this reference, Scalar at \`/docs\`, Swagger UI at \`/swagger\`, and SDK generation.

## Base URL and Versioning

All REST endpoints are under \`/api/v1\` on the public API service. Signed media URLs and webhook event discovery live outside that prefix because they are operational helpers rather than workspace resources.

## Authentication

Use an API key in \`Authorization: Bearer kanera_<env>_...\` where \`<env>\` is \`live\`, \`stg\`, \`dev\`, or \`test\`. Missing or invalid keys return \`401\`; valid keys without access to a resource return \`403\`.

OAuth-capable agents can instead discover the authorization server from the MCP protected-resource metadata, complete authorization code + PKCE in the browser, and send the resulting short-lived \`kanera_oauth_...\` bearer token. Unattended workspace agents use a confidential service connection with the \`client_credentials\` grant.

There are two kinds of key:

- **Workspace keys** (created by a workspace admin) are workspace-scoped: they can only access resources in the workspace where the key was created, with powers set by the key's \`read\`/\`write\`/\`admin\` scope.
- **Personal keys** (created by any user under Account settings) act as their owner across every organisation, workspace, and board the owner can access, respecting the owner's current role at each scope; activity is attributed to the owner. Personal keys are identifiable by a \`u\` marker in the prefix: \`kanera_u_<env>_...\`.

Interactive user OAuth grants used by MCP have the same identity-wide organisation reach as personal
keys. A workspace/service OAuth connection remains pinned to its workspace. Existing resource ids
automatically select their owning organisation, so neither a personal key nor MCP needs a new login,
grant, or token when moving between organisations. For a personal-key operation without an existing
target resource, such as creating a workspace or inspecting a chosen session context, send
\`X-Kanera-Organisation-Id: <organisation UUID>\`.

## Workspace Model

Kanera is intentionally workspace-first:

- Lists are shared by every board in a workspace.
- Custom fields are shared by every board in a workspace.
- Workspace membership grants workspace-level access. Cross-organisation guests instead receive explicit access to individual boards and are not workspace members.
- External links map outside-system records to Kanera entities so sync jobs can be safely retried.

Standalone boards use the same model without exposing a workspace shell: a workspace with
\`kind="board"\` owns exactly one board and its shared lists, fields, labels, automations, templates,
webhooks, keys, and guests. These hidden workspaces are omitted from \`GET /workspaces\`, but appear in
\`GET /boards\`; a workspace-scoped key created there can still open its pinned workspace. Creating
another board is rejected. Imports started from the Kanera app populate the
existing sole board instead of creating a second one.

\`GET /workspaces\` therefore returns only workspaces the credential can access at workspace scope. It does not return the parent workspaces of boards shared with a cross-organisation guest. Use \`GET /boards\` for complete board discovery, including board-only guest access.

## Common Flows

List your workspaces, open a workspace or board, then mutate the resource you need:

\`\`\`bash
curl "$KANERA_PUBLIC_API_URL/api/v1/workspaces" \\
  -H "Authorization: Bearer $KANERA_API_KEY"

curl "$KANERA_PUBLIC_API_URL/api/v1/workspaces/$WORKSPACE_ID/boards" \\
  -H "Authorization: Bearer $KANERA_API_KEY"

# Include standalone and board-only cross-organisation guest access.
curl "$KANERA_PUBLIC_API_URL/api/v1/boards" \\
  -H "Authorization: Bearer $KANERA_API_KEY"

curl "$KANERA_PUBLIC_API_URL/api/v1/boards/$BOARD_ID/lists/$LIST_ID/cards" \\
  -X POST \\
  -H "Authorization: Bearer $KANERA_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Follow up with Acme"}'

curl "$KANERA_PUBLIC_API_URL/api/v1/cards/$CARD_ID" \\
  -X PATCH \\
  -H "Authorization: Bearer $KANERA_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"description":"Imported from CRM"}'
\`\`\`

## Pagination and Errors

List endpoints that support pagination use \`limit\` and \`before\` query parameters. Errors return JSON with a stable \`code\`, a human-readable \`message\`, and optional validation \`issues\`.

## Retries and Execution

JSON mutation endpoints accept an optional \`Idempotency-Key\` header. Reusing the same key with the same method, URL, and body within 24 hours replays the original response and sets \`Idempotency-Replayed: true\`. Reusing a key for a different request, or while its original request is still running, returns \`409\`. Keys are scoped to the authenticated credential identity. Multipart attachment uploads do not support this header.

Public API operations complete synchronously. Bounded bulk operations validate and commit atomically; Kanera does not currently expose long-running REST operations that require an asynchronous job resource or polling endpoint.

## Webhooks

Create webhook endpoints in **Workspace Settings -> API**. Kanera sends matching workspace and board events to your endpoint as JSON. Leave \`eventTypes\` empty to receive every event, or use \`/webhook-event-types\` to discover the strings you can filter on.

Each delivery includes:

- \`X-Kanera-Event-Id\`: unique event id, also present as \`payload.id\`.
- \`X-Kanera-Timestamp\`: Unix timestamp in seconds.
- \`X-Kanera-Signature\`: \`sha256=\` plus HMAC-SHA256 over \`\${timestamp}.\${rawBody}\` using the endpoint secret.

Webhook deliveries are retried up to 8 attempts. The scheduler checks queued deliveries every 10 seconds, uses exponential backoff starting at 30 seconds, and caps the delay at 1 hour. Any 2xx response marks the delivery successful; non-2xx responses and network failures are retried until attempts are exhausted.

\`\`\`ts
import crypto from "node:crypto";
import express from "express";

const app = express();

app.post("/kanera/webhook", express.raw({ type: "application/json" }), (req, res) => {
  const timestamp = req.header("X-Kanera-Timestamp") ?? "";
  const signature = req.header("X-Kanera-Signature") ?? "";
  const expected = "sha256=" + crypto
    .createHmac("sha256", process.env.KANERA_WEBHOOK_SECRET!)
    .update(\`\${timestamp}.\${req.body.toString("utf8")}\`)
    .digest("hex");

  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return res.status(401).send("invalid signature");
  }

  const event = JSON.parse(req.body.toString("utf8"));
  // Handle event.type, event.workspaceId, event.boardId, event.cardId, and event.data.
  res.sendStatus(204);
});
\`\`\``;

const webhookTagDescription = `Configure signed outgoing webhooks from **Workspace Settings -> API**, or manage them here: workspace admins manage every endpoint, and any write-capable credential can register endpoints scoped to its own connection so an agent can subscribe to events without admin authority.

Kanera sends JSON payloads with \`X-Kanera-Event-Id\`, \`X-Kanera-Timestamp\`, and \`X-Kanera-Signature\`. Verify \`X-Kanera-Signature\` as \`sha256=\` plus HMAC-SHA256 over \`\${timestamp}.\${rawBody}\` using the endpoint secret. Leave an endpoint's \`eventTypes\` empty for all events, or call \`/webhook-event-types\` to build a filtered list.`;

export const publicOpenApiDocument: Record<string, unknown> = {
  openapi: "3.0.3",
  info: {
    title: "Kanera Public API",
    version: "1.0.0",
    description: publicApiDescription,
  },
  servers: [{ url: "/api/v1", description: "Public API v1" }],
  tags: [
    { name: "Health", description: "Check whether the public API process is alive before sending integration traffic." },
    { name: "Workspaces", description: "Discover workspace-level access and manage workspace membership and boards. Board-only cross-organisation guest access is returned separately by `GET /boards`." },
    { name: "Boards", description: "Create, open, reorder, update, and remove boards. Remember that lists and custom fields belong to the workspace, not to individual boards." },
    { name: "Board Access", description: "Manage organisation-member permissions and cross-organisation guest access for boards. Standalone boards use these board-level permissions without exposing their hidden workspace roster." },
    { name: "Lists", description: "Manage the shared workflow lists for a workspace. Moving a list changes its position everywhere in that workspace." },
    { name: "Separators", description: "Manage board-owned, titled dividers inside a workflow list's mixed card lane, including exact card-or-separator positioning." },
    { name: "Automations", description: "Manage workspace-scoped rules and inspect their retained execution outcomes. Automation administration requires workspace-admin authority." },
    { name: "Notes", description: "Read and manage workspace notes and board notes, including lock/unlock behavior for collaborative editing." },
    { name: "Scratchpad", description: "The connected user's private scratchpad pages, which also serve as a personal inbox for quick capture without choosing a board. Requires a personal API key or OAuth connection; workspace-scoped keys receive 403." },
    { name: "Following", description: "The connected user's own watch and reminder state on cards and boards. Watching a card puts its activity in your notification inbox; a reminder notifies you once at a chosen time. Both are private to you, record no card activity, and need a personal API key or OAuth connection; workspace-scoped keys receive 403." },
    { name: "Cards", description: "Create and update cards, move them through workspace lists, manage checklist data, labels, assignees, completion, and custom field values." },
    { name: "Attachments", description: "Upload and read card or note media. Use URLs returned by the API as-is; signed media links should not be constructed manually." },
    { name: "Custom Fields", description: "Manage workspace-scoped custom fields that are available on cards across every board in the workspace." },
    { name: "Card Labels", description: "Manage workspace-scoped labels that can be applied to cards across boards." },
    { name: "Comments", description: "Read and write card comments, reactions, and feed items for integration notes or activity sync." },
    { name: "Activity", description: "Read audit-style activity for boards so integrations can inspect recent changes." },
    { name: "Search", description: "Search accessible live Kanera content. Agent search returns one bounded, typed stream with canonical source links." },
    {
      name: "External Links",
      description: "Durable mappings between outside-system records and Kanera entities. Use these to make sync jobs idempotent without storing integration metadata in card text.",
    },
    {
      name: "Agent Runs",
      description: "Live \"an agent is working on this\" sessions on cards. Start a run before multi-step work, heartbeat it during, and finish it with a terminal status; boards show a live chip and card detail keeps the history. Live runs without a heartbeat for 15 minutes are marked stalled.",
    },
    {
      name: "Feedback",
      description: "Kanera Cloud only. Report errors, missing capabilities and other suggestions about Kanera itself to the Kanera team.",
    },
    { name: "Media", description: "Read signed media URLs returned by API responses. Treat signed URLs as opaque and short-lived." },
    {
      name: "Webhooks",
      description: webhookTagDescription,
    },
  ],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "Kanera workspace API key",
        description: "Use `Authorization: Bearer kanera_<env>_...`.",
      },
      KaneraOAuth: {
        type: "oauth2",
        description: "Short-lived user or workspace-service OAuth tokens.",
        flows: {
          authorizationCode: {
            authorizationUrl: "/oauth/authorize",
            tokenUrl: "/oauth/token",
            scopes: {
              "kanera:read": "Read accessible Kanera project data.",
              "kanera:write": "Create and update accessible Kanera content, including supported workspace administration where the authorizing user is an administrator.",
            },
          },
          clientCredentials: {
            tokenUrl: "/oauth/token",
            scopes: {
              "kanera:read": "Read the service connection's workspace.",
              "kanera:write": "Create and update content in the service connection's workspace.",
              "kanera:admin": "Perform supported workspace-admin API operations.",
            },
          },
        },
      },
    },
    responses: {
      ApiError: { description: "An error response not otherwise listed for the operation.", content: { "application/json": { schema: ref("Error") } } },
      BadRequest: { description: "Bad request or validation error.", content: { "application/json": { schema: ref("Error") } } },
      Unauthorized: { description: "Missing or invalid bearer token.", content: { "application/json": { schema: ref("Error") } } },
      Forbidden: { description: "Authenticated principal does not have access.", content: { "application/json": { schema: ref("Error") } } },
      NotFound: { description: "Resource not found.", content: { "application/json": { schema: ref("Error") } } },
      Conflict: { description: "Resource conflict.", content: { "application/json": { schema: ref("Error") } } },
      TooManyRequests: { description: "Rate limit exceeded. Credential requests are limited per user per second and per minute, at the plan limits of the organisation that owns the board being accessed (requests without a board, such as listings, use the credential's current organisation). Requests over the per-second limit first wait in a queue of up to 10 and are served in the following second, so a per-second 429 means that queue was also full; per-minute limits reject immediately. Inspect the rate-limit response headers before retrying. When a hosted Free organisation's limit is reached, the response also includes `limit` (`apiRequestsPerSecond` or `apiRequestsPerMinute`), `max`, `organisationId`, and `upgradePlan`.", content: { "application/json": { schema: ref("Error") } } },
      Internal: { description: "Unexpected server error.", content: { "application/json": { schema: ref("Error") } } },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["code", "message"],
        properties: {
          code: { type: "string", examples: ["VALIDATION", "UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "RATE_LIMITED", "INTERNAL"] },
          message: { type: "string" },
          issues: { type: "array", items: { type: "object", additionalProperties: true } },
          reason: {
            type: "string",
            enum: [...dto.AUTH_FAILURE_REASONS],
            description: "On 401 UNAUTHORIZED: why the bearer credential was rejected.",
          },
        },
        additionalProperties: true,
      },
      Health: { type: "object", required: ["ok", "service"], properties: { ok: { type: "boolean" }, service: { type: "string" } } },
      Session: {
        type: "object",
        required: ["userId", "organisationId", "credentialKind", "organisationScope", "workspaceId", "webUrl", "timeZone", "today", "deploymentMode"],
        properties: {
          userId: uuid,
          organisationId: uuid,
          organisationName: nullable({ type: "string" }),
          organisationLogoUrl: nullable({ type: "string", format: "uri" }),
          credentialKind: { type: "string", enum: ["user", "personal", "workspace"] },
          organisationScope: { type: "string", enum: ["identity-wide", "workspace-pinned"] },
          scope: nullable({ type: "string", enum: ["read", "write", "admin"] }),
          workspaceId: nullable(uuid),
          webUrl: { type: "string", format: "uri" },
          timeZone: { type: "string", description: "IANA time zone of the credential's user (a workspace key's creator); due dates are set in this zone." },
          today: { type: "string", format: "date", description: "Today's date in timeZone." },
          deploymentMode: { type: "string", enum: ["hosted", "self_hosted"], description: "`hosted` on Kanera Cloud; Cloud-only operations such as `POST /feedback` are unavailable on `self_hosted`." },
        },
      },
      User: {
        type: "object",
        required: ["id", "clientId", "email", "displayName", "clientRole", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          clientId: uuid,
          email: { type: "string", format: "email" },
          displayName: { type: "string" },
          avatarUrl: nullable({ type: "string", format: "uri" }),
          clientRole: { type: "string", enum: ["owner", "admin", "member"] },
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      Workspace: {
        type: "object",
        required: ["id", "clientId", "name", "cardKeyPrefix", "kind", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          clientId: uuid,
          name: { type: "string" },
          cardKeyPrefix: { type: "string", pattern: "^[A-Z][A-Z0-9]{1,9}$", examples: ["PROJ"] },
          kind: { type: "string", enum: ["standard", "board"], description: "`board` identifies a hidden one-board workspace presented as a standalone board." },
          icon: nullable({ type: "string" }),
          accentColor: nullable({ type: "string" }),
          completedCardsActiveDays: { type: "integer", minimum: 0, maximum: 365 },
          inactiveCardsDays: { type: "integer", minimum: 0, maximum: 365 },
          inProgressAlertDays: {
            type: "integer",
            minimum: 0,
            maximum: 365,
            description: "Cards in progress for longer than this many days are flagged and fire `card_in_progress_too_long` automations. 0 turns this off.",
          },
          timeZone: {
            type: "string",
            examples: ["Europe/London"],
            description: "IANA time zone whose working hours (09:00-17:00, Monday to Friday) count toward cards' tracked time in progress. Defaults to the creator's time zone.",
          },
          dependenciesEnabled: {
            type: "boolean",
            description: "This workspace's own switch for dependencies (`blocks` relations). Effective only while the organisation also has dependencies on. While off, `blocks` relations are hidden and cannot be added or removed, `blockedByCount` is 0, the dependency graph is refused, and card_blocked / card_unblocked automations and events do not fire. Requests that need it return 403 `DEPENDENCIES_DISABLED`. `relates_to` relations are unaffected.",
          },
          timelineEnabled: {
            type: "boolean",
            description: "This workspace's own switch for start dates and the timeline. Effective only while the organisation also has it on. While off, `startDateLocalDate` reads as null and cannot be set, the schedule and schedule attention leave the workspace out (a board or workspace scope returns 403 `TIMELINE_DISABLED`), and start-date and scheduling automations and `schedule.*` events do not fire. Stored start dates are kept.",
          },
          inProgressEnabled: {
            type: "boolean",
            description: "This workspace's own switch for time in progress. Effective only while the organisation also has it on; each board can opt out beneath it. While off, clocks are paused (recorded time is kept) and correcting time in progress returns 403 `IN_PROGRESS_DISABLED`.",
          },
          autoQueueEnabled: {
            type: "boolean",
            description: "Auto-queue. While on, giving one of this workspace's cards a due date (or assigning someone to a dated card) adds it to each assignee's Up next queue in due-date order, and a queued card moves up on the day it is due. It never moves above cards that are in progress or already due. On by default.",
          },
          role: { type: "string", enum: ["admin", "member"] },
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      WorkspaceDetail: {
        type: "object",
        required: ["workspace", "role", "lists", "customFields", "cardLabels"],
        properties: {
          workspace: ref("Workspace"),
          role: { type: "string", enum: ["admin", "member"], description: "The credential owner's effective role for this workspace." },
          lists: arrayOf(ref("List")),
          customFields: arrayOf(ref("CustomField")),
          cardLabels: arrayOf(ref("CardLabel")),
        },
      },
      WorkspaceMember: {
        type: "object",
        required: ["workspaceId", "userId", "role"],
        properties: { workspaceId: uuid, userId: uuid, role: { type: "string", enum: ["admin", "member"] }, user: ref("User") },
        additionalProperties: true,
      },
      WorkspaceTemplateCounts: {
        type: "object",
        required: ["lists", "customFields", "labels", "checklistTemplates", "automations", "cards"],
        properties: Object.fromEntries(["lists", "customFields", "labels", "checklistTemplates", "automations", "cards"].map((section) => [section, { type: "integer", minimum: 0 }])),
      },
      WorkspaceTemplateSummary: {
        type: "object",
        required: ["id", "name", "description", "icon", "listNames", "counts", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          name: { type: "string" },
          description: { type: "string" },
          icon: { type: "string" },
          listNames: arrayOf({ type: "string" }),
          counts: ref("WorkspaceTemplateCounts"),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
      },
      WorkspaceTemplateDetail: {
        allOf: [
          ref("WorkspaceTemplateSummary"),
          { type: "object", required: ["content"], properties: { content: ref("WorkspaceTemplateContent") } },
        ],
      },
      WorkspaceTemplateOmission: {
        type: "object",
        description: "Something the template does not carry over exactly. `kind` decides which other properties are present: `automation` and `automation_step` name the rule and why it (or one step) is not saved; `mentions` keeps a comment step but turns its @mentions into plain names; `over_limit` counts items beyond a section's limit; `renamed` is an item saved under another name, because template names are unique; `completed_cards` counts cards left out because they are done.",
        required: ["kind"],
        properties: {
          kind: { type: "string", enum: ["automation", "automation_step", "mentions", "over_limit", "renamed", "completed_cards"] },
          automation: {
            type: "object",
            required: ["number", "triggerType", "target"],
            properties: {
              number: { type: "integer", description: "The rule's place in the workspace's automation list, from 1." },
              triggerType: { type: "string" },
              target: { type: ["string", "null"], description: "The list, label or field its trigger names." },
            },
          },
          actionType: { type: "string" },
          reason: { type: "string", enum: ["people", "webhook", "missing_item", "no_steps"] },
          section: { type: "string" },
          count: { type: "integer" },
          limit: { type: "integer" },
          from: { type: "string" },
          to: { type: "string" },
        },
      },
      WorkspaceTemplatePreview: {
        type: "object",
        required: ["counts", "leftOut"],
        properties: { counts: ref("WorkspaceTemplateCounts"), leftOut: arrayOf(ref("WorkspaceTemplateOmission")) },
      },
      SavedWorkspaceTemplate: {
        type: "object",
        required: ["template", "leftOut"],
        properties: { template: ref("WorkspaceTemplateSummary"), leftOut: arrayOf(ref("WorkspaceTemplateOmission")) },
      },
      CreatedWorkspace: {
        allOf: [
          ref("Workspace"),
          {
            type: "object",
            properties: {
              initialBoard: ref("Board"),
            },
          },
        ],
        description: "The created workspace. When kind is `board`, `initialBoard` is the standalone board and supplies the board id to open next.",
      },
      AgentRun: {
        type: "object",
        required: ["id", "workspaceId", "boardId", "cardId", "userId", "agentGrantId", "agentName", "status", "title", "summary", "now", "steps", "externalUrl", "startedAt", "heartbeatAt", "endedAt", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          boardId: uuid,
          cardId: uuid,
          userId: { ...uuid, description: "The person the agent acts for." },
          agentGrantId: nullable({ ...uuid, description: "OAuth grant of the connected agent; null for API-key callers." }),
          agentName: { type: "string" },
          status: { type: "string", enum: ["running", "blocked", "succeeded", "failed", "cancelled", "stalled"], description: "running/blocked are live; succeeded/failed/cancelled are terminal and immutable; stalled is set by Kanera when a live run stops heartbeating, and any later update sets it back to running unless it sends another status." },
          title: { type: "string" },
          summary: nullable({ type: "string", description: "Latest milestone note, or the outcome once the run has ended." }),
          now: nullable({ type: "string", description: "What the agent is doing right now. Overwritten in place, never kept as history, and cleared by a newer summary, a status change or the end of the run." }),
          steps: arrayOf(ref("AgentRunStep")),
          externalUrl: nullable({ type: "string", format: "uri" }),
          startedAt: dateTime,
          heartbeatAt: dateTime,
          endedAt: nullable(dateTime),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
      },
      AgentRunStep: {
        type: "object",
        required: ["id", "title", "status", "agent", "detail", "attempts"],
        properties: {
          id: uuid,
          title: { type: "string" },
          status: { type: "string", enum: ["pending", "running", "done", "failed", "skipped"] },
          agent: nullable({ type: "string", description: "The subagent doing this step. The step belongs to the nearest earlier step without an agent." }),
          detail: nullable({ type: "string" }),
          attempts: arrayOf({
            type: "object",
            required: ["startedAt", "endedAt", "status"],
            properties: {
              startedAt: dateTime,
              endedAt: nullable(dateTime),
              status: { type: "string", enum: ["running", "done", "failed", "skipped"] },
            },
          }),
        },
        description: "Kanera stamps ids and attempt times. Restarting a failed step adds an attempt.",
      },
      AgentRunStepInput: {
        type: "object",
        required: ["title", "status"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 120, description: "Keep the title unchanged between updates; it identifies the step." },
          status: { type: "string", enum: ["pending", "running", "done", "failed", "skipped"] },
          agent: nullable({ type: "string", minLength: 1, maxLength: 80, description: "Name of the subagent doing this step, listed after the step it helps with." }),
          detail: nullable({ type: "string", maxLength: 200, description: "Short state, such as \"13 of 15 checks passed\"." }),
        },
      },
      AgentRunUpdatesResponse: {
        type: "object",
        required: ["updates"],
        properties: {
          updates: arrayOf({
            type: "object",
            required: ["id", "summary", "status", "stepId", "createdAt"],
            properties: { id: uuid, summary: { type: "string" }, status: { type: "string", enum: ["running", "blocked", "succeeded", "failed", "cancelled", "stalled"] }, stepId: nullable(uuid), createdAt: dateTime },
          }),
        },
      },
      AgentRunsResponse: {
        type: "object",
        required: ["runs"],
        properties: { runs: arrayOf(ref("AgentRun")) },
      },
      StartAgentRunBody: {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          summary: { type: "string", maxLength: 4000 },
          now: nullable({ type: "string", maxLength: 300 }),
          steps: { type: "array", maxItems: 30, items: ref("AgentRunStepInput") },
          externalUrl: nullable({ type: "string", format: "uri", maxLength: 2000, description: "Where a person can watch or resume the work (a PR, session log, chat thread)." }),
        },
      },
      ReportFeedbackBody: {
        type: "object",
        required: ["kind", "summary", "details"],
        properties: {
          kind: { type: "string", enum: ["error", "improvement", "other"] },
          summary: { type: "string", minLength: 1, maxLength: 200 },
          details: { type: "string", minLength: 1, maxLength: 8000, description: "What happened or what would help, with steps or the exact error where relevant." },
          tool: { type: "string", minLength: 1, maxLength: 100, description: "MCP tool or API operation involved, if any." },
          agent: { type: "string", minLength: 1, maxLength: 200, description: "Agent or host name and model, if known." },
        },
      },
      UpdateAgentRunBody: {
        type: "object",
        description: "Every field is optional; an empty body is a heartbeat.",
        properties: {
          status: { type: "string", enum: ["running", "blocked", "succeeded", "failed", "cancelled", "stalled"] },
          title: { type: "string", minLength: 1, maxLength: 200 },
          summary: nullable({ type: "string", maxLength: 4000, description: "A milestone for the card's history. Each changed summary is kept, so send one only when something changed." }),
          now: nullable({ type: "string", maxLength: 300, description: "What is happening right now. Replaces the previous value and is never kept as history." }),
          steps: { type: "array", maxItems: 30, items: ref("AgentRunStepInput"), description: "The whole step list; replaces the previous one." },
          externalUrl: nullable({ type: "string", format: "uri", maxLength: 2000 }),
        },
      },
      ExternalLink: {
        type: "object",
        required: ["id", "workspaceId", "provider", "externalType", "externalId", "entityType", "entityId", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          provider: { type: "string", examples: ["trello", "github", "linear"] },
          externalType: { type: "string", examples: ["card", "comment", "issue"] },
          externalId: { type: "string" },
          entityType: { type: "string", enum: ["card", "comment", "cardAttachment", "cardChecklist", "cardChecklistItem"] },
          entityId: uuid,
          createdAt: dateTime,
          updatedAt: dateTime,
        },
      },
      Board: {
        type: "object",
        required: ["id", "workspaceId", "name", "position", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          name: { type: "string" },
          description: nullable({ type: "string" }),
          icon: nullable({ type: "string" }),
          iconColor: nullable({ type: "string" }),
          backgroundGradient: nullable({ type: "string" }),
          inProgressEnabled: { type: "boolean", description: "Board tracking preference. The owning organisation and workspace must also enable in progress." },
          inProgressResumedAt: nullable({ type: "string", format: "date-time" }),
          standaloneGroupId: nullable(uuid),
          position,
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      BoardMember: {
        type: "object",
        required: ["boardId", "userId", "role", "assignedItemsOnly"],
        properties: {
          boardId: uuid,
          userId: uuid,
          role: { type: "string", enum: ["editor", "observer"] },
          assignedItemsOnly: { type: "boolean" },
          pinned: { type: "boolean", description: "Inherited administrators are pinned and cannot be changed or removed through board permission methods." },
          accessSource: nullable({ type: "string", enum: ["organisation_owner", "organisation_admin", "workspace_admin"], description: "Why a pinned member has access; null for an explicit board grant." }),
          email: { type: "string", format: "email" },
          displayName: { type: "string" },
          avatarUrl: nullable({ type: "string", format: "uri" }),
          lastOnlineAt: nullable(dateTime),
          clientId: uuid,
        },
        additionalProperties: true,
      },
      BoardMemberCandidate: {
        type: "object",
        required: ["userId", "email", "displayName", "clientId"],
        properties: {
          userId: uuid,
          email: { type: "string", format: "email" },
          displayName: { type: "string" },
          avatarUrl: nullable({ type: "string", format: "uri" }),
          lastOnlineAt: nullable(dateTime),
          clientId: uuid,
          isGuest: { type: "boolean", description: "True for someone outside the organisation who already holds another board in it. Adding them may use a paid guest seat." },
        },
        additionalProperties: true,
      },
      BoardInvite: {
        type: "object",
        required: ["id", "kind", "email", "role", "assignedItemsOnly", "expiresAt", "createdAt"],
        properties: {
          id: uuid,
          kind: { type: "string", enum: ["guest", "member"], description: "guest: an email invitation for someone outside the organisation. member: an organisation invite." },
          email: nullable({ type: "string", format: "email", description: "Null for a reusable organisation invite link." }),
          role: { type: "string", enum: ["editor", "observer"] },
          assignedItemsOnly: { type: "boolean" },
          expiresAt: nullable(dateTime),
          createdAt: dateTime,
        },
        additionalProperties: false,
      },
      BoardMemberCandidates: {
        type: "object",
        required: ["scope", "members"],
        properties: {
          scope: { type: "string", enum: ["workspace", "organisation"] },
          members: arrayOf(ref("BoardMemberCandidate")),
        },
        additionalProperties: false,
      },
      StandaloneBoardGuestInvitationBody: {
        type: "object",
        required: ["boardId", "email"],
        properties: {
          boardId: uuid,
          email: { type: "string", format: "email" },
          role: { type: "string", enum: ["editor", "observer"], default: "editor" },
          assignedItemsOnly: { type: "boolean", default: false },
          expiresInDays: nullable({ type: "integer", minimum: 1, maximum: 365 }),
        },
        additionalProperties: false,
      },
      StandaloneBoardGuests: {
        type: "object",
        description: "Accepted cross-organisation guests and pending invitations for the boards in a workspace. A standalone workspace contains exactly one board.",
        required: ["boards", "acceptedGuests", "pendingInvites"],
        properties: {
          boards: arrayOf({
            type: "object",
            required: ["id", "name", "position"],
            properties: {
              id: uuid,
              name: { type: "string" },
              icon: nullable({ type: "string" }),
              iconColor: nullable({ type: "string" }),
              position,
            },
            additionalProperties: true,
          }),
          acceptedGuests: arrayOf(ref("BoardMember")),
          pendingInvites: arrayOf({ type: "object", additionalProperties: true }),
        },
        additionalProperties: true,
      },
      BoardDetail: {
        type: "object",
        required: ["board", "lists", "separators", "customFields", "cardLabels", "members"],
        properties: {
          board: ref("Board"),
          lists: arrayOf(ref("List")),
          cards: arrayOf(ref("Card")),
          separators: arrayOf(ref("BoardSeparator")),
          cardPage: {
            type: "object",
            required: ["offset", "limit", "hasMore"],
            properties: {
              offset: { type: "integer", minimum: 0 },
              limit: { type: "integer", minimum: 1, maximum: 100 },
              hasMore: { type: "boolean" },
            },
            additionalProperties: false,
          },
          customFields: arrayOf(ref("CustomField")),
          cardLabels: arrayOf(ref("CardLabel")),
          members: arrayOf(ref("User")),
        },
        additionalProperties: true,
      },
      List: {
        type: "object",
        required: ["id", "workspaceId", "name", "position", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          name: { type: "string" },
          position,
          inProgress: {
            type: "boolean",
            description: "An In progress list: work in it is actively happening. A card entering one starts an in-progress stint (`Card.inProgressSince`); its time accumulates in `Card.inProgressSeconds`.",
          },
          archivedAt: nullable(dateTime),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      BoardSeparator: {
        type: "object",
        required: ["id", "boardId", "listId", "title", "color", "position", "createdById", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          boardId: uuid,
          listId: uuid,
          title: { type: "string", maxLength: 500 },
          color: nullable({ type: "string" }),
          position,
          createdById: uuid,
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: false,
      },
      Card: {
        type: "object",
        required: ["id", "workspaceId", "organisationKey", "number", "key", "boardId", "listId", "title", "position", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          organisationKey: { type: "string", pattern: CLIENT_ROUTE_KEY_PATTERN.source, examples: ["0123456789ABCDEF"] },
          number: { type: "integer", minimum: 1 },
          key: { type: "string", pattern: "^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$", examples: ["PROJ-123"] },
          boardId: uuid,
          listId: uuid,
          title: { type: "string" },
          description: nullable({ type: "string" }),
          url: { type: "string", format: "uri" },
          position,
          completedAt: nullable(dateTime),
          archivedAt: nullable(dateTime),
          dueDateLocalDate: nullable({ type: "string", format: "date" }),
          dueDateSlot: nullable({ type: "string", enum: [...CARD_DUE_DATE_SLOTS] }),
          startDateLocalDate: nullable({
            type: "string",
            format: "date",
            description: "Planned start as a calendar date, never after `dueDateLocalDate`. A start sent after the due date is rejected with 400; moving the due date before the start pulls the start to the new due date. Clearing the due date keeps the start.",
          }),
          inProgressSince: nullable({
            ...dateTime,
            description: "Start of the card's running in-progress stint: set while the card is open, not archived and in an In progress list; null otherwise. Moving between in-progress lists keeps the start; leaving them, completing or archiving the card ends the stint and banks it into `inProgressSeconds`.",
          }),
          inProgressSeconds: {
            type: "integer",
            minimum: 0,
            description: "Tracked seconds from finished in-progress stints. Only working time counts: 09:00-17:00, Monday to Friday, in the workspace's `timeZone`. A running stint adds its working time since `inProgressSince`.",
          },
          recurrence: nullable({ ...ref("CardRecurrence"), description: "The card's repeat rule, or null when it does not repeat. When the next card is created the rule moves to it, so only the latest card of a series carries it." }),
          createdAt: dateTime,
          updatedAt: dateTime,
          blockedByCount: {
            type: "integer",
            minimum: 0,
            description: "On board and work card listings: open (not completed, not archived) cards that block this one, including blockers on boards the caller cannot open. Omitted when zero, and not part of a single card read; use the card's relations for the blockers themselves.",
          },
        },
        additionalProperties: true,
      },
      CardDetail: {
        type: "object",
        description: "A card plus assignees, labels, custom field values, checklists, attachments, comments, relations, and activity metadata.",
        allOf: [ref("Card")],
        properties: {
          revision: {
            type: "string",
            description: "Card-local revision as a decimal integer string. Every write to the card or one of its detail rows (checklists, attachments, comments, fields, labels, assignees, relations, links, activity) advances it; reads never do. Compare numerically. The same value is sent as the X-Card-Revision header beside a weak ETag, which If-None-Match can validate for a 304.",
          },
        },
        additionalProperties: true,
      },
      CardRelation: {
        type: "object",
        description: "A typed relation from the requested card's point of view. `blocks`: this card blocks `card`. `blocked_by`: `card` blocks this card. `relates_to`: symmetric.",
        required: ["id", "direction", "card", "createdAt"],
        properties: {
          id: uuid,
          direction: { type: "string", enum: ["blocks", "blocked_by", "relates_to"] },
          createdAt: dateTime,
          card: {
            type: "object",
            required: ["id", "organisationKey", "key", "title", "boardId", "boardName", "listName", "completedAt", "archivedAt", "labels", "assignees"],
            properties: {
              id: uuid,
              organisationKey: { type: "string" },
              key: { type: "string" },
              title: { type: "string" },
              boardId: uuid,
              boardName: { type: "string" },
              listName: { type: "string" },
              completedAt: nullable(dateTime),
              archivedAt: nullable(dateTime),
              labels: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "name", "color"],
                  properties: { id: uuid, name: { type: "string" }, color: nullable({ type: "string" }) },
                },
              },
              assignees: {
                type: "array",
                items: {
                  type: "object",
                  required: ["userId", "displayName", "avatarUrl"],
                  properties: { userId: uuid, displayName: { type: "string" }, avatarUrl: nullable({ type: "string" }) },
                },
              },
            },
          },
        },
        additionalProperties: true,
      },
      CardRelations: {
        type: "object",
        required: ["relations", "hiddenBlockerCount"],
        properties: {
          relations: arrayOf(ref("CardRelation")),
          hiddenBlockerCount: { type: "integer", description: "Open blockers on cards the caller cannot open. They are counted but never listed." },
        },
      },
      DependencyGraphCard: {
        type: "object",
        description: "A card on the dependency map. Optional fields are omitted when empty, zero or null.",
        required: ["id", "workspaceId", "organisationKey", "number", "key", "boardId", "listId", "title", "position", "createdAt", "updatedAt", "url", "inScope"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          organisationKey: { type: "string" },
          number: { type: "integer", minimum: 1 },
          key: { type: "string", examples: ["PROJ-123"] },
          boardId: uuid,
          listId: uuid,
          title: { type: "string" },
          position,
          url: { type: "string", format: "uri" },
          inScope: { type: "boolean", description: "True for cards the request scoped (on the board, in the workspace, or among `cardIds`); false for cards a chain pulled in from elsewhere." },
          completedAt: dateTime,
          dueDateLocalDate: { type: "string", format: "date" },
          dueDateSlot: { type: "string", enum: [...CARD_DUE_DATE_SLOTS] },
          startDateLocalDate: { type: "string", format: "date", description: "Planned start; never after `dueDateLocalDate`." },
          inProgressSince: dateTime,
          blockedByCount: { type: "integer", minimum: 1, description: "Open blockers of this card, including blockers on boards the caller cannot open. Blockers counted here but missing from `edges` are private to the caller or beyond the map's edge." },
          labelIds: arrayOf(uuid),
          assigneeIds: arrayOf(uuid),
          customFieldValues: {
            ...arrayOf({
              type: "object",
              required: ["cardId", "fieldId", "updatedAt"],
              properties: {
                cardId: uuid,
                fieldId: uuid,
                updatedAt: dateTime,
                valueText: { type: "string" },
                valueNumber: { type: "string", description: "Decimal as a string." },
                valueCheckbox: { type: "boolean" },
                valueDate: { type: "string", format: "date" },
                valueUrl: { type: "string" },
                valueOptionIds: arrayOf(uuid),
                valueUserIds: arrayOf(uuid),
              },
              additionalProperties: false,
            }),
            description: "Values of the fields in the map's `customFields` only; the one typed column that is set is present.",
          },
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      DependencyGraph: {
        type: "object",
        required: ["cards", "edges", "boards", "lists", "labels", "people", "customFields", "truncated"],
        properties: {
          cards: arrayOf(ref("DependencyGraphCard")),
          edges: {
            ...arrayOf({
              type: "object",
              required: ["id", "sourceCardId", "targetCardId", "kind"],
              properties: {
                id: uuid,
                sourceCardId: { ...uuid, description: "For `blocks`, the blocker." },
                targetCardId: { ...uuid, description: "For `blocks`, the blocked card." },
                kind: { type: "string", enum: ["blocks", "relates_to"] },
              },
              additionalProperties: false,
            }),
            description: "Relations whose two cards are both on the map, ordered by id.",
          },
          boards: arrayOf({ type: "object", required: ["id", "name", "icon", "iconColor", "canEdit"], properties: { id: uuid, name: { type: "string" }, icon: nullable({ type: "string" }), iconColor: nullable({ type: "string" }), canEdit: { type: "boolean", description: "Whether the caller may add and remove dependencies of this board's cards. Always false for a read-only credential." } }, additionalProperties: false }),
          lists: arrayOf({ type: "object", required: ["id", "name"], properties: { id: uuid, name: { type: "string" } }, additionalProperties: false }),
          labels: arrayOf({ type: "object", required: ["id", "name", "color"], properties: { id: uuid, name: { type: "string" }, color: nullable({ type: "string" }) }, additionalProperties: false }),
          people: arrayOf({ type: "object", required: ["userId", "displayName", "avatarUrl"], properties: { userId: uuid, displayName: { type: "string" }, avatarUrl: nullable({ type: "string" }) }, additionalProperties: false }),
          customFields: {
            ...arrayOf(ref("CustomField")),
            description: "Active custom fields shown on card faces (`showOnCard`) in the workspaces of cards on the map, with their select options.",
          },
          truncated: { type: "boolean", description: "The walk stopped at 400 cards; the map is a partial view of the chains it reached." },
        },
        additionalProperties: false,
      },
      ScheduleConflict: {
        type: "object",
        description: "An open blocker planned to finish on or after this card's planned start.",
        required: ["kind", "edgeId", "blockerId", "days"],
        properties: {
          kind: { type: "string", enum: ["blockerFinishesAfterStart"] },
          edgeId: uuid,
          blockerId: uuid,
          days: { type: "integer", minimum: 1, description: "Working days the card would have to move right for the blocker to finish first." },
        },
        additionalProperties: false,
      },
      ScheduleCard: {
        type: "object",
        description: "One open card with the engine's verdict beside the dates the card itself holds. All dates are YYYY-MM-DD; durations and slack are working days (Monday to Friday).",
        required: ["id", "key", "title", "url", "boardId", "listId", "labelIds", "assigneeIds", "plannedStart", "plannedEnd", "durationDays", "earliestStart", "earliestFinish", "latestStart", "latestFinish", "slackDays", "critical", "conflicts", "blockerIds", "dependentIds"],
        properties: {
          id: uuid,
          key: { type: "string", examples: ["PROJ-123"] },
          title: { type: "string" },
          url: { type: "string", format: "uri" },
          boardId: uuid,
          listId: uuid,
          labelIds: arrayOf(uuid),
          assigneeIds: arrayOf(uuid),
          plannedStart: nullable({ type: "string", format: "date", description: "Start of the planned bar: the start date, else the due date. Null when the card has neither." }),
          plannedEnd: nullable({ type: "string", format: "date", description: "End of the planned bar: the due date, else the start date." }),
          durationDays: { type: "integer", minimum: 1, description: "Working days the bar covers, inclusive; a point is one day." },
          earliestStart: nullable({ type: "string", format: "date", description: "Forward pass: the earliest this card can start given its blockers. Never before the planned start." }),
          earliestFinish: nullable({ type: "string", format: "date" }),
          latestStart: nullable({ type: "string", format: "date", description: "Backward pass: the latest this card can start without delaying the end of its chain." }),
          latestFinish: nullable({ type: "string", format: "date" }),
          slackDays: nullable({ type: "integer", minimum: 0, description: "Working days this card can slip without delaying its chain. Null for a card nothing anchors." }),
          critical: { type: "boolean", description: "On the critical path: chained to at least one other open card and without slack." },
          conflicts: arrayOf(ref("ScheduleConflict")),
          blockerIds: { ...arrayOf(uuid), description: "Open blockers among the returned cards." },
          dependentIds: { ...arrayOf(uuid), description: "Open cards among the returned cards that this one blocks." },
        },
        additionalProperties: false,
      },
      ScheduleSummary: {
        type: "object",
        description: "The engine's view of the whole scope, in a project manager's words.",
        required: ["scheduledCount", "unscheduledCount", "conflictCount", "criticalCount", "range", "projectedFinish", "latestDue", "slipDays"],
        properties: {
          scheduledCount: { type: "integer", description: "Open cards with at least one date." },
          unscheduledCount: { type: "integer", description: "Open cards with neither date; listed, but they take no part in the schedule." },
          conflictCount: { type: "integer", description: "Open cards with at least one conflict." },
          criticalCount: { type: "integer" },
          range: nullable({ type: "object", required: ["start", "end"], properties: { start: { type: "string", format: "date" }, end: { type: "string", format: "date" } }, additionalProperties: false, description: "Earliest planned start and latest planned or earliest finish over the dated cards." }),
          projectedFinish: nullable({ type: "string", format: "date", description: "When the critical chain is expected to finish: the latest earliest-finish over the critical cards, or over every dated card when nothing is chained." }),
          latestDue: nullable({ type: "string", format: "date", description: "The latest due date among the open dated cards: what the plan promised." }),
          slipDays: { type: "integer", minimum: 0, description: "Working days `projectedFinish` lands after `latestDue`; 0 when the plan still holds." },
        },
        additionalProperties: false,
      },
      Schedule: {
        type: "object",
        required: ["cards", "edges", "criticalEdgeIds", "summary", "boards", "lists", "labels", "people", "truncated"],
        properties: {
          cards: arrayOf(ref("ScheduleCard")),
          edges: {
            ...arrayOf({ type: "object", required: ["id", "sourceCardId", "targetCardId"], properties: { id: uuid, sourceCardId: { ...uuid, description: "The blocker." }, targetCardId: { ...uuid, description: "The blocked card." } }, additionalProperties: false }),
            description: "`blocks` relations whose two cards are both in `cards`, ordered by id.",
          },
          criticalEdgeIds: { ...arrayOf(uuid), description: "Edges on the critical path: both ends critical, with the blocker finishing right before the blocked card starts." },
          summary: ref("ScheduleSummary"),
          boards: arrayOf({ type: "object", required: ["id", "name", "icon", "iconColor"], properties: { id: uuid, name: { type: "string" }, icon: nullable({ type: "string" }), iconColor: nullable({ type: "string" }) }, additionalProperties: false }),
          lists: arrayOf({ type: "object", required: ["id", "name"], properties: { id: uuid, name: { type: "string" } }, additionalProperties: false }),
          labels: arrayOf({ type: "object", required: ["id", "name", "color"], properties: { id: uuid, name: { type: "string" }, color: nullable({ type: "string" }) }, additionalProperties: false }),
          people: arrayOf({ type: "object", required: ["userId", "displayName", "avatarUrl"], properties: { userId: uuid, displayName: { type: "string" }, avatarUrl: nullable({ type: "string" }) }, additionalProperties: false }),
          truncated: { type: "boolean", description: "Reserved for partial responses; complete schedules currently return false." },
        },
        additionalProperties: false,
      },
      ScheduleHealth: {
        type: "object",
        description: "Schedule health for one board: the counts a manager scans before opening the chart. Zeroes and nulls for a board with no open `blocks` edge and no card with both dates.",
        required: ["conflictCount", "criticalCount", "projectedFinish", "latestDue", "slipDays"],
        properties: {
          conflictCount: { type: "integer" },
          criticalCount: { type: "integer" },
          projectedFinish: nullable({ type: "string", format: "date" }),
          latestDue: nullable({ type: "string", format: "date" }),
          slipDays: { type: "integer", minimum: 0 },
        },
        additionalProperties: false,
      },
      ScheduleAttentionCard: {
        type: "object",
        required: ["id", "key", "title", "url", "boardId", "boardName", "listId", "plannedStart", "plannedEnd", "slackDays", "critical", "conflicts"],
        properties: {
          id: uuid,
          key: { type: "string" },
          title: { type: "string" },
          url: { type: "string", format: "uri" },
          boardId: uuid,
          boardName: { type: "string" },
          listId: uuid,
          plannedStart: nullable({ type: "string", format: "date" }),
          plannedEnd: nullable({ type: "string", format: "date" }),
          slackDays: nullable({ type: "integer", minimum: 0 }),
          critical: { type: "boolean" },
          conflicts: arrayOf({
            type: "object",
            required: ["blockerId", "blockerKey", "blockerTitle", "days"],
            properties: { blockerId: uuid, blockerKey: { type: "string" }, blockerTitle: { type: "string" }, days: { type: "integer", minimum: 1 } },
            additionalProperties: false,
          }),
        },
        additionalProperties: false,
      },
      ScheduleAttention: {
        type: "object",
        required: ["conflicts", "critical", "lateToStart", "truncated"],
        properties: {
          conflicts: { ...arrayOf(ref("ScheduleAttentionCard")), description: "Your open cards with at least one scheduling conflict, soonest planned start first." },
          critical: { ...arrayOf(ref("ScheduleAttentionCard")), description: "Your open critical-path cards without a conflict, soonest planned end first." },
          lateToStart: {
            ...arrayOf({
              type: "object",
              required: ["id", "key", "title", "url", "boardId", "boardName", "listId", "startDate", "dueDate"],
              properties: { id: uuid, key: { type: "string" }, title: { type: "string" }, url: { type: "string", format: "uri" }, boardId: uuid, boardName: { type: "string" }, listId: uuid, startDate: { type: "string", format: "date" }, dueDate: nullable({ type: "string", format: "date" }) },
              additionalProperties: false,
            }),
            description: "Your open cards whose planned start is before today but that have never been in progress, earliest start first. Only for workspaces that track time in progress and have an in-progress list; overdue cards are left out.",
          },
          truncated: { type: "boolean", description: "Reserved for incomplete evaluations; section limits do not truncate the underlying schedule." },
        },
        additionalProperties: false,
      },
      CardAttachment: {
        type: "object",
        required: ["id", "cardId", "fileName", "mimeType", "byteSize", "url", "createdAt"],
        properties: {
          id: uuid,
          cardId: uuid,
          fileName: { type: "string" },
          mimeType: { type: "string" },
          byteSize: { type: "integer" },
          url: { type: "string", format: "uri" },
          thumbnailUrl: nullable({ type: "string", format: "uri" }),
          coverImageUrl: nullable({ type: "string", format: "uri" }),
          createdAt: dateTime,
        },
        additionalProperties: true,
      },
      CustomField: {
        type: "object",
        required: ["id", "workspaceId", "name", "type", "position", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          name: { type: "string" },
          icon: { type: "string" },
          type: { type: "string", enum: ["text", "number", "checkbox", "select", "date", "url", "user"] },
          allowMultiple: { type: "boolean" },
          position,
          archivedAt: nullable(dateTime),
          createdAt: dateTime,
          updatedAt: dateTime,
          options: arrayOf(ref("CustomFieldOption")),
        },
        additionalProperties: true,
      },
      CustomFieldOption: {
        type: "object",
        required: ["id", "fieldId", "label", "position", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          fieldId: uuid,
          label: { type: "string" },
          color: nullable({ type: "string" }),
          position,
          archivedAt: nullable(dateTime),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      CustomFieldValue: {
        type: "object",
        properties: {
          cardId: uuid,
          fieldId: uuid,
          value: nullable({ oneOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }] }),
        },
        additionalProperties: true,
      },
      CardLabel: {
        type: "object",
        required: ["id", "workspaceId", "name", "position", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          name: { type: "string" },
          color: nullable({ type: "string" }),
          position,
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      Checklist: {
        type: "object",
        required: ["id", "cardId", "parentItemId", "title", "position", "items"],
        properties: {
          id: uuid,
          cardId: uuid,
          parentItemId: nullable({ ...uuid, description: "Owning top-level checklist item for a one-level sub-checklist; null for a card-level checklist." }),
          title: { type: "string" },
          position,
          items: arrayOf(ref("ChecklistItem")),
        },
        additionalProperties: true,
      },
      CreatedChecklist: {
        description: "The created checklist with its initial items, plus every sub-checklist created under those items (each names its owning item in parentItemId).",
        allOf: [
          ref("Checklist"),
          { type: "object", required: ["subChecklists"], properties: { subChecklists: arrayOf(ref("Checklist")) } },
        ],
      },
      CreatedChecklistItem: {
        description: "A created checklist item plus the sub-checklists created under it in the same request.",
        allOf: [
          ref("ChecklistItem"),
          { type: "object", required: ["subChecklists"], properties: { subChecklists: arrayOf(ref("Checklist")) } },
        ],
      },
      ChecklistItem: {
        type: "object",
        required: ["id", "checklistId", "text", "description", "position", "assigneeId", "dueDateLocalDate", "dueDateSlot", "dueDateTimezone", "completedAt", "completedById", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          checklistId: uuid,
          text: { type: "string" },
          description: nullable({ type: "string", description: "Markdown detail for a top-level item. Sub-checklist leaf items always return null." }),
          position,
          assigneeId: nullable(uuid),
          dueDateLocalDate: nullable({ type: "string", format: "date" }),
          dueDateSlot: nullable({ type: "string", enum: [...CARD_DUE_DATE_SLOTS] }),
          dueDateTimezone: nullable({ type: "string" }),
          completedAt: nullable(dateTime),
          completedById: nullable(uuid),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      ScratchpadNote: {
        type: "object",
        required: ["id", "userId", "clientId", "title", "content", "position", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          userId: uuid,
          clientId: uuid,
          title: { type: "string" },
          content: { type: "string", description: "Markdown content. Captured items are `- [ ]` task lines." },
          position,
          createdAt: dateTime,
          updatedAt: dateTime,
        },
      },
      ScratchpadCapture: {
        type: "object",
        required: ["note", "created", "item"],
        properties: {
          note: ref("ScratchpadNote"),
          created: { type: "boolean", description: "Whether the target page was created by this capture." },
          item: { type: "string", description: "The Markdown task line that was appended." },
        },
      },
      Note: {
        type: "object",
        required: ["id", "workspaceId", "boardId", "parentNoteId", "scope", "ownerId", "lastEditedById", "lastEditedByName", "title", "content", "position", "createdAt", "lastEditedAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          boardId: nullable(uuid),
          parentNoteId: nullable(uuid),
          scope: { type: "string", enum: ["personal", "team"], description: "Personal notes are visible only to their owner." },
          ownerId: uuid,
          lastEditedById: uuid,
          lastEditedByName: { type: "string" },
          lastEditedByAvatarUrl: nullable({ type: "string", format: "uri" }),
          title: { type: "string" },
          content: { type: "string", description: "Markdown content. Ordinary and Kanera-internal links can be added here." },
          icon: nullable({ type: "string" }),
          color: nullable({ type: "string" }),
          position,
          editingUserId: nullable(uuid),
          editingExpiresAt: nullable(dateTime),
          createdAt: dateTime,
          lastEditedAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      NoteAttachment: {
        type: "object",
        required: ["id", "noteId", "fileName", "mimeType", "byteSize", "url", "source", "createdAt", "uploadedById", "uploadedByName"],
        properties: {
          id: uuid,
          noteId: uuid,
          fileName: { type: "string" },
          mimeType: { type: "string" },
          byteSize: { type: "integer" },
          url: { type: "string", format: "uri" },
          source: { type: "string", enum: ["description", "attachment"] },
          createdAt: dateTime,
          uploadedById: uuid,
          uploadedByName: { type: "string" },
          uploadedByAvatarUrl: nullable({ type: "string", format: "uri" }),
        },
        additionalProperties: true,
      },
      NoteMoveResult: {
        type: "object",
        required: ["id", "parentNoteId", "position"],
        properties: {
          id: uuid,
          parentNoteId: nullable(uuid),
          position,
        },
        additionalProperties: false,
      },
      NoteBacklinks: {
        type: "object",
        required: ["backlinks"],
        properties: { backlinks: { type: "array", items: { type: "object", additionalProperties: true } } },
        additionalProperties: false,
      },
      Comment: {
        type: "object",
        required: ["id", "cardId", "authorId", "authorKind", "apiKeyId", "apiKeyName", "agentName", "authorName", "authorAvatarUrl", "body", "editedAt", "reactions", "createdAt"],
        properties: {
          id: uuid,
          cardId: uuid,
          authorId: uuid,
          authorKind: { type: "string", enum: ["user", "apiKey", "agent", "system"], description: "`agent` marks a comment an AI agent wrote for `authorId` through an interactive OAuth connection; the person owns it, `agentName` says which agent wrote it." },
          apiKeyId: nullable(uuid),
          apiKeyName: nullable({ type: "string" }),
          agentName: nullable({ type: "string" }),
          authorName: { type: "string" },
          authorAvatarUrl: nullable({ type: "string" }),
          body: { type: "string" },
          editedAt: nullable(dateTime),
          reactions: arrayOf({ type: "object", additionalProperties: true }),
          createdAt: dateTime,
        },
        additionalProperties: true,
      },
      ContentQueryComment: {
        type: "object",
        required: ["id", "cardId", "authorId", "authorKind", "apiKeyId", "apiKeyName", "agentName", "authorName", "body", "editedAt", "createdAt"],
        properties: {
          id: uuid,
          cardId: uuid,
          authorId: uuid,
          authorKind: { type: "string", enum: ["user", "apiKey", "agent", "system"] },
          apiKeyId: nullable(uuid),
          apiKeyName: nullable({ type: "string" }),
          agentName: nullable({ type: "string" }),
          authorName: { type: "string" },
          body: { type: "string" },
          editedAt: nullable(dateTime),
          createdAt: dateTime,
        },
        additionalProperties: false,
      },
      CommentPage: { type: "object", required: ["items", "nextCursor"], properties: { items: arrayOf(ref("Comment")), nextCursor: nullable({ type: "string" }) }, additionalProperties: true },
      ActivityEvent: {
        type: "object",
        required: ["id", "entityType", "entityId", "action", "createdAt"],
        properties: {
          id: uuid,
          entityType: { type: "string" },
          entityId: uuid,
          action: { type: "string" },
          actorId: nullable(uuid),
          actorKind: { type: "string", enum: ["user", "apiKey"] },
          apiKeyId: nullable(uuid),
          apiKeyName: nullable({ type: "string" }),
          data: { type: "object", additionalProperties: true },
          createdAt: dateTime,
        },
        additionalProperties: true,
      },
      ActivityPage: { type: "object", required: ["items"], properties: { items: arrayOf(ref("ActivityEvent")) }, additionalProperties: true },
      CardFeedPage: { type: "object", required: ["items", "nextCursor"], properties: { items: arrayOf({ type: "object", additionalProperties: true }), nextCursor: nullable({ type: "string" }) }, additionalProperties: true },
      AgentSearchQueryBody: zodSchema(dto.agentSearchQueryBody),
      AgentSearchCardResult: {
        type: "object",
        required: ["type", "id", "matchContext", "workspaceId", "workspaceName", "boardId", "boardName", "cardId", "cardKey", "cardTitle", "listName", "url"],
        properties: {
          type: { type: "string", enum: ["card"] },
          id: uuid,
          matchContext: { type: "string" },
          workspaceId: uuid,
          workspaceName: { type: "string" },
          boardId: uuid,
          boardName: { type: "string" },
          cardId: uuid,
          cardKey: { type: "string" },
          cardTitle: { type: "string" },
          listName: { type: "string" },
          url: { type: "string", format: "uri" },
        },
        additionalProperties: false,
      },
      AgentSearchCommentResult: {
        type: "object",
        required: ["type", "id", "matchContext", "workspaceId", "workspaceName", "boardId", "boardName", "cardId", "cardKey", "cardTitle", "listName", "url"],
        properties: {
          type: { type: "string", enum: ["comment"] },
          id: uuid,
          matchContext: { type: "string" },
          workspaceId: uuid,
          workspaceName: { type: "string" },
          boardId: uuid,
          boardName: { type: "string" },
          cardId: uuid,
          cardKey: { type: "string" },
          cardTitle: { type: "string" },
          listName: { type: "string" },
          url: { type: "string", format: "uri" },
        },
        additionalProperties: false,
      },
      AgentSearchNoteResult: {
        type: "object",
        required: ["type", "id", "title", "matchContext", "workspaceId", "workspaceName", "boardId", "boardName", "url"],
        properties: {
          type: { type: "string", enum: ["note"] },
          id: uuid,
          title: { type: "string" },
          matchContext: { type: "string" },
          workspaceId: uuid,
          workspaceName: { type: "string" },
          boardId: nullable(uuid),
          boardName: nullable({ type: "string" }),
          url: { type: "string", format: "uri" },
        },
        additionalProperties: false,
      },
      AgentSearchAttachmentResult: {
        type: "object",
        required: ["type", "id", "fileName", "matchContext", "workspaceId", "workspaceName", "boardId", "boardName", "cardId", "cardKey", "cardTitle", "listName", "url"],
        properties: {
          type: { type: "string", enum: ["attachment"] },
          id: uuid,
          fileName: { type: "string" },
          matchContext: { type: "string" },
          workspaceId: uuid,
          workspaceName: { type: "string" },
          boardId: uuid,
          boardName: { type: "string" },
          cardId: uuid,
          cardKey: { type: "string" },
          cardTitle: { type: "string" },
          listName: { type: "string" },
          url: { type: "string", format: "uri" },
        },
        additionalProperties: false,
      },
      AgentSearchResult: {
        oneOf: [ref("AgentSearchCardResult"), ref("AgentSearchCommentResult"), ref("AgentSearchNoteResult"), ref("AgentSearchAttachmentResult")],
        discriminator: { propertyName: "type" },
      },
      AgentSearchResponse: {
        type: "object",
        required: ["query", "results"],
        properties: { query: { type: "string" }, results: arrayOf(ref("AgentSearchResult")) },
        additionalProperties: false,
      },
      GroupedSearchResponse: {
        type: "object",
        required: ["query", "cards", "notes", "comments", "attachments"],
        properties: {
          query: { type: "string" },
          cards: arrayOf({ type: "object", additionalProperties: true }),
          notes: arrayOf({ type: "object", additionalProperties: true }),
          comments: arrayOf({ type: "object", additionalProperties: true }),
          attachments: arrayOf({ type: "object", additionalProperties: true }),
        },
        additionalProperties: false,
      },
      AgentWorkHistoryQueryBody: zodSchema(dto.agentWorkHistoryQueryBody),
      AgentWorkSources: {
        type: "object",
        required: ["boards", "lists", "labels", "people"],
        properties: {
          boards: arrayOf({
            type: "object",
            required: ["id", "name", "url", "workspaceId", "workspaceName", "organisationId", "organisationName"],
            properties: { id: uuid, name: { type: "string" }, url: { type: "string", format: "uri" }, workspaceId: uuid, workspaceName: { type: "string" }, organisationId: uuid, organisationName: { type: "string" } },
            additionalProperties: false,
          }),
          lists: arrayOf({ type: "object", required: ["id", "workspaceId", "name"], properties: { id: uuid, workspaceId: uuid, name: { type: "string" } }, additionalProperties: false }),
          labels: arrayOf({ type: "object", required: ["id", "workspaceId", "name", "color"], properties: { id: uuid, workspaceId: uuid, name: { type: "string" }, color: nullable({ type: "string" }) }, additionalProperties: false }),
          people: arrayOf({ type: "object", required: ["id", "displayName"], properties: { id: uuid, displayName: { type: "string" } }, additionalProperties: false }),
        },
        additionalProperties: false,
      },
      AgentWorkHistoryEvent: {
        type: "object",
        required: ["id", "type", "at", "card", "boardId", "listId"],
        properties: {
          id: { type: "string" },
          type: { type: "string", enum: ["created", "moved", "completed", "checklistItemCompleted"] },
          at: dateTime,
          card: { type: "object", required: ["id", "boardId", "listId", "title", "url"], properties: { id: uuid, boardId: uuid, listId: uuid, title: { type: "string" }, url: { type: "string", format: "uri" } }, additionalProperties: true },
          boardId: uuid,
          listId: uuid,
          actorUserId: nullable(uuid),
          actorAvatarUserId: nullable(uuid),
          actorName: { type: "string" },
          actorAvatarUrl: nullable({ type: "string", format: "uri" }),
          listPath: arrayOf(uuid),
          itemId: uuid,
          text: { type: "string" },
          checklistId: uuid,
          checklistTitle: { type: "string" },
          completedByUserId: nullable(uuid),
          completedByName: { type: "string" },
          completedByAvatarUrl: nullable({ type: "string", format: "uri" }),
        },
        additionalProperties: false,
      },
      AgentWorkHistoryPage: {
        type: "object",
        required: ["actor", "range", "summary", "events", "sources", "nextCursor"],
        properties: {
          actor: { type: "object", required: ["userId", "displayName"], properties: { userId: uuid, displayName: { type: "string" } }, additionalProperties: false },
          range: { type: "object", required: ["from", "to", "timeZone"], properties: { from: dateTime, to: dateTime, timeZone: { type: "string" } }, additionalProperties: false },
          summary: { type: "object", required: ["created", "moved", "completed", "checklistItemCompleted", "cardsTouched", "totalEvents"], properties: { created: { type: "integer", minimum: 0 }, moved: { type: "integer", minimum: 0 }, completed: { type: "integer", minimum: 0 }, checklistItemCompleted: { type: "integer", minimum: 0 }, cardsTouched: { type: "integer", minimum: 0 }, totalEvents: { type: "integer", minimum: 0 } }, additionalProperties: false },
          events: arrayOf(ref("AgentWorkHistoryEvent")),
          sources: ref("AgentWorkSources"),
          nextCursor: nullable({ type: "string" }),
        },
        additionalProperties: false,
      },
      AgentCurrentWorkPage: ref("WorkCardsPage"),
      WorkCardsPage: {
        type: "object",
        required: ["cards", "separators", "separatorWorkspaceIds", "checklistItems", "totals", "sources", "nextCursor"],
        properties: {
          cards: arrayOf({ type: "object", required: ["id", "boardId", "listId", "title", "url"], properties: { id: uuid, boardId: uuid, listId: uuid, title: { type: "string" }, url: { type: "string", format: "uri" } }, additionalProperties: true }),
          separators: arrayOf({ type: "object", additionalProperties: true }),
          separatorWorkspaceIds: arrayOf(uuid),
          checklistItems: arrayOf({ type: "object", required: ["itemId", "cardId", "boardId", "listId", "url"], properties: { itemId: uuid, cardId: uuid, boardId: uuid, listId: uuid, url: { type: "string", format: "uri" } }, additionalProperties: true }),
          totals: { type: "object", additionalProperties: true },
          sources: ref("AgentWorkSources"),
          nextCursor: nullable({ type: "string" }),
        },
        additionalProperties: false,
      },
      PortfolioSummary: { type: "object", additionalProperties: true },
      WorkPriorityTarget: {
        type: "object",
        required: ["userId", "displayName", "email", "self", "workspaceIds", "queueSize"],
        properties: {
          userId: uuid,
          displayName: { type: "string" },
          email: { type: "string" },
          self: { type: "boolean", description: "True on the caller's own row, which is always present — your own queue needs no admin authority." },
          workspaceIds: { ...arrayOf(uuid), description: "Workspaces granting admin authority to read this queue. Credential scope still determines whether writes are allowed. May be empty on the caller's own row." },
          queueSize: { type: "integer", minimum: 0, description: "Live queue length — the same count the queue endpoint reports as totalCount." },
        },
        additionalProperties: false,
      },
      WorkPriorityTargetsResponse: {
        type: "object",
        required: ["targets"],
        properties: { targets: arrayOf(ref("WorkPriorityTarget")) },
        additionalProperties: false,
      },
      WorkPriorityItem: {
        type: "object",
        required: ["id", "position", "rank", "card", "context"],
        properties: {
          id: { ...uuid, description: "The priority entry id. Use it as an afterId/beforeId anchor and for move/remove." },
          position,
          rank: { type: "integer", minimum: 1, description: "1-based rank over the target's whole queue. Viewer-independent: entries hidden from you keep their number, so the sequence you see may skip ranks." },
          card: nullable({ type: "object", additionalProperties: true, description: "The same card projection `/work/cards/query` returns. `null` when the entry's card is not visible to you; such entries still hold their rank." }),
          context: nullable({
            type: "object",
            required: ["boardName", "boardIcon", "boardIconColor", "listName", "workspaceName", "labels"],
            properties: {
              boardName: { type: "string" },
              boardIcon: nullable({ type: "string" }),
              boardIconColor: nullable({ type: "string" }),
              listName: { type: "string" },
              workspaceName: { type: "string" },
              labels: {
                type: "array",
                description: "The card's labels, ordered by workspace label position. Empty when it carries none.",
                items: {
                  type: "object",
                  required: ["id", "name", "color"],
                  properties: {
                    id: uuid,
                    name: { type: "string" },
                    color: nullable({ type: "string" }),
                  },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
            description: "Where the card lives, resolved server-side. Redacted together with `card`.",
          }),
        },
        additionalProperties: false,
      },
      WorkPrioritiesResponse: {
        type: "object",
        required: ["targetUserId", "items", "totalCount", "hiddenCount", "canReorder", "reorderableWorkspaceIds"],
        properties: {
          targetUserId: uuid,
          items: arrayOf(ref("WorkPriorityItem")),
          totalCount: { type: "integer", minimum: 0, description: "Live queue length before any `limit`. This is also what the entry cap counts." },
          hiddenCount: { type: "integer", minimum: 0, description: "Entries whose card is not visible to you (`card: null`)." },
          canReorder: { type: "boolean" },
          reorderableWorkspaceIds: arrayOf(uuid),
          unseenChangeAt: {
            type: ["string", "null"],
            format: "date-time",
            description: "Your own queue only: when someone else last added, moved or removed one of your entries, if you have not opened Up next in the web app since. `null` when there is nothing new.",
          },
        },
        additionalProperties: false,
      },
      WorkPriorityQueue: {
        type: "object",
        required: ["target", "queue"],
        properties: {
          target: ref("WorkPriorityTarget"),
          queue: ref("WorkPrioritiesResponse"),
        },
        additionalProperties: false,
      },
      WorkPriorityQueuesResponse: {
        type: "object",
        required: ["queues"],
        properties: {
          queues: { ...arrayOf(ref("WorkPriorityQueue")), description: "Self first, then by display name — the same order and eligibility as /work/priority-targets. Targets with empty queues are included." },
        },
        additionalProperties: false,
      },
      AccessibleBoard: {
        type: "object",
        required: ["id", "workspaceId", "workspaceName", "workspaceKind", "clientId", "clientName", "name", "viewerRole", "assignedItemsOnly", "canAccessWorkspace", "navigationOrder"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          workspaceName: { type: "string" },
          workspaceIcon: nullable({ type: "string" }),
          workspaceAccentColor: nullable({ type: "string" }),
          workspaceKind: { type: "string", enum: ["standard", "board"] },
          clientId: uuid,
          clientName: { type: "string" },
          name: { type: "string" },
          icon: nullable({ type: "string" }),
          iconColor: nullable({ type: "string" }),
          viewerRole: { type: "string", enum: ["editor", "observer"], description: "The caller's effective permission on this board." },
          assignedItemsOnly: { type: "boolean" },
          canAccessWorkspace: { type: "boolean" },
          navigationOrder: { type: "integer", minimum: 0 },
        },
        additionalProperties: false,
      },
      CompletedCardsPage: {
        type: "object",
        required: ["cards", "nextCursor"],
        properties: {
          cards: arrayOf(ref("Card")),
          nextCursor: nullable({ type: "string" }),
        },
        additionalProperties: false,
      },
      WorkDonePage: {
        type: "object",
        required: ["events"],
        properties: { events: arrayOf({ type: "object", additionalProperties: true }) },
        additionalProperties: false,
      },
      WorkDoneSummary: {
        type: "object",
        required: ["days"],
        properties: {
          days: arrayOf({
            type: "object",
            required: ["date", "created", "moved", "completed", "checklistItemCompleted"],
            properties: {
              date: { type: "string", format: "date" },
              created: { type: "integer", minimum: 0 },
              moved: { type: "integer", minimum: 0 },
              completed: { type: "integer", minimum: 0 },
              checklistItemCompleted: { type: "integer", minimum: 0 },
            },
            additionalProperties: false,
          }),
        },
        additionalProperties: false,
      },
      WebhookEventType: {
        type: "string",
        enum: [...publicWebhookEventTypes],
        description: "A workspace- or board-scoped event that can be selected for webhook delivery.",
      },
      WebhookEventTypesResponse: {
        type: "object",
        required: ["eventTypes"],
        properties: {
          eventTypes: arrayOf(ref("WebhookEventType")),
        },
      },
      CreateWebhookEndpointBody: zodSchema(dto.createWebhookEndpointBody),
      UpdateWebhookEndpointBody: zodSchema(dto.updateWebhookEndpointBody),
      WebhookEndpoint: {
        type: "object",
        required: ["id", "workspaceId", "name", "url", "eventTypes", "enabled", "scope", "lastSuccessfulAt", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          name: { type: "string" },
          url: { type: "string", format: "uri" },
          eventTypes: { ...arrayOf(ref("WebhookEventType")), description: "Empty means every event." },
          enabled: { type: "boolean" },
          scope: {
            type: "string",
            enum: ["workspace", "connection"],
            description: "`workspace` endpoints are managed by workspace admins. `connection` endpoints were registered by an API credential without workspace-admin authority and are visible only to that credential's connection and to admins.",
          },
          lastSuccessfulAt: { ...nullable(dateTime), description: "When a delivery to this endpoint last succeeded." },
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: false,
      },
      CreatedWebhookEndpoint: {
        allOf: [
          ref("WebhookEndpoint"),
          {
            type: "object",
            required: ["secret"],
            properties: {
              secret: { type: "string", description: "The signing secret. Shown only in this response; rotate it with the secret endpoint if lost." },
            },
          },
        ],
      },
      WebhookDelivery: {
        type: "object",
        required: ["id", "endpointId", "workspaceId", "eventType", "payload", "status", "attempts", "nextAttemptAt", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          endpointId: uuid,
          workspaceId: uuid,
          outboxEventId: nullable(uuid),
          eventType: { type: "string" },
          payload: ref("WebhookDeliveryPayload"),
          status: { type: "string", enum: ["queued", "delivering", "success", "failed"] },
          attempts: { type: "integer" },
          nextAttemptAt: dateTime,
          lastAttemptAt: nullable(dateTime),
          responseStatus: nullable({ type: "integer" }),
          responseBody: nullable({ type: "string" }),
          lastError: nullable({ type: "string" }),
          deliveredAt: nullable(dateTime),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: false,
      },
      WebhookDeliveryPayload: {
        type: "object",
        required: ["id", "type", "workspaceId", "occurredAt", "data"],
        properties: {
          id: { type: "string", format: "uuid", description: "Unique webhook event id. Also sent as `X-Kanera-Event-Id`." },
          type: ref("WebhookEventType"),
          workspaceId: uuid,
          boardId: nullable(uuid),
          cardId: nullable(uuid),
          occurredAt: dateTime,
          data: {
            type: "object",
            description: "The full event payload. This matches the corresponding realtime event payload.",
            additionalProperties: true,
          },
        },
        example: {
          id: "7e5c982a-e6c9-4ea7-9647-b14fe73ed50a",
          type: "card:created",
          workspaceId: "a069fd45-3bb3-4928-bac9-cb574a050d20",
          boardId: "48a52a55-763e-4c64-8a76-51ac56247f5c",
          cardId: "70c39cef-1aec-44e6-a8f5-f36f765a818d",
          occurredAt: "2026-05-28T12:34:56.000Z",
          data: {
            boardId: "48a52a55-763e-4c64-8a76-51ac56247f5c",
            card: {
              id: "70c39cef-1aec-44e6-a8f5-f36f765a818d",
              boardId: "48a52a55-763e-4c64-8a76-51ac56247f5c",
              listId: "3bb3c1b3-8fc7-4807-854d-2d5ff62df147",
              title: "Prepare kickoff agenda",
              position: "1000.0000000000",
            },
          },
        },
        additionalProperties: false,
      },
      CreateWorkspaceBody: zodSchema(dto.createWorkspaceBody),
      WorkspaceTemplateContent: zodSchema(dto.workspaceTemplateContent),
      CreateWorkspaceTemplateBody: zodSchema(dto.createWorkspaceTemplateBody),
      ReplaceWorkspaceTemplateContentBody: zodSchema(dto.replaceWorkspaceTemplateContentBody),
      UpdateWorkspaceTemplateBody: zodSchema(dto.updateWorkspaceTemplateBody),
      UpdateWorkspaceBody: zodSchema(dto.updateWorkspaceBody),
      DeleteWorkspaceBody: zodSchema(dto.deleteWorkspaceBody),
      AddWorkspaceMemberBody: zodSchema(dto.addWorkspaceMemberBody),
      UpdateWorkspaceMemberBody: zodSchema(dto.updateWorkspaceMemberBody),
      CreateBoardBody: zodSchema(dto.createBoardBody),
      UpdateBoardBody: zodSchema(dto.updateBoardBody),
      MoveBoardBody: zodSchema(dto.moveBoardBody),
      UpdateBoardBackgroundBody: zodSchema(dto.updateBoardBackgroundBody),
      AddBoardMemberBody: zodSchema(dto.addBoardMemberBody),
      UpdateBoardMemberBody: zodSchema(dto.updateBoardMemberBody),
      CreateListBody: zodSchema(dto.createListBody),
      UpdateListBody: zodSchema(dto.updateListBody),
      MoveListBody: zodSchema(dto.moveListBody),
      CreateSeparatorBody: zodSchema(dto.createSeparatorBody),
      UpdateSeparatorBody: zodSchema(dto.updateSeparatorBody),
      MoveSeparatorBody: zodSchema(dto.moveSeparatorBody),
      ReorderLaneBody: zodSchema(dto.reorderLaneBody),
      MoveListCardsBody: zodSchema(dto.moveListCardsBody),
      ArchiveListCardsBody: zodSchema(dto.archiveListCardsBody),
      CreateAutomationBody: zodSchema(dto.createAutomationBody),
      UpdateAutomationBody: zodSchema(dto.updateAutomationBody),
      SetAutomationActionsBody: zodSchema(dto.setAutomationActionsBody),
      MoveAutomationBody: zodSchema(dto.moveAutomationBody),
      Automation: {
        type: "object",
        required: ["id", "workspaceId", "enabled", "position", "triggerType", "actions", "runStats", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          workspaceId: uuid,
          enabled: { type: "boolean" },
          position,
          triggerType: {
            ...zodSchema(dto.automationTriggerType),
            description: "Automation trigger event. due_date_arrives is scheduled and fires once per due date when the card's due time passes. start_date_arrives is scheduled and fires once per planned start on the morning of `startDateLocalDate` (in the card's due-date zone, else the workspace zone); it takes no triggerDaysBefore and fires again only when the start date moves. due_date_approaching fires once per due date and lead-time setting (triggerDaysBefore) before the due day. card_becomes_inactive is scheduled per workspace setting. card_in_progress_too_long is scheduled hourly against the limit chosen by triggerThresholdSource (the workspace alert, a fixed amount, or a number custom field compared with tracked working time); cards already past the limit when the rule is turned on are skipped unless triggerIncludeExisting is true. See the request body schemas for the event-driven triggers.",
          },
          triggerListId: nullable(uuid),
          triggerUserIds: nullable(arrayOf(uuid)),
          triggerLabelId: nullable(uuid),
          triggerCustomFieldId: nullable(uuid),
          triggerCustomFieldValue: nullable(zodSchema(dto.automationTriggerCustomFieldValue)),
          triggerDaysBefore: nullable({ type: "integer", minimum: 1, maximum: 3650 }),
          triggerThresholdSource: { ...nullable(zodSchema(dto.automationInProgressThresholdSource)), description: "card_in_progress_too_long only. Null means workspace." },
          triggerThresholdAmount: { ...nullable({ type: "integer", minimum: 1, maximum: 87600 }), description: "card_in_progress_too_long with a fixed limit: how many triggerThresholdUnit." },
          triggerThresholdUnit: nullable(zodSchema(dto.automationInProgressThresholdUnit)),
          triggerIncludeExisting: { type: "boolean", description: "card_in_progress_too_long only. When false, cards already past the limit when the rule is turned on or its limit changes do not run it." },
          applyOnCreate: { type: "boolean" },
          applyOnMove: { type: "boolean" },
          actions: arrayOf({ type: "object", additionalProperties: true }),
          runStats: nullable({ type: "object", additionalProperties: true }),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: true,
      },
      AutomationExecution: {
        type: "object",
        required: ["id", "outcome", "cardId", "actionType", "error", "ranAt"],
        properties: {
          id: uuid,
          outcome: { type: "string", enum: ["effectful", "noop", "failed"] },
          cardId: { ...nullable(uuid), description: "The card the run acted on. Null for runs recorded before this field existed or when the card was since deleted." },
          actionType: { type: ["string", "null"], description: "For failed runs, the action that threw. Otherwise the rule's first action type." },
          error: { type: ["string", "null"], description: "Truncated failure message; null unless outcome is failed." },
          ranAt: dateTime,
        },
        additionalProperties: false,
      },
      CreateScratchpadNoteBody: zodSchema(dto.createScratchpadNoteBody),
      UpdateScratchpadNoteBody: zodSchema(dto.updateScratchpadNoteBody),
      CaptureScratchpadItemBody: zodSchema(dto.captureScratchpadItemBody),
      CreateNoteBody: zodSchema(dto.createNoteBody),
      UpdateNoteBody: zodSchema(dto.updateNoteBody),
      MoveNoteBody: zodSchema(dto.moveNoteBody),
      DuplicateNoteBody: zodSchema(dto.duplicateNoteBody),
      CreateCardBody: zodSchema(dto.createCardBody),
      UpdateCardBody: zodSchema(dto.updateCardBody),
      SetCardCompletionBody: zodSchema(dto.setCardCompletionBody),
      BulkSetCardCompletionBody: zodSchema(dto.bulkSetCardCompletionBody),
      BulkSetCardDueDateBody: zodSchema(dto.bulkSetCardDueDateBody),
      BulkPatchCardLabelsBody: zodSchema(dto.bulkPatchCardLabelsBody),
      BulkPatchCardAssigneesBody: zodSchema(dto.bulkPatchCardAssigneesBody),
      BulkMoveCardsBody: zodSchema(dto.bulkMoveCardsBody),
      BulkArchiveCardsBody: zodSchema(dto.bulkArchiveCardsBody),
      BulkDuplicateCardsBody: zodSchema(dto.bulkDuplicateCardsBody),
      BulkCreateCardsBody: zodSchema(dto.bulkCreateCardsBody),
      BulkSetCardCustomFieldBody: zodSchema(dto.bulkSetCardCustomFieldBody),
      MoveCardBody: zodSchema(dto.moveCardBody),
      SetInProgressTimeBody: zodSchema(dto.setInProgressTimeBody),
      SetCardRecurrenceBody: zodSchema(dto.setCardRecurrenceBody),
      CardRecurrence: {
        type: "object",
        required: ["pattern", "mode", "workingDaysOnly", "ends", "skipIfOpen", "listId", "timezone", "startsOn", "nextDate"],
        properties: {
          pattern: { oneOf: [zodSchema(dto.cardRecurrencePattern), zodSchema(dto.cardRecurrenceInterval)], description: "Which dates the card repeats on. In completion mode only `frequency` and `interval`: how long after completion the next card is for." },
          mode: { type: "string", enum: ["schedule", "completion"], description: "`schedule` creates each card on its date; `completion` creates the next card about ten seconds after this one is completed, dated one interval after that day." },
          workingDaysOnly: { type: "boolean", description: "Dates on a weekend move to the following Monday." },
          ends: { type: "object", required: ["type"], properties: { type: { type: "string", enum: ["never", "after", "on"] }, count: { type: "integer" }, date: { type: "string", format: "date" } } },
          skipIfOpen: { type: "boolean", description: "Schedule mode: skip a date while the current card is still open." },
          listId: uuid,
          timezone: { type: "string", description: "IANA zone the rule follows: that of the person who last set it." },
          startsOn: { type: "string", format: "date", description: "Schedule mode: the date \"every N\" counts from." },
          nextDate: nullable({ type: "string", format: "date", description: "Next scheduled date; null in completion mode." }),
        },
      },
      CardRecurrenceDetail: {
        type: "object",
        required: ["recurrence", "currentCard", "runs"],
        properties: {
          recurrence: nullable({
            allOf: [ref("CardRecurrence")],
            type: "object",
            required: ["created", "stopped"],
            properties: {
              created: { type: "integer", minimum: 0, description: "Cards created since the rule was set." },
              stopped: nullable({ type: "string", description: "Why the series no longer creates cards; null while active." }),
            },
          }),
          currentCard: nullable({ type: "object", description: "The card the rule now sits on, when it has moved on from this one.", required: ["id", "key", "url"], properties: { id: uuid, key: { type: "string" }, url: { type: "string", format: "uri" } } }),
          runs: arrayOf({
            type: "object",
            required: ["date", "status", "reason", "card", "createdAt"],
            properties: {
              date: { type: "string", format: "date" },
              status: { type: "string" },
              reason: nullable({ type: "string" }),
              card: nullable({ type: "object", required: ["id", "key", "url"], properties: { id: uuid, key: { type: "string" }, url: { type: "string", format: "uri" } } }),
              createdAt: dateTime,
            },
          }),
        },
      },
      CreateCardPriorityBody: zodSchema(dto.createCardPriorityBody),
      MoveCardPriorityBody: zodSchema(dto.moveCardPriorityBody),
      SetCardReminderBody: zodSchema(dto.setCardReminderBody),
      CardReminder: {
        type: "object",
        required: ["id", "cardId", "remindAt", "firedAt", "createdAt", "updatedAt"],
        properties: {
          id: uuid,
          cardId: uuid,
          remindAt: { ...dateTime, description: "When the reminder fires." },
          firedAt: nullable({ ...dateTime, description: "When it was delivered; null while pending. Rescheduling clears it." }),
          createdAt: dateTime,
          updatedAt: dateTime,
        },
        additionalProperties: false,
      },
      CardReminderListItem: {
        allOf: [ref("CardReminder"), {
          type: "object",
          required: ["card"],
          properties: {
            card: {
              type: "object",
              required: ["id", "key", "title", "boardId", "workspaceId", "url"],
              properties: { id: uuid, key: { type: "string" }, title: { type: "string" }, boardId: uuid, workspaceId: uuid, url: { type: "string", format: "uri" } },
              additionalProperties: false,
            },
          },
        }],
      },
      CardFollowState: {
        type: "object",
        required: ["cardId", "watching", "reminder"],
        properties: {
          cardId: uuid,
          watching: { type: "boolean", description: "Whether you watch this card. Watching a board is separate and not reflected here." },
          reminder: nullable(ref("CardReminder")),
        },
        additionalProperties: false,
      },
      DuplicateCardBody: zodSchema(dto.duplicateCardBody),
      MoveCardToBoardBody: zodSchema(dto.moveCardToBoardBody),
      SelectedCardContentQueryBody: zodSchema(dto.selectedCardContentQueryBody),
      SetCustomFieldValueBody: zodSchema(dto.setCustomFieldValueBody),
      CreateChecklistBody: zodSchema(dto.createChecklistBody),
      UpdateChecklistBody: zodSchema(dto.updateChecklistBody),
      MoveChecklistBody: zodSchema(dto.moveChecklistBody),
      CreateChecklistItemBody: zodSchema(dto.createChecklistItemBody),
      CreateChecklistItemsBody: zodSchema(dto.createChecklistItemsBody),
      UpdateChecklistItemsBody: zodSchema(dto.updateChecklistItemsBody),
      BulkCreateChecklistItemsBody: zodSchema(dto.bulkCreateChecklistItemsBody),
      UpdateChecklistItemBody: zodSchema(dto.updateChecklistItemBody),
      BulkUpdateChecklistItemsBody: zodSchema(dto.bulkUpdateChecklistItemsBody),
      BulkSetChecklistItemDescriptionsBody: zodSchema(dto.bulkSetChecklistItemDescriptionsBody),
      MoveChecklistItemBody: zodSchema(dto.moveChecklistItemBody),
      SetCardArchivedBody: zodSchema(dto.setCardArchivedBody),
      AddCardRelationBody: zodSchema(dto.addCardRelationBody),
      CompletionWarningBody: zodSchema(dto.completionWarningBody),
      DependencyGraphBody: zodSchema(dto.dependencyGraphBody),
      ScheduleBody: zodSchema(dto.scheduleBody),
      ScheduleAttentionBody: zodSchema(dto.scheduleAttentionBody),
      SetCardLabelsBody: zodSchema(dto.setCardLabelsBody),
      SetCardAssigneesBody: zodSchema(dto.setCardAssigneesBody),
      CreateCustomFieldBody: zodSchema(dto.createCustomFieldBody),
      UpdateCustomFieldBody: zodSchema(dto.updateCustomFieldBody),
      MoveCustomFieldBody: zodSchema(dto.moveCustomFieldBody),
      CreateCustomFieldOptionBody: zodSchema(dto.createCustomFieldOptionBody),
      UpdateCustomFieldOptionBody: zodSchema(dto.updateCustomFieldOptionBody),
      MoveCustomFieldOptionBody: zodSchema(dto.moveCustomFieldOptionBody),
      UpsertExternalLinkBody: zodSchema(dto.upsertExternalLinkBody),
      CreateCardLabelBody: zodSchema(dto.createCardLabelBody),
      UpdateCardLabelBody: zodSchema(dto.updateCardLabelBody),
      MoveCardLabelBody: zodSchema(dto.moveCardLabelBody),
      CreateCommentBody: zodSchema(dto.createCommentBody),
      BulkCreateCommentsBody: zodSchema(dto.bulkCreateCommentsBody),
      UpdateCommentBody: zodSchema(dto.updateCommentBody),
      BulkDeleteCommentsBody: zodSchema(dto.bulkDeleteCommentsBody),
      AddReactionBody: zodSchema(dto.addReactionBody),
    },
  },
  paths: {
    "/health": pathItem("get", operation({
      public: true,
      tags: ["Health"],
      summary: "Health check",
      operationId: "getPublicApiHealth",
      responses: { "200": ok(ref("Health")) },
    })),
    "/webhook-event-types": pathItem("get", operation({
      public: true,
      tags: ["Webhooks"],
      summary: "List webhook event types",
      description: "Returns the event type strings accepted in webhook endpoint `eventTypes`. Use this to populate an integration setup UI or validate a saved filter list. An empty webhook endpoint `eventTypes` configuration means all events.",
      operationId: "listWebhookEventTypes",
      responses: {
        "200": ok(ref("WebhookEventTypesResponse")),
        "429": { $ref: "#/components/responses/TooManyRequests" },
        "500": { $ref: "#/components/responses/Internal" },
      },
    })),
    "/api/media/{clientId}/{path}": pathItem("get", operation({
      public: true,
      tags: ["Media"],
      summary: "Read a signed media object",
      description: "Media URLs are returned by API responses with signed query parameters. Public API clients should use the URLs as returned rather than constructing them manually.",
      operationId: "getSignedMedia",
      parameters: [
        idParam("clientId", "Client/organisation id."),
        { name: "path", in: "path", required: true, schema: { type: "string" } },
      ],
      responses: { "200": { description: "Media bytes." }, ...errorResponses },
    })),
    "/session": pathItem("get", operation({
      tags: ["Authentication"],
      summary: "Describe the current credential",
      description: "Returns the request's default organisation context and whether the credential is identity-wide or workspace-pinned. Personal credentials can still address resources in every live organisation membership without reauthentication.",
      operationId: "getSession",
      parameters: [personalOrganisationHeader()],
      responses: authedResponses({ "200": ok(ref("Session")) }),
    })),
    "/workspaces": {
      get: operation({
        tags: ["Workspaces"],
        summary: "List accessible workspaces",
        description: "Lists standard workspaces the credential can access at workspace scope. Personal keys and user OAuth tokens omit standalone-board hidden workspaces; a workspace-scoped key pinned to a standalone board still receives its own hidden workspace. Cross-organisation guests have access only to explicitly shared boards, so their parent workspaces are not returned here. Use `GET /boards` for complete board discovery.",
        operationId: "listWorkspaces",
        parameters: [
          queryParam("limit", { type: "integer", minimum: 1, maximum: 101 }, "Optional bounded directory size."),
          queryParam("offset", { type: "integer", minimum: 0, maximum: 1_000_000, default: 0 }, "Directory offset; MCP clients should use their opaque cursor instead."),
        ],
        responses: authedResponses({ "200": ok(arrayOf(ref("Workspace"))) }),
      }),
      post: operation({ tags: ["Workspaces"], summary: "Create a workspace", description: "Set `kind` to `board` and include `initialBoard` to create a standalone board. The server mirrors the initial board name, icon, and icon color onto its hidden workspace. Callers may seed `lists`, `customFields`, `labels`, `checklistTemplates`, starter `cards`, and `automations` (all name-referenced) so a workspace is usable from the first request. Requires an organisation admin or owner using a write-capable personal key or OAuth grant; workspace-scoped keys receive 403. An identity-wide personal key can select the owning organisation with `X-Kanera-Organisation-Id`; no new key is required.", operationId: "createWorkspace", parameters: [personalOrganisationHeader()], requestBody: jsonBody(ref("CreateWorkspaceBody")), responses: authedResponses({ "201": created(ref("CreatedWorkspace")) }) }),
    },
    "/workspace-templates": {
      get: operation({ tags: ["Workspaces"], summary: "List your organisation's templates", description: "Templates the organisation saved itself, by name, without their content. The built-in templates are not included. Requires an organisation admin or owner using a personal credential.", operationId: "listWorkspaceTemplates", parameters: [personalOrganisationHeader()], responses: authedResponses({ "200": ok(arrayOf(ref("WorkspaceTemplateSummary"))) }) }),
      post: operation({ tags: ["Workspaces"], summary: "Save a template", description: "Copies the lists, custom fields, labels, checklist templates and automations of a standard workspace, or of a standalone board by its `workspaceId`, into a new template. Pass `cardsFromBoardId` to copy that board's open cards too. `leftOut` reports what a template cannot keep, such as automation steps that name people or call webhooks. Templates are snapshots, up to 50 per organisation. Requires an organisation admin or owner using a write-capable personal credential, and Pro on Kanera Cloud (403 `PLAN_LIMIT`).", operationId: "createWorkspaceTemplate", parameters: [personalOrganisationHeader()], requestBody: jsonBody(ref("CreateWorkspaceTemplateBody")), responses: authedResponses({ "201": created(ref("SavedWorkspaceTemplate")) }) }),
    },
    "/workspace-templates/{id}": {
      get: operation({ tags: ["Workspaces"], summary: "Get a template", description: "Includes `content`, which can be spread into the body of `POST /workspaces` to create from it. Needs Pro on Kanera Cloud.", operationId: "getWorkspaceTemplate", parameters: [idParam(), personalOrganisationHeader()], responses: authedResponses({ "200": ok(ref("WorkspaceTemplateDetail")) }) }),
      patch: operation({ tags: ["Workspaces"], summary: "Rename a template", description: "Changes the name, description or icon.", operationId: "updateWorkspaceTemplate", parameters: [idParam(), personalOrganisationHeader()], requestBody: jsonBody(ref("UpdateWorkspaceTemplateBody")), responses: authedResponses({ "200": ok(ref("WorkspaceTemplateSummary")) }) }),
      delete: operation({ tags: ["Workspaces"], summary: "Delete a template", description: "Boards and workspaces already made from it are not affected.", operationId: "deleteWorkspaceTemplate", parameters: [idParam(), personalOrganisationHeader()], responses: authedResponses({ "204": noContent }) }),
    },
    "/workspace-templates/{id}/content": pathItem("put", operation({ tags: ["Workspaces"], summary: "Replace a template's content", description: "Overwrites what the template contains with a fresh copy of a workspace or standalone board, keeping its name, description and icon. Needs Pro on Kanera Cloud.", operationId: "replaceWorkspaceTemplateContent", parameters: [idParam(), personalOrganisationHeader()], requestBody: jsonBody(ref("ReplaceWorkspaceTemplateContentBody")), responses: authedResponses({ "200": ok(ref("SavedWorkspaceTemplate")) }) })),
    "/workspaces/{id}/template-preview": pathItem("get", operation({ tags: ["Workspaces"], summary: "Preview a template", description: "Reports what saving this workspace as a template would include and leave out, without saving.", operationId: "previewWorkspaceTemplate", parameters: [idParam(), queryParam("cardsFromBoardId", { type: "string", format: "uuid" }, "Also count this board's open cards."), personalOrganisationHeader()], responses: authedResponses({ "200": ok(ref("WorkspaceTemplatePreview")) }) })),
    "/workspaces/{id}": {
      get: operation({ tags: ["Workspaces"], summary: "Get workspace details", operationId: "getWorkspace", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("WorkspaceDetail")) }) }),
      patch: operation({ tags: ["Workspaces"], summary: "Update a workspace", operationId: "updateWorkspace", parameters: [idParam()], requestBody: jsonBody(ref("UpdateWorkspaceBody")), responses: authedResponses({ "200": ok(ref("Workspace")) }) }),
      delete: operation({ tags: ["Workspaces"], summary: "Delete a workspace", description: "Permanently deletes the workspace after `confirmationName` exactly matches its current name.", operationId: "deleteWorkspace", parameters: [idParam()], requestBody: jsonBody(ref("DeleteWorkspaceBody")), responses: authedResponses({ "204": noContent }) }),
    },
    "/workspaces/{id}/members": {
      get: operation({
        tags: ["Workspaces"],
        summary: "List workspace members",
        operationId: "listWorkspaceMembers",
        parameters: [
          idParam(),
          ...pagedQueryParams(),
          queryParam("standardOnly", { type: "boolean" }, "When true, rejects standalone-board workspaces with 400."),
        ],
        responses: authedResponses({ "200": ok(arrayOf(ref("WorkspaceMember"))) }),
      }),
      post: operation({ tags: ["Workspaces"], summary: "Add a workspace member", operationId: "addWorkspaceMember", parameters: [idParam()], requestBody: jsonBody(ref("AddWorkspaceMemberBody")), responses: authedResponses({ "200": ok(ref("WorkspaceMember")) }) }),
    },
    "/workspaces/{id}/member-candidates": pathItem("get", operation({ tags: ["Workspaces"], summary: "List users that can be added to a workspace", operationId: "listWorkspaceMemberCandidates", parameters: [idParam()], responses: authedResponses({ "200": ok(arrayOf(ref("User"))) }) })),
    "/workspaces/{id}/members/{userId}": {
      patch: operation({ tags: ["Workspaces"], summary: "Update a workspace member role", operationId: "updateWorkspaceMember", parameters: [idParam(), idParam("userId")], requestBody: jsonBody(ref("UpdateWorkspaceMemberBody")), responses: authedResponses({ "200": ok(ref("WorkspaceMember")) }) }),
      delete: operation({ tags: ["Workspaces"], summary: "Remove a workspace member", operationId: "removeWorkspaceMember", parameters: [idParam(), idParam("userId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/workspaces/{wsId}/webhooks": {
      get: operation({
        tags: ["Webhooks"],
        summary: "List webhook endpoints",
        description: "Workspace admins see every generic webhook endpoint in the workspace. A write-capable non-admin credential (workspace key, personal key, or OAuth agent grant) that is a workspace member sees only the endpoints registered by its own connection.",
        operationId: "listWebhookEndpoints",
        parameters: [idParam("wsId", "Workspace id.")],
        responses: authedResponses({ "200": ok(arrayOf(ref("WebhookEndpoint"))) }),
      }),
      post: operation({
        tags: ["Webhooks"],
        summary: "Create a webhook endpoint",
        description: "Registers a signed HTTPS endpoint for workspace and board events. The signing secret is returned once. Workspace admins create workspace-scoped endpoints; any other write-capable credential creates an endpoint scoped to its own connection, which it can manage without admin authority. Webhooks require a paid plan on hosted Kanera.",
        operationId: "createWebhookEndpoint",
        parameters: [idParam("wsId", "Workspace id."), idempotencyKeyHeader()],
        requestBody: jsonBody(ref("CreateWebhookEndpointBody")),
        responses: authedResponses({ "201": created(ref("CreatedWebhookEndpoint")) }),
      }),
    },
    "/workspaces/{workspaceId}/webhooks/{endpointId}": {
      patch: operation({
        tags: ["Webhooks"],
        summary: "Update a webhook endpoint",
        description: "Rename, repoint, refilter, or enable/disable an endpoint the caller may manage. Re-enabling requires a paid plan on hosted Kanera.",
        operationId: "updateWebhookEndpoint",
        parameters: [idParam("workspaceId"), idParam("endpointId")],
        requestBody: jsonBody(ref("UpdateWebhookEndpointBody")),
        responses: authedResponses({ "200": ok(ref("WebhookEndpoint")) }),
      }),
      delete: operation({
        tags: ["Webhooks"],
        summary: "Delete a webhook endpoint",
        description: "Removes the endpoint and its delivery log. Returns 204 whether or not the endpoint existed within the caller's scope.",
        operationId: "deleteWebhookEndpoint",
        parameters: [idParam("workspaceId"), idParam("endpointId")],
        responses: authedResponses({ "204": noContent }),
      }),
    },
    "/workspaces/{workspaceId}/webhooks/{endpointId}/secret": pathItem("post", operation({
      tags: ["Webhooks"],
      summary: "Rotate a webhook signing secret",
      description: "Generates a new signing secret and returns it once. Deliveries signed with the previous secret stop verifying immediately.",
      operationId: "rotateWebhookEndpointSecret",
      parameters: [idParam("workspaceId"), idParam("endpointId")],
      responses: authedResponses({ "200": ok(ref("CreatedWebhookEndpoint")) }),
    })),
    "/workspaces/{workspaceId}/webhooks/{endpointId}/deliveries": pathItem("get", operation({
      tags: ["Webhooks"],
      summary: "List recent webhook deliveries",
      description: "The most recent delivery attempts for an endpoint, newest first, including response status and error text.",
      operationId: "listWebhookDeliveries",
      parameters: [idParam("workspaceId"), idParam("endpointId"), queryParam("limit", { type: "integer", minimum: 1, maximum: 25, default: 25 })],
      responses: authedResponses({ "200": ok(arrayOf(ref("WebhookDelivery"))) }),
    })),
    "/workspaces/{workspaceId}/webhooks/{endpointId}/deliveries/{deliveryId}/retry": pathItem("post", operation({
      tags: ["Webhooks"],
      summary: "Retry a failed webhook delivery",
      description: "Re-sends one delivery that exhausted its automatic retries and returns the updated delivery row. Only failed deliveries can be retried.",
      operationId: "retryWebhookDelivery",
      parameters: [idParam("workspaceId"), idParam("endpointId"), idParam("deliveryId")],
      responses: authedResponses({ "200": ok(ref("WebhookDelivery")) }),
    })),
    "/workspaces/{wsId}/automations": {
      get: operation({
        tags: ["Automations"],
        summary: "List workspace automations",
        description: "Returns active rules in execution order with their ordered actions and lifetime run statistics. Requires workspace-admin authority.",
        operationId: "listAutomations",
        parameters: [idParam("wsId", "Workspace id.")],
        responses: authedResponses({ "200": ok(arrayOf(ref("Automation"))) }),
      }),
      post: operation({
        tags: ["Automations"],
        summary: "Create an automation",
        description: "Creates a workspace rule and its ordered actions atomically. List-exit rules match the source list of a move; custom-field rules run only when an edit transitions into the configured typed value; approaching-due rules run once per due date and lead-time setting before the due day; inactivity rules run once per inactivity boundary. Enabled rules require at least one action. Requires workspace-admin authority and a write-capable credential.",
        operationId: "createAutomation",
        parameters: [idParam("wsId", "Workspace id.")],
        requestBody: jsonBody(ref("CreateAutomationBody")),
        responses: authedResponses({ "201": created(ref("Automation")) }),
      }),
    },
    "/automations/{id}": {
      patch: operation({
        tags: ["Automations"],
        summary: "Update an automation",
        description: "Updates trigger settings, enabled state, and/or replaces the ordered action list atomically. Replacing actions with an empty list disables the rule. Requires workspace-admin authority and a write-capable credential.",
        operationId: "updateAutomation",
        parameters: [idParam()],
        requestBody: jsonBody(ref("UpdateAutomationBody")),
        responses: authedResponses({ "200": ok(ref("Automation")) }),
      }),
      delete: operation({
        tags: ["Automations"],
        summary: "Delete an automation",
        description: "Archives the rule and stops future executions without undoing prior effects. Requires workspace-admin authority and a write-capable credential.",
        operationId: "deleteAutomation",
        parameters: [idParam()],
        responses: authedResponses({ "204": noContent }),
      }),
    },
    "/automations/{id}/actions": pathItem("put", operation({
      tags: ["Automations"],
      summary: "Replace automation actions",
      operationId: "setAutomationActions",
      parameters: [idParam()],
      requestBody: jsonBody(ref("SetAutomationActionsBody")),
      responses: authedResponses({ "200": ok(ref("Automation")) }),
    })),
    "/automations/{id}/move": pathItem("post", operation({
      tags: ["Automations"],
      summary: "Reorder an automation",
      operationId: "moveAutomation",
      parameters: [idParam()],
      requestBody: jsonBody(ref("MoveAutomationBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["id", "position"], properties: { id: uuid, position } }) }),
    })),
    "/automations/{id}/executions": pathItem("get", operation({
      tags: ["Automations"],
      summary: "List automation executions",
      description: "Returns retained execution outcomes newest first. Requires workspace-admin authority.",
      operationId: "listAutomationExecutions",
      parameters: [
        idParam(),
        ...pagedQueryParams(),
      ],
      responses: authedResponses({ "200": ok(arrayOf(ref("AutomationExecution"))) }),
    })),
    "/workspaces/{id}/external-links": {
      get: operation({
        tags: ["External Links"],
        summary: "List external links",
        description: "Find Kanera entities linked to records in an external system. Filtering by `provider`, `externalType`, and `externalId` returns the mapping a sync job typically needs before deciding whether to create or update a Kanera entity.",
        operationId: "listExternalLinks",
        parameters: [
          idParam(),
          queryParam("provider", { type: "string" }),
          queryParam("externalType", { type: "string" }),
          queryParam("externalId", { type: "string" }),
          queryParam("entityType", { type: "string", enum: ["card", "comment", "cardAttachment", "cardChecklist", "cardChecklistItem"] }),
          queryParam("entityId", uuid),
          queryParam("limit", { type: "integer", minimum: 1, maximum: 500, default: 100 }),
        ],
        responses: authedResponses({ "200": ok(arrayOf(ref("ExternalLink"))) }),
      }),
      post: operation({
        tags: ["External Links"],
        summary: "Create or update an external link",
        description: "Upserts a durable mapping from an external record to a Kanera entity. Use this after creating or matching a Kanera record so future sync runs are idempotent. The target entity must belong to the workspace.",
        operationId: "upsertExternalLink",
        parameters: [idParam(), ...pagedQueryParams()],
        requestBody: jsonBody(ref("UpsertExternalLinkBody")),
        responses: authedResponses({ "200": ok(ref("ExternalLink")) }),
      }),
    },
    "/workspaces/{workspaceId}/external-links/{linkId}": {
      get: operation({ tags: ["External Links"], summary: "Get an external link", operationId: "getExternalLink", parameters: [idParam("workspaceId"), idParam("linkId")], responses: authedResponses({ "200": ok(ref("ExternalLink")) }) }),
      delete: operation({ tags: ["External Links"], summary: "Delete an external link", operationId: "deleteExternalLink", parameters: [idParam("workspaceId"), idParam("linkId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/workspaces/{id}/boards": {
      get: operation({
        tags: ["Workspaces"],
        summary: "List workspace boards",
        description: "Use this after listing workspaces to find board ids. Board ids are needed for opening board detail, creating cards, and working with board notes.",
        operationId: "listWorkspaceBoards",
        parameters: [
          idParam(),
          queryParam("standardOnly", { type: "boolean" }, "When true, rejects standalone-board workspaces with 400."),
        ],
        responses: authedResponses({ "200": ok(arrayOf(ref("Board"))) }),
      }),
      post: operation({ tags: ["Boards"], summary: "Create a board", description: "Creates a board in a standard workspace. Standalone-board workspaces reject a second board.", operationId: "createBoard", parameters: [idParam("id", "Workspace id.")], requestBody: jsonBody(ref("CreateBoardBody")), responses: authedResponses({ "201": created(ref("Board")) }) }),
    },
    "/boards": pathItem("get", operation({
      tags: ["Boards"],
      summary: "List accessible boards",
      description: "Lists every board the credential can access, including standalone and explicitly shared cross-organisation boards.",
      operationId: "listAccessibleBoards",
      parameters: [...pagedQueryParams()],
      responses: authedResponses({ "200": ok(arrayOf(ref("AccessibleBoard"))) }),
    })),
    "/boards/{id}": {
      get: operation({ tags: ["Boards"], summary: "Get a board", description: "Returns the lightweight board row. Set includeCards=false to include workspace configuration without hydrating cards.", operationId: "getBoard", parameters: [idParam(), queryParam("includeCards", { type: "boolean" })], responses: authedResponses({ "200": ok({ oneOf: [ref("Board"), ref("BoardDetail")] }) }) }),
      patch: operation({ tags: ["Boards"], summary: "Update a board", description: "For a standalone board, name, icon, and icon color are also mirrored onto its hidden workspace.", operationId: "updateBoard", parameters: [idParam()], requestBody: jsonBody(ref("UpdateBoardBody")), responses: authedResponses({ "200": ok(ref("Board")) }) }),
      delete: operation({ tags: ["Boards"], summary: "Delete a board", description: "Deleting a standalone board also deletes its hidden workspace and all workspace-scoped configuration. Deleting a standard board leaves its workspace intact.", operationId: "deleteBoard", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
    },
    "/boards/{id}/open": pathItem("post", operation({
      tags: ["Boards"],
      summary: "Open board detail",
      description: "Returns board metadata and workspace-scoped configuration. Set `includeCards=false` for metadata only. To include cards, both `listId` and `cardLimit` are required; at most 100 cards from that one list are returned, with `cardPage.hasMore` indicating whether to request the next offset.",
      operationId: "openBoard",
      parameters: [
        idParam(),
        queryParam("includeCompleted", { type: "boolean" }, "Include completed cards."),
        queryParam("archived", { type: "boolean" }, "Return archived cards."),
        queryParam("completedFrom", { oneOf: [{ type: "string", format: "date" }, dateTime] }),
        queryParam("completedTo", { oneOf: [{ type: "string", format: "date" }, dateTime] }),
        queryParam("includeCards", { type: "boolean", default: true }, "Set false to omit cards and skip card hydration. Otherwise listId and cardLimit are required."),
        queryParam("listId", uuid, "Return cards only from this workflow list."),
        queryParam("cardLimit", { type: "integer", minimum: 1, maximum: 100 }, "Maximum cards returned in this page."),
        queryParam("cardOffset", { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER, default: 0 }, "Card row offset within the selected list."),
      ],
      responses: authedResponses({ "200": ok(ref("BoardDetail")) }),
    })),
    "/boards/{id}/completed": pathItem("get", operation({
      tags: ["Boards"],
      summary: "List completed board cards",
      operationId: "listCompletedBoardCards",
      parameters: [
        idParam(),
        queryParam("from", dateTime),
        queryParam("to", dateTime),
        queryParam("listId", uuid),
        queryParam("q", { type: "string", minLength: 1, maxLength: 200 }),
        queryParam("cursor", { type: "string", minLength: 1 }),
        queryParam("limit", { type: "integer", minimum: 1, maximum: 100, default: 30 }),
      ],
      responses: authedResponses({ "200": ok(ref("CompletedCardsPage")) }),
    })),
    "/boards/{id}/work-done": pathItem("get", operation({
      tags: ["Boards"],
      summary: "List board work activity",
      description: "Lists created, moved, completed, and checklist-completion events within the requested time window.",
      operationId: "listBoardWorkDone",
      parameters: [
        idParam(),
        queryParam("from", dateTime, "Inclusive window start.", true),
        queryParam("to", dateTime, "Inclusive window end.", true),
        queryParam("timeZone", { type: "string", default: "UTC" }),
        queryParam("q", { type: "string", minLength: 1, maxLength: 200 }),
        queryParam("listIds", arrayOf(uuid)),
        queryParam("labelIds", arrayOf(uuid)),
        queryParam("actorIds", arrayOf(uuid)),
      ],
      responses: authedResponses({ "200": ok(ref("WorkDonePage")) }),
    })),
    "/boards/{id}/work-done/summary": pathItem("get", operation({
      tags: ["Boards"],
      summary: "Summarize board work activity",
      operationId: "summarizeBoardWorkDone",
      parameters: [
        idParam(),
        queryParam("from", dateTime, "Inclusive window start.", true),
        queryParam("to", dateTime, "Inclusive window end.", true),
        queryParam("timeZone", { type: "string", default: "UTC" }),
        queryParam("q", { type: "string", minLength: 1, maxLength: 200 }),
        queryParam("listIds", arrayOf(uuid)),
        queryParam("labelIds", arrayOf(uuid)),
        queryParam("actorIds", arrayOf(uuid)),
      ],
      responses: authedResponses({ "200": ok(ref("WorkDoneSummary")) }),
    })),
    "/boards/{id}/move": pathItem("post", operation({ tags: ["Boards"], summary: "Move a board", operationId: "moveBoard", parameters: [idParam()], requestBody: jsonBody(ref("MoveBoardBody")), responses: authedResponses({ "200": ok(ref("Board")) }) })),
    "/boards/{id}/background": pathItem("patch", operation({ tags: ["Boards"], summary: "Update board background", operationId: "updateBoardBackground", parameters: [idParam()], requestBody: jsonBody(ref("UpdateBoardBackgroundBody")), responses: authedResponses({ "200": ok(ref("Board")) }) })),
    "/boards/{id}/transfer-targets": pathItem("get", operation({ tags: ["Boards"], summary: "List accessible card transfer targets", operationId: "listBoardTransferTargets", parameters: [idParam()], responses: authedResponses({ "200": ok(arrayOf(ref("Board"))) }) })),
    "/boards/{id}/members": {
      get: operation({ tags: ["Board Access"], summary: "List board members", description: "Returns explicit board permissions plus inherited pinned administrators. Requires board-management access.", operationId: "listBoardMembers", parameters: [idParam()], responses: authedResponses({ "200": ok(arrayOf(ref("BoardMember"))) }) }),
      post: operation({ tags: ["Board Access"], summary: "Add a board member", description: "Grants an existing user explicit board permission. Standalone boards accept active organisation members directly; cross-organisation guests remain subject to guest entitlement and seat limits.", operationId: "addBoardMember", parameters: [idParam()], requestBody: jsonBody(ref("AddBoardMemberBody")), responses: authedResponses({ "201": created(ref("BoardMember")) }) }),
    },
    "/boards/{id}/member-candidates": pathItem("get", operation({
      tags: ["Board Access"],
      summary: "List board member candidates",
      description: "Returns workspace members for standard boards and organisation members for standalone boards, identified by the response `scope`.",
      operationId: "listBoardMemberCandidates",
      parameters: [idParam()],
      responses: authedResponses({ "200": ok(ref("BoardMemberCandidates")) }),
    })),
    "/boards/{id}/invites": pathItem("get", operation({
      tags: ["Board Access"],
      summary: "List pending board invites",
      description: "Returns open guest invitations and organisation invites that grant this board. Requires board-management access.",
      operationId: "listBoardInvites",
      parameters: [idParam()],
      responses: authedResponses({ "200": ok(arrayOf(ref("BoardInvite"))) }),
    })),
    "/boards/{id}/invites/{inviteId}": pathItem("delete", operation({
      tags: ["Board Access"],
      summary: "Withdraw a board invite",
      description: "Removes this board from the invite and revokes the invite once it grants nothing else. Organisation invites require an organisation owner or admin.",
      operationId: "revokeBoardInvite",
      parameters: [idParam(), idParam("inviteId"), queryParam("kind", { type: "string", enum: ["guest", "member"] }, "The invite kind returned by listBoardInvites.", true)],
      responses: authedResponses({ "204": noContent }),
    })),
    "/boards/{id}/members/{userId}": {
      patch: operation({ tags: ["Board Access"], summary: "Update a board member", description: "Changes an explicit board permission. Pinned inherited administrators cannot be changed here.", operationId: "updateBoardMember", parameters: [idParam(), idParam("userId")], requestBody: jsonBody(ref("UpdateBoardMemberBody")), responses: authedResponses({ "200": ok(ref("BoardMember")) }) }),
      delete: operation({ tags: ["Board Access"], summary: "Remove a board member", description: "Removes explicit board access and cleans up board participation. Editors and observers, including guests, may remove themselves; removing another user requires workspace-admin access. Inherited workspace and organisation administrators cannot leave or be removed from individual boards.", operationId: "removeBoardMember", parameters: [idParam(), idParam("userId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/workspaces/{id}/guests": pathItem("get", operation({
      tags: ["Board Access"],
      summary: "List workspace board guests",
      description: "Lists accepted cross-organisation guests and pending invitations. For a standalone board, use the workspace id returned alongside the board by `GET /boards` or standalone creation.",
      operationId: "listWorkspaceBoardGuests",
      parameters: [idParam()],
      responses: authedResponses({ "200": ok(ref("StandaloneBoardGuests")) }),
    })),
    "/workspaces/{id}/guests/seat-preview": pathItem("post", operation({
      tags: ["Board Access"],
      summary: "Preview guest seat usage",
      description: "Checks whether granting the selected board to a cross-organisation recipient would require a paid guest seat. Pending bundled boards are included for unregistered recipients; acceptance repeats the capacity check transactionally.",
      operationId: "previewBoardGuestSeat",
      parameters: [idParam()],
      requestBody: jsonBody(ref("StandaloneBoardGuestInvitationBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["paidGuestSeatRequired", "paidGuestSeatActive"], properties: { paidGuestSeatRequired: { type: "boolean" }, paidGuestSeatActive: { type: "boolean" } } }) }),
    })),
    "/workspaces/{id}/guests/invitations": pathItem("post", operation({
      tags: ["Board Access"],
      summary: "Invite a board guest",
      description: "Invites a cross-organisation guest by email. Existing Kanera users receive access immediately; new users receive an invitation. Guest plan, one-free-board allowance, and paid-seat limits are enforced by the server.",
      operationId: "inviteBoardGuest",
      parameters: [idParam()],
      requestBody: jsonBody(ref("StandaloneBoardGuestInvitationBody")),
      responses: authedResponses({ "201": created({ type: "object", additionalProperties: true }) }),
    })),
    "/workspaces/{id}/guests/invitations/{invitationId}": pathItem("delete", operation({
      tags: ["Board Access"],
      summary: "Revoke a board guest invitation",
      operationId: "revokeBoardGuestInvitation",
      parameters: [idParam(), idParam("invitationId")],
      responses: authedResponses({ "204": noContent }),
    })),
    "/workspaces/{id}/guests/{boardId}/{userId}": pathItem("delete", operation({
      tags: ["Board Access"],
      summary: "Remove an accepted board guest",
      description: "Removes a cross-organisation guest and releases any no-longer-needed paid guest seat without reducing the purchased seat limit.",
      operationId: "removeBoardGuest",
      parameters: [idParam(), idParam("boardId"), idParam("userId")],
      responses: authedResponses({ "204": noContent }),
    })),
    "/workspaces/{wsId}/lists": pathItem("post", operation({ tags: ["Lists"], summary: "Create a workspace list", operationId: "createList", parameters: [idParam("wsId", "Workspace id.")], requestBody: jsonBody(ref("CreateListBody")), responses: authedResponses({ "201": created(ref("List")) }) })),
    "/lists/{id}": {
      patch: operation({ tags: ["Lists"], summary: "Update a list", operationId: "updateList", parameters: [idParam()], requestBody: jsonBody(ref("UpdateListBody")), responses: authedResponses({ "200": ok(ref("List")) }) }),
      delete: operation({ tags: ["Lists"], summary: "Archive a list", operationId: "archiveList", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
    },
    "/lists/{id}/cards/move": pathItem("post", operation({ tags: ["Lists"], summary: "Move cards between lists in bulk", operationId: "moveListCards", parameters: [idParam()], requestBody: jsonBody(ref("MoveListCardsBody")), responses: authedResponses({ "200": ok({ type: "object", required: ["moved"], properties: { moved: { type: "integer" }, cards: { type: "array", description: "The moved cards and the positions they left. Present only with includeCards; send as cards to undo the move.", items: { type: "object", required: ["id", "position"], properties: { id: { type: "string", format: "uuid" }, position: { type: "string" } } } } } }) }) })),
    "/lists/{id}/cards/archive": pathItem("patch", operation({ tags: ["Lists"], summary: "Archive cards in a list", operationId: "archiveListCards", parameters: [idParam()], requestBody: jsonBody(ref("ArchiveListCardsBody")), responses: authedResponses({ "200": ok({ type: "object", properties: { archived: { type: "integer" } }, required: ["archived"] }) }) })),
    "/lists/{id}/move": pathItem("post", operation({ tags: ["Lists"], summary: "Move a list", operationId: "moveList", parameters: [idParam()], requestBody: jsonBody(ref("MoveListBody")), responses: authedResponses({ "200": ok(ref("List")) }) })),
    "/boards/{boardId}/lists/{listId}/separators": pathItem("post", operation({
      tags: ["Separators"],
      summary: "Create a board-list separator",
      description: "Creates a titled, optionally colored separator at an exact card-or-separator anchor, or at the bottom when no position is supplied.",
      operationId: "createBoardSeparator",
      parameters: [idParam("boardId"), idParam("listId", "Workflow-list id.")],
      requestBody: jsonBody(ref("CreateSeparatorBody")),
      responses: authedResponses({ "201": created(ref("BoardSeparator")) }),
    })),
    "/separators/{id}": {
      patch: operation({ tags: ["Separators"], summary: "Update a board separator", operationId: "updateBoardSeparator", parameters: [idParam()], requestBody: jsonBody(ref("UpdateSeparatorBody")), responses: authedResponses({ "200": ok(ref("BoardSeparator")) }) }),
      delete: operation({ tags: ["Separators"], summary: "Delete a board separator", description: "Deletes the separator without deleting or moving cards.", operationId: "deleteBoardSeparator", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
    },
    "/separators/{id}/move": pathItem("post", operation({
      tags: ["Separators"],
      summary: "Move a board separator",
      description: "Moves the separator within any workflow list in the same workspace, relative to a card, separator, or list edge.",
      operationId: "moveBoardSeparator",
      parameters: [idParam()],
      requestBody: jsonBody(ref("MoveSeparatorBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["id", "listId", "position"], properties: { id: uuid, listId: uuid, position }, additionalProperties: false }) }),
    })),
    "/boards/{boardId}/lists/{listId}/reorder": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Reorder a board list in one request",
      description: "Moves the listed cards and separators to the top of one board's list in the given order, as if each were dragged there in turn: they go above every board's cards in the shared workspace list, and every item left out keeps its position. Like drags within a list, cards record no activity and run no automations, separators record a move, and each moved item sends its usual card or separator moved event. An order that already matches changes nothing.",
      operationId: "reorderBoardListLane",
      parameters: [idParam("boardId"), idParam("listId", "Workflow list id.")],
      requestBody: jsonBody(ref("ReorderLaneBody")),
      responses: authedResponses({ "200": ok({
        type: "object",
        required: ["boardId", "listId", "changed", "items"],
        properties: {
          boardId: uuid,
          listId: uuid,
          changed: { type: "integer", description: "Listed items that moved: all of them, or 0 when the list already started in this order." },
          items: arrayOf({ type: "object", required: ["type", "id", "position"], properties: { type: { type: "string", enum: ["card", "separator"] }, id: uuid, position }, additionalProperties: false }),
        },
        additionalProperties: false,
      }) }),
    })),
    "/workspaces/{wsId}/notes": {
      get: operation({
        tags: ["Notes"],
        summary: "List workspace notes",
        description: "Returns a flat note-tree slice at every supported nesting level. Use parentNoteId to rebuild the hierarchy. Personal scope returns only the credential owner's notes.",
        operationId: "listWorkspaceNotes",
        parameters: [idParam("wsId"), queryParam("scope", { type: "string", enum: ["personal", "team"] }, "Note visibility scope.", true), ...pagedQueryParams()],
        responses: authedResponses({ "200": ok(arrayOf(ref("Note"))) }),
      }),
      post: operation({ tags: ["Notes"], summary: "Create a workspace note", operationId: "createWorkspaceNote", parameters: [idParam("wsId")], requestBody: jsonBody(ref("CreateNoteBody")), responses: authedResponses({ "201": created(ref("Note")) }) }),
    },
    "/boards/{boardId}/notes": {
      get: operation({
        tags: ["Notes"],
        summary: "List board notes",
        description: "Returns a flat note-tree slice at every supported nesting level. Use parentNoteId to rebuild the hierarchy. Personal scope returns only the credential owner's notes.",
        operationId: "listBoardNotes",
        parameters: [idParam("boardId"), queryParam("scope", { type: "string", enum: ["personal", "team"] }, "Note visibility scope.", true), ...pagedQueryParams()],
        responses: authedResponses({ "200": ok(arrayOf(ref("Note"))) }),
      }),
      post: operation({ tags: ["Notes"], summary: "Create a board note", operationId: "createBoardNote", parameters: [idParam("boardId")], requestBody: jsonBody(ref("CreateNoteBody")), responses: authedResponses({ "201": created(ref("Note")) }) }),
    },
    "/scratchpad/notes": {
      get: operation({ tags: ["Scratchpad"], summary: "List scratchpad pages", description: "Returns every page with full content, in tab order (position ascending). A scratchpad holds at most 50 pages.", operationId: "listScratchpadNotes", responses: authedResponses({ "200": ok(arrayOf(ref("ScratchpadNote"))) }) }),
      post: operation({ tags: ["Scratchpad"], summary: "Create a scratchpad page", description: "Appends a page at the end of the tab list.", operationId: "createScratchpadNote", requestBody: jsonBody(ref("CreateScratchpadNoteBody")), responses: authedResponses({ "201": created(ref("ScratchpadNote")) }) }),
    },
    "/scratchpad/notes/{id}": {
      get: operation({ tags: ["Scratchpad"], summary: "Get a scratchpad page", description: "Returns a single personal scratchpad page with full Markdown content.", operationId: "getScratchpadNote", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("ScratchpadNote")) }) }),
      patch: operation({ tags: ["Scratchpad"], summary: "Update a scratchpad page", description: "Replaces the title and/or Markdown content. Pass `baseUpdatedAt` from your last read to receive 409 `SCRATCHPAD_STALE` instead of overwriting edits made since; without it the write is last-write-wins.", operationId: "updateScratchpadNote", parameters: [idParam()], requestBody: jsonBody(ref("UpdateScratchpadNoteBody")), responses: authedResponses({ "200": ok(ref("ScratchpadNote")), "409": { $ref: "#/components/responses/Conflict" } }) }),
    },
    "/scratchpad/capture": pathItem("post", operation({ tags: ["Scratchpad"], summary: "Capture an item to the scratchpad inbox", description: "Atomically appends `text` as an open Markdown task (`- [ ] text`) to the first page titled `pageTitle` (default `Inbox`, case-insensitive), creating that page when it does not exist.", operationId: "captureScratchpadItem", requestBody: jsonBody(ref("CaptureScratchpadItemBody")), responses: authedResponses({ "200": ok(ref("ScratchpadCapture")), "201": created(ref("ScratchpadCapture")) }) })),
    "/notes/{id}": {
      get: operation({ tags: ["Notes"], summary: "Get a note", operationId: "getNote", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("Note")) }) }),
      patch: operation({
        tags: ["Notes"],
        summary: "Update a note",
        description: "Edit title, Markdown content, icon, or color. Add external or Kanera-internal links in content. To embed an attachment, upload it first and then add its returned URL to content.",
        operationId: "updateNote",
        parameters: [idParam()],
        requestBody: jsonBody(ref("UpdateNoteBody")),
        responses: authedResponses({ "200": ok(ref("Note")) }),
      }),
    },
    "/notes/{id}/duplicate": pathItem("post", operation({
      tags: ["Notes"],
      summary: "Duplicate a note",
      description: "Copies one note's title, content, icon, color, and internal-link relationships. Descendant notes and binary attachments are not copied.",
      operationId: "duplicateNote",
      parameters: [idParam()],
      requestBody: jsonBody(ref("DuplicateNoteBody")),
      responses: authedResponses({ "201": created(ref("Note")) }),
    })),
    "/notes/{id}/move": pathItem("patch", operation({
      tags: ["Notes"],
      summary: "Move a note in its hierarchy",
      description: "Reparents or reorders a note within the same workspace/board and personal/team collection.",
      operationId: "moveNote",
      parameters: [idParam()],
      requestBody: jsonBody(ref("MoveNoteBody")),
      responses: authedResponses({ "200": ok(ref("NoteMoveResult")) }),
    })),
    "/notes/{id}/backlinks": pathItem("get", operation({ tags: ["Notes"], summary: "List note backlinks", operationId: "listNoteBacklinks", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("NoteBacklinks")) }) })),
    "/notes/{id}/attachments": {
      get: operation({ tags: ["Notes"], summary: "List note attachments", operationId: "listNoteAttachments", parameters: [idParam()], responses: authedResponses({ "200": ok(arrayOf(ref("NoteAttachment"))) }) }),
      post: operation({
        tags: ["Notes"],
        summary: "Upload a note attachment",
        description: "Uploads one file. Use source=description for inline media, then add the returned URL to the note's Markdown content; use source=attachment for a regular file attachment.",
        operationId: "uploadNoteAttachment",
        parameters: [idParam(), queryParam("source", { type: "string", enum: ["description", "attachment"], default: "attachment" })],
        requestBody: multipartBody("Upload a single note attachment file."),
        responses: authedResponses({ "201": created(ref("NoteAttachment")) }),
      }),
    },
    "/notes/{id}/lock": pathItem("post", operation({ tags: ["Notes"], summary: "Lock a note for editing", operationId: "lockNote", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("Note")) }) })),
    "/notes/{id}/unlock": pathItem("post", operation({ tags: ["Notes"], summary: "Unlock a note", operationId: "unlockNote", parameters: [idParam()], responses: authedResponses({ "204": noContent }) })),
    "/organisations/{organisationKey}/cards/by-key/{key}": pathItem("get", operation({
      tags: ["Cards"],
      summary: "Resolve a human-readable card key",
      description: "Resolves current and historical workspace prefixes case-insensitively inside the opaque organisation namespace. Missing and inaccessible cards both return 404.",
      operationId: "resolveCardKey",
      parameters: [
        { name: "organisationKey", in: "path", required: true, schema: { type: "string", pattern: "^[A-Fa-f0-9]{16}$" } },
        { name: "key", in: "path", required: true, schema: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]*$" } },
      ],
      responses: authedResponses({ "200": ok({
        type: "object",
        required: ["id", "workspaceId", "organisationKey", "boardId", "listId", "number", "key", "url"],
        properties: { id: uuid, workspaceId: uuid, organisationKey: { type: "string", pattern: CLIENT_ROUTE_KEY_PATTERN.source }, boardId: uuid, listId: uuid, number: { type: "integer", minimum: 1 }, key: { type: "string" }, url: { type: "string", format: "uri" } },
        additionalProperties: false,
      }) }),
    })),
    "/cards/{id}/detail": pathItem("get", operation({ tags: ["Cards"], summary: "Get full card detail", operationId: "getCardDetail", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("CardDetail")) }) })),
    "/boards/{boardId}/cards/content/query": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Get checklist and comment content for selected cards",
      description: "Returns only the card, checklist, and comment content needed for bounded audits and migrations, preserving the requested card order. Best-effort: requested ids that are not on this board (or not visible to the caller) are returned in missingCardIds rather than failing the request, and any card whose comment history exceeds the per-card cap is listed in truncatedCardIds (page its full history via GET /cards/{id}/comments). Comments here omit reactions and attachment metadata.",
      operationId: "getSelectedCardContent",
      parameters: [idParam("boardId")],
      requestBody: jsonBody(ref("SelectedCardContentQueryBody")),
      responses: authedResponses({ "200": ok({
        type: "object",
        required: ["cards", "missingCardIds", "truncatedCardIds"],
        properties: {
          cards: arrayOf({
            type: "object",
            required: ["card", "checklists", "comments"],
            properties: {
              card: ref("Card"),
              checklists: arrayOf(ref("Checklist")),
              comments: arrayOf(ref("ContentQueryComment")),
            },
          }),
          missingCardIds: arrayOf(uuid),
          truncatedCardIds: arrayOf(uuid),
        },
      }) }),
    })),
    "/boards/{boardId}/lists/{id}/cards": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Create a card",
      description: "Creates a card on a board in one of the workspace's shared lists. Use the list ids returned by opening the board or workspace detail. Optional customFields maps workspace field UUIDs to typed values (for example {valueText: \"production\"}); externalRef is {provider, type, id}. Both are saved atomically with the card. External references require a write-scoped workspace key or workspace admin access; existing identities return 409 and mirror: providers are reserved.",
      operationId: "createCard",
      parameters: [idParam("boardId"), idParam("id", "List id.")],
      requestBody: jsonBody(ref("CreateCardBody")),
      responses: authedResponses({ "201": created(ref("Card")) }),
    })),
    "/boards/{boardId}/lists/{id}/cards/completion": pathItem("post", operation({ tags: ["Cards"], summary: "Set completion for all cards in a list", operationId: "setListCardCompletion", parameters: [idParam("boardId"), idParam("id", "List id.")], requestBody: jsonBody(ref("SetCardCompletionBody")), responses: authedResponses({ "200": ok({ type: "object", required: ["updated"], properties: { updated: { type: "integer" } } }) }) })),
    "/boards/{boardId}/cards/bulk/completion": pathItem("patch", operation({
      tags: ["Cards"], summary: "Set completion on selected cards", operationId: "bulkSetCardCompletion", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkSetCardCompletionBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["updated", "cards", "skippedCardIds"], properties: { updated: { type: "integer" }, cards: arrayOf(ref("Card")), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/due-date": pathItem("patch", operation({
      tags: ["Cards"], summary: "Set a due date on selected cards", operationId: "bulkSetCardDueDate", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkSetCardDueDateBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["updated", "cards", "skippedCardIds"], properties: { updated: { type: "integer" }, cards: arrayOf(ref("Card")), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/labels": pathItem("patch", operation({
      tags: ["Cards"], summary: "Add or remove labels on selected cards", operationId: "bulkPatchCardLabels", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkPatchCardLabelsBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["updated", "updatedCardIds", "skippedCardIds"], properties: { updated: { type: "integer" }, updatedCardIds: arrayOf(uuid), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/assignees": pathItem("patch", operation({
      tags: ["Cards"], summary: "Add or remove assignees on selected cards", operationId: "bulkPatchCardAssignees", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkPatchCardAssigneesBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["updated", "updatedCardIds", "skippedCardIds"], properties: { updated: { type: "integer" }, updatedCardIds: arrayOf(uuid), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/move": pathItem("post", operation({
      tags: ["Cards"], summary: "Move selected cards to a list", operationId: "bulkMoveCards", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkMoveCardsBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["moved", "cards", "skippedCardIds"], properties: { moved: { type: "integer" }, cards: arrayOf(ref("Card")), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/archive": pathItem("patch", operation({
      tags: ["Cards"], summary: "Archive selected cards", operationId: "bulkArchiveCards", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkArchiveCardsBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["archived", "cards", "skippedCardIds"], properties: { archived: { type: "integer" }, cards: arrayOf(ref("Card")), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/duplicate": pathItem("post", operation({
      tags: ["Cards"], summary: "Duplicate selected cards", operationId: "bulkDuplicateCards", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkDuplicateCardsBody")),
      responses: authedResponses({ "201": created({ type: "object", required: ["duplicated", "cards", "skippedCardIds"], properties: { duplicated: { type: "integer" }, cards: arrayOf(ref("Card")), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/create": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Create several cards",
      description: `Creates up to ${dto.BULK_CREATE_CARDS_MAX} cards on one board, each with optional labels, assignees, customFields, externalRef, start date, and due date, appended to the bottom of its list in request order. Every card is validated before any is created, so an invalid label, assignee, list, custom field, or external reference rejects the whole request and names the offending \`cards[i]\`. Each card commits atomically with its custom fields and external reference; the batch is not a single transaction. External references follow the permissions and uniqueness rules of single-card creation. Each card then fires the same automations, notifications, and webhooks as a single create. Send an Idempotency-Key to retry safely.`,
      operationId: "bulkCreateCards",
      parameters: [idParam("boardId")],
      requestBody: jsonBody(ref("BulkCreateCardsBody")),
      responses: authedResponses({ "201": created({ type: "object", required: ["created", "cards"], properties: { created: { type: "integer" }, cards: arrayOf(ref("Card")) } }) }),
    })),
    "/boards/{boardId}/cards/bulk/custom-fields": pathItem("patch", operation({
      tags: ["Cards"], summary: "Set one custom field on selected cards", operationId: "bulkSetCardCustomField", parameters: [idParam("boardId")], requestBody: jsonBody(ref("BulkSetCardCustomFieldBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["updated", "values", "clearedCardIds", "skippedCardIds"], properties: { updated: { type: "integer" }, values: arrayOf(ref("CustomFieldValue")), clearedCardIds: arrayOf(uuid), skippedCardIds: arrayOf(uuid) } }) }),
    })),
    "/cards/{id}": pathItem("patch", operation({
      tags: ["Cards"],
      summary: "Update a card",
      description: "Updates core card fields such as title, description, and due date. Use the dedicated card endpoints for labels, assignees, custom fields, movement, completion, and attachments.",
      operationId: "updateCard",
      parameters: [idParam()],
      requestBody: jsonBody(ref("UpdateCardBody")),
      responses: authedResponses({ "200": ok(ref("Card")) }),
    })),
    "/cards/{id}/completion": pathItem("patch", operation({ tags: ["Cards"], summary: "Set card completion", operationId: "setCardCompletion", parameters: [idParam()], requestBody: jsonBody(ref("SetCardCompletionBody")), responses: authedResponses({ "200": ok(ref("Card")) }) })),
    "/cards/{id}/in-progress-time": pathItem("put", operation({
      tags: ["Cards"],
      summary: "Correct a card's time in progress",
      description: "Workspace admins only. Sets the card's tracked time in progress (working seconds) as of now and records a card activity entry with the previous and new totals. A running stint keeps running from the corrected total.",
      operationId: "setCardInProgressTime",
      parameters: [idParam()],
      requestBody: jsonBody(ref("SetInProgressTimeBody")),
      responses: authedResponses({ "200": ok(ref("Card")) }),
    })),
    "/cards/{id}/move": pathItem("post", operation({ tags: ["Cards"], summary: "Move a card", operationId: "moveCard", parameters: [idParam()], requestBody: jsonBody(ref("MoveCardBody")), responses: authedResponses({ "200": ok(ref("Card")) }) })),
    "/cards/{id}/duplicate": pathItem("post", operation({ tags: ["Cards"], summary: "Duplicate a card", operationId: "duplicateCard", parameters: [idParam()], requestBody: jsonBody(ref("DuplicateCardBody")), responses: authedResponses({ "201": created(ref("Card")) }) })),
    "/cards/{id}/move-to-board": pathItem("post", operation({ tags: ["Cards"], summary: "Move a card to another board", operationId: "moveCardToBoard", parameters: [idParam()], requestBody: jsonBody(ref("MoveCardToBoardBody")), responses: authedResponses({ "200": ok(ref("Card")) }) })),
    "/cards/{id}/custom-fields/{fieldId}": {
      put: operation({ tags: ["Cards"], summary: "Set a card custom field value", operationId: "setCardCustomFieldValue", parameters: [idParam(), idParam("fieldId")], requestBody: jsonBody(ref("SetCustomFieldValueBody")), responses: authedResponses({ "200": ok(ref("CustomFieldValue")) }) }),
      delete: operation({ tags: ["Cards"], summary: "Clear a card custom field value", operationId: "clearCardCustomFieldValue", parameters: [idParam(), idParam("fieldId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/cards/{id}/recurrence": {
      get: operation({ tags: ["Cards"], summary: "Get a card's repeat rule and history", description: "Readable from any card of the series. `runs` holds the latest dates, newest first, including skipped ones.", operationId: "getCardRecurrence", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("CardRecurrenceDetail")) }) }),
      put: operation({ tags: ["Cards"], summary: "Set a card's repeat rule", description: "Replaces the whole rule. New cards copy this one with checklists unticked and dates moved to match; comments and attachments are not copied. Dates follow the credential owner's time zone and scheduled cards appear at 07:00. Returns 403 `PLAN_LIMIT` when the organisation's plan allows no more repeating cards.", operationId: "setCardRecurrence", parameters: [idParam()], requestBody: jsonBody(ref("SetCardRecurrenceBody")), responses: authedResponses({ "200": ok(ref("CardRecurrenceDetail")) }) }),
      delete: operation({ tags: ["Cards"], summary: "Stop a card repeating", description: "Cards already created stay. Does nothing when the card does not carry the rule.", operationId: "clearCardRecurrence", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("CardRecurrenceDetail")) }) }),
    },
    "/cards/{id}/checklists": {
      get: operation({
        tags: ["Cards"],
        summary: "List a card's checklists",
        description: "Returns the card's checklists in display order without the rest of card detail. Sub-checklists are returned in the same flat array and name their owning item in parentItemId. With checklistId, returns that checklist followed by the sub-checklists owned by its items.",
        operationId: "listCardChecklists",
        parameters: [idParam(), queryParam("checklistId", uuid, "Return only this checklist and the sub-checklists owned by its items.")],
        responses: authedResponses({ "200": ok({ type: "object", required: ["checklists"], properties: { checklists: arrayOf(ref("Checklist")) } }) }),
      }),
      post: operation({
        tags: ["Cards"],
        summary: "Create a checklist, optionally with its items and sub-checklists",
        description: "Creates a card-level checklist, or a sub-checklist when parentItemId names a top-level item. Optional `items` are created atomically in order with server-generated ids; each top-level item may carry description, assignee, due date, completion, and `subChecklists`. Sub-checklists are one level deep: only top-level items own sub-checklists, and sub-checklist items support only `text` and `completed`. Unknown or unsupported fields are rejected with their JSON path (for example `items[2].subChecklists[0].items[1].assigneeId`), and the whole request is validated before anything is written. Supply an Idempotency-Key when retrying.",
        operationId: "createChecklist",
        parameters: [idParam()],
        requestBody: jsonBody(ref("CreateChecklistBody")),
        responses: authedResponses({ "201": created(ref("CreatedChecklist")) }),
      }),
    },
    "/cards/{id}/checklists/{checklistId}": {
      patch: operation({ tags: ["Cards"], summary: "Update a checklist", operationId: "updateChecklist", parameters: [idParam(), idParam("checklistId")], requestBody: jsonBody(ref("UpdateChecklistBody")), responses: authedResponses({ "200": ok(ref("Checklist")) }) }),
      delete: operation({ tags: ["Cards"], summary: "Delete a checklist", operationId: "deleteChecklist", parameters: [idParam(), idParam("checklistId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/cards/{id}/checklists/{checklistId}/move": pathItem("post", operation({ tags: ["Cards"], summary: "Move a checklist", operationId: "moveChecklist", parameters: [idParam(), idParam("checklistId")], requestBody: jsonBody(ref("MoveChecklistBody")), responses: authedResponses({ "200": ok(ref("Checklist")) }) })),
    "/cards/{id}/checklists/{checklistId}/items": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Create a checklist item",
      description: "`{ \"text\": \"...\" }` is the minimal body. A top-level item may also set description, assignee, due date, completion, and initial `subChecklists`; place it with one of afterItemId/beforeItemId (null after = top, null before = bottom) or omit both to append. Sub-checklists are one level deep: only top-level items own sub-checklists, and sub-checklist items support only `text` and `completed`. Unknown or unsupported fields are rejected with their JSON path (for example `items[2].subChecklists[0].items[1].assigneeId`), and the whole request is validated before anything is written. Supply an Idempotency-Key when retrying.",
      operationId: "createChecklistItem",
      parameters: [idParam(), idParam("checklistId")],
      requestBody: jsonBody(ref("CreateChecklistItemBody")),
      responses: authedResponses({ "201": created(ref("CreatedChecklistItem")) }),
    })),
    "/cards/{id}/checklists/{checklistId}/items/batch": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Create several items in one checklist",
      description: "Atomically creates up to 200 items (500 including sub-checklist items) contiguously in request order, at the optional anchor or appended. Results preserve request order and include generated ids for items and sub-checklists. Sub-checklists are one level deep: only top-level items own sub-checklists, and sub-checklist items support only `text` and `completed`. Unknown or unsupported fields are rejected with their JSON path (for example `items[2].subChecklists[0].items[1].assigneeId`), and the whole request is validated before anything is written. Supply an Idempotency-Key when retrying.",
      operationId: "createChecklistItems",
      parameters: [idParam(), idParam("checklistId")],
      requestBody: jsonBody(ref("CreateChecklistItemsBody")),
      responses: authedResponses({ "201": created({ type: "object", required: ["items"], properties: { items: arrayOf(ref("CreatedChecklistItem")) } }) }),
    })),
    "/cards/{id}/checklist-items": pathItem("patch", operation({
      tags: ["Cards"],
      summary: "Update selected checklist items",
      description: "Applies different changes to up to 200 chosen items on one card in one transaction, for example completing five steps or assigning different owners. Each entry names an itemId; the server derives its checklist and rejects items that are not on this card. The whole batch is validated before writing, and errors name the entry (for example `updates[3].changes.assigneeId`). Activity, notifications, and automations match the equivalent single-item updates. To set one assignee or due date on every item in a checklist, use the checklist bulk route instead.",
      operationId: "updateChecklistItems",
      parameters: [idParam()],
      requestBody: jsonBody(ref("UpdateChecklistItemsBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["items"], properties: { items: arrayOf(ref("ChecklistItem")) } }) }),
    })),
    "/cards/{id}/checklist-items/{itemId}": {
      patch: operation({ tags: ["Cards"], summary: "Update a checklist item by id", description: "Same as the checklist-scoped item update; the server derives the containing checklist and requires the item to be on this card.", operationId: "updateChecklistItemById", parameters: [idParam(), idParam("itemId")], requestBody: jsonBody(ref("UpdateChecklistItemBody")), responses: authedResponses({ "200": ok(ref("ChecklistItem")) }) }),
      delete: operation({ tags: ["Cards"], summary: "Delete a checklist item by id", description: "Same as the checklist-scoped item delete; the server derives the containing checklist and requires the item to be on this card.", operationId: "deleteChecklistItemById", parameters: [idParam(), idParam("itemId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/cards/{id}/checklist-items/{itemId}/move": pathItem("post", operation({ tags: ["Cards"], summary: "Move a checklist item by id", description: "Same as the checklist-scoped item move. Items move only within one ownership group: between top-level checklists, or between sub-checklists of the same parent item; an item can never change nesting depth or parent.", operationId: "moveChecklistItemById", parameters: [idParam(), idParam("itemId")], requestBody: jsonBody(ref("MoveChecklistItemBody")), responses: authedResponses({ "200": ok(ref("ChecklistItem")) }) })),
    "/boards/{boardId}/checklist-items/bulk/create": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Create selected checklist items in bulk",
      description: "Atomically creates up to 200 items across checklists and cards in one board. Results preserve request order. Supply an Idempotency-Key when retrying this otherwise non-idempotent create.",
      operationId: "bulkCreateChecklistItems",
      parameters: [idParam("boardId")],
      requestBody: jsonBody(ref("BulkCreateChecklistItemsBody")),
      responses: authedResponses({ "201": created({ type: "object", required: ["created", "items"], properties: { created: { type: "integer" }, items: arrayOf(ref("ChecklistItem")) } }) }),
    })),
    "/cards/{id}/checklists/{checklistId}/items/bulk": pathItem("patch", operation({
      tags: ["Cards"],
      summary: "Set the assignee or due date on every item in a checklist",
      description: "Applies one assignee and/or due date to every item in the checklist. To change chosen items individually, use PATCH /cards/{id}/checklist-items.",
      operationId: "bulkUpdateChecklistItems",
      parameters: [idParam(), idParam("checklistId")],
      requestBody: jsonBody(ref("BulkUpdateChecklistItemsBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["items"], properties: { items: arrayOf(ref("ChecklistItem")) } }) }),
    })),
    "/boards/{boardId}/checklist-items/bulk/descriptions": pathItem("patch", operation({
      tags: ["Cards"],
      summary: "Set selected checklist-item descriptions in bulk",
      description: "Atomically validates and updates up to 200 top-level checklist items across cards in one board. Repeated values are returned as unchanged without new activity.",
      operationId: "bulkSetChecklistItemDescriptions",
      parameters: [idParam("boardId")],
      requestBody: jsonBody(ref("BulkSetChecklistItemDescriptionsBody")),
      responses: authedResponses({ "200": ok({
        type: "object",
        required: ["updated", "items", "unchangedItemIds"],
        properties: {
          updated: { type: "integer" },
          items: arrayOf({
            type: "object",
            required: ["cardId", "checklistId", "item"],
            properties: { cardId: uuid, checklistId: uuid, item: ref("ChecklistItem") },
          }),
          unchangedItemIds: arrayOf(uuid),
        },
      }) }),
    })),
    "/cards/{id}/checklists/{checklistId}/items/{itemId}": {
      patch: operation({ tags: ["Cards"], summary: "Update a checklist item, including its description", operationId: "updateChecklistItem", parameters: [idParam(), idParam("checklistId"), idParam("itemId")], requestBody: jsonBody(ref("UpdateChecklistItemBody")), responses: authedResponses({ "200": ok(ref("ChecklistItem")) }) }),
      delete: operation({ tags: ["Cards"], summary: "Delete a checklist item", operationId: "deleteChecklistItem", parameters: [idParam(), idParam("checklistId"), idParam("itemId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/cards/{id}/checklists/{checklistId}/items/{itemId}/move": pathItem("post", operation({ tags: ["Cards"], summary: "Move a checklist item", description: "Items move only within one ownership group: between top-level checklists, or between sub-checklists of the same parent item; an item can never change nesting depth or parent.", operationId: "moveChecklistItem", parameters: [idParam(), idParam("checklistId"), idParam("itemId")], requestBody: jsonBody(ref("MoveChecklistItemBody")), responses: authedResponses({ "200": ok(ref("ChecklistItem")) }) })),
    "/cards/completion-warning": pathItem("post", operation({
      tags: ["Cards"], summary: "Check for blocked work before completing cards", operationId: "checkCardCompletionWarning",
      description: "Advisory preflight for interactive clients. Returns only the number of active blocked cards, including private blockers without identifying them. Does not prevent completion.",
      requestBody: jsonBody(ref("CompletionWarningBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["blockedCardCount"], properties: { blockedCardCount: { type: "integer", minimum: 0 } } }) }),
    })),
    "/cards/dependency-graph": pathItem("post", operation({
      tags: ["Cards"], summary: "Map blocking chains", operationId: "getDependencyGraph",
      description: "Read-only map of dependency chains for exactly one scope: `boardId`, `workspaceId`, or up to 2000 `cardIds` (pass one card to ask what blocks it and what it holds up). Seeds are the scope's open cards with any relation; the walk follows `blocks` relations in both directions across boards, through open cards the caller can open. Completed blockers appear but are not walked through, and `relates_to` neighbours are added one hop from the seeds only. Cards on boards the caller cannot open are never returned or walked through; they only count toward `blockedByCount`. A workspace-scoped key sees nothing outside its workspace. Stops at 400 cards and sets `truncated`. `boards`, `lists`, `labels` and `people` name what the returned cards reference.",
      requestBody: jsonBody(ref("DependencyGraphBody")),
      responses: authedResponses({ "200": ok(ref("DependencyGraph")) }),
    })),
    "/cards/schedule": pathItem("post", operation({
      tags: ["Cards"], summary: "Compute the schedule and critical path", operationId: "getSchedule",
      description: "Read-only schedule for one scope, `boardId` or `workspaceId`, computed by the same critical-path engine as the Timeline view so an agent and the person looking at the chart never disagree. Open (not completed, not archived) cards only; `blocks` is finish-to-start and everything is measured in working days (Monday to Friday). Each card gets its planned bar, earliest and latest start/finish, slack, whether it is on the critical path, and its conflicts (an open blocker planned to finish on or after the card's planned start, with the working days the card would have to move). Chains into other boards are followed completely through cards the caller can open; a card on a board the caller cannot open is left out and its dependents simply have one blocker fewer. `summary.projectedFinish` against `summary.latestDue` says whether the plan still holds (`slipDays`). Returns the complete accessible schedule.",
      requestBody: jsonBody(ref("ScheduleBody")),
      responses: authedResponses({ "200": ok(ref("Schedule")) }),
    })),
    "/cards/{id}/relations": {
      get: operation({ tags: ["Cards"], summary: "List a card's relations", description: "Blocks, blocked-by and relates-to relations the caller can see. Open blockers the caller cannot open are only counted in `hiddenBlockerCount`.", operationId: "listCardRelations", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("CardRelations")) }) }),
      post: operation({
        tags: ["Cards"],
        summary: "Add a card relation",
        description: "Relates this card to another card in the same workspace. `direction` is from this card's side: `blocks` (this card blocks the target), `blocked_by` (the target blocks this card) or `relates_to`. Needs edit access to this card and read access to the target. A relation that would create a blocking cycle is rejected. Adding an existing relation returns it with 200.",
        operationId: "addCardRelation",
        parameters: [idParam()],
        requestBody: jsonBody(ref("AddCardRelationBody")),
        responses: authedResponses({ "201": created(ref("CardRelation")), "200": ok(ref("CardRelation")) }),
      }),
    },
    "/cards/{id}/relations/{relationId}": pathItem("delete", operation({ tags: ["Cards"], summary: "Remove a card relation", description: "Either card of the relation may remove it.", operationId: "removeCardRelation", parameters: [idParam(), idParam("relationId")], responses: authedResponses({ "204": noContent }) })),
    "/cards/{id}/archive": pathItem("patch", operation({ tags: ["Cards"], summary: "Archive or restore a card", operationId: "setCardArchived", parameters: [idParam()], requestBody: jsonBody(ref("SetCardArchivedBody")), responses: authedResponses({ "200": ok(ref("Card")) }) })),
    "/cards/{id}/labels": pathItem("put", operation({ tags: ["Cards"], summary: "Replace card labels", operationId: "setCardLabels", parameters: [idParam()], requestBody: jsonBody(ref("SetCardLabelsBody")), responses: authedResponses({ "200": ok(ref("CardDetail")) }) })),
    "/cards/{id}/assignees": pathItem("put", operation({ tags: ["Cards"], summary: "Replace card assignees", operationId: "setCardAssignees", parameters: [idParam()], requestBody: jsonBody(ref("SetCardAssigneesBody")), responses: authedResponses({ "200": ok(ref("CardDetail")) }) })),
    "/cards/{id}/attachments": {
      get: operation({ tags: ["Attachments"], summary: "List card attachments", operationId: "listCardAttachments", parameters: [idParam()], responses: authedResponses({ "200": ok(arrayOf(ref("CardAttachment"))) }) }),
      post: operation({
        tags: ["Attachments"],
        summary: "Upload a card attachment",
        description: "Upload a file to a card. For inline images in descriptions or comments, upload the image first, use the returned `url` in Markdown/HTML, then save the description or comment. Integration requests are rejected if inline media points at a non-Kanera URL. Use `source=description` for description embeds and `source=comment` with `attachmentIds` on comment creation/update for comment embeds.",
        operationId: "uploadCardAttachment",
        parameters: [
          idParam(),
          queryParam("source", { type: "string", enum: ["description", "attachment", "comment"], default: "attachment" }),
          queryParam("commentId", uuid, "Existing comment id to attach to. Usually omit this and pass returned attachment ids in `attachmentIds` when creating or updating a comment."),
        ],
        requestBody: multipartBody("Upload a single card attachment file."),
        responses: authedResponses({ "201": created(ref("CardAttachment")) }),
      }),
    },
    "/cards/{id}/cover": pathItem("patch", operation({ tags: ["Attachments"], summary: "Set or clear a card cover image", operationId: "setCardCover", parameters: [idParam()], requestBody: jsonBody({ type: "object", required: ["attachmentId"], properties: { attachmentId: nullable(uuid) } }), responses: authedResponses({ "200": ok(ref("CardDetail")) }) })),
    "/cards/{id}/attachments/{attachmentId}": {
      get: operation({ tags: ["Attachments"], summary: "Get a card attachment", operationId: "getCardAttachment", parameters: [idParam(), idParam("attachmentId")], responses: authedResponses({ "200": ok(ref("CardAttachment")) }) }),
      delete: operation({ tags: ["Attachments"], summary: "Delete a card attachment", operationId: "deleteCardAttachment", parameters: [idParam(), idParam("attachmentId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/workspaces/{wsId}/custom-fields": pathItem("post", operation({ tags: ["Custom Fields"], summary: "Create a custom field", operationId: "createCustomField", parameters: [idParam("wsId")], requestBody: jsonBody(ref("CreateCustomFieldBody")), responses: authedResponses({ "201": created(ref("CustomField")) }) })),
    "/custom-fields/{id}": {
      patch: operation({ tags: ["Custom Fields"], summary: "Update a custom field", operationId: "updateCustomField", parameters: [idParam()], requestBody: jsonBody(ref("UpdateCustomFieldBody")), responses: authedResponses({ "200": ok(ref("CustomField")) }) }),
      delete: operation({ tags: ["Custom Fields"], summary: "Archive a custom field", operationId: "archiveCustomField", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
    },
    "/custom-fields/{id}/move": pathItem("post", operation({ tags: ["Custom Fields"], summary: "Move a custom field", operationId: "moveCustomField", parameters: [idParam()], requestBody: jsonBody(ref("MoveCustomFieldBody")), responses: authedResponses({ "200": ok(ref("CustomField")) }) })),
    "/custom-fields/{id}/options": pathItem("post", operation({ tags: ["Custom Fields"], summary: "Add a select field option", operationId: "createCustomFieldOption", parameters: [idParam()], requestBody: jsonBody(ref("CreateCustomFieldOptionBody")), responses: authedResponses({ "201": created(ref("CustomFieldOption")) }) })),
    "/options/{optionId}": {
      patch: operation({ tags: ["Custom Fields"], summary: "Update a select field option", operationId: "updateCustomFieldOption", parameters: [idParam("optionId")], requestBody: jsonBody(ref("UpdateCustomFieldOptionBody")), responses: authedResponses({ "200": ok(ref("CustomFieldOption")) }) }),
      delete: operation({ tags: ["Custom Fields"], summary: "Archive a select field option", operationId: "archiveCustomFieldOption", parameters: [idParam("optionId")], responses: authedResponses({ "204": noContent }) }),
    },
    "/options/{optionId}/move": pathItem("post", operation({ tags: ["Custom Fields"], summary: "Move a select field option", operationId: "moveCustomFieldOption", parameters: [idParam("optionId")], requestBody: jsonBody(ref("MoveCustomFieldOptionBody")), responses: authedResponses({ "200": ok(ref("CustomFieldOption")) }) })),
    "/workspaces/{wsId}/card-labels": pathItem("post", operation({ tags: ["Card Labels"], summary: "Create a card label", operationId: "createCardLabel", parameters: [idParam("wsId")], requestBody: jsonBody(ref("CreateCardLabelBody")), responses: authedResponses({ "201": created(ref("CardLabel")) }) })),
    "/card-labels/{id}": {
      patch: operation({ tags: ["Card Labels"], summary: "Update a card label", operationId: "updateCardLabel", parameters: [idParam()], requestBody: jsonBody(ref("UpdateCardLabelBody")), responses: authedResponses({ "200": ok(ref("CardLabel")) }) }),
      delete: operation({ tags: ["Card Labels"], summary: "Delete a card label", operationId: "deleteCardLabel", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
    },
    "/card-labels/{id}/move": pathItem("post", operation({ tags: ["Card Labels"], summary: "Move a card label", operationId: "moveCardLabel", parameters: [idParam()], requestBody: jsonBody(ref("MoveCardLabelBody")), responses: authedResponses({ "200": ok(ref("CardLabel")) }) })),
    "/search": {
      get: operation({
        tags: ["Search"],
        summary: "Search accessible Kanera content in grouped collections",
        description: "Searches accessible cards, notes, comments, and attachment filenames. The limit applies separately to each result collection; use POST /search/query for one relevance-ranked total limit and explicit result types.",
        operationId: "searchContent",
        parameters: [
          queryParam("q", { type: "string", minLength: 1, maxLength: 200 }, "Words, phrase, or card key to find.", true),
          queryParam("limit", { type: "integer", minimum: 1, maximum: 20 }, "Maximum rows in each entity collection."),
          queryParam("workspaceId", { type: "string", format: "uuid" }, "Limit accessible results to this workspace before ranking and limiting."),
          queryParam("relationCardId", { type: "string", format: "uuid" }, "Exclude this readable card and its existing relationships from card candidates."),
          queryParam("relationDirection", { type: "string", enum: ["blocks", "blocked_by", "relates_to"] }, "Relationship direction to exclude, used with relationCardId."),
        ],
        responses: authedResponses({ "200": ok(ref("GroupedSearchResponse")) }),
      }),
      post: operation({
        tags: ["Search"],
        summary: "Search accessible Kanera content for an agent",
        description: "Returns one relevance-ranked result stream across cards, comments, notes, and attachment filenames. The total limit applies across all requested types. Every result identifies its type and includes accessible workspace/board/card context plus a canonical Kanera URL.",
        operationId: "queryAgentSearch",
        requestBody: jsonBody(ref("AgentSearchQueryBody")),
        responses: authedResponses({ "200": ok(ref("AgentSearchResponse")) }),
      }),
    },
    "/work/history/query": pathItem("post", operation({
      tags: ["Activity"],
      summary: "Query one person's cross-board work history",
      description: "Returns only the requested actor's created, moved, completed, and checklist-item-completed events across accessible workspace, standalone, and guest boards. Omit userId for the connected user. Another user must be visible inside the selected scope. Use either a calendar preset or an exact from/to range; results include full-range counts, source metadata, canonical card links, and cursor pagination.",
      operationId: "queryWorkHistory",
      requestBody: jsonBody(ref("AgentWorkHistoryQueryBody")),
      responses: authedResponses({ "200": ok(ref("AgentWorkHistoryPage")) }),
    })),
    "/me/work-history": pathItem("post", operation({
      tags: ["Activity"],
      summary: "List the connected user's work history",
      description: "Lists the connected user's created, moved, completed, and checklist-completion work across accessible boards. Preset ranges use the profile timezone unless timeZone is supplied.",
      operationId: "listMyWorkHistory",
      requestBody: jsonBody(zodSchema(dto.agentWorkHistoryQueryBody)),
      responses: authedResponses({ "200": ok(ref("AgentWorkHistoryPage")) }),
    })),
    "/me/current-work": pathItem("post", operation({
      tags: ["Cards"],
      summary: "List the connected user's current work",
      description: "Lists active cards and checklist assignments belonging to the connected user across accessible boards. Each card carries viewerPriorityRank — its 1-based rank in the connected user's \"Up next\" priority queue, or null when not queued.",
      operationId: "listMyCurrentWork",
      requestBody: jsonBody(zodSchema(dto.agentCurrentWorkQueryBody)),
      responses: authedResponses({ "200": ok(ref("AgentCurrentWorkPage")) }),
    })),
    "/work/priority-targets": pathItem("get", operation({
      tags: ["Cards"],
      summary: "List the users whose priority queues you can read",
      description: "Returns yourself plus every user who shares a workspace where this credential has effective admin authority, with display names, authority workspace ids, and live queue sizes. Workspace credentials require admin scope and stay pinned to their workspace. Use the returned userId with the priority endpoints; write capability still depends on credential scope and per-card authorisation.",
      operationId: "listWorkPriorityTargets",
      responses: authedResponses({ "200": ok(ref("WorkPriorityTargetsResponse")) }),
    })),
    "/work/priorities": pathItem("get", operation({
      tags: ["Cards"],
      summary: "List every priority queue you can read",
      description: "Returns one entry per user whose \"Up next\" queue you may read — yourself plus every user who shares a workspace where this credential has effective admin authority — each with the same queue payload `/work/priorities/{userId}` returns for that user, including entries redacted to `card: null`. Users with empty queues are included. Ordered self first, then by display name.",
      operationId: "listWorkPriorityQueues",
      responses: authedResponses({ "200": ok(ref("WorkPriorityQueuesResponse")) }),
    })),
    "/work/priorities/{userId}": pathItem("get", operation({
      tags: ["Cards"],
      summary: "List a user's priority queue",
      description: "Returns the target user's \"Up next\" queue in rank order. You can always read your own queue; reading someone else's requires effective admin authority in a workspace you share with them. Workspace credentials require admin scope and stay pinned to their workspace. Ranks are numbered over the target's whole queue, so entries whose card you cannot see are returned with `card: null` while keeping their rank. `limit` truncates the response, never the ranking.",
      operationId: "listWorkPriorities",
      parameters: [
        idParam("userId", "The user whose queue to read."),
        queryParam("limit", { type: "integer", minimum: 1, maximum: MAX_CARD_PRIORITIES_PER_USER }, "Return only the top N entries. Ranks and counts still describe the full queue."),
      ],
      responses: authedResponses({ "200": ok(ref("WorkPrioritiesResponse")) }),
    })),
    "/work/priorities/{userId}/cards": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Add a card to a user's priority queue",
      description: `Queues a card the target user is assigned to, positioned by exactly one \`afterId\`/\`beforeId\` priority-entry anchor (a null \`afterId\` means the top of the queue, a null \`beforeId\` the bottom). Completed and archived cards cannot be queued, and adding a card already in the queue returns 409. A queue holds at most ${MAX_CARD_PRIORITIES_PER_USER} cards. Curating your own queue requires only that you can see the card; curating someone else's requires admin authority in the card's workspace, which the target must belong to. Requires a write-capable credential.`,
      operationId: "createWorkPriority",
      parameters: [idParam("userId", "The user whose queue to add to.")],
      requestBody: jsonBody(ref("CreateCardPriorityBody")),
      responses: authedResponses({ "201": created(ref("WorkPrioritiesResponse")) }),
    })),
    "/card-priorities/{id}/move": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Move a priority queue entry",
      description: "Repositions one queue entry using exactly one `afterId`/`beforeId` priority-entry anchor (a null `afterId` means the top of the queue, a null `beforeId` the bottom). Anchors must be entries whose card you can see. Requires a write-capable credential.",
      operationId: "moveWorkPriority",
      parameters: [idParam("id", "The priority entry id from the queue response.")],
      requestBody: jsonBody(ref("MoveCardPriorityBody")),
      responses: authedResponses({ "200": ok(ref("WorkPrioritiesResponse")) }),
    })),
    "/card-priorities/{id}": pathItem("delete", operation({
      tags: ["Cards"],
      summary: "Remove a priority queue entry",
      description: "Removes one entry from the queue. The card itself is untouched. Requires a write-capable credential.",
      operationId: "deleteWorkPriority",
      parameters: [idParam("id", "The priority entry id from the queue response.")],
      responses: authedResponses({ "200": ok(ref("WorkPrioritiesResponse")) }),
    })),
    "/cards/{id}/follow": pathItem("get", operation({
      tags: ["Following"],
      summary: "Read your watch and reminder state for a card",
      description: "Returns whether you watch the card and your reminder on it, if any. Requires read access to the card.",
      operationId: "getCardFollowState",
      parameters: [idParam()],
      responses: authedResponses({ "200": ok(ref("CardFollowState")) }),
    })),
    "/cards/{id}/watch": {
      put: operation({ tags: ["Following"], summary: "Watch a card", description: "Adds the card's activity to your notification inbox (and to push and personal channels when watched-activity delivery is on in your notification settings). Idempotent. Read access to the card is enough; a write-capable credential is required.", operationId: "watchCard", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("CardFollowState")) }) }),
      delete: operation({ tags: ["Following"], summary: "Stop watching a card", description: "Idempotent. Your reminder on the card, if any, is unaffected. Requires a write-capable credential.", operationId: "unwatchCard", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("CardFollowState")) }) }),
    },
    "/boards/{id}/watch": {
      put: operation({ tags: ["Following"], summary: "Watch a board", description: "Adds activity on every card of the board to your notification inbox. Idempotent. Requires a write-capable credential.", operationId: "watchBoard", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
      delete: operation({ tags: ["Following"], summary: "Stop watching a board", description: "Idempotent. Cards you watch individually stay watched. Requires a write-capable credential.", operationId: "unwatchBoard", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
    },
    "/cards/{id}/reminder": {
      put: operation({ tags: ["Following"], summary: "Set your reminder on a card", description: `Schedules a one-off reminder that notifies you at \`remindAt\` (an ISO instant with offset, in the future and at most ${dto.MAX_REMINDER_LEAD_DAYS} days, eight weeks, ahead). You hold at most one reminder per card, so this replaces and re-arms any existing one, fired or not. Completing the card clears every reminder on it. Delivery uses your notification settings' Reminders row; agents can also subscribe to the \`reminder.due\` MCP event. Read access to the card is enough; a write-capable credential is required.`, operationId: "setCardReminder", parameters: [idParam()], requestBody: jsonBody(ref("SetCardReminderBody")), responses: authedResponses({ "200": ok(ref("CardFollowState")) }) }),
      delete: operation({ tags: ["Following"], summary: "Clear your reminder on a card", description: "Removes your reminder, pending or fired. Idempotent. Requires a write-capable credential.", operationId: "clearCardReminder", parameters: [idParam()], responses: authedResponses({ "200": ok(ref("CardFollowState")) }) }),
    },
    "/notifications": pathItem("get", operation({
      tags: ["Following"],
      summary: "Poll your notification inbox",
      description: "Reads your notification inbox forward from a cursor, oldest first: the same rows as the web inbox, so replies, mentions, assignments, and changes on cards you watch or are assigned (including cards your AI agent created). The first call without `since` returns the latest rows as a baseline; pass the returned `cursor` as `since` on every later call, and repeat while `hasMore` is true. Rows appear a few seconds after the event. An OAuth agent connection does not see notifications caused by its own writes unless `includeSelf=true`. Needs a personal API key or OAuth connection.",
      operationId: "pollNotifications",
      parameters: [
        queryParam("since", { type: "string", minLength: 1, maxLength: 200 }, "Opaque notification cursor: ISO timestamp with optional UUID tiebreaker. Previously issued timestamp-only and empty-id cursors remain accepted."),
        queryParam("limit", { type: "integer", minimum: 1, maximum: 100, default: 50 }),
        queryParam("includeSelf", { type: "boolean", default: false }),
      ],
      responses: authedResponses({ "200": ok({
        type: "object",
        required: ["items", "cursor", "hasMore"],
        properties: {
          items: arrayOf({
            type: "object",
            required: ["id", "createdAt", "reason", "read", "summary", "action", "actor", "card", "board", "commentExcerpt"],
            properties: {
              id: uuid,
              createdAt: { type: "string", format: "date-time" },
              reason: { type: "string", enum: [...NOTIFICATION_REASONS] },
              read: { type: "boolean" },
              summary: { type: "string" },
              action: nullable({ type: "string" }),
              actor: nullable({
                type: "object",
                required: ["userId", "name", "kind", "agentName", "self"],
                properties: { userId: nullable(uuid), name: nullable({ type: "string" }), kind: { type: "string" }, agentName: nullable({ type: "string" }), self: { type: "boolean" } },
              }),
              card: nullable({ type: "object", required: ["id", "key", "title", "url"], properties: { id: uuid, key: { type: "string" }, title: { type: "string" }, url: { type: "string", format: "uri" } } }),
              board: nullable({ type: "object", required: ["id", "name"], properties: { id: uuid, name: nullable({ type: "string" }) } }),
              commentExcerpt: nullable({ type: "string" }),
            },
          }),
          cursor: { type: "string" },
          hasMore: { type: "boolean" },
        },
      }) }),
    })),
    "/reminders": pathItem("get", operation({
      tags: ["Following"],
      summary: "List your reminders",
      description: "Lists your own card reminders, soonest first, limited to cards you can still read. `status=pending` (the default) returns those not yet delivered; `status=all` adds delivered ones you have not cleared.",
      operationId: "listCardReminders",
      parameters: [queryParam("status", { type: "string", enum: ["pending", "all"], default: "pending" })],
      responses: authedResponses({ "200": ok(arrayOf(ref("CardReminderListItem"))) }),
    })),
    "/work/cards/query": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Query bounded cross-board work",
      description: "Queries My, Team, or Portfolio card projections across accessible workspace, standalone, and guest boards with cursor pagination and stale-work filters. Each card carries viewerPriorityRank — its 1-based rank in the calling user's own \"Up next\" priority queue, or null when not queued. The rank is always the caller's own regardless of lens; read another user's queue via the priority endpoints.",
      operationId: "queryWorkCards",
      requestBody: jsonBody(zodSchema(dto.workCardsQueryBody)),
      responses: authedResponses({ "200": ok(ref("WorkCardsPage")) }),
    })),
    "/work/schedule-attention/query": pathItem("post", operation({
      tags: ["Cards"],
      summary: "List your cards the schedule engine flags",
      operationId: "getScheduleAttention",
      description: "The connected user's own open, directly assigned cards that the schedule engine (`/cards/schedule`) flags, for a morning briefing: `conflicts` lists cards with an open blocker planned to finish on or after their start, `critical` lists critical-path cards without a conflict. Each board the user holds an assignment on is scheduled on its own, as the Timeline view would show it, using one batched graph read across all assigned boards. Blockers are named only when the caller can open them.",
      requestBody: jsonBody(ref("ScheduleAttentionBody")),
      responses: authedResponses({ "200": ok(ref("ScheduleAttention")) }),
    })),
    "/work/my-day": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Get your daily work briefing in one request",
      description: "Combines the caller's overdue cards, cards due within 7 days, overdue checklist items, stale cards, \"Up next\" priority queue, and schedule conflicts/critical path using a single accessible-board lookup.",
      operationId: "getWorkMyDay",
      requestBody: jsonBody(zodSchema(dto.agentMyDayQueryBody)),
      responses: authedResponses({ "200": ok({ type: "object", additionalProperties: true }) }),
    })),
    "/work/portfolio/query": pathItem("post", operation({
      tags: ["Cards"],
      summary: "Get portfolio status rollups",
      description: "Returns access-filtered organisation, workspace, and board rollups plus recent movement and completion activity. Each board bucket carries `schedule` (see `ScheduleHealth`: conflict and critical-path counts, projected finish against latest due) and `totals` adds `scheduleConflicts` and `criticalCards`; boards with no open `blocks` edge and no card with both dates report zeroes without running the engine.",
      operationId: "getPortfolioSummary",
      requestBody: jsonBody(zodSchema(dto.workPortfolioQueryBody)),
      responses: authedResponses({ "200": ok(ref("PortfolioSummary")) }),
    })),
    "/cards/{id}/feed": pathItem("get", operation({ tags: ["Comments"], summary: "List card feed items", operationId: "listCardFeed", parameters: [idParam(), ...cursorPaginationParams], responses: authedResponses({ "200": ok(ref("CardFeedPage")) }) })),
    "/cards/{id}/comments": {
      get: operation({ tags: ["Comments"], summary: "List card comments", operationId: "listCardComments", parameters: [idParam(), ...cursorPaginationParams], responses: authedResponses({ "200": ok(ref("CommentPage")) }) }),
      post: operation({ tags: ["Comments"], summary: "Create a card comment", operationId: "createComment", parameters: [idParam()], requestBody: jsonBody(ref("CreateCommentBody")), responses: authedResponses({ "201": created(ref("Comment")) }) }),
    },
    "/comments/{id}": {
      patch: operation({ tags: ["Comments"], summary: "Update a comment", operationId: "updateComment", parameters: [idParam()], requestBody: jsonBody(ref("UpdateCommentBody")), responses: authedResponses({ "200": ok(ref("Comment")) }) }),
      delete: operation({ tags: ["Comments"], summary: "Delete a comment", operationId: "deleteComment", parameters: [idParam()], responses: authedResponses({ "204": noContent }) }),
    },
    "/boards/{boardId}/comments/bulk/delete": pathItem("post", operation({
      tags: ["Comments"],
      summary: "Delete selected comments authored by the acting user",
      description: "Atomically deletes up to 200 comments only when every comment belongs to this board and was authored by the acting user. Attachments remain on their cards.",
      operationId: "bulkDeleteComments",
      parameters: [idParam("boardId")],
      requestBody: jsonBody(ref("BulkDeleteCommentsBody")),
      responses: authedResponses({ "200": ok({ type: "object", required: ["deleted", "commentIds"], properties: { deleted: { type: "integer" }, commentIds: arrayOf(uuid) } }) }),
    })),
    "/boards/{boardId}/comments/bulk/create": pathItem("post", operation({
      tags: ["Comments"],
      summary: "Create selected comments in bulk",
      description: "Atomically creates up to 200 text comments across cards in one board. Attachments are not accepted. Results preserve request order. Supply an Idempotency-Key when retrying this otherwise non-idempotent create.",
      operationId: "bulkCreateComments",
      parameters: [idParam("boardId")],
      requestBody: jsonBody(ref("BulkCreateCommentsBody")),
      responses: authedResponses({ "201": created({ type: "object", required: ["created", "comments"], properties: { created: { type: "integer" }, comments: arrayOf(ref("Comment")) } }) }),
    })),
    "/comments/{id}/reactions": pathItem("post", operation({ tags: ["Comments"], summary: "Add a comment reaction", operationId: "addCommentReaction", parameters: [idParam()], requestBody: jsonBody(ref("AddReactionBody")), responses: authedResponses({ "201": created(ref("Comment")) }) })),
    "/cards/{cardId}/agent-runs": {
      get: operation({
        tags: ["Agent Runs"], summary: "List agent runs on a card", operationId: "listCardAgentRuns",
        description: "Lists live runs by default. Pass includeEnded=true for the full history, newest first. Check this before starting work to avoid duplicating a run another agent already has in flight.",
        parameters: [idParam("cardId"), queryParam("includeEnded", { type: "boolean", default: false }), queryParam("limit", { type: "integer", minimum: 1, maximum: 100, default: 50 })],
        responses: authedResponses({ "200": ok(ref("AgentRunsResponse")) }),
      }),
      post: operation({
        tags: ["Agent Runs"], summary: "Start an agent run on a card", operationId: "startAgentRun",
        description: "Announces that the caller is working on the card. The board shows a live chip and a card-activity row is recorded, attributed to the connected agent acting for its user. Requires board editor access and a write-capable credential.",
        parameters: [idParam("cardId"), idempotencyKeyHeader()],
        requestBody: jsonBody(ref("StartAgentRunBody")),
        responses: authedResponses({ "201": created(ref("AgentRun")) }),
      }),
    },
    "/agent-runs/{id}": {
      get: operation({
        tags: ["Agent Runs"], summary: "Get an agent run", operationId: "getAgentRun", parameters: [idParam()],
        responses: authedResponses({ "200": ok(ref("AgentRun")) }),
      }),
      patch: operation({
        tags: ["Agent Runs"], summary: "Update, heartbeat, or finish an agent run", operationId: "updateAgentRun",
        description: "Every PATCH is a heartbeat, so `{}` keeps a long run alive and adds nothing to the card. Each changed summary is kept in card activity; use now and steps for state that changes often. A terminal status (succeeded, failed, cancelled) ends the run and records a card-activity row; ended runs reject further updates with 409. Use blocked only when a person must answer or act, with summary saying what is needed.",
        parameters: [idParam(), idempotencyKeyHeader()],
        requestBody: jsonBody(ref("UpdateAgentRunBody")),
        responses: authedResponses({ "200": ok(ref("AgentRun")), "409": { $ref: "#/components/responses/Conflict" } }),
      }),
    },
    "/agent-runs/{id}/updates": pathItem("get", operation({
      tags: ["Agent Runs"], summary: "List an agent run's milestone notes", operationId: "listAgentRunUpdates",
      description: "The summaries a run reported while it was working, newest first, up to 500. Each names the step it was reported against, when there was one.",
      parameters: [idParam()],
      responses: authedResponses({ "200": ok(ref("AgentRunUpdatesResponse")) }),
    })),
    "/feedback": pathItem("post", operation({
      tags: ["Feedback"], summary: "Send feedback to the Kanera team", operationId: "reportFeedback",
      description: "Kanera Cloud only; self-hosted installs return 404. Emails the report to the Kanera team together with the reporting user's name, email and organisation. Limited to 10 reports per user per hour. Returns 503 when the report could not be delivered.",
      parameters: [idempotencyKeyHeader()],
      requestBody: jsonBody(ref("ReportFeedbackBody")),
      responses: authedResponses({ "202": { description: "Feedback delivered.", content: { "application/json": { schema: { type: "object", required: ["received"], properties: { received: { type: "boolean", const: true } } } } } } }),
    })),
    "/comments/{id}/reactions/{type}": pathItem("delete", operation({ tags: ["Comments"], summary: "Remove a comment reaction", operationId: "removeCommentReaction", parameters: [idParam(), { name: "type", in: "path", required: true, schema: { type: "string" } }], responses: authedResponses({ "204": noContent }) })),
    "/boards/{id}/activity": pathItem("get", operation({ tags: ["Activity"], summary: "List recent board activity", description: "Returns a cursor-paginated board-wide feed of activity and comments.", operationId: "listBoardActivity", parameters: [idParam(), queryParam("limit", { type: "integer", minimum: 1, maximum: 200, default: 50 }), queryParam("cursor", { type: "string", minLength: 1, maxLength: 2048 })], responses: authedResponses({ "200": ok(ref("CardFeedPage")) }) })),
  },
};

const mutationMethods = new Set<HttpMethod>(["post", "put", "patch", "delete"]);
for (const pathItem of Object.values(publicOpenApiDocument.paths as Record<string, Record<string, Operation>>)) {
  for (const [method, op] of Object.entries(pathItem)) {
    if (!mutationMethods.has(method as HttpMethod)) continue;
    const content = op.requestBody?.content as Record<string, unknown> | undefined;
    if (content?.["multipart/form-data"]) continue;
    op.parameters = [...(op.parameters ?? []), idempotencyKeyHeader()];
  }
}

export function getPublicOpenApiDocument() {
  return publicOpenApiDocument;
}
