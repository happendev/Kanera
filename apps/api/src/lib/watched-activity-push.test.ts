import assert from "node:assert/strict";
import { test } from "node:test";
import type { NotificationRow } from "@kanera/shared/dto";
import { watchedActivityPushPayload } from "./watched-activity-push.js";

const WEB_ORIGIN = "https://app.kanera.test";

function row(overrides: Partial<NotificationRow> = {}): NotificationRow {
  return {
    id: "notification-1",
    userId: "user-1",
    clientId: "client-1",
    activityId: "activity-1",
    cardId: "card-1",
    checklistItemId: null,
    listId: "list-1",
    boardId: "board-1",
    workspaceId: "workspace-1",
    reason: "watching",
    readAt: null,
    createdAt: new Date("2026-08-20T09:00:00.000Z"),
    activity: {
      entityType: "card",
      action: "moved",
      payload: {},
      actorKind: "user",
      actorId: "actor-1",
    },
    actorName: "Dylan",
    cardTitle: "Prepare release",
    cardKey: "PROJ-12",
    organisationKey: "0A1B2C3D4E5F6071",
    listName: "In Progress",
    boardName: "Delivery",
    ...overrides,
  } as NotificationRow;
}

void test("a missing actor and card title still produce a sendable notification", () => {
  const payload = watchedActivityPushPayload(row({ actorName: null, cardTitle: null }), WEB_ORIGIN, "en-GB");
  assert.equal(payload.title, "Delivery");
  assert.equal(payload.body, "Someone moved this card to In Progress");
});
