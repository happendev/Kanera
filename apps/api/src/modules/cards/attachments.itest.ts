import "../../test/setup.integration.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { expandCardSummary, type CompactCardSummary } from "@kanera/shared/events";
import { activityEvents, boardMembers, boards, cardAttachments, cards, clients, lists } from "@kanera/shared/schema";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "../../db.js";
import { env } from "../../env.js";
import { getOrgStorageUsage } from "../../lib/entitlements.js";
import { buildPublicApiServer } from "../../public-api-server.js";
import { buildIntegrationServer, testUploadsDir } from "../../test/integration.js";
import { signupOwner } from "../../test/api-fixtures.js";

async function setupCard() {
  const app = await buildIntegrationServer();

  const { accessToken, user } = await signupOwner(app, { orgName: "Acme", email: "owner@example.com", displayName: "Owner" });

  const created = await app.inject({
    method: "POST",
    url: "/workspaces",
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Delivery" },
  });
  assert.equal(created.statusCode, 201);
  const workspace = created.json<{ id: string }>();

  const [list] = await db.select().from(lists).where(eq(lists.workspaceId, workspace.id)).limit(1);
  assert.ok(list);
  const [board] = await db
    .insert(boards)
    .values({ workspaceId: workspace.id, name: "Roadmap", position: "1000.0000000000" })
    .returning();
  const [card] = await db
    .insert(cards)
    .values({
      listId: list!.id,
      boardId: board!.id,
      title: "Inline images",
      position: "1000.0000000000",
      createdById: user.id,
    })
    .returning();

  return { app, accessToken, user, workspace, list: list!, board: board!, card: card! };
}

function svgForm(fileName: string) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>',
    ], { type: "image/svg+xml" }),
    fileName,
  );
  return form;
}

function textForm(fileName: string, body: string) {
  const form = new FormData();
  form.append("file", new Blob([body], { type: "text/plain" }), fileName);
  return form;
}

function markdownForm(fileName: string, body: string) {
  const form = new FormData();
  form.append("file", new Blob([body], { type: "text/markdown" }), fileName);
  return form;
}

async function pngForm(fileName: string, width: number, height: number) {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 20, g: 120, b: 180 } },
  }).png().toBuffer();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buffer)], { type: "image/png" }), fileName);
  return form;
}

function animatedGifForm(fileName: string) {
  const buffer = Buffer.from(
    "R0lGODlhAgACAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAAAAAACH/C0ltYWdlTWFnaWNrDmdhbW1hPTAuNDU0NTQ1ACwAAAAAAgACAAACAoRRACH5BAAKAAAAIf8LSW1hZ2VNYWdpY2sOZ2FtbWE9MC40NTQ1NDUALAAAAAACAAIAgAAA/wAAAAIChFEAOw==",
    "base64",
  );
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buffer)], { type: "image/gif" }), fileName);
  return form;
}

function mediaPath(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname.replace(/^\/api/, "")}${parsed.search}`;
}

void test("rapid attachment add/remove activity collapses out of the card feed", async () => {
  const { app, accessToken, card } = await setupCard();
  const inactiveAt = new Date("2025-01-01T00:00:00.000Z");
  await db.update(cards).set({ updatedAt: inactiveAt }).where(eq(cards.id, card.id));

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: textForm("discarded.txt", "temporary"),
  });
  assert.equal(upload.statusCode, 201, upload.body);
  const attachment = upload.json<{ id: string }>();
  const [afterUpload] = await db.select({ updatedAt: cards.updatedAt }).from(cards).where(eq(cards.id, card.id));
  assert.ok(afterUpload!.updatedAt > inactiveAt, "uploading an attachment should count as card activity");

  await db.update(cards).set({ updatedAt: inactiveAt }).where(eq(cards.id, card.id));

  const remove = await app.inject({
    method: "DELETE",
    url: `/cards/${card.id}/attachments/${attachment.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(remove.statusCode, 204, remove.body);
  const [afterRemove] = await db.select({ updatedAt: cards.updatedAt }).from(cards).where(eq(cards.id, card.id));
  assert.ok(afterRemove!.updatedAt > inactiveAt, "removing an attachment should count as card activity");

  const rows = await db
    .select()
    .from(activityEvents)
    .where(and(eq(activityEvents.entityId, card.id), eq(activityEvents.coalesceKey, `attachment:${attachment.id}`)));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.action, "attachment_removed");
  assert.equal(rows[0]!.feedVisible, false);
  assert.equal(rows[0]!.coalescedCount, 2);
});

