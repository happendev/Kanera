import { CdkDrag, CdkDropList, type CdkDragDrop } from "@angular/cdk/drag-drop";
import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from "@angular/core";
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
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { AnchoredPickerPopover } from "../../shared/anchored-picker.popover";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardIconComponent } from "../../shared/board-icon.component";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { icu } from "../../core/i18n/icu";
import { formatRelativeTime } from "../../shared/date-format";
import { addDays, startOfLocalDay, viewerTimeZone } from "../../shared/day-key.util";
import { MenuDirective } from "../../shared/menu.directive";
import { MinuteClockService } from "../../shared/minute-clock.service";
import type { PickerGroup } from "../../shared/picker-list.component";
import { dueWords } from "../../shared/priority-queue/due-words";
import { priorityAddGroups, type PriorityAddableCard } from "../../shared/priority-queue/priority-add-cards";
import { priorityRankHeat } from "../../shared/priority-rank";
import { StatBarComponent, StatComponent } from "../../shared/stat-bar.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { ActivityWeekGridComponent } from "../../shared/user-profile/activity-week-grid.component";
import { UserProfileCardService } from "../../shared/user-profile/user-profile-card.service";
import { dueDateTimestamp, isOverdue } from "../board/due-date.util";
import { isInProgressRunning, isInProgressTooLong, timeInProgressChip, type TimeInProgressChip } from "../board/time-in-progress.util";
import { CardDragCoordinator } from "../board/card-drag-coordinator.service";
import { CARD_DRAG_START_DELAY } from "../board/card-drag-scroll";
import { blockedChipLabel } from "../board/card-relations.util";

const HIDE_GUESTS_KEY = viewPreferenceKey("hideGuests", "teamOverview");
const SORT_PEOPLE_KEY = viewPreferenceKey("sort", "teamOverview");

function storedHideGuests(): boolean {
  try {
    return localStorage.getItem(HIDE_GUESTS_KEY) !== "false";
  } catch {
    return true;
  }
}

/** The lanes' order. Most overdue first by default: the lane a lead most needs to look at. */
export type PeopleSort = "overdue" | "stuck" | "inProgress" | "name";
const PEOPLE_SORTS: readonly PeopleSort[] = ["overdue", "stuck", "inProgress", "name"];

function storedPeopleSort(): PeopleSort {
  try {
    const value = localStorage.getItem(SORT_PEOPLE_KEY);
    return PEOPLE_SORTS.find((sort) => sort === value) ?? "overdue";
  } catch {
    return "overdue";
  }
}

/**
 * History fetched for a lone lane's grid (My Cards, or one teammate picked): the server's cap
 * (USER_PROFILE_ACTIVITY_MAX_WEEKS, not importable here without zod). The grid shows the latest
 * weeks that fit the lane.
 */
const COMPLETED_HISTORY_WEEKS = 53;
/** Every lane of the team grid shows the same twelve weeks, so lanes compare like for like. */
const LANE_COMPLETED_WEEKS = 12;

/** How far back "recently active" and "done" look. Matches Work done's default 7-day preset. */
const OVERVIEW_ACTIVITY_DAYS = 7;
/**
 * Cards per section in a lane. Three keeps a lane about as tall as its Completed grid, so a page of
 * lanes reads as a table of people rather than a wall of cards; "+n more" opens the lane.
 */
const SECTION_LIMIT = 3;
const UNOWNED_LIMIT = 6;
/** In-progress dots beside the person; past this the count says the rest. */
const PIP_LIMIT = 6;
/** The server's cap on one queue (MAX_UP_NEXT_ENTRIES); a full queue takes no more drops. */
const UP_NEXT_MAX_ENTRIES = 50;
/** A drill-down lists more than a summary section, but still hands off to the board past this. */
const DRILL_DOWN_LIMIT = 12;

/**
 * One card line: title, then one wrapping meta line (key, board, list, chips), so a long title or
 * board name never squeezes the due date or time away (and vice versa).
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
  /**
   * How long the card has sat in its running In progress stint, in days once past one ("8d"), as
   * accent, or amber past its workspace's alert. Calendar time, not tracked hours: "268h" of
   * working time read as eleven days to nobody. The tooltip keeps the tracked total.
   */
  time: TimeInProgressChip | null;
  /** "10d late" or "Due 14 Dec"; see shared/priority-queue/due-words. */
  due: { text: string; tone: "overdue" | "soon" | "muted" } | null;
  /** Tooltip for the Blocked chip while the card waits on an open card; null otherwise. */
  blocked: string | null;
  /** What the person did and when ("Moved 2h ago", "Done yesterday"), for activity-derived rows. */
  note: string | null;
  /** "with Grace": the card's other assignees, on a lane row, so shared work reads as shared. */
  withNames: string | null;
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

/** The person's counts double as toggles: each opens that set of cards in place of the lane's sections. */
export type OverviewStat = "open" | "inProgress" | "overdue" | "done";

type StatItem = { key: OverviewStat; label: string; value: number; tooltip: string };

