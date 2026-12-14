import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import { Injectable, computed, inject, signal } from "@angular/core";
import type { ColorToken } from "@kanera/shared/colors";
import type { DeletionImpactResponse } from "@kanera/shared/dto";
import type { Board, BoardGroup } from "@kanera/shared/schema";
import { ApiClient } from "../../../core/api/api.client";
import { AuthService } from "../../../core/auth/auth.service";
import { icu } from "../../../core/i18n/icu";
import { ConfirmService } from "../../../shared/confirm.service";
import { moveAnchorBody, reorderByIndex } from "../../../shared/reorder";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { sortBoardGroups, sortBoards } from "../workspace-settings.types";

@Injectable()
export class BoardsSettingsService {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly workspaceId = this.ctx.workspaceId;
  readonly accentColor = this.ctx.accentColor;
  readonly boardList = this.ctx.boardList;
  readonly boardTileSummaries = this.ctx.boardTileSummaries;
  readonly boardGroups = this.ctx.boardGroups;
  readonly managingBoardAccessId = this.ctx.managingBoardAccessId;
  readonly canManageBoardAccess = this.ctx.canManageBoardAccess;
  readonly currentUserId = this.ctx.currentUserId;
  readonly ownerClientId = this.ctx.ownerClientId;
  readonly effectiveFeatures = this.ctx.effectiveFeatures;
  readonly generalSettingsError = this.ctx.generalSettingsError;
  readonly progressBoardSaving = this.ctx.progressBoardSaving;
  readonly deletionPreviewKey = this.ctx.deletionPreviewKey;
  readonly workspaceEntityNameMaxLength = this.ctx.workspaceEntityNameMaxLength;

  readonly newBoardGroupTitle = signal("");
  readonly editingBoardGroupId = signal<string | null>(null);
  readonly editingBoardGroupTitle = signal("");
  readonly newBoardName = signal("");
  readonly editingBoardId = signal<string | null>(null);
  readonly editingBoardName = signal("");

  readonly boardLimitReached = computed(() => {
    const max = this.auth.maxBoards();
    return max !== null && this.boardList().length >= max;
  });

  openBoardAccess(boardId: string): void {
    this.managingBoardAccessId.update((current) => (current === boardId ? null : boardId));
  }

  closeBoardAccess(boardId: string): void {
    this.managingBoardAccessId.update((current) => (current === boardId ? null : current));
  }

  updateBoardInProgress(id: string, enabled: boolean, input?: HTMLInputElement): Promise<void> {
    return this.ctx.updateBoardInProgress(id, enabled, input);
  }

  async createBoardGroup(e: Event): Promise<void> {
    e.preventDefault();
    const title = this.newBoardGroupTitle().trim();
    if (!title) return;
    const group = await this.api.post<BoardGroup>(`/workspaces/${this.workspaceId()}/board-groups`, { title });
    this.boardGroups.update((groups) => sortBoardGroups([...groups.filter((g) => g.id !== group.id), group]));
    this.newBoardGroupTitle.set("");
  }

  startEditBoardGroup(group: BoardGroup): void {
    this.editingBoardGroupId.set(group.id);
    this.editingBoardGroupTitle.set(group.title);
  }

  cancelEditBoardGroup(): void {
    this.editingBoardGroupId.set(null);
  }

  async saveBoardGroupTitle(id: string): Promise<void> {
    const title = this.editingBoardGroupTitle().trim();
    this.editingBoardGroupId.set(null);
    if (!title) return;
    const current = this.boardGroups().find((g) => g.id === id);
    if (!current || current.title === title) return;
    const group = await this.api.patch<BoardGroup>(`/board-groups/${id}`, { title });
    this.boardGroups.update((groups) => sortBoardGroups(groups.map((g) => (g.id === id ? group : g))));
  }

  async deleteBoardGroup(id: string): Promise<void> {
    const group = this.boardGroups().find((g) => g.id === id);
    if (!group) return;
    if (!await this.confirm.open({
      title: $localize`:Confirm dialog title:Delete "${group.title}:group:"?`,
      message: $localize`Boards in this group will move to Ungrouped.`,
    })) return;
    await this.api.delete(`/board-groups/${id}`);
  }

