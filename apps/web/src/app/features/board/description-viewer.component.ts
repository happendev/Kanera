import { environment } from "../../../environments/environment";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ViewEncapsulation,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from "@angular/core";
import { DomSanitizer } from "@angular/platform-browser";
import { Router } from "@angular/router";
import { isPlainPrimaryClick } from "./card-navigation.util";
import type { ResolveGitHubLinksResponse, ResolvedGitHubLink, ResolveInternalLinksResponse, ResolvedInternalLink } from "@kanera/shared/dto";
import type { WireBoardMemberUser } from "@kanera/shared/events";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { MediaDownloadService } from "../../core/media/media-download.service";
import { isSignedMediaUrlExpired, visibleSignedMediaUrl } from "../../core/media/signed-media-url";
import { attachmentIconClass } from "../../shared/attachment-icons";
import { CODE_BLOCK_STYLES, copyCodeBlock, createCodeCopyButton, highlightCodeElement, loadCodeHighlighter, loadedCodeHighlighter } from "../../shared/code-highlight";
import { attachmentPreviewType, type AttachmentPreviewType } from "../../shared/attachment-preview";
import { avatarFallbackColorStyle, avatarFallbackUri, documentThemeIsDark } from "../../shared/avatar.component";
import { stripEmptyTaskItems, trimBlankMarkdown } from "@kanera/shared/markdown-content";
import { documentMermaidTheme, mermaidCacheKey, mermaidSources, renderMermaid, type MermaidTheme } from "../../shared/mermaid-diagram";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { UserProfileCardService } from "../../shared/user-profile/user-profile-card.service";
import { markInlineChanges } from "./description-diff";
import { githubStateLabel } from "./github-state-label";

marked.setOptions({ gfm: true, breaks: true });

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

/** Diagram zoom levels, relative to the size that fits the frame. */
const DIAGRAM_ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3, 4];

const ALLOWED_TAGS = [
  // marked emits <del> for strikethrough; the editor's HTML uses <s>.
  "p", "br", "strong", "em", "s", "del", "code", "pre", "blockquote",
  "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li",
  "table", "thead", "tbody", "tr", "th", "td",
  "input",
  "a", "img", "hr", "span",
];

// `start` keeps an ordered list's numbering when a nested-looking bullet list splits it in two: the
// editor saves the continuation as `2. …`, which marked renders as `<ol start="2">`.
const ALLOWED_ATTR = ["href", "title", "src", "alt", "target", "rel", "class", "style", "align", "data-user-id", "type", "checked", "disabled", "start"];
const MENTION_RE = /@\[([^\]]+)\]\(kanera-user:([0-9a-fA-F-]{36})\)/g;

type MentionUser = Pick<WireBoardMemberUser, "userId" | "displayName" | "avatarUrl">;

/**
 * Mentioned people missing from the host's member list (removed from the board since, or a surface
 * without a roster), shared by every viewer so a thread full of one departed colleague asks once.
 * A miss (404: the viewer no longer shares any work with them) is cached too, and keeps the
 * placeholder. Entries expire well inside the signed avatar URL lifetime.
 */
