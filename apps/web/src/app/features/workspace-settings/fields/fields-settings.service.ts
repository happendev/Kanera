import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import { Injectable, computed, inject, signal } from "@angular/core";
import type { ColorToken } from "@kanera/shared/colors";
import type { CustomFieldTypeName } from "@kanera/shared/dto";
import type { WireCustomField, WireCustomFieldOption } from "@kanera/shared/events";
import { ApiClient, ApiError } from "../../../core/api/api.client";
import { moveAnchorBody, reorderByIndex } from "../../../shared/reorder";
import { WorkspaceSettingsContext } from "../workspace-settings.context";

const normalizeCustomFieldName = (name: string) => name.trim().toLocaleLowerCase();

@Injectable()
export class FieldsSettingsService {
  private readonly api = inject(ApiClient);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly fields = this.ctx.fields;
  readonly isStandalone = this.ctx.isStandalone;
  readonly workspaceEntityNameMaxLength = this.ctx.workspaceEntityNameMaxLength;

  readonly newField = signal("");
  readonly newFieldIcon = signal("forms");
  readonly newFieldType = signal<CustomFieldTypeName>("text");
  readonly newFieldAllowMultiple = signal(false);
  readonly newOptionLabel = signal<Record<string, string>>({});
  readonly newOptionColor = signal<Record<string, ColorToken | null>>({});
  readonly editingFieldId = signal<string | null>(null);
  readonly editingFieldName = signal("");
  readonly customFieldError = signal<string | null>(null);

  readonly customFieldValidation = computed(() => {
    const name = this.newField().trim();
    if (!name) return this.customFieldError();
    if (this.hasDuplicateFieldName(name)) {
      return this.isStandalone()
        ? $localize`Custom field names must be unique within this board.`
        : $localize`Custom field names must be unique within this workspace.`;
    }
    return this.customFieldError();
  });

