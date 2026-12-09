import { CdkDrag, CdkDropList, type CdkDragDrop } from "@angular/cdk/drag-drop";
import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, output, signal, untracked, viewChild } from "@angular/core";
import type {
  WorkCatalogBoard,
  WorkCatalogList,
  WorkCatalogPerson,
  WorkDoneEvent,
  WorkDoneResponse,
  WorkFilters,
  WorkCatalogWorkspace,
  WorkPriorityQueue,
  WorkQueryResponse,
  WorkScope,
} from "@kanera/shared/dto";
import { expandCardSummary, type WireCardSummary } from "@kanera/shared/events";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { CachedViewService } from "../../core/offline/cached-view.service";
import { viewPreferenceKey } from "../../core/browser/browser-contracts";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardIconComponent } from "../../shared/board-icon.component";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { icu } from "../../core/i18n/icu";
import { formatRelativeTime } from "../../shared/date-format";
import { addDays, startOfLocalDay, viewerTimeZone } from "../../shared/day-key.util";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { priorityRankHeat } from "../../shared/priority-rank";
import { StatBarComponent, StatComponent, type StatTone } from "../../shared/stat-bar.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { ActivityWeekGridComponent } from "../../shared/user-profile/activity-week-grid.component";
import { UserProfileCardService } from "../../shared/user-profile/user-profile-card.service";
import { dueDateTimestamp, formatDueDate, isDueSoon, isOverdue } from "../board/due-date.util";
import { isInProgressTooLong, timeInProgressChip, type TimeInProgressChip } from "../board/time-in-progress.util";
import { CardDragCoordinator } from "../board/card-drag-coordinator.service";
import { CARD_DRAG_START_DELAY } from "../board/card-drag-scroll";
import { blockedChipLabel } from "../board/card-relations.util";

/** The per-person sections a viewer can fold. Folding one folds it in every panel at once. */
type OverviewSection = "inProgress" | "recent" | "upNext" | "assigned" | "done" | "completed";
const OVERVIEW_SECTIONS: readonly OverviewSection[] = ["inProgress", "recent", "upNext", "assigned", "done", "completed"];
const COLLAPSED_SECTIONS_KEY = viewPreferenceKey("collapsedSections", "teamOverview");
const HIDE_GUESTS_KEY = viewPreferenceKey("hideGuests", "teamOverview");

function storedHideGuests(): boolean {
  try {
    return localStorage.getItem(HIDE_GUESTS_KEY) !== "false";
  } catch {
    return true;
  }
}

/** Viewer-local and best-effort: private windows and blocked storage simply start expanded. */
function storedCollapsedSections(): ReadonlySet<OverviewSection> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_SECTIONS_KEY) ?? "[]");
    return new Set(Array.isArray(value) ? OVERVIEW_SECTIONS.filter((section) => value.includes(section)) : []);
  } catch {
    return new Set();
  }
}

/**
 * History fetched for the picked teammate's grid: the server's cap (USER_PROFILE_ACTIVITY_MAX_WEEKS,
 * not importable here without zod). The grid shows the latest weeks that fit the panel.
 */
const COMPLETED_HISTORY_WEEKS = 53;

/** How far back "recently active" and "done" look. Matches Work done's default 7-day preset. */
const OVERVIEW_ACTIVITY_DAYS = 7;
const IN_PROGRESS_LIMIT = 5;
const RECENT_LIMIT = 3;
const ASSIGNED_LIMIT = 5;
const DONE_LIMIT = 3;
const UNOWNED_LIMIT = 5;
/** The server's cap on one queue (MAX_UP_NEXT_ENTRIES); a full queue takes no more drops. */
const UP_NEXT_MAX_ENTRIES = 50;
/** The summary sections whose "+N more" unfolds the rest in place (see expandedSections). */
type ExpandableSection = "inProgress" | "assigned";
/** A drill-down lists more than a summary section, but still hands off to the board past this. */
const DRILL_DOWN_LIMIT = 12;

type DueTone = "overdue" | "soon" | "muted";

/**
 * One card line: title, then board · list, then its chips on their own line so a long title or board
 * name never squeezes the due date or time away (and vice versa).
 */
type OverviewRow = {
  card: WireCardSummary;
  boardName: string;
  /** Raw icon name and colour token, for `k-board-icon`. */
  boardIcon: string | null;
  boardColor: string | null;
  listName: string;
  /** The list's icon class and `--color-*` hue for its list-chip; null hue is the neutral pill. */
  listIconClass: string;
  listColor: string | null;
  /** Tracked time in progress: running (accent), past its workspace alert (amber) or stopped (muted). */
  time: TimeInProgressChip | null;
  due: { text: string; tone: DueTone } | null;
  /** Tooltip for the Blocked chip while the card waits on an open card; null otherwise. */
  blocked: string | null;
  /** What the person did and when ("Moved 2h ago", "Done yesterday"), for activity-derived rows. */
  note: string | null;
  /** Its place in this person's Up next, leading the row inside the Up next section itself. */
  rank?: number;
  /** The queue entry behind a row of the Up next section, which it can be dragged to reorder. */
  priorityId?: string;
  /**
   * An Up next row this viewer may not move or remove: its card sits in a workspace they do not
   * administer for this person (the server's per-card check), or the queue is read-only right now.
   */
  locked?: boolean;
  /** The same place, trailing the title in the other sections, so a queued card says so wherever it shows. */
  queueRank?: number;
};

/** The person stats double as toggles: each opens that set of cards in place of the summary. */
export type OverviewStat = "open" | "inProgress" | "overdue" | "done";

/** `aging`: some of the count is past its workspace's alert, shown as an hourglass beside the number. */
type StatItem = { key: OverviewStat; label: string; value: number; tone: StatTone; aging: boolean; tooltip: string };

