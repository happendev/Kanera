import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import type { OnDestroy } from "@angular/core";
import { Injectable, computed, inject, signal } from "@angular/core";
import { AUTOMATION_ACTION_LIMIT, AUTOMATION_LIMIT } from "@kanera/shared/automation-limits";
import { CARD_DUE_DATE_SLOTS } from "@kanera/shared/due-date-slots";
import type {
  AutomationActionBody,
  AutomationTriggerCustomFieldValueDto,
  AutomationTriggerTypeDto,
  CustomFieldTypeName,
  DueDateSlot,
} from "@kanera/shared/dto";
import type { WireAutomation, WireCustomField } from "@kanera/shared/events";
import type { AutomationInProgressThresholdSource, AutomationInProgressThresholdUnit } from "@kanera/shared/schema";
import { automationTriggerBlockedBy, type WorkspaceFeatures } from "@kanera/shared/workspace-features";
import { ApiClient } from "../../../core/api/api.client";
import { AuthService } from "../../../core/auth/auth.service";
import { icu } from "../../../core/i18n/icu";
import { formatRelativeTime } from "../../../shared/date-format";
import { byPosition } from "../../../shared/position-sort";
import { moveAnchorBody, reorderByIndex } from "../../../shared/reorder";
import { ToastService } from "../../../shared/toast.service";
import type { UpgradePromptReason } from "../../../shared/upgrade-prompt.service";
import type { CardLabelPresentation } from "../../board/card-labels.component";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { automationTimestamp } from "../workspace-settings.types";
import {
  automationActionBody,
  automationDueDatePresetOffsets,
  automationDueDatePresets,
  automationTextDateFormats,
  defaultPopulateValueForField,
  normalizeAutomation,
  type AutomationDueDatePreset,
  type PopulateCustomFieldValue,
  type PopulateDateSource,
  type PopulateTextSource,
} from "./automation-normalize.util";
import {
  automationActionIcon,
  automationActionIconClass,
  automationActionLabelChips,
  automationActionLabelColor,
  automationActionLabelIds,
  automationActionSummary,
  automationActionSummarySegments,
  automationActionTargetLabel,
  automationActionTargetValue,
  automationActionTemplateIds,
  automationActionTypeValue,
  automationActionTypes,
  automationActionUserIds,
  automationCommentTemplateVariables,
  automationCompletionValue,
  automationCustomFieldName,
  automationDueOffsetValue,
  automationDueSlotLabel,
  automationDueSlotValue,
  automationLabelName,
  automationMemberName,
  automationMovePlacementValue,
  automationPopulateTextDateFormatLabel,
  automationPopulateTextSource,
  automationPopulateTextValue,
  automationPopulateValueLabel,
  automationSetCustomField,
  automationSetCustomFieldTypes,
  automationTemplateName,
  automationTriggerLabelId,
  automationTriggerLabelMissing,
  automationTriggerLabelName,
  automationTriggerTargetLabel,
  automationTriggerUserIds,
  isAutomationActionComplete,
  isAutomationLabelAction,
  type AutomationLookups,
  type AutomationSummarySegment,
  type PopulateTextDateFormat,
} from "./automation-presentation.util";
import {
  automationRecipeCatalogue,
  automationRecipeGroupLabels,
  automationRecipeGroups,
  type AutomationRecipe,
  type AutomationRecipeContext,
  type AutomationRecipeOption,
} from "./automation-recipes.util";

type AutomationActionTypeName = (typeof automationActionTypes)[number];
type AutomationTriggerTypeName = AutomationTriggerTypeDto;

// A save is queued per automation while the admin is still typing into a value field. Without this,
// every keystroke sent a full PUT that deletes and re-inserts every action row, wrote an activity
// entry, and re-broadcast the rule to every workspace admin.
const AUTOMATION_ACTION_SAVE_DEBOUNCE_MS = 500;

