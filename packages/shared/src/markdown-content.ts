/**
 * Whitespace, plus the characters that render as nothing but survive `trim()`: zero-width
 * space/joiners and the word joiner. `\s` already covers the non-breaking and ideographic spaces.
 */
const INVISIBLE_CHARS = "\\s\u200b-\u200d\u2060\ufeff";

const EMPTY_TASK_ITEM_RE = /^[ \t]{0,3}[-+*][ \t]+\[[ xX]\][ \t\u200b-\u200d\u2060\ufeff]*$/;
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Removes task-list rows that have no visible label.
 *
 * GFM only recognises a checkbox marker when text follows it. An empty Tiptap task therefore falls
 * back to an ordinary list item whose visible text is `[ ]`. Keep fenced code untouched: an empty
 * marker there is an example, not editor structure.
 */
export function stripEmptyTaskItems(markdown: string): string {
  let fence: { marker: "`" | "~"; length: number } | null = null;
  const parts = markdown.split(/(\r\n|\r|\n)/);
  const output: string[] = [];

  for (let index = 0; index < parts.length; index += 2) {
    const line = parts[index] ?? "";
    const lineEnding = parts[index + 1] ?? "";
    const fenceMatch = FENCE_RE.exec(line);

    if (fenceMatch) {
      const run = fenceMatch[1]!;
      const rest = fenceMatch[2]!;
      if (!fence) {
        fence = { marker: run.startsWith("`") ? "`" : "~", length: run.length };
      } else if (run.startsWith(fence.marker) && run.length >= fence.length && rest.trim() === "") {
        fence = null;
      }
    }

    if (!fence && !fenceMatch && EMPTY_TASK_ITEM_RE.test(line)) continue;
    output.push(line, lineEnding);
  }

  return output.join("");
}

/**
 * Everything the rich-text editor can emit for a document the user perceives as empty.
 *
 * The description editor serialises through tiptap-markdown, so "nothing" is rarely the empty
 * string: a hard break becomes a trailing backslash, a paragraph break becomes newlines, and
 * pasted content leaves entity-encoded spaces behind. Matching only `trim()` therefore reports
 * content for a document that draws nothing on screen.
 */
const BLANK_MARKDOWN_RE = new RegExp(
  [
    "<br\\s*/?>", // HTML break, from pasted content
    "&nbsp;",
    "&#(?:32|160);",
    "&#x0*(?:20|a0);",
    "\\\\(?=\\r?\\n|$)", // tiptap-markdown serialises a hard break as a line-ending backslash
    `[${INVISIBLE_CHARS}]`,
  ].join("|"),
  "gi",
);

/**
 * Whether markdown holds anything a reader would see.
 *
 * Used wherever "did the user actually write something" gates behaviour — offering an unsaved
 * draft, persisting one, or posting a comment. A document of only blank lines is not work worth
 * recovering, and offering to restore it makes the draft banner feel broken.
 */
export function hasMarkdownContent(markdown: string | null | undefined): boolean {
  if (!markdown) return false;
  return stripEmptyTaskItems(markdown).replace(BLANK_MARKDOWN_RE, "") !== "";
}

/**
 * Replaces the editor's invisible markers (`&nbsp;` paragraphs, hard-break backslashes, `<br>`) with
 * plain spaces, for one-line plain-text excerpts such as email and chat previews. Without it the
 * marker text itself shows up, as in "great to hear! &nbsp;".
 */
export function blankMarkdownAsSpaces(markdown: string): string {
  return markdown.replace(BLANK_MARKDOWN_RE, " ");
}

function isBlankMarkdownLine(line: string): boolean {
  return line.replace(BLANK_MARKDOWN_RE, "") === "";
}

/**
 * Trims the blank space a reader would see around and inside a comment.
 *
 * The editor saves an empty paragraph as `&nbsp;` and a Shift+Enter as a line-ending backslash, so
 * pressing Enter after the last word leaves a visible empty paragraph that `trim()` cannot remove.
 * In a short comment or a notification quote that blank block is most of the height.
 *
 * - Blank lines before the first and after the last visible line are dropped.
 * - Inside, a run of blank lines keeps one visible blank (the first `&nbsp;` paragraph or hard break)
 *   and one plain separator, so deliberate spacing survives without stacking up.
 * - Fenced code is left untouched: whitespace there is content.
 *
 * Returns "" when nothing visible remains, so callers can reject a comment that only looked filled.
 */
export function trimBlankMarkdown(markdown: string): string {
  const lines = markdown.split(/\r\n|\r|\n/);
  let fence: { marker: "`" | "~"; length: number } | null = null;
  const blank = lines.map((line) => {
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const run = fenceMatch[1]!;
      if (!fence) {
        fence = { marker: run.startsWith("`") ? "`" : "~", length: run.length };
      } else if (run.startsWith(fence.marker) && run.length >= fence.length && fenceMatch[2]!.trim() === "") {
        fence = null;
      }
      return false;
    }
    return !fence && isBlankMarkdownLine(line);
  });

  const first = blank.indexOf(false);
  if (first === -1) return "";
  const last = blank.lastIndexOf(false);

  const output: string[] = [];
  let keptVisibleBlank = false;
  let keptSeparator = false;
  for (let index = first; index <= last; index++) {
    const line = lines[index]!;
    if (!blank[index]) {
      output.push(line);
      keptVisibleBlank = false;
      keptSeparator = false;
      continue;
    }
    // An empty line is Markdown's block separator; `&nbsp;` or a lone backslash draws an empty row.
    if (line.trim() === "") {
      if (keptSeparator) continue;
      keptSeparator = true;
    } else {
      if (keptVisibleBlank) continue;
      keptVisibleBlank = true;
      // The separator before this blank row belongs to it; the one after it needs its own slot.
      keptSeparator = false;
    }
    output.push(line);
  }

  return output.join("\n").trimEnd();
}
