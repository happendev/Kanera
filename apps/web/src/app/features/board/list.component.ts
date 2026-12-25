import { CompletionWarningService } from "../../shared/completion-warning.service";
import { ToastService } from "../../shared/toast.service";
import { InProgressHintService } from "./in-progress-hint.service";
import type { CdkDragDrop, CdkDragMove, CdkDragStart } from "@angular/cdk/drag-drop";
import { CdkDrag, CdkDragPreview, CdkDropList } from "@angular/cdk/drag-drop";
import type { OnDestroy, OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from "@angular/core";
import type { CardAttachmentRow, WireCard, WireCardSummary, WireList } from "@kanera/shared/events";
import type { MoveListCardsResponse } from "@kanera/shared/dto";
import type { Card, CardCustomFieldValue, List } from "@kanera/shared/schema";
import { ApiClient } from "../../core/api/api.client";
import { visibleSignedMediaUrl } from "../../core/media/signed-media-url";
import { APP_DOM_EVENTS } from "../../core/browser/browser-contracts";
import { vibrateCardDragEnd, vibrateCardDragStart } from "../../core/browser/haptics";
import { NotificationsService } from "../../core/notifications/notifications.service";
import type { AnchoredPanelPlacement } from "../../shared/anchored-panel";
import { MenuDirective } from "../../shared/menu.directive";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { BoardLaneNavigator, type BoardLane } from "./board-lane-navigator";
import { cancelDragInFlight, dismissDragPreview, restoreDragToOrigin } from "./card-drag-release";
import { CARD_DRAG_START_DELAY, cardDragEdgeScrollStep } from "./card-drag-scroll";
import { CloseCardChecklistsBeforeDragDirective } from "./close-card-checklists-before-drag.directive";
import { CardDragCoordinator } from "./card-drag-coordinator.service";
import { CardMotionService } from "./card-motion.service";
import { CardComponent, type CardAssigneePresentation, type CardBulkMenuIntent, type CardLabelPresentation, type CardSelectionIntent } from "./card.component";
import { BoardMenuCoordinator } from "./board-menu-coordinator.service";
import { BoardState, committedItemOrderForDrop, laneItemAnchor, laneItemKey, sameItemOrder, type AnyCustomField, type AnySeparator, type BoardLaneItem, type LaneAnchor } from "./board-state";
import { suppressDropCommitTransitions } from "./drop-commit-transition";
import { SeparatorComponent } from "./separator.component";
import { ViewportDropTargetDirective } from "./viewport-drop-target.directive";
import { GlyphColorPipe } from "../../shared/glyph-color";

// Catalog-backed consolidated boards intentionally carry only presentation fields. Keeping this
// shape here lets them use the same list/card renderer without inventing fake timestamps.
export interface BoardListPresentation {
  id: string;
  workspaceId: string;
  name: string;
  icon: string | null;
  color: string | null;
  position: string;
  /** Marks a list that runs the time-in-progress clock (see `list.in_progress`). */
  inProgress?: boolean;
}
type AnyList = List | WireList | BoardListPresentation;
type AnyCard = Card | WireCard | WireCardSummary;
// Shared empty sentinels. These feed OnPush `k-card` inputs, so returning a fresh `[]` per call
// gave every card without labels or assignees a new input identity on every change-detection tick,
// which defeats the very check OnPush exists to make. BoardState already does this for the same
// reason; these two accessors were the ones that missed out.
const EMPTY_LABELS: CardLabelPresentation[] = [];
const EMPTY_ASSIGNEES: CardAssigneePresentation[] = [];
const EMPTY_FIELD_VALUES = new Map<string, CardCustomFieldValue>();

// Large boards (3000+ cards across 30+ lists) choke if every card mounts on open, so each
// list renders only a leading slice and grows it as the user scrolls toward the bottom.
// The cap only ever grows, never shrinks, so cards already in the DOM —
// including one mid-drag — are never unmounted, keeping CDK drag-drop indices aligned.
// Fifteen mixed-height tiles cover the viewport with overscan without mounting thirty tiles
// in every newly revealed horizontal lane. The existing post-render fill handles tall screens.
const INITIAL_RENDER_CAP = 15;
const RENDER_CAP_PAGE = 60;
const GROW_NEAR_BOTTOM_PX = 600;
const LIST_DRAG_EDGE_SCROLL_MULTIPLIER = 2;
const COMMITTED_DROP_FALLBACK_MS = 2000;
interface DragListTargetCache {
  scrollLeft: number;
  rects: { left: number; right: number; top: number; bottom: number; element: HTMLElement }[];
}

export interface CardDropPayload {
  cardId: string;
  toListId: string;
  beforeCardId?: string | null;
  afterCardId?: string | null;
  beforeItem?: LaneAnchor | null;
  afterItem?: LaneAnchor | null;
}

export interface SeparatorDropPayload {
  separatorId: string;
  toListId: string;
  beforeItem?: LaneAnchor | null;
  afterItem?: LaneAnchor | null;
}

export interface StartAddPayload {
  listId: string;
  atTop: boolean;
  /** Set by the hover "+" between two lane items: the new card lands directly after this item. */
  afterItem?: LaneAnchor;
}

export interface BulkCardSelectionPayload {
  cardId: string;
  orderedCardIds: string[];
  shiftKey: boolean;
  additive: boolean;
}

export interface BulkCardMenuPayload {
  cardId: string;
  point: { x: number; y: number };
}

export interface BulkListSelectionPayload {
  orderedCardIds: string[];
  /** Replace/add cover list-menu and table-header selection; remove lets a group checkbox toggle off. */
  mode: "replace" | "add" | "remove";
}

@Component({
  selector: "k-list",
  standalone: true,
  imports: [GlyphColorPipe, CdkDropList, CdkDrag, CdkDragPreview, CloseCardChecklistsBeforeDragDirective, CardComponent, SeparatorComponent, AnchoredPanelDirective, MenuDirective, TooltipDirective, ViewportDropTargetDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class.is-drop-target]": "receiving()",
    "[class.is-drag-active]": "dragCoordinator.active()",
    "[attr.data-list-id]": "list().id",
  },
  templateUrl: "./list.component.html",
  styleUrl: "./list.component.scss",
})
export class ListComponent implements OnInit, OnDestroy {
  protected readonly state = inject(BoardState);
  protected readonly inProgressHint = inject(InProgressHintService);
  private readonly toasts = inject(ToastService);
  private readonly api = inject(ApiClient);
  private readonly completionWarning = inject(CompletionWarningService);
  private readonly cardMotion = inject(CardMotionService);
  private readonly notifications = inject(NotificationsService);
  private readonly menuCoordinator = inject(BoardMenuCoordinator);
  private readonly dragCoordinator = inject(CardDragCoordinator);
  // Absent outside a board canvas (a list rendered on its own has no strip to feed).
  private readonly laneNav = inject(BoardLaneNavigator, { optional: true });
  private unregisterLane?: () => void;
  /** Where the dragged card sat when the drag began, so a drop-bar move can be undone. */
  private dragOrigin: Pick<CardDropPayload, "beforeItem" | "afterItem"> | null = null;
  /** A card released on a drop-bar pill, sent once CDK's own (cancelled) drop has finished. */
  private pendingDropBarMove: { card: AnyCard; toListId: string } | null = null;
  private destroyed = false;
  private readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cardsEl = viewChild<ElementRef<HTMLElement>>("cardsEl");
  // Touch requires a long-press before a drag starts so swipes scroll the list; mouse is immediate.
  protected readonly dragStartDelay = CARD_DRAG_START_DELAY;
  private activeCardDrag: CdkDrag<BoardLaneItem> | null = null;
  private cancelledCardDrag: CdkDrag<BoardLaneItem> | null = null;
  private lastDragPointer: { x: number; y: number } | null = null;
  private hoveredDragListEl: HTMLElement | null = null;
  private dragListTargetCache: DragListTargetCache | null = null;
  private anyCardDragging = false;
  private edgeScrollFrame: number | null = null;
  private cleanupDragCancel?: () => void;
  private clearCommittedDropTimeout: number | null = null;

