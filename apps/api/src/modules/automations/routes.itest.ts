import "../../test/setup.integration.js";
import { activityEvents, automationActions, automationDueDateRuns, automations, cardLabels, cards } from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, pool } from "../../db.js";
import { runDueDateAutomationSweep, runListEntryAutomations } from "../../lib/automations.js";
import { addWorkspaceMember, loadAutomationRunStats, setupWorkspace } from "../../test/automations-fixtures.js";

void test("automation list is admin-only", async () => {
  const f = await setupWorkspace("owner-automation-list-access@example.com");
  const member = await addWorkspaceMember(f, "automation-list-member@example.com", "Automation Member");
  const [automation] = await db
    .insert(automations)
    .values({ workspaceId: f.workspace.id, enabled: false, position: "1000.0000000000", triggerType: "due_date_arrives" })
    .returning();
  assert.ok(automation);

  const ownerList = await f.app.inject({
    method: "GET",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
  });
  assert.equal(ownerList.statusCode, 200);

  const memberList = await f.app.inject({
    method: "GET",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: member.auth,
  });
  assert.equal(memberList.statusCode, 403);

  const memberExecutions = await f.app.inject({
    method: "GET",
    url: `/automations/${automation.id}/executions`,
    headers: member.auth,
  });
  assert.equal(memberExecutions.statusCode, 403);
});

void test("moving an automation records the committed position in activity", async () => {
  const f = await setupWorkspace("owner-automation-admin-move@example.com");
  const [moved, anchor] = await db
    .insert(automations)
    .values([
      { workspaceId: f.workspace.id, position: "1000.0000000000", triggerType: "due_date_arrives" },
      { workspaceId: f.workspace.id, position: "2000.0000000000", triggerType: "due_date_arrives" },
    ])
    .returning();
  assert.ok(moved);
  assert.ok(anchor);

  const response = await f.app.inject({
    method: "POST",
    url: `/automations/${moved.id}/move`,
    headers: f.auth,
    payload: { afterAutomationId: anchor.id },
  });
  assert.equal(response.statusCode, 200);
  const { position } = response.json<{ position: string }>();

  const [activity] = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.workspaceId, f.workspace.id), eq(activityEvents.action, "moved")))
    .limit(1);
  assert.ok(activity);
  assert.equal(activity.entityType, "workspace");
  assert.equal(activity.entityId, f.workspace.id);
  assert.deepEqual(activity.payload, {
    automationId: moved.id,
    prevPosition: "1000.0000000000",
    position,
  });
});

void test("automation run stats count one effectful run per matched automation evaluation", async () => {
  const f = await setupWorkspace("owner-automation-stats-effectful@example.com");
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: f.workspace.id, name: "Escalated", position: "1000.0000000000" })
    .returning();
  assert.ok(label);
  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Stats effectful", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  const [automation] = await db
    .insert(automations)
    .values({ workspaceId: f.workspace.id, enabled: true, position: "1000.0000000000", triggerType: "card_enters_list", triggerListId: f.list.id })
    .returning();
  assert.ok(automation);
  await db.insert(automationActions).values([
    {
      automationId: automation.id,
      type: "add_labels",
      position: "1000.0000000000",
      config: { labelIds: [label.id] },
    },
    {
      automationId: automation.id,
      type: "set_completion",
      position: "2000.0000000000",
      config: { completed: true },
    },
  ]);

  const result = await runListEntryAutomations(db, {
    cardId: card.id,
    listId: f.list.id,
    boardId: f.board.id,
    workspaceId: f.workspace.id,
    clientId: f.user.clientId,
    trigger: "create",
  });

  assert.equal(result.effects.length, 2);
  const stats = await loadAutomationRunStats(automation.id);
  assert.ok(stats);
  assert.equal(stats.runCount, 1);
  assert.equal(stats.effectfulRunCount, 1);
  assert.equal(stats.noopRunCount, 0);
  assert.equal(stats.failedRunCount, 0);
  assert.ok(stats.lastRunAt);
  assert.ok(stats.lastEffectfulRunAt);
  assert.equal(stats.lastNoopRunAt, null);
  assert.equal(stats.lastFailedRunAt, null);
});

void test("automation patch atomically replaces trigger settings and actions", async () => {
  const f = await setupWorkspace("owner-automation-atomic-patch@example.com");
  const amelia = await addWorkspaceMember(f, "amelia-review@example.com", "Amelia Hart");
  const created = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: false,
      triggerType: "due_date_arrives",
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(created.statusCode, 201);
  const automationId = created.json<{ id: string }>().id;

  const patched = await f.app.inject({
    method: "PATCH",
    url: `/automations/${automationId}`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: false,
      applyOnMove: true,
      actions: [
        { type: "add_assignees", config: { userIds: [amelia.user.id] } },
        { type: "set_due_date", config: { offsetDays: 2, slot: "endOfWorkDay" } },
      ],
    },
  });
  assert.equal(patched.statusCode, 200);
  const updated = patched.json<{
    enabled: boolean;
    triggerType: string;
    triggerListId: string | null;
    actions: Array<{ type: string; config: unknown }>;
  }>();
  assert.equal(updated.enabled, true);
  assert.equal(updated.triggerType, "card_enters_list");
  assert.equal(updated.triggerListId, f.list.id);
  assert.deepEqual(updated.actions.map(({ type, config }) => ({ type, config })), [
    { type: "add_assignees", config: { userIds: [amelia.user.id] } },
    { type: "set_due_date", config: { offsetDays: 2, slot: "endOfWorkDay" } },
  ]);

  const cleared = await f.app.inject({
    method: "PATCH",
    url: `/automations/${automationId}`,
    headers: f.auth,
    payload: { actions: [] },
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json<{ enabled: boolean; actions: unknown[] }>().enabled, false);
  assert.deepEqual(cleared.json<{ enabled: boolean; actions: unknown[] }>().actions, []);
});

