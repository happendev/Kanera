// Cross-board work reporting: activity, history, card queries, portfolio, my day, schedule, priorities.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { KaneraClient } from "../kanera-client.js";
import { registerKaneraTool, type KaneraMcpContext } from "./registry.js";
import { addLocalDays, cardReference, instantInput, localDateInput, NULL_ANCHOR_EDGES, pageLimit, resolveCardReference, userDateContext, uuid, validationError, workScope } from "./shared.js";

const { AGENT_WORK_HISTORY_PRESETS, WORK_COMPLETION_FILTERS, WORK_CUSTOM_FIELD_CONDITION_OPS, WORK_SORT_VALUES } = await import("@kanera/shared/dto");
const { MAX_CARD_PRIORITIES_PER_USER } = await import("@kanera/shared/schema");

const workCustomFieldCondition = z.strictObject({
  workspaceId: uuid.describe("Workspace UUID that owns the custom field."),
  fieldId: uuid.describe("Custom-field UUID to test."),
  op: z.enum(WORK_CUSTOM_FIELD_CONDITION_OPS).describe("Operator for the field type."),
  value: z.string().max(500).optional().describe("Primary comparison value."),
  value2: z.string().max(500).optional().describe("Upper bound for between."),
  ids: z.array(uuid).max(100).optional().describe("Option or user UUIDs for set operators."),
});
const workFilters = z.strictObject({
  q: z.string().trim().max(200).optional().describe("Case-insensitive card title substring."),
  assigneeIds: z.array(uuid).max(100).optional().describe("User UUIDs; cards matching any are included."),
  listIds: z.array(uuid).max(200).optional().describe("Workflow-list UUIDs to include."),
  labelIds: z.array(uuid).max(200).optional().describe("Label UUIDs; cards matching any are included."),
  customFieldConditions: z.array(workCustomFieldCondition).max(50).optional().describe("Typed custom-field predicates combined with the other filters."),
  completion: z.enum(WORK_COMPLETION_FILTERS).optional().describe("Default activeAndRecentlyCompleted; use active for open work only."),
  unassignedOnly: z.boolean().optional().describe("Only cards with no assignees."),
  inactiveOnly: z.boolean().optional().describe("Cards idle past their workspace's inactive threshold (default 14 days)."),
  inProgressOnly: z.boolean().optional().describe("Only open cards in a list flagged In progress (running time-in-progress stint)."),
  inProgressTooLongOnly: z.boolean().optional().describe("Only open cards whose in-progress stint has passed the workspace's inProgressAlertDays (never when that is 0)."),
  blockedOnly: z.boolean().optional().describe("Only open cards with an open blocker."),
  atRiskOnly: z.boolean().optional().describe("Only open cards whose blocker is overdue or due after them."),
  dueFrom: localDateInput.nullable().optional().describe("Inclusive due-date lower bound: YYYY-MM-DD or a phrase such as \"today\"."),
  dueTo: localDateInput.nullable().optional().describe("Inclusive due-date upper bound: YYYY-MM-DD or a phrase such as \"end of week\"."),
  overdueOnly: z.boolean().optional().describe("Only overdue active cards."),
  overdueChecklistOnly: z.boolean().optional().describe("Only cards with an overdue checklist item."),
  archived: z.boolean().optional().describe("true returns only archived cards; otherwise only unarchived."),
  completedFrom: instantInput.nullable().optional().describe("Inclusive completion-time lower bound; ISO instant or a date phrase."),
  completedTo: instantInput.nullable().optional().describe("Inclusive completion-time upper bound; ISO instant or date phrase (bare date = 00:00 local)."),
  lastActivityBefore: instantInput.nullable().optional().describe("Cards with no visible activity at or after this instant or date phrase."),
  lastMovedBefore: instantInput.nullable().optional().describe("Cards not moved at or after this instant or date phrase."),
}).optional();
const sourceDirectorySchema = z.object({
  boards: z.array(z.looseObject({
    id: uuid,
    name: z.string(),
    url: z.url(),
    workspaceId: uuid,
    workspaceName: z.string(),
    organisationId: uuid,
    organisationName: z.string(),
  })),
  lists: z.array(z.looseObject({ id: uuid, workspaceId: uuid, name: z.string(), inProgress: z.boolean().optional() })),
  labels: z.array(z.looseObject({ id: uuid, workspaceId: uuid, name: z.string() })),
  people: z.array(z.looseObject({ id: uuid, displayName: z.string() })),
});
const linkedWorkCardSchema = z.looseObject({
  id: uuid,
  key: z.string(),
  title: z.string(),
  boardId: uuid,
  workspaceId: uuid,
  listId: uuid,
  url: z.url(),
});
const workCardsOutputSchema = z.looseObject({
  cards: z.array(linkedWorkCardSchema),
  checklistItems: z.array(z.looseObject({ itemId: uuid, boardId: uuid, listId: uuid, assigneeId: uuid, url: z.url() })),
  totals: z.looseObject({ cards: z.number(), completed: z.number() }),
  sources: sourceDirectorySchema,
  nextCursor: z.string().nullable(),
});
// ISO calendar days: the schedule engine works in date-only working days (Mon–Fri), never instants.
const scheduleDate = z.iso.date();
const scheduleCardSchema = z.looseObject({
  id: uuid,
  key: z.string(),
  title: z.string(),
  url: z.url(),
  boardId: uuid,
  listId: uuid,
  plannedStart: scheduleDate.nullable(),
  plannedEnd: scheduleDate.nullable(),
  durationDays: z.number(),
  earliestStart: scheduleDate.nullable(),
  earliestFinish: scheduleDate.nullable(),
  latestStart: scheduleDate.nullable(),
  latestFinish: scheduleDate.nullable(),
  slackDays: z.number().nullable(),
  critical: z.boolean(),
  conflicts: z.array(z.looseObject({ blockerId: uuid, days: z.number() })),
  blockerIds: z.array(uuid),
  dependentIds: z.array(uuid),
});
const scheduleOutputSchema = z.looseObject({
  cards: z.array(scheduleCardSchema),
  edges: z.array(z.looseObject({ id: uuid, sourceCardId: uuid, targetCardId: uuid })),
  criticalEdgeIds: z.array(uuid),
  summary: z.looseObject({
    scheduledCount: z.number(),
    unscheduledCount: z.number(),
    conflictCount: z.number(),
    criticalCount: z.number(),
    range: z.looseObject({ start: scheduleDate, end: scheduleDate }).nullable(),
    projectedFinish: scheduleDate.nullable(),
    latestDue: scheduleDate.nullable(),
    slipDays: z.number(),
  }),
  boards: z.array(z.looseObject({ id: uuid, name: z.string() })),
  lists: z.array(z.looseObject({ id: uuid, name: z.string() })),
  labels: z.array(z.looseObject({ id: uuid, name: z.string() })),
  people: z.array(z.looseObject({ userId: uuid, displayName: z.string() })),
  truncated: z.boolean(),
});
const scheduleAttentionCardSchema = z.looseObject({
  id: uuid,
  key: z.string(),
  title: z.string(),
  url: z.url(),
  boardId: uuid,
  boardName: z.string(),
  plannedStart: scheduleDate.nullable(),
  plannedEnd: scheduleDate.nullable(),
  slackDays: z.number().nullable(),
  critical: z.boolean(),
  conflicts: z.array(z.looseObject({ blockerId: uuid, blockerKey: z.string(), blockerTitle: z.string(), days: z.number() })),
});
// The work sections are bounded work.query_cards pages; only the shape this tool adds is spelled out.
const myDayOutputSchema = z.looseObject({
  timeZone: z.string(),
  today: scheduleDate,
  dueThisWeekThrough: scheduleDate,
  schedule: z.looseObject({
    conflicts: z.array(scheduleAttentionCardSchema),
    critical: z.array(scheduleAttentionCardSchema),
    lateToStart: z.array(z.looseObject({ id: uuid, key: z.string(), title: z.string(), url: z.url(), boardId: uuid, boardName: z.string(), startDate: scheduleDate, dueDate: scheduleDate.nullable() })),
    truncated: z.boolean(),
  }),
});
const workHistoryOutputSchema = z.object({
  actor: z.object({ userId: uuid, displayName: z.string() }),
  range: z.object({ from: z.iso.datetime(), to: z.iso.datetime(), timeZone: z.string() }),
  summary: z.object({
    created: z.number(),
    moved: z.number(),
    completed: z.number(),
    checklistItemCompleted: z.number(),
    cardsTouched: z.number(),
    totalEvents: z.number(),
  }),
  events: z.array(z.looseObject({
    id: z.string(),
    type: z.enum(["created", "moved", "completed", "checklistItemCompleted"]),
    at: z.iso.datetime(),
    boardId: uuid,
    listId: uuid,
    card: linkedWorkCardSchema,
  })),
  sources: sourceDirectorySchema,
  nextCursor: z.string().nullable(),
});
const priorityAnchor = z.strictObject({
  side: z.enum(["after", "before"]).describe(`Place the priority entry after or before the anchor id. ${NULL_ANCHOR_EDGES}`),
  id: uuid.nullable().describe("Priority-entry id from priorities.list; null selects an edge of the queue."),
});

