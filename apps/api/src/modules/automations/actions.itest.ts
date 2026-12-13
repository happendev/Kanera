import "../../test/setup.integration.js";
import { activityEvents, automationActions, automations, cardChecklists, cardChecklistTemplateApplications, cards, cardCustomFieldValues, cardReminders, comments, customFieldOptions, eventOutbox, lists, customFields, webhookDeliveries, webhookEndpoints, workspaceMembers, type AutomationActionConfig } from "@kanera/shared/schema";
import { and, asc, eq, ne } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db, pool } from "../../db.js";
import { emitAutomationEffects, runListEntryAutomations } from "../../lib/automations.js";
import { enqueueWebhookDeliveriesForOutboxEvent } from "../../lib/webhooks.js";
import { addWorkspaceMember, loadAutomationRunStats, setupWorkspace } from "../../test/automations-fixtures.js";

function currentUtcDate(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
}

void test("set custom field automation preserves existing text values", async () => {
  const f = await setupWorkspace("owner-automation-populate-preserve-existing@example.com");
  const [field] = await db
    .insert(customFields)
    .values({ workspaceId: f.workspace.id, name: "Billing Month", icon: "calendar", type: "text", position: "1000.0000000000" })
    .returning();
  assert.ok(field);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: false,
      applyOnMove: true,
      actions: [{ type: "populate_custom_field", config: { fieldId: field.id, onlyIfEmpty: true, value: { kind: "text_current_date", format: "month" } } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [otherList] = await db.select().from(lists).where(and(eq(lists.workspaceId, f.workspace.id), ne(lists.id, f.list.id))).limit(1);
  assert.ok(otherList);
  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: otherList.id, title: "Manual month", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  await db.insert(cardCustomFieldValues).values({ cardId: card.id, fieldId: field.id, valueText: "manual" });

  const moved = await f.app.inject({
    method: "POST",
    url: `/cards/${card.id}/move`,
    headers: f.auth,
    payload: { listId: f.list.id, afterCardId: null },
  });
  assert.equal(moved.statusCode, 200);

  const [value] = await db
    .select()
    .from(cardCustomFieldValues)
    .where(and(eq(cardCustomFieldValues.cardId, card.id), eq(cardCustomFieldValues.fieldId, field.id)))
    .limit(1);
  assert.equal(value?.valueText, "manual");
});

void test("list-entry automation sets date, checkbox, select, and user custom fields", async () => {
  const f = await setupWorkspace("owner-automation-set-typed-fields@example.com");
  const [dateField, checkboxField, selectField, userField] = await db
    .insert(customFields)
    .values([
      { workspaceId: f.workspace.id, name: "Billing Date", icon: "calendar", type: "date", position: "1000.0000000000" },
      { workspaceId: f.workspace.id, name: "Billable", icon: "checkbox", type: "checkbox", position: "2000.0000000000" },
      { workspaceId: f.workspace.id, name: "Status", icon: "selector", type: "select", position: "3000.0000000000" },
      { workspaceId: f.workspace.id, name: "Reviewer", icon: "user", type: "user", position: "4000.0000000000" },
    ])
    .returning();
  assert.ok(dateField);
  assert.ok(checkboxField);
  assert.ok(selectField);
  assert.ok(userField);
  const [doneOption] = await db
    .insert(customFieldOptions)
    .values({ fieldId: selectField.id, label: "Done", position: "1000.0000000000" })
    .returning();
  assert.ok(doneOption);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [
        { type: "populate_custom_field", config: { fieldId: dateField.id, onlyIfEmpty: true, value: { kind: "date", source: "current" } } },
        { type: "populate_custom_field", config: { fieldId: checkboxField.id, onlyIfEmpty: true, value: { kind: "checkbox", checked: false } } },
        { type: "populate_custom_field", config: { fieldId: selectField.id, onlyIfEmpty: true, value: { kind: "select", optionIds: [doneOption.id] } } },
        { type: "populate_custom_field", config: { fieldId: userField.id, onlyIfEmpty: true, value: { kind: "user", userIds: [f.user.id] } } },
      ],
    },
  });
  assert.equal(automation.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Typed field card" },
  });
  assert.equal(created.statusCode, 201);
  const card = created.json<{ id: string }>();
  const values = await db.select().from(cardCustomFieldValues).where(eq(cardCustomFieldValues.cardId, card.id));
  const byField = new Map(values.map((value) => [value.fieldId, value]));
  assert.equal(byField.get(dateField.id)?.valueDate, currentUtcDate());
  assert.equal(byField.get(checkboxField.id)?.valueCheckbox, false);
  assert.deepEqual(byField.get(selectField.id)?.valueOptionIds, [doneOption.id]);
  assert.deepEqual(byField.get(userField.id)?.valueUserIds, [f.user.id]);
});

