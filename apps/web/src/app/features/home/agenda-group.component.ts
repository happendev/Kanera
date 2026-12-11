import { ChangeDetectionStrategy, Component, computed, input, output, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import type { HomeItem } from "@kanera/shared/dto";
import { AgendaItemRowComponent, type AgendaDueDateChange } from "./agenda-item-row.component";

/**
 * Rows shown before the "Show N more" affordance appears. Five, so the filtered list and its quick
 * actions sit above the fold on a laptop with the summary and filter over them.
 */
const COLLAPSED_LIMIT = 5;

/**
 * One bucket of the agenda, with its count badge and its own expansion state.
 *
 * A group is only rendered when it has items (`HomeState.groups()` filters empty ones out), so
 * this never has to render an empty heading.
 */
@Component({
  selector: "k-agenda-group",
  standalone: true,
  imports: [AgendaItemRowComponent, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="agenda-group" [attr.data-bucket]="bucket()">
      <!-- A lone group's heading would only repeat the filter above it, so it is read, not shown. -->
      <header class="agenda-group-header" [class.is-hidden]="!showHeading()">
        <h3>{{ label() }}</h3>
        @if (showHeading()) {
          <span class="agenda-count" [class.is-danger]="bucket() === 'overdue'">{{ count() }}</span>
        }
        @if (truncated()) {
          <!-- The server capped the merged list, so the rest genuinely is not here to expand. -->
          <a class="agenda-see-all" routerLink="/my-cards"><ng-container i18n="Link to the full list">See all</ng-container> <i aria-hidden="true" class="ti ti-arrow-narrow-right"></i></a>
        }
      </header>
      <div class="agenda-rows">
        @for (item of visibleItems(); track item.id) {
          <k-agenda-item-row [item]="item" [today]="today()" [actionsDisabled]="actionsDisabled()" [busy]="busyIds().has(item.id)"
            (activated)="itemActivated.emit(item)" (completeRequested)="completeRequested.emit(item)" (dueDateRequested)="dueDateRequested.emit({ item, change: $event })" />
        }
      </div>
      @if (hiddenCount() > 0) {
        <button type="button" class="agenda-more" (click)="expanded.set(true)" i18n="Button: reveal the collapsed agenda rows">Show {{ hiddenCount() // i18n(ph="count") }} more</button>
      }
    </section>
  `,
  styleUrl: "./agenda-group.component.scss",
})
export class AgendaGroupComponent {
  readonly bucket = input.required<string>();
  readonly label = input.required<string>();
  readonly items = input.required<HomeItem[]>();
  /** Exact server count, which can exceed `items.length` when the horizon was capped. */
  readonly count = input.required<number>();

  /** The viewer's "today" (YYYY-MM-DD), for how late an overdue row is. */
  readonly today = input("");
  readonly showHeading = input(true);
  readonly actionsDisabled = input(false);
  /** Rows with a quick action in flight. */
  readonly busyIds = input<ReadonlySet<string>>(new Set());

  readonly itemActivated = output<HomeItem>();
  readonly completeRequested = output<HomeItem>();
  readonly dueDateRequested = output<{ item: HomeItem; change: AgendaDueDateChange }>();

  readonly expanded = signal(false);

  readonly visibleItems = computed(() =>
    this.expanded() ? this.items() : this.items().slice(0, COLLAPSED_LIMIT));

  readonly hiddenCount = computed(() => Math.max(0, this.items().length - this.visibleItems().length));

  /** True when the server sent fewer rows than it counted, so expanding cannot reveal the rest. */
  readonly truncated = computed(() => this.count() > this.items().length);
}