type PersonOverview = {
  person: WorkCatalogPerson;
  open: number;
  inProgress: number;
  /** In-progress cards whose current stint is past their workspace's alert: "stuck". */
  inProgressTooLong: number;
  overdue: number;
  done: number;
  /** One dot per in-progress card (up to PIP_LIMIT), amber when that card is stuck. */
  pips: boolean[];
  stats: StatItem[];
  lastActiveAt: string | null;
  /** Their own recent activity on open cards; only counted now, for who is quiet (see isQuiet). */
  recentCount: number;
  inProgressRows: OverviewRow[];
  /** Cards past the team grid's summary limit; 0 in a lone lane, which lists them all. */
  inProgressMore: number;
  /**
   * null when this viewer may not read the person's queue; the section then says so.
   * `canEdit` is the queue's own write scope: workspace admins may curate a teammate's queue even
   * when none of its cards are visible to them, so "hidden" alone never decides whether it is editable.
   */
  upNext: { rows: OverviewRow[]; more: number; total: number; hidden: number; canEdit: boolean; editable: boolean } | null;
  assigned: OverviewRow[];
  assignedMore: number;
  assignedTotal: number;
  /**
   * The most recently completed cards (last OVERVIEW_ACTIVITY_DAYS days, newest first), listed under
   * the Completed grid so the lane shows what was finished, not only how much. The caption below
   * them counts them all and still opens the full list.
   */
  doneRows: OverviewRow[];
  /** The selected count's cards, replacing the lane's sections; null when none is selected. */
  drillDown: { stat: OverviewStat; label: string; icon: string; tone: string; rows: OverviewRow[]; more: number; empty: string } | null;
};

/** What an overview row carries into a drop: a card to queue, or a queued entry to reorder. */
type OverviewDragData =
  | { kind: "card"; card: WireCardSummary }
  | { kind: "priority"; priorityId: string; card: WireCardSummary };

type QueueAnchor = { afterId?: string | null; beforeId?: string | null };

/** The ··· menu open on one Up next row, and whether its "Queue for someone else" list is showing. */
type RowMenu = { userId: string; priorityId: string; card: WireCardSummary; anchor: HTMLElement; others: boolean };

type TouchVerb = "moved" | "created" | "ticked";
/** A person's own action on a card, reduced to what the overview needs. */
type Touch = { at: string; verb: TouchVerb };

/**
 * Team Cards' manager overview: one lane per teammate answering "what are they busy with, what is
 * next for them, what else do they own and what have they finished", all at once and without a click.
 * An earlier version folded sections away and had to be opened person by person; a lead comparing
 * the team needs every lane's four answers side by side.
 *
 * Each lane's columns are a different, named signal:
 * - "In progress" is their open cards in the workspace's *in-progress* lists, longest-running first,
 *   each with its days in that status. This is declared workflow state, so a card nobody touched for
 *   a week still shows (with a week on its clock), which is exactly what a manager needs to see.
 * - "Up next" is their curated queue, when this viewer may read it, and is managed right here:
 *   dragged to reorder, dropped into from Assigned or another lane, and a ··· menu per row.
 * - "Assigned" is the rest of their open cards (not in progress, not queued), soonest due first,
 *   because most of a person's agenda is never queued. Each card shows once per lane, so the gaps
 *   in the queue are easy to spot. The person's *own* recent activity on one (a move, a new card, a
 *   ticked item) rides along as the row's note; activity by anyone else does not count.
 * - "Completed" is the profile card's week grid, so a track record reads the same everywhere.
 * - The person's counts (open, overdue, in progress, done in 7 days) are toggles: selecting one
 *   swaps the lane's columns for that whole set of cards, and selecting it again returns.
 *
 * The card-derived sections follow the page's scope, search and filters; the queue does not, for
 * the same reason as the lanes display (rank must not lie because a filter hides a card), so its
 * numbers are the person's true ranks.
 *
 * My Cards shows the same lane for the viewer alone (`lens="my"`): no person strip, no unowned
 * lane (nobody to hand work out to), activity read through the My lens, and copy that says "you".
 */
