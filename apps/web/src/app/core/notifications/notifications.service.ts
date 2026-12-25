import { Injectable, computed, DestroyRef, effect, inject, signal, type WritableSignal } from "@angular/core";
import type { CardFollowState, NotificationGroupBy, NotificationGroupCountsResponse, NotificationRow, NotificationsPage, NotificationSummaryResponse, WatcherUser, NotificationFeedCounts, WireCardReminder, WireCardReminderListItem } from "@kanera/shared/dto";
import { SERVER_EVENTS, type ServerToClientEvents } from "@kanera/shared/events";
import { ApiClient } from "../api/api.client";
import { AuthService } from "../auth/auth.service";
import { organisationStorageKey, STORAGE_KEYS } from "../browser/browser-contracts";
import { registerSocketHandlers } from "../realtime/socket-handlers";
import { SocketService } from "../realtime/socket.service";
import { MentionSoundService } from "./mention-sound.service";
import { localDateKey, viewerTimeZone } from "../../shared/day-key.util";

const PAGE_SIZE = 25;
const READ_NOTIFICATION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 10,080 minutes
const OFFLINE_LOAD_ERROR = $localize`:Notifications load error while offline:You're offline. Reconnect to refresh notifications.`;
const GENERIC_LOAD_ERROR = $localize`:Notifications load error:Couldn't refresh notifications. Try again in a moment.`;
const ACTIVE_CARD_VIEW_TTL_MS = 15_000;
const ACTIVE_CARD_VIEW_HEARTBEAT_MS = 5_000;
const RECONCILE_DEBOUNCE_MS = 150;
/** Upper bound on waiting for an idle moment before warming the drawer's first page. */
const FEED_PREFETCH_IDLE_TIMEOUT_MS = 5_000;

function storedNotificationGroupBy(clientId: string | null | undefined): NotificationGroupBy {
  const stored = localStorage.getItem(organisationStorageKey(STORAGE_KEYS.NOTIFICATION_GROUP_BY, clientId));
  return stored === "board" || stored === "user" || stored === "day" || stored === "organisation" ? stored : "day";
}

function sameWatcherUsers(a: readonly WatcherUser[], b: readonly WatcherUser[]): boolean {
  return a.length === b.length && a.every((user, index) => {
    const other = b[index]!;
    return user.userId === other.userId && user.displayName === other.displayName && user.avatarUrl === other.avatarUrl;
  });
}

interface ActiveCardViewEntry {
  cardId: string;
  boardId: string;
  userId: string;
  updatedAt: number;
}

export type NotificationFeedMode = "unread" | "mentions" | "agent" | "all";

/**
 * Tabs that list one slice of the inbox, read and unread, each with its own cache, cursor and badge.
 * `matches` must agree with the API's filter for `param`: rows arriving over the socket are routed
 * into these caches client-side.
 */
type FilteredFeedMode = Extract<NotificationFeedMode, "mentions" | "agent">;
const FILTERED_FEEDS: Record<FilteredFeedMode, { param: string; countsPath: string; matches: (notification: NotificationRow) => boolean }> = {
  mentions: { param: "mentionsOnly", countsPath: "/notifications/mention-counts", matches: (n) => n.reason === "mentioned" },
  agent: { param: "agentOnly", countsPath: "/notifications/agent-counts", matches: (n) => n.activity?.actorKind === "agent" },
};
const FILTERED_FEED_MODES = Object.keys(FILTERED_FEEDS) as FilteredFeedMode[];

function isFilteredFeed(mode: NotificationFeedMode): mode is FilteredFeedMode {
  return mode in FILTERED_FEEDS;
}

function emptyFeedSignals<T>(value: () => T): Record<FilteredFeedMode, WritableSignal<T>> {
  return { mentions: signal(value()), agent: signal(value()) };
}

@Injectable({ providedIn: "root" })
export class NotificationsService {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly sockets = inject(SocketService);
  private readonly mentionSound = inject(MentionSoundService);

  readonly items = computed(() => this.feedItems(this.feedMode()));
  readonly unreadCount = signal<number>(0);
  readonly nextCursor = computed(() => {
    const mode = this.feedMode();
    return isFilteredFeed(mode) ? this.filteredNextCursor[mode]() : mode === "all" ? this.allNextCursor() : this.unreadNextCursor();
  });
  readonly hasMore = computed(() => this.nextCursor() !== null);
  readonly loading = signal<boolean>(false);
  readonly loadError = signal<string | null>(null);
  readonly initialised = signal<boolean>(false);
  /**
   * Which drawer tab is active. `unread` and `all` are read-state views; `mentions` is everywhere
   * someone @-mentioned the viewer and `agent` the review queue of everything AI agents did for
   * them (both read and unread). Each filtered tab only exists once such a notification has ever
   * arrived, so a solo user never sees Mentions and people without an agent never see Agent.
   */
  readonly feedMode = signal<NotificationFeedMode>("unread");
  readonly includeRead = computed(() => this.feedMode() !== "unread");
  private readonly feedCounts = emptyFeedSignals<NotificationFeedCounts>(() => ({ total: 0, unread: 0 }));
  readonly agentCounts = this.feedCounts.agent;
  readonly mentionCounts = this.feedCounts.mentions;
  readonly hasAgentNotifications = computed(() => this.agentCounts().total > 0 || this.feedMode() === "agent");
  readonly hasMentionNotifications = computed(() => this.mentionCounts().total > 0 || this.feedMode() === "mentions");
  readonly online = this.sockets.displayedOnline;
  readonly boardUnreadCounts = signal<Record<string, number>>({});
  readonly organisationUnreadCounts = signal<Record<string, number>>({});
  readonly cardUnreadCounts = signal<Record<string, number>>({});
  /**
   * Unread *cards*, not unread notifications: the drawer's Unread inbox shows one row per card, so the
   * bell and the inbox header count what the reader actually has to look at (an overdue nudge and a
   * comment on the same card are one thing to deal with, not two). A notification without a card (a
   * person leaving a board) is its own row, so it counts as one.
   *
   * Derived from the two server-exact counters the service already keeps in step (optimistic writes,
   * socket events and reconciliation all move both), rather than from the loaded feed, which is paged
   * and would under-count. They share the server's visibility rules, so the difference between the
   * total and the per-card sum is exactly the card-less rows; the clamp only covers the instant
   * between two counter updates.
   */
  readonly unreadCardCount = computed(() => {
    let cards = 0;
    let carded = 0;
    for (const count of Object.values(this.cardUnreadCounts())) {
      if (count <= 0) continue;
      cards += 1;
      carded += count;
    }
    return cards + Math.max(0, this.unreadCount() - carded);
  });
  readonly watchedCards = signal<Set<string>>(new Set());
  readonly watchedBoards = signal<Set<string>>(new Set());
  readonly cardWatchers = signal<Record<string, WatcherUser[]>>({});
  readonly boardWatchers = signal<Record<string, WatcherUser[]>>({});
  /** The viewer's own reminder per card id, pending or already fired (until cleared or replaced). */
  readonly cardReminders = signal<Record<string, WireCardReminder>>({});
  /** Key, title and board of each reminded card, from `/reminders`; realtime events carry only the reminder. */
  private readonly reminderCards = signal<Record<string, WireCardReminderListItem["card"]>>({});
  /** Pending reminders soonest first, with their card, for the Home list. */
  readonly upcomingReminders = computed(() => {
    const cards = this.reminderCards();
    return Object.values(this.cardReminders())
      .filter((reminder) => !reminder.firedAt && cards[reminder.cardId])
      .map((reminder) => ({ ...reminder, card: cards[reminder.cardId]! }))
      .sort((a, b) => a.remindAt.localeCompare(b.remindAt) || a.id.localeCompare(b.id));
  });
  private reminderReloadTimer: ReturnType<typeof setTimeout> | null = null;
  readonly notificationUserOptions = signal<WatcherUser[]>([]);
  readonly boardFilter = signal<string | null>(null);
  readonly userFilter = signal<string | null>(null);
  readonly searchQuery = signal("");
  readonly groupBy = signal<NotificationGroupBy>("day");
  readonly groupCounts = signal<Record<string, number>>({});

