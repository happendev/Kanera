// Workspace and board notes, and the user's private scratchpad.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { KaneraApiError } from "../kanera-client.js";
import { registerKaneraTool, type KaneraMcpContext } from "./registry.js";
import { boundedConfiguration, collectionPageSchema, colorToken, compactBody, decodeBase64File, fileBase64, remoteCollectionPage, uuid, validationError } from "./shared.js";

const { NOTE_SCOPES } = await import("@kanera/shared/schema");

const noteTitle = z.string().max(200).describe("Note title, up to 200 characters.");
const noteContent = z.string().max(50000).describe("Complete replacement Markdown content, up to 50,000 characters.");
const noteIcon = z.string().trim().min(1).max(100).nullable().describe("Tabler icon slug, or null to clear it.");
const noteColor = colorToken.nullable().describe("Kanera color token, or null to clear it.");
const noteUpdateFields = z.strictObject({
  title: noteTitle.optional(),
  content: noteContent.optional(),
  icon: noteIcon.optional(),
  color: noteColor.optional(),
  appendContent: z.string().min(1).max(50000).optional().describe("Markdown to add after the existing content, separated by a blank line, without replacing it (for example a link or a new section). Cannot be combined with content."),
  baseUpdatedAt: z.iso.datetime().optional().describe("Last observed note update instant for optimistic concurrency."),
});
const noteUpdateChanges = z.union([
  noteUpdateFields.extend({ title: noteTitle }),
  noteUpdateFields.extend({ content: noteContent }),
  noteUpdateFields.extend({ icon: noteIcon }),
  noteUpdateFields.extend({ color: noteColor }),
  noteUpdateFields.extend({ appendContent: z.string().min(1).max(50000) }),
]);

function noteTargetPath(args: { workspaceId?: string; boardId?: string }, suffix: string) {
  if (Boolean(args.workspaceId) === Boolean(args.boardId)) {
    validationError("provide exactly one of workspaceId or boardId");
  }
  return args.boardId
    ? `/api/v1/boards/${args.boardId}/${suffix}`
    : `/api/v1/workspaces/${args.workspaceId}/${suffix}`;
}

type NoteRow = {
  id: string;
  content: string;
  updatedAt: string;
} & Record<string, unknown>;

function noteMutationSchema() {
  return {
    target: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("workspace").describe("Select a standard workspace target."), workspaceId: uuid.describe("Target standard-workspace UUID.") }),
      z.strictObject({ type: z.literal("board").describe("Select a board target."), boardId: uuid.describe("Target workspace or standalone-board UUID.") }),
    ]),
    scope: z.enum(NOTE_SCOPES).default("team"),
    parentNoteId: uuid.nullable().optional(),
    title: z.string().max(200).optional(),
    icon: z.string().trim().min(1).max(100).nullable().optional(),
    color: colorToken.nullable().optional(),
  };
}