@Component({
  selector: "k-team-overview",
  standalone: true,
  imports: [
    ActivityWeekGridComponent,
    AnchoredPanelDirective,
    AnchoredPickerPopover,
    CdkDrag,
    CdkDropList,
    AvatarComponent,
    BoardIconComponent,
    MenuDirective,
    NgTemplateOutlet,
    StatBarComponent,
    StatComponent,
    TooltipDirective,
  ],
  templateUrl: "./team-overview.component.html",
  styleUrl: "./team-overview.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamOverviewComponent {
  protected readonly cardDrag = inject(CardDragCoordinator);
  protected readonly dragStartDelay = CARD_DRAG_START_DELAY;
  readonly queueDropTargets = input<string[]>([]);
  readonly queueDraggableCardIds = input<ReadonlySet<string>>(new Set());

  private readonly api = inject(ApiClient);
  private readonly queries = inject(CachedViewService);
  private readonly clock = inject(MinuteClockService);
  protected readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;
  protected readonly rankHeat = priorityRankHeat;
  protected readonly activityDays = OVERVIEW_ACTIVITY_DAYS;

  /** "my" is the viewer's own overview on My Cards; see the class comment. */
  readonly lens = input<"my" | "team">("team");
  readonly solo = computed(() => this.lens() === "my");

  /* Section tooltips speak about the person: "their" on Team Cards, "your" on My Cards. */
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
   * everyone. A focus on someone this overview has no lane for (scope changed under it) shows
   * everyone rather than an empty page.
   */
  readonly focusedUserId = input<string | null>(null);
  /** Whether the page's dock is showing, so the docked person's lane says so. */
  readonly upNextOpen = input(false);
  /** The person strip, names and "+n more": focus this person, or null for everyone. The page owns focus. */
  readonly focusChanged = output<string | null>();
  /**
   * Whether queue writes can go out now (interaction-ready, not an offline copy). Each lane's Up
   * next section is then a drop target of its own, on top of the queue's own `canReorder`.
   */
  readonly queueEditable = input(false);
  /** A card dropped into (or queued from the menu or picker for) one person's Up next. */
  readonly upNextAdded = output<{ userId: string; cardId: string } & QueueAnchor>();
  /** A queued row dragged, or sent to the top or bottom, within its own Up next. */
  readonly upNextMoved = output<{ userId: string; priorityId: string } & QueueAnchor>();
  /** A queued row's Remove: out of the queue, still assigned. */
  readonly upNextRemoved = output<{ userId: string; priorityId: string }>();

  readonly events = signal<WorkDoneEvent[]>([]);
  readonly activityError = signal<string | null>(null);
  readonly activityLoading = signal(false);
  /**
   * The first activity load, before any events: everything derived from it (the lane's "Active …",
   * done in 7 days, who counts as quiet) is unknown rather than zero, so it shows as a skeleton
   * instead of a confident "0" or "no recent activity" that the response then contradicts. Later
   * refreshes keep the last numbers on screen.
   */
  readonly activityPending = computed(() => this.activityLoading() && this.events().length === 0);
  readonly showQuiet = signal(false);

  /** Viewer-local: whether to leave guests out of the strip and the lanes. */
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
    // A focused guest would otherwise leave their Up next docked beside a lane that is gone.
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

  /** Viewer-local, like the guests toggle: the order of the lanes. */
  readonly peopleSort = signal<PeopleSort>(storedPeopleSort());
  readonly sortOptions: { id: PeopleSort; label: string }[] = [
    { id: "overdue", label: $localize`:Team overview sort option, people with the most overdue cards first:Most overdue` },
    { id: "stuck", label: $localize`:Team overview sort option, people with the most cards stuck in progress first:Most stuck` },
    { id: "inProgress", label: $localize`:Team overview sort option, people with the most cards in progress first:Most in progress` },
    { id: "name", label: $localize`:Team overview sort option, people in alphabetical order:Name` },
  ];

  setPeopleSort(value: string): void {
    const sort = PEOPLE_SORTS.find((item) => item === value);
    if (!sort) return;
    this.peopleSort.set(sort);
    try {
      localStorage.setItem(SORT_PEOPLE_KEY, sort);
    } catch {
      // Storage can be unavailable in privacy mode; the order still applies for this visit.
    }
  }

  /**
   * A lone lane (My Cards, or one teammate picked) has the page to itself, so every section lists
   * all its cards; the page scrolls and the column heads stay pinned above them. The team grid keeps
   * each lane to a summary, where "+n more" opens that person's lane.
   */
  readonly lone = computed(() => this.solo() || this.focusedUserId() !== null);

  /** "+n more" in the team grid: open that person's lane (the page focuses them and docks their queue). */
  openLane(userId: string): void {
    this.focusChanged.emit(userId);
  }

  /** Each person's selected count, by user id. Absent means the lane's sections. */
  readonly selectedStats = signal<ReadonlyMap<string, OverviewStat>>(new Map());
  private loadSeq = 0;
  private loadedKey: string | null = null;

  /**
   * In-progress work nobody owns. Every lane is a person, so an unassigned card in an In progress
   * list would otherwise be invisible here, and it is exactly the work a manager needs to hand out.
   * A separate query because the team lens only returns cards assigned to teammates.
   */
  readonly unowned = signal<{ cards: WireCardSummary[]; total: number } | null>(null);
  private unownedSeq = 0;

  private readonly profiles = inject(UserProfileCardService);
  private readonly auth = inject(AuthService);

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
      // Keyed on a joined string, not the lanes themselves: the lanes are a fresh array on every
      // clock tick and card change, and only who is shown (and how much history) decides a fetch.
      const key = this.completedKey();
      this.refreshVersion();
      // Untracked: the load reads and writes `completed`, which must not re-run this effect.
      untracked(() => void this.loadCompleted(key));
    });
  }

  /**
   * Each lane's Completed grid, from the profile endpoint, so it matches the profile card exactly:
   * every board the viewer can open, not this page's scope and filters. One fetch per lane on
   * screen; the service's one-minute cache bounds realtime refreshes to one fetch a minute per
   * person while still picking up a completion made here. Twelve weeks in the team grid (every lane
   * the same window), the full history on a lone lane, which has the width to show it.
   */
  readonly completedWeeks = computed(() => this.lone() ? COMPLETED_HISTORY_WEEKS : LANE_COMPLETED_WEEKS);
  private readonly completedKey = computed(() =>
    `${this.completedWeeks()}|${this.activePeople().map((item) => item.person.userId).join(",")}`
  );
  readonly completed = signal<ReadonlyMap<string, { counts: ReadonlyMap<string, number>; today: string; weeks: number } | "error">>(new Map());
  private completedSeq = 0;
  /** A day in a grid opens Work done on it, for this person; the page owns that switch. */
  readonly completedDaySelected = output<{ userId: string; date: string }>();

  private async loadCompleted(key: string): Promise<void> {
    const seq = ++this.completedSeq;
    const [weeksText, ids] = key.split("|");
    const userIds = ids ? ids.split(",") : [];
    const weeks = Number(weeksText);
    const current = this.completed();
    // Keep what is on screen for people still shown, so a refresh never blanks a grid; drop the rest.
    this.completed.set(new Map(userIds.flatMap((userId) => {
      const value = current.get(userId);
      return value && value !== "error" ? [[userId, value] as const] : [];
    })));
    await Promise.all(userIds.map(async (userId) => {
      try {
        const profile = await this.profiles.load(userId, null, { activityWeeks: weeks });
        if (seq !== this.completedSeq) return;
        const value = {
          counts: new Map(profile.activity.byDay.map((day) => [day.date, day.count])),
          today: profile.today,
          weeks: Math.max(1, Math.floor(profile.activity.days / 7)),
        };
        this.completed.update((map) => new Map(map).set(userId, value));
      } catch {
        if (seq !== this.completedSeq) return;
        // Offline or refused: keep an earlier grid if there is one rather than swapping it for an error.
        this.completed.update((map) => map.get(userId) && map.get(userId) !== "error" ? map : new Map(map).set(userId, "error"));
      }
    }));
  }

  completedFor(userId: string): { counts: ReadonlyMap<string, number>; today: string; weeks: number } | null {
    const value = this.completed().get(userId);
    return value && value !== "error" ? value : null;
  }

  completedFailed(userId: string): boolean {
    return this.completed().get(userId) === "error";
  }

  completedTooltip(name: string): string {
    if (this.solo()) return $localize`:Tooltip on your own profile's completed-cards grid; Work done is a board view:Cards you completed on boards you can open, counted as on Work done`;
    return $localize`:Tooltip on a profile's completed-cards grid; Work done is a board view:Cards ${name}:name: completed on boards you can open, counted as on Work done`;
  }

  /** The Completed caption, which is also the toggle listing those cards. */
  doneLabel(count: number): string {
    return icu(
      $localize`:Team overview Completed caption, a button listing the cards:{count, plural, =0 {None done in the last {days} days} one {# done in the last {days} days} other {# done in the last {days} days}}`,
      { count, days: OVERVIEW_ACTIVITY_DAYS },
    );
  }

  private readonly alertDaysByWorkspace = computed(() => new Map(this.workspaces().map((workspace) => [workspace.id, workspace.inProgressAlertDays])));
  private readonly timeZoneByWorkspace = computed(() => new Map(this.workspaces().map((workspace) => [workspace.id, workspace.timeZone])));
  private readonly firstNames = computed(() => new Map(this.people().map((person) => [person.userId, person.displayName.split(" ")[0] ?? person.displayName])));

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
   * Queueing never changes a card's assignee or list, so a card can only join the queue of someone
   * it is already assigned to.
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
   * be dragged from either lane; the section it lands in decides whose queue it joins (see the
   * predicate). Only sections actually rendered count, or a row would offer a drag with nowhere to
   * land (a docked queue, or one whose cards are all hidden from the viewer).
   */
  private readonly inlineQueueableCardIds = computed(() => {
    const byPerson = this.queueableCardsByPerson();
    return new Set(this.upNextDropTargetUserIds().flatMap((userId) => [...byPerson.get(userId) ?? []]));
  });
  isRowDraggable(cardId: string): boolean {
    return this.queueDraggableCardIds().has(cardId) || this.inlineQueueableCardIds().has(cardId);
  }

  /**
   * Arrow property: CDK calls the predicate unbound. The list's data is the queue owner's id. A
   * queued row reorders within its own section, or, dragged into another lane, queues the same card
   * for that person too (a copy, like every other overview row: it stays in the first queue).
   */
  readonly canEnterUpNext = (drag: CdkDrag<OverviewDragData>, drop: CdkDropList<string>): boolean => {
    const data = drag.data;
    if (data.kind === "priority" && drag.dropContainer === drop) return true;
    return this.queueableCardsByPerson().get(drop.data)?.has(data.card.id) ?? false;
  };

  upNextDropListId(userId: string): string {
    return `overview-up-next-${userId}`;
  }

  /**
   * The Up next sections on screen that take drops, for the overview's source rows to connect to.
   * Only lists actually rendered: CDK warns on a connection it cannot resolve.
   */
  private readonly upNextDropTargetUserIds = computed(() =>
    this.activePeople()
      .filter((item) => !item.drillDown && item.upNext?.editable && !this.isDocked(item.person.userId)
        && !(item.upNext.total > 0 && item.upNext.hidden === item.upNext.total))
      .map((item) => item.person.userId)
  );
  readonly upNextDropTargets = computed(() => this.upNextDropTargetUserIds().map((userId) => this.upNextDropListId(userId)));
  readonly rowDropTargets = computed(() => [...this.queueDropTargets(), ...this.upNextDropTargets()]);

  /**
   * Anchor the drop on its visible neighbours: the search can thin the section, only the head shows
   * in the team grid, and entries hidden from the viewer are left out, so an index means nothing to
   * the server, but "before this entry" does.
   */
  onUpNextDropped(userId: string, rows: OverviewRow[], event: CdkDragDrop<string, unknown, OverviewDragData>): void {
    const data = event.item.data;
    const sameList = event.previousContainer === event.container;
    const priorityId = data.kind === "priority" && sameList ? data.priorityId : null;
    if (priorityId && event.previousIndex === event.currentIndex) return;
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

  /* ── The Up next row menu ─────────────────────────────────────────────────────
   *
   * The keyboard and touch way to do what dragging does, so nothing about the queue needs a precise
   * drag: to the top or bottom of the whole queue (the anchors name the ends, so entries hidden by
   * the summary's limit or the viewer's access count too), onto another assignee's queue, or out.
   */
  readonly rowMenu = signal<RowMenu | null>(null);

  openRowMenu(userId: string, row: OverviewRow, event: MouseEvent): void {
    event.stopPropagation();
    const current = this.rowMenu();
    if (current?.priorityId === row.priorityId) {
      this.rowMenu.set(null);
      return;
    }
    if (!row.priorityId) return;
    this.rowMenu.set({ userId, priorityId: row.priorityId, card: row.card, anchor: event.currentTarget as HTMLElement, others: false });
  }

  showQueueForOthers(): void {
    this.rowMenu.update((menu) => menu ? { ...menu, others: !menu.others } : null);
  }

  moveToTop(): void {
    const menu = this.rowMenu();
    this.rowMenu.set(null);
    if (menu) this.upNextMoved.emit({ userId: menu.userId, priorityId: menu.priorityId, afterId: null });
  }

  moveToBottom(): void {
    const menu = this.rowMenu();
    this.rowMenu.set(null);
    if (menu) this.upNextMoved.emit({ userId: menu.userId, priorityId: menu.priorityId, beforeId: null });
  }

  removeFromMenu(): void {
    const menu = this.rowMenu();
    this.rowMenu.set(null);
    if (menu) this.upNextRemoved.emit({ userId: menu.userId, priorityId: menu.priorityId });
  }

  /** Joins the end of their queue; it also stays in this one, as with a drag between lanes. */
  queueFor(userId: string): void {
    const menu = this.rowMenu();
    this.rowMenu.set(null);
    if (menu && this.canEnterUpNextCard(userId, menu.card.id)) this.upNextAdded.emit({ userId, cardId: menu.card.id, beforeId: null });
  }

  /** The other assignees whose queue would take the menu's card, by name. */
  readonly queueTargets = computed(() => {
    const menu = this.rowMenu();
    if (!menu) return [];
    const byPerson = this.queueableCardsByPerson();
    return this.people().filter((person) => person.userId !== menu.userId && byPerson.get(person.userId)?.has(menu.card.id));
  });

  readonly isFirstQueued = (userId: string, priorityId: string): boolean =>
    this.queues().find((lane) => lane.target.userId === userId)?.queue.items.find((item) => item.card)?.id === priorityId;
  readonly isLastQueued = (userId: string, priorityId: string): boolean =>
    this.queues().find((lane) => lane.target.userId === userId)?.queue.items.filter((item) => item.card).at(-1)?.id === priorityId;

  rowMenuLabel(title: string): string {
    return $localize`:Button opening the Up next actions for one card:Up next actions for ${title}:card:`;
  }

  /* ── "Queue a card" ───────────────────────────────────────────────────────────
   *
   * A picker of the person's cards their queue would take, appended at the end. The button way in
   * for touch and keyboard, where dragging from Assigned is impractical; the same pool and grouping
   * as the dock's "+" (shared priorityAddGroups).
   */
  readonly queuePickerFor = signal<string | null>(null);

  toggleQueuePicker(userId: string): void {
    this.queuePickerFor.update((current) => current === userId ? null : userId);
  }

  readonly queuePickerGroups = computed<PickerGroup[]>(() => {
    const userId = this.queuePickerFor();
    if (!userId) return [];
    const ids = this.queueableCardsByPerson().get(userId) ?? new Set<string>();
    const cards: PriorityAddableCard[] = (this.openCardsByPerson().get(userId) ?? [])
      .filter((card) => ids.has(card.id))
      .map((card) => {
        const board = this.boardsById().get(card.boardId);
        const list = this.listsById().get(card.listId);
        return {
          id: card.id,
          title: card.title,
          key: card.key,
          boardId: card.boardId,
          boardName: board?.name ?? "",
          boardIcon: board?.icon ?? null,
          boardIconColor: board?.iconColor ?? null,
          listId: card.listId,
          listName: list?.name ?? "",
          listIcon: list?.icon ?? null,
          listColor: list?.color ?? null,
          dueDateLocalDate: card.dueDateLocalDate ?? null,
          dueDateSlot: card.dueDateSlot ?? null,
          dueDateTimezone: card.dueDateTimezone ?? null,
        };
      })
      .sort((a, b) => a.boardName.localeCompare(b.boardName) || a.listName.localeCompare(b.listName));
    return priorityAddGroups(cards, { showCardKeys: this.showCardKeys() });
  });

  canQueueFor(userId: string): boolean {
    return (this.queueableCardsByPerson().get(userId)?.size ?? 0) > 0;
  }

  onQueuePicked(userId: string, cardId: string): void {
    this.queuePickerFor.set(null);
    if (this.canEnterUpNextCard(userId, cardId)) this.upNextAdded.emit({ userId, cardId, beforeId: null });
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

      // Their own latest touch per open card still theirs, live card over the event's copy (the feed
      // is a point-in-time read; the card set is kept current by realtime).
      const recentTouches = new Map([...(touches.get(person.userId)?.values() ?? [])]
        .filter((touch) => {
          const card = cardsById.get(touch.card.id) ?? touch.card;
          return !card.completedAt && !card.archivedAt && card.assigneeIds.includes(person.userId) && !inProgressIds.has(card.id);
        })
        .map((touch) => [touch.card.id, touch] as const));

      // The whole visible queue; the lane shows its head and "+n more" opens the rest.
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
        recentTouches,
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
    const lone = this.lone();
    const sectionLimit = lone ? Number.POSITIVE_INFINITY : SECTION_LIMIT;

    return this.bases().map((base) => {
      const userId = base.person.userId;
      const laneRow = (card: WireCardSummary, note: string | null = null): OverviewRow => {
        const queueRank = base.queueRanks.get(card.id);
        const row = this.row(card, nowMs, note, { personId: userId });
        return queueRank ? { ...row, queueRank } : row;
      };
      const inProgressRows = base.inProgressAll.slice(0, sectionLimit).map((card) => laneRow(card));
      const queueWritable = !!base.upNext?.canEdit && this.queueEditable();
      const docked = this.isDocked(userId);
      // A lone lane is the opened lane: its whole queue. The team grid shows the head.
      const upNext = base.upNext
        ? {
            rows: base.upNext.entries.slice(0, sectionLimit).map(({ card, rank, priorityId, curatable }) => ({
              ...this.row(card, nowMs, null, { personId: userId }),
              rank,
              priorityId,
              locked: !(queueWritable && curatable),
            })),
            more: Math.max(0, base.upNext.entries.length - sectionLimit),
            total: base.upNext.total,
            hidden: base.upNext.hidden,
            canEdit: base.upNext.canEdit,
            editable: base.upNext.canEdit && this.queueEditable(),
          }
        : null;
      const doneRow = ({ at, card }: { at: string; card: WireCardSummary }) =>
        this.row(card, nowMs, $localize`:Overview row note, e.g. "Done 2h ago":Done ${formatRelativeTime(at, { now })}:time:`, { withDue: false });

      // Assigned means "not already in progress or queued", so each card shows once per lane and
      // a gap in the queue is easy to spot. In progress claims all its cards, not just the rows it
      // lists, so its "+N more" counts them once and unfolding it never reshuffles Assigned. While
      // this person's queue is docked the lane's Up next section is not rendered, so queued cards
      // stay under Assigned (with their rank): the dock is a separate pane, and the lane would
      // otherwise drop exactly the most important cards from its own columns.
      const claimed = new Set([
        ...base.inProgressAll.map((card) => card.id),
        ...(base.upNext && !docked ? base.queueRanks.keys() : []),
      ]);
      const assignedAll = base.byAgenda.filter(({ card }) => !claimed.has(card.id));
      const overdueCards = base.byAgenda
        .filter(({ card }) => isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, now))
        .map(({ card }) => card);
      const stuck = base.inProgressAll.map((card) => isInProgressTooLong(card, nowMs, this.alertDaysFor(card)));
      const inProgressTooLong = stuck.filter(Boolean).length;
      const touchNoteFor = (cardId: string) => {
        const touch = base.recentTouches.get(cardId);
        return touch ? touchNote(touch.verb, formatRelativeTime(touch.at, { now })) : null;
      };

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
          tooltip: this.solo()
            ? $localize`:My overview stat tooltip:All your open cards`
            : $localize`:Team overview stat tooltip:All their open cards`,
        },
        {
          key: "inProgress",
          label: $localize`:Team overview stat:In progress`,
          value: counts.inProgress,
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
          tooltip: this.solo()
            ? $localize`:My overview stat tooltip:Your open cards past due`
            : $localize`:Team overview stat tooltip:Their open cards past due`,
        },
        {
          key: "done",
          label: $localize`:Team overview stat, cards completed in the last N days:Done ${OVERVIEW_ACTIVITY_DAYS}:days:d`,
          value: counts.done,
          tooltip: this.solo()
            ? $localize`:My overview stat tooltip:Cards you completed in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`
            : $localize`:Team overview stat tooltip:Cards they completed in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`,
        },
      ];

      const selection = selected.get(userId) ?? null;
      const stat = selection === "inProgress" && !this.inProgressEnabled() ? null : selection;
      let drillDown: PersonOverview["drillDown"] = null;
      if (stat) {
        const rows = stat === "open"
          ? base.byAgenda.map(({ card }) => laneRow(card))
          : stat === "inProgress"
            ? base.inProgressAll.map((card) => laneRow(card))
            : stat === "overdue"
              ? overdueCards.map((card) => laneRow(card))
              : base.doneAll.map(doneRow);
        const empty = {
          open: $localize`:Team overview drill-down empty state:No open cards`,
          inProgress: this.hasInProgressLists()
            ? $localize`:Team overview empty state:Nothing in progress`
            : $localize`:Team overview empty state:No lists are marked In progress yet — mark them in workspace settings`,
          overdue: $localize`:Team overview drill-down empty state:Nothing overdue`,
          done: $localize`:Team overview drill-down empty state:Nothing completed in the last ${OVERVIEW_ACTIVITY_DAYS}:days: days`,
        }[stat];
        // Each drill-down wears the icon and colour of the section it expands.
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
        pips: stuck.slice(0, PIP_LIMIT),
        stats: stats.filter((item) => this.inProgressEnabled() || item.key !== "inProgress"),
        lastActiveAt: base.lastActiveAt,
        recentCount: base.recentTouches.size,
        inProgressRows,
        inProgressMore: Math.max(0, base.inProgressAll.length - sectionLimit),
        upNext,
        assigned: assignedAll.slice(0, sectionLimit).map(({ card }) => laneRow(card, touchNoteFor(card.id))),
        assignedMore: Math.max(0, assignedAll.length - sectionLimit),
        assignedTotal: assignedAll.length,
        doneRows: base.doneAll.slice(0, sectionLimit).map(doneRow),
        drillDown,
      };
    });
  });

  /** The summary strip's labels, the same words as each lane's counts. */
  protected readonly statLabels = {
    overdue: $localize`:Team overview stat:Overdue`,
    inProgress: $localize`:Team overview stat:In progress`,
    done: $localize`:Team overview stat, cards completed in the last N days:Done ${OVERVIEW_ACTIVITY_DAYS}:days:d`,
  };

  statFor(item: PersonOverview, key: OverviewStat): StatItem | undefined {
    return item.stats.find((stat) => stat.key === key);
  }

  /** The lane's order (see peopleSort); name breaks ties so equal lanes never swap on a refresh. */
  private readonly sortedOverviews = computed(() => {
    const sort = this.peopleSort();
    const byName = (a: PersonOverview, b: PersonOverview) => a.person.displayName.localeCompare(b.person.displayName);
    const metric = (item: PersonOverview): number => {
      switch (sort) {
        case "overdue": return item.overdue;
        case "stuck": return item.inProgressTooLong;
        case "inProgress": return item.inProgress;
        case "name": return 0;
      }
    };
    return [...this.overviews()].sort((a, b) => metric(b) - metric(a) || byName(a, b));
  });

  /**
   * Anyone with nothing open, nothing queued and no activity in the window. They collapse into one
   * line instead of a lane of empty sections, which on a large scope would push the people with
   * actual work below the fold.
   */
  readonly activePeople = computed(() => {
    const focused = this.focusedOverview();
    return focused ? [focused] : this.sortedOverviews().filter((item) => !this.isQuiet(item));
  });
  readonly quietPeople = computed(() => this.focusedOverview() ? [] : this.overviews().filter((item) => this.isQuiet(item)));

  /** The focused person's lane, shown even when they are quiet: they were picked on purpose. */
  readonly focusedOverview = computed(() => {
    const userId = this.focusedUserId();
    return userId ? this.overviews().find((item) => item.person.userId === userId) ?? null : null;
  });

  /** Everyone with a lane or a quiet row, in lane order, for the person strip. */
  readonly stripPeople = computed(() => this.sortedOverviews().map((item) => item.person));

  /**
   * The team at a glance, over the lanes on screen. Cards shared by two people count once, so the
   * strip is the number of cards, not the sum of the lanes.
   */
  readonly summary = computed(() => {
    const now = new Date(this.clock.now());
    const nowMs = now.getTime();
    const shown = new Set(this.activePeople().map((item) => item.person.userId));
    const overdue = new Set<string>();
    const stuck = new Set<string>();
    const inProgress = new Set<string>();
    const done = new Set<string>();
    for (const base of this.bases()) {
      if (!shown.has(base.person.userId)) continue;
      for (const { card } of base.byAgenda) {
        if (isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone, now)) overdue.add(card.id);
      }
      for (const card of base.inProgressAll) {
        inProgress.add(card.id);
        if (isInProgressTooLong(card, nowMs, this.alertDaysFor(card))) stuck.add(card.id);
      }
      for (const { card } of base.doneAll) done.add(card.id);
    }
    return { overdue: overdue.size, stuck: stuck.size, inProgress: inProgress.size, done: done.size };
  });

  /** The column headings' counts, over the lanes on screen. */
  readonly columnTotals = computed(() => {
    let inProgress = 0;
    let upNext = 0;
    let assigned = 0;
    for (const item of this.activePeople()) {
      inProgress += item.inProgress;
      upNext += item.upNext?.total ?? 0;
      assigned += item.assignedTotal;
    }
    return { inProgress, upNext, assigned };
  });

  /** Whether any lane shows its Up next column, so the heading row has one to name. */
  readonly anyUpNextColumn = computed(() => this.activePeople().some((item) => item.upNext && !this.isDocked(item.person.userId)));

  /** In progress, Up next and Assigned, less any not shown, for the lanes' shared column template. */
  readonly middleColumns = computed(() => (this.inProgressEnabled() ? 1 : 0) + (this.anyUpNextColumn() ? 1 : 0) + 1);

  readonly stuckTooltip = $localize`:Tooltip on the Team overview stuck count:In progress longer than the workspace’s alert`;

  stuckLabel(count: number): string {
    return icu($localize`:Team overview lane count of cards stuck in progress:{count, plural, other {# stuck}}`, { count });
  }

  overdueLabel(count: number): string {
    return icu($localize`:Team overview lane count of overdue cards, a button listing them:{count, plural, other {# overdue}}`, { count });
  }

  openLabel(count: number): string {
    return icu($localize`:Team overview lane count of open cards, a button listing them:{count, plural, other {# open}}`, { count });
  }

  inProgressLabel(count: number): string {
    return icu($localize`:Team overview lane count of cards in progress, a button listing them:{count, plural, other {# in progress}}`, { count });
  }

  weeksLabel(weeks: number): string {
    return icu($localize`:Team overview Completed column heading detail:{weeks, plural, one {# week} other {# weeks}}`, { weeks });
  }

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
    return item.open === 0 && item.done === 0 && item.recentCount === 0 && !item.upNext?.total;
  }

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
   * Whether the lane can claim "No activity in 7 days". A done-in-7-days credited from a hands-off
   * completion (see activity) is deliberately not the person's own activity, but saying "no
   * activity" right beside "1 done" reads as a contradiction, so the line is left out instead.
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
   * `note` is what the person did ("Moved 2h ago"). Every open card carries its days in status
   * while its In progress clock runs, and its due date in words; completed ones drop the due date,
   * which no longer matters. `personId` names the lane, so the card's other assignees read "with …".
   */
  private row(card: WireCardSummary, nowMs: number, note: string | null = null, options: { withDue?: boolean; personId?: string } = {}): OverviewRow {
    const board = this.boardsById().get(card.boardId);
    const list = this.listsById().get(card.listId);
    const withDue = options.withDue ?? true;
    const chip = board?.inProgressEnabled === false || !isInProgressRunning(card)
      ? null
      : timeInProgressChip(card, nowMs, this.alertDaysFor(card), this.timeZoneByWorkspace().get(card.workspaceId));
    const due = withDue ? dueWords(card, new Date(nowMs)) : null;
    const others = options.personId
      ? card.assigneeIds.filter((id) => id !== options.personId).flatMap((id) => this.firstNames().get(id) ?? [])
      : [];
    return {
      card,
      boardName: board?.name ?? "",
      boardIcon: board?.icon ?? null,
      boardColor: board?.iconColor ?? null,
      listName: list?.name ?? "",
      listIconClass: `ti ti-${list?.icon || "list"}`,
      listColor: list?.color ? `var(--color-${list.color})` : null,
      time: chip ? { ...chip, text: stintText(card, nowMs) } : null,
      due: due ? { text: due.short, tone: due.tone } : null,
      blocked: blockedChipLabel(card),
      note,
      withNames: others.length ? withLabel(others) : null,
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
        this.activityError.set($localize`:Team overview error:Recent activity couldn’t be loaded, so done counts and activity notes are missing.`);
      }
    } finally {
      if (seq === this.loadSeq) this.activityLoading.set(false);
    }
  }
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Wall-clock time in the running In progress stint, compact: "45m", "5h", then days ("11d"). Days
 * rather than the tracked-hours chip ("268h") because the question a lane answers is "how long has
 * this sat here", and nobody reads 268 working hours as eleven days.
 */
