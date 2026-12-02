import "../../../test/setup.integration.js";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ImportResultSummary, ServiceImportContainersResponse, ServiceImportStatusResponse } from "@kanera/shared/dto";
import { activityEvents, cardAttachments, cardCustomFieldValues, cards, comments, customFields, lists } from "@kanera/shared/schema";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../../db.js";
import { productAnalytics } from "../../../lib/product-analytics.js";
import { outboundHttpClient } from "../../../lib/outbound-http.js";
import { signupOwner } from "../../../test/api-fixtures.js";
import { buildIntegrationServer } from "../../../test/integration.js";

type App = Awaited<ReturnType<typeof buildIntegrationServer>>;

const realFetch = outboundHttpClient.fetch;
afterEach(() => {
  outboundHttpClient.fetch = realFetch;
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

const STATUS = { id: "F_status", name: "Status", dataType: "SINGLE_SELECT", options: [{ id: "o_todo", name: "Todo", color: "GREEN" }, { id: "o_done", name: "Done", color: "PURPLE" }] };
const ITEMS = [
  {
    id: "I1", type: "ISSUE", isArchived: false, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z",
    fieldValues: { nodes: [{ optionId: "o_todo", name: "Todo", field: { id: "F_status" } }, { number: 5, field: { id: "F_points" } }] },
    content: {
      __typename: "Issue", id: "ISSUE_1", number: 1, title: "Fix login", body: "Broken on **Safari**", url: "https://github.com/acme/web/issues/1", closed: false,
      createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", author: { login: "ada", name: "Ada" }, assignees: { nodes: [{ login: "ada", name: "Ada" }] },
      labels: { nodes: [{ name: "bug", color: "d73a4a" }] }, repository: { nameWithOwner: "acme/web" },
      comments: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ id: "C1", body: "Seen it too", createdAt: "2026-01-02T00:00:00Z", author: { login: "ada" } }] },
    },
  },
  {
    id: "I2", type: "ISSUE", isArchived: false, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z",
    fieldValues: { nodes: [{ optionId: "o_done", name: "Done", field: { id: "F_status" } }] },
    content: { __typename: "Issue", id: "ISSUE_2", number: 2, title: "Add logo", body: "", url: "https://github.com/acme/web/issues/2", closed: true, closedAt: "2026-01-03T00:00:00Z", createdAt: "2026-01-01T00:00:00Z", repository: { nameWithOwner: "acme/web" }, comments: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } },
  },
];

