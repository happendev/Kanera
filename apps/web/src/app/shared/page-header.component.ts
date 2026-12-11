import type { AfterViewInit, ElementRef, OnDestroy } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { afterNextRender, ChangeDetectionStrategy, Component, computed, inject, Injector, input, signal, viewChild } from "@angular/core";
import { ShellNavService } from "./shell-nav.service";
import { TooltipDirective } from "./tooltip.directive";

/** The bar's flex gap, mirrored from page-header.component.scss. */
const BAR_GAP = 8;

/**
 * How much of the title the header protects before it starts folding its chrome (see FitLevel).
 * Capped by the title's own width: a short title needs no more than itself.
 */
const TITLE_FLOOR = 160;

/** Compact layout ($bp-compact): the view switch, if a page keeps one there, takes a row of its own. */
const COMPACT_QUERY = "(max-width: 720px)";

/**
 * The steps the header takes, in order, as its row runs out of room. Each keeps what tells people
 * which control is which for as long as possible:
 *
 * 0. Everything labelled: New card, the view switch's active view (ViewTabsComponent).
 * 1. `is-crowded`: decoration with a compact form (the board's avatar stack) takes it.
 * 2. `is-tight`: the projected controls drop their labels (toolbar-styles.scss) and the view switch
 *    goes icon-only.
 * 3. `is-tabs-menu`: the view switch folds into one button naming the active view, which opens a
 *    menu of them (ViewTabsComponent). Seven 44px touch segments would otherwise leave a tablet's
 *    title a word fragment.
 *
 * Past that the bar wraps, as the last resort.
 */
const MAX_FIT_LEVEL = 3;

/** Nothing measured yet, at any fit level. */
const UNMEASURED = (): (number | null)[] => Array<number | null>(MAX_FIT_LEVEL + 1).fill(null);