void test("Markdown files can be uploaded and served as card attachments", async () => {
  const { app, accessToken, card } = await setupCard();
  const body = "# Agent plan\n\n- Inspect inputs\n- Ship output";

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: markdownForm("plan.md", body),
  });

  assert.equal(upload.statusCode, 201, upload.body);
  const attachment = upload.json<{ fileName: string; mimeType: string; url: string }>();
  assert.equal(attachment.fileName, "plan.md");
  assert.equal(attachment.mimeType, "text/markdown");

  const media = await app.inject({ method: "GET", url: mediaPath(attachment.url) });
  assert.equal(media.statusCode, 200);
  assert.equal(media.body, body);
});

void test("new image covers expose derivative metadata in internal attachment and board summaries", async () => {
  const { app, accessToken, card, board } = await setupCard();

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: await pngForm("wide-cover.png", 800, 400),
  });
  assert.equal(upload.statusCode, 201);
  const attachment = upload.json<{
    thumbnailUrl: string;
    coverImageWidth: number | null;
    coverImageHeight: number | null;
    coverImageColor: string | null;
  }>();
  assert.deepEqual(
    [attachment.coverImageWidth, attachment.coverImageHeight, attachment.coverImageColor],
    [800, 400, "#1478b4"],
  );
  const thumbnail = await app.inject({ method: "GET", url: mediaPath(attachment.thumbnailUrl) });
  assert.equal(thumbnail.statusCode, 200);
  const thumbnailMetadata = await sharp(thumbnail.rawPayload).metadata();
  assert.deepEqual([thumbnailMetadata.format, thumbnailMetadata.width, thumbnailMetadata.height], ["png", 400, 200]);

  const opened = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/open`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(opened.statusCode, 200);
  const summary = opened.json<{ cards: CompactCardSummary[] }>().cards.map(expandCardSummary).find((item) => item.id === card.id);
  assert.deepEqual(
    [summary?.coverImageWidth, summary?.coverImageHeight, summary?.coverImageColor],
    [800, 400, "#1478b4"],
  );
  assert.equal(new URL(summary!.coverUrl!).pathname, new URL(attachment.thumbnailUrl).pathname);
});

void test("animated GIF uploads keep the original and create a first-frame JPEG thumbnail", async () => {
  const { app, accessToken, card, board } = await setupCard();

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: animatedGifForm("animated-cover.gif"),
  });
  assert.equal(upload.statusCode, 201, upload.body);
  const attachment = upload.json<{ url: string; thumbnailUrl: string }>();

  const original = await app.inject({ method: "GET", url: mediaPath(attachment.url) });
  const thumbnail = await app.inject({ method: "GET", url: mediaPath(attachment.thumbnailUrl) });
  assert.equal(original.statusCode, 200);
  assert.equal(thumbnail.statusCode, 200);
  assert.equal((await sharp(original.rawPayload, { animated: true }).metadata()).pages, 2);
  const thumbnailMetadata = await sharp(thumbnail.rawPayload).metadata();
  const { dominant } = await sharp(thumbnail.rawPayload).stats();
  assert.equal(thumbnailMetadata.format, "jpeg");
  assert.equal(thumbnailMetadata.pages ?? 1, 1);
  assert.ok(dominant.r > dominant.b, "the thumbnail should render the red first frame");

  const opened = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/open`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(opened.statusCode, 200);
  const summary = opened.json<{ cards: CompactCardSummary[] }>().cards.map(expandCardSummary).find((item) => item.id === card.id);
  assert.equal(new URL(summary!.coverUrl!).pathname, new URL(attachment.thumbnailUrl).pathname);
});

