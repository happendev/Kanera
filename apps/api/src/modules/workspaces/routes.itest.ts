import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { activityEvents, automationActions, automations, boardMembers, boards, cardAssignees, cardChecklistItems, cardChecklists, cardLabelAssignments, cardLabels, cards, clients, customFields, lists, workspaceAnalyticsMilestones, workspaceMembers, workspaces, automationRuns, eventOutbox, notifications } from "@kanera/shared/schema";
import { and, eq, inArray, asc } from "drizzle-orm";
import { DEFAULT_WORKSPACE_CUSTOM_FIELDS, DEFAULT_WORKSPACE_LABELS, DEFAULT_WORKSPACE_LIST_NAMES, WORKSPACE_TEMPLATES, type WorkspaceTemplateId } from "@kanera/shared/workspace-templates";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { buildIntegrationServer, testUploadsDir } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import type { WorkspaceResponse } from "../../test/workspaces-fixtures.js";
import type { CardRelationsResponse, DependencyGraphResponse, HomeGettingStartedResponse } from "@kanera/shared/dto";
import { expandCardSummary, type CompactCardSummary, type WireCardDetail } from "@kanera/shared/events";
import type { WorkspaceFeatures } from "@kanera/shared/workspace-features";
import { standaloneBoardCreatePayload } from "@kanera/shared/workspace-template-payload";

const position = (index: number) => `${(index + 1) * 1000}.0000000000`;

type DueSlot = "anyTime" | "morning" | "afternoon" | "endOfWorkDay";

function utcLocalDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