type PersonOverview = {
  person: WorkCatalogPerson;
  open: number;
  inProgress: number;
  /** In-progress cards whose current stint is past their workspace's alert. */
  inProgressTooLong: number;
  overdue: number;
  done: number;
  stats: StatItem[];
  lastActiveAt: string | null;
  inProgressRows: OverviewRow[];
  /** Cards past the summary's limit; still counted while expanded, so the fold-back button shows. */
  inProgressMore: number;
  inProgressExpanded: boolean;
  recent: OverviewRow[];
  /** null when this viewer may not read the person's queue; the section is then omitted. */
  /**
   * `canEdit` is the queue's own write scope: workspace admins may curate a teammate's queue even
   * when none of its cards are visible to them, so "hidden" alone never decides whether Edit shows.
   */
  upNext: { rows: OverviewRow[]; total: number; hidden: number; canEdit: boolean; editable: boolean } | null;
  assigned: OverviewRow[];
  assignedMore: number;
  assignedTotal: number;
  assignedExpanded: boolean;
  doneRows: OverviewRow[];
  /** The selected stat's cards, replacing the summary sections; null when none is selected. */
  drillDown: { stat: OverviewStat; label: string; icon: string; tone: string; rows: OverviewRow[]; more: number; empty: string } | null;
};

/** What an overview row carries into a drop: a card to queue, or a queued entry to reorder. */
type OverviewDragData =
  | { kind: "card"; card: WireCardSummary }
  | { kind: "priority"; priorityId: string; card: WireCardSummary };

type QueueAnchor = { afterId?: string | null; beforeId?: string | null };

type TouchVerb = "moved" | "created" | "ticked";
/** A person's own action on a card, reduced to what the overview needs. */
type Touch = { at: string; verb: TouchVerb };

/**
 * Team Cards' manager overview: one panel per teammate answering "what are they busy with, and what
 * is next for them" without opening each person's board in turn.
 *
 * Each section is a different, named signal:
 * - "In progress" is their open cards in the workspace's *in-progress* lists, longest-running first,
 *   each with its time in progress. This is declared workflow state, so a card nobody touched for a
 *   week still shows (with a week on its clock), which is exactly what a manager needs to see.
 * - "Recently active" is the person's *own* recent activity (moves, new cards, checklist ticks) on
 *   open cards outside those lists — review hand-offs, triage. Activity by anyone else (a manager
 *   re-triaging, an agent) does not count, or the panel would report someone else's work as theirs.
 * - "Up next" is the head of their curated queue, when this viewer may read it.
 * - "Assigned" is the rest of their open cards, soonest due first, because most of a person's
 *   agenda is never queued.
 * - The stats (Open, In progress, Overdue, Done 7d) are toggles: selecting one swaps the summary
 *   for that whole set of cards, and selecting it again returns to the summary.
 *
 * The card-derived sections follow the page's scope, search and filters; the queue does not, for
 * the same reason as the lanes display (rank must not lie because a filter hides a card), so its
 * numbers are the person's true ranks.
 *
 * My Cards shows the same panel for the viewer alone (`lens="my"`): no person strip, no unowned
 * panel (nobody to hand work out to), activity read through the My lens, and copy that says "you".
 */
