import { ALL_WORKSPACE_FEATURES_ENABLED, type WorkspaceFeatures } from "@kanera/shared/workspace-features";
import { Injectable, computed, inject, signal } from "@angular/core";
import { resolveInProgressClock, sameInProgressClock, type ReportedInProgressClock } from "./time-in-progress.util";
import type {
  CardAttachmentRow,
  WireAgentRun,
  WireBoardMemberUser,
  WireCard,
  WireCardChecklist,
  WireCardChecklistItem,
  WireCardDetail,
  WireCardLabel,
  WireCardSummary,
  WireChecklistTemplate,
  WireCustomField,
  WireCustomFieldOption,
  WireList,
  WireSeparator,
} from "@kanera/shared/events";
import type { Board, BoardRole, BoardSeparator, Card, CardAssignee, CardCustomFieldValue, CardLabel, CardLabelAssignment, CustomField, List } from "@kanera/shared/schema";
import type { CardRelationsResponse, LinkedInternalSummary } from "@kanera/shared/dto";
import type { OfflineBoardSnapshot } from "../../core/offline/offline-cache.service";
import { SocketService } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { DEFAULT_IN_PROGRESS_ALERT_DAYS, DEFAULT_INACTIVE_CARDS_DAYS } from "@kanera/shared/workspace-defaults";
import { createSortedLaneProjection } from "./lane-projection";
import { holdsPlacement, settleOptimisticWrite } from "./optimistic-write";
import { byPosition } from "../../shared/position-sort";

export type AnyList = List | WireList;
export type AnyCard = Card | WireCard | WireCardSummary;
export type AnySeparator = BoardSeparator | WireSeparator;
export type BoardLaneItem = { kind: "card"; card: AnyCard } | { kind: "separator"; separator: AnySeparator };
export type LaneItemKind = "card" | "separator";
export type LaneAnchor = { type: LaneItemKind; id: string };
export type AnyCustomField = CustomField | WireCustomField;
const EMPTY_LABELS: (CardLabel | WireCardLabel)[] = [];
const EMPTY_MEMBERS: WireBoardMemberUser[] = [];
const EMPTY_IDS: string[] = [];
const sameItems = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, index) => item === b[index]);
const EMPTY_ATTACHMENTS: CardAttachmentRow[] = [];
const EMPTY_CHECKLISTS: WireCardChecklist[] = [];
const EMPTY_AGENT_RUNS: WireAgentRun[] = [];
const LIVE_AGENT_RUN_STATUSES = new Set<WireAgentRun["status"]>(["running", "blocked"]);
const EMPTY_FIELD_VALUES = new Map<string, CardCustomFieldValue>();

/**
 * An optimistic position between two board-lane neighbours.
 *
 * Halving toward the head (rather than subtracting a fixed step, as the priority queue does)
 * keeps board positions strictly positive: a lane can be prepended to indefinitely without ever
 * reaching zero or going negative. The two rules are deliberately different — do not unify them
 * with `optimisticPriorityPosition` without deciding which behaviour the other surface wants.
 */
export function betweenBoardPositions(prev: string | null, next: string | null): string {
  if (prev === null && next === null) return "1000.0000000000";
  if (prev === null) return (Number(next) / 2).toFixed(10);
  if (next === null) return (Number(prev) + 1000).toFixed(10);
  return ((Number(prev) + Number(next)) / 2).toFixed(10);
}

@Injectable()
export class BoardState {
  private readonly workspaceService = inject(WorkspaceService);
  private readonly sockets = inject(SocketService);
  readonly board = signal<Board | null>(null);
  readonly workspaceClientId = signal<string | null>(null);
  readonly workspaceKind = signal<"standard" | "board" | null>(null);
  readonly inactiveCardsDays = signal(DEFAULT_INACTIVE_CARDS_DAYS);
  readonly organisationInProgressEnabled = signal(true);
  /**
   * The workspace's optional planning features, already combined with its organisation's switches
   * by the server (`@kanera/shared/workspace-features`). The server also stops reporting a disabled
   * feature's data, so these only decide which controls and views to offer.
   */
  readonly features = signal<WorkspaceFeatures>(ALL_WORKSPACE_FEATURES_ENABLED);
  readonly dependenciesEnabled = computed(() => this.features().dependencies);
  readonly timelineEnabled = computed(() => this.features().timeline);
  readonly inProgressEnabled = computed(() => this.organisationInProgressEnabled() && this.features().inProgress && this.board()?.inProgressEnabled !== false);
  /** Days in progress after which a card's clock is flagged; 0 turns the flag off. */
  readonly inProgressAlertDays = signal(DEFAULT_IN_PROGRESS_ALERT_DAYS);
  /** The workspace's IANA zone: time in progress counts its working hours (09:00-17:00 weekdays). */
  readonly workspaceTimeZone = signal("UTC");
  readonly workspaceCardKeyPrefixes = signal<string[]>([]);
  readonly boardLinkingEnabled = signal(true);
  /** Workspace-level Notes switch; off hides the board's Notes view. */
  readonly notesEnabled = signal(true);
  readonly boardSyncAllowed = signal(true);
  // This is a board-open/offline-snapshot hint used to avoid probing mirror status for unlinked
  // boards. Realtime mirror events still request status directly because they supersede the hint.
  readonly hasMirrorsAtHydration = signal(false);
  readonly lists = signal<AnyList[]>([]);
  readonly cards = signal<AnyCard[]>([]);
  readonly separators = signal<AnySeparator[]>([]);
  readonly detailedCards = signal<Map<string, WireCardDetail>>(new Map());
  private static readonly DETAIL_CACHE_LIMIT = 10;
  private static readonly EVENT_DEDUPE_LIMIT = 2048;
  private static readonly REALTIME_REVISION_LIMIT = 2048;
  // Insertion order is the LRU order. Detail rows can include comments, checklists, attachments,
  // and hidden custom fields, so retaining every drawer ever opened grows for the whole route.
  private readonly detailCacheRecency = new Map<string, true>();
  // Local mutation markers identify which pending card reads a board event affected. The journal
  // retains only those reducers; server publication watermarks determine whether to replay them.
  // Local optimistic writes do not inflate this counter.
  private readonly cardDetailRealtimeRevisions = new Map<string, number>();
  readonly customFields = signal<AnyCustomField[]>([]);
  readonly customFieldValues = signal<CardCustomFieldValue[]>([]);
  private readonly customFieldValueRevisions = new Map<string, number>();
  private customFieldValueRevisionSeq = 0;
  // The board-open payload only inlines custom-field values for `showOnCard` fields. This is
  // false until the full set (for filters/Table/export) has been merged in via the
  // /boards/:id/custom-field-values endpoint. See BoardPage.ensureCustomFieldValuesLoaded.
  readonly customFieldValuesComplete = signal(true);
  // Boards whose full custom-field value set has been loaded (per-board, unlike the
  // single global customFieldValuesComplete flag). Cross-board views span many boards, so the
  // bulk custom-fields dialog keys mixed-value accuracy off this set and fetches per board.
  private readonly fullyLoadedCfValueBoardIds = new Set<string>();
  readonly cardLabels = signal<(CardLabel | WireCardLabel)[]>([]);
  readonly checklistTemplates = signal<WireChecklistTemplate[]>([]);
  readonly cardLabelAssignments = signal<CardLabelAssignment[]>([]);
  readonly members = signal<WireBoardMemberUser[]>([]);
  readonly assignableMembers = signal<WireBoardMemberUser[]>([]);
  readonly cardAssignees = signal<CardAssignee[]>([]);
  readonly cardAttachments = signal<CardAttachmentRow[]>([]);
  readonly commentCounts = signal<Map<string, number>>(new Map());
  // Agent runs by run id. Seeded with the board's live runs at open (a separate request, so boards
  // without agents pay nothing) and with a card's full history when its detail opens; realtime
  // agentRun:* events upsert. Ended runs stay so a just-finished run does not vanish from detail.
  readonly agentRuns = signal<Map<string, WireAgentRun>>(new Map());
  readonly viewerRole = signal<BoardRole | null>(null);
  readonly viewerIsWorkspaceAdmin = signal(false);
  readonly viewerAssignedItemsOnly = signal(false);
  readonly viewerSource = signal<"board" | "workspace" | null>(null);
  readonly viewerCanAccessWorkspace = signal(false);
  readonly expandedChecklistCardIds = signal<Set<string>>(new Set());
  readonly online = this.sockets.online;
  private readonly appliedCommentCreates = new Set<string>();
  private readonly appliedCommentDeletes = new Set<string>();
  private readonly appliedAttachmentDeletes = new Set<string>();
  // A board refresh may already be in flight when membership is removed. Keep local tombstones so
  // an older open-board response cannot resurrect access or assignments after the DELETE succeeds.
  private readonly removedBoardMemberIds = new Set<string>();

  // Cards added locally (server-confirmed: addCard only ever receives a POST response or a
  // realtime `card:created` echo) mapped to when we saw them. A reconnect/desync `refreshBoard`
  // issues a full open-board GET whose DB snapshot can predate a just-created card; when that
  // stale response hydrates, a blind `cards.set(payload.cards)` would silently drop the new card
  // (it persists server-side, so a manual refresh then shows it — the "card vanished, re-added,
  // now duplicated" bug). We retain these ids across a hydrate that omits them. An entry is dropped
  // as soon as a payload contains the card (server caught up), when the card is removed locally, or
  // after a TTL so a card genuinely deleted elsewhere while we were disconnected isn't resurrected
  // forever. Scoped to cards deliberately: lists/separators share the theoretical race but are
  // created rarely and mutate via direct signal updates with no single choke point to hook.
  private readonly recentlyAddedCardAt = new Map<string, number>();
  private static readonly RECENTLY_ADDED_CARD_TTL_MS = 60_000;
  // Monotonic revision of local, server-confirmed card mutations (add/update/move/remove). A
  // refresh captures this before its GET; if it advanced by the time the response hydrates, the
  // snapshot may predate a confirmed local write, so the page queues one more serialized refresh
  // to converge on server truth. See BoardPage.refreshBoard and global-work reconciliation.
  readonly cardMutationSeq = signal(0);
  private bumpCardMutationSeq() {
    this.cardMutationSeq.update((seq) => seq + 1);
  }

  // Role-based edit permission only (excludes connectivity). Used for STRUCTURAL
  // show/hide of edit affordances so an offline/online blip never mounts/unmounts
  // DOM (which is what made the card-detail modal "flash"). Actual mutations remain
  // gated by `canEdit`, which also requires the client to be online.
  readonly canEditRole = computed(() => {
    const role = this.viewerRole();
    return role !== null && role !== "observer";
  });

