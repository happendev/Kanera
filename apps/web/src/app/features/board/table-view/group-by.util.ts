import {
  type AnyCard,
  type AnyCustomField,
  type AnyList,
  type AnyLabel,
  type AnyMember,
  type CardGroup,
  type DueBucket,
  DUE_BUCKET_META,
  DUE_BUCKET_ORDER,
  type GroupBy,
  NULL_GROUP_KEY,
  type SortBy,
  type SourceBoardRef,
  type SourceOrganisationRef,
  type SourceWorkspaceRef,
} from "./table-view.types";
import type { CardCustomFieldValue } from "@kanera/shared/schema";
import { appLocale } from "../../../core/i18n/locale";
import { formatDate } from "../../../shared/date-format";
import { localDateKey } from "../../../shared/day-key.util";
import { byPosition } from "../../../shared/position-sort";

// The interface locale is fixed for a page load. Reuse its collator across sort comparisons
// instead of constructing locale machinery for every pair of cards or group labels.
const TEXT_COLLATOR = new Intl.Collator(appLocale());

const UNKNOWN_PERSON = $localize`:Stand-in name for a person who is no longer a member:Unknown`;

export interface GroupingContext {
  lists: AnyList[];
  labels: AnyLabel[];
  members: AnyMember[];
  customFields?: AnyCustomField[];
  labelsByCard: Map<string, AnyLabel[]>;
  assigneesByCard: Map<string, AnyMember[]>;
  customFieldValuesByCardAndField?: Map<string, Map<string, CardCustomFieldValue>>;
  currentUserId: string | null;
  now?: Date;
  /**
   * The source chain, supplied only by cross-board surfaces. Absent on a board, which is why the
   * board/workspace/organisation modes fall back to no grouping rather than one "Unknown" block.
   */
  boards?: SourceBoardRef[];
  workspaces?: SourceWorkspaceRef[];
  organisations?: SourceOrganisationRef[];
  /**
   * Emit a bucket for every possible value, not only the ones cards currently occupy.
   *
   * A report suppresses empty groups — a table section with no rows is noise. A kanban must not:
   * the empty column *is* the drop target, so hiding "Unassigned" or a member with no cards removes
   * the only way to drag work to them. Only enumerable dimensions gain buckets (members, labels,
   * select options, due buckets, completion); free-text/number/date values still come from the data.
   */
  includeEmptyGroups?: boolean;
}

