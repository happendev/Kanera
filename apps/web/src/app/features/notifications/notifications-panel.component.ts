import { NgOptimizedImage, NgTemplateOutlet } from "@angular/common";
import { CdkTrapFocus } from "@angular/cdk/a11y";
import type { ElementRef} from "@angular/core";
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, viewChild, input } from "@angular/core";
import { Router } from "@angular/router";
import { summariseActivityChange } from "@kanera/shared/activity-summary";
import { DUE_DATE_SLOT_TIMES } from "@kanera/shared/due-date-slots";
import { ACTIVITY_SUMMARY_MESSAGES } from "../../core/i18n/activity-summary.messages";
import { cardPath } from "@kanera/shared/card-links";
import type { WireBoardMemberUser, WireCard, WireCardSummary } from "@kanera/shared/events";
import type { Board, BoardRole, CardLabel, CustomField, List } from "@kanera/shared/schema";
import type { NotificationGroupBy, NotificationRow } from "@kanera/shared/dto";
import { ApiClient, ORGANISATION_SWITCH_NAVIGATOR } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { visibleSignedMediaUrl } from "../../core/media/signed-media-url";
import { NotificationsService, type NotificationFeedMode } from "../../core/notifications/notifications.service";
import { SocketService } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardIconComponent } from "../../shared/board-icon.component";
import { SystemAvatarComponent } from "../../shared/system-avatar.component";
import { EmptyStateComponent } from "../../shared/empty-state.component";
import { attachmentIconClass } from "../../shared/attachment-icons";
import { BodyScrollLockService } from "../../shared/body-scroll-lock.service";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { SearchFieldComponent } from "../../shared/search-field.component";
import { SegmentedComponent, type SegmentedOption } from "../../shared/segmented.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { ToastService } from "../../shared/toast.service";
import { CardActionsMenuPopover } from "../board/card-actions-menu.popover";
import { DatePickerPopover } from "../board/date-picker.popover";
import { dueDateInputValue, dueDateSlotFor, type DueDateSlotSelection } from "../board/due-date.util";
import { openCardDetailInNewTab } from "../board/card-navigation.util";
import { BoardState } from "../board/board-state";
import { DescriptionViewerComponent } from "../board/description-viewer.component";
import { buildCardRows, byCard, byCardAndDay, type ActivityChangeSummary, type NotificationCardRow } from "./notification-clusters";
import { dayGroupLabel, formatDate, formatFeedTime, formatTime } from "../../shared/date-format";
import { addDays, localDateKey } from "../../shared/day-key.util";
import { icu } from "../../core/i18n/icu";
import { AgentIconPipe } from "../../shared/agent-icon.pipe";

interface NotificationGroupView {
  key: string;
  label: string;
  count: number;
  items: NotificationRow[];
  /** Loaded unread rows in the band; a by-day band offers "mark day read" while there are any. */
  unreadIds: string[];
  /** What actually renders: `items` projected onto card rows (card+day in the history tabs). */
  rows: CardRowView[];
  icon: string;
  /** By-board bands only: the board's Tabler icon name, drawn as its `k-board-icon` tile. */
  boardIcon: string | null;
  iconColor: string | null;
  avatarUrl: string | null;
  actorId: string | null;
  workspaceId: string;
}

/**
 * What happened, worded as the card's state rather than as an event, for the notifications Kanera
 * raises itself. The tone carries urgency: late (danger) for overdue, stuck (warning) for a card in
 * progress too long, and the accent for a reminder the reader asked for.
 */
interface RowStatus {
  tone: "late" | "stuck" | "reminder";
  icon: string;
  text: string;
}

/** A card row plus everything the template would otherwise recompute per change-detection pass. */
interface CardRowView extends NotificationCardRow {
  /** Set when the head is one of Kanera's own states; people's rows read as a sentence instead. */
  status: RowStatus | null;
  /** A second, different state on the same card, e.g. "· in progress over 7 days" after "Overdue since 2 Dec". */
  extraStatus: RowStatus | null;
  /** The card's title, or the board's for a notification about the board itself. */
  title: string;
  /** Move date is for overdue rows only, and only where the reader can edit the card. */
  canMoveDate: boolean;
}

const SEARCH_DEBOUNCE_MS = 200;

/** A tab's unread count for its badge: nothing at zero, capped like the bell. */
function tabCount(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count > 99 ? "99+" : String(count);
}

const UNKNOWN_USER = $localize`:Fallback name for a person who no longer exists:Unknown user`;