void test("description images can be uploaded as card attachments and embedded inline", async () => {
  const { app, accessToken, card } = await setupCard();

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments?source=description`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: svgForm("trello-description.svg"),
  });
  assert.equal(upload.statusCode, 201);
  const attachment = upload.json<{ id: string; url: string; source: string; commentId: string | null }>();
  assert.equal(attachment.source, "description");
  assert.equal(attachment.commentId, null);
  assert.equal(new URL(attachment.url).searchParams.get("fn"), "trello-description.svg");

  const mediaUrl = new URL(attachment.url);
  const download = await app.inject({
    method: "GET",
    url: `${mediaUrl.pathname.replace(/^\/api/, "")}${mediaUrl.search}`,
  });
  assert.equal(download.statusCode, 200);
  assert.equal(
    download.headers["content-disposition"],
    `attachment; filename="trello-description.svg"; filename*=UTF-8''trello-description.svg`,
  );

  const partial = await app.inject({
    method: "GET",
    url: `${mediaUrl.pathname.replace(/^\/api/, "")}${mediaUrl.search}`,
    headers: { range: "bytes=0-10" },
  });
  assert.equal(partial.statusCode, 206);
  assert.equal(partial.headers["content-range"], "bytes 0-10/110");
  assert.equal(partial.headers["accept-ranges"], "bytes");

  const update = await app.inject({
    method: "PATCH",
    url: `/cards/${card.id}`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { description: `Before\n\n![Trello image](${attachment.url})\n\nAfter` },
  });
  assert.equal(update.statusCode, 200);
  assert.match(update.json<{ description: string }>().description, /!\[Trello image\]\([^)]*\/media\/[^)]+\)/);

  const detail = await app.inject({
    method: "GET",
    url: `/cards/${card.id}/detail`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(detail.statusCode, 200);
  const body = detail.json<{ card: { description: string }; attachments: Array<{ id: string; source: string; commentId: string | null }> }>();
  assert.match(body.card.description, /!\[Trello image\]\([^)]*\/media\/[^)]+\)/);
  assert.deepEqual(
    body.attachments.map((item) => ({ id: item.id, source: item.source, commentId: item.commentId })),
    [{ id: attachment.id, source: "description", commentId: null }],
  );
});

void test("comment images can be uploaded as card attachments and embedded inline", async () => {
  const { app, accessToken, card } = await setupCard();

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments?source=comment`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: svgForm("trello-comment.svg"),
  });
  assert.equal(upload.statusCode, 201);
  const attachment = upload.json<{ id: string; url: string }>();

  const created = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/comments`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: {
      body: `Trello said:\n\n![Inline comment image](${attachment.url})`,
      attachmentIds: [attachment.id],
    },
  });
  assert.equal(created.statusCode, 201);
  const comment = created.json<{ id: string; body: string }>();
  assert.match(comment.body, /!\[Inline comment image\]\([^)]*\/media\/[^)]+\)/);

  const attachments = await app.inject({
    method: "GET",
    url: `/cards/${card.id}/attachments`,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(attachments.statusCode, 200);
  assert.deepEqual(
    attachments.json<Array<{ id: string; source: string; commentId: string | null }>>()
      .map((item) => ({ id: item.id, source: item.source, commentId: item.commentId })),
    [{ id: attachment.id, source: "comment", commentId: comment.id }],
  );
});

void test("cross-org board guests receive host-owned attachment and cover media URLs", async () => {
  const { app, accessToken, user, board, card } = await setupCard();

  const guestSignup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Guest Org", email: "attachment-reader-guest@example.com", password: "Abc12345", displayName: "Guest" },
  });
  assert.equal(guestSignup.statusCode, 200);
  const guest = guestSignup.json<{ accessToken: string; user: { id: string; clientId: string } }>();
  assert.notEqual(guest.user.clientId, user.clientId);
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "observer" });

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: svgForm("host-cover.svg"),
  });
  assert.equal(upload.statusCode, 201);
  const uploaded = upload.json<{ id: string; url: string }>();
  assert.match(new URL(uploaded.url).pathname, new RegExp(`/api/media/${user.clientId}/`));

  const detail = await app.inject({
    method: "GET",
    url: `/cards/${card.id}/detail`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
  });
  assert.equal(detail.statusCode, 200);
  const detailBody = detail.json<{ attachments: Array<{ id: string; url: string }> }>();
  assert.equal(detailBody.attachments[0]?.id, uploaded.id);
  assert.match(new URL(detailBody.attachments[0]!.url).pathname, new RegExp(`/api/media/${user.clientId}/`));

  const attachments = await app.inject({
    method: "GET",
    url: `/cards/${card.id}/attachments`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
  });
  assert.equal(attachments.statusCode, 200);
  const attachmentRows = attachments.json<Array<{ id: string; url: string }>>();
  assert.equal(attachmentRows[0]?.id, uploaded.id);
  assert.match(new URL(attachmentRows[0]!.url).pathname, new RegExp(`/api/media/${user.clientId}/`));

  const download = await app.inject({ method: "GET", url: mediaPath(attachmentRows[0]!.url) });
  assert.equal(download.statusCode, 200);

  const opened = await app.inject({
    method: "POST",
    url: `/boards/${board.id}/open`,
    headers: { authorization: `Bearer ${guest.accessToken}` },
  });
  assert.equal(opened.statusCode, 200);
  const openBody = opened.json<{ cards: CompactCardSummary[] }>();
  const summary = openBody.cards.map(expandCardSummary).find((item) => item.id === card.id);
  assert.ok(summary?.coverUrl);
  assert.match(new URL(summary.coverUrl).pathname, new RegExp(`/api/media/${user.clientId}/`));
  const coverDownload = await app.inject({ method: "GET", url: mediaPath(summary.coverUrl) });
  assert.equal(coverDownload.statusCode, 200);
});

void test("deleting a guest-uploaded attachment removes the blob and inline references from the guest's tenant", async () => {
  const { app, accessToken, board, card } = await setupCard();
  const guestSignup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Guest Org", email: "attachment-uploader-guest@example.com", password: "Abc12345", displayName: "Guest" },
  });
  assert.equal(guestSignup.statusCode, 200);
  const guest = guestSignup.json<{ accessToken: string; user: { id: string; clientId: string } }>();
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "editor" });
  const guestAuth = { authorization: `Bearer ${guest.accessToken}` };

  const upload = await app.inject({ method: "POST", url: `/cards/${card.id}/attachments?source=description`, headers: guestAuth, payload: svgForm("guest.svg") });
  assert.equal(upload.statusCode, 201, upload.body);
  const attachment = upload.json<{ id: string; url: string }>();
  // Bytes stay under the uploader's tenant by design.
  assert.match(new URL(attachment.url).pathname, new RegExp(`/media/${guest.user.clientId}/`));
  const embedded = await app.inject({ method: "PATCH", url: `/cards/${card.id}`, headers: guestAuth, payload: { description: `Look\n\n![shot](${attachment.url})` } });
  assert.equal(embedded.statusCode, 200, embedded.body);
  assert.equal((await app.inject({ method: "GET", url: mediaPath(attachment.url) })).statusCode, 200);

  // The host owner removes it: the guest-tenant blob and its inline reference must both go.
  const removed = await app.inject({ method: "DELETE", url: `/cards/${card.id}/attachments/${attachment.id}`, headers: { authorization: `Bearer ${accessToken}` } });
  assert.equal(removed.statusCode, 204, removed.body);
  assert.equal((await app.inject({ method: "GET", url: mediaPath(attachment.url) })).statusCode, 404);
  const [stored] = await db.select({ description: cards.description }).from(cards).where(eq(cards.id, card.id));
  assert.equal(stored?.description?.includes(guest.user.clientId), false, stored?.description ?? "");
});

void test("a cross-org guest sees the host's inline images and their own, and nothing from other tenants", async () => {
  const { app, accessToken, board, card } = await setupCard();
  const hostAuth = { authorization: `Bearer ${accessToken}` };
  const guestSignup = await app.inject({
    method: "POST",
    url: "/auth/signup",
    payload: { orgName: "Guest Org", email: "inline-media-guest@example.com", password: "Abc12345", displayName: "Guest" },
  });
  assert.equal(guestSignup.statusCode, 200);
  const guest = guestSignup.json<{ accessToken: string; user: { id: string; clientId: string } }>();
  await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "editor" });
  const guestAuth = { authorization: `Bearer ${guest.accessToken}` };

  const hostUpload = await app.inject({ method: "POST", url: `/cards/${card.id}/attachments?source=description`, headers: hostAuth, payload: svgForm("host.svg") });
  assert.equal(hostUpload.statusCode, 201, hostUpload.body);
  const guestUpload = await app.inject({ method: "POST", url: `/cards/${card.id}/attachments?source=description`, headers: guestAuth, payload: svgForm("guest.svg") });
  assert.equal(guestUpload.statusCode, 201, guestUpload.body);
  const hostUrl = hostUpload.json<{ url: string }>().url;
  const guestUrl = guestUpload.json<{ url: string }>().url;
  // A reference into an organisation neither party belongs to must never be signed for them.
  const foreignPath = new URL(guestUrl).pathname.replace(guest.user.clientId, "00000000-0000-4000-8000-000000000000");
  const markdown = `![host](${hostUrl})\n\n![guest](${guestUrl})\n\n![foreign](${foreignPath})`;
  const imageUrls = (text: string) => [...text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/gu)].map((match) => match[1]!);
  const assertGuestView = async (text: string) => {
    const [host, own, foreign] = imageUrls(text);
    assert.equal((await app.inject({ method: "GET", url: mediaPath(new URL(host!, "http://x").toString()) })).statusCode, 200, `host image unsigned: ${host}`);
    assert.equal((await app.inject({ method: "GET", url: mediaPath(new URL(own!, "http://x").toString()) })).statusCode, 200, `own image unsigned: ${own}`);
    assert.equal(foreign, foreignPath);
  };

  // The guest pastes the host's signed URL; it is stored as a bare path like their own upload.
  const edited = await app.inject({ method: "PATCH", url: `/cards/${card.id}`, headers: guestAuth, payload: { description: markdown } });
  assert.equal(edited.statusCode, 200, edited.body);
  await assertGuestView(edited.json<{ description: string }>().description);
  const [stored] = await db.select({ description: cards.description }).from(cards).where(eq(cards.id, card.id));
  for (const url of imageUrls(stored!.description!)) assert.equal(url.includes("?"), false, `stored signed URL: ${url}`);

  const detail = await app.inject({ method: "GET", url: `/cards/${card.id}/detail`, headers: guestAuth });
  assert.equal(detail.statusCode, 200, detail.body);
  await assertGuestView(detail.json<{ card: { description: string } }>().card.description);

  const comment = await app.inject({ method: "POST", url: `/cards/${card.id}/comments`, headers: guestAuth, payload: { body: markdown } });
  assert.equal(comment.statusCode, 201, comment.body);
  await assertGuestView(comment.json<{ body: string }>().body);
  const listed = await app.inject({ method: "GET", url: `/cards/${card.id}/comments`, headers: guestAuth });
  assert.equal(listed.statusCode, 200, listed.body);
  await assertGuestView(listed.json<{ items: { body: string }[] }>().items[0]!.body);
});

void test("API key requests reject inline media that was not uploaded to Kanera", async () => {
  const { app, accessToken, workspace, list, board, card } = await setupCard();

  const key = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Trello sync", scope: "write" },
  });
  assert.equal(key.statusCode, 201);
  const secret = key.json<{ secret: string }>().secret;

  const publicApi = await buildPublicApiServer({
    logger: false,
    uploadsDir: testUploadsDir("test-public-uploads"),
  });
  try {
    const createCard = await publicApi.inject({
      method: "POST",
      url: `/api/v1/boards/${board.id}/lists/${list.id}/cards`,
      headers: { authorization: `Bearer ${secret}` },
      payload: {
        title: "Imported Trello card",
        description: "![Trello image](https://trello.com/1/cards/card-id/attachments/image.png)",
      },
    });
    assert.equal(createCard.statusCode, 400);
    assert.equal(
      createCard.json<{ message: string }>().message,
      "inline media from integrations must be uploaded to Kanera before embedding",
    );

    const createComment = await publicApi.inject({
      method: "POST",
      url: `/api/v1/cards/${card.id}/comments`,
      headers: { authorization: `Bearer ${secret}` },
      payload: {
        body: '<img src="https://trello.com/1/cards/card-id/attachments/image.png">',
      },
    });
    assert.equal(createComment.statusCode, 400);
    assert.equal(
      createComment.json<{ message: string }>().message,
      "inline media from integrations must be uploaded to Kanera before embedding",
    );
  } finally {
    await publicApi.close();
  }
});

void test("API key card creation returns a web URL", async () => {
  const { app, accessToken, workspace, list, board } = await setupCard();

  const key = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Trello sync", scope: "write" },
  });
  assert.equal(key.statusCode, 201);
  const secret = key.json<{ secret: string }>().secret;

  const publicApi = await buildPublicApiServer({
    logger: false,
    uploadsDir: testUploadsDir("test-public-uploads"),
  });
  try {
    const createCard = await publicApi.inject({
      method: "POST",
      url: `/api/v1/boards/${board.id}/lists/${list.id}/cards`,
      headers: { authorization: `Bearer ${secret}` },
      payload: {
        title: "Imported Trello card",
        description: "Synced from Trello",
      },
    });

    assert.equal(createCard.statusCode, 201);
    const body = createCard.json<{ id: string; organisationKey: string; key: string; url: string }>();
    assert.equal(body.url, `http://web.test/o/${body.organisationKey}/c/${body.key}`);
  } finally {
    await publicApi.close();
  }
});

