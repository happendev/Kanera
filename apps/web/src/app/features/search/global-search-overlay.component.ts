import { CdkTrapFocus } from "@angular/cdk/a11y";
import type { ElementRef } from "@angular/core";
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from "@angular/core";
import { Router } from "@angular/router";
import { cardPath } from "@kanera/shared/card-links";
import type {
  AttachmentSearchResult,
  CardSearchResult,
  CommentSearchResult,
  NoteSearchResult,
} from "@kanera/shared/dto";
import { actionMatchesQuery, CommandPaletteService, resolveDetail, type PaletteAction } from "../../core/search/command-palette.service";
import { formatShortcut } from "../../core/keyboard/keyboard-shortcuts.service";
import { GlobalSearchService } from "../../core/search/global-search.service";
import { GettingStartedService } from "../../core/getting-started/getting-started.service";
import { AuthService } from "../../core/auth/auth.service";
import { ThemeService } from "../../core/theme/theme.service";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";

type PaletteCommand = Omit<PaletteAction, "detail" | "keys"> & { kind: "command"; detail: string; keys: string[][] | null };

type FlatResult =
  | PaletteCommand
  | { kind: "card"; data: CardSearchResult }
  | { kind: "note"; data: NoteSearchResult }
  | { kind: "comment"; data: CommentSearchResult }
  | { kind: "attachment"; data: AttachmentSearchResult };

