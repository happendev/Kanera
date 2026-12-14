import type { OnDestroy } from "@angular/core";
import { ElementRef, Injectable, inject, signal } from "@angular/core";
import { CARD_TITLE_MAX_LENGTH, CUSTOM_FIELD_TEXT_MAX_LENGTH, CUSTOM_FIELD_URL_MAX_LENGTH } from "@kanera/shared/card-value-limits";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { ApiClient, apiErrorMessage } from "../../../core/api/api.client";
import { PendingCustomFieldIds } from "../../../shared/pending-custom-field-ids";
import { ToastService } from "../../../shared/toast.service";
import { BoardState } from "../board-state";
import type { DueDateSlotSelection } from "../due-date.util";
import { boardStateCardStore, TABLE_CARD_STORE, type TableCardStore } from "./table-card-store";
import { qualifiedName, TITLE_COLUMN_ID, type EditingCell, type OpenPicker } from "./table-text.util";
import type { AnyCard, AnyCustomField, AnyLabel, AnyMember } from "./table-view.types";

export interface TableCellEditorHost {
  cards: () => AnyCard[];
  assigneesByCard: () => Map<string, AnyMember[]>;
  labelsByCard: () => Map<string, AnyLabel[]>;
  canEditCard: (card: AnyCard) => boolean;
  canEditColumn: (card: AnyCard, col: string) => boolean;
  rowIsLocked: (cardId: string) => boolean;
  consumedBySelection: (card: AnyCard, event: MouseEvent) => boolean;
  columnLabel: (col: string) => string;
  customFieldForColumn: (col: string) => AnyCustomField | null;
  valueFor: (cardId: string, fieldId: string) => CardCustomFieldValue | undefined;
}

/**
 * Owns inline text/number/URL editing, keyboard cell navigation, anchored cell pickers, and card
 * mutations (status moves, assignees, dates, labels, custom fields) for one `BoardTableViewComponent`.
 */
