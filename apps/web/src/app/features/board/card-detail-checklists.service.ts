import type { CdkDragDrop, CdkDragMove } from "@angular/cdk/drag-drop";
import { moveItemInArray, transferArrayItem } from "@angular/cdk/drag-drop";
import type { ElementRef } from "@angular/core";
import { afterNextRender, computed, DestroyRef, effect, inject, Injectable, Injector, signal, type Signal } from "@angular/core";
import type { WireBoardMemberUser, WireCard, WireCardChecklist, WireCardChecklistItem, WireCardSummary, WireChecklistTemplate } from "@kanera/shared/events";
import { ApiClient } from "../../core/api/api.client";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { ConfirmService } from "../../shared/confirm.service";
import { ToastService } from "../../shared/toast.service";
import { betweenBoardPositions, BoardState } from "./board-state";
import {
  checklistDragScrollStep,
  initialCollapsedChecklistIds,
  initialHideCompletedChecklistItems,
  persistCollapsedChecklistIds,
} from "./card-detail-text.util";
import { dueDateInputValue, dueDateSlotFor, formatDueDate, isOverdue, type DueDateSlotSelection } from "./due-date.util";

export interface CardDetailChecklistsHost {
  card: Signal<WireCard | WireCardSummary>;
  cardId: Signal<string>;
  canEdit: Signal<boolean>;
  checklists: Signal<WireCardChecklist[]>;
  appliedChecklistTemplateIds: Signal<string[]>;
  membersById: Signal<Map<string, WireBoardMemberUser>>;
  panel: Signal<ElementRef<HTMLElement> | undefined>;
  detailScroller: Signal<ElementRef<HTMLElement> | undefined>;
  addItemInput: Signal<ElementRef<HTMLInputElement> | undefined>;
  openChecklistItemId: Signal<string | null>;
  openChecklistItemDetail: (item: WireCardChecklistItem) => void;
  closeRemovedChecklistItem: (item: WireCardChecklistItem) => void;
  emitChecklistCreated: (checklist: WireCardChecklist) => void;
}

/**
 * Owns checklist, sub-checklist, checklist template, drag auto-scroll, and collapse/expand state
 * and mutations for an open `CardDetailComponent`. Item detail drawer state lives in
 * `CardDetailChecklistItemDrawerService`.
 */
@Injectable()
export class CardDetailChecklistsService {
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private host!: CardDetailChecklistsHost;

  private checklistDragPointerY: number | null = null;
  private checklistDragScrollFrame: number | null = null;

  readonly checklistItemAssigneePickerId = signal<string | null>(null);
  readonly checklistItemDueDatePickerId = signal<string | null>(null);
  readonly checklistItemActionsMenuId = signal<string | null>(null);
  readonly checklistItemActionsMenuPlacement = { align: "end", width: 180, gap: 4 } as const;
  readonly bulkChecklistAssigneePickerId = signal<string | null>(null);
  readonly bulkChecklistDueDatePickerId = signal<string | null>(null);

  readonly creatingChecklist = signal(false);
  readonly checklistTemplates = this.state.checklistTemplates;
  readonly checklistTemplatePickerOpen = signal(false);
  readonly checklistTemplateQuery = signal("");
  readonly applyingChecklistTemplates = signal(false);
  private readonly locallyAppliedChecklistTemplateIds = signal<Set<string>>(new Set());
  readonly editingChecklistId = signal<string | null>(null);
  readonly draftChecklistTitle = signal("");
  readonly addingItemChecklistId = signal<string | null>(null);
  readonly newItemText = signal("");
  readonly editingItemId = signal<string | null>(null);
  readonly draftItemText = signal("");
  readonly hideCompletedChecklistItems = signal(initialHideCompletedChecklistItems());
  readonly collapsedChecklistIds = signal<Set<string>>(new Set());
  // Items whose sub-checklists are shown inline on the card. A per-visit view choice: it resets with
  // the card and isn't persisted, unlike checklist collapse.
  readonly expandedChecklistItemIds = signal<Set<string>>(new Set());
  // The item this user last ticked or unticked, so only that box animates (on the realtime echo)
  // rather than every checked item when the checklist renders.
  readonly tickedChecklistItemId = signal<string | null>(null);

  readonly topLevelChecklists = computed(() => this.host.checklists().filter((checklist) => checklist.parentItemId === null));

