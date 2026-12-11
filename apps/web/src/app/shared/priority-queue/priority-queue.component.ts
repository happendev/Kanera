import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal } from "@angular/core";
import { CdkDrag, type CdkDragDrop, type CdkDragMove, CdkDropList } from "@angular/cdk/drag-drop";
import { NgTemplateOutlet } from "@angular/common";
import type { WorkCatalog, WorkPrioritiesResponse, WorkPriorityItem } from "@kanera/shared/dto";
import { expandCardSummary, type WireCardSummary } from "@kanera/shared/events";
import type { BoardLaneItem } from "../../features/board/board-state";
import { CardActionsMenuPopover } from "../../features/board/card-actions-menu.popover";
import { CardDragCoordinator } from "../../features/board/card-drag-coordinator.service";
import { CardLabelsComponent, type CardLabelPresentation } from "../../features/board/card-labels.component";
import { suppressDropCommitTransitions } from "../../features/board/drop-commit-transition";
import { DatePickerPopover } from "../../features/board/date-picker.popover";
import { formatDueDate, isDueSoon, isOverdue, type DueDateSlotSelection } from "../../features/board/due-date.util";
import { isInProgressRunning } from "../../features/board/time-in-progress.util";
import { AnchoredPickerPopover } from "../anchored-picker.popover";
import { BoardIconComponent } from "../board-icon.component";
import { CardKeyDisplayService } from "../card-key-display.service";
import type { PickerGroup } from "../picker-list.component";
import { priorityRankHeat } from "../priority-rank";
import { TooltipDirective } from "../tooltip.directive";
import { icu } from "../../core/i18n/icu";
import { priorityAddGroups, type PriorityAddableCard } from "./priority-add-cards";
import { priorityAnchorAt, type PriorityAnchor } from "./priority-queue-math";
import { dueWords, type DueWords } from "./due-words";

export type { PriorityAnchor, PriorityAddableCard };
export type PriorityReorder = PriorityAnchor & { priorityId: string };
/** New due dates for queued cards, from the now card's Move date or the overdue banner's Reschedule. */
export type PriorityDatesMoved = {
  cards: { id: string; boardId: string }[];
  /** Empty clears the date. */
  dueDateLocalDate: string;
  dueDateSlot: DueDateSlotSelection;
};

/** A queue entry with everything a dense row renders, resolved once per queue change. */
type QueueRow = {
  entry: WorkPriorityItem;
  card: WireCardSummary | null;
  boardName: string;
  /** Raw icon name and colour token, for `k-board-icon`. */
  boardIcon: string;
  boardColor: string | null;
  listName: string;
  /**
   * The list's own icon and colour, resolved the same way the board's are. A queued card's list *is*
   * its state, so the row states it in the list's own colour rather than as the grey tail of a
   * board·list trail — the same treatment the notifications drawer's breadcrumb gives it.
   */
  listIconClass: string;
  listColor: string | null;
  /**
   * Resolved server-side into `context`, never looked up client-side: Home never loads a work
   * catalog, and a guest board from another organisation is in the queue but absent from the
   * viewer's catalog. Empty on an optimistic row until the server's response lands.
   */
  labels: CardLabelPresentation[];
  /**
   * Every entry this row stands for. One for a card row; for a locked row, the whole run of
   * consecutive redacted entries it collapses, so three cards a manager cannot see read as one
   * muted line rather than three identical placeholders. `entry` is the run's first.
   */
  entries: WorkPriorityItem[];
};

/** One open right-click menu. `token` identifies the *opening*, not the card — see `actionsMenu`. */
type QueueActionsMenu = {
  token: number;
  card: WireCardSummary;
  point: { x: number; y: number };
};

/**
 * One ordered priority queue, rendered as dense rows — the single implementation behind every
 * surface that shows "Up next": the shell drawer, the My Cards dock, and Home's top-of-queue block.
 *
 * Rows are dense two-liners rather than full card tiles because the one thing these surfaces exist
 * to communicate is the *order*, and a column of tiles lets barely five ranks into the viewport.
 * The card itself is one click away, and its rank pill on the tile already carries the tile-level
 * context.
 *
 * Deliberately chrome-free: no header, no title, no close button. Each host owns its own frame
 * (a drawer, a docked panel, a section on Home), and only the rows, their gestures and the add
 * affordance are shared. That is what lets two hosts be mounted at once without one's chrome
 * bleeding into the other's.
 */
