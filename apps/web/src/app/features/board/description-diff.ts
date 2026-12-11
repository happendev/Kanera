import { marked } from "marked";
import { stripEmptyTaskItems } from "@kanera/shared/markdown-content";

/**
 * A run of the description shown in the change view. Each run is Markdown that the normal
 * description viewer draws, so readers see headings, lists, links and diagrams rather than
 * Markdown source.
 * - context: unchanged text kept next to a change for orientation.
 * - collapsed: a longer unchanged run, hidden until the reader asks for it.
 * - added / removed: whole paragraphs, list items, tables, etc. that appeared or disappeared.
 * - changed: edited blocks. `markdown` is the new version and `from` the old one; the viewer
 *   marks the inserted and deleted words inside the rendered text. `formatting` is true when the
 *   words, links, images and checkboxes are identical, so only styling (bold, heading level…)
 *   changed and there are no word marks to show.
 */
export type DescriptionDiffSegment =
  | { kind: "context" | "collapsed" | "added" | "removed"; markdown: string }
  | { kind: "changed"; markdown: string; from: string; formatting: boolean };

export interface DescriptionDiff {
  segments: DescriptionDiffSegment[];
  hasChanges: boolean;
}

interface Block {
  markdown: string;
  // Rendered HTML of the block. Two blocks are "the same" when they render the same, so
  // `**x**` → `__x__` or reflowed whitespace is not reported as a change.
  key: string;
  type: string;
  // Consecutive items of one list are rejoined with a single newline so they stay one list.
  list: number | null;
}

interface Side {
  blocks: Block[];
  // Reference-link definitions render nothing themselves, but every run drawn on its own needs
  // them so `[label][ref]` links still resolve.
  defs: string;
}

type BlockOp =
  | { type: "equal"; block: Block }
  | { type: "removed"; block: Block }
  | { type: "added"; block: Block };

// Unchanged blocks kept visible on each side of a change.
const CONTEXT = 1;
// Code (including Mermaid diagrams), rules and raw HTML read better as old-then-new than with
// word marks threaded through them.
const UNPAIRABLE = new Set(["code", "hr", "html"]);
// Share of words two blocks need in common before an edit is shown inline rather than as a
// removed block followed by an added one.
const PAIR_SIMILARITY = 0.5;

export function descriptionDiff(fromValue: unknown, toValue: unknown): DescriptionDiff {
  const from = splitBlocks(fromValue);
  const to = splitBlocks(toValue);
  const ops = blockDiff(from.blocks, to.blocks);
  const hasChanges = ops.some((op) => op.type !== "equal");
  return { segments: hasChanges ? buildSegments(ops, from.defs, to.defs) : [], hasChanges };
}

/** Feed rows only need to know whether their View changes button belongs there. Uses the same
 * block comparison as the modal without building the segments. */
export function hasDescriptionChanges(fromValue: unknown, toValue: unknown): boolean {
  const from = splitBlocks(fromValue).blocks;
  const to = splitBlocks(toValue).blocks;
  return from.length !== to.length || from.some((block, index) => block.key !== to[index]!.key);
}

export function hasDescriptionDiffPayload(payload: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(payload, "fromValue")
    && Object.prototype.hasOwnProperty.call(payload, "toValue");
}

type MarkdownToken = {
  type: string;
  raw: string;
  ordered?: boolean;
  start?: number | "";
  items?: MarkdownToken[];
};

function splitBlocks(value: unknown): Side {
  if (typeof value !== "string") return { blocks: [], defs: "" };
  const markdown = stripEmptyTaskItems(value).replace(/\r\n?/g, "\n");
  const tokens = marked.lexer(markdown, { gfm: true, breaks: true }) as unknown as MarkdownToken[];
  const defs = tokens.filter((token) => token.type === "def").map((token) => token.raw.trim()).join("\n");
  const blocks: Block[] = [];
  let listId = 0;
  for (const token of tokens) {
    if (token.type === "space" || token.type === "def") continue;
    if (token.type === "list") {
      listId += 1;
      // List items are compared one by one so ticking a box or adding an item marks that item,
      // not the whole list.
      const start = typeof token.start === "number" ? token.start : 1;
      for (const [index, item] of (token.items ?? []).entries()) {
        const raw = item.raw.replace(/\s+$/, "");
        // An item drawn apart from its list would restart at 1, so it carries its real number.
        // The key uses a fixed number so inserting an item doesn't mark every later one.
        const numbered = token.ordered ? raw.replace(/^(\s*)\d+([.)])/, `$1${start + index}$2`) : raw;
        const keyed = token.ordered ? raw.replace(/^(\s*)\d+([.)])/, "$11$2") : raw;
        blocks.push({ markdown: numbered, key: renderKey(keyed, defs), type: "list_item", list: listId });
      }
      continue;
    }
    const raw = token.raw.trim();
    if (!raw) continue;
    // The viewer's sanitiser drops unknown tags, which would leave a changed raw-HTML block
    // looking empty. Showing its source keeps the change auditable.
    const markdown = token.type === "html" ? `\`\`\`\n${raw}\n\`\`\`` : raw;
    blocks.push({ markdown, key: renderKey(raw, defs), type: token.type, list: null });
  }
  return { blocks, defs };
}

