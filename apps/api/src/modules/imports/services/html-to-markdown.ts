/**
 * A small HTML to Markdown converter for rich text from imported services (Azure DevOps work item
 * descriptions and comments). It covers what those editors emit: paragraphs and divs, line breaks,
 * emphasis, links, images, headings, lists, code and simple tables. Anything else is reduced to its
 * text, so nothing is lost even when the formatting is.
 */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith("#")) {
      const code = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

interface Node {
  tag: string;
  attrs: Record<string, string>;
  children: Array<Node | string>;
}

const VOID_TAGS = new Set(["br", "img", "hr", "input", "meta", "link", "col", "wbr"]);
const DROP_TAGS = new Set(["script", "style", "head", "title", "noscript"]);

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of raw.matchAll(/([a-z_:][-a-z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gi)) {
    attrs[match[1]!.toLowerCase()] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

function parse(html: string): Node {
  const root: Node = { tag: "#root", attrs: {}, children: [] };
  const stack: Node[] = [root];
  const tokens = /<!--[\s\S]*?-->|<\/?([a-z][a-z0-9]*)([^>]*)>|[^<]+|</gi;
  for (const match of html.matchAll(tokens)) {
    const token = match[0];
    const parent = stack[stack.length - 1]!;
    if (token.startsWith("<!--")) continue;
    if (!match[1]) {
      parent.children.push(decodeHtmlEntities(token));
      continue;
    }
    const tag = match[1].toLowerCase();
    if (token.startsWith("</")) {
      const index = stack.map((node) => node.tag).lastIndexOf(tag);
      if (index > 0) stack.length = index;
      continue;
    }
    const node: Node = { tag, attrs: parseAttributes(match[2] ?? ""), children: [] };
    parent.children.push(node);
    if (!VOID_TAGS.has(tag) && !token.endsWith("/>")) stack.push(node);
  }
  return root;
}

function escapeText(text: string): string {
  return text.replace(/([\\`*_[\]])/g, "\\$1");
}

function inline(nodes: Array<Node | string>, inPre = false): string {
  return nodes.map((node) => {
    if (typeof node === "string") return inPre ? node : escapeText(node.replace(/\s+/g, " "));
    if (DROP_TAGS.has(node.tag)) return "";
    const content = inline(node.children, inPre || node.tag === "pre");
    switch (node.tag) {
      case "br": return "  \n";
      case "strong":
      case "b": return content.trim() ? `**${content.trim()}**` : content;
      case "em":
      case "i": return content.trim() ? `*${content.trim()}*` : content;
      case "s":
      case "strike":
      case "del": return content.trim() ? `~~${content.trim()}~~` : content;
      case "code": return inPre ? content : `\`${content.replace(/`/g, "'")}\``;
      case "a": {
        const href = node.attrs.href ?? "";
        if (!/^(https?:|mailto:)/i.test(href)) return content;
        const text = content.trim() || href;
        return text === href ? `<${href}>` : `[${text}](${href})`;
      }
      case "img": {
        const src = node.attrs.src ?? "";
        if (!/^https?:/i.test(src)) return node.attrs.alt ? escapeText(node.attrs.alt) : "";
        return `![${escapeText(node.attrs.alt ?? "")}](${src})`;
      }
      default:
        return isBlock(node.tag) ? `\n${block([node])}\n` : content;
    }
  }).join("");
}

const BLOCK_TAGS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "pre", "blockquote", "table", "hr", "section", "article", "header", "footer"]);

function isBlock(tag: string): boolean {
  return BLOCK_TAGS.has(tag);
}

