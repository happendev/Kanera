import type { OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import type { CardRecurrenceDetail, CardRecurrenceRunRow } from "@kanera/shared/dto";
import type { WireCard, WireCardSummary, WireList } from "@kanera/shared/events";
import {
  CARD_RECURRENCE_FREQUENCIES,
  CARD_RECURRENCE_MAX_COUNT,
  CARD_RECURRENCE_MAX_INTERVAL,
  CARD_RECURRENCE_MONTH_WEEKS,
  nextRecurrenceDate,
  recurrenceDateAfterCompletion,
  recurrenceIsOver,
  shiftDateWith,
  type CardRecurrenceEnd,
  type CardRecurrenceFrequency,
  type CardRecurrenceMode,
  type CardRecurrenceMonthlyOn,
  type CardRecurrencePattern,
  type CardRecurrenceRule,
  type CardRecurrenceTiming,
} from "@kanera/shared/recurrence";
import { ApiClient, apiErrorMessage } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { icu } from "../../core/i18n/icu";
import { ANCHORED_HOST_STYLES, type AnchoredPanelPlacement } from "../../shared/anchored-panel";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { formatDate, formatTime } from "../../shared/date-format";
import { localDateKey, parseDateKey, viewerTimeZone } from "../../shared/day-key.util";
import { SegmentedComponent, type SegmentedOption } from "../../shared/segmented.component";
import { BoardState } from "./board-state";
import { WEEKDAYS_MONDAY_FIRST, weekdayName } from "./card-recurrence.util";

const MODE_OPTIONS: SegmentedOption<CardRecurrenceMode>[] = [
  { id: "schedule", label: $localize`:Repeat option - the next card appears on its date whatever happened to this one:On schedule` },
  { id: "completion", label: $localize`:Repeat option - the next card appears once this one is completed:When completed` },
];

const WEEK_LABELS: Record<(typeof CARD_RECURRENCE_MONTH_WEEKS)[number], string> = {
  1: $localize`:Which weekday of the month, e.g. first Monday:first`,
  2: $localize`:Which weekday of the month, e.g. second Monday:second`,
  3: $localize`:Which weekday of the month, e.g. third Monday:third`,
  4: $localize`:Which weekday of the month, e.g. fourth Monday:fourth`,
  [-1]: $localize`:Which weekday of the month, e.g. last Monday:last`,
};

/**
 * The repeat rule of one card: how often, when the next card appears, and what the rule has done so far.
 *
 * Nothing is saved until Save, because half-edited rules ("every 2" on the way to "every 21") would
 * move the next date under other people. The next date shown while editing uses the same shared date
 * code as the server, and the server's own answer replaces it on save.
 */
@Component({
  selector: "k-recurrence-popover",
  imports: [RouterLink, SegmentedComponent],
  hostDirectives: [AnchoredPanelDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- Contained like the reminder popover: keys typed here must not drive a context menu around it,
         and clicks must not reach the card underneath. Escape still reaches the panel's dismissal. -->
    <div class="rcp-panel" role="dialog" aria-label="Repeat" i18n-aria-label="Name of the panel that sets a card's repeat rule" (keydown)="$event.key === 'Escape' || $event.stopPropagation()" (click)="$event.stopPropagation()">
      <div class="rcp-head">
        <i aria-hidden="true" class="ti ti-repeat"></i>
        <span class="rcp-title" i18n="Panel heading - make a card repeat">Repeat</span>
        @if (createdCount(); as text) { <span class="rcp-count">{{ text }}</span> }
      </div>

      @if (loading()) {
      <p class="rcp-note" role="status" i18n>Loading…</p>
      } @else {
      @if (detail()?.currentCard; as current) {
      <p class="rcp-notice">
        <ng-container i18n="Notice on an earlier card of a repeating series; a link to the newest card follows">This repeat has moved on to</ng-container>
        <a [routerLink]="pathOf(current.url)" (click)="dismissed.emit()">{{ current.key }}</a>
      </p>
      }
      @if (stoppedNotice(); as notice) { <p class="rcp-notice">{{ notice }}</p> }

      <k-segmented class="rcp-mode" [options]="modeOptions" [value]="mode()" [showLabels]="true" [equalWidths]="true" ariaLabel="When the next card is created" i18n-ariaLabel (valueChange)="mode.set($event)" />

      <div class="rcp-row">
        <label class="rcp-label" [attr.for]="ids + '-interval'">
          @if (mode() === "completion") { <ng-container i18n="Label before a number and a unit: how long after completing a card the next one is due, e.g. Due in 2 weeks">Due in</ng-container> }
          @else { <ng-container i18n="Label before a number and a unit, e.g. Every 2 weeks">Every</ng-container> }
        </label>
        <input class="rcp-number" [id]="ids + '-interval'" type="number" inputmode="numeric" min="1" [attr.max]="maxInterval" [value]="interval()" (input)="interval.set(numberFrom($event, 1, maxInterval))" />
        <select class="rcp-grow" aria-label="Repeat unit" i18n-aria-label="Label of the day, week, month or year choice" (change)="frequency.set($any($event.target).value)">
          @for (unit of units(); track unit.id) { <option [value]="unit.id" [selected]="unit.id === frequency()">{{ unit.label }}</option> }
        </select>
      </div>

      @if (mode() === "schedule") {
      @switch (frequency()) {
      @case ("weekly") {
      <div class="rcp-weekdays" role="group" aria-label="Weekdays" i18n-aria-label>
        @for (day of weekdays; track day.id) {
        <button type="button" class="k-tile" [class.is-selected]="chosenWeekdays().has(day.id)" [attr.aria-pressed]="chosenWeekdays().has(day.id)" [attr.aria-label]="day.name" (click)="toggleWeekday(day.id)">{{ day.short }}</button>
        }
      </div>
      }
      @case ("monthly") {
      <div class="rcp-row">
        <select class="rcp-grow" aria-label="Day of the month" i18n-aria-label (change)="monthlyType.set($any($event.target).value)">
          <option value="day" [selected]="monthlyType() === 'day'" i18n="Monthly repeat option; a day number follows">On day</option>
          <option value="weekday" [selected]="monthlyType() === 'weekday'" i18n="Monthly repeat option; e.g. first Monday follows">On the</option>
          <option value="lastWorkingDay" [selected]="monthlyType() === 'lastWorkingDay'" i18n="Monthly repeat option">On the last working day</option>
        </select>
        @if (monthlyType() === "day") {
        <input class="rcp-number" type="number" inputmode="numeric" min="1" max="31" aria-label="Day number" i18n-aria-label [value]="monthDay()" (input)="monthDay.set(numberFrom($event, 1, 31))" />
        }
      </div>
      @if (monthlyType() === "weekday") {
      <div class="rcp-row">
        <select class="rcp-grow" aria-label="Week of the month" i18n-aria-label (change)="monthWeek.set($any(+$any($event.target).value))">
          @for (week of monthWeeks; track week.id) { <option [value]="week.id" [selected]="week.id === monthWeek()">{{ week.label }}</option> }
        </select>
        <select class="rcp-grow" aria-label="Weekday" i18n-aria-label (change)="monthWeekday.set(+$any($event.target).value)">
          @for (day of weekdays; track day.id) { <option [value]="day.id" [selected]="day.id === monthWeekday()">{{ day.name }}</option> }
        </select>
      </div>
      }
      }
      @case ("yearly") {
      <div class="rcp-row">
        <label class="rcp-label" [attr.for]="ids + '-yearly'" i18n="Label before a date field, e.g. On 4 March">On</label>
        <input class="rcp-grow" [id]="ids + '-yearly'" type="date" [value]="yearlyDate()" (change)="setYearlyDate($any($event.target).value)" />
      </div>
      }
      }
      }

      <label class="rcp-check">
        <input type="checkbox" [checked]="workingDaysOnly()" (change)="workingDaysOnly.set($any($event.target).checked)" />
        <span i18n="Repeat option: a date on a weekend moves to the next working day">Move weekend dates to Monday</span>
      </label>
      @if (mode() === "schedule") {
      <label class="rcp-check">
        <input type="checkbox" [checked]="skipIfOpen()" (change)="skipIfOpen.set($any($event.target).checked)" />
        <span i18n="Repeat option">Skip while the last card is still open</span>
      </label>
      }

      <div class="rcp-row">
        <label class="rcp-label" [attr.for]="ids + '-ends'" i18n="Label: when a repeat rule stops">Ends</label>
        <select class="rcp-grow" [id]="ids + '-ends'" (change)="endsType.set($any($event.target).value)">
          <option value="never" [selected]="endsType() === 'never'" i18n="Repeat end option">Never</option>
          <option value="after" [selected]="endsType() === 'after'" i18n="Repeat end option; a number of cards follows">After a number of cards</option>
          <option value="on" [selected]="endsType() === 'on'" i18n="Repeat end option; a date follows">On a date</option>
        </select>
      </div>
      @if (endsType() === "after") {
      <div class="rcp-row">
        <span class="rcp-label" aria-hidden="true"></span>
        <input class="rcp-grow" type="number" inputmode="numeric" min="1" [attr.max]="maxCount" aria-label="Number of new cards" i18n-aria-label [value]="endsCount()" (input)="endsCount.set(numberFrom($event, 1, maxCount))" />
      </div>
      } @else if (endsType() === "on") {
      <div class="rcp-row">
        <span class="rcp-label" aria-hidden="true"></span>
        <input class="rcp-grow" type="date" aria-label="End date" i18n-aria-label [value]="endsDate()" (change)="endsDate.set($any($event.target).value)" />
      </div>
      }

      <div class="rcp-row">
        <label class="rcp-label" [attr.for]="ids + '-list'" i18n="Label: the list new cards are created in">List</label>
        <select class="rcp-grow" [id]="ids + '-list'" (change)="listId.set($any($event.target).value)">
          @for (list of lists(); track list.id) { <option [value]="list.id" [selected]="list.id === listId()">{{ list.name }}</option> }
        </select>
      </div>

      <p class="rcp-next" aria-live="polite" [class.is-error]="!!problem()">{{ problem() ?? preview() }}</p>
      <p class="rcp-note" i18n>New cards copy this one with its checklists unticked. Comments and attachments stay here.</p>

      @if (runs().length) {
      <details class="rcp-history">
        <summary i18n="Heading of the list of cards a repeat rule created or skipped">History</summary>
        <ul>
          @for (run of runs(); track run.date) {
          <li>
            <span class="rcp-run-date">{{ dateLabel(run.date) }}</span>
            @if (run.card; as made) {
            <a [routerLink]="pathOf(made.url)" (click)="dismissed.emit()">{{ made.key }}</a>
            } @else {
            <span class="rcp-run-text" [class.is-error]="run.status === 'failed'">{{ runLabel(run) }}</span>
            }
          </li>
          }
        </ul>
      </details>
      }

      <div class="rcp-foot">
        @if (error(); as message) { <p class="rcp-error" role="alert">{{ message }}</p> }
        @if (canStop()) {
        <button type="button" class="rcp-stop" [disabled]="saving()" (click)="stop()" i18n="Button: remove a card's repeat rule">Stop repeating</button>
        }
        <button type="button" class="rcp-save" [disabled]="saving() || !!problem()" (click)="save()" i18n>Save</button>
      </div>
      }
    </div>
  `,
  styles: [
    ANCHORED_HOST_STYLES,
    `
    .rcp-panel {
      width: 100%;
      max-height: var(--ap-max-height, 600px);
      overflow-y: auto;
      overscroll-behavior: contain;
      box-sizing: border-box;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      text-align: start;
      background: var(--surface-overlay);
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-pop);
      color: var(--text);
      font-size: var(--text-base);
      font-weight: 400;

      /* A column of fixed-height rows in a scroller: none of them may be squeezed instead of scrolled. */
      > * { flex: none; }
    }

    .rcp-head {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--overlay-separator);

      > i { color: var(--accent); font-size: var(--text-lg); }
    }

    .rcp-title {
      font-size: var(--text-sm);
      font-weight: 700;
    }

    .rcp-count {
      margin-left: auto;
      color: var(--text-muted);
      font-size: var(--text-xs);
      font-weight: 600;
    }

    p { margin: 0; }

    .rcp-notice {
      padding: 6px 8px;
      border-radius: var(--radius-sm);
      background: var(--overlay-selected, var(--accent-soft));
      font-size: var(--text-sm);
    }

    .rcp-mode {
      --sg-fill-width: 100%;
      --sg-fill-flex: 1 1 0;
    }

    .rcp-row {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .rcp-label {
      flex: 0 0 44px;
      color: var(--text-muted);
      font-size: var(--text-sm);
      font-weight: 600;
    }

    .rcp-panel select,
    .rcp-panel input[type="number"],
    .rcp-panel input[type="date"] {
      height: var(--h-md);
      min-width: 0;
      border-color: var(--overlay-border);
      border-radius: var(--radius-sm);
      font-size: var(--text-base);
    }

    .rcp-panel .rcp-grow { flex: 1 1 0; width: auto; }
    .rcp-panel .rcp-number { flex: 0 0 64px; width: 64px; }

    .rcp-weekdays {
      display: grid;
      grid-template-columns: repeat(7, minmax(0, 1fr));
      gap: 4px;

      button {
        height: var(--h-md);
        min-width: 0;
        padding: 0;
        overflow: hidden;
        font-size: var(--text-xs);
        font-weight: 600;
      }
    }

    .rcp-check {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      font-size: var(--text-sm);

      input { margin: 0; }
    }

    .rcp-next {
      padding-top: 10px;
      border-top: 1px solid var(--overlay-separator);
      font-size: var(--text-sm);
      font-weight: 600;

      &.is-error { color: var(--danger); }
    }

    .rcp-note {
      color: var(--text-muted);
      font-size: var(--text-xs);
      line-height: 1.4;
    }

    .rcp-history {
      font-size: var(--text-sm);

      summary {
        cursor: pointer;
        color: var(--text-muted);
        font-weight: 600;
      }

      ul {
        margin: 6px 0 0;
        padding: 0;
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      li {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
      }
    }

    .rcp-run-date { flex: none; }

    .rcp-run-text {
      min-width: 0;
      color: var(--text-muted);
      text-align: end;

      &.is-error { color: var(--danger); }
    }

    .rcp-foot {
      position: sticky;
      bottom: -10px;
      margin-bottom: -10px;
      padding-block: 8px 10px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      border-top: 1px solid var(--overlay-separator);
      background: var(--surface-overlay);
    }

    .rcp-error {
      flex: 1 0 100%;
      color: var(--danger);
      font-size: var(--text-sm);
    }

    .rcp-stop,
    .rcp-save {
      height: var(--h-md);
      padding: 0 10px;
      border-radius: var(--radius-sm);
      cursor: pointer;
      font-size: var(--text-base);
      font-weight: 600;
    }

    .rcp-stop {
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-muted);

      &:hover:not(:disabled) {
        background: var(--danger-soft);
        color: var(--danger);
      }
    }

    .rcp-save {
      margin-left: auto;
      border: 1px solid var(--accent);
      background: var(--accent);
      color: var(--accent-fg);

      &:hover:not(:disabled) {
        background: var(--accent-hover);
        border-color: var(--accent-hover);
      }

      &:disabled {
        cursor: not-allowed;
        opacity: 0.45;
      }
    }

    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .rcp-panel select,
      .rcp-panel input[type="number"],
      .rcp-panel input[type="date"],
      .rcp-weekdays button,
      .rcp-stop,
      .rcp-save { height: 44px; }

      .rcp-check,
      .rcp-history summary,
      .rcp-history li { min-height: 44px; align-items: center; }

      .rcp-history summary { line-height: 44px; }

      .rcp-history a {
        display: inline-flex;
        align-items: center;
        min-height: 44px;
      }
    }
  `,
  ],
})
export class RecurrencePopoverComponent implements OnInit {
  private readonly panel = inject(AnchoredPanelDirective);
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly auth = inject(AuthService);

  readonly card = input.required<WireCard | WireCardSummary>();
  readonly panelPlacement = input<AnchoredPanelPlacement | null>(null);
  readonly dismissed = output<void>();

  readonly ids = `rcp-${crypto.randomUUID()}`;
  readonly maxInterval = CARD_RECURRENCE_MAX_INTERVAL;
  readonly maxCount = CARD_RECURRENCE_MAX_COUNT;
  readonly modeOptions = MODE_OPTIONS;
  readonly weekdays = WEEKDAYS_MONDAY_FIRST.map((id) => ({ id, name: weekdayName(id), short: weekdayName(id, "short") }));
  readonly monthWeeks = CARD_RECURRENCE_MONTH_WEEKS.map((id) => ({ id, label: WEEK_LABELS[id] }));

  readonly detail = signal<CardRecurrenceDetail | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  readonly mode = signal<CardRecurrenceMode>("schedule");
  readonly frequency = signal<CardRecurrenceFrequency>("weekly");
  /** Null while a number field is empty or out of range, so a half-typed number is never saved. */
  readonly interval = signal<number | null>(1);
  readonly chosenWeekdays = signal<ReadonlySet<number>>(new Set());
  readonly monthlyType = signal<CardRecurrenceMonthlyOn["type"]>("day");
  readonly monthDay = signal<number | null>(1);
  readonly monthWeek = signal<(typeof CARD_RECURRENCE_MONTH_WEEKS)[number]>(1);
  readonly monthWeekday = signal(1);
  /** A full date because that is what a date field edits; only its day and month are used. */
  readonly yearlyDate = signal("");
  readonly workingDaysOnly = signal(false);
  readonly skipIfOpen = signal(false);
  readonly endsType = signal<CardRecurrenceEnd["type"]>("never");
  readonly endsCount = signal<number | null>(5);
  readonly endsDate = signal("");
  readonly listId = signal("");

  readonly lists = computed<Pick<WireList, "id" | "name">[]>(() => this.state.visibleLists());
  readonly runs = computed(() => this.detail()?.runs ?? []);
  readonly canStop = computed(() => !!this.card().recurrence || (!!this.detail()?.recurrence && !this.detail()?.currentCard));

  readonly units = computed(() => {
    const labels = this.unitLabels(this.interval() ?? 1);
    return CARD_RECURRENCE_FREQUENCIES.map((id) => ({ id, label: labels[id] }));
  });

  private readonly schedulePattern = computed<CardRecurrencePattern | null>(() => {
    const interval = this.interval();
    if (!interval) return null;
    switch (this.frequency()) {
      case "daily": return { frequency: "daily", interval };
      case "weekly": return this.chosenWeekdays().size ? { frequency: "weekly", interval, weekdays: [...this.chosenWeekdays()].sort((a, b) => a - b) } : null;
      case "monthly": {
        const on = this.monthlyOn();
        return on && { frequency: "monthly", interval, on };
      }
      case "yearly": {
        const [, month, day] = this.yearlyDate().split("-").map(Number);
        return month && day ? { frequency: "yearly", interval, month, day } : null;
      }
    }
  });
  /** How often in the shape the chosen mode takes: completion mode has no weekday or day of its own. */
  private readonly timing = computed<CardRecurrenceTiming | null>(() => {
    if (this.mode() === "completion") {
      const interval = this.interval();
      return interval ? { mode: "completion", pattern: { frequency: this.frequency(), interval } } : null;
    }
    const pattern = this.schedulePattern();
    return pattern && { mode: "schedule", pattern };
  });
  private readonly monthlyOn = computed<CardRecurrenceMonthlyOn | null>(() => {
    switch (this.monthlyType()) {
      case "day": { const day = this.monthDay(); return day ? { type: "day", day } : null; }
      case "weekday": return { type: "weekday", week: this.monthWeek(), weekday: this.monthWeekday() };
      case "lastWorkingDay": return { type: "lastWorkingDay" };
    }
  });
  private readonly ends = computed<CardRecurrenceEnd | null>(() => {
    switch (this.endsType()) {
      case "never": return { type: "never" };
      case "after": { const count = this.endsCount(); return count ? { type: "after", count } : null; }
      case "on": return this.endsDate() ? { type: "on", date: this.endsDate() } : null;
    }
  });

  /** The rule's dates follow the person setting it, as the server's do. */
  private readonly timezone = this.auth.user()?.timezone ?? viewerTimeZone();
  private readonly today = localDateKey(new Date());

  private readonly nextDate = computed<string | null>(() => {
    const timing = this.timing();
    if (!timing) return null;
    if (timing.mode === "completion") {
      const taken = this.runs().filter((run) => run.status === "created").map((run) => run.date);
      return recurrenceDateAfterCompletion({ pattern: timing.pattern, workingDaysOnly: this.workingDaysOnly() }, this.today, new Set(taken));
    }
    const { pattern } = timing;
    const card = this.card();
    const saved = this.detail()?.currentCard ? null : this.detail()?.recurrence ?? card.recurrence;
    const cardDate = card.dueDateLocalDate ?? card.startDateLocalDate;
    // The same anchor the server keeps: "every 2 weeks" holds its rhythm while other parts change.
    const keepsPhase = saved?.pattern.frequency === pattern.frequency && saved.pattern.interval === pattern.interval;
    const startsOn = keepsPhase ? saved.startsOn : cardDate ?? this.today;
    const after = cardDate && cardDate > this.today ? cardDate : this.today;
    return nextRecurrenceDate({ pattern, workingDaysOnly: this.workingDaysOnly(), startsOn }, after);
  });

  /** Why the rule cannot be saved yet, or null. */
  readonly problem = computed<string | null>(() => {
    if (!this.interval()) return $localize`:Repeat rule hint; max is a number:Enter a number from 1 to ${this.maxInterval}:max:`;
    if (this.mode() === "schedule" && this.frequency() === "weekly" && !this.chosenWeekdays().size) return $localize`:Repeat rule hint:Pick at least one weekday`;
    if (this.mode() === "schedule" && this.frequency() === "monthly" && !this.monthlyOn()) return $localize`:Repeat rule hint; max is a number:Enter a number from 1 to ${31}:max:`;
    if (!this.timing()) return $localize`:Repeat rule hint:Pick a date`;
    const ends = this.ends();
    if (!ends) return this.endsType() === "on" ? $localize`:Repeat rule hint:Pick an end date` : $localize`:Repeat rule hint; max is a number:Enter a number from 1 to ${this.maxCount}:max:`;
    const saved = this.detail()?.recurrence;
    const created = saved && saved.stopped !== "ended" && !this.detail()?.currentCard ? saved.created : 0;
    return recurrenceIsOver(ends, created, this.nextDate()!) ? $localize`:Repeat rule hint:This rule ends before the next card` : null;
  });

  readonly preview = computed(() => {
    const next = this.nextDate();
    if (!next) return "";
    const date = formatDate(next, "weekday");
    const card = this.card();
    if (this.mode() === "completion") {
      return card.startDateLocalDate && !card.dueDateLocalDate
        ? $localize`:Repeat preview; the new card has a start date but no due date; date is e.g. "Mon, 17 Nov":Complete this card today and the next one appears a few seconds later, starting ${date}:date:.`
        : $localize`:Repeat preview; date is e.g. "Mon, 17 Nov":Complete this card today and the next one appears a few seconds later, due ${date}:date:.`;
    }
    const time = formatTime(new Date(2000, 0, 1, 7));
    // A card with both dates appears on its start date, which keeps its distance from the due date.
    const appears = card.dueDateLocalDate && card.startDateLocalDate ? shiftDateWith(card.startDateLocalDate, card.dueDateLocalDate, next) : next;
    if (appears !== next) return $localize`:Repeat preview; dates are e.g. "Mon, 17 Nov", time is a clock time, zone is e.g. Europe/London:Next card on ${formatDate(appears, "weekday")}:date: at ${time}:time: (${this.zoneLabel()}:zone:), due ${date}:dueDate:.`;
    return $localize`:Repeat preview; date is e.g. "Mon, 17 Nov", time is a clock time, zone is e.g. Europe/London:Next card on ${date}:date: at ${time}:time: (${this.zoneLabel()}:zone:).`;
  });

  readonly createdCount = computed(() => {
    const saved = this.detail()?.recurrence;
    if (!saved || this.detail()?.currentCard || saved.ends.type !== "after") return null;
    return $localize`:How many of a repeat rule's cards exist so far, e.g. "3 of 5 created":${saved.created}:created: of ${saved.ends.count}:total: created`;
  });

  readonly stoppedNotice = computed(() => {
    const detail = this.detail();
    if (!detail || detail.currentCard) return null;
    switch (detail.recurrence?.stopped) {
      case "ended": return $localize`:Notice on a card whose repeat rule ran out:This repeat has ended. Save to start it again.`;
      case "plan": return $localize`:Notice on a card whose repeat rule was paused by the plan's limit:This repeat is paused because your plan's limit of repeating cards was reached.`;
      default: return null;
    }
  });

  constructor() {
    this.panel.configure({
      placement: () => {
        const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
        const phone = viewportWidth <= 560;
        return {
          align: "start",
          ...(phone ? {} : this.panelPlacement()),
          width: phone ? Math.round(viewportWidth - 16) : 320,
          margin: phone ? 8 : 12,
          maxHeight: 640,
          minHeight: 320,
        };
      },
      onDismiss: () => this.dismissed.emit(),
    });
  }

  ngOnInit(): void {
    const card = this.card();
    this.useDefaults(card);
    if (card.recurrence) this.use(card.recurrence);
    // Without a rule on the card it may still be an earlier card of a series, or one that stopped, and
    // the form should start from that rule. Wait for the answer instead of changing fields being edited.
    else this.loading.set(true);
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const detail = await this.api.get<CardRecurrenceDetail>(`/cards/${this.card().id}/recurrence`);
      this.detail.set(detail);
      if (this.loading() && detail.recurrence) this.use(detail.recurrence);
    } catch {
      // History is extra: the rule can still be set without it, and saving reports its own errors.
    } finally {
      this.loading.set(false);
    }
  }

  /** Every part of the form starts from the card's own date, so switching the unit needs no further input. */
  private useDefaults(card: WireCard | WireCardSummary): void {
    const key = card.dueDateLocalDate ?? card.startDateLocalDate ?? this.today;
    const date = parseDateKey(key);
    this.chosenWeekdays.set(new Set([date.getDay()]));
    this.monthDay.set(date.getDate());
    this.monthWeek.set(date.getDate() > 28 ? -1 : (Math.ceil(date.getDate() / 7) as 1 | 2 | 3 | 4));
    this.monthWeekday.set(date.getDay());
    this.yearlyDate.set(key);
    this.listId.set(card.listId);
  }

  private use(rule: CardRecurrenceRule): void {
    const { ends } = rule;
    this.mode.set(rule.mode);
    this.frequency.set(rule.pattern.frequency);
    this.interval.set(rule.pattern.interval);
    if (rule.mode === "schedule") this.useDays(rule.pattern);
    this.workingDaysOnly.set(rule.workingDaysOnly);
    this.skipIfOpen.set(rule.skipIfOpen);
    this.endsType.set(ends.type);
    if (ends.type === "after") this.endsCount.set(ends.count);
    if (ends.type === "on") this.endsDate.set(ends.date);
    // A list archived since then is not offered; the server would use the first list anyway.
    const lists = this.lists();
    this.listId.set(lists.some((list) => list.id === rule.listId) ? rule.listId : lists[0]?.id ?? this.card().listId);
  }

  private useDays(pattern: CardRecurrencePattern): void {
    if (pattern.frequency === "weekly") this.chosenWeekdays.set(new Set(pattern.weekdays));
    if (pattern.frequency === "monthly") {
      this.monthlyType.set(pattern.on.type);
      if (pattern.on.type === "day") this.monthDay.set(pattern.on.day);
      if (pattern.on.type === "weekday") {
        this.monthWeek.set(pattern.on.week);
        this.monthWeekday.set(pattern.on.weekday);
      }
    }
    if (pattern.frequency === "yearly") this.yearlyDate.set(this.comingDate(pattern.month, pattern.day));
  }

  /** The day's next date on the calendar; 29 February waits for a leap year so the field accepts it. */
  private comingDate(month: number, day: number): string {
    const suffix = `-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    let year = Number(this.today.slice(0, 4));
    while (`${year}${suffix}` < this.today || new Date(year, month - 1, day).getDate() !== day) year += 1;
    return `${year}${suffix}`;
  }

  toggleWeekday(day: number): void {
    this.chosenWeekdays.update((days) => {
      const next = new Set(days);
      if (!next.delete(day)) next.add(day);
      return next;
    });
  }

  setYearlyDate(value: string): void {
    if (value) this.yearlyDate.set(value);
  }

  numberFrom(event: Event, min: number, max: number): number | null {
    const value = Number((event.target as HTMLInputElement).value);
    return Number.isInteger(value) && value >= min && value <= max ? value : null;
  }

  dateLabel(date: string): string {
    return formatDate(date);
  }

  /** The API sends full links; inside the app only the path is followed. */
  pathOf(url: string): string {
    return new URL(url, window.location.origin).pathname;
  }

  runLabel(run: CardRecurrenceRunRow): string {
    switch (run.reason) {
      case "previousOpen": return $localize`:Repeat history - no card was created for this date:Skipped, last card still open`;
      case "missed": return $localize`:Repeat history - no card was created for this date:Skipped, a later card covers it`;
      case "noList": return $localize`:Repeat history - no card could be created for this date:Failed, no list to create it in`;
      case "noOwner": return $localize`:Repeat history - no card could be created for this date:Failed, nobody left to own it`;
      case "error": return $localize`:Repeat history - no card could be created for this date:Failed`;
      // Created, but the card has since been deleted.
      case null: return $localize`:Repeat history - the card created for this date no longer exists:Card deleted`;
    }
  }

  async save(): Promise<void> {
    const timing = this.timing();
    const ends = this.ends();
    if (!timing || !ends || this.problem()) return;
    await this.write(() => this.api.put<CardRecurrenceDetail>(`/cards/${this.card().id}/recurrence`, {
      ...timing, ends,
      workingDaysOnly: this.workingDaysOnly(),
      skipIfOpen: this.mode() === "schedule" && this.skipIfOpen(),
      listId: this.listId(),
    }));
  }

  async stop(): Promise<void> {
    await this.write(() => this.api.delete<CardRecurrenceDetail>(`/cards/${this.card().id}/recurrence`));
  }

  private async write(request: () => Promise<CardRecurrenceDetail>): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      const { recurrence, currentCard } = await request();
      // The card event brings the same value; applying it here means the row never lags the click.
      this.state.updateCard({ ...this.card(), recurrence: recurrence && !recurrence.stopped && !currentCard ? recurrence : null });
      this.dismissed.emit();
    } catch (error) {
      // Kept inside the panel, where the plan limit and an already ended rule can be put right.
      this.error.set(apiErrorMessage(error, $localize`:Error when saving a card's repeat rule fails:Couldn't save the repeat. Try again.`));
    } finally {
      this.saving.set(false);
    }
  }

  private zoneLabel(): string {
    return this.timezone.replaceAll("_", " ");
  }

  private unitLabels(count: number): Record<CardRecurrenceFrequency, string> {
    return {
      daily: icu($localize`:Unit after "Every" and a number:{count, plural, one {day} other {days}}`, { count }),
      weekly: icu($localize`:Unit after "Every" and a number:{count, plural, one {week} other {weeks}}`, { count }),
      monthly: icu($localize`:Unit after "Every" and a number:{count, plural, one {month} other {months}}`, { count }),
      yearly: icu($localize`:Unit after "Every" and a number:{count, plural, one {year} other {years}}`, { count }),
    };
  }
}