function renderKey(markdown: string, defs: string): string {
  const html = marked.parse(defs ? `${markdown}\n\n${defs}` : markdown, { async: false, gfm: true, breaks: true }) as string;
  return html.replace(/\s+/g, " ").trim();
}

function blockDiff(from: Block[], to: Block[]): BlockOp[] {
  const matches = commonPairs(from.map((block) => block.key), to.map((block) => block.key));
  const ops: BlockOp[] = [];
  let i = 0;
  let j = 0;
  for (const [mi, mj] of [...matches, [from.length, to.length]]) {
    while (i < mi!) ops.push({ type: "removed", block: from[i++]! });
    while (j < mj!) ops.push({ type: "added", block: to[j++]! });
    if (i < from.length) {
      ops.push({ type: "equal", block: to[j]! });
      i += 1;
      j += 1;
    }
  }
  return ops;
}

type Piece =
  | { kind: "context" | "collapsed" | "added" | "removed"; blocks: Block[] }
  | { kind: "changed"; blocks: Block[]; from: Block[] };

function buildSegments(ops: BlockOp[], fromDefs: string, toDefs: string): DescriptionDiffSegment[] {
  const pieces: Piece[] = [];
  const push = (kind: Piece["kind"], block: Block, from?: Block) => {
    const last = pieces[pieces.length - 1];
    if (last && last.kind === kind) {
      last.blocks.push(block);
      if (last.kind === "changed") last.from.push(from!);
    } else if (kind === "changed") {
      pieces.push({ kind, blocks: [block], from: [from!] });
    } else {
      pieces.push({ kind, blocks: [block] });
    }
  };

  let i = 0;
  let seenChange = false;
  while (i < ops.length) {
    if (ops[i]!.type === "equal") {
      const start = i;
      while (i < ops.length && ops[i]!.type === "equal") i += 1;
      const run = ops.slice(start, i).map((op) => op.block);
      const lead = seenChange ? CONTEXT : 0;
      const trail = i < ops.length ? CONTEXT : 0;
      // Hiding a single block behind a button costs more than showing it.
      if (run.length <= lead + trail + 1) {
        for (const block of run) push("context", block);
      } else {
        for (const block of run.slice(0, lead)) push("context", block);
        for (const block of run.slice(lead, run.length - trail)) push("collapsed", block);
        for (const block of run.slice(run.length - trail)) push("context", block);
      }
      continue;
    }

    const removed: Block[] = [];
    const added: Block[] = [];
    while (i < ops.length && ops[i]!.type !== "equal") {
      const op = ops[i]!;
      (op.type === "removed" ? removed : added).push(op.block);
      i += 1;
    }
    seenChange = true;

    // Pair each removed block with the next similar added block, in order, so an edited
    // paragraph shows once with its word changes. Added blocks skipped over are new.
    let next = 0;
    for (const old of removed) {
      const match = added.findIndex((block, index) => index >= next && pairable(old, block));
      if (match < 0) {
        push("removed", old);
        continue;
      }
      for (const block of added.slice(next, match)) push("added", block);
      push("changed", added[match]!, old);
      next = match + 1;
    }
    for (const block of added.slice(next)) push("added", block);
  }

  return pieces.map((piece): DescriptionDiffSegment => {
    const defs = piece.kind === "removed" ? fromDefs : toDefs;
    const markdown = joinBlocks(piece.blocks, defs);
    if (piece.kind !== "changed") return { kind: piece.kind, markdown };
    const from = joinBlocks(piece.from, fromDefs);
    return { kind: "changed", markdown, from, formatting: !hasInlineChanges(renderPlain(from), renderPlain(markdown)) };
  });
}