void test("due date automation run stats do not increment when the due-date guard skips", async () => {
  const f = await setupWorkspace("owner-automation-stats-due-date@example.com");
  const [automation] = await db
    .insert(automations)
    .values({
      workspaceId: f.workspace.id,
      enabled: true,
      position: "1000.0000000000",
      triggerType: "due_date_arrives",
    })
    .returning();
  assert.ok(automation);
  await db.insert(automationActions).values({
    automationId: automation.id,
    type: "set_due_date",
    position: "1000.0000000000",
    config: { offsetDays: 1, slot: "anyTime" },
  });
  const [card] = await db
    .insert(cards)
    .values({
      boardId: f.board.id,
      listId: f.list.id,
      title: "Stats due date",
      position: "1000.0000000000",
      createdById: f.user.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
      dueDateTimezone: "UTC",
    })
    .returning();
  assert.ok(card);

  const firstRunCount = await runDueDateAutomationSweep(undefined, new Date("2026-05-21T12:00:00.000Z"));
  assert.equal(firstRunCount, 1);
  const afterFirst = await loadAutomationRunStats(automation.id);
  assert.ok(afterFirst);
  assert.equal(afterFirst.runCount, 1);
  assert.equal(afterFirst.effectfulRunCount, 1);

  const secondRunCount = await runDueDateAutomationSweep(undefined, new Date("2026-05-21T12:00:00.000Z"));
  assert.equal(secondRunCount, 0);
  const afterSecond = await loadAutomationRunStats(automation.id);
  assert.ok(afterSecond);
  assert.equal(afterSecond.runCount, 1);
  assert.equal(afterSecond.effectfulRunCount, 1);
  const runs = await db.select().from(automationDueDateRuns).where(eq(automationDueDateRuns.automationId, automation.id));
  assert.equal(runs.length, 1);
});

void test("automation routes validate label-set trigger targets", async () => {
  const f = await setupWorkspace("owner-automation-label-trigger-validation@example.com");
  const other = await setupWorkspace("owner-automation-label-trigger-other@example.com");
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: f.workspace.id, name: "Urgent", position: "1000.0000000000" })
    .returning();
  const [otherLabel] = await db
    .insert(cardLabels)
    .values({ workspaceId: other.workspace.id, name: "Other", position: "1000.0000000000" })
    .returning();
  const [deletedLabel] = await db
    .insert(cardLabels)
    .values({ workspaceId: f.workspace.id, name: "Deleted", position: "2000.0000000000" })
    .returning();
  assert.ok(label);
  assert.ok(otherLabel);
  assert.ok(deletedLabel);
  await db.delete(cardLabels).where(eq(cardLabels.id, deletedLabel.id));

  const missing = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      triggerType: "card_label_set",
      actions: [],
    },
  });
  assert.equal(missing.statusCode, 400);

  for (const triggerLabelId of [otherLabel.id, deletedLabel.id]) {
    const invalid = await f.app.inject({
      method: "POST",
      url: `/workspaces/${f.workspace.id}/automations`,
      headers: f.auth,
      payload: {
        triggerType: "card_label_set",
        triggerLabelId,
        actions: [],
      },
    });
    assert.equal(invalid.statusCode, 400);
  }

  const created = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: false,
      triggerType: "card_label_set",
      triggerLabelId: label.id,
      actions: [],
    },
  });
  assert.equal(created.statusCode, 201);

  const rejectCleared = await f.app.inject({
    method: "PATCH",
    url: `/automations/${created.json<{ id: string }>().id}`,
    headers: f.auth,
    payload: { triggerLabelId: null },
  });
  assert.equal(rejectCleared.statusCode, 400);
});

