import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from "@angular/core";
import type {
  NotificationSettingsResponse,
  NotificationSettingType,
  NotificationWorkspaceRule,
  PersonalNotificationChannel,
  PersonalNotificationTestResponse,
} from "@kanera/shared/dto";
import { ApiClient } from "../../../core/api/api.client";
import { STORAGE_KEYS } from "../../../core/browser/browser-contracts";
import { UnsavedWorkService } from "../../../core/browser/unsaved-work.service";
import { MentionSoundService } from "../../../core/notifications/mention-sound.service";
import { AutosaveTracker } from "../../../shared/autosave-tracker";
import { ConfirmService } from "../../../shared/confirm.service";
import { ToastService } from "../../../shared/toast.service";
import { AccountSettingsContext, extractAccountSettingsError } from "../account-settings.context";

const NOTIFICATION_ROWS: { key: NotificationSettingType; label: string }[] = [
  { key: "cardAssigned", label: $localize`:Notification type:Card assigned` },
  { key: "cardCommentAdded", label: $localize`:Notification type:Card comment added` },
  { key: "commentMentioned", label: $localize`:Notification type:Tagged in a comment` },
  { key: "cardDueDateChanged", label: $localize`:Notification type:Card due date changed` },
  { key: "cardOverdue", label: $localize`:Notification type:Card overdue` },
  { key: "cardReminder", label: $localize`:Notification type:Your card reminders` },
  { key: "reactionAdded", label: $localize`:Notification type; someone gave your comment or uploaded file a thumbs-up:Thumbs-up on your comment or file` },
  { key: "cardDependency", label: $localize`:Notification type - a card you watch became blocked by another card or started blocking one, or a card assigned to you or that you watch lost its last blocker:Card blocked, blocking or ready to start` },
];

export interface NotificationBoardOption {
  id: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "standard" | "board";
  clientId: string;
  clientName: string;
}

export interface NotificationWorkspaceGroup {
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "standard" | "board";
  clientId: string;
  clientName: string;
  customized: boolean;
}

type WorkspaceNotificationChannel = keyof NotificationSettingsResponse["types"]["cardAssigned"];

const WORKSPACE_NOTIFICATION_CHANNELS = [
  { key: "email", label: $localize`:Notification channel name:Email`, icon: "mail" },
  { key: "push", label: $localize`:Notification channel name (browser push notifications):Push`, icon: "bell" },
  { key: "ntfy", label: "ntfy", icon: "broadcast" },
  { key: "gotify", label: "Gotify", icon: "device-mobile-message" },
  { key: "webhook", label: $localize`:Notification channel name:Webhook`, icon: "webhook" },
] as const satisfies ReadonlyArray<{
  key: WorkspaceNotificationChannel;
  label: string;
  icon: string;
}>;

const ACCOUNT_DEFAULTS_LABEL = $localize`:Workspace notification rule status — follows the account-wide settings:Account defaults`;

/** Display name of a personal notification channel. ntfy and Gotify are product names. */
function personalChannelLabel(channel: PersonalNotificationChannel): string {
  return channel === "ntfy" ? "ntfy" : channel === "gotify" ? "Gotify" : $localize`:Notification channel name:Webhook`;
}

/**
 * Tab-scoped state for `/settings/notifications`. Provided on `AccountSettingsNotificationsPage`
 * so notification preferences, personal channels, and workspace rule editors are lazy-loaded with
 * the tab chunk and cleaned up when leaving the tab.
 */
@Injectable()
export class NotificationsSettingsService {
  private readonly api = inject(ApiClient);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly ctx = inject(AccountSettingsContext);

  readonly browserPush = this.ctx.browserPush;
  readonly mentionSound = inject(MentionSoundService);
  readonly isHosted = this.ctx.isHosted;
  readonly lifecycleEmailAvailable = this.ctx.lifecycleEmailAvailable;
  readonly personalNotificationChannelsAllowed = this.ctx.personalNotificationChannelsAllowed;
  readonly notificationRows = NOTIFICATION_ROWS;

