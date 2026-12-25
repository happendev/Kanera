import type { ElementRef } from "@angular/core";
import { Injectable, computed, inject, signal, type Signal } from "@angular/core";
import { cardBranchName, cardPath } from "@kanera/shared/card-links";
import type { WireBoardMemberUser, WireCard, WireCardChecklist, WireCardLabel, WireCardSummary } from "@kanera/shared/events";
import { barDurationDays, plannedBar } from "@kanera/shared/schedule";
import type { CardLabel } from "@kanera/shared/schema";
import { ApiClient, ApiError, apiErrorMessage } from "../../core/api/api.client";
import { icu } from "../../core/i18n/icu";
import { copyToClipboard } from "../../shared/clipboard";
import { CompletionWarningService } from "../../shared/completion-warning.service";
import { formatDate } from "../../shared/date-format";
import { localDateKey, parseDateKey } from "../../shared/day-key.util";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { ToastService } from "../../shared/toast.service";
import type { UserProfileAction } from "../../shared/user-profile/user-profile-card.service";
import type { BoardPickerPick } from "./board-picker.popover";
import { BoardState } from "./board-state";
import { buildCardAgentPrompt } from "./card-agent-prompt";
import { dueDateInputValue, dueDateSlotFor, formatDueDate, isDueSoon, isOverdue, type DueDateSlotSelection } from "./due-date.util";
import { formatTrackedDuration, hasTimeInProgress, timeInProgressChip, type ReportedInProgressClock, type TimeInProgressChip } from "./time-in-progress.util";

export interface CardDetailMetadataHost {
  card: Signal<WireCard | WireCardSummary>;
  canEdit: Signal<boolean>;
  canArchive: Signal<boolean>;
  members: Signal<WireBoardMemberUser[]>;
  assigneeIds: Signal<string[]>;
  cardLabels: Signal<(CardLabel | WireCardLabel)[]>;
  cardLabelIds: Signal<string[]>;
  checklists: Signal<WireCardChecklist[]>;
  panel: Signal<ElementRef<HTMLElement> | undefined>;
  emitClose: () => void;
}

/**
 * Owns header and metadata actions/pickers for an open `CardDetailComponent`: list/board moves,
 * duplication, completion, archiving, tracked time-in-progress editing, assignees, labels, start/due
 * dates, and clipboard copy helpers.
 */
@Injectable()
export class CardDetailMetadataService {
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly clock = inject(MinuteClockService);
  private readonly toasts = inject(ToastService);
  private readonly completionWarning = inject(CompletionWarningService);
  private host!: CardDetailMetadataHost;

  readonly memberPickerOpen = signal(false);
  readonly labelPickerOpen = signal(false);
  readonly dueDatePickerOpen = signal(false);
  readonly startDatePickerOpen = signal(false);
  readonly moveToListOpen = signal(false);
  readonly moveToListAnchor = signal<HTMLElement | null>(null);
  readonly moveToListPlacement = { width: 220, maxHeight: 320, minHeight: 150 } as const;
  readonly actionsMenuOpen = signal(false);
  readonly actionsMenuPlacement = { align: "end", width: 220, maxHeight: 320, minHeight: 130, gap: 4 } as const;
  readonly copyToBoardOpen = signal(false);
  readonly moveToBoardOpen = signal(false);
  // The caret on the board chip opens its own Move to board picker. It is tracked apart from the
  // ··· menu's copy (moveToBoardOpen) and per spot, because the subheader and the labelled Board
  // section both render the chip (only one is visible) and each must anchor its own picker.
  readonly boardMovePickerAt = signal<"subheader" | "section" | null>(null);
  readonly canMoveToBoard = computed(() => this.state.workspaceKind() !== "board");
  readonly duplicating = signal(false);
  readonly savingCompletion = signal(false);
  // The card this user just completed from the header, so its tick draws in. Keyed by card so a
  // reused detail panel opening another, already complete card stays still.
  readonly completionTickedCardId = signal<string | null>(null);
  readonly archiving = signal(false);

