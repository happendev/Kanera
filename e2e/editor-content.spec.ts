import { createCardApi, json, execE2eSql } from "./support/helpers";
import type { Locator } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { expectBoardLoaded, openCard, openBoard } from "./support/ui";
import { readFileSync } from "node:fs";
import path from "node:path";

async function selectWord(editor: Locator, word: string) {
  await editor.focus();
  await editor.evaluate(async (element, selectedWord) => {
    // Let focus restoration finish, then notify the editor of the native selection.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const start = node.textContent?.indexOf(selectedWord) ?? -1;
      if (start < 0) continue;
      window.getSelection()!.setBaseAndExtent(node, start, node, start + selectedWord.length);
      document.dispatchEvent(new Event("selectionchange"));
      return;
    }
    throw new Error(`Editor word not found: ${selectedWord}`);
  }, word);
}

async function expectSavedFormatting(viewer: Locator) {
  await expect(viewer.locator("code")).toHaveText("code");
  await expect(viewer.locator("a")).toHaveText("link");
  await expect(viewer.locator("a")).toHaveAttribute("href", "https://example.com/docs");
  await expect(viewer.locator("del")).toHaveText("retired");
  await expect(viewer.locator("strong")).toHaveText("current");
  await expect(viewer.locator("p")).toHaveText("code link retired plain current");
}

test("editor shortcuts produce formatting that survives save and reload", async ({ page, signIn, apiAs, uniqueName, testWorkspace }) => {
  const api = await apiAs("amelia");
  const title = uniqueName("Editor shortcuts");
  const { boardId, boardName, lists } = testWorkspace;
  const response = await api.post(`/api/boards/${boardId}/lists/${lists.get("Backlog")!}/cards`, { data: { title } });
  expect(response.ok(), await response.text()).toBe(true);
  await signIn(page, "amelia", `/b/${boardId}`);
  await expectBoardLoaded(page, boardName);
  const detail = await openCard(page, title);
  await detail.locator(".description-viewer-wrap").click();
  const editor = detail.locator("k-description-editor");
  const document = editor.locator(".tiptap");
  await document.fill("code link retired plain current");

  await selectWord(document, "code");
  await page.keyboard.press("Control+Backquote");
  await expect(document.locator("code")).toHaveText("code");
  await selectWord(document, "link");
  await page.keyboard.press("Control+k");
  const linkInput = editor.locator(".de-link-input");
  await linkInput.fill("https://example.com/docs");
  await linkInput.press("Enter");

  await selectWord(document, "retired");
  await page.keyboard.press("Control+Shift+s");
  await selectWord(document, "plain");
  await page.keyboard.press("Control+b");
  await expect(document.locator("strong")).toHaveText("plain");
  await page.keyboard.press("Control+Backslash");
  await expect(document.locator("strong")).toHaveCount(0);
  await selectWord(document, "current");
  await page.keyboard.press("Control+b");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expectSavedFormatting(detail.locator(".description-viewer-wrap"));

  await page.goto(`/b/${boardId}`);
  await expectBoardLoaded(page, boardName);
  const reopened = (await openCard(page, title)).locator(".description-viewer-wrap");
  await expectSavedFormatting(reopened);
});

const imageFiles = ["sample.png", "sample.jpg"].map((name) => ({
  name,
  mimeType: name.endsWith("png") ? "image/png" : "image/jpeg",
  buffer: readFileSync(path.join(__dirname, "fixtures", name)),
}));

async function imageSources(container: Locator): Promise<string[]> {
  // Viewers refresh signed query parameters and omit download names; the storage path identifies
  // the original attachment and exposes any accidental re-upload.
  return container.locator("img").evaluateAll((images) => images.map((image) => new URL(image.getAttribute("src") ?? "", location.href).pathname));
}

async function expectImages(container: Locator, sources: string[]) {
  await expect.poll(() => imageSources(container)).toEqual(sources);
}

async function insertImages(editor: Locator) {
  // Keep both images and the drop position visible without depending on the fixture dimensions.
  await editor.page().addStyleTag({ content: "k-description-editor .tiptap img { max-height: 100px !important; width: auto !important; }" });
  for (const [index, image] of imageFiles.entries()) {
    await editor.locator("input[type=file]").setInputFiles(image);
    await expect(editor.locator(".tiptap img")).toHaveCount(index + 1);
    await expect(editor.locator(".de-uploading")).toHaveCount(0);
  }
  return imageSources(editor.locator(".tiptap"));
}