@Injectable()
export class TableCellEditorService implements OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly toasts = inject(ToastService);
  private readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly pendingCustomFieldIds = new PendingCustomFieldIds();
  /**
   * Optimistic writes go to whichever projection is actually rendering these rows. Falls back to
   * the ambient BoardState, so a board page needs no provider; Global Work overrides the token.
   */
  private readonly cardStore: TableCardStore =
    inject(TABLE_CARD_STORE, { optional: true }) ?? boardStateCardStore(this.state, this.api);

  private static nextEditorId = 0;
  readonly editFeedbackId = `table-edit-feedback-${TableCellEditorService.nextEditorId++}`;

  readonly editingCell = signal<EditingCell | null>(null);
  readonly editDraft = signal("");
  readonly editError = signal<string | null>(null);
  readonly editFailed = signal(false);
  readonly savingEdit = signal(false);
  readonly editLabel = signal("");
  readonly openPicker = signal<OpenPicker | null>(null);

  private editOriginal = "";
  private editSave: Promise<boolean> | null = null;
  // A late save must not move focus back after the user has chosen another cell or cancelled.
  private editIntent = 0;
  private destroyed = false;
  private host!: TableCellEditorHost;

  attach(host: TableCellEditorHost): void {
    this.host = host;
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }

  async beginEdit(card: AnyCard, col: string, value: string, event?: MouseEvent): Promise<void> {
    if (event && this.host.consumedBySelection(card, event)) return;
    if (!this.host.canEditColumn(card, col) || this.host.rowIsLocked(card.id)) return;
    const groupKey = event?.target instanceof Element
      ? event.target.closest<HTMLElement>(".tv-row")?.dataset["groupKey"] : undefined;
    const current = this.editingCell();
    if (current?.cardId === card.id && current.col === col && current.groupKey === groupKey) return;
    const intent = ++this.editIntent;
    if (current && !await this.commitEdit()) return;
    if (this.destroyed || intent !== this.editIntent || !this.host.canEditColumn(card, col) || this.host.rowIsLocked(card.id)) return;
    this.closePickers();
    this.editOriginal = value;
    this.editDraft.set(value);
    this.editError.set(null);
    this.editFailed.set(false);
    this.editLabel.set(qualifiedName(this.host.columnLabel(col), card.title));
    this.editingCell.set({ cardId: card.id, col, groupKey });
  }

  isEditing(cardId: string, col: string, groupKey?: string): boolean {
    const cell = this.editingCell();
    return cell?.cardId === cardId && cell.col === col && (cell.groupKey === undefined || cell.groupKey === groupKey);
  }

  updateEditDraft(value: string): void {
    this.editDraft.set(value);
    this.editError.set(null);
    this.editFailed.set(false);
  }

  commitEdit(): Promise<boolean> {
    // Enter, blur and a following cell click can all commit the same draft. Share only the in-flight
    // request: remembering successful values would suppress legitimate edits after a realtime change.
    if (this.editSave) return this.editSave;
    const cell = this.editingCell();
    if (!cell) return Promise.resolve(true);
    const draft = this.editDraft();
    this.editFailed.set(false);
    const card = this.host.cards().find((item) => item.id === cell.cardId);
    if (!card || !this.host.canEditColumn(card, cell.col) || this.host.rowIsLocked(card.id)) {
      this.editError.set($localize`:Inline table edit error:This cell is no longer editable. Your draft is kept; discard it to continue.`);
      return Promise.resolve(false);
    }
    const field = this.host.customFieldForColumn(cell.col);
    const normalized = cell.col === TITLE_COLUMN_ID || field?.type === "url" || field?.type === "number" ? draft.trim() : draft;
    let error: string | null = null;
    if (cell.col === TITLE_COLUMN_ID && (!normalized || normalized.length > CARD_TITLE_MAX_LENGTH)) {
      error = normalized
        ? $localize`:Validation message for a card title:Use 500 characters or fewer for the title.`
        : $localize`:Validation message for an empty card title:Enter a title.`;
    } else if (field?.type === "number" && normalized && !Number.isFinite(Number(normalized))) {
      error = $localize`:Validation message for a number field:Enter a valid number.`;
    } else if (field?.type === "url" && normalized && (normalized.length > CUSTOM_FIELD_URL_MAX_LENGTH || !URL.canParse(normalized))) {
      error = $localize`:Validation message for a URL field:Enter a complete URL (for example, https://example.com), up to 2,000 characters.`;
    } else if (field?.type === "text" && normalized.length > CUSTOM_FIELD_TEXT_MAX_LENGTH) {
      error = $localize`:Validation message for a text field:Use 20,000 characters or fewer.`;
    }
    this.editError.set(error);
    if (error) return Promise.resolve(false);
    if (normalized === this.editOriginal) {
      this.editingCell.set(null);
      return Promise.resolve(true);
    }
    this.savingEdit.set(true);
    this.editSave = (async () => {
      try {
        if (cell.col === TITLE_COLUMN_ID) {
          const updated = await this.api.patch<AnyCard>(`/cards/${card.id}`, { title: normalized });
          this.cardStore.updateCard(updated);
        } else if (field?.type === "url") {
          await this.saveUrlField(card, field, normalized);
        } else if (field) {
          await this.saveTextField(card, field, normalized);
        }
        this.editingCell.set(null);
        return true;
      } catch {
        // Keep the editor and its draft intact. Realtime updates still flow into the card projection,
        // while this local draft can be corrected, retried or explicitly discarded.
        this.editFailed.set(true);
        this.editError.set($localize`:Inline table edit error:Couldn’t save this edit. Your draft is kept. Try again.`);
        return false;
      } finally {
        this.savingEdit.set(false);
        this.editSave = null;
      }
    })();
    return this.editSave;
  }

  onEditBlur(event: FocusEvent): void {
    // Clicking Discard must not retry the failed write on blur before its click can run.
    if (event.relatedTarget instanceof Element && event.relatedTarget.closest(".tv-edit-feedback")) return;
    void this.commitEdit();
  }

  cancelEdit(): void {
    // Once sent, Escape cannot undo a request; offer discard only for an unsent or failed draft.
    if (this.savingEdit()) return;
    ++this.editIntent;
    this.editingCell.set(null);
    this.editDraft.set("");
    this.editError.set(null);
    this.editFailed.set(false);
  }

  async retryEdit(event: MouseEvent): Promise<void> {
    const source = this.hostEl.nativeElement.querySelector<HTMLElement>(".tv-cell-input")?.closest<HTMLElement>(".tv-cell") ?? null;
    const intent = ++this.editIntent;
    if (await this.commitEdit() && intent === this.editIntent) this.focusCell(source, false, event.target);
  }

  discardEdit(event: MouseEvent): void {
    const source = this.hostEl.nativeElement.querySelector<HTMLElement>(".tv-cell-input")?.closest<HTMLElement>(".tv-cell") ?? null;
    this.cancelEdit();
    this.focusCell(source, false, event.target);
  }

  async onEditKeydown(event: KeyboardEvent): Promise<void> {
    if (event.isComposing) return;
    const source = event.target instanceof Element ? event.target.closest<HTMLElement>(".tv-cell") : null;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!this.savingEdit()) {
        this.cancelEdit();
        this.focusCell(source, false, event.target);
      }
      return;
    }
    if (event.key !== "Enter" && event.key !== "Tab") return;
    event.stopPropagation();
    const target = source ? this.adjacentCell(source, event.key === "Enter" ? "vertical" : "horizontal", event.shiftKey ? -1 : 1) : null;
    // At the edge, native Tab leaves the table. Blur still saves, with failures retained in the
    // feedback strip, so keyboard users never get trapped inside the sheet.
    if (event.key === "Tab" && !target) return;
    event.preventDefault();
    const intent = ++this.editIntent;
    if (await this.commitEdit() && intent === this.editIntent) this.focusCell(target ?? source, !!target, event.target);
  }

  onCellKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(event.target instanceof HTMLElement) || !event.target.matches(".tv-cell-trigger, .tv-title-trigger")) return;
    const source = event.target.closest<HTMLElement>(".tv-cell");
    if (!source || this.openPicker()) return;
    const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
    const horizontal = event.key === "ArrowRight" || event.key === "ArrowLeft" || event.key === "Tab";
    if (!vertical && !horizontal) return;
    const direction = event.key === "ArrowUp" || event.key === "ArrowLeft" || (event.key === "Tab" && event.shiftKey) ? -1 : 1;
    const target = this.adjacentCell(source, vertical ? "vertical" : "horizontal", direction);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    ++this.editIntent;
    this.focusCell(target, false, event.target);
  }

  async openCellPicker(card: AnyCard, col: string, event: MouseEvent): Promise<void> {
    if (this.host.consumedBySelection(card, event)) return;
    event.stopPropagation();
    if (!this.host.canEditColumn(card, col)) return;
    const intent = ++this.editIntent;
    if (this.editingCell() && !await this.commitEdit()) return;
    if (this.destroyed || intent !== this.editIntent || !this.host.canEditColumn(card, col) || this.host.rowIsLocked(card.id)) return;
    // Editors are mounted beside their cell trigger so the anchored directive can follow tv-scroll.
    const current = this.openPicker();
    this.openPicker.set(current?.cardId === card.id && current.col === col ? null : { cardId: card.id, col });
  }

  openLabelsCellPicker(card: AnyCard, col: string, event: MouseEvent): void {
    // The cell remains the edit trigger, so k-card-labels is deliberately presentational here (a
    // focusable chip inside this button would be invalid nested interaction). Table labels always
    // stay expanded, so a press anywhere in the cell has only one meaning: open the label picker.
    void this.openCellPicker(card, col, event);
  }

  pickerIsOpen(cardId: string, col: string): boolean {
    const picker = this.openPicker();
    return picker?.cardId === cardId && picker.col === col;
  }

  closePickers(): void {
    this.openPicker.set(null);
  }

  async setListForCard(card: AnyCard, listId: string): Promise<void> {
    this.closePickers();
    if (card.listId === listId) return;
    // Ordering and grouping visibly jump on latency, so the store applies the move optimistically
    // and then sends it. Replacement-array custom fields also settle through the store so rapid
    // picker gestures build on the last acknowledged value while realtime delivery catches up.
    try {
      await this.cardStore.moveCardToList(card.id, listId);
    } catch (error) {
      // The store has already restored the row; say why instead of leaving a silent snap-back.
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when moving a card to another list fails:Couldn't move the card. Try again.`));
    }
  }

  async toggleAssignee(card: AnyCard, userId: string): Promise<void> {
    const current = (this.host.assigneesByCard().get(card.id) ?? []).map((member) => member.userId);
    const next = current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId];
    this.cardStore.setCardAssignees(card.id, next);
    try {
      await this.api.put(`/cards/${card.id}/assignees`, { userIds: next });
    } catch (error) {
      this.cardStore.setCardAssignees(card.id, current);
      throw error;
    }
  }

  async clearAssignees(card: AnyCard): Promise<void> {
    const current = (this.host.assigneesByCard().get(card.id) ?? []).map((member) => member.userId);
    this.cardStore.setCardAssignees(card.id, []);
    try {
      await this.api.put(`/cards/${card.id}/assignees`, { userIds: [] });
      this.closePickers();
    } catch (error) {
      this.cardStore.setCardAssignees(card.id, current);
      throw error;
    }
  }

  /**
   * Planned start, date-only. The picker caps it at the due date because the API rejects a later
   * start; moving the due date before it clamps the start server-side instead.
   */
  async setStartDate(card: AnyCard, value: string): Promise<void> {
    const updated = await this.api.patch<AnyCard>(`/cards/${card.id}`, { startDateLocalDate: value || null });
    this.cardStore.updateCard(updated);
    this.closePickers();
  }

  async setDueDate(card: AnyCard, value: string, slot: DueDateSlotSelection = "anyTime"): Promise<void> {
    const dueDateLocalDate = value || null;
    const updated = await this.api.patch<AnyCard>(`/cards/${card.id}`, {
      dueDateLocalDate,
      dueDateSlot: dueDateLocalDate ? slot : null,
    });
    this.cardStore.updateCard(updated);
    this.closePickers();
  }

  async toggleLabel(card: AnyCard, labelId: string): Promise<void> {
    const current = (this.host.labelsByCard().get(card.id) ?? []).map((label) => label.id);
    const next = current.includes(labelId) ? current.filter((id) => id !== labelId) : [...current, labelId];
    this.cardStore.setCardLabels(card.id, next);
    try {
      await this.api.put(`/cards/${card.id}/labels`, { labelIds: next });
    } catch (error) {
      this.cardStore.setCardLabels(card.id, current);
      throw error;
    }
  }

  async setCheckboxField(card: AnyCard, field: AnyCustomField, event: MouseEvent): Promise<void> {
    if (this.host.consumedBySelection(card, event)) return;
    if (!this.host.canEditCard(card)) return;
    const checked = !(this.host.valueFor(card.id, field.id)?.valueCheckbox ?? false);
    await this.api.put(`/cards/${card.id}/custom-fields/${field.id}`, { valueCheckbox: checked });
  }

  async setDateField(card: AnyCard, field: AnyCustomField, value: string): Promise<void> {
    this.closePickers();
    if (!value) await this.api.delete(`/cards/${card.id}/custom-fields/${field.id}`);
    else await this.api.put(`/cards/${card.id}/custom-fields/${field.id}`, { valueDate: value });
  }

  async toggleSelectOption(card: AnyCard, field: AnyCustomField, optionId: string): Promise<void> {
    const current = this.optionIdsFor(card, field.id);
    const allowMultiple = field.allowMultiple;
    const next = allowMultiple
      ? current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId]
      : current.includes(optionId) ? [] : [optionId];
    await this.writeIds(card, field, "valueOptionIds", next);
    if (!allowMultiple) this.closePickers();
  }

  async toggleUserValue(card: AnyCard, field: AnyCustomField, userId: string): Promise<void> {
    const current = this.userIdsFor(card, field.id);
    const allowMultiple = field.allowMultiple;
    const next = allowMultiple
      ? current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]
      : current.includes(userId) ? [] : [userId];
    await this.writeIds(card, field, "valueUserIds", next);
    if (!allowMultiple) this.closePickers();
  }

  async clearCustomField(card: AnyCard, field: AnyCustomField): Promise<void> {
    this.closePickers();
    if (field.type === "select" || field.type === "user") {
      await this.writeIds(card, field, field.type === "select" ? "valueOptionIds" : "valueUserIds", []);
      return;
    }
    await this.api.delete(`/cards/${card.id}/custom-fields/${field.id}`);
  }

  optionIdsFor(card: AnyCard, fieldId: string): string[] {
    return this.pendingCustomFieldIds.value(`${card.id}:${fieldId}`, this.host.valueFor(card.id, fieldId)?.valueOptionIds ?? []);
  }

  userIdsFor(card: AnyCard, fieldId: string): string[] {
    return this.pendingCustomFieldIds.value(`${card.id}:${fieldId}`, this.host.valueFor(card.id, fieldId)?.valueUserIds ?? []);
  }

  private adjacentCell(source: HTMLElement, axis: "horizontal" | "vertical", direction: number): HTMLElement | null {
    // Navigate the mounted presentation, not rows(): grouping may repeat/reorder cards, collapsed
    // runs have no cells, and the incremental render cap intentionally withholds later rows.
    const cells = Array.from(this.hostEl.nativeElement.querySelectorAll<HTMLElement>(".tv-row .tv-cell"));
    for (let index = cells.indexOf(source) + direction; index >= 0 && index < cells.length; index += direction) {
      const cell = cells[index]!;
      if (axis === "vertical" && cell.dataset["col"] !== source.dataset["col"]) continue;
      if (cell.closest(".is-bulk-selected")) continue;
      if (cell.querySelector(".tv-cell-trigger:not(:disabled), .tv-title-trigger:not(:disabled), .tv-cell-input")) return cell;
    }
    return null;
  }

  private focusCell(cell: HTMLElement | null, editText = false, origin?: EventTarget | null): void {
    const intent = this.editIntent;
    // Let Angular replace the committed input before looking up the trigger. Checking intent and
    // connectivity prevents a delayed response from stealing focus or targeting a removed group.
    setTimeout(() => {
      if (this.destroyed || intent !== this.editIntent || !cell?.isConnected || cell.closest(".is-bulk-selected")) return;
      const trigger = cell.querySelector<HTMLButtonElement>(".tv-cell-trigger:not(:disabled), .tv-title-trigger:not(:disabled)");
      if (!trigger) return;
      const active = this.hostEl.nativeElement.ownerDocument.activeElement;
      // The user can leave the sheet while a save is pending (for example to search). Native focus
      // on that other control wins over the keyboard destination queued before the request.
      if (origin && active !== origin && active !== document.body) return;
      trigger.focus();
      const col = cell.dataset["col"];
      if (editText && (col === TITLE_COLUMN_ID || ["text", "number", "url"].includes(this.host.customFieldForColumn(col ?? "")?.type ?? ""))) trigger.click();
    });
  }

  private async saveTextField(card: AnyCard, field: AnyCustomField, value: string): Promise<void> {
    const path = `/cards/${card.id}/custom-fields/${field.id}`;
    if (value === "") await this.api.delete(path);
    else if (field.type === "number") await this.api.put(path, { valueNumber: String(Number(value)) });
    else await this.api.put(path, { valueText: value });
  }

  private async saveUrlField(card: AnyCard, field: AnyCustomField, value: string): Promise<void> {
    const path = `/cards/${card.id}/custom-fields/${field.id}`;
    if (!value) await this.api.delete(path);
    else await this.api.put(path, { valueUrl: value });
  }

  private async writeIds(
    card: AnyCard,
    field: AnyCustomField,
    key: "valueOptionIds" | "valueUserIds",
    ids: string[],
  ): Promise<void> {
    await this.pendingCustomFieldIds.write(`${card.id}:${field.id}`, ids, async (next) => {
      const path = `/cards/${card.id}/custom-fields/${field.id}`;
      const settle = this.cardStore.captureCustomFieldWrite(card.id, field.id, card.boardId);
      if (!next.length) {
        await this.api.delete(path);
        settle(null);
      } else {
        const value = await this.api.put<CardCustomFieldValue>(path, { [key]: next });
        settle(value);
      }
    });
  }
}