/** A computed length in pixels. Unresolved properties read as an empty string, which is zero here. */
function px(value: string): number {
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * `chrome` — a page that holds a card/note collection and has a query toolbar below it (Board,
 * Global Work, Notes). A 56px bar on `--surface` with a bottom border, sized to sit flush above a
 * sticky `k-page-toolbar`.
 *
 * `page` — a reading or form column inside `.content` (Home, Share target, the settings pages).
 * Transparent, with a display-size title, and no expectation of a toolbar underneath.
 */
export type PageHeaderVariant = "chrome" | "page";

/**
 * The app's one page header — row 1 of the canonical two-row page chrome.
 *
 * Slot order is fixed and is the point of the component, so Board, My Cards and Team Cards read the
 * same: `phLead` (a board's tile) or the lead icon → title (with `phTitleSub` under it) → `phMeta`
 * (the star, the board's members) → then, pinned right, `phActions` (the primary action) →
 * `phIcons` (watch, menu) → `phViews` (the view switch, ending the row in the same place on every
 * page that has one).
 *
 * Things this component owns that its callers must not re-implement:
 *
 * - **Bell clearance.** The shell's fixed buttons, where a shell still has them, sit over whatever is
 *   at the top-right of the page. The reserved band is `--bell-clearance` wide and
 *   `--bell-clearance-height` tall. A page that already sits some distance in from the viewport edge
 *   declares that as `--ph-edge-gap` so the same horizontal pixels are not paid twice.
 * - **Tail protection.** The identity group is the only flexible child, so a long title ellipsises
 *   instead of pushing the controls off-screen — and once it hits its floor the bar wraps.
 * - **Fit.** Before it comes to that wrap, the header measures its own row and folds its chrome one
 *   step at a time (see MAX_FIT_LEVEL), at every width and only when it does not fit. No viewport
 *   breakpoint could make the call: the sidebar is user-collapsible, so the same window gives a page
 *   200px more or less to work with.
 * - **The phone bell** (`trailingBell`): in drawer mode the notifications bell can sit at the end of
 *   the row, always shown, as the phone board header's last icon.
 */
@Component({
  selector: "k-page-header",
  standalone: true,
  imports: [NgTemplateOutlet, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class.is-chrome]": "variant() === 'chrome'",
    "[class.is-page]": "variant() === 'page'",
    "[class.is-crowded]": "fitLevel() >= 1",
    "[class.is-tight]": "fitLevel() >= 2",
    "[class.is-tabs-menu]": "fitLevel() >= 3",
  },
  template: `
    <!--
      Phones have no sidebar rail, so the navigation drawer opens from here, the first thing on
      every page (ShellNavService). Its dot marks Up next: red when something is overdue (the more
      urgent of the two), accent when someone else changed it since the user last looked.

      Unread notifications get a bell of their own joined to the menu button, so the most-visited
      drawer stays one tap away instead of two. It shows only while something is unread: a
      permanent second button would cost every crowded title row ~44px for nothing. A page that
      asks for trailingBell gets the bell at the end of its row instead, always shown.
    -->
    <ng-template #menuButton>
      <div class="ph-nav">
        <button type="button" class="ph-menu" (click)="nav.open()" [attr.aria-label]="nav.label()" [kTooltip]="nav.label()">
          <i class="ti ti-menu-2" aria-hidden="true"></i>
          @if (nav.overdue() || nav.upNextChanged()) {
            <span class="ph-menu-dot" [class.is-changed]="!nav.overdue()" aria-hidden="true"></span>
          }
        </button>
        @if (!trailingBell()) {
          @if (nav.unreadNotifications(); as unread) {
            <button type="button" class="ph-bell" (click)="nav.openNotifications()" [attr.aria-label]="nav.notificationsLabel()" [kTooltip]="nav.notificationsLabel()">
              <i class="ti ti-bell-ringing" aria-hidden="true"></i>
              <span class="ph-bell-count" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
            </button>
          }
        }
      </div>
    </ng-template>
    @if (nav.drawerMode() && navBar()) {
      <div class="ph-nav-bar">
        <ng-container [ngTemplateOutlet]="menuButton" />
        @if (navBarTitle(); as barTitle) {
          <span class="ph-nav-bar-title">{{ barTitle }}</span>
        }
      </div>
    }
    <div class="ph-bar" #bar>
      <div class="ph-identity" #identity>
        @if (nav.drawerMode() && !navBar()) {
          <ng-container [ngTemplateOutlet]="menuButton" />
        }
        <ng-content select="[phLead]" />
        <!-- The joined bell is paid for with the lead icon, which the title beside it already names,
             so a crowded title row only grows by a few pixels while something is unread. -->
        @if (icon(); as iconName) {
          @if (!bellInTitleRow()) {
            <i
              class="ph-icon ti ti-{{ iconName }}"
              [class.is-badge]="iconBadge()"
              [style.color]="iconColor()"
              [style.background]="badgeBackground()"
              aria-hidden="true"
            ></i>
          }
        }
        <div class="ph-titles">
          @if (eyebrow(); as eyebrowText) {
            <span class="ph-eyebrow">{{ eyebrowText }}</span>
          }
          <div class="ph-title-row">
            @if (loading()) {
              <span class="ph-title-skeleton" [attr.aria-label]="title()"></span>
            } @else {
              <h1 class="ph-title">{{ title() }}</h1>
              @if (subtitle(); as subtitleText) {
                <p class="ph-subtitle">{{ subtitleText }}</p>
              }
            }
          </div>
          <!-- Under the title: the phone header's "Board view ▾", which names where you are without
               spending a row of its own. -->
          <ng-content select="[phTitleSub]" />
        </div>
        <ng-content select="[phMeta]" />
      </div>

      <div class="ph-tail" #tail>
        <!-- The primary action first, then the icons; the view switch follows the tail. -->
        <div class="ph-controls">
          <ng-content select="[phActions]" />
          <ng-content select="[phIcons]" />
        </div>
        @if (trailingBell() && nav.drawerMode()) {
          <button type="button" class="ph-bell is-trailing" (click)="nav.openNotifications()" [attr.aria-label]="nav.notificationsLabel()" [kTooltip]="nav.notificationsLabel()">
            <i class="ti" [class.ti-bell-ringing]="nav.unreadNotifications() > 0" [class.ti-bell]="nav.unreadNotifications() === 0" aria-hidden="true"></i>
            @if (nav.unreadNotifications(); as unread) {
              <span class="ph-bell-count" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
            }
          </button>
        }
      </div>

      <!-- Ends the row, after the tail, so it lands in the same place on every page that has one and
           the board's name is the only thing on the left. A sibling of the tail rather than inside
           it, so the compact layout can give it a row of its own (page-header.component.scss). -->
      <div class="ph-views" #views>
        <ng-content select="[phViews]" />
      </div>
    </div>
  `,
  styleUrl: "./page-header.component.scss",
})
export class PageHeaderComponent implements AfterViewInit, OnDestroy {
  protected readonly nav = inject(ShellNavService);
  /** Tells the shell a header is carrying the drawer button, so it does not show its fallback. */
  private readonly releaseNavTrigger = this.nav.registerTrigger();
  private readonly barRef = viewChild.required<ElementRef<HTMLElement>>("bar");
  private readonly tailRef = viewChild.required<ElementRef<HTMLElement>>("tail");
  private readonly viewsRef = viewChild.required<ElementRef<HTMLElement>>("views");
  private readonly identityRef = viewChild.required<ElementRef<HTMLElement>>("identity");

