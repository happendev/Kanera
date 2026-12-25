import { CdkTrapFocus } from "@angular/cdk/a11y";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { NgTemplateOutlet } from "@angular/common";
import type { ElementRef } from "@angular/core";
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
  ViewEncapsulation,
} from "@angular/core";
import { Router } from "@angular/router";
import { cardPath } from "@kanera/shared/card-links";
import type {
  CardLinkedItemsResponse,
  CardMirrorStatus,
  CardRelationCard,
  CardRelationsResponse,
  LinkedInternalSummary,
} from "@kanera/shared/dto";
import {
  expandWireCard,
  SERVER_EVENTS,
  type CardAttachmentRow,
  type ServerToClientEvents,
  type WireAgentRun,
  type WireBoardMemberUser,
  type WireCard,
  type WireCardChecklist,
  type WireCardDetail,
  type WireCardLabel,
  type WireCardSummary,
} from "@kanera/shared/events";
import type { CardCustomFieldValue, CardLabel } from "@kanera/shared/schema";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { EditorDrafts } from "../../core/browser/editor-drafts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { KeyboardShortcutsService } from "../../core/keyboard/keyboard-shortcuts.service";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { registerSocketHandlers } from "../../core/realtime/socket-handlers";
import { SocketService } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { AttachmentUploadQueue } from "../../shared/attachments/attachment-upload-queue.service";
import { AvatarComponent } from "../../shared/avatar.component";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { formatDateTime } from "../../shared/date-format";
import { DraftBannerComponent } from "../../shared/draft-banner.component";
import { EmptyStateComponent } from "../../shared/empty-state.component";
import { EditorPendingComponent } from "./editor-pending.component";
import { SegmentedComponent } from "../../shared/segmented.component";
import { ToastService } from "../../shared/toast.service";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { BoardMirrorsService } from "../board-mirrors/board-mirrors.service";
import { BoardState, type AnyCustomField } from "./board-state";
import { AgentRunCardComponent } from "./agent-run-card.component";
import { openRuns } from "./agent-run-view";
import { CardActivityComponent } from "./card-activity.component";
import { CardDetailAttachmentsComponent } from "./card-detail-attachments.component";
import { CardDetailAttachmentsService } from "./card-detail-attachments.service";
import { CardDetailChecklistItemDrawerService } from "./card-detail-checklist-item-drawer.service";
import { CardDetailChecklistsComponent } from "./card-detail-checklists.component";
import { CardDetailChecklistsService } from "./card-detail-checklists.service";
import { CardDetailDescriptionComponent } from "./card-detail-description.component";
import { CardDetailFieldsComponent } from "./card-detail-fields.component";
import { CardDetailFieldsService } from "./card-detail-fields.service";
import { CardDetailHeaderComponent } from "./card-detail-header.component";
import { CardDetailLayoutService } from "./card-detail-layout.service";
import { CardDetailMetadataComponent } from "./card-detail-metadata.component";
import { CardDetailMetadataService } from "./card-detail-metadata.service";
import { CardDetailPersistence } from "./card-detail-persistence.service";
import { CardDetailRequest } from "./card-detail-request";
import {
  CARD_DETAIL_LABELS,
  CARD_DETAIL_TAB_OPTIONS,
  computeDependencyChips,
  focusableElements,
} from "./card-detail-text.util";
import { createCardDetailViewModel } from "./card-detail-view-model";
import { CardGitHubPullsComponent } from "./card-github-pulls.component";
import { isPlainPrimaryClick } from "./card-navigation.util";
import { CardRelationsComponent } from "./card-relations.component";
import { DatePickerPopover } from "./date-picker.popover";
import { DescriptionEditorComponent } from "./description-editor.component";
import { DescriptionViewerComponent } from "./description-viewer.component";
import { MemberPickerPopover } from "./member-picker.popover";
import { GlyphColorPipe } from "../../shared/glyph-color";