/** Classify a card's due date into a coarse bucket for grouping. */
export function dueBucket(card: AnyCard, now: Date = new Date()): DueBucket {
  const date = card.dueDateLocalDate;
  if (!date) return "noDate";
  const today = localDateKey(now);
  if (date < today) return card.completedAt ? "later" : "overdue";
  if (date === today) return "today";
  const tomorrow = localDateKey(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  if (date === tomorrow) return "tomorrow";
  // Within the next 7 days (inclusive of today + 6).
  const sixDaysAhead = localDateKey(new Date(now.getTime() + 6 * 24 * 60 * 60 * 1000));
  if (date <= sixDaysAhead) return "thisWeek";
  return "later";
}

/** Group + sort the given cards by the requested dimensions. */
export function groupCards(
  cards: AnyCard[],
  mode: GroupBy,
  sortMode: SortBy,
  ctx: GroupingContext,
): CardGroup[] {
  if (mode.startsWith("cf:")) {
    return groupByCustomField(cards, mode.slice(3), ctx, sortMode);
  }

  switch (mode) {
    case "list":
      return groupByList(cards, ctx, sortMode);
    case "assignee":
      return groupByAssignee(cards, ctx, sortMode);
    case "label":
      return groupByLabel(cards, ctx, sortMode);
    case "dueDate":
      return groupByDueDate(cards, ctx, sortMode);
    case "completion":
      return groupByCompletion(cards, ctx, sortMode);
    case "board":
    case "workspace":
    case "organisation":
      return groupBySource(cards, mode, ctx, sortMode);
    case "none":
    default:
      return groupByNoGrouping(cards, sortMode);
  }
}

function groupByNoGrouping(cards: AnyCard[], sortMode: SortBy): CardGroup[] {
  return [
    {
      key: "all",
      label: $localize`:Group heading when cards are not grouped:All cards`,
      icon: null,
      color: null,
      acceptsDrop: false,
      meta: {},
      cards: sortGroupCards(cards, sortMode),
    },
  ];
}

function groupByCustomField(cards: AnyCard[], fieldId: string, ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const field = ctx.customFields?.find((f) => f.id === fieldId);
  if (!field) return groupByNoGrouping(cards, sortMode);

  switch (field.type) {
    case "checkbox":
      return groupByCheckboxField(cards, field, ctx, sortMode);
    case "number":
      return groupByNumberField(cards, field, ctx, sortMode);
    case "select":
      return groupBySelectField(cards, field, ctx, sortMode);
    case "user":
      return groupByUserField(cards, field, ctx, sortMode);
    case "date":
      return groupByDateField(cards, field, ctx, sortMode);
    case "url":
      // URL values are effectively unique per card; grouping by them is not useful.
      return groupByNoGrouping(cards, sortMode);
    case "text":
    default:
      return groupByTextField(cards, field, ctx, sortMode);
  }
}

function groupBySelectField(cards: AnyCard[], field: AnyCustomField, ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const options = "options" in field ? field.options : [];
  const byOption = new Map<string, AnyCard[]>();
  const empty: AnyCard[] = [];

  // Deleting an option archives it without clearing the values that point at it, so a card can
  // hold only ids that no longer map to an active option. Those cards must land in the empty
  // bucket: emitting groups for active options alone would silently drop them from the view.
  const activeOptionIds = new Set(options.map((option) => option.id));
  for (const card of cards) {
    const ids = (valueFor(ctx, card.id, field.id)?.valueOptionIds ?? []).filter((id) => activeOptionIds.has(id));
    if (!ids.length) {
      empty.push(card);
      continue;
    }
    // Multi-value cards appear under each selected option.
    for (const id of ids) appendGroupCard(byOption, id, card);
  }

  // Render groups in the field's configured option order; skip empty option buckets unless the
  // caller wants every option as a drop target.
  const groups = options
    .filter((option) => ctx.includeEmptyGroups || byOption.has(option.id))
    .map((option) => customFieldGroup(field, option.id, option.label, byOption.get(option.id) ?? [], sortMode));
  appendEmptyCustomFieldGroup(groups, field, empty, sortMode, ctx);
  return groups;
}

function groupByUserField(cards: AnyCard[], field: AnyCustomField, ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const byUser = new Map<string, AnyCard[]>();
  const empty: AnyCard[] = [];

  for (const card of cards) {
    const ids = valueFor(ctx, card.id, field.id)?.valueUserIds ?? [];
    if (!ids.length) {
      empty.push(card);
      continue;
    }
    for (const id of ids) appendGroupCard(byUser, id, card);
  }

  const memberById = new Map(ctx.members.map((member) => [member.userId, member]));
  const candidateUserIds = ctx.includeEmptyGroups
    ? [...new Set([...ctx.members.map((member) => member.userId), ...byUser.keys()])]
    : [...byUser.keys()];
  const orderedUserIds = candidateUserIds.sort((a, b) =>
    TEXT_COLLATOR.compare(memberById.get(a)?.displayName ?? "", memberById.get(b)?.displayName ?? ""),
  );
  const groups = orderedUserIds.map((userId) => {
    const member = memberById.get(userId);
    const group = customFieldGroup(field, userId, member?.displayName ?? UNKNOWN_PERSON, byUser.get(userId) ?? [], sortMode);
    return { ...group, icon: null, avatarUrl: member?.avatarUrl ?? null, avatarUserId: userId };
  });
  appendEmptyCustomFieldGroup(groups, field, empty, sortMode, ctx);
  return groups;
}

function groupByDateField(cards: AnyCard[], field: AnyCustomField, ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const byValue = new Map<string, AnyCard[]>();
  const empty: AnyCard[] = [];

  for (const card of cards) {
    const value = valueFor(ctx, card.id, field.id)?.valueDate?.trim() ?? "";
    if (!value) empty.push(card);
    else appendGroupCard(byValue, value, card);
  }

  const groups = [...byValue.keys()]
    // Keys are YYYY-MM-DD, so a plain lexical sort is chronological; only the label is localised.
    .sort((a, b) => a.localeCompare(b))
    .map((value) => customFieldGroup(field, value, formatDate(value, "medium") || value, byValue.get(value) ?? [], sortMode));
  appendEmptyCustomFieldGroup(groups, field, empty, sortMode, ctx);
  return groups;
}

function groupByTextField(cards: AnyCard[], field: AnyCustomField, ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const byValue = new Map<string, AnyCard[]>();
  const empty: AnyCard[] = [];

  for (const card of cards) {
    const value = valueFor(ctx, card.id, field.id)?.valueText?.trim() ?? "";
    if (!value) empty.push(card);
    else appendGroupCard(byValue, value, card);
  }

  const groups = [...byValue.keys()]
    .sort((a, b) => TEXT_COLLATOR.compare(a, b))
    .map((value) => customFieldGroup(field, value, value, byValue.get(value) ?? [], sortMode));
  appendEmptyCustomFieldGroup(groups, field, empty, sortMode, ctx);
  return groups;
}

function groupByNumberField(cards: AnyCard[], field: AnyCustomField, ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const byValue = new Map<string, AnyCard[]>();
  const empty: AnyCard[] = [];

  for (const card of cards) {
    const raw = valueFor(ctx, card.id, field.id)?.valueNumber;
    if (raw === null || raw === undefined || raw === "") empty.push(card);
    else appendGroupCard(byValue, String(raw), card);
  }

  const groups = [...byValue.keys()]
    .sort((a, b) => Number(a) - Number(b))
    .map((value) => customFieldGroup(field, value, value, byValue.get(value) ?? [], sortMode));
  appendEmptyCustomFieldGroup(groups, field, empty, sortMode, ctx);
  return groups;
}

function groupByCheckboxField(cards: AnyCard[], field: AnyCustomField, ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const yes: AnyCard[] = [];
  const no: AnyCard[] = [];
  const empty: AnyCard[] = [];

  for (const card of cards) {
    const value = valueFor(ctx, card.id, field.id)?.valueCheckbox;
    if (value === true) yes.push(card);
    else if (value === false) no.push(card);
    else empty.push(card);
  }

  const groups: CardGroup[] = [];
  if (yes.length || ctx.includeEmptyGroups) groups.push(customFieldGroup(field, "true", $localize`:Group heading for a checkbox field that is ticked:Yes`, yes, sortMode, "checkbox"));
  if (no.length || ctx.includeEmptyGroups) groups.push(customFieldGroup(field, "false", $localize`:Group heading for a checkbox field that is not ticked:No`, no, sortMode, "square"));
  appendEmptyCustomFieldGroup(groups, field, empty, sortMode, ctx);
  return groups;
}

function customFieldGroup(
  field: AnyCustomField,
  valueKey: string,
  label: string,
  cards: AnyCard[],
  sortMode: SortBy,
  icon = field.icon || "forms",
): CardGroup {
  return {
    key: `cf:${field.id}:${valueKey}`,
    label,
    icon,
    color: null,
    acceptsDrop: false,
    meta: { fieldId: field.id, fieldValueKey: valueKey },
    cards: sortGroupCards(cards, sortMode),
  };
}

function appendEmptyCustomFieldGroup(
  groups: CardGroup[],
  field: AnyCustomField,
  cards: AnyCard[],
  sortMode: SortBy,
  ctx: GroupingContext,
) {
  if (!cards.length && !ctx.includeEmptyGroups) return;
  groups.push(customFieldGroup(field, NULL_GROUP_KEY, $localize`:Group heading for cards with no value in a custom field:No ${field.name}:fieldName:`, cards, sortMode, "forms-off"));
}

function appendGroupCard(map: Map<string, AnyCard[]>, key: string, card: AnyCard) {
  const bucket = map.get(key);
  if (bucket) bucket.push(card);
  else map.set(key, [card]);
}

function valueFor(ctx: GroupingContext, cardId: string, fieldId: string): CardCustomFieldValue | null {
  return ctx.customFieldValuesByCardAndField?.get(cardId)?.get(fieldId) ?? null;
}

function groupByList(cards: AnyCard[], ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const sortedLists = [...ctx.lists]
    .filter((list) => !list.archivedAt)
    .sort(byPosition);
  const byList = new Map<string, AnyCard[]>();
  for (const card of cards) {
    const bucket = byList.get(card.listId);
    if (bucket) bucket.push(card);
    else byList.set(card.listId, [card]);
  }
  return sortedLists.map((list) => ({
    key: `list:${list.id}`,
    label: list.name,
    icon: list.icon ?? "layout-list",
    color: list.color ?? null,
    acceptsDrop: true,
    meta: { listId: list.id },
    cards: sortGroupCards(byList.get(list.id) ?? [], sortMode),
  }));
}

/**
 * Group by where the card comes from: its board, that board's workspace, or that workspace's
 * organisation. One walk of the same chain covers all three, since every level is reached from
 * `card.boardId`.
 *
 * Buckets follow catalog order, not first-seen order — the catalog is already sorted the way the
 * sidebar and the scope picker present these, and a report that reorders its sections depending on
 * which board happened to hold the first matching card is not a report anyone can compare week to
 * week. Cards whose source is missing from the catalog (access revoked mid-session, a board deleted
 * between the query and the render) land in one trailing bucket rather than vanishing.
 */
function groupBySource(
  cards: AnyCard[],
  mode: "board" | "workspace" | "organisation",
  ctx: GroupingContext,
  sortMode: SortBy,
): CardGroup[] {
  const boards = ctx.boards;
  if (!boards?.length) return groupByNoGrouping(cards, sortMode);
  const boardById = new Map(boards.map((board) => [board.id, board]));
  const workspaceById = new Map((ctx.workspaces ?? []).map((workspace) => [workspace.id, workspace]));

  const byKey = new Map<string, AnyCard[]>();
  const unknown: AnyCard[] = [];
  for (const card of cards) {
    const board = boardById.get(card.boardId);
    const workspace = board ? workspaceById.get(board.workspaceId) : undefined;
    const key = mode === "board"
      ? board?.id
      : mode === "workspace"
        ? workspace?.id
        : workspace?.organisationId;
    if (!key) unknown.push(card);
    else appendGroupCard(byKey, key, card);
  }

  const ordered: { id: string; label: string; icon: string; color: string | null }[] =
    mode === "board"
      ? boards.map((board) => ({
        id: board.id,
        label: board.name,
        icon: board.icon ?? "layout-kanban",
        color: board.iconColor,
      }))
      : mode === "workspace"
        ? (ctx.workspaces ?? []).map((workspace) => ({
          id: workspace.id,
          label: workspace.name,
          icon: workspace.icon ?? "layout-grid",
          color: workspace.accentColor,
        }))
        : (ctx.organisations ?? []).map((organisation) => ({
          id: organisation.id,
          label: organisation.name,
          icon: "building",
          color: null,
        }));

  const groups: CardGroup[] = ordered
    .filter((entry) => byKey.has(entry.id))
    .map((entry) => ({
      key: `${mode}:${entry.id}`,
      label: entry.label,
      icon: entry.icon,
      color: entry.color,
      acceptsDrop: false,
      meta: mode === "board"
        ? { boardId: entry.id }
        : mode === "workspace"
          ? { workspaceId: entry.id }
          : { organisationId: entry.id },
      cards: sortGroupCards(byKey.get(entry.id) ?? [], sortMode),
    }));

  if (unknown.length) {
    groups.push({
      key: `${mode}:${NULL_GROUP_KEY}`,
      label: mode === "board"
        ? $localize`:Group heading for cards whose board is unavailable:Unknown board`
        : mode === "workspace"
          ? $localize`:Group heading for cards whose workspace is unavailable:Unknown workspace`
          : $localize`:Group heading for cards whose organisation is unavailable:Unknown organisation`,
      icon: "help-circle",
      color: "gray",
      acceptsDrop: false,
      meta: {},
      cards: sortGroupCards(unknown, sortMode),
    });
  }
  return groups;
}

function groupByAssignee(cards: AnyCard[], ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const byUser = new Map<string, AnyCard[]>();
  const unassigned: AnyCard[] = [];
  for (const card of cards) {
    const assignees = ctx.assigneesByCard.get(card.id);
    if (!assignees || assignees.length === 0) {
      unassigned.push(card);
      continue;
    }
    for (const member of assignees) {
      const bucket = byUser.get(member.userId);
      if (bucket) bucket.push(card);
      else byUser.set(member.userId, [card]);
    }
  }

  const memberById = new Map(ctx.members.map((member) => [member.userId, member]));
  const seen = new Set<string>();
  const groups: CardGroup[] = [];

  const orderedMembers = [...ctx.members].sort((a, b) => {
    if (a.userId === ctx.currentUserId) return -1;
    if (b.userId === ctx.currentUserId) return 1;
    return TEXT_COLLATOR.compare(a.displayName ?? "", b.displayName ?? "");
  });

  for (const member of orderedMembers) {
    if (!byUser.has(member.userId) && !ctx.includeEmptyGroups) continue;
    seen.add(member.userId);
    groups.push({
      key: `assignee:${member.userId}`,
      label: member.userId === ctx.currentUserId ? $localize`:Assignee group heading for the viewer's own cards:Me` : member.displayName,
      icon: null,
      color: null,
      avatarUrl: member.avatarUrl,
      avatarUserId: member.userId,
      acceptsDrop: false,
      meta: { userId: member.userId },
      cards: sortGroupCards(byUser.get(member.userId) ?? [], sortMode),
    });
  }

  // Any unknown user ids (e.g. removed members) — render after known ones.
  for (const [userId, list] of byUser) {
    if (seen.has(userId)) continue;
    const member = memberById.get(userId);
    groups.push({
      key: `assignee:${userId}`,
      label: member?.displayName ?? UNKNOWN_PERSON,
      icon: null,
      color: null,
      avatarUrl: member?.avatarUrl ?? null,
      avatarUserId: userId,
      acceptsDrop: false,
      meta: { userId },
      cards: sortGroupCards(list, sortMode),
    });
  }

  if (unassigned.length > 0 || ctx.includeEmptyGroups) {
    groups.push({
      key: `assignee:${NULL_GROUP_KEY}`,
      label: $localize`:Group heading for cards with no assignee:Unassigned`,
      icon: "user-off",
      color: "gray",
      acceptsDrop: false,
      meta: {},
      cards: sortGroupCards(unassigned, sortMode),
    });
  }

  return groups;
}

function groupByLabel(cards: AnyCard[], ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const byLabel = new Map<string, AnyCard[]>();
  const unlabeled: AnyCard[] = [];
  for (const card of cards) {
    const labels = ctx.labelsByCard.get(card.id);
    if (!labels || labels.length === 0) {
      unlabeled.push(card);
      continue;
    }
    for (const label of labels) {
      const bucket = byLabel.get(label.id);
      if (bucket) bucket.push(card);
      else byLabel.set(label.id, [card]);
    }
  }

  const groups: CardGroup[] = [];
  const orderedLabels = [...ctx.labels].sort(byPosition);
  for (const label of orderedLabels) {
    if (!byLabel.has(label.id) && !ctx.includeEmptyGroups) continue;
    groups.push({
      key: `label:${label.id}`,
      label: label.name,
      icon: "tag",
      color: label.color ?? null,
      acceptsDrop: false,
      meta: { labelId: label.id },
      cards: sortGroupCards(byLabel.get(label.id) ?? [], sortMode),
    });
  }

  if (unlabeled.length > 0 || ctx.includeEmptyGroups) {
    groups.push({
      key: `label:${NULL_GROUP_KEY}`,
      label: $localize`:Group heading for cards with no label:No label`,
      icon: "tag-off",
      color: "gray",
      acceptsDrop: false,
      meta: {},
      cards: sortGroupCards(unlabeled, sortMode),
    });
  }

  return groups;
}

function groupByDueDate(cards: AnyCard[], ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const byBucket = new Map<DueBucket, AnyCard[]>();
  const now = ctx.now ?? new Date();
  for (const card of cards) {
    const bucket = dueBucket(card, now);
    const list = byBucket.get(bucket);
    if (list) list.push(card);
    else byBucket.set(bucket, [card]);
  }

  return DUE_BUCKET_ORDER
    .filter((bucket) => ctx.includeEmptyGroups || byBucket.has(bucket))
    .map((bucket) => {
      const meta = DUE_BUCKET_META[bucket];
      return {
        key: `due:${bucket}`,
        label: meta.label,
        icon: meta.icon,
        color: meta.color,
        acceptsDrop: false,
        meta: { bucket },
        cards: sortGroupCards(byBucket.get(bucket) ?? [], sortMode),
      };
    });
}

function groupByCompletion(cards: AnyCard[], ctx: GroupingContext, sortMode: SortBy): CardGroup[] {
  const open: AnyCard[] = [];
  const done: AnyCard[] = [];
  for (const card of cards) {
    if (card.completedAt) done.push(card);
    else open.push(card);
  }
  const groups: CardGroup[] = [];
  if (open.length > 0 || ctx.includeEmptyGroups) {
    groups.push({
      key: "completion:open",
      label: $localize`:card state|Group heading for cards not yet completed:Open`,
      icon: "circle",
      color: null,
      acceptsDrop: false,
      meta: { completed: false },
      cards: sortGroupCards(open, sortMode),
    });
  }
  if (done.length > 0 || ctx.includeEmptyGroups) {
    groups.push({
      key: "completion:done",
      label: $localize`:Group heading for completed cards:Completed`,
      icon: "circle-check",
      color: "green",
      acceptsDrop: false,
      meta: { completed: true },
      cards: sortGroupCards(done, sortMode),
    });
  }
  return groups;
}

/**
 * Sort cards inside a group. Position sort is the natural board order; all
 * date sorts pin missing values to the bottom so that empty-due-date cards
 * don't dominate the top when a user picks "due date" sort.
 */
export function sortGroupCards(cards: AnyCard[], mode: SortBy): AnyCard[] {
  const arr = [...cards];
  switch (mode) {
    case "position":
      return arr.sort(byPosition);
    case "title-asc":
      return arr.sort((a, b) => TEXT_COLLATOR.compare(a.title, b.title));
    case "title-desc":
      return arr.sort((a, b) => TEXT_COLLATOR.compare(b.title, a.title));
    case "due-asc":
      return arr.sort(byNullableString((c) => c.dueDateLocalDate, "asc"));
    case "due-desc":
      return arr.sort(byNullableString((c) => c.dueDateLocalDate, "desc"));
    case "start-asc":
      return arr.sort(byNullableString((c) => c.startDateLocalDate, "asc"));
    case "start-desc":
      return arr.sort(byNullableString((c) => c.startDateLocalDate, "desc"));
    case "created-desc":
      return arr.sort(byDate((c) => c.createdAt as unknown as string | Date, "desc"));
    case "created-asc":
      return arr.sort(byDate((c) => c.createdAt as unknown as string | Date, "asc"));
    case "updated-desc":
      return arr.sort(byDate((c) => c.updatedAt as unknown as string | Date, "desc"));
    case "updated-asc":
      return arr.sort(byDate((c) => c.updatedAt as unknown as string | Date, "asc"));
    // ISO instants compare lexicographically; cards not in progress (no start) sink to the bottom.
    case "in-progress-longest":
      return arr.sort(byNullableString(inProgressStartIso, "asc"));
    case "in-progress-newest":
      return arr.sort(byNullableString(inProgressStartIso, "desc"));
    default:
      return arr;
  }
}

function inProgressStartIso(card: AnyCard): string | null {
  const since = (card as { inProgressSince?: Date | string | null }).inProgressSince;
  return since ? new Date(since).toISOString() : null;
}

function byNullableString<T>(get: (item: T) => string | null | undefined, dir: "asc" | "desc") {
  const sign = dir === "asc" ? 1 : -1;
  return (a: T, b: T) => {
    const av = get(a);
    const bv = get(b);
    if (!av && !bv) return 0;
    if (!av) return 1; // empties at bottom
    if (!bv) return -1;
    return sign * av.localeCompare(bv);
  };
}

function byDate<T>(get: (item: T) => string | Date | null | undefined, dir: "asc" | "desc") {
  const sign = dir === "asc" ? 1 : -1;
  return (a: T, b: T) => {
    const at = toTime(get(a));
    const bt = toTime(get(b));
    if (at === bt) return 0;
    if (Number.isNaN(at)) return 1;
    if (Number.isNaN(bt)) return -1;
    return sign * (at - bt);
  };
}

function toTime(value: string | Date | null | undefined): number {
  if (!value) return Number.NaN;
  if (value instanceof Date) return value.getTime();
  return new Date(value).getTime();
}
