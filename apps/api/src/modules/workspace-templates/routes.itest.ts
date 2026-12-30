import "../../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SavedWorkspaceTemplate, WorkspaceTemplateContent, WorkspaceTemplateDetail, WorkspaceTemplatePreview, WorkspaceTemplateSummary } from "@kanera/shared/dto";
import { activityEvents, automationActions, automations, cardLabels, cards, checklistTemplates, clientMembers, clients, customFieldOptions, customFields, lists, workspaceMembers, workspaces, workspaceTemplates } from "@kanera/shared/schema";
import { standaloneBoardCreatePayload } from "@kanera/shared/workspace-template-payload";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { buildIntegrationServer, testUploadsDir } from "../../test/integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";

type App = Awaited<ReturnType<typeof buildIntegrationServer>>;
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

function client(app: App, token: string) {
  return (method: Method, url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload && { payload }) });
}

async function setup(orgName = "Acme", email = "owner@example.com") {
  const app = await buildIntegrationServer();
  const { accessToken, user } = await signupOwner(app, { orgName, email, displayName: "Owner" });
  return { app, user, api: client(app, accessToken) };
}

type Created = { id: string; initialBoard: { id: string } };

/** Every trigger, action and setting a template can carry, in the shape it is stored in. */
const FULL_CONTENT: WorkspaceTemplateContent = {
  lists: [
    { name: "Backlog", icon: "inbox", color: "gray", inProgress: false },
    { name: "Doing", icon: "progress", color: null, inProgress: true },
    { name: "Done", icon: "circle-check", color: "green", inProgress: false },
  ],
  customFields: [
    { name: "Estimate", icon: "forms", type: "number", allowMultiple: false, showOnCard: false },
    { name: "Notes", icon: "forms", type: "text", allowMultiple: false, showOnCard: true },
    { name: "Summary", icon: "forms", type: "text", allowMultiple: false, showOnCard: true },
    { name: "Size", icon: "forms", type: "select", allowMultiple: true, showOnCard: true, options: [{ label: "Small", color: "blue" }, { label: "Large", color: null }] },
  ],
  labels: [{ name: "Bug", color: "red" }, { name: "Chore", color: null }],
  checklistTemplates: [{ title: "Release", items: ["Tag", "Announce"] }],
  automations: [
    { enabled: true, trigger: { type: "card_enters_list", listName: "Done", applyOnCreate: false, applyOnMove: true }, actions: [{ type: "set_completion", completed: true }, { type: "move_to_list", listName: "Backlog", placement: "top" }] },
    { enabled: false, trigger: { type: "card_leaves_list", listName: "Doing" }, actions: [{ type: "post_comment", template: "Left {{list.name}}" }] },
    { enabled: true, trigger: { type: "due_date_approaching", daysBefore: 3 }, actions: [{ type: "add_labels", labelNames: ["Bug", "Chore"] }, { type: "remove_labels", labelNames: ["Chore"] }] },
    { enabled: true, trigger: { type: "card_label_set", labelName: "Bug" }, actions: [{ type: "apply_checklists", checklistTemplateTitles: ["Release"] }, { type: "set_due_date", offsetDays: 2, slot: "morning" }] },
    { enabled: true, trigger: { type: "custom_field_value_changed", fieldName: "Size", value: { kind: "select", optionLabel: "Large" } }, actions: [{ type: "populate_custom_field", fieldName: "Notes", onlyIfEmpty: false, value: { kind: "field", sourceFieldName: "Summary" } }] },
    { enabled: true, trigger: { type: "custom_field_value_changed", fieldName: "Estimate", value: { kind: "number", number: 8 } }, actions: [{ type: "populate_custom_field", fieldName: "Size", onlyIfEmpty: true, value: { kind: "select", optionLabels: ["Small"] } }] },
    { enabled: true, trigger: { type: "card_in_progress_too_long", includeExisting: true, threshold: { source: "fixed", amount: 4, unit: "hours" } }, actions: [{ type: "move_to_top" }] },
    { enabled: true, trigger: { type: "card_in_progress_too_long", includeExisting: false, threshold: { source: "custom_field", fieldName: "Estimate", unit: "days" } }, actions: [{ type: "move_to_bottom" }] },
    { enabled: true, trigger: { type: "card_in_progress_too_long", includeExisting: false, threshold: { source: "workspace" } }, actions: [{ type: "clear_due_date" }] },
    { enabled: true, trigger: { type: "card_marked_complete" }, actions: [{ type: "populate_custom_field", fieldName: "Notes", onlyIfEmpty: true, value: { kind: "text_current_date", format: "month" } }] },
  ],
  cards: [
    {
      title: "First",
      description: "Read [the docs](https://example.com)",
      listName: "Backlog",
      labelNames: ["Bug"],
      checklists: [{
        title: "Steps",
        items: [
          { text: "One", description: "Carefully", subChecklists: [{ title: "Parts", items: [{ text: "A" }, { text: "B" }] }] },
          { text: "Two", subChecklists: [] },
        ],
      }, { title: "Aftercare", items: [{ text: "Three", subChecklists: [] }] }],
    },
    { title: "Second", listName: "Doing", labelNames: [], checklists: [] },
  ],
};

