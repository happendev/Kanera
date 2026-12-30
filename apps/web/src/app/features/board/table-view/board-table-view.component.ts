import { NgTemplateOutlet } from "@angular/common";
import type { CdkDragDrop, CdkDragStart } from "@angular/cdk/drag-drop";
import { CdkDrag, CdkDragHandle, CdkDropList, CdkDropListGroup, moveItemInArray } from "@angular/cdk/drag-drop";
import type { OnDestroy } from "@angular/core";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  type ElementRef,
  type TemplateRef,
  untracked,
  viewChild,
} from "@angular/core";
import type { WorkTablePresentation } from "@kanera/shared/dto";
import type { WireCustomFieldOption } from "@kanera/shared/events";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { ApiClient } from "../../../core/api/api.client";
import { GettingStartedService } from "../../../core/getting-started/getting-started.service";
import { icu } from "../../../core/i18n/icu";
import { NotificationsService } from "../../../core/notifications/notifications.service";
import { unreadMarkLabel } from "../../../core/notifications/unread-mark";
import { AnchoredPanelDirective } from "../../../shared/anchored-panel.directive";
import { AnchoredPickerPopover } from "../../../shared/anchored-picker.popover";
import { AutofocusDirective } from "../../../shared/autofocus.directive";
import { AvatarComponent } from "../../../shared/avatar.component";
import { CardKeyDisplayService } from "../../../shared/card-key-display.service";
import { formatDate } from "../../../shared/date-format";
import { FitLabelsDirective } from "../../../shared/fit-labels.directive";
import { MenuDirective } from "../../../shared/menu.directive";
import { MinuteClockService } from "../../../shared/minute-clock.service";
import type { PickerGroup } from "../../../shared/picker-list.component";
import { byPosition } from "../../../shared/position-sort";
import { priorityRankHeat } from "../../../shared/priority-rank";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { BoardMenuCoordinator } from "../board-menu-coordinator.service";
import { BoardState } from "../board-state";
import { CardActionsMenuPopover } from "../card-actions-menu.popover";
import { CardDragCoordinator } from "../card-drag-coordinator.service";
import { CARD_DRAG_START_DELAY } from "../card-drag-scroll";
import { CardLabelsComponent } from "../card-labels.component";
import { openCardDetailInNewTab } from "../card-navigation.util";
import { DatePickerPopover } from "../date-picker.popover";
import { formatDueDate, isDueSoon, isOverdue } from "../due-date.util";
import { LabelPickerPopover } from "../label-picker.popover";
import type { BulkCardMenuPayload, BulkCardSelectionPayload, BulkListSelectionPayload, CardDropPayload } from "../list.component";
import { MemberPickerPopover } from "../member-picker.popover";
import { SelectPickerPopover } from "../select-picker.popover";
import { hasTimeInProgress, timeInProgressChip, type TimeInProgressChip } from "../time-in-progress.util";
import { FilterBarComponent, type FilterLabel, type FilterMember } from "./filter-bar.component";
import { IN_PROGRESS_COLUMN_ID } from "./export.util";
import type { FilterValue } from "./filter.types";
import { groupCards, sortGroupCards } from "./group-by.util";
import {
  aggregateKeyForColumn,
  computeAggregateValues,
  computeSummaryRowsFor,
  type TableAggregateInputs,
} from "./table-aggregates.util";
import { TableCellEditorService } from "./table-cell-editor.service";
import {
  ROW_INTERACTION_STOP_SELECTOR,
  applySavedColumnOrder,
  builtinColumnIcon,
  builtinColumnLabel,
  formatRelativeTime,
} from "./table-columns.util";
import { TableExportService, type TableExportContext } from "./table-export.service";
import { TableLayoutService } from "./table-layout.service";
import {
  EMPTY_CARDS,
  GROW_NEAR_BOTTOM_PX,
  INITIAL_ROW_CAP,
  NO_BREAKDOWN,
  qualifiedName,
  ROW_CAP_PAGE,
  SHORT_BUILT_IN_COLUMNS,
  SHORT_TEXT_MAX_CHARS,
  TABLE_TEXT,
  TITLE_COLUMN_ID,
  UNKNOWN_VALUE,
  type ColumnItem,
  type GroupByOption,
  type HostedTableCardReorder,
  type TableRunGroup,
  type TableSummaryRow,
} from "./table-text.util";
import type {
  AggregateConfig,
  AggregateMetric,
  AnyCard,
  AnyCustomField,
  AnyLabel,
  AnyList,
  AnyMember,
  CardGroup,
  GroupBy,
  SortBy,
  SourceBoardRef,
  SourceOrganisationRef,
  SourceWorkspaceRef,
} from "./table-view.types";
import { CROSS_BOARD_GROUP_BY_OPTIONS, GROUP_BY_OPTIONS, SORT_BY_OPTIONS } from "./table-view.types";
import {
  readAggregateConfig,
  readAggregateSplitBy,
  readColumnOrder,
  readColumnVisibility,
  readColumnWidths,
  readGroupBy,
  readSortBy,
  writeAggregateConfig,
  writeAggregateSplitBy,
  writeColumnOrder,
  writeColumnVisibility,
  writeColumnWidths,
  writeGroupBy,
  writeSortBy,
  type ColumnWidths,
} from "./view-preference";
import { GlyphColorPipe } from "../../../shared/glyph-color";

export type { HostedTableCardReorder, TableRunGroup, TableSummaryRow };

/** Stable empty picker for a card whose workspace has no loaded lists. */
const EMPTY_STATUS_GROUPS: PickerGroup[] = [{ id: "lists", options: [] }];

