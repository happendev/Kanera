import { provideZonelessChangeDetection } from "@angular/core";
import type { ComponentFixture} from "@angular/core/testing";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { closeHistory, undoDepth } from "@tiptap/pm/history";
import { loadCodeHighlighter } from "../../shared/code-highlight";
import { refreshCodeHighlighting } from "./description-editor-code-block";
import { DescriptionEditorComponent } from "./description-editor.component";

describe("DescriptionEditorComponent", () => {
  let api: { request: ReturnType<typeof vi.fn> };
  let fixture: ComponentFixture<DescriptionEditorComponent>;
  let uploadAndInsert: ReturnType<typeof vi.fn>;
  let attachmentIdsSnapshot: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    api = { request: vi.fn() };
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => document.body),
    });

    await TestBed.configureTestingModule({
      imports: [DescriptionEditorComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DescriptionEditorComponent);
    fixture.componentRef.setInput("value", "");
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("autofocus", false);
    fixture.detectChanges();
    if (fixture.componentInstance.editor) {
      fixture.componentInstance.editor.view.coordsAtPos = vi.fn(() => ({
        left: 10,
        right: 12,
        top: 10,
        bottom: 24,
      })) as typeof fixture.componentInstance.editor.view.coordsAtPos;
    }

    const uploader = (fixture.componentInstance as unknown as {
      uploader: {
        uploadAndInsert: typeof uploadAndInsert;
        attachmentIdsSnapshot: typeof attachmentIdsSnapshot;
      };
    }).uploader;
    uploadAndInsert = vi.fn();
    attachmentIdsSnapshot = vi.fn(() => []);
    uploader.uploadAndInsert = uploadAndInsert;
    uploader.attachmentIdsSnapshot = attachmentIdsSnapshot;
  });

  const sources = ["description", "comment"] as const;

  it("tracks edited content as unsaved until it is reset", () => {
    const unsavedWork = TestBed.inject(UnsavedWorkService);

    expect(unsavedWork.hasUnsavedWork()).toBe(false);
    fixture.componentInstance.setMarkdown("Pending change");
    expect(unsavedWork.hasUnsavedWork()).toBe(true);

    fixture.componentInstance.reset();
    expect(unsavedWork.hasUnsavedWork()).toBe(false);
  });

  it("treats a recovered value that differs from its published baseline as unsaved", () => {
    fixture.destroy();
    fixture = TestBed.createComponent(DescriptionEditorComponent);
    fixture.componentRef.setInput("value", "Recovered draft");
    fixture.componentRef.setInput("unsavedBaseline", "Published description");
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("autofocus", false);
    fixture.detectChanges();

    expect(TestBed.inject(UnsavedWorkService).hasUnsavedWork()).toBe(true);
  });

  for (const source of sources) {
    describe(`${source} attachments`, () => {
      beforeEach(() => {
        fixture.componentRef.setInput("attachmentSource", source);
        fixture.detectChanges();
      });

      it("uploads pasted files exposed through clipboard items", () => {
        const file = imageFile();
        const event = pasteEvent({ items: [clipboardFileItem(file)], files: [] });

        editorDom().dispatchEvent(event);

        expect(event.defaultPrevented).toBe(true);
        expectUpload(source, file);
      });

      it("does not upload unsupported pasted files", () => {
        const file = new File(["archive"], "archive.rar", { type: "application/vnd.rar" });
        const event = pasteEvent({ items: [clipboardFileItem(file)], files: [file] });

        editorDom().dispatchEvent(event);

        expect(event.defaultPrevented).toBe(false);
        expect(uploadAndInsert).not.toHaveBeenCalled();
      });

      it("preserves a pasted raw markdown table so it saves as renderable markdown", () => {
        const table = [
          "| Item              | In Stock | Price |",
          "| :---------------- | :------: | ----: |",
          "| Python Hat        |   True   | 23.99 |",
          "| SQL Hat           |   True   | 23.99 |",
          "| Codecademy Tee    |  False   | 19.99 |",
          "| Codecademy Hoodie |  False   | 42.99 |",
        ].join("\n");
        const event = pasteEvent({ items: [clipboardTextItem()], files: [], text: table });

        editorDom().dispatchEvent(event);
        fixture.detectChanges();

        expect(event.defaultPrevented).toBe(true);
        expect(uploadAndInsert).not.toHaveBeenCalled();
        expect(root().querySelector(".ProseMirror table")).not.toBeNull();
        expect(fixture.componentInstance.markdown()).toContain("| Item | In Stock | Price |");
        expect(fixture.componentInstance.markdown()).toContain("| Python Hat | True | 23.99 |");
        expect(fixture.componentInstance.markdown()).not.toContain("```");
      });

      it("does not upload unsupported dropped files", () => {
        const file = new File(["archive"], "archive.rar", { type: "application/vnd.rar" });
        const event = dragEvent("drop", { types: ["Files"], files: [file] });

        editorDom().dispatchEvent(event);

        expect(event.defaultPrevented).toBe(true);
        expect(uploadAndInsert).not.toHaveBeenCalled();
      });
    });
  }

  it("silently keeps validated fallback content without saving it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const editor = fixture.componentInstance.editor!;
    fixture.componentInstance.setMarkdown("Published description");
    const saveSpy = vi.fn();
    fixture.componentInstance.save.subscribe(saveSpy);
    const selectionBefore = editor.state.selection.from;

    editor.commands.insertContent({ type: "unsupportedNode" });
    fixture.detectChanges();

    expect(root().textContent).not.toContain("Some content could not be loaded");
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.from).toBe(selectionBefore);
    expect(saveSpy).not.toHaveBeenCalled();
    expect(fixture.componentInstance.markdown()).toBe("Published description");
    expect(warn).toHaveBeenCalledWith(
      "[DescriptionEditor] Content validation failed.",
      expect.objectContaining({ source: "description", compact: false }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Published description");
    warn.mockRestore();
  });

  it("preserves intentional empty paragraphs through a Markdown save and reload", async () => {
    fixture.componentInstance.editor?.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        { type: "paragraph" },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "there" }] },
        { type: "paragraph" },
        { type: "paragraph" },
        { type: "paragraph" },
        { type: "horizontalRule" },
      ],
    });
    const blockShape = () => Array.from(editorDom().children).map((element) =>
      `${element.tagName}:${element.textContent ?? ""}`,
    );
    const beforeReload = blockShape();
    const saved = fixture.componentInstance.markdown();

    expect(saved.match(/&nbsp;/g)).toHaveLength(5);

    fixture.componentInstance.setMarkdown(saved);
    await fixture.whenStable();

    expect(beforeReload).toEqual([
      "P:hello",
      "P:",
      "P:",
      "P:there",
      "P:",
      "P:",
      "P:",
      "HR:",
      // TipTap's generated cursor landing after a terminal non-paragraph block.
      "P:",
    ]);
    expect(blockShape()).toEqual(beforeReload);
    expect(fixture.componentInstance.markdown()).toBe(saved);
  });

  it.each([
    ["plain-text paste", false],
    ["Ctrl+Shift+V", true],
  ])("preserves every blank line during %s and after reload", async (_pasteKind, useShortcut) => {
    if (useShortcut) {
      editorDom().dispatchEvent(new KeyboardEvent("keydown", {
        key: "v",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
    }
    const event = pasteEvent({
      items: [clipboardTextItem()],
      files: [],
      text: "Alpha\n\n\nBeta\n\nGamma",
    });

    editorDom().dispatchEvent(event);
    await fixture.whenStable();

    const blockShape = () => Array.from(editorDom().children).map((element) =>
      `${element.tagName}:${element.textContent ?? ""}`,
    );
    expect(event.defaultPrevented).toBe(true);
    expect(blockShape()).toEqual(["P:Alpha", "P:", "P:", "P:Beta", "P:", "P:Gamma"]);

    const saved = fixture.componentInstance.markdown();
    expect(saved.match(/&nbsp;/g)).toHaveLength(3);
    fixture.componentInstance.setMarkdown(saved);
    await fixture.whenStable();

    expect(blockShape()).toEqual(["P:Alpha", "P:", "P:", "P:Beta", "P:", "P:Gamma"]);
  });

  it("drops unsafe pasted HTML and data images", () => {
    const event = pasteEvent({
      items: [clipboardTextItem()],
      files: [],
      text: "Safe text",
      html: '<p>Safe text</p><script>alert("unsafe")</script><img src="data:image/png;base64,AAAA">',
    });

    editorDom().dispatchEvent(event);
    fixture.detectChanges();

    expect(root().querySelector(".ProseMirror script")).toBeNull();
    expect(root().querySelector(".ProseMirror img")).toBeNull();
    expect(fixture.componentInstance.markdown()).toBe("Safe text");
  });

  it("preserves Shift+Enter hard breaks after save and reopen", () => {
    fixture.componentInstance.setMarkdown("First lineSecond line");
    fixture.componentInstance.editor?.commands.setTextSelection(textPosition("Second line") - 1);
    editorDom().dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }));
    fixture.detectChanges();

    const saved = fixture.componentInstance.markdown();
    expect(root().querySelector(".ProseMirror br")).not.toBeNull();
    fixture.componentInstance.setMarkdown(saved);
    fixture.detectChanges();

    expect(root().querySelector(".ProseMirror br")).not.toBeNull();
    expect(fixture.componentInstance.markdown()).toBe(saved);
  });

  it("keeps horizontal rules rendered after saving and reopening", () => {
    const markdown = [
      "Before",
      "",
      "---",
      "",
      "Between",
      "",
      "---",
      "",
      "After",
    ].join("\n");

    fixture.componentInstance.setMarkdown(markdown);
    fixture.detectChanges();

    expect(root().querySelectorAll(".ProseMirror hr")).toHaveLength(2);

    const savedMarkdown = fixture.componentInstance.markdown();
    fixture.destroy();
    fixture = TestBed.createComponent(DescriptionEditorComponent);
    fixture.componentRef.setInput("value", savedMarkdown);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("autofocus", false);
    fixture.detectChanges();

    expect(savedMarkdown).toBe(markdown);
    expect(root().querySelectorAll(".ProseMirror hr")).toHaveLength(2);
    expect(root().querySelector(".ProseMirror")?.textContent).toContain("Before");
    expect(root().querySelector(".ProseMirror")?.textContent).toContain("Between");
    expect(root().querySelector(".ProseMirror")?.textContent).toContain("After");
  });

  it("keeps an existing markdown table structured after reopening and editing", () => {
    const table = [
      "| Status | Owner |",
      "|---|---|",
      "| Ready | Ada |",
    ].join("\n");

    fixture.componentInstance.setMarkdown(table);
    fixture.detectChanges();
    fixture.componentInstance.editor?.commands.setTextSelection(textPosition("Ready") - 1);
    fixture.componentInstance.editor?.commands.insertContent("Almost ");
    fixture.detectChanges();

    const markdown = fixture.componentInstance.markdown();
    expect(root().querySelector(".ProseMirror table")).not.toBeNull();
    expect(markdown).toContain("| Status | Owner |");
    expect(markdown).toMatch(/\|\s*---\s*\|\s*---\s*\|/);
    expect(markdown).toContain("| Almost Ready | Ada |");
    expect(markdown).not.toContain("```");
  });

  it("separates saved markdown tables from surrounding paragraphs", () => {
    fixture.componentInstance.setMarkdown([
      "Before",
      "",
      "| Status | Owner |",
      "|---|---|",
      "| Ready | Ada |",
      "",
      "After",
    ].join("\n"));
    fixture.detectChanges();

    const markdown = fixture.componentInstance.markdown();
    expect(markdown).toContain("Before\n\n| Status | Owner |");
    expect(markdown).toContain("| Ready | Ada |\n\nAfter");
  });

  it("round-trips multiple blocks, hard breaks, and escaped pipes in table cells", () => {
    fixture.componentInstance.editor?.commands.setContent({
      type: "doc",
      content: [{
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Status" }] }] },
              { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Owner" }] }] },
            ],
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  { type: "paragraph", content: [{ type: "text", text: "Ready | blocked" }] },
                  { type: "paragraph", content: [{ type: "text", text: "Needs review" }] },
                ],
              },
              {
                type: "tableCell",
                content: [{
                  type: "paragraph",
                  content: [{ type: "text", text: "Ada" }, { type: "hardBreak" }, { type: "text", text: "Grace" }],
                }],
              },
            ],
          },
        ],
      }],
    });
    fixture.detectChanges();

    const saved = fixture.componentInstance.markdown();
    expect(saved).toContain("Ready \\| blocked<br>Needs review");
    expect(saved).toContain("Ada<br>Grace");
    fixture.componentInstance.setMarkdown(saved);
    fixture.detectChanges();

    expect(root().querySelector(".ProseMirror table")).not.toBeNull();
    expect(fixture.componentInstance.markdown()).toContain("Ready \\| blocked");
  });

  it("keeps list-like text typed after a hard break as plain text", () => {
    fixture.componentInstance.editor?.commands.setContent({
      type: "doc",
      content: [{
        type: "paragraph",
        content: [
          { type: "text", text: "Notes" },
          { type: "hardBreak" },
          { type: "hardBreak" },
          { type: "text", text: "1. First" },
          { type: "hardBreak" },
          { type: "text", text: "- Second" },
          { type: "hardBreak" },
          { type: "text", text: "# Third" },
        ],
      }],
    });
    const content = fixture.componentInstance.editor!.getJSON().content;

    const saved = fixture.componentInstance.markdown();
    expect(saved).toBe("Notes\\\n\\\n1\\. First\\\n\\- Second\\\n\\# Third");
    fixture.componentInstance.setMarkdown(saved);
    expect(fixture.componentInstance.editor!.getJSON().content).toEqual(content);
  });

  it("keeps indented, ')'-numbered and '=' lines after a hard break as plain text", () => {
    const text = (value: string) => ({ type: "text", text: value });
    const hardBreak = { type: "hardBreak" };
    fixture.componentInstance.editor?.commands.setContent({
      type: "doc",
      content: [{
        type: "paragraph",
        content: [
          text("RSA leads:"), hardBreak,
          text("  - Leads2Business"), hardBreak,
          text("\t> Quoted"), hardBreak,
          text("1) MiningIQ"), hardBreak,
          text("==="),
        ],
      }],
    });

    fixture.componentInstance.setMarkdown(fixture.componentInstance.markdown());

    // Markdown drops a continuation line's indent; what matters is that no line reopens as a
    // list, quote or heading and strands the break's backslash.
    const reopened = fixture.componentInstance.editor!.getJSON().content;
    expect(reopened).toHaveLength(1);
    expect(reopened?.[0]?.type).toBe("paragraph");
    expect(fixture.componentInstance.editor!.getText()).toBe(
      "RSA leads:\n- Leads2Business\n> Quoted\n1) MiningIQ\n===",
    );
  });

  it("drops a hard break that has nothing visible after it in its block", () => {
    const text = (value: string) => ({ type: "text", text: value });
    const hardBreak = { type: "hardBreak" };
    const item = (...content: unknown[]) => ({ type: "listItem", content: [{ type: "paragraph", content }] });
    fixture.componentInstance.editor?.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [text("RSA leads:"), hardBreak, text(" ")] },
        { type: "bulletList", content: [item(text("Leads2Business"), hardBreak, text("  "), hardBreak), item(text("MiningIQ"))] },
      ],
    });

    const saved = fixture.componentInstance.markdown();

    expect(saved).not.toContain("\\");
    fixture.componentInstance.setMarkdown(saved);
    expect(fixture.componentInstance.editor!.getText()).not.toContain("\\");
  });

  it("repairs stray hard-break backslashes saved by earlier versions on reopen", () => {
    fixture.componentInstance.setMarkdown("RSA leads:\\\n- Leads2Business\\\n- MiningIQ\n\nPath C:\\\\");

    expect(fixture.componentInstance.markdown()).toBe("RSA leads:\n\n- Leads2Business\n- MiningIQ\n\nPath C:\\\\");
  });

  it("keeps the Kanera Markdown compatibility corpus stable", () => {
    const corpus = [
      "@[Ada Lovelace](kanera-user:123e4567-e89b-12d3-a456-426614174000) and [release](https://example.com/release)",
      "",
      "- Parent",
      "  1. Nested numbered",
      "     - [ ] Nested task",
      "",
      "| Value | Owner |",
      "|---|---|",
      "| A \\| B<br>Second block | Ada |",
      "",
      "```md",
      "# This remains code",
      "- [ ] not a task",
      "```",
      "",
      "---",
      "",
      "![Diagram](https://example.com/diagram.png)",
      "",
      "Emoji :rocket:",
    ].join("\n");

    fixture.componentInstance.setMarkdown(corpus);
    fixture.detectChanges();
    const saved = fixture.componentInstance.markdown();
    fixture.componentInstance.setMarkdown(saved);
    fixture.detectChanges();

    expect(saved).toContain("@[Ada Lovelace](kanera-user:123e4567-e89b-12d3-a456-426614174000)");
    expect(saved).toContain("[release](https://example.com/release)");
    expect(saved).toContain("- [ ] Nested task");
    expect(saved).toContain("A \\| B<br>Second block");
    expect(saved).toContain("# This remains code");
    expect(saved).toContain("---");
    expect(saved).toContain("![Diagram](https://example.com/diagram.png)");
    expect(saved).toContain("🚀");
    expect(fixture.componentInstance.markdown()).toBe(saved);
  });

  it("persists image attribute updates to Markdown", () => {
    fixture.componentInstance.setMarkdown("![Original](https://example.com/image.png)");
    const editor = fixture.componentInstance.editor!;
    let imagePos = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== "image") return true;
      imagePos = pos;
      return false;
    });
    editor.commands.setNodeSelection(imagePos);
    editor.commands.updateAttributes("image", { alt: "Updated diagram", title: "Release" });
    fixture.detectChanges();

    expect(fixture.componentInstance.markdown()).toContain('![Updated diagram](https://example.com/image.png "Release")');
  });

  it("keeps markdown task lists structured after reopening and editing", () => {
    fixture.componentInstance.setMarkdown("- [ ] Draft release note\n- [x] Ship fix");
    fixture.detectChanges();
    fixture.componentInstance.editor?.commands.setTextSelection(textPosition("Draft") - 1);
    fixture.componentInstance.editor?.commands.insertContent("Write ");
    fixture.detectChanges();

    const markdown = fixture.componentInstance.markdown();
    expect(root().querySelector(".ProseMirror ul[data-type='taskList']")).not.toBeNull();
    const taskItems = root().querySelectorAll<HTMLElement>(".ProseMirror li[data-type='taskItem']");
    expect(taskItems).toHaveLength(2);
    expect(markdown).toContain("- [ ] Write Draft release note");
    expect(markdown).toContain("- [x] Ship fix");

    const checkbox = taskItems[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    checkbox.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.markdown()).toContain("- [x] Write Draft release note");
  });

  it("keeps durable markdown links and mentions after reopening", () => {
    fixture.componentInstance.setMarkdown([
      "@[Ada Lovelace](kanera-user:123e4567-e89b-12d3-a456-426614174000) wrote:",
      "",
      "[Release plan](https://example.com/release)",
    ].join("\n"));
    fixture.detectChanges();

    const markdown = fixture.componentInstance.markdown();
    expect(markdown).toContain("@[Ada Lovelace](kanera-user:123e4567-e89b-12d3-a456-426614174000)");
    expect(markdown).toContain("[Release plan](https://example.com/release)");
    expect(markdown).not.toContain("&lt;a");
  });

  it("keeps text typed at the end of a reopened mention outside the mention link", () => {
    fixture.componentInstance.setMarkdown(
      "@[Ada Lovelace](kanera-user:123e4567-e89b-12d3-a456-426614174000)",
    );
    fixture.detectChanges();
    fixture.componentInstance.editor?.commands.setTextSelection(textPosition("Ada Lovelace") + "Ada Lovelace".length);

    typeText(" followed up");
    fixture.detectChanges();

    expect(fixture.componentInstance.markdown()).toBe(
      "@[Ada Lovelace](kanera-user:123e4567-e89b-12d3-a456-426614174000) followed up",
    );
  });

  describe("code blocks", () => {
    function editor() {
      return fixture.componentInstance.editor!;
    }

    function typeText(text: string) {
      for (const char of text) {
        const view = editor().view;
        const { from, to } = view.state.selection;
        const handled = view.someProp("handleTextInput", (handle) => handle(view, from, to, char, () => view.state.tr.insertText(char, from, to)));
        if (!handled) view.dispatch(view.state.tr.insertText(char, from, to));
      }
    }

    function pressEnter() {
      const view = editor().view;
      view.someProp("handleKeyDown", (handle) => handle(view, new KeyboardEvent("keydown", { key: "Enter" })));
    }

    it("keeps fenced code Markdown unchanged and highlights it once the grammars load", async () => {
      const fence = "```ts\nconst answer: number = 42;\n```";
      editor().commands.setContent(fence);
      await loadCodeHighlighter();
      refreshCodeHighlighting(editor());

      expect(fixture.componentInstance.markdown()).toBe(fence);
      const block = root().querySelector(".ProseMirror .k-code-block");
      expect(block?.querySelector("pre > code.language-ts")?.textContent).toBe("const answer: number = 42;");
      expect(block?.querySelector(".hljs-keyword")?.textContent).toBe("const");
      expect(block?.querySelector("button.k-code-copy")?.getAttribute("aria-label")).toBe("Copy code");
      expect(editor().getJSON().content?.[0]).toMatchObject({ type: "codeBlock", attrs: { language: "ts" } });
    });

    it("re-highlights without a content change, so drafts and undo history are untouched", async () => {
      editor().commands.setContent("```js\nlet a = 1\n```");
      await loadCodeHighlighter();
      const changes: string[] = [];
      fixture.componentInstance.contentChange.subscribe((markdown) => changes.push(markdown));
      const before = editor().state.doc;

      refreshCodeHighlighting(editor());

      expect(changes).toEqual([]);
      expect(editor().state.doc.eq(before)).toBe(true);
      expect(root().querySelector(".ProseMirror .hljs-keyword")?.textContent).toBe("let");
    });

    it("takes a language typed straight after the fence as the block's language", async () => {
      await loadCodeHighlighter();
      editor().commands.focus("end");
      typeText("```");
      typeText("ts");
      pressEnter();
      typeText("const a = 1");

      expect(editor().getJSON().content?.[0]).toMatchObject({ type: "codeBlock", attrs: { language: "ts" } });
      expect(fixture.componentInstance.markdown()).toBe("```ts\nconst a = 1\n```");
      expect(root().querySelector(".ProseMirror .hljs-keyword")?.textContent).toBe("const");
    });

    it("keeps an unknown first word as code", async () => {
      await loadCodeHighlighter();
      editor().commands.focus("end");
      typeText("```");
      typeText("hello");
      pressEnter();

      expect(editor().getJSON().content?.[0]).toMatchObject({ type: "codeBlock", attrs: { language: null } });
      expect(editor().state.doc.firstChild?.textContent).toBe("hello\n");
    });

    it("adopts a language only from the sole, complete first line of an unlabelled code block", async () => {
      await loadCodeHighlighter();
      const cases: { markdown: string; cursor?: number; language: string | null; text: string }[] = [
        // Already labelled: Enter is a newline.
        { markdown: "```py\nts\n```", language: "py", text: "ts\n" },
        // Caret before the end of the word.
        { markdown: "```\nts\n```", cursor: 2, language: null, text: "t\ns" },
        // More than a bare language name.
        { markdown: "```\nts x\n```", language: null, text: "ts x\n" },
        { markdown: "```\nx ts\n```", language: null, text: "x ts\n" },
      ];
      for (const { markdown, cursor, language, text } of cases) {
        editor().commands.setContent(markdown);
        editor().commands.setTextSelection(cursor ?? editor().state.doc.firstChild!.nodeSize - 1);
        pressEnter();
        expect(editor().state.doc.firstChild?.attrs["language"], markdown).toBe(language);
        expect(editor().state.doc.firstChild?.textContent, markdown).toBe(text);
      }

      editor().commands.setContent("ts");
      editor().commands.focus("end");
      pressEnter();
      expect(editor().getJSON().content?.map((node) => node.type)).toEqual(["paragraph", "paragraph"]);
    });

    it("still leaves a code block on a third Enter at its end", async () => {
      await loadCodeHighlighter();
      editor().commands.setContent("```ts\nx\n```");
      editor().commands.setTextSelection(editor().state.doc.firstChild!.nodeSize - 1);
      pressEnter();
      pressEnter();
      pressEnter();

      expect(editor().state.doc.firstChild?.textContent).toBe("x");
      expect(editor().state.selection.$from.parent.type.name).toBe("paragraph");
    });

    it("keeps the code element's language class in step with the block", () => {
      editor().commands.setContent("```\nx\n```");
      const code = () => root().querySelector(".ProseMirror .k-code-block code")!;
      expect(code().className).toBe("");

      editor().commands.updateAttributes("codeBlock", { language: "py" });
      expect(code().className).toBe("language-py");
      editor().commands.setTextSelection(1);
      editor().commands.updateAttributes("codeBlock", { language: "ts" });
      expect(code().className).toBe("language-ts");
    });

    it("leaves the caret alone when the copy button is pressed", () => {
      editor().commands.setContent("```\nx\n```");
      const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });

      root().querySelector(".ProseMirror button.k-code-copy")!.dispatchEvent(press);

      expect(press.defaultPrevented).toBe(true);
    });

    it("re-highlights outside undo history and only touches code blocks", async () => {
      editor().commands.setContent("Intro\n\n```js\nlet a = 1\n```");
      await loadCodeHighlighter();
      // End the setContent undo group so a recorded refresh would add its own entry.
      editor().view.dispatch(closeHistory(editor().state.tr));
      const depth = undoDepth(editor().state) as number;

      refreshCodeHighlighting(editor());

      expect(undoDepth(editor().state)).toBe(depth);
      expect(root().querySelector(".ProseMirror p")?.textContent).toBe("Intro");
    });

    it("copies the block's code from its copy button", async () => {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
      editor().commands.setContent("Intro\n\n```py\nprint(1)\nprint(2)\n```");

      const copy = root().querySelector<HTMLButtonElement>(".ProseMirror button.k-code-copy")!;
      copy.click();
      await vi.waitFor(() => expect(copy.getAttribute("aria-label")).toBe("Copied"));

      expect(writeText).toHaveBeenCalledWith("print(1)\nprint(2)");
      expect(fixture.componentInstance.markdown()).toBe("Intro\n\n```py\nprint(1)\nprint(2)\n```");
    });
  });

  function editorDom(): HTMLElement {
    return root().querySelector(".ProseMirror") as HTMLElement;
  }

  function typeText(text: string) {
    const editor = fixture.componentInstance.editor;
    if (!editor) throw new Error("Editor is not mounted");
    for (const character of text) {
      const { from, to } = editor.state.selection;
      let handled = false;
      editor.view.someProp("handleTextInput", (handler) => {
        if (!handler(editor.view, from, to, character, () => editor.state.tr.insertText(character, from, to))) return false;
        handled = true;
        return true;
      });
      if (!handled) editor.view.dispatch(editor.state.tr.insertText(character, from, to));
    }
  }

  function textPosition(text: string): number {
    let found: number | null = null;
    fixture.componentInstance.editor?.state.doc.descendants((node, pos) => {
      const index = node.text?.indexOf(text) ?? -1;
      if (index < 0) return true;
      found = pos + index + 1;
      return false;
    });
    if (found === null) throw new Error(`Could not find editor text "${text}"`);
    return found;
  }

  function root(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function imageFile(name = "screenshot.png"): File {
    return new File(["image"], name, { type: "image/png" });
  }

  function clipboardFileItem(file: File): DataTransferItem {
    return {
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    } as DataTransferItem;
  }

  function clipboardTextItem(): DataTransferItem {
    return {
      kind: "string",
      type: "text/plain",
      getAsFile: () => null,
    } as DataTransferItem;
  }

  function pasteEvent(data: { items: DataTransferItem[]; files: File[]; text?: string; html?: string }): ClipboardEvent {
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: data.items,
        files: data.files,
        getData: vi.fn((type: string) => {
          if (type === "text/plain") return data.text ?? "";
          if (type === "text/html") return data.html ?? "";
          return "";
        }),
      },
    });
    return event;
  }

  function dragEvent(type: "dragover" | "drop", data: { types: string[]; files: File[] }): DragEvent {
    const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(event, "dataTransfer", {
      value: {
        types: data.types,
        files: data.files,
      },
    });
    return event;
  }

  function expectUpload(source: "description" | "comment", file: File, callIndex = 0) {
    expect(uploadAndInsert).toHaveBeenNthCalledWith(
      callIndex + 1,
      file,
      fixture.componentInstance.editor,
      { kind: "card", id: "card-1" },
      source,
    );
  }
});
