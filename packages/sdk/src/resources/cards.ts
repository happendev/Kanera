import { paginateCursor, type PageIterator } from "../pagination.js";
import type {
  Attachment, BulkArchiveResult, BulkCardResult, Card, CardDetail, CardRelation, CardRelationDirection, CardRelations, CardFollowState, CardRecurrenceDetail, CardRecurrenceInput, CardReminderListItem, Checklist, NotificationInboxPage, ChecklistItem, CreatedChecklist, CreatedChecklistItem,
  DependencyGraph, DueDateSlot, LocalDate,
  LaneItemReference, LanePositionAnchor, PositionAnchor, Uuid,
} from "../types.js";
import type { CallOptions, ResourceContext } from "./base.js";

/** Workspace-scoped external identity. Existing identities conflict; mirror: providers are reserved.
 * Requires a write-scoped workspace key or workspace admin access.
 */
export interface CardExternalRefInput {
  provider: string;
  type: string;
  id: string;
}

export interface CreateCardInput {
  title: string;
  description?: string;
  /** Insert at the top of the list. Mutually exclusive with `afterItem` / `beforeItem`. */
  atTop?: boolean;
  /** Insert directly after this card or separator in the list's lane. */
  afterItem?: LaneItemReference | null;
  /** Insert directly before this card or separator in the list's lane. */
  beforeItem?: LaneItemReference | null;
  assigneeIds?: Uuid[];
  labelIds?: Uuid[];
  /** Initial values keyed by workspace field UUID, saved atomically with this card. */
  customFields?: Record<Uuid, CustomFieldValueInput>;
  externalRef?: CardExternalRefInput;
  /**
   * Planned start, date-only. Must be on or before `dueDateLocalDate`; the API rejects a later
   * start (400) and clamps the start when a due date is moved before it.
   */
  startDateLocalDate?: LocalDate;
  dueDateLocalDate?: LocalDate;
  /** Needs `dueDateLocalDate`. */
  dueDateSlot?: DueDateSlot;
}

/** One card of `cards.bulk.create`; it lands at the bottom of `listId` in request order. */
export interface BulkCreateCardInput {
  listId: Uuid;
  title: string;
  description?: string;
  labelIds?: Uuid[];
  /** Initial values keyed by workspace field UUID, saved atomically with this card. */
  customFields?: Record<Uuid, CustomFieldValueInput>;
  externalRef?: CardExternalRefInput;
  assigneeIds?: Uuid[];
  /** Planned start, date-only; on or before `dueDateLocalDate`. */
  startDateLocalDate?: LocalDate;
  dueDateLocalDate?: LocalDate;
  dueDateSlot?: DueDateSlot;
}

/**
 * What `dependencyGraph` maps: one board, one workspace, or specific cards by UUID, key (MKT-42)
 * or URL. Pass a single card to see what blocks it and what it holds up.
 */
export type DependencyGraphScope = { boardId: Uuid } | { workspaceId: Uuid } | { cards: string[] };

export interface UpdateCardInput {
  title?: string;
  description?: string | null;
  /** Planned start, date-only; on or before `dueDateLocalDate`. `null` clears it; clearing the due date keeps it. */
  startDateLocalDate?: LocalDate | null;
  dueDateLocalDate?: LocalDate | null;
  dueDateSlot?: DueDateSlot | null;
}

/** A leaf item inside a sub-checklist: text and completion only. */
export interface NewSubChecklistItemInput {
  text: string;
  completed?: boolean;
}

/** A one-level sub-checklist created under a new top-level item. */
export interface NewSubChecklistInput {
  title: string;
  items?: NewSubChecklistItemInput[];
}

/**
 * A new checklist item. Only `text` is required. Description, assignee, due date, and
 * `subChecklists` apply only to top-level items; items added to a sub-checklist are leaves.
 */
export interface NewChecklistItemInput {
  /** The item's label. Named `text`, not `title` — a checklist's own name is its `title`. */
  text: string;
  description?: string | null;
  completed?: boolean;
  assigneeId?: Uuid | null;
  dueDateLocalDate?: LocalDate | null;
  dueDateSlot?: DueDateSlot | null;
  subChecklists?: NewSubChecklistInput[];
}