void test("GitHub project import connects, analyses in the background and commits a board", async (t) => {
  outboundHttpClient.fetch = async (input, init = {}) => {
    if (!input.toString().startsWith("https://api.github.com/")) return realFetch(input, init);
    const { query } = JSON.parse(init.body as string) as { query: string };
    if (query.includes("viewer")) return json({ data: { viewer: { login: "ada", projectsV2: { nodes: [{ id: "PVT_1", title: "Web", number: 3, closed: false, owner: { login: "acme" }, items: { totalCount: 2 } }] }, organizations: { nodes: [] } } } });
    if (query.includes("fields(first: 50)")) return json({ data: { node: { title: "Web", shortDescription: null, owner: { login: "acme" }, fields: { nodes: [STATUS, { id: "F_points", name: "Points", dataType: "NUMBER" }] }, views: { nodes: [] } } } });
    return json({ data: { node: { items: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: null }, nodes: ITEMS } } } });
  };

  const app = await buildIntegrationServer();
  const { auth, user } = await signupOwner(app, { orgName: "GitHub Imports", email: "github-import@example.com", displayName: "Ada" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Engineering" } });
  const workspaceId = created.json<{ id: string }>().id;

  const connected = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/imports/github/projects`, headers: auth, payload: { token: "ghp_test" } });
  assert.equal(connected.statusCode, 200, connected.body);
  assert.deepEqual(connected.json<ServiceImportContainersResponse>().containers.map((container) => [container.id, container.path]), [["PVT_1", "acme #3"]]);

  const started = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/imports/github/analyze`, headers: auth, payload: { token: "ghp_test", projectId: "PVT_1", timezone: "UTC" } });
  assert.equal(started.statusCode, 202, started.body);
  const { importId } = started.json<{ importId: string }>();
  let status: ServiceImportStatusResponse;
  for (let attempt = 0; ; attempt += 1) {
    status = (await app.inject({ method: "GET", url: `/imports/service/${importId}`, headers: auth })).json<ServiceImportStatusResponse>();
    if (status.status !== "analyzing" || attempt > 100) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(status.status, "ready", status.error ?? undefined);
  assert.equal(status.provider, "github");
  assert.equal(status.sourceName, "acme / Web");
  const manifest = status.manifest!;
  assert.deepEqual(manifest.lists.map((list) => list.name), ["Todo", "Done"]);

  // A post-commit failure must leave the saved result recoverable and a repeated commit harmless.
  t.mock.method(productAnalytics, "capture", () => { throw new Error("analytics unavailable"); }, { times: 1 });
  const commit = () => app.inject({
    method: "POST",
    url: `/imports/service/${importId}/commit`,
    headers: auth,
    payload: {
      board: { name: "Web" },
      lists: Object.fromEntries(manifest.lists.map((list) => [list.id, { action: "create", name: list.name }])),
      labels: Object.fromEntries(manifest.labels.map((label) => [label.id, { action: "create", name: label.name, color: label.suggestedToken }])),
      customFields: Object.fromEntries(manifest.customFields.map((field) => [field.id, { action: "create", name: field.name, type: field.suggestedType }])),
      members: Object.fromEntries(manifest.members.map((member) => [member.id, user.id])),
      options: { includeArchived: false, importComments: true, importCustomFields: true, attachmentCopyMode: "skip" },
    },
  });
  const committed = await commit();
  assert.equal(committed.statusCode, 200, committed.body);
  const result = committed.json<ImportResultSummary>();
  const finalStatus = await app.inject({ method: "GET", url: `/imports/service/${importId}`, headers: auth });
  assert.equal(finalStatus.json<ServiceImportStatusResponse>().status, "completed");
  assert.deepEqual(finalStatus.json<ServiceImportStatusResponse>().result, result);
  assert.equal((await commit()).statusCode, 409);
  assert.equal(result.cards.created, 2);
  assert.equal(result.comments, 1);

  const imported = await db.select({ id: cards.id, title: cards.title, description: cards.description, completedAt: cards.completedAt, list: lists.name })
    .from(cards).innerJoin(lists, eq(lists.id, cards.listId)).where(eq(cards.boardId, result.createdBoardId)).orderBy(asc(cards.title));
  assert.deepEqual(imported.map((card) => [card.title, card.list, !!card.completedAt]), [["Add logo", "Done", true], ["Fix login", "Todo", false]]);
  assert.equal(imported[1]!.description, "Broken on **Safari**");
  const [comment] = await db.select().from(comments).where(eq(comments.cardId, imported[1]!.id));
  assert.equal(comment?.body, "Seen it too");
  const [link] = await db.select({ id: customFields.id }).from(customFields).where(and(eq(customFields.workspaceId, workspaceId), eq(customFields.name, "GitHub link")));
  const [linkValue] = await db.select().from(cardCustomFieldValues).where(and(eq(cardCustomFieldValues.fieldId, link!.id), eq(cardCustomFieldValues.cardId, imported[1]!.id)));
  assert.equal(linkValue?.valueUrl, "https://github.com/acme/web/issues/1");
  const activities = await db.select().from(activityEvents).where(eq(activityEvents.boardId, result.createdBoardId));
  assert.ok(activities.some((activity) => (activity.payload as { importedFrom?: string }).importedFrom === "github"));
});

// A real 1x1 PNG, so the copied file is a genuine image wherever the importer inspects it.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function setUp(email: string) {
  const app = await buildIntegrationServer();
  const { auth, user } = await signupOwner(app, { orgName: `Imports ${email}`, email, displayName: "Ada" });
  const created = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Engineering" } });
  return { app, auth, user, workspaceId: created.json<{ id: string }>().id };
}

