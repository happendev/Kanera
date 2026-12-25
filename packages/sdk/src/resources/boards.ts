import { DIRECTORY_OFFSET_MAX_LIMIT, paginateCursor, paginateOffset, type PageIterator } from "../pagination.js";
import type {
  AccessibleBoard, ActivityEvent, Board, BoardRole, BoardSeparator, Card, CreateBoardInput, CustomField, Label, LaneItemReference, List, Member,
  Uuid, WorkspaceKind,
} from "../types.js";
import type { CallOptions, ResourceContext } from "./base.js";

export interface BoardDetail {
  board: Board;
  lists: List[];
  /** Named `cardLabels`, not `labels`: these are the labels assignable to this board's cards. */
  cardLabels: Label[];
  customFields: CustomField[];
  separators: BoardSeparator[];
  checklistTemplates: unknown[];
  members: Member[];
  workspaceKind: WorkspaceKind;
  workspaceClientId: Uuid;
  /** This credential's authority on the board, after any read-scope downgrade. */
  viewerRole: BoardRole;
  viewerIsWorkspaceAdmin: boolean;
  viewerCanAccessWorkspace: boolean;
  /** Present only when the request asked for cards. Bounded by `cardLimit`. */
  cards?: Card[];
  cardPage?: { hasMore: boolean };
}

export interface OpenBoardOptions extends CallOptions {
  /** Defaults to false. Board detail without cards is the cheap discovery call. */
  includeCards?: boolean;
  includeCompleted?: boolean;
  archived?: boolean;
  /** Restrict returned cards to one workflow list. */
  listId?: Uuid;
  cardLimit?: number;
  cardOffset?: number;
}

export class Boards {
  constructor(private readonly ctx: ResourceContext) {}

  /**
   * Every accessible board: workspace boards, standalone boards, and cross-organisation guest
   * boards. This is the complete directory; the per-workspace listing is not.
   */
  list(options: { limit?: number; offset?: number } & CallOptions = {}): Promise<AccessibleBoard[]> {
    const { limit, offset, ...call } = options;
    return this.ctx.http.get<AccessibleBoard[]>("/api/v1/boards", { ...call, query: { limit, offset } });
  }

  iterate(options: { pageSize?: number } & CallOptions = {}): PageIterator<AccessibleBoard> {
    const { pageSize, ...call } = options;
    return paginateOffset((limit, offset) => this.list({ limit, offset, ...call }), pageSize, DIRECTORY_OFFSET_MAX_LIMIT);
  }

  /**
   * Add a board to a standard workspace. The board shares the workspace's lists, custom fields,
   * labels, and automations. Requires workspace-admin authority; a standalone workspace (kind
   * `board`) owns exactly one board and rejects this call.
   */
  create(workspaceId: Uuid, body: CreateBoardInput, options: CallOptions = {}): Promise<Board> {
    return this.ctx.http.post<Board>(`/api/v1/workspaces/${workspaceId}/boards`, body, options);
  }

  /**
   * Read a board's configuration, and optionally a bounded page of its cards.
   *
   * This is a POST because the endpoint is a read with a request body, not a mutation — it creates
   * nothing and is safe to repeat.
   */
  open(boardId: Uuid, options: OpenBoardOptions = {}): Promise<BoardDetail> {
    const { includeCards, includeCompleted, archived, listId, cardLimit, cardOffset, ...call } = options;
    return this.ctx.http.post<BoardDetail>(`/api/v1/boards/${boardId}/open`, undefined, {
      ...call,
      query: { includeCards: includeCards ?? false, includeCompleted, archived, listId, cardLimit, cardOffset },
    });
  }

  /** Watch a board: activity on all of its cards reaches your notification inbox. Idempotent. */
  watch(boardId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.put<void>(`/api/v1/boards/${boardId}/watch`, undefined, options);
  }