function stintText(card: WireCardSummary, nowMs: number): string {
  const since = card.inProgressSince ? new Date(card.inProgressSince).getTime() : nowMs;
  const ms = Math.max(0, nowMs - since);
  if (ms < MINUTE_MS) return $localize`:Time-in-progress chip - under one minute tracked:<1m`;
  if (ms < HOUR_MS) {
    const minutes = Math.floor(ms / MINUTE_MS);
    return $localize`:Time-in-progress chip - whole minutes tracked, e.g. 45m:${minutes}:minutes:m`;
  }
  if (ms < DAY_MS) {
    const hours = Math.floor(ms / HOUR_MS);
    return $localize`:Time-in-progress chip - whole hours tracked, e.g. 96h:${hours}:hours:h`;
  }
  const days = Math.floor(ms / DAY_MS);
  return $localize`:Days a card has sat in its current In progress stint, e.g. 11d:${days}:days:d`;
}

/** "with Grace", "with Grace and Henry", "with Grace +2". */
function withLabel(names: string[]): string {
  if (names.length === 1) return $localize`:Team overview row, the card's other assignee:with ${names[0]}:name:`;
  if (names.length === 2) return $localize`:Team overview row, the card's two other assignees:with ${names[0]}:first: and ${names[1]}:second:`;
  const more = names.length - 1;
  return $localize`:Team overview row, the card's other assignees, e.g. with Grace +2:with ${names[0]}:name: +${more}:count:`;
}

/** Each verb is a whole message, so word order can change with the language. */
function touchNote(verb: TouchVerb, time: string): string {
  switch (verb) {
    case "moved": return $localize`:Overview row note, e.g. "Moved 2h ago":Moved ${time}:time:`;
    case "created": return $localize`:Overview row note, e.g. "Created 2h ago":Created ${time}:time:`;
    case "ticked": return $localize`:Overview row note, a checklist item was ticked, e.g. "Ticked item 2h ago":Ticked item ${time}:time:`;
  }
}