async function moveImageWithFilePayload(editor: Locator) {
  await editor.scrollIntoViewIfNeeded();
  // Native image drags can carry a file alongside ProseMirror's HTML. Explicitly retain that file
  // so this regression also runs on Chromium versions that clear it after dragstart.
  await editor.locator(".tiptap").evaluate((element, encoded) => {
    const source = element.querySelector("img")!;
    const target = element.querySelector("p:last-child")!;
    const transfer = new DataTransfer();
    const start = source.getBoundingClientRect();
    source.dispatchEvent(new DragEvent("dragstart", {
      bubbles: true, cancelable: true, dataTransfer: transfer,
      clientX: start.x + 10, clientY: start.y + 10,
    }));
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    transfer.items.add(new File([bytes], "dragged-image.png", { type: "image/png" }));
    const end = target.getBoundingClientRect();
    for (const type of ["dragover", "drop"]) {
      target.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: true, dataTransfer: transfer,
        clientX: end.x + 10, clientY: end.y + end.height / 2,
      }));
    }
    element.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
  }, imageFiles[0]!.buffer.toString("base64"));
}

// Description and scratchpad are the two image editors with their own save paths. Comments and notes
// share the description editor's image handling and are not repeated here.
for (const surface of ["description", "scratchpad"] as const) {
  test(`${surface} image drag moves the original without another upload`, async ({ page, signIn, apiAs, uniqueName }) => {
    const api = await apiAs("amelia");
    const name = uniqueName(`Image reorder ${surface}`);
    const created = await api.post("/api/workspaces", {
      data: { name, initialBoard: { name }, listNames: ["To do", "Done"], customFields: [] },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const workspace = await created.json() as { id: string; initialBoard: { id: string } };
    const boardId = workspace.initialBoard.id;
    let scratchpadId: string | undefined;
    try {
      let url = `/b/${boardId}`;
      if (surface === "scratchpad") {
        const response = await api.post("/api/scratchpad/notes", { data: { title: name } });
        expect(response.ok(), await response.text()).toBe(true);
        scratchpadId = (await response.json() as { id: string }).id;
        url = "/scratchpad";
      } else {
        const board = await (await api.get(`/api/boards/${boardId}?includeCards=false`)).json() as { lists: { id: string }[] };
        const response = await api.post(`/api/boards/${boardId}/lists/${board.lists[0]!.id}/cards`, { data: { title: name } });
        expect(response.ok(), await response.text()).toBe(true);
      }
      await signIn(page, "amelia");
      const open = async () => {
        await page.goto(url);
        if (surface === "scratchpad") {
          await page.locator(".page-trigger").click();
          await page.locator(".page-list-item").filter({ hasText: name }).click();
          await expect(page.locator(".page-trigger-label")).toHaveText(name);
          return page.locator("k-scratchpad-panel .tiptap");
        }
        await expectBoardLoaded(page, name);
        const detail = await openCard(page, name);
        return detail.locator(".description-viewer-wrap");
      };
      const viewer = await open();
      if (surface === "description") await viewer.click();
      const editor = page.locator("k-description-editor").visible();
      let uploads = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/attachments")) uploads++;
      });
      const sources = await insertImages(editor);
      // ProseMirror groups edits within 500ms. Let the uploads' history group close so undo checks
      // the drag by itself, rather than also undoing the just-finished uploads.
      await page.waitForTimeout(600);
      const document = editor.locator(".tiptap");
      const reordered = [...sources].reverse();
      if (surface === "description") {
        await document.locator("img").first().dragTo(document.locator(":scope > p").last());
        await expectImages(document, reordered);
        await document.press("Control+z");
        await expectImages(document, sources);
      }
      await moveImageWithFilePayload(editor);
      await expectImages(document, reordered);
      await expect(editor.locator(".de-uploading")).toHaveCount(0);
      expect(uploads).toBe(2);
      await document.press("Control+z");
      await expectImages(document, sources);
      await document.press("Control+Shift+z");
      await expectImages(document, reordered);
      if (surface === "scratchpad") {
        await expect.poll(async () => {
          const notes = await (await api.get("/api/scratchpad/notes")).json() as { id: string; content: string }[];
          const content = notes.find((note) => note.id === scratchpadId)?.content ?? "";
          return Array.from(content.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g), (match) => new URL(match[1]!, page.url()).pathname);
        }).toEqual(reordered);
      } else {
        await editor.getByRole("button", { name: "Save", exact: true }).click();
        await expectImages(viewer, reordered);
      }
      await expectImages(await open(), reordered);
      expect(uploads).toBe(2);
    } finally {
      // Leave the mounted editor before removing its backing data.
      await page.goto("/");
      if (scratchpadId) expect((await api.delete(`/api/scratchpad/notes/${scratchpadId}`)).ok()).toBe(true);
      expect((await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: name } })).ok()).toBe(true);
    }
  });
}

