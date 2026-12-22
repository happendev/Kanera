import { CompletionWarningService } from "../../shared/completion-warning.service";
import { ToastService } from "../../shared/toast.service";
import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output, signal } from "@angular/core";
import { inProgressClockOf, type WireBoardMemberUser, type WireCard, type WireCardSummary, type WireList } from "@kanera/shared/events";
import type { Card, CardLabel, List } from "@kanera/shared/schema";
import { ApiClient } from "../../core/api/api.client";
import { icu } from "../../core/i18n/icu";
import { appLocale } from "../../core/i18n/locale";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardPickerPopover, type BoardPickerPick } from "./board-picker.popover";
import { BoardState } from "./board-state";
import { BULK_CARD_STORE } from "./bulk-card-store";
import { cardIdBatchesByBoard, cardIdsByBoard } from "./bulk-card-batches.util";
import { DatePickerPopover } from "./date-picker.popover";
import type { DueDateSlotSelection } from "./due-date.util";
import { ANCHORED_HOST_STYLES, type AnchoredPanelPlacement } from "../../shared/anchored-panel";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { MenuDirective } from "../../shared/menu.directive";
import { byPosition } from "../../shared/position-sort";
import { GlyphColorPipe } from "../../shared/glyph-color";

type AnyCard = Card | WireCard | WireCardSummary;
type AnyList = List | WireList;

const BULK_MENU_WIDTH = 232;