export function registerNoteTools(server: McpServer, ctx: KaneraMcpContext) {
  registerKaneraTool(server, "notes.list", "List a cursor-paginated page of flat note metadata. parentNoteId expresses the hierarchy; use notes.get for full content. Provide exactly one of workspaceId for a standard workspace or boardId for a workspace or standalone board. Personal notes are limited to the connected user. Ordered by position within each parent.", {
    workspaceId: uuid.optional(),
    boardId: uuid.optional(),
    scope: z.enum(NOTE_SCOPES).default("team"),
    ...collectionPageSchema,
  }, async (a, api) => {
    const target = a.boardId ? `board:${a.boardId}` : `workspace:${a.workspaceId}`;
    // Tree listings are navigation metadata; defer large Markdown bodies to get_note so one page
    // cannot consume the entire model context in a large knowledge base.
    return remoteCollectionPage<Record<string, unknown>, Record<string, unknown>>(
      api,
      noteTargetPath(a, "notes"),
      { scope: a.scope },
      a.limit,
      a.cursor,
      `notes:${target}:${a.scope}`,
      ({ content: _content, ...note }) => note,
    );
  }, ctx);
  registerKaneraTool(server, "notes.get", "Read any visible top-level or nested note. Personal notes are limited to their owner.", { noteId: uuid }, (a, api) => api.get(`/api/v1/notes/${a.noteId}`), ctx);
  registerKaneraTool(server, "notes.get_backlinks", "List the visible cards and notes in the same workspace that link to a note, sorted by title.", { noteId: uuid }, async (a, api) =>
    boundedConfiguration(await api.get<Record<string, unknown>>(`/api/v1/notes/${a.noteId}/backlinks`)), ctx);
  registerKaneraTool(server, "notes.list_attachments", "List a bounded set of files attached to a visible note at any hierarchy level, newest first.", { noteId: uuid }, async (a, api) => {
    const rows = await api.get<unknown[]>(`/api/v1/notes/${a.noteId}/attachments`);
    return { items: rows.slice(0, 100), truncated: rows.length > 100, total: rows.length };
  }, ctx);
  registerKaneraTool(server, "notes.create", "Create a personal or team note at any supported hierarchy level. The required target explicitly selects a standard workspace or a board. Personal notes are private to the connected user. Workspace team notes require workspace membership; board team notes require board editor access. Requires a write-capable credential. Notes nest at most 3 levels; creation is not idempotent.", noteMutationSchema(), (a, api) =>
    api.post(a.target.type === "workspace"
      ? `/api/v1/workspaces/${a.target.workspaceId}/notes`
      : `/api/v1/boards/${a.target.boardId}/notes`, {
      scope: a.scope,
      parentNoteId: a.parentNoteId,
      title: a.title,
      icon: a.icon,
      color: a.color,
    }), ctx);
  registerKaneraTool(server, "notes.update", "Update one or more fields on any visible top-level or nested note. The required changes object cannot be empty. Markdown content can contain external links, Kanera-internal links, and attachment URLs. Team-note edits respect Kanera note locks and require workspace membership (workspace team notes) or board editor access (board team notes); personal notes are limited to their owner.", {
    noteId: uuid,
    changes: noteUpdateChanges,
  }, async (a, api) => {
    const { appendContent, ...changes } = a.changes;
    if (appendContent === undefined) return api.patch(`/api/v1/notes/${a.noteId}`, changes);
    if (changes.content !== undefined) validationError("pass content to replace the note or appendContent to add to it, not both");
    // Appending is a read-modify-write: the note's own timestamp (unless the caller supplied an
    // older one) makes the API refuse the write if someone edited the note in between.
    const note = await api.get<NoteRow>(`/api/v1/notes/${a.noteId}`);
    const content = note.content.trimEnd() ? `${note.content.trimEnd()}\n\n${appendContent}` : appendContent;
    return api.patch(`/api/v1/notes/${a.noteId}`, { ...changes, content, baseUpdatedAt: changes.baseUpdatedAt ?? note.updatedAt });
  }, ctx);
  registerKaneraTool(server, "notes.add_attachment", "Upload one small file to a note at any hierarchy level. MCP request limits cap fileBase64 at roughly 512 KiB decoded; use the public API directly for larger files. The returned URL can be added to note content with notes.update appendContent. Needs the same access as notes.update.", {
    noteId: uuid,
    fileName: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(1).max(255),
    fileBase64,
    source: z.enum(["description", "attachment"]).default("attachment").describe("description = embedded in content."),
  }, (a, api) => api.upload(`/api/v1/notes/${a.noteId}/attachments`, {
    fileName: a.fileName,
    mimeType: a.mimeType,
    bytes: decodeBase64File(a.fileBase64),
  }, { source: a.source }), ctx);
  registerKaneraTool(server, "notes.duplicate", "Duplicate one visible note, including its Markdown, icon, color, and link relationships. Descendant notes and binary attachments are not copied. The duplicate remains in the same workspace/board and personal/team collection. Needs the same access as notes.update.", {
    noteId: uuid,
    parentNoteId: uuid.nullable().optional(),
    title: z.string().max(200).optional(),
  }, (a, api) => api.post(`/api/v1/notes/${a.noteId}/duplicate`, {
    parentNoteId: a.parentNoteId,
    title: a.title,
  }), ctx);
  registerKaneraTool(server, "notes.move", "Reparent or reorder a note within its current workspace/board and personal/team collection. Notes cannot be moved across tenancy boundaries and nest at most 3 levels, including the moved subtree. Needs the same access as notes.update.", {
    noteId: uuid,
    parentNoteId: uuid.nullable(),
    afterNoteId: uuid.nullable().optional().describe("Sibling to follow; null = top."),
    beforeNoteId: uuid.nullable().optional().describe("Sibling to precede; null = bottom; omit both to append."),
  }, (a, api) => api.patch(`/api/v1/notes/${a.noteId}/move`, {
    parentNoteId: a.parentNoteId,
    afterNoteId: a.afterNoteId,
    beforeNoteId: a.beforeNoteId,
  }), ctx);

  // The scratchpad is the user's private, board-free inbox. Pages are capped at 50, so capture
  // appends a task line to one page rather than creating a page per item.
  const SCRATCHPAD_CREDENTIAL = "Private to the user; workspace keys get 403.";
  type ScratchpadPage = { id: string; title: string; content: string; position: string; updatedAt: string };
  registerKaneraTool(server, "scratchpad.capture", `Use this for "remind me to…", "jot down…", or any quick personal capture when the user has not named a board: appends text as an open task to their scratchpad's Inbox page (or pageTitle), creating the page if missing. Use cards.create instead when a board is named. ${SCRATCHPAD_CREDENTIAL}`, {
    text: z.string().trim().min(1).max(2000).describe("What to capture, one line; include any date the user gave."),
    pageTitle: z.string().trim().min(1).max(200).optional().describe("Page to append to; defaults to Inbox."),
  }, (a, api) => api.post("/api/v1/scratchpad/capture", compactBody({ text: a.text, pageTitle: a.pageTitle })), ctx);
  registerKaneraTool(server, "scratchpad.list", `List the connected user's scratchpad pages in tab order with a 500-character content preview and open-task count. Use scratchpad.get for a full page. ${SCRATCHPAD_CREDENTIAL}`, {}, async (_a, api) => {
    const pages = await api.get<ScratchpadPage[]>("/api/v1/scratchpad/notes");
    return {
      items: pages.map(({ content, ...page }) => ({
        ...page,
        contentPreview: content.slice(0, 500),
        contentLength: content.length,
        openTasks: (content.match(/^\s*[-*] \[ \] /gmu) ?? []).length,
      })),
    };
  }, ctx);
  registerKaneraTool(server, "scratchpad.get", `Read one scratchpad page with full Markdown content. Captured items are "- [ ]" task lines; "- [x]" is done. ${SCRATCHPAD_CREDENTIAL}`, {
    noteId: uuid,
  }, async (a, api) => {
    const notFound = () => new KaneraApiError(404, "NOT_FOUND", "scratchpad page not found; call scratchpad.list for ids");
    try {
      return await api.get<ScratchpadPage>(`/api/v1/scratchpad/notes/${a.noteId}`);
    } catch (error) {
      if (!(error instanceof KaneraApiError)) throw error;
      if (error.status === 404) throw notFound();
      if (error.status === 403) {
        // 403 is either a credential that may not use the scratchpad at all, or a page that exists but
        // is not the caller's in this organisation. Listing fails the same way for the first and
        // succeeds for the second, which this tool has always reported as not found.
        await api.get<ScratchpadPage[]>("/api/v1/scratchpad/notes");
        throw notFound();
      }
      throw error;
    }
  }, ctx);
  registerKaneraTool(server, "scratchpad.update", `Replace a scratchpad page's title and/or full Markdown content, e.g. to tick off a captured task. Pass baseUpdatedAt from scratchpad.get so edits the user made since are not overwritten (409 SCRATCHPAD_STALE returns the current page). Removing an embedded upload's URL from content permanently deletes that file. ${SCRATCHPAD_CREDENTIAL}`, {
    noteId: uuid,
    title: noteTitle.optional(),
    content: noteContent.optional(),
    baseUpdatedAt: z.iso.datetime().optional().describe("updatedAt from your last read of this page."),
  }, (a, api) => {
    if (a.title === undefined && a.content === undefined) validationError("provide title or content");
    return api.patch(`/api/v1/scratchpad/notes/${a.noteId}`, compactBody({ title: a.title, content: a.content, baseUpdatedAt: a.baseUpdatedAt }));
  }, ctx);
}