function priorityAnchorBody(anchor: z.infer<typeof priorityAnchor>): { afterId: string | null } | { beforeId: string | null } {
  return anchor.side === "after" ? { afterId: anchor.id } : { beforeId: anchor.id };
}

// The priority routes are addressed by target user so admins can curate a teammate's queue, but the
// overwhelmingly common case is "my own queue"; resolving the session here spares the model a
// separate session.get round trip before every priority call.
async function priorityTargetUserId(api: KaneraClient, targetUserId: string | undefined): Promise<string> {
  if (targetUserId) return targetUserId;
  const session = await api.get<{ userId: string }>("/api/v1/session");
  return session.userId;
}

export function registerWorkTools(server: McpServer, ctx: KaneraMcpContext) {
  registerKaneraTool(server, "activity.list", "List a cursor-paginated board-wide feed of recent activity and comments, newest first.", {
    boardId: uuid,
    cursor: z.string().min(1).max(1000).optional(),
    limit: pageLimit,
  }, (a, api) => api.get(`/api/v1/boards/${a.boardId}/activity`, { cursor: a.cursor, limit: a.limit }), ctx);
  registerKaneraTool(server, "work.query_history", "Use this when reviewing work performed by one person across projects. Returns only that actor's created, moved, completed, and checklist-item-completed events over an exact or calendar range, with full-range counts, source names, canonical card links, and cursor pagination, newest first. Defaults to preset today. Omit userId for the connected user.", {
    userId: uuid.optional().describe("Person whose actions to return; resolve workspace users with workspaces.list_members. Omit for the connected user."),
    preset: z.enum(AGENT_WORK_HISTORY_PRESETS).optional(),
    from: instantInput.optional().describe("Inclusive start; a date phrase means 00:00 local."),
    to: instantInput.optional().describe("Exclusive end; use tomorrow to include today."),
    timeZone: z.string().trim().min(1).max(100).optional().describe("Omit for the user's zone."),
    scope: workScope,
    q: z.string().trim().min(1).max(200).optional(),
    cursor: z.string().min(1).max(2000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }, (a, api) => {
    if (Boolean(a.from) !== Boolean(a.to)) validationError("from and to must be provided together");
    if (a.preset && (a.from || a.to)) validationError("preset cannot be combined with from and to");
    return api.post("/api/v1/work/history/query", a);
  }, ctx, workHistoryOutputSchema);
  registerKaneraTool(server, "work.query_cards", "List current, in-progress, blocked, completed, overdue, unassigned, or stale work across one or many Kanera projects. For active work use filters.inProgressOnly with sort=inProgressAsc (longest running first); filters.blockedOnly for held-up work. For another person, use lens=team and one assigneeIds value; do not enumerate boards manually. Results include name maps and canonical card links. Ordered by sort (default dueAsc: soonest due first, undated last), ties by card id.", {
    lens: z.enum(["my", "team"]).describe("my: the connected user's assignments; team: another person via filters.assigneeIds."),
    scope: workScope,
    filters: workFilters,
    sort: z.enum(WORK_SORT_VALUES).default("dueAsc"),
    cursor: z.string().min(1).max(500_000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
  }, (a, api) => api.post("/api/v1/work/cards/query", a), ctx, workCardsOutputSchema);
  registerKaneraTool(server, "work.portfolio_summary", "Get bounded organisation, workspace, and board rollups across accessible work, including active, overdue, due-soon, unassigned, inactive, in-progress, in-progress-too-long, blocked, at-risk, completed, and overdue-checklist counts plus recent activity buckets. Board buckets carry schedule health (conflictCount, criticalCount, projectedFinish, latestDue, slipDays in working days) and totals carry scheduleConflicts and criticalCards; call work.schedule on a board whose slipDays or conflictCount is above zero to see which cards. Boards in sidebar order; activity oldest day first.", {
    scope: workScope,
    filters: workFilters,
    days: z.number().int().min(1).max(60).default(30),
    timeZone: z.string().trim().min(1).max(100).optional(),
  }, async (a, api) => api.post("/api/v1/work/portfolio/query", { ...a, timeZone: a.timeZone ?? (await userDateContext(api)).timeZone }), ctx);
  registerKaneraTool(server, "work.my_day", "Start here for what to work on: the connected user's overdue, due-in-7-days, overdue-checklist, and stale (idle past the workspace's inactive-card threshold, default 14 days) assigned cards across boards, plus the top of their \"Up next\" queue, plus the user's cards with scheduling conflicts and their critical-path cards (schedule.conflicts, schedule.critical, from the same engine as work.schedule) and cards past their planned start that never went in progress (schedule.lateToStart), in one call. Work sections are bounded work.query_cards pages, soonest due first.", {
    timeZone: z.string().trim().min(1).max(100).optional().describe("IANA zone defining today; omit for the user's own zone."),
    limit: z.number().int().min(1).max(50).default(20).describe("Maximum cards per section."),
    upNextLimit: z.number().int().min(0).max(MAX_CARD_PRIORITIES_PER_USER).default(10).describe("Up next entries; 0 skips."),
  }, async (a, api) => {
    const { timeZone, today } = await userDateContext(api, a.timeZone);
    const dueTo = addLocalDays(today, 6);
    const query = (filters: Record<string, unknown>) => api.post<{ cards: { id: string }[]; nextCursor: string | null } & Record<string, unknown>>(
      "/api/v1/work/cards/query",
      ({ lens: "my", filters: { completion: "active", ...filters }, sort: "dueAsc", limit: a.limit }),
    );
    const [overdue, dueThisWeek, overdueChecklists, stale, schedule, upNext] = await Promise.all([
      query({ overdueOnly: true }),
      query({ dueFrom: today, dueTo }),
      query({ overdueChecklistOnly: true }),
      query({ inactiveOnly: true }),
      // The user's own cards the schedule engine flags, each board scheduled as the Timeline shows it.
      api.post<{ conflicts: unknown[]; critical: unknown[]; lateToStart: unknown[]; truncated: boolean }>("/api/v1/work/schedule-attention/query", { limit: a.limit, timeZone }),
      a.upNextLimit === 0
        ? Promise.resolve(null)
        : priorityTargetUserId(api, undefined).then((userId) => api.get(`/api/v1/work/priorities/${userId}`, { limit: a.upNextLimit })),
    ]);
    // A card due earlier today with a timed slot is already overdue; show it once, in overdue.
    const overdueIds = new Set(overdue.cards.map((card) => card.id));
    return {
      timeZone,
      today,
      dueThisWeekThrough: dueTo,
      overdue,
      dueThisWeek: { ...dueThisWeek, cards: dueThisWeek.cards.filter((card) => !overdueIds.has(card.id)) },
      overdueChecklists,
      stale,
      upNext,
      schedule: { conflicts: schedule.conflicts, critical: schedule.critical, lateToStart: schedule.lateToStart, truncated: schedule.truncated },
    };
  }, ctx, myDayOutputSchema);
  registerKaneraTool(server, "work.schedule", "Project when a board's or workspace's open work will finish: the same schedule the Timeline view draws, computed by Kanera's critical-path engine over open cards and their blocks relations, so you and the person looking at the chart never disagree. Pass exactly one of boardId, workspaceId. Every date is a working day (Mon–Fri); durations and slack count working days. Per card: plannedStart/plannedEnd (the bar the card holds), durationDays, earliestStart/earliestFinish (as soon as its blockers allow) and latestStart/latestFinish (as late as it can run without delaying the end of its chain), slackDays (working days it can slip before it delays anything; 0 is none, null when the card has no dates or no chain), critical (on the critical path: chained and without slack, so a day lost here is a day lost on the finish), conflicts (open blockers planned to finish on or after this card's start, with the working days the card would have to move right), blockerIds and dependentIds. summary: projectedFinish (when the critical chain is expected to end), latestDue (the latest due date in the plan, what it promised), slipDays (working days projectedFinish lands after latestDue; 0 means the plan holds), conflictCount, criticalCount, scheduledCount, unscheduledCount (open cards with no dates take no part), range. criticalEdgeIds marks the chain. Use cards.dependency_graph to see who blocks whom; use work.schedule to answer when something finishes, how much room a card has, what is at risk and what slips if a card moves. Completed cards are left out; cards you cannot open are skipped and their dependents simply have one blocker fewer. Returns complete accessible connected chains; display filters do not change the calculation.", {
    boardId: uuid.optional().describe("Schedule this board's open cards; chains are followed into other boards."),
    workspaceId: uuid.optional().describe("Schedule every board of this workspace together."),
  }, (a, api) => {
    if ((a.boardId === undefined) === (a.workspaceId === undefined)) validationError("pass exactly one of boardId or workspaceId");
    return api.post("/api/v1/cards/schedule", a.boardId === undefined ? { workspaceId: a.workspaceId } : { boardId: a.boardId });
  }, ctx, scheduleOutputSchema);
  registerKaneraTool(server, "priorities.list_targets", "List the users whose \"Up next\" priority queues this credential can read: the connected user plus teammates covered by its effective workspace admin authority. Workspace credentials list teammates only with admin scope and stay pinned to their workspace. Organisations that have turned AI agent access off are excluded. Returns each target's userId, display name, email, authority workspace ids, and live queue size, the connected user first and then by name. Write capability still depends on credential scope and per-card authorisation.", {},
    (_a, api) => api.get("/api/v1/work/priority-targets"), ctx);
  registerKaneraTool(server, "priorities.list", "List a user's ranked cross-board \"Up next\" priority queue. Omit targetUserId for the connected user's own queue; a teammate's requires admin authority in a shared workspace (priorities.list_targets shows who is readable). Workspace credentials need admin scope and remain pinned to one workspace. Entries whose card this credential cannot see keep their rank but return card: null. Entry ids are the anchors and handles for the add/move/remove priority tools; mutation separately requires a write-capable credential and per-card authority.", {
    targetUserId: uuid.optional().describe("Whose queue to read; omit for the connected user."),
    limit: z.number().int().min(1).max(MAX_CARD_PRIORITIES_PER_USER).optional().describe("Return only the top N entries; ranks and counts still describe the full queue."),
  }, async (a, api) =>
    api.get(`/api/v1/work/priorities/${await priorityTargetUserId(api, a.targetUserId)}`, { limit: a.limit }), ctx);
  registerKaneraTool(server, "priorities.add", `Add a card to a user's "Up next" queue (at most ${MAX_CARD_PRIORITIES_PER_USER} live entries). The card must be assigned to the target user. Your own queue needs only card visibility; a teammate's needs admin authority in the card's workspace. Requires a write-capable credential. Returns the updated queue.`, {
    cardId: cardReference,
    targetUserId: uuid.optional().describe("Whose queue to add to; omit for the connected user."),
    anchor: priorityAnchor.optional().describe("Position among existing entries; omit to append at the bottom."),
  }, async (a, api) => {
    const userId = await priorityTargetUserId(api, a.targetUserId);
    return api.post(`/api/v1/work/priorities/${userId}/cards`, {
      cardId: await resolveCardReference(api, a.cardId),
      ...priorityAnchorBody(a.anchor ?? { side: "before", id: null }),
    });
  }, ctx);
  registerKaneraTool(server, "priorities.move", "Move one \"Up next\" queue entry using one explicit before/after anchor; a null anchor id means the top for side \"after\" and the bottom for side \"before\". Requires a write-capable credential. Returns the updated queue.", {
    priorityId: uuid.describe("The queue entry id from priorities.list."),
    anchor: priorityAnchor,
  }, (a, api) => api.post(`/api/v1/card-priorities/${a.priorityId}/move`, priorityAnchorBody(a.anchor)), ctx);
  registerKaneraTool(server, "priorities.remove", "Remove one entry from a user's \"Up next\" queue without changing the card itself. Requires a write-capable credential. Returns the updated queue.", {
    priorityId: uuid.describe("The queue entry id from priorities.list."),
  }, (a, api) => api.delete(`/api/v1/card-priorities/${a.priorityId}`), ctx);
}