  // Sub-checklists grouped under their parent item, so rows can show them inline without each row
  // rescanning every checklist on the card.
  readonly subChecklistsByItemId = computed(() => {
    const byItem = new Map<string, WireCardChecklist[]>();
    for (const checklist of this.host.checklists()) {
      if (!checklist.parentItemId) continue;
      const list = byItem.get(checklist.parentItemId);
      if (list) list.push(checklist);
      else byItem.set(checklist.parentItemId, [checklist]);
    }
    return byItem;
  });

  readonly subChecklistProgressByItemId = computed(() => {
    const progress = new Map<string, { done: number; total: number }>();
    for (const checklist of this.host.checklists()) {
      if (!checklist.parentItemId) continue;
      const current = progress.get(checklist.parentItemId) ?? { done: 0, total: 0 };
      current.done += checklist.items.reduce((count, item) => count + (item.completedAt ? 1 : 0), 0);
      current.total += checklist.items.length;
      progress.set(checklist.parentItemId, current);
    }
    return progress;
  });

  readonly appliedChecklistTemplateIdSet = computed(() => {
    const ids = new Set(this.host.appliedChecklistTemplateIds());
    for (const id of this.locallyAppliedChecklistTemplateIds()) ids.add(id);
    return ids;
  });

  readonly filteredChecklistTemplates = computed(() => {
    const query = this.checklistTemplateQuery().trim().toLowerCase();
    const templates = this.checklistTemplates();
    if (!query) return templates;
    return templates.filter((template) => template.title.toLowerCase().includes(query));
  });

  readonly availableChecklistTemplates = computed(() =>
    this.checklistTemplates().filter((template) => !this.appliedChecklistTemplateIdSet().has(template.id)),
  );

  readonly visibleChecklistItemsByChecklistId = computed(() => {
    const hideCompleted = this.hideCompletedChecklistItems();
    return new Map(this.host.checklists().map((checklist) => [
      checklist.id,
      hideCompleted ? checklist.items.filter((item) => !item.completedAt) : checklist.items,
    ]));
  });

  // Precompute per-checklist progress once per checklists() change instead of re-filtering the
  // items array on every change detection pass (the template reads done/complete/text/fill for
  // each checklist multiple times).
  // overdue feeds the header's "N overdue" chip. hasDueDates / hasAssignees reserve the date and
  // assignee columns on every row of that checklist, so chips and avatars line up like a table
  // instead of each row sizing its own metadata. dueDateSizer is what the date column measures
  // itself against: every distinct chip text, one per line, so the column fits the widest one in any
  // locale. The chips use tabular figures, so digits collapse to 0 without changing a width, which
  // keeps the list short however many dates a checklist has.
  readonly checklistProgressById = computed(() => {
    const map = new Map<string, {
      done: number;
      total: number;
      complete: boolean;
      text: string;
      fillPct: number;
      overdue: number;
      hasDueDates: boolean;
      dueDateSizer: string;
      hasAssignees: boolean;
    }>();
    const presentation = this.checklistItemPresentationById();
    for (const checklist of this.host.checklists()) {
      const total = checklist.items.length;
      let done = 0;
      let overdue = 0;
      const dueDateShapes = new Set<string>();
      let hasAssignees = false;
      for (const item of checklist.items) {
        if (item.completedAt) done++;
        else if (isOverdue(item.dueDateLocalDate, item.dueDateSlot, item.dueDateTimezone)) overdue++;
        if (item.dueDateLocalDate) dueDateShapes.add(presentation.get(item.id)!.dueDateText.replace(/\d/g, "0"));
        if (item.assigneeId) hasAssignees = true;
      }
      map.set(checklist.id, {
        done,
        total,
        complete: total > 0 && done === total,
        text: `${done}/${total}`,
        fillPct: total > 0 ? (done / total) * 100 : 0,
        overdue,
        hasDueDates: dueDateShapes.size > 0,
        dueDateSizer: [...dueDateShapes].join("\n"),
        hasAssignees,
      });
    }
    return map;
  });