@Component({
  selector: "k-priority-queue",
  standalone: true,
  imports: [AnchoredPickerPopover, BoardIconComponent, CardActionsMenuPopover, CardLabelsComponent, CdkDrag, CdkDropList, DatePickerPopover, NgTemplateOutlet, TooltipDirective],
  templateUrl: "./priority-queue.component.html",
  styleUrl: "./priority-queue.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Compact hosts (Home's section) are laid out by the page, not by a scroller, so the host must
  // size to its content and must not clip the hover toolbar's lift.
  host: { "[class.is-compact-host]": "compact()" },
})
export class PriorityQueueComponent {
  private readonly cardDrag = inject(CardDragCoordinator);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;

  readonly priorities = input<WorkPrioritiesResponse | null>(null);
  /** For board/list names on optimistic rows, whose server-resolved `context` has not arrived. */
  readonly catalog = input<WorkCatalog | null>(null);
  readonly boardSummariesById = input<Map<string, { id: string; name: string; icon: string | null; iconColor: string | null }>>(new Map());
  /** False while the host is not interaction-ready, or when the viewer may not curate this queue. */
  readonly canDrag = input(false);
  readonly maxEntries = input(50);
  readonly selectedCardId = input<string | null>(null);
  /**
   * Cards the "Add card" picker offers — already filtered by the host to what the server would
   * accept. This picker is the always-visible way in; the tiles' hover "+" is a shortcut, and on
   * touch screens (no hover) this button is the primary affordance.
   */
  readonly addableCards = input<PriorityAddableCard[]>([]);
  /**
   * Cards whose board role lets this viewer act on them — gates the right-click actions menu the
   * same way the table view's canEdit does, so the menu never offers writes the server will refuse.
   *
   * `null` means the host has no role information to gate with, which is the honest answer for the
   * shell drawer and Home: their queue response carries no board role (see WorkPrioritiesResponse),
   * and only Global Work happens to hold a boards list it can derive one from. Those hosts show the
   * menu on every visible row, on the same terms as the quick-complete button they already offer
   * unconditionally. An empty set is therefore *not* the default — that would mean "roles are known,
   * and none of these are editable", which is what silently cost the drawer and Home their menu.
   */
  readonly editableCardIds = input<ReadonlySet<string> | null>(null);

  /**
   * The CDK drop-list id. Unique per mounted surface, because the drawer can be open over the My
   * Cards dock and CDK resolves connected lists by id — two surfaces sharing one id would let a
   * drag begun in either land in whichever the DOM happened to register first.
   */
  readonly dropListId = input("up-next-drop");
  /**
   * The lane name this surface registers its drags under. A stable id is what lets a state's
   * realtime handling hold a refresh until the gesture ends (see `whenCardDragIdle()`), so the
   * actor's own echo never reorders the queue under the pointer.
   */
  readonly dragLaneId = input("up-next-panel");
  /**
   * Whether board tiles dragged in from a lane may land here. Only the Global Work dock sits beside
   * a board whose lanes name it in `cdkDropListConnectedTo`; the drawer and Home are not drop
   * targets for anything but their own rows.
   */
  readonly acceptExternalCardDrops = input(false);
  /**
   * Render only the first N rows. Anchors are still computed over the full queue, so a truncated
   * surface (Home shows five) produces exactly the same drops as the full list would.
   */
  readonly visibleLimit = input<number | null>(null);
  readonly showAdd = input(true);
  readonly showDragHint = input(true);
  /** Empty-state suppression for hosts that render their own richer one (the drawer). */
  readonly showEmptyState = input(true);
  /** Replaces the curator's empty-state hint where the host offers a different way to add. */
  readonly emptyHint = input<string | null>(null);
  /** Tighter rows for embedded surfaces like Home's section, which is not a scroller. */
  readonly compact = input(false);
  /** Adds a one-click "mark complete" to each row — the drawer's and Home's quick action. */
  readonly allowQuickComplete = input(false);
  readonly readOnly = input(false);
  /**
   * Ctrl/⌘-click and Shift-click select several rows, which then drag, move to top and drag out as
   * one. Opt-in because a host must handle `reorderedMany`; the gestures mirror board tiles.
   */
  readonly multiSelect = input(false);
  /**
   * Optional shared wall-clock reading for a host that renders an aggregate of these row states.
   * Null preserves the ordinary render-time behavior used by standalone queue surfaces.
   */
  readonly dueReferenceTime = input<number | null>(null);
  /**
   * "rows" is the dense list every queue surface used to share. "focus" gives the head of the queue
   * a card of its own (larger title, lateness and time in status in words, its verbs as labelled
   * buttons) and turns the rest into a compact list with visible grips: when every rank looks the
   * same, #1 reads no differently from #5, and saying which card is *now* is this surface's job.
   * Home's compact block keeps the dense rows.
   */
  readonly layout = input<"rows" | "focus">("rows");
  /**
   * Offer Move date on the now card and Reschedule on the overdue banner. The host performs the
   * write (`datesMoved`); only a host that can write due dates turns it on.
   */
  readonly canMoveDates = input(false);

