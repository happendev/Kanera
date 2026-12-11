import { NgOptimizedImage, NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, ElementRef, HostBinding, computed, effect, inject, input, output, signal } from "@angular/core";
import type { OnChanges, OnDestroy, SimpleChanges } from "@angular/core";
import type { WireBoardMemberUser, WireCard, WireCardDetail, WireCardChecklist, WireCardChecklistItem, WireCardSummary } from "@kanera/shared/events";
import type { Card, CardCustomFieldValue } from "@kanera/shared/schema";
import type { AnyCustomField, AnyList } from "./board-state";
import { ApiClient } from "../../core/api/api.client";
import { hasCoarsePointer } from "../../core/browser/input-modality";
import { icu } from "../../core/i18n/icu";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { unreadMarkLabel } from "../../core/notifications/unread-mark";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardIconComponent } from "../../shared/board-icon.component";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { BoardState } from "./board-state";
import { BoardMenuCoordinator } from "./board-menu-coordinator.service";
import { isCardInactive } from "@kanera/shared/card-timing";
import { CardDragCoordinator } from "./card-drag-coordinator.service";
import { CardMotionService } from "./card-motion.service";
import { CardActionsMenuPopover } from "./card-actions-menu.popover";
import { priorityRankHeat } from "../../shared/priority-rank";
import { CardFieldsComponent } from "./card-fields.component";
import { CardLabelsComponent, type CardLabelPresentation } from "./card-labels.component";
import { openCardDetailInNewTab } from "./card-navigation.util";
import { dueDateTimestamp, formatDueDate, isDueSoon, isOverdue } from "./due-date.util";
import { formatDateTime } from "../../shared/date-format";
import { localDateKey, parseDateKey } from "../../shared/day-key.util";
import { hasTimeInProgress, timeInProgressChip, type TimeInProgressChip } from "./time-in-progress.util";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { DensityService } from "../../core/theme/density.service";
import { WatcherPopoverComponent } from "./watcher-popover.component";
import { blockedChipLabel } from "./card-relations.util";
import { AgentIconPipe } from "../../shared/agent-icon.pipe";

type AnyCard = Card | WireCard | WireCardSummary;
export type { CardLabelPresentation } from "./card-labels.component";
export type CardAssigneePresentation = Pick<
  WireBoardMemberUser,
  "userId" | "displayName" | "avatarUrl" | "lastOnlineAt"
>;
export interface CardSelectionIntent {
  cardId: string;
  shiftKey: boolean;
  additive: boolean;
}

export interface CardBulkMenuIntent {
  cardId: string;
  point: { x: number; y: number };
}

// The .card-cover max-height: a legacy cover with no stored size fills the cap.
const COVER_HEIGHT_FALLBACK_PX = "128px";
const DAY_MS = 24 * 60 * 60 * 1000;

// Footer width estimates (px, regular density at --text-sm; compact is smaller, so these only make
// it condense a little early). Deliberately generous: an estimate that runs long condenses a fact a
// step early, one that runs short is caught by the flex shrink and clip, which never wraps either.
const FOOTER_GAP_PX = 8;
const FOOTER_ICON_PX = 13;
const FOOTER_CHIP_ICON_PX = 23; // the state chip's padding plus its icon
// Text widths: 3px from the icon, then per character at the chips' --text-xs and the counts' --text-sm
// (a space is narrower). Rounded up from Inter's widest common glyphs.
const textPx = (text: string, perChar: number) => 3 + [...text].reduce((sum, char) => sum + (char === " " ? 3 : perChar), 0);
const chipTextPx = (text: string) => textPx(text, 6.6);
const countTextPx = (text: string) => textPx(text, 7.2);
// Slack for sub-pixel rounding and wide glyphs, so a step condenses a little early rather than late.
const FOOTER_SLACK_PX = 6;

