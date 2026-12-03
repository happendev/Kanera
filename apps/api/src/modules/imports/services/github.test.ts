import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { outboundHttpClient } from "../../../lib/outbound-http.js";
import { analyzeGitHubProject, gitHubAttachmentFetcher, listGitHubProjects } from "./github.js";

const realFetch = outboundHttpClient.fetch;
afterEach(() => {
  outboundHttpClient.fetch = realFetch;
});

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function graphqlBody(init: RequestInit): { query: string; variables: Record<string, unknown> } {
  return JSON.parse(init.body as string) as { query: string; variables: Record<string, unknown> };
}

const ada = { login: "ada", name: "Ada Lovelace", email: "ada@example.com" };
const project = (id: string, title: string, login: string, closed = false) => ({ id, title, number: 1, closed, shortDescription: null, owner: { login }, items: { totalCount: 3 } });

void test("lists the viewer's and their organisations' projects, open first", async () => {
  outboundHttpClient.fetch = async (_input, init = {}) => {
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer ghp_token");
    return json({
      data: { viewer: { login: "ada", name: "Ada", projectsV2: { nodes: [project("P1", "Personal", "ada")] }, organizations: { nodes: [{ login: "acme", projectsV2: { nodes: [project("P2", "Roadmap", "acme"), project("P3", "Old", "acme", true)] } }, { login: "sso", projectsV2: null }] } } },
      errors: [{ type: "FORBIDDEN", message: "SAML enforcement" }],
    });
  };
  const result = await listGitHubProjects("ghp_token");
  assert.equal(result.accountName, "ada");
  assert.deepEqual(result.containers.map((container) => [container.name, container.path]), [["Roadmap", "acme #1"], ["Personal", "ada #1"], ["Old", "acme #1"]]);
});

void test("a token without read:project is reported as rejected", async () => {
  outboundHttpClient.fetch = async () => json({ data: null, errors: [{ type: "INSUFFICIENT_SCOPES", message: "needs read:project" }] });
  await assert.rejects(listGitHubProjects("ghp_token"), { name: "Error", message: "insufficient scopes" });
});

