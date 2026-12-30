import type { WireAutomation, WireAutomationRunStats, WireCard, WireCardChecklist, WireComment } from "@kanera/shared/events";
import { inProgressClockOf, SERVER_EVENTS, type InProgressClock } from "@kanera/shared/events";
import { ACTIVITY_ACTION, automationActions, automationDueDateRuns, automationInactiveRuns, automationStartDateRuns, automationInProgressRuns, automationRunStats, automationRuns, automations, boardMembers, boards, cardAssignees, cardCustomFieldValues, cardChecklistItems, cardChecklists, cardLabelAssignments, cardLabels, cards, comments, customFieldOptions, customFields, lists, users, webhookEndpoints, workspaceMembers, workspaces, type ActivityEvent, type Automation, type AutomationAction, type AutomationRunStats, type AutomationTriggerCustomFieldValue, type Card, type CardCustomFieldValue, type CustomField, type AutomationTriggerType } from "@kanera/shared/schema";
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { db, type Db, type Tx, type TxOnly } from "../db.js";
import { env } from "../env.js";
import { emitToBoard } from "../realtime/emit.js";
import { publishAsAutomation } from "../realtime/outbox.js";
import { workspaceFeatureEnabledSql } from "./workspace-features.js";
import { autoQueueCards } from "./auto-queue.js";
import { invalidateQueuesForCards } from "./card-priority-invalidation.js";
import { emitActivityFeedItem, recordActivity } from "./activity.js";
import { enqueueCardAssignedEmails } from "./assignee-email-notifications.js";
import { applyChecklistTemplates } from "./checklist-templates.js";
import { dateTimeFormatter, wallClockPartsOrUtc } from "./date-time-formatter.js";
import { addDays, clampStartToDue, isDueDateOverdue, localDateInTimezone } from "./due-date.js";
import { COMMENT_BODY_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import { WORKDAY_END_HOUR, WORKDAY_START_HOUR } from "@kanera/shared/time-in-progress";
import { createMailer } from "./mailer.js";
import { clearOverdueNotificationsForCards } from "./notifications.js";
import { createOverdueNotificationsForCards } from "./overdue-notifications.js";
import { claimAutomationExecution } from "./tier-limits.js";
import { between } from "./position.js";
import { emitCardRebalancedByBoard, rebalanceCards, type CardRebalancedPosition } from "./rebalance.js";
import { resolveSmtpConfig } from "./smtp-resolve.js";
import { startSweepScheduler } from "./sweep-scheduler.js";
import { absoluteCardUrl } from "./wire-card.js";
import { customFieldValueEquals, emptyValueColumns, type CustomFieldValueColumns } from "./custom-fields.js";
import { clearRemindersOnCompletedCards, emitClearedCardReminders, type ClearedCardReminder } from "./card-follow.js";
import { queueRecurrenceOnCompletion } from "./card-recurrence.js";
import { lockCardsForWrite } from "./card-write-lock.js";
import { blockedByCounts, captureUnblockedDependents, recordDependencyTransition, captureBlockedDependents, emitDependentsChanged, emitRelationNeighboursChanged, lockWorkspaceRelations } from "./card-relations.js";
import { notifyDependencyHandoffs, notifyScheduleConflicts, recordBlockersCleared, recordBlockersReopened, type DependencyHandoff, type ScheduleConflictNotice } from "./dependency-notifications.js";
import { executableAutomationAction, type ExecutableAutomationAction } from "./automation-action.js";
import { evaluateBoardSchedule, finishScheduleRecheck, pendingScheduleRechecks, recordScheduleBoundary, requestScheduleRecheckForCards, scheduleConflictAuthor, type ScheduleBoundary, type ScheduleRecheckRequest } from "./schedule-events.js";

interface AutomationEffectMetadata {
  // Automation activity remains system-authored, but user-triggered automation
  // effects still need to suppress notifications back to the initiating user.
  suppressNotificationUserId?: string | null;
}

export type AutomationEffect =
  | ({ type: "labelsSet"; boardId: string; cardId: string; labelIds: string[]; activity: ActivityEvent } & AutomationEffectMetadata)
  // addedAssigneeIds and autoQueueActorId feed auto-queue for the newly added people only.
  | ({ type: "assigneesSet"; boardId: string; cardId: string; assigneeIds: string[]; addedAssigneeIds?: string[]; autoQueueActorId?: string | null; activity: ActivityEvent } & AutomationEffectMetadata)
  | ({ type: "checklistCreated"; boardId: string; cardId: string; checklist: WireCardChecklist; activity: ActivityEvent } & AutomationEffectMetadata)
  | ({ type: "customFieldValueSet"; boardId: string; cardId: string; fieldId: string; value: CustomFieldValueColumns; activity: ActivityEvent } & AutomationEffectMetadata)
  // queueLifecycleChanged marks a completion flip: the emit pass must also ping any "Up next"
  // queue holding the card, which plain field updates (e.g. the due-date action) never require.
  // clearedReminders: completing the card cleared these personal reminders (see card-follow.ts).
  // completionClientId marks the same flip for the cards this one blocks, whose Blocked badge must
  // be re-announced on their own boards (the id signs their descriptions for the event payload).
  // dueDateSet marks a set_due_date action, so the emit pass runs auto-queue (lib/auto-queue.ts).
  | ({ type: "cardUpdated"; boardId: string; card: WireCard; activity: ActivityEvent; notify?: boolean; queueLifecycleChanged?: boolean; dueDateSet?: boolean; autoQueueActorId?: string | null; clearedReminders?: ClearedCardReminder[]; completionClientId?: string; handoffs?: DependencyHandoff[]; dependentEffects?: AutomationEffects } & AutomationEffectMetadata)
  | ({ type: "commentCreated"; boardId: string; cardId: string; comment: WireComment; activity: ActivityEvent } & AutomationEffectMetadata)
  // The webhook is not called here. The emit pass publishes this to the board outbox and the
  // webhook enqueue step turns it into exactly one delivery row for `endpointId`, so the call
  // inherits the same retries, signing, and delivery log as event subscriptions.
  | { type: "webhookCalled"; boardId: string; cardId: string; automationId: string; endpointId: string; card: WireCard; list: { id: string; name: string } | null }
  | ({
      type: "cardMoved";
      boardId: string;
      cardId: string;
      fromListId: string;
      toListId: string;
      position: string;
      prevPosition: string;
      clock: InProgressClock;
      rebalancedPositions?: CardRebalancedPosition[] | null;
      activity?: ActivityEvent | null;
    } & AutomationEffectMetadata);

export interface AutomationEffects {
  effects: AutomationEffect[];
}

/**
 * Wraps an action failure with the action that threw so the run row can name it. The engine's
 * callers only ever see the cause: `applyAutomationActionsAndRecordStats` unwraps before rethrowing,
 * so route error handling is unchanged.
 */
class AutomationActionError extends Error {
  constructor(readonly actionType: string, readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "AutomationActionError";
  }
}

/** Placeholders accepted by the post_comment template; anything else is left verbatim. */
const AUTOMATION_COMMENT_TEMPLATE_VARIABLES = [
  "card.title",
  "card.key",
  "card.url",
  "card.dueDate",
  "card.startDate",
  "list.name",
  "board.name",
  "workspace.name",
  // Set only by the scheduling triggers: the blocker ("KEY title") and working days behind a
  // scheduling_conflict_appears run, or the days the finish moved for critical_path_slips. Empty
  // for every other trigger, so a shared template degrades to a blank rather than a leaked token.
  "schedule.blocker",
  "schedule.days",
] as const;

// Comments an automation writes are labelled with this name in the card feed (system-authored
// comments display `apiKeyName` as the author), mirroring "Board mirror" for mirrored comments.
const AUTOMATION_COMMENT_AUTHOR_NAME = "Automation";

interface AutomationRunContext {
  card: Card;
  boardId: string;
  workspaceId: string;
  clientId: string;
  fireDateLocalDate: string;
  fireDate: Date;
  triggerActorId?: string | null;
  // Mirrors retain a creator for comment ownership, but their dependency handoffs are system
  // actions. Preserve an explicit null through nested completions instead of falling back to it.
  handoffActorId?: string | null;
  commentAuthorId?: string | null;
  templateContexts?: Map<string, { list: { id: string; name: string } | null; boardName: string; workspaceName: string }>;
  /** What the schedule engine found, for the scheduling triggers' comment placeholders. */
  schedule?: { blocker: string; days: number };
}

export const EMPTY_EFFECTS: AutomationEffects = { effects: [] };
const AUTOMATION_FAILURE_MESSAGE_LIMIT = 500;

type AutomationRunStatsOutcome = "effectful" | "noop" | "failed";

function automationFailureMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.slice(0, AUTOMATION_FAILURE_MESSAGE_LIMIT);
}

interface AutomationRunDetails {
  cardId: string | null;
  // See automation_run.action_type: the failing action for failed runs, otherwise the rule's first action.
  actionType: string | null;
}

async function recordAutomationRunStats(tx: Tx, automationId: string, outcome: AutomationRunStatsOutcome, details: AutomationRunDetails, err?: unknown): Promise<void> {
  const now = new Date();
  const isEffectful = outcome === "effectful";
  const isNoop = outcome === "noop";
  const isFailed = outcome === "failed";
  const failureMessage = isFailed ? automationFailureMessage(err) : null;
  // Keep append-only history beside the lifetime counters so operational dashboards can report
  // honest daily outcomes; both writes share the caller's transaction for successful/no-op runs.
  await tx.insert(automationRuns).values({ automationId, outcome, cardId: details.cardId, actionType: details.actionType, error: failureMessage, ranAt: now });
  await tx
    .insert(automationRunStats)
    .values({
      automationId,
      runCount: 1,
      effectfulRunCount: isEffectful ? 1 : 0,
      noopRunCount: isNoop ? 1 : 0,
      failedRunCount: isFailed ? 1 : 0,
      lastRunAt: now,
      lastEffectfulRunAt: isEffectful ? now : null,
      lastNoopRunAt: isNoop ? now : null,
      lastFailedRunAt: isFailed ? now : null,
      lastFailureMessage: failureMessage,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: automationRunStats.automationId,
      set: {
        runCount: sql`${automationRunStats.runCount} + 1`,
        effectfulRunCount: isEffectful ? sql`${automationRunStats.effectfulRunCount} + 1` : sql`${automationRunStats.effectfulRunCount}`,
        noopRunCount: isNoop ? sql`${automationRunStats.noopRunCount} + 1` : sql`${automationRunStats.noopRunCount}`,
        failedRunCount: isFailed ? sql`${automationRunStats.failedRunCount} + 1` : sql`${automationRunStats.failedRunCount}`,
        lastRunAt: now,
        lastEffectfulRunAt: isEffectful ? now : sql`${automationRunStats.lastEffectfulRunAt}`,
        lastNoopRunAt: isNoop ? now : sql`${automationRunStats.lastNoopRunAt}`,
        lastFailedRunAt: isFailed ? now : sql`${automationRunStats.lastFailedRunAt}`,
        lastFailureMessage: isFailed ? failureMessage : sql`${automationRunStats.lastFailureMessage}`,
        updatedAt: now,
      },
    });
}

async function recordAutomationFailureStats(automationId: string, details: AutomationRunDetails, err: unknown): Promise<void> {
  try {
    // Failed actions are recorded for diagnostics but do not consume a monthly execution: their
    // effects and the quota reservation in the caller's transaction are both rolled back.
    await recordAutomationRunStats(db, automationId, "failed", details, err);
  } catch {
    // Analytics should never mask the original automation failure.
  }
}

function toWireCard(card: Card, _clientId: string): WireCard {
  const { listEnteredAt: _listEnteredAt, ...publicCard } = card;
  return {
    ...publicCard,
    url: absoluteCardUrl(card.organisationKey, card.key),
  };
}

// The long month name is user-visible text, so it stays explicitly English for automations.
const automationMonthFormatter = dateTimeFormatter({ year: "2-digit", month: "long" }, "en");

function localDateTimePartsInTimezone(date: Date, timezone: string): { year: string; year2: string; month: string; monthLong: string; day: string; hour: string; minute: string } {
  const zone = timezone || "UTC";
  let longMonthParts: Intl.DateTimeFormatPart[];
  try {
    longMonthParts = automationMonthFormatter(zone).formatToParts(date);
  } catch {
    longMonthParts = automationMonthFormatter("UTC").formatToParts(date);
  }
  const parts = wallClockPartsOrUtc(date, zone);
  const longMonthValue = (type: string) => longMonthParts.find((part) => part.type === type)?.value ?? "";
  return {
    year: parts.year,
    year2: longMonthValue("year"),
    month: parts.month,
    monthLong: longMonthValue("month"),
    day: parts.day,
    hour: String(parts.hour).padStart(2, "0"),
    minute: String(parts.minute).padStart(2, "0"),
  };
}

function formatAutomationDateText(date: Date, timezone: string, config: { format?: string }): string {
  const parts = localDateTimePartsInTimezone(date, timezone);
  const tokens = {
    yyyy: parts.year,
    yy: parts.year2,
    MM: parts.month,
    MMMM: parts.monthLong,
    dd: parts.day,
    HH: parts.hour,
    mm: parts.minute,
  } as const;
  const pattern = config.format === "month"
      ? "yyyy-MM"
      : config.format === "month_long_short_year"
        ? "MMMM yy"
        : config.format === "month_long_year"
          ? "MMMM yyyy"
      : config.format === "datetime"
        ? "yyyy-MM-dd HH:mm"
        : "yyyy-MM-dd";
  return pattern.replace(/MMMM|yyyy|yy|MM|dd|HH|mm/g, (token) => tokens[token as keyof typeof tokens]);
}

function hasCustomFieldValue(field: Pick<CustomField, "type">, value: CardCustomFieldValue | undefined): boolean {
  if (!value) return false;
  if (field.type === "text") return Boolean(value.valueText?.trim());
  if (field.type === "number") return value.valueNumber !== null && value.valueNumber !== undefined;
  if (field.type === "checkbox") return value.valueCheckbox !== null && value.valueCheckbox !== undefined;
  if (field.type === "date") return Boolean(value.valueDate?.trim());
  if (field.type === "url") return Boolean(value.valueUrl?.trim());
  if (field.type === "select") return Boolean(value.valueOptionIds?.length);
  if (field.type === "user") return Boolean(value.valueUserIds?.length);
  return false;
}

// Compares the column we are about to write against the card's current value for the
// field's type only. A missing current row is never "unchanged": the first write must happen.
function customFieldColumnsUnchanged(field: Pick<CustomField, "type">, cols: CustomFieldValueColumns, current: CardCustomFieldValue | undefined): boolean {
  return current ? customFieldValueEquals(field.type, cols, current) : false;
}

async function describeCustomFieldValue(tx: Tx, field: Pick<CustomField, "type">, value: CustomFieldValueColumns | CardCustomFieldValue | undefined): Promise<string | null> {
  if (!value) return null;
  if (field.type === "checkbox") return String(value.valueCheckbox === true);
  if (field.type === "select") {
    const ids = value.valueOptionIds;
    if (!ids?.length) return null;
    const rows = await tx
      .select({ id: customFieldOptions.id, label: customFieldOptions.label })
      .from(customFieldOptions)
      .where(inArray(customFieldOptions.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row.label]));
    return ids.map((optionId) => byId.get(optionId) ?? "?").join(", ") || null;
  }
  if (field.type === "user") {
    const ids = value.valueUserIds;
    if (!ids?.length) return null;
    const rows = await tx
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row.displayName]));
    return ids.map((userId) => byId.get(userId) ?? "?").join(", ") || null;
  }
  return value.valueText ?? value.valueNumber ?? value.valueDate ?? value.valueUrl ?? null;
}