void test("POST /workspaces creates workspace-scoped defaults and admin membership", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });
  assert.equal(user.hasWorkspace, false);

  const defaults = await app.inject({
    method: "PATCH",
    url: "/clients/me",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { defaultCompletedCardsActiveDays: 21, defaultInactiveCardsDays: 9 },
  });
  assert.equal(defaults.statusCode, 200);
  const savedDefaults = defaults.json<{ defaultCompletedCardsActiveDays: number; defaultInactiveCardsDays: number; }>();
  assert.equal(savedDefaults.defaultCompletedCardsActiveDays, 21);
  assert.equal(savedDefaults.defaultInactiveCardsDays, 9);

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<WorkspaceResponse>();
  assert.equal(workspace.completedCardsActiveDays, 21);
  assert.equal(workspace.inactiveCardsDays, 9);

  const updatedTiming = await app.inject({
    method: "PATCH",
    url: `/workspaces/${workspace.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { inactiveCardsDays: 30 },
  });
  assert.equal(updatedTiming.statusCode, 200);
  const updatedTimingBody = updatedTiming.json<{ inactiveCardsDays: number; }>();
  assert.equal(updatedTimingBody.inactiveCardsDays, 30);

  const [ownerMembership] = await db
    .select()
    .from(workspaceMembers)
    .where(eq(workspaceMembers.workspaceId, workspace.id));
  assert.equal(ownerMembership?.userId, user.id);
  // The workspace creator is seeded as a workspace admin (the top workspace role).
  assert.equal(ownerMembership?.role, "admin");

  await db.update(clients).set({ plan: "free", billingStatus: "none" }).where(eq(clients.id, user.clientId));

  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  let body!: {
    automationExecutionsRemaining: number | null;
    lists: { name: string; position: string }[];
    customFields: { name: string; icon: string; type: string; position: string }[];
    cardLabels: { name: string; color: string; position: string }[];
  };
  try {
    env.KANERA_DEPLOYMENT_MODE = "hosted";
    const workspaceResponse = await app.inject({
      method: "GET",
      url: `/workspaces/${workspace.id}`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(workspaceResponse.statusCode, 200);
    body = workspaceResponse.json();
    assert.equal(body.automationExecutionsRemaining, env.HOSTED_FREE_MAX_AUTOMATION_EXECUTIONS_MONTHLY);

    const [orgAdmin] = await insertTestUsers(db, {
      clientId: user.clientId,
      email: "workspace-detail-admin@example.com",
      passwordHash: "hash",
      displayName: "Admin",
      clientRole: "admin",
    }).returning();
    const adminResponse = await app.inject({
      method: "GET",
      url: `/workspaces/${workspace.id}`,
      headers: { authorization: `Bearer ${app.jwt.sign({ sub: orgAdmin!.id, cid: user.clientId, role: "admin" })}` },
    });
    assert.equal(adminResponse.statusCode, 200);
    assert.equal(
      adminResponse.json<{ automationExecutionsRemaining: number | null }>().automationExecutionsRemaining,
      env.HOSTED_FREE_MAX_AUTOMATION_EXECUTIONS_MONTHLY,
    );
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }

  assert.deepEqual(
    body.lists.map((list: { name: string; position: string }) => [list.name, list.position]),
    DEFAULT_WORKSPACE_LIST_NAMES.map((name, index) => [name, position(index)]),
  );
  assert.deepEqual(
    body.customFields.map((field: { name: string; icon: string; type: string; position: string }) => [
      field.name,
      field.icon,
      field.type,
      field.position,
    ]),
    DEFAULT_WORKSPACE_CUSTOM_FIELDS.map((field, index) => [field.name, field.icon, field.type, position(index)]),
  );
  assert.deepEqual(
    body.cardLabels.map((label: { name: string; color: string; position: string }) => [
      label.name,
      label.color,
      label.position,
    ]),
    DEFAULT_WORKSPACE_LABELS.map((label, index) => [label.name, label.color, position(index)]),
  );

  const workspaceLists = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id));
  const workspaceFields = await db.select().from(customFields).where(eq(customFields.workspaceId, workspace.id));
  assert.equal(workspaceLists.length, DEFAULT_WORKSPACE_LIST_NAMES.length);
  assert.equal(workspaceFields.length, DEFAULT_WORKSPACE_CUSTOM_FIELDS.length);
});

void test("POST /workspaces atomically seeds checklist templates, starter cards, and automation recipes", async () => {
  const app = await buildIntegrationServer();
  const { auth: auth } = await signupOwner(app, { orgName: "Seeded Org", email: "seeded-workspace-owner@example.com", displayName: "Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: {
      name: "Client Delivery",
      initialBoard: { name: "Onboarding" },
      lists: [{ name: "Prep" }, { name: "Ready" }],
      customFields: [{ name: "Billing Month", icon: "calendar-month", type: "text" }],
      labels: [{ name: "Access", color: "blue" }],
      checklistTemplates: [{
        title: "Kickoff",
        items: ["Confirm goals", "Agree owners"],
      }],
      cards: [{
        title: "Run kickoff",
        description: "Align the delivery team and client.",
        listName: "Prep",
        labelNames: ["Access"],
        checklistTemplateTitles: ["Kickoff"],
      }],
      automations: [
        {
          trigger: { type: "card_enters_list", listName: "Prep" },
          actions: [{ type: "add_labels", labelNames: ["Access"] }],
        },
        {
          trigger: { type: "card_enters_list", listName: "Ready" },
          actions: [
            { type: "apply_checklists", checklistTemplateTitles: ["Kickoff"] },
            {
              type: "populate_custom_field",
              fieldName: "Billing Month",
              onlyIfEmpty: true,
              value: { kind: "text_current_date", format: "month" },
            },
          ],
        },
      ],
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const result = created.json<{ id: string; initialBoard: { id: string } }>();

  const detail = await app.inject({ method: "GET", url: `/workspaces/${result.id}`, headers: auth });
  assert.equal(detail.statusCode, 200);
  assert.deepEqual(
    detail.json<{ checklistTemplates: { title: string; items: { text: string }[] }[] }>()
      .checklistTemplates.map((template) => ({ title: template.title, items: template.items.map((item) => item.text) })),
    [{ title: "Kickoff", items: ["Confirm goals", "Agree owners"] }],
  );

  const [starterCard] = await db.select().from(cards).where(eq(cards.boardId, result.initialBoard.id));
  assert.equal(starterCard?.title, "Run kickoff");
  assert.equal(starterCard?.description, "Align the delivery team and client.");
  assert.equal(await db.$count(cardLabelAssignments, eq(cardLabelAssignments.cardId, starterCard!.id)), 1);

  const [cardChecklist] = await db.select().from(cardChecklists).where(eq(cardChecklists.cardId, starterCard!.id));
  assert.equal(cardChecklist?.title, "Kickoff");
  const checklistItems = await db.select().from(cardChecklistItems).where(eq(cardChecklistItems.checklistId, cardChecklist!.id));
  assert.deepEqual(checklistItems.map((item) => item.text), ["Confirm goals", "Agree owners"]);

  const seededAutomations = (await db.select().from(automations).where(eq(automations.workspaceId, result.id)))
    .sort((a, b) => Number(a.position) - Number(b.position));
  assert.equal(seededAutomations.length, 2);
  assert.deepEqual(seededAutomations.map((automation) => automation.enabled), [true, true]);
  const seededLists = await db.select().from(lists).where(eq(lists.workspaceId, result.id));
  assert.equal(seededAutomations[0]?.triggerListId, seededLists.find((list) => list.name === "Prep")?.id);
  assert.equal(seededAutomations[1]?.triggerListId, seededLists.find((list) => list.name === "Ready")?.id);
  const firstActions = await db.select().from(automationActions).where(eq(automationActions.automationId, seededAutomations[0]!.id));
  const secondActions = (await db.select().from(automationActions).where(eq(automationActions.automationId, seededAutomations[1]!.id)))
    .sort((a, b) => Number(a.position) - Number(b.position));
  const [accessLabel] = await db.select().from(cardLabels).where(and(eq(cardLabels.workspaceId, result.id), eq(cardLabels.name, "Access")));
  const kickoffTemplate = detail.json<{ checklistTemplates: { id: string; title: string }[] }>().checklistTemplates.find((template) => template.title === "Kickoff");
  assert.deepEqual(firstActions[0]?.config, { labelIds: [accessLabel!.id] });
  assert.deepEqual(secondActions[0]?.config, { templateIds: [kickoffTemplate!.id] });
  const [billingMonthField] = await db.select().from(customFields).where(and(eq(customFields.workspaceId, result.id), eq(customFields.name, "Billing Month")));
  assert.deepEqual(secondActions[1]?.config, {
    fieldId: billingMonthField!.id,
    onlyIfEmpty: true,
    value: { kind: "text_current_date", format: "month" },
  });
});

void test("POST /workspaces keeps all template automation recipes disabled on hosted Free", async () => {
  const app = await buildIntegrationServer();
  const { accessToken } = await signupOwner(app, { orgName: "Free Recipe Org", email: "free-automation-recipes@example.com", displayName: "Owner" });
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  try {
    const created = await app.inject({
      method: "POST",
      url: "/workspaces",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {
        name: "Free Recipes",
        lists: [{ name: "Todo" }, { name: "Done" }],
        customFields: [],
        labels: [],
        automations: [
          {
            trigger: { type: "card_enters_list", listName: "Done" },
            actions: [{ type: "set_completion", completed: true }],
          },
          {
            trigger: { type: "card_enters_list", listName: "Todo" },
            actions: [{ type: "move_to_bottom" }],
          },
        ],
      },
    });
    assert.equal(created.statusCode, 201, created.body);
    const workspace = created.json<WorkspaceResponse>();
    const recipes = await db.select().from(automations).where(eq(automations.workspaceId, workspace.id));
    assert.equal(recipes.length, 2);
    assert.deepEqual(recipes.map((recipe) => recipe.enabled), [false, false]);
    assert.equal(await db.$count(automationActions, inArray(automationActions.automationId, recipes.map((recipe) => recipe.id))), 2);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
});

void test("standalone workspaces create one mirrored board and stay hidden from workspace surfaces", async () => {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Standalone Org", email: "standalone-owner@example.com", displayName: "Owner" });
  await db.update(clients)
    .set({ defaultCompletedCardsActiveDays: 18, defaultInactiveCardsDays: 6 })
    .where(eq(clients.id, user.clientId));

  const missingBoard = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { kind: "board", name: "Missing board" },
  });
  assert.equal(missingBoard.statusCode, 400);

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: {
      kind: "board",
      name: "Client-supplied hidden name",
      icon: "alien",
      initialBoard: { name: "Launch plan", icon: "rocket", iconColor: "violet" },
      lists: [{ name: "Todo" }, { name: "Done" }],
      customFields: [{ name: "Owner note", type: "text" }],
      labels: [{ name: "Urgent", color: "red" }],
    },
  });
  assert.equal(created.statusCode, 201);
  const standalone = created.json<{
    id: string;
    kind: string;
    name: string;
    icon: string | null;
    accentColor: string | null;
    completedCardsActiveDays: number;
    inactiveCardsDays: number;
    initialBoard: { id: string; workspaceId: string; name: string; icon: string | null; iconColor: string | null };
  }>();
  assert.equal(standalone.kind, "board");
  assert.equal(standalone.name, "Launch plan");
  assert.equal(standalone.icon, "rocket");
  assert.equal(standalone.accentColor, "violet");
  assert.equal(standalone.completedCardsActiveDays, 18);
  assert.equal(standalone.inactiveCardsDays, 6);
  assert.equal(standalone.initialBoard.name, "Launch plan");
  assert.equal(standalone.initialBoard.icon, "rocket");
  assert.equal(standalone.initialBoard.iconColor, "violet");
  assert.equal(standalone.initialBoard.workspaceId, standalone.id);
  assert.equal(await db.$count(workspaceMembers, and(eq(workspaceMembers.workspaceId, standalone.id), eq(workspaceMembers.userId, user.id))), 1);
  assert.equal(await db.$count(boards, eq(boards.workspaceId, standalone.id)), 1);

  const detail = await app.inject({ method: "GET", url: `/workspaces/${standalone.id}`, headers: auth });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json<{ role: string }>().role, "admin");

  const listed = await app.inject({ method: "GET", url: "/workspaces", headers: auth });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json<{ id: string }[]>().some((workspace) => workspace.id === standalone.id), false);

  const [member] = await insertTestUsers(db, {
    clientId: user.clientId,
    clientRole: "member",
    email: "standalone-member@example.com",
    passwordHash: "hash",
    displayName: "Member",
  }).returning();
  assert.ok(member);
  await db.insert(workspaceMembers).values({ workspaceId: standalone.id, userId: member.id, role: "member" });
  const memberToken = app.jwt.sign({ sub: member.id, cid: user.clientId, role: "member" });
  const memberList = await app.inject({ method: "GET", url: "/workspaces", headers: { authorization: `Bearer ${memberToken}` } });
  assert.equal(memberList.statusCode, 200);
  assert.equal(memberList.json<{ id: string }[]>().some((workspace) => workspace.id === standalone.id), false);

  const home = await app.inject({ method: "GET", url: "/home/boards", headers: auth });
  assert.equal(home.statusCode, 200);
  const standaloneGroup = home.json<{ groups: { workspace: { id: string; kind: string }; boards: { id: string }[] }[] }>()
    .groups.find((group) => group.workspace.id === standalone.id);
  assert.ok(standaloneGroup);
  assert.equal(standaloneGroup.workspace.kind, "board");
  assert.deepEqual(standaloneGroup.boards.map((board) => board.id), [standalone.initialBoard.id]);

  const meWithOnlyStandalone = await app.inject({ method: "GET", url: "/me", headers: auth });
  assert.equal(meWithOnlyStandalone.statusCode, 200);
  assert.equal(meWithOnlyStandalone.json<{ hasWorkspace: boolean }>().hasWorkspace, false);

  const personalKeyResponse = await app.inject({ method: "POST", url: "/me/api-keys", headers: auth, payload: { label: "Standalone discovery" } });
  assert.equal(personalKeyResponse.statusCode, 201);
  const personalKey = personalKeyResponse.json<{ secret: string }>();
  const workspaceKeyResponse = await app.inject({
    method: "POST",
    url: `/workspaces/${standalone.id}/api-keys`,
    headers: auth,
    payload: { name: "Pinned standalone", scope: "read" },
  });
  assert.equal(workspaceKeyResponse.statusCode, 201);
  const workspaceKey = workspaceKeyResponse.json<{ secret: string }>();
  const publicApi = await buildPublicApiServer({ logger: false, uploadsDir: testUploadsDir("standalone-workspace-listing") });
  try {
    const personalList = await publicApi.inject({ method: "GET", url: "/api/v1/workspaces", headers: { authorization: `Bearer ${personalKey.secret}` } });
    assert.equal(personalList.statusCode, 200);
    assert.equal(personalList.json<{ id: string }[]>().some((workspace) => workspace.id === standalone.id), false);

    const pinnedList = await publicApi.inject({ method: "GET", url: "/api/v1/workspaces", headers: { authorization: `Bearer ${workspaceKey.secret}` } });
    assert.equal(pinnedList.statusCode, 200);
    assert.deepEqual(pinnedList.json<{ id: string; kind: string }[]>().map(({ id, kind }) => ({ id, kind })), [{ id: standalone.id, kind: "board" }]);
  } finally {
    await publicApi.close();
  }

  const renamed = await app.inject({
    method: "PATCH",
    url: `/workspaces/${standalone.id}`,
    headers: auth,
    payload: { name: "Launch renamed", icon: "plane", accentColor: "teal" },
  });
  assert.equal(renamed.statusCode, 200);
  const renamedBody = renamed.json<{ name: string; icon: string | null; accentColor: string | null }>();
  assert.equal(renamedBody.name, "Launch renamed");
  assert.equal(renamedBody.icon, "plane");
  assert.equal(renamedBody.accentColor, "teal");
  const mirroredBoard = await app.inject({ method: "GET", url: `/boards/${standalone.initialBoard.id}`, headers: auth });
  assert.equal(mirroredBoard.statusCode, 200);
  const mirroredBoardBody = mirroredBoard.json<{ name: string; icon: string | null; iconColor: string | null }>();
  assert.equal(mirroredBoardBody.name, "Launch renamed");
  assert.equal(mirroredBoardBody.icon, "plane");
  assert.equal(mirroredBoardBody.iconColor, "teal");

  const hiddenGrant = await app.inject({
    method: "POST",
    url: "/clients/me/invites",
    headers: auth,
    payload: { orgRole: "member", workspaces: [{ workspaceId: standalone.id, role: "member" }] },
  });
  assert.equal(hiddenGrant.statusCode, 400);

  const standardCreated = await app.inject({ method: "POST", url: "/workspaces", headers: auth, payload: { name: "Visible workspace" } });
  assert.equal(standardCreated.statusCode, 201);
  const standard = standardCreated.json<{ id: string; kind: string }>();
  assert.equal(standard.kind, "standard");
  const meWithStandard = await app.inject({ method: "GET", url: "/me", headers: auth });
  assert.equal(meWithStandard.json<{ hasWorkspace: boolean }>().hasWorkspace, true);

  const mismatchedDelete = await app.inject({ method: "DELETE", url: `/workspaces/${standalone.id}`, headers: auth, payload: { confirmationName: "Launch plan" } });
  assert.equal(mismatchedDelete.statusCode, 400);
  assert.equal(await db.$count(workspaces, eq(workspaces.id, standalone.id)), 1);

  const deleted = await app.inject({ method: "DELETE", url: `/workspaces/${standalone.id}`, headers: auth, payload: { confirmationName: renamedBody.name } });
  assert.equal(deleted.statusCode, 204);
  assert.equal(await db.$count(workspaces, eq(workspaces.id, standalone.id)), 0);
  assert.equal(await db.$count(boards, eq(boards.id, standalone.initialBoard.id)), 0);
});

void test("workspace analytics milestones are durably claimed at the approved thresholds", async () => {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: "Activation Org", email: "activation-owner@example.com", displayName: "Owner" });
  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { name: "Activated", initialBoard: { name: "First board" } },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<{ id: string }>();

  const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.workspaceId, workspace.id)).limit(1);
  const [list] = await db.select({ id: lists.id }).from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(board);
  assert.ok(list);
  // Mirror convergence creates a real destination card but attributes its activity to the system.
  // Seed that shape before user work so the pre-threshold assertion proves it is not counted.
  const [mirrorCopy] = await db.insert(cards).values({
    boardId: board.id,
    listId: list.id,
    title: "System-created mirror copy",
    position: "9000.0000000000",
    createdById: user.id,
  }).returning({ id: cards.id });
  assert.ok(mirrorCopy);
  await db.insert(activityEvents).values({
    boardId: board.id,
    workspaceId: workspace.id,
    actorId: user.id,
    actorKind: "system",
    entityType: "card",
    entityId: mirrorCopy.id,
    action: "created",
    payload: { mirrorId: "00000000-0000-4000-8000-000000000001" },
  });
  for (const title of ["First", "Second"]) {
    assert.equal((await app.inject({
      method: "POST",
      url: `/boards/${board.id}/lists/${list.id}/cards`,
      headers: auth,
      payload: { title },
    })).statusCode, 201);
  }
  const [beforeThreshold] = await db.select().from(workspaceAnalyticsMilestones)
    .where(eq(workspaceAnalyticsMilestones.workspaceId, workspace.id));
  assert.equal(beforeThreshold?.meaningfulWorkCreatedAt, null);

  const key = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: auth,
    payload: { name: "Activation API", scope: "write" },
  });
  assert.equal(key.statusCode, 201);
  const publicApi = await buildPublicApiServer({
    logger: false,
    rateLimit: { enabled: false },
    uploadsDir: testUploadsDir("analytics-milestone-public-api"),
  });
  try {
    const thirdCard = await publicApi.inject({
      method: "POST",
      url: `/api/v1/boards/${board.id}/lists/${list.id}/cards`,
      headers: { authorization: `Bearer ${key.json<{ secret: string }>().secret}` },
      payload: { title: "Third through API" },
    });
    assert.equal(thirdCard.statusCode, 201);
  } finally {
    await publicApi.close();
  }
  const [meaningful] = await db.select().from(workspaceAnalyticsMilestones)
    .where(eq(workspaceAnalyticsMilestones.workspaceId, workspace.id));
  assert.ok(meaningful?.meaningfulWorkCreatedAt);

  const fourthCard = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: auth,
    payload: { title: "Fourth" },
  });
  assert.equal(fourthCard.statusCode, 201);
  const [afterRetry] = await db.select().from(workspaceAnalyticsMilestones)
    .where(eq(workspaceAnalyticsMilestones.workspaceId, workspace.id));
  assert.equal(afterRetry?.meaningfulWorkCreatedAt?.getTime(), meaningful.meaningfulWorkCreatedAt.getTime());
  assert.equal(afterRetry?.collaborationStartedAt, null);

  const [collaborator] = await insertTestUsers(db, {
    clientId: user.clientId,
    email: "activation-collaborator@example.com",
    passwordHash: "x",
    displayName: "Collaborator",
  }).returning();
  assert.ok(collaborator);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: collaborator.id, role: "member" });
  await db.insert(boardMembers).values({ boardId: board.id, userId: collaborator.id, role: "editor" });
  const collaboratorToken = app.jwt.sign({ sub: collaborator.id, cid: user.clientId, role: "member" });
  const collaboratorAction = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/lists/${list.id}/cards`,
    headers: { authorization: `Bearer ${collaboratorToken}` },
    payload: { title: "Shared work" },
  });
  assert.equal(collaboratorAction.statusCode, 201);
  const [collaborative] = await db.select().from(workspaceAnalyticsMilestones)
    .where(eq(workspaceAnalyticsMilestones.workspaceId, workspace.id));
  assert.ok(collaborative?.collaborationStartedAt);
});