void test("API key requests can embed Kanera media after uploading it", async () => {
  const { app, accessToken, workspace, board, list, card } = await setupCard();

  const key = await app.inject({
    method: "POST",
    url: `/workspaces/${workspace.id}/api-keys`,
    headers: { authorization: `Bearer ${accessToken}` },
    payload: { name: "Trello sync", scope: "write" },
  });
  assert.equal(key.statusCode, 201);
  const secret = key.json<{ secret: string }>().secret;

  const publicApi = await buildPublicApiServer({
    logger: false,
    uploadsDir: testUploadsDir("test-public-uploads"),
  });
  try {
    const upload = await publicApi.inject({
      method: "POST",
      url: `/api/v1/cards/${card.id}/attachments?source=description`,
      headers: { authorization: `Bearer ${secret}` },
      payload: await pngForm("trello-description.png", 800, 400),
    });
    assert.equal(upload.statusCode, 201);
    const attachment = upload.json<{
      id: string;
      url: string;
      coverImageWidth?: unknown;
      coverImageHeight?: unknown;
      coverImageColor?: unknown;
    }>();
    assert.equal(new URL(attachment.url).searchParams.get("fn"), "trello-description.png");
    assert.equal("coverImageWidth" in attachment, false);
    assert.equal("coverImageHeight" in attachment, false);
    assert.equal("coverImageColor" in attachment, false);

    const opened = await publicApi.inject({
      method: "POST",
      url: `/api/v1/boards/${board.id}/open?listId=${list.id}&cardLimit=50`,
      headers: { authorization: `Bearer ${secret}` },
    });
    assert.equal(opened.statusCode, 200, opened.body);
    assert.doesNotMatch(opened.body, /coverImage(?:Width|Height|Color)/);

    const update = await publicApi.inject({
      method: "PATCH",
      url: `/api/v1/cards/${card.id}`,
      headers: { authorization: `Bearer ${secret}` },
      payload: { description: `![Trello image](${attachment.url})` },
    });
    assert.equal(update.statusCode, 200);
    assert.match(update.json<{ description: string }>().description, /!\[Trello image\]\([^)]*\/media\/[^)]+\)/);
  } finally {
    await publicApi.close();
  }
});