function pairable(from: Block, to: Block): boolean {
  if (from.type !== to.type || UNPAIRABLE.has(from.type)) return false;
  return wordSimilarity(from.markdown, to.markdown) >= PAIR_SIMILARITY;
}

// Dice coefficient over word multisets: cheap, order-free, good enough to tell "edited" from
// "replaced".
function wordSimilarity(a: string, b: string): number {
  const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const left = words(a);
  const right = words(b);
  if (!left.length && !right.length) return 1;
  const counts = new Map<string, number>();
  for (const word of left) counts.set(word, (counts.get(word) ?? 0) + 1);
  let common = 0;
  for (const word of right) {
    const count = counts.get(word) ?? 0;
    if (count > 0) {
      common += 1;
      counts.set(word, count - 1);
    }
  }
  return (2 * common) / (left.length + right.length);
}

function joinBlocks(blocks: Block[], defs: string): string {
  let markdown = "";
  blocks.forEach((block, index) => {
    if (index > 0) markdown += block.list !== null && block.list === blocks[index - 1]!.list ? "\n" : "\n\n";
    markdown += block.markdown;
  });
  return defs ? `${markdown}\n\n${defs}` : markdown;
}

function renderPlain(markdown: string): string {
  return marked.parse(markdown, { async: false, gfm: true, breaks: true }) as string;
}

// ---------------------------------------------------------------------------------------------
// Inline word marks inside rendered HTML.
//
// The viewer renders both versions of an edited block through its normal pipeline and then calls
// markInlineChanges. Marks are placed on the rendered DOM's text nodes, never in the Markdown, so
// they cannot break link, emphasis or list syntax. The result keeps the new version's structure:
// inserted words are wrapped in <ins>, deleted words are added back as <del> text where they used
// to be, and a changed link target, image or checkbox gets a highlight ring.
// ---------------------------------------------------------------------------------------------

const MARK_INSERTED = "k-diff-ins";
const MARK_DELETED = "k-diff-del";
const MARK_CHANGED = "k-diff-changed";

type InlineToken =
  | { kind: "text"; key: string; node: Text; start: number; end: number }
  | { kind: "atom"; key: string; element: Element };

/** True when the two rendered versions differ in words, links, images or checkboxes. */
function hasInlineChanges(fromHtml: string, toHtml: string): boolean {
  const from = inlineTokens(fromHtml);
  const to = inlineTokens(toHtml);
  if (!from || !to) return fromHtml !== toHtml;
  const matched = commonPairs(from.tokens.map((token) => token.key), to.tokens.map((token) => token.key));
  const visible = (token: InlineToken) => token.kind === "atom" || token.key.trim().length > 0;
  return from.tokens.filter(visible).length !== matched.filter(([i]) => visible(from.tokens[i]!)).length
    || to.tokens.filter(visible).length !== matched.filter(([, j]) => visible(to.tokens[j]!)).length;
}

export function markInlineChanges(fromHtml: string, toHtml: string): string {
  const from = inlineTokens(fromHtml);
  const to = inlineTokens(toHtml);
  if (!from || !to) return toHtml;
  const doc = to.doc;
  const matches = alignTokens(from.tokens, to.tokens);
  const matchedTo = new Set(matches.map(([, j]) => j));

  // Per text node: inserted character ranges and deleted text to put back at an offset.
  const edits = new Map<Text, { inserted: [number, number][]; deleted: { at: number; content: Node }[] }>();
  const editsFor = (node: Text) => {
    let entry = edits.get(node);
    if (!entry) edits.set(node, entry = { inserted: [], deleted: [] });
    return entry;
  };

  // Deleted runs: each gap between two matches holds old tokens to put back before the next
  // surviving (or inserted) new token, or after the last new token at the end.
  let fromIndex = 0;
  let toIndex = 0;
  for (const [mi, mj] of [...matches, [from.tokens.length, to.tokens.length]]) {
    const deleted = from.tokens.slice(fromIndex, mi!);
    const content = deletedContent(doc, deleted);
    if (content) placeDeleted(content, to.tokens, toIndex, editsFor);
    fromIndex = mi! + 1;
    toIndex = mj! + 1;
  }

  // Inserted runs, trimmed of edge whitespace and merged within one text node.
  let run: Extract<InlineToken, { kind: "text" }>[] = [];
  const flush = () => {
    const words = run.filter((token) => token.key.trim());
    if (words.length) editsFor(words[0]!.node).inserted.push([words[0]!.start, words[words.length - 1]!.end]);
    run = [];
  };
  to.tokens.forEach((token, index) => {
    const inserted = !matchedTo.has(index);
    if (token.kind === "atom") {
      flush();
      if (inserted) token.element.classList.add(MARK_CHANGED);
      return;
    }
    if (!inserted || (run.length && run[0]!.node !== token.node)) flush();
    if (inserted) run.push(token);
  });
  flush();

  for (const [node, edit] of edits) applyEdits(doc, node, edit.inserted, edit.deleted);
  return doc.body.innerHTML;
}

