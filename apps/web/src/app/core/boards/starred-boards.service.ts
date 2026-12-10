import { Injectable, computed, inject, signal } from "@angular/core";
import type { StarredBoardsResponse } from "@kanera/shared/dto";
import { ApiClient } from "../api/api.client";
import { ToastService } from "../../shared/toast.service";

/**
 * The signed-in user's starred boards, in their chosen order.
 *
 * Holds the server's ordered id list; the shell resolves ids against the boards its directory knows
 * and drops the rest, which is how stars from another organisation stay out of this one's sidebar.
 * Every write is optimistic so the star fills and the sidebar row appears on the click, and rolls
 * back with a toast on failure. The server answers each write (and every other session's write,
 * through `board:stars:changed`) with the whole list, so the last settled answer always wins.
 */
@Injectable({ providedIn: "root" })
export class StarredBoardsService {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);

  readonly boardIds = signal<string[]>([]);
  private readonly starredSet = computed(() => new Set(this.boardIds()));
  /**
   * Writes still in flight. Echoes that land meanwhile describe a state from before a later click,
   * so applying them would flicker a star off and back on; the final response settles it instead.
   */
  private pendingWrites = 0;
  private latestServerIds: string[] | null = null;

  isStarred(boardId: string): boolean {
    return this.starredSet().has(boardId);
  }

  /** The directory's authoritative list, from a shell load. */
  setFromDirectory(boardIds: string[]): void {
    if (this.pendingWrites > 0) {
      this.latestServerIds = boardIds;
      return;
    }
    this.boardIds.set(boardIds);
  }

  /** Another session (or this one's echo) changed the stars. */
  applyServerChange(boardIds: string[]): void {
    this.setFromDirectory(boardIds);
  }

  clear(): void {
    this.boardIds.set([]);
    this.latestServerIds = null;
  }

  toggle(boardId: string, boardName: string): Promise<void> {
    return this.isStarred(boardId) ? this.unstar(boardId, boardName) : this.star(boardId, boardName);
  }

  star(boardId: string, boardName: string): Promise<void> {
    if (this.isStarred(boardId)) return Promise.resolve();
    return this.write(
      [...this.boardIds(), boardId],
      () => this.api.put<StarredBoardsResponse>(`/boards/${boardId}/star`, {}),
      $localize`:Toast when starring a board fails:Couldn't star ${boardName}:board:. Please try again.`,
    );
  }

  unstar(boardId: string, boardName: string): Promise<void> {
    if (!this.isStarred(boardId)) return Promise.resolve();
    return this.write(
      this.boardIds().filter((id) => id !== boardId),
      () => this.api.delete<StarredBoardsResponse>(`/boards/${boardId}/star`),
      $localize`:Toast when unstarring a board fails:Couldn't unstar ${boardName}:board:. Please try again.`,
    );
  }

  /**
   * `visibleOrder` is the new order of the stars on screen. Stars this organisation cannot show keep
   * their slots in the full list, the same permutation the server applies, so switching organisation
   * never finds them shuffled.
   */
  reorder(visibleOrder: string[]): Promise<void> {
    const visible = new Set(visibleOrder);
    let next = 0;
    const optimistic = this.boardIds().map((id) => visible.has(id) ? visibleOrder[next++]! : id);
    return this.write(
      optimistic,
      () => this.api.put<StarredBoardsResponse>("/me/starred-boards/order", { boardIds: visibleOrder }),
      $localize`:Toast when saving the starred boards order fails:Couldn't save the order of your starred boards. Please try again.`,
    );
  }

  private async write(optimistic: string[], request: () => Promise<StarredBoardsResponse>, errorMessage: string): Promise<void> {
    const previous = this.boardIds();
    this.boardIds.set(optimistic);
    this.pendingWrites += 1;
    try {
      this.latestServerIds = (await request()).boardIds;
    } catch {
      // Roll back to what the server last said, or to before this click if it has said nothing since.
      this.latestServerIds ??= previous;
      this.toast.error(errorMessage, "star-off");
    } finally {
      this.pendingWrites -= 1;
      if (this.pendingWrites === 0 && this.latestServerIds) {
        this.boardIds.set(this.latestServerIds);
        this.latestServerIds = null;
      }
    }
  }
}