  async addField(e: Event): Promise<void> {
    e.preventDefault();
    const name = this.newField().trim();
    if (!name) return;
    this.customFieldError.set(null);
    if (this.hasDuplicateFieldName(name)) return;
    const type = this.newFieldType();
    const supportsMultiple = type === "select" || type === "user";
    try {
      await this.api.post<WireCustomField>(`/workspaces/${this.ctx.workspaceId()}/custom-fields`, {
        name,
        icon: this.newFieldIcon(),
        type,
        allowMultiple: supportsMultiple ? this.newFieldAllowMultiple() : false,
      });
      this.newField.set("");
      this.newFieldIcon.set("forms");
      this.newFieldType.set("text");
      this.newFieldAllowMultiple.set(false);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        this.customFieldError.set($localize`Custom field names must be unique within a workspace.`);
        return;
      }
      throw error;
    }
  }

  startEditField(field: WireCustomField): void {
    this.editingFieldId.set(field.id);
    this.editingFieldName.set(field.name);
  }

  cancelEditField(): void {
    this.editingFieldId.set(null);
  }

  async saveFieldName(id: string): Promise<void> {
    const name = this.editingFieldName().trim();
    this.editingFieldId.set(null);
    if (!name) return;
    const current = this.fields().find((f) => f.id === id);
    if (!current || name === current.name) return;
    try {
      const field = await this.api.patch<WireCustomField>(`/custom-fields/${id}`, { name });
      this.fields.update((items) => items.map((f) => (f.id === id ? field : f)));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        this.customFieldError.set($localize`Custom field names must be unique within a workspace.`);
      } else {
        throw error;
      }
    }
  }

  async toggleFieldShowOnCard(id: string, current: boolean): Promise<void> {
    const field = await this.api.patch<WireCustomField>(`/custom-fields/${id}`, { showOnCard: !current });
    this.fields.update((items) => items.map((f) => (f.id === id ? field : f)));
  }

  async updateFieldIcon(id: string, icon: string): Promise<void> {
    const field = await this.api.patch<WireCustomField>(`/custom-fields/${id}`, { icon });
    this.fields.update((items) => items.map((f) => (f.id === id ? field : f)));
  }

  async toggleFieldAllowMultiple(id: string, current: boolean): Promise<void> {
    const field = await this.api.patch<WireCustomField>(`/custom-fields/${id}`, { allowMultiple: !current });
    this.fields.update((items) => items.map((f) => (f.id === id ? field : f)));
  }

  optionDraft(fieldId: string): string {
    return this.newOptionLabel()[fieldId] ?? "";
  }

  setNewOptionLabel(fieldId: string, value: string): void {
    this.newOptionLabel.update((map) => ({ ...map, [fieldId]: value }));
  }

  optionDraftColor(fieldId: string): ColorToken | null {
    return this.newOptionColor()[fieldId] ?? null;
  }

  setNewOptionColor(fieldId: string, value: ColorToken | null): void {
    this.newOptionColor.update((map) => ({ ...map, [fieldId]: value }));
  }

  async addOption(fieldId: string): Promise<void> {
    const label = (this.newOptionLabel()[fieldId] ?? "").trim();
    if (!label) return;
    await this.api.post<WireCustomFieldOption>(`/custom-fields/${fieldId}/options`, {
      label,
      color: this.optionDraftColor(fieldId),
    });
    this.setNewOptionLabel(fieldId, "");
    this.setNewOptionColor(fieldId, null);
  }

  async renameOption(fieldId: string, optionId: string, label: string): Promise<void> {
    const trimmed = label.trim();
    if (!trimmed) return;
    const current = this.fields().find((f) => f.id === fieldId)?.options.find((o) => o.id === optionId);
    if (!current || current.label === trimmed) return;
    await this.api.patch<WireCustomFieldOption>(`/options/${optionId}`, { label: trimmed });
  }

  async recolorOption(fieldId: string, optionId: string, color: ColorToken | null): Promise<void> {
    this.ctx.applyOptionChange(fieldId, (options) => options.map((o) => (o.id === optionId ? { ...o, color } : o)));
    await this.api.patch<WireCustomFieldOption>(`/options/${optionId}`, { color });
  }

  async deleteOption(fieldId: string, optionId: string): Promise<void> {
    await this.api.delete(`/options/${optionId}`);
    this.ctx.applyOptionChange(fieldId, (options) => options.filter((o) => o.id !== optionId));
  }

  async dropOption(fieldId: string, event: CdkDragDrop<WireCustomFieldOption[]>): Promise<void> {
    const field = this.fields().find((f) => f.id === fieldId);
    if (!field) return;
    const move = reorderByIndex(field.options, event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    this.ctx.applyOptionChange(fieldId, () => reordered);
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeOptionId", "afterOptionId");
    await this.api.post(`/options/${moved.id}/move`, body);
  }

  async archiveField(id: string): Promise<void> {
    const field = this.fields().find((f) => f.id === id);
    if (!field) return;
    this.ctx.deferDelete({
      message: $localize`:Undo toast:Custom field "${field.name}:field:" deleted.`,
      icon: "trash",
      hide: () => this.fields.update((items) => items.filter((f) => f.id !== id)),
      restore: () => this.fields.update((items) => this.ctx.insertBack(items, field, (f) => f.position)),
      request: () => this.api.delete(`/custom-fields/${id}`),
    });
  }

  updateNewField(value: string): void {
    this.customFieldError.set(null);
    this.newField.set(value);
  }

  private hasDuplicateFieldName(name: string): boolean {
    const normalizedName = normalizeCustomFieldName(name);
    return this.fields().some((field) => normalizeCustomFieldName(field.name) === normalizedName);
  }

  async dropField(event: CdkDragDrop<WireCustomField[]>): Promise<void> {
    const move = reorderByIndex(this.fields(), event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    this.fields.set(reordered);
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeFieldId", "afterFieldId");
    await this.api.post(`/custom-fields/${moved.id}/move`, body);
  }
}