export interface CreateChecklistInput {
  title: string;
  /** Create a sub-checklist under this top-level item; its items must then be leaves. */
  parentItemId?: Uuid | null;
  /** Initial items, created atomically in order with server-generated ids. */
  items?: NewChecklistItemInput[];
}

export interface CreateChecklistItemInput extends NewChecklistItemInput {
  /** Optional placement; omit both anchors to append. */
  afterItemId?: Uuid | null;
  beforeItemId?: Uuid | null;
}

export interface ChecklistItemUpdate {
  itemId: Uuid;
  changes: UpdateChecklistItemInput;
}

/** Applies to every item of one checklist. */
export interface UpdateAllChecklistItemsInput {
  assigneeId?: Uuid | null;
  dueDateLocalDate?: LocalDate | null;
  dueDateSlot?: DueDateSlot | null;
}

export interface UpdateChecklistItemInput {
  text?: string;
  description?: string | null;
  completed?: boolean;
  assigneeId?: Uuid | null;
  dueDateLocalDate?: LocalDate | null;
  dueDateSlot?: DueDateSlot | null;
}

export interface MoveCardInput {
  listId: Uuid;
  /**
   * A typed lane anchor can target either a card or separator; the legacy card-only form remains
   * supported. A null anchor means the top for `side: "after"` and the bottom for `side: "before"`.
   */
  anchor: PositionAnchor | LanePositionAnchor;
}

/**
 * A custom field value is written to the column matching the field's type — the API takes
 * `{ valueText: "x" }`, never a bare value. Supply exactly the column for the target field's type;
 * the endpoint rejects a column its type does not store. `null` clears the value.
 */
export interface CustomFieldValueInput {
  valueText?: string | null;
  valueNumber?: number | string | null;
  valueCheckbox?: boolean | null;
  /** Local date, `YYYY-MM-DD`. */
  valueDate?: LocalDate | null;
  valueUrl?: string | null;
  valueOptionIds?: Uuid[] | null;
  valueUserIds?: Uuid[] | null;
}

export class Cards {
  readonly attachments: CardAttachments;
  readonly checklists: Checklists;
  readonly bulk: BulkCards;

  // Assigned in the body, not as field initialisers: class fields run before a parameter property
  // is assigned, so an initialiser referencing `this.ctx` would read undefined.
  constructor(private readonly ctx: ResourceContext) {
    this.attachments = new CardAttachments(ctx);
    this.checklists = new Checklists(ctx);
    this.bulk = new BulkCards(ctx);
  }

