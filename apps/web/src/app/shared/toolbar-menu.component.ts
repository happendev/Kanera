import { ChangeDetectionStrategy, Component, input, signal } from "@angular/core";
import type { AnchoredPanelPlacement } from "./anchored-panel";
import { AnchoredPanelDirective } from "./anchored-panel.directive";
import { MenuDirective } from "./menu.directive";
import { TooltipDirective } from "./tooltip.directive";

/**
 * A labelled toolbar button that opens an anchored menu of whatever the page projects: the page
 * toolbar's right-hand Completed and Display controls, which every view renders in the same place
 * with its own rows (k-page-toolbar's ptEnd slot).
 *
 * Kept short on the row, because row 2 is read on every visit: Completed shows its noun and carries
 * its state ("Completed: hidden") in its tooltip, its accessible name and the engaged `is-set` look;
 * Display is its icon alone. Both keep their words in the phone's filter panel, whose rows are
 * full-width and labelled.
 *
 * The rows are the page's own `.k-menu-item` buttons, so their state and handlers stay with the view
 * that owns them. A row that acts (`menuitem`, `menuitemradio`) closes the menu; a toggle
 * (`menuitemcheckbox`) leaves it open, so several display options can be set in one visit.
 */
@Component({
  selector: "k-toolbar-menu",
  standalone: true,
  imports: [AnchoredPanelDirective, MenuDirective, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="menu-anchor">
      <button
        #trigger
        type="button"
        class="k-toolbar-btn k-toolbar-collapsible-label"
        [class.is-icon-only]="iconOnly()"
        [class.is-open]="open()"
        [class.is-set]="set()"
        [disabled]="disabled()"
        [attr.aria-expanded]="open()"
        aria-haspopup="menu"
        [attr.aria-label]="label()"
        [kTooltip]="label()"
        (click)="open.set(!open())"
      >
        <i [class]="'ti ti-' + icon()" aria-hidden="true"></i>
        <span>{{ text() ?? label() }}</span>
        @if (caret()) { <i class="ti ti-chevron-down k-toolbar-caret" aria-hidden="true"></i> }
      </button>
      @if (open()) {
        <div kMenu class="tm-panel k-scroll-fade" role="menu" [attr.aria-label]="label()" kAnchoredPanel [apAnchor]="trigger" [apPlacement]="placement" (apDismissed)="open.set(false)" (click)="onPanelClick($event)">
          <ng-content />
        </div>
      }
    </span>
  `,
  styleUrl: "./toolbar-menu.component.scss",
})
export class ToolbarMenuComponent {
  /** Tabler icon name without the `ti-` prefix. */
  readonly icon = input.required<string>();
  readonly label = input.required<string>();
  /** The toolbar's engaged treatment: something in this menu is away from its default. */
  readonly set = input(false);
  readonly disabled = input(false);
  /** A value trigger ("Group: List ▾") gets a caret; a noun ("Display") does not. */
  readonly caret = input(false);
  /** Shorter visible words than `label`, which stays the accessible name and tooltip. */
  readonly text = input<string | null>(null);
  /** The icon alone on the row (see the class comment); the label still names it everywhere. */
  readonly iconOnly = input(false);

  protected readonly open = signal(false);
  protected readonly placement: AnchoredPanelPlacement = { align: "end", gap: 4, width: 250, minHeight: 90, maxHeight: 560 };

  protected onPanelClick(event: MouseEvent): void {
    const row = (event.target as HTMLElement | null)?.closest<HTMLElement>(".k-menu-item");
    if (!row || row.matches(":disabled")) return;
    if (row.getAttribute("role") !== "menuitemcheckbox") this.open.set(false);
  }
}
