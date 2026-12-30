import type { OnDestroy } from "@angular/core";
import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, afterRenderEffect, inject, input, signal, viewChild } from "@angular/core";
import { RouterLink } from "@angular/router";
import { AnchoredPanelDirective } from "./anchored-panel.directive";
import { mediaQuerySignal } from "./media-query.signal";
import { MenuDirective } from "./menu.directive";
import type { PanelDismissReason } from "./panel-stack.service";
import { TabStripDirective } from "./tab-strip.directive";

export interface SettingsNavItem {
  /** Also the route segment under `/settings`. */
  id: string;
  label: string;
  /** Tabler icon name, without the `ti-` prefix. */
  icon: string;
  pro?: boolean;
}

export interface SettingsNavGroup {
  label?: string;
  items: SettingsNavItem[];
}

interface PageSection {
  label: string;
  heading: HTMLElement;
}

/**
 * The section headings used on settings pages. The first <span> in a heading is its label; any count
 * or badge comes after. A section with a heading of another shape marks it `data-settings-section`.
 */
const HEADING_SELECTOR = ".settings-section-title, .guest-section-head, .integration-section-head, [data-settings-section]";

/**
 * Navigation for both settings areas: the tabs, and the sections of the selected page.
 *
 * The sections are read from the headings rendered in the surrounding settings card rather than
 * declared by each page. What a page shows depends on role, plan, deployment mode, feature switches
 * and data that arrives late, so a declared list would have to repeat every one of those conditions.
 *
 * Beside the content (900px and up, matching page-styles.scss) the sections nest under the selected
 * tab. Below that the tabs are a sideways strip with no room to nest, so they move into an
 * "On this page" menu under it.
 */
@Component({
  selector: "k-settings-nav",
  standalone: true,
  imports: [RouterLink, TabStripDirective, MenuDirective, AnchoredPanelDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./settings-nav.component.html",
  styleUrl: "./settings-nav.component.scss",
})
export class SettingsNavComponent implements OnDestroy {
  readonly groups = input.required<SettingsNavGroup[]>();
  readonly selected = input.required<string>();
  readonly label = input.required<string>();

  /** Empty unless there are at least two: a single section needs no jumping to. */
  readonly sections = signal<PageSection[]>([]);
  readonly narrow = mediaQuerySignal("(max-width: 899.98px)");
  readonly menuOpen = signal(false);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly menuTrigger = viewChild<ElementRef<HTMLButtonElement>>("menuTrigger");
  private observer: MutationObserver | null = null;

  constructor() {
    afterNextRender(() => {
      const card = this.host.parentElement;
      if (!card) return;
      this.readSections(card);
      // This also sees the nav's own renders. They leave the headings alone, so readSections() finds
      // nothing new and does not set the signal again.
      this.observer = new MutationObserver(() => this.readSections(card));
      this.observer.observe(card, { subtree: true, childList: true, characterData: true });
    });

    // Every tab starts at its top. The app shell's scroller outlives the routed page, so it would
    // otherwise keep the position a jump on the previous tab left it in.
    afterRenderEffect(() => {
      this.selected();
      const scroller = this.host.closest(".shell-main");
      if (scroller) scroller.scrollTop = 0;
    });

    // The column scrolls by itself when it is taller than the window, so a deep link can select a tab
    // below its fold. Scrolled by hand because scrollIntoView() would move the page as well.
    afterRenderEffect(() => {
      this.selected();
      this.sections();
      if (this.host.scrollHeight <= this.host.clientHeight) return;
      const active = this.host.querySelector(".active");
      if (!active) return;
      const last = this.host.querySelector(".settings-subnav") ?? active;
      const box = this.host.getBoundingClientRect();
      const above = active.getBoundingClientRect().top - box.top;
      const below = last.getBoundingClientRect().bottom - box.bottom;
      if (above < 0) this.host.scrollTop += above;
      else if (below > 0) this.host.scrollTop += Math.min(below, above);
    });
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
  }

  jumpTo(section: PageSection): void {
    this.menuOpen.set(false);
    const { heading } = section;
    const reducedMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    heading.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
    // Focus follows, so a screen reader announces the section and Tab continues inside it.
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  dismissMenu(reason: PanelDismissReason): void {
    this.menuOpen.set(false);
    if (reason === "escape") this.menuTrigger()?.nativeElement.focus();
  }

  private readSections(card: HTMLElement): void {
    const found = [...card.querySelectorAll<HTMLElement>(HEADING_SELECTOR)]
      .map((heading) => ({ heading, label: (heading.querySelector("span") ?? heading).textContent?.trim() ?? "" }))
      .filter((section) => section.label);
    const next = found.length > 1 ? found : [];
    const current = this.sections();
    const same = next.length === current.length
      && next.every((section, i) => section.heading === current[i]?.heading && section.label === current[i]?.label);
    if (same) return;
    this.sections.set(next);
    if (!next.length) this.menuOpen.set(false);
  }
}
