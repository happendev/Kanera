import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgres://kanera_test:kanera_test@localhost:55433/kanera_test";
process.env.JWT_SECRET = "test-jwt-secret-with-enough-length";
process.env.MEDIA_SIGNING_SECRET = "test-media-secret-with-at-least-thirty-two-chars";
process.env.API_PUBLIC_URL = "http://api.test";
process.env.WEB_ORIGIN = "http://web.test";

void test("card summaries prefer generated PNG thumbnails so transparency survives first render", async () => {
  const { toWireCardSummary } = await import("./card-summary.js");
  const summary = toWireCardSummary({
    id: "card-1",
    workspaceId: "workspace-1",
    organisationKey: "0123456789ABCDEF",
    number: 1,
    key: "TEST-1",
    listId: "list-1",
    boardId: "board-1",
    title: "Transparent cover",
    position: "1000.0000000000",
    dueDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    startDateLocalDate: null,
    completedAt: null,
    archivedAt: null,
    coverAttachmentId: "attachment-1",
    inProgressSince: null,
    inProgressSeconds: 0,
    recurrence: null,
    createdAt: new Date("2026-07-06T00:00:00.000Z"),
    updatedAt: new Date("2026-07-06T00:00:00.000Z"),
    hasDescription: false,
    commentCount: 0,
    attachmentCount: 1,
    checklistDoneCount: 0,
    checklistTotalCount: 0,
    blockedByCount: 0,
    labelIds: [],
    assigneeIds: [],
    customFieldValues: [],
    coverUrl: "/api/media/client-1/cards/card-1/cover.png",
    coverThumbnailUrl: "/api/media/client-1/cards/card-1/cover-thumb.png",
    coverImageUrl: "/api/media/client-1/cards/card-1/cover-small.png",
    coverImageWidth: 1200,
    coverImageHeight: 600,
    coverImageColor: "#123456",
  }, "client-1");

  assert.match(new URL(summary.coverUrl!).pathname, /\/cover-thumb\.png$/);
  assert.deepEqual([summary.coverImageWidth, summary.coverImageHeight, summary.coverImageColor], [1200, 600, "#123456"]);
});

void test("serializeCompactCardSummariesJson signs media cover URLs and preserves non-media URLs", async () => {
  const { serializeCompactCardSummariesJson } = await import("./card-summary.js");
  const json = serializeCompactCardSummariesJson([
    { cardJson: '{"id":"c1","title":"With media cover"}', coverUrl: "/api/media/client-1/cards/c1/thumb.png" },
    { cardJson: '{"id":"c2","title":"With static cover"}', coverUrl: "/assets/perf/cover.svg" },
    { cardJson: '{"id":"c3","title":"No cover"}', coverUrl: null },
  ]);
  const parsed = JSON.parse(json) as { id: string; title: string; coverUrl?: string }[];
  assert.equal(parsed.length, 3);
  assert.match(new URL(parsed[0]!.coverUrl!).pathname, /\/api\/media\/client-1\/cards\/c1\/thumb\.png$/);
  assert.ok(new URL(parsed[0]!.coverUrl!).searchParams.get("t"));
  assert.equal(parsed[1]!.coverUrl, "/assets/perf/cover.svg");
  assert.equal("coverUrl" in parsed[2]!, false);
});
