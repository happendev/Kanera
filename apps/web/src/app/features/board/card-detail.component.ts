import { CdkTrapFocus } from "@angular/cdk/a11y";
import { SegmentedComponent, type SegmentedOption } from "../../shared/segmented.component";
import type { CdkDragDrop, CdkDragMove } from "@angular/cdk/drag-drop";
import { moveItemInArray, transferArrayItem } from "@angular/cdk/drag-drop";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { NgTemplateOutlet } from "@angular/common";
import type { ElementRef } from "@angular/core";
import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, Injector, input, output, signal, untracked, viewChild, ViewEncapsulation } from "@angular/core";
import { Router } from "@angular/router";
import { ALLOWED_ATTACHMENT_EXTENSIONS, ALLOWED_ATTACHMENT_MIME } from "@kanera/shared/attachments";
import { cardBranchName, cardPath } from "@kanera/shared/card-links";
import { buildCardAgentPrompt } from "./card-agent-prompt";
import type { CardLinkedItemsResponse, CardMirrorStatus, CardRelationCard, CardRelationsResponse, LinkedInternalSummary } from "@kanera/shared/dto";
import { expandWireCard, SERVER_EVENTS, type CardAttachmentRow, type ServerToClientEvents, type WireAgentRun, type WireBoardMemberUser, type WireCard, type WireCardChecklist, type WireCardChecklistItem, type WireCardDetail, type WireCardLabel, type WireCardSummary, type WireChecklistTemplate, type WireCustomFieldOption } from "@kanera/shared/events";
import { barDurationDays, plannedBar } from "@kanera/shared/schedule";
import type { CardCustomFieldValue, CardLabel } from "@kanera/shared/schema";
import { ApiClient, ApiError, apiErrorMessage } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { EditorDrafts } from "../../core/browser/editor-drafts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { icu } from "../../core/i18n/icu";
import { appLocale } from "../../core/i18n/locale";
import { KeyboardShortcutsService } from "../../core/keyboard/keyboard-shortcuts.service";
import { MediaDownloadService } from "../../core/media/media-download.service";
import { visibleSignedMediaUrl } from "../../core/media/signed-media-url";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { registerSocketHandlers } from "../../core/realtime/socket-handlers";
import { SocketService } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { attachmentIconClass } from "../../shared/attachment-icons";
import { attachmentPreviewType, type AttachmentPreviewType } from "../../shared/attachment-preview";
import { openAttachmentPreview, toLightboxAttachments } from "../../shared/attachments/attachment-lightbox";
import { AttachmentUploadQueue } from "../../shared/attachments/attachment-upload-queue.service";
import { clipboardAttachmentFiles, dragTargetElement, fileDragActiveSignal, hasDraggedFiles, isEditablePasteTarget, isEditorDropTarget } from "../../shared/attachments/file-transfer";
import { AvatarComponent } from "../../shared/avatar.component";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { CompletionWarningService } from "../../shared/completion-warning.service";
import { ConfirmService } from "../../shared/confirm.service";
import { formatDate, formatDateTime, formatFeedTime } from "../../shared/date-format";
import { DraftBannerComponent } from "../../shared/draft-banner.component";
import { MinuteClockService } from "../../shared/minute-clock.service";
import { PendingCustomFieldIds } from "../../shared/pending-custom-field-ids";
import { ToastService } from "../../shared/toast.service";
import { copyToClipboard } from "../../shared/clipboard";
import { TooltipDirective } from "../../shared/tooltip.directive";
import type { UserProfileAction } from "../../shared/user-profile/user-profile-card.service";
import { BoardMirrorsService } from "../board-mirrors/board-mirrors.service";
import type { BoardPickerPick } from "./board-picker.popover";
import { betweenBoardPositions, BoardState, type AnyCustomField } from "./board-state";
import { CardActivityComponent } from "./card-activity.component";
import { CardDetailAttachmentsComponent } from "./card-detail-attachments.component";
import { CardDetailChecklistsComponent } from "./card-detail-checklists.component";
import { CardDetailDescriptionComponent } from "./card-detail-description.component";
import { CardDetailFieldsComponent } from "./card-detail-fields.component";
import { CardDetailHeaderComponent } from "./card-detail-header.component";
import { CardDetailLayoutService } from "./card-detail-layout.service";
import { CardDetailMetadataComponent } from "./card-detail-metadata.component";
import { CardDetailPersistence } from "./card-detail-persistence.service";
import { CardDetailRequest } from "./card-detail-request";
import { createCardDetailViewModel } from "./card-detail-view-model";
import { CardGitHubPullsComponent } from "./card-github-pulls.component";
import { isPlainPrimaryClick } from "./card-navigation.util";
import { CardRelationsComponent } from "./card-relations.component";
import { blockerStatus, hiddenBlockersLabel } from "./card-relations.util";
import { captureBoardCustomFieldWrite } from "./custom-field-write";
import { DatePickerPopover } from "./date-picker.popover";
import { DescriptionEditorComponent } from "./description-editor.component";
import { DescriptionViewerComponent } from "./description-viewer.component";
import { dueDateInputValue, dueDateSlotFor, formatDueDate, isDueSoon, isOverdue, type DueDateSlotSelection } from "./due-date.util";
import type { ImageLightboxItem } from "./image-lightbox.component";
import { ImageLightboxService } from "./image-lightbox.service";
import { MemberPickerPopover } from "./member-picker.popover";
import { formatTrackedDuration, hasTimeInProgress, timeInProgressChip, type ReportedInProgressClock, type TimeInProgressChip } from "./time-in-progress.util";
import { AgentIconPipe } from "../../shared/agent-icon.pipe";

const CHECKLIST_DRAG_SCROLL_EDGE_PX = 80;
const CHECKLIST_DRAG_SCROLL_MAX_STEP_PX = 20;

// The detail column is its own scroller, so CDK's document auto-scroll cannot reveal checklist
// rows above or below the viewport. Increase the nudge as the pointer approaches either edge.
// The scroller carries `cdkScrollable` so CDK tracks it as a scrollable parent: that is what makes
// each manual scrollTop change re-sort the drag against the newly revealed rows. Without the
// registration CDK ignores the scroll event and the drop indicator freezes at its pre-scroll slot.
function checklistDragScrollStep(pointerY: number, top: number, bottom: number): number {
  if (pointerY < top + CHECKLIST_DRAG_SCROLL_EDGE_PX) {
    const distance = top + CHECKLIST_DRAG_SCROLL_EDGE_PX - pointerY;
    return -Math.ceil(Math.min(1, Math.max(0, distance / CHECKLIST_DRAG_SCROLL_EDGE_PX)) * CHECKLIST_DRAG_SCROLL_MAX_STEP_PX);
  }
  if (pointerY > bottom - CHECKLIST_DRAG_SCROLL_EDGE_PX) {
    const distance = pointerY - (bottom - CHECKLIST_DRAG_SCROLL_EDGE_PX);
    return Math.ceil(Math.min(1, Math.max(0, distance / CHECKLIST_DRAG_SCROLL_EDGE_PX)) * CHECKLIST_DRAG_SCROLL_MAX_STEP_PX);
  }
  return 0;
}