  readonly list = input.required<AnyList>();
  readonly boardId = input.required<string>();
  readonly separatorCreateBaseUrl = input<string | null>(null);
  readonly separatorItemBaseUrl = input<string>("/separators");
  readonly allLists = input<AnyList[]>([]);
  readonly cards = input.required<AnyCard[]>();
  readonly items = input<BoardLaneItem[]>([]);
  readonly customFields = input<AnyCustomField[]>([]);
  readonly customFieldValuesByCardAndField = input<Map<string, Map<string, CardCustomFieldValue>>>(new Map());
  readonly labelsByCard = input<Map<string, CardLabelPresentation[]>>(new Map());
  readonly assigneesByCard = input<Map<string, CardAssigneePresentation[]>>(new Map());
  readonly attachmentCountByCard = input<Map<string, number>>(new Map());
  readonly coverAttachmentById = input<Map<string, CardAttachmentRow>>(new Map());
  readonly commentCounts = input<Map<string, number>>(new Map());
  readonly filteredCardIds = input<Set<string> | null>(null);
  readonly hideDetachedSeparators = input(false);
  /** Colour for newly added separators: the board's accent (board colour, else workspace accent). */
  readonly defaultSeparatorColor = input<string | null>(null);
  readonly selectedCardId = input<string | null>(null);
  readonly bulkSelectedCardIds = input<Set<string>>(new Set());
  readonly canEdit = input<boolean>(true);
  // Role-only permission for STRUCTURAL gating (list menu, add-card affordances, separator
  // actions) so they stay mounted across offline/online transitions instead of churning the DOM.
  // Mutations and the disabled state still use the online-aware `canEdit`. See card-detail for the
  // same pattern.
  readonly canEditRole = input<boolean>(true);
  // A consolidated workspace can contain cards from editor and observer source boards. Keep the
  // list itself interactive for eligible cards while applying role and drag gates per source card.
  readonly editableCardIds = input<Set<string> | null>(null);
  readonly roleEditableCardIds = input<Set<string> | null>(null);
  readonly draggableCardIds = input<Set<string> | null>(null);
  readonly canCreateCards = input<boolean>(true);
  readonly showBulkListActions = input<boolean>(true);
  readonly showSelectAllCards = input<boolean>(true);
  readonly showCardActions = input<boolean>(true);
  readonly allowCardDuplicate = input<boolean>(true);
  readonly allowCardCopyToBoard = input<boolean>(true);
  readonly allowCardMoveToBoard = input<boolean>(true);
  readonly allowBoardNavigation = input<boolean>(false);
  readonly boardSummariesById = input<Map<string, { id: string; name: string; icon: string | null; iconColor: string | null }> | null>(null);
  // Up next queue presentation for consolidated work surfaces: the focused person's rank per card,
  // and the cards eligible for the tile's "+ Up next" affordance. Empty on ordinary boards.
  readonly priorityRanksByCard = input<Map<string, number>>(new Map());
  readonly priorityAddableCardIds = input<Set<string>>(new Set());
  /**
   * Extra drop-list ids this lane's cards may be dragged into, beyond the board's own
   * cdkDropListGroup — how Global Work lets a tile be dropped straight onto the Up next panel.
   * One-directional by construction: the panel does not list the lanes back, so its rows can
   * never be dragged out into a list.
   */
  readonly connectedDropLists = input<string[]>([]);
  readonly cardDropped = output<CardDropPayload>();
  readonly separatorDropped = output<SeparatorDropPayload>();
  readonly cardOpened = output<string>();
  readonly boardOpened = output<string>();
  readonly cardAddedToPriority = output<string>();
  readonly bulkSelectionRequested = output<BulkCardSelectionPayload>();
  readonly bulkListSelectionRequested = output<BulkListSelectionPayload>();
  readonly bulkMenuRequested = output<BulkCardMenuPayload>();
  readonly separatorCreated = output<AnySeparator>();
  readonly separatorUpdated = output<AnySeparator>();
  readonly separatorDeleted = output<string>();
  readonly startAdd = output<StartAddPayload>();

