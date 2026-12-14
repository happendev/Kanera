import { SOURCE_LOCALE, type Locale } from "@kanera/shared/locales";
import { importText } from "../../lib/i18n/messages/imports.js";
import { getAllowedAttachmentExtension } from "@kanera/shared/attachments";
import type { BoardExportArchive, CardAttachmentRow, CardFeedItem, CommentRow, CommitImportBody, ImportResultSummary, ReactionUserSummary } from "@kanera/shared/dto";
import type { WireCard, WireCardChecklist, WireCardChecklistItem, WireCustomField } from "@kanera/shared/events";
import {
  cardAssignees,
  cardAttachments,
  cardChecklistItems,
  cardChecklists,
  cardCustomFieldValues,
  cardLabelAssignments,
  cardWatchers,
  cards,
  commentReactions,
  comments,
  users,
} from "@kanera/shared/schema";
import type { ActivityEvent, Board, Card, CardLabel, CustomField, ImportSourceName, List } from "@kanera/shared/schema";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, type TxOnly as Tx } from "../../db.js";
import type { AuthClaims } from "../../auth/plugin.js";
import { authoriseMedia } from "../media/authorise-media.js";
import { recordActivities, type ActivityInput } from "../../lib/activity.js";
import { allocateCardKeys } from "../../lib/card-keys.js";
import { clampStartToDue } from "../../lib/due-date.js";
import { getUploadEntitlements } from "../../lib/entitlements.js";
import { env } from "../../env.js";
import { badRequest } from "../../lib/errors.js";
import { parseMediaReference, unsignedMediaUrl, withSignedMedia } from "../../lib/media-keys.js";
import { outboundHttpClient } from "../../lib/outbound-http.js";
import { between, positionAtIndex } from "../../lib/position.js";
import type { StorageProvider } from "../../lib/storage/index.js";
import { cardAttachmentStorageKey } from "../../lib/storage/keys.js";
import { rewriteCopiedMediaUrls } from "../../lib/copied-media-urls.js";
import { importMemberTargets, insertMany, mapWithConcurrency, ownMapping, toWireImportedCard, updateColumnByIds } from "./shared.js";
import { createImportBoard, mapImportCustomFields, mapImportLabels, mapImportLists } from "./workspace-mapping.js";
import { requestScheduleRecheckForBoards } from "../../lib/schedule-events.js";


// Attachment copy is network-bound (download from the source, upload to storage), so only that
// I/O is parallel. The import's DB writes stay serial: a Drizzle transaction is a single
// connection and cannot run concurrent queries safely.
const ATTACHMENT_COPY_CONCURRENCY = 8;
const NO_URLS: ReadonlyMap<string, string> = new Map();

export interface KaneraBoardImportEvents {
  cardsCreated: WireCard[];
  cardsUpdated: WireCard[];
  labelsSet: { cardId: string; labelIds: string[] }[];
  assigneesSet: { cardId: string; assigneeIds: string[] }[];
  customFieldValuesSet: {
    cardId: string;
    fieldId: string;
    valueText?: string | null;
    valueNumber?: string | null;
    valueCheckbox?: boolean | null;
    valueDate?: string | null;
    valueUrl?: string | null;
    valueOptionIds?: string[] | null;
    valueUserIds?: string[] | null;
  }[];
  checklistsCreated: { cardId: string; checklist: WireCardChecklist }[];
  checklistItemsCreated: { cardId: string; checklistId: string; checklistParentItemId: string | null; item: WireCardChecklistItem }[];
  commentsCreated: { cardId: string; comment: CommentRow; item: CardFeedItem }[];
  activityFeedItemsCreated: { cardId: string; item: CardFeedItem }[];
  attachmentsCreated: { cardId: string; attachment: CardAttachmentRow }[];
  reactionsAdded: { cardId: string; commentId: string; type: "thumbs_up"; user: ReactionUserSummary }[];
}

export interface KaneraBoardImportResult {
  summary: ImportResultSummary;
  board: Board;
  createdLists: List[];
  createdLabels: CardLabel[];
  createdCustomFields: WireCustomField[];
  events: KaneraBoardImportEvents;
}

interface ImportContext {
  auth: AuthClaims;
  locale: Locale;
  tx: Tx;
  source: BoardExportArchive;
  body: CommitImportBody;
  workspaceId: string;
  clientId: string;
  actorId: string;
  targetBoardId: string | null;
  storage: StorageProvider;
  warnings: string[];
  actorName: string;
  actorAvatarUrl: string | null;
  sourceLabel: ArchiveImportSource;
  fetchAttachment?: ServiceAttachmentFetcher;
}

/** Sources whose data reaches the importer as a Kanera board archive. */
export type ArchiveImportSource = Exclude<ImportSourceName, "trello">;

/**
 * Downloads an attachment that needs the source service's credentials. Returns null when the URL
 * does not belong to that service, so the ordinary guarded HTTP fetch handles it instead. A
 * service may report the file's type when its links do not reveal it (GitHub image links carry no
 * file name).
 */
export type ServiceAttachmentFetcher = (url: URL, maxBytes: number) => Promise<Buffer | { buffer: Buffer; mimeType: string | null } | null>;

/** An archive attachment whose type is only known once downloaded. */
function typeUnknown(mimeType: string, fileName: string): boolean {
  return mimeType === "application/octet-stream" && !/\.[a-z0-9]{1,8}$/i.test(fileName);
}

const SOURCE_DISPLAY_NAMES: Record<ArchiveImportSource, string> = {
  kanera: "Kanera",
  csv: "CSV",
  excel: "Excel",
  "azure-devops": "Azure DevOps",
  clickup: "ClickUp",
  github: "GitHub",
};

