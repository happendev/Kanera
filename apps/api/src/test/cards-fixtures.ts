import "./setup.integration.js";
import { boards, cards, checklistTemplateItems, checklistTemplates, eventOutbox, lists } from "@kanera/shared/schema";
import { asc, desc, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { db } from "../db.js";
import { buildIntegrationServer } from "./integration.js";
import { signupOwner } from "./api-fixtures.js";

export async function waitForBoardOutboxEvents(boardId: string, eventTypes: string[]) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const rows = await db
      .select({ eventType: eventOutbox.eventType, payload: eventOutbox.payload })
      .from(eventOutbox)
      .where(eq(eventOutbox.boardId, boardId))
      // Rebalance-before-move is a product invariant. uuidv7 IDs can tie-break differently for
      // same-millisecond fire-and-forget inserts, so assert the persisted emission order instead.
      .orderBy(asc(eventOutbox.createdAt), asc(eventOutbox.id));
    if (eventTypes.every((eventType) => rows.some((row) => row.eventType === eventType))) return rows;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return db
    .select({ eventType: eventOutbox.eventType, payload: eventOutbox.payload })
    .from(eventOutbox)
    .where(eq(eventOutbox.boardId, boardId))
    .orderBy(asc(eventOutbox.createdAt), asc(eventOutbox.id));
}

export async function seedChecklistTemplateApplyFixture(testName: string) {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: `Acme ${testName}`, email: `owner-${testName}@example.com`, displayName: "Owner" });

  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
    payload: { name: "Delivery" },
  });
  assert.equal(workspaceCreated.statusCode, 201);
  const workspace = workspaceCreated.json<{ id: string; cardKeyPrefix: string }>();
  assert.equal(workspace.cardKeyPrefix, "DELIVERY");
  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Board", position: "1000.0000000000" })
    .returning();
  assert.ok(board);
  const [card] = await db
    .insert(cards)
    .values({ listId: list.id, boardId: board.id, title: "Manual template card", position: "1000.0000000000", createdById: user.id })
    .returning();
  assert.ok(card);

  async function createTemplate(title: string, items: string[], archivedAt: Date | null = null) {
    const [last] = await db.select().from(checklistTemplates).where(eq(checklistTemplates.workspaceId, workspace.id)).orderBy(desc(checklistTemplates.position)).limit(1);
    const [template] = await db
      .insert(checklistTemplates)
      .values({
        workspaceId: workspace.id,
        title,
        position: last ? (Number(last.position) + 1000).toFixed(10) : "1000.0000000000",
        archivedAt,
      })
      .returning();
    assert.ok(template);
    if (items.length > 0) {
      await db.insert(checklistTemplateItems).values(items.map((text, index) => ({
        templateId: template.id,
        text,
        position: ((index + 1) * 1000).toFixed(10),
      })));
    }
    return template;
  }

  return { app, auth, workspace, board, card, createTemplate };
}

export async function seedDescriptionActivityPayloadFixture(testName: string) {
  const app = await buildIntegrationServer();
  const { user, auth: auth } = await signupOwner(app, { orgName: `Acme ${testName}`, email: `owner-${testName}@example.com`, displayName: "Owner" });
  const workspaceCreated = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: auth,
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
    .values({
      listId: list.id,
      boardId: board.id,
      title: "Original title",
      description: "Original description",
      position: "1000.0000000000",
      createdById: user.id,
    })
    .returning();
  assert.ok(card);
  return { app, auth, card };
}
