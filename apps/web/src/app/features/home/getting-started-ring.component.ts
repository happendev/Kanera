import { ChangeDetectionStrategy, Component, computed, inject } from "@angular/core";
import { icu } from "../../core/i18n/icu";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { GettingStartedLayout } from "./getting-started-layout.service";

/**
 * Getting started, folded to its progress in the corner of the greeting. Pressing it opens the
 * checklist under the greeting (`k-getting-started`), and pressing it again folds it back, so setup
 * stays one click away without sitting above the day's work.
 *
 * Shown while steps are left and the checklist is on home; see `GettingStartedLayout.showRing`.
 */
@Component({
  selector: "k-getting-started-ring",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (layout.showRing()) {
      <button
        type="button"
        class="gsr-button"
        [class.is-open]="!layout.collapsed()"
        [attr.aria-expanded]="!layout.collapsed()"
        aria-controls="getting-started"
        kTooltip="Getting started"
        i18n-kTooltip="Tooltip on home's setup progress ring, which opens the getting started checklist"
        (click)="layout.toggle()"
      >
        <span class="gsr-ring" [style.--gs-progress]="layout.percent()" aria-hidden="true"></span>
        <span class="gsr-text" aria-hidden="true">{{ text() }}</span>
        <!-- Named for the checklist it opens, which "Setup" alone would not say to a screen reader. -->
        <span class="gsr-sr"><ng-container i18n="Getting started checklist heading">Getting started</ng-container>, {{ label() }}</span>
      </button>
    }
  `,
  styles: [`
    :host {
      display: contents;
    }

    .gsr-button {
      position: relative;
      height: var(--h-md);
      display: inline-flex;
      align-items: center;
      gap: var(--space-2);
      padding: 0 12px 0 7px;
      color: var(--text-muted);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 999px;
      font-size: var(--text-sm);
      font-weight: 500;
      white-space: nowrap;
      transition: color var(--motion-fast), border-color var(--motion-fast), background var(--motion-fast);
    }

    /* Restated: the global button reset floods every button with accent on hover. */
    .gsr-button:hover:not(:disabled) {
      color: var(--text);
      background: var(--surface-2);
      border-color: var(--border-strong);
    }

    .gsr-button.is-open {
      color: var(--text);
      border-color: var(--border-strong);
    }

    /* The same conic ring as the checklist's header and the account menu entry, so all three read as
       one thing. */
    .gsr-ring {
      flex: none;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: conic-gradient(var(--accent) calc(var(--gs-progress, 0) * 1%), var(--border-strong) 0);
      mask: radial-gradient(farthest-side, transparent calc(100% - 3.5px), #000 calc(100% - 3px));
    }

    .gsr-sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    .gsr-text {
      font-variant-numeric: tabular-nums;
    }

    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .gsr-button {
        height: 44px;
      }
    }
  `],
})
export class GettingStartedRingComponent {
  readonly layout = inject(GettingStartedLayout);

  readonly text = computed(() =>
    icu($localize`:Home setup progress ring - how many getting started steps are done:Setup {done} of {total}`, {
      done: this.layout.done(),
      total: this.layout.total(),
    }));

  /** The visible text says "Setup"; the accessible name spells the progress out. */
  readonly label = computed(() =>
    icu($localize`:Getting started checklist progress for screen readers:{done} of {total} steps done`, {
      done: this.layout.done(),
      total: this.layout.total(),
    }));
}