  readonly notificationSettings = signal<NotificationSettingsResponse | null>(null);
  readonly notificationSettingsLoading = signal(false);
  readonly notificationSettingsSaving = signal(false);
  readonly pushOptInAttempted = signal(false);
  readonly notificationSettingsError = signal<string | null>(null);
  /** Toggles on the notifications tab save on change; the chip fed by this is their only confirmation. */
  readonly notificationAutosave = new AutosaveTracker(inject(DestroyRef));
  readonly personalChannelBusy = signal<PersonalNotificationChannel | null>(null);
  readonly ntfyServerUrl = signal("");
  readonly ntfyTopic = signal("");
  readonly ntfyToken = signal("");
  readonly gotifyServerUrl = signal("");
  readonly gotifyToken = signal("");
  readonly personalWebhookUrl = signal("");
  readonly generatedWebhookSecret = this.ctx.generatedWebhookSecret;
  readonly notificationBoards = signal<NotificationBoardOption[]>([]);
  readonly workspaceRuleDrafts = signal(new Map<string, NotificationWorkspaceRule>());
  readonly workspaceRuleSaving = signal<string | null>(null);
  /** Every matrix or pause change in the rule editor persists immediately; this chip sits in the editor heading. */
  readonly workspaceRuleAutosave = new AutosaveTracker(inject(DestroyRef));
  // Checkboxes stay enabled while a rule save is in flight so a burst of clicks is not dropped. A
  // change that lands mid-save is queued here and the whole draft is re-sent once the current PUT
  // settles, so the server always ends on the latest matrix.
  private readonly workspaceRuleSaveQueued = new Set<string>();
  readonly workspaceRuleEditorId = signal<string | null>(null);
  readonly workspaceRulePickerOpen = signal(false);
  private readonly unsavedSource = Symbol("account-settings-notifications");

  private readonly channelDraftDirty = computed(() => {
    const channels = this.notificationSettings()?.personalChannels;
    return Boolean(channels) && (
      this.ntfyServerUrl().trim() !== (channels?.ntfy.serverUrl ?? "")
      || this.ntfyTopic().trim() !== (channels?.ntfy.topic ?? "")
      || this.ntfyToken() !== ""
      || this.gotifyServerUrl().trim() !== (channels?.gotify.serverUrl ?? "")
      || this.gotifyToken() !== ""
      || this.personalWebhookUrl().trim() !== (channels?.webhook.url ?? "")
    );
  });

  readonly availableWorkspaceNotificationChannels = computed(() =>
    WORKSPACE_NOTIFICATION_CHANNELS.filter((channel) => this.workspaceChannelGloballyAvailable(channel.key)),
  );
  readonly notificationWorkspaceGroups = computed<NotificationWorkspaceGroup[]>(() => {
    const settings = this.notificationSettings();
    const customizedIds = new Set(settings?.workspaceRules.map((rule) => rule.workspaceId) ?? []);
    const groups = new Map<string, NotificationWorkspaceGroup>();
    for (const board of this.notificationBoards()) {
      let group = groups.get(board.workspaceId);
      if (!group) {
        group = {
          workspaceId: board.workspaceId,
          workspaceName: board.workspaceKind === "board" ? board.name : board.workspaceName,
          workspaceKind: board.workspaceKind,
          clientId: board.clientId,
          clientName: board.clientName,
          customized: customizedIds.has(board.workspaceId),
        };
        groups.set(board.workspaceId, group);
      }
    }
    return Array.from(groups.values());
  });
  readonly customizedWorkspaceRuleGroups = computed(() =>
    this.notificationWorkspaceGroups().filter((group) => group.customized && group.workspaceKind === "standard"),
  );
  readonly customizedStandaloneRuleGroups = computed(() =>
    this.notificationWorkspaceGroups().filter((group) => group.customized && group.workspaceKind === "board"),
  );
  readonly inheritedWorkspaceRuleGroups = computed(() =>
    this.notificationWorkspaceGroups().filter((group) => !group.customized),
  );
  readonly workspaceRuleEditorGroup = computed(() => {
    const workspaceId = this.workspaceRuleEditorId();
    return workspaceId ? this.notificationWorkspaceGroups().find((group) => group.workspaceId === workspaceId) ?? null : null;
  });
  readonly pushToggleDisabled = computed(() => {
    const settings = this.notificationSettings();
    if (!settings) return true;
    if (this.notificationSettingsSaving() || !settings.push.enabled) return true;
    if (settings.pushEnabled) return false;
    return this.browserPush.loading() || this.browserPush.busy() || this.browserPush.unsupportedReason() !== null || this.browserPush.permission() === "denied";
  });
  readonly pushToggleHelp = computed(() => {
    const settings = this.notificationSettings();
    if (!settings) return "";
    if (settings.push.status === "org-disabled") return $localize`Push notifications are turned off for this organisation.`;
    if (settings.push.status === "system-disabled") return $localize`Push notifications are not configured for this Kanera deployment yet.`;
    if (settings.pushEnabled || this.pushOptInAttempted() || this.pushToggleDisabled()) return this.browserPush.statusMessage();
    return $localize`Turn on push to receive selected notifications in this browser.`;
  });
  readonly pushStatusTitle = computed(() => `${this.browserPush.statusBadge()} - ${this.browserPush.permissionLabel()}`);