  async dropBoardGroup(event: CdkDragDrop<BoardGroup[]>): Promise<void> {
    const move = reorderByIndex(this.boardGroups(), event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    this.boardGroups.set(reordered);
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeGroupId", "afterGroupId");
    const result = await this.api.post<{ id: string; position: string }>(`/board-groups/${moved.id}/move`, body);
    this.boardGroups.update((groups) => sortBoardGroups(groups.map((g) => (g.id === result.id ? { ...g, position: result.position } : g))));
  }

  async createBoard(e: Event): Promise<void> {
    e.preventDefault();
    if (this.boardLimitReached()) {
      await this.ctx.openUpgradePrompt("board");
      return;
    }
    const name = this.newBoardName().trim();
    if (!name) return;
    const board = await this.api.post<Board>(`/workspaces/${this.workspaceId()}/boards`, { name });
    this.boardList.update((bs) => (bs.some((b) => b.id === board.id) ? bs : sortBoards([...bs, board])));
    this.ctx.upsertGuestBoard(board);
    this.newBoardName.set("");
  }

  async updateBoardGroup(id: string, groupId: string | null): Promise<void> {
    this.boardList.update((bs) => bs.map((b) => (b.id === id ? { ...b, groupId } : b)));
    const board = await this.api.patch<Board>(`/boards/${id}`, { groupId });
    this.boardList.update((bs) => bs.map((b) => (b.id === id ? board : b)));
  }

  startEditBoard(board: Board): void {
    this.editingBoardId.set(board.id);
    this.editingBoardName.set(board.name);
  }

  cancelEditBoard(): void {
    this.editingBoardId.set(null);
  }

  async saveBoardName(id: string): Promise<void> {
    const name = this.editingBoardName().trim();
    this.editingBoardId.set(null);
    if (!name) return;
    const current = this.boardList().find((b) => b.id === id);
    if (!current || name === current.name) return;
    const board = await this.api.patch<Board>(`/boards/${id}`, { name });
    this.boardList.update((bs) => bs.map((b) => (b.id === id ? board : b)));
    this.ctx.updateGuestBoard(board);
  }

  async updateBoardIcon(id: string, icon: string): Promise<void> {
    this.boardList.update((bs) => bs.map((b) => (b.id === id ? { ...b, icon } : b)));
    await this.api.patch<Board>(`/boards/${id}`, { icon });
    this.ctx.guestBoards.update((boards) => boards.map((board) => (board.id === id ? { ...board, icon } : board)));
  }

  async updateBoardColor(id: string, iconColor: ColorToken | null): Promise<void> {
    this.boardList.update((bs) => bs.map((b) => (b.id === id ? { ...b, iconColor } : b)));
    const board = await this.api.patch<Board>(`/boards/${id}`, { iconColor });
    this.boardList.update((bs) => bs.map((b) => (b.id === id ? board : b)));
    this.ctx.updateGuestBoard(board);
  }

  async deleteBoard(id: string): Promise<void> {
    const board = this.boardList().find((b) => b.id === id);
    if (!board || this.deletionPreviewKey()) return;
    this.deletionPreviewKey.set(`board:${id}`);
    try {
      const confirmed = await this.confirm.openAfterLoading(
        {
          title: $localize`:Confirm dialog title:Delete "${board.name}:board:"?`,
          loadingMessage: $localize`Checking how many cards will be deleted...`,
        },
        async () => {
          const { cardCount } = await this.api.get<DeletionImpactResponse>(`/boards/${id}/deletion-impact`);
          return icu($localize`:Confirm dialog:{count, plural, one {# card will also be permanently deleted. Are you sure?} other {# cards will also be permanently deleted. Are you sure?}}`, { count: cardCount });
        },
      );
      if (!confirmed) return;
      await this.api.delete(`/boards/${id}`);
      this.ctx.removeGuestBoard(id);
    } finally {
      this.deletionPreviewKey.set(null);
    }
  }

  async dropBoard(event: CdkDragDrop<Board[]>): Promise<void> {
    const move = reorderByIndex(event.container.data, event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    const replacements = new Map(event.container.data.map((board, index) => [board.id, reordered[index]!]));
    this.boardList.update((boards) => boards.map((board) => replacements.get(board.id) ?? board));
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeBoardId", "afterBoardId");
    const result = await this.api.post<{ id: string; position: string }>(`/boards/${moved.id}/move`, body);
    this.boardList.update((bs) => sortBoards(bs.map((b) => (b.id === result.id ? { ...b, position: result.position } : b))));
    this.ctx.guestBoards.update((boards) => sortBoards(boards.map((board) => (board.id === result.id ? { ...board, position: result.position } : board))));
  }
}
