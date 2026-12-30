// Cards, lists, separators, relations, comments, agent runs, attachments, watching and reminders.
import { isCardReference } from "@kanera/sdk/card-reference-syntax";
import { z } from "zod";
import { env } from "../env.js";
import { KaneraApiError, type KaneraClient } from "../kanera-client.js";
import { parseRepeatPhrase, REPEAT_PHRASE_FORMS } from "../repeat-phrases.js";
import { cachedToolGroup, RawToolResult, registerKaneraTool, type ToolArgs } from "./registry.js";
import { CARD_RELATION_DIRECTIONS, cardDueDate, cardDueDateSlot, cardReference, cardReferenceResolver, colorToken, compactBody, decodeBase64File, fileBase64, dueDateSlot, instantInput, laneItemReference, lanePositionAnchor, localDateInput, positionAnchor, resolveCardReference, resolveCardReferences, START_DATE_INPUT, userDateContext, uuid, validationError } from "./shared.js";

const { BULK_CREATE_CARDS_MAX, createCardBody, customFieldValueColumns } = await import("@kanera/shared/dto");
const { COMMENT_REACTION_TYPES } = await import("@kanera/shared/schema");

const cardTitle = z.string().min(1).max(500).describe("Non-empty card title, up to 500 characters.");
const cardDescription = z.string().max(50000).nullable().describe("Markdown card description, or null to clear it.");
const cardStartDate = localDateInput.nullable().describe(`${START_DATE_INPUT}; null clears.`);
const cardUpdateFields = z.strictObject({
  title: cardTitle.optional(),
  description: cardDescription.optional(),
  startDateLocalDate: cardStartDate.optional(),
  dueDateLocalDate: cardDueDate.optional(),
  dueDateSlot: cardDueDateSlot.optional(),
});
const cardUpdateChanges = z.union([
  cardUpdateFields.extend({ title: cardTitle }),
  cardUpdateFields.extend({ description: cardDescription }),
  cardUpdateFields.extend({ startDateLocalDate: cardStartDate }),
  cardUpdateFields.extend({ dueDateLocalDate: cardDueDate }),
  cardUpdateFields.extend({ dueDateSlot: cardDueDateSlot }),
]);
const reactionType = z.enum(COMMENT_REACTION_TYPES);
const separatorTitle = z.string().max(500).describe("Separator heading, up to 500 characters; pass an empty string for an unlabelled divider.");
const separatorColor = colorToken.nullable().describe("Kanera color token, or null for no color.");
const separatorFields = z.strictObject({
  title: separatorTitle.optional(),
  color: separatorColor.optional(),
});
// The update route refuses a body with neither field. Express "at least one" as a union so the
// schema itself rejects an empty update instead of spending a round trip on a 400.
const separatorChanges = z.union([
  separatorFields.extend({ title: separatorTitle }),
  separatorFields.extend({ color: separatorColor }),
]);

const MENTION_SYNTAX = "Mention a board member as @[Display Name](kanera-user:<userId>) with a userId from workspaces.list_members only when they need to act or the user asked to notify them; mentions trigger inbox, email, and push.";
// Fields a new card can carry from the start, shared by cards.create and cards.bulk_create.
const newCardFields = {
  customFields: createCardBody.shape.customFields.describe("Map field UUIDs from boards.get to typed values, e.g. {\"<fieldId>\": {\"valueText\": \"production\"}}. Other values include {valueText: \"alert\"}, {valueNumber: 3}, or {valueOptionIds: [optionId]}."),
  externalRef: createCardBody.shape.externalRef.describe("External identity {provider, type, id}, unique within the workspace. Existing identities are rejected. Requires a write-scoped workspace key or workspace admin access; mirror: providers are reserved."),
  labelIds: z.array(uuid).max(100).optional().describe("Workspace label ids from boards.get."),
  assigneeIds: z.array(uuid).max(100).optional().describe("Board member user ids (workspaces.list_members); observers cannot be assigned."),
  startDateLocalDate: localDateInput.optional().describe(`${START_DATE_INPUT}.`),
  dueDateLocalDate: localDateInput.optional().describe("Due date: YYYY-MM-DD or a phrase such as \"next friday\" or \"friday 3pm\"."),
  dueDateSlot: dueDateSlot.optional().describe("Time of day the card is due; needs dueDateLocalDate."),
};
const boardBatchScope = "Board-scoped: for workspace-wide work, list the workspace's boards and call this separately for each board.";

// Relations a new card starts with. Agents that mention another card in a new card's description
// otherwise leave the link as text: create is where they hold the whole picture, and a separate
// set_relations call is easy to skip.
const NEW_CARD_RELATION_DIRECTIONS = { blocks: "blocks", blockedBy: "blocked_by", relatesTo: "relates_to" } as const;
type NewCardRelationKey = keyof typeof NEW_CARD_RELATION_DIRECTIONS;
type NewCardRelations<Ref> = Partial<Record<NewCardRelationKey, Ref[]>>;
const newCardRelationsSchema = <Ref extends z.ZodType>(ref: Ref) => z.strictObject({
  blocks: z.array(ref).min(1).max(50).optional().describe("Cards this card blocks."),
  blockedBy: z.array(ref).min(1).max(50).optional().describe("Cards that block this card."),
  relatesTo: z.array(ref).min(1).max(50).optional().describe("Related cards, no order."),
}).optional();
const RELATIONS_HINT = "Record any card you mention as blocking or related here, not only as text. Added after the card exists; refusals (cycle, completed blocker, no access) come back in relations without undoing the card.";
const newCardRelations = newCardRelationsSchema(z.string().trim().refine(isCardReference))
  .describe(`Same-workspace card UUIDs, keys or URLs this card blocks, is blocked by, or relates to. ${RELATIONS_HINT}`);
// Inside one batch, a card can point at another new card by its index in `cards`.
const batchItemReference = z.strictObject({ item: z.number().int().min(0).max(BULK_CREATE_CARDS_MAX - 1).describe("Index in this call's cards.") });
const bulkNewCardRelations = newCardRelationsSchema(z.union([z.string().trim().refine(isCardReference), batchItemReference]))
  .describe(`Like cards.create relations; {item: i} points at cards[i] in this call. ${RELATIONS_HINT}`);

type PlannedRelation = { direction: (typeof NEW_CARD_RELATION_DIRECTIONS)[NewCardRelationKey]; otherId: string };
type RelationAddFailure = { cardId: string; direction: PlannedRelation["direction"]; status: number; code: string; message: string };

/**
 * Adds relations one at a time: each add takes the workspace relation lock, and an earlier add can
 * make a later one a cycle, which should fail on that card rather than race. Each add commits on its
 * own, so one refusal must not hide the others. A credential or server failure stops the run, since
 * the remaining adds would fail the same way.
 */
async function addCardRelations(api: KaneraClient, cardId: string, planned: PlannedRelation[]) {
  const added: PlannedRelation[] = [];
  const failed: RelationAddFailure[] = [];
  const notAttempted: PlannedRelation[] = [];
  let firstError: KaneraApiError | undefined;
  let stopped = false;
  for (const [index, relation] of planned.entries()) {
    try {
      await api.post(`/api/v1/cards/${cardId}/relations`, { targetCardId: relation.otherId, direction: relation.direction });
      added.push(relation);
    } catch (error) {
      if (!(error instanceof KaneraApiError)) throw error;
      firstError ??= error;
      failed.push({ cardId: relation.otherId, direction: relation.direction, status: error.status, code: error.code, message: error.message });
      if (error.status === 401 || error.status === 429 || error.status >= 500) {
        notAttempted.push(...planned.slice(index + 1));
        stopped = true;
        break;
      }
    }
  }
  return { added, failed, notAttempted, firstError, stopped };
}

function plannedRelations<Ref>(relations: NewCardRelations<Ref> | undefined, resolve: (ref: Ref) => string): PlannedRelation[] {
  if (!relations) return [];
  return (Object.keys(NEW_CARD_RELATION_DIRECTIONS) as NewCardRelationKey[])
    .flatMap((key) => (relations[key] ?? []).map((ref) => ({ direction: NEW_CARD_RELATION_DIRECTIONS[key], otherId: resolve(ref) })));
}