void test("set custom field automation can overwrite existing values", async () => {
  const f = await setupWorkspace("owner-automation-set-field-overwrite@example.com");
  const [field] = await db
    .insert(customFields)
    .values({ workspaceId: f.workspace.id, name: "Billing Status", icon: "forms", type: "text", position: "1000.0000000000" })
    .returning();
  assert.ok(field);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: false,
      applyOnMove: true,
      actions: [{ type: "populate_custom_field", config: { fieldId: field.id, onlyIfEmpty: false, value: { kind: "text", text: "Automation" } } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [otherList] = await db.select().from(lists).where(and(eq(lists.workspaceId, f.workspace.id), ne(lists.id, f.list.id))).limit(1);
  assert.ok(otherList);
  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: otherList.id, title: "Overwrite me", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  await db.insert(cardCustomFieldValues).values({ cardId: card.id, fieldId: field.id, valueText: "Manual" });

  const moved = await f.app.inject({
    method: "POST",
    url: `/cards/${card.id}/move`,
    headers: f.auth,
    payload: { listId: f.list.id, afterCardId: null },
  });
  assert.equal(moved.statusCode, 200);

  const [value] = await db
    .select()
    .from(cardCustomFieldValues)
    .where(and(eq(cardCustomFieldValues.cardId, card.id), eq(cardCustomFieldValues.fieldId, field.id)))
    .limit(1);
  assert.equal(value?.valueText, "Automation");
});

void test("set custom field automation drops options archived after the action was saved", async () => {
  const f = await setupWorkspace("owner-automation-set-field-archived-option@example.com");
  const [field] = await db
    .insert(customFields)
    .values({ workspaceId: f.workspace.id, name: "Status", icon: "selector", type: "select", allowMultiple: true, position: "1000.0000000000" })
    .returning();
  assert.ok(field);
  const [keepOption, archivedOption] = await db
    .insert(customFieldOptions)
    .values([
      { fieldId: field.id, label: "Keep", position: "1000.0000000000" },
      { fieldId: field.id, label: "Gone", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(keepOption);
  assert.ok(archivedOption);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [{ type: "populate_custom_field", config: { fieldId: field.id, onlyIfEmpty: true, value: { kind: "select", optionIds: [keepOption.id, archivedOption.id] } } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  // Archiving the option after the automation is saved must not leave a dangling id on the card.
  await db.update(customFieldOptions).set({ archivedAt: new Date() }).where(eq(customFieldOptions.id, archivedOption.id));

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Filtered options card" },
  });
  assert.equal(created.statusCode, 201);
  const card = created.json<{ id: string }>();

  const [value] = await db
    .select()
    .from(cardCustomFieldValues)
    .where(and(eq(cardCustomFieldValues.cardId, card.id), eq(cardCustomFieldValues.fieldId, field.id)))
    .limit(1);
  assert.deepEqual(value?.valueOptionIds, [keepOption.id]);
});

void test("set custom field automation drops users removed from the workspace after the action was saved", async () => {
  const f = await setupWorkspace("owner-automation-set-field-removed-user@example.com");
  const second = await addWorkspaceMember(f, "second-set-field-user@example.com", "Second");
  const [field] = await db
    .insert(customFields)
    .values({ workspaceId: f.workspace.id, name: "Reviewers", icon: "user", type: "user", allowMultiple: true, position: "1000.0000000000" })
    .returning();
  assert.ok(field);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [{ type: "populate_custom_field", config: { fieldId: field.id, onlyIfEmpty: true, value: { kind: "user", userIds: [f.user.id, second.user.id] } } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  // Removing a member after the automation is saved must not leave a non-member id on the card.
  await db.delete(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, f.workspace.id), eq(workspaceMembers.userId, second.user.id)));

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Reviewer card" },
  });
  assert.equal(created.statusCode, 201);
  const card = created.json<{ id: string }>();

  const [value] = await db
    .select()
    .from(cardCustomFieldValues)
    .where(and(eq(cardCustomFieldValues.cardId, card.id), eq(cardCustomFieldValues.fieldId, field.id)))
    .limit(1);
  assert.deepEqual(value?.valueUserIds, [f.user.id]);
});

void test("a malformed persisted field target still rolls back ordered actions when its value is missing", async () => {
  const fixture = await setupWorkspace("owner-automation-malformed-field@example.com");
  const [card] = await db.insert(cards).values({
    boardId: fixture.board.id, listId: fixture.list.id, title: "Atomic legacy action", position: "1000.0000000000", createdById: fixture.user.id,
  }).returning();
  const [automation] = await db.insert(automations).values({
    workspaceId: fixture.workspace.id, enabled: true, position: "1000.0000000000", triggerType: "card_enters_list", triggerListId: fixture.list.id,
  }).returning();
  assert.ok(card);
  assert.ok(automation);
  await db.insert(automationActions).values([
    { automationId: automation.id, type: "set_completion", config: { completed: true }, position: "1000.0000000000" },
    {
      automationId: automation.id,
      type: "populate_custom_field",
      config: { fieldId: "not-a-uuid", value: null } as unknown as AutomationActionConfig,
      position: "2000.0000000000",
    },
    { automationId: automation.id, type: "post_comment", config: { template: "Must not run" }, position: "3000.0000000000" },
  ]);

  await assert.rejects(db.transaction((tx) => runListEntryAutomations(tx, {
    cardId: card.id, listId: fixture.list.id, boardId: fixture.board.id, workspaceId: fixture.workspace.id, clientId: fixture.user.clientId, trigger: "create",
  })), (error: unknown) => {
    const failure = error as { cause?: { code?: string } };
    assert.equal(failure.cause?.code, "22P02");
    return true;
  });
  const [unchanged] = await db.select().from(cards).where(eq(cards.id, card.id));
  assert.equal(unchanged?.completedAt, null);
  assert.deepEqual(await db.select().from(comments).where(eq(comments.cardId, card.id)), []);
  assert.deepEqual(await db.select().from(activityEvents).where(eq(activityEvents.entityId, card.id)), []);
  const stats = await loadAutomationRunStats(automation.id);
  assert.equal(stats?.failedRunCount, 1);
});

void test("set custom field automation no-ops after the target field is deleted", async () => {
  const f = await setupWorkspace("owner-automation-set-field-deleted@example.com");
  const [field] = await db
    .insert(customFields)
    .values({ workspaceId: f.workspace.id, name: "Billing Status", icon: "forms", type: "text", position: "1000.0000000000" })
    .returning();
  assert.ok(field);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      actions: [{ type: "populate_custom_field", config: { fieldId: field.id, onlyIfEmpty: true, value: { kind: "text", text: "Ready" } } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  // Custom fields are hard-deleted (DELETE /custom-fields/:id) and the jsonb action config
  // is not cleaned up, so the action must silently no-op rather than fail the trigger.
  const deleted = await f.app.inject({ method: "DELETE", url: `/custom-fields/${field.id}`, headers: f.auth });
  assert.equal(deleted.statusCode, 204);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Card after field delete" },
  });
  assert.equal(created.statusCode, 201);
  const card = created.json<{ id: string }>();

  const values = await db
    .select()
    .from(cardCustomFieldValues)
    .where(eq(cardCustomFieldValues.cardId, card.id));
  assert.equal(values.length, 0);
});

void test("list-entry automation applies selected checklist templates once", async () => {
  const f = await setupWorkspace("owner-automation-apply-checklists@example.com");
  const templateA = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/checklist-templates`,
    headers: f.auth,
    payload: { title: "Definition of Done", items: ["Test", "Ship"] },
  });
  assert.equal(templateA.statusCode, 201);
  const templateB = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/checklist-templates`,
    headers: f.auth,
    payload: { title: "Release", items: ["Notes"] },
  });
  assert.equal(templateB.statusCode, 201);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: true,
      actions: [{
        type: "apply_checklists",
        config: { templateIds: [templateA.json<{ id: string }>().id, templateB.json<{ id: string }>().id] },
      }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Card" },
  });
  assert.equal(created.statusCode, 201);
  const card = created.json<{ id: string }>();
  let checklists = await db.select().from(cardChecklists).where(eq(cardChecklists.cardId, card.id)).orderBy(asc(cardChecklists.position));
  assert.deepEqual(checklists.map((checklist) => checklist.title), ["Definition of Done", "Release"]);
  let ledger = await db.select().from(cardChecklistTemplateApplications).where(eq(cardChecklistTemplateApplications.cardId, card.id));
  assert.equal(ledger.length, 2);

  const [otherList] = await db.select().from(lists).where(and(eq(lists.workspaceId, f.workspace.id), ne(lists.id, f.list.id))).limit(1);
  assert.ok(otherList);
  const moveAway = await f.app.inject({
    method: "POST",
    url: `/cards/${card.id}/move`,
    headers: f.auth,
    payload: { listId: otherList.id, afterCardId: null },
  });
  assert.equal(moveAway.statusCode, 200);
  const moveBack = await f.app.inject({
    method: "POST",
    url: `/cards/${card.id}/move`,
    headers: f.auth,
    payload: { listId: f.list.id, afterCardId: null },
  });
  assert.equal(moveBack.statusCode, 200);
  checklists = await db.select().from(cardChecklists).where(eq(cardChecklists.cardId, card.id));
  assert.equal(checklists.length, 2);
  ledger = await db.select().from(cardChecklistTemplateApplications).where(eq(cardChecklistTemplateApplications.cardId, card.id));
  assert.equal(ledger.length, 2);

  const activity = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), eq(activityEvents.action, "checklist:created")));
  assert.equal(activity.length, 2);
  assert.equal(activity.every((event) => Boolean((event.payload as { automationActionId?: string }).automationActionId)), true);
});