void test("hosted attachment uploads are blocked when the board owner's org exceeds storage quota", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  try {
    const { app, accessToken, user, card } = await setupCard();
    await db.update(clients).set({ plan: "free", billingStatus: "none", storageQuotaBytes: 20 }).where(eq(clients.id, user.clientId));

    const upload = await app.inject({
      method: "POST",
      url: `/cards/${card.id}/attachments`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: textForm("quota.txt", "this file is bigger than twenty bytes"),
    });

    assert.equal(upload.statusCode, 403);
    const body = upload.json<{ code: string; limit: string; quotaBytes: number; attemptedBytes: number; message: string }>();
    assert.equal(body.code, "STORAGE_QUOTA_EXCEEDED");
    assert.equal(body.limit, "storage");
    assert.equal(body.quotaBytes, 20);
    assert.ok(body.attemptedBytes > 20);
    assert.match(body.message, /storage allowance/);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
  }
});

void test("a full org rejects further uploads up front with STORAGE_QUOTA_EXCEEDED", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const previousFreeQuota = env.HOSTED_FREE_STORAGE_QUOTA_BYTES;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.HOSTED_FREE_STORAGE_QUOTA_BYTES = 12;
  try {
    const { app, accessToken, user, card } = await setupCard();
    await db.update(clients).set({ plan: "free", billingStatus: "none" }).where(eq(clients.id, user.clientId));

    // Fill the pool exactly (12 bytes used of 12).
    const fill = await app.inject({
      method: "POST",
      url: `/cards/${card.id}/attachments`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: textForm("fill.txt", "exactly12345"),
    });
    assert.equal(fill.statusCode, 201);

    // The org is now full, so even a 1-byte upload is rejected (via the up-front isStorageFull guard
    // that fires before the request body is read).
    const blocked = await app.inject({
      method: "POST",
      url: `/cards/${card.id}/attachments`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: textForm("more.txt", "x"),
    });
    assert.equal(blocked.statusCode, 403);
    assert.equal(blocked.json<{ code: string }>().code, "STORAGE_QUOTA_EXCEEDED");
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
    env.HOSTED_FREE_STORAGE_QUOTA_BYTES = previousFreeQuota;
  }
});

