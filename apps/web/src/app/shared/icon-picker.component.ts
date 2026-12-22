import type { ElementRef } from "@angular/core";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import { DecimalPipe } from "@angular/common";
import type { ColorToken } from "@kanera/shared/colors";
import { AnchoredPanelDirective } from "./anchored-panel.directive";
import { TooltipDirective } from "./tooltip.directive";
import { GlyphColorPipe } from "./glyph-color";

const POPULAR_ICONS = [
  "rocket", "briefcase", "briefcase-2", "building", "building-community", "buildings",
  "home", "folder", "folders", "layout-dashboard", "dashboard", "users",
  "users-group", "clipboard-list", "checklist", "calendar", "calendar-event", "target",
  "flag", "chart-bar", "chart-donut", "chart-pie", "bulb", "globe",
  "map", "compass", "code", "database", "package", "notebook",
  "shield", "crown",
];

@Component({
  selector: "k-icon-picker",
  standalone: true,
  imports: [GlyphColorPipe, AnchoredPanelDirective, DecimalPipe, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ip-wrapper">
      <button #trigger type="button" class="ip-trigger" [kTooltip]="title()" [disabled]="disabled()" (click)="toggle()">
        <i aria-hidden="true" class="ti ti-{{ value() }}" [style.color]="color() | glyphColor"></i>
      </button>

      @if (open()) {
        <div
          class="ip-dropdown"
          kAnchoredPanel
          [apAnchor]="trigger"
          [apPlacement]="placement"
          (apDismissed)="open.set(false)"
        >
          <div class="ip-search">
            <i aria-hidden="true" class="ti ti-search"></i>
            <input
              #searchInput
              placeholder="Search icons…"
              i18n-placeholder
              [value]="search()"
              (input)="search.set($any($event.target).value)"
            />
          </div>
          @if (!search()) {
            <div class="ip-section-label">
              <span i18n="Icon picker section heading: commonly used icons">Popular</span>
              <span class="ip-section-hint">
                @if (totalCount() > 0) {
                  <ng-container i18n="Icon picker hint">search to browse all {{ totalCount() | number // i18n(ph="count") }} icons</ng-container>
                } @else {
                  <ng-container i18n="Icon picker hint while the icon list downloads">loading icon list</ng-container>
                }
              </span>
            </div>
          }
          <div class="ip-grid">
            @for (icon of displayed(); track icon) {
              <button
                type="button"
                class="ip-icon"
                [class.is-selected]="icon === value()"
                [kTooltip]="icon"
                (click)="select(icon)"
              >
                <i aria-hidden="true" class="ti ti-{{ icon }}"></i>
              </button>
            }
            @if (displayed().length === 0) {
              <div class="ip-empty" i18n="Icon picker empty search result">No icons found</div>
            }
          </div>
        </div>
      }
    </div>
  `,
  styles: `
    .ip-wrapper {
      position: relative;
    }

    /* Sized by a variable, like k-color-picker's --color-picker-size, so a host that packs several
       of these into one row can shrink the whole cluster to a single number. */
    .ip-trigger {
      width: var(--icon-picker-size, 36px);
      height: var(--icon-picker-size, 36px);
      padding: 0;
      border-radius: var(--radius);
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;

      i {
        /* Half the box, so the glyph keeps its proportions when the trigger is scaled down
           (18px at the default 36px, 14px at the 28px settings-row size). */
        font-size: calc(var(--icon-picker-size, 36px) / 2);
        color: var(--accent);
      }

      &:hover {
        border-color: var(--accent);
        background: var(--surface-hover);
      }

      &:disabled {
        cursor: not-allowed;
        opacity: 0.55;
      }
    }

    .ip-dropdown {
      width: var(--ap-width, 320px);
      background: var(--surface-overlay);
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-pop);
      overflow: hidden;
    }

    .ip-search {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--overlay-separator);

      i {
        font-size: 15px;
        color: var(--text-muted);
        flex-shrink: 0;
      }

      input {
        border: none;
        background: transparent;
        font-size: var(--text-base);
        color: var(--text);
        width: 100%;
        height: auto;
        padding: 0;

        &:focus {
          outline: none;
          box-shadow: none;
        }
      }
    }

    .ip-section-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 12px 0;
      font-size: var(--text-xs);
      font-weight: 500;
      color: var(--text-muted);
    }

    .ip-section-hint {
      font-weight: 400;
      text-transform: none;
      letter-spacing: 0;
    }

    .ip-grid {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      gap: 2px;
      padding: 8px;
      max-height: 240px;
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    .ip-icon {
      width: 34px;
      height: 34px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text-muted);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;

      i { font-size: 18px; }

      &:hover {
        background: var(--surface-hover);
        color: var(--text);
      }

      &.is-selected {
        background: var(--accent);
        color: var(--accent-fg);
        border-color: var(--accent);
      }
    }

    .ip-empty {
      grid-column: 1 / -1;
      text-align: center;
      font-size: var(--text-sm);
      color: var(--text-muted);
      padding: 16px 0;
    }
  `,
})
export class IconPickerComponent {
  readonly value = input.required<string>();
  readonly disabled = input(false);
  readonly disabledTitle = input<string | null>(null);
  // optional palette token used only to tint the displayed icon; null leaves the default color
  readonly color = input<ColorToken | null>(null);
  readonly valueChange = output<string>();

  readonly open = signal(false);
  readonly search = signal("");
  readonly icons = signal<readonly string[]>([]);
  readonly placement = { width: 320, maxHeight: 310, minHeight: 240 } as const;

  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>("searchInput");
  private iconLoadPromise: Promise<void> | null = null;

  readonly totalCount = computed(() => this.icons().length);
  readonly title = computed(() => this.disabledTitle() ?? $localize`:Icon picker tooltip; the placeholder is the icon's technical name:Icon: ${this.value()}:icon:`);

  readonly displayed = computed(() => {
    const q = this.search().toLowerCase().trim();
    if (!q) return POPULAR_ICONS;
    return this.icons().filter((n) => n.includes(q)).slice(0, 100);
  });

  toggle() {
    if (this.disabled()) return;
    const willOpen = !this.open();
    this.open.set(willOpen);
    if (willOpen) {
      this.search.set("");
      void this.loadIcons();
      setTimeout(() => this.searchInput()?.nativeElement.focus(), 0);
    }
  }

  select(icon: string) {
    if (this.disabled()) return;
    this.valueChange.emit(icon);
    this.open.set(false);
  }
  private loadIcons() {
    if (this.icons().length > 0) return Promise.resolve();

    this.iconLoadPromise ??= import("@kanera/shared/icons").then(({ TABLER_ICONS }) => {
      this.icons.set(TABLER_ICONS);
    });

    return this.iconLoadPromise;
  }
}
