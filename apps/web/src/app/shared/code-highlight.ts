import type { createLowlight } from "lowlight";

type Lowlight = ReturnType<typeof createLowlight>;
type HighlightRoot = ReturnType<Lowlight["highlight"]>;
type HighlightNode = HighlightRoot["children"][number];

const COPY_RESET_MS = 1400;
const EMPTY_ROOT: HighlightRoot = { type: "root", children: [], data: { language: undefined, relevance: 0 } };

let loaded: Lowlight | null = null;
let loading: Promise<Lowlight> | null = null;

/**
 * Loads the grammars once per page. They live in their own chunk because the read-only viewer is
 * on every card, comment and notification, while most of those contain no code at all.
 */
export function loadCodeHighlighter(): Promise<Lowlight> {
  loading ??= import("./code-highlight-grammars").then(
    (module) => (loaded = module.lowlight),
    (error: unknown) => {
      // A failed chunk load (offline) leaves blocks plain; the next request retries.
      loading = null;
      throw error;
    },
  );
  return loading;
}

export function loadedCodeHighlighter(): Lowlight | null {
  return loaded;
}

/** The registered grammar for a fence's info string, or null to leave the block plain. */
export function codeLanguage(highlighter: Pick<Lowlight, "registered"> | null, language: string | null | undefined): string | null {
  const name = language?.trim().toLowerCase();
  return name && highlighter?.registered(name) ? name : null;
}

/**
 * The `lowlight` option for Tiptap's code-block extension. The editor is created before the grammar
 * chunk arrives, so this delegates to it once loaded and highlights nothing until then.
 *
 * Fences without a recognised language stay plain instead of being auto-detected, matching the
 * viewer: detection guesses wrong on logs and prose, and runs every grammar on each keystroke.
 */
export const deferredLowlight: Pick<Lowlight, "highlight" | "highlightAuto" | "listLanguages" | "registered"> = {
  highlight: (language, value, options) => loaded ? loaded.highlight(language, value, options) : EMPTY_ROOT,
  highlightAuto: () => EMPTY_ROOT,
  listLanguages: () => loaded?.listLanguages() ?? [],
  registered: (language) => loaded?.registered(language) ?? false,
};

/**
 * Replaces a plain `<code>` element's text with highlighted spans. Code that already contains
 * markup (the description change view marks inserted and removed words) is left alone, so the
 * marks are never lost. Text is written through text nodes, never parsed as HTML.
 */
export function highlightCodeElement(highlighter: Lowlight, code: HTMLElement, language: string | null): boolean {
  const name = codeLanguage(highlighter, language);
  if (!name || code.childElementCount > 0) return false;
  const tree = highlighter.highlight(name, code.textContent ?? "");
  const doc = code.ownerDocument;
  code.replaceChildren(...tree.children.map((node) => highlightNodeToDom(doc, node)));
  return true;
}

function highlightNodeToDom(doc: Document, node: HighlightNode): Node {
  if (node.type === "text") return doc.createTextNode(node.value);
  if (node.type !== "element") return doc.createTextNode("");
  const span = doc.createElement("span");
  const className = node.properties.className;
  if (Array.isArray(className)) span.className = className.join(" ");
  span.append(...node.children.map((child) => highlightNodeToDom(doc, child)));
  return span;
}

const CODE_COPY_LABELS = {
  copy: $localize`:Button on a code block - copies the code:Copy code`,
  copied: $localize`:Tooltip after copying:Copied`,
};

export function createCodeCopyButton(doc: Document): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "k-code-copy";
  const glyph = doc.createElement("i");
  glyph.setAttribute("aria-hidden", "true");
  button.append(glyph);
  setCopied(button, false);
  return button;
}

const resetTimers = new WeakMap<HTMLElement, number>();

/** Copies `text` and shows "Copied" on the button for a moment. Nothing changes if the write fails. */
export async function copyCodeBlock(button: HTMLElement, text: string): Promise<boolean> {
  const copied = await (navigator.clipboard?.writeText(text).then(() => true, () => false) ?? false);
  if (!copied) return false;
  setCopied(button, true);
  const previous = resetTimers.get(button);
  if (previous !== undefined) window.clearTimeout(previous);
  resetTimers.set(button, window.setTimeout(() => {
    setCopied(button, false);
    resetTimers.delete(button);
  }, COPY_RESET_MS));
  return true;
}