  readonly canEdit = computed(() => this.canEditRole() && this.sockets.displayedOnline());

  readonly visibleLists = computed(() =>
    [...this.lists()]
      .filter((l) => !l.archivedAt)
      .sort(byPosition),
  );

  // O(1) card lookup index, memoized by the signal graph: it only rebuilds when the card set
  // itself changes, so the many realtime event guards that merely check whether a card exists
  // (comments, labels, assignees, custom-field values — none of which touch `cards`) stay O(1)
  // across an event burst instead of scanning every card.
  readonly cardsById = computed(() => {
    const map = new Map<string, AnyCard>();
    for (const card of this.cards()) map.set(card.id, card);
    return map;
  });

  readonly separatorsById = computed(() => {
    const map = new Map<string, AnySeparator>();
    for (const separator of this.separators()) map.set(separator.id, separator);
    return map;
  });

  readonly labelsById = computed(() =>
    new Map(this.cardLabels().map((label) => [label.id, label])),
  );

  readonly membersById = computed(() =>
    new Map(this.members().map((member) => [member.userId, member])),
  );

  readonly customFieldsById = computed(() =>
    new Map(this.customFields().map((field) => [field.id, field])),
  );

  hasCard(cardId: string): boolean {
    return this.cardsById().has(cardId);
  }

  cardById(cardId: string): AnyCard | undefined {
    return this.cardsById().get(cardId);
  }

  private readonly projectVisibleCards = createSortedLaneProjection<AnyCard>();
  private readonly visibleCardsByList = computed(() =>
    this.projectVisibleCards(this.cards().filter((card) => !card.archivedAt)),
  );

  readonly labelIdsByCard = computed(() => {
    const map = new Map<string, string[]>();
    for (const assignment of this.cardLabelAssignments()) {
      const labels = map.get(assignment.cardId);
      if (labels) labels.push(assignment.labelId);
      else map.set(assignment.cardId, [assignment.labelId]);
    }
    return map;
  });

  readonly visibleSeparatorsByList = computed(() => {
    const map = new Map<string, AnySeparator[]>();
    for (const separator of this.separators()) {
      const separators = map.get(separator.listId);
      if (separators) separators.push(separator);
      else map.set(separator.listId, [separator]);
    }
    for (const separators of map.values()) {
      separators.sort(byPosition);
    }
    return map;
  });

  readonly labelIdSetsByCard = computed(() => {
    const map = new Map<string, Set<string>>();
    for (const assignment of this.cardLabelAssignments()) {
      let labels = map.get(assignment.cardId);
      if (!labels) {
        labels = new Set<string>();
        map.set(assignment.cardId, labels);
      }
      labels.add(assignment.labelId);
    }
    return map;
  });

  readonly labelsByCard = computed(() => {
    const labelsById = this.labelsById();
    const map = new Map<string, (CardLabel | WireCardLabel)[]>();
    for (const assignment of this.cardLabelAssignments()) {
      const label = labelsById.get(assignment.labelId);
      if (!label) continue;
      const labels = map.get(assignment.cardId);
      if (labels) {
        labels.push(label);
      } else {
        map.set(assignment.cardId, [label]);
      }
    }
    for (const labels of map.values()) {
      labels.sort(byPosition);
    }
    return map;
  });

  cardsForList(listId: string): AnyCard[] {
    return this.visibleCardsByList().get(listId) ?? [];
  }

  separatorsForList(listId: string): AnySeparator[] {
    return this.visibleSeparatorsByList().get(listId) ?? [];
  }

  itemsForList(listId: string, cards: AnyCard[] = this.cardsForList(listId)): BoardLaneItem[] {
    const cardItems = cards.map((card): BoardLaneItem => ({ kind: "card", card }));
    const separators = this.separatorsForList(listId);
    // Separators are persistent lane structure. Card filters only change `cards`, so empty and
    // consecutive separators retain their positions while the visible card set changes.
    return [...cardItems, ...separators.map((separator): BoardLaneItem => ({ kind: "separator", separator }))]
      .sort((a, b) => Number(this.itemPosition(a)) - Number(this.itemPosition(b)));
  }

  labelsForCard(cardId: string): (CardLabel | WireCardLabel)[] {
    return this.labelsByCard().get(cardId) ?? EMPTY_LABELS;
  }

  labelIdsForCard(cardId: string): string[] {
    return this.labelIdsByCard().get(cardId) ?? EMPTY_IDS;
  }

  setCardLabels(cardId: string, labelIds: string[]) {
    this.cardLabelAssignments.update((assignments) => [
      ...assignments.filter((assignment) => assignment.cardId !== cardId),
      ...labelIds.map((labelId) => ({ cardId, labelId, assignedAt: new Date() })),
    ]);
  }

  readonly assigneesByCard = computed(() => {
    const membersById = this.membersById();
    const map = new Map<string, WireBoardMemberUser[]>();
    for (const a of this.cardAssignees()) {
      const member = membersById.get(a.userId);
      if (!member) continue;
      const list = map.get(a.cardId);
      if (list) list.push(member);
      else map.set(a.cardId, [member]);
    }
    return map;
  });

  readonly assigneeIdsByCard = computed(() => {
    const map = new Map<string, string[]>();
    for (const a of this.cardAssignees()) {
      const list = map.get(a.cardId);
      if (list) list.push(a.userId);
      else map.set(a.cardId, [a.userId]);
    }
    return map;
  });

  readonly assigneeIdSetsByCard = computed(() => {
    const map = new Map<string, Set<string>>();
    for (const a of this.cardAssignees()) {
      let assignees = map.get(a.cardId);
      if (!assignees) {
        assignees = new Set<string>();
        map.set(a.cardId, assignees);
      }
      assignees.add(a.userId);
    }
    return map;
  });

  assigneesForCard(cardId: string): WireBoardMemberUser[] {
    return this.assigneesByCard().get(cardId) ?? EMPTY_MEMBERS;
  }

  assigneeIdsForCard(cardId: string): string[] {
    return this.assigneeIdsByCard().get(cardId) ?? EMPTY_IDS;
  }

  readonly attachmentsByCard = computed(() => {
    const map = new Map<string, CardAttachmentRow[]>();
    for (const a of this.cardAttachments()) {
      const list = map.get(a.cardId);
      if (list) list.push(a);
      else map.set(a.cardId, [a]);
    }
    for (const list of map.values()) {
      list.sort((x, y) => new Date(y.createdAt as unknown as string).getTime() - new Date(x.createdAt as unknown as string).getTime());
    }
    return map;
  });

  readonly attachmentCountByCard = computed(() => {
    // Cards with a loaded detail have their full attachment rows in cardAttachments,
    // so trust the row count there. Other cards keep the summary attachmentCount,
    // which the socket events maintain in lockstep with cardAttachments.
    const detailed = this.detailedCards();
    const rowsByCard = new Map<string, number>();
    for (const attachment of this.cardAttachments()) {
      rowsByCard.set(attachment.cardId, (rowsByCard.get(attachment.cardId) ?? 0) + 1);
    }
    const map = new Map<string, number>();
    for (const card of this.cards()) {
      if (detailed.has(card.id)) {
        map.set(card.id, rowsByCard.get(card.id) ?? 0);
      } else if ("attachmentCount" in card) {
        map.set(card.id, card.attachmentCount);
      }
    }
    return map;
  });

  readonly coverAttachmentById = computed(() =>
    new Map(this.cardAttachments().map((attachment) => [attachment.id, attachment])),
  );

  readonly coverUrlByCard = computed(() => {
    const map = new Map<string, string>();
    for (const card of this.cards()) {
      if ("coverUrl" in card && card.coverUrl) map.set(card.id, card.coverUrl);
    }
    return map;
  });

  readonly customFieldValuesByCardAndField = computed(() => {
    const map = new Map<string, Map<string, CardCustomFieldValue>>();
    for (const value of this.customFieldValues()) {
      let valuesByField = map.get(value.cardId);
      if (!valuesByField) {
        valuesByField = new Map<string, CardCustomFieldValue>();
        map.set(value.cardId, valuesByField);
      }
      valuesByField.set(value.fieldId, value);
    }
    return map;
  });

  attachmentsForCard(cardId: string): CardAttachmentRow[] {
    return this.attachmentsByCard().get(cardId) ?? EMPTY_ATTACHMENTS;
  }

  private readonly agentRunsByCard = computed(() => {
    const map = new Map<string, WireAgentRun[]>();
    for (const run of this.agentRuns().values()) {
      const runs = map.get(run.cardId);
      if (runs) runs.push(run);
      else map.set(run.cardId, [run]);
    }
    for (const runs of map.values()) runs.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    return map;
  });

  /** Every run known for the card, newest first. */
  agentRunsForCard(cardId: string): WireAgentRun[] {
    return this.agentRunsByCard().get(cardId) ?? EMPTY_AGENT_RUNS;
  }

  /** Runs currently in flight: these drive the "agent working" chip on the card tile. */
  liveAgentRunsForCard(cardId: string): WireAgentRun[] {
    const runs = this.agentRunsForCard(cardId);
    return runs.length === 0 ? runs : runs.filter((run) => LIVE_AGENT_RUN_STATUSES.has(run.status));
  }

  upsertAgentRun(run: WireAgentRun) {
    this.agentRuns.update((runs) => {
      const existing = runs.get(run.id);
      // Events can arrive out of order across reconnects; never let an older snapshot win.
      if (existing && String(existing.updatedAt) > String(run.updatedAt)) return runs;
      const next = new Map(runs);
      next.set(run.id, run);
      return next;
    });
  }

  mergeAgentRuns(incoming: WireAgentRun[]) {
    if (incoming.length === 0) return;
    this.agentRuns.update((runs) => {
      const next = new Map(runs);
      for (const run of incoming) {
        const existing = next.get(run.id);
        if (!existing || String(existing.updatedAt) <= String(run.updatedAt)) next.set(run.id, run);
      }
      return next;
    });
  }

  /**
   * Board-open seed: the server's live-run list is authoritative, so any run we still hold as live
   * but the server no longer does (ended while we were offline) is dropped rather than left spinning.
   */
  setBoardLiveAgentRuns(live: WireAgentRun[]) {
    const liveIds = new Set(live.map((run) => run.id));
    this.agentRuns.update((runs) => {
      const next = new Map<string, WireAgentRun>();
      for (const run of runs.values()) {
        if (!LIVE_AGENT_RUN_STATUSES.has(run.status) || liveIds.has(run.id)) next.set(run.id, run);
      }
      for (const run of live) next.set(run.id, run);
      return next;
    });
  }

