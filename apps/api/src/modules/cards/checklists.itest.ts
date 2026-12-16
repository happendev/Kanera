import "../../test/setup.integration.js";
import { insertTestUsers } from "../../test/user-fixtures.js";
import { ACTIVITY_ACTION, activityEvents, boardMembers, boards, cardChecklistItems, cardChecklists, cardChecklistTemplateApplications, cardSummaryView, cards, cardAssignees, cardWatchers, checklistTemplates, lists, notifications, workspaceMembers } from "@kanera/shared/schema";
import { and, asc, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db } from "../../db.js";
import { waitForNotificationFanoutForTests } from "../../lib/notifications.js";
import { buildIntegrationServer } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";
import { seedChecklistTemplateApplyFixture, seedDescriptionActivityPayloadFixture, waitForBoardOutboxEvents } from "../../test/cards-fixtures.js";

async function seedChecklistCompletionFixture(testName: string) {
  const app = await buildIntegrationServer();
  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: `Acme ${testName}`, email: `owner-${testName}@example.com`, displayName: "Owner" });
  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: ownerAuth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Release", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const cardId = card.id;
  const [otherActor, watcher] = await insertTestUsers(db, [
      { clientId: user.clientId, email: `other-${testName}@example.com`, passwordHash: "x", displayName: "Other actor" },
      { clientId: user.clientId, email: `watcher-${testName}@example.com`, passwordHash: "x", displayName: "Watcher" },
    ])
    .returning();
  assert.ok(otherActor);
  assert.ok(watcher);
  await db.insert(workspaceMembers).values([
    { workspaceId: workspace.id, userId: otherActor.id, role: "member" },
    { workspaceId: workspace.id, userId: watcher.id, role: "member" },
  ]);
  await db.insert(boardMembers).values({ boardId: board.id, userId: otherActor.id, role: "editor" });
  await db.insert(cardWatchers).values({ cardId: card.id, userId: watcher.id });
  const otherAuth = { authorization: `Bearer ${app.jwt.sign({ sub: otherActor.id, cid: user.clientId, role: "member" })}` };

  async function createChecklist(title: string, itemTexts: string[], parentItemId: string | null = null) {
    const [checklist] = await db
      .insert(cardChecklists)
      .values({ cardId, parentItemId, title, position: "1000.0000000000" })
      .returning();
    assert.ok(checklist);
    const items = itemTexts.length > 0
      ? await db
        .insert(cardChecklistItems)
        .values(itemTexts.map((text, index) => ({ checklistId: checklist.id, text, position: `${(index + 1) * 1000}.0000000000` })))
        .returning()
      : [];
    return { checklist, items };
  }

  async function setCompleted(auth: typeof ownerAuth, checklistId: string, itemId: string, completed: boolean) {
    const response = await app.inject({
      method: "PATCH",
      url: `/cards/${cardId}/checklists/${checklistId}/items/${itemId}`,
      headers: auth,
      payload: { completed },
    });
    assert.equal(response.statusCode, 200);
    await waitForNotificationFanoutForTests();
  }

  return { app, ownerAuth, otherAuth, board, card, watcher, createChecklist, setCompleted };
}

