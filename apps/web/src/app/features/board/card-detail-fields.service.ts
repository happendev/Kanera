import { Injectable, computed, inject, signal, type Signal } from "@angular/core";
import type { WireBoardMemberUser, WireCard, WireCardSummary, WireCustomFieldOption } from "@kanera/shared/events";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { ApiClient } from "../../core/api/api.client";
import { formatDate } from "../../shared/date-format";
import { PendingCustomFieldIds } from "../../shared/pending-custom-field-ids";
import { BoardState, type AnyCustomField } from "./board-state";
import { captureBoardCustomFieldWrite } from "./custom-field-write";

export interface CardDetailFieldsHost {
  card: Signal<WireCard | WireCardSummary>;
  canEdit: Signal<boolean>;
  customFields: Signal<AnyCustomField[]>;
  customFieldValues: Signal<CardCustomFieldValue[]>;
  members: Signal<WireBoardMemberUser[]>;
}

/**
 * Owns custom-field picker state, indexed option/user lookups, optimistic multi-id writes, and
 * deduplicated text/number/URL/date/checkbox persistence for an open `CardDetailComponent`.
 */
@Injectable()
export class CardDetailFieldsService {
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly customFieldSaveKeys = new Map<string, { saveKey: string }>();
  private readonly pendingFieldIds = new PendingCustomFieldIds();
  private host!: CardDetailFieldsHost;

  // Id of the custom field whose select/user/date picker is currently open (one at a time).
  readonly cfPickerFieldId = signal<string | null>(null);

  readonly customFieldValuesByFieldId = computed(() => {
    const cardId = this.host.card().id;
    return new Map(this.host.customFieldValues()
      .filter((value) => value.cardId === cardId)
      .map((value) => [value.fieldId, value]));
  });

  readonly selectedOptionsByFieldId = computed(() => {
    return new Map(this.host.customFields().map((field) => {
      const optionsById = new Map(("options" in field ? field.options : []).map((option) => [option.id, option]));
      const options = this.optionIdsFor(field.id).flatMap((id) => {
        const option = optionsById.get(id);
        return option ? [option] : [];
      });
      return [field.id, options] as const;
    }));
  });

  readonly selectedUsersByFieldId = computed(() => {
    const members = this.host.members();
    return new Map(this.host.customFields().map((field) => {
      const selectedIds = new Set(this.userIdsFor(field.id));
      return [field.id, members.filter((member) => selectedIds.has(member.userId))] as const;
    }));
  });

  attach(host: CardDetailFieldsHost): void {
    this.host = host;
  }

  optionIdsFor(fieldId: string): string[] {
    return this.pendingFieldIds.value(this.customFieldRequestKey(fieldId), this.valueRow(fieldId)?.valueOptionIds ?? []);
  }

  userIdsFor(fieldId: string): string[] {
    return this.pendingFieldIds.value(this.customFieldRequestKey(fieldId), this.valueRow(fieldId)?.valueUserIds ?? []);
  }

  /** Active options for a field, tolerating the plain CustomField shape (no options). */
  optionsForField(field: AnyCustomField): WireCustomFieldOption[] {
    return "options" in field ? field.options : [];
  }

  async setCheckboxField(field: AnyCustomField, checked: boolean): Promise<void> {
    if (!this.host.canEdit()) return;
    await this.api.put(`/cards/${this.host.card().id}/custom-fields/${field.id}`, { valueCheckbox: checked });
  }

  async setField(field: AnyCustomField, value: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const fieldKey = this.customFieldRequestKey(field.id);
    if (value === "") {
      await this.saveCustomFieldOnce(fieldKey, "delete", () => this.api.delete(`/cards/${this.host.card().id}/custom-fields/${field.id}`));
      return;
    }
    const valueNumber = field.type === "number" ? this.roundNumberFieldValue(value) : value;
    if (valueNumber === null) return;
    await this.saveCustomFieldOnce(
      fieldKey,
      field.type === "number" ? `number:${valueNumber}` : `text:${value}`,
      () => this.api.put(
        `/cards/${this.host.card().id}/custom-fields/${field.id}`,
        field.type === "number" ? { valueNumber } : { valueText: value },
      ),
    );
  }

  async setDateField(field: AnyCustomField, value: string): Promise<void> {
    if (!this.host.canEdit()) return;
    this.cfPickerFieldId.set(null);
    if (!value) {
      await this.api.delete(`/cards/${this.host.card().id}/custom-fields/${field.id}`);
      return;
    }
    await this.api.put(`/cards/${this.host.card().id}/custom-fields/${field.id}`, { valueDate: value });
  }