  readonly checklistItemPresentationById = computed(() => {
    const presentation = new Map<string, {
      hasDueDate: boolean;
      dueDateText: string;
      dueDateInputValue: string;
      dueDateSlot: DueDateSlotSelection;
      overdue: boolean;
      assignee: WireBoardMemberUser | null;
    }>();
    const members = this.host.membersById();
    for (const checklist of this.host.checklists()) {
      for (const item of checklist.items) {
        presentation.set(item.id, {
          hasDueDate: Boolean(item.dueDateLocalDate),
          dueDateText: formatDueDate(item.dueDateLocalDate, item.dueDateSlot, item.dueDateTimezone),
          dueDateInputValue: dueDateInputValue(item.dueDateLocalDate),
          dueDateSlot: dueDateSlotFor(item.dueDateSlot),
          overdue: !item.completedAt && isOverdue(item.dueDateLocalDate, item.dueDateSlot, item.dueDateTimezone),
          assignee: item.assigneeId ? members.get(item.assigneeId) ?? null : null,
        });
      }
    }
    return presentation;
  });

  attach(host: CardDetailChecklistsHost): void {
    this.host = host;

    this.destroyRef.onDestroy(() => this.onChecklistDragEnded());

    effect(() => {
      localStorage.setItem(STORAGE_KEYS.HIDE_COMPLETED_CHECKLIST_ITEMS, this.hideCompletedChecklistItems() ? "1" : "0");
    }, { injector: this.injector });

    effect(() => {
      const cardId = this.host.cardId();
      this.collapsedChecklistIds.set(initialCollapsedChecklistIds(cardId));
      this.expandedChecklistItemIds.set(new Set());
    }, { injector: this.injector });

    effect(() => {
      const cardId = this.host.cardId();
      const checklists = this.host.checklists();
      // Card detail checklists can arrive after the shell opens. Avoid treating that
      // loading gap as "no checklists" or we would erase the user's saved collapse state.
      if (checklists.length === 0) return;
      const existingIds = new Set(checklists.map((checklist) => checklist.id));
      const collapsedIds = this.collapsedChecklistIds();
      const next = new Set([...collapsedIds].filter((id) => existingIds.has(id)));
      if (next.size !== collapsedIds.size) this.collapsedChecklistIds.set(next);
      persistCollapsedChecklistIds(cardId, next);
    }, { injector: this.injector });
  }

  resetForCard(): void {
    this.checklistTemplatePickerOpen.set(false);
    this.checklistTemplateQuery.set("");
    this.locallyAppliedChecklistTemplateIds.set(new Set());
  }

  onItemDrawerClosed(): void {
    this.checklistItemAssigneePickerId.set(null);
    this.checklistItemDueDatePickerId.set(null);
  }

  onDrawerItemRemoved(): void {
    this.editingItemId.set(null);
    this.onItemDrawerClosed();
  }

  hasOpenPopover(): boolean {
    return Boolean(
      this.checklistTemplatePickerOpen() || this.checklistItemAssigneePickerId()
      || this.checklistItemDueDatePickerId() || this.bulkChecklistAssigneePickerId()
      || this.bulkChecklistDueDatePickerId(),
    );
  }

  closePopovers(): void {
    this.checklistTemplatePickerOpen.set(false);
    this.checklistItemAssigneePickerId.set(null);
    this.checklistItemDueDatePickerId.set(null);
    this.bulkChecklistAssigneePickerId.set(null);
    this.bulkChecklistDueDatePickerId.set(null);
  }

  handleDocumentClick(target: HTMLElement | null): void {
    const editingChecklistId = this.editingChecklistId();
    if (editingChecklistId) {
      const targetChecklistId = target?.closest(".checklist-block")?.getAttribute("data-checklist-id") ?? null;
      const isChecklistTitleControl = Boolean(target?.closest(".checklist-title, .checklist-title-input"));
      if (targetChecklistId !== editingChecklistId || !isChecklistTitleControl) this.cancelChecklistTitle();
    }
    const editingItemId = this.editingItemId();
    if (editingItemId) {
      const isDrawerTitleControl = Boolean(target?.closest(".checklist-item-panel-title"));
      const targetItemId = isDrawerTitleControl
        ? this.host.openChecklistItemId()
        : target?.closest(".checklist-item")?.getAttribute("data-checklist-item-id") ?? null;
      // Rename starts editing on the same click that bubbles here (from the row action menu on
      // desktop or the item title control in the drawer). Treat it as an in-item edit control so
      // this handler doesn't immediately cancel the edit it just triggered.
      const isChecklistItemTitleControl = isDrawerTitleControl || Boolean(target?.closest(".checklist-item-text, .checklist-item-input, .checklist-item-rename"));
      if (targetItemId !== editingItemId || !isChecklistItemTitleControl) this.cancelChecklistItem();
    }
    const addingItemChecklistId = this.addingItemChecklistId();
    if (addingItemChecklistId) {
      const targetChecklistId = target?.closest(".checklist-block")?.getAttribute("data-checklist-id") ?? null;
      if (targetChecklistId !== addingItemChecklistId) this.cancelAddItem();
    }
    if (!target?.closest(".checklist-assignee-wrap")) this.checklistItemAssigneePickerId.set(null);
    if (!target?.closest(".checklist-duedate-wrap")) this.checklistItemDueDatePickerId.set(null);
    if (!target?.closest(".checklist-bulk-wrap")) {
      this.bulkChecklistAssigneePickerId.set(null);
      this.bulkChecklistDueDatePickerId.set(null);
    }
  }