const MENTION_USER_CACHE_MS = 10 * 60_000;
const mentionUserCache = new Map<string, { at: number; promise: Promise<MentionUser | null> }>();
const BOARD_PATH_RE = /^\/b\/([0-9a-fA-F-]{36})(?:\/)?$/;
const CARD_PATH_RE = /^\/b\/([0-9a-fA-F-]{36})\/c\/([0-9a-fA-F-]{36})(?:\/)?$/;
const CARD_KEY_PATH_RE = /^\/o\/[A-Fa-f0-9]{16}\/c\/[A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]*(?:\/)?$/;
const WORKSPACE_NOTES_PATH_RE = /^\/w\/([0-9a-fA-F-]{36})\/notes(?:\/)?$/;
const UUID_RE = /^[0-9a-fA-F-]{36}$/;
const GITHUB_URL_RE = /^https:\/\/github\.com\/[^/\s)]+\/[^/\s)]+(?:\/(?:pull\/\d+|issues\/\d+|releases\/tag\/[^\s)]+|commit\/[0-9a-fA-F]{7,40}))?\/?(?:[?#][^\s)]*)?$/;
const COPY_RESET_MS = 1400;

type MarkdownToken = {
  type: string;
  raw?: string;
  text?: string;
  href?: string;
  lang?: string;
  ordered?: boolean;
  start?: number | "";
  task?: boolean;
  checked?: boolean;
  tokens?: MarkdownToken[];
  items?: MarkdownToken[];
  header?: MarkdownToken[];
  rows?: MarkdownToken[][];
};

function markdownToPlainText(markdown: string): string {
  return normalizePlainText(renderTokens(marked.lexer(markdown) as MarkdownToken[], 0));
}

function renderTokens(tokens: MarkdownToken[] | undefined, depth: number): string {
  return (tokens ?? [])
    .map((token) => renderToken(token, depth))
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
}

function renderToken(token: MarkdownToken, depth: number): string {
  switch (token.type) {
    case "heading":
    case "paragraph":
      return renderInline(token.tokens, token.text);
    case "space":
      return "";
    case "list":
      return renderList(token, depth);
    case "blockquote":
      return renderBlockquote(token);
    case "code":
      return token.text ?? "";
    case "table":
      return renderTable(token);
    case "hr":
      return "----------";
    default:
      if (token.tokens?.length) return renderInline(token.tokens, token.text);
      return token.text ?? "";
  }
}

function renderList(token: MarkdownToken, depth: number): string {
  const start = typeof token.start === "number" ? token.start : 1;
  return (token.items ?? []).map((item, index) => {
    const marker = token.ordered ? `${start + index}.` : "-";
    const taskMarker = item.task ? `${item.checked ? "[x]" : "[ ]"} ` : "";
    const itemText = renderListItem(item, depth);
    const lines = itemText.split("\n");
    const firstIndent = "  ".repeat(depth);
    const childIndent = "  ".repeat(depth + 1);
    return [
      `${firstIndent}${marker} ${taskMarker}${lines[0] ?? ""}`.trimEnd(),
      ...lines.slice(1).map((line) => `${childIndent}${line}`.trimEnd()),
    ].join("\n");
  }).join("\n");
}

function renderListItem(item: MarkdownToken, depth: number): string {
  const parts = (item.tokens ?? []).map((child) => {
    if (child.type === "text") return renderInline(child.tokens, child.text);
    if (child.type === "list") return renderList(child, depth + 1);
    return renderToken(child, depth + 1);
  }).filter((part) => part.trim().length > 0);
  return parts.join("\n");
}

function renderBlockquote(token: MarkdownToken): string {
  return renderTokens(token.tokens, 0)
    .split("\n")
    .map((line) => line.trim() ? `> ${line}` : ">")
    .join("\n");
}

function renderTable(token: MarkdownToken): string {
  const rows = [
    ...(token.header ? [token.header] : []),
    ...(token.rows ?? []),
  ];
  const rendered = rows.map((row) => row.map((cell) => renderInline(cell.tokens, cell.text ?? "").replace(/\s+/g, " ").trim()));
  const widths = rendered.reduce<number[]>((acc, row) => {
    row.forEach((cell, index) => acc[index] = Math.max(acc[index] ?? 0, cell.length));
    return acc;
  }, []);
  return rendered.map((row) => row.map((cell, index) => cell.padEnd(widths[index] ?? cell.length)).join("  ").trimEnd()).join("\n");
}

function renderInline(tokens: MarkdownToken[] | undefined, fallback = ""): string {
  if (!tokens?.length) return fallback;
  return tokens.map((token) => {
    switch (token.type) {
      case "text":
      case "strong":
      case "em":
      case "del":
        return renderInline(token.tokens, token.text ?? "");
      case "codespan":
        return token.text ?? "";
      case "br":
        return "\n";
      case "link": {
        const label = renderInline(token.tokens, token.text ?? "").trim();
        if (token.href?.startsWith("kanera-user:")) return label;
        return label || token.href || "";
      }
      case "image":
        return token.text ?? "";
      default:
        return token.text ?? renderInline(token.tokens);
    }
  }).join("");
}

function normalizePlainText(value: string): string {
  return value
    .replace(MENTION_RE, (_match, label: string) => `@${label}`)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

@Component({
  selector: "k-description-viewer",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    @if (visibleValue().trim().length === 0) {
      <span class="dv-empty">
        <i aria-hidden="true" class="ti" [class]="emptyIconClass()"></i>
        {{ emptyLabel() }}
      </span>
    } @else {
      <div class="dv-shell" [class.dv-has-copy]="showCopy()">
        @if (showCopy()) {
          <button type="button" class="dv-copy-btn" (click)="copyText($event)" [attr.aria-label]="copied() ? copiedTextLabel : copyTextLabel" [kTooltip]="copied() ? copiedLabel : copyTextLabel">
            <i aria-hidden="true" class="ti" [class.ti-copy]="!copied()" [class.ti-copy-check]="copied()"></i>
          </button>
        }
        <div class="dv-body" [class.dv-compact]="compact()" [innerHTML]="html()" (click)="onClick($event)" (pointerdown)="startDiagramPan($event)" (pointermove)="moveDiagramPan($event)" (pointerup)="endDiagramPan($event)" (pointercancel)="endDiagramPan($event)"></div>
      </div>
    }
  `,
  styles: [CODE_BLOCK_STYLES, `
    :host { display: block; }

    .dv-shell {
      position: relative;
    }

    .dv-has-copy {
      /* Copy shares the first line; images, tables and later paragraphs retain the full width.
         Contain the float so short descriptions still include the button in their height. */
      display: flow-root;
    }

    /* Media-first content sits below copy instead of narrowing the entire block beside it. */
    .dv-has-copy .dv-body > :is(table, pre, figure, .k-code-block) {
      clear: right;
    }

    .dv-copy-btn {
      appearance: none;
      position: relative;
      top: 0;
      right: 0;
      float: right;
      margin-left: var(--space-1);
      z-index: 1;
      display: inline-grid;
      place-items: center;
      width: 20px;
      height: 20px;
      padding: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      background-color: transparent;
      color: var(--text-muted);
      cursor: pointer;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.12s, color 0.12s;
    }

    .dv-copy-hover-scope:hover .dv-copy-btn,
    .dv-shell:hover .dv-copy-btn,
    .dv-shell:focus-within .dv-copy-btn {
      opacity: 0.72;
      pointer-events: auto;
    }

    button.dv-copy-btn:hover,
    button.dv-copy-btn:focus-visible {
      opacity: 1;
      color: var(--text);
      background: transparent;
      background-color: transparent;
    }

    .dv-copy-btn i {
      font-size: var(--text-md);
    }

    /* Touch has no hover: expose copy and give it a full tap target. Keep the glyph beside the
       first line while the larger button reserves enough space to avoid covering nearby links. */
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .dv-copy-btn {
        width: 44px;
        height: 44px;
        place-items: start end;
        padding: var(--space-1);
        opacity: 0.72;
        pointer-events: auto;
      }
    }

    .dv-empty {
      display: flex;
      align-items: center;
      gap: 7px;
      color: var(--text-muted);
      font-size: var(--text-base);
      padding: 4px 0;
      i { font-size: var(--text-md); opacity: 0.7; }
    }

    .dv-body {
      color: var(--text);
      font-size: var(--text-md);
      line-height: 1.6;
      word-break: break-word;
    }

    .dv-body :first-child { margin-top: 0; }
    .dv-body :last-child { margin-bottom: 0; }

    .dv-body p { margin: 0 0 10px; }
    .dv-compact p { margin: 0 0 4px; }
    .dv-body h1, .dv-body h2, .dv-body h3, .dv-body h4 {
      margin: 16px 0 8px;
      font-weight: 600;
      line-height: 1.3;
    }
    .dv-body h1 { font-size: 20px; }
    .dv-body h2 { font-size: 17px; }
    .dv-body h3 { font-size: 15px; }
    .dv-body h4 { font-size: var(--text-md); }

    .dv-body ul, .dv-body ol { margin: 0 0 10px; padding-left: 22px; }
    .dv-body li { margin: 2px 0; }
    .dv-body li:has(> input[type="checkbox"]) {
      list-style: none;
      margin-left: -20px;
      /* Room for the box, which hangs into it, so a wrapped line starts under the text. */
      padding-left: 21px;
    }

    .dv-body input[type="checkbox"] {
      width: 14px;
      height: 14px;
      /* 3px plus the space Markdown leaves after the box fills the 21px. */
      margin: 0 3px 0 -21px;
      vertical-align: 2px;
      accent-color: var(--accent);
      pointer-events: none;
    }

    .dv-body a { color: var(--accent); text-decoration: underline; }

    .dv-body a.attachment-link-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      max-width: 100%;
      vertical-align: baseline;
      border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border));
      border-radius: 999px;
      background: color-mix(in srgb, var(--accent) 7%, var(--surface));
      color: var(--text);
      text-decoration: none;
      font-weight: 600;
      font-size: 0.93em;
      line-height: 1.35;
      padding: 2px 8px 2px 6px;
      white-space: nowrap;
    }

    .dv-body a.attachment-link-chip:hover {
      border-color: color-mix(in srgb, var(--accent) 38%, var(--border));
      background: color-mix(in srgb, var(--accent) 11%, var(--surface));
    }

    .dv-body .attachment-link-chip i {
      flex: 0 0 auto;
      color: color-mix(in srgb, var(--accent) 78%, var(--text));
      font-size: 1.05em;
    }

    .dv-body .attachment-link-title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .dv-body .mention-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 100%;
      /* The flex baseline comes from fallback text but from the element edge for
         an image avatar. Middle alignment keeps both chip variants on one line. */
      vertical-align: middle;
      /* Tint from the saturated fg token: the bg token is already a faint wash,
         and diluting it again left every person's chip the same grey. */
      border: 1px solid color-mix(in srgb, var(--mention-avatar-fg) 45%, transparent);
      border-radius: 999px;
      background: color-mix(in srgb, var(--mention-avatar-fg) 14%, var(--surface));
      color: color-mix(in srgb, var(--mention-avatar-fg) 92%, var(--text));
      font-weight: 600;
      font-size: 0.92em;
      line-height: 1.35;
      padding: 1px 7px 1px 3px;
      white-space: nowrap;
    }

    .dv-body .mention-chip-avatar {
      width: 14px;
      height: 14px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      overflow: hidden;
      border-radius: 999px;
      background: var(--mention-avatar-bg);
      color: var(--mention-avatar-fg);
      font-size: 8px;
      line-height: 1;
      font-weight: 700;
    }

    .dv-body a.internal-link-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 100%;
      vertical-align: baseline;
      border: 1px solid color-mix(in srgb, var(--internal-link-color, var(--accent)) 24%, var(--border));
      border-radius: 999px;
      background: color-mix(in srgb, var(--internal-link-color, var(--accent)) 8%, var(--surface));
      color: var(--text);
      text-decoration: none;
      font-weight: 600;
      line-height: 1.35;
      padding: 1px 7px 1px 6px;
      white-space: nowrap;
    }

    .dv-body a.internal-link-chip:hover {
      border-color: color-mix(in srgb, var(--internal-link-color, var(--accent)) 42%, var(--border));
      background: color-mix(in srgb, var(--internal-link-color, var(--accent)) 12%, var(--surface));
    }

    .dv-body .internal-link-chip i {
      flex: 0 0 auto;
      color: color-mix(in srgb, var(--internal-link-color, var(--accent)) 75%, var(--text));
      font-size: 1em;
    }

    .dv-body a.github-link-card {
      display: block;
      max-width: min(100%, 420px);
      margin: 8px 0 12px;
      border: 1px solid color-mix(in srgb, var(--border-strong) 88%, var(--text-muted));
      border-radius: 8px;
      background: var(--surface);
      box-shadow: 0 1px 2px color-mix(in srgb, #000 7%, transparent);
      color: var(--text);
      text-decoration: none;
      overflow: hidden;
    }

    .dv-body a.github-link-card:hover {
      border-color: color-mix(in srgb, var(--text-muted) 44%, var(--border-strong));
      box-shadow: 0 2px 8px color-mix(in srgb, #000 9%, transparent);
    }

    .dv-body .github-link-card-header {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 10px;
      padding: 10px 12px 8px;
    }

    .dv-body .github-link-card-title {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      max-width: 100%;
      font-weight: 700;
      font-size: var(--text-base);
      line-height: 1.35;
    }

    .dv-body .github-link-brand-icon {
      flex: 0 0 auto;
      color: var(--text);
      font-size: var(--text-md);
    }

    .dv-body .github-link-card-title-text {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .dv-body .github-link-card-meta {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
      margin-top: 2px;
      color: var(--text-muted);
      font-size: var(--text-sm);
      line-height: 1.35;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .dv-body .github-link-card-meta i {
      flex: 0 0 auto;
      font-size: var(--text-base);
    }

    .dv-body .github-link-card-actions {
      display: flex;
      align-items: flex-start;
      gap: 4px;
    }

    .dv-body .github-link-card-action {
      display: inline-grid;
      place-items: center;
      width: 26px;
      height: var(--h-sm);
      border: 1px solid var(--border);
      border-radius: 7px;
      color: var(--text-muted);
      background: color-mix(in srgb, var(--surface-2) 70%, transparent);
      font-size: var(--text-md);
    }

    .dv-body .github-link-card-stats {
      display: grid;
      grid-template-columns: 1fr auto;
      margin: 0 12px 12px;
      border: 1px solid var(--border);
      border-radius: 7px;
      overflow: hidden;
      font-size: var(--text-sm);
      line-height: 1.35;
    }

    .dv-body .github-link-card-stat-label,
    .dv-body .github-link-card-stat-value {
      padding: 7px 8px;
      border-top: 1px solid var(--border);
    }

    .dv-body .github-link-card-stat-label:nth-child(1),
    .dv-body .github-link-card-stat-value:nth-child(2) {
      border-top: none;
    }

    .dv-body .github-link-card-stat-label {
      color: var(--text-muted);
      border-right: 1px solid var(--border);
      background: color-mix(in srgb, var(--surface-2) 42%, transparent);
    }

    .dv-body .github-link-card-stat-value {
      min-width: 112px;
      color: var(--text);
      background: var(--surface);
    }

    .dv-body .github-link-additions { color: var(--success); }
    .dv-body .github-link-deletions { color: var(--danger); }

    .dv-body .internal-link-title,
    .dv-body .internal-link-hint {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .dv-body .internal-link-hint {
      color: var(--text-muted);
      font-weight: 500;
      font-size: 0.88em;
    }

    .dv-body code {
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      padding: 1px 5px;
      font-size: var(--text-base);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--text);
    }

    .dv-body pre {
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-sm);
      padding: 10px 12px;
      overflow-x: auto;
      margin: 0 0 10px;
      color: var(--text);
    }

    .dv-body .k-code-block > pre {
      margin: 0;
    }
    /* Keep the last characters reachable beside the always-visible touch copy button. */
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .dv-body .k-code-block > pre {
        padding-right: 46px;
      }
    }

    .dv-body pre code {
      background: transparent;
      border: none;
      padding: 0;
      font-size: var(--text-base);
      color: inherit;
    }

    .dv-body .dv-mermaid {
      position: relative;
      margin: 0 0 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface);
    }

    .dv-body .dv-mermaid-frame {
      /* Capped so a tall or zoomed diagram scrolls inside the frame with both scrollbars in view,
         rather than growing the description past the screen. */
      max-height: 70dvh;
      padding: 16px;
      overflow: auto;
      overscroll-behavior: contain;
      border-radius: inherit;
    }

    /* Mouse users pan a zoomed diagram by dragging; touch already pans by swiping. */
    @media (pointer: fine) {
      .dv-body .dv-mermaid.is-zoomed .dv-mermaid-frame { cursor: grab; }
      .dv-body .dv-mermaid-frame.is-panning { cursor: grabbing; user-select: none; }
    }

    .dv-body .dv-mermaid svg {
      display: block;
      /* Fit the frame by default (never upscaled past the drawing's own size); the zoom controls
         scale from that fitted size, and the frame scrolls once a zoomed diagram outgrows it. */
      width: calc(min(100%, var(--dv-mermaid-width, 100%)) * var(--dv-mermaid-zoom, 1));
      max-width: none;
      height: auto;
      margin: 0 auto;
    }

    .dv-body .dv-mermaid-zoom {
      position: absolute;
      top: 6px;
      right: 6px;
      display: flex;
      gap: 2px;
      padding: 2px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--surface);
      opacity: 0;
      transition: opacity 120ms ease;
    }

    .dv-body .dv-mermaid:hover .dv-mermaid-zoom,
    .dv-body .dv-mermaid:focus-within .dv-mermaid-zoom,
    .dv-body .dv-mermaid.is-zoomed .dv-mermaid-zoom {
      opacity: 1;
    }

    /* No hover on touch screens: keep the controls visible, above the drawing rather than on it,
       with full-size touch targets. */
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .dv-body .dv-mermaid-zoom { opacity: 1; }
      .dv-body .dv-mermaid-zoom button { width: 44px; height: 44px; }
      .dv-body .dv-mermaid-frame { padding-top: 60px; }
    }

    .dv-body .dv-mermaid-zoom button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: none;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text-muted);
      font-size: 16px;
      cursor: pointer;
    }

    .dv-body .dv-mermaid-zoom button:hover:not(:disabled),
    .dv-body .dv-mermaid-zoom button:focus-visible {
      background: var(--surface-2);
      color: var(--text);
    }

    .dv-body .dv-mermaid-zoom button:disabled {
      opacity: 0.4;
      cursor: default;
    }

    .dv-body .dv-mermaid-error {
      margin: -4px 0 10px;
      color: var(--text-muted);
      font-size: var(--text-sm);
    }

    .dv-body blockquote {
      /* accent-stripe-ok: the conventional neutral quote rule on a blockquote, not an accent */
      border-left: 3px solid var(--border-strong);
      margin: 0 0 10px;
      padding: 2px 12px;
      color: var(--text-muted);
    }

    .dv-body table {
      display: block;
      max-width: 100%;
      overflow-x: auto;
      border-collapse: collapse;
      margin: 0 0 12px;
      font-size: var(--text-base);
      line-height: 1.45;
    }

    .dv-body th,
    .dv-body td {
      border: 1px solid var(--border);
      padding: 6px 8px;
      text-align: left;
      vertical-align: top;
      /* The table scrolls sideways (display: block above), so cells keep whole words on narrow
         screens instead of squeezing to "Shippin / g". */
      overflow-wrap: normal;
      word-break: normal;
    }

    .dv-body th {
      background: var(--surface-2);
      font-weight: 600;
    }

    .dv-body img {
      max-width: 100%;
      max-height: 420px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      cursor: zoom-in;
      display: block;
      margin: 8px 0;
    }

    /* About four lines of quoted text, fading out so it reads as "there is more". */
    .dv-body blockquote.dv-reply-quote.is-collapsed {
      max-height: 6.2em;
      overflow: hidden;
      cursor: pointer;
      margin-bottom: 0;
      mask-image: linear-gradient(to bottom, #000 45%, transparent);
    }

    /* Plain text button: undo the global button reset (36px, accent fill and hover). */
    .dv-body button.dv-quote-toggle,
    .dv-body button.dv-quote-toggle:hover:not(:disabled) {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: auto;
      margin: 2px 0 10px;
      padding: 2px 0 2px 15px;
      border: 0;
      background: transparent;
      box-shadow: none;
      color: var(--text-muted);
      font-size: var(--text-sm);
      font-weight: 500;
      cursor: pointer;
    }

    .dv-body button.dv-quote-toggle:hover:not(:disabled) {
      color: var(--text);
    }

    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .dv-body button.dv-quote-toggle { min-height: 44px; }
    }

    /* Quoted images (a screenshot quoted into a comment, or a quoted comment that had one) are context,
       not the subject, so they shrink to a thumbnail. */
    .dv-body blockquote img {
      max-width: min(240px, 100%);
      max-height: 160px;
      margin: 4px 0;
    }

    .dv-body .mention-chip-avatar img {
      width: 100%;
      height: 100%;
      max-width: none;
      max-height: none;
      display: block;
      object-fit: cover;
      margin: 0;
      border: 0;
      border-radius: inherit;
      cursor: default;
    }

    .dv-body hr {
      border: none;
      border-top: 1px solid var(--border);
      margin: 14px 0;
    }

    /* Word marks drawn when changedFrom is set (description change view). A wash plus a line
       so the mark still reads for colour-blind readers and on every theme. */
    .dv-body ins.k-diff-ins {
      color: inherit;
      background: var(--success-soft);
      border-radius: 3px;
      text-decoration: underline;
      text-decoration-color: var(--success);
      text-decoration-thickness: 2px;
      text-underline-offset: 3px;
    }

    .dv-body del.k-diff-del {
      color: var(--text-muted);
      background: var(--danger-soft);
      border-radius: 3px;
      text-decoration: line-through;
      text-decoration-color: var(--danger);
    }

    .dv-body del.k-diff-del + ins.k-diff-ins {
      margin-inline-start: 0.2em;
    }

    /* A replaced image stays beside its replacement, outlined in red to the new one's green. */
    .dv-body del.k-diff-del img {
      opacity: 0.5;
      outline: 2px solid var(--danger);
      outline-offset: 2px;
    }

    /* A link target, mention, image or checkbox that changed while its words did not. */
    .dv-body .k-diff-changed {
      outline: 2px solid var(--success);
      outline-offset: 2px;
      border-radius: 3px;
    }
  `],
})
export class DescriptionViewerComponent {
  private readonly sanitizer = inject(DomSanitizer);
  private readonly api = inject(ApiClient, { optional: true });
  private readonly router = inject(Router, { optional: true });
  private readonly mediaDownloads = inject(MediaDownloadService);
  private readonly profiles = this.api ? inject(UserProfileCardService) : null;

  readonly value = input.required<string>();
  readonly compact = input<boolean>(false);
  // Comments, not descriptions: a description's empty paragraphs are deliberate layout, while blank
  // rows around a comment only pad the thread and notification quotes. Older comments were stored
  // before the API trimmed them, so the viewer trims too.
  readonly trimBlank = input<boolean>(false);
  readonly workspaceId = input<string | null>(null);
  // Chips only need identity and avatar, so surfaces without a board roster (the notifications
  // panel) can pass plain user summaries.
  readonly mentionMembers = input<MentionUser[]>([]);
  readonly emptyLabel = input<string>($localize`:Placeholder shown where an empty card description would be:Add a description…`);
  readonly copyTextLabel = $localize`:Button - copy the description as plain text:Copy text`;
  readonly copiedTextLabel = $localize`:Button state after copying the description:Copied text`;
  readonly copiedLabel = $localize`:Tooltip after copying:Copied`;
  readonly emptyIcon = input<string>("pencil");
  readonly handleImageClicks = input<boolean>(true);
  readonly handleAttachmentLinks = input<boolean>(false);
  readonly showCopy = input<boolean>(false);
  /**
   * Draws ```mermaid fences as diagrams. Full-size reading surfaces only: compact rows (comments,
   * activity, notifications) are too narrow for a diagram and keep the source as a code block.
   */
  readonly diagrams = input<boolean>(false);
  /**
   * Bumped by the host when its card/note receives a links-changed invalidation (a linked item was
   * renamed, recoloured or deleted). Chip titles are resolved once per URL, so without this a chip
   * keeps the old title until the viewer is recreated.
   */
  readonly linkRevision = input(0);
  /**
   * An earlier version of `value`. When set, words added since then are marked as inserted and
   * removed words are shown struck through in place (the description change view).
   */
  readonly changedFrom = input<string | null>(null);
  /**
   * Comment rows only. Reply quotes copy the whole parent comment into the reply, so a long parent
   * pushes the reply itself below the fold. A long blockquote that opens the body is clamped to a
   * short preview with a toggle; the stored Markdown, copy and notifications keep the full quote.
   */
  readonly collapseLeadingQuote = input<boolean>(false);
  readonly leadingQuoteExpanded = signal(false);
  private readonly showQuoteLabel = $localize`:Button under a collapsed quote at the top of a comment - shows the whole quoted text:Show full quote`;
  private readonly hideQuoteLabel = $localize`:Button under an expanded quote at the top of a comment - collapses it again:Hide quote`;
  readonly imageClick = output<string>();
  readonly attachmentClick = output<{
    src: string;
    fileName: string;
    mediaType: AttachmentPreviewType;
    mimeType: string;
  }>();

  readonly emptyIconClass = computed(() => `ti ti-${this.emptyIcon()}`);
  readonly copied = signal(false);
  readonly visibleValue = computed(() => {
    const value = stripEmptyTaskItems(this.value());
    // A body with nothing visible keeps its old rendering rather than turning into the empty-state label.
    return this.trimBlank() ? trimBlankMarkdown(value) || value : value;
  });
  private readonly resolvedLinks = signal<Record<string, ResolvedInternalLink>>({});
  private seenLinkRevision: number | null = null;
  private readonly resolvedGitHubLinks = signal<Record<string, ResolvedGitHubLink>>({});
  /**
   * URLs already sent for resolution. The resolve effects write the resolved maps, so they read
   * them untracked and remember what they asked for: an unresolvable URL (or one the server
   * canonicalises to a different key) is then asked about once, not on every write-triggered rerun.
   * Link-revision refreshes re-resolve explicitly below.
   */
  private readonly requestedLinks = new Set<string>();
  private readonly requestedGitHubLinks = new Set<string>();
  private readonly resolvedMentionUsers = signal<Record<string, MentionUser>>({});
  private copyResetTimer: number | null = null;
  private readonly diagramSources = computed(() => (this.diagrams() ? mermaidSources(this.visibleValue()) : []));
  private readonly diagramTheme = computed(documentMermaidTheme);
  /** Rendered SVG by cache key; `null` marks a source Mermaid could not parse. */
  private readonly renderedDiagrams = signal<Record<string, string | null>>({});
  private readonly diagramErrorLabel = $localize`:Shown under a diagram's source when it has a syntax error:This diagram couldn't be drawn.`;
  private readonly zoomInLabel = $localize`:Button on a diagram - enlarges it:Zoom in`;
  private readonly zoomOutLabel = $localize`:Button on a diagram - shrinks it:Zoom out`;
  private readonly zoomFitLabel = $localize`:Button on a diagram - resets the zoom so the whole diagram fits:Fit to width`;
  /**
   * Zoom per diagram (by fence order). Applied straight to the DOM so zooming doesn't rebuild the
   * body; kept here so a re-render (a link resolving, a theme change) keeps the reader's zoom.
   */
  private readonly diagramZoom = new Map<number, number>();
  private diagramPan: { frame: HTMLElement; pointerId: number; x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  /** Grammars for code blocks, loaded the first time a body with a code block renders. */
  private readonly codeHighlighter = signal(loadedCodeHighlighter());
  /** Set when a drag-pan ends so the click that follows it doesn't reach the host (which opens the editor). */
  private swallowNextClick = false;

  private readonly cleanHtml = computed(() => {
    const html = this.renderMarkdown(this.visibleValue());
    const from = this.changedFrom();
    // Marks go on the sanitised DOM, after the earlier version went through the same pipeline,
    // so both sides tokenise identically and the marks never touch Markdown syntax.
    return from === null ? html : markInlineChanges(this.renderMarkdown(stripEmptyTaskItems(from)), html);
  });

  private readonly extractedUrls = computed(() => {
    const html = this.cleanHtml();
    if (!html.includes("<a")) return { internal: [] as string[], github: [] as string[] };
    const doc = this.parseHtml(html);
    if (!doc) return { internal: [] as string[], github: [] as string[] };
    const internal: string[] = [];
    const github: string[] = [];
    for (const anchor of Array.from(doc.querySelectorAll("a[href]"))) {
      const href = anchor.getAttribute("href") ?? "";
      if (this.isKaneraInternalHref(href)) internal.push(href);
      else if (this.isSupportedGitHubHref(href)) github.push(href);
    }
    return { internal, github };
  });

  readonly html = computed(() => {
    const base = this.cleanHtml();
    const resolvedInternal = this.resolvedLinks();
    const resolvedGitHub = this.resolvedGitHubLinks();
    const sources = this.diagramSources();
    const theme = this.diagramTheme();
    const rendered = this.renderedDiagrams();
    const hasAnchors = base.includes("<a");
    const hasMedia = base.includes("/api/media/");
    const hasDiagrams = sources.length > 0;
    // The change view marks words inside code, and its copy would include removed text: leave it plain.
    const hasCode = this.changedFrom() === null && base.includes("<pre");
    const highlighter = this.codeHighlighter();
    // Cheap string check so ordinary comments skip the DOM parse; marked never emits leading space.
    // Stryker disable next-line StringLiteral,MethodExpression: widening the fast path only parses more bodies
    const hasLeadingQuote = this.collapseLeadingQuote() && base.trimStart().startsWith("<blockquote");
    const quoteExpanded = hasLeadingQuote && this.leadingQuoteExpanded();
    if (!hasAnchors && !hasMedia && !hasDiagrams && !hasCode && !hasLeadingQuote) {
      return this.sanitizer.bypassSecurityTrustHtml(base);
    }
    const doc = this.parseHtml(base);
    if (!doc) return this.sanitizer.bypassSecurityTrustHtml(base);

    let changed = false;
    if (hasAnchors) {
      const hasResolvedInternal = Object.keys(resolvedInternal).length > 0;
      const hasResolvedGitHub = Object.keys(resolvedGitHub).length > 0;
      if (hasResolvedInternal || hasResolvedGitHub || hasMedia) {
        if (this.decorateLinksInDocument(doc, resolvedInternal, resolvedGitHub, hasResolvedInternal, hasResolvedGitHub, hasMedia)) {
          changed = true;
        }
      }
    }
    if (hasMedia && this.suppressExpiredMediaImagesInDocument(doc)) changed = true;
    if (hasDiagrams && this.insertDiagramsInDocument(doc, sources, theme, rendered)) changed = true;
    // After diagrams, so a drawn ```mermaid fence is no longer a code block.
    if (hasCode && this.decorateCodeBlocksInDocument(doc, highlighter)) changed = true;
    if (hasLeadingQuote && this.collapseLeadingQuoteInDocument(doc, quoteExpanded)) changed = true;
    return this.sanitizer.bypassSecurityTrustHtml(changed ? doc.body.innerHTML : base);
  });

  private renderMarkdown(markdown: string): string {
    const withBareLinks = this.linkBareGitHubUrls(this.linkBareInternalUrls(markdown));
    const withMentions = withBareLinks.replace(MENTION_RE, (_match, label: string, userId: string) =>
      this.renderMentionChip(label, userId),
    );
    const raw = marked.parse(withMentions, { async: false }) as string;
    const clean = DOMPurify.sanitize(raw, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
    });
    return this.constrainDocumentFormatting(clean);
  }

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.copyResetTimer !== null) window.clearTimeout(this.copyResetTimer);
    });

    effect(() => {
      const theme = this.diagramTheme();
      const rendered = untracked(() => this.renderedDiagrams());
      for (const source of new Set(this.diagramSources())) {
        const key = mermaidCacheKey(source, theme);
        if (key in rendered) continue;
        // A failed chunk load (offline) leaves the source showing; the next value change retries.
        void renderMermaid(source, theme)
          .then((svg) => this.renderedDiagrams.update((all) => ({ ...all, [key]: svg })))
          .catch(() => undefined);
      }
    });

    effect(() => {
      if (this.codeHighlighter() || !this.cleanHtml().includes("<pre")) return;
      void loadCodeHighlighter().then((highlighter) => this.codeHighlighter.set(highlighter), () => undefined);
    });

    effect(() => {
      const known = new Set(this.mentionMembers().map((member) => member.userId));
      const resolved = untracked(() => this.resolvedMentionUsers());
      const missing = [...new Set([...this.visibleValue().matchAll(MENTION_RE)].map((match) => match[2]!.toLowerCase()))]
        .filter((userId) => !known.has(userId) && !resolved[userId]);
      for (const userId of missing) {
        void this.loadMentionUser(userId).then((user) => {
          if (user) this.resolvedMentionUsers.update((users) => ({ ...users, [userId]: user }));
        });
      }
    });

    effect(() => {
      if (!this.api) return;
      const resolved = untracked(() => this.resolvedLinks());
      const urls = this.extractedUrls().internal.filter((url) => !resolved[url] && !this.requestedLinks.has(url));
      if (!urls.length) return;

      const unique = [...new Set(urls)].slice(0, 50);
      for (const url of unique) this.requestedLinks.add(url);
      void this.api.post<ResolveInternalLinksResponse>("/internal-links/resolve", { urls: unique })
        .then((response) => {
          if (!response.links || Object.keys(response.links).length === 0) return;
          this.resolvedLinks.update((links) => ({ ...links, ...response.links }));
        })
        // A failed request (offline) may be retried by the next change to the body.
        .catch(() => { for (const url of unique) this.requestedLinks.delete(url); });
    });

    effect(() => {
      const revision = this.linkRevision();
      const first = this.seenLinkRevision === null;
      this.seenLinkRevision = revision;
      if (first || !this.api) return;
      const urls = [...new Set(untracked(() => this.extractedUrls().internal))].slice(0, 50);
      if (!urls.length) return;
      void this.api.post<ResolveInternalLinksResponse>("/internal-links/resolve", { urls })
        .then((response) => {
          if (revision !== this.linkRevision()) return;
          // Replace, not merge: a URL that no longer resolves (target deleted, access lost) must drop
          // back to a plain link instead of keeping its stale chip.
          this.resolvedLinks.update((links) => {
            const next = { ...links };
            for (const url of urls) {
              const link = response.links?.[url];
              if (link) next[url] = link;
              else delete next[url];
            }
            return next;
          });
        })
        .catch(() => undefined);
    });

    effect(() => {
      const workspaceId = this.workspaceId() ?? undefined;
      if (!this.api) return;
      const resolved = untracked(() => this.resolvedGitHubLinks());
      const urls = this.extractedUrls().github.filter((url) => !resolved[url] && !this.requestedGitHubLinks.has(url));
      if (!urls.length) return;

      const unique = [...new Set(urls)].slice(0, 50);
      for (const url of unique) this.requestedGitHubLinks.add(url);
      void this.api.post<ResolveGitHubLinksResponse>("/github-links/resolve", {
        urls: unique,
        workspaceId,
      })
        .then((response) => {
          if (!response.links || Object.keys(response.links).length === 0) return;
          this.resolvedGitHubLinks.update((links) => ({ ...links, ...response.links }));
        })
        .catch(() => { for (const url of unique) this.requestedGitHubLinks.delete(url); });
    });
  }

  /**
   * Resolved internal chips (cards, boards, notes) navigate inside the app instead of reloading the
   * page, so unsaved-work guards run and the board/workspace state survives. Modified clicks keep
   * the browser's own behaviour (new tab/window) since the href is a real, canonical URL.
   */
  private openInternalChipInApp(anchor: HTMLAnchorElement, event: MouseEvent): boolean {
    if (!this.router || !anchor.classList.contains("internal-link-chip") || !isPlainPrimaryClick(event)) return false;
    let url: URL;
    try {
      url = new URL(anchor.href, window.location.origin);
    } catch {
      return false;
    }
    if (url.origin !== window.location.origin) return false;
    event.preventDefault();
    event.stopPropagation();
    void this.router.navigateByUrl(`${url.pathname}${url.search}${url.hash}`);
    return true;
  }

  onClick(event: MouseEvent) {
    if (this.swallowNextClick) {
      this.swallowNextClick = false;
      event.stopPropagation();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest(".dv-quote-toggle")) {
      event.stopPropagation();
      this.leadingQuoteExpanded.update((expanded) => !expanded);
      return;
    }
    // The faded preview is itself a target: tapping the quote opens it, except on a link or mention.
    if (target?.closest("blockquote.dv-reply-quote.is-collapsed") && !target.closest("a")) {
      event.stopPropagation();
      this.leadingQuoteExpanded.set(true);
      return;
    }
    const codeCopy = target?.closest<HTMLButtonElement>("button.k-code-copy");
    if (codeCopy) {
      // Hosts open the editor (or a notification) on click; copying must not do either.
      event.preventDefault();
      event.stopPropagation();
      // marked ends block code with a newline that is not part of the code.
      void copyCodeBlock(codeCopy, (codeCopy.parentElement?.querySelector("pre")?.textContent ?? "").replace(/\n$/, ""));
      return;
    }
    const zoomButton = target?.closest<HTMLButtonElement>(".dv-mermaid-zoom button[data-zoom]");
    if (zoomButton) {
      event.stopPropagation();
      this.zoomDiagram(zoomButton);
      return;
    }
    if (target?.tagName === "IMG") {
      if (!this.handleImageClicks()) return;
      const src = (target as HTMLImageElement).src;
      if (src) {
        event.stopPropagation();
        this.imageClick.emit(src);
      }
      return;
    }

    const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
    if (anchor && this.openInternalChipInApp(anchor, event)) return;
    if (!anchor || !this.isKaneraMediaHref(anchor.href)) return;
    const fileName = this.attachmentFileNameForLink(anchor);
    if (!fileName) return;

    event.preventDefault();
    event.stopPropagation();
    const mimeType = this.mediaMimeHint(anchor.href);
    const mediaType = attachmentPreviewType(mimeType, fileName);
    if (this.handleAttachmentLinks() && mediaType) {
      this.attachmentClick.emit({
        src: anchor.href,
        fileName,
        mediaType,
        mimeType,
      });
      return;
    }
    void this.downloadMediaLink(anchor.href, fileName);
  }

  private zoomDiagram(button: HTMLButtonElement) {
    const figure = button.closest<HTMLElement>(".dv-mermaid");
    const frame = figure?.querySelector<HTMLElement>(".dv-mermaid-frame");
    if (!figure || !frame) return;
    const index = Number(figure.dataset["diagram"]);
    const current = this.diagramZoom.get(index) ?? 1;
    const step = button.dataset["zoom"];
    const next = step === "fit" ? 1
      : step === "in" ? DIAGRAM_ZOOM_STEPS.find((zoom) => zoom > current) ?? current
      : [...DIAGRAM_ZOOM_STEPS].reverse().find((zoom) => zoom < current) ?? current;
    if (next === current) return;
    // Keep the centre of what the reader was looking at in view.
    const centreX = (frame.scrollLeft + frame.clientWidth / 2) / Math.max(frame.scrollWidth, 1);
    const centreY = (frame.scrollTop + frame.clientHeight / 2) / Math.max(frame.scrollHeight, 1);
    this.diagramZoom.set(index, next);
    this.applyDiagramZoom(figure, next);
    frame.scrollLeft = centreX * frame.scrollWidth - frame.clientWidth / 2;
    frame.scrollTop = centreY * frame.scrollHeight - frame.clientHeight / 2;
  }

  startDiagramPan(event: PointerEvent) {
    // A new press starts fresh, in case the browser sent no click after the last drag.
    this.swallowNextClick = false;
    // Touch and pen already scroll the frame natively; only a mouse needs drag-to-pan.
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const frame = (event.target as HTMLElement | null)?.closest<HTMLElement>(".dv-mermaid-frame");
    if (!frame || (frame.scrollWidth <= frame.clientWidth && frame.scrollHeight <= frame.clientHeight)) return;
    event.preventDefault();
    frame.setPointerCapture(event.pointerId);
    frame.classList.add("is-panning");
    this.diagramPan = { frame, pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: frame.scrollLeft, top: frame.scrollTop, moved: false };
  }

  moveDiagramPan(event: PointerEvent) {
    const pan = this.diagramPan;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    // A few pixels of jitter is still a click, which should keep its normal meaning.
    if (Math.abs(dx) + Math.abs(dy) > 4) pan.moved = true;
    pan.frame.scrollLeft = pan.left - dx;
    pan.frame.scrollTop = pan.top - dy;
  }

  endDiagramPan(event: PointerEvent) {
    const pan = this.diagramPan;
    if (!pan || pan.pointerId !== event.pointerId) return;
    pan.frame.classList.remove("is-panning");
    this.swallowNextClick = pan.moved && event.type === "pointerup";
    this.diagramPan = null;
  }

  private applyDiagramZoom(figure: HTMLElement, zoom: number) {
    figure.style.setProperty("--dv-mermaid-zoom", String(zoom));
    figure.classList.toggle("is-zoomed", zoom !== 1);
    for (const button of Array.from(figure.querySelectorAll<HTMLButtonElement>(".dv-mermaid-zoom button"))) {
      const step = button.dataset["zoom"];
      button.disabled = step === "fit" ? zoom === 1
        : step === "in" ? zoom >= DIAGRAM_ZOOM_STEPS.at(-1)!
        : zoom <= DIAGRAM_ZOOM_STEPS[0]!;
    }
  }

  async copyText(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();

    await navigator.clipboard?.writeText(markdownToPlainText(this.visibleValue())).catch(() => undefined);
    this.copied.set(true);
    if (this.copyResetTimer !== null) window.clearTimeout(this.copyResetTimer);
    this.copyResetTimer = window.setTimeout(() => {
      this.copied.set(false);
      this.copyResetTimer = null;
    }, COPY_RESET_MS);
  }

  private async downloadMediaLink(url: string, fileName: string) {
    await this.mediaDownloads.download(url, fileName);
  }

  private loadMentionUser(userId: string): Promise<MentionUser | null> {
    const cached = mentionUserCache.get(userId);
    if (cached && Date.now() - cached.at < MENTION_USER_CACHE_MS) return cached.promise;
    if (!this.profiles) return Promise.resolve(null);
    const profiles = this.profiles;
    const promise = Promise.resolve()
      .then(() => profiles.load(userId, null))
      .then(({ user }) => ({ userId, displayName: user.displayName, avatarUrl: user.avatarUrl }))
      .catch((error: unknown) => {
        // Only a 404 is an answer worth keeping; a network blip should be retried by the next render.
        if (!(error instanceof ApiError && error.status === 404)) mentionUserCache.delete(userId);
        return null;
      });
    mentionUserCache.set(userId, { at: Date.now(), promise });
    return promise;
  }

  private renderMentionChip(label: string, userId: string): string {
    const member = this.mentionMembers().find((m) => m.userId === userId) ?? this.resolvedMentionUsers()[userId.toLowerCase()];
    const displayName = member?.displayName || label;
    const style = avatarFallbackColorStyle(userId, displayName);
    // Drop an expired signed avatar URL (stale cached member list) so the chip
    // uses the same deterministic fallback as every other person surface.
    const avatarUrl = visibleSignedMediaUrl(member?.avatarUrl);
    const visibleAvatarUrl = avatarUrl ?? avatarFallbackUri(userId || displayName.trim().toLocaleLowerCase() || "?", documentThemeIsDark());
    const avatar = `<span class="mention-chip-avatar"><img src="${this.escapeAttr(visibleAvatarUrl)}" alt="" /></span>`;
    return `<span class="mention-chip" data-user-id="${this.escapeAttr(userId)}" style="${this.escapeAttr(style)}">${avatar}<span>@${this.escapeHtml(label)}</span></span>`;
  }

  private linkBareInternalUrls(markdown: string): string {
    const uuid = "[0-9a-fA-F-]{36}";
    const organisationKey = "[A-Fa-f0-9]{16}";
    const cardKey = "[A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]*";
    const suffix = "(?:[?#][^\\s)]*)?";
    const path = `(?:/o/${organisationKey}/c/${cardKey}|/b/${uuid}(?:/c/${uuid})?|/w/${uuid}/notes)${suffix}`;
    const absolute = `https?:\\/\\/[^\\s)]+?${path}`;
    const relative = path;
    const re = new RegExp(`(^|\\s)(${absolute}|${relative})(?=$|[\\s.,!?])`, "g");
    return markdown.replace(re, (match: string, prefix: string, url: string) => {
      if (!this.isKaneraInternalHref(url)) return match;
      return `${prefix}[${url}](${url})`;
    });
  }

  private linkBareGitHubUrls(markdown: string): string {
    const ownerRepo = "github\\.com\\/[^\\/\\s)]+\\/[^\\/\\s).,!?]+";
    const releaseTag = "releases\\/tag\\/[^\\s),!?]*[^\\s),.!?]";
    const suffix = `(?:\\/(?:pull\\/\\d+|issues\\/\\d+|${releaseTag}|commit\\/[0-9a-fA-F]{7,40}))?`;
    const query = "(?:[?#][^\\s)]*)?";
    const re = new RegExp(`(^|\\s)(https:\\/\\/${ownerRepo}${suffix}\\/?${query})(?=$|[\\s.,!?])`, "g");
    return markdown.replace(re, (match: string, prefix: string, url: string) => {
      if (!this.isSupportedGitHubHref(url)) return match;
      return `${prefix}[${url}](${url})`;
    });
  }

  private decorateLinksInDocument(
    doc: Document,
    resolvedInternal: Record<string, ResolvedInternalLink>,
    resolvedGitHub: Record<string, ResolvedGitHubLink>,
    hasResolvedInternal: boolean,
    hasResolvedGitHub: boolean,
    hasMedia: boolean,
  ): boolean {
    let changed = false;
    for (const anchor of Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      const href = anchor.getAttribute("href") ?? "";
      if (hasResolvedInternal && this.isKaneraInternalHref(href)) {
        const link = resolvedInternal[href];
        if (!link) continue;
        anchor.classList.add("internal-link-chip", link.kind === "card" ? "is-card" : link.kind === "note" ? "is-note" : "is-board");
        anchor.setAttribute("href", link.href);
        anchor.setAttribute("title", this.internalLinkTitle(link));
        const fallbackIcon = link.kind === "card" ? "cardboards" : link.kind === "note" ? "file-text" : "layout-board";
        const candidateIcon = link.kind === "card" ? link.boardIcon : link.icon;
        // This decoration happens after DOMPurify. Escaping quotes does not stop
        // whitespace from introducing a second application CSS class.
        const iconSlug = candidateIcon && /^[a-z0-9-]{1,60}$/.test(candidateIcon) ? candidateIcon : fallbackIcon;
        const iconColor = link.kind === "card" ? link.boardIconColor : link.kind === "board" ? link.iconColor : link.color;
        if (iconColor) anchor.setAttribute("style", `--internal-link-color: var(--color-${this.escapeAttr(iconColor)})`);
        const hint = this.internalLinkHint(link);
        anchor.innerHTML = `
        <i class="ti ti-${this.escapeAttr(iconSlug)}" aria-hidden="true"></i>
        <span class="internal-link-title">${this.escapeHtml(link.title)}</span>
        <span class="internal-link-hint">${this.escapeHtml(hint)}</span>
      `;
        changed = true;
        continue;
      }

      if (hasResolvedGitHub && this.isSupportedGitHubHref(href)) {
        const link = resolvedGitHub[href];
        if (!link) continue;
        anchor.classList.add("github-link-card", `is-${link.kind}`);
        anchor.setAttribute("href", link.href);
        anchor.setAttribute("title", this.githubTitle(link));
        const iconSlug = link.kind === "pull" ? "git-pull-request" : link.kind === "issue" ? "circle-dot" : link.kind === "release" ? "tag" : link.kind === "commit" ? "git-commit" : "brand-github";
        anchor.innerHTML = `
        <span class="github-link-card-header">
          <span>
            <span class="github-link-card-title">
              <i class="ti ti-brand-github github-link-brand-icon"></i>
              <span class="github-link-card-title-text">${this.escapeHtml(this.githubLabel(link))}</span>
            </span>
            <span class="github-link-card-meta">
              <i class="ti ti-${this.escapeAttr(iconSlug)}"></i>
              <span>${this.escapeHtml(this.githubHint(link))}</span>
            </span>
          </span>
          <span class="github-link-card-actions">
            <span class="github-link-card-action"><i class="ti ti-link"></i></span>
            <span class="github-link-card-action"><i class="ti ti-external-link"></i></span>
          </span>
        </span>
        ${this.githubStatsHtml(link)}
      `;
        changed = true;
        continue;
      }

      if (hasMedia && this.isKaneraMediaHref(href)) {
        const fileName = this.attachmentFileNameForLink(anchor);
        if (!fileName) continue;
        anchor.classList.add("attachment-link-chip");
        anchor.setAttribute("title", fileName);
        anchor.innerHTML = `
        <i class="ti ${this.escapeAttr(attachmentIconClass(this.mediaMimeHint(href), fileName))}"></i>
        <span class="attachment-link-title">${this.escapeHtml(fileName)}</span>
      `;
        changed = true;
      }
    }
    return changed;
  }

  // Strip embedded <img> whose signed-media src has already expired (e.g. a
  // description/comment body restored from an offline snapshot). Rendering it
  // only produces a 404; the live fetch re-supplies markup with re-signed URLs,
  // and offline the URL could not be served anyway. Non-media images are left
  // untouched.
  /**
   * Short quotes (an attachment chip, a one-line remark) already read at a glance, so only a quote
   * past roughly four lines of comment text, or with several blocks, collapses.
   */
  private collapseLeadingQuoteInDocument(doc: Document, expanded: boolean): boolean {
    // The caller only calls this when the body opens with a blockquote.
    const quote = doc.body.firstElementChild!;
    const blocks = quote.querySelectorAll("p, li, pre, table, img").length;
    // Stryker disable next-line BooleanLiteral: an untouched document renders the same either way
    if (quote.textContent!.trim().length <= 280 && blocks <= 4) return false;
    quote.classList.add("dv-reply-quote");
    quote.classList.toggle("is-collapsed", !expanded);
    const toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "dv-quote-toggle";
    toggle.setAttribute("aria-expanded", String(expanded));
    const icon = doc.createElement("i");
    icon.className = `ti ${expanded ? "ti-chevron-up" : "ti-chevron-down"}`;
    icon.setAttribute("aria-hidden", "true");
    toggle.append(icon, doc.createTextNode(expanded ? this.hideQuoteLabel : this.showQuoteLabel));
    quote.after(toggle);
    return true;
  }

  private suppressExpiredMediaImagesInDocument(doc: Document): boolean {
    let changed = false;
    for (const img of Array.from(doc.querySelectorAll<HTMLImageElement>("img[src]"))) {
      if (isSignedMediaUrlExpired(img.getAttribute("src"))) {
        img.remove();
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Swaps each rendered ```mermaid block for its SVG. Fences are matched by order: marked emits one
   * `pre > code.language-mermaid` per fence the lexer found. A block still rendering (or offline,
   * before the Mermaid chunk loads) keeps its source; one that failed to parse keeps it with a note.
   */
  private insertDiagramsInDocument(doc: Document, sources: string[], theme: MermaidTheme, rendered: Record<string, string | null>): boolean {
    let changed = false;
    doc.querySelectorAll("pre > code.language-mermaid").forEach((code, index) => {
      const source = sources[index];
      if (source === undefined) return;
      const svg = rendered[mermaidCacheKey(source, theme)];
      if (svg === undefined) return;
      const pre = code.parentElement!;
      changed = true;
      if (svg === null) {
        const note = doc.createElement("p");
        note.className = "dv-mermaid-error";
        note.textContent = this.diagramErrorLabel;
        pre.after(note);
        return;
      }
      const figure = doc.createElement("div");
      figure.className = "dv-mermaid";
      figure.dataset["diagram"] = String(index);
      const frame = doc.createElement("div");
      frame.className = "dv-mermaid-frame";
      frame.innerHTML = svg;
      // The viewBox includes diagram padding; Mermaid's inline max-width can omit it. Use the
      // full drawing width as the fitted size's upper bound.
      const width = frame.querySelector("svg")?.viewBox.baseVal.width;
      if (width) figure.style.setProperty("--dv-mermaid-width", `${width}px`);
      const controls = doc.createElement("div");
      controls.className = "dv-mermaid-zoom";
      for (const [step, label, icon] of [["out", this.zoomOutLabel, "zoom-out"], ["fit", this.zoomFitLabel, "zoom-reset"], ["in", this.zoomInLabel, "zoom-in"]] as const) {
        const button = doc.createElement("button");
        button.type = "button";
        button.dataset["zoom"] = step;
        button.setAttribute("aria-label", label);
        button.title = label;
        const glyph = doc.createElement("i");
        glyph.className = `ti ti-${icon}`;
        glyph.setAttribute("aria-hidden", "true");
        button.append(glyph);
        controls.append(button);
      }
      figure.append(frame, controls);
      this.applyDiagramZoom(figure, this.diagramZoom.get(index) ?? 1);
      pre.replaceWith(figure);
    });
    return changed;
  }

  /**
   * Wraps each code block with a copy button and, once the grammars have loaded, highlights it.
   * Runs on the sanitised DOM: highlighting only adds spans built from the code's own text.
   */
  private decorateCodeBlocksInDocument(doc: Document, highlighter: ReturnType<typeof loadedCodeHighlighter>): boolean {
    let changed = false;
    for (const pre of Array.from(doc.querySelectorAll("pre"))) {
      const code = pre.querySelector(":scope > code");
      if (!(code instanceof HTMLElement)) continue;
      const language = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1] ?? null;
      if (highlighter) highlightCodeElement(highlighter, code, language);
      const wrapper = doc.createElement("div");
      wrapper.className = "k-code-block";
      pre.replaceWith(wrapper);
      wrapper.append(pre, createCodeCopyButton(doc));
      changed = true;
    }
    return changed;
  }

  private parseHtml(html: string): Document | null {
    if (typeof DOMParser === "undefined") return null;
    return new DOMParser().parseFromString(html, "text/html");
  }

  private constrainDocumentFormatting(html: string): string {
    const doc = this.parseHtml(html);
    if (!doc) return html;
    // DOMPurify removes script-capable markup, but intentionally does not sanitize
    // CSS. Markdown must not borrow application overlay classes or fixed-position
    // styles to impersonate app chrome. Keep only formatting our renderer emits;
    // trusted link decorators and sanitized Mermaid SVG are added after this pass.
    const classesByTag: Record<string, Set<string>> = {
      SPAN: new Set(["mention-chip", "mention-chip-avatar"]),
      UL: new Set(["contains-task-list"]),
      LI: new Set(["task-list-item"]),
    };
    for (const node of Array.from(doc.querySelectorAll<HTMLElement>("[class]"))) {
      const classes = Array.from(node.classList).filter((name) => classesByTag[node.tagName]?.has(name)
        || node.tagName === "CODE" && /^language-[A-Za-z0-9_-]+$/.test(name));
      if (classes.length) node.className = classes.join(" ");
      else node.removeAttribute("class");
    }
    for (const node of Array.from(doc.querySelectorAll<HTMLElement>("[style], [align]"))) {
      // Marked emits an align attribute for Markdown table cells. Normalize it
      // to the same tiny CSS allowlist as HTML table input.
      const alignment = node.style.textAlign || node.getAttribute("align") || "";
      const background = node.style.getPropertyValue("--mention-avatar-bg").trim();
      const foreground = node.style.getPropertyValue("--mention-avatar-fg").trim();
      node.removeAttribute("style");
      node.removeAttribute("align");
      if ((node.tagName === "TD" || node.tagName === "TH") && ["left", "center", "right"].includes(alignment)) node.style.textAlign = alignment;
      if (node.classList.contains("mention-chip")) {
        if (/^var\(--avatar-color-\d{1,2}-bg\)$/.test(background)) node.style.setProperty("--mention-avatar-bg", background);
        if (/^var\(--avatar-color-\d{1,2}-fg\)$/.test(foreground)) node.style.setProperty("--mention-avatar-fg", foreground);
      }
    }
    for (const node of Array.from(doc.querySelectorAll("input"))) {
      if (node.type !== "checkbox") node.remove();
      else node.disabled = true;
    }
    return doc.body.innerHTML;
  }

  private isKaneraInternalHref(href: string): boolean {
    if (!href) return false;
    try {
      const url = new URL(href, window.location.origin);
      if (!this.isAllowedInternalOrigin(url.origin)) return false;
      // Human-readable card URLs are Kanera's canonical share links and need
      // the same rich resolution pass as legacy UUID-based card URLs.
      if (CARD_KEY_PATH_RE.test(url.pathname)) return true;
      if (CARD_PATH_RE.test(url.pathname)) return true;
      if (WORKSPACE_NOTES_PATH_RE.test(url.pathname)) {
        const noteId = url.searchParams.get("noteId");
        return Boolean(noteId && UUID_RE.test(noteId));
      }
      if (!BOARD_PATH_RE.test(url.pathname)) return false;
      const cardId = url.searchParams.get("cardId");
      const noteId = url.searchParams.get("noteId");
      if (cardId) return UUID_RE.test(cardId);
      if (noteId) return url.searchParams.get("view") === "notes" && UUID_RE.test(noteId);
      return true;
    } catch {
      return false;
    }
  }

  private isAllowedInternalOrigin(origin: string): boolean {
    if (origin === window.location.origin) return true;
    return this.isLoopbackOrigin(window.location.origin) && this.isLoopbackOrigin(origin);
  }

  private isLoopbackOrigin(origin: string): boolean {
    try {
      const hostname = new URL(origin).hostname;
      return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
    } catch {
      return false;
    }
  }

  private isSupportedGitHubHref(href: string): boolean {
    return GITHUB_URL_RE.test(href);
  }

  private isKaneraMediaHref(href: string): boolean {
    try {
      const url = new URL(href, window.location.origin);
      // Only our own media is an attachment. A link to another site that merely uses the same path
      // must stay an ordinary link, not a file chip that downloads or previews inside Kanera.
      const apiOrigin = new URL(environment.apiUrl, window.location.origin).origin;
      return (url.origin === apiOrigin || this.isAllowedInternalOrigin(url.origin)) && url.pathname.startsWith("/api/media/");
    } catch {
      return false;
    }
  }

  private attachmentFileNameForLink(anchor: HTMLAnchorElement): string | null {
    const label = anchor.textContent?.trim() ?? "";
    if (!label || label.includes("/") || label.includes("\\") || /^https?:\/\//i.test(label)) return null;
    return label;
  }

  private mediaMimeHint(href: string): string {
    try {
      const url = new URL(href, window.location.origin);
      const name = url.searchParams.get("fn") || url.pathname.split("/").pop() || "";
      const ext = name.split(".").pop()?.toLowerCase() ?? "";
      if (ext === "pdf") return "application/pdf";
      if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return `image/${ext === "jpg" ? "jpeg" : ext}`;
      if (["mp3", "wav", "ogg", "m4a"].includes(ext)) return "audio/*";
      if (["mp4", "mov", "webm"].includes(ext)) return "video/*";
      if (["zip", "gz", "rar", "7z", "tar", "tgz"].includes(ext)) return "application/zip";
      if (["csv", "xls", "xlsx", "ods"].includes(ext)) return "application/vnd.ms-excel";
      if (["ppt", "pptx", "odp", "key"].includes(ext)) return "application/vnd.ms-powerpoint";
      if (["doc", "docx", "odt", "rtf"].includes(ext)) return "application/msword";
      if (["md", "markdown"].includes(ext)) return "text/markdown";
      if (ext === "txt") return "text/plain";
      if (ext === "html" || ext === "htm") return "text/html";
      if (ext === "json") return "application/json";
      return "";
    } catch {
      return "";
    }
  }

  private githubLabel(link: ResolvedGitHubLink): string {
    if (link.kind === "pull") return $localize`:GitHub pull request link label:PR #${link.number}:number:: ${link.title}:title:`;
    if (link.kind === "issue") return $localize`:GitHub issue link label:Issue #${link.number}:number:: ${link.title}:title:`;
    if (link.kind === "release") return `${link.tagName}: ${link.title}`;
    if (link.kind === "commit") return `${link.shortSha}: ${link.title}`;
    return link.title;
  }

  private internalLinkTitle(link: ResolvedInternalLink): string {
    if (link.kind === "card") return `${link.title} (${link.boardName} - ${link.listName})`;
    if (link.kind === "note") return link.boardName ? `${link.title} (${link.boardName})` : link.title;
    return link.title;
  }

  private internalLinkHint(link: ResolvedInternalLink): string {
    if (link.kind === "card") return `${link.boardName} - ${link.listName}`;
    if (link.kind === "note") return link.boardName ?? (link.scope === "personal" ? $localize`:Link chip hint:Private note` : $localize`:Link chip hint:Team note`);
    return $localize`:Link chip hint - the link points to a board:Board`;
  }

  private githubHint(link: ResolvedGitHubLink): string {
    if (link.kind === "pull" || link.kind === "issue" || link.kind === "release") return `${link.fullName} · ${githubStateLabel(link.state)}`;
    if (link.kind === "commit") return link.fullName;
    return link.description || (link.private ? $localize`:GitHub link hint:Private repository` : $localize`:GitHub link hint:Repository`);
  }

  private githubTitle(link: ResolvedGitHubLink): string {
    if (link.kind === "repo") return link.description ? `${link.title} - ${link.description}` : link.title;
    if (link.kind === "pull") return $localize`:Tooltip for a GitHub pull request link; repo is owner/name:${link.fullName}:repo: PR #${link.number}:number:: ${link.title}:title:`;
    if (link.kind === "issue") return $localize`:Tooltip for a GitHub issue link; repo is owner/name:${link.fullName}:repo: Issue #${link.number}:number:: ${link.title}:title:`;
    if (link.kind === "release") return `${link.fullName} ${link.tagName}: ${link.title}`;
    return `${link.fullName}@${link.shortSha}: ${link.title}`;
  }

  private githubStatsHtml(link: ResolvedGitHubLink): string {
    if (link.kind === "repo" || link.kind === "issue" || link.kind === "release") return "";
    const changedFiles = link.changedFiles;
    const additions = link.additions;
    const deletions = link.deletions;
    if (changedFiles === null && additions === null && deletions === null) return "";
    return `
      <span class="github-link-card-stats">
        <span class="github-link-card-stat-label">${this.escapeHtml($localize`:GitHub pull request stat label:Changed files`)}</span>
        <span class="github-link-card-stat-value">${changedFiles === null ? "-" : this.escapeHtml(String(changedFiles))}</span>
        <span class="github-link-card-stat-label">${this.escapeHtml($localize`:GitHub pull request stat label; added and removed line counts follow:Line changes`)}</span>
        <span class="github-link-card-stat-value">
          <span class="github-link-additions">+${additions === null ? "0" : this.escapeHtml(String(additions))}</span>
          <span class="github-link-deletions">-${deletions === null ? "0" : this.escapeHtml(String(deletions))}</span>
        </span>
      </span>
    `;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  private escapeAttr(value: string): string {
    return this.escapeHtml(value).replace(/"/g, "&quot;");
  }
}
