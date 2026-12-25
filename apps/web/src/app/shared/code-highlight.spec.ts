import { afterEach, describe, expect, it, vi } from "vitest";
import { codeLanguage, copyCodeBlock, createCodeCopyButton, deferredLowlight, highlightCodeElement, loadCodeHighlighter } from "./code-highlight";

describe("code highlighting", () => {
  it("highlights nothing until the grammars load, then delegates to them", async () => {
    // A fresh module instance: other specs in the same run may already have loaded the grammars.
    vi.resetModules();
    const { deferredLowlight, loadCodeHighlighter, loadedCodeHighlighter } = await import("./code-highlight");
    expect(loadedCodeHighlighter()).toBeNull();
    expect(deferredLowlight.registered("ts")).toBe(false);
    expect(deferredLowlight.listLanguages()).toEqual([]);
    expect(deferredLowlight.highlight("ts", "const a = 1").children).toEqual([]);

    const highlighter = await loadCodeHighlighter();

    expect(loadedCodeHighlighter()).toBe(highlighter);
    expect(await loadCodeHighlighter()).toBe(highlighter);
    expect(deferredLowlight.registered("ts")).toBe(true);
    expect(deferredLowlight.listLanguages()).toContain("typescript");
    expect(deferredLowlight.highlight("ts", "const a = 1").children.length).toBeGreaterThan(0);
  });

  it("never auto-detects a language", async () => {
    await loadCodeHighlighter();
    expect(deferredLowlight.highlightAuto("const a = 1;").children).toEqual([]);
  });

  it("resolves fence names and aliases case-insensitively, and only to loaded grammars", async () => {
    const highlighter = await loadCodeHighlighter();
    expect(codeLanguage(highlighter, " TS ")).toBe("ts");
    expect(codeLanguage(highlighter, "python")).toBe("python");
    expect(codeLanguage(highlighter, "mermaid")).toBeNull();
    expect(codeLanguage(highlighter, "")).toBeNull();
    expect(codeLanguage(highlighter, null)).toBeNull();
    expect(codeLanguage(null, "ts")).toBeNull();
  });

  it("writes highlighted spans from the code's own text, never parsing it as markup", async () => {
    const highlighter = await loadCodeHighlighter();
    const code = document.createElement("code");
    code.textContent = 'const html = "<img src=x onerror=alert(1)>";';

    expect(highlightCodeElement(highlighter, code, "js")).toBe(true);

    expect(code.querySelector("img")).toBeNull();
    expect(code.textContent).toBe('const html = "<img src=x onerror=alert(1)>";');
    expect(code.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect(code.querySelector(".hljs-string")?.textContent).toBe('"<img src=x onerror=alert(1)>"');
  });

  it("leaves code with existing markup or no known language untouched", async () => {
    const highlighter = await loadCodeHighlighter();
    const marked = document.createElement("code");
    marked.innerHTML = "const a = <ins>2</ins>";
    const plain = document.createElement("code");
    plain.textContent = "const a = 1";

    expect(highlightCodeElement(highlighter, marked, "ts")).toBe(false);
    expect(highlightCodeElement(highlighter, plain, null)).toBe(false);
    expect(highlightCodeElement(highlighter, plain, "nosuchlang")).toBe(false);

    expect(marked.innerHTML).toBe("const a = <ins>2</ins>");
    expect(plain.childElementCount).toBe(0);
  });

  describe("copy button", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function stubClipboard(value: unknown) {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value });
    }

    it("starts as an accessible copy button with a hidden glyph", () => {
      const button = createCodeCopyButton(document);
      expect(button.type).toBe("button");
      expect(button.getAttribute("aria-label")).toBe("Copy code");
      expect(button.title).toBe("Copy code");
      expect(button.querySelector("i")?.className).toBe("ti ti-copy");
      expect(button.querySelector("i")?.getAttribute("aria-hidden")).toBe("true");
    });

    it("keeps showing Copied for a full interval after the latest copy", async () => {
      stubClipboard({ writeText: vi.fn(async () => undefined) });
      vi.useFakeTimers();
      const button = createCodeCopyButton(document);

      expect(await copyCodeBlock(button, "a")).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await copyCodeBlock(button, "a")).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(button.getAttribute("aria-label")).toBe("Copied");

      await vi.advanceTimersByTimeAsync(400);
      expect(button.getAttribute("aria-label")).toBe("Copy code");
      expect(button.querySelector("i")?.className).toBe("ti ti-copy");
      expect(await copyCodeBlock(button, "a")).toBe(true);
      await vi.advanceTimersByTimeAsync(1399);
      expect(button.classList.contains("is-copied")).toBe(true);
    });

    it("reports failure, and shows nothing, without a clipboard or when it refuses", async () => {
      const button = createCodeCopyButton(document);
      stubClipboard(undefined);
      expect(await copyCodeBlock(button, "a")).toBe(false);
      stubClipboard({ writeText: vi.fn(async () => Promise.reject(new Error("denied"))) });
      expect(await copyCodeBlock(button, "a")).toBe(false);
      expect(button.getAttribute("aria-label")).toBe("Copy code");
    });
  });

  it("joins every highlight class on a token", async () => {
    const highlighter = await loadCodeHighlighter();
    const code = document.createElement("code");
    code.textContent = "class Foo {}";

    highlightCodeElement(highlighter, code, "ts");

    expect(code.querySelector(".hljs-title.class_")?.textContent).toBe("Foo");
  });
});
