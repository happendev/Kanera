import type { ElementRef } from "@angular/core";
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, viewChild } from "@angular/core";
import { icu } from "../../core/i18n/icu";
import { TooltipDirective } from "../tooltip.directive";
import { WEEKDAY_LABELS } from "../week-start";
import { buildProfileActivityGrid } from "./profile-activity-grid";

/**
 * A person's completed cards as a Monday-first week grid, with its Less/More legend. The Saturday
 * and Sunday rows show only when the visible weeks have weekend work (see `buildProfileActivityGrid`).
 *
 * Shared by the profile card and Team Cards' focused-person panel so a person's track record reads
 * the same wherever it appears. Cells are square and take their size from the host's width. By
 * default the grid spreads `weeks` columns across it (the popover, sized for 18). With `fill`, `weeks`
 * is the history on hand and the grid shows as many of the latest weeks as fit at the popover's cell
 * size, so a wide panel shows more history rather than bigger marks.
 */
@Component({
  selector: "k-activity-week-grid",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ag-grid" [style.--ag-weeks]="shownWeeks()" [style.--ag-days]="days()">
      <div class="ag-days" aria-hidden="true">
        <span class="ag-month-spacer"></span>
        @for (label of dayLabels(); track $index) {
          <span>{{ label }}</span>
        }
      </div>
      <div #body class="ag-body">
        @if (grid(); as g) {
          <div class="ag-months" aria-hidden="true">
            @for (month of g.months; track $index) {
              <span>{{ month }}</span>
            }
          </div>
          <!-- A picture of the history until days can be opened; then a group of day buttons, since
               an img role would hide them from assistive technology. -->
          <div class="ag-weeks" [attr.role]="selectable() ? 'group' : 'img'" [attr.aria-label]="gridLabel()">
            @for (week of g.weeks; track week[0].date) {
              <div class="ag-week">
                @for (cell of week; track cell.date) {
                  @if (cell.level === 'future') {
                    <i class="ag-cell is-future"></i>
                  } @else if (selectable()) {
                    <button
                      type="button"
                      class="ag-cell is-selectable"
                      [attr.data-level]="cell.level"
                      [attr.aria-label]="cell.label"
                      [kTooltip]="cell.label"
                      (click)="daySelected.emit(cell.date)"
                    ></button>
                  } @else {
                    <i class="ag-cell" [attr.data-level]="cell.level" [kTooltip]="cell.label"></i>
                  }
                }
              </div>
            }
          </div>
        } @else {
          <div class="ag-months"><span></span></div>
          <div class="ag-weeks">
            @for (week of skeletonWeeks(); track week) {
              <div class="ag-week">
                @for (day of dayLabels(); track $index) {
                  <i class="ag-cell is-skeleton"></i>
                }
              </div>
            }
          </div>
        }
      </div>
    </div>
    <div class="ag-legend" aria-hidden="true">
      <span i18n="Activity heatmap legend: low end of the scale">Less</span>
      @for (level of legendLevels; track level) {
        <i class="ag-cell" [attr.data-level]="level"></i>
      }
      <span i18n="Activity heatmap legend: high end of the scale">More</span>
    </div>
  `,
  styleUrl: "./activity-week-grid.component.scss",
})
export class ActivityWeekGridComponent {
  /** Completions per local day (days with none may be omitted); null paints the loading skeleton. */
  readonly counts = input<ReadonlyMap<string, number> | null>(null);
  /** Today's YYYY-MM-DD in the zone the counts were bucketed in; the grid ends on its week. */
  readonly today = input<string | null>(null);
  readonly weeks = input(18);
  /** Show only the latest weeks that fit the width at the popover's cell size (see the class). */
  readonly fill = input(false);
  /** Past days are buttons that emit `daySelected`; off, the grid is a picture. */
  readonly selectable = input(false);
  readonly daySelected = output<string>();

  private readonly body = viewChild.required<ElementRef<HTMLElement>>("body");
  private readonly bodyWidth = signal(0);

  /** Week columns on screen; read by hosts that summarise the visible window. */
  readonly shownWeeks = computed(() => {
    const available = this.weeks();
    const width = this.bodyWidth();
    if (!this.fill() || !width) return available;
    // A 13px cell and the 3px gap: the popover's cells at its 340px width.
    return Math.max(1, Math.min(available, Math.floor((width + 3) / 16)));
  });

  constructor() {
    // Unit-test DOMs have no ResizeObserver; the grid then shows every week it was given.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => this.bodyWidth.set(Math.round(entry?.contentRect.width ?? 0)));
    effect(() => observer.observe(this.body().nativeElement));
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }

  // Alternate rows only, as GitHub's grid does: seven labels in 12px rows overprint.
  protected readonly weekdayLabels = WEEKDAY_LABELS.map((label, index) => index % 2 === 0 && index < 6 ? label : "");
  protected readonly legendLevels = [0, 1, 2, 3, 4] as const;
  protected readonly skeletonWeeks = computed(() => Array.from({ length: this.shownWeeks() }, (_, index) => index));

  protected readonly grid = computed(() => {
    const counts = this.counts();
    const today = this.today();
    return counts && today ? buildProfileActivityGrid(counts, today, this.shownWeeks()) : null;
  });

  /**
   * Rows on screen. While loading the skeleton assumes the common case, an empty weekend, so most
   * grids keep their height when the data lands.
   */
  protected readonly days = computed(() => this.grid()?.days ?? 5);
  protected readonly dayLabels = computed(() => this.weekdayLabels.slice(0, this.days()));

  /** Completions in the weeks on screen; null while loading. */
  readonly shownTotal = computed(() => this.grid()?.total ?? null);

  protected readonly gridLabel = computed(() => {
    const grid = this.grid();
    return icu(
      $localize`:Accessible description of the completed-cards grid:{total, plural, one {# card completed} other {# cards completed}} over {activeDays, plural, one {# day} other {# days}} in the last {weeks, plural, one {# week} other {# weeks}}`,
      { total: grid?.total ?? 0, activeDays: grid?.activeDays ?? 0, weeks: this.shownWeeks() },
    );
  });
}
