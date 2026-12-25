import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { ACTIVITY_ACTION, activityEvents, boardWatchers, cardAssignees, cardChecklistItems, cardChecklists, cardLabelAssignments, cardLabels, cardWatchers, cards, emailQueue, eventOutbox, lists, notifications } from "@kanera/shared/schema";
import { and, asc, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../../db.js";
import { waitForNotificationFanoutForTests } from "../../lib/notifications.js";
import { addWorkspaceMember, setupWorkspace } from "../../test/automations-fixtures.js";

void test("automation routes reject invalid card-assigned trigger users", async () => {
  const f = await setupWorkspace("owner-automation-assignee-trigger-validation@example.com");
  const member = await addWorkspaceMember(f, "member-automation-assignee-trigger-validation@example.com", "Member");
  // A user who belongs to the org but is not a workspace member is not an assignable trigger
  // target, so referencing them must be rejected (the old "workspace observer" tier is gone).
  const [nonMember] = await insertTestUsers(db, { clientId: f.user.clientId, email: "observer-automation-assignee-trigger-validation@example.com", passwordHash: "x", displayName: "Observer" })
    .returning();
  assert.ok(nonMember);

  const missingUsers = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      triggerType: "card_assigned_to_user",
      actions: [],
    },
  });
  assert.equal(missingUsers.statusCode, 400);

  const observerUser = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      triggerType: "card_assigned_to_user",
      triggerUserIds: [nonMember.id],
      actions: [],
    },
  });
  assert.equal(observerUser.statusCode, 400);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: false,
      triggerType: "card_assigned_to_user",
      triggerUserIds: [member.user.id],
      actions: [],
    },
  });
  assert.equal(automation.statusCode, 201);

  const clearedUsers = await f.app.inject({
    method: "PATCH",
    url: `/automations/${automation.json<{ id: string }>().id}`,
    headers: f.auth,
    payload: { triggerUserIds: null },
  });
  assert.equal(clearedUsers.statusCode, 400);
});

void test("card-assigned automation fires once when any configured user is newly assigned", async () => {
  const f = await setupWorkspace("owner-automation-card-assigned@example.com");
  const member = await addWorkspaceMember(f, "member-automation-card-assigned@example.com", "Member");
  const other = await addWorkspaceMember(f, "other-automation-card-assigned@example.com", "Other");
  const unmatched = await addWorkspaceMember(f, "unmatched-automation-card-assigned@example.com", "Unmatched");

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_assigned_to_user",
      triggerUserIds: [member.user.id, other.user.id],
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Assign me", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);

  const assignUnmatched = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers: f.auth,
    payload: { userIds: [unmatched.user.id] },
  });
  assert.equal(assignUnmatched.statusCode, 200);
  const [afterUnmatched] = await db.select({ completedAt: cards.completedAt }).from(cards).where(eq(cards.id, card.id)).limit(1);
  assert.equal(afterUnmatched?.completedAt, null);

  const assignMember = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers: f.auth,
    payload: { userIds: [unmatched.user.id, member.user.id] },
  });
  assert.equal(assignMember.statusCode, 200);
  const [afterMember] = await db.select({ completedAt: cards.completedAt }).from(cards).where(eq(cards.id, card.id)).limit(1);
  assert.ok(afterMember?.completedAt);

  const replaySameSet = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/assignees`,
    headers: f.auth,
    payload: { userIds: [unmatched.user.id, member.user.id] },
  });
  assert.equal(replaySameSet.statusCode, 200);

  const completionActivities = await db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), eq(activityEvents.action, ACTIVITY_ACTION.COMPLETED)));
  assert.equal(completionActivities.length, 1);
});

void test("card creation emits the base assignee set before assignment automation effects", async () => {
  const f = await setupWorkspace("owner-automation-create-assignee-order@example.com");
  const initial = await addWorkspaceMember(f, "initial-automation-create-assignee-order@example.com", "Initial");
  const automated = await addWorkspaceMember(f, "automated-create-assignee-order@example.com", "Automated");

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_assigned_to_user",
      triggerUserIds: [initial.user.id],
      actions: [{ type: "add_assignees", config: { userIds: [automated.user.id] } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Ordered assignees", assigneeIds: [initial.user.id] },
  });
  assert.equal(created.statusCode, 201);
  const card = created.json<{ id: string }>();

  const assigneeEvents = await db
    .select({ payload: eventOutbox.payload })
    .from(eventOutbox)
    .where(and(eq(eventOutbox.boardId, f.board.id), eq(eventOutbox.eventType, "card:assignees:set")))
    .orderBy(asc(eventOutbox.createdAt), asc(eventOutbox.id));
  const cardAssigneeSets = assigneeEvents
    .map((row) => row.payload as { cardId: string; assigneeIds: string[] })
    .filter((payload) => payload.cardId === card.id);
  const [committed] = await db.select({ revision: cards.detailRevision }).from(cards).where(eq(cards.id, card.id));

  // Assignee events are full snapshots, so clients must receive the automation-expanded set last.
  assert.deepEqual(cardAssigneeSets, [
    { boardId: f.board.id, cardId: card.id, assigneeIds: [initial.user.id], detailRevision: String(committed!.revision) },
    { boardId: f.board.id, cardId: card.id, assigneeIds: [initial.user.id, automated.user.id], detailRevision: String(committed!.revision) },
  ]);
});

void test("card-marked-complete automation fires for single-card completion only once", async () => {
  const f = await setupWorkspace("owner-automation-card-marked-complete-single@example.com");
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: f.workspace.id, name: "Done", position: "1000.0000000000" })
    .returning();
  assert.ok(label);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_marked_complete",
      actions: [{ type: "add_labels", config: { labelIds: [label.id] } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Complete me", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);

  const completed = await f.app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/completion`,
    headers: f.auth,
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);

  const replayComplete = await f.app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/completion`,
    headers: f.auth,
    payload: { completed: true },
  });
  assert.equal(replayComplete.statusCode, 200);

  const markedIncomplete = await f.app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/completion`,
    headers: f.auth,
    payload: { completed: false },
  });
  assert.equal(markedIncomplete.statusCode, 200);

  const labelAssignments = await db.select().from(cardLabelAssignments).where(eq(cardLabelAssignments.cardId, card.id));
  assert.equal(labelAssignments.length, 1);
  const labelActivities = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), eq(activityEvents.action, ACTIVITY_ACTION.LABELS_SET)));
  assert.equal(labelActivities.length, 1);
});