/**
 * Matches the two token lists, then lets go of any space shared by two neighbouring edits. Kept,
 * that space splits "a duplicate" → "the same" into two choppy word swaps; dropped, the edit reads
 * as one phrase.
 */
function alignTokens(from: InlineToken[], to: InlineToken[]): [number, number][] {
  const matches = commonPairs(from.map((token) => token.key), to.map((token) => token.key));
  return matches.filter(([i, j], k) => {
    if (from[i]!.key !== " ") return true;
    const previous = matches[k - 1];
    const next = matches[k + 1];
    const changedBefore = previous ? previous[0] !== i - 1 || previous[1] !== j - 1 : i > 0 || j > 0;
    const changedAfter = next ? next[0] !== i + 1 || next[1] !== j + 1 : i < from.length - 1 || j < to.length - 1;
    return !(changedBefore && changedAfter);
  });
}

function deletedContent(doc: Document, tokens: InlineToken[]): Node | null {
  const raw = tokens.map((token) => token.kind === "text" ? token.key : "").join("");
  const text = raw.trim();
  const images = tokens.filter((token): token is Extract<InlineToken, { kind: "atom" }> => token.kind === "atom" && token.element.tagName === "IMG");
  if (!text && !images.length) return null;
  const del = doc.createElement("del");
  del.className = MARK_DELETED;
  for (const image of images) del.append(doc.importNode(image.element, false));
  if (text) del.append(doc.createTextNode(text));
  // The deleted words' own surrounding spaces stay outside the mark, so a deletion never glues
  // itself to the word before it. HTML collapses any doubled space this leaves.
  const fragment = doc.createDocumentFragment();
  if (/^\s/.test(raw)) fragment.append(doc.createTextNode(" "));
  fragment.append(del);
  if (text && /\s$/.test(raw)) fragment.append(doc.createTextNode(" "));
  return fragment;
}

function placeDeleted(
  content: Node,
  tokens: InlineToken[],
  index: number,
  editsFor: (node: Text) => { deleted: { at: number; content: Node }[] },
): void {
  const next = tokens[index];
  if (next?.kind === "text") {
    editsFor(next.node).deleted.push({ at: next.start, content });
  } else if (next) {
    next.element.before(content);
  } else {
    const last = tokens[tokens.length - 1];
    if (last?.kind === "text") editsFor(last.node).deleted.push({ at: last.end, content });
    else if (last) last.element.after(content);
  }
}

function applyEdits(doc: Document, node: Text, inserted: [number, number][], deleted: { at: number; content: Node }[]): void {
  const text = node.data;
  const cuts = [...new Set([0, text.length, ...inserted.flat(), ...deleted.map((entry) => entry.at)])].sort((a, b) => a - b);
  const fragment = doc.createDocumentFragment();
  for (let k = 0; k < cuts.length; k += 1) {
    const at = cuts[k]!;
    for (const entry of deleted) if (entry.at === at) fragment.append(entry.content);
    const end = cuts[k + 1];
    if (end === undefined || end === at) continue;
    const piece = text.slice(at, end);
    if (inserted.some(([start, stop]) => at >= start && end <= stop)) {
      const ins = doc.createElement("ins");
      ins.className = MARK_INSERTED;
      ins.textContent = piece;
      fragment.append(ins);
    } else {
      fragment.append(doc.createTextNode(piece));
    }
  }
  node.replaceWith(fragment);
}