  // Drives the rank pill's --rank-heat: the top of the queue wears a deeper accent tint.
  protected readonly rankHeat = priorityRankHeat;

  readonly reordered = output<PriorityReorder>();
  /**
   * A multi-row move (a dragged selection, or "Move to top" on a selected row), as single-row moves
   * in the order they must run. Each step after the first anchors on the step before it, so the host
   * must await each one before sending the next: the server places a row relative to its anchor's
   * position at write time, and a step that overtook its predecessor would land beside the old spot.
   */
  readonly reorderedMany = output<PriorityReorder[]>();
  readonly removed = output<{ priorityId: string }>();
  /**
   * A new card for the queue, with the anchor for where it was dropped (append when picked).
   * `dropped` marks a drag from outside, which a host may widen to the board's whole selection.
   */
  readonly added = output<PriorityAnchor & { cardId: string; dropped?: boolean }>();
  readonly cardOpened = output<{ cardId: string; boardId: string; event: MouseEvent }>();
  readonly completed = output<{ cardId: string; completed: boolean }>();
  readonly datesMoved = output<PriorityDatesMoved>();

  /**
   * Which of the two Add card affordances the picker is anchored to: a host-rendered "+" (via
   * `openAdd("head")`) or the inline button under the last row. One value rather than two booleans
   * so both can never be open at once.
   */
  readonly addOpenAt = signal<"head" | "list" | null>(null);

  private readonly addableCardIds = computed(() => new Set(this.addableCards().map((card) => card.id)));

  /**
   * Gate for board tiles dragged over this surface. Only a card the server would accept may enter;
   * everything else bounces back to its lane instead of landing and then erroring. Arrow property
   * because CDK calls the predicate unbound.
   */
  readonly canEnterFromBoard = (drag: CdkDrag<unknown>): boolean => {
    if (!this.acceptExternalCardDrops()) return false;
    const data = drag.data as BoardLaneItem | undefined;
    return data?.kind === "card"
      && this.canReorder()
      && !this.atCapacity()
      && this.addableCardIds().has(data.card.id);
  };

  readonly items = computed<WorkPriorityItem[]>(() => this.priorities()?.items ?? []);
  readonly totalCount = computed(() => this.priorities()?.totalCount ?? 0);
  readonly hiddenCount = computed(() => this.priorities()?.hiddenCount ?? 0);
  readonly atCapacity = computed(() => this.totalCount() >= this.maxEntries());
  readonly canReorder = computed(() => this.canDrag() && (this.priorities()?.canReorder ?? false));

  private readonly reorderableWorkspaceIds = computed(
    () => new Set(this.priorities()?.reorderableWorkspaceIds ?? []),
  );
  private readonly listsById = computed(
    () => new Map((this.catalog()?.lists ?? []).map((list) => [list.id, list])),
  );

