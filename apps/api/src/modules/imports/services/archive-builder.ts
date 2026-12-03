import type { ColorToken } from "@kanera/shared/colors";
import { COLOR_TOKENS } from "@kanera/shared/colors";
import type { BoardExportArchive, CustomFieldTypeName, ServiceImportManifest } from "@kanera/shared/dto";
import { CARD_LABEL_NAME_MAX_LENGTH, WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "@kanera/shared/dto";
import type { ServiceImportProvider } from "@kanera/shared/schema";
import { storableText } from "../../../lib/input-text.js";
import { positionAtIndex } from "../../../lib/position.js";

/**
 * Collects a connected service's data and emits the same synthetic board archive the CSV import
 * builds, so mapping, commit, attachments and realtime all go through `runKaneraBoardImport`.
 *
 * Ids are the source's own ids with a kind prefix (`list:`, `card:`, ...). The commit body is keyed
 * by them, and they never reach the database: the importer allocates fresh ids.
 */

export type ServiceFieldValue =
  | { type: "text"; value: string }
  | { type: "number"; value: string }
  | { type: "checkbox"; value: boolean }
  | { type: "date"; value: string }
  | { type: "url"; value: string }
  | { type: "options"; optionIds: string[] }
  | { type: "users"; memberIds: string[] };

export interface ServiceChecklistItem {
  text: string;
  completedAt: Date | null;
  assigneeId?: string | null;
  dueDate?: string | null;
}

export interface ServiceCard {
  id: string;
  listId: string;
  title: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
  createdById?: string | null;
  dueDate?: string | null;
  startDate?: string | null;
  completedAt?: Date | null;
  archivedAt?: Date | null;
  labelIds?: string[];
  assigneeIds?: string[];
  fieldValues?: Array<{ fieldId: string } & ServiceFieldValue>;
  checklists?: Array<{ title: string; items: ServiceChecklistItem[] }>;
  comments?: Array<{ id: string; authorId: string | null; authorName: string | null; body: string; createdAt: Date }>;
  /** `inline` files are embedded in the description; `commentId` ones in that comment. */
  attachments?: Array<{ id: string; url: string; fileName: string; mimeType: string; createdAt: Date; uploadedById?: string | null; inline?: boolean; commentId?: string }>;
}

interface BuilderContext {
  provider: ServiceImportProvider;
  workspaceId: string;
  boardName: string;
  boardDescription: string | null;
  timezone: string;
  now: Date;
}

/** Comments, completions and uploads with no matching member fall to the person importing. */
const SERVICE_IMPORTER_ID = "service:importer";

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", zip: "application/zip",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", md: "text/markdown", log: "text/plain",
};

export function mimeTypeForFileName(fileName: string, fallback?: string | null): string {
  if (fallback && /^[\w.+-]+\/[\w.+-]+$/.test(fallback)) return fallback;
  const extension = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  return (extension && MIME_BY_EXTENSION[extension]) || "application/octet-stream";
}

export class ServiceArchiveBuilder {
  private readonly lists = new Map<string, { id: string; name: string; color: ColorToken | null; inProgress: boolean; closed: boolean; count: number }>();
  private readonly labels = new Map<string, { id: string; name: string; color: ColorToken }>();
  private readonly fields = new Map<string, { id: string; name: string; type: CustomFieldTypeName; allowMultiple: boolean; sourceType: string; options: Array<{ id: string; label: string; color: ColorToken | null }> }>();
  private readonly members = new Map<string, { id: string; displayName: string; email: string | null; username: string | null }>();
  private readonly cards: ServiceCard[] = [];

  constructor(private readonly ctx: BuilderContext) {}

  list(id: string, name: string, options: { color?: ColorToken | null; inProgress?: boolean; closed?: boolean } = {}): string {
    const listId = `list:${id}`;
    if (!this.lists.has(listId)) {
      this.lists.set(listId, {
        id: listId,
        name: storableText(name.trim(), WORKSPACE_ENTITY_NAME_MAX_LENGTH) || "Imported",
        color: options.color ?? null,
        inProgress: options.inProgress ?? false,
        closed: options.closed ?? false,
        count: 0,
      });
    }
    return listId;
  }