void test("a saved template recreates the board it came from, and is a snapshot", async () => {
  const { app, api, user } = await setup();
  const source = await api("POST", "/workspaces", standaloneBoardCreatePayload("Source", { ...FULL_CONTENT, icon: "rocket" }));
  assert.equal(source.statusCode, 201, source.body);
  const { id: workspaceId, initialBoard } = source.json<Created>();

  const saved = await api("POST", "/workspace-templates", { workspaceId, name: "Ours", description: "How we work", icon: "star", cardsFromBoardId: initialBoard.id });
  assert.equal(saved.statusCode, 201, saved.body);
  const { template, leftOut } = saved.json<SavedWorkspaceTemplate>();
  assert.deepEqual(leftOut, []);
  assert.deepEqual(template.counts, { lists: 3, customFields: 4, labels: 2, checklistTemplates: 1, automations: 10, cards: 2 });

  // Changing the source afterwards must not reach the template.
  await db.update(lists).set({ name: "Renamed later" }).where(eq(lists.workspaceId, workspaceId));
  const detail = (await api("GET", `/workspace-templates/${template.id}`)).json<WorkspaceTemplateDetail>();
  assert.deepEqual(detail.content, FULL_CONTENT);

  // The list endpoint works out the same summary in SQL.
  const listed = (await api("GET", "/workspace-templates")).json<WorkspaceTemplateSummary[]>();
  assert.deepEqual(listed, [template]);
  assert.deepEqual(listed[0]!.listNames, ["Backlog", "Doing", "Done"]);

  const copy = await api("POST", "/workspaces", standaloneBoardCreatePayload("Copy", { ...detail.content, icon: detail.icon }));
  assert.equal(copy.statusCode, 201, copy.body);
  const copied = copy.json<Created>();
  const again = (await api("POST", "/workspace-templates", { workspaceId: copied.id, name: "Again", cardsFromBoardId: copied.initialBoard.id })).json<SavedWorkspaceTemplate>();
  const roundTrip = (await api("GET", `/workspace-templates/${again.template.id}`)).json<WorkspaceTemplateDetail>();
  assert.deepEqual(roundTrip.content, FULL_CONTENT);

  // Deleting the template leaves the board made from it alone.
  assert.equal((await api("DELETE", `/workspace-templates/${template.id}`)).statusCode, 204);
  const remaining = await db.select().from(lists).where(eq(lists.workspaceId, copied.id));
  assert.equal(remaining.length, 3);
  const audit = await db.select({ action: activityEvents.action }).from(activityEvents)
    .where(and(eq(activityEvents.entityId, template.id), eq(activityEvents.clientId, user.clientId))).orderBy(asc(activityEvents.createdAt));
  assert.deepEqual(audit.map((row) => row.action), ["created", "deleted"]);
  await app.close();
});

