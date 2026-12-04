export type AttachmentPreviewType = "image" | "video" | "audio" | "pdf" | "markdown" | "text" | "html";

// This is the single previewability rule for attachment surfaces. A format belongs here only when
// the shared lightbox can render its contents; everything else downloads.
export function attachmentPreviewType(mimeType: string, fileName = ""): AttachmentPreviewType | null {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  // Some browsers and import sources report Markdown as plain text or octet-stream, so retain the
  // filename check as part of the durable preview rule instead of relying on upload MIME metadata.
  if (mime === "text/markdown" || mime === "text/x-markdown" || /\.(?:md|markdown)$/i.test(fileName)) return "markdown";
  // HTML renders in the lightbox's sandboxed frame (see ImageLightboxComponent), never inline.
  if (mime === "text/html" || /\.html?$/i.test(fileName)) return "html";
  // Plain text gets the same filename fallback; other text/* formats (CSV) keep downloading.
  if (mime === "text/plain" || /\.(?:txt|log)$/i.test(fileName)) return "text";
  // JSON previews as text; the lightbox pretty-prints it (see isJsonAttachment).
  if (isJsonAttachment(mime, fileName)) return "text";
  return null;
}

// Same filename fallback as Markdown: uploads of .json often arrive as text/plain or octet-stream.
export function isJsonAttachment(mimeType = "", fileName = ""): boolean {
  return mimeType.toLowerCase() === "application/json" || /\.json$/i.test(fileName);
}
