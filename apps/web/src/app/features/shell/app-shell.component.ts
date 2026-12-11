import { UnreadGlowDirective } from "./unread-glow.directive";
import { MenuDirective } from "../../shared/menu.directive";
import { ShortcutsSheetComponent } from "../../shared/shortcuts-sheet.component";
import { UserProfileCardService } from "../../shared/user-profile/user-profile-card.service";
import { UserProfilePopoverComponent } from "../../shared/user-profile/user-profile-popover.component";
import { KeyboardShortcutsService } from "../../core/keyboard/keyboard-shortcuts.service";
import { TOUCH_ONLY_QUERY } from "../../core/browser/input-modality";
import { mediaQuerySignal } from "../../shared/media-query.signal";
import { CdkDrag, CdkDropList, type CdkDragDrop } from "@angular/cdk/drag-drop";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { Dialog } from "@angular/cdk/dialog";
import { NgOptimizedImage, NgTemplateOutlet } from "@angular/common";
import type { OnDestroy, OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, untracked, viewChild, DestroyRef } from "@angular/core";
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from "@angular/router";
import type { MoveBoardResponse, NotificationSettingsResponse } from "@kanera/shared/dto";
import type { ServerToClientEvents } from "@kanera/shared/events";
import type { Board, BoardGroup, StandaloneBoardGroup } from "@kanera/shared/schema";
import type { Subscription } from "rxjs";
import { filter } from "rxjs/operators";
import { ApiClient, ORGANISATION_SWITCH_NAVIGATOR } from "../../core/api/api.client";
import { AuthService, authenticatedLandingPath } from "../../core/auth/auth.service";
import { PendingInvitationsService } from "../../core/board-invitations/pending-invitations.service";
import { STORAGE_KEYS, organisationStorageKey } from "../../core/browser/browser-contracts";
import { visibleSignedMediaUrl } from "../../core/media/signed-media-url";
import { BrowserPushService } from "../../core/notifications/browser-push.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { MyPrioritiesService } from "../../core/priorities/my-priorities.service";
import { KANERA_DOCS_URL } from "../../shared/docs-link.component";
import { PwaInstallService } from "../../core/install/pwa-install.service";
import { ToastService } from "../../shared/toast.service";
import { COMPOSE_TITLE_STATE, NEW_CARD_EVENT, type NewCardRequest } from "../board/new-card-request";
import { GettingStartedService } from "../../core/getting-started/getting-started.service";
import { ScratchpadPanelComponent } from "../scratchpad/scratchpad-panel.component";
import { ScratchpadService } from "../scratchpad/scratchpad.service";
import { ToastComponent } from "../../shared/toast.component";
import { OfflineCacheService, type GuestHomeGroup, type HomeGroup, type HomeResponse } from "../../core/offline/offline-cache.service";
import { SocketService } from "../../core/realtime/socket.service";
import { GlobalSearchService } from "../../core/search/global-search.service";
import { CommandPaletteService } from "../../core/search/command-palette.service";
import { StarredBoardsService } from "../../core/boards/starred-boards.service";
import { RecentBoardsService } from "../../core/recent-boards/recent-boards.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { AvatarComponent } from "../../shared/avatar.component";
import { BoardIconComponent } from "../../shared/board-icon.component";
import { DisconnectPromptComponent } from "../../shared/disconnect-prompt.component";
import { LogoComponent } from "../../shared/logo.component";
import { PanelStackService } from "../../shared/panel-stack.service";
import { ShellNavService } from "../../shared/shell-nav.service";
import { SupportSessionBannerComponent } from "../../shared/support-session-banner.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { UpdatePromptComponent } from "../../shared/update-prompt.component";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { NotificationsPanelComponent } from "../notifications/notifications-panel.component";
import { MyPrioritiesPanelComponent } from "../priorities/my-priorities-panel.component";
import { GlobalSearchOverlayComponent } from "../search/global-search-overlay.component";
import { StandaloneBoardCreateDialogComponent } from "../standalone-board/standalone-board-create.dialog";
import { CreateOrganisationDialogComponent, JoinOrganisationDialogComponent, type CreateOrganisationResult } from "./organisation-action.dialog";
import { byPosition } from "../../shared/position-sort";
import { applyPositions, withPosition } from "../../shared/positions";
import { icu } from "../../core/i18n/icu";
import { appLocale } from "../../core/i18n/locale";

function sortBoards<T extends { position: string }>(boards: T[]): T[] {
  return [...boards].sort(byPosition);
}

function sortBoardGroups<T extends { position: string }>(groups: T[]): T[] {
  return [...groups].sort(byPosition);
}

type SidebarBoardGroup = {
  id: string;
  title: string;
  boards: ShellBoard[];
};

type ShellBoard = Board & { disabledByPlan?: boolean };
type StandaloneBoardNavItem = { board: ShellBoard; homeGroup: HomeGroup | GuestHomeGroup };
type StarredBoardNavItem = StandaloneBoardNavItem & { tooltip: string };
type GuestContainer =
  | { kind: "workspace"; id: string; name: string; workspace: GuestHomeGroup }
  | { kind: "standaloneGroup"; id: string; name: string; boards: StandaloneBoardNavItem[] };
type GuestOrganisation = {
  clientId: string;
  clientName: string;
  containers: GuestContainer[];
  ungroupedStandaloneBoards: StandaloneBoardNavItem[];
};

type NavContextMenu = {
  label: string;
  /** Set for a board link, which offers Star/Unstar. */
  boardId?: string;
  url: string;
  canMarkAllRead: boolean;
  clearBoardSearch: boolean;
  isCurrentTarget: boolean;
  x: number;
  y: number;
};

type SidebarSwipe = {
  pointerId: number;
  startX: number;
  startY: number;
  startScrollTop: number;
  startWidth: number;
  currentWidth: number;
  startedCollapsed: boolean;
  horizontal: boolean;
  vertical: boolean;
};

