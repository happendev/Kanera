import { readFileSync } from "node:fs";
import path from "node:path";
import type { Download, Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createCard, openBoard, openCard, expectBoardLoaded } from "./support/ui";

// Product rule (CLAUDE.md): attachments behave the same in the description, comments, the
// attachment list and activity rows. Images, video, audio, PDFs, text (JSON) and HTML open the shared lightbox; any
// format it cannot render downloads instead. One file per behaviour class runs through each surface.
const fixtureDirectory = path.join(__dirname, "fixtures");
const fixtures = {
  image: { file: "sample.png", mimeType: "image/png", ext: "png", opens: "image" },
  pdf: { file: "sample.pdf", mimeType: "application/pdf", ext: "pdf", opens: "pdf" },
  audio: { file: path.join(__dirname, "fixtures/preview.wav"), mimeType: "audio/wav", ext: "wav", opens: "audio" },
  video: { file: path.join(__dirname, "fixtures/preview.webm"), mimeType: "video/webm", ext: "webm", opens: "video" },
  json: { file: "sample.json", mimeType: "application/json", ext: "json", opens: "text" },
  html: { file: "sample.html", mimeType: "text/html", ext: "html", opens: "html" },
  docx: {
    file: "sample.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ext: "docx",
    opens: "download",
  },
} as const;
type Kind = keyof typeof fixtures;
const kinds = Object.keys(fixtures) as Kind[];

function upload(kind: Kind, surface: string) {
  const fixture = fixtures[kind];
  return {
    name: `e2e-${surface}-${kind}.${fixture.ext}`,
    mimeType: fixture.mimeType,
    buffer: readFileSync(path.resolve(fixtureDirectory, fixture.file)),
  };
}

/** A mounted canvas is not proof pdf.js loaded its worker and drew the page: require ink on it. */
async function expectPdfPageDrawn(lightbox: Locator) {
  const canvas = lightbox.locator("k-pdf-canvas-viewer .pdf-page canvas").first();
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
    if (element.width === 0) return false;
    const { data } = element.getContext("2d")!.getImageData(0, 0, element.width, element.height);
    for (let i = 0; i < data.length; i += 4) if (data[i]! < 128 && data[i + 3]! > 0) return true;
    return false;
  })).toBe(true);
}

async function expectLightbox(detail: Locator, kind: "image" | "pdf" | "audio" | "video" | "text" | "html", open: () => Promise<void>) {
  const page = detail.page();
  await open();
  const lightbox = page.locator("k-image-lightbox");
  await expect(lightbox).toBeVisible();
  const preview = lightbox.locator({ image: ".lb-img", pdf: ".lb-pdf", audio: "audio", video: "video", text: ".lb-text-body", html: ".lb-html" }[kind]);
  await expect(preview).toBeVisible();
  if (kind === "image") {
    await expect.poll(() => lightbox.locator(".lb-img").evaluate((image: HTMLImageElement) =>
      image.complete && image.naturalWidth > 0 && image.naturalHeight > 0)).toBe(true);
  } else if (kind === "pdf") {
    if (await page.evaluate(() => navigator.pdfViewerEnabled)) {
      // An iframe can be visible while displaying a corrupt PDF. Check the actual blob handed to
      // Chromium's PDF viewer against the uploaded fixture, including its complete byte sequence.
      const bytes = await lightbox.locator("iframe.lb-pdf").evaluate(async (frame: HTMLIFrameElement) =>
        Array.from(new Uint8Array(await (await fetch(frame.src)).arrayBuffer())));
      expect(Buffer.from(bytes)).toEqual(readFileSync(path.join(fixtureDirectory, fixtures.pdf.file)));
    } else {
      // Headless Chromium, like Android Chrome, has no PDF viewer, so pdf.js draws the pages.
      await expectPdfPageDrawn(lightbox);
    }
  } else if (kind === "html") {
    // Uploaded HTML renders with its scripts, but in an opaque origin that cannot reach the app.
    await expect(preview).toHaveAttribute("sandbox", "allow-scripts");
    const frame = lightbox.frameLocator(".lb-html");
    await expect(frame.getByRole("heading", { name: "Sample HTML report" })).toBeVisible();
    await expect(frame.locator("#script")).toHaveText("Script ran");
    await expect(frame.locator("#isolation")).toHaveText("Isolated from Kanera");
  } else if (kind === "text") {
    // The fixture is stored minified; the preview must show it pretty-printed.
    await expect(preview).toHaveText(JSON.stringify(JSON.parse(readFileSync(path.join(fixtureDirectory, fixtures.json.file), "utf8")), null, 2));
  } else {
    // A mounted player is not proof its source loaded or decoded. Both fixtures are half a second
    // long; a decoded frame plus advancing playback catches bad URLs, MIME handling and bad bytes.
    await expect.poll(() => preview.evaluate((media: HTMLMediaElement) =>
      media.error === null && media.readyState >= 2 && media.duration > 0 && media.currentTime > 0)).toBe(true);
  }
  // Escape closes only the lightbox, leaving the underlying card or note open.
  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);
  // The panel animates out, so "visible" alone would pass mid-close; `closing` is set immediately.
  await expect(detail).toBeVisible();
  await expect(detail).not.toHaveClass(/\bclosing\b/);
}

