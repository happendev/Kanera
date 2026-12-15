import type { OnDestroy } from "@angular/core";
import { Injectable, computed, inject, signal } from "@angular/core";
import { Router } from "@angular/router";
import type { ColorToken } from "@kanera/shared/colors";
import type { Board, Workspace } from "@kanera/shared/schema";
import type { WorkspaceFeature } from "@kanera/shared/workspace-features";
import { ApiClient } from "../../../core/api/api.client";
import { AuthService } from "../../../core/auth/auth.service";
import { icu } from "../../../core/i18n/icu";
import { WorkspaceService } from "../../../core/workspace/workspace.service";
import { ConfirmService } from "../../../shared/confirm.service";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { timeZonePickerGroups } from "./time-zone-options";

const GENERAL_SETTINGS_SAVE_DEBOUNCE_MS = 300;

@Injectable()
export class GeneralSettingsService implements OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly router = inject(Router);
  private readonly workspaceService = inject(WorkspaceService);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly workspace = this.ctx.workspace;
  readonly workspaceId = this.ctx.workspaceId;
  readonly boardId = this.ctx.boardId;
  readonly isStandalone = this.ctx.isStandalone;
  readonly entityKind = this.ctx.entityKind;
  readonly canManageApi = this.ctx.canManageApi;
  readonly autosave = this.ctx.autosave;
  readonly name = this.ctx.name;
  readonly icon = this.ctx.icon;
  readonly accentColor = this.ctx.accentColor;
  readonly boardList = this.ctx.boardList;
  readonly boardLinkingEnabledDraft = this.ctx.boardLinkingEnabledDraft;
  readonly notesEnabledDraft = this.ctx.notesEnabledDraft;
  readonly autoQueueEnabledDraft = this.ctx.autoQueueEnabledDraft;
  readonly generalSettingsError = this.ctx.generalSettingsError;
  readonly completedCardsActiveDaysDraft = this.ctx.completedCardsActiveDaysDraft;
  readonly inactiveCardsDaysDraft = this.ctx.inactiveCardsDaysDraft;
  readonly inProgressAlertDaysDraft = this.ctx.inProgressAlertDaysDraft;
  readonly timeZoneDraft = this.ctx.timeZoneDraft;
  readonly organisationInProgressEnabled = this.ctx.organisationInProgressEnabled;
  readonly organisationFeatures = this.ctx.organisationFeatures;
  readonly effectiveFeatures = this.ctx.effectiveFeatures;
  readonly featureSaving = this.ctx.featureSaving;
  readonly progressSettingsEnabled = this.ctx.progressSettingsEnabled;
  readonly progressBoardSaving = this.ctx.progressBoardSaving;

  readonly boardLinkingSaving = signal(false);
  readonly boardLinkingError = signal<string | null>(null);
  readonly notesSaving = signal(false);
  readonly notesError = signal<string | null>(null);
  readonly autoQueueSaving = signal(false);
  readonly autoQueueError = signal<string | null>(null);
  readonly generalSettingsSaving = signal(false);
  readonly featureError = signal<string | null>(null);
  /** Every zone the browser knows, ordered by UTC offset and always including the saved one. */
  readonly timeZoneGroups = computed(() => timeZonePickerGroups(this.timeZoneDraft()));

  private nameSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private generalSettingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly unregisterBeforeReset: () => void;

  private readonly flushPendingSaves = () => {
    if (this.nameSaveTimer !== null) this.saveWorkspaceNameNow();
    this.saveGeneralSettingsNow();
  };

  constructor() {
    this.unregisterBeforeReset = this.ctx.registerBeforeResetFlusher(this.flushPendingSaves);
  }

  ngOnDestroy(): void {
    this.flushPendingSaves();
    this.unregisterBeforeReset();
  }

  private clearNameSaveTimer(): void {
    if (!this.nameSaveTimer) return;
    clearTimeout(this.nameSaveTimer);
    this.nameSaveTimer = null;
  }

  private async patchWorkspace(patch: {
    name?: string;
    cardKeyPrefix?: string;
    icon?: string | null;
    accentColor?: ColorToken | null;
    completedCardsActiveDays?: number;
    inactiveCardsDays?: number;
    inProgressAlertDays?: number;
    timeZone?: string;
    boardLinkingEnabled?: boolean;
    notesEnabled?: boolean;
    autoQueueEnabled?: boolean;
    dependenciesEnabled?: boolean;
    timelineEnabled?: boolean;
    inProgressEnabled?: boolean;
  }): Promise<void> {
    const ws = await this.autosave.track(() => this.api.patch<Workspace>(`/workspaces/${this.workspaceId()}`, patch));
    this.ctx.applyWorkspace(ws);
  }

  private async patchEntityName(name: string): Promise<void> {
    const standaloneBoardId = this.isStandalone() ? this.boardId() : undefined;
    if (!standaloneBoardId) {
      await this.patchWorkspace({ name });
      return;
    }

    // A standalone board's visible identity is the board row. Use the same mutation as the Boards
    // settings rename so board clients receive the canonical event first; the API mirrors and emits
    // the hidden workspace row for settings and navigation consumers.
    const board = await this.autosave.track(() => this.api.patch<Board>(`/boards/${standaloneBoardId}`, { name }));
    this.boardList.update((boards) => boards.map((item) => (item.id === board.id ? board : item)));
    this.ctx.updateGuestBoard(board);
    this.workspace.update((workspace) => (workspace ? { ...workspace, name: board.name, updatedAt: board.updatedAt } : workspace));
  }

  updateWorkspaceName(value: string): void {
    this.name.set(value);
    this.clearNameSaveTimer();
    const name = value.trim();
    if (!name || name === this.workspace()?.name) return;
    this.nameSaveTimer = setTimeout(() => {
      this.nameSaveTimer = null;
      void this.patchEntityName(name);
    }, 300);
  }

  saveWorkspaceNameNow(): void {
    this.clearNameSaveTimer();
    const name = this.name().trim();
    if (!name || name === this.workspace()?.name) return;
    void this.patchEntityName(name);
  }

  updateWorkspaceIcon(icon: string): void {
    this.icon.set(icon);
    void this.patchWorkspace({ icon });
  }

  updateWorkspaceAccentColor(accentColor: ColorToken | null): void {
    this.accentColor.set(accentColor);
    this.workspaceService.updateAccentColor(this.workspaceId(), accentColor);
    void this.patchWorkspace({ accentColor });
  }

  updateCompletedCardsActiveDays(value: string): void {
    const days = Math.max(0, Math.min(365, Math.trunc(Number(value) || 0)));
    this.completedCardsActiveDaysDraft.set(days);
    this.queueGeneralSettingsSave();
  }

  updateInactiveCardsDays(value: string): void {
    const days = Math.max(0, Math.min(365, Math.trunc(Number(value) || 0)));
    this.inactiveCardsDaysDraft.set(days);
    this.queueGeneralSettingsSave();
  }

  updateInProgressAlertDays(value: string): void {
    const days = Math.max(0, Math.min(365, Math.trunc(Number(value) || 0)));
    this.inProgressAlertDaysDraft.set(days);
    this.queueGeneralSettingsSave();
  }

  updateTimeZone(value: string): void {
    if (!value || this.generalSettingsSaving()) return;
    this.timeZoneDraft.set(value);
    // A select is one deliberate choice, not typing: save it without the debounce.
    this.queueGeneralSettingsSave();
    this.saveGeneralSettingsNow();
  }

  private queueGeneralSettingsSave(): void {
    if (this.generalSettingsSaveTimer) clearTimeout(this.generalSettingsSaveTimer);
    this.ctx.hasPendingGeneralSettingsSave = true;
    this.generalSettingsSaveTimer = setTimeout(() => {
      this.generalSettingsSaveTimer = null;
      this.ctx.hasPendingGeneralSettingsSave = false;
      void this.saveGeneralSettings();
    }, GENERAL_SETTINGS_SAVE_DEBOUNCE_MS);
  }

  saveGeneralSettingsNow(): void {
    if (!this.generalSettingsSaveTimer) return;
    clearTimeout(this.generalSettingsSaveTimer);
    this.generalSettingsSaveTimer = null;
    this.ctx.hasPendingGeneralSettingsSave = false;
    void this.saveGeneralSettings();
  }

  private async saveGeneralSettings(): Promise<void> {
    const workspace = this.workspace();
    const workspaceId = this.workspaceId();
    if (!workspace || !workspaceId || this.generalSettingsSaving()) return;
    const patch = {
      completedCardsActiveDays: this.completedCardsActiveDaysDraft(),
      inactiveCardsDays: this.inactiveCardsDaysDraft(),
      inProgressAlertDays: this.inProgressAlertDaysDraft(),
      timeZone: this.timeZoneDraft(),
    };
    if (
      workspace.completedCardsActiveDays === patch.completedCardsActiveDays
      && workspace.inactiveCardsDays === patch.inactiveCardsDays
      && workspace.inProgressAlertDays === patch.inProgressAlertDays
      && workspace.timeZone === patch.timeZone
    ) return;

    this.generalSettingsSaving.set(true);
    this.generalSettingsError.set(null);
    try {
      const updated = await this.autosave.track(() => this.api.patch<Workspace>(`/workspaces/${workspaceId}`, patch));
      if (this.workspaceId() === workspaceId) this.ctx.applyWorkspace(updated);
    } catch {
      if (this.workspaceId() === workspaceId) {
        this.completedCardsActiveDaysDraft.set(workspace.completedCardsActiveDays);
        this.inactiveCardsDaysDraft.set(workspace.inactiveCardsDays);
        this.inProgressAlertDaysDraft.set(workspace.inProgressAlertDays);
        this.timeZoneDraft.set(workspace.timeZone);
        this.generalSettingsError.set(this.isStandalone() ? $localize`Board defaults could not be updated.` : $localize`Workspace defaults could not be updated.`);
      }
    } finally {
      this.generalSettingsSaving.set(false);
    }
  }

  async updateCardKeyPrefix(cardKeyPrefix: string): Promise<void> {
    await this.patchWorkspace({ cardKeyPrefix });
  }

  async updateBoardLinkingEnabled(enabled: boolean, control?: HTMLInputElement): Promise<void> {
    const workspace = this.workspace();
    if (!workspace || this.boardLinkingSaving()) return;
    const previous = workspace.boardLinkingEnabled !== false;
    const restorePrevious = () => {
      this.boardLinkingEnabledDraft.set(previous);
      if (control) control.checked = previous;
    };
    if (previous === enabled) {
      restorePrevious();
      return;
    }
    this.boardLinkingEnabledDraft.set(enabled);
    this.boardLinkingSaving.set(true);
    this.boardLinkingError.set(null);
    try {
      if (!enabled) {
        const { count } = await this.api.get<{ count: number }>(`/workspaces/${this.workspaceId()}/mirror-status`);
        if (count > 0 && !await this.confirm.open({
          title: $localize`Disable board linking?`,
          message: icu($localize`:Confirm dialog:{count, plural, one {# board link will be deleted. This cannot be undone.} other {# board links will be deleted. This cannot be undone.}}`, { count }),
          confirmLabel: $localize`:Confirm button:Disable and delete links`,
          danger: true,
        })) {
          restorePrevious();
          return;
        }
      }
      await this.patchWorkspace({ boardLinkingEnabled: enabled });
    } catch {
      restorePrevious();
      this.boardLinkingError.set($localize`Board linking could not be updated.`);
    } finally {
      this.boardLinkingSaving.set(false);
    }
  }

  async updateNotesEnabled(enabled: boolean, control?: HTMLInputElement): Promise<void> {
    const workspace = this.workspace();
    if (!workspace || this.notesSaving()) return;
    const previous = workspace.notesEnabled !== false;
    const restorePrevious = () => {
      this.notesEnabledDraft.set(previous);
      if (control) control.checked = previous;
    };
    if (previous === enabled) {
      restorePrevious();
      return;
    }
    this.notesEnabledDraft.set(enabled);
    this.notesSaving.set(true);
    this.notesError.set(null);
    try {
      await this.patchWorkspace({ notesEnabled: enabled });
    } catch {
      restorePrevious();
      this.notesError.set($localize`Notes could not be updated.`);
    } finally {
      this.notesSaving.set(false);
    }
  }

  async updateAutoQueueEnabled(enabled: boolean, control?: HTMLInputElement): Promise<void> {
    const workspace = this.workspace();
    if (!workspace || this.autoQueueSaving()) return;
    const previous = workspace.autoQueueEnabled !== false;
    const restorePrevious = () => {
      this.autoQueueEnabledDraft.set(previous);
      if (control) control.checked = previous;
    };
    if (previous === enabled) {
      restorePrevious();
      return;
    }
    this.autoQueueEnabledDraft.set(enabled);
    this.autoQueueSaving.set(true);
    this.autoQueueError.set(null);
    try {
      await this.patchWorkspace({ autoQueueEnabled: enabled });
    } catch {
      restorePrevious();
      this.autoQueueError.set($localize`Auto-queue could not be updated.`);
    } finally {
      this.autoQueueSaving.set(false);
    }
  }

  async updateFeatureEnabled(feature: WorkspaceFeature, enabled: boolean, control?: HTMLInputElement): Promise<void> {
    const workspace = this.workspace();
    if (!workspace || this.featureSaving()) return;
    const previous = this.ctx.featureDrafts()[feature];
    const restorePrevious = () => {
      this.ctx.featureDrafts.update((drafts) => ({ ...drafts, [feature]: previous }));
      if (control) control.checked = previous;
    };
    if (previous === enabled) {
      restorePrevious();
      return;
    }
    this.ctx.featureDrafts.update((drafts) => ({ ...drafts, [feature]: enabled }));
    this.featureSaving.set(feature);
    this.featureError.set(null);
    try {
      await this.patchWorkspace({ [`${feature}Enabled`]: enabled });
    } catch {
      restorePrevious();
      this.featureError.set($localize`:Error under the workspace planning feature switches:The setting could not be updated.`);
    } finally {
      this.featureSaving.set(null);
    }
  }

  updateBoardInProgress(id: string, enabled: boolean, input?: HTMLInputElement): Promise<void> {
    return this.ctx.updateBoardInProgress(id, enabled, input);
  }

  async deleteWorkspace(): Promise<void> {
    const ws = this.workspace();
    if (!ws) return;
    if (!this.canManageApi()) return;
    if (!await this.confirm.open({
      title: this.isStandalone()
        ? $localize`:Confirm dialog title:Delete board "${ws.name}:board:"?`
        : $localize`:Confirm dialog title:Delete workspace "${ws.name}:workspace:"?`,
      message: this.isStandalone()
        ? $localize`This will permanently delete this board, its lists, cards, attachments and settings.`
        : $localize`This will permanently delete all boards, lists, attachments and cards inside it.`,
      confirmLabel: this.isStandalone() ? $localize`:Confirm button:Delete board` : $localize`:Confirm button:Delete workspace`,
      confirmationText: ws.name,
    })) return;
    await this.api.delete(`/workspaces/${this.workspaceId()}`, { confirmationName: ws.name });
    const remainingWorkspaces = await this.api.get<Workspace[]>("/workspaces");
    const hasWorkspace = remainingWorkspaces.length > 0;
    this.auth.updateUser((u) => ({ ...u, hasWorkspace }));
    const home = await this.api.get<{ groups?: { workspace: { kind?: string }; boards: unknown[] }[]; guestGroups?: { boards: unknown[] }[] }>("/home/boards").catch(() => null);
    const hasOtherBoardAccess = home?.groups?.some((group) => group.boards.length > 0) || home?.guestGroups?.some((group) => group.boards.length > 0);
    await this.router.navigateByUrl(hasWorkspace || hasOtherBoardAccess ? "/" : "/onboarding");
  }
}