@Component({
  selector: "k-global-search-overlay",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkTrapFocus],
  template: `
    @if (search.isOpen()) {
      <div class="backdrop" (click)="search.close()">
        <div class="panel" role="dialog" cdkTrapFocus [cdkTrapFocusAutoCapture]="true" aria-label="Search" i18n-aria-label="Name of the global search dialog" (click)="$event.stopPropagation()">
          <div class="search-row">
            <i aria-hidden="true" class="ti ti-search"></i>
            <input
              #searchInput
              type="text"
              class="search-input"
              placeholder="Search or type a command…"
              i18n-placeholder
              autocomplete="off"
              spellcheck="false"
              role="combobox"
              aria-autocomplete="list"
              aria-label="Search"
              i18n-aria-label="Name of the global search input"
              aria-controls="global-search-results"
              [attr.aria-expanded]="hasQuery()"
              [attr.aria-activedescendant]="highlightedResultId()"
              [value]="search.query()"
              (input)="search.query.set($any($event.target).value)"
              (keydown)="onKeydown($event)"
            />
            @if (search.loading()) {
              <i aria-hidden="true" class="ti ti-loader-2 spin"></i>
            }
            <kbd class="esc">Esc</kbd>
          </div>

          @if (showResults()) {
            <div id="global-search-results" class="results" role="listbox" aria-label="Search results" i18n-aria-label>
              @if (commands().length) {
                <div class="group-label"><i aria-hidden="true" class="ti ti-bolt"></i> <ng-container i18n="Search result group heading">Quick actions</ng-container></div>
                @for (command of commands(); track command.id; let i = $index) {
                  <button
                    [id]="resultId(i)"
                    type="button"
                    class="row command-row"
                    role="option"
                    [class.active]="highlightedIndex() === i"
                    [attr.aria-selected]="highlightedIndex() === i"
                    (mouseenter)="highlightedIndex.set(i)"
                    (click)="select(command)"
                  >
                    <span class="row-icon"><i aria-hidden="true" [class]="'ti ti-' + command.icon"></i></span>
                    <span class="row-main">
                      <span class="row-title">{{ command.label }}</span>
                      <span class="meta">{{ command.detail }}</span>
                    </span>
                    @if (command.keys; as keys) {
                      <span class="command-keys" aria-hidden="true">
                        @for (step of keys; track $index; let last = $last) {
                          @for (key of step; track $index) { <kbd class="k-kbd">{{ key }}</kbd> }
                          @if (!last) { <span class="then" i18n="Between the steps of a two-step keyboard shortcut, e.g. G then H">then</span> }
                        }
                      </span>
                    }
                    <i class="ti ti-arrow-right command-arrow" aria-hidden="true"></i>
                  </button>
                }
              }
              @if (flat().length === queryCommands().length && !search.loading() && hasQuery()) {
                <div class="empty" role="status" aria-live="polite">
                  <i aria-hidden="true" class="ti ti-mood-empty"></i>
                  <span i18n="Search empty state">No results for "{{ search.query() // i18n(ph="query") }}"</span>
                </div>
              }

              @if (cards().length) {
                <div class="group-label"><i aria-hidden="true" class="ti ti-layout-kanban"></i> <ng-container i18n="Search result group heading">Cards</ng-container></div>
                @for (c of cards(); track c.id; let i = $index) {
                  <button
                    [id]="resultId(cardsOffset() + i)"
                    type="button"
                    class="row"
                    role="option"
                    [class.active]="highlightedIndex() === cardsOffset() + i"
                    [attr.aria-selected]="highlightedIndex() === cardsOffset() + i"
                    (mouseenter)="highlightedIndex.set(cardsOffset() + i)"
                    (click)="select({ kind: 'card', data: c })"
                  >
                    <span class="row-icon">
                      <i aria-hidden="true" [class]="'ti ti-' + (c.boardIcon || 'layout-kanban')"
                         [style.color]="c.boardColor ? 'var(--color-' + c.boardColor + ')' : null"></i>
                    </span>
                    <span class="row-main">
                      <span class="row-title">{{ c.cardTitle }}@if (showCardKeys()) { <span class="card-key"> {{ c.cardKey }}</span> }</span>
                      <!-- innerHTML is safe: The API escapes source HTML and permits only attribute-free <mark> highlights. -->
                      <span class="snippet" [innerHTML]="c.snippet"></span>
                      <span class="meta">{{ c.boardName }} · {{ c.listName }}</span>
                    </span>
                  </button>
                }
              }

              @if (notes().length) {
                <div class="group-label"><i aria-hidden="true" class="ti ti-notebook"></i> <ng-container i18n="Search result group heading">Notes</ng-container></div>
                @for (n of notes(); track n.id; let i = $index) {
                  <button
                    [id]="resultId(notesOffset() + i)"
                    type="button"
                    class="row"
                    role="option"
                    [class.active]="highlightedIndex() === notesOffset() + i"
                    [attr.aria-selected]="highlightedIndex() === notesOffset() + i"
                    (mouseenter)="highlightedIndex.set(notesOffset() + i)"
                    (click)="select({ kind: 'note', data: n })"
                  >
                    <span class="row-icon">
                      @if (n.boardId) {
                        <i aria-hidden="true" [class]="'ti ti-' + (n.boardIcon || 'layout-kanban')"
                           [style.color]="n.boardColor ? 'var(--color-' + n.boardColor + ')' : null"></i>
                      } @else {
                        <i aria-hidden="true" class="ti ti-notebook"></i>
                      }
                    </span>
                    <span class="row-main">
                      <span class="row-title">{{ n.title }}</span>
                      <span class="snippet" [innerHTML]="n.snippet"></span>
                      <span class="meta">{{ n.boardName ?? n.workspaceName }}</span>
                    </span>
                  </button>
                }
              }

              @if (comments().length) {
                <div class="group-label"><i aria-hidden="true" class="ti ti-message"></i> <ng-container i18n="Search result group heading">Comments</ng-container></div>
                @for (c of comments(); track c.id; let i = $index) {
                  <button
                    [id]="resultId(commentsOffset() + i)"
                    type="button"
                    class="row"
                    role="option"
                    [class.active]="highlightedIndex() === commentsOffset() + i"
                    [attr.aria-selected]="highlightedIndex() === commentsOffset() + i"
                    (mouseenter)="highlightedIndex.set(commentsOffset() + i)"
                    (click)="select({ kind: 'comment', data: c })"
                  >
                    <span class="row-icon">
                      <i aria-hidden="true" [class]="'ti ti-' + (c.boardIcon || 'layout-kanban')"
                         [style.color]="c.boardColor ? 'var(--color-' + c.boardColor + ')' : null"></i>
                    </span>
                    <span class="row-main">
                      <span class="row-title">{{ c.cardTitle }}@if (showCardKeys()) { <span class="card-key"> {{ c.cardKey }}</span> }</span>
                      <span class="snippet" [innerHTML]="c.snippet"></span>
                      <span class="meta">{{ c.boardName }} · {{ c.listName }}</span>
                    </span>
                  </button>
                }
              }

              @if (attachments().length) {
                <div class="group-label"><i aria-hidden="true" class="ti ti-paperclip"></i> <ng-container i18n="Search result group heading">Attachments</ng-container></div>
                @for (a of attachments(); track a.id; let i = $index) {
                  <button
                    [id]="resultId(attachmentsOffset() + i)"
                    type="button"
                    class="row"
                    role="option"
                    [class.active]="highlightedIndex() === attachmentsOffset() + i"
                    [attr.aria-selected]="highlightedIndex() === attachmentsOffset() + i"
                    (mouseenter)="highlightedIndex.set(attachmentsOffset() + i)"
                    (click)="select({ kind: 'attachment', data: a })"
                  >
                    <span class="row-icon">
                      <i aria-hidden="true" [class]="'ti ti-' + (a.boardIcon || 'layout-kanban')"
                         [style.color]="a.boardColor ? 'var(--color-' + a.boardColor + ')' : null"></i>
                    </span>
                    <span class="row-main">
                      <span class="row-title">{{ a.fileName }}</span>
                      <span class="snippet" [innerHTML]="a.snippet"></span>
                      <span class="meta">{{ attachmentMeta(a) }}</span>
                    </span>
                  </button>
                }
              }

              <!-- Verbs that act on the query itself; last, so Enter still opens a matching result. -->
              @if (queryCommands().length) {
                <div class="group-label"><i aria-hidden="true" class="ti ti-bolt"></i> <ng-container i18n="Search result group heading - actions that use the typed text, such as adding it to the scratchpad">Use this text</ng-container></div>
                @for (command of queryCommands(); track command.id; let i = $index) {
                  <button
                    [id]="resultId(queryCommandsOffset() + i)"
                    type="button"
                    class="row command-row"
                    role="option"
                    [class.active]="highlightedIndex() === queryCommandsOffset() + i"
                    [attr.aria-selected]="highlightedIndex() === queryCommandsOffset() + i"
                    (mouseenter)="highlightedIndex.set(queryCommandsOffset() + i)"
                    (click)="select(command)"
                  >
                    <span class="row-icon"><i aria-hidden="true" [class]="'ti ti-' + command.icon"></i></span>
                    <span class="row-main">
                      <span class="row-title">{{ command.label }}</span>
                      <span class="meta">{{ command.detail }}</span>
                    </span>
                    <i class="ti ti-arrow-right command-arrow" aria-hidden="true"></i>
                  </button>
                }
              }
            </div>
          }
        </div>
      </div>
    }
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 1000);
      background: rgba(0, 0, 0, 0.5);
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 12vh 16px 16px;
      animation: kanera-fade-in 120ms ease;
    }

    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: 0 16px 48px rgba(0, 0, 0, 0.45);
      width: 100%;
      max-width: 560px;
      max-height: 70dvh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      animation: slide-in 120ms ease;
    }

    .search-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 14px 16px;
      border-bottom: 1px solid var(--divider);
    }

    .search-row > .ti {
      font-size: 18px;
      color: var(--text-muted);
    }

    .search-input {
      flex: 1;
      border: none;
      background: transparent;
      outline: none;
      font-size: 15px;
      color: var(--text);
    }

    .search-input::placeholder { color: var(--text-4); }

    .esc {
      font-size: var(--text-xs);
      color: var(--text-muted);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 1px 6px;
    }

    .spin { animation: kanera-spinner 0.8s linear infinite; color: var(--text-muted); }

    .results {
      overflow-y: auto;
      padding: 6px;
    }

    .group-label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: var(--text-xs);
      font-weight: 600;
      color: var(--text-muted);
      padding: 10px 12px 4px;
    }

    .row {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      width: 100%;
      height: auto;
      min-height: 52px;
      box-sizing: border-box;
      text-align: left;
      background: transparent;
      border: none;
      border-radius: var(--radius);
      padding: 10px 12px;
      cursor: pointer;
      color: inherit;
      font: inherit;
      line-height: normal;
      white-space: normal;
    }

    .row.active { background: var(--surface-hover); }

    .command-row { align-items: center; }
    .command-keys { display: flex; align-items: center; gap: 3px; flex-shrink: 0; }
    .command-keys .then { font-size: 10px; color: var(--text-muted); margin: 0 2px; }
    .command-arrow { color: var(--text-muted); opacity: 0; transition: opacity 120ms ease; }
    .command-row.active .command-arrow { opacity: 1; }

    .row-icon {
      display: grid;
      place-items: center;
      flex-shrink: 0;
      width: 32px;
      height: 32px;
      border-radius: var(--radius-sm);
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--text-muted);
      margin-top: 1px;
    }

    .row-icon .ti { font-size: var(--text-lg); line-height: 1; }

    .row-main {
      display: flex;
      flex-direction: column;
      gap: 3px;
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .row-title {
      display: block;
      font-size: var(--text-base);
      font-weight: 500;
      line-height: 1.35;
      color: var(--text);
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .card-key { color: var(--text-muted); font-size: var(--text-xs); font-weight: 400; }

    /* The snippet is injected via [innerHTML], so pierce emulated encapsulation
       to style the <mark> tags ts_headline produces. */
    .snippet {
      display: block;
      font-size: var(--text-sm);
      line-height: 1.5;
      color: var(--text-muted);
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .snippet ::ng-deep mark {
      background: color-mix(in srgb, var(--accent) 22%, transparent);
      color: var(--text);
      font-weight: 600;
      border-radius: 2px;
      padding: 0 2px;
    }

    .meta {
      display: block;
      font-size: var(--text-xs);
      line-height: 1.4;
      color: var(--text-muted);
      opacity: 0.6;
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 32px 16px;
      color: var(--text-muted);
      font-size: var(--text-base);
    }

    .empty .ti { font-size: 24px; }

    /* ─── Responsive ─────────────────────────────────────────────────────────
       Phones: the palette becomes a near-full-height sheet pinned to the top so the on-screen
       keyboard, which eats the bottom half, never hides the results. dvh tracks that keyboard. */
    /* Touch-only tablets are wider than the phone breakpoint but still have no Esc key to press. */
    @media (any-hover: none) and (pointer: coarse) {
      .esc { display: none; }
    }
    @media (max-width: 640px) {
      .backdrop { padding: 8px; align-items: stretch; }
      .panel { max-width: none; max-height: calc(100dvh - 16px); }
      .search-row { padding: 12px 14px; }
      .search-input { font-size: var(--text-lg); } /* iOS zooms into inputs below 16px */
      .esc { display: none; }
      .row { gap: 10px; padding: 10px; }
      .command-arrow { display: none; }
      .command-keys { display: none; } /* no physical keyboard to teach */
    }

    /* Touch pointers need taller rows than the mouse-density default, and no hover-only affordances. */
    @media (pointer: coarse), (any-pointer: coarse) {
      .row { min-height: 56px; }
      .command-row { min-height: 48px; }
      .command-arrow { display: none; }
      .command-keys { display: none; }
    }

    /* Short landscape viewports: keep the search row visible and let results take what is left. */
    @media (max-height: 520px) {
      .backdrop { padding-top: 8px; }
      .panel { max-height: calc(100dvh - 16px); }
    }

    @media (prefers-reduced-motion: reduce) {
      .backdrop, .panel { animation: none; }
    }

    @keyframes slide-in { from { opacity: 0; transform: scale(0.98) translateY(-6px) } to { opacity: 1; transform: none } }
  `,
})
export class GlobalSearchOverlayComponent {
  readonly search = inject(GlobalSearchService);
  private readonly router = inject(Router);
  private readonly theme = inject(ThemeService);
  private readonly auth = inject(AuthService);
  private readonly palette = inject(CommandPaletteService);
  private readonly gettingStarted = inject(GettingStartedService);
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;

