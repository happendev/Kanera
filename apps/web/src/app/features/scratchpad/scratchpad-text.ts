/**
 * Plain-text views of a scratchpad page's Markdown, for the two places that need words rather than
 * a document: the page's automatic name, and the page list's search.
 *
 * Deliberately a light line-by-line strip, not a Markdown parser. Both consumers only need something a
 * person recognises as "what I wrote"; an exact rendering would cost a parser in the hot path of every
 * keystroke for no visible gain.
 */

/** Long enough to tell pages apart in the list, short enough to stay one line in the header. */
const AUTO_TITLE_MAX = 80;

/** Images and embedded uploads carry no words worth naming a page after. */
const IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g;
const LINK_RE = /\[([^\]]*)\]\([^)]*\)/g;
/** Heading, quote, task, bullet and numbered-list markers, in any nesting. */
const LINE_PREFIX_RE = /^\s*(?:#{1,6}\s+|>\s*)*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/;
const INLINE_MARK_RE = /(\*\*|__|~~|`)/g;
const FENCE_RE = /^\s*(```|~~~)/;
const TABLE_RULE_RE = /^\s*\|?\s*:?-{2,}/;

function plainLine(line: string): string {
  return line
    .replace(IMAGE_RE, "")
    .replace(LINK_RE, "$1")
    .replace(LINE_PREFIX_RE, "")
    .replace(INLINE_MARK_RE, "")
    // Single-character emphasis only at word edges, so snake_case and 2*3 survive.
    .replace(/(^|\s)[*_](\S)/g, "$1$2")
    .replace(/(\S)[*_](?=\s|$)/g, "$1")
    .replace(/\\(.)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every line that carries words, stripped of Markdown syntax. Code fences and table rules are skipped. */
export function scratchpadPlainLines(markdown: string): string[] {
  const lines: string[] = [];
  for (const raw of markdown.split(/\r?\n/)) {
    if (FENCE_RE.test(raw) || TABLE_RULE_RE.test(raw)) continue;
    const line = plainLine(raw.replace(/\|/g, " "));
    if (line) lines.push(line);
  }
  return lines;
}

/**
 * The name a page gets from its own first line, the way a paper notepad is known by what is written at
 * the top. Empty when the page has no words yet (blank, or only an image).
 */
export function autoTitleFromMarkdown(markdown: string): string {
  const first = scratchpadPlainLines(markdown)[0] ?? "";
  if (first.length <= AUTO_TITLE_MAX) return first;
  // Cut at a word boundary when one is reasonably close, so the name does not end mid-word.
  const cut = first.slice(0, AUTO_TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > AUTO_TITLE_MAX * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * The first line of `markdown` containing every token of `query`, for showing *why* a page matched a
 * search that its name does not explain. Null when no single line holds them all.
 */
export function scratchpadMatchLine(markdown: string, tokens: string[]): string | null {
  if (tokens.length === 0) return null;
  for (const line of scratchpadPlainLines(markdown)) {
    const lower = line.toLocaleLowerCase();
    if (tokens.every((token) => lower.includes(token))) return line;
  }
  return null;
}