  readonly otherLists = computed(() => this.allLists().filter(l => l.id !== this.list().id));
  readonly canManageSeparators = computed(() => Boolean(this.separatorCreateBaseUrl() ?? (this.boardId() ? `/boards/${this.boardId()}` : null)));
  private readonly committedDropItems = signal<BoardLaneItem[] | null>(null);
  // A cross-list target commits CDK's final order before the parent can propagate its optimistic
  // cards input back down. Keep that incoming item exempt from the large-list render slice during
  // the handoff, otherwise it briefly disappears on boards where change detection is expensive.
  private readonly committedDropItemKey = signal<string | null>(null);

  readonly displayedCards = computed(() => {
    const all = this.cards();
    const ids = this.filteredCardIds();
    if (!ids) return all;
    return all.filter(c => ids.has(c.id));
  });

  readonly baseDisplayedItems = computed(() => this.items().length ? this.items() : this.displayedCards().map((card): BoardLaneItem => ({ kind: "card", card })));
  readonly displayedItems = computed(() => this.committedDropItems() ?? this.baseDisplayedItems());

  readonly cardCount = computed(() => this.displayedCards().length);

  // How many leading cards to actually render. Grows on scroll and drag edge-scroll.
  private readonly renderCap = signal(INITIAL_RENDER_CAP);
  // The slice handed to both the template and CDK's drop list, so drop indices line up with
  // the rendered DOM. Drop neighbour ids resolve against the full list in BoardState, so a
  // drop at the edge of the rendered slice still positions correctly relative to hidden cards.
  readonly renderedCards = computed(() => {
    const cards = this.displayedCards();
    // A filtered/search result set should be complete in the DOM so every match is visible and
    // browser find/selection behavior stays unsurprising. The cap is only for the unfiltered
    // large-board open path where mounting every card at once is the expensive bit.
    if (this.filteredCardIds()) return cards;
    const cap = this.renderCap();
    return cards.length > cap ? cards.slice(0, cap) : cards;
  });
  readonly renderedItems = computed(() => {
    const renderedCardIds = new Set(this.renderedCards().map((card) => card.id));
    const committedDropItemKey = this.committedDropItemKey();
    const items = this.displayedItems().filter((item) =>
      item.kind === "separator"
      || renderedCardIds.has(item.card.id)
      || laneItemKey(item) === committedDropItemKey,
    );
    if (!this.hideDetachedSeparators()) return items;
    // Check adjacency after hiding nonmatching cards, in a single pass over the original
    // visible sequence: removing a separator must not make another separator qualify.
    // Apply this to the items shared by the DOM and CDK so drop indices stay aligned.
    return items.filter((item, index) => item.kind === "card"
      || items[index - 1]?.kind === "card"
      || items[index + 1]?.kind === "card");
  });
  readonly hiddenCardCount = computed(() => Math.max(0, this.displayedCards().length - this.renderedCards().length));

  onCardsScroll(el: HTMLElement) {
    if (this.hiddenCardCount() === 0) return;
    if (this.anyCardDragging) return;
    if (this.shouldGrowCards(el)) this.growRenderedCards();
  }

  private growRenderedCards() {
    if (this.hiddenCardCount() === 0) return;
    this.renderCap.update((cap) => cap + RENDER_CAP_PAGE);
  }

  private shouldGrowCards(el: HTMLElement): boolean {
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Growth appends cards below the rendered ones, so existing rows (and a card mid-drag)
    // don't move. This also lets CDK's drag auto-scroll progressively reveal more of a long
    // list so a card can still be dropped past the initial window.
    return remaining <= GROW_NEAR_BOTTOM_PX;
  }

  labelsForCard(cardId: string): CardLabelPresentation[] {
    return this.labelsByCard().get(cardId) ?? EMPTY_LABELS;
  }

  assigneesForCard(cardId: string): CardAssigneePresentation[] {
    return this.assigneesByCard().get(cardId) ?? EMPTY_ASSIGNEES;
  }

  coverUrlForCard(card: AnyCard): string | null {
    const coverId = (card as Card).coverAttachmentId;
    const summaryCoverUrl = "coverUrl" in card ? card.coverUrl : null;
    const coverAttachment = coverId ? this.coverAttachmentById().get(coverId) : null;
    const resolved = coverId
      ? (coverAttachment?.thumbnailUrl ?? coverAttachment?.url ?? summaryCoverUrl)
      : summaryCoverUrl;
    // A restored offline snapshot can carry a signed cover URL (summary- or
    // attachment-sourced) whose token has expired. Rendering it only yields a
    // broken 404 until the live board load replaces this data; suppress it so
    // the card shows no cover meanwhile (and stays clean when truly offline,
    // since an expired token can never be served anyway).
    return visibleSignedMediaUrl(resolved);
  }

  coverColorForCard(card: AnyCard): string {
    const coverId = (card as Card).coverAttachmentId;
    const attachmentColor = coverId ? this.coverAttachmentById().get(coverId)?.coverImageColor : null;
    // The preview must stay cheap even when image analysis has not produced a primary colour.
    // An explicit theme token also avoids borrowing a label colour unrelated to the cover.
    return attachmentColor ?? ("coverImageColor" in card ? card.coverImageColor : null) ?? "var(--accent)";
  }

  attachmentCountForCard(cardId: string): number {
    return this.attachmentCountByCard().get(cardId) ?? 0;
  }

  commentCountForCard(cardId: string): number {
    return this.commentCounts().get(cardId) ?? 0;
  }

  isSelectedCard(cardId: string): boolean {
    return this.selectedCardId() === cardId;
  }

  isBulkSelectedCard(cardId: string): boolean {
    return this.bulkSelectedCardIds().has(cardId);
  }

  canEditCard(cardId: string): boolean {
    const editableIds = this.editableCardIds();
    return this.canEdit() && (editableIds === null || editableIds.has(cardId));
  }

  canEditCardRole(cardId: string): boolean {
    const editableIds = this.roleEditableCardIds();
    return this.canEditRole() && (editableIds === null || editableIds.has(cardId));
  }

  canDragCard(cardId: string): boolean {
    const draggableIds = this.draggableCardIds();
    return this.canEditCard(cardId) && (draggableIds === null || draggableIds.has(cardId));
  }