  onChecklistDragStarted(kind: "checklist" | "item" = "checklist"): void {
    document.body.classList.add("is-checklist-dragging");
    // CDK measures every connected item list as this event returns, before Angular could render a
    // class from state, so this must be on the DOM synchronously: it gives empty item lists the
    // height they need to be measured as drop targets (see card-detail.component.scss).
    if (kind === "item") document.body.classList.add("is-checklist-item-dragging");
    // Drag handles commonly have an open tooltip when the pointer goes down; dismiss it before
    // CDK creates the preview so it cannot obscure the destination rows.
    document.dispatchEvent(new CustomEvent("kanera:drag-start"));
  }

  onChecklistDragMoved(event: CdkDragMove<unknown>): void {
    this.checklistDragPointerY = event.pointerPosition.y;
    if (this.checklistDragScrollFrame !== null) return;

    const tick = () => {
      this.checklistDragScrollFrame = window.requestAnimationFrame(tick);
      // On phones the whole panel scrolls and .col-main grows to its content, so auto-scroll the
      // panel instead whenever the detail column has nothing of its own to scroll.
      const column = this.host.detailScroller()?.nativeElement;
      const scroller = column && column.scrollHeight > column.clientHeight ? column : this.host.panel()?.nativeElement;
      if (this.checklistDragPointerY === null || !scroller) return;
      const rect = scroller.getBoundingClientRect();
      const step = checklistDragScrollStep(this.checklistDragPointerY, rect.top, rect.bottom);
      if (step !== 0) scroller.scrollTop += step;
    };
    this.checklistDragScrollFrame = window.requestAnimationFrame(tick);
  }

  onChecklistDragEnded(): void {
    document.body.classList.remove("is-checklist-dragging", "is-checklist-item-dragging");
    this.checklistDragPointerY = null;
    if (this.checklistDragScrollFrame === null) return;
    window.cancelAnimationFrame(this.checklistDragScrollFrame);
    this.checklistDragScrollFrame = null;
  }

  visibleChecklistItems(checklist: WireCardChecklist): WireCardChecklistItem[] {
    return this.visibleChecklistItemsByChecklistId().get(checklist.id) ?? checklist.items;
  }

  hiddenChecklistItemCount(checklist: WireCardChecklist): number {
    if (!this.hideCompletedChecklistItems()) return 0;
    return this.checklistProgressById().get(checklist.id)?.done ?? 0;
  }

  toggleCompletedChecklistItems(): void {
    this.hideCompletedChecklistItems.update((value) => !value);
  }

  isChecklistCollapsed(checklistId: string): boolean {
    return this.collapsedChecklistIds().has(checklistId);
  }

  toggleChecklistCollapsed(checklistId: string): void {
    const cardId = this.host.cardId();
    this.collapsedChecklistIds.update((ids) => {
      const next = new Set(ids);
      if (next.has(checklistId)) next.delete(checklistId);
      else next.add(checklistId);
      persistCollapsedChecklistIds(cardId, next);
      return next;
    });
  }