  checklistsForCard(cardId: string): WireCardChecklist[] {
    return this.detailedCards().get(cardId)?.checklists ?? EMPTY_CHECKLISTS;
  }

  isCardChecklistExpanded(cardId: string): boolean {
    return this.expandedChecklistCardIds().has(cardId);
  }

  setCardChecklistExpanded(cardId: string, expanded: boolean) {
    this.expandedChecklistCardIds.update((ids) => {
      const next = new Set(ids);
      if (expanded) next.add(cardId);
      else next.delete(cardId);
      return next;
    });
  }

  closeCardChecklists() {
    if (this.expandedChecklistCardIds().size === 0) return;
    this.expandedChecklistCardIds.set(new Set());
  }

  appliedChecklistTemplateIdsForCard(cardId: string): string[] {
    return this.detailedCards().get(cardId)?.appliedChecklistTemplateIds ?? [];
  }

  attachmentCountForCard(cardId: string): number {
    return this.attachmentCountByCard().get(cardId) ?? 0;
  }

  commentCountForCard(cardId: string): number {
    return this.commentCounts().get(cardId) ?? 0;
  }

  coverAttachmentFor(card: AnyCard): CardAttachmentRow | null {
    const cover = (card as Card).coverAttachmentId;
    if (!cover) return null;
    return this.coverAttachmentById().get(cover) ?? null;
  }

  coverUrlForCard(card: AnyCard): string | null {
    const attachment = this.coverAttachmentFor(card);
    return attachment?.thumbnailUrl ?? attachment?.url ?? this.coverUrlByCard().get(card.id) ?? null;
  }

  customFieldValuesForCard(cardId: string): Map<string, CardCustomFieldValue> {
    return this.customFieldValuesByCardAndField().get(cardId) ?? EMPTY_FIELD_VALUES;
  }

  hydrate(payload: {
    board: Board;
    workspaceClientId?: string | null;
    workspaceKind?: "standard" | "board";
    workspaceInactiveCardsDays?: number;
    organisationInProgressEnabled?: boolean;
    features?: WorkspaceFeatures;
    workspaceInProgressAlertDays?: number;
    workspaceTimeZone?: string;
    workspaceCardKeyPrefixes?: string[];
    boardLinkingEnabled?: boolean;
    notesEnabled?: boolean;
    boardSyncAllowed?: boolean;
    hasMirrors?: boolean;
    lists: AnyList[];
    cards: AnyCard[];
    separators?: AnySeparator[];
    customFields: AnyCustomField[];
    cardLabels: (CardLabel | WireCardLabel)[];
    checklistTemplates?: WireChecklistTemplate[];
    members: WireBoardMemberUser[];
    viewerRole: BoardRole;
    viewerSource?: "board" | "workspace";
    viewerCanAccessWorkspace?: boolean;
    viewerIsWorkspaceAdmin?: boolean;
    viewerAssignedItemsOnly?: boolean;
    customFieldValuesComplete?: boolean;
  }) {
    const currentBoardId = this.board()?.id;
    if (currentBoardId && currentBoardId !== payload.board.id) {
      this.removedBoardMemberIds.clear();
      // A different board is a fresh context — recent-card retention from the previous board must
      // not leak into it.
      this.recentlyAddedCardAt.clear();
    }
    this.workspaceService.registerBoards(payload.board.workspaceId, [
      { id: payload.board.id, name: payload.board.name, icon: payload.board.icon, iconColor: payload.board.iconColor },
    ]);
    this.workspaceService.cacheLists(payload.board.workspaceId, payload.lists as List[]);
    this.board.set(payload.board);
    this.workspaceClientId.set(payload.workspaceClientId ?? null);
    this.workspaceKind.set(payload.workspaceKind ?? null);
    this.inactiveCardsDays.set(payload.workspaceInactiveCardsDays ?? DEFAULT_INACTIVE_CARDS_DAYS);
    this.organisationInProgressEnabled.set(payload.organisationInProgressEnabled !== false);
    this.features.set(payload.features ?? ALL_WORKSPACE_FEATURES_ENABLED);
    this.inProgressAlertDays.set(payload.workspaceInProgressAlertDays ?? DEFAULT_IN_PROGRESS_ALERT_DAYS);
    this.workspaceTimeZone.set(payload.workspaceTimeZone ?? "UTC");
    this.workspaceCardKeyPrefixes.set(payload.workspaceCardKeyPrefixes ?? []);
    this.boardLinkingEnabled.set(payload.boardLinkingEnabled !== false);
    this.notesEnabled.set(payload.notesEnabled !== false);
    this.boardSyncAllowed.set(payload.boardSyncAllowed !== false);
    this.hasMirrorsAtHydration.set(payload.hasMirrors === true);
    this.lists.set(payload.lists);
    // Merge back any server-confirmed card this (possibly stale) payload omits: a refresh whose GET
    // predates a just-created card would otherwise blank it here. See recentlyAddedCardAt.
    const payloadCardIds = new Set(payload.cards.map((card) => card.id));
    const retained = this.retainedRecentCards(payloadCardIds);
    const retainedCardIds = new Set(retained.map((card) => card.id));
    // Capture the retained cards' denormalized rows before the payload overwrites the signals below,
    // so their assignees/labels/comment counts survive the rebuild.
    const retainedAssignees = retained.length
      ? this.cardAssignees().filter((a) => retainedCardIds.has(a.cardId))
      : [];
    const retainedLabelAssignments = retained.length
      ? this.cardLabelAssignments().filter((la) => retainedCardIds.has(la.cardId))
      : [];
    const retainedCommentCounts = retained.length
      ? [...this.commentCounts()].filter(([cardId]) => retainedCardIds.has(cardId))
      : [];
    this.cards.set(retained.length ? [...payload.cards, ...retained] : payload.cards);
    this.separators.set(payload.separators ?? []);
    this.customFields.set(payload.customFields);
    // A reconnect/desync refresh re-runs hydrate while a card detail can be open. The
    // summary payload is lossy for detail-only state (it inlines only showOnCard field
    // values, carries an attachment count but no rows, etc.), so blanking that state
    // makes an open card flicker empty until /cards/:id/detail refetches — which a
    // transient re-join doesn't trigger. Keep the locally loaded detail for any card
    // still present in the payload; the per-card refetch reconciles it shortly after.
    // Retained cards count as present so an open detail of a just-created card isn't blanked.
    const presentCardIds = new Set([...payloadCardIds, ...retainedCardIds]);
    const retainedDetailIds = new Set(
      [...this.detailedCards().keys()].filter((id) => presentCardIds.has(id)),
    );
    // Inline values cover showOnCard fields only. For cards whose detail we retain, keep
    // the full value set loaded via setCardDetail so hidden-field values don't blank.
    const inlineCfValues = payload.cards.flatMap((card) => "customFieldValues" in card ? card.customFieldValues : []);
    const preservedCfValues = this.customFieldValues().filter((value) => retainedDetailIds.has(value.cardId));
    this.customFieldValues.set([
      ...preservedCfValues,
      ...inlineCfValues.filter((value) => !retainedDetailIds.has(value.cardId)),
    ]);
    // Older payloads (and offline snapshots) omit the flag; treat those as complete so we
    // never block on a fetch that older servers/caches can't satisfy.
    this.customFieldValuesComplete.set(payload.customFieldValuesComplete ?? true);
    this.cardLabels.set(payload.cardLabels);
    this.checklistTemplates.set(payload.checklistTemplates ?? []);
    this.cardLabelAssignments.set([
      ...payload.cards.flatMap((card) =>
        "labelIds" in card ? card.labelIds.map((labelId) => ({ cardId: card.id, labelId, assignedAt: new Date() })) : [],
      ),
      ...retainedLabelAssignments,
    ]);
    this.members.set(payload.members);
    this.assignableMembers.set(payload.members);
    this.viewerRole.set(payload.viewerRole);
    this.viewerSource.set(payload.viewerSource ?? null);
    this.viewerCanAccessWorkspace.set(payload.viewerCanAccessWorkspace ?? payload.viewerSource !== "board");
    this.viewerIsWorkspaceAdmin.set(payload.viewerIsWorkspaceAdmin ?? false);
    this.viewerAssignedItemsOnly.set(payload.viewerAssignedItemsOnly ?? false);
    this.cardAssignees.set([
      ...payload.cards.flatMap((card) =>
        "assigneeIds" in card ? card.assigneeIds.map((userId) => ({ cardId: card.id, userId, assignedAt: new Date() })) : [],
      ),
      ...retainedAssignees,
    ]);
    this.commentCounts.set(new Map([
      ...payload.cards
        .filter((card): card is WireCardSummary => "commentCount" in card)
        .map((card): [string, number] => [card.id, card.commentCount]),
      ...retainedCommentCounts,
    ]));
    // attachmentCountByCard trusts these rows for detailed cards, so counts stay correct.
    this.cardAttachments.update((attachments) =>
      attachments.filter((a) => retainedDetailIds.has(a.cardId)),
    );
    this.replaceDetailedCards(new Map([...this.detailedCards()].filter(([cardId]) => presentCardIds.has(cardId))));
    // Reapply successful removals last: stale requests can contain the old roster, compact-card
    // assignee ids, and retained checklist details, all of which must stay removed locally.
    for (const userId of this.removedBoardMemberIds) this.removeBoardMember(userId);
    this.resetAppliedEventIds();
  }

  /** Replace the inline (showOnCard-only) values with the full board set once loaded. */
  setAllCustomFieldValues(values: CardCustomFieldValue[]) {
    this.customFieldValues.set(values);
    this.customFieldValuesComplete.set(true);
  }

  /**
   * Merge a batch of full value rows without dropping values for cards outside the batch.
   * Used by cross-board consumers, where setAllCustomFieldValues would clobber other boards' values.
   */
  mergeCustomFieldValues(values: CardCustomFieldValue[]) {
    if (values.length === 0) return;
    this.customFieldValues.update((current) => {
      const byKey = new Map(current.map((v) => [`${v.cardId}:${v.fieldId}`, v]));
      for (const value of values) byKey.set(`${value.cardId}:${value.fieldId}`, value);
      return [...byKey.values()];
    });
  }

