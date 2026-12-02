import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { outboundHttpClient } from "../../../lib/outbound-http.js";
import { analyzeClickUpLists, clickUpAttachmentFetcher, listClickUpLists } from "./clickup.js";

const realFetch = outboundHttpClient.fetch;
afterEach(() => {
  outboundHttpClient.fetch = realFetch;
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const ada = { id: 1, username: "Ada", email: "ada@example.com" };
const STATUSES = [
  { status: "complete", color: "#6bc950", type: "closed", orderindex: 3 },
  { status: "to do", color: "#d3d3d3", type: "open", orderindex: 0 },
  { status: "in progress", color: "#4194f6", type: "custom", orderindex: 1 },
];
const TASKS = [
  {
    id: "t1", name: "Design", markdown_description: "Some **bold** text", status: { status: "in progress", type: "custom" },
    date_created: "1767225600000", date_updated: "1767312000000", creator: ada, assignees: [ada],
    tags: [{ name: "Design", tag_bg: "#e50000" }], priority: { priority: "high", color: "#ffcc00" },
    due_date: "1769904000000", points: 5, time_estimate: 5_400_000,
    checklists: [{ name: "Steps", items: [{ name: "Sketch", resolved: true, orderindex: 1, assignee: ada }, { name: "Review", resolved: false, orderindex: 0 }] }],
    custom_fields: [
      { id: "f1", name: "Team", type: "drop_down", type_config: { options: [{ id: "o1", name: "Web", color: "#04A9F4", orderindex: 0 }, { id: "o2", name: "Mobile", color: null, orderindex: 1 }] }, value: 1 },
      { id: "f2", name: "Areas", type: "labels", type_config: { options: [{ id: "l1", label: "UI", color: "#800000" }, { id: "l2", label: "API", color: null }] }, value: ["l1", "l2"] },
      { id: "f3", name: "Unused", type: "text" },
    ],
    attachments: [{ id: "a1", title: "spec.pdf", url: "https://t123.p.clickup-attachments.com/t123/spec.pdf", date: "1767225600000", user: ada }],
  },
  { id: "t2", name: "Ship", status: { status: "complete", type: "closed" }, date_created: "1767225600000", date_done: "1767398400000", parent: "t1", attachments: [] },
];

void test("lists every list in every space and folder", async () => {
  outboundHttpClient.fetch = async (input, init = {}) => {
    assert.equal(new Headers(init.headers).get("authorization"), "pk_token");
    const path = new URL(input.toString()).pathname.replace("/api/v2", "");
    if (path === "/user") return json({ user: { username: "Ada" } });
    if (path === "/team") return json({ teams: [{ id: "9", name: "Acme" }] });
    if (path === "/team/9/space") return json({ spaces: [{ id: "s1", name: "Product" }] });
    if (path === "/space/s1/folder") return json({ folders: [{ id: "fo1", name: "Q1", lists: [{ id: "L2", name: "Sprint 1", task_count: 4 }] }] });
    if (path === "/space/s1/list") return json({ lists: [{ id: "L1", name: "Backlog", task_count: null }] });
    return json({}, 404);
  };
  const result = await listClickUpLists("pk_token");
  assert.equal(result.accountName, "Ada");
  assert.deepEqual(result.containers.map((container) => [container.name, container.path]), [["Backlog", "Product"], ["Sprint 1", "Product / Q1"]]);
});

void test("reads tasks into lists by status with fields, checklists, comments and attachments", async () => {
  outboundHttpClient.fetch = async (input) => {
    const url = new URL(input.toString());
    const path = url.pathname.replace("/api/v2", "");
    if (path === "/list/L1") return json({ id: "L1", name: "Roadmap", statuses: STATUSES, task_count: 2, space: { id: "s1", name: "Product" } });
    if (path === "/list/L1/task") {
      assert.equal(url.searchParams.get("include_timl"), "true");
      return json({ tasks: url.searchParams.get("archived") === "true" ? [] : TASKS, last_page: true });
    }
    if (path === "/task/t1/comment") return json({ comments: [{ id: "c2", comment_text: "second", user: ada, date: "1767312000000" }, { id: "c1", comment_text: "first", user: { id: 2, username: "Bo" }, date: "1767225600000" }] });
    if (path === "/task/t2/comment") return json({ comments: [] });
    return json({}, 404);
  };
  const { manifest, archive, sourceName } = await analyzeClickUpLists({
    token: "pk_token", listIds: ["L1"], includeComments: true, timezone: "UTC", workspaceId: "ws", now: new Date("2026-03-01T00:00:00Z"), onProgress: async () => {},
  });
  assert.equal(sourceName, "Product / Roadmap");
  assert.equal(manifest.board.name, "Roadmap");
  assert.deepEqual(manifest.lists.map((list) => [list.name, list.color]), [["to do", "gray"], ["in progress", "blue"], ["complete", "lime"]]);
  assert.deepEqual(manifest.customFields.map((field) => [field.name, field.suggestedType]), [["Team", "select"], ["Areas", "select"], ["Priority", "select"], ["Sprint points", "number"], ["Time estimate (hours)", "number"], ["Parent task", "text"]]);
  assert.equal(archive.customFields.find((field) => field.name === "Areas")?.allowMultiple, true);
  assert.deepEqual(manifest.labels.map((label) => [label.name, label.suggestedToken]), [["Design", "red"]]);

  const design = archive.cards.find((card) => card.title === "Design")!;
  assert.equal(design.description, "Some **bold** text");
  assert.equal(design.dueDateLocalDate, "2026-02-01");
  const values = archive.cardCustomFieldValues.filter((value) => value.cardId === design.id);
  // A drop-down value given as its orderindex resolves to that option.
  assert.deepEqual(values.find((value) => value.fieldId === "field:f1")?.valueOptionIds, ["option:field:f1:o2"]);
  assert.deepEqual(values.find((value) => value.fieldId === "field:f2")?.valueOptionIds, ["option:field:f2:l1", "option:field:f2:l2"]);
  assert.ok(values.some((value) => value.valueNumber === "1.5"));
  assert.deepEqual(archive.checklists[0]!.items.map((item) => [item.text, !!item.completedAt]), [["Review", false], ["Sketch", true]]);
  assert.deepEqual(archive.comments.map((comment) => comment.body), ["first", "second"]);
  assert.equal(archive.attachments[0]!.mimeType, "application/pdf");

  const ship = archive.cards.find((card) => card.title === "Ship")!;
  assert.equal(new Date(ship.completedAt!).toISOString(), "2026-01-03T00:00:00.000Z");
  assert.ok(archive.cardCustomFieldValues.some((value) => value.cardId === ship.id && value.valueText === "Design"));
});

void test("reads attachments the task list leaves out, description images and comment files", async () => {
  const pasted = "https://t9.p.clickup-attachments.com/t9/11111111-2222-3333-4444-555555555555/pasted.png";
  outboundHttpClient.fetch = async (input) => {
    const url = new URL(input.toString());
    const path = url.pathname.replace("/api/v2", "");
    if (path === "/list/L1") return json({ id: "L1", name: "Roadmap", statuses: STATUSES, task_count: 1 });
    // No `attachments` key at all, as the list endpoint returns tasks.
    if (path === "/list/L1/task") return json({ tasks: url.searchParams.get("archived") === "true" ? [] : [{ id: "t9", name: "Mock", status: { status: "to do", type: "open" }, date_created: "1767225600000" }], last_page: true });
    if (path === "/task/t9") {
      assert.equal(url.searchParams.get("include_markdown_description"), "true");
      return json({ id: "t9", markdown_description: `See ![pasted.png](${pasted})`, attachments: [{ id: "a1", title: "brief.pdf", url: "https://t9.p.clickup-attachments.com/t9/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/brief.pdf" }] });
    }
    if (path === "/task/t9/comment") {
      return json({ comments: [{ id: "c1", comment_text: "Look shot.png", date: "1767225600000", user: ada, comment: [
        { text: "Look " },
        { text: "shot.png", type: "image", image: { name: "shot.png", url: "https://t9.p.clickup-attachments.com/t9/99999999-8888-7777-6666-555555555555/shot.png" } },
      ] }] });
    }
    return json({}, 404);
  };
  const phases: string[] = [];
  const { archive } = await analyzeClickUpLists({
    token: "pk_token", listIds: ["L1"], includeComments: true, timezone: "UTC", workspaceId: "ws", now: new Date("2026-03-01T00:00:00Z"), onProgress: async (progress) => { phases.push(progress.phase); },
  });
  assert.ok(phases.includes("attachments"));
  assert.equal(archive.cards[0]!.description, `See ![pasted.png](${pasted})`);
  assert.deepEqual(archive.attachments.map((attachment) => [attachment.fileName, attachment.source]), [["brief.pdf", "attachment"], ["pasted.png", "description"], ["shot.png", "comment"]]);
  assert.equal(archive.comments[0]!.body, "Look ![shot.png](https://t9.p.clickup-attachments.com/t9/99999999-8888-7777-6666-555555555555/shot.png)");
});

void test("an expired private attachment link is exchanged for the task's current one", async () => {
  const stale = "https://t9.p.clickup-attachments.com/t9/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/brief.pdf?authz_token=old";
  let fresh = "https://t9.p.clickup-attachments.com/t9/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/brief.pdf?authz_token=new";
  outboundHttpClient.fetch = async (input, init = {}) => {
    const url = input.toString();
    if (url.startsWith("https://api.clickup.com/api/v2/task/t9")) return json({ id: "t9", attachments: [{ id: "a1", url: fresh }] });
    assert.equal(new URL(url).hostname, "t9.p.clickup-attachments.com");
    assert.equal(new Headers(init.headers).get("authorization"), "pk_token");
    return url === fresh ? new Response(Buffer.from("pdf"), { status: 200, headers: { "content-type": "application/pdf" } }) : new Response("AccessDenied", { status: 403 });
  };
  const fetcher = clickUpAttachmentFetcher("pk_token", { attachments: [{ url: stale, cardId: "card:t9" }] as never });
  assert.equal(await fetcher(new URL("https://example.com/x"), 1_000), null);
  assert.deepEqual(await fetcher(new URL(stale), 1_000), { buffer: Buffer.from("pdf"), mimeType: "application/pdf" });
  fresh = fresh.replace("t9.p.clickup-attachments.com", "example.com");
  await assert.rejects(fetcher(new URL(stale), 1_000), /attachment could not be downloaded/);
});