/** The card already exists when relations are added, so a refusal is reported rather than thrown. */
function newCardRelationsResult(cardId: string, result: Awaited<ReturnType<typeof addCardRelations>>) {
  const link = (relation: PlannedRelation) => ({ cardId: relation.otherId, direction: relation.direction });
  return {
    cardId,
    ...(result.added.length ? { added: result.added.map(link) } : {}),
    ...(result.failed.length ? { failed: result.failed } : {}),
    ...(result.notAttempted.length ? { notAttempted: result.notAttempted.map(link) } : {}),
  };
}

type DependencyGraphWire = {
  cards: Array<{
    id: string; key: string; title: string; url: string; boardId: string; listId: string; inScope: boolean;
    completedAt?: string; startDateLocalDate?: string; dueDateLocalDate?: string; dueDateSlot?: string; inProgressSince?: string;
    blockedByCount?: number; labelIds?: string[]; assigneeIds?: string[];
  }>;
  edges: Array<{ id: string; sourceCardId: string; targetCardId: string; kind: "blocks" | "relates_to" }>;
  boards: Array<{ id: string; name: string }>;
  lists: Array<{ id: string; name: string }>;
  labels: Array<{ id: string; name: string }>;
  people: Array<{ userId: string; displayName: string }>;
  truncated: boolean;
};

/** Ids reachable from `start` over `next`, nearest first; `start` itself is left out. */
function reachableCardIds(start: string, next: Map<string, string[]>): string[] {
  const seen = new Set([start]);
  const order: string[] = [];
  let frontier = [start];
  while (frontier.length) {
    const ring: string[] = [];
    for (const id of frontier) {
      for (const other of next.get(id) ?? []) {
        if (seen.has(other)) continue;
        seen.add(other);
        order.push(other);
        ring.push(other);
      }
    }
    frontier = ring;
  }
  return order;
}

/**
 * The web map's response reshaped for a model: names inlined from the lookups so no follow-up reads
 * are needed, and blockers that are not on the map counted per card. The API already left out cards
 * the caller cannot open, so nothing here can reveal more than the response did.
 */
function dependencyGraphForAgents(graph: DependencyGraphWire, focusCardId: string | undefined) {
  const names = (rows: Array<{ id: string; name: string }>) => new Map(rows.map((row) => [row.id, row.name]));
  const boardNames = names(graph.boards);
  const listNames = names(graph.lists);
  const labelNames = names(graph.labels);
  const people = new Map(graph.people.map((person) => [person.userId, person.displayName]));
  const completed = new Set(graph.cards.filter((card) => card.completedAt).map((card) => card.id));
  const blockers = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  const related = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, value: string) => map.set(key, [...(map.get(key) ?? []), value]);
  for (const edge of graph.edges) {
    if (edge.kind === "blocks") {
      push(blockers, edge.targetCardId, edge.sourceCardId);
      push(dependents, edge.sourceCardId, edge.targetCardId);
    } else {
      push(related, edge.sourceCardId, edge.targetCardId);
      push(related, edge.targetCardId, edge.sourceCardId);
    }
  }
  const cards = graph.cards.map((card) => {
    const openBlockerCount = card.blockedByCount ?? 0;
    // blockedByCount includes blockers on boards the caller cannot open and ones past the map's edge.
    const offMapBlockerCount = openBlockerCount - (blockers.get(card.id) ?? []).filter((id) => !completed.has(id)).length;
    return {
      id: card.id,
      key: card.key,
      title: card.title,
      url: card.url,
      boardId: card.boardId,
      boardName: boardNames.get(card.boardId) ?? null,
      listName: listNames.get(card.listId) ?? null,
      inScope: card.inScope,
      ...(card.completedAt && { completedAt: card.completedAt }),
      ...(card.startDateLocalDate && { startDateLocalDate: card.startDateLocalDate }),
      ...(card.dueDateLocalDate && { dueDateLocalDate: card.dueDateLocalDate, ...(card.dueDateSlot && { dueDateSlot: card.dueDateSlot }) }),
      ...(card.inProgressSince && { inProgressSince: card.inProgressSince }),
      ...(card.assigneeIds?.length && { assignees: card.assigneeIds.map((userId) => ({ userId, displayName: people.get(userId) ?? null })) }),
      ...(card.labelIds?.length && { labels: card.labelIds.map((id) => labelNames.get(id) ?? id) }),
      ...(openBlockerCount > 0 && { openBlockerCount }),
      ...(offMapBlockerCount > 0 && { offMapBlockerCount }),
    };
  });
  const focus = focusCardId === undefined ? undefined : {
    cardId: focusCardId,
    onMap: graph.cards.some((card) => card.id === focusCardId),
    blockedBy: blockers.get(focusCardId) ?? [],
    blocks: dependents.get(focusCardId) ?? [],
    upstream: reachableCardIds(focusCardId, blockers),
    downstream: reachableCardIds(focusCardId, dependents),
    relatedTo: related.get(focusCardId) ?? [],
  };
  return {
    ...(focus && { focus }),
    cards,
    edges: graph.edges.map(({ sourceCardId, targetCardId, kind }) => ({ sourceCardId, targetCardId, kind })),
    truncated: graph.truncated,
  };
}

type CardListCursor = { boardId: string; listId: string; offset: number };

function encodeCardListCursor(cursor: CardListCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCardListCursor(value: string, boardId: string, listId: string): CardListCursor {
  try {
    const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<CardListCursor>;
    if (
      cursor.boardId !== boardId
      || cursor.listId !== listId
      || !Number.isSafeInteger(cursor.offset)
      || cursor.offset! < 0
    ) {
      validationError("cursor does not match the requested board and list");
    }
    return cursor as CardListCursor;
  } catch (error) {
    if (error instanceof KaneraApiError) throw error;
    validationError("invalid card list cursor");
  }
}

const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
// Text-like types a model can read directly. SVG is text to a model: hosts do not render it as an image.
const TEXT_ATTACHMENT_TYPES = /^(?:text\/|application\/(?:json|xml|x-ndjson|yaml|x-yaml|javascript)$|image\/svg\+xml$|message\/rfc822$)/u;
const TEXT_CHUNK_BYTES = 100_000;

/**
 * Drops a trailing partial UTF-8 sequence from a chunk cut at an arbitrary byte, so pages never end
 * in a replacement character; the dropped bytes start the next page instead.
 */
function completeUtf8Prefix(bytes: Uint8Array): Uint8Array {
  let index = bytes.length - 1;
  let continuation = 0;
  while (index >= 0 && continuation < 3 && (bytes[index]! & 0xc0) === 0x80) {
    index -= 1;
    continuation += 1;
  }
  if (index < 0) return bytes;
  const lead = bytes[index]!;
  const expected = lead >= 0xf0 ? 3 : lead >= 0xe0 ? 2 : lead >= 0xc0 ? 1 : 0;
  return expected > continuation ? bytes.subarray(0, index) : bytes;
}

type PublicAttachment = { id: string; cardId: string; fileName: string; mimeType: string; byteSize: number; thumbnailUrl: string | null; url: string; createdAt: string };

function laneAnchorBody(anchor: z.infer<typeof lanePositionAnchor>):
  { afterItem: z.infer<typeof laneItemReference> | null } | { beforeItem: z.infer<typeof laneItemReference> | null } {
  return anchor.side === "after" ? { afterItem: anchor.item } : { beforeItem: anchor.item };
}

function customFieldValueSchema() {
  return {
    cardId: cardReference,
    fieldId: uuid,
    value: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("text").describe("Text field discriminator."), value: z.string().max(20000).nullable().describe("Text value, or null to clear it.") }),
      z.strictObject({ type: z.literal("number").describe("Number field discriminator."), value: customFieldValueColumns.valueNumber.unwrap().describe("Finite number or decimal string, or null to clear it.") }),
      z.strictObject({ type: z.literal("checkbox").describe("Checkbox field discriminator."), value: z.boolean().nullable().describe("Boolean value, or null to clear it.") }),
      z.strictObject({ type: z.literal("date").describe("Date field discriminator."), value: localDateInput.nullable().describe("YYYY-MM-DD or a phrase such as \"next friday\", or null to clear it.") }),
      z.strictObject({ type: z.literal("url").describe("URL field discriminator."), value: customFieldValueColumns.valueUrl.unwrap().describe("HTTP(S) URL, or null to clear it.") }),
      z.strictObject({ type: z.literal("select").describe("Select field discriminator."), value: z.array(uuid).nullable().describe("Option UUIDs, or null to clear them.") }),
      z.strictObject({ type: z.literal("user").describe("User field discriminator."), value: z.array(uuid).nullable().describe("User UUIDs, or null to clear them.") }),
    ]),
  };
}