void test("saving reports people, webhooks, deleted items, duplicates and completed cards", async () => {
  const { app, api, user } = await setup();
  const { id: workspaceId, initialBoard } = (await api("POST", "/workspaces", {
    kind: "board", name: "Messy", initialBoard: { name: "Messy" }, lists: [{ name: "Only" }], customFields: [], labels: [],
  })).json<Created>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspaceId));
  await db.insert(lists).values([
    { workspaceId, name: "only ", position: "2000" },
    { workspaceId, name: "Gone", position: "3000", archivedAt: new Date() },
  ]);
  const [gone] = await db.select().from(lists).where(and(eq(lists.workspaceId, workspaceId), eq(lists.name, "Gone")));
  await db.insert(cardLabels).values([{ workspaceId, name: "Dup", position: "1000" }, { workspaceId, name: "Dup", position: "2000" }]);
  const labelRows = await db.select().from(cardLabels).where(eq(cardLabels.workspaceId, workspaceId)).orderBy(asc(cardLabels.position));
  const [owner] = await db.insert(customFields).values({ workspaceId, name: "Owner", type: "user", position: "1000" }).returning();
  const [size] = await db.insert(customFields).values({ workspaceId, name: "Size", type: "select", position: "2000" }).returning();
  await db.insert(customFieldOptions).values([{ fieldId: size!.id, label: "S", position: "1000" }, { fieldId: size!.id, label: "s", position: "2000" }]);
  await db.insert(checklistTemplates).values([{ workspaceId, title: "QA", position: "1000" }, { workspaceId, title: "QA", position: "2000" }]);

  // Made before the rules exist, as the first one would complete them.
  const addCard = async (title: string) => (await api("POST", `/boards/${initialBoard.id}/lists/${list!.id}/cards`, { title })).json<{ id: string }>().id;
  const openId = await addCard("Open");
  const doneId = await addCard("Done");
  await db.update(cards).set({ completedAt: new Date() }).where(eq(cards.id, doneId));
  await db.update(cards).set({
    description: `Hi @[Owner](kanera-user:${user.id}) ![shot](/api/media/${user.clientId}/cards/a.png) [file](/api/media/${user.clientId}/cards/b.pdf) ![ext](https://example.com/x.png)`,
  }).where(eq(cards.id, openId));

  const rule = async (position: number, trigger: Omit<typeof automations.$inferInsert, "workspaceId" | "position">, actions: Omit<typeof automationActions.$inferInsert, "automationId" | "position">[]) => {
    const [row] = await db.insert(automations).values({ workspaceId, position: String(position * 1000), ...trigger }).returning();
    if (actions.length > 0) await db.insert(automationActions).values(actions.map((action, index) => ({ ...action, automationId: row!.id, position: String((index + 1) * 1000) })));
  };
  const people = { type: "add_assignees" as const, config: { userIds: [user.id] } };
  const complete = { type: "set_completion" as const, config: { completed: true } };
  await rule(1, { triggerType: "card_enters_list", triggerListId: list!.id }, [people, { type: "call_webhook", config: { endpointId: user.id } }, complete]);
  await rule(2, { triggerType: "card_marked_complete" }, [people]);
  await rule(3, { triggerType: "card_assigned_to_user", triggerUserIds: [user.id] }, [complete]);
  await rule(4, { triggerType: "card_enters_list", triggerListId: gone!.id }, [complete]);
  await rule(5, { triggerType: "custom_field_value_changed", triggerCustomFieldId: owner!.id, triggerCustomFieldValue: { kind: "user", userId: user.id } }, [complete]);
  await rule(6, { triggerType: "card_marked_complete" }, [
    { type: "post_comment", config: { template: `Ask @[Owner](kanera-user:${user.id})` } },
    { type: "add_labels", config: { labelIds: [labelRows[1]!.id] } },
    { type: "move_to_list", config: { listId: gone!.id } },
  ]);

  const preview = await api("GET", `/workspaces/${workspaceId}/template-preview?cardsFromBoardId=${initialBoard.id}`);
  assert.equal(preview.statusCode, 200, preview.body);
  const { counts, leftOut } = preview.json<WorkspaceTemplatePreview>();
  assert.deepEqual(counts, { lists: 2, customFields: 2, labels: 2, checklistTemplates: 2, automations: 2, cards: 1 });
  const first = { number: 1, triggerType: "card_enters_list", target: "Only" };
  const second = { number: 2, triggerType: "card_marked_complete", target: null };
  const sixth = { number: 6, triggerType: "card_marked_complete", target: null };
  assert.deepEqual(leftOut, [
    { kind: "renamed", section: "lists", from: "only ", to: "only (2)" },
    { kind: "renamed", section: "labels", from: "Dup", to: "Dup (2)" },
    { kind: "renamed", section: "checklistTemplates", from: "QA", to: "QA (2)" },
    { kind: "renamed", section: "fieldOptions", from: "s", to: "s (2)" },
    { kind: "automation_step", automation: first, actionType: "add_assignees", reason: "people" },
    { kind: "automation_step", automation: first, actionType: "call_webhook", reason: "webhook" },
    { kind: "automation_step", automation: second, actionType: "add_assignees", reason: "people" },
    { kind: "automation", automation: second, reason: "no_steps" },
    { kind: "automation", automation: { number: 3, triggerType: "card_assigned_to_user", target: null }, reason: "people" },
    { kind: "automation", automation: { number: 4, triggerType: "card_enters_list", target: null }, reason: "missing_item" },
    { kind: "automation", automation: { number: 5, triggerType: "custom_field_value_changed", target: "Owner" }, reason: "people" },
    { kind: "mentions", automation: sixth },
    { kind: "automation_step", automation: sixth, actionType: "move_to_list", reason: "missing_item" },
    { kind: "completed_cards", count: 1 },
  ]);

  // A preview saves nothing; saving reports the same list.
  assert.equal((await db.select().from(workspaceTemplates)).length, 0);
  const saved = (await api("POST", "/workspace-templates", { workspaceId, name: "Messy", cardsFromBoardId: initialBoard.id })).json<SavedWorkspaceTemplate>();
  assert.deepEqual(saved.leftOut, leftOut);
  const { content } = (await api("GET", `/workspace-templates/${saved.template.id}`)).json<WorkspaceTemplateDetail>();
  assert.equal(content.cards[0]!.description, "Hi @Owner  file ![ext](https://example.com/x.png)");
  assert.deepEqual(content.automations[1]!.actions, [
    { type: "post_comment", template: "Ask @Owner" },
    { type: "add_labels", labelNames: ["Dup (2)"] },
  ]);
  assert.equal((await api("POST", "/workspaces", standaloneBoardCreatePayload("Copy", { ...content, icon: "rocket" }))).statusCode, 201);
  await app.close();
});