  /** Full card detail. `card` accepts a UUID, a key such as `MKT-42`, or a canonical card URL. */
  async get(card: string, options: CallOptions = {}): Promise<CardDetail> {
    return this.ctx.http.get<CardDetail>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/detail`, options);
  }

  /** Resolve a key or URL to the UUID the other methods use, without fetching the card. */
  resolveId(card: string, options: CallOptions = {}): Promise<Uuid> {
    return this.ctx.resolveCard(card, options);
  }

  /** Look up a card by its human key within one organisation, avoiding the cross-org search. */
  byKey(organisationKey: string, cardKey: string, options: CallOptions = {}): Promise<Card> {
    return this.ctx.http.get<Card>(
      `/api/v1/organisations/${encodeURIComponent(organisationKey)}/cards/by-key/${encodeURIComponent(cardKey)}`,
      options,
    );
  }

  create(boardId: Uuid, listId: Uuid, body: CreateCardInput, options: CallOptions = {}): Promise<Card> {
    return this.ctx.http.post<Card>(`/api/v1/boards/${boardId}/lists/${listId}/cards`, body, options);
  }

  async update(card: string, body: UpdateCardInput, options: CallOptions = {}): Promise<Card> {
    return this.ctx.http.patch<Card>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}`, body, options);
  }

  async move(card: string, body: MoveCardInput, options: CallOptions = {}): Promise<Card> {
    const anchorBody = "item" in body.anchor
      ? body.anchor.side === "after" ? { afterItem: body.anchor.item } : { beforeItem: body.anchor.item }
      : body.anchor.side === "after" ? { afterCardId: body.anchor.id } : { beforeCardId: body.anchor.id };
    return this.ctx.http.post<Card>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/move`, {
      listId: body.listId,
      ...anchorBody,
    }, options);
  }

  async moveToBoard(card: string, body: { boardId: Uuid; listId?: Uuid }, options: CallOptions = {}): Promise<Card> {
    return this.ctx.http.post<Card>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/move-to-board`, body, options);
  }

  async duplicate(
    card: string,
    body: { boardId?: Uuid; listId?: Uuid; atTop?: boolean } = {},
    options: CallOptions = {},
  ): Promise<Card> {
    return this.ctx.http.post<Card>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/duplicate`, body, options);
  }

  /** Completion is separate from archiving: a completed card stays on the board. */
  async setCompletion(card: string, completed: boolean, options: CallOptions = {}): Promise<Card> {
    return this.ctx.http.patch<Card>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/completion`, { completed }, options);
  }

  async setArchived(card: string, archived: boolean, options: CallOptions = {}): Promise<Card> {
    return this.ctx.http.patch<Card>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/archive`, { archived }, options);
  }

  /** Replaces the whole set; pass the full list of label ids you want on the card. */
  async setLabels(card: string, labelIds: Uuid[], options: CallOptions = {}): Promise<void> {
    return this.ctx.http.put<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/labels`, { labelIds }, options);
  }

  /** Blocks, blocked-by and relates-to relations you can see, plus a count of hidden open blockers. */
  async listRelations(card: string, options: CallOptions = {}): Promise<CardRelations> {
    return this.ctx.http.get<CardRelations>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/relations`, options);
  }

  /**
   * Relate `card` to `other` in the same workspace. `direction` reads from `card`'s side:
   * `addRelation("API-1", "API-2", "blocks")` means API-1 blocks API-2. Idempotent; a relation that
   * would create a blocking cycle is rejected.
   */
  async addRelation(card: string, other: string, direction: CardRelationDirection, options: CallOptions = {}): Promise<CardRelation> {
    const [cardId, targetCardId] = await Promise.all([this.ctx.resolveCard(card, options), this.ctx.resolveCard(other, options)]);
    return this.ctx.http.post<CardRelation>(`/api/v1/cards/${cardId}/relations`, { targetCardId, direction }, options);
  }

  /**
   * Blocking chains around a scope, across boards: the scope's open cards with relations, every
   * open card that blocks them or that they block (transitively), and completed blockers where a
   * chain reaches them. Cards on boards you cannot open are left out and only counted in
   * `blockedByCount`. Stops at 400 cards and sets `truncated`.
   */
  async dependencyGraph(scope: DependencyGraphScope, options: CallOptions = {}): Promise<DependencyGraph> {
    const body = "cards" in scope
      ? { cardIds: await Promise.all(scope.cards.map((card) => this.ctx.resolveCard(card, options))) }
      : scope;
    return this.ctx.http.post<DependencyGraph>("/api/v1/cards/dependency-graph", body, options);
  }

  /** Remove a relation by its id (from `listRelations` or `get(...).relations`). Either card may remove it. */
  async removeRelation(card: string, relationId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/relations/${relationId}`, options);
  }

  async setAssignees(card: string, userIds: Uuid[], options: CallOptions = {}): Promise<void> {
    return this.ctx.http.put<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/assignees`, { userIds }, options);
  }

  async setCustomField(card: string, fieldId: Uuid, value: CustomFieldValueInput, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.put<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/custom-fields/${fieldId}`, value, options);
  }

  async clearCustomField(card: string, fieldId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/custom-fields/${fieldId}`, options);
  }

  async setCover(card: string, attachmentId: Uuid | null, options: CallOptions = {}): Promise<Card> {
    return this.ctx.http.patch<Card>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/cover`, { attachmentId }, options);
  }

  /** Whether you watch the card, and your reminder on it. Needs a personal key or OAuth connection. */
  async followState(card: string, options: CallOptions = {}): Promise<CardFollowState> {
    return this.ctx.http.get<CardFollowState>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/follow`, options);
  }

  /** Watch a card: its activity reaches your notification inbox. Idempotent. */
  async watch(card: string, options: CallOptions = {}): Promise<CardFollowState> {
    return this.ctx.http.put<CardFollowState>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/watch`, undefined, options);
  }

  /** Stop watching a card. Idempotent; your reminder on it is unaffected. */
  async unwatch(card: string, options: CallOptions = {}): Promise<CardFollowState> {
    return this.ctx.http.delete<CardFollowState>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/watch`, options);
  }

  /** The card's repeat rule and its recent dates. Works from any card of the series. */
  async getRecurrence(card: string, options: CallOptions = {}): Promise<CardRecurrenceDetail> {
    return this.ctx.http.get<CardRecurrenceDetail>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/recurrence`, options);
  }

  /** Make a card repeat, replacing its whole rule. Dates follow the credential owner's time zone. */
  async setRecurrence(card: string, input: CardRecurrenceInput, options: CallOptions = {}): Promise<CardRecurrenceDetail> {
    return this.ctx.http.put<CardRecurrenceDetail>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/recurrence`, input, options);
  }

  /** Stop a card repeating. Cards already created stay. */
  async clearRecurrence(card: string, options: CallOptions = {}): Promise<CardRecurrenceDetail> {
    return this.ctx.http.delete<CardRecurrenceDetail>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/recurrence`, options);
  }

  /**
   * Remind yourself about a card at `remindAt` (a future instant). Replaces and re-arms any reminder
   * you already hold on the card.
   */
  async setReminder(card: string, remindAt: Date | string, options: CallOptions = {}): Promise<CardFollowState> {
    const value = remindAt instanceof Date ? remindAt.toISOString() : remindAt;
    return this.ctx.http.put<CardFollowState>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/reminder`, { remindAt: value }, options);
  }

  /** Clear your reminder on a card, pending or fired. Idempotent. */
  async clearReminder(card: string, options: CallOptions = {}): Promise<CardFollowState> {
    return this.ctx.http.delete<CardFollowState>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/reminder`, options);
  }

  /**
   * Poll your notification inbox forward, oldest first. Omit `since` for the latest rows, then pass
   * each response's `cursor` back as `since` (repeat while `hasMore`). An OAuth agent connection
   * skips notifications its own writes caused unless `includeSelf` is true.
   */
  pollNotifications(options: { since?: string; limit?: number; includeSelf?: boolean } & CallOptions = {}): Promise<NotificationInboxPage> {
    const { since, limit, includeSelf, ...call } = options;
    return this.ctx.http.get<NotificationInboxPage>("/api/v1/notifications", { ...call, query: { since, limit, includeSelf } });
  }

  /** Your reminders, soonest first, on cards you can still read. `all` includes delivered ones. */
  listReminders(options: { status?: "pending" | "all" } & CallOptions = {}): Promise<CardReminderListItem[]> {
    const { status, ...call } = options;
    return this.ctx.http.get<CardReminderListItem[]>("/api/v1/reminders", { ...call, query: { status } });
  }

  /** Comments and activity interleaved, newest first. */
  async history(
    card: string,
    options: { cursor?: string; limit?: number } & CallOptions = {},
  ): Promise<{ items: unknown[]; nextCursor: string | null }> {
    const { cursor, limit, ...call } = options;
    return this.ctx.http.get(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/feed`, { ...call, query: { cursor, limit } });
  }

  iterateHistory(card: string, options: { limit?: number } & CallOptions = {}): PageIterator<unknown> {
    return paginateCursor((cursor) => this.history(card, { ...options, cursor }));
  }

  /**
   * Checklist and comment content for many cards in one board, in one request. Best-effort: ids
   * that are not visible come back in `missingCardIds` rather than failing the whole call.
   */
  async content(
    boardId: Uuid,
    cards: string[],
    options: CallOptions = {},
  ): Promise<{ cards: unknown[]; missingCardIds: Uuid[]; truncatedCardIds: Uuid[] }> {
    const cardIds = await Promise.all(cards.map((card) => this.ctx.resolveCard(card, options)));
    return this.ctx.http.post(`/api/v1/boards/${boardId}/cards/content/query`, { cardIds }, options);
  }
}

export class CardAttachments {
  constructor(private readonly ctx: ResourceContext) {}

  async list(card: string, options: CallOptions = {}): Promise<Attachment[]> {
    return this.ctx.http.get<Attachment[]>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/attachments`, options);
  }

  async add(
    card: string,
    file: Blob | { bytes: Uint8Array; fileName: string; contentType?: string },
    options: CallOptions = {},
  ): Promise<Attachment> {
    return this.ctx.http.upload<Attachment>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/attachments`, file, options);
  }

  async delete(card: string, attachmentId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/attachments/${attachmentId}`, options);
  }
}