@Component({
  selector: "k-card",
  standalone: true,
  imports: [AgentIconPipe, CardActionsMenuPopover, CardFieldsComponent, CardLabelsComponent, NgOptimizedImage, NgTemplateOutlet, AvatarComponent, BoardIconComponent, TooltipDirective, WatcherPopoverComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./card.component.html",
  styleUrl: "./card.component.scss",
})
export class CardComponent implements OnChanges, OnDestroy {
  private readonly state = inject(BoardState);
  private readonly api = inject(ApiClient);
  private readonly notifications = inject(NotificationsService);
  private readonly workspaces = inject(WorkspaceService);
  private readonly menuCoordinator = inject(BoardMenuCoordinator);
  private readonly dragCoordinator = inject(CardDragCoordinator);
  private readonly cardMotion = inject(CardMotionService);
  private readonly clock = inject(MinuteClockService);
  private readonly density = inject(DensityService);
  // Avatar size is a component input, not CSS, so the compact density has to reach it here.
  protected readonly avatarSize = computed(() => (this.density.compact() ? 20 : 24));
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;

  readonly card = input.required<AnyCard>();
  readonly customFields = input<AnyCustomField[]>([]);
  readonly customFieldValuesByField = input<Map<string, CardCustomFieldValue>>(new Map());
  readonly labels = input<CardLabelPresentation[]>([]);
  readonly assignees = input<CardAssigneePresentation[]>([]);
  readonly coverUrl = input<string | null>(null);
  // Only the first card in each list opts into NgOptimizedImage `priority` so the likely
  // LCP cover preloads, while the rest lazy-load. Marking every tile priority would flood
  // the preload scanner with one <link rel=preload> per card on large boards.
  readonly coverPriority = input<boolean>(false);
  readonly attachmentCount = input<number>(0);
  readonly commentCount = input<number>(0);
  readonly selected = input<boolean>(false);
  readonly bulkSelected = input<boolean>(false);
  readonly showActions = input<boolean>(true);
  readonly allowDuplicate = input<boolean>(true);
  readonly allowCopyToBoard = input<boolean>(true);
  readonly allowMoveToBoard = input<boolean>(true);
  readonly allowBoardNavigation = input<boolean>(false);
  readonly boardSummary = input<{ inProgressEnabled?: boolean; id: string; name: string; icon: string | null; iconColor: string | null } | null>(null);
  // Consolidated work surfaces render the same card tile for cards from source boards with
  // different roles. These overrides keep the presentation shared without flattening those
  // source-specific permissions into the route-local BoardState.
  readonly canEditOverride = input<boolean | null>(null);
  readonly canEditRoleOverride = input<boolean | null>(null);
  readonly sourceListsOverride = input<Pick<AnyList, "id" | "name">[] | null>(null);
  readonly workspaceIdOverride = input<string | null>(null);
  // Suppress the completed-card tint where completion is already implied by
  // context (e.g. the completed-cards drawer, where every card is complete).
  readonly hideCompletedAccent = input<boolean>(false);
  // The card's rank in the focused person's Up next queue, shown as an accent pill beside the
  // title. Null everywhere no queue is in focus (regular boards, multi-person team views), which
  // is why this is a plain input rather than something the tile derives itself.
  readonly priorityRank = input<number | null>(null);
  // Offers the hover "+ Up next" affordance. Eligibility (curation rights, capacity, not already
  // ranked) is the host's call — the tile only draws the button and reports the click.
  readonly canAddToPriority = input<boolean>(false);
  // Renders this tile as the CDK drag preview: the same layout as the tile being dragged, so nothing
  // moves when the preview replaces it, but the cover paints a tinted placeholder instead of the
  // bitmap (the drag's first frame is latency-critical) and the instance stays out of the per-card
  // registries. The tile it mirrors is still mounted and owns the card's menu and motion slots.
  readonly dragPreview = input<boolean>(false);

  // Drives the rank pill's --rank-heat: the top of the queue wears a deeper accent tint.
  protected readonly rankHeat = priorityRankHeat;

  readonly openCard = output<string>();
  readonly boardOpened = output<string>();
  readonly addToPriority = output<string>();
  readonly selectionIntent = output<CardSelectionIntent>();
  readonly bulkMenuIntent = output<CardBulkMenuIntent>();

  readonly isOverdue = isOverdue;
  readonly formatDueDate = formatDueDate;

  readonly canEdit = computed(() => this.canEditOverride() ?? this.state.canEdit());
  // Role-only permission for STRUCTURAL gating (e.g. the card actions affordance) so it stays
  // mounted across offline/online blips instead of being torn down and recreated. Interaction
  // is still gated by the online-aware `canEdit`. See [[card-detail]] for the same pattern.
  readonly canEditRole = computed(() => this.canEditRoleOverride() ?? this.state.canEditRole());
  readonly sourceLists = computed<Pick<AnyList, "id" | "name">[]>(
    () => this.sourceListsOverride() ?? this.state.visibleLists()
  );
  readonly workspaceId = computed(() =>
    this.workspaceIdOverride() ?? this.workspaces.workspaceIdForBoard(this.card().boardId)
  );
  readonly isWatchingCard = computed(() => this.notifications.isWatchingCard(this.card().id));
  readonly cardUnreadCount = computed(() => this.notifications.cardUnreadCount(this.card().id));
  readonly hasUnreadNotifications = computed(() => this.cardUnreadCount() > 0);
  readonly unreadMarkLabel = computed(() => unreadMarkLabel(this.cardUnreadCount()));
  /** The viewer's own reminder, shown on the tile only while it is still to come. */
  readonly reminderLabel = computed(() => {
    const reminder = this.notifications.reminderFor(this.card().id);
    if (!reminder || reminder.firedAt) return null;
    return $localize`:Tooltip on the card's reminder icon; the reminder time follows:Reminder: ${formatDateTime(reminder.remindAt, "weekday")}:time:`;
  });
  /**
   * Open blockers, counted server-side including ones on boards this viewer cannot open, so the
   * chip shows even when card detail can only say "blocked by N cards you can't access".
   */
  readonly blockedLabel = computed(() => blockedChipLabel(this.card()));
  readonly showCardWatchIndicator = computed(() => this.isWatchingCard() && !this.notifications.isWatchingBoard(this.card().boardId));
  // In TS rather than the template so the footer can size it (footerFit()); same message as before.
  readonly blockedText = $localize`:card state|Tile chip - the card waits on another open card:Blocked`;
  readonly markCompleteLabel = $localize`:Aria label on a checklist item checkbox:Mark complete`;
  readonly markIncompleteLabel = $localize`:Aria label on a checklist item checkbox:Mark incomplete`;
  readonly actionsMenuOpen = signal(false);
  readonly actionsMenuPoint = signal<{ x: number; y: number } | null>(null);
  readonly watcherPopoverOpen = signal(false);
  readonly checklistExpanded = computed(() => this.state.isCardChecklistExpanded(this.card().id));
  readonly detailLoading = signal(false);
  readonly checklists = computed(() => this.state.checklistsForCard(this.card().id).filter((checklist) => checklist.parentItemId === null));
  // Server-provided derivative dimensions let CSS reserve the final proportional geometry before
  // download. Legacy covers deliberately retain the fixed fallback; never reintroduce per-image
  // load callbacks or DOM width reads here because they move the scroll range under the pointer.
  readonly coverAspectRatio = computed(() => {
    const card = this.card();
    if (!("coverImageWidth" in card) || !("coverImageHeight" in card)) return null;
    const width = card.coverImageWidth;
    const height = card.coverImageHeight;
    return typeof width === "number" && width > 0 && typeof height === "number" && height > 0
      ? `${width} / ${height}`
      : null;
  });
  readonly coverHeightPx = computed(() => this.coverAspectRatio() ? null : COVER_HEIGHT_FALLBACK_PX);
  /** Live agent runs drive the "agent working" chip. Blocked runs show the same chip with a different tooltip. */
  readonly liveAgentRuns = computed(() => this.state.liveAgentRunsForCard(this.card().id));
  readonly agentRunLabel = computed(() => {
    const runs = this.liveAgentRuns();
    if (runs.length === 0) return null;
    const [first] = runs;
    const values = { agent: first!.agentName, task: first!.title, more: runs.length - 1 };
    return first!.status === "blocked"
      ? icu($localize`:Tooltip on a card an agent is blocked on; {more} counts further agent runs:{more, plural, =0 {{agent} is waiting on you: {task}} other {{agent} is waiting on you: {task} (+# more)}}`, values)
      : icu($localize`:Tooltip on a card an agent is working on; {more} counts further agent runs:{more, plural, =0 {{agent} is working: {task}} other {{agent} is working: {task} (+# more)}}`, values);
  });
  readonly agentRunBlocked = computed(() => this.liveAgentRuns().some((run) => run.status === "blocked"));

  readonly attention = computed<{ label: string; icon: string } | null>(() => {
    const card = this.card();
    if (card.completedAt || card.archivedAt) return null;
    const inactiveCardsDays = this.state.inactiveCardsDays();
    if (isCardInactive(card.updatedAt, Date.now(), inactiveCardsDays)) {
      return {
        label: icu($localize`:Tooltip on an inactive card:{days, plural, one {No activity for #+ day} other {No activity for #+ days}}`, { days: inactiveCardsDays }),
        icon: "zzz",
      };
    }
    return null;
  });

  /**
   * Time in progress: the card's tracked total across every stint in its workspace's in-progress
   * lists. It stays on the tile after the card leaves progress or is completed (muted, stopped), and
   * ticks with the shared minute clock rather than a per-tile timer while it runs.
   */
  readonly timeInProgress = computed<TimeInProgressChip | null>(() => {
    const card = this.card();
    const now = this.clock.now();
    // The alert setting is only read for a card that has time to show.
    // Workspace settings are only read for a card that has time to show.
    if (!(this.boardSummary()?.inProgressEnabled ?? this.state.inProgressEnabled()) || card.archivedAt || !hasTimeInProgress(card)) return null;
    return timeInProgressChip(card, now, this.state.inProgressAlertDays(), this.state.workspaceTimeZone());
  });

  private detailLoadSeq = 0;
  private readonly detailLoaded = signal(false);

  // Keyed on the id alone: `card()` is replaced on every realtime update, and re-registering on each
  // one closed an open menu (and any popover in it) whenever the card changed underneath it.
  private readonly cardIdForMenu = computed(() => this.card().id);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private detachMotion: (() => void) | null = null;
  // The completion tick draws only when completion flips while this tile is on screen. Tiles that
  // render already complete (board load, a filter, scrolling a long list) stay still.
  protected readonly completionDrawn = signal(false);
  // The checklist item this tile last ticked, so only that box draws rather than every checked item
  // when the checklist expands.
  protected readonly tickedChecklistItemId = signal<string | null>(null);

  constructor() {
    effect((onCleanup) => {
      if (this.dragPreview()) return;
      const unregister = this.menuCoordinator.registerCardMenu(this.cardIdForMenu(), this.actionsMenuOpen);
      onCleanup(unregister);
    });
  }

  // A lifecycle hook rather than an effect per tile: boards render thousands of tiles, and this only
  // has to compare the card it had with the card it got.
  ngOnChanges(changes: SimpleChanges): void {
    const change = changes["card"];
    if (!change) return;
    const previous = change.previousValue as AnyCard | undefined;
    const current = change.currentValue as AnyCard;
    if (this.dragPreview()) return;
    if (previous?.id !== current.id) {
      this.detachMotion?.();
      this.detachMotion = this.cardMotion.attach(current.id, this.host.nativeElement);
    }
    if (!change.firstChange && !previous?.completedAt && current.completedAt) this.completionDrawn.set(true);
  }

  ngOnDestroy(): void {
    this.detachMotion?.();
  }

  @HostBinding("class.is-selected")
  get isSelectedClass(): boolean {
    return this.selected();
  }

  @HostBinding("class.is-bulk-selected")
  get isBulkSelectedClass(): boolean {
    return this.bulkSelected();
  }

  @HostBinding("class.no-complete-accent")
  get noCompleteAccentClass(): boolean {
    return this.hideCompletedAccent();
  }

  @HostBinding("class.is-completed-card")
  get isCompletedCardClass(): boolean {
    return Boolean(this.card().completedAt);
  }

  // Drives the tile-wide unread treatment (accent wash and ring, heavier title). The badge beside the title
  // says how much is new; this says "something here is new" from across a full column.
  @HostBinding("class.has-unread")
  get hasUnreadClass(): boolean {
    return this.hasUnreadNotifications();
  }

  private static readonly MAX_VISIBLE_ASSIGNEES = 3;

  readonly visibleAssignees = computed(() =>
    this.assignees().slice(0, CardComponent.MAX_VISIBLE_ASSIGNEES),
  );

  readonly assigneeOverflow = computed(() =>
    Math.max(0, this.assignees().length - CardComponent.MAX_VISIBLE_ASSIGNEES),
  );

  onCardLinkClick(event: MouseEvent) {
    if (event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      this.closeActionsMenu();
      this.selectionIntent.emit({
        cardId: this.card().id,
        shiftKey: event.shiftKey,
        additive: event.metaKey || event.ctrlKey,
      });
      return;
    }
    if (event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    this.openCard.emit(this.card().id);
  }

  onCardLinkAuxClick(event: MouseEvent) {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    const card = this.card();
    openCardDetailInNewTab(card.organisationKey, card.key);
  }

  openBoard(event: Event) {
    event.preventDefault();
    event.stopPropagation();
    this.boardOpened.emit(this.card().boardId);
  }

  onAddToPriority(event: Event) {
    event.preventDefault();
    event.stopPropagation();
    this.addToPriority.emit(this.card().id);
  }

  onCardContextMenu(event: MouseEvent) {
    if (!this.canEdit() || !this.showActions()) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.isTouchDragContextMenu(event)) return;
    if (this.bulkSelected()) {
      this.closeActionsMenu();
      this.bulkMenuIntent.emit({ cardId: this.card().id, point: { x: event.clientX, y: event.clientY } });
      return;
    }
    this.actionsMenuPoint.set({ x: event.clientX, y: event.clientY });
    this.menuCoordinator.openCardMenu(this.card().id);
  }

  private isTouchDragContextMenu(event: MouseEvent): boolean {
    // Mobile browsers often fire `contextmenu` after long-press, which collides
    // with CDK's long-press-to-drag gesture. Suppress those without affecting
    // desktop right-click.
    if (this.dragCoordinator.active()) return true;
    const pointerType = "pointerType" in event ? (event as PointerEvent).pointerType : "";
    return pointerType === "touch" || pointerType === "pen" || (hasCoarsePointer() && event.button === 0);
  }

  toggleActionsMenu(event: MouseEvent) {
    event.stopPropagation();
    if (this.bulkSelected()) {
      this.closeActionsMenu();
      this.bulkMenuIntent.emit({ cardId: this.card().id, point: this.menuPointFromEvent(event) });
      return;
    }
    this.actionsMenuPoint.set(null);
    const next = !this.actionsMenuOpen();
    if (next) this.menuCoordinator.openCardMenu(this.card().id);
    else this.menuCoordinator.closeCardMenu(this.card().id);
  }

  closeActionsMenu() {
    this.actionsMenuPoint.set(null);
    this.menuCoordinator.closeCardMenu(this.card().id);
  }

  private menuPointFromEvent(event: MouseEvent): { x: number; y: number } {
    const target = event.currentTarget;
    if (target instanceof HTMLElement) {
      const rect = target.getBoundingClientRect();
      return { x: rect.right, y: rect.bottom };
    }
    return { x: event.clientX, y: event.clientY };
  }

  toggleWatcherPopover(event: Event) {
    event.preventDefault();
    event.stopPropagation();
    this.watcherPopoverOpen.update((open) => !open);
  }

  toggleChecklistExpanded(event: Event) {
    event.preventDefault();
    event.stopPropagation();

    const next = !this.checklistExpanded();
    this.state.setCardChecklistExpanded(this.card().id, next);
    if (next) void this.ensureChecklistsLoaded();
  }

  async toggleChecklistItem(checklistId: string, item: WireCardChecklistItem, event: Event) {
    event.preventDefault();
    event.stopPropagation();
    if (!this.canEdit()) return;

    const cardId = this.card().id;
    const previous = item;
    const next = { ...item, completedAt: item.completedAt ? null : new Date() };
    if (next.completedAt) this.tickedChecklistItemId.set(item.id);
    this.state.updateChecklistItem(cardId, checklistId, next);
    try {
      await this.api.patch(`/cards/${cardId}/checklists/${checklistId}/items/${item.id}`, { completed: !item.completedAt });
    } catch {
      this.state.updateChecklistItem(cardId, checklistId, previous);
    }
  }

  checklistDoneCountFor(checklist: WireCardChecklist): number {
    return checklist.items.filter((item) => item.completedAt).length;
  }

  private async ensureChecklistsLoaded() {
    const cardId = this.card().id;
    if (this.detailLoaded() || this.state.detailForCard(cardId)) {
      this.detailLoaded.set(true);
      return;
    }

    // Card tiles only carry checklist counts. Fetch the existing detail payload
    // on first expansion so inline toggles share state with the detail drawer.
    const seq = ++this.detailLoadSeq;
    this.detailLoading.set(true);
    try {
      const detail = await this.api.get<WireCardDetail>(`/cards/${cardId}/detail`);
      if (seq === this.detailLoadSeq) {
        this.state.setCardDetail(detail);
        this.detailLoaded.set(true);
      }
    } catch {
      // Keep the tile usable with its summary counts; a later expand can retry.
      if (seq === this.detailLoadSeq) this.detailLoaded.set(false);
    } finally {
      if (seq === this.detailLoadSeq) this.detailLoading.set(false);
    }
  }

  initialFor(name: string): string {
    return (name || "?").charAt(0).toUpperCase();
  }

  hasDescription(): boolean {
    const card = this.card();
    return "hasDescription" in card ? card.hasDescription : Boolean(card.description);
  }

  checklistDoneCount(): number {
    const card = this.card();
    return "checklistDoneCount" in card ? card.checklistDoneCount : 0;
  }

  checklistTotalCount(): number {
    const card = this.card();
    return "checklistTotalCount" in card ? card.checklistTotalCount : 0;
  }

  checklistComplete(): boolean {
    const total = this.checklistTotalCount();
    return total > 0 && this.checklistDoneCount() === total;
  }

  hasDueDate(): boolean {
    return Boolean(this.card().dueDateLocalDate);
  }

  // Derived from the card() input as computeds so they memoize across change-detection
  // cycles instead of recomputing on every CD pass while the card is unchanged. The
  // template still calls them as dueDateText()/dueDateOverdue()/dueDateDueSoon().
  readonly dueDateText = computed(() => {
    const card = this.card();
    return formatDueDate(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  });

  // Both read the shared minute clock so a tile left open turns due-soon, then late, in place.
  readonly dueDateOverdue = computed(() => {
    const card = this.card();
    if (!card.dueDateLocalDate || card.archivedAt || card.completedAt) return false;
    return isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, new Date(this.clock.now()));
  });

  readonly dueDateDueSoon = computed(() => {
    const card = this.card();
    if (!card.dueDateLocalDate || card.archivedAt || card.completedAt) return false;
    return isDueSoon(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, new Date(this.clock.now()));
  });

  /**
   * "10 days late" for overdue work, otherwise the date. Days are counted between the viewer's
   * calendar days (the day the tile would have shown for the slot, and today), so a card due
   * yesterday is one day late whatever its slot. Overdue today (a slot that has passed) has no day
   * count yet.
   */
  private readonly dueDaysLate = computed(() => {
    if (!this.dueDateOverdue()) return null;
    const card = this.card();
    const dueAt = dueDateTimestamp(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
    const dueKey = (card.dueDateSlot ?? "anyTime") === "anyTime" || dueAt === null ? card.dueDateLocalDate! : localDateKey(new Date(dueAt));
    const todayKey = localDateKey(new Date(this.clock.now()));
    return Math.max(0, Math.round((parseDateKey(todayKey).getTime() - parseDateKey(dueKey).getTime()) / DAY_MS));
  });

  readonly dueLabel = computed(() => {
    const days = this.dueDaysLate();
    if (days === null) return this.dueDateText();
    return icu($localize`:Due date on a card tile once it has passed; # is whole calendar days since the due day:{days, plural, =0 {Due earlier today} one {# day late} other {# days late}}`, { days });
  });

  /**
   * The due text a crowded footer falls back to before it ellipsizes: "10d late", or the date without
   * its slot time.
   */
  readonly dueShortLabel = computed(() => {
    const days = this.dueDaysLate();
    if (days === null) return this.dueDateText().split(" · ")[0]!;
    return icu($localize`:Short due date on a crowded card tile once it has passed; # is whole calendar days since the due day, d abbreviates days:{days, plural, =0 {Late} other {#d late}}`, { days });
  });

  /** The date itself, for late work whose tile shows how late it is instead. */
  readonly dueTooltip = computed(() => this.dueDateOverdue()
    ? $localize`:Attention row detail - when the card is due:Due ${this.dueDateText()}:date:`
    : null);

  /**
   * Whether the card has facts for a footer line. Assignees and the reference marks alone do not
   * make one: they close the fields row instead, so a quiet card stays quiet.
   */
  readonly hasFooterFacts = computed(() =>
    Boolean(this.blockedLabel() || this.hasDueDate() || this.timeInProgress() || this.checklistTotalCount() || this.commentCount()
      || this.showCardWatchIndicator() || this.reminderLabel()));

  /**
   * The footer widths at which each condensing step kicks in, as custom properties the footer's CSS
   * compares with its own width (see .card-fact-text). The facts condense in a fixed order, least
   * telling first: the comment count, checklist count, timer text and Blocked text drop to their
   * icons; the viewer's own watch and reminder marks go; the assignees close up to one face and a
   * "+n"; the due text shortens ("10d late", or the date without its time); the comment icon, then
   * the checklist ring, drop out; and last the short due text ellipsizes.
   * Each value is the width the footer needs to keep that step undone, given every earlier step has
   * been taken.
   */
  readonly footerFit = computed<Record<string, string>>(() => {
    const facts: { key: string; icon: number; text: number }[] = [];
    if (this.blockedLabel()) facts.push({ key: "blocked", icon: FOOTER_CHIP_ICON_PX, text: chipTextPx(this.blockedText) });
    if (this.hasDueDate()) facts.push({ key: "due", icon: FOOTER_CHIP_ICON_PX, text: 0 });
    const timer = this.timeInProgress();
    if (timer) facts.push({ key: "timer", icon: FOOTER_CHIP_ICON_PX, text: chipTextPx(timer.text) });
    if (this.checklistTotalCount()) facts.push({ key: "checklist", icon: FOOTER_ICON_PX + 6, text: countTextPx(`${this.checklistDoneCount()}/${this.checklistTotalCount()}`) });
    if (this.commentCount()) facts.push({ key: "comments", icon: FOOTER_ICON_PX, text: countTextPx(String(this.commentCount())) });
    const dueText = this.hasDueDate() ? chipTextPx(this.dueLabel()) : 0;
    const dueShortText = this.hasDueDate() ? chipTextPx(this.dueShortLabel()) : 0;
    const marks = ((this.showCardWatchIndicator() ? 1 : 0) + (this.reminderLabel() ? 1 : 0)) * (FOOTER_GAP_PX + FOOTER_ICON_PX);
    const avatar = this.avatarSize();
    const shown = Math.min(this.assignees().length, CardComponent.MAX_VISIBLE_ASSIGNEES) + (this.assigneeOverflow() ? 1 : 0);
    const stack = (faces: number) => (faces ? FOOTER_GAP_PX + avatar + (faces - 1) * (avatar - 6) : 0);
    const peopleFull = stack(shown);
    const peopleMin = stack(Math.min(this.assignees().length, 2));
    const icons = facts.reduce((sum, fact) => sum + fact.icon, 0) + Math.max(0, facts.length - 1) * FOOTER_GAP_PX;
    const px = (value: number) => `${Math.ceil(value + FOOTER_SLACK_PX)}px`;
    const fit: Record<string, string> = {
      "--fit-marks": px(icons + dueText + peopleFull + marks),
      "--fit-people": px(icons + dueText + peopleFull),
      "--fit-due-full": px(icons + dueText + peopleMin),
    };
    // Past the short due text, the comment icon and then the checklist ring drop out whole.
    let iconsLeft = icons;
    for (const key of ["comments", "checklist"]) {
      const fact = facts.find((candidate) => candidate.key === key);
      if (!fact) continue;
      fit[`--fit-${key}-icon`] = px(iconsLeft + dueShortText + peopleMin);
      iconsLeft -= fact.icon + FOOTER_GAP_PX;
    }
    // The texts fill whatever room the line has past its icons, most telling first: Blocked, the
    // timer, the checklist count, the comment count. A text that doesn't fit is skipped, not the end
    // of the fill, so a long "Blocked" never costs a one-digit comment count that would fit. Which
    // texts show only changes where the room equals some sum of their widths, so the footer gets, per
    // text, the width ranges it shows in, as a CSS expression of its own width (see .card-fact-text).
    const base = icons + dueText + peopleFull + marks + FOOTER_SLACK_PX;
    const byPriority = ["blocked", "timer", "checklist", "comments"]
      .map((key) => facts.find((fact) => fact.key === key))
      .filter((fact) => fact !== undefined);
    const sums = new Set([0]);
    for (const fact of byPriority) for (const sum of [...sums]) sums.add(sum + fact.text);
    // Half a pixel early, so the line is never one pixel short at an edge.
    const edges = [...sums].map((sum) => Math.ceil(base + sum) - 0.5).sort((a, b) => a - b);
    const shownAt = (width: number) => {
      let room = width - base;
      const shown = new Set<string>();
      for (const fact of byPriority) {
        if (fact.text > room) continue;
        shown.add(fact.key);
        room -= fact.text;
      }
      return shown;
    };
    for (const fact of byPriority) {
      const ranges: [number, number][] = [];
      edges.forEach((edge, index) => {
        if (!shownAt(edge + 0.5).has(fact.key)) return;
        const end = edges[index + 1] ?? Infinity;
        const last = ranges.at(-1);
        if (last && last[1] === edge) last[1] = end;
        else ranges.push([edge, end]);
      });
      const terms = ranges.map(([from, to]) =>
        to === Infinity ? `(100cqi - ${from}px) * 1000` : `min((100cqi - ${from}px) * 1000, (${to}px - 100cqi) * 1000)`,
      );
      fit[`--fit-${fact.key}`] = terms.length > 1 ? `max(${terms.join(", ")})` : (terms[0] ?? "-1px");
    }
    return fit;
  });

  goToBoardLabel(name: string): string {
    return $localize`:Aria label on a card's board badge:Go to board ${name}:board:`;
  }

  upNextRankLabel(rank: number): string {
    return $localize`:Tooltip on a card's position in the viewer's Up next queue:Up next #${rank}:rank:`;
  }

  checklistToggleLabel(): string {
    const values = { done: this.checklistDoneCount(), total: this.checklistTotalCount() };
    return this.checklistExpanded()
      ? icu($localize`:Tooltip on the checklist indicator of an expanded card:{total, plural, one {Collapse checklist: {done} of # item complete} other {Collapse checklist: {done} of # items complete}}`, values)
      : icu($localize`:Tooltip on the checklist indicator of a collapsed card:{total, plural, one {Expand checklist: {done} of # item complete} other {Expand checklist: {done} of # items complete}}`, values);
  }

  commentCountLabel(): string {
    return icu($localize`:Tooltip on a card's comment count:{count, plural, one {# comment} other {# comments}}`, { count: this.commentCount() });
  }

  assigneeOverflowLabel(): string {
    return icu($localize`:Tooltip on the +N assignee avatar:{count, plural, other {+# more}}`, { count: this.assigneeOverflow() });
  }

}