void test("hosted free plan attachment uploads stay capped even if billing status is stale trialing", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const previousFreeQuota = env.HOSTED_FREE_STORAGE_QUOTA_BYTES;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  env.HOSTED_FREE_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024;
  try {
    const { app, accessToken, user, card } = await setupCard();
    await db.update(clients).set({ plan: "free", billingStatus: "trialing" }).where(eq(clients.id, user.clientId));

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "text/plain" }), "large.txt");
    const upload = await app.inject({
      method: "POST",
      url: `/cards/${card.id}/attachments`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: form,
    });

    assert.equal(upload.statusCode, 400);
    const body = upload.json<{ code: string; maxFileBytes: number }>();
    assert.equal(body.code, "FILE_TOO_LARGE");
    assert.equal(body.maxFileBytes, 5 * 1024 * 1024);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
    env.HOSTED_FREE_STORAGE_QUOTA_BYTES = previousFreeQuota;
  }
});

void test("self-hosted attachment uploads ignore hosted quota settings and /me reports unlimited usage", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const previousFreeQuota = env.HOSTED_FREE_STORAGE_QUOTA_BYTES;
  env.KANERA_DEPLOYMENT_MODE = "self_hosted";
  env.HOSTED_FREE_STORAGE_QUOTA_BYTES = 1;
  try {
    const { app, accessToken, card } = await setupCard();
    const upload = await app.inject({
      method: "POST",
      url: `/cards/${card.id}/attachments`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: textForm("self-hosted.txt", "allowed"),
    });
    assert.equal(upload.statusCode, 201);

    const me = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(me.statusCode, 200);
    const body = me.json<{ storageUsage: { usedBytes: number; quotaBytes: number | null; remainingBytes: number | null; limited: boolean } }>();
    assert.equal(body.storageUsage.usedBytes, 7);
    assert.equal(body.storageUsage.quotaBytes, null);
    assert.equal(body.storageUsage.remainingBytes, null);
    assert.equal(body.storageUsage.limited, false);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
    env.HOSTED_FREE_STORAGE_QUOTA_BYTES = previousFreeQuota;
  }
});