void test("card detail can manually apply active workspace checklist templates once", async () => {
  const f = await seedChecklistTemplateApplyFixture("manual-checklist-template-apply");
  const template = await f.createTemplate("Definition of Done", ["Test", "Ship"]);
  const archivedTemplate = await f.createTemplate("Archived checklist", ["Hidden"], new Date());

  const otherWorkspaceCreated = await f.app.inject({
    method: "POST",
    url: "/workspaces",
    headers: f.auth,
    payload: { name: "Other workspace" },
  });
  assert.equal(otherWorkspaceCreated.statusCode, 201);
  const otherWorkspace = otherWorkspaceCreated.json<{ id: string }>();
  const [otherTemplate] = await db
    .insert(checklistTemplates)
    .values({ workspaceId: otherWorkspace.id, title: "Other workspace checklist", position: "1000.0000000000" })
    .returning();
  assert.ok(otherTemplate);

  const applied = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklist-templates/apply`,
    headers: f.auth,
    payload: { templateIds: [template.id, archivedTemplate.id, otherTemplate.id] },
  });
  assert.equal(applied.statusCode, 200);
  const body = applied.json<{ checklists: { id: string; title: string; items: { text: string; position: string }[] }[]; skippedTemplateIds: string[] }>();
  assert.deepEqual(body.checklists.map((checklist) => checklist.title), ["Definition of Done"]);
  assert.deepEqual(body.checklists[0]?.items.map((item) => item.text), ["Test", "Ship"]);
  assert.deepEqual(body.skippedTemplateIds.sort(), [archivedTemplate.id, otherTemplate.id].sort());

  const seededChecklists = await db.select().from(cardChecklists).where(eq(cardChecklists.cardId, f.card.id));
  assert.equal(seededChecklists.length, 1);
  const seededItems = await db
    .select({ text: cardChecklistItems.text })
    .from(cardChecklistItems)
    .where(inArray(cardChecklistItems.checklistId, seededChecklists.map((checklist) => checklist.id)))
    .orderBy(asc(cardChecklistItems.position));
  assert.deepEqual(seededItems.map((item) => item.text), ["Test", "Ship"]);

  const detail = await f.app.inject({
    method: "GET",
    url: `/cards/${f.card.id}/detail`,
    headers: f.auth,
  });
  assert.equal(detail.statusCode, 200);
  assert.deepEqual(detail.json<{ appliedChecklistTemplateIds: string[] }>().appliedChecklistTemplateIds, [template.id]);

  const secondApply = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklist-templates/apply`,
    headers: f.auth,
    payload: { templateIds: [template.id] },
  });
  assert.equal(secondApply.statusCode, 200);
  assert.deepEqual(secondApply.json<{ checklists: unknown[]; skippedTemplateIds: string[] }>(), {
    checklists: [],
    skippedTemplateIds: [template.id],
  });

  const checklistsAfterSecondApply = await db.select().from(cardChecklists).where(eq(cardChecklists.cardId, f.card.id));
  assert.equal(checklistsAfterSecondApply.length, 1);
  const ledger = await db.select().from(cardChecklistTemplateApplications).where(eq(cardChecklistTemplateApplications.cardId, f.card.id));
  assert.deepEqual(ledger.map((row) => row.templateId), [template.id]);

  const activity = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, f.card.id), eq(activityEvents.action, "checklist:created")));
  assert.equal(activity.length, 1);
  assert.equal((activity[0]?.payload as { fromTemplateId?: string } | undefined)?.fromTemplateId, template.id);

  // Routes enqueue durable broadcasts asynchronously; wait for persistence before checking
  // exactly-once template application, just as the other outbox assertions in this suite do.
  const outboxRows = (await waitForBoardOutboxEvents(f.board.id, ["card:checklist:created"]))
    .filter((row) => row.eventType === "card:checklist:created");
  assert.equal(outboxRows.length, 1);
  assert.equal((outboxRows[0]?.payload as { cardId?: string } | undefined)?.cardId, f.card.id);
});