  /** How far the row has folded; see MAX_FIT_LEVEL. */
  protected readonly fitLevel = signal(0);
  /** True once the view switch should fold into its menu (level 3), read by ViewTabsComponent. */
  readonly tabsFolded = computed(() => this.fitLevel() >= MAX_FIT_LEVEL);

  /**
   * Everything on the row except the title — lead, star, tabs, gaps and the tail — as last measured
   * at each fit level, or null for a level not rendered yet.
   *
   * This is what keeps the decision from oscillating. Folding shrinks the very measurement that
   * caused the fold, so re-measuring live would find that the row fits again, unfold, no longer fit,
   * and flip forever at one width. Comparing against the width each level *had* when it last
   * rendered means the unfold and fold thresholds are the same number. The title is kept out and
   * measured live, because it does not change with folding and does change when a reused page swaps
   * to another board. A level measured with stale content (a button that appeared while folded) can
   * unfold once, re-measure, and fold back; it is then fresh, so that cannot repeat.
   */
  private chromeWidths = UNMEASURED();
  /** Which layout the widths were measured in; null before the first measurement. */
  private lastCompact: boolean | null = null;
  private observer: ResizeObserver | null = null;
  private readonly injector = inject(Injector);
  /**
   * Set between changing the level and Angular rendering it. A measurement in that gap (a resize
   * callback, a frame before the render) would record the old layout under the new level, look like
   * changed content and start the folding over, so the header would cycle through its levels.
   */
  private awaitingRender = false;

  ngAfterViewInit(): void {
    // Absent under the unit-test DOM, where layout is not real anyway; the header then simply keeps
    // its labelled row. Matches anchored-panel.directive.ts.
    if (typeof ResizeObserver === "undefined") return;

    // The bar changes with the window *and* with the sidebar; the tail and the tabs change when a
    // page swaps its own controls (a "Save view" button that becomes "Manage view").
    this.observer = new ResizeObserver(() => this.measureFit());
    this.observer.observe(this.barRef().nativeElement);
    this.observer.observe(this.tailRef().nativeElement);
    this.observer.observe(this.viewsRef().nativeElement);
    const controls = this.tailRef().nativeElement.querySelector(".ph-controls");
    if (controls) this.observer.observe(controls);
    // A title arriving after load, or changing on a reused page, changes what the row needs.
    const titles = this.identityRef().nativeElement.querySelector(".ph-titles");
    if (titles) this.observer.observe(titles);
    this.measureFit();
  }

  ngOnDestroy(): void {
    this.releaseNavTrigger();
    this.observer?.disconnect();
    this.observer = null;
  }

