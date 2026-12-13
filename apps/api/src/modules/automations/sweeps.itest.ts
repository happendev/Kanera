import "../../test/setup.integration.js";
import { ACTIVITY_ACTION, activityEvents, automationActions, automationDueDateRuns, automationStartDateRuns, automationInactiveRuns, automationRunStats, automations, boardScheduleState, cardLabelAssignments, cardLabels, cards, cardScheduleState, comments, customFieldOptions, eventOutbox, lists, customFields, scheduleRecheckQueue, workspaces } from "@kanera/shared/schema";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { runDueDateApproachingAutomationSweep, runDueDateAutomationSweep, runInactivityAutomationSweep, runListEntryAutomations, runScheduleRecheckSweep, runStartDateAutomationSweep } from "../../lib/automations.js";
import { loadAutomationRunStats, setupWorkspace } from "../../test/automations-fixtures.js";

void test("due date automation sweep runs overdue candidates while ignoring future due dates", async () => {
  const f = await setupWorkspace("owner-automation-due-sweep@example.com");

  await db.insert(automations).values({
    workspaceId: f.workspace.id,
    enabled: true,
    position: "1000.0000000000",
    triggerType: "due_date_arrives",
  });
  const [automation] = await db.select().from(automations).where(eq(automations.workspaceId, f.workspace.id)).limit(1);
  assert.ok(automation);
  await db.insert(automationActions).values({
    automationId: automation.id,
    type: "set_completion",
    config: { completed: true },
    position: "1000.0000000000",
  });

  const [overdue] = await db
    .insert(cards)
    .values({
      listId: f.list.id,
      boardId: f.board.id,
      title: "Overdue",
      position: "1000.0000000000",
      createdById: f.user.id,
      dueDateLocalDate: "2026-05-20",
      dueDateSlot: "anyTime",
      dueDateTimezone: "UTC",
    })
    .returning();
  assert.ok(overdue);
  await db.insert(cards).values({
    listId: f.list.id,
    boardId: f.board.id,
    title: "Future",
    position: "2000.0000000000",
    createdById: f.user.id,
    dueDateLocalDate: "2026-06-20",
    dueDateSlot: "anyTime",
    dueDateTimezone: "UTC",
  });

  const ran = await runDueDateAutomationSweep(undefined, new Date("2026-05-21T12:00:00.000Z"));
  assert.equal(ran, 1);

  const [updated] = await db.select().from(cards).where(eq(cards.id, overdue.id)).limit(1);
  assert.ok(updated?.completedAt);
});

