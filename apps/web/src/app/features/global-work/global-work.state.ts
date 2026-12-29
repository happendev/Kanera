import { CompletionWarningService } from "../../shared/completion-warning.service";
import { DestroyRef, Injectable, computed, effect, inject, signal } from "@angular/core";
import { compactInProgressClock, resolveInProgressClock, type ReportedInProgressClock } from "../board/time-in-progress.util";
import type {
  SavedWorkView,
  WorkCatalog,
  WorkDisplayMode,
  WorkFilters,
  WorkGroupBy,
  WorkPrioritiesResponse,
  WorkPriorityQueuesResponse,
  WorkQueryResponse,
  WorkSort,
  WorkTablePresentation,
  WorkViewDefinition,
  WorkViewShareCandidate,
} from "@kanera/shared/dto";
import type { CardCustomFieldValue, WorkViewLens, WorkViewVisibility } from "@kanera/shared/schema";
import { SERVER_EVENTS, expandCardSummary, type WireCardSummary, type WireGlobalWorkSeparator } from "@kanera/shared/events";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { CachedViewService } from "../../core/offline/cached-view.service";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { MyPrioritiesService } from "../../core/priorities/my-priorities.service";
import { registerSocketHandlers } from "../../core/realtime/socket-handlers";
import { SocketService, type AppSocket } from "../../core/realtime/socket.service";
import type { SettleCustomFieldWrite } from "../board/custom-field-write";
import { CardDragCoordinator } from "../board/card-drag-coordinator.service";
import { CardMotionService } from "../board/card-motion.service";
import { holdsPlacement, settleOptimisticWrite } from "../board/optimistic-write";
import { optimisticPriorityPosition, reorderedQueueItems } from "../../shared/priority-queue/priority-queue-math";
import {
  DEFAULT_COMPLETION,
  readGlobalWorkPreference,
  sanitizeGlobalWorkDefinition,
  writeGlobalWorkPreference,
} from "./global-work-preference";
import { toggleId } from "../../shared/toggle-id";
import { byPosition } from "../../shared/position-sort";

type WorkRow = WorkQueryResponse["cards"][number];

const EMPTY_CATALOG: WorkCatalog = {
  organisations: [],
  workspaces: [],
  boards: [],
  lists: [],
  labels: [],
  customFields: [],
  people: [],
};

const EMPTY_RESPONSE: WorkQueryResponse = {
  cards: [],
  separators: [],
  separatorWorkspaceIds: [],
  checklistItems: [],
  totals: {
    cards: 0,
    overdue: 0,
    dueSoon: 0,
    completed: 0,
    checklistItems: 0,
    overdueChecklistItems: 0,
  },
  nextCursor: null,
};

function defaultTablePresentation(): WorkTablePresentation {
  return {
    columnVisibility: {},
    columnOrder: [],
    columnWidths: {},
    aggregates: {},
    aggregateSplitBy: "none",
    collapsedGroupKeys: [],
  };
}

function defaultDefinition(): WorkViewDefinition {
  return {
    scope: { allAccessible: true, organisationIds: [], workspaceIds: [], boardIds: [] },
    filters: {
      q: "",
      assigneeIds: [],
      listIds: [],
      labelIds: [],
      customFieldConditions: [],
      completion: DEFAULT_COMPLETION,
      unassignedOnly: false,
      inactiveOnly: false,
      inProgressOnly: false,
      inProgressTooLongOnly: false,
      blockedOnly: false,
      repeatingOnly: false,
      atRiskOnly: false,
      dueFrom: null,
      dueTo: null,
      overdueOnly: false,
      dueSoonOnly: false,
      completedOnly: false,
      overdueChecklistOnly: false,
      unreadOnly: false,
      prioritySetOnly: false,
      archived: false,
      completedFrom: null,
      completedTo: null,
      lastActivityBefore: null,
      lastMovedBefore: null,
    },
    groupBy: "dueDate",
    sort: "dueAsc",
    // Overview first: it answers "what needs me / my team" before the raw card lanes.
    display: "overview",
    columns: ["source", "list", "assignees", "dueDate", "completion"],
    table: defaultTablePresentation(),
    collapsedWorkspaceIds: [],
    collapsedSectionIds: [],
  };
}

/**
 * Displays that are wrong on a partial card set: the board's lane order and "Next" card, the
 * overview's per-teammate counts, which would silently under-report from page one, the
 * dependency map, which is seeded with the loaded cards and would drop every chain past page one,
 * and the timeline, whose critical path and group spans are only true over every bar.
 */
function displayNeedsEveryCard(display: WorkDisplayMode): boolean {
  return display === "board" || display === "overview" || display === "dependencies" || display === "timeline";
}

/** The card fields the query projection keeps in sync, whether from a realtime echo or a local edit. */
export interface VisibleCardPatch {
  id: string;
  listId: string;
  boardId: string;
  title: string;
  position: string;
  dueDateLocalDate?: string | null;
  dueDateSlot?: WireCardSummary["dueDateSlot"];
  dueDateTimezone?: string | null;
  completedAt?: string | Date | null;
  archivedAt?: string | Date | null;
  updatedAt: string | Date;
}

const REALTIME_REFRESH_MS = 180;
const REALTIME_REFRESH_MAX_MS = 1_500;
const BACKGROUND_RESYNC_AFTER_MS = 60_000;
// Someone else's new card renders after the debounced refetch (up to REALTIME_REFRESH_MAX_MS) plus
// the request itself; a tile that appears later than this just appears.
const NEW_CARD_LANDING_PICKUP_MS = 4_000;

@Injectable()
export class GlobalWorkState {
  private readonly api = inject(ApiClient);
  private readonly completionWarning = inject(CompletionWarningService);
  readonly auth = inject(AuthService);
  readonly sockets = inject(SocketService);
  private readonly offlineCache = inject(OfflineCacheService);
  private readonly queries = inject(CachedViewService);
  private readonly cardDrag = inject(CardDragCoordinator);
  private readonly cardMotion = inject(CardMotionService);
  /** The viewer's own queue lives app-wide; this page reads and mutates it through the service. */
  private readonly myPriorities = inject(MyPrioritiesService);
  private readonly destroyRef = inject(DestroyRef);

  readonly lens = signal<WorkViewLens>("my");
  readonly definition = signal<WorkViewDefinition>(defaultDefinition());
  readonly catalog = signal<WorkCatalog>(EMPTY_CATALOG);
  readonly response = signal<WorkQueryResponse>(EMPTY_RESPONSE);
  readonly savedViews = signal<SavedWorkView[]>([]);
  readonly shareCandidates = signal<WorkViewShareCandidate[]>([]);
  readonly loading = signal(true);
  /**
   * The in-flight foreground query only changed the search text. Typing must not disable the
   * search field it came from (a disabled input drops focus mid-word) or blank the page between
   * keystrokes, so a refinement leaves the page interactive. Every other filter change keeps the
   * full gate: it can change whose queue is shown, and the old one must not stay actionable.
   */
  private readonly searchRefining = signal(false);
  readonly loadingMore = signal(false);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly cachedAt = signal<string | null>(null);
  readonly lastSyncedAt = signal<string | null>(null);
  readonly reconciling = signal(false);
  /**
   * Background reconciliation refreshes an already-usable projection. It is not an offline state
   * and must not disable the page after ordinary realtime events such as the viewer's own drag.
   */
  readonly interactionReady = computed(() =>
    this.sockets.online() && (!this.loading() || this.searchRefining()) && !this.cachedAt()
  );
  /**
   * A foreground query that replaces the projection on screen: the page shows loading states for
   * it. A search refinement keeps the current cards in place until its results land instead.
   */
  readonly blockingLoad = computed(() => this.loading() && !this.searchRefining());
  /**
   * Group and Sort away from the default.
   *
   * Exposed rather than derived in the page because `defaultDefinition` is private to this file.
   * The toolbar triggers accent on these, so the reader can tell "grouped by Assignee" from "showing
   * the default grouping" without opening the menu.
   */
  readonly groupByIsSet = computed(() => this.definition().groupBy !== defaultDefinition().groupBy);
  readonly sortIsSet = computed(() => this.definition().sort !== defaultDefinition().sort);
  readonly reconciliationVersion = signal(0);
  readonly selectedViewId = signal<string | null>(null);
  readonly collapsedTableGroupKeys = computed(() => this.definition().table.collapsedGroupKeys);
  readonly collapsedHistoryDayKeys = signal<string[]>([]);
  readonly collapsedChecklistGroupIds = signal<string[]>([]);

