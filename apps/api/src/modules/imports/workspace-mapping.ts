import type { CommitImportBody } from "@kanera/shared/dto";
import type { WireCustomField, WireCustomFieldOption } from "@kanera/shared/events";
import type { Locale } from "@kanera/shared/locales";
import { boards, cardLabels, customFieldOptions, customFields, lists, workspaces } from "@kanera/shared/schema";
import type { Board, CardLabel, CustomField, List } from "@kanera/shared/schema";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { TxOnly as Tx } from "../../db.js";
import { seedBoardMembersFromWorkspace } from "../../lib/board-membership.js";
import { badRequest } from "../../lib/errors.js";
import { importText } from "../../lib/i18n/messages/imports.js";
import { between } from "../../lib/position.js";
import { assertBoardLimit } from "../../lib/tier-limits.js";
import { lastWorkspacePosition } from "../../lib/workspace-position.js";
import { insertMany, ownMapping } from "./shared.js";

/**
 * The board, list, label and custom-field half of a commit, shared by every import source. A source
 * only decides what a created row looks like; which rows are created, reused or skipped, how they
 * are positioned and how mapping targets are validated is the same for all of them.
 */
export interface MappingContext {
  tx: Tx;
  locale: Locale;
  body: CommitImportBody;
  workspaceId: string;
  clientId: string;
  actorId: string;
  targetBoardId: string | null;
  warnings: string[];
}

type MappedKind = "lists" | "labels" | "customFields";
type CreateMapping<K extends MappedKind> = Extract<CommitImportBody[K][string], { action: "create" }>;
type TargetMapping = Extract<CommitImportBody[MappedKind][string], { action: "map" }>;
type CustomFieldType = CustomField["type"];
type NewBoardValues = Pick<typeof boards.$inferInsert, "description" | "icon" | "iconColor" | "backgroundGradient">;

/**
 * Walks the source rows in order: skipped ones drop out, mapped ones resolve to an existing target,
 * and created ones are appended after the workspace's last row in source order.
 */
async function mapWorkspaceEntities<K extends MappedKind, S extends { id: string }, Row extends Record<string, unknown>, Created, Target>(
  ctx: MappingContext,
  kind: K,
  table: typeof lists | typeof cardLabels | typeof customFields,
  sources: readonly S[],
  handlers: {
    resolveTarget: (mapping: TargetMapping, source: S) => Target;
    createRow: (source: S, mapping: CreateMapping<K>) => Row;
    targetOf: (created: Created) => Target;
  },
): Promise<{ map: Map<string, Target>; created: Created[]; createdSourceIds: string[] }> {
  let prev = await lastWorkspacePosition(ctx.tx, table, ctx.workspaceId);
  const map = new Map<string, Target>();
  const createdSourceIds: string[] = [];
  const rows: (Row & { workspaceId: string; position: string })[] = [];
  const mappings = ctx.body[kind] as Record<string, CommitImportBody[K][string]>;
  for (const source of sources) {
    const mapping = ownMapping(mappings, source.id) ?? { action: "skip" as const };
    if (mapping.action === "skip") continue;
    if (mapping.action === "map") {
      map.set(source.id, handlers.resolveTarget(mapping as TargetMapping, source));
      continue;
    }
    const position = between(prev, null).position;
    prev = position;
    createdSourceIds.push(source.id);
    rows.push({ ...handlers.createRow(source, mapping as CreateMapping<K>), workspaceId: ctx.workspaceId, position });
  }
  const created = await insertMany<typeof rows[number], Created>(ctx.tx, table, rows);
  created.forEach((row, index) => map.set(createdSourceIds[index]!, handlers.targetOf(row)));
  return { map, created, createdSourceIds };
}

/** Returns the standalone target board, or creates a new board at the end of the workspace. */
export async function createImportBoard(ctx: MappingContext, values: NewBoardValues): Promise<Board> {
  if (ctx.targetBoardId) {
    const [target] = await ctx.tx
      .select()
      .from(boards)
      .where(and(eq(boards.id, ctx.targetBoardId), eq(boards.workspaceId, ctx.workspaceId)))
      .limit(1);
    if (!target) throw badRequest("standalone board import target not found");
    // A standalone import is additive: keep the destination board's identity and permissions while
    // importing mapped configuration and cards into its sole board row.
    return target;
  }
  const [workspace] = await ctx.tx
    .select({ kind: workspaces.kind })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.workspaceId))
    .limit(1);
  // Commit-time defense in depth protects imports analyzed before a workspace kind change.
  if (workspace?.kind === "board") throw badRequest("imports cannot create a second board in a standalone board");
  await assertBoardLimit(ctx.clientId, ctx.tx);
  const last = await lastWorkspacePosition(ctx.tx, boards, ctx.workspaceId);
  const [board] = await ctx.tx.insert(boards).values({
    ...values,
    workspaceId: ctx.workspaceId,
    name: ctx.body.board.name,
    position: between(last, null).position,
  }).returning();
  if (!board) throw badRequest("could not create board");
  // Seed explicit board membership from the workspace roster (importer = owner) so the imported
  // board is accessible to the team; board membership is the sole access model.
  await seedBoardMembersFromWorkspace(ctx.tx, board.id, ctx.workspaceId, ctx.actorId);
  return board;
}