  /** Stop watching a board. Cards you watch individually stay watched. */
  unwatch(boardId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/boards/${boardId}/watch`, options);
  }

  /** One bounded page of cards from exactly one workflow list. */
  async cards(
    boardId: Uuid,
    listId: Uuid,
    options: { limit?: number; offset?: number; includeCompleted?: boolean; archived?: boolean } & CallOptions = {},
  ): Promise<{ cards: Card[]; hasMore: boolean }> {
    const { limit = 50, offset = 0, includeCompleted = true, archived = false, ...call } = options;
    const detail = await this.open(boardId, {
      ...call,
      includeCards: true,
      includeCompleted,
      archived,
      listId,
      cardLimit: limit,
      cardOffset: offset,
    });
    // The board-open response is list-filtered server side, but a defensive filter keeps a future
    // response shape from leaking another list's cards into a call that promised one list.
    const cards = (detail.cards ?? []).filter((card) => card.listId === listId);
    return { cards, hasMore: detail.cardPage?.hasMore ?? false };
  }

  iterateCards(boardId: Uuid, listId: Uuid, options: { pageSize?: number } & CallOptions = {}): PageIterator<Card> {
    const { pageSize = 50, ...call } = options;
    // Board open reports `cardPage.hasMore` itself and caps `cardLimit` at 100, so page on that
    // signal instead of a lookahead row the endpoint would reject at pageSize 100.
    return paginateOffset(async (limit, offset) => {
      const page = await this.cards(boardId, listId, { limit, offset, ...call });
      return { items: page.cards, hasMore: page.hasMore };
    }, pageSize, 100);
  }

  activity(
    boardId: Uuid,
    options: { cursor?: string; limit?: number } & CallOptions = {},
  ): Promise<{ items: ActivityEvent[]; nextCursor: string | null }> {
    const { cursor, limit, ...call } = options;
    return this.ctx.http.get(`/api/v1/boards/${boardId}/activity`, { ...call, query: { cursor, limit } });
  }

  iterateActivity(boardId: Uuid, options: { limit?: number } & CallOptions = {}): PageIterator<ActivityEvent> {
    return paginateCursor((cursor) => this.activity(boardId, { ...options, cursor }));
  }
}

export class Lists {
  constructor(private readonly ctx: ResourceContext) {}

  /** Archive every card in a list. Destructive; there is no bulk unarchive. */
  /**
   * Archive the list's cards. Lists are shared by every board in a workspace, so pass `boardId` to
   * act on one board's cards as a board editor; without it the call needs workspace-admin authority
   * and covers the list on every board.
   */
  archiveCards(listId: Uuid, options: { boardId?: Uuid } & CallOptions = {}): Promise<{ archived: number }> {
    const { boardId, ...call } = options;
    return this.ctx.http.patch(`/api/v1/lists/${listId}/cards/archive`, boardId ? { boardId } : {}, call);
  }

  /** Move the list's cards to another list. `boardId` scopes it to one board, as for {@link archiveCards}. */
  moveCards(listId: Uuid, body: { targetListId: Uuid; boardId?: Uuid }, options: CallOptions = {}): Promise<{ moved: number }> {
    return this.ctx.http.post(`/api/v1/lists/${listId}/cards/move`, body, options);
  }

  setCardCompletion(
    boardId: Uuid,
    listId: Uuid,
    completed: boolean,
    options: CallOptions = {},
  ): Promise<{ updated: number }> {
    return this.ctx.http.post(`/api/v1/boards/${boardId}/lists/${listId}/cards/completion`, { completed }, options);
  }

  /**
   * Reorder one board's lane in a list in one request, as if each listed card and separator were
   * dragged to the top in turn: they lead in this order and items left out stay put. Up to 200 items.
   */
  reorder(
    boardId: Uuid,
    listId: Uuid,
    items: LaneItemReference[],
    options: CallOptions = {},
  ): Promise<ReorderLaneResult> {
    return this.ctx.http.post(`/api/v1/boards/${boardId}/lists/${listId}/reorder`, { items }, options);
  }
}

export interface ReorderLaneResult {
  boardId: Uuid;
  listId: Uuid;
  /** Listed items that moved: all of them, or 0 when the list already started in this order. */
  changed: number;
  /** The listed items in their new order, with their new positions. */
  items: (LaneItemReference & { position: string })[];
}