@Component({
  selector: "k-team-overview",
  standalone: true,
  imports: [ActivityWeekGridComponent, CdkDrag, CdkDropList, AvatarComponent, BoardIconComponent, NgTemplateOutlet, StatBarComponent, StatComponent, TooltipDirective],
  templateUrl: "./team-overview.component.html",
  styleUrl: "./team-overview.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamOverviewComponent {
  protected readonly cardDrag = inject(CardDragCoordinator);
  protected readonly dragStartDelay = CARD_DRAG_START_DELAY;
  protected readonly completedHistoryWeeks = COMPLETED_HISTORY_WEEKS;
  readonly queueDropTargets = input<string[]>([]);
  readonly queueDraggableCardIds = input<ReadonlySet<string>>(new Set());

  private readonly api = inject(ApiClient);
  private readonly queries = inject(CachedViewService);
  private readonly clock = inject(MinuteClockService);
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;
  protected readonly rankHeat = priorityRankHeat;

  /** "my" is the viewer's own overview on My Cards; see the class comment. */
  readonly lens = input<"my" | "team">("team");
  readonly solo = computed(() => this.lens() === "my");

  /* Section tooltips speak about the person: "their" on Team Cards, "your" on My Cards. */
  readonly recentTooltip = computed(() => this.solo()
    ? $localize`:My overview section tooltip:Other open cards you moved, created or ticked items on in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`
    : $localize`:Team overview section tooltip:Other open cards they moved, created or ticked items on in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`);
  readonly inProgressTooltip = computed(() => this.solo()
    ? $localize`:My overview section tooltip:Your open cards in In progress lists, longest time in progress first`
    : $localize`:Team overview section tooltip:Their open cards in In progress lists, longest time in progress first`);
  readonly assignedTooltip = computed(() => this.solo()
    ? $localize`:My overview section tooltip:Your other open cards, soonest due first`
    : $localize`:Team overview section tooltip:Their other open cards, soonest due first`);

  readonly people = input<WorkCatalogPerson[]>([]);
  /** People connected only through guest access by either side, resolved within the page's scope. */
  readonly guestUserIds = input<string[]>([]);
  private readonly guestUserIdSet = computed(() => new Set(this.guestUserIds()));
  readonly cards = input<WireCardSummary[]>([]);
  readonly queues = input<WorkPriorityQueue[]>([]);
  readonly lists = input<WorkCatalogList[]>([]);
  readonly boards = input<WorkCatalogBoard[]>([]);
  /** Each workspace's time-in-progress alert; a card's clock turns amber past its own workspace's. */
  readonly workspaces = input<WorkCatalogWorkspace[]>([]);
  readonly scope = input<WorkScope | null>(null);
  readonly filters = input<WorkFilters | null>(null);
  /** Opening a new filtered board needs a live query; local panel browsing stays available. */
  readonly canNavigate = input(true);
  private readonly activityCachedAt = signal<string | null>(null);
  private readonly unownedCachedAt = signal<string | null>(null);
  readonly unownedError = signal(false);
  /** The host page's own offline banner already says the view is a saved copy; don't repeat it. */
  readonly hostShowsOffline = input(false);
  readonly offlineMessage = computed(() => {
    if (this.hostShowsOffline()) return "";
    const time = [this.activityCachedAt(), this.unownedCachedAt()].filter((value): value is string => !!value).sort()[0];
    return time ? $localize`:Dependencies view note; a relative time such as "5 minutes ago" follows:Offline copy from ${formatRelativeTime(time)}:time:` : "";
  });
  /** Bumped by the host on reconciles and realtime echoes, like the Work done display's. */
  readonly refreshVersion = input(0);
  readonly selectedCardId = input<string | null>(null);

  readonly cardOpened = output<WireCardSummary>();
  /** Opens the person's own cards (board display, focused on them). */
  readonly personFocused = output<string>();
  /**
   * The one teammate to show, with their Up next docked beside the overview by the page; null shows
   * everyone. A focus on someone this overview has no panel for (scope changed under it) shows
   * everyone rather than an empty page.
   */
  readonly focusedUserId = input<string | null>(null);
  /** Whether the page's dock is showing, so the docked person's panel says so. */
  readonly upNextOpen = input(false);
  /** The person strip and avatars: focus this person, or null for everyone. The page owns focus. */
  readonly focusChanged = output<string | null>();
  /**
   * Whether queue writes can go out now (interaction-ready, not an offline copy). Each panel's Up
   * next section is then a drop target of its own, on top of the queue's own `canReorder`.
   */
  readonly queueEditable = input(false);
  /** A card dropped into one person's Up next section, anchored on its visible neighbours. */
  readonly upNextAdded = output<{ userId: string; cardId: string } & QueueAnchor>();
  /** A queued row dragged to a new place within its own Up next section. */
  readonly upNextMoved = output<{ userId: string; priorityId: string } & QueueAnchor>();
  /** A queued row's remove button: out of the queue, still assigned. */
  readonly upNextRemoved = output<{ userId: string; priorityId: string }>();

  readonly events = signal<WorkDoneEvent[]>([]);
  readonly activityError = signal<string | null>(null);
  readonly activityLoading = signal(false);
  /**
   * The first activity load, before any events: everything derived from it (the header's "Active …",
   * Done 7d, who counts as quiet) is unknown rather than zero, so it shows as a skeleton instead of
   * a confident "0" or "no recent activity" that the response then contradicts. Later refreshes keep
   * the last numbers on screen.
   */
  readonly activityPending = computed(() => this.activityLoading() && this.events().length === 0);
  readonly showQuiet = signal(false);

  /** Viewer-local, like the folds: whether to leave guests out of the strip and the panels. */
  readonly hideGuests = signal(storedHideGuests());
  readonly guestCount = computed(() => this.people().filter((person) => this.guestUserIdSet().has(person.userId)).length);
  private readonly shownPeople = computed(() =>
    this.hideGuests() ? this.people().filter((person) => !this.guestUserIdSet().has(person.userId)) : this.people()
  );

  toggleHideGuests(): void {
    const next = !this.hideGuests();
    this.hideGuests.set(next);
    try {
      localStorage.setItem(HIDE_GUESTS_KEY, String(next));
    } catch {
      // Storage can be unavailable in privacy mode; the choice still applies for this visit.
    }
    // A focused guest would otherwise leave their Up next docked beside a panel that is gone.
    const focused = this.people().find((person) => person.userId === this.focusedUserId());
    if (next && focused && this.guestUserIdSet().has(focused.userId)) this.focusChanged.emit(null);
  }

  /** Says what a press does and to whom, since "guest" alone does not say which side of the line they are. */
  readonly hideGuestsTooltip = computed(() => {
    const count = this.guestCount();
    return this.hideGuests()
      ? icu($localize`:Tooltip on the pressed Team overview toggle; pressing shows guests again:{count, plural, one {Show # guest from another organisation} other {Show # guests from other organisations}}`, { count })
      : icu($localize`:Tooltip on the Team overview toggle hiding guests:{count, plural, one {Hide # guest from another organisation} other {Hide # guests from other organisations}}`, { count });
  });

  /**
   * Folded sections, shared by every panel: comparing one kind of work across the team ("what is
   * everyone working on") means hiding the same other sections everywhere, not panel by panel.
   */
  readonly collapsedSections = signal<ReadonlySet<OverviewSection>>(storedCollapsedSections());

  isCollapsed(section: OverviewSection): boolean {
    return this.collapsedSections().has(section);
  }

  /** Every section folded; the panel header's fold-all button then unfolds them instead. */
  readonly allSectionsCollapsed = computed(() => OVERVIEW_SECTIONS.every((section) => this.collapsedSections().has(section)));

  toggleSection(section: OverviewSection): void {
    const next = new Set(this.collapsedSections());
    if (!next.delete(section)) next.add(section);
    this.storeCollapsedSections(next);
  }

  toggleAllSections(): void {
    this.storeCollapsedSections(new Set(this.allSectionsCollapsed() ? [] : OVERVIEW_SECTIONS));
  }

  private storeCollapsedSections(next: ReadonlySet<OverviewSection>): void {
    this.collapsedSections.set(next);
    try {
      localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify([...next]));
    } catch {
      // Storage can be unavailable in privacy mode; the fold still applies for this visit.
    }
  }
  /**
   * Only a lone panel (My Cards, or one teammate picked) unfolds its "+N more": it has the room, while
   * in the team grid the panels are a side-by-side summary and one long list would break the row.
   */
  readonly canExpand = computed(() => this.solo() || this.focusedUserId() !== null);

  /**
   * Sections showing every card rather than the summary's first few, by `userId:section`. Reset
   * whenever the picked person changes, so going back to everyone (or on to someone else) is the
   * summary again. Not stored, since a long list left open is the opposite of a summary the next
   * time the page opens.
   */
  readonly expandedSections = linkedSignal<string | null, ReadonlySet<string>>({
    source: this.focusedUserId,
    computation: () => new Set(),
  });

  toggleExpanded(userId: string, section: ExpandableSection): void {
    const next = new Set(this.expandedSections());
    const key = `${userId}:${section}`;
    if (!next.delete(key)) next.add(key);
    this.expandedSections.set(next);
  }

  /** Each person's selected stat, by user id. Absent means the summary. */
  readonly selectedStats = signal<ReadonlyMap<string, OverviewStat>>(new Map());
  private loadSeq = 0;
  private loadedKey: string | null = null;

  /**
   * In-progress work nobody owns. Every panel is a person, so an unassigned card in an In progress
   * list would otherwise be invisible here, and it is exactly the work a manager needs to hand out.
   * A separate query because the team lens only returns cards assigned to teammates.
   */
  readonly unowned = signal<{ cards: WireCardSummary[]; total: number } | null>(null);
  private unownedSeq = 0;

  constructor() {
    effect(() => {
      this.scope();
      this.filters();
      this.queries.online();
      this.refreshVersion();
      this.lens();
      void this.loadActivity();
      void this.loadUnowned();
    });
    effect(() => {
      const userId = this.completedUserId();
      this.refreshVersion();
      // Untracked: the load reads and writes `completed`, which must not re-run this effect.
      untracked(() => void this.loadCompleted(userId));
    });
  }

  private readonly profiles = inject(UserProfileCardService);
  private readonly auth = inject(AuthService);

  /**
   * The completed-cards grid from the profile card, on a lone panel: your own on My Cards, or the
   * picked teammate's on Team Cards. Never on every panel of the team grid: that would be a fetch
   * per teammate, and side by side the grids invite a ranking of people by output rather than the
   * "what are they on" the panels are for.
   */
  readonly completedUserId = computed(() => this.solo() ? this.auth.user()?.id ?? null : this.focusedOverview()?.person.userId ?? null);
  readonly completed = signal<{ userId: string; counts: ReadonlyMap<string, number>; today: string; weeks: number } | null>(null);
  /** The grid itself decides how many of those weeks fit; the heading summarises what it shows. */
  private readonly completedGrid = viewChild(ActivityWeekGridComponent);
  readonly completedShown = computed(() => {
    const grid = this.completedGrid();
    const total = grid?.shownTotal();
    return grid && total !== null && total !== undefined ? this.completedSummary(total, grid.shownWeeks()) : null;
  });
  readonly completedFailed = signal(false);
  private completedSeq = 0;
  /** A day in the grid opens Work done on it, for this person; the page owns that switch. */
  readonly completedDaySelected = output<{ userId: string; date: string }>();

  /**
   * The profile endpoint, so the grid matches the profile card exactly: every board the viewer can
   * open, not this page's scope and filters. Its one-minute cache bounds realtime refreshes to one
   * fetch a minute while still picking up a completion made here.
   */
  private async loadCompleted(userId: string | null): Promise<void> {
    const seq = ++this.completedSeq;
    if (this.completed()?.userId !== userId) this.completed.set(null);
    this.completedFailed.set(false);
    if (!userId) return;
    try {
      const profile = await this.profiles.load(userId, null, { activityWeeks: COMPLETED_HISTORY_WEEKS });
      if (seq !== this.completedSeq) return;
      this.completed.set({
        userId,
        counts: new Map(profile.activity.byDay.map((day) => [day.date, day.count])),
        today: profile.today,
        weeks: Math.max(1, Math.floor(profile.activity.days / 7)),
      });
    } catch {
      if (seq === this.completedSeq) this.completedFailed.set(true);
    }
  }

  private completedSummary(total: number, weeks: number): string {
    return icu(
      $localize`:Profile card completed-cards count:{total, plural, =0 {No cards} one {# card} other {# cards}} in {weeks, plural, one {# week} other {# weeks}}`,
      { total, weeks },
    );
  }

  readonly completedTooltip = computed(() => {
    if (this.solo()) return $localize`:Tooltip on your own profile's completed-cards grid; Work done is a board view:Cards you completed on boards you can open, counted as on Work done`;
    const name = this.focusedOverview()?.person.displayName ?? "";
    return $localize`:Tooltip on a profile's completed-cards grid; Work done is a board view:Cards ${name}:name: completed on boards you can open, counted as on Work done`;
  });

  private readonly alertDaysByWorkspace = computed(() => new Map(this.workspaces().map((workspace) => [workspace.id, workspace.inProgressAlertDays])));
  private readonly timeZoneByWorkspace = computed(() => new Map(this.workspaces().map((workspace) => [workspace.id, workspace.timeZone])));

  private alertDaysFor(card: WireCardSummary): number {
    return this.alertDaysByWorkspace().get(card.workspaceId) ?? 0;
  }

  readonly unownedRows = computed(() => {
    const unowned = this.unowned();
    if (!this.inProgressEnabled() || !unowned || unowned.total === 0) return null;
    const nowMs = this.clock.now();
    const rows = unowned.cards.slice(0, UNOWNED_LIMIT).map((card) => this.row(card, nowMs));
    return { rows, more: Math.max(0, unowned.total - rows.length) };
  });

  toggleStat(userId: string, stat: OverviewStat): void {
    this.selectedStats.update((current) => {
      const next = new Map(current);
      if (next.get(userId) === stat) next.delete(userId);
      else next.set(userId, stat);
      return next;
    });
  }

  private readonly boardsById = computed(() => new Map(this.boards().map((board) => [board.id, board])));
  private readonly listsById = computed(() => new Map(this.lists().map((list) => [list.id, list])));
  /** With no list marked in progress anywhere in scope, "In progress" explains how to turn it on. */
  readonly inProgressEnabled = computed(() => this.boards().some((board) => board.inProgressEnabled !== false));
  readonly hasInProgressLists = computed(() => this.lists().some((list) => list.inProgress));

  /** Each person's open assigned cards, grouped in one pass instead of a scan of every card per person. */
  private readonly openCardsByPerson = computed(() => {
    const byPerson = new Map<string, WireCardSummary[]>();
    for (const card of this.cards()) {
      if (card.completedAt || card.archivedAt) continue;
      for (const userId of card.assigneeIds) {
        const bucket = byPerson.get(userId);
        if (bucket) bucket.push(card);
        else byPerson.set(userId, [card]);
      }
    }
    return byPerson;
  });

  /**
   * The cards each person's Up next would accept, by person: their open assigned cards not already
   * queued, in workspaces this viewer may curate that queue in, while it has room. The same rule
   * as the dock's Not queued list and the server's add route, so a drop never bounces off the API.
   */
  private readonly queueableCardsByPerson = computed(() => {
    const byPerson = new Map<string, ReadonlySet<string>>();
    if (!this.queueEditable()) return byPerson;
    const openByPerson = this.openCardsByPerson();
    for (const { target, queue } of this.queues()) {
      if (!queue.canReorder || queue.totalCount >= UP_NEXT_MAX_ENTRIES) continue;
      const queued = new Set(queue.items.flatMap((item) => item.card ? [item.card.id] : []));
      const workspaces = new Set(queue.reorderableWorkspaceIds);
      byPerson.set(target.userId, new Set((openByPerson.get(target.userId) ?? [])
        .filter((card) => !queued.has(card.id) && workspaces.has(card.workspaceId))
        .map((card) => card.id)));
    }
    return byPerson;
  });
  /**
   * Rows that may start a drag into an Up next section on screen. A card shared by two people can
   * be dragged from either panel; the section it lands in decides whose queue it joins (see the
   * predicate). Only sections actually rendered count, or a row would offer a drag with nowhere to
   * land (a folded section, a docked queue, or one whose cards are all hidden from the viewer).
   */
  private readonly inlineQueueableCardIds = computed(() => {
    const byPerson = this.queueableCardsByPerson();
    return new Set(this.upNextDropTargetUserIds().flatMap((userId) => [...byPerson.get(userId) ?? []]));
  });
  isRowDraggable(cardId: string): boolean {
    return this.queueDraggableCardIds().has(cardId) || this.inlineQueueableCardIds().has(cardId);
  }

  /** Arrow property: CDK calls the predicate unbound. The list's data is the queue owner's id. */
  readonly canEnterUpNext = (drag: CdkDrag<OverviewDragData>, drop: CdkDropList<string>): boolean => {
    const data = drag.data;
    // A queued row only reorders within its own section; it never moves to someone else's queue.
    if (data.kind === "priority") return drag.dropContainer === drop;
    return this.queueableCardsByPerson().get(drop.data)?.has(data.card.id) ?? false;
  };

  upNextDropListId(userId: string): string {
    return `overview-up-next-${userId}`;
  }

  /**
   * The Up next sections on screen that take drops, for the overview's source rows to connect to.
   * Only lists actually rendered: CDK warns on a connection it cannot resolve.
   */
  private readonly upNextDropTargetUserIds = computed(() => {
    if (this.isCollapsed("upNext")) return [];
    return this.activePeople()
      .filter((item) => !item.drillDown && item.upNext?.editable && !this.isDocked(item.person.userId)
        && !(item.upNext.total > 0 && item.upNext.hidden === item.upNext.total))
      .map((item) => item.person.userId);
  });
  readonly upNextDropTargets = computed(() => this.upNextDropTargetUserIds().map((userId) => this.upNextDropListId(userId)));
  readonly rowDropTargets = computed(() => [...this.queueDropTargets(), ...this.upNextDropTargets()]);

  /**
   * Anchor the drop on its visible neighbours: the search can thin the section and entries hidden
   * from the viewer are left out, so an index means nothing to the server, but "before this
   * entry" does.
   */
  onUpNextDropped(userId: string, rows: OverviewRow[], event: CdkDragDrop<string, unknown, OverviewDragData>): void {
    const data = event.item.data;
    const priorityId = data.kind === "priority" ? data.priorityId : null;
    if (priorityId && (event.previousContainer !== event.container || event.previousIndex === event.currentIndex)) return;
    const rest = rows.flatMap((row) => row.priorityId && row.priorityId !== priorityId ? [row.priorityId] : []);
    const next = rest[event.currentIndex];
    const previous = rest[event.currentIndex - 1];
    // Past the last visible row means right after it, not the end of the queue: hidden entries
    // below the head keep their places.
    const anchor: QueueAnchor = next ? { beforeId: next } : previous ? { afterId: previous } : { beforeId: null };
    if (priorityId) this.upNextMoved.emit({ userId, priorityId, ...anchor });
    else if (this.canEnterUpNextCard(userId, data.card.id)) this.upNextAdded.emit({ userId, cardId: data.card.id, ...anchor });
  }

  onUpNextRemoved(userId: string, priorityId: string | undefined): void {
    if (priorityId) this.upNextRemoved.emit({ userId, priorityId });
  }

  private canEnterUpNextCard(userId: string, cardId: string): boolean {
    return this.queueableCardsByPerson().get(userId)?.has(cardId) ?? false;
  }

  /**
   * One pass over the activity feed: each person's latest touch per card, their completions, and
   * when they were last active at all.
   */
  private readonly activity = computed(() => {
    const touches = new Map<string, Map<string, Touch & { card: WireCardSummary }>>();
    const completions = new Map<string, Map<string, { at: string; card: WireCardSummary }>>();
    const lastActive = new Map<string, string>();
    const addCompletion = (userId: string, event: WorkDoneEvent) => {
      const done = completions.get(userId) ?? new Map<string, { at: string; card: WireCardSummary }>();
      if (!done.has(event.card.id)) done.set(event.card.id, { at: event.at, card: event.card });
      completions.set(userId, done);
    };
    for (const event of this.events()) {
      // Nobody did this by hand (typically a "move to Done" automation): the card is still its
      // assignees' delivery, so credit them. It is not their activity, so lastActive is untouched.
      if (event.type === "completed" && !event.actorUserId && !event.agentName) {
        for (const userId of event.card.assigneeIds) addCompletion(userId, event);
        continue;
      }
      const actorId = event.type === "checklistItemCompleted" ? event.completedByUserId : event.actorUserId;
      // Agent output is not the person's own effort (see WorkDoneCardEventBase.agentName).
      if (!actorId || ("agentName" in event && event.agentName)) continue;
      if (!lastActive.has(actorId) || lastActive.get(actorId)! < event.at) lastActive.set(actorId, event.at);
      if (event.type === "completed") {
        addCompletion(actorId, event);
        continue;
      }
      const byCard = touches.get(actorId) ?? new Map<string, Touch & { card: WireCardSummary }>();
      const previous = byCard.get(event.card.id);
      if (!previous || previous.at < event.at) {
        byCard.set(event.card.id, { at: event.at, verb: this.verbFor(event), card: event.card });
      }
      touches.set(actorId, byCard);
    }
    return { touches, completions, lastActive };
  });

  /**
   * Everything about each person that does not depend on the clock: who has what, and in which
   * order. The minute tick then only relabels the handful of rows on screen.
   */
  private readonly bases = computed(() => {
    const query = this.filters()?.q.trim().toLowerCase() ?? "";
    const queuesByUserId = new Map(this.queues().map((lane) => [lane.target.userId, lane.queue]));
    const cardsById = new Map<string, WireCardSummary>(this.cards().map((card) => [card.id, card]));
    const openByPerson = this.openCardsByPerson();
    const { touches, completions, lastActive } = this.activity();

    return this.shownPeople().map((person) => {
      const assigned = openByPerson.get(person.userId) ?? [];

      // Longest-running first: the card that has been "in progress" for two weeks is the one to
      // ask about, and it is also the one most likely to be stuck. Every card here is open, so the
      // earliest start is the longest-running at any moment and the order needs no clock.
      const inProgressAll = assigned
        .map((card) => ({ card, since: card.inProgressSince ? new Date(card.inProgressSince).getTime() : Number.NaN }))
        .filter(({ since }) => !Number.isNaN(since))
        .sort((a, b) => a.since - b.since)
        .map(({ card }) => card);
      const inProgressIds = new Set(inProgressAll.map((card) => card.id));

      // Live card over the event's copy: the feed is a point-in-time read and the card set is kept
      // current by realtime. Only open cards still theirs, and not already under "In progress".
      const recent = [...(touches.get(person.userId)?.values() ?? [])]
        .map((touch) => ({ touch, card: cardsById.get(touch.card.id) ?? touch.card }))
        .filter(({ card }) =>
          !card.completedAt && !card.archivedAt && card.assigneeIds.includes(person.userId) && !inProgressIds.has(card.id)
        )
        .sort((a, b) => b.touch.at.localeCompare(a.touch.at))
        .slice(0, RECENT_LIMIT);

      // The whole queue, not a head: it is curated and capped server-side, and it is what a lead
      // comes here to arrange, so every entry the viewer can see is listed and draggable.
      const queue = queuesByUserId.get(person.userId);
      const curatable = new Set(queue?.reorderableWorkspaceIds ?? []);
      const upNext = queue
        ? {
            entries: queue.items
              .flatMap((entry) => {
                if (!entry.card) return [];
                const card = expandCardSummary(entry.card);
                if (query && !card.title.toLowerCase().includes(query)) return [];
                return [{ card, rank: entry.rank, priorityId: entry.id, curatable: curatable.has(card.workspaceId) }];
              }),
            total: queue.totalCount,
            hidden: queue.hiddenCount,
            canEdit: queue.canReorder,
          }
        : null;

      // Every open card, soonest due first and undated after (most recently updated first): the
      // order of both "Assigned" and the Open drill-down.
      const byAgenda = assigned
        .map((card) => ({ card, dueAt: dueDateTimestamp(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone) }))
        .sort((a, b) =>
          (a.dueAt ?? Number.POSITIVE_INFINITY) - (b.dueAt ?? Number.POSITIVE_INFINITY)
          || String(b.card.updatedAt).localeCompare(String(a.card.updatedAt))
        );

      // Whoever closed the card, whoever it was assigned to: closing it is this person's work. An
      // automation's completion counts for the card's assignees instead (see activity above).
      const doneAll = [...(completions.get(person.userId)?.values() ?? [])]
        .sort((a, b) => b.at.localeCompare(a.at));

      // Ranks over the whole queue, not the search-filtered head above: the number is the person's
      // true place in their queue, whatever else the viewer has filtered out.
      const queueRanks = new Map(queue?.items.flatMap((entry) => entry.card ? [[entry.card.id, entry.rank] as const] : []) ?? []);

      return {
        person,
        lastActiveAt: lastActive.get(person.userId) ?? null,
        queueRanks,
        inProgressAll,
        recent,
        upNext,
        byAgenda,
        doneAll,
      };
    });
  });

  readonly overviews = computed<PersonOverview[]>(() => {
    const now = new Date(this.clock.now());
    const nowMs = now.getTime();
    const selected = this.selectedStats();

    const expanded = this.canExpand() ? this.expandedSections() : new Set<string>();

    return this.bases().map((base) => {
      const userId = base.person.userId;
      const inProgressLimit = expanded.has(`${userId}:inProgress`) ? Number.POSITIVE_INFINITY : IN_PROGRESS_LIMIT;
      const assignedLimit = expanded.has(`${userId}:assigned`) ? Number.POSITIVE_INFINITY : ASSIGNED_LIMIT;
      const queuedRow = (card: WireCardSummary): OverviewRow => {
        const queueRank = base.queueRanks.get(card.id);
        return queueRank ? { ...this.row(card, nowMs), queueRank } : this.row(card, nowMs);
      };
      const inProgressRows = base.inProgressAll.slice(0, inProgressLimit).map(queuedRow);
      const recent = base.recent.map(({ touch, card }) =>
        this.row(card, nowMs, touchNote(touch.verb, formatRelativeTime(touch.at, { now })))
      );
      const queueWritable = !!base.upNext?.canEdit && this.queueEditable();
      const upNext = base.upNext
        ? {
            rows: base.upNext.entries.map(({ card, rank, priorityId, curatable }) => ({
              ...this.row(card, nowMs),
              rank,
              priorityId,
              locked: !(queueWritable && curatable),
            })),
            total: base.upNext.total,
            hidden: base.upNext.hidden,
            canEdit: base.upNext.canEdit,
            editable: base.upNext.canEdit && this.queueEditable(),
          }
        : null;
      const doneRow = ({ at, card }: { at: string; card: WireCardSummary }) =>
        this.row(card, nowMs, $localize`:Overview row note, e.g. "Done 2h ago":Done ${formatRelativeTime(at, { now })}:time:`, { withDue: false });

      // What is already on screen above is not repeated: the panel is a summary, and every row
      // carries its own due chip, so nothing due disappears by being listed elsewhere. While this
      // person's queue is docked the inline Up next section is not rendered, so its rows must
      // not be subtracted either: the dock is a separate pane, and the panel would otherwise drop
      // exactly the most important cards from its own sections. In progress claims all its cards,
      // not just the rows it lists, so its "+N more" counts them once and unfolding it never
      // reshuffles Assigned underneath.
      const upNextShown = upNext && !this.isDocked(base.person.userId) ? upNext.rows : [];
      const shown = new Set([
        ...base.inProgressAll.map((card) => card.id),
        ...[...recent, ...upNextShown].map((row) => row.card.id),
      ]);
      const assignedAll = base.byAgenda.filter(({ card }) => !shown.has(card.id));
      const overdueCards = base.byAgenda
        .filter(({ card }) => isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, now))
        .map(({ card }) => card);
      const inProgressTooLong = base.inProgressAll.filter((card) => isInProgressTooLong(card, nowMs, this.alertDaysFor(card))).length;

      const counts = {
        open: base.byAgenda.length,
        inProgress: base.inProgressAll.length,
        overdue: overdueCards.length,
        done: base.doneAll.length,
      };
      const stats: StatItem[] = [
        {
          key: "open",
          label: $localize`:card state|Team overview stat, count of their open cards:Open`,
          value: counts.open,
          tone: "neutral",
          aging: false,
          tooltip: this.solo()
            ? $localize`:My overview stat tooltip:All your open cards`
            : $localize`:Team overview stat tooltip:All their open cards`,
        },
        {
          key: "inProgress",
          label: $localize`:Team overview stat:In progress`,
          value: counts.inProgress,
          // Past the alert the amber lives in the hourglass, not the count (see the template).
          tone: !inProgressTooLong && counts.inProgress ? "accent" : "neutral",
          aging: inProgressTooLong > 0,
          tooltip: inProgressTooLong
            ? icu($localize`:Team overview stat tooltip:{count, plural, one {# in progress longer than the workspace alert} other {# in progress longer than the workspace alert}}`, { count: inProgressTooLong })
            : this.solo()
              ? $localize`:My overview stat tooltip:Your open cards in In progress lists`
              : $localize`:Team overview stat tooltip:Their open cards in In progress lists`,
        },
        {
          key: "overdue",
          label: $localize`:Team overview stat:Overdue`,
          value: counts.overdue,
          tone: counts.overdue ? "danger" : "neutral",
          aging: false,
          tooltip: this.solo()
            ? $localize`:My overview stat tooltip:Your open cards past due`
            : $localize`:Team overview stat tooltip:Their open cards past due`,
        },
        {
          key: "done",
          label: $localize`:Team overview stat, cards completed in the last N days:Done ${OVERVIEW_ACTIVITY_DAYS}:days:d`,
          value: counts.done,
          tone: "neutral",
          aging: false,
          tooltip: this.solo()
            ? $localize`:My overview stat tooltip:Cards you completed in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`
            : $localize`:Team overview stat tooltip:Cards they completed in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`,
        },
      ];

      const selection = selected.get(base.person.userId) ?? null;
      const stat = selection === "inProgress" && !this.inProgressEnabled() ? null : selection;
      let drillDown: PersonOverview["drillDown"] = null;
      if (stat) {
        const rows = stat === "open"
          ? base.byAgenda.map(({ card }) => queuedRow(card))
          : stat === "inProgress"
            ? base.inProgressAll.map(queuedRow)
            : stat === "overdue"
              ? overdueCards.map(queuedRow)
              : base.doneAll.map(doneRow);
        const empty = {
          open: $localize`:Team overview drill-down empty state:No open cards`,
          inProgress: this.hasInProgressLists()
            ? $localize`:Team overview empty state:Nothing in progress`
            : $localize`:Team overview empty state:No lists are marked In progress yet — mark them in workspace settings`,
          overdue: $localize`:Team overview drill-down empty state:Nothing overdue`,
          done: $localize`:Team overview drill-down empty state:Nothing completed in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`,
        }[stat];
        // Each drill-down wears the icon and colour of the summary section it expands.
        const look = {
          open: { icon: "user-check", tone: "assigned" },
          inProgress: { icon: "progress", tone: "progress" },
          overdue: { icon: "alarm", tone: "overdue" },
          done: { icon: "circle-check", tone: "done" },
        }[stat];
        drillDown = {
          stat,
          label: stats.find((item) => item.key === stat)!.label,
          ...look,
          rows: rows.slice(0, DRILL_DOWN_LIMIT),
          more: Math.max(0, rows.length - DRILL_DOWN_LIMIT),
          empty,
        };
      }

      return {
        person: base.person,
        ...counts,
        inProgressTooLong,
        stats: stats.filter((stat) => this.inProgressEnabled() || stat.key !== "inProgress"),
        lastActiveAt: base.lastActiveAt,
        inProgressRows,
        // Past the limit either way, so an expanded section still offers to fold back.
        inProgressMore: Math.max(0, base.inProgressAll.length - IN_PROGRESS_LIMIT),
        inProgressExpanded: inProgressLimit > IN_PROGRESS_LIMIT,
        recent,
        upNext,
        assigned: assignedAll.slice(0, assignedLimit).map(({ card }) => queuedRow(card)),
        assignedMore: Math.max(0, assignedAll.length - ASSIGNED_LIMIT),
        assignedTotal: assignedAll.length,
        assignedExpanded: assignedLimit > ASSIGNED_LIMIT,
        doneRows: base.doneAll.slice(0, DONE_LIMIT).map(doneRow),
        drillDown,
      };
    });
  });

  /**
   * Anyone with nothing open, nothing queued and no activity in the window. They collapse into one
   * line instead of a panel of empty sections, which on a large scope would push the people with
   * actual work below the fold.
   */
  readonly activePeople = computed(() => {
    const focused = this.focusedOverview();
    return focused ? [focused] : this.overviews().filter((item) => !this.isQuiet(item));
  });
  readonly quietPeople = computed(() => this.focusedOverview() ? [] : this.overviews().filter((item) => this.isQuiet(item)));

  /** The focused person's panel, shown even when they are quiet: they were picked on purpose. */
  readonly focusedOverview = computed(() => {
    const userId = this.focusedUserId();
    return userId ? this.overviews().find((item) => item.person.userId === userId) ?? null : null;
  });

  /** Everyone with a panel or a quiet row, in panel order, for the person strip. */
  readonly stripPeople = computed(() => this.overviews().map((item) => item.person));

  upNextRankLabel(rank: number): string {
    return $localize`:The card's position in the Up next queue:Up next #${rank}:rank:`;
  }

  personChipLabel(name: string, focused: boolean): string {
    return focused
      ? $localize`:Button on the Team overview person strip; shows every teammate again:Show everyone instead of ${name}:person:`
      : $localize`:Button on the Team overview person strip; shows only this teammate and their Up next:Show only ${name}:person:`;
  }

  /**
   * A tapped chip half under the strip's end fade settles fully into view. `nearest` moves the strip
   * only as far as needed (not at all for a chip already in view), and the scroller's
   * scroll-padding keeps it clear of the fade rather than stopping flush under it.
   */
  revealChip(event: Event): void {
    (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  private isQuiet(item: PersonOverview): boolean {
    return item.open === 0 && item.done === 0 && item.recent.length === 0 && !item.upNext?.total;
  }

  readonly collapseAllLabel = $localize`:Team overview panel button folding every section in every panel:Collapse all sections`;
  readonly expandAllLabel = $localize`:Team overview panel button unfolding every section in every panel:Expand all sections`;

  openCardsLabel(name: string): string {
    return $localize`:Button opening one teammate's cards:Open ${name}:person:’s cards`;
  }

  isDocked(userId: string): boolean {
    return this.upNextOpen() && this.focusedUserId() === userId;
  }

  cardsGroupLabel(name: string): string {
    return $localize`:Group of one teammate's card counts:${name}:person:’s cards`;
  }

  /**
   * Whether the header can claim "No activity in 7 days". A Done 7d credited from a hands-off
   * completion (see activity) is deliberately not the person's own activity, but saying "no
   * activity" right above "Done 7d 1" reads as a contradiction, so the line is left out instead.
   */
  showLastActive(item: PersonOverview): boolean {
    return !!item.lastActiveAt || item.done === 0;
  }

  lastActiveLabel(item: PersonOverview): string {
    return item.lastActiveAt
      ? $localize`:Team overview person header, e.g. "Active 2h ago":Active ${formatRelativeTime(item.lastActiveAt, { now: new Date(this.clock.now()) })}:time:`
      : $localize`:Team overview person header:No activity in ${OVERVIEW_ACTIVITY_DAYS}:days: days`;
  }

  /** Just the verb: the row's context line already names the list the card is in now. */
  private verbFor(event: Exclude<WorkDoneEvent, { type: "completed" }>): TouchVerb {
    return event.type === "checklistItemCompleted" ? "ticked" : event.type;
  }

  /**
   * `note` is what the person did ("Moved 2h ago"). Every open card carries its time in progress
   * and due date when it has them; completed ones drop the due date, which no longer matters.
   */
  private row(card: WireCardSummary, nowMs: number, note: string | null = null, options: { withDue?: boolean } = {}): OverviewRow {
    const board = this.boardsById().get(card.boardId);
    const list = this.listsById().get(card.listId);
    const withDue = options.withDue ?? true;
    return {
      card,
      boardName: board?.name ?? "",
      boardIcon: board?.icon ?? null,
      boardColor: board?.iconColor ?? null,
      listName: list?.name ?? "",
      listIconClass: `ti ti-${list?.icon || "list"}`,
      listColor: list?.color ? `var(--color-${list.color})` : null,
      time: this.boardsById().get(card.boardId)?.inProgressEnabled === false ? null : timeInProgressChip(card, nowMs, this.alertDaysFor(card), this.timeZoneByWorkspace().get(card.workspaceId)),
      due: withDue && card.dueDateLocalDate
        ? { text: formatDueDate(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone) ?? "", tone: dueTone(card) }
        : null,
      blocked: blockedChipLabel(card),
      note,
    };
  }

  private async loadUnowned(): Promise<void> {
    const seq = ++this.unownedSeq;
    if (this.solo()) {
      this.unowned.set(null);
      this.unownedCachedAt.set(null);
      this.unownedError.set(false);
      return;
    }
    const filters = this.filters();
    try {
      const { response, cachedAt } = await this.queries.read<WorkQueryResponse>({ url: "/work/cards/query", body: {
        // The ownerless "portfolio" query lens is the one that does not require an assignee; scope, search and the
        // page's other filters still apply, like the rest of the overview's card sections.
        lens: "portfolio",
        scope: this.scope() ?? undefined,
        filters: { ...(filters ?? {}), assigneeIds: [], unassignedOnly: true, inProgressOnly: true },
        sort: "inProgressAsc",
        limit: UNOWNED_LIMIT,
        includeMetadata: true,
      } });
      if (seq !== this.unownedSeq) return;
      this.unownedCachedAt.set(cachedAt);
      this.unownedError.set(false);
      this.unowned.set({ cards: response.cards.map((card) => expandCardSummary(card)), total: response.totals.cards });
    } catch {
      if (seq === this.unownedSeq) {
        this.unowned.set(null);
        this.unownedCachedAt.set(null);
        this.unownedError.set(true);
      }
    }
  }

  private async loadActivity(): Promise<void> {
    const seq = ++this.loadSeq;
    const today = startOfLocalDay(new Date());
    const body = {
      lens: this.lens(),
      scope: this.scope() ?? undefined,
      filters: this.filters() ?? undefined,
      from: addDays(today, -(OVERVIEW_ACTIVITY_DAYS - 1)).toISOString(),
      // Exclusive upper bound at the start of tomorrow, the same local-day window Work done sends.
      to: addDays(today, 1).toISOString(),
      timeZone: viewerTimeZone(),
    };
    const key = JSON.stringify({ ...body, from: undefined, to: undefined });
    // A realtime echo re-reads the same window; keep what is on screen instead of blanking it.
    const refreshing = this.loadedKey === key;
    if (!refreshing) this.events.set([]);
    this.activityLoading.set(true);
    this.activityError.set(null);
    try {
      // Overview is a rolling window: offline, show its last update even after midnight.
      // Explicit date ranges in Work done keep their own exact-query snapshots.
      const { response, cachedAt } = await this.queries.read<WorkDoneResponse>({
        url: "/work/work-done/query",
        body: { ...body, from: undefined, to: undefined, windowDays: OVERVIEW_ACTIVITY_DAYS },
      }, () => this.api.post<WorkDoneResponse>("/work/work-done/query", body));
      if (seq !== this.loadSeq) return;
      this.events.set(response.events ?? []);
      this.activityCachedAt.set(cachedAt);
      this.loadedKey = key;
    } catch {
      if (seq === this.loadSeq && !refreshing) {
        this.activityError.set($localize`:Team overview error:Recent activity couldn’t be loaded, so “Recently active” and “Recently done” are empty.`);
      }
    } finally {
      if (seq === this.loadSeq) this.activityLoading.set(false);
    }
  }
}

/** Each verb is a whole message, so word order can change with the language. */
function touchNote(verb: TouchVerb, time: string): string {
  switch (verb) {
    case "moved": return $localize`:Overview row note, e.g. "Moved 2h ago":Moved ${time}:time:`;
    case "created": return $localize`:Overview row note, e.g. "Created 2h ago":Created ${time}:time:`;
    case "ticked": return $localize`:Overview row note, a checklist item was ticked, e.g. "Ticked item 2h ago":Ticked item ${time}:time:`;
  }
}

function dueTone(card: WireCardSummary): DueTone {
  if (isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone)) return "overdue";
  return isDueSoon(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone) ? "soon" : "muted";
}