@Injectable()
export class AutomationsSettingsService implements OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly workspaceId = this.ctx.workspaceId;
  readonly isStandalone = this.ctx.isStandalone;
  readonly entityKind = this.ctx.entityKind;
  readonly lists = this.ctx.lists;
  readonly fields = this.ctx.fields;
  readonly templates = this.ctx.templates;
  readonly automations = this.ctx.automations;
  readonly labels = this.ctx.labels;
  readonly members = this.ctx.members;
  readonly webhooks = this.ctx.webhooks;
  readonly effectiveFeatures = this.ctx.effectiveFeatures;
  readonly progressSettingsEnabled = this.ctx.progressSettingsEnabled;
  readonly inProgressAlertDaysDraft = this.ctx.inProgressAlertDaysDraft;
  readonly planUpgradeHint = this.ctx.planUpgradeHint;
  readonly automationExecutionsRemaining = this.ctx.automationExecutionsRemaining;

  readonly expandedAutomationIds = signal<ReadonlySet<string>>(new Set());
  readonly automationActionDrafts = signal<Record<string, AutomationActionBody[]>>({});
  readonly customAutomationDueDateDrafts = signal<ReadonlySet<string>>(new Set());
  readonly creatingAutomation = signal(false);

  private readonly pendingAutomationSaves = new Map<string, number>();
  private readonly automationDraftRevisions = new Map<string, { revision: number; savedRevision: number }>();
  private readonly automationActionSaveQueues = new Map<string, Promise<void>>();

  private readonly automationLookups = computed<AutomationLookups>(() => ({
    lists: this.lists(),
    labels: this.labels(),
    members: this.members(),
    templates: this.templates(),
    fields: this.fields(),
    webhooks: this.webhooks(),
  }));

  readonly automationActionTypes = automationActionTypes;
  readonly automationCommentTemplateVariables = automationCommentTemplateVariables;
  readonly automationActionLimit = AUTOMATION_ACTION_LIMIT;
  readonly automationLimit = AUTOMATION_LIMIT;
  readonly automationLimitHint = computed(() =>
    this.isStandalone()
      ? $localize`Boards can have up to ${AUTOMATION_LIMIT}:limit: automations. Contact support if you need more.`
      : $localize`Workspaces can have up to ${AUTOMATION_LIMIT}:limit: automations. Contact support if you need more.`,
  );
  readonly automationLimitReached = computed(() => this.automations().length >= AUTOMATION_LIMIT);
  readonly automationTextDateFormats = automationTextDateFormats;
  readonly automationDueDatePresets = automationDueDatePresets;
  readonly automationSetCustomFields = computed(() =>
    this.fields().filter((field) => (automationSetCustomFieldTypes as readonly CustomFieldTypeName[]).includes(field.type)),
  );
  readonly automationTriggerCustomFields = computed(() =>
    this.fields().filter((field) => {
      if (field.type === "select") return field.options.length > 0;
      if (field.type === "user") return this.automationMembers().length > 0;
      return true;
    }),
  );
  readonly automationNumberFields = computed(() => this.fields().filter((field) => field.type === "number"));
  readonly enabledAutomationCount = computed(() => this.automations().filter((automation) => automation.enabled).length);
  readonly automationRecipeGroups = automationRecipeGroups;
  readonly automationRecipeGroupLabels = automationRecipeGroupLabels;

  readonly automationRecipes = computed<AutomationRecipeOption[]>(() => {
    const ctx = this.automationRecipeContext();
    const options = this.offeredAutomationRecipes(ctx.features).map((recipe) => {
      const resolved = recipe.resolve(ctx);
      return {
        id: recipe.id,
        group: recipe.group,
        icon: recipe.icon,
        title: recipe.title,
        detail: resolved?.detail ?? recipe.detail,
        available: resolved !== null,
        requirement: typeof recipe.requirement === "string" ? recipe.requirement : recipe.requirement(ctx.features),
      } satisfies AutomationRecipeOption;
    });
    return automationRecipeGroups.flatMap((group) => {
      const inGroup = options.filter((option) => option.group === group);
      return [...inGroup.filter((option) => option.available), ...inGroup.filter((option) => !option.available)];
    });
  });

  readonly availableAutomationRecipeCount = computed(() => this.automationRecipes().filter((recipe) => recipe.available).length);
  readonly automationMembers = this.ctx.automationMembers;
  readonly dueDateSlots: readonly DueDateSlot[] = CARD_DUE_DATE_SLOTS;

  readonly enabledAutomationLimitReached = computed(() => {
    const max = this.auth.maxEnabledAutomations();
    return max !== null && this.automations().filter((a) => a.enabled).length >= max;
  });
  readonly enabledAutomationLimitHint = computed(() => {
    const max = this.auth.maxEnabledAutomations();
    return max === null ? null : icu($localize`:Plan limit hint:{max, plural, one {Your plan allows # enabled automation at a time.} other {Your plan allows # enabled automations at a time.}}`, { max });
  });
  readonly enabledAutomationAllowance = this.auth.maxEnabledAutomations;
  readonly automationExecutionLimitHint = computed(() => {
    const max = this.auth.maxAutomationExecutionsPerMonth();
    return max === null ? null : icu($localize`:Plan limit hint:{max, plural, one {Your plan includes # automation execution per month.} other {Your plan includes # automation executions per month.}}`, { max });
  });
  readonly automationExecutionAllowance = this.auth.maxAutomationExecutionsPerMonth;
  readonly automationExecutionAllowanceExhausted = computed(() => this.automationExecutionsRemaining() === 0);

  private readonly unregisterBeforeReset: () => void;
  private readonly unregisterAutomationUpdated: () => void;

  private readonly flushBeforeReset = () => {
    this.flushAllAutomationActionSaves();
    this.expandedAutomationIds.set(new Set());
    this.automationActionDrafts.set({});
    this.automationDraftRevisions.clear();
  };

  constructor() {
    this.unregisterBeforeReset = this.ctx.registerBeforeResetFlusher(this.flushBeforeReset);
    this.unregisterAutomationUpdated = this.ctx.registerAutomationUpdatedHandler((automation) => this.replaceAutomation(automation));
  }

  ngOnDestroy(): void {
    this.flushAllAutomationActionSaves();
    this.unregisterBeforeReset();
    this.unregisterAutomationUpdated();
  }

  openUpgradePrompt(reason: UpgradePromptReason): Promise<void> {
    return this.ctx.openUpgradePrompt(reason);
  }

  private automationRecipeContext(): AutomationRecipeContext {
    return {
      lists: this.lists(),
      labels: this.labels(),
      templates: this.templates(),
      fields: this.fields(),
      features: this.effectiveFeatures(),
    };
  }

  private offeredAutomationRecipes(features: WorkspaceFeatures): readonly AutomationRecipe[] {
    return automationRecipeCatalogue.filter((recipe) => !automationTriggerBlockedBy(recipe.triggerType, features));
  }

  private sortAutomations(automations: WireAutomation[]): WireAutomation[] {
    return [...automations].sort(byPosition);
  }

  private replaceAutomation(automation: WireAutomation, preserveDraft = false) {
    const normalized = this.normalizeAutomation(automation);
    const current = this.automations().find((item) => item.id === normalized.id);
    // The durable echo can arrive after a newer HTTP response. Never let that older snapshot
    // revert either the rule metadata or an already acknowledged action draft.
    if (current && automationTimestamp(normalized.updatedAt) < automationTimestamp(current.updatedAt)) return;
    this.automations.update((items) => items.map((item) => (item.id === normalized.id ? normalized : item)));
    const draft = this.automationDraftRevisions.get(normalized.id);
    const hasLocalChanges = draft && draft.revision > draft.savedRevision;
    if (!preserveDraft && !hasLocalChanges && !this.hasIncompleteAutomationDraft(normalized.id) && this.automationActionDrafts()[normalized.id]) {
      this.automationActionDrafts.update((drafts) => ({ ...drafts, [normalized.id]: this.automationActionBodies(normalized) }));
    }
  }

  private defaultAutomationAction(): AutomationActionBody {
    return { type: "set_completion", config: { completed: true } };
  }

  private defaultActionForType(type: AutomationActionTypeName): AutomationActionBody {
    if (type === "add_labels" || type === "remove_labels") return { type, config: { labelIds: [] } };
    if (type === "add_assignees" || type === "remove_assignees") return { type, config: { userIds: [] } };
    if (type === "apply_checklists") return { type, config: { templateIds: [] } };
    if (type === "set_due_date") return { type, config: { offsetDays: 0, slot: "anyTime" } };
    if (type === "clear_due_date") return { type, config: {} };
    if (type === "move_to_list") return { type, config: { listId: this.lists()[0]?.id ?? "", placement: "bottom" } };
    if (type === "move_to_top" || type === "move_to_bottom") return { type, config: {} };
    if (type === "populate_custom_field") {
      const field = this.automationSetCustomFields()[0] ?? null;
      return { type, config: { fieldId: field?.id ?? "", onlyIfEmpty: true, value: this.defaultPopulateValueForField(field) } };
    }
    if (type === "post_comment") return { type, config: { template: "" } };
    if (type === "call_webhook") return { type, config: { endpointId: this.webhooks()[0]?.id ?? "" } };
    return { type: "set_completion", config: { completed: true } };
  }

  private defaultPopulateValueForField(field: WireCustomField | null): PopulateCustomFieldValue {
    return defaultPopulateValueForField(field, this.automationMembers()[0]?.userId);
  }

  isAutomationExpanded(id: string): boolean {
    return this.expandedAutomationIds().has(id);
  }

  toggleAutomationExpanded(id: string) {
    this.expandedAutomationIds.update((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    this.ensureAutomationDraft(id);
  }

  automationDraftActions(id: string): AutomationActionBody[] {
    const automation = this.automations().find((item) => item.id === id);
    return this.automationActionDrafts()[id] ?? (automation ? this.automationActionBodies(automation) : []);
  }

  canAddAutomationAction(id: string): boolean {
    return this.automationDraftActions(id).length < AUTOMATION_ACTION_LIMIT;
  }

  automationTriggerTypeValue(automation: WireAutomation): AutomationTriggerTypeName {
    return automation.triggerType === "card_leaves_list" || automation.triggerType === "due_date_arrives" || automation.triggerType === "due_date_approaching" || automation.triggerType === "start_date_arrives" || automation.triggerType === "card_becomes_inactive" || automation.triggerType === "card_in_progress_too_long" || automation.triggerType === "all_checklist_items_complete" || automation.triggerType === "card_assigned_to_user" || automation.triggerType === "card_marked_complete" || automation.triggerType === "card_unblocked" || automation.triggerType === "card_blocked" || automation.triggerType === "scheduling_conflict_appears" || automation.triggerType === "critical_path_slips" || automation.triggerType === "card_label_set" || automation.triggerType === "custom_field_value_changed" ? automation.triggerType : "card_enters_list";
  }

  automationTriggerListValue(automation: WireAutomation): string {
    return automation.triggerListId ?? "";
  }

  automationTriggerUserIds(automation: WireAutomation): string[] { return automationTriggerUserIds(automation); }

  automationTriggerLabelId(automation: WireAutomation): string { return automationTriggerLabelId(automation); }

  automationTriggerLabelMissing(automation: WireAutomation): boolean { return automationTriggerLabelMissing(automation, this.automationLookups()); }

  automationTriggerDaysBefore(automation: WireAutomation): number { return automation.triggerDaysBefore ?? 3; }

  automationThresholdSource(automation: WireAutomation): AutomationInProgressThresholdSource { return automation.triggerThresholdSource ?? "workspace"; }

  automationThresholdUnit(automation: WireAutomation): AutomationInProgressThresholdUnit { return automation.triggerThresholdUnit ?? "days"; }

  automationThresholdFieldMissing(automation: WireAutomation): boolean {
    return Boolean(automation.triggerCustomFieldId) && !this.automationNumberFields().some((field) => field.id === automation.triggerCustomFieldId);
  }

  async updateAutomationThresholdSource(id: string, source: AutomationInProgressThresholdSource) {
    const current = this.automations().find((automation) => automation.id === id);
    if (!current) return;
    let body: Record<string, unknown> = { triggerThresholdSource: source };
    if (source === "fixed") {
      // Start from the workspace alert so switching over keeps the rule's meaning until edited.
      body = { ...body, triggerThresholdAmount: current.triggerThresholdAmount ?? Math.max(1, this.inProgressAlertDaysDraft() || 3), triggerThresholdUnit: current.triggerThresholdUnit ?? "days" };
    } else if (source === "custom_field") {
      const field = this.automationNumberFields().find((item) => item.id === current.triggerCustomFieldId) ?? this.automationNumberFields()[0];
      if (!field) return;
      body = { ...body, triggerCustomFieldId: field.id, triggerThresholdUnit: current.triggerThresholdUnit ?? "days" };
    }
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, body);
    this.replaceAutomation(updated);
  }

  async updateAutomationThresholdAmount(id: string, value: number) {
    if (!Number.isFinite(value)) return;
    const triggerThresholdAmount = Math.min(87600, Math.max(1, Math.trunc(value)));
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerThresholdAmount });
    this.replaceAutomation(updated);
  }

  async updateAutomationThresholdUnit(id: string, triggerThresholdUnit: AutomationInProgressThresholdUnit) {
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerThresholdUnit });
    this.replaceAutomation(updated);
  }

  async updateAutomationThresholdField(id: string, triggerCustomFieldId: string) {
    if (!this.automationNumberFields().some((field) => field.id === triggerCustomFieldId)) return;
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerCustomFieldId });
    this.replaceAutomation(updated);
  }

  async toggleAutomationIncludeExisting(id: string) {
    const current = this.automations().find((automation) => automation.id === id);
    if (!current) return;
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerIncludeExisting: !current.triggerIncludeExisting });
    this.replaceAutomation(updated);
  }

  automationTriggerCustomField(automation: WireAutomation): WireCustomField | null {
    return this.fields().find((field) => field.id === automation.triggerCustomFieldId) ?? null;
  }

  automationTriggerCustomFieldValue(automation: WireAutomation): AutomationTriggerCustomFieldValueDto | null {
    return automation.triggerCustomFieldValue ?? null;
  }

  automationTriggerCustomFieldMissing(automation: WireAutomation): boolean {
    return Boolean(automation.triggerCustomFieldId) && !this.automationTriggerCustomField(automation);
  }

  automationTriggerCustomOptionMissing(automation: WireAutomation): boolean {
    const field = this.automationTriggerCustomField(automation);
    const value = automation.triggerCustomFieldValue;
    return Boolean(field?.type === "select" && value?.kind === "select" && !field.options.some((option) => option.id === value.optionId));
  }

  automationActionTypeValue(action: AutomationActionBody): string { return automationActionTypeValue(action); }

  automationActionTargetValue(action: AutomationActionBody): string { return automationActionTargetValue(action); }

  automationActionUserIds(action: AutomationActionBody): string[] { return automationActionUserIds(action); }

  automationActionLabelIds(action: AutomationActionBody): string[] { return automationActionLabelIds(action); }

  automationActionLabelChips(action: AutomationActionBody): CardLabelPresentation[] { return automationActionLabelChips(action, this.automationLookups()); }

  automationActionTemplateIds(action: AutomationActionBody): string[] { return automationActionTemplateIds(action); }

  automationMovePlacementValue(action: AutomationActionBody): "top" | "bottom" { return automationMovePlacementValue(action); }

  automationDueOffsetValue(action: AutomationActionBody): number { return automationDueOffsetValue(action); }

  automationDueDatePresetValue(action: AutomationActionBody, automationId?: string, index?: number): AutomationDueDatePreset {
    if (automationId !== undefined && index !== undefined && this.customAutomationDueDateDrafts().has(this.automationActionDraftKey(automationId, index))) return "custom";
    const offsetDays = this.automationDueOffsetValue(action);
    return automationDueDatePresetOffsets.has(offsetDays) ? `${offsetDays}` as AutomationDueDatePreset : "custom";
  }

  isAutomationDueDateCustom(action: AutomationActionBody, automationId?: string, index?: number): boolean {
    return this.automationDueDatePresetValue(action, automationId, index) === "custom";
  }

  automationDueSlotValue(action: AutomationActionBody): DueDateSlot { return automationDueSlotValue(action); }

  automationDueSlotLabel(slot: DueDateSlot): string { return automationDueSlotLabel(slot); }

  automationCompletionValue(action: AutomationActionBody): string { return automationCompletionValue(action); }

  automationSetCustomField(action: AutomationActionBody): WireCustomField | null { return automationSetCustomField(action, this.automationLookups()); }

  automationPopulateTextSource(action: AutomationActionBody): PopulateTextSource { return automationPopulateTextSource(action); }

  automationPopulateTextValue(action: AutomationActionBody): string { return automationPopulateTextValue(action); }

  automationPopulateNumberValue(action: AutomationActionBody): string {
    return action.type === "populate_custom_field" && action.config.value.kind === "number" ? String(action.config.value.number) : "";
  }

  automationPopulateTextDateFormat(action: AutomationActionBody): PopulateTextDateFormat {
    return action.type === "populate_custom_field" && action.config.value.kind === "text_current_date" ? action.config.value.format : "date";
  }

  automationPopulateDateSource(action: AutomationActionBody): PopulateDateSource {
    return action.type === "populate_custom_field" && action.config.value.kind === "date" ? action.config.value.source : "current";
  }

  automationPopulateDateValue(action: AutomationActionBody): string {
    return action.type === "populate_custom_field" && action.config.value.kind === "date" && action.config.value.source === "fixed" ? action.config.value.date : "";
  }

  automationPopulateCheckboxValue(action: AutomationActionBody): string {
    return action.type === "populate_custom_field" && action.config.value.kind === "checkbox" && !action.config.value.checked ? "false" : "true";
  }

  automationPopulateOptionIds(action: AutomationActionBody): string[] {
    return action.type === "populate_custom_field" && action.config.value.kind === "select" ? action.config.value.optionIds : [];
  }

  automationPopulateUserIds(action: AutomationActionBody): string[] {
    return action.type === "populate_custom_field" && action.config.value.kind === "user" ? action.config.value.userIds : [];
  }

  automationPopulatePolicyValue(action: AutomationActionBody): string {
    return action.type === "populate_custom_field" && !action.config.onlyIfEmpty ? "overwrite" : "empty";
  }

  // "value" = set a literal/computed value; "field" = copy from another field of the same type.
  automationPopulateMode(action: AutomationActionBody): "value" | "field" {
    return action.type === "populate_custom_field" && action.config.value.kind === "field" ? "field" : "value";
  }

  automationPopulateSourceFieldId(action: AutomationActionBody): string {
    return action.type === "populate_custom_field" && action.config.value.kind === "field" ? action.config.value.sourceFieldId : "";
  }

  // Fields eligible as a copy source: same type as the target, excluding the target itself.
  // Options are field-scoped, so a select source is matched to the target by option label at apply time.
  automationPopulateSourceFields(action: AutomationActionBody): WireCustomField[] {
    const target = this.automationSetCustomField(action);
    if (!target) return [];
    return this.automationSetCustomFields().filter((field) => field.type === target.type && field.id !== target.id);
  }

  /**
   * The rule's title, and now the only place the trigger is stated — the collapsed summary beneath
   * it lists actions only. It uses the same target label as `automationTriggerTargetLabel`, and for
   * `card_enters_list` it folds in the create/move scope, which is why the sentence says more than
   * the trigger type alone.
   */
  automationTriggerLabel(automation: WireAutomation): string {
    const target = this.automationTriggerTargetLabel(automation);
    if (target === null) return this.automationTriggerEventLabel(automation);
    // One message per trigger so a translator can place the target anywhere in the sentence.
    switch (automation.triggerType) {
      case "card_leaves_list": return $localize`:Automation title; a list name follows:Card leaves ${target}:list:`;
      case "due_date_approaching": {
        const days = automation.triggerDaysBefore ?? 1;
        return icu($localize`:Automation title:{days, plural, one {Due date approaches # day before} other {Due date approaches # days before}}`, { days });
      }
      case "card_assigned_to_user": return $localize`:Automation title; member names follow:Card assigned to ${target}:members:`;
      case "card_label_set": return $localize`:Automation title; a label name follows:Label set to ${target}:label:`;
      case "custom_field_value_changed": return $localize`:Automation title; "field = value" follows:Custom field changes to ${target}:condition:`;
      case "card_in_progress_too_long": return $localize`:Automation title - the limit follows, e.g. over 3 days or over Estimate:Card in progress ${target}:limit:`;
      default: break;
    }
    if (automation.applyOnCreate && automation.applyOnMove) return $localize`:Automation title; a list name follows:Card created or moved into ${target}:list:`;
    if (automation.applyOnCreate) return $localize`:Automation title; a list name follows:Card created in ${target}:list:`;
    if (automation.applyOnMove) return $localize`:Automation title; a list name follows:Card moved into ${target}:list:`;
    return $localize`:Automation title; a list name follows:Card enters ${target}:list:`;
  }

  automationTriggerEventLabel(automation: WireAutomation): string {
    if (automation.triggerType === "card_leaves_list") return $localize`:Automation trigger, followed by a list name:Card leaves`;
    if (automation.triggerType === "due_date_arrives") return $localize`:Automation trigger:Due date arrives`;
    if (automation.triggerType === "due_date_approaching") return $localize`:Automation trigger:Due date approaches`;
    if (automation.triggerType === "start_date_arrives") return $localize`:Automation trigger:Start date arrives`;
    if (automation.triggerType === "card_becomes_inactive") return $localize`:Automation trigger:Card becomes inactive`;
    if (automation.triggerType === "card_in_progress_too_long") return $localize`:Automation trigger:Card in progress too long`;
    if (automation.triggerType === "all_checklist_items_complete") return $localize`:Automation trigger:All checklist items complete`;
    if (automation.triggerType === "card_assigned_to_user") return $localize`:Automation trigger, followed by member names:Card assigned to`;
    if (automation.triggerType === "card_marked_complete") return $localize`:Automation trigger:Card marked complete`;
    if (automation.triggerType === "card_blocked") return $localize`:Automation trigger - the card gains its first open blocker:Card blocked`;
    if (automation.triggerType === "card_unblocked") return $localize`:Automation trigger - the card no longer waits on any open card:Card unblocked`;
    if (automation.triggerType === "scheduling_conflict_appears") return $localize`:Automation trigger - an open blocker is now planned to finish on or after this card's planned start:Scheduling conflict appears`;
    if (automation.triggerType === "critical_path_slips") return $localize`:Automation trigger - a card on the board's critical path was rescheduled later:Critical path slips`;
    if (automation.triggerType === "card_label_set") return $localize`:Automation trigger, followed by a label name:Label set to`;
    if (automation.triggerType === "custom_field_value_changed") return $localize`:Automation trigger, followed by field = value:Custom field changes to`;
    if (automation.applyOnCreate && automation.applyOnMove) return $localize`:Automation trigger, followed by a list name:Card created or moved into`;
    if (automation.applyOnCreate) return $localize`:Automation trigger, followed by a list name:Card created in`;
    if (automation.applyOnMove) return $localize`:Automation trigger, followed by a list name:Card moved into`;
    // Neither scope. Stay neutral in the sentence rather than mangling it — automationHasNoEntryType()
    // raises this as a warning in the card meta, where health signals live.
    return $localize`:Automation trigger, followed by a list name:Card enters`;
  }

  /**
   * A list-entry rule with neither entry type can never fire, however healthy it otherwise looks.
   * Not reachable from the editor — the last remaining scope locks on — but the public API accepts
   * it, so the collapsed card has to be able to say so.
   */
  automationHasNoEntryType(automation: WireAutomation): boolean {
    return automation.triggerType === "card_enters_list" && !automation.applyOnCreate && !automation.applyOnMove;
  }

  automationTriggerTargetLabel(automation: WireAutomation): string | null { return automationTriggerTargetLabel(automation, this.automationLookups()); }

  automationActionSummarySegments(action: AutomationActionBody): AutomationSummarySegment[] { return automationActionSummarySegments(action, this.automationLookups()); }

  automationActionTargetLabel(action: AutomationActionBody): string | null { return automationActionTargetLabel(action, this.automationLookups()); }

  isAutomationLabelAction(action: AutomationActionBody): boolean { return isAutomationLabelAction(action); }

  automationActionLabelColor(action: AutomationActionBody): string | null { return automationActionLabelColor(action, this.automationLookups()); }

  automationActionSummary(action: AutomationActionBody): string { return automationActionSummary(action, this.automationLookups()); }

  automationActionIcon(action: AutomationActionBody): string { return automationActionIcon(action); }

  automationActionIconClass(action: AutomationActionBody): string { return automationActionIconClass(action); }

  automationSummaryActions(automation: WireAutomation): AutomationActionBody[] {
    return this.automationActionDrafts()[automation.id] ?? this.automationActionBodies(automation);
  }

  automationLabelName(id: string): string { return automationLabelName(id, this.automationLookups()); }

  automationTriggerLabelName(id: string): string { return automationTriggerLabelName(id, this.automationLookups()); }

  automationMemberName(id: string): string { return automationMemberName(id, this.automationLookups()); }

  automationTemplateName(id: string): string { return automationTemplateName(id, this.automationLookups()); }

  automationCustomFieldName(id: string): string { return automationCustomFieldName(id, this.automationLookups()); }

  automationPopulateTextDateFormatLabel(format: PopulateTextDateFormat): string { return automationPopulateTextDateFormatLabel(format); }

  automationPopulateValueLabel(action: AutomationActionBody): string { return automationPopulateValueLabel(action, this.automationLookups()); }

  private isAutomationActionComplete(action: AutomationActionBody): boolean { return isAutomationActionComplete(action, this.automationLookups()); }

  private hasIncompleteAutomationDraft(id: string): boolean {
    return this.automationActionDrafts()[id]?.some((action) => !this.isAutomationActionComplete(action)) ?? false;
  }

  private ensureAutomationDraft(id: string) {
    if (this.automationActionDrafts()[id]) return;
    const automation = this.automations().find((item) => item.id === id);
    if (!automation) return;
    this.automationActionDrafts.update((drafts) => ({
      ...drafts,
      [id]: this.automationActionBodies(automation),
    }));
  }

  private automationActionBodies(automation: WireAutomation): AutomationActionBody[] {
    const fields = this.fields();
    const defaultUserId = this.automationMembers()[0]?.userId;
    return automation.actions.map((action) => automationActionBody(action, fields, defaultUserId));
  }

  private normalizeAutomation(automation: WireAutomation): WireAutomation {
    return normalizeAutomation(automation, this.fields(), this.automationMembers()[0]?.userId);
  }

  private setAutomationDraftAction(id: string, index: number, action: AutomationActionBody) {
    const actions = [...this.automationDraftActions(id)];
    actions[index] = action;
    this.setAutomationDraftActions(id, actions);
  }

  private setAutomationDraftActions(id: string, actions: AutomationActionBody[]) {
    // A valid draft is still unsaved work. Protect it from our own socket echo until the
    // corresponding revision is acknowledged, including edits made during another save.
    const draft = this.automationDraftRevisions.get(id) ?? { revision: 0, savedRevision: 0 };
    draft.revision++;
    this.automationDraftRevisions.set(id, draft);
    this.automationActionDrafts.update((drafts) => ({ ...drafts, [id]: actions }));
  }

  private automationActionDraftKey(id: string, index: number): string {
    return `${id}:${index}`;
  }

  async addAutomation(e?: Event) {
    e?.preventDefault();
    const listId = this.lists()[0]?.id ?? null;
    if (!listId) return;
    await this.createAutomation({
      triggerType: "card_enters_list",
      triggerListId: listId,
      applyOnCreate: true,
      applyOnMove: true,
      actions: [this.defaultAutomationAction()],
    });
  }

  /**
   * Create one of the example automations, resolved against live workspace data at click time.
   *
   * Re-resolving here rather than trusting the row the admin clicked keeps the created rule honest:
   * a list or label deleted in another tab since the menu opened would otherwise be POSTed as a
   * dangling id and rejected by the API.
   */
  async applyAutomationRecipe(id: string) {
    if (!this.canDuplicateAutomation()) return;
    const ctx = this.automationRecipeContext();
    const recipe = this.offeredAutomationRecipes(ctx.features).find((candidate) => candidate.id === id);
    const resolved = recipe?.resolve(ctx);
    if (!recipe || !resolved) return;
    await this.createAutomation({ triggerType: recipe.triggerType, ...resolved.body });
  }

  /** Copy an existing rule, including its actions. Lands disabled so it cannot fire before review. */
  async duplicateAutomation(id: string) {
    const source = this.automations().find((item) => item.id === id);
    if (!source) return;
    // Duplicate the draft rather than the server copy so in-progress edits carry over, minus any
    // action row that is still incomplete and would be rejected by the create DTO.
    const actions = this.automationDraftActions(id).filter((action) => this.isAutomationActionComplete(action));
    await this.createAutomation({
      triggerType: source.triggerType,
      triggerListId: source.triggerListId,
      triggerUserIds: source.triggerUserIds,
      triggerLabelId: source.triggerLabelId,
      triggerCustomFieldId: source.triggerCustomFieldId,
      triggerCustomFieldValue: source.triggerCustomFieldValue,
      triggerDaysBefore: source.triggerDaysBefore,
      triggerThresholdSource: source.triggerThresholdSource,
      triggerThresholdAmount: source.triggerThresholdAmount,
      triggerThresholdUnit: source.triggerThresholdUnit,
      triggerIncludeExisting: source.triggerIncludeExisting,
      applyOnCreate: source.applyOnCreate,
      applyOnMove: source.applyOnMove,
      actions,
    });
  }

  private async createAutomation(body: Record<string, unknown>) {
    if (!this.canDuplicateAutomation()) return;
    this.creatingAutomation.set(true);
    try {
      const automation = await this.api.post<WireAutomation>(`/workspaces/${this.workspaceId()}/automations`, body);
      const normalized = this.normalizeAutomation(automation);
      this.automations.update((items) => this.sortAutomations([...items.filter((item) => item.id !== normalized.id), normalized]));
      this.expandedAutomationIds.update((set) => new Set(set).add(normalized.id));
      this.ensureAutomationDraft(normalized.id);
    } finally {
      this.creatingAutomation.set(false);
    }
  }

  canAddAutomation(): boolean {
    // A new rule starts on card_enters_list, so it needs a list to point at. Duplicating an existing
    // rule does not — its trigger may not involve a list at all.
    return this.lists().length > 0 && this.canDuplicateAutomation();
  }

  canDuplicateAutomation(): boolean {
    return !this.automationLimitReached() && !this.creatingAutomation();
  }

  addAutomationHint(): string {
    if (this.lists().length === 0) {
      return this.isStandalone()
        ? $localize`Add a list to this board before creating an automation.`
        : $localize`Add a list to this workspace before creating an automation.`;
    }
    if (this.automationLimitReached()) return this.automationLimitHint();
    return $localize`:Tooltip on the New automation button:New automation`;
  }

  async toggleAutomationEnabled(automation: WireAutomation) {
    const current = this.automations().find((item) => item.id === automation.id) ?? automation;
    if (!this.canToggleAutomationEnabled(current)) return;
    const enabled = !current.enabled;
    this.replaceAutomation({ ...current, enabled });
    const updated = await this.api.patch<WireAutomation>(`/automations/${current.id}`, { enabled });
    this.replaceAutomation(updated);
  }

  canToggleAutomationEnabled(automation: WireAutomation): boolean {
    if (automation.enabled) return true; // turning off is always allowed
    // Enabling requires at least one action and, on a capped plan, headroom under the limit.
    return automation.actions.length > 0 && this.canEnableAutomation(automation.id);
  }

  private canEnableAutomation(automationId: string): boolean {
    const max = this.auth.maxEnabledAutomations();
    if (max === null) return true;
    return this.automations().filter((automation) => automation.enabled && automation.id !== automationId).length < max;
  }

  async updateAutomationTrigger(id: string, triggerType: AutomationTriggerTypeName) {
    const current = this.automations().find((automation) => automation.id === id);
    if (!current) return;
    const triggerListId = triggerType === "card_enters_list" || triggerType === "card_leaves_list" ? (current.triggerListId ?? this.lists()[0]?.id ?? null) : null;
    const triggerUserIds = triggerType === "card_assigned_to_user" ? (current.triggerUserIds?.length ? current.triggerUserIds : [this.automationMembers()[0]?.userId].filter((userId): userId is string => Boolean(userId))) : null;
    const triggerLabelId = triggerType === "card_label_set" ? (current.triggerLabelId ?? this.labels()[0]?.id ?? null) : null;
    const triggerDaysBefore = triggerType === "due_date_approaching" ? (current.triggerDaysBefore ?? 3) : null;
    const triggerCustomField = triggerType === "custom_field_value_changed"
      ? (this.automationTriggerCustomField(current) ?? this.automationTriggerCustomFields()[0] ?? null)
      : null;
    const triggerCustomFieldValue = triggerCustomField
      ? (current.triggerCustomFieldId === triggerCustomField.id && current.triggerCustomFieldValue?.kind === triggerCustomField.type
        ? current.triggerCustomFieldValue
        : this.defaultAutomationTriggerCustomFieldValue(triggerCustomField))
      : null;
    if (triggerType === "card_label_set" && !triggerLabelId) return;
    if (triggerType === "custom_field_value_changed" && (!triggerCustomField || !triggerCustomFieldValue)) return;
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, {
      triggerType,
      triggerListId,
      triggerUserIds,
      triggerLabelId,
      triggerCustomFieldId: triggerCustomField?.id ?? null,
      triggerCustomFieldValue,
      triggerDaysBefore,
    });
    this.replaceAutomation(updated);
  }

  private defaultAutomationTriggerCustomFieldValue(field: WireCustomField): AutomationTriggerCustomFieldValueDto | null {
    if (field.type === "text") return { kind: "text", text: "" };
    if (field.type === "number") return { kind: "number", number: 0 };
    if (field.type === "checkbox") return { kind: "checkbox", checked: true };
    if (field.type === "date") return { kind: "date", date: new Date().toISOString().slice(0, 10) };
    if (field.type === "url") return { kind: "url", url: "https://example.com" };
    if (field.type === "select") return field.options[0]?.id ? { kind: "select", optionId: field.options[0].id } : null;
    const userId = this.automationMembers()[0]?.userId;
    return userId ? { kind: "user", userId } : null;
  }

  async updateAutomationTriggerList(id: string, triggerListId: string) {
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerListId });
    this.replaceAutomation(updated);
  }

  async updateAutomationTriggerDaysBefore(id: string, value: number) {
    if (!Number.isFinite(value)) return;
    const triggerDaysBefore = Math.min(3650, Math.max(1, Math.trunc(value)));
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerDaysBefore });
    this.replaceAutomation(updated);
  }

  async updateAutomationTriggerCustomField(id: string, triggerCustomFieldId: string) {
    const field = this.automationTriggerCustomFields().find((item) => item.id === triggerCustomFieldId);
    if (!field) return;
    const triggerCustomFieldValue = this.defaultAutomationTriggerCustomFieldValue(field);
    if (!triggerCustomFieldValue) return;
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerCustomFieldId, triggerCustomFieldValue });
    this.replaceAutomation(updated);
  }

  async updateAutomationTriggerCustomFieldValue(id: string, triggerCustomFieldValue: AutomationTriggerCustomFieldValueDto) {
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerCustomFieldValue });
    this.replaceAutomation(updated);
  }

  async updateAutomationTriggerUsers(id: string, triggerUserIds: string[]) {
    if (triggerUserIds.length === 0) return;
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerUserIds });
    this.replaceAutomation(updated);
  }

  async updateAutomationTriggerLabel(id: string, triggerLabelId: string) {
    if (!triggerLabelId) return;
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { triggerLabelId });
    this.replaceAutomation(updated);
  }

  async toggleAutomationApply(id: string, field: "applyOnCreate" | "applyOnMove") {
    const current = this.automations().find((automation) => automation.id === id);
    if (!current) return;
    if (!this.canToggleAutomationApply(current, field)) return;
    const updated = await this.api.patch<WireAutomation>(`/automations/${id}`, { [field]: !current[field] });
    this.replaceAutomation(updated);
  }

  /**
   * A card_enters_list rule with both applyOnCreate and applyOnMove off can never match anything
   * (runListEntryAutomations filters on one column or the other), so it would sit there reading
   * "Enabled" while being structurally dead. Refuse to clear the last one.
   */
  canToggleAutomationApply(automation: WireAutomation, field: "applyOnCreate" | "applyOnMove"): boolean {
    if (!automation[field]) return true; // turning one on is always allowed
    return field === "applyOnCreate" ? automation.applyOnMove : automation.applyOnCreate;
  }

  /**
   * Null for the locked scope: the editor shows a persistent note under the group in that state, so
   * a hover tooltip repeating it would be redundant — and a tooltip is the wrong place for the one
   * explanation a touch user needs.
   */
  automationApplyToggleHint(automation: WireAutomation, field: "applyOnCreate" | "applyOnMove"): string | null {
    if (!this.canToggleAutomationApply(automation, field)) return null;
    if (field === "applyOnCreate") {
      return automation[field] ? $localize`Stop running for cards created in this list` : $localize`Also run for cards created in this list`;
    }
    return automation[field] ? $localize`Stop running for cards moved into this list` : $localize`Also run for cards moved into this list`;
  }

  addAutomationAction(id: string) {
    if (!this.canAddAutomationAction(id)) return;
    const actions = [...this.automationDraftActions(id), this.defaultAutomationAction()];
    this.setAutomationDraftActions(id, actions);
    void this.saveAutomationActions(id);
  }

  removeAutomationAction(id: string, index: number) {
    const actions = this.automationDraftActions(id).filter((_, itemIndex) => itemIndex !== index);
    this.setAutomationDraftActions(id, actions);
    void this.saveAutomationActions(id);
  }

  updateAutomationActionType(id: string, index: number, type: AutomationActionTypeName) {
    this.setAutomationDraftAction(id, index, this.defaultActionForType(type));
    void this.saveAutomationActions(id);
  }

  updateAutomationActionTarget(id: string, index: number, value: string) {
    const action = this.automationDraftActions(id)[index];
    if (!action) return;
    if (action.type === "add_labels" || action.type === "remove_labels") {
      this.setAutomationDraftAction(id, index, { type: action.type, config: { labelIds: value ? [value] : [] } });
    } else if (action.type === "add_assignees" || action.type === "remove_assignees") {
      this.setAutomationDraftAction(id, index, { type: action.type, config: { userIds: value ? [value] : [] } });
    } else if (action.type === "apply_checklists") {
      this.setAutomationDraftAction(id, index, { type: action.type, config: { templateIds: value ? [value] : [] } });
    } else if (action.type === "move_to_list") {
      this.setAutomationDraftAction(id, index, { type: action.type, config: { ...action.config, listId: value } });
    } else if (action.type === "populate_custom_field") {
      const field = this.fields().find((candidate) => candidate.id === value) ?? null;
      this.setAutomationDraftAction(id, index, { type: action.type, config: { ...action.config, fieldId: value, value: this.defaultPopulateValueForField(field) } });
    } else if (action.type === "call_webhook") {
      this.setAutomationDraftAction(id, index, { type: action.type, config: { endpointId: value } });
    }
    void this.saveAutomationActions(id);
  }

  /** Free text: coalesced like the other typed values so one sentence is one save. */
  updateAutomationCommentTemplate(id: string, index: number, template: string) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "post_comment") return;
    this.setAutomationDraftAction(id, index, { type: "post_comment", config: { template } });
    this.queueAutomationActionsSave(id);
  }

  automationCommentTemplateValue(action: AutomationActionBody): string {
    return action.type === "post_comment" ? action.config.template : "";
  }

  /**
   * add_labels/remove_labels carry a labelIds array, so the editor exposes a real multi-select rather
   * than a single dropdown that could only ever write the first element.
   */
  updateAutomationActionLabels(id: string, index: number, labelIds: string[]) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "add_labels" && action?.type !== "remove_labels") return;
    this.setAutomationDraftAction(id, index, { type: action.type, config: { labelIds } });
    void this.saveAutomationActions(id);
  }

  updateAutomationActionAssignees(id: string, index: number, userIds: string[]) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "add_assignees" && action?.type !== "remove_assignees") return;
    this.setAutomationDraftAction(id, index, { type: action.type, config: { userIds } });
    void this.saveAutomationActions(id);
  }

  updateAutomationActionTemplates(id: string, index: number, templateIds: string[]) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "apply_checklists") return;
    this.setAutomationDraftAction(id, index, { type: "apply_checklists", config: { templateIds } });
    void this.saveAutomationActions(id);
  }

  updateAutomationMovePlacement(id: string, index: number, placement: string) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "move_to_list") return;
    this.setAutomationDraftAction(id, index, {
      type: "move_to_list",
      config: { ...action.config, placement: placement === "top" ? "top" : "bottom" },
    });
    void this.saveAutomationActions(id);
  }

  // `defer` is set by the free-typing "Days from trigger" input; the preset dropdown routes through
  // here too and should commit at once.
  updateAutomationDueOffset(id: string, index: number, offsetDays: number, defer = false) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "set_due_date") return;
    this.setAutomationDraftAction(id, index, { type: "set_due_date", config: { ...action.config, offsetDays } });
    if (defer) this.queueAutomationActionsSave(id);
    else void this.saveAutomationActions(id);
  }

  updateAutomationDueDatePreset(id: string, index: number, preset: AutomationDueDatePreset) {
    const key = this.automationActionDraftKey(id, index);
    if (preset === "custom") {
      this.customAutomationDueDateDrafts.update((keys) => new Set(keys).add(key));
      return;
    }
    this.customAutomationDueDateDrafts.update((keys) => {
      const next = new Set(keys);
      next.delete(key);
      return next;
    });
    this.updateAutomationDueOffset(id, index, Number(preset));
  }

  updateAutomationDueSlot(id: string, index: number, slot: DueDateSlot) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "set_due_date") return;
    this.setAutomationDraftAction(id, index, { type: "set_due_date", config: { ...action.config, slot } });
    void this.saveAutomationActions(id);
  }

  updateAutomationCompletion(id: string, index: number, completed: boolean) {
    this.setAutomationDraftAction(id, index, { type: "set_completion", config: { completed } });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulatePolicy(id: string, index: number, policy: string) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: { ...action.config, onlyIfEmpty: policy !== "overwrite" },
    });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulateTextSource(id: string, index: number, source: PopulateTextSource) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: {
        ...action.config,
        value: source === "current_date"
          ? { kind: "text_current_date", format: "date" }
          : { kind: "text", text: action.config.value.kind === "text" ? action.config.value.text : "" },
      },
    });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulateTextDateFormat(id: string, index: number, format: PopulateTextDateFormat) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    const nextFormat = automationTextDateFormats.includes(format) ? format : "date";
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: { ...action.config, value: { kind: "text_current_date", format: nextFormat } },
    });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulateText(id: string, index: number, valueText: string) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: { ...action.config, value: { kind: "text", text: valueText } },
    });
    this.queueAutomationActionsSave(id);
  }

  updateAutomationPopulateNumber(id: string, index: number, raw: string) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    // Empty/invalid input falls back to 0 so the action stays complete and savable.
    const parsed = Number(raw);
    const number = raw.trim() !== "" && Number.isFinite(parsed) ? parsed : 0;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: { ...action.config, value: { kind: "number", number } },
    });
    this.queueAutomationActionsSave(id);
  }

  updateAutomationPopulateDateSource(id: string, index: number, source: PopulateDateSource) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: {
        ...action.config,
        value: source === "fixed"
          ? { kind: "date", source: "fixed", date: action.config.value.kind === "date" && action.config.value.source === "fixed" ? action.config.value.date : "" }
          : { kind: "date", source: "current" },
      },
    });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulateDate(id: string, index: number, date: string) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: { ...action.config, value: { kind: "date", source: "fixed", date } },
    });
    this.queueAutomationActionsSave(id);
  }

  updateAutomationPopulateCheckbox(id: string, index: number, checked: boolean) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: { ...action.config, value: { kind: "checkbox", checked } },
    });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulateMode(id: string, index: number, mode: "value" | "field") {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    // Switching to "Copy from field" pre-selects the first eligible same-type source (if any);
    // switching back restores the literal-value default for the target field's type.
    const nextValue: PopulateCustomFieldValue =
      mode === "field"
        ? { kind: "field", sourceFieldId: this.automationPopulateSourceFields(action)[0]?.id ?? "" }
        : this.defaultPopulateValueForField(this.automationSetCustomField(action));
    this.setAutomationDraftAction(id, index, { type: "populate_custom_field", config: { ...action.config, value: nextValue } });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulateSourceField(id: string, index: number, sourceFieldId: string) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: { ...action.config, value: { kind: "field", sourceFieldId } },
    });
    void this.saveAutomationActions(id);
  }

  updateAutomationPopulateIds(id: string, index: number, kind: "select" | "user", ids: string[]) {
    const action = this.automationDraftActions(id)[index];
    if (action?.type !== "populate_custom_field") return;
    const field = this.automationSetCustomField(action);
    const nextIds = field?.allowMultiple ? ids : ids.slice(0, 1);
    this.setAutomationDraftAction(id, index, {
      type: "populate_custom_field",
      config: {
        ...action.config,
        value: kind === "select" ? { kind, optionIds: nextIds } : { kind, userIds: nextIds },
      },
    });
    void this.saveAutomationActions(id);
  }

  async saveAutomationActions(id: string) {
    this.clearQueuedAutomationActionsSave(id);
    // Incomplete actions cannot be persisted (the DTO rejects an empty labelIds/userIds), so they stay
    // in the draft and are surfaced in the editor as unsaved rather than vanishing without a word.
    const actions = this.automationDraftActions(id).filter((action) => this.isAutomationActionComplete(action));
    const draft = this.automationDraftRevisions.get(id);
    const revision = draft?.revision ?? 0;
    const workspaceId = this.workspaceId();
    // Save captured snapshots in edit order, including a final flush during route teardown.
    // Parallel PUTs replace the whole action list and can otherwise persist an older edit last.
    const persist = async () => {
      try {
        const automation = await this.api.put<WireAutomation>(`/automations/${id}/actions`, { actions });
        if (draft) draft.savedRevision = revision;
        if (this.workspaceId() === workspaceId) {
          this.replaceAutomation(automation, this.automationDraftRevisions.get(id) === draft);
        }
      } catch {
        if (this.workspaceId() === workspaceId) {
          this.toasts.info($localize`Couldn't save automation actions. Your changes are still here; edit the rule to retry.`, "alert-triangle");
        }
      }
    };
    const previousSave = this.automationActionSaveQueues.get(id);
    const save = previousSave ? previousSave.then(persist) : persist();
    this.automationActionSaveQueues.set(id, save);
    await save;
    if (this.automationActionSaveQueues.get(id) === save) this.automationActionSaveQueues.delete(id);
  }

  /**
   * Coalesce saves for the free-text value editors (text, number, date). Called on every keystroke;
   * only the trailing edit reaches the API, so one word of typing is one write instead of one per key.
   */
  private queueAutomationActionsSave(id: string) {
    this.clearQueuedAutomationActionsSave(id);
    this.pendingAutomationSaves.set(
      id,
      window.setTimeout(() => {
        this.pendingAutomationSaves.delete(id);
        void this.saveAutomationActions(id);
      }, AUTOMATION_ACTION_SAVE_DEBOUNCE_MS),
    );
  }

  private clearQueuedAutomationActionsSave(id: string) {
    const timer = this.pendingAutomationSaves.get(id);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    this.pendingAutomationSaves.delete(id);
  }

  /** Blur commits immediately so leaving a field never depends on the debounce still being alive. */
  flushAutomationActionsSave(id: string) {
    if (!this.pendingAutomationSaves.has(id)) return;
    void this.saveAutomationActions(id);
  }

  private flushAllAutomationActionSaves() {
    for (const id of Array.from(this.pendingAutomationSaves.keys())) this.flushAutomationActionsSave(id);
  }

  /** True while an action row is configured but not yet valid enough to persist. */
  isAutomationActionIncomplete(action: AutomationActionBody): boolean {
    return !this.isAutomationActionComplete(action);
  }

  /** What the admin still has to pick before an action row can be saved. */
  automationActionIssue(action: AutomationActionBody): string | null {
    if (this.isAutomationActionComplete(action)) return null;
    if (action.type === "add_labels" || action.type === "remove_labels") return $localize`Pick at least one label to save this action.`;
    if (action.type === "add_assignees" || action.type === "remove_assignees") return $localize`Pick at least one member to save this action.`;
    if (action.type === "apply_checklists") return $localize`Pick at least one checklist template to save this action.`;
    if (action.type === "move_to_list") return $localize`Pick a destination list to save this action.`;
    if (action.type === "post_comment") return $localize`Write the comment to save this action.`;
    if (action.type === "call_webhook") {
      if (!action.config.endpointId) return $localize`Pick a webhook endpoint to save this action.`;
      return $localize`This webhook endpoint no longer exists. Pick another one.`;
    }
    if (action.type === "populate_custom_field") {
      if (!action.config.fieldId) return $localize`Pick a custom field to save this action.`;
      const field = this.automationSetCustomField(action);
      if (!field) return $localize`This custom field no longer exists. Pick another one.`;
      const value = action.config.value;
      if (value.kind === "field") return $localize`Pick a source field of the same type to save this action.`;
      if (value.kind === "text") return $localize`Enter the text to write to save this action.`;
      if (value.kind === "date" && value.source === "fixed") return $localize`Pick a date to save this action.`;
      if (value.kind === "select") return field.allowMultiple ? $localize`Pick at least one option to save this action.` : $localize`Pick exactly one option to save this action.`;
      if (value.kind === "user") return field.allowMultiple ? $localize`Pick at least one member to save this action.` : $localize`Pick exactly one member to save this action.`;
      return $localize`Finish configuring this action to save it.`;
    }
    return $localize`Finish configuring this action to save it.`;
  }

  /** Count of draft rows the server has not accepted, for the "n unsaved" marker in the rule head. */
  automationIncompleteActionCount(id: string): number {
    return this.automationDraftActions(id).filter((action) => !this.isAutomationActionComplete(action)).length;
  }

  // ── Run stats (from automation_run_stats, exposed on the automation payload) ──

  /**
   * A rule is flagged as failing only when its *most recent* run failed. `lastRunAt` is stamped on
   * every outcome and shares the same timestamp as the outcome-specific column written in the same
   * statement, so equality here means "the last thing this rule did was fail" — a rule that failed
   * once months ago and has worked since is not shown as broken.
   */
  automationLastRunFailed(automation: WireAutomation): boolean {
    const stats = automation.runStats;
    if (!stats?.lastFailedRunAt || !stats.lastRunAt) return false;
    return automationTimestamp(stats.lastFailedRunAt) === automationTimestamp(stats.lastRunAt);
  }

  automationFailureMessage(automation: WireAutomation): string | null {
    return this.automationLastRunFailed(automation) ? automation.runStats?.lastFailureMessage ?? null : null;
  }

  automationLastRunLabel(automation: WireAutomation): string {
    const stats = automation.runStats;
    if (!stats?.lastRunAt) return automation.enabled ? $localize`:Automation run status:Not run yet` : $localize`:Automation run status:Never run`;
    return $localize`:Automation run status; the time is relative, e.g. 5 minutes ago:Ran ${formatRelativeTime(stats.lastRunAt)}:when:`;
  }

  /**
   * Collapsed-head variant: a disabled rule that has never run is the normal state of a rule being
   * built, so it earns no line in the head. The expanded run-history footer still says so.
   */
  automationHeadRunLabel(automation: WireAutomation): string | null {
    if (!automation.runStats?.lastRunAt && !automation.enabled) return null;
    return this.automationLastRunLabel(automation);
  }

  /**
   * Only used to tell "has run" from "has never run". The individual outcome counters are lifetime
   * totals that only grow, so they are not surfaced: a working rule eventually reads "102,231
   * applied", which tells an admin nothing. Recency and the last failure do.
   */
  automationRunCount(automation: WireAutomation): number {
    return automation.runStats?.runCount ?? 0;
  }

  /**
   * Null when the most recent run was the effectful one. Both columns are stamped with the same
   * `now` in that case, so showing it would just repeat "Ran 20m ago" in different words. The
   * interesting case is a gap between the two: the rule still fires but has stopped changing
   * anything, which usually means the cards it matches already look the way it wants.
   */
  automationLastEffectiveLabel(automation: WireAutomation): string | null {
    const stats = automation.runStats;
    if (!stats?.lastEffectfulRunAt || !stats.lastRunAt) return null;
    if (automationTimestamp(stats.lastEffectfulRunAt) === automationTimestamp(stats.lastRunAt)) return null;
    return formatRelativeTime(stats.lastEffectfulRunAt);
  }

  async dropAutomationAction(event: CdkDragDrop<unknown>, id: string) {
    const move = reorderByIndex(this.automationDraftActions(id), event.previousIndex, event.currentIndex);
    if (!move) return;
    const actions = move.reordered;
    this.setAutomationDraftActions(id, actions);
    await this.saveAutomationActions(id);
  }

  async dropAutomation(event: CdkDragDrop<WireAutomation[]>) {
    const move = reorderByIndex(this.automations(), event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    this.automations.set(reordered);
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeAutomationId", "afterAutomationId");
    const result = await this.api.post<{ id: string; position: string }>(`/automations/${moved.id}/move`, body);
    this.automations.update((items) => this.sortAutomations(items.map((item) => (item.id === result.id ? { ...item, position: result.position } : item))));
  }

  async deleteAutomation(id: string) {
    const automation = this.automations().find((item) => item.id === id);
    if (!automation) return;
    this.ctx.deferDelete({
      message: $localize`:Undo toast:Automation deleted.`,
      icon: "trash",
      hide: () => this.automations.update((items) => items.filter((item) => item.id !== id)),
      restore: () => this.automations.update((items) => this.sortAutomations([...items, automation])),
      request: () => this.api.delete(`/automations/${id}`),
    });
  }
}
