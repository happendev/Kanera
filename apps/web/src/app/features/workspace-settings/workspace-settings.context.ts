import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from "@angular/core";
import { Router } from "@angular/router";
import type { ColorToken } from "@kanera/shared/colors";
import type { BoardTileSummary } from "@kanera/shared/dto";
import { WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import type {
  ServerToClientEvents,
  WireAutomation,
  WireCardLabel,
  WireChecklistTemplate,
  WireCustomField,
  WireCustomFieldOption,
} from "@kanera/shared/events";
import type { Board, BoardGroup, List, Workspace } from "@kanera/shared/schema";
import {
  DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS,
  DEFAULT_IN_PROGRESS_ALERT_DAYS,
  DEFAULT_INACTIVE_CARDS_DAYS,
} from "@kanera/shared/workspace-defaults";
import { ALL_WORKSPACE_FEATURES_ENABLED, type WorkspaceFeature, type WorkspaceFeatures } from "@kanera/shared/workspace-features";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { BoardTileSummariesService } from "../../core/boards/board-tile-summaries.service";
import { appLocale } from "../../core/i18n/locale";
import { SocketService } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { AutosaveTracker } from "../../shared/autosave-tracker";
import { copyToClipboard } from "../../shared/clipboard";
import { byPosition } from "../../shared/position-sort";
import { applyPositions, withPosition } from "../../shared/positions";
import { ToastService } from "../../shared/toast.service";
import { UpgradePromptService, type UpgradePromptReason } from "../../shared/upgrade-prompt.service";
import { normalizeAutomation, sortAutomations, sortTemplates } from "./automations/automation-normalize.util";
import {
  automationTimestamp,
  extractWorkspaceSettingsError,
  proSettingsTabs,
  sortBoardGroups,
  sortBoards,
  standaloneExcludedTabs,
  toGuestBoard,
  workspaceSettingsTabIcons,
  workspaceSettingsTabLabels,
  workspaceSettingsTabs,
  type AcceptedGuestRow,
  type AgentConnectionRow,
  type MemberRow,
  type PendingGuestInviteRow,
  type WebhookEndpointRow,
  type WorkspaceApiKeyRow,
  type WorkspaceGuestBoard,
  type WorkspaceGuestsResponse,
  type WorkspaceRole,
  type WorkspaceSettingsTab,
} from "./workspace-settings.types";

/**
 * Route-scoped shared state for `/w/:workspaceId/settings/*` and `/b/:boardId/settings/*`.
 * Provided on `WorkspaceSettingsPage` so every lazy child tab shares live workspace collections
 * and realtime updates without importing any other tab's code.
 */
@Injectable()
export class WorkspaceSettingsContext {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly sockets = inject(SocketService);
  private readonly tileSummaries = inject(BoardTileSummariesService);
  private readonly toasts = inject(ToastService);
  private readonly upgradePrompt = inject(UpgradePromptService);
  private readonly workspaceService = inject(WorkspaceService);

  readonly completedCardsActiveDaysDefault = DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS;
  readonly inactiveCardsDaysDefault = DEFAULT_INACTIVE_CARDS_DAYS;
  readonly inProgressAlertDaysDefault = DEFAULT_IN_PROGRESS_ALERT_DAYS;
  readonly workspaceEntityNameMaxLength = WORKSPACE_ENTITY_NAME_MAX_LENGTH;
  readonly planUpgradeHint = $localize`Upgrade your plan to unlock this.`;

  /**
   * The general section saves implicitly (debounced name, blur-to-save numbers, instant toggles)
   * with no Save button, so the chip fed by this tracker is the only signal that a change landed.
   */
  readonly autosave = new AutosaveTracker(inject(DestroyRef));

  readonly routeWorkspaceId = signal<string | undefined>(undefined);
  readonly boardId = signal<string | undefined>(undefined);
  // All existing settings tabs consume this resolved id. Standalone routes populate it from the
  // lightweight board endpoint so the workspace-scoped settings implementation stays shared.
  readonly workspaceId = signal("");
  readonly selectedTab = signal<WorkspaceSettingsTab>("general");

  readonly workspace = signal<Workspace | null>(null);
  readonly name = signal("");
  readonly icon = signal("rocket");
  readonly accentColor = signal<ColorToken | null>(null);

  readonly boardLinkingEnabledDraft = signal(true);
  readonly notesEnabledDraft = signal(true);
  readonly autoQueueEnabledDraft = signal(true);
  readonly generalSettingsError = signal<string | null>(null);
  readonly completedCardsActiveDaysDraft = signal(DEFAULT_COMPLETED_CARDS_ACTIVE_DAYS);
  readonly inactiveCardsDaysDraft = signal(DEFAULT_INACTIVE_CARDS_DAYS);
  readonly inProgressAlertDaysDraft = signal(DEFAULT_IN_PROGRESS_ALERT_DAYS);
  readonly timeZoneDraft = signal("UTC");
  readonly organisationInProgressEnabled = signal(true);
  readonly organisationFeatures = signal<WorkspaceFeatures>(ALL_WORKSPACE_FEATURES_ENABLED);
  readonly featureDrafts = signal<WorkspaceFeatures>(ALL_WORKSPACE_FEATURES_ENABLED);
  readonly featureSaving = signal<WorkspaceFeature | null>(null);
  readonly progressBoardSaving = signal<string | null>(null);
  readonly deletionPreviewKey = signal<string | null>(null);
  readonly managingBoardAccessId = signal<string | null>(null);

  /** True while the General tab has a debounced defaults timer running, so echoes don't clobber local edits. */
  hasPendingGeneralSettingsSave = false;
  private readonly beforeResetFlushers = new Set<() => void>();
  private automationUpdatedHandler: ((automation: WireAutomation) => void) | null = null;

  // One-time revealed secrets and freshly created guest invite links live on the route-scoped
  // context so switching tabs inside workspace settings does not discard unrecoverable values.
  readonly revealedApiKeySecret = signal<string | null>(null);
  readonly revealedAgentCredential = signal<{ clientId: string; clientSecret: string; tokenEndpoint: string } | null>(null);
  readonly revealedWebhookSecret = signal<string | null>(null);
  readonly createdGuestInviteUrl = signal<string | null>(null);
  readonly guestInviteCopied = signal(false);

  readonly lists = signal<List[]>([]);
  readonly fields = signal<WireCustomField[]>([]);
  readonly templates = signal<WireChecklistTemplate[]>([]);
  readonly automations = signal<WireAutomation[]>([]);
  readonly labels = signal<WireCardLabel[]>([]);
  readonly members = signal<MemberRow[]>([]);
  readonly automationMembers = computed(() =>
    [...this.members()].sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, appLocale(), { sensitivity: "base" })
        || a.email.localeCompare(b.email, appLocale(), { sensitivity: "base" }),
    ),
  );
  readonly orgUsers = signal<{ id: string; email: string; displayName: string }[]>([]);
  readonly boardList = signal<Board[]>([]);
  readonly boardTileSummaries = signal<ReadonlyMap<string, BoardTileSummary>>(new Map());
  readonly boardGroups = signal<BoardGroup[]>([]);
  readonly guestBoards = signal<WorkspaceGuestBoard[]>([]);
  readonly acceptedGuests = signal<AcceptedGuestRow[]>([]);
  readonly pendingGuestInvites = signal<PendingGuestInviteRow[]>([]);
  readonly apiKeys = signal<WorkspaceApiKeyRow[]>([]);
  readonly agentConnections = signal<AgentConnectionRow[]>([]);
  readonly webhooks = signal<WebhookEndpointRow[]>([]);
  readonly automationExecutionsRemaining = signal<number | null>(null);

  readonly isStandalone = computed(() => this.workspace()?.kind === "board");
  /** "board" for a standalone board, else "workspace". An ICU select key in templates, never shown as text. */
  readonly entityKind = computed(() => (this.isStandalone() ? "board" : "workspace"));
  readonly effectiveFeatures = computed<WorkspaceFeatures>(() => {
    const organisation = this.organisationFeatures();
    const drafts = this.featureDrafts();
    return {
      dependencies: organisation.dependencies && drafts.dependencies,
      timeline: organisation.timeline && drafts.timeline,
      inProgress: organisation.inProgress && drafts.inProgress,
    };
  });
  readonly progressSettingsEnabled = computed(
    () =>
      this.organisationInProgressEnabled()
      && this.featureDrafts().inProgress
      && (!this.isStandalone() || this.boardList().some((board) => board.inProgressEnabled)),
  );
  readonly currentUserId = computed(() => this.auth.user()?.id ?? "");
  readonly ownerClientId = computed(() => this.auth.user()?.clientId ?? null);
  readonly currentMember = computed(() => this.members().find((m) => m.userId === this.currentUserId()) ?? null);
  readonly workspaceRole = computed(() => (this.workspace() as (Workspace & { role?: WorkspaceRole }) | null)?.role ?? null);
  readonly canManageApi = computed(() => {
    const role = this.currentMember()?.role ?? this.workspaceRole();
    return role === "admin" || this.auth.isOrgAdmin();
  });
  readonly canManageGuests = this.canManageApi;
  readonly canManageBoardAccess = this.canManageApi;
  readonly isHosted = computed(() => this.auth.user()?.deploymentMode === "hosted");

  readonly guestsAllowed = this.auth.guestsAllowed;
  readonly serviceAgentsAllowed = this.auth.serviceAgentsAllowed;
  readonly webhooksAllowed = this.auth.webhooksAllowed;

  readonly pageTitle = computed(() => {
    const name = this.workspace()?.name;
    if (name) return $localize`:Settings page heading; a workspace or board name precedes:${name}:name: Settings`;
    return this.isStandalone() ? $localize`Board Settings` : $localize`Workspace Settings`;
  });
  readonly tabStripLabel = computed(() => (this.isStandalone() ? $localize`Board settings sections` : $localize`Workspace settings sections`));
  readonly settingsTabs = computed(() =>
    workspaceSettingsTabs
      .filter((tab) => !(this.isStandalone() && standaloneExcludedTabs.has(tab)))
      .filter((tab) => (tab !== "api" && tab !== "integrations") || this.canManageApi())
      .filter((tab) => tab !== "guests" || this.canManageGuests())
      .map((id) => ({
        id,
        label: workspaceSettingsTabLabels[id],
        icon: workspaceSettingsTabIcons[id],
        pro: this.isHosted() && proSettingsTabs.has(id),
      })),
  );

  constructor() {
    effect((onCleanup) => {
      const routeWorkspaceId = this.routeWorkspaceId();
      const boardId = this.boardId();
      let cancelled = false;
      let detach: () => void = () => undefined;
      // reset() flushes pending tab saves, which read the old workspace, name and drafts. Untracked
      // so those reads don't become dependencies of this route effect; otherwise a switch with a
      // pending save re-runs it once the new workspace loads, reloading and re-attaching sockets.
      untracked(() => this.reset());
      this.workspaceId.set("");

      void (async () => {
        const workspaceId = boardId
          ? (await this.api.get<Pick<Board, "workspaceId">>(`/boards/${boardId}`)).workspaceId
          : routeWorkspaceId;
        if (!workspaceId || cancelled) return;
        this.workspaceId.set(workspaceId);
        detach = this.attachSocket(workspaceId);
        await this.reload(workspaceId);
      })();

      onCleanup(() => {
        cancelled = true;
        detach();
      });
    });
  }

  tabAllowed(tab: WorkspaceSettingsTab): boolean {
    if (this.isStandalone() && standaloneExcludedTabs.has(tab)) return false;
    if ((tab === "api" || tab === "integrations") && this.workspace() && !this.canManageApi()) return false;
    if (tab === "guests" && this.workspace() && !this.canManageGuests()) return false;
    return true;
  }

  registerBeforeResetFlusher(flusher: () => void): () => void {
    this.beforeResetFlushers.add(flusher);
    return () => this.beforeResetFlushers.delete(flusher);
  }

  registerAutomationUpdatedHandler(handler: (automation: WireAutomation) => void): () => void {
    this.automationUpdatedHandler = handler;
    return () => {
      if (this.automationUpdatedHandler === handler) this.automationUpdatedHandler = null;
    };
  }

  applyAutomationUpdated(automation: WireAutomation): void {
    if (this.automationUpdatedHandler) {
      this.automationUpdatedHandler(automation);
      return;
    }
    const normalized = normalizeAutomation(automation, this.fields(), this.automationMembers()[0]?.userId);
    const current = this.automations().find((item) => item.id === normalized.id);
    // Keep the same freshness guard as AutomationsSettingsService: a late durable echo must not
    // overwrite a newer snapshot even when the Automations tab is not currently open.
    if (current && automationTimestamp(normalized.updatedAt) < automationTimestamp(current.updatedAt)) return;
    this.automations.update((items) => items.map((item) => (item.id === normalized.id ? normalized : item)));
  }

  flushPendingWork(): void {
    for (const flusher of this.beforeResetFlushers) flusher();
  }

  reset(): void {
    this.flushPendingWork();
    this.workspace.set(null);
    this.lists.set([]);
    this.fields.set([]);
    this.templates.set([]);
    this.automations.set([]);
    this.labels.set([]);
    this.members.set([]);
    this.orgUsers.set([]);
    this.guestBoards.set([]);
    this.acceptedGuests.set([]);
    this.pendingGuestInvites.set([]);
    this.boardList.set([]);
    this.boardTileSummaries.set(new Map());
    this.boardGroups.set([]);
    this.managingBoardAccessId.set(null);
    this.apiKeys.set([]);
    this.agentConnections.set([]);
    this.webhooks.set([]);
    this.revealedApiKeySecret.set(null);
    this.revealedAgentCredential.set(null);
    this.revealedWebhookSecret.set(null);
    this.createdGuestInviteUrl.set(null);
    this.guestInviteCopied.set(false);
  }

  private async loadBoardTileSummaries(workspaceId: string, boardIds: string[]): Promise<void> {
    const rows = await this.tileSummaries.load(boardIds);
    if (workspaceId !== this.workspaceId()) return;
    this.boardTileSummaries.set(new Map(rows.map((row) => [row.boardId, row])));
  }

  async reload(workspaceId = this.workspaceId()): Promise<void> {
    const detail = await this.api.get<{
      organisationInProgressEnabled?: boolean;
      organisationFeatures?: WorkspaceFeatures;
      workspace: Workspace;
      role: WorkspaceRole;
      lists: List[];
      customFields: WireCustomField[];
      cardLabels: WireCardLabel[];
      checklistTemplates: WireChecklistTemplate[];
      automations: WireAutomation[];
      automationExecutionsRemaining: number | null;
    }>(`/workspaces/${workspaceId}`);
    const ws = { ...detail.workspace, role: detail.role } as Workspace & { role: WorkspaceRole };
    const canManageApi = detail.role === "admin" || this.auth.isOrgAdmin();
    const [[members, orgUsers, boards, boardGroups], [apiKeys, agentConnections, webhooks, guests]] = await Promise.all([
      Promise.all([
        this.api.get<MemberRow[]>(`/workspaces/${workspaceId}/members`),
        this.api.get<{ id: string; email: string; displayName: string }[]>(`/workspaces/${workspaceId}/member-candidates`),
        this.api.get<Board[]>(`/workspaces/${workspaceId}/boards`),
        this.api.get<BoardGroup[]>(`/workspaces/${workspaceId}/board-groups`),
      ]),
      canManageApi
        ? Promise.all([
          this.api.get<WorkspaceApiKeyRow[]>(`/workspaces/${workspaceId}/api-keys`),
          this.api.get<AgentConnectionRow[]>(`/workspaces/${workspaceId}/agent-connections`),
          this.api.get<WebhookEndpointRow[]>(`/workspaces/${workspaceId}/webhooks`),
          this.api.get<WorkspaceGuestsResponse>(`/workspaces/${workspaceId}/guests`),
        ])
        : ([[] as WorkspaceApiKeyRow[], [] as AgentConnectionRow[], [] as WebhookEndpointRow[], null] as const),
    ]);
    if (workspaceId !== this.workspaceId()) return;
    const sortedFields = [...detail.customFields].sort(byPosition);
    const defaultUserId = [...members].sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, appLocale(), { sensitivity: "base" })
        || a.email.localeCompare(b.email, appLocale(), { sensitivity: "base" }),
    )[0]?.userId;
    this.organisationInProgressEnabled.set(detail.organisationInProgressEnabled !== false);
    this.organisationFeatures.set(
      detail.organisationFeatures ?? { ...ALL_WORKSPACE_FEATURES_ENABLED, inProgress: detail.organisationInProgressEnabled !== false },
    );
    this.applyWorkspace(ws, true);
    this.lists.set([...detail.lists].sort(byPosition));
    this.fields.set(sortedFields);
    this.templates.set(sortTemplates(detail.checklistTemplates ?? []));
    this.automations.set(
      sortAutomations((detail.automations ?? []).map((automation) => normalizeAutomation(automation, sortedFields, defaultUserId))),
    );
    this.labels.set([...detail.cardLabels].sort(byPosition));
    this.members.set(members);
    this.orgUsers.set(orgUsers);
    this.boardList.set(sortBoards(boards));
    void this.loadBoardTileSummaries(workspaceId, boards.map((board) => board.id));
    this.boardGroups.set(sortBoardGroups(boardGroups));
    this.automationExecutionsRemaining.set(typeof detail.automationExecutionsRemaining === "number" ? detail.automationExecutionsRemaining : null);
    this.guestBoards.set(sortBoards(guests?.boards ?? boards));
    this.acceptedGuests.set(guests?.acceptedGuests ?? []);
    this.pendingGuestInvites.set(guests?.pendingInvites ?? []);
    this.apiKeys.set(apiKeys);
    this.agentConnections.set(Array.isArray(agentConnections) ? agentConnections : []);
    this.webhooks.set(webhooks);
  }

  applyWorkspace(ws: Workspace | null, syncControls = false): void {
    this.workspace.set(ws);
    this.boardLinkingEnabledDraft.set(ws?.boardLinkingEnabled !== false);
    this.notesEnabledDraft.set(ws?.notesEnabled !== false);
    this.autoQueueEnabledDraft.set(ws?.autoQueueEnabled !== false);
    if (!this.featureSaving()) {
      this.featureDrafts.set({
        dependencies: ws?.dependenciesEnabled !== false,
        timeline: ws?.timelineEnabled !== false,
        inProgress: ws?.inProgressEnabled !== false,
      });
    }
    if (!this.hasPendingGeneralSettingsSave) {
      this.completedCardsActiveDaysDraft.set(ws?.completedCardsActiveDays ?? this.completedCardsActiveDaysDefault);
      this.inactiveCardsDaysDraft.set(ws?.inactiveCardsDays ?? this.inactiveCardsDaysDefault);
      this.inProgressAlertDaysDraft.set(ws?.inProgressAlertDays ?? this.inProgressAlertDaysDefault);
      this.timeZoneDraft.set(ws?.timeZone ?? "UTC");
    }
    const accentColor = (ws as { accentColor?: string | null } | null)?.accentColor as ColorToken | null ?? null;
    if (syncControls) {
      this.name.set(ws?.name ?? "");
      this.icon.set(ws?.icon ?? "rocket");
      this.accentColor.set(accentColor);
    }
    if (ws) this.workspaceService.updateAccentColor(ws.id, accentColor);
  }

  applyOptionChange(fieldId: string, updater: (options: WireCustomFieldOption[]) => WireCustomFieldOption[]): void {
    this.fields.update((fs) =>
      fs.map((field) => (field.id === fieldId ? { ...field, options: updater(field.options).sort(byPosition) } : field)),
    );
  }

  upsertGuestBoard(board: Board): void {
    const guestBoard = toGuestBoard(board);
    this.guestBoards.update((boards) => sortBoards([...boards.filter((item) => item.id !== guestBoard.id), guestBoard]));
  }

  updateGuestBoard(board: Board): void {
    this.guestBoards.update((boards) => sortBoards(boards.map((item) => (item.id === board.id ? { ...item, ...toGuestBoard(board) } : item))));
  }

  removeGuestBoard(boardId: string): void {
    this.guestBoards.update((boards) => boards.filter((board) => board.id !== boardId));
  }

  async reconcileCurrentSettingsAccess(): Promise<void> {
    const members = await this.api.get<MemberRow[]>(`/workspaces/${this.workspaceId()}/members`).catch(() => null);
    if (!members) {
      await this.router.navigate(["/"]);
      return;
    }
    this.members.set(members);
    const current = members.find((member) => member.userId === this.currentUserId());
    if (current?.role !== "admin") await this.router.navigate(["/"]);
  }

  async updateBoardInProgress(id: string, enabled: boolean, input?: HTMLInputElement): Promise<void> {
    const previous = this.boardList().find((board) => board.id === id)?.inProgressEnabled ?? true;
    this.generalSettingsError.set(null);
    this.progressBoardSaving.set(id);
    try {
      const board = await this.autosave.track(() => this.api.patch<Board>(`/boards/${id}`, { inProgressEnabled: enabled }));
      this.boardList.update((items) => items.map((item) => (item.id === id ? board : item)));
    } catch (err) {
      if (input) input.checked = previous;
      this.generalSettingsError.set(extractWorkspaceSettingsError(err));
    } finally {
      this.progressBoardSaving.set(null);
    }
  }

  async openUpgradePrompt(reason: UpgradePromptReason): Promise<void> {
    await this.upgradePrompt.open({
      reason,
      source: "workspace_settings",
      boardCount: this.boardList().length,
      automationAllowance: this.auth.maxAutomationExecutionsPerMonth() ?? undefined,
      currentUsage:
        reason === "automationRule"
          ? this.automations().filter((automation) => automation.enabled).length
          : reason === "automation"
            ? Math.max(0, (this.auth.maxAutomationExecutionsPerMonth() ?? 0) - (this.automationExecutionsRemaining() ?? 0))
            : undefined,
    });
  }

  async copyText(value: string | null): Promise<void> {
    if (!value) return;
    await copyToClipboard(value);
  }

  /**
   * Undo instead of confirm for hard deletes. The row disappears at once and the DELETE is only sent
   * when the toast expires or is dismissed; Undo puts the row back without the server ever hearing
   * about it. A failed DELETE also restores the row so the UI never lies about what exists.
   */
  deferDelete(options: {
    message: string;
    icon: string;
    hide: () => void;
    restore: () => void;
    request: () => Promise<unknown>;
  }): void {
    options.hide();
    this.toasts.undoable({
      message: options.message,
      icon: options.icon,
      undo: options.restore,
      commit: async () => {
        try {
          await options.request();
        } catch (error) {
          options.restore();
          this.toasts.info($localize`:Toast; the reason follows:Couldn't delete: ${extractWorkspaceSettingsError(error)}:reason:`, "alert-triangle");
        }
      },
    });
  }

  /** Re-insert a hidden row at its original sort position so Undo does not shuffle the list. */
  insertBack<T>(items: T[], item: T, key: (row: T) => string | number): T[] {
    const value = Number(key(item));
    const index = items.findIndex((row) => Number(key(row)) > value);
    return index < 0 ? [...items, item] : [...items.slice(0, index), item, ...items.slice(index)];
  }

  private attachSocket(activeWorkspaceId: string): () => void {
    const socket = this.sockets.connect();
    const leaveWorkspace = this.sockets.joinWorkspace(activeWorkspaceId);
    const matchWs = (workspaceId: string) => workspaceId === activeWorkspaceId;

    const handlers: Partial<ServerToClientEvents> = {
      "list:created": ({ workspaceId, list }) => {
        if (!matchWs(workspaceId)) return;
        this.lists.update((ls) => [...ls.filter((l) => l.id !== list.id), list as unknown as List]);
      },
      "list:updated": ({ workspaceId, list }) => {
        if (!matchWs(workspaceId)) return;
        this.lists.update((ls) => ls.map((l) => (l.id === list.id ? (list as unknown as List) : l)));
      },
      "list:moved": ({ workspaceId, listId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.lists.update((items) => withPosition(items, listId, position).sort(byPosition));
      },
      "list:rebalanced": ({ workspaceId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.lists.update((items) => applyPositions(items, positions).sort(byPosition));
      },
      "list:deleted": ({ workspaceId, listId }) => {
        if (!matchWs(workspaceId)) return;
        this.lists.update((ls) => ls.filter((l) => l.id !== listId));
      },
      "customField:created": ({ workspaceId, customField }) => {
        if (!matchWs(workspaceId)) return;
        this.fields.update((fs) => [...fs.filter((f) => f.id !== customField.id), customField]);
      },
      "customField:updated": ({ workspaceId, customField }) => {
        if (!matchWs(workspaceId)) return;
        this.fields.update((fs) => fs.map((f) => (f.id === customField.id ? customField : f)));
      },
      "customField:moved": ({ workspaceId, fieldId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.fields.update((items) => withPosition(items, fieldId, position).sort(byPosition));
      },
      "customField:rebalanced": ({ workspaceId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.fields.update((items) => applyPositions(items, positions).sort(byPosition));
      },
      "customField:deleted": ({ workspaceId, fieldId }) => {
        if (!matchWs(workspaceId)) return;
        this.fields.update((fs) => fs.filter((f) => f.id !== fieldId));
      },
      "customFieldOption:created": ({ workspaceId, fieldId, option }) => {
        if (!matchWs(workspaceId)) return;
        this.applyOptionChange(fieldId, (options) => [...options.filter((o) => o.id !== option.id), option]);
      },
      "customFieldOption:updated": ({ workspaceId, fieldId, option }) => {
        if (!matchWs(workspaceId)) return;
        this.applyOptionChange(fieldId, (options) => options.map((o) => (o.id === option.id ? option : o)));
      },
      "customFieldOption:moved": ({ workspaceId, fieldId, optionId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.applyOptionChange(fieldId, (options) => withPosition(options, optionId, position));
      },
      "customFieldOption:rebalanced": ({ workspaceId, fieldId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.applyOptionChange(fieldId, (options) => applyPositions(options, positions));
      },
      "customFieldOption:deleted": ({ workspaceId, fieldId, optionId }) => {
        if (!matchWs(workspaceId)) return;
        this.applyOptionChange(fieldId, (options) => options.filter((o) => o.id !== optionId));
      },
      "checklistTemplate:created": ({ workspaceId, template }) => {
        if (!matchWs(workspaceId)) return;
        this.templates.update((ts) => sortTemplates([...ts.filter((t) => t.id !== template.id), template]));
      },
      "checklistTemplate:updated": ({ workspaceId, template }) => {
        if (!matchWs(workspaceId)) return;
        this.templates.update((ts) => ts.map((t) => (t.id === template.id ? template : t)));
      },
      "checklistTemplate:moved": ({ workspaceId, templateId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.templates.update((ts) => sortTemplates(withPosition(ts, templateId, position)));
      },
      "checklistTemplate:rebalanced": ({ workspaceId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.templates.update((ts) => sortTemplates(applyPositions(ts, positions)));
      },
      "checklistTemplate:deleted": ({ workspaceId, templateId }) => {
        if (!matchWs(workspaceId)) return;
        this.templates.update((ts) => ts.filter((t) => t.id !== templateId));
      },
      "automation:created": ({ workspaceId, automation }) => {
        if (!matchWs(workspaceId)) return;
        const normalized = normalizeAutomation(automation, this.fields(), this.automationMembers()[0]?.userId);
        this.automations.update((items) => sortAutomations([...items.filter((item) => item.id !== normalized.id), normalized]));
      },
      "automation:updated": ({ workspaceId, automation }) => {
        if (!matchWs(workspaceId)) return;
        this.applyAutomationUpdated(automation);
      },
      "automation:moved": ({ workspaceId, automationId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.automations.update((items) => sortAutomations(withPosition(items, automationId, position)));
      },
      "automation:rebalanced": ({ workspaceId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.automations.update((items) => sortAutomations(applyPositions(items, positions)));
      },
      "automation:deleted": ({ workspaceId, automationId }) => {
        if (!matchWs(workspaceId)) return;
        this.automations.update((items) => items.filter((item) => item.id !== automationId));
      },
      "cardLabel:created": ({ workspaceId, cardLabel }) => {
        if (!matchWs(workspaceId)) return;
        this.labels.update((ls) => [...ls.filter((l) => l.id !== cardLabel.id), cardLabel]);
      },
      "cardLabel:updated": ({ workspaceId, cardLabel }) => {
        if (!matchWs(workspaceId)) return;
        this.labels.update((ls) => ls.map((l) => (l.id === cardLabel.id ? cardLabel : l)));
      },
      "cardLabel:moved": ({ workspaceId, labelId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.labels.update((items) => withPosition(items, labelId, position).sort(byPosition));
      },
      "cardLabel:rebalanced": ({ workspaceId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.labels.update((items) => applyPositions(items, positions).sort(byPosition));
      },
      "cardLabel:deleted": ({ workspaceId, labelId }) => {
        if (!matchWs(workspaceId)) return;
        this.labels.update((ls) => ls.filter((l) => l.id !== labelId));
      },
      "workspace:updated": ({ workspace }) => {
        if (!matchWs(workspace.id)) return;
        this.applyWorkspace(workspace as unknown as Workspace, this.name() === this.workspace()?.name);
      },
      "workspace:deleted": ({ workspaceId }) => {
        if (!matchWs(workspaceId)) return;
        this.workspaceService.removeWorkspace(workspaceId);
        void this.router.navigateByUrl("/");
      },
      "workspace:member:added": ({ workspaceId, member }) => {
        if (!matchWs(workspaceId)) return;
        this.members.update((rows) => (rows.some((r) => r.userId === member.userId) ? rows : [...rows, member as unknown as MemberRow]));
      },
      "workspace:member:updated": ({ workspaceId, member }) => {
        if (!matchWs(workspaceId)) return;
        this.members.update((rows) => rows.map((r) => (r.userId === member.userId ? { ...r, role: member.role } : r)));
        if (member.userId === this.currentUserId()) void this.reconcileCurrentSettingsAccess();
      },
      "client:user:role-changed": ({ userId }) => {
        if (userId === this.currentUserId()) void this.reconcileCurrentSettingsAccess();
      },
      "user:profile:updated": ({ userId, displayName, avatarUrl }) => {
        this.members.update((rows) => rows.map((row) => (row.userId === userId ? { ...row, displayName, avatarUrl } : row)));
        this.acceptedGuests.update((rows) => rows.map((row) => (row.userId === userId ? { ...row, displayName, avatarUrl } : row)));
      },
      "workspace:member:removed": ({ workspaceId, userId }) => {
        if (!matchWs(workspaceId)) return;
        this.members.update((rows) => rows.filter((r) => r.userId !== userId));
      },
      "board:created": ({ workspaceId, board }) => {
        if (!matchWs(workspaceId)) return;
        if (board.archivedAt) return;
        this.boardList.update((bs) => (bs.some((b) => b.id === board.id) ? bs : sortBoards([...bs, board as unknown as Board])));
        this.upsertGuestBoard(board as unknown as Board);
      },
      "board:updated": ({ board, organisationInProgressEnabled, features }) => {
        if (!matchWs(board.workspaceId)) return;
        if (organisationInProgressEnabled !== undefined) this.organisationInProgressEnabled.set(organisationInProgressEnabled);
        if (features) {
          const drafts = this.featureDrafts();
          this.organisationFeatures.update((current) => ({
            dependencies: drafts.dependencies ? features.dependencies : current.dependencies,
            timeline: drafts.timeline ? features.timeline : current.timeline,
            inProgress: organisationInProgressEnabled ?? current.inProgress,
          }));
        }
        const updated = board as unknown as Board;
        if (updated.archivedAt) {
          this.boardList.update((bs) => bs.filter((b) => b.id !== updated.id));
          this.removeGuestBoard(updated.id);
          if (this.managingBoardAccessId() === updated.id) this.managingBoardAccessId.set(null);
          return;
        }
        this.boardList.update((bs) => sortBoards(bs.map((b) => (b.id === updated.id ? updated : b))));
        this.updateGuestBoard(updated);
      },
      "board:moved": ({ workspaceId, boardId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.boardList.update((bs) => sortBoards(withPosition(bs, boardId, position)));
        this.guestBoards.update((boards) => sortBoards(withPosition(boards, boardId, position)));
      },
      "board:rebalanced": ({ workspaceId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.boardList.update((bs) => sortBoards(applyPositions(bs, positions)));
        this.guestBoards.update((boards) => sortBoards(applyPositions(boards, positions)));
      },
      "board:deleted": ({ boardId }) => {
        this.boardList.update((bs) => bs.filter((b) => b.id !== boardId));
        this.removeGuestBoard(boardId);
        if (this.managingBoardAccessId() === boardId) this.managingBoardAccessId.set(null);
      },
      "boardGroup:created": ({ workspaceId, group }) => {
        if (!matchWs(workspaceId)) return;
        this.boardGroups.update((groups) => sortBoardGroups([...groups.filter((g) => g.id !== group.id), group as unknown as BoardGroup]));
      },
      "boardGroup:updated": ({ workspaceId, group }) => {
        if (!matchWs(workspaceId)) return;
        this.boardGroups.update((groups) => sortBoardGroups(groups.map((g) => (g.id === group.id ? (group as unknown as BoardGroup) : g))));
      },
      "boardGroup:moved": ({ workspaceId, groupId, position }) => {
        if (!matchWs(workspaceId)) return;
        this.boardGroups.update((groups) => sortBoardGroups(withPosition(groups, groupId, position)));
      },
      "boardGroup:rebalanced": ({ workspaceId, positions }) => {
        if (!matchWs(workspaceId)) return;
        this.boardGroups.update((groups) => sortBoardGroups(applyPositions(groups, positions)));
      },
      "boardGroup:deleted": ({ workspaceId, groupId }) => {
        if (!matchWs(workspaceId)) return;
        this.boardGroups.update((groups) => groups.filter((g) => g.id !== groupId));
        this.boardList.update((boards) => boards.map((board) => (board.groupId === groupId ? { ...board, groupId: null } : board)));
      },
    };

    for (const [event, handler] of Object.entries(handlers)) {
      socket.on(event as keyof ServerToClientEvents, handler as never);
    }
    return () => {
      for (const [event, handler] of Object.entries(handlers)) {
        socket.off(event as keyof ServerToClientEvents, handler as never);
      }
      leaveWorkspace();
    };
  }
}