  /**
   * Adding a checklist skips naming it: it is created as "Checklist" straight away and the caret
   * lands in its first item, since items are what people come to add. The title stays renameable.
   */
  async createChecklist(parentItemId: string | null = null): Promise<void> {
    if (!this.host.canEdit() || this.creatingChecklist()) return;
    // The API intentionally permits one nested level only. Keep programmatic callers aligned with
    // the drawer UI so an item already inside a sub-checklist cannot start an invalid third level.
    if (parentItemId && !this.host.checklists().some((checklist) =>
      checklist.parentItemId === null && checklist.items.some((item) => item.id === parentItemId)
    )) return;
    this.checklistTemplatePickerOpen.set(false);
    this.creatingChecklist.set(true);
    try {
      const checklist = await this.api.post<WireCardChecklist>(`/cards/${this.host.card().id}/checklists`, {
        title: $localize`:Default title of a newly added checklist:Checklist`,
        ...(parentItemId && { parentItemId }),
      });
      this.host.emitChecklistCreated(checklist);
      this.startAddItem(checklist.id);
    } finally {
      this.creatingChecklist.set(false);
    }
  }

  toggleChecklistTemplatePicker(event: MouseEvent): void {
    event.stopPropagation();
    if (!this.host.canEdit() || this.checklistTemplates().length === 0) return;
    this.checklistTemplatePickerOpen.update((value) => !value);
  }

  isChecklistTemplateApplied(templateId: string): boolean {
    return this.appliedChecklistTemplateIdSet().has(templateId);
  }

  async applyChecklistTemplate(template: WireChecklistTemplate): Promise<void> {
    if (!this.host.canEdit() || this.applyingChecklistTemplates() || this.isChecklistTemplateApplied(template.id)) return;
    this.applyingChecklistTemplates.set(true);
    try {
      const result = await this.api.post<{ checklists: WireCardChecklist[]; skippedTemplateIds: string[] }>(
        `/cards/${this.host.card().id}/checklist-templates/apply`,
        { templateIds: [template.id] },
      );
      const created = result.checklists ?? [];
      for (const checklist of created) this.host.emitChecklistCreated(checklist);
      this.locallyAppliedChecklistTemplateIds.update((ids) => new Set(ids).add(template.id));
      this.checklistTemplatePickerOpen.set(false);
      this.checklistTemplateQuery.set("");
    } finally {
      this.applyingChecklistTemplates.set(false);
    }
  }

  startEditChecklist(checklist: WireCardChecklist): void {
    if (!this.host.canEdit()) return;
    this.editingChecklistId.set(checklist.id);
    this.draftChecklistTitle.set(checklist.title);
  }

  async saveChecklistTitle(checklist: WireCardChecklist): Promise<void> {
    if (this.editingChecklistId() !== checklist.id) return;
    const title = this.draftChecklistTitle().trim();
    this.editingChecklistId.set(null);
    if (title && title !== checklist.title) {
      await this.api.patch(`/cards/${this.host.card().id}/checklists/${checklist.id}`, { title });
    }
  }

  cancelChecklistTitle(): void {
    this.editingChecklistId.set(null);
    this.draftChecklistTitle.set("");
  }

  async deleteChecklist(checklist: WireCardChecklist): Promise<void> {
    // Empty checklists, including item-owned sub-checklists, have no child work to lose and can
    // be removed immediately. Keep the destructive confirmation when items would be removed.
    if (checklist.items.length > 0 && !await this.confirm.open({ title: $localize`:Confirm dialog title:Delete "${checklist.title}:checklist:"?`, message: $localize`Checklist items will be removed from this card.`, danger: true })) return;
    await this.api.delete(`/cards/${this.host.card().id}/checklists/${checklist.id}`);
  }

  startAddItem(checklistId: string): void {
    this.addingItemChecklistId.set(checklistId);
    this.newItemText.set("");
  }

  cancelAddItem(): void {
    this.addingItemChecklistId.set(null);
    this.newItemText.set("");
  }

  async createChecklistItem(checklistId: string, event?: Event): Promise<void> {
    event?.preventDefault();
    const draft = this.newItemText();
    const text = draft.trim();
    if (!text) return;
    await this.api.post(`/cards/${this.host.card().id}/checklists/${checklistId}/items`, { text });
    // Realtime can reveal the saved item before this response arrives. Only clear the submitted
    // draft, since the user may already be typing the next item or have opened another checklist.
    if (this.addingItemChecklistId() !== checklistId || this.newItemText() !== draft) return;
    this.newItemText.set("");
    this.host.addItemInput()?.nativeElement.focus();
  }

  startEditItem(item: WireCardChecklistItem): void {
    if (!this.host.canEdit()) return;
    this.editingItemId.set(item.id);
    this.draftItemText.set(item.text);
  }