  onCardSelectionIntent(intent: CardSelectionIntent) {
    this.bulkSelectionRequested.emit({
      ...intent,
      orderedCardIds: this.displayedCards().map((card) => card.id),
    });
  }

  onCardBulkMenuIntent(intent: CardBulkMenuIntent) {
    this.bulkMenuRequested.emit(intent);
  }

  selectAllCards(event: MouseEvent) {
    if (!this.canEdit()) return;
    const orderedCardIds = this.displayedCards().map((card) => card.id);
    if (orderedCardIds.length === 0) return;
    // Selection uses the complete filtered card set rather than the rendered slice, so
    // long lanes include cards that have not yet been mounted by incremental scrolling.
    this.bulkListSelectionRequested.emit({ orderedCardIds, mode: event.shiftKey ? "add" : "replace" });
    this.closeMenu();
  }

  customFieldValuesForCard(cardId: string): Map<string, CardCustomFieldValue> {
    return this.customFieldValuesByCardAndField().get(cardId) ?? EMPTY_FIELD_VALUES;
  }

  boardSummaryForCard(card: AnyCard): { id: string; name: string; icon: string | null; iconColor: string | null } | null {
    const summaries = this.boardSummariesById();
    return summaries ? summaries.get(card.boardId) ?? null : null;
  }
  // True only when the list-options menu has at least one visible item.
  readonly anyBulkAction = computed(() =>
    this.canCreateCards()
    || this.canManageSeparators()
    || this.showBulkListActions()
    || this.showSelectAllCards()
  );
  readonly menuOpen = signal(false);
  /**
   * Reproduces the old `top: calc(100% + 4px); right: -25px`: `align: "end"` lines the panel's right
   * edge up with the trigger, `crossOffset` pushes it back out past the list's padding. `"measure"`
   * keeps the panel sized by its own `min-width` instead of a fixed width, and `minHeight` is the
   * menu's real height so it only ever flips above when it genuinely will not fit below.
   */
  readonly menuPlacement: AnchoredPanelPlacement = { align: "end", crossOffset: 25, gap: 4, width: "measure", minHeight: 240 };
  /**
   * The submenu now prefers the *right* of the menu and only flips left when there is no room. It used
   * to always open left (`right: calc(100% + 4px)`), which for the leftmost list sent it off the board
   * canvas and under the sidebar. Opening outward and letting placement flip is what keeps it on screen.
   */
  readonly moveListPlacement: AnchoredPanelPlacement = { side: "right", align: "start", gap: 4, width: "measure", maxHeight: 240 };
  readonly confirmClear = signal(false);
  readonly viewOnlyHint = $localize`:Tooltip on a disabled button:This board is view-only for you`;
  readonly clearing = signal(false);
  readonly savingCompletion = signal(false);
  readonly showMoveListPicker = signal(false);
  readonly movingCards = signal(false);
  readonly receiving = signal(false);
  readonly draggingOut = signal(false);
  readonly cardDragging = signal(false);

  constructor() {
    effect((onCleanup) => {
      this.renderedItems();
      if (this.hiddenCardCount() === 0) return;
      const el = this.cardsEl()?.nativeElement;
      if (!el) return;
      // After a render slice is mounted, grow again if the user is already near its end. This
      // covers tall screens and short cards where the first slice doesn't create much scroll.
      const frame = untracked(() => requestAnimationFrame(() => {
        if (this.hiddenCardCount() > 0 && this.shouldGrowCards(el)) this.growRenderedCards();
      }));
      onCleanup(() => cancelAnimationFrame(frame));
    });

    effect((onCleanup) => {
      if (this.hiddenCardCount() === 0) return;
      const el = this.cardsEl()?.nativeElement;
      if (!el) return;

      // A template scroll binding marks this component dirty on every scroll event, even after
      // onCardsScroll returns without growing the slice. Keep the hot path outside Angular's
      // event wrapper, coalesce threshold checks, and remove it once every card is mounted.
      let pendingFrame: number | null = null;
      const onScroll = () => {
        if (pendingFrame !== null) return;
        pendingFrame = requestAnimationFrame(() => {
          pendingFrame = null;
          this.onCardsScroll(el);
        });
      };
      el.addEventListener("scroll", onScroll, { passive: true });
      onCleanup(() => {
        el.removeEventListener("scroll", onScroll);
        if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
      });
    });

    // Outside-click and Escape dismissal for this menu come from `kAnchoredPanel` /
    // PanelStackService now. The hand-rolled listener that used to live here tested containment
    // against the whole list host, so clicking a card in the same list left the menu open; the stack
    // tests the panel itself, and also makes opening this menu close any other panel on the page.
    effect(() => {
      const openedListId = this.menuCoordinator.activeListMenuId();
      const openedCardId = this.menuCoordinator.activeCardMenuId();
      if (this.menuOpen() && (openedCardId !== null || openedListId !== this.list().id)) this.closeMenu();
    });

    effect(() => {
      const active = this.dragCoordinator.active();
      this.anyCardDragging = active;
      if (!active) {
        this.lastDragPointer = null;
        this.hoveredDragListEl = null;
        this.dragListTargetCache = null;
        this.cardDragging.set(false);
        this.stopEdgeScrollLoop();
      }
    });

    effect((onCleanup) => {
      const onTargetedDragMove = (event: Event) => {
        if (!(event instanceof CustomEvent)) return;
        const detail = event.detail as { x?: unknown; y?: unknown } | null;
        if (typeof detail?.x !== "number" || typeof detail.y !== "number") return;
        const el = this.cardsEl()?.nativeElement;
        if (!el) return;
        // The active drag dispatches this event only on the list under the pointer, avoiding
        // one layout read per rendered list on every pointer move on wide boards.
        const rect = el.getBoundingClientRect();
        if (detail.x < rect.left || detail.x > rect.right) {
          this.lastDragPointer = null;
          this.stopEdgeScrollLoop();
          return;
        }
        this.lastDragPointer = { x: detail.x, y: detail.y };
        this.startEdgeScrollLoop();
      };
      const onTargetedDragLeave = () => {
        this.lastDragPointer = null;
        this.stopEdgeScrollLoop();
      };
      const host = this.hostEl.nativeElement;
      host.addEventListener(APP_DOM_EVENTS.CARD_DRAG_OVER_LIST, onTargetedDragMove);
      host.addEventListener(APP_DOM_EVENTS.CARD_DRAG_LEAVE_LIST, onTargetedDragLeave);
      onCleanup(() => {
        host.removeEventListener(APP_DOM_EVENTS.CARD_DRAG_OVER_LIST, onTargetedDragMove);
        host.removeEventListener(APP_DOM_EVENTS.CARD_DRAG_LEAVE_LIST, onTargetedDragLeave);
      });
    });

    effect((onCleanup) => {
      const onDropSourceCommitted = (event: Event) => {
        if (!(event instanceof CustomEvent)) return;
        const detail = event.detail as { listId?: unknown; cardId?: unknown } | null;
        if (detail?.listId !== this.list().id || typeof detail.cardId !== "string") return;
        this.commitDropOrder(this.baseDisplayedItems().filter((item) => item.kind !== "card" || item.card.id !== detail.cardId));
      };
      document.addEventListener(APP_DOM_EVENTS.CARD_DROP_SOURCE_COMMITTED, onDropSourceCommitted);
      onCleanup(() => document.removeEventListener(APP_DOM_EVENTS.CARD_DROP_SOURCE_COMMITTED, onDropSourceCommitted));
    });

    effect(() => {
      const committed = this.committedDropItems();
      if (!committed) return;
      if (this.committedDropItemKey() === null) {
        // Source-list commitments intentionally omit the dragged card, so require the whole live
        // lane to match before releasing them; projecting would hide that still-present card.
        if (sameItemOrder(this.baseDisplayedItems(), committed)) this.clearCommittedDropOrder();
        return;
      }
      // A large list's committed order contains only its rendered slice, while baseDisplayedItems
      // contains the whole lane. Compare the same keys so live state can end the handoff without
      // waiting for the two-second safety timeout.
      const committedKeys = new Set(committed.map(laneItemKey));
      const comparableBaseItems = this.baseDisplayedItems().filter((item) => committedKeys.has(laneItemKey(item)));
      if (sameItemOrder(comparableBaseItems, committed)) this.clearCommittedDropOrder();
    });

  }