/**
 * A download may start in the page (blob anchor from MediaDownloadService) or in a new tab (a plain
 * target=_blank link served with Content-Disposition); either satisfies "downloads", but the file
 * must keep its original name rather than the storage key.
 */
async function expectDownload(page: Page, fileName: string, trigger: () => Promise<void>) {
  const download = new Promise<Download>((resolve) => {
    page.once("download", resolve);
    page.context().once("page", (popup) => popup.once("download", resolve));
  });
  await trigger();
  const result = await Promise.race([
    download,
    page.waitForTimeout(15_000).then(() => {
      throw new Error(`no download started for ${fileName}`);
    }),
  ]);
  expect(result.suggestedFilename()).toBe(fileName);
  expect(await result.failure()).toBeNull();
  const downloaded = await result.path();
  expect(downloaded).not.toBeNull();
  expect(readFileSync(downloaded!)).toEqual(readFileSync(path.join(fixtureDirectory, fixtures.docx.file)));
  await expect(page.locator("k-image-lightbox")).toHaveCount(0);
}

async function expectBehaviour(detail: Locator, kind: Kind, fileName: string, target: Locator) {
  const opens = fixtures[kind].opens;
  if (opens === "download") await expectDownload(detail.page(), fileName, () => target.click());
  else await expectLightbox(detail, opens, () => target.click());
}

/** Uploads through an editor's attach input one file at a time, checking earlier inserts survive. */
async function insertIntoEditor(editor: Locator, files: { kind: Kind; name: string; mimeType: string; buffer: Buffer }[]) {
  const inserted = (file: (typeof files)[number]) =>
    file.kind === "image" ? editor.locator(".tiptap img") : editor.locator(".tiptap a").filter({ hasText: file.name });
  for (const [index, file] of files.entries()) {
    await editor.locator("input[type=file]").setInputFiles({ name: file.name, mimeType: file.mimeType, buffer: file.buffer });
    for (const earlier of files.slice(0, index + 1)) await expect(inserted(earlier)).toHaveCount(1);
  }
}

test("attachment list and activity rows preview or download by file type", async ({ page, testWorkspace, signIn, uniqueName }) => {
  const title = uniqueName("E2E attachment card");
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await createCard(page, title);
  const detail = await openCard(page, title);

  const files = kinds.map((kind) => ({ kind, ...upload(kind, "list") }));
  await detail.locator(".attach-upload input[type=file]").setInputFiles(files.map(({ name, mimeType, buffer }) => ({ name, mimeType, buffer })));
  for (const file of files) await expect(detail.locator("li.attach-row").filter({ hasText: file.name })).toHaveCount(1);

  for (const file of files) {
    const row = detail.locator("li.attach-row").filter({ hasText: file.name });
    await expectBehaviour(detail, file.kind, file.name, row.locator(".attach-thumb"));
  }

  for (const file of files) {
    const item = detail.locator(".activity-item").filter({ hasText: file.name });
    await expect(item).toHaveCount(1);
    const target = file.kind === "image" ? item.locator(".activity-attachment-preview img") : item.locator("a.activity-file-preview");
    await expectBehaviour(detail, file.kind, file.name, target);
  }

  // The rows come from realtime events; a reload proves they were persisted, not just echoed.
  await page.reload();
  const reopened = page.getByRole("dialog", { name: `Card detail: ${title}` });
  await expect(reopened).toBeVisible();
  for (const file of files) await expect(reopened.locator("li.attach-row").filter({ hasText: file.name })).toHaveCount(1);
});