void test("public API attachment uploads count against the board owner's org storage quota", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const previousPaidQuota = env.HOSTED_PAID_STORAGE_QUOTA_BYTES;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  // Keep the org on its (paid) trial so public API access stays enabled — hosted API keys require a
  // paid tier to both create and authenticate — but shrink the paid quota so the upload still busts it.
  env.HOSTED_PAID_STORAGE_QUOTA_BYTES = 12;
  try {
    const { app, accessToken, workspace, card } = await setupCard();

    const key = await app.inject({
      method: "POST",
      url: `/workspaces/${workspace.id}/api-keys`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { name: "Quota sync", scope: "write" },
    });
    assert.equal(key.statusCode, 201);
    const secret = key.json<{ secret: string }>().secret;

    const publicApi = await buildPublicApiServer({
      logger: false,
      uploadsDir: testUploadsDir("test-public-uploads"),
    });
    try {
      const upload = await publicApi.inject({
        method: "POST",
        url: `/api/v1/cards/${card.id}/attachments`,
        headers: { authorization: `Bearer ${secret}` },
        payload: textForm("api-quota.txt", "too much storage"),
      });

      assert.equal(upload.statusCode, 403);
      assert.equal(upload.json<{ code: string }>().code, "STORAGE_QUOTA_EXCEEDED");

      const rows = await db.select().from(cardAttachments).where(eq(cardAttachments.cardId, card.id));
      assert.equal(rows.length, 0);
    } finally {
      await publicApi.close();
    }
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
    env.HOSTED_PAID_STORAGE_QUOTA_BYTES = previousPaidQuota;
  }
});

