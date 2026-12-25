import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import { Injectable, inject, signal } from "@angular/core";
import type { ColorToken } from "@kanera/shared/colors";
import type { DeletionImpactResponse } from "@kanera/shared/dto";
import type { List } from "@kanera/shared/schema";
import { ApiClient } from "../../../core/api/api.client";
import { icu } from "../../../core/i18n/icu";
import { moveAnchorBody, reorderByIndex } from "../../../shared/reorder";
import { WorkspaceSettingsContext } from "../workspace-settings.context";

@Injectable()
export class ListsSettingsService {
  private readonly api = inject(ApiClient);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly lists = this.ctx.lists;
  readonly isStandalone = this.ctx.isStandalone;
  readonly progressSettingsEnabled = this.ctx.progressSettingsEnabled;
  readonly workspaceEntityNameMaxLength = this.ctx.workspaceEntityNameMaxLength;
  readonly deletionPreviewKey = this.ctx.deletionPreviewKey;

  readonly newList = signal("");
  readonly newListIcon = signal<string | null>(null);
  readonly newListColor = signal<ColorToken | null>(null);
  readonly editingListId = signal<string | null>(null);
  readonly editingListName = signal("");

  async addList(e: Event): Promise<void> {
    e.preventDefault();
    const name = this.newList().trim();
    if (!name) return;
    await this.api.post<List>(`/workspaces/${this.ctx.workspaceId()}/lists`, {
      name,
      icon: this.newListIcon() ?? "list",
      color: this.newListColor() ?? undefined,
    });
    this.newList.set("");
    this.newListIcon.set(null);
    this.newListColor.set(null);
  }

  async updateListStyle(id: string, patch: { icon?: string | null; color?: string | null; inProgress?: boolean }): Promise<void> {
    const list = await this.api.patch<List>(`/lists/${id}`, patch);
    this.lists.update((items) => items.map((l) => (l.id === id ? list : l)));
  }

  async archiveList(id: string): Promise<void> {
    const list = this.lists().find((l) => l.id === id);
    if (!list || this.deletionPreviewKey()) return;
    this.deletionPreviewKey.set(`list:${id}`);
    try {
      const { cardCount } = await this.api.get<DeletionImpactResponse>(`/lists/${id}/deletion-impact`);
      this.ctx.deferDelete({
        message:
          cardCount > 0
            ? icu($localize`:Undo toast:{count, plural, one {List "{list}" and # card deleted.} other {List "{list}" and # cards deleted.}}`, { count: cardCount, list: list.name })
            : $localize`:Undo toast:List "${list.name}:list:" deleted.`,
        icon: "trash",
        hide: () => this.lists.update((items) => items.filter((l) => l.id !== id)),
        restore: () => this.lists.update((items) => this.ctx.insertBack(items, list, (l) => l.position)),
        request: () => this.api.delete(`/lists/${id}`),
      });
    } finally {
      this.deletionPreviewKey.set(null);
    }
  }

  startEditList(list: List): void {
    this.editingListId.set(list.id);
    this.editingListName.set(list.name);
  }

  cancelEditList(): void {
    this.editingListId.set(null);
  }

  async saveListName(id: string): Promise<void> {
    const name = this.editingListName().trim();
    this.editingListId.set(null);
    if (!name) return;
    const current = this.lists().find((l) => l.id === id);
    if (!current || name === current.name) return;
    const list = await this.api.patch<List>(`/lists/${id}`, { name });
    this.lists.update((items) => items.map((l) => (l.id === id ? list : l)));
  }

  async dropList(event: CdkDragDrop<List[]>): Promise<void> {
    const move = reorderByIndex(this.lists(), event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    this.lists.set(reordered);
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeListId", "afterListId");
    await this.api.post(`/lists/${moved.id}/move`, body);
  }
}