  private readonly inputEl = viewChild<ElementRef<HTMLInputElement>>("searchInput");

  readonly cards = computed(() => this.search.results()?.cards ?? []);
  readonly notes = computed(() => this.search.results()?.notes ?? []);
  readonly comments = computed(() => this.search.results()?.comments ?? []);
  readonly attachments = computed(() => this.search.results()?.attachments ?? []);

  readonly hasQuery = computed(() => this.search.query().trim().length > 0);
  readonly showResults = computed(() => this.search.isOpen());

  /**
   * Actions first (create, toggle), navigation after, both filtered by the query so the same box that
   * finds a card also finds "Create a new board" when you type "board". Content results follow below,
   * so a query like "design" shows the matching verbs and the matching cards together.
   */
  readonly commands = computed<PaletteCommand[]>(() => {
    const query = this.search.query().trim();
    const dark = this.theme.isDark();
    const navigation: PaletteAction[] = [
      { id: "theme", label: dark ? $localize`:Command palette action:Switch to light mode` : $localize`:Command palette action:Switch to dark mode`, detail: $localize`:Command palette action description:Change the interface theme`, icon: dark ? "sun" : "moon", keywords: ["theme", "toggle", "appearance", "dark", "light"], run: () => this.theme.toggle() },
      { id: "home", label: $localize`:Command palette action:Go to Home`, detail: $localize`:Command palette action description:Workspace overview`, icon: "home", keys: "g h", run: () => void this.router.navigate(["/"]) },
      { id: "my-cards", label: $localize`:Command palette action:Go to My Cards`, detail: $localize`:Command palette action description:Your work across boards`, icon: "user-check", keys: "g m", run: () => void this.router.navigate(["/my-cards"]) },
      { id: "team-cards", label: $localize`:Command palette action:Go to Team Cards`, detail: $localize`:Command palette action description:Team work across boards`, icon: "users", keys: "g t", run: () => void this.router.navigate(["/team-cards"]) },
      { id: "settings", label: $localize`:Command palette action:Open Settings`, detail: $localize`:Command palette action description:Workspace and account preferences`, icon: "settings", keys: "g s", run: () => void this.router.navigate(["/settings"]) },
    ];
    return [...this.palette.actions(), ...navigation]
      .filter((action) => !action.takesQuery && (action.when?.() ?? true) && actionMatchesQuery(action, query))
      .map((action) => this.toCommand(action, query));
  });

