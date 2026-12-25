import { CompletionWarningService } from "../../shared/completion-warning.service";
import { MenuDirective } from "../../shared/menu.directive";
import { ToastService } from "../../shared/toast.service";
import type { OnDestroy} from "@angular/core";
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { Router } from "@angular/router";
import { cardPath } from "@kanera/shared/card-links";
import type { CompactCardCustomFieldValue, CompactCardSummary, ServerToClientEvents, WireAgentRun, WireBoardMemberUser, WireCard, WireCardSummary, WireChecklistTemplate, WireSeparator } from "@kanera/shared/events";
import { expandCardCustomFieldValue, expandCardSummary, inProgressClockOf, SERVER_EVENTS } from "@kanera/shared/events";
import type { ReportedInProgressClock } from "./time-in-progress.util";
import type { BoardExportArchive, DependencyGraphCard, DependencyGraphEdge, DependencyGraphResponse, WorkDoneEventType } from "@kanera/shared/dto";
import type { Board, BoardRole, BoardSeparator, Card, CardCustomFieldValue, CardLabel, CustomField, List } from "@kanera/shared/schema";
import { AnalyticsService } from "../../core/analytics/analytics.service";
import { ApiClient, ApiError, apiErrorMessage } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { icu } from "../../core/i18n/icu";
import { appLocale } from "../../core/i18n/locale";
import { downloadTextFile } from "../../core/browser/download";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { StarredBoardsService } from "../../core/boards/starred-boards.service";
import { OfflineCacheService, type OfflineBoardSnapshot } from "../../core/offline/offline-cache.service";
import { MyPrioritiesService } from "../../core/priorities/my-priorities.service";
import { RecentBoardsService } from "../../core/recent-boards/recent-boards.service";
import { SocketService } from "../../core/realtime/socket.service";
import { AppTitleService } from "../../core/title/app-title.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import type { AnchoredPanelPlacement } from "../../shared/anchored-panel";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { PanelStackService } from "../../shared/panel-stack.service";
import { mediaQuerySignal } from "../../shared/media-query.signal";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardIconComponent } from "../../shared/board-icon.component";
import { PageHeaderComponent } from "../../shared/page-header.component";
import { PageToolbarComponent } from "../../shared/page-toolbar.component";
import { SearchFieldComponent } from "../../shared/search-field.component";
import { SegmentedComponent, type SegmentedOption } from "../../shared/segmented.component";
import { StatusBarComponent, type StatusBarSegment } from "../../shared/status-bar.component";
import { ToastComponent } from "../../shared/toast.component";
import { StatBarComponent, StatComponent } from "../../shared/stat-bar.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { ToolbarMenuComponent } from "../../shared/toolbar-menu.component";
import { ViewTabsComponent } from "../../shared/view-tabs.component";
import { BoardBackgroundPopover } from "./board-background.popover";
import { BoardCanvasComponent } from "./board-canvas.component";
import { BoardMembersMenu } from "../shared/board-members-menu.popover";
import { BoardSocketBridge } from "./board-socket-bridge";
import { BoardState, type BoardLaneItem, type LaneAnchor } from "./board-state";
import { BoardMenuCoordinator } from "./board-menu-coordinator.service";
import { isCardInactive } from "@kanera/shared/card-timing";
import { BulkCardActionsMenuPopover } from "./bulk-card-actions-menu.popover";
import { cardIdBatchesByBoard } from "./bulk-card-batches.util";
import { BulkCustomFieldsDialogComponent } from "./bulk-custom-fields.dialog";
import { BoardCalendarViewComponent } from "./calendar-view/board-calendar-view.component";
import { BoardTimelineViewComponent, type TimelineScheduleScope } from "./timeline-view/board-timeline-view.component";
import { timelineGroupByState } from "./timeline-view/timeline-preferences";
import { DependencyMapComponent } from "../dependencies/dependency-map.component";
import { WorkDoneViewComponent } from "./work-done-view/work-done-view.component";
import { workDoneLayoutState } from "./work-done-view/work-done-preferences";
import { dependencyLayoutState } from "../dependencies/dependency-layout";
import type { WorkDoneLayout } from "./work-done-view/work-done.types";
import { WatcherPopoverComponent } from "./watcher-popover.component";
import { CardDetailComponent } from "./card-detail.component";
import { isOverdue } from "./due-date.util";
import { blockedByCountOf } from "./card-relations.util";
import { dependencyRisk } from "../dependencies/dependency-map.layout";
import { BoardGroupColumnComponent, type GroupCardDropPayload } from "./board-group-column.component";
import { CardComposerDialogComponent, type CardComposerSeed } from "./card-composer.dialog";
import { COMPOSE_TITLE_STATE, NEW_CARD_EVENT, type NewCardRequest } from "./new-card-request";
import { BoardTableViewComponent } from "./table-view/board-table-view.component";
import { matchesCfConditions } from "./table-view/filter.util";
import type { CfFilterCondition, FilterValue } from "./table-view/filter.types";
import { FilterBarComponent } from "./table-view/filter-bar.component";
import { groupCards } from "./table-view/group-by.util";
import { GROUP_BY_OPTIONS, NULL_GROUP_KEY, type CardGroup, type GroupBy } from "./table-view/table-view.types";
import { RouterLink } from "@angular/router";
import { EmptyStateComponent } from "../../shared/empty-state.component";
import { KeyboardShortcutsService } from "../../core/keyboard/keyboard-shortcuts.service";
import { readCompactCards, readCompletedFilter, readFilters, readGroupBy, readViewMode, writeCompactCards, writeCompletedFilter, writeFilters, writeGroupBy, writeViewMode, type StoredFilters, type ViewMode } from "./table-view/view-preference";
import { NotesViewComponent } from "../notes/notes-view.component";
import { CompletedCardsPanelComponent } from "../completed-cards/completed-cards-panel.component";
import { appendCompletedRangeParams, formatCompletedRangeDate } from "../completed-cards/completed-range.util";
import type { BulkCardMenuPayload, BulkCardSelectionPayload, BulkListSelectionPayload, CardDropPayload, SeparatorDropPayload, StartAddPayload } from "./list.component";
import { ListComponent } from "./list.component";
import { boardArchiveFileName, boardArchiveToReportRows, boardReportColumnWidths, styledBoardReportRows } from "./board-export.util";
import { MirrorCreateDialogComponent } from "../board-mirrors/mirror-create.dialog";
import { BoardMirrorsDialogComponent } from "../board-mirrors/board-mirrors.dialog";
import { BoardMirrorsService } from "../board-mirrors/board-mirrors.service";

import { createSortedLaneProjection, createLaneItemsProjection } from "./lane-projection";
import { formatRelativeTime } from "../../shared/date-format";
import { addDays, localDateKey } from "../../shared/day-key.util";
import { applyAccentScope } from "../../shared/accent-scope";
import { byPosition } from "../../shared/position-sort";
import { isInProgressRunning, isInProgressTooLong } from "./time-in-progress.util";
import { glyphColor } from "../../shared/glyph-color";

type AnyCard = Card | WireCard | WireCardSummary;

type BoardCardFilter = "overdue" | "blocked" | "atRisk" | "unassigned" | "inactive" | "inProgress" | "inProgressTooLong";
const OFFLINE_COPY_PROMPT_DELAY_MS = 3000; // 3 seconds
const SEARCH_DEBOUNCE_MS = 200;
const BACKGROUND_RESYNC_AFTER_MS = 60_000;

// Wide boards initially render a leading run of columns and grow it on idle scrolling.
// Mounted columns stay available as CDK targets. Growth pauses during a drag because CDK takes
// its receiving-list snapshot at drag start; newly registered lists cannot receive that gesture.
const INITIAL_LISTS_CAP = 8;
const EMPTY_LANE_CARDS: AnyCard[] = [];
const GROW_NEAR_RIGHT_EDGE_PX = 800;
const PRELOAD_NEAR_RIGHT_EDGE_PX = 1600;
const LIST_GROWTH_IDLE_TIMEOUT_MS = 200;

/** View names, shared by the view switch and the keyboard shortcut sheet. */
const VIEW_LABELS = {
  board: $localize`:View switch label:Board view`,
  table: $localize`:View switch label:Table view`,
  calendar: $localize`:View switch label:Calendar view`,
  timeline: $localize`:View switch label; the Gantt-style view with a bar per card:Timeline view`,
  history: $localize`:View switch label; the view lists completed work:Work done`,
  dependencies: $localize`:View switch label; the view maps which cards block which:Dependencies view`,
} as const;
/** Page title and header while the board's own name is still loading. */
const BOARD_FALLBACK_TITLE = $localize`:Page title while a board loads:Board`;

/** The "no value" bucket of any grouping — Unassigned, No label, No <field>. */
function isNullGroup(group: CardGroup): boolean {
  return group.key.endsWith(`:${NULL_GROUP_KEY}`);
}