test("description and comment attachments preview or download by file type", async ({ page, testWorkspace, signIn, uniqueName }) => {
  const title = uniqueName("E2E inline attachment card");
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await createCard(page, title);
  const detail = await openCard(page, title);

  // Description: each upload is inserted into the editor, then saved as markdown.
  const descriptionFiles = kinds.map((kind) => ({ kind, ...upload(kind, "description") }));
  await detail.locator(".description-viewer-wrap").click();
  const descriptionEditor = detail.locator("k-description-editor");
  await insertIntoEditor(descriptionEditor, descriptionFiles);
  await descriptionEditor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(descriptionEditor).toHaveCount(0);
  const description = detail.locator(".description-viewer-wrap");
  for (const file of descriptionFiles) {
    const target = file.kind === "image" ? description.locator("k-description-viewer img") : description.locator("a").filter({ hasText: file.name });
    await expectBehaviour(detail, file.kind, file.name, target);
  }

  // Comments use the compact editor with its own attach button and a Send action.
  const commentFiles = kinds.map((kind) => ({ kind, ...upload(kind, "comment") }));
  await detail.getByRole("button", { name: "Write a comment..." }).click();
  const commentEditor = detail.locator(".comment-form k-description-editor");
  await insertIntoEditor(commentEditor, commentFiles);
  await commentEditor.getByRole("button", { name: "Send", exact: true }).click();
  const comment = detail.locator(".comment").filter({ hasText: commentFiles.find((file) => file.kind === "docx")!.name });
  await expect(comment).toHaveCount(1);
  for (const file of commentFiles) {
    const target = file.kind === "image" ? comment.locator("k-description-viewer img") : comment.locator("a").filter({ hasText: file.name });
    await expectBehaviour(detail, file.kind, file.name, target);
  }

  // Inline uploads are real attachments too, labelled by where they were added.
  for (const file of [...descriptionFiles, ...commentFiles]) {
    await expect(detail.locator("li.attach-row").filter({ hasText: file.name })).toHaveCount(1);
  }
});

test("deleting a cover hides it immediately, supports undo, and labels the original upload", async ({ page, testWorkspace, signIn, pageAs, uniqueName }) => {
  const title = uniqueName("E2E deleted cover");
  const file = upload("image", "deleted-cover");
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await createCard(page, title);
  const detail = await openCard(page, title);
  const reviewer = await pageAs("marcus");
  await openBoard(reviewer, testWorkspace.boardName);
  const otherDetail = await openCard(reviewer, title);
  // Delete a teammate's upload: same-actor upload/delete within the mistake window deliberately
  // coalesces away both history entries, leaving no original activity to label.
  await otherDetail.locator(".attach-upload input[type=file]").setInputFiles(file);
  await expect(detail.locator(".panel-cover")).toBeVisible();
  await expect(otherDetail.locator(".panel-cover")).toBeVisible();
  const original = detail.locator(".activity-item").filter({ hasText: `attached ${file.name}` });
  await expect(original).toBeVisible();
  const remove = detail.locator(".attach-row").filter({ hasText: file.name }).locator("button").filter({ has: page.locator(".ti-trash") });
  await remove.click();
  await expect(detail.locator(".panel-cover")).toHaveCount(0, { timeout: 1000 });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(detail.locator(".panel-cover")).toBeVisible();
  await expect(original).not.toContainText("has since been deleted");
  await remove.click();
  await expect(detail.locator(".panel-cover")).toHaveCount(0, { timeout: 1000 });
  await expect(original).toContainText("has since been deleted", { timeout: 15000 });
  await expect(otherDetail.locator(".panel-cover")).toHaveCount(0);
  await expect(otherDetail.locator(".activity-item").filter({ hasText: `attached ${file.name}` })).toContainText("has since been deleted");
  // Below 1400px card detail puts Activity behind a tab; the reopened checks below use it.
  await page.setViewportSize({ width: 390, height: 844 });
  await detail.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(original).toContainText("has since been deleted");
  await page.reload();
  const reopened = page.getByRole("dialog", { name: `Card detail: ${title}` });
  await expect(reopened.locator(".panel-cover")).toHaveCount(0);
  await reopened.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(reopened.locator(".activity-item").filter({ hasText: `attached ${file.name}` })).toContainText("has since been deleted");
});