void test("card-marked-complete automation fires for bulk and whole-list completion", async () => {
  const f = await setupWorkspace("owner-automation-card-marked-complete-bulk-list@example.com");
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: f.workspace.id, name: "Completed", position: "1000.0000000000" })
    .returning();
  assert.ok(label);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_marked_complete",
      actions: [{ type: "add_labels", config: { labelIds: [label.id] } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [bulkCard, listCard, alreadyComplete] = await db
    .insert(cards)
    .values([
      { boardId: f.board.id, listId: f.list.id, title: "Bulk", position: "1000.0000000000", createdById: f.user.id },
      { boardId: f.board.id, listId: f.list.id, title: "List", position: "2000.0000000000", createdById: f.user.id },
      { boardId: f.board.id, listId: f.list.id, title: "Already", position: "3000.0000000000", createdById: f.user.id, completedAt: new Date() },
    ])
    .returning();
  assert.ok(bulkCard);
  assert.ok(listCard);
  assert.ok(alreadyComplete);

  const bulkComplete = await f.app.inject({
    method: "PATCH",
    url: `/boards/${f.board.id}/cards/bulk/completion`,
    headers: f.auth,
    payload: { cardIds: [bulkCard.id, alreadyComplete.id], completed: true },
  });
  assert.equal(bulkComplete.statusCode, 200);

  const listComplete = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards/completion`,
    headers: f.auth,
    payload: { completed: true },
  });
  assert.equal(listComplete.statusCode, 200);

  const labelAssignments = await db
    .select({ cardId: cardLabelAssignments.cardId })
    .from(cardLabelAssignments)
    .where(eq(cardLabelAssignments.labelId, label.id));
  assert.deepEqual(labelAssignments.map((row) => row.cardId).sort(), [bulkCard.id, listCard.id].sort());
});

void test("automation-caused completion does not recursively fire card-marked-complete automations", async () => {
  const f = await setupWorkspace("owner-automation-card-marked-complete-nonrecursive@example.com");
  const [label] = await db
    .insert(cardLabels)
    .values({ workspaceId: f.workspace.id, name: "Should not appear", position: "1000.0000000000" })
    .returning();
  assert.ok(label);

  const completeOnEntry = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: false,
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(completeOnEntry.statusCode, 201);

  const labelOnCompletion = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_marked_complete",
      actions: [{ type: "add_labels", config: { labelIds: [label.id] } }],
    },
  });
  assert.equal(labelOnCompletion.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Completed by automation" },
  });
  assert.equal(created.statusCode, 201);
  const card = created.json<{ id: string; completedAt: string | null }>();
  assert.ok(card.completedAt);

  const labelAssignments = await db.select().from(cardLabelAssignments).where(eq(cardLabelAssignments.cardId, card.id));
  assert.equal(labelAssignments.length, 0);
});

void test("all-checklist-items-complete automation runs after the final item is completed", async () => {
  const f = await setupWorkspace("owner-automation-checklist-complete@example.com");

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "all_checklist_items_complete",
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Launch", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, title: "Prep", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const [firstItem, secondItem] = await db
    .insert(cardChecklistItems)
    .values([
      { checklistId: checklist.id, text: "One", position: "1000.0000000000" },
      { checklistId: checklist.id, text: "Two", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(firstItem);
  assert.ok(secondItem);
  const [subChecklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, parentItemId: firstItem.id, title: "Detail steps", position: "1000.0000000000" })
    .returning();
  assert.ok(subChecklist);
  const [incompleteSubItem] = await db
    .insert(cardChecklistItems)
    .values({ checklistId: subChecklist.id, text: "Nested detail", position: "1000.0000000000" })
    .returning();
  assert.ok(incompleteSubItem);

  const firstComplete = await f.app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${firstItem.id}`,
    headers: f.auth,
    payload: { completed: true },
  });
  assert.equal(firstComplete.statusCode, 200);
  const [afterFirst] = await db.select({ completedAt: cards.completedAt }).from(cards).where(eq(cards.id, card.id)).limit(1);
  assert.equal(afterFirst?.completedAt, null);

  const secondComplete = await f.app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${secondItem.id}`,
    headers: f.auth,
    payload: { completed: true },
  });
  assert.equal(secondComplete.statusCode, 200);
  const [afterSecond] = await db.select({ completedAt: cards.completedAt }).from(cards).where(eq(cards.id, card.id)).limit(1);
  // The incomplete nested detail item is intentionally excluded from the card-level trigger.
  assert.ok(afterSecond?.completedAt);
});

void test("card creation response includes final state after list-entry automation", async () => {
  const f = await setupWorkspace("owner-automation-final-create@example.com");

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: false,
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: f.auth,
    payload: { title: "Automated card" },
  });
  assert.equal(created.statusCode, 201);
  assert.ok(created.json<{ completedAt: string | null }>().completedAt);
});

void test("label-set automation fires only when the target label is newly added", async () => {
  const f = await setupWorkspace("owner-automation-label-set-single@example.com");
  const [triggerLabel, actionLabel] = await db
    .insert(cardLabels)
    .values([
      { workspaceId: f.workspace.id, name: "Urgent", position: "1000.0000000000" },
      { workspaceId: f.workspace.id, name: "Escalated", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(triggerLabel);
  assert.ok(actionLabel);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_label_set",
      triggerLabelId: triggerLabel.id,
      actions: [{ type: "add_labels", config: { labelIds: [actionLabel.id] } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Needs triage", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);

  const firstSet = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/labels`,
    headers: f.auth,
    payload: { labelIds: [triggerLabel.id] },
  });
  assert.equal(firstSet.statusCode, 200);
  assert.deepEqual(firstSet.json<{ labelIds: string[] }>().labelIds.sort(), [triggerLabel.id, actionLabel.id].sort());

  const replaySet = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/labels`,
    headers: f.auth,
    payload: { labelIds: [triggerLabel.id, actionLabel.id] },
  });
  assert.equal(replaySet.statusCode, 200);

  const removeTrigger = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/labels`,
    headers: f.auth,
    payload: { labelIds: [actionLabel.id] },
  });
  assert.equal(removeTrigger.statusCode, 200);

  const labelActivities = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), eq(activityEvents.action, ACTIVITY_ACTION.LABELS_SET)));
  const automationActivities = labelActivities.filter((activity) => (activity.payload as { automationActionId?: string }).automationActionId);
  assert.equal(automationActivities.length, 1);
});

