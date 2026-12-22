import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output, signal } from "@angular/core";
import { PANEL_INPUT_STYLES } from "./anchored-panel";
import { hasCoarsePointer } from "../core/browser/input-modality";
import { AvatarComponent } from "./avatar.component";
import { BoardIconComponent } from "./board-icon.component";
import { ListboxNav } from "./listbox-nav";
import { MatchHighlightComponent } from "./match-highlight.component";
import { GlyphColorPipe } from "./glyph-color";

/** One selectable row. Icons/colours/avatars mirror how the entity renders elsewhere in the app. */
export interface PickerOption {
  id: string;
  label: string;
  /** Secondary line. The disambiguator when several options share a name across workspaces. */
  hint?: string | null;
  /**
   * Tabler icon name without the `ti-` prefix. Omit it and the row renders no icon slot at all,
   * which is what a row wants when its icon would only repeat its group heading's — a column of
   * card titles all starting at one left edge is far easier to scan than one indented behind a
   * meaningless bullet.
   */
  icon?: string | null;
  /** Shared colour token name (e.g. "blue"), applied to the icon or dot. */
  color?: string | null;
  /** Render a colour dot instead of an icon (labels, and lists that carry only a colour). */
  dot?: boolean;
  /**
   * Render the icon as a board identity tile (`k-board-icon`), the way a board is shown everywhere
   * else. Workspaces and organisations keep the bare coloured glyph.
   */
  board?: boolean;
  avatarUrl?: string | null;
  avatarName?: string | null;
  avatarUserId?: string | null;
  /** Nesting level, so hierarchy (organisation → workspace → board) reads at a glance. */
  depth?: number;
  /**
   * Quiet line *above* the label — a card key, a reference, a code. Separate from `hint` so a row can
   * carry both an identifier and a description, and so the identifier sits where the card tile, the
   * notifications drawer and the Up next row already put it.
   */
  overline?: string | null;
  /** Right-aligned meta text (counts, "Shared", a due date …). */
  trailing?: string | null;
  /**
   * Render the trailing meta as a chip, the way a due date renders on a card tile and on an Up next
   * row. Opt-in because a plain count ("3") in a chip reads as a badge nobody asked for.
   */
  trailingChip?: boolean;
  /** Colours the trailing meta when it carries pressure rather than a plain count. */
  trailingTone?: "muted" | "warning" | "danger";
  disabled?: boolean;
}

export interface PickerGroup {
  id: string;
  /** Group heading; omit for an ungrouped run of options. */
  label?: string | null;
  /** Tabler icon name for the heading, so a workspace/organisation group reads like the sidebar. */
  icon?: string | null;
  color?: string | null;
  /**
   * An outer heading this group belongs to, rendered once above the first of a consecutive run that
   * names the same one — the second level of grouping (board › list, workspace › board) without
   * repeating the outer name on every inner heading. Consecutive is enough because callers hand the
   * list over already ordered; a caller that interleaves parents gets a repeated heading, which is
   * the honest rendering of that order.
   */
  parent?: { id: string; label: string; icon?: string | null; color?: string | null } | null;
  options: PickerOption[];
}

/**
 * Inline, searchable, grouped option list shared by the app's pickers. It owns no placement, so it
 * can be dropped into an anchored popover (`k-anchored-picker`) or rendered as a drill-down pane
 * inside a larger panel (the global create-card popover) without duplicating row markup.
 */