  constructor() {
    effect((onCleanup) => {
      this.unsavedWork.setDirty(this.unsavedSource, this.channelDraftDirty());
      onCleanup(() => this.unsavedWork.setDirty(this.unsavedSource, false));
    });
    effect(() => {
      if (this.ctx.settingsScope()) {
        untracked(() => void this.loadNotificationSettings());
      }
    });
  }

  private async loadNotificationSettings(): Promise<void> {
    if (this.notificationSettingsLoading()) return;
    this.notificationSettingsLoading.set(true);
    this.notificationSettingsError.set(null);
    try {
      const [loadedSettings, boards] = await Promise.all([
        this.api.get<NotificationSettingsResponse>("/notifications/settings"),
        this.api.get<NotificationBoardOption[]>("/boards"),
      ]);
      const settings = this.normalizeNotificationSettings(loadedSettings);
      this.notificationSettings.set(settings);
      this.notificationBoards.set(boards);
      this.syncWorkspaceRuleDrafts(settings, boards);
      this.syncPersonalChannelDrafts(settings);
      await this.browserPush.initialise(true);
      await this.resumePendingPushOptIn();
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.notificationSettingsLoading.set(false);
    }
  }

  private syncPersonalChannelDrafts(settings: NotificationSettingsResponse): void {
    this.ntfyServerUrl.set(settings.personalChannels.ntfy.serverUrl ?? "");
    this.ntfyTopic.set(settings.personalChannels.ntfy.topic ?? "");
    this.ntfyToken.set("");
    this.gotifyServerUrl.set(settings.personalChannels.gotify.serverUrl ?? "");
    this.gotifyToken.set("");
    this.personalWebhookUrl.set(settings.personalChannels.webhook.url ?? "");
  }

  private applyNotificationSettings(settings: NotificationSettingsResponse): void {
    const normalized = this.normalizeNotificationSettings(settings);
    this.notificationSettings.set(normalized);
    if (settings.generatedWebhookSecret) this.generatedWebhookSecret.set(settings.generatedWebhookSecret);
    this.syncPersonalChannelDrafts(normalized);
  }

  private defaultWorkspaceRule(workspaceId: string): NotificationWorkspaceRule {
    return {
      workspaceId,
      paused: false,
      types: {
        cardAssigned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardCommentAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        commentMentioned: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardDueDateChanged: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardOverdue: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardReminder: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        reactionAdded: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
        cardDependency: { email: true, push: true, ntfy: true, gotify: true, webhook: true },
      },
    };
  }

  private normalizeNotificationSettings(settings: NotificationSettingsResponse): NotificationSettingsResponse {
    // Both workspaceRules and their type matrix were added after the original response contract.
    // Defaulting missing data to enabled preserves inheritance during rolling API/web deployments.
    return {
      ...settings,
      workspaceRules: (settings.workspaceRules ?? []).map((rule) => ({
        ...rule,
        types: rule.types ?? this.defaultWorkspaceRule(rule.workspaceId).types,
      })),
    };
  }