  openChecklistItemDetailsFromMenu(item: WireCardChecklistItem): void {
    this.checklistItemActionsMenuId.set(null);
    this.host.openChecklistItemDetail(item);
  }

  startEditChecklistItemFromMenu(item: WireCardChecklistItem): void {
    this.checklistItemActionsMenuId.set(null);
    this.startEditItem(item);
  }

  /**
   * The keyboard path for reordering: the drag grip is pointer-only, so the item menu offers single
   * steps. Steps count the rows the user can see, so with completed items hidden "Move up" passes
   * the visible neighbour rather than an invisible one.
   */
  async moveChecklistItemBy(checklist: WireCardChecklist, item: WireCardChecklistItem, offset: -1 | 1): Promise<void> {
    this.checklistItemActionsMenuId.set(null);
    if (!this.host.canEdit()) return;
    const visible = this.visibleChecklistItems(checklist);
    const index = visible.findIndex((candidate) => candidate.id === item.id);
    if (index < 0 || !visible[index + offset]) return;
    const after = (offset < 0 ? visible[index - 2] : visible[index + 1]) ?? null;
    // The optimistic position sits between `after` and whatever follows it in the full list (which
    // may be a hidden completed item), matching where the server's afterItemId places it.
    const others = checklist.items.filter((candidate) => candidate.id !== item.id);
    const before = others[after ? others.findIndex((candidate) => candidate.id === after.id) + 1 : 0] ?? null;
    this.state.moveChecklistItem(this.host.card().id, item.id, checklist.id, checklist.id, betweenBoardPositions(after?.position ?? null, before?.position ?? null));
    // The menu that held focus is gone; put focus back on the moved row's menu button so the next
    // step is one key press away.
    afterNextRender(() => {
      this.host.panel()?.nativeElement.querySelector<HTMLElement>(`[data-checklist-item-id="${item.id}"] .checklist-item-more`)?.focus();
    }, { injector: this.injector });
    await this.api.post(`/cards/${this.host.card().id}/checklists/${checklist.id}/items/${item.id}/move`, {
      checklistId: checklist.id,
      afterItemId: after?.id ?? null,
    });
  }

  async deleteChecklistItemFromMenu(checklistId: string, item: WireCardChecklistItem): Promise<void> {
    this.checklistItemActionsMenuId.set(null);
    await this.deleteChecklistItem(checklistId, item);
  }

  async saveChecklistItem(checklistId: string, item: WireCardChecklistItem): Promise<void> {
    if (this.editingItemId() !== item.id) return;
    const text = this.draftItemText().trim();
    this.editingItemId.set(null);
    if (text && text !== item.text) {
      await this.api.patch(`/cards/${this.host.card().id}/checklists/${checklistId}/items/${item.id}`, { text });
    }
  }

  cancelChecklistItem(): void {
    this.editingItemId.set(null);
    this.draftItemText.set("");
  }

  toggleChecklistItemAssigneePicker(itemId: string, event: MouseEvent): void {
    event.stopPropagation();
    this.checklistItemAssigneePickerId.update((current) => current === itemId ? null : itemId);
  }

  toggleBulkChecklistAssigneePicker(checklistId: string, event: MouseEvent): void {
    event.stopPropagation();
    if (!this.host.canEdit()) return;
    this.bulkChecklistAssigneePickerId.update((current) => current === checklistId ? null : checklistId);
  }

  toggleBulkChecklistDueDatePicker(checklistId: string, event: MouseEvent): void {
    event.stopPropagation();
    if (!this.host.canEdit()) return;
    this.bulkChecklistDueDatePickerId.update((current) => current === checklistId ? null : checklistId);
  }

  async bulkSetChecklistItemAssignee(checklist: WireCardChecklist, userId: string | null): Promise<void> {
    if (!this.host.canEdit() || checklist.items.length === 0) return;
    // Bulk checklist actions intentionally cover every item, including completed items hidden by the local view filter.
    const targets = checklist.items.filter((item) => item.assigneeId !== userId);
    if (targets.length === 0) {
      this.bulkChecklistAssigneePickerId.set(null);
      return;
    }

    // The server fills dueDateTimezone per actor; optimistic rows keep their current timezone until realtime confirms.
    const previous = new Map(targets.map((item) => [item.id, item]));
    for (const item of targets) {
      this.state.updateChecklistItem(this.host.card().id, checklist.id, { ...item, assigneeId: userId });
    }

    try {
      const result = await this.api.patch<{ items: WireCardChecklistItem[] }>(`/cards/${this.host.card().id}/checklists/${checklist.id}/items/bulk`, { assigneeId: userId });
      for (const item of result.items) this.state.updateChecklistItem(this.host.card().id, checklist.id, item);
      this.bulkChecklistAssigneePickerId.set(null);
    } catch (e) {
      for (const item of previous.values()) this.state.updateChecklistItem(this.host.card().id, checklist.id, item);
      throw e;
    }
  }