void test("a checklist created with sub-checklists shows one feed row and keeps hidden audit rows for the sub-checklists", async () => {
  const f = await seedChecklistTemplateApplyFixture("nested-checklist-feed");
  const created = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists`,
    headers: f.auth,
    payload: {
      title: "Migration phases",
      items: [
        { text: "Phase 0", subChecklists: [{ title: "Phase 0", items: [{ text: "Audit" }] }] },
        { text: "Phase 1", subChecklists: [{ title: "Phase 1", items: [{ text: "Move" }, { text: "Verify" }] }] },
      ],
    },
  });
  assert.equal(created.statusCode, 201);

  const rows = await db
    .select({ feedVisible: activityEvents.feedVisible, payload: activityEvents.payload })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, f.card.id), eq(activityEvents.action, ACTIVITY_ACTION.CHECKLIST_CREATED)));
  const titlesBy = (visible: boolean) => rows
    .filter((row) => row.feedVisible === visible)
    .map((row) => (row.payload as { title: string }).title)
    .sort();
  assert.deepEqual(titlesBy(true), ["Migration phases"]);
  assert.deepEqual(titlesBy(false), ["Phase 0", "Phase 1"]);

  const feed = await f.app.inject({ method: "GET", url: `/boards/${f.board.id}/activity`, headers: f.auth });
  assert.equal(feed.statusCode, 200);
  // The app API returns the feed page as a bare array (the public API wraps it with a cursor).
  const feedTitles = feed.json<Array<{ type: string; data: { action?: string; payload?: { title?: string } } }>>()
    .filter((entry) => entry.data.action === ACTIVITY_ACTION.CHECKLIST_CREATED)
    .map((entry) => entry.data.payload?.title);
  assert.deepEqual(feedTitles, ["Migration phases"]);
});

void test("a sub-checklist added on its own records the text of the item it belongs to", async () => {
  const f = await seedChecklistTemplateApplyFixture("sub-checklist-parent-text");
  const top = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists`,
    headers: f.auth,
    payload: { title: "Launch", items: [{ text: "Ship it" }] },
  });
  assert.equal(top.statusCode, 201);
  const topChecklist = top.json<{ id: string; items: Array<{ id: string }> }>();

  const sub = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists`,
    headers: f.auth,
    payload: { title: "Steps", parentItemId: topChecklist.items[0]!.id },
  });
  assert.equal(sub.statusCode, 201);
  const subChecklist = sub.json<{ id: string }>();

  const rows = await db
    .select({ payload: activityEvents.payload, feedVisible: activityEvents.feedVisible })
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, f.card.id), eq(activityEvents.action, ACTIVITY_ACTION.CHECKLIST_CREATED)));
  const payloadFor = (checklistId: string) => rows.find((row) => (row.payload as { checklistId: string }).checklistId === checklistId);
  assert.deepEqual(payloadFor(subChecklist.id), {
    feedVisible: true,
    payload: { checklistId: subChecklist.id, parentItemId: topChecklist.items[0]!.id, parentItemText: "Ship it", title: "Steps" },
  });
  // A top-level checklist has no item to name.
  assert.equal((payloadFor(topChecklist.id)?.payload as { parentItemText?: string }).parentItemText, undefined);
});

void test("checklist item details create one level of nested checklists and reject deeper nesting", async () => {
  const f = await seedChecklistTemplateApplyFixture("nested-checklist-depth");
  const topLevelResponse = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists`,
    headers: f.auth,
    payload: { title: "Top level" },
  });
  assert.equal(topLevelResponse.statusCode, 201);
  const topLevel = topLevelResponse.json<{ id: string; parentItemId: string | null }>();
  assert.equal(topLevel.parentItemId, null);

  const parentItemResponse = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists/${topLevel.id}/items`,
    headers: f.auth,
    payload: { text: "Open my detail" },
  });
  assert.equal(parentItemResponse.statusCode, 201);
  const parentItem = parentItemResponse.json<{ id: string }>();

  const nestedResponse = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists`,
    headers: f.auth,
    payload: { title: "Nested", parentItemId: parentItem.id },
  });
  assert.equal(nestedResponse.statusCode, 201);
  const nested = nestedResponse.json<{ id: string; parentItemId: string | null }>();
  assert.equal(nested.parentItemId, parentItem.id);

  const nestedItemResponse = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists/${nested.id}/items`,
    headers: f.auth,
    payload: { text: "Leaf item" },
  });
  assert.equal(nestedItemResponse.statusCode, 201);
  const nestedItem = nestedItemResponse.json<{ id: string }>();

  const nestedMetadata = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.card.id}/checklists/${nested.id}/items/${nestedItem.id}`,
    headers: f.auth,
    payload: { dueDateLocalDate: "2026-08-01" },
  });
  assert.equal(nestedMetadata.statusCode, 400);

  const [summaryBeforeToggle] = await db
    .select({ done: cardSummaryView.checklistDoneCount, total: cardSummaryView.checklistTotalCount })
    .from(cardSummaryView)
    .where(eq(cardSummaryView.id, f.card.id));
  assert.deepEqual(summaryBeforeToggle, { done: 0, total: 1 });

  const toggledNestedItem = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.card.id}/checklists/${nested.id}/items/${nestedItem.id}`,
    headers: f.auth,
    payload: { completed: true },
  });
  assert.equal(toggledNestedItem.statusCode, 200);
  const [summaryAfterToggle] = await db
    .select({ done: cardSummaryView.checklistDoneCount, total: cardSummaryView.checklistTotalCount })
    .from(cardSummaryView)
    .where(eq(cardSummaryView.id, f.card.id));
  assert.deepEqual(summaryAfterToggle, { done: 0, total: 1 });

  const crossGroupMove = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists/${nested.id}/move`,
    headers: f.auth,
    payload: { afterChecklistId: topLevel.id },
  });
  assert.equal(crossGroupMove.statusCode, 400);

  const crossGroupItemMove = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists/${topLevel.id}/items/${parentItem.id}/move`,
    headers: f.auth,
    payload: { checklistId: nested.id, afterItemId: null },
  });
  assert.equal(crossGroupItemMove.statusCode, 400);

  const described = await f.app.inject({
    method: "PATCH",
    url: `/cards/${f.card.id}/checklists/${topLevel.id}/items/${parentItem.id}`,
    headers: f.auth,
    payload: { description: "More **context**" },
  });
  assert.equal(described.statusCode, 200);
  assert.equal(described.json<{ description: string | null }>().description, "More **context**");

  const tooDeep = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists`,
    headers: f.auth,
    payload: { title: "Too deep", parentItemId: nestedItem.id },
  });
  assert.equal(tooDeep.statusCode, 400);

  const detail = await f.app.inject({ method: "GET", url: `/cards/${f.card.id}/detail`, headers: f.auth });
  assert.equal(detail.statusCode, 200);
  const checklists = detail.json<{ checklists: { id: string; parentItemId: string | null; items: { id: string; description: string | null }[] }[] }>().checklists;
  assert.equal(checklists.find((checklist) => checklist.id === nested.id)?.parentItemId, parentItem.id);
  assert.equal(checklists.find((checklist) => checklist.id === nested.id)?.items[0]?.description, null);
  const descriptionActivities = await db
    .select()
    .from(activityEvents)
    .where(and(
      eq(activityEvents.entityId, f.card.id),
      eq(activityEvents.action, ACTIVITY_ACTION.CHECKLIST_ITEM_DESCRIPTION_SET),
    ));
  assert.equal(descriptionActivities.length, 1);

  const deletedParent = await f.app.inject({
    method: "DELETE",
    url: `/cards/${f.card.id}/checklists/${topLevel.id}/items/${parentItem.id}`,
    headers: f.auth,
  });
  assert.equal(deletedParent.statusCode, 204);
  assert.equal(await db.$count(cardChecklists, eq(cardChecklists.id, nested.id)), 0);
  assert.equal(await db.$count(cardChecklistItems, eq(cardChecklistItems.id, nestedItem.id)), 0);
});