void test("rules that lost their label, field, option or checklist are reported, not saved half-working", async () => {
  const { app, api, user } = await setup();
  const { id: workspaceId } = (await api("POST", "/workspaces", { name: "Rules", lists: [{ name: "Only" }], customFields: [], labels: [] })).json<Created>();
  const gone = user.id; // Any id that is no longer in this workspace.
  const [size] = await db.insert(customFields).values({ workspaceId, name: "Size", type: "select", position: "1000" }).returning();
  const rule = async (position: number, trigger: Omit<typeof automations.$inferInsert, "workspaceId" | "position">, actions: Omit<typeof automationActions.$inferInsert, "automationId" | "position">[]) => {
    const [row] = await db.insert(automations).values({ workspaceId, position: String(position * 1000), ...trigger }).returning();
    await db.insert(automationActions).values(actions.map((action, index) => ({ ...action, automationId: row!.id, position: String((index + 1) * 1000) })));
  };
  const complete = { type: "set_completion" as const, config: { completed: true } };
  await rule(1, { triggerType: "custom_field_value_changed", triggerCustomFieldId: size!.id, triggerCustomFieldValue: { kind: "select", optionId: gone } }, [complete]);
  await rule(2, { triggerType: "card_marked_complete" }, [
    { type: "remove_assignees", config: { userIds: [user.id] } },
    { type: "add_labels", config: { labelIds: [gone] } },
    { type: "apply_checklists", config: { templateIds: [gone] } },
    { type: "populate_custom_field", config: { fieldId: gone, onlyIfEmpty: true, value: { kind: "text", text: "x" } } },
    { type: "populate_custom_field", config: { fieldId: size!.id, onlyIfEmpty: true, value: { kind: "select", optionIds: [gone] } } },
    { type: "populate_custom_field", config: { fieldId: size!.id, onlyIfEmpty: true, value: { kind: "user", userIds: [user.id] } } },
    complete,
  ]);

  const { counts, leftOut } = (await api("GET", `/workspaces/${workspaceId}/template-preview`)).json<WorkspaceTemplatePreview>();
  assert.equal(counts.automations, 1);
  const second = { number: 2, triggerType: "card_marked_complete", target: null };
  assert.deepEqual(leftOut, [
    { kind: "automation", automation: { number: 1, triggerType: "custom_field_value_changed", target: "Size" }, reason: "missing_item" },
    ...([
      ["remove_assignees", "people"],
      ["add_labels", "missing_item"],
      ["apply_checklists", "missing_item"],
      ["populate_custom_field", "missing_item"],
      ["populate_custom_field", "missing_item"],
      ["populate_custom_field", "people"],
    ] as const).map(([actionType, reason]) => ({ kind: "automation_step", automation: second, actionType, reason })),
  ]);
  await app.close();
});