void test("label-set automation fires for bulk-added target labels", async () => {
  const f = await setupWorkspace("owner-automation-label-set-bulk@example.com");
  const [triggerLabel, actionLabel] = await db
    .insert(cardLabels)
    .values([
      { workspaceId: f.workspace.id, name: "Urgent", position: "1000.0000000000" },
      { workspaceId: f.workspace.id, name: "Escalated", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(triggerLabel);
  assert.ok(actionLabel);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_label_set",
      triggerLabelId: triggerLabel.id,
      actions: [{ type: "add_labels", config: { labelIds: [actionLabel.id] } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [newlyLabeled, alreadyLabeled] = await db
    .insert(cards)
    .values([
      { boardId: f.board.id, listId: f.list.id, title: "New", position: "1000.0000000000", createdById: f.user.id },
      { boardId: f.board.id, listId: f.list.id, title: "Existing", position: "2000.0000000000", createdById: f.user.id },
    ])
    .returning();
  assert.ok(newlyLabeled);
  assert.ok(alreadyLabeled);
  await db.insert(cardLabelAssignments).values({ cardId: alreadyLabeled.id, labelId: triggerLabel.id });

  const bulk = await f.app.inject({
    method: "PATCH",
    url: `/boards/${f.board.id}/cards/bulk/labels`,
    headers: f.auth,
    payload: { cardIds: [newlyLabeled.id, alreadyLabeled.id], mode: "add", labelIds: [triggerLabel.id] },
  });
  assert.equal(bulk.statusCode, 200);
  assert.equal(bulk.json<{ updated: number }>().updated, 1);

  const actionAssignments = await db
    .select({ cardId: cardLabelAssignments.cardId })
    .from(cardLabelAssignments)
    .where(eq(cardLabelAssignments.labelId, actionLabel.id));
  assert.deepEqual(actionAssignments.map((row) => row.cardId), [newlyLabeled.id]);
});

void test("label-set automations survive deleted trigger labels and stay inert", async () => {
  const f = await setupWorkspace("owner-automation-label-set-deleted@example.com");
  const [triggerLabel, otherLabel, actionLabel] = await db
    .insert(cardLabels)
    .values([
      { workspaceId: f.workspace.id, name: "Urgent", position: "1000.0000000000" },
      { workspaceId: f.workspace.id, name: "Other", position: "2000.0000000000" },
      { workspaceId: f.workspace.id, name: "Escalated", position: "3000.0000000000" },
    ])
    .returning();
  assert.ok(triggerLabel);
  assert.ok(otherLabel);
  assert.ok(actionLabel);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_label_set",
      triggerLabelId: triggerLabel.id,
      actions: [{ type: "add_labels", config: { labelIds: [actionLabel.id] } }],
    },
  });
  assert.equal(automation.statusCode, 201);
  await db.delete(cardLabels).where(eq(cardLabels.id, triggerLabel.id));

  const loaded = await f.app.inject({
    method: "GET",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
  });
  assert.equal(loaded.statusCode, 200);
  assert.equal(loaded.json<{ triggerLabelId: string }[]>()[0]?.triggerLabelId, triggerLabel.id);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Not urgent", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  const setOther = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/labels`,
    headers: f.auth,
    payload: { labelIds: [otherLabel.id] },
  });
  assert.equal(setOther.statusCode, 200);

  const actionAssignments = await db
    .select()
    .from(cardLabelAssignments)
    .where(and(eq(cardLabelAssignments.cardId, card.id), eq(cardLabelAssignments.labelId, actionLabel.id)));
  assert.equal(actionAssignments.length, 0);
});