void test("reopening a recently completed checklist hides its activity across actors while adding an item preserves history", async () => {
  const f = await seedChecklistCompletionFixture("checklist-completion-reopen");
  const { checklist, items } = await f.createChecklist("Launch tasks", ["Prepare", "Ship"]);
  const [first, last] = items;
  assert.ok(first);
  assert.ok(last);
  await db
    .update(cardChecklistItems)
    .set({ completedAt: new Date() })
    .where(eq(cardChecklistItems.id, first.id));

  await f.setCompleted(f.ownerAuth, checklist.id, last.id, true);
  const [firstCompletion] = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, f.card.id), eq(activityEvents.coalesceKey, `checklist:${checklist.id}:completed`)));
  assert.ok(firstCompletion);
  assert.equal(firstCompletion.feedVisible, true);
  assert.equal(await db.$count(notifications, eq(notifications.activityId, firstCompletion.id)), 1);

  await f.setCompleted(f.otherAuth, checklist.id, first.id, false);
  const [retractedCompletion] = await db
    .select()
    .from(activityEvents)
    .where(eq(activityEvents.id, firstCompletion.id));
  assert.ok(retractedCompletion);
  assert.equal(retractedCompletion.feedVisible, false);
  assert.equal(await db.$count(notifications, eq(notifications.activityId, firstCompletion.id)), 0);
  const deletionEvents = await waitForBoardOutboxEvents(f.board.id, ["card:feedItem:deleted"]);
  const deletion = deletionEvents.find((row) => row.eventType === "card:feedItem:deleted");
  assert.equal((deletion?.payload as { itemId?: string } | undefined)?.itemId, firstCompletion.id);

  await f.setCompleted(f.ownerAuth, checklist.id, first.id, true);
  const [currentCompletion] = await db
    .select()
    .from(activityEvents)
    .where(and(
      eq(activityEvents.entityId, f.card.id),
      eq(activityEvents.coalesceKey, `checklist:${checklist.id}:completed`),
      eq(activityEvents.feedVisible, true),
    ));
  assert.ok(currentCompletion);
  assert.notEqual(currentCompletion.id, firstCompletion.id);

  const added = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists/${checklist.id}/items`,
    headers: f.ownerAuth,
    payload: { text: "Announce" },
  });
  assert.equal(added.statusCode, 201);
  const addedItem = added.json<{ id: string }>();
  assert.equal((await db.select({ feedVisible: activityEvents.feedVisible }).from(activityEvents).where(eq(activityEvents.id, currentCompletion.id)))[0]?.feedVisible, true);
  assert.equal(await db.$count(notifications, eq(notifications.activityId, currentCompletion.id)), 1);

  await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.activityId, currentCompletion.id));
  await f.setCompleted(f.ownerAuth, checklist.id, addedItem.id, true);
  const [refreshedCompletion] = await db
    .select()
    .from(activityEvents)
    .where(eq(activityEvents.id, currentCompletion.id));
  assert.ok(refreshedCompletion);
  assert.equal(refreshedCompletion.feedVisible, true);
  assert.equal(refreshedCompletion.coalescedCount, 2);
  const [refreshedNotification] = await db
    .select({ readAt: notifications.readAt })
    .from(notifications)
    .where(eq(notifications.activityId, currentCompletion.id));
  assert.ok(refreshedNotification);
  assert.equal(refreshedNotification.readAt, null);
});

void test("reopening after the checklist completion window preserves historical activity", async () => {
  const f = await seedChecklistCompletionFixture("expired-checklist-completion-reopen");
  const { checklist, items } = await f.createChecklist("Historical completion", ["Done"]);
  const item = items[0];
  assert.ok(item);

  await f.setCompleted(f.ownerAuth, checklist.id, item.id, true);
  const [completion] = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, f.card.id), eq(activityEvents.coalesceKey, `checklist:${checklist.id}:completed`)));
  assert.ok(completion);
  await db
    .update(activityEvents)
    .set({ coalescedUntil: new Date(Date.now() - 1_000) })
    .where(eq(activityEvents.id, completion.id));

  await f.setCompleted(f.ownerAuth, checklist.id, item.id, false);
  const [historicalCompletion] = await db
    .select({ feedVisible: activityEvents.feedVisible })
    .from(activityEvents)
    .where(eq(activityEvents.id, completion.id));
  assert.ok(historicalCompletion);
  assert.equal(historicalCompletion.feedVisible, true);
  assert.equal(await db.$count(notifications, eq(notifications.activityId, completion.id)), 1);
});

void test("assigning a checklist item does not add the user to card assignees but still notifies them", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Checklist Decouple", email: "owner-checklist-decouple@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: ownerAuth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  // Workspace members are assignable without explicit board membership.
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Parent card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, title: "Tasks", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const [item] = await db
    .insert(cardChecklistItems)
    .values({ checklistId: checklist.id, text: "Do the thing", position: "1000.0000000000" })
    .returning();
  assert.ok(item);

  const [assignee] = await insertTestUsers(db, { clientId: user.clientId, email: "assignee-checklist-decouple@example.com", passwordHash: "x", displayName: "Assignee" })
    .returning();
  assert.ok(assignee);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: assignee.id, role: "member" });
  // Only non-observer board members can be assigned work, including checklist items.
  await db.insert(boardMembers).values({ boardId: board.id, userId: assignee.id, role: "editor" });

  const patched = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`,
    headers: ownerAuth,
    payload: { assigneeId: assignee.id },
  });
  assert.equal(patched.statusCode, 200);

  // Decoupled: the checklist item carries the assignee, but the parent card's assignees are untouched.
  const [storedItem] = await db.select().from(cardChecklistItems).where(eq(cardChecklistItems.id, item.id)).limit(1);
  assert.equal(storedItem!.assigneeId, assignee.id);
  const cardAssigneeRows = await db.select().from(cardAssignees).where(eq(cardAssignees.cardId, card.id));
  assert.equal(cardAssigneeRows.length, 0);

  // The assignee still gets a direct "assigned" notification. syncDirectNotificationForActivity is
  // fire-and-forget, so poll briefly for it.
  let assignedNotification: { reason: string } | undefined;
  for (let attempt = 0; attempt < 40 && !assignedNotification; attempt += 1) {
    const rows = await db
      .select({ reason: notifications.reason })
      .from(notifications)
      .where(and(eq(notifications.cardId, card.id), eq(notifications.userId, assignee.id)));
    assignedNotification = rows[0];
    if (!assignedNotification) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(assignedNotification, "expected an assigned notification for the checklist assignee");
  assert.equal(assignedNotification!.reason, "assigned");
});