  /** Includes clear tombstones so an absent value cannot hide a newer SET/CLEAR sequence. */
  customFieldValueRevision(cardId: string, fieldId: string): number {
    const key = `${cardId}:${fieldId}`;
    let revision = this.customFieldValueRevisions.get(key);
    if (revision === undefined) {
      revision = ++this.customFieldValueRevisionSeq;
      this.customFieldValueRevisions.set(key, revision);
    }
    return revision;
  }

  /** Upsert a single value row by its composite (cardId, fieldId) key. */
  upsertCustomFieldValue(value: CardCustomFieldValue) {
    this.customFieldValueRevisions.set(`${value.cardId}:${value.fieldId}`, ++this.customFieldValueRevisionSeq);
    this.customFieldValues.update((values) => {
      const exists = values.some((v) => v.cardId === value.cardId && v.fieldId === value.fieldId);
      return exists
        ? values.map((v) => (v.cardId === value.cardId && v.fieldId === value.fieldId ? value : v))
        : [...values, value];
    });
  }

  /** Remove a single value row. */
  clearCustomFieldValue(cardId: string, fieldId: string) {
    this.customFieldValueRevisions.set(`${cardId}:${fieldId}`, ++this.customFieldValueRevisionSeq);
    this.customFieldValues.update((values) => values.filter((v) => v.cardId !== cardId || v.fieldId !== fieldId));
  }

  markCfValuesLoadedForBoard(boardId: string) {
    this.fullyLoadedCfValueBoardIds.add(boardId);
  }

  hasFullCfValuesForBoard(boardId: string): boolean {
    return this.fullyLoadedCfValueBoardIds.has(boardId);
  }

  clear() {
    // Do not reset the counter: a queued acknowledgement from an earlier board lifecycle must
    // never compare equal to a newly captured absent-field revision after this map is cleared.
    this.customFieldValueRevisions.clear();
    // clear() starts a different route lifecycle; removal tombstones only protect refreshes of the
    // current board and must not hide the same user on a board visited afterward.
    this.removedBoardMemberIds.clear();
    this.recentlyAddedCardAt.clear();
    this.customFieldValuesComplete.set(true);
    this.fullyLoadedCfValueBoardIds.clear();
    this.board.set(null);
    this.workspaceClientId.set(null);
    this.workspaceKind.set(null);
    this.inactiveCardsDays.set(DEFAULT_INACTIVE_CARDS_DAYS);
    this.organisationInProgressEnabled.set(true);
    this.features.set(ALL_WORKSPACE_FEATURES_ENABLED);
    this.inProgressAlertDays.set(DEFAULT_IN_PROGRESS_ALERT_DAYS);
    this.workspaceTimeZone.set("UTC");
    this.workspaceCardKeyPrefixes.set([]);
    this.boardLinkingEnabled.set(true);
    this.notesEnabled.set(true);
    this.boardSyncAllowed.set(true);
    this.hasMirrorsAtHydration.set(false);
    this.lists.set([]);
    this.cards.set([]);
    this.separators.set([]);
    this.detailedCards.set(new Map());
    this.detailCacheRecency.clear();
    this.cardDetailRealtimeRevisions.clear();
    this.customFields.set([]);
    this.customFieldValues.set([]);
    this.cardLabels.set([]);
    this.checklistTemplates.set([]);
    this.cardLabelAssignments.set([]);
    this.members.set([]);
    this.assignableMembers.set([]);
    this.viewerRole.set(null);
    this.viewerSource.set(null);
    this.viewerCanAccessWorkspace.set(false);
    this.viewerIsWorkspaceAdmin.set(false);
    this.viewerAssignedItemsOnly.set(false);
    this.cardAssignees.set([]);
    this.cardAttachments.set([]);
    this.commentCounts.set(new Map());
    this.agentRuns.set(new Map());
    this.expandedChecklistCardIds.set(new Set());
    this.resetAppliedEventIds();
  }

  setCardAssignees(cardId: string, userIds: string[]) {
    this.cardAssignees.update((as) => [
      ...as.filter((a) => a.cardId !== cardId),
      ...userIds.map((userId) => ({ cardId, userId, assignedAt: new Date() })),
    ]);
  }

  removeBoardMember(userId: string) {
    // Membership is the board's access and assignment boundary. Apply every local consequence in
    // one idempotent operation so the initiating mutation and realtime peers cannot drift apart.
    this.removedBoardMemberIds.add(userId);
    this.members.update((members) => members.filter((member) => member.userId !== userId));
    this.assignableMembers.update((members) => members.filter((member) => member.userId !== userId));
    this.removeMemberAssignments(userId);
  }

  upsertBoardMember(member: WireBoardMemberUser) {
    // A genuine add/update supersedes any prior local removal tombstone (for example, when an
    // administrator removes and later re-adds the same person without leaving the board).
    this.removedBoardMemberIds.delete(member.userId);
    const upsert = (members: WireBoardMemberUser[]) => [
      ...members.filter((current) => current.userId !== member.userId),
      member,
    ];
    this.members.update(upsert);
    this.assignableMembers.update(upsert);
  }

  removeMemberAssignments(userId: string) {
    // Membership removal is itself authoritative: clear local participation immediately even if
    // the follow-up per-card realtime events are delayed. Those events can still reconcile the
    // final assignee sets afterward.
    this.cardAssignees.update((assignments) => assignments.filter((assignment) => assignment.userId !== userId));
    const changedCardIds: string[] = [];
    this.detailedCards.update((cards) => {
      let changed = false;
      const next = new Map(cards);
      for (const [cardId, detail] of cards) {
        let cardChanged = false;
        const checklists = detail.checklists.map((checklist) => ({
          ...checklist,
          items: checklist.items.map((item) => {
            if (item.assigneeId !== userId) return item;
            cardChanged = true;
            return { ...item, assigneeId: null };
          }),
        }));
        if (!cardChanged) continue;
        changed = true;
        changedCardIds.push(cardId);
        next.set(cardId, { ...detail, checklists });
      }
      return changed ? next : cards;
    });
    for (const cardId of changedCardIds) this.noteCardDetailRealtimeMutation(cardId);
  }

  /**
   * `clock` is the server's persisted time-in-progress clock (a move response, `card:moved`, or the
   * card's own previous value when rolling back), taken as-is. Omitted only for optimistic moves:
   * the card keeps its current clock until the authoritative value lands, which it does even when
   * the echo matches the optimistic placement. The client never derives a clock, so every surface
   * agrees with the trigger regardless of device clocks or delivery delay.
   */
  moveCard(cardId: string, listId: string, position: string, clock?: ReportedInProgressClock) {
    // Skip echoes of a move we already applied optimistically: rebuilding the cards array
    // changes its identity and re-fires every derived computed (visibleCardsByList, etc.)
    // for no visible change. Only rebuild when the list, position or clock actually differs.
    const current = this.cardById(cardId);
    if (!current) return;
    const reported = clock && resolveInProgressClock(current, clock);
    const samePlace = current.listId === listId && current.position === position;
    if (samePlace && (!reported || sameInProgressClock(current, reported))) return;
    if (samePlace) {
      // Only the server's clock differs from the optimistic guess: settle it without a second
      // move/activity publication.
      this.cards.update((cs) => cs.map((c) => (c.id === cardId ? { ...c, ...reported } as AnyCard : c)));
      this.bumpCardMutationSeq();
      return;
    }
    // Move and activity are one publication. The socket echo must not follow this with an
    // unconditional touch that republishes an already-applied optimistic move.
    const updatedAt = new Date();
    this.cards.update((cs) =>
      cs.map((c) => (c.id === cardId ? { ...c, listId, position, updatedAt, ...reported } as AnyCard : c)),
    );
    this.bumpCardMutationSeq();
  }

  /**
   * Shows a card move at once, sends it, and settles it through `settleOptimisticWrite`: neither a
   * late response nor a failure may undo a newer move of the same card that realtime delivered
   * meanwhile. Every board surface that moves one card (drop, table status, card detail) uses this.
   */
  async sendCardMove(
    cardId: string,
    listId: string,
    position: string,
    request: () => Promise<{ id: string; listId: string; position: string } & ReportedInProgressClock>,
  ): Promise<void> {
    const previous = this.cardById(cardId);
    if (!previous) return;
    this.moveCard(cardId, listId, position);
    const optimistic = { listId, position };
    await settleOptimisticWrite({
      showing: () => holdsPlacement(this.cardById(cardId), optimistic),
      request,
      settle: (moved) => this.moveCard(moved.id, moved.listId, moved.position, moved),
      // Normalised, so a compact card missing null/zero clock fields still restores them.
      rollback: () => this.moveCard(previous.id, previous.listId, previous.position, resolveInProgressClock(previous, previous)),
    });
  }

  isListInProgress(listId: string): boolean {
    return this.inProgressEnabled() && this.lists().some((list) => list.id === listId && list.inProgress);
  }

  /**
   * Child-resource and move events persist the card timestamp on the server but intentionally carry
   * only their focused payload. Mirror that activity locally so stale-card UI clears immediately;
   * the next card payload supplies the authoritative server timestamp.
   */
  touchCardActivity(cardId: string, updateSummary = true) {
    // Move events already published the summary timestamp (including optimistic moves). Only
    // reconcile the cached detail then; a failed optimistic request never touches that cache.
    const updatedAt = updateSummary ? new Date() : this.cardById(cardId)?.updatedAt;
    if (!updatedAt) return;
    if (updateSummary) this.cards.update((cards) => cards.map((card) => card.id === cardId ? { ...card, updatedAt } : card));
    this.detailedCards.update((details) => {
      const detail = details.get(cardId);
      if (!detail || new Date(detail.card.updatedAt).getTime() === new Date(updatedAt).getTime()) return details;
      const next = new Map(details);
      next.set(cardId, { ...detail, card: { ...detail.card, updatedAt } });
      return next;
    });
    if (updateSummary) this.bumpCardMutationSeq();
  }

  addSeparator(separator: AnySeparator) {
    this.separators.update((separators) => (separators.some((s) => s.id === separator.id) ? separators : [...separators, separator]));
  }

  updateSeparator(separator: AnySeparator) {
    this.separators.update((separators) => separators.map((s) => (s.id === separator.id ? separator : s)));
  }

  moveSeparator(separatorId: string, listId: string, position: string) {
    const current = this.separatorsById().get(separatorId);
    if (current && current.listId === listId && current.position === position) return;
    this.separators.update((separators) =>
      separators.map((separator) => (separator.id === separatorId ? { ...separator, listId, position } : separator)),
    );
  }