function inlineTokens(html: string): { doc: Document; tokens: InlineToken[] } | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tokens: InlineToken[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const text = node as Text;
      // Words and punctuation are separate tokens, so "idempotent." → "idempotent," marks only
      // the full stop rather than the whole word.
      for (const match of text.data.matchAll(/\s+|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu)) {
        // Whitespace compares as one space: the HTML's own line breaks between tags are noise.
        const key = /^\s/.test(match[0]) ? " " : match[0];
        tokens.push({ kind: "text", key, node: text, start: match.index!, end: match.index! + match[0].length });
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    // Atoms carry what the words don't show: where a link or mention points, which image is
    // shown and whether a task is ticked. The \u0000 prefix keeps them from matching text.
    const atom = atomKey(element);
    if (atom) tokens.push({ kind: "atom", key: `\u0000${atom}`, element });
    node.childNodes.forEach(walk);
  };
  doc.body.childNodes.forEach(walk);
  return { doc, tokens };
}

function atomKey(element: Element): string | null {
  switch (element.tagName) {
    case "A":
      return `a:${element.getAttribute("href") ?? ""}`;
    case "IMG":
      return `img:${element.getAttribute("src") ?? ""}`;
    case "INPUT":
      return element.getAttribute("type") === "checkbox" ? `task:${element.hasAttribute("checked")}` : null;
    default: {
      const userId = element.getAttribute("data-user-id");
      return userId ? `user:${userId}` : null;
    }
  }
}

/**
 * Exact LCS backtracking with linear working memory. The previous full number[][] table grew
 * quadratically even for a one-word edit. A rolling row carries the column where the canonical
 * backtrack crosses the middle row, then each half reconstructs its own matches. Propagating that
 * crossing (rather than arbitrarily choosing among equal Hirschberg scores) preserves the old
 * left-on-ties alignment, including repeated words and whitespace.
 *
 * Equal suffixes are always consumed first by the old bottom-right backtrack, so trimming them
 * is exact and makes the common small-edit case proportional to the changed prefix. A prefix
 * cannot be trimmed the same way: repeated tokens can align with a later occurrence.
 */
function commonPairs(a: readonly string[], b: readonly string[]): [number, number][] {
  const result: [number, number][] = [];
  const visit = (aStart: number, aEnd: number, bStart: number, bEnd: number): void => {
    const originalEnd = aEnd;
    while (aEnd > aStart && bEnd > bStart && a[aEnd - 1] === b[bEnd - 1]) {
      aEnd -= 1;
      bEnd -= 1;
    }
    if (aEnd > aStart && bEnd > bStart) {
      if (aEnd - aStart === 1) {
        for (let j = bEnd - 1; j >= bStart; j -= 1) {
          if (a[aStart] === b[j]) { result.push([aStart, j]); break; }
        }
      } else {
        const middle = aStart + Math.floor((aEnd - aStart) / 2);
        const split = crossingColumn(a, b, aStart, aEnd, bStart, bEnd, middle);
        visit(aStart, middle, bStart, split);
        visit(middle, aEnd, split, bEnd);
      }
    }
    while (aEnd < originalEnd) result.push([aEnd++, bEnd++]);
  };
  visit(0, a.length, 0, b.length);
  return result;
}

function crossingColumn(
  a: readonly string[], b: readonly string[],
  aStart: number, aEnd: number, bStart: number, bEnd: number, middle: number,
): number {
  const width = bEnd - bStart;
  const scores = new Uint32Array(width + 1);
  const crossings = Uint32Array.from({ length: width + 1 }, (_, index) => index);
  for (let i = aStart; i < aEnd; i += 1) {
    let diagonal = 0;
    let diagonalCrossing = 0;
    for (let j = 1; j <= width; j += 1) {
      const above = scores[j]!;
      const aboveCrossing = crossings[j]!;
      let crossing: number;
      if (a[i] === b[bStart + j - 1]) {
        scores[j] = diagonal + 1;
        crossing = diagonalCrossing;
      } else if (scores[j - 1]! >= above) {
        scores[j] = scores[j - 1]!;
        crossing = crossings[j - 1]!;
      } else {
        crossing = aboveCrossing;
      }
      if (i >= middle) crossings[j] = crossing;
      diagonal = above;
      diagonalCrossing = aboveCrossing;
    }
  }
  return bStart + crossings[width]!;
}