void test("automation-added labels do not trigger label-set automations", async () => {
  const f = await setupWorkspace("owner-automation-label-set-noncascade@example.com");
  const [initialLabel, intermediateLabel, finalLabel] = await db
    .insert(cardLabels)
    .values([
      { workspaceId: f.workspace.id, name: "Initial", position: "1000.0000000000" },
      { workspaceId: f.workspace.id, name: "Intermediate", position: "2000.0000000000" },
      { workspaceId: f.workspace.id, name: "Final", position: "3000.0000000000" },
    ])
    .returning();
  assert.ok(initialLabel);
  assert.ok(intermediateLabel);
  assert.ok(finalLabel);

  const firstAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_label_set",
      triggerLabelId: initialLabel.id,
      actions: [{ type: "add_labels", config: { labelIds: [intermediateLabel.id] } }],
    },
  });
  assert.equal(firstAutomation.statusCode, 201);
  const cascadingAutomation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_label_set",
      triggerLabelId: intermediateLabel.id,
      actions: [{ type: "add_labels", config: { labelIds: [finalLabel.id] } }],
    },
  });
  assert.equal(cascadingAutomation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "No cascade", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  const setInitial = await f.app.inject({
    method: "PUT",
    url: `/cards/${card.id}/labels`,
    headers: f.auth,
    payload: { labelIds: [initialLabel.id] },
  });
  assert.equal(setInitial.statusCode, 200);

  const assignments = await db
    .select({ labelId: cardLabelAssignments.labelId })
    .from(cardLabelAssignments)
    .where(eq(cardLabelAssignments.cardId, card.id));
  const assignedIds = assignments.map((assignment) => assignment.labelId).sort();
  assert.deepEqual(assignedIds, [initialLabel.id, intermediateLabel.id].sort());
});