void test("inactivity automation sweep fires once per card inactivity boundary", async () => {
  const f = await setupWorkspace("owner-automation-inactivity-sweep@example.com");
  await db.update(workspaces).set({ inactiveCardsDays: 7 }).where(eq(workspaces.id, f.workspace.id));
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: f.workspace.id, name: "Needs attention", position: "1000.0000000000" })
    .returning();
  assert.ok(label);
  const createdAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_becomes_inactive",
      actions: [{ type: "add_labels", config: { labelIds: [label.id] } }],
    },
  });
  assert.equal(createdAutomation.statusCode, 201);
  const automation = createdAutomation.json<{ id: string; triggerType: string }>();
  assert.equal(automation.triggerType, "card_becomes_inactive");

  const [inactive, recent, completed] = await db
    .insert(cards)
    .values([
      { listId: f.list.id, boardId: f.board.id, title: "Inactive", position: "1000.0000000000", createdById: f.user.id, updatedAt: new Date("2026-05-01T12:00:00.000Z") },
      { listId: f.list.id, boardId: f.board.id, title: "Recent", position: "2000.0000000000", createdById: f.user.id, updatedAt: new Date("2026-05-16T12:00:00.000Z") },
      { listId: f.list.id, boardId: f.board.id, title: "Completed", position: "3000.0000000000", createdById: f.user.id, completedAt: new Date("2026-05-02T12:00:00.000Z"), updatedAt: new Date("2026-05-01T12:00:00.000Z") },
    ])
    .returning();
  assert.ok(inactive && recent && completed);
  const now = new Date("2026-05-21T12:00:00.000Z");

  assert.equal(await runInactivityAutomationSweep(undefined, now), 1);
  assert.deepEqual(
    await db.select({ cardId: cardLabelAssignments.cardId }).from(cardLabelAssignments).where(eq(cardLabelAssignments.labelId, label.id)),
    [{ cardId: inactive.id }],
  );
  const [firstRun] = await db
    .select()
    .from(automationInactiveRuns)
    .where(and(eq(automationInactiveRuns.automationId, automation.id), eq(automationInactiveRuns.cardId, inactive.id)));
  assert.equal(firstRun?.inactiveAt.toISOString(), "2026-05-08T12:00:00.000Z");

  // Label actions intentionally do not change the card activity clock. The ledger, rather than an
  // incidental card update, must therefore prevent an hourly sweep from repeating this event.
  assert.equal(await runInactivityAutomationSweep(undefined, now), 0);
  assert.equal((await loadAutomationRunStats(automation.id))?.runCount, 1);

  // New activity establishes a new boundary, so the rule can fire again after another quiet week.
  await db.delete(cardLabelAssignments).where(and(eq(cardLabelAssignments.cardId, inactive.id), eq(cardLabelAssignments.labelId, label.id)));
  await db.update(cards).set({ updatedAt: new Date("2026-05-10T12:00:00.000Z") }).where(eq(cards.id, inactive.id));
  assert.equal(await runInactivityAutomationSweep(undefined, now), 1);
  const [secondRun] = await db
    .select()
    .from(automationInactiveRuns)
    .where(and(eq(automationInactiveRuns.automationId, automation.id), eq(automationInactiveRuns.cardId, inactive.id)));
  assert.equal(secondRun?.inactiveAt.toISOString(), "2026-05-17T12:00:00.000Z");
  assert.equal((await loadAutomationRunStats(automation.id))?.runCount, 2);

  // The period itself is part of the event boundary. Lengthening it makes the card active again,
  // then allows one new event when that later boundary is eventually crossed.
  await db.update(workspaces).set({ inactiveCardsDays: 14 }).where(eq(workspaces.id, f.workspace.id));
  await db.delete(cardLabelAssignments).where(and(eq(cardLabelAssignments.cardId, inactive.id), eq(cardLabelAssignments.labelId, label.id)));
  assert.equal(await runInactivityAutomationSweep(undefined, now), 0);
  assert.equal(await runInactivityAutomationSweep(undefined, new Date("2026-05-25T12:00:00.000Z")), 1);
  const [periodChangedRun] = await db
    .select()
    .from(automationInactiveRuns)
    .where(and(eq(automationInactiveRuns.automationId, automation.id), eq(automationInactiveRuns.cardId, inactive.id)));
  assert.equal(periodChangedRun?.inactiveAt.toISOString(), "2026-05-24T12:00:00.000Z");
});

void test("due date automation sweep pages through every overdue candidate across batches", async () => {
  const f = await setupWorkspace("owner-automation-due-sweep-batched@example.com");

  await db.insert(automations).values({
    workspaceId: f.workspace.id,
    enabled: true,
    position: "1000.0000000000",
    triggerType: "due_date_arrives",
  });
  const [automation] = await db.select().from(automations).where(eq(automations.workspaceId, f.workspace.id)).limit(1);
  assert.ok(automation);
  await db.insert(automationActions).values({
    automationId: automation.id,
    type: "set_completion",
    config: { completed: true },
    position: "1000.0000000000",
  });

  // Several overdue cards with distinct due dates so the keyset cursor must advance
  // across multiple batches to reach all of them.
  const overdueDates = ["2026-05-15", "2026-05-16", "2026-05-17", "2026-05-18", "2026-05-19"];
  const inserted = await db
    .insert(cards)
    .values(overdueDates.map((dueDateLocalDate, index) => ({
      listId: f.list.id,
      boardId: f.board.id,
      title: `Overdue ${index}`,
      position: `${(index + 1) * 1000}.0000000000`,
      createdById: f.user.id,
      dueDateLocalDate,
      dueDateSlot: "anyTime" as const,
      dueDateTimezone: "UTC",
    })))
    .returning();
  assert.equal(inserted.length, overdueDates.length);

  // batchSize of 1 forces one card per page, exercising the pagination loop end to end.
  const ran = await runDueDateAutomationSweep(undefined, new Date("2026-05-21T12:00:00.000Z"), 1);
  assert.equal(ran, overdueDates.length);

  const completed = await db.select({ id: cards.id, completedAt: cards.completedAt }).from(cards).where(eq(cards.listId, f.list.id));
  assert.equal(completed.length, overdueDates.length);
  assert.ok(completed.every((card) => card.completedAt));
});