type AutomationFieldValue = NonNullable<ExecutableAutomationAction<"populate_custom_field">["config"]["value"]>;

function customFieldColumnsFromAutomationValue(ctx: AutomationRunContext, value: AutomationFieldValue): CustomFieldValueColumns | null {
  const cols = emptyValueColumns();
  if (value.kind === "text") {
    if (!value.text.trim()) return null;
    cols.valueText = value.text;
  } else if (value.kind === "number") {
    // value_number is numeric(unbounded) stored as a string in Drizzle.
    cols.valueNumber = String(value.number);
  } else if (value.kind === "text_current_date") {
    cols.valueText = formatAutomationDateText(ctx.fireDate, ctx.card.dueDateTimezone || "UTC", { format: value.format });
  } else if (value.kind === "date") {
    cols.valueDate = value.source === "current" ? localDateInTimezone(ctx.fireDate, ctx.card.dueDateTimezone || "UTC") : value.date;
  } else if (value.kind === "checkbox") {
    cols.valueCheckbox = value.checked;
  } else if (value.kind === "select") {
    cols.valueOptionIds = value.optionIds.length ? value.optionIds : null;
  } else if (value.kind === "user") {
    cols.valueUserIds = value.userIds.length ? value.userIds : null;
  } else {
    return null;
  }
  return cols;
}

// Resolve the "copy from another field" automation value: read the source field's current
// value on this card and map it onto the target field's columns. Source and target must be the
// same type. Returns null (skip, no write) when the source field is gone, mismatched, or empty
// on the card — mirroring the empty-value skips in customFieldColumnsFromAutomationValue. The
// shared apply-time re-validation in applyPopulateCustomFieldAction still enforces target-field
// option/member liveness and allowMultiple cardinality on the returned columns.
async function customFieldColumnsFromSourceField(
  tx: Tx,
  ctx: AutomationRunContext,
  targetField: Pick<CustomField, "id" | "type" | "allowMultiple">,
  sourceFieldId: string,
): Promise<CustomFieldValueColumns | null> {
  if (sourceFieldId === targetField.id) return null; // copying a field onto itself is a no-op
  const [sourceField] = await tx
    .select()
    .from(customFields)
    .where(and(eq(customFields.id, sourceFieldId), eq(customFields.workspaceId, ctx.workspaceId), isNull(customFields.archivedAt)))
    .limit(1);
  if (!sourceField || sourceField.type !== targetField.type) return null;

  const [sourceValue] = await tx
    .select()
    .from(cardCustomFieldValues)
    .where(and(eq(cardCustomFieldValues.cardId, ctx.card.id), eq(cardCustomFieldValues.fieldId, sourceFieldId)))
    .limit(1);
  if (!sourceValue || !hasCustomFieldValue(sourceField, sourceValue)) return null;

  const cols = emptyValueColumns();
  switch (targetField.type) {
    case "text": cols.valueText = sourceValue.valueText; break;
    case "number": cols.valueNumber = sourceValue.valueNumber; break;
    case "checkbox": cols.valueCheckbox = sourceValue.valueCheckbox; break;
    case "date": cols.valueDate = sourceValue.valueDate; break;
    case "url": cols.valueUrl = sourceValue.valueUrl; break;
    case "user": cols.valueUserIds = sourceValue.valueUserIds; break;
    case "select": {
      // Select options are field-scoped, so option IDs cannot be shared between two fields.
      // Map by label instead: resolve the source card's selected option labels, then find the
      // target field's live options with matching labels. Unmatched labels are dropped.
      const sourceIds = sourceValue.valueOptionIds ?? [];
      if (!sourceIds.length) return null;
      const sourceOptions = await tx
        .select({ id: customFieldOptions.id, label: customFieldOptions.label })
        .from(customFieldOptions)
        .where(inArray(customFieldOptions.id, sourceIds));
      const labelBySourceId = new Map(sourceOptions.map((option) => [option.id, option.label]));
      const targetOptions = await tx
        .select({ id: customFieldOptions.id, label: customFieldOptions.label })
        .from(customFieldOptions)
        .where(and(eq(customFieldOptions.fieldId, targetField.id), isNull(customFieldOptions.archivedAt)));
      const targetIdByLabel = new Map(targetOptions.map((option) => [option.label, option.id]));
      const matched: string[] = [];
      for (const sourceId of sourceIds) {
        const label = labelBySourceId.get(sourceId);
        const targetId = label != null ? targetIdByLabel.get(label) : undefined;
        if (targetId && !matched.includes(targetId)) matched.push(targetId);
      }
      if (!matched.length) return null;
      cols.valueOptionIds = matched;
      break;
    }
    default: return null;
  }
  return cols;
}

function customFieldValueKindMatchesField(field: Pick<CustomField, "type">, value: AutomationFieldValue): boolean {
  const kind = value.kind;
  if (kind === "text" || kind === "text_current_date") return field.type === "text";
  if (kind === "number") return field.type === "number";
  if (kind === "date") return field.type === "date";
  if (kind === "checkbox") return field.type === "checkbox";
  if (kind === "select") return field.type === "select";
  if (kind === "user") return field.type === "user";
  return false;
}

function unique(ids: string[]): string[] {
  return Array.from(new Set(ids));
}

// Run counters are diagnostic, not part of the automation row, so keep the wire projection explicit:
// automationId/createdAt/updatedAt from the stats table would only duplicate the automation itself.
function toWireRunStats(row: AutomationRunStats | null): WireAutomationRunStats | null {
  if (!row) return null;
  return {
    runCount: row.runCount,
    effectfulRunCount: row.effectfulRunCount,
    noopRunCount: row.noopRunCount,
    failedRunCount: row.failedRunCount,
    lastRunAt: row.lastRunAt,
    lastEffectfulRunAt: row.lastEffectfulRunAt,
    lastFailedRunAt: row.lastFailedRunAt,
    lastFailureMessage: row.lastFailureMessage,
  };
}

export async function loadAutomation(automationId: string, tx: Tx = db): Promise<WireAutomation | null> {
  // Left join: a rule that has never run has no stats row, which is a legitimate state, not an error.
  const [row] = await tx
    .select({ automation: automations, runStats: automationRunStats })
    .from(automations)
    .leftJoin(automationRunStats, eq(automationRunStats.automationId, automations.id))
    .where(eq(automations.id, automationId))
    .limit(1);
  if (!row) return null;
  const actions = await tx
    .select()
    .from(automationActions)
    .where(eq(automationActions.automationId, automationId))
    .orderBy(asc(automationActions.position));
  return { ...row.automation, actions, runStats: toWireRunStats(row.runStats) };
}

export async function loadAutomations(workspaceId: string, tx: Tx = db): Promise<WireAutomation[]> {
  const rows = await tx
    .select({ automation: automations, runStats: automationRunStats })
    .from(automations)
    .leftJoin(automationRunStats, eq(automationRunStats.automationId, automations.id))
    .where(and(eq(automations.workspaceId, workspaceId), isNull(automations.archivedAt)))
    .orderBy(asc(automations.position));
  if (rows.length === 0) return [];
  const actions = await tx
    .select()
    .from(automationActions)
    .where(inArray(automationActions.automationId, rows.map((row) => row.automation.id)))
    .orderBy(asc(automationActions.position));
  const actionsByAutomation = new Map<string, AutomationAction[]>();
  for (const action of actions) {
    const list = actionsByAutomation.get(action.automationId);
    if (list) list.push(action);
    else actionsByAutomation.set(action.automationId, [action]);
  }
  return rows.map((row) => ({
    ...row.automation,
    actions: actionsByAutomation.get(row.automation.id) ?? [],
    runStats: toWireRunStats(row.runStats),
  }));
}

// Custom fields are hard-deleted, and both trigger values and populate_custom_field actions keep
// field ids without a FK, so nothing cascades. When a field is deleted we proactively find any
// matching trigger plus any action that targets it (`fieldId`) or copies from it
// (`value.sourceFieldId`). Actions are pruned; trigger configuration is retained so the editor can
// explain why the disabled rule needs attention instead of silently changing its meaning.
// Returns the ids of the automations that were disabled, so the caller can re-emit them.
export async function disableAutomationsReferencingCustomField(tx: Tx, workspaceId: string, fieldId: string): Promise<string[]> {
  const referencingActions = await tx
    .select({ id: automationActions.id, automationId: automationActions.automationId })
    .from(automationActions)
    .innerJoin(automations, eq(automations.id, automationActions.automationId))
    .where(and(
      eq(automations.workspaceId, workspaceId),
      eq(automationActions.type, "populate_custom_field"),
      sql`(${automationActions.config} ->> 'fieldId' = ${fieldId} OR ${automationActions.config} -> 'value' ->> 'sourceFieldId' = ${fieldId})`,
    ));
  const referencingTriggers = await tx
    .select({ id: automations.id })
    .from(automations)
    .where(and(
      eq(automations.workspaceId, workspaceId),
      eq(automations.triggerType, "custom_field_value_changed"),
      eq(automations.triggerCustomFieldId, fieldId),
      isNull(automations.archivedAt),
    ));
  const automationIds = Array.from(new Set([
    ...referencingActions.map((row) => row.automationId),
    ...referencingTriggers.map((row) => row.id),
  ]));
  if (automationIds.length === 0) return [];
  const actionIds = referencingActions.map((row) => row.id);
  if (actionIds.length > 0) await tx.delete(automationActions).where(inArray(automationActions.id, actionIds));
  await tx.update(automations).set({ enabled: false, updatedAt: new Date() }).where(inArray(automations.id, automationIds));
  return automationIds;
}

/** Disable selected-value triggers before their select option is archived. */
export async function disableAutomationsReferencingCustomFieldOption(tx: Tx, workspaceId: string, optionId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: automations.id })
    .from(automations)
    .where(and(
      eq(automations.workspaceId, workspaceId),
      eq(automations.triggerType, "custom_field_value_changed"),
      isNull(automations.archivedAt),
      sql`${automations.triggerCustomFieldValue} ->> 'kind' = 'select'`,
      sql`${automations.triggerCustomFieldValue} ->> 'optionId' = ${optionId}`,
    ));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  await tx.update(automations).set({ enabled: false, updatedAt: new Date() }).where(inArray(automations.id, ids));
  return ids;
}

async function validWorkspaceLabels(tx: Tx, workspaceId: string, labelIds: string[]): Promise<{ id: string; name: string }[]> {
  const ids = unique(labelIds);
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ id: cardLabels.id, name: cardLabels.name })
    .from(cardLabels)
    .where(and(eq(cardLabels.workspaceId, workspaceId), inArray(cardLabels.id, ids), isNull(cardLabels.archivedAt)));
  const labelById = new Map(rows.map((row) => [row.id, row]));
  const validLabels: { id: string; name: string }[] = [];
  for (const id of ids) {
    const label = labelById.get(id);
    if (label) validLabels.push(label);
  }
  return validLabels;
}

async function assignableUserIds(tx: Tx, boardId: string, workspaceId: string, userIds: string[]): Promise<string[]> {
  const ids = unique(userIds);
  if (ids.length === 0) return [];
  // Automations may only assign work to explicit, non-observer members of the target board —
  // board membership is the access model, so a non-member is never a valid assignee.
  const eligible = await tx
    .select({ userId: boardMembers.userId })
    .from(boardMembers)
    .where(and(
      eq(boardMembers.boardId, boardId),
      inArray(boardMembers.userId, ids),
      sql`${boardMembers.role} <> 'observer'`,
    ));
  const eligibleSet = new Set(eligible.map((row) => row.userId));
  return ids.filter((id) => eligibleSet.has(id));
}

async function applyLabelsAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"add_labels" | "remove_labels">): Promise<AutomationEffect | null> {
  const { labelIds } = action.config;
  const validLabels = await validWorkspaceLabels(tx, ctx.workspaceId, labelIds);
  if (validLabels.length === 0) return null;
  const validIds = validLabels.map((label) => label.id);
  const validLabelNameById = new Map(validLabels.map((label) => [label.id, label.name]));
  const current = await tx
    .select({ labelId: cardLabelAssignments.labelId })
    .from(cardLabelAssignments)
    .where(eq(cardLabelAssignments.cardId, ctx.card.id));
  const currentIds = current.map((row) => row.labelId);
  const currentIdSet = new Set(currentIds);
  const nextIds = action.type === "add_labels"
    ? unique([...currentIds, ...validIds])
    : currentIds.filter((id) => !validIds.includes(id));
  if (nextIds.length === currentIds.length && nextIds.every((id) => currentIds.includes(id))) return null;
  const nextIdSet = new Set(nextIds);
  const addedLabelNames = action.type === "add_labels"
    ? validIds
      .filter((id) => !currentIdSet.has(id))
      .map((id) => validLabelNameById.get(id))
      .filter((name): name is string => Boolean(name))
    : [];
  const removedLabelNames = action.type === "remove_labels"
    ? validIds
      .filter((id) => !nextIdSet.has(id))
      .map((id) => validLabelNameById.get(id))
      .filter((name): name is string => Boolean(name))
    : [];

  await tx.delete(cardLabelAssignments).where(eq(cardLabelAssignments.cardId, ctx.card.id));
  if (nextIds.length > 0) {
    await tx.insert(cardLabelAssignments).values(nextIds.map((labelId) => ({ cardId: ctx.card.id, labelId })));
  }
  const activity = await recordActivity(tx, {
    boardId: ctx.boardId,
    workspaceId: ctx.workspaceId,
    actorId: null,
    actorKind: "system",
    entityType: "card",
    entityId: ctx.card.id,
    action: ACTIVITY_ACTION.LABELS_SET,
    payload: {
      labelIds: nextIds,
      labelNames: nextIds
        .map((id) => validLabelNameById.get(id))
        .filter((name): name is string => Boolean(name)),
      addedLabelNames,
      removedLabelNames,
      automationActionId: action.id,
    },
  });
  return { type: "labelsSet", boardId: ctx.boardId, cardId: ctx.card.id, labelIds: nextIds, activity, suppressNotificationUserId: ctx.triggerActorId };
}

async function applyAssigneesAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"add_assignees" | "remove_assignees">): Promise<AutomationEffect | null> {
  const { userIds } = action.config;
  const validIds = await assignableUserIds(tx, ctx.boardId, ctx.workspaceId, userIds);
  if (validIds.length === 0) return null;
  const current = await tx.select({ userId: cardAssignees.userId }).from(cardAssignees).where(eq(cardAssignees.cardId, ctx.card.id));
  const currentIds = current.map((row) => row.userId);
  const nextIds = action.type === "add_assignees"
    ? unique([...currentIds, ...validIds])
    : currentIds.filter((id) => !validIds.includes(id));
  if (nextIds.length === currentIds.length && nextIds.every((id) => currentIds.includes(id))) return null;

  const addedIds = nextIds.filter((id) => !currentIds.includes(id));
  await tx.delete(cardAssignees).where(eq(cardAssignees.cardId, ctx.card.id));
  if (nextIds.length > 0) await tx.insert(cardAssignees).values(nextIds.map((userId) => ({ cardId: ctx.card.id, userId })));
  const activity = await recordActivity(tx, {
    boardId: ctx.boardId,
    workspaceId: ctx.workspaceId,
    actorId: null,
    actorKind: "system",
    entityType: "card",
    entityId: ctx.card.id,
    action: ACTIVITY_ACTION.ASSIGNEES_SET,
    payload: { assigneeIds: nextIds, automationActionId: action.id },
  });
  if (addedIds.length > 0) {
    await enqueueCardAssignedEmails({
      tx,
      mailer: createMailer({
        db: tx as Db,
        resolveSmtpConfig,
        webOrigin: env.WEB_ORIGIN,
        log: { info() { }, error() { }, warn() { }, debug() { } } as never,
      }),
      webOrigin: env.WEB_ORIGIN,
      cardId: ctx.card.id,
      // Assignment notifications should treat the user action that fired the
      // automation as the actor, so assigning yourself via automation is quiet.
      actorId: ctx.triggerActorId ?? ctx.card.createdById,
      recipientUserIds: addedIds,
    }).catch(() => 0);
  }
  return { type: "assigneesSet", boardId: ctx.boardId, cardId: ctx.card.id, assigneeIds: nextIds, addedAssigneeIds: addedIds, autoQueueActorId: ctx.triggerActorId ?? null, activity, suppressNotificationUserId: ctx.triggerActorId };
}