const ASSET = "0f8c1a52-9a43-4d1e-8f0e-2b1c3d4e5f60";
const FIELDS = [
  { id: "F_title", name: "Title", dataType: "TITLE" },
  { id: "F_status", name: "Status", dataType: "SINGLE_SELECT", options: [{ id: "o_todo", name: "Todo", color: "GREEN" }, { id: "o_doing", name: "In Progress", color: "YELLOW" }, { id: "o_done", name: "Done", color: "PURPLE" }] },
  { id: "F_stage", name: "Stage", dataType: "SINGLE_SELECT", options: [{ id: "s_a", name: "Alpha", color: "BLUE" }] },
  { id: "F_iter", name: "Iteration", dataType: "ITERATION", configuration: { iterations: [{ id: "i2", title: "Sprint 2", startDate: "2026-03-15" }], completedIterations: [{ id: "i1", title: "Sprint 1", startDate: "2026-03-01" }] } },
  { id: "F_est", name: "Estimate", dataType: "NUMBER" },
  { id: "F_target", name: "Target date", dataType: "DATE" },
  { id: "F_start", name: "Start date", dataType: "DATE" },
  { id: "F_empty", name: "Notes", dataType: "TEXT" },
];
const field = (id: string) => ({ field: { id } });
const ITEMS = [
  {
    id: "I1", type: "ISSUE", isArchived: false, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-05T00:00:00Z",
    fieldValues: { nodes: [{ optionId: "o_doing", name: "In Progress", ...field("F_status") }, { optionId: "s_a", name: "Alpha", ...field("F_stage") }, { iterationId: "i1", title: "Sprint 1", ...field("F_iter") }, { number: 3, ...field("F_est") }, { date: "2026-02-01", ...field("F_target") }, { date: "2026-01-20", ...field("F_start") }, {}] },
    content: {
      __typename: "Issue", id: "ISSUE_1", number: 1, title: "Fix login", body: `Steps **here**\n<img width="300" alt="Login error" src="https://github.com/user-attachments/assets/${ASSET}" />`, url: "https://github.com/acme/web/issues/1", closed: false,
      createdAt: "2025-12-30T00:00:00Z", updatedAt: "2026-01-04T00:00:00Z", author: ada, assignees: { nodes: [ada] },
      labels: { nodes: [{ name: "bug", color: "d73a4a" }] }, milestone: { title: "v1" }, repository: { nameWithOwner: "acme/web" },
      comments: { totalCount: 2, pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [{ id: "C1", body: "first [log.txt](https://github.com/user-attachments/files/123/log.txt)", createdAt: "2026-01-02T00:00:00Z", author: { login: "bo" } }] },
    },
  },
  {
    id: "I2", type: "PULL_REQUEST", isArchived: true, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-09T00:00:00Z",
    fieldValues: { nodes: [{ optionId: "o_done", name: "Done", ...field("F_status") }] },
    content: { __typename: "PullRequest", id: "PR_7", number: 7, title: "Login fix", body: "", url: "https://github.com/acme/api/pull/7", closed: true, mergedAt: "2026-01-08T00:00:00Z", createdAt: "2026-01-06T00:00:00Z", author: ada, repository: { nameWithOwner: "acme/api" }, comments: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } },
  },
  { id: "I3", type: "DRAFT_ISSUE", createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-07T00:00:00Z", fieldValues: { nodes: [] }, content: { __typename: "DraftIssue", title: "Idea", body: null, creator: ada } },
  { id: "I4", type: "REDACTED", createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z", content: null },
];

void test("reads a project into lists by its board column with fields, comments and states", async () => {
  outboundHttpClient.fetch = async (_input, init = {}) => {
    const { query, variables } = graphqlBody(init);
    if (query.includes("fields(first: 50)")) {
      return json({ data: { node: { title: "Web", shortDescription: "Web work", owner: { login: "acme" }, fields: { nodes: FIELDS }, views: { nodes: [{ layout: "TABLE_LAYOUT", verticalGroupByFields: { nodes: [] } }, { layout: "BOARD_LAYOUT", verticalGroupByFields: { nodes: [{ id: "F_status" }] } }] } } } });
    }
    if (query.includes("items(first")) {
      // Issue and PullRequest share Boolean closed, but their state enums cannot share a response key.
      assert.match(query, /body url closed closedAt/);
      assert.doesNotMatch(query, /\bstate\b/);
      assert.equal(variables.withComments, true);
      // Two pages, to exercise the cursor.
      return variables.cursor
        ? json({ data: { node: { items: { totalCount: 4, pageInfo: { hasNextPage: false, endCursor: null }, nodes: ITEMS.slice(2) } } } })
        : json({ data: { node: { items: { totalCount: 4, pageInfo: { hasNextPage: true, endCursor: "p1" }, nodes: ITEMS.slice(0, 2) } } } });
    }
    if (query.includes("comments(first: 100")) {
      assert.deepEqual(variables, { id: "ISSUE_1", cursor: "c1" });
      return json({ data: { node: { comments: { pageInfo: { hasNextPage: false }, nodes: [{ id: "C2", body: "second", createdAt: "2026-01-03T00:00:00Z", author: ada }] } } } });
    }
    return json({ message: "unexpected" }, 500);
  };
  const { manifest, archive, sourceName } = await analyzeGitHubProject({
    token: "ghp_token", projectId: "PVT_1", includeComments: true, timezone: "UTC", workspaceId: "ws", now: new Date("2026-03-01T00:00:00Z"), onProgress: async () => {},
  });
  assert.equal(sourceName, "acme / Web");
  assert.equal(manifest.board.desc, "Web work");
  // The draft has no status, so GitHub's leading "No Status" column comes first.
  assert.deepEqual(manifest.lists.map((list) => [list.name, list.color, list.cardCount]), [["No Status", null, 1], ["Todo", "green", 0], ["In Progress", "yellow", 1], ["Done", "purple", 1]]);
  assert.deepEqual(manifest.customFields.map((entry) => [entry.name, entry.suggestedType]), [["Stage", "select"], ["Iteration", "select"], ["Estimate", "number"], ["Repository", "select"], ["Milestone", "select"], ["GitHub link", "url"]]);
  assert.deepEqual(archive.customFields.find((entry) => entry.name === "Iteration")!.options.map((option) => option.label), ["Sprint 1", "Sprint 2"]);
  assert.deepEqual(manifest.labels.map((label) => [label.name, label.suggestedToken]), [["bug", "red"]]);
  assert.deepEqual(manifest.members.map((member) => [member.fullName, member.username, member.email]).sort(), [["Ada Lovelace", "ada", null], ["bo", "bo", null]]);

  const fix = archive.cards.find((card) => card.title === "Fix login")!;
  // The <img> tag becomes a markdown image, and the file is queued for copying with the token.
  assert.equal(fix.description, `Steps **here**\n![Login error](https://github.com/user-attachments/assets/${ASSET})`);
  const files = archive.attachments.filter((attachment) => attachment.cardId === fix.id);
  assert.deepEqual(files.map((file) => [file.fileName, file.mimeType, file.source]), [["Login error", "application/octet-stream", "description"], ["log.txt", "text/plain", "comment"]]);
  assert.equal(fix.dueDateLocalDate, "2026-02-01");
  assert.equal(fix.startDateLocalDate, "2026-01-20");
  assert.equal(fix.completedAt, null);
  assert.equal(new Date(fix.createdAt).toISOString(), "2025-12-30T00:00:00.000Z");
  assert.ok(archive.cardCustomFieldValues.some((value) => value.cardId === fix.id && value.valueUrl === "https://github.com/acme/web/issues/1"));
  assert.ok(archive.cardCustomFieldValues.some((value) => value.cardId === fix.id && value.valueNumber === "3"));
  assert.deepEqual(archive.comments.map((comment) => comment.body), ["first [log.txt](https://github.com/user-attachments/files/123/log.txt)", "second"]);

  const pr = archive.cards.find((card) => card.title === "Login fix")!;
  assert.equal(new Date(pr.completedAt!).toISOString(), "2026-01-08T00:00:00.000Z");
  assert.ok(pr.archivedAt);
  const idea = archive.cards.find((card) => card.title === "Idea")!;
  assert.equal(idea.completedAt, null);
  assert.equal(archive.cards.length, 3);
  // The item the token may not read is left out, and the import says so.
  assert.equal(manifest.unreadableItems, 1);
});

void test("asks only for what the read:project and repo scopes allow", async () => {
  // GitHub answers a query that selects a user's email with INSUFFICIENT_SCOPES and no data unless
  // the token also has user:email, which the wizard never asks people to grant.
  const queries: string[] = [];
  outboundHttpClient.fetch = async (_input, init = {}) => {
    const { query } = graphqlBody(init);
    queries.push(query);
    if (query.includes("fields(first: 50)")) return json({ data: { node: { title: "Web", fields: { nodes: FIELDS }, views: { nodes: [] } } } });
    return json({ data: { node: { items: { totalCount: ITEMS.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: ITEMS } } } });
  };
  await analyzeGitHubProject({ token: "ghp_token", projectId: "PVT_1", includeComments: true, timezone: "UTC", workspaceId: "00000000-0000-4000-8000-000000000001", now: new Date("2026-02-01T00:00:00Z"), onProgress: async () => undefined });
  assert.ok(queries.length >= 2);
  for (const query of queries) assert.doesNotMatch(query, /\bemail\b/);
});

void test("a dropped connection is retried instead of failing the analysis", async () => {
  let calls = 0;
  outboundHttpClient.fetch = async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    return json({ data: { viewer: { login: "ada", projectsV2: { nodes: [] }, organizations: { nodes: [] } } } });
  };
  const result = await listGitHubProjects("ghp_token");
  assert.equal(result.accountName, "ada");
  assert.equal(calls, 2);
});