  private syncWorkspaceRuleDrafts(settings: NotificationSettingsResponse, boards = this.notificationBoards()): void {
    const stored = new Map(settings.workspaceRules.map((rule) => [rule.workspaceId, rule]));
    const drafts = new Map<string, NotificationWorkspaceRule>();
    for (const workspaceId of new Set(boards.map((board) => board.workspaceId))) {
      const rule = stored.get(workspaceId) ?? this.defaultWorkspaceRule(workspaceId);
      drafts.set(workspaceId, this.cloneWorkspaceRule(rule));
    }
    this.workspaceRuleDrafts.set(drafts);
  }

  workspaceRuleDraft(workspaceId: string): NotificationWorkspaceRule {
    return this.workspaceRuleDrafts().get(workspaceId) ?? this.defaultWorkspaceRule(workspaceId);
  }

  workspaceRuleSummary(group: NotificationWorkspaceGroup): string {
    if (!group.customized) return ACCOUNT_DEFAULTS_LABEL;
    const rule = this.notificationSettings()?.workspaceRules.find((candidate) => candidate.workspaceId === group.workspaceId);
    if (rule?.paused) return $localize`:Workspace notification rule status:Paused`;
    if (!rule) return ACCOUNT_DEFAULTS_LABEL;
    const availableChannels = this.availableWorkspaceNotificationChannels();
    const channelLabels = availableChannels
      // Unavailable account-level providers are omitted from both the editor and its summary. Their
      // stored rule values remain intact so configuring the provider later restores the selection.
      .filter((channel) =>
        NOTIFICATION_ROWS.some(
          (row) => this.workspaceTypeChannelGloballyAvailable(row.key, channel.key) && rule.types[row.key][channel.key],
        ),
      )
      .map((channel) => channel.label);
    const channelSummary = channelLabels.length > 0 ? channelLabels.join(" + ") : $localize`:Workspace notification rule summary:No channels`;
    // Count only types the account defaults deliver somewhere: a rule cannot switch on what is off
    // above, so a type that is off by default (thumbs-up email) must not read as the rule's restriction.
    const deliverableRows = NOTIFICATION_ROWS.filter((row) =>
      availableChannels.some((channel) => this.workspaceTypeChannelGloballyAvailable(row.key, channel.key)),
    );
    const enabledTypeCount = deliverableRows.filter((row) =>
      availableChannels.some(
        (channel) => this.workspaceTypeChannelGloballyAvailable(row.key, channel.key) && rule.types[row.key][channel.key],
      ),
    ).length;
    const typeSummary = enabledTypeCount === deliverableRows.length
      ? ""
      : ` · ${$localize`:Notification types enabled out of the total, e.g. "3/6 types":${enabledTypeCount}:enabled:/${deliverableRows.length}:total: types`}`;
    if (group.workspaceKind === "board") return $localize`:Notification rule summary for a standalone board:${channelSummary}:channels:${typeSummary}:types: · This board`;
    return `${channelSummary}${typeSummary}`;
  }

  workspaceRulePaused(group: NotificationWorkspaceGroup): boolean {
    if (!group.customized) return false;
    return !!this.notificationSettings()?.workspaceRules.find((candidate) => candidate.workspaceId === group.workspaceId)?.paused;
  }

  workspaceRuleContextLabel(group: NotificationWorkspaceGroup): string | null {
    const externalOrganisation = group.clientId !== this.ctx.user()?.clientId ? group.clientName : null;
    if (group.workspaceKind === "board") return externalOrganisation ? $localize`:Organisation name, then board kind:${externalOrganisation}:organisation: · Standalone board` : $localize`Standalone board`;
    return externalOrganisation;
  }

  openWorkspaceRulePicker(): void {
    this.workspaceRuleEditorId.set(null);
    this.workspaceRulePickerOpen.set(true);
  }