void test("bulk checklist item assignment updates all items and records one activity", async () => {
  const app = await buildIntegrationServer();

  const { user, auth: ownerAuth } = await signupOwner(app, { orgName: "Acme Checklist Bulk", email: "owner-checklist-bulk@example.com", displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: ownerAuth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string }>();
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Parent card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: card.id, title: "Tasks", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const insertedItems = await db
    .insert(cardChecklistItems)
    .values([
      { checklistId: checklist.id, text: "One", position: "1000.0000000000" },
      { checklistId: checklist.id, text: "Two", position: "2000.0000000000" },
      { checklistId: checklist.id, text: "Three", position: "3000.0000000000" },
    ])
    .returning();
  assert.equal(insertedItems.length, 3);

  const [assignee] = await insertTestUsers(db, { clientId: user.clientId, email: "assignee-checklist-bulk@example.com", passwordHash: "x", displayName: "Assignee" })
    .returning();
  assert.ok(assignee);
  await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: assignee.id, role: "member" });
  // Only non-observer board members can be assigned work, including checklist items.
  await db.insert(boardMembers).values({ boardId: board.id, userId: assignee.id, role: "editor" });

  const patched = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}/checklists/${checklist.id}/items/bulk`,
    headers: ownerAuth,
    payload: { assigneeId: assignee.id },
  });
  assert.equal(patched.statusCode, 200);
  const body = patched.json<{ items: { id: string; assigneeId: string | null }[] }>();
  assert.deepEqual(body.items.map((item) => item.id).sort(), insertedItems.map((item) => item.id).sort());
  assert.ok(body.items.every((item) => item.assigneeId === assignee.id));

  const storedItems = await db
    .select({ id: cardChecklistItems.id, assigneeId: cardChecklistItems.assigneeId })
    .from(cardChecklistItems)
    .where(eq(cardChecklistItems.checklistId, checklist.id));
  assert.equal(storedItems.length, 3);
  assert.ok(storedItems.every((item) => item.assigneeId === assignee.id));

  const activities = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), eq(activityEvents.action, ACTIVITY_ACTION.CHECKLIST_ITEM_ASSIGNEE_SET)));
  assert.equal(activities.length, 1);
  assert.equal((activities[0]!.payload as { bulk?: boolean; itemCount?: number }).bulk, true);
  assert.equal((activities[0]!.payload as { bulk?: boolean; itemCount?: number }).itemCount, 3);
});

void test("bulk checklist item creation validates atomically and preserves request order", async () => {
  const f = await seedDescriptionActivityPayloadFixture("bulk-checklist-item-create");
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: f.card.id, title: "Creative", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);

  const rejected = await f.app.inject({
    method: "POST",
    url: `/boards/${f.card.boardId}/checklist-items/bulk/create`,
    headers: f.auth,
    payload: { items: [
      { cardId: f.card.id, checklistId: checklist.id, text: "Script" },
      { cardId: f.card.id, checklistId: randomUUID(), text: "Edit" },
    ] },
  });
  assert.equal(rejected.statusCode, 404);
  assert.equal(await db.$count(cardChecklistItems, eq(cardChecklistItems.checklistId, checklist.id)), 0);

  const created = await f.app.inject({
    method: "POST",
    url: `/boards/${f.card.boardId}/checklist-items/bulk/create`,
    headers: f.auth,
    payload: { items: [
      { cardId: f.card.id, checklistId: checklist.id, text: "Script", description: "Draft the voiceover" },
      { cardId: f.card.id, checklistId: checklist.id, text: "Edit" },
    ] },
  });
  assert.equal(created.statusCode, 201);
  const result = created.json<{ created: number; items: Array<{ id: string; text: string; description: string | null; position: string }> }>();
  assert.equal(result.created, 2);
  assert.deepEqual(result.items.map((item) => item.text), ["Script", "Edit"]);
  assert.deepEqual(result.items.map((item) => item.description), ["Draft the voiceover", null]);
  assert.ok(Number(result.items[1]!.position) > Number(result.items[0]!.position));
  assert.equal(await db.$count(activityEvents, and(
    eq(activityEvents.entityId, f.card.id),
    eq(activityEvents.action, ACTIVITY_ACTION.CHECKLIST_ITEM_CREATED),
  )), 2);
  const events = await waitForBoardOutboxEvents(f.card.boardId, ["card:checklistItem:created"]);
  assert.equal(events.filter((event) => event.eventType === "card:checklistItem:created").length, 2);

  const concurrentResponses = await Promise.all(Array.from({ length: 8 }, (_, index) => f.app.inject({
    method: "POST",
    url: `/boards/${f.card.boardId}/checklist-items/bulk/create`,
    headers: f.auth,
    payload: { items: [{ cardId: f.card.id, checklistId: checklist.id, text: `Concurrent ${index}` }] },
  })));
  assert.ok(concurrentResponses.every((response) => response.statusCode === 201));
  const allItems = await db
    .select({ position: cardChecklistItems.position })
    .from(cardChecklistItems)
    .where(eq(cardChecklistItems.checklistId, checklist.id));
  assert.equal(new Set(allItems.map((item) => item.position)).size, allItems.length, "concurrent appends must have unique positions");

  await f.app.close();
});

void test("bulk checklist descriptions validate atomically, emit per-item events, and make retries no-ops", async () => {
  const f = await seedDescriptionActivityPayloadFixture("bulk-checklist-descriptions");
  const [checklist] = await db
    .insert(cardChecklists)
    .values({ cardId: f.card.id, title: "Creative", position: "1000.0000000000" })
    .returning();
  assert.ok(checklist);
  const [first, second] = await db
    .insert(cardChecklistItems)
    .values([
      { checklistId: checklist.id, text: "Script", position: "1000.0000000000" },
      { checklistId: checklist.id, text: "Edit", position: "2000.0000000000" },
    ])
    .returning();
  assert.ok(first && second);
  const updates = [
    { cardId: f.card.id, checklistId: checklist.id, itemId: first.id, description: "Script comment" },
    { cardId: f.card.id, checklistId: checklist.id, itemId: second.id, description: "Edit comment" },
  ];

  const rejected = await f.app.inject({
    method: "PATCH",
    url: `/boards/${f.card.boardId}/checklist-items/bulk/descriptions`,
    headers: f.auth,
    payload: { updates: [updates[0], { ...updates[1], checklistId: randomUUID() }] },
  });
  assert.equal(rejected.statusCode, 400);
  const afterRejected = await db.select().from(cardChecklistItems).where(inArray(cardChecklistItems.id, [first.id, second.id]));
  assert.ok(afterRejected.every((entry) => entry.description === null), "invalid batches must not partially write");

  const applied = await f.app.inject({
    method: "PATCH",
    url: `/boards/${f.card.boardId}/checklist-items/bulk/descriptions`,
    headers: f.auth,
    payload: { updates },
  });
  assert.equal(applied.statusCode, 200);
  const appliedBody = applied.json<{ updated: number; items: unknown[]; unchangedItemIds: string[] }>();
  assert.equal(appliedBody.updated, 2);
  assert.equal(appliedBody.items.length, 2);
  assert.deepEqual(appliedBody.unchangedItemIds, []);
  const afterApplied = await db.select().from(cardChecklistItems).where(inArray(cardChecklistItems.id, [first.id, second.id]));
  assert.deepEqual(new Map(afterApplied.map((entry) => [entry.id, entry.description])), new Map([
    [first.id, "Script comment"],
    [second.id, "Edit comment"],
  ]));
  assert.equal(await db.$count(activityEvents, and(
    eq(activityEvents.entityId, f.card.id),
    eq(activityEvents.action, ACTIVITY_ACTION.CHECKLIST_ITEM_DESCRIPTION_SET),
  )), 2);
  const events = await waitForBoardOutboxEvents(f.card.boardId, ["card:checklistItem:updated"]);
  assert.equal(events.filter((event) => event.eventType === "card:checklistItem:updated").length, 2);

  const retried = await f.app.inject({
    method: "PATCH",
    url: `/boards/${f.card.boardId}/checklist-items/bulk/descriptions`,
    headers: f.auth,
    payload: { updates },
  });
  assert.equal(retried.statusCode, 200);
  assert.deepEqual(retried.json<{ updated: number; items: unknown[]; unchangedItemIds: string[] }>(), {
    updated: 0,
    items: [],
    unchangedItemIds: [first.id, second.id],
  });

  await f.app.close();
});

void test("deleting a checklist publishes the badge counts it removes", async () => {
  // A viewer that never opened the card has no checklist detail to subtract from its progress
  // badge, so the realtime event must carry the deleted checklist's own item counts.
  const f = await seedChecklistTemplateApplyFixture("checklist-deleted-counts");
  const checklistResponse = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists`, headers: f.auth, payload: { title: "Steps" } });
  assert.equal(checklistResponse.statusCode, 201, checklistResponse.body);
  const checklist = checklistResponse.json<{ id: string }>();
  const itemIds: string[] = [];
  for (const text of ["one", "two", "three"]) {
    const response = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists/${checklist.id}/items`, headers: f.auth, payload: { text } });
    assert.equal(response.statusCode, 201, response.body);
    itemIds.push(response.json<{ id: string }>().id);
  }
  const completed = await f.app.inject({ method: "PATCH", url: `/cards/${f.card.id}/checklists/${checklist.id}/items/${itemIds[0]}`, headers: f.auth, payload: { completed: true } });
  assert.equal(completed.statusCode, 200, completed.body);
  // A nested checklist under item two: its items must not count toward the card badge.
  const nestedResponse = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists`, headers: f.auth, payload: { title: "Nested", parentItemId: itemIds[1] } });
  assert.equal(nestedResponse.statusCode, 201, nestedResponse.body);
  const nested = nestedResponse.json<{ id: string }>();
  const nestedItem = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists/${nested.id}/items`, headers: f.auth, payload: { text: "leaf" } });
  assert.equal(nestedItem.statusCode, 201, nestedItem.body);

  const deleted = await f.app.inject({ method: "DELETE", url: `/cards/${f.card.id}/checklists/${checklist.id}`, headers: f.auth });
  assert.equal(deleted.statusCode, 204, deleted.body);

  const rows = await waitForBoardOutboxEvents(f.board.id, ["card:checklist:deleted"]);
  const event = rows.find((row) => row.eventType === "card:checklist:deleted")?.payload as Record<string, unknown> | undefined;
  assert.ok(event);
  assert.deepEqual(
    { checklistId: event.checklistId, checklistParentItemId: event.checklistParentItemId, itemCount: event.itemCount, completedItemCount: event.completedItemCount },
    { checklistId: checklist.id, checklistParentItemId: null, itemCount: 3, completedItemCount: 1 },
  );
});

void test("converting a checklist item creates a card right below its card and moves the item's detail", async () => {
  const f = await seedChecklistTemplateApplyFixture("convert-item-to-card");
  // A neighbour below the source card: the new card must land between them, not at the list end.
  const [next] = await db.insert(cards).values({ listId: f.card.listId, boardId: f.board.id, title: "Next card", position: "2000.0000000000", createdById: f.card.createdById }).returning();
  assert.ok(next);
  // The item's assignee must be assignable on the board for the card to inherit them.
  await db.insert(boardMembers).values({ boardId: f.board.id, userId: f.card.createdById, role: "editor" }).onConflictDoNothing();
  const checklist = (await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists`, headers: f.auth, payload: { title: "Plan" } })).json<{ id: string }>();
  const kept = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists/${checklist.id}/items`, headers: f.auth, payload: { text: "Stays here" } });
  assert.equal(kept.statusCode, 201, kept.body);
  const itemResponse = await f.app.inject({
    method: "POST",
    url: `/cards/${f.card.id}/checklists/${checklist.id}/items`,
    headers: f.auth,
    payload: { text: "Add WebP output", description: "Both lossy and lossless", assigneeId: f.card.createdById, dueDateLocalDate: "2026-12-20" },
  });
  assert.equal(itemResponse.statusCode, 201, itemResponse.body);
  const item = itemResponse.json<{ id: string }>();
  const nested = (await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists`, headers: f.auth, payload: { title: "Formats", parentItemId: item.id } })).json<{ id: string }>();
  const leaf = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklists/${nested.id}/items`, headers: f.auth, payload: { text: "Lossless" } });
  assert.equal(leaf.statusCode, 201, leaf.body);

  const converted = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklist-items/${item.id}/convert-to-card`, headers: f.auth, payload: {} });
  assert.equal(converted.statusCode, 201, converted.body);
  const card = converted.json<{ id: string; title: string; description: string | null; listId: string; position: string; dueDateLocalDate: string | null }>();
  assert.equal(card.title, "Add WebP output");
  assert.equal(card.description, "Both lossy and lossless");
  assert.equal(card.dueDateLocalDate, "2026-12-20");
  assert.equal(card.listId, f.card.listId);
  assert.ok(Number(card.position) > Number(f.card.position) && Number(card.position) < Number(next.position), `position ${card.position}`);
  assert.deepEqual(
    (await db.select({ userId: cardAssignees.userId }).from(cardAssignees).where(eq(cardAssignees.cardId, card.id))).map((row) => row.userId),
    [f.card.createdById],
  );

  // The item is gone from the source; its nested checklist is now a top-level checklist of the new card.
  const sourceItems = await db.select({ id: cardChecklistItems.id }).from(cardChecklistItems).where(eq(cardChecklistItems.checklistId, checklist.id));
  assert.deepEqual(sourceItems.map((row) => row.id), [kept.json<{ id: string }>().id]);
  const [moved] = await db.select().from(cardChecklists).where(eq(cardChecklists.id, nested.id));
  assert.deepEqual({ cardId: moved?.cardId, parentItemId: moved?.parentItemId }, { cardId: card.id, parentItemId: null });

  const rows = await waitForBoardOutboxEvents(f.board.id, ["card:checklistItem:deleted", "card:created", "card:checklist:created"]);
  const order = rows.map((row) => row.eventType).filter((type) => ["card:checklistItem:deleted", "card:created"].includes(type));
  assert.deepEqual(order.slice(-2), ["card:checklistItem:deleted", "card:created"]);
  const created = rows.filter((row) => row.eventType === "card:checklist:created").at(-1)?.payload as { cardId: string; checklist: { id: string; items: unknown[] } } | undefined;
  assert.deepEqual({ cardId: created?.cardId, id: created?.checklist.id, items: created?.checklist.items.length }, { cardId: card.id, id: nested.id, items: 1 });

  const again = await f.app.inject({ method: "POST", url: `/cards/${f.card.id}/checklist-items/${item.id}/convert-to-card`, headers: f.auth, payload: {} });
  assert.equal(again.statusCode, 404, again.body);
});