  // Realtime patches replace only the changed compact row. Preserve the other expanded objects
  // so their OnPush tiles keep their inputs and derived values. Weak keys release removed pages;
  // response rows must stay immutable (as in the optimistic/realtime update handlers below).
  private readonly expandedCards = new WeakMap<WorkQueryResponse["cards"][number], WireCardSummary>();
  private expandWorkCard(card: WorkQueryResponse["cards"][number]): WireCardSummary {
    let expanded = this.expandedCards.get(card);
    if (!expanded) {
      expanded = { ...expandCardSummary(card), workspaceId: card.workspaceId };
      this.expandedCards.set(card, expanded);
    }
    return expanded;
  }
  private readonly responseCards = computed(() => this.response().cards);
  readonly cards = computed(() => this.responseCards().map((card) => this.expandWorkCard(card)));
  readonly separators = computed(() => this.response().separators);
  readonly separatorWorkspaceIds = computed(() => new Set(this.response().separatorWorkspaceIds));
  /**
   * The one person this view is about: yourself on My Cards, or the single teammate in focus on Team
   * Cards. Personal separators and priority queues both key off it — they are the two surfaces that
   * only mean anything when exactly one person is in focus, and neither exists for a whole team.
   */
  readonly focusedTargetUserId = computed(() => {
    if (this.lens() === "my") return this.auth.user()?.id ?? null;
    if (this.lens() !== "team") return null;
    const assigneeIds = this.definition().filters.assigneeIds;
    return assigneeIds.length === 1 ? assigneeIds[0] ?? null : null;
  });
  /**
   * Somebody else's queue — a teammate focused on Team Cards. The viewer's own is not stored here
   * at all (see `priorities`), so there is exactly one copy of it in the app.
   */
  private readonly otherPriorities = signal<WorkPrioritiesResponse | null>(null);
  /**
   * The focused person's queue.
   *
   * For the viewer themselves this is the shell-wide `MyPrioritiesService` signal, not a second
   * fetch: the drawer, Home's block and this page's dock are then the same queue by construction,
   * and a reorder in any of them is instantly correct in the others. Only a *teammate's* queue is
   * loaded and mutated here, where the redaction-aware, credentials-scoped copy belongs.
   */
  readonly priorities = computed<WorkPrioritiesResponse | null>(() =>
    this.focusedTargetUserId() === this.auth.user()?.id
      ? this.myPriorities.queue()
      : this.otherPriorities(),
  );
  /**
   * Every queue this viewer may read: each teammate's Up next head on Team overview, and the queue
   * the overview's dock curates.
   *
   * Loaded only for the overview; `setDisplay` queries it on entry. Hydrating every teammate’s
   * queue must not hold up the ordinary board or table projection. Cached queues remain readable
   * offline, with their saved timestamp and all mutations disabled.
   */
  readonly teamPriorities = signal<WorkPriorityQueuesResponse | null>(null);
  readonly prioritiesCachedAt = signal<string | null>(null);
  readonly teamPrioritiesCachedAt = signal<string | null>(null);
  /**
   * The one teammate Team overview is showing, with their Up next docked beside them; null shows
   * everyone.
   *
   * Separate from the teammate filter on purpose. Focusing through `assigneeIds` would re-query the
   * cards and switch the page into the focused-person mode every other display has; here the
   * overview only narrows to a panel it already built. Session-only: reopening the overview starts
   * with everyone in view.
   */
  readonly overviewFocusUserId = signal<string | null>(null);
  /**
   * The candidate pool behind the overview dock's Not queued list and its Add card picker.
   *
   * This cannot reuse `response.cards`: that projection follows the page's current filters, while
   * a priority queue deliberately does not. In particular, once a filtered-out queue entry is
   * removed, it still needs to become addable again. The queries below load every active
   * assignment of the dock's person independently of the visible card projection, then queue
   * membership is applied reactively by the page.
   */
  private readonly teamPriorityCandidates = signal<WorkQueryResponse["cards"]>([]);
  readonly teamPriorityCandidateCards = computed(() => this.teamPriorityCandidates().map((card) => this.expandWorkCard(card)));
  /**
   * Single source of truth for "is this card ranked?". The tiles' rank pills and the "+ Up next"
   * affordance both derive from this one set, so a card can never simultaneously show a rank and
   * offer to be added.
   */
  readonly rankedCardIds = computed(
    () => new Set((this.priorities()?.items ?? []).flatMap((item) => item.card ? [item.card.id] : [])),
  );
  /**
   * Whether the Up next panel is docked open. Lens-scoped chrome like the collapse sets: a manager
   * who curates with the panel open on Team Cards should not also find it covering My Cards.
   */
  readonly upNextPanelOpen = signal(false);
  readonly selectedView = computed(() =>
    this.savedViews().find((view) => view.id === this.selectedViewId()) ?? null
  );
  readonly scopedBoards = computed(() => {
    const scope = this.definition().scope;
    if (scope.allAccessible) return this.catalog().boards;
    const organisationIds = new Set(scope.organisationIds);
    const workspaceIds = new Set(scope.workspaceIds);
    const boardIds = new Set(scope.boardIds);
    const workspaceById = new Map(this.catalog().workspaces.map((workspace) => [workspace.id, workspace]));
    return this.catalog().boards.filter((board) => {
      const organisationId = workspaceById.get(board.workspaceId)?.organisationId;
      return Boolean(
        (organisationId && organisationIds.has(organisationId))
        || workspaceIds.has(board.workspaceId)
        || boardIds.has(board.id)
      );
    });
  });
  readonly canLoadMore = computed(() => Boolean(this.response().nextCursor));

  private initializedLens: WorkViewLens | null = null;
  /** The remembered definition is applied; until then `definition` is the default, not the reader's. */
  readonly preferencesReady = signal(false);
  private requestVersion = 0;
  private realtimeAttached = false;
  private realtimeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private realtimeRefreshNeedsCatalog = false;
  private backgroundRefreshInFlight = false;
  private backgroundRefreshQueued = false;
  private destroyed = false;
  private queuedWhileHidden = false;
  private hiddenAt: number | null = null;
  private queuedWhileDragging = false;
  private queuedWhileLoading = false;
  private dragIdleWaiters: Array<() => void> = [];
  private readonly roomLeaves = new Map<string, () => void>();
  private detachRealtime: (() => void) | null = null;
  private socket: AppSocket | null = null;