const flowchart = [
  "```mermaid",
  "flowchart TD",
  "    A[\"Submit request<br/>from the phone\"] --> B{\"Approved?\"}",
  "    B -- Yes --> C[\"Add permissions\"]",
  "    B -- No --> D[\"Denied\"]",
  "```",
].join("\n");
const broken = ["```mermaid", "flowchart TD", "    A -->", "```"].join("\n");

// Full-size viewers (description, notes, Markdown attachments) draw ```mermaid fences as SVG;
// compact ones (comments) keep the source. A fence that does not parse keeps its source with a note.
test("mermaid fences render as diagrams in full viewers and stay code in comments", async ({ page, apiAs, signIn, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const title = uniqueName("E2E mermaid card");
  const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
    data: { title, description: `Flow:\n\n${flowchart}\n\nBroken:\n\n${broken}` },
  }));
  await json(await api.post(`/api/cards/${card.id}/comments`, { data: { body: `In a comment:\n\n${flowchart}` } }));
  await json(await api.post(`/api/cards/${card.id}/attachments`, {
    multipart: { file: { name: "e2e-flow.md", mimeType: "text/markdown", buffer: Buffer.from(`# Flow\n\n${flowchart}\n`) } },
  }));
  const note = await json<{ id: string }>(await api.post(`/api/workspaces/${testWorkspace.id}/notes`, {
    data: { title: uniqueName("Mermaid note"), scope: "personal" },
  }));
  await json(await api.patch(`/api/notes/${note.id}`, { data: { content: flowchart } }));

  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const detail = await openCard(page, title);

  const description = detail.locator("k-card-detail-description k-description-viewer");
  const diagram = description.locator(".dv-mermaid svg");
  await expect(diagram).toHaveCount(1);
  // Wrapped labels split across tspans with no space between them, so match single-line labels.
  await expect(diagram).toContainText("Approved?");
  await expect(diagram).toContainText("Denied");
  // Labels stay pure SVG so the sanitizer's SVG profile keeps them; foreignObject would be stripped.
  await expect(diagram.locator("foreignObject")).toHaveCount(0);
  await expect(description.locator("pre code.language-mermaid")).toHaveCount(1);
  await expect(description.locator(".dv-mermaid-error")).toHaveText("This diagram couldn't be drawn.");

  // Narrow layouts split Detail and Activity into tabs; wide ones show both and have no tab.
  const activityTab = detail.locator(".col-tabs").getByRole("button", { name: "Activity" });
  if (await activityTab.isVisible()) await activityTab.click();
  const comment = detail.locator(".comment").filter({ hasText: "In a comment" });
  await expect(comment.locator("pre code.language-mermaid")).toHaveCount(1);
  await expect(comment.locator(".dv-mermaid")).toHaveCount(0);

  const detailTab = detail.locator(".col-tabs").getByRole("button", { name: "Detail" });
  if (await detailTab.isVisible()) await detailTab.click();
  await detail.locator("li.attach-row").filter({ hasText: "e2e-flow.md" }).locator("a.attach-name").click();
  const lightbox = page.locator("k-image-lightbox");
  await expect(lightbox.locator(".lb-markdown .dv-mermaid svg")).toContainText("Approved?");
  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);

  await page.goto(`/w/${testWorkspace.id}/notes?noteId=${note.id}`);
  await expect(page.locator("k-note-editor .dv-mermaid svg")).toContainText("Approved?");
});