  /**
   * Server-resolved `context` wins because it covers boards the catalog cannot see (a guest board
   * from another organisation is in the queue but not necessarily in this viewer's work catalog).
   * The catalog and board summaries only backfill optimistic rows, whose context is still null.
   */
  private readonly allRows = computed<Omit<QueueRow, "entries">[]>(() =>
    this.items().map((entry) => {
      const card = entry.card ? expandCardSummary(entry.card) : null;
      const board = card ? this.boardSummariesById().get(card.boardId) ?? null : null;
      const list = card ? this.listsById().get(card.listId) ?? null : null;
      const icon = entry.context?.boardIcon ?? board?.icon ?? "layout-kanban";
      const iconColor = entry.context?.boardIconColor ?? board?.iconColor ?? null;
      // "list" is the fallback every other list affordance uses (the board picker, the bulk actions
      // menu), so an unstyled list looks the same wherever it is named.
      const listIcon = entry.context?.listIcon ?? list?.icon ?? "list";
      const listColor = entry.context?.listColor ?? list?.color ?? null;
      return {
        entry,
        card,
        boardName: entry.context?.boardName ?? board?.name ?? "",
        boardIcon: icon,
        boardColor: iconColor,
        listName: entry.context?.listName ?? list?.name ?? "",
        listIconClass: `ti ti-${listIcon}`,
        listColor: listColor ? `var(--color-${listColor})` : null,
        labels: entry.context?.labels ?? [],
      };
    }),
  );

  /** `allRows` with each run of consecutive locked entries folded into the run's first row. */
  private readonly collapsedRows = computed<QueueRow[]>(() => {
    const rows: QueueRow[] = [];
    for (const row of this.allRows()) {
      const previous = rows.at(-1);
      if (!row.card && previous && !previous.card) {
        previous.entries.push(row.entry);
        continue;
      }
      rows.push({ ...row, entries: [row.entry] });
    }
    return rows;
  });

  /**
   * A prefix slice, never a filtered subset, so every rendered row maps back to a contiguous run of
   * `items()`. Gestures convert rendered slots back to queue indices through `queueIndexAt`, which
   * is what keeps a drop on a truncated or collapsed surface resolving against the right neighbours.
   */
  readonly rows = computed<QueueRow[]>(() => {
    const limit = this.visibleLimit();
    return limit === null ? this.collapsedRows() : this.collapsedRows().slice(0, limit);
  });

  /** How many ranked cards a truncated surface is not showing. */
  protected readonly markCompleteLabel = $localize`:Button that marks the card complete:Mark complete`;
  protected readonly markIncompleteLabel = $localize`:Button that marks the card not complete:Mark incomplete`;
  protected readonly allAddedTooltip = $localize`:Tooltip on a disabled add button; Up next is the personal priority queue:Every card you can add is already in Up next`;
  protected readonly addCardTooltip = $localize`:Tooltip; Up next is the personal priority queue:Add a card to Up next`;

  readonly focus = computed(() => this.layout() === "focus" && !this.compact());

  private referenceNow(): Date {
    const reference = this.dueReferenceTime();
    return reference === null ? new Date() : new Date(reference);
  }

  dueWordsFor(card: WireCardSummary): DueWords | null {
    return dueWords(card, this.referenceNow());
  }

  /**
   * "In Progress for 10 days" on the now card: how long it has sat in its In progress list, in
   * words. Only while that clock runs; the client is never told when a card entered any other list,
   * so for those the list chip stands alone rather than guessing. `long` past two days, which is
   * when the line turns from a fact into a question.
   */
  timeInStatus(card: WireCardSummary): { text: string; long: boolean } | null {
    if (!isInProgressRunning(card) || !card.inProgressSince) return null;
    const ms = Math.max(0, this.referenceNow().getTime() - new Date(card.inProgressSince).getTime());
    const hours = Math.floor(ms / 3_600_000);
    const span = hours >= 48
      ? icu($localize`:Time a card has spent in progress, in words:{count, plural, one {# day} other {# days}}`, { count: Math.floor(hours / 24) })
      : hours >= 1
        ? icu($localize`:Tracked time in words:{count, plural, one {# hour} other {# hours}}`, { count: hours })
        : icu($localize`:Tracked time in words:{count, plural, one {# minute} other {# minutes}}`, { count: Math.floor(ms / 60_000) });
    return { text: $localize`:Up next focus card, how long the card has sat in its In progress list, e.g. In Progress for 10 days:In progress for ${span}:span:`, long: hours >= 48 };
  }