  // No `stopPropagation()`: the click has to reach the stack's document listener so opening this menu
  // dismisses any other open panel. The menu it opens survives because `AnchoredPanelDirective`
  // registers in `ngAfterViewInit`, after this click has finished propagating; and re-clicking still
  // closes, because this handler runs at the target first.
  toggleMenu() {
    this.confirmClear.set(false);
    this.showMoveListPicker.set(false);
    const next = !this.menuOpen();
    if (next) this.menuCoordinator.openListMenu(this.list().id);
    else this.menuCoordinator.closeListMenu(this.list().id);
    this.menuOpen.set(next);
  }

  /** Public because `kAnchoredPanel` calls it for every dismissal reason — outside click, Escape, and
   * being superseded by another panel opening. */
  closeMenu() {
    this.menuOpen.set(false);
    this.menuCoordinator.closeListMenu(this.list().id);
    this.confirmClear.set(false);
    this.showMoveListPicker.set(false);
  }

  // The submenu is a DOM descendant of the menu panel, so the stack derives it as a nested layer and
  // opening it leaves the menu underneath alone — no `stopPropagation()` needed to protect it.
  toggleMoveListPicker() {
    this.confirmClear.set(false);
    this.showMoveListPicker.update((v) => !v);
  }

  async moveAllCards(targetListId: string) {
    if (!this.canEdit() || this.movingCards()) return;
    const sourceName = this.list().name;
    const targetName = this.allLists().find((list) => list.id === targetListId)?.name ?? $localize`:Stand-in when the destination list is unknown:the selected list`;
    this.movingCards.set(true);
    try {
      const sourceListId = this.list().id;
      const boardId = this.boardId();
      // The move includes cards this board isn't showing (finished ones), so Undo restores the cards
      // the server reports, to the positions they left.
      const { cards } = await this.api.post<MoveListCardsResponse>(`/lists/${sourceListId}/cards/move`, { targetListId, boardId, includeCards: true });
      const message = $localize`Cards in ${sourceName}:sourceList: moved to ${targetName}:targetList:.`;
      if (cards?.length) {
        this.toasts.undoable({
          message,
          icon: "arrows-transfer-down",
          undo: async () => {
            await this.api.post(`/lists/${targetListId}/cards/move`, { targetListId: sourceListId, boardId, cards });
          },
        });
      } else {
        this.toasts.success(message, "arrows-transfer-down");
      }
      this.menuOpen.set(false);
      this.showMoveListPicker.set(false);
    } finally {
      this.movingCards.set(false);
    }
  }

  async archiveCards() {
    if (!this.canEdit() || this.clearing()) return;
    this.clearing.set(true);
    try {
      // The list route only returns a count, so remember which cards were visible here: Undo
      // unarchives exactly those rather than every archived card in the list (sibling boards share
      // workspace lists). Bulk archive accepts only archived:true, so Undo restores card by card.
      const boardId = this.boardId();
      const cardIds = this.cards().filter((card) => !card.archivedAt).map((card) => card.id);
      const listName = this.list().name;
      await this.api.patch(`/lists/${this.list().id}/cards/archive`, { boardId });
      this.menuOpen.set(false);
      this.confirmClear.set(false);
      this.toasts.undoable({
        message: $localize`Cards in ${listName}:list: archived.`,
        icon: "archive",
        undo: async () => {
          for (const cardId of cardIds) {
            this.state.updateCard(await this.api.patch<WireCard>(`/cards/${cardId}/archive`, { archived: false }));
          }
        },
      });
    } finally {
      this.clearing.set(false);
    }
  }

  async setAllCompleted(completed: boolean) {
    if (!this.canEdit() || this.savingCompletion()) return;
    this.savingCompletion.set(true);
    try {
      if (!await this.completionWarning.allow(completed, { boardId: this.boardId(), listId: this.list().id })) return;
      await this.api.post(`/boards/${this.boardId()}/lists/${this.list().id}/cards/completion`, { completed });
      const listName = this.list().name;
      this.toasts.success(
        completed ? $localize`Cards in ${listName}:list: marked complete.` : $localize`Cards in ${listName}:list: reopened.`,
        completed ? "circle-check" : "circle",
      );
      this.menuOpen.set(false);
    } finally {
      this.savingCompletion.set(false);
    }
  }