void test("a 403 carrying a rate-limit hint is retried, not treated as a bad token", async () => {
  let calls = 0;
  outboundHttpClient.fetch = async () => {
    calls += 1;
    if (calls === 1) return json({ message: "secondary rate limit" }, 403, { "retry-after": "0.01" });
    return json({ data: { viewer: { login: "ada", projectsV2: { nodes: [] }, organizations: { nodes: [] } } } });
  };
  const result = await listGitHubProjects("ghp_token");
  assert.equal(result.accountName, "ada");
  assert.equal(calls, 2);
});

void test("files download through github.com's redirect, and the token stays with github.com", async () => {
  const seen: Array<[string, string | null]> = [];
  outboundHttpClient.fetch = async (input, init = {}) => {
    const url = input.toString();
    seen.push([new URL(url).hostname, new Headers(init.headers).get("authorization")]);
    if (url.startsWith("https://github.com/")) {
      assert.equal(init.redirect, "manual");
      return new Response(null, { status: 302, headers: { location: "https://github-production-user-asset-6210df.s3.amazonaws.com/1/2-abc.png?X-Amz-Expires=300" } });
    }
    return new Response(Buffer.from("png"), { status: 200, headers: { "content-type": "image/png" } });
  };
  const fetcher = gitHubAttachmentFetcher("ghp_token");
  assert.equal(await fetcher(new URL("https://example.com/a.png"), 1_000), null);
  const file = await fetcher(new URL(`https://github.com/user-attachments/assets/${ASSET}`), 1_000);
  assert.deepEqual(file, { buffer: Buffer.from("png"), mimeType: "image/png" });
  assert.deepEqual(seen, [["github.com", "Bearer ghp_token"], ["github-production-user-asset-6210df.s3.amazonaws.com", null]]);
});

void test("a redirect anywhere but GitHub's download hosts is refused", async () => {
  outboundHttpClient.fetch = async () => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
  await assert.rejects(gitHubAttachmentFetcher("ghp_token")(new URL(`https://github.com/user-attachments/assets/${ASSET}`), 1_000), /unexpected download host/);
});