function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/** `YYYY-MM-DD` for today plus `offsetDays`, in the viewer's own timezone (due dates are local). */
@Component({
  selector: "k-board-page",
  standalone: true,
  imports: [EmptyStateComponent, BoardIconComponent, NgTemplateOutlet, RouterLink, MenuDirective, AnchoredPanelDirective, AvatarComponent, BoardBackgroundPopover, BoardCalendarViewComponent, BoardTimelineViewComponent, BoardCanvasComponent, DependencyMapComponent, BoardGroupColumnComponent, BoardMembersMenu, BoardMirrorsDialogComponent, BoardTableViewComponent, BulkCardActionsMenuPopover, BulkCustomFieldsDialogComponent, CardComposerDialogComponent, CardDetailComponent, CompletedCardsPanelComponent, FilterBarComponent, ListComponent, MirrorCreateDialogComponent, NotesViewComponent, PageHeaderComponent, PageToolbarComponent, SearchFieldComponent, SegmentedComponent, StatBarComponent, StatComponent, StatusBarComponent, ToastComponent, ToolbarMenuComponent, TooltipDirective, ViewTabsComponent, WatcherPopoverComponent, WorkDoneViewComponent],
  providers: [BoardState, BoardSocketBridge, BoardMenuCoordinator],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./board.page.html",
  styleUrl: "./board.page.scss",
  // Cards read this through :host-context rather than an input threaded through k-list and the
  // group columns: density is a page-level display choice, not per-card state.
  host: { "[class.compact-cards]": "compactCards()" },
})
export class BoardPage implements OnDestroy {
  private readonly toasts = inject(ToastService);
  protected readonly state = inject(BoardState);
  private readonly socketBridge = inject(BoardSocketBridge);
  private readonly analytics = inject(AnalyticsService);
  private readonly api = inject(ApiClient);
  private readonly completionWarning = inject(CompletionWarningService);
  private readonly appTitle = inject(AppTitleService);
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly sockets = inject(SocketService);
  private readonly offlineCache = inject(OfflineCacheService);
  private readonly notifications = inject(NotificationsService);
  private readonly recentBoards = inject(RecentBoardsService);
  private readonly workspaceService = inject(WorkspaceService);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly boardMirrors = inject(BoardMirrorsService);
  private readonly panelStack = inject(PanelStackService);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly shortcuts = inject(KeyboardShortcutsService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly listsEl = viewChild<BoardCanvasComponent>('listsEl');
  /** By template ref, not class, so the deferred Table stays out of the page's eager bundle. */
  protected readonly tableView = viewChild<BoardTableViewComponent>('tableView');
  // The views that hand their own controls to the page toolbar (hostRendersControls). Each is
  // deferred, so each query resolves once its view has loaded.
  protected readonly calendarView = viewChild<BoardCalendarViewComponent>('calendarView');
  protected readonly timelineView = viewChild<BoardTimelineViewComponent>('timelineView');
  protected readonly dependencyMap = viewChild<DependencyMapComponent>('dependencyMap');
  protected readonly workDoneView = viewChild<WorkDoneViewComponent>('workDoneView');
  protected readonly notesView = viewChild<NotesViewComponent>('notesView');
  protected readonly pageToolbar = viewChild<PageToolbarComponent>('boardToolbar');

  readonly boardId = input.required<string>();
  readonly cardId = input<string | undefined>();
  readonly lightboxAttachmentId = input<string | undefined>();
  readonly noteId = input<string | undefined>();
  /** Bound from the `view` query param, so it is whatever string the URL carried. */
  readonly view = input<string | undefined>();
  /**
   * Bound from the `compose` query param. The ⌘K palette sets `compose=card` when it sends the user
   * here from another page so the card composer opens as soon as the board is editable; the param
   * is then stripped so a reload or a shared link does not reopen it.
   */
  readonly compose = input<string | undefined>();
  readonly rememberedView = signal<ViewMode>("board");
  /** Resolved view mode: URL query param > localStorage > default board. */
  readonly effectiveView = computed<ViewMode>(() => {
    const view = this.requestedView();
    // Notes, the Timeline and Dependencies can be switched off for the workspace. A remembered view,
    // a `?view=` link or a live settings change then lands on the kanban instead of a view the
    // switch no longer offers.
    return this.viewAvailable(view) ? view : "board";
  });

  private viewAvailable(view: ViewMode): boolean {
    if (view === "notes") return this.state.notesEnabled();
    if (view === "timeline") return this.state.timelineEnabled();
    if (view === "dependencies") return this.state.dependenciesEnabled();
    return true;
  }
  private readonly requestedView = computed<ViewMode>(() => {
    const fromUrl = this.view();
    if (fromUrl === "table" || fromUrl === "board" || fromUrl === "notes" || fromUrl === "calendar" || fromUrl === "timeline" || fromUrl === "history" || fromUrl === "dependencies") return fromUrl;
    return this.rememberedView();
  });
  /**
   * Table renders its own export menu, so the board-level export button stands down rather than
   * offering the same action twice on one screen. Search and filtering do *not* branch on this any
   * more: the page toolbar owns both for every view, and the table is told to suppress its own.
   */
  readonly viewOwnsChrome = computed(() => this.effectiveView() === "table");

  /**
   * Every view keeps the query bar, so the header is the same height and shape everywhere. Notes
   * holds no cards, so there it searches notes, shows its Team / My notes scope and New note, and
   * has no card Filter or Completed.
   */
  readonly viewHasQueryBar = computed(() => true);

  /**
   * Above the phone width the views hand their own controls (a calendar's month, a timeline's zoom,
   * Work done's period, the notes scope) to the page toolbar's view-controls slot and their display
   * toggles to Display, so no view grows a third header row. On a phone those controls stay with
   * the view's content, where the toolbar's collapsed panel would hide something people page with.
   */
  readonly viewControlsHosted = computed(() => !this.phoneHeader());

  /** The note search, kept apart from the card search so switching views keeps each query whole. */
  readonly notesSearch = signal("");

  /** Phone header: whether the search row under the header is showing. */
  readonly phoneSearchOpen = signal(false);
  /** It stays while a query or a bulk selection would otherwise be invisible. */
  readonly phoneSearchShown = computed(() =>
    this.phoneSearchOpen() || !!this.searchInputValue() || !!this.notesSearch() || this.bulkSelectedCount() > 0);

  /** Only views with something to show in Display get the button; Table and Notes have none. */
  readonly displayMenuAvailable = computed(() => {
    const view = this.effectiveView();
    if (view === "board") return true;
    if (view === "table" || view === "notes") return false;
    return this.viewControlsHosted();
  });

  readonly completedMenuLabel = computed(() => this.hideCompleted()
    ? $localize`:Toolbar button - completed cards are hidden from the view; opens the completed menu:Completed: hidden`
    : $localize`:Toolbar button - recently completed cards show in the view; opens the completed menu:Completed: shown`);

  /** "Group: List", the same words as the board's and the table's grouping triggers. */
  readonly timelineGroupTriggerLabel = computed(() => {
    const groupBy = this.timelineGroupByState.groupBy();
    const name = groupBy === "none"
      ? GROUP_BY_OPTIONS.find((option) => option.value === "none")?.label
      : GROUP_BY_OPTIONS.find((option) => option.value === groupBy)?.label;
    return $localize`:Toolbar button showing the current grouping:Group: ${name ?? groupBy}:grouping:`;
  });

  /**
   * The view switch (Notes, Timeline and Dependencies drop out when the workspace has them off). Disabled as a set while the board loads — the switch stays mounted (it is
   * navigation) but has nothing to navigate within yet.
   */
  readonly viewOptions = computed<SegmentedOption<ViewMode>[]>(() => {
    const disabled = this.state.board() === null;
    const options: SegmentedOption<ViewMode>[] = [
      { id: "board", icon: "layout-kanban", label: VIEW_LABELS.board, shortLabel: $localize`:Short view switch label for the kanban view:Board`, disabled },
      { id: "table", icon: "table", label: VIEW_LABELS.table, shortLabel: $localize`:Short view switch label:Table`, disabled },
      { id: "calendar", icon: "calendar-week", label: VIEW_LABELS.calendar, shortLabel: $localize`:Short view switch label:Calendar`, disabled },
      { id: "timeline", icon: "chart-arrows", label: VIEW_LABELS.timeline, shortLabel: $localize`:Short view switch label for the Gantt-style view:Timeline`, disabled },
      { id: "dependencies", icon: "git-merge", label: VIEW_LABELS.dependencies, shortLabel: $localize`:Short view switch label for the view that maps which cards block which:Dependencies`, disabled },
      { id: "history", icon: "history", label: VIEW_LABELS.history, disabled },
      { id: "notes", icon: "notebook", label: $localize`:View switch label:Board Notes`, shortLabel: $localize`:Short view switch label:Notes`, disabled },
    ];
    return options.filter((option) => this.viewAvailable(option.id));
  });

  /**
   * Where lists are configured for this board. Lists are workspace-scoped, so a standard board sends
   * the admin to its workspace's settings; a standalone board owns its hidden workspace and has the
   * same page under its own URL.
   */
  readonly listsSettingsUrl = computed(() => {
    const board = this.state.board();
    if (!board) return null;
    return this.state.workspaceKind() === "board"
      ? `/b/${board.id}/settings/lists`
      : `/w/${board.workspaceId}/settings/lists`;
  });

  /** Board colour, falling back to the workspace accent: the board's accent token. */
  readonly boardAccentColor = computed(() => this.state.board()?.iconColor ?? this.workspaceAccentColor() ?? null);

  /** The board accent as a CSS colour, for the header's lead icon. */
  readonly boardIconColor = computed(() => {
    return glyphColor(this.boardAccentColor());
  });
  // Derived, not stored: the route's card id is its only source. As a signal fed by an effect it
  // also scheduled a second change-detection pass on every navigation for no reason.
  readonly openCardId = computed(() => this.cardId() ?? null);
  readonly showBackground = signal(false);
  readonly membersPopoverOpen = signal(false);
  readonly watcherPopoverOpen = signal(false);
  readonly skeletonCards = [1, 2, 3];

  // How many list columns to actually render; grows on horizontal scroll toward the right edge.
  private readonly listRenderCap = signal(INITIAL_LISTS_CAP);
  readonly renderedLists = computed(() => {
    const lists = this.state.visibleLists();
    const cap = this.listRenderCap();
    return lists.length > cap ? lists.slice(0, cap) : lists;
  });
  readonly hiddenListCount = computed(() => Math.max(0, this.state.visibleLists().length - this.listRenderCap()));

  private readonly hasHiddenLists = computed(() => this.hiddenListCount() > 0);
  /**
   * A template or host `(scroll)` binding marks the board page dirty on every scroll event, even
   * though the handler only ever matters near the right edge while columns are still hidden. Listen
   * natively and passively instead, and only while there is a column left to grow; a signal written
   * by the growth path still schedules its own render. Same pattern as the table's row slice.
   */
  private readonly listsScrollListener = effect((onCleanup) => {
    const el = this.listsEl()?.nativeElement;
    if (!el || !this.hasHiddenLists()) return;
    const onScroll = () => this.onListsScroll(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    onCleanup(() => el.removeEventListener("scroll", onScroll));
  });

  private onListsScroll(el: HTMLElement) {
    // Append columns ahead of idle horizontal traversal. During a gesture the scheduler defers
    // growth until release so it cannot expose a new column that CDK cannot receive a drop in.
    const remaining = el.scrollWidth - el.scrollLeft - el.clientWidth;
    this.scheduleListGrowthNearRightEdge(el, remaining <= GROW_NEAR_RIGHT_EDGE_PX);
  }

  private growListCap() {
    if (this.hiddenListCount() === 0) return;
    this.listRenderCap.update((cap) => cap + 1);
  }

  readonly searchInputValue = signal('');
  readonly searchQuery = signal('');
  readonly filterLabelIds = signal<string[]>([]);
  readonly filterMemberIds = signal<string[]>([]);
  // Restrict to cards in the selected lists (empty = all lists).
  readonly filterListIds = signal<string[]>([]);
  // Operator-based custom-field conditions covering all seven field types (see filter.util.ts).
  // Conditions AND together; multiple conditions on the same field are allowed.
  readonly filterCfConditions = signal<CfFilterCondition[]>([]);
  /** History-only event dimension, surfaced through the page's shared Filter panel. */
  readonly workDoneEventType = signal<WorkDoneEventType | null>(null);
  private readonly workDoneLayoutState = workDoneLayoutState("board");
  readonly workDoneLayout = this.workDoneLayoutState.layout;
  readonly workDoneLayoutOptions = this.workDoneLayoutState.options;
  /** Work done shows each card's tracked time, counted in its workspace's working hours. */
  readonly workDoneTimeZones = computed(() => {
    const workspaceId = this.state.board()?.workspaceId;
    return workspaceId ? new Map([[workspaceId, this.state.workspaceTimeZone()]]) : null;
  });

  setWorkDoneLayout(layout: WorkDoneLayout): void {
    this.workDoneLayoutState.setLayout(layout);
  }
  /** Map/Timeline/Steps, remembered per board like the rest of the Dependencies view's choices. */
  readonly dependencyLayoutState = dependencyLayoutState(() => `board:${this.boardId()}`);
  /** The Timeline's row grouping, in the query bar ahead of Filter like the Dependencies layout switch. */
  readonly timelineGroupByState = timelineGroupByState(() => `board:${this.boardId()}`);
  readonly timelineScope = computed<TimelineScheduleScope>(() => ({ boardId: this.boardId() }));
  readonly showUnreadOnly = signal(false);
  readonly showOverdueOnly = signal(false);
  readonly showInactiveOnly = signal(false);
  readonly showInProgressOnly = signal(false);
  /** Session-local drill-down selected from Board overview; composed with the normal filter bar. */
  readonly boardCardFilter = signal<BoardCardFilter | null>(null);
  /** Only cards in the viewer's own "Up next" queue (`viewerPriorityRanks`). */
  readonly showPrioritySetOnly = signal(false);
  /** Only cards the viewer has a pending reminder on (`NotificationsService.reminderFor`). */
  readonly showReminderSetOnly = signal(false);
  /** Only cards with at least one open blocker (`blockedByCount`, hidden blockers included). */
  readonly showBlockedOnly = signal(false);
  readonly hideCompleted = signal(false);
  readonly showArchived = signal(false);
  readonly completedFrom = signal("");
  readonly completedTo = signal("");
  readonly showCompleted = computed(() => !!this.completedFrom() || !!this.completedTo());
  readonly completedRangeLabel = computed(() => {
    const from = this.completedFrom();
    const to = this.completedTo();
    if (from && to) return $localize`:Completed date range:${formatCompletedRangeDate(from)}:from: – ${formatCompletedRangeDate(to)}:to:`;
    if (from) return $localize`:Completed date range with only a start:From ${formatCompletedRangeDate(from)}:date:`;
    if (to) return $localize`:Completed date range with only an end:Until ${formatCompletedRangeDate(to)}:date:`;
    return $localize`:Completed filter with no range chosen:Choose date range`;
  });
  readonly completedPanelOpen = signal(false);
  readonly bulkSelectedCardIds = signal<Set<string>>(new Set());
  readonly lastBulkSelectedCardId = signal<string | null>(null);
  readonly bulkMenuPoint = signal<{ x: number; y: number } | null>(null);
  readonly bulkCustomFieldsOpen = signal(false);
  readonly completedHistoryCard = signal<WireCardSummary | null>(null);
  /**
   * The viewer's own "Up next" queue positions, worn as rank pills on this board's tiles. The queue
   * is user-scoped and spans boards; this page only ever looks up its own card ids in the map, so
   * entries for other boards are simply never read. The shell-owned service supplies the same
   * live/offline queue used by the drawer and Home, without a second board-specific request.
   */
  readonly viewerPriorityRanks = inject(MyPrioritiesService).ranksByCardId;
  readonly workDoneRefreshVersion = signal(0);
  /** The header's single secondary-actions menu: display, background, export and mirrors. */
  readonly boardMenuOpen = signal(false);
  /**
   * Width lives here rather than in CSS so placement clamps against the box that is actually rendered;
   * a CSS-only override would leave the panel wider than the position it was aligned for. 240px fits
   * the longest mirror label without wrapping.
   */
  readonly boardMenuPlacement: AnchoredPanelPlacement = { align: "end", width: 240, gap: 4, minHeight: 90, maxHeight: 520 };
  readonly exportLoading = signal<"json" | "xlsx" | null>(null);
  /**
   * Per-board, per-device tile density. Compact hides the metadata rows (custom-field badges and the
   * description/checklist/comment indicators) so a lane shows more cards; title, labels, due date and
   * assignees stay because they are what people scan a lane for.
   */
  readonly compactCards = signal(false);
  readonly mirrorCreateOpen = signal(false);
  readonly mirrorsDialogOpen = signal(false);
  readonly mirrorCount = signal(0);
  readonly mirrorInboundCount = signal(0);
  readonly mirrorCanManage = signal(false);
  readonly mirrorRefreshVersion = signal(0);
  readonly mirrorMenuAvailable = computed(() =>
    this.state.canEditRole() && this.boardLinkingEnabled() && (this.boardSyncAvailable() || this.state.hasMirrorsAtHydration()));
  /**
   * Compact width ($bp-compact): the one-row phone header (menu, name with "Board view ▾" under it,
   * search, filter, bell). Everything else folds into the view menu, and row 2 collapses into the
   * header's search and filter icons (k-page-toolbar headerTriggers).
   */
  readonly phoneHeader = mediaQuerySignal("(max-width: 720px)");
  private readonly phoneViewMenu = viewChild<unknown, ElementRef<HTMLElement>>("phoneViewMenu", { read: ElementRef });
  /**
   * Where Board overview, Watch board and the background picker open on a phone. Their own triggers
   * are rows of the view menu there, leaving empty wrappers with no height, so a panel anchored to
   * one opened over the header.
   */
  readonly foldedPanelAnchor = computed(() => this.phoneHeader() ? this.phoneViewMenu()?.nativeElement ?? null : null);
  readonly boardSyncAvailable = computed(() => {
    if (!this.state.boardSyncAllowed()) return false;
    // The board-open value describes the board owner and is essential for guest boards. When the
    // current organisation owns the board, also consume live auth entitlements so a trial-expiry
    // event blocks creation without waiting for the route to reload.
    return this.state.workspaceClientId() !== this.auth.user()?.clientId || this.auth.boardSyncAllowed();
  });
  readonly mirrorCreateMode = computed<"outbound" | "inbound">(() => this.mirrorInboundCount() > 0 ? "inbound" : "outbound");
  readonly mirrorCreateBlocked = computed(() => !this.boardSyncAvailable() || (this.mirrorCreateMode() === "inbound" && !this.state.viewerIsWorkspaceAdmin()));
  readonly mirrorCreateLabel = computed(() => !this.boardSyncAvailable()
    ? $localize`:Disabled board menu item; Pro is a plan name:Board syncing requires Pro`
    : this.mirrorCreateMode() === "inbound"
      ? this.mirrorCreateBlocked()
        ? $localize`:Disabled board menu item:Only target administrators can add another source`
        : $localize`:Board menu item:Mirror another board into this board…`
      : $localize`:Board menu item:Mirror this board…`);
  readonly boardLinkingEnabled = this.state.boardLinkingEnabled;
  readonly manageMirrorsLabel = computed(() => {
    const count = this.mirrorCount();
    if (count === 0) return $localize`:Disabled board menu item:No board mirrors yet`;
    return icu($localize`:Board menu item:{count, plural, one {Manage # board mirror} other {Manage # board mirrors}}`, { count });
  });
  readonly currentUserId = computed(() => this.auth.user()?.id ?? null);
  readonly workspaceAccentColor = computed(() => this.workspaceService.accentColorForBoard(this.boardId()));
  readonly offlineTooltip = computed(() => this.state.canEdit() || this.state.online() ? null : $localize`You're offline - changes are paused`);
  readonly offlineCopyLabel = computed(() => {
    const cachedAt = this.offlineBoardCachedAt();
    return cachedAt ? $localize`:Toast; a relative time such as "5 minutes ago" follows:Offline copy from ${formatRelativeTime(cachedAt)}:time:` : "";
  });
  readonly offlineCopyPromptDelayMs = OFFLINE_COPY_PROMPT_DELAY_MS;

  // Assemble the individual filter signals into the single shape the shared filter bar consumes.
  // Board is single-board, so `boardIds` is always empty here.
  readonly filterValue = computed<FilterValue>(() => ({
    labelIds: this.filterLabelIds(),
    memberIds: this.filterMemberIds(),
    listIds: this.filterListIds(),
    boardIds: [],
    cfConditions: this.filterCfConditions(),
    showUnreadOnly: this.showUnreadOnly(),
    showOverdueOnly: this.showOverdueOnly(),
    showInactiveOnly: this.showInactiveOnly(),
    showInProgressOnly: this.showInProgressOnly(),
    showPrioritySetOnly: this.showPrioritySetOnly(),
    showReminderSetOnly: this.showReminderSetOnly(),
    showBlockedOnly: this.showBlockedOnly(),
  }));

  // Every non-archived custom field is filterable via the condition builder (all seven types).
  readonly filterableCustomFields = computed(() =>
    this.state.customFields().filter((field) => !field.archivedAt),
  );

  readonly sortedLabels = computed(() =>
    [...this.state.cardLabels()].sort(byPosition)
  );

  readonly sortedFilterMembers = computed(() => {
    const meId = this.currentUserId();
    return [...this.state.members()].sort((a, b) => {
      if (a.userId === meId) return -1;
      if (b.userId === meId) return 1;
      return a.displayName.localeCompare(b.displayName, appLocale());
    });
  });

  // Board membership is the access and assignment boundary. Do not merge in the workspace roster:
  // users who belong to the workspace but not this board must remain invisible here.
  readonly sortedBoardMembers = computed(() => this.sortMembersByRole(this.state.members()));
  /**
   * Whether the avatar stack renders at all. An admin always gets the trigger (it is how members are
   * added); everyone else only when there is somebody to show. Folded into one computed because the
   * header slot must be a single projectable root — see the NG8011 note in the template.
   */
  readonly headerMembersVisible = computed(
    () => this.state.board() !== null && (this.sortedBoardMembers().length > 0 || this.state.viewerIsWorkspaceAdmin()),
  );
  readonly headerMembers = computed(() => this.sortedBoardMembers().slice(0, 5));
  readonly headerMemberOverflow = computed(() => Math.max(0, this.sortedBoardMembers().length - this.headerMembers().length));
  readonly assignableMembers = computed(() => this.sortedBoardMembers());
  readonly membersButtonLabel = computed(() => {
    const count = this.sortedBoardMembers().length;
    return icu($localize`:Aria label on the board members button:{count, plural, one {# board member} other {# board members}}`, { count });
  });

  readonly filteredCardIds = computed<Set<string> | null>(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const keyMatch = /^([a-z][a-z0-9]{1,9})-([1-9][0-9]*)$/.exec(q);
    const historicalKeyNumber = keyMatch && this.state.workspaceCardKeyPrefixes().some((prefix) => prefix.toLowerCase() === keyMatch[1])
      ? Number(keyMatch[2])
      : null;
    const labelIds = this.filterLabelIds();
    const memberIds = this.filterMemberIds();
    const listIds = this.filterListIds();
    const conditions = this.filterCfConditions();
    const unreadOnly = this.effectiveView() !== "history" && this.showUnreadOnly();
    const overdueOnly = this.showOverdueOnly();
    const inactiveOnly = this.showInactiveOnly();
    const selectedFilter = this.boardCardFilter();
    const cardFilter = (!this.state.inProgressEnabled() && (selectedFilter === "inProgress" || selectedFilter === "inProgressTooLong"))
      || (!this.state.dependenciesEnabled() && (selectedFilter === "blocked" || selectedFilter === "atRisk")) ? null : selectedFilter;
    const inProgressOnly = this.state.inProgressEnabled() && this.showInProgressOnly();
    // Like overdue, ignored while viewing archived: archived cards are never in the live queue,
    // so applying it there would blank the archive rather than filter it.
    const prioritySetOnly = this.showPrioritySetOnly();
    const reminderSetOnly = this.showReminderSetOnly();
    const blockedOnly = this.state.dependenciesEnabled() && this.showBlockedOnly();
    const showArchived = this.showArchived();
    const hideCompleted = this.effectiveView() !== "history" && this.hideCompleted();
    if (!hideCompleted && !q && !labelIds.length && !memberIds.length && !listIds.length && !conditions.length && !unreadOnly && (!overdueOnly || showArchived) && (!inactiveOnly || showArchived) && (!inProgressOnly || showArchived) && (!prioritySetOnly || showArchived) && (!reminderSetOnly || showArchived) && (!blockedOnly || showArchived) && (!cardFilter || showArchived)) return null;
    const fieldsById = conditions.length ? this.state.customFieldsById() : null;
    const cfValuesByCard = conditions.length ? this.state.customFieldValuesByCardAndField() : null;
    const listSet = new Set(listIds);
    const labelFilterIds = new Set(labelIds);
    const memberFilterIds = new Set(memberIds);
    const priorityRanks = prioritySetOnly ? this.viewerPriorityRanks() : null;
    const labelIdsByCard = labelIds.length ? this.state.labelIdSetsByCard() : null;
    const assigneeIdsByCard = memberIds.length ? this.state.assigneeIdSetsByCard() : null;

    const matching = this.state.cards()
      .filter(c => showArchived ? !!c.archivedAt : !c.archivedAt)
      .filter(card => {
        if (hideCompleted && card.completedAt) return false;
        if (q && !card.title.toLowerCase().includes(q) && !card.key.toLowerCase().includes(q) && card.number !== historicalKeyNumber) return false;
        if (listSet.size && !listSet.has(card.listId)) return false;
        if (unreadOnly && this.notifications.cardUnreadCount(card.id) === 0) return false;
        if (labelIdsByCard && !this.hasAny(labelIdsByCard.get(card.id), labelFilterIds)) return false;
        if (assigneeIdsByCard && !this.hasAny(assigneeIdsByCard.get(card.id), memberFilterIds)) return false;
        if (!showArchived && overdueOnly && (card.completedAt || !isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone))) return false;
        // Inactivity only applies to live work: completed cards do not
        // become actionable again merely because their final update is older than the workspace inactivity window.
        if (!showArchived && inactiveOnly && (card.completedAt || !isCardInactive(card.updatedAt, Date.now(), this.state.inactiveCardsDays()))) return false;
        // Same rule as the work query's inProgressOnly: open work with a running stint.
        if (!showArchived && inProgressOnly && (card.completedAt || !card.inProgressSince)) return false;
        if (!showArchived && cardFilter) {
          if (card.completedAt) return false;
          if (cardFilter === "overdue" && !isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone)) return false;
          if (cardFilter === "blocked" && !blockedByCountOf(card)) return false;
          if (cardFilter === "atRisk" && !this.atRiskCardIds()?.has(card.id)) return false;
          if (cardFilter === "unassigned" && (this.state.assigneesByCard().get(card.id)?.length ?? 0) > 0) return false;
          if (cardFilter === "inactive" && !isCardInactive(card.updatedAt, Date.now(), this.state.inactiveCardsDays())) return false;
          if (cardFilter === "inProgress" && !isInProgressRunning(card)) return false;
          if (cardFilter === "inProgressTooLong" && !isInProgressTooLong(card, Date.now(), this.state.inProgressAlertDays())) return false;
        }
        // The queue drops completed cards (they take no rank), so this also hides the board's
        // recently-completed tiles — a done card no longer has a priority set, by definition.
        if (!showArchived && priorityRanks && !priorityRanks.has(card.id)) return false;
        // Pending only: a fired reminder is history, the same rule the tile's alarm uses.
        if (!showArchived && reminderSetOnly) {
          const reminder = this.notifications.reminderFor(card.id);
          if (!reminder || reminder.firedAt) return false;
        }
        // Completed cards are done whatever blocked them, so they drop out like other live-work filters.
        if (!showArchived && blockedOnly && (card.completedAt || !blockedByCountOf(card))) return false;
        if (fieldsById && cfValuesByCard && !matchesCfConditions(card.id, conditions, fieldsById, cfValuesByCard)) return false;
        return true;
      });
    return new Set(matching.map(c => c.id));
  });

  private readonly projectCardLanes = createSortedLaneProjection<AnyCard>();
  private readonly projectItemLanes = createLaneItemsProjection();
  readonly cardsByList = computed(() => {
    const grouped = this.projectCardLanes(this.activeCards());
    // Include empty live lists as drop targets, while retaining unchanged populated lane inputs.
    return new Map(this.state.visibleLists().map((list) => [list.id, grouped.get(list.id) ?? EMPTY_LANE_CARDS]));
  });

  readonly itemsByList = computed(() =>
    this.projectItemLanes(this.cardsByList(), this.state.separators()),
  );

  readonly activeCards = computed(() =>
    this.state.cards().filter((card) => this.showArchived() ? !!card.archivedAt : !card.archivedAt),
  );

  readonly overviewOpen = signal(false);
  private readonly cardTimingClock = signal(Date.now());
  // The height cap only guards very tall boards: the placement helper clamps to the viewport, so the
  // panel scrolls only when it really does not fit.
  readonly overviewPlacement: AnchoredPanelPlacement = { align: "end", gap: 6, width: 400, maxHeight: 900 };
  /**
   * The links behind the overview's At risk count, read from the dependency graph each time the
   * overview opens: a blocker may sit on another board, so the board's own cards cannot answer it.
   * Only blockers the viewer can see are in the graph, which is also all the Dependencies view judges.
   */
  private readonly dependencyRiskGraph = signal<{ boardId: string; edges: DependencyGraphEdge[]; cards: Map<string, DependencyGraphCard> } | null>(null);
  private dependencyRiskSeq = 0;

  /** This board's open cards at risk by the Dependencies view's rule; null until the graph loads. */
  readonly atRiskCardIds = computed<Set<string> | null>(() => {
    const graph = this.dependencyRiskGraph();
    if (!graph || graph.boardId !== this.boardId()) return null;
    const now = this.cardTimingClock();
    // Live board cards win over the graph's snapshot, so a due date or completion changed while the
    // overview is open moves the count without another read.
    const live = this.state.cardsById();
    const ids = new Set<string>();
    for (const edge of graph.edges) {
      if (edge.kind !== "blocks") continue;
      const dependent = live.get(edge.targetCardId);
      if (!dependent || ids.has(dependent.id)) continue;
      const blocker = live.get(edge.sourceCardId) ?? graph.cards.get(edge.sourceCardId);
      if (dependencyRisk(blocker, dependent, now)) ids.add(dependent.id);
    }
    return ids;
  });

  /**
   * Which cards are blocked, and by how many: a primitive that changes when a relation on this
   * board is added, removed or cleared (the realtime echo carries `blockedByCount`).
   */
  private readonly blockerSignature = computed(() => this.state.cards()
    .filter((card) => !card.archivedAt && blockedByCountOf(card) > 0)
    .map((card) => `${card.id}:${blockedByCountOf(card)}`)
    .join("|"));

  private async loadDependencyRisk(): Promise<void> {
    const boardId = this.boardId();
    const seq = ++this.dependencyRiskSeq;
    try {
      const graph = await this.api.post<DependencyGraphResponse>("/cards/dependency-graph", { boardId });
      if (seq !== this.dependencyRiskSeq) return;
      this.dependencyRiskGraph.set({ boardId, edges: graph.edges, cards: new Map(graph.cards.map((card) => [card.id, card])) });
    } catch {
      // The tile keeps its last answer (or stays unknown); the rest of the overview is local.
    }
  }

  readonly boardOverview = computed(() => {
    const now = this.cardTimingClock();
    const nowDate = new Date(now);
    const todayKey = localDateKey(nowDate);
    const nextWeek = localDateKey(addDays(nowDate, 7));
    const assigneesByCard = this.state.assigneesByCard();
    const inactiveDays = this.state.inactiveCardsDays();
    const alertDays = this.state.inProgressAlertDays();
    let total = 0;
    let active = 0;
    let overdue = 0;
    let dueSoon = 0;
    let blocked = 0;
    let unassigned = 0;
    let inactive = 0;
    let inProgress = 0;
    let inProgressTooLong = 0;
    const countsByList = new Map<string, number>();

    for (const card of this.state.cards()) {
      if (card.archivedAt) continue;
      total += 1;
      countsByList.set(card.listId, (countsByList.get(card.listId) ?? 0) + 1);
      if (card.completedAt) continue;
      active += 1;
      if (isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, nowDate)) overdue += 1;
      const due = card.dueDateLocalDate;
      if (due && due >= todayKey && due <= nextWeek) dueSoon += 1;
      // Open blockers only (blockedByCountOf), and a done card is not waiting on anything.
      if (blockedByCountOf(card) > 0) blocked += 1;
      if ((assigneesByCard.get(card.id)?.length ?? 0) === 0) unassigned += 1;
      if (isCardInactive(card.updatedAt, now, inactiveDays)) inactive += 1;
      // Open work with a running clock, and the part of it whose current stint is past the alert (the
      // amber clocks on the board; never while the workspace alert is 0).
      if (isInProgressRunning(card)) {
        inProgress += 1;
        if (isInProgressTooLong(card, now, alertDays)) inProgressTooLong += 1;
      }
    }

    // Counts support triage without inferring delivery status from card bookkeeping.
    const listCounts: StatusBarSegment[] = [];
    for (const list of this.state.visibleLists()) {
      const count = countsByList.get(list.id) ?? 0;
      if (count > 0) {
        listCounts.push({
          id: list.id,
          name: list.name,
          icon: list.icon || "list",
          color: list.color,
          count,
        });
      }
    }
    return {
      total,
      active,
      overdue,
      dueSoon,
      blocked,
      atRisk: this.atRiskCardIds()?.size ?? null,
      unassigned,
      inactive,
      inProgress,
      inProgressTooLong,
      listCounts,
    };
  });
  readonly boardFallbackTitle = BOARD_FALLBACK_TITLE;
  readonly viewOnlyHint = $localize`:Tooltip on the disabled New card button:You have view-only access to this board`;
  readonly newCardTooltip = $localize`:Tooltip on the New card button; C is its keyboard shortcut:New card · C`;
  toggleStar(boardName: string): void {
    if (!this.state.online()) return;
    void this.starredBoards.toggle(this.boardId(), boardName);
  }

  readonly boardWatchersLabel = $localize`:Button that opens the list of board watchers:Board watchers`;
  readonly watchBoardLabel = $localize`:Button that starts watching the board:Watch board`;
  readonly noListsAdminText = $localize`Lists are the columns cards move through, and every board in this workspace shares them. Add your first list to start capturing work.`;
  readonly noListsMemberText = $localize`Lists are the columns cards move through. A workspace admin needs to add some before cards can be created here.`;
  readonly columnsTooltip = computed(() => $localize`:Tooltip on the kanban grouping button; the grouping name follows:Columns: ${this.kanbanGroupByLabel()}:grouping:`);
  readonly inactiveCardsTooltip = computed(() => icu(
    $localize`:Tooltip on the Inactive count in the board overview:{days, plural, one {Show cards inactive for # day} other {Show cards inactive for # days}}`,
    { days: this.state.inactiveCardsDays() },
  ));

  readonly inProgressTooLongTooltip = computed(() => icu(
    $localize`:Tooltip on the Too long count in the board overview:{days, plural, one {Show cards in progress for more than # day} other {Show cards in progress for more than # days}}`,
    { days: this.state.inProgressAlertDays() },
  ));

  toggleOverview(): void {
    this.overviewOpen.update((open) => !open);
  }

  setBoardCardFilter(filter: BoardCardFilter | null): void {
    this.boardCardFilter.set(this.boardCardFilter() === filter ? null : filter);
  }

  // ─── Kanban grouping ────────────────────────────────────────────────────────
  //
  // The kanban's columns are the workspace's lists by default. Pick any other dimension and the
  // columns become that dimension's values, with a drop writing the value onto the card instead of
  // moving it between lists — grouping by assignee is what turns a drag into a reassignment,
  // grouping by a select field turns it into a status change.
  //
  // `k-list` and `k-board-group-column` never coexist: list grouping keeps the real list column,
  // with its separators, bulk menu, inline composer and real `lists.id` to POST against, none of
  // which a value bucket like "Alex" or "High" has an equivalent for.
  readonly kanbanGroupBy = signal<GroupBy>("list");

  /**
   * Dimensions offered on the board kanban. Cross-board dimensions are meaningless on one board and
   * "no grouping" would just be one very tall column, so neither is offered; URL fields are excluded
   * because their values are effectively unique per card, which is a column per card.
   */
  readonly kanbanGroupByOptions = computed<{ value: GroupBy; label: string; icon: string }[]>(() => [
    ...GROUP_BY_OPTIONS.filter((option) => option.value !== "none"),
    ...this.filterableCustomFields()
      .filter((field) => field.type !== "url")
      .map((field) => ({ value: `cf:${field.id}` as GroupBy, label: field.name, icon: field.icon || "forms" })),
  ]);

  /**
   * The selected dimension, falling back to lists when it no longer exists — a custom field can be
   * archived while a stored preference still names it, and the alternative is a board that silently
   * renders one undifferentiated column.
   */
  readonly effectiveKanbanGroupBy = computed<GroupBy>(() => {
    const selected = this.kanbanGroupBy();
    return this.kanbanGroupByOptions().some((option) => option.value === selected) ? selected : "list";
  });

  readonly kanbanGroupByLabel = computed(() =>
    this.kanbanGroupByOptions().find((option) => option.value === this.effectiveKanbanGroupBy())?.label ?? $localize`:Kanban column grouping with one column per list:List`
  );

  /**
   * The trigger's visible text and accessible name. The Table's own grouping message, reused rather
   * than a new one, so the two views' grouping triggers read the same ("Group: Status") and the label
   * names the control as a picker, not only its current value. The accessible name matters once the
   * header drops the label (is-tight), when the span is gone.
   */
  readonly kanbanGroupTriggerLabel = computed(() => $localize`:Toolbar button showing the current grouping:Group: ${this.kanbanGroupByLabel()}:grouping:`);

  readonly kanbanGroupByIcon = computed(() =>
    this.kanbanGroupByOptions().find((option) => option.value === this.effectiveKanbanGroupBy())?.icon ?? "layout-list"
  );

  readonly kanbanGrouped = computed(() => this.effectiveKanbanGroupBy() !== "list");

  /**
   * Whether to offer the toolbar's inline reset. Grouped *and* interactive: the stored preference is
   * restored before the board loads, and an × that cannot be clicked yet is just a wider button.
   */
  readonly kanbanGroupingResettable = computed(() => this.kanbanGrouped() && this.state.board() !== null);

  /**
   * Whether a drop into a column of this grouping can write a value.
   *
   * Due-date columns are buckets over ranges — there is no single date "This week" or "Overdue"
   * could mean — so they render as a read-only lens rather than guessing a date on the user's
   * behalf. Every other offered dimension maps a column to exactly one value.
   */
  readonly kanbanGroupingWritable = computed(() => {
    const mode = this.effectiveKanbanGroupBy();
    return mode !== "dueDate";
  });

  readonly kanbanGroups = computed<CardGroup[]>(() => {
    const mode = this.effectiveKanbanGroupBy();
    if (mode === "list") return [];
    const filtered = this.filteredCardIds();
    const cards = filtered ? this.activeCards().filter((card) => filtered.has(card.id)) : this.activeCards();
    return groupCards(cards, mode, "position", {
      lists: this.state.visibleLists(),
      labels: this.sortedLabels(),
      members: this.sortedFilterMembers(),
      customFields: this.state.customFields(),
      labelsByCard: this.state.labelsByCard(),
      assigneesByCard: this.state.assigneesByCard(),
      customFieldValuesByCardAndField: this.state.customFieldValuesByCardAndField(),
      currentUserId: this.currentUserId(),
      // A kanban column with no cards is the drop target for "give this card that value", so every
      // enumerable bucket has to render even when empty.
      includeEmptyGroups: true,
    });
  });

  readonly groupByMenuOpen = signal(false);
  // 560: at 320 the list stopped at "Branch" with half the screen free; the viewport still clamps it.
  readonly groupByMenuPlacement: AnchoredPanelPlacement = { align: "end", gap: 4, width: "measure", maxHeight: 560 };

  toggleGroupByMenu() {
    this.groupByMenuOpen.update((open) => !open);
  }

  setKanbanGroupBy(mode: GroupBy) {
    this.groupByMenuOpen.set(false);
    if (this.kanbanGroupBy() === mode) return;
    // Switching axis unmounts every column; a selection made against the old columns no longer
    // describes anything on screen.
    if (this.bulkSelectedCount() > 0) this.clearBulkSelection();
    this.kanbanGroupBy.set(mode);
    writeGroupBy(this.kanbanScopeKey(), mode);
  }

  /**
   * Distinct from the table's `board:<id>` scope on purpose: the two views answer different
   * questions and a user who groups a report by client should not find their board re-columned.
   */
  private kanbanScopeKey(): string {
    return `board:${this.boardId()}:kanban`;
  }
  readonly bulkSelectedCards = computed(() => {
    const selected = this.bulkSelectedCardIds();
    return this.state.cards().filter((card) => selected.has(card.id));
  });
  readonly bulkSelectedCardIdList = computed(() => Array.from(this.bulkSelectedCardIds()));
  readonly bulkSelectedCount = computed(() => this.bulkSelectedCardIds().size);
  readonly bulkMenuOpen = computed(() => Boolean(this.bulkMenuPoint()) && this.bulkSelectedCount() > 0);

  readonly isFiltered = computed(() =>
    Boolean(this.searchQuery().trim()) ||
    this.filterLabelIds().length > 0 ||
    this.filterMemberIds().length > 0 ||
    this.filterListIds().length > 0 ||
    this.filterCfConditions().length > 0 ||
    (this.effectiveView() !== "history" && this.showUnreadOnly()) ||
    this.showOverdueOnly() ||
    this.showInactiveOnly() ||
    this.showInProgressOnly() ||
    this.boardCardFilter() !== null ||
    this.showPrioritySetOnly() ||
    this.showReminderSetOnly() ||
    this.showBlockedOnly() ||
    this.showArchived() ||
    this.showCompleted()
  );
  readonly toolbarFilterActive = computed(() => {
    if (this.effectiveView() === "history") {
      return Boolean(this.searchQuery().trim()) || this.filterLabelIds().length > 0 || this.filterMemberIds().length > 0 || this.filterListIds().length > 0 || this.filterCfConditions().length > 0 || this.workDoneEventType() !== null;
    }
    return this.isFiltered();
  });
  readonly isWatchingBoard = computed(() => this.notifications.isWatchingBoard(this.boardId()));
  private readonly starredBoards = inject(StarredBoardsService);
  readonly isStarred = computed(() => this.starredBoards.isStarred(this.boardId()));
  readonly starBoardLabel = $localize`:Button that adds the board to the user's starred boards in the sidebar:Star board`;
  readonly unstarBoardLabel = $localize`:Button that removes the board from the user's starred boards:Unstar board`;
  readonly offlineBoardCachedAt = signal<string | null>(null);
  private filterLoadSeq = 0;
  /** The current route's serialized board refresh; a no-op once its board context is torn down. */
  private refreshBoard: (() => void) | null = null;
  /** Runs a refresh that was requested while a drop's write was in flight; see `dropWritesInFlight`. */
  private runQueuedRefresh: (() => void) | null = null;
  /**
   * Move requests from drops still awaiting their response. A refresh started meanwhile could read a
   * snapshot that predates the move's commit and put the card back where it was until the response
   * lands, so refreshes wait for the drop to settle. Realtime events held during the drag
   * (BoardSocketBridge) request their refresh right at the drop, which is exactly this window.
   */
  private dropWritesInFlight = 0;
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  private hasAny(values: Set<string> | undefined, filters: Set<string>): boolean {
    if (!values) return false;
    for (const id of filters) {
      if (values.has(id)) return true;
    }
    return false;
  }

  private sortMembersByRole(members: WireBoardMemberUser[]): WireBoardMemberUser[] {
    const roleRank: Record<WireBoardMemberUser["role"], number> = {
      admin: 0,
      editor: 1,
      member: 2,
      observer: 3,
    };
    return [...members].sort((a, b) => {
      const roleDelta = roleRank[a.role] - roleRank[b.role];
      if (roleDelta !== 0) return roleDelta;
      return a.displayName.localeCompare(b.displayName, appLocale());
    });
  }

  private pendingCacheSnapshot: Omit<OfflineBoardSnapshot, "boardId" | "cachedAt"> | null = null;
  private cacheSaveTimer: ReturnType<typeof setTimeout> | null = null;

  private flushPendingCacheSnapshot() {
    if (this.cacheSaveTimer !== null) clearTimeout(this.cacheSaveTimer);
    this.cacheSaveTimer = null;
    const snapshot = this.pendingCacheSnapshot;
    this.pendingCacheSnapshot = null;
    if (snapshot) this.saveBoardSnapshot(snapshot);
  }

  private saveCurrentBoardSnapshot() {
    const snapshot = this.state.snapshot();
    if (snapshot) this.saveBoardSnapshot(snapshot);
  }

  private saveBoardSnapshot(snapshot: Omit<OfflineBoardSnapshot, "boardId" | "cachedAt">) {
    void this.offlineCache.saveBoard(snapshot.board.id, snapshot).catch(() => undefined);
  }

  readonly skeletonLists = computed(() => {
    const lists = this.workspaceService.listsForBoard(this.boardId());
    const n = lists.length || 3;
    return Array.from({ length: n }, (_, i) => i);
  });

  // Live-collection resolution: the open card as it exists in state.cards(), with the
  // completed-history summary as a fallback for cards outside the active filter window.
  readonly openCardInCollection = computed<AnyCard | null>(() => {
    const id = this.openCardId();
    return id ? (this.state.cards().find((c) => c.id === id) ?? (this.completedHistoryCard()?.id === id ? this.completedHistoryCard() : null)) : null;
  });
  // Last-known summary of the open card, held so the modal stays mounted with data when a
  // background board refresh, filter change, or archive drops the card from the live collection.
  readonly openCardHeld = signal<AnyCard | null>(null);
  // Sticky modal: prefer the live-collection card; otherwise fall back to the held summary, but
  // only while the open card id is unchanged so we never render a stale different card. The modal
  // therefore never vanishes on a background refresh — it closes only on close() or a real
  // CARD_DELETED (see the socket handler below), matching the confirmed product decision.
  readonly openCard = computed<AnyCard | null>(() => {
    const fromCollection = this.openCardInCollection();
    if (fromCollection) return fromCollection;
    const held = this.openCardHeld();
    return held?.id === this.openCardId() ? held : null;
  });

  // Tracks the id the held summary belongs to, so the capture effect can drop a held card the moment
  // the open id changes — preventing a previous visit's summary from resurfacing when returning to an
  // id that is currently outside the live collection.
  private heldCardId: string | null = null;
  private listGrowthIdle: number | null = null;
  private listGrowthFrame: number | null = null;
  private listTitleResizeObserver: ResizeObserver | null = null;
  private observedListTitles = new Set<HTMLElement>();
  private lastListTitleSignature = "";
  private listTitleHeightFrame: number | null = null;
  private fieldWarmIdleId: number | null = null;
  private fieldWarmTimerId: ReturnType<typeof setTimeout> | null = null;
  private cardDragActive = false;
  private largeBoardClassApplied = false;

  /**
   * `k-board` owns the drag itself (snap release, edge auto-scroll, drop-target re-centring). Board
   * only has to pause the two things it layers on top and that are too expensive to run mid-drag:
   * staging further list columns, and re-measuring every list title.
   */
  onCardDragStateChanged(active: boolean) {
    this.cardDragActive = active;
    const el = this.listsEl()?.nativeElement;
    if (active) {
      // Do not mount every remaining list during CDK's latency-critical drag-start turn.
      // CDK has already snapshotted its receiving siblings at this point, so those newly
      // mounted targets cannot receive the current drag and only delay the first preview frame.
      this.cancelScheduledListGrowth();
      if (this.listTitleHeightFrame !== null) {
        window.cancelAnimationFrame(this.listTitleHeightFrame);
        this.listTitleHeightFrame = null;
      }
    } else if (el) {
      this.scheduleListTitleHeightSync(el);
    }
  }

  /** Edge auto-scroll reached the right of the canvas: stage the next list column before it lands. */
  onEdgeScrolledRight() {
    const el = this.listsEl()?.nativeElement;
    if (el) this.scheduleListGrowthNearRightEdge(el, true);
  }

  ngOnDestroy() {
    if (this.cacheSaveTimer !== null) clearTimeout(this.cacheSaveTimer);
    this.cacheSaveTimer = null;
    this.pendingCacheSnapshot = null;
    if (!this.offlineBoardCachedAt()) this.saveCurrentBoardSnapshot();
    document.removeEventListener("click", this.handleDocumentClick);
    document.removeEventListener("keydown", this.handleDocumentKeydown);
    document.removeEventListener("keydown", this.handleSelectionEscape, true);
    window.removeEventListener(NEW_CARD_EVENT, this.handlePaletteNewCard);
    this.clearSearchDebounce();
    this.cancelScheduledListGrowth();
    this.cancelScheduledFieldWarm();
    this.stopListTitleHeightSync();
    this.setLargeBoardClass(false);
    this.workspaceService.setActiveAccentColor(null);
  }

  private setLargeBoardClass(active: boolean) {
    if (this.largeBoardClassApplied === active) return;
    this.largeBoardClassApplied = active;
    document.body.classList.toggle("is-large-board", active);
  }

  private startListTitleHeightSync(el: HTMLElement) {
    this.stopListTitleHeightSync();
    this.listTitleResizeObserver = new ResizeObserver(() => this.scheduleListTitleHeightSync(el));
    this.observeListTitles(el);
    this.scheduleListTitleHeightSync(el);
  }

  private observeListTitles(el: HTMLElement) {
    const observer = this.listTitleResizeObserver;
    if (!observer) return;
    // Only (un)observe titles that came or went. Observing an element afresh always delivers one
    // resize notification, so re-observing every title on each sync would schedule the next sync
    // from inside this one and re-measure every frame for as long as the board is open.
    const current = new Set(this.listTitleEls(el));
    for (const title of this.observedListTitles) {
      if (!current.has(title)) observer.unobserve(title);
    }
    for (const title of current) {
      if (!this.observedListTitles.has(title)) observer.observe(title);
    }
    this.observedListTitles = current;
  }

  private scheduleListTitleHeightSync(el: HTMLElement) {
    // CDK mutates classes/placeholders continuously while dragging. Re-measuring every list title
    // in response to those mutations creates long layout tasks on large boards; title heights do
    // not need to change until the drag settles.
    if (this.cardDragActive) return;
    if (this.listTitleHeightFrame !== null) return;
    this.listTitleHeightFrame = window.requestAnimationFrame(() => {
      this.listTitleHeightFrame = null;
      this.observeListTitles(el);
      this.syncListTitleHeight(el);
    });
  }

  private syncListTitleHeight(el: HTMLElement) {
    const titles = this.listTitleEls(el);
    if (titles.length === 0) return;
    // Batch all width reads before writing any DOM nodes, then measure all clones in a single
    // offscreen container so N lists cause 1 reflow instead of N forced synchronous layouts.
    const widths = titles.map((title) => title.getBoundingClientRect().width);
    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    probe.style.inset = "0 auto auto 0";
    const clones: HTMLElement[] = [];
    for (let i = 0; i < titles.length; i += 1) {
      const width = widths[i]!;
      if (width === 0) continue;
      const clone = titles[i]!.cloneNode(true) as HTMLElement;
      clone.style.minHeight = "0";
      clone.style.height = "auto";
      clone.style.width = `${width}px`;
      probe.appendChild(clone);
      clones.push(clone);
    }
    if (clones.length === 0) return;
    document.body.appendChild(probe);
    let maxHeight = 0;
    for (const clone of clones) {
      const height = clone.getBoundingClientRect().height;
      if (height > maxHeight) maxHeight = height;
    }
    probe.remove();
    if (maxHeight > 0) el.style.setProperty("--list-title-height", `${Math.ceil(maxHeight)}px`);
  }

  private listTitleEls(el: HTMLElement): HTMLElement[] {
    return Array.from(el.querySelectorAll<HTMLElement>("k-list .list-header h3"));
  }

  private stopListTitleHeightSync() {
    if (this.listTitleHeightFrame !== null) {
      window.cancelAnimationFrame(this.listTitleHeightFrame);
      this.listTitleHeightFrame = null;
    }
    this.listTitleResizeObserver?.disconnect();
    this.listTitleResizeObserver = null;
    this.observedListTitles = new Set();
    this.lastListTitleSignature = "";
    this.listsEl()?.nativeElement.style.removeProperty("--list-title-height");
  }

  private scheduleFieldWarm() {
    this.cancelScheduledFieldWarm();
    const run = () => {
      this.fieldWarmIdleId = null;
      this.fieldWarmTimerId = null;
      this.ensureCustomFieldValuesLoaded();
    };
    if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      this.fieldWarmIdleId = window.requestIdleCallback(run, { timeout: 3000 });
    } else {
      this.fieldWarmTimerId = setTimeout(run, 1000);
    }
  }

  private cancelScheduledFieldWarm() {
    if (this.fieldWarmIdleId !== null && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(this.fieldWarmIdleId);
      this.fieldWarmIdleId = null;
    }
    if (this.fieldWarmTimerId !== null) {
      clearTimeout(this.fieldWarmTimerId);
      this.fieldWarmTimerId = null;
    }
  }

  private scheduleListGrowthNearRightEdge(el: HTMLElement, urgent = false) {
    if (this.hiddenListCount() === 0) return;
    // Upgrade an idle preload to the next animation frame if fast scrolling reaches the urgent zone.
    if (urgent && this.listGrowthIdle !== null) {
      window.cancelIdleCallback(this.listGrowthIdle);
      this.listGrowthIdle = null;
    }
    if (this.listGrowthIdle !== null || this.listGrowthFrame !== null) return;
    const remaining = el.scrollWidth - el.scrollLeft - el.clientWidth;
    if (remaining > PRELOAD_NEAR_RIGHT_EDGE_PX) return;

    const grow = () => {
      if (this.hiddenListCount() === 0) return;
      const currentRemaining = el.scrollWidth - el.scrollLeft - el.clientWidth;
      if (currentRemaining > PRELOAD_NEAR_RIGHT_EDGE_PX) return;
      this.growListCap();

      // Angular renders the new column after the signal update. Recheck layout on the next frame
      // and keep staging columns only while the user remains close to the rendered edge.
      this.listGrowthFrame = window.requestAnimationFrame(() => {
        this.listGrowthFrame = null;
        this.scheduleListGrowthNearRightEdge(el);
      });
    };

    if (urgent || typeof window.requestIdleCallback !== "function") {
      this.listGrowthFrame = window.requestAnimationFrame(() => {
        this.listGrowthFrame = null;
        grow();
      });
      return;
    }

    this.listGrowthIdle = window.requestIdleCallback(() => {
      this.listGrowthIdle = null;
      grow();
    }, { timeout: LIST_GROWTH_IDLE_TIMEOUT_MS });
  }

  private cancelScheduledListGrowth() {
    if (this.listGrowthIdle !== null) {
      window.cancelIdleCallback(this.listGrowthIdle);
      this.listGrowthIdle = null;
    }
    if (this.listGrowthFrame !== null) {
      window.cancelAnimationFrame(this.listGrowthFrame);
      this.listGrowthFrame = null;
    }
  }

  constructor() {
    // The overview's At risk count reads the dependency graph on open, and again whenever a
    // relation on this board changes while it stays open. Keyed on primitives only.
    effect(() => {
      // The dependency map endpoint is closed while the workspace has dependencies switched off.
      if (!this.overviewOpen() || !this.state.dependenciesEnabled()) return;
      this.boardId();
      this.blockerSignature();
      untracked(() => void this.loadDependencyRisk());
    });
    effect(() => {
      if (this.state.inProgressEnabled()) return;
      this.showInProgressOnly.set(false);
      const filter = this.boardCardFilter();
      if (filter === "inProgress" || filter === "inProgressTooLong") this.boardCardFilter.set(null);
    });
    // Page-level shortcuts. They win over the shell's while this page is mounted and unregister with
    // it, so the sheet shows them only on a board. Guarded on a loaded board so nothing fires on the
    // skeleton.
    const ready = () => this.state.board() !== null;
    const views: [string, ViewMode, string][] = [
      ["1", "board", VIEW_LABELS.board],
      ["2", "table", VIEW_LABELS.table],
      ["3", "calendar", VIEW_LABELS.calendar],
      ["4", "history", VIEW_LABELS.history],
      ["5", "notes", $localize`:Keyboard shortcut that switches to the notes view:Board notes`],
      // After Notes rather than beside Calendar, so the digits people already know keep their views.
      ["6", "dependencies", VIEW_LABELS.dependencies],
      ["7", "timeline", VIEW_LABELS.timeline],
    ];
    this.shortcuts.registerAll($localize`:Keyboard shortcut group heading:Board`, [
      { keys: "c", label: $localize`:Keyboard shortcut:New card`, when: () => ready() && this.state.canEdit() && this.effectiveView() !== "notes" && !this.showArchived(), run: () => this.openComposer() },
      { keys: "/", label: $localize`:Keyboard shortcut:Search cards`, when: () => ready() && this.viewHasQueryBar(), run: () => this.focusCardSearch() },
      ...views.map(([key, mode, label]) => ({ keys: key, label, when: () => ready() && this.viewAvailable(mode), run: () => this.setView(mode) })),
      { keys: "w", label: $localize`:Keyboard shortcut:Board watchers`, when: ready, run: () => this.toggleBoardWatcherPopover() },
      { keys: "shift+d", label: $localize`:Keyboard shortcut:Toggle compact cards`, when: () => ready() && this.effectiveView() === "board", run: () => this.toggleCompactCards() },
      // Same keys as the open card's list step (card-detail.component.ts). They stand down while a card
      // dialog is open, so there the card's own binding wins; here they act on the bulk selection.
      { keys: ">", label: $localize`:Keyboard shortcut description:Move selected cards to the next list`, when: () => this.canStepSelection(), run: () => void this.moveSelectionToAdjacentList(1) },
      { keys: "<", label: $localize`:Keyboard shortcut description:Move selected cards to the previous list`, when: () => this.canStepSelection(), run: () => void this.moveSelectionToAdjacentList(-1) },
    ], this.destroyRef);
    document.addEventListener("click", this.handleDocumentClick);
    document.addEventListener("keydown", this.handleDocumentKeydown);
    document.addEventListener("keydown", this.handleSelectionEscape, true);
    window.addEventListener(NEW_CARD_EVENT, this.handlePaletteNewCard);
    effect(() => {
      if (this.compose() !== "card" || !ready()) return;
      // canEdit also needs the socket, which connects a beat after the board renders, so wait for it
      // rather than consuming the param on the skeleton and opening nothing. A viewer-only role can
      // never satisfy it: strip the param and leave the composer closed.
      if (this.state.canEditRole() && !this.state.canEdit()) return;
      // Read before the replace below, which starts a history entry without it.
      const title = (history.state as Record<string, unknown> | null)?.[COMPOSE_TITLE_STATE];
      void this.router.navigate([], { queryParams: { compose: null }, queryParamsHandling: "merge", replaceUrl: true });
      untracked(() => this.openComposer(typeof title === "string" && title ? { title } : null));
    });
    effect((onCleanup) => {
      if (!this.overviewOpen()) return;
      // A computed cannot observe time passing. Refresh while the panel is open so due/inactivity
      // boundaries change the assessment without requiring an unrelated card mutation.
      this.cardTimingClock.set(Date.now());
      const timer = window.setInterval(() => this.cardTimingClock.set(Date.now()), 60_000);
      onCleanup(() => window.clearInterval(timer));
    });
    effect((onCleanup) => {
      // Re-measure list titles whenever the kanban scroller mounts or rendered list headers change.
      const el = this.listsEl()?.nativeElement;
      if (!el) return;
      this.startListTitleHeightSync(el);
      onCleanup(() => this.stopListTitleHeightSync());
    });

    effect(() => {
      const el = this.listsEl()?.nativeElement;
      // Track what each rendered title shows (name, icon, in-progress marker, count width) so
      // re-measurement runs when a title's content changes rather than via a board-wide subtree
      // MutationObserver that fires on every card/popover/drag DOM mutation. Titles carry the shared
      // min-height, so the ResizeObserver alone never sees a title shrink. Filters change the counts
      // a title shows, so they re-measure too.
      const inProgressEnabled = this.state.inProgressEnabled();
      const cardsByList = this.cardsByList();
      const filteredIds = this.filteredCardIds();
      // Count what the header shows (k-list's cardCount): the lane's cards that pass the filter.
      const shownCount = (listId: string): number => {
        const cards = cardsByList.get(listId) ?? [];
        if (!filteredIds) return cards.length;
        let count = 0;
        for (const card of cards) if (filteredIds.has(card.id)) count++;
        return count;
      };
      const listSignature = this.renderedLists()
        .map((list) => `${list.id}:${list.name}:${list.icon ?? ""}:${inProgressEnabled && list.inProgress ? 1 : 0}:${String(shownCount(list.id)).length}`)
        .join("|");
      // Card events re-run this effect constantly; only an actual title change is worth a re-measure.
      if (!el || !listSignature || listSignature === this.lastListTitleSignature) return;
      this.lastListTitleSignature = listSignature;
      this.scheduleListTitleHeightSync(el);
    });

    effect(() => {
      // Large seeded/imported boards have hundreds of mounted cards; hover shadows/transitions and
      // broad selector invalidation are noticeable when sweeping across cards. The body class lets
      // global CSS choose cheaper hover/drag affordances only for those boards.
      this.setLargeBoardClass(this.state.visibleLists().length > 20 || this.activeCards().length > 300);
    });

    effect(() => {
      const boardTitle = this.state.board()?.name ?? BOARD_FALLBACK_TITLE;
      const cardTitle = this.openCard()?.title;
      if (cardTitle) this.appTitle.set(cardTitle, boardTitle);
      else this.appTitle.set(boardTitle);
    });

    effect(() => {
      const boardId = this.boardId();
      const linkingEnabled = this.state.boardLinkingEnabled();
      // Route input binding can publish the next id one effect cycle before the board lifecycle
      // clears the previous hydration. Never apply the previous board's mirror hint to the new id.
      const hydratedBoardId = this.state.board()?.id;
      // Cached hydration is display-only until the live open succeeds. Waiting avoids issuing the
      // same status request once for IndexedDB and again for the authoritative server payload.
      const showingCachedBoard = this.offlineBoardCachedAt() !== null;
      if (hydratedBoardId !== boardId || showingCachedBoard || !linkingEnabled || !this.state.hasMirrorsAtHydration()) {
        this.mirrorCount.set(0);
        this.mirrorInboundCount.set(0);
        this.mirrorCanManage.set(false);
        return;
      }
      void this.refreshMirrorStatus(boardId);
    });

    // Capture the last-known summary of the open card while it still resolves from the live
    // collection. Reads only openCardInCollection (never openCardHeld), so there is no feedback loop.
    effect(() => {
      const id = this.openCardId();
      const resolved = this.openCardInCollection();
      // Drop any held summary when the open id changes, before capturing the new one. Without this,
      // navigating A → (unavailable) B → A while A stays outside the collection would resurrect A's
      // stale summary from the first visit. A same-id background refresh keeps the held card (sticky).
      if (id !== this.heldCardId) {
        this.heldCardId = id;
        this.openCardHeld.set(null);
      }
      if (resolved) this.openCardHeld.set(resolved);
    });

    effect(() => {
      this.state.assignableMembers.set(this.assignableMembers());
    });

    // Prune the bulk selection down to rows that are still on screen.
    //
    // `activeCards()` is the trigger and is read tracked, but the selection is read inside
    // `untracked`: this effect *writes* that signal, and a tracked read scheduled a second, always
    // no-op pass on every prune. Reading the selection first also means the Set over every card is
    // only built when something is actually selected — previously it was rebuilt over all 1,000+
    // cards on every realtime card event and every search keystroke, then thrown away.
    effect(() => {
      const cards = this.activeCards();
      untracked(() => this.pruneBulkSelection(cards));
    });

    effect((onCleanup) => {
      const value = this.searchInputValue();
      const timer = setTimeout(() => this.searchQuery.set(value), SEARCH_DEBOUNCE_MS);
      this.searchDebounceTimer = timer;
      onCleanup(() => {
        clearTimeout(timer);
        if (this.searchDebounceTimer === timer) this.searchDebounceTimer = null;
      });
    });

    effect(() => {
      const board = this.state.board();
      if (!board) {
        this.membersPopoverOpen.set(false);
      }
    });

    effect(() => {
      const remembered = readViewMode(`board:${this.boardId()}`);
      this.rememberedView.set(remembered === "table" || remembered === "notes" || remembered === "calendar" || remembered === "timeline" || remembered === "history" || remembered === "dependencies" ? remembered : "board");
    });

    effect(() => {
      // Re-read per board: the grouping is a property of this board's kanban, not of the session.
      // A stored value naming an archived field is tolerated here and normalised by
      // `effectiveKanbanGroupBy`, so the preference survives a field being restored.
      const stored = readGroupBy(this.kanbanScopeKey());
      this.kanbanGroupBy.set(stored ?? "list");
      this.compactCards.set(readCompactCards(this.kanbanScopeKey()));
    });

    effect(() => {
      const board = this.state.board();
      const color = board
        ? (board.iconColor ?? this.workspaceService.accentColorForBoard(board.id))
        : null;
      applyAccentScope(this.el.nativeElement.style, color);
      this.workspaceService.setActiveAccentColor(color);
    });

    effect(() => {
      const snapshot = this.state.snapshot();
      if (!snapshot || this.offlineBoardCachedAt()) {
        // Access revocation clears state; never flush a pending copy after that boundary.
        this.pendingCacheSnapshot = null;
        if (this.cacheSaveTimer !== null) clearTimeout(this.cacheSaveTimer);
        this.cacheSaveTimer = null;
        return;
      }
      if (this.pendingCacheSnapshot && this.pendingCacheSnapshot.board.id !== snapshot.board.id) {
        untracked(() => this.flushPendingCacheSnapshot());
      }
      this.pendingCacheSnapshot = snapshot;
      // A fixed window coalesces bursts without starving storage on a continuously active board.
      this.cacheSaveTimer ??= setTimeout(() => untracked(() => this.flushPendingCacheSnapshot()), 250);
    });

    // Filters, Table columns, and export need every field's values, not just the
    // showOnCard ones inlined at board open, so load the full set the moment one is engaged.
    effect(() => {
      // Hidden (showOnCard=false) fields aren't inlined at board open, so load the full value set
      // whenever Table is active or a CF condition is active — otherwise a condition on a hidden
      // field would wrongly hide cards while its values are absent. Adding a condition in the
      // filter bar seeds it with an operand-less (inactive) operator, so this fires in time before it
      // can affect matching.
      // Grouping the kanban by a custom field needs the same full set: a hidden field's values are
      // absent at board open, so every card would otherwise pile into the "no value" column.
      const needed = this.effectiveView() === "table"
        || this.filterCfConditions().length > 0
        || this.kanbanGroupBy().startsWith("cf:");
      if (needed) this.ensureCustomFieldValuesLoaded();
    });

    // If the rendered list columns don't overflow the viewport there's no horizontal scroll to
    // trigger growth, so on a very wide screen keep revealing lists until they fill the strip or
    // all are shown. rAF reads layout after paint; growing re-runs this effect until settled.
    effect(() => {
      this.renderedLists();
      if (this.hiddenListCount() === 0) return;
      const el = this.listsEl()?.nativeElement;
      if (!el) return;
      untracked(() => requestAnimationFrame(() => {
        if (this.hiddenListCount() > 0 && el.scrollWidth <= el.clientWidth) this.scheduleListGrowthNearRightEdge(el, true);
      }));
    });

    effect((onCleanup) => {
      const boardId = this.boardId();
      // Filter reloads belong to this route context too. A late response from the previous board
      // must never hydrate its cards or persist them under the newly selected board's cache key.
      ++this.filterLoadSeq;
      // Token renewal replaces the user object after an idle tab resumes. Only a change of
      // viewer identity should restart this lifecycle and clear the board and local UI state.
      const viewerUserId = this.currentUserId();
      let cancelled = false;
      let hydrated = false;
      let joinedOnce = false;
      let initialLoadFinished = false;
      let refreshInFlight = false;
      let refreshQueued = false;
      let pageViewCaptured = false;
      const completed = readCompletedFilter(`board:${boardId}`);
      // Search stays session-local; label/member/list/CF/unread/overdue/inactive filters are sticky per board
      // (restored here, persisted by the effect below), and the completed range keeps its own key.
      const saved = readFilters(`board:${boardId}`);
      this.setSearchQuery("");
      this.filterLabelIds.set(saved?.labelIds ?? []);
      this.filterMemberIds.set(saved?.memberIds ?? []);
      this.filterListIds.set(saved?.listIds ?? []);
      this.filterCfConditions.set(saved?.cfConditions ?? []);
      this.showUnreadOnly.set(saved?.showUnreadOnly ?? false);
      this.showOverdueOnly.set(saved?.showOverdueOnly ?? false);
      this.showInactiveOnly.set(saved?.showInactiveOnly ?? false);
      this.showInProgressOnly.set(saved?.showInProgressOnly ?? false);
      this.boardCardFilter.set(null);
      this.showPrioritySetOnly.set(saved?.showPrioritySetOnly ?? false);
      this.showReminderSetOnly.set(saved?.showReminderSetOnly ?? false);
      this.showBlockedOnly.set(saved?.showBlockedOnly ?? false);
      this.hideCompleted.set(!completed && (saved?.hideCompleted ?? false));
      this.showArchived.set(false);
      this.membersPopoverOpen.set(false);
      this.completedFrom.set(completed?.from ?? "");
      this.completedTo.set(completed?.to ?? "");
      const completedFrom = completed?.from ?? "";
      const completedTo = completed?.to ?? "";
      const includeArchived = untracked(() => this.showArchived());
      this.cancelScheduledListGrowth();
      this.listRenderCap.set(INITIAL_LISTS_CAP);
      this.state.clear();
      const socket = this.sockets.connect();

      const refreshAgentRuns = () => {
        // Socket events maintain badges while connected; snapshots seed them and recover missed
        // starts/ends after an outage. Keep this request off routine board refreshes.
        void this.api.get<{ runs: WireAgentRun[] }>(`/boards/${boardId}/agent-runs`)
          .then((payload) => { if (!cancelled) this.state.setBoardLiveAgentRuns(payload.runs); })
          .catch(() => undefined);
      };
      const applyBoard = (data: Awaited<ReturnType<typeof this.loadBoard>>) => {
        if (cancelled) return;
        this.state.hydrate(data);
        if (!pageViewCaptured && data.workspaceClientId) {
          // The authorised payload carries the board owner's org, not a cross-org guest's home org.
          this.analytics.pageCurrentRoute(data.workspaceClientId);
          pageViewCaptured = true;
        }
        this.offlineBoardCachedAt.set(null);
        hydrated = true;
        this.saveCurrentBoardSnapshot();
        // Warm omitted field values when idle so switching views remains useful offline without
        // competing with initial board paint.
        this.scheduleFieldWarm();
      };
      const applyCachedBoard = (snapshot: OfflineBoardSnapshot) => {
        if (cancelled) return;
        this.state.restoreSnapshot(snapshot);
        if (!pageViewCaptured && snapshot.workspaceClientId) {
          this.analytics.pageCurrentRoute(snapshot.workspaceClientId);
          pageViewCaptured = true;
        }
        this.offlineBoardCachedAt.set(snapshot.cachedAt);
        hydrated = true;
      };
      const handleRevokedAccess = (error: unknown) => {
        if (!(error instanceof ApiError) || (error.status !== 403 && error.status !== 404)) return false;
        // Cached content is an offline fallback, never an authorization fallback. A definitive
        // access denial invalidates every local copy before leaving the route.
        this.state.clear();
        this.workspaceService.removeBoard(boardId);
        void this.offlineCache.revokeBoardAccess(boardId).catch(() => undefined);
        if (!cancelled) void this.router.navigateByUrl("/");
        return true;
      };
      const refreshBoard = () => {
        if (cancelled) return;
        if (!hydrated) return;
        if (refreshInFlight || this.dropWritesInFlight > 0) {
          refreshQueued = true;
          return;
        }
        refreshQueued = false;
        refreshInFlight = true;
        // A refresh's GET snapshot can predate a card mutation confirmed locally while it was in
        // flight (the create/move/rename race a reconnect-triggered refresh). Capture the local
        // revision now; if it advances before the response applies, queue one more serialized
        // refresh so we converge on server truth instead of leaving stale data on screen.
        const seqBeforeFetch = this.state.cardMutationSeq();
        void this.loadBoard(
          boardId,
          false,
          untracked(() => this.showArchived()),
          false,
          untracked(() => this.completedFrom()),
          untracked(() => this.completedTo()),
        )
          .then((data) => {
            applyBoard(data);
            if (this.state.cardMutationSeq() !== seqBeforeFetch) refreshQueued = true;
          })
          .catch((error: unknown) => {
            handleRevokedAccess(error);
          })
          .finally(() => {
            refreshInFlight = false;
            if (refreshQueued) {
              refreshQueued = false;
              refreshBoard();
            }
          });
      };
      const recoverBoard = () => {
        refreshAgentRuns();
        refreshBoard();
      };
      this.refreshBoard = refreshBoard;
      this.runQueuedRefresh = () => {
        if (refreshQueued) refreshBoard();
      };

      this.clearBulkSelection();
      void this.offlineCache.loadBoard(boardId)
        .then((cached) => {
          if (cached && !hydrated) applyCachedBoard(cached);
        })
        .catch(() => undefined);

      refreshAgentRuns();
      void this.loadBoard(boardId, false, includeArchived, true, completedFrom, completedTo).then(applyBoard).catch(async (error: unknown) => {
        if (handleRevokedAccess(error)) return;
        if (hydrated) return;
        const cached = await this.offlineCache.loadBoard(boardId).catch(() => null);
        if (cached) {
          applyCachedBoard(cached);
          return;
        }
        if (!cancelled) void this.router.navigateByUrl("/");
      }).finally(() => { initialLoadFinished = true; });

      const detach = this.socketBridge.attach(socket, boardId, {
        viewerUserId,
        onJoined: () => {
          if (!joinedOnce) {
            joinedOnce = true;
            // A cold offline start has never joined a room: its first successful join must
            // refresh the restored snapshot too.
            if (!initialLoadFinished || !this.offlineBoardCachedAt()) return;
          }
          recoverBoard();
        },
        onDesync: recoverBoard,
        onWorkDoneChanged: () => this.workDoneRefreshVersion.update((version) => version + 1),
        onBoardMirrorsChanged: () => {
          // The event contains the full mirror for consumers that need it; this page intentionally
          // reloads the small status count and dialog collections to converge after any remote edit.
          this.mirrorRefreshVersion.update((version) => version + 1);
          void this.refreshMirrorStatus(boardId);
        },
      });
      const onDeleted: ServerToClientEvents["board:deleted"] = ({ boardId: deletedId }) => {
        if (deletedId === boardId) void this.router.navigateByUrl("/");
      };
      const onWorkspaceDeleted: ServerToClientEvents["workspace:deleted"] = ({ workspaceId }) => {
        if (workspaceId === this.state.board()?.workspaceId) void this.router.navigateByUrl("/");
      };
      const onWorkspaceMemberUpdated: ServerToClientEvents["workspace:member:updated"] = ({ workspaceId, member }) => {
        if (workspaceId !== this.state.board()?.workspaceId || member.userId !== this.auth.user()?.id) return;
        // Workspace admin changes alter effective access to every board. Re-open this board against
        // the server so promotion gains admin controls and demotion either restores explicit access
        // or follows the normal revoked-access redirect without a full page reload.
        refreshBoard();
      };
      const onClientUserRoleChanged: ServerToClientEvents["client:user:role-changed"] = () => refreshBoard();
      const onUserProfileUpdated: ServerToClientEvents["user:profile:updated"] = ({ userId, displayName, avatarUrl }) => {
        const applyProfile = (member: WireBoardMemberUser) =>
          member.userId === userId ? { ...member, displayName, avatarUrl } : member;
        this.state.members.update((members) => members.map(applyProfile));
      };
      const onBoardMemberRemoved: ServerToClientEvents["board:member:removed"] = ({ boardId: eventBoardId, userId }) => {
        // BoardSocketBridge owns the roster update. This page-level listener only handles the
        // additional route/cache cleanup required when the current viewer loses access.
        if (eventBoardId !== boardId || userId !== this.auth.user()?.id) return;
        this.state.clear();
        this.workspaceService.removeBoard(boardId);
        void this.offlineCache.revokeBoardAccess(boardId).catch(() => undefined);
        void this.router.navigateByUrl("/");
      };
      // The board socket bridge removes a deleted card from state.cards(), which would otherwise
      // leave the sticky-modal fallback holding the open card. A real delete is the one case where
      // the modal must close: drop the held summary and navigate the card out of the URL. Archive
      // arrives as CARD_UPDATED (not a delete), so archived cards stay open — matching the decision.
      const onCardDeleted: ServerToClientEvents[typeof SERVER_EVENTS.CARD_DELETED] = ({ boardId: eventBoardId, cardId }) => {
        if (eventBoardId !== boardId || cardId !== this.openCardId()) return;
        this.openCardHeld.set(null);
        this.closeCardDetail();
      };
      socket.on(SERVER_EVENTS.CARD_DELETED, onCardDeleted);
      socket.on("board:deleted", onDeleted);
      socket.on("workspace:deleted", onWorkspaceDeleted);
      socket.on("workspace:member:updated", onWorkspaceMemberUpdated);
      socket.on("client:user:role-changed", onClientUserRoleChanged);
      socket.on("user:profile:updated", onUserProfileUpdated);
      socket.on("board:member:removed", onBoardMemberRemoved);
      let hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
      // Brief tab switches retain the live socket state. A long absence can hide a stalled
      // connection before Socket.IO notices, so retain a snapshot recovery after a minute away.
      const onVisibilityChange = () => {
        if (document.visibilityState === "hidden") {
          hiddenAt = Date.now();
          return;
        }
        if (document.visibilityState !== "visible") return;
        const longAbsence = hiddenAt !== null && Date.now() - hiddenAt >= BACKGROUND_RESYNC_AFTER_MS;
        hiddenAt = null;
        if (!socket.connected || this.offlineBoardCachedAt() !== null || longAbsence) recoverBoard();
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      onCleanup(() => {
        cancelled = true;
        socket.off(SERVER_EVENTS.CARD_DELETED, onCardDeleted);
        socket.off("board:deleted", onDeleted);
        socket.off("workspace:deleted", onWorkspaceDeleted);
        socket.off("workspace:member:updated", onWorkspaceMemberUpdated);
        socket.off("client:user:role-changed", onClientUserRoleChanged);
        socket.off("user:profile:updated", onUserProfileUpdated);
        socket.off("board:member:removed", onBoardMemberRemoved);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        detach();
      });
    });

    // Persist the sticky filter set per board. Registered after the board-open effect so a board
    // switch restores the new board's filters before this writes them back under the new scope.
    effect(() => {
      const scope = `board:${this.boardId()}`;
      const filters: StoredFilters = {
        boardIds: [], // Board pages are already scoped to one board.
        labelIds: this.filterLabelIds(),
        memberIds: this.filterMemberIds(),
        listIds: this.filterListIds(),
        cfConditions: this.filterCfConditions(),
        showUnreadOnly: this.showUnreadOnly(),
        showOverdueOnly: this.showOverdueOnly(),
        showInactiveOnly: this.showInactiveOnly(),
        showInProgressOnly: this.showInProgressOnly(),
        showPrioritySetOnly: this.showPrioritySetOnly(),
        showReminderSetOnly: this.showReminderSetOnly(),
        showBlockedOnly: this.showBlockedOnly(),
        hideCompleted: this.hideCompleted(),
      };
      writeFilters(scope, filters);
    });
  }

  private async loadBoard(boardId: string, includeCompleted = false, includeArchived = this.showArchived(), recordVisit = true, completedFrom = this.completedFrom(), completedTo = this.completedTo()) {
    const params = new URLSearchParams();
    if (includeCompleted) params.set("includeCompleted", "true");
    if (includeArchived) params.set("archived", "true");
    appendCompletedRangeParams(params, completedFrom, completedTo);
    const suffix = params.toString() ? `?${params.toString()}` : "";
    const payload = await this.api.post<{
      board: Board;
      workspaceClientId?: string | null;
      workspaceKind?: "standard" | "board";
      boardLinkingEnabled?: boolean;
      notesEnabled?: boolean;
      boardSyncAllowed?: boolean;
      hasMirrors?: boolean;
      lists: List[];
      cards: CompactCardSummary[];
      separators: (BoardSeparator | WireSeparator)[];
      customFields: CustomField[];
      cardLabels: CardLabel[];
      checklistTemplates: WireChecklistTemplate[];
      members: WireBoardMemberUser[];
      viewerRole: BoardRole;
      viewerSource?: "board" | "workspace";
      viewerCanAccessWorkspace?: boolean;
      viewerAssignedItemsOnly?: boolean;
      customFieldValuesComplete?: boolean;
    }>(`/boards/${boardId}/open${suffix}`, {});
    if (recordVisit) this.recentBoards.record(boardId);
    // The server strips default/null fields to shrink the payload; re-expand to full summaries
    // here so every downstream consumer (and the `x in card` discriminators) sees complete objects.
    return { ...payload, cards: payload.cards.map(expandCardSummary) };
  }

  // Guards against overlapping fetches for the current board. Keep the board id with the guard
  // so quick navigation cannot let an old board's request suppress the new board's lazy load.
  private cfValuesInFlightForBoard: string | null = null;

  /**
   * The board-open payload only inlines values for `showOnCard` fields. Filters, Table
   * columns, and export need every field's values, so load them on demand the first time a
   * consumer needs them. No-op when the payload was already complete or offline.
   */
  private ensureCustomFieldValuesLoaded() {
    const boardId = this.boardId();
    if (this.state.customFieldValuesComplete()) return;
    if (!this.state.online()) return;
    if (this.cfValuesInFlightForBoard === boardId) return;
    this.cfValuesInFlightForBoard = boardId;
    void this.api
      .get<{ customFieldValues: CompactCardCustomFieldValue[] }>(`/boards/${boardId}/custom-field-values`)
      .then((res) => {
        // Ignore a late response after navigating to another board.
        if (this.boardId() !== boardId) return;
        this.state.setAllCustomFieldValues(res.customFieldValues.map(expandCardCustomFieldValue));
        // Register so the bulk custom-fields dialog does not refetch this board's values.
        this.state.markCfValuesLoadedForBoard(boardId);
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.cfValuesInFlightForBoard === boardId) this.cfValuesInFlightForBoard = null;
      });
  }

  private skipNextDocumentClick = false;

  private readonly handleDocumentClick = (event: MouseEvent) => this.onDocumentClick(event);
  private readonly handleDocumentKeydown = (event: KeyboardEvent) => this.onDocumentKeydown(event);

  // Selection is page state, so Escape clears it even when a popover or drag
  // consumes the key before bubbling. Let that surface still handle its own Escape.
  private readonly handleSelectionEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.clearBulkSelection();
  };

  onDocumentClick(_event: MouseEvent) {
    if (this.skipNextDocumentClick) {
      this.skipNextDocumentClick = false;
      return;
    }
    // Every panel on this page dismisses itself through kAnchoredPanel / PanelStackService, and
    // card creation is a modal dialog that owns its own backdrop, so there is nothing left for a
    // page-level outside click to close.
  }

  onDocumentKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && this.bulkSelectedCount() > 0) {
      event.preventDefault();
      this.clearBulkSelection();
      return;
    }
    if (event.key.toLowerCase() !== "f" || (!event.ctrlKey && !event.metaKey)) return;
    if (this.openCardId()) return;
    event.preventDefault();
    // The toolbar's search field is outside the collapsing body, so it is present to focus at every
    // width — which is why Ctrl/Cmd+F needs no "expand the toolbar first" step. It is absent only on
    // the Notes view, which has no query bar at all; the shortcut is then a no-op rather than
    // focusing something that filters nothing on screen.
    const input = this.el.nativeElement.querySelector<HTMLInputElement>('k-search-field .sf-input');
    input?.focus();
  }

  /**
   * Every "add card" affordance on this page — a list column's button, its menu entry, a grouped
   * column's `+`, the table's row composer — opens the same composer, seeded with wherever it was
   * pressed. One create surface means the properties available at creation never depend on which
   * button you happened to reach for. `atTop` still travels: the list menu's "Add card" inserts at
   * the top of the lane and the lane-footer button at the bottom, exactly as before.
   */
  onStartAdd(p: StartAddPayload) {
    this.listsEl()?.centerListForMobile(p.listId);
    this.skipNextDocumentClick = true;
    this.openComposer({ listId: p.listId, atTop: p.atTop, ...(p.afterItem ? { afterItem: p.afterItem } : {}) });
  }

  // ─── Card composer ──────────────────────────────────────────────────────────

  readonly composerOpen = signal(false);
  readonly composerSeed = signal<CardComposerSeed | null>(null);
  private readonly handlePaletteNewCard = (event: Event) => {
    const title = (event as CustomEvent<NewCardRequest | null>).detail?.title;
    this.openComposer(title ? { title } : null);
  };

  /**
   * Opens the full composer. `seed` carries whatever the opening surface already decided — the
   * column's list, its assignee, its select option — so the user never re-picks what they just
   * pointed at. The composer merges it over any stored draft.
   */
  openComposer(seed: CardComposerSeed | null = null) {
    if (!this.state.canEdit()) return;
    this.composerSeed.set(seed);
    this.composerOpen.set(true);
  }

  onComposerCreated(card: AnyCard) {
    this.state.addCard(card);
  }

  closeComposer() {
    this.composerOpen.set(false);
    this.composerSeed.set(null);
  }

  /** The `+` on a grouped column: seed the column's own value plus the board's default list. */
  openComposerForGroup(groupKey: string) {
    const group = this.kanbanGroups().find((entry) => entry.key === groupKey);
    if (!group) return;
    this.openComposer({
      listId: this.state.visibleLists()[0]?.id,
      ...this.composerSeedForGroup(group),
    });
  }

  private composerSeedForGroup(group: CardGroup): CardComposerSeed {
    const mode = this.effectiveKanbanGroupBy();
    if (isNullGroup(group)) return {};
    if (mode.startsWith("cf:")) {
      const value = this.customFieldValueForGroup(group);
      return value ? { customFields: { [group.meta.fieldId!]: value } } : {};
    }
    switch (mode) {
      case "assignee":
        return group.meta.userId ? { assigneeIds: [group.meta.userId] } : {};
      case "label":
        return group.meta.labelId ? { labelIds: [group.meta.labelId] } : {};
      case "completion":
        return { completed: group.meta.completed === true };
      case "dueDate": {
        // Only the buckets that name a single day can seed a date; "This week" and "Overdue" are
        // ranges, and picking an arbitrary date inside one would be inventing an answer.
        const bucket = group.meta.bucket;
        if (bucket === "today") return { dueDateLocalDate: localDateKey(new Date()) };
        if (bucket === "tomorrow") return { dueDateLocalDate: localDateKey(addDays(new Date(), 1)) };
        return {};
      }
      default:
        return {};
    }
  }

  // ─── Grouped kanban drops ───────────────────────────────────────────────────

  /**
   * A drop between grouped columns writes the grouping value onto the card. Each branch goes through
   * the ordinary per-property endpoint, so the activity entry and realtime event are the same ones a
   * card-detail edit produces — a reassignment made by dragging is indistinguishable in the audit
   * trail from one made in the panel, which is what makes the gesture safe to offer.
   */
  async onGroupCardDrop(payload: GroupCardDropPayload) {
    if (!this.state.canEdit()) return;
    const groups = this.kanbanGroups();
    const target = groups.find((group) => group.key === payload.toGroupKey);
    if (!target) return;
    const source = payload.fromGroupKey ? groups.find((group) => group.key === payload.fromGroupKey) ?? null : null;
    const mode = this.effectiveKanbanGroupBy();
    const cardId = payload.cardId;

    try {
      if (mode.startsWith("cf:")) {
        await this.writeGroupCustomField(cardId, target, source);
        return;
      }
      switch (mode) {
        case "assignee":
          await this.writeGroupMembership(
            cardId,
            "assignees",
            this.state.assigneeIdSetsByCard().get(cardId),
            source?.meta.userId,
            target.meta.userId,
            isNullGroup(target),
          );
          return;
        case "label":
          await this.writeGroupMembership(
            cardId,
            "labels",
            this.state.labelIdSetsByCard().get(cardId),
            source?.meta.labelId,
            target.meta.labelId,
            isNullGroup(target),
          );
          return;
        case "completion": {
          if (!await this.completionWarning.allow(target.meta.completed === true, { cardIds: [cardId] })) return;
          const card = await this.api.patch<WireCard>(`/cards/${cardId}/completion`, {
            completed: target.meta.completed === true,
          });
          this.state.updateCard(card);
          return;
        }
        default:
          return;
      }
    } catch {
      // Every branch either settles from the server's response or rolls its optimistic write back,
      // so there is nothing left to repair here; the board simply keeps the card where it was.
    }
  }

  /**
   * Assignees and labels are both multi-valued, so a drag *moves* the card between columns rather
   * than replacing the whole set: the source column's value comes off, the target's goes on, and any
   * other value the card carries is left alone. Dropping into the empty bucket clears the set
   * outright — anything less and the card would bounce straight back out of the column the user just
   * dropped it into, which reads as the gesture having failed.
   */
  private async writeGroupMembership(
    cardId: string,
    kind: "assignees" | "labels",
    currentIds: Set<string> | undefined,
    sourceId: string | undefined,
    targetId: string | undefined,
    targetIsEmptyBucket: boolean,
  ) {
    const previous = [...(currentIds ?? [])];
    let next: string[];
    if (targetIsEmptyBucket) next = [];
    else {
      const ids = new Set(previous);
      if (sourceId) ids.delete(sourceId);
      if (targetId) ids.add(targetId);
      next = [...ids];
    }
    if (sameIdSet(previous, next)) return;

    const apply = kind === "assignees"
      ? (ids: string[]) => this.state.setCardAssignees(cardId, ids)
      : (ids: string[]) => this.state.setCardLabels(cardId, ids);
    apply(next);
    try {
      await this.api.put(
        `/cards/${cardId}/${kind}`,
        kind === "assignees" ? { userIds: next } : { labelIds: next },
      );
    } catch (error) {
      apply(previous);
      throw error;
    }
  }

  /**
   * Custom-field columns settle from the server's response rather than guessing optimistically: the
   * value row is what decides which column the card belongs in, and a locally-invented one that the
   * server then rejects would leave the card in a column it never actually entered.
   */
  private async writeGroupCustomField(cardId: string, target: CardGroup, source: CardGroup | null) {
    const fieldId = target.meta.fieldId;
    if (!fieldId) return;
    const field = this.state.customFields().find((entry) => entry.id === fieldId);
    if (!field) return;

    // A multi-value select/user field puts one card in several columns at once, so the drag has to
    // move it between them the way labels do rather than collapsing the card down to the one value
    // it was dropped on.
    const multi = "allowMultiple" in field && field.allowMultiple && (field.type === "select" || field.type === "user");
    const key = field.type === "select" ? "valueOptionIds" as const : "valueUserIds" as const;
    const value = multi
      ? this.mergedMultiValue(cardId, fieldId, key, target, source)
      : this.customFieldValueForGroup(target);

    if (!value) {
      await this.api.delete(`/cards/${cardId}/custom-fields/${fieldId}`);
      this.state.clearCustomFieldValue(cardId, fieldId);
      return;
    }
    const saved = await this.api.put<CardCustomFieldValue>(`/cards/${cardId}/custom-fields/${fieldId}`, value);
    this.state.upsertCustomFieldValue(saved);
  }

  private mergedMultiValue(
    cardId: string,
    fieldId: string,
    key: "valueOptionIds" | "valueUserIds",
    target: CardGroup,
    source: CardGroup | null,
  ): Record<string, unknown> | null {
    if (isNullGroup(target)) return null;
    const current = this.state.customFieldValuesByCardAndField().get(cardId)?.get(fieldId)?.[key] ?? [];
    const ids = new Set(current);
    const sourceKey = source?.meta.fieldValueKey;
    if (sourceKey && sourceKey !== NULL_GROUP_KEY) ids.delete(sourceKey);
    if (target.meta.fieldValueKey) ids.add(target.meta.fieldValueKey);
    return ids.size ? { [key]: [...ids] } : null;
  }

  /**
   * The write payload a custom-field column represents, or null for its "no value" bucket. The
   * column key already encodes the value (`cf:<fieldId>:<valueKey>`); this turns that back into the
   * one value column the field's type uses.
   */
  private customFieldValueForGroup(group: CardGroup): Record<string, unknown> | null {
    const fieldId = group.meta.fieldId;
    const valueKey = group.meta.fieldValueKey;
    if (!fieldId || !valueKey || valueKey === NULL_GROUP_KEY) return null;
    const field = this.state.customFields().find((entry) => entry.id === fieldId);
    if (!field) return null;
    switch (field.type) {
      case "select":
        return { valueOptionIds: [valueKey] };
      case "user":
        return { valueUserIds: [valueKey] };
      case "checkbox":
        return { valueCheckbox: valueKey === "true" };
      case "number": {
        const parsed = Number(valueKey);
        return Number.isFinite(parsed) ? { valueNumber: parsed } : null;
      }
      case "date":
        return { valueDate: valueKey };
      default:
        return { valueText: valueKey };
    }
  }

  // Every header popover is a kAnchoredPanel layer, so PanelStackService owns all dismissal. Two
  // deliberate omissions here:
  //
  // 1. No `stopPropagation()`. A click anywhere — including on a sibling trigger — has to reach the
  //    stack's document listener so it can dismiss whatever is open. Swallowing it left the previous
  //    panel open whenever the new trigger did not go on to open a panel of its own (an export
  //    already downloading, a members button with no members). Opening still works because
  //    `AnchoredPanelDirective` registers in `ngAfterViewInit`, by which point this click has
  //    finished propagating; and re-clicking a trigger still toggles, because this handler runs at the
  //    target before the event reaches document.
  // 2. No hand-written "close the others". That matrix was always missing a pair — mirror never
  //    closed the filter panel, background never closed the watcher list — which is exactly the bug
  //    class the stack exists to remove.
  //
  // Nothing here closes the collapsed toolbar body either: since k-page-toolbar registers it as a
  // stack layer, opening any of these popovers supersedes it automatically.
  toggleBackground() {
    if (this.state.board() === null) return;
    this.showBackground.update((v) => !v);
  }

  toggleMembersPopover() {
    if (this.state.board() === null || this.sortedBoardMembers().length === 0) return;
    this.membersPopoverOpen.update((value) => !value);
  }

  removeBoardMemberFromView(userId: string) {
    if (userId === this.auth.user()?.id) {
      const boardId = this.boardId();
      this.state.clear();
      this.workspaceService.removeBoard(boardId);
      void this.offlineCache.revokeBoardAccess(boardId).catch(() => undefined);
      void this.router.navigateByUrl("/");
      return;
    }
    // The mutation originates inside the popover, so update its parent header immediately instead
    // of relying on the durable realtime event making a round trip back to this same browser.
    this.state.removeBoardMember(userId);
  }

  upsertBoardMemberInView(member: WireBoardMemberUser) {
    // Membership drives both card and checklist assignment eligibility, so make the new grant
    // available to every picker immediately on the initiating page and on realtime peers.
    this.state.upsertBoardMember(member);
  }

  /** `/` puts the caret in the card search without the mouse; the field is the page's own, not the global one. */
  focusCardSearch() {
    // On a phone the field lives in a row the header's search icon shows; open it first.
    if (this.phoneHeader() && !this.phoneSearchShown()) {
      this.phoneSearchOpen.set(true);
      requestAnimationFrame(() => this.focusCardSearch());
      return;
    }
    const input = this.el.nativeElement.querySelector<HTMLInputElement>("k-page-toolbar k-search-field input");
    input?.focus();
    input?.select();
  }

  /** The phone header's search icon: shows the search row and puts the caret in it, or hides it. */
  togglePhoneSearch() {
    if (this.phoneSearchShown() && !this.searchInputValue() && !this.notesSearch()) {
      this.phoneSearchOpen.set(false);
      return;
    }
    if (this.phoneSearchShown()) {
      this.focusCardSearch();
      return;
    }
    this.phoneSearchOpen.set(true);
    requestAnimationFrame(() => this.focusCardSearch());
  }

  toggleBoardMenu() {
    if (this.state.board() === null) return;
    this.boardMenuOpen.update((value) => !value);
  }

  toggleCompactCards() {
    const next = !this.compactCards();
    this.compactCards.set(next);
    writeCompactCards(this.kanbanScopeKey(), next);
  }

  openOverviewFromMenu() {
    this.boardMenuOpen.set(false);
    this.overviewOpen.set(true);
  }

  openWatchersFromMenu() {
    this.boardMenuOpen.set(false);
    this.watcherPopoverOpen.set(true);
  }

  openBackgroundFromMenu() {
    this.boardMenuOpen.set(false);
    this.toggleBackground();
  }

  openMirrorCreate() {
    if (this.mirrorCreateBlocked()) return;
    this.boardMenuOpen.set(false);
    this.mirrorCreateOpen.set(true);
  }

  onMirrorCreated() {
    // The realtime event may arrive before the POST response. Reload instead of incrementing so
    // those two completion paths cannot double-count the newly created relationship.
    void this.refreshMirrorStatus(this.boardId());
  }

  private async refreshMirrorStatus(boardId: string) {
    if (!this.state.canEditRole() || !this.state.boardLinkingEnabled()) {
      this.mirrorCount.set(0);
      this.mirrorInboundCount.set(0);
      this.mirrorCanManage.set(false);
      return;
    }
    try {
      // Mirror details are comparatively heavy and admin-only; the header only needs the exact
      // participation count so editors can see whether this board is linked.
      const { count, inboundCount, canManage } = await this.boardMirrors.status(boardId);
      if (this.boardId() === boardId) {
        this.mirrorCount.set(Number.isFinite(count) ? count : 0);
        this.mirrorInboundCount.set(Number.isFinite(inboundCount) ? inboundCount : 0);
        this.mirrorCanManage.set(canManage === true);
      }
    } catch {
      if (this.boardId() === boardId) {
        this.mirrorCount.set(0);
        this.mirrorInboundCount.set(0);
        this.mirrorCanManage.set(false);
      }
    }
  }

  openMirrorsDialog() {
    this.boardMenuOpen.set(false);
    this.mirrorsDialogOpen.set(true);
  }

  async exportBoardJson() {
    if (!this.state.canEditRole() || this.exportLoading()) return;
    this.exportLoading.set("json");
    try {
      await this.runExport(async () => {
        const archive = await this.loadBoardExportArchive();
        downloadTextFile(JSON.stringify(archive, null, 2), "application/json", boardArchiveFileName(archive, "json"));
        this.boardMenuOpen.set(false);
      });
    } finally {
      this.exportLoading.set(null);
    }
  }

  async exportBoardExcel() {
    if (!this.state.canEditRole() || this.exportLoading()) return;
    this.exportLoading.set("xlsx");
    try {
      await this.runExport(async () => {
        const archive = await this.loadBoardExportArchive();
        const rows = boardArchiveToReportRows(archive);
        const { default: writeXlsxFile } = await import("write-excel-file/browser");
        await writeXlsxFile(styledBoardReportRows(rows), {
          sheet: $localize`:Board export spreadsheet sheet name:Cards`,
          columns: boardReportColumnWidths(rows),
          stickyRowsCount: 4,
        }).toFile(boardArchiveFileName(archive, "xlsx"));
        this.boardMenuOpen.set(false);
      });
    } finally {
      this.exportLoading.set(null);
    }
  }

  private async runExport(operation: () => void | Promise<void>) {
    try {
      await this.toasts.promise(operation, {
        loading: $localize`Preparing export…`,
        success: $localize`Export downloaded.`,
        error: $localize`Couldn't export. Try again.`,
        icon: "download",
      });
    } catch {
      // The toast owns export failure feedback; do not leak a rejected UI event handler.
    }
  }

  private loadBoardExportArchive() {
    return this.api.get<BoardExportArchive>(`/boards/${this.boardId()}/export`);
  }

  async toggleBoardWatch() {
    if (this.state.board() === null) return;
    await this.notifications.toggleBoardWatch(this.boardId());
  }

  toggleBoardWatcherPopover() {
    this.watcherPopoverOpen.update((open) => !open);
  }

  openCompletedHistory() {
    if (this.state.board() === null) return;
    this.completedPanelOpen.set(true);
    // A drawer, not a kAnchoredPanel layer, so it has to close the open popovers itself.
    this.panelStack.closeAll();
  }

  onCompletedCardOpened(card: WireCardSummary) {
    this.completedPanelOpen.set(false);
    this.completedHistoryCard.set(card);
    this.state.setCardLabels(card.id, card.labelIds);
    this.state.setCardAssignees(card.id, card.assigneeIds);
    this.state.customFieldValues.update((values) => [...values.filter((value) => value.cardId !== card.id), ...card.customFieldValues]);
    this.state.commentCounts.update((counts) => new Map(counts).set(card.id, card.commentCount));
    this.openCardDetail(card.id);
  }

  async toggleArchivedCards() {
    const boardId = this.boardId();
    if (this.state.board() === null) return;
    const next = !this.showArchived();
    const seq = ++this.filterLoadSeq;
    this.showArchived.set(next);
    // Live-work quick filters are meaningless over the archive, so entering it clears them instead
    // of showing an empty board.
    if (next) {
      this.showOverdueOnly.set(false);
      this.showInactiveOnly.set(false);
      this.showInProgressOnly.set(false);
      this.showPrioritySetOnly.set(false);
      this.showReminderSetOnly.set(false);
      this.showBlockedOnly.set(false);
    }
    const mutationSeq = this.state.cardMutationSeq();
    const data = await this.loadBoard(boardId, false, next);
    if (this.boardId() !== boardId || seq !== this.filterLoadSeq || this.showArchived() !== next) return;
    this.hydrateFilterReload(data, mutationSeq);
    const snapshot = this.state.snapshot();
    if (snapshot) void this.offlineCache.saveBoard(this.boardId(), snapshot).catch(() => undefined);
  }

  async applyCompletedRange(range: { from: string; to: string }) {
    const boardId = this.boardId();
    const seq = ++this.filterLoadSeq;
    this.hideCompleted.set(false);
    this.completedFrom.set(range.from);
    this.completedTo.set(range.to);
    writeCompletedFilter(`board:${this.boardId()}`, range);
    const mutationSeq = this.state.cardMutationSeq();
    const data = await this.loadBoard(boardId, false, this.showArchived());
    if (this.boardId() !== boardId || seq !== this.filterLoadSeq) return;
    this.hydrateFilterReload(data, mutationSeq);
    this.persistOfflineSnapshot();
  }

  async clearCompletedRange() {
    const boardId = this.boardId();
    const seq = ++this.filterLoadSeq;
    this.completedFrom.set("");
    this.completedTo.set("");
    writeCompletedFilter(`board:${this.boardId()}`, null);
    const mutationSeq = this.state.cardMutationSeq();
    const data = await this.loadBoard(boardId, false, this.showArchived());
    if (this.boardId() !== boardId || seq !== this.filterLoadSeq) return;
    this.hydrateFilterReload(data, mutationSeq);
    this.persistOfflineSnapshot();
  }

  /**
   * Filter reloads replace the board with a snapshot read when the request left. A live card event
   * applied while it was in flight would be reverted on screen, with no later event to correct it,
   * so when one landed, converge through the serialized board refresh, as reconnects do.
   */
  private hydrateFilterReload(data: Awaited<ReturnType<typeof this.loadBoard>>, mutationSeqBeforeFetch: number) {
    this.state.hydrate(data);
    if (this.state.cardMutationSeq() !== mutationSeqBeforeFetch) this.refreshBoard?.();
  }

  // The completed range is sticky per board, so the next load re-applies it; keep the offline copy
  // in sync with what is shown, matching the archived-toggle behaviour.
  private persistOfflineSnapshot() {
    const snapshot = this.state.snapshot();
    if (snapshot) void this.offlineCache.saveBoard(this.boardId(), snapshot).catch(() => undefined);
  }

  /** Fan the shared filter bar's single value object back out to the individual sticky signals. */
  onFilterValueChange(v: FilterValue) {
    if (this.state.board() === null) return;
    this.filterLabelIds.set(v.labelIds);
    this.filterMemberIds.set(v.memberIds);
    this.filterListIds.set(v.listIds);
    this.filterCfConditions.set(v.cfConditions);
    this.showUnreadOnly.set(v.showUnreadOnly);
    this.showOverdueOnly.set(v.showOverdueOnly);
    this.showInactiveOnly.set(v.showInactiveOnly);
    this.showInProgressOnly.set(v.showInProgressOnly);
    this.showPrioritySetOnly.set(v.showPrioritySetOnly);
    this.showReminderSetOnly.set(v.showReminderSetOnly);
    this.showBlockedOnly.set(v.showBlockedOnly);
  }

  onFilterOpened() {
    if (this.state.board() === null) return;
    this.ensureCustomFieldValuesLoaded();
  }

  onHideCompletedChange(hide: boolean) {
    this.hideCompleted.set(hide);
    // A completed range asks to include done work; hiding it restores the normal cards.
    if (hide && this.showCompleted()) void this.clearCompletedRange();
  }

  /** The filter bar emits the desired archived state; `toggleArchivedCards` flips + reloads. */
  onArchivedChange(next: boolean) {
    if (next !== this.showArchived()) void this.toggleArchivedCards();
  }

  /**
   * "Clear all" from the filter panel. Scoped to what that panel actually offers: search is its own
   * toolbar control with its own clear, and it is not counted by the panel's badge, so resetting it
   * from in here silently emptied a box the panel never claimed to own.
   */
  async clearFilters() {
    const boardId = this.boardId();
    if (this.state.board() === null) return;
    const needsActiveCardsReload = this.showArchived() || this.showCompleted();
    const seq = ++this.filterLoadSeq;
    this.filterLabelIds.set([]);
    this.filterMemberIds.set([]);
    this.filterListIds.set([]);
    this.filterCfConditions.set([]);
    this.workDoneEventType.set(null);
    this.showUnreadOnly.set(false);
    this.showOverdueOnly.set(false);
    this.showInactiveOnly.set(false);
    this.showInProgressOnly.set(false);
    this.boardCardFilter.set(null);
    this.showPrioritySetOnly.set(false);
    this.showReminderSetOnly.set(false);
    this.showBlockedOnly.set(false);
    this.hideCompleted.set(false);
    this.showArchived.set(false);
    this.completedFrom.set("");
    this.completedTo.set("");
    writeCompletedFilter(`board:${this.boardId()}`, null);
    if (!needsActiveCardsReload) return;
    const mutationSeq = this.state.cardMutationSeq();
    const data = await this.loadBoard(boardId, false, false);
    if (this.boardId() !== boardId || seq !== this.filterLoadSeq || this.showArchived()) return;
    this.hydrateFilterReload(data, mutationSeq);
    const snapshot = this.state.snapshot();
    if (snapshot) void this.offlineCache.saveBoard(this.boardId(), snapshot).catch(() => undefined);
  }

  setSearchQuery(value: string) {
    this.searchInputValue.set(value);
    if (value === "") {
      this.clearSearchDebounce();
      this.searchQuery.set("");
    }
  }

  private clearSearchDebounce() {
    if (this.searchDebounceTimer === null) return;
    clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = null;
  }

  onListsBackgroundClick(e: MouseEvent) {
    // Only a click that both started and ended on the canvas itself: a text selection released over
    // the board would otherwise clear a selection the user is still working with.
    if (e.target === e.currentTarget) this.clearBulkSelection();
  }

  onBulkSelectionRequested(payload: BulkCardSelectionPayload) {
    if (!this.state.canEdit() || this.showArchived()) return;
    this.closeBulkMenu();
    const current = this.bulkSelectedCardIds();
    let next: Set<string>;
    if (payload.shiftKey && this.lastBulkSelectedCardId()) {
      const from = payload.orderedCardIds.indexOf(this.lastBulkSelectedCardId()!);
      const to = payload.orderedCardIds.indexOf(payload.cardId);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        next = payload.additive ? new Set(current) : new Set();
        for (const id of payload.orderedCardIds.slice(start, end + 1)) next.add(id);
      } else {
        next = this.toggleBulkCard(current, payload.cardId);
      }
    } else {
      next = this.toggleBulkCard(current, payload.cardId);
    }
    this.bulkSelectedCardIds.set(next);
    // Keep the original anchor during range selection so repeated Shift-clicks
    // can expand/contract a range instead of collapsing to the last two rows.
    if (!payload.shiftKey || !this.lastBulkSelectedCardId()) {
      this.lastBulkSelectedCardId.set(payload.cardId);
    }
  }

  onBulkListSelectionRequested(payload: BulkListSelectionPayload) {
    if (!this.state.canEdit() || this.showArchived()) return;
    this.closeBulkMenu();
    const next = payload.mode === "replace" ? new Set<string>() : new Set(this.bulkSelectedCardIds());
    for (const cardId of payload.orderedCardIds) {
      if (payload.mode === "remove") next.delete(cardId);
      else next.add(cardId);
    }
    this.bulkSelectedCardIds.set(next);
    this.lastBulkSelectedCardId.set(payload.mode === "remove" ? null : payload.orderedCardIds.at(-1) ?? null);
  }

  onBulkMenuRequested(payload: BulkCardMenuPayload) {
    if (!this.bulkSelectedCardIds().has(payload.cardId)) return;
    this.bulkMenuPoint.set(payload.point);
  }

  openBulkMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (this.bulkSelectedCount() === 0) return;
    this.bulkMenuPoint.set({ x: event.clientX, y: event.clientY });
  }

  /** Drop selected ids that are no longer rendered. Called untracked; see the effect above. */
  private pruneBulkSelection(cards: readonly AnyCard[]): void {
    const selected = this.bulkSelectedCardIds();
    if (selected.size === 0) return;
    const visibleIds = new Set(cards.map((card) => card.id));
    const next = new Set([...selected].filter((id) => visibleIds.has(id)));
    if (next.size === selected.size) return;
    this.bulkSelectedCardIds.set(next);
    const lastSelected = this.lastBulkSelectedCardId();
    if (lastSelected && !next.has(lastSelected)) this.lastBulkSelectedCardId.set(null);
    if (next.size === 0) this.closeBulkMenu();
  }

  closeBulkMenu() {
    this.bulkMenuPoint.set(null);
  }

  // The bulk menu hands custom-field editing off to a dedicated dialog while keeping selection.
  openBulkCustomFields() {
    if (this.bulkSelectedCount() === 0) return;
    this.closeBulkMenu();
    this.bulkCustomFieldsOpen.set(true);
  }

  /** Set while a keyboard list step is in flight, so a held key can't stack overlapping moves. */
  private selectionStepInFlight = false;

  private canStepSelection(): boolean {
    // canEdit is false until the board and its socket are up, so it also covers the skeleton. No
    // selection check here: the shortcuts sheet lists only bindings whose guard passes, and these
    // belong on it whenever the Board view is editable. With nothing selected a press does nothing.
    return this.state.canEdit() && this.effectiveView() === "board";
  }

  /**
   * Keyboard `>` / `<` on the Board view: every selected card steps one list along from its own list,
   * in the order the board renders its columns (`visibleLists`). Cards already at that end stay put.
   * It is the bulk menu's move (same endpoint, so the same access check, activity and realtime
   * events), one request per target list. The selection is kept so repeated presses keep stepping.
   */
  async moveSelectionToAdjacentList(step: 1 | -1): Promise<void> {
    if (this.selectionStepInFlight) return;
    const lists = this.state.visibleLists();
    const listIndex = new Map(lists.map((list, index) => [list.id, index]));
    const byTarget = new Map<string, AnyCard[]>();
    for (const card of this.bulkSelectedCards()) {
      const index = listIndex.get(card.listId);
      // Stryker disable next-line ConditionalExpression: lists[undefined + step] is lists[NaN], also undefined
      const target = index === undefined ? undefined : lists[index + step];
      if (!target) continue;
      byTarget.set(target.id, [...(byTarget.get(target.id) ?? []), card]);
    }
    // Stryker disable next-line ConditionalExpression: an empty map loops nothing; the early return only skips the flag
    if (byTarget.size === 0) return;
    this.selectionStepInFlight = true;
    try {
      for (const [listId, cards] of byTarget) {
        // Board order, so the cards keep their relative order in the list they land in.
        const ordered = [...cards].sort((a, b) => Number(a.position) - Number(b.position));
        for (const [boardId, cardIds] of cardIdBatchesByBoard(ordered.map((card) => card.id), ordered, this.boardId())) {
          const result = await this.api.post<{ cards: WireCard[] }>(`/boards/${boardId}/cards/bulk/move`, { cardIds, listId });
          // Stryker disable next-line all: the endpoint always returns cards; the fallback matches the bulk menu
          for (const card of result.cards ?? []) this.state.moveCard(card.id, card.listId, card.position, inProgressClockOf(card));
        }
      }
    } catch {
      this.toasts.error($localize`Couldn't update all selected cards. Refresh to see the current state.`);
    } finally {
      this.selectionStepInFlight = false;
    }
  }

  clearBulkSelection() {
    this.bulkSelectedCardIds.set(new Set());
    this.lastBulkSelectedCardId.set(null);
    this.bulkCustomFieldsOpen.set(false);
    this.closeBulkMenu();
  }

  private toggleBulkCard(current: Set<string>, cardId: string): Set<string> {
    const next = new Set(current);
    if (next.has(cardId)) next.delete(cardId);
    else next.add(cardId);
    return next;
  }

  openCardDetail(cardId: string) {
    if (this.bulkSelectedCount() > 0) this.clearBulkSelection();
    // The card opens as a drawer over the board, not as a stack layer, and the card click that gets
    // here is stopped at the card (it has to be, or the board canvas reads it as a background click).
    // So close the open popovers here instead of leaving one stranded behind the drawer. Every entry
    // point into card detail — kanban, list, calendar, search — funnels through this method.
    this.panelStack.closeAll();
    const card = this.state.cardById(cardId);
    void this.router.navigate(["/b", this.boardId(), "c", cardId], {
      // A legacy query-form card link can still open the drawer, but every subsequent navigation
      // normalizes it to the path route so Kanera never generates another query-form card URL.
      queryParams: { cardId: null, lightboxAttachmentId: null },
      queryParamsHandling: "merge",
      ...(card ? { browserUrl: cardPath(card.organisationKey, card.key) } : {}),
    });
  }

  /**
   * A tile on the Dependencies view. Cards on this board open in the drawer like any other view;
   * a card from elsewhere in the workspace opens on its own board, where its lists and fields live.
   */
  openDependencyCard(card: WireCardSummary) {
    if (card.boardId === this.boardId()) {
      this.openCardDetail(card.id);
      return;
    }
    if (!this.unsavedWork.confirmNavigation()) return;
    void this.router.navigate(["/b", card.boardId, "c", card.id], { browserUrl: cardPath(card.organisationKey, card.key) });
  }

  setView(mode: ViewMode) {
    if (this.state.board() === null) return;
    if (this.effectiveView() === mode) {
      // noteId belongs to the Notes view. Clear a stale selection even when the user clicks the
      // already-active non-notes view, which also repairs URLs produced by older clients.
      if (mode !== "notes" && this.noteId()) {
        void this.router.navigate(["/b", this.boardId()], {
          queryParams: { noteId: null },
          queryParamsHandling: "merge",
        });
      }
      return;
    }
    if (!this.unsavedWork.confirmNavigation()) return;
    if (this.bulkSelectedCount() > 0) this.clearBulkSelection();
    this.membersPopoverOpen.set(false);
    writeViewMode(`board:${this.boardId()}`, mode);
    this.rememberedView.set(mode);
    void this.router.navigate(["/b", this.boardId()], {
      // A note selection is meaningful only while Notes is active and must not leak into the
      // board, table, calendar, or dashboard URL when switching views.
      queryParams: { view: mode === "board" ? null : mode, noteId: null },
      queryParamsHandling: "merge",
    });
  }

  closeCardDetail() {
    // Drop the held summary so the sticky-modal fallback can't re-resolve a just-closed card.
    this.openCardHeld.set(null);
    void this.router.navigate(["/b", this.boardId()], {
      queryParams: { cardId: null, lightboxAttachmentId: null },
      queryParamsHandling: "merge",
    });
  }

  async onCardDrop(p: CardDropPayload) {
    if (!this.state.canEdit()) return;
    const cards = this.bulkSelectedCardIds().has(p.cardId)
      ? this.bulkSelectedCards() : [this.state.cardById(p.cardId)].filter((card) => card !== undefined && card !== null);
    try {
      await this.trackDropWrite(async () => {
        // Place each card against the preceding card's confirmed position. Preparing
        // the whole selection up front makes later server positions reshuffle the group.
        // A failure stops the batch: earlier writes are durable, later cards have not moved, and
        // sendCardMove restores only the failed card (unless a newer move of it has landed).
        let next = p;
        for (const card of cards) {
          await this.sendDroppedCard({ ...next, cardId: card.id });
          next = { cardId: card.id, toListId: p.toListId, afterItem: { type: "card", id: card.id } };
        }
      });
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when moving a card to another list fails:Couldn't move the card. Try again.`));
      return;
    }
    if (cards.length > 1) {
      this.toasts.success(icu($localize`:Toast after dragging several cards:{count, plural, other {# cards moved.}}`, { count: cards.length }), "arrows-transfer-down");
    }
  }

  /** Holds board refreshes back until a drop's write has settled, then runs the one that was queued. */
  private async trackDropWrite(write: () => Promise<void>): Promise<void> {
    this.dropWritesInFlight += 1;
    try {
      await write();
    } finally {
      this.dropWritesInFlight -= 1;
      if (this.dropWritesInFlight === 0) this.runQueuedRefresh?.();
    }
  }

  private async sendDroppedCard(p: CardDropPayload): Promise<void> {
    const card = this.state.cardById(p.cardId);
    if (!card) return;
    const beforeAnchor = p.beforeItem ?? (p.beforeCardId !== undefined && p.beforeCardId !== null ? { type: "card" as const, id: p.beforeCardId } : p.beforeCardId);
    const afterAnchor = p.afterItem ?? (p.afterCardId !== undefined && p.afterCardId !== null ? { type: "card" as const, id: p.afterCardId } : p.afterCardId);
    const beforeItem = beforeAnchor ? this.itemForAnchor(beforeAnchor) : beforeAnchor;
    const afterItem = afterAnchor ? this.itemForAnchor(afterAnchor) : afterAnchor;
    const optimisticPosition = this.state.positionForItemDrop({ kind: "card", card }, p.toListId, beforeItem, afterItem);
    await this.state.sendCardMove(p.cardId, p.toListId, optimisticPosition, () =>
      this.api.post<{ id: string; listId: string; position: string } & ReportedInProgressClock>(`/cards/${p.cardId}/move`, {
        listId: p.toListId,
        ...(p.beforeItem !== undefined ? { beforeItem: p.beforeItem } : p.beforeCardId !== undefined ? { beforeCardId: p.beforeCardId } : {}),
        ...(p.afterItem !== undefined ? { afterItem: p.afterItem } : p.afterCardId !== undefined ? { afterCardId: p.afterCardId } : {}),
      }));
  }

  async onSeparatorDrop(p: SeparatorDropPayload) {
    if (!this.state.canEdit()) return;
    const previousSeparators = this.state.separators();
    const separator = this.state.separatorsById().get(p.separatorId);
    if (!separator) return;
    const beforeItem = p.beforeItem ? this.itemForAnchor(p.beforeItem) : p.beforeItem;
    const afterItem = p.afterItem ? this.itemForAnchor(p.afterItem) : p.afterItem;
    const optimisticPosition = this.state.positionForItemDrop({ kind: "separator", separator }, p.toListId, beforeItem, afterItem);
    this.state.moveSeparator(p.separatorId, p.toListId, optimisticPosition);
    await this.trackDropWrite(async () => {
      try {
        const moved = await this.api.post<{ id: string; listId: string; position: string }>(`/separators/${p.separatorId}/move`, {
          listId: p.toListId,
          ...(p.beforeItem !== undefined ? { beforeItem: p.beforeItem } : {}),
          ...(p.afterItem !== undefined ? { afterItem: p.afterItem } : {}),
        });
        this.state.moveSeparator(moved.id, moved.listId, moved.position);
      } catch (error) {
        this.state.separators.set(previousSeparators);
        throw error;
      }
    });
  }

  private itemForAnchor(anchor: LaneAnchor): BoardLaneItem | null {
    if (anchor.type === "card") {
      const card = this.state.cardById(anchor.id);
      return card ? { kind: "card", card } : null;
    }
    const separator = this.state.separatorsById().get(anchor.id);
    return separator ? { kind: "separator", separator } : null;
  }

}