@Component({
  selector: "k-board-table-view",
  standalone: true,
  imports: [GlyphColorPipe,
    NgTemplateOutlet,
    MenuDirective,
    AnchoredPanelDirective,
    AnchoredPickerPopover,
    AutofocusDirective,
    AvatarComponent,
    CardActionsMenuPopover,
    CardLabelsComponent,
    CdkDrag,
    CdkDragHandle,
    CdkDropList,
    CdkDropListGroup,
    DatePickerPopover,
    FilterBarComponent,
    FitLabelsDirective,
    LabelPickerPopover,
    MemberPickerPopover,
    SelectPickerPopover,
    TooltipDirective,
  ],
  providers: [TableLayoutService, TableCellEditorService, TableExportService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./board-table-view.component.html",
  styleUrl: "./board-table-view.component.scss",
})
export class BoardTableViewComponent implements OnDestroy {
  private readonly gettingStarted = inject(GettingStartedService);
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly clock = inject(MinuteClockService);
  private readonly notifications = inject(NotificationsService);
  private readonly menuCoordinator = inject(BoardMenuCoordinator);
  protected readonly layout = inject(TableLayoutService);
  readonly editor = inject(TableCellEditorService);
  private readonly exporter = inject(TableExportService);
  /**
   * Row drags report through the shared coordinator like lane drags do. Each run is a CDK drop list
   * sorted against the geometry measured at drag start, so the board's socket bridge and Global Work
   * hold a teammate's changes until the row is released (see BoardSocketBridge).
   */
  private readonly cardDrag = inject(CardDragCoordinator);
  private rowDragGroupKey: string | null = null;
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;

  /** Bound tooltip and aria text the template switches between; see TABLE_TEXT. */
  protected readonly text = TABLE_TEXT;

  readonly boardId = input.required<string>();
  readonly boardName = input($localize`:Fallback board name before the board has loaded:Board`);
  readonly workspaceId = input<string | null>(null);
  readonly cards = input.required<AnyCard[]>();
  readonly lists = input.required<AnyList[]>();
  readonly customFields = input<AnyCustomField[]>([]);
  readonly cardLabels = input<AnyLabel[]>([]);
  readonly members = input<AnyMember[]>([]);
  readonly labelsByCard = input<Map<string, AnyLabel[]>>(new Map());
  readonly assigneesByCard = input<Map<string, AnyMember[]>>(new Map());
  readonly customFieldValuesByCardAndField = input<Map<string, Map<string, CardCustomFieldValue>>>(new Map());
  readonly filteredCardIds = input<Set<string> | null>(null);
  /**
   * "Up next" queue positions by card id, worn as a rank pill beside the title — the same pill the
   * board tile wears, so the queue reads identically whichever display is showing. Empty when the
   * host has no focused person (a plain board page passes the viewer's own queue).
   */
  readonly priorityRanksByCard = input<Map<string, number>>(new Map());
  /**
   * Hosted groups can repeat one card in several meaningful rows (for example, one shared card in
   * two people's priority queues), where a card-id-only rank map would collapse those ranks.
   */
  readonly priorityRanksByGroup = input<ReadonlyMap<string, ReadonlyMap<string, number>>>(new Map());

  // Drives the rank pill's --rank-heat: the top of the queue wears a deeper accent tint.
  protected readonly rankHeat = priorityRankHeat;

  readonly selectedCardId = input<string | null>(null);
  readonly bulkSelectedCardIds = input<Set<string>>(new Set());
  readonly canEdit = input(true);
  readonly canEditRole = input(true);
  readonly currentUserId = input<string | null>(null);
  readonly loading = input(false);
  readonly filterBarValue = input<FilterValue | null>(null);
  readonly filterLabels = input<FilterLabel[]>([]);
  readonly filterMembers = input<FilterMember[]>([]);
  readonly filterCustomFields = input<AnyCustomField[]>([]);
  readonly completedFrom = input("");
  readonly completedTo = input("");
  readonly completedLabel = input($localize`:Completed-date filter button when no range is chosen:Choose date range`);
  readonly archived = input(false);
  readonly searchQuery = input("");

  // ── Cross-board embedding ───────────────────────────────────────────────────────────────
  // Empty on a board, where every row shares one source and a Board column would repeat the page
  // title on every line. Supplying them turns on the Board column and the source group-by axes.
  readonly sourceBoards = input<SourceBoardRef[]>([]);
  readonly sourceWorkspaces = input<SourceWorkspaceRef[]>([]);
  readonly sourceOrganisations = input<SourceOrganisationRef[]>([]);
  /**
   * Optional host-owned grouping and order. The regular board table derives groups from card
   * fields; relation-backed views such as personal priority queues already have a real grouping and
   * sequence that must not be re-derived from assignees or card positions.
   */
  readonly hostCardGroups = input<readonly CardGroup[] | null>(null);
  /** Cards whose host-owned relation may be reordered, keyed by hosted group. */
  readonly hostReorderableCardIdsByGroup = input<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  /** Picker contents for the optional add action in each hosted group header. */
  readonly hostAddGroupsByGroup = input<ReadonlyMap<string, PickerGroup[]>>(new Map());
  /**
   * Group/sort supplied by the host instead of the table's own toolbar menus.
   *
   * Global Work persists both in its saved-view definition and already renders the controls in its
   * page toolbar, so the table defers rather than putting a second, differently-scoped pair of
   * menus on the same screen. `null` keeps the table's own controls, which is the board default.
   */
  readonly hostGroupBy = input<GroupBy | null>(null);
  readonly hostSortBy = input<SortBy | null>(null);
  /**
   * Complete table presentation supplied by a saved-view host.
   *
   * When present, changes are emitted back to the host instead of being written to the table's
   * lens-wide localStorage scope. Board tables leave this null and retain their local preferences.
   */
  readonly hostPresentation = input<WorkTablePresentation | null>(null);
  /**
   * Optional host-owned fold state. Global Work uses this so its table groups survive navigation;
   * board tables keep the transient local behavior by leaving it null.
   */
  readonly hostCollapsedGroupKeys = input<readonly string[] | null>(null);
  /** Overrides the default `board:<id>:table` localStorage namespace for column and aggregate prefs. */
  readonly preferenceScope = input<string | null>(null);
  /**
   * Cards the viewer may actually edit, or null for "all of them".
   *
   * A cross-board sheet routinely mixes boards where the viewer is an editor with boards where they
   * are an observer. Gating on the page-wide `canEdit` alone would offer editors' affordances on
   * rows the API will reject.
   */
  readonly editableCardIds = input<Set<string> | null>(null);
  /** Off where the host owns search and filtering in its own toolbar. */
  readonly showSearch = input(true);
  readonly showFilterBar = input(true);
  /**
   * On where the host has its own card composer. The add-row button then asks the host to open it
   * (via `composeRequested`) instead of expanding a title-only input inside the table.
   */
  readonly hostOwnsComposer = input(false);
  /** Off when the embedding host has no useful grouping or summary-breakdown controls. */
  readonly showGroupingControl = input(true);
  /**
   * On where the host places the table's controls in its own page toolbar (`groupControlTemplate`
   * and `tableToolsTemplate`), so the sheet opens directly under that toolbar instead of under a
   * second control row of its own. The templates are declared here, so their bindings and menus
   * still belong to this component wherever they render.
   */
  readonly hostRendersControls = input(false);
  private readonly groupControlTemplate = viewChild.required<TemplateRef<unknown>>("groupControlTemplate");
  private readonly tableToolsTemplate = viewChild.required<TemplateRef<unknown>>("tableToolsTemplate");
  private readonly rendered = signal(false);
  /**
   * The two templates a `hostRendersControls` host places: `group` (Group, or the summary breakdown
   * under a host-owned grouping) and `tools` (Columns, Sort, collapse-all, overflow menu).
   *
   * Null until this component has rendered once. A host toolbar sits before the table in the DOM, so
   * it is checked first; handing the templates over as soon as the query resolves would render them
   * before this component's required inputs are bound.
   */
  readonly hostControls = computed(() =>
    this.rendered() ? { group: this.groupControlTemplate(), tools: this.tableToolsTemplate() } : null,
  );
  /**
   * Any of those controls away from its default, for the host's collapsed-toolbar indicator. Only the
   * ones the templates actually render: a host-owned sort is the host's own control to report.
   */
  readonly hostControlsSet = computed(() =>
    (this.showGroupingControl() && this.groupIsSet()) || (!this.hostSortBy() && this.sortIsSet()) || this.columnsIsSet(),
  );
  /** Labels are part of every table's default scan; a host may still opt out explicitly. */
  readonly labelsVisibleByDefault = input(true);
  /** Lets a priority-focused host show the viewer/group-specific queue position by default. */
  readonly priorityVisibleByDefault = input(false);
  /** Off where the host has no bulk-selection handlers wired. */
  readonly showRowSelection = input(true);
  /**
   * Off where a new row has no unambiguous home: a cross-board group names a status or an assignee,
   * not a board, so there is nothing to create the card in.
   */
  readonly canCreate = input(true);

  readonly cardOpened = output<string>();
  readonly hostCollapsedGroupKeysChange = output<string[]>();
  readonly hostPresentationChange = output<WorkTablePresentation>();
  readonly hostCardReordered = output<HostedTableCardReorder>();
  readonly hostCardAdded = output<{ groupKey: string; cardId: string }>();
  readonly hostCardDragStarted = output<void>();
  readonly hostCardDragEnded = output<void>();
  /** Only reachable from the cross-board Board column. */
  readonly boardOpened = output<string>();
  readonly cardCreated = output<AnyCard>();
  /**
   * Emitted instead of opening the inline title input when the host owns a card composer. The board
   * routes every "add card" affordance to one dialog; Global Work has no equivalent and keeps the
   * inline row.
   */
  readonly composeRequested = output<{ listId: string }>();
  readonly bulkSelectionRequested = output<BulkCardSelectionPayload>();
  readonly bulkMenuRequested = output<BulkCardMenuPayload>();
  readonly bulkListSelectionRequested = output<BulkListSelectionPayload>();
  readonly bulkSelectionCleared = output<void>();
  readonly cardDropped = output<CardDropPayload>();
  readonly filterValueChange = output<FilterValue>();
  readonly filterOpened = output<void>();
  readonly completedChange = output<{ from: string; to: string }>();
  readonly completedClear = output<void>();
  readonly archivedChange = output<boolean>();
  readonly filterClearAll = output<void>();
  readonly searchQueryChange = output<string>();
  /**
   * The table resets its own local preferences before emitting this. Embedded hosts use the event to
   * reset the group/sort values they own; a board table leaves it unhandled because both are local.
   */
  readonly resetRequested = output<void>();

  // Per board by default, so one board's column widths never leak onto another. A cross-board host
  // supplies its own namespace instead — its sheet is not any single board's.
  private readonly prefScope = computed(() => this.preferenceScope() ?? `board:${this.boardId()}:table`);
  readonly columnVisibility = signal<Record<string, boolean>>({});
  readonly columnOrder = signal<string[]>([]);
  readonly columnWidths = signal<ColumnWidths>({});
  readonly sortBy = signal<SortBy>("position");
  readonly groupBy = signal<GroupBy>("list");
  /** What the sheet is actually grouped and sorted by, host control taking precedence. */
  readonly effectiveGroupBy = computed<GroupBy>(() => this.hostGroupBy() ?? this.groupBy());
  readonly effectiveSortBy = computed<SortBy>(() => {
    const sort = this.hostSortBy() ?? this.sortBy();
    if (!this.inProgressEnabled() && sort.startsWith("in-progress-")) return "position";
    return !this.timelineEnabled() && sort.startsWith("start-") ? "position" : sort;
  });
  readonly inProgressEnabled = computed(() => this.crossBoard() ? this.sourceBoards().some((board) => board.inProgressEnabled !== false) : this.state.inProgressEnabled());
  /** Start dates belong to the Timeline; a workspace that switched it off has no Start date column. */
  readonly timelineEnabled = computed(() => this.crossBoard() ? this.sourceBoards().some((board) => board.timelineEnabled !== false) : this.state.timelineEnabled());
  readonly crossBoard = computed(() => this.sourceBoards().length > 0);
  /** More than one list/label/custom-field vocabulary in play, since all three are workspace-scoped. */
  readonly crossWorkspace = computed(() => this.sourceWorkspaces().length > 1);
  private readonly workspaceNameById = computed(
    () => new Map(this.sourceWorkspaces().map((workspace) => [workspace.id, workspace.name])),
  );
  /**
   * True when the table is a pane inside another page rather than the page itself.
   *
   * Inferred from the host having taken over search and filtering, because that is the same
   * decision: a host that owns the chrome also owns the frame around it, so the sheet stops drawing
   * its own top border and lets its remaining controls sit at the trailing edge.
   */
  readonly embedded = computed(() => !this.showSearch() && !this.showFilterBar());
  /** Secondary dimension every summary is broken down by ("none" = one subtotal per group). */
  readonly aggregateSplitBy = signal<GroupBy>("none");
  readonly aggregateConfig = signal<AggregateConfig>({});
  readonly rowRenderCap = signal(INITIAL_ROW_CAP);
  private readonly localCollapsedGroups = signal<Set<string>>(new Set());
  /** Group keys folded shut, supplied by an embedding host or transiently owned by a board table. */
  readonly collapsedGroups = computed(() => {
    const hosted = this.hostCollapsedGroupKeys();
    return hosted === null ? this.localCollapsedGroups() : new Set(hosted);
  });

  readonly columnsOpen = signal(false);
  // The show/hide panel has two triggers — the toolbar button and the `+` at the end of the header
  // row — but only one instance in the DOM. Anchoring to the element that opened it keeps the panel
  // beside whichever one was clicked; without this it always resolved to its toolbar parent.
  readonly columnsAnchor = signal<HTMLElement | null>(null);
  readonly sortOpen = signal(false);
  readonly groupOpen = signal(false);
  readonly moreOpen = signal(false);
  readonly aggregateOpenFieldId = signal<string | null>(null);
  readonly creatingTask = signal(false);
  /** List whose run label is currently showing an inline composer, if any. */
  readonly runComposeListId = signal<string | null>(null);
  readonly runTaskTitle = signal("");
  readonly actionsMenuPoint = signal<{ x: number; y: number } | null>(null);
  readonly activeActionsCardId = computed(() => this.menuCoordinator.activeCardMenuId());
  readonly hostAddOpenGroupKey = signal<string | null>(null);

  readonly sortedLists = computed(() => [...this.lists()].sort(byPosition));
  readonly sortedCustomFields = computed(() =>
    [...this.customFields()].filter((field) => !field.archivedAt).sort(byPosition),
  );
  readonly customFieldById = computed(() => new Map(this.sortedCustomFields().map((field) => [field.id, field])));
  readonly listById = computed(() => new Map(this.lists().map((list) => [list.id, list])));
  readonly memberById = computed(() => new Map(this.members().map((member) => [member.userId, member])));

  // "board" appears only when the rows actually come from several boards; on a board page it would
  // repeat the page title on every line.
  readonly availableColumns = computed(() => [
    "priority",
    "status",
    ...(this.crossBoard() ? ["board"] : []),
    "assignees",
    ...(this.timelineEnabled() ? ["start"] : []),
    "due",
    ...(this.inProgressEnabled() ? ["inProgress"] : []),
    "labels",
    "checklist",
    "created",
    "updated",
    ...this.sortedCustomFields().map((field) => `cf:${field.id}`),
  ]);

  readonly visibleColumns = computed(() => {
    const visibility = this.columnVisibility();
    const visible = this.availableColumns().filter((id) => this.columnIsVisible(id, visibility));
    return applySavedColumnOrder(visible, this.columnOrder());
  });

  readonly pickableColumns = computed<ColumnItem[]>(() =>
    this.availableColumns().map((id) => ({
      id,
      label: this.columnLabel(id),
      icon: this.columnIcon(id),
      visible: this.columnIsVisible(id, this.columnVisibility()),
    })),
  );

  private readonly scrollEl = viewChild<ElementRef<HTMLElement>>("scrollEl");

  private readonly columnTrackLayout = computed(() =>
    this.layout.computeColumnTrackWidths(this.visibleColumns(), this.columnWidths()),
  );

  readonly gridTemplate = computed(() => this.columnTrackLayout().gridTemplate);
  /**
   * A Title column this narrow (a capped tablet sheet, or one dragged in by hand) cannot spare the
   * card key its ~11ch: with the touch-visible open button beside it, the key left a word or two of
   * title. The key yields there for this view only; the viewer's key preference is untouched, and
   * the stacked phone layout still shows it in full on its own line.
   */
  readonly compactTitle = computed(() => this.columnTrackLayout().compactTitle);

  readonly groupingContext = computed(() => ({
    lists: this.lists(),
    labels: this.cardLabels(),
    members: this.members(),
    labelsByCard: this.labelsByCard(),
    assigneesByCard: this.assigneesByCard(),
    customFields: this.customFields(),
    customFieldValuesByCardAndField: this.customFieldValuesByCardAndField(),
    currentUserId: this.currentUserId(),
    boards: this.sourceBoards(),
    workspaces: this.sourceWorkspaces(),
    organisations: this.sourceOrganisations(),
  }));

  readonly visibleCards = computed(() => {
    const ids = this.filteredCardIds();
    return ids ? this.cards().filter((card) => ids.has(card.id)) : this.cards();
  });

  readonly resolvedFilterValue = computed<FilterValue>(() => this.filterBarValue() ?? ({
    labelIds: [],
    memberIds: [],
    listIds: [],
    boardIds: [],
    cfConditions: [],
    showUnreadOnly: false,
    showOverdueOnly: false,
    showInactiveOnly: false,
    showInProgressOnly: false,
    showPrioritySetOnly: false,
    showReminderSetOnly: false,
    showBlockedOnly: false,
    showRepeatingOnly: false,
  }));

  /** Rank of each list in board order, so manual sort can order by list before ordering within it. */
  private readonly listRank = computed(() => new Map(this.sortedLists().map((list, index) => [list.id, index])));

  private qualifiedListLabel(listId: string, label: string): string {
    const workspaceId = this.listById().get(listId)?.workspaceId;
    const workspace = workspaceId ? this.workspaceNameById().get(workspaceId) : undefined;
    return workspace ? qualifiedName(workspace, label) : label;
  }

  /**
   * The sheet's groups, in render order.
   *
   * Routed through the shared `groupCards` helper so board and cross-board tables bucket and order a
   * dimension identically — a card with two labels appears under both.
   */
  readonly groups = computed<CardGroup[]>(() => {
    const hosted = this.hostCardGroups();
    if (hosted !== null) return hosted.map((group) => ({ ...group, cards: [...group.cards] }));
    const cards = this.visibleCards();
    const mode = this.effectiveGroupBy();
    // No groups at all rather than a column of empty blocks, which is what lets the sheet fall
    // through to its empty state and hand the single bottom add row back to a board with no cards.
    if (!cards.length) return [];
    if (mode === "none") {
      // One unlabelled block. Its empty name is what suppresses the run header downstream.
      return [{ key: "all", label: "", icon: null, color: null, acceptsDrop: false, meta: {}, cards: this.flatSorted(cards) }];
    }
    // `groupByList` enumerates every live list, empty ones included, which is deliberate: an empty
    // status still has an add row and is where its first card goes. Under a filter it is only noise —
    // a narrowed table would be mostly blocks with nothing in them — so those are dropped.
    const filtered = this.filteredCardIds() !== null;
    const groups = groupCards(cards, mode, this.effectiveSortBy(), this.groupingContext())
      .filter((group) => !filtered || group.cards.length > 0)
      // Lists are workspace-scoped and their names repeat, so across workspaces "Doing" would head
      // several unrelated blocks. Qualified here rather than in the list names themselves, because
      // the status *cell* is a narrow pill that a workspace prefix would clip the status out of.
      .map((group) => (mode === "list" && this.crossWorkspace() && group.meta.listId
        ? { ...group, label: this.qualifiedListLabel(group.meta.listId, group.label) }
        : group));
    // `groupByList` only enumerates live lists, so a card sitting in a list that has since been
    // archived is claimed by no group. Silently dropping rows from a table is worse than an extra
    // block, so anything unclaimed is collected rather than lost.
    const claimed = new Set(groups.flatMap((group) => group.cards.map((card) => card.id)));
    const orphans = cards.filter((card) => !claimed.has(card.id));
    if (!orphans.length) return groups;
    return [...groups, {
      key: "__ungrouped__",
      label: $localize`:Group heading for cards in an archived or missing list:Ungrouped`,
      icon: "circle-dashed",
      color: null,
      acceptsDrop: false,
      meta: {},
      cards: sortGroupCards(orphans, this.effectiveSortBy()),
    }];
  });

  priorityRankFor(groupKey: string, cardId: string): number | null {
    return this.priorityRanksByGroup().get(groupKey)?.get(cardId)
      ?? this.priorityRanksByCard().get(cardId)
      ?? null;
  }

  /**
   * The widest key among the visible cards, rendered invisibly inside every key cell so all keys
   * occupy the same slot and the titles after them line up. Keys are proportional text, so the
   * slot is measured by the browser in the real font rather than estimated from a character count.
   */
  readonly keySlotSizer = computed(() => {
    let widest = "";
    for (const card of this.visibleCards()) {
      if (card.key.length > widest.length) widest = card.key;
    }
    return widest;
  });

  /**
   * Every card on the sheet once, in the order the groups render them.
   *
   * Deduplicated because a multi-value dimension repeats a card in each bucket it belongs to, and
   * every consumer of this list — the count, the aggregates, shift-range selection, select-all —
   * means "the distinct cards in this view", not "the rows drawn".
   */
  readonly rows = computed<AnyCard[]>(() => {
    const seen = new Set<string>();
    const rows: AnyCard[] = [];
    for (const group of this.groups()) {
      for (const card of group.cards) {
        if (seen.has(card.id)) continue;
        seen.add(card.id);
        rows.push(card);
      }
    }
    return rows;
  });

  /**
   * Export keeps the table's filtered order, but a live bulk selection narrows it further. An empty
   * selection retains the long-standing "export this view" behavior; a non-empty one means exactly
   * the selected cards that are present in the current view.
   */
  readonly exportRows = computed<AnyCard[]>(() => {
    const rows = this.rows();
    const selected = this.bulkSelectedCardIds();
    return selected.size ? rows.filter((card) => selected.has(card.id)) : rows;
  });

  readonly exportScopeLabel = computed(() => {
    const count = this.exportRows().length;
    if (!this.bulkSelectedCardIds().size) {
      return icu($localize`:Export menu note - how many cards will be exported:{count, plural, one {# card in this view} other {# cards in this view}}`, { count });
    }
    return icu($localize`:Export menu note - how many selected cards will be exported:{count, plural, one {# selected card} other {# selected cards}}`, { count });
  });

  readonly footerCount = computed(() => this.rows().length);

  /**
   * Manual sort has to be compound when grouping is off, unlike everywhere else that sorts by
   * `position`.
   *
   * `cards.position` is per-list — `BoardState.positionForCardDrop` derives it from the target list's
   * own cards — so every list independently runs 1000, 2000, 3000… Comparing that number across a
   * board-wide flat list interleaves lists by a value that only means anything inside one: the fourth
   * card of Backlog sorts below the first card of Done, and cards at the same rank in two lists tie.
   * Ordering by list first makes the ungrouped grid read exactly like the kanban scanned
   * left-to-right, top-to-bottom. Every other sort mode is already total across the board.
   */
  private flatSorted(cards: AnyCard[]): AnyCard[] {
    const sorted = sortGroupCards(cards, this.effectiveSortBy());
    if (this.effectiveSortBy() !== "position") return sorted;
    const rank = this.listRank();
    // A card whose list is missing (archived, or not yet arrived over realtime) sorts to the end
    // rather than to the top, which is where a -1 rank would silently put it.
    const rankOf = (listId: string) => rank.get(listId) ?? Number.MAX_SAFE_INTEGER;
    return sorted.sort((a, b) => rankOf(a.listId) - rankOf(b.listId) || Number(a.position) - Number(b.position));
  }

  readonly targetList = computed(() => {
    const selected = this.filterBarValue()?.listIds ?? [];
    if (selected.length === 1) return this.listById().get(selected[0]!) ?? null;
    return this.sortedLists()[0] ?? null;
  });

  private readonly sourceBoardById = computed(() => new Map(this.sourceBoards().map((board) => [board.id, board])));

  /**
   * The lists a given card may legally move between.
   *
   * Lists are workspace-scoped, so a cross-board sheet holds several disjoint sets of them and only
   * the card's own workspace can receive it — offering the rest would be a picker whose other half
   * always 400s. On a board there is one workspace and this is just every list.
   */
  listsForCard(card: AnyCard): AnyList[] {
    if (!this.crossBoard()) return this.sortedLists();
    const workspaceId = this.sourceBoardById().get(card.boardId)?.workspaceId;
    if (!workspaceId) return this.sortedLists();
    return this.sortedLists().filter((list) => list.workspaceId === workspaceId);
  }

  private readonly defaultStatusGroups = computed<PickerGroup[]>(() => [{
    id: "lists",
    options: this.sortedLists().map((list) => ({
      id: list.id,
      label: list.name,
      icon: list.icon || "list",
      color: list.color,
    })),
  }]);

  private readonly statusGroupsByWorkspace = computed(() => {
    const grouped = new Map<string, PickerGroup[]>();
    if (!this.crossBoard()) return grouped;
    const listsByWorkspace = new Map<string, AnyList[]>();
    for (const list of this.sortedLists()) {
      const bucket = listsByWorkspace.get(list.workspaceId);
      if (bucket) bucket.push(list);
      else listsByWorkspace.set(list.workspaceId, [list]);
    }
    for (const [workspaceId, lists] of listsByWorkspace) {
      grouped.set(workspaceId, [{
        id: "lists",
        options: lists.map((list) => ({
          id: list.id,
          label: list.name,
          icon: list.icon || "list",
          color: list.color,
        })),
      }]);
    }
    return grouped;
  });

  // One ungrouped run of options, matching every other list picker in the app. Emitting a group per
  // list gave each one a heading identical to its own single option, so the popover read as every
  // status printed twice.
  statusGroupsFor(card: AnyCard): PickerGroup[] {
    if (!this.crossBoard()) return this.defaultStatusGroups();
    const workspaceId = this.sourceBoardById().get(card.boardId)?.workspaceId;
    if (!workspaceId) return this.defaultStatusGroups();
    // A workspace with no loaded lists offers none: lists from another workspace would only be
    // rejected by the server.
    return this.statusGroupsByWorkspace().get(workspaceId) ?? EMPTY_STATUS_GROUPS;
  }

  /**
   * Whether this specific row is editable. `canEdit` is the page-wide gate (role plus connectivity);
   * `editableCardIds` narrows it per row for sheets that span boards the viewer only observes.
   */
  canEditCard(card: AnyCard): boolean {
    if (!this.canEdit()) return false;
    const editable = this.editableCardIds();
    return editable === null || editable.has(card.id);
  }

  boardFor(card: AnyCard): SourceBoardRef | null {
    return this.sourceBoardById().get(card.boardId) ?? null;
  }

  // Per row rather than a precomputed map: the counts signal changes on every notification the socket
  // delivers, and rebuilding a map over the whole sheet on each one costs more than the row reads.
  unreadCount(cardId: string): number {
    return this.notifications.cardUnreadCount(cardId);
  }

  /** The dot carries no digits, so this is the only place the row states how many. */
  unreadLabel(cardId: string): string {
    return unreadMarkLabel(this.unreadCount(cardId));
  }

  readonly sortOptions = computed(() => SORT_BY_OPTIONS.filter((option) =>
    (this.inProgressEnabled() || !option.value.startsWith("in-progress-"))
    && (this.timelineEnabled() || !option.value.startsWith("start-"))));

  readonly groupByOptions = computed<GroupByOption[]>(() => [
    ...GROUP_BY_OPTIONS,
    // Only where rows come from more than one board; on a board these would each produce a single
    // block named after the page you are already on.
    ...(this.crossBoard() ? CROSS_BOARD_GROUP_BY_OPTIONS : []),
    ...this.sortedCustomFields().map((field) => ({
      value: `cf:${field.id}` as GroupBy,
      // Same label the column header carries, so a workspace-qualified field reads the same in both.
      label: this.columnLabel(`cf:${field.id}`),
      icon: field.icon || "forms",
    })),
  ]);

  // Anything groupable except the axis already in use: breaking a group down by its own dimension
  // puts every card of that group in one bucket, which is the group over again.
  readonly splitByOptions = computed<GroupByOption[]>(() => [
    { value: "none", label: NO_BREAKDOWN, icon: "minus" },
    ...this.groupByOptions().filter((option) => option.value !== "none" && option.value !== this.effectiveGroupBy()),
  ]);

  readonly groupByLabel = computed(() =>
    this.groupByOptions().find((option) => option.value === this.effectiveGroupBy())?.label ?? GROUP_BY_OPTIONS[0]!.label,
  );
  readonly splitByLabel = computed(() =>
    this.splitByOptions().find((option) => option.value === this.aggregateSplitBy())?.label ?? NO_BREAKDOWN,
  );
  readonly sortByLabel = computed(() =>
    SORT_BY_OPTIONS.find((option) => option.value === this.effectiveSortBy())?.label ?? $localize`:Sort order label - cards in their hand-arranged order:Manual`,
  );

  /**
   * Trigger text for the menu buttons, shared by the visible label, the tooltip and `aria-label`.
   * One source: below the label-drop breakpoint these are icon-only, so the tooltip *is* the label and
   * the two must not be able to say different things.
   *
   * The Group trigger becomes Breakdown when the host owns grouping — then the only dimension left
   * here is the one the footer summaries cross-tab against.
   */
  readonly groupTriggerLabel = computed(() => {
    if (!this.hostGroupBy()) return $localize`:Toolbar button showing the current grouping:Group: ${this.groupByLabel()}:grouping:`;
    return this.splitActive()
      ? $localize`:Toolbar button showing the dimension totals are broken down by:Breakdown: ${this.splitByLabel()}:dimension:`
      : $localize`:Toolbar button that breaks totals down by a second dimension:Breakdown`;
  });
  readonly sortTriggerLabel = computed(() => $localize`:Toolbar button showing the current sort order:Sort: ${this.sortByLabel()}:sortOrder:`);

  /**
   * Group / Sort / Columns away from this sheet's defaults, driving the one canonical accent
   * treatment on their triggers. Kept separate from the `is-open` menu state: "the menu is showing"
   * and "this control is changing what you see" are different facts and used to share one class.
   *
   * When the host owns grouping the Group button *is* the breakdown control, so what counts as set
   * there is a live breakdown rather than a non-default group axis.
   */
  readonly groupIsSet = computed(() =>
    this.hostGroupBy() ? this.splitActive() : this.effectiveGroupBy() !== "list",
  );
  readonly sortIsSet = computed(() => this.effectiveSortBy() !== "position");
  /**
   * Only an explicit override counts. `columnVisibility` is sparse — an id absent from it takes the
   * shape-dependent default from `columnIsVisible` — so comparing against that default is what keeps
   * "I re-ticked the box I had unticked" from reading as engaged.
   */
  readonly columnsIsSet = computed(() => {
    const visibility = this.columnVisibility();
    return this.availableColumns().some(
      (id) => id in visibility && visibility[id] !== this.defaultColumnVisible(id),
    );
  });

  constructor() {
    this.editor.attach({
      cards: () => this.cards(),
      assigneesByCard: () => this.assigneesByCard(),
      labelsByCard: () => this.labelsByCard(),
      canEditCard: (card) => this.canEditCard(card),
      canEditColumn: (card, col) => this.canEditColumn(card, col),
      rowIsLocked: (cardId) => this.rowIsLocked(cardId),
      consumedBySelection: (card, event) => this.consumedBySelection(card, event),
      columnLabel: (col) => this.columnLabel(col),
      customFieldForColumn: (col) => this.customFieldForColumn(col),
      valueFor: (cardId, fieldId) => this.valueFor(cardId, fieldId),
    });

    afterNextRender(() => this.rendered.set(true));
    effect(() => {
      const scope = this.prefScope();
      const hosted = this.hostPresentation();
      const loading = this.loading();
      untracked(() => {
        this.columnVisibility.set(hosted?.columnVisibility ?? readColumnVisibility(scope) ?? {});
        this.columnOrder.set(hosted?.columnOrder ?? readColumnOrder(scope) ?? []);
        this.columnWidths.set(hosted?.columnWidths ?? readColumnWidths(scope) ?? {});
        this.sortBy.set(readSortBy(scope) ?? "position");
        this.groupBy.set(this.validDimension(readGroupBy(scope), "list", loading));
        this.aggregateConfig.set(hosted?.aggregates ?? readAggregateConfig(scope) ?? {});
        this.aggregateSplitBy.set(this.validDimension(
          hosted ? hosted.aggregateSplitBy as GroupBy : readAggregateSplitBy(scope),
          "none",
          loading,
        ));
        this.rowRenderCap.set(INITIAL_ROW_CAP);
        this.localCollapsedGroups.set(new Set());
      });
    });
    // Grouping changes how much of the sheet one screen holds, so the incremental cap starts over.
    // Collapse state goes with it: group keys are dimension-scoped, so keeping them would fold a
    // block of the new axis that happens to collide with a key from the old one. Driven off the
    // effective axis rather than `setGroupBy`, so a host-supplied change resets the same way.
    effect(() => {
      this.effectiveGroupBy();
      untracked(() => {
        this.rowRenderCap.set(INITIAL_ROW_CAP);
        this.localCollapsedGroups.set(new Set());
      });
    });
    // The scrollport only exists once the view has rendered, and it is re-created whenever the sheet
    // is torn down and rebuilt, so the observer is attached from the query rather than once on init.
    effect(() => {
      const el = this.scrollEl()?.nativeElement;
      if (el) untracked(() => this.layout.observeScrollport(el, () => this.visibleColumns()));
    });
    // A template `(scroll)` binding marks this component dirty on every scroll event, even when the
    // handler returns without growing the slice — and a dirty pass here re-runs the per-row bindings
    // for every rendered cell. Keep the hot path outside Angular's event wrapper, coalesce the
    // threshold check into one rAF, and drop the listener once every row is mounted. Same pattern
    // k-list already uses for its lane.
    effect((onCleanup) => {
      const el = this.scrollEl()?.nativeElement;
      if (!el || !this.hasHiddenRows()) return;
      let pendingFrame: number | null = null;
      const onScroll = () => {
        if (pendingFrame !== null) return;
        pendingFrame = requestAnimationFrame(() => {
          pendingFrame = null;
          this.onTableScroll(el);
        });
      };
      el.addEventListener("scroll", onScroll, { passive: true });
      onCleanup(() => {
        el.removeEventListener("scroll", onScroll);
        if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
      });
    });
  }

  // ── Collapsing ────────────────────────────────────────────────────────────
  toggleGroupCollapsed(key: string) {
    const next = new Set(this.collapsedGroups());
    if (!next.delete(key)) next.add(key);
    this.setCollapsedGroups(next);
  }

  isGroupCollapsed(key: string): boolean {
    return this.collapsedGroups().has(key);
  }

  // Only meaningful with more than one block; with grouping off there is nothing to fold away.
  readonly canCollapseGroups = computed(() => this.runGroups().length > 1);

  readonly allGroupsCollapsed = computed(() => {
    const groups = this.runGroups();
    return groups.length > 0 && groups.every((group) => group.collapsed);
  });

  toggleAllGroups() {
    if (this.allGroupsCollapsed()) {
      this.setCollapsedGroups(new Set());
      return;
    }
    this.setCollapsedGroups(new Set(this.runGroups().map((group) => group.key)));
  }

  private setCollapsedGroups(keys: Set<string>): void {
    if (this.hostCollapsedGroupKeys() !== null) {
      this.hostCollapsedGroupKeysChange.emit([...keys]);
      return;
    }
    this.localCollapsedGroups.set(keys);
  }

  /**
   * A stored dimension is only honoured if it still exists. A `cf:` axis whose field has since been
   * deleted or archived would otherwise leave the sheet silently ungrouped with the menu still
   * claiming otherwise, because `groupCards` falls back to no grouping on an unknown field.
   */
  private validDimension(value: GroupBy | null, fallback: GroupBy, deferCustomFieldValidation = false): GroupBy {
    if (!value) return fallback;
    if (!value.startsWith("cf:")) return value;
    // The table mounts while its board payload is still in flight. Keep a remembered custom-field
    // axis during that empty loading state, then validate it when loading completes; rejecting it on
    // the first pass would permanently replace a valid saved grouping with the fallback for this visit.
    if (deferCustomFieldValidation) return value;
    return this.customFieldById().has(value.slice(3)) ? value : fallback;
  }

  columnLabel(id: string): string {
    if (id === "status") return $localize`:Table column header - the list (status) the card is in:Status`;
    if (!id.startsWith("cf:")) return builtinColumnLabel(id);
    const field = this.customFieldById().get(id.slice(3));
    if (!field) return id;
    // Custom fields are workspace-scoped, and the same obvious names ("Client", "Hours") recur in
    // every workspace. On a cross-workspace sheet the bare name would leave two different fields
    // with one heading, so each carries the workspace it belongs to.
    if (!this.crossWorkspace()) return field.name;
    return qualifiedName(this.workspaceNameById().get(field.workspaceId) ?? $localize`:Stand-in when a workspace name is unknown:Workspace`, field.name);
  }

  /** Keeps the compact rank column readable while its picker/export name remains unambiguous. */
  columnHeaderLabel(id: string): string {
    return id === "priority" ? $localize`:Compact table column header - the card's rank in the Up next queue:Up next` : this.columnLabel(id);
  }

  columnIcon(id: string): string {
    if (id.startsWith("cf:")) return this.customFieldById().get(id.slice(3))?.icon || "forms";
    return builtinColumnIcon(id);
  }

  /**
   * Fields that share a line on the stacked phone card, two at a time. Only fields whose value fits
   * half the card (a date, a count, a chip, a face or two, one select option) pair, and only with a
   * neighbour in column order, so the card reads in the same order as the grid. Labels, the board
   * name, free text and multi-select fields (any of which can run to several values), and a short
   * field with no short neighbour, keep a full line. A text field counts as short only while every
   * value in it is (see `shortTextFieldIds`). The grid ignores this.
   */
  readonly pairedColumns = computed(() => {
    const shortText = this.shortTextFieldIds();
    const isShort = (col: string | undefined) => {
      if (col === undefined) return false;
      const field = this.customFieldForColumn(col);
      if (field?.type === "select") return !field.allowMultiple;
      if (field?.type === "text") return shortText.has(field.id);
      return SHORT_BUILT_IN_COLUMNS.has(col) || field?.type === "number" || field?.type === "date" || field?.type === "checkbox" || field?.type === "user";
    };
    const paired = new Set<string>();
    const columns = this.visibleColumns();
    for (let i = 0; i < columns.length; i++) {
      if (isShort(columns[i]) && isShort(columns[i + 1])) {
        paired.add(columns[i]!);
        paired.add(columns[++i]!);
      }
    }
    return paired;
  });

  /**
   * Visible text fields whose values all fit half a stacked card. Decided per column, not per card, so
   * every card on the sheet lays its fields out the same way; one long value puts the whole column
   * back on full lines rather than ellipsing it at half width.
   */
  private readonly shortTextFieldIds = computed(() => {
    const candidates = new Set<string>();
    for (const col of this.visibleColumns()) {
      const field = this.customFieldForColumn(col);
      if (field?.type === "text") candidates.add(field.id);
    }
    if (!candidates.size) return candidates;
    for (const values of this.customFieldValuesByCardAndField().values()) {
      for (const id of candidates) {
        if ((values.get(id)?.valueText?.length ?? 0) > SHORT_TEXT_MAX_CHARS) candidates.delete(id);
      }
    }
    return candidates;
  });

  customFieldForColumn(id: string): AnyCustomField | null {
    return id.startsWith("cf:") ? this.customFieldById().get(id.slice(3)) ?? null : null;
  }

  /**
   * Status, assignees, due date and labels are on by default: who / what state / by when / how it is
   * categorised is what a table is normally opened to scan. Status yields when the sheet is grouped
   * by list, where the run headers already answer "what state". Up next order stays off unless an
   * embedding host explicitly promotes it for its workflow. Board is on where it exists, since it is
   * the first question a cross-board row raises.
   *
   * Custom fields default on for one workspace — a workspace that defined a field wants to see it —
   * and off across several. Every workspace's fields together is a wall of columns most of which are
   * blank on any given row, so there the Columns menu is how you choose the two you care about.
   */
  columnIsVisible(id: string, visibility = this.columnVisibility()): boolean {
    if (id in visibility) return visibility[id]!;
    return this.defaultColumnVisible(id);
  }

  /** Split out so `columnsIsSet` can ask what the default *would* be for a column that has an override. */
  private defaultColumnVisible(id: string): boolean {
    if (id.startsWith("cf:")) return !this.crossWorkspace();
    if (id === "labels") return this.labelsVisibleByDefault();
    if (id === "priority") return this.priorityVisibleByDefault();
    // Grouped by list, every run header already names the list, so a Status cell would repeat its
    // group's chip on every row (and lead every stacked phone card). Default only: an explicit tick in
    // the Columns menu is stored as an override and still shows it.
    if (id === "status") return this.effectiveGroupBy() !== "list";
    // Time in progress is on by default: it is the product's "what is actively moving" signal.
    return id === "assignees" || id === "due" || id === "board" || id === "inProgress";
  }

  /**
   * Reorder columns by dragging their headers.
   *
   * CDK's indices are over the header's drag items, which are exactly the visible columns — the title
   * header and the trailing actions header are in the same container but are not `cdkDrag`, so CDK
   * skips them. Title staying put is the point: it is the sticky first column.
   *
   * Hidden columns are appended in their previously saved order rather than dropped, so unhiding one
   * later returns it to where it was instead of to the end.
   */
  onColumnDrop(event: CdkDragDrop<string[]>) {
    if (event.previousIndex === event.currentIndex) return;
    const nextVisible = [...this.visibleColumns()];
    moveItemInArray(nextVisible, event.previousIndex, event.currentIndex);
    const hidden = applySavedColumnOrder(
      this.availableColumns().filter((id) => !nextVisible.includes(id)),
      this.columnOrder(),
    );
    const nextOrder = [...nextVisible, ...hidden];
    this.columnOrder.set(nextOrder);
    if (!this.emitHostedPresentation()) writeColumnOrder(this.prefScope(), nextOrder);
  }

  toggleColumn(id: string) {
    const next = { ...this.columnVisibility(), [id]: !this.columnIsVisible(id) };
    this.columnVisibility.set(next);
    if (!this.emitHostedPresentation()) writeColumnVisibility(this.prefScope(), next);
  }

  /** One open menu at a time. Each keeps its own signal so a dismissal cannot close a sibling. */
  toggleMenu(name: "group" | "sort" | "columns" | "more") {
    this.groupOpen.set(name === "group" ? !this.groupOpen() : false);
    this.sortOpen.set(name === "sort" ? !this.sortOpen() : false);
    this.columnsOpen.set(name === "columns" ? !this.columnsOpen() : false);
    this.moreOpen.set(name === "more" ? !this.moreOpen() : false);
  }

  /** Both triggers route through here so the single panel instance follows whichever was clicked. */
  toggleColumnsMenu(event: MouseEvent) {
    this.columnsAnchor.set(event.currentTarget as HTMLElement);
    this.toggleMenu("columns");
  }

  setSort(value: string) {
    if (!SORT_BY_OPTIONS.some((option) => option.value === value)) return;
    this.sortBy.set(value as SortBy);
    writeSortBy(this.prefScope(), value as SortBy);
    this.sortOpen.set(false);
  }

  /**
   * Toolbar inline clears — each returns one control to the default its `*IsSet` computed measures
   * against, without the wholesale `resetTable()` (which also drops column order, widths and
   * aggregates the reader never asked to lose).
   *
   * Columns clears the sparse overrides rather than writing every column back to visible: an id
   * absent from `columnVisibility` takes the shape-dependent default, which is what "default" means
   * for this sheet.
   */
  clearColumns() {
    this.columnVisibility.set({});
    if (!this.emitHostedPresentation()) writeColumnVisibility(this.prefScope(), {});
  }

  /** When the host owns grouping this trigger *is* the breakdown control, so that is what clears. */
  clearGroup() {
    if (this.hostGroupBy()) this.setSplitBy("none");
    else this.setGroupBy("list");
  }

  clearSort() {
    this.setSort("position");
  }

  setGroupBy(value: GroupBy) {
    const next = this.validDimension(value, "list");
    this.groupBy.set(next);
    writeGroupBy(this.prefScope(), next);
    // Lists are the default grouping; choosing anything else is what the Getting started step teaches.
    if (next !== "list") this.gettingStarted.noteUsed("groupTable");
    // The old axis is a legal breakdown again and the new one no longer is, so a split that has just
    // become a no-op is cleared rather than left selected and silently doing nothing.
    if (this.aggregateSplitBy() === next) this.setSplitBy("none");
    // The render cap and collapse state are reset by the effect watching `effectiveGroupBy`.
    this.groupOpen.set(false);
  }

  setSplitBy(value: GroupBy) {
    // The menu hides these choices in this state, and the guard keeps a stale/programmatic click from
    // persisting a control that cannot change anything on screen.
    if (value !== "none" && !this.hasSummaries()) return;
    const next = this.validDimension(value, "none");
    this.aggregateSplitBy.set(next === this.effectiveGroupBy() ? "none" : next);
    if (!this.emitHostedPresentation()) writeAggregateSplitBy(this.prefScope(), this.aggregateSplitBy());
  }

  /**
   * Restore the table-specific presentation without touching row selection or card data.
   *
   * Search and filtering live in the page toolbar for the board and Global Work, so they are not
   * silently cleared by a layout reset. A host-owned group/sort is reset through `resetRequested`.
   */
  resetTable(): void {
    const scope = this.prefScope();
    const aggregates: AggregateConfig = {};
    this.columnVisibility.set({});
    this.columnOrder.set([]);
    this.columnWidths.set({});
    this.sortBy.set("position");
    this.groupBy.set("list");
    this.aggregateConfig.set(aggregates);
    this.aggregateSplitBy.set("none");
    this.rowRenderCap.set(INITIAL_ROW_CAP);
    this.localCollapsedGroups.set(new Set());
    this.closeToolbarMenus();

    if (!this.emitHostedPresentation()) {
      writeColumnVisibility(scope, {});
      writeColumnOrder(scope, []);
      writeColumnWidths(scope, {});
      writeSortBy(scope, "position");
      writeGroupBy(scope, "list");
      writeAggregateConfig(scope, aggregates);
      writeAggregateSplitBy(scope, "none");
    }

    // Hosted collapse state otherwise survives even though its grouping has just returned to the
    // host default, which could fold a coincidentally matching bucket on the reset table.
    if (this.hostCollapsedGroupKeys() !== null) this.hostCollapsedGroupKeysChange.emit([]);
    this.resetRequested.emit();
  }

  private emitHostedPresentation(): boolean {
    if (this.hostPresentation() === null) return false;
    this.hostPresentationChange.emit({
      columnVisibility: { ...this.columnVisibility() },
      columnOrder: [...this.columnOrder()],
      columnWidths: { ...this.columnWidths() },
      aggregates: { ...this.aggregateConfig() },
      aggregateSplitBy: this.aggregateSplitBy(),
      collapsedGroupKeys: [...this.collapsedGroups()],
    });
    return true;
  }

  private closeToolbarMenus(): void {
    this.groupOpen.set(false);
    this.sortOpen.set(false);
    this.columnsOpen.set(false);
    this.moreOpen.set(false);
    this.aggregateOpenFieldId.set(null);
  }

  onTableScroll(el: HTMLElement) {
    if (!this.hasHiddenRows()) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining <= GROW_NEAR_BOTTOM_PX) this.rowRenderCap.update((cap) => cap + ROW_CAP_PAGE);
  }

  // ── Column resize & auto-fit (persist widths via table scope or hosted presentation) ──
  startColumnResize(id: string, event: PointerEvent) {
    this.layout.startColumnResize(id, event, this.columnWidths, (widths) => {
      if (!this.emitHostedPresentation()) writeColumnWidths(this.prefScope(), widths);
    });
  }

  autoFitColumn(id: string, event: MouseEvent) {
    this.layout.autoFitColumn(id, event, this.columnWidths, (widths) => {
      if (!this.emitHostedPresentation()) writeColumnWidths(this.prefScope(), widths);
    });
  }

  // ── Cell values ───────────────────────────────────────────────────────────
  valueFor(cardId: string, fieldId: string): CardCustomFieldValue | undefined {
    return this.customFieldValuesByCardAndField().get(cardId)?.get(fieldId);
  }

  textValue(card: AnyCard, field: AnyCustomField): string {
    const value = this.valueFor(card.id, field.id);
    if (!value) return "";
    if (field.type === "number") return value.valueNumber ?? "";
    if (field.type === "url") return value.valueUrl ?? "";
    return value.valueText ?? "";
  }

  displayValue(card: AnyCard, field: AnyCustomField): string {
    const value = this.valueFor(card.id, field.id);
    if (!value) return "—";
    switch (field.type) {
      case "text": return value.valueText || "—";
      case "number": return value.valueNumber ?? "—";
      case "url": return value.valueUrl || "—";
      case "date": return value.valueDate ? formatDate(value.valueDate, "medium") || value.valueDate : "—";
      case "checkbox": return value.valueCheckbox ? $localize`:Checkbox field value - ticked:Checked` : $localize`:Checkbox field value - not ticked:Unchecked`;
      case "select": {
        const options = this.optionLabelsByField().get(field.id);
        return (value.valueOptionIds ?? []).map((id) => options?.get(id) ?? UNKNOWN_VALUE).join(", ") || "—";
      }
      case "user":
        return (value.valueUserIds ?? []).map((id) => this.memberById().get(id)?.displayName ?? UNKNOWN_VALUE).join(", ") || "—";
    }
  }

  canEditColumn(card: AnyCard, col: string): boolean {
    if (!this.canEditCard(card)) return false;
    if (!col.startsWith("cf:")) return true;
    const field = this.customFieldForColumn(col);
    if (!field) return false;
    // Global Work can display fields from several workspaces; a card cannot acquire a value from
    // another workspace merely because that field is visible as a column.
    const workspaceId = this.boardFor(card)?.workspaceId ?? this.listById().get(card.listId)?.workspaceId;
    return !workspaceId || field.workspaceId === workspaceId;
  }

  optionsForField(field: AnyCustomField): WireCustomFieldOption[] {
    return "options" in field ? field.options : [];
  }

  /**
   * option id → label, built once per field instead of once per select cell.
   *
   * `displayValue` is bound at six template sites, so this Map was being rebuilt for every select
   * cell, on every row, on every change-detection pass — while the fields it derives from change
   * only when the workspace's custom fields do.
   */
  private readonly optionLabelsByField = computed(() => {
    const byField = new Map<string, Map<string, string>>();
    for (const field of this.customFields()) {
      if (!("options" in field)) continue;
      byField.set(field.id, new Map(field.options.map((option) => [option.id, option.label])));
    }
    return byField;
  });

  private readonly emptyLabels: AnyLabel[] = [];
  private readonly emptyMembers: AnyMember[] = [];
  private readonly emptyIds: string[] = [];

  private readonly assigneeIdsByCard = computed(() => {
    const map = new Map<string, string[]>();
    for (const [cardId, members] of this.assigneesByCard()) {
      map.set(cardId, members.map((member) => member.userId));
    }
    return map;
  });

  private readonly labelIdsByCard = computed(() => {
    const map = new Map<string, string[]>();
    for (const [cardId, labels] of this.labelsByCard()) {
      map.set(cardId, labels.map((label) => label.id));
    }
    return map;
  });

  private readonly assigneeNamesByCard = computed(() => {
    const map = new Map<string, string>();
    for (const [cardId, assignees] of this.assigneesByCard()) {
      map.set(
        cardId,
        assignees.length === 1
          ? assignees[0]!.displayName
          : assignees.map((member) => member.displayName.split(" ")[0]).join(", "),
      );
    }
    return map;
  });

  labelsForCard(cardId: string): AnyLabel[] {
    return this.labelsByCard().get(cardId) ?? this.emptyLabels;
  }

  assigneesForCard(cardId: string): AnyMember[] {
    return this.assigneesByCard().get(cardId) ?? this.emptyMembers;
  }

  assigneeIdsForCard(cardId: string): string[] {
    return this.assigneeIdsByCard().get(cardId) ?? this.emptyIds;
  }

  labelIdsForCard(cardId: string): string[] {
    return this.labelIdsByCard().get(cardId) ?? this.emptyIds;
  }

  listName(card: AnyCard): string {
    return this.listById().get(card.listId)?.name ?? $localize`:Stand-in when a card's list is unavailable:Unknown list`;
  }

  listColor(card: AnyCard): string | null {
    return this.listById().get(card.listId)?.color ?? null;
  }

  // Lists may set an icon, a colour, or neither. Falling back to a generic icon keeps the status
  // column legible on workspaces that never assigned colours, where a colour-only cue is blank.
  listIcon(card: AnyCard): string {
    return this.listById().get(card.listId)?.icon || "list-details";
  }

  isNumericColumn(id: string): boolean {
    return this.customFieldForColumn(id)?.type === "number";
  }

  /**
   * Due-date presentation, memoized per card for as long as the card set is unchanged.
   *
   * Both of these are bound inside `@for`, so each is called once per rendered row on every
   * change-detection pass, and `isOverdue` is Intl-heavy. `k-card` solved the same problem with
   * `computed()` because it owns a single card; rows here are plain template bindings, so the memo
   * has to be a Map keyed off the cards signal — the shape the labelsByCard/assigneesByCard inputs
   * already use. Time-relative staleness is the same tradeoff k-card already makes: the flag
   * refreshes when the card set changes, not as the clock passes a due time.
   */
  private readonly dueDatePresentationByCard = computed(() => {
    const presentation = new Map<string, { text: string; overdue: boolean; dueSoon: boolean }>();
    const now = new Date();
    for (const card of this.cards()) {
      const open = !card.completedAt && !card.archivedAt;
      presentation.set(card.id, {
        text: formatDueDate(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone),
        overdue: !card.completedAt && isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, now),
        // The tile's rule (k-card's dueDateDueSoon), so the same date is amber in both views.
        dueSoon: open && isDueSoon(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, now),
      });
    }
    return presentation;
  });

  /** Plain calendar date: a start has no slot and nothing is "overdue" about it. */
  formattedStart(card: AnyCard): string {
    return card.startDateLocalDate ? formatDate(card.startDateLocalDate, "short") : "";
  }

  formattedDue(card: AnyCard): string {
    const memoized = this.dueDatePresentationByCard().get(card.id);
    // A row can be rendered from a source outside `cards()` (an optimistic insert mid-flight), so
    // fall back rather than blank the cell.
    return memoized?.text ?? formatDueDate(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  isCardOverdue(card: AnyCard): boolean {
    const memoized = this.dueDatePresentationByCard().get(card.id);
    if (memoized) return memoized.overdue;
    return !card.completedAt && isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  isCardDueSoon(card: AnyCard): boolean {
    const memoized = this.dueDatePresentationByCard().get(card.id);
    if (memoized) return memoized.dueSoon;
    return !card.completedAt && !card.archivedAt && isDueSoon(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  onTitleClick(card: AnyCard, event: MouseEvent) {
    if (this.consumedBySelection(card, event)) return;
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey) {
      openCardDetailInNewTab(card.organisationKey, card.key);
      return;
    }
    void this.editor.beginEdit(card, TITLE_COLUMN_ID, card.title, event);
  }

  onTitleAuxClick(card: AnyCard, event: MouseEvent) {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    openCardDetailInNewTab(card.organisationKey, card.key);
  }

  onRowContextMenu(card: AnyCard, event: MouseEvent) {
    if (!this.canEdit()) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(ROW_INTERACTION_STOP_SELECTOR)) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.bulkSelectedCardIds().has(card.id)) {
      this.closeActionsMenu();
      this.bulkMenuRequested.emit({ cardId: card.id, point: { x: event.clientX, y: event.clientY } });
      return;
    }
    this.actionsMenuPoint.set({ x: event.clientX, y: event.clientY });
    this.menuCoordinator.openCardMenu(card.id);
  }

  toggleActionsMenu(card: AnyCard, event: MouseEvent) {
    event.stopPropagation();
    if (this.bulkSelectedCardIds().has(card.id)) {
      const target = event.currentTarget as HTMLElement;
      const rect = target.getBoundingClientRect();
      this.bulkMenuRequested.emit({ cardId: card.id, point: { x: rect.right, y: rect.bottom } });
      return;
    }
    this.actionsMenuPoint.set(null);
    if (this.activeActionsCardId() === card.id) this.closeActionsMenu();
    else this.menuCoordinator.openCardMenu(card.id);
  }

  closeActionsMenu() {
    this.actionsMenuPoint.set(null);
    this.menuCoordinator.closeCardMenu();
  }

  toggleRowSelection(card: AnyCard, event: MouseEvent) {
    event.stopPropagation();
    // Controlled the same way as the header checkbox — see `toggleSelectAll`. The parent declines the
    // change outright on a read-only or archived board, which would otherwise leave the box ticked.
    event.preventDefault();
    this.bulkSelectionRequested.emit({
      cardId: card.id,
      orderedCardIds: this.rows().map((row) => row.id),
      shiftKey: event.shiftKey,
      additive: true,
    });
  }

  /** Cells of a bulk-selected row are read-only. See `consumedBySelection`. */
  rowIsLocked(cardId: string): boolean {
    return this.bulkSelectedCardIds().has(cardId);
  }

  // The header checkbox reports on the filtered set, not the board: what it can select is what is on
  // screen, so "all" has to mean the same thing. A selection made before a filter narrowed the view
  // can therefore leave it indeterminate with every visible row ticked, which is honest — clearing it
  // clears those off-screen rows too.
  readonly allRowsSelected = computed(() => {
    const rows = this.rows();
    if (!rows.length) return false;
    const selected = this.bulkSelectedCardIds();
    return selected.size >= rows.length && rows.every((row) => selected.has(row.id));
  });

  readonly someRowsSelected = computed(() =>
    !this.allRowsSelected() && this.bulkSelectedCardIds().size > 0,
  );

  /**
   * One pass per group, not one per binding.
   *
   * The header checkbox reads its group's state four times (checked, indeterminate, aria-label,
   * tooltip) and `groupSomeRowsSelected` used to call `groupAllRowsSelected` on top of that — five
   * passes over `group.cardIds` per group per change-detection cycle. Precomputing a map keyed by
   * group key means selection changes pay once and every binding is a Map lookup.
   */
  private readonly groupSelectionStateByKey = computed(() => {
    const selected = this.bulkSelectedCardIds();
    const states = new Map<string, "none" | "some" | "all">();
    for (const group of this.runGroups()) {
      if (group.cardIds.length === 0) {
        states.set(group.key, "none");
        continue;
      }
      let selectedCount = 0;
      for (const cardId of group.cardIds) if (selected.has(cardId)) selectedCount += 1;
      states.set(group.key, selectedCount === 0 ? "none" : selectedCount === group.cardIds.length ? "all" : "some");
    }
    return states;
  });

  groupAllRowsSelected(group: TableRunGroup): boolean {
    return this.groupSelectionStateByKey().get(group.key) === "all";
  }

  groupSomeRowsSelected(group: TableRunGroup): boolean {
    return this.groupSelectionStateByKey().get(group.key) === "some";
  }

  toggleGroupSelection(group: TableRunGroup, event: MouseEvent): void {
    event.stopPropagation();
    event.preventDefault();
    if (!group.cardIds.length) return;
    this.bulkListSelectionRequested.emit({
      orderedCardIds: group.cardIds,
      mode: this.groupAllRowsSelected(group) ? "remove" : "add",
    });
  }

  // Touch drags hold briefly before claiming the gesture so scrolling stays natural; mouse drags are
  // immediate. This is the same constant the kanban lanes use.
  protected readonly dragStartDelay = CARD_DRAG_START_DELAY;

  /** True once the group blocks carry their own add rows, which makes the single bottom one redundant. */
  readonly hasRunAddRows = computed(() => this.canCreate() && this.canEdit() && this.runGroups().some((group) => group.listId));

  /**
   * The groups as rendered: each one a bound block with its slice of cards and its own subtotals.
   *
   * Each block is its own drop list, all connected by a `cdkDropListGroup`. That is what makes a
   * cross-group drag unambiguous — the target list comes from the container the row was released over
   * rather than from guessing which side of an invisible seam the pointer was on — and it lets a group
   * carry a real header and a real add row instead of drawing both inside the first row's padding.
   * Columns still line up with the single shared header because every row keeps its own
   * `--tv-grid-template` grid; the blocks only add vertical structure.
   *
   * The incremental render cap is one budget spent top-to-bottom over the groups rather than a slice
   * per group, so a board past the cap renders its first groups in full instead of the first N rows
   * of every group at once. Slices are always prefixes, which is what keeps CDK's drop indices and
   * the gutter row numbers lined up with the underlying group.
   */
  // Summaries and full-group ids depend on data, not the viewport. Keeping them outside runGroups
  // avoids re-scanning every card when scrolling grows the render cap or a group is collapsed.
  private readonly groupData = computed(() => {
    const grouped = this.effectiveGroupBy() !== "none";
    const columns = this.summarisedColumns();
    const aggregateInputs = grouped && columns.length > 0 ? this.aggregateInputs() : null;
    return this.groups().map((group) => ({
      group,
      cardIds: group.cards.map((card) => card.id),
      summaries: grouped && aggregateInputs
        ? computeSummaryRowsFor(group.cards, columns, group.key, aggregateInputs)
        : [],
    }));
  });

  readonly runGroups = computed<TableRunGroup[]>(() => {
    const collapsedKeys = this.collapsedGroups();
    let budget = this.rowRenderCap();
    return this.groupData().map(({ group, cardIds, summaries }) => {
      const total = group.cards.length;
      // A collapsed group draws no rows and spends none of the budget, so collapsing one is what
      // brings the groups below it into view rather than merely hiding what was already rendered.
      const collapsed = collapsedKeys.has(group.key);
      const cards = collapsed ? EMPTY_CARDS : budget >= total ? group.cards : group.cards.slice(0, Math.max(0, budget));
      budget -= cards.length;
      return {
        collapsed,
        key: group.key,
        // Only a list group is a legal drop target and gets an add row; see TableRunGroup.listId.
        listId: group.meta.listId ?? null,
        name: group.label,
        icon: group.icon,
        color: group.color,
        avatarUrl: group.avatarUrl ?? null,
        avatarUserId: group.avatarUserId ?? null,
        cards,
        cardIds,
        total,
        // Subtotals are of the whole group, not the rendered slice: a total that grew as you scrolled
        // would be worse than no total at all. Suppressed when grouping is off, where the single
        // block's subtotal would just restate the sticky footer directly beneath it.
        summaries,
      };
    });
  });

  /**
   * Whether any card is still held back by the render cap.
   *
   * Counted over the grouped cards rather than `rows()` because a multi-value dimension draws a card
   * once per bucket, and it is drawn rows the cap is spent on. Collapsed groups are excluded from
   * both sides: their cards are withheld on purpose, and counting them would leave this permanently
   * true and let the scroll handler raise the cap forever without a row ever appearing.
   */
  readonly hasHiddenRows = computed(() => {
    let rendered = 0;
    let total = 0;
    for (const group of this.runGroups()) {
      if (group.collapsed) continue;
      rendered += group.cards.length;
      total += group.total;
    }
    return rendered < total;
  });

  // ── Read-only columns ─────────────────────────────────────────────────────
  // Checklist counts ride along on the card, so no extra input or request is needed for the column.
  private readonly checklistSummaryCache = new WeakMap<AnyCard, { done: number; total: number; progress: number }>();

  checklistSummary(card: AnyCard): { done: number; total: number; progress: number } {
    const cached = this.checklistSummaryCache.get(card);
    if (cached) return cached;
    const total = "checklistTotalCount" in card ? card.checklistTotalCount : 0;
    const done = "checklistDoneCount" in card ? card.checklistDoneCount : 0;
    const summary = { done, total, progress: total === 0 ? 0 : Math.round((done / total) * 100) };
    this.checklistSummaryCache.set(card, summary);
    return summary;
  }

  private relativeTimeCacheBucket = -1;
  private readonly relativeTimeCache = new Map<string, string>();

  relativeTime(value: Date | string | null | undefined): string {
    if (!value) return "";
    const bucket = Math.floor(this.clock.now() / 60_000);
    if (bucket !== this.relativeTimeCacheBucket) {
      this.relativeTimeCacheBucket = bucket;
      this.relativeTimeCache.clear();
    }
    const key = value instanceof Date ? String(value.getTime()) : value;
    const cached = this.relativeTimeCache.get(key);
    if (cached !== undefined) return cached;
    const formatted = formatRelativeTime(value);
    if (this.relativeTimeCache.size >= 2000) this.relativeTimeCache.clear();
    this.relativeTimeCache.set(key, formatted);
    return formatted;
  }

  /**
   * The card's tracked total, running or stopped. Reads the shared minute clock, so the cell ages in
   * place without a per-row timer.
   */
  private progressEnabledFor(card: AnyCard): boolean {
    return this.crossBoard() ? this.sourceBoardById().get(card.boardId)?.inProgressEnabled !== false : this.state.inProgressEnabled();
  }

  // Table cells share one component, so selection, menus and column resizing re-evaluate every
  // mounted row. Cache by immutable card identity, minute and workspace settings; a realtime card
  // replacement or source-setting change must refresh the chip even on cross-workspace sheets.
  // Weak keys also let removed cards go without keeping a second copy of the table's card set.
  private readonly progressChips = new WeakMap<AnyCard, {
    now: number;
    alertDays: number;
    timeZone: string;
    chip: TimeInProgressChip | null;
  }>();

  timeInProgress(card: AnyCard): TimeInProgressChip | null {
    const now = this.clock.now();
    // Read signal-backed settings before consulting the cache so they remain reactive dependencies.
    if (!hasTimeInProgress(card)) return null;
    if (!this.progressEnabledFor(card)) return null;
    const alertDays = this.inProgressAlertDaysFor(card);
    const timeZone = this.timeZoneFor(card);
    const cached = this.progressChips.get(card);
    if (cached && cached.now === now && cached.alertDays === alertDays && cached.timeZone === timeZone) return cached.chip;
    const chip = timeInProgressChip(card, now, alertDays, timeZone);
    this.progressChips.set(card, { now, alertDays, timeZone, chip });
    return chip;
  }

  /**
   * Each workspace sets its own alert. A cross-board host supplies it per source workspace; on a
   * board every row shares the board's workspace.
   */
  private readonly alertDaysByWorkspace = computed(() => new Map(
    this.sourceWorkspaces()
      .filter((workspace) => workspace.inProgressAlertDays !== undefined)
      .map((workspace) => [workspace.id, workspace.inProgressAlertDays!]),
  ));

  private inProgressAlertDaysFor(card: AnyCard): number {
    return this.alertDaysByWorkspace().get(card.workspaceId) ?? this.state.inProgressAlertDays();
  }

  /** Working hours are counted in each card's own workspace's zone, resolved like the alert. */
  private readonly timeZoneByWorkspace = computed(() => new Map(
    this.sourceWorkspaces()
      .filter((workspace) => workspace.timeZone !== undefined)
      .map((workspace) => [workspace.id, workspace.timeZone!]),
  ));

  private timeZoneFor(card: AnyCard): string {
    return this.timeZoneByWorkspace().get(card.workspaceId) ?? this.state.workspaceTimeZone();
  }

  /**
   * "Ben, Priya, Nina" for a shared card. A stack of anonymous circles is the least readable cell in
   * the grid; first names fit where full names would not and are unambiguous within one board. A
   * card with one assignee has the room for their full name, so it keeps it.
   */
  assigneeNames(cardId: string): string {
    return this.assigneeNamesByCard().get(cardId) ?? "";
  }

  // ── Row drag & drop ───────────────────────────────────────────────────────
  /**
   * List groups accept status moves under any sort. Only manual sort permits reordering
   * inside a group; derived sorts still determine where a moved card renders.
   * A hosted relation is the other legal case; the host explicitly supplies both its order and the
   * rows the viewer may reorder, and receives a relation event instead of a card-position write.
   */
  readonly dragEnabled = computed(() =>
    this.canEdit() && (
      this.hostCardGroups() !== null
        ? [...this.hostReorderableCardIdsByGroup().values()].some((ids) => ids.size > 0)
        : this.effectiveGroupBy() === "list"
    ),
  );

  groupDragEnabled(group: TableRunGroup): boolean {
    if (this.hostCardGroups() === null) return this.dragEnabled();
    return this.canEdit() && (this.hostReorderableCardIdsByGroup().get(group.key)?.size ?? 0) > 0;
  }

  rowDragEnabled(group: TableRunGroup, card: AnyCard): boolean {
    if (this.hostCardGroups() === null) return this.dragEnabled() && this.canEditCard(card);
    return this.groupDragEnabled(group)
      && (this.hostReorderableCardIdsByGroup().get(group.key)?.has(card.id) ?? false);
  }

  /** Hosted relations stay in their group; status drops must stay in the cards' workspace. */
  readonly canEnterRun = (drag: CdkDrag<AnyCard>, drop: CdkDropList<TableRunGroup>): boolean => {
    if (this.hostCardGroups() !== null) return drag.dropContainer === drop;
    const card = drag.data;
    if (!card || !this.canEditCard(card)) return false;
    const selected = this.bulkSelectedCardIds();
    const moving = selected.has(card.id) ? this.cards().filter((row) => selected.has(row.id)) : [card];
    const workspaceId = this.lists().find((list) => list.id === drop.data?.listId)?.workspaceId;
    // A consolidated table can show several workspaces. Reject the entire selection
    // at the boundary rather than moving its editable subset into an unrelated list.
    return moving.every((row) => this.canEditCard(row)
      && (!this.crossBoard() || this.boardFor(row)?.workspaceId === workspaceId));
  };

  /** Why the drag handles are absent, when the board is otherwise editable. */
  readonly dragDisabledHint = computed(() => {
    // A host-owned relation supplies its own grouping and sequence; the usual status/manual-sort
    // advice would describe controls this embedded table deliberately does not offer.
    if (this.hostCardGroups() !== null) return null;
    if (this.dragEnabled() || !this.canEdit()) return null;
    if (this.effectiveGroupBy() !== "list") return $localize`:Hint why drag handles are hidden:Drag to reorder works when grouped by status`;
    return $localize`:Hint why drag handles are hidden:Drag to reorder works with manual sort`;
  });

  onRowDragStarted(group: TableRunGroup, event: CdkDragStart<AnyCard>): void {
    this.closeMenusForDrag();
    this.rowDragGroupKey = group.key;
    this.cardDrag.start(group.key, event.source.element.nativeElement);
    if (this.hostCardGroups() !== null) this.hostCardDragStarted.emit();
  }

  onRowDragEnded(): void {
    this.rowDragGroupKey = null;
    this.cardDrag.end();
    if (this.hostCardGroups() !== null) this.hostCardDragEnded.emit();
  }

  closeMenusForDrag(): void {
    this.menuCoordinator.closeMenusForDrag();
  }

  /**
   * Drop a row into its new place, and into a new list if it was released over another run's block.
   *
   * Crossing into another block changes the card's status. That is the same thing dragging a card
   * between kanban lanes does, and what Notion does in a grouped table — refusing cross-block drops
   * would make the most natural gesture in the view silently do nothing. The target list now comes
   * from the container the row was dropped into, so there is no seam to adjudicate.
   *
   * Indices are relative to the target block, and `cards` there excludes the dragged row on a
   * cross-block drop and includes it on a reorder, so it is filtered either way before the
   * neighbours are read off it.
   */
  onRowDrop(event: CdkDragDrop<TableRunGroup, TableRunGroup, AnyCard>) {
    if (!this.dragEnabled()) return;
    const card = event.item.data as AnyCard | undefined;
    if (!card) return;
    if (event.previousContainer === event.container && event.previousIndex === event.currentIndex
      && !(this.bulkSelectedCardIds().has(card.id) && this.bulkSelectedCardIds().size > 1)) return;
    if (this.hostCardGroups() !== null) {
      // Hosted groups describe relations rather than mutable card fields. A cross-group gesture has
      // no honest card write, and the enter predicate normally prevents it before this guard.
      if (event.previousContainer !== event.container) return;
      const group = event.container.data;
      if (!this.rowDragEnabled(group, card)) return;
      this.hostCardReordered.emit({
        groupKey: group.key,
        cardId: card.id,
        previousIndex: event.previousIndex,
        currentIndex: event.currentIndex,
      });
      return;
    }
    const target = event.container.data;
    const toListId = target.listId ?? card.listId;
    if (!this.canEnterRun(event.item, event.container)) return;
    if (this.effectiveSortBy() !== "position") {
      // A date/title sort owns row order. Cross-list drops change status and append
      // in manual order, without treating a sorted neighbour as a position anchor.
      const selected = this.bulkSelectedCardIds();
      const moving = selected.has(card.id) ? this.cards().filter((row) => selected.has(row.id)) : [card];
      if (moving.every((row) => row.listId === toListId)) return;
      this.cardDropped.emit({ cardId: card.id, toListId, beforeCardId: null });
      return;
    }
    const others = target.cards.filter((row) => row.id !== card.id);
    const selected = this.bulkSelectedCardIds().has(card.id) ? this.bulkSelectedCardIds() : new Set<string>();
    const following = others.slice(event.currentIndex).find((row) => !selected.has(row.id)) ?? null;
    const preceding = others.slice(0, event.currentIndex).filter((row) => !selected.has(row.id)).at(-1) ?? null;
    this.cardDropped.emit({
      cardId: card.id,
      toListId,
      // Exactly one anchor: a following card means "insert before it", and
      // its absence means "end of that list", which `afterCardId` expresses (null = list was empty).
      ...(following ? { beforeCardId: following.id } : { afterCardId: preceding?.id ?? null }),
    });
  }

  toggleHostAdd(groupKey: string, event: MouseEvent): void {
    event.stopPropagation();
    this.hostAddOpenGroupKey.update((open) => open === groupKey ? null : groupKey);
  }

  onHostAddPicked(groupKey: string, cardId: string): void {
    this.hostAddOpenGroupKey.set(null);
    this.hostCardAdded.emit({ groupKey, cardId });
  }

  /** Select every filtered row, or clear when anything is already selected. */
  toggleSelectAll(event: MouseEvent) {
    event.stopPropagation();
    // Both checkboxes are fully controlled by `bulkSelectedCardIds`, so the browser's own toggle has
    // to be cancelled. Without this, a click that leaves the bound value unchanged — clearing from an
    // indeterminate state, or a parent that declines the change — leaves the DOM ticked while the
    // signal says otherwise, and Angular has no reason to rewrite it.
    event.preventDefault();
    if (this.allRowsSelected() || this.someRowsSelected()) {
      this.bulkSelectionCleared.emit();
      return;
    }
    const rows = this.rows();
    if (!rows.length) return;
    // rows(), not renderedRows(): "select all" must not silently stop at the incremental render cap.
    // Replace mode makes the set exactly the filtered rows rather than a union with a stale one.
    this.bulkListSelectionRequested.emit({ orderedCardIds: rows.map((row) => row.id), mode: "replace" });
  }

  /** Catch-all for the parts of a row that are not a cell trigger: the actions column and the filler
   *  track past the last column. Clicks on a trigger reach `consumedBySelection` directly and stop
   *  there, so this never double-handles them. */
  onRowClick(card: AnyCard, event: MouseEvent) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest(ROW_INTERACTION_STOP_SELECTOR)) return;
    this.consumedBySelection(card, event);
  }

  /**
   * Row-level click gestures that outrank whatever cell was clicked.
   *
   * Shift extends the bulk selection from its anchor, so a range can be swept up anywhere in a row
   * rather than only on the 15px checkbox that appears on hover. Cmd/Ctrl is deliberately not a
   * selection modifier here: on the title it already means "open in a new tab", and one modifier
   * meaning two things depending on which column you are over is worse than not having it.
   *
   * A plain click inside an existing selection clears it instead of editing. Editing one cell of a
   * highlighted range reads as "apply to all of these" and does the opposite, so the ambiguity is
   * removed rather than resolved — bulk changes stay on the right-click menu, which already applies
   * to the whole selection.
   *
   * @returns true when the click has been consumed and the cell must not act on it.
   */
  private consumedBySelection(card: AnyCard, event: MouseEvent): boolean {
    if (event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      this.editor.closePickers();
      this.closeActionsMenu();
      // A shift-click's browser default is to extend the text selection, which would leave rows
      // highlighted as text underneath the row selection we are making.
      window.getSelection()?.removeAllRanges();
      // rows(), not renderedRows(): a range has to be able to span past the incremental render cap.
      this.bulkSelectionRequested.emit({
        cardId: card.id,
        orderedCardIds: this.rows().map((row) => row.id),
        shiftKey: true,
        additive: true,
      });
      return true;
    }
    if (!this.rowIsLocked(card.id)) return false;
    event.preventDefault();
    event.stopPropagation();
    this.bulkSelectionCleared.emit();
    return true;
  }

  // ── Add a task to one run ─────────────────────────────────────────────────
  /**
   * Adding to any status but one meant leaving the table, so each run block ends in its own add row,
   * which appends to that list — the new card lands exactly where the row you clicked was sitting.
   * The bottom row shown when no run has one (ungrouped, or grouped by something other than status)
   * drives the same composer against the view's single target list, so there is one control to learn.
   *
   * Dismissed by an outside pointerdown rather than by blur: the create re-renders the block,
   * tearing this input down and rebuilding it, and a blur handler would fire during that teardown.
   * `submitRunTask` closes it explicitly instead.
   */
  startRunCompose(listId: string, event: MouseEvent) {
    event.stopPropagation();
    if (this.hostOwnsComposer()) {
      this.cancelRunCompose();
      this.composeRequested.emit({ listId });
      return;
    }
    this.runTaskTitle.set("");
    if (this.runComposeListId() === listId) {
      this.cancelRunCompose();
      return;
    }
    this.runComposeListId.set(listId);
    // Safe to arm here: this runs on `click`, which is after the pointerdown that opened the composer.
    this.watchComposeOutsideClicks(true);
  }

  cancelRunCompose() {
    this.runComposeListId.set(null);
    this.runTaskTitle.set("");
    this.watchComposeOutsideClicks(false);
  }

  /**
   * Clicking anywhere outside the composer closes it, and discards whatever was typed. Committing on
   * the way out would turn a misplaced click into a card nobody meant to create, which costs more to
   * undo than retyping a title.
   */
  private readonly onComposeOutsidePointerDown = (event: PointerEvent) => {
    const target = event.target as HTMLElement | null;
    // Matched by class, not by a captured element: the composer is torn down and rebuilt whenever
    // its run re-renders, so any reference we held could be to a detached node.
    if (target?.closest(".tv-run-compose")) return;
    this.cancelRunCompose();
  };

  private watchComposeOutsideClicks(active: boolean) {
    window.removeEventListener("pointerdown", this.onComposeOutsidePointerDown, true);
    // Capture phase, so a handler that stops propagation on its own row cannot leave the composer open.
    if (active) window.addEventListener("pointerdown", this.onComposeOutsidePointerDown, true);
  }

  async submitRunTask(listId: string, event: Event) {
    event.preventDefault();
    const title = this.runTaskTitle().trim();
    if (!title || this.creatingTask()) return;
    this.creatingTask.set(true);
    try {
      const clientToken = crypto.randomUUID();
      const card = await this.api.createCard<AnyCard>(`/boards/${this.boardId()}/lists/${listId}/cards`, {
        title,
        clientToken,
      });
      this.notifications.watchCreatedCardLocally(card.id);
      this.cardCreated.emit(card);
      // Closes on success: the new card appears exactly where the composer was, so leaving an empty
      // input sitting on top of it would hide the thing you just made. Press + again to add another.
      this.cancelRunCompose();
    } finally {
      this.creatingTask.set(false);
    }
  }

  // ── Export delegated to TableExportService ────────────────────────────────
  exportCsv() {
    this.moreOpen.set(false);
    return this.exporter.exportCsv(this.exportContext());
  }

  exportJson() {
    this.moreOpen.set(false);
    return this.exporter.exportJson(this.exportContext());
  }

  exportExcel() {
    this.moreOpen.set(false);
    return this.exporter.exportExcel(this.exportContext());
  }

  private exportContext(): TableExportContext {
    return {
      boardId: this.boardId(),
      boardName: this.boardName(),
      crossBoard: this.crossBoard(),
      inProgressEnabled: this.inProgressEnabled(),
      groupByLabel: this.groupByLabel(),
      sortByLabel: this.sortByLabel(),
      splitByLabel: this.splitByLabel(),
      aggregateConfig: this.aggregateConfig(),
      aggregateSplitBy: this.aggregateSplitBy(),
      visibleColumns: this.visibleColumns(),
      exportRows: this.exportRows(),
      groups: this.groups(),
      bulkSelectedCardIds: this.bulkSelectedCardIds(),
      lists: this.lists(),
      cardLabels: this.cardLabels(),
      labelsByCard: this.labelsByCard(),
      assigneesByCard: this.assigneesByCard(),
      customFields: this.customFields(),
      members: this.members(),
      customFieldValuesByCardAndField: this.customFieldValuesByCardAndField(),
      sourceBoards: this.sourceBoards(),
      priorityRanksByCard: this.priorityRanksByCard(),
      priorityRanksByGroup: this.priorityRanksByGroup(),
      currentUserId: this.currentUserId(),
      columnLabel: (id) => this.columnLabel(id),
      customFieldForColumn: (id) => this.customFieldForColumn(id),
      valueFor: (cardId, fieldId) => this.valueFor(cardId, fieldId),
      displayValue: (card, field) => this.displayValue(card, field),
      listName: (card) => this.listName(card),
      boardFor: (card) => this.boardFor(card),
      assigneesForCard: (cardId) => this.assigneesForCard(cardId),
      labelsForCard: (cardId) => this.labelsForCard(cardId),
      formattedStart: (card) => this.formattedStart(card),
      formattedDue: (card) => this.formattedDue(card),
      checklistSummary: (card) => this.checklistSummary(card),
      progressEnabledFor: (card) => this.progressEnabledFor(card),
      timeZoneFor: (card) => this.timeZoneFor(card),
    };
  }

  // ── Summaries & Aggregates ────────────────────────────────────────────────
  setAggregate(fieldId: string, metric: AggregateMetric | null) {
    const next = { ...this.aggregateConfig() };
    if (metric) next[fieldId] = [metric];
    else delete next[fieldId];
    this.aggregateConfig.set(next);
    if (!this.emitHostedPresentation()) writeAggregateConfig(this.prefScope(), next);
    this.aggregateOpenFieldId.set(null);
    if (metric) this.gettingStarted.noteUsed("totalColumn");
  }

  aggregateFor(fieldId: string): AggregateMetric | null {
    return this.aggregateConfig()[fieldId]?.[0] ?? null;
  }

  /**
   * The aggregate key a column summarises under: a number field's id, or time in progress's column
   * id. Null for columns that cannot be summarised.
   */
  aggregateKeyForColumn(column: string): string | null {
    return aggregateKeyForColumn(column, (id) => this.customFieldForColumn(id));
  }

  private readonly aggregateInputs = computed<TableAggregateInputs>(() => {
    const config = this.aggregateConfig();
    return {
      aggregateConfig: config,
      aggregateSplitBy: this.aggregateSplitBy(),
      groupingContext: this.groupingContext(),
      // Only subscribe to the shared minute clock when time in progress is actively being
      // summarised; otherwise grouped tables without a time-in-progress summary would recompute
      // their group data every minute for no reason.
      now: config[IN_PROGRESS_COLUMN_ID]?.[0] ? this.clock.now() : 0,
      customFieldForColumn: (id) => this.customFieldForColumn(id),
      valueFor: (cardId, fieldId) => this.valueFor(cardId, fieldId),
      progressEnabledFor: (card) => this.progressEnabledFor(card),
      timeZoneFor: (card) => this.timeZoneFor(card),
    };
  });

  /** The sticky footer's grand total for one summarised column, over the distinct cards in the view. */
  private readonly aggregateValues = computed(() =>
    computeAggregateValues(this.rows(), this.aggregateInputs()),
  );

  aggregateValue(key: string): string {
    return this.aggregateValues().get(key) ?? "";
  }

  // ── Summaries ─────────────────────────────────────────────────────────────
  /** Visible summarisable columns (number fields, time in progress) that are actually summarising something. */
  readonly summarisedColumns = computed(() =>
    this.visibleColumns().filter((id) => {
      const key = this.aggregateKeyForColumn(id);
      return !!key && !!this.aggregateFor(key);
    }),
  );

  readonly hasSummaries = computed(() => this.summarisedColumns().length > 0);
  /** Breakdown is meaningless until at least one visible column is being summarised. */
  readonly availableSplitByOptions = computed(() => this.hasSummaries() ? this.splitByOptions() : []);
  readonly splitActive = computed(() => this.aggregateSplitBy() !== "none");

  /**
   * The whole sheet broken down by the split dimension, rendered as rows above the sticky footer.
   *
   * Only the buckets: the footer directly beneath is already the grand total, so repeating it here
   * would print the same number twice in the same column an inch apart.
   */
  readonly grandSummaries = computed<TableSummaryRow[]>(() =>
    this.splitActive()
      ? computeSummaryRowsFor(this.rows(), this.summarisedColumns(), "grand", this.aggregateInputs(), false)
      : [],
  );

  ngOnDestroy() {
    if (this.rowDragGroupKey !== null && this.cardDrag.sourceListId() === this.rowDragGroupKey) this.cardDrag.end();
    this.closeActionsMenu();
    this.watchComposeOutsideClicks(false);
  }
}