  hasList(id: string): boolean {
    return this.lists.has(`list:${id}`);
  }

  /** Labels are matched by name, case-insensitively, since services treat tags as free text. */
  label(name: string, color?: ColorToken | null): string | null {
    const trimmed = storableText(name.trim(), CARD_LABEL_NAME_MAX_LENGTH);
    if (!trimmed) return null;
    const labelId = `label:${encodeURIComponent(trimmed.toLocaleLowerCase())}`;
    if (!this.labels.has(labelId)) {
      this.labels.set(labelId, { id: labelId, name: trimmed, color: color ?? COLOR_TOKENS[this.labels.size % COLOR_TOKENS.length]! });
    }
    return labelId;
  }

  field(id: string, name: string, type: CustomFieldTypeName, options: { sourceType?: string; allowMultiple?: boolean } = {}): string {
    const fieldId = `field:${id}`;
    if (!this.fields.has(fieldId)) {
      this.fields.set(fieldId, {
        id: fieldId,
        name: storableText(name.trim(), WORKSPACE_ENTITY_NAME_MAX_LENGTH) || "Field",
        type,
        allowMultiple: options.allowMultiple ?? false,
        sourceType: options.sourceType ?? type,
        options: [],
      });
    }
    return fieldId;
  }

  /** Adds (or finds) a select option by label; options are created as values are seen. */
  option(fieldId: string, label: string, color?: ColorToken | null, sourceId?: string): string | null {
    const field = this.fields.get(fieldId);
    const trimmed = storableText(label.trim(), WORKSPACE_ENTITY_NAME_MAX_LENGTH);
    if (!field || !trimmed) return null;
    const optionId = `option:${fieldId}:${encodeURIComponent(sourceId ? storableText(sourceId) : trimmed.toLocaleLowerCase())}`;
    if (!field.options.some((option) => option.id === optionId)) field.options.push({ id: optionId, label: trimmed, color: color ?? null });
    return optionId;
  }

  member(id: string, displayName: string, details: { email?: string | null; username?: string | null } = {}): string {
    const memberId = `member:${storableText(id)}`;
    // Services return account names that are not always addresses (Azure DevOps on-premises
    // identities are DOMAIN\\user); only a real address may be offered for member matching.
    const address = details.email ? storableText(details.email.trim()) : "";
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? address : null;
    details = { ...details, email };
    const existing = this.members.get(memberId);
    if (existing) {
      existing.email ??= details.email ?? null;
      return memberId;
    }
    this.members.set(memberId, { id: memberId, displayName: storableText(displayName.trim()) || details.email || storableText(id), email: details.email ?? null, username: details.username ? storableText(details.username) : null });
    return memberId;
  }

  card(card: ServiceCard): void {
    const list = this.lists.get(card.listId);
    if (!list) throw new Error(`unknown list ${card.listId}`);
    list.count += 1;
    this.cards.push(card);
  }

  get cardCount(): number {
    return this.cards.length;
  }