void test("automation runners skip disabled automations and automations without actions", async () => {
  const f = await setupWorkspace("owner-automation-runner-invariants@example.com");

  await db.insert(automations).values([
    {
      workspaceId: f.workspace.id,
      enabled: false,
      position: "1000.0000000000",
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: true,
    },
    {
      workspaceId: f.workspace.id,
      enabled: true,
      position: "2000.0000000000",
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: true,
    },
  ]);
  const [disabled] = await db.select().from(automations).where(and(eq(automations.workspaceId, f.workspace.id), eq(automations.enabled, false))).limit(1);
  assert.ok(disabled);
  await db.insert(automationActions).values({
    automationId: disabled.id,
    type: "set_completion",
    config: { completed: true },
    position: "1000.0000000000",
  });

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Should stay open" },
  });
  assert.equal(created.statusCode, 201);
  const [card] = await db.select().from(cards).where(eq(cards.id, created.json<{ id: string }>().id)).limit(1);
  assert.equal(card?.completedAt, null);
});

void test("card-leaves-list automation runs when a card moves out of its configured list", async () => {
  const f = await setupWorkspace("owner-automation-leaves-list@example.com");
  const [destination] = await db.select().from(lists).where(and(eq(lists.workspaceId, f.workspace.id), ne(lists.id, f.list.id))).limit(1);
  assert.ok(destination);
  const [label] = await db.insert(cardLabels).values({ workspaceId: f.workspace.id, name: "Left intake", position: "1000.0000000000" }).returning();
  assert.ok(label);

  const createdAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_leaves_list",
      triggerListId: f.list.id,
      actions: [{ type: "add_labels", config: { labelIds: [label.id] } }],
    },
  });
  assert.equal(createdAutomation.statusCode, 201);

  // Both sides of one transition share the global rule order. If entry and exit rules were run in
  // separate groups, the later entry rule here would incorrectly leave the card incomplete.
  const [entryRule, exitRule] = await db.insert(automations).values([
    { workspaceId: f.workspace.id, enabled: true, position: "2000.0000000000", triggerType: "card_enters_list", triggerListId: destination.id },
    { workspaceId: f.workspace.id, enabled: true, position: "3000.0000000000", triggerType: "card_leaves_list", triggerListId: f.list.id },
  ]).returning();
  assert.ok(entryRule && exitRule);
  await db.insert(automationActions).values([
    { automationId: entryRule.id, type: "set_completion", config: { completed: false }, position: "1000.0000000000" },
    { automationId: exitRule.id, type: "set_completion", config: { completed: true }, position: "1000.0000000000" },
  ]);

  const [card] = await db.insert(cards).values({ boardId: f.board.id, listId: f.list.id, title: "Move out", position: "1000.0000000000", createdById: f.user.id }).returning();
  assert.ok(card);
  const moved = await f.app.inject({ method: "POST", url: `/cards/${card.id}/move`, headers: f.auth, payload: { listId: destination.id, afterCardId: null } });
  assert.equal(moved.statusCode, 200);

  const assignments = await db.select().from(cardLabelAssignments).where(and(eq(cardLabelAssignments.cardId, card.id), eq(cardLabelAssignments.labelId, label.id)));
  assert.equal(assignments.length, 1);
  const [movedCard] = await db.select().from(cards).where(eq(cards.id, card.id)).limit(1);
  assert.ok(movedCard?.completedAt);
});