@Component({
  selector: "k-bulk-card-actions-menu",
  standalone: true,
  imports: [GlyphColorPipe, AnchoredPanelDirective, AvatarComponent, BoardPickerPopover, DatePickerPopover, MenuDirective],
  hostDirectives: [AnchoredPanelDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div kMenu class="bcam-panel" (click)="$event.stopPropagation()">
      <div class="bcam-head">
        <span i18n>{ selectedCount(), plural, other {{{ selectedCount() }} selected} }</span>
        @if (selectedBoardCount() > 1) {
          <small i18n>{ selectedBoardCount(), plural, one {{{ selectedBoardCount() }} board} other {{{ selectedBoardCount() }} boards} }</small>
        }
      </div>

      <button type="button" class="k-menu-item bcam-item" (click)="setCompletion($event, true)" [disabled]="saving()">
        <i aria-hidden="true" class="ti ti-circle-check"></i>
        <span i18n="Bulk card menu item">Mark complete</span>
      </button>
      <button type="button" class="k-menu-item bcam-item" (click)="setCompletion($event, false)" [disabled]="saving()">
        <i aria-hidden="true" class="ti ti-circle"></i>
        <span i18n="Bulk card menu item">Mark incomplete</span>
      </button>

      <div class="bcam-sub">
        <button #dateTrigger type="button" class="k-menu-item bcam-item" [class.is-active]="dateOpen()" aria-haspopup="dialog" [attr.aria-expanded]="dateOpen()" (click)="toggleSub($event, 'date')">
          <i aria-hidden="true" class="ti ti-calendar-event"></i>
          <span i18n="Bulk card menu item">Set due date...</span>
          <i aria-hidden="true" class="ti ti-chevron-right bcam-chev"></i>
        </button>
        @if (dateOpen()) {
          <k-date-picker
            [panelPlacement]="submenuPlacement"
            [value]="''"
            [slot]="'anyTime'"
            (applyDate)="setDueDate($event.value, $event.slot)"
            (clear)="setDueDate('', 'anyTime')"
            (close)="dateOpen.set(false)"
          />
        }
      </div>

      <div class="bcam-sub">
        <button #labelsTrigger type="button" class="k-menu-item bcam-item" [class.is-active]="labelsOpen()" aria-haspopup="dialog" [attr.aria-expanded]="labelsOpen()" (click)="toggleSub($event, 'labels')" [disabled]="!workspaceActionsEnabled()" [title]="workspaceActionsEnabled() ? '' : oneWorkspaceHint">
          <i aria-hidden="true" class="ti ti-tag"></i>
          <span i18n="Bulk card menu item: edit labels">Labels</span>
          <i aria-hidden="true" class="ti ti-chevron-right bcam-chev"></i>
        </button>
        @if (labelsOpen()) {
          <div class="bcam-picker cqe-section" kAnchoredPanel [apAnchor]="labelsTrigger" [apPlacement]="submenuPlacement" (apDismissed)="labelsOpen.set(false)">
            <span class="cqe-label" i18n="Card labels section label">Labels</span>
            <div class="cqe-list">
            @for (label of sortedLabels(); track label.id) {
              <button type="button" class="cqe-row" [class.is-selected]="labelState(label.id) !== 'none'" (click)="toggleLabel(label.id)" [disabled]="saving()">
                <span class="cqe-dot" [style.background]="label.color ? 'var(--color-' + label.color + ')' : 'var(--border-strong)'"></span>
                <span>{{ label.name }}</span>
                @if (labelState(label.id) === 'all') {
                  <i aria-hidden="true" class="ti ti-check"></i>
                } @else if (labelState(label.id) === 'mixed') {
                  <i aria-hidden="true" class="ti ti-square-half"></i>
                }
              </button>
            } @empty {
              <p class="cqe-empty" i18n>No labels</p>
            }
            </div>
          </div>
        }
      </div>

      <div class="bcam-sub">
        <button #membersTrigger type="button" class="k-menu-item bcam-item" [class.is-active]="membersOpen()" aria-haspopup="dialog" [attr.aria-expanded]="membersOpen()" (click)="toggleSub($event, 'members')">
          <i aria-hidden="true" class="ti ti-users"></i>
          <span i18n="Bulk card menu item: edit assignees">Assignees</span>
          <i aria-hidden="true" class="ti ti-chevron-right bcam-chev"></i>
        </button>
        @if (membersOpen()) {
          <div class="bcam-picker cqe-section" kAnchoredPanel [apAnchor]="membersTrigger" [apPlacement]="submenuPlacement" (apDismissed)="membersOpen.set(false)">
            <span class="cqe-label" i18n="Card members section label">Members</span>
            <div class="cqe-list">
            @for (member of assignableMembers(); track member.userId) {
              <button type="button" class="cqe-row" [class.is-selected]="assigneeState(member.userId) !== 'none'" (click)="toggleAssignee(member.userId)" [disabled]="saving()">
                <k-avatar [url]="member.avatarUrl" [name]="member.displayName" [size]="22" [userId]="member.userId" />
                <span>{{ member.userId === currentUserId() ? meLabel : member.displayName }}</span>
                @if (assigneeState(member.userId) === 'all') {
                  <i aria-hidden="true" class="ti ti-check"></i>
                } @else if (assigneeState(member.userId) === 'mixed') {
                  <i aria-hidden="true" class="ti ti-square-half"></i>
                }
              </button>
            } @empty {
              <p class="cqe-empty" i18n>No members</p>
            }
            </div>
          </div>
        }
      </div>

      <div class="bcam-sub">
        <button #listsTrigger type="button" class="k-menu-item bcam-item" [class.is-active]="listsOpen()" aria-haspopup="dialog" [attr.aria-expanded]="listsOpen()" (click)="toggleSub($event, 'lists')" [disabled]="!workspaceActionsEnabled()" [title]="workspaceActionsEnabled() ? '' : oneWorkspaceHint">
          <i aria-hidden="true" class="ti ti-arrows-transfer-down"></i>
          <span i18n="Bulk card menu item">Move to list</span>
          <i aria-hidden="true" class="ti ti-chevron-right bcam-chev"></i>
        </button>
        @if (listsOpen()) {
          <div class="bcam-picker" kAnchoredPanel [apAnchor]="listsTrigger" [apPlacement]="submenuPlacement" (apDismissed)="listsOpen.set(false)">
            @for (list of lists(); track list.id) {
              <button type="button" class="k-menu-item bcam-picker-row" (click)="moveToList(list.id)" [disabled]="saving()">
                <i aria-hidden="true" [class]="'ti ti-' + (list.icon || 'list')" [style.color]="list.color | glyphColor"></i>
                <span>{{ list.name }}</span>
              </button>
            }
          </div>
        }
      </div>

      <button type="button" class="k-menu-item bcam-item" (click)="openCustomFields($event)" [disabled]="saving() || !workspaceActionsEnabled()" [title]="workspaceActionsEnabled() ? '' : oneWorkspaceHint">
        <i aria-hidden="true" class="ti ti-forms"></i>
        <span i18n="Bulk card menu item">Custom fields...</span>
      </button>

      <button type="button" class="k-menu-item bcam-item" (click)="duplicate($event)" [disabled]="saving()">
        <i aria-hidden="true" class="ti ti-copy"></i>
        <span i18n="Bulk card menu item">Duplicate cards</span>
      </button>

      <div class="bcam-sub">
        <button type="button" class="k-menu-item bcam-item" [class.is-active]="copyBoardOpen()" aria-haspopup="dialog" [attr.aria-expanded]="copyBoardOpen()" (click)="toggleSub($event, 'copyBoard')" [disabled]="saving()">
          <i aria-hidden="true" class="ti ti-copy-plus"></i>
          <span i18n="Bulk card menu item">Copy to board...</span>
          <i aria-hidden="true" class="ti ti-chevron-right bcam-chev"></i>
        </button>
        @if (copyBoardOpen()) {
          <k-board-picker
            [panelPlacement]="submenuPlacement"
            [sourceBoardId]="boardId()"
            [excludeBoardId]="boardId()"
            [allowCrossWorkspace]="true"
            [sourceWorkspaceId]="sourceWorkspaceId()"
            [sourceListId]="copyBoardSourceListId()"
            [sourceLists]="lists()"
            title="Copy to board"
            i18n-title
            (pick)="copyToBoard($event)"
            (close)="copyBoardOpen.set(false)"
          />
        }
      </div>

      @if (confirmArchive()) {
        <div class="bcam-confirm">
          <span i18n="Confirmation before archiving the selected cards">Archive selected?</span>
          <button type="button" class="bcam-confirm-yes" (click)="archive($event)" [disabled]="saving()" i18n="Button: confirm archiving the cards">Archive</button>
          <button type="button" class="bcam-confirm-cancel" (click)="hideArchiveConfirmation($event)" i18n>Cancel</button>
        </div>
      } @else {
        <div class="bcam-sep"></div>
        <button type="button" class="k-menu-item bcam-item bcam-danger" (click)="showArchiveConfirmation($event)" [disabled]="saving()">
          <i aria-hidden="true" class="ti ti-archive"></i>
          <span i18n="Bulk card menu item">Archive cards</span>
        </button>
      }
    </div>
  `,
  styles: [
    ANCHORED_HOST_STYLES,
    `
    .bcam-panel { width: 100%; }

    .bcam-panel,
    .bcam-picker {
      background: var(--surface-overlay);
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-pop);
      padding: 4px;
      width: 232px;
      max-height: var(--ap-max-height, 420px);
      display: flex;
      flex-direction: column;
      gap: 1px;
      color: var(--text);
    }

    .bcam-head {
      padding: 6px 8px;
      font-size: var(--text-sm);
      font-weight: 700;
      color: var(--text-muted);

      small {
        display: block;
        margin-top: 2px;
        font-size: var(--text-xs);
        font-weight: 600;
        letter-spacing: 0;
        text-transform: none;
      }
    }

    .bcam-sub {
      position: relative;
    }

    .bcam-item,
    .bcam-picker-row {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-height: 32px;
      padding: 6px 8px;
      border-radius: var(--radius-sm);
      font-size: var(--text-base);
      color: var(--text);
      background: transparent;
      border: none;
      cursor: pointer;
      text-align: left;

      > i {
        width: 16px;
        flex: 0 0 16px;
        color: var(--text-muted);
      }

      > span {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      /* :focus-visible restated: the transparent fill above out-ranks the shared .k-menu-item focus
         wash, which left the keyboard-focused row invisible. */
      &:hover,
      &:focus-visible,
      &.is-active {
        background: var(--surface-hover);
      }

      &:disabled {
        cursor: not-allowed;
        opacity: 0.55;
      }
    }

    .bcam-chev {
      margin-left: auto;
      font-size: var(--text-md);
    }

    .bcam-panel,
    .bcam-picker {
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    .bcam-picker {
      width: var(--ap-width, 232px);
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    .cqe-section {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 10px;
    }

    .cqe-label {
      font-size: var(--text-sm);
      font-weight: 600;
      color: var(--text-muted);
    }

    .cqe-list {
      display: flex;
      flex-direction: column;
      gap: 2px;
      max-height: 150px;
      overflow-y: auto;
    }

    .cqe-row {
      width: 100%;
      min-height: 32px;
      padding: 5px 8px;
      display: flex;
      align-items: center;
      gap: 8px;
      border: none;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text);
      cursor: pointer;
      text-align: left;
      transition: background-color 0.12s;

      > span:not(.cqe-dot) {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--text-base);
      }

      > i {
        color: var(--accent, var(--text));
        font-size: var(--text-md);
      }

      &:hover {
        background: var(--surface-hover);
      }

      &.is-selected {
        background: var(--overlay-selected, var(--accent-soft));
      }

      &:disabled {
        cursor: not-allowed;
        opacity: 0.55;
      }
    }

    .cqe-dot {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      flex: 0 0 12px;
    }

    .cqe-empty {
      margin: 0;
      padding: 6px 8px;
      color: var(--text-muted);
      font-size: var(--text-sm);
    }

    .bcam-dot {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      flex: 0 0 12px;
    }

    .bcam-empty {
      margin: 0;
      padding: 8px;
      color: var(--text-muted);
      font-size: var(--text-sm);
      text-align: center;
    }

    .bcam-sep {
      height: 1px;
      margin: 3px 0;
      background: var(--overlay-separator);
    }

    .bcam-danger {
      color: var(--danger);

      > i {
        color: var(--danger);
      }

      &:hover:not(:disabled),
      &:focus-visible,
      &:active:not(:disabled) {
        background: var(--danger-soft);
      }
    }

    /* Taller than the row it replaces. Pinned to the panel's bottom edge, or a menu already at its
       height cap scrolled the buttons out of view. */
    .bcam-confirm {
      position: sticky;
      bottom: -4px;
      flex: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin: 4px -4px -4px;
      padding: 8px 12px 10px;
      border-top: 1px solid var(--overlay-separator);
      border-radius: 0 0 var(--radius-md) var(--radius-md);
      background: var(--surface-overlay);
      font-size: var(--text-sm);
      color: var(--text-muted);

      span {
        flex: 1 0 100%;
      }
    }

    .bcam-confirm-yes,
    .bcam-confirm-cancel {
      height: var(--h-sm);
      border: none;
      border-radius: var(--radius-sm);
      padding: 0 10px;

      @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
        height: 44px;
      }

      cursor: pointer;
      font-size: var(--text-sm);
    }

    .bcam-confirm-yes {
      background: var(--danger);
      color: var(--accent-fg);

      &:hover:not(:disabled),
      &:active:not(:disabled) {
        background: var(--danger);
        opacity: 0.9;
      }

      &:focus-visible {
        box-shadow: 0 0 0 2px var(--surface-overlay), 0 0 0 4px var(--danger);
      }
    }

    .bcam-confirm-cancel {
      background: transparent;
      color: var(--text-muted);

      &:hover:not(:disabled),
      &:active:not(:disabled) {
        background: var(--surface-hover);
        color: var(--text);
      }
    }

    /* 44px rows for a finger; desktop keeps the dense list. */
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .bcam-item,
      .bcam-picker-row,
      .cqe-row { min-height: 44px; }
    }
  `,
  ],
})
export class BulkCardActionsMenuPopover {
  private readonly panel = inject(AnchoredPanelDirective);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly toasts = inject(ToastService);
  private readonly api = inject(ApiClient);
  private readonly completionWarning = inject(CompletionWarningService);
  private readonly state = inject(BULK_CARD_STORE, { optional: true }) ?? inject(BoardState);

  readonly boardId = input.required<string>();
  readonly cardIds = input.required<string[]>();
  readonly cards = input.required<AnyCard[]>();
  readonly lists = input.required<AnyList[]>();
  readonly labels = input.required<CardLabel[]>();
  readonly members = input.required<WireBoardMemberUser[]>();
  readonly sourceWorkspaceId = input<string | null>(null);
  readonly workspaceActionsEnabled = input(true);
  readonly currentUserId = input<string | null | undefined>(null);
  readonly anchorPoint = input<{ x: number; y: number } | null>(null);
  readonly dismissed = output<void>();
  readonly done = output<void>();
  // Custom-field editing uses a dedicated dialog (too many editor types for this flyout),
  // so the menu only emits a request; the host page opens k-bulk-custom-fields-dialog.
  readonly editCustomFields = output<void>();

  readonly dateOpen = signal(false);
  readonly labelsOpen = signal(false);
  readonly membersOpen = signal(false);
  readonly listsOpen = signal(false);
  readonly copyBoardOpen = signal(false);
  readonly confirmArchive = signal(false);
  readonly saving = signal(false);
  readonly meLabel = $localize`:The viewer, in a list of people:Me`;
  readonly oneWorkspaceHint = $localize`:Tooltip on a disabled bulk action:Select cards from one workspace`;
  readonly submenuPlacement: AnchoredPanelPlacement = {
    side: "right",
    align: "start",
    width: BULK_MENU_WIDTH,
    maxHeight: 340,
    minHeight: 160,
    gap: 4,
  };

  readonly selectedCount = computed(() => this.cardIds().length);
  readonly selectedBoardCount = computed(() => this.cardIdsByBoard().size);
  readonly copyBoardSourceListId = computed(() => {
    const selected = new Set(this.cardIds());
    const selectedCards = this.cards().filter((card) => selected.has(card.id));
    const listIds = new Set(selectedCards.map((card) => card.listId));
    return selectedCards.length === selected.size && listIds.size === 1 ? Array.from(listIds)[0]! : null;
  });
  readonly sortedLabels = computed(() => [...this.labels()].sort(byPosition));
  readonly assignableMembers = computed(() => {
    const meId = this.currentUserId();
    return this.members().filter((member) => member.role !== "observer").sort((a, b) => {
      if (a.userId === meId) return -1;
      if (b.userId === meId) return 1;
      return a.displayName.localeCompare(b.displayName, appLocale());
    });
  });

  constructor() {
    this.panel.configure({
      // Opened from a right-click on the selection, so the anchor is a cursor point.
      anchor: () => this.anchorPoint(),
      placement: () => {
        // Fit the full action menu and shift it within the viewport rather than
        // applying the shared 420px cap. Long picker submenus keep their own limits.
        const contentHeight = Math.max(1, this.hostRef.nativeElement.scrollHeight);
        return {
          width: BULK_MENU_WIDTH,
          minHeight: contentHeight,
          maxHeight: contentHeight,
          preserveMinHeight: true,
        };
      },
      onDismiss: () => this.dismissed.emit(),
    });
  }

  showArchiveConfirmation(event: MouseEvent): void {
    event.stopPropagation();
    this.confirmArchive.set(true);
    // The host may already be capped, so ResizeObserver cannot see the content growth. Re-place
    // after Angular renders the confirmation row and scrollHeight exposes its natural height.
    queueMicrotask(() => this.panel.reposition());
  }

  hideArchiveConfirmation(event: MouseEvent): void {
    event.stopPropagation();
    this.confirmArchive.set(false);
    queueMicrotask(() => this.panel.reposition());
  }

  toggleSub(event: MouseEvent, sub: "date" | "labels" | "members" | "lists" | "copyBoard") {
    event.preventDefault();
    event.stopPropagation();
    this.dateOpen.set(sub === "date" ? !this.dateOpen() : false);
    this.labelsOpen.set(sub === "labels" ? !this.labelsOpen() : false);
    this.membersOpen.set(sub === "members" ? !this.membersOpen() : false);
    this.listsOpen.set(sub === "lists" ? !this.listsOpen() : false);
    this.copyBoardOpen.set(sub === "copyBoard" ? !this.copyBoardOpen() : false);
    this.confirmArchive.set(false);
  }

  labelState(labelId: string): "all" | "mixed" | "none" {
    const count = this.cardIds().filter((cardId) => this.state.labelIdsForCard(cardId).includes(labelId)).length;
    return count === 0 ? "none" : count === this.cardIds().length ? "all" : "mixed";
  }

  assigneeState(userId: string): "all" | "mixed" | "none" {
    const count = this.cardIds().filter((cardId) => this.state.assigneeIdsForCard(cardId).includes(userId)).length;
    return count === 0 ? "none" : count === this.cardIds().length ? "all" : "mixed";
  }

  async setCompletion(event: MouseEvent, completed: boolean) {
    event.preventDefault();
    event.stopPropagation();
    if (!await this.completionWarning.allow(completed, { cardIds: this.cardIds() })) return;
    await this.run(completed
      ? (count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card marked complete.} other {# cards marked complete.}}`, { count })
      : (count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card reopened.} other {# cards reopened.}}`, { count }), completed ? "circle-check" : "circle", async () => {
      for (const [boardId, cardIds] of this.cardIdBatchesByBoard()) {
        const result = await this.api.patch<{ cards: WireCard[] }>(`/boards/${boardId}/cards/bulk/completion`, { cardIds, completed });
        for (const card of result.cards ?? []) this.state.updateCard(card);
      }
    });
  }

  async setDueDate(value: string, slot: DueDateSlotSelection) {
    await this.run(value
      ? (count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card due dates updated.} other {# cards due dates updated.}}`, { count })
      : (count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card due dates cleared.} other {# cards due dates cleared.}}`, { count }), "calendar-event", async () => {
      const dueDateLocalDate = value || null;
      for (const [boardId, cardIds] of this.cardIdBatchesByBoard()) {
        const result = await this.api.patch<{ cards: WireCard[] }>(`/boards/${boardId}/cards/bulk/due-date`, {
          cardIds,
          dueDateLocalDate,
          dueDateSlot: dueDateLocalDate ? slot : null,
        });
        for (const card of result.cards ?? []) this.state.updateCard(card);
      }
    });
  }

  async toggleLabel(labelId: string) {
    if (!this.workspaceActionsEnabled()) return;
    const mode = this.labelState(labelId) === "all" ? "remove" : "add";
    await this.run((count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card labels updated.} other {# cards labels updated.}}`, { count }), "tag", async () => {
      for (const cardId of this.cardIds()) {
        const current = this.state.labelIdsForCard(cardId);
        const next = mode === "add" ? Array.from(new Set([...current, labelId])) : current.filter((id) => id !== labelId);
        this.state.setCardLabels(cardId, next);
      }
      for (const [boardId, cardIds] of this.cardIdBatchesByBoard()) {
        await this.api.patch(`/boards/${boardId}/cards/bulk/labels`, { cardIds, mode, labelIds: [labelId] });
      }
    }, false);
  }

  async toggleAssignee(userId: string) {
    const mode = this.assigneeState(userId) === "all" ? "remove" : "add";
    await this.run((count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card assignees updated.} other {# cards assignees updated.}}`, { count }), "users", async () => {
      for (const cardId of this.cardIds()) {
        const current = this.state.assigneeIdsForCard(cardId);
        const next = mode === "add" ? Array.from(new Set([...current, userId])) : current.filter((id) => id !== userId);
        this.state.setCardAssignees(cardId, next);
      }
      for (const [boardId, cardIds] of this.cardIdBatchesByBoard()) {
        await this.api.patch(`/boards/${boardId}/cards/bulk/assignees`, { cardIds, mode, userIds: [userId] });
      }
    }, false);
  }

  async moveToList(listId: string) {
    if (!this.workspaceActionsEnabled()) return;
    const list = this.lists().find((candidate) => candidate.id === listId)?.name;
    await this.run(list
      ? (count) => icu($localize`:Toast after a bulk move; the list name follows:{count, plural, one {# card moved to {list}.} other {# cards moved to {list}.}}`, { count, list })
      : (count) => icu($localize`:Toast after a bulk move:{count, plural, one {# card moved to the selected list.} other {# cards moved to the selected list.}}`, { count }), "arrows-transfer-down", async () => {
      for (const [boardId, cardIds] of this.cardIdBatchesByBoard()) {
        const result = await this.api.post<{ cards: WireCard[] }>(`/boards/${boardId}/cards/bulk/move`, { cardIds, listId });
        for (const card of result.cards ?? []) this.state.moveCard(card.id, card.listId, card.position, inProgressClockOf(card));
      }
    });
  }

  openCustomFields(event: MouseEvent) {
    if (!this.workspaceActionsEnabled()) return;
    event.preventDefault();
    event.stopPropagation();
    // Hand off to the host page's dialog and close this flyout without clearing selection.
    this.editCustomFields.emit();
    this.dismissed.emit();
  }

  async duplicate(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    await this.run((count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card duplicated.} other {# cards duplicated.}}`, { count }), "copy", async () => {
      for (const [boardId, cardIds] of this.cardIdBatchesByBoard()) {
        const result = await this.api.post<{ cards: WireCard[] }>(`/boards/${boardId}/cards/bulk/duplicate`, { cardIds });
        for (const card of result.cards ?? []) this.state.addCard(card);
      }
    });
  }

  async copyToBoard(target: BoardPickerPick) {
    this.copyBoardOpen.set(false);
    await this.run((count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card copied to the selected board.} other {# cards copied to the selected board.}}`, { count }), "copy-plus", async () => {
      for (const [boardId, cardIds] of this.cardIdBatchesByBoard()) {
        await this.api.post<{ cards: WireCard[] }>(`/boards/${boardId}/cards/bulk/duplicate`, {
          cardIds,
          boardId: target.boardId,
          listId: target.listId,
        });
      }
    });
  }

  async archive(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    // Snapshot the batches now: the selection is cleared when the menu closes, and Undo must restore
    // exactly the cards that were archived, board by board.
    const batches = this.cardIdBatchesByBoard();
    const setArchived = async (archived: boolean) => {
      for (const [boardId, cardIds] of batches) {
        // Bulk archive accepts only archived:true. Restore through the single-card endpoint,
        // using the captured ids even after archive removes the selection and destroys this menu.
        if (!archived) {
          for (const cardId of cardIds) {
            const card = await this.api.patch<WireCard>(`/cards/${cardId}/archive`, { archived: false });
            this.state.updateCard(card);
          }
          continue;
        }
        const result = await this.api.patch<{ cards: WireCard[] }>(`/boards/${boardId}/cards/bulk/archive`, { cardIds, archived });
        for (const card of result.cards ?? []) this.state.updateCard(card);
      }
    };
    await this.run((count) => icu($localize`:Toast after a bulk action:{count, plural, one {# card archived.} other {# cards archived.}}`, { count }), "archive", () => setArchived(true), true, () => setArchived(false));
  }

  private async run(message: (count: number) => string, icon: string, fn: () => Promise<void>, closeAfter = true, undo?: () => Promise<void>) {
    if (this.saving()) return;
    this.saving.set(true);
    const count = this.cardIds().length;
    try {
      if (count === 0) return;
      // One confirmation after every board batch succeeds; a partial failure must not offer Undo.
      await this.toasts.promise(fn, {
        loading: $localize`Updating cards…`,
        success: message(count),
        error: $localize`Couldn't update all selected cards. Refresh to see the current state.`,
        icon,
        undo,
      });
      if (closeAfter) {
        this.done.emit();
        this.dismissed.emit();
      }
    } catch {
      // The promise toast reports failure; retain selection so the user can inspect or retry.
    } finally {
      this.saving.set(false);
    }
  }

  private cardIdsByBoard(): Map<string, string[]> {
    return cardIdsByBoard(this.cardIds(), this.cards(), this.boardId());
  }

  private cardIdBatchesByBoard(): Array<[string, string[]]> {
    return cardIdBatchesByBoard(this.cardIds(), this.cards(), this.boardId());
  }
}