@Component({
  selector: "k-card-detail",
  standalone: true,
  imports: [GlyphColorPipe,
    AgentRunCardComponent,
    SegmentedComponent,
    CardDetailAttachmentsComponent,
    CardDetailChecklistsComponent,
    CardDetailFieldsComponent,
    CardDetailDescriptionComponent,
    CardDetailMetadataComponent,
    CardDetailHeaderComponent,
    CdkTrapFocus,
    EditorPendingComponent,
    EmptyStateComponent,
    CardGitHubPullsComponent,
    CardRelationsComponent,
    NgTemplateOutlet,
    CdkScrollable,
    AvatarComponent,
    MemberPickerPopover,
    DatePickerPopover,
    CardActivityComponent,
    DraftBannerComponent,
    DescriptionEditorComponent,
    DescriptionViewerComponent,
    TooltipDirective,
  ],
  // Component-scoped so each open card has its own upload queue, persistence, and domain services.
  providers: [
    AttachmentUploadQueue,
    CardDetailPersistence,
    CardDetailAttachmentsService,
    CardDetailFieldsService,
    CardDetailChecklistsService,
    CardDetailChecklistItemDrawerService,
    CardDetailMetadataService,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./card-detail.component.html",
  styleUrl: "./card-detail.component.scss",
  encapsulation: ViewEncapsulation.None,
  host: { class: "card-detail-root" },
})
export class CardDetailComponent {
  private readonly injector = inject(Injector);
  private readonly activitySection = viewChild(CardActivityComponent);
  private readonly checklistsSection = viewChild(CardDetailChecklistsComponent);
  private readonly descriptionSection = viewChild(CardDetailDescriptionComponent);
  private readonly headerSection = viewChild(CardDetailHeaderComponent);
  private readonly toasts = inject(ToastService);
  private readonly api = inject(ApiClient);
  private readonly detailRequest = new CardDetailRequest(this.api);
  private readonly auth = inject(AuthService);
  private readonly editorDrafts = inject(EditorDrafts);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly unsavedDraftSource = Symbol("card-description-draft");
  private readonly persistence = inject(CardDetailPersistence);
  private readonly offlineCache = inject(OfflineCacheService);
  private readonly sockets = inject(SocketService);
  private readonly state = inject(BoardState);
  private readonly router = inject(Router);
  private readonly layout = inject(CardDetailLayoutService);
  private readonly workspaces = inject(WorkspaceService);
  private readonly notifications = inject(NotificationsService);
  private readonly mirrors = inject(BoardMirrorsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly shortcuts = inject(KeyboardShortcutsService);

  readonly attachmentsService = inject(CardDetailAttachmentsService);
  readonly fieldsService = inject(CardDetailFieldsService);
  readonly checklistsService = inject(CardDetailChecklistsService);
  readonly itemDrawerService = inject(CardDetailChecklistItemDrawerService);
  readonly metadataService = inject(CardDetailMetadataService);

  readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;
  readonly imageLightbox = this.attachmentsService.imageLightbox;

  // ── Inputs & Outputs ──────────────────────────────────────────────────────
  readonly card = input.required<WireCard | WireCardSummary>();
  readonly boardId = input.required<string>();
  readonly customFields = input<AnyCustomField[]>([]);
  readonly customFieldValues = input<CardCustomFieldValue[]>([]);
  readonly cardLabels = input<(CardLabel | WireCardLabel)[]>([]);
  readonly cardLabelIds = input<string[]>([]);
  readonly members = input<WireBoardMemberUser[]>([]);
  readonly assigneeIds = input<string[]>([]);
  readonly attachments = input<CardAttachmentRow[]>([]);
  readonly lightboxAttachmentId = input<string | null | undefined>();
  readonly checklists = input<WireCardChecklist[]>([]);
  readonly appliedChecklistTemplateIds = input<string[]>([]);
  readonly linkedNotes = input<LinkedInternalSummary[]>([]);
  readonly close = output<void>();
  readonly checklistCreated = output<WireCardChecklist>();

  // ── Layout, permissions & shared presentation ─────────────────────────────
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
  readonly labels = CARD_DETAIL_LABELS;
  readonly tabOptions = CARD_DETAIL_TAB_OPTIONS;
  readonly currentUserId = computed(() => this.auth.user()?.id);
  readonly cardId = computed(() => this.card().id);
  readonly coverAttachmentId = computed(() => this.card().coverAttachmentId);
  readonly dueDateLocalDate = computed(() => this.card().dueDateLocalDate);
  readonly workspaceId = computed(() => this.workspaces.workspaceIdForBoard(this.boardId()));
  // Labels the card's source board so users on cross-board views know where it lives;
  // resolves for any registered board, not just the route-scoped one in BoardState.
  readonly boardSummary = computed(() => this.workspaces.boardSummaryFor(this.boardId()));
  // Indexed lookups keep custom-field and checklist rendering linear. These sections can contain
  // many rows, and their previous template helpers repeatedly scanned the same input arrays.
  readonly membersById = computed(() => new Map(this.members().map((member) => [member.userId, member])));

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

  /**
   * The rich-text editor (TipTap, ProseMirror, markdown-it and the emoji catalog) is the app's
   * largest chunk, so every editor in card detail sits in an `@defer` block and opening a card no
   * longer waits for it. Fetching and evaluating it once the panel is idle keeps the first edit or
   * comment instant; the service worker already caches it for offline use.
   */
  private warmEditorWhenIdle(): void {
    afterNextRender(() => {
      const warm = () => { void import("./description-editor.component").catch(() => undefined); };
      if (typeof window.requestIdleCallback === "function") {
        const id = window.requestIdleCallback(warm, { timeout: 5_000 });
        this.destroyRef.onDestroy(() => window.cancelIdleCallback(id));
      } else {
        const timer = setTimeout(warm, 1_000);
        this.destroyRef.onDestroy(() => clearTimeout(timer));
      }
    });
  }

  // ── View children ─────────────────────────────────────────────────────────
  readonly panel = viewChild<ElementRef<HTMLElement>>("panel");
  readonly titleInput = computed(() => this.headerSection()?.titleInput());
  readonly detailScroller = viewChild<ElementRef<HTMLElement>>("detailScroller");
  readonly descriptionEditor = computed(() => this.descriptionSection()?.descriptionEditor());
  readonly checklistItemDescriptionEditor = viewChild<DescriptionEditorComponent>("checklistItemDescriptionEditor");
  readonly descViewerInner = computed(() => this.descriptionSection()?.descViewerInner());
  readonly addItemInput = computed(() => this.checklistsSection()?.addItemInput());
  readonly checklistTitleInput = computed(() => this.checklistsSection()?.checklistTitleInput());
  readonly checklistItemInput = computed(() => this.checklistsSection()?.checklistItemInput());
  readonly checklistItemPanelTitleInput = viewChild<ElementRef<HTMLInputElement>>("checklistItemPanelTitleInput");
  readonly checklistList = computed(() => this.checklistsSection()!.checklistList());

  // ── Title, description, tabs & detail load lifecycle ──────────────────────
  readonly draftTitle = signal("");
  readonly editingTitle = signal(false);
  readonly draftDescription = signal("");
  readonly editingDescription = signal(false);
  readonly editorInitialValue = signal("");
  readonly recoveredDescriptionDraft = signal(false);
  readonly descriptionExpanded = signal(false);
  readonly descriptionOverflows = signal(false);
  readonly activeTab = signal<"detail" | "comments">("detail");
  readonly wideLayout = signal(false);
  readonly shouldRenderActivity = computed(() => this.wideLayout() || this.activeTab() === "comments");
  readonly closing = signal(false);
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
  /**
   * Board summaries carry no description, so until detail loads the real one is unknown, not
   * empty. The editor reads its value only once, when created, so editing from an unknown
   * description would start blank and a save would replace the real text.
   */
  readonly descriptionKnown = computed(() => this.hasDetail() || "description" in this.card());
  // Render the body once we already have detail or the initial fetch has settled (success or error).
  readonly detailReady = computed(() => this.hasDetail() || !this.detailLoading());

  // ── Relations & live agent runs ───────────────────────────────────────────
  // Relations live on the card detail in BoardState (both hosts provide one) and are re-read on
  // card:links:changed, so they need no input of their own.
  readonly relations = computed(() => this.state.detailForCard(this.card().id)?.relations ?? []);
  readonly hiddenBlockerCount = computed(() => this.state.detailForCard(this.card().id)?.hiddenBlockerCount ?? 0);
  readonly dependencyChips = computed(() => computeDependencyChips(this.card(), this.relations(), this.hiddenBlockerCount()));
  readonly cardClosed = computed(() => !!(this.card().completedAt || this.card().archivedAt));
  // Runs live on BoardState (the tile chip reads them too); detail projects only the open ones.
  // Finished, failed and cancelled runs are history, and history belongs in the activity feed (the
  // agentRun:ended row), not in a second list above the fields.
  readonly openAgentRuns = computed(() => openRuns(this.state.agentRunsForCard(this.card().id), this.cardClosed()));
  // Held until the activity pane exists: in the tab layout it only renders once its tab is opened.
  private readonly requestedRunId = signal<string | null>(null);

  showAgentRun(runId: string) {
    this.activeTab.set("comments");
    this.requestedRunId.set(runId);
  }

  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  private openedInitialLightboxFor: string | null = null;
  private detailLoadSeq = 0;
  private mirrorLoadSeq = 0;
  private linkedItemsLoadSeq = 0;
  private relationsLoadSeq = 0;
  private linkedRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private linkedRefreshCardId: string | null = null;
  private linkedRefreshRelations = false;
  private cancelDetailRead: (() => void) | undefined;
  private detailRefresh: { cardId: string; promise: Promise<void> } | undefined;

  readonly viewModel: ReturnType<typeof createCardDetailViewModel>;

  private readonly handleAttachmentDragCapture = (event: DragEvent) => this.attachmentsService.handleAttachmentDragCapture(event);
  private readonly handleDocumentClick = (event: MouseEvent) => this.onDocumentClick(event);
  private readonly handleDocumentKeydown = (event: KeyboardEvent) => this.onDocumentKeydown(event);
  private readonly handleDocumentAttachmentDragOver = (event: DragEvent) => this.attachmentsService.onDocumentAttachmentDragOver(event);
  private readonly handleDocumentAttachmentDrop = (event: DragEvent) => void this.attachmentsService.onDocumentAttachmentDrop(event);

  constructor() {
    this.warmEditorWhenIdle();
    this.attachmentsService.attach({
      card: this.card,
      canEdit: this.canEdit,
      attachments: this.attachments,
      panel: this.panel,
    });
    this.fieldsService.attach({
      card: this.card,
      canEdit: this.canEdit,
      customFields: this.customFields,
      customFieldValues: this.customFieldValues,
      members: this.members,
    });
    this.itemDrawerService.attach({
      card: this.card,
      canEdit: this.canEdit,
      currentUserId: this.currentUserId,
      checklists: this.checklists,
      checklistItemDescriptionEditor: this.checklistItemDescriptionEditor,
      onDrawerClosed: () => this.checklistsService.onItemDrawerClosed(),
      onItemRemoved: () => this.checklistsService.onDrawerItemRemoved(),
    });
    this.checklistsService.attach({
      card: this.card,
      cardId: this.cardId,
      canEdit: this.canEdit,
      checklists: this.checklists,
      appliedChecklistTemplateIds: this.appliedChecklistTemplateIds,
      membersById: this.membersById,
      panel: this.panel,
      detailScroller: this.detailScroller,
      addItemInput: this.addItemInput,
      openChecklistItemId: this.itemDrawerService.openChecklistItemId,
      openChecklistItemDetail: (item) => this.itemDrawerService.openChecklistItemDetail(item),
      closeRemovedChecklistItem: (item) => this.itemDrawerService.closeRemovedChecklistItem(item),
      emitChecklistCreated: (checklist) => this.checklistCreated.emit(checklist),
    });
    this.metadataService.attach({
      card: this.card,
      canEdit: this.canEdit,
      canArchive: this.canArchive,
      members: this.members,
      assigneeIds: this.assigneeIds,
      cardLabels: this.cardLabels,
      cardLabelIds: this.cardLabelIds,
      checklists: this.checklists,
      panel: this.panel,
      emitClose: () => this.close.emit(),
    });

    this.viewModel = createCardDetailViewModel(this);

    let lastDetail: WireCardDetail | null = null;
    effect(() => {
      const runId = this.requestedRunId();
      const activity = this.activitySection();
      if (!runId || !activity) return;
      this.requestedRunId.set(null);
      // A pane that has just been created still resets its own filter to All in this pass.
      afterNextRender(() => activity.showRun(runId), { injector: this.injector });
    });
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
      { keys: "a", label: $localize`:Keyboard shortcut description:Assign members`, when: editable, run: () => this.metadataService.memberPickerOpen.update((v) => !v) },
      { keys: "l", label: $localize`:Keyboard shortcut description:Edit labels`, when: editable, run: () => this.metadataService.labelPickerOpen.update((v) => !v) },
      { keys: "d", label: $localize`:Keyboard shortcut description:Set due date`, when: editable, run: () => this.metadataService.dueDatePickerOpen.update((v) => !v) },
      // "s" is taken by watch, so the planned start sits on the shifted due-date key.
      { keys: "shift+d", label: $localize`:Keyboard shortcut description:Set start date`, when: () => editable() && this.metadataService.timelineEnabled(), run: () => this.metadataService.startDatePickerOpen.update((v) => !v) },
      { keys: "m", label: $localize`:Keyboard shortcut description:Move to list`, when: editable, run: () => this.metadataService.openMoveToListFromKeyboard() },
      // ">" and "<" read as right/left and are typed the same way on every layout that has them, so
      // they match `event.key` directly; the registry also accepts US Shift+. / Shift+, reported
      // unshifted. Mod+[ / Mod+] (Back/Forward in Mac browsers) and Alt+arrows (Back/Forward on
      // Windows and Linux, word jumps in text) are avoided, and bare "[" already toggles the sidebar.
      { keys: ">", label: $localize`:Keyboard shortcut description:Move to next list`, when: editable, run: () => this.metadataService.moveToAdjacentList(1) },
      { keys: "<", label: $localize`:Keyboard shortcut description:Move to previous list`, when: editable, run: () => this.metadataService.moveToAdjacentList(-1) },
      { keys: "mod+enter", label: $localize`:Keyboard shortcut description:Mark complete or incomplete`, when: editable, run: () => void this.metadataService.toggleCompletion() },
      { keys: "s", label: $localize`:Keyboard shortcut description:Watch or unwatch card`, run: () => void this.toggleCardWatch() },
      { keys: "mod+shift+c", label: $localize`:Keyboard shortcut description:Copy card link`, run: () => void this.metadataService.copyCardLink() },
    ].map((binding) => ({ ...binding, dialog: () => this.panel()?.nativeElement })), this.destroyRef);

    effect((onCleanup) => {
      this.unsavedWork.setDirty(this.unsavedDraftSource, this.recoveredDescriptionDraft());
      onCleanup(() => this.unsavedWork.setDirty(this.unsavedDraftSource, false));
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
      if (this.linkedRefreshTimer !== null) clearTimeout(this.linkedRefreshTimer);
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
      this.attachmentsService.uploads.reset();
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
      this.checklistsService.resetForCard();
      this.itemDrawerService.resetForCard();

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
      if (this.attachmentsService.openAttachmentMedia(attachmentId)) {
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
      const inputEl = this.titleInput()?.nativeElement;
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
      }
    });

    afterRenderEffect(() => {
      // Focus add-item input when a checklist's add-item form opens
      if (this.checklistsService.addingItemChecklistId()) this.addItemInput()?.nativeElement.focus();
      if (this.checklistsService.editingChecklistId()) this.checklistTitleInput()?.nativeElement.focus();
      if (this.checklistsService.editingItemId()) {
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
      const updateWideLayout = (width: number) => this.wideLayout.set(width >= 860);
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
  }

  // ── Navigation, shell & detail loading ────────────────────────────────────
  toggleLayoutMode() { this.layout.toggle(); }

  goToBoard() {
    // On a board this is only a query-param change, so Angular keeps the route alive and the card
    // detail must guard it directly.
    if (this.router.url.split("?", 1)[0].startsWith("/b/") && !this.unsavedWork.confirmNavigation()) return;
    void this.router.navigate(["/b", this.boardId()]);
  }

  async toggleCardWatch() { await this.notifications.toggleCardWatch(this.card().id); }

  toggleReminderPopover(event: MouseEvent) {
    event.stopPropagation();
    this.reminderPopoverOpen.update((open) => !open);
  }

  toggleCardWatcherPopover(event: MouseEvent) {
    event.stopPropagation();
    this.watcherPopoverOpen.update((open) => !open);
  }

  scrollToDependencies() {
    this.detailScroller()?.nativeElement.querySelector("k-card-relations")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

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
    void this.api.get<{ runs: WireAgentRun[] }>(`/cards/${cardId}/agent-runs?includeEnded=true`)
      .then((payload) => { if (cardId === this.cardId()) this.state.mergeAgentRuns(payload.runs); })
      .catch(() => undefined);
  }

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

  // ── Title & description editing ───────────────────────────────────────────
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

  cancelTitle() { this.editingTitle.set(false); }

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

  startEditDescription() {
    if (!this.canEdit() || !this.descriptionKnown()) return;
    const recovered = this.editorDrafts.load(this.currentUserId(), "card-description", this.card().id);
    this.editorInitialValue.set(recovered?.markdown ?? this.draftDescription());
    this.recoveredDescriptionDraft.set(Boolean(recovered));
    this.editingDescription.set(true);
  }

  cancelEditDescription() { this.discardDescriptionDraft(); }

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
    const current = () => !this.destroyRef.destroyed && this.card().id === cardId && this.descriptionEditor() === editor;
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

  // ── Document click, Escape & focus trap ───────────────────────────────────
  onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    this.checklistsService.handleDocumentClick(target);
    this.metadataService.handleDocumentClick(target);
    if (!target?.closest(".cf-picker-wrap")) this.fieldsService.cfPickerFieldId.set(null);
  }

  onDocumentKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      // Escape closes one layer. An inner layer that consumed the key (the attachment lightbox's CDK
      // dialog, an editor suggestion menu) prevents its default before it bubbles here; closing the
      // card too would dismiss two layers with one press. CDK marks the event even when focus never
      // moved into the dialog, so this does not depend on where the keypress originated.
      if (this.closing() || event.defaultPrevented) return;
      const anyPopoverOpen = this.metadataService.hasOpenPopover()
        || this.checklistsService.hasOpenPopover()
        || Boolean(this.fieldsService.cfPickerFieldId());
      if (anyPopoverOpen) {
        this.metadataService.closePopovers();
        this.checklistsService.closePopovers();
        this.fieldsService.cfPickerFieldId.set(null);
      } else if (this.itemDrawerService.openChecklistItemId()) {
        this.itemDrawerService.closeChecklistItemDetail();
      } else {
        this.requestClose();
      }
      return;
    }

    if (event.key !== "Tab" || event.defaultPrevented) return;
    const panel = this.panel()?.nativeElement;
    if (!panel || this.closing()) return;
    if (!this.shortcuts.isDialogActive(panel, event.target)) return;

    const focusable = focusableElements(panel);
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
}