void test("cross-org guest uploads count against the host board owner's org, not the guest's own free org", async () => {
  const previousMode = env.KANERA_DEPLOYMENT_MODE;
  const previousFreeQuota = env.HOSTED_FREE_STORAGE_QUOTA_BYTES;
  env.KANERA_DEPLOYMENT_MODE = "hosted";
  // Tiny free quota: if the guest's OWN (free) org were charged this upload would be rejected.
  // It succeeds only because storage is host-pays — the paid host org absorbs the bytes.
  env.HOSTED_FREE_STORAGE_QUOTA_BYTES = 5;
  try {
    const { app, accessToken, user, card, board } = await setupCard();
    // Host org A is paid, so its quota is the generous paid allowance.
    await db.update(clients).set({ plan: "paid", billingStatus: "active" }).where(eq(clients.id, user.clientId));

    // Guest user B lives in their own brand-new free org.
    const guestSignup = await app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: { orgName: "Guestable", email: "guest@example.com", password: "Abc12345", displayName: "Guest" },
    });
    assert.equal(guestSignup.statusCode, 200);
    const guest = guestSignup.json<{ accessToken: string; user: { id: string; clientId: string } }>();
    assert.notEqual(guest.user.clientId, user.clientId);

    // Make B a cross-org guest member on host org A's board (direct insert bypasses invite-time gating).
    await db.insert(boardMembers).values({ boardId: board.id, userId: guest.user.id, role: "editor" });

    const upload = await app.inject({
      method: "POST",
      url: `/cards/${card.id}/attachments`,
      headers: { authorization: `Bearer ${guest.accessToken}` },
      payload: textForm("guest.txt", "this exceeds the guest free quota"),
    });
    assert.equal(upload.statusCode, 201);
    const [stored] = await db.select().from(cardAttachments).where(eq(cardAttachments.cardId, card.id)).limit(1);
    assert.equal(stored?.clientId, user.clientId);

    // Bytes count against the host org A; the guest's own org pool stays empty.
    const hostUsage = await getOrgStorageUsage(db, user.clientId);
    const guestUsage = await getOrgStorageUsage(db, guest.user.clientId);
    assert.ok(hostUsage.usedBytes > 5);
    assert.equal(guestUsage.usedBytes, 0);

    // The guest's /me reflects their own (empty) org pool, not the host's usage.
    const me = await app.inject({ method: "GET", url: "/me", headers: { authorization: `Bearer ${guest.accessToken}` } });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json<{ storageUsage: { usedBytes: number } }>().storageUsage.usedBytes, 0);

    const hostDetail = await app.inject({
      method: "GET",
      url: `/cards/${card.id}/detail`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(hostDetail.statusCode, 200);
    const detailAttachment = hostDetail.json<{ attachments: Array<{ id: string; url: string }> }>().attachments[0];
    assert.ok(detailAttachment);
    assert.match(new URL(detailAttachment.url).pathname, new RegExp(`/api/media/${guest.user.clientId}/`));

    const hostAttachments = await app.inject({
      method: "GET",
      url: `/cards/${card.id}/attachments`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(hostAttachments.statusCode, 200);
    const listedAttachment = hostAttachments.json<Array<{ id: string; url: string }>>()[0];
    assert.ok(listedAttachment);
    assert.match(new URL(listedAttachment.url).pathname, new RegExp(`/api/media/${guest.user.clientId}/`));
    const download = await app.inject({ method: "GET", url: mediaPath(listedAttachment.url) });
    assert.equal(download.statusCode, 200);
  } finally {
    env.KANERA_DEPLOYMENT_MODE = previousMode;
    env.HOSTED_FREE_STORAGE_QUOTA_BYTES = previousFreeQuota;
  }
});

void test("duplicating a card points copied inline images at the copy's files", async () => {
  const { app, accessToken, card } = await setupCard();
  const auth = { authorization: `Bearer ${accessToken}` };

  const upload = await app.inject({
    method: "POST",
    url: `/cards/${card.id}/attachments?source=description`,
    headers: auth,
    payload: await pngForm("inline.png", 32, 32),
  });
  assert.equal(upload.statusCode, 201);
  const sourceAttachment = upload.json<{ id: string }>();
  const [sourceRow] = await db.select().from(cardAttachments).where(eq(cardAttachments.id, sourceAttachment.id));
  assert.ok(sourceRow);
  await db.update(cards).set({ description: `Before ![inline](${sourceRow.url}) after` }).where(eq(cards.id, card.id));

  const duplicated = await app.inject({ method: "POST", url: `/cards/${card.id}/duplicate`, headers: auth, payload: {} });
  assert.equal(duplicated.statusCode, 201);
  const duplicate = duplicated.json<{ id: string }>();

  const [copyRow] = await db.select().from(cardAttachments).where(eq(cardAttachments.cardId, duplicate.id));
  assert.ok(copyRow);
  assert.notEqual(copyRow.url, sourceRow.url);
  const [copyCard] = await db.select({ description: cards.description }).from(cards).where(eq(cards.id, duplicate.id));
  assert.equal(copyCard?.description, `Before ![inline](${copyRow.url}) after`);

  // Removing the original's attachment must leave the copy's inline image intact.
  const removed = await app.inject({ method: "DELETE", url: `/cards/${card.id}/attachments/${sourceAttachment.id}`, headers: auth });
  assert.equal(removed.statusCode, 204);
  const listed = await app.inject({ method: "GET", url: `/cards/${duplicate.id}/attachments`, headers: auth });
  assert.equal(listed.statusCode, 200);
  const [copyAttachment] = listed.json<Array<{ url: string }>>();
  assert.ok(copyAttachment);
  assert.equal((await app.inject({ method: "GET", url: mediaPath(copyAttachment.url) })).statusCode, 200);
});
