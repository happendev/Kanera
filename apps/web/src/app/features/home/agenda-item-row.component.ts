import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from "@angular/core";
import type { HomeItem } from "@kanera/shared/dto";
import { icu } from "../../core/i18n/icu";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { DatePickerPopover } from "../board/date-picker.popover";
import { dueDateInputValue, dueDateSlotFor, formatDueDate, type DueDateSlotSelection } from "../board/due-date.util";

/** Whole days from one YYYY-MM-DD wall-clock date to another, compared as dates, never instants. */
function daysBetween(from: string, to: string): number {
  return Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000));
}

/** A due-date change from the row's picker; an empty value clears the date. */
export interface AgendaDueDateChange {
  value: string;
  slot: DueDateSlotSelection;
}

/**
 * One agenda row: a card, or a checklist item shown with its parent card.
 *
 * Overdue rows carry two quick actions, Move date and Done, so clearing late work does not mean
 * opening each card. They appear on the row under the pointer or keyboard focus, and always on touch,
 * where there is no hover to reveal them.
 *
 * Home-local rather than shared — the shape is home's DTO and nothing else renders it.
 */
@Component({
  selector: "k-agenda-item-row",
  standalone: true,
  imports: [DatePickerPopover],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="agenda-item" [class.has-actions]="actionable()" [class.is-active]="pickerOpen()">
      <button type="button" class="agenda-row" (click)="activated.emit()">
        <span class="agenda-kind">
          <!--
            Match the app's established card/work icon vs a checklist. Deliberately NOT ti-checkbox:
            that glyph is a *ticked* box, which the app uses elsewhere to mean completed (see
            notifications-panel), and every row on this agenda is by definition still open.
          -->
          <i aria-hidden="true" class="ti ti-{{ item().kind === 'checklistItem' ? 'list-check' : 'layout-kanban' }}"></i>
        </span>
        <span class="agenda-main">
          <span class="agenda-title" [id]="titleId()">{{ item().title }}</span>
          <!-- One quiet line of context under the title: where the work lives, not what it is. -->
          <span class="agenda-meta">
            @if (item().cardTitle; as parent) {
              <span class="agenda-parent"><i class="ti ti-corner-down-right" aria-hidden="true"></i><span class="agenda-parent-name">{{ parent }}</span></span>
            }
            @if (showCardKeys()) { <span class="agenda-card-key">{{ item().cardKey }}</span> }
            <span class="agenda-board" [style.--board-color]="boardColor()">
              <i aria-hidden="true" class="ti ti-{{ boardIcon() }}"></i>
              <span class="agenda-board-name">{{ item().boardName }}</span>
            </span>
            @if (item().listName; as list) {
              <span class="agenda-list">{{ list }}</span>
            }
            @if (item().guestOrganisationName; as org) {
              <span class="agenda-guest">{{ org }}</span>
            }
          </span>
        </span>
        <span class="agenda-due" [class.is-overdue]="item().bucket === 'overdue'">{{ dueText() }}</span>
      </button>
      @if (actionable()) {
        <!-- Described by the row's title, so a screen reader hears which card each button acts on. -->
        <div class="agenda-actions">
          <span class="agenda-move">
            <button type="button" class="agenda-action" [class.is-active]="pickerOpen()" [disabled]="actionsDisabled() || busy()" aria-haspopup="dialog" [attr.aria-expanded]="pickerOpen()" [attr.aria-describedby]="titleId()" (click)="togglePicker($event)">
              <i class="ti ti-calendar-event" aria-hidden="true"></i>
              <span i18n="Button on an overdue agenda row: choose a new due date">Move date</span>
            </button>
            @if (pickerOpen()) {
              <k-date-picker
                [value]="pickerValue()"
                [slot]="pickerSlot()"
                (applyDate)="moveDate($event)"
                (clear)="moveDate({ value: '', slot: 'anyTime' })"
                (close)="pickerOpen.set(false)"
              />
            }
          </span>
          <button type="button" class="agenda-action" [disabled]="actionsDisabled() || busy()" [attr.aria-describedby]="titleId()" (click)="completeRequested.emit()">
            <i class="ti ti-check" aria-hidden="true"></i>
            <span i18n="completion|Button on an overdue agenda row: mark the card or checklist item complete">Done</span>
          </button>
        </div>
      }
    </div>
  `,
  styleUrl: "./agenda-item-row.component.scss",
})
export class AgendaItemRowComponent {
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;
  readonly item = input.required<HomeItem>();
  /** The viewer's "today" from the agenda payload (YYYY-MM-DD), for "3d late". */
  readonly today = input("");
  /** Offline or showing a cached day: writes would fail, so the quick actions stay inert. */
  readonly actionsDisabled = input(false);
  /** A write from this row is in flight. */
  readonly busy = input(false);

  readonly activated = output<void>();
  readonly completeRequested = output<void>();
  readonly dueDateRequested = output<AgendaDueDateChange>();

  readonly pickerOpen = signal(false);

  /** Quick actions are for clearing late work; rows still to come open the card instead. */
  readonly actionable = computed(() => this.item().bucket === "overdue");

  readonly titleId = computed(() => `agenda-title-${this.item().id}`);

  readonly boardIcon = computed(() => this.item().boardIcon || "layout-kanban");

  readonly boardColor = computed(() => {
    const token = this.item().boardIconColor;
    return token ? `var(--color-${token})` : "var(--text-muted)";
  });

  /**
   * Late work says how late in days ("3d late"), which a red date made people work out. Work that
   * fell overdue earlier today (its time slot has passed) keeps its date and time instead.
   */
  readonly dueText = computed(() => {
    const item = this.item();
    const today = this.today();
    if (item.bucket === "overdue" && today) {
      const days = daysBetween(item.dueDateLocalDate, today);
      if (days > 0) return icu($localize`:Agenda row - how many days past its due date an overdue item is; d is short for days:{count, plural, other {#d late}}`, { count: days });
    }
    return formatDueDate(item.dueDateLocalDate, item.dueDateSlot, item.dueDateTimezone);
  });

  readonly pickerValue = computed(() => dueDateInputValue(this.item().dueDateLocalDate));
  readonly pickerSlot = computed(() => dueDateSlotFor(this.item().dueDateSlot));

  togglePicker(event: MouseEvent): void {
    // The picker dismisses on an outside click in the capture phase; stopping here keeps the
    // trigger's own click from reopening what that dismissal just closed.
    event.stopPropagation();
    this.pickerOpen.update((open) => !open);
  }

  moveDate(change: AgendaDueDateChange): void {
    this.pickerOpen.set(false);
    this.dueDateRequested.emit(change);
  }
}