void test("move-to-list automation can place entering cards at the top of the list", async () => {
  const f = await setupWorkspace("owner-automation-move-top@example.com");

  const existing = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Already here" },
  });
  assert.equal(existing.statusCode, 201);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: true,
      actions: [{ type: "move_to_list", config: { listId: f.list.id, placement: "top" } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Pinned" },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json<{ listId: string }>().listId, f.list.id);

  const [existingCard] = await db.select().from(cards).where(eq(cards.id, existing.json<{ id: string }>().id)).limit(1);
  const [createdCard] = await db.select().from(cards).where(eq(cards.id, created.json<{ id: string }>().id)).limit(1);
  assert.ok(existingCard);
  assert.ok(createdCard);
  assert.ok(Number(createdCard.position) < Number(existingCard.position));
});

void test("move-to-list automation locks the destination list while computing its position", async () => {
  const f = await setupWorkspace("owner-automation-move-lock@example.com");
  const [triggerList, targetList] = await db
    .insert(lists)
    .values([
      { workspaceId: f.workspace.id, name: "Trigger", position: "2000.0000000000" },
      { workspaceId: f.workspace.id, name: "Target", position: "3000.0000000000" },
    ])
    .returning();
  assert.ok(triggerList);
  assert.ok(targetList);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: triggerList.id,
      applyOnCreate: false,
      applyOnMove: true,
      actions: [{ type: "move_to_list", config: { listId: targetList.id, placement: "bottom" } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: triggerList.id, title: "Lock target", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);

  let releaseTransaction!: () => void;
  const holdTransaction = new Promise<void>((resolve) => { releaseTransaction = resolve; });
  let destinationLocked!: () => void;
  let destinationLockFailed!: (error: unknown) => void;
  const lockAcquired = new Promise<void>((resolve, reject) => {
    destinationLocked = resolve;
    destinationLockFailed = reject;
  });
  const automationTransaction = db.transaction(async (tx) => {
    const result = await runListEntryAutomations(tx, {
      cardId: card.id,
      listId: triggerList.id,
      boardId: f.board.id,
      workspaceId: f.workspace.id,
      clientId: f.user.clientId,
      trigger: "move",
      triggerActorId: f.user.id,
    });
    assert.equal(result.effects.some((effect) => effect.type === "cardMoved"), true);
    destinationLocked();
    await holdTransaction;
  }).catch((error: unknown) => {
    destinationLockFailed(error);
    throw error;
  });

  const contender = await pool.connect();
  try {
    await lockAcquired;
    await contender.query("begin");
    await contender.query("set local lock_timeout = '100ms'");
    // Position writers coordinate on this row before reading the destination edge card.
    await assert.rejects(
      contender.query(`select id from "list" where id = $1 for update`, [targetList.id]),
      (error: unknown) => Error.isError(error) && /lock timeout|canceling statement due to lock timeout/.test(error.message),
    );
  } finally {
    await contender.query("rollback").catch(() => undefined);
    contender.release();
    releaseTransaction();
    await automationTransaction;
  }
});

void test("move-to-bottom automation uses the card's current list", async () => {
  const f = await setupWorkspace("owner-automation-move-bottom@example.com");

  const existing = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Already here" },
  });
  assert.equal(existing.statusCode, 201);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: true,
      actions: [{ type: "move_to_bottom", config: {} }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Dropped", atTop: true },
  });
  assert.equal(created.statusCode, 201);

  const [existingCard] = await db.select().from(cards).where(eq(cards.id, existing.json<{ id: string }>().id)).limit(1);
  const [createdCard] = await db.select().from(cards).where(eq(cards.id, created.json<{ id: string }>().id)).limit(1);
  assert.ok(existingCard);
  assert.ok(createdCard);
  assert.equal(createdCard.listId, f.list.id);
  assert.ok(Number(createdCard.position) > Number(existingCard.position));
});