void test("automation routes prevent enabled automations without actions", async () => {
  const f = await setupWorkspace("owner-automation-empty-actions-validation@example.com");

  const createEnabledEmpty = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [],
    },
  });
  assert.equal(createEnabledEmpty.statusCode, 400);

  const createDefaultDisabled = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(createDefaultDisabled.statusCode, 201);
  assert.equal(createDefaultDisabled.json<{ enabled: boolean }>().enabled, false);

  const createDisabledEmpty = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: false,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [],
    },
  });
  assert.equal(createDisabledEmpty.statusCode, 201);
  const automationId = createDisabledEmpty.json<{ id: string }>().id;
  const emptyActions = await db.select({ id: automationActions.id }).from(automationActions).where(eq(automationActions.automationId, automationId));
  assert.equal(emptyActions.length, 0);

  const enableEmpty = await f.app.inject({
    method: "PATCH",
    url: `/automations/${automationId}`,
    headers: f.auth,
    payload: { enabled: true },
  });
  assert.equal(enableEmpty.statusCode, 400);

  const addAction = await f.app.inject({
    method: "PUT",
    url: `/automations/${automationId}/actions`,
    headers: f.auth,
    payload: { actions: [{ type: "set_completion", config: { completed: true } }] },
  });
  assert.equal(addAction.statusCode, 200);

  const enableWithAction = await f.app.inject({
    method: "PATCH",
    url: `/automations/${automationId}`,
    headers: f.auth,
    payload: { enabled: true },
  });
  assert.equal(enableWithAction.statusCode, 200);
  assert.equal(enableWithAction.json<{ enabled: boolean }>().enabled, true);

  const clearActions = await f.app.inject({
    method: "PUT",
    url: `/automations/${automationId}/actions`,
    headers: f.auth,
    payload: { actions: [] },
  });
  assert.equal(clearActions.statusCode, 200);
  assert.equal(clearActions.json<{ enabled: boolean; actions: unknown[] }>().enabled, false);
  assert.equal(clearActions.json<{ enabled: boolean; actions: unknown[] }>().actions.length, 0);
});

void test("concurrent enable and action clear cannot leave an enabled automation without actions", async () => {
  const f = await setupWorkspace("owner-automation-enable-clear-race@example.com");
  const created = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: false,
      triggerType: "due_date_arrives",
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(created.statusCode, 201);
  const automationId = created.json<{ id: string }>().id;

  async function blockedRequestCount() {
    const result = await pool.query<{ count: number }>(`
      select count(*)::int as count
      from pg_stat_activity
      where datname = current_database()
        and pid <> pg_backend_pid()
        and wait_event_type = 'Lock'
    `);
    return result.rows[0]?.count ?? 0;
  }

  async function waitForBlockedRequests(count: number) {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (await blockedRequestCount() >= count) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  }

  const lock = await pool.connect();
  let clearRequest: Promise<{ statusCode: number }> | undefined;
  let enableRequest: Promise<{ statusCode: number }> | undefined;
  let clearBlocked: boolean | undefined;
  let bothBlocked: boolean | undefined;
  try {
    await lock.query("begin");
    await lock.query(`select id from "automation" where id = $1 for update`, [automationId]);

    clearRequest = f.app.inject({
      method: "PUT",
      url: `/automations/${automationId}/actions`,
      headers: f.auth,
      payload: { actions: [] },
    });
    clearBlocked = await waitForBlockedRequests(1);

    enableRequest = f.app.inject({
      method: "PATCH",
      url: `/automations/${automationId}`,
      headers: f.auth,
      payload: { enabled: true },
    });
    bothBlocked = await waitForBlockedRequests(2);
  } finally {
    await lock.query("rollback");
    lock.release();
  }

  assert.equal(clearBlocked, true);
  assert.equal(bothBlocked, true);
  const [cleared, enabled] = await Promise.all([clearRequest!, enableRequest!]);
  assert.equal(cleared.statusCode, 200);
  assert.equal(enabled.statusCode, 400);

  const [automation] = await db.select().from(automations).where(eq(automations.id, automationId)).limit(1);
  assert.ok(automation);
  assert.equal(automation.enabled, false);
  assert.equal(await db.$count(automationActions, eq(automationActions.automationId, automationId)), 0);
});

void test("automation routes place newly created automations at the top", async () => {
  const f = await setupWorkspace("owner-automation-create-top@example.com");

  const first = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(first.statusCode, 201);

  const second = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [{ type: "clear_due_date", config: {} }],
    },
  });
  assert.equal(second.statusCode, 201);

  const automationsList = await f.app.inject({
    method: "GET",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
  });
  assert.equal(automationsList.statusCode, 200);
  assert.deepEqual(
    automationsList.json<Array<{ id: string }>>().map((automation) => automation.id),
    [second.json<{ id: string }>().id, first.json<{ id: string }>().id],
  );
});

void test("automation routes reject invalid action targets", async () => {
  const f = await setupWorkspace("owner-automation-target-validation@example.com");
  const missingId = "00000000-0000-4000-8000-000000000001";

  for (const action of [
    { type: "move_to_list", config: { listId: missingId } },
    { type: "add_labels", config: { labelIds: [missingId] } },
    { type: "add_assignees", config: { userIds: [missingId] } },
    { type: "add_labels", config: { labelIds: [] } },
    { type: "add_assignees", config: { userIds: [] } },
  ]) {
    const res = await f.app.inject({
      method: "POST",
      url: `/workspaces/${f.workspace.id}/automations`,
      headers: f.auth,
      payload: {
        name: `Invalid ${action.type}`,
        triggerType: "card_enters_list",
        triggerListId: f.list.id,
        actions: [action],
      },
    });
    assert.equal(res.statusCode, 400);
  }
});
