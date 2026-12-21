import type { Editor } from "@tiptap/core";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { codeLanguage, copyCodeBlock, createCodeCopyButton, deferredLowlight, loadedCodeHighlighter } from "../../shared/code-highlight";

/**
 * Tiptap's lowlight code block. It keeps the `codeBlock` name and `language` attribute, so
 * tiptap-markdown still reads and writes the same fences and stored content is unchanged;
 * highlighting is decoration only.
 */
export const HighlightedCodeBlock = CodeBlockLowlight.extend({
  addOptions() {
    return { ...this.parent!(), lowlight: deferredLowlight };
  },

  addKeyboardShortcuts() {
    const parent = this.parent?.() ?? {};
    return {
      ...parent,
      Enter: (props) => adoptFenceLanguage(props.editor, this.name) || (parent["Enter"]?.(props) ?? false),
    };
  },

  addNodeView() {
    return ({ node: initial }) => {
      let node = initial;
      const dom = document.createElement("div");
      dom.className = "k-code-block";
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      pre.append(code);
      const button = createCodeCopyButton(document);
      button.contentEditable = "false";
      // Keep the caret where it was: the button is chrome, not a place in the document.
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", (event) => {
        event.preventDefault();
        void copyCodeBlock(button, node.textContent);
      });
      dom.append(pre, button);
      const setLanguage = (current: ProseMirrorNode) => {
        const language = current.attrs["language"] as string | null;
        code.className = language ? `${this.options.languageClassPrefix ?? "language-"}${language}` : "";
      };
      setLanguage(node);
      return {
        dom,
        contentDOM: code,
        update: (next) => {
          if (next.type !== node.type) return false;
          node = next;
          setLanguage(next);
          return true;
        },
        stopEvent: (event) => button.contains(event.target as Node | null),
        ignoreMutation: (mutation) => mutation.type !== "selection" && button.contains(mutation.target),
      };
    };
  },
});

/**
 * The editor turns ``` into a code block as soon as the third backtick is typed, so a language
 * typed straight after it lands on the block's first line. Enter at the end of that line, when it
 * is the block's only text and names a known grammar, moves it into the `language` attribute,
 * the same result as typing the fence in Markdown. Unknown words stay as code.
 */
function adoptFenceLanguage(editor: Editor, name: string): boolean {
  const { selection } = editor.state;
  const { $from } = selection;
  const block = $from.parent;
  if (!selection.empty || block.type.name !== name || block.attrs["language"]) return false;
  const text = block.textContent;
  // A registered grammar name is one word, so this also rejects longer or multi-line text.
  if ($from.parentOffset !== text.length || !codeLanguage(loadedCodeHighlighter(), text)) return false;
  const start = $from.start();
  const tr = editor.state.tr
    .delete(start, start + text.length)
    .setNodeMarkup($from.before(), undefined, { ...block.attrs, language: text.trim() });
  editor.view.dispatch(tr);
  return true;
}

/**
 * The lowlight plugin only re-highlights when a code block changes. When the grammars arrive after
 * the editor opened, re-mark each block with its own attributes so existing code is highlighted.
 * The document stays equal, so Tiptap emits no update (save) event; keep the step out of undo too.
 */
export function refreshCodeHighlighting(editor: Editor): void {
  if (editor.isDestroyed) return;
  const tr = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== HighlightedCodeBlock.name) return true;
    tr.setNodeMarkup(pos, undefined, node.attrs);
    return false;
  });
  if (!tr.docChanged) return;
  editor.view.dispatch(tr.setMeta("addToHistory", false));
}