function setCopied(button: HTMLElement, copied: boolean) {
  const label = copied ? CODE_COPY_LABELS.copied : CODE_COPY_LABELS.copy;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.classList.toggle("is-copied", copied);
  const glyph = button.querySelector("i");
  if (glyph) glyph.className = `ti ${copied ? "ti-copy-check" : "ti-copy"}`;
}

/**
 * Shared by the editor and the viewer (both ViewEncapsulation.None), so these rules are global and
 * scoped by the `k-code-block` wrapper. Token colours read the theme-aware label palette: the
 * `-accent` tones clear 4.5:1 as text in the light family, and the identity colour in dark.
 */
export const CODE_BLOCK_STYLES = `
  .k-code-block {
    position: relative;
    margin: 0 0 10px;
  }
  .k-code-block > pre {
    margin: 0;
  }
  button.k-code-copy {
    position: absolute;
    top: 4px;
    right: 4px;
    display: inline-grid;
    place-items: center;
    width: var(--h-xs);
    height: var(--h-xs);
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--text-muted);
    font-size: var(--text-md);
    cursor: pointer;
    opacity: 0;
    transition: opacity var(--motion-fast), color var(--motion-fast);
  }
  .k-code-block:hover > button.k-code-copy,
  .k-code-block:focus-within > button.k-code-copy,
  button.k-code-copy.is-copied {
    opacity: 1;
  }
  button.k-code-copy:hover:not(:disabled),
  button.k-code-copy:focus-visible {
    background: var(--surface-hover);
    color: var(--text);
  }
  button.k-code-copy.is-copied {
    color: var(--success);
  }
  /* No hover on touch: keep copy visible with a full tap target, and keep code out from under it. */
  @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
    /* Opaque, inset inside the 1px pre border, so code scrolled sideways passes under the button
       instead of showing through it. --surface-2 is the code block background in both hosts. */
    button.k-code-copy {
      top: 1px;
      right: 1px;
      width: 44px;
      height: 44px;
      border-color: transparent;
      background: var(--surface-2);
      opacity: 1;
    }
    /* Hosts restate pre padding with a more specific shorthand; they reserve the button's width. */
    .k-code-block > pre {
      min-height: 46px;
    }
  }

  .k-code-block .hljs-comment,
  .k-code-block .hljs-quote {
    color: var(--text-muted);
    font-style: italic;
  }
  .k-code-block :is(.hljs-keyword, .hljs-selector-tag, .hljs-doctag, .hljs-meta .hljs-keyword) {
    color: var(--color-purple-accent, var(--color-purple));
  }
  .k-code-block :is(.hljs-string, .hljs-regexp, .hljs-addition, .hljs-meta .hljs-string) {
    color: var(--color-green-accent, var(--color-green));
  }
  .k-code-block :is(.hljs-number, .hljs-literal, .hljs-symbol, .hljs-bullet) {
    color: var(--color-orange-accent, var(--color-orange));
  }
  .k-code-block :is(.hljs-title, .hljs-section, .hljs-selector-id, .hljs-selector-class) {
    color: var(--color-blue-accent, var(--color-blue));
  }
  .k-code-block :is(.hljs-type, .hljs-built_in, .hljs-title.class_, .hljs-name) {
    color: var(--color-teal-accent, var(--color-teal));
  }
  .k-code-block :is(.hljs-attr, .hljs-attribute, .hljs-property, .hljs-variable, .hljs-template-variable, .hljs-params) {
    color: var(--color-sky-accent, var(--color-sky));
  }
  .k-code-block :is(.hljs-meta, .hljs-link) {
    color: var(--color-gray-accent, var(--color-gray));
  }
  .k-code-block .hljs-deletion {
    color: var(--color-red-accent, var(--color-red));
  }
  .k-code-block .hljs-emphasis {
    font-style: italic;
  }
  .k-code-block .hljs-strong {
    font-weight: 600;
  }
`;