test("deleting your own fresh upload removes its activity row with it, and Undo restores both", async ({ page, testWorkspace, signIn, uniqueName }) => {
  const title = uniqueName("E2E undone upload");
  const file = upload("docx", "undone-upload");
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await createCard(page, title);
  const detail = await openCard(page, title);
  await detail.locator(".attach-upload input[type=file]").setInputFiles(file);
  const row = detail.locator("li.attach-row").filter({ hasText: file.name });
  const activity = detail.locator(".activity-item").filter({ hasText: `attached ${file.name}` });
  await expect(row).toHaveCount(1);
  await expect(activity).toHaveCount(1);
  const remove = row.locator("button").filter({ has: page.locator(".ti-trash") });

  // The DELETE waits behind the Undo toast, so the activity row must hide locally with the
  // attachment instead of lingering until the server coalesces it away.
  await remove.click();
  await expect(row).toHaveCount(0, { timeout: 1000 });
  await expect(activity).toHaveCount(0, { timeout: 1000 });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(row).toHaveCount(1);
  await expect(activity).toHaveCount(1);

  await remove.click();
  await expect(activity).toHaveCount(0, { timeout: 1000 });
  // Once the undo window ends the server drops the row for good.
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0, { timeout: 15000 });
  await page.reload();
  const reopened = page.getByRole("dialog", { name: `Card detail: ${title}` });
  await expect(reopened).toBeVisible();
  await expect(reopened.locator("li.attach-row").filter({ hasText: file.name })).toHaveCount(0);
  await expect(reopened.locator(".activity-item").filter({ hasText: `attached ${file.name}` })).toHaveCount(0);
});

test("PDFs render with pdf.js where the browser has no built-in PDF viewer", async ({ page, testWorkspace, signIn, uniqueName }) => {
  // Android Chrome reports pdfViewerEnabled = false and shows a framed PDF as a broken-file icon,
  // so the lightbox draws the pages itself. Force that path whatever this Chromium build reports.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "pdfViewerEnabled", { configurable: true, get: () => false });
  });
  const title = uniqueName("E2E pdf.js card");
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await createCard(page, title);
  const detail = await openCard(page, title);
  const file = upload("pdf", "pdfjs");
  await detail.locator(".attach-upload input[type=file]").setInputFiles(file);
  await detail.locator("li.attach-row").filter({ hasText: file.name }).locator(".attach-thumb").click();

  const lightbox = page.locator("k-image-lightbox");
  const viewer = lightbox.locator("k-pdf-canvas-viewer");
  await expect(viewer).toBeVisible();
  await expect(lightbox.locator("iframe")).toHaveCount(0);
  await expectPdfPageDrawn(lightbox);
  const firstPage = viewer.locator(".pdf-page").first();

  // Zooming lays the pages out wider and draws them again at the new size.
  const widthBefore = (await firstPage.boundingBox())!.width;
  await lightbox.getByRole("button", { name: "Zoom in" }).click();
  await expect(lightbox.locator(".lb-zoom-pct")).toHaveText("150%");
  await expect.poll(async () => (await firstPage.boundingBox())!.width).toBeGreaterThan(widthBefore * 1.4);
  await expectPdfPageDrawn(lightbox);

  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);
});