  /**
   * Verbs that act on the query (see `PaletteAction.takesQuery`), listed after every content result.
   * Withheld while a search is in flight: the results have not arrived yet, and Enter would otherwise
   * act on the query in the instant before the card the user was looking for appears above it.
   */
  readonly queryCommands = computed<PaletteCommand[]>(() => {
    const query = this.search.query().trim();
    if (!query || this.search.loading()) return [];
    return this.palette.actions()
      .filter((action) => action.takesQuery && (action.when?.() ?? true))
      .map((action) => this.toCommand(action, query));
  });

  private toCommand(action: PaletteAction, query: string): PaletteCommand {
    const keys = typeof action.keys === "function" ? action.keys() : action.keys;
    return { ...action, kind: "command", detail: resolveDetail(action.detail, query), keys: keys ? formatShortcut(keys) : null };
  }

  // Group offsets into the flattened list used for keyboard navigation.
  readonly cardsOffset = computed(() => this.commands().length);
  readonly notesOffset = computed(() => this.commands().length + this.cards().length);
  readonly commentsOffset = computed(() => this.commands().length + this.cards().length + this.notes().length);
  readonly attachmentsOffset = computed(
    () => this.commands().length + this.cards().length + this.notes().length + this.comments().length,
  );
  readonly queryCommandsOffset = computed(() => this.attachmentsOffset() + this.attachments().length);