export class Checklists {
  constructor(private readonly ctx: ResourceContext) {}

  /** The card's checklists, flat; a sub-checklist names its owning item in `parentItemId`. */
  async list(card: string, query: { checklistId?: Uuid } = {}, options: CallOptions = {}): Promise<{ checklists: Checklist[] }> {
    return this.ctx.http.get(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists`, { ...options, query });
  }

  /** Create a checklist, optionally with its items and their sub-checklists, in one request. */
  async create(card: string, body: CreateChecklistInput, options: CallOptions = {}): Promise<CreatedChecklist> {
    return this.ctx.http.post<CreatedChecklist>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists`, body, options);
  }

  async update(card: string, checklistId: Uuid, body: { title: string }, options: CallOptions = {}): Promise<Checklist> {
    return this.ctx.http.patch<Checklist>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}`, body, options);
  }

  async delete(card: string, checklistId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}`, options);
  }

  async move(card: string, checklistId: Uuid, anchor: PositionAnchor, options: CallOptions = {}): Promise<Checklist> {
    return this.ctx.http.post<Checklist>(
      `/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}/move`,
      anchor.side === "after" ? { afterChecklistId: anchor.id } : { beforeChecklistId: anchor.id },
      options,
    );
  }

  async addItem(card: string, checklistId: Uuid, body: CreateChecklistItemInput, options: CallOptions = {}): Promise<CreatedChecklistItem> {
    return this.ctx.http.post<CreatedChecklistItem>(
      `/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}/items`,
      body,
      options,
    );
  }

  async updateItem(
    card: string,
    checklistId: Uuid,
    itemId: Uuid,
    body: UpdateChecklistItemInput,
    options: CallOptions = {},
  ): Promise<ChecklistItem> {
    return this.ctx.http.patch<ChecklistItem>(
      `/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}/items/${itemId}`,
      body,
      options,
    );
  }

  async deleteItem(card: string, checklistId: Uuid, itemId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(
      `/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}/items/${itemId}`,
      options,
    );
  }

  async moveItem(
    card: string,
    checklistId: Uuid,
    itemId: Uuid,
    anchor: PositionAnchor,
    options: CallOptions = {},
  ): Promise<ChecklistItem> {
    return this.ctx.http.post<ChecklistItem>(
      `/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}/items/${itemId}/move`,
      anchor.side === "after" ? { afterItemId: anchor.id } : { beforeItemId: anchor.id },
      options,
    );
  }

  /** Add several items to one checklist atomically, in order; omit both anchors to append. */
  async addItems(
    card: string,
    checklistId: Uuid,
    items: NewChecklistItemInput[],
    anchor: { afterItemId?: Uuid | null; beforeItemId?: Uuid | null } = {},
    options: CallOptions = {},
  ): Promise<{ items: CreatedChecklistItem[] }> {
    return this.ctx.http.post(
      `/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}/items/batch`,
      { items, ...anchor },
      options,
    );
  }

  /** Update one item by id; the server derives its checklist and requires it to be on the card. */
  async updateItemById(card: string, itemId: Uuid, body: UpdateChecklistItemInput, options: CallOptions = {}): Promise<ChecklistItem> {
    return this.ctx.http.patch<ChecklistItem>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklist-items/${itemId}`, body, options);
  }

  async deleteItemById(card: string, itemId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklist-items/${itemId}`, options);
  }

  /**
   * Apply different changes to selected items on one card in one atomic request. Items are
   * addressed by id alone; results follow request order.
   */
  async updateItems(card: string, updates: ChecklistItemUpdate[], options: CallOptions = {}): Promise<{ items: ChecklistItem[] }> {
    return this.ctx.http.patch(`/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklist-items`, { updates }, options);
  }

  /** Set or clear the same assignee and/or due date on every item of one checklist. */
  async updateAllItems(
    card: string,
    checklistId: Uuid,
    body: UpdateAllChecklistItemsInput,
    options: CallOptions = {},
  ): Promise<{ items: ChecklistItem[] }> {
    return this.ctx.http.patch(
      `/api/v1/cards/${await this.ctx.resolveCard(card, options)}/checklists/${checklistId}/items/bulk`,
      body,
      options,
    );
  }
}