void test("GET /home/boards overdue stats ignore completed cards", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<WorkspaceResponse>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Public", position: "1000.0000000000" })
    .returning();
  const [completedOverdue] = await db
    .insert(cards)
    .values({
      listId: list!.id,
      boardId: board!.id,
      title: "Done late",
      position: "1000.0000000000",
      createdById: user.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
      completedAt: new Date("2026-05-21T10:00:00.000Z"),
    })
    .returning();
  await db.insert(cardAssignees).values({ cardId: completedOverdue!.id, userId: user.id });

  const home = await app.inject({
    method: "GET",
    url: "/home/boards",
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(home.statusCode, 200);
  const homeBody = home.json<{ groups: { boards: { id: string; myOverdue: number }[] }[] }>();
  const homeBoard = homeBody.groups[0]?.boards.find((b) => b.id === board!.id);
  assert.ok(homeBoard);
  assert.equal(homeBoard.myOverdue, 0);
});

void test("GET /home/boards includes assigned cards due today and tomorrow in due-soon order", async () => {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme Due Soon", email: "due-soon-owner@example.com", displayName: "Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<WorkspaceResponse>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Alpha Board", icon: "rocket", position: "1000.0000000000" })
    .returning();
  assert.ok(board);

  const today = utcLocalDate(new Date());
  const [yearString, monthString, dayString] = today.split("-");
  const year = Number(yearString);
  const month = Number(monthString);
  const day = Number(dayString);
  const tomorrowDate = new Date(Date.UTC(year, month - 1, day + 1));
  const tomorrow = `${tomorrowDate.getUTCFullYear()}-${String(tomorrowDate.getUTCMonth() + 1).padStart(2, "0")}-${String(tomorrowDate.getUTCDate()).padStart(2, "0")}`;
  const laterDate = new Date(Date.UTC(year, month - 1, day + 2));
  const later = `${laterDate.getUTCFullYear()}-${String(laterDate.getUTCMonth() + 1).padStart(2, "0")}-${String(laterDate.getUTCDate()).padStart(2, "0")}`;

  async function insertCard(
    title: string,
    dueDateLocalDate: string,
    dueDateSlot: DueSlot | null,
    options: { assigned?: boolean; completed?: boolean; archived?: boolean; boardId?: string; listId?: string } = {},
  ) {
    const [card] = await db
      .insert(cards)
      .values({
        listId: options.listId ?? list!.id,
        boardId: options.boardId ?? board!.id,
        title,
        position: "1000.0000000000",
        createdById: user.id,
        dueDateLocalDate,
        dueDateSlot,
        dueDateTimezone: "UTC",
        completedAt: options.completed ? new Date() : null,
        archivedAt: options.archived ? new Date() : null,
      })
      .returning();
    assert.ok(card);
    if (options.assigned ?? true) await db.insert(cardAssignees).values({ cardId: card.id, userId: user.id });
    return card;
  }

  await insertCard("Today any time", today, "anyTime");
  await insertCard("Today morning", today, "morning");
  await insertCard("Tomorrow morning", tomorrow, "morning");
  await insertCard("Later", later, "morning");
  await insertCard("Unassigned", today, "morning", { assigned: false });
  await insertCard("Completed", today, "morning", { completed: true });
  await insertCard("Archived", today, "morning", { archived: true });

  const { accessToken: hostToken } = await signupOwner(app, { orgName: "Host Due Soon", email: "due-soon-host@example.com", displayName: "Host" });
  const hostWorkspaceResponse = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${hostToken}` },
    payload: { name: "Host Workspace" },
  });
  assert.equal(hostWorkspaceResponse.statusCode, 201);
  const hostWorkspace = hostWorkspaceResponse.json<WorkspaceResponse>();
  const [hostList] = await db.select().from(lists).where(eq(lists.workspaceId, hostWorkspace.id)).limit(1);
  assert.ok(hostList);
  const [guestBoard] = await db
    .insert(boards)
    .values({ workspaceId: hostWorkspace.id, name: "Guest Board", position: "1000.0000000000" })
    .returning();
  assert.ok(guestBoard);
  await db.insert(boardMembers).values({ boardId: guestBoard.id, userId: user.id, role: "editor" });
  await insertCard("Guest tomorrow afternoon", tomorrow, "afternoon", { boardId: guestBoard.id, listId: hostList!.id });

  const [inaccessibleBoard] = await db
    .insert(boards)
    .values({ workspaceId: hostWorkspace.id, name: "Hidden Board", position: "2000.0000000000" })
    .returning();
  assert.ok(inaccessibleBoard);
  await insertCard("Inaccessible", today, "morning", { boardId: inaccessibleBoard.id, listId: hostList!.id });

  const home = await app.inject({
    method: "GET",
    url: "/home/boards",
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(home.statusCode, 200);
  const body = home.json<{ dueSoon: { title: string; boardName: string; boardIcon: string | null; dueDateLocalDate: string; dueDateSlot: string | null }[] }>();

  assert.deepEqual(body.dueSoon.map((card) => card.title), [
    "Today morning",
    "Today any time",
    "Tomorrow morning",
    "Guest tomorrow afternoon",
  ]);
  assert.deepEqual(body.dueSoon.map((card) => card.boardName), [
    "Alpha Board",
    "Alpha Board",
    "Alpha Board",
    "Guest Board",
  ]);
  assert.deepEqual(body.dueSoon.map((card) => card.boardIcon), [
    "rocket",
    "rocket",
    "rocket",
    "layout-kanban",
  ]);
  assert.deepEqual(body.dueSoon.map((card) => [card.dueDateLocalDate, card.dueDateSlot]), [
    [today, "morning"],
    [today, "anyTime"],
    [tomorrow, "morning"],
    [tomorrow, "afternoon"],
  ]);
});

void test("GET /home/boards and /workspaces stay scoped to the active organisation for plain members", async () => {
  const app = await buildIntegrationServer();

  const owner = await signupOwner(app, { seed: "org-scope" });
  const createdWorkspace = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Delivery" } });
  assert.equal(createdWorkspace.statusCode, 201);
  const workspace = createdWorkspace.json<{ id: string }>();
  const [member] = await insertTestUsers(db, {
    clientId: owner.user.clientId,
    clientRole: "member",
    email: "org-scope-member@example.com",
    passwordHash: "hash",
    displayName: "Invited Member",
  }).returning();
  assert.ok(member);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: member.id, role: "member" });

  const workToken = app.jwt.sign({ sub: member.id, cid: owner.user.clientId, role: "member" as const });
  const workAuth = { authorization: `Bearer ${workToken}` };

  // The member creates their own organisation and a standalone board inside it, which also creates
  // a workspace_members row for them in that organisation's hidden board workspace.
  const createdOrg = await app.inject({ method: "POST", url: "/clients", headers: workAuth, payload: { name: "Member Private" } });
  assert.equal(createdOrg.statusCode, 200);
  const privateSession = createdOrg.json<{ accessToken: string; user: { clientId: string } }>();
  assert.notEqual(privateSession.user.clientId, owner.user.clientId);

  const createdStandalone = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${privateSession.accessToken}` },
    payload: { kind: "board", name: "My Private Board", initialBoard: { name: "My Private Board" } },
  });
  assert.equal(createdStandalone.statusCode, 201);
  const privateWorkspaceId = createdStandalone.json<{ id: string }>().id;

  // Back in the work organisation, the home directory and the workspace listing must contain only
  // the work organisation's workspaces — the private one belongs behind the organisation switcher.
  const home = await app.inject({ method: "GET", url: "/home/boards", headers: workAuth });
  assert.equal(home.statusCode, 200);
  const homeBody = home.json<{ groups: { workspace: { id: string } }[]; guestGroups?: { workspace: { id: string } }[] }>();
  const homeWorkspaceIds = homeBody.groups.map((group) => group.workspace.id);
  assert.ok(homeWorkspaceIds.includes(workspace.id));
  assert.equal(homeWorkspaceIds.includes(privateWorkspaceId), false);
  // A full membership in the other organisation must not resurface as a pseudo guest group either.
  assert.equal((homeBody.guestGroups ?? []).some((group) => group.workspace.id === privateWorkspaceId), false);

  const listed = await app.inject({ method: "GET", url: "/workspaces", headers: workAuth });
  assert.equal(listed.statusCode, 200);
  for (const row of listed.json<{ clientId: string }[]>()) assert.equal(row.clientId, owner.user.clientId);

  // A direct read of the foreign workspace still answers WRONG_ORG so deliberate deep links can
  // offer the organisation switch; the listing fix above is what stops the shell from tripping this
  // recovery automatically on every boot.
  const foreign = await app.inject({ method: "GET", url: `/workspaces/${privateWorkspaceId}`, headers: workAuth });
  assert.equal(foreign.statusCode, 409);
  assert.equal(foreign.json<{ code: string }>().code, "WRONG_ORG");
});