  /**
   * Decides the fit level from the space the bar actually has, which no media query can know: the
   * clearance band is already the bar's own padding, so what is left inside it is exactly what one
   * row has to spend on the title and everything else.
   */
  private measureFit(): void {
    const bar = this.barRef().nativeElement;
    const tail = this.tailRef().nativeElement;
    const views = this.viewsRef().nativeElement;
    const identity = this.identityRef().nativeElement;
    // Detached, or in a hidden route: measuring here would report zero and fold everything on the
    // way back in. Keep the last decision instead.
    if (bar.clientWidth === 0 || this.awaitingRender) return;

    const style = getComputedStyle(bar);
    const available = bar.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
    const title = identity.querySelector<HTMLElement>(".ph-title");
    // scrollWidth is the title's full text width even while it is ellipsised.
    const titleNeed = Math.min(title?.scrollWidth ?? 0, TITLE_FLOOR);

    // Compact, a page's view switch (if it keeps one in phViews) has a row of its own, so it is not
    // part of the title's row. The widths belong to the layout they were measured in, so crossing
    // the breakpoint starts again from a fully unfolded row.
    const compact = window.matchMedia(COMPACT_QUERY).matches;
    if (this.lastCompact !== null && compact !== this.lastCompact) {
      this.lastCompact = compact;
      this.chromeWidths = UNMEASURED();
      if (this.fitLevel() !== 0) {
        this.fitLevel.set(0);
        this.measureAfterRender();
        return;
      }
    }
    this.lastCompact = compact;

    const children = [...identity.children] as HTMLElement[];
    let chrome = 0;
    for (const child of children) {
      if (!child.classList.contains("ph-titles")) chrome += child.offsetWidth;
    }
    chrome += px(getComputedStyle(identity).columnGap) * Math.max(0, children.length - 1);
    if (!compact && views.offsetWidth > 0) chrome += BAR_GAP + views.offsetWidth;
    if (tail.offsetWidth > 0) chrome += BAR_GAP + tail.offsetWidth;

    const level = this.fitLevel();
    const previous = this.chromeWidths[level];
    this.chromeWidths[level] = chrome;
    // The same level measuring differently means the content changed (a view without New card, a
    // member joining, a renamed tab), so every other level's width is stale. Start again unfolded;
    // a level re-measures identically, so this cannot repeat without a further change.
    if (previous !== null && previous !== undefined && Math.abs(previous - chrome) > 1) {
      this.chromeWidths = UNMEASURED();
      this.chromeWidths[level] = chrome;
      if (level > 0) {
        this.chromeWidths[level] = null;
        this.fitLevel.set(0);
        this.measureAfterRender();
        return;
      }
    }
    const fits = (width: number) => available >= titleNeed + width;
    let next = level;
    while (next > 0) {
      const lower = this.chromeWidths[next - 1];
      if (lower === null || lower === undefined || !fits(lower)) break;
      next--;
    }
    if (next === level && !fits(chrome) && level < MAX_FIT_LEVEL) next = level + 1;
    if (next === level) return;
    this.fitLevel.set(next);
    // A step changes boxes this component may not observe (the avatar stack lives in the page's
    // projected meta). One more pass after the new state has rendered measures it for real; it
    // schedules nothing further once the level holds.
    this.measureAfterRender();
  }

  /** Measures once the level just set has rendered, the view tabs' own template included. */
  private measureAfterRender(): void {
    this.awaitingRender = true;
    afterNextRender({ read: () => { this.awaitingRender = false; this.measureFit(); } }, { injector: this.injector });
  }

  /** Tabler icon name without the `ti-` prefix. */
  readonly icon = input<string | null>(null);
  /** A CSS colour for the lead icon, typically `var(--color-teal)` from a board's icon colour. */
  readonly iconColor = input<string | null>(null);
  /**
   * Renders the lead icon as a tinted rounded square rather than a bare glyph — the settings pages'
   * identity badge. Tints with `iconColor` when one is given (a workspace's own colour), otherwise
   * solid accent.
   */
  readonly iconBadge = input(false);
  readonly title = input.required<string>();
  readonly subtitle = input<string | null>(null);
  /** Uppercase micro-label above the title. */
  readonly eyebrow = input<string | null>(null);
  readonly variant = input<PageHeaderVariant>("chrome");
  /**
   * `page` variant only: in drawer mode the menu button gets a header bar of its own, full-bleed on
   * the page surface like a chrome header's row, with the display title below it (Home). Without
   * it the menu sits beside a display-size title, which on a phone read as a stray glyph floating
   * by the heading while every other top-level page opened with a bar. Off for headers inside a
   * card (the settings pages), where a bleeding bar would cut across the card.
   */
  readonly navBar = input(false);
  /**
   * The page's name in that bar. A bar holding only the menu button read as a header whose title
   * had failed to render, beside every other phone page that names itself there. Plain text, not a
   * heading: the display title below stays the page's h1.
   */
  readonly navBarTitle = input<string | null>(null);
  /**
   * Renders the title as a shimmer bar while the page's own data loads. Owned here so a page cannot
   * grow a second, separately-maintained skeleton header that drifts from the live one — which is
   * exactly what happened on the board, whose skeleton still rendered a filter button the live
   * header had replaced months earlier.
   */
  readonly loading = input(false);

  /**
   * Drawer mode only: the notifications bell ends the row, always shown, instead of joining the menu
   * button while something is unread. The phone board header's row is menu, name, then search,
   * filter and the bell, so the bell has a fixed place rather than appearing beside the menu.
   */
  readonly trailingBell = input(false);

  protected readonly bellInTitleRow = computed(() => this.nav.drawerMode() && !this.navBar() && !this.trailingBell() && this.nav.unreadNotifications() > 0);

  /**
   * Only the badge form gets a fill, and only a coloured one gets a tint: a bare glyph with a
   * background would read as a pressed button, and the accent-square default lives in CSS so the
   * theme owns it.
   */
  protected readonly badgeBackground = computed(() => {
    const color = this.iconColor();
    if (!this.iconBadge() || !color) return null;
    return `color-mix(in srgb, ${color} 20%, transparent)`;
  });
}