export async function mapImportLists<S extends { id: string }>(
  ctx: MappingContext,
  sources: readonly S[],
  createRow: (source: S, mapping: CreateMapping<"lists">) => Pick<typeof lists.$inferInsert, "name" | "icon" | "color" | "inProgress">,
): Promise<{ map: Map<string, string>; created: List[] }> {
  const existing = await ctx.tx.select({ id: lists.id }).from(lists).where(eq(lists.workspaceId, ctx.workspaceId));
  const existingIds = new Set(existing.map((list) => list.id));
  const { map, created } = await mapWorkspaceEntities(ctx, "lists", lists, sources, {
    resolveTarget: (mapping) => {
      if (!existingIds.has(mapping.targetListId!)) throw badRequest("list mapping target not found in workspace");
      return mapping.targetListId!;
    },
    createRow,
    targetOf: (list: List) => list.id,
  });
  return { map, created };
}

export async function mapImportLabels<S extends { id: string }>(
  ctx: MappingContext,
  sources: readonly S[],
  createRow: (source: S, mapping: CreateMapping<"labels">) => Pick<typeof cardLabels.$inferInsert, "name" | "color">,
): Promise<{ map: Map<string, string>; created: CardLabel[] }> {
  const existing = await ctx.tx.select({ id: cardLabels.id }).from(cardLabels).where(eq(cardLabels.workspaceId, ctx.workspaceId));
  const existingIds = new Set(existing.map((label) => label.id));
  const { map, created } = await mapWorkspaceEntities(ctx, "labels", cardLabels, sources, {
    resolveTarget: (mapping) => {
      if (!existingIds.has(mapping.targetLabelId!)) throw badRequest("label mapping target not found in workspace");
      return mapping.targetLabelId!;
    },
    createRow,
    targetOf: (label: CardLabel) => label.id,
  });
  return { map, created };
}

interface SourceCustomField {
  id: string;
  name: string;
  options: readonly { id: string; label: string }[];
}

function normalizeOptionLabel(label: string): string {
  return label.trim().toLowerCase();
}

/**
 * Maps custom fields and their select options. A mapped select field reuses the target's live
 * options with the same label (case-insensitive) and gains any it lacks; a created field gets every
 * source option.
 */
export async function mapImportCustomFields<S extends SourceCustomField>(
  ctx: MappingContext,
  sources: readonly S[],
  source: {
    /** The Kanera type the source field corresponds to, for the mapped-type mismatch warning. */
    typeOf: (field: S) => CustomFieldType;
    createRow: (field: S, mapping: CreateMapping<"customFields">) => Pick<typeof customFields.$inferInsert, "name" | "icon" | "type" | "allowMultiple" | "showOnCard">;
    optionRow: (option: S["options"][number], index: number) => Pick<typeof customFieldOptions.$inferInsert, "color" | "position">;
  },
): Promise<{ map: Map<string, CustomField>; optionMap: Map<string, string>; created: WireCustomField[] }> {
  if (!ctx.body.options.importCustomFields) return { map: new Map(), optionMap: new Map(), created: [] };
  const existing = await ctx.tx.select().from(customFields).where(eq(customFields.workspaceId, ctx.workspaceId));
  const existingById = new Map(existing.map((field) => [field.id, field]));
  const { map, created: createdRows, createdSourceIds: createdIds } = await mapWorkspaceEntities(ctx, "customFields", customFields, sources, {
    resolveTarget: (mapping, sourceField) => {
      const field = existingById.get(mapping.targetFieldId!);
      if (!field) throw badRequest("custom field mapping target not found");
      if (field.type !== source.typeOf(sourceField)) ctx.warnings.push(importText(ctx.locale, "fieldType", { name: sourceField.name, type: field.type }));
      return field;
    },
    createRow: source.createRow,
    targetOf: (field: CustomField) => field,
  });
  const createdSourceIds = new Set(createdIds);

  const optionMap = new Map<string, string>();
  const mappedSelectFields = sources
    .map((sourceField) => ({ sourceField, field: map.get(sourceField.id) }))
    .filter((entry): entry is { sourceField: S; field: CustomField } => !!entry.field && entry.field.type === "select" && !createdSourceIds.has(entry.sourceField.id));
  if (mappedSelectFields.length > 0) {
    const existingOptions = await ctx.tx
      .select()
      .from(customFieldOptions)
      .where(and(inArray(customFieldOptions.fieldId, mappedSelectFields.map((entry) => entry.field.id)), isNull(customFieldOptions.archivedAt)));
    for (const { sourceField, field } of mappedSelectFields) {
      const optionsForField = existingOptions.filter((option) => option.fieldId === field.id);
      for (const sourceOption of sourceField.options) {
        const target = optionsForField.find((option) => normalizeOptionLabel(option.label) === normalizeOptionLabel(sourceOption.label));
        if (target) optionMap.set(sourceOption.id, target.id);
      }
    }
  }

  const optionRows = [];
  const optionSourceIds: string[] = [];
  for (const sourceField of sources) {
    const field = map.get(sourceField.id);
    if (!field || field.type !== "select") continue;
    for (const [index, option] of sourceField.options.entries()) {
      if (!createdSourceIds.has(sourceField.id) && optionMap.has(option.id)) continue;
      optionSourceIds.push(option.id);
      optionRows.push({ ...source.optionRow(option, index), fieldId: field.id, label: option.label });
    }
  }
  const createdOptions = await insertMany<typeof optionRows[number], WireCustomFieldOption>(ctx.tx, customFieldOptions, optionRows);
  createdOptions.forEach((option, index) => optionMap.set(optionSourceIds[index]!, option.id));
  const optionsByField = new Map<string, WireCustomFieldOption[]>();
  for (const option of createdOptions) {
    const options = optionsByField.get(option.fieldId);
    if (options) options.push(option);
    else optionsByField.set(option.fieldId, [option]);
  }
  return { map, optionMap, created: createdRows.map((field) => ({ ...field, options: optionsByField.get(field.id) ?? [] })) };
}