async function applyChecklistsAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"apply_checklists">): Promise<AutomationEffect[]> {
  const { templateIds } = action.config;
  if (templateIds.length === 0) return [];
  // Checklist application is ledgered per card/template, so repeated automation
  // runs do not recreate checklists the user has already received or deleted.
  const applied = await applyChecklistTemplates(tx, {
    cardId: ctx.card.id,
    boardId: ctx.boardId,
    workspaceId: ctx.workspaceId,
    actorId: null,
    templateIds,
    automationActionId: action.id,
  });
  return applied.map((item) => ({
    type: "checklistCreated" as const,
    boardId: ctx.boardId,
    cardId: ctx.card.id,
    checklist: item.checklist,
    activity: item.activity,
    suppressNotificationUserId: ctx.triggerActorId,
  }));
}

async function applyDueDateAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"set_due_date" | "clear_due_date">): Promise<AutomationEffect | null> {
  // The trigger context can predate another editor's write. Its dates are authoritative only
  // after taking the row lock (the caller already holds the workspace graph lock).
  const [current] = await tx.select().from(cards).where(eq(cards.id, ctx.card.id)).for("update");
  if (!current) return null;
  ctx.card = current;
  const previousDueDateLocalDate = ctx.card.dueDateLocalDate;
  const previousDueDateSlot = ctx.card.dueDateSlot;
  const timezone = ctx.card.dueDateTimezone || "UTC";
  const next = action.type === "clear_due_date"
    ? { dueDateLocalDate: null, dueDateSlot: null, dueDateTimezone: null }
    : {
        dueDateLocalDate: addDays(ctx.fireDateLocalDate, action.config.offsetDays),
        dueDateSlot: action.config.slot,
        dueDateTimezone: timezone,
      };
  if (
    previousDueDateLocalDate === next.dueDateLocalDate &&
    previousDueDateSlot === next.dueDateSlot &&
    ctx.card.dueDateTimezone === next.dueDateTimezone
  ) {
    return null;
  }
  // A start may never sit after the due date: an automation that pulls the due date before the
  // planned start drags the start along in the same write, exactly as a person's PATCH would, and
  // the history row names the clamped start so the Timeline bar stays explainable. Clearing the
  // due date leaves the start alone (see lib/due-date.ts).
  const startDateLocalDate = clampStartToDue(ctx.card.startDateLocalDate, next.dueDateLocalDate);
  const startClamped = startDateLocalDate !== ctx.card.startDateLocalDate;
  const write = { ...next, ...(startClamped && { startDateLocalDate }) };
  const [card] = await tx.update(cards).set({ ...write, updatedAt: new Date() }).where(eq(cards.id, ctx.card.id)).returning();
  ctx.card = card!;
  // A moved bar can open or close a scheduling conflict for the card and its chain (schedule-events.ts).
  await requestScheduleRecheckForCards(tx, [ctx.card.id]);
  if (next.dueDateLocalDate) await createOverdueNotificationsForCards(tx, [ctx.card.id]);
  else await clearOverdueNotificationsForCards(tx, [ctx.card.id]);
  const activity = await recordActivity(tx, {
    boardId: ctx.boardId,
    workspaceId: ctx.workspaceId,
    actorId: null,
    actorKind: "system",
    entityType: "card",
    entityId: ctx.card.id,
    action: ACTIVITY_ACTION.UPDATED,
    payload: { ...write, automationActionId: action.id },
  });
  return { type: "cardUpdated", boardId: ctx.boardId, card: toWireCard(card!, ctx.clientId), activity, dueDateSet: next.dueDateLocalDate !== null, autoQueueActorId: ctx.triggerActorId ?? null, suppressNotificationUserId: ctx.triggerActorId };
}

export type CompletionTransition<TAudit> = {
  /** The locked row before the write. */
  previous: Card;
  /** The row as this transition wrote it, before any automation it triggered ran. */
  card: Card;
  audit: TAudit;
  clearedReminders: ClearedCardReminder[];
  handoffs: DependencyHandoff[];
  /** The dependents' card_unblocked or card_blocked rules. */
  dependentEffects: AutomationEffects;
};

/**
 * Card completion (complete ⇄ reopen): the one in-transaction implementation.
 *
 * Every entry point that flips `completedAt` on a live card comes through here: the app and public
 * API single-card, selection and whole-list routes (`applyCardCompletion` in cards/route-support.ts)
 * and the `set_completion` action below. It lives beside the automation runners because the two
 * recurse: a completion runs its dependents' rules, and those rules may complete further cards.
 * Board mirrors converge completion together with other facets in one write (board-mirror/converge.ts),
 * and imports create cards already complete; neither is a transition of a live card.
 *
 * State: `completedAt` null is open, a timestamp is complete. Completion is independent of list
 * placement, archival and the in-progress clock; the clock is stopped and resumed by the card SQL
 * trigger (migration 0092), the progress-time authority, so nothing here writes clock columns.
 *
 * Guard: only an active card that is not already in the requested state transitions; anything else
 * returns null. The row is read after the workspace graph lock, which every completion and archive
 * writer takes first, so a concurrent transition of this card has either committed or not begun.
 * Callers still pre-filter for their cheap no-op response; this settles the race.
 *
 * Consequences, in order:
 * 1. the write and a schedule recheck: a complete card leaves the schedule and releases its dependents;
 * 2. the entry point's audit row, recorded before every row below so feeds read in causal order;
 * 3. the overdue swing: completing clears overdue notifications, reopening an overdue card re-raises them;
 * 4. completing clears every reminder on the card, and reopening does not restore them (card-follow.ts);
 *    a "repeat when completed" card also queues its next card, and reopening takes that back (card-recurrence.ts);
 * 5. the dependency handoff: completing clears blockers (handoff row, then card_unblocked rules), and
 *    reopening re-blocks the dependents that were ready (card_blocked rules with "blocked again").
 *
 * Entry points differ only where they must, and supply those parts themselves: the audit row (a
 * person's coalescable `completion:set` against an automation's system `completed`/`uncompleted`)
 * and card_marked_complete rules, which only a person's completion fires so automations cannot
 * recurse into themselves. An automated transition publishes its dependents' effects as automation.
 */
export async function applyCompletionTransition<TAudit>(
  tx: TxOnly,
  opts: {
    cardId: string;
    completed: boolean;
    workspaceId: string;
    /** The workspace's organisation: it owns the rules that run and their execution quota. */
    clientId: string;
    /** Batches pass one instant so every card in the batch completes at the same time. */
    at?: Date;
    triggerActorId: string | null | undefined;
    /** Who the dependents' handoffs are attributed to; `null` records them as Kanera's. Defaults to the trigger actor. */
    handoffActorId?: string | null;
    automated: boolean;
    recordAudit: (transition: { previous: Card; card: Card; completedAt: Date | null }) => Promise<TAudit>;
  },
): Promise<CompletionTransition<TAudit> | null> {
  const { cardId, completed, workspaceId, clientId } = opts;
  await lockWorkspaceRelations(tx, workspaceId);
  const [previous] = await tx.select().from(cards).where(and(eq(cards.id, cardId), eq(cards.workspaceId, workspaceId))).limit(1);
  if (!previous || previous.archivedAt || Boolean(previous.completedAt) === completed) return null;
  const before = await captureBlockedDependents(tx, workspaceId, [cardId]);
  const readyBefore = completed ? [] : await captureUnblockedDependents(tx, workspaceId, [cardId]);
  // The handoff writes activity on every dependent; hold them with this card in one order.
  await lockCardsForWrite(tx, [cardId, ...before.map((row) => row.dependentId), ...readyBefore]);
  const completedAt = completed ? (opts.at ?? new Date()) : null;
  const [card] = await tx.update(cards).set({ completedAt, updatedAt: new Date() }).where(eq(cards.id, cardId)).returning();
  await requestScheduleRecheckForCards(tx, [cardId]);
  await queueRecurrenceOnCompletion(tx, cardId, completed);
  const audit = await opts.recordAudit({ previous, card: card!, completedAt });
  if (completed) await clearOverdueNotificationsForCards(tx, [cardId]);
  else await createOverdueNotificationsForCards(tx, [cardId]);
  const clearedReminders = completed ? await clearRemindersOnCompletedCards(tx, [cardId]) : [];
  const handoffs: DependencyHandoff[] = completed
    ? await recordBlockersCleared(tx, { before, actorId: opts.handoffActorId === undefined ? opts.triggerActorId ?? null : opts.handoffActorId })
    : [];
  const runDependents = async (): Promise<AutomationEffects> => {
    const actors = { triggerActorId: opts.triggerActorId, handoffActorId: opts.handoffActorId };
    if (completed) return runCardUnblockedAutomations(tx, { handoffs, workspaceId, clientId, ...actors });
    const run = await runCardBlockedAutomations(tx, { cardIds: readyBefore, workspaceId, clientId, ...actors, blocker: card! });
    handoffs.push(...run.handoffs);
    return run;
  };
  const dependentEffects = opts.automated ? await publishAsAutomation(runDependents) : await runDependents();
  return { previous, card: card!, audit, clearedReminders, handoffs, dependentEffects };
}

async function applyCompletionAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"set_completion">): Promise<AutomationEffect | null> {
  const { completed } = action.config;
  if (Boolean(ctx.card.completedAt) === completed) return null;
  // Automated completion has the same consequences as a direct edit; the trigger runner bounds chains.
  const transition = await applyCompletionTransition(tx as TxOnly, {
    cardId: ctx.card.id,
    completed,
    workspaceId: ctx.workspaceId,
    clientId: ctx.clientId,
    triggerActorId: ctx.triggerActorId,
    handoffActorId: ctx.handoffActorId,
    automated: true,
    recordAudit: ({ completedAt }) => recordActivity(tx, {
      boardId: ctx.boardId,
      workspaceId: ctx.workspaceId,
      actorId: null,
      actorKind: "system",
      entityType: "card",
      entityId: ctx.card.id,
      action: completed ? ACTIVITY_ACTION.COMPLETED : ACTIVITY_ACTION.UNCOMPLETED,
      payload: { completedAt, automationActionId: action.id },
    }),
  });
  if (!transition) return null;
  const { card, audit: activity, dependentEffects, clearedReminders, handoffs } = transition;
  ctx.card = card;
  return { type: "cardUpdated", boardId: ctx.boardId, card: toWireCard(card, ctx.clientId), activity, dependentEffects, notify: completed, queueLifecycleChanged: true, clearedReminders, completionClientId: ctx.clientId, handoffs, suppressNotificationUserId: ctx.triggerActorId };
}

async function applyMoveAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"move_to_list" | "move_to_top" | "move_to_bottom">): Promise<AutomationEffect | null> {
  const listId = action.type === "move_to_top" || action.type === "move_to_bottom"
    ? ctx.card.listId
    : action.config.listId;
  const placement = action.type === "move_to_top"
    ? "top"
    : action.type === "move_to_bottom"
      ? "bottom"
      : action.config.placement;
  if (!listId) return null;
  if (listId === ctx.card.listId && action.type === "move_to_list" && placement !== "top") return null;
  const [targetList] = await tx
    .select()
    .from(lists)
    .where(and(eq(lists.id, listId), eq(lists.workspaceId, ctx.workspaceId), isNull(lists.archivedAt)))
    // Serialize destination position computation with user and automation moves.
    .for("update")
    .limit(1);
  if (!targetList) return null;
  const [edgeCard] = await tx
    .select({ position: cards.position })
    .from(cards)
    .where(and(eq(cards.listId, listId), ne(cards.id, ctx.card.id), isNull(cards.archivedAt)))
    .orderBy(placement === "top" ? asc(cards.position) : desc(cards.position))
    .limit(1);
  const prevPosition = ctx.card.position;
  const fromListId = ctx.card.listId;
  const result = placement === "top"
    ? between(null, edgeCard?.position ?? null)
    : between(edgeCard?.position ?? null, null);
  let position = result.position;
  if (listId === ctx.card.listId && position === ctx.card.position) return null;
  await tx.update(cards).set({ listId, position, updatedAt: new Date() }).where(eq(cards.id, ctx.card.id));
  const rebalancedPositions = result.needsRebalance ? await rebalanceCards(listId, tx) : null;
  if (rebalancedPositions) position = rebalancedPositions.find((row) => row.id === ctx.card.id)?.position ?? position;
  const [card] = await tx.select().from(cards).where(eq(cards.id, ctx.card.id)).limit(1);
  ctx.card = card!;
  const activity = fromListId === listId
    ? null
    : await recordActivity(tx, {
      boardId: ctx.boardId,
      workspaceId: ctx.workspaceId,
      actorId: null,
      actorKind: "system",
      entityType: "card",
      entityId: ctx.card.id,
      action: ACTIVITY_ACTION.MOVED,
      payload: { fromListId, toListId: listId, prevPosition, position, automationActionId: action.id },
    });
  return {
    type: "cardMoved",
    boardId: ctx.boardId,
    cardId: ctx.card.id,
    fromListId,
    toListId: listId,
    position,
    prevPosition,
    clock: inProgressClockOf(ctx.card),
    rebalancedPositions,
    activity,
    suppressNotificationUserId: ctx.triggerActorId,
  };
}

async function applyPopulateCustomFieldAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"populate_custom_field">): Promise<AutomationEffect | null> {
  const { fieldId, value, onlyIfEmpty } = action.config;
  if (!fieldId) return null;
  const [field] = await tx
    .select()
    .from(customFields)
    .where(and(eq(customFields.id, fieldId), eq(customFields.workspaceId, ctx.workspaceId), isNull(customFields.archivedAt)))
    .limit(1);
  if (!field) return null;
  // Preserve target lookup failures from old persisted configs even when their value is missing.
  if (!value) return null;
  // Literal/computed values must statically match the target field type. The "field"
  // (copy from another field) kind is instead validated against the source field loaded
  // below, so it is allowed through here.
  if (value.kind !== "field" && !customFieldValueKindMatchesField(field, value)) return null;

  const [currentValue] = await tx
    .select()
    .from(cardCustomFieldValues)
    .where(and(eq(cardCustomFieldValues.cardId, ctx.card.id), eq(cardCustomFieldValues.fieldId, fieldId)))
    .limit(1);
  if (onlyIfEmpty && hasCustomFieldValue(field, currentValue)) return null;

  const cols =
    value.kind === "field"
      ? await customFieldColumnsFromSourceField(tx, ctx, field, value.sourceFieldId)
      : customFieldColumnsFromAutomationValue(ctx, value);
  if (!cols) return null;

  // Automation configs are long-lived: select options can be archived and users can
  // leave the workspace after the action was saved, and a field can be toggled from
  // multi to single. Re-validate at apply time (mirroring applyLabelsAction /
  // applyAssigneesAction) so we never persist dangling or over-cardinality ids.
  if (field.type === "select" && cols.valueOptionIds?.length) {
    const liveOptions = await tx
      .select({ id: customFieldOptions.id })
      .from(customFieldOptions)
      .where(and(eq(customFieldOptions.fieldId, fieldId), inArray(customFieldOptions.id, cols.valueOptionIds), isNull(customFieldOptions.archivedAt)));
    const liveIds = new Set(liveOptions.map((row) => row.id));
    const filtered = cols.valueOptionIds.filter((id) => liveIds.has(id));
    cols.valueOptionIds = filtered.length ? (field.allowMultiple ? filtered : filtered.slice(0, 1)) : null;
    if (!cols.valueOptionIds) return null;
  }
  if (field.type === "user" && cols.valueUserIds?.length) {
    const members = await tx
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, ctx.workspaceId), inArray(workspaceMembers.userId, cols.valueUserIds)));
    const memberIds = new Set(members.map((row) => row.userId));
    const filtered = cols.valueUserIds.filter((id) => memberIds.has(id));
    cols.valueUserIds = filtered.length ? (field.allowMultiple ? filtered : filtered.slice(0, 1)) : null;
    if (!cols.valueUserIds) return null;
  }

  // Skip no-op writes so a repeatedly-firing trigger (e.g. card re-enters a list with
  // overwrite enabled) does not spam the activity feed and realtime clients with
  // identical values, matching the no-change guards in the other apply* actions.
  if (customFieldColumnsUnchanged(field, cols, currentValue)) return null;

  const now = new Date();

  await tx
    .insert(cardCustomFieldValues)
    .values({ cardId: ctx.card.id, fieldId, ...cols, updatedAt: now })
    .onConflictDoUpdate({
      target: [cardCustomFieldValues.cardId, cardCustomFieldValues.fieldId],
      set: { ...cols, updatedAt: now },
    });
  await tx.update(cards).set({ updatedAt: now }).where(eq(cards.id, ctx.card.id));

  const fromValue = await describeCustomFieldValue(tx, field, currentValue);
  const toValue = await describeCustomFieldValue(tx, field, cols);

  const activity = await recordActivity(tx, {
    boardId: ctx.boardId,
    workspaceId: ctx.workspaceId,
    actorId: null,
    actorKind: "system",
    entityType: "card",
    entityId: ctx.card.id,
    action: ACTIVITY_ACTION.CUSTOM_FIELD_VALUE_SET,
    payload: {
      fieldId,
      fieldName: field.name,
      fieldType: field.type,
      fromValue,
      toValue,
      automationActionId: action.id,
    },
  });
  return { type: "customFieldValueSet", boardId: ctx.boardId, cardId: ctx.card.id, fieldId, value: cols, activity, suppressNotificationUserId: ctx.triggerActorId };
}

/**
 * Resolves the user a system-authored automation comment is stored under. `comment.author_id` is a
 * non-null FK, and the feed labels the row with `apiKeyName` ("Automation") rather than the person,
 * so this only needs to be a stable member of the workspace: the user whose change fired the rule
 * when there is one, otherwise the longest-standing workspace admin (scheduled sweeps have no actor).
 */
async function automationCommentAuthorId(tx: Tx, ctx: AutomationRunContext): Promise<string | null> {
  if (ctx.triggerActorId) return ctx.triggerActorId;
  if (ctx.commentAuthorId !== undefined) return ctx.commentAuthorId;
  const [admin] = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, ctx.workspaceId), eq(workspaceMembers.role, "admin"), isNull(users.deletedAt)))
    .orderBy(asc(workspaceMembers.userId))
    .limit(1);
  return ctx.commentAuthorId = admin?.userId ?? null;
}

async function automationTemplateContext(tx: Tx, ctx: AutomationRunContext): Promise<{ list: { id: string; name: string } | null; boardName: string; workspaceName: string }> {
  // These names cannot change through an automation action. Cache within this card's transaction,
  // keyed by list so a preceding move still renders the destination's name in later comments.
  const cached = ctx.templateContexts?.get(ctx.card.listId);
  if (cached) return cached;
  const [row] = await tx
    .select({ listId: lists.id, listName: lists.name, boardName: boards.name, workspaceName: workspaces.name })
    .from(boards)
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .leftJoin(lists, eq(lists.id, ctx.card.listId))
    .where(eq(boards.id, ctx.boardId))
    .limit(1);
  const context = {
    list: row?.listId && row.listName !== null ? { id: row.listId, name: row.listName } : null,
    boardName: row?.boardName ?? "",
    workspaceName: row?.workspaceName ?? "",
  };
  (ctx.templateContexts ??= new Map()).set(ctx.card.listId, context);
  return context;
}

/**
 * Substitutes `{{variable}}` placeholders from AUTOMATION_COMMENT_TEMPLATE_VARIABLES. Unknown
 * placeholders are left as typed so an admin sees their typo in the posted comment instead of a
 * silently blank value; values are inserted as plain text (the comment body is Markdown, and a card
 * title is not allowed to inject formatting).
 */
function renderAutomationCommentTemplate(template: string, values: Record<(typeof AUTOMATION_COMMENT_TEMPLATE_VARIABLES)[number], string>): string {
  const rendered = template.replace(/\{\{\s*([a-zA-Z.]+)\s*\}\}/g, (match, name: string) =>
    (AUTOMATION_COMMENT_TEMPLATE_VARIABLES as readonly string[]).includes(name) ? values[name as keyof typeof values] : match,
  );
  // The template is capped at save, but each placeholder expands to a card title or name. A
  // template of repeated placeholders must not post a comment larger than a person could write.
  return rendered.length > COMMENT_BODY_MAX_LENGTH ? `${rendered.slice(0, COMMENT_BODY_MAX_LENGTH - 1)}…` : rendered;
}

async function applyPostCommentAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"post_comment">): Promise<AutomationEffect | null> {
  const { template } = action.config;
  if (!template.trim()) return null;
  const authorId = await automationCommentAuthorId(tx, ctx);
  // A workspace with no admins left cannot own the comment row; skip rather than fail the trigger.
  if (!authorId) return null;
  const context = await automationTemplateContext(tx, ctx);
  const body = renderAutomationCommentTemplate(template, {
    "card.title": ctx.card.title,
    "card.key": ctx.card.key,
    "card.url": absoluteCardUrl(ctx.card.organisationKey, ctx.card.key),
    "card.dueDate": ctx.card.dueDateLocalDate ?? "",
    "card.startDate": ctx.card.startDateLocalDate ?? "",
    "list.name": context.list?.name ?? "",
    "board.name": context.boardName,
    "workspace.name": context.workspaceName,
    "schedule.blocker": ctx.schedule?.blocker ?? "",
    "schedule.days": ctx.schedule ? String(ctx.schedule.days) : "",
  });
  const [comment] = await tx
    .insert(comments)
    .values({ cardId: ctx.card.id, authorId, authorKind: "system", apiKeyName: AUTOMATION_COMMENT_AUTHOR_NAME, body })
    .returning();
  await tx.update(cards).set({ updatedAt: new Date() }).where(eq(cards.id, ctx.card.id));
  const activity = await recordActivity(tx, {
    boardId: ctx.boardId,
    workspaceId: ctx.workspaceId,
    actorId: null,
    actorKind: "system",
    entityType: "comment",
    entityId: comment!.id,
    action: ACTIVITY_ACTION.CREATED,
    payload: { cardId: ctx.card.id, automationActionId: action.id },
  });
  const { searchVector: _searchVector, agentGrantId: _agentGrantId, ...rest } = comment!;
  const wireComment: WireComment = { ...rest, authorName: AUTOMATION_COMMENT_AUTHOR_NAME, authorAvatarUrl: null, reactions: [] };
  return { type: "commentCreated", boardId: ctx.boardId, cardId: ctx.card.id, comment: wireComment, activity, suppressNotificationUserId: ctx.triggerActorId };
}

async function applyCallWebhookAction(tx: Tx, ctx: AutomationRunContext, action: ExecutableAutomationAction<"call_webhook">): Promise<AutomationEffect | null> {
  const { endpointId } = action.config;
  if (!endpointId) return null;
  const [endpoint] = await tx
    .select({ id: webhookEndpoints.id, enabled: webhookEndpoints.enabled })
    .from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.id, endpointId), eq(webhookEndpoints.workspaceId, ctx.workspaceId), eq(webhookEndpoints.provider, "generic")))
    .limit(1);
  // A deleted endpoint is a configuration error the admin needs to see in the run history, so it
  // fails the run. A merely disabled endpoint is an intentional pause: no-op, exactly like event
  // subscriptions stop delivering while an endpoint is switched off.
  if (!endpoint) throw new Error("webhook endpoint no longer exists");
  if (!endpoint.enabled) return null;
  const context = await automationTemplateContext(tx, ctx);
  return {
    type: "webhookCalled",
    boardId: ctx.boardId,
    cardId: ctx.card.id,
    automationId: action.automationId,
    endpointId: endpoint.id,
    card: toWireCard(ctx.card, ctx.clientId),
    list: context.list,
  };
}

async function applyAutomationActions(tx: Tx, ctx: AutomationRunContext, actions: AutomationAction[]): Promise<AutomationEffects> {
  const effects: AutomationEffect[] = [];
  for (const storedAction of actions) {
    try {
      const action = executableAutomationAction(storedAction);
      if (!action) continue;
      if (action.type === "apply_checklists") {
        effects.push(...await applyChecklistsAction(tx, ctx, action));
        continue;
      }
      const effect =
        action.type === "add_labels" || action.type === "remove_labels"
          ? await applyLabelsAction(tx, ctx, action)
          : action.type === "add_assignees" || action.type === "remove_assignees"
            ? await applyAssigneesAction(tx, ctx, action)
            : action.type === "set_due_date" || action.type === "clear_due_date"
              ? await applyDueDateAction(tx, ctx, action)
              : action.type === "set_completion"
                ? await applyCompletionAction(tx, ctx, action)
                : action.type === "move_to_list" || action.type === "move_to_top" || action.type === "move_to_bottom"
                  ? await applyMoveAction(tx, ctx, action)
                  : action.type === "populate_custom_field"
                    ? await applyPopulateCustomFieldAction(tx, ctx, action)
                    : action.type === "post_comment"
                      ? await applyPostCommentAction(tx, ctx, action)
                      : action.type === "call_webhook"
                        ? await applyCallWebhookAction(tx, ctx, action)
                        : null;
      if (effect) effects.push(effect);
    } catch (err) {
      // Name the action in the run row; the caller unwraps so callers still see the real error.
      throw err instanceof AutomationActionError ? err : new AutomationActionError(storedAction.type, err);
    }
  }
  return { effects };
}

async function applyAutomationActionsAndRecordStats(tx: Tx, automationId: string, ctx: AutomationRunContext, actions: AutomationAction[]): Promise<AutomationEffects> {
  // Keep graph locks ahead of quota/stat writes: completion-triggered and scheduled automations
  // must acquire these shared locks in the same order.
  await lockWorkspaceRelations(tx as TxOnly, ctx.workspaceId);
  // Reaching the free monthly quota suppresses automation effects without blocking the card change
  // that triggered them. Paid, trial, and self-hosted organisations always claim successfully.
  if (!await claimAutomationExecution(ctx.clientId, tx, ctx.fireDate)) return EMPTY_EFFECTS;
  try {
    const result = await applyAutomationActions(tx, ctx, actions);
    await recordAutomationRunStats(tx, automationId, result.effects.length > 0 ? "effectful" : "noop", { cardId: ctx.card.id, actionType: actions[0]?.type ?? null });
    return result;
  } catch (err) {
    const actionType = err instanceof AutomationActionError ? err.actionType : actions[0]?.type ?? null;
    const cause = err instanceof AutomationActionError ? err.cause : err;
    await recordAutomationFailureStats(automationId, { cardId: ctx.card.id, actionType }, cause);
    throw cause;
  }
}

/**
 * The shared tail of every trigger runner.
 *
 * Each runner differs only in how it selects the automations that fired; from there the work is
 * identical — load those automations' actions, snapshot the card once as the run context, and
 * apply each automation's actions in authored order. Keeping it in one place is what stops the
 * five copies drifting: they already had, and the loop variable in one of them was renamed
 * because the others shadowed the imported `automationActions` table.
 *
 * `cardGate` covers the one real difference. The card is re-read inside the transaction rather
 * than passed in, so an automation always sees the row as committed by the mutation that
 * triggered it — `card_marked_complete` uses that to confirm the card really is complete.
 */
async function applyTriggeredAutomations(
  tx: Tx,
  rows: (typeof automations.$inferSelect)[],
  opts: { cardId: string; boardId: string; workspaceId: string; clientId: string; triggerActorId?: string | null; handoffActorId?: string | null; schedule?: AutomationRunContext["schedule"] },
  cardGate: (card: typeof cards.$inferSelect) => boolean = () => true,
): Promise<AutomationEffects> {
  const actions = await tx
    .select()
    .from(automationActions)
    .where(inArray(automationActions.automationId, rows.map((row) => row.id)))
    .orderBy(asc(automationActions.position));
  const actionsByAutomation = new Map<string, AutomationAction[]>();
  for (const action of actions) {
    const list = actionsByAutomation.get(action.automationId);
    if (list) list.push(action);
    else actionsByAutomation.set(action.automationId, [action]);
  }
  const [card] = await tx.select().from(cards).where(eq(cards.id, opts.cardId)).limit(1);
  if (!card || !cardGate(card)) return EMPTY_EFFECTS;
  const ctx: AutomationRunContext = {
    card,
    boardId: opts.boardId,
    workspaceId: opts.workspaceId,
    clientId: opts.clientId,
    fireDateLocalDate: localDateInTimezone(new Date(), card.dueDateTimezone || "UTC"),
    fireDate: new Date(),
    triggerActorId: opts.triggerActorId,
    handoffActorId: opts.handoffActorId,
    ...(opts.schedule && { schedule: opts.schedule }),
  };
  const effects: AutomationEffect[] = [];
  for (const automation of rows) {
    const actionsForAutomation = actionsByAutomation.get(automation.id);
    if (!actionsForAutomation?.length) continue;
    const result = await applyAutomationActionsAndRecordStats(tx, automation.id, ctx, actionsForAutomation);
    effects.push(...result.effects);
  }
  return { effects };
}

/**
 * Enabled, unarchived automations of one workspace in authored order, narrowed by trigger conditions.
 * Every event-driven runner starts from this query so the enabled/archived gate cannot drift.
 */
function enabledAutomationsFor(tx: Tx, workspaceId: string, ...triggerConditions: (SQL | undefined)[]) {
  return tx
    .select()
    .from(automations)
    .where(and(
      eq(automations.workspaceId, workspaceId),
      eq(automations.enabled, true),
      isNull(automations.archivedAt),
      ...triggerConditions,
    ))
    .orderBy(asc(automations.position));
}

export async function runListEntryAutomations(
  tx: Tx,
  opts: { cardId: string; listId: string; boardId: string; workspaceId: string; clientId: string; trigger: "create" | "move"; triggerActorId?: string | null },
): Promise<AutomationEffects> {
  const triggerColumn = opts.trigger === "create" ? automations.applyOnCreate : automations.applyOnMove;
  const rows = await enabledAutomationsFor(tx, opts.workspaceId,
    eq(automations.triggerType, "card_enters_list"),
    eq(automations.triggerListId, opts.listId),
    eq(triggerColumn, true),
  );
  if (rows.length === 0) return EMPTY_EFFECTS;
  return applyTriggeredAutomations(tx, rows, opts);
}

/**
 * Whether any enabled rule could fire for a card moving from `fromListId` to `toListId`: the same
 * match as {@link runCardMoveAutomations}, as one existence probe. Bulk movers use it to take a
 * batched write path only when no rule can observe the intermediate states between cards.
 */