function listBlock(node: Node, depth: number): string {
  const ordered = node.tag === "ol";
  let index = Number(node.attrs.start) || 1;
  const lines: string[] = [];
  for (const child of node.children) {
    if (typeof child === "string") {
      if (child.trim()) lines.push(`${"  ".repeat(depth)}- ${escapeText(child.trim())}`);
      continue;
    }
    if (child.tag !== "li") {
      if (child.tag === "ul" || child.tag === "ol") lines.push(listBlock(child, depth + 1));
      continue;
    }
    const nested = child.children.filter((item): item is Node => typeof item !== "string" && (item.tag === "ul" || item.tag === "ol"));
    const own = child.children.filter((item) => typeof item === "string" || (item.tag !== "ul" && item.tag !== "ol"));
    const text = block(own).replace(/\n+/g, " ").trim();
    const marker = ordered ? `${index++}.` : "-";
    lines.push(`${"  ".repeat(depth)}${marker} ${text}`);
    for (const list of nested) lines.push(listBlock(list, depth + 1));
  }
  return lines.join("\n");
}

function tableBlock(node: Node): string {
  const rows: string[][] = [];
  const collect = (current: Node) => {
    for (const child of current.children) {
      if (typeof child === "string") continue;
      if (child.tag === "tr") {
        rows.push(child.children
          .filter((cell): cell is Node => typeof cell !== "string" && (cell.tag === "td" || cell.tag === "th"))
          .map((cell) => block(cell.children).replace(/\n+/g, " ").replace(/\|/g, "\\|").trim()));
      } else {
        collect(child);
      }
    }
  };
  collect(node);
  if (!rows.length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const padded = rows.map((row) => [...row, ...Array.from({ length: width - row.length }, () => "")]);
  const line = (row: string[]) => `| ${row.join(" | ")} |`;
  return [line(padded[0]!), line(Array.from({ length: width }, () => "---")), ...padded.slice(1).map(line)].join("\n");
}

function block(nodes: Array<Node | string>): string {
  const parts: string[] = [];
  let run: Array<Node | string> = [];
  const flush = () => {
    const text = inline(run).replace(/[ \t]+\n/g, (match) => (match.endsWith("  \n") ? "  \n" : "\n")).trim();
    if (text) parts.push(text);
    run = [];
  };
  for (const node of nodes) {
    if (typeof node === "string" || !isBlock(node.tag)) {
      run.push(node);
      continue;
    }
    flush();
    const heading = /^h([1-6])$/.exec(node.tag);
    if (heading) parts.push(`${"#".repeat(Number(heading[1]))} ${inline(node.children).trim()}`);
    else if (node.tag === "ul" || node.tag === "ol") parts.push(listBlock(node, 0));
    else if (node.tag === "pre") parts.push(`\`\`\`\n${inline(node.children, true).replace(/\n+$/, "")}\n\`\`\``);
    else if (node.tag === "blockquote") parts.push(block(node.children).split("\n").map((line) => `> ${line}`).join("\n"));
    else if (node.tag === "table") parts.push(tableBlock(node));
    else if (node.tag === "hr") parts.push("---");
    else {
      const text = block(node.children);
      if (text) parts.push(text);
    }
  }
  flush();
  return parts.join("\n\n");
}

export function htmlToMarkdown(html: string | null | undefined): string {
  if (!html?.trim()) return "";
  return block(parse(html).children).replace(/\n{3,}/g, "\n\n").trim();
}

/** Every http(s) image source in the HTML, in document order, for copying as attachments. */
export function htmlImageSources(html: string | null | undefined): string[] {
  if (!html) return [];
  const sources: string[] = [];
  for (const match of html.matchAll(/<img\b([^>]*)>/gi)) {
    const src = parseAttributes(match[1] ?? "").src;
    if (src && /^https?:/i.test(src) && !sources.includes(src)) sources.push(src);
  }
  return sources;
}

/**
 * Markdown sources (GitHub) embed images as raw `<img>` tags as often as `![]()`. Card text is
 * rendered as markdown, so the tags become markdown images and the file can be copied and shown.
 */
export function htmlImagesToMarkdown(text: string): string {
  return text.replace(/<img\b([^>]*)\/?>/gi, (tag, raw: string) => {
    const attrs = parseAttributes(raw);
    if (!attrs.src || !/^https?:/i.test(attrs.src)) return tag;
    return `![${(attrs.alt ?? "").replace(/[[\]]/g, "")}](${attrs.src})`;
  });
}
