import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import { Injectable, inject, signal } from "@angular/core";
import type { ColorToken } from "@kanera/shared/colors";
import { CARD_LABEL_NAME_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import type { WireCardLabel } from "@kanera/shared/events";
import { ApiClient } from "../../../core/api/api.client";
import { moveAnchorBody, reorderByIndex } from "../../../shared/reorder";
import { WorkspaceSettingsContext } from "../workspace-settings.context";

@Injectable()
export class LabelsSettingsService {
  private readonly api = inject(ApiClient);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly labels = this.ctx.labels;
  readonly labelNameMaxLength = CARD_LABEL_NAME_MAX_LENGTH;
  readonly newLabel = signal("");
  readonly newLabelColor = signal<ColorToken | null>(null);
  readonly editingLabelId = signal<string | null>(null);
  readonly editingLabelName = signal("");

  async addLabel(e: Event): Promise<void> {
    e.preventDefault();
    const name = this.newLabel().trim();
    if (!name) return;
    await this.api.post<WireCardLabel>(`/workspaces/${this.ctx.workspaceId()}/card-labels`, {
      name,
      color: this.newLabelColor() ?? undefined,
    });
    this.newLabel.set("");
    this.newLabelColor.set(null);
  }

  async archiveLabel(id: string): Promise<void> {
    const label = this.labels().find((l) => l.id === id);
    if (!label) return;
    const index = this.labels().indexOf(label);
    this.ctx.deferDelete({
      message: $localize`:Undo toast:Label "${label.name}:label:" deleted.`,
      icon: "trash",
      hide: () => this.labels.update((items) => items.filter((l) => l.id !== id)),
      restore: () => this.labels.update((items) => [...items.slice(0, index), label, ...items.slice(index)]),
      request: () => this.api.delete(`/card-labels/${id}`),
    });
  }

  startEditLabel(label: WireCardLabel): void {
    this.editingLabelId.set(label.id);
    this.editingLabelName.set(label.name);
  }

  cancelEditLabel(): void {
    this.editingLabelId.set(null);
  }

  async saveLabelName(id: string): Promise<void> {
    const name = this.editingLabelName().trim();
    this.editingLabelId.set(null);
    if (!name) return;
    const current = this.labels().find((l) => l.id === id);
    if (!current || name === current.name) return;
    const label = await this.api.patch<WireCardLabel>(`/card-labels/${id}`, { name });
    this.labels.update((items) => items.map((l) => (l.id === id ? label : l)));
  }

  async updateLabelColor(id: string, color: ColorToken | null): Promise<void> {
    const label = await this.api.patch<WireCardLabel>(`/card-labels/${id}`, { color });
    this.labels.update((items) => items.map((l) => (l.id === id ? label : l)));
  }

  async dropLabel(event: CdkDragDrop<WireCardLabel[]>): Promise<void> {
    const move = reorderByIndex(this.labels(), event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    this.labels.set(reordered);
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeLabelId", "afterLabelId");
    await this.api.post(`/card-labels/${moved.id}/move`, body);
  }
}