// Settings → Organisation → Storage is an admin cleanup tool. Deleting a file there must behave like
// deleting it on the card: the file leaves the card for everyone, live, through the same realtime
// path (card route echo → outbox → worker → Valkey → other clients).
test("an admin deletes a card file from Storage and an open card loses it live", async ({ page, signIn, pageAs, apiAs, uniqueName, testWorkspace }, testInfo) => {
  const api = await apiAs("amelia");
  // The workspace filter needs files in two workspaces; do not borrow demo attachments.
  const otherCard = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")!}/cards`, { data: { title: uniqueName("Other workspace file") } });
  expect(otherCard.ok(), await otherCard.text()).toBe(true);
  const { id: otherCardId } = await otherCard.json() as { id: string };
  const otherFile = await api.post(`/api/cards/${otherCardId}/attachments`, {
    multipart: { file: { name: "other-workspace.txt", mimeType: "text/plain", buffer: Buffer.from("Keep this file") } },
  });
  expect(otherFile.ok(), await otherFile.text()).toBe(true);
  const name = uniqueName("E2E storage cleanup");
  const created = await api.post("/api/workspaces", {
    data: { name, initialBoard: { name }, listNames: ["To do", "Done"], customFields: [] },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const workspace = await created.json() as { id: string; initialBoard: { id: string } };
  try {
    const boardId = workspace.initialBoard.id;
    const board = await (await api.get(`/api/boards/${boardId}?includeCards=false`)).json() as { lists: { id: string }[] };
    const card = await api.post(`/api/boards/${boardId}/lists/${board.lists[0]!.id}/cards`, { data: { title: name } });
    expect(card.ok(), await card.text()).toBe(true);
    const { id: cardId } = await card.json() as { id: string };
    const fileName = `${name.replace(/[^A-Za-z0-9-]+/g, "-")}.txt`;
    const uploaded = await api.post(`/api/cards/${cardId}/attachments`, {
      multipart: { file: { name: fileName, mimeType: "text/plain", buffer: Buffer.alloc(256 * 1024, "k") } },
    });
    expect(uploaded.ok(), await uploaded.text()).toBe(true);

    // A teammate has the card open while the admin cleans up.
    const teammate = await pageAs("marcus");
    await teammate.goto(`/b/${boardId}`);
    await expectBoardLoaded(teammate, name);
    const detail = await openCard(teammate, name);
    await expect(detail.locator(".attach-name").filter({ hasText: fileName })).toBeVisible();

    await signIn(page, "amelia");
    await page.goto("/settings/storage");
    const tabs = page.getByRole("navigation", { name: "Settings sections" });
    await expect(tabs.getByText("Your account", { exact: true })).toBeVisible();
    await expect(tabs.getByText("Organisation", { exact: true })).toBeVisible();
    await expect(tabs.getByRole("link", { name: "Storage" })).toHaveClass(/\bactive\b/);
    await expect(page.locator(".storage-usage-used")).toBeVisible();

    await expect(page.locator(".storage-file")).toHaveCount(2);
    await page.getByRole("combobox", { name: "Workspace" }).selectOption({ label: name });
    const row = page.locator(".storage-file").filter({ hasText: fileName });
    await expect(row).toHaveCount(1);
    await expect(page.locator(".storage-file")).toHaveCount(1);
    await expect(row).toContainText(name);
    await expect(row).toContainText("256.0 KB");
    await page.screenshot({ path: testInfo.outputPath("storage-settings.png"), fullPage: true });

    await row.getByRole("checkbox").check();
    await page.getByRole("button", { name: /Delete 1 · 256\.0 KB/ }).click();
    const confirm = page.getByRole("dialog", { name: "Delete this file?" });
    await expect(confirm).toContainText("256.0 KB");
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("Deleted 1 file, freeing 256.0 KB")).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(page.getByText("No files match these filters.")).toBeVisible();

    await expect(detail.locator(".attach-name").filter({ hasText: fileName })).toHaveCount(0);
    await teammate.screenshot({ path: testInfo.outputPath("teammate-card-after-cleanup.png") });

  } finally {
    const removed = await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: name } });
    expect(removed.ok(), await removed.text()).toBe(true);
  }
});

test("note videos open in the lightbox and deletion waits for the undo window", async ({ page, apiAs, signIn, testWorkspace }) => {
  const api = await apiAs("amelia");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/notes`, { data: { scope: "personal", title: "Video review" } });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = await created.json() as { id: string };
  const path = `/api/notes/${id}/attachments`;
  const file = upload("video", "note");
  const uploaded = await api.post(path, { multipart: { file } });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const attachment = await uploaded.json() as { id: string };
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}?view=notes&noteId=${id}`);
  const editor = page.locator("k-note-editor");
  const row = editor.locator(".ne-attach-row").filter({ hasText: file.name });
  await expectLightbox(editor, "video", () => row.locator(".ne-attach-thumb.is-video").click());

  const deletes: string[] = [];
  page.on("request", request => {
    if (request.method() === "DELETE" && request.url().includes(path)) deletes.push(new URL(request.url()).pathname);
  });
  const remove = row.getByRole("button", { name: "Delete attachment" });
  await remove.click();
  await expect(row).toHaveCount(0, { timeout: 1000 });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect(undo).toHaveCount(0);
  await expect(row).toBeVisible();
  expect(deletes).toEqual([]);

  const committed = page.waitForResponse(response => response.request().method() === "DELETE" && response.url().includes(path));
  await remove.click();
  await expect(row).toHaveCount(0, { timeout: 1000 });
  await expect(undo).toBeVisible();
  expect(deletes).toEqual([]);
  expect((await committed).ok()).toBe(true);
  expect(deletes).toEqual([`${path}/${attachment.id}`]);
  expect(await (await api.get(path)).json()).toEqual([]);
});
