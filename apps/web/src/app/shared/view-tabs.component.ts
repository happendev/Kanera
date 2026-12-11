import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from "@angular/core";
import type { AnchoredPanelPlacement } from "./anchored-panel";
import { AnchoredPanelDirective } from "./anchored-panel.directive";
import { MenuDirective } from "./menu.directive";
import { PageHeaderComponent } from "./page-header.component";
import type { SegmentedOption } from "./segmented.component";
import { TooltipDirective } from "./tooltip.directive";

/**
 * The view switch at the end of row 1 of a page header (Board, My Cards, Team Cards): one compact
 * segmented control on a wide row, a "Board view ▾" menu under the title on a phone.
 *
 * Only the active view is named; the others are icons with their names as tooltips and accessible
 * names. Seven labelled tabs made row 1 the busiest line on the page and pulled the eye away from the
 * board's name, so the switch stays one quiet control. The named segment is as wide as the longest
 * name in the set (every name is laid out in one grid cell, only the active one visible), so the
 * switch keeps its width from view to view and the controls beside it do not jump.
 *
 * Folded by the header rather than by a viewport breakpoint: `k-page-header` measures its own row
 * and sets `is-tight` (the active view loses its name too) and then `is-tabs-menu` (the switch becomes
 * the menu described next, styled as a row control) once the row cannot hold it
 * (PageHeaderComponent.measureFit). Every tab keeps its full name ("Board view") as its accessible
 * name and tooltip either way, so tests, screen readers and the keyboard sheet use one name.
 *
 * `menu` mode is the phone header's: the active view's name and a caret, opening an anchored menu
 * (never a bottom sheet) of every view. Whatever the page projects is appended below the views in
 * the same menu, which is where the phone board folds the header actions that do not fit its one
 * row (star, watch, members, overview, New card).
 */