export async function hasCardMoveAutomations(tx: Tx, workspaceId: string, fromListId: string, toListId: string): Promise<boolean> {
  if (fromListId === toListId) return false;
  const [row] = await tx
    .select({ id: automations.id })
    .from(automations)
    .where(and(
      eq(automations.workspaceId, workspaceId),
      eq(automations.enabled, true),
      isNull(automations.archivedAt),
      or(
        and(eq(automations.triggerType, "card_enters_list"), eq(automations.triggerListId, toListId), eq(automations.applyOnMove, true)),
        and(eq(automations.triggerType, "card_leaves_list"), eq(automations.triggerListId, fromListId)),
      ),
    ))
    .limit(1);
  return row !== undefined;
}

export async function runCardMoveAutomations(
  tx: Tx,
  opts: { cardId: string; fromListId: string; toListId: string; boardId: string; workspaceId: string; clientId: string; triggerActorId?: string | null },
): Promise<AutomationEffects> {
  if (opts.fromListId === opts.toListId) return EMPTY_EFFECTS;
  // Entry and exit rules share one ordered query so a single card move respects the workspace's
  // authored automation order even when both sides of the transition have matching rules.
  const rows = await enabledAutomationsFor(tx, opts.workspaceId,
    or(
      and(
        eq(automations.triggerType, "card_enters_list"),
        eq(automations.triggerListId, opts.toListId),
        eq(automations.applyOnMove, true),
      ),
      and(
        eq(automations.triggerType, "card_leaves_list"),
        eq(automations.triggerListId, opts.fromListId),
      ),
    ),
  );
  if (rows.length === 0) return EMPTY_EFFECTS;
  return applyTriggeredAutomations(tx, rows, opts);
}

function customFieldTriggerMatches(
  trigger: AutomationTriggerCustomFieldValue,
  value: Partial<CardCustomFieldValue> | null | undefined,
): boolean {
  // An absent checkbox row is the product's visible unchecked/No state. Treat it as false so
  // clearing a checked box can cross a configured `false` boundary, while creating an explicit
  // false row from the same visible state remains a no-op for trigger purposes.
  if (trigger.kind === "checkbox") return (value?.valueCheckbox ?? false) === trigger.checked;
  if (!value) return false;
  if (trigger.kind === "text") return value.valueText === trigger.text;
  if (trigger.kind === "number") return value.valueNumber !== null && value.valueNumber !== undefined && Number(value.valueNumber) === trigger.number;
  if (trigger.kind === "date") return value.valueDate === trigger.date;
  if (trigger.kind === "url") return value.valueUrl === trigger.url;
  if (trigger.kind === "select") return value.valueOptionIds?.includes(trigger.optionId) ?? false;
  return value.valueUserIds?.includes(trigger.userId) ?? false;
}

export async function runCustomFieldValueChangedAutomations(
  tx: Tx,
  opts: {
    cardId: string;
    fieldId: string;
    previousValue: Partial<CardCustomFieldValue> | null | undefined;
    currentValue: Partial<CardCustomFieldValue> | null | undefined;
    boardId: string;
    workspaceId: string;
    clientId: string;
    triggerActorId?: string | null;
  },
): Promise<AutomationEffects> {
  const rows = (await enabledAutomationsFor(tx, opts.workspaceId,
    eq(automations.triggerType, "custom_field_value_changed"),
    eq(automations.triggerCustomFieldId, opts.fieldId),
  ))
    .filter((automation) => automation.triggerCustomFieldValue
      && !customFieldTriggerMatches(automation.triggerCustomFieldValue, opts.previousValue)
      && customFieldTriggerMatches(automation.triggerCustomFieldValue, opts.currentValue));
  if (rows.length === 0) return EMPTY_EFFECTS;
  return applyTriggeredAutomations(tx, rows, opts);
}

export async function runChecklistCompletionAutomations(
  tx: Tx,
  opts: { cardId: string; boardId: string; workspaceId: string; clientId: string; triggerActorId?: string | null },
): Promise<AutomationEffects> {
  const rows = await enabledAutomationsFor(tx, opts.workspaceId,
    eq(automations.triggerType, "all_checklist_items_complete"),
  );
  if (rows.length === 0) return EMPTY_EFFECTS;

  const items = await tx
    .select({ completedAt: cardChecklistItems.completedAt })
    .from(cardChecklistItems)
    .innerJoin(cardChecklists, eq(cardChecklists.id, cardChecklistItems.checklistId))
    // This trigger follows the card-level checklist progress rule. Nested checklist items belong
    // to an item's detail and must not block or fire the card's top-level completion automation.
    .where(and(eq(cardChecklists.cardId, opts.cardId), isNull(cardChecklists.parentItemId)));
  if (items.length === 0 || items.some((item) => !item.completedAt)) return EMPTY_EFFECTS;

  return applyTriggeredAutomations(tx, rows, opts);
}

export async function runCardMarkedCompleteAutomations(
  tx: Tx,
  opts: { cardId: string; boardId: string; workspaceId: string; clientId: string; triggerActorId?: string | null },
): Promise<AutomationEffects> {
  // This runner is called only by user/API completion routes. Completion performed
  // inside an automation action must not recursively trigger more automations.
  const rows = await enabledAutomationsFor(tx, opts.workspaceId,
    eq(automations.triggerType, "card_marked_complete"),
  );
  if (rows.length === 0) return EMPTY_EFFECTS;

  return applyTriggeredAutomations(tx, rows, opts, (card) => card.completedAt !== null);
}

// One dependent runs at most once per transaction, even if actions reopen or complete other cards.
// This permits useful dependency chains without recursive automation loops.
const unblockedRuns = new WeakMap<Tx, Set<string>>();

export async function runCardUnblockedAutomations(
  tx: Tx,
  opts: { handoffs: readonly DependencyHandoff[]; workspaceId: string; clientId: string; triggerActorId?: string | null; handoffActorId?: string | null },
): Promise<AutomationEffects> {
  if (opts.handoffs.length === 0) return EMPTY_EFFECTS;
  // A hosted downgrade hides boards without archiving their cards. Their retained graph must not
  // run rules or publish active-work transitions while direct access to those boards is disabled.
  const activeBoards = new Set((await tx.select({ id: boards.id }).from(boards).where(and(
    inArray(boards.id, opts.handoffs.map(({ dependent }) => dependent.boardId)), isNull(boards.archivedAt),
  ))).map((board) => board.id));
  const rows = await enabledAutomationsFor(tx, opts.workspaceId, eq(automations.triggerType, "card_unblocked"));
  const visited = unblockedRuns.get(tx) ?? new Set<string>();
  unblockedRuns.set(tx, visited);
  const effects: AutomationEffect[] = [];
  for (const { dependent } of opts.handoffs) {
    if (!activeBoards.has(dependent.boardId) || visited.has(dependent.id)) continue;
    visited.add(dependent.id);
    await recordDependencyTransition(tx, dependent, opts.clientId, "unblocked", 0);
    if (!rows.length) continue;
    const result = await applyTriggeredAutomations(tx, rows, {
      cardId: dependent.id,
      boardId: dependent.boardId,
      workspaceId: opts.workspaceId,
      clientId: opts.clientId,
      triggerActorId: opts.triggerActorId,
      handoffActorId: opts.handoffActorId,
    }, (card) => !card.completedAt && !card.archivedAt);
    effects.push(...result.effects);
  }
  return { effects };
}

const blockedRuns = new WeakMap<Tx, Set<string>>();

/**
 * Candidates were ready before the write; only a zero-to-positive boundary fires. Pass `blocker`
 * when the boundary comes from reopening or restoring that card: each newly blocked dependent then
 * gets a `blockers:reopened` handoff (feed row plus "blocked again" notification). Adding a relation
 * passes none, because `notifyDependencyAdded` tells both sides about that itself.
 */
export async function runCardBlockedAutomations(
  tx: Tx,
  opts: {
    cardIds: readonly string[]; workspaceId: string; clientId: string; triggerActorId?: string | null;
    blocker?: DependencyHandoff["blocker"];
    /** Who the "blocked again" handoff is attributed to; `null` records it as Kanera's. Defaults to the trigger actor. */
    handoffActorId?: string | null;
  },
): Promise<AutomationEffects & { handoffs: DependencyHandoff[] }> {
  if (!opts.cardIds.length) return { ...EMPTY_EFFECTS, handoffs: [] };
  const counts = await blockedByCounts(tx, opts.cardIds);
  const candidates = await tx.select({ card: cards }).from(cards).innerJoin(boards, eq(boards.id, cards.boardId))
    .where(and(inArray(cards.id, [...opts.cardIds]), eq(cards.workspaceId, opts.workspaceId), isNull(cards.completedAt), isNull(cards.archivedAt), isNull(boards.archivedAt)));
  const rows = await enabledAutomationsFor(tx, opts.workspaceId, eq(automations.triggerType, "card_blocked"));
  // Both directions have their own guard: a chain can block and then unblock a card once each.
  const visited = blockedRuns.get(tx) ?? new Set<string>();
  blockedRuns.set(tx, visited);
  const effects: AutomationEffect[] = [];
  const handoffs: DependencyHandoff[] = [];
  for (const { card } of candidates) {
    const count = counts.get(card.id) ?? 0;
    if (!count || visited.has(card.id)) continue;
    visited.add(card.id);
    await recordDependencyTransition(tx, card, opts.clientId, "blocked", count);
    // Recorded before the automations so the dependent's feed reads "blocked again" first.
    if (opts.blocker) handoffs.push(...await recordBlockersReopened(tx as TxOnly, { dependents: [card], blocker: opts.blocker, actorId: opts.handoffActorId === undefined ? opts.triggerActorId ?? null : opts.handoffActorId }));
    if (!rows.length) continue;
    const result = await applyTriggeredAutomations(tx, rows, {
      cardId: card.id, boardId: card.boardId, workspaceId: opts.workspaceId,
      clientId: opts.clientId, triggerActorId: opts.triggerActorId, handoffActorId: opts.handoffActorId,
    }, (current) => !current.completedAt && !current.archivedAt);
    effects.push(...result.effects);
  }
  return { effects, handoffs };
}

/**
 * Fires the scheduling triggers for one boundary the engine reported (see schedule-events.ts).
 * `scheduling_conflict_appears` mirrors `schedule.conflict_detected`, `critical_path_slips` mirrors
 * `schedule.critical_path_slipped`; the latch that decides both lives in the recheck sweep, so this
 * runner has no visited-set of its own. Like every system-driven run there is no trigger actor.
 */
async function runScheduleBoundaryAutomations(tx: Tx, boundary: ScheduleBoundary, request: ScheduleRecheckRequest): Promise<AutomationEffects> {
  const trigger: AutomationTriggerType | null = boundary.transition.name === "schedule.conflict_detected" ? "scheduling_conflict_appears"
    : boundary.transition.name === "schedule.critical_path_slipped" ? "critical_path_slips"
    : null;
  if (!trigger) return EMPTY_EFFECTS;
  const rows = await enabledAutomationsFor(tx, request.workspaceId, eq(automations.triggerType, trigger));
  if (!rows.length) return EMPTY_EFFECTS;
  // A comment is persisted for everyone who can read the dependent, including future members.
  // Never copy cross-board identities into it; assigned-only boards cannot safely name siblings.
  const [restrictedMember] = boundary.blocker?.boardId === boundary.card.boardId
    ? await tx.select({ id: boardMembers.userId }).from(boardMembers)
      .where(and(eq(boardMembers.boardId, boundary.card.boardId), eq(boardMembers.assignedItemsOnly, true))).limit(1)
    : [true];
  const safeBlocker = boundary.blocker?.boardId === boundary.card.boardId && !restrictedMember ? boundary.blocker : undefined;
  const schedule = boundary.transition.name === "schedule.conflict_detected"
    ? { blocker: safeBlocker ? `${safeBlocker.key} ${safeBlocker.title}` : "", days: boundary.transition.days }
    : { blocker: "", days: boundary.transition.name === "schedule.critical_path_slipped" ? boundary.transition.days : 0 };
  return applyTriggeredAutomations(tx, rows, {
    cardId: boundary.card.id, boardId: boundary.card.boardId, workspaceId: request.workspaceId, clientId: request.clientId, schedule,
  }, (current) => !current.completedAt && !current.archivedAt);
}

/** Boards evaluated per sweep run; the scheduler reruns at once while the queue is this full. */
const SCHEDULE_RECHECK_BATCH_SIZE = 25;

/**
 * Drains `schedule_recheck_queue`: for each queued board, recompute its schedule, report the
 * boundaries against the latch (outbox rows for MCP and webhooks, then the scheduling automations),
 * persist the new verdict and answer the request. One board per transaction, so a failing board
 * neither blocks the others nor is answered: it stays queued and the next run retries it.
 */
export async function runScheduleRecheckSweep(log?: FastifyBaseLogger, batchSize = SCHEDULE_RECHECK_BATCH_SIZE): Promise<number> {
  const requests = await pendingScheduleRechecks(db, batchSize);
  let evaluated = 0;
  for (const request of requests) {
    try {
      const outcome = await db.transaction(async (tx) => {
        // Serialised with every write that touches the dependency graph, so the engine never reads
        // a half-written chain and no write can slip between the evaluation and the latch update.
        await lockWorkspaceRelations(tx, request.workspaceId);
        const evaluation = await evaluateBoardSchedule(tx, request.boardId);
        const collected: AutomationEffect[] = [];
        const notices: ScheduleConflictNotice[] = [];
        // Read before this loop writes any activity of its own: the feed rows and automation effects
        // below are system-authored and would otherwise count as a second editor.
        const authors = new Map<string, string | null>();
        for (const boundary of evaluation.boundaries) {
          if (boundary.transition.name !== "schedule.conflict_detected" || !boundary.blocker) continue;
          authors.set(boundary.card.id, await scheduleConflictAuthor(tx, [boundary.card.id, boundary.blocker.id], evaluation.previousEvaluatedAt));
        }
        for (const boundary of evaluation.boundaries) {
          await recordScheduleBoundary(tx, boundary, request.workspaceId, request.clientId);
          // The feed row and notification are written before the boundary's automations run, so a
          // rule that reacts (say, by moving the start) reads as a response to it in the card's feed.
          if (boundary.transition.name === "schedule.conflict_detected" && boundary.blocker) {
            notices.push({
              card: boundary.card,
              blocker: boundary.blocker,
              suppressUserId: authors.get(boundary.card.id) ?? null,
              activity: await recordActivity(tx, {
                boardId: boundary.card.boardId,
                workspaceId: request.workspaceId,
                actorId: null,
                actorKind: "system",
                entityType: "card",
                entityId: boundary.card.id,
                action: ACTIVITY_ACTION.SCHEDULE_CONFLICT,
                payload: { otherCardId: boundary.blocker.id, otherCardKey: boundary.blocker.key, days: boundary.transition.days },
              }),
            });
          }
          const result = await publishAsAutomation(() => runScheduleBoundaryAutomations(tx, boundary, request));
          collected.push(...result.effects);
        }
        await evaluation.commit();
        await finishScheduleRecheck(tx, request);
        return { effects: { effects: collected }, notices };
      });
      evaluated += 1;
      if (outcome.notices.length > 0) {
        await notifyScheduleConflicts({ notices: outcome.notices, webOrigin: env.WEB_ORIGIN })
          .catch((err: unknown) => log?.error({ err, boardId: request.boardId }, "schedule conflict notifications failed"));
      }
      if (outcome.effects.effects.length > 0) await emitAutomationEffects(outcome.effects);
    } catch (err) {
      log?.error({ err, boardId: request.boardId }, "schedule recheck failed");
    }
  }
  return evaluated;
}

export async function runCardAssignedAutomations(
  tx: Tx,
  opts: { cardId: string; addedUserIds: string[]; boardId: string; workspaceId: string; clientId: string; triggerActorId?: string | null },
): Promise<AutomationEffects> {
  const addedUserIdSet = new Set(opts.addedUserIds);
  if (addedUserIdSet.size === 0) return EMPTY_EFFECTS;
  const rows = (await enabledAutomationsFor(tx, opts.workspaceId,
    eq(automations.triggerType, "card_assigned_to_user"),
  ))
    .filter((automation) => (automation.triggerUserIds ?? []).some((userId) => addedUserIdSet.has(userId)));
  if (rows.length === 0) return EMPTY_EFFECTS;

  return applyTriggeredAutomations(tx, rows, opts);
}