  async setChecklistItemAssignee(checklistId: string, item: WireCardChecklistItem, userId: string | null): Promise<void> {
    if (!this.host.canEdit()) return;
    const assigneeId = item.assigneeId === userId ? null : userId;
    if (item.assigneeId === assigneeId) {
      this.checklistItemAssigneePickerId.set(null);
      return;
    }

    // Checklist-item assignment is independent of card assignment: it must not add the user to
    // the card's assignees (the server no longer does either). It only updates the item itself.
    const previous = item;
    const next = { ...item, assigneeId };
    this.state.updateChecklistItem(this.host.card().id, checklistId, next);
    try {
      await this.api.patch(`/cards/${this.host.card().id}/checklists/${checklistId}/items/${item.id}`, { assigneeId });
      this.checklistItemAssigneePickerId.set(null);
    } catch (e) {
      this.state.updateChecklistItem(this.host.card().id, checklistId, previous);
      throw e;
    }
  }

  toggleChecklistItemDueDatePicker(itemId: string, event: MouseEvent): void {
    event.stopPropagation();
    this.checklistItemDueDatePickerId.update((current) => current === itemId ? null : itemId);
  }

  async setChecklistItemDueDate(checklistId: string, item: WireCardChecklistItem, dateStr: string, slot: DueDateSlotSelection = "anyTime"): Promise<void> {
    if (!this.host.canEdit()) return;
    const dueDateLocalDate = dateStr || null;
    const previous = item;
    // Optimistic update; the server resolves dueDateTimezone from the actor and
    // the authoritative item arrives via the checklistItem:updated event.
    const next = { ...item, dueDateLocalDate, dueDateSlot: dueDateLocalDate ? slot : null };
    this.state.updateChecklistItem(this.host.card().id, checklistId, next);
    if (!dueDateLocalDate) this.checklistItemDueDatePickerId.set(null);
    try {
      await this.api.patch(`/cards/${this.host.card().id}/checklists/${checklistId}/items/${item.id}`, {
        dueDateLocalDate,
        dueDateSlot: dueDateLocalDate ? slot : null,
      });
    } catch (e) {
      this.state.updateChecklistItem(this.host.card().id, checklistId, previous);
      throw e;
    }
  }

  async bulkSetChecklistItemDueDate(checklist: WireCardChecklist, dateStr: string, slot: DueDateSlotSelection = "anyTime"): Promise<void> {
    if (!this.host.canEdit() || checklist.items.length === 0) return;
    const dueDateLocalDate = dateStr || null;
    const dueDateSlot = dueDateLocalDate ? slot : null;
    const targets = checklist.items.filter((item) => item.dueDateLocalDate !== dueDateLocalDate || item.dueDateSlot !== dueDateSlot);
    if (targets.length === 0) {
      if (!dueDateLocalDate) this.bulkChecklistDueDatePickerId.set(null);
      return;
    }

    // The server fills dueDateTimezone per actor; optimistic rows keep their current timezone until realtime confirms.
    const previous = new Map(targets.map((item) => [item.id, item]));
    for (const item of targets) {
      this.state.updateChecklistItem(this.host.card().id, checklist.id, { ...item, dueDateLocalDate, dueDateSlot });
    }

    try {
      const result = await this.api.patch<{ items: WireCardChecklistItem[] }>(`/cards/${this.host.card().id}/checklists/${checklist.id}/items/bulk`, { dueDateLocalDate, dueDateSlot });
      for (const item of result.items) this.state.updateChecklistItem(this.host.card().id, checklist.id, item);
      if (!dueDateLocalDate) this.bulkChecklistDueDatePickerId.set(null);
    } catch (e) {
      for (const item of previous.values()) this.state.updateChecklistItem(this.host.card().id, checklist.id, item);
      throw e;
    }
  }