/**
 * Failure modes these cover. Each switch is only as good as its weakest surface, and E2E only
 * drives the web app, so the API is pinned here for the agents, CLI and SDK that call it directly:
 * - a disabled feature can still be written (a `blocks` relation, a start date, a gated trigger);
 * - its data still leaks through a read (blocked counts on the board, hidden relations, the start on
 *   card detail, the dependency map or schedule endpoints);
 * - completing a blocker still unblocks (and so notifies and automates) while dependencies are off;
 * - the organisation switch fails to override a workspace that is still on;
 * - the workspace in-progress switch leaves clocks running, or loses banked time on re-enable;
 * - re-enabling does not restore what was kept;
 * - Getting started still teaching dependencies or the Timeline where they are switched off, or the
 *   start-date step not ticking when a start is set.
 */
void test("workspace and organisation feature switches close every API surface and restore on re-enable", async () => {
  const app = await buildIntegrationServer();
  try {
    const owner = await signupOwner(app, { orgName: "Acme features", email: "owner-features@example.com", displayName: "Owner" });
    const created = await app.inject({ method: "POST", url: "/workspaces", headers: owner.auth, payload: { name: "Features" } });
    assert.equal(created.statusCode, 201, created.body);
    const workspaceId = created.json<{ id: string }>().id;
    const workspaceLists = await db.select().from(lists).where(eq(lists.workspaceId, workspaceId)).orderBy(asc(lists.position));
    const list = workspaceLists[0];
    const progressList = workspaceLists.find((entry) => entry.inProgress);
    assert.ok(list && progressList, "the default template has an In progress list");
    const [board] = await db.insert(boards).values({ workspaceId, name: "Plan", position: "1000.0000000000" }).returning();
    assert.ok(board);
    const insert = async (title: string, listId = list.id) => {
      const response = await app.inject({ method: "POST", url: `/boards/${board.id}/lists/${listId}/cards`, headers: owner.auth, payload: { title } });
      assert.equal(response.statusCode, 201, response.body);
      return response.json<{ id: string }>();
    };
    const patchWorkspace = async (payload: object) => {
      const response = await app.inject({ method: "PATCH", url: `/workspaces/${workspaceId}`, headers: owner.auth, payload });
      assert.equal(response.statusCode, 200, response.body);
    };
    const patchOrganisation = async (payload: object) => {
      const response = await app.inject({ method: "PATCH", url: "/clients/me", headers: owner.auth, payload });
      assert.equal(response.statusCode, 200, response.body);
    };
    const boardRead = async () => {
      const response = await app.inject({ method: "POST", url: `/boards/${board.id}/open`, headers: owner.auth });
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json<{ features: WorkspaceFeatures; cards: CompactCardSummary[] }>();
      return { features: body.features, cards: new Map(body.cards.map((card) => [card.id, expandCardSummary(card)])) };
    };
    // Getting started teaches only features some board the viewer can open has switched on.
    const gettingStarted = async () => {
      const response = await app.inject({ method: "GET", url: "/home/getting-started", headers: owner.auth });
      assert.equal(response.statusCode, 200, response.body);
      const body = response.json<HomeGettingStartedResponse>();
      return { steps: new Map(body.steps.map((step) => [step.key, step.done])), timelineBoardId: body.timelineBoardId };
    };
    const relations = async (cardId: string) =>
      (await app.inject({ method: "GET", url: `/cards/${cardId}/relations`, headers: owner.auth })).json<CardRelationsResponse>();

    const blocker = await insert("Blocker");
    const blocked = await insert("Blocked");
    const related = await insert("Related");
    const dated = await insert("Dated");
    const addRelation = (from: string, to: string, direction: string) =>
      app.inject({ method: "POST", url: `/cards/${from}/relations`, headers: owner.auth, payload: { targetCardId: to, direction } });
    assert.equal((await addRelation(blocker.id, blocked.id, "blocks")).statusCode, 201);
    assert.equal((await app.inject({ method: "PATCH", url: `/cards/${dated.id}`, headers: owner.auth, payload: { dueDateLocalDate: "2030-06-07", startDateLocalDate: "2030-06-03" } })).statusCode, 200);
    const started = await gettingStarted();
    assert.equal(started.steps.get("setStartDate"), true, "setting a start ticks the step");
    assert.equal(started.steps.get("viewTimeline"), false);
    assert.equal(started.steps.get("addDependency"), true);
    assert.equal(started.timelineBoardId, board.id);
    const before = await boardRead();
    assert.deepEqual(before.features, { dependencies: true, timeline: true, inProgress: true }, "everything is on by default");
    assert.equal(before.cards.get(blocked.id)?.blockedByCount, 1);

    // Dependencies off in the workspace.
    await patchWorkspace({ dependenciesEnabled: false });
    const noDependencies = await boardRead();
    assert.equal(noDependencies.features.dependencies, false);
    assert.equal(noDependencies.cards.get(blocked.id)?.blockedByCount, 0, "no card reports blockers");
    assert.deepEqual((await relations(blocked.id)).relations, [], "blocks rows are hidden");
    const blocksAttempt = await addRelation(related.id, blocked.id, "blocks");
    assert.equal(blocksAttempt.statusCode, 403);
    assert.equal(blocksAttempt.json<{ code: string }>().code, "DEPENDENCIES_DISABLED");
    assert.equal((await addRelation(related.id, blocked.id, "relates_to")).statusCode, 201, "plain links stay on");
    assert.deepEqual((await relations(blocked.id)).relations.map((relation) => relation.direction), ["relates_to"]);
    const graph = await app.inject({ method: "POST", url: "/cards/dependency-graph", headers: owner.auth, payload: { boardId: board.id } });
    assert.equal(graph.statusCode, 403);
    const crossScope = await app.inject({ method: "POST", url: "/cards/dependency-graph", headers: owner.auth, payload: { cardIds: [blocked.id] } });
    assert.equal(crossScope.statusCode, 200);
    assert.deepEqual(crossScope.json<DependencyGraphResponse>().cards, [], "a card-set scope leaves the workspace out");
    const warning = await app.inject({ method: "POST", url: "/cards/completion-warning", headers: owner.auth, payload: { cardIds: [blocked.id] } });
    assert.equal(warning.json<{ blockedCardCount: number }>().blockedCardCount, 0);
    const blockedTrigger = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/automations`, headers: owner.auth, payload: { name: "Unblocked", triggerType: "card_unblocked", actions: [] } });
    assert.equal(blockedTrigger.statusCode, 403, blockedTrigger.body);

    // Re-enabling restores the hidden relation and its count untouched.
    await patchWorkspace({ dependenciesEnabled: true });
    assert.equal((await boardRead()).cards.get(blocked.id)?.blockedByCount, 1);
    assert.deepEqual((await relations(blocked.id)).relations.map((relation) => relation.direction).sort(), ["blocked_by", "relates_to"]);

    // The organisation switch wins over a workspace that is still on.
    await patchOrganisation({ dependenciesEnabled: false });
    assert.equal((await boardRead()).features.dependencies, false);
    assert.equal((await gettingStarted()).steps.has("addDependency"), false, "the dependency step leaves with the feature");
    assert.equal((await addRelation(dated.id, blocked.id, "blocks")).statusCode, 403);
    await patchOrganisation({ dependenciesEnabled: true });

    // Timeline off: no start dates, no schedule.
    await patchWorkspace({ timelineEnabled: false });
    const noTimeline = await boardRead();
    assert.equal(noTimeline.features.timeline, false);
    assert.equal(noTimeline.cards.get(dated.id)?.startDateLocalDate, null, "the stored start is not reported");
    const detail = await app.inject({ method: "GET", url: `/cards/${dated.id}/detail`, headers: owner.auth });
    assert.equal(detail.json<WireCardDetail>().card.startDateLocalDate, null);
    const startAttempt = await app.inject({ method: "PATCH", url: `/cards/${dated.id}`, headers: owner.auth, payload: { startDateLocalDate: "2030-06-04" } });
    assert.equal(startAttempt.statusCode, 403);
    assert.equal(startAttempt.json<{ code: string }>().code, "TIMELINE_DISABLED");
    const createWithStart = await app.inject({ method: "POST", url: `/boards/${board.id}/lists/${list.id}/cards`, headers: owner.auth, payload: { title: "Planned", startDateLocalDate: "2030-06-03" } });
    assert.equal(createWithStart.statusCode, 403);
    assert.equal((await app.inject({ method: "PATCH", url: `/cards/${dated.id}`, headers: owner.auth, payload: { dueDateLocalDate: "2030-06-10" } })).statusCode, 200, "due dates are not part of the timeline");
    assert.equal((await app.inject({ method: "POST", url: "/cards/schedule", headers: owner.auth, payload: { boardId: board.id } })).statusCode, 403);
    assert.equal((await app.inject({ method: "POST", url: "/cards/schedule", headers: owner.auth, payload: { workspaceId } })).statusCode, 403);
    const startTrigger = await app.inject({ method: "POST", url: `/workspaces/${workspaceId}/automations`, headers: owner.auth, payload: { name: "Start", triggerType: "start_date_arrives", actions: [] } });
    assert.equal(startTrigger.statusCode, 403, startTrigger.body);
    const withoutTimeline = await gettingStarted();
    assert.equal(withoutTimeline.steps.has("setStartDate"), false);
    assert.equal(withoutTimeline.steps.has("viewTimeline"), false);
    assert.equal(withoutTimeline.timelineBoardId, null);
    await patchWorkspace({ timelineEnabled: true });
    assert.equal((await boardRead()).cards.get(dated.id)?.startDateLocalDate, "2030-06-03", "the kept start returns");
    assert.equal((await gettingStarted()).steps.get("setStartDate"), true);
    assert.equal((await app.inject({ method: "POST", url: "/cards/schedule", headers: owner.auth, payload: { boardId: board.id } })).statusCode, 200);

    // In progress off in the workspace banks the running clock; back on starts a fresh stint.
    const working = await insert("Working", progressList.id);
    const [running] = await db.select().from(cards).where(eq(cards.id, working.id));
    assert.ok(running?.inProgressSince, "a card in an In progress list is tracked");
    await patchWorkspace({ inProgressEnabled: false });
    const [paused] = await db.select().from(cards).where(eq(cards.id, working.id));
    assert.equal(paused?.inProgressSince, null, "the clock stops");
    assert.equal((await boardRead()).features.inProgress, false);
    const correction = await app.inject({ method: "PUT", url: `/cards/${working.id}/in-progress-time`, headers: owner.auth, payload: { seconds: 60 } });
    assert.equal(correction.statusCode, 403);
    assert.equal(correction.json<{ code: string }>().code, "IN_PROGRESS_DISABLED");
    await patchWorkspace({ inProgressEnabled: true });
    const [resumed] = await db.select().from(cards).where(eq(cards.id, working.id));
    assert.ok(resumed?.inProgressSince, "tracking resumes");
  } finally {
    await app.close();
  }
});

// Onboarding sends a template's example cards so a new board is not empty. They are the template's
// work, not the person's: they must not tick the meaningful-work milestone (three real cards), and,
// being written inside the creation transaction, they reach nobody as notifications, automation runs
// or per-card realtime events.

const template = (id: WorkspaceTemplateId) => WORKSPACE_TEMPLATES.find((candidate) => candidate.id === id)!;

async function assertSeededAsTemplateContent(workspaceId: string, boardId: string, expectedTitles: string[]) {
  const seeded = await db.select().from(cards).where(eq(cards.boardId, boardId));
  assert.deepEqual(seeded.map((card) => card.title).sort(), [...expectedTitles].sort());

  const created = await db.select().from(activityEvents).where(and(
    eq(activityEvents.workspaceId, workspaceId),
    eq(activityEvents.entityType, "card"),
    eq(activityEvents.action, "created"),
  ));
  assert.equal(created.length, expectedTitles.length);
  for (const row of created) {
    assert.equal((row.payload as { seededFromWorkspaceTemplate?: boolean }).seededFromWorkspaceTemplate, true);
  }

  // More example cards than the meaningful-work threshold, and the milestone still has not started.
  assert.ok(expectedTitles.length >= 3);
  const [milestones] = await db.select().from(workspaceAnalyticsMilestones)
    .where(eq(workspaceAnalyticsMilestones.workspaceId, workspaceId));
  assert.ok(milestones, "creating the board evaluates the milestones");
  assert.equal(milestones.meaningfulWorkCreatedAt, null);

  const cardIds = seeded.map((card) => card.id);
  assert.equal(await db.$count(automationRuns, inArray(automationRuns.cardId, cardIds)), 0);
  assert.equal(await db.$count(notifications, inArray(notifications.cardId, cardIds)), 0);
  assert.equal(await db.$count(eventOutbox, and(eq(eventOutbox.boardId, boardId), eq(eventOutbox.eventType, "card:created"))), 0);
  return seeded;
}

void test("a standalone board from a template starts with its example cards, flagged as template content", async () => {
  const app = await buildIntegrationServer();
  const { auth } = await signupOwner(app, { orgName: "Solo Org", email: "template-seed-solo@example.com" });
  const development = template("development-team");

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: standaloneBoardCreatePayload("Engineering board", development),
  });
  assert.equal(created.statusCode, 201, created.body);
  const result = created.json<{ id: string; initialBoard: { id: string } }>();

  const seeded = await assertSeededAsTemplateContent(result.id, result.initialBoard.id, development.cards!.map((card) => card.title));
  const bug = seeded.find((card) => card.title === "Fix the login error on Safari")!;
  // Seeded cards skip the list entry rule, so the template gives the bug card the label it would add.
  assert.equal(await db.$count(cardLabelAssignments, eq(cardLabelAssignments.cardId, bug.id)), 1);
});