  readonly currentList = computed(() => this.state.lists().find((l) => l.id === this.host.card().listId));
  readonly otherLists = computed(() => this.state.visibleLists().filter((l) => l.id !== this.host.card().listId));
  /** Start dates belong to the Timeline, which the workspace can switch off. */
  readonly timelineEnabled = computed(() => this.state.timelineEnabled());
  /**
   * Labels are workspace-scoped and the API only lets workspace admins create them, so the label
   * picker offers "Create label …" to exactly those viewers (and only while the card is editable).
   */
  readonly canCreateLabels = computed(() => this.host.canEdit() && this.state.viewerIsWorkspaceAdmin());

  /**
   * The card's tracked time in progress, shown above the description. Same reading as the tile, but
   * in the two-unit form: the detail has room to say "3d 4h" where the tile can only say "3d".
   */
  readonly timeInProgress = computed<(TimeInProgressChip & { detail: string }) | null>(() => {
    const card = this.host.card();
    // A corrected total can arrive between minute ticks; render it using the current instant.
    const now = Math.max(this.clock.now(), Date.now());
    // The alert setting is only read for a card that has time to show.
    if (!this.state.inProgressEnabled() || !hasTimeInProgress(card)) return null;
    const chip = timeInProgressChip(card, now, this.state.inProgressAlertDays(), this.state.workspaceTimeZone())!;
    return { ...chip, detail: formatTrackedDuration(chip.ms) };
  });

  // Correcting tracked time is an audited workspace-admin action (see PUT /cards/:id/in-progress-time).
  readonly canCorrectTimeInProgress = computed(() => this.host.canEdit() && this.state.viewerIsWorkspaceAdmin() && this.state.inProgressEnabled());
  readonly editingTimeInProgress = signal(false);
  readonly savingTimeInProgress = signal(false);
  readonly timeInProgressError = signal(false);
  readonly timeDraftHours = signal(0);
  readonly timeDraftMinutes = signal(0);

  /**
   * Clicking an assignee opens their profile card, where editors find "Unassign". Unassigning used to
   * be the avatar's own click, so a tap meant to see who someone is silently removed them instead.
   */
  readonly assigneeProfileActions = computed(() => {
    const actions = new Map<string, readonly UserProfileAction[]>();
    if (!this.host.canEdit()) return actions;
    for (const userId of this.host.assigneeIds()) {
      actions.set(userId, [{ id: "unassign", label: $localize`:Profile card action - remove this person from the card:Unassign`, icon: "user-minus", tone: "danger", run: () => this.toggleAssignee(userId) }]);
    }
    return actions;
  });

  attach(host: CardDetailMetadataHost): void {
    this.host = host;
  }

  hasOpenPopover(): boolean {
    return Boolean(
      this.moveToListOpen() || this.memberPickerOpen() || this.labelPickerOpen()
      || this.dueDatePickerOpen() || this.startDatePickerOpen() || this.actionsMenuOpen()
      || this.copyToBoardOpen() || this.moveToBoardOpen() || this.boardMovePickerAt(),
    );
  }

  closePopovers(): void {
    this.moveToListOpen.set(false);
    this.memberPickerOpen.set(false);
    this.labelPickerOpen.set(false);
    this.dueDatePickerOpen.set(false);
    this.startDatePickerOpen.set(false);
    this.actionsMenuOpen.set(false);
    this.copyToBoardOpen.set(false);
    this.moveToBoardOpen.set(false);
    this.boardMovePickerAt.set(null);
  }

  handleDocumentClick(target: HTMLElement | null): void {
    if (!target?.closest(".member-picker-wrap")) this.memberPickerOpen.set(false);
    if (!target?.closest(".label-picker-wrap")) this.labelPickerOpen.set(false);
    // The start and due pickers share badge styling but close independently of each other.
    if (!target?.closest(".due-picker-wrap:not(.start-picker-wrap)")) this.dueDatePickerOpen.set(false);
    if (!target?.closest(".start-picker-wrap")) this.startDatePickerOpen.set(false);
    if (!target?.closest(".card-board-chip")) this.boardMovePickerAt.set(null);
  }