export async function runCardLabelSetAutomations(
  tx: Tx,
  opts: { cardId: string; addedLabelIds: string[]; boardId: string; workspaceId: string; clientId: string; triggerActorId?: string | null },
): Promise<AutomationEffects> {
  const addedLabelIdSet = new Set(opts.addedLabelIds);
  if (addedLabelIdSet.size === 0) return EMPTY_EFFECTS;
  const rows = await enabledAutomationsFor(tx, opts.workspaceId,
    eq(automations.triggerType, "card_label_set"),
    inArray(automations.triggerLabelId, Array.from(addedLabelIdSet)),
  );
  if (rows.length === 0) return EMPTY_EFFECTS;

  return applyTriggeredAutomations(tx, rows, opts);
}

/**
 * Every rule a new card can set off, in the order they apply. Values given at creation fire the same
 * rules as setting them afterwards, so store them all first: each rule then sees the full card.
 */
export async function runCreatedCardAutomations(tx: Tx, { listId, fieldValues, assigneeIds, labelIds, ...opts }: {
  cardId: string;
  listId: string;
  boardId: string;
  workspaceId: string;
  clientId: string;
  triggerActorId: string | null;
  fieldValues: (typeof cardCustomFieldValues.$inferSelect)[];
  assigneeIds: string[];
  labelIds: string[];
}): Promise<AutomationEffects> {
  const effects: AutomationEffect[] = [];
  for (const value of fieldValues) {
    effects.push(...(await runCustomFieldValueChangedAutomations(tx, { ...opts, fieldId: value.fieldId, previousValue: undefined, currentValue: value })).effects);
  }
  effects.push(...(await runListEntryAutomations(tx, { ...opts, listId, trigger: "create" })).effects);
  effects.push(...(await runCardAssignedAutomations(tx, { ...opts, addedUserIds: assigneeIds })).effects);
  effects.push(...(await runCardLabelSetAutomations(tx, { ...opts, addedLabelIds: labelIds })).effects);
  return { effects };
}

/** Effects emit after commit, outside any request, so they queue mail on the shared pool. */
function automationMailer() {
  return createMailer({
    db,
    resolveSmtpConfig,
    webOrigin: env.WEB_ORIGIN,
    log: { info() { }, error() { }, warn() { }, debug() { } } as never,
  });
}

export async function emitDependencyHandoffs(handoffs: readonly DependencyHandoff[]): Promise<void> {
  await notifyDependencyHandoffs({ handoffs, mailer: automationMailer(), webOrigin: env.WEB_ORIGIN })
    .catch((err: unknown) => console.warn("blockers-cleared notifications failed", { err }));
}

export function emitAutomationEffects(effects: AutomationEffects): Promise<void> {
  // Outbox rows from these emits are attributed to the automation, not the triggering credential.
  return publishAsAutomation(() => emitAutomationEffectsInScope(effects));
}

async function emitAutomationEffectsInScope(effects: AutomationEffects): Promise<void> {
  for (const effect of effects.effects) {
    // Awaits here preserve authored automation effect order in the durable outbox/webhook replay.
    // emitToBoard/emitActivityFeedItem still log publish failures and resolve, so realtime remains fail-open.
    // Labels, assignees and list are shown by related cards' Dependencies sections, which must
    // re-read them like the routes do (emitRelationNeighboursChanged).
    if (effect.type === "labelsSet") {
      await emitToBoard(effect.boardId, SERVER_EVENTS.CARD_LABELS_SET, { boardId: effect.boardId, cardId: effect.cardId, labelIds: effect.labelIds });
      await emitActivityFeedItem(effect.boardId, effect.cardId, effect.activity, { suppressNotificationUserId: effect.suppressNotificationUserId });
      await emitRelationNeighboursChanged([effect.cardId]);
    } else if (effect.type === "assigneesSet") {
      await emitToBoard(effect.boardId, SERVER_EVENTS.CARD_ASSIGNEES_SET, { boardId: effect.boardId, cardId: effect.cardId, assigneeIds: effect.assigneeIds });
      await emitActivityFeedItem(effect.boardId, effect.cardId, effect.activity, { suppressNotificationUserId: effect.suppressNotificationUserId });
      await emitRelationNeighboursChanged([effect.cardId]);
      // A remove_assignees automation drops a queued card out of the target's live "Up next" queue
      // (and add_assignees can restore a dormant entry) without touching card_priorities rows.
      await invalidateQueuesForCards([effect.cardId]);
      if (effect.addedAssigneeIds?.length) {
        await autoQueueCards({ cardIds: [effect.cardId], userIds: effect.addedAssigneeIds, actorId: effect.autoQueueActorId ?? null });
      }
    } else if (effect.type === "checklistCreated") {
      await emitToBoard(effect.boardId, SERVER_EVENTS.CARD_CHECKLIST_CREATED, { boardId: effect.boardId, cardId: effect.cardId, checklist: effect.checklist });
      await emitActivityFeedItem(effect.boardId, effect.cardId, effect.activity, { suppressNotificationUserId: effect.suppressNotificationUserId });
    } else if (effect.type === "customFieldValueSet") {
      await emitToBoard(effect.boardId, SERVER_EVENTS.CARD_CUSTOM_FIELD_VALUE_SET, {
        boardId: effect.boardId,
        cardId: effect.cardId,
        fieldId: effect.fieldId,
        ...effect.value,
      });
      await emitActivityFeedItem(effect.boardId, effect.cardId, effect.activity, { suppressNotificationUserId: effect.suppressNotificationUserId });
    } else if (effect.type === "commentCreated") {
      // Same pair the comment route emits. Mentions, comment emails, and watcher notifications are
      // deliberately not fanned out: an automation comment is informational and system-authored,
      // and the recordActivity row already exists for audit.
      await emitToBoard(effect.boardId, SERVER_EVENTS.COMMENT_CREATED, { boardId: effect.boardId, cardId: effect.cardId, comment: effect.comment });
      await emitToBoard(effect.boardId, SERVER_EVENTS.CARD_FEED_ITEM_CREATED, { boardId: effect.boardId, cardId: effect.cardId, item: { type: "comment", data: effect.comment } });
    } else if (effect.type === "webhookCalled") {
      // Durable outbox publish; the webhook enqueue step routes this to effect.endpointId only.
      await emitToBoard(effect.boardId, SERVER_EVENTS.AUTOMATION_WEBHOOK_CALLED, {
        boardId: effect.boardId,
        cardId: effect.cardId,
        automationId: effect.automationId,
        endpointId: effect.endpointId,
        card: effect.card,
        list: effect.list,
      });
    } else if (effect.type === "cardUpdated") {
      await emitToBoard(effect.boardId, SERVER_EVENTS.CARD_UPDATED, { boardId: effect.boardId, card: effect.card });
      await emitActivityFeedItem(effect.boardId, effect.card.id, effect.activity, { notify: effect.notify, suppressNotificationUserId: effect.suppressNotificationUserId });
      // An automation completing the card silently drops it from any "Up next" queue holding it —
      // the same fanout the completion routes owe (see card-priority-invalidation.ts).
      if (effect.queueLifecycleChanged) await invalidateQueuesForCards([effect.card.id]);
      if (effect.dueDateSet) await autoQueueCards({ cardIds: [effect.card.id], actorId: effect.autoQueueActorId ?? null });
      if (effect.clearedReminders) emitClearedCardReminders(effect.clearedReminders);
      if (effect.dependentEffects) await emitAutomationEffects(effect.dependentEffects);
      if (effect.completionClientId) await emitDependentsChanged([effect.card.id], effect.completionClientId);
      if (effect.handoffs?.length) {
        await notifyDependencyHandoffs({ handoffs: effect.handoffs, mailer: automationMailer(), webOrigin: env.WEB_ORIGIN })
          .catch((err: unknown) => console.warn("blockers-cleared notifications failed", { cardId: effect.card.id, err }));
      }
    } else {
      if (effect.rebalancedPositions) {
        await emitCardRebalancedByBoard(effect.toListId, effect.rebalancedPositions);
      }
      await emitToBoard(effect.boardId, SERVER_EVENTS.CARD_MOVED, {
        boardId: effect.boardId,
        cardId: effect.cardId,
        fromListId: effect.fromListId,
        toListId: effect.toListId,
        position: effect.position,
        prevPosition: effect.prevPosition,
        ...effect.clock,
      });
      if (effect.activity) await emitActivityFeedItem(effect.boardId, effect.cardId, effect.activity, { suppressNotificationUserId: effect.suppressNotificationUserId });
      await emitRelationNeighboursChanged([effect.cardId]);
    }
  }
}

// Cards are paged through in keyset batches of this size rather than a single capped
// query, so every overdue candidate is eventually processed regardless of backlog size.
const DUE_DATE_SWEEP_BATCH_SIZE = 500;

interface ScheduledWorkspaceAutomation {
  automation: Automation;
  actions: AutomationAction[];
}

/**
 * Loader for the per-workspace automation cache the scheduled sweeps share. One workspace can own
 * many candidate cards spanning several batches and its automation set is bounded by
 * AUTOMATION_LIMIT, so each workspace is loaded once; a workspace with no matching automations is
 * cached as [] to avoid re-querying it.
 */
function ensureWorkspacesLoadedFor(
  triggerType: AutomationTriggerType,
  automationsByWorkspace: Map<string, ScheduledWorkspaceAutomation[]>,
): (workspaceIds: string[]) => Promise<void> {
  return async (workspaceIds) => {
    const missing = workspaceIds.filter((id) => !automationsByWorkspace.has(id));
    if (missing.length === 0) return;
    for (const id of missing) automationsByWorkspace.set(id, []);
    const scheduled = await db
      .select()
      .from(automations)
      .where(and(
        inArray(automations.workspaceId, missing),
        eq(automations.enabled, true),
        isNull(automations.archivedAt),
        eq(automations.triggerType, triggerType),
      ))
      .orderBy(asc(automations.workspaceId), asc(automations.position));
    if (scheduled.length === 0) return;
    const actions = await db
      .select()
      .from(automationActions)
      .where(inArray(automationActions.automationId, scheduled.map((automation) => automation.id)))
      .orderBy(asc(automationActions.position));
    const actionsByAutomation = new Map<string, AutomationAction[]>();
    for (const action of actions) {
      const list = actionsByAutomation.get(action.automationId);
      if (list) list.push(action);
      else actionsByAutomation.set(action.automationId, [action]);
    }
    for (const automation of scheduled) {
      automationsByWorkspace.get(automation.workspaceId)!.push({ automation, actions: actionsByAutomation.get(automation.id) ?? [] });
    }
  };
}

interface DueDateCandidate {
  card: Card;
  workspaceId: string;
  clientId: string;
}

export async function runDueDateAutomationSweep(
  log?: FastifyBaseLogger,
  now = new Date(),
  batchSize = DUE_DATE_SWEEP_BATCH_SIZE,
): Promise<number> {
  // Broad SQL prefilter: include tomorrow in UTC so timezone-specific due-date
  // boundaries are decided by isDueDateOverdue without starving overdue cards.
  const cutoffLocalDate = addDays(localDateInTimezone(now, "UTC"), 1);

  const automationsByWorkspace = new Map<string, ScheduledWorkspaceAutomation[]>();
  const ensureWorkspacesLoaded = ensureWorkspacesLoadedFor("due_date_arrives", automationsByWorkspace);

  // A set_due_date action can push a card's due date forward, moving it ahead of the
  // keyset cursor so it would otherwise reappear in a later batch. Tracking handled
  // cards keeps each card processed at most once per sweep (the prior snapshot semantics).
  const seen = new Set<string>();
  let ran = 0;
  let cursorDate: string | null = null;
  let cursorId: string | null = null;

  for (;;) {
    // Keyset pagination over (due_date_local_date, id) — exactly the column order of
    // cards_active_incomplete_due_date_idx, so each batch is an index range scan with
    // no growing OFFSET cost.
    const afterCursor: SQL | undefined = cursorDate !== null && cursorId !== null
      ? sql`(${cards.dueDateLocalDate}, ${cards.id}) > (${cursorDate}::date, ${cursorId}::uuid)`
      : undefined;
    const candidates: DueDateCandidate[] = await db
      .select({
        card: cards,
        workspaceId: lists.workspaceId,
        clientId: workspaces.clientId,
      })
      .from(cards)
      .innerJoin(lists, eq(lists.id, cards.listId))
      .innerJoin(boards, eq(boards.id, cards.boardId))
      .innerJoin(workspaces, eq(workspaces.id, lists.workspaceId))
      .where(and(
        isNull(cards.archivedAt),
        isNull(cards.completedAt),
        isNull(lists.archivedAt),
        isNull(boards.archivedAt),
        sql`${cards.dueDateLocalDate} is not null`,
        sql`${cards.dueDateLocalDate} <= ${cutoffLocalDate}`,
        afterCursor,
        sql`exists (
          select 1 from automation a
          inner join automation_action aa on aa.automation_id = a.id
          where a.workspace_id = ${lists.workspaceId}
            and a.enabled = true
            and a.archived_at is null
            and a.trigger_type = 'due_date_arrives'
        )`,
      ))
      .orderBy(asc(cards.dueDateLocalDate), asc(cards.id))
      .limit(batchSize);
    if (candidates.length === 0) break;

    // Advance the cursor before any per-card mutation so the next batch resumes after
    // this batch's last row even if actions change due dates mid-sweep.
    const last = candidates[candidates.length - 1]!;
    cursorDate = last.card.dueDateLocalDate;
    cursorId = last.card.id;

    await ensureWorkspacesLoaded(Array.from(new Set(candidates.map((candidate) => candidate.workspaceId))));

    for (const candidate of candidates) {
      if (seen.has(candidate.card.id)) continue;
      seen.add(candidate.card.id);
      if (!isDueDateOverdue(candidate.card, now) || !candidate.card.dueDateLocalDate) continue;
      for (const { automation, actions: automationActions } of automationsByWorkspace.get(candidate.workspaceId) ?? []) {
        if (!automationActions.length) continue;
        try {
          const effects = await db.transaction(async (tx) => {
            const [existing] = await tx
              .select()
              .from(automationDueDateRuns)
              .where(and(eq(automationDueDateRuns.automationId, automation.id), eq(automationDueDateRuns.cardId, candidate.card.id)))
              .limit(1);
            if (existing?.dueDateLocalDate === candidate.card.dueDateLocalDate && existing.triggerDaysBefore === 0) return EMPTY_EFFECTS;
            const [card] = await tx.select().from(cards).where(eq(cards.id, candidate.card.id)).limit(1);
            if (!card?.dueDateLocalDate || !isDueDateOverdue(card, now)) return EMPTY_EFFECTS;
            const result = await applyAutomationActionsAndRecordStats(tx, automation.id, {
              card,
              boardId: card.boardId,
              workspaceId: candidate.workspaceId,
              clientId: candidate.clientId,
              fireDateLocalDate: card.dueDateLocalDate,
              fireDate: now,
            }, automationActions);
            await tx
              .insert(automationDueDateRuns)
              .values({ automationId: automation.id, cardId: card.id, dueDateLocalDate: card.dueDateLocalDate, triggerDaysBefore: 0 })
              .onConflictDoUpdate({
                target: [automationDueDateRuns.automationId, automationDueDateRuns.cardId],
                set: { dueDateLocalDate: card.dueDateLocalDate, triggerDaysBefore: 0, firedAt: new Date() },
              });
            return result;
          });
          if (effects.effects.length > 0) {
            await emitAutomationEffects(effects);
            ran += 1;
          }
        } catch (err) {
          log?.error({ err, automationId: automation.id, cardId: candidate.card.id }, "due date automation failed");
        }
      }
    }

    // A short final page means the index range is exhausted; stop without an extra
    // empty round-trip.
    if (candidates.length < batchSize) break;
  }
  return ran;
}