void test("copy-from-field automation copies text and matches select options by label", async () => {
  const f = await setupWorkspace("owner-automation-copy-field@example.com");
  const [srcText, dstText, srcSelect, dstSelect] = await db
    .insert(customFields)
    .values([
      { workspaceId: f.workspace.id, name: "Source Text", icon: "forms", type: "text", position: "1000.0000000000" },
      { workspaceId: f.workspace.id, name: "Target Text", icon: "forms", type: "text", position: "2000.0000000000" },
      { workspaceId: f.workspace.id, name: "Source Status", icon: "selector", type: "select", position: "3000.0000000000" },
      { workspaceId: f.workspace.id, name: "Target Status", icon: "selector", type: "select", position: "4000.0000000000" },
    ])
    .returning();
  assert.ok(srcText && dstText && srcSelect && dstSelect);
  // Source and target select fields own separate option rows; copy matches by label, not id.
  const [srcDone] = await db.insert(customFieldOptions).values({ fieldId: srcSelect.id, label: "Done", position: "1000.0000000000" }).returning();
  const [dstDone] = await db
    .insert(customFieldOptions)
    .values([
      { fieldId: dstSelect.id, label: "Done", position: "1000.0000000000" },
      { fieldId: dstSelect.id, label: "Other", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(srcDone && dstDone);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: false,
      applyOnMove: true,
      actions: [
        { type: "populate_custom_field", config: { fieldId: dstText.id, onlyIfEmpty: true, value: { kind: "field", sourceFieldId: srcText.id } } },
        { type: "populate_custom_field", config: { fieldId: dstSelect.id, onlyIfEmpty: true, value: { kind: "field", sourceFieldId: srcSelect.id } } },
      ],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [otherList] = await db.select().from(lists).where(and(eq(lists.workspaceId, f.workspace.id), ne(lists.id, f.list.id))).limit(1);
  assert.ok(otherList);
  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: otherList.id, title: "Copy me", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  await db.insert(cardCustomFieldValues).values([
    { cardId: card.id, fieldId: srcText.id, valueText: "Ready to bill" },
    { cardId: card.id, fieldId: srcSelect.id, valueOptionIds: [srcDone.id] },
  ]);

  const moved = await f.app.inject({ method: "POST", url: `/cards/${card.id}/move`, headers: f.auth, payload: { listId: f.list.id, afterCardId: null } });
  assert.equal(moved.statusCode, 200);

  const values = await db.select().from(cardCustomFieldValues).where(eq(cardCustomFieldValues.cardId, card.id));
  const byField = new Map(values.map((value) => [value.fieldId, value]));
  assert.equal(byField.get(dstText.id)?.valueText, "Ready to bill");
  // Matched to the target field's own "Done" option, not the source field's option id.
  assert.deepEqual(byField.get(dstSelect.id)?.valueOptionIds, [dstDone.id]);
});

void test("deleting a custom field prunes and disables automations that reference it", async () => {
  const f = await setupWorkspace("owner-automation-field-delete@example.com");
  const [target, source] = await db
    .insert(customFields)
    .values([
      { workspaceId: f.workspace.id, name: "Target", icon: "forms", type: "text", position: "1000.0000000000" },
      { workspaceId: f.workspace.id, name: "Source", icon: "forms", type: "text", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(target && source);

  // Automation A copies from `source`; Automation B targets `source` directly. Deleting `source`
  // must prune both actions and disable both automations.
  const copyAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: { enabled: true, triggerType: "card_enters_list", triggerListId: f.list.id, actions: [{ type: "populate_custom_field", config: { fieldId: target.id, onlyIfEmpty: true, value: { kind: "field", sourceFieldId: source.id } } }] },
  });
  assert.equal(copyAutomation.statusCode, 201);
  const automationA = copyAutomation.json<{ id: string }>();

  const targetAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: { enabled: true, triggerType: "card_enters_list", triggerListId: f.list.id, actions: [{ type: "populate_custom_field", config: { fieldId: source.id, onlyIfEmpty: true, value: { kind: "text", text: "x" } } }] },
  });
  assert.equal(targetAutomation.statusCode, 201);
  const automationB = targetAutomation.json<{ id: string }>();

  const triggerAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "custom_field_value_changed",
      triggerCustomFieldId: source.id,
      triggerCustomFieldValue: { kind: "text", text: "ready" },
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(triggerAutomation.statusCode, 201);
  const automationC = triggerAutomation.json<{ id: string }>();

  const del = await f.app.inject({ method: "DELETE", url: `/custom-fields/${source.id}`, headers: f.auth });
  assert.equal(del.statusCode, 204);

  for (const id of [automationA.id, automationB.id]) {
    const [row] = await db.select().from(automations).where(eq(automations.id, id)).limit(1);
    assert.equal(row?.enabled, false);
    const actions = await db.select().from(automationActions).where(eq(automationActions.automationId, id));
    assert.equal(actions.length, 0);
  }
  const [triggerRow] = await db.select().from(automations).where(eq(automations.id, automationC.id)).limit(1);
  assert.equal(triggerRow?.enabled, false);
  assert.equal(triggerRow?.triggerCustomFieldId, source.id);
  assert.equal((await db.select().from(automationActions).where(eq(automationActions.automationId, automationC.id))).length, 1);
});

void test("post_comment and call_webhook actions run, and executions record card, action, and error", async () => {
  const f = await setupWorkspace("owner-automation-outbound@example.com");
  const endpointCreated = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/webhooks`,
    headers: f.auth,
    payload: { name: "Agent callback", url: "https://example.com/kanera", eventTypes: ["card:created"], enabled: true },
  });
  assert.equal(endpointCreated.statusCode, 201);
  const endpoint = endpointCreated.json<{ id: string }>();

  // An endpoint from another workspace (or a random id) is rejected at save time.
  const rejected = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: { triggerType: "card_enters_list", triggerListId: f.list.id, enabled: true, actions: [{ type: "call_webhook", config: { endpointId: "00000000-0000-4000-8000-000000000000" } }] },
  });
  assert.equal(rejected.statusCode, 400);

  const created = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      enabled: true,
      actions: [
        { type: "post_comment", config: { template: "Landed in **{{list.name}}**: {{card.title}} ({{card.key}}) {{card.url}} {{unknown.var}}" } },
        { type: "call_webhook", config: { endpointId: endpoint.id } },
      ],
    },
  });
  assert.equal(created.statusCode, 201);
  const automation = created.json<{ id: string }>();

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Outbound card", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);

  const effects = await runListEntryAutomations(db, {
    cardId: card.id,
    listId: f.list.id,
    boardId: f.board.id,
    workspaceId: f.workspace.id,
    clientId: f.user.clientId,
    trigger: "create",
    triggerActorId: f.user.id,
  });
  assert.deepEqual(effects.effects.map((effect) => effect.type), ["commentCreated", "webhookCalled"]);
  await emitAutomationEffects(effects);

  // The comment is system-authored, labelled "Automation", and has its placeholders resolved.
  // Unknown placeholders stay verbatim so a typo is visible rather than silently blank.
  const [comment] = await db.select().from(comments).where(eq(comments.cardId, card.id));
  assert.ok(comment);
  assert.equal(comment.authorKind, "system");
  assert.equal(comment.apiKeyName, "Automation");
  assert.equal(comment.authorId, f.user.id);
  assert.match(comment.body, new RegExp(`^Landed in \\*\\*${f.list.name}\\*\\*: Outbound card \\(${card.key}\\) https?://\\S+ \\{\\{unknown\\.var\\}\\}$`));

  // The webhook call is a durable board outbox event targeted at the chosen endpoint, and the
  // enqueue step turns it into exactly one delivery row for that endpoint even though its
  // eventTypes filter does not list the automation event.
  const outboxRows = await db.select().from(eventOutbox).where(and(eq(eventOutbox.boardId, f.board.id), eq(eventOutbox.eventType, "automation:webhook:called")));
  assert.equal(outboxRows.length, 1);
  const outboxEvent = outboxRows[0]!;
  const outboxPayload = outboxEvent.payload as { endpointId: string; cardId: string; automationId: string; card: { id: string }; list: { name: string } | null };
  assert.equal(outboxPayload.endpointId, endpoint.id);
  assert.equal(outboxPayload.cardId, card.id);
  assert.equal(outboxPayload.automationId, automation.id);
  assert.equal(outboxPayload.card.id, card.id);
  assert.equal(outboxPayload.list?.name, f.list.name);
  await enqueueWebhookDeliveriesForOutboxEvent(outboxEvent);
  const deliveries = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.outboxEventId, outboxEvent.id));
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0]!.endpointId, endpoint.id);
  assert.equal(deliveries[0]!.eventType, "automation:webhook:called");

  const executions = await f.app.inject({ method: "GET", url: `/automations/${automation.id}/executions`, headers: f.auth });
  assert.equal(executions.statusCode, 200);
  const [execution] = executions.json<Array<{ outcome: string; cardId: string | null; actionType: string | null; error: string | null }>>();
  assert.ok(execution);
  assert.equal(execution.outcome, "effectful");
  assert.equal(execution.cardId, card.id);
  assert.equal(execution.actionType, "post_comment");
  assert.equal(execution.error, null);

  // A disabled endpoint pauses the call (no-op) rather than failing the trigger.
  await db.update(webhookEndpoints).set({ enabled: false }).where(eq(webhookEndpoints.id, endpoint.id));
  const [second] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Paused endpoint", position: "2000.0000000000", createdById: f.user.id })
    .returning();
  const pausedEffects = await runListEntryAutomations(db, { cardId: second!.id, listId: f.list.id, boardId: f.board.id, workspaceId: f.workspace.id, clientId: f.user.clientId, trigger: "create" });
  assert.deepEqual(pausedEffects.effects.map((effect) => effect.type), ["commentCreated"]);

  // A deleted endpoint is a configuration error: the run fails, and the run row names the action.
  await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, endpoint.id));
  const [third] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Deleted endpoint", position: "3000.0000000000", createdById: f.user.id })
    .returning();
  await assert.rejects(
    runListEntryAutomations(db, { cardId: third!.id, listId: f.list.id, boardId: f.board.id, workspaceId: f.workspace.id, clientId: f.user.clientId, trigger: "create" }),
    /webhook endpoint no longer exists/,
  );
  const failed = await f.app.inject({ method: "GET", url: `/automations/${automation.id}/executions?limit=1`, headers: f.auth });
  const [latest] = failed.json<Array<{ outcome: string; cardId: string | null; actionType: string | null; error: string | null }>>();
  assert.ok(latest);
  assert.equal(latest.outcome, "failed");
  assert.equal(latest.cardId, third!.id);
  assert.equal(latest.actionType, "call_webhook");
  assert.match(latest.error ?? "", /webhook endpoint no longer exists/);
  const stats = await loadAutomationRunStats(automation.id);
  assert.equal(stats?.failedRunCount, 1);
});

void test("an automation that completes a card clears the reminders on it", async () => {
  const f = await setupWorkspace("owner-automation-reminders@example.com");
  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Done by automation", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  await db.insert(cardReminders).values({ cardId: card.id, userId: f.user.id, remindAt: new Date(Date.now() + 60_000) });
  const [automation] = await db
    .insert(automations)
    .values({ workspaceId: f.workspace.id, enabled: true, position: "1000.0000000000", triggerType: "card_enters_list", triggerListId: f.list.id })
    .returning();
  assert.ok(automation);
  await db.insert(automationActions).values({ automationId: automation.id, type: "set_completion", position: "1000.0000000000", config: { completed: true } });

  const result = await runListEntryAutomations(db, {
    cardId: card.id,
    listId: f.list.id,
    boardId: f.board.id,
    workspaceId: f.workspace.id,
    clientId: f.user.clientId,
    trigger: "create",
  });

  const completion = result.effects.find((effect) => effect.type === "cardUpdated");
  assert.equal(completion?.type === "cardUpdated" ? completion.clearedReminders?.length : null, 1);
  assert.deepEqual(await db.select().from(cardReminders).where(eq(cardReminders.cardId, card.id)), []);
});