  async copyCardLink(): Promise<void> {
    const card = this.host.card();
    const url = new URL(cardPath(card.organisationKey, card.key), window.location.origin).toString();
    await navigator.clipboard?.writeText(url).catch(() => undefined);
  }

  /** The header's key chip and the ··· menu's Copy key both land here; the toast confirms the copy. */
  async copyCardKey(): Promise<void> {
    this.actionsMenuOpen.set(false);
    // A refused clipboard write stays silent, as it did before the chip existed.
    const copied = await copyToClipboard(this.host.card().key).then(() => true, () => false);
    if (copied) this.toasts.success($localize`:Toast after copying a card's key:Copied to clipboard.`, "copy");
  }

  async copyBranchName(): Promise<void> {
    const card = this.host.card();
    await navigator.clipboard?.writeText(cardBranchName(card.key, card.title)).catch(() => undefined);
  }

  async copyAgentPrompt(): Promise<void> {
    const card = this.host.card();
    // The drawer already holds the description and checklists, so this copies synchronously.
    const prompt = buildCardAgentPrompt({
      key: card.key,
      url: new URL(cardPath(card.organisationKey, card.key), window.location.origin).toString(),
      title: card.title,
      // The published description, not an unsaved draft: the summary card lacks one until detail loads.
      description: this.state.detailForCard(card.id)?.card.description ?? ("description" in card ? card.description : null),
      checklists: this.host.checklists(),
    });
    try {
      await copyToClipboard(prompt);
      this.toasts.success($localize`:Toast after copying a coding-agent prompt for a card:Prompt copied.`, "robot");
    } catch {
      this.toasts.error($localize`:Toast when copying a coding-agent prompt for a card fails:Couldn't copy the prompt.`);
    }
  }

  startEditTimeInProgress(ms: number): void {
    const minutes = Math.floor(ms / 60_000);
    this.timeDraftHours.set(Math.floor(minutes / 60));
    this.timeDraftMinutes.set(minutes % 60);
    this.timeInProgressError.set(false);
    this.editingTimeInProgress.set(true);
  }

  async saveTimeInProgress(): Promise<void> {
    if (!this.canCorrectTimeInProgress() || this.savingTimeInProgress()) return;
    const hours = Math.max(0, Math.min(100_000, Math.trunc(this.timeDraftHours() || 0)));
    const minutes = Math.max(0, Math.min(59, Math.trunc(this.timeDraftMinutes() || 0)));
    this.savingTimeInProgress.set(true);
    this.timeInProgressError.set(false);
    try {
      const card = await this.api.put<WireCard>(`/cards/${this.host.card().id}/in-progress-time`, { seconds: hours * 3600 + minutes * 60 });
      this.state.updateCard(card);
      this.editingTimeInProgress.set(false);
    } catch {
      this.timeInProgressError.set(true);
    } finally {
      this.savingTimeInProgress.set(false);
    }
  }

  /** The list popover anchors to its trigger; from the keyboard, find that trigger in the panel. */
  openMoveToListFromKeyboard(): void {
    if (this.moveToListOpen()) {
      this.moveToListOpen.set(false);
      return;
    }
    const trigger = this.host.panel()?.nativeElement.querySelector<HTMLElement>(".move-list-btn");
    if (!trigger) return;
    this.moveToListAnchor.set(trigger);
    this.moveToListOpen.set(true);
  }

  /**
   * Keyboard step to the neighbouring list, in the order the board renders its columns
   * (`visibleLists`: unarchived, by position). Separators live inside lists, so there is nothing to
   * skip. At either end, or for a card whose list is archived, this does nothing. It goes through
   * `moveToList`, so it is the picker's own move: same permission guard, optimistic update and API call.
   */
  moveToAdjacentList(step: 1 | -1): void {
    const lists = this.state.visibleLists();
    const index = lists.findIndex((list) => list.id === this.host.card().listId);
    const target = index === -1 ? undefined : lists[index + step];
    if (target) void this.moveToList(target.id);
  }

