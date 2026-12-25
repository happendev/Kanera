import { GettingStartedService } from "../../core/getting-started/getting-started.service";
import type {
  AfterViewInit,
  ElementRef,
  OnInit,
} from "@angular/core";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import type { WireCard } from "@kanera/shared/events";
import { ApiClient } from "../../core/api/api.client";
import { appLocale } from "../../core/i18n/locale";
import { AuthService } from "../../core/auth/auth.service";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardState } from "./board-state";
import { DatePickerPopover } from "./date-picker.popover";
import { dueDateInputValue, dueDateSlotFor, formatDueDate, type DueDateSlotSelection } from "./due-date.util";
import { ANCHORED_HOST_STYLES } from "../../shared/anchored-panel";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { byPosition } from "../../shared/position-sort";

// Evaluated once: support cannot change for the life of the page. The styles below opt in under the
// same @supports condition, so CSS and the JS fallback never both size the field.
const SUPPORTS_FIELD_SIZING = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

@Component({
  selector: "k-card-quick-edit",
  standalone: true,
  imports: [AvatarComponent, DatePickerPopover],
  hostDirectives: [AnchoredPanelDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cqe-panel">
      <div class="cqe-head">
        <span i18n="Card quick edit panel heading">Quick edit</span>
      </div>

      <label class="cqe-field">
        <span class="cqe-label" i18n="Card title field label">Title</span>
        <textarea
          #titleInput
          class="cqe-title-input"
          rows="1"
          [value]="draftTitle()"
          (input)="onTitleInput($any($event.target))"
          (blur)="saveTitle()"
          (keydown.enter)="saveTitle(); $event.preventDefault(); $any($event.target).blur()"
        ></textarea>
      </label>

      <div class="cqe-section">
        <span class="cqe-label" i18n="Card members section label">Members</span>
        <div class="cqe-list">
          @if (sortedMembers().length === 0) {
            <p class="cqe-empty" i18n>No members</p>
          }
          @for (member of sortedMembers(); track member.userId) {
            <button type="button" class="cqe-row" [class.is-selected]="assigneeIds().includes(member.userId)" (click)="$event.preventDefault(); $event.stopPropagation(); toggleAssignee(member.userId)">
              <k-avatar [url]="member.avatarUrl" [name]="member.displayName" [size]="22" [userId]="member.userId" />
              <span>{{ member.userId === currentUserId() ? meLabel : member.displayName }}</span>
              @if (assigneeIds().includes(member.userId)) {
                <i aria-hidden="true" class="ti ti-check"></i>
              }
            </button>
          }
        </div>
      </div>

      <div class="cqe-section">
        <span class="cqe-label" i18n="Card labels section label">Labels</span>
        <div class="cqe-list">
          @if (sortedLabels().length === 0) {
            <p class="cqe-empty" i18n>No labels</p>
          }
          @for (label of sortedLabels(); track label.id) {
            <button type="button" class="cqe-row" [class.is-selected]="labelIds().includes(label.id)" (click)="$event.preventDefault(); $event.stopPropagation(); toggleLabel(label.id)">
              <span class="cqe-dot" [style.background]="label.color ? 'var(--color-' + label.color + ')' : 'var(--border-strong)'"></span>
              <span>{{ label.name }}</span>
              @if (labelIds().includes(label.id)) {
                <i aria-hidden="true" class="ti ti-check"></i>
              }
            </button>
          }
        </div>
      </div>

      <div class="cqe-section cqe-due-wrap">
        <span class="cqe-label" i18n="Card due date section label">Due date</span>
        <button type="button" class="cqe-due-btn" [class.is-active]="datePickerOpen()" (click)="$event.preventDefault(); toggleDatePicker($event)">
          <i aria-hidden="true" class="ti ti-calendar-event"></i>
          <span>{{ dueDateText() }}</span>
        </button>
        @if (datePickerOpen()) {
          <k-date-picker
            [value]="dueDateInputValue()"
            [slot]="dueDateSlot()"
            (applyDate)="setDueDate($event.value, $event.slot)"
            (clear)="setDueDate('', 'anyTime')"
            (close)="datePickerOpen.set(false)"
          />
        }
      </div>
    </div>
  `,
  styles: [
    ANCHORED_HOST_STYLES,
    `
    .cqe-panel {
      width: 100%;
      max-height: var(--ap-max-height, min(640px, calc(100dvh - 16px)));
      overflow-y: auto;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      background: var(--surface-overlay);
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-pop);
      color: var(--text);
    }

    .cqe-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 2px 2px;
      font-size: var(--text-sm);
      font-weight: 700;
      color: var(--text);
    }

    .cqe-field,
    .cqe-section {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .cqe-label {
      font-size: var(--text-sm);
      font-weight: 600;
      color: var(--text-muted);
    }

    .cqe-title-input {
      min-height: 32px;
      /* The shared panel field (PANEL_INPUT_STYLES): app field fill, overlay edge. */
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-sm);
      background: var(--input-bg);
      color: var(--text);
      padding: 7px 8px;
      font-size: var(--text-base);
      line-height: 1.35;
      outline: none;
      resize: none;
      overflow: hidden;

      &:focus {
        border-color: var(--accent, var(--text));
      }
    }

    /* Grow with the title in CSS where supported; resizeTitleInput() measures scrollHeight only as
       the fallback. min-height above already undoes the global 64px textarea floor. */
    @supports (field-sizing: content) {
      .cqe-title-input {
        field-sizing: content;
        height: auto;
      }
    }

    .cqe-list {
      display: flex;
      flex-direction: column;
      gap: 2px;
      max-height: 150px;
      overflow-y: auto;
    }

    .cqe-row,
    .cqe-due-btn {
      width: 100%;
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
    }

    .cqe-row {
      min-height: 32px;
      padding: 5px 8px;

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

    .cqe-due-wrap {
      position: relative;
    }

    .cqe-due-btn {
      height: 32px;
      padding: 0 8px;
      border: 1px solid var(--overlay-border);
      background: transparent;

      > i {
        color: var(--text-muted);
        font-size: var(--text-md);
      }

      > span {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--text-base);
      }

      &:hover,
      &.is-active {
        background: var(--surface-hover);
        border-color: var(--border-strong);
      }
    }

    /* 44px rows for a finger; desktop keeps the dense list. */
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .cqe-row,
      .cqe-due-btn { min-height: 44px; }
    }
  `,
  ],
})
export class CardQuickEditPopover implements OnInit, AfterViewInit {
  private readonly panel = inject(AnchoredPanelDirective);
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly state = inject(BoardState, { optional: true });
  private readonly gettingStarted = inject(GettingStartedService);

  readonly cardId = input.required<string>();
  readonly title = input.required<string>();
  readonly dueDateLocalDate = input<string | null>(null);
  readonly dueDateSlotValue = input<DueDateSlotSelection | null>(null);
  readonly dueDateTimezone = input<string | null>(null);
  readonly close = output<void>();

  readonly meLabel = $localize`:The viewer, in a list of people:Me`;
  readonly draftTitle = signal("");
  readonly datePickerOpen = signal(false);
  readonly currentUserId = computed(() => this.auth.user()?.id ?? null);
  readonly labelIds = computed(() => this.state?.labelIdsForCard(this.cardId()) ?? []);
  readonly assigneeIds = computed(() => this.state?.assigneeIdsForCard(this.cardId()) ?? []);
  readonly sortedLabels = computed(() => [...(this.state?.cardLabels() ?? [])].sort(byPosition));
  readonly sortedMembers = computed(() => {
    const meId = this.currentUserId();
    return (this.state?.assignableMembers() ?? []).filter((member) => member.role !== "observer").sort((a, b) => {
      if (a.userId === meId) return -1;
      if (b.userId === meId) return 1;
      return a.displayName.localeCompare(b.displayName, appLocale());
    });
  });

  private readonly titleInput = viewChild<ElementRef<HTMLTextAreaElement>>("titleInput");

  constructor() {
    // Opened from the card menu, by right-click or the card's actions button: the "Quick edit" step.
    this.gettingStarted.noteUsed("quickEdit");
    this.panel.configure({
      // Beside the card rather than below it: the card row is the anchor, and the panel is taller than
      // most rows have room under them.
      placement: () => ({ side: "right", align: "start", width: 292, gap: 4, maxHeight: 640 }),
      onDismiss: () => this.close.emit(),
    });
  }

  ngOnInit() {
    this.draftTitle.set(this.title());
  }

  ngAfterViewInit() {
    this.resizeTitleInput();
    requestAnimationFrame(() => this.resizeTitleInput());
  }

  async saveTitle() {
    const next = this.draftTitle().trim();
    if (!next) {
      this.draftTitle.set(this.title());
      return;
    }
    if (next === this.title()) return;
    const card = await this.api.patch<WireCard>(`/cards/${this.cardId()}`, { title: next });
    this.state?.updateCard(card);
  }

  onTitleInput(target: HTMLTextAreaElement) {
    this.draftTitle.set(target.value);
    this.resizeTitleInput(target);
  }

  async toggleLabel(labelId: string) {
    if (!this.state) return;
    const current = this.labelIds();
    const next = current.includes(labelId)
      ? current.filter((id) => id !== labelId)
      : [...current, labelId];
    this.state.setCardLabels(this.cardId(), next);
    try {
      await this.api.put(`/cards/${this.cardId()}/labels`, { labelIds: next });
    } catch (e) {
      this.state.setCardLabels(this.cardId(), current);
      throw e;
    }
  }

  async toggleAssignee(userId: string) {
    if (!this.state) return;
    const assignableIds = new Set(this.state.assignableMembers().filter((member) => member.role !== "observer").map((member) => member.userId));
    const current = this.assigneeIds().filter((id) => assignableIds.has(id));
    const next = current.includes(userId)
      ? current.filter((id) => id !== userId)
      : [...current, userId];
    this.state.setCardAssignees(this.cardId(), next);
    try {
      await this.api.put(`/cards/${this.cardId()}/assignees`, { userIds: next });
    } catch (e) {
      this.state.setCardAssignees(this.cardId(), current);
      throw e;
    }
  }

  async setDueDate(dateStr: string, slot: DueDateSlotSelection = "anyTime") {
    const dueDateLocalDate = dateStr || null;
    const card = await this.api.patch<WireCard>(`/cards/${this.cardId()}`, {
      dueDateLocalDate,
      dueDateSlot: dueDateLocalDate ? slot : null,
    });
    this.state?.updateCard(card);
    if (!dueDateLocalDate) this.datePickerOpen.set(false);
  }

  toggleDatePicker(event: MouseEvent) {
    event.stopPropagation();
    this.datePickerOpen.update((v) => !v);
  }

  dueDateInputValue(): string {
    return dueDateInputValue(this.dueDateLocalDate());
  }

  dueDateSlot(): DueDateSlotSelection {
    return dueDateSlotFor(this.dueDateSlotValue());
  }

  dueDateText(): string {
    return this.dueDateLocalDate()
      ? formatDueDate(this.dueDateLocalDate(), this.dueDateSlotValue(), this.dueDateTimezone())
      : $localize`No due date`;
  }

  private resizeTitleInput(input = this.titleInput()?.nativeElement) {
    if (!input) return;
    if (!SUPPORTS_FIELD_SIZING) {
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight}px`;
    }
    // The title textarea grows with its content, which changes the panel's height while it is open,
    // so placement has to run again rather than keep the height it was first measured at.
    this.panel.reposition();
  }
}