  async toggleChecklistItem(checklistId: string, item: WireCardChecklistItem): Promise<void> {
    if (!this.host.canEdit()) return;
    this.tickedChecklistItemId.set(item.id);
    await this.api.patch(`/cards/${this.host.card().id}/checklists/${checklistId}/items/${item.id}`, {
      completed: !item.completedAt,
    });
  }

  async deleteChecklistItem(checklistId: string, item: WireCardChecklistItem): Promise<void> {
    if (!this.host.canEdit()) return;
    const hasItemDetail = Boolean(item.description?.trim()) || this.subChecklistsFor(item).length > 0;
    if (hasItemDetail && !await this.confirm.open({
      title: $localize`:Confirm dialog title:Delete "${item.text}:item:"?`,
      message: $localize`Its description and nested checklists will also be deleted.`,
      danger: true,
    })) return;
    await this.api.delete(`/cards/${this.host.card().id}/checklists/${checklistId}/items/${item.id}`);
    this.host.closeRemovedChecklistItem(item);
  }

  /**
   * The new card takes the item's description and nested checklists with it, so unlike delete
   * nothing is lost and there is no confirmation.
   */
  async convertChecklistItemToCard(item: WireCardChecklistItem): Promise<void> {
    this.checklistItemActionsMenuId.set(null);
    if (!this.host.canEdit()) return;
    const card = await this.api.post<WireCard>(`/cards/${this.host.card().id}/checklist-items/${item.id}/convert-to-card`, {});
    this.host.closeRemovedChecklistItem(item);
    this.toasts.success($localize`:Toast after a checklist item becomes its own card; key is the new card's key, such as KAN-42:Converted to card ${card.key}:key:.`, "cards");
  }

  async dropChecklist(event: CdkDragDrop<WireCardChecklist[]>): Promise<void> {
    if (!this.host.canEdit() || event.previousIndex === event.currentIndex) return;
    const next = [...event.container.data];
    moveItemInArray(next, event.previousIndex, event.currentIndex);
    const moved = next[event.currentIndex];
    const after = next[event.currentIndex - 1] ?? null;
    const before = next[event.currentIndex + 1] ?? null;
    if (!moved) return;
    this.state.moveChecklist(this.host.card().id, moved.id, betweenBoardPositions(after?.position ?? null, before?.position ?? null));
    await this.api.post(`/cards/${this.host.card().id}/checklists/${moved.id}/move`, { afterChecklistId: after?.id ?? null });
  }

  async dropChecklistItem(event: CdkDragDrop<WireCardChecklistItem[]>, targetChecklistId: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const moved = event.item.data as WireCardChecklistItem;
    const target = [...event.container.data];
    if (event.previousContainer === event.container) {
      if (event.previousIndex === event.currentIndex) return;
      moveItemInArray(target, event.previousIndex, event.currentIndex);
    } else {
      const source = [...event.previousContainer.data];
      transferArrayItem(source, target, event.previousIndex, event.currentIndex);
    }
    const after = target[event.currentIndex - 1] ?? null;
    const before = target[event.currentIndex + 1] ?? null;
    this.state.moveChecklistItem(
      this.host.card().id,
      moved.id,
      moved.checklistId,
      targetChecklistId,
      betweenBoardPositions(after?.position ?? null, before?.position ?? null),
    );
    await this.api.post(`/cards/${this.host.card().id}/checklists/${moved.checklistId}/items/${moved.id}/move`, {
      checklistId: targetChecklistId,
      afterItemId: after?.id ?? null,
    });
  }

  checklistDropListId(checklistId: string): string {
    return `checklist-items-${checklistId}`;
  }

  checklistDropListIdsFor(checklists: WireCardChecklist[]): string[] {
    return checklists.map((checklist) => this.checklistDropListId(checklist.id));
  }

  isChecklistItemExpanded(itemId: string): boolean {
    return this.expandedChecklistItemIds().has(itemId);
  }

  toggleChecklistItemExpanded(itemId: string): void {
    this.expandedChecklistItemIds.update((ids) => {
      const next = new Set(ids);
      if (!next.delete(itemId)) next.add(itemId);
      return next;
    });
  }

  subChecklistsFor(item: WireCardChecklistItem): WireCardChecklist[] {
    return this.host.checklists().filter((checklist) => checklist.parentItemId === item.id);
  }
}