  private detach: (() => void) | null = null;
  private readonly unreadItems = signal<NotificationRow[]>([]);
  private readonly allItems = signal<NotificationRow[]>([]);
  private readonly filteredItems = emptyFeedSignals<NotificationRow[]>(() => []);
  private readonly unreadNextCursor = signal<string | null>(null);
  private readonly allNextCursor = signal<string | null>(null);
  private readonly filteredNextCursor = emptyFeedSignals<string | null>(() => null);
  private readonly activeCardBoards = signal<Record<string, string>>({});
  private readonly createdCardWatches = new Set<string>();
  private readonly activeCardViewerId = `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private activeCardViewSeq = 0;
  private readonly activeCardReadRequests = new Map<string, { inFlight: boolean; pending: boolean; boardId: string }>();
  private wasOnline = this.online();
  private stateRevision = 0;
  private pendingReadChanges = 0;
  private sessionVersion = 0;
  private readonly countRequests = new Map<string, number>();
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private reconcileReadActiveCards = false;
  private reconcileQueued = false;
  private reconcileInFlight: { revision: number; readActiveCards: boolean; promise: Promise<void> } | null = null;
  private feedLoaded = false;
  private feedPrefetchScheduled = false;
  private userOptionsDirty = false;
  private readonly receivedNotificationIds = new Set<string>();
  private feedRequestVersion = 0;
  private groupRequestVersion = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.teardown());
    this.refreshActiveCardViews();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", (event) => {
        if (event.key === STORAGE_KEYS.ACTIVE_CARD_VIEWS) this.refreshActiveCardViews();
      });
    }

    effect(() => {
      const online = this.online();
      if (!this.initialised()) {
        this.wasOnline = online;
        return;
      }
      if (!online && this.wasOnline) this.invalidateNotificationRequests();
      if (online && !this.wasOnline) this.scheduleRecovery();
      this.wasOnline = online;
    });
  }

  initialise(): void {
    if (this.initialised()) return;
    this.restoreOrganisationPreferences();
    this.refreshActiveCardViews();
    this.initialised.set(true);
    // Initial load and the socket's first connect share a recovery batch. Offline startup still
    // attaches realtime so returning online can restore counts, follows and reminders together.
    this.scheduleRecovery();
    this.attachSocket();
    this.scheduleFeedPrefetch();
  }

  /**
   * Warms the unread cache once per session so the drawer's very first open paints rows with its
   * slide instead of a spinner (later opens reuse the live cache, see openInbox). Idle-time, so it
   * never competes with the route's own boot requests.
   */
  private scheduleFeedPrefetch(): void {
    if (this.feedPrefetchScheduled || typeof window === "undefined") return;
    this.feedPrefetchScheduled = true;
    const session = this.sessionVersion;
    const run = () => {
      if (session === this.sessionVersion) void this.prefetchUnreadFeed();
    };
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: FEED_PREFETCH_IDLE_TIMEOUT_MS });
    else setTimeout(run, RECONCILE_DEBOUNCE_MS * 10);
  }

  /**
   * Deliberately leaves `feedLoaded` false: that flag makes every reconciliation (each read change
   * anywhere in the app) refill the feed, a cost only worth paying once the drawer has been used.
   * Until then the socket handlers keep this cache current and the first open revalidates it.
   */
  private async prefetchUnreadFeed(): Promise<void> {
    if (this.feedLoaded || !this.online() || this.pendingReadChanges > 0) return;
    // openInbox clears filters and any cache built under them, so a filtered prefetch is wasted.
    if (this.feedMode() !== "unread" || this.boardFilter() || this.userFilter() || this.searchQuery()) return;
    const requestVersion = this.feedRequestVersion;
    try {
      const [page, userOptions] = await Promise.all([
        this.fetchNotificationsPage("unread"),
        this.fetchNotificationUserOptions().catch(() => null),
      ]);
      // A real load, filter change, read change, disconnect or sign-out since then owns the feed.
      if (requestVersion !== this.feedRequestVersion || this.feedLoaded) return;
      // Keep anything the socket delivered while the request was in flight.
      const items = this.mergeUniqueById([...this.unreadItems(), ...page.items]).filter((n) => this.isVisibleNotification(n));
      this.setFeed("unread", items, page.nextCursor);
      if (userOptions) this.setNotificationUserOptions(userOptions);
    } catch {
      // A warm-up only: the first open loads the feed normally.
    }
  }

  teardown(): void {
    this.invalidateNotificationRequests();
    this.feedLoaded = false;
    this.feedPrefetchScheduled = false;
    this.userOptionsDirty = false;
    this.sessionVersion += 1;
    this.pendingReadChanges = 0;
    this.receivedNotificationIds.clear();
    this.activeCardReadRequests.clear();
    this.createdCardWatches.clear();
    this.activeCardBoards.set({});
    if (this.reconcileTimer !== null) clearTimeout(this.reconcileTimer);
    this.reconcileTimer = null;
    this.reconcileReadActiveCards = false;
    this.reconcileQueued = false;
    this.reconcileInFlight = null;
    this.detach?.();
    this.detach = null;
    this.initialised.set(false);
    this.feedMode.set("unread");
    this.unreadItems.set([]);
    this.allItems.set([]);
    for (const mode of FILTERED_FEED_MODES) {
      this.filteredItems[mode].set([]);
      this.filteredNextCursor[mode].set(null);
      this.feedCounts[mode].set({ total: 0, unread: 0 });
    }
    this.unreadCount.set(0);
    this.boardUnreadCounts.set({});
    this.organisationUnreadCounts.set({});
    this.cardUnreadCounts.set({});
    this.unreadNextCursor.set(null);
    this.allNextCursor.set(null);
    this.loadError.set(null);
    this.searchQuery.set("");
    this.groupCounts.set({});
    this.watchedCards.set(new Set());
    this.watchedBoards.set(new Set());
    this.cardWatchers.set({});
    this.boardWatchers.set({});
    this.cardReminders.set({});
    this.reminderCards.set({});
    if (this.reminderReloadTimer) clearTimeout(this.reminderReloadTimer);
    this.reminderReloadTimer = null;
    this.notificationUserOptions.set([]);
    this.boardFilter.set(null);
    this.userFilter.set(null);
  }

  private organisationStorageKey(key: Parameters<typeof organisationStorageKey>[0]): string {
    return organisationStorageKey(key, this.auth.user()?.clientId);
  }

  private restoreOrganisationPreferences(): void {
    this.boardFilter.set(localStorage.getItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_BOARD_FILTER)) ?? null);
    this.userFilter.set(localStorage.getItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_USER_FILTER)) ?? null);
    this.groupBy.set(storedNotificationGroupBy(this.auth.user()?.clientId));
  }

  // Request order alone is insufficient: a response started before a read event can arrive last.
  // Guard both the request and the state revision so it cannot resurrect a cleared badge.
  private async refreshCount<T>(path: string, apply: (value: T) => void): Promise<void> {
    const revision = this.stateRevision;
    const version = (this.countRequests.get(path) ?? 0) + 1;
    this.countRequests.set(path, version);
    const duringWrite = this.pendingReadChanges > 0;
    const result = await this.api.get<T>(path);
    if (!duringWrite && this.pendingReadChanges === 0 && revision === this.stateRevision && version === this.countRequests.get(path)) apply(result);
  }

  /**
   * One request for every badge count. If it fails (one count query erroring server side, or an API
   * that predates the endpoint during a deploy), fall back to the per-count endpoints so a single
   * failing count leaves only its own badge stale, as before the counts were combined.
   */
  async refreshSummary(): Promise<void> {
    try {
      await this.refreshCombinedSummary();
    } catch {
      const results = await Promise.allSettled([
        this.refreshUnreadCount(),
        this.refreshFeedCounts(),
        this.refreshOrganisationUnreadCounts(),
        this.refreshBoardUnreadCounts(),
        this.refreshCardUnreadCounts(),
      ]);
      const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failed && results.every((result) => result.status === "rejected")) throw failed.reason;
    }
  }

  private async refreshCombinedSummary(): Promise<void> {
    await this.refreshCount<NotificationSummaryResponse>("/notifications/summary", (summary) => {
      this.unreadCount.set(summary.unreadCount);
      this.organisationUnreadCounts.set(Object.fromEntries(summary.orgUnreadCounts.map((row) => [row.clientId, row.count])));
      this.boardUnreadCounts.set(Object.fromEntries(summary.boardUnreadCounts.map((row) => [row.boardId, row.count])));
      this.cardUnreadCounts.set(Object.fromEntries(summary.cardUnreadCounts.map((row) => [row.cardId, row.count])));
      this.feedCounts.mentions.set({ total: summary.mentionCounts.total ?? 0, unread: summary.mentionCounts.unread ?? 0 });
      this.feedCounts.agent.set({ total: summary.agentCounts.total ?? 0, unread: summary.agentCounts.unread ?? 0 });
    });
  }

  async refreshUnreadCount(): Promise<void> {
    await this.refreshCount<{ count: number }>("/notifications/unread-count", ({ count }) => this.unreadCount.set(count));
  }

  async refreshFeedCounts(): Promise<void> {
    await Promise.all(FILTERED_FEED_MODES.map((mode) =>
      this.refreshCount<NotificationFeedCounts>(FILTERED_FEEDS[mode].countsPath, (counts) =>
        this.feedCounts[mode].set({ total: counts.total ?? 0, unread: counts.unread ?? 0 }))));
  }

  async refreshOrganisationUnreadCounts(): Promise<void> {
    await this.refreshCount<{ clientId: string; count: number }[]>("/notifications/org-unread-counts", (rows) =>
      this.organisationUnreadCounts.set(Object.fromEntries(rows.map((row) => [row.clientId, row.count]))));
  }

  async refreshBoardUnreadCounts(): Promise<void> {
    await this.refreshCount<{ boardId: string; count: number }[]>("/notifications/board-unread-counts", (rows) =>
      this.boardUnreadCounts.set(Object.fromEntries(rows.map((row) => [row.boardId, row.count]))));
  }

  async refreshCardUnreadCounts(): Promise<void> {
    await this.refreshCount<{ cardId: string; count: number }[]>("/notifications/card-unread-counts", (rows) =>
      this.cardUnreadCounts.set(Object.fromEntries(rows.map((row) => [row.cardId, row.count]))));
  }

  private invalidateNotificationRequests(): void {
    this.stateRevision += 1;
    this.feedRequestVersion += 1;
    this.groupRequestVersion += 1;
    this.loading.set(false);
  }

  private scheduleRecovery(): void {
    // The displayed-online effect and socket connect describe the same recovery. A disconnect
    // invalidates the revision, so a genuinely new outage cannot reuse an older in-flight batch.
    if (this.reconcileReadActiveCards) {
      this.scheduleReconciliation(true);
      return;
    }
    if (this.reconcileInFlight?.readActiveCards && this.reconcileInFlight.revision === this.stateRevision) return;
    this.invalidateNotificationRequests();
    this.scheduleReconciliation(true);
  }

  private scheduleReconciliation(readActiveCards = false): void {
    this.reconcileReadActiveCards ||= readActiveCards;
    this.reconcileQueued = true;
    if (this.reconcileTimer !== null) return;
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null;
      if (this.online() && this.pendingReadChanges === 0) this.reconcile();
    }, RECONCILE_DEBOUNCE_MS);
  }

  private reconcile(): void {
    if (this.reconcileInFlight) {
      // Reuse an equivalent snapshot. A mutation during the request changes the revision and
      // leaves one follow-up queued; starting parallel batches would only discard their results.
      if (this.reconcileInFlight.revision === this.stateRevision && (!this.reconcileReadActiveCards || this.reconcileInFlight.readActiveCards)) {
        this.reconcileQueued = false;
        this.reconcileReadActiveCards = false;
      }
      return;
    }
    const session = this.sessionVersion;
    const readActiveCards = this.reconcileReadActiveCards;
    this.reconcileReadActiveCards = false;
    this.reconcileQueued = false;
    const batch = { revision: this.stateRevision, readActiveCards, promise: this.resync(readActiveCards) };
    this.reconcileInFlight = batch;
    void batch.promise.finally(() => {
      if (session !== this.sessionVersion || this.reconcileInFlight !== batch) return;
      this.reconcileInFlight = null;
      if (this.reconcileQueued) this.scheduleReconciliation();
    });
  }

  private async postReadChange(path: string, body: object): Promise<void> {
    this.invalidateNotificationRequests();
    const session = this.sessionVersion;
    this.pendingReadChanges += 1;
    try {
      await this.api.post(path, body);
    } finally {
      if (session === this.sessionVersion) {
        this.pendingReadChanges -= 1;
        this.invalidateNotificationRequests();
        // HTTP success must converge even if the socket echo is lost, or there were no rows left
        // for the server to update (and therefore no echo). Also reconciles unknown paged rows.
        this.scheduleReconciliation();
      }
    }
  }

  async loadFirstPage({ refreshFeedCounts = true, refreshUserOptions = true } = {}): Promise<void> {
    this.feedLoaded = true;
    if (this.pendingReadChanges > 0) return;
    if (!this.online()) {
      this.loading.set(false);
      this.loadError.set(OFFLINE_LOAD_ERROR);
      return;
    }
    this.loading.set(true);
    this.loadError.set(null);
    const mode = this.feedMode();
    const requestVersion = ++this.feedRequestVersion;
    const groupRequestVersion = ++this.groupRequestVersion;
    // Standalone feed loads need Mentions/Agent tab metadata; reconciliation already fetched it.
    // Started alongside the page rather than after it, so the tab labels settle in the same round
    // trip instead of re-rendering the toolbar a second time; refreshCount guards its own staleness.
    if (refreshFeedCounts) void this.refreshFeedCounts().catch(() => undefined);
    try {
      const [page, groupCounts, userOptions] = await Promise.all([
        this.fetchNotificationsPage(mode),
        this.fetchGroupCounts(mode).catch(() => null),
        refreshUserOptions ? this.fetchNotificationUserOptions().catch(() => null) : Promise.resolve(null),
      ]);
      if (requestVersion !== this.feedRequestVersion) return;
      const visibleItems = page.items.filter((n) => this.isVisibleNotification(n));
      this.setFeed(mode, visibleItems, page.nextCursor);
      if (groupCounts && groupRequestVersion === this.groupRequestVersion) this.setGroupCounts(groupCounts);
      if (userOptions) {
        this.setNotificationUserOptions(userOptions);
        this.userOptionsDirty = false;
      }
      this.unreadCount.set(page.unreadCount);
      this.loadError.set(null);
    } catch {
      if (requestVersion !== this.feedRequestVersion) return;
      this.loadError.set(this.online() ? GENERIC_LOAD_ERROR : OFFLINE_LOAD_ERROR);
    } finally {
      if (requestVersion === this.feedRequestVersion) this.loading.set(false);
    }
  }

  async loadMore(): Promise<void> {
    const cursor = this.nextCursor();
    if (!cursor || this.loading() || this.pendingReadChanges > 0) return;
    if (!this.online()) {
      this.loading.set(false);
      this.loadError.set(OFFLINE_LOAD_ERROR);
      return;
    }
    this.loading.set(true);
    this.loadError.set(null);
    const mode = this.feedMode();
    const requestVersion = this.feedRequestVersion;
    try {
      const page = await this.fetchNotificationsPage(mode, cursor);
      if (requestVersion !== this.feedRequestVersion) return;
      // Dedupe defensively: a realtime upsert can land a row that a later page
      // also returns. mergeUniqueById keeps the first (already-displayed) copy,
      // so appended pages never duplicate or reorder rows already on screen.
      const nextItems = this.mergeUniqueById([...this.feedItems(mode), ...page.items]).filter((n) => this.isVisibleNotification(n));
      this.setFeed(mode, nextItems, page.nextCursor);
      this.unreadCount.set(page.unreadCount);
      this.loadError.set(null);
    } catch {
      if (requestVersion !== this.feedRequestVersion) return;
      this.loadError.set(this.online() ? GENERIC_LOAD_ERROR : OFFLINE_LOAD_ERROR);
    } finally {
      if (requestVersion === this.feedRequestVersion) this.loading.set(false);
    }
  }

  async setFeedMode(mode: NotificationFeedMode): Promise<void> {
    if (this.feedMode() === mode) return;
    this.feedMode.set(mode);
    this.groupCounts.set({});
    await this.loadFirstPage();
  }

  /** Two-way Unread/All convenience kept for callers that predate the Agent tab. */
  async setIncludeRead(value: boolean): Promise<void> {
    await this.setFeedMode(value ? "all" : "unread");
  }

  private async fetchNotificationsPage(mode = this.feedMode(), cursor?: string): Promise<NotificationsPage> {
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
    });
    if (mode !== "unread") params.set("includeRead", "true");
    if (isFilteredFeed(mode)) params.set(FILTERED_FEEDS[mode].param, "true");
    if (cursor) params.set("cursor", cursor);
    const boardId = this.boardFilter();
    if (boardId) params.set("boardId", boardId);
    const actorId = this.userFilter();
    if (actorId) params.set("actorId", actorId);
    const q = this.searchQuery().trim();
    if (q) params.set("q", q);
    const path = mode === "unread" ? "/notifications/unread" : "/notifications";
    return this.api.get<NotificationsPage>(`${path}?${params.toString()}`);
  }

  private async fetchGroupCounts(mode = this.feedMode()): Promise<NotificationGroupCountsResponse> {
    const params = new URLSearchParams({
      groupBy: this.groupBy(),
      timeZone: viewerTimeZone(),
    });
    if (mode !== "unread") params.set("includeRead", "true");
    if (isFilteredFeed(mode)) params.set(FILTERED_FEEDS[mode].param, "true");
    const boardId = this.boardFilter();
    if (boardId) params.set("boardId", boardId);
    const actorId = this.userFilter();
    if (actorId) params.set("actorId", actorId);
    const q = this.searchQuery().trim();
    if (q) params.set("q", q);
    return this.api.get<NotificationGroupCountsResponse>(`/notifications/group-counts?${params.toString()}`);
  }

  private fetchNotificationUserOptions(): Promise<WatcherUser[]> {
    return this.api.get<WatcherUser[]>("/notifications/users");
  }

  private setNotificationUserOptions(rows: WatcherUser[]): void {
    if (!Array.isArray(rows)) return;
    const next = [...rows].sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
    // Every drawer open revalidates this list and it is almost always unchanged. A new array still
    // flows into each comment preview's mention members and re-parses its markdown, mid-slide.
    if (sameWatcherUsers(this.notificationUserOptions(), next)) return;
    this.notificationUserOptions.set(next);
  }

  private upsertNotificationUserOption(notification: NotificationRow): void {
    const activity = notification.activity;
    if (activity?.actorKind !== "user" || !activity.actorId || !notification.actorName) return;
    const userId = activity.actorId;
    const displayName = notification.actorName;
    this.notificationUserOptions.update((current) => {
      const next = [
        ...current.filter((option) => option.userId !== userId),
        { userId, displayName, avatarUrl: notification.actorAvatarUrl },
      ];
      return next.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
    });
  }

  async refreshGroupCounts(): Promise<void> {
    if (!this.online()) return;
    const requestVersion = ++this.groupRequestVersion;
    try {
      const response = await this.fetchGroupCounts();
      if (requestVersion === this.groupRequestVersion) this.setGroupCounts(response);
    } catch {
      // Group totals are supporting metadata; retain the last exact values when
      // a refresh fails rather than hiding otherwise usable notifications.
    }
  }

  private setGroupCounts(response: NotificationGroupCountsResponse): void {
    const groups = Array.isArray(response.groups) ? response.groups : [];
    this.groupCounts.set(Object.fromEntries(groups.map((group) => [group.key, group.count])));
  }

  groupCount(key: string): number {
    return this.groupCounts()[key] ?? 0;
  }

  private feedItems(mode: NotificationFeedMode): NotificationRow[] {
    if (isFilteredFeed(mode)) return this.filteredItems[mode]();
    return mode === "all" ? this.allItems() : this.unreadItems();
  }

  private setFeed(mode: NotificationFeedMode, items: NotificationRow[], nextCursor: string | null): void {
    if (isFilteredFeed(mode)) {
      this.filteredItems[mode].set(items.filter(FILTERED_FEEDS[mode].matches));
      this.filteredNextCursor[mode].set(nextCursor);
    } else if (mode === "all") {
      this.allItems.set(items);
      this.allNextCursor.set(nextCursor);
    } else {
      this.unreadItems.set(items.filter((n) => !n.readAt));
      this.unreadNextCursor.set(nextCursor);
    }
  }

  private clearFeeds(): void {
    this.feedRequestVersion += 1;
    this.unreadItems.set([]);
    this.allItems.set([]);
    this.unreadNextCursor.set(null);
    this.allNextCursor.set(null);
    for (const mode of FILTERED_FEED_MODES) {
      this.filteredItems[mode].set([]);
      this.filteredNextCursor[mode].set(null);
    }
    this.groupCounts.set({});
  }

  async setBoardFilter(boardId: string | null): Promise<void> {
    if (this.boardFilter() === boardId) return;
    this.boardFilter.set(boardId);
    if (boardId) {
      localStorage.setItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_BOARD_FILTER), boardId);
    } else {
      localStorage.removeItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_BOARD_FILTER));
    }
    this.clearFeeds();
    await this.loadFirstPage();
  }

  async setUserFilter(userId: string | null): Promise<void> {
    if (this.userFilter() === userId) return;
    this.userFilter.set(userId);
    if (userId) {
      localStorage.setItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_USER_FILTER), userId);
    } else {
      localStorage.removeItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_USER_FILTER));
    }
    this.clearFeeds();
    await this.loadFirstPage();
  }

  async setSearchQuery(query: string): Promise<void> {
    const normalized = query.trim();
    if (this.searchQuery() === normalized) return;
    this.searchQuery.set(normalized);
    this.clearFeeds();
    await this.loadFirstPage();
  }

  async setGroupBy(groupBy: NotificationGroupBy): Promise<void> {
    if (this.groupBy() === groupBy) return;
    this.groupBy.set(groupBy);
    localStorage.setItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_GROUP_BY), groupBy);
    // Grouping does not change the page membership or ordering. Keep every
    // fetched page and refresh only the exact aggregate metadata.
    await this.refreshGroupCounts();
  }

  async openInbox(): Promise<void> {
    const wasFiltered = Boolean(this.boardFilter() || this.userFilter() || this.searchQuery());
    const wasUnreadTab = this.feedMode() === "unread";
    // The global bell represents all unread notifications. A filter from an earlier visit must
    // never make that entry point look empty while the global badge still asks for attention.
    this.boardFilter.set(null);
    this.userFilter.set(null);
    this.searchQuery.set("");
    this.feedMode.set("unread");
    localStorage.removeItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_BOARD_FILTER));
    localStorage.removeItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_USER_FILTER));
    // Stale-while-revalidate. The socket handlers keep every feed cache live while the drawer is
    // closed and reconnects refill them, so the unfiltered unread cache can paint with the drawer's
    // first frame; the load below then corrects it. Clearing it here made every open slide in a
    // spinner and swap the whole list in mid-animation. A filtered cache holds the wrong rows.
    if (wasFiltered) this.clearFeeds();
    // Group totals belong to the tab and filters they were fetched for; rows fall back to their own count.
    else if (!wasUnreadTab) this.groupCounts.set({});
    await this.loadFirstPage();
  }

  async clearNotificationFilters(): Promise<void> {
    const hasChanges = Boolean(this.boardFilter() || this.userFilter() || this.searchQuery());
    if (!hasChanges) return;
    this.boardFilter.set(null);
    this.userFilter.set(null);
    this.searchQuery.set("");
    localStorage.removeItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_BOARD_FILTER));
    localStorage.removeItem(this.organisationStorageKey(STORAGE_KEYS.NOTIFICATION_USER_FILTER));
    this.clearFeeds();
    await this.loadFirstPage();
  }

  groupKey(notification: NotificationRow): string {
    switch (this.groupBy()) {
      case "board":
        return notification.boardId ? `board:${notification.boardId}` : `workspace:${notification.workspaceId}`;
      case "user": {
        const activity = notification.activity;
        if (activity?.actorKind === "user" && activity.actorId) return `user:${activity.actorId}`;
        if (activity?.actorKind === "apiKey") return `apiKey:${activity.apiKeyId ?? activity.apiKeyName ?? "unknown"}`;
        if (activity?.actorKind === "agent") return `agent:${activity.agentGrantId ?? activity.agentName ?? "unknown"}:${activity.actorId ?? ""}`;
        if (activity?.actorKind === "support") return `support:${activity.supportSessionId ?? activity.supportActorEmail ?? "unknown"}`;
        return "system";
      }
      case "organisation":
        return `organisation:${notification.clientId}`;
      case "day":
      default:
        return `day:${this.localDateKey(notification.createdAt)}`;
    }
  }

  private localDateKey(value: string | Date): string {
    return localDateKey(typeof value === "string" ? new Date(value) : value);
  }

  async markRead(id: string): Promise<void> {
    await this.markManyRead([id]);
  }

  /**
   * Marks a set of notifications read in one request.
   *
   * The drawer's card+day blocks mark every entry they hold at once, so a reader who opens a busy
   * card clears the whole burst rather than one row of it.
   */
  async markManyRead(ids: readonly string[]): Promise<void> {
    if (!this.online() || ids.length === 0) return;
    const targets = this.knownNotifications([...ids]).filter((n) => !n.readAt);
    if (targets.length === 0) return;
    const targetIds = targets.map((n) => n.id);
    const optimisticReadAt = new Date().toISOString();
    this.applyReadLocal(targetIds, optimisticReadAt);
    const session = this.sessionVersion;
    try {
      await this.postReadChange(`/notifications/read`, { notificationIds: targetIds });
    } catch {
      if (session !== this.sessionVersion) return;
      // Roll back if the server rejected the update. Per row, the board aggregate must be restored
      // *before* the card aggregate: incrementBoardUnreadCardCount only bumps a board while that
      // card still reads as having no unread rows, which is what makes the board badge count
      // distinct unread cards rather than notifications.
      for (const target of targets) {
        this.upsertNotificationInFeeds({ ...target, readAt: null });
        this.incrementBoardUnreadCardCount(target.boardId, target.cardId);
        this.incrementCardUnreadCount(target.cardId);
      }
      this.unreadCount.update((c) => c + targets.length);
      this.adjustFeedUnread(targets, 1);
    }
  }

  async markUnread(id: string): Promise<void> {
    if (!this.online()) return;
    const target = this.items().find((n) => n.id === id);
    if (!target?.readAt) return;
    const previousReadAt = target.readAt;
    this.applyUnreadLocal([id]);
    const session = this.sessionVersion;
    try {
      await this.postReadChange(`/notifications/unread`, { notificationIds: [id] });
    } catch {
      if (session !== this.sessionVersion) return;
      this.upsertNotificationInFeeds({ ...target, readAt: previousReadAt });
      this.unreadCount.update((c) => Math.max(0, c - 1));
      this.decrementBoardUnreadCardCount(target.boardId, target.cardId);
      this.decrementCardUnreadCount(target.cardId);
      this.adjustFeedUnread([target], -1);
    }
  }

  /**
   * One-tap thumbs-up on the comment a notification is about, so a mention can be acknowledged from
   * the drawer without opening the card. Adding the reaction also marks the notification read: the
   * thumbs-up is the acknowledgement, so leaving it unread would ask for a second click. Removing the
   * reaction leaves read state alone.
   */
  async toggleThumbsUp(notification: NotificationRow): Promise<void> {
    const commentId = notification.activity?.entityId;
    if (!this.online() || !commentId || notification.commentBody === null) return;
    const next = !notification.viewerThumbsUp;
    // Every row about the same comment shows the same state. The server re-sends these rows to every
    // tab once the reaction lands; this is the optimistic copy for the acting tab.
    const apply = (value: boolean) => {
      const patch = (current: NotificationRow[]) => current.map((n) =>
        n.activity?.entityId === commentId && n.commentBody !== null ? { ...n, viewerThumbsUp: value } : n);
      this.allItems.update(patch);
      this.unreadItems.update(patch);
      for (const mode of FILTERED_FEED_MODES) this.filteredItems[mode].update(patch);
    };
    apply(next);
    // Read first: the reaction's `notification:updated` echo carries the row's server read state,
    // and an echo from before the read landed would put the mention back in the Unread tab.
    if (next && !notification.readAt) await this.markRead(notification.id);
    const session = this.sessionVersion;
    try {
      if (next) {
        await this.api.post(`/comments/${commentId}/reactions`, { type: "thumbs_up" });
      } else {
        await this.api.delete(`/comments/${commentId}/reactions/thumbs_up`);
      }
    } catch {
      if (session === this.sessionVersion) apply(!next);
    }
  }

  async markAllRead(): Promise<void> {
    if (!this.online()) return;
    // On the Mentions and Agent tabs, "Mark all read" means the notifications the tab lists, never
    // the rest of the inbox the user hasn't seen yet.
    const mode = this.feedMode();
    if (isFilteredFeed(mode)) return this.markFilteredFeedRead(mode);
    const readAt = new Date().toISOString();
    const unreadIds = this.allKnownNotifications().filter((n) => !n.readAt).map((n) => n.id);
    this.applyReadLocal(unreadIds, readAt);
    this.unreadCount.set(0);
    this.clearFeedUnreadCounts();
    this.boardUnreadCounts.set({});
    this.cardUnreadCounts.set({});
    this.organisationUnreadCounts.set({});
    const session = this.sessionVersion;
    try {
      await this.postReadChange(`/notifications/read-all`, {});
    } catch {
      if (session !== this.sessionVersion) return;
      await this.refreshSummary().catch(() => undefined);
      await this.loadFirstPage({ refreshFeedCounts: false });
    }
  }

  private async markFilteredFeedRead(mode: FilteredFeedMode): Promise<void> {
    const { matches, param } = FILTERED_FEEDS[mode];
    const unreadIds = this.allKnownNotifications().filter((n) => !n.readAt && matches(n)).map((n) => n.id);
    this.applyReadLocal(unreadIds, new Date().toISOString());
    this.feedCounts[mode].update((counts) => ({ ...counts, unread: 0 }));

    const session = this.sessionVersion;
    try {
      await this.postReadChange(`/notifications/read-all`, { [param]: true });
    } catch {
      if (session !== this.sessionVersion) return;
      await this.loadFirstPage().catch(() => undefined);
    }
  }

  /**
   * Clears one drawer band (a day, board, person or organisation). `visibleUnreadIds` is what the band
   * shows, read at once; the server clears the rest of that band under the same tab and filters (rows
   * not paged in yet), and reconciliation catches those up.
   */
  async markGroupRead(key: string, visibleUnreadIds: readonly string[]): Promise<void> {
    if (!this.online()) return;
    this.applyReadLocal([...visibleUnreadIds], new Date().toISOString());
    const mode = this.feedMode();
    const body: Record<string, unknown> = { groupBy: this.groupBy(), key, timeZone: viewerTimeZone() };
    if (isFilteredFeed(mode)) body[FILTERED_FEEDS[mode].param] = true;
    const boardId = this.boardFilter();
    if (boardId) body["boardId"] = boardId;
    const actorId = this.userFilter();
    if (actorId) body["actorId"] = actorId;
    const q = this.searchQuery().trim();
    if (q) body["q"] = q;
    const session = this.sessionVersion;
    try {
      await this.postReadChange(`/notifications/read-group`, body);
    } catch {
      if (session !== this.sessionVersion) return;
      await this.loadFirstPage().catch(() => undefined);
    }
  }

  async markBoardNotificationsRead(boardId: string): Promise<void> {
    if (!this.online()) return;

    const readAt = new Date().toISOString();
    const unreadIds = this.allKnownNotifications()
      .filter((notification) => notification.boardId === boardId && !notification.readAt)
      .map((notification) => notification.id);
    this.applyReadLocal(unreadIds, readAt);
    this.boardUnreadCounts.update((counts) => {
      const { [boardId]: _removed, ...next } = counts;
      return next;
    });

    const session = this.sessionVersion;
    try {
      await this.postReadChange(`/notifications/boards/${boardId}/read`, {});
    } catch {
      if (session !== this.sessionVersion) return;
      if (this.items().length > 0) await this.loadFirstPage().catch(() => undefined);
    }
  }

  async markCardNotificationsRead(cardId: string, boardId: string): Promise<void> {
    if (!this.online()) return;

    const readAt = new Date();
    const hadLoadedItems = this.items().length > 0;
    const knownCardCount = this.cardUnreadCounts()[cardId] ?? 0;
    const loadedUnreadCount = this.allKnownNotifications().filter((n) => n.cardId === cardId && !n.readAt).length;
    const unreadDelta = Math.max(knownCardCount, loadedUnreadCount);
    if (unreadDelta > 0) {
      this.adjustFeedUnread(this.allKnownNotifications().filter((n) => n.cardId === cardId && !n.readAt), -1);
      const markCardRead = (current: NotificationRow[]) =>
        current.map((n) => (n.cardId === cardId && !n.readAt ? { ...n, readAt } : n)).filter((n) => this.isVisibleNotification(n));
      this.allItems.update(markCardRead);
      for (const mode of FILTERED_FEED_MODES) this.filteredItems[mode].update(markCardRead);
      this.unreadItems.update((current) => current.filter((n) => n.cardId !== cardId));
      this.unreadCount.update((count) => Math.max(0, count - unreadDelta));
      this.decrementBoardUnreadCount(boardId);
      this.clearCardUnreadCount(cardId);
    }

    const session = this.sessionVersion;
    try {
      await this.postReadChange(`/notifications/cards/${cardId}/read`, {});
    } catch {
      if (session !== this.sessionVersion) return;
      await this.refreshSummary().catch(() => undefined);
      if (hadLoadedItems) await this.loadFirstPage({ refreshFeedCounts: false }).catch(() => undefined);
    }
  }

  async loadWatchedCards(): Promise<void> {
    const session = this.sessionVersion;
    const rows = await this.api.get<{ cardId: string }[]>("/card-watches");
    if (session !== this.sessionVersion) return;
    const next = new Set(rows.map((r) => r.cardId));
    for (const cardId of this.createdCardWatches) next.add(cardId);
    this.watchedCards.set(next);
  }

  async loadWatchedBoards(): Promise<void> {
    const session = this.sessionVersion;
    const rows = await this.api.get<{ boardId: string }[]>("/board-watches");
    if (session !== this.sessionVersion) return;
    this.watchedBoards.set(new Set(rows.map((r) => r.boardId)));
  }

  async loadCardWatchers(cardId: string): Promise<WatcherUser[]> {
    const session = this.sessionVersion;
    const rows = await this.api.get<WatcherUser[]>(`/cards/${cardId}/watchers`);
    if (session !== this.sessionVersion) return [];
    this.cardWatchers.update((current) => ({ ...current, [cardId]: rows }));
    return rows;
  }

  async loadBoardWatchers(boardId: string): Promise<WatcherUser[]> {
    const session = this.sessionVersion;
    const rows = await this.api.get<WatcherUser[]>(`/boards/${boardId}/watchers`);
    if (session !== this.sessionVersion) return [];
    this.boardWatchers.update((current) => ({ ...current, [boardId]: rows }));
    return rows;
  }

  async loadCardReminders(): Promise<void> {
    const session = this.sessionVersion;
    const rows = await this.api.get<WireCardReminderListItem[]>("/reminders?status=all");
    if (session !== this.sessionVersion) return;
    this.cardReminders.set(Object.fromEntries(rows.map(({ card: _card, ...reminder }) => [reminder.cardId, reminder])));
    this.reminderCards.set(Object.fromEntries(rows.map((row) => [row.cardId, row.card])));
  }

  reminderFor(cardId: string): WireCardReminder | null {
    return this.cardReminders()[cardId] ?? null;
  }

  async setCardReminder(cardId: string, remindAt: Date): Promise<void> {
    const session = this.sessionVersion;
    const state = await this.api.put<CardFollowState>(`/cards/${cardId}/reminder`, { remindAt: remindAt.toISOString() });
    if (session !== this.sessionVersion) return;
    this.applyCardReminder(cardId, state.reminder);
  }

  async clearCardReminder(cardId: string): Promise<void> {
    const session = this.sessionVersion;
    await this.api.delete(`/cards/${cardId}/reminder`);
    if (session !== this.sessionVersion) return;
    this.applyCardReminder(cardId, null);
  }

  private applyCardReminder(cardId: string, reminder: WireCardReminder | null): void {
    this.cardReminders.update((current) => {
      const existing = current[cardId];
      // The REST response and the realtime echo race; never let an older write win.
      if (reminder && existing && existing.id === reminder.id && existing.updatedAt > reminder.updatedAt) return current;
      if (!reminder) {
        if (!existing) return current;
        const { [cardId]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [cardId]: reminder };
    });
    // A reminder set from another tab, an agent or the CLI arrives without its card. Fetch the list
    // once (coalesced) so the Home list can show it; the board alarm needs nothing more.
    if (reminder && !this.reminderCards()[cardId]) this.scheduleReminderReload();
  }

  private scheduleReminderReload(): void {
    if (this.reminderReloadTimer) return;
    this.reminderReloadTimer = setTimeout(() => {
      this.reminderReloadTimer = null;
      void this.loadCardReminders().catch(() => undefined);
    }, 300);
  }

  private applyWatchChange(kind: "card" | "board", id: string, watching: boolean): void {
    const target = kind === "card" ? this.watchedCards : this.watchedBoards;
    if (target().has(id) === watching) return;
    if (kind === "card" && !watching) this.createdCardWatches.delete(id);
    target.update((set) => {
      const next = new Set(set);
      if (watching) next.add(id);
      else next.delete(id);
      return next;
    });
    this.updateWatcherCache(kind, id, watching);
  }

  isWatchingCard(cardId: string): boolean {
    return this.watchedCards().has(cardId);
  }

  isWatchingBoard(boardId: string): boolean {
    return this.watchedBoards().has(boardId);
  }

  cardUnreadCount(cardId: string): number {
    return this.cardUnreadCounts()[cardId] ?? 0;
  }

  beginViewingCard(cardId: string, boardId: string): () => void {
    let active = true;
    const viewId = `${this.activeCardViewerId}:${++this.activeCardViewSeq}`;
    const userId = this.currentUserId();
    if (userId) this.writeActiveCardView(viewId, cardId, boardId, userId);
    this.requestActiveCardRead(cardId, boardId);
    const heartbeat = window.setInterval(() => {
      if (active && userId) this.writeActiveCardView(viewId, cardId, boardId, userId);
    }, ACTIVE_CARD_VIEW_HEARTBEAT_MS);

    return () => {
      if (!active) return;
      active = false;
      window.clearInterval(heartbeat);
      this.removeActiveCardView(viewId);
    };
  }

  watchCreatedCardLocally(cardId: string): void {
    this.createdCardWatches.add(cardId);
    this.watchedCards.update((set) => {
      if (set.has(cardId)) return set;
      const next = new Set(set);
      next.add(cardId);
      return next;
    });
  }

  async toggleCardWatch(cardId: string): Promise<void> {
    if (!this.online()) return;
    const session = this.sessionVersion;
    const watching = this.isWatchingCard(cardId);
    const wasCreatedWatch = this.createdCardWatches.has(cardId);
    if (watching) this.createdCardWatches.delete(cardId);
    this.watchedCards.update((set) => {
      const next = new Set(set);
      if (watching) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
    try {
      if (watching) await this.api.delete(`/cards/${cardId}/watch`);
      else await this.api.put(`/cards/${cardId}/watch`, {});
      if (session !== this.sessionVersion) return;
      this.updateWatcherCache("card", cardId, !watching);
    } catch {
      if (session !== this.sessionVersion) return;
      if (watching && wasCreatedWatch) this.createdCardWatches.add(cardId);
      this.watchedCards.update((set) => {
        const next = new Set(set);
        if (watching) next.add(cardId);
        else next.delete(cardId);
        return next;
      });
    }
  }

  async toggleBoardWatch(boardId: string): Promise<void> {
    if (!this.online()) return;
    const session = this.sessionVersion;
    const watching = this.isWatchingBoard(boardId);
    this.watchedBoards.update((set) => {
      const next = new Set(set);
      if (watching) next.delete(boardId);
      else next.add(boardId);
      return next;
    });
    try {
      if (watching) await this.api.delete(`/boards/${boardId}/watch`);
      else await this.api.put(`/boards/${boardId}/watch`, {});
      if (session !== this.sessionVersion) return;
      this.updateWatcherCache("board", boardId, !watching);
    } catch {
      if (session !== this.sessionVersion) return;
      this.watchedBoards.update((set) => {
        const next = new Set(set);
        if (watching) next.add(boardId);
        else next.delete(boardId);
        return next;
      });
    }
  }

  private updateWatcherCache(kind: "card" | "board", id: string, watching: boolean): void {
    const cache = kind === "card" ? this.cardWatchers : this.boardWatchers;
    cache.update((current) => {
      const rows = current[id];
      if (!rows) return current;
      const nextRows = watching
        ? this.addWatcher(rows)
        : rows.filter((watcher) => watcher.userId !== this.currentUserId());
      return { ...current, [id]: nextRows };
    });
  }

  private currentUserId(): string | null {
    return this.auth.user()?.id ?? null;
  }

  private addWatcher(rows: WatcherUser[]): WatcherUser[] {
    const user = this.auth.user();
    if (!user || rows.some((watcher) => watcher.userId === user.id)) return rows;
    // Keep the open watcher popover faithful to the current profile after a toggle; the API watcher
    // list is not fetched again until the menu is reopened.
    const next = [...rows, { userId: user.id, displayName: user.displayName, avatarUrl: user.avatarUrl }];
    next.sort((a, b) => a.displayName.localeCompare(b.displayName));
    return next;
  }

  private applyReadLocal(ids: string[], readAt: string): void {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const readAtDate = new Date(readAt);
    const affected = this.knownNotifications(ids).filter((n) => !n.readAt);
    // In-place map (no reorder); rows not in a feed reappear on the next fetch.
    const markRead = (current: NotificationRow[]) => current
      .map((n) => (idSet.has(n.id) && !n.readAt ? { ...n, readAt: readAtDate } : n))
      .filter((n) => this.isVisibleNotification(n));
    this.allItems.update(markRead);
    for (const mode of FILTERED_FEED_MODES) this.filteredItems[mode].update(markRead);
    this.unreadItems.update((current) => current.filter((n) => !idSet.has(n.id)));
    for (const row of affected) {
      this.decrementBoardUnreadCardCount(row.boardId, row.cardId);
      this.decrementCardUnreadCount(row.cardId);
    }
    if (affected.length > 0) {
      this.unreadCount.update((c) => Math.max(0, c - affected.length));
      this.adjustFeedUnread(affected, -1);
    }
  }

  private applyUnreadLocal(ids: string[]): void {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const affected = this.knownNotifications(ids).filter((n) => n.readAt).map((n) => ({ ...n, readAt: null }));
    const markUnread = (current: NotificationRow[]) => current.map((n) => (idSet.has(n.id) && n.readAt ? { ...n, readAt: null } : n));
    this.allItems.update(markUnread);
    for (const mode of FILTERED_FEED_MODES) this.filteredItems[mode].update(markUnread);
    for (const row of affected) {
      this.upsertUnreadItem(row);
      this.incrementBoardUnreadCardCount(row.boardId, row.cardId);
      this.incrementCardUnreadCount(row.cardId);
    }
    if (affected.length > 0) {
      this.unreadCount.update((c) => c + affected.length);
      this.adjustFeedUnread(affected, 1);
    }
  }

  /** Moves each filtered tab's unread badge by the rows (just read: -1, just unread: +1) that tab lists. */
  private adjustFeedUnread(rows: NotificationRow[], direction: 1 | -1): void {
    for (const mode of FILTERED_FEED_MODES) {
      const delta = rows.filter(FILTERED_FEEDS[mode].matches).length * direction;
      if (delta !== 0) this.feedCounts[mode].update((counts) => ({ ...counts, unread: Math.max(0, counts.unread + delta) }));
    }
  }

  private clearFeedUnreadCounts(): void {
    for (const mode of FILTERED_FEED_MODES) this.feedCounts[mode].update((counts) => ({ ...counts, unread: 0 }));
  }

  private removeFromFeeds(ids: Set<string>): void {
    const keep = (current: NotificationRow[]) => current.filter((n) => !ids.has(n.id));
    for (const mode of FILTERED_FEED_MODES) this.filteredItems[mode].update(keep);
    this.allItems.update(keep);
    this.unreadItems.update(keep);
  }

  private allKnownNotifications(): NotificationRow[] {
    return this.mergeUniqueById([...this.items(), ...this.unreadItems(), ...this.allItems(), ...FILTERED_FEED_MODES.flatMap((mode) => this.filteredItems[mode]())]);
  }

  private knownNotifications(ids: string[]): NotificationRow[] {
    const idSet = new Set(ids);
    return this.allKnownNotifications().filter((n) => idSet.has(n.id));
  }

  private upsertNotificationInFeeds(notification: NotificationRow): void {
    this.allItems.update((current) => this.upsertNotification(current, notification).filter((n) => this.isVisibleNotification(n)));
    for (const mode of FILTERED_FEED_MODES) {
      if (!FILTERED_FEEDS[mode].matches(notification)) continue;
      this.filteredItems[mode].update((current) => this.upsertNotification(current, notification).filter((n) => this.isVisibleNotification(n)));
    }
    if (notification.readAt) {
      this.unreadItems.update((current) => current.filter((n) => n.id !== notification.id));
    } else {
      this.upsertUnreadItem(notification);
    }
  }

  private upsertUnreadItem(notification: NotificationRow): void {
    if (notification.readAt || !this.isVisibleNotification(notification)) return;
    this.unreadItems.update((current) => this.upsertNotification(current, notification).filter((n) => !n.readAt));
  }

  private upsertNotification(current: NotificationRow[], notification: NotificationRow): NotificationRow[] {
    const without = current.filter((n) => n.id !== notification.id);
    return [notification, ...without];
  }

  private mergeUniqueById(items: NotificationRow[]): NotificationRow[] {
    const seen = new Set<string>();
    return items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  private activeBoardForCard(cardId: string | null): string | null {
    if (!cardId) return null;
    // A crashed sibling tab stops its heartbeat without emitting a storage removal event.
    this.refreshActiveCardViews();
    return this.activeCardBoards()[cardId] ?? null;
  }

  private handleOpenCardNotification(notification: NotificationRow): boolean {
    const activeBoardId = this.activeBoardForCard(notification.cardId);
    if (!notification.cardId || !activeBoardId) return false;
    this.applyReadLocal([notification.id], new Date().toISOString());

    // Open-card suppression is browser-local UX state shared via localStorage.
    // The API still creates the notification because it cannot know which card
    // detail each browser tab is actively showing.
    const readAt = notification.readAt ?? new Date();
    const readNotification = { ...notification, readAt };
    if (this.includeRead() && this.isVisibleNotification(readNotification)) {
      this.upsertNotificationInFeeds(readNotification);
    } else {
      this.removeFromFeeds(new Set([notification.id]));
    }
    this.requestActiveCardRead(notification.cardId, notification.boardId ?? activeBoardId);
    return true;
  }

  private requestActiveCardRead(cardId: string, boardId: string): void {
    const existing = this.activeCardReadRequests.get(cardId);
    if (existing?.inFlight) {
      existing.pending = true;
      existing.boardId = boardId;
      return;
    }

    const state = existing ?? { inFlight: false, pending: false, boardId };
    state.inFlight = true;
    state.pending = false;
    state.boardId = boardId;
    this.activeCardReadRequests.set(cardId, state);

    const session = this.sessionVersion;
    void this.markCardNotificationsRead(cardId, boardId)
      .catch(() => undefined)
      .finally(() => {
        if (session !== this.sessionVersion) return;
        state.inFlight = false;
        if (state.pending) {
          const nextBoardId = state.boardId;
          state.pending = false;
          this.activeCardReadRequests.delete(cardId);
          this.requestActiveCardRead(cardId, nextBoardId);
          return;
        }
        this.activeCardReadRequests.delete(cardId);
      });
  }

  private writeActiveCardView(viewId: string, cardId: string, boardId: string, userId: string): void {
    const now = Date.now();
    const entries = this.readActiveCardViews(now);
    entries[viewId] = { cardId, boardId, userId, updatedAt: now };
    this.persistActiveCardViews(entries);
    this.applyActiveCardViews(entries);
  }

  private removeActiveCardView(viewId: string): void {
    const entries = this.readActiveCardViews();
    delete entries[viewId];
    this.persistActiveCardViews(entries);
    this.applyActiveCardViews(entries);
  }

  private refreshActiveCardViews(): void {
    const entries = this.readActiveCardViews();
    this.applyActiveCardViews(entries);
  }

  private readActiveCardViews(now = Date.now()): Record<string, ActiveCardViewEntry> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_CARD_VIEWS) ?? "{}");
    } catch {
      return {};
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    const entries: Record<string, ActiveCardViewEntry> = {};
    for (const [viewerId, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const entry = value as Partial<ActiveCardViewEntry>;
      if (typeof entry.cardId !== "string" || typeof entry.boardId !== "string" || typeof entry.userId !== "string" || typeof entry.updatedAt !== "number") continue;
      if (now - entry.updatedAt > ACTIVE_CARD_VIEW_TTL_MS) continue;
      entries[viewerId] = { cardId: entry.cardId, boardId: entry.boardId, userId: entry.userId, updatedAt: entry.updatedAt };
    }
    return entries;
  }

  private persistActiveCardViews(entries: Record<string, ActiveCardViewEntry>): void {
    if (Object.keys(entries).length > 0) {
      localStorage.setItem(STORAGE_KEYS.ACTIVE_CARD_VIEWS, JSON.stringify(entries));
    } else {
      localStorage.removeItem(STORAGE_KEYS.ACTIVE_CARD_VIEWS);
    }
  }

  private applyActiveCardViews(entries: Record<string, ActiveCardViewEntry>): void {
    const userId = this.currentUserId();
    if (!userId) {
      this.activeCardBoards.set({});
      return;
    }
    const activeCards: Record<string, string> = {};
    for (const entry of Object.values(entries)) {
      // Open-card auto-read is per recipient. localStorage is shared across
      // sessions on the same browser, so never let another user's open card
      // suppress this user's notification badge for the same card.
      if (entry.userId === userId) activeCards[entry.cardId] = entry.boardId;
    }
    this.activeCardBoards.set(activeCards);
  }

  private async resync(readActiveCards = false): Promise<void> {
    const revision = this.stateRevision;
    await Promise.all([
      this.refreshSummary().catch(() => undefined),
      ...(readActiveCards ? [
        this.loadWatchedCards().catch(() => undefined),
        this.loadWatchedBoards().catch(() => undefined),
        this.loadCardReminders().catch(() => undefined),
      ] : []),
    ]);
    if (readActiveCards && revision === this.stateRevision) {
      // A card opened while offline still counts as viewed once it reconnects, even when the
      // browser's pre-disconnect card counts were empty and no new socket event is delivered.
      this.refreshActiveCardViews();
      for (const [cardId, boardId] of Object.entries(this.activeCardBoards())) this.requestActiveCardRead(cardId, boardId);
    }
    if (revision === this.stateRevision && this.feedLoaded) {
      // Read changes cannot change the available actors. Reconnects refresh those options;
      // every reconciliation still refills the feed and its group counts from server truth.
      await this.loadFirstPage({ refreshFeedCounts: false, refreshUserOptions: readActiveCards || this.userOptionsDirty }).catch(() => undefined);
    }
  }

  private attachSocket(): void {
    const socket = this.sockets.connect();
    const handlers: Partial<ServerToClientEvents> = {
      [SERVER_EVENTS.NOTIFICATION_CREATED]: ({ notification }) => {
        // A delayed/replayed creation cannot undo a later read. Coalesced changes use UPDATED.
        if (this.receivedNotificationIds.has(notification.id) || this.knownNotifications([notification.id])[0]?.readAt) return;
        this.upsertNotificationUserOption(notification);
        if (!notification.readAt && this.handleOpenCardNotification(notification)) {
          return;
        }
        const visible = this.isVisibleNotification(notification);
        const alreadyKnown = this.receivedNotificationIds.has(notification.id) || this.knownNotifications([notification.id]).length > 0;
        // Filtered-out events still need deduplication; they never enter any of the page caches.
        if (this.receivedNotificationIds.size >= 2000) this.receivedNotificationIds.clear();
        this.receivedNotificationIds.add(notification.id);
        if (visible) {
          this.upsertNotificationInFeeds(notification);
        }
        if (!notification.readAt && !alreadyKnown) {
          // Badge counts are global app state, not panel-list state. A board or
          // actor filter can hide the row while the bell/nav counts still need to
          // reflect the incoming user-scoped notification. Board nav badges count
          // distinct unread cards, not notification rows, so a second notification
          // for the same unread card must not make the board look like two cards.
          this.unreadCount.update((c) => c + 1);
          this.incrementBoardUnreadCardCount(notification.boardId, notification.cardId);
          this.incrementCardUnreadCount(notification.cardId);
          // The first mention or agent notification ever is what makes its tab appear, so bump the total too.
          for (const mode of FILTERED_FEED_MODES) {
            if (FILTERED_FEEDS[mode].matches(notification)) this.feedCounts[mode].update((counts) => ({ total: counts.total + 1, unread: counts.unread + 1 }));
          }
        }
        if (visible && !alreadyKnown && !notification.readAt && this.shouldPlayAttentionSound(notification)) {
          // Agent (MCP) work gets its own motif; REST API keys and automations sound like people.
          this.mentionSound.playMention(notification.activity?.actorKind === "agent" ? "agent" : "people");
        }
      },
      [SERVER_EVENTS.NOTIFICATION_UPDATED]: ({ notification }) => {
        this.upsertNotificationUserOption(notification);
        if (!notification.readAt && this.handleOpenCardNotification(notification)) {
          return;
        }
        if (!this.isVisibleNotification(notification)) {
          this.removeFromFeeds(new Set([notification.id]));
          return;
        }
        const previous = this.knownNotifications([notification.id])[0];
        this.upsertNotificationInFeeds(previous ? { ...previous, ...notification } : notification);
      },
      [SERVER_EVENTS.NOTIFICATION_DELETED]: ({ notificationIds }) => {
        this.removeFromFeeds(new Set(notificationIds));
      },
      [SERVER_EVENTS.NOTIFICATION_READ]: ({ notificationIds, readAt }) => {
        this.applyReadLocal(notificationIds, readAt);
      },
      [SERVER_EVENTS.NOTIFICATION_UNREAD]: ({ notificationIds }) => {
        this.applyUnreadLocal(notificationIds);
      },
      [SERVER_EVENTS.NOTIFICATION_ALL_READ]: ({ readAt, notificationIds }) => {
        if (notificationIds) {
          this.applyReadLocal(notificationIds, readAt);
          return;
        }
        // Compatibility with older servers; current events carry the exact changed ids.
        this.applyReadLocal(this.allKnownNotifications().filter((n) => !n.readAt).map((n) => n.id), readAt);
        this.unreadCount.set(0);
        this.clearFeedUnreadCounts();
        this.boardUnreadCounts.set({});
        this.cardUnreadCounts.set({});
        this.organisationUnreadCounts.set({});
      },
    };
    // Socket events invalidate in-flight HTTP snapshots before changing local state. Reconcile
    // after the burst so unloaded rows, relocated cards and every badge converge together.
    // Individual handlers must not fetch counts: the HTTP completion and socket echo share this
    // reconciliation, including sibling tabs that have never loaded the affected rows.
    const guardedHandlers = Object.fromEntries(Object.entries(handlers).map(([event, handler]) => [event, (payload: never) => {
      this.invalidateNotificationRequests();
      // Read-state events leave actor options unchanged. Content changes can add or remove actors.
      if (event === SERVER_EVENTS.NOTIFICATION_CREATED || event === SERVER_EVENTS.NOTIFICATION_UPDATED || event === SERVER_EVENTS.NOTIFICATION_DELETED) {
        this.userOptionsDirty = true;
      }
      handler(payload);
      this.scheduleReconciliation();
    }])) as Partial<ServerToClientEvents>;
    const detachHandlers = registerSocketHandlers(socket, guardedHandlers);
    // Follow state is user-scoped and leaves notification rows untouched, so it skips the
    // notification-request invalidation above. These carry the resulting state, so applying them
    // is idempotent, including the echo of this tab's own write.
    const detachFollowHandlers = registerSocketHandlers(socket, {
      [SERVER_EVENTS.WATCH_CHANGED]: ({ kind, id, watching }) => this.applyWatchChange(kind, id, watching),
      [SERVER_EVENTS.CARD_REMINDER_UPDATED]: ({ reminder }) => this.applyCardReminder(reminder.cardId, reminder),
      [SERVER_EVENTS.CARD_REMINDER_DELETED]: ({ cardId, reminderId }) => {
        if (this.cardReminders()[cardId]?.id === reminderId) this.applyCardReminder(cardId, null);
      },
    });
    // A short socket outage can finish before displayedOnline changes; listen to the actual
    // connection too, otherwise changes missed in that gap never reach an already-open inbox.
    const onConnect = () => {
      // A connection established after a recovery request started may have missed events before
      // joining the user room. Only a snapshot requested after that boundary can close the gap.
      this.invalidateNotificationRequests();
      this.scheduleRecovery();
    };
    const onDisconnect = () => this.invalidateNotificationRequests();
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    this.detach = () => {
      detachHandlers();
      detachFollowHandlers();
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
    };
  }

  private shouldPlayAttentionSound(notification: NotificationRow): boolean {
    // The API uses "assigned" both for direct assignment and for activity on cards
    // already assigned to the viewer. Mentions stay explicit-attention too.
    return notification.reason === "mentioned" || notification.reason === "assigned";
  }

  private isVisibleNotification(notification: NotificationRow): boolean {
    const boardId = this.boardFilter();
    if (boardId && notification.boardId !== boardId) return false;
    const actorId = this.userFilter();
    if (actorId && notification.activity?.actorId !== actorId) return false;
    const query = this.searchQuery().trim().toLocaleLowerCase();
    if (query && !notification.searchMatched) {
      const searchable = [
        notification.boardName,
        notification.listName,
        notification.cardTitle,
        notification.cardKey,
        notification.checklistItemText,
      ];
      if (!searchable.some((value) => value?.toLocaleLowerCase().includes(query))) return false;
    }
    if (!notification.readAt) return true;
    return Date.now() - new Date(notification.createdAt as unknown as string).getTime() <= READ_NOTIFICATION_WINDOW_MS;
  }

  private incrementBoardUnreadCardCount(boardId: string | null, cardId: string | null): void {
    if (!boardId || !cardId || (this.cardUnreadCounts()[cardId] ?? 0) > 0) return;
    this.boardUnreadCounts.update((counts) => ({ ...counts, [boardId]: (counts[boardId] ?? 0) + 1 }));
  }

  private incrementCardUnreadCount(cardId: string | null): void {
    if (!cardId) return;
    this.cardUnreadCounts.update((counts) => ({ ...counts, [cardId]: (counts[cardId] ?? 0) + 1 }));
  }

  private decrementBoardUnreadCardCount(boardId: string | null, cardId: string | null): void {
    if (!boardId || !cardId || (this.cardUnreadCounts()[cardId] ?? 0) > 1) return;
    this.decrementBoardUnreadCount(boardId);
  }

  private decrementBoardUnreadCount(boardId: string | null): void {
    if (!boardId) return;
    this.boardUnreadCounts.update((counts) => {
      const nextCount = Math.max(0, (counts[boardId] ?? 0) - 1);
      if (nextCount > 0) return { ...counts, [boardId]: nextCount };
      const { [boardId]: _removed, ...next } = counts;
      return next;
    });
  }

  private decrementCardUnreadCount(cardId: string | null): void {
    if (!cardId) return;
    this.cardUnreadCounts.update((counts) => {
      const nextCount = Math.max(0, (counts[cardId] ?? 0) - 1);
      if (nextCount > 0) return { ...counts, [cardId]: nextCount };
      const { [cardId]: _removed, ...next } = counts;
      return next;
    });
  }

  private clearCardUnreadCount(cardId: string): void {
    this.cardUnreadCounts.update((counts) => {
      if (!(cardId in counts)) return counts;
      const { [cardId]: _removed, ...next } = counts;
      return next;
    });
  }
}