  /** In-between inserts need edit rights on this lane; view-only boards and readers never see them. */
  readonly showInsertCard = computed(() => this.canEditRole() && this.canEdit() && this.canCreateCards());
  readonly showInsertSeparator = computed(() => this.canEditRole() && this.canEdit() && this.canManageSeparators());
  readonly showInsertBetween = computed(() => this.showInsertCard() || this.showInsertSeparator());

  startAddAfter(item: BoardLaneItem, event?: MouseEvent) {
    if (this.cardDragging()) return;
    // A pointer click leaves focus on the strip; when the composer closes and hands focus back, the
    // typing in between makes the browser treat it as keyboard focus and the strip stays lit via
    // :focus-visible until the next click. Blur pointer activations only (detail is 0 for keyboard)
    // so keyboard users keep their focus ring and position.
    if (event && event.detail > 0) (event.currentTarget as HTMLElement | null)?.blur();
    this.startAdd.emit({ listId: this.list().id, atTop: false, afterItem: laneItemAnchor(item) });
  }

  onAddCardFromMenu() {
    this.menuOpen.set(false);
    this.startAdd.emit({ listId: this.list().id, atTop: true });
  }

  addSeparatorAfter(item: BoardLaneItem, event?: MouseEvent) {
    if (this.cardDragging()) return;
    // Same pointer-only blur as startAddAfter, so the strip does not stay lit via :focus-visible.
    if (event && event.detail > 0) (event.currentTarget as HTMLElement | null)?.blur();
    void this.addSeparator(false, laneItemAnchor(item));
  }

  async addSeparator(atTop = false, afterItem?: LaneAnchor) {
    if (!this.canEdit()) return;
    const baseUrl = this.separatorCreateBaseUrl() ?? (this.boardId() ? `/boards/${this.boardId()}` : null);
    if (!baseUrl) return;
    const separator = await this.api.post<AnySeparator>(`${baseUrl}/lists/${this.list().id}/separators`, {
      title: "",
      // New separators are added ready-made in the host's accent (no title editor opens); the
      // person renames or recolours them later from the separator's own actions.
      color: this.defaultSeparatorColor(),
      ...(afterItem ? { afterItem } : atTop ? { atTop: true } : {}),
    });
    this.separatorCreated.emit(separator);
    this.closeMenu();
  }

  async updateSeparator(payload: { id: string; title: string; color: string | null }) {
    if (!this.canEdit()) return;
    const separator = await this.api.patch<AnySeparator>(`${this.separatorItemBaseUrl()}/${payload.id}`, {
      title: payload.title,
      color: payload.color,
    });
    this.separatorUpdated.emit(separator);
  }

  async deleteSeparator(separatorId: string) {
    if (!this.canEdit()) return;
    await this.api.delete(`${this.separatorItemBaseUrl()}/${separatorId}`);
    this.separatorDeleted.emit(separatorId);
  }

  ngOnInit() {
    // Registered here rather than in the constructor: the strip reads the lane's required inputs.
    this.unregisterLane = this.laneNav?.register({
      element: this.hostEl.nativeElement,
      lane: computed<BoardLane>(() => ({ id: this.list().id, name: this.list().name, count: this.cardCount(), acceptsCardDrop: this.canEdit() })),
      allLanes: computed<BoardLane[]>(() => this.allLists().map((list) => ({ id: list.id, name: list.name, count: null, acceptsCardDrop: this.canEdit() }))),
      items: this.baseDisplayedItems,
    });
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.unregisterLane?.();
    if (this.dragCoordinator.sourceListId() === this.list().id) this.dragCoordinator.end();
    this.cleanupDragCancel?.();
    if (this.clearCommittedDropTimeout !== null) window.clearTimeout(this.clearCommittedDropTimeout);
    this.stopEdgeScrollLoop();
  }

  onDragStarted(drag: CdkDrag<BoardLaneItem>, event?: CdkDragStart<BoardLaneItem>) {
    vibrateCardDragStart();
    this.cardDragging.set(true);
    this.anyCardDragging = true;
    this.activeCardDrag = drag;
    this.cancelledCardDrag = null;
    this.pendingDropBarMove = null;
    this.lastDragPointer = null;
    this.cleanupDragCancel?.();
    this.cleanupDragCancel = this.listenForDragCancel();
    this.startEdgeScrollLoop();
    const item = drag.data;
    this.dragOrigin = item?.kind === "card" ? this.originAnchorFor(item) : null;
    this.dragCoordinator.start(this.list().id, drag.element?.nativeElement, {
      touch: event?.event?.type.startsWith("touch") ?? false,
      card: item?.kind === "card" ? { id: item.card.id, label: ("key" in item.card && item.card.key) || item.card.title } : null,
      cancel: () => this.cancelActiveDrag(),
    });
  }

  /**
   * CDK reports the release before it settles the preview and drops. A release on the phone drop
   * bar is not a drop into the list under it: put the placeholder back so CDK's drop is a no-op
   * (`onDrop` sees `cancelledCardDrag`), then, for a pill, move the card from `onDrop`.
   */
  onDragReleased(drag: CdkDrag<BoardLaneItem>) {
    if (this.cancelledCardDrag === drag) return;
    const pointer = this.lastDragPointer;
    const target = this.dragCoordinator.dropBarTargetAt(pointer);
    if (!target || !pointer) return;
    this.cancelledCardDrag = drag;
    restoreDragToOrigin(drag, pointer);
    const item = drag.data;
    if (target.kind === "lane" && item?.kind === "card" && target.id !== this.list().id) {
      this.pendingDropBarMove = { card: item.card, toListId: target.id };
      dismissDragPreview();
    }
  }

  onDragEnded() {
    vibrateCardDragEnd();
    this.cleanupDragCancel?.();
    this.cleanupDragCancel = undefined;
    this.activeCardDrag = null;
    this.lastDragPointer = null;
    this.clearHoveredDragList();
    this.cardDragging.set(false);
    this.anyCardDragging = false;
    this.stopEdgeScrollLoop();
    this.dragCoordinator.end();
    this.draggingOut.set(false);
    this.receiving.set(false);
  }