void test("what goes over a limit is reported, and a template too large to create from is refused", async () => {
  const { app, api } = await setup();
  const { id: workspaceId, initialBoard } = (await api("POST", "/workspaces", {
    name: "Big", initialBoard: { name: "Big" }, lists: [{ name: "L1" }], customFields: [], labels: [],
    cards: Array.from({ length: 64 }, (_, index) => ({ title: `Card ${index + 1}`, listName: "L1" })),
  })).json<Created>();
  const [first] = await db.select().from(lists).where(eq(lists.workspaceId, workspaceId));
  assert.equal((await api("POST", `/boards/${initialBoard.id}/lists/${first!.id}/cards`, { title: "One too many" })).statusCode, 201);
  const previewUrl = `/workspaces/${workspaceId}/template-preview?cardsFromBoardId=${initialBoard.id}`;

  const atListLimit = Array.from({ length: 31 }, (_, index) => ({ workspaceId, name: `L${index + 2}`, position: String((index + 2) * 100_000) }));
  await db.insert(lists).values(atListLimit);
  const full = (await api("GET", previewUrl)).json<WorkspaceTemplatePreview>();
  assert.deepEqual([full.counts.lists, full.counts.cards], [32, 64]);
  assert.deepEqual(full.leftOut, [{ kind: "over_limit", section: "cards", count: 1, limit: 64 }]);

  await db.insert(lists).values({ workspaceId, name: "L33", position: "9000000" });
  const over = (await api("GET", previewUrl)).json<WorkspaceTemplatePreview>();
  assert.equal(over.counts.lists, 32);
  assert.deepEqual(over.leftOut[0], { kind: "over_limit", section: "lists", count: 1, limit: 32 });

  await db.update(cards).set({ description: "x".repeat(20_000) }).where(eq(cards.boardId, initialBoard.id));
  const refused = await api("POST", "/workspace-templates", { workspaceId, name: "Big", cardsFromBoardId: initialBoard.id });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json<{ message: string }>().message, /too large/);
  assert.equal((await api("POST", "/workspace-templates", { workspaceId, name: "Big" })).statusCode, 201, "still saves without the cards");
  await app.close();
});