const BYTES_FORMAT = new Intl.NumberFormat(appLocale());
const SIZE_FORMAT = new Intl.NumberFormat(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

@Component({
  selector: "k-card-detail",
  standalone: true,
  imports: [AgentIconPipe, SegmentedComponent, CardDetailAttachmentsComponent, CardDetailChecklistsComponent, CardDetailFieldsComponent, CardDetailDescriptionComponent, CardDetailMetadataComponent, CardDetailHeaderComponent, CdkTrapFocus, CardGitHubPullsComponent, CardRelationsComponent,
    NgTemplateOutlet,
    CdkScrollable,
    AnchoredPanelDirective,
    AvatarComponent,
    MemberPickerPopover,
    DatePickerPopover,
    CardActivityComponent,
    DraftBannerComponent,
    DescriptionEditorComponent,
    DescriptionViewerComponent,
    TooltipDirective,
  ],
  // Component-scoped so each open card has its own upload queue.
  providers: [AttachmentUploadQueue, CardDetailPersistence],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./card-detail.component.html",
  styleUrl: "./card-detail.component.scss",
  encapsulation: ViewEncapsulation.None,
  host: { class: "card-detail-root" },
})
export class CardDetailComponent {
  private readonly checklistsSection = viewChild(CardDetailChecklistsComponent);
  private readonly descriptionSection = viewChild(CardDetailDescriptionComponent);
  private readonly headerSection = viewChild(CardDetailHeaderComponent);
  private readonly toasts = inject(ToastService);
  private readonly api = inject(ApiClient);
  private readonly detailRequest = new CardDetailRequest(this.api);
  private readonly completionWarning = inject(CompletionWarningService);
  private readonly auth = inject(AuthService);
  private readonly editorDrafts = inject(EditorDrafts);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly mediaDownloads = inject(MediaDownloadService);
  private readonly unsavedDraftSource = Symbol("card-description-draft");
  private readonly checklistItemUnsavedDraftSource = Symbol("checklist-item-description-draft");
  private readonly persistence = inject(CardDetailPersistence);
  private readonly offlineCache = inject(OfflineCacheService);
  private readonly sockets = inject(SocketService);
  private readonly state = inject(BoardState);
  private readonly clock = inject(MinuteClockService);
  private readonly router = inject(Router);
  private readonly layout = inject(CardDetailLayoutService);
  private readonly confirm = inject(ConfirmService);
  private readonly workspaces = inject(WorkspaceService);
  private readonly notifications = inject(NotificationsService);
  private readonly mirrors = inject(BoardMirrorsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly shortcuts = inject(KeyboardShortcutsService);
  readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;
  private readonly customFieldSaveKeys = new Map<string, { saveKey: string }>();
  private readonly pendingFieldIds = new PendingCustomFieldIds();
  readonly imageLightbox = inject(ImageLightboxService);

  // effectiveMode forces modal below lg (panel option removed); canToggle hides
  // the layout switch there so the forced modal can't be flipped back to panel.
  readonly mode = this.layout.effectiveMode;
  readonly canToggle = this.layout.canToggle;
  readonly canArchive = this.state.canEdit;
  // Role-only counterpart of canArchive for STRUCTURAL gating of the archive/actions UI, so it
  // stays mounted (disabled) across offline blips instead of unmounting. canArchive still gates
  // the actual mutations and button disabled state.
  readonly canArchiveRole = this.state.canEditRole;
  readonly canEdit = computed(() => this.state.canEdit() && !this.card().archivedAt);
  // Role-based permission without the connectivity check. Drives structural @if gating
  // in the template so edit controls stay mounted (and merely disable) across offline
  // blips instead of unmounting/remounting. See `BoardState.canEditRole`.
  readonly canEditRole = computed(() => this.state.canEditRole() && !this.card().archivedAt);
  readonly sourceLists = this.state.visibleLists;
  readonly isWatchingCard = computed(() => this.notifications.isWatchingCard(this.card().id));
  readonly showCardWatchButton = computed(() => !this.notifications.isWatchingBoard(this.boardId()));
  /** Text the template binds (tooltips and aria labels that switch with state or carry a name). */
  readonly labels = {
    cardDetail: (title: string) => $localize`:Dialog label; title is the card title:Card detail: ${title}:title:`,
    markComplete: $localize`:Button - mark the card or checklist item done:Mark complete`,
    markIncomplete: $localize`:Button - mark the card or checklist item not done:Mark incomplete`,
    markItemComplete: $localize`:Button:Mark checklist item complete`,
    markItemIncomplete: $localize`:Button:Mark checklist item incomplete`,
    copyKey: (key: string) => $localize`:Tooltip; key is the card's short key, e.g. ENG-42:Copy key ${key}:key:`,
    collapseToPanel: $localize`:Button - show the card as a side panel instead of a dialog:Collapse to side panel`,
    expandToModal: $localize`:Button - show the card as a centred dialog instead of a side panel:Expand to modal`,
    cardWatchers: $localize`:Button - show who watches this card:Card watchers`,
    watchCard: $localize`:Button - follow notifications for this card:Watch card`,
    goToBoard: (board: string) => $localize`:Button label:Go to board ${board}:board:`,
    removeLabel: (label: string) => $localize`:Tooltip on an assigned label chip:Remove ${label}:label:`,
    clickToEdit: $localize`:Tooltip on editable text:Click to edit`,
    showFullDescription: $localize`:Tooltip on a clamped description:Show full description`,
    showCompletedItems: $localize`:Tooltip:Show completed checklist items`,
    hideCompletedItems: $localize`:Tooltip:Hide completed checklist items`,
    expandChecklist: $localize`:Button:Expand checklist`,
    collapseChecklist: $localize`:Button:Collapse checklist`,
    editChecklistTitle: $localize`:Tooltip:Edit checklist title`,
    changeDueDate: $localize`:Tooltip:Change due date`,
    changeItemAssignee: (person: string) => $localize`:Button label; person is the current assignee:Change checklist item assignee from ${person}:person:`,
    assignedTo: (person: string) => $localize`:Tooltip on a checklist item's assignee:Assigned to ${person}:person:`,
    subItems: $localize`:Tooltip - the checklist item has a sub-checklist:Sub-items`,
    allTemplatesAdded: $localize`:Tooltip on a disabled button:All templates already added`,
    addFromTemplateTooltip: $localize`:Tooltip:Add checklist from template`,
    untitled: $localize`:Stand-in for a linked note or card with no title:Untitled`,
    play: (fileName: string) => $localize`:Tooltip on a video or audio attachment:Play ${fileName}:fileName:`,
    playVideo: (fileName: string) => $localize`:Button label:Play video ${fileName}:fileName:`,
    playAudio: (fileName: string) => $localize`:Button label:Play audio ${fileName}:fileName:`,
    preview: (fileName: string) => $localize`:Tooltip on a previewable attachment:Preview ${fileName}:fileName:`,
    previewPdf: (fileName: string) => $localize`:Button label:Preview PDF ${fileName}:fileName:`,
    previewMarkdown: (fileName: string) => $localize`:Button label:Preview Markdown ${fileName}:fileName:`,
    previewText: (fileName: string) => $localize`:Button label:Preview text file ${fileName}:fileName:`,
    previewHtml: (fileName: string) => $localize`:Button label:Preview HTML ${fileName}:fileName:`,
    removeCover: $localize`:Button - remove the card's cover image:Remove cover`,
    setAsCover: $localize`:Button - use this image as the card's cover:Set as cover`,
    checklistItemDetail: (text: string) => $localize`:Dialog label; text is the checklist item:Checklist item detail: ${text}:item:`,
  };
  readonly watcherPopoverOpen = signal(false);
  readonly reminderPopoverOpen = signal(false);
  /** Only a reminder still to come lights the button; a fired one is history, shown in the popover. */
  readonly pendingReminder = computed(() => {
    const reminder = this.notifications.reminderFor(this.card().id);
    return reminder && !reminder.firedAt ? reminder : null;
  });
  readonly reminderLabel = computed(() => {
    const reminder = this.pendingReminder();
    if (!reminder) return $localize`:Button - set a personal reminder for this card:Remind me`;
    return $localize`:Tooltip on the reminder button; when is e.g. "Wed, 4 Mar, 09.00":Reminder: ${formatDateTime(reminder.remindAt, "weekday")}:when:`;
  });
  private readonly injector = inject(Injector);
  readonly panel = viewChild<ElementRef<HTMLElement>>("panel");
  readonly titleInput = computed(() => this.headerSection()?.titleInput());
  readonly detailScroller = viewChild<ElementRef<HTMLElement>>("detailScroller");
  readonly descriptionEditor = computed(() => this.descriptionSection()?.descriptionEditor());
  readonly checklistItemDescriptionEditor = viewChild<DescriptionEditorComponent>("checklistItemDescriptionEditor");
  readonly descViewerInner = computed(() => this.descriptionSection()?.descViewerInner());
  readonly addItemInput = computed(() => this.checklistsSection()?.addItemInput());
  private readonly subChecklistInput = viewChild<ElementRef<HTMLInputElement>>("addChecklistInput");
  readonly addChecklistInput = computed(() => this.subChecklistInput() ?? this.checklistsSection()?.addChecklistInput());
  readonly checklistTitleInput = computed(() => this.checklistsSection()?.checklistTitleInput());
  readonly checklistItemInput = computed(() => this.checklistsSection()?.checklistItemInput());
  readonly checklistItemPanelTitleInput = viewChild<ElementRef<HTMLInputElement>>("checklistItemPanelTitleInput");
  readonly checklistList = computed(() => this.checklistsSection()!.checklistList());
  readonly descriptionExpanded = signal(false);
  readonly descriptionOverflows = signal(false);
  private checklistDragPointerY: number | null = null;
  private checklistDragScrollFrame: number | null = null;

  onChecklistDragStarted(kind: "checklist" | "item" = "checklist") {
    document.body.classList.add("is-checklist-dragging");
    // CDK measures every connected item list as this event returns, before Angular could render a
    // class from state, so this must be on the DOM synchronously: it gives empty item lists the
    // height they need to be measured as drop targets (see card-detail.component.scss).
    if (kind === "item") document.body.classList.add("is-checklist-item-dragging");
    // Drag handles commonly have an open tooltip when the pointer goes down; dismiss it before
    // CDK creates the preview so it cannot obscure the destination rows.
    document.dispatchEvent(new CustomEvent("kanera:drag-start"));
  }

  onChecklistDragMoved(event: CdkDragMove<unknown>) {
    this.checklistDragPointerY = event.pointerPosition.y;
    if (this.checklistDragScrollFrame !== null) return;

    const tick = () => {
      this.checklistDragScrollFrame = window.requestAnimationFrame(tick);
      // On phones the whole panel scrolls and .col-main grows to its content, so auto-scroll the
      // panel instead whenever the detail column has nothing of its own to scroll.
      const column = this.detailScroller()?.nativeElement;
      const scroller = column && column.scrollHeight > column.clientHeight ? column : this.panel()?.nativeElement;
      if (this.checklistDragPointerY === null || !scroller) return;
      const rect = scroller.getBoundingClientRect();
      const step = checklistDragScrollStep(this.checklistDragPointerY, rect.top, rect.bottom);
      if (step !== 0) scroller.scrollTop += step;
    };
    this.checklistDragScrollFrame = window.requestAnimationFrame(tick);
  }

  onChecklistDragEnded() {
    document.body.classList.remove("is-checklist-dragging", "is-checklist-item-dragging");
    this.checklistDragPointerY = null;
    if (this.checklistDragScrollFrame === null) return;
    window.cancelAnimationFrame(this.checklistDragScrollFrame);
    this.checklistDragScrollFrame = null;
  }

  toggleLayoutMode() {
    this.layout.toggle();
  }

  goToBoard() {
    // On a board this is only a query-param change, so Angular keeps the route alive and the card
    // detail must guard it directly.
    if (this.router.url.split("?", 1)[0].startsWith("/b/") && !this.unsavedWork.confirmNavigation()) return;
    void this.router.navigate(["/b", this.boardId()]);
  }

  async copyCardLink() {
    const card = this.card();
    const url = new URL(cardPath(card.organisationKey, card.key), window.location.origin).toString();
    await navigator.clipboard?.writeText(url).catch(() => undefined);
  }

  async copyCardKey() {
    await navigator.clipboard?.writeText(this.card().key).catch(() => undefined);
  }

  async copyBranchName() {
    const card = this.card();
    await navigator.clipboard?.writeText(cardBranchName(card.key, card.title)).catch(() => undefined);
  }

  async copyAgentPrompt() {
    const card = this.card();
    // The drawer already holds the description and checklists, so this copies synchronously.
    const prompt = buildCardAgentPrompt({
      key: card.key,
      url: new URL(cardPath(card.organisationKey, card.key), window.location.origin).toString(),
      title: card.title,
      // The published description, not an unsaved draft: the summary card lacks one until detail loads.
      description: this.state.detailForCard(card.id)?.card.description ?? ("description" in card ? card.description : null),
      checklists: this.checklists(),
    });
    try {
      await copyToClipboard(prompt);
      this.toasts.success($localize`:Toast after copying a coding-agent prompt for a card:Prompt copied.`, "robot");
    } catch {
      this.toasts.error($localize`:Toast when copying a coding-agent prompt for a card fails:Couldn't copy the prompt.`);
    }
  }

  async toggleCardWatch() {
    await this.notifications.toggleCardWatch(this.card().id);
  }

  toggleReminderPopover(event: MouseEvent) {
    event.stopPropagation();
    this.reminderPopoverOpen.update((open) => !open);
  }

  toggleCardWatcherPopover(event: MouseEvent) {
    event.stopPropagation();
    this.watcherPopoverOpen.update((open) => !open);
  }

  toggleDescriptionExpanded(e: Event) {
    e.stopPropagation();
    this.descriptionExpanded.update((v) => !v);
  }

  onDescriptionViewerClick() {
    if (this.descriptionOverflows() && !this.descriptionExpanded()) {
      this.descriptionExpanded.set(true);
      return;
    }

    if (!this.canEdit()) return;
    this.startEditDescription();
  }

  readonly card = input.required<WireCard | WireCardSummary>();
  readonly boardId = input.required<string>();
  readonly customFields = input<AnyCustomField[]>([]);
  readonly customFieldValues = input<CardCustomFieldValue[]>([]);
  readonly cardLabels = input<(CardLabel | WireCardLabel)[]>([]);
  readonly cardLabelIds = input<string[]>([]);
  readonly members = input<WireBoardMemberUser[]>([]);
  readonly assigneeIds = input<string[]>([]);
  readonly attachments = input<CardAttachmentRow[]>([]);
  /**
   * Attachments whose delete is deferred behind an undo toast. They vanish from every surface
   * (list, lightbox, cover) at once while the DELETE waits for the toast to expire; Undo just
   * clears the id. Keyed locally because the store's rows are owned by the realtime feed.
   */
  readonly pendingDeletedAttachmentIds = signal<ReadonlySet<string>>(new Set());
  readonly visibleAttachments = computed(() => {
    const hidden = this.pendingDeletedAttachmentIds();
    return hidden.size === 0 ? this.attachments() : this.attachments().filter((a) => !hidden.has(a.id));
  });
  readonly lightboxAttachmentId = input<string | null | undefined>();
  readonly checklists = input<WireCardChecklist[]>([]);
  readonly appliedChecklistTemplateIds = input<string[]>([]);
  readonly linkedNotes = input<LinkedInternalSummary[]>([]);
  // Relations live on the card detail in BoardState (both hosts provide one) and are re-read on
  // card:links:changed, so they need no input of their own.
  readonly relations = computed(() => this.state.detailForCard(this.card().id)?.relations ?? []);
  readonly hiddenBlockerCount = computed(() => this.state.detailForCard(this.card().id)?.hiddenBlockerCount ?? 0);
  /**
   * The dependency summary for the status row above the description, beside the time in progress:
   * whether the card can be started, and what else hangs off it, is read before anything else. The
   * Dependencies section further down lists the cards; each chip jumps there. Done work (completed or
   * archived) is not waiting on anything, matching the board tile's Blocked chip, so its blocker
   * status is left out rather than shown as blocked.
   */
  readonly dependencyChips = computed(() => {
    const card = this.card();
    const relations = this.relations();
    const chips: { kind: "blocked" | "clear" | "blocking" | "blocks" | "related"; icon: string; label: string; tooltip: string }[] = [];
    const status = blockerStatus(relations, this.hiddenBlockerCount());
    if (status && !(status.blocked && (card.completedAt || card.archivedAt))) {
      const hidden = this.hiddenBlockerCount();
      chips.push({
        kind: status.blocked ? "blocked" : "clear",
        icon: status.blocked ? "ti-lock" : "ti-lock-open",
        label: status.title,
        tooltip: hidden ? `${status.title} · ${hiddenBlockersLabel(hidden)}` : status.title,
      });
    }
    // Amber while this card is open and others wait on it: finishing it unblocks work, so it is a
    // nudge (the due-soon hue), not a fault (red stays for a card that is itself blocked). Once this
    // card is done it holds nothing up, so the fact goes neutral like Related.
    const blocks = relations.filter((relation) => relation.direction === "blocks").length;
    if (blocks) {
      const label = icu($localize`:Card detail status chip - this card blocks other cards:{count, plural, one {Blocks 1 card} other {Blocks # cards}}`, { count: blocks });
      chips.push({ kind: card.completedAt || card.archivedAt ? "blocks" : "blocking", icon: "ti-hand-stop", label, tooltip: label });
    }
    const related = relations.filter((relation) => relation.direction === "relates_to").length;
    if (related) {
      const label = icu($localize`:Card detail status chip - cards related to this one without an order:{count, plural, one {Related to 1 card} other {Related to # cards}}`, { count: related });
      chips.push({ kind: "related", icon: "ti-arrows-left-right", label, tooltip: label });
    }
    return chips;
  });

  scrollToDependencies() {
    this.detailScroller()?.nativeElement.querySelector("k-card-relations")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // Runs live on BoardState (the tile chip reads them too); detail projects only the card's live
  // slice. Finished, failed, cancelled, and stalled runs are history, and history belongs in the
  // activity feed (the agentRun:ended row), not in a second list above the fields.
  readonly liveAgentRuns = computed(() => this.state.liveAgentRunsForCard(this.card().id));
  agentRunStatusLabel(run: WireAgentRun): string {
    switch (run.status) {
      case "running": return $localize`:AI agent run status:Working`;
      case "blocked": return $localize`:AI agent run status - the agent needs input from a person:Waiting on you`;
      case "succeeded": return $localize`:AI agent run status:Finished`;
      case "failed": return $localize`:AI agent run status:Failed`;
      case "cancelled": return $localize`:AI agent run status:Cancelled`;
      case "stalled": return $localize`:AI agent run status - the agent stopped reporting progress:Stalled (no heartbeat)`;
    }
  }
  agentRunStartedLabel(run: WireAgentRun): string {
    return $localize`:Tooltip on an AI agent run's last-update time - when the run started:Started ${formatDateTime(run.startedAt)}:time:`;
  }
  agentRunStatusIcon(run: WireAgentRun): string {
    switch (run.status) {
      case "running": return "loader-2";
      case "blocked": return "hand-stop";
      case "succeeded": return "circle-check";
      case "failed": return "alert-circle";
      case "cancelled": return "circle-x";
      case "stalled": return "plug-connected-x";
    }
  }
  readonly close = output<void>();
  readonly checklistCreated = output<WireCardChecklist>();
  readonly closing = signal(false);
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  requestClose() {
    if (!this.unsavedWork.confirmNavigation()) return;
    void this.persistence.flush();
    this.closing.set(true);
    if (this.closeTimer !== null) clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.close.emit();
    }, 110);
  }

  readonly acceptAttr = [
    ...Object.keys(ALLOWED_ATTACHMENT_MIME),
    ...ALLOWED_ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`),
  ].join(",");
  readonly uploads = inject(AttachmentUploadQueue);
  // Derived so the existing drag/paste guards and dropzone label keep working unchanged.
  readonly uploadingAttachment = computed(() => this.uploads.busy());
  readonly attachmentDragActive = fileDragActiveSignal();
  // Keep every format the shared lightbox can render in attachment order so navigation can cross
  // images, playback media, and documents without exposing download-only files in the sequence.
  readonly lightboxAttachments = computed(() => toLightboxAttachments(this.visibleAttachments()));
  readonly lightboxItems = computed<ImageLightboxItem[]>(() => this.lightboxAttachments()
    .map(({ id: _id, ...item }) => item));
  // Attachment presentation is stable until the attachment collection changes. Precomputing it
  // avoids repeating MIME, signed-URL, size, and date formatting work on unrelated signal updates.
  readonly attachmentDisplayById = computed(() => new Map(this.visibleAttachments().map((attachment) => [
    attachment.id,
    {
      isImage: this.isImageMime(attachment.mimeType),
      isSvg: attachment.mimeType === "image/svg+xml",
      isVideo: this.isVideoMime(attachment.mimeType),
      isAudio: this.isAudioMime(attachment.mimeType),
      isPdf: attachmentPreviewType(attachment.mimeType, attachment.fileName) === "pdf",
      isMarkdown: attachmentPreviewType(attachment.mimeType, attachment.fileName) === "markdown",
      isText: attachmentPreviewType(attachment.mimeType, attachment.fileName) === "text",
      isHtml: attachmentPreviewType(attachment.mimeType, attachment.fileName) === "html",
      thumbnailUrl: this.attachmentThumbUrl(attachment),
      iconClass: attachmentIconClass(attachment.mimeType, attachment.fileName),
      // Split back into its parts (every locale keeps the " • " separator) so each renders unbroken
      // and a wrapping phone line breaks between parts, carrying the bullet onto the next line. A
      // translation without the separator stays one part, which is the old single-run behaviour.
      subtitleParts: $localize`:Attachment details line - uploader, upload time and file size:${attachment.uploadedByName}:person: • ${this.formatFeedTime(attachment.createdAt)}:time: • ${this.formatBytes(attachment.byteSize)}:size:`.split(" • "),
    },
  ])));

  linkedItemHref(item: LinkedInternalSummary): string {
    // The canonical key URL, so copy-link and open-in-new-tab land on the same card.
    if (item.kind === "card") return cardPath(item.organisationKey, item.key);
    const tree = item.boardId
      ? this.router.createUrlTree(["/b", item.boardId], { queryParams: { view: "notes", noteId: item.id } })
      : this.router.createUrlTree(["/w", item.workspaceId, "notes"], { queryParams: { noteId: item.id } });
    return this.router.serializeUrl(tree);
  }

  /**
   * Plain clicks route inside the app (the drawer swaps to the linked card, and unsaved-work guards
   * run); modified and middle clicks fall through to the href so new-tab behaviour is native.
   */
  openLinkedItem(event: MouseEvent, item: LinkedInternalSummary) {
    if (!isPlainPrimaryClick(event)) return;
    event.preventDefault();
    if (item.kind === "card") {
      // Same board keeps the current view (?view=table etc.); another board starts at its default.
      const sameBoard = item.boardId === this.boardId();
      void this.router.navigate(["/b", item.boardId, "c", item.id], {
        ...(sameBoard && { queryParams: { cardId: null, lightboxAttachmentId: null }, queryParamsHandling: "merge" as const }),
        browserUrl: cardPath(item.organisationKey, item.key),
      });
      return;
    }
    void this.router.navigateByUrl(this.linkedItemHref(item));
  }

  openRelatedCard(card: CardRelationCard) {
    const sameBoard = card.boardId === this.boardId();
    void this.router.navigate(["/b", card.boardId, "c", card.id], {
      ...(sameBoard && { queryParams: { cardId: null, lightboxAttachmentId: null }, queryParamsHandling: "merge" as const }),
      browserUrl: cardPath(card.organisationKey, card.key),
    });
  }

  linkedItemIcon(item: LinkedInternalSummary): string {
    return item.kind === "card" ? (item.icon || "cardboards") : (item.icon || "file-text");
  }

  // Only linked notes carry a palette color to tint their icon.
  linkedItemColor(item: LinkedInternalSummary): string | null {
    return item.kind === "note" ? item.color : null;
  }

  linkedItemMeta(item: LinkedInternalSummary): string {
    if (item.kind === "card") return `${item.boardName} - ${item.listName}`;
    return item.boardName || (item.scope === "personal" ? $localize`:Linked item hint:Private note` : $localize`:Linked item hint:Team note`);
  }

  readonly coverUrl = computed((): string | null => {
    const card = this.card();
    const coverId = card.coverAttachmentId;
    // The summary still holds the old URL while deletion waits for Undo. Do not resurrect it
    // through the fallback after hiding the attachment locally.
    if (coverId && this.pendingDeletedAttachmentIds().has(coverId)) return null;
    const summaryCoverUrl = "coverUrl" in card ? card.coverUrl : null;
    const resolved = coverId ? (this.visibleAttachments().find((a) => a.id === coverId)?.url ?? summaryCoverUrl) : summaryCoverUrl;
    // Suppress a cover whose signed token has already expired (e.g. from a
    // restored offline snapshot) so it does not render as a broken 404 before
    // the live card detail fetch supplies a freshly-signed URL. See
    // coverUrlForCard in list.component.ts for the board-view equivalent.
    return visibleSignedMediaUrl(resolved);
  });

  openCoverLightbox(event?: Event) {
    const url = this.coverUrl();
    if (!url) return;

    const coverId = this.card().coverAttachmentId;
    if (coverId) {
      const opened = this.openAttachmentImage(coverId, event);
      if (opened) return;
    }

    this.imageLightbox.open({ src: url }, event);
  }

  openAttachmentImage(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentPreview(attachmentId, "image", event);
  }

  openAttachmentVideo(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentPreview(attachmentId, "video", event);
  }

  openAttachmentAudio(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentPreview(attachmentId, "audio", event);
  }

  openAttachmentPdf(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentPreview(attachmentId, "pdf", event);
  }

  openAttachmentMarkdown(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentPreview(attachmentId, "markdown", event);
  }

  openAttachmentText(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentPreview(attachmentId, "text", event);
  }

  openAttachmentHtml(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentPreview(attachmentId, "html", event);
  }

  private openAttachmentPreview(attachmentId: string, mediaType: AttachmentPreviewType, event?: Event): boolean {
    return openAttachmentPreview(this.imageLightbox, this.lightboxAttachments(), attachmentId, mediaType, event);
  }

  openInlineAttachment(attachment: {
    src: string;
    fileName: string;
    mediaType: AttachmentPreviewType;
    mimeType: string;
  }, event?: Event) {
    this.imageLightbox.open(attachment, event);
  }

  // Every card-detail surface uses the same preview set and mixed-media navigation behavior.
  openAttachmentMedia(attachmentId: string, event?: Event): boolean {
    return this.openAttachmentImage(attachmentId, event)
      || this.openAttachmentVideo(attachmentId, event)
      || this.openAttachmentAudio(attachmentId, event)
      || this.openAttachmentPdf(attachmentId, event)
      || this.openAttachmentMarkdown(attachmentId, event)
      || this.openAttachmentText(attachmentId, event)
      || this.openAttachmentHtml(attachmentId, event);
  }

  readonly currentUserId = computed(() => this.auth.user()?.id);
  readonly memberPickerOpen = signal(false);
  readonly checklistItemAssigneePickerId = signal<string | null>(null);
  readonly checklistItemDueDatePickerId = signal<string | null>(null);
  readonly checklistItemActionsMenuId = signal<string | null>(null);
  readonly checklistItemActionsMenuPlacement = { align: "end", width: 180, gap: 4 } as const;
  readonly bulkChecklistAssigneePickerId = signal<string | null>(null);
  readonly bulkChecklistDueDatePickerId = signal<string | null>(null);
  readonly labelPickerOpen = signal(false);
  readonly dueDatePickerOpen = signal(false);
  readonly startDatePickerOpen = signal(false);
  // Id of the custom field whose select/user/date picker is currently open (one at a time).
  readonly cfPickerFieldId = signal<string | null>(null);
  readonly moveToListOpen = signal(false);
  readonly moveToListAnchor = signal<HTMLElement | null>(null);
  readonly moveToListPlacement = { width: 220, maxHeight: 320, minHeight: 150 } as const;
  readonly actionsMenuOpen = signal(false);
  readonly actionsMenuPlacement = { align: "end", width: 220, maxHeight: 320, minHeight: 130, gap: 4 } as const;
  readonly copyToBoardOpen = signal(false);
  readonly moveToBoardOpen = signal(false);
  readonly canMoveToBoard = computed(() => this.state.workspaceKind() !== "board");
  readonly duplicating = signal(false);
  readonly savingCompletion = signal(false);
  readonly workspaceId = computed(() => this.workspaces.workspaceIdForBoard(this.boardId()));
  // Labels the card's source board so users on cross-board views know where it lives;
  // resolves for any registered board, not just the route-scoped one in BoardState.
  readonly boardSummary = computed(() => this.workspaces.boardSummaryFor(this.boardId()));

  readonly currentList = computed(() => this.state.lists().find((l) => l.id === this.card().listId));
  /**
   * The card's tracked time in progress, shown above the description. Same reading as the tile, but
   * in the two-unit form: the detail has room to say "3d 4h" where the tile can only say "3d".
   */
  readonly timeInProgress = computed<(TimeInProgressChip & { detail: string }) | null>(() => {
    const card = this.card();
    // A corrected total can arrive between minute ticks; render it using the current instant.
    const now = Math.max(this.clock.now(), Date.now());
    // The alert setting is only read for a card that has time to show.
    if (!this.state.inProgressEnabled() || !hasTimeInProgress(card)) return null;
    const chip = timeInProgressChip(card, now, this.state.inProgressAlertDays(), this.state.workspaceTimeZone())!;
    return { ...chip, detail: formatTrackedDuration(chip.ms) };
  });
  readonly otherLists = computed(() => this.state.visibleLists().filter((l) => l.id !== this.card().listId));

  // Correcting tracked time is an audited workspace-admin action (see PUT /cards/:id/in-progress-time).
  readonly canCorrectTimeInProgress = computed(() => this.canEdit() && this.state.viewerIsWorkspaceAdmin() && this.state.inProgressEnabled());
  readonly editingTimeInProgress = signal(false);
  readonly savingTimeInProgress = signal(false);
  readonly timeInProgressError = signal(false);
  readonly timeDraftHours = signal(0);
  readonly timeDraftMinutes = signal(0);

  startEditTimeInProgress(ms: number) {
    const minutes = Math.floor(ms / 60_000);
    this.timeDraftHours.set(Math.floor(minutes / 60));
    this.timeDraftMinutes.set(minutes % 60);
    this.timeInProgressError.set(false);
    this.editingTimeInProgress.set(true);
  }

  async saveTimeInProgress() {
    if (!this.canCorrectTimeInProgress() || this.savingTimeInProgress()) return;
    const hours = Math.max(0, Math.min(100_000, Math.trunc(this.timeDraftHours() || 0)));
    const minutes = Math.max(0, Math.min(59, Math.trunc(this.timeDraftMinutes() || 0)));
    this.savingTimeInProgress.set(true);
    this.timeInProgressError.set(false);
    try {
      const card = await this.api.put<WireCard>(`/cards/${this.card().id}/in-progress-time`, { seconds: hours * 3600 + minutes * 60 });
      this.state.updateCard(card);
      this.editingTimeInProgress.set(false);
    } catch {
      this.timeInProgressError.set(true);
    } finally {
      this.savingTimeInProgress.set(false);
    }
  }

  /** The list popover anchors to its trigger; from the keyboard, find that trigger in the panel. */
  openMoveToListFromKeyboard() {
    if (this.moveToListOpen()) {
      this.moveToListOpen.set(false);
      return;
    }
    const trigger = this.panel()?.nativeElement.querySelector<HTMLElement>(".move-list-btn");
    if (!trigger) return;
    this.moveToListAnchor.set(trigger);
    this.moveToListOpen.set(true);
  }

  toggleMoveToList(e: MouseEvent) {
    const next = !this.moveToListOpen();
    if (next && e.currentTarget instanceof HTMLElement) this.moveToListAnchor.set(e.currentTarget);
    this.moveToListOpen.set(next);
  }

  async moveToList(listId: string) {
    if (!this.canEdit()) return;
    this.moveToListOpen.set(false);
    const card = this.card();
    const position = this.state.positionForCardDrop(card.id, listId, null, undefined);
    try {
      await this.state.sendCardMove(card.id, listId, position, () =>
        this.api.post<{ id: string; listId: string; position: string } & ReportedInProgressClock>(`/cards/${card.id}/move`, { listId, beforeCardId: null }));
    } catch (error) {
      // sendCardMove has already put the card back; say why instead of leaving a silent snap-back.
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when moving a card to another list fails:Couldn't move the card. Try again.`));
    }
  }

  toggleActionsMenu() {
    this.actionsMenuOpen.update((value) => !value);
  }

  toggleCopyToBoard(e: MouseEvent) {
    e.stopPropagation();
    this.copyToBoardOpen.update((v) => !v);
  }

  toggleMoveToBoard(e: MouseEvent) {
    if (!this.canMoveToBoard()) return;
    e.stopPropagation();
    this.moveToBoardOpen.update((v) => !v);
  }

  async duplicateCard() {
    if (!this.canEdit() || this.duplicating()) return;
    this.duplicating.set(true);
    try {
      await this.api.post(`/cards/${this.card().id}/duplicate`, {});
      this.toasts.success($localize`Card duplicated.`, "copy");
      this.actionsMenuOpen.set(false);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when duplicating a card fails:Couldn't duplicate the card. Try again.`));
    } finally {
      this.duplicating.set(false);
    }
  }

  // The card this user just completed from the header, so its tick draws in. Keyed by card so a
  // reused detail panel opening another, already complete card stays still.
  readonly completionTickedCardId = signal<string | null>(null);

  async toggleCompletion() {
    if (!this.canEdit() || this.savingCompletion()) return;
    this.savingCompletion.set(true);
    try {
      if (!await this.completionWarning.allow(!this.card().completedAt, { cardIds: [this.card().id] })) return;
      const cardId = this.card().id;
      const completed = !this.card().completedAt;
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

  async copyToBoard(target: BoardPickerPick) {
    if (!this.canEdit()) return;
    this.copyToBoardOpen.set(false);
    this.actionsMenuOpen.set(false);
    try {
      await this.api.post(`/cards/${this.card().id}/duplicate`, { boardId: target.boardId, listId: target.listId });
      this.toasts.success($localize`Card copied to the selected board.`, "copy-plus");
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when copying a card to another board fails:Couldn't copy the card to that board. Try again.`));
    }
  }

  async moveToBoard(target: BoardPickerPick) {
    if (!this.canEdit() || !this.canMoveToBoard()) return;
    this.moveToBoardOpen.set(false);
    this.actionsMenuOpen.set(false);
    try {
      await this.api.post(`/cards/${this.card().id}/move-to-board`, { boardId: target.boardId });
    } catch (error) {
      // The card stays where it was, so keep the drawer open on it.
      this.toasts.error(apiErrorMessage(error, $localize`:Toast when moving a card to another board fails:Couldn't move the card to that board. Try again.`));
      return;
    }
    this.toasts.success($localize`Card moved to the selected board.`, "arrow-right");
    this.close.emit();
  }

  readonly draftTitle = signal("");
  readonly editingTitle = signal(false);
  readonly draftDescription = signal("");
  readonly editingDescription = signal(false);
  readonly editorInitialValue = signal("");
  readonly recoveredDescriptionDraft = signal(false);
  readonly archiving = signal(false);
  readonly activeTab = signal<'detail' | 'comments'>('detail');
  readonly tabOptions: SegmentedOption<'detail' | 'comments'>[] = [
    { id: 'detail', icon: 'file-text', label: $localize`:Tab in card detail on small screens - fields, checklists and attachments:Detail` },
    { id: 'comments', icon: 'message-circle', label: $localize`:Tab in card detail on small screens - comments and history:Activity` },
  ];
  readonly wideLayout = signal(false);
  readonly shouldRenderActivity = computed(() => this.wideLayout() || this.activeTab() === "comments");
  readonly addingChecklist = signal(false);
  readonly newChecklistParentItemId = signal<string | null>(null);
  readonly newChecklistTitle = signal("");
  readonly checklistTemplates = this.state.checklistTemplates;
  readonly checklistTemplatePickerOpen = signal(false);
  readonly checklistTemplateQuery = signal("");
  readonly applyingChecklistTemplates = signal(false);
  private readonly locallyAppliedChecklistTemplateIds = signal<Set<string>>(new Set());
  readonly editingChecklistId = signal<string | null>(null);
  readonly draftChecklistTitle = signal("");
  readonly openChecklistItemId = signal<string | null>(null);
  readonly openChecklistItem = computed(() => {
    const itemId = this.openChecklistItemId();
    if (!itemId) return null;
    for (const checklist of this.checklists()) {
      const item = checklist.items.find((candidate) => candidate.id === itemId);
      if (item) return item;
    }
    return null;
  });
  readonly openChecklistItemChecklistId = computed(() => {
    const itemId = this.openChecklistItemId();
    if (!itemId) return null;
    return this.checklists().find((checklist) => checklist.items.some((item) => item.id === itemId))?.id ?? null;
  });
  readonly topLevelChecklists = computed(() => this.checklists().filter((checklist) => checklist.parentItemId === null));
  readonly openItemSubChecklists = computed(() => {
    const itemId = this.openChecklistItemId();
    return itemId ? this.checklists().filter((checklist) => checklist.parentItemId === itemId) : [];
  });
  // Sub-checklists grouped under their parent item, so rows can show them inline without each row
  // rescanning every checklist on the card.
  readonly subChecklistsByItemId = computed(() => {
    const byItem = new Map<string, WireCardChecklist[]>();
    for (const checklist of this.checklists()) {
      if (!checklist.parentItemId) continue;
      const list = byItem.get(checklist.parentItemId);
      if (list) list.push(checklist);
      else byItem.set(checklist.parentItemId, [checklist]);
    }
    return byItem;
  });
  readonly subChecklistProgressByItemId = computed(() => {
    const progress = new Map<string, { done: number; total: number }>();
    for (const checklist of this.checklists()) {
      if (!checklist.parentItemId) continue;
      const current = progress.get(checklist.parentItemId) ?? { done: 0, total: 0 };
      current.done += checklist.items.reduce((count, item) => count + (item.completedAt ? 1 : 0), 0);
      current.total += checklist.items.length;
      progress.set(checklist.parentItemId, current);
    }
    return progress;
  });
  readonly editingChecklistItemDescription = signal(false);
  readonly checklistItemDescriptionInitialValue = signal("");
  readonly recoveredChecklistItemDescriptionDraft = signal(false);
  readonly checklistItemDescriptionDisplayValue = computed(() => {
    const item = this.openChecklistItem();
    if (!item) return "";
    return this.recoveredChecklistItemDescriptionDraft()
      ? this.checklistItemDescriptionInitialValue()
      : item.description ?? "";
  });
  readonly addingItemChecklistId = signal<string | null>(null);
  readonly newItemText = signal("");
  readonly editingItemId = signal<string | null>(null);
  readonly draftItemText = signal("");
  readonly hideCompletedChecklistItems = signal(this.initialHideCompletedChecklistItems());
  readonly collapsedChecklistIds = signal<Set<string>>(new Set());
  // Items whose sub-checklists are shown inline on the card. A per-visit view choice: it resets with
  // the card and isn't persisted, unlike checklist collapse.
  readonly expandedChecklistItemIds = signal<Set<string>>(new Set());
  readonly appliedChecklistTemplateIdSet = computed(() => {
    const ids = new Set(this.appliedChecklistTemplateIds());
    for (const id of this.locallyAppliedChecklistTemplateIds()) ids.add(id);
    return ids;
  });
  readonly filteredChecklistTemplates = computed(() => {
    const query = this.checklistTemplateQuery().trim().toLowerCase();
    const templates = this.checklistTemplates();
    if (!query) return templates;
    return templates.filter((template) => template.title.toLowerCase().includes(query));
  });
  readonly availableChecklistTemplates = computed(() =>
    this.checklistTemplates().filter((template) => !this.appliedChecklistTemplateIdSet().has(template.id)),
  );
  readonly visibleChecklistItemsByChecklistId = computed(() => {
    const hideCompleted = this.hideCompletedChecklistItems();
    return new Map(this.checklists().map((checklist) => [
      checklist.id,
      hideCompleted ? checklist.items.filter((item) => !item.completedAt) : checklist.items,
    ]));
  });
  // Precompute per-checklist progress once per checklists() change instead of re-filtering the
  // items array on every change detection pass (the template reads done/complete/text/fill for
  // each checklist multiple times).
  // overdue feeds the header's "N overdue" chip. hasDueDates / hasAssignees reserve the date and
  // assignee columns on every row of that checklist, so chips and avatars line up like a table
  // instead of each row sizing its own metadata.
  readonly checklistProgressById = computed(() => {
    const map = new Map<string, {
      done: number;
      total: number;
      complete: boolean;
      text: string;
      fillPct: number;
      overdue: number;
      hasDueDates: boolean;
      hasAssignees: boolean;
    }>();
    for (const checklist of this.checklists()) {
      const total = checklist.items.length;
      let done = 0;
      let overdue = 0;
      let hasDueDates = false;
      let hasAssignees = false;
      for (const item of checklist.items) {
        if (item.completedAt) done++;
        else if (isOverdue(item.dueDateLocalDate, item.dueDateSlot, item.dueDateTimezone)) overdue++;
        if (item.dueDateLocalDate) hasDueDates = true;
        if (item.assigneeId) hasAssignees = true;
      }
      map.set(checklist.id, {
        done,
        total,
        complete: total > 0 && done === total,
        text: `${done}/${total}`,
        fillPct: total > 0 ? (done / total) * 100 : 0,
        overdue,
        hasDueDates,
        hasAssignees,
      });
    }
    return map;
  });
  // Indexed lookups keep custom-field and checklist rendering linear. These sections can contain
  // many rows, and their previous template helpers repeatedly scanned the same input arrays.
  readonly membersById = computed(() => new Map(this.members().map((member) => [member.userId, member])));
  readonly customFieldValuesByFieldId = computed(() => {
    const cardId = this.card().id;
    return new Map(this.customFieldValues()
      .filter((value) => value.cardId === cardId)
      .map((value) => [value.fieldId, value]));
  });
  readonly selectedOptionsByFieldId = computed(() => {
    return new Map(this.customFields().map((field) => {
      const optionsById = new Map(("options" in field ? field.options : []).map((option) => [option.id, option]));
      const options = this.optionIdsFor(field.id).flatMap((id) => {
        const option = optionsById.get(id);
        return option ? [option] : [];
      });
      return [field.id, options] as const;
    }));
  });
  readonly selectedUsersByFieldId = computed(() => {
    const members = this.members();
    return new Map(this.customFields().map((field) => {
      const selectedIds = new Set(this.userIdsFor(field.id));
      return [field.id, members.filter((member) => selectedIds.has(member.userId))] as const;
    }));
  });
  readonly checklistItemPresentationById = computed(() => {
    const presentation = new Map<string, {
      hasDueDate: boolean;
      dueDateText: string;
      dueDateInputValue: string;
      dueDateSlot: DueDateSlotSelection;
      overdue: boolean;
      assignee: WireBoardMemberUser | null;
    }>();
    const members = this.membersById();
    for (const checklist of this.checklists()) {
      for (const item of checklist.items) {
        presentation.set(item.id, {
          hasDueDate: Boolean(item.dueDateLocalDate),
          dueDateText: formatDueDate(item.dueDateLocalDate, item.dueDateSlot, item.dueDateTimezone),
          dueDateInputValue: dueDateInputValue(item.dueDateLocalDate),
          dueDateSlot: dueDateSlotFor(item.dueDateSlot),
          overdue: !item.completedAt && isOverdue(item.dueDateLocalDate, item.dueDateSlot, item.dueDateTimezone),
          assignee: item.assigneeId ? members.get(item.assigneeId) ?? null : null,
        });
      }
    }
    return presentation;
  });

  readonly cardId = computed(() => this.card().id);
  readonly coverAttachmentId = computed(() => this.card().coverAttachmentId);
  readonly dueDateLocalDate = computed(() => this.card().dueDateLocalDate);
  private readonly previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  private openedInitialLightboxFor: string | null = null;
  private detailLoadSeq = 0;
  private mirrorLoadSeq = 0;
  private linkedItemsLoadSeq = 0;
  private relationsLoadSeq = 0;
  // Passed to the description viewer so its link chips re-resolve on card:links:changed.
  readonly linkRevision = signal(0);
  readonly mirrorStatus = signal<CardMirrorStatus | null>(null);

  // Detail load lifecycle. The detail-dependent body (attachments, checklists, linked items,
  // custom-field values) all come from /cards/:id/detail, so they render together behind one gate
  // instead of popping in piece-by-piece. detailLoading is only meaningful before we have detail;
  // a background refresh of an already-hydrated card must never blank the body.
  readonly detailLoading = signal(false);
  readonly detailError = signal(false);
  readonly hasDetail = computed(() => Boolean(this.state.detailForCard(this.cardId())));
  // Render the body once we already have detail or the initial fetch has settled (success or error).
  readonly detailReady = computed(() => this.hasDetail() || !this.detailLoading());

  readonly viewModel: ReturnType<typeof createCardDetailViewModel>;

  constructor() {
    this.viewModel = createCardDetailViewModel(this);
    let lastDetail: WireCardDetail | null = null;
    effect((onCleanup) => {
      const cardId = this.cardId();
      onCleanup(() => { void this.persistence.closeCard(cardId); });
    });
    effect(() => {
      const detail = this.state.detailSnapshotForCard(this.cardId());
      if (detail && detail !== lastDetail) this.persistence.schedule(detail.card.id, { detail });
      lastDetail = detail;
    });
    // Card shortcuts, alive only while a card is open, so they sit above the board's bindings and
    // the sheet shows them only then. Every action here is one the panel already exposes as a
    // button; the shortcut just skips the pointer travel.
    const editable = () => this.canEdit();
    this.shortcuts.registerAll($localize`:Keyboard shortcut group heading:Card`, [
      { keys: "e", label: $localize`:Keyboard shortcut description:Edit title`, when: editable, run: () => this.editTitle() },
      { keys: "a", label: $localize`:Keyboard shortcut description:Assign members`, when: editable, run: () => this.memberPickerOpen.update((v) => !v) },
      { keys: "l", label: $localize`:Keyboard shortcut description:Edit labels`, when: editable, run: () => this.labelPickerOpen.update((v) => !v) },
      { keys: "d", label: $localize`:Keyboard shortcut description:Set due date`, when: editable, run: () => this.dueDatePickerOpen.update((v) => !v) },
      // "s" is taken by watch, so the planned start sits on the shifted due-date key.
      { keys: "shift+d", label: $localize`:Keyboard shortcut description:Set start date`, when: () => editable() && this.timelineEnabled(), run: () => this.startDatePickerOpen.update((v) => !v) },
      { keys: "m", label: $localize`:Keyboard shortcut description:Move to list`, when: editable, run: () => this.openMoveToListFromKeyboard() },
      { keys: "mod+enter", label: $localize`:Keyboard shortcut description:Mark complete or incomplete`, when: editable, run: () => void this.toggleCompletion() },
      { keys: "s", label: $localize`:Keyboard shortcut description:Watch or unwatch card`, run: () => void this.toggleCardWatch() },
      { keys: "mod+shift+c", label: $localize`:Keyboard shortcut description:Copy card link`, run: () => void this.copyCardLink() },
    ].map((binding) => ({ ...binding, dialog: () => this.panel()?.nativeElement })), this.destroyRef);
    effect((onCleanup) => {
      this.unsavedWork.setDirty(this.unsavedDraftSource, this.recoveredDescriptionDraft());
      onCleanup(() => this.unsavedWork.setDirty(this.unsavedDraftSource, false));
    });
    effect((onCleanup) => {
      this.unsavedWork.setDirty(this.checklistItemUnsavedDraftSource, this.recoveredChecklistItemDescriptionDraft());
      onCleanup(() => this.unsavedWork.setDirty(this.checklistItemUnsavedDraftSource, false));
    });
    effect(() => {
      const itemId = this.openChecklistItemId();
      if (!itemId) {
        this.editingChecklistItemDescription.set(false);
        this.recoveredChecklistItemDescriptionDraft.set(false);
        return;
      }
      const item = untracked(() => this.openChecklistItem());
      if (!item) {
        this.openChecklistItemId.set(null);
        return;
      }
      const recovered = untracked(() => this.editorDrafts.load(this.currentUserId(), "checklist-item-description", itemId));
      this.checklistItemDescriptionInitialValue.set(recovered?.markdown ?? item.description ?? "");
      this.recoveredChecklistItemDescriptionDraft.set(Boolean(recovered));
      this.editingChecklistItemDescription.set(Boolean(recovered && untracked(() => this.canEdit())));
    });
    effect(() => {
      const itemId = this.openChecklistItemId();
      if (itemId && !this.openChecklistItem()) this.openChecklistItemId.set(null);
    });
    this.destroyRef.onDestroy(() => this.onChecklistDragEnded());
    // path is read lazily at send time, so configuring here (before card() resolves) is safe.
    // Apply the upload response directly as well as the realtime echo, so a missed socket event
    // never leaves a successful upload looking like it failed (its progress row is already gone).
    this.uploads.configure({
      path: () => `/cards/${this.card().id}/attachments`,
      onUploaded: (row) => this.state.applyAttachmentCreated(row as CardAttachmentRow, "upload"),
    });

    document.addEventListener("dragover", this.handleAttachmentDragCapture, { capture: true });
    document.addEventListener("drop", this.handleAttachmentDragCapture, { capture: true });
    document.addEventListener("click", this.handleDocumentClick);
    document.addEventListener("keydown", this.handleDocumentKeydown);
    document.addEventListener("dragover", this.handleDocumentAttachmentDragOver);
    document.addEventListener("drop", this.handleDocumentAttachmentDrop);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener("dragover", this.handleAttachmentDragCapture, { capture: true });
      document.removeEventListener("drop", this.handleAttachmentDragCapture, { capture: true });
      document.removeEventListener("click", this.handleDocumentClick);
      document.removeEventListener("keydown", this.handleDocumentKeydown);
      document.removeEventListener("dragover", this.handleDocumentAttachmentDragOver);
      document.removeEventListener("drop", this.handleDocumentAttachmentDrop);
      if (this.closeTimer !== null) clearTimeout(this.closeTimer);
      if (this.previouslyFocusedElement?.isConnected) this.previouslyFocusedElement.focus();
    });

    effect((onCleanup) => {
      // Track only the card id so updates that replace the summary object reference
      // (e.g. setCardDetail → updateCard) don't retrigger this fetch effect.
      const cardId = this.cardId();
      void this.boardId();

      const initialDescription = untracked(() => {
        const existingDetail = this.state.detailForCard(cardId);
        if (existingDetail) return existingDetail.card.description ?? "";
        const card = this.card();
        return "description" in card ? card.description ?? "" : "";
      });
      this.draftDescription.set(initialDescription);
      this.uploads.reset(); // drop any in-flight/failed uploads belonging to the previously open card
      this.editingTitle.set(false);
      const recovered = untracked(() => this.editorDrafts.load(this.currentUserId(), "card-description", cardId));
      this.editorInitialValue.set(recovered?.markdown ?? initialDescription);
      // Read canEdit untracked: this effect must only re-run when the open card changes, NOT when
      // connectivity toggles. canEdit depends on displayedOnline, so tracking it here would re-run
      // this whole initializer on every offline/online blip — resetting draft/editing/expansion
      // state and re-registering socket handlers, which looked like the modal rebuilding itself.
      const canEditNow = untracked(() => this.canEdit());
      this.editingDescription.set(Boolean(recovered && canEditNow));
      this.recoveredDescriptionDraft.set(Boolean(recovered && canEditNow));
      this.descriptionExpanded.set(false);
      this.checklistTemplatePickerOpen.set(false);
      this.checklistTemplateQuery.set("");
      this.locallyAppliedChecklistTemplateIds.set(new Set());
      this.openChecklistItemId.set(null);

      const socket = this.sockets.connect();
      const handlers: Partial<ServerToClientEvents> = {
        [SERVER_EVENTS.CARD_UPDATED]: ({ card }) => {
          const expanded = expandWireCard(card);
          if (expanded.id !== cardId) return;
          this.applyPublishedDescription(expanded.description ?? "");
        },
        // Fired for both ends of a link (and for notes linking this card), so a card shows that it was
        // linked from elsewhere without being reopened.
        [SERVER_EVENTS.CARD_LINKS_CHANGED]: ({ cardId: changedCardId }) => {
          if (changedCardId !== cardId) return;
          this.scheduleLinkedItemsRefresh(cardId, true);
          this.linkRevision.update((revision) => revision + 1);
        },
        // The Dependencies section names each related card's list, board and labels, and a rename of
        // one of those is a catalogue event, not a card event: nothing tells the related cards to
        // re-read. The open card is the only place showing the stale name, so it re-reads itself,
        // and only when a shown card is affected (lists are workspace-scoped, so any relation may be).
        [SERVER_EVENTS.LIST_UPDATED]: ({ workspaceId }) => {
          if (workspaceId === this.card().workspaceId && this.relations().length) this.refreshRelations(cardId);
        },
        [SERVER_EVENTS.CARD_LABEL_UPDATED]: ({ cardLabel }) => {
          if (this.relations().some((relation) => relation.card.labels.some((label) => label.id === cardLabel.id))) this.refreshRelations(cardId);
        },
        [SERVER_EVENTS.BOARD_UPDATED]: ({ board }) => {
          if (this.relations().some((relation) => relation.card.boardId === board.id)) this.refreshRelations(cardId);
        },
        [SERVER_EVENTS.BOARD_MIRROR_CREATED]: () => this.refreshMirrorStatus(cardId),
        [SERVER_EVENTS.BOARD_MIRROR_UPDATED]: () => this.refreshMirrorStatus(cardId),
        [SERVER_EVENTS.BOARD_MIRROR_DELETED]: () => this.refreshMirrorStatus(cardId),
        [SERVER_EVENTS.CARD_MIRROR_LINKED]: ({ sourceCardId, targetCardId }) => {
          if (sourceCardId === cardId || targetCardId === cardId) this.refreshMirrorStatus(cardId);
        },
        [SERVER_EVENTS.CARD_MIRROR_UNLINKED]: ({ sourceCardId, targetCardId }) => {
          if (sourceCardId === cardId || targetCardId === cardId) this.refreshMirrorStatus(cardId);
        },
      };

      onCleanup(registerSocketHandlers(socket, handlers));
    });

    effect((onCleanup) => {
      const cardId = this.cardId();
      const boardId = this.boardId();
      onCleanup(() => { this.detailLoadSeq++; this.detailRequest.cancel(); this.cancelDetailRead?.(); this.detailRefresh = undefined; });
      if (this.sockets.displayedOnline()) {
        // The loader synchronously inspects detail state before its first await. Keep that read out
        // of this card/connectivity-scoped effect or hydration itself retriggers a duplicate request.
        untracked(() => {
          this.refreshAgentRuns(cardId);
          void this.refreshDetailFromNetwork(cardId, boardId);
        });
      } else {
        untracked(() => void this.loadCachedDetail(cardId));
      }
    });

    effect(() => {
      const cardId = this.cardId();
      void this.sockets.displayedOnline();
      // Clear synchronously on every card transition, including offline transitions, so a cached
      // badge from the previous card can never point at an unrelated relationship.
      untracked(() => this.refreshMirrorStatus(cardId));
    });

    effect(() => {
      // Notification media clicks arrive before /detail may have hydrated attachments;
      // keep retrying via the attachments signal until the requested attachment exists.
      const attachmentId = this.lightboxAttachmentId();
      if (!attachmentId) {
        this.openedInitialLightboxFor = null;
        return;
      }
      if (this.openedInitialLightboxFor === `${this.cardId()}:${attachmentId}`) return;
      if (this.openAttachmentMedia(attachmentId)) {
        this.openedInitialLightboxFor = `${this.cardId()}:${attachmentId}`;
      }
    });

    effect(() => {
      if (this.canEdit() || !this.editingDescription()) return;
      const existingDraft = this.editorDrafts.load(this.currentUserId(), "card-description", this.card().id);
      const editorMarkdown = this.descriptionEditor()?.markdown();
      const baseMarkdown = this.draftDescription();
      const markdown = editorMarkdown?.trim() === baseMarkdown.trim()
        ? existingDraft?.markdown ?? editorMarkdown
        : editorMarkdown;
      const draft = this.editorDrafts.save({
        userId: this.currentUserId(),
        kind: "card-description",
        entityId: this.card().id,
        cardId: this.card().id,
        markdown: markdown ?? existingDraft?.markdown ?? this.editorInitialValue(),
        baseMarkdown,
      });
      this.editorInitialValue.set(draft?.markdown ?? this.editorInitialValue());
      this.recoveredDescriptionDraft.set(Boolean(draft));
      this.descriptionEditor()?.setSaving(false);
      this.exitDescriptionEdit();
    });

    effect((onCleanup) => {
      const cardId = this.cardId();
      const boardId = this.boardId();
      // Register the open card even when offline so sibling tabs can suppress
      // local unread badges immediately; the notification service gates the
      // server-side read mutation on connectivity.
      const cleanup = untracked(() => this.notifications.beginViewingCard(cardId, boardId));
      onCleanup(cleanup);
    });

    afterRenderEffect(() => {
      void this.draftDescription();
      void this.mode();

      if (this.editingDescription()) {
        this.descriptionOverflows.set(false);
        return;
      }
      if (this.descriptionExpanded()) return;
      const el = this.descViewerInner()?.nativeElement;
      if (!el) {
        this.descriptionOverflows.set(false);
        return;
      }
      this.descriptionOverflows.set(el.scrollHeight > 324);
    });

    afterRenderEffect(() => {
      // Native autofocus is unreliable for an input mounted after the dialog already has focus.
      // Track only the input's lifetime so updates while typing cannot reselect the title.
      const input = this.titleInput()?.nativeElement;
      if (input) {
        input.focus();
        input.select();
      }
    });

    afterRenderEffect(() => {
      // Focus add-item input when a checklist's add-item form opens
      if (this.addingItemChecklistId()) {
        this.addItemInput()?.nativeElement.focus();
      }
      // Focus add-checklist input when the add-checklist form opens
      if (this.addingChecklist()) {
        this.addChecklistInput()?.nativeElement.focus();
      }
      if (this.editingChecklistId()) {
        this.checklistTitleInput()?.nativeElement.focus();
      }
      if (this.editingItemId()) {
        // Renaming from the drawer leaves the row underneath in edit mode too, so both title inputs
        // exist and share draftItemText. The drawer's is the one on screen, so it takes the caret.
        const panelTitle = this.checklistItemPanelTitleInput()?.nativeElement;
        if (panelTitle) {
          if (document.activeElement !== panelTitle) panelTitle.focus();
        } else {
          this.checklistItemInput()?.nativeElement.focus();
        }
      }
    });

    effect((onCleanup) => {
      const panel = this.panel()?.nativeElement;
      if (!panel) return;

      const updateWideLayout = (width: number) => {
        this.wideLayout.set(width >= 860);
      };

      updateWideLayout(panel.getBoundingClientRect().width);

      if (typeof ResizeObserver === "undefined") return;

      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        updateWideLayout(entry.contentRect.width);
      });
      observer.observe(panel);
      onCleanup(() => observer.disconnect());
    });

    effect(() => {
      const panel = this.panel()?.nativeElement;
      if (!panel) return;

      queueMicrotask(() => {
        if (!panel.isConnected || panel.contains(document.activeElement)) return;
        panel.focus();
      });
    });

    effect(() => {
      localStorage.setItem(STORAGE_KEYS.HIDE_COMPLETED_CHECKLIST_ITEMS, this.hideCompletedChecklistItems() ? "1" : "0");
    });

    effect(() => {
      const cardId = this.cardId();
      this.collapsedChecklistIds.set(this.initialCollapsedChecklistIds(cardId));
      this.expandedChecklistItemIds.set(new Set());
    });

    effect(() => {
      const cardId = this.cardId();
      const checklists = this.checklists();
      // Card detail checklists can arrive after the shell opens. Avoid treating that
      // loading gap as "no checklists" or we would erase the user's saved collapse state.
      if (checklists.length === 0) return;
      const existingIds = new Set(checklists.map((checklist) => checklist.id));
      const collapsedIds = this.collapsedChecklistIds();
      const next = new Set([...collapsedIds].filter((id) => existingIds.has(id)));
      if (next.size !== collapsedIds.size) this.collapsedChecklistIds.set(next);
      this.persistCollapsedChecklistIds(cardId, next);
    });
  }

  private refreshMirrorStatus(cardId: string) {
    const seq = ++this.mirrorLoadSeq;
    this.mirrorStatus.set(null);
    if (!this.sockets.displayedOnline()) return;
    void this.mirrors.cardStatus(cardId).then((status) => {
      if (seq === this.mirrorLoadSeq && cardId === this.cardId()) this.mirrorStatus.set({ asSource: status.asSource ?? [], asTarget: status.asTarget ?? [] });
    }).catch(() => {
      if (seq === this.mirrorLoadSeq) this.mirrorStatus.set(null);
    });
  }

  /**
   * Live runs are loaded beside the detail rather than inside it. The board page already seeds
   * them, but Global Work hosts this component without that seed, so the card fetches its own
   * live slice. Merge (never replace) so a realtime update that raced this request keeps its
   * newer status.
   */
  private refreshAgentRuns(cardId: string) {
    if (!this.sockets.displayedOnline()) return;
    void this.api.get<{ runs: WireAgentRun[] }>(`/cards/${cardId}/agent-runs`)
      .then((payload) => { if (cardId === this.cardId()) this.state.mergeAgentRuns(payload.runs); })
      .catch(() => undefined);
  }

  private linkedRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private linkedRefreshCardId: string | null = null;
  private linkedRefreshRelations = false;

  private scheduleLinkedItemsRefresh(cardId: string, relations = false) {
    if (this.linkedRefreshCardId !== cardId) this.linkedRefreshRelations = false;
    this.linkedRefreshCardId = cardId;
    this.linkedRefreshRelations ||= relations;
    if (this.linkedRefreshTimer !== null) clearTimeout(this.linkedRefreshTimer);
    this.linkedRefreshTimer = setTimeout(() => {
      this.linkedRefreshTimer = null;
      const refreshRelations = this.linkedRefreshRelations;
      this.linkedRefreshRelations = false;
      if (this.destroyRef.destroyed || cardId !== this.cardId()) return;
      this.refreshLinkedItems(cardId);
      if (refreshRelations) this.refreshRelations(cardId);
    }, 150);
  }

  /**
   * Link invalidations carry no replacement entities. Re-read only this small slice instead of
   * downloading checklists, attachments and fields whenever a description's links change.
   */
  private refreshLinkedItems(cardId: string) {
    const seq = ++this.linkedItemsLoadSeq;
    void this.api.get<CardLinkedItemsResponse>(`/cards/${cardId}/linked-items`)
      .then(({ linkedItems }) => {
        if (seq === this.linkedItemsLoadSeq && cardId === this.cardId()) this.state.setCardLinkedItems(cardId, linkedItems);
      })
      .catch(() => undefined);
  }

  /** Same reasoning as `refreshLinkedItems`: re-read only the relations, never the whole detail. */
  refreshRelations(cardId = this.cardId()) {
    const seq = ++this.relationsLoadSeq;
    void this.api.get<CardRelationsResponse>(`/cards/${cardId}/relations`)
      .then((response) => {
        if (seq === this.relationsLoadSeq && cardId === this.cardId()) this.state.setCardRelations(cardId, response);
      })
      .catch(() => undefined);
  }

  private cancelDetailRead: (() => void) | undefined;

  private detailRefresh: { cardId: string; promise: Promise<void> } | undefined;

  private refreshDetailFromNetwork(cardId: string, _boardId: string): Promise<void> {
    if (this.detailRefresh?.cardId === cardId) return this.detailRefresh.promise;
    // Share the complete reconciliation session as well as the HTTP request. A second caller must
    // not discard the events already captured while the first caller's response was in flight.
    const promise = this.loadDetailFromNetwork(cardId);
    const refresh = { cardId, promise };
    this.detailRefresh = refresh;
    const settled = () => { if (this.detailRefresh === refresh) this.detailRefresh = undefined; };
    void promise.then(settled, settled);
    return promise;
  }

  private async loadDetailFromNetwork(cardId: string) {
    const seq = ++this.detailLoadSeq;
    this.cancelDetailRead?.();
    const read = this.state.beginCardDetailRead(cardId);
    this.cancelDetailRead = read.cancel;
    this.detailLoading.set(!this.hasDetail());
    this.detailError.set(false);
    try {
      const linksBefore = untracked(this.linkRevision);
      const detail = await this.detailRequest.get<WireCardDetail>(`/cards/${cardId}/detail`);
      if (seq !== this.detailLoadSeq) return;
      const reconciled = read.apply(detail);
      // Link and relation changes arrive as invalidations, not replayable payloads, and their
      // re-read is dropped while the card has no detail. One that landed during this read has a
      // detail to update only now, and the response may predate it.
      if (untracked(this.linkRevision) !== linksBefore) this.scheduleLinkedItemsRefresh(cardId, true);
      this.applyPublishedDescription(reconciled.card.description ?? "");
      this.persistence.schedule(cardId, { detail: reconciled });
      this.detailError.set(false);
      this.detailLoading.set(false);
    } catch {
      if (seq === this.detailLoadSeq) await this.loadCachedDetail(cardId);
    } finally {
      read.cancel();
      if (this.cancelDetailRead === read.cancel) this.cancelDetailRead = undefined;
    }
  }

  private async loadCachedDetail(cardId: string) {
    const seq = ++this.detailLoadSeq;
    try {
      const existingDetail = this.state.detailForCard(cardId);
      if (existingDetail) {
        this.applyPublishedDescription(existingDetail.card.description ?? "");
        return;
      }

      const cached = await this.offlineCache.loadCardDetail(cardId).catch(() => null);
      if (seq !== this.detailLoadSeq || !cached) return;
      this.state.setCardDetail(cached.detail);
      this.applyPublishedDescription(cached.detail.card.description ?? "");
    } finally {
      if (seq === this.detailLoadSeq) {
        this.detailLoading.set(false);
        // No detail from state or cache → surface the inline error/Retry banner for the body.
        this.detailError.set(!this.hasDetail());
      }
    }
  }

  retryDetail() {
    void this.refreshDetailFromNetwork(this.cardId(), this.boardId());
  }

  editTitle() {
    if (!this.canEdit()) return;
    this.draftTitle.set(this.card().title);
    this.editingTitle.set(true);
  }

  async saveTitle() {
    if (!this.editingTitle()) return;
    // Connectivity can drop while a title edit is open (the input stays mounted, gated only by
    // role). Don't attempt a mutation offline — exit edit mode and keep the current title.
    if (!this.canEdit()) {
      this.editingTitle.set(false);
      return;
    }
    const next = this.draftTitle().trim();
    this.editingTitle.set(false);
    if (next && next !== this.card().title) {
      const card = await this.api.patch<WireCard>(`/cards/${this.card().id}`, { title: next });
      this.state.updateCard(card);
    }
  }

  cancelTitle() {
    this.editingTitle.set(false);
  }

  startEditDescription() {
    if (!this.canEdit()) return;
    const recovered = this.editorDrafts.load(this.currentUserId(), "card-description", this.card().id);
    this.editorInitialValue.set(recovered?.markdown ?? this.draftDescription());
    this.recoveredDescriptionDraft.set(Boolean(recovered));
    this.editingDescription.set(true);
  }

  cancelEditDescription() {
    this.discardDescriptionDraft();
  }

  onDescriptionDraftChange(markdown: string) {
    // The editor component reads its value only when it is created. Keep the latest live text here
    // so browser visibility, role, or detail refreshes that remount the editor cannot reopen it
    // with an older/empty initial value.
    this.editorInitialValue.set(markdown);
    this.editorDrafts.save({
      userId: this.currentUserId(),
      kind: "card-description",
      entityId: this.card().id,
      cardId: this.card().id,
      markdown,
      baseMarkdown: this.draftDescription(),
    });
  }

  discardDescriptionDraft() {
    this.editorDrafts.clear(this.currentUserId(), "card-description", this.card().id);
    this.recoveredDescriptionDraft.set(false);
    const detail = this.state.detailForCard(this.card().id);
    const card = this.card();
    this.draftDescription.set(detail?.card.description ?? ("description" in card ? card.description ?? "" : ""));
    this.exitDescriptionEdit();
  }

  async onSaveDescription(event: { markdown: string; attachmentIds: string[] }) {
    // The editor stays mounted (and typeable) during offline blips, so a save can be triggered
    // while offline. Treat that as an explicit draft save: persist locally, close the editor, and
    // leave the recovered-draft banner ready for the next edit attempt without implying sync.
    if (!this.canEdit()) {
      const draft = this.editorDrafts.save({
        userId: this.currentUserId(),
        kind: "card-description",
        entityId: this.card().id,
        cardId: this.card().id,
        markdown: event.markdown,
        baseMarkdown: this.draftDescription(),
      });
      this.editorInitialValue.set(draft?.markdown ?? event.markdown);
      this.recoveredDescriptionDraft.set(Boolean(draft));
      this.descriptionEditor()?.setSaving(false);
      this.exitDescriptionEdit();
      return;
    }
    const editor = this.descriptionEditor();
    const cardId = this.card().id;
    const userId = this.currentUserId();
    // An offline transition or close/reopen can start another edit before this response arrives.
    const current = () => !this.destroyRef.destroyed && this.card().id === cardId
      && this.descriptionEditor() === editor;
    try {
      const card = await this.api.patch<WireCard>(`/cards/${cardId}`, { description: event.markdown });
      this.editorDrafts.clearSaved(userId, "card-description", cardId, event.markdown);
      if (!current()) return;
      this.state.updateCard(card);
      this.draftDescription.set(card.description ?? "");
      this.recoveredDescriptionDraft.set(false);
      this.exitDescriptionEdit();
      // PATCH supplies the saved card; uploads have their own attachment events. Only links
      // need a follow-up snapshot, shared with the author's card:links:changed echo.
      this.scheduleLinkedItemsRefresh(card.id);
    } catch {
      if (current()) this.toasts.error($localize`Couldn't save the description. Your draft is still available; try again.`);
    } finally {
      if (this.descriptionEditor() === editor) editor?.setSaving(false);
    }
  }

  private exitDescriptionEdit() {
    this.descriptionExpanded.set(false);
    this.editingDescription.set(false);
  }

  private applyPublishedDescription(markdown: string) {
    const previousBaseline = this.draftDescription();
    this.draftDescription.set(markdown);

    if (!this.editingDescription()) {
      if (!this.recoveredDescriptionDraft()) this.editorInitialValue.set(markdown);
      return;
    }

    const editor = this.descriptionEditor();
    if (!editor) {
      if (!this.recoveredDescriptionDraft() && this.editorInitialValue().trim() === previousBaseline.trim()) {
        this.editorInitialValue.set(markdown);
      }
      return;
    }
    // card:updated also carries renames, completions and moves. With the body unchanged there is
    // nothing to promote, and rewriting a just-opened editor would reset input that is in flight.
    const cleanEditorStillShowsPreviousBaseline = editor
      && markdown !== previousBaseline
      && !editor.isDirty()
      && editor.markdown().trim() === previousBaseline.trim()
      && this.editorInitialValue().trim() === previousBaseline.trim();
    // If the editor opened before /detail hydrated the real description, promote the published
    // value into that still-clean editor. A dirty editor keeps the user's draft untouched.
    if (cleanEditorStillShowsPreviousBaseline) {
      this.editorInitialValue.set(markdown);
      editor.replaceWithCleanMarkdown(markdown);
    }
  }

  private valueRow(fieldId: string): CardCustomFieldValue | undefined {
    return this.customFieldValuesByFieldId().get(fieldId);
  }

  optionIdsFor(fieldId: string): string[] {
    return this.pendingFieldIds.value(this.customFieldRequestKey(fieldId), this.valueRow(fieldId)?.valueOptionIds ?? []);
  }

  userIdsFor(fieldId: string): string[] {
    return this.pendingFieldIds.value(this.customFieldRequestKey(fieldId), this.valueRow(fieldId)?.valueUserIds ?? []);
  }

  /** Active options for a field, tolerating the plain CustomField shape (no options). */
  optionsForField(field: AnyCustomField): WireCustomFieldOption[] {
    return "options" in field ? field.options : [];
  }

  async setCheckboxField(field: AnyCustomField, checked: boolean) {
    if (!this.canEdit()) return;
    await this.api.put(`/cards/${this.card().id}/custom-fields/${field.id}`, { valueCheckbox: checked });
  }

  async setField(field: AnyCustomField, value: string) {
    if (!this.canEdit()) return;
    const fieldKey = this.customFieldRequestKey(field.id);
    if (value === "") {
      await this.saveCustomFieldOnce(fieldKey, "delete", () => this.api.delete(`/cards/${this.card().id}/custom-fields/${field.id}`));
      return;
    }
    const valueNumber = field.type === "number" ? this.roundNumberFieldValue(value) : value;
    if (valueNumber === null) return;
    await this.saveCustomFieldOnce(
      fieldKey,
      field.type === "number" ? `number:${valueNumber}` : `text:${value}`,
      () => this.api.put(
        `/cards/${this.card().id}/custom-fields/${field.id}`,
        field.type === "number" ? { valueNumber } : { valueText: value },
      ),
    );
  }

  async setDateField(field: AnyCustomField, value: string) {
    if (!this.canEdit()) return;
    this.cfPickerFieldId.set(null);
    if (!value) {
      await this.api.delete(`/cards/${this.card().id}/custom-fields/${field.id}`);
      return;
    }
    await this.api.put(`/cards/${this.card().id}/custom-fields/${field.id}`, { valueDate: value });
  }

  async setUrlField(field: AnyCustomField, value: string) {
    if (!this.canEdit()) return;
    const fieldKey = this.customFieldRequestKey(field.id);
    const trimmed = value.trim();
    if (!trimmed) {
      await this.saveCustomFieldOnce(fieldKey, "delete", () => this.api.delete(`/cards/${this.card().id}/custom-fields/${field.id}`));
      return;
    }
    await this.saveCustomFieldOnce(fieldKey, `url:${trimmed}`, () => this.api.put(`/cards/${this.card().id}/custom-fields/${field.id}`, { valueUrl: trimmed }));
  }

  /** Toggle one option on a select field, honouring single vs multi cardinality. */
  async toggleSelectOption(field: AnyCustomField, optionId: string) {
    if (!this.canEdit()) return;
    const current = this.optionIdsFor(field.id);
    const allowMultiple = "allowMultiple" in field && field.allowMultiple;
    let next: string[];
    if (allowMultiple) {
      next = current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId];
    } else {
      next = current.includes(optionId) ? [] : [optionId];
      this.cfPickerFieldId.set(null);
    }
    await this.writeIds(field.id, "valueOptionIds", next);
  }

  /** Toggle one user on a user field, honouring single vs multi cardinality. */
  async toggleUserValue(field: AnyCustomField, userId: string) {
    if (!this.canEdit()) return;
    const current = this.userIdsFor(field.id);
    const allowMultiple = "allowMultiple" in field && field.allowMultiple;
    let next: string[];
    if (allowMultiple) {
      next = current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId];
    } else {
      next = current.includes(userId) ? [] : [userId];
      this.cfPickerFieldId.set(null);
    }
    await this.writeIds(field.id, "valueUserIds", next);
  }

  async clearCfField(field: AnyCustomField) {
    if (!this.canEdit()) return;
    this.cfPickerFieldId.set(null);
    if (field.type === "select" || field.type === "user") {
      await this.writeIds(field.id, field.type === "select" ? "valueOptionIds" : "valueUserIds", []);
      return;
    }
    await this.api.delete(`/cards/${this.card().id}/custom-fields/${field.id}`);
  }

  private async writeIds(fieldId: string, key: "valueOptionIds" | "valueUserIds", ids: string[]) {
    const cardId = this.card().id;
    const boardId = this.card().boardId;
    await this.pendingFieldIds.write(`${cardId}:${fieldId}`, ids, async (next) => {
      const settle = captureBoardCustomFieldWrite(this.state, cardId, fieldId, boardId);
      if (next.length === 0) {
        await this.api.delete(`/cards/${cardId}/custom-fields/${fieldId}`);
        settle(null);
      } else {
        const value = await this.api.put<CardCustomFieldValue>(`/cards/${cardId}/custom-fields/${fieldId}`, { [key]: next });
        settle(value);
      }
    });
  }

  private customFieldRequestKey(fieldId: string): string {
    return `${this.card().id}:${fieldId}`;
  }

  private async saveCustomFieldOnce(fieldKey: string, saveKey: string, save: () => Promise<unknown>) {
    if (this.customFieldSaveKeys.get(fieldKey)?.saveKey === saveKey) return;
    const request = { saveKey };
    this.customFieldSaveKeys.set(fieldKey, request);
    try {
      await save();
    } finally {
      // Only deduplicate overlapping Enter/blur writes. A later realtime edit may legitimately be
      // changed back to this value, so successful writes must not become permanent memo entries.
      if (this.customFieldSaveKeys.get(fieldKey) === request) this.customFieldSaveKeys.delete(fieldKey);
    }
  }

  toggleCfPicker(fieldId: string, e: MouseEvent) {
    e.stopPropagation();
    this.cfPickerFieldId.update((open) => (open === fieldId ? null : fieldId));
  }

  private roundNumberFieldValue(value: string): string | null {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return null;
    return String(Math.round((parsed + Number.EPSILON) * 100) / 100);
  }

  visibleChecklistItems(checklist: WireCardChecklist): WireCardChecklistItem[] {
    return this.visibleChecklistItemsByChecklistId().get(checklist.id) ?? checklist.items;
  }

  hiddenChecklistItemCount(checklist: WireCardChecklist): number {
    if (!this.hideCompletedChecklistItems()) return 0;
    return this.checklistProgressById().get(checklist.id)?.done ?? 0;
  }

  toggleCompletedChecklistItems() {
    this.hideCompletedChecklistItems.update((value) => !value);
  }

  isChecklistCollapsed(checklistId: string): boolean {
    return this.collapsedChecklistIds().has(checklistId);
  }

  toggleChecklistCollapsed(checklistId: string) {
    const cardId = this.cardId();
    this.collapsedChecklistIds.update((ids) => {
      const next = new Set(ids);
      if (next.has(checklistId)) {
        next.delete(checklistId);
      } else {
        next.add(checklistId);
      }
      this.persistCollapsedChecklistIds(cardId, next);
      return next;
    });
  }

  startAddChecklist(parentItemId: string | null = null) {
    // The API intentionally permits one nested level only. Keep programmatic callers aligned with
    // the drawer UI so an item already inside a sub-checklist cannot start an invalid third level.
    if (parentItemId && !this.checklists().some((checklist) =>
      checklist.parentItemId === null && checklist.items.some((item) => item.id === parentItemId)
    )) return;
    this.checklistTemplatePickerOpen.set(false);
    this.addingChecklist.set(true);
    this.newChecklistParentItemId.set(parentItemId);
    this.newChecklistTitle.set("");
  }

  cancelAddChecklist() {
    this.addingChecklist.set(false);
    this.newChecklistParentItemId.set(null);
    this.newChecklistTitle.set("");
  }

  async createChecklist(event?: Event) {
    event?.preventDefault();
    const title = this.newChecklistTitle().trim();
    if (!title) return;
    const parentItemId = this.newChecklistParentItemId();
    const checklist = await this.api.post<WireCardChecklist>(`/cards/${this.card().id}/checklists`, {
      title,
      ...(parentItemId && { parentItemId }),
    });
    this.checklistCreated.emit(checklist);
    this.cancelAddChecklist();
    this.startAddItem(checklist.id);
  }

  toggleChecklistTemplatePicker(event: MouseEvent) {
    event.stopPropagation();
    if (!this.canEdit() || this.checklistTemplates().length === 0) return;
    this.addingChecklist.set(false);
    this.checklistTemplatePickerOpen.update((value) => !value);
  }

  isChecklistTemplateApplied(templateId: string): boolean {
    return this.appliedChecklistTemplateIdSet().has(templateId);
  }

  async applyChecklistTemplate(template: WireChecklistTemplate) {
    if (!this.canEdit() || this.applyingChecklistTemplates() || this.isChecklistTemplateApplied(template.id)) return;
    this.applyingChecklistTemplates.set(true);
    try {
      const result = await this.api.post<{ checklists: WireCardChecklist[]; skippedTemplateIds: string[] }>(
        `/cards/${this.card().id}/checklist-templates/apply`,
        { templateIds: [template.id] },
      );
      const created = result.checklists ?? [];
      for (const checklist of created) this.checklistCreated.emit(checklist);
      this.locallyAppliedChecklistTemplateIds.update((ids) => new Set(ids).add(template.id));
      this.checklistTemplatePickerOpen.set(false);
      this.checklistTemplateQuery.set("");
    } finally {
      this.applyingChecklistTemplates.set(false);
    }
  }

  startEditChecklist(checklist: WireCardChecklist) {
    if (!this.canEdit()) return;
    this.editingChecklistId.set(checklist.id);
    this.draftChecklistTitle.set(checklist.title);
  }

  async saveChecklistTitle(checklist: WireCardChecklist) {
    if (this.editingChecklistId() !== checklist.id) return;
    const title = this.draftChecklistTitle().trim();
    this.editingChecklistId.set(null);
    if (title && title !== checklist.title) {
      await this.api.patch(`/cards/${this.card().id}/checklists/${checklist.id}`, { title });
    }
  }

  cancelChecklistTitle() {
    this.editingChecklistId.set(null);
    this.draftChecklistTitle.set("");
  }

  async deleteChecklist(checklist: WireCardChecklist) {
    // Empty checklists, including item-owned sub-checklists, have no child work to lose and can
    // be removed immediately. Keep the destructive confirmation when items would be removed.
    if (checklist.items.length > 0 && !await this.confirm.open({ title: $localize`:Confirm dialog title:Delete "${checklist.title}:checklist:"?`, message: $localize`Checklist items will be removed from this card.`, danger: true })) return;
    await this.api.delete(`/cards/${this.card().id}/checklists/${checklist.id}`);
  }

  startAddItem(checklistId: string) {
    this.addingItemChecklistId.set(checklistId);
    this.newItemText.set("");
  }

  cancelAddItem() {
    this.addingItemChecklistId.set(null);
    this.newItemText.set("");
  }

  async createChecklistItem(checklistId: string, event?: Event) {
    event?.preventDefault();
    const draft = this.newItemText();
    const text = draft.trim();
    if (!text) return;
    await this.api.post(`/cards/${this.card().id}/checklists/${checklistId}/items`, { text });
    // Realtime can reveal the saved item before this response arrives. Only clear the submitted
    // draft, since the user may already be typing the next item or have opened another checklist.
    if (this.addingItemChecklistId() !== checklistId || this.newItemText() !== draft) return;
    this.newItemText.set("");
    this.addItemInput()?.nativeElement.focus();
  }

  startEditItem(item: WireCardChecklistItem) {
    if (!this.canEdit()) return;
    this.editingItemId.set(item.id);
    this.draftItemText.set(item.text);
  }

  openChecklistItemDetailsFromMenu(item: WireCardChecklistItem) {
    this.checklistItemActionsMenuId.set(null);
    this.openChecklistItemDetail(item);
  }

  startEditChecklistItemFromMenu(item: WireCardChecklistItem) {
    this.checklistItemActionsMenuId.set(null);
    this.startEditItem(item);
  }

  /**
   * The keyboard path for reordering: the drag grip is pointer-only, so the item menu offers single
   * steps. Steps count the rows the user can see, so with completed items hidden "Move up" passes
   * the visible neighbour rather than an invisible one.
   */
  async moveChecklistItemBy(checklist: WireCardChecklist, item: WireCardChecklistItem, offset: -1 | 1) {
    this.checklistItemActionsMenuId.set(null);
    if (!this.canEdit()) return;
    const visible = this.visibleChecklistItems(checklist);
    const index = visible.findIndex((candidate) => candidate.id === item.id);
    if (index < 0 || !visible[index + offset]) return;
    const after = (offset < 0 ? visible[index - 2] : visible[index + 1]) ?? null;
    // The optimistic position sits between `after` and whatever follows it in the full list (which
    // may be a hidden completed item), matching where the server's afterItemId places it.
    const others = checklist.items.filter((candidate) => candidate.id !== item.id);
    const before = others[after ? others.findIndex((candidate) => candidate.id === after.id) + 1 : 0] ?? null;
    this.state.moveChecklistItem(this.card().id, item.id, checklist.id, checklist.id, this.positionBetween(after?.position ?? null, before?.position ?? null));
    // The menu that held focus is gone; put focus back on the moved row's menu button so the next
    // step is one key press away.
    afterNextRender(() => {
      this.panel()?.nativeElement.querySelector<HTMLElement>(`[data-checklist-item-id="${item.id}"] .checklist-item-more`)?.focus();
    }, { injector: this.injector });
    await this.api.post(`/cards/${this.card().id}/checklists/${checklist.id}/items/${item.id}/move`, {
      checklistId: checklist.id,
      afterItemId: after?.id ?? null,
    });
  }

  async deleteChecklistItemFromMenu(checklistId: string, item: WireCardChecklistItem) {
    this.checklistItemActionsMenuId.set(null);
    await this.deleteChecklistItem(checklistId, item);
  }

  async saveChecklistItem(checklistId: string, item: WireCardChecklistItem) {
    if (this.editingItemId() !== item.id) return;
    const text = this.draftItemText().trim();
    this.editingItemId.set(null);
    if (text && text !== item.text) {
      await this.api.patch(`/cards/${this.card().id}/checklists/${checklistId}/items/${item.id}`, { text });
    }
  }

  cancelChecklistItem() {
    this.editingItemId.set(null);
    this.draftItemText.set("");
  }

  toggleChecklistItemAssigneePicker(itemId: string, event: MouseEvent) {
    event.stopPropagation();
    this.checklistItemAssigneePickerId.update((current) => current === itemId ? null : itemId);
  }

  toggleBulkChecklistAssigneePicker(checklistId: string, event: MouseEvent) {
    event.stopPropagation();
    if (!this.canEdit()) return;
    this.bulkChecklistAssigneePickerId.update((current) => current === checklistId ? null : checklistId);
  }

  toggleBulkChecklistDueDatePicker(checklistId: string, event: MouseEvent) {
    event.stopPropagation();
    if (!this.canEdit()) return;
    this.bulkChecklistDueDatePickerId.update((current) => current === checklistId ? null : checklistId);
  }

  async bulkSetChecklistItemAssignee(checklist: WireCardChecklist, userId: string | null) {
    if (!this.canEdit() || checklist.items.length === 0) return;
    // Bulk checklist actions intentionally cover every item, including completed items hidden by the local view filter.
    const targets = checklist.items.filter((item) => item.assigneeId !== userId);
    if (targets.length === 0) {
      this.bulkChecklistAssigneePickerId.set(null);
      return;
    }

    const previous = new Map(targets.map((item) => [item.id, item]));
    for (const item of targets) {
      this.state.updateChecklistItem(this.card().id, checklist.id, { ...item, assigneeId: userId });
    }

    try {
      const result = await this.api.patch<{ items: WireCardChecklistItem[] }>(`/cards/${this.card().id}/checklists/${checklist.id}/items/bulk`, { assigneeId: userId });
      for (const item of result.items) this.state.updateChecklistItem(this.card().id, checklist.id, item);
      this.bulkChecklistAssigneePickerId.set(null);
    } catch (e) {
      for (const item of previous.values()) this.state.updateChecklistItem(this.card().id, checklist.id, item);
      throw e;
    }
  }

  async setChecklistItemAssignee(checklistId: string, item: WireCardChecklistItem, userId: string | null) {
    if (!this.canEdit()) return;
    const assigneeId = item.assigneeId === userId ? null : userId;
    if (item.assigneeId === assigneeId) {
      this.checklistItemAssigneePickerId.set(null);
      return;
    }

    // Checklist-item assignment is independent of card assignment: it must not add the user to
    // the card's assignees (the server no longer does either). It only updates the item itself.
    const previous = item;
    const next = { ...item, assigneeId };
    this.state.updateChecklistItem(this.card().id, checklistId, next);
    try {
      await this.api.patch(`/cards/${this.card().id}/checklists/${checklistId}/items/${item.id}`, { assigneeId });
      this.checklistItemAssigneePickerId.set(null);
    } catch (e) {
      this.state.updateChecklistItem(this.card().id, checklistId, previous);
      throw e;
    }
  }

  toggleChecklistItemDueDatePicker(itemId: string, event: MouseEvent) {
    event.stopPropagation();
    this.checklistItemDueDatePickerId.update((current) => current === itemId ? null : itemId);
  }

  async setChecklistItemDueDate(checklistId: string, item: WireCardChecklistItem, dateStr: string, slot: DueDateSlotSelection = "anyTime") {
    if (!this.canEdit()) return;
    const dueDateLocalDate = dateStr || null;
    const previous = item;
    // Optimistic update; the server resolves dueDateTimezone from the actor and
    // the authoritative item arrives via the checklistItem:updated event.
    const next = { ...item, dueDateLocalDate, dueDateSlot: dueDateLocalDate ? slot : null };
    this.state.updateChecklistItem(this.card().id, checklistId, next);
    if (!dueDateLocalDate) this.checklistItemDueDatePickerId.set(null);
    try {
      await this.api.patch(`/cards/${this.card().id}/checklists/${checklistId}/items/${item.id}`, {
        dueDateLocalDate,
        dueDateSlot: dueDateLocalDate ? slot : null,
      });
    } catch (e) {
      this.state.updateChecklistItem(this.card().id, checklistId, previous);
      throw e;
    }
  }

  async bulkSetChecklistItemDueDate(checklist: WireCardChecklist, dateStr: string, slot: DueDateSlotSelection = "anyTime") {
    if (!this.canEdit() || checklist.items.length === 0) return;
    const dueDateLocalDate = dateStr || null;
    const dueDateSlot = dueDateLocalDate ? slot : null;
    const targets = checklist.items.filter((item) => item.dueDateLocalDate !== dueDateLocalDate || item.dueDateSlot !== dueDateSlot);
    if (targets.length === 0) {
      if (!dueDateLocalDate) this.bulkChecklistDueDatePickerId.set(null);
      return;
    }

    // The server fills dueDateTimezone per actor; optimistic rows keep their current timezone until realtime confirms.
    const previous = new Map(targets.map((item) => [item.id, item]));
    for (const item of targets) {
      this.state.updateChecklistItem(this.card().id, checklist.id, { ...item, dueDateLocalDate, dueDateSlot });
    }

    try {
      const result = await this.api.patch<{ items: WireCardChecklistItem[] }>(`/cards/${this.card().id}/checklists/${checklist.id}/items/bulk`, { dueDateLocalDate, dueDateSlot });
      for (const item of result.items) this.state.updateChecklistItem(this.card().id, checklist.id, item);
      if (!dueDateLocalDate) this.bulkChecklistDueDatePickerId.set(null);
    } catch (e) {
      for (const item of previous.values()) this.state.updateChecklistItem(this.card().id, checklist.id, item);
      throw e;
    }
  }

  // The item this user last ticked or unticked, so only that box animates (on the realtime echo)
  // rather than every checked item when the checklist renders.
  readonly tickedChecklistItemId = signal<string | null>(null);

  async toggleChecklistItem(checklistId: string, item: WireCardChecklistItem) {
    if (!this.canEdit()) return;
    this.tickedChecklistItemId.set(item.id);
    await this.api.patch(`/cards/${this.card().id}/checklists/${checklistId}/items/${item.id}`, {
      completed: !item.completedAt,
    });
  }

  async deleteChecklistItem(checklistId: string, item: WireCardChecklistItem) {
    if (!this.canEdit()) return;
    const hasItemDetail = Boolean(item.description?.trim()) || this.subChecklistsFor(item).length > 0;
    if (hasItemDetail && !await this.confirm.open({
      title: $localize`:Confirm dialog title:Delete "${item.text}:item:"?`,
      message: $localize`Its description and nested checklists will also be deleted.`,
      danger: true,
    })) return;
    await this.api.delete(`/cards/${this.card().id}/checklists/${checklistId}/items/${item.id}`);
    this.closeRemovedChecklistItem(item);
  }

  /**
   * The new card takes the item's description and nested checklists with it, so unlike delete
   * nothing is lost and there is no confirmation.
   */
  async convertChecklistItemToCard(item: WireCardChecklistItem) {
    this.checklistItemActionsMenuId.set(null);
    if (!this.canEdit()) return;
    const card = await this.api.post<WireCard>(`/cards/${this.card().id}/checklist-items/${item.id}/convert-to-card`, {});
    this.closeRemovedChecklistItem(item);
    this.toasts.success($localize`:Toast after a checklist item becomes its own card; key is the new card's key, such as KAN-42:Converted to card ${card.key}:key:.`, "cards");
  }

  private closeRemovedChecklistItem(item: WireCardChecklistItem) {
    if (this.openChecklistItemId() !== item.id) return;
    // Removing the entity also discards its local-only description draft. Close directly instead
    // of running the unsaved-navigation prompt for work that can no longer be published.
    this.editorDrafts.clear(this.currentUserId(), "checklist-item-description", item.id);
    this.recoveredChecklistItemDescriptionDraft.set(false);
    this.editingChecklistItemDescription.set(false);
    this.editingItemId.set(null);
    this.openChecklistItemId.set(null);
    this.checklistItemAssigneePickerId.set(null);
    this.checklistItemDueDatePickerId.set(null);
    this.cancelAddChecklist();
  }

  async dropChecklist(event: CdkDragDrop<WireCardChecklist[]>) {
    if (!this.canEdit() || event.previousIndex === event.currentIndex) return;
    const next = [...event.container.data];
    moveItemInArray(next, event.previousIndex, event.currentIndex);
    const moved = next[event.currentIndex];
    const after = next[event.currentIndex - 1] ?? null;
    const before = next[event.currentIndex + 1] ?? null;
    if (!moved) return;
    this.state.moveChecklist(this.card().id, moved.id, this.positionBetween(after?.position ?? null, before?.position ?? null));
    await this.api.post(`/cards/${this.card().id}/checklists/${moved.id}/move`, { afterChecklistId: after?.id ?? null });
  }

  async dropChecklistItem(event: CdkDragDrop<WireCardChecklistItem[]>, targetChecklistId: string) {
    if (!this.canEdit()) return;
    const moved = event.item.data as WireCardChecklistItem;
    const target = [...event.container.data];
    if (event.previousContainer === event.container) {
      if (event.previousIndex === event.currentIndex) return;
      moveItemInArray(target, event.previousIndex, event.currentIndex);
    } else {
      const source = [...event.previousContainer.data];
      transferArrayItem(source, target, event.previousIndex, event.currentIndex);
    }
    const after = target[event.currentIndex - 1] ?? null;
    const before = target[event.currentIndex + 1] ?? null;
    this.state.moveChecklistItem(
      this.card().id,
      moved.id,
      moved.checklistId,
      targetChecklistId,
      this.positionBetween(after?.position ?? null, before?.position ?? null),
    );
    await this.api.post(`/cards/${this.card().id}/checklists/${moved.checklistId}/items/${moved.id}/move`, {
      checklistId: targetChecklistId,
      afterItemId: after?.id ?? null,
    });
  }

  checklistDropListId(checklistId: string): string {
    return `checklist-items-${checklistId}`;
  }

  checklistDropListIdsFor(checklists: WireCardChecklist[]): string[] {
    return checklists.map((checklist) => this.checklistDropListId(checklist.id));
  }

  isChecklistItemExpanded(itemId: string): boolean {
    return this.expandedChecklistItemIds().has(itemId);
  }

  toggleChecklistItemExpanded(itemId: string) {
    this.expandedChecklistItemIds.update((ids) => {
      const next = new Set(ids);
      if (!next.delete(itemId)) next.add(itemId);
      return next;
    });
  }

  subChecklistsFor(item: WireCardChecklistItem): WireCardChecklist[] {
    return this.checklists().filter((checklist) => checklist.parentItemId === item.id);
  }

  openChecklistItemDetail(item: WireCardChecklistItem) {
    // Nested checklist items are terminal rows. Their API supports text and completion only, so
    // never expose the mini-card drawer even if this method is reached outside the row template.
    const containingChecklist = this.checklists().find((checklist) => checklist.items.some((candidate) => candidate.id === item.id));
    if (!containingChecklist || containingChecklist.parentItemId !== null) return;
    this.openChecklistItemId.set(item.id);
  }

  closeChecklistItemDetail() {
    // Only this drawer's own description editor should gate its close — an unsaved card-description
    // or comment editor elsewhere on the card stays mounted and must not prompt here (that global
    // check belongs to closing the card / navigating away). Combine the mounted editor's live-edit
    // state with the recovered-draft source so both surface a prompt; the item's EditorDraft is
    // preserved either way if the user chooses to leave.
    const dirty = this.unsavedWork.isDirty(this.checklistItemUnsavedDraftSource)
      || (this.checklistItemDescriptionEditor()?.isDirty() ?? false);
    if (!this.unsavedWork.confirm(dirty)) return;
    this.openChecklistItemId.set(null);
    this.checklistItemAssigneePickerId.set(null);
    this.checklistItemDueDatePickerId.set(null);
    this.cancelAddChecklist();
  }

  startEditChecklistItemDescription() {
    const item = this.openChecklistItem();
    if (!item || !this.canEdit()) return;
    const recovered = this.editorDrafts.load(this.currentUserId(), "checklist-item-description", item.id);
    this.checklistItemDescriptionInitialValue.set(recovered?.markdown ?? item.description ?? "");
    this.recoveredChecklistItemDescriptionDraft.set(Boolean(recovered));
    this.editingChecklistItemDescription.set(true);
  }

  onChecklistItemDescriptionDraftChange(markdown: string) {
    const item = this.openChecklistItem();
    if (!item) return;
    // The drawer can be remounted by responsive/layout or permission transitions; keep the current
    // markdown as its next creation value so local edits never fall back to the published text.
    this.checklistItemDescriptionInitialValue.set(markdown);
    this.editorDrafts.save({
      userId: this.currentUserId(),
      kind: "checklist-item-description",
      entityId: item.id,
      cardId: this.card().id,
      markdown,
      baseMarkdown: item.description ?? "",
    });
  }

  cancelEditChecklistItemDescription() {
    const item = this.openChecklistItem();
    if (item) this.editorDrafts.clear(this.currentUserId(), "checklist-item-description", item.id);
    this.recoveredChecklistItemDescriptionDraft.set(false);
    this.editingChecklistItemDescription.set(false);
  }

  async saveChecklistItemDescription(event: { markdown: string; attachmentIds: string[] }) {
    const item = this.openChecklistItem();
    const checklistId = this.openChecklistItemChecklistId();
    if (!item || !checklistId) return;
    if (!this.canEdit()) {
      const draft = this.editorDrafts.save({
        userId: this.currentUserId(),
        kind: "checklist-item-description",
        entityId: item.id,
        cardId: this.card().id,
        markdown: event.markdown,
        baseMarkdown: item.description ?? "",
      });
      this.checklistItemDescriptionInitialValue.set(draft?.markdown ?? event.markdown);
      this.recoveredChecklistItemDescriptionDraft.set(Boolean(draft));
      this.checklistItemDescriptionEditor()?.setSaving(false);
      this.editingChecklistItemDescription.set(false);
      return;
    }
    const editor = this.checklistItemDescriptionEditor();
    const cardId = this.card().id;
    const userId = this.currentUserId();
    const current = () => !this.destroyRef.destroyed && this.card().id === cardId
      && this.openChecklistItem()?.id === item.id && this.checklistItemDescriptionEditor() === editor;
    try {
      const description = event.markdown || null;
      const updated = await this.api.patch<WireCardChecklistItem>(
        `/cards/${cardId}/checklists/${checklistId}/items/${item.id}`,
        { description },
      );
      this.editorDrafts.clearSaved(userId, "checklist-item-description", item.id, event.markdown);
      if (!current()) return;
      this.state.updateChecklistItem(cardId, checklistId, updated);
      this.recoveredChecklistItemDescriptionDraft.set(false);
      this.editingChecklistItemDescription.set(false);
    } catch {
      if (current()) this.toasts.error($localize`Couldn't save the description. Your draft is still available; try again.`);
    } finally {
      if (this.checklistItemDescriptionEditor() === editor) editor?.setSaving(false);
    }
  }

  private positionBetween(prev: string | null, next: string | null): string {
    return betweenBoardPositions(prev, next);
  }

  private initialHideCompletedChecklistItems(): boolean {
    return localStorage.getItem(STORAGE_KEYS.HIDE_COMPLETED_CHECKLIST_ITEMS) === "1";
  }

  private initialCollapsedChecklistIds(cardId: string): Set<string> {
    const stored = this.readCollapsedChecklistsStorage();
    if (Array.isArray(stored)) return new Set(stored);
    return new Set(stored[cardId] ?? []);
  }

  private persistCollapsedChecklistIds(cardId: string, ids: Set<string>) {
    const stored = this.readCollapsedChecklistsStorage();
    const next = Array.isArray(stored) ? {} : { ...stored };
    if (ids.size) {
      next[cardId] = [...ids];
    } else {
      delete next[cardId];
    }
    localStorage.setItem(STORAGE_KEYS.COLLAPSED_CHECKLISTS, JSON.stringify(next));
  }

  private readCollapsedChecklistsStorage(): Record<string, string[]> | string[] {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEYS.COLLAPSED_CHECKLISTS) ?? "[]");
      if (Array.isArray(parsed)) return parsed.filter((id): id is string => typeof id === "string");
      if (!parsed || typeof parsed !== "object") return {};
      const entries = Object.entries(parsed).flatMap(([cardId, ids]) => {
        if (!Array.isArray(ids)) return [];
        return [[cardId, ids.filter((id): id is string => typeof id === "string")]] as const;
      });
      return Object.fromEntries(entries);
    } catch {
      return {};
    }
  }

  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    if (this.addingChecklist() && !target?.closest(".checklist-add, .checklist-add-btn")) this.cancelAddChecklist();
    const editingChecklistId = this.editingChecklistId();
    if (editingChecklistId) {
      const targetChecklistId = target?.closest(".checklist-block")?.getAttribute("data-checklist-id") ?? null;
      const isChecklistTitleControl = Boolean(target?.closest(".checklist-title, .checklist-title-input"));
      if (targetChecklistId !== editingChecklistId || !isChecklistTitleControl) this.cancelChecklistTitle();
    }
    const editingItemId = this.editingItemId();
    if (editingItemId) {
      const isDrawerTitleControl = Boolean(target?.closest(".checklist-item-panel-title"));
      const targetItemId = isDrawerTitleControl
        ? this.openChecklistItemId()
        : target?.closest(".checklist-item")?.getAttribute("data-checklist-item-id") ?? null;
      // Rename starts editing on the same click that bubbles here (from the row action menu on
      // desktop or the item title control in the drawer). Treat it as an in-item edit control so
      // this handler doesn't immediately cancel the edit it just triggered.
      const isChecklistItemTitleControl = isDrawerTitleControl || Boolean(target?.closest(".checklist-item-text, .checklist-item-input, .checklist-item-rename"));
      if (targetItemId !== editingItemId || !isChecklistItemTitleControl) this.cancelChecklistItem();
    }
    const addingItemChecklistId = this.addingItemChecklistId();
    if (addingItemChecklistId) {
      const targetChecklistId = target?.closest(".checklist-block")?.getAttribute("data-checklist-id") ?? null;
      if (targetChecklistId !== addingItemChecklistId) this.cancelAddItem();
    }
    if (!target?.closest(".member-picker-wrap")) this.memberPickerOpen.set(false);
    if (!target?.closest(".checklist-assignee-wrap")) this.checklistItemAssigneePickerId.set(null);
    if (!target?.closest(".checklist-duedate-wrap")) this.checklistItemDueDatePickerId.set(null);
    if (!target?.closest(".checklist-bulk-wrap")) {
      this.bulkChecklistAssigneePickerId.set(null);
      this.bulkChecklistDueDatePickerId.set(null);
    }
    if (!target?.closest(".label-picker-wrap")) this.labelPickerOpen.set(false);
    // The start and due pickers share badge styling but close independently of each other.
    if (!target?.closest(".due-picker-wrap:not(.start-picker-wrap)")) this.dueDatePickerOpen.set(false);
    if (!target?.closest(".start-picker-wrap")) this.startDatePickerOpen.set(false);
    if (!target?.closest(".cf-picker-wrap")) this.cfPickerFieldId.set(null);
  }

  onDocumentKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      if (this.closing()) return;
      // Escape closes one layer. An inner layer that consumed the key (the attachment lightbox's CDK
      // dialog, an editor suggestion menu) prevents its default before it bubbles here; closing the
      // card too would dismiss two layers with one press. CDK marks the event even when focus never
      // moved into the dialog, so this does not depend on where the keypress originated.
      if (event.defaultPrevented) return;
      const anyPopoverOpen = this.moveToListOpen() || this.memberPickerOpen() || this.checklistTemplatePickerOpen() || this.checklistItemAssigneePickerId() || this.checklistItemDueDatePickerId() || this.bulkChecklistAssigneePickerId() || this.bulkChecklistDueDatePickerId() || this.labelPickerOpen() ||
        this.dueDatePickerOpen() || this.startDatePickerOpen() || this.cfPickerFieldId() || this.actionsMenuOpen() || this.copyToBoardOpen() || this.moveToBoardOpen();
      if (anyPopoverOpen) {
        this.moveToListOpen.set(false);
        this.memberPickerOpen.set(false);
        this.checklistTemplatePickerOpen.set(false);
        this.checklistItemAssigneePickerId.set(null);
        this.checklistItemDueDatePickerId.set(null);
        this.bulkChecklistAssigneePickerId.set(null);
        this.bulkChecklistDueDatePickerId.set(null);
        this.labelPickerOpen.set(false);
        this.dueDatePickerOpen.set(false);
        this.startDatePickerOpen.set(false);
        this.cfPickerFieldId.set(null);
        this.actionsMenuOpen.set(false);
        this.copyToBoardOpen.set(false);
        this.moveToBoardOpen.set(false);
      } else if (this.openChecklistItemId()) {
        this.closeChecklistItemDetail();
      } else {
        this.requestClose();
      }
      return;
    }

    if (event.key !== "Tab" || event.defaultPrevented) return;

    const panel = this.panel()?.nativeElement;
    if (!panel || this.closing()) return;
    if (!this.shortcuts.isDialogActive(panel, event.target)) return;

    const focusable = this.focusableElements(panel);
    if (!focusable.length) {
      event.preventDefault();
      panel.focus();
      return;
    }

    const active = document.activeElement;
    const currentIndex = active instanceof HTMLElement ? focusable.indexOf(active) : -1;
    const nextIndex = event.shiftKey
      ? currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1
      : currentIndex === -1 || currentIndex === focusable.length - 1 ? 0 : currentIndex + 1;

    event.preventDefault();
    focusable[nextIndex]?.focus();
  }

  private focusableElements(root: HTMLElement): HTMLElement[] {
    const selector = [
      "a[href]",
      "button:not([disabled])",
      "input:not([disabled])",
      "select:not([disabled])",
      "textarea:not([disabled])",
      "[tabindex]:not([tabindex='-1'])",
    ].join(",");

    return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      if (el.getAttribute("aria-hidden") === "true") return false;
      const style = getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none";
    });
  }

  /**
   * Labels are workspace-scoped and the API only lets workspace admins create them, so the label
   * picker offers "Create label …" to exactly those viewers (and only while the card is editable).
   */
  readonly canCreateLabels = computed(() => this.canEdit() && this.state.viewerIsWorkspaceAdmin());

  /** Create a workspace label from the picker's search text, then apply it as if it had been picked. */
  async createLabel(name: string) {
    if (!this.canCreateLabels()) return;
    const label = await this.api.post<WireCardLabel>(`/workspaces/${this.card().workspaceId}/card-labels`, { name });
    // Add it locally before assigning: the card-labels echo for an id BoardState has not seen yet
    // forces a full board resync, and the cardLabel:created echo is not guaranteed to land first.
    // The socket handler replaces by id, so the echo that follows is a no-op.
    this.state.cardLabels.update((labels) => [...labels.filter((l) => l.id !== label.id), label]);
    await this.toggleLabel(label.id);
  }

  async toggleLabel(labelId: string) {
    if (!this.canEdit()) return;
    const current = this.cardLabelIds();
    const next = current.includes(labelId)
      ? current.filter((id) => id !== labelId)
      : [...current, labelId];
    await this.api.put(`/cards/${this.card().id}/labels`, { labelIds: next });
  }

  /**
   * Clicking an assignee opens their profile card, where editors find "Unassign". Unassigning used to
   * be the avatar's own click, so a tap meant to see who someone is silently removed them instead.
   */
  readonly assigneeProfileActions = computed(() => {
    const actions = new Map<string, readonly UserProfileAction[]>();
    if (!this.canEdit()) return actions;
    for (const userId of this.assigneeIds()) {
      actions.set(userId, [{ id: "unassign", label: $localize`:Profile card action - remove this person from the card:Unassign`, icon: "user-minus", tone: "danger", run: () => this.toggleAssignee(userId) }]);
    }
    return actions;
  });

  assignedMembers(): WireBoardMemberUser[] {
    const ids = this.assigneeIds();
    if (ids.length === 0) return [];
    return this.members().filter((m) => ids.includes(m.userId));
  }

  initialFor(name: string): string {
    return (name || "?").charAt(0).toUpperCase();
  }

  toggleMemberPicker(e: MouseEvent) {
    e.stopPropagation();
    this.memberPickerOpen.update((v) => !v);
  }

  toggleLabelPicker(e: MouseEvent) {
    e.stopPropagation();
    this.labelPickerOpen.update((v) => !v);
  }

  assignedLabels() {
    const ids = this.cardLabelIds();
    if (ids.length === 0) return [];
    return this.cardLabels().filter((l) => ids.includes(l.id));
  }

  readonly isOverdue = isOverdue;
  readonly formatDueDate = formatDueDate;

  toggleDueDatePicker(e: MouseEvent) {
    e.stopPropagation();
    this.dueDatePickerOpen.update((v) => !v);
  }

  async setDueDate(dateStr: string, slot: DueDateSlotSelection = "anyTime") {
    if (!this.canEdit()) return;
    const dueDateLocalDate = dateStr || null;
    const card = await this.api.patch<WireCard>(`/cards/${this.card().id}`, {
      dueDateLocalDate,
      dueDateSlot: dueDateLocalDate ? slot : null,
    });
    this.state.updateCard(card);
    if (!dueDateLocalDate) this.dueDatePickerOpen.set(false);
  }

  dueDateInputValue(): string {
    return dueDateInputValue(this.card().dueDateLocalDate);
  }

  dueDateSlot(): DueDateSlotSelection {
    return dueDateSlotFor(this.card().dueDateSlot);
  }

  hasDueDate(): boolean {
    return Boolean(this.card().dueDateLocalDate);
  }

  dueDateText(): string {
    const card = this.card();
    return formatDueDate(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  dueDateOverdue(): boolean {
    const card = this.card();
    return !card.archivedAt && !card.completedAt && isOverdue(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  dueDateDueSoon(): boolean {
    const card = this.card();
    return !card.archivedAt && !card.completedAt && isDueSoon(card.dueDateLocalDate, card.dueDateSlot, card.dueDateTimezone);
  }

  toggleStartDatePicker(e: MouseEvent) {
    e.stopPropagation();
    this.startDatePickerOpen.update((v) => !v);
  }

  /**
   * The planned start is date-only (no slot): it marks where the card's Timeline bar begins. The API
   * rejects a start after the due date with a 400 and clamps the start when the due date moves
   * before it, so the due-date path needs no guard of its own.
   */
  async setStartDate(dateStr: string) {
    if (!this.canEdit()) return;
    const startDateLocalDate = dateStr || null;
    try {
      const card = await this.api.patch<WireCard>(`/cards/${this.card().id}`, { startDateLocalDate });
      this.state.updateCard(card);
    } catch (error) {
      const message = error instanceof ApiError ? (error.body as { message?: unknown } | null)?.message : null;
      this.toasts.error(typeof message === "string" && message.trim() ? message : $localize`:Toast when saving a card's start date fails:Couldn't save the start date.`);
      return;
    }
    if (!startDateLocalDate) this.startDatePickerOpen.set(false);
  }

  startDateInputValue(): string {
    return dueDateInputValue(this.card().startDateLocalDate);
  }

  /** Start dates belong to the Timeline, which the workspace can switch off. */
  readonly timelineEnabled = computed(() => this.state.timelineEnabled());

  hasStartDate(): boolean {
    return Boolean(this.card().startDateLocalDate);
  }

  startDateText(): string {
    const start = this.card().startDateLocalDate;
    return start ? formatDate(start, "short") : "";
  }

  /** "5 working days" once both ends of the planned bar exist; the Timeline measures bars the same way. */
  durationHint(): string {
    const card = this.card();
    if (!card.startDateLocalDate || !card.dueDateLocalDate) return "";
    const days = barDurationDays(plannedBar(card));
    return icu($localize`:Hint beside a card's start and due dates - working-day length of the planned bar:{days, plural, one {# working day} other {# working days}}`, { days });
  }

  async toggleAssignee(userId: string) {
    if (!this.canEdit()) return;
    const assignableIds = new Set(this.members().filter((member) => member.role !== "observer").map((member) => member.userId));
    const current = this.assigneeIds().filter((id) => assignableIds.has(id));
    const next = current.includes(userId)
      ? current.filter((id) => id !== userId)
      : [...current, userId];
    this.state.setCardAssignees(this.card().id, next);
    try {
      await this.api.put(`/cards/${this.card().id}/assignees`, { userIds: next });
    } catch (e) {
      this.state.setCardAssignees(this.card().id, current);
      throw e;
    }
  }

  async onAttachmentSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    await this.uploadAttachmentFiles(files);
  }

  onDocumentAttachmentDragOver(event: DragEvent) {
    if (!this.canEdit()) return;
    this.onAttachmentDragOver(event);
  }

  async onDocumentAttachmentDrop(event: DragEvent) {
    if (!this.canEdit()) return;
    await this.onAttachmentDrop(event);
  }

  private readonly handleAttachmentDragCapture = (event: DragEvent) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    if (!this.canEdit() || !this.isDragInsidePanel(event) || isEditorDropTarget(event.target) || isEditablePasteTarget(event.target)) {
      this.attachmentDragActive.set(false);
    }
  };

  private readonly handleDocumentClick = (event: MouseEvent) => this.onDocumentClick(event);
  private readonly handleDocumentKeydown = (event: KeyboardEvent) => this.onDocumentKeydown(event);
  private readonly handleDocumentAttachmentDragOver = (event: DragEvent) => this.onDocumentAttachmentDragOver(event);
  private readonly handleDocumentAttachmentDrop = (event: DragEvent) => void this.onDocumentAttachmentDrop(event);

  onAttachmentDragEnter(event: DragEvent) {
    if (!this.shouldHandleAttachmentDrag(event)) return;
    event.preventDefault();
    this.attachmentDragActive.set(!this.uploadingAttachment());
  }

  onAttachmentDragOver(event: DragEvent) {
    if (!this.shouldHandleAttachmentDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (!this.uploadingAttachment()) this.attachmentDragActive.set(true);
  }

  onAttachmentDragLeave(event: DragEvent) {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    const current = this.panel()?.nativeElement ?? event.currentTarget as Node | null;
    const related = event.relatedTarget as Node | null;
    if (!current || !related || !current.contains(related)) {
      this.attachmentDragActive.set(false);
    }
  }

  async onAttachmentDrop(event: DragEvent) {
    if (!this.shouldHandleAttachmentDrag(event)) return;
    event.preventDefault();
    this.attachmentDragActive.set(false);
    await this.uploadAttachmentFiles(Array.from(event.dataTransfer?.files ?? []));
  }

  async onCardDetailPaste(event: ClipboardEvent) {
    if (event.defaultPrevented || !this.canEdit() || isEditablePasteTarget(event.target)) return;

    const files = clipboardAttachmentFiles(event.clipboardData);
    if (files.length === 0) return;

    event.preventDefault();
    await this.uploadAttachmentFiles(files);
  }

  private shouldHandleAttachmentDrag(event: DragEvent): boolean {
    if (event.defaultPrevented || !hasDraggedFiles(event.dataTransfer)) return false;
    if (!this.isDragInsidePanel(event)) {
      this.attachmentDragActive.set(false);
      return false;
    }
    if (isEditorDropTarget(event.target) || isEditablePasteTarget(event.target)) {
      this.attachmentDragActive.set(false);
      return false;
    }
    return true;
  }

  private isDragInsidePanel(event: DragEvent): boolean {
    const panel = this.panel()?.nativeElement;
    if (!panel) return false;
    const target = dragTargetElement(event);
    return Boolean(target && panel.contains(target));
  }

  private async uploadAttachmentFiles(files: File[]) {
    if (!this.canEdit() || files.length === 0) return;
    // Validation, per-file progress, retry, and error formatting all live in the queue; the new
    // attachment lands in attachments() via the card:attachment:created realtime event.
    this.uploads.add(files);
  }

  async setCover(attachmentId: string) {
    if (!this.canEdit()) return;
    const isCurrent = this.card().coverAttachmentId === attachmentId;
    await this.api.patch(`/cards/${this.card().id}/cover`, { attachmentId: isCurrent ? null : attachmentId });
  }

  async confirmDeleteAttachment(attachmentId: string, fileName: string) {
    if (!this.canEdit()) return;
    const cardId = this.card().id;
    const setHidden = (hidden: boolean) => this.pendingDeletedAttachmentIds.update((ids) => {
      const next = new Set(ids);
      if (hidden) next.add(attachmentId); else next.delete(attachmentId);
      return next;
    });
    // Undo instead of confirm: hide now, DELETE only once the toast is gone. The row comes back if
    // the user undoes or the request fails; on success the realtime attachment:deleted event drops it
    // from the store and the local hide becomes redundant.
    setHidden(true);
    this.toasts.undoable({
      message: $localize`:Toast after deleting an attachment:"${fileName}:fileName:" deleted.`,
      icon: "trash",
      undo: () => setHidden(false),
      commit: async () => {
        try {
          await this.api.delete(`/cards/${cardId}/attachments/${attachmentId}`);
        } catch {
          setHidden(false);
          this.toasts.info($localize`Couldn't delete "${fileName}:fileName:".`, "alert-triangle");
        }
      },
    });
  }

  formatBytes(n: number): string {
    // One decimal for KB and MB ("1.5 MB", "1,5 MB"), in the viewer's number format. A no-break space
    // keeps the unit with its number when the attachment subtitle wraps on a phone ("679 / B").
    if (n < 1024) return `${BYTES_FORMAT.format(n)}\u00a0B`;
    if (n < 1024 * 1024) return `${SIZE_FORMAT.format(n / 1024)}\u00a0KB`;
    return `${SIZE_FORMAT.format(n / 1024 / 1024)}\u00a0MB`;
  }

  /** A date custom field holds a YYYY-MM-DD day; show it in the viewer's date format. */
  formatFieldDate(value: string): string {
    return formatDate(value, "medium") || value;
  }

  isImageMime(mime: string): boolean {
    return mime.startsWith("image/");
  }

  isVideoMime(mime: string): boolean {
    return mime.startsWith("video/");
  }

  isAudioMime(mime: string): boolean {
    return mime.startsWith("audio/");
  }

  // Thumbnail URL for an image attachment, or null when its signed token has
  // expired (e.g. from a restored offline snapshot). A null result shows a
  // placeholder icon instead of firing a guaranteed 404; the live card fetch
  // re-signs the attachment URLs shortly after.
  attachmentThumbUrl(attachment: CardAttachmentRow): string | null {
    return visibleSignedMediaUrl(attachment.thumbnailUrl ?? attachment.url);
  }

  async downloadAttachment(url: string, fileName: string) {
    await this.mediaDownloads.download(url, fileName);
  }

  async setArchived(archived: boolean) {
    // Gate on canArchive (role + online, archive-agnostic) not canEdit: canEdit is false for an
    // already-archived card, but unarchiving must still work. Both are blocked while offline.
    if (!this.canArchive() || this.archiving()) return;
    this.archiving.set(true);
    try {
      const cardId = this.card().id;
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

  formatFeedTime(createdAt: string | Date): string {
    return formatFeedTime(createdAt);
  }

}