  onDragMoved(event: CdkDragMove<BoardLaneItem>) {
    this.dragCoordinator.move(event.pointerPosition);
    this.dispatchTargetedListDragMove(event.pointerPosition);
    // After the dispatch: leaving this list clears the pointer, and the move that leaves it for the
    // phone drop bar can be the last one before the release that needs it.
    this.lastDragPointer = event.pointerPosition;
  }

  private dispatchTargetedListDragMove(pointer: { x: number; y: number }) {
    const targetList = this.targetListForPointer(pointer);
    this.dragCoordinator.target(targetList?.dataset["listId"] ?? null);
    if (targetList !== this.hoveredDragListEl) {
      this.clearHoveredDragList();
      this.hoveredDragListEl = targetList;
    }
    targetList?.dispatchEvent(new CustomEvent<{ x: number; y: number }>(APP_DOM_EVENTS.CARD_DRAG_OVER_LIST, {
      detail: pointer,
    }));
  }

  private clearHoveredDragList() {
    this.hoveredDragListEl?.dispatchEvent(new CustomEvent(APP_DOM_EVENTS.CARD_DRAG_LEAVE_LIST));
    this.hoveredDragListEl = null;
  }

  private targetListForPointer(pointer: { x: number; y: number }): HTMLElement | null {
    // More than one board canvas can be mounted on consolidated pages. Restrict hit testing to
    // this list's nearest canvas so a drag never targets a list in another workspace section.
    const lane = this.hostEl.nativeElement.closest<HTMLElement>(".lists");
    const scrollLeft = lane?.scrollLeft ?? 0;
    if (!this.dragListTargetCache || this.dragListTargetCache.scrollLeft !== scrollLeft) {
      // Avoid elementFromPoint() on every drag move. On large boards that hit-test was the largest
      // remaining native JS sample; list columns only need refreshing when horizontal scroll moves.
      const laneBottom = lane?.getBoundingClientRect().bottom ?? window.innerHeight;
      this.dragListTargetCache = {
        scrollLeft,
        rects: Array.from(lane?.querySelectorAll<HTMLElement>("k-list") ?? []).map((element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: Math.max(rect.bottom, laneBottom), element };
        }),
      };
    }
    return this.dragListTargetCache.rects.find((rect) =>
      pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom
    )?.element ?? null;
  }

  onDropListEntered() {
    this.receiving.set(true);
    this.draggingOut.set(false);
  }

  private startEdgeScrollLoop() {
    if (this.edgeScrollFrame !== null) return;

    const tick = () => {
      this.edgeScrollFrame = window.requestAnimationFrame(tick);
      const pointer = this.lastDragPointer;
      const el = this.cardsEl()?.nativeElement;
      if (!pointer || !el) return;
      // Over the phone drop bar the finger is choosing a list, not scrolling this one to its top.
      if (this.dragCoordinator.isOverDropBar(pointer)) return;
      const rect = el.getBoundingClientRect();
      if (pointer.x < rect.left || pointer.x > rect.right) return;
      const yStep = cardDragEdgeScrollStep(pointer.y - rect.top, rect.height);
      if (yStep === 0) return;
      // Keep the common case cheap: a drag over the visible top of a large list should not mount
      // dozens of extra cards. Only grow the rendered slice when the pointer is actually trying
      // to edge-scroll through hidden rows.
      if (yStep > 0 && this.hiddenCardCount() > 0 && this.shouldGrowCards(el)) this.growRenderedCards();
      el.scrollTop += yStep * LIST_DRAG_EDGE_SCROLL_MULTIPLIER;
    };

    this.edgeScrollFrame = window.requestAnimationFrame(tick);
  }

  private stopEdgeScrollLoop() {
    if (this.edgeScrollFrame !== null) {
      window.cancelAnimationFrame(this.edgeScrollFrame);
      this.edgeScrollFrame = null;
    }
  }

  private listenForDragCancel(): () => void {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !this.activeCardDrag) return;
      event.preventDefault();
      event.stopPropagation();
      this.cancelActiveDrag();
    };
    document.addEventListener("keydown", onKeyDown, { capture: true });
    return () => document.removeEventListener("keydown", onKeyDown, { capture: true });
  }

  /** Escape, or the phone drop bar's Cancel: the card goes back where it was and nothing is sent. */
  private cancelActiveDrag() {
    const drag = this.activeCardDrag;
    if (!drag || this.cancelledCardDrag === drag) return;
    this.cancelledCardDrag = drag;
    this.pendingDropBarMove = null;
    cancelDragInFlight(drag, this.lastDragPointer ?? { x: 0, y: 0 });
  }

  /** The anchor that would drop the card back into its current slot (see `dragOrigin`). */
  private originAnchorFor(item: BoardLaneItem): Pick<CardDropPayload, "beforeItem" | "afterItem"> {
    const items = this.baseDisplayedItems();
    const key = laneItemKey(item);
    const index = items.findIndex((candidate) => laneItemKey(candidate) === key);
    const next = index >= 0 ? items[index + 1] : undefined;
    const previous = index > 0 ? items[index - 1] : undefined;
    return next ? { beforeItem: laneItemAnchor(next) } : previous ? { afterItem: laneItemAnchor(previous) } : { afterItem: null };
  }

  /**
   * A card released on a list's pill in the phone drop bar. It goes to the top of that list: the
   * person cannot see the list while dropping, and the top is where they will look for it when
   * they get there; the bottom would bury it under everything already waiting. Sent through
   * `cardDropped`, so the page's optimistic move, realtime and selection handling apply as for any
   * drop. The destination may not be mounted yet (the board mounts columns progressively), in
   * which case its items come from the board state.
   */
  private moveFromDropBar(card: AnyCard, toListId: string) {
    const selected = this.bulkSelectedCardIds();
    const moving = selected.has(card.id) && selected.size > 1 ? selected : new Set([card.id]);
    const destination = this.laneNav?.itemsFor(toListId) ?? this.state.itemsForList(toListId);
    const first = destination.find((item) => item.kind !== "card" || !moving.has(item.card.id));
    this.cardMotion.land(moving);
    this.cardDropped.emit({ cardId: card.id, toListId, ...(first ? { beforeItem: laneItemAnchor(first) } : { afterItem: null }) });

    // The page already confirms a multi-card move. A single card leaves the screen for a list the
    // person may not be looking at, so say where it went and offer the way back.
    if (moving.size > 1) return;
    const origin = this.dragOrigin;
    const fromListId = this.list().id;
    const listName = this.allLists().find((list) => list.id === toListId)?.name ?? "";
    this.toasts.undoable({
      message: $localize`:Toast after a card is dropped on a list name in the phone drop bar:Moved to ${listName}:list:.`,
      icon: "arrows-transfer-down",
      undo: () => {
        if (this.destroyed || !origin) return;
        this.cardDropped.emit({ cardId: card.id, toListId: fromListId, ...origin });
      },
    });
  }

  onDrop(event: CdkDragDrop<BoardLaneItem[]>) {
    if (event.item === this.cancelledCardDrag) {
      this.cancelledCardDrag = null;
      const pending = this.pendingDropBarMove;
      this.pendingDropBarMove = null;
      if (pending) this.moveFromDropBar(pending.card, pending.toListId);
      return;
    }

    this.receiving.set(false);
    const item = event.item.data as BoardLaneItem | undefined;
    const fallbackItem = event.previousContainer.data[event.previousIndex];
    const droppedItem = item ?? fallbackItem;
    if (!droppedItem) return;
    if (droppedItem.kind === "card" && !this.canDragCard(droppedItem.card.id)) return;
    const itemKey = laneItemKey(droppedItem);
    const targetItems = event.container.data;
    const targetListId = this.list().id;

    // The page owns the horizontal scroller. Preserve the actual receiving column so mobile can
    // settle onto it after drag cleanup re-enables scroll snapping.
    document.dispatchEvent(new CustomEvent<string>(APP_DOM_EVENTS.CARD_DROP_TARGET, { detail: targetListId }));

    // Selected cards can originate in any lane. Find an anchor outside the selection;
    // the page writes each move in sequence, so another moving card cannot be an anchor.
    if (droppedItem.kind === "card" && this.bulkSelectedCardIds().has(droppedItem.card.id)
      && this.bulkSelectedCardIds().size > 1) {
      const order = committedItemOrderForDrop(targetItems, droppedItem, event.currentIndex);
      const index = order.findIndex((candidate) => laneItemKey(candidate) === itemKey);
      const stationary = (candidate: BoardLaneItem) =>
        candidate.kind !== "card" || !this.bulkSelectedCardIds().has(candidate.card.id);
      const following = order.slice(index + 1).find(stationary);
      const preceding = order.slice(0, index).filter(stationary).at(-1);
      this.cardMotion.land(this.bulkSelectedCardIds());
      this.cardDropped.emit({
        cardId: droppedItem.card.id, toListId: targetListId,
        ...(following ? { beforeItem: laneItemAnchor(following) }
          : preceding ? { afterItem: laneItemAnchor(preceding) } : { beforeItem: null }),
      });
      return;
    }

    const committedTargetItems = committedItemOrderForDrop(targetItems, droppedItem, event.currentIndex);
    if (event.previousContainer === event.container && sameItemOrder(targetItems, committedTargetItems)) return;
    suppressDropCommitTransitions(
      event.previousContainer.element?.nativeElement,
      event.container.element?.nativeElement,
    );
    const committedCardCount = committedTargetItems.reduce((count, item) => count + (item.kind === "card" ? 1 : 0), 0);
    // Cross-list drops can add one card just beyond the old cap. Grow only enough to keep the
    // newly committed visible slice mounted after parent state replaces the temporary order.
    this.renderCap.update((cap) => Math.max(cap, committedCardCount));
    this.commitDropOrder(committedTargetItems, itemKey);
    if (event.previousContainer !== event.container) {
      document.dispatchEvent(new CustomEvent(APP_DOM_EVENTS.CARD_DROP_SOURCE_COMMITTED, {
        detail: {
          listId: String(event.previousContainer.id).replace(/^dl-/, ""),
          cardId: droppedItem.kind === "card" ? droppedItem.card.id : undefined,
        },
      }));
    }

    const droppedIndex = committedTargetItems.findIndex((targetItem) => laneItemKey(targetItem) === itemKey);
    const beforeItem = droppedIndex >= 0 ? committedTargetItems[droppedIndex + 1] ?? null : null;
    const afterItem = beforeItem === null ? committedTargetItems[droppedIndex - 1] ?? null : undefined;
    const anchorPayload = beforeItem !== null
      ? { beforeItem: beforeItem ? laneItemAnchor(beforeItem) : null }
      : { afterItem: afterItem ? laneItemAnchor(afterItem) : null };

    if (droppedItem.kind === "card") {
      this.cardMotion.land([droppedItem.card.id]);
      this.cardDropped.emit({ cardId: droppedItem.card.id, toListId: targetListId, ...anchorPayload });
    } else {
      this.separatorDropped.emit({ separatorId: droppedItem.separator.id, toListId: targetListId, ...anchorPayload });
    }
  }

  private commitDropOrder(items: BoardLaneItem[], droppedItemKey: string | null = null) {
    this.committedDropItems.set(items);
    this.committedDropItemKey.set(droppedItemKey);
    if (this.clearCommittedDropTimeout !== null) window.clearTimeout(this.clearCommittedDropTimeout);
    // The parent pages may be waiting on real or artificial latency before their optimistic
    // move runs. Keep the final CDK placeholder order painted until parent state catches up.
    this.clearCommittedDropTimeout = window.setTimeout(() => this.clearCommittedDropOrder(), COMMITTED_DROP_FALLBACK_MS);
  }

  private clearCommittedDropOrder() {
    if (this.clearCommittedDropTimeout !== null) {
      window.clearTimeout(this.clearCommittedDropTimeout);
      this.clearCommittedDropTimeout = null;
    }
    this.committedDropItems.set(null);
    this.committedDropItemKey.set(null);
  }
}