  /** Open, visible cards past their due instant, by the same predicate as every row's due words. */
  readonly overdueCards = computed(() => {
    const now = this.referenceNow();
    return this.items().flatMap((item) => {
      const card = item.card;
      if (!card || card.completedAt || card.archivedAt) return [];
      return isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, now) ? [{ id: card.id, boardId: card.boardId }] : [];
    });
  });
  private readonly openCount = computed(() => this.items().filter((item) => item.card && !item.card.completedAt && !item.card.archivedAt).length);

  /**
   * When most of the queue is late, rescheduling card by card is the wrong tool. At least two, and at
   * least half of what is open: one late card is the now card's own Move date.
   */
  readonly showOverdueBanner = computed(() => {
    const late = this.overdueCards().length;
    return this.focus() && this.canMoveDates() && !this.readOnly() && late >= 2 && late * 2 >= this.openCount();
  });
  readonly overdueBannerText = computed(() => icu(
    $localize`:Up next banner when most queued cards are overdue:{overdue, plural, other {# of {total} queued cards are overdue.}}`,
    { overdue: this.overdueCards().length, total: this.openCount() },
  ));

  /** Which date picker is open: the now card's Move date, or the banner's Reschedule. */
  readonly datePickerFor = signal<"now" | "overdue" | null>(null);

  toggleDatePicker(at: "now" | "overdue"): void {
    this.datePickerFor.update((current) => current === at ? null : at);
  }

  onDatePicked(cards: readonly { id: string; boardId: string }[], picked: { value: string; slot: DueDateSlotSelection }): void {
    this.datePickerFor.set(null);
    if (!cards.length) return;
    this.datesMoved.emit({ cards: cards.map(({ id, boardId }) => ({ id, boardId })), dueDateLocalDate: picked.value, dueDateSlot: picked.slot });
  }

  readonly hiddenByLimit = computed(() =>
    Math.max(0, this.totalCount() - this.rows().reduce((count, row) => count + row.entries.length, 0))
  );

  readonly addGroups = computed<PickerGroup[]>(() =>
    priorityAddGroups(this.addableCards(), { showCardKeys: this.showCardKeys() })
  );

  constructor() {
    effect(() => {
      if (!this.readOnly()) return;
      this.closeActionsMenu();
      this.addOpenAt.set(null);
      this.datePickerFor.set(null);
      this.clearSelection();
    });
  }

  toggleAdd(at: "head" | "list" = "list"): void {
    this.addOpenAt.update((current) => (current === at ? null : at));
  }

  onAddPicked(cardId: string): void {
    this.addOpenAt.set(null);
    this.added.emit({ cardId, beforeId: null });
  }

  isDraggable(entry: WorkPriorityItem): boolean {
    // A redacted entry is a locked placeholder: allowing the drag would send an anchor the server
    // rejects, and the viewer has no rights over that card's workspace anyway.
    return this.canReorder() && entry.card !== null && this.reorderableWorkspaceIds().has(entry.card.workspaceId);
  }

  dueText(card: WireCardSummary): string | null {
    if (!card.dueDateLocalDate) return null;
    return formatDueDate(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  /**
   * Completed and archived cards carry no due pressure, the same guard `k-card` applies. Without it a
   * card quick-completed from a row kept an angry red overdue chip for the moment before the server
   * dropped it out of the queue — and the drawer's due-pressure summary, which counts with exactly
   * these two predicates, would disagree with the chips beneath it.
   */
  dueOverdue(card: WireCardSummary): boolean {
    if (card.completedAt || card.archivedAt) return false;
    const reference = this.dueReferenceTime();
    return isOverdue(
      card.dueDateLocalDate,
      card.dueDateSlot,
      card.dueDateTimezone,
      reference === null ? new Date() : new Date(reference),
    );
  }

  dueSoon(card: WireCardSummary): boolean {
    if (card.completedAt || card.archivedAt) return false;
    const reference = this.dueReferenceTime();
    return isDueSoon(
      card.dueDateLocalDate,
      card.dueDateSlot,
      card.dueDateTimezone,
      reference === null ? new Date() : new Date(reference),
    );
  }

  /**
   * Bound to both `click` and `auxclick` so middle-click keeps its new-tab meaning, as on every
   * other card surface. Button 2 is filtered here rather than by the host: `auxclick` fires for the
   * right button too, and the row's own context menu already owns that gesture.
   */
  onCardOpened(card: WireCardSummary, event: MouseEvent): void {
    if (event.button === 2) return;
    this.cardOpened.emit({ cardId: card.id, boardId: card.boardId, event });
  }

  /**
   * The open right-click menu, as a 0-or-1 list so the template can key it by `token`.
   *
   * A plain nullable signal is what this was, and it could only ever open once: the panel stack
   * dismisses the previous menu from a capture-phase `contextmenu` listener, which runs *before* the
   * row handler that opens the next one, so the close and the re-open land in the same tick and
   * `@if` never observes the gap. The component instance then survives with its stack layer already
   * unregistered and its `is-positioned` class stripped — mounted, `visibility: hidden`, anchored
   * wherever it was last placed. See the template for the keyed rebuild.
   */
  readonly actionsMenu = signal<QueueActionsMenu[]>([]);
  private actionsToken = 0;

  onRowContextMenu(row: QueueRow, event: MouseEvent): void {
    // Redacted rows have nothing to act on. A host that knows its viewer's board roles narrows
    // further and keeps the browser's own menu on rows whose every action the server would refuse;
    // one that has no roles to narrow with passes null. That is not laxness — the queue response
    // carries no role at all, so the drawer and Home have nothing to filter by, and they already
    // offer quick complete on every row on exactly the same terms: attempt it, and surface the
    // server's refusal.
    const editable = this.editableCardIds();
    if (this.readOnly() || !row.card || (editable && !editable.has(row.card.id))) return;
    event.preventDefault();
    event.stopPropagation();
    this.actionsToken += 1;
    this.actionsMenu.set([{
      token: this.actionsToken,
      card: row.card,
      point: { x: event.clientX, y: event.clientY },
    }]);
  }

  closeActionsMenu(): void {
    this.actionsMenu.set([]);
  }

  /* ── Multi-select ────────────────────────────────────────────────────────────
   *
   * Priority-entry ids, not card ids: an entry is what a move names. Stale ids (a row that left the
   * queue) stay in the set harmlessly; everything reads `selection()`, which keeps only rows that are
   * still here and still draggable, in queue order.
   */
  private readonly selectedIds = signal<ReadonlySet<string>>(new Set());
  private selectionAnchorId: string | null = null;

  readonly selection = computed<WorkPriorityItem[]>(() => {
    const ids = this.selectedIds();
    if (ids.size === 0) return [];
    return this.items().filter((item) => ids.has(item.id) && this.isDraggable(item));
  });
  private readonly selectionIds = computed(() => new Set(this.selection().map((item) => item.id)));

  /** Copied onto the CDK preview clone, which is taken from the row at drag start. */
  readonly multiDragLabel = computed(() =>
    icu($localize`:Shown on the drag preview while dragging several selected Up next cards:{count, plural, one {# card} other {# cards}}`, { count: this.selection().length }),
  );

  isMultiSelected(entry: WorkPriorityItem): boolean {
    return this.selectionIds().has(entry.id);
  }

  clearSelection(): void {
    if (this.selectedIds().size === 0) return;
    this.selectedIds.set(new Set());
    this.selectionAnchorId = null;
  }

  /** The row's title click: a modifier selects, a plain click opens the card and drops any selection. */
  onRowMainClick(row: QueueRow, card: WireCardSummary, event: MouseEvent): void {
    const modified = event.metaKey || event.ctrlKey || event.shiftKey;
    if (modified && this.multiSelect() && event.button === 0 && this.isDraggable(row.entry)) {
      event.preventDefault();
      event.stopPropagation();
      this.selectRow(row.entry, event.shiftKey, event.metaKey || event.ctrlKey);
      return;
    }
    this.clearSelection();
    this.onCardOpened(card, event);
  }

  /** Same toggle and range rules as board tiles (see the board page's bulk selection). */
  private selectRow(entry: WorkPriorityItem, range: boolean, additive: boolean): void {
    const current = this.selectedIds();
    const anchorIndex = this.selectionAnchorId ? this.items().findIndex((item) => item.id === this.selectionAnchorId) : -1;
    if (range && anchorIndex >= 0) {
      const to = this.items().findIndex((item) => item.id === entry.id);
      const [start, end] = anchorIndex < to ? [anchorIndex, to] : [to, anchorIndex];
      const next = new Set(additive ? current : []);
      for (const item of this.items().slice(start, end + 1)) {
        if (this.isDraggable(item)) next.add(item.id);
      }
      // The anchor stays put, so repeated Shift-clicks grow and shrink one range.
      this.selectedIds.set(next);
      return;
    }
    const next = new Set(current);
    if (next.has(entry.id)) next.delete(entry.id);
    else next.add(entry.id);
    this.selectedIds.set(next);
    this.selectionAnchorId = entry.id;
  }

  /** The rows a gesture on `entry` acts on: the whole selection when `entry` is part of one. */
  private gestureGroup(entry: WorkPriorityItem): WorkPriorityItem[] {
    const selection = this.selection();
    return selection.length > 1 && selection.some((item) => item.id === entry.id) ? selection : [entry];
  }

  /** Lands `group` contiguously, in queue order, with its first row at `anchor`. */
  private emitGroupMove(group: WorkPriorityItem[], anchor: PriorityAnchor): void {
    const [first, ...others] = group;
    if (!first) return;
    if (others.length === 0) {
      this.reordered.emit({ priorityId: first.id, ...anchor });
      return;
    }
    let previous = first.id;
    const steps: PriorityReorder[] = [{ priorityId: first.id, ...anchor }];
    for (const item of others) {
      steps.push({ priorityId: item.id, afterId: previous });
      previous = item.id;
    }
    this.reorderedMany.emit(steps);
  }

  /** True when the row (or its selection) already heads the queue, in order. */
  isAtTop(entry: WorkPriorityItem): boolean {
    const group = this.gestureGroup(entry);
    return group.every((item, index) => this.items()[index]?.id === item.id);
  }

  moveToTop(entry: WorkPriorityItem): void {
    if (this.isAtTop(entry)) return;
    this.emitGroupMove(this.gestureGroup(entry), { afterId: null });
  }

  /** True while a row that is part of a multi-row selection is being dragged. */
  readonly groupDragging = signal(false);

  onDragStarted(entry: WorkPriorityItem): void {
    this.cardDrag.start(this.dragLaneId());
    this.groupDragging.set(this.gestureGroup(entry).length > 1);
  }

  onDragEnded(): void {
    this.groupDragging.set(false);
    this.cardDrag.end();
  }

  /**
   * Mirrors "is the pointer outside the rows scroller" onto the CDK preview clone as a class, so
   * the preview can dim into its "release removes" reading. Tracked against the same drop-list
   * element CDK measures for `isPointerOverContainer`, so the cue and the outcome always agree.
   * Queried from the document because CDK appends the preview to the body and exposes no handle to
   * it; the per-instance `dropListId` in the selector is what keeps two mounted surfaces (the
   * drawer over the dock) from grabbing each other's preview.
   */
  onDragMoved(event: CdkDragMove<unknown>): void {
    const rowsElement = this.host.nativeElement.querySelector(".panel-rows");
    const preview = document.querySelector<HTMLElement>(`.panel-row.cdk-drag-preview[data-queue="${this.dropListId()}"]`);
    if (!rowsElement || !preview) return;
    const rect = rowsElement.getBoundingClientRect();
    const { x, y } = event.pointerPosition;
    const outside = x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
    preview.classList.toggle("drag-outside", outside);
  }

  /**
   * An outside release removes the row (see onDrop), but CDK first animates the preview back into
   * the list and only fires the drop — and with it the removal — after that snap-back completes,
   * which reads as "it came back, then vanished". Zeroing the preview's transition here, at the
   * release moment, makes CDK resolve the animation immediately so the removal is instant.
   */
  onDragReleased(): void {
    const preview = document.querySelector<HTMLElement>(
      `.panel-row.cdk-drag-preview.drag-outside[data-queue="${this.dropListId()}"]`,
    );
    if (preview) preview.style.transition = "none";
  }

  onDrop(event: CdkDragDrop<unknown[]>): void {
    suppressDropCommitTransitions(
      event.previousContainer.element.nativeElement,
      event.container.element.nativeElement,
    );
    if (event.previousContainer.id !== event.container.id) {
      // A board tile dropped in: join at the slot the pointer released it, in the same anchor
      // frame a reorder uses — the full queue is the "rest", since nothing was lifted out of it.
      const data = event.item.data as BoardLaneItem | undefined;
      if (data?.kind !== "card" || !this.canEnterFromBoard(event.item)) return;
      this.added.emit({
        cardId: data.card.id,
        dropped: true,
        ...priorityAnchorAt(this.items(), this.queueIndexAt(this.rows(), this.items(), event.currentIndex)),
      });
      return;
    }
    const moved = this.rows()[event.previousIndex]?.entry;
    if (!moved) return;
    const group = this.gestureGroup(moved);
    // Released outside the surface: the gesture reads "take it out of the queue", so it performs the
    // same removal the row's × does. Safe to key off the release point alone — CDK fires drops only
    // on an actual pointer release, so there is no cancelled-drag path that could land here, and
    // nothing else accepts these rows (this drop list is connected to no other).
    if (!event.isPointerOverContainer) {
      for (const item of group) this.removed.emit({ priorityId: item.id });
      this.clearSelection();
      return;
    }
    if (group.length > 1) {
      this.emitGroupDrop(moved, group, event.currentIndex);
      return;
    }
    if (event.previousIndex === event.currentIndex) return;
    this.emitMove(moved, event.currentIndex);
  }

  /**
   * Reorder `moved` to a slot among the rendered rows *without* it, the frame CDK reports drops in.
   * Rows can stand for several queue entries (a collapsed locked run), so the slot is converted to a
   * queue index before the anchor is worked out.
   */
  private emitMove(moved: WorkPriorityItem, slot: number): void {
    const rest = this.items().filter((item) => item.id !== moved.id);
    const restRows = this.rows().filter((row) => row.entry.id !== moved.id);
    this.reordered.emit({ priorityId: moved.id, ...priorityAnchorAt(rest, this.queueIndexAt(restRows, rest, slot)) });
  }

  /**
   * A dragged selection. CDK's `currentIndex` counts the rendered rows without the dragged one, but
   * with the rest of the selection still in place, so the slot is first walked past any selected
   * rows (they travel with the drag) and then re-expressed among the rows that stay.
   */
  private emitGroupDrop(moved: WorkPriorityItem, group: WorkPriorityItem[], slot: number): void {
    const groupIds = new Set(group.map((item) => item.id));
    const withoutDragged = this.rows().filter((row) => row.entry.id !== moved.id);
    let index = slot;
    while (index < withoutDragged.length && groupIds.has(withoutDragged[index]!.entry.id)) index += 1;
    const landingId = withoutDragged[index]?.entry.id ?? null;
    const rest = this.items().filter((item) => !groupIds.has(item.id));
    const restRows = this.rows().filter((row) => !groupIds.has(row.entry.id));
    const restSlot = landingId === null ? restRows.length : restRows.findIndex((row) => row.entry.id === landingId);
    this.emitGroupMove(group, priorityAnchorAt(rest, this.queueIndexAt(restRows, rest, restSlot)));
  }

  /** The queue index a rendered slot lands on: before that row's first entry, or past the end. */
  private queueIndexAt(rows: QueueRow[], items: WorkPriorityItem[], slot: number): number {
    const row = rows[slot];
    if (!row) return items.length;
    const index = items.findIndex((item) => item.id === row.entry.id);
    return index < 0 ? items.length : index;
  }

  /**
   * One step up or down, for keyboard and coarse pointers, where a precise drag is the worst verb.
   * A step is one *rendered* row, so stepping over a collapsed locked run passes the whole run in
   * one press, exactly like dropping the row on its far side. Steps on a truncated surface count
   * the whole queue's rows, not just the ones on screen.
   */
  moveBy(entry: WorkPriorityItem, delta: number): void {
    const rows = this.collapsedRows();
    const index = rows.findIndex((row) => row.entry.id === entry.id);
    if (index < 0) return;
    const target = Math.max(0, Math.min(rows.length - 1, index + delta));
    if (target === index) return;
    const rest = this.items().filter((item) => item.id !== entry.id);
    const restRows = rows.filter((row) => row.entry.id !== entry.id);
    this.reordered.emit({ priorityId: entry.id, ...priorityAnchorAt(rest, this.queueIndexAt(restRows, rest, target)) });
  }

  /**
   * True for the last row this surface *renders*, not the last in the queue: "move down" must stay
   * enabled on a truncated surface, where there are more rows below the fold to move past.
   */
  isLastInQueue(entry: WorkPriorityItem): boolean {
    return this.items().at(-1)?.id === entry.id;
  }

  onQuickComplete(card: WireCardSummary, event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.completed.emit({ cardId: card.id, completed: !card.completedAt });
  }
}