@Component({
  selector: "k-notifications-panel",
  standalone: true,
  imports: [AgentIconPipe, CdkTrapFocus, NgOptimizedImage, NgTemplateOutlet, AvatarComponent, BoardIconComponent, SystemAvatarComponent, EmptyStateComponent, DescriptionViewerComponent, CardActionsMenuPopover, DatePickerPopover, SearchFieldComponent, SegmentedComponent, TooltipDirective],
  providers: [BoardState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./notifications-panel.component.html",
  styleUrl: "./notifications-panel.component.scss",
  host: {
    "[style.--bell-accent]": "workspaceAccentVar()",
    "(document:keydown.escape)": "onEscape()",
  },
})
export class NotificationsPanelComponent {
  private readonly api = inject(ApiClient);
  private readonly navigateAfterOrganisationSwitch = inject(ORGANISATION_SWITCH_NAVIGATOR);
  private readonly auth = inject(AuthService);
  private readonly notifications = inject(NotificationsService);
  private readonly router = inject(Router);
  private readonly boardState = inject(BoardState);
  private readonly workspaceService = inject(WorkspaceService);
  private readonly sockets = inject(SocketService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly bodyScrollLock = inject(BodyScrollLockService);
  private readonly toasts = inject(ToastService);
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;

  // Hide an attachment thumbnail whose signed token has expired so a stale
  // notification payload shows the paperclip fallback instead of a 404 image.
  visibleThumbUrl(url: string | null | undefined): string | null {
    return visibleSignedMediaUrl(url);
  }

  attachmentIcon(mimeType: string, fileName: string): string {
    return attachmentIconClass(mimeType, fileName);
  }

  readonly open = signal(false);
  /**
   * True when the shell renders this panel's trigger in its sidebar utility row. The panel then
   * paints no fixed button of its own; the shell calls toggle() directly.
   */
  readonly embedded = input(false);

  readonly closing = signal(false);
  readonly items = this.notifications.items;
  readonly unreadCount = this.notifications.unreadCount;
  /** The Unread inbox shows one row per card, so its count (and the bell's) counts cards. */
  readonly unreadCardCount = this.notifications.unreadCardCount;
  readonly includeRead = this.notifications.includeRead;
  readonly feedMode = this.notifications.feedMode;
  readonly agentCounts = this.notifications.agentCounts;
  readonly mentionCounts = this.notifications.mentionCounts;
  /** What "Mark all read" would clear: only the tab's own notifications on the Mentions and Agent tabs. */
  readonly markAllUnreadCount = computed(() => {
    const mode = this.feedMode();
    if (mode === "agent") return this.agentCounts().unread;
    if (mode === "mentions") return this.mentionCounts().unread;
    return this.unreadCount();
  });
  readonly online = this.notifications.online;
  readonly loading = this.notifications.loading;
  readonly loadError = this.notifications.loadError;
  readonly hasMore = this.notifications.hasMore;
  readonly boardFilter = this.notifications.boardFilter;
  readonly userFilter = this.notifications.userFilter;
  readonly groupBy = this.notifications.groupBy;
  readonly searchQuery = this.notifications.searchQuery;
  readonly searchInputValue = signal(this.searchQuery());
  readonly availableBoards = this.workspaceService.notificationBoardOptions;
  // Organisation members remain available even before they have generated a
  // notification. Actual notification actors extend that set with cross-org
  // board guests, which are intentionally absent from workspace membership.
  readonly availableUsers = computed(() => {
    const byId = new Map(this.workspaceService.notificationUserOptions().map((user) => [user.userId, user]));
    for (const actor of this.notifications.notificationUserOptions()) byId.set(actor.userId, actor);
    return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
  });
  // Mention chips in comment previews resolve avatars from this list. The viewer is added because
  // the Mentions tab is mostly chips of them, and a cross-org guest is absent from workspace rosters.
  readonly mentionMembers = computed(() => {
    const me = this.auth.user();
    const users = this.availableUsers();
    if (!me || users.some((user) => user.userId === me.id)) return users;
    return [...users, { userId: me.id, displayName: me.displayName, avatarUrl: me.avatarUrl }];
  });
  readonly drawerBody = viewChild<ElementRef<HTMLElement>>("drawerBody");
  readonly loadMoreSentinel = viewChild<ElementRef<HTMLElement>>("loadMoreSentinel");
  readonly actionsMenuNotificationId = signal<string | null>(null);
  readonly actionsMenuPoint = signal<{ x: number; y: number } | null>(null);
  readonly actionsMenuLoadingNotificationId = signal<string | null>(null);
  // Group keys include their grouping mode (day, board, or user), so collapse
  // state can safely survive feed updates and switching between modes.
  readonly collapsedGroupKeys = signal<ReadonlySet<string>>(new Set());
  /** The row whose Move date picker is open. */
  readonly dateRowKey = signal<string | null>(null);
  /** Rows with a Move date or Snooze write in flight, so a double tap can't send two. */
  readonly busyRowKeys = signal<ReadonlySet<string>>(new Set());
  /**
   * Search and the board, user and grouping menus live behind one Filter button: most opens are
   * "what's new?", and two rows of controls above the first notification pushed it half a screen down.
   */
  readonly filtersOpen = signal(false);

  private infiniteScrollObserver: IntersectionObserver | null = null;
  private drawerWasOffline = false;
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  /** CSS var string for the workspace accent, or null to fall back to --accent. */
  readonly workspaceAccentVar = computed<string | null>(() => {
    const color = this.workspaceService.activeAccentColor();
    // The -accent step where the theme defines one: the raw palette hue is a pale label colour in
    // light (blue is ~2.4:1 on a card), short of the 3:1 the unread dot needs as a graphical mark.
    return color ? `var(--color-${color}-accent, var(--color-${color}))` : null;
  });
  // The service projects `items` onto the active tab's feed (the unread feed is
  // already unread-only and drops rows the moment they're marked read), so the
  // panel renders it verbatim — no local include-read filtering needed.
  readonly displayedItems = this.items;
  readonly showOrganisationContext = computed(() => {
    const user = this.auth.user();
    if ((user?.organisations?.length ?? 1) > 1) return true;

    const activeClientId = user?.activeClientId ?? user?.clientId;
    // A user may belong to one organisation but still receive notifications from a board where
    // they are a cross-organisation guest. Keep the label for that genuinely ambiguous context.
    return !!activeClientId && this.displayedItems().some((notification) => notification.clientId !== activeClientId);
  });
  /** Newest first, the order the row builder needs. */
  private readonly orderedItems = computed(() => [...this.displayedItems()].sort((a, b) => {
    const timeDelta = new Date(b.createdAt as unknown as string).getTime() - new Date(a.createdAt as unknown as string).getTime();
    return timeDelta || b.id.localeCompare(a.id);
  }));
  /**
   * The Unread tab is the inbox: two sections chosen by who caused the notification, one row per card.
   * "From people" keeps the reader's bands (by day unless they chose board, person or organisation),
   * so a busy week of watched cards stays a set of days to work through, each with its own mark-read.
   * The other tabs are history, all bands, with a card's updates split by day.
   */
  readonly isInbox = computed(() => this.feedMode() === "unread");
  private readonly inboxRows = computed(() => this.isInbox()
    ? buildCardRows(this.orderedItems(), this.summariseRow, byCard).map((row) => this.toRowView(row))
    : []);
  readonly peopleRows = computed(() => this.inboxRows().filter((row) => row.section === "people"));
  readonly kaneraRows = computed(() => this.inboxRows().filter((row) => row.section === "kanera"));
  /**
   * "From people" in bands. A card sits in the band of the update it leads with, its latest from a
   * person, and carries its earlier updates with it, so a card commented on today and yesterday is
   * one row under Today rather than one row per day.
   */
  readonly peopleGroups = computed<NotificationGroupView[]>(() => {
    const bands = new Map<string, CardRowView[]>();
    for (const row of this.peopleRows()) {
      const key = this.notifications.groupKey(row.head);
      const rows = bands.get(key);
      if (rows) rows.push(row);
      else bands.set(key, [row]);
    }
    return [...bands.entries()].map(([key, rows]) =>
      this.toGroupView(key, rows.flatMap((row) => row.entries.map((entry) => entry.notification)), rows));
  });
  readonly displayedGroups = computed<NotificationGroupView[]>(() => {
    if (this.isInbox()) return [];
    const groups = new Map<string, NotificationRow[]>();
    for (const notification of this.orderedItems()) {
      const key = this.notifications.groupKey(notification);
      const items = groups.get(key);
      if (items) items.push(notification);
      else groups.set(key, [notification]);
    }
    return [...groups.entries()].map(([key, items]) => this.toGroupView(key, items));
  });
  readonly hasAny = computed(() => this.displayedItems().length > 0);
  readonly selectedBoardFilterFallbackId = computed(() => {
    const boardId = this.boardFilter();
    return boardId && !this.availableBoards().some((board) => board.boardId === boardId) ? boardId : null;
  });
  readonly selectedUserFilterFallbackId = computed(() => {
    const userId = this.userFilter();
    return userId && !this.availableUsers().some((user) => user.userId === userId) ? userId : null;
  });
  // True when a board, user, or search filter is narrowing the list. Drives the toolbar
  // highlight and the filtered empty state, so a user who sees an unread badge
  // but an empty drawer understands a filter is hiding the rest.
  readonly hasActiveFilters = computed(() => Boolean(this.boardFilter() || this.userFilter() || this.searchInputValue().trim()));
  /** The footer says what the list is narrowed to, since the controls themselves are usually tucked away. */
  readonly filterSummary = computed(() => {
    const parts: string[] = [];
    const boardId = this.boardFilter();
    if (boardId) parts.push(this.availableBoards().find((board) => board.boardId === boardId)?.boardName ?? $localize`:Board filter option for a board no longer in the list:Selected board`);
    const userId = this.userFilter();
    if (userId) parts.push(this.availableUsers().find((user) => user.userId === userId)?.displayName ?? $localize`:User filter option for a person no longer in the list:Selected user`);
    const query = this.searchInputValue().trim();
    if (query) parts.push(`“${query}”`);
    return parts.join(" · ");
  });
  readonly hasUnresolvedUnreadMismatch = computed(() =>
    !this.includeRead() && !this.hasActiveFilters() && this.unreadCount() > 0 && this.displayedItems().length === 0,
  );
  readonly offlineTitle = $localize`:Tooltip on a disabled control while offline:You're offline - changes are paused`;

  constructor() {
    this.notifications.initialise();
    effect((onCleanup) => {
      if (!this.open()) return;
      onCleanup(this.bodyScrollLock.acquire());
    });
    effect(() => {
      if (!this.open()) {
        this.drawerWasOffline = false;
        return;
      }
      if (!this.online()) {
        this.drawerWasOffline = true;
        return;
      }
      if (this.drawerWasOffline) {
        this.drawerWasOffline = false;
        void this.loadDrawer();
      }
    });
    effect((onCleanup) => {
      // Re-arm the observer whenever paging changes the rendered groups or a
      // user collapses one. A collapsed feed can leave the sentinel inside the
      // viewport, in which case IntersectionObserver would not cross a new
      // threshold and request the next page on its own. Card+day blocks do the
      // same thing without any user action: a 25-row page can render as a
      // handful of blocks, so paging must be free to fire again immediately.
      this.displayedGroups();
      this.inboxRows();
      this.collapsedGroupKeys();
      const loading = this.loading();
      const body = this.drawerBody()?.nativeElement;
      const sentinel = this.loadMoreSentinel()?.nativeElement;
      if (!this.open() || loading || !body || !sentinel || typeof IntersectionObserver === "undefined") return;

      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) void this.loadMore();
        },
        { root: body, rootMargin: "160px 0px 160px 0px" },
      );
      observer.observe(sentinel);
      this.infiniteScrollObserver = observer;
      onCleanup(() => {
        observer.disconnect();
        if (this.infiniteScrollObserver === observer) this.infiniteScrollObserver = null;
      });
    });
    this.destroyRef.onDestroy(() => {
      if (this.searchDebounceTimer !== null) clearTimeout(this.searchDebounceTimer);
    });
  }

  /** `rows` is given for an inbox band, whose cards are already built; the history tabs build card+day rows. */
  private toGroupView(key: string, items: NotificationRow[], rows?: CardRowView[]): NotificationGroupView {
    const first = items[0]!;
    const activity = first.activity;
    const base = {
      key,
      // Always a *notification* count, taken from the server total where it is known: the bell
      // badge and this header count rows; sidebar board badges count distinct cards, and counting rendered blocks instead
      // would silently under-report a busy card. An inbox band counts what it holds instead: the
      // server's total for the key also takes in Kanera's reminders, which sit in their own section,
      // and cards' earlier updates from other days.
      count: rows ? items.length : this.notifications.groupCount(key) || items.length,
      items,
      unreadIds: items.filter((n) => !n.readAt).map((n) => n.id),
      rows: rows ?? buildCardRows(items, this.summariseRow, byCardAndDay).map((row) => this.toRowView(row)),
      boardIcon: null as string | null,
      iconColor: null as string | null,
      avatarUrl: null as string | null,
      actorId: null as string | null,
      workspaceId: first.workspaceId,
    };
    if (this.groupBy() === "day") {
      // Shared day-key helpers, so this label and the card+day block boundary in
      // notification-clusters.ts can never drift onto different calendar days.
      // No icon: every band is a day here, so a calendar glyph on each one said nothing new.
      return { ...base, label: dayGroupLabel(key.slice("day:".length)), icon: "" };
    }
    if (this.groupBy() === "board") {
      return {
        ...base,
        label: first.boardName ?? first.workspaceName ?? $localize`:Notification group heading when the board and workspace are unknown:Workspace`,
        icon: `ti ti-${first.workspaceIcon || "building"}`,
        boardIcon: first.boardId ? first.boardIcon || "layout-kanban" : null,
        iconColor: first.boardIconColor,
      };
    }
    if (this.groupBy() === "organisation") {
      return { ...base, label: first.orgName, icon: "ti ti-building", avatarUrl: first.orgLogoUrl };
    }
    const isUser = activity?.actorKind === "user";
    const isAgent = activity?.actorKind === "agent";
    return {
      ...base,
      // Agent groups are labelled "<person> via <agent>" so the owner's own actions and their
      // agent's actions never collapse into one group.
      label: isUser
        ? first.actorName ?? UNKNOWN_USER
        : isAgent
          ? $localize`:Notification group heading - a person acting through an AI agent:${first.actorName ?? UNKNOWN_USER}:person: via ${activity.agentName ?? $localize`:Fallback name for an AI agent:AI agent`}:agent:`
          : activity?.actorKind === "apiKey"
            ? first.actorName ?? $localize`:Fallback actor name for a change made with an API key:API key`
            : activity?.actorKind === "support" ? $localize`:Actor name for changes made by Kanera staff:Kanera support` : "Kanera",
      icon: isAgent ? "ti ti-sparkles" : activity?.actorKind === "apiKey" ? "ti ti-api" : activity?.actorKind === "support" ? "ti ti-lifebuoy" : "ti ti-settings-automation",
      // An agent group is still that person's work ("<person> via <agent>"), so it wears their avatar
      // and online dot; the label carries the agent.
      avatarUrl: isUser || isAgent ? first.actorAvatarUrl : null,
      actorId: isUser || isAgent ? activity.actorId : null,
    };
  }

  private toRowView(row: NotificationCardRow): CardRowView {
    const status = this.rowStatus(row.head);
    // Only a state the lead line does not already say: an overdue card that has also sat in progress
    // too long says both, but three "overdue" updates do not repeat themselves.
    const extra = status
      ? row.entries.map((entry) => this.rowStatus(entry.notification)).find((other) => other && other.tone !== status.tone && other.tone !== "reminder") ?? null
      : null;
    return {
      ...row,
      status,
      extraStatus: extra,
      title: row.head.cardTitle ?? row.head.boardName ?? this.untitledCardLabel,
      canMoveDate: row.head.reason === "overdue" && !!row.head.cardId && row.head.viewerRole === "editor" && !row.head.cardArchivedAt,
    };
  }

  /** Kanera's own states, in plain words; null for anything a person did (that reads as a sentence). */
  private rowStatus(n: NotificationRow): RowStatus | null {
    if (n.reason === "overdue") {
      const due = n.cardDueDateLocalDate;
      // "Since" only while the date is actually behind us: a read row in All can outlive a date that
      // was moved into the future, and "Overdue since next Friday" would be nonsense.
      return {
        tone: "late",
        icon: "ti ti-calendar-exclamation",
        text: due && due < localDateKey(new Date())
          ? $localize`:Notification line - the card's due date has passed; date is e.g. 2 Dec:Overdue since ${formatDate(due, "short")}:date:`
          : $localize`:Notification badge:Card is overdue`,
      };
    }
    if (n.reason === "checklist_item_overdue") {
      return {
        tone: "late",
        icon: "ti ti-list-check",
        text: n.checklistItemText
          ? $localize`:Notification line - one of the card's checklist items is past its due date; item is its text:Checklist item overdue: ${n.checklistItemText}:item:`
          : $localize`:Notification line - one of the card's checklist items is past its due date:Checklist item overdue`,
      };
    }
    if (n.reason === "reminder") {
      return { tone: "reminder", icon: "ti ti-alarm", text: $localize`:Notification badge - a reminder you set has fired:Your reminder` };
    }
    if (n.activity?.actorKind === "system" && n.activity.action === "inProgress:tooLong") {
      const days = Number((n.activity.payload as { alertDays?: unknown } | null)?.alertDays) || 0;
      return {
        tone: "stuck",
        icon: "ti ti-progress-alert",
        text: icu($localize`:Notification line - the card has been in its in-progress list longer than the workspace alert:{days, plural, one {In progress over # day} other {In progress over # days}}`, { days }),
      };
    }
    return null;
  }

  /** Bound so `buildCardRows` can precompute each entry's action line without a closure per row. */
  private readonly summariseRow = (row: NotificationRow): ActivityChangeSummary => this.changeSummary(row);

  /**
   * Whose avatar a notification row draws. An agent acts for the person, so it keys on them. An
   * API-key row's actorId is whoever created the key, not the integration that acted, so it keys
   * on the key's name like card activity does; otherwise Trello Sync would wear that person's face.
   */
  notificationAvatarUserId(activity: NotificationRow["activity"]): string | null {
    return activity?.actorKind === "user" || activity?.actorKind === "agent" ? activity.actorId : null;
  }

  /** Where focus came from when the drawer opened, so closing hands it back rather than to <body>. */
  private returnFocusTo: HTMLElement | null = null;

  toggle(): void {
    if (this.open()) {
      this.close();
      return;
    }
    this.returnFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.closing.set(false);
    this.open.set(true);
    if (this.searchDebounceTimer !== null) clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = null;
    this.searchInputValue.set("");
    this.collapsedGroupKeys.set(new Set());
    this.dateRowKey.set(null);
    // openInbox clears every filter, so there is nothing for an open filter row to show.
    this.filtersOpen.set(false);
    void this.notifications.openInbox();
  }

  private loadDrawer(): void {
    void this.notifications.loadFirstPage();
  }

  close(): void {
    if (!this.open() || this.closing()) return;
    this.closeActionsMenu();
    this.dateRowKey.set(null);
    this.closing.set(true);
    setTimeout(() => {
      this.open.set(false);
      this.closing.set(false);
      // Same rule as the Up next drawer: the focus trap leaves focus on a removed node, so the browser
      // drops it on <body> and the next Tab restarts from the top. Hand it back to the opener unless
      // something else took focus deliberately, such as opening a notification's card.
      const target = this.returnFocusTo;
      this.returnFocusTo = null;
      if (target?.isConnected && (document.activeElement === document.body || document.activeElement === null)) {
        target.focus({ preventScroll: true });
      }
    }, 110);
  }

  onEscape(): void {
    // Escape closes the innermost thing first: an open date picker, not the whole drawer under it.
    if (this.dateRowKey()) {
      this.dateRowKey.set(null);
      return;
    }
    if (this.open()) this.close();
  }

  /**
   * Unread / Mentions / Agent / All as a segmented control. The pill treatment is the shared one, so
   * this reads the same as every other switch in the app; `size="sm"` keeps it inside the drawer's
   * dense toolbar grid, which a 36px control would not fit. The Mentions and Agent segments exist only
   * once the viewer has ever received such a notification: nobody should see a tab they cannot fill.
   * Each tab shows its unread count as the control's count badge (no brackets, like every other
   * count in the app), so it is visible from the Unread tab too.
   */
  readonly readFilterOptions = computed<SegmentedOption<NotificationFeedMode>[]>(() => {
    const agentUnread = this.agentCounts().unread;
    const mentionUnread = this.mentionCounts().unread;
    const unreadCards = this.unreadCardCount();
    return [
      {
        id: "unread",
        // The count is of cards, the inbox's rows, so it matches the bell rather than the raw events.
        label: $localize`:Notification filter tab:Unread`,
        count: tabCount(unreadCards),
      },
      ...(this.notifications.hasMentionNotifications()
        ? [{
          id: "mentions" as const,
          label: $localize`:Notification filter tab - where someone @-mentioned you:Mentions`,
          count: tabCount(mentionUnread),
          tooltip: $localize`:Tooltip on the Mentions notification tab:Where someone @-mentioned you`,
        }]
        : []),
      ...(this.notifications.hasAgentNotifications()
        ? [{
          id: "agent" as const,
          label: $localize`:Notification filter tab - what your AI agents did:Agent`,
          count: tabCount(agentUnread),
          tooltip: $localize`:Tooltip on the Agent notification tab:What your AI agents did`,
        }]
        : []),
      { id: "all", label: $localize`:Notification filter tab:All` },
    ];
  });

  /** Mentions and Agent both showing: four tabs no longer fit beside "Mark all read" (see the .is-crowded styles). */
  readonly crowdedToolbar = computed(() => this.readFilterOptions().length > 3);

  async setReadFilter(value: NotificationFeedMode): Promise<void> {
    await this.notifications.setFeedMode(value);
  }

  async setBoardFilter(boardId: string | null): Promise<void> {
    await this.notifications.setBoardFilter(boardId);
  }

  async setUserFilter(userId: string | null): Promise<void> {
    await this.notifications.setUserFilter(userId);
  }

  setSearchQuery(value: string): void {
    this.searchInputValue.set(value);
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    // Clearing applies at once rather than waiting out the debounce: the reader has asked to see
    // everything again, and a lag there reads as the clear button not working. This is why the shared
    // k-search-field can route its clear through the same handler instead of needing its own output.
    if (!value) {
      void this.notifications.setSearchQuery("");
      return;
    }
    this.searchDebounceTimer = setTimeout(() => {
      this.searchDebounceTimer = null;
      void this.notifications.setSearchQuery(value);
    }, SEARCH_DEBOUNCE_MS);
  }

  async setGroupBy(groupBy: NotificationGroupBy): Promise<void> {
    await this.notifications.setGroupBy(groupBy);
  }

  isGroupCollapsed(groupKey: string): boolean {
    return this.collapsedGroupKeys().has(groupKey);
  }

  toggleGroupCollapsed(groupKey: string): void {
    this.collapsedGroupKeys.update((current) => {
      const next = new Set(current);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }

  async clearFilters(): Promise<void> {
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    this.searchInputValue.set("");
    await this.notifications.clearNotificationFilters();
  }

  async refreshNotifications(): Promise<void> {
    await this.notifications.loadFirstPage();
  }

  async loadMore(): Promise<void> {
    if (!this.hasMore() || this.loading()) return;
    await this.notifications.loadMore();
  }

  /**
   * Mentions get a one-tap thumbs-up (which also marks them read) so a ping can be acknowledged
   * without opening the card. Same
   * gate as the card's own reaction button: a comment still exists, the board role can write, and
   * the card is not archived (archived cards are read-only).
   */
  canThumbsUp(notification: NotificationRow): boolean {
    return notification.reason === "mentioned"
      && notification.commentBody !== null
      && notification.viewerRole !== "observer"
      && !notification.cardArchivedAt;
  }

  async toggleThumbsUp(event: Event, notification: NotificationRow): Promise<void> {
    event.stopPropagation();
    await this.notifications.toggleThumbsUp(notification);
  }

  thumbsUpLabel(notification: NotificationRow): string {
    return notification.viewerThumbsUp ? this.removeThumbsUpLabel : this.addThumbsUpLabel;
  }

  /** Opening a row opens its card and clears every update the row holds, not just the one it leads with. */
  async openRow(row: NotificationCardRow, event?: MouseEvent): Promise<void> {
    await this.openNotification(row.head, event, { readIds: row.unreadIds });
  }

  openRowInNewTab(event: MouseEvent, row: NotificationCardRow): void {
    this.openNotificationInNewTab(event, row.head, { readIds: row.unreadIds });
  }

  /**
   * Mark read clears the row and every update on it. A read row (the history tabs only; nothing in the
   * inbox is read) is always a single notification, so its counterpart is a plain mark-unread.
   */
  async toggleRowRead(event: Event, row: NotificationCardRow): Promise<void> {
    event.stopPropagation();
    if (!this.online()) return;
    if (row.unreadIds.length > 0) await this.notifications.markManyRead(row.unreadIds);
    else await this.notifications.markUnread(row.head.id);
  }

  isRowBusy(key: string): boolean {
    return this.busyRowKeys().has(key);
  }

  private setRowBusy(key: string, busy: boolean): void {
    this.busyRowKeys.update((current) => {
      const next = new Set(current);
      if (busy) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  toggleMoveDate(event: Event, row: CardRowView): void {
    event.stopPropagation();
    this.closeActionsMenu();
    this.dateRowKey.update((current) => (current === row.key ? null : row.key));
  }

  moveDateValue(row: CardRowView): string {
    return dueDateInputValue(row.head.cardDueDateLocalDate);
  }

  moveDateSlot(row: CardRowView): DueDateSlotSelection {
    return dueDateSlotFor(row.head.cardDueDateSlot);
  }

  /**
   * Move date: the same write as the card's own due-date field. Once the card has a new date the
   * overdue nudge has been dealt with, so the row is marked read too; nothing else would clear it,
   * because the server only deletes overdue notifications when a card is completed or archived.
   */
  async moveDate(row: CardRowView, value: string, slot: DueDateSlotSelection): Promise<void> {
    const cardId = row.head.cardId;
    this.dateRowKey.set(null);
    if (!cardId || !this.online() || this.isRowBusy(row.key)) return;
    const dueDateLocalDate = value || null;
    this.setRowBusy(row.key, true);
    try {
      await this.api.patch<WireCard>(`/cards/${cardId}`, { dueDateLocalDate, dueDateSlot: dueDateLocalDate ? slot : null });
    } catch {
      this.toasts.error($localize`:Toast when changing a card's due date from the notifications drawer fails:Couldn't change the due date. Try again.`);
      return;
    } finally {
      this.setRowBusy(row.key, false);
    }
    await this.notifications.markManyRead(row.unreadIds);
  }

  /**
   * Snooze 1 day, built on what already exists rather than a server-side snooze (no migration): the
   * row's notifications are marked read, and the reader's own card reminder is set for tomorrow
   * morning, the reminder picker's default. Tomorrow that reminder fires and the card comes back to
   * the inbox as an unread "Your reminder" row.
   *
   * The reminder is written first: if it fails the row stays unread, rather than vanishing with
   * nothing set to bring it back. One reminder per card per person, so a pending reminder that is
   * already due sooner is left alone (it will bring the card back first); a later one is moved up.
   */
  async snooze(event: Event, row: CardRowView): Promise<void> {
    event.stopPropagation();
    const cardId = row.head.cardId;
    if (!cardId || !this.online() || this.isRowBusy(row.key)) return;
    const morning = DUE_DATE_SLOT_TIMES.morning;
    const until = addDays(new Date(), 1);
    until.setHours(morning.hour, morning.minute, 0, 0);
    const pending = this.notifications.reminderFor(cardId);
    const keepPending = !!pending && !pending.firedAt && new Date(pending.remindAt).getTime() <= until.getTime();
    this.setRowBusy(row.key, true);
    try {
      if (!keepPending) await this.notifications.setCardReminder(cardId, until);
    } catch {
      this.toasts.error($localize`Couldn't set the reminder. Try again.`);
      return;
    } finally {
      this.setRowBusy(row.key, false);
    }
    const at = pending && keepPending ? new Date(pending.remindAt) : until;
    this.toasts.success($localize`:Toast; when is e.g. "Tomorrow, 09.00":Reminder set for ${this.reminderWhen(at)}:when:`, "alarm");
    await this.notifications.markManyRead(row.unreadIds);
  }

  /** The reminder popover's wording, so the toast reads the same as setting it from the card. */
  private reminderWhen(at: Date): string {
    const today = new Date();
    if (at.toDateString() === today.toDateString()) return $localize`:Reminder time today; time is e.g. 14.30:Today, ${formatTime(at)}:time:`;
    if (at.toDateString() === addDays(today, 1).toDateString()) return $localize`:Reminder time tomorrow; time is e.g. 14.30:Tomorrow, ${formatTime(at)}:time:`;
    return formatFeedTime(at);
  }

  /** Leaves the drawer for notification settings (the footer link). */
  async openNotificationSettings(event: MouseEvent): Promise<void> {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    await this.router.navigateByUrl("/settings/notifications");
    this.close();
  }

  toggleFilters(): void {
    this.filtersOpen.update((open) => !open);
  }

  async markAllRead(): Promise<void> {
    if (!this.online()) return;
    await this.notifications.markAllRead();
  }

  canMarkGroupRead(group: NotificationGroupView): boolean {
    return group.unreadIds.length > 0;
  }

  /**
   * A band's own "mark read": that band under the current tab and filters, nothing else. In the inbox
   * that is exactly the rows it shows, by id: the server's read-group for the same key would also clear
   * that day's Kanera reminders, listed in their own section below.
   */
  async markGroupRead(group: NotificationGroupView): Promise<void> {
    if (!this.online()) return;
    if (this.isInbox()) {
      await this.notifications.markManyRead(group.unreadIds);
      return;
    }
    await this.notifications.markGroupRead(group.key, group.unreadIds);
  }

  markGroupReadLabel(group: NotificationGroupView): string {
    switch (this.groupBy()) {
      case "board": return this.markBoardReadLabel;
      case "organisation": return this.markOrganisationReadLabel;
      case "user":
        return $localize`:Button on a person's heading in the notifications drawer (grouped by user) - marks every notification from them as read:Mark all from ${group.label}:name: as read`;
      default: return this.markDayReadLabel;
    }
  }

  /**
   * `options.readIds` lets a card+day block mark all of its entries while reusing this one
   * navigation path — the cross-organisation switch and the pretty card URL stay in one place.
   */
  async openNotification(notification: NotificationRow, event?: MouseEvent, options?: { lightboxAttachmentId?: string; readIds?: string[] }): Promise<void> {
    event?.preventDefault();
    if (!notification.readAt && this.online()) {
      void this.notifications.markManyRead(options?.readIds ?? [notification.id]);
    }
    if (notification.clientId !== this.auth.user()?.clientId) {
      this.sockets.pauseForOrganisationSwitch();
      try {
        await this.auth.switchOrg(notification.clientId);
        // The hard navigation creates a new socket in the destination organisation. Reconnecting
        // this shell first would let its old route issue WRONG_ORG requests and reverse the switch.
        this.navigateAfterOrganisationSwitch(this.notificationUrl(notification));
      } catch {
        this.sockets.resumeAfterOrganisationSwitch();
      }
      return;
    }
    if (notification.boardId && notification.cardId && notification.organisationKey && notification.cardKey) {
      await this.router.navigate(["/b", notification.boardId, "c", notification.cardId], {
        queryParams: { cardId: null, lightboxAttachmentId: options?.lightboxAttachmentId ?? null },
        queryParamsHandling: "merge",
        browserUrl: cardPath(notification.organisationKey, notification.cardKey),
      });
      this.close();
    } else if (notification.boardId) {
      await this.router.navigate(["/b", notification.boardId]);
      this.close();
    }
  }

  notificationUrl(notification: NotificationRow): string {
    if (!notification.boardId) return "#";
    if (notification.organisationKey && notification.cardKey) {
      return cardPath(notification.organisationKey, notification.cardKey);
    }
    return `/b/${encodeURIComponent(notification.boardId)}`;
  }

  attachmentImageMarkdown(notification: NotificationRow): string | null {
    const attachment = notification.attachment;
    if (!attachment?.mimeType.startsWith("image/")) return null;
    const src = visibleSignedMediaUrl(attachment.url);
    if (!src) return null;
    return `![${this.markdownAltText(attachment.fileName)}](${src})`;
  }

  async openNotificationAttachmentImage(notification: NotificationRow): Promise<void> {
    const attachment = notification.attachment;
    if (!attachment?.id || !attachment.mimeType.startsWith("image/")) return;
    await this.openNotification(notification, undefined, { lightboxAttachmentId: attachment.id });
  }

  async openBoard(event: Event, notification: NotificationRow): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (!notification.boardId) return;
    if (notification.clientId !== this.auth.user()?.clientId) {
      await this.openNotification(notification);
      return;
    }
    await this.router.navigate(["/b", notification.boardId]);
    this.close();
  }

  openNotificationInNewTab(event: MouseEvent, notification: NotificationRow, options?: { readIds?: string[] }): void {
    if (event.button !== 1 || !notification.boardId) return;
    event.preventDefault();
    event.stopPropagation();
    if (!notification.readAt && this.online()) {
      void this.notifications.markManyRead(options?.readIds ?? [notification.id]);
    }
    if (notification.cardId && notification.organisationKey && notification.cardKey) {
      openCardDetailInNewTab(notification.organisationKey, notification.cardKey);
      return;
    }
    window.open(`/b/${encodeURIComponent(notification.boardId)}`, "_blank", "noopener");
  }

  openBoardInNewTab(event: MouseEvent, notification: NotificationRow): void {
    if (event.button !== 1 || !notification.boardId) return;
    event.preventDefault();
    event.stopPropagation();
    window.open(`/b/${encodeURIComponent(notification.boardId)}`, "_blank", "noopener");
  }

  canShowCardActions(notification: NotificationRow): boolean {
    return Boolean(notification.cardId && notification.boardId && notification.viewerRole && notification.viewerRole !== "observer");
  }

  /** The row's visible actions button: anchors the menu under the button, not at a pointer that a keyboard click doesn't have. */
  openCardActionsFromButton(event: MouseEvent, notification: NotificationRow): void {
    if (this.actionsMenuNotificationId() === notification.id) {
      event.stopPropagation();
      this.closeActionsMenu();
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    void this.openCardActions(event, notification, { x: rect.left, y: rect.bottom });
  }

  async openCardActions(event: MouseEvent, notification: NotificationRow, anchor?: { x: number; y: number }): Promise<void> {
    if (!this.canShowCardActions(notification)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!notification.boardId) return;
    this.actionsMenuLoadingNotificationId.set(notification.id);
    try {
      await this.ensureBoardMenuState(notification);
    } catch {
      return;
    } finally {
      if (this.actionsMenuLoadingNotificationId() === notification.id) this.actionsMenuLoadingNotificationId.set(null);
    }
    this.actionsMenuNotificationId.set(notification.id);
    this.actionsMenuPoint.set(anchor ?? { x: event.clientX, y: event.clientY });
  }

  closeActionsMenu(): void {
    this.actionsMenuNotificationId.set(null);
    this.actionsMenuPoint.set(null);
  }

  private async ensureBoardMenuState(notification: NotificationRow): Promise<void> {
    const boardId = notification.boardId;
    if (!boardId) return;
    const cardId = notification.cardId;
    const hasCurrentCard = cardId ? this.boardState.cards().some((card) => card.id === cardId) : true;
    if (this.boardState.board()?.id === boardId && hasCurrentCard) return;
    const suffix = notification.cardArchivedAt ? "?archived=true" : "";
    const payload = await this.api.post<{
      board: Board;
      lists: List[];
      cards: WireCardSummary[];
      customFields: CustomField[];
      cardLabels: CardLabel[];
      members: WireBoardMemberUser[];
      viewerRole: BoardRole;
      viewerSource?: "board" | "workspace";
    }>(`/boards/${boardId}/open${suffix}`, {});
    this.boardState.hydrate(payload);
  }

  // ── Labels ─────────────────────────────────────────────────────────────────
  // Bound attributes in the template that mix text with values, kept here as whole messages.

  readonly markReadLabel = $localize`:Button label - mark a notification as read:Mark as read`;
  readonly addThumbsUpLabel = $localize`:Button on a mention notification - react to the comment without opening the card:React with thumbs up`;
  readonly removeThumbsUpLabel = $localize`:Button on a mention notification - undo your thumbs-up on the comment:Remove thumbs up`;
  readonly markUnreadLabel = $localize`:Button label - mark a notification as unread:Mark as unread`;
  readonly markDayReadLabel = $localize`:Button on a day heading in the notifications drawer - marks every notification from that day as read:Mark day as read`;
  readonly markBoardReadLabel = $localize`:Button on a board heading in the notifications drawer - marks every notification from that board as read:Mark board as read`;
  readonly markOrganisationReadLabel = $localize`:Button on an organisation heading in the notifications drawer - marks every notification from that organisation as read:Mark organisation as read`;
  readonly markAllReadLabel = $localize`:Tooltip on the Mark all read button:Mark all read`;
  readonly moveDateLabel = $localize`:Button on an overdue notification - pick a new due date for the card:Move date`;
  readonly snoozeTooltip = $localize`:Tooltip on Snooze 1 day in the notifications drawer:Snooze 1 day - marks this read and sets a reminder for tomorrow morning, so the card comes back then`;
  readonly aiAgentLabel = $localize`:Fallback name for an AI agent:AI agent`;
  readonly untitledCardLabel = $localize`:Fallback title for a card without one:Untitled card`;

  readonly bellLabel = computed(() => {
    const count = this.unreadCount();
    return count > 0
      ? icu($localize`:Label on the notifications bell:Notifications ({count} unread)`, { count })
      : $localize`:Label on the notifications bell:Notifications`;
  });

  readonly filteredEmptyText = computed(() => {
    const count = this.unreadCount();
    return count > 0
      ? icu($localize`:Empty state when filters hide every notification:{count, plural, one {# unread notification is hidden by an active filter.} other {# unread notifications are hidden by an active filter.}}`, { count })
      : $localize`:Empty state when filters hide every notification:Try clearing the board or user filter to see more.`;
  });

  openNotificationLabel(n: NotificationRow): string {
    return n.cardId
      ? icu($localize`:Label on a notification link that opens its card:Open card {title}`, { title: n.cardTitle ?? $localize`:Fallback in "Open card ...":notification` })
      : this.openBoardLabel(n.boardName);
  }

  openBoardLabel(boardName: string | null | undefined): string {
    return icu($localize`:Label on a link that opens a board:Open board {board}`, { board: boardName ?? "" });
  }

  openRowLabel(row: NotificationCardRow): string {
    if (row.entries.length < 2) return this.openNotificationLabel(row.head);
    return icu($localize`:Label on a group of notifications about one card:Open card {title} ({count, plural, one {# update} other {# updates}})`, {
      title: row.head.cardTitle ?? $localize`:Fallback in "Open card ...":notification`,
      count: row.entries.length,
    });
  }

  rowReadLabel(row: NotificationCardRow): string {
    return row.unreadIds.length > 0 ? this.markReadLabel : this.markUnreadLabel;
  }

  sectionCountLabel(count: number): string {
    return icu($localize`:Count in a notifications drawer section heading - how many cards it lists:{count, plural, one {# card} other {# cards}}`, { count });
  }

  groupCountLabel(count: number): string {
    return icu($localize`:Count badge on a notification group:{count, plural, one {# notification} other {# notifications}}`, { count });
  }

  agentTooltip(agentName: string | null | undefined, actorName: string | null | undefined): string {
    return agentName
      ? icu($localize`:Tooltip on "via agent" in a notification:Done by {agent} on behalf of {person}`, { agent: agentName, person: actorName ?? "" })
      : icu($localize`:Tooltip on "via agent" in a notification:Done by an AI agent on behalf of {person}`, { person: actorName ?? "" });
  }

  /**
   * Inside a day band the band already states the date, so an older row shows only its clock time.
   * Other groupings mix days in one band and keep the date. The last hour stays relative either way.
   */
  rowTime(value: string | Date): string {
    if (this.groupBy() !== "day" || Date.now() - new Date(value).getTime() < 60 * 60_000) return formatFeedTime(value);
    return formatTime(value);
  }

  /** Delegates to the shared summariser so the drawer and watched-activity push bodies agree. */
  changeSummary(n: NotificationRow): ActivityChangeSummary {
    if (n.reason === "board_member_left") {
      const impact = (n.activity?.payload as { seatImpact?: string } | null)?.seatImpact;
      return { icon: "ti ti-logout", text: $localize`:Notification line after a person's name:left this board`, value: impact === "guest_capacity_freed"
        ? $localize`:Detail on a board-member-left notification:A paid guest seat is now available` : impact === "guest_capacity_retained"
          ? $localize`:Detail on a board-member-left notification:Paid guest capacity remains in use` : undefined };
    }
    return summariseActivityChange(n, ACTIVITY_SUMMARY_MESSAGES);
  }

  private markdownAltText(value: string): string {
    return value.replace(/[\\[\]]/g, "\\$&");
  }
}