  async setUrlField(field: AnyCustomField, value: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const fieldKey = this.customFieldRequestKey(field.id);
    const trimmed = value.trim();
    if (!trimmed) {
      await this.saveCustomFieldOnce(fieldKey, "delete", () => this.api.delete(`/cards/${this.host.card().id}/custom-fields/${field.id}`));
      return;
    }
    await this.saveCustomFieldOnce(fieldKey, `url:${trimmed}`, () => this.api.put(`/cards/${this.host.card().id}/custom-fields/${field.id}`, { valueUrl: trimmed }));
  }

  /** Toggle one option on a select field, honouring single vs multi cardinality. */
  async toggleSelectOption(field: AnyCustomField, optionId: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const current = this.optionIdsFor(field.id);
    const allowMultiple = "allowMultiple" in field && field.allowMultiple;
    let next: string[];
    if (allowMultiple) {
      next = current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId];
    } else {
      next = current.includes(optionId) ? [] : [optionId];
      this.cfPickerFieldId.set(null);
    }
    await this.writeIds(field.id, "valueOptionIds", next);
  }

  /** Toggle one user on a user field, honouring single vs multi cardinality. */
  async toggleUserValue(field: AnyCustomField, userId: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const current = this.userIdsFor(field.id);
    const allowMultiple = "allowMultiple" in field && field.allowMultiple;
    let next: string[];
    if (allowMultiple) {
      next = current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId];
    } else {
      next = current.includes(userId) ? [] : [userId];
      this.cfPickerFieldId.set(null);
    }
    await this.writeIds(field.id, "valueUserIds", next);
  }

  async clearCfField(field: AnyCustomField): Promise<void> {
    if (!this.host.canEdit()) return;
    this.cfPickerFieldId.set(null);
    if (field.type === "select" || field.type === "user") {
      await this.writeIds(field.id, field.type === "select" ? "valueOptionIds" : "valueUserIds", []);
      return;
    }
    await this.api.delete(`/cards/${this.host.card().id}/custom-fields/${field.id}`);
  }

  toggleCfPicker(fieldId: string, e: MouseEvent): void {
    e.stopPropagation();
    this.cfPickerFieldId.update((open) => (open === fieldId ? null : fieldId));
  }

  /** A date custom field holds a YYYY-MM-DD day; show it in the viewer's date format. */
  formatFieldDate(value: string): string {
    return formatDate(value, "medium") || value;
  }

  private valueRow(fieldId: string): CardCustomFieldValue | undefined {
    return this.customFieldValuesByFieldId().get(fieldId);
  }

  private async writeIds(fieldId: string, key: "valueOptionIds" | "valueUserIds", ids: string[]): Promise<void> {
    const cardId = this.host.card().id;
    const boardId = this.host.card().boardId;
    await this.pendingFieldIds.write(`${cardId}:${fieldId}`, ids, async (next) => {
      const settle = captureBoardCustomFieldWrite(this.state, cardId, fieldId, boardId);
      if (next.length === 0) {
        await this.api.delete(`/cards/${cardId}/custom-fields/${fieldId}`);
        settle(null);
      } else {
        const value = await this.api.put<CardCustomFieldValue>(`/cards/${cardId}/custom-fields/${fieldId}`, { [key]: next });
        settle(value);
      }
    });
  }

  private customFieldRequestKey(fieldId: string): string {
    return `${this.host.card().id}:${fieldId}`;
  }

  private async saveCustomFieldOnce(fieldKey: string, saveKey: string, save: () => Promise<unknown>): Promise<void> {
    if (this.customFieldSaveKeys.get(fieldKey)?.saveKey === saveKey) return;
    const request = { saveKey };
    this.customFieldSaveKeys.set(fieldKey, request);
    try {
      await save();
    } finally {
      // Only deduplicate overlapping Enter/blur writes. A later realtime edit may legitimately be
      // changed back to this value, so successful writes must not become permanent memo entries.
      if (this.customFieldSaveKeys.get(fieldKey) === request) this.customFieldSaveKeys.delete(fieldKey);
    }
  }

  private roundNumberFieldValue(value: string): string | null {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return null;
    return String(Math.round((parsed + Number.EPSILON) * 100) / 100);
  }
}
