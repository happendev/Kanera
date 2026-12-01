import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, input, output } from "@angular/core";
import { TooltipDirective } from "./tooltip.directive";

/** `accent` marks live work (in progress); `danger` and `warning` mark counts that need someone. */
export type StatTone = "neutral" | "accent" | "warning" | "danger";

/**
 * A row (or rows) of compact counts in one frame, divided by hairlines: the dense counterpart of
 * `k-stat-tile`, for panels and popovers where a row of 26px tiles would not fit. Both share one
 * reading order (label over number), the same muted zero and the same tone colours, so a count reads
 * the same in the profile card, the board overview and a Team Cards panel as it does on Home.
 *
 * Children are `k-stat`. The bar draws the frame and the rules; a host that already sits inside a
 * framed panel (a Team Cards person) restyles the bar's own element to drop the outer frame.
 *
 * On a popover or panel over the page, set `--stat-hover` to a lift that reads on that surface (the
 * page's --surface-2 is darker than --surface-overlay on dark) and `--stat-rule` to its separator.
 */
@Component({
  selector: "k-stat-bar",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ng-content />`,
  host: { "[style.--stat-columns]": "columns()" },
  styles: `
    :host {
      display: grid;
      grid-template-columns: repeat(var(--stat-columns), minmax(0, 1fr));
      /* The 1px gaps are the rules: every cell paints a 1px ring into them (see .stat), and the
         frame's overflow clips the rings at the outer edge. One mechanism for one row or several,
         without per-column border bookkeeping. */
      gap: 1px;
      overflow: hidden;
      border: 1px solid var(--stat-rule, var(--border));
      border-radius: var(--radius-md);
    }
  `,
})
export class StatBarComponent {
  /** Cells per row. Callers pick a count that fills every row, so no rule ends in an empty cell. */
  readonly columns = input(3);
}

/**
 * One count in a `k-stat-bar`. Static by default; `interactive` makes it a toggle button (a filter or
 * a drill-down), with `selected` as its pressed state. A null `value` is a loading skeleton the size
 * of the number, so the row keeps its height when the count lands.
 *
 * Projected content trails the number, for a badge that qualifies it (the Team Cards hourglass).
 */
@Component({
  selector: "k-stat",
  standalone: true,
  imports: [NgTemplateOutlet, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #body>
      <span class="stat-label">{{ label() }}</span>
      <span class="stat-value" [class.is-zero]="isZero()">
        @if (value() === null) {
          <span class="k-skeleton stat-skeleton" aria-hidden="true"></span>
        } @else {
          {{ value() }}
        }
        <ng-content />
      </span>
    </ng-template>
    @if (interactive()) {
      <button
        type="button"
        class="stat"
        [class]="'tone-' + tone()"
        [class.is-selected]="selected()"
        [attr.aria-pressed]="selected()"
        [disabled]="disabled()"
        [kTooltip]="tooltip()"
        (click)="activated.emit()"
      >
        <ng-container [ngTemplateOutlet]="body" />
      </button>
    } @else {
      <div class="stat is-static" [class]="'tone-' + tone()" [kTooltip]="tooltip()">
        <ng-container [ngTemplateOutlet]="body" />
      </div>
    }
  `,
  styleUrl: "./stat-bar.component.scss",
})
export class StatComponent {
  readonly label = input.required<string>();
  readonly value = input.required<number | string | null>();
  readonly tone = input<StatTone>("neutral");
  readonly interactive = input(false);
  readonly selected = input(false);
  readonly disabled = input(false);
  readonly tooltip = input<string | null>(null);

  readonly activated = output<void>();

  protected readonly isZero = computed(() => {
    const value = this.value();
    return value === 0 || value === "0";
  });
}