  rebalanceSeparators(positions: { id: string; position: string }[]) {
    const positionsById = new Map(positions.map((p) => [p.id, p.position]));
    this.separators.update((separators) =>
      separators.map((separator) => {
        const position = positionsById.get(separator.id);
        return position ? { ...separator, position } : separator;
      }),
    );
  }

  removeSeparator(separatorId: string) {
    this.separators.update((separators) => separators.filter((separator) => separator.id !== separatorId));
  }

  rebalanceCards(positions: { id: string; position: string }[]) {
    const positionsById = new Map(positions.map((p) => [p.id, p.position]));
    let appliedKnownCard = false;
    this.cards.update((cs) =>
      cs.map((c) => {
        // Cross-board consumers can receive per-board rebalance events where hidden or unassigned
        // cards appear in the payload; known ids update, unknown ids are intentionally ignored.
        const position = positionsById.get(c.id);
        if (!position) return c;
        appliedKnownCard = true;
        return { ...c, position };
      }),
    );
    // A rebalance is a server-confirmed position change, so it must advance the mutation revision
    // like moves/creates — otherwise a stale refresh whose GET predates the rebalance (emitted just
    // before its paired card:moved/created) can overwrite the new sibling positions with no
    // follow-up refetch. Skip the bump when nothing known changed so a rebalance carrying only
    // unknown ids in a filtered cross-board view does not trigger a needless convergence refresh.
    if (appliedKnownCard) this.bumpCardMutationSeq();
  }

  removeCard(cardId: string) {
    this.removeCardCollections(new Set([cardId]));
    this.cards.update((cs) => cs.filter((c) => c.id !== cardId));
    // Stop protecting a card that is now gone locally so a later hydrate can't resurrect it.
    this.recentlyAddedCardAt.delete(cardId);
    this.bumpCardMutationSeq();
  }

  /** `blockedByCount` arrives with a card moved in from another board; a new card has none. */
  addCard(card: AnyCard, blockedByCount?: number) {
    let added = false;
    this.cards.update((cs) => {
      if (cs.some((c) => c.id === card.id)) return cs;
      added = true;
      const summary = this.summaryFromCard(card);
      return [...cs, blockedByCount === undefined || !("hasDescription" in summary) ? summary : { ...summary, blockedByCount }];
    });
    // Only track a genuine append (not a deduped echo of a card we already show), so hydrate
    // retention protects it against a racing stale refresh until the server catches up.
    if (added) this.recentlyAddedCardAt.set(card.id, Date.now());
    this.bumpCardMutationSeq();
  }

  /**
   * Recently added, server-confirmed cards that a hydrate payload omits and should be merged back
   * in. Prunes tracking for cards the payload now includes (server caught up), that have aged past
   * the TTL, or that are gone locally. Also skips any that have since been archived/completed
   * locally, since those axes are the only legitimate reasons a fresh payload excludes a card — a
   * brand-new card is neither, so its absence from a payload is staleness, not a filter. Reads the
   * pre-hydrate `cards` (hydrate calls this before it overwrites the signal). See recentlyAddedCardAt.
   */
  private retainedRecentCards(payloadCardIds: Set<string>): AnyCard[] {
    if (this.recentlyAddedCardAt.size === 0) return [];
    const now = Date.now();
    const localById = this.cardsById();
    const retained: AnyCard[] = [];
    for (const [cardId, addedAt] of this.recentlyAddedCardAt) {
      const local = localById.get(cardId);
      if (
        payloadCardIds.has(cardId) ||
        now - addedAt > BoardState.RECENTLY_ADDED_CARD_TTL_MS ||
        !local
      ) {
        this.recentlyAddedCardAt.delete(cardId);
        continue;
      }
      if (local.archivedAt || local.completedAt) continue;
      retained.push(local);
    }
    return retained;
  }

  /**
   * `blockedByCount` comes from `card:updated` only when the server knows it changed; otherwise the
   * tile keeps its current count, since a full card row carries none.
   */
  updateCard(card: AnyCard, blockedByCount?: number) {
    this.cards.update((cs) => cs.map((c) => {
      if (c.id !== card.id) return c;
      const next = this.summaryFromCard(card, c);
      return blockedByCount === undefined || !("hasDescription" in next) ? next : { ...next, blockedByCount };
    }));
    this.bumpCardMutationSeq();
    if (!("hasDescription" in card)) {
      this.detailedCards.update((cards) => {
        const existing = cards.get(card.id);
        if (!existing) return cards;
        const next = new Map(cards);
        next.set(card.id, { ...existing, card: card as WireCard });
        return next;
      });
    }
  }

  updateCardKeyPrefix(prefix: string) {
    // Prefix changes are workspace-wide. Recompute loaded identities from their immutable number
    // instead of waiting for (or emitting) one card event per board card.
    this.cards.update((cards) => cards.map((card) => ({ ...card, key: `${prefix}-${card.number}` })));
    this.detailedCards.update((details) => new Map(Array.from(details, ([cardId, detail]) => [
      cardId,
      { ...detail, card: { ...detail.card, key: `${prefix}-${detail.card.number}` } },
    ])));
    this.bumpCardMutationSeq();
  }

  incrementAttachmentCount(cardId: string) {
    this.adjustAttachmentCount(cardId, 1);
  }

  decrementAttachmentCount(cardId: string) {
    this.adjustAttachmentCount(cardId, -1);
  }

  detailForCard(cardId: string): WireCardDetail | null {
    const detail = this.detailedCards().get(cardId) ?? null;
    // Not a pure accessor: a hit marks the card as most-recently-used so the bounded detail LRU
    // (see replaceDetailedCards) evicts genuinely cold drawers rather than ones still on screen.
    // Safe to call from templates/computeds — this mutates a plain Map, not a signal, so it neither
    // triggers change detection nor counts as a signal write.
    if (detail) this.touchDetailedCard(cardId);
    return detail;
  }

  /** Current realtime-mutation revision for a card's detail-scoped state. See cardDetailRealtimeRevisions. */
  cardDetailRealtimeRevision(cardId: string): number {
    return this.cardDetailRealtimeRevisions.get(cardId) ?? 0;
  }

  /** Record that a realtime event mutated a card's detail-scoped state. Called from BoardSocketBridge. */
  noteCardDetailRealtimeMutation(cardId: string): void {
    const revision = (this.cardDetailRealtimeRevisions.get(cardId) ?? 0) + 1;
    this.cardDetailRealtimeRevisions.delete(cardId);
    this.cardDetailRealtimeRevisions.set(cardId, revision);
    if (this.cardDetailRealtimeRevisions.size <= BoardState.REALTIME_REVISION_LIMIT) return;
    // Never discard a revision guarding a currently cached/open detail request; evict the oldest
    // summary-only card instead. This bounds long cross-board sessions without weakening the
    // stale-response guard for the small detail LRU.
    for (const staleCardId of this.cardDetailRealtimeRevisions.keys()) {
      if (this.detailedCards().has(staleCardId)) continue;
      this.cardDetailRealtimeRevisions.delete(staleCardId);
      break;
    }
  }

  private snapshotMemo: {
    cardId: string;
    detail: WireCardDetail;
    card: AnyCard | undefined;
    attachments: CardAttachmentRow[];
    customFieldValues: CardCustomFieldValue[];
    labelIds: string[];
    assigneeIds: string[];
    snapshot: WireCardDetail;
  } | null = null;

  /**
   * Assemble storage/network reconciliation from the same collections the live drawer reads.
   * The per-card collections are rebuilt on any board event and the drawer persists by identity,
   * so the previous snapshot is returned while this card's own slices are unchanged; otherwise
   * every edit to an unrelated card would write the open card to storage again.
   */
  detailSnapshotForCard(cardId: string): WireCardDetail | null {
    const detail = this.detailForCard(cardId);
    if (!detail) return null;
    const current = this.cardById(cardId);
    const attachments = this.attachmentsForCard(cardId);
    const customFieldValues = [...this.customFieldValuesForCard(cardId).values()];
    const labelIds = this.labelIdsForCard(cardId);
    const assigneeIds = this.assigneeIdsForCard(cardId);
    const memo = this.snapshotMemo;
    if (memo && memo.cardId === cardId && memo.detail === detail && memo.card === current
      && sameItems(memo.attachments, attachments) && sameItems(memo.customFieldValues, customFieldValues)
      && sameItems(memo.labelIds, labelIds) && sameItems(memo.assigneeIds, assigneeIds)) return memo.snapshot;
    // Carry current summary fields without turning the full card into a summary-shaped object.
    const card = Object.fromEntries(Object.keys(detail.card).map((key) => [
      key, current && key in current ? current[key as keyof AnyCard] : detail.card[key as keyof WireCard],
    ])) as WireCard;
    const snapshot = { ...detail, card, attachments, customFieldValues, labelIds, assigneeIds };
    this.snapshotMemo = { cardId, detail, card: current, attachments, customFieldValues, labelIds, assigneeIds, snapshot };
    return snapshot;
  }

  private replayingDetail = false;
  private readonly pendingDetailReads = new Map<string, Set<{ events: { revision?: string; replay: () => void }[] }>>();

  /** Retain only events racing an active read; cleanup on response, cancellation and card close. */
  beginCardDetailRead(cardId: string) {
    const read = { events: [] as { revision?: string; replay: () => void }[] };
    const reads = this.pendingDetailReads.get(cardId) ?? new Set();
    reads.add(read);
    this.pendingDetailReads.set(cardId, reads);
    const cancel = () => {
      reads.delete(read);
      if (!reads.size) this.pendingDetailReads.delete(cardId);
    };
    return {
      cancel,
      apply: (detail: WireCardDetail) => {
        cancel();
        // A response below the cached revision is applied all the same. Requests are single-flight,
        // so that only happens after the server's counters restarted (restore, reset), and keeping
        // the cached copy would then refuse every fresh read until the card left the LRU.
        this.setCardDetail(detail);
        // The server reads the card-local revision with the card, before loading its detail rows.
        // Triggers advance it in each mutation transaction; publication reads committed revisions.
        // Events at/below the response watermark are already represented. Newer events replace
        // stale values (including deletions) while the response hydrates otherwise missing data.
        // This also handles first open, where rejecting the whole response would require a retry.
        let revision = detail.revision;
        this.replayingDetail = true;
        try {
          for (const event of read.events) {
            if (!detail.revision || !event.revision || BigInt(event.revision) > BigInt(detail.revision)) event.replay();
            if (event.revision && (!revision || BigInt(event.revision) > BigInt(revision))) revision = event.revision;
          }
        } finally {
          this.replayingDetail = false;
        }
        const reconciled = { ...this.detailSnapshotForCard(cardId)!, revision };
        this.detailedCards.update((details) => new Map(details).set(cardId, reconciled));
        // Summary deltas were already applied when the event arrived. Derive exact totals after
        // replay, instead of double-counting those deltas (nested checklist items are not badges).
        const items = reconciled.checklists.filter((checklist) => !checklist.parentItemId).flatMap((checklist) => checklist.items);
        this.cards.update((cards) => cards.map((card) => card.id === cardId && "checklistTotalCount" in card ? {
          ...card,
          checklistTotalCount: items.length,
          checklistDoneCount: items.filter((item) => item.completedAt).length,
          attachmentCount: reconciled.attachments.length,
        } : card));
        return reconciled;
      },
    };
  }