  editWorkspaceRule(group: NotificationWorkspaceGroup): void {
    // Opening an editor always starts from the persisted rule. Discarding a half-edited form must
    // not leak those values into a different workspace or a later editing session.
    this.restoreWorkspaceRuleDraft(group.workspaceId);
    this.workspaceRulePickerOpen.set(false);
    this.workspaceRuleEditorId.set(group.workspaceId);
    this.notificationSettingsError.set(null);
  }

  closeWorkspaceRuleEditor(): void {
    const workspaceId = this.workspaceRuleEditorId();
    if (workspaceId) this.restoreWorkspaceRuleDraft(workspaceId);
    this.workspaceRuleEditorId.set(null);
    this.workspaceRulePickerOpen.set(false);
    this.notificationSettingsError.set(null);
  }

  private restoreWorkspaceRuleDraft(workspaceId: string): void {
    const stored = this.notificationSettings()?.workspaceRules.find((rule) => rule.workspaceId === workspaceId)
      ?? this.defaultWorkspaceRule(workspaceId);
    this.updateWorkspaceRule(workspaceId, () => this.cloneWorkspaceRule(stored));
  }

  private cloneWorkspaceRule(rule: NotificationWorkspaceRule): NotificationWorkspaceRule {
    return {
      ...rule,
      types: {
        cardAssigned: { ...rule.types.cardAssigned },
        cardCommentAdded: { ...rule.types.cardCommentAdded },
        commentMentioned: { ...rule.types.commentMentioned },
        cardDueDateChanged: { ...rule.types.cardDueDateChanged },
        cardOverdue: { ...rule.types.cardOverdue },
        cardReminder: { ...rule.types.cardReminder },
        reactionAdded: { ...rule.types.reactionAdded },
        cardDependency: { ...rule.types.cardDependency },
      },
    };
  }

  updateWorkspaceRule(
    workspaceId: string,
    update: (rule: NotificationWorkspaceRule) => NotificationWorkspaceRule,
  ): void {
    const drafts = new Map(this.workspaceRuleDrafts());
    drafts.set(workspaceId, update(this.workspaceRuleDraft(workspaceId)));
    this.workspaceRuleDrafts.set(drafts);
  }

  // The rule editor autosaves: each setter updates the draft and persists it. Opening the editor
  // for a workspace on account defaults therefore creates its rule on the first change, which is
  // the intended meaning of "customize".
  setWorkspaceRuleChannel(workspaceId: string, channel: WorkspaceNotificationChannel, checked: boolean): Promise<void> {
    this.updateWorkspaceRule(workspaceId, (rule) => ({
      ...rule,
      types: Object.fromEntries(
        NOTIFICATION_ROWS.map((row) => [row.key, { ...rule.types[row.key], [channel]: checked }]),
      ) as NotificationWorkspaceRule["types"],
    }));
    return this.saveWorkspaceRule(workspaceId);
  }

  setWorkspaceRuleTypeChannel(workspaceId: string, type: NotificationSettingType, channel: WorkspaceNotificationChannel, checked: boolean): Promise<void> {
    this.updateWorkspaceRule(workspaceId, (rule) => ({
      ...rule,
      types: { ...rule.types, [type]: { ...rule.types[type], [channel]: checked } },
    }));
    return this.saveWorkspaceRule(workspaceId);
  }

  setWorkspaceRulePaused(workspaceId: string, paused: boolean): Promise<void> {
    this.updateWorkspaceRule(workspaceId, (rule) => ({ ...rule, paused }));
    return this.saveWorkspaceRule(workspaceId);
  }

  workspaceChannelGloballyAvailable(channel: WorkspaceNotificationChannel): boolean {
    const settings = this.notificationSettings();
    if (!settings) return false;
    if (channel === "email") return settings.emailEnabled;
    if (channel === "push") return settings.pushEnabled && settings.push.enabled;
    return settings.personalChannels[channel].enabled && settings.personalChannels[channel].configured;
  }

  workspaceTypeChannelGloballyAvailable(type: NotificationSettingType, channel: WorkspaceNotificationChannel): boolean {
    const settings = this.notificationSettings();
    return Boolean(settings?.types[type][channel]);
  }