@Component({
  selector: "k-app-shell",
  standalone: true,
  imports: [UnreadGlowDirective,CdkDrag, CdkDropList, CdkScrollable, MenuDirective, RouterOutlet, RouterLink, RouterLinkActive, NgOptimizedImage, NgTemplateOutlet, LogoComponent, AvatarComponent, BoardIconComponent, AnchoredPanelDirective, MyPrioritiesPanelComponent, NotificationsPanelComponent, ScratchpadPanelComponent, UpdatePromptComponent, DisconnectPromptComponent, ToastComponent, GlobalSearchOverlayComponent, TooltipDirective, SupportSessionBannerComponent, ShortcutsSheetComponent, UserProfilePopoverComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./app-shell.component.html",
  styleUrl: "./app-shell.component.scss",
  host: {
    "[style.--sidebar-swipe-width]": "sidebarSwipeWidth() === null ? null : sidebarSwipeWidth() + 'px'",
    // The bell, Up next and scratchpad triggers live in the sidebar utility row, so no page header
    // has to reserve a band for them. The token stays declared for the height contract only.
    "[style.--bell-clearance]": "'0px'",
    // The dock is a real third grid column, so the shell — which owns the grid — has to know about
    // it. Suppressed on mobile, where the panel leaves the grid and becomes a bottom sheet.
    "[class.scratchpad-docked]": "showScratchpad() && scratchpad.open() && !isScratchpadSheet()",
    "[class.scratchpad-resizing]": "scratchpadResizing()",
    "[style.--scratchpad-width.px]": "scratchpad.width()",
    // How far the notifications and Up next drawers' fixed elements must move left to stay over the
    // page instead of the dock. Published here because those live in sibling components that position
    // against the viewport, and the shell is the only place that knows the dock's current width. 0
    // whenever the dock is closed or in sheet mode.
    "[style.--scratchpad-dock-offset.px]": "showScratchpad() && scratchpad.open() && !isScratchpadSheet() ? scratchpad.width() : 0",
  },
})
export class AppShellComponent implements OnInit, OnDestroy {
  private readonly api = inject(ApiClient);
  readonly profileCards = inject(UserProfileCardService);
  private readonly navigateAfterOrganisationSwitch = inject(ORGANISATION_SWITCH_NAVIGATOR);
  private readonly auth = inject(AuthService);
  private readonly browserPush = inject(BrowserPushService);
  readonly pwaInstall = inject(PwaInstallService);
  private readonly toast = inject(ToastService);
  private readonly dialog = inject(Dialog);
  private readonly palette = inject(CommandPaletteService);
  private readonly recentBoards = inject(RecentBoardsService);
  protected readonly starredBoards = inject(StarredBoardsService);
  protected readonly notifications = inject(NotificationsService);
  private readonly pendingInvitations = inject(PendingInvitationsService);
  protected readonly myPriorities = inject(MyPrioritiesService);
  protected readonly scratchpad = inject(ScratchpadService);
  protected readonly scratchpadResizing = signal(false);
  private readonly offlineCache = inject(OfflineCacheService);
  protected readonly offlineCacheError = computed(() => this.offlineCache.persistenceError?.() ?? null);
  private readonly panelStack = inject(PanelStackService);
  private readonly shellNav = inject(ShellNavService);
  private readonly router = inject(Router);
  private readonly sockets = inject(SocketService);
  readonly online = this.sockets.online;
  private readonly workspaceService = inject(WorkspaceService);
  private readonly upgradePrompt = inject(UpgradePromptService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly search = inject(GlobalSearchService);
  readonly gettingStarted = inject(GettingStartedService);
  // Escape stays here rather than in the shortcuts registry: it must close shell chrome even while
  // focus is in an input, which the registry's bare-key guard would prevent.
  private readonly handleDocumentKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.onEscape();
  };
  private readonly handleHostClick = (event: MouseEvent) => {
    if (!this.suppressSidebarClick) return;
    this.suppressSidebarClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  private readonly handleHostPointerDown = (event: PointerEvent) => this.onSidebarPointerDown(event);
  private readonly handleHostPointerMove = (event: PointerEvent) => this.onSidebarPointerMove(event);
  private readonly handleHostPointerUp = (event: PointerEvent) => this.onSidebarPointerUp(event);
  private readonly handleHostPointerCancel = (event: PointerEvent) => this.onSidebarPointerCancel(event);
  private readonly handleTouchStart = (event: TouchEvent) => this.onNotificationsSwipeStart(event);
  private readonly handleTouchMove = (event: TouchEvent) => this.onNotificationsSwipeMove(event);
  private readonly handleTouchEnd = () => {
    this.notificationsSwipe = null;
  };

  readonly environmentBannerLabel = computed(() => {
    const environmentName = this.user()?.kaneraEnvironment;
    if (!environmentName || environmentName === "production") return null;
    return environmentName[0]!.toLocaleUpperCase() + environmentName.slice(1);
  });
  readonly groups = signal<HomeGroup[]>([]);
  // Old offline shells have no kind; treating that as standard keeps their existing presentation.
  readonly standardGroups = computed(() => this.groups().filter((group) => (group.workspace as { kind?: string }).kind !== "board"));
  readonly standaloneGroups = computed(() => this.groups().filter((group) => (group.workspace as { kind?: string }).kind === "board"));
  readonly guestGroups = signal<GuestHomeGroup[]>([]);
  readonly standaloneBoardGroups = signal<StandaloneBoardGroup[]>([]);
  readonly ownStandaloneBoardGroups = computed(() => this.standaloneNavigationGroups(this.standaloneGroups()));
  readonly ownUngroupedStandaloneBoards = computed(() => this.standaloneNavigationUngrouped(this.standaloneGroups()));
  /** The rail's standalone boards: grouped first, then ungrouped, less those already starred above. */
  readonly railStandaloneBoards = computed(() => {
    const starred = this.railStarredIds();
    return [
      ...this.ownStandaloneBoardGroups().flatMap((group) => group.boards),
      ...this.ownUngroupedStandaloneBoards(),
    ].filter((item) => !starred.has(item.board.id));
  });
  readonly guestOrganisations = computed<GuestOrganisation[]>(() => {
    const metadata = new Map(this.standaloneBoardGroups().map((group) => [group.id, group]));
    const organisations = new Map<string, { clientName: string; standard: GuestHomeGroup[]; standalone: StandaloneBoardNavItem[] }>();
    for (const workspace of this.guestGroups()) {
      const entry = organisations.get(workspace.workspace.clientId) ?? { clientName: workspace.clientName, standard: [], standalone: [] };
      if (workspace.workspace.kind === "board") {
        for (const board of this.filteredBoards(workspace)) entry.standalone.push({ board, homeGroup: workspace });
      } else if (this.shouldShowGuestGroup(workspace)) {
        entry.standard.push(workspace);
      }
      organisations.set(workspace.workspace.clientId, entry);
    }
    return [...organisations.entries()].map(([clientId, entry]) => {
      const byGroup = new Map<string, StandaloneBoardNavItem[]>();
      const ungroupedStandaloneBoards: StandaloneBoardNavItem[] = [];
      for (const item of entry.standalone) {
        const groupId = item.board.standaloneGroupId;
        if (!groupId || !metadata.has(groupId)) ungroupedStandaloneBoards.push(item);
        else byGroup.set(groupId, [...(byGroup.get(groupId) ?? []), item]);
      }
      const containers: GuestContainer[] = [
        ...entry.standard.map((workspace): GuestContainer => ({ kind: "workspace", id: workspace.workspace.id, name: workspace.workspace.name, workspace })),
        ...[...byGroup].map(([id, boards]): GuestContainer => ({ kind: "standaloneGroup", id, name: metadata.get(id)!.title, boards: boards.sort((a, b) => Number(a.board.position) - Number(b.board.position) || a.board.name.localeCompare(b.board.name, appLocale())) })),
      ].sort((a, b) => a.name.localeCompare(b.name, appLocale()));
      const org: GuestOrganisation = { clientId, clientName: entry.clientName, containers, ungroupedStandaloneBoards: ungroupedStandaloneBoards.sort((a, b) => Number(a.board.position) - Number(b.board.position) || a.board.name.localeCompare(b.board.name, appLocale())) };
      // A guest with a single board in an organisation gains nothing from the workspace/group
      // headings in between; show that board directly under the organisation instead.
      const boards = this.guestCollapsedBoards(org);
      return boards.length === 1 ? { ...org, containers: [], ungroupedStandaloneBoards: boards } : org;
    }).filter((org) => org.containers.length > 0 || org.ungroupedStandaloneBoards.length > 0)
      .sort((a, b) => a.clientName.localeCompare(b.clientName, appLocale()));
  });
  /**
   * The starred section, in the user's order. Resolved against the directory the sidebar already
   * holds, so a star on a board this organisation cannot show (another organisation's board, lost
   * access, deleted) simply does not render. Held through a drop by `pendingStarOrder` so the row
   * lands where it was dropped while the write is in flight.
   */
  readonly starredNavBoards = computed<StarredBoardNavItem[]>(() => {
    const byId = new Map<string, StandaloneBoardNavItem>();
    for (const homeGroup of [...this.groups(), ...this.guestGroups()]) {
      for (const board of homeGroup.boards as ShellBoard[]) byId.set(board.id, { board, homeGroup });
    }
    return this.starredBoards.boardIds().flatMap((boardId) => {
      const item = byId.get(boardId);
      if (!item) return [];
      // Standalone boards live in a hidden one-board workspace named after the board, so only a real
      // workspace adds anything; it tells two same-named boards apart.
      const isStandalone = (item.homeGroup.workspace as { kind?: string }).kind === "board";
      const tooltip = this.isPlanDisabled(item.board) ? this.planDisabledLabel(item.board)
        : isStandalone ? item.board.name
          : $localize`:Tooltip on a starred board in the sidebar — the board, then its workspace:${item.board.name}:board: · ${item.homeGroup.workspace.name}:workspace:`;
      return [{ ...item, tooltip }];
    });
  });
  /**
   * Boards the rail already shows in its starred block. The rail lists every board once, starred
   * first, so the workspace sections below leave these out; the expanded tree keeps them in both
   * places, because there the workspace heading gives the repeat its context.
   */
  private readonly railStarredIds = computed(() => new Set(this.boardSearchTerm() ? [] : this.starredNavBoards().map((item) => item.board.id)));
  readonly usingOfflineShell = signal(false);
  readonly user = this.auth.user;
  readonly showScratchpad = computed(() => this.user()?.showScratchpad ?? true);
  // String queries keep the component classes out of the eager shell import graph. The types
  // still describe their public API without preventing Angular from deferring the components.
  readonly notificationsPanel = viewChild<NotificationsPanelComponent>("notificationsPanel");
  readonly prioritiesPanel = viewChild<MyPrioritiesPanelComponent>("prioritiesPanel");
  readonly pendingPanel = signal<"notifications" | "priorities" | null>(null);
  /** Open, or requested while its lazy component downloads: drives the trigger's pressed look and aria-expanded. */
  readonly prioritiesOpen = computed(() => this.pendingPanel() === "priorities" || (this.prioritiesPanel()?.open() ?? false));
  readonly notificationsOpen = computed(() => this.pendingPanel() === "notifications" || (this.notificationsPanel()?.open() ?? false));

  private readonly openDeferredPanel = effect(() => {
    const pending = this.pendingPanel();
    const panel = pending === "notifications" ? this.notificationsPanel()
      : pending === "priorities" ? this.prioritiesPanel() : undefined;
    if (!panel) return;
    // A first click can precede the lazy component's creation. Consume only the latest request,
    // so switching triggers or pressing Escape during download never opens a stale drawer.
    this.pendingPanel.set(null);
    untracked(() => panel.toggle());
  });

  /**
   * Notifications and Up next open from the same edge into the same space, so only one may be open:
   * opening one closes the other first. Both panels stay ignorant of each other; the shell, which
   * owns both triggers, is the one place that knows there are two.
   */
  togglePanel(which: "notifications" | "priorities"): void {
    // On a phone the trigger sits in the open nav drawer, which stacks above the panels: close it so
    // the panel it opened is what the user sees.
    this.closeMobileSidebar();
    const wasPending = this.pendingPanel() === which;
    this.pendingPanel.set(null);
    const other = which === "notifications" ? this.prioritiesPanel() : this.notificationsPanel();
    if (other?.open()) other.close();
    const panel = which === "notifications" ? this.notificationsPanel() : this.prioritiesPanel();
    if (panel) panel.toggle();
    else if (!wasPending) this.pendingPanel.set(which);
  }
  openShortcuts() {
    this.closeUserMenu();
    this.shortcutsOpen.set(true);
  }

  installKanera(): void {
    if (!this.online()) return;
    this.closeUserMenu();
    void this.pwaInstall.prompt().catch(() => {
      this.toast.error($localize`Could not open the install prompt. Open the account menu for installation steps.`);
    });
  }

  readonly scratchpadTooltip = computed(() => `${this.scratchpad.open() ? $localize`:Tooltip — close the scratchpad panel:Close scratchpad` : $localize`:Tooltip — the scratchpad panel button:Scratchpad`} · .`);
  readonly text = {
    home: $localize`:Sidebar link to the home page:Home`,
    myCards: $localize`:Sidebar link to the My Cards page:My Cards`,
    teamCards: $localize`:Sidebar link to the Team Cards page:Team Cards`,
    expandSidebar: $localize`:Button — expand the sidebar:Expand sidebar`,
    collapseSidebar: $localize`:Button — collapse the sidebar:Collapse sidebar`,
    me: $localize`:Fallback name for the signed-in user's avatar:Me`,
    logo: $localize`:Alt text for an organisation logo without a name:Logo`,
    accountMenu: $localize`:Button — open the account menu:Account menu`,
    search: $localize`:Button — open the global search dialog:Search`,
  };
  // Search only opens the search dialog, so it is an icon button; its shortcut lives in the tooltip.
  readonly searchTooltip = computed(() => {
    const shortcut = this.searchShortcutLabel();
    return shortcut ? `${this.text.search} · ${shortcut}` : this.text.search;
  });
  // "Up next" is the personal priority queue; U is its keyboard shortcut.
  readonly upNextLabel = computed(() => {
    const total = this.myPriorities.totalCount();
    const overdue = this.myPriorities.overdueCount();
    const name = total === 0
      ? $localize`:Button — the Up next panel:Up next`
      : overdue > 0
        ? icu($localize`:Accessible name of the Up next button:Up next ({total, plural, other {# cards}}, {overdue, plural, other {# overdue}})`, { total, overdue })
        : icu($localize`:Accessible name of the Up next button:Up next ({total, plural, other {# cards}})`, { total });
    return this.myPriorities.changedSinceSeen()
      ? $localize`:Accessible name of the Up next button after someone else changed the user's queue; the button's usual name comes first:${name}:name:, changed by someone else`
      : name;
  });
  readonly upNextTooltip = computed(() => {
    const overdue = this.myPriorities.overdueCount();
    if (this.myPriorities.changedSinceSeen()) {
      return overdue > 0
        ? icu($localize`:Tooltip of the Up next button after someone else changed the user's queue; U is its keyboard shortcut:Up next · Changed by someone else · {overdue, plural, other {# overdue}} · U`, { overdue })
        : $localize`:Tooltip of the Up next button after someone else changed the user's queue; U is its keyboard shortcut:Up next · Changed by someone else · U`;
    }
    return overdue > 0
      ? icu($localize`:Tooltip of the Up next button; U is its keyboard shortcut:Up next · {overdue, plural, other {# overdue}} · U`, { overdue })
      : $localize`:Tooltip of the Up next button; U is its keyboard shortcut:Up next · U`;
  });
  readonly notificationsLabel = computed(() => {
    const unread = this.notifications.unreadCardCount();
    return unread > 0
      ? icu($localize`:Accessible name of the notifications button:Notifications ({unread, plural, other {# unread}})`, { unread })
      : $localize`:Accessible name of the notifications button:Notifications`;
  });
  // The tooltip says why the badge is there (the unread count), as Up next's does; N is the shortcut.
  readonly notificationsTooltip = computed(() => `${this.notificationsLabel()} · N`);
  boardSettingsLabel(boardName: string): string {
    return $localize`:Accessible name of a board's settings link:${boardName}:board: settings`;
  }
  readonly userMenuTooltip = computed(() => {
    const user = this.user();
    return user ? `${user.displayName} · ${user.email}` : "";
  });
  readonly isOrgAdmin = this.auth.isOrgAdmin;
  readonly isHosted = computed(() => this.user()?.deploymentMode === "hosted");
  readonly organisations = computed(() => this.user()?.organisations ?? []);
  readonly activeClientId = computed(() => this.user()?.activeClientId ?? this.user()?.clientId ?? null);
  readonly activeOrganisation = computed(() => this.organisations().find((organisation) => organisation.clientId === this.activeClientId()) ?? null);
  readonly switchingOrganisationId = signal<string | null>(null);
  readonly docsUrl = KANERA_DOCS_URL;
  readonly installGuideUrl = `${KANERA_DOCS_URL}/install-kanera`;
  // Tracks which workspaces are collapsed in the nav. Default empty (all expanded); persisted to localStorage.
  readonly collapsed = signal<Record<string, boolean>>(this.readCollapsed());
  readonly boardGroupsCollapsed = signal<Record<string, boolean>>(this.readBoardGroupsCollapsed());
  readonly workspaceCount = computed(() => this.standardGroups().length);
  readonly ownBoardCount = computed(() =>
    this.groups().reduce((sum, group) => sum + group.boards.filter((board) => !this.isPlanDisabled(board)).length, 0),
  );
  readonly boardLimitReached = computed(() => {
    const max = this.auth.maxBoards();
    return max !== null && this.ownBoardCount() >= max;
  });
  readonly workspaceCreateAttempted = signal(false);
  readonly standaloneBoardCreateAttempted = signal(false);
  readonly workspaceCreateLimitMessage = computed(() => {
    if (!this.workspaceCreateAttempted() || !this.boardLimitReached()) return null;
    const max = this.auth.maxBoards();
    return max === null
      ? $localize`Your plan's board limit has been reached.`
      : icu($localize`{max, plural, =1 {Your plan allows 1 board. Upgrade to add another workspace.} other {Your plan allows {max} boards. Upgrade to add another workspace.}}`, { max });
  });
  readonly standaloneBoardCreateLimitMessage = computed(() => {
    if (!this.standaloneBoardCreateAttempted() || !this.boardLimitReached()) return null;
    const max = this.auth.maxBoards();
    return max === null
      ? $localize`Your plan's board limit has been reached.`
      : icu($localize`{max, plural, =1 {Your plan allows 1 board. Upgrade to add another board.} other {Your plan allows {max} boards. Upgrade to add another board.}}`, { max });
  });
  readonly searchShortcutLabel = signal<string | null>(this.readSearchShortcutLabel());
  readonly boardUnreadCounts = this.notifications.boardUnreadCounts;
  readonly notificationsOnline = this.notifications.online;
  /** Offline the write would silently go nowhere, so the shortcut and palette verb stand down rather than lie. */
  readonly canMarkAllRead = computed(() => this.notifications.unreadCount() > 0 && this.notificationsOnline());
  // Menus opened while connected must not retain live server actions after a disconnect.
  private readonly closeOnlineMenus = effect(() => {
    if (this.online()) return;
    this.closeOrganisationMenu();
    this.closeNavContextMenu();
  });

  readonly userMenuOpen = signal(false);
  readonly organisationMenuOpen = signal(false);
  readonly navContextMenu = signal<NavContextMenu | null>(null);
  // Wider than the 260px sidebar and left-aligned to it, so the menu visibly overhangs the nav
  // column instead of blending into it.
  readonly userMenuPlacement = { side: "top", align: "start", width: 320, maxHeight: 560 } as const;
  // Opens beside its row, and `side: "right"` flips to the left of the account menu on its own when a
  // narrow viewport leaves no room. minHeight is the real flyout height so a short list never flips
  // for nothing.
  readonly organisationMenuPlacement = { side: "right", align: "start", width: 268, maxHeight: 420, minHeight: 180, gap: 4 } as const;
  readonly navMenuPlacement = { width: 190, maxHeight: 220, minHeight: 110 } as const;
  readonly boardSearch = signal("");
  private readonly failedOrgLogoUrl = signal<string | null>(null);
  readonly boardSearchTerm = computed(() => this.boardSearch().trim().toLocaleLowerCase());
  readonly visibleOrgLogoUrl = computed(() => {
    const logoUrl = this.user()?.logoUrl ?? null;
    if (!logoUrl || logoUrl === this.failedOrgLogoUrl()) return null;
    // A restored auth payload can hold a signed logo URL past its expiry;
    // suppress it rather than render a 404 until the live `/me` fetch refreshes it.
    return visibleSignedMediaUrl(logoUrl);
  });
  readonly hasBoardSearchMatches = computed(() => {
    const term = this.boardSearchTerm();
    return !term || [...this.groups(), ...this.guestGroups()].some((group) => group.boards.some((board) => board.name.toLocaleLowerCase().includes(term)));
  });

  private static readonly AUTO_COLLAPSE_BREAKPOINT = 900;
  private static readonly MOBILE_BREAKPOINT = 640;
  private static readonly SIDEBAR_WIDTH = 260;
  /**
   * The phone drawer overlays the page rather than narrowing it, so it can afford more room: on touch
   * each workspace row carries three 44px buttons (notes, settings, add board), which at 260px left
   * the workspace's name a few letters. Kept in step with the 640px block in the stylesheet, and
   * never closer than 56px to the far edge so the dimmed page still shows beside it.
   */
  private static readonly SIDEBAR_WIDTH_MOBILE = 300;
  private static readonly SIDEBAR_MOBILE_GUTTER = 56;
  private static readonly SIDEBAR_WIDTH_COLLAPSED = 60;
  /**
   * Phones have no rail: closed, the drawer is entirely off-canvas and the page takes the full
   * width, with the drawer's button at the start of every page header (ShellNavService). A 52px rail
   * used to stay beside every page, which cost a phone an eighth of its width for six icons.
   */
  private static readonly SIDEBAR_WIDTH_COLLAPSED_MOBILE = 0;
  private static readonly SIDEBAR_SWIPE_INTENT_PX = 10;
  /** The right-edge strip a notifications swipe must start in; see onNotificationsSwipeStart. */
  private static readonly NOTIFICATIONS_SWIPE_EDGE_PX = 24;
  private static readonly NOTIFICATIONS_SWIPE_OPEN_PX = 48;
  readonly sidebarCollapsed = signal<boolean>(this.readInitialCollapsed());
  readonly isMobile = signal<boolean>(window.innerWidth <= AppShellComponent.MOBILE_BREAKPOINT);
  /**
   * Below 900px there is no room for a third column, so the scratchpad becomes a bottom sheet and the
   * shell must stop reserving a grid column for it. Deliberately the *auto-collapse* breakpoint and
   * not `isMobile` (640): between 640 and 900 the sidebar is already force-collapsed and the content
   * column is tight, and carving a 320px dock out of it would leave the board unusable.
   * `ScratchpadPanelComponent` matches the same width, so the two can never disagree about shape.
   */
  readonly isScratchpadSheet = signal<boolean>(window.innerWidth <= AppShellComponent.AUTO_COLLAPSE_BREAKPOINT);
  readonly sidebarSwipeWidth = signal<number | null>(null);
  readonly sidebarSwipeProgress = computed(() => {
    const width = this.sidebarSwipeWidth();
    if (width === null) return null;
    const collapsedWidth = this.sidebarCollapsedWidth();
    return (width - collapsedWidth) / (this.sidebarExpandedWidth() - collapsedWidth);
  });
  readonly sidebarSwipeSettling = signal(false);
  private sidebarSwipe: SidebarSwipe | null = null;
  private notificationsSwipe: { startX: number; startY: number; horizontal: boolean; opened: boolean } | null = null;
  private suppressSidebarClick = false;
  private sidebarClickReset: ReturnType<typeof setTimeout> | null = null;
  private sidebarSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private shellRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private shellLoadVersion = 0;
  private destroyed = false;
  private readonly onResize = () => {
    this.isMobile.set(window.innerWidth <= AppShellComponent.MOBILE_BREAKPOINT);
    this.isScratchpadSheet.set(window.innerWidth <= AppShellComponent.AUTO_COLLAPSE_BREAKPOINT);
    if (window.innerWidth < AppShellComponent.AUTO_COLLAPSE_BREAKPOINT) {
      this.sidebarCollapsed.set(true);
    } else {
      this.sidebarCollapsed.set(localStorage.getItem(this.orgStorageKey(STORAGE_KEYS.SIDEBAR_COLLAPSED)) === "1");
    }
  };

  private detach: (() => void) | null = null;
  private boardRoomDetaches: (() => void)[] = [];
  private workspaceRoomDetaches: (() => void)[] = [];
  private routerSub: Subscription | null = null;

  private readInitialCollapsed(): boolean {
    if (window.innerWidth < AppShellComponent.AUTO_COLLAPSE_BREAKPOINT) return true;
    return localStorage.getItem(this.orgStorageKey(STORAGE_KEYS.SIDEBAR_COLLAPSED)) === "1";
  }

  private orgStorageKey(key: Parameters<typeof organisationStorageKey>[0]): string {
    return organisationStorageKey(key, this.user()?.activeClientId ?? this.user()?.clientId);
  }

  private readSearchShortcutLabel(): string | null {
    const userAgent = window.navigator.userAgent;
    const isAppleTouch = /Macintosh/i.test(userAgent) && window.navigator.maxTouchPoints > 1;
    const isMobileAgent = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(userAgent) || isAppleTouch;
    if (isMobileAgent) return null;
    return /Macintosh|Mac OS X/i.test(userAgent) ? "⌘K" : "Ctrl K";
  }

  private readBoardGroupsCollapsed(): Record<string, boolean> {
    try {
      const raw = localStorage.getItem(this.orgStorageKey(STORAGE_KEYS.BOARD_GROUPS_COLLAPSED));
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  }

  private readCollapsed(): Record<string, boolean> {
    try {
      const raw = localStorage.getItem(this.orgStorageKey(STORAGE_KEYS.WORKSPACES_COLLAPSED));
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  }

  toggleSidebar() {
    this.clearSidebarSettle();
    const next = !this.sidebarCollapsed();
    this.setSidebarCollapsed(next);
  }

  private boardDragScrollTop: number | null = null;

  onNavBoardDragStarted(): void {
    const nav = this.host.nativeElement.querySelector<HTMLElement>(".nav");
    // CDK reparents the original row and inserts a placeholder at pickup. Restore the scroll
    // captured before that DOM change, before CDK measures the drop list and its scroller.
    if (nav && this.boardDragScrollTop !== null) nav.scrollTop = this.boardDragScrollTop;
    this.boardDragScrollTop = null;
    // A long-press reorder now owns the touch; drawer scrolling must not fight CDK auto-scroll.
    this.finishSidebarSwipe();
  }

  onSidebarPointerDown(event: PointerEvent) {
    const nav = this.host.nativeElement.querySelector<HTMLElement>(".nav");
    this.boardDragScrollTop = event.target instanceof Element && nav?.contains(event.target)
      && event.target.closest(".cdk-drag:not(.cdk-drag-disabled)") ? nav.scrollTop : null;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    // Anchored menus are rendered inside the sidebar's DOM tree even though they float over it.
    // Claiming their pointer stream for the drawer gesture makes touch taps target the shell instead
    // of the menu item, so links such as Profile and Organisation settings never navigate.
    if (event.target instanceof Element && event.target.closest(".k-anchored-panel")) return;
    const hostLeft = this.host.nativeElement.getBoundingClientRect().left;
    const interactiveWidth = this.sidebarSwipeWidth()
      ?? (this.sidebarCollapsed() ? this.sidebarCollapsedWidth() : this.sidebarExpandedWidth());
    // Listen in capture phase so nested controls cannot create dead zones, but only claim touches
    // that start within the visible sidebar column; board and page swipes remain independent.
    if (event.clientX < hostLeft || event.clientX > hostLeft + interactiveWidth) return;
    // A new touch takes control immediately, even if the previous release is still snapping.
    this.clearSidebarSettle();
    const startedCollapsed = this.sidebarCollapsed();
    const startWidth = startedCollapsed ? this.sidebarCollapsedWidth() : this.sidebarExpandedWidth();
    this.sidebarSwipe = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startScrollTop: this.host.nativeElement.querySelector<HTMLElement>(".nav")?.scrollTop ?? 0,
      startWidth,
      currentWidth: startWidth,
      startedCollapsed,
      horizontal: false,
      vertical: false,
    };
    this.host.nativeElement.setPointerCapture?.(event.pointerId);
  }

  onSidebarPointerMove(event: PointerEvent) {
    const swipe = this.sidebarSwipe;
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const deltaX = event.clientX - swipe.startX;
    const deltaY = event.clientY - swipe.startY;
    const horizontalDistance = Math.abs(deltaX);
    const verticalDistance = Math.abs(deltaY);

    if (!swipe.horizontal && !swipe.vertical) {
      if (Math.max(horizontalDistance, verticalDistance) < AppShellComponent.SIDEBAR_SWIPE_INTENT_PX) return;
      if (verticalDistance >= horizontalDistance) {
        swipe.vertical = true;
      } else {
        swipe.horizontal = true;
        this.sidebarSwipeSettling.set(false);
        this.sidebarSwipeWidth.set(swipe.startWidth);
        // `.sidebar.swiping` sets `transform` + `will-change: transform`, which makes the sidebar a
        // containing block for its `position: fixed` descendants. An open `.nav-context-menu` would
        // then be dragged along with the drawer instead of staying under the touch that opened it
        // (measured at exactly the drawer's translation). A menu open during a drawer drag is
        // meaningless anyway, so close it rather than trying to re-anchor it mid-gesture.
        this.panelStack.closeAll();
        // Pointer capture keeps the stream anchored to the stable shell while expanded controls
        // replace the collapsed links beneath it, so the drawer can always show its real state.
        if (swipe.startedCollapsed) this.sidebarCollapsed.set(false);
      }
      // A moved touch must never activate the control beneath its starting point.
      this.suppressSidebarClick = true;
    }

    if (swipe.vertical) {
      const nav = this.host.nativeElement.querySelector<HTMLElement>(".nav");
      if (nav) nav.scrollTop = swipe.startScrollTop - deltaY;
    } else if (swipe.horizontal) {
      const collapsedWidth = this.sidebarCollapsedWidth();
      swipe.currentWidth = Math.min(
        this.sidebarExpandedWidth(),
        Math.max(collapsedWidth, swipe.startWidth + deltaX),
      );
      this.sidebarSwipeWidth.set(swipe.currentWidth);
    }
    if (event.cancelable) event.preventDefault();
  }

  onSidebarPointerUp(event: PointerEvent) {
    const swipe = this.sidebarSwipe;
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    if (swipe.horizontal) {
      const midpoint = (this.sidebarCollapsedWidth() + this.sidebarExpandedWidth()) / 2;
      this.settleSidebarSwipe(swipe.currentWidth >= midpoint);
    }
    const moved = swipe.horizontal || swipe.vertical;
    if (!moved) {
      this.finishSidebarSwipe();
      return;
    }
    if (event.cancelable) event.preventDefault();
    this.finishSidebarSwipe();
    this.scheduleSidebarClickReset();
  }

  onSidebarPointerCancel(event: PointerEvent) {
    if (!this.sidebarSwipe || event.pointerId !== this.sidebarSwipe.pointerId) return;
    const swipe = this.sidebarSwipe;
    if (swipe.horizontal) this.settleSidebarSwipe(!swipe.startedCollapsed);
    this.finishSidebarSwipe();
    if (swipe.horizontal || swipe.vertical) this.scheduleSidebarClickReset();
  }

  /**
   * Phones: a leftward swipe that starts at the right edge opens notifications, the panel people
   * reach for most, without finding a button first. The strip is kept narrow because a leftward
   * swipe a little further in is how a board scrolls to its next list. Touch events rather than the
   * pointer events the drawer gesture uses: the board's own scroller would claim a pointer stream
   * (pointercancel) before the swipe could tell itself apart, while touchmove keeps arriving and can
   * still cancel the scroll once the swipe is recognised.
   */
  private onNotificationsSwipeStart(event: TouchEvent) {
    this.notificationsSwipe = null;
    if (!this.isMobile() || event.touches.length !== 1) return;
    const touch = event.touches[0]!;
    if (touch.clientX < window.innerWidth - AppShellComponent.NOTIFICATIONS_SWIPE_EDGE_PX) return;
    // Only from the bare page: over anything modal (card detail, a dialog, the search overlay) or an
    // open drawer or popover, the edge belongs to that surface.
    if (!this.sidebarCollapsed() || this.notificationsOpen() || this.prioritiesOpen()) return;
    if (this.scratchpad.open() && this.isScratchpadSheet()) return;
    // CDK dialogs carry aria-modal too. Not .cdk-overlay-pane: tooltips leave empty panes behind.
    if (this.panelStack.depth > 0 || document.querySelector("[aria-modal='true']")) return;
    this.notificationsSwipe = { startX: touch.clientX, startY: touch.clientY, horizontal: false, opened: false };
  }

  private onNotificationsSwipeMove(event: TouchEvent) {
    const swipe = this.notificationsSwipe;
    if (!swipe) return;
    const touch = event.touches[0];
    if (!touch || event.touches.length !== 1) {
      this.notificationsSwipe = null;
      return;
    }
    const deltaX = touch.clientX - swipe.startX;
    const deltaY = touch.clientY - swipe.startY;
    const leftward = deltaX < 0 && Math.abs(deltaX) > Math.abs(deltaY);
    if (!swipe.horizontal) {
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= AppShellComponent.SIDEBAR_SWIPE_INTENT_PX) {
        if (!leftward) {
          this.notificationsSwipe = null;
          return;
        }
        swipe.horizontal = true;
      } else if (!leftward) {
        return;
      }
    }
    // Claimed from the first leftward move, before the intent threshold: only the first touchmove
    // can stop a scroll, and once the board has started scrolling under the finger it keeps going
    // under the panel. A drag that starts vertical is left alone, so the edge still scrolls lists.
    if (event.cancelable) event.preventDefault();
    // Opens mid-gesture, but keeps the touch until the finger lifts: released here, the rest of the
    // stroke would scroll the board behind the panel.
    if (!swipe.opened && deltaX <= -AppShellComponent.NOTIFICATIONS_SWIPE_OPEN_PX) {
      swipe.opened = true;
      this.openNotifications();
    }
  }

  private setSidebarCollapsed(collapsed: boolean) {
    this.sidebarCollapsed.set(collapsed);
    localStorage.setItem(this.orgStorageKey(STORAGE_KEYS.SIDEBAR_COLLAPSED), collapsed ? "1" : "0");
  }

  private finishSidebarSwipe() {
    const pointerId = this.sidebarSwipe?.pointerId;
    if (pointerId !== undefined && this.host.nativeElement.hasPointerCapture?.(pointerId)) {
      this.host.nativeElement.releasePointerCapture(pointerId);
    }
    this.sidebarSwipe = null;
  }

  private settleSidebarSwipe(open: boolean) {
    const targetWidth = open ? this.sidebarExpandedWidth() : this.sidebarCollapsedWidth();
    this.setSidebarCollapsed(!open);
    this.sidebarSwipeSettling.set(true);
    this.sidebarSwipeWidth.set(targetWidth);
    this.sidebarSettleTimer = setTimeout(() => this.clearSidebarSettle(), 180);
  }

  private clearSidebarSettle() {
    if (this.sidebarSettleTimer !== null) clearTimeout(this.sidebarSettleTimer);
    this.sidebarSettleTimer = null;
    this.sidebarSwipeSettling.set(false);
    this.sidebarSwipeWidth.set(null);
  }

  private sidebarExpandedWidth(): number {
    return this.isMobile()
      ? Math.min(AppShellComponent.SIDEBAR_WIDTH_MOBILE, window.innerWidth - AppShellComponent.SIDEBAR_MOBILE_GUTTER)
      : AppShellComponent.SIDEBAR_WIDTH;
  }

  private sidebarCollapsedWidth(): number {
    return this.isMobile()
      ? AppShellComponent.SIDEBAR_WIDTH_COLLAPSED_MOBILE
      : AppShellComponent.SIDEBAR_WIDTH_COLLAPSED;
  }

  private scheduleSidebarClickReset() {
    if (this.sidebarClickReset !== null) clearTimeout(this.sidebarClickReset);
    this.sidebarClickReset = setTimeout(() => {
      this.suppressSidebarClick = false;
      this.sidebarClickReset = null;
    });
  }

  toggleUserMenu() {
    const next = !this.userMenuOpen();
    this.userMenuOpen.set(next);
    // The submenu lives inside the account menu, so it must never survive it being closed and
    // re-opened; otherwise it renders anchored to a stale trigger.
    if (!next) this.organisationMenuOpen.set(false);
  }

  closeUserMenu() {
    if (this.userMenuOpen()) this.userMenuOpen.set(false);
    this.organisationMenuOpen.set(false);
  }

  readonly gettingStartedMenuLabel = computed(() => {
    const progress = this.gettingStarted.menuProgress();
    return progress
      ? icu($localize`:Account menu item for the getting started checklist, read by screen readers:Getting started, {done} of {total} steps done. Open it on home.`, { done: progress.done, total: progress.total })
      : "";
  });

  /** Goes to the checklist on home, first putting it back there if it was hidden. */
  reopenGettingStarted(): void {
    if (!this.online()) return;
    this.closeUserMenu();
    if (this.gettingStarted.state()?.hidden) this.gettingStarted.show();
    void this.router.navigateByUrl("/");
  }

  removeGettingStarted(): void {
    if (!this.online()) return;
    this.closeUserMenu();
    this.gettingStarted.dismiss();
  }

  toggleOrganisationMenu() {
    if (!this.online()) return;
    this.organisationMenuOpen.update((v) => !v);
  }

  closeOrganisationMenu() {
    this.organisationMenuOpen.set(false);
  }

  async switchOrganisation(clientId: string): Promise<void> {
    if (!this.online()) return;
    const currentClientId = this.user()?.activeClientId ?? this.user()?.clientId;
    if (clientId === currentClientId || this.switchingOrganisationId()) return;
    this.switchingOrganisationId.set(clientId);
    this.closeUserMenu();
    this.notifications.teardown();
    // Every id in the queue belongs to the organisation being left, so it must not survive the swap.
    this.myPriorities.teardown();
    // The scratchpad itself is organisation-scoped. Its teardown flushes any pending autosave first,
    // so switching orgs mid-sentence still saves the sentence before the new org's pages are loaded.
    this.scratchpad.teardown();
    this.workspaceService.clear();
    this.sockets.pauseForOrganisationSwitch();
    try {
      const user = await this.auth.switchOrg(clientId);
      // A shell owns many route-scoped stores and room references. Reloading at this boundary gives
      // every consumer one atomic active-organisation snapshot while the refresh cookie preserves
      // the chosen organisation for this tab. Keep the old socket paused: reconnecting it here fires
      // this shell's onConnect refresh against workspace ids from the organisation being left.
      this.navigateAfterOrganisationSwitch(authenticatedLandingPath(user));
    } catch {
      this.sockets.resumeAfterOrganisationSwitch();
      this.notifications.initialise();
      this.myPriorities.initialise();
      // The switch failed, so this shell still belongs to the original account. Teardown above
      // deliberately erased its private pages; restore the lazy connection only when the panel is
      // visible instead of leaving an open scratchpad blank until a reload.
      if (this.scratchpad.open()) this.scratchpad.initialise();
      this.switchingOrganisationId.set(null);
    }
  }

  createOrganisation(): void {
    if (!this.online()) return;
    if (this.switchingOrganisationId()) return;
    this.closeUserMenu();
    const ref = this.dialog.open<CreateOrganisationResult>(CreateOrganisationDialogComponent, {
      ariaLabel: $localize`:Dialog name:Create organisation`,
      width: "min(440px, calc(100vw - 32px))",
      maxWidth: "100vw",
      data: { hosted: this.user()?.deploymentMode === "hosted" },
    });
    ref.closed.subscribe((session) => {
      if (!session) return;
      this.auth.setSession(session.accessToken, session.user);
      window.location.assign("/onboarding");
    });
  }

  joinOrganisation(): void {
    if (!this.online()) return;
    this.closeUserMenu();
    const ref = this.dialog.open<string>(JoinOrganisationDialogComponent, {
      ariaLabel: $localize`:Dialog name:Join organisation`,
      width: "min(440px, calc(100vw - 32px))",
      maxWidth: "100vw",
    });
    ref.closed.subscribe((value) => {
      if (!value) return;
      let token = value;
      try {
        token = new URL(value, window.location.origin).searchParams.get("token") ?? value;
      } catch {
        // A raw token is also accepted.
      }
      void this.router.navigate(["/invite"], { queryParams: { token } });
    });
  }

  clearBoardSearch() {
    if (this.boardSearch()) this.boardSearch.set("");
  }

  hideFailedOrgLogo() {
    this.failedOrgLogoUrl.set(this.user()?.logoUrl ?? null);
  }

  closeMobileSidebar() {
    if (this.isMobile() && !this.sidebarCollapsed()) {
      this.sidebarCollapsed.set(true);
    }
  }

  /** Phones: the drawer is the only way to the sidebar, opened from the page header's menu button. */
  openMobileSidebar() {
    if (!this.isMobile()) return;
    this.clearSidebarSettle();
    this.sidebarCollapsed.set(false);
  }

  /**
   * Overdue or changed-by-someone-else Up next are the only drawer states the header's menu button
   * marks: unread notifications have the header's own bell, and a plain Up next count is not news,
   * as its badge is a quiet count. On a phone the Up next button sits inside the closed drawer, so
   * without this dot a re-sequenced queue would go unnoticed until the drawer happened to open.
   */
  private readonly navOverdue = computed(() => this.myPriorities.overdueCount() > 0);

  private readonly disconnectShellNav = this.shellNav.connect({
    drawerMode: this.isMobile,
    overdue: this.navOverdue,
    upNextChanged: this.myPriorities.changedSinceSeen,
    label: this.text.expandSidebar,
    open: () => this.openMobileSidebar(),
    // Cards, like the sidebar's bell and the drawer's own tab, so the phone header never shows a
    // different number from the bell beside the menu.
    unreadNotifications: this.notifications.unreadCardCount,
    notificationsLabel: this.notificationsLabel,
    openNotifications: () => this.openNotifications(),
  });

  /** Opens, never toggles: both callers (the header bell, the edge swipe) mean "show me". */
  openNotifications(): void {
    if (!this.notificationsOpen()) this.togglePanel("notifications");
  }
  protected readonly showNavFallback = computed(() => this.isMobile() && !this.shellNav.hasHeaderTrigger());

  openSearch(): void {
    // On a phone the button sits in the open nav drawer, which stacks above the search dialog.
    this.closeMobileSidebar();
    this.search.open();
  }

  toggleScratchpad(): void {
    this.closeMobileSidebar();
    this.scratchpad.toggle();
  }

  onEscape() {
    this.pendingPanel.set(null);
    this.shortcutsOpen.set(false);
    this.search.close();
    this.closeUserMenu();
    this.closeNavContextMenu();
    this.closeMobileSidebar();
  }

  readonly shortcutsOpen = signal(false);
  /** Phones and tablets with no keyboard: the shortcuts sheet and its entry points stand down. */
  readonly touchOnly = mediaQuerySignal(TOUCH_ONLY_QUERY);

  private readonly shortcuts = inject(KeyboardShortcutsService);
  private readonly destroyRef = inject(DestroyRef);

  /**
   * App-wide shortcuts. Registered once for the shell's lifetime; pages and panels layer their own on
   * top and win while mounted. Bare letters here are safe because the dispatcher stands them down
   * inside any editable element.
   */
  private registerGlobalShortcuts(): void {
    const go = (url: string) => () => void this.router.navigateByUrl(url);
    // Utility toggles belong to their own drawer once it opens, so the same key can close it
    // without remaining active behind help, search or an unrelated dialog.
    const prioritiesDialog = () => this.host.nativeElement.querySelector<HTMLElement>('k-my-priorities-panel [role="dialog"]') ?? undefined;
    const notificationsDialog = () => this.host.nativeElement.querySelector<HTMLElement>('k-notifications-panel [role="dialog"]') ?? undefined;
    this.shortcuts.registerAll($localize`:Keyboard shortcuts sheet section — shortcuts that work on every page:Everywhere`, [
      { keys: "mod+k", label: $localize`:Keyboard shortcut description:Search everything`, allowInDialog: true, when: () => this.online(), run: () => this.search.open() },
      { keys: "?", label: $localize`:Keyboard shortcut description — open the shortcuts sheet:Keyboard shortcuts`, allowInDialog: true, run: () => this.shortcutsOpen.set(true) },
      // The four sidebar utility buttons, in their on-screen order, each on one letter. ⌘⇧. stays as
      // the scratchpad's original chord for anyone who learned it.
      { keys: "mod+shift+.", label: $localize`:Keyboard shortcut description:Open or close scratchpad`, when: () => this.showScratchpad(), run: () => this.scratchpad.toggle() },
      { keys: ".", label: $localize`:Keyboard shortcut description:Open or close scratchpad`, when: () => this.showScratchpad(), run: () => this.scratchpad.toggle() },
      { keys: "u", label: $localize`:Keyboard shortcut description; "Up next" is the personal priority queue:Open or close Up next`, dialog: prioritiesDialog, run: () => this.togglePanel("priorities") },
      { keys: "n", label: $localize`:Keyboard shortcut description:Open or close notifications`, dialog: notificationsDialog, run: () => this.togglePanel("notifications") },
      { keys: "shift+n", label: $localize`:Keyboard shortcut description:Mark all notifications as read`, dialog: notificationsDialog, when: () => this.canMarkAllRead(), run: () => void this.notifications.markAllRead() },
      { keys: "h", label: $localize`:Keyboard shortcut description — open the documentation:Help & docs`, when: () => this.online(), run: () => window.open(this.docsUrl, "_blank", "noopener") },
      { keys: "[", label: $localize`:Keyboard shortcut description:Collapse or expand sidebar`, run: () => this.toggleSidebar() },
    ], this.destroyRef);
    this.shortcuts.registerAll($localize`:Keyboard shortcuts sheet section — navigation shortcuts:Go to`, [
      { keys: "g h", label: $localize`:Keyboard shortcut description — go to the home page:Home`, run: go("/") },
      { keys: "g m", label: $localize`:Keyboard shortcut description — go to the My Cards page:My cards`, run: go("/my-cards") },
      { keys: "g t", label: $localize`:Keyboard shortcut description — go to the Team Cards page:Team cards`, run: go("/team-cards") },
      { keys: "g s", label: $localize`:Keyboard shortcut description — go to account settings:Settings`, when: () => this.online(), run: go("/settings") },
    ], this.destroyRef);
  }

  /**
   * The ⌘K palette's verbs. Registered here rather than in the overlay because the shell is what owns
   * the personal panels and the notification store. Order is display order: creation first, then
   * toggles, so the palette reads as "do" before "go". Board and workspace creation stay on the sidebar
   * "+" buttons only; they are rare, admin-only acts that do not belong one keystroke away.
   */
  private registerPaletteActions(): void {
    this.palette.registerAll([
      {
        id: "new-card",
        label: $localize`:Command palette action:Create a new card`,
        detail: () => {
          const target = this.paletteNewCardTarget();
          if (!target || target.here) return $localize`:Command palette action detail:Add work to this board`;
          const board = [...this.groups(), ...this.guestGroups()].flatMap((group) => group.boards).find((b) => b.id === target.boardId);
          return board ? $localize`:Command palette action detail:Add work to ${board.name}:board:` : $localize`:Command palette action detail:Add work to your most recent board`;
        },
        icon: "square-rounded-plus",
        keywords: ["add", "task", $localize`:Extra search words for the "Create a new card" command palette action, space-separated:add task`],
        keys: () => (this.paletteNewCardTarget()?.here ? "c" : undefined),
        when: () => this.paletteNewCardTarget() !== null,
        run: () => this.paletteNewCard(),
      },
      {
        id: "scratchpad",
        label: $localize`:Command palette action:Open scratchpad`,
        detail: $localize`:Command palette action detail:Your personal notes, on every page`,
        icon: "note",
        keywords: ["toggle", "notes", $localize`:Extra search words for the scratchpad command palette actions, space-separated:toggle notes`],
        keys: ".",
        when: () => this.showScratchpad() && !this.scratchpad.open(),
        run: () => this.scratchpad.toggle(),
      },
      {
        // Capture without leaving what you are doing: ⌘K, type, Enter on this row. Same Inbox page and
        // server-side append as the MCP/CLI capture, so there is one quick-capture model everywhere.
        id: "scratchpad-capture",
        label: $localize`:Command palette action that adds the typed text to the scratchpad:Add to scratchpad`,
        detail: (query) => $localize`:Command palette action detail - the typed text becomes a task on the scratchpad page named Inbox. Keep "Inbox" in English, it is the page's literal name:"${query}:text:" becomes a task on your Inbox page`,
        icon: "notes",
        takesQuery: true,
        when: () => this.showScratchpad() && this.online(),
        run: (query) => this.captureToScratchpad(query),
      },
      {
        id: "scratchpad-close",
        label: $localize`:Command palette action:Close scratchpad`,
        detail: $localize`:Command palette action detail:Hide your personal notes`,
        icon: "note-off",
        keywords: ["toggle", "notes", $localize`:Extra search words for the scratchpad command palette actions, space-separated:toggle notes`],
        keys: ".",
        when: () => this.showScratchpad() && this.scratchpad.open(),
        run: () => this.scratchpad.toggle(),
      },
      {
        id: "notifications",
        label: $localize`:Command palette action:Open notifications`,
        detail: $localize`:Command palette action detail:Mentions, assignments and watched activity`,
        icon: "bell",
        keywords: ["inbox", "alerts", $localize`:Extra search words for the "Open notifications" command palette action, space-separated:inbox alerts`],
        keys: "n",
        run: () => this.togglePanel("notifications"),
      },
      {
        id: "mark-all-read",
        label: $localize`:Command palette action:Mark all notifications as read`,
        detail: $localize`:Command palette action detail:Clear every unread notification`,
        icon: "checks",
        keywords: ["inbox", "clear", $localize`:Extra search words for the "Mark all notifications as read" command palette action, space-separated:inbox clear`],
        keys: "shift+n",
        // Offline the write would silently queue nowhere, so the verb disappears rather than lying.
        when: () => this.canMarkAllRead(),
        run: () => void this.notifications.markAllRead(),
      },
      {
        id: "up-next",
        label: $localize`:Command palette action; "Up next" is the personal priority queue:Open Up next`,
        detail: $localize`:Command palette action detail:Your prioritised cards`,
        icon: "list-numbers",
        keywords: ["priorities", "toggle", $localize`:Extra search words for the "Open Up next" command palette action, space-separated:priorities toggle`],
        keys: "u",
        run: () => this.togglePanel("priorities"),
      },
      {
        id: "shortcuts",
        label: $localize`:Command palette action — open the shortcuts sheet:Keyboard shortcuts`,
        detail: $localize`:Command palette action detail:Every key the app listens for`,
        icon: "keyboard",
        keywords: ["help", "keys", $localize`:Extra search words for the "Keyboard shortcuts" command palette action, space-separated:help keys`],
        keys: "?",
        when: () => !this.touchOnly(),
        run: () => this.shortcutsOpen.set(true),
      },
    ], this.destroyRef);
  }

  /**
   * Which board "Create a new card" targets. On a board it is that board and the composer opens in
   * place. Anywhere else it is the board opened most recently, falling back to the first board in the
   * nav, so the verb still works from Home or My Cards. Null when the user has no board at all.
   */
  private paletteNewCardTarget(): { boardId: string; here: boolean } | null {
    if (!this.online()) return null;
    // Only boards the user may write to. `viewerRole` is the effective permission from /home/boards;
    // observers (read-only guests) see the board but cannot add cards, so the verb must not offer it.
    const editable = [...this.groups(), ...this.guestGroups()].flatMap((group) =>
      group.boards.filter((board) => !this.isPlanDisabled(board) && (board as { viewerRole?: string }).viewerRole !== "observer"));
    const current = /^\/b\/([^/?#]+)/.exec(this.router.url ?? "")?.[1];
    if (current) return editable.some((board) => board.id === current) ? { boardId: current, here: true } : null;
    const recent = this.recentBoards.boardIds().find((id) => editable.some((board) => board.id === id));
    const boardId = recent ?? editable[0]?.id;
    return boardId ? { boardId, here: false } : null;
  }

  private paletteNewCard(title?: string): void {
    const target = this.paletteNewCardTarget();
    if (!target) return;
    if (target.here) {
      // The palette lives above the routed page. This narrow event keeps it decoupled from the
      // route-scoped BoardState while still opening the board's one canonical composer.
      window.dispatchEvent(new CustomEvent<NewCardRequest>(NEW_CARD_EVENT, { detail: { title } }));
      return;
    }
    // Off-board the page does not exist yet, so the request rides the URL and the board page opens
    // the composer once it has loaded enough to know the user may edit. A title rides in history
    // state rather than the query string: it is the user's own text and has no business in a URL.
    void this.router.navigate(["/b", target.boardId], {
      queryParams: { compose: "card" },
      ...(title ? { state: { [COMPOSE_TITLE_STATE]: title } } : {}),
    });
  }

  /**
   * The scratchpad's "Create card from this line": the same target as the palette's new-card verb
   * (this board, else the most recent one), with the line as the title. Nothing opens when there is no
   * board the user may add to, so the menu item fails quietly rather than with a dead end.
   */
  protected createCardFromScratchpad(title: string): void {
    if (!this.paletteNewCardTarget()) {
      this.toast.info($localize`:Toast when a scratchpad line cannot become a card because the user cannot add cards to any board:There's no board you can add cards to.`, "square-rounded-plus");
      return;
    }
    this.paletteNewCard(title);
  }

  /** ⌘K's "Add to scratchpad": the typed query becomes a task on the scratchpad's Inbox page. */
  private captureToScratchpad(text: string): void {
    const value = text.trim();
    if (!value) return;
    void this.toast.promise(this.scratchpad.capture(value), {
      loading: $localize`:Toast while a quick capture is being added to the scratchpad:Adding to your scratchpad…`,
      success: $localize`:Toast after a quick capture was added to the scratchpad page named Inbox. Keep "Inbox" in English, it is the page's literal name:Added to your scratchpad Inbox.`,
      error: $localize`:Toast when a quick capture to the scratchpad failed:Couldn't add that to your scratchpad. Try again in a moment.`,
      icon: "notes",
    }).catch(() => undefined);
  }

  async ngOnInit() {
    const user = this.user();
    if (!user) return;
    const version = ++this.shellLoadVersion;
    const sessionKey = this.shellSessionKey();
    // Badges and their realtime subscriptions belong to the shell, not to the deferred drawers.
    // Initialise before any panel opens; both services are idempotent when a drawer later mounts.
    this.notifications.initialise();
    this.myPriorities.initialise();
    // The account menu shows a hidden checklist's progress on every page, not only after home loads.
    void this.gettingStarted.load();
    this.shortcuts.attach();
    this.registerGlobalShortcuts();
    this.registerPaletteActions();
    window.addEventListener("resize", this.onResize);
    this.host.nativeElement.addEventListener("click", this.handleHostClick, true);
    this.host.nativeElement.addEventListener("pointerdown", this.handleHostPointerDown, true);
    this.host.nativeElement.addEventListener("pointermove", this.handleHostPointerMove, true);
    this.host.nativeElement.addEventListener("pointerup", this.handleHostPointerUp, true);
    this.host.nativeElement.addEventListener("pointercancel", this.handleHostPointerCancel, true);
    document.addEventListener("keydown", this.handleDocumentKeydown);
    // Not passive: a recognised swipe cancels the scroll it started (onNotificationsSwipeMove).
    document.addEventListener("touchstart", this.handleTouchStart, { capture: true, passive: true });
    document.addEventListener("touchmove", this.handleTouchMove, { capture: true, passive: false });
    document.addEventListener("touchend", this.handleTouchEnd, true);
    document.addEventListener("touchcancel", this.handleTouchEnd, true);
    this.routerSub = this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe(() => {
      this.closeUserMenu();
      this.closeNavContextMenu();
      this.closeMobileSidebar();
    });
    const socket = this.sockets.connect();
    let groups: HomeGroup[];
    let guestGroups: GuestHomeGroup[];
    try {
      const response = await this.api.get<HomeResponse>("/home/boards");
      if (!this.isCurrentShellLoad(version, sessionKey)) return;
      groups = response.groups;
      guestGroups = response.guestGroups ?? [];
      this.pendingInvitations.setFromHome({
        guestGroups,
        pendingBoardInvitations: response.pendingBoardInvitations ?? [],
      });
      this.standaloneBoardGroups.set(response.standaloneBoardGroups ?? []);
      this.usingOfflineShell.set(false);
      this.starredBoards.setFromDirectory(response.starredBoardIds ?? []);
      void this.offlineCache.saveShell(user.clientId, response.groups, guestGroups, response.standaloneBoardGroups ?? [], response.starredBoardIds ?? []).catch(() => undefined);
    } catch (error) {
      if (!this.isCurrentShellLoad(version, sessionKey)) return;
      const cached = await this.offlineCache.loadShell(user.clientId).catch(() => null);
      if (!this.isCurrentShellLoad(version, sessionKey)) return;
      if (!cached) throw error;
      groups = cached.groups;
      guestGroups = cached.guestGroups ?? [];
      this.pendingInvitations.setFromHome({ guestGroups, pendingBoardInvitations: [] });
      this.standaloneBoardGroups.set(cached.standaloneBoardGroups ?? []);
      this.starredBoards.setFromDirectory(cached.starredBoardIds ?? []);
      this.usingOfflineShell.set(true);
    }
    this.groups.set(groups.map((g) => ({ ...g, boardGroups: sortBoardGroups(g.boardGroups ?? []), boards: sortBoards(g.boards), members: g.members ?? [] })));
    this.guestGroups.set(guestGroups.map((g) => ({ ...g, boardGroups: sortBoardGroups(g.boardGroups ?? []), boards: sortBoards(g.boards) })));
    for (const g of groups) {
      this.workspaceService.registerBoards(g.workspace.id, g.boards.filter((board) => !this.isPlanDisabled(board)), g.workspace.accentColor);
      this.workspaceService.registerMembers(g.workspace.id, g.members ?? []);
      void this.workspaceService.loadLists(g.workspace.id).catch(() => undefined);
    }
    for (const g of guestGroups) {
      this.workspaceService.registerBoards(g.workspace.id, g.boards, g.workspace.accentColor);
    }
    const leaveWorkspaces = groups.map((g) => this.sockets.joinWorkspace(g.workspace.id));
    void this.registerPushForEligibleBrowser();
    const handlers: Partial<ServerToClientEvents> = {
      "client:updated": ({ clientId, name, logoUrl, inProgressEnabled }) => {
        if (clientId !== this.user()?.clientId) return;
        this.auth.updateUser((u) => ({ ...u, orgName: name, logoUrl,
          ...(inProgressEnabled !== undefined ? { inProgressEnabled } : {}),
        }));
      },
      "standaloneBoardGroup:upserted": ({ group }) => {
        this.standaloneBoardGroups.update((groups) => [...groups.filter((item) => item.id !== group.id), group]
          .sort((a, b) => a.title.localeCompare(b.title, appLocale())));
      },
      "board:stars:changed": ({ boardIds }) => this.starredBoards.applyServerChange(boardIds),
      "standaloneBoardGroup:deleted": ({ groupId }) => {
        this.standaloneBoardGroups.update((groups) => groups.filter((group) => group.id !== groupId));
      },
      "user:profile:updated": ({ userId, displayName, avatarUrl }) => {
        if (userId === this.user()?.id) this.auth.updateUser((user) => ({ ...user, displayName, avatarUrl }));
        this.groups.update((groups) => groups.map((group) => ({
          ...group,
          members: group.members.map((member) => member.userId === userId ? { ...member, displayName, avatarUrl } : member),
        })));
        this.workspaceService.updateMemberProfile(userId, displayName, avatarUrl);
      },
      "workspace:updated": ({ workspace }) => {
        this.groups.update((groups) =>
          groups.map((g) => (g.workspace.id === workspace.id ? { ...g, workspace: { ...g.workspace, ...workspace } } : g)),
        );
        this.workspaceService.updateAccentColor(workspace.id, workspace.accentColor ?? null);
      },
      "workspace:deleted": ({ workspaceId }) => {
        // The API announces this (after board:deleted for its boards) before the delete commits, so a
        // directory refresh that board:deleted scheduled could still read the workspace and put it
        // back in the sidebar. Nothing in a deleted workspace needs that refresh, so drop it.
        this.cancelShellBoardsRefresh();
        this.groups.update((groups) => groups.filter((g) => g.workspace.id !== workspaceId));
        this.workspaceService.removeWorkspace(workspaceId);
        this.syncHasWorkspaceFromGroups();
      },
      "workspace:member:removed": ({ workspaceId, userId }) => {
        if (userId === this.user()?.id) {
          this.groups.update((groups) => groups.filter((g) => g.workspace.id !== workspaceId));
          this.workspaceService.removeWorkspace(workspaceId);
          this.syncHasWorkspaceFromGroups();
          return;
        }
        this.groups.update((groups) =>
          groups.map((g) => (g.workspace.id !== workspaceId ? g : { ...g, members: g.members.filter((m) => m.userId !== userId) })),
        );
        this.workspaceService.removeMember(workspaceId, userId);
      },
      "workspace:member:added": ({ workspaceId, member }) => {
        if (member.userId === this.user()?.id) {
          // Newly added members are notified through their user room because they were not in this
          // workspace room yet. Refresh before deriving hasWorkspace because hidden standalone
          // workspaces deliberately do not satisfy onboarding's product-level workspace flag.
          this.workspaceRoomDetaches.push(this.sockets.joinWorkspace(workspaceId));
          void this.refreshShellBoards().then(() => this.syncHasWorkspaceFromGroups());
          return;
        }
        this.groups.update((groups) =>
          groups.map((g) => {
            if (g.workspace.id !== workspaceId) return g;
            if (g.members.some((m) => m.userId === member.userId)) return g;
            return {
              ...g,
              members: [
                ...g.members,
                {
                  userId: member.userId,
                  displayName: member.displayName ?? "",
                  avatarUrl: member.avatarUrl ?? null,
                  role: member.role,
                },
              ],
            };
          }),
        );
        this.workspaceService.upsertMember(workspaceId, {
          userId: member.userId,
          displayName: member.displayName ?? "",
          avatarUrl: member.avatarUrl ?? null,
        });
      },
      "workspace:member:updated": ({ workspaceId, member }) => {
        this.groups.update((groups) =>
          groups.map((g) => (g.workspace.id !== workspaceId ? g : {
            ...g,
            workspace: member.userId === this.user()?.id ? { ...g.workspace, role: member.role } : g.workspace,
            members: g.members.map((m) => (m.userId === member.userId ? { ...m, role: member.role } : m)),
          })),
        );
        this.workspaceService.upsertMember(workspaceId, {
          userId: member.userId,
          displayName: member.displayName ?? "",
          avatarUrl: member.avatarUrl ?? null,
        });
        // Promotion/demotion materializes or removes pinned board rows server-side. Reload the
        // authoritative home model so navigation and workspace-management controls change now.
        if (member.userId === this.user()?.id) void this.refreshShellBoards();
      },
      "board:created": ({ workspaceId, board }) => {
        if (board.archivedAt) return;
        this.groups.update((groups) =>
          groups.map((g) => {
            if (g.workspace.id !== workspaceId) return g;
            const existing = g.boards.find((b) => b.id === board.id);
            if (existing && !this.isPlanDisabled(existing)) return g;
            // Billing restores archived boards with a created event. Replace the directory's disabled
            // placeholder too, otherwise the paid-for board stays non-navigable until a full refresh.
            return { ...g, boards: sortBoards([...g.boards.filter((b) => b.id !== board.id), board as unknown as Board]) };
          }),
        );
        this.workspaceService.upsertBoard(workspaceId, {
          id: board.id,
          name: board.name,
          icon: board.icon,
          iconColor: board.iconColor,
        });
      },
      "board:updated": ({ board }) => {
        if (board.archivedAt) {
          this.groups.update((groups) => groups.map((g) => ({ ...g, boards: g.boards.filter((b) => b.id !== board.id) })));
          this.guestGroups.update((groups) => groups.map((g) => ({ ...g, boards: g.boards.filter((b) => b.id !== board.id) })).filter((g) => g.boards.length > 0));
          this.workspaceService.removeBoard(board.id);
          return;
        }
        this.groups.update((groups) =>
          groups.map((g) => ({
            ...g,
            boards: sortBoards(g.boards.map((b) => (b.id === board.id ? board as unknown as Board : b))),
          })),
        );
        this.guestGroups.update((groups) =>
          groups.map((g) => ({
            ...g,
            boards: sortBoards(g.boards.map((b) => (b.id === board.id ? { ...b, ...board } : b))),
          })),
        );
        this.workspaceService.upsertBoard(board.workspaceId, {
          id: board.id,
          name: board.name,
          icon: board.icon,
          iconColor: board.iconColor,
        });
      },
      "board:moved": ({ workspaceId, boardId, position }) => {
        this.groups.update((groups) =>
          groups.map((g) =>
            g.workspace.id === workspaceId
              ? { ...g, boards: sortBoards(withPosition(g.boards, boardId, position)) }
              : g,
          ),
        );
        this.guestGroups.update((groups) =>
          groups.map((g) =>
            g.workspace.id === workspaceId
              ? { ...g, boards: sortBoards(withPosition(g.boards, boardId, position)) }
              : g,
          ),
        );
      },
      "board:rebalanced": ({ workspaceId, positions }) => {
        this.groups.update((groups) =>
          groups.map((g) => g.workspace.id === workspaceId ? { ...g, boards: sortBoards(applyPositions(g.boards, positions)) } : g),
        );
        this.guestGroups.update((groups) =>
          groups.map((g) => g.workspace.id === workspaceId ? { ...g, boards: sortBoards(applyPositions(g.boards, positions)) } : g),
        );
      },
      "board:deleted": ({ boardId }) => {
        this.groups.update((groups) =>
          groups.map((g) => ({ ...g, boards: g.boards.filter((b) => b.id !== boardId) })),
        );
        this.guestGroups.update((groups) =>
          groups.map((g) => ({ ...g, boards: g.boards.filter((b) => b.id !== boardId) })).filter((g) => g.boards.length > 0),
        );
        this.workspaceService.removeBoard(boardId);
        // A plan downgrade uses the deleted-shaped access event to close live board state, then the
        // authoritative directory returns that same board as disabled. Ordinary deletion simply
        // keeps it absent, so one refresh safely converges both cases.
        this.scheduleShellBoardsRefresh();
      },
      "board:member:removed": ({ boardId, userId }) => {
        if (userId !== this.user()?.id) return;
        this.groups.update((groups) =>
          groups.map((g) => ({ ...g, boards: g.boards.filter((b) => b.id !== boardId) })),
        );
        this.guestGroups.update((groups) =>
          groups.map((g) => ({ ...g, boards: g.boards.filter((b) => b.id !== boardId) })).filter((g) => g.boards.length > 0),
        );
        this.workspaceService.removeBoard(boardId);
        void this.offlineCache.revokeBoardAccess(boardId).catch(() => undefined);
      },
      "board:member:added": ({ boardId, member }) => {
        if (member.userId !== this.user()?.id) return;
        // A newly added guest was not in this board room when the socket connected, so the API
        // sends this event directly to their user room. Join the board and refresh the sidebar.
        this.boardRoomDetaches.push(this.sockets.joinBoard(boardId));
        void this.refreshShellBoards();
      },
      "boardGroup:created": ({ workspaceId, group }) =>
        this.groups.update((groups) =>
          groups.map((g) => g.workspace.id === workspaceId
            ? { ...g, boardGroups: sortBoardGroups([...(g.boardGroups ?? []).filter((bg) => bg.id !== group.id), group as unknown as BoardGroup]) }
            : g),
        ),
      "boardGroup:updated": ({ workspaceId, group }) =>
        this.groups.update((groups) =>
          groups.map((g) => g.workspace.id === workspaceId
            ? { ...g, boardGroups: sortBoardGroups((g.boardGroups ?? []).map((bg) => bg.id === group.id ? group as unknown as BoardGroup : bg)) }
            : g),
        ),
      "boardGroup:moved": ({ workspaceId, groupId, position }) =>
        this.groups.update((groups) =>
          groups.map((g) => g.workspace.id === workspaceId
            ? { ...g, boardGroups: sortBoardGroups(withPosition(g.boardGroups ?? [], groupId, position)) }
            : g),
        ),
      "boardGroup:rebalanced": ({ workspaceId, positions }) =>
        this.groups.update((groups) =>
          groups.map((g) => g.workspace.id === workspaceId
            ? { ...g, boardGroups: sortBoardGroups(applyPositions(g.boardGroups ?? [], positions)) }
            : g),
        ),
      "boardGroup:deleted": ({ workspaceId, groupId }) =>
        this.groups.update((groups) =>
          groups.map((g) => g.workspace.id === workspaceId
            ? {
              ...g,
              boardGroups: (g.boardGroups ?? []).filter((bg) => bg.id !== groupId),
              boards: g.boards.map((b) => b.groupId === groupId ? { ...b, groupId: null } : b),
            }
            : g),
        ),
    };
    for (const [event, handler] of Object.entries(handlers)) {
      socket.on(event as keyof ServerToClientEvents, handler as never);
    }
    const onConnect = () => {
      // Server-driven permission changes reconnect with refreshed credentials. Re-read the home
      // model so organisation/workspace promotions and demotions converge without a page reload.
      void this.refreshShellBoards().catch(() => undefined);
    };
    socket.on("connect", onConnect);
    this.detach = () => {
      for (const [event, handler] of Object.entries(handlers)) {
        socket.off(event as keyof ServerToClientEvents, handler as never);
      }
      socket.off("connect", onConnect);
      for (const leave of leaveWorkspaces) leave();
      for (const leave of this.boardRoomDetaches) leave();
      for (const leave of this.workspaceRoomDetaches) leave();
      this.boardRoomDetaches = [];
      this.workspaceRoomDetaches = [];
    };
  }

  private applyHomeResponse(response: HomeResponse): void {
    const groups = response.groups;
    const guestGroups = response.guestGroups ?? [];
    this.pendingInvitations.setFromHome({
      guestGroups,
      pendingBoardInvitations: response.pendingBoardInvitations ?? [],
    });
    this.groups.set(groups.map((g) => ({ ...g, boardGroups: sortBoardGroups(g.boardGroups ?? []), boards: sortBoards(g.boards), members: g.members ?? [] })));
    this.guestGroups.set(guestGroups.map((g) => ({ ...g, boardGroups: sortBoardGroups(g.boardGroups ?? []), boards: sortBoards(g.boards) })));
    this.standaloneBoardGroups.set(response.standaloneBoardGroups ?? []);
    this.starredBoards.setFromDirectory(response.starredBoardIds ?? []);
    for (const g of groups) {
      this.workspaceService.registerBoards(g.workspace.id, g.boards.filter((board) => !this.isPlanDisabled(board)), g.workspace.accentColor);
      this.workspaceService.registerMembers(g.workspace.id, g.members ?? []);
      void this.workspaceService.loadLists(g.workspace.id).catch(() => undefined);
    }
    for (const g of guestGroups) {
      this.workspaceService.registerBoards(g.workspace.id, g.boards, g.workspace.accentColor);
    }
  }

  private async refreshShellBoards(): Promise<void> {
    const version = ++this.shellLoadVersion;
    const sessionKey = this.shellSessionKey();
    const clientId = this.user()?.clientId;
    if (!clientId || this.destroyed) return;
    const response = await this.api.get<HomeResponse>("/home/boards");
    if (!this.isCurrentShellLoad(version, sessionKey)) return;
    this.usingOfflineShell.set(false);
    this.applyHomeResponse(response);
    void this.offlineCache.saveShell(clientId, response.groups, response.guestGroups ?? [], response.standaloneBoardGroups ?? [], response.starredBoardIds ?? []).catch(() => undefined);
  }

  private shellSessionKey(): string | null {
    const user = this.user();
    return user ? `${user.id}:${user.activeClientId ?? user.clientId}` : null;
  }

  private isCurrentShellLoad(version: number, sessionKey: string | null): boolean {
    return !this.destroyed && version === this.shellLoadVersion && sessionKey === this.shellSessionKey();
  }

  private teardownSessionState(): void {
    // Root-provided stores outlive the shell. Clear private data and invalidate their outstanding
    // requests for both explicit logout and session expiry/cross-tab logout that destroys the shell.
    this.scratchpad.teardown();
    this.notifications.teardown();
    this.myPriorities.teardown();
    this.starredBoards.clear();
    this.workspaceService.clear();
    this.pendingInvitations.setFromHome({ guestGroups: [], pendingBoardInvitations: [] });
    this.search.close();
    this.profileCards.teardown();
  }

  private scheduleShellBoardsRefresh(): void {
    // A single downgrade can archive many boards and therefore emit many access-removal events.
    // Coalesce that burst into one directory read while still converging ordinary deletes quickly.
    if (this.shellRefreshTimer !== null) clearTimeout(this.shellRefreshTimer);
    this.shellRefreshTimer = setTimeout(() => {
      this.shellRefreshTimer = null;
      void this.refreshShellBoards().catch(() => undefined);
    }, 50);
  }

  private cancelShellBoardsRefresh(): void {
    if (this.shellRefreshTimer !== null) clearTimeout(this.shellRefreshTimer);
    this.shellRefreshTimer = null;
    // Invalidates a refresh already in flight; its response is discarded by isCurrentShellLoad.
    this.shellLoadVersion += 1;
  }

  private syncHasWorkspaceFromGroups(): void {
    const hasWorkspace = this.standardGroups().length > 0;
    if (this.user()?.hasWorkspace !== hasWorkspace) {
      this.auth.updateUser((user) => ({ ...user, hasWorkspace }));
    }
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.disconnectShellNav();
    this.shellLoadVersion += 1;
    this.teardownSessionState();
    this.detach?.();
    this.routerSub?.unsubscribe();
    window.removeEventListener("resize", this.onResize);
    this.host.nativeElement.removeEventListener("click", this.handleHostClick, true);
    this.host.nativeElement.removeEventListener("pointerdown", this.handleHostPointerDown, true);
    this.host.nativeElement.removeEventListener("pointermove", this.handleHostPointerMove, true);
    this.host.nativeElement.removeEventListener("pointerup", this.handleHostPointerUp, true);
    this.host.nativeElement.removeEventListener("pointercancel", this.handleHostPointerCancel, true);
    document.removeEventListener("keydown", this.handleDocumentKeydown);
    document.removeEventListener("touchstart", this.handleTouchStart, true);
    document.removeEventListener("touchmove", this.handleTouchMove, true);
    document.removeEventListener("touchend", this.handleTouchEnd, true);
    document.removeEventListener("touchcancel", this.handleTouchEnd, true);
    if (this.sidebarClickReset !== null) clearTimeout(this.sidebarClickReset);
    if (this.sidebarSettleTimer !== null) clearTimeout(this.sidebarSettleTimer);
    if (this.shellRefreshTimer !== null) clearTimeout(this.shellRefreshTimer);
  }

  toggle(workspaceId: string) {
    this.collapsed.update((c) => {
      const next = { ...c, [workspaceId]: !c[workspaceId] };
      localStorage.setItem(this.orgStorageKey(STORAGE_KEYS.WORKSPACES_COLLAPSED), JSON.stringify(next));
      return next;
    });
  }

  toggleBoardGroup(workspaceId: string, groupId: string) {
    const key = this.boardGroupCollapseKey(workspaceId, groupId);
    this.boardGroupsCollapsed.update((c) => {
      const next = { ...c, [key]: !c[key] };
      localStorage.setItem(this.orgStorageKey(STORAGE_KEYS.BOARD_GROUPS_COLLAPSED), JSON.stringify(next));
      return next;
    });
  }

  readonly boardReorderPending = signal(false);
  private readonly pendingBoardOrder = signal<Map<string, number> | null>(null);

  private withPendingBoardOrder<T>(items: T[], boardOf: (item: T) => ShellBoard): T[] {
    const ranks = this.pendingBoardOrder();
    if (!ranks) return items;
    // Keep server entities authoritative while holding the dropped visual order through partial
    // rebalance echoes. Only this drop's siblings move; unrelated rows keep their current slots.
    const siblings = items.filter((item) => ranks.has(boardOf(item).id))
      .sort((a, b) => ranks.get(boardOf(a).id)! - ranks.get(boardOf(b).id)!);
    let index = 0;
    return items.map((item) => ranks.has(boardOf(item).id) ? siblings[index++] : item);
  }
  readonly boardReorderError = signal<string | null>(null);

  canReorderBoards(workspace?: { role: string }): boolean {
    return this.online() && !this.usingOfflineShell() && !this.boardSearchTerm() && !this.boardReorderPending()
      && (workspace ? this.canManageWorkspace(workspace) : this.isOrgAdmin());
  }

  // Collapsed navigation flattens named groups visually, but reordering must keep membership.
  readonly canSortNavBoard = (index: number, drag: CdkDrag<ShellBoard>, drop: CdkDropList): boolean => {
    const target = drop.getSortedItems()[index]?.data as ShellBoard | undefined;
    return !!target && target.groupId === drag.data.groupId
      && target.standaloneGroupId === drag.data.standaloneGroupId;
  };

  async dropNavBoard(event: CdkDragDrop<unknown>, items: Array<ShellBoard | StandaloneBoardNavItem>, workspace?: { role: string }): Promise<void> {
    if (!this.canReorderBoards(workspace) || event.previousContainer !== event.container
      || event.previousIndex === event.currentIndex) return;
    const ordered = items.map((item) => "board" in item ? item.board : item);
    const moved = ordered[event.previousIndex];
    if (!moved || this.isPlanDisabled(moved)) return;
    ordered.splice(event.previousIndex, 1);
    ordered.splice(event.currentIndex, 0, moved);
    const body = event.currentIndex === 0
      ? { beforeBoardId: ordered[1]?.id ?? null }
      : { afterBoardId: ordered[event.currentIndex - 1].id };
    this.boardReorderPending.set(true);
    this.boardReorderError.set(null);
    // CDK removes its placeholder on drop. Commit the visible order synchronously so the real
    // row occupies that slot immediately, even when the API takes seconds to respond.
    this.pendingBoardOrder.set(new Map(ordered.map((board, index) => [board.id, index])));
    try {
      const result = await this.api.post<MoveBoardResponse>(`/boards/${moved.id}/move`, body);
      const positions = new Map((result.positions ?? []).map((board) => [board.id, board.position]));
      positions.set(result.id, result.position);
      this.groups.update((groups) => groups.map((group) => {
        if (!group.boards.some((board) => positions.has(board.id))) return group;
        return { ...group, boards: sortBoards(group.boards.map((board) => {
          const position = positions.get(board.id);
          return position === undefined ? board : { ...board, position };
        })) };
      }));
    } catch {
      this.boardReorderError.set($localize`Could not save the board order. Please try again.`);
    } finally {
      this.pendingBoardOrder.set(null);
      this.boardReorderPending.set(false);
    }
  }

  canReorderStarredBoards(): boolean {
    return this.online() && !this.usingOfflineShell() && !this.boardSearchTerm();
  }

  dropStarredBoard(event: CdkDragDrop<unknown>): void {
    if (!this.canReorderStarredBoards() || event.previousIndex === event.currentIndex) return;
    const ordered = this.starredNavBoards().map((item) => item.board.id);
    const [moved] = ordered.splice(event.previousIndex, 1);
    if (!moved) return;
    ordered.splice(event.currentIndex, 0, moved);
    // The service applies the new order synchronously, so the row fills CDK's placeholder slot on
    // drop rather than snapping back while the request is in flight.
    void this.starredBoards.reorder(ordered);
  }

  toggleNavContextStar(): void {
    const menu = this.navContextMenu();
    if (!menu?.boardId) return;
    this.closeNavContextMenu();
    // The menu's label is the board name for every board link.
    void this.starredBoards.toggle(menu.boardId, menu.label);
  }

  canManageWorkspace(workspace: { role: string }): boolean {
    return this.isOrgAdmin() || workspace.role === "admin";
  }

  /**
   * Per-group derivation caches, invalidated as one.
   *
   * `filteredBoards`, `filteredBoardGroups` and `filteredUngroupedBoards` are all called as method
   * bindings inside `@for`, and `collapsedBoardLinks` calls two of them again — so a single change
   * detection pass regrouped every workspace's boards several times over. The shell is mounted on
   * every screen, which made that a constant app-wide tax.
   *
   * The caches are keyed by group object identity, which is stable because `groups`/`guestGroups` are
   * signals holding the group objects: replacing either signal (or changing the search term)
   * produces a new computed value here and therefore fresh empty caches, so nothing can go stale.
   */
  private readonly sidebarBoardDerivations = computed(() => {
    this.groups();
    this.guestGroups();
    this.boardSearchTerm();
    this.pendingBoardOrder();
    return {
      filtered: new WeakMap<object, ShellBoard[]>(),
      grouped: new WeakMap<object, SidebarBoardGroup[]>(),
      ungrouped: new WeakMap<object, ShellBoard[]>(),
    };
  });

  filteredBoards(group: HomeGroup | GuestHomeGroup): ShellBoard[] {
    const cache = this.sidebarBoardDerivations().filtered;
    const cached = cache.get(group);
    if (cached) return cached;
    const term = this.boardSearchTerm();
    const result = this.withPendingBoardOrder(term
      ? (group.boards as ShellBoard[]).filter((board) => board.name.toLocaleLowerCase().includes(term))
      : group.boards as ShellBoard[], (board) => board);
    cache.set(group, result);
    return result;
  }

  filteredBoardGroups(group: HomeGroup | GuestHomeGroup): SidebarBoardGroup[] {
    const cache = this.sidebarBoardDerivations().grouped;
    const cached = cache.get(group);
    if (cached) return cached;
    const boards = this.filteredBoards(group);
    const byGroupId = new Map<string | null, ShellBoard[]>();
    for (const board of boards) {
      const groupId = board.groupId ?? null;
      // Push, never spread: rebuilding the accumulator array on every board made this O(boards²)
      // per workspace.
      const bucket = byGroupId.get(groupId);
      if (bucket) bucket.push(board);
      else byGroupId.set(groupId, [board]);
    }
    const namedGroups = sortBoardGroups(group.boardGroups ?? [])
      .map((boardGroup) => ({
        id: boardGroup.id,
        title: boardGroup.title,
        boards: byGroupId.get(boardGroup.id) ?? [],
      }))
      .filter((boardGroup) => boardGroup.boards.length > 0);
    cache.set(group, namedGroups);
    return namedGroups;
  }

  filteredUngroupedBoards(group: HomeGroup | GuestHomeGroup): ShellBoard[] {
    const cache = this.sidebarBoardDerivations().ungrouped;
    const cached = cache.get(group);
    if (cached) return cached;
    const result = this.filteredBoards(group).filter((board) => !board.groupId);
    cache.set(group, result);
    return result;
  }

  standaloneNavigationGroups(groups: Array<HomeGroup | GuestHomeGroup>): Array<{ id: string; title: string; boards: StandaloneBoardNavItem[] }> {
    const items = groups.flatMap((homeGroup) => this.filteredBoards(homeGroup).map((board) => ({ board, homeGroup })));
    const byGroupId = new Map<string, StandaloneBoardNavItem[]>();
    for (const item of items) {
      const groupId = item.board.standaloneGroupId;
      if (!groupId) continue;
      // Same reason as filteredBoardGroups: spreading the accumulator made this quadratic.
      const bucket = byGroupId.get(groupId);
      if (bucket) bucket.push(item);
      else byGroupId.set(groupId, [item]);
    }
    return this.standaloneBoardGroups()
      .map((group) => ({
        id: group.id,
        title: group.title,
        boards: this.withPendingBoardOrder((byGroupId.get(group.id) ?? []).sort((a, b) => Number(a.board.position) - Number(b.board.position) || a.board.name.localeCompare(b.board.name, appLocale())), (item) => item.board),
      }))
      .filter((group) => group.boards.length > 0)
      .sort((a, b) => a.title.localeCompare(b.title, appLocale()));
  }

  standaloneNavigationUngrouped(groups: Array<HomeGroup | GuestHomeGroup>): StandaloneBoardNavItem[] {
    const knownIds = new Set(this.standaloneBoardGroups().map((group) => group.id));
    return this.withPendingBoardOrder(groups.flatMap((homeGroup) => this.filteredBoards(homeGroup)
      .filter((board) => !board.standaloneGroupId || !knownIds.has(board.standaloneGroupId))
      .map((board) => ({ board, homeGroup })))
      .sort((a, b) => Number(a.board.position) - Number(b.board.position) || a.board.name.localeCompare(b.board.name, appLocale())), (item) => item.board);
  }

  /** A workspace's boards on the rail: the tree's order, less the starred boards listed above them. */
  railBoards(group: HomeGroup | GuestHomeGroup): ShellBoard[] {
    const starred = this.railStarredIds();
    const boards = this.collapsedBoardLinks(group);
    return starred.size === 0 ? boards : boards.filter((board) => !starred.has(board.id));
  }

  railGuestBoards(org: GuestOrganisation): StandaloneBoardNavItem[] {
    const starred = this.railStarredIds();
    return this.guestCollapsedBoards(org).filter((item) => !starred.has(item.board.id));
  }

  guestCollapsedBoards(org: GuestOrganisation): StandaloneBoardNavItem[] {
    const workspaceBoards = org.containers.flatMap((container) => container.kind === "workspace"
      ? this.collapsedBoardLinks(container.workspace).map((board) => ({ board, homeGroup: container.workspace }))
      : container.boards);
    return [...workspaceBoards, ...org.ungroupedStandaloneBoards];
  }

  collapsedBoardLinks(group: HomeGroup | GuestHomeGroup): ShellBoard[] {
    // The icon-only sidebar has no group headings, but it should still follow
    // the same visual order as the expanded nav: grouped sections first, then
    // ungrouped boards.
    return [
      ...this.filteredBoardGroups(group).flatMap((boardGroup) => boardGroup.boards),
      ...this.filteredUngroupedBoards(group),
    ];
  }

  boardAttentionCount(boardId: string): number {
    return this.boardUnreadCounts()[boardId] ?? 0;
  }

  isPlanDisabled(board: object): boolean {
    return (board as { disabledByPlan?: boolean }).disabledByPlan === true;
  }

  planDisabledLabel(board: Pick<Board, "name">): string {
    return $localize`${board.name}:board: is safely stored but disabled on Kanera Free. An organisation admin can upgrade to restore access.`;
  }

  onBoardLinkClick(event: MouseEvent, board: ShellBoard): void {
    if (this.isPlanDisabled(board)) {
      event.preventDefault();
      return;
    }
    this.clearBoardSearch();
  }

  suppressDisabledBoardEvent(event: Event): void {
    event.preventDefault();
  }

  boardAttentionLabel(board: Pick<Board, "id" | "name">): string {
    const count = this.boardAttentionCount(board.id);
    if (count === 0) return board.name;
    return icu($localize`:Accessible name of a sidebar board link with unread activity:{count, plural, =1 {{board}, 1 unread card needing attention} other {{board}, {count} unread cards needing attention}}`, { count, board: board.name });
  }

  /** A board tile's colour token: its own, else its workspace's (k-board-icon picks the readable tone). */
  boardTileColor(board: Pick<Board, "iconColor">, workspaceId: string): string | null {
    return board.iconColor ?? this.accentColorForWorkspace(workspaceId);
  }

  isBoardGroupCollapsed(workspaceId: string, groupId: string): boolean {
    return !!this.boardGroupsCollapsed()[this.boardGroupCollapseKey(workspaceId, groupId)];
  }

  private boardGroupCollapseKey(workspaceId: string, groupId: string): string {
    return `${workspaceId}:${groupId}`;
  }

  shouldShowWorkspaceGroup(group: HomeGroup): boolean {
    return !this.boardSearchTerm() || this.filteredBoards(group).length > 0;
  }

  shouldShowGuestGroup(group: GuestHomeGroup): boolean {
    return !this.boardSearchTerm() || this.filteredBoards(group).length > 0;
  }

  openNavContextMenu(event: MouseEvent, options: Omit<NavContextMenu, "isCurrentTarget" | "x" | "y">): void {
    event.preventDefault();
    event.stopPropagation();
    this.closeUserMenu();
    this.navContextMenu.set({
      ...options,
      isCurrentTarget: this.navPath(options.url) === this.navPath(this.router.url),
      x: event.clientX,
      y: event.clientY,
    });
  }

  closeNavContextMenu(): void {
    this.navContextMenu.set(null);
  }

  async openNavContextTarget(): Promise<void> {
    const menu = this.navContextMenu();
    if (!menu) return;
    this.closeNavContextMenu();
    if (menu.clearBoardSearch) this.clearBoardSearch();
    await this.router.navigateByUrl(menu.url);
  }

  openNavContextTargetInNewTab(): void {
    const menu = this.navContextMenu();
    if (!menu) return;
    this.closeNavContextMenu();
    window.open(menu.url, "_blank", "noopener");
  }

  async markAllNavContextRead(): Promise<void> {
    const menu = this.navContextMenu();
    const boardId = menu?.url.match(/^\/b\/([^/?#]+)/)?.[1];
    if (!menu?.canMarkAllRead || !boardId || !this.notificationsOnline()) return;
    this.closeNavContextMenu();
    await this.notifications.markBoardNotificationsRead(boardId);
  }

  private navPath(url: string): string {
    const path = url.split(/[?#]/, 1)[0] || "/";
    return path.length > 1 ? path.replace(/\/+$/, "") : path;
  }

  newWorkspace() {
    if (!this.online()) return;
    if (this.boardLimitReached()) {
      this.workspaceCreateAttempted.set(true);
      void this.upgradePrompt.open({ reason: "board", source: "app_shell", boardCount: this.ownBoardCount() });
      return;
    }
    this.workspaceCreateAttempted.set(false);
    void this.router.navigateByUrl("/onboarding?mode=workspace");
  }

  newStandaloneBoard() {
    if (!this.online()) return;
    if (this.boardLimitReached()) {
      this.standaloneBoardCreateAttempted.set(true);
      void this.upgradePrompt.open({ reason: "board", source: "app_shell", boardCount: this.ownBoardCount() });
      return;
    }
    this.standaloneBoardCreateAttempted.set(false);
    const ref = this.dialog.open<string>(StandaloneBoardCreateDialogComponent, {
      ariaLabel: $localize`:Dialog name:Create standalone board`,
      width: "min(440px, calc(100vw - 32px))",
      maxWidth: "100vw",
    });
    ref.closed.subscribe((boardId) => {
      if (boardId) void this.router.navigate(["/b", boardId]);
    });
  }

  /** The rail's tooltip for a workspace's Notes link, whose label it hides. The tree row's own text. */
  readonly notesNavLabel = $localize`:Sidebar link to the workspace notes:Notes`;

  /**
   * A workspace's bare glyph colour in the tree: the contrast-checked action tone where the theme has
   * one, else the identity colour (the raw swatch tones sat near 2:1 on the light sidebar).
   */
  workspaceIconColor(workspaceId: string): string {
    const color = this.accentColorForWorkspace(workspaceId);
    return color ? `var(--color-${color}-accent, var(--color-${color}))` : "var(--accent)";
  }

  accentColorForWorkspace(workspaceId: string): string | null {
    return this.workspaceService.accentColorForWorkspace(workspaceId);
  }

  async logout() {
    const accessToken = this.auth.getAccessToken();
    const pushCleanup = this.browserPush.unsubscribeForLogout(accessToken).catch(() => undefined);
    const logoutRequest = this.api.request("/auth/logout", { method: "POST", signal: AbortSignal.timeout(5_000) }).catch(() => undefined);

    // Flush while the outgoing token still exists, then synchronously erase the root service before
    // the login screen (or another account) can render in this SPA instance.
    this.teardownSessionState();
    this.auth.broadcastLogout();
    const cleanup = this.auth.clearSession({ disableRefresh: true, beforeSignIn: logoutRequest });
    this.sockets.disconnect();
    await this.router.navigateByUrl("/login", { replaceUrl: true });
    await Promise.allSettled([pushCleanup, logoutRequest, cleanup]);
  }

  private async registerPushForEligibleBrowser() {
    try {
      const settings = await this.api.get<NotificationSettingsResponse>("/notifications/settings");
      if (!settings.push.registrationEnabled) return;
      await this.browserPush.initialise(true);
      if (this.browserPush.unsupportedReason() || this.browserPush.subscribed()) return;
      await this.browserPush.subscribe();
      if (!this.browserPush.subscribed()) return;
      if (!settings.pushEnabled) {
        await this.api.patch<NotificationSettingsResponse>("/notifications/settings", { pushEnabled: true });
      }
    } catch {
      // Push registration is opportunistic; settings still work from the account page.
    }
  }
}