/**
 * Fires `start_date_arrives` once per card per planned start. A start is a calendar date with no
 * time of day, so it "arrives" at the start of that day in the card's zone (the due-date zone, else
 * the workspace's, else UTC); there is no slot cut-off to wait for, unlike `due_date_arrives`.
 * The latch in automation_start_date_run is keyed on the start date, so a card fires again only
 * when its planned start moves. Same keyset shape as the due-date sweeps, over
 * cards_active_incomplete_start_date_idx.
 */
export async function runStartDateAutomationSweep(
  log?: FastifyBaseLogger,
  now = new Date(),
  batchSize = DUE_DATE_SWEEP_BATCH_SIZE,
): Promise<number> {
  // Broad SQL prefilter in UTC, one day ahead so zones east of UTC are not starved; the exact
  // per-card zone comparison happens below.
  const cutoffLocalDate = addDays(localDateInTimezone(now, "UTC"), 1);

  const automationsByWorkspace = new Map<string, ScheduledWorkspaceAutomation[]>();
  const ensureWorkspacesLoaded = ensureWorkspacesLoadedFor("start_date_arrives", automationsByWorkspace);

  const seen = new Set<string>();
  let ran = 0;
  let cursorDate: string | null = null;
  let cursorId: string | null = null;

  for (;;) {
    const afterCursor: SQL | undefined = cursorDate !== null && cursorId !== null
      ? sql`(${cards.startDateLocalDate}, ${cards.id}) > (${cursorDate}::date, ${cursorId}::uuid)`
      : undefined;
    const candidates: (DueDateCandidate & { workspaceTimeZone: string })[] = await db
      .select({
        card: cards,
        workspaceId: lists.workspaceId,
        clientId: workspaces.clientId,
        workspaceTimeZone: workspaces.timeZone,
      })
      .from(cards)
      .innerJoin(lists, eq(lists.id, cards.listId))
      .innerJoin(boards, eq(boards.id, cards.boardId))
      .innerJoin(workspaces, eq(workspaces.id, lists.workspaceId))
      .where(and(
        isNull(cards.archivedAt),
        isNull(cards.completedAt),
        isNull(lists.archivedAt),
        isNull(boards.archivedAt),
        sql`${cards.startDateLocalDate} is not null`,
        sql`${cards.startDateLocalDate} <= ${cutoffLocalDate}`,
        // Start dates are kept but do not arrive while the timeline is switched off.
        workspaceFeatureEnabledSql("timeline", lists.workspaceId),
        afterCursor,
        sql`exists (
          select 1 from automation a
          inner join automation_action aa on aa.automation_id = a.id
          where a.workspace_id = ${lists.workspaceId}
            and a.enabled = true
            and a.archived_at is null
            and a.trigger_type = 'start_date_arrives'
        )`,
      ))
      .orderBy(asc(cards.startDateLocalDate), asc(cards.id))
      .limit(batchSize);
    if (candidates.length === 0) break;

    const last = candidates[candidates.length - 1]!;
    cursorDate = last.card.startDateLocalDate;
    cursorId = last.card.id;

    await ensureWorkspacesLoaded(Array.from(new Set(candidates.map((candidate) => candidate.workspaceId))));

    for (const candidate of candidates) {
      if (seen.has(candidate.card.id)) continue;
      seen.add(candidate.card.id);
      const zone = candidate.card.dueDateTimezone || candidate.workspaceTimeZone || "UTC";
      const hasArrived = (card: Card) => card.startDateLocalDate !== null && localDateInTimezone(now, zone) >= card.startDateLocalDate;
      if (!hasArrived(candidate.card)) continue;
      for (const { automation, actions: automationActions } of automationsByWorkspace.get(candidate.workspaceId) ?? []) {
        if (!automationActions.length) continue;
        try {
          const effects = await db.transaction(async (tx) => {
            const [existing] = await tx
              .select()
              .from(automationStartDateRuns)
              .where(and(eq(automationStartDateRuns.automationId, automation.id), eq(automationStartDateRuns.cardId, candidate.card.id)))
              .limit(1);
            if (existing?.startDateLocalDate === candidate.card.startDateLocalDate) return EMPTY_EFFECTS;
            // Re-read inside the transaction: an earlier automation in this loop may have moved,
            // completed or archived the card.
            const [card] = await tx.select().from(cards).where(eq(cards.id, candidate.card.id)).limit(1);
            if (!card?.startDateLocalDate || card.archivedAt || card.completedAt || !hasArrived(card)) return EMPTY_EFFECTS;
            const result = await applyAutomationActionsAndRecordStats(tx, automation.id, {
              card,
              boardId: card.boardId,
              workspaceId: candidate.workspaceId,
              clientId: candidate.clientId,
              fireDateLocalDate: card.startDateLocalDate,
              fireDate: now,
            }, automationActions);
            await tx
              .insert(automationStartDateRuns)
              .values({ automationId: automation.id, cardId: card.id, startDateLocalDate: card.startDateLocalDate, firedAt: now })
              .onConflictDoUpdate({
                target: [automationStartDateRuns.automationId, automationStartDateRuns.cardId],
                set: { startDateLocalDate: card.startDateLocalDate, firedAt: now },
              });
            return result;
          });
          if (effects.effects.length > 0) {
            await emitAutomationEffects(effects);
            ran += 1;
          }
        } catch (err) {
          log?.error({ err, automationId: automation.id, cardId: candidate.card.id }, "start date automation failed");
        }
      }
    }

    if (candidates.length < batchSize) break;
  }
  return ran;
}

export async function runDueDateApproachingAutomationSweep(
  log?: FastifyBaseLogger,
  now = new Date(),
  batchSize = DUE_DATE_SWEEP_BATCH_SIZE,
): Promise<number> {
  const broadCutoff = addDays(localDateInTimezone(now, "UTC"), 3651);
  const broadFloor = addDays(localDateInTimezone(now, "UTC"), -1);
  const automationsByWorkspace = new Map<string, ScheduledWorkspaceAutomation[]>();
  const ensureWorkspacesLoaded = ensureWorkspacesLoadedFor("due_date_approaching", automationsByWorkspace);

  let ran = 0;
  let cursorDate: string | null = null;
  let cursorId: string | null = null;
  for (;;) {
    const afterCursor: SQL | undefined = cursorDate && cursorId
      ? sql`(${cards.dueDateLocalDate}, ${cards.id}) > (${cursorDate}::date, ${cursorId}::uuid)`
      : undefined;
    const candidates: DueDateCandidate[] = await db
      .select({ card: cards, workspaceId: lists.workspaceId, clientId: workspaces.clientId })
      .from(cards)
      .innerJoin(lists, eq(lists.id, cards.listId))
      .innerJoin(boards, eq(boards.id, cards.boardId))
      .innerJoin(workspaces, eq(workspaces.id, lists.workspaceId))
      .where(and(
        isNull(cards.archivedAt),
        isNull(cards.completedAt),
        isNull(lists.archivedAt),
        isNull(boards.archivedAt),
        sql`${cards.dueDateLocalDate} is not null`,
        sql`${cards.dueDateLocalDate} > ${broadFloor}`,
        sql`${cards.dueDateLocalDate} <= ${broadCutoff}`,
        afterCursor,
        sql`exists (
          select 1 from automation a
          inner join automation_action aa on aa.automation_id = a.id
          where a.workspace_id = ${lists.workspaceId}
            and a.enabled = true
            and a.archived_at is null
            and a.trigger_type = 'due_date_approaching'
            and not exists (
              select 1 from automation_due_date_run adr
              where adr.automation_id = a.id
                and adr.card_id = ${cards.id}
                and adr.due_date_local_date = ${cards.dueDateLocalDate}::text
                and adr.trigger_days_before = a.trigger_days_before
            )
        )`,
      ))
      .orderBy(asc(cards.dueDateLocalDate), asc(cards.id))
      .limit(batchSize);
    if (candidates.length === 0) break;
    const last = candidates[candidates.length - 1]!;
    cursorDate = last.card.dueDateLocalDate;
    cursorId = last.card.id;
    await ensureWorkspacesLoaded(Array.from(new Set(candidates.map((candidate) => candidate.workspaceId))));

    for (const candidate of candidates) {
      if (!candidate.card.dueDateLocalDate) continue;
      for (const { automation, actions: scheduledActions } of automationsByWorkspace.get(candidate.workspaceId) ?? []) {
        const daysBefore = automation.triggerDaysBefore;
        if (!daysBefore || scheduledActions.length === 0) continue;
        const today = localDateInTimezone(now, candidate.card.dueDateTimezone || "UTC");
        const approachDate = addDays(candidate.card.dueDateLocalDate, -daysBefore);
        if (today < approachDate || today >= candidate.card.dueDateLocalDate) continue;
        try {
          const effects = await db.transaction(async (tx) => {
            // Graph lock before the card row, like every other automation-running transaction: a
            // completion holding the graph lock and waiting for this row would otherwise deadlock.
            await lockWorkspaceRelations(tx as TxOnly, candidate.workspaceId);
            const [card] = await tx.select().from(cards).where(eq(cards.id, candidate.card.id)).for("update").limit(1);
            if (!card?.dueDateLocalDate || card.archivedAt || card.completedAt) return EMPTY_EFFECTS;
            const currentLocalDate = localDateInTimezone(now, card.dueDateTimezone || "UTC");
            const currentApproachDate = addDays(card.dueDateLocalDate, -daysBefore);
            if (currentLocalDate < currentApproachDate || currentLocalDate >= card.dueDateLocalDate) return EMPTY_EFFECTS;
            const [existing] = await tx
              .select()
              .from(automationDueDateRuns)
              .where(and(eq(automationDueDateRuns.automationId, automation.id), eq(automationDueDateRuns.cardId, card.id)))
              .limit(1);
            if (existing?.dueDateLocalDate === card.dueDateLocalDate && existing.triggerDaysBefore === daysBefore) return EMPTY_EFFECTS;
            const result = await applyAutomationActionsAndRecordStats(tx, automation.id, {
              card,
              boardId: card.boardId,
              workspaceId: candidate.workspaceId,
              clientId: candidate.clientId,
              fireDateLocalDate: currentLocalDate,
              fireDate: now,
            }, scheduledActions);
            await tx
              .insert(automationDueDateRuns)
              .values({ automationId: automation.id, cardId: card.id, dueDateLocalDate: card.dueDateLocalDate, triggerDaysBefore: daysBefore, firedAt: now })
              .onConflictDoUpdate({
                target: [automationDueDateRuns.automationId, automationDueDateRuns.cardId],
                set: { dueDateLocalDate: card.dueDateLocalDate, triggerDaysBefore: daysBefore, firedAt: now },
              });
            return result;
          });
          if (effects.effects.length > 0) {
            await emitAutomationEffects(effects);
            ran += 1;
          }
        } catch (err) {
          log?.error({ err, automationId: automation.id, cardId: candidate.card.id }, "due date approaching automation failed");
        }
      }
    }
    if (candidates.length < batchSize) break;
  }
  return ran;
}

const INACTIVITY_SWEEP_BATCH_SIZE = 500;

interface InactivityCandidate {
  card: Card;
  workspaceId: string;
}

/**
 * Fires card_becomes_inactive once for each workspace-specific inactivity boundary.
 *
 * The ledger uses updatedAt + inactiveCardsDays as the event identity. Card activity advances
 * updatedAt, while changing the workspace period moves the boundary; either can therefore create a
 * new event without a persisted "inactive" flag that could drift from the existing derived status.
 */
export async function runInactivityAutomationSweep(
  log?: FastifyBaseLogger,
  now = new Date(),
  batchSize = INACTIVITY_SWEEP_BATCH_SIZE,
): Promise<number> {
  const automationsByWorkspace = new Map<string, ScheduledWorkspaceAutomation[]>();
  const ensureWorkspacesLoaded = ensureWorkspacesLoadedFor("card_becomes_inactive", automationsByWorkspace);

  const seen = new Set<string>();
  let ran = 0;
  let cursorUpdatedAt: Date | null = null;
  let cursorId: string | null = null;

  for (;;) {
    const afterCursor: SQL | undefined = cursorUpdatedAt && cursorId
      ? sql`(${cards.updatedAt}, ${cards.id}) > (${cursorUpdatedAt}, ${cursorId}::uuid)`
      : undefined;
    const candidates: InactivityCandidate[] = await db
      .select({
        card: cards,
        workspaceId: workspaces.id,
      })
      .from(cards)
      .innerJoin(lists, eq(lists.id, cards.listId))
      .innerJoin(boards, eq(boards.id, cards.boardId))
      .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
      .where(and(
        isNull(cards.archivedAt),
        isNull(cards.completedAt),
        isNull(lists.archivedAt),
        isNull(boards.archivedAt),
        // The explicit cast keeps PostgreSQL from inferring the bound Date as an interval merely
        // because it appears on the left side of subtraction.
        sql`${cards.updatedAt} <= ${now}::timestamptz - make_interval(days => ${workspaces.inactiveCardsDays})`,
        afterCursor,
        sql`exists (
          select 1 from automation a
          inner join automation_action aa on aa.automation_id = a.id
          where a.workspace_id = ${workspaces.id}
            and a.enabled = true
            and a.archived_at is null
            and a.trigger_type = 'card_becomes_inactive'
            and not exists (
              select 1 from automation_inactive_run air
              where air.automation_id = a.id
                and air.card_id = ${cards.id}
                and air.inactive_at = ${cards.updatedAt} + make_interval(days => ${workspaces.inactiveCardsDays})
            )
        )`,
      ))
      .orderBy(asc(cards.updatedAt), asc(cards.id))
      .limit(batchSize);
    if (candidates.length === 0) break;

    const last = candidates[candidates.length - 1]!;
    cursorUpdatedAt = last.card.updatedAt;
    cursorId = last.card.id;
    await ensureWorkspacesLoaded(Array.from(new Set(candidates.map((candidate) => candidate.workspaceId))));

    for (const candidate of candidates) {
      if (seen.has(candidate.card.id)) continue;
      seen.add(candidate.card.id);
      for (const { automation, actions: inactiveActions } of automationsByWorkspace.get(candidate.workspaceId) ?? []) {
        if (!inactiveActions.length) continue;
        try {
          const effects = await db.transaction(async (tx) => {
            // Serialize the boundary check with both user edits and sibling inactivity rules. An
            // earlier rule may make the card active again, in which case later rules must not fire.
            // Graph lock first (see the due-date sweep).
            await lockWorkspaceRelations(tx as TxOnly, candidate.workspaceId);
            const [card] = await tx.select().from(cards).where(eq(cards.id, candidate.card.id)).for("update").limit(1);
            if (!card || card.archivedAt || card.completedAt) return EMPTY_EFFECTS;
            const [workspace] = await tx
              .select({ inactiveCardsDays: workspaces.inactiveCardsDays, clientId: workspaces.clientId })
              .from(workspaces)
              .where(eq(workspaces.id, candidate.workspaceId))
              .limit(1);
            if (!workspace) return EMPTY_EFFECTS;
            const inactiveAt = new Date(card.updatedAt.getTime() + workspace.inactiveCardsDays * 24 * 60 * 60 * 1000);
            if (inactiveAt.getTime() > now.getTime()) return EMPTY_EFFECTS;
            const [existing] = await tx
              .select({ inactiveAt: automationInactiveRuns.inactiveAt })
              .from(automationInactiveRuns)
              .where(and(eq(automationInactiveRuns.automationId, automation.id), eq(automationInactiveRuns.cardId, card.id)))
              .limit(1);
            if (existing?.inactiveAt.getTime() === inactiveAt.getTime()) return EMPTY_EFFECTS;
            const result = await applyAutomationActionsAndRecordStats(tx, automation.id, {
              card,
              boardId: card.boardId,
              workspaceId: candidate.workspaceId,
              clientId: workspace.clientId,
              fireDateLocalDate: localDateInTimezone(now, card.dueDateTimezone || "UTC"),
              fireDate: now,
            }, inactiveActions);
            await tx
              .insert(automationInactiveRuns)
              .values({ automationId: automation.id, cardId: card.id, inactiveAt, firedAt: now })
              .onConflictDoUpdate({
                target: [automationInactiveRuns.automationId, automationInactiveRuns.cardId],
                set: { inactiveAt, firedAt: now },
              });
            return result;
          });
          if (effects.effects.length > 0) {
            await emitAutomationEffects(effects);
            ran += 1;
          }
        } catch (err) {
          log?.error({ err, automationId: automation.id, cardId: candidate.card.id }, "inactivity automation failed");
        }
      }
    }

    if (candidates.length < batchSize) break;
  }
  return ran;
}