void test("custom-field-value automation fires only on transitions into the selected value", async () => {
  const f = await setupWorkspace("owner-automation-custom-field-trigger@example.com");
  const [field] = await db.insert(customFields).values({ workspaceId: f.workspace.id, name: "Stage", icon: "selector", type: "select", position: "1000.0000000000" }).returning();
  assert.ok(field);
  const [ready, blocked] = await db.insert(customFieldOptions).values([
    { fieldId: field.id, label: "Ready", position: "1000.0000000000" },
    { fieldId: field.id, label: "Blocked", position: "2000.0000000000" },
  ]).returning();
  const [label] = await db.insert(cardLabels).values({ workspaceId: f.workspace.id, name: "Ready now", position: "1000.0000000000" }).returning();
  assert.ok(ready && blocked && label);

  const createdAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "custom_field_value_changed",
      triggerCustomFieldId: field.id,
      triggerCustomFieldValue: { kind: "select", optionId: ready.id },
      actions: [{ type: "add_labels", config: { labelIds: [label.id] } }],
    },
  });
  assert.equal(createdAutomation.statusCode, 201);
  const automation = createdAutomation.json<{ id: string }>();
  const [card] = await db.insert(cards).values({ boardId: f.board.id, listId: f.list.id, title: "Field transition", position: "1000.0000000000", createdById: f.user.id }).returning();
  assert.ok(card);

  const setValue = (optionId: string) => f.app.inject({ method: "PUT", url: `/cards/${card.id}/custom-fields/${field.id}`, headers: f.auth, payload: { valueOptionIds: [optionId] } });
  assert.equal((await setValue(ready.id)).statusCode, 200);
  assert.equal((await loadAutomationRunStats(automation.id))?.runCount, 1);
  const firstActivities = await db.select({ action: activityEvents.action }).from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), inArray(activityEvents.action, [ACTIVITY_ACTION.CUSTOM_FIELD_VALUE_SET, ACTIVITY_ACTION.LABELS_SET])))
    .orderBy(asc(activityEvents.id));
  assert.deepEqual(firstActivities.map((row) => row.action), [ACTIVITY_ACTION.CUSTOM_FIELD_VALUE_SET, ACTIVITY_ACTION.LABELS_SET]);
  assert.equal((await setValue(ready.id)).statusCode, 200);
  assert.equal((await loadAutomationRunStats(automation.id))?.runCount, 1);
  assert.equal((await setValue(blocked.id)).statusCode, 200);
  assert.equal((await setValue(ready.id)).statusCode, 200);
  assert.equal((await loadAutomationRunStats(automation.id))?.runCount, 2);

  const deletedOption = await f.app.inject({ method: "DELETE", url: `/options/${ready.id}`, headers: f.auth });
  assert.equal(deletedOption.statusCode, 204);
  const [disabled] = await db.select().from(automations).where(eq(automations.id, automation.id)).limit(1);
  assert.equal(disabled?.enabled, false);
});

void test("due-date-approaching automation fires once per due date and lead-time window", async () => {
  const f = await setupWorkspace("owner-automation-due-approaching@example.com");
  const [label] = await db.insert(cardLabels).values({ workspaceId: f.workspace.id, name: "Due soon", position: "1000.0000000000" }).returning();
  assert.ok(label);
  const createdAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "due_date_approaching",
      triggerDaysBefore: 3,
      actions: [{ type: "add_labels", config: { labelIds: [label.id] } }],
    },
  });
  assert.equal(createdAutomation.statusCode, 201);
  const automation = createdAutomation.json<{ id: string }>();
  const [card] = await db.insert(cards).values({
    boardId: f.board.id,
    listId: f.list.id,
    title: "Upcoming",
    position: "1000.0000000000",
    createdById: f.user.id,
    dueDateLocalDate: "2026-06-10",
    dueDateSlot: "anyTime",
    dueDateTimezone: "UTC",
  }).returning();
  assert.ok(card);

  assert.equal(await runDueDateApproachingAutomationSweep(undefined, new Date("2026-06-06T12:00:00.000Z")), 0);
  assert.equal(await runDueDateApproachingAutomationSweep(undefined, new Date("2026-06-07T12:00:00.000Z")), 1);
  assert.equal(await runDueDateApproachingAutomationSweep(undefined, new Date("2026-06-08T12:00:00.000Z")), 0);
  const [firstRun] = await db.select().from(automationDueDateRuns).where(and(eq(automationDueDateRuns.automationId, automation.id), eq(automationDueDateRuns.cardId, card.id))).limit(1);
  assert.equal(firstRun?.dueDateLocalDate, "2026-06-10");
  assert.equal(firstRun?.triggerDaysBefore, 3);

  await db.delete(cardLabelAssignments).where(and(eq(cardLabelAssignments.cardId, card.id), eq(cardLabelAssignments.labelId, label.id)));
  await db.update(cards).set({ dueDateLocalDate: "2026-06-12" }).where(eq(cards.id, card.id));
  assert.equal(await runDueDateApproachingAutomationSweep(undefined, new Date("2026-06-09T12:00:00.000Z")), 1);
  assert.equal((await loadAutomationRunStats(automation.id))?.runCount, 2);
});