function uniqueRows<T>(rows: T[], keyOf: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = keyOf(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function rowsByCard<T extends { cardId: string }>(rows: T[]): Map<string, T[]> {
  const byCard = new Map<string, T[]>();
  for (const row of rows) {
    const group = byCard.get(row.cardId);
    if (group) group.push(row);
    else byCard.set(row.cardId, [row]);
  }
  return byCard;
}

function uniqueCardUserRows(rows: { cardId: string; userId: string }[]): { cardId: string; userId: string }[] {
  return uniqueRows(rows, (row) => `${row.cardId}:${row.userId}`);
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const date = value instanceof Date || typeof value === "string" || typeof value === "number" ? new Date(value) : null;
  if (!date) return null;
  return Number.isNaN(date.getTime()) ? null : date;
}

function importedCommentBody(body: string, authorName: string | null, mappedAuthor: boolean, sourceLabel: ArchiveImportSource): string {
  const trimmed = body.trim();
  if (mappedAuthor || !authorName) return trimmed.slice(0, 20_000);
  const sourceName = SOURCE_DISPLAY_NAMES[sourceLabel];
  return `[Imported from ${sourceName} - ${authorName}]\n\n${trimmed}`.slice(0, 20_000);
}

function mappedFieldValue(value: BoardExportArchive["cardCustomFieldValues"][number], field: CustomField, optionMap: Map<string, string>, memberMap: Map<string, string>): KaneraBoardImportEvents["customFieldValuesSet"][number] | null {
  if (field.type === "select") {
    const ids = (value.valueOptionIds ?? []).map((id) => optionMap.get(id)).filter((id): id is string => !!id);
    return ids.length ? { cardId: "", fieldId: field.id, valueOptionIds: field.allowMultiple ? ids : ids.slice(0, 1) } : null;
  }
  if (field.type === "user") {
    const ids = (value.valueUserIds ?? []).map((id) => memberMap.get(id)).filter((id): id is string => !!id);
    return ids.length ? { cardId: "", fieldId: field.id, valueUserIds: field.allowMultiple ? ids : ids.slice(0, 1) } : null;
  }
  return {
    cardId: "",
    fieldId: field.id,
    valueText: value.valueText,
    valueNumber: value.valueNumber,
    valueCheckbox: value.valueCheckbox,
    valueDate: value.valueDate,
    valueUrl: value.valueUrl,
  };
}

const REMOTE_ATTACHMENT_TIMEOUT_MS = 30_000;

// Archive attachment URLs are attacker-controlled input (the archive is a user upload), so this is
// an SSRF surface. Exports from this deployment reference our own `/api/media/...` objects: copy
// those straight out of the tenant's storage namespace with no HTTP at all. Anything else (an
// archive from another Kanera deployment) goes over HTTP with the same guards as webhook delivery:
// http(s) only, no loopback/private/metadata targets (checked after DNS resolution), no redirect
// following, a timeout, and the organisation's per-file byte cap.
async function readArchiveAttachment(ctx: ImportContext, rawUrl: string, maxBytes: number, authorisedLocalUrls: Set<string>): Promise<{ buffer: Buffer; mimeType: string | null }> {
  const local = parseMediaReference(rawUrl, ctx.clientId);
  if (local) {
    if (!authorisedLocalUrls.has(rawUrl)) throw new Error("attachment not accessible");
    const copy = await ctx.storage.get(local.key);
    if (copy.byteLength > maxBytes) throw new Error("attachment too large");
    return { buffer: copy, mimeType: null };
  }

  const url = new URL(rawUrl);
  if (url.protocol !== "https:" && !(env.NODE_ENV !== "production" && url.protocol === "http:")) {
    throw new Error("attachment url must use https");
  }
  if (url.username || url.password) throw new Error("attachment url must not contain credentials");
  const fromService = await ctx.fetchAttachment?.(url, maxBytes);
  if (fromService) return Buffer.isBuffer(fromService) ? { buffer: fromService, mimeType: null } : fromService;
  const response = await outboundHttpClient.fetch(url, {}, { timeoutMs: REMOTE_ATTACHMENT_TIMEOUT_MS, maxResponseBytes: maxBytes });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new Error("attachment too large");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) throw new Error("attachment too large");
  return { buffer, mimeType: response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || null };
}

type CopiedAttachments = { rows: CardAttachmentRow[]; coverUpdates: Map<string, string>; urlsByOwner: Map<string, Map<string, string>> };
type StoredAttachment = { attachment: BoardExportArchive["attachments"][number]; cardId: string; fileKey: string; byteSize: number; mimeType: string; fileName: string };

/**
 * Downloads each file and puts it in storage. This is the slow, network-bound part of an import
 * (a rate-limited service can hold one file for minutes), so it runs before the import writes
 * anything: no row lock is held while it waits. It makes no queries on the import's transaction.
 */
async function storeAttachments(ctx: ImportContext, cardIdBySourceId: Map<string, string>): Promise<StoredAttachment[]> {
  if (ctx.body.options.attachmentCopyMode === "skip") {
    if (ctx.source.attachments.length) ctx.warnings.push(importText(ctx.locale, "attachmentsSkipped", { count: ctx.source.attachments.length }));
    return [];
  }

  type Prepared = StoredAttachment | { warning: string };
  const candidates = ctx.source.attachments
    // A file embedded in a comment has no home when comments are left behind.
    .filter((attachment) => ctx.body.options.importComments || (!attachment.commentId && attachment.source !== "comment"))
    .map((attachment) => ({ attachment, cardId: cardIdBySourceId.get(attachment.cardId) }))
    .filter((candidate): candidate is { attachment: BoardExportArchive["attachments"][number]; cardId: string } => !!candidate.cardId);
  // Imported files count against the organisation like any upload: the plan's per-file size and
  // its storage quota both apply. A file that does not fit is skipped with a warning, as an
  // unreachable one is, rather than failing the whole import.
  const entitlements = candidates.length ? await getUploadEntitlements(db, ctx.clientId) : null;
  const maxFileBytes = Math.min(env.ATTACHMENT_MAX_BYTES, entitlements?.maxFileBytes ?? env.ATTACHMENT_MAX_BYTES);
  // Knowing a storage key (or an expired signed URL) grants no access. Storage is
  // organisation-scoped, but board membership and personal-file ownership are narrower. These
  // checks read committed rows through the shared pool while this import holds its transaction
  // connection, so run them one at a time: concurrent copies would each take another connection.
  const authorisedLocalUrls = new Set<string>();
  for (const { attachment } of candidates) {
    const local = parseMediaReference(attachment.url, ctx.clientId);
    if (!local || authorisedLocalUrls.has(attachment.url)) continue;
    try {
      await authoriseMedia(ctx.auth, local);
      authorisedLocalUrls.add(attachment.url);
    } catch {
      // Unauthorised files are skipped with the ordinary per-attachment warning below.
    }
  }
  let acceptedBytes = 0;
  const prepared = await mapWithConcurrency(candidates, ATTACHMENT_COPY_CONCURRENCY, async ({ attachment, cardId }): Promise<Prepared> => {
    const deferType = typeUnknown(attachment.mimeType, attachment.fileName);
    let ext = deferType ? null : getAllowedAttachmentExtension(attachment.mimeType, attachment.fileName);
    if (!ext && !deferType) return { warning: importText(ctx.locale, "attachmentUnsupported", { name: attachment.fileName }) };
    let mimeType = attachment.mimeType;
    let fileName = attachment.fileName;
    try {
      const { buffer, mimeType: servedType } = await readArchiveAttachment(ctx, attachment.url, maxFileBytes, authorisedLocalUrls);
      if (deferType) {
        // Only the download says what this is; it still has to be a type Kanera accepts, and the
        // file gets an extension so it opens and downloads like any upload.
        mimeType = servedType && /^[\w.+-]+\/[\w.+-]+$/.test(servedType) ? servedType : mimeType;
        ext = getAllowedAttachmentExtension(mimeType, `${fileName}.${mimeType.split("/")[1] ?? ""}`);
        if (!ext) return { warning: importText(ctx.locale, "attachmentUnsupported", { name: attachment.fileName }) };
        fileName = `${fileName}.${ext}`;
      }
      if (!ext) throw new Error("unsupported attachment type");
      // Checked and reserved without an await in between, so concurrent copies cannot both claim
      // the last of the quota.
      if (entitlements?.limited && entitlements.quotaBytes !== null && entitlements.usedBytes + acceptedBytes + buffer.byteLength > entitlements.quotaBytes) {
        throw new Error("storage quota exceeded");
      }
      acceptedBytes += buffer.byteLength;
      const fileKey = cardAttachmentStorageKey(cardId, ext);
      await ctx.storage.put(fileKey, buffer, mimeType);
      return { attachment, cardId, fileKey, byteSize: buffer.byteLength, mimeType, fileName };
    } catch {
      // Exported attachment URLs are signed and may expire before import. Keep the board import
      // moving and surface the missed file in the result instead of rolling back all entities.
      return { warning: importText(ctx.locale, "attachmentFailed", { name: attachment.fileName }) };
    }
  });

  for (const entry of prepared) if ("warning" in entry) ctx.warnings.push(entry.warning);
  return prepared.filter((entry): entry is StoredAttachment => "fileKey" in entry);
}

/**
 * Records the stored files in one batch on the transaction. Returned rows preserve VALUES order,
 * so they zip back to `uploads` for cover and event mapping.
 */
async function insertAttachments(ctx: ImportContext, uploads: StoredAttachment[], commentIdBySourceId: Map<string, string>): Promise<CopiedAttachments> {
  const rows: CardAttachmentRow[] = [];
  const coverUpdates = new Map<string, string>();
  const urlsByOwner = new Map<string, Map<string, string>>();
  // Cover lookup once instead of scanning source cards per attachment.
  const coverAttachmentBySourceCard = new Map(ctx.source.cards.map((card) => [card.id, card.coverAttachmentId]));
  const inserted = await insertMany<Record<string, unknown>, typeof cardAttachments.$inferSelect>(ctx.tx, cardAttachments, uploads.map(({ attachment, cardId, fileKey, byteSize, mimeType, fileName }) => ({
    cardId,
    clientId: ctx.clientId,
    uploadedById: ctx.body.members[attachment.uploadedById] ?? ctx.actorId,
    fileName,
    mimeType,
    byteSize,
    fileKey,
    url: unsignedMediaUrl(ctx.clientId, fileKey)!,
    source: attachment.source,
    commentId: attachment.commentId ? commentIdBySourceId.get(attachment.commentId) ?? null : null,
    createdAt: toDate(attachment.createdAt) ?? new Date(),
  })));
  inserted.forEach((row, index) => {
    const { attachment, cardId } = uploads[index]!;
    if (coverAttachmentBySourceCard.get(attachment.cardId) === attachment.id) coverUpdates.set(cardId, row.id);
    // A source URL can occur on several cards or comments. Each owner keeps its own stored copy.
    const cardUrls = urlsByOwner.get(cardId) ?? new Map<string, string>();
    const commentUrls = row.commentId ? urlsByOwner.get(row.commentId) ?? new Map<string, string>() : null;
    for (const sourceUrl of attachmentUrlForms(attachment.url)) {
      if (!row.commentId || !cardUrls.has(sourceUrl)) cardUrls.set(sourceUrl, row.url);
      commentUrls?.set(sourceUrl, row.url);
    }
    urlsByOwner.set(cardId, cardUrls);
    if (row.commentId && commentUrls) urlsByOwner.set(row.commentId, commentUrls);
    rows.push(withSignedMedia(ctx.clientId, {
      id: row.id,
      cardId: row.cardId,
      fileName: row.fileName,
      mimeType: row.mimeType,
      byteSize: row.byteSize,
      url: unsignedMediaUrl(ctx.clientId, row.fileKey)!,
      thumbnailUrl: null,
      createdAt: row.createdAt,
      uploadedById: row.uploadedById,
      uploadedByName: ctx.actorName,
      uploadedByAvatarUrl: ctx.actorAvatarUrl,
      source: row.source,
      commentId: row.commentId,
    }));
  });
  return { rows, coverUpdates, urlsByOwner };
}

/**
 * The spellings under which a source attachment may appear inside markdown: the URL as archived,
 * without its query (signatures expire and differ per export), and, for Kanera media, the bare
 * `/api/media/...` path the editor writes. Longest first, so a full URL is replaced before the path
 * inside it and no stale host is left in front of a rewritten path.
 */
function attachmentUrlForms(rawUrl: string): string[] {
  const forms = new Set([rawUrl]);
  try {
    const url = new URL(rawUrl, "http://relative.invalid");
    const withoutQuery = `${url.origin === "http://relative.invalid" ? "" : url.origin}${url.pathname}`;
    forms.add(withoutQuery);
    if (url.pathname.startsWith("/api/media/")) forms.add(url.pathname);
  } catch {
    // Unparseable URLs only match verbatim.
  }
  return Array.from(forms).filter((form) => form.length > 1).sort((a, b) => b.length - a.length);
}

export type RunKaneraBoardImportArgs = {
  auth: AuthClaims;
  locale?: Locale;
  source: BoardExportArchive;
  body: CommitImportBody;
  workspaceId: string;
  targetBoardId?: string | null;
  storage: StorageProvider;
  sourceLabel?: ArchiveImportSource;
  fetchAttachment?: ServiceAttachmentFetcher;
};

export interface PreparedKaneraBoardImport {
  args: RunKaneraBoardImportArgs;
  actorName: string;
  actorAvatarUrl: string | null;
  warnings: string[];
  memberMap: Map<string, string>;
  importCards: BoardExportArchive["cards"];
  cardIdBySourceId: Map<string, string>;
  storedAttachments: StoredAttachment[];
}

/**
 * Validates member mappings and copies all archive/service attachments into storage *before*
 * opening a database transaction so remote HTTP fetches never hold a Postgres connection open.
 */
export async function prepareKaneraBoardImport(args: RunKaneraBoardImportArgs, executor: typeof db | Tx = db): Promise<PreparedKaneraBoardImport> {
  const [workspaceUserIds, actorRow] = await Promise.all([
    importMemberTargets(executor, args.workspaceId),
    executor.select({ displayName: users.displayName, avatarUrl: users.avatarUrl, homeClientId: users.clientId }).from(users).where(eq(users.id, args.auth.sub)).limit(1),
  ]);
  const actorName = actorRow[0]?.displayName ?? "Importer";
  const actorAvatarUrl = actorRow[0]
    ? withSignedMedia(actorRow[0].homeClientId, { avatarUrl: actorRow[0].avatarUrl }).avatarUrl
    : null;
  for (const targetUserId of Object.values(args.body.members)) {
    if (targetUserId && !workspaceUserIds.has(targetUserId)) throw badRequest("member mapping target not found in workspace");
  }
  const memberMap = new Map(Object.entries(args.body.members).filter((entry): entry is [string, string] => !!entry[1]));
  const importedListIds = new Set(args.source.lists.filter((list) => (ownMapping(args.body.lists, list.id)?.action ?? "skip") !== "skip").map((list) => list.id));
  const importCards = args.source.cards.filter((card) => importedListIds.has(card.listId) && (args.body.options.includeArchived || !card.archivedAt));
  const cardIdBySourceId = new Map(importCards.map((card) => [card.id, randomUUID()]));
  const warnings: string[] = [];
  const stagingCtx: ImportContext = {
    tx: executor as Tx,
    locale: SOURCE_LOCALE,
    warnings,
    actorName,
    actorAvatarUrl,
    targetBoardId: null,
    sourceLabel: "kanera",
    ...args,
    clientId: args.auth.cid,
    actorId: args.auth.sub,
  };
  const storedAttachments = await storeAttachments(stagingCtx, cardIdBySourceId);
  return { args, actorName, actorAvatarUrl, warnings, memberMap, importCards, cardIdBySourceId, storedAttachments };
}

export async function cleanupPreparedKaneraBoardImport(prepared: PreparedKaneraBoardImport): Promise<void> {
  if (prepared.storedAttachments.length === 0) return;
  await mapWithConcurrency(prepared.storedAttachments, ATTACHMENT_COPY_CONCURRENCY, (stored) => prepared.args.storage.delete(stored.fileKey).catch(() => undefined));
}

export async function writePreparedKaneraBoardImport(tx: Tx, prepared: PreparedKaneraBoardImport): Promise<KaneraBoardImportResult> {
  const ctx: ImportContext = {
    tx,
    locale: SOURCE_LOCALE,
    warnings: [...prepared.warnings],
    actorName: prepared.actorName,
    actorAvatarUrl: prepared.actorAvatarUrl,
    targetBoardId: null,
    sourceLabel: "kanera",
    ...prepared.args,
    clientId: prepared.args.auth.cid,
    actorId: prepared.args.auth.sub,
  };
  return writeImport(ctx, prepared);
}

export async function runKaneraBoardImport(tx: Tx, args: RunKaneraBoardImportArgs): Promise<KaneraBoardImportResult> {
  const prepared = await prepareKaneraBoardImport(args, tx);
  try {
    return await writePreparedKaneraBoardImport(tx, prepared);
  } catch (error) {
    // Nothing references the stored files once the import rolls back; remove them rather than
    // leave them counting against nobody's quota. Best effort: the import error is what matters.
    await cleanupPreparedKaneraBoardImport(prepared);
    throw error;
  }
}

async function writeImport(ctx: ImportContext, prepared: {
  memberMap: Map<string, string>;
  importCards: BoardExportArchive["cards"];
  cardIdBySourceId: Map<string, string>;
  storedAttachments: StoredAttachment[];
}): Promise<KaneraBoardImportResult> {
  const { tx } = ctx;
  const { memberMap, importCards, cardIdBySourceId } = prepared;
  const board = await createImportBoard(ctx, {
    description: ctx.source.board.description,
    icon: ctx.body.board.icon ?? ctx.source.board.icon ?? "layout-kanban",
    iconColor: ctx.body.board.iconColor ?? ctx.source.board.iconColor ?? null,
    backgroundGradient: ctx.source.board.backgroundGradient,
  });
  const listMapping = await mapImportLists(ctx, ctx.source.lists, (sourceList, mapping) => ({
    name: mapping.name ?? sourceList.name,
    icon: mapping.icon ?? sourceList.icon,
    color: mapping.color ?? sourceList.color,
    inProgress: sourceList.inProgress === true,
  }));
  const labelMapping = await mapImportLabels(ctx, ctx.source.labels, (sourceLabel, mapping) => ({
    name: mapping.name ?? sourceLabel.name,
    color: mapping.color ?? sourceLabel.color,
  }));
  const fieldMapping = await mapImportCustomFields(ctx, ctx.source.customFields, {
    typeOf: (sourceField) => sourceField.type,
    createRow: (sourceField, mapping) => ({
      name: mapping.name ?? sourceField.name,
      icon: mapping.icon ?? sourceField.icon,
      type: mapping.type ?? sourceField.type,
      allowMultiple: sourceField.allowMultiple,
      showOnCard: sourceField.showOnCard,
    }),
    optionRow: (option, index) => ({ color: option.color, position: option.position ?? positionAtIndex(index) }),
  });
  const skippedListIds = new Set(ctx.source.lists.filter((list) => !listMapping.map.has(list.id)).map((list) => list.id));
  const targetListIds = Array.from(new Set(importCards.map((card) => listMapping.map.get(card.listId)!)));
  const tailRows = targetListIds.length === 0
    ? []
    : await ctx.tx
        .select({ listId: cards.listId, position: sql<string | null>`max(${cards.position})` })
        .from(cards)
        .where(inArray(cards.listId, targetListIds))
        .groupBy(cards.listId);
  const nextPositionByList = new Map(tailRows.map((row) => [row.listId, row.position]));
  const cardIdentities = await allocateCardKeys(ctx.tx, ctx.workspaceId, importCards.length);
  const cardRows = importCards.map((card, cardIndex) => {
    const listId = listMapping.map.get(card.listId)!;
    const position = between(nextPositionByList.get(listId) ?? null, null).position;
    nextPositionByList.set(listId, position);
    return {
      ...cardIdentities[cardIndex]!,
      id: cardIdBySourceId.get(card.id)!,
      listId,
      boardId: board.id,
      title: card.title,
      description: card.description,
      position,
      dueDateLocalDate: card.dueDateLocalDate,
      dueDateSlot: card.dueDateSlot,
      dueDateTimezone: card.dueDateTimezone,
      // Exports written before the planned start existed carry no column for it; a hand-edited
      // archive may put the start after the due date, which the card invariant forbids.
      startDateLocalDate: clampStartToDue(card.startDateLocalDate ?? null, card.dueDateLocalDate),
      completedAt: toDate(card.completedAt),
      archivedAt: toDate(card.archivedAt),
      // Time in progress is restored, not restarted. card_track_in_progress keeps the running start
      // only when the target list is in progress and the card is open (a mapped list's own flag
      // wins) and never later than now; an older export without them falls back to the card's
      // creation time. The banked total from finished stints always carries over: it is history.
      listEnteredAt: toDate(card.listEnteredAt) ?? undefined,
      inProgressSince: toDate(card.inProgressSince),
      inProgressSeconds: card.inProgressSeconds ?? 0,
      createdById: memberMap.get(card.createdById) ?? ctx.actorId,
      createdAt: toDate(card.createdAt) ?? new Date(),
      updatedAt: toDate(card.updatedAt) ?? new Date(),
    };
  });
  const insertedCards = await insertMany<typeof cardRows[number], Card>(tx, cards, cardRows);
  // Imported bars join the board's schedule in one go; one recheck per board covers the batch.
  await requestScheduleRecheckForBoards(tx, insertedCards.filter((card) => card.dueDateLocalDate || card.startDateLocalDate).map((card) => card.boardId));

  // Two source labels may be mapped onto one destination label; collapse the pairs per card or the
  // composite primary key rejects the second row and rolls the whole import back.
  const labelAssignments = uniqueRows(ctx.source.cardLabelAssignments
    .map((row) => ({ cardId: cardIdBySourceId.get(row.cardId), labelId: labelMapping.map.get(row.labelId) }))
    .filter((row): row is { cardId: string; labelId: string } => !!row.cardId && !!row.labelId), (row) => `${row.cardId}:${row.labelId}`);
  // Multiple source identities may intentionally or automatically map to the same workspace user.
  // Collapse those mappings per card before inserting the composite-primary-key relation.
  const assignees = uniqueCardUserRows(ctx.source.cardAssignees
    .map((row) => ({ cardId: cardIdBySourceId.get(row.cardId), userId: memberMap.get(row.userId) }))
    .filter((row): row is { cardId: string; userId: string } => !!row.cardId && !!row.userId));
  const watchers = uniqueCardUserRows(ctx.source.cardWatchers
    .map((row) => ({ cardId: cardIdBySourceId.get(row.cardId), userId: memberMap.get(row.userId) }))
    .filter((row): row is { cardId: string; userId: string } => !!row.cardId && !!row.userId));
  const fieldValues = ctx.source.cardCustomFieldValues.flatMap((value) => {
    const cardId = cardIdBySourceId.get(value.cardId);
    const field = fieldMapping.map.get(value.fieldId);
    if (!cardId || !field) return [];
    const mapped = mappedFieldValue(value, field, fieldMapping.optionMap, memberMap);
    return mapped ? [{ ...mapped, cardId }] : [];
  });
  await insertMany(tx, cardLabelAssignments, labelAssignments);
  await insertMany(tx, cardAssignees, assignees);
  await insertMany(tx, cardWatchers, watchers);
  await insertMany(tx, cardCustomFieldValues, fieldValues);

  // Checklists import in two passes so nested item-detail checklists (parentItemId set) can be
  // re-parented onto the freshly inserted items, and item descriptions are preserved. Copying every
  // checklist flat, or dropping item.description, would silently flatten the item-detail hierarchy
  // and lose descriptions when restoring a backup that used checklist-item details.
  const importableChecklists = ctx.source.checklists.filter((checklist) => cardIdBySourceId.has(checklist.cardId));
  const checklistIdBySourceId = new Map<string, string>();
  const itemIdBySourceId = new Map<string, string>();
  const insertedChecklists: (typeof cardChecklists.$inferSelect)[] = [];
  const insertedChecklistItems: WireCardChecklistItem[] = [];

  // Insert one ownership group plus its items, recording source->new id remaps. parentItemId is
  // resolved through the item map filled by the previous pass (null for top-level checklists). We
  // assign explicit item ids up front so nested checklists in the next pass can reference them.
  const importChecklistGroup = async (group: BoardExportArchive["checklists"]) => {
    const rows = group.map((checklist) => ({
      cardId: cardIdBySourceId.get(checklist.cardId)!,
      parentItemId: checklist.parentItemId ? itemIdBySourceId.get(checklist.parentItemId) ?? null : null,
      title: checklist.title,
      position: checklist.position,
      createdAt: toDate(checklist.createdAt) ?? new Date(),
      updatedAt: toDate(checklist.updatedAt) ?? new Date(),
    }));
    const inserted = await insertMany<typeof rows[number], typeof cardChecklists.$inferSelect>(tx, cardChecklists, rows);
    group.forEach((checklist, index) => checklistIdBySourceId.set(checklist.id, inserted[index]!.id));
    insertedChecklists.push(...inserted);

    const itemRows = group.flatMap((checklist) => checklist.items.map((item) => {
      const newItemId = randomUUID();
      itemIdBySourceId.set(item.id, newItemId);
      return {
        id: newItemId,
        checklistId: checklistIdBySourceId.get(checklist.id)!,
        text: item.text,
        description: item.description,
        position: item.position,
        assigneeId: item.assigneeId ? memberMap.get(item.assigneeId) ?? null : null,
        dueDateLocalDate: item.dueDateLocalDate,
        dueDateSlot: item.dueDateSlot,
        dueDateTimezone: item.dueDateTimezone,
        completedAt: toDate(item.completedAt),
        completedById: item.completedById ? memberMap.get(item.completedById) ?? ctx.actorId : null,
        createdAt: toDate(item.createdAt) ?? new Date(),
        updatedAt: toDate(item.updatedAt) ?? new Date(),
      };
    }));
    insertedChecklistItems.push(...await insertMany<typeof itemRows[number], WireCardChecklistItem>(tx, cardChecklistItems, itemRows));
  };

  // Pass 1 establishes every top-level item id; pass 2 re-parents nested checklists onto them. A
  // nested checklist whose parent item wasn't imported (impossible under the one-level depth cap) is
  // dropped rather than silently promoted to a top-level checklist.
  await importChecklistGroup(importableChecklists.filter((checklist) => checklist.parentItemId === null));
  await importChecklistGroup(importableChecklists.filter((checklist) => checklist.parentItemId !== null && itemIdBySourceId.has(checklist.parentItemId)));

  const commentRows = ctx.body.options.importComments
    ? ctx.source.comments.flatMap((comment) => {
      const cardId = cardIdBySourceId.get(comment.cardId);
      if (!cardId) return [];
      const mappedAuthorId = memberMap.get(comment.authorId) ?? null;
      return [{
        cardId,
        authorId: mappedAuthorId ?? ctx.actorId,
        authorKind: "user" as const,
        body: importedCommentBody(comment.body, comment.authorName, !!mappedAuthorId, ctx.sourceLabel),
        editedAt: toDate(comment.editedAt),
        createdAt: toDate(comment.createdAt) ?? new Date(),
      }];
    })
    : [];
  const insertedComments = await insertMany<typeof commentRows[number], typeof comments.$inferSelect>(tx, comments, commentRows);
  const commentIdBySourceId = new Map<string, string>();
  ctx.source.comments.filter((comment) => cardIdBySourceId.has(comment.cardId)).forEach((comment, index) => {
    if (insertedComments[index]) commentIdBySourceId.set(comment.id, insertedComments[index]!.id);
  });

  const reactionRows = ctx.body.options.importComments
    ? ctx.source.commentReactions.flatMap((reaction) => {
      const commentId = commentIdBySourceId.get(reaction.commentId);
      const userId = memberMap.get(reaction.userId);
      return commentId && userId ? [{ commentId, userId, reactionType: reaction.reactionType }] : [];
    })
    : [];
  const insertedReactions = await insertMany<typeof reactionRows[number], typeof commentReactions.$inferSelect>(tx, commentReactions, reactionRows);

  const attachments = await insertAttachments(ctx, prepared.storedAttachments, commentIdBySourceId);
  const rewrittenCardDescriptions: Array<{ id: string; description: string | null }> = [];
  for (const card of insertedCards) {
    // Copied attachments get new storage keys; without this rewrite an imported board keeps pointing
    // at the source's files, which break once the source board, organisation or service account is gone.
    const description = rewriteCopiedMediaUrls(card.description, attachments.urlsByOwner.get(card.id) ?? NO_URLS);
    if (description === card.description) continue;
    card.description = description;
    rewrittenCardDescriptions.push({ id: card.id, description });
  }
  if (rewrittenCardDescriptions.length > 0) {
    await updateColumnByIds(tx, cards, cards.id, cards.description, "text", rewrittenCardDescriptions.map((row) => [row.id, row.description] as const));
  }
  const rewrittenComments: Array<{ id: string; body: string }> = [];
  for (const comment of insertedComments) {
    // A comment can also link to an attachment belonging to its card.
    const cardUrls = attachments.urlsByOwner.get(comment.cardId);
    const commentUrls = attachments.urlsByOwner.get(comment.id);
    const urls = cardUrls && commentUrls ? new Map([...cardUrls, ...commentUrls]) : commentUrls ?? cardUrls;
    const body = rewriteCopiedMediaUrls(comment.body, urls ?? NO_URLS);
    if (body === comment.body) continue;
    comment.body = body;
    rewrittenComments.push({ id: comment.id, body });
  }
  if (rewrittenComments.length > 0) {
    await updateColumnByIds(tx, comments, comments.id, comments.body, "text", rewrittenComments.map((row) => [row.id, row.body] as const));
  }
  if (attachments.coverUpdates.size > 0) {
    await updateColumnByIds(tx, cards, cards.id, cards.coverAttachmentId, "uuid", [...attachments.coverUpdates.entries()], cards.updatedAt);
  }

  const skippedByList = ctx.source.cards.filter((card) => skippedListIds.has(card.listId)).length;
  if (skippedByList) ctx.warnings.push(importText(ctx.locale, "listSkipped", { count: skippedByList }));
  const skippedArchived = ctx.source.cards.filter((card) => card.archivedAt && listMapping.map.has(card.listId) && !ctx.body.options.includeArchived).length;
  if (skippedArchived) ctx.warnings.push(importText(ctx.locale, "archived", { count: skippedArchived }));

  const summary: ImportResultSummary = {
    createdBoardId: board.id,
    lists: { created: listMapping.created.length, reused: Array.from(listMapping.map.values()).length - listMapping.created.length, skipped: ctx.source.lists.length - Array.from(listMapping.map.keys()).length },
    labels: { created: labelMapping.created.length, reused: Array.from(labelMapping.map.values()).length - labelMapping.created.length, skipped: ctx.source.labels.length - Array.from(labelMapping.map.keys()).length },
    customFields: { created: fieldMapping.created.length, reused: Array.from(fieldMapping.map.values()).length - fieldMapping.created.length, skipped: ctx.body.options.importCustomFields ? ctx.source.customFields.length - Array.from(fieldMapping.map.keys()).length : ctx.source.customFields.length },
    cards: { created: insertedCards.length, archived: insertedCards.filter((card) => card.archivedAt !== null).length },
    checklists: insertedChecklists.length,
    checklistItems: insertedChecklistItems.length,
    comments: insertedComments.length,
    attachments: { imported: attachments.rows.length, skipped: Math.max(0, ctx.source.attachments.length - attachments.rows.length) },
    warnings: Array.from(new Set(ctx.warnings)),
  };

  const activityInputs: ActivityInput[] = [];
  if (!ctx.targetBoardId) {
    activityInputs.push({ boardId: board.id, workspaceId: ctx.workspaceId, actorId: ctx.actorId, entityType: "board", entityId: board.id, action: "created", payload: { name: board.name, importedFrom: ctx.sourceLabel, counts: summary } });
  }
  for (const list of listMapping.created) activityInputs.push({ boardId: null, workspaceId: ctx.workspaceId, actorId: ctx.actorId, entityType: "list", entityId: list.id, action: "created", payload: { name: list.name, importedFrom: ctx.sourceLabel } });
  for (const label of labelMapping.created) activityInputs.push({ boardId: null, workspaceId: ctx.workspaceId, actorId: ctx.actorId, entityType: "cardLabel", entityId: label.id, action: "created", payload: { name: label.name, importedFrom: ctx.sourceLabel } });
  for (const field of fieldMapping.created) activityInputs.push({ boardId: null, workspaceId: ctx.workspaceId, actorId: ctx.actorId, entityType: "customField", entityId: field.id, action: "created", payload: { name: field.name, icon: field.icon, type: field.type, importedFrom: ctx.sourceLabel } });
  for (const card of insertedCards) activityInputs.push({ boardId: board.id, workspaceId: ctx.workspaceId, actorId: ctx.actorId, entityType: "card", entityId: card.id, action: "created", payload: { title: card.title, listId: card.listId, importedFrom: ctx.sourceLabel } });

  const createdActivities: ActivityEvent[] = await recordActivities(tx, activityInputs);
  const activityByEntityId = new Map(createdActivities.map((activity) => [activity.entityId, activity]));
  const insertedChecklistItemsByChecklist = new Map<string, WireCardChecklistItem[]>();
  for (const item of insertedChecklistItems) {
    const rows = insertedChecklistItemsByChecklist.get(item.checklistId);
    if (rows) rows.push(item);
    else insertedChecklistItemsByChecklist.set(item.checklistId, [item]);
  }
  // The inserted checklist row already carries cardId, so build events from it directly rather than
  // relying on positional alignment with a separate rows array (the two-pass import breaks that).
  const checklistEvents = insertedChecklists.map((checklist) => ({ cardId: checklist.cardId, checklist: { ...checklist, items: insertedChecklistItemsByChecklist.get(checklist.id) ?? [] } }));
  const commentEvents = insertedComments.map((comment) => {
    const row: CommentRow = {
      id: comment.id,
      cardId: comment.cardId,
      authorId: comment.authorId,
      authorKind: comment.authorKind,
      apiKeyId: comment.apiKeyId,
      apiKeyName: comment.apiKeyName,
      agentName: null,
      authorName: comment.authorId === ctx.actorId ? ctx.actorName : ctx.source.members.find((member) => member.userId === comment.authorId)?.displayName ?? ctx.actorName,
      authorAvatarUrl: comment.authorId === ctx.actorId ? ctx.actorAvatarUrl : null,
      body: comment.body,
      editedAt: comment.editedAt,
      createdAt: comment.createdAt,
      reactions: [],
    };
    return { cardId: comment.cardId, comment: row, item: { type: "comment" as const, data: row } };
  });
  const reactionUserIds = [...new Set(insertedReactions.map((reaction) => reaction.userId))];
  const usersById = reactionUserIds.length > 0
    ? new Map((await tx.select({ id: users.id, displayName: users.displayName, avatarUrl: users.avatarUrl }).from(users).where(inArray(users.id, reactionUserIds))).map((user) => [user.id, user]))
    : new Map<string, { id: string; displayName: string; avatarUrl: string | null }>();
  const commentById = new Map(insertedComments.map((comment) => [comment.id, comment]));
  const reactionsAdded = insertedReactions.flatMap((reaction) => {
    const comment = commentById.get(reaction.commentId);
    const user = usersById.get(reaction.userId);
    return comment && user ? [{ cardId: comment.cardId, commentId: comment.id, type: "thumbs_up" as const, user }] : [];
  });
  const activityFeedItems = insertedCards.flatMap((card) => {
    const activity = activityByEntityId.get(card.id);
    return activity ? [{ cardId: card.id, item: { type: "activity" as const, data: { ...activity, actorName: ctx.actorName, actorAvatarUrl: ctx.actorAvatarUrl } } }] : [];
  });
  // Grouped once: scanning every assignment for every card is quadratic on a large board.
  const labelsByCard = rowsByCard(labelAssignments);
  const assigneesByCard = rowsByCard(assignees);
  const updatedCards = attachments.coverUpdates.size
    ? await tx.select().from(cards).where(inArray(cards.id, Array.from(attachments.coverUpdates.keys())))
    : [];

  return {
    summary,
    board,
    createdLists: listMapping.created,
    createdLabels: labelMapping.created,
    createdCustomFields: fieldMapping.created,
    events: {
      cardsCreated: insertedCards.map((card) => toWireImportedCard({ ...card, coverAttachmentId: attachments.coverUpdates.get(card.id) ?? card.coverAttachmentId })),
      cardsUpdated: updatedCards.map(toWireImportedCard),
      labelsSet: insertedCards.flatMap((card) => {
        const rows = labelsByCard.get(card.id);
        return rows ? [{ cardId: card.id, labelIds: rows.map((row) => row.labelId) }] : [];
      }),
      assigneesSet: insertedCards.flatMap((card) => {
        const rows = assigneesByCard.get(card.id);
        return rows ? [{ cardId: card.id, assigneeIds: rows.map((row) => row.userId) }] : [];
      }),
      customFieldValuesSet: fieldValues,
      checklistsCreated: checklistEvents,
      checklistItemsCreated: checklistEvents.flatMap(({ cardId, checklist }) => checklist.items.map((item) => ({ cardId, checklistId: checklist.id, checklistParentItemId: checklist.parentItemId, item }))),
      commentsCreated: commentEvents,
      activityFeedItemsCreated: activityFeedItems,
      attachmentsCreated: attachments.rows.map((attachment) => ({ cardId: attachment.cardId, attachment })),
      reactionsAdded,
    },
  };
}