void test("list-entry completion automation suppresses notifications for the user who moved the card", async () => {
  const f = await setupWorkspace("owner-automation-move-self-notification@example.com");
  const member = await addWorkspaceMember(f, "member-automation-move-self-notification@example.com", "Member");
  const other = await addWorkspaceMember(f, "other-automation-move-self-notification@example.com", "Other");
  const cardWatcher = await addWorkspaceMember(f, "card-watcher-automation-move-self-notification@example.com", "Card Watcher");
  const boardWatcher = await addWorkspaceMember(f, "board-watcher-automation-move-self-notification@example.com", "Board Watcher");
  const [targetList] = await db
    .insert(lists)
    .values({ workspaceId: f.workspace.id, name: "Done", position: "2000.0000000000" })
    .returning();
  assert.ok(targetList);

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: targetList.id,
      applyOnCreate: false,
      applyOnMove: true,
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Ship it", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  await db.insert(cardAssignees).values([
    { cardId: card.id, userId: member.user.id },
    { cardId: card.id, userId: other.user.id },
  ]);
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.user.id });
  await db.insert(boardWatchers).values({ boardId: f.board.id, userId: boardWatcher.user.id });

  const moved = await f.app.inject({
    method: "POST",
    url: `/cards/${card.id}/move`,
    headers: member.auth,
    payload: { listId: targetList.id, beforeCardId: null },
  });
  assert.equal(moved.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({ userId: notifications.userId, action: activityEvents.action, reason: notifications.reason })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.action, "completed")));
  assert.deepEqual(rows, [{ userId: other.user.id, action: "completed", reason: "assigned" }]);

  const listed = await f.app.inject({ method: "GET", url: "/notifications", headers: other.auth });
  assert.equal(listed.statusCode, 200);
  const notification = listed.json<{ items: { cardId: string | null; actorName: string | null; actorAvatarUrl: string | null; activity: { actorKind: string } | null }[] }>()
    .items.find((item) => item.cardId === card.id);
  assert.ok(notification);
  assert.equal(notification.actorName, "Kanera");
  assert.equal(notification.actorAvatarUrl, null);
  assert.equal(notification.activity?.actorKind, "system");
});