void test("start date automation sweep fires once per planned start, in the card's own zone", async () => {
  const f = await setupWorkspace("owner-automation-start-date-sweep@example.com");
  // East of UTC, so a card without its own zone is already on the next calendar day at noon UTC.
  await db.update(workspaces).set({ timeZone: "Pacific/Kiritimati" }).where(eq(workspaces.id, f.workspace.id));
  // The route accepts the trigger without a lead-time setting; only due_date_approaching has one.
  const createdAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "start_date_arrives",
      actions: [{ type: "post_comment", config: { template: "Started {{card.startDate}}" } }],
    },
  });
  assert.equal(createdAutomation.statusCode, 201, createdAutomation.body);
  const automation = createdAutomation.json<{ id: string; triggerType: string; triggerDaysBefore: number | null }>();
  assert.deepEqual([automation.triggerType, automation.triggerDaysBefore], ["start_date_arrives", null]);

  const now = new Date("2026-05-21T12:00:00.000Z");
  const [starting, tomorrowUtc, tomorrowWorkspaceZone, future, completed] = await db
    .insert(cards)
    .values([
      { listId: f.list.id, boardId: f.board.id, title: "Starting", position: "1000.0000000000", createdById: f.user.id, startDateLocalDate: "2026-05-20", dueDateLocalDate: "2026-05-25", dueDateSlot: "anyTime", dueDateTimezone: "UTC" },
      // The card's own due-date zone wins over the workspace zone: still 21 May in UTC.
      { listId: f.list.id, boardId: f.board.id, title: "Tomorrow UTC", position: "2000.0000000000", createdById: f.user.id, startDateLocalDate: "2026-05-22", dueDateLocalDate: "2026-05-25", dueDateSlot: "anyTime", dueDateTimezone: "UTC" },
      // No due-date zone: the workspace zone (UTC+14) is already on 22 May.
      { listId: f.list.id, boardId: f.board.id, title: "Tomorrow workspace zone", position: "3000.0000000000", createdById: f.user.id, startDateLocalDate: "2026-05-22" },
      { listId: f.list.id, boardId: f.board.id, title: "Future", position: "4000.0000000000", createdById: f.user.id, startDateLocalDate: "2026-06-20" },
      { listId: f.list.id, boardId: f.board.id, title: "Completed", position: "5000.0000000000", createdById: f.user.id, startDateLocalDate: "2026-05-20", completedAt: new Date("2026-05-20T12:00:00.000Z") },
    ])
    .returning();
  assert.ok(starting && tomorrowUtc && tomorrowWorkspaceZone && future && completed);

  assert.equal(await runStartDateAutomationSweep(undefined, now), 2);
  const commentsFor = async (cardId: string) => (await db.select({ body: comments.body }).from(comments).where(eq(comments.cardId, cardId))).map((row) => row.body);
  assert.deepEqual(await commentsFor(starting.id), ["Started 2026-05-20"]);
  assert.deepEqual(await commentsFor(tomorrowWorkspaceZone.id), ["Started 2026-05-22"]);
  assert.deepEqual(await commentsFor(tomorrowUtc.id), []);
  assert.deepEqual(await commentsFor(future.id), []);
  assert.deepEqual(await commentsFor(completed.id), []);

  // Latched: the same planned start never fires twice.
  assert.equal(await runStartDateAutomationSweep(undefined, now), 0);
  assert.deepEqual(await commentsFor(starting.id), ["Started 2026-05-20"]);

  // A moved start is a new plan and fires again; the latch follows it.
  await db.update(cards).set({ startDateLocalDate: "2026-05-19" }).where(eq(cards.id, starting.id));
  assert.equal(await runStartDateAutomationSweep(undefined, now), 1);
  assert.deepEqual(await commentsFor(starting.id), ["Started 2026-05-20", "Started 2026-05-19"]);
  const latches = await db.select().from(automationStartDateRuns).where(and(eq(automationStartDateRuns.automationId, automation.id), eq(automationStartDateRuns.cardId, starting.id)));
  assert.deepEqual(latches.map((row) => row.startDateLocalDate), ["2026-05-19"]);

  // The day after, the UTC card's start has arrived too.
  assert.equal(await runStartDateAutomationSweep(undefined, new Date("2026-05-22T12:00:00.000Z")), 1);
  assert.deepEqual(await commentsFor(tomorrowUtc.id), ["Started 2026-05-22"]);
});