  readonly flat = computed<FlatResult[]>(() => [
    ...this.commands(),
    ...this.cards().map((data): FlatResult => ({ kind: "card", data })),
    ...this.notes().map((data): FlatResult => ({ kind: "note", data })),
    ...this.comments().map((data): FlatResult => ({ kind: "comment", data })),
    ...this.attachments().map((data): FlatResult => ({ kind: "attachment", data })),
    ...this.queryCommands(),
  ]);

  readonly highlightedIndex = signal(0);
  readonly highlightedResultId = computed(() => this.flat().length ? this.resultId(this.highlightedIndex()) : null);

  /** The key is chrome, not part of the attachment's identity, so its separator disappears too. */
  protected attachmentMeta(attachment: AttachmentSearchResult): string {
    return [
      attachment.boardName,
      attachment.cardTitle,
      this.showCardKeys() ? attachment.cardKey : null,
    ].filter(Boolean).join(" · ");
  }

  constructor() {
    // Focus the input as soon as the overlay opens and the input renders.
    effect(() => {
      const el = this.inputEl()?.nativeElement;
      if (this.search.isOpen() && el) el.focus();
    });
    // Ticks the home checklist's palette step. Keyed on isOpen alone; the service's own state reads
    // stay untracked so its optimistic tick cannot re-run this effect.
    effect(() => {
      if (this.search.isOpen()) untracked(() => this.gettingStarted.noteUsed("commandPalette"));
    });
    // Reset the highlight to the first result whenever the result set changes.
    effect(() => {
      this.search.results();
      this.search.query();
      this.highlightedIndex.set(0);
    });
  }

  onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      this.search.close();
      return;
    }
    const count = this.flat().length;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (count) this.highlightedIndex.set((this.highlightedIndex() + 1) % count);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (count) this.highlightedIndex.set((this.highlightedIndex() - 1 + count) % count);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const item = this.flat()[this.highlightedIndex()];
      if (item) this.select(item);
    }
  }

  resultId(index: number): string {
    return `global-search-result-${index}`;
  }

  select(item: FlatResult) {
    if (item.kind === "command") {
      item.run(this.search.query().trim());
    } else if (item.kind === "note") {
      const note = item.data;
      if (note.boardId) {
        void this.router.navigate(["/b", note.boardId], { queryParams: { view: "notes", noteId: note.id } });
      } else {
        void this.router.navigate(["/w", note.workspaceId, "notes"], { queryParams: { noteId: note.id } });
      }
    } else {
      // Cards, comments and attachments all open the parent card on its board.
      void this.router.navigate(["/b", item.data.boardId, "c", item.data.cardId], {
        browserUrl: cardPath(item.data.organisationKey, item.data.cardKey),
      });
    }
    this.search.close();
  }
}