test("typed code fences are highlighted and copyable while editing and after saving", async ({ page, apiAs, signIn, testWorkspace, uniqueName }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const api = await apiAs("amelia");
  const title = uniqueName("E2E code card");
  const card = await createCardApi(api, testWorkspace.boardId, testWorkspace.lists.get("Backlog")!, title);
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);
  const detail = await openCard(page, title);

  await detail.locator(".description-viewer-wrap").click();
  const editor = detail.locator("k-description-editor");
  const document = editor.locator(".tiptap");
  await document.click();
  // The fence becomes a block at the third backtick; Enter after "ts" makes it the block's language.
  await page.keyboard.type("```");
  await page.keyboard.type("ts");
  await page.keyboard.press("Enter");
  await page.keyboard.type("const answer: number = 42;");

  const editing = document.locator(".k-code-block");
  await expect(editing.locator("code.language-ts")).toHaveText("const answer: number = 42;");
  await expect(editing.locator(".hljs-keyword").first()).toHaveText("const");
  await expect(editing.locator(".hljs-number")).toHaveText("42");
  await expect(editing.getByRole("button", { name: "Copy code" })).toHaveCount(1);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);

  // Highlighting is display only: the stored Markdown is the plain fence.
  const saved = await json<{ card: { description: string } }>(await api.get(`/api/cards/${card.id}/detail`));
  expect(saved.card.description).toBe("```ts\nconst answer: number = 42;\n```");

  const viewer = detail.locator(".description-viewer-wrap .k-code-block");
  await expect(viewer.locator(".hljs-keyword").first()).toHaveText("const");
  await expect(viewer.locator(".hljs-number")).toHaveText("42");
  const copy = viewer.getByRole("button", { name: "Copy code" });
  await viewer.hover();
  await copy.click();
  await expect(viewer.getByRole("button", { name: "Copied" })).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("const answer: number = 42;");
  // Copying does not open the description editor that a click on the viewer otherwise opens.
  await expect(editor).toHaveCount(0);
});

test("content submitted directly through the API cannot inject app chrome, active controls or scripts", async ({ page, apiAs, signIn, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const me = await (await api.get("/api/me")).json() as { id: string };
  const createdNote = await api.post(`/api/workspaces/${testWorkspace.id}/notes`, { data: { title: uniqueName("Legacy icon"), scope: "personal" } });
  expect(createdNote.status(), await createdNote.text()).toBe(201);
  const note = await createdNote.json() as { id: string };
  const unsafeIcon = "file-text cdk-overlay-container";
  expect((await api.patch(`/api/notes/${note.id}`, { data: { icon: unsafeIcon } })).status()).toBe(400);
  expect(note.id).toMatch(/^[0-9a-f-]{36}$/);
  // Older importers could persist arbitrary icon text. Reproduce that historical
  // state only in this test-owned note, since today's HTTP boundary rejects it.
  execE2eSql(`update note set icon='file-text cdk-overlay-container' where id='${note.id}'`);
  const title = uniqueName("Content boundary");
  const description = [
    '<span class="cdk-overlay-container" style="position:fixed;inset:0;z-index:2147483647;--accent:red">Overlay marker</span>',
    '<input type="password">',
    '<a href="javascript:window.__kaneraUnsafeExecuted=true">Unsafe link</a>',
    '<script>window.__kaneraUnsafeExecuted=true</script>',
    '- [x] Keep checkbox',
    `@[Amelia](kanera-user:${me.id})`,
    `[Legacy icon](/w/${testWorkspace.id}/notes?noteId=${note.id})`,
    '| Left | Right |\n| :--- | ---: |\n| Data | More |',
    '```html\n<script>literal code sample</script>\n```',
  ].join("\n\n");
  const response = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title, description } });
  expect(response.status(), await response.text()).toBe(201);
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const detail = await openCard(page, title);
  const viewer = detail.locator("k-card-detail-description k-description-viewer");
  const marker = viewer.locator("span").filter({ hasText: /^Overlay marker$/ });
  await expect(marker).toHaveCount(1);
  await expect(marker).not.toHaveClass(/cdk-overlay-container/);
  await expect(marker).not.toHaveAttribute("style", /position|inset|z-index|--accent/);
  await expect(viewer.locator('input[type="password"]')).toHaveCount(0);
  await expect(viewer.locator('input[type="checkbox"]')).toBeDisabled();
  await expect(viewer.locator('a[href^="javascript:"]')).toHaveCount(0);
  await expect(viewer.locator("script")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __kaneraUnsafeExecuted?: boolean }).__kaneraUnsafeExecuted)).toBeUndefined();
  await expect(viewer.locator("code.language-html")).toContainText("<script>literal code sample</script>");
});