@Component({
  selector: "k-view-tabs",
  standalone: true,
  imports: [AnchoredPanelDirective, MenuDirective, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (showTabs()) {
      <div class="vt-tabs" role="group" [attr.aria-label]="ariaLabel()">
        @for (option of options(); track option.id) {
          <button
            type="button"
            class="vt-tab"
            [class.is-active]="option.id === value()"
            [attr.aria-pressed]="option.id === value()"
            [attr.aria-label]="option.label"
            [disabled]="option.disabled"
            [kTooltip]="option.label"
            (click)="select(option.id)"
          >
            @if (option.icon) { <i class="ti ti-{{ option.icon }}" aria-hidden="true"></i> }
            @if (option.id === value()) {
              <span class="vt-label" aria-hidden="true">
                @for (name of options(); track name.id) {
                  <span class="vt-label-text" [class.is-current]="name.id === option.id">{{ name.shortLabel ?? name.label }}</span>
                }
              </span>
            }
          </button>
        }
      </div>
    } @else {
      <span class="vt-menu-anchor">
        <button
          #trigger
          type="button"
          class="vt-menu-trigger"
          [class.is-in-row]="mode() === 'tabs'"
          [class.is-open]="open()"
          [attr.aria-expanded]="open()"
          aria-haspopup="menu"
          [disabled]="allDisabled()"
          (click)="open.set(!open())"
        >
          @if (active()?.icon; as icon) { <i [class]="'ti ti-' + icon" aria-hidden="true"></i> }
          <span>{{ active()?.label ?? '' }}</span>
          <i class="ti ti-chevron-down vt-caret" aria-hidden="true"></i>
        </button>
        @if (open()) {
          <div kMenu class="vt-menu k-scroll-fade" role="menu" [attr.aria-label]="ariaLabel()" kAnchoredPanel [apAnchor]="trigger" [apPlacement]="menuPlacement" (apDismissed)="open.set(false)" (click)="onMenuClick($event)">
            @for (option of options(); track option.id) {
              <button
                type="button"
                class="k-menu-item vt-menu-item"
                role="menuitemradio"
                [attr.aria-checked]="option.id === value()"
                [disabled]="option.disabled"
                (click)="select(option.id)"
              >
                @if (option.icon) { <i [class]="'ti ti-' + option.icon" aria-hidden="true"></i> }
                <span>{{ option.label }}</span>
                <i class="ti ti-check k-menu-check" aria-hidden="true"></i>
              </button>
            }
            <ng-content />
          </div>
        }
      </span>
    }
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        min-width: 0;
      }

      /* The app's segmented look (segmented.component.ts): a recessed track with a raised pill for
         the active view. One bordered control reads as a single thing on a row that already has a
         filled New card, where seven ghost words read as a second toolbar. */
      .vt-tabs {
        display: inline-flex;
        align-items: center;
        flex: none;
        gap: 2px;
        height: var(--h-lg);
        box-sizing: border-box;
        padding: 3px;
        background: var(--sg-track-bg);
        border: 1px solid var(--border);
        border-radius: var(--radius);
      }

      /* height 100% restates the global 36px button pin; the hover is restated because the global
         button:hover:not(:disabled) would otherwise flood it with accent. */
      .vt-tab {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        flex: none;
        min-width: 30px;
        height: 100%;
        padding: 0 6px;
        border: 0;
        border-radius: calc(var(--radius) - 3px);
        background: transparent;
        color: var(--text-muted);
        font-size: var(--text-base);
        font-weight: 500;
        white-space: nowrap;
        cursor: pointer;
        transition: background-color var(--motion-fast), color var(--motion-fast), box-shadow var(--motion-fast);

        i {
          font-size: 15px;
          line-height: 1;
        }

        &:hover:not(:disabled) {
          background: transparent;
          color: var(--text);
        }

        &:focus-visible {
          outline: 2px solid var(--accent);
          outline-offset: -2px;
          box-shadow: none;
        }

        &.is-active,
        &.is-active:hover:not(:disabled) {
          padding: 0 10px;
          background: var(--sg-pill-bg);
          color: var(--text);
          box-shadow: 0 0 0 1px var(--border-strong), var(--shadow-sm);
        }

        &:disabled {
          cursor: default;
          opacity: 0.55;
        }
      }

      /* Every name in one grid cell: the cell is as wide as the longest, the active one shows. */
      .vt-label {
        display: inline-grid;
      }

      .vt-label-text {
        grid-area: 1 / 1;
        text-align: center;
        visibility: hidden;

        &.is-current {
          visibility: visible;
        }
      }

      /* The header's first fold for the switch (see the class comment): the active view an icon too. */
      :host-context(k-page-header.is-tight) {
        .vt-label {
          display: none;
        }

        .vt-tab.is-active {
          padding: 0 6px;
        }
      }

      @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
        .vt-tabs {
          height: 44px;
        }

        .vt-tab {
          min-width: 44px;

          i {
            font-size: 18px;
          }
        }
      }

      .vt-menu-anchor {
        position: relative;
        display: inline-flex;
        min-width: 0;
      }

      /* A quiet secondary line under the title, so it reads as "which view of this board" rather
         than as another button competing with the name. 44px tall for the thumb, drawn small. */
      .vt-menu-trigger {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
        height: auto;
        min-height: 22px;
        margin: -2px 0 0 -4px;
        padding: 0 4px;
        border: 0;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-muted);
        font-size: var(--text-sm);
        font-weight: 500;
        justify-content: flex-start;
        cursor: pointer;

        span {
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        i {
          flex: none;
          font-size: var(--text-base);
        }

        &:hover:not(:disabled),
        &.is-open {
          background: var(--surface-2);
          color: var(--text);
        }
      }

      .vt-caret {
        font-size: var(--text-sm);
      }

      /* The switch folded into the header row: a control among the row's others, not a line under
         the title, so it keeps the switch's track and pill. */
      .vt-menu-trigger.is-in-row {
        height: var(--h-lg);
        margin: 0;
        padding: 0 10px;
        background: var(--sg-pill-bg);
        box-shadow: 0 0 0 1px var(--border-strong);
        color: var(--text);
        font-size: var(--text-base);

        i {
          font-size: var(--text-md);
        }
      }

      @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
        .vt-menu-trigger.is-in-row {
          height: 44px;
        }
      }

      .vt-menu {
        position: fixed;
        top: var(--ap-top, 0);
        left: var(--ap-left, 0);
        z-index: var(--z-panel);
        width: var(--ap-width, 260px);
        max-height: var(--ap-max-height, none);
        overflow-y: auto;
        overscroll-behavior: contain;
        visibility: hidden;

        &.is-positioned {
          visibility: visible;
        }

        &.is-above {
          top: auto;
          bottom: var(--ap-bottom, auto);
        }
      }
    `,
  ],
})
export class ViewTabsComponent<T extends string = string> {
  readonly options = input.required<SegmentedOption<T>[]>();
  readonly value = input.required<T>();
  readonly ariaLabel = input("");
  /** `tabs` on a row with room; `menu` under the title on a phone (see the class comment). */
  readonly mode = input<"tabs" | "menu">("tabs");
  readonly valueChange = output<T>();

  /** The header this switch sits in, which decides when its tabs fold into the menu. */
  private readonly header = inject(PageHeaderComponent, { optional: true });
  protected readonly showTabs = computed(() => this.mode() === "tabs" && !this.header?.tabsFolded());
  protected readonly open = signal(false);
  protected readonly menuPlacement: AnchoredPanelPlacement = { align: "start", gap: 4, width: 260, minHeight: 120, maxHeight: 640 };
  protected readonly active = computed(() => this.options().find((option) => option.id === this.value()) ?? null);
  protected readonly allDisabled = computed(() => this.options().every((option) => option.disabled));

  protected select(id: T): void {
    this.open.set(false);
    if (id !== this.value()) this.valueChange.emit(id);
  }

  /**
   * Projected rows are the page's own buttons; any of them that acts closes the menu, like the
   * views above them do. A click on a heading or note inside the panel leaves it open.
   */
  protected onMenuClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".k-menu-item:not(.vt-menu-item)")) this.open.set(false);
  }
}