void test("checklist-completion automation suppresses notifications for the user who completed the final item", async () => {
  const f = await setupWorkspace("owner-automation-checklist-self-notification@example.com");
  const member = await addWorkspaceMember(f, "member-automation-checklist-self-notification@example.com", "Member");
  const other = await addWorkspaceMember(f, "other-automation-checklist-self-notification@example.com", "Other");

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "all_checklist_items_complete",
      actions: [{ type: "set_completion", config: { completed: true } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const [card] = await db
    .insert(cards)
    .values({ boardId: f.board.id, listId: f.list.id, title: "Checklist ship", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  await db.insert(cardAssignees).values([
    { cardId: card.id, userId: member.user.id },
    { cardId: card.id, userId: other.user.id },
  ]);
  await db.insert(cardWatchers).values({ cardId: card.id, userId: member.user.id });
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, title: "Prep", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const [item] = await db
    .insert(cardChecklistItems)
    .values({ checklistId: checklist.id, text: "Only item", position: "1000.0000000000" })
    .returning();
  assert.ok(item);

  const completed = await f.app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`,
    headers: member.auth,
    payload: { completed: true },
  });
  assert.equal(completed.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({ userId: notifications.userId, action: activityEvents.action })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.action, "completed")));
  assert.equal(rows.some((row) => row.userId === member.user.id), false);
  assert.equal(rows.some((row) => row.userId === other.user.id), true);
});

void test("move-to-list automation notifies assignees but not watchers", async () => {
  const f = await setupWorkspace("owner-automation-move-assignee-notifications@example.com");
  const member = await addWorkspaceMember(f, "member-automation-move-assignee-notifications@example.com", "Member");
  const other = await addWorkspaceMember(f, "other-automation-move-assignee-notifications@example.com", "Other");
  const cardWatcher = await addWorkspaceMember(f, "card-watcher-automation-move-assignee-notifications@example.com", "Card Watcher");
  const boardWatcher = await addWorkspaceMember(f, "board-watcher-automation-move-assignee-notifications@example.com", "Board Watcher");
  const [triggerList] = await db
    .insert(lists)
    .values({ workspaceId: f.workspace.id, name: "Review", position: "2000.0000000000" })
    .returning();
  const [targetList] = await db
    .insert(lists)
    .values({ workspaceId: f.workspace.id, name: "Done", position: "3000.0000000000" })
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
    .values({ boardId: f.board.id, listId: f.list.id, title: "Move by automation", position: "1000.0000000000", createdById: f.user.id })
    .returning();
  assert.ok(card);
  await db.insert(cardAssignees).values([
    { cardId: card.id, userId: member.user.id },
    { cardId: card.id, userId: other.user.id },
  ]);
  await db.insert(cardWatchers).values({ cardId: card.id, userId: cardWatcher.user.id });
  await db.insert(boardWatchers).values({ boardId: f.board.id, userId: boardWatcher.user.id });

  const moved = await f.app.inject({
    method: "POST",
    url: `/cards/${card.id}/move`,
    headers: member.auth,
    payload: { listId: triggerList.id, beforeCardId: null },
  });
  assert.equal(moved.statusCode, 200);
  await waitForNotificationFanoutForTests();

  const rows = await db
    .select({ userId: notifications.userId, action: activityEvents.action, reason: notifications.reason, payload: activityEvents.payload })
    .from(notifications)
    .innerJoin(activityEvents, eq(activityEvents.id, notifications.activityId))
    .where(and(eq(notifications.cardId, card.id), eq(activityEvents.action, "moved")));
  const automationRows = rows.filter((row) => Boolean((row.payload as { automationActionId?: string }).automationActionId));
  assert.equal(automationRows.length, 1);
  assert.equal(automationRows[0]?.userId, other.user.id);
  assert.equal(automationRows[0]?.action, "moved");
  assert.equal(automationRows[0]?.reason, "assigned");
});

void test("assignee automation suppresses assignment email for the triggering user only", async () => {
  const f = await setupWorkspace("owner-automation-assignment-self-email@example.com");
  const member = await addWorkspaceMember(f, "member-automation-assignment-self-email@example.com", "Member");
  const other = await addWorkspaceMember(f, "other-automation-assignment-self-email@example.com", "Other");

  const automation = await f.app.inject({
    method: "POST",
    url: `/workspaces/${f.workspace.id}/automations`,
    headers: f.auth,
    payload: {
      enabled: true,
      triggerType: "card_enters_list",
      triggerListId: f.list.id,
      applyOnCreate: true,
      applyOnMove: false,
      actions: [{ type: "add_assignees", config: { userIds: [member.user.id, other.user.id] } }],
    },
  });
  assert.equal(automation.statusCode, 201);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.board.id}/lists/${f.list.id}/cards`,
    headers: member.auth,
    payload: { title: "Assign by automation" },
  });
  assert.equal(created.statusCode, 201);

  const rows = await db
    .select()
    .from(emailQueue)
    .where(and(eq(emailQueue.type, "card_assigned"), inArray(emailQueue.toEmail, [member.user.email, other.user.email])));
  assert.deepEqual(rows.map((row) => row.toEmail), [other.user.email]);
});
