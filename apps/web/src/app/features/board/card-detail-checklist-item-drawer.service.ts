import { DOCUMENT } from "@angular/common";
import { computed, DestroyRef, effect, inject, Injectable, Injector, signal, untracked, type Signal } from "@angular/core";
import type { WireCard, WireCardChecklist, WireCardChecklistItem, WireCardSummary } from "@kanera/shared/events";
import { ApiClient } from "../../core/api/api.client";
import { EditorDrafts } from "../../core/browser/editor-drafts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { ToastService } from "../../shared/toast.service";
import { BoardState } from "./board-state";
import type { DescriptionEditorComponent } from "./description-editor.component";

/** History-state key marking the same-URL entry pushed while a checklist item drawer is open. */
const DRAWER_HISTORY_KEY = "kChecklistItemDrawer";

export interface CardDetailChecklistItemDrawerHost {
  card: Signal<WireCard | WireCardSummary>;
  canEdit: Signal<boolean>;
  currentUserId: Signal<string | undefined>;
  checklists: Signal<WireCardChecklist[]>;
  checklistItemDescriptionEditor: Signal<DescriptionEditorComponent | undefined>;
  onDrawerClosed: () => void;
  onItemRemoved: () => void;
}

/**
 * Owns the checklist-item detail drawer ("mini-card" drill-in) for an open `CardDetailComponent`:
 * which top-level checklist item is open, its sub-checklists, its description editor draft/recovery
 * lifecycle, and its unsaved-work guard on close.
 */
@Injectable()
export class CardDetailChecklistItemDrawerService {
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly toasts = inject(ToastService);
  private readonly editorDrafts = inject(EditorDrafts);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly checklistItemUnsavedDraftSource = Symbol("checklist-item-description-draft");
  private readonly document = inject(DOCUMENT);
  private host!: CardDetailChecklistItemDrawerHost;
  /** history.back() calls this service made whose popstate has not arrived yet. */
  private pendingOwnBacks = 0;

  readonly openChecklistItemId = signal<string | null>(null);
  readonly editingChecklistItemDescription = signal(false);
  readonly checklistItemDescriptionInitialValue = signal("");
  readonly recoveredChecklistItemDescriptionDraft = signal(false);

  readonly openChecklistItem = computed(() => {
    const itemId = this.openChecklistItemId();
    if (!itemId) return null;
    for (const checklist of this.host.checklists()) {
      const item = checklist.items.find((candidate) => candidate.id === itemId);
      if (item) return item;
    }
    return null;
  });

  readonly openChecklistItemChecklistId = computed(() => {
    const itemId = this.openChecklistItemId();
    if (!itemId) return null;
    return this.host.checklists().find((checklist) => checklist.items.some((item) => item.id === itemId))?.id ?? null;
  });

  readonly openItemSubChecklists = computed(() => {
    const itemId = this.openChecklistItemId();
    return itemId ? this.host.checklists().filter((checklist) => checklist.parentItemId === itemId) : [];
  });

  readonly checklistItemDescriptionDisplayValue = computed(() => {
    const item = this.openChecklistItem();
    if (!item) return "";
    return this.recoveredChecklistItemDescriptionDraft()
      ? this.checklistItemDescriptionInitialValue()
      : item.description ?? "";
  });