  reconcileDetailEvent(apply: () => void, replay: (cardId: string) => void, revision?: string | ((cardId: string) => string | undefined)) {
    const before = [...this.pendingDetailReads].map(([cardId, reads]) => ({
      cardId, reads, version: this.cardDetailRealtimeRevision(cardId),
    }));
    apply();
    for (const { cardId, reads, version } of before) {
      if (version === this.cardDetailRealtimeRevision(cardId)) continue;
      for (const read of reads) read.events.push({ revision: typeof revision === "function" ? revision(cardId) : revision, replay: () => replay(cardId) });
    }
  }

  setCardDetail(detail: WireCardDetail) {
    // The detail drawer becomes the freshest source for one card. Mirror that payload
    // back into the summary collections so list tiles and the open detail stay in sync.
    const nextDetails = new Map(this.detailedCards());
    nextDetails.set(detail.card.id, detail);
    this.touchDetailedCard(detail.card.id);
    this.replaceDetailedCards(nextDetails);
    this.updateCard(detail.card);
    this.customFieldValues.update((values) => [
      ...values.filter((value) => value.cardId !== detail.card.id),
      ...detail.customFieldValues,
    ]);
    this.cardLabelAssignments.update((assignments) => [
      ...assignments.filter((assignment) => assignment.cardId !== detail.card.id),
      ...detail.labelIds.map((labelId) => ({ cardId: detail.card.id, labelId, assignedAt: new Date() })),
    ]);
    this.setCardAssignees(detail.card.id, detail.assigneeIds);
    this.cardAttachments.update((attachments) => [
      ...attachments.filter((attachment) => attachment.cardId !== detail.card.id),
      ...detail.attachments,
    ]);
  }