void test("set_due_date automation pulls the planned start back to an earlier due date", async () => {
  const f = await setupWorkspace("owner-automation-set-due-clamps-start@example.com");
  const [automation] = await db
    .insert(automations)
    .values({ workspaceId: f.workspace.id, enabled: true, position: "1000.0000000000", triggerType: "card_enters_list", triggerListId: f.list.id })
    .returning();
  assert.ok(automation);
  await db.insert(automationActions).values({ automationId: automation.id, type: "set_due_date", position: "1000.0000000000", config: { offsetDays: 0, slot: "anyTime" } });
  // Planned well after today, so "due today" lands before the start and must drag it along.
  const [card] = await db
    .insert(cards)
    .values({ listId: f.list.id, boardId: f.board.id, title: "Planned", position: "1000.0000000000", createdById: f.user.id, startDateLocalDate: "2099-12-01", dueDateLocalDate: "2099-12-10", dueDateSlot: "anyTime", dueDateTimezone: "UTC" })
    .returning();
  assert.ok(card);

  const result = await runListEntryAutomations(db, { cardId: card.id, listId: f.list.id, boardId: f.board.id, workspaceId: f.workspace.id, clientId: f.user.clientId, trigger: "create" });
  assert.equal(result.effects.length, 1);
  const [updated] = await db.select().from(cards).where(eq(cards.id, card.id)).limit(1);
  assert.ok(updated?.dueDateLocalDate);
  assert.equal(updated.startDateLocalDate, updated.dueDateLocalDate);
  const [activity] = await db
    .select({ payload: activityEvents.payload })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityType, "card"), eq(activityEvents.entityId, card.id), eq(activityEvents.action, ACTIVITY_ACTION.UPDATED)))
    .limit(1);
  assert.equal((activity?.payload as Record<string, unknown>).startDateLocalDate, updated.dueDateLocalDate);
});

/**
 * Failure modes: the first recheck after a deploy announces every existing conflict; a conflict
 * fires on every edit instead of once per boundary; a critical card's slip fires without the
 * board's finish moving, or reports the wrong projected finish; a no-op edit fires anything; the
 * placeholders render blank. Dates sit in June 2030 (3 June is a Monday; 8 and 9 June are the weekend).
 */