const IN_PROGRESS_ALERT_SWEEP_BATCH_SIZE = 500;

/** Calendar seconds per unit for `fixed` limits, and tracked working seconds for `custom_field`. */
const IN_PROGRESS_FIXED_UNIT_SECONDS = { hours: 3600, days: 86_400 } as const;
// A working day is the tracked window in `@kanera/shared/time-in-progress` (09:00-17:00).
const IN_PROGRESS_WORKING_UNIT_SECONDS = { hours: 3600, days: (WORKDAY_END_HOUR - WORKDAY_START_HOUR) * 3600 } as const;
// automation_in_progress_run.threshold_seconds is an integer column; an absurd estimate clamps here.
const IN_PROGRESS_MAX_LIMIT_SECONDS = 2_000_000_000;

type InProgressLimitRow = {
  cardId: string;
  automationId: string;
  workspaceId: string;
  limitSeconds: number;
  /** When the limit was crossed: exact for a stint limit, the sweep's clock for tracked time. */
  crossedAt: Date;
  /** The card was already past this limit when its estimate was set (custom_field only). */
  alreadyPast: boolean;
};

/**
 * Every (running card, card_in_progress_too_long rule) pair whose limit the card has passed and that
 * the rule has not handled yet. The limit and the clock it is compared with depend on the rule:
 *
 * - `workspace` / `fixed`: the current stint in calendar time, like the amber chip. A card is handled
 *   once; only an admin correction below the alert clears it (cards/update.routes.ts), never a list move.
 * - `custom_field`: total tracked working time against the card's own number ("over its estimate").
 *   The run row keeps the limit it was handled at and only a strictly higher limit is due again, so
 *   the rule repeats only when an estimate is raised and the card then outgrows that too.
 *
 * `alreadyPast` reconstructs how much time was tracked when the estimate was last written: the
 * running stint's working time since then is the only time that can have accrued (the banked total
 * only grows when a stint ends). A card that was already over when someone typed its estimate is
 * recorded without running the rule, so bulk-filling an estimate column does not fire it per card.
 */
function inProgressLimitRows(
  executor: Db | Tx,
  opts: { now: Date; automationIds?: readonly string[]; cardIds?: readonly string[]; includeHandled?: boolean; after?: { cardId: string; automationId: string } | null; limit?: number },
): Promise<InProgressLimitRow[]> {
  const now = sql`${opts.now.toISOString()}::timestamptz`;
  const source = sql`coalesce(a.trigger_threshold_source, 'workspace')`;
  return executor.execute<InProgressLimitRow>(sql`
    select c.id as "cardId", a.id as "automationId", c.workspace_id as "workspaceId",
           lim.limit_seconds as "limitSeconds",
           case when ${source} = 'custom_field' then ${now} else c.in_progress_since + make_interval(secs => lim.limit_seconds) end as "crossedAt",
           (${source} = 'custom_field'
             and m.measure - in_progress_working_seconds(greatest(est.updated_at, c.in_progress_since), ${now}, w.time_zone) >= lim.limit_seconds) as "alreadyPast"
    from card c
    inner join list l on l.id = c.list_id and l.archived_at is null
    inner join board b on b.id = c.board_id and b.archived_at is null
    inner join workspace w on w.id = c.workspace_id
    inner join automation a on a.workspace_id = c.workspace_id
      and a.archived_at is null
      and a.trigger_type = 'card_in_progress_too_long'
    left join lateral (
      select v.value_number::double precision as value, v.updated_at
      from card_custom_field_value v
      inner join custom_field f on f.id = v.field_id and f.archived_at is null and f.type = 'number'
      where v.card_id = c.id and v.field_id = a.trigger_custom_field_id
    ) est on ${source} = 'custom_field'
    cross join lateral (
      select case when ${source} = 'custom_field'
        then c.in_progress_seconds + in_progress_working_seconds(c.in_progress_since, ${now}, w.time_zone)
        else extract(epoch from (${now} - c.in_progress_since))
      end as measure
    ) m
    -- Unit sizes are inlined as literals: bound parameters would arrive as text inside the CASE.
    cross join lateral (
      select case ${source}
        when 'workspace' then nullif(w.in_progress_alert_days, 0) * 86400
        when 'fixed' then a.trigger_threshold_amount * (case a.trigger_threshold_unit when 'hours' then ${sql.raw(String(IN_PROGRESS_FIXED_UNIT_SECONDS.hours))} else ${sql.raw(String(IN_PROGRESS_FIXED_UNIT_SECONDS.days))} end)
        -- An empty, zero or negative estimate is no limit at all, not an instant alert.
        when 'custom_field' then case when est.value > 0
          then least(ceil(est.value * (case a.trigger_threshold_unit when 'hours' then ${sql.raw(String(IN_PROGRESS_WORKING_UNIT_SECONDS.hours))} else ${sql.raw(String(IN_PROGRESS_WORKING_UNIT_SECONDS.days))} end)), ${sql.raw(String(IN_PROGRESS_MAX_LIMIT_SECONDS))})::int
        end
      end as limit_seconds
    ) lim
    where c.in_progress_since is not null
      and c.completed_at is null
      and c.archived_at is null
      and lim.limit_seconds is not null
      and m.measure >= lim.limit_seconds
      ${opts.automationIds ? sql`and a.id in (${sql.join(opts.automationIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`and a.enabled = true and exists (select 1 from automation_action aa where aa.automation_id = a.id)`}
      ${opts.cardIds ? sql`and c.id in (${sql.join(opts.cardIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``}
      ${opts.includeHandled ? sql`` : sql`and not exists (
        select 1 from automation_in_progress_run r
        where r.automation_id = a.id and r.card_id = c.id
          and (${source} <> 'custom_field' or coalesce(r.threshold_seconds, 0) >= lim.limit_seconds)
      )`}
      ${opts.after ? sql`and (c.id, a.id) > (${opts.after.cardId}::uuid, ${opts.after.automationId}::uuid)` : sql``}
    order by c.id, a.id
    ${opts.limit ? sql`limit ${opts.limit}` : sql``}
  `).then((result) => result.rows.map((row) => ({ ...row, limitSeconds: Number(row.limitSeconds), crossedAt: new Date(row.crossedAt) })));
}

async function recordInProgressRun(tx: Tx, row: InProgressLimitRow, now: Date): Promise<void> {
  await tx
    .insert(automationInProgressRuns)
    .values({ automationId: row.automationId, cardId: row.cardId, alertAt: row.crossedAt, thresholdSeconds: row.limitSeconds, firedAt: now })
    .onConflictDoUpdate({
      target: [automationInProgressRuns.automationId, automationInProgressRuns.cardId],
      set: { alertAt: row.crossedAt, thresholdSeconds: sql`greatest(coalesce(${automationInProgressRuns.thresholdSeconds}, 0), excluded.threshold_seconds)`, firedAt: now },
    });
}

/**
 * Called when a card_in_progress_too_long rule is turned on or its limit changes, inside that
 * write's transaction. A changed limit forgets which cards were handled under the old one. Unless the
 * rule includes existing cards, every card already past the new limit is then recorded as handled
 * without running it: turning a rule on is a settings change, not news about those cards, and a
 * rule that posts a comment or calls a webhook would otherwise do so for the whole backlog at once.
 */
export async function armInProgressAutomation(tx: Tx, automationId: string, opts: { limitChanged: boolean; includeExisting: boolean }, now = new Date()): Promise<void> {
  if (opts.limitChanged) await tx.delete(automationInProgressRuns).where(eq(automationInProgressRuns.automationId, automationId));
  if (opts.includeExisting) return;
  const rows = await inProgressLimitRows(tx, { now, automationIds: [automationId], includeHandled: true });
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await tx
      .insert(automationInProgressRuns)
      .values(chunk.map((row) => ({ automationId: row.automationId, cardId: row.cardId, alertAt: row.crossedAt, thresholdSeconds: row.limitSeconds, firedAt: now })))
      .onConflictDoUpdate({
        target: [automationInProgressRuns.automationId, automationInProgressRuns.cardId],
        set: { thresholdSeconds: sql`greatest(coalesce(${automationInProgressRuns.thresholdSeconds}, 0), excluded.threshold_seconds)` },
      });
  }
}

/**
 * Runs card_in_progress_too_long rules for cards that passed their limit (see inProgressLimitRows).
 * Hourly, so the shortest useful limit is about an hour. Completed cards are skipped because their
 * clock is frozen; a card out of progress has a stopped clock and cannot cross anything.
 */
export async function runInProgressAlertAutomationSweep(
  log?: FastifyBaseLogger,
  now = new Date(),
  batchSize = IN_PROGRESS_ALERT_SWEEP_BATCH_SIZE,
): Promise<number> {
  const automationsByWorkspace = new Map<string, ScheduledWorkspaceAutomation[]>();
  const ensureWorkspacesLoaded = ensureWorkspacesLoadedFor("card_in_progress_too_long", automationsByWorkspace);

  let ran = 0;
  let after: { cardId: string; automationId: string } | null = null;
  for (;;) {
    const due = await inProgressLimitRows(db, { now, after, limit: batchSize });
    if (due.length === 0) break;
    after = { cardId: due[due.length - 1]!.cardId, automationId: due[due.length - 1]!.automationId };
    await ensureWorkspacesLoaded(Array.from(new Set(due.map((row) => row.workspaceId))));
    // The cursor pages by (card, rule id); a card's rules still run in their configured order, so an
    // earlier rule that moves the card out of progress stops the later ones (re-checked below).
    const order = (row: InProgressLimitRow) => automationsByWorkspace.get(row.workspaceId)?.findIndex((item) => item.automation.id === row.automationId) ?? -1;
    const ordered = [...due].sort((a, b) => (a.cardId === b.cardId ? order(a) - order(b) : a.cardId < b.cardId ? -1 : 1));

    for (const candidate of ordered) {
      const scheduled = automationsByWorkspace.get(candidate.workspaceId)?.find((item) => item.automation.id === candidate.automationId);
      if (!scheduled?.actions.length) continue;
      try {
        const effects = await db.transaction(async (tx) => {
          // Re-check under the card's row lock: a move out of progress, a completion, an estimate
          // edit or an earlier sibling rule (say, one that moves the card back to the backlog) can
          // all have changed the answer since the batch was read. Graph lock first (see the due-date sweep).
          await lockWorkspaceRelations(tx as TxOnly, candidate.workspaceId);
          const [card] = await tx.select().from(cards).where(eq(cards.id, candidate.cardId)).for("update").limit(1);
          if (!card || card.archivedAt || card.completedAt || !card.inProgressSince) return EMPTY_EFFECTS;
          const [current] = await inProgressLimitRows(tx, { now, automationIds: [candidate.automationId], cardIds: [card.id] });
          if (!current) return EMPTY_EFFECTS;
          if (current.alreadyPast) {
            await recordInProgressRun(tx, current, now);
            return EMPTY_EFFECTS;
          }
          const [workspace] = await tx.select({ clientId: workspaces.clientId }).from(workspaces).where(eq(workspaces.id, candidate.workspaceId)).limit(1);
          if (!workspace) return EMPTY_EFFECTS;
          const result = await applyAutomationActionsAndRecordStats(tx, candidate.automationId, {
            card,
            boardId: card.boardId,
            workspaceId: candidate.workspaceId,
            clientId: workspace.clientId,
            fireDateLocalDate: localDateInTimezone(now, card.dueDateTimezone || "UTC"),
            fireDate: now,
          }, scheduled.actions);
          await recordInProgressRun(tx, current, now);
          return result;
        });
        if (effects.effects.length > 0) {
          await emitAutomationEffects(effects);
          ran += 1;
        }
      } catch (err) {
        log?.error({ err, automationId: candidate.automationId, cardId: candidate.cardId }, "in-progress alert automation failed");
      }
    }

    if (due.length < batchSize) break;
  }
  return ran;
}

export function startDueDateAutomationScheduler(log?: FastifyBaseLogger): () => Promise<void> {
  const dueDateSweep = startSweepScheduler({
    name: "due-date-automation",
    task: () => runDueDateAutomationSweep(log),
    nextDelayMs: 60 * 60 * 1000,
    log,
  });
  const cleanup = startSweepScheduler({
    name: "automation-run-cleanup",
    task: () => cleanupAutomationRuns(log),
    nextDelayMs: 24 * 60 * 60 * 1000,
    log,
  });
  const inactivitySweep = startSweepScheduler({
    name: "inactivity-automation",
    task: () => runInactivityAutomationSweep(log),
    nextDelayMs: 60 * 60 * 1000,
    log,
  });
  const dueDateApproachingSweep = startSweepScheduler({
    name: "due-date-approaching-automation",
    task: () => runDueDateApproachingAutomationSweep(log),
    nextDelayMs: 60 * 60 * 1000,
    log,
  });
  const startDateSweep = startSweepScheduler({
    name: "start-date-automation",
    task: () => runStartDateAutomationSweep(log),
    nextDelayMs: 60 * 60 * 1000,
    log,
  });
  const inProgressAlertSweep = startSweepScheduler({
    name: "in-progress-alert-automation",
    task: () => runInProgressAlertAutomationSweep(log),
    nextDelayMs: 60 * 60 * 1000,
    log,
  });
  // Near-realtime, unlike the calendar sweeps above: a scheduling conflict should reach an agent
  // seconds after the edit that caused it. A full batch means a backlog, so run again at once.
  const scheduleRecheckSweep = startSweepScheduler({
    name: "schedule-recheck",
    task: () => runScheduleRecheckSweep(log),
    nextDelayMs: (evaluated) => (evaluated !== undefined && evaluated >= SCHEDULE_RECHECK_BATCH_SIZE ? 0 : 10 * 1000),
    log,
  });
  return async () => {
    await Promise.all([dueDateSweep.stop(), dueDateApproachingSweep.stop(), startDateSweep.stop(), inactivitySweep.stop(), inProgressAlertSweep.stop(), scheduleRecheckSweep.stop(), cleanup.stop()]);
  };
}

export async function cleanupAutomationRuns(log?: FastifyBaseLogger, now = new Date()): Promise<number> {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 6);
  // Lifetime counters remain in automation_run_stats; only the high-volume daily history expires.
  const deleted = await db.delete(automationRuns).where(lt(automationRuns.ranAt, cutoff)).returning({ id: automationRuns.id });
  if (deleted.length > 0) log?.info({ deletedCount: deleted.length }, "purged old automation run rows");
  return deleted.length;
}