  attach(host: CardDetailChecklistItemDrawerHost): void {
    this.host = host;

    // The drawer is a drill-in within the card, so the browser/OS back gesture (swipe back on
    // phones) must close only the drawer. Opening it pushes a same-URL history entry carrying a
    // marker; popping that entry closes the drawer and leaves the card route untouched. Angular's
    // router sees the same URL and keeps the card mounted.
    const view = this.document.defaultView;
    if (view) {
      const onPopState = () => this.onHistoryPopState();
      view.addEventListener("popstate", onPopState);
      this.destroyRef.onDestroy(() => view.removeEventListener("popstate", onPopState));
    }

    effect((onCleanup) => {
      this.unsavedWork.setDirty(this.checklistItemUnsavedDraftSource, this.recoveredChecklistItemDescriptionDraft());
      onCleanup(() => this.unsavedWork.setDirty(this.checklistItemUnsavedDraftSource, false));
    }, { injector: this.injector });

    effect(() => {
      const itemId = this.openChecklistItemId();
      if (!itemId) {
        this.editingChecklistItemDescription.set(false);
        this.recoveredChecklistItemDescriptionDraft.set(false);
        return;
      }
      const item = untracked(() => this.openChecklistItem());
      if (!item) {
        this.setClosed();
        return;
      }
      const recovered = untracked(() => this.editorDrafts.load(this.host.currentUserId(), "checklist-item-description", itemId));
      this.checklistItemDescriptionInitialValue.set(recovered?.markdown ?? item.description ?? "");
      this.recoveredChecklistItemDescriptionDraft.set(Boolean(recovered));
      this.editingChecklistItemDescription.set(Boolean(recovered && untracked(() => this.host.canEdit())));
    }, { injector: this.injector });

    effect(() => {
      const itemId = this.openChecklistItemId();
      if (itemId && !this.openChecklistItem()) this.setClosed();
    }, { injector: this.injector });
  }

  resetForCard(): void {
    this.setClosed();
  }

  openChecklistItemDetail(item: WireCardChecklistItem): void {
    // Nested checklist items are terminal rows. Their API supports text and completion only, so
    // never expose the mini-card drawer even if this method is reached outside the row template.
    const containingChecklist = this.host.checklists().find((checklist) => checklist.items.some((candidate) => candidate.id === item.id));
    if (!containingChecklist || containingChecklist.parentItemId !== null) return;
    // Switching items replaces the drawer's entry so one back still returns to the card.
    this.writeHistoryMarker(item.id, this.historyMarker() !== null);
    this.openChecklistItemId.set(item.id);
  }

  closeChecklistItemDetail(): void {
    // Only this drawer's own description editor should gate its close — an unsaved card-description
    // or comment editor elsewhere on the card stays mounted and must not prompt here (that global
    // check belongs to closing the card / navigating away). Combine the mounted editor's live-edit
    // state with the recovered-draft source so both surface a prompt; the item's EditorDraft is
    // preserved either way if the user chooses to leave.
    const dirty = this.unsavedWork.isDirty(this.checklistItemUnsavedDraftSource)
      || (this.host.checklistItemDescriptionEditor()?.isDirty() ?? false);
    if (!this.unsavedWork.confirm(dirty)) return;
    this.setClosed();
    this.host.onDrawerClosed();
  }

  private onHistoryPopState(): void {
    // Our own back() is asynchronous; ignore its popstate so a quick reopen isn't closed again.
    if (this.pendingOwnBacks > 0) {
      this.pendingOwnBacks--;
      return;
    }
    const openId = this.openChecklistItemId();
    if (!openId || this.historyMarker() === openId) return;
    // The drawer's entry was popped (back gesture). The browser has already moved, so on
    // "stay" re-push the entry rather than leaving the drawer open with nothing to pop.
    const dirty = this.unsavedWork.isDirty(this.checklistItemUnsavedDraftSource)
      || (this.host.checklistItemDescriptionEditor()?.isDirty() ?? false);
    if (!this.unsavedWork.confirm(dirty)) {
      this.writeHistoryMarker(openId, false);
      return;
    }
    this.openChecklistItemId.set(null);
    this.host.onDrawerClosed();
  }

  /** Closes the drawer and drops its history entry when it is still the current one. */
  private setClosed(): void {
    // Callers include effects (card switch, item removal); don't subscribe them to the open item.
    const openId = untracked(() => this.openChecklistItemId());
    this.openChecklistItemId.set(null);
    // Only step back over our own entry. After a card switch the router has already pushed a new
    // URL, so the marker is no longer current and stepping back would leave the new card.
    const view = this.document.defaultView;
    if (view && openId && this.historyMarker() === openId) {
      this.pendingOwnBacks++;
      view.history.back();
    }
  }

  private historyMarker(): string | null {
    const state: unknown = this.document.defaultView?.history.state;
    if (!state || typeof state !== "object") return null;
    const marker = (state as Record<string, unknown>)[DRAWER_HISTORY_KEY];
    return typeof marker === "string" ? marker : null;
  }