void test("scheduling triggers fire once per boundary from the recheck sweep", async () => {
  const f = await setupWorkspace("owner-automation-schedule-triggers@example.com");
  for (const [triggerType, template] of [["scheduling_conflict_appears", "Conflict with {{schedule.blocker}} ({{schedule.days}}d)"], ["critical_path_slips", "Slipped {{schedule.days}} on {{card.key}}"]] as const) {
    const created = await f.app.inject({ method: "POST", url: `/workspaces/${f.workspace.id}/automations`, headers: f.auth, payload: { enabled: true, triggerType, actions: [{ type: "post_comment", config: { template } }] } });
    assert.equal(created.statusCode, 201, created.body);
  }
  const create = async (title: string, startDateLocalDate: string, dueDateLocalDate: string) => {
    const response = await f.app.inject({ method: "POST", url: `/boards/${f.board.id}/lists/${f.list.id}/cards`, headers: f.auth, payload: { title, startDateLocalDate, dueDateLocalDate } });
    assert.equal(response.statusCode, 201, response.body);
    return response.json<{ id: string; key: string }>();
  };
  const patchDue = async (id: string, dueDateLocalDate: string) => {
    const response = await f.app.inject({ method: "PATCH", url: `/cards/${id}`, headers: f.auth, payload: { dueDateLocalDate } });
    assert.equal(response.statusCode, 200, response.body);
  };
  const commentsFor = async (cardId: string) => (await db.select({ body: comments.body }).from(comments).where(eq(comments.cardId, cardId)).orderBy(asc(comments.createdAt))).map((row) => row.body);
  const boundaries = async () => (await db.select().from(eventOutbox).where(eq(eventOutbox.boardId, f.board.id)))
    .flatMap((row) => ("scheduleTransition" in row.payload && row.payload.scheduleTransition ? [row.payload.scheduleTransition.name] : []));

  const blocker = await create("Blocker", "2030-06-03", "2030-06-05");
  const waiting = await create("Waiting", "2030-06-06", "2030-06-07");
  const related = await f.app.inject({ method: "POST", url: `/cards/${blocker.id}/relations`, headers: f.auth, payload: { targetCardId: waiting.id, direction: "blocks" } });
  assert.equal(related.statusCode, 201, related.body);
  assert.equal((await db.select().from(scheduleRecheckQueue).where(eq(scheduleRecheckQueue.boardId, f.board.id))).length, 1, "the writes queued one recheck for the board");

  // First evaluation seeds the latch without announcing anything.
  assert.equal(await runScheduleRecheckSweep(), 1);
  assert.deepEqual(await boundaries(), []);
  assert.deepEqual(await commentsFor(waiting.id), []);
  assert.equal((await db.select().from(cardScheduleState)).length, 2);
  assert.equal((await db.select().from(boardScheduleState).where(eq(boardScheduleState.boardId, f.board.id)))[0]?.projectedFinish, "2030-06-07");
  assert.deepEqual(await db.select().from(scheduleRecheckQueue), [], "the request was answered");
  assert.equal(await runScheduleRecheckSweep(), 0, "nothing queued, nothing evaluated");

  // The blocker now finishes on the day the waiting card starts: one conflict, and the chain's
  // finish moves from 7 to 10 June because the blocker, which is critical, moved its own end later.
  await patchDue(blocker.id, "2030-06-06");
  assert.equal(await runScheduleRecheckSweep(), 1);
  assert.deepEqual((await boundaries()).sort(), ["schedule.conflict_detected", "schedule.critical_path_slipped"]);
  assert.deepEqual(await commentsFor(waiting.id), [`Conflict with ${blocker.key} Blocker (1d)`]);
  assert.deepEqual(await commentsFor(blocker.id), [`Slipped 1 on ${blocker.key}`]);
  const slipped = (await db.select().from(eventOutbox).where(eq(eventOutbox.boardId, f.board.id))).map((row) => row.payload).find((payload) => "scheduleTransition" in payload && payload.scheduleTransition?.name === "schedule.critical_path_slipped");
  assert.ok(slipped && "scheduleTransition" in slipped && slipped.scheduleTransition?.name === "schedule.critical_path_slipped");
  assert.deepEqual(slipped.scheduleTransition, { name: "schedule.critical_path_slipped", previousProjectedFinish: "2030-06-07", projectedFinish: "2030-06-10", days: 1, slipDays: 1 });

  // Another edit that keeps the conflict and the finish fires nothing more: the boundary was
  // already crossed, and a start moved inside the bar changes neither the end nor the chain.
  const patched = await f.app.inject({ method: "PATCH", url: `/cards/${blocker.id}`, headers: f.auth, payload: { startDateLocalDate: "2030-06-04" } });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(await runScheduleRecheckSweep(), 1);
  assert.equal((await boundaries()).length, 2);
  assert.equal((await commentsFor(waiting.id)).length, 1);

  // Pulling the blocker back resolves the conflict (an event, but no trigger), and nothing slips.
  await patchDue(blocker.id, "2030-06-05");
  assert.equal(await runScheduleRecheckSweep(), 1);
  assert.deepEqual((await boundaries()).sort(), ["schedule.conflict_detected", "schedule.conflict_resolved", "schedule.critical_path_slipped"]);
  assert.equal((await commentsFor(waiting.id)).length, 1);
  assert.equal((await commentsFor(blocker.id)).length, 1);

  // The route's existing no-op guard avoids writes, revisions and rechecks for an unchanged date.
  const [beforeNoop] = await db.select({ revision: cards.detailRevision }).from(cards).where(eq(cards.id, blocker.id));
  await patchDue(blocker.id, "2030-06-05");
  assert.equal(await runScheduleRecheckSweep(), 0);
  const [afterNoop] = await db.select({ revision: cards.detailRevision }).from(cards).where(eq(cards.id, blocker.id));
  assert.equal(afterNoop!.revision, beforeNoop!.revision);
  assert.equal((await boundaries()).length, 3);
  assert.equal((await db.select().from(automationRunStats)).reduce((sum, row) => sum + row.effectfulRunCount, 0), 2);
});