@Component({
  selector: "k-picker-list",
  standalone: true,
  imports: [GlyphColorPipe, AvatarComponent, BoardIconComponent, MatchHighlightComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (showSearch()) {
      <input
        class="ap-input pl-search"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        [attr.aria-controls]="nav.listId"
        [attr.aria-activedescendant]="nav.activeDescendant()"
        [attr.aria-label]="searchPlaceholder()"
        [placeholder]="searchPlaceholder()"
        [value]="query()"
        (input)="onQuery($any($event.target).value)"
        (keydown)="onKeydown($event)"
      />
    }
    <!-- Keydown here only fires for focused rows (the search sits outside the list): with no search
         box the rows keep their tab stops and the arrows move focus between them. -->
    <!-- k-scroll-fade (styles.scss): a long list (every teammate, every board) used to end on a row
         cut through its avatar with nothing to say more was below. -->
    <div class="pl-list k-scroll-fade" role="listbox" [id]="nav.listId" (keydown)="onKeydown($event)">
      @for (group of renderedGroups(); track group.id) {
        @if (group.showParent && group.parent; as parent) {
          <div class="pl-parent" role="presentation">
            @if (parent.icon) {
              <i aria-hidden="true" class="ti ti-{{ parent.icon }}" [style.color]="parent.color | glyphColor"></i>
            }
            <span>{{ parent.label }}</span>
          </div>
        }
        @if (group.label) {
          <div class="pl-group" role="presentation" [class.has-parent]="!!group.parent">
            @if (group.icon) {
              <i aria-hidden="true" class="ti ti-{{ group.icon }}" [style.color]="group.color | glyphColor"></i>
            }
            <span>{{ group.label }}</span>
          </div>
        }
        @for (option of group.options; track option.id; let last = $last) {
          <button
            type="button"
            class="pl-row"
            role="option"
            [id]="nav.optionId(keyFor(group, option))"
            [attr.aria-selected]="isSelected(option.id)"
            [attr.aria-disabled]="option.disabled ? true : null"
            [attr.tabindex]="showSearch() ? -1 : null"
            [class.is-active]="nav.isActive(keyFor(group, option))"
            [class.is-selected]="isSelected(option.id)"
            [class.is-grouped]="!!group.label"
            [class.is-nested]="!!group.parent"
            [class.is-last]="last"
            [class.has-overline]="!!option.overline"
            [class.has-hint]="!!option.hint"
            [style.padding-left.px]="indentFor(group, option)"
            [disabled]="option.disabled"
            (click)="pick.emit(option.id)"
            (pointermove)="nav.hover(keyFor(group, option), $event)"
          >
            @if (option.avatarName) {
              <k-avatar
                class="pl-avatar"
                [url]="option.avatarUrl ?? null"
                [name]="option.avatarName"
                [size]="22"
                [userId]="option.avatarUserId ?? null"
              />
            } @else if (option.board) {
              <k-board-icon class="pl-board" [icon]="option.icon ?? null" [color]="option.color ?? null" [size]="18" />
            } @else if (option.dot) {
              <span class="pl-dot" [style.background]="colorToken(option.color) ?? 'var(--border-strong)'"></span>
            } @else if (option.icon) {
              <i aria-hidden="true" class="ti ti-{{ option.icon }} pl-icon" [style.color]="option.color | glyphColor"></i>
            }
            <span class="pl-text">
              @if (option.overline) { <small class="pl-overline">{{ option.overline }}</small> }
              <span class="pl-label"><k-match-highlight [text]="option.label" [query]="query()" /></span>
              @if (option.hint) { <small>{{ option.hint }}</small> }
            </span>
            @if (option.trailing) {
              <span
                class="pl-trailing"
                [class.is-chip]="option.trailingChip"
                [class.is-warning]="option.trailingTone === 'warning'"
                [class.is-danger]="option.trailingTone === 'danger'"
              >{{ option.trailing }}</span>
            }
            @if (isSelected(option.id)) { <i aria-hidden="true" class="ti ti-check pl-check"></i> }
          </button>
        }
      } @empty {
        <p class="pl-empty" role="presentation">{{ emptyLabel() }}</p>
      }
    </div>
  `,
  styles: [
    PANEL_INPUT_STYLES,
    `
    :host {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 0;
    }

    .pl-search { flex: none; }

    /* Hosts that pull their panel padding in (k-anchored-picker) step the field back in with this. */
    :host .ap-input.pl-search {
      width: calc(100% - 2 * var(--pl-search-inset, 0px));
      margin-inline: var(--pl-search-inset, 0px);
    }

    .pl-list {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-height: 0;
      overflow-y: auto;
      /* Keyboard scrolling stops a row short of the edge, clear of the sticky heading and the fade. */
      scroll-padding-block: 28px 16px;
    }

    .pl-group {
      position: sticky;
      top: 0;
      z-index: 1;
      /* Sticky headings keep the current group visible while scrolling a long, deep tree, which is
         the whole point of grouping: you always know which workspace a row belongs to. */
      display: flex;
      flex: none;
      align-items: center;
      gap: 6px;
      margin-top: 4px;
      padding: 5px 8px 3px;
      /* The .k-menu-heading tier: a section label one step above the muted row hints. */
      color: var(--text-3);
      background: var(--surface-overlay);
      font-size: var(--text-xs);
      font-weight: 600;

      &:first-child { margin-top: 0; }

      i { font-size: var(--text-base); }

      span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    /* Two sticky levels would have to know each other's exact height to stack, so the *outer*
       heading is the one that sticks: it is the coarser fact, and losing it is what leaves you
       scrolling a list of lists with no idea which board you are in. The inner heading sits a step
       in from it, directly above its own two or three rows, where it needs no stickiness. */
    .pl-group.has-parent {
      position: static;
      /* Enough to separate this list's rows from the previous list's, but a step smaller than the
         gap above a board heading, so the two levels stay tellable apart. */
      margin-top: 7px;
      padding-left: 20px;
      color: var(--text-muted);
      background: var(--picker-nested-group-background, none);
      font-size: var(--text-xs);
      font-weight: 600;
      text-transform: none;
    }

    /* A board heading and its first list belong together: the gap goes *above* the board, not
       between it and the list it introduces. */
    .pl-parent + .pl-group.has-parent { margin-top: 1px; }

    .pl-parent {
      position: sticky;
      top: 0;
      z-index: 2;
      display: flex;
      flex: none;
      align-items: center;
      gap: 6px;
      /* Opaque because rows scroll underneath the sticky heading. Callers with deeper hierarchies
         can give parent, child and row layers distinct fills through the picker custom properties;
         the defaults preserve the quiet shared-picker treatment. */
      margin-top: 12px;
      min-height: 26px;
      padding: 6px 8px;
      color: var(--text);
      background: var(--picker-parent-background, var(--surface-overlay));
      border-bottom: 1px solid var(--picker-parent-border, var(--overlay-separator));
      font-size: var(--text-xs);
      /* A step heavier than the group heading recipe, and in --text: this is the outer level. */
      font-weight: 700;

      &:first-child { margin-top: 0; }

      i { font-size: var(--text-md); }

      span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .pl-row {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      height: auto;
      /* Never compresses. These are flex items in a height-constrained scrolling column, so they are
         shrinkable, and min-height replaces a flex item's automatic minimum size — which means the
         column happily squeezes a row down to 30px and lets its own text render *outside* its box.
         A two-line row then loses its second line from the hover highlight, and the pointer appears
         to be highlighting the row above. The list scrolls; the rows do not give. The board's own
         k-priority-queue .panel-row carries this rule for the same reason. */
      flex: none;
      min-height: var(--h-md);
      padding: 5px 8px;
      /* Rows are separated by 1px, so a two-line row has to buy its own breathing room or the line
         above and the line below crowd equally and the pairing goes ambiguous. */
      &.has-overline {
        align-items: flex-start;
        padding-top: 7px;
        padding-bottom: 7px;
      }
      color: var(--text);
      text-align: left;
      white-space: normal;
      background: var(--picker-row-background, transparent);
      border: 0;
      border-radius: var(--radius-sm);
      font-size: var(--text-base);
      cursor: pointer;
      transition: background-color 0.12s;

      /* 30px is a comfortable mouse row and an uncomfortable thumb target; every picker in the app
         is one of these lists, so the coarse-pointer floor is set once here. */
      @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
        min-height: 44px;
      }

      /* --surface-2 against the panel's --surface-overlay is a two-value difference in dark mode:
         technically a hover state, practically invisible. These rows are the panel's whole content,
         so the row under the pointer has to be obvious. */
      &:hover:not(:disabled) { background: var(--surface-hover); }
      /* No hover look on touch, which keeps :hover on the last tapped point (see .k-menu-item); the
         resting fill is restated so the global button:hover accent cannot take over. */
      @media (hover: none) {
        &:hover:not(:disabled) { background: var(--picker-row-background, transparent); }
        &.is-selected:hover:not(:disabled) { background: var(--overlay-selected, var(--accent-soft)); }
      }
      /* The shared menu selection recipe (.k-menu-item in styles.scss): soft accent wash plus the
         trailing accent check, so a picker and a menu agree on what "chosen" looks like. */
      &.is-selected { background: var(--overlay-selected, var(--accent-soft)); font-weight: 600; }
      /* The keyboard's row (and the pointer's, which moves it too) wears the hover wash plus a quiet
         inset ring, so it stays findable on a selected row whose fill is already tinted. A ring, not
         an edge stripe, per the app's design language. */
      &.is-active:not(:disabled) {
        background: var(--surface-hover);
        box-shadow: inset 0 0 0 1px var(--border-strong);
      }
      &:disabled { opacity: 0.5; cursor: not-allowed; }
      &:focus-visible { outline: 2px solid var(--border-strong); outline-offset: -2px; }
    }

    /* Rows sit inset from their heading, with a hairline rail joining them, so a group visibly owns
       its rows. Without it a heading and its rows share the same left edge and the list still scans
       as flat — which is exactly what the grouping was meant to fix. The rail stays at one depth so
       nested rows (a board under its workspace) read as a further step in, not a second tree. */
    .pl-row.is-grouped {
      position: relative;

      &::before {
        content: "";
        position: absolute;
        top: -1px;
        bottom: 0;
        /* Under the centre of the group heading's 13px glyph, which starts at the 8px inset. */
        left: 14px;
        width: 1px;
        /* This rail lives inside floating chrome. The page border nearly matches the raised panel
           in dark mode, so use the overlay separator that is tuned to remain visible in both themes. */
        background: var(--picker-group-rail, var(--overlay-separator));
      }
    }

    /* One step further in than a single-level group, so the inner heading visibly owns its rows
       instead of sharing their left edge — the rail moves with them. */
    .pl-row.is-nested::before { left: 22px; }

    /* The rail joins a group's rows; past its last row it would only point at the next heading. */
    .pl-row.is-grouped.is-last::before { bottom: 50%; }

    .pl-icon {
      flex: 0 0 16px;
      width: 16px;
      color: var(--text-muted);
      font-size: 15px;
      text-align: center;
    }

    .pl-dot {
      flex: 0 0 12px;
      width: 12px;
      height: 12px;
      border-radius: 50%;
    }

    .pl-avatar,
    .pl-board { flex: none; }

    /* A row with a subtitle ("All boards" over "5 boards you can access") lines its icon and check up
       with the label, not with the middle of the two lines, the way the filter's two-line rows do.
       The nudges centre each mark on the 13px label's ~17.5px first line. */
    .pl-row.has-hint {
      align-items: flex-start;

      > .pl-icon { margin-top: 1px; }
      > .pl-dot { margin-top: 3px; }
      > .pl-avatar { margin-top: -2px; }
      > .pl-check { margin-top: 1px; }
    }

    .pl-text {
      display: grid;
      flex: 1;
      min-width: 0;
    }

    .pl-label {
      overflow: hidden;
      line-height: 1.35;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* The hint is a sentence, not a name: wrap it over up to two lines rather than clipping it to
       one. A truncated half-sentence reads as broken layout, and the row is free to grow. */
    .pl-text small {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      color: var(--text-muted);
      font-size: var(--text-xs);
      font-weight: 400;
      line-height: 1.35;
    }

    /* Above the label, at the same size and colour as the hint below it, so the row reads
       identifier → name → description top to bottom. It shares its line with the trailing meta,
       which is why that meta aligns to the top of the row rather than its centre: the pair reads as
       one quiet meta line with the title owning the full width beneath it — the anatomy of an Up next
       row and of the card tile before it. */
    /* Qualified with the element name, not written as a bare class: the .pl-text small rule above is
       a class *and* a type selector, so it out-specifies a bare .pl-overline and silently kept this
       at the hint's 11px. (No backticks in these comments — the block is a template literal.) */
    .pl-text small.pl-overline {
      margin-bottom: 2px;
      /* Smaller than the hint: a reference is for confirming and searching, not for reading down the
         list. Same 10px the card tile and the Up next row give it. */
      font-size: 10px;
      font-variant-numeric: tabular-nums;
    }

    .pl-trailing {
      flex: none;
      color: var(--text-muted);
      font-size: var(--text-xs);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;

      /* Pressure, not decoration: an overdue row has to be visible while scanning a long picker,
         which is the whole reason a due date is in this list at all. */
      &.is-danger { color: var(--danger); }
      &.is-warning { color: var(--warning); }
    }

    /* The same chip a due date wears on an Up next row and a board tile, at the same 10px/600 — a
       picker that helps you choose what to do next has to show due pressure the way every other
       surface shows it, or the two have to be re-learned against each other. */
    .pl-trailing.is-chip {
      padding: 3px 7px;
      font-size: 10px;
      font-weight: 600;
      /* Outlined, not filled: --surface-2 sits below the dark overlay fill and read as a hole. */
      background: transparent;
      border: 1px solid var(--overlay-border);
      border-radius: var(--radius-sm);

      &.is-danger {
        background: var(--danger-bg);
        border-color: transparent;
      }

      &.is-warning {
        background: color-mix(in srgb, var(--color-amber) 12%, transparent);
        border-color: transparent;
      }
    }

    .pl-check {
      flex: none;
      margin-left: auto;
      color: var(--accent);
      font-size: var(--text-md);
    }

    .pl-empty {
      margin: 0;
      padding: 10px 4px;
      color: var(--text-muted);
      font-size: var(--text-sm);
      text-align: center;
    }
  `,
  ],
})
export class PickerListComponent {
  readonly groups = input<PickerGroup[]>([]);
  readonly selectedIds = input<string[]>([]);
  readonly searchPlaceholder = input($localize`:Picker search placeholder:Search…`);
  /** Show the search box once there are at least this many options; small lists skip it. */
  readonly searchThreshold = input(8);
  readonly emptyLabel = input($localize`:Picker empty state:Nothing to show`);

  readonly pick = output<string>();

  readonly query = signal("");

  /** Every rendered row in display order, keyed per group: an option may appear under two groups. */
  private readonly navItems = computed(() =>
    this.filteredGroups().flatMap((group) =>
      group.options.map((option) => ({ key: this.keyFor(group, option), disabled: option.disabled, id: option.id }))
    )
  );

  readonly nav = new ListboxNav(this.navItems);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // Open on the current choice. A long list (every time zone, every board) would otherwise open at
    // its top with the selected row hundreds of rows away. Scrolls the list only, never the page.
    afterNextRender(() => {
      // Type-to-filter on open with a keyboard. Not on touch: focusing raises the soft keyboard over
      // most of the list the user opened the picker to see, and rings the search above the selected
      // row. A macrotask, as the autofocus directive did, so the anchored host is visible first.
      const search = this.host.nativeElement.querySelector<HTMLInputElement>(".pl-search");
      if (search && !hasCoarsePointer()) setTimeout(() => search.focus());

      const list = this.host.nativeElement.querySelector<HTMLElement>(".pl-list");
      const row = list?.querySelector<HTMLElement>(".pl-row.is-selected");
      if (!list || !row || list.scrollHeight <= list.clientHeight) return;
      const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
      list.scrollTop = offset - (list.clientHeight - row.offsetHeight) / 2;
    });
  }

  readonly showSearch = computed(() =>
    this.groups().reduce((total, group) => total + group.options.length, 0) >= this.searchThreshold()
  );

  readonly filteredGroups = computed<PickerGroup[]>(() => {
    const query = this.query().trim().toLowerCase();
    if (!query) return this.groups().filter((group) => group.options.length > 0);
    // Searching flattens the hierarchy: a matched child would otherwise hide under a filtered-out
    // parent row, so matching rows keep their group heading but drop their indentation. A query that
    // names the group itself (a workspace, say) keeps everything inside it.
    return this.groups().flatMap((group) => {
      const groupMatches = (group.label ?? "").toLowerCase().includes(query)
        || (group.parent?.label ?? "").toLowerCase().includes(query);
      // Everything the row renders is searchable, including its overline and trailing meta: a card
      // key and a due date are on screen, so typing one has to narrow the list.
      const options = group.options
        .filter((option) =>
          groupMatches
          || option.label.toLowerCase().includes(query)
          || (option.hint ?? "").toLowerCase().includes(query)
          || (option.overline ?? "").toLowerCase().includes(query)
          || (option.trailing ?? "").toLowerCase().includes(query)
        )
        .map((option) => ({ ...option, depth: 0 }));
      return options.length ? [{ ...group, options }] : [];
    });
  });

  /**
   * `filteredGroups` plus the flag that says whether this group is the first of its parent's run, so
   * the outer heading is rendered once rather than above every inner group. Computed here rather than
   * in the template because the answer depends on the *previous rendered* group, which a template
   * cannot see.
   */
  readonly renderedGroups = computed(() =>
    this.filteredGroups().map((group, index, groups) => ({
      ...group,
      showParent: !!group.parent && group.parent.id !== groups[index - 1]?.parent?.id,
    }))
  );

  onQuery(value: string): void {
    this.query.set(value);
    this.nav.resetFor(value);
  }

  onKeydown(event: KeyboardEvent): void {
    this.nav.onKeydown(event, (key) => {
      const item = this.navItems().find((candidate) => candidate.key === key);
      if (item && !item.disabled) this.pick.emit(item.id);
    });
  }

  keyFor(group: PickerGroup, option: PickerOption): string {
    return `${group.id}/${option.id}`;
  }

  isSelected(id: string): boolean {
    return this.selectedIds().includes(id);
  }

  /**
   * Left padding for a row: a base inset, one step in when the row sits under a group heading, then
   * one step per nesting level (organisation → workspace → board).
   */
  indentFor(group: PickerGroup, option: PickerOption): number {
    // 18, not 12: at 12 the group rail sat 6px from a 22px avatar and read as part of it.
    return 8 + (group.label ? 18 : 0) + (group.parent ? 8 : 0) + (option.depth ?? 0) * 14;
  }

  colorToken(color: string | null | undefined): string | null {
    return color ? `var(--color-${color})` : null;
  }
}
