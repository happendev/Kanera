import type { ElementRef, OnDestroy } from "@angular/core";
import { ChangeDetectionStrategy, Component, effect, inject, input, signal, viewChild } from "@angular/core";
import { FitLabelsDirective } from "./fit-labels.directive";
import { PanelStackService } from "./panel-stack.service";

/** Per-instance so `aria-controls` still resolves if a page ever renders two toolbars. */
let nextControlsId = 0;

/**
 * The app's one page toolbar — row 2 of the canonical page chrome, the same four slots in the same
 * order on every view of every page that has one (Board, My Cards, Team Cards):
 *
 * **Search** (`ptSearch`) → **view controls** (`ptControls`: only the current view's own, such as a
 * calendar's month or a timeline's zoom) → **filters** (`ptFilters`: Filter and its inline chips) →
 * pinned right, **Completed and Display** (`ptEnd`). A view with nothing for a slot leaves it empty;
 * the order never changes. `ptTail` (a bulk-selection bar) sits after everything.
 *
 * ## One row, always
 *
 * The row never wraps. When it runs short, in this order: the filter chips fold into "+n" (they are
 * the one flexible item, see k-filter-bar), then labels drop to icons from the end (kFitLabels on the
 * row), then search narrows to its floor. A third row under the header, which Calendar, Timeline and
 * Work done each used to grow, is what the redesign removed.
 *
 * ## Phones
 *
 * Below `$bp-collapse` the view controls, filters and the end slot collapse into one anchored panel
 * instead of stacking into a sticky bar. Two ways to open it:
 *
 * - the bar's own `⚙` trigger beside a full-width search field (the default), or
 * - `headerTriggers`: the page's phone header carries search and filter icons (the board's one-row
 *   phone header). The bar then shows only while `searchOpen` is set, and the page opens the panel
 *   with `togglePanel(trigger)` from its filter icon. Hidden, the bar has no height, so the panel
 *   drops from just under the header.
 *
 * Two constraints a future change must not break:
 *
 * - **No `z-index` on the open panel.** It registers with `PanelStackService`, which assigns the
 *   whole open set a deterministic `--z-panel`-derived order.
 * - **No `transform`, `filter`, `backdrop-filter`, `will-change`, `contain` or `container-type`** on
 *   the toolbar or the panel, ever. Any of them makes the element the containing block for every
 *   `position: fixed` picker inside it, which would then anchor to the toolbar instead of the
 *   viewport and drift off-screen. `AnchoredPanelDirective` warns in dev mode if this is broken.
 */
@Component({
  selector: "k-page-toolbar",
  standalone: true,
  imports: [FitLabelsDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class.has-header-triggers]": "headerTriggers()",
    "[class.is-search-open]": "searchOpen()",
  },
  template: `
    <div class="pt-bar">
      <div class="pt-main" kFitLabels>
        <div class="pt-search">
          <ng-content select="[ptSearch]" />
        </div>

        <!--
          On a wide row the body is display: contents, so its three slots are direct flex items of
          the row. On a phone it is the anchored panel.
        -->
        <div class="pt-controls" [id]="controlsId" #controlsBody [class.is-open]="open()">
          <div class="pt-view"><ng-content select="[ptControls]" /></div>
          <div class="pt-filters"><ng-content select="[ptFilters]" /></div>
          <div class="pt-end"><ng-content select="[ptEnd]" /></div>
        </div>
      </div>

      <div class="pt-tail">
        @if (showCompact() && !headerTriggers()) {
          <button
            #compactTrigger
            type="button"
            class="pt-compact"
            [class.is-set]="compactActive()"
            [disabled]="disabled()"
            [attr.aria-expanded]="open()"
            [attr.aria-controls]="controlsId"
            [attr.aria-label]="open() ? hideControlsLabel : showControlsLabel"
            (click)="toggle($event)"
          >
            <i class="ti ti-adjustments-horizontal" aria-hidden="true"></i>
          </button>
        }
        <ng-content select="[ptTail]" />
      </div>
    </div>
  `,
  styleUrl: "./page-toolbar.component.scss",
})
export class PageToolbarComponent implements OnDestroy {
  /**
   * Accents the `⚙`. This is the only signal a phone user gets that filters are hiding rows behind a
   * collapsed panel, so it must be true whenever *any* control inside the panel is away from its
   * default — not just the Filter popover. A page with `headerTriggers` accents its own filter icon.
   */
  readonly compactActive = input(false);
  protected readonly hideControlsLabel = $localize`:Accessible label for the phone toolbar toggle:Hide filters and sorting`;
  protected readonly showControlsLabel = $localize`:Accessible label for the phone toolbar toggle:Show filters and sorting`;
  readonly disabled = input(false);
  /** False when a view projects no responsive controls, avoiding an empty drawer trigger. */
  readonly showCompact = input(true);
  /** The page's phone header carries the search and filter triggers (see the class comment). */
  readonly headerTriggers = input(false);
  /** With `headerTriggers`, whether the bar (search, and the tail) shows on a phone. */
  readonly searchOpen = input(false);

  readonly controlsId = `k-page-toolbar-controls-${nextControlsId++}`;

  private readonly panelStack = inject(PanelStackService);
  private readonly controlsBody = viewChild<ElementRef<HTMLElement>>("controlsBody");
  private readonly compactTrigger = viewChild<ElementRef<HTMLElement>>("compactTrigger");
  /** The header icon that opened the panel, which must not count as an outside click. */
  private externalTrigger: HTMLElement | null = null;
  private unregister: (() => void) | null = null;

  protected readonly open = signal(false);
  /** For the page's own trigger's `aria-expanded`. */
  readonly panelOpen = this.open.asReadonly();

  constructor() {
    effect(() => {
      const open = this.open();
      const hostEl = this.controlsBody()?.nativeElement ?? null;
      // The expanded body registers as a stack layer rather than hand-rolling a document click
      // handler, because that is what makes nesting behave: PanelStackService derives layer parenting
      // from DOM containment, so a picker opened from inside the panel becomes a *child* layer. An
      // outside click that lands in the picker then cannot dismiss the panel underneath it, and
      // Escape closes the picker first and the panel second — with no bespoke guard here.
      if (!open || !hostEl) {
        this.unregister?.();
        this.unregister = null;
        return;
      }
      if (this.unregister) return;
      this.unregister = this.panelStack.register({
        hostEl,
        // The trigger toggles the panel itself. Without this the stack's capture-phase listener would
        // dismiss on the very click `toggle` is about to read as "close", and it would reopen.
        keepOpenWithin: () => [this.compactTrigger()?.nativeElement, this.externalTrigger ?? undefined],
        dismiss: () => this.open.set(false),
      });
    });
  }

  ngOnDestroy(): void {
    this.unregister?.();
    this.unregister = null;
  }

  /**
   * `stopPropagation` keeps this click from reaching anything that would act on it a second time;
   * the stack has already seen it in the capture phase, which is how an open picker gets dismissed.
   */
  protected toggle(event: MouseEvent): void {
    event.stopPropagation();
    this.open.update((open) => !open);
  }

  /** Opens or closes the phone panel from a trigger the page renders (`headerTriggers`). */
  togglePanel(event: MouseEvent): void {
    event.stopPropagation();
    this.externalTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.open.update((open) => !open);
  }

  closePanel(): void {
    this.open.set(false);
  }
}