  workspaceRuleChannelChecked(rule: NotificationWorkspaceRule, channel: WorkspaceNotificationChannel): boolean {
    const enabledRows = NOTIFICATION_ROWS.filter((row) => this.workspaceTypeChannelGloballyAvailable(row.key, channel));
    return enabledRows.length > 0 && enabledRows.every((row) => rule.types[row.key][channel]);
  }

  workspaceRuleChannelIndeterminate(rule: NotificationWorkspaceRule, channel: WorkspaceNotificationChannel): boolean {
    const enabledRows = NOTIFICATION_ROWS.filter((row) => this.workspaceTypeChannelGloballyAvailable(row.key, channel));
    const checked = enabledRows.filter((row) => rule.types[row.key][channel]).length;
    return checked > 0 && checked < enabledRows.length;
  }

  async saveWorkspaceRule(workspaceId: string): Promise<void> {
    if (this.workspaceRuleSaving()) {
      this.workspaceRuleSaveQueued.add(workspaceId);
      return;
    }
    const draft = this.workspaceRuleDraft(workspaceId);
    this.workspaceRuleSaving.set(workspaceId);
    this.workspaceRuleAutosave.markSaving();
    this.notificationSettingsError.set(null);
    try {
      const saved = await this.api.put<NotificationWorkspaceRule>(`/notifications/settings/workspaces/${workspaceId}`, {
        paused: draft.paused,
        types: draft.types,
      });
      this.notificationSettings.update((settings) => settings ? {
        ...settings,
        workspaceRules: [...settings.workspaceRules.filter((rule) => rule.workspaceId !== workspaceId), saved],
      } : settings);
      // A change queued mid-flight means the draft is already ahead of this response; syncing it
      // from `saved` would silently drop that click before the queued save re-sends it.
      if (!this.workspaceRuleSaveQueued.has(workspaceId)) this.updateWorkspaceRule(workspaceId, () => this.cloneWorkspaceRule(saved));
      this.workspaceRuleAutosave.markSaved();
    } catch (err) {
      // The compact editor closes and reopens across workspaces, so failed optimistic form state is
      // rolled back explicitly instead of silently reappearing in a later session. Queued changes
      // are dropped with it, since re-sending the restored rule would be a no-op write.
      this.workspaceRuleSaveQueued.delete(workspaceId);
      this.restoreWorkspaceRuleDraft(workspaceId);
      this.workspaceRuleAutosave.markError();
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.workspaceRuleSaving.set(null);
      const queued = [...this.workspaceRuleSaveQueued];
      this.workspaceRuleSaveQueued.clear();
      for (const queuedId of queued) void this.saveWorkspaceRule(queuedId);
    }
  }

  async resetWorkspaceRule(workspaceId: string): Promise<void> {
    if (this.workspaceRuleSaving()) return;
    this.workspaceRuleSaving.set(workspaceId);
    this.notificationSettingsError.set(null);
    try {
      await this.api.delete(`/notifications/settings/workspaces/${workspaceId}`);
      this.notificationSettings.update((settings) => settings ? {
        ...settings,
        workspaceRules: settings.workspaceRules.filter((rule) => rule.workspaceId !== workspaceId),
      } : settings);
      this.updateWorkspaceRule(workspaceId, () => this.defaultWorkspaceRule(workspaceId));
      this.toasts.success($localize`Workspace now uses global notification defaults.`);
      this.workspaceRuleEditorId.set(null);
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.workspaceRuleSaving.set(null);
    }
  }

