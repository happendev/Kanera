import { parseMediaReference } from "../../lib/media-keys.js";

const MENTION_RE = /@\[([^\]]+)\]\(kanera-user:[0-9a-fA-F-]{36}\)/g;
const HTML_IMAGE_RE = /<img\b[^>]*\bsrc=(["'])([^"']+)\1[^>]*>/gi;
const MARKDOWN_LINK_RE = /(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** Keeps the name of an @mention but not the person, who may have no access to the new board. */
export function mentionsAsText(markdown: string): string {
  return markdown.replace(MENTION_RE, "@$1");
}

/**
 * Makes a description safe to keep in a template. Uploaded files belong to the source card and go
 * when it does, so images of them are dropped and links to them become plain text. External images
 * and links stay.
 */
export function detachMarkdown(markdown: string): string {
  return mentionsAsText(markdown)
    .replace(HTML_IMAGE_RE, (match, _quote: string, src: string) => (parseMediaReference(src) ? "" : match))
    .replace(MARKDOWN_LINK_RE, (match, image: string, label: string, url: string) => {
      if (!parseMediaReference(url)) return match;
      return image ? "" : label;
    });
}