  /**
   * Linked items change only through `card:links:changed` re-reads, never through another realtime
   * event, so replacing just this slice cannot revert newer state the way a stale /detail could.
   */
  setCardLinkedItems(cardId: string, linkedNotes: LinkedInternalSummary[]) {
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      next.set(cardId, { ...detail, linkedNotes });
      return next;
    });
  }

  setCardRelations(cardId: string, response: CardRelationsResponse) {
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      next.set(cardId, { ...detail, relations: response.relations, hiddenBlockerCount: response.hiddenBlockerCount });
      return next;
    });
  }

  addChecklist(cardId: string, checklist: WireCardChecklist) {
    const existed = this.checklistsForCard(cardId).some((c) => c.id === checklist.id);
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      next.set(cardId, {
        ...detail,
        checklists: this.sortChecklists([...detail.checklists.filter((c) => c.id !== checklist.id), checklist]),
      });
      return next;
    });
    if (!existed && checklist.parentItemId === null && checklist.items.length > 0) {
      this.adjustChecklistCounts(cardId, checklist.items.filter((item) => item.completedAt).length, checklist.items.length);
    }
  }

  updateChecklist(cardId: string, checklist: WireCardChecklist) {
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      next.set(cardId, {
        ...detail,
        checklists: this.sortChecklists(detail.checklists.map((c) => (c.id === checklist.id ? checklist : c))),
      });
      return next;
    });
  }

  moveChecklist(cardId: string, checklistId: string, position: string) {
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      next.set(cardId, {
        ...detail,
        checklists: this.sortChecklists(detail.checklists.map((c) => (c.id === checklistId ? { ...c, position } : c))),
      });
      return next;
    });
  }

  /**
   * `summary` is the server's description of the deleted checklist (see the event contract). It is
   * the only source for the badge adjustment when this client never opened the card: with no cached
   * detail there is nothing local to subtract, and the tile would keep showing e.g. 1/3 forever.
   */
  removeChecklist(
    cardId: string,
    checklistId: string,
    summary?: { checklistParentItemId: string | null; itemCount: number; completedItemCount: number },
  ) {
    const removed = this.checklistsForCard(cardId).find((c) => c.id === checklistId);
    const removedItemIds = new Set(removed?.items.map((item) => item.id) ?? []);
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      // Deleting a top-level checklist cascades through its items to their detail checklists in
      // Postgres. Mirror that one-level cascade locally because the server emits one delete event.
      next.set(cardId, {
        ...detail,
        checklists: detail.checklists.filter((c) => c.id !== checklistId && !removedItemIds.has(c.parentItemId ?? "")),
      });
      return next;
    });
    if (removed) {
      if (removed.parentItemId === null) this.adjustChecklistCounts(cardId, -removed.items.filter((item) => item.completedAt).length, -removed.items.length);
    } else if (summary && summary.checklistParentItemId === null) {
      this.adjustChecklistCounts(cardId, -summary.completedItemCount, -summary.itemCount);
    }
  }

  addChecklistItem(cardId: string, checklistId: string, item: WireCardChecklistItem, checklistParentItemId?: string | null) {
    this.updateChecklistItems(cardId, checklistId, (items) => this.sortChecklistItems([...items.filter((i) => i.id !== item.id), item]));
    if (this.checklistIsTopLevel(cardId, checklistId, checklistParentItemId)) this.adjustChecklistCounts(cardId, item.completedAt ? 1 : 0, 1);
  }

  updateChecklistItem(cardId: string, checklistId: string, item: WireCardChecklistItem, prevCompletedAt?: Date | string | null, checklistParentItemId?: string | null) {
    const existing = this.checklistsForCard(cardId).flatMap((c) => c.items).find((i) => i.id === item.id);
    this.updateChecklistItems(cardId, checklistId, (items) => this.sortChecklistItems(items.map((i) => (i.id === item.id ? item : i))));
    const afterDone = Boolean(item.completedAt);
    const existingDone = Boolean(existing?.completedAt);
    // Realtime echoes include the server-side previous completion value. If this
    // client already applied the same final state optimistically, using that
    // previous value again would double-adjust the card summary count.
    const beforeDone = prevCompletedAt !== undefined && (!existing || existingDone !== afterDone)
      ? Boolean(prevCompletedAt)
      : existingDone;
    if (this.checklistIsTopLevel(cardId, checklistId, checklistParentItemId) && beforeDone !== afterDone) {
      this.adjustChecklistCounts(cardId, afterDone ? 1 : -1, 0);
    }
  }

  moveChecklistItem(cardId: string, itemId: string, fromChecklistId: string, toChecklistId: string, position: string) {
    let moved: WireCardChecklistItem | null = null;
    this.updateChecklistItems(cardId, fromChecklistId, (items) => {
      moved = items.find((i) => i.id === itemId) ?? null;
      return items.filter((i) => i.id !== itemId);
    });
    if (!moved) return;
    // Item moves are confined to one ownership group: the server rejects cross-parent moves and the
    // UI only connects same-group drop lists. An item therefore never crosses the top-level/nested
    // boundary during a move, so the top-level-only badge count is unaffected here.
    const nextItem: WireCardChecklistItem = { ...(moved as WireCardChecklistItem), checklistId: toChecklistId, position };
    this.updateChecklistItems(cardId, toChecklistId, (items) => this.sortChecklistItems([...items.filter((i) => i.id !== itemId), nextItem!]));
  }

  rebalanceChecklistItems(cardId: string, checklistId: string, positions: { id: string; position: string }[]) {
    const positionsById = new Map(positions.map((p) => [p.id, p.position]));
    this.updateChecklistItems(cardId, checklistId, (items) =>
      this.sortChecklistItems(items.map((item) => {
        const position = positionsById.get(item.id);
        return position ? { ...item, position } : item;
      })),
    );
  }

  removeChecklistItem(cardId: string, checklistId: string, itemId: string, completedAt: Date | string | null, checklistParentItemId?: string | null) {
    this.updateChecklistItems(cardId, checklistId, (items) => items.filter((i) => i.id !== itemId));
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      next.set(cardId, { ...detail, checklists: detail.checklists.filter((checklist) => checklist.parentItemId !== itemId) });
      return next;
    });
    if (this.checklistIsTopLevel(cardId, checklistId, checklistParentItemId)) this.adjustChecklistCounts(cardId, completedAt ? -1 : 0, -1);
  }

  private summaryFromCard(card: AnyCard, previous?: AnyCard): AnyCard {
    if ("hasDescription" in card) return card;
    // Board columns render lightweight summaries. When a full card event arrives,
    // preserve counters and denormalized relationships from current local state.
    return {
      id: card.id,
      workspaceId: card.workspaceId,
      organisationKey: card.organisationKey,
      number: card.number,
      key: card.key,
      listId: card.listId,
      boardId: card.boardId,
      title: card.title,
      position: card.position,
      dueDateLocalDate: card.dueDateLocalDate,
      dueDateSlot: card.dueDateSlot,
      dueDateTimezone: card.dueDateTimezone,
      startDateLocalDate: card.startDateLocalDate,
      recurrence: card.recurrence,
      completedAt: card.completedAt,
      archivedAt: card.archivedAt,
      coverAttachmentId: card.coverAttachmentId,
      inProgressSince: card.inProgressSince,
      inProgressSeconds: card.inProgressSeconds,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      hasDescription: Boolean(card.description),
      commentCount: "commentCount" in (previous ?? {}) ? (previous as WireCardSummary).commentCount : this.commentCountForCard(card.id),
      attachmentCount: "attachmentCount" in (previous ?? {}) ? (previous as WireCardSummary).attachmentCount : this.attachmentCountForCard(card.id),
      checklistDoneCount: "checklistDoneCount" in (previous ?? {}) ? (previous as WireCardSummary).checklistDoneCount : 0,
      checklistTotalCount: "checklistTotalCount" in (previous ?? {}) ? (previous as WireCardSummary).checklistTotalCount : 0,
      blockedByCount: "blockedByCount" in (previous ?? {}) ? (previous as WireCardSummary).blockedByCount : 0,
      coverUrl: (() => {
        if (!card.coverAttachmentId) return null;
        const row = this.coverAttachmentById().get(card.coverAttachmentId);
        if (row) return row.thumbnailUrl ?? row.url;
        // Only reuse the prior URL when the cover attachment hasn't changed; otherwise
        // we don't know the new URL and blank is better than a stale image.
        if (previous?.coverAttachmentId === card.coverAttachmentId) {
          return "coverUrl" in previous ? (previous as WireCardSummary).coverUrl : null;
        }
        return null;
      })(),
      coverImageWidth: (() => {
        if (!card.coverAttachmentId) return null;
        const row = this.coverAttachmentById().get(card.coverAttachmentId);
        if (row?.coverImageWidth) return row.coverImageWidth;
        return previous?.coverAttachmentId === card.coverAttachmentId && "coverImageWidth" in previous
          ? (previous as WireCardSummary).coverImageWidth
          : null;
      })(),
      coverImageHeight: (() => {
        if (!card.coverAttachmentId) return null;
        const row = this.coverAttachmentById().get(card.coverAttachmentId);
        if (row?.coverImageHeight) return row.coverImageHeight;
        return previous?.coverAttachmentId === card.coverAttachmentId && "coverImageHeight" in previous
          ? (previous as WireCardSummary).coverImageHeight
          : null;
      })(),
      coverImageColor: (() => {
        if (!card.coverAttachmentId) return null;
        const row = this.coverAttachmentById().get(card.coverAttachmentId);
        if (row?.coverImageColor) return row.coverImageColor;
        return previous?.coverAttachmentId === card.coverAttachmentId && "coverImageColor" in previous
          ? (previous as WireCardSummary).coverImageColor
          : null;
      })(),
      labelIds: this.labelIdsForCard(card.id),
      assigneeIds: this.assigneeIdsForCard(card.id),
      customFieldValues: this.customFieldValuesForCard(card.id).size > 0
        ? [...this.customFieldValuesForCard(card.id).values()]
        : [],
    };
  }

  snapshot(): Omit<OfflineBoardSnapshot, "boardId" | "cachedAt"> | null {
    const board = this.board();
    const viewerRole = this.viewerRole();
    if (!board || !viewerRole) return null;
    return {
      board,
      workspaceClientId: this.workspaceClientId() ?? undefined,
      workspaceKind: this.workspaceKind() ?? undefined,
      workspaceInactiveCardsDays: this.inactiveCardsDays(),
      organisationInProgressEnabled: this.organisationInProgressEnabled(),
      features: this.features(),
      workspaceInProgressAlertDays: this.inProgressAlertDays(),
      workspaceTimeZone: this.workspaceTimeZone(),
      workspaceCardKeyPrefixes: this.workspaceCardKeyPrefixes(),
      boardLinkingEnabled: this.boardLinkingEnabled(),
      notesEnabled: this.notesEnabled(),
      boardSyncAllowed: this.boardSyncAllowed(),
      hasMirrors: this.hasMirrorsAtHydration(),
      lists: this.lists(),
      workspaceLists: this.workspaceService.listsForBoard(board.id),
      cards: this.cards(),
      separators: this.separators(),
      customFields: this.customFields(),
      customFieldValues: this.customFieldValues(),
      customFieldValuesComplete: this.customFieldValuesComplete(),
      cardLabels: this.cardLabels(),
      checklistTemplates: this.checklistTemplates(),
      cardLabelAssignments: this.cardLabelAssignments(),
      members: this.members(),
      cardAssignees: this.cardAssignees(),
      cardAttachments: this.cardAttachments(),
      detailedCards: [...this.detailedCards().values()],
      commentCounts: [...this.commentCounts().entries()],
      viewerRole,
      viewerSource: this.viewerSource() ?? undefined,
      viewerCanAccessWorkspace: this.viewerCanAccessWorkspace(),
      viewerIsWorkspaceAdmin: this.viewerIsWorkspaceAdmin(),
      viewerAssignedItemsOnly: this.viewerAssignedItemsOnly(),
    };
  }

  restoreSnapshot(snapshot: OfflineBoardSnapshot) {
    this.workspaceService.registerBoards(snapshot.board.workspaceId, [
      { id: snapshot.board.id, name: snapshot.board.name, icon: snapshot.board.icon, iconColor: snapshot.board.iconColor },
    ]);
    this.workspaceService.cacheLists(snapshot.board.workspaceId, snapshot.workspaceLists.length ? snapshot.workspaceLists : snapshot.lists as List[]);
    this.board.set(snapshot.board);
    this.workspaceClientId.set(snapshot.workspaceClientId ?? null);
    this.workspaceKind.set(snapshot.workspaceKind ?? null);
    this.inactiveCardsDays.set(snapshot.workspaceInactiveCardsDays ?? DEFAULT_INACTIVE_CARDS_DAYS);
    this.organisationInProgressEnabled.set(snapshot.organisationInProgressEnabled !== false);
    this.features.set(snapshot.features ?? ALL_WORKSPACE_FEATURES_ENABLED);
    this.inProgressAlertDays.set(snapshot.workspaceInProgressAlertDays ?? DEFAULT_IN_PROGRESS_ALERT_DAYS);
    this.workspaceTimeZone.set(snapshot.workspaceTimeZone ?? "UTC");
    this.workspaceCardKeyPrefixes.set(snapshot.workspaceCardKeyPrefixes ?? []);
    this.boardLinkingEnabled.set(snapshot.boardLinkingEnabled !== false);
    this.notesEnabled.set(snapshot.notesEnabled !== false);
    this.boardSyncAllowed.set(snapshot.boardSyncAllowed !== false);
    this.hasMirrorsAtHydration.set(snapshot.hasMirrors === true);
    this.lists.set(snapshot.lists);
    // A cached snapshot is older than live state by construction, so give recent server-confirmed
    // cards (e.g. a create echoed in while this restore was in flight) the same merge as hydrate.
    const snapshotCardIds = new Set(snapshot.cards.map((card) => card.id));
    const retained = this.retainedRecentCards(snapshotCardIds);
    const retainedCardIds = new Set(retained.map((card) => card.id));
    const retainedAssignees = retained.length
      ? this.cardAssignees().filter((a) => retainedCardIds.has(a.cardId))
      : [];
    const retainedLabelAssignments = retained.length
      ? this.cardLabelAssignments().filter((la) => retainedCardIds.has(la.cardId))
      : [];
    const retainedCommentCounts = retained.length
      ? [...this.commentCounts()].filter(([cardId]) => retainedCardIds.has(cardId))
      : [];
    this.cards.set(retained.length ? [...snapshot.cards, ...retained] : snapshot.cards);
    this.separators.set(snapshot.separators ?? []);
    this.customFields.set(snapshot.customFields);
    this.customFieldValues.set(snapshot.customFieldValues);
    // Older/summary-only snapshots cannot vouch for fields omitted by board-open.
    this.customFieldValuesComplete.set(snapshot.customFieldValuesComplete === true);
    this.cardLabels.set(snapshot.cardLabels);
    this.checklistTemplates.set(snapshot.checklistTemplates ?? []);
    this.cardLabelAssignments.set(retained.length ? [...snapshot.cardLabelAssignments, ...retainedLabelAssignments] : snapshot.cardLabelAssignments);
    this.members.set(snapshot.members);
    this.assignableMembers.set(snapshot.members);
    this.viewerRole.set(snapshot.viewerRole);
    this.viewerSource.set(snapshot.viewerSource ?? null);
    this.viewerCanAccessWorkspace.set(snapshot.viewerCanAccessWorkspace ?? snapshot.viewerSource !== "board");
    this.viewerIsWorkspaceAdmin.set(snapshot.viewerIsWorkspaceAdmin ?? false);
    this.viewerAssignedItemsOnly.set(snapshot.viewerAssignedItemsOnly ?? false);
    this.cardAssignees.set(retained.length ? [...snapshot.cardAssignees, ...retainedAssignees] : snapshot.cardAssignees);
    this.cardAttachments.set(snapshot.cardAttachments);
    this.replaceDetailedCards(new Map(snapshot.detailedCards.map((detail) => [detail.card.id, detail])));
    this.commentCounts.set(new Map(retained.length ? [...snapshot.commentCounts, ...retainedCommentCounts] : snapshot.commentCounts));
    this.resetAppliedEventIds();
  }

  positionForCardDrop(cardId: string, listId: string, beforeCardId?: string | null, afterCardId?: string | null) {
    const targetCards = this.cardsForList(listId).filter((c) => c.id !== cardId);
    const beforeIndex = beforeCardId ? targetCards.findIndex((c) => c.id === beforeCardId) : -1;
    const afterIndex = afterCardId ? targetCards.findIndex((c) => c.id === afterCardId) : -1;

    const prev =
      afterIndex >= 0
        ? targetCards[afterIndex]
        : beforeIndex > 0
          ? targetCards[beforeIndex - 1]
          : beforeCardId === null
            ? targetCards.at(-1)
            : null;
    const next =
      beforeIndex >= 0
        ? targetCards[beforeIndex]
        : afterIndex >= 0
          ? targetCards[afterIndex + 1]
          : afterCardId === null
            ? null
            : targetCards[0];

    return this.betweenPositions(prev?.position ?? null, next?.position ?? null);
  }

  positionForItemDrop(item: BoardLaneItem, listId: string, beforeItem?: BoardLaneItem | null, afterItem?: BoardLaneItem | null) {
    const targetItems = this.itemsForList(listId).filter((candidate) => this.itemKey(candidate) !== this.itemKey(item));
    const beforeIndex = beforeItem ? targetItems.findIndex((candidate) => this.itemKey(candidate) === this.itemKey(beforeItem)) : -1;
    const afterIndex = afterItem ? targetItems.findIndex((candidate) => this.itemKey(candidate) === this.itemKey(afterItem)) : -1;

    const prev =
      afterIndex >= 0
        ? targetItems[afterIndex]
        : beforeIndex > 0
          ? targetItems[beforeIndex - 1]
          : beforeItem === null
            ? targetItems.at(-1)
            : null;
    const next =
      beforeIndex >= 0
        ? targetItems[beforeIndex]
        : afterIndex >= 0
          ? targetItems[afterIndex + 1]
          : afterItem === null
            ? null
            : targetItems[0];

    return this.betweenPositions(prev ? this.itemPosition(prev) : null, next ? this.itemPosition(next) : null);
  }

  itemAnchor(item: BoardLaneItem): LaneAnchor {
    return item.kind === "card" ? { type: "card", id: item.card.id } : { type: "separator", id: item.separator.id };
  }

  itemKey(item: BoardLaneItem): string {
    const anchor = this.itemAnchor(item);
    return `${anchor.type}:${anchor.id}`;
  }

  itemPosition(item: BoardLaneItem): string {
    return item.kind === "card" ? item.card.position : item.separator.position;
  }

  private betweenPositions(prev: string | null, next: string | null) {
    return betweenBoardPositions(prev, next);
  }

  sortCustomFields(fields: AnyCustomField[]) {
    return [...fields].sort(byPosition);
  }

  /**
   * Apply a transform to a single field's embedded select options, keeping them
   * sorted by position. No-op for fields without an `options` array (older shapes).
   */
  updateFieldOptions(fieldId: string, update: (options: WireCustomFieldOption[]) => WireCustomFieldOption[]) {
    this.customFields.update((fields) =>
      fields.map((field) => {
        if (field.id !== fieldId || !("options" in field)) return field;
        const options = [...update(field.options)].sort(byPosition);
        return { ...field, options };
      }),
    );
  }

  private sortChecklists(checklists: WireCardChecklist[]): WireCardChecklist[] {
    return [...checklists].sort(byPosition);
  }

  private sortChecklistItems(items: WireCardChecklistItem[]): WireCardChecklistItem[] {
    return [...items].sort(byPosition);
  }

  private updateChecklistItems(cardId: string, checklistId: string, update: (items: WireCardChecklistItem[]) => WireCardChecklistItem[]) {
    this.detailedCards.update((cards) => {
      const detail = cards.get(cardId);
      if (!detail) return cards;
      const next = new Map(cards);
      next.set(cardId, {
        ...detail,
        checklists: detail.checklists.map((checklist) =>
          checklist.id === checklistId ? { ...checklist, items: update(checklist.items) } : checklist,
        ),
      });
      return next;
    });
  }

  // Only top-level checklists (parentItemId === null) drive the card's checklist badge; nested
  // item-detail checklists are tracked inside each item's own panel. Realtime item events carry the
  // containing checklist's parentItemId (checklistParentItemId), which is authoritative even when
  // the card detail isn't cached locally. Optimistic local callers omit it — the card detail is
  // open, so the cached flat-list lookup is reliable there.
  private checklistIsTopLevel(cardId: string, checklistId: string, checklistParentItemId?: string | null): boolean {
    if (checklistParentItemId !== undefined) return checklistParentItemId === null;
    return this.isTopLevelChecklist(cardId, checklistId);
  }

  private isTopLevelChecklist(cardId: string, checklistId: string): boolean {
    const checklist = this.checklistsForCard(cardId).find((candidate) => candidate.id === checklistId);
    // A closed card has no checklist detail cached, so preserve the legacy summary adjustment for
    // events whose owner is unknown. Open cards have the flat list and can exclude nested items.
    return checklist ? checklist.parentItemId === null : true;
  }

  private adjustChecklistCounts(cardId: string, doneDelta: number, totalDelta: number) {
    this.cards.update((cards) =>
      cards.map((card) => {
        if (card.id !== cardId || !("checklistTotalCount" in card)) return card;
        return {
          ...card,
          checklistDoneCount: Math.max(0, card.checklistDoneCount + doneDelta),
          checklistTotalCount: Math.max(0, card.checklistTotalCount + totalDelta),
        };
      }),
    );
  }

  private adjustAttachmentCount(cardId: string, delta: number) {
    this.cards.update((cards) =>
      cards.map((card) => {
        if (card.id !== cardId || !("attachmentCount" in card)) return card;
        return { ...card, attachmentCount: Math.max(0, card.attachmentCount + delta) };
      }),
    );
  }

  // Idempotency helpers used by the socket bridge to drop duplicate event deliveries.
  // Returns true when the id is newly tracked (handler should apply the change).
  tryMarkCommentCreate(commentId: string): boolean {
    if (!this.rememberEventId(this.appliedCommentCreates, commentId)) return false;
    this.appliedCommentDeletes.delete(commentId);
    return true;
  }

  tryMarkCommentDelete(commentId: string): boolean {
    if (!this.rememberEventId(this.appliedCommentDeletes, commentId)) return false;
    this.appliedCommentCreates.delete(commentId);
    return true;
  }

  /**
   * Adds or refreshes a card attachment row. Fed by both the realtime created event and the upload
   * response, so whichever lands second is a no-op on the count. The uploader can't depend on the
   * socket alone: a reconnecting or backgrounded socket would leave a finished upload invisible.
   */
  applyAttachmentCreated(attachment: CardAttachmentRow, source: "realtime" | "upload") {
    if (source === "realtime") {
      this.appliedAttachmentDeletes.delete(attachment.id);
    } else if (this.appliedAttachmentDeletes.has(attachment.id)) {
      // A delete event already beat the slower upload response; the row must stay gone.
      return;
    }
    const isNew = !this.cardAttachments().some((a) => a.id === attachment.id);
    if (isNew) this.incrementAttachmentCount(attachment.cardId);
    this.cardAttachments.update((as) =>
      // Upload payloads carry no reactions; keep the ones already loaded for a re-sent row.
      isNew ? [...as, attachment] : as.map((a) => (a.id === attachment.id ? { ...attachment, reactions: attachment.reactions ?? a.reactions } : a)),
    );
    this.noteCardDetailRealtimeMutation(attachment.cardId);
  }

  tryMarkAttachmentDelete(attachmentId: string): boolean {
    return this.rememberEventId(this.appliedAttachmentDeletes, attachmentId);
  }

  private rememberEventId(ids: Set<string>, id: string): boolean {
    if (this.replayingDetail) return true;
    if (ids.has(id)) return false;
    ids.add(id);
    if (ids.size > BoardState.EVENT_DEDUPE_LIMIT) {
      const oldestId = ids.values().next().value;
      if (oldestId !== undefined) ids.delete(oldestId);
    }
    return true;
  }

  private touchDetailedCard(cardId: string) {
    this.detailCacheRecency.delete(cardId);
    this.detailCacheRecency.set(cardId, true);
  }

  private replaceDetailedCards(details: Map<string, WireCardDetail>) {
    for (const cardId of details.keys()) {
      if (!this.detailCacheRecency.has(cardId)) this.detailCacheRecency.set(cardId, true);
    }

    const evicted = new Set<string>();
    for (const cardId of this.detailedCards().keys()) {
      if (!details.has(cardId)) evicted.add(cardId);
    }
    while (details.size > BoardState.DETAIL_CACHE_LIMIT) {
      const oldestCardId = [...this.detailCacheRecency.keys()].find((cardId) => details.has(cardId));
      if (!oldestCardId) break;
      details.delete(oldestCardId);
      evicted.add(oldestCardId);
    }

    this.detailedCards.set(details);
    for (const cardId of evicted) {
      this.detailCacheRecency.delete(cardId);
      this.cardDetailRealtimeRevisions.delete(cardId);
      this.expandedChecklistCardIds.update((ids) => {
        if (!ids.has(cardId)) return ids;
        const next = new Set(ids);
        next.delete(cardId);
        return next;
      });
      this.pruneDetailOnlyRows(cardId);
    }
  }

  private pruneDetailOnlyRows(cardId: string) {
    const card = this.cardsById().get(cardId);
    const coverAttachmentId = card && "coverAttachmentId" in card ? card.coverAttachmentId : null;
    this.cardAttachments.update((rows) => rows.filter((row) => row.cardId !== cardId || row.id === coverAttachmentId));

    const boardId = card?.boardId;
    if (this.customFieldValuesComplete() || (boardId && this.fullyLoadedCfValueBoardIds.has(boardId))) return;
    const fields = this.customFieldsById();
    this.customFieldValues.update((values) => values.filter((value) => value.cardId !== cardId || fields.get(value.fieldId)?.showOnCard));
  }

  private removeCardCollections(cardIds: Set<string>) {
    if (cardIds.size === 0) return;
    const details = new Map(this.detailedCards());
    for (const cardId of cardIds) {
      details.delete(cardId);
      this.detailCacheRecency.delete(cardId);
      this.cardDetailRealtimeRevisions.delete(cardId);
    }
    this.detailedCards.set(details);
    this.expandedChecklistCardIds.update((ids) => {
      if (![...cardIds].some((cardId) => ids.has(cardId))) return ids;
      const next = new Set(ids);
      for (const cardId of cardIds) next.delete(cardId);
      return next;
    });
    this.customFieldValues.update((values) => values.filter((value) => !cardIds.has(value.cardId)));
    this.cardLabelAssignments.update((values) => values.filter((value) => !cardIds.has(value.cardId)));
    this.cardAssignees.update((values) => values.filter((value) => !cardIds.has(value.cardId)));
    this.cardAttachments.update((values) => values.filter((value) => !cardIds.has(value.cardId)));
    this.commentCounts.update((values) => {
      if (![...cardIds].some((cardId) => values.has(cardId))) return values;
      const next = new Map(values);
      for (const cardId of cardIds) next.delete(cardId);
      return next;
    });
  }

  private resetAppliedEventIds() {
    this.appliedCommentCreates.clear();
    this.appliedCommentDeletes.clear();
    this.appliedAttachmentDeletes.clear();
  }
}