void test("a board with a single list can be saved and created from", async () => {
  const { app, api } = await setup();
  const { id: workspaceId } = (await api("POST", "/workspaces", { name: "Tiny", lists: [{ name: "Everything" }], customFields: [], labels: [] })).json<Created>();
  const { template } = (await api("POST", "/workspace-templates", { workspaceId, name: "Tiny" })).json<SavedWorkspaceTemplate>();
  const { content } = (await api("GET", `/workspace-templates/${template.id}`)).json<WorkspaceTemplateDetail>();
  assert.deepEqual(content.cards, []);
  const copy = await api("POST", "/workspaces", { name: "Copy", ...content });
  assert.equal(copy.statusCode, 201, copy.body);
  assert.deepEqual((await db.select({ name: lists.name }).from(lists).where(eq(lists.workspaceId, copy.json<Created>().id))).map((row) => row.name), ["Everything"]);
  await app.close();
});

void test("templates can be renamed and replaced, and only 50 are kept", async () => {
  const { app, api, user } = await setup();
  const { id: workspaceId, initialBoard } = (await api("POST", "/workspaces", { name: "One", initialBoard: { name: "One" }, lists: [{ name: "A" }, { name: "B" }] })).json<Created>();
  const { id: otherId, initialBoard: otherBoard } = (await api("POST", "/workspaces", { name: "Two", initialBoard: { name: "Two" }, lists: [{ name: "C" }] })).json<Created>();
  const { template } = (await api("POST", "/workspace-templates", { workspaceId, name: "Mine", description: "Before", icon: "star" })).json<SavedWorkspaceTemplate>();

  const renamed = await api("PATCH", `/workspace-templates/${template.id}`, { name: "Ours" });
  assert.equal(renamed.statusCode, 200);
  assert.deepEqual([renamed.json<WorkspaceTemplateSummary>().name, renamed.json<WorkspaceTemplateSummary>().description, renamed.json<WorkspaceTemplateSummary>().icon], ["Ours", "Before", "star"]);
  assert.equal((await api("PATCH", `/workspace-templates/${template.id}`, {})).statusCode, 400);

  const replaced = await api("PUT", `/workspace-templates/${template.id}/content`, { workspaceId: otherId });
  assert.equal(replaced.statusCode, 200, replaced.body);
  assert.deepEqual(replaced.json<SavedWorkspaceTemplate>().template.listNames, ["C"]);
  assert.equal(replaced.json<SavedWorkspaceTemplate>().template.name, "Ours");

  // Cards must come from a board of the workspace being saved.
  assert.equal((await api("POST", "/workspace-templates", { workspaceId, name: "Bad", cardsFromBoardId: otherBoard.id })).statusCode, 400);
  assert.equal((await api("POST", "/workspace-templates", { workspaceId, name: "Good", cardsFromBoardId: initialBoard.id })).statusCode, 201);

  const [row] = await db.select().from(workspaceTemplates).where(eq(workspaceTemplates.id, template.id));
  await db.insert(workspaceTemplates).values(Array.from({ length: 48 }, (_, index) => ({ clientId: user.clientId, name: `T${index}`, content: row!.content })));
  const over = await api("POST", "/workspace-templates", { workspaceId, name: "Too many" });
  assert.equal(over.statusCode, 400);
  assert.match(over.json<{ message: string }>().message, /up to 50/);
  assert.equal((await api("PUT", `/workspace-templates/${template.id}/content`, { workspaceId })).statusCode, 200, "replacing still works at the limit");
  await app.close();
});

