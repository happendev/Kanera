import type {
  AfterViewInit,
  ElementRef,
  OnDestroy
} from "@angular/core";
import {
  ChangeDetectionStrategy,
  Component,
  ViewEncapsulation,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import type { WireBoardMemberUser } from "@kanera/shared/events";
import { Editor, Extension, textblockTypeInputRule } from "@tiptap/core";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import Image from "@tiptap/extension-image";
import { Paragraph } from "@tiptap/extension-paragraph";
import Placeholder from "@tiptap/extension-placeholder";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "tiptap-markdown";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { EMOJI_ITEMS, shortcodeToEmoji, type EmojiItem } from "../../shared/emoji-catalog";
import type { AnchoredPanelPlacement, AnchorTarget } from "../../shared/anchored-panel";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { AvatarComponent } from "../../shared/avatar.component";
import { hasMarkdownContent, stripEmptyTaskItems } from "@kanera/shared/markdown-content";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { CODE_BLOCK_STYLES, loadCodeHighlighter, loadedCodeHighlighter } from "../../shared/code-highlight";
import { HighlightedCodeBlock, refreshCodeHighlighting } from "./description-editor-code-block";
import { DescriptionEditorToolbarComponent } from "./description-editor-toolbar.component";
import { DESCRIPTION_EDITOR_ACCEPT, DescriptionEditorUploader, type AttachmentTarget } from "./description-editor-uploader.service";
import { clipboardAttachmentFiles, hasDraggedFiles } from "../../shared/attachments/file-transfer";

export type EditorSaveEvent = { markdown: string; attachmentIds: string[] };

const POPULAR_EMOJI_SHORTCODES = [
  "smile",
  "thumbsup",
  "heart",
  "tada",
  "eyes",
  "rocket",
  "white_check_mark",
  "warning",
  "fire",
  "thinking",
  "pray",
  "muscle",
];
const EMOJI_CATEGORIES = [
  { key: "common", label: $localize`:Emoji picker category - frequently used emoji:Common`, icon: "⭐" },
  { key: "people", label: $localize`:Emoji picker category:Smileys & People`, icon: "😀", groups: ["", "people & body"] },
  { key: "nature", label: $localize`:Emoji picker category:Animals & Nature`, icon: "🐶", groups: ["animals & nature"] },
  { key: "food", label: $localize`:Emoji picker category:Food & Drink`, icon: "🍔", groups: ["food & drink"] },
  { key: "places", label: $localize`:Emoji picker category:Travel & Places`, icon: "✈️", groups: ["travel & places"] },
  { key: "activities", label: $localize`:Emoji picker category:Activities`, icon: "⚽", groups: ["activities"] },
  { key: "objects", label: $localize`:Emoji picker category:Objects`, icon: "💡", groups: ["objects"] },
  { key: "symbols", label: $localize`:Emoji picker category:Symbols`, icon: "❤️", groups: ["symbols"] },
  { key: "flags", label: $localize`:Emoji picker category:Flags`, icon: "🏳️", groups: ["flags"] },
] as const;
const EMOJI_RESULTS_LIMIT = 36;
const RECENT_EMOJIS_KEY = "kanera-recent-emojis";
const RECENT_EMOJI_LIMIT = 12; // 2 rows of 6

function loadRecentEmojiNames(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_KEY);
    const parsed: unknown = JSON.parse(raw ?? "null");
    return Array.isArray(parsed) ? parsed.filter((value: unknown): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function saveRecentEmojiNames(names: string[]): void {
  try {
    localStorage.setItem(RECENT_EMOJIS_KEY, JSON.stringify(names));
  } catch {
    // ignore storage errors (private browsing quota, etc.)
  }
}
const FENCED_MARKDOWN_RE = /^\s*```(?:md|markdown)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i;
const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|){1,}\s*:?-{3,}:?\s*\|?\s*$/m;
const MARKDOWN_BLOCK_RE = /(^|\n)\s*(```|~~~|#{1,6}\s+\S|[-*+]\s+\S|\d+\.\s+\S|>\s+\S|[-*+]\s+\[[ xX]\]\s+\S)/;
const TABLE_CELL_BLOCK_BREAK = "<br>";
const EMPTY_PARAGRAPH_MARKDOWN = "&nbsp;";
const EMPTY_PARAGRAPH_TEXT = "\u00a0";
const KANERA_USER_LINK_PREFIX = "kanera-user:";
const CODE_BLOCK_TAB_SIZE = 4;

type MarkdownTableSerializerState = {
  out: string;
  write(value: string): void;
  ensureNewLine(): void;
  closeBlock(node: ProseMirrorNode): void;
  renderInline(node: ProseMirrorNode): void;
};

type MarkdownBlockSerializerState = Pick<MarkdownTableSerializerState, "write" | "closeBlock">;

type MarkdownParagraphSerializerState = MarkdownBlockSerializerState & {
  renderInline(node: ProseMirrorNode): void;
};

type MarkdownTextSerializerState = {
  atBlockStart: boolean;
  inTable?: boolean;
  text(value: string, escape?: boolean): void;
  esc(value: string, startOfLine?: boolean): string;
};

type MarkdownInlineSerializerState = {
  inTable?: boolean;
  write(value: string): void;
};

type MarkdownItInlineState = {
  src: string;
  pos: number;
  posMax: number;
  push(type: string, tag: string, nesting: number): unknown;
};

type KaneraMarkdownIt = {
  validateLink: (url: string) => boolean;
  inline: {
    ruler: {
      before(
        beforeName: string,
        ruleName: string,
        rule: (state: MarkdownItInlineState, silent: boolean) => boolean,
      ): void;
    };
  };
};

const KaneraMarkdownLinks = Extension.create({
  name: "kaneraMarkdownLinks",
  addStorage() {
    return {
      markdown: {
        parse: {
          // markdown-it rejects unknown schemes by default. Kanera stores user
          // mentions as durable kanera-user: links, so the editor parser must
          // allow that internal scheme when reopening saved markdown.
          setup(markdownit: KaneraMarkdownIt) {
            const defaultValidate = markdownit.validateLink.bind(markdownit);
            markdownit.validateLink = (url: string) => url.startsWith(KANERA_USER_LINK_PREFIX) || defaultValidate(url);
            // HTML stays disabled globally, but Kanera's table serializer uses
            // this one safe tag to preserve multiple blocks and hard breaks in
            // a GFM cell. Parse only the exact tag into a hard-break token.
            markdownit.inline.ruler.before("escape", "kanera_table_break", (state, silent) => {
              const match = /^<br\s*\/?>/i.exec(state.src.slice(state.pos));
              if (!match) return false;
              if (!silent) state.push("hardbreak", "br", 0);
              state.pos += match[0].length;
              return true;
            });
            // A lone `\` as the last character of a paragraph, list item or heading is a hard break
            // that Markdown could not attach to a following line, so it shows as a stray backslash.
            // Earlier editor versions saved such breaks; drop the marker on load so the next save
            // repairs the text instead of escaping it into a permanent `\\`. An intentional
            // trailing backslash saved by the editor is escaped (`\\`) and is still kept.
            markdownit.inline.ruler.before("escape", "kanera_stranded_break", (state) => {
              if (state.pos !== state.posMax - 1 || state.src.charCodeAt(state.pos) !== 0x5c) return false;
              state.pos += 1;
              return true;
            });
          },
        },
      },
    };
  },
});

const ImmediateCodeBlockInput = Extension.create({
  name: "immediateCodeBlockInput",
  addInputRules() {
    const codeBlock = this.editor.schema.nodes["codeBlock"];
    if (!codeBlock) return [];

    // The stock shortcut waits for a fourth whitespace/Enter keystroke. In a
    // Markdown editor the fence itself is the user's completed intent, so turn
    // it into an empty block as soon as the third backtick is typed.
    return [textblockTypeInputRule({ find: /^```$/, type: codeBlock })];
  },
});

// tiptap-markdown reads storage.markdown, while Tiptap's table extension exposes
// separate v3 markdown hooks. Bridge that gap so edited tables save as GFM.
const MarkdownTable = Table.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownTableSerializerState, node: ProseMirrorNode) {
          serializeMarkdownTable(state, node);
        },
        parse: {},
      },
    };
  },
});

// Tiptap v3 exposes native Markdown hooks, while tiptap-markdown reads its own
// storage contract. Keep the rule's Markdown representation explicit so a rule
// created by the input shortcut reopens as a rule instead of literal dashes.
const MarkdownHorizontalRule = HorizontalRule.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownBlockSerializerState, node: ProseMirrorNode) {
          state.write("---");
          state.closeBlock(node);
        },
        parse: {},
      },
    };
  },
});

/**
 * Shift+Enter saves a hard break as `\` + newline, so the following text starts a Markdown line.
 * prosemirror-markdown only escapes line-start syntax at the start of a block, which let a typed
 * "1. item" after a break reopen as a real list and strand the break's `\` as visible text.
 * Escape text after a break as a line start too. Table cells write breaks as `<br>`, not newlines.
 *
 * A break with nothing visible after it in its block is dropped: Markdown has no way to end a
 * paragraph or list item with a hard break, so its `\` would reopen as a stray backslash.
 */
const MarkdownStarterKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension.name === "text") return extension.extend({
        addStorage() {
          return {
            markdown: {
              serialize(state: MarkdownTextSerializerState, node: ProseMirrorNode, parent: ProseMirrorNode, index: number) {
                // tiptap-markdown's own text serializer, which this storage replaces, encodes `<` and `>`.
                const text = node.text?.replace(/</g, "&lt;").replace(/>/g, "&gt;") ?? "";
                const afterBreak = !state.inTable && index > 0 && parent.child(index - 1).type.name === "hardBreak";
                if (!afterBreak && !state.atBlockStart) {
                  state.text(text);
                  return;
                }
                state.text(escapeMarkdownLineStart(state, text, afterBreak), false);
              },
              parse: {},
            },
          };
        },
      });
      if (extension.name === "hardBreak") return extension.extend({
        addStorage() {
          return {
            markdown: {
              serialize(state: MarkdownInlineSerializerState, _node: ProseMirrorNode, parent: ProseMirrorNode, index: number) {
                for (let i = index + 1; i < parent.childCount; i++) {
                  const next = parent.child(i);
                  if (next.type.name === "hardBreak" || (next.isText && !next.text?.trim())) continue;
                  state.write(state.inTable ? TABLE_CELL_BLOCK_BREAK : "\\\n");
                  return;
                }
              },
              parse: {},
            },
          };
        },
      });
      return extension;
    });
  },
});

/**
 * Escapes text that begins a Markdown line, at the start of a block or after a hard break.
 * prosemirror-markdown's `esc(…, true)` misses three line starts that reopen as structure:
 * - Markdown ignores up to three leading spaces, so "  - item" or "  > quote" still opens a list
 *   or quote. Keep the spaces and escape the syntax behind them.
 * - "1)" opens an ordered list just like "1.".
 * - After a break, a line of "=" turns the previous line into a heading ("-" is already escaped).
 */
function escapeMarkdownLineStart(state: MarkdownTextSerializerState, text: string, afterBreak: boolean): string {
  const [, lead = "", rest = ""] = /^([ \t]*)([\s\S]*)$/.exec(text) ?? [];
  let escaped = state.esc(rest, true).replace(/^(\d+)\)/, "$1\\)");
  if (afterBreak) escaped = escaped.replace(/^=/, "\\=");
  return lead + escaped;
}

/**
 * Markdown collapses every run of blank lines to one block boundary, so an actual empty TipTap
 * paragraph cannot survive save/reload without a marker. `&nbsp;` is invisible, valid Markdown and the
 * marker used by TipTap's native Markdown paragraph extension. Strip it back out of the parsed DOM so
 * it never becomes a cursor-visible character in the editor.
 */
const MarkdownParagraph = Paragraph.extend({
  addStorage() {
    return {
      markdown: {
        serialize(
          state: MarkdownParagraphSerializerState,
          node: ProseMirrorNode,
          parent: ProseMirrorNode,
          index: number,
        ) {
          const previous = index > 0 ? parent.child(index - 1) : null;
          // TrailingNode gives non-paragraph blocks one final empty paragraph so the cursor can land
          // after them. It is recreated automatically on load and was never user-authored, so saving
          // it would add one phantom blank line after rules, code blocks and lists on every round trip.
          const isGeneratedTrailingParagraph = parent.type.name === "doc"
            && index === parent.childCount - 1
            && previous?.type.name !== "paragraph";
          if (node.childCount === 0 && parent.type.name === "doc" && !isGeneratedTrailingParagraph) {
            state.write(EMPTY_PARAGRAPH_MARKDOWN);
          } else {
            state.renderInline(node);
          }
          state.closeBlock(node);
        },
        parse: {
          updateDOM(element: HTMLElement) {
            for (const paragraph of Array.from(element.querySelectorAll("p"))) {
              if (paragraph.childNodes.length === 1 && paragraph.textContent === EMPTY_PARAGRAPH_TEXT) {
                paragraph.replaceChildren();
              }
            }
          },
        },
      },
    };
  },
});

function serializeMarkdownTable(state: MarkdownTableSerializerState, node: ProseMirrorNode) {
  const rows = childNodes(node).map((row) => childNodes(row));
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (columnCount === 0) {
    state.closeBlock(node);
    return;
  }

  ensureMarkdownBlockBoundary(state);
  const renderedRows = rows.map((row) =>
    Array.from({ length: columnCount }, (_unused, index) => serializeMarkdownTableCell(state, row[index])),
  );

  renderedRows.forEach((row, rowIndex) => {
    state.write(`| ${row.join(" | ")} |`);
    state.ensureNewLine();
    if (rowIndex === 0) {
      state.write(`| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`);
      state.ensureNewLine();
    }
  });
  state.closeBlock(node);
}

function ensureMarkdownBlockBoundary(state: Pick<MarkdownTableSerializerState, "out" | "write">) {
  if (!state.out.length) return;
  if (!state.out.endsWith("\n")) state.write("\n");
  if (!state.out.endsWith("\n\n")) state.write("\n");
}

function serializeMarkdownTableCell(state: MarkdownTableSerializerState, cell: ProseMirrorNode | undefined): string {
  if (!cell) return "";

  const parts: string[] = [];
  cell.forEach((child) => {
    const rendered = child.isTextblock ? renderInlineToString(state, child) : child.textContent;
    const normalized = rendered
      .replace(/\\\s*\n/g, TABLE_CELL_BLOCK_BREAK)
      .replace(/\s*\n+\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (normalized) parts.push(normalized);
  });
  return parts.join(TABLE_CELL_BLOCK_BREAK).replace(/\|/g, "\\|");
}

function renderInlineToString(state: MarkdownTableSerializerState, node: ProseMirrorNode): string {
  const start = state.out.length;
  state.renderInline(node);
  const rendered = state.out.slice(start);
  state.out = state.out.slice(0, start);
  return rendered;
}

function childNodes(node: ProseMirrorNode): ProseMirrorNode[] {
  const nodes: ProseMirrorNode[] = [];
  node.forEach((child) => nodes.push(child));
  return nodes;
}

function isMarkdownTableWrapperFalsePositive(error: Error): boolean {
  // tiptap-markdown renders GFM tables through an implicit tbody. Tiptap's
  // strict insertion preflight sees that browser wrapper before its table
  // parser does and reports the whole valid row group as an unknown element.
  const cause = error.cause;
  return error.message === "[tiptap error]: Invalid HTML content"
    && cause instanceof Error
    && /^Invalid element found: <tbody(?:\s|>)/i.test(cause.message);
}

@Component({
  selector: "k-description-editor",
  standalone: true,
  imports: [AnchoredPanelDirective, AvatarComponent, DescriptionEditorToolbarComponent, TooltipDirective],
  providers: [DescriptionEditorUploader],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div #shell class="de-shell" [class.de-compact]="compact()" [attr.inert]="saving() ? '' : null">
      @if (!compact()) {
        <k-description-editor-toolbar
          [editor]="editor"
          [tick]="tick()"
          [showAttach]="allowAttachments()"
          (linkRequested)="promptLink()"
          (codeBlockRequested)="toggleCodeBlock()"
          (emojiRequested)="openEmojiPickerFromButton($event)"
          (attachRequested)="filePicker.click()"
        />
      }
      @if (compact() && bubbleMenuOpen()) {
        <div
          class="de-bubble-menu"
          kAnchoredPanel
          [apAnchor]="bubbleMenuAnchor()"
          [apPlacement]="bubbleMenuPlacement"
          [apKeepOpenWithin]="[shell]"
          (apDismissed)="bubbleMenuOpen.set(false)"
        >
          <k-description-editor-toolbar
            [editor]="editor"
            [tick]="tick()"
            [compact]="true"
            [showAttach]="allowAttachments()"
            (linkRequested)="promptLink()"
            (codeBlockRequested)="toggleCodeBlock()"
            (emojiRequested)="openEmojiPickerFromButton($event)"
            (attachRequested)="filePicker.click()"
          />
        </div>
      }

      @if (linkPopoverOpen()) {
        <div class="de-link-bar">
          <i aria-hidden="true" class="ti ti-link de-link-icon"></i>
          <input
            #linkInput
            class="de-link-input"
            type="url"
            placeholder="https://example.com"
            [value]="linkUrl()"
            (input)="linkUrl.set($any($event.target).value)"
            (keydown)="onLinkKeydown($event)"
          />
          <button type="button" class="de-link-apply" (click)="applyLink()" i18n="Button: apply the link URL">Apply</button>
          <button type="button" class="ghost xs" (click)="cancelLink()" i18n>Cancel</button>
        </div>
      }

      <div #host class="de-host"></div>

      @if (uploader.uploading()) {
        <div class="de-uploading">
          <i aria-hidden="true" class="ti ti-loader-2"></i>&ngsp;<ng-container i18n="Status while a file uploads">Uploading…</ng-container>
        </div>
      }
      @if (uploader.error(); as err) {
        <div class="de-error">{{ err }}</div>
      }
      @if (mentionOpen()) {
        <div
          class="de-mention-popover"
          kAnchoredPanel
          [apAnchor]="mentionAnchor()"
          [apPlacement]="mentionPlacement"
          (apDismissed)="dismissMentionPicker()"
        >
          @for (member of filteredMentionMembers(); track member.userId; let i = $index) {
            <button
              type="button"
              class="de-mention-option"
              [class.is-active]="i === mentionIndex()"
              (mousedown)="insertMention(member, $event)">
              <span class="de-mention-avatar">
                <k-avatar [url]="member.avatarUrl" [name]="member.displayName" [size]="20" [userId]="member.userId" />
              </span>
              <span class="de-mention-name">{{ member.displayName }}</span>
            </button>
          } @empty {
            <div class="de-mention-empty" i18n>No matching users</div>
          }
        </div>
      }
      @if (emojiOpen()) {
        <div
          class="de-emoji-popover"
          kAnchoredPanel
          [apAnchor]="emojiAnchor()"
          [apPlacement]="emojiPlacement"
          (apDismissed)="dismissEmojiPicker()"
        >
          @if (emojiMode() === 'picker') {
            <div class="de-emoji-header">
              <div class="de-emoji-search">
                <i aria-hidden="true" class="ti ti-search"></i>
                <input
                  type="search"
                  placeholder="Search emoji"
                  i18n-placeholder
                  [value]="emojiQuery()"
                  (input)="setEmojiQuery($any($event.target).value)"
                  (keydown)="onEmojiSearchKeydown($event)"
                  autofocus
                />
              </div>
              <button type="button" class="de-emoji-close" (click)="dismissEmojiPicker()" kTooltip="Close emoji picker" i18n-kTooltip>
                <i aria-hidden="true" class="ti ti-x"></i>
              </button>
            </div>
            @if (!emojiQuery().trim()) {
              <div class="de-emoji-tabs" role="tablist">
                @for (cat of emojiCategories; track cat.key) {
                  <button
                    type="button"
                    class="de-emoji-tab"
                    role="tab"
                    [class.is-active]="emojiCategory() === cat.key"
                    [kTooltip]="cat.label"
                    (mousedown)="setEmojiCategory(cat.key); $event.preventDefault()">
                    <span class="de-emoji-char">{{ cat.icon }}</span>
                  </button>
                }
              </div>
            }
          }
          <div class="de-emoji-grid">
            @for (emoji of filteredEmojis(); track emoji.name; let i = $index) {
              <button
                type="button"
                class="de-emoji-option"
                [class.is-active]="i === emojiIndex()"
                [kTooltip]="':' + emoji.shortcodes[0] + ':'"
                (mouseenter)="emojiIndex.set(i)"
                (mousedown)="insertEmoji(emoji, $event)">
                <span class="de-emoji-char">{{ emoji.emoji }}</span>
              </button>
            } @empty {
              <div class="de-emoji-empty" i18n>No matching emoji</div>
            }
          </div>
        </div>
      }

      <input
        #filePicker
        type="file"
        [accept]="allowedAttachmentAccept"
        (change)="onFileChosen($event)"
        hidden
      />

      @if (compact()) {
        <div class="de-compact-footer">
          <button type="button" class="de-tool" (click)="openEmojiPickerFromButton($event)" kTooltip="Insert emoji" i18n-kTooltip>
            <i aria-hidden="true" class="ti ti-mood-smile"></i>
          </button>
          @if (allowAttachments()) {
            <button type="button" class="de-tool" (click)="filePicker.click()" kTooltip="Attach file" i18n-kTooltip [disabled]="uploader.uploading()">
              <i aria-hidden="true" class="ti ti-paperclip"></i>
            </button>
          }
          @if (showActions()) {
            <div class="de-compact-spacer"></div>
            @if (showCancel()) {
              <button type="button" class="ghost sm" (click)="onCancel()" [disabled]="saving()" i18n>Cancel</button>
            }
            <button type="button" class="primary sm" (click)="onSave()" [disabled]="saving() || uploader.uploading()">
              @if (saving()) {
                <i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i>
              } @else {
                {{ submitLabel() }}
              }
            </button>
          }
        </div>
      } @else if (showActions()) {
        <div class="de-actions">
          @if (showCancel()) {
            <button type="button" class="ghost sm" (click)="onCancel()" [disabled]="saving()" i18n>Cancel</button>
          }
          <button type="button" class="primary sm" (click)="onSave()" [disabled]="saving() || uploader.uploading()">
            @if (saving()) {
              <i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i>&ngsp;<ng-container i18n="Button label while saving">Saving…</ng-container>
            } @else {
              {{ submitLabel() }}
            }
          </button>
        </div>
      }
    </div>
  `,
  styles: [CODE_BLOCK_STYLES, `
    :host { display: block; }

    .de-shell {
      display: flex;
      flex-direction: column;
      gap: 0;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-md, 8px);
      background: var(--surface);
      overflow: hidden;
    }

    /* .de-tool is used by both the toolbar child and the compact footer paperclip,
       so its styles live in the parent (ViewEncapsulation.None) to apply to both. */
    .de-tool {
      width: 28px;
      height: 28px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: 1px solid transparent;
      border-radius: var(--radius-sm, 4px);
      color: var(--text);
      font-size: var(--text-md);
      cursor: pointer;
      transition: background-color 0.12s, border-color 0.12s;
    }

    /* :not(:disabled) raises specificity above the global button:hover primary rule
       (this component is ViewEncapsulation.None — see the mention-option note below)
       and also correctly suppresses the hover while the paperclip is disabled. */
    .de-tool:hover:not(:disabled) { background: var(--surface); border-color: var(--border); }
    .de-tool.is-active { background: var(--surface); border-color: var(--border-strong); }

    /* A finger gets a 44px target through an invisible halo, so the toolbar keeps its 28px rhythm
       and layout. Neighbouring halos overlap; the later button takes the shared strip, which is
       still nearer that button's glyph. */
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .de-tool { position: relative; }

      .de-tool::after {
        content: "";
        position: absolute;
        top: 50%;
        left: 50%;
        width: 44px;
        height: 44px;
        transform: translate(-50%, -50%);
      }
    }

    .de-host {
      padding: 10px 12px;
      min-height: 160px;
      max-height: 60dvh;
      overflow-y: auto;
    }

    .de-compact .de-host {
      min-height: 72px;
    }

    .de-host .ProseMirror {
      outline: none;
      font-size: var(--text-md);
      line-height: 1.6;
      color: var(--text);
      background: var(--surface);
      min-height: 140px;
    }

    .de-compact .de-host .ProseMirror {
      min-height: 52px;
    }

    .de-host .ProseMirror p { margin: 0 0 10px; }
    .de-host .ProseMirror p:last-child { margin-bottom: 0; }
    .de-host .ProseMirror h1,
    .de-host .ProseMirror h2,
    .de-host .ProseMirror h3,
    .de-host .ProseMirror h4 {
      margin: 14px 0 8px;
      font-weight: 600;
      line-height: 1.3;
      color: var(--text);
    }
    .de-host .ProseMirror h1 { font-size: 20px; }
    .de-host .ProseMirror h2 { font-size: 17px; }
    .de-host .ProseMirror h3 { font-size: 15px; }
    .de-host .ProseMirror ul,
    .de-host .ProseMirror ol { padding-left: 22px; margin: 0 0 10px; }
    .de-host .ProseMirror li { margin: 2px 0; }
    .de-host .ProseMirror ul[data-type="taskList"] {
      list-style: none;
      padding-left: 0;
    }
    .de-host .ProseMirror li[data-type="taskItem"] {
      display: flex;
      gap: 8px;
      align-items: flex-start;
      margin: 4px 0;
    }
    .de-host .ProseMirror li[data-type="taskItem"] > label {
      flex: 0 0 auto;
      line-height: 1.6;
    }
    .de-host .ProseMirror li[data-type="taskItem"] input[type="checkbox"] {
      width: 14px;
      height: 14px;
      margin: 0;
      vertical-align: 3px;
      accent-color: var(--accent);
    }
    .de-host .ProseMirror li[data-type="taskItem"] > div {
      flex: 1;
      min-width: 0;
    }
    .de-host .ProseMirror li[data-type="taskItem"] p {
      margin: 0;
    }
    .de-host .ProseMirror code {
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      padding: 1px 5px;
      font-size: var(--text-base);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--text);
    }
    .de-host .ProseMirror pre {
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm, 4px);
      padding: 10px 12px;
      overflow-x: auto;
      /* Spacing sits on the .k-code-block wrapper (code-highlight.ts). */
      margin: 0;
      color: var(--text);
    }
    /* Keep the last characters reachable beside the always-visible touch copy button. */
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .de-host .ProseMirror .k-code-block > pre {
        padding-right: 46px;
      }
    }
    .de-host .ProseMirror pre code {
      background: transparent;
      border: none;
      padding: 0;
      color: inherit;
    }
    .de-host .ProseMirror blockquote {
      /* accent-stripe-ok: the conventional neutral quote rule on a blockquote, not an accent */
      border-left: 3px solid var(--border-strong);
      margin: 0 0 10px;
      padding: 2px 12px;
      color: var(--text-muted);
    }
    .de-host .ProseMirror table {
      border-collapse: collapse;
      width: 100%;
      margin: 0 0 10px;
      font-size: var(--text-base);
      table-layout: fixed;
    }
    .de-host .ProseMirror th,
    .de-host .ProseMirror td {
      border: 1px solid var(--border);
      padding: 6px 8px;
      text-align: left;
      vertical-align: top;
      min-width: 1em;
      word-break: break-word;
    }
    .de-host .ProseMirror th {
      background: var(--surface-2);
      font-weight: 600;
    }
    .de-host .ProseMirror th p,
    .de-host .ProseMirror td p {
      margin: 0;
    }
    .de-host .ProseMirror img {
      max-width: 100%;
      max-height: 380px;
      border-radius: var(--radius-sm, 4px);
      border: 1px solid var(--border);
      display: block;
      margin: 8px 0;
    }
    /* Matches the viewer: a quoted image is context, shown as a thumbnail. */
    .de-host .ProseMirror blockquote img {
      max-width: min(240px, 100%);
      max-height: 160px;
      margin: 4px 0;
    }
    .de-host .ProseMirror a {
      color: var(--accent);
      text-decoration: underline;
    }
    .de-host .ProseMirror p.is-editor-empty:first-child::before {
      color: var(--text-muted);
      content: attr(data-placeholder);
      float: left;
      height: 0;
      pointer-events: none;
    }

    .de-uploading {
      padding: 6px 12px;
      background: var(--surface-2);
      border-top: 1px solid var(--border);
      font-size: var(--text-sm);
      color: var(--text-muted);
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .de-error {
      padding: 6px 12px;
      background: var(--danger-soft);
      border-top: 1px solid var(--border);
      color: var(--danger);
      font-size: var(--text-sm);
    }

    .de-mention-popover {
      width: var(--ap-width, 240px);
      box-sizing: border-box;
      overflow: auto;
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md, 8px);
      background: var(--surface-overlay);
      box-shadow: var(--shadow-pop);
      padding: 4px;
      overscroll-behavior: contain;
    }

    .de-emoji-popover {
      width: var(--ap-width, 282px);
      overflow: hidden;
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md, 8px);
      background: var(--surface-overlay);
      box-shadow: var(--shadow-pop);
      padding: 6px;
    }

    .de-link-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      background: var(--surface-2);
      border-bottom: 1px solid var(--border);
    }

    .de-link-icon {
      font-size: var(--text-md);
      color: var(--text-muted);
      flex-shrink: 0;
    }

    .de-link-bar .de-link-input {
      flex: 1;
      min-width: 0;
      height: var(--h-md);
      padding: 0 8px;
      font-size: var(--text-base);
      background: var(--surface);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm, 4px);
      color: var(--text);
      outline: none;
      &:focus { border-color: var(--accent); }
    }

    .de-link-apply {
      height: var(--h-md);
      padding: 0 10px;
      font-size: var(--text-sm);
      font-weight: 500;
      background: var(--accent);
      border: 1px solid var(--accent);
      border-radius: var(--radius-sm, 4px);
      color: var(--accent-fg);
      cursor: pointer;
      white-space: nowrap;
      &:hover { opacity: 0.9; }
    }

    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .de-link-bar .de-link-input,
      .de-link-bar button {
        min-height: 44px;
      }
    }

    .de-bubble-menu {
      width: max-content;
      max-width: min(520px, calc(100vw - 12px));
      overflow: hidden;
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md, 8px);
      background: var(--surface-overlay);
      box-shadow: var(--shadow-pop);
    }

    .de-bubble-menu .de-toolbar {
      overflow-x: auto;
      max-width: inherit;
      scrollbar-width: none;
    }

    .de-bubble-menu .de-toolbar::-webkit-scrollbar {
      display: none;
    }

    .de-emoji-header {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 6px;
    }

    .de-emoji-search {
      display: flex;
      align-items: stretch;
      gap: 6px;
      height: var(--h-md);
      flex: 1;
      min-width: 0;
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-sm);
      background: var(--input-bg);
      color: var(--text-muted);
      overflow: hidden;
      transition: border-color 0.12s, box-shadow 0.12s;
    }

    .de-emoji-search:focus-within {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 18%, transparent);
    }

    .de-emoji-search > i {
      display: flex;
      align-items: center;
      padding: 0 6px 0 9px;
      color: var(--text-muted);
      flex-shrink: 0;
      font-size: var(--text-base);
      pointer-events: none;
    }

    /* [type] outranks the global input reset, which otherwise restores its height and padding. */
    .de-emoji-popover .de-emoji-search input[type] {
      min-width: 0;
      flex: 1;
      align-self: center;
      height: 28px;
      padding: 2px 8px 0 4px;
      border: 0;
      outline: 0;
      background: transparent;
      color: var(--text);
      font-size: var(--text-base);
      line-height: normal;
      box-shadow: none;
      appearance: none;
    }

    .de-emoji-search input::placeholder {
      color: var(--text-4);
    }

    .de-emoji-search input::-webkit-search-cancel-button {
      display: none;
    }

    .de-emoji-close {
      width: 30px;
      height: var(--h-md);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      border: 1px solid transparent;
      border-radius: var(--radius-sm, 4px);
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      font-size: 15px;
    }

    /* Scoped under the popover so it beats the global button:hover primary rule
       (ViewEncapsulation.None — see the mention-option note below). */
    .de-emoji-popover .de-emoji-close:hover {
      background: var(--surface-hover);
      border-color: transparent;
      color: var(--text);
    }

    .de-emoji-tabs {
      display: grid;
      grid-template-columns: repeat(9, minmax(0, 1fr));
      gap: 2px;
      padding-bottom: 6px;
      margin-bottom: 4px;
      border-bottom: 1px solid var(--overlay-separator);
    }

    .de-emoji-tab {
      height: 28px;
      min-width: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      border: 1px solid transparent;
      border-radius: var(--radius-sm, 4px);
      background: transparent;
      cursor: pointer;
      filter: grayscale(1) opacity(0.45);
      transition: filter 0.1s, background 0.1s, border-color 0.1s;
    }

    .de-emoji-tab .de-emoji-char {
      font-size: var(--text-md);
    }

    .de-emoji-popover .de-emoji-tab:hover:not(:disabled) {
      background: var(--surface-hover);
      border-color: transparent;
      filter: grayscale(1) opacity(0.75);
    }

    /* The active category drops the grayscale entirely and takes an accent ring,
       so it reads as selected rather than merely hovered. */
    .de-emoji-popover .de-emoji-tab.is-active,
    .de-emoji-popover .de-emoji-tab.is-active:hover:not(:disabled) {
      background: color-mix(in srgb, var(--accent) 14%, transparent);
      border-color: var(--accent);
      filter: none;
    }

    .de-emoji-grid {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 2px;
      max-height: 230px;
      overflow: auto;
    }

    .de-emoji-option {
      height: 40px;
      min-width: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 1px solid transparent;
      border-radius: var(--radius-sm, 4px);
      background: transparent;
      color: var(--text);
      cursor: pointer;
    }

    .de-emoji-popover .de-emoji-option:hover,
    .de-emoji-popover .de-emoji-option.is-active {
      background: var(--surface-hover);
      border-color: transparent;
    }

    .de-emoji-char {
      font-family: "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", system-ui, sans-serif;
      font-size: 20px;
      line-height: 1;
    }

    .de-emoji-empty {
      grid-column: 1 / -1;
      padding: 14px 8px;
      color: var(--text-muted);
      font-size: var(--text-sm);
      text-align: center;
    }

    .de-mention-option {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: flex-start;
      gap: 8px;
      border: 0;
      border-radius: var(--radius-sm, 4px);
      background: transparent;
      color: var(--text);
      text-align: left;
      padding: 5px 7px;
      cursor: pointer;
    }

    /* This component is ViewEncapsulation.None, so these styles are global and
       unscoped: a bare .de-mention-option:hover (0,2,0) loses to the global
       button:hover:not(:disabled) primary-button rule (0,2,1) and the item would
       flash the accent color. Scope under the popover to win, matching the neutral
       --surface-hover row used by .k-menu and the pickers (--surface-2 sits below the dark overlay
       fill, so it never read as a hover). */
    .de-mention-popover .de-mention-option:hover,
    .de-mention-popover .de-mention-option.is-active {
      background: var(--surface-hover);
    }

    .de-mention-avatar {
      width: 20px;
      height: 20px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      color: var(--text);
      font-size: var(--text-xs);
      font-weight: 600;
      flex: 0 0 auto;
    }

    .de-mention-avatar img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .de-mention-name {
      font-size: var(--text-base);
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }

    .de-mention-empty {
      padding: 8px 10px;
      color: var(--text-muted);
      font-size: var(--text-sm);
    }

    .de-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      padding: 8px 10px;
      background: var(--surface-2);
      border-top: 1px solid var(--border);
    }

    .de-compact-footer {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 6px 6px;
    }

    .de-compact-spacer { flex: 1; }
  `],
})
export class DescriptionEditorComponent implements AfterViewInit, OnDestroy {
  protected readonly uploader = inject(DescriptionEditorUploader);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly unsavedWorkSource = Symbol("description-editor");
  protected readonly allowedAttachmentAccept = DESCRIPTION_EDITOR_ACCEPT;

  readonly value = input.required<string>();
  /** Server-published value; differs from value when the editor opens a recovered local draft. */
  readonly unsavedBaseline = input<string | null>(null);
  readonly cardId = input.required<string>();
  readonly attachmentTarget = input<AttachmentTarget | null>(null);
  readonly attachmentSource = input<"description" | "comment">("description");
  readonly editable = input<boolean>(true);
  readonly mentionMembers = input<WireBoardMemberUser[]>([]);
  readonly compact = input<boolean>(false);
  readonly placeholder = input<string>($localize`:Editor placeholder:Write a description in markdown…`);
  readonly submitLabel = input<string>($localize`:Button - save the edited text:Save`);
  readonly showCancel = input<boolean>(true);
  /**
   * Off when the host owns the submit affordance — the card composer, where saving the description
   * on its own is meaningless because the card does not exist yet.
   */
  readonly showActions = input<boolean>(true);
  /**
   * Off where there is nothing to attach to. Uploads are scoped to an existing card or note, so a
   * composer editing a not-yet-created card must not offer the paperclip, paste-to-upload or drop.
   */
  readonly allowAttachments = input<boolean>(true);
  readonly autofocus = input<boolean>(true);
  readonly save = output<EditorSaveEvent>();
  readonly cancel = output<void>();
  readonly contentChange = output<string>();
  /**
   * Hands file pastes back to a host that cannot upload them yet, such as the new-card composer.
   * The editor must intercept these before ProseMirror inserts clipboard HTML with a transient or
   * unusable image URL; the host can stage the original files and upload them once it has a target.
   */
  readonly filesForHost = output<File[]>();

  private readonly hostRef = viewChild.required<ElementRef<HTMLDivElement>>("host");
  private readonly shellRef = viewChild.required<ElementRef<HTMLDivElement>>("shell");

  editor: Editor | null = null;

  protected readonly linkPopoverOpen = signal(false);
  protected readonly linkUrl = signal("");
  private readonly linkInput = viewChild<ElementRef<HTMLInputElement>>("linkInput");

  readonly saving = signal(false);
  readonly tick = signal(0);

  readonly mentionOpen = signal(false);
  readonly mentionQuery = signal("");
  readonly mentionIndex = signal(0);
  readonly mentionAnchor = signal<AnchorTarget | null>(null);
  readonly mentionPlacement: AnchoredPanelPlacement = { width: 240, maxHeight: 240, minHeight: 200, gap: 4, margin: 6 };
  private mentionRange: { from: number; to: number } | null = null;
  readonly filteredMentionMembers = signal<WireBoardMemberUser[]>([]);
  readonly emojiOpen = signal(false);
  readonly emojiQuery = signal("");
  readonly emojiIndex = signal(0);
  readonly emojiAnchor = signal<AnchorTarget | null>(null);
  readonly emojiPlacement: AnchoredPanelPlacement = { width: 282, maxHeight: 332, minHeight: 160, gap: 4, margin: 6 };
  readonly emojiMode = signal<"picker" | "suggestion">("picker");
  readonly emojiCategory = signal<string>("common");
  readonly emojiCategories = EMOJI_CATEGORIES;
  readonly filteredEmojis = signal<EmojiItem[]>([]);
  private emojiRange: { from: number; to: number } | null = null;
  private readonly emojiItems = EMOJI_ITEMS;
  readonly bubbleMenuOpen = signal(false);
  readonly bubbleMenuAnchor = signal<AnchorTarget | null>(null);
  readonly bubbleMenuPlacement: AnchoredPanelPlacement = {
    side: "top",
    align: "center",
    width: "measure",
    maxHeight: 52,
    minHeight: 40,
    gap: 4,
    margin: 6,
  };
  private cleanMarkdown = "";

  constructor() {
    effect(() => {
      const input = this.linkInput();
      if (input) {
        input.nativeElement.focus();
        input.nativeElement.select();
      }
    });
    effect(() => {
      // A save publishes a snapshot and its host may close/reset this editor on success. Freeze the
      // document until that request settles so later keystrokes cannot be discarded with the snapshot.
      // Read both signals before the optional call: this effect can first run before ngAfterViewInit,
      // and optional-call arguments would otherwise never register their reactive dependencies.
      const editable = this.editable();
      const saving = this.saving();
      // Editability is not a content edit: emitting update here can recreate a just-cleared draft.
      this.editor?.setEditable(editable && !saving, false);
    });
  }

  ngAfterViewInit() {
    this.editor = new Editor({
      element: this.hostRef().nativeElement,
      extensions: [
        MarkdownStarterKit.configure({
          paragraph: false,
          horizontalRule: false,
          codeBlock: false,
          link: {
            openOnClick: false,
            autolink: true,
            protocols: [{ scheme: "kanera-user" }],
            isAllowedUri: (url, { defaultValidate }) => url.startsWith(KANERA_USER_LINK_PREFIX) || defaultValidate(url),
          },
        }),
        MarkdownParagraph,
        HighlightedCodeBlock.configure({ enableTabIndentation: true, tabSize: CODE_BLOCK_TAB_SIZE }),
        Image.configure({ inline: false, allowBase64: false }),
        MarkdownHorizontalRule,
        MarkdownTable.configure({ resizable: false }),
        TableRow,
        TableHeader,
        TableCell,
        TaskList,
        // Tiptap's task-item NodeView does not copy the `data-type` added by renderHTML. Put it in
        // HTMLAttributes as well so edit mode retains the hook that aligns the checkbox and text.
        TaskItem.configure({ nested: true, HTMLAttributes: { "data-type": "taskItem" } }),
        KaneraMarkdownLinks,
        ImmediateCodeBlockInput,
        Placeholder.configure({ placeholder: this.placeholder() }),
        Markdown.configure({ html: false, breaks: true, transformPastedText: true }),
      ],
      content: this.markdownShortcodesToUnicode(this.value() || ""),
      // `tiptap-markdown` emits valid table wrapper HTML (`tbody`) that
      // Tiptap's strict initial checker currently flags as unknown. Listen for
      // real parser errors without enabling that incompatible false-positive.
      emitContentError: true,
      editable: this.editable() && !this.saving(),
      // Set the initial caret ourselves so a reply can start below a trailing quote.
      autofocus: false,
      onContentError: ({ editor, error }) => {
        if (isMarkdownTableWrapperFalsePositive(error)) return;
        // Invalid inserted content is rejected before dispatch. Re-assert the
        // current safe cursor through the 3.29 command path and leave the
        // existing document/server value untouched.
        editor.commands.setTextSelection(editor.state.selection.from);
        // Do not include the original Markdown, attachment URLs, or the error
        // cause in diagnostics; the top-level message identifies the parser
        // failure without exposing editor content.
        console.warn("[DescriptionEditor] Content validation failed.", {
          source: this.attachmentSource(),
          compact: this.compact(),
          error: error.message,
        });
      },
      onTransaction: () => {
        this.tick.update((v) => v + 1);
        this.updateMentionPicker();
        this.updateEmojiSuggestion();
        this.updateBubbleMenu();
      },
      onUpdate: () => {
        const markdown = this.markdown();
        this.unsavedWork.setDirty(this.unsavedWorkSource, this.differsFromClean(markdown));
        this.contentChange.emit(markdown);
      },
      editorProps: {
        handleKeyDown: (_view, event) => this.handleEditorKeydown(event),
        handleTextInput: (view, from, to, text) => this.handleTextInput(view, from, to, text),
      },
    });

    // A recovered draft is already unsaved when the editor mounts, before another keystroke.
    this.cleanMarkdown = this.unsavedBaseline() ?? this.markdown();
    this.unsavedWork.setDirty(
      this.unsavedWorkSource,
      this.unsavedBaseline() !== null && this.differsFromClean(this.value()),
    );

    const shell = this.shellRef().nativeElement;
    shell.addEventListener("keydown", this.handleEditorKeydownCapture, { capture: true });
    shell.addEventListener("keyup", this.handleEditorKeyupCapture, { capture: true });
    shell.addEventListener("paste", this.handlePaste, { capture: true });
    shell.addEventListener("dragenter", this.handleDragOver, { capture: true });
    shell.addEventListener("dragover", this.handleDragOver, { capture: true });
    shell.addEventListener("drop", this.handleDrop, { capture: true });
    window.addEventListener("resize", this.handleViewportChange);
    window.addEventListener("scroll", this.handleViewportChange, true);

    // The editor opens without waiting for the grammar chunk; highlight existing code once it lands.
    if (!loadedCodeHighlighter()) {
      void loadCodeHighlighter().then(
        () => this.editor && refreshCodeHighlighting(this.editor),
        () => undefined,
      );
    }

    // Tiptap's create callback runs after the editor is editable. Set the initial selection now
    // so a delayed autofocus cannot overwrite an early selection made by the user.
    if (this.autofocus()) this.focusEnd();
  }

  ngOnDestroy() {
    this.unsavedWork.setDirty(this.unsavedWorkSource, false);
    window.removeEventListener("resize", this.handleViewportChange);
    window.removeEventListener("scroll", this.handleViewportChange, true);
    if (this.editor) {
      const shell = this.shellRef().nativeElement;
      shell.removeEventListener("keydown", this.handleEditorKeydownCapture, { capture: true });
      shell.removeEventListener("keyup", this.handleEditorKeyupCapture, { capture: true });
      shell.removeEventListener("paste", this.handlePaste, { capture: true });
      shell.removeEventListener("dragenter", this.handleDragOver, { capture: true });
      shell.removeEventListener("dragover", this.handleDragOver, { capture: true });
      shell.removeEventListener("drop", this.handleDrop, { capture: true });
      this.editor.destroy();
      this.editor = null;
    }
  }

  insertMention(member: WireBoardMemberUser, event?: Event) {
    event?.preventDefault();
    if (!this.editor || !this.mentionRange) return;
    const label = member.displayName.replace(/[[\]\n\r]/g, " ").trim() || $localize`:Stand-in for a person with no display name in a mention:User`;
    this.editor
      .chain()
      .focus()
      .deleteRange(this.mentionRange)
      .insertContent([
        { type: "text", text: "@" },
        { type: "text", text: label, marks: [{ type: "link", attrs: { href: `${KANERA_USER_LINK_PREFIX}${member.userId}` } }] },
        { type: "text", text: " " },
      ])
      .run();
    this.closeMentionPicker();
  }

  private handleTextInput(view: EditorView, from: number, to: number, text: string): boolean {
    if (from !== to) return false;

    const $from = view.state.doc.resolve(from);
    const mentionMark = $from.nodeBefore?.marks.find((mark) =>
      mark.type.name === "link"
      && typeof mark.attrs["href"] === "string"
      && mark.attrs["href"].startsWith(KANERA_USER_LINK_PREFIX)
    );
    if (!mentionMark || $from.nodeAfter?.marks.some((mark) => mark.eq(mentionMark))) return false;

    // Tiptap keeps autolink marks inclusive, which is useful while entering a URL.
    // A durable mention uses that same mark type, but text entered at its right edge
    // belongs to the surrounding prose and must not change the tagged person's label.
    const marks = $from.marks().filter((mark) => !mark.eq(mentionMark));
    const transaction = view.state.tr.replaceWith(from, to, view.state.schema.text(text, marks));
    transaction.setSelection(TextSelection.create(transaction.doc, from + text.length));
    transaction.setStoredMarks(marks);
    transaction.scrollIntoView();
    view.dispatch(transaction);
    return true;
  }

  private readonly handleEditorKeydownCapture = (event: KeyboardEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.closest(".ProseMirror")) return;
    if (this.isPasteWithoutFormattingShortcut(event)) {
      // ClipboardEvent has no modifier fields, so carry this intent into the ensuing paste event.
      this.pasteWithoutFormatting = true;
      return;
    }
    if (event.key !== "Tab") return;
    if (!this.handleEditorKeydown(event)) return;
    event.stopImmediatePropagation();
  };

  private pasteWithoutFormatting = false;

  private readonly handleEditorKeyupCapture = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === "v") this.pasteWithoutFormatting = false;
  };

  private isPasteWithoutFormattingShortcut(event: KeyboardEvent): boolean {
    return (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "v";
  }

  private handleEditorKeydown(event: KeyboardEvent): boolean {
    if (this.handleEmojiKeydown(event)) return true;
    if (this.handleMentionKeydown(event)) return true;
    if (this.handleListIndentKeydown(event)) return true;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && this.editor?.isEditable) {
      // Use marks so selection, undo and Markdown serialization match the toolbar actions.
      // International layouts can report Dead instead of a character for the backtick key.
      if ((event.key === "`" || event.code === "Backquote") && this.editor.commands.toggleCode()) {
        event.preventDefault();
        return true;
      }
      if (event.key.toLowerCase() === "k") {
        // Consume the editor action before the document's global-search binding sees Ctrl/Cmd+K.
        event.preventDefault();
        this.promptLink();
        return true;
      }
      if (event.key === "\\") {
        event.preventDefault();
        // Marks are inline formatting; retaining nodes preserves headings, lists and their text.
        return this.editor.commands.unsetAllMarks();
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!this.saving() && !this.uploader.uploading()) this.onSave();
      return true;
    }
    return false;
  }

  protected promptLink() {
    const editor = this.editor;
    if (!editor?.isEditable) return;
    this.closeMentionPicker();
    this.closeEmojiPicker();
    this.bubbleMenuOpen.set(false);
    const current = (editor.getAttributes("link")["href"] as string | undefined) ?? "";
    this.linkUrl.set(current);
    this.linkPopoverOpen.set(true);
  }

  protected applyLink() {
    const editor = this.editor;
    if (!editor?.isEditable) return;
    const url = this.linkUrl().trim();
    if (url === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
    }
    this.linkPopoverOpen.set(false);
  }

  protected cancelLink() {
    this.linkPopoverOpen.set(false);
    this.editor?.commands.focus();
  }

  protected onLinkKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); this.applyLink(); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); this.cancelLink(); }
  }

  private handleMentionKeydown(event: KeyboardEvent): boolean {
    if (!this.mentionOpen()) return false;
    const members = this.filteredMentionMembers();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.mentionIndex.set(members.length ? (this.mentionIndex() + 1) % members.length : 0);
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      this.mentionIndex.set(members.length ? (this.mentionIndex() - 1 + members.length) % members.length : 0);
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      if (members.length === 0) return false;
      event.preventDefault();
      this.insertMention(members[this.mentionIndex()]!);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      this.closeMentionPicker();
      return true;
    }
    return false;
  }

  private handleListIndentKeydown(event: KeyboardEvent): boolean {
    if (!this.editor || event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (this.editor.isActive("codeBlock")) {
      const { selection } = this.editor.state;
      // tiptap-markdown overrides insertContent and treats whitespace-only
      // input as empty Markdown. Bypass that override for the code-block
      // extension's empty-cursor Tab case; selected lines and Shift+Tab use
      // Tiptap's native transaction handlers and can continue normally.
      if (selection.empty && !event.shiftKey) {
        event.preventDefault();
        this.editor.view.dispatch(
          this.editor.state.tr.insertText(" ".repeat(CODE_BLOCK_TAB_SIZE), selection.from, selection.to),
        );
        return true;
      }
      return false;
    }
    event.preventDefault();

    // Inside markdown lists, Tab owns list nesting instead of moving focus to
    // the action buttons. Outside lists we still consume it so dialog focus
    // does not jump, but only add a lightweight markdown-space indent.
    const chain = this.editor.chain().focus();
    const listItemType = this.editor.isActive("taskItem") ? "taskItem" : this.editor.isActive("listItem") ? "listItem" : null;
    if (listItemType) {
      if (event.shiftKey) {
        chain.liftListItem(listItemType).run();
      } else {
        chain.sinkListItem(listItemType).run();
      }
      return true;
    }

    if (!event.shiftKey) {
      chain.insertContent("    ").run();
    } else {
      this.editor.commands.focus();
    }
    return true;
  }

  toggleCodeBlock() {
    const editor = this.editor;
    if (!editor) return;
    const { state } = editor;
    const { selection, schema } = state;

    const singleTextBlock = selection.$from.sameParent(selection.$to) && selection.$from.parent.isTextblock;
    if (editor.isActive("codeBlock") || selection.empty || singleTextBlock) {
      editor.chain().focus().toggleCodeBlock().run();
      return;
    }

    const range = selection.$from.blockRange(selection.$to);
    const codeBlock = schema.nodes["codeBlock"];
    if (!range || !codeBlock) {
      editor.chain().focus().toggleCodeBlock().run();
      return;
    }

    // toggleCodeBlock converts every selected paragraph independently. Merge
    // the selected blocks instead so toolbar-formatted multi-line code produces
    // one fence and keeps its line breaks.
    const text = state.doc.textBetween(range.start, range.end, "\n");
    const node = codeBlock.create(null, text ? schema.text(text) : undefined);
    editor.chain().focus().command(({ tr }) => {
      tr.replaceWith(range.start, range.end, node);
      tr.setSelection(TextSelection.create(tr.doc, range.start + 1, range.start + 1 + text.length));
      return true;
    }).run();
  }

  private updateMentionPicker() {
    if (!this.editor) return;
    const { state } = this.editor;
    const { from, empty } = state.selection;
    if (!empty) {
      this.closeMentionPicker();
      return;
    }
    const parentStart = from - state.selection.$from.parentOffset;
    const textBefore = state.doc.textBetween(parentStart, from, "\n", "\n");
    const match = /(?:^|\s)@([^\s@[\]()]{0,40})$/.exec(textBefore);
    if (!match) {
      this.closeMentionPicker();
      return;
    }
    const query = match[1] ?? "";
    const triggerLength = query.length + 1;
    this.mentionRange = { from: from - triggerLength, to: from };
    this.mentionQuery.set(query);
    const normalized = query.toLowerCase();
    const members = this.mentionMembers()
      .filter((member) => {
        if (!normalized) return true;
        return member.displayName.toLowerCase().includes(normalized);
      })
      .slice(0, 8);
    this.filteredMentionMembers.set(members);
    this.mentionIndex.set(Math.min(this.mentionIndex(), Math.max(0, members.length - 1)));
    this.positionMentionPopover(from - triggerLength);
    this.mentionOpen.set(true);
  }

  private positionMentionPopover(pos: number) {
    if (!this.editor) return;
    // The mention range starts before the @. Bias toward the trigger itself so
    // browser text-layout changes while the query grows do not pull the menu
    // toward the live cursor.
    this.mentionAnchor.set(this.editor.view.coordsAtPos(pos + 1, -1));
  }

  private closeMentionPicker() {
    this.mentionOpen.set(false);
    this.mentionAnchor.set(null);
    this.mentionQuery.set("");
    this.mentionIndex.set(0);
    this.mentionRange = null;
    this.filteredMentionMembers.set([]);
  }

  dismissMentionPicker() {
    this.closeMentionPicker();
  }

  openEmojiPickerFromButton(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!this.editor || !this.editable()) return;
    this.closeMentionPicker();
    this.emojiRange = null;
    this.emojiMode.set("picker");
    this.emojiCategory.set("common");
    this.emojiQuery.set("");
    this.filteredEmojis.set(this.commonEmojis());
    this.emojiIndex.set(0);
    if (event.currentTarget instanceof HTMLElement) this.emojiAnchor.set(event.currentTarget);
    this.emojiOpen.set(true);
    queueMicrotask(() => {
      const input = this.shellRef().nativeElement.querySelector<HTMLInputElement>(".de-emoji-search input");
      input?.focus();
    });
  }

  setEmojiQuery(query: string) {
    this.emojiQuery.set(query);
    this.filteredEmojis.set(
      query.trim() ? this.searchEmojis(query) : this.emojisForCategory(this.emojiCategory()),
    );
    this.emojiIndex.set(0);
  }

  onEmojiSearchKeydown(event: KeyboardEvent) {
    if (this.handleEmojiKeydown(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      this.closeEmojiPicker();
      this.editor?.commands.focus();
    }
  }

  dismissEmojiPicker() {
    this.closeEmojiPicker();
    this.editor?.commands.focus();
  }

  insertEmoji(emoji: EmojiItem, event?: Event) {
    event?.preventDefault();
    if (!this.editor || !emoji.emoji) return;
    const content = this.emojiMode() === "suggestion" ? `${emoji.emoji} ` : emoji.emoji;
    const range = this.emojiRange;
    const textNode = { type: "text", text: content };
    const chain = this.editor.chain().focus();
    if (range) {
      chain.insertContentAt(range, textNode).run();
    } else {
      chain.insertContent(textNode).run();
    }
    const recent = loadRecentEmojiNames().filter((n) => n !== emoji.name);
    recent.unshift(emoji.name);
    saveRecentEmojiNames(recent.slice(0, RECENT_EMOJI_LIMIT));
    this.closeEmojiPicker();
  }

  private handleEmojiKeydown(event: KeyboardEvent): boolean {
    if (!this.emojiOpen()) return false;
    const emojis = this.filteredEmojis();
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      this.emojiIndex.set(emojis.length ? (this.emojiIndex() + 1) % emojis.length : 0);
      return true;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      this.emojiIndex.set(emojis.length ? (this.emojiIndex() - 1 + emojis.length) % emojis.length : 0);
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      if (emojis.length === 0) return false;
      event.preventDefault();
      this.insertEmoji(emojis[this.emojiIndex()]!);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      this.closeEmojiPicker();
      return true;
    }
    return false;
  }

  private updateEmojiSuggestion() {
    if (!this.editor || (this.emojiOpen() && this.emojiMode() === "picker")) return;
    const { state } = this.editor;
    const { from, empty } = state.selection;
    if (!empty) {
      this.closeEmojiPicker();
      return;
    }
    const parentStart = from - state.selection.$from.parentOffset;
    const textBefore = state.doc.textBetween(parentStart, from, "\n", "\n");
    const match = /(?:^|\s):([a-zA-Z0-9_+-]{1,40})$/.exec(textBefore);
    if (!match) {
      this.closeEmojiPicker();
      return;
    }
    const query = match[1] ?? "";
    const triggerLength = query.length + 1;
    this.closeMentionPicker();
    this.emojiRange = { from: from - triggerLength, to: from };
    this.emojiMode.set("suggestion");
    this.emojiQuery.set(query);
    this.filteredEmojis.set(this.searchEmojis(query).slice(0, 8));
    this.emojiIndex.set(Math.min(this.emojiIndex(), Math.max(0, this.filteredEmojis().length - 1)));
    this.positionEmojiPopover(from - triggerLength);
    this.emojiOpen.set(true);
  }

  private positionEmojiPopover(pos: number) {
    if (!this.editor) return;
    this.emojiAnchor.set(this.editor.view.coordsAtPos(pos));
  }

  private closeEmojiPicker() {
    this.emojiOpen.set(false);
    this.emojiAnchor.set(null);
    this.emojiQuery.set("");
    this.emojiIndex.set(0);
    this.emojiCategory.set("common");
    this.emojiRange = null;
    this.filteredEmojis.set([]);
  }

  private updateBubbleMenu() {
    if (!this.editor || !this.compact() || !this.editable()) {
      this.bubbleMenuOpen.set(false);
      return;
    }

    const { from, to, empty } = this.editor.state.selection;
    if (empty || this.linkPopoverOpen() || this.mentionOpen() || this.emojiOpen()) {
      this.bubbleMenuOpen.set(false);
      return;
    }

    // Compact comment editors do not reserve toolbar space. Anchor the toolbar
    // to selected text so formatting remains available while editing comments.
    const start = this.editor.view.coordsAtPos(from);
    const end = this.editor.view.coordsAtPos(to);
    const selectionLeft = Math.min(start.left, end.left);
    const selectionRight = Math.max(start.right, end.right);
    const selectionTop = Math.min(start.top, end.top);
    const selectionBottom = Math.max(start.bottom, end.bottom);
    this.bubbleMenuAnchor.set({
      left: selectionLeft,
      right: selectionRight,
      top: selectionTop,
      bottom: selectionBottom,
    });
    this.bubbleMenuOpen.set(true);
  }

  private readonly handleViewportChange = () => {
    if (this.mentionOpen() && this.mentionRange) this.positionMentionPopover(this.mentionRange.from);
    if (this.emojiOpen() && this.emojiMode() === "suggestion" && this.emojiRange) {
      this.positionEmojiPopover(this.emojiRange.from);
    }
    this.updateBubbleMenu();
  };

  private commonEmojis(): EmojiItem[] {
    const recentNames = loadRecentEmojiNames();
    const recentSet = new Set(recentNames);
    const recent = recentNames
      .map((name) => this.emojiItems.find((e) => e.name === name))
      .filter((e): e is EmojiItem => Boolean(e?.emoji));
    const popular = POPULAR_EMOJI_SHORTCODES
      .map((shortcode) => shortcodeToEmoji(shortcode))
      .filter((e): e is EmojiItem => Boolean(e?.emoji) && !recentSet.has(e!.name));
    const combined = [...recent, ...popular];
    return combined.length ? combined : this.emojiItems.slice(0, 24);
  }

  private emojisForCategory(key: string): EmojiItem[] {
    if (key === "common") return this.commonEmojis();
    const cat = EMOJI_CATEGORIES.find((c) => c.key === key);
    if (!cat || !("groups" in cat)) return this.commonEmojis();
    // The tiptap dataset places smiley faces in an empty group alongside
    // regional-indicator letters (🇦–🇿); exclude those to keep the Smileys tab clean.
    return this.emojiItems.filter(
      (e) => (cat.groups as readonly string[]).includes(e.group ?? "")
        && !e.name.startsWith("regional_indicator_"),
    );
  }

  setEmojiCategory(key: string) {
    this.emojiCategory.set(key);
    this.filteredEmojis.set(this.emojisForCategory(key));
    this.emojiIndex.set(0);
    queueMicrotask(() => {
      const input = this.shellRef().nativeElement.querySelector<HTMLInputElement>(".de-emoji-search input");
      input?.focus();
    });
  }

  private searchEmojis(query: string): EmojiItem[] {
    const normalized = query.trim().toLowerCase().replace(/^:/, "");
    if (!normalized) return this.commonEmojis();
    return this.emojiItems
      .filter((emoji) =>
        emoji.name.toLowerCase().includes(normalized)
        || emoji.shortcodes.some((shortcode) => shortcode.toLowerCase().includes(normalized))
        || emoji.tags.some((tag) => tag.toLowerCase().includes(normalized)),
      )
      .slice(0, EMOJI_RESULTS_LIMIT);
  }

  onFileChosen(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void this.uploader.uploadAndInsert(file, this.editor, this.uploadTarget(), this.attachmentSource());
  }

  private readonly handlePaste = (e: ClipboardEvent) => {
    if (!this.editable() || this.saving()) return;
    // Use a dedicated plain-text insertion path rather than relying on ProseMirror's internal Shift
    // tracking: our capture listener runs before its paste listener, and browsers do not put the
    // initiating modifiers on ClipboardEvent. This also bypasses Markdown auto-detection.
    const plainText = e.clipboardData?.getData("text/plain") ?? "";
    if (this.pasteWithoutFormatting && plainText && this.editor) {
      this.pasteWithoutFormatting = false;
      e.preventDefault();
      // We dispatch the paste through the view below; do not let its DOM listener process the same
      // clipboard payload a second time as rich HTML.
      e.stopImmediatePropagation();
      this.insertPlainText(plainText);
      return;
    }
    const clipboardFiles = clipboardAttachmentFiles(e.clipboardData);
    if (!this.allowAttachments() && clipboardFiles.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      this.filesForHost.emit(clipboardFiles);
      return;
    }

    // Markdown paste still works without an upload target; only the upload branch is gated.
    const files = clipboardFiles.filter((file) => this.uploader.isAllowedFile(file));
    if (files.length > 0) {
      e.preventDefault();
      for (const file of files) {
        void this.uploader.uploadAndInsert(file, this.editor, this.uploadTarget(), this.attachmentSource());
      }
      return;
    }

    const markdown = this.pastedMarkdownSource(e.clipboardData);
    if (markdown && this.editor) {
      e.preventDefault();
      this.insertMarkdownSource(markdown);
      return;
    }

    // ProseMirror's fallback plain-text parser splits on one-or-more line endings, which silently
    // collapses intentional blank lines. Handle genuinely plain clipboard payloads ourselves; rich
    // HTML still follows the native path so formatting from Docs, Word, Slack, etc. is retained.
    if (plainText && !e.clipboardData?.getData("text/html") && this.editor) {
      e.preventDefault();
      this.insertPlainText(plainText);
    }
  };

  private unwrapMarkdownFence(value: string): string | null {
    const match = FENCED_MARKDOWN_RE.exec(value);
    if (!match) return null;

    const markdown = match[1]?.trim();
    if (!markdown || !this.looksLikeMarkdownDocument(markdown)) return null;
    return markdown;
  }

  private pastedMarkdownSource(data: DataTransfer | null): string | null {
    const pasted = data?.getData("text/plain")?.trim() ?? "";
    if (!pasted) return null;
    const unfenced = this.unwrapMarkdownFence(pasted);
    if (unfenced) return unfenced;
    // Prefer plain text for Markdown-shaped documents because some source apps
    // put copied .md content on the clipboard as preformatted HTML.
    return this.looksLikeMarkdownDocument(pasted) ? pasted : null;
  }

  private insertMarkdownSource(markdown: string) {
    this.editor?.chain().focus().insertContent(this.markdownShortcodesToUnicode(markdown)).run();
  }

  private insertPlainText(text: string) {
    if (!this.editor) return;

    // Match ProseMirror's native plain-text clipboard shape while building the slice ourselves. This
    // avoids both source HTML and tiptap-markdown's clipboard parser, which intentionally recognizes
    // Markdown syntax during a normal paste.
    const { state } = this.editor;
    const paragraph = state.schema.nodes["paragraph"];
    if (!paragraph) return;
    // Split each line ending individually. Using `+` here turns every run into one boundary and
    // loses the empty paragraphs between the surrounding lines before autosave can preserve them.
    const blocks = text.split(/\r\n?|\n/).map((block) =>
      paragraph.create(null, block ? state.schema.text(block) : undefined),
    );
    const slice = Slice.maxOpen(Fragment.fromArray(blocks), true);
    // Do not add ProseMirror's `paste` transaction metadata here: Tiptap paste rules use it to turn
    // Markdown marks and URLs back into formatting, defeating the purpose of this shortcut.
    this.editor.view.dispatch(state.tr.replaceSelection(slice).scrollIntoView());
  }

  private looksLikeMarkdownDocument(markdown: string): boolean {
    if (this.looksLikeMarkdownTable(markdown)) return true;
    return MARKDOWN_BLOCK_RE.test(markdown);
  }

  private looksLikeMarkdownTable(markdown: string): boolean {
    if (!TABLE_SEPARATOR_RE.test(markdown)) return false;
    const lines = markdown.split(/\r?\n/);
    const separatorIndex = lines.findIndex((line) => TABLE_SEPARATOR_RE.test(line));
    // Tables need a header before the separator and a body row after it;
    // otherwise code with pipe characters can be mistaken for markdown.
    return separatorIndex > 0
      && separatorIndex < lines.length - 1
      && lines[separatorIndex - 1]?.includes("|")
      && lines[separatorIndex + 1]?.includes("|");
  }

  private readonly handleDragOver = (e: DragEvent) => {
    if (!this.editable() || !this.isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  };

  private readonly handleDrop = (e: DragEvent) => {
    if (!this.editable() || this.saving() || !this.isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const allowed = Array.from(files).filter((f) => this.uploader.isAllowedFile(f));
    if (allowed.length === 0) return;
    for (const f of allowed) {
      void this.uploader.uploadAndInsert(f, this.editor, this.uploadTarget(), this.attachmentSource());
    }
  };

  private isFileDrag(data: DataTransfer | null): boolean {
    // Browsers can include a file when dragging an existing image. ProseMirror owns that drag:
    // let it move/copy the original node and maintain selection/history instead of re-uploading it.
    return !this.editor?.view.dragging && this.allowAttachments() && hasDraggedFiles(data);
  }

  onSave() {
    if (!this.editor || !this.editable() || this.saving() || this.uploader.uploading()) return;
    // Hosts that hide the actions (card composer, scratchpad) own submission themselves and never
    // answer `save`. Entering the saving state there would leave the document inert forever, since
    // only a host acknowledgement through setSaving(false) or reset() can leave it again.
    if (!this.showActions()) return;
    const md = this.markdown();
    this.setSaving(true);
    const attachmentIds = this.attachmentSource() === "comment"
      ? this.uploader.discardUnsavedCommentUploads(this.uploadTarget(), md)
      : this.uploader.attachmentIdsSnapshot();
    this.save.emit({ markdown: md, attachmentIds });
  }

  protected onCancel() {
    // Cancelling a comment throws its text away, so its uploads go with it.
    if (this.attachmentSource() === "comment") this.uploader.discardUnsavedCommentUploads(this.uploadTarget());
    this.cancel.emit();
  }

  markdown(): string {
    if (!this.editor) return "";
    const markdown = (this.editor.storage as { markdown?: { getMarkdown?: () => string } })
      .markdown?.getMarkdown?.() ?? "";
    return stripEmptyTaskItems(
      this.markdownShortcodesToUnicode(this.normalizeMarkdownTables(markdown)),
    );
  }

  reset() {
    this.uploader.reset();
    this.setSaving(false);
    // The host has already cleared its own submitted/discarded draft. An update here would
    // masquerade as a keystroke and could clear a recovery draft written by another tab.
    this.editor?.commands.setContent("", { emitUpdate: false });
    this.cleanMarkdown = "";
    this.unsavedWork.setDirty(this.unsavedWorkSource, false);
  }

  setMarkdown(markdown: string) {
    this.editor?.commands.setContent(this.markdownShortcodesToUnicode(markdown || ""));
    this.contentChange.emit(this.markdown());
  }

  replaceWithCleanMarkdown(markdown: string) {
    this.cleanMarkdown = markdown;
    // Remote snapshots are already persisted. Emitting an update would queue an autosave of
    // this older snapshot, which can arrive after the writer's next edit and overwrite it.
    this.editor?.commands.setContent(this.markdownShortcodesToUnicode(markdown || ""), { emitUpdate: false });
    this.unsavedWork.setDirty(this.unsavedWorkSource, false);
  }

  /**
   * Re-baseline the saved value WITHOUT touching the document. For autosaving hosts.
   *
   * `replaceWithCleanMarkdown` above is unusable for an autosave ack: it calls `setContent`, which
   * would rewrite the document out from under someone who kept typing while the PATCH was in flight —
   * discarding those keystrokes and dumping the cursor. This only moves the clean baseline, so the
   * leave-the-page prompt disarms once the text is safely on the server, while anything typed *during*
   * the flight still reads as dirty and gets picked up by the next save.
   *
   * The dirty flag is recomputed against the live document rather than simply cleared, which is what
   * makes the typing-during-flight case correct.
   */
  markClean(markdown: string) {
    this.cleanMarkdown = markdown;
    this.unsavedWork.setDirty(this.unsavedWorkSource, this.differsFromClean(this.markdown()));
  }

  /**
   * The words the user is pointing at: the selection when there is one, otherwise the whole block
   * the caret sits in (a paragraph, heading, or one list/task item). Plain text, for hosts that turn
   * a line into something else, such as the scratchpad's "Create card from this line".
   */
  selectedOrCurrentLineText(): string {
    const editor = this.editor;
    if (!editor) return "";
    const { from, to, $head } = editor.state.selection;
    const text = from !== to
      ? editor.state.doc.textBetween(from, to, " ", " ")
      : $head.parent.isTextblock ? $head.parent.textContent : "";
    return text.replace(/\s+/g, " ").trim();
  }

  // Whether this editor instance currently holds unsaved changes (live edits or a recovered draft).
  // Lets an owning view scope an unsaved-work prompt to just this editor rather than the whole page.
  isDirty(): boolean {
    return this.unsavedWork.isDirty(this.unsavedWorkSource);
  }

  /**
   * Whether the document departs from the last saved value in a way a reader would notice. Blank
   * lines and hard breaks added to an empty document are not unsaved work, so they must not arm the
   * leave-the-page prompt. Mirrors `EditorDrafts.hasChanges`, which decides the matching banner.
   */
  private differsFromClean(markdown: string): boolean {
    if (!hasMarkdownContent(markdown) && !hasMarkdownContent(this.cleanMarkdown)) return false;
    return markdown.trim() !== this.cleanMarkdown.trim();
  }

  /**
   * Prepend markdown at the start of the document, leaving the existing draft
   * intact. Used to inject a quoted reply when the composer is already open.
   */
  prependMarkdown(markdown: string) {
    // insertContentAt clamps the position; 0 resolves to the document start.
    this.editor?.chain().insertContentAt(0, this.markdownShortcodesToUnicode(markdown)).run();
    this.focusEnd();
  }

  /**
   * Focus the end of the document. Markdown parsing drops trailing blank lines, so a reply quote
   * (`> … wrote:\n\n`) loads as a document whose last block is the blockquote, and `"end"` alone
   * would leave the caret inside the quote. Give a trailing blockquote an empty paragraph to land in.
   * The paragraph is not serialised (see MarkdownParagraph), so the saved markdown is unchanged.
   */
  private focusEnd() {
    const editor = this.editor;
    if (!editor) return;
    // Restore DOM focus before changing the selection. For an already-open composer, the browser
    // still holds the caret from before the quote was prepended; deferred focus can restore it over
    // the new end selection and put the reply inside the attribution.
    editor.view.focus();
    const { doc } = editor.state;
    const chain = editor.chain();
    if (doc.lastChild?.type.name === "blockquote") {
      chain.insertContentAt(doc.content.size, { type: "paragraph" });
    }
    chain.command(({ tr }) => {
      tr.setSelection(Selection.atEnd(tr.doc));
      return true;
    }).scrollIntoView().run();
  }

  setSaving(v: boolean) {
    this.saving.set(v);
    // Apply save acknowledgements immediately, including retry/reset paths, without waiting for
    // the signal effect to run. The effect separately follows permission changes from the host.
    this.editor?.setEditable(this.editable() && !v, false);
  }

  private uploadTarget(): AttachmentTarget {
    return this.attachmentTarget() ?? { kind: "card", id: this.cardId() };
  }

  private normalizeMarkdownTables(markdown: string): string {
    const lines = markdown.split(/\r?\n/);
    const out: string[] = [];
    let index = 0;

    while (index < lines.length) {
      const line = lines[index] ?? "";
      const next = lines[index + 1] ?? "";
      if (!line.includes("|") || !TABLE_SEPARATOR_RE.test(next)) {
        out.push(line);
        index += 1;
        continue;
      }

      while (out.length > 0 && !out[out.length - 1]?.trim()) out.pop();
      if (out.length > 0) out.push("");
      out.push(line, next);
      index += 2;

      while (index < lines.length && (lines[index] ?? "").includes("|") && !TABLE_SEPARATOR_RE.test(lines[index] ?? "")) {
        out.push(lines[index] ?? "");
        index += 1;
      }

      if (index < lines.length && (lines[index] ?? "").trim()) out.push("");
    }

    return out.join("\n");
  }

  private markdownShortcodesToUnicode(markdown: string): string {
    return markdown.replace(/:([a-zA-Z0-9_+-]+):/g, (match, shortcode: string) => {
      return shortcodeToEmoji(shortcode)?.emoji ?? match;
    });
  }
}