  private writeHistoryMarker(itemId: string, replace: boolean): void {
    const history = this.document.defaultView?.history;
    if (!history) return;
    // Keep the router's own state (navigationId, page id) so Angular treats this as the same page.
    const state = { ...(history.state as object | null), [DRAWER_HISTORY_KEY]: itemId };
    if (replace) history.replaceState(state, "");
    else history.pushState(state, "");
  }

  startEditChecklistItemDescription(): void {
    const item = this.openChecklistItem();
    if (!item || !this.host.canEdit()) return;
    const recovered = this.editorDrafts.load(this.host.currentUserId(), "checklist-item-description", item.id);
    this.checklistItemDescriptionInitialValue.set(recovered?.markdown ?? item.description ?? "");
    this.recoveredChecklistItemDescriptionDraft.set(Boolean(recovered));
    this.editingChecklistItemDescription.set(true);
  }

  onChecklistItemDescriptionDraftChange(markdown: string): void {
    const item = this.openChecklistItem();
    if (!item) return;
    // The drawer can be remounted by responsive/layout or permission transitions; keep the current
    // markdown as its next creation value so local edits never fall back to the published text.
    this.checklistItemDescriptionInitialValue.set(markdown);
    this.editorDrafts.save({
      userId: this.host.currentUserId(),
      kind: "checklist-item-description",
      entityId: item.id,
      cardId: this.host.card().id,
      markdown,
      baseMarkdown: item.description ?? "",
    });
  }

  cancelEditChecklistItemDescription(): void {
    const item = this.openChecklistItem();
    if (item) this.editorDrafts.clear(this.host.currentUserId(), "checklist-item-description", item.id);
    this.recoveredChecklistItemDescriptionDraft.set(false);
    this.editingChecklistItemDescription.set(false);
  }

  async saveChecklistItemDescription(event: { markdown: string; attachmentIds: string[] }): Promise<void> {
    const item = this.openChecklistItem();
    const checklistId = this.openChecklistItemChecklistId();
    if (!item || !checklistId) return;
    if (!this.host.canEdit()) {
      const draft = this.editorDrafts.save({
        userId: this.host.currentUserId(),
        kind: "checklist-item-description",
        entityId: item.id,
        cardId: this.host.card().id,
        markdown: event.markdown,
        baseMarkdown: item.description ?? "",
      });
      this.checklistItemDescriptionInitialValue.set(draft?.markdown ?? event.markdown);
      this.recoveredChecklistItemDescriptionDraft.set(Boolean(draft));
      this.host.checklistItemDescriptionEditor()?.setSaving(false);
      this.editingChecklistItemDescription.set(false);
      return;
    }
    const editor = this.host.checklistItemDescriptionEditor();
    const cardId = this.host.card().id;
    const userId = this.host.currentUserId();
    const current = () => !this.destroyRef.destroyed && this.host.card().id === cardId
      && this.openChecklistItem()?.id === item.id && this.host.checklistItemDescriptionEditor() === editor;
    try {
      const description = event.markdown || null;
      const updated = await this.api.patch<WireCardChecklistItem>(
        `/cards/${cardId}/checklists/${checklistId}/items/${item.id}`,
        { description },
      );
      this.editorDrafts.clearSaved(userId, "checklist-item-description", item.id, event.markdown);
      if (!current()) return;
      this.state.updateChecklistItem(cardId, checklistId, updated);
      this.recoveredChecklistItemDescriptionDraft.set(false);
      this.editingChecklistItemDescription.set(false);
    } catch {
      if (current()) this.toasts.error($localize`Couldn't save the description. Your draft is still available; try again.`);
    } finally {
      if (this.host.checklistItemDescriptionEditor() === editor) editor?.setSaving(false);
    }
  }

  closeRemovedChecklistItem(item: WireCardChecklistItem): void {
    if (this.openChecklistItemId() !== item.id) return;
    // Removing the entity also discards its local-only description draft. Close directly instead
    // of running the unsaved-navigation prompt for work that can no longer be published.
    this.editorDrafts.clear(this.host.currentUserId(), "checklist-item-description", item.id);
    this.recoveredChecklistItemDescriptionDraft.set(false);
    this.editingChecklistItemDescription.set(false);
    this.setClosed();
    this.host.onItemRemoved();
  }
}