/** Analyses in the background, then commits with attachment copying and the token on the commit. */
async function importService(app: App, auth: Record<string, string>, userId: string, workspaceId: string, provider: string, body: Record<string, unknown>) {
  const started = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/imports/${provider}/analyze`, headers: auth, payload: { ...body, timezone: "UTC" } });
  assert.equal(started.statusCode, 202, started.body);
  const { importId } = started.json<{ importId: string }>();
  let status: ServiceImportStatusResponse;
  for (let attempt = 0; ; attempt += 1) {
    status = (await app.inject({ method: "GET", url: `/imports/service/${importId}`, headers: auth })).json<ServiceImportStatusResponse>();
    if (status.status !== "analyzing" || attempt > 100) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(status.status, "ready", status.error ?? undefined);
  const manifest = status.manifest!;
  const committed = await app.inject({
    method: "POST",
    url: `/imports/service/${importId}/commit`,
    headers: { ...auth, "x-service-token": String(body.token) },
    payload: {
      board: { name: provider },
      lists: Object.fromEntries(manifest.lists.map((list) => [list.id, { action: "create", name: list.name }])),
      labels: Object.fromEntries(manifest.labels.map((label) => [label.id, { action: "create", name: label.name, color: label.suggestedToken }])),
      customFields: Object.fromEntries(manifest.customFields.map((field) => [field.id, { action: "create", name: field.name, type: field.suggestedType }])),
      members: Object.fromEntries(manifest.members.map((member) => [member.id, userId])),
      options: { includeArchived: true, importComments: true, importCustomFields: true, attachmentCopyMode: "copy" },
    },
  });
  assert.equal(committed.statusCode, 200, committed.body);
  const result = committed.json<ImportResultSummary>();
  const files = await db.select({ fileName: cardAttachments.fileName, mimeType: cardAttachments.mimeType, source: cardAttachments.source, commentId: cardAttachments.commentId, url: cardAttachments.url })
    .from(cardAttachments).innerJoin(cards, eq(cards.id, cardAttachments.cardId)).where(eq(cards.boardId, result.createdBoardId)).orderBy(asc(cardAttachments.fileName));
  const [card] = await db.select().from(cards).where(eq(cards.boardId, result.createdBoardId)).orderBy(asc(cards.position)).limit(1);
  const cardComments = await db.select().from(comments).where(eq(comments.cardId, card!.id));
  return { result, files, card: card!, comments: cardComments };
}

void test("GitHub files in issue bodies and comments are copied with the token", async () => {
  const asset = "https://github.com/user-attachments/assets/0f8c1a52-9a43-4d1e-8f0e-2b1c3d4e5f60";
  const pdf = "https://github.com/user-attachments/files/42/spec.pdf";
  outboundHttpClient.fetch = async (input, init = {}) => {
    const url = input.toString();
    if (url === asset || url === pdf) {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer ghp_test");
      return new Response(null, { status: 302, headers: { location: url === asset ? "https://github-production-user-asset-6210df.s3.amazonaws.com/1/shot?sig=1" : "https://objects.githubusercontent.com/files/42?sig=1" } });
    }
    if (url.startsWith("https://github-production-user-asset-6210df.s3.amazonaws.com/")) return new Response(PNG, { headers: { "content-type": "image/png" } });
    if (url.startsWith("https://objects.githubusercontent.com/")) return new Response(Buffer.from("%PDF-1.4"), { headers: { "content-type": "application/pdf" } });
    if (!url.startsWith("https://api.github.com/")) return realFetch(input, init);
    const { query } = JSON.parse(init.body as string) as { query: string };
    if (query.includes("fields(first: 50)")) return json({ data: { node: { title: "Web", owner: { login: "acme" }, fields: { nodes: [STATUS] }, views: { nodes: [] } } } });
    return json({ data: { node: { items: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{
      id: "I1", type: "ISSUE", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z", fieldValues: { nodes: [] },
      content: {
        __typename: "Issue", id: "ISSUE_1", number: 1, title: "Broken button", body: `Clicking does nothing\n<img width="400" alt="Screenshot 2026-01-01 at 10.00.00" src="${asset}" />`, closed: false,
        createdAt: "2026-01-01T00:00:00Z", repository: { nameWithOwner: "acme/web" },
        comments: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ id: "C1", body: `Spec: [spec.pdf](${pdf})`, createdAt: "2026-01-02T00:00:00Z", author: { login: "ada" } }] },
      },
    }, {
      id: "I2", type: "ISSUE", createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z",
      content: { __typename: "Issue", id: "ISSUE_2", title: "Same screenshot", body: `![shared.png](${asset})`, closed: false },
    }] } } } });
  };
  const { app, auth, user, workspaceId } = await setUp("github-files@example.com");
  const { files, card, comments: cardComments, result } = await importService(app, auth, user.id, workspaceId, "github", { token: "ghp_test", projectId: "PVT_1" });
  assert.deepEqual(result.warnings, []);
  // The image link names nothing; its type comes from the download, and the file gets an extension.
  assert.deepEqual(files.map((file) => [file.fileName, file.mimeType, file.source, !!file.commentId]), [["Screenshot 2026-01-01 at 10-00-00.png", "image/png", "description", false], ["shared.png", "image/png", "description", false], ["spec.pdf", "application/pdf", "comment", true]]);
  assert.ok(card.description?.includes(`![Screenshot 2026-01-01 at 10.00.00](${files[0]!.url})`), card.description ?? "");
  const [second] = await db.select().from(cards).where(and(eq(cards.boardId, result.createdBoardId), eq(cards.title, "Same screenshot")));
  assert.equal(second?.description, `![shared.png](${files[1]!.url})`);
  assert.notEqual(files[0]!.url, files[1]!.url);
  assert.ok(cardComments[0]!.body.includes(`[spec.pdf](${files[2]!.url})`), cardComments[0]!.body);
});

void test("ClickUp attachments, pasted images and comment images are copied", async () => {
  const brief = "https://t9.p.clickup-attachments.com/t9/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/brief.pdf";
  const pasted = "https://t9.p.clickup-attachments.com/t9/11111111-2222-3333-4444-555555555555/pasted.png";
  const shot = "https://t9.p.clickup-attachments.com/t9/99999999-8888-7777-6666-555555555555/shot.png";
  outboundHttpClient.fetch = async (input, init = {}) => {
    const url = new URL(input.toString());
    if (url.hostname === "t9.p.clickup-attachments.com") {
      assert.equal(new Headers(init.headers).get("authorization"), "pk_test");
      return url.pathname.endsWith(".pdf") ? new Response(Buffer.from("%PDF-1.4"), { headers: { "content-type": "application/pdf" } }) : new Response(PNG, { headers: { "content-type": "image/png" } });
    }
    if (url.hostname !== "api.clickup.com") return realFetch(input, init);
    const path = url.pathname.replace("/api/v2", "");
    if (path === "/list/L1") return json({ id: "L1", name: "Launch", statuses: [{ status: "to do", type: "open", color: "#d3d3d3" }], task_count: 1 });
    if (path === "/list/L1/task") return json({ tasks: url.searchParams.get("archived") === "true" ? [] : [{ id: "t9", name: "Launch post", status: { status: "to do", type: "open" }, date_created: "1767225600000" }], last_page: true });
    if (path === "/task/t9") return json({ id: "t9", markdown_description: `Draft below\n![pasted.png](${pasted})`, attachments: [{ id: "a1", title: "brief.pdf", url: brief, date: "1767225600000" }] });
    if (path === "/task/t9/comment") return json({ comments: [{ id: "c1", comment_text: "Like this shot.png", date: "1767225600000", user: { id: 1, username: "Ada" }, comment: [{ text: "Like this " }, { text: "shot.png", type: "image", image: { name: "shot.png", url: shot } }] }] });
    return json({ err: "unexpected" });
  };
  const { app, auth, user, workspaceId } = await setUp("clickup-files@example.com");
  const { files, card, comments: cardComments, result } = await importService(app, auth, user.id, workspaceId, "clickup", { token: "pk_test", listIds: ["L1"] });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(files.map((file) => [file.fileName, file.source, !!file.commentId]), [["brief.pdf", "attachment", false], ["pasted.png", "description", false], ["shot.png", "comment", true]]);
  assert.ok(card.description?.includes(`![pasted.png](${files[1]!.url})`), card.description ?? "");
  assert.ok(cardComments[0]!.body.includes(`![shot.png](${files[2]!.url})`), cardComments[0]!.body);
});

void test("Azure DevOps attachments and pasted images are copied with the token", async () => {
  const project = "11111111-1111-4111-8111-111111111111";
  const image = `https://dev.azure.com/contoso/${project}/_apis/wit/attachments/22222222-2222-4222-8222-222222222222?fileName=screen.png`;
  const file = `https://dev.azure.com/contoso/${project}/_apis/wit/attachments/33333333-3333-4333-8333-333333333333`;
  const basic = `Basic ${Buffer.from(":pat").toString("base64")}`;
  outboundHttpClient.fetch = async (input, init = {}) => {
    const url = new URL(input.toString());
    if (url.hostname !== "dev.azure.com") return realFetch(input, init);
    assert.equal(new Headers(init.headers).get("authorization"), basic);
    const path = url.pathname;
    if (path.includes("/_apis/wit/attachments/")) {
      return path.endsWith("22222222-2222-4222-8222-222222222222") ? new Response(PNG, { headers: { "content-type": "image/png" } }) : new Response(Buffer.from("log line"), { headers: { "content-type": "application/octet-stream" } });
    }
    if (path === `/contoso/_apis/projects/${project}`) return json({ id: project, name: "Fabrikam" });
    if (path.endsWith("/_apis/wit/wiql")) return json({ workItems: [{ id: 1 }] });
    if (path.endsWith("/_apis/wit/workitemsbatch")) {
      return json({ value: [{
        id: 1,
        fields: { "System.Title": "Login fails", "System.WorkItemType": "Bug", "System.State": "Active", "System.CreatedDate": "2026-01-02T10:00:00Z", "System.Description": `<div>It breaks</div><img src="${image}">`, "System.CommentCount": 0 },
        relations: [{ rel: "AttachedFile", url: file, attributes: { name: "log.txt" } }],
      }] });
    }
    if (path.endsWith("/_apis/wit/workitemtypes")) return json({ value: [{ name: "Bug", color: "CC293D", states: [{ name: "Active", color: "007acc", category: "InProgress" }] }] });
    if (path.endsWith("/_apis/wit/fields")) return json({ value: [] });
    return json({ message: "unexpected" });
  };
  const { app, auth, user, workspaceId } = await setUp("ado-files@example.com");
  const { files, card, result } = await importService(app, auth, user.id, workspaceId, "azure-devops", { token: "pat", organization: "contoso", projectId: project });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(files.map((entry) => [entry.fileName, entry.source]), [["log.txt", "attachment"], ["screen.png", "description"]]);
  assert.ok(card.description?.includes(`![](${files[1]!.url})`), card.description ?? "");
});