void test("templates stay inside their organisation and need an organisation admin", async () => {
  const { app, api, user } = await setup();
  const { id: workspaceId } = (await api("POST", "/workspaces", { name: "Private" })).json<Created>();
  const { template } = (await api("POST", "/workspace-templates", { workspaceId, name: "Private" })).json<SavedWorkspaceTemplate>();

  const outsider = await signupOwner(app, { orgName: "Other", email: "other@example.com", displayName: "Other" });
  const theirs = client(app, outsider.accessToken);
  const [member] = await insertTestUsers(db, { clientId: user.clientId, email: "member@example.com", passwordHash: "hash", displayName: "Member", clientRole: "member" }).returning();
  const memberApi = client(app, app.jwt.sign({ sub: member!.id, cid: user.clientId, role: "member" }));

  assert.deepEqual((await theirs("GET", "/workspace-templates")).json(), []);
  for (const [caller, denied] of [[theirs, 404], [memberApi, 403]] as const) {
    assert.equal((await caller("GET", `/workspace-templates/${template.id}`)).statusCode, denied);
    assert.equal((await caller("PATCH", `/workspace-templates/${template.id}`, { name: "Stolen" })).statusCode, denied);
    assert.equal((await caller("DELETE", `/workspace-templates/${template.id}`)).statusCode, denied);
  }
  assert.equal((await memberApi("GET", "/workspace-templates")).statusCode, 403);
  // Administering the workspace is not enough to save it for the whole organisation.
  await db.insert(workspaceMembers).values({ workspaceId, userId: member!.id, role: "admin" });
  for (const response of [
    await memberApi("GET", `/workspaces/${workspaceId}/template-preview`),
    await memberApi("POST", "/workspace-templates", { workspaceId, name: "Mine" }),
    await memberApi("PUT", `/workspace-templates/${template.id}/content`, { workspaceId }),
  ]) assert.equal(response.statusCode, 403, response.body);
  // Another organisation's workspace cannot be copied out, whether by a new template or a replacement.
  const { id: theirWorkspace } = (await theirs("POST", "/workspaces", { name: "Theirs" })).json<Created>();
  const own = (await theirs("POST", "/workspace-templates", { workspaceId: theirWorkspace, name: "Theirs" })).json<SavedWorkspaceTemplate>();
  for (const response of [
    await theirs("GET", `/workspaces/${workspaceId}/template-preview`),
    await theirs("POST", "/workspace-templates", { workspaceId, name: "Copy" }),
    await theirs("PUT", `/workspace-templates/${own.template.id}/content`, { workspaceId }),
    await theirs("PUT", `/workspace-templates/${template.id}/content`, { workspaceId: theirWorkspace }),
  ]) assert.ok([403, 404].includes(response.statusCode), response.body);

  // Someone who administers both organisations still saves into the one they are acting in.
  await db.insert(clientMembers).values({ clientId: user.clientId, userId: outsider.user.id, clientRole: "admin" });
  const crossOrg = client(app, app.jwt.sign({ sub: outsider.user.id, cid: user.clientId, role: "admin" }));
  assert.equal((await crossOrg("GET", `/workspace-templates/${template.id}`)).statusCode, 200);
  assert.equal((await crossOrg("POST", "/workspace-templates", { workspaceId: theirWorkspace, name: "Leak" })).statusCode, 409);
  assert.equal((await crossOrg("PUT", `/workspace-templates/${template.id}/content`, { workspaceId: theirWorkspace })).statusCode, 409);
  assert.equal((await db.select().from(workspaceTemplates)).length, 2);
  await app.close();
});