/**
 * Board-scoped batch mutations, capped at 200 cards per call. These exist because the alternative —
 * a request per card — is what makes migrations and cleanups hit rate limits.
 */
export class BulkCards {
  constructor(private readonly ctx: ResourceContext) {}

  private async selection(cards: string[], options: CallOptions): Promise<{ cardIds: Uuid[] }> {
    return { cardIds: await Promise.all(cards.map((card) => this.ctx.resolveCard(card, options))) };
  }

  /**
   * Create up to 50 cards on one board. Every card is validated before any is created; pass an
   * `idempotencyKey` to retry the whole batch safely.
   */
  create(boardId: Uuid, cards: BulkCreateCardInput[], options: CallOptions = {}): Promise<{ created: number; cards: Card[] }> {
    return this.ctx.http.post(`/api/v1/boards/${boardId}/cards/bulk/create`, { cards }, options);
  }

  /** Archive only. The API takes `archived: true` and has no bulk unarchive. */
  async archive(boardId: Uuid, cards: string[], options: CallOptions = {}): Promise<BulkArchiveResult> {
    return this.ctx.http.patch(`/api/v1/boards/${boardId}/cards/bulk/archive`, { ...await this.selection(cards, options), archived: true }, options);
  }

  async setCompletion(boardId: Uuid, cards: string[], completed: boolean, options: CallOptions = {}): Promise<BulkCardResult> {
    return this.ctx.http.patch(`/api/v1/boards/${boardId}/cards/bulk/completion`, { ...await this.selection(cards, options), completed }, options);
  }