// Shared lane drag/drop helpers used by both the kanban and table views so card and
// separator drops resolve to the same typed anchors and committed placeholder order.
export function laneItemAnchor(item: BoardLaneItem): LaneAnchor {
  return item.kind === "card" ? { type: "card", id: item.card.id } : { type: "separator", id: item.separator.id };
}

export function laneItemKey(item: BoardLaneItem): string {
  const anchor = laneItemAnchor(item);
  return `${anchor.type}:${anchor.id}`;
}

/** Rebuild a lane with `dropped` re-inserted at the CDK `currentIndex` (item space). */
export function committedItemOrderForDrop(items: BoardLaneItem[], dropped: BoardLaneItem | undefined, currentIndex: number): BoardLaneItem[] {
  if (!dropped) return items;
  const key = laneItemKey(dropped);
  const without = items.filter((item) => laneItemKey(item) !== key);
  const insertIndex = Math.max(0, Math.min(currentIndex, without.length));
  return [...without.slice(0, insertIndex), dropped, ...without.slice(insertIndex)];
}

export function sameItemOrder(left: BoardLaneItem[], right: BoardLaneItem[]): boolean {
  return left.length === right.length && left.every((item, index) => right[index] !== undefined && laneItemKey(item) === laneItemKey(right[index]!));
}