  toggleMoveToList(e: MouseEvent): void {
    const next = !this.moveToListOpen();
    if (next && e.currentTarget instanceof HTMLElement) this.moveToListAnchor.set(e.currentTarget);
    this.moveToListOpen.set(next);
  }

  async moveToList(listId: string): Promise<void> {
    if (!this.host.canEdit()) return;
    this.moveToListOpen.set(false);
    const card = this.host.card();
    const position = this.state.positionForCardDrop(card.id, listId, null, undefined);
    try {
      await this.state.sendCardMove(card.id, listId, position, () =>
        this.api.post<{ id: string; listId: string; position: string } & ReportedInProgressClock>(`/cards/${card.id}/move`, { listId, beforeCardId: null }));
    } catch (error) {
      // sendCardMove has already put the card back; say why instead of leaving a silent snap-back.
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when moving a card to another list fails:Couldn't move the card. Try again.`));
    }
  }

  toggleActionsMenu(): void {
    this.actionsMenuOpen.update((value) => !value);
  }

  toggleCopyToBoard(e: MouseEvent): void {
    e.stopPropagation();
    this.copyToBoardOpen.update((v) => !v);
  }

  toggleBoardMovePicker(at: "subheader" | "section", e: MouseEvent): void {
    if (!this.canMoveToBoard()) return;
    e.stopPropagation();
    this.boardMovePickerAt.update((current) => current === at ? null : at);
  }

  toggleMoveToBoard(e: MouseEvent): void {
    if (!this.canMoveToBoard()) return;
    e.stopPropagation();
    this.moveToBoardOpen.update((v) => !v);
  }

  async duplicateCard(): Promise<void> {
    if (!this.host.canEdit() || this.duplicating()) return;
    this.duplicating.set(true);
    try {
      await this.api.post(`/cards/${this.host.card().id}/duplicate`, {});
      this.toasts.success($localize`Card duplicated.`, "copy");
      this.actionsMenuOpen.set(false);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when duplicating a card fails:Couldn't duplicate the card. Try again.`));
    } finally {
      this.duplicating.set(false);
    }
  }

  async toggleCompletion(): Promise<void> {
    if (!this.host.canEdit() || this.savingCompletion()) return;
    this.savingCompletion.set(true);
    try {
      if (!await this.completionWarning.allow(!this.host.card().completedAt, { cardIds: [this.host.card().id] })) return;
      const cardId = this.host.card().id;
      const completed = !this.host.card().completedAt;
      if (completed) this.completionTickedCardId.set(cardId);
      try {
        const card = await this.api.patch<WireCard>(`/cards/${cardId}/completion`, { completed });
        this.state.updateCard(card);
      } catch (error) {
        // Drop the pending tick so a later completion (from anywhere) doesn't replay its draw-in.
        if (this.completionTickedCardId() === cardId) this.completionTickedCardId.set(null);
        this.toasts.error(apiErrorMessage(error, completed
          ? $localize`:Toast when marking a card complete fails:Couldn't mark the card complete. Try again.`
          : $localize`:Toast when marking a card incomplete fails:Couldn't mark the card incomplete. Try again.`));
      }
    } finally {
      this.savingCompletion.set(false);
    }
  }

  async copyToBoard(target: BoardPickerPick): Promise<void> {
    if (!this.host.canEdit()) return;
    this.copyToBoardOpen.set(false);
    this.actionsMenuOpen.set(false);
    try {
      await this.api.post(`/cards/${this.host.card().id}/duplicate`, { boardId: target.boardId, listId: target.listId });
      this.toasts.success($localize`Card copied to the selected board.`, "copy-plus");
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when copying a card to another board fails:Couldn't copy the card to that board. Try again.`));
    }
  }

