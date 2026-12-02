import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { outboundHttpClient } from "../../../lib/outbound-http.js";
import { analyzeAzureDevOpsProject, azureDevOpsAttachmentFetcher, azureDevOpsOrganization, listAzureDevOpsProjects } from "./azure-devops.js";
import { ServiceAuthError } from "./service-http.js";

const realFetch = outboundHttpClient.fetch;
afterEach(() => {
  outboundHttpClient.fetch = realFetch;
});

const PROJECT = "11111111-1111-4111-8111-111111111111";
const IMAGE = `https://dev.azure.com/contoso/${PROJECT}/_apis/wit/attachments/22222222-2222-4222-8222-222222222222?fileName=screen.png`;
const FILE = `https://dev.azure.com/contoso/${PROJECT}/_apis/wit/attachments/33333333-3333-4333-8333-333333333333`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

function stubAzureDevOps(seen: Array<{ url: string; init: RequestInit }>) {
  outboundHttpClient.fetch = async (input, init = {}) => {
    const url = new URL(input.toString());
    seen.push({ url: url.toString(), init });
    const path = url.pathname;
    if (path === `/contoso/_apis/projects/${PROJECT}`) return json({ id: PROJECT, name: "Fabrikam", description: "Fiber" });
    if (path.endsWith("/_apis/wit/wiql")) return json({ workItems: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    if (path.endsWith("/_apis/wit/workitemsbatch")) {
      return json({ value: [
        {
          id: 1,
          fields: {
            "System.Title": "Login fails", "System.WorkItemType": "Bug", "System.State": "Active", "System.Tags": "auth; urgent",
            "System.AssignedTo": { id: "u1", displayName: "Ada Lovelace", uniqueName: "ada@example.com" },
            "System.CreatedBy": { id: "u2", displayName: "Grace Hopper", uniqueName: "CORP\\grace" },
            "System.CreatedDate": "2026-01-02T10:00:00Z", "System.ChangedDate": "2026-01-03T10:00:00Z",
            "System.Description": `<div>It <b>breaks</b></div><img src="${IMAGE}">`, "Microsoft.VSTS.TCM.ReproSteps": "<ol><li>Sign in</li></ol>",
            "Microsoft.VSTS.Common.Priority": 1, "Microsoft.VSTS.Scheduling.StoryPoints": 3.5,
            "Microsoft.VSTS.Scheduling.TargetDate": "2026-02-01T23:00:00Z", "System.CommentCount": 1, "System.Parent": 3,
            "Microsoft.VSTS.Common.StackRank": 2,
          },
          relations: [{ rel: "AttachedFile", url: FILE, attributes: { name: "log.txt", resourceCreatedDate: "2026-01-02T11:00:00Z" } }],
        },
        {
          id: 2,
          fields: { "System.Title": "Old idea", "System.WorkItemType": "User Story", "System.State": "Removed", "System.CreatedDate": "2026-01-01T00:00:00Z", "Microsoft.VSTS.Common.StackRank": 3 },
        },
        {
          id: 3,
          fields: { "System.Title": "Auth epic", "System.WorkItemType": "User Story", "System.State": "Closed", "System.CreatedDate": "2026-01-01T00:00:00Z", "Microsoft.VSTS.Common.ClosedDate": "2026-01-05T00:00:00Z", "Microsoft.VSTS.Common.StackRank": 1 },
        },
      ] });
    }
    if (path.endsWith("/_apis/wit/workitemtypes")) {
      return json({ value: [
        { name: "Bug", color: "CC293D", states: [{ name: "New", color: "b2b2b2", category: "Proposed" }, { name: "Active", color: "007acc", category: "InProgress" }, { name: "Closed", color: "339933", category: "Completed" }] },
        { name: "User Story", color: "009CCC", states: [{ name: "New", color: "b2b2b2", category: "Proposed" }, { name: "Active", color: "007acc", category: "InProgress" }, { name: "Closed", color: "339933", category: "Completed" }, { name: "Removed", color: "ffffff", category: "Removed" }] },
      ] });
    }
    if (path.endsWith("/_apis/wit/fields")) return json({ value: [] });
    if (path.endsWith("/workItems/1/comments")) {
      return json({ comments: [{ id: 9, text: "<div>Looks like <i>cookies</i></div>", format: "html", createdBy: { id: "u2", displayName: "Grace Hopper", uniqueName: "CORP\\grace" }, createdDate: "2026-01-02T12:00:00Z" }] });
    }
    return json({ message: `unexpected ${path}` }, 500);
  };
}

void test("accepts organisation names and the URLs people paste for them", () => {
  assert.equal(azureDevOpsOrganization("contoso"), "contoso");
  assert.equal(azureDevOpsOrganization("https://dev.azure.com/contoso/Fabrikam/_boards"), "contoso");
  assert.equal(azureDevOpsOrganization("contoso.visualstudio.com"), "contoso");
  assert.throws(() => azureDevOpsOrganization("https://evil.example/contoso"));
  assert.throws(() => azureDevOpsOrganization("../x"));
});

void test("reads a project into lists by state, labels, fields, comments and attachments", async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  stubAzureDevOps(seen);
  const analysis = await analyzeAzureDevOpsProject({
    organization: "https://dev.azure.com/contoso", token: "pat", projectId: PROJECT, includeComments: true,
    timezone: "Africa/Johannesburg", workspaceId: "ws", now: new Date("2026-03-01T00:00:00Z"), onProgress: async () => {},
  });
  assert.ok(seen.every(({ url, init }) => url.startsWith("https://dev.azure.com/contoso/") && new Headers(init.headers).get("authorization") === `Basic ${Buffer.from(":pat").toString("base64")}`));
  assert.equal(analysis.sourceName, "contoso / Fabrikam");
  const { manifest, archive } = analysis;
  assert.deepEqual(manifest.lists.map((list) => [list.name, list.closed, list.color]), [["Active", false, "sky"], ["Closed", false, "green"], ["Removed", true, "gray"]]);
  assert.equal(archive.lists.find((list) => list.name === "Active")?.inProgress, true);
  assert.equal(manifest.labels.find((label) => label.name === "Bug")?.suggestedToken, "red");
  assert.ok(manifest.labels.some((label) => label.name === "urgent"));
  assert.deepEqual(manifest.members.map((member) => [member.fullName, member.email]), [["Ada Lovelace", "ada@example.com"], ["Grace Hopper", null]]);
  assert.deepEqual(manifest.customFields.map((field) => [field.name, field.suggestedType]), [["Priority", "select"], ["Story points", "number"], ["Parent", "text"]]);

  // Backlog rank orders the cards.
  assert.deepEqual(archive.cards.map((card) => card.title), ["Auth epic", "Login fails", "Old idea"]);
  const bug = archive.cards.find((card) => card.title === "Login fails")!;
  assert.equal(bug.description, `It **breaks**\n\n![](${IMAGE})\n\n## Repro steps\n\n1. Sign in`);
  // 23:00 UTC is the next calendar day in Johannesburg.
  assert.equal(bug.dueDateLocalDate, "2026-02-02");
  assert.equal(archive.cards.find((card) => card.title === "Auth epic")!.completedAt?.toString(), new Date("2026-01-05T00:00:00Z").toString());
  assert.deepEqual(archive.attachments.map((attachment) => [attachment.fileName, attachment.source]), [["log.txt", "attachment"], ["screen.png", "description"]]);
  assert.equal(archive.comments.length, 1);
  assert.equal(archive.comments[0]!.body, "Looks like *cookies*");
  assert.equal(archive.comments[0]!.authorName, "Grace Hopper");
  assert.ok(archive.cardCustomFieldValues.some((value) => value.valueNumber === "3.5"));
  assert.ok(archive.cardCustomFieldValues.some((value) => value.valueText === "#3 Auth epic"));
});

void test("checks for another work item before accepting a full WIQL page", async () => {
  const count = 20_000;
  outboundHttpClient.fetch = async (input, init = {}) => {
    const url = new URL(input.toString());
    if (url.pathname.includes("/_apis/projects/")) return json({ id: PROJECT, name: "Large project" });
    assert.ok(url.pathname.endsWith("/wiql"));
    if (url.searchParams.get("$top") === String(count)) {
      return json({ workItems: Array.from({ length: count }, (_, index) => ({ id: index + 1 })) });
    }
    assert.equal(url.searchParams.get("$top"), "1");
    assert.equal(typeof init.body, "string");
    assert.match(init.body as string, /\[System.Id\] > 20000/);
    return json({ workItems: [{ id: count + 1 }] });
  };
  await assert.rejects(analyzeAzureDevOpsProject({
    organization: "contoso", token: "pat", projectId: PROJECT, includeComments: false,
    timezone: "UTC", workspaceId: "ws", now: new Date(), onProgress: async () => {},
  }), /the project has more than .* items/);
});

void test("reports a refused token, including Azure DevOps' 203 sign-in page", async () => {
  outboundHttpClient.fetch = async () => new Response("<html>sign in</html>", { status: 203, headers: { "content-type": "text/html" } });
  await assert.rejects(listAzureDevOpsProjects("contoso", "bad"), ServiceAuthError);
  outboundHttpClient.fetch = async () => json({}, 401);
  await assert.rejects(listAzureDevOpsProjects("contoso", "bad"), ServiceAuthError);
});

void test("sends the token only to Azure DevOps attachment URLs", async () => {
  const urls: string[] = [];
  outboundHttpClient.fetch = async (input) => {
    urls.push(input.toString());
    return new Response("data", { status: 200 });
  };
  const fetcher = azureDevOpsAttachmentFetcher("pat");
  assert.equal(await fetcher(new URL("https://example.com/_apis/wit/attachments/x"), 100), null);
  const file = await fetcher(new URL(FILE), 100);
  assert.ok(Buffer.isBuffer(file));
  assert.equal(file.toString(), "data");
  assert.deepEqual(urls, [`${FILE}?download=true&api-version=7.1`]);
});