  async setPersonalChannelEnabled(channel: PersonalNotificationChannel, checked: boolean): Promise<void> {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
    try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        personalChannels: { [channel]: { enabled: checked } },
      });
      this.applyNotificationSettings(updated);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  async savePersonalChannel(channel: PersonalNotificationChannel): Promise<void> {
    if (this.personalChannelBusy()) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const channelUpdate = channel === "ntfy"
        ? { serverUrl: this.ntfyServerUrl().trim() || null, topic: this.ntfyTopic().trim() || null, ...(this.ntfyToken() ? { token: this.ntfyToken() } : {}) }
        : channel === "gotify"
          ? { serverUrl: this.gotifyServerUrl().trim() || null, ...(this.gotifyToken() ? { token: this.gotifyToken() } : {}) }
          : { url: this.personalWebhookUrl().trim() || null };
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        personalChannels: { [channel]: channelUpdate },
      });
      this.applyNotificationSettings(updated);
      this.toasts.success($localize`:Toast; channel is ntfy, Gotify or Webhook:${personalChannelLabel(channel)}:channel: configuration saved.`);
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async clearPersonalChannelToken(channel: "ntfy" | "gotify"): Promise<void> {
    if (this.personalChannelBusy()) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        personalChannels: { [channel]: { token: null } },
      });
      this.applyNotificationSettings(updated);
      this.toasts.success($localize`:Toast; channel is ntfy or Gotify:${personalChannelLabel(channel)}:channel: token removed.`);
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async removePersonalChannel(channel: PersonalNotificationChannel): Promise<void> {
    if (!await this.confirm.open({
      title: channel === "webhook"
        ? $localize`Remove personal webhook configuration?`
        : $localize`:Confirm title; channel is ntfy or Gotify:Remove ${personalChannelLabel(channel)}:channel: configuration?`,
      message: $localize`Pending deliveries for this channel will be cancelled.`,
      confirmLabel: $localize`:Confirm button:Remove`,
      danger: true,
    })) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const channelUpdate = channel === "ntfy"
        ? { enabled: false, serverUrl: null, topic: null, token: null }
        : channel === "gotify"
          ? { enabled: false, serverUrl: null, token: null }
          : { enabled: false, url: null };
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", { personalChannels: { [channel]: channelUpdate } });
      this.generatedWebhookSecret.set(null);
      this.applyNotificationSettings(updated);
      this.toasts.success($localize`Notification channel removed.`);
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async testPersonalChannel(channel: PersonalNotificationChannel): Promise<void> {
    if (this.personalChannelBusy()) return;
    this.personalChannelBusy.set(channel);
    this.notificationSettingsError.set(null);
    try {
      const result = await this.api.post<PersonalNotificationTestResponse>(`/notifications/channels/${channel}/test`, {});
      if (result.delivered) this.toasts.success($localize`:Toast; channel is ntfy, Gotify or Webhook:${personalChannelLabel(channel)}:channel: test delivered.`);
      else this.notificationSettingsError.set(result.error ?? $localize`Test delivery failed.`);
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async rotatePersonalWebhookSecret(): Promise<void> {
    if (this.personalChannelBusy()) return;
    if (!await this.confirm.open({
      title: $localize`Rotate the personal webhook secret?`,
      message: $localize`Deliveries will immediately use the new secret. Update your receiver before sending another notification.`,
      confirmLabel: $localize`:Confirm button:Rotate secret`,
    })) return;
    this.personalChannelBusy.set("webhook");
    this.notificationSettingsError.set(null);
    try {
      const result = await this.api.post<{ secret: string }>("/notifications/channels/webhook/secret", {});
      this.generatedWebhookSecret.set(result.secret);
      this.notificationSettings.update((settings) => settings ? {
        ...settings,
        personalChannels: { ...settings.personalChannels, webhook: { ...settings.personalChannels.webhook, secretConfigured: true, configured: Boolean(settings.personalChannels.webhook.url) } },
      } : settings);
      this.toasts.success($localize`Webhook secret rotated.`);
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.personalChannelBusy.set(null);
    }
  }

  async copyGeneratedWebhookSecret(): Promise<void> {
    const secret = this.generatedWebhookSecret();
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      this.toasts.success($localize`Webhook secret copied.`);
    } catch {
      this.notificationSettingsError.set($localize`Could not copy the webhook secret. Copy it manually.`);
    }
  }

  async setNotificationMaster(channel: "email" | "push", checked: boolean): Promise<void> {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
    try {
      if (channel === "push") {
        this.pushOptInAttempted.set(true);
        if (checked) {
          this.setPendingPushOptIn(true);
          await this.browserPush.subscribe();
          if (!this.browserPush.subscribed()) {
            // Permission denied or dismissed: nothing was sent, so the chip goes quiet rather than "Saved".
            this.notificationSettings.set(current);
            this.notificationAutosave.reset();
            return;
          }
        } else {
          this.setPendingPushOptIn(false);
          await this.browserPush.unsubscribe();
        }
      }
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        [channel === "email" ? "emailEnabled" : "pushEnabled"]: checked,
      });
      this.notificationSettings.set(updated);
      if (channel === "push") this.setPendingPushOptIn(false);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  private async resumePendingPushOptIn(): Promise<void> {
    const settings = this.notificationSettings();
    if (!settings || settings.pushEnabled || !settings.push.enabled || !this.hasPendingPushOptIn()) return;
    if (this.browserPush.loading() || this.browserPush.busy()) return;
    if (this.browserPush.unsupportedReason() !== null || this.browserPush.permission() !== "granted") return;

    this.notificationSettingsSaving.set(true);
    this.notificationSettingsError.set(null);
    this.pushOptInAttempted.set(true);
    try {
      await this.browserPush.subscribe();
      if (!this.browserPush.subscribed()) return;
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", { pushEnabled: true });
      this.notificationSettings.set(updated);
      this.setPendingPushOptIn(false);
      this.toasts.success($localize`Push notifications enabled.`);
    } catch (err) {
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  private hasPendingPushOptIn(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEYS.PUSH_OPT_IN_PENDING) === "1";
    } catch {
      return false;
    }
  }

  private setPendingPushOptIn(pending: boolean): void {
    try {
      if (pending) localStorage.setItem(STORAGE_KEYS.PUSH_OPT_IN_PENDING, "1");
      else localStorage.removeItem(STORAGE_KEYS.PUSH_OPT_IN_PENDING);
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
  }

  /**
   * Opt-in that widens outbound delivery to cards and boards the user only watches. Saved on its
   * own rather than through the type matrix: watching is a notification reason, not one of the five
   * event types the matrix models, so it has no row there.
   */
  async setWatchedActivityOutbound(checked: boolean): Promise<void> {
    await this.patchNotificationFlag({ watchedActivityOutbound: checked });
  }

  /**
   * Onboarding and account-tip emails (the hosted lifecycle sweep). Separate from the type matrix:
   * these are product messages, not notifications about work. The emails' unsubscribe link clears
   * the same flag, so this checkbox is also how someone opts back in.
   */
  async setLifecycleEmail(checked: boolean): Promise<void> {
    await this.patchNotificationFlag({ lifecycleEmail: checked });
  }

  private async patchNotificationFlag(body: { watchedActivityOutbound?: boolean; lifecycleEmail?: boolean }): Promise<void> {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
    try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", body);
      this.notificationSettings.set(updated);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  async setNotificationType(type: NotificationSettingType, channel: "email" | "push" | PersonalNotificationChannel, checked: boolean): Promise<void> {
    const current = this.notificationSettings();
    if (!current || this.notificationSettingsSaving()) return;
    this.notificationSettingsSaving.set(true);
    this.notificationAutosave.markSaving();
    this.notificationSettingsError.set(null);
    try {
      const updated = await this.api.patch<NotificationSettingsResponse>("/notifications/settings", {
        types: { [type]: { [channel]: checked } },
      });
      this.notificationSettings.set(updated);
      this.notificationAutosave.markSaved();
    } catch (err) {
      this.notificationSettings.set(current);
      this.notificationAutosave.markError();
      this.notificationSettingsError.set(extractAccountSettingsError(err));
    } finally {
      this.notificationSettingsSaving.set(false);
    }
  }

  setNotificationSound(value: string): void {
    this.mentionSound.setSound(value);
    this.notificationAutosave.markSaved();
    this.notificationSettingsError.set(null);
  }

  setAgentNotificationSound(value: string): void {
    this.mentionSound.setAgentSound(value);
    this.notificationAutosave.markSaved();
    this.notificationSettingsError.set(null);
  }
}