  constructor() {
    effect(() => {
      if (!this.preferencesReady()) return;
      const userId = this.auth.user()?.id;
      if (!userId) return;
      writeGlobalWorkPreference(userId, this.lens(), {
        definition: this.definition(),
        selectedViewId: this.selectedViewId(),
        collapsedHistoryDayKeys: this.collapsedHistoryDayKeys(),
        collapsedChecklistGroupIds: this.collapsedChecklistGroupIds(),
        upNextPanelOpen: this.upNextPanelOpen(),
      });
    });
    // A card drag is a live, pointer-anchored interaction; releasing the held work when it ends is
    // what keeps a reconcile from swapping the lanes out from under it. See whenCardDragIdle.
    effect(() => {
      if (this.cardDrag.active()) return;
      for (const resolve of this.dragIdleWaiters.splice(0)) resolve();
      if (!this.queuedWhileDragging) return;
      this.queuedWhileDragging = false;
      // `realtimeRefreshNeedsCatalog` is sticky, so a catalog-level event deferred during the drag
      // is not downgraded by passing false here.
      this.scheduleRealtimeRefresh(false);
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.requestVersion += 1;
      // Layout gestures write eagerly, but this final write also captures state changed indirectly
      // by applying a saved view immediately before navigating away.
      this.persistPreference();
      // Nothing is left to apply after teardown; unblock any pending waiter so its promise settles.
      for (const resolve of this.dragIdleWaiters.splice(0)) resolve();
      if (this.realtimeRefreshTimer !== null) clearTimeout(this.realtimeRefreshTimer);
      this.leaveRooms();
      this.detachRealtime?.();
      if (this.socket) this.socket.off("connect", this.onSocketConnect);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this.onVisibilityChange);
      }
    });
  }

  async initialize(lens: WorkViewLens): Promise<void> {
    if (this.initializedLens === lens) return;
    this.preferencesReady.set(false);
    this.initializedLens = lens;
    this.lens.set(lens);
    const userId = this.auth.user()?.id;
    const preference = userId ? readGlobalWorkPreference(userId, lens) : null;
    this.definition.set(preference?.definition ?? defaultDefinition());
    this.catalog.set(EMPTY_CATALOG);
    this.response.set(EMPTY_RESPONSE);
    this.otherPriorities.set(null);
    this.teamPriorities.set(null);
    this.prioritiesCachedAt.set(null);
    this.teamPrioritiesCachedAt.set(null);
    this.overviewFocusUserId.set(null);
    this.teamPriorityCandidates.set([]);
    this.savedViews.set([]);
    this.shareCandidates.set([]);
    this.cachedAt.set(null);
    this.lastSyncedAt.set(null);
    this.selectedViewId.set(preference?.selectedViewId ?? null);
    this.collapsedHistoryDayKeys.set(preference?.collapsedHistoryDayKeys ?? []);
    this.collapsedChecklistGroupIds.set(preference?.collapsedChecklistGroupIds ?? []);
    // Open unless this person has explicitly closed it: the queue is the page's headline feature,
    // and hiding it behind an unpressed toggle is how the old display mode went undiscovered.
    this.upNextPanelOpen.set(preference?.upNextPanelOpen !== false);
    this.error.set(null);
    this.searchRefining.set(false);
    this.loading.set(true);
    this.reconciling.set(true);
    this.preferencesReady.set(true);
    // Realtime must exist before either source resolves. Otherwise a cache-only cold start has no
    // connect handler or room refs and can remain stale forever after the network returns.
    this.attachRealtime();
    const version = ++this.requestVersion;
    const cacheKey = this.cacheKey(lens);
    let networkApplied = false;

    const cachedPromise = this.offlineCache.loadGlobalWork(cacheKey)
      .then((cached) => {
        if (!cached || networkApplied || version !== this.requestVersion || this.cachedAt()) return;
        this.catalog.set(cached.catalog);
        const previousDefinition = this.definition();
        const definition = sanitizeGlobalWorkDefinition(
          {
            ...cached.definition,
            // IndexedDB stores query results and can lag behind layout-only gestures. Those gestures
            // do not change the returned cards, so the current per-lens browser layout safely wins.
            // In particular, table presentation is written to localStorage immediately but the
            // query cache is not; letting the stale cached copy win here makes a discarded tab look
            // as though its columns were reset when the browser restores it.
            display: previousDefinition.display,
            groupBy: previousDefinition.groupBy,
            sort: previousDefinition.sort,
            table: previousDefinition.table,
            collapsedWorkspaceIds: previousDefinition.collapsedWorkspaceIds,
            collapsedSectionIds: previousDefinition.collapsedSectionIds,
          },
          lens,
          cached.catalog,
          this.auth.user()?.id ?? null,
        );
        this.definition.set(definition);
        this.response.set(cached.response);
        this.savedViews.set(cached.savedViews);
        this.cachedAt.set(cached.cachedAt);
        this.lastSyncedAt.set(cached.cachedAt);
        this.updateRooms();
      })
      .catch(() => undefined);

    try {
      await this.refreshAll(version, {
        onNetworkApplied: () => {
          networkApplied = true;
        },
      });
    } catch {
      await cachedPromise;
      // Queue snapshots have their own lifetime and timestamps, independent of card paging.
      if (version === this.requestVersion && this.cachedAt()) await this.restorePrioritySnapshots(version);
      if (version === this.requestVersion && !this.hasUsableData()) {
        this.error.set($localize`We couldn’t load this view. Check your connection and try again.`);
      }
    } finally {
      if (version === this.requestVersion) {
        this.loading.set(false);
        this.reconciling.set(false);
        this.flushQueuedRealtimeRefresh();
      }
    }
  }

  async refresh(): Promise<void> {
    const version = ++this.requestVersion;
    this.searchRefining.set(false);
    this.loading.set(true);
    this.reconciling.set(true);
    this.error.set(null);
    // An explicit "refresh this page" must also refresh the viewer's own queue, which is no longer
    // part of `refreshAll`'s Promise.all. Only here, not on background reconciles: those run on the
    // realtime debounce, where the service has already converged on the same events.
    if (this.isSelfQueue()) void this.myPriorities.refresh();
    try {
      await this.refreshAll(version);
    } catch {
      if (version === this.requestVersion && !this.hasUsableData()) {
        this.error.set($localize`We couldn’t refresh this view.`);
      }
    } finally {
      if (version === this.requestVersion) {
        this.loading.set(false);
        this.reconciling.set(false);
        this.flushQueuedRealtimeRefresh();
      }
    }
  }

  async queryFirstPage(options: { searchOnly?: boolean } = {}): Promise<void> {
    if (!this.interactionReady()) return;
    // A reconcile in flight was started by a realtime event and will now be discarded, taking its
    // Work Done invalidation with it. The filter change that queued this query already made Work
    // Done re-read, but possibly before that event (search waits out its debounce), so this query
    // owes the invalidation instead. Otherwise Recently done/History stay stale until the next event.
    const supersedesReconcile = this.backgroundRefreshInFlight;
    const version = ++this.requestVersion;
    // This foreground query supersedes any in-flight background reconcile. Clear its status now;
    // the loading flag below owns readiness until the requested projection has settled.
    this.reconciling.set(false);
    // A later keystroke supersedes an in-flight refinement through `requestVersion`; a filter
    // change superseding it clears the flag and restores the full gate.
    this.searchRefining.set(options.searchOnly === true);
    this.loading.set(true);
    this.error.set(null);
    try {
      const cardsRequest = this.loadCards();
      // The candidate pool is scoped to the lane owners, so it chains off the (single, small)
      // priorities batch rather than running blind. Still concurrent with everything else.
      const teamPrioritiesRequest = this.loadTeamPriorities();
      const [response, priorities, teamPriorities, priorityCandidateCards] = await Promise.all([
        cardsRequest,
        this.loadPriorities(),
        teamPrioritiesRequest,
        teamPrioritiesRequest.then((queues) => this.loadTeamPriorityCandidateCards(version, queues)),
      ]);
      if (version !== this.requestVersion) return;
      // A refinement leaves dragging enabled, so hold the swap until any drop lands, as reconciles do.
      await this.whenCardDragIdle();
      if (version !== this.requestVersion) return;
      this.response.set(response);
      this.otherPriorities.set(priorities);
      this.teamPriorities.set(teamPriorities);
      this.teamPriorityCandidates.set(priorityCandidateCards);
      if (displayNeedsEveryCard(this.definition().display)) {
        await this.loadRemainingCards(version);
      }
      this.cachedAt.set(null);
      this.lastSyncedAt.set(new Date().toISOString());
      this.updateRooms();
      await this.persistCache();
      if (supersedesReconcile && version === this.requestVersion) {
        this.reconciliationVersion.update((current) => current + 1);
      }
    } catch {
      if (version === this.requestVersion) this.error.set($localize`We couldn’t apply those filters.`);
    } finally {
      if (version === this.requestVersion) {
        this.searchRefining.set(false);
        this.loading.set(false);
        this.flushQueuedRealtimeRefresh();
      }
    }
  }

  async loadMore(): Promise<void> {
    const cursor = this.response().nextCursor;
    // A refinement in flight is about to replace the response this cursor pages.
    if (!cursor || this.loadingMore() || this.loading() || !this.interactionReady()) return;
    const version = this.requestVersion;
    this.loadingMore.set(true);
    try {
      const page = await this.loadCards(cursor);
      if (version !== this.requestVersion) return;
      const current = this.response();
      const seen = new Set(current.cards.map((card) => card.id));
      this.response.set({
        ...page,
        cards: [...current.cards, ...page.cards.filter((card) => !seen.has(card.id))],
        checklistItems: current.checklistItems,
        totals: current.totals,
        separators: current.separators,
        separatorWorkspaceIds: current.separatorWorkspaceIds,
      });
      await this.persistCache();
    } finally {
      this.loadingMore.set(false);
    }
  }

  setSearch(q: string): void {
    this.patchFilters({ q });
  }

  setAssignees(assigneeIds: string[]): void {
    this.patchFilters({ assigneeIds });
  }

  setArchived(archived: boolean): void {
    this.patchFilters({ archived });
  }

  updateFilters(patch: Partial<WorkFilters>): void {
    this.patchFilters(patch);
  }

  setScope(workspaceIds: string[], boardIds: string[], organisationIds: string[] = []): void {
    this.definition.update((definition) => ({
      ...definition,
      scope: {
        allAccessible: organisationIds.length === 0 && workspaceIds.length === 0 && boardIds.length === 0,
        organisationIds,
        workspaceIds,
        boardIds,
      },
    }));
    this.updateRooms();
  }

  setGrouping(groupBy: WorkGroupBy): void {
    this.definition.update((definition) => ({
      ...definition,
      groupBy,
      table: { ...definition.table, collapsedGroupKeys: [] },
    }));
    // Table group keys are dimension-scoped; a board id and a list id must never accidentally fold
    // one another after the grouping axis changes.
    this.persistPreference();
  }

  setSort(sort: WorkSort): void {
    this.definition.update((definition) => ({ ...definition, sort }));
  }

  /**
   * Return one presentation axis to the lens default, for the toolbar's inline clear.
   *
   * These live here for the same reason `groupByIsSet` and friends do: the default is
   * lens-dependent and `defaultDefinition` is private to this file, so the page can be told a
   * control is away from its default but cannot work out what to put it back to.
   */
  resetGrouping(): void {
    this.setGrouping(defaultDefinition().groupBy);
  }

  resetSort(): void {
    this.setSort(defaultDefinition().sort);
  }

  /** Restore only the table/calendar presentation axes; query scope and filters remain intentional. */
  resetTablePresentation(): void {
    const defaults = defaultDefinition();
    this.definition.update((definition) => ({
      ...definition,
      groupBy: defaults.groupBy,
      sort: defaults.sort,
      table: defaults.table,
    }));
    this.persistPreference();
  }

  setTablePresentation(table: WorkTablePresentation): void {
    const normalized = {
      ...table,
      columnVisibility: { ...table.columnVisibility },
      columnOrder: [...table.columnOrder],
      columnWidths: { ...table.columnWidths },
      aggregates: { ...table.aggregates },
      collapsedGroupKeys: [...new Set(table.collapsedGroupKeys)].slice(0, 500),
    };
    this.definition.update((definition) => ({ ...definition, table: normalized }));
    this.persistPreference();
  }

  setDisplay(display: WorkDisplayMode): void {
    // The overview is whole-team by definition: a carried-over focus would silently empty every
    // other panel.
    const clearTeamFocus = this.lens() === "team"
      && display === "overview"
      && this.definition().filters.assigneeIds.length > 0;
    // The overview's focus belongs to the overview; every other display focuses through the filter.
    if (display !== "overview") this.overviewFocusUserId.set(null);
    this.definition.update((definition) => ({
      ...definition,
      display,
      ...(clearTeamFocus ? { filters: { ...definition.filters, assigneeIds: [] } } : {}),
    }));
    this.persistPreference();
    // Offline display changes are local navigation. Do not page the server or stamp the old card
    // snapshot as newly fetched merely because the reader opened a different cached view.
    if (!this.sockets.online() || !this.interactionReady()) {
      void this.restorePrioritySnapshots(this.requestVersion);
      return;
    }
    if (display === "overview" && clearTeamFocus) {
      void this.queryFirstPage();
    } else if (display === "overview") {
      // The overview needs every teammate's queue head and the full card set. Both load without
      // resetting the page, so switching in from the board does not flash a loading state.
      this.teamPriorityCandidates.set([]);
      void Promise.all([this.refreshTeamPriorities(this.requestVersion), this.loadRemainingCards(this.requestVersion)])
        .then(() => this.persistCache())
        .catch(() => this.error.set($localize`We couldn’t load every card. Try refreshing the page.`));
    } else if (display === "board" || display === "dependencies" || display === "timeline") {
      this.teamPriorityCandidates.set([]);
      void this.loadRemainingCards(this.requestVersion)
        .then(() => this.persistCache())
        .catch(() => this.error.set($localize`We couldn’t load every card. Try refreshing the page.`));
    } else {
      this.teamPriorityCandidates.set([]);
    }
  }

  /**
   * Switch display and teammate focus as one change with one query. Doing it as `setDisplay` then
   * `setAssignees` would start the new display's paging against the old (whole-team) cursor and
   * then supersede it, briefly painting everyone's cards under one person's name.
   */
  focusTeammate(userId: string, display: WorkDisplayMode): void {
    this.definition.update((definition) => ({
      ...definition,
      display,
      filters: { ...definition.filters, assigneeIds: [userId] },
    }));
    this.persistPreference();
    this.teamPriorityCandidates.set([]);
    void this.queryFirstPage();
  }


  toggleWorkspaceCollapsed(workspaceId: string): void {
    this.definition.update((definition) => ({
      ...definition,
      collapsedWorkspaceIds: toggleId(definition.collapsedWorkspaceIds, workspaceId),
    }));
    this.persistPreference();
  }

  setCollapsedTableGroupKeys(keys: readonly string[]): void {
    const normalized = [...new Set(keys)].slice(0, 500);
    this.definition.update((definition) => ({
      ...definition,
      table: { ...definition.table, collapsedGroupKeys: normalized },
    }));
    this.persistPreference();
  }

  setCollapsedHistoryDayKeys(keys: readonly string[]): void {
    this.collapsedHistoryDayKeys.set([...new Set(keys)].slice(0, 60));
    this.persistPreference();
  }

  setUpNextPanelOpen(open: boolean): void {
    this.upNextPanelOpen.set(open);
    this.persistPreference();
  }

  toggleChecklistGroupCollapsed(groupId: string): void {
    this.collapsedChecklistGroupIds.update((ids) => toggleId(ids, groupId));
    this.persistPreference();
  }

  applySavedView(view: SavedWorkView): void {
    if (view.lens !== this.lens()) return;
    this.selectedViewId.set(view.id);
    this.overviewFocusUserId.set(null);
    // A view saved on the retired Up next lanes display opens its successor, the overview.
    this.definition.set(view.definition.display === "priorities"
      ? { ...view.definition, display: "overview", filters: { ...view.definition.filters, assigneeIds: [] } }
      : view.definition);
    this.updateRooms();
    void this.queryFirstPage();
  }

  clearSavedView(): void {
    const defaults = defaultDefinition();
    this.selectedViewId.set(null);
    this.definition.set(defaults);
    this.updateRooms();
    void this.queryFirstPage();
  }

  async createSavedView(name: string, visibility: WorkViewVisibility): Promise<void> {
    if (!name.trim() || this.saving()) return;
    this.saving.set(true);
    try {
      const view = await this.api.post<SavedWorkView>("/work-views", {
        name: name.trim(),
        lens: this.lens(),
        visibility,
        definition: this.definition(),
      });
      this.savedViews.update((views) => [view, ...views]);
      this.selectedViewId.set(view.id);
      await this.persistCache();
    } finally {
      this.saving.set(false);
    }
  }

  async updateSavedView(name?: string, visibility?: WorkViewVisibility): Promise<void> {
    const view = this.selectedView();
    if (!view?.editable || this.saving()) return;
    this.saving.set(true);
    try {
      const updated = await this.api.patch<SavedWorkView>(`/work-views/${view.id}`, {
        ...(name?.trim() ? { name: name.trim() } : {}),
        ...(visibility ? { visibility } : {}),
        definition: this.definition(),
      });
      this.savedViews.update((views) => views.map((candidate) => candidate.id === updated.id ? updated : candidate));
      await this.persistCache();
    } finally {
      this.saving.set(false);
    }
  }

  async deleteSavedView(): Promise<void> {
    const view = this.selectedView();
    if (!view?.editable || this.saving()) return;
    this.saving.set(true);
    try {
      await this.api.delete(`/work-views/${view.id}`);
      this.savedViews.update((views) => views.filter((candidate) => candidate.id !== view.id));
      this.clearSavedView();
      await this.persistCache();
    } finally {
      this.saving.set(false);
    }
  }

  async addShare(userId: string): Promise<void> {
    const view = this.selectedView();
    if (!view?.editable || view.sharedUserIds.includes(userId)) return;
    await this.api.post(`/work-views/${view.id}/shares`, { userId });
    this.savedViews.update((views) => views.map((candidate) =>
      candidate.id === view.id
        ? { ...candidate, sharedUserIds: [...candidate.sharedUserIds, userId] }
        : candidate
    ));
  }

  async removeShare(userId: string): Promise<void> {
    const view = this.selectedView();
    if (!view?.editable) return;
    await this.api.delete(`/work-views/${view.id}/shares/${userId}`);
    this.savedViews.update((views) => views.map((candidate) =>
      candidate.id === view.id
        ? { ...candidate, sharedUserIds: candidate.sharedUserIds.filter((id) => id !== userId) }
        : candidate
    ));
  }

  async setCardCompleted(cardId: string, completed: boolean): Promise<void> {
    if (!await this.completionWarning.allow(completed, { cardIds: [cardId] })) return;
    await this.api.patch(`/cards/${cardId}/completion`, { completed });
    await this.queryFirstPage();
  }

  async moveCard(
    cardId: string,
    listId: string,
    anchor: { afterItem: { type: "card" | "separator"; id: string } | null }
      | { beforeItem: { type: "card" | "separator"; id: string } | null }
      | { afterCardId: string | null }
      | { beforeCardId: string | null },
  ): Promise<void> {
    await this.moveCards([cardId], listId, anchor);
  }

  async moveCards(
    cardIds: string[],
    listId: string,
    anchor: Parameters<GlobalWorkState["moveCard"]>[2],
  ): Promise<void> {
    const ids = new Set(cardIds);
    const present = new Set(this.response().cards.filter((card) => ids.has(card.id)).map((card) => card.id));
    let next = anchor;
    // Derive each next position from the preceding confirmed move. Preparing all positions in
    // advance makes the visible group reshuffle as responses settle. A failure stops the batch:
    // earlier moves are durable, and later cards have not moved.
    for (const id of cardIds.filter((id) => present.has(id))) {
      await this.sendCardMove(id, listId, next);
      next = { afterItem: { type: "card", id } };
    }
  }

  private async sendCardMove(
    cardId: string,
    listId: string,
    anchor: Parameters<GlobalWorkState["moveCard"]>[2],
  ): Promise<void> {
    const snapshot = this.response();
    const moving = snapshot.cards.find((card) => card.id === cardId);
    if (!moving) return;
    const lane = [
      ...snapshot.cards
        .filter((card) => card.id !== cardId && card.listId === listId)
        .map((card) => ({ type: "card" as const, id: card.id, position: card.position })),
      ...snapshot.separators
        .filter((separator) => separator.listId === listId)
        .map((separator) => ({ type: "separator" as const, id: separator.id, position: separator.position })),
    ].sort((a, b) => byPosition(a, b) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
    let previous: string | null = null;
    let next: string | null = null;
    const itemAnchor = "afterCardId" in anchor
      ? { afterItem: anchor.afterCardId ? { type: "card" as const, id: anchor.afterCardId } : null }
      : "beforeCardId" in anchor
        ? { beforeItem: anchor.beforeCardId ? { type: "card" as const, id: anchor.beforeCardId } : null }
        : anchor;
    if ("afterItem" in itemAnchor) {
      if (itemAnchor.afterItem === null) next = lane[0]?.position ?? null;
      else {
        const index = lane.findIndex((item) => item.type === itemAnchor.afterItem?.type && item.id === itemAnchor.afterItem.id);
        previous = lane[index]?.position ?? null;
        next = index >= 0 ? lane[index + 1]?.position ?? null : null;
      }
    } else if (itemAnchor.beforeItem === null) {
      previous = lane.at(-1)?.position ?? null;
    } else {
      const index = lane.findIndex((item) => item.type === itemAnchor.beforeItem?.type && item.id === itemAnchor.beforeItem.id);
      next = lane[index]?.position ?? null;
      previous = index > 0 ? lane[index - 1]?.position ?? null : null;
    }
    const optimisticPosition = optimisticPriorityPosition(previous, next);
    this.response.update((response) => ({
      ...response,
      cards: response.cards.map((card) =>
        card.id === cardId ? { ...card, listId, position: optimisticPosition } : card
      ),
    }));
    const globalWorkUserId = this.focusedTargetUserId();
    const optimistic = { listId, position: optimisticPosition };
    // The board settles single-card moves the same way (BoardState.sendCardMove). Both settle and
    // rollback patch this one row, never the whole response, so other moves in the batch and
    // unrelated realtime updates stay as they are.
    await settleOptimisticWrite({
      showing: () => holdsPlacement(this.response().cards.find((card) => card.id === cardId), optimistic),
      request: () => this.api.post<{ id: string; listId: string; position: string } & ReportedInProgressClock>(
        `/cards/${cardId}/move`,
        {
          listId,
          ...itemAnchor,
          ...(globalWorkUserId ? { globalWorkUserId } : {}),
        },
      ),
      settle: (moved) => this.response.update((response) => ({
        ...response,
        cards: response.cards.map((card) =>
          card.id === moved.id
            ? {
                ...card,
                listId: moved.listId,
                position: moved.position,
                ...(compactInProgressClock(resolveInProgressClock(card, moved)) as Partial<WorkRow>),
              }
            : card
        ),
      })),
      rollback: () => this.response.update((response) => ({
        ...response,
        cards: response.cards.map((card) => card.id === cardId
          ? { ...card, listId: moving.listId, position: moving.position, ...(compactInProgressClock(resolveInProgressClock(moving, moving)) as Partial<WorkRow>) }
          : card),
      })),
    });
  }

  /**
   * True while the focused queue is the viewer's own, which the shell service owns.
   *
   * Every mutation below branches on this rather than duplicating the optimistic logic: delegating
   * is what stops the dock and the drawer from being two stores that can disagree.
   */
  private isSelfQueue(): boolean {
    const targetUserId = this.focusedTargetUserId();
    return targetUserId !== null && targetUserId === this.auth.user()?.id;
  }

  /**
   * Add a card to the focused person's priority queue.
   *
   * Every mutation settles by replacing the whole queue with the response rather than patching one
   * entry: a concurrent reorder by another manager is then already folded in, and there is no window
   * where the ranks on screen disagree with the server's.
   */
  async addPriority(cardId: string, anchor: { afterId?: string | null; beforeId?: string | null }): Promise<void> {
    if (!this.interactionReady() || this.prioritiesCachedAt()) return;
    const targetUserId = this.focusedTargetUserId();
    if (!targetUserId) return;
    if (this.isSelfQueue()) {
      // Seed the service's optimistic row from *this page's* cards: the drawer's lazily-loaded
      // candidate pool may not be there yet, and a dock add must still show the row immediately.
      this.seedSelfCandidate(cardId);
      await this.myPriorities.addPriority(cardId, anchor);
      return;
    }
    const snapshot = this.otherPriorities();
    this.applyOptimisticPriority(null, cardId, anchor);
    try {
      this.otherPriorities.set(await this.api.post<WorkPrioritiesResponse>(
        `/work/priorities/${targetUserId}/cards`,
        { cardId, ...anchor },
      ));
      const queue = this.otherPriorities();
      if (queue) await this.rememberPriority(queue.targetUserId, queue);
    } catch (error) {
      this.otherPriorities.set(snapshot);
      throw error;
    }
  }

  async movePriority(priorityId: string, anchor: { afterId?: string | null; beforeId?: string | null }): Promise<void> {
    if (!this.interactionReady() || this.prioritiesCachedAt()) return;
    if (this.isSelfQueue()) {
      await this.myPriorities.movePriority(priorityId, anchor);
      return;
    }
    const snapshot = this.otherPriorities();
    this.applyOptimisticPriority(priorityId, null, anchor);
    try {
      this.otherPriorities.set(await this.api.post<WorkPrioritiesResponse>(
        `/card-priorities/${priorityId}/move`,
        anchor,
      ));
      const queue = this.otherPriorities();
      if (queue) await this.rememberPriority(queue.targetUserId, queue);
    } catch (error) {
      this.otherPriorities.set(snapshot);
      throw error;
    }
  }

  async removePriority(priorityId: string): Promise<void> {
    if (!this.interactionReady() || this.prioritiesCachedAt()) return;
    if (this.isSelfQueue()) {
      await this.myPriorities.removePriority(priorityId);
      return;
    }
    const snapshot = this.otherPriorities();
    this.otherPriorities.update((queue) => queue && {
      ...queue,
      items: queue.items.filter((item) => item.id !== priorityId).map((item, index) => ({ ...item, rank: index + 1 })),
      totalCount: Math.max(0, queue.totalCount - 1),
    });
    try {
      this.otherPriorities.set(await this.api.delete<WorkPrioritiesResponse>(`/card-priorities/${priorityId}`));
      const queue = this.otherPriorities();
      if (queue) await this.rememberPriority(queue.targetUserId, queue);
    } catch (error) {
      this.otherPriorities.set(snapshot);
      throw error;
    }
  }

  /**
   * Hand the shell service the board/list context for a card this page can see, so an add made from
   * the dock renders its optimistic row with a title and board trail rather than a blank placeholder.
   */
  private seedSelfCandidate(cardId: string): void {
    const card = this.cards().find((candidate) => candidate.id === cardId);
    if (!card) return;
    const board = this.catalog().boards.find((candidate) => candidate.id === card.boardId);
    if (!board) return;
    const list = this.catalog().lists.find((candidate) => candidate.id === card.listId) ?? null;
    this.myPriorities.rememberCandidate({
      id: card.id,
      title: card.title,
      key: card.key,
      boardId: card.boardId,
      boardName: board.name,
      boardIcon: board.icon,
      boardIconColor: board.iconColor,
      listId: card.listId,
      listName: list?.name ?? "",
      listIcon: list?.icon ?? null,
      listColor: list?.color ?? null,
      dueDateLocalDate: card.dueDateLocalDate ?? null,
      dueDateSlot: card.dueDateSlot ?? null,
      dueDateTimezone: card.dueDateTimezone ?? null,
    });
  }

  /**
   * Reorder one queue of the Team overview's batch. Same endpoint and same settle-by-replacement
   * as `movePriority`, but applied to the matching queue inside `teamPriorities` — the two signals
   * are separate copies, and each mutation must update the one its display is reading.
   */
  async moveTeamPriority(
    targetUserId: string,
    priorityId: string,
    anchor: { afterId?: string | null; beforeId?: string | null },
  ): Promise<void> {
    if (!this.interactionReady() || this.teamPrioritiesCachedAt()) return;
    const snapshot = this.teamPriorities();
    const lane = snapshot?.queues.find((candidate) => candidate.target.userId === targetUserId);
    const moving = lane?.queue.items.find((item) => item.id === priorityId);
    if (lane && moving) {
      const rest = lane.queue.items.filter((item) => item.id !== priorityId);
      const items = reorderedQueueItems(rest, moving, anchor);
      this.patchTeamQueue(targetUserId, { ...lane.queue, items });
    }
    try {
      this.patchTeamQueue(
        targetUserId,
        await this.api.post<WorkPrioritiesResponse>(`/card-priorities/${priorityId}/move`, anchor),
      );
      const queue = this.teamPriorities()?.queues.find((lane) => lane.target.userId === targetUserId)?.queue;
      if (queue) await this.rememberPriority(targetUserId, queue);
    } catch (error) {
      this.teamPriorities.set(snapshot);
      throw error;
    }
  }

  /** Add to one person's queue without relying on the Team Cards teammate filter to focus them. */
  async addTeamPriority(
    targetUserId: string,
    cardId: string,
    anchor: { afterId?: string | null; beforeId?: string | null },
  ): Promise<void> {
    if (!this.interactionReady() || this.teamPrioritiesCachedAt()) return;
    const snapshot = this.teamPriorities();
    const lane = snapshot?.queues.find((candidate) => candidate.target.userId === targetUserId);
    const card = [...this.cards(), ...this.teamPriorityCandidateCards()]
      .find((candidate) => candidate.id === cardId) ?? null;
    if (lane && card) {
      const moving: WorkPrioritiesResponse["items"][number] = {
        id: `pending:${cardId}`,
        card,
        // The server response supplies canonical board/list context; the card already contains the
        // ids needed for the optimistic row while the picker closes.
        context: null,
        rank: 0,
        position: "0",
      };
      const items = reorderedQueueItems(lane.queue.items, moving, anchor);
      this.patchTeamQueue(targetUserId, { ...lane.queue, items, totalCount: items.length });
    }
    try {
      this.patchTeamQueue(
        targetUserId,
        await this.api.post<WorkPrioritiesResponse>(`/work/priorities/${targetUserId}/cards`, {
          cardId,
          ...anchor,
        }),
      );
      const queue = this.teamPriorities()?.queues.find((lane) => lane.target.userId === targetUserId)?.queue;
      if (queue) await this.rememberPriority(targetUserId, queue);
    } catch (error) {
      this.teamPriorities.set(snapshot);
      throw error;
    }
  }

  async removeTeamPriority(targetUserId: string, priorityId: string): Promise<void> {
    if (!this.interactionReady() || this.teamPrioritiesCachedAt()) return;
    const snapshot = this.teamPriorities();
    this.teamPriorities.update((all) => all && {
      queues: all.queues.map((lane) => lane.target.userId === targetUserId
        ? {
            ...lane,
            queue: {
              ...lane.queue,
              items: lane.queue.items
                .filter((item) => item.id !== priorityId)
                .map((item, index) => ({ ...item, rank: index + 1 })),
              totalCount: Math.max(0, lane.queue.totalCount - 1),
            },
          }
        : lane),
    });
    try {
      this.patchTeamQueue(
        targetUserId,
        await this.api.delete<WorkPrioritiesResponse>(`/card-priorities/${priorityId}`),
      );
      const queue = this.teamPriorities()?.queues.find((lane) => lane.target.userId === targetUserId)?.queue;
      if (queue) await this.rememberPriority(targetUserId, queue);
    } catch (error) {
      this.teamPriorities.set(snapshot);
      throw error;
    }
  }

  /** Fold one person's fresh server queue into the batch without touching the others. */
  private patchTeamQueue(targetUserId: string, queue: WorkPrioritiesResponse): void {
    this.teamPriorities.update((all) => all && {
      queues: all.queues.map((lane) => lane.target.userId === targetUserId ? { ...lane, queue } : lane),
    });
  }

  /**
   * Show the drop where the pointer released it, before the round trip.
   *
   * Ranks are renumbered locally so the badges never briefly disagree with the row order; the
   * server's response then replaces the lot, including any entry this viewer cannot see (which is
   * why an optimistic rank is a guess, not a claim — a redacted neighbour can shift it).
   */
  private applyOptimisticPriority(
    priorityId: string | null,
    cardId: string | null,
    anchor: { afterId?: string | null; beforeId?: string | null },
  ): void {
    const queue = this.otherPriorities();
    if (!queue) return;
    const card = cardId ? this.cards().find((candidate) => candidate.id === cardId) ?? null : null;
    if (cardId && !card) return;
    const rest = queue.items.filter((item) => item.id !== priorityId);
    const moving = priorityId
      ? queue.items.find((item) => item.id === priorityId)
      : {
          id: `pending:${cardId}`,
          card: card as WorkPrioritiesResponse["items"][number]["card"],
          // Resolved server-side; the queue surfaces read board/list names from the catalog, so an
          // optimistic row renders identically without it.
          context: null,
          rank: 0,
          position: "0",
        };
    if (!moving) return;
    const items = reorderedQueueItems(rest, moving, anchor);
    this.otherPriorities.set({ ...queue, items, totalCount: items.length });
  }


  addSeparator(separator: WireGlobalWorkSeparator): void {
    this.response.update((response) => ({
      ...response,
      separators: [...response.separators.filter((candidate) => candidate.id !== separator.id), separator],
    }));
  }

  updateSeparator(separator: WireGlobalWorkSeparator): void {
    this.response.update((response) => ({
      ...response,
      separators: response.separators.map((candidate) => candidate.id === separator.id ? separator : candidate),
    }));
  }

  removeSeparator(separatorId: string): void {
    this.response.update((response) => ({
      ...response,
      separators: response.separators.filter((separator) => separator.id !== separatorId),
    }));
  }

  async moveSeparator(
    separatorId: string,
    listId: string,
    anchor: { afterItem?: { type: "card" | "separator"; id: string } | null; beforeItem?: { type: "card" | "separator"; id: string } | null },
  ): Promise<void> {
    const snapshot = this.response();
    const separator = snapshot.separators.find((candidate) => candidate.id === separatorId);
    if (!separator) return;
    const lane = [
      ...snapshot.cards
        .filter((card) => card.listId === listId)
        .map((card) => ({ type: "card" as const, id: card.id, position: card.position })),
      ...snapshot.separators
        .filter((candidate) => candidate.id !== separatorId && candidate.listId === listId)
        .map((candidate) => ({ type: "separator" as const, id: candidate.id, position: candidate.position })),
    ].sort((a, b) => byPosition(a, b) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
    let previous: string | null = null;
    let next: string | null = null;
    if (anchor.afterItem !== undefined) {
      if (anchor.afterItem === null) next = lane[0]?.position ?? null;
      else {
        const index = lane.findIndex((item) => item.type === anchor.afterItem?.type && item.id === anchor.afterItem.id);
        previous = lane[index]?.position ?? null;
        next = index >= 0 ? lane[index + 1]?.position ?? null : null;
      }
    } else if (anchor.beforeItem === null) {
      previous = lane.at(-1)?.position ?? null;
    } else if (anchor.beforeItem) {
      const index = lane.findIndex((item) => item.type === anchor.beforeItem?.type && item.id === anchor.beforeItem.id);
      next = lane[index]?.position ?? null;
      previous = index > 0 ? lane[index - 1]?.position ?? null : null;
    }
    const optimisticPosition = optimisticPriorityPosition(previous, next);
    this.response.update((response) => ({
      ...response,
      separators: response.separators.map((candidate) =>
        candidate.id === separatorId ? { ...candidate, listId, position: optimisticPosition } : candidate
      ),
    }));
    try {
      const moved = await this.api.post<{ id: string; listId: string; position: string }>(
        `/global-work-separators/${separatorId}/move`,
        { listId, ...anchor },
      );
      this.response.update((response) => ({
        ...response,
        separators: response.separators.map((candidate) =>
          candidate.id === moved.id ? { ...candidate, listId: moved.listId, position: moved.position } : candidate
        ),
      }));
    } catch (error) {
      this.response.set(snapshot);
      throw error;
    }
  }

  async createCard(boardId: string, listId: string, title: string, assigneeIds: string[]): Promise<void> {
    await this.api.createCard(`/boards/${boardId}/lists/${listId}/cards`, {
      title: title.trim(),
      assigneeIds,
      clientToken: crypto.randomUUID(),
    });
    this.reconcileCardsInBackground();
  }

  /**
   * Converge after a card is created outside this projection without turning the live page into a
   * foreground loading state. Creation emits a realtime event too, so this goes through the same
   * debounce: whichever signal arrives first schedules one atomic refresh and the other coalesces.
   */
  reconcileCardsInBackground(): void {
    if (!this.interactionReady()) return;
    this.scheduleRealtimeRefresh(false);
  }

  private patchFilters(patch: Partial<WorkFilters>): void {
    this.definition.update((definition) => ({
      ...definition,
      filters: { ...definition.filters, ...patch },
    }));
  }

  private persistPreference(): void {
    if (!this.preferencesReady()) return;
    const userId = this.auth.user()?.id;
    if (!userId) return;
    writeGlobalWorkPreference(userId, this.lens(), {
      definition: this.definition(),
      selectedViewId: this.selectedViewId(),
      collapsedHistoryDayKeys: this.collapsedHistoryDayKeys(),
      collapsedChecklistGroupIds: this.collapsedChecklistGroupIds(),
      upNextPanelOpen: this.upNextPanelOpen(),
    });
  }


  /**
   * `atomicCards` swaps the progressive card paging for a single settled value — see loadAllCards.
   * Background reconciles pass it; the first paint and an explicit user refresh do not, because
   * there the page is either empty or already showing a spinner.
   */
  private async refreshAll(
    version: number,
    options: { onNetworkApplied?: () => void; atomicCards?: boolean } = {},
  ): Promise<void> {
    const { onNetworkApplied, atomicCards = false } = options;
    const requestedDefinition = this.definition();
    const initialCardsRequest = atomicCards ? this.loadAllCards(version) : this.loadCards();
    // Priorities rides in the same Promise.all as the cards, so the ranked lane and the tail can
    // never be applied at different instants — the invariant that keeps a card from briefly
    // appearing in both, or in neither.
    const initialTeamPrioritiesRequest = this.loadTeamPriorities();
    const [
      catalog,
      initialResponse,
      savedViews,
      shareCandidates,
      priorities,
      teamPriorities,
      initialPriorityCandidateCards,
    ] = await Promise.all([
      this.api.get<WorkCatalog>("/work/catalog"),
      initialCardsRequest,
      this.api.get<SavedWorkView[]>("/work-views"),
      this.api.get<WorkViewShareCandidate[]>("/work-views/share-candidates"),
      this.loadPriorities(),
      initialTeamPrioritiesRequest,
      initialTeamPrioritiesRequest.then((queues) => this.loadTeamPriorityCandidateCards(version, queues)),
    ]);
    if (version !== this.requestVersion) return;
    this.catalog.set(catalog);
    const previousDefinition = this.definition();
    const definition = sanitizeGlobalWorkDefinition(
      previousDefinition,
      this.lens(),
      catalog,
      this.auth.user()?.id ?? null,
    );
    const queryDefinitionChanged = JSON.stringify(definition) !== JSON.stringify(requestedDefinition);
    this.definition.set(definition);
    let response = initialResponse;
    let priorityCandidateCards = initialPriorityCandidateCards;
    if (queryDefinitionChanged) {
      // A cached definition can paint while this request is in flight, and remembered sources can
      // become inaccessible. Refetch whenever the now-canonical definition differs from the one
      // that produced the first response so controls, rows, and aggregates always describe one view.
      const correctedCardsRequest = atomicCards ? this.loadAllCards(version) : this.loadCards();
      [response, priorityCandidateCards] = await Promise.all([
        correctedCardsRequest,
        this.loadTeamPriorityCandidateCards(version, teamPriorities),
      ]);
      if (version !== this.requestVersion) return;
    }
    // Close the initial network-vs-IndexedDB race only after every query required for the canonical
    // definition has succeeded. A failed corrective query must still be allowed to fall back.
    onNetworkApplied?.();
    // Never publish a new card set while a drag is holding one of them.
    await this.whenCardDragIdle();
    if (version !== this.requestVersion) return;
    this.response.set(response);
    this.savedViews.set(savedViews);
    this.shareCandidates.set(shareCandidates);
    this.otherPriorities.set(priorities);
    this.teamPriorities.set(teamPriorities);
    this.teamPriorityCandidates.set(priorityCandidateCards);
    if (
      this.selectedViewId()
      && !savedViews.some((view) => view.id === this.selectedViewId() && view.lens === this.lens())
    ) {
      this.selectedViewId.set(null);
    }
    if (!atomicCards && displayNeedsEveryCard(this.definition().display)) {
      await this.loadRemainingCards(version);
    }
    this.cachedAt.set(null);
    this.lastSyncedAt.set(new Date().toISOString());
    this.error.set(null);
    this.updateRooms();
    await this.persistCache();
    if (version === this.requestVersion) {
      this.reconciliationVersion.update((current) => current + 1);
    }
  }

  /**
   * The priority queue is its own endpoint, not a sort on the card query.
   *
   * Rank belongs to the (user, card) pair, the card query pages behind a seen-ids cursor that
   * assumes the sort key is a card property, and — decisively — the queue must show every ranked
   * card even when the current filters and scope exclude it, or the numbering would lie. Nothing
   * joined into the card query could do that, since it inherits the query's own filters.
   *
   * Fetched whenever exactly one *other* person is in focus, on every display: the rank pills on
   * card tiles and the Up next panel both read it ambiently, so it cannot wait for a display switch.
   * One indexed range scan per query reload is the whole cost. Returns null for a whole team — a
   * queue belongs to one person — and for the viewer themselves, whose queue the
   * shell-wide `MyPrioritiesService` already owns and keeps live.
   */
  private async loadPriorities(): Promise<WorkPrioritiesResponse | null> {
    const targetUserId = this.focusedTargetUserId();
    if (!targetUserId || this.isSelfQueue()) {
      this.prioritiesCachedAt.set(null);
      return null;
    }
    return this.queries.read<WorkPrioritiesResponse>({ url: `/work/priorities/${targetUserId}` }).then(({ response, cachedAt }) => {
      this.prioritiesCachedAt.set(cachedAt);
      return response;
    }).catch((error: unknown) => {
      // Any member can focus a teammate on Team Cards, but the queue endpoint deliberately 403s
      // viewers without admin authority over a shared workspace. That is "no queue surface for
      // you", not a page failure — this ride-along must never take the whole card query down
      // with it. Anything other than a 403 still propagates into the normal error path.
      if (error instanceof ApiError && error.status === 403) return null;
      throw error;
    });
  }

  /**
   * The batch behind Team overview and its dock: every queue this viewer may read, in one
   * request. The server scopes it to the caller (a plain member simply gets their own lane back),
   * so unlike `loadPriorities` there is no cross-user 403 to absorb here.
   */
  private async loadTeamPriorities(): Promise<WorkPriorityQueuesResponse | null> {
    if (this.lens() !== "team" || this.definition().display !== "overview") return null;
    const { response, cachedAt } = await this.queries.read<WorkPriorityQueuesResponse>({ url: "/work/priorities" });
    this.teamPrioritiesCachedAt.set(cachedAt);
    return response;
  }

  private async restorePrioritySnapshots(version: number): Promise<void> {
    const [priorities, team] = await Promise.all([
      this.loadPriorities().catch(() => null),
      this.loadTeamPriorities().catch(() => null),
    ]);
    if (version !== this.requestVersion) return;
    this.otherPriorities.set(priorities);
    this.teamPriorities.set(team);
  }

  private async rememberPriority(targetUserId: string, queue: WorkPrioritiesResponse): Promise<void> {
    await this.queries.remember({ url: `/work/priorities/${targetUserId}` }, queue);
    const team = this.teamPriorities();
    if (team?.queues.some((lane) => lane.target.userId === targetUserId)) {
      this.patchTeamQueue(targetUserId, queue);
      await this.queries.remember({ url: "/work/priorities" }, this.teamPriorities());
    }
  }

  /** Loads the queue batch alone, for entering the overview without re-querying the cards. */
  private async refreshTeamPriorities(version: number): Promise<void> {
    const queues = await this.loadTeamPriorities();
    if (version === this.requestVersion) this.teamPriorities.set(queues);
  }

  /**
   * Focus the overview on one person, or show everyone with null, and fetch the cards their dock
   * may offer. The pool is dropped first so the previous person's cards never show under the new
   * name while the request is in flight.
   */
  setOverviewFocus(userId: string | null): void {
    if (userId === this.overviewFocusUserId()) return;
    this.overviewFocusUserId.set(userId);
    this.teamPriorityCandidates.set([]);
    if (!userId || !this.interactionReady()) return;
    const version = this.requestVersion;
    void this.loadTeamPriorityCandidateCards(version, this.teamPriorities())
      .then((cards) => {
        // A later query or another person picked meanwhile owns the pool now.
        if (version === this.requestVersion && this.overviewFocusUserId() === userId) {
          this.teamPriorityCandidates.set(cards);
        }
      })
      .catch(() => undefined);
  }

  /**
   * Every active assignment the overview dock may offer for its person.
   *
   * Priority queues are filter-independent, so their candidate pool must be too. A dedicated team
   * query, or the self query when the dock is on the viewer (the team lens excludes the viewer by
   * definition), keeps the pool stable when a queued card is absent from the visible filtered
   * projection. Pages are exhausted because the Not queued list must be every eligible card.
   *
   * Scoped to the dock's one person, which is what makes exhausting the pages affordable: an
   * unscoped pool paged to a 10,000-card cap at 100 per request.
   */
  private async loadTeamPriorityCandidateCards(
    version: number,
    queues: WorkPriorityQueuesResponse | null,
  ): Promise<WorkQueryResponse["cards"]> {
    if (!this.sockets.online() || this.lens() !== "team" || this.definition().display !== "overview") return [];
    const targetUserId = this.overviewFocusUserId();
    // No readable queue for the dock's person means nothing to offer, so nothing to fetch at all.
    if (!targetUserId || !queues?.queues.some((lane) => lane.target.userId === targetUserId)) return [];
    const laneUserIds = [targetUserId];
    const viewerId = this.auth.user()?.id ?? null;
    const teamUserIds = laneUserIds.filter((userId) => userId !== viewerId);
    const cards: WorkQueryResponse["cards"] = [];
    // One membership set for the whole accumulation. Rebuilding it per page made the dedup O(n²).
    const seen = new Set<string>();
    // The team lens excludes the viewer by definition, so their own lane still needs the my lens.
    const passes: { lens: "team" | "my"; assigneeIds: string[] }[] = [];
    if (teamUserIds.length > 0) passes.push({ lens: "team", assigneeIds: teamUserIds });
    if (viewerId && laneUserIds.includes(viewerId)) passes.push({ lens: "my", assigneeIds: [] });

    for (const pass of passes) {
      if (cards.length >= 10_000) break;
      let cursor: string | undefined;
      do {
        const page = await this.api.post<WorkQueryResponse>("/work/cards/query", {
          lens: pass.lens,
          scope: { allAccessible: true, organisationIds: [], workspaceIds: [], boardIds: [] },
          // The add route rejects completed and archived cards. Keep this projection limited to the
          // exact durable candidate rule instead of inheriting transient page filters.
          filters: { assigneeIds: pass.assigneeIds, labelIds: [], listIds: [], customFieldValues: [], completion: "active" },
          sort: "dueAsc",
          limit: Math.min(500, 10_000 - cards.length),
          includeMetadata: false,
          ...(cursor ? { cursor } : {}),
        });
        if (version !== this.requestVersion) return [];
        for (const card of page.cards) {
          if (seen.has(card.id)) continue;
          seen.add(card.id);
          cards.push(card);
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor && cards.length < 10_000);
    }
    return cards;
  }

  private loadCards(cursor?: string, limit = 100): Promise<WorkQueryResponse> {
    const definition = this.definition();
    return this.api.post<WorkQueryResponse>("/work/cards/query", {
      lens: this.lens(),
      scope: definition.scope,
      filters: definition.filters,
      sort: definition.sort,
      limit,
      includeMetadata: !cursor,
      ...(cursor ? { cursor } : {}),
    });
  }

  private async loadRemainingCards(version: number): Promise<void> {
    if (this.loadingMore() || !this.response().nextCursor) return;
    this.loadingMore.set(true);
    try {
      // A board's "Next" card is only meaningful when every matching lane item is loaded.
      // Keep the first paint small, then use bounded larger pages to converge before enabling drag.
      while (version === this.requestVersion && this.response().nextCursor && this.response().cards.length < 10_000) {
        const cursor = this.response().nextCursor;
        if (!cursor) break;
        const page = await this.loadCards(cursor, Math.min(500, 10_000 - this.response().cards.length));
        if (version !== this.requestVersion) return;
        const current = this.response();
        const seen = new Set(current.cards.map((card) => card.id));
        this.response.set({
          ...page,
          cards: [...current.cards, ...page.cards.filter((card) => !seen.has(card.id))],
          checklistItems: current.checklistItems,
          totals: current.totals,
          separators: current.separators,
          separatorWorkspaceIds: current.separatorWorkspaceIds,
        });
        if (page.nextCursor === cursor) break;
      }
    } finally {
      this.loadingMore.set(false);
    }
  }

  /**
   * Page the whole result set into one value without publishing anything in between.
   *
   * `loadRemainingCards` is the progressive twin of this: correct for the first paint, where the
   * first hundred cards on screen beat a blank page. It is wrong for a background reconcile, which
   * has a complete board already showing — writing the first page over it collapsed the lanes to
   * 100 cards, raised the "loading all matching cards" notice above them, disabled every drop list,
   * and then grew the board back a page at a time. That is the layout jumping around after a drop.
   */
  private async loadAllCards(version: number): Promise<WorkQueryResponse> {
    // Background refreshes preserve the depth the reader already loaded. Replacing a table or
    // calendar with its first page would remove later rows after any realtime edit.
    const exhaustive = displayNeedsEveryCard(this.definition().display);
    const targetCount = exhaustive ? 10_000 : Math.max(100, this.response().cards.length);
    // Each continuation cursor carries the ids already returned, so this walk is inherently
    // sequential: one round trip per bounded page. scheduleRealtimeRefresh scales its
    // debounce with that depth so a burst of events pays for one walk, not one per event.
    const merged = await this.loadCards(undefined, Math.min(500, targetCount));
    const seen = new Set(merged.cards.map((card) => card.id));
    let combined = merged;
    while (version === this.requestVersion && combined.nextCursor && combined.cards.length < targetCount) {
      const cursor = combined.nextCursor;
      const page = await this.loadCards(cursor, Math.min(500, targetCount - combined.cards.length));
      const fresh = page.cards.filter((card) => !seen.has(card.id));
      for (const card of fresh) seen.add(card.id);
      combined = {
        ...page,
        cards: [...combined.cards, ...fresh],
        checklistItems: combined.checklistItems,
        totals: combined.totals,
        separators: combined.separators,
        separatorWorkspaceIds: combined.separatorWorkspaceIds,
      };
      if (page.nextCursor === cursor) break;
    }
    return combined;
  }

  /** Resolves immediately unless a card drag is in flight, in which case it waits for the drop. */
  private whenCardDragIdle(): Promise<void> {
    if (!this.cardDrag.active()) return Promise.resolve();
    return new Promise<void>((resolve) => this.dragIdleWaiters.push(resolve));
  }

  private attachRealtime(): void {
    if (this.realtimeAttached) return;
    this.realtimeAttached = true;
    const socket = this.sockets.connect();
    this.socket = socket;
    const refreshCards = () => this.scheduleRealtimeRefresh(false);
    const refreshCatalog = () => this.scheduleRealtimeRefresh(true);
    // A teammate's change applied mid-drag shifts lanes and rows under the pointer: CDK sorts
    // against the geometry it measured at drag start, so the drop would land one slot off. While a
    // drag is in flight the live patch is skipped and only the refetch is scheduled, which
    // scheduleRealtimeRefresh already holds until the pointer is released. One refetch then
    // converges the whole view, the same way the board's socket bridge recovers.
    const holdForDrag = (): boolean => {
      if (!this.cardDrag.active()) return false;
      refreshCards();
      return true;
    };
    const refreshCardActivity = ({ cardId }: { cardId: string }) => {
      if (holdForDrag()) return;
      // Focused child events carry no card entity, though their API writes already advance
      // cards.updatedAt. Patch the visible row now and let the debounced query reconcile it.
      this.response.update((response) => ({
        ...response,
        cards: response.cards.map((card) => card.id === cardId ? { ...card, updatedAt: new Date() } : card),
      }));
      refreshCards();
    };
    this.detachRealtime = registerSocketHandlers(socket, {
      [SERVER_EVENTS.CARD_UPDATED]: ({ card }) => {
        if (holdForDrag()) return;
        this.patchVisibleCard(card);
        refreshCards();
      },
      [SERVER_EVENTS.CARD_MOVED]: ({ cardId, toListId, position, ...reported }) => {
        if (holdForDrag()) return;
        // Our own drops already moved the row optimistically, so a list change here is someone
        // else's and washes where it lands, as on the board.
        const arrived = this.response().cards.some((card) => card.id === cardId && card.listId !== toListId);
        this.response.update((response) => ({
          ...response,
          // The event carries the persisted clock (read back after the trigger); take it as-is.
          cards: response.cards.map((card) => card.id === cardId
            ? { ...card, listId: toListId, position, updatedAt: new Date(), ...(compactInProgressClock(resolveInProgressClock(card, reported)) as Partial<WorkRow>) }
            : card),
        }));
        if (arrived) this.cardMotion.land([cardId]);
        refreshCards();
      },
      [SERVER_EVENTS.CARD_REBALANCED]: ({ positions }) => {
        if (holdForDrag()) return;
        const positionsById = new Map(positions.map((position) => [position.id, position.position]));
        this.response.update((response) => ({
          ...response,
          cards: response.cards.map((card) => {
            const position = positionsById.get(card.id);
            return position === undefined ? card : { ...card, position };
          }),
        }));
        refreshCards();
      },
      [SERVER_EVENTS.CARD_DELETED]: ({ cardId }) => {
        if (holdForDrag()) return;
        this.response.update((response) => ({
          ...response,
          cards: response.cards.filter((card) => card.id !== cardId),
        }));
        refreshCards();
      },
      [SERVER_EVENTS.CARD_ASSIGNEES_SET]: ({ cardId, assigneeIds }) => {
        if (holdForDrag()) return;
        this.response.update((response) => ({
          ...response,
          cards: response.cards.map((card) => card.id === cardId ? { ...card, assigneeIds } : card),
        }));
        refreshCards();
      },
      [SERVER_EVENTS.CARD_LABELS_SET]: ({ cardId, labelIds }) => {
        if (holdForDrag()) return;
        this.response.update((response) => ({
          ...response,
          cards: response.cards.map((card) => card.id === cardId ? { ...card, labelIds } : card),
        }));
        refreshCards();
      },
      [SERVER_EVENTS.CARD_CREATED]: ({ card }) => {
        // Someone else's new card only appears once the debounced refetch returns, so its wash
        // stays claimable for that round trip. Our own creations need no announcing.
        if (card.createdById !== this.auth.user()?.id) this.cardMotion.land([card.id], NEW_CARD_LANDING_PICKUP_MS);
        refreshCards();
      },
      [SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_CREATED]: refreshCards,
      [SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_UPDATED]: refreshCards,
      [SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_MOVED]: refreshCards,
      [SERVER_EVENTS.GLOBAL_WORK_SEPARATOR_DELETED]: refreshCards,
      // A bare invalidation ping: the queue is an access-filtered projection, so each client refetches
      // it under its own credentials rather than trusting a broadcast payload. Routing it through the
      // ordinary card refresh is what earns the 180 ms debounce, `whenCardDragIdle()` and the
      // hidden-tab queueing for free, and keeps both lanes in one `Promise.all`.
      [SERVER_EVENTS.CARD_PRIORITY_INVALIDATED]: ({ targetUserId }) => {
        // The viewer's own queue is service-owned and converges there; refetching it here would be
        // a second request for the same rows and a second chance for the two copies to disagree.
        if (targetUserId === this.auth.user()?.id && this.lens() !== "team") return;
        // The team lens holds every readable queue (the overview rides teamPriorities), so any
        // target's ping is relevant there; elsewhere only the focused person's queue is on screen.
        if (targetUserId === this.focusedTargetUserId() || this.lens() === "team") refreshCards();
      },
      [SERVER_EVENTS.CARD_VISIBILITY_GRANTED]: refreshCards,
      [SERVER_EVENTS.CARD_VISIBILITY_REVOKED]: refreshCards,
      [SERVER_EVENTS.CARD_CHECKLIST_CREATED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_UPDATED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_MOVED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_REBALANCED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_DELETED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_CREATED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_UPDATED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_MOVED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_REBALANCED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_DELETED]: refreshCardActivity,
      [SERVER_EVENTS.CARD_CUSTOM_FIELD_VALUE_SET]: refreshCards,
      [SERVER_EVENTS.CARD_CUSTOM_FIELD_VALUE_CLEARED]: refreshCards,
      [SERVER_EVENTS.COMMENT_CREATED]: refreshCards,
      [SERVER_EVENTS.COMMENT_UPDATED]: refreshCards,
      [SERVER_EVENTS.COMMENT_DELETED]: refreshCards,
      [SERVER_EVENTS.CARD_ATTACHMENT_CREATED]: refreshCards,
      [SERVER_EVENTS.CARD_ATTACHMENT_DELETED]: refreshCards,
      [SERVER_EVENTS.LIST_CREATED]: refreshCatalog,
      [SERVER_EVENTS.LIST_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.LIST_MOVED]: refreshCatalog,
      [SERVER_EVENTS.LIST_REBALANCED]: refreshCatalog,
      [SERVER_EVENTS.LIST_DELETED]: refreshCatalog,
      [SERVER_EVENTS.CARD_LABEL_CREATED]: refreshCatalog,
      [SERVER_EVENTS.CARD_LABEL_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.CARD_LABEL_MOVED]: refreshCatalog,
      [SERVER_EVENTS.CARD_LABEL_REBALANCED]: refreshCatalog,
      [SERVER_EVENTS.CARD_LABEL_DELETED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_CREATED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_MOVED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_REBALANCED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_DELETED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_CREATED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_MOVED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_REBALANCED]: refreshCatalog,
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_DELETED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_CREATED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_MOVED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_REBALANCED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_DELETED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_MEMBER_ADDED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_MEMBER_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.BOARD_MEMBER_REMOVED]: refreshCatalog,
      [SERVER_EVENTS.WORKSPACE_UPDATED]: ({ workspace }) => {
        this.response.update((response) => ({
          ...response,
          cards: response.cards.map((card) => card.workspaceId === workspace.id
            ? { ...card, key: `${workspace.cardKeyPrefix}-${card.number}` }
            : card),
        }));
        refreshCatalog();
      },
      [SERVER_EVENTS.WORKSPACE_DELETED]: refreshCatalog,
      [SERVER_EVENTS.WORKSPACE_MEMBER_ADDED]: refreshCatalog,
      [SERVER_EVENTS.WORKSPACE_MEMBER_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.WORKSPACE_MEMBER_REMOVED]: refreshCatalog,
      [SERVER_EVENTS.CLIENT_UPDATED]: refreshCatalog,
      [SERVER_EVENTS.CLIENT_USER_ADDED]: refreshCatalog,
      [SERVER_EVENTS.CLIENT_USER_ROLE_CHANGED]: refreshCatalog,
      [SERVER_EVENTS.CLIENT_USER_REMOVED]: refreshCatalog,
      [SERVER_EVENTS.USER_PROFILE_UPDATED]: refreshCatalog,
    });
    socket.on("connect", this.onSocketConnect);
    if (typeof document !== "undefined") {
      this.hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
  }

  private readonly onSocketConnect = () => {
    // Room refs are rejoined by SocketService first. Refetching after reconnect is the final
    // convergence boundary for mutations or access changes missed while disconnected. Like
    // foreground refreshes, this runs quietly against the still-usable loaded projection.
    this.reconciling.set(true);
    this.scheduleRealtimeRefresh(true);
  };

  private readonly onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      this.hiddenAt = Date.now();
      return;
    }
    if (document.visibilityState !== "visible") return;
    const longAbsence = this.hiddenAt !== null && Date.now() - this.hiddenAt >= BACKGROUND_RESYNC_AFTER_MS;
    this.hiddenAt = null;
    // Brief switches keep the live projection. Still flush events deferred while hidden, and
    // recover cached/disconnected views or a long absence that may hide a stalled connection.
    const needsRecovery = !this.socket?.connected || this.cachedAt() !== null || longAbsence;
    if (!this.queuedWhileHidden && !needsRecovery) return;
    this.queuedWhileHidden = false;
    this.reconciling.set(true);
    // Ordinary hidden card events need only the card query. A catalog event already marked
    // realtimeRefreshNeedsCatalog, which scheduleRealtimeRefresh preserves independently.
    this.scheduleRealtimeRefresh(needsRecovery);
  };

  /**
   * Optimistic counterparts to the realtime handlers above, for edits made inside this page.
   *
   * They write the same fields the matching `SERVER_EVENTS.*` handler writes, so the viewer's own
   * echo is a no-op rather than a second, visibly different update. `patchVisibleCard` is shared
   * with CARD_UPDATED for exactly that reason.
   */
  applyCardUpdate(card: VisibleCardPatch): void {
    this.patchVisibleCard(card);
  }

  applyCardAssignees(cardId: string, assigneeIds: string[]): void {
    this.response.update((response) => ({
      ...response,
      cards: response.cards.map((card) => card.id === cardId ? { ...card, assigneeIds } : card),
    }));
  }

  applyCardLabels(cardId: string, labelIds: string[]): void {
    this.response.update((response) => ({
      ...response,
      cards: response.cards.map((card) => card.id === cardId ? { ...card, labelIds } : card),
    }));
  }

  captureCustomFieldWrite(cardId: string, fieldId: string): SettleCustomFieldWrite {
    const scope = this.definition().scope;
    const lens = this.lens();
    const readCard = () => this.response().cards.find((card) => card.id === cardId);
    const previousValues = readCard()?.customFieldValues;
    const previous = previousValues?.find((value) => value.fieldId === fieldId);
    return (value) => {
      const card = readCard();
      // An acknowledged write still belongs to its original projection. A newer field event or
      // query snapshot must not be overwritten after the pending picker overlay is released.
      if (this.destroyRef.destroyed || this.lens() !== lens || this.definition().scope !== scope || !card) return;
      if (card.customFieldValues?.find((current) => current.fieldId === fieldId) !== previous) return;
      // Preserve a newer empty query snapshot after a SET/CLEAR cycle; undefined has no row identity.
      if (previous === undefined && card.customFieldValues !== previousValues) return;
      if (value) this.applyCustomFieldValue(value);
      else this.clearCustomFieldValue(cardId, fieldId);
    };
  }

  applyCustomFieldValue(value: CardCustomFieldValue): void {
    this.response.update((response) => ({
      ...response,
      cards: response.cards.map((card) => card.id === value.cardId ? {
        ...card,
        customFieldValues: [...(card.customFieldValues ?? []).filter((current) => current.fieldId !== value.fieldId), value],
      } : card),
    }));
  }

  clearCustomFieldValue(cardId: string, fieldId: string): void {
    this.response.update((response) => ({
      ...response,
      cards: response.cards.map((card) => card.id === cardId ? {
        ...card,
        customFieldValues: (card.customFieldValues ?? []).filter((value) => value.fieldId !== fieldId),
      } : card),
    }));
  }

  private patchVisibleCard(card: VisibleCardPatch): void {
    this.response.update((response) => ({
      ...response,
      cards: response.cards.map((current) => current.id === card.id ? {
        ...current,
        listId: card.listId,
        boardId: card.boardId,
        title: card.title,
        position: card.position,
        dueDateLocalDate: card.dueDateLocalDate ?? null,
        dueDateSlot: card.dueDateSlot ?? null,
        dueDateTimezone: card.dueDateTimezone ?? null,
        completedAt: card.completedAt ? new Date(card.completedAt) : null,
        archivedAt: card.archivedAt ? new Date(card.archivedAt) : null,
        updatedAt: new Date(card.updatedAt),
      } : current),
    }));
  }

  private scheduleRealtimeRefresh(includeCatalog: boolean): void {
    if (this.destroyed) return;
    this.realtimeRefreshNeedsCatalog ||= includeCatalog;
    if (this.loading()) {
      this.queuedWhileLoading = true;
      return;
    }
    if (this.backgroundRefreshInFlight) {
      // Version invalidation stops the old page walk and prevents its snapshot from overwriting
      // newer socket patches. Wait for that request to settle before starting one replacement;
      // debounce alone allowed a slow connection to run overlapping walks of the entire view.
      if (!this.backgroundRefreshQueued) this.requestVersion += 1;
      this.backgroundRefreshQueued = true;
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      this.queuedWhileHidden = true;
      return;
    }
    if (this.cardDrag.active()) {
      // The viewer's own drop is echoed straight back to them, so without this every drag ended by
      // scheduling a refetch of the board it had just moved a card on. Wait for the pointer.
      this.queuedWhileDragging = true;
      return;
    }
    if (this.realtimeRefreshTimer !== null) clearTimeout(this.realtimeRefreshTimer);
    this.realtimeRefreshTimer = setTimeout(() => {
      this.realtimeRefreshTimer = null;
      const refreshCatalog = this.realtimeRefreshNeedsCatalog || this.queuedWhileHidden;
      this.realtimeRefreshNeedsCatalog = false;
      this.queuedWhileHidden = false;
      void this.reconcileInBackground(refreshCatalog);
    }, this.realtimeRefreshDelay());
  }

  /**
   * A background refresh re-walks every page the reader has loaded (loadAllCards), one sequential
   * request per hundred rows. Scale the debounce with that cost so a busy workspace coalesces a
   * burst of events into one walk of a deep table instead of a walk per event; a single page keeps
   * the quick 180 ms convergence. The row itself is already patched live by the socket event.
   */
  private realtimeRefreshDelay(): number {
    const pages = Math.max(1, Math.ceil(this.response().cards.length / 100));
    return Math.min(REALTIME_REFRESH_MS * pages, REALTIME_REFRESH_MAX_MS);
  }

  private flushQueuedRealtimeRefresh(): void {
    if (!this.queuedWhileLoading) return;
    this.queuedWhileLoading = false;
    this.scheduleRealtimeRefresh(false);
  }

  private async reconcileInBackground(includeCatalog: boolean): Promise<void> {
    // A timer can have been scheduled before a foreground filter query started. Deferring here
    // keeps that query's request version (and its loading cleanup) authoritative until it settles.
    if (this.loading()) {
      this.realtimeRefreshNeedsCatalog ||= includeCatalog;
      this.queuedWhileLoading = true;
      return;
    }
    if (this.destroyed) return;
    if (this.backgroundRefreshInFlight) {
      this.scheduleRealtimeRefresh(includeCatalog);
      return;
    }
    this.backgroundRefreshInFlight = true;
    const version = ++this.requestVersion;
    this.reconciling.set(true);
    try {
      if (includeCatalog) {
        await this.refreshAll(version, { atomicCards: true });
      } else {
        const cardsRequest = this.loadAllCards(version);
        const reconcileTeamPrioritiesRequest = this.loadTeamPriorities();
        const [response, priorities, teamPriorities, priorityCandidateCards] = await Promise.all([
          cardsRequest,
          this.loadPriorities(),
          reconcileTeamPrioritiesRequest,
          reconcileTeamPrioritiesRequest.then((queues) => this.loadTeamPriorityCandidateCards(version, queues)),
        ]);
        if (version !== this.requestVersion) return;
        await this.whenCardDragIdle();
        if (version !== this.requestVersion) return;
        this.response.set(response);
        this.otherPriorities.set(priorities);
        this.teamPriorities.set(teamPriorities);
        this.teamPriorityCandidates.set(priorityCandidateCards);
        this.cachedAt.set(null);
        this.lastSyncedAt.set(new Date().toISOString());
        this.error.set(null);
        this.updateRooms();
        await this.persistCache();
        if (version === this.requestVersion) {
          // Work Done owns a separate query. Publishing a fresh card projection must invalidate it
          // too, otherwise ordinary card events update every Global Work display except History.
          this.reconciliationVersion.update((current) => current + 1);
        }
      }
    } catch {
      // Reconciliation is best-effort. Keep the last successful live or cached projection visible;
      // the socket watchdog, a later event, or the next foreground transition will retry.
    } finally {
      this.backgroundRefreshInFlight = false;
      // A queued replacement invalidated this version so it would not clear the flag by itself,
      // and that replacement may now park behind the hidden-tab or drag gate indefinitely. Clear it
      // here; the replacement raises it again when it actually starts.
      if (version === this.requestVersion || this.backgroundRefreshQueued) this.reconciling.set(false);
      if (this.backgroundRefreshQueued) {
        this.backgroundRefreshQueued = false;
        // A cancelled catalog refresh must not be downgraded to a cards-only refresh by the
        // last event in the burst. Visibility, drag and foreground-query gates still apply.
        this.scheduleRealtimeRefresh(includeCatalog);
      }
    }
  }

  private updateRooms(): void {
    if (!this.realtimeAttached) return;
    const scopedBoards = this.scopedBoards();
    const workspaceIds = new Set(
      scopedBoards
        .map((board) => this.catalog().workspaces.find((workspace) => workspace.id === board.workspaceId))
        .filter((workspace) => workspace?.viewerCanAccessWorkspace)
        .map((workspace) => workspace!.id),
    );
    const desiredRooms = new Map<string, () => () => void>();
    for (const board of scopedBoards) {
      desiredRooms.set(`board:${board.id}`, () => this.sockets.joinBoard(board.id));
    }
    for (const workspaceId of workspaceIds) {
      desiredRooms.set(`workspace:${workspaceId}`, () => this.sockets.joinWorkspace(workspaceId));
    }

    // Retain unchanged refs so a routine card reconcile cannot create a leave/join gap in which a
    // second event is missed. Join additions before releasing removals when the selected scope does
    // change, keeping the page subscribed throughout the transition.
    for (const [key, join] of desiredRooms) {
      if (!this.roomLeaves.has(key)) this.roomLeaves.set(key, join());
    }
    for (const [key, leave] of [...this.roomLeaves]) {
      if (desiredRooms.has(key)) continue;
      leave();
      this.roomLeaves.delete(key);
    }
  }

  private leaveRooms(): void {
    for (const leave of this.roomLeaves.values()) leave();
    this.roomLeaves.clear();
  }

  private async persistCache(): Promise<void> {
    await this.offlineCache.saveGlobalWork(
      this.cacheKey(this.lens()),
      this.definition(),
      this.catalog(),
      this.response(),
      this.savedViews(),
    ).catch(() => undefined);
  }

  private cacheKey(lens: WorkViewLens): string {
    const user = this.auth.user();
    return `${user?.clientId ?? "unknown"}:${user?.id ?? "unknown"}:${lens}`;
  }

  private hasUsableData(): boolean {
    return this.cachedAt() !== null || this.lastSyncedAt() !== null;
  }
}