void test("a personal key saves for the workspace's organisation, using the role held there", async () => {
  const { app, api, user } = await setup();
  const { id: workspaceId } = (await api("POST", "/workspaces", { name: "Acme work" })).json<Created>();
  const { template } = (await api("POST", "/workspace-templates", { workspaceId, name: "Acme" })).json<SavedWorkspaceTemplate>();

  // Owns their own organisation, but only administers one workspace in Acme.
  const helper = await signupOwner(app, { orgName: "Helper", email: "helper@example.com", displayName: "Helper" });
  await db.insert(clientMembers).values({ clientId: user.clientId, userId: helper.user.id, clientRole: "member" });
  await db.insert(workspaceMembers).values({ workspaceId, userId: helper.user.id, role: "admin" });
  const { secret } = (await client(app, helper.accessToken)("POST", "/me/api-keys", { label: "Script" })).json<{ secret: string }>();

  const publicApp = await buildPublicApiServer({ enableWebhookDeliveryScheduler: false, logger: false, rateLimit: { enabled: false }, uploadsDir: testUploadsDir("test-template-uploads") });
  const keyed = client(publicApp, secret);
  const attempts = () => Promise.all([
    keyed("GET", `/api/v1/workspaces/${workspaceId}/template-preview`),
    keyed("POST", "/api/v1/workspace-templates", { workspaceId, name: "Sneaky" }),
    keyed("PUT", `/api/v1/workspace-templates/${template.id}/content`, { workspaceId }),
  ]);
  assert.deepEqual((await attempts()).map((response) => response.statusCode), [403, 403, 403]);

  await db.update(clientMembers).set({ clientRole: "admin" }).where(and(eq(clientMembers.clientId, user.clientId), eq(clientMembers.userId, helper.user.id)));
  assert.deepEqual((await attempts()).map((response) => response.statusCode), [200, 201, 200]);
  assert.deepEqual((await db.select({ clientId: workspaceTemplates.clientId }).from(workspaceTemplates)).map((row) => row.clientId), [user.clientId, user.clientId]);
  await publicApp.close();
  await app.close();
});

void test("hosted Free cannot save or use templates, keeps saved ones, and seeds every rule off", async () => {
  const { app, api, user } = await setup();
  const { id: workspaceId } = (await api("POST", "/workspaces", { name: "Pro work", ...FULL_CONTENT, cards: [] })).json<Created>();
  const { template } = (await api("POST", "/workspace-templates", { workspaceId, name: "Kept" })).json<SavedWorkspaceTemplate>();
  const { content } = (await api("GET", `/workspace-templates/${template.id}`)).json<WorkspaceTemplateDetail>();

  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  try {
    env.KANERA_DEPLOYMENT_MODE = "hosted";
    await db.update(clients).set({ plan: "free", billingStatus: "none" }).where(eq(clients.id, user.clientId));
    for (const response of [
      await api("GET", `/workspaces/${workspaceId}/template-preview`),
      await api("GET", `/workspace-templates/${template.id}`),
      await api("POST", "/workspace-templates", { workspaceId, name: "New" }),
      await api("PUT", `/workspace-templates/${template.id}/content`, { workspaceId }),
    ]) {
      assert.equal(response.statusCode, 403);
      assert.deepEqual([response.json<{ code: string }>().code, response.json<{ limit: string }>().limit], ["PLAN_LIMIT", "customTemplates"]);
    }
    assert.equal((await api("GET", "/workspace-templates")).json<unknown[]>().length, 1);
    assert.equal((await api("PATCH", `/workspace-templates/${template.id}`, { name: "Still ours" })).statusCode, 200);

    // Content fetched while on Pro cannot be used to get around the Free automation allowance.
    const created = (await api("POST", "/workspaces", { name: "Free copy", ...content })).json<Created>();
    const rules = await db.select({ enabled: automations.enabled }).from(automations).where(eq(automations.workspaceId, created.id));
    assert.equal(rules.length, FULL_CONTENT.automations.length);
    assert.ok(rules.every((rule) => !rule.enabled));

    await db.update(clients).set({ plan: "paid", billingStatus: "active" }).where(eq(clients.id, user.clientId));
    assert.equal((await api("GET", `/workspace-templates/${template.id}`)).statusCode, 200);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
  assert.equal((await db.select().from(workspaces).where(eq(workspaces.id, workspaceId))).length, 1);
  assert.equal((await api("DELETE", `/workspace-templates/${template.id}`)).statusCode, 204);
  await app.close();
});