  async setDueDate(
    boardId: Uuid,
    cards: string[],
    body: { dueDateLocalDate: LocalDate | null; dueDateSlot?: DueDateSlot | null },
    options: CallOptions = {},
  ): Promise<BulkCardResult> {
    return this.ctx.http.patch(`/api/v1/boards/${boardId}/cards/bulk/due-date`, { ...await this.selection(cards, options), ...body }, options);
  }

  /** One direction per call: the API takes a `mode` plus the ids, not separate add/remove lists. */
  async patchLabels(
    boardId: Uuid,
    cards: string[],
    body: { mode: "add" | "remove"; labelIds: Uuid[] },
    options: CallOptions = {},
  ): Promise<BulkCardResult> {
    return this.ctx.http.patch(`/api/v1/boards/${boardId}/cards/bulk/labels`, { ...await this.selection(cards, options), ...body }, options);
  }

  async patchAssignees(
    boardId: Uuid,
    cards: string[],
    body: { mode: "add" | "remove"; userIds: Uuid[] },
    options: CallOptions = {},
  ): Promise<BulkCardResult> {
    return this.ctx.http.patch(`/api/v1/boards/${boardId}/cards/bulk/assignees`, { ...await this.selection(cards, options), ...body }, options);
  }

  async move(boardId: Uuid, cards: string[], body: { listId: Uuid }, options: CallOptions = {}): Promise<BulkCardResult> {
    return this.ctx.http.post(`/api/v1/boards/${boardId}/cards/bulk/move`, { ...await this.selection(cards, options), ...body }, options);
  }

  async duplicate(
    boardId: Uuid,
    cards: string[],
    body: { boardId?: Uuid; listId?: Uuid } = {},
    options: CallOptions = {},
  ): Promise<BulkCardResult> {
    return this.ctx.http.post(`/api/v1/boards/${boardId}/cards/bulk/duplicate`, { ...await this.selection(cards, options), ...body }, options);
  }

  /**
   * Set one custom field across the selection. `setAll`/`fillEmpty`/`clear` apply to scalar and
   * single-value fields; `add`/`remove` apply to multi-value select and user fields. The endpoint
   * rejects a mode the field's type does not support.
   */
  async setCustomField(
    boardId: Uuid,
    cards: string[],
    body: { fieldId: Uuid; mode: "setAll" | "fillEmpty" | "add" | "remove" | "clear" } & CustomFieldValueInput,
    options: CallOptions = {},
  ): Promise<BulkCardResult> {
    return this.ctx.http.patch(`/api/v1/boards/${boardId}/cards/bulk/custom-fields`, { ...await this.selection(cards, options), ...body }, options);
  }
}