  async moveToBoard(target: BoardPickerPick): Promise<void> {
    if (!this.host.canEdit() || !this.canMoveToBoard()) return;
    this.moveToBoardOpen.set(false);
    this.boardMovePickerAt.set(null);
    this.actionsMenuOpen.set(false);
    try {
      await this.api.post(`/cards/${this.host.card().id}/move-to-board`, { boardId: target.boardId });
    } catch (error) {
      // The card stays where it was, so keep the drawer open on it.
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when moving a card to another board fails:Couldn't move the card to that board. Try again.`));
      return;
    }
    this.toasts.success($localize`Card moved to the selected board.`, "arrow-right");
    this.host.emitClose();
  }

  async setArchived(archived: boolean): Promise<void> {
    // Gate on canArchive (role + online, archive-agnostic) not canEdit: canEdit is false for an
    // already-archived card, but unarchiving must still work. Both are blocked while offline.
    if (!this.host.canArchive() || this.archiving()) return;
    this.archiving.set(true);
    try {
      const cardId = this.host.card().id;
      const card = await this.api.patch<WireCard>(`/cards/${cardId}/archive`, { archived });
      this.state.updateCard(card);
      // Archive commits immediately and Undo issues the reverse PATCH; see card-actions-menu.
      if (archived) {
        this.toasts.undoable({
          message: $localize`Card archived.`,
          icon: "archive",
          undo: async () => {
            const restored = await this.api.patch<WireCard>(`/cards/${cardId}/archive`, { archived: false });
            this.state.updateCard(restored);
          },
        });
      } else {
        this.toasts.success($localize`Card restored.`, "archive-off");
      }
    } finally {
      this.archiving.set(false);
    }
  }

  /** Create a workspace label from the picker's search text, then apply it as if it had been picked. */
  async createLabel(name: string): Promise<void> {
    if (!this.canCreateLabels()) return;
    const label = await this.api.post<WireCardLabel>(`/workspaces/${this.host.card().workspaceId}/card-labels`, { name });
    // Add it locally before assigning: the card-labels echo for an id BoardState has not seen yet
    // forces a full board resync, and the cardLabel:created echo is not guaranteed to land first.
    // The socket handler replaces by id, so the echo that follows is a no-op.
    this.state.cardLabels.update((labels) => [...labels.filter((l) => l.id !== label.id), label]);
    await this.toggleLabel(label.id);
  }

  async toggleLabel(labelId: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const current = this.host.cardLabelIds();
    const next = current.includes(labelId)
      ? current.filter((id) => id !== labelId)
      : [...current, labelId];
    await this.api.put(`/cards/${this.host.card().id}/labels`, { labelIds: next });
  }

  assignedMembers(): WireBoardMemberUser[] {
    const ids = this.host.assigneeIds();
    if (ids.length === 0) return [];
    return this.host.members().filter((m) => ids.includes(m.userId));
  }

  assignedLabels(): (CardLabel | WireCardLabel)[] {
    const ids = this.host.cardLabelIds();
    if (ids.length === 0) return [];
    return this.host.cardLabels().filter((l) => ids.includes(l.id));
  }

  toggleMemberPicker(e: MouseEvent): void {
    e.stopPropagation();
    this.memberPickerOpen.update((v) => !v);
  }

  toggleLabelPicker(e: MouseEvent): void {
    e.stopPropagation();
    this.labelPickerOpen.update((v) => !v);
  }

  toggleDueDatePicker(e: MouseEvent): void {
    e.stopPropagation();
    this.dueDatePickerOpen.update((v) => !v);
  }

  async setDueDate(dateStr: string, slot: DueDateSlotSelection = "anyTime"): Promise<void> {
    if (!this.host.canEdit()) return;
    const dueDateLocalDate = dateStr || null;
    const card = await this.api.patch<WireCard>(`/cards/${this.host.card().id}`, {
      dueDateLocalDate,
      dueDateSlot: dueDateLocalDate ? slot : null,
    });
    this.state.updateCard(card);
    if (!dueDateLocalDate) this.dueDatePickerOpen.set(false);
  }