function customFieldValueBody(value: ToolArgs<ReturnType<typeof customFieldValueSchema>>["value"]) {
  switch (value.type) {
    case "text": return { valueText: value.value };
    case "number": return { valueNumber: value.value };
    case "checkbox": return { valueCheckbox: value.value };
    case "date": return { valueDate: value.value };
    case "url": return { valueUrl: value.value };
    case "select": return { valueOptionIds: value.value };
    case "user": return { valueUserIds: value.value };
  }
}

const runNow = z.string().trim().max(300).describe("What you are doing right now, e.g. \"Running the API tests\". Overwrites the last one and is never kept.");
const runSteps = z.array(z.object({
  title: z.string().trim().min(1).max(120).describe("A stage a reader would recognise. Keep it unchanged between updates."),
  status: z.enum(["pending", "running", "done", "failed", "skipped"]),
  agent: z.string().trim().min(1).max(80).optional().describe("Subagent doing this step; list it after the step it helps with."),
  detail: z.string().trim().max(200).optional().describe("Short state, e.g. \"13 of 15 checks passed\"."),
})).max(30).describe("The whole plan, usually 3-7 steps, replacing the last one. Set a failed step back to running to record a retry.");

export const registerCardTools = cachedToolGroup((server, ctx) => {
  registerKaneraTool(server, "cards.list", "Get one bounded page of active (unarchived) cards, including completed cards, from exactly one workflow list. Use boards.get first to resolve the list id, then pass nextCursor to continue. Never returns cards from another list or an unbounded card collection. Cards are in board order, top first. Assigned-items-only members see only their assigned cards. A card with open blockers carries blockedByCount (absent means none); prefer cards without it when choosing what to work on, and read cards.get for the blockers themselves.", {
    boardId: uuid.describe("Board containing the requested workflow lists."),
    listId: uuid.describe("Exactly one workflow list id returned by boards.get."),
    cursor: z.string().min(1).optional().describe("Opaque nextCursor returned by the previous page."),
    limit: z.number().int().min(1).max(100).default(25).describe("Maximum cards to return in this page."),
  }, async (a, api) => {
    const offset = a.cursor ? decodeCardListCursor(a.cursor, a.boardId, a.listId).offset : 0;
    const detail = await api.post<{ lists?: Array<{ id?: unknown }>; cards?: Array<{ listId?: unknown }>; cardPage?: { hasMore?: unknown } }>(
      `/api/v1/boards/${a.boardId}/open`,
      undefined,
      { includeCompleted: true, archived: false, listId: a.listId, cardLimit: a.limit, cardOffset: offset },
    );
    if (!detail.lists?.some((list) => list.id === a.listId)) validationError("list does not belong to the requested board");
    const cards = (detail.cards ?? []).filter((card) => card.listId === a.listId);
    const page = cards.slice(0, a.limit);
    const nextOffset = offset + page.length;
    // Pagination and list filtering happen before the MCP result is serialized, so the model can
    // never receive an unrelated list or an unbounded list-sized response.
    return {
      cards: page,
      nextCursor: detail.cardPage?.hasMore === true
        ? encodeCardListCursor({ boardId: a.boardId, listId: a.listId, offset: nextOffset })
        : null,
    };
  }, ctx);
  registerKaneraTool(server, "cards.get", "Read a card detail, including labels, assignees, checklist item descriptions, nested sub-checklists, attachments, linked notes, and relations (blocks / blocked_by / relates_to, plus hiddenBlockerCount for open blockers you cannot open). Checklists are returned flat; a sub-checklist's parentItemId identifies its owning top-level item. For checklist-only work, checklists.get returns a nested tree. Reuse the returned card id as cardId in later calls to skip key resolution. Checklists and items are in display order; attachments newest first. card.recurrence is the repeat rule and nextDate, null when the card does not repeat.", { cardId: cardReference }, async (a, api) =>
    api.get(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/detail`), ctx);
  registerKaneraTool(server, "cards.get_content", `Read checklist and comment content for up to 200 selected cards in one board, avoiding one detail/comment request per card during summaries, audits, and migrations. Best-effort: ids not visible on the board are returned in missingCardIds, and cards whose bounded comment history is incomplete are listed in truncatedCardIds so cards.list_history with include "comments" can page them. Cards return in request order with comments oldest first. ${boardBatchScope}`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
  }, async (a, api) => api.post(`/api/v1/boards/${a.boardId}/cards/content/query`, { cardIds: await resolveCardReferences(api, a.cardIds) }), ctx);
  registerKaneraTool(server, "cards.list_history", "List a card's retained, user-visible history, newest first: comments and activity, or only its comments with include \"comments\". Cursor-paginated (pass nextCursor back with the same include) and accepts a human key such as PROJ-123. Hidden/coalesced no-op activity and activity outside the configured retention window are not returned.", {
    cardId: cardReference,
    include: z.enum(["all", "comments"]).default("all").describe("all: comments and activity; comments: only the comment thread."),
    cursor: z.string().min(1).max(1000).optional().describe("Opaque nextCursor returned by the previous page with the same include."),
    limit: z.number().int().min(1).max(100).default(50),
  }, async (a, api) => api.get(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/${a.include === "comments" ? "comments" : "feed"}`, { cursor: a.cursor, limit: a.limit }), ctx);
  registerKaneraTool(server, "cards.create", "Create a card in one of the board's workflow lists, optionally with labels, assignees, custom-field values, an external reference, a planned start date, and a due date in the same atomic write, plus relations (blocks, blockedBy, relatesTo) added right after it. When filing an alert, supply known fields and its source externalRef here to avoid follow-up writes and extra rate-limit usage. Resolve field and option IDs with boards.get first. For several cards use cards.bulk_create. Works with workspace and standalone boards. Requires board editor access and a write-capable credential.", {
    boardId: uuid,
    listId: uuid.describe("Target workflow list id returned by boards.get."),
    title: z.string().min(1).max(500),
    description: z.string().max(50000).optional(),
    atTop: z.boolean().optional(),
    afterItem: laneItemReference.optional().describe("Create directly after this card or separator in the list. Mutually exclusive with atTop and beforeItem."),
    beforeItem: laneItemReference.optional().describe("Create directly before this card or separator in the list. Mutually exclusive with atTop and afterItem."),
    ...newCardFields,
    relations: newCardRelations,
    idempotencyKey: uuid.optional().describe("Stable UUID reused when retrying this create after an ambiguous failure."),
  }, async (a, api) => {
    // Resolve every reference before creating, so a mistyped key rejects the call without leaving
    // a card behind that the agent then retries into a duplicate.
    const refs = [...new Set(Object.values(a.relations ?? {}).flat())];
    const resolved = new Map(refs.length ? (await resolveCardReferences(api, refs)).map((id, index) => [refs[index]!, id]) : []);
    const card = await api.post<{ id: string } & Record<string, unknown>>(`/api/v1/boards/${a.boardId}/lists/${a.listId}/cards`, compactBody({
      title: a.title,
      description: a.description,
      atTop: a.atTop,
      afterItem: a.afterItem,
      beforeItem: a.beforeItem,
      labelIds: a.labelIds,
      customFields: a.customFields,
      externalRef: a.externalRef,
      assigneeIds: a.assigneeIds,
      startDateLocalDate: a.startDateLocalDate,
      dueDateLocalDate: a.dueDateLocalDate,
      dueDateSlot: a.dueDateSlot,
    }));
    const planned = plannedRelations(a.relations, (ref) => resolved.get(ref)!);
    if (!planned.length) return card;
    return { ...card, relations: newCardRelationsResult(card.id, await addCardRelations(api, card.id, planned)) };
  }, ctx);
  registerKaneraTool(server, "cards.bulk_create", `Create up to ${BULK_CREATE_CARDS_MAX} cards on one board in one call, each with its own list, labels, assignees, custom-field values, external reference, start date, due date and relations (blocks, blockedBy, relatesTo, to existing cards or to other cards in the call by {item: i}); cards append to the bottom of their list in the order given. Every card is validated first, so one bad label, assignee, list, custom field, external reference or card reference rejects the whole call and names cards[i]. Use this to lay out a plan; to seed cards while creating a workspace, use workspaces.create's cards. ${boardBatchScope} Requires board editor access and a write-capable credential. Prefer including all known metadata in each item, relations included, over create-then-set calls. Each card commits atomically; the batch is not a single transaction, and relations are added after every card exists. This is not idempotent; do not retry after an ambiguous success.`, {
    boardId: uuid,
    cards: z.array(z.strictObject({
      listId: uuid.describe("Target workflow list id returned by boards.get."),
      title: z.string().min(1).max(500).describe("Card title."),
      description: z.string().max(50000).optional().describe("Markdown card description."),
      ...newCardFields,
      relations: bulkNewCardRelations,
    })).min(1).max(BULK_CREATE_CARDS_MAX),
  }, async (a, api) => {
    // Check batch indexes and resolve existing-card references before creating anything, so a bad
    // reference rejects the whole call the way a bad label does.
    const existingRefs = new Set<string>();
    for (const [index, card] of a.cards.entries()) {
      for (const [key, refs] of Object.entries(card.relations ?? {})) {
        for (const ref of refs ?? []) {
          if (typeof ref === "string") existingRefs.add(ref);
          else if (ref.item >= a.cards.length) validationError(`cards[${index}].relations.${key}: item ${ref.item} is outside this call's ${a.cards.length} cards`);
          else if (ref.item === index) validationError(`cards[${index}].relations.${key}: a card cannot relate to itself`);
        }
      }
    }
    const refs = [...existingRefs];
    const resolved = new Map(refs.length ? (await resolveCardReferences(api, refs)).map((id, index) => [refs[index]!, id]) : []);
    const result = await api.post<{ created: number; cards: ({ id: string } & Record<string, unknown>)[] }>(
      `/api/v1/boards/${a.boardId}/cards/bulk/create`,
      { cards: a.cards.map(({ relations: _relations, ...card }) => compactBody(card)) },
    );
    if (!a.cards.some((card) => card.relations)) return result;
    const relations: ReturnType<typeof newCardRelationsResult>[] = [];
    let stopped = false;
    for (const [index, input] of a.cards.entries()) {
      const cardId = result.cards[index]?.id;
      if (!cardId) continue;
      const planned = plannedRelations(input.relations, (ref) => typeof ref === "string" ? resolved.get(ref)! : result.cards[ref.item]!.id);
      if (!planned.length) continue;
      // Once a credential or server failure stops one card's adds, the rest would fail the same way.
      const outcome: Awaited<ReturnType<typeof addCardRelations>> = stopped
        ? { added: [], failed: [], notAttempted: planned, firstError: undefined, stopped }
        : await addCardRelations(api, cardId, planned);
      stopped ||= outcome.stopped;
      relations.push(newCardRelationsResult(cardId, outcome));
    }
    return relations.length ? { ...result, relations } : result;
  }, ctx);
  registerKaneraTool(server, "cards.update", "Update one or more card content fields. The required changes object cannot be empty. Archived cards are read-only; unarchive with cards.archive first. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    changes: cardUpdateChanges,
  }, async (a, api) => api.patch(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}`, a.changes), ctx);
  registerKaneraTool(server, "cards.move", "Move or reorder a card using one explicit before/after anchor. Use the typed item form to position it relative to either a card or separator; the card-only id form remains supported. A null anchor means the top for side \"after\" and the bottom for side \"before\". Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    listId: uuid,
    anchor: z.union([lanePositionAnchor, positionAnchor]).describe("Typed card-or-separator anchor, or the legacy card-only anchor shape."),
  }, async (a, api) => api.post(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/move`, {
    listId: a.listId,
    ...("item" in a.anchor
      ? laneAnchorBody(a.anchor)
      : a.anchor.side === "after" ? { afterCardId: a.anchor.id } : { beforeCardId: a.anchor.id }),
  }), ctx);
  registerKaneraTool(server, "cards.duplicate", "Copy a card, optionally into another editable board and list. Requires board editor access at the source and destination. This is not idempotent; do not retry after an ambiguous success.", {
    cardId: cardReference,
    boardId: uuid.optional().describe("Destination board; defaults to the source board."),
    listId: uuid.optional().describe("Defaults to the source list, or across workspaces a uniquely same-named list (else required)."),
    atTop: z.boolean().optional().describe("Same-list copies go after the source; cross-board copies go to the top."),
  }, async (a, api) => api.post(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/duplicate`, { boardId: a.boardId, listId: a.listId, atTop: a.atTop }), ctx);
  registerKaneraTool(server, "cards.move_to_board", "Move a card to another board in the same standard workspace. Standalone boards have no valid destination. The card is placed at the top of the destination list, and card or checklist assignees who cannot be assigned on the destination board are unassigned. Requires editor access to both boards and a write-capable credential.", {
    cardId: cardReference,
    boardId: uuid.describe("Destination board id. Must be in the same workspace."),
    listId: uuid.optional().describe("Destination list; defaults to the card's current list (lists are shared across the workspace)."),
  }, async (a, api) => api.post(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/move-to-board`, { boardId: a.boardId, listId: a.listId }), ctx);
  registerKaneraTool(server, "cards.archive", "Archive or unarchive a card. Requires board editor access and a write-capable credential.", { cardId: cardReference, archived: z.boolean().default(true) }, async (a, api) =>
    api.patch(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/archive`, { archived: a.archived }), ctx);
  registerKaneraTool(server, "cards.set_completion", "Mark a card complete or incomplete; completion is distinct from archiving. Requires board editor access and a write-capable credential.", { cardId: cardReference, completed: z.boolean() }, async (a, api) =>
    api.patch(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/completion`, { completed: a.completed }), ctx);
  registerKaneraTool(server, "cards.bulk_set_completion", `Mark up to 200 selected cards complete or incomplete in one board. Returns changed cards and skipped archived card ids. ${boardBatchScope} Requires board editor access and a write-capable credential.`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
    completed: z.boolean(),
  }, async (a, api) => api.patch(`/api/v1/boards/${a.boardId}/cards/bulk/completion`, { cardIds: await resolveCardReferences(api, a.cardIds), completed: a.completed }), ctx);
  registerKaneraTool(server, "cards.bulk_set_due_date", `Set or clear one due date on up to 200 selected cards in a board. Returns changed cards and skipped archived card ids. ${boardBatchScope} Requires board editor access and a write-capable credential.`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
    dueDateLocalDate: localDateInput.nullable(),
    dueDateSlot: dueDateSlot.nullable().optional(),
  }, async (a, api) => api.patch(`/api/v1/boards/${a.boardId}/cards/bulk/due-date`, { cardIds: await resolveCardReferences(api, a.cardIds), dueDateLocalDate: a.dueDateLocalDate, dueDateSlot: a.dueDateSlot }), ctx);
  registerKaneraTool(server, "cards.bulk_patch_labels", `Add or remove labels on up to 200 selected cards in a board. Returns the number changed, changed card ids, and skipped archived card ids. ${boardBatchScope} Requires board editor access and a write-capable credential.`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
    mode: z.enum(["add", "remove"]),
    labelIds: z.array(uuid).min(1),
  }, async (a, api) => api.patch(`/api/v1/boards/${a.boardId}/cards/bulk/labels`, { cardIds: await resolveCardReferences(api, a.cardIds), mode: a.mode, labelIds: a.labelIds }), ctx);
  registerKaneraTool(server, "cards.bulk_patch_assignees", `Add or remove assignees on up to 200 selected cards in a board. Returns the number changed, changed card ids, and skipped archived card ids. ${boardBatchScope} Requires board editor access and a write-capable credential.`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
    mode: z.enum(["add", "remove"]),
    userIds: z.array(uuid).min(1),
  }, async (a, api) => api.patch(`/api/v1/boards/${a.boardId}/cards/bulk/assignees`, { cardIds: await resolveCardReferences(api, a.cardIds), mode: a.mode, userIds: a.userIds }), ctx);
  registerKaneraTool(server, "cards.bulk_move", `Move up to 200 selected active cards to one workflow list in their board. Returns moved cards and skipped archived card ids. ${boardBatchScope} Requires board editor access and a write-capable credential.`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
    listId: uuid,
  }, async (a, api) => api.post(`/api/v1/boards/${a.boardId}/cards/bulk/move`, { cardIds: await resolveCardReferences(api, a.cardIds), listId: a.listId }), ctx);
  registerKaneraTool(server, "cards.bulk_archive", `Archive up to 200 selected cards in one board. This is destructive and cannot bulk-unarchive. Returns archived cards. ${boardBatchScope} Requires board editor access and a write-capable credential.`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
  }, async (a, api) => api.patch(`/api/v1/boards/${a.boardId}/cards/bulk/archive`, { cardIds: await resolveCardReferences(api, a.cardIds), archived: true }), ctx);
  registerKaneraTool(server, "cards.bulk_duplicate", `Duplicate up to 200 selected active cards, optionally to another editable board and list. This is not idempotent; do not retry after an ambiguous success. ${boardBatchScope} Requires board editor access at the source and destination.`, {
    boardId: uuid.describe("Source board id."),
    cardIds: z.array(cardReference).min(1).max(200),
    targetBoardId: uuid.optional(),
    listId: uuid.optional(),
  }, async (a, api) => api.post(`/api/v1/boards/${a.boardId}/cards/bulk/duplicate`, { cardIds: await resolveCardReferences(api, a.cardIds), boardId: a.targetBoardId, listId: a.listId }), ctx);
  registerKaneraTool(server, "cards.bulk_set_custom_field", `Set, fill, add, remove, or clear one custom field on up to 200 selected cards. add/remove are for multi-value select/user fields only, which cannot use setAll/fillEmpty; fillEmpty skips cards with a value. Returns changed values/card ids and skipped archived card ids. ${boardBatchScope} Requires board editor access and a write-capable credential.`, {
    boardId: uuid,
    cardIds: z.array(cardReference).min(1).max(200),
    fieldId: uuid,
    mode: z.enum(["setAll", "fillEmpty", "add", "remove", "clear"]),
    valueText: z.string().max(20000).nullable().optional(),
    valueNumber: customFieldValueColumns.valueNumber,
    valueCheckbox: z.boolean().nullable().optional(),
    valueDate: localDateInput.nullable().optional(),
    valueUrl: customFieldValueColumns.valueUrl,
    valueOptionIds: z.array(uuid).nullable().optional(),
    valueUserIds: z.array(uuid).nullable().optional(),
  }, async (a, api) => api.patch(`/api/v1/boards/${a.boardId}/cards/bulk/custom-fields`, {
    cardIds: await resolveCardReferences(api, a.cardIds),
    fieldId: a.fieldId,
    mode: a.mode,
    valueText: a.valueText,
    valueNumber: a.valueNumber,
    valueCheckbox: a.valueCheckbox,
    valueDate: a.valueDate,
    valueUrl: a.valueUrl,
    valueOptionIds: a.valueOptionIds,
    valueUserIds: a.valueUserIds,
  }), ctx);
  registerKaneraTool(server, "lists.set_card_completion", "Mark every active card in one workspace list complete or incomplete. This applies on every board in the workspace that uses the list, not only boardId, which is used for the access check. Restricted (assigned-items-only) members affect only their assigned cards. Returns the number changed. Requires board editor access and a write-capable credential.", {
    boardId: uuid,
    listId: uuid,
    completed: z.boolean(),
  }, (a, api) => api.post(`/api/v1/boards/${a.boardId}/lists/${a.listId}/cards/completion`, { completed: a.completed }), ctx);
  registerKaneraTool(server, "lists.move_cards", "Move every active card from one workflow list to another on exactly one board, placing them at the top of the target list in their original order. Restricted (assigned-items-only) members move only their assigned cards. Requires board editor access and a write-capable credential.", {
    sourceListId: uuid,
    targetListId: uuid,
    boardId: uuid,
  }, (a, api) => api.post(`/api/v1/lists/${a.sourceListId}/cards/move`, { targetListId: a.targetListId, boardId: a.boardId }), ctx);
  registerKaneraTool(server, "lists.reorder_items", "Reorder cards and separators inside one board's list in one call, as if each listed item were dragged to the top in turn: they lead in the given order; other items stay put. Does not reorder workflow lists themselves. Cards record no activity or automations; separators record a move. Restricted (assigned-items-only) members may list only their assigned cards. Requires board editor access and a write-capable credential.", {
    boardId: uuid,
    listId: uuid.describe("Workflow-list UUID returned by boards.get."),
    items: z.array(z.strictObject({
      type: z.enum(["card", "separator"]).describe("Kind of board-lane item."),
      id: z.string().trim().min(1).describe("Card UUID, key such as PROJ-123, or card URL; separator UUID."),
    }).refine((item) => item.type === "card" ? isCardReference(item.id) : uuid.safeParse(item.id).success, {
      message: "a card id must be a card UUID, key or URL; a separator id must be a UUID",
    })).min(1).max(200).describe("New order, top first; each item once."),
  }, async (a, api) => {
    const resolveCard = cardReferenceResolver(api);
    const items = await Promise.all(a.items.map(async (item) => ({
      type: item.type,
      id: item.type === "card" ? await resolveCard(item.id) : item.id,
    })));
    return api.post(`/api/v1/boards/${a.boardId}/lists/${a.listId}/reorder`, { items });
  }, ctx);
  registerKaneraTool(server, "lists.archive_cards", "Archive every active card in one workflow list on exactly one board. Restricted (assigned-items-only) members archive only their assigned cards. This is destructive and requires board editor access with a write-capable credential.", {
    listId: uuid,
    boardId: uuid,
  }, (a, api) => api.patch(`/api/v1/lists/${a.listId}/cards/archive`, { boardId: a.boardId }), ctx);
  registerKaneraTool(server, "separators.create", "Create a titled, optionally colored separator in one board/list's mixed card lane. Supply an anchor for an exact initial position; omit it to append at the bottom. Separators belong to the board even though workflow lists are workspace-scoped. Requires board editor access and a write-capable credential.", {
    boardId: uuid,
    listId: uuid.describe("Workflow-list UUID returned by boards.get."),
    title: separatorTitle.optional(),
    color: separatorColor.optional(),
    anchor: lanePositionAnchor.optional().describe("Optional exact initial position relative to a card or separator; omit to append at the bottom."),
  }, (a, api) => api.post(`/api/v1/boards/${a.boardId}/lists/${a.listId}/separators`, {
    title: a.title,
    color: a.color,
    ...(a.anchor ? laneAnchorBody(a.anchor) : {}),
  }), ctx);
  registerKaneraTool(server, "separators.update", "Change a board separator's title and/or color. Requires board editor access and a write-capable credential.", {
    separatorId: uuid,
    changes: separatorChanges,
  }, (a, api) => api.patch(`/api/v1/separators/${a.separatorId}`, a.changes), ctx);
  registerKaneraTool(server, "separators.move", "Move or reorder a board separator within any workflow list in the same workspace, anchored to a card, another separator, or a list edge. Requires board editor access and a write-capable credential.", {
    separatorId: uuid,
    listId: uuid.describe("Destination workflow-list UUID returned by boards.get."),
    anchor: lanePositionAnchor,
  }, (a, api) => api.post(`/api/v1/separators/${a.separatorId}/move`, {
    listId: a.listId,
    ...laneAnchorBody(a.anchor),
  }), ctx);
  registerKaneraTool(server, "separators.delete", "Delete a board separator without deleting or moving any cards. This is destructive and requires board editor access with a write-capable credential.", {
    separatorId: uuid,
  }, (a, api) => api.delete(`/api/v1/separators/${a.separatorId}`), ctx);
  registerKaneraTool(server, "cards.set_assignees", "Replace all assignees on a card. Requires board editor access and a write-capable credential.", { cardId: cardReference, userIds: z.array(uuid).max(100) }, async (a, api) =>
    api.put(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/assignees`, { userIds: a.userIds }), ctx);
  registerKaneraTool(server, "cards.set_labels", "Replace all labels on a card. Requires board editor access and a write-capable credential.", { cardId: cardReference, labelIds: z.array(uuid).max(100) }, async (a, api) =>
    api.put(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/labels`, { labelIds: a.labelIds }), ctx);
  registerKaneraTool(server, "cards.set_relations", "Add or remove dependencies between cards in the same workspace. direction reads from cardId's side: blocks (cardId blocks each other card), blocked_by (each other card blocks cardId), relates_to (no order). Open blockers keep a card Blocked until completed, archived or unlinked. The first open blocker triggers card_blocked automations and card.blocked MCP events; clearing the last triggers card_unblocked and card.unblocked. Reopening or restoring a blocker can block the dependent again. Adding is idempotent; blocking cycles and completed blockers are rejected. Changes commit per card: refused ones appear in failed beside final relations; successful removals appear in removedCardIds. If the final read fails, addedCardIds or removedCardIds preserve successes beside relationsUnavailable. A batch errors when every attempted change is refused. Requires editor access to cardId and to any card that becomes blocked, read access to other cards, and a write-capable credential. Removal matches visible relations; absent or hidden ones appear in notFoundCardIds and are left alone.", {
    cardId: cardReference,
    direction: z.enum(CARD_RELATION_DIRECTIONS),
    otherCardIds: z.union([cardReference, z.array(cardReference).min(1).max(50)]).describe("One card reference or up to 50."),
    remove: z.boolean().default(false).describe("Remove these relations instead of adding them."),
  }, async (a, api) => {
    const cardId = await resolveCardReference(api, a.cardId);
    const otherIds = await resolveCardReferences(api, Array.isArray(a.otherCardIds) ? a.otherCardIds : [a.otherCardIds]);
    if (a.remove) {
      const before = await api.get<{ relations: { id: string; direction: string; card: { id: string } }[]; hiddenBlockerCount: number }>(`/api/v1/cards/${cardId}/relations`);
      const missing: string[] = [];
      // Different references can resolve to the same card. Delete each relation once, and retain
      // missing cards even if a later rate limit prevents the remaining visible removals.
      const candidates = [...new Set(otherIds)].flatMap((otherId) => {
        const relation = before.relations.find((candidate) => candidate.card.id === otherId && candidate.direction === a.direction);
        if (!relation) {
          missing.push(otherId);
          return [];
        }
        return [{ cardId: otherId, relationId: relation.id }];
      });
      if (!candidates.length) return { ...before, notFoundCardIds: missing };

      const removedCardIds: string[] = [];
      const failed: { cardId: string; status: number; code: string; message: string }[] = [];
      const notAttemptedCardIds: string[] = [];
      let firstError: KaneraApiError | undefined;
      for (const [index, candidate] of candidates.entries()) {
        try {
          await api.delete(`/api/v1/cards/${cardId}/relations/${candidate.relationId}`);
          removedCardIds.push(candidate.cardId);
        } catch (error) {
          if (!(error instanceof KaneraApiError)) throw error;
          // Another caller may have removed it since the read; the requested state already holds.
          if (error.status === 404) {
            missing.push(candidate.cardId);
            continue;
          }
          firstError ??= error;
          failed.push({ cardId: candidate.cardId, status: error.status, code: error.code, message: error.message });
          if (error.status === 401 || error.status === 429 || error.status >= 500) {
            notAttemptedCardIds.push(...candidates.slice(index + 1).map((remaining) => remaining.cardId));
            break;
          }
        }
      }
      if (!removedCardIds.length && firstError) throw firstError;
      const partial = {
        ...(removedCardIds.length ? { removedCardIds } : {}),
        ...(missing.length ? { notFoundCardIds: missing } : {}),
        ...(failed.length ? { failed } : {}),
        ...(notAttemptedCardIds.length ? { notAttemptedCardIds } : {}),
      };
      try {
        const after = await api.get<Record<string, unknown>>(`/api/v1/cards/${cardId}/relations`);
        return { ...after, ...partial };
      } catch (error) {
        // Removals already committed and may have triggered unblocked automations. A failed read
        // must not hide them, just as a later refused deletion must not hide earlier successes.
        if (!(error instanceof KaneraApiError)) throw error;
        return { ...partial, relationsUnavailable: { status: error.status, code: error.code, message: error.message } };
      }
    }
    // The refusals (cycle, completed blocker, no access) come back per card beside the final
    // relations. Only when nothing was added is the whole call an error.
    const outcome = await addCardRelations(api, cardId, otherIds.map((otherId) => ({ direction: a.direction, otherId })));
    if (outcome.added.length === 0 && outcome.firstError) throw outcome.firstError;
    const failed = outcome.failed.map(({ direction: _direction, ...failure }) => failure);
    const notAttemptedCardIds = outcome.notAttempted.map((relation) => relation.otherId);
    const partial = { ...(failed.length ? { failed } : {}), ...(notAttemptedCardIds.length ? { notAttemptedCardIds } : {}) };
    try {
      const after = await api.get<Record<string, unknown>>(`/api/v1/cards/${cardId}/relations`);
      return { ...after, ...partial };
    } catch (error) {
      // The read shares the credential's rate limit with the adds that just ran, so it can fail
      // right after a 429 stopped the batch. The adds are committed either way: report them by id
      // rather than turning the whole call into an error that hides them.
      if (!(error instanceof KaneraApiError)) throw error;
      return { addedCardIds: otherIds.filter((otherId) => !failed.some((entry) => entry.cardId === otherId) && !notAttemptedCardIds.includes(otherId)), ...partial, relationsUnavailable: { status: error.status, code: error.code, message: error.message } };
    }
  }, ctx);
  registerKaneraTool(server, "cards.dependency_graph", "Map blocking chains across boards: what blocks a card and what it holds up, or what is blocked on a board or workspace. Pass exactly one of cardId, boardId, workspaceId. Walks blocks relations both ways through open cards you can open; completed blockers appear but are not walked past. Cards you cannot open are never shown: openBlockerCount still counts them, offMapBlockerCount counts open blockers missing from the map. sourceCardId blocks targetCardId. With cardId, focus gives direct (blockedBy, blocks) and transitive (upstream, downstream) ids, nearest first; onMap is false if that card is completed, archived or unrelated. Max 400 cards (truncated).", {
    cardId: cardReference.optional().describe("Card UUID, key such as PROJ-123, or URL to map around."),
    boardId: uuid.optional().describe("Map this board's dependent cards and their chains."),
    workspaceId: uuid.optional().describe("Map this workspace's dependent cards."),
  }, async (a, api) => {
    if ([a.cardId, a.boardId, a.workspaceId].filter((value) => value !== undefined).length !== 1) {
      validationError("pass exactly one of cardId, boardId or workspaceId");
    }
    const cardId = a.cardId === undefined ? undefined : await resolveCardReference(api, a.cardId);
    const scope = cardId ? { cardIds: [cardId] } : a.boardId ? { boardId: a.boardId } : { workspaceId: a.workspaceId };
    return dependencyGraphForAgents(await api.post<DependencyGraphWire>("/api/v1/cards/dependency-graph", scope), cardId);
  }, ctx);
  registerKaneraTool(server, "cards.set_custom_field_value", "Set or clear one custom-field value on a card. Requires board editor access and a write-capable credential.", customFieldValueSchema(), async (a, api) =>
    api.put(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/custom-fields/${a.fieldId}`, customFieldValueBody(a.value)), ctx);
  registerKaneraTool(server, "comments.add", `Publish a comment to authorised board users, optionally linking card attachments already uploaded for that comment. Write naturally and concisely for everyone on the card (often non-developers) in readable Markdown with blank lines between paragraphs; keep local developer caveats in chat rather than on a shared card. ${MENTION_SYNTAX} This may send notifications and configured webhook deliveries; deleting the comment cannot retract deliveries. Requires board editor access and a write-capable credential. This is not idempotent; do not retry after an ambiguous success.`, {
    cardId: cardReference,
    body: z.string().min(1).max(20000).describe("Readable Markdown comment for people on the card, up to 20,000 characters. Separate paragraphs with blank lines; mention a member as @[Display Name](kanera-user:<userId>) when they need to act."),
    attachmentIds: z.array(uuid).max(100).optional(),
  }, async (a, api) => api.post(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/comments`, { body: a.body, attachmentIds: a.attachmentIds }), ctx);
  registerKaneraTool(server, "runs.start", "Start a live run showing an agent-working chip on the card. Required before carrying out card work: read the card, check runs.list for overlap, retain runId and the original list ID/name/meaning, and cards.move to the board's active list. Pass steps when the work has more than one stage. Keep progress current with runs.update; finish with an outcome comment and appropriate list movement. Runs never move cards automatically. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    title: z.string().trim().min(1).max(200).describe("Short description of the work, e.g. \"Implementing OAuth refresh\"."),
    summary: z.string().trim().max(4000).optional().describe("Optional opening note, kept in the run's log."),
    now: runNow.optional(),
    steps: runSteps.optional(),
    externalUrl: z.url().max(2000).optional().describe("Where a person can watch or resume this work: a pull request, session log, or chat thread."),
  }, async (a, api) => api.post(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/agent-runs`, { title: a.title, summary: a.summary, now: a.now, steps: a.steps, externalUrl: a.externalUrl }), ctx);
  registerKaneraTool(server, "runs.update", "Update your run at least every 10 minutes. To check in, send only runId, or now to say what is happening; neither adds to the card's history. Send steps when a step starts, finishes, fails or is retried. Send summary only for a milestone: a result, decision, problem or change of plan. Never send elapsed time or \"still running\" as a summary, because every summary is kept. Use blocked only when a person must answer or act, with summary saying exactly what you need from them; while waiting for a machine, CI or another job, stay running and say so in now. Set running on resume; succeeded/failed/cancelled permanently end it. Before finishing, comments.add a concise, plain-language outcome comment for everyone on the card (plus brief technical details only when useful). In the closing summary, clearly summarise what actually happened and what is next in plain language so a reader can see what was done at a glance. Re-read cards.get and boards.get before moving; choose the list reflecting actual state without assuming names, auto-restoring the original list, or choosing by order/inProgress alone; if unclear, leave the list unchanged and ask. Runs never move/complete cards; verify saved tracking. Requires board editor access and write credentials.", {
    runId: uuid,
    status: z.enum(["running", "blocked", "succeeded", "failed", "cancelled"]).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().max(4000).nullable().optional().describe("Milestone kept in card history, or when closing, a clear plain-language summary of what actually happened and what is next. Null clears it."),
    now: runNow.nullable().optional(),
    steps: runSteps.optional(),
    externalUrl: z.url().max(2000).nullable().optional(),
  }, (a, api) => api.patch(`/api/v1/agent-runs/${a.runId}`, { status: a.status, title: a.title, summary: a.summary, now: a.now, steps: a.steps, externalUrl: a.externalUrl }), ctx);
  registerKaneraTool(server, "runs.list", "List a card's agent runs: live (running or blocked) by default; includeEnded adds ended and stalled runs. Check before starting work so two agents do not run the same card; a stalled run may still be resumed by its agent. Newest first.", {
    cardId: cardReference,
    includeEnded: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(50),
  }, async (a, api) => api.get(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/agent-runs`, { includeEnded: a.includeEnded, limit: a.limit }), ctx);
  registerKaneraTool(server, "feedback.report", "Kanera Cloud only: report a Kanera error you could not work around, a missing capability, or a suggestion to the Kanera team, with steps and the exact error. Not for messaging members. Emailed with the user's name, email and organisation; omit secrets and private project content unless the user agreed. Max 10 per user per hour.", {
    kind: z.enum(["error", "improvement", "other"]),
    summary: z.string().trim().min(1).max(200).describe("One line; the email subject."),
    details: z.string().trim().min(1).max(8000),
    tool: z.string().trim().min(1).max(100).optional().describe("Tool involved, e.g. cards.move."),
    agent: z.string().trim().min(1).max(200).optional().describe("Agent/host and model."),
  }, (a, api) => api.post("/api/v1/feedback", { kind: a.kind, summary: a.summary, details: a.details, tool: a.tool, agent: a.agent }), ctx);
  registerKaneraTool(server, "comments.delete", "Delete one comment. Authors may delete their own comments, including ones their agents posted; workspace or organisation admins may delete any comment on boards they manage. This is destructive; use only after an explicit request and, for migrations, after verifying the destination. Requires board editor access and a write-capable credential.", {
    commentId: uuid,
  }, (a, api) => api.delete(`/api/v1/comments/${a.commentId}`), ctx);
  registerKaneraTool(server, "comments.update", "Replace the text of a comment authored by the acting user, optionally linking newly uploaded card attachments. Requires board editor access and a write-capable credential.", {
    commentId: uuid,
    body: z.string().min(1).max(20000),
    attachmentIds: z.array(uuid).max(100).optional(),
  }, (a, api) => api.patch(`/api/v1/comments/${a.commentId}`, { body: a.body, attachmentIds: a.attachmentIds }), ctx);
  registerKaneraTool(server, "comments.set_reaction", "Idempotently add or remove the connected user's reaction on another person's comment. Requires board editor access and a write-capable credential.", {
    commentId: uuid,
    type: reactionType,
    active: z.boolean(),
  }, (a, api) => a.active
    ? api.post(`/api/v1/comments/${a.commentId}/reactions`, { type: a.type })
    : api.delete(`/api/v1/comments/${a.commentId}/reactions/${encodeURIComponent(a.type)}`), ctx);
  registerKaneraTool(server, "cards.add_attachment", "Upload one small file to a card. MCP request limits cap fileBase64 at roughly 512 KiB decoded; for a file on local disk or anything larger, use cards.create_upload_link. For a new comment attachment, set source=comment and then include the returned attachment id in comments.add; commentId may link it directly to an existing owned comment. A card's first image becomes its cover if it has none. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    fileName: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(1).max(255),
    fileBase64,
    source: z.enum(["description", "attachment", "comment"]).default("attachment"),
    commentId: uuid.optional(),
  }, async (a, api) => {
    if (a.commentId && a.source !== "comment") validationError("commentId can only be used when source is comment");
    return api.upload(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/attachments`, {
      fileName: a.fileName,
      mimeType: a.mimeType,
      bytes: decodeBase64File(a.fileBase64),
    }, { source: a.source, commentId: a.commentId });
  }, ctx);
  registerKaneraTool(server, "cards.delete_attachment", "Delete a card attachment. If it is the cover, Kanera selects the next eligible image cover. This is destructive and requires board editor access with a write-capable credential.", {
    cardId: cardReference,
    attachmentId: uuid,
  }, async (a, api) => api.delete(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/attachments/${a.attachmentId}`), ctx);
  registerKaneraTool(server, "cards.create_upload_link", "Attach a local file (screenshot, log) to a card without base64: returns a single-use uploadUrl valid 15 minutes; run the returned curl with the file path. The PUT response is the attachment; a failed PUT still uses the link. Type comes from mimeType or the extension; logs are stored as text. maxBytes is the plan's per-file limit. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    fileName: z.string().trim().min(1).max(255).describe("Stored name with extension, e.g. shot.png."),
    mimeType: z.string().trim().min(1).max(255).optional().describe("Omit to infer from fileName."),
    source: z.enum(["attachment", "description", "comment"]).default("attachment"),
    commentId: uuid.optional().describe("Your comment to link; needs source=comment."),
  }, async (a, api) => api.post(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/attachments/upload-links`, compactBody({
    fileName: a.fileName,
    mimeType: a.mimeType,
    source: a.source,
    commentId: a.commentId,
  })), ctx);
  registerKaneraTool(server, "cards.get_attachment", "Read a card attachment's contents. PNG, JPEG, GIF, and WebP return as an image you can see (a downscaled JPEG when the original is too large); text, Markdown, CSV, JSON, logs, email, and SVG return as UTF-8 text in 100 KB pages (pass nextOffset to continue). PDF, Office, audio, video, and archives return metadata and a signed url only. Attachment ids come from cards.get.", {
    cardId: cardReference,
    attachmentId: uuid,
    offset: z.number().int().min(0).default(0).describe("Byte offset for text pages; use the previous nextOffset."),
  }, async (a, api) => {
    const cardId = await resolveCardReference(api, a.cardId);
    let found: PublicAttachment;
    try {
      found = await api.get<PublicAttachment>(`/api/v1/cards/${cardId}/attachments/${a.attachmentId}`);
    } catch (error) {
      if (error instanceof KaneraApiError && error.status === 404) {
        throw new KaneraApiError(404, "NOT_FOUND", "attachment not found on this card; read cards.get for attachment ids");
      }
      throw error;
    }
    const attachment = { id: found.id, cardId: found.cardId, fileName: found.fileName, mimeType: found.mimeType, byteSize: found.byteSize, createdAt: found.createdAt, url: found.url };
    const contentPath = `/api/v1/cards/${cardId}/attachments/${found.id}/content`;

    if (INLINE_IMAGE_TYPES.has(found.mimeType)) {
      // Base64 inflates by 4/3; keep the whole result inside the same output budget as JSON tools.
      const maxImageBytes = Math.floor(env.MCP_TOOL_OUTPUT_MAX_BYTES * 0.75) - 8_192;
      const variants = found.byteSize <= maxImageBytes ? ["original"] : found.thumbnailUrl ? ["cover", "thumbnail"] : [];
      for (const variant of variants) {
        let image;
        try {
          image = await api.download(contentPath, { query: { variant } });
        } catch (error) {
          // Older images may predate the cover derivative; fall through to the thumbnail.
          if (error instanceof KaneraApiError && error.status === 404 && variant === "cover") continue;
          throw error;
        }
        if (image.bytes.byteLength > maxImageBytes) continue;
        const summary = { attachment, kind: "image", variant, returnedMimeType: variant === "original" ? found.mimeType : "image/jpeg", returnedBytes: image.bytes.byteLength };
        return new RawToolResult({
          content: [
            { type: "text", text: JSON.stringify(summary) },
            { type: "image", data: Buffer.from(image.bytes).toString("base64"), mimeType: summary.returnedMimeType },
          ],
          structuredContent: summary,
        });
      }
      return { attachment, kind: "image", readable: false, message: "The image is too large to return inline and has no downscaled copy; open the signed url instead." };
    }

    if (TEXT_ATTACHMENT_TYPES.test(found.mimeType)) {
      if (a.offset >= found.byteSize) return { attachment, kind: "text", offset: a.offset, nextOffset: null, totalBytes: found.byteSize, text: "" };
      const chunk = await api.download(contentPath, { range: { start: a.offset, end: a.offset + TEXT_CHUNK_BYTES - 1 } });
      const totalBytes = chunk.totalBytes ?? found.byteSize;
      const more = a.offset + chunk.bytes.byteLength < totalBytes;
      const bytes = more ? completeUtf8Prefix(chunk.bytes) : chunk.bytes;
      const nextOffset = more ? a.offset + bytes.byteLength : null;
      return { attachment, kind: "text", offset: a.offset, nextOffset, totalBytes, text: new TextDecoder("utf-8").decode(bytes) };
    }

    return { attachment, kind: "binary", readable: false, message: `${found.mimeType} cannot be returned inline; share or open the signed url.` };
  }, ctx);
  registerKaneraTool(server, "cards.set_cover", "Set one existing image attachment as a card's cover, or pass null to remove the cover. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    attachmentId: uuid.nullable(),
  }, async (a, api) => api.patch(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/cover`, { attachmentId: a.attachmentId }), ctx);
  registerKaneraTool(server, "cards.set_watching", "Watch or unwatch a card for the connected user; watched card activity reaches their notification inbox. Needs card read access and a write-capable personal credential. Returns their watch and reminder state.", {
    cardId: cardReference,
    watching: z.boolean(),
  }, async (a, api) => {
    const path = `/api/v1/cards/${await resolveCardReference(api, a.cardId)}/watch`;
    return a.watching ? api.put(path, undefined) : api.delete(path);
  }, ctx);
  registerKaneraTool(server, "cards.set_reminder", "Set (replacing any existing) or clear the connected user's private reminder on a card; it notifies them once at remindAt. Needs card read access and a write-capable personal credential. Repeat the resolved time back. Returns their watch and reminder state.", {
    cardId: cardReference,
    remindAt: instantInput.nullable().describe("Future ISO instant, at most 8 weeks out, or phrase like \"friday 3pm\" (a date alone is 09:00); null clears."),
  }, async (a, api) => {
    const path = `/api/v1/cards/${await resolveCardReference(api, a.cardId)}/reminder`;
    return a.remindAt === null ? api.delete(path) : api.put(path, { remindAt: a.remindAt });
  }, ctx);
  registerKaneraTool(server, "cards.set_recurrence", "Make a card repeat, or replace its whole repeat rule (omitted options return to their defaults). Each new card copies this one, unticked and with its dates moved; comments and attachments are not copied. Repeat the returned pattern and nextDate back to the user. cards.get shows the rule as card.recurrence. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
    repeat: z.string().trim().min(1).max(100).describe(`How often: ${REPEAT_PHRASE_FORMS}. Without a day it uses the card's due date, else its start date, else today.`),
    mode: z.enum(["schedule", "completion"]).default("schedule").describe("schedule: create each card on its date. completion: create the next one when this card is completed, due that long after; repeat then names no day, e.g. \"every 2 weeks\"."),
    workingDaysOnly: z.boolean().default(false).describe("Move weekend dates to Monday."),
    skipIfOpen: z.boolean().default(false).describe("schedule mode: skip a date while the last card is still open."),
    endsAfter: z.number().int().min(1).max(999).optional().describe("Stop after creating this many cards."),
    endsOn: localDateInput.optional().describe("Last date to create a card for, YYYY-MM-DD or a phrase. Not with endsAfter."),
    listId: uuid.optional().describe("List for new cards; defaults to the current rule's list, else the card's."),
  }, async (a, api) => {
    if (a.endsAfter !== undefined && a.endsOn !== undefined) validationError("Use either endsAfter or endsOn, not both");
    const phrase = parseRepeatPhrase(a.repeat);
    if (!phrase) validationError(`repeat: could not read "${a.repeat}". Use ${REPEAT_PHRASE_FORMS}`);
    if (a.mode === "completion" && !phrase.every) validationError(`repeat: "${a.repeat}" names a day, but completion mode counts from the day the card is completed. Use e.g. "every 2 weeks", or mode "schedule" with skipIfOpen`);
    const cardId = await resolveCardReference(api, a.cardId);
    let anchor = "";
    if (a.mode !== "completion" && phrase.needsAnchor) {
      const { card } = await api.get<{ card: { dueDateLocalDate: string | null; startDateLocalDate: string | null } }>(`/api/v1/cards/${cardId}/detail`);
      anchor = card.dueDateLocalDate ?? card.startDateLocalDate ?? (await userDateContext(api)).today;
    }
    return api.put(`/api/v1/cards/${cardId}/recurrence`, {
      pattern: a.mode === "completion" ? phrase.every : phrase.pattern(anchor),
      mode: a.mode,
      workingDaysOnly: a.workingDaysOnly,
      skipIfOpen: a.skipIfOpen,
      ends: a.endsAfter !== undefined ? { type: "after", count: a.endsAfter } : a.endsOn !== undefined ? { type: "on", date: a.endsOn } : { type: "never" },
      ...(a.listId ? { listId: a.listId } : {}),
    });
  }, ctx);
  registerKaneraTool(server, "cards.clear_recurrence", "Stop a card repeating; cards already created stay. The rule sits on the latest card of a series, which the returned currentCard names when it is not this one. Requires board editor access and a write-capable credential.", {
    cardId: cardReference,
  }, async (a, api) => api.delete(`/api/v1/cards/${await resolveCardReference(api, a.cardId)}/recurrence`), ctx);
  registerKaneraTool(server, "notifications.list", "Poll the connected user's notification inbox forward: replies, @mentions, assignments, and changes on cards they watch or are assigned, which includes every card their agent created. Call without since for the latest rows as a baseline, then pass the returned cursor as since on each later poll (repeat while hasMore) to get only what is new, oldest first. Rows appear a few seconds after the event. Notifications caused by this connection's own writes are left out unless includeSelf is true. Reading does not mark anything read. Needs a personal credential.", {
    since: z.string().min(1).max(200).optional().describe("Opaque cursor from the previous call; omit on the first poll."),
    limit: z.number().int().min(1).max(100).default(50),
    includeSelf: z.boolean().default(false).describe("Also return notifications this connection caused itself."),
  }, (a, api) => api.get("/api/v1/notifications", { since: a.since, limit: a.limit, includeSelf: a.includeSelf }), ctx);
  registerKaneraTool(server, "reminders.list", "List the connected user's card reminders, soonest first, with card key, title, and link. The reminder.due event fires when one is due.", {
    status: z.enum(["pending", "all"]).default("pending").describe("all also includes delivered reminders."),
  }, (a, api) => api.get("/api/v1/reminders", { status: a.status }), ctx);
});