  build(): { archive: BoardExportArchive; manifest: ServiceImportManifest } {
    const { ctx } = this;
    const boardName = storableText(ctx.boardName);
    const boardDescription = ctx.boardDescription === null ? null : storableText(ctx.boardDescription, 2_000);
    const lists = Array.from(this.lists.values()).map((list, index) => ({
      id: list.id, workspaceId: ctx.workspaceId, name: list.name, icon: "list", color: list.color,
      inProgress: list.inProgress, position: positionAtIndex(index), archivedAt: null, createdAt: ctx.now, updatedAt: ctx.now,
    }));
    const labels = Array.from(this.labels.values()).map((label, index) => ({
      id: label.id, workspaceId: ctx.workspaceId, name: label.name, color: label.color,
      position: positionAtIndex(index), archivedAt: null, createdAt: ctx.now, updatedAt: ctx.now,
    }));
    const customFields = Array.from(this.fields.values()).map((field, index) => ({
      id: field.id, workspaceId: ctx.workspaceId, name: field.name, icon: "forms", type: field.type,
      allowMultiple: field.allowMultiple, position: positionAtIndex(index), showOnCard: true, archivedAt: null,
      createdAt: ctx.now, updatedAt: ctx.now,
      options: field.options.map((option, optionIndex) => ({
        id: option.id, fieldId: field.id, label: option.label, color: option.color,
        position: positionAtIndex(optionIndex), archivedAt: null, createdAt: ctx.now, updatedAt: ctx.now,
      })),
    }));
    const members = Array.from(this.members.values()).map((member) => ({
      workspaceId: ctx.workspaceId, userId: member.id, role: null, displayName: member.displayName,
      ...(member.email ? { email: member.email } : {}), avatarUrl: null, source: "workspace" as const,
      boardRole: null, addedAt: ctx.now,
    }));

    const cards: unknown[] = [];
    const cardAssignees: Array<{ cardId: string; userId: string }> = [];
    const cardLabelAssignments: Array<{ cardId: string; labelId: string }> = [];
    const cardCustomFieldValues: Array<Record<string, unknown>> = [];
    const checklists: unknown[] = [];
    const comments: unknown[] = [];
    const attachments: unknown[] = [];
    const memberName = (id: string | null | undefined) => (id ? this.members.get(id)?.displayName : undefined) ?? null;

    this.cards.forEach((card, cardIndex) => {
      const cardId = `card:${card.id}`;
      const dueDate = card.dueDate ?? null;
      // A start after the due date breaks the card invariant; the importer clamps it, but keeping
      // the source's start only when it is plausible avoids a surprising one-day bar.
      const startDate = card.startDate && (!dueDate || card.startDate <= dueDate) ? card.startDate : null;
      cards.push({
        id: cardId, clientToken: null, workspaceId: ctx.workspaceId, organisationKey: "", number: 0, key: "",
        listId: card.listId, boardId: "", title: storableText(card.title.trim(), 500) || "Untitled",
        description: (card.description ? storableText(card.description.trim(), 50_000) : "") || null, position: positionAtIndex(cardIndex),
        dueDateLocalDate: dueDate, dueDateSlot: dueDate ? "anyTime" : null, dueDateTimezone: dueDate ? ctx.timezone : null,
        startDateLocalDate: startDate, completedAt: card.completedAt ?? null, archivedAt: card.archivedAt ?? null,
        createdById: card.createdById ?? SERVICE_IMPORTER_ID, coverAttachmentId: null,
        createdAt: card.createdAt, updatedAt: card.updatedAt,
      });
      for (const userId of new Set(card.assigneeIds ?? [])) cardAssignees.push({ cardId, userId });
      for (const labelId of new Set(card.labelIds ?? [])) cardLabelAssignments.push({ cardId, labelId });
      for (const value of card.fieldValues ?? []) {
        const row: Record<string, unknown> = { cardId, fieldId: value.fieldId };
        if (value.type === "text") row.valueText = storableText(value.value, 20_000);
        else if (value.type === "number") row.valueNumber = value.value;
        else if (value.type === "checkbox") row.valueCheckbox = value.value;
        else if (value.type === "date") row.valueDate = value.value;
        else if (value.type === "url") row.valueUrl = storableText(value.value);
        else if (value.type === "users") row.valueUserIds = value.memberIds;
        else row.valueOptionIds = value.optionIds;
        cardCustomFieldValues.push(row);
      }
      (card.checklists ?? []).forEach((checklist, checklistIndex) => {
        const checklistId = `checklist:${card.id}:${checklistIndex}`;
        const items = checklist.items.filter((item) => item.text.trim()).map((item, itemIndex) => ({
          id: `checkitem:${card.id}:${checklistIndex}:${itemIndex}`, checklistId, text: storableText(item.text.trim(), 2_000),
          description: null, position: positionAtIndex(itemIndex), assigneeId: item.assigneeId ?? null,
          dueDateLocalDate: item.dueDate ?? null, dueDateSlot: item.dueDate ? "anyTime" : null, dueDateTimezone: item.dueDate ? ctx.timezone : null,
          completedAt: item.completedAt, completedById: item.completedAt ? item.assigneeId ?? SERVICE_IMPORTER_ID : null,
          createdAt: card.createdAt, updatedAt: card.updatedAt,
        }));
        if (!items.length) return;
        checklists.push({
          id: checklistId, cardId, parentItemId: null, title: storableText(checklist.title.trim(), 500) || "Checklist",
          position: positionAtIndex(checklistIndex), createdAt: card.createdAt, updatedAt: card.updatedAt, items,
        });
      });
      for (const comment of card.comments ?? []) {
        if (!comment.body.trim()) continue;
        comments.push({
          id: `comment:${comment.id}`, cardId, authorId: comment.authorId ?? SERVICE_IMPORTER_ID, authorKind: "user",
          apiKeyId: null, apiKeyName: null, authorName: comment.authorName ? storableText(comment.authorName) : memberName(comment.authorId),
          authorAvatarUrl: null, body: storableText(comment.body, 20_000), editedAt: null,
          createdAt: comment.createdAt, updatedAt: comment.createdAt,
        });
      }
      for (const attachment of card.attachments ?? []) {
        attachments.push({
          id: `attachment:${storableText(attachment.id)}`, cardId, url: storableText(attachment.url), fileName: storableText(attachment.fileName, 1_024) || "attachment",
          mimeType: storableText(attachment.mimeType), byteSize: 0, thumbnailUrl: null, coverImageUrl: null,
          source: attachment.commentId ? "comment" : attachment.inline ? "description" : "attachment",
          commentId: attachment.commentId ? `comment:${attachment.commentId}` : null, createdAt: attachment.createdAt,
          uploadedById: attachment.uploadedById ?? SERVICE_IMPORTER_ID, uploadedByName: memberName(attachment.uploadedById) ?? "", uploadedByAvatarUrl: null,
        });
      }
    });

    const archive = {
      format: "kanera.board.export", version: 1, exportedAt: ctx.now.toISOString(),
      board: {
        id: `board:${ctx.provider}`, workspaceId: ctx.workspaceId, groupId: null, standaloneGroupId: null,
        name: boardName, description: boardDescription, icon: null, iconColor: null,
        backgroundGradient: null, position: "0", archivedAt: null, createdAt: ctx.now, updatedAt: ctx.now,
      },
      lists, labels, customFields, members, cards, cardAssignees, cardLabelAssignments, cardCustomFieldValues,
      checklists, comments, commentReactions: [], cardWatchers: [], attachments,
    } as unknown as BoardExportArchive;

    const manifest: ServiceImportManifest = {
      source: ctx.provider,
      board: { name: boardName, desc: boardDescription },
      lists: Array.from(this.lists.values()).map((list) => ({ id: list.id, name: list.name, closed: list.closed, cardCount: list.count, color: list.color })),
      labels: Array.from(this.labels.values()).map((label) => ({ id: label.id, name: label.name, trelloColor: null, suggestedToken: label.color })),
      customFields: Array.from(this.fields.values()).map((field) => ({
        id: field.id, name: field.name, trelloType: field.sourceType, suggestedType: field.type,
        ...(field.options.length ? { options: field.options.map((option) => ({ id: option.id, label: option.label, color: option.color })) } : {}),
      })),
      members: Array.from(this.members.values()).map((member) => ({ id: member.id, fullName: member.displayName, username: member.username, email: member.email })),
      counts: {
        cards: cards.length,
        checklists: checklists.length,
        comments: comments.length,
        linkAttachments: 0,
        uploadedAttachments: attachments.length,
      },
    };
    return { archive, manifest };
  }
}