  dueDateInputValue(): string {
    return dueDateInputValue(this.host.card().dueDateLocalDate);
  }

  dueDateSlot(): DueDateSlotSelection {
    return dueDateSlotFor(this.host.card().dueDateSlot);
  }

  hasDueDate(): boolean {
    return Boolean(this.host.card().dueDateLocalDate);
  }

  dueDateText(): string {
    const card = this.host.card();
    return formatDueDate(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  dueDateOverdue(): boolean {
    const card = this.host.card();
    return !card.archivedAt && !card.completedAt && isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  /**
   * "10 days late" beside an overdue due date, so nobody has to count back from the date. Days are
   * whole calendar days from the due day to the viewer's today; a slot that passed earlier today
   * reads "overdue" rather than "0 days late".
   */
  dueDateLateText(): string {
    const due = this.host.card().dueDateLocalDate;
    if (!due || !this.dueDateOverdue()) return "";
    const days = Math.max(0, Math.round((parseDateKey(localDateKey(new Date())).getTime() - parseDateKey(due).getTime()) / 86_400_000));
    return icu($localize`:Suffix on an overdue due date badge, e.g. Due 1 Dec · 10 days late:{count, plural, =0 {overdue} one {# day late} other {# days late}}`, { count: days });
  }

  dueDateDueSoon(): boolean {
    const card = this.host.card();
    return !card.archivedAt && !card.completedAt && isDueSoon(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  toggleStartDatePicker(e: MouseEvent): void {
    e.stopPropagation();
    this.startDatePickerOpen.update((v) => !v);
  }

  /**
   * The planned start is date-only (no slot): it marks where the card's Timeline bar begins. The API
   * rejects a start after the due date with a 400 and clamps the start when the due date moves
   * before it, so the due-date path needs no guard of its own.
   */
  async setStartDate(dateStr: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const startDateLocalDate = dateStr || null;
    try {
      const card = await this.api.patch<WireCard>(`/cards/${this.host.card().id}`, { startDateLocalDate });
      this.state.updateCard(card);
    } catch (error) {
      const message = error instanceof ApiError ? (error.body as { message?: unknown } | null)?.message : null;
      this.toasts.error(typeof message === "string" && message.trim() ? message : $localize`:Toast when saving a card's start date fails:Couldn't save the start date.`);
      return;
    }
    if (!startDateLocalDate) this.startDatePickerOpen.set(false);
  }

  startDateInputValue(): string {
    return dueDateInputValue(this.host.card().startDateLocalDate);
  }

  hasStartDate(): boolean {
    return Boolean(this.host.card().startDateLocalDate);
  }

  startDateText(): string {
    const start = this.host.card().startDateLocalDate;
    return start ? formatDate(start, "short") : "";
  }

  /** "5 working days" once both ends of the planned bar exist; the Timeline measures bars the same way. */
  durationHint(): string {
    const card = this.host.card();
    if (!card.startDateLocalDate || !card.dueDateLocalDate) return "";
    const days = barDurationDays(plannedBar(card));
    return icu($localize`:Hint beside a card's start and due dates - working-day length of the planned bar:{days, plural, one {# working day} other {# working days}}`, { days });
  }

  async toggleAssignee(userId: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const assignableIds = new Set(this.host.members().filter((member) => member.role !== "observer").map((member) => member.userId));
    const current = this.host.assigneeIds().filter((id) => assignableIds.has(id));
    const next = current.includes(userId)
      ? current.filter((id) => id !== userId)
      : [...current, userId];
    this.state.setCardAssignees(this.host.card().id, next);
    try {
      await this.api.put(`/cards/${this.host.card().id}/assignees`, { userIds: next });
    } catch (e) {
      this.state.setCardAssignees(this.host.card().id, current);
      throw e;
    }
  }
}
