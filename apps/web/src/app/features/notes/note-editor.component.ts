import { EmptyStateComponent } from "../../shared/empty-state.component";
import type {
  ElementRef,
  OnDestroy} from "@angular/core";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import { ALLOWED_ATTACHMENT_EXTENSIONS, ALLOWED_ATTACHMENT_MIME } from "@kanera/shared/attachments";
import { Router } from "@angular/router";
import { cardPath } from "@kanera/shared/card-links";
import { SERVER_EVENTS, type NoteAttachmentRow, type ServerToClientEvents, type WireBoardMemberUser, type WireNote, type WireNoteLock } from "@kanera/shared/events";
import type { BacklinkSummary, NoteBacklinksResponse } from "@kanera/shared/dto";
import type { ColorToken } from "@kanera/shared/colors";
import { AuthService } from "../../core/auth/auth.service";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { ToastService } from "../../shared/toast.service";
import { EditorDrafts, type EditorDraft } from "../../core/browser/editor-drafts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { MediaDownloadService } from "../../core/media/media-download.service";
import { visibleSignedMediaUrl } from "../../core/media/signed-media-url";
import { registerSocketHandlers } from "../../core/realtime/socket-handlers";
import { SocketService } from "../../core/realtime/socket.service";
import { AvatarComponent } from "../../shared/avatar.component";
import { attachmentIconClass } from "../../shared/attachment-icons";
import { attachmentPreviewType, type AttachmentPreviewType } from "../../shared/attachment-preview";
import { AttachmentUploadListComponent } from "../../shared/attachments/attachment-upload-list.component";
import { AttachmentUploadQueue } from "../../shared/attachments/attachment-upload-queue.service";
import { DraftBannerComponent } from "../../shared/draft-banner.component";
import { IconPickerComponent } from "../../shared/icon-picker.component";
import { ColorPickerComponent } from "../../shared/color-picker.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { DescriptionEditorComponent, type EditorSaveEvent } from "../board/description-editor.component";
import { DescriptionViewerComponent } from "../board/description-viewer.component";
import { isPlainPrimaryClick } from "../board/card-navigation.util";
import { ImageLightboxService } from "../board/image-lightbox.service";
import type { ImageLightboxItem } from "../board/image-lightbox.component";
import { NotesState } from "./notes.service";
import { formatDateTime } from "../../shared/date-format";
import { icu } from "../../core/i18n/icu";
import { appLocale } from "../../core/i18n/locale";
import { viewerTimeZone } from "../../shared/day-key.util";
import { clipboardAttachmentFiles, dragTargetElement, fileDragActiveSignal, hasDraggedFiles, isEditablePasteTarget, isEditorDropTarget } from "../../shared/attachments/file-transfer";
import { openAttachmentPreview, toLightboxAttachments } from "../../shared/attachments/attachment-lightbox";
import { GlyphColorPipe } from "../../shared/glyph-color";

const LOCK_HEARTBEAT_MS = 30_000; // 30 seconds
const OFFLINE_DRAFT_MESSAGE = $localize`:Error banner when a note edit is interrupted by going offline:You're offline - your draft was preserved. Reconnect before editing notes.`;
const OFFLINE_DRAFT_MESSAGES = new Set([
  OFFLINE_DRAFT_MESSAGE,
  // Same message as the shared draft banner's offline text, so both clear on reconnect.
  $localize`Saved as draft. Reconnect to publish.`,
]);
const SOMEONE = $localize`:Fallback name for an unknown person editing a note:Someone`;
const UNTITLED = $localize`:Fallback title for a note without one:Untitled`;
const OFFLINE_PAUSED = $localize`:Tooltip on a disabled control while offline:You're offline - changes are paused`;
const DRAFT_TAKEN = $localize`:Error banner on a note:Someone else started editing this note. Your draft was preserved.`;
const DRAFT_STALE = $localize`:Error banner on a note:This note changed since you started editing. Your draft was preserved.`;
const SESSION_EXPIRED = $localize`:Error banner on a note when the sign-in session expired:Your session expired. Refresh the page and sign in again.`;
const SIZE_FORMAT_OPTIONS: Intl.NumberFormatOptions = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
@Component({
  selector: "k-note-editor",
  standalone: true,
  imports: [GlyphColorPipe, EmptyStateComponent, DescriptionEditorComponent, DescriptionViewerComponent, DraftBannerComponent, IconPickerComponent, ColorPickerComponent, TooltipDirective, AttachmentUploadListComponent, AvatarComponent],
  // Component-scoped so each open note has its own upload queue.
  providers: [AttachmentUploadQueue],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "(document:visibilitychange)": "onVisibilityChange()",
    "(document:dragover)": "onDocumentAttachmentDragOver($event)",
    "(document:drop)": "onDocumentAttachmentDrop($event)",
  },
  template: `
    @if (note(); as n) {
      <div #shell class="ne-shell" [class.is-attachment-drag-active]="attachmentDragActive()" (paste)="onNotePaste($event)">
        @if (attachmentDragActive()) {
          <div class="ne-drop-overlay" aria-hidden="true">
            <i aria-hidden="true" class="ti ti-upload"></i>
            <span i18n="Overlay shown while dragging files over a note">Drop to attach</span>
          </div>
        }
        @if (heldByOther()) {
          <div class="ne-banner">
            <i aria-hidden="true" class="ti ti-lock"></i>
            @if (activeLock(); as lock) {
              @if (visibleMediaUrl(lock.editingUserAvatarUrl); as avatarUrl) {
                <img class="ne-lock-avatar" [src]="avatarUrl" alt="" />
              }
              <span>{{ lockBannerText(lock) }}</span>
              @if (lockExpired()) {
                <button type="button" class="ne-banner-action" (click)="startBodyEdit()" i18n="Button: edit a note whose lock has expired">Edit anyway</button>
              }
            }
          </div>
        }
        @if (saveError(); as err) {
          <div class="ne-banner is-error" role="alert">
            <i aria-hidden="true" class="ti ti-alert-triangle"></i>
            <span>{{ err }}</span>
            <button type="button" class="ne-banner-dismiss" (click)="saveError.set(null)" aria-label="Dismiss" i18n-aria-label="Button label: dismiss an error banner">
              <i aria-hidden="true" class="ti ti-x"></i>
            </button>
          </div>
        }
        @if (preservedDraft()) {
          <k-draft-banner class="ne-preserved-draft-banner" mode="saved" [showEdit]="false" (discard)="discardPreservedDraft()" />
        }
        <div class="ne-scroll">
          <div class="ne-doc">
            <div class="ne-head">
              <k-icon-picker
                [value]="icon() || 'file-text'"
                [color]="color()"
                [disabled]="!canEdit() || lockedByOther()"
                [disabledTitle]="disabledTitle()"
                (valueChange)="onIconChange($event)" />
              <k-color-picker
                [value]="color()"
                (valueChange)="onColorChange($event)" />
              @if (editingTitle()) {
                <input
                  class="ne-title-input"
                  type="text"
                  placeholder="Untitled"
                  i18n-placeholder="Placeholder for a note title"
                  [value]="title()"
                  [disabled]="!canEdit() || lockedByOther() || acquiringLock()"
                  (input)="title.set($any($event.target).value)"
                  (blur)="saveTitle()"
                  (keydown.enter)="saveTitle()"
                  (keydown.escape)="cancelTitleEdit()"
                  autofocus />
              } @else {
                <h2 class="ne-title" [class.is-readonly]="!canEdit() || lockedByOther()" (click)="startTitleEdit()">{{ title() || untitledLabel }}</h2>
              }
              <button type="button" class="ne-copy-link" (click)="copyNoteLink(n); $event.stopPropagation()" aria-label="Copy note link" i18n-aria-label kTooltip="Copy note link" i18n-kTooltip>
                <i aria-hidden="true" class="ti ti-link"></i>
              </button>
            </div>
            <div class="ne-meta">
              <span class="ne-meta-chip" [class.personal]="n.scope === 'personal'" [class.team]="n.scope === 'team'">
                @if (n.scope === 'personal') {
                  <i aria-hidden="true" class="ti ti-user"></i><span i18n="Note scope chip: visible only to you">Private</span>
                } @else {
                  <i aria-hidden="true" class="ti ti-users"></i><span i18n="Note scope chip: shared with the team">Team</span>
                }
              </span>
              <span class="ne-last-edit">
                <k-avatar
                  [url]="n.lastEditedByAvatarUrl"
                  [name]="n.lastEditedByName"
                  [size]="20"
                  [userId]="n.lastEditedById"
                  [showTooltip]="false" />
                <span i18n="Note metadata">Last edited by <strong>{{ n.lastEditedByName // i18n(ph="person") }}</strong></span>
                <span class="ne-meta-separator" aria-hidden="true">·</span>
                <time [attr.datetime]="dateString(n.lastEditedAt)" [title]="lastEditedTimeZone()">
                  {{ formatLastEditedAt(n.lastEditedAt) }}
                </time>
              </span>
            </div>
            @if (backlinks().length) {
              <div class="ne-backlinks">
                <div class="ne-backlinks-label">
                  <i aria-hidden="true" class="ti ti-arrow-back-up"></i>
                  <span i18n="Section heading: items that link to this note">Backlinks</span>
                </div>
                <div class="ne-backlinks-list">
                  @for (link of backlinks(); track link.kind + ':' + link.id) {
                    <a class="ne-backlink" [href]="backlinkHref(link)" (click)="openBacklink($event, link)">
                      <i aria-hidden="true" [class]="'ti ti-' + backlinkIcon(link)"
                        [style.color]="backlinkColor(link) | glyphColor"></i>
                      <span class="ne-backlink-title">{{ link.title || untitledLabel }}</span>
                      <span class="ne-backlink-hint">{{ backlinkHint(link) }}</span>
                    </a>
                  }
                </div>
              </div>
            }
            <div class="ne-editor">
              @if (editing() && editorKey() !== null) {
                @if (recoveredBodyDraft()) {
                  <k-draft-banner mode="recovered" (discard)="discardBodyDraft()" />
                }
                <k-description-editor
                  [value]="editorInitialValue()"
                  [unsavedBaseline]="n.content || ''"
                  [cardId]="n.id"
                  [attachmentTarget]="{ kind: 'note', id: n.id }"
                  [editable]="canEdit() && !lockedByOther()"
                  [mentionMembers]="mentionMembers()"
                  [autofocus]="false"
                  [showCancel]="true"
                  submitLabel="Save"
                  i18n-submitLabel="Button: save the note body"
                  placeholder="Write your note in markdown…"
                  i18n-placeholder="Placeholder for the note body editor"
                  (contentChange)="onBodyDraftChange($event)"
                  (cancel)="cancelBodyEdit()"
                  (save)="onContentSave($event)" />
              } @else {
                @if (recoveredBodyDraft()) {
                  <k-draft-banner mode="saved" [canEdit]="canEdit()" [canStartEdit]="canEdit() && !lockedByOther()" (edit)="startBodyEdit()" (discard)="discardBodyDraft()" />
                }
                <div class="ne-viewer dv-copy-hover-scope" [class.is-readonly]="!canEdit() || lockedByOther()" (click)="startBodyEdit()" [kTooltip]="viewerTitle()">
                  <k-description-viewer
                    [value]="recoveredBodyDraft() ? editorInitialValue() : (n.content || '')"
                    [workspaceId]="n.workspaceId"
                    [linkRevision]="linkRevision()"
                    [mentionMembers]="mentionMembers()"
                    [showCopy]="true"
                    [diagrams]="true"
                    [emptyLabel]="lockedByOther() ? lockedEmptyLabel() : addDescriptionLabel"
                    [emptyIcon]="lockedByOther() ? 'lock' : 'pencil'"
                    [handleAttachmentLinks]="true"
                    (imageClick)="imageLightbox.open({ src: $event })"
                    (attachmentClick)="openInlineAttachment($event)" />
                </div>
              }
            </div>
            <section class="ne-attachments">
              <div class="ne-section-label">
                <i aria-hidden="true" class="ti ti-paperclip"></i>
                <span i18n="Section heading">Attachments</span>
                @if (attachments().length) {
                  <span class="ne-count">{{ attachments().length }}</span>
                }
              </div>

              @if (canChangeAttachments()) {
                <div class="ne-attach-dropzone" [class.is-drag-active]="attachmentDragActive()">
                  <label class="ne-attach-upload">
                    <i aria-hidden="true" class="ti ti-upload"></i>
                    <ng-container i18n="Button: upload a file to the note">Add attachment</ng-container>
                    <input type="file" hidden multiple [accept]="acceptAttr" (change)="onAttachmentSelected($event)" />
                  </label>
                  <div class="ne-attach-drop-hint" aria-hidden="true">
                    <i aria-hidden="true" class="ti ti-drag-drop"></i>
                    <ng-container i18n="Drop zone hint">Drop files here</ng-container>
                  </div>
                </div>

                @if (uploads.validationError(); as err) {
                  <p class="ne-attach-error"><i aria-hidden="true" class="ti ti-alert-circle"></i> {{ err }}</p>
                }
                <k-attachment-upload-list [items]="uploads.items()" (retry)="uploads.retry($event)" (dismiss)="uploads.dismiss($event)" />
              }

              @if (attachments().length) {
                <ul class="ne-attach-list">
                  @for (a of attachments(); track a.id) {
                    <li class="ne-attach-row">
                      @if (isImageMime(a.mimeType)) {
                        <button type="button" class="ne-attach-thumb is-image" (click)="openAttachmentImage(a.id, $event)" [kTooltip]="a.fileName">
                          @if (visibleMediaUrl(a.url); as thumb) {
                          <img [src]="thumb" [alt]="a.fileName" loading="lazy" decoding="async" />
                          } @else {
                          <i aria-hidden="true" class="ti ti-photo"></i>
                          }
                        </button>
                      } @else if (isVideoMime(a.mimeType)) {
                        <button type="button" class="ne-attach-thumb is-doc is-video" (click)="openAttachmentVideo(a.id, $event)" [kTooltip]="playLabel(a.fileName)" [attr.aria-label]="playVideoLabel(a.fileName)">
                          <i aria-hidden="true" class="ti ti-video"></i>
                        </button>
                      } @else if (isAudioMime(a.mimeType)) {
                        <button type="button" class="ne-attach-thumb is-doc is-audio" (click)="openAttachmentAudio(a.id, $event)" [kTooltip]="playLabel(a.fileName)" [attr.aria-label]="playAudioLabel(a.fileName)">
                          <i aria-hidden="true" class="ti ti-file-music"></i>
                        </button>
                      } @else if (isPdfMime(a.mimeType)) {
                        <button type="button" class="ne-attach-thumb is-doc is-pdf" (click)="openAttachmentPdf(a.id, $event)" [kTooltip]="previewLabel(a.fileName)" [attr.aria-label]="previewPdfLabel(a.fileName)">
                          <i aria-hidden="true" class="ti ti-file-type-pdf"></i>
                        </button>
                      } @else if (isMarkdownAttachment(a.mimeType, a.fileName)) {
                        <button type="button" class="ne-attach-thumb is-doc" (click)="openAttachmentMarkdown(a.id, $event)" [kTooltip]="previewLabel(a.fileName)" [attr.aria-label]="previewMarkdownLabel(a.fileName)">
                          <i aria-hidden="true" class="ti ti-markdown"></i>
                        </button>
                      } @else if (isTextAttachment(a.mimeType, a.fileName)) {
                        <button type="button" class="ne-attach-thumb is-doc" (click)="openAttachmentText(a.id, $event)" [kTooltip]="previewLabel(a.fileName)" [attr.aria-label]="previewTextLabel(a.fileName)">
                          <i aria-hidden="true" class="ti ti-file-text"></i>
                        </button>
                      } @else if (isHtmlAttachment(a.mimeType, a.fileName)) {
                        <button type="button" class="ne-attach-thumb is-doc" (click)="openAttachmentHtml(a.id, $event)" [kTooltip]="previewLabel(a.fileName)" [attr.aria-label]="previewHtmlLabel(a.fileName)">
                          <i aria-hidden="true" class="ti ti-file-code"></i>
                        </button>
                      } @else {
                        <a class="ne-attach-thumb is-doc" [href]="a.url" (click)="downloadAttachment(a.url, a.fileName); $event.preventDefault()" [kTooltip]="a.fileName">
                          <i aria-hidden="true" class="ti {{ attachmentIconClass(a.mimeType, a.fileName) }}"></i>
                        </a>
                      }
                      <div class="ne-attach-meta">
                        <div class="ne-attach-name-row">
                          @if (isImageMime(a.mimeType)) {
                            <a class="ne-attach-name" [href]="a.url" (click)="openAttachmentImage(a.id, $event)">{{ a.fileName }}</a>
                          } @else if (isVideoMime(a.mimeType)) {
                            <a class="ne-attach-name" [href]="a.url" (click)="openAttachmentVideo(a.id, $event)">{{ a.fileName }}</a>
                          } @else if (isAudioMime(a.mimeType)) {
                            <a class="ne-attach-name" [href]="a.url" (click)="openAttachmentAudio(a.id, $event)">{{ a.fileName }}</a>
                          } @else if (isPdfMime(a.mimeType)) {
                            <a class="ne-attach-name" [href]="a.url" (click)="openAttachmentPdf(a.id, $event)">{{ a.fileName }}</a>
                          } @else if (isMarkdownAttachment(a.mimeType, a.fileName)) {
                            <a class="ne-attach-name" [href]="a.url" (click)="openAttachmentMarkdown(a.id, $event)">{{ a.fileName }}</a>
                          } @else if (isTextAttachment(a.mimeType, a.fileName)) {
                            <a class="ne-attach-name" [href]="a.url" (click)="openAttachmentText(a.id, $event)">{{ a.fileName }}</a>
                          } @else if (isHtmlAttachment(a.mimeType, a.fileName)) {
                            <a class="ne-attach-name" [href]="a.url" (click)="openAttachmentHtml(a.id, $event)">{{ a.fileName }}</a>
                          } @else {
                            <a class="ne-attach-name" [href]="a.url" (click)="downloadAttachment(a.url, a.fileName); $event.preventDefault()">{{ a.fileName }}</a>
                          }
                          @if (a.source === 'description') {
                            <span class="ne-source-pill" kTooltip="Added in description" i18n-kTooltip="Tooltip: the attachment was added inside the note body"><i aria-hidden="true" class="ti ti-align-left"></i> <ng-container i18n="Pill on an attachment that was added inside the note body">description</ng-container></span>
                          }
                        </div>
                        <span class="ne-attach-sub">{{ a.uploadedByName }} • {{ formatFeedTime(a.createdAt) }} • {{ formatBytes(a.byteSize) }}</span>
                      </div>
                      <div class="ne-attach-actions">
                        <button type="button" class="ne-icon-btn" (click)="downloadAttachment(a.url, a.fileName)" kTooltip="Download" i18n-kTooltip="Tooltip: download the attachment" aria-label="Download attachment" i18n-aria-label>
                          <i aria-hidden="true" class="ti ti-download"></i>
                        </button>
                        @if (canChangeAttachments()) {
                          <button type="button" class="ne-icon-btn" (click)="confirmDeleteAttachment(a.id, a.fileName)" kTooltip="Delete" i18n-kTooltip="Tooltip: delete the attachment" aria-label="Delete attachment" i18n-aria-label>
                            <i aria-hidden="true" class="ti ti-trash"></i>
                          </button>
                        }
                      </div>
                    </li>
                  }
                </ul>
              }
            </section>
          </div>
        </div>
      </div>
    } @else {
      <k-empty-state class="ne-placeholder" [plain]="true" icon="notebook" title="No note selected" i18n-title="Empty state title" text="Pick one from the tree or create a new note to start writing." i18n-text="Empty state text" />
    }
  `,
  styleUrl: "./note-editor.component.scss",
})
export class NoteEditorComponent implements OnDestroy {
  private readonly notesState = inject(NotesState);
  private readonly auth = inject(AuthService);
  private readonly api = inject(ApiClient);
  private readonly editorDrafts = inject(EditorDrafts);
  private readonly unsavedWork = inject(UnsavedWorkService);
  private readonly mediaDownloads = inject(MediaDownloadService);
  private readonly unsavedDraftSource = Symbol("note-draft");
  private readonly toasts = inject(ToastService);
  private readonly sockets = inject(SocketService);
  private readonly router = inject(Router);
  readonly imageLightbox = inject(ImageLightboxService);

  readonly note = input.required<WireNote | null>();
  readonly mentionMembers = input<WireBoardMemberUser[]>([]);
  readonly canEdit = input(true);
  readonly editorKey = computed(() => this.note()?.id ?? null);

  protected readonly untitledLabel = UNTITLED;
  protected readonly addDescriptionLabel = $localize`:Placeholder in an empty note body:Add a description…`;

  readonly title = signal<string>("");
  readonly icon = signal<string | null>(null);
  readonly color = signal<ColorToken | null>(null);
  readonly editingTitle = signal(false);
  readonly editing = signal(false);
  readonly editorInitialValue = signal("");
  readonly saveError = signal<string | null>(null);
  readonly preservedDraft = signal<string | null>(null);
  readonly recoveredBodyDraft = signal(false);
  readonly backlinks = signal<BacklinkSummary[]>([]);
  // Passed to the body viewer so its link chips re-resolve on note:links:changed.
  readonly linkRevision = signal(0);
  readonly attachments = signal<NoteAttachmentRow[]>([]);
  readonly uploads = inject(AttachmentUploadQueue);
  // Derived so the existing drag/paste guards and dropzone label keep working unchanged.
  readonly uploadingAttachment = computed(() => this.uploads.busy());
  readonly attachmentDragActive = fileDragActiveSignal();
  readonly acquiringLock = signal(false);
  readonly clock = signal(Date.now());
  readonly lockError = output<string>();
  private readonly shell = viewChild<ElementRef<HTMLElement>>("shell");
  private readonly descriptionEditor = viewChild(DescriptionEditorComponent);
  readonly acceptAttr = [
    ...Object.keys(ALLOWED_ATTACHMENT_MIME),
    ...ALLOWED_ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`),
  ].join(",");
  readonly canChangeAttachments = computed(() => this.canEdit() && !this.lockedByOther());
  // Match card detail: the gallery contains every renderable attachment, preserving list order.
  readonly lightboxAttachments = computed(() => toLightboxAttachments(this.attachments()));
  readonly lightboxItems = computed<ImageLightboxItem[]>(() => this.lightboxAttachments()
    .map(({ id: _id, ...item }) => item));

  readonly currentUserId = computed(() => this.auth.user()?.id ?? null);
  readonly activeLock = computed(() => this.notesState.lockFor(this.note()));
  readonly lockExpired = computed(() => {
    this.clock();
    return this.notesState.isLockExpired(this.activeLock());
  });
  readonly heldByOther = computed(() => {
    const n = this.note();
    if (!n || n.scope !== "team") return false;
    const lock = this.activeLock();
    return Boolean(lock && lock.editingUserId !== this.currentUserId());
  });
  readonly lockedByOther = computed(() => {
    const n = this.note();
    if (!n || n.scope !== "team") return false;
    const lock = this.activeLock();
    if (!lock || lock.editingUserId === this.currentUserId()) return false;
    return !this.notesState.isLockExpired(lock);
  });

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private currentLockedId: string | null = null;
  private displayedNoteId: string | null = null;
  private editBaseUpdatedAt: string | null = null;
  private bodyBaseMarkdown: string | null = null;
  private bodyBaseUpdatedAt: string | undefined;
  private bodyDraftConflict = false;
  private titleSaveInFlight: symbol | null = null;
  private destroyed = false;
  private lockGeneration = 0;
  private lockAcquisition: Promise<boolean> = Promise.resolve(false);

  constructor() {
    effect((onCleanup) => {
      const n = this.note();
      const titleDirty = this.editingTitle() && this.title().trim() !== (n?.title ?? "").trim();
      this.unsavedWork.setDirty(
        this.unsavedDraftSource,
        Boolean(this.recoveredBodyDraft() || this.preservedDraft() || titleDirty),
      );
      onCleanup(() => this.unsavedWork.setDirty(this.unsavedDraftSource, false));
    });
    // path is read lazily at send time. onUploaded prepends locally (the realtime
    // note:attachment:created event also dedupes by id, matching the prior behavior).
    this.uploads.configure({
      path: () => `/notes/${this.note()!.id}/attachments`,
      onUploaded: (row) => {
        const attachment = row as NoteAttachmentRow;
        this.attachments.update((rows) => (rows.some((r) => r.id === attachment.id) ? rows : [attachment, ...rows]));
        const noteId = this.note()?.id;
        if (noteId) void this.notesState.fetchOne(noteId).catch(() => undefined);
      },
    });

    document.addEventListener("dragover", this.handleAttachmentDragCapture, { capture: true });
    document.addEventListener("drop", this.handleAttachmentDragCapture, { capture: true });
    // When the note input changes, reset local draft state and leave edit mode.
    effect(() => {
      const n = this.note();
      const nextId = n?.id ?? null;
      if (nextId !== this.displayedNoteId) {
        this.lockGeneration++;
        this.acquiringLock.set(false);
        this.displayedNoteId = nextId;
        this.title.set(n?.title ?? "");
        this.icon.set(n?.icon ?? null);
        this.color.set(n?.color ?? null);
        this.editorInitialValue.set(n?.content ?? "");
        this.editBaseUpdatedAt = n ? this.dateString(n.updatedAt) : null;
        this.bodyBaseMarkdown = null;
        this.bodyBaseUpdatedAt = undefined;
        this.bodyDraftConflict = false;
        this.editingTitle.set(false);
        this.titleSaveInFlight = null;
        this.editing.set(false);
        this.recoveredBodyDraft.set(false);
        this.uploads.reset(); // drop any in-flight/failed uploads belonging to the previous note
        void this.refreshBacklinks(nextId);
        void this.refreshAttachments(nextId);
        void this.releaseLockForDifferentNote(nextId);
        void this.restoreNoteBodyDraft(n);
        return;
      }
      if (!this.editing() && !this.editingTitle()) {
        this.title.set(n?.title ?? "");
        this.icon.set(n?.icon ?? null);
        this.color.set(n?.color ?? null);
        // A recovered body is still local work while read-only (offline or locked by someone
        // else). Refresh metadata without replacing that draft's preview or concurrency base.
        if (!this.recoveredBodyDraft()) {
          this.editorInitialValue.set(n?.content ?? "");
          this.editBaseUpdatedAt = n ? this.dateString(n.updatedAt) : null;
        }
      }
    });
    effect(() => {
      if (this.canEdit() || (!this.editing() && !this.editingTitle())) return;
      const wasEditingBody = this.editing();
      this.preserveCurrentDraft();
      this.editing.set(false);
      this.editingTitle.set(false);
      // Body drafts already render the shared saved-draft banner; adding the
      // generic offline error would show two draft notices for one action.
      if (!wasEditingBody) this.saveError.set(OFFLINE_DRAFT_MESSAGE);
      this.releaseCurrentLock();
    });
    effect(() => {
      const err = this.saveError();
      if (this.canEdit() && err && OFFLINE_DRAFT_MESSAGES.has(err)) this.saveError.set(null);
    });
    effect((onCleanup) => {
      const noteId = this.note()?.id;
      if (!noteId) return;
      const socket = this.sockets.connect();
      const handlers: Partial<ServerToClientEvents> = {
        [SERVER_EVENTS.NOTE_ATTACHMENT_CREATED]: ({ note, attachment }) => {
          if (note.id !== noteId) return;
          this.attachments.update((rows) => rows.some((row) => row.id === attachment.id) ? rows : [attachment, ...rows]);
        },
        [SERVER_EVENTS.NOTE_ATTACHMENT_DELETED]: ({ note, attachmentId }) => {
          if (note.id !== noteId) return;
          this.attachments.update((rows) => rows.filter((row) => row.id !== attachmentId));
        },
        // Something this note links, or that links it, was added, removed or renamed. Backlinks are
        // access-filtered per viewer, so the event only says "re-read".
        [SERVER_EVENTS.NOTE_LINKS_CHANGED]: ({ noteId: changedNoteId }) => {
          if (changedNoteId !== noteId) return;
          void this.refreshBacklinks(noteId);
          this.linkRevision.update((revision) => revision + 1);
        },
      };
      onCleanup(registerSocketHandlers(socket, handlers));
    }, { allowSignalWrites: true });
    this.clockTimer = setInterval(() => this.clock.set(Date.now()), 10_000);
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.lockGeneration++;
    document.removeEventListener("dragover", this.handleAttachmentDragCapture, { capture: true });
    document.removeEventListener("drop", this.handleAttachmentDragCapture, { capture: true });
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.stopHeartbeat();
    if (this.currentLockedId) void this.queueLockRelease(this.currentLockedId);
    this.currentLockedId = null;
  }

  onVisibilityChange() {
    if (document.visibilityState === "hidden") {
      this.releaseCurrentLock();
    } else if (document.visibilityState === "visible") {
      const n = this.note();
      if (n && (this.editing() || this.editingTitle())) void this.syncLock(n);
    }
  }

  private async releaseLockForDifferentNote(nextId: string | null) {
    if (!this.currentLockedId || this.currentLockedId === nextId) return;
    const prev = this.currentLockedId;
    this.currentLockedId = null;
    this.stopHeartbeat();
    await this.queueLockRelease(prev);
  }

  private queueLockRelease(noteId: string): Promise<boolean> {
    const release = this.lockAcquisition.then(async () => {
      await this.notesState.releaseLock(noteId).catch(() => undefined);
      return false;
    });
    this.lockAcquisition = release;
    return release;
  }

  private syncLock(n: WireNote | null, renewal = false): Promise<boolean> {
    const generation = this.lockGeneration;
    const current = () => !this.destroyed && generation === this.lockGeneration && this.note()?.id === n?.id;
    // Serialize acquisition and stale-lock cleanup. In an A → B → A switch, releasing the first
    // abandoned A request must finish before the new A session acquires its own lock.
    const request = this.lockAcquisition.then(async () => {
      if (!n || !current() || (renewal && this.currentLockedId !== n.id)) return false;
      if (n.scope !== "team" || (!renewal && this.currentLockedId === n.id)) return true;
      if (!renewal) this.acquiringLock.set(true);
      try {
        await this.notesState.acquireLock(n.id);
        if (!current()) {
          // Teardown may have run while acquisition was pending, before there was a lock to release.
          // Never start a heartbeat for that abandoned editor; undo the late acquisition instead.
          await this.notesState.releaseLock(n.id).catch(() => undefined);
          return false;
        }
        this.currentLockedId = n.id;
        if (!renewal) this.startHeartbeat();
        return true;
      } catch (err) {
        if (current() && renewal) {
          this.handleRenewalFailure(err);
        } else if (current() && err instanceof ApiError && err.status === 409) {
          const body = err.body as { lock?: WireNoteLock } | null;
          if (body?.lock) this.notesState.receiveLock(body.lock);
          this.currentLockedId = null;
        }
        return false;
      } finally {
        if (current() && !renewal) this.acquiringLock.set(false);
      }
    });
    this.lockAcquisition = request;
    return request;
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      const note = this.note();
      if (!note || this.currentLockedId !== note.id) return;
      // Renewal has the same late-response hazard as initial acquisition. Queue it with unlocks
      // and scope failure handling to this edit session so an old failure cannot close a new editor.
      void this.syncLock(note, true);
    }, LOCK_HEARTBEAT_MS);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  onIconChange(icon: string) {
    const n = this.note();
    if (!n || !this.canEdit() || this.lockedByOther()) return;
    const generation = this.lockGeneration;
    this.icon.set(icon);
    void this.notesState
      .updateNote(n.id, { icon })
      .then((updated) => {
        if (this.destroyed || this.note()?.id !== n.id || this.lockGeneration !== generation) return;
        // The icon write bumps the note's updatedAt. If a title or body edit is
        // in progress, advance the optimistic-concurrency base so the user's own
        // icon change doesn't make their pending save look stale (NOTE_STALE).
        if (this.editing() || this.editingTitle()) {
          this.advanceEditBase(updated);
        }
      })
      .catch(() => undefined);
  }

  onColorChange(color: ColorToken | null) {
    const n = this.note();
    if (!n || !this.canEdit() || this.lockedByOther()) return;
    const generation = this.lockGeneration;
    this.color.set(color);
    void this.notesState
      .updateNote(n.id, { color })
      .then((updated) => {
        if (this.destroyed || this.note()?.id !== n.id || this.lockGeneration !== generation) return;
        // Like the icon write, the color write bumps the note's updatedAt. Advance the
        // optimistic-concurrency base for any in-progress title/body edit so the user's own
        // color change doesn't make their pending save look stale (NOTE_STALE).
        if (this.editing() || this.editingTitle()) {
          this.advanceEditBase(updated);
        }
      })
      .catch(() => undefined);
  }

  async saveTitle() {
    if (this.titleSaveInFlight) return;
    const n = this.note();
    if (!n || !this.canEdit() || this.lockedByOther()) return;
    const title = this.title();
    const baseUpdatedAt = this.editBaseUpdatedAt ?? this.dateString(n.updatedAt);
    const generation = this.lockGeneration;
    const current = () => !this.destroyed && this.note()?.id === n.id && this.lockGeneration === generation;
    this.editingTitle.set(false);
    if (title === n.title) {
      this.releaseLockIfIdle();
      return;
    }
    const request = Symbol("note-title-save");
    this.titleSaveInFlight = request;
    const acquired = await this.syncLock(n);
    if (!current()) {
      if (this.titleSaveInFlight === request) this.titleSaveInFlight = null;
      return;
    }
    if (!acquired) {
      if (this.titleSaveInFlight === request) this.titleSaveInFlight = null;
      this.preservedDraft.set(title);
      this.saveError.set($localize`:Error banner on a note:This note is being edited by someone else. Your title draft was preserved.`);
      return;
    }
    try {
      this.saveError.set(null);
      const updated = await this.notesState.updateNote(n.id, { title, baseUpdatedAt });
      // The write still belongs in NotesState, but its acknowledgement must not rebase or unlock
      // another note opened while the response was in flight.
      if (!current()) return;
      // Saving the title bumps updatedAt. If the body editor is still open,
      // advance the base so the user's own title save doesn't make a following
      // body save look stale.
      this.advanceEditBase(updated);
      this.releaseLockIfIdle();
    } catch (err) {
      if (!current()) return;
      this.preservedDraft.set(title);
      this.handleSaveError(err);
    } finally {
      if (this.titleSaveInFlight === request) this.titleSaveInFlight = null;
    }
  }

  async onContentSave(event: EditorSaveEvent) {
    const n = this.note();
    if (!n || !this.canEdit() || this.lockedByOther()) {
      if (n && !this.canEdit() && !this.lockedByOther()) {
        this.preserveBodyDraft(event.markdown);
        this.saveError.set(null);
        this.editing.set(false);
        this.releaseLockIfIdle();
      }
      this.descriptionEditor()?.setSaving(false);
      // Someone else may have taken the lock while this editor was still open
      // (e.g. during a simultaneous title edit). Preserve the draft and surface
      // the conflict instead of dropping the body silently.
      if (n && this.lockedByOther()) {
        this.preserveBodyDraft(event.markdown);
        this.saveError.set(DRAFT_TAKEN);
      }
      return;
    }
    const editor = this.descriptionEditor();
    if (this.bodyDraftConflict) {
      this.preserveBodyDraft(event.markdown);
      this.saveError.set(DRAFT_STALE);
      editor?.setSaving(false);
      return;
    }
    const generation = this.lockGeneration;
    // Reconnect can replace the body editor without changing the note or its lock generation.
    // A response from the old editor must not close the new one or reset its draft.
    const current = () => !this.destroyed && this.note()?.id === n.id
      && this.lockGeneration === generation && this.descriptionEditor() === editor;
    const userId = this.currentUserId();
    this.saveError.set(null);
    try {
      const updated = await this.notesState.updateNote(n.id, { content: event.markdown, baseUpdatedAt: this.bodyBaseUpdatedAt ?? this.editBaseUpdatedAt ?? this.dateString(n.updatedAt) });
      this.editorDrafts.clearSaved(userId, "note-body", n.id, event.markdown);
      if (!current()) return;
      // Advance the base in case the title input is still open — a following
      // title save should build on the timestamp this write just produced.
      this.editBaseUpdatedAt = this.dateString(updated.updatedAt);
      this.editorInitialValue.set(event.markdown);
      this.recoveredBodyDraft.set(false);
      this.preservedDraft.set(null);
      this.editing.set(false);
      void this.refreshBacklinks(updated.id);
      if (event.attachmentIds.length) void this.refreshAttachments(updated.id);
      this.releaseLockIfIdle();
    } catch (err) {
      if (current()) this.handleSaveError(err);
    } finally {
      if (this.descriptionEditor() === editor) editor?.setSaving(false);
    }
  }

  async startTitleEdit() {
    const n = this.note();
    if (!n || !this.canEdit() || this.lockedByOther()) return;
    const acquired = await this.syncLock(n);
    if (!acquired || this.destroyed || this.note()?.id !== n.id) return;
    this.title.set(n.title ?? "");
    this.editBaseUpdatedAt = this.dateString(n.updatedAt);
    this.editingTitle.set(true);
  }

  cancelTitleEdit() {
    const n = this.note();
    this.title.set(n?.title ?? "");
    this.editingTitle.set(false);
    this.releaseLockIfIdle();
  }

  async startBodyEdit() {
    const n = this.note();
    if (!n || !this.canEdit() || this.lockedByOther() || this.editing()) return;
    const acquired = await this.syncLock(n);
    if (!acquired || this.destroyed || this.note()?.id !== n.id) return;
    const recovered = this.editorDrafts.load(this.currentUserId(), "note-body", n.id);
    this.seedBodyDraft(n, recovered);
    this.editing.set(true);
  }

  cancelBodyEdit() {
    this.discardBodyDraft();
  }

  onBodyDraftChange(markdown: string) {
    const n = this.note();
    if (!n) return;
    // The shared editor reads `value` only when it mounts. Persist the live body into the host seed
    // so reconnects, lock transitions, or visibility restores cannot recreate an empty editor.
    this.editorInitialValue.set(markdown);
    this.editorDrafts.save({
      userId: this.currentUserId(),
      kind: "note-body",
      entityId: n.id,
      noteId: n.id,
      markdown,
      baseMarkdown: this.bodyBaseMarkdown ?? n.content ?? "",
      baseUpdatedAt: this.bodyBaseUpdatedAt ?? (this.bodyDraftConflict ? undefined : this.dateString(n.updatedAt)),
    });
  }

  discardBodyDraft() {
    const n = this.note();
    if (n) this.editorDrafts.clear(this.currentUserId(), "note-body", n.id);
    this.editorInitialValue.set(n?.content ?? "");
    this.bodyBaseMarkdown = null;
    this.bodyBaseUpdatedAt = undefined;
    this.bodyDraftConflict = false;
    this.recoveredBodyDraft.set(false);
    this.preservedDraft.set(null);
    this.saveError.set(null);
    this.editing.set(false);
    this.releaseLockIfIdle();
  }

  lockHolderName(lock: WireNoteLock): string {
    const member = this.mentionMembers().find((m) => m.userId === lock.editingUserId);
    return member?.displayName || lock.editingUserName || SOMEONE;
  }

  lockBannerText(lock: WireNoteLock): string {
    this.clock();
    const name = this.lockHolderName(lock);
    const remainingMs = new Date(lock.editingExpiresAt).getTime() - Date.now();
    if (remainingMs <= 0) {
      return icu($localize`:Banner on a note locked by someone whose lock has lapsed:{name} is editing this note. Your view is read-only, but their edit session has expired.`, { name });
    }
    const seconds = Math.ceil(remainingMs / 1000);
    if (seconds < 60) {
      return icu($localize`:Banner on a note locked by someone else:{name} is editing this note. Your view is read-only for about {count, plural, one {# second} other {# seconds}}.`, { name, count: seconds });
    }
    return icu($localize`:Banner on a note locked by someone else:{name} is editing this note. Your view is read-only for about {count, plural, one {# minute} other {# minutes}}.`, { name, count: Math.ceil(seconds / 60) });
  }

  lockedEmptyLabel(): string {
    const lock = this.activeLock();
    return lock
      ? icu($localize`:Placeholder in a note body while another person edits it:{name} is writing this note…`, { name: this.lockHolderName(lock) })
      : $localize`:Placeholder in a note body while another person edits it:This note is being edited…`;
  }

  viewerTitle(): string {
    if (!this.canEdit() || this.lockedByOther()) return "";
    return $localize`:Tooltip on the note body:Click to edit`;
  }

  disabledTitle(): string | null {
    if (!this.canEdit()) return OFFLINE_PAUSED;
    if (this.lockedByOther()) return $localize`:Tooltip on a disabled control while another person edits the note:This note is being edited`;
    return null;
  }

  playLabel(fileName: string): string {
    return $localize`:Tooltip - play a video or audio attachment:Play ${fileName}:fileName:`;
  }

  playVideoLabel(fileName: string): string {
    return $localize`:Button label:Play video ${fileName}:fileName:`;
  }

  playAudioLabel(fileName: string): string {
    return $localize`:Button label:Play audio ${fileName}:fileName:`;
  }

  previewLabel(fileName: string): string {
    return $localize`:Tooltip - preview an attachment:Preview ${fileName}:fileName:`;
  }

  previewPdfLabel(fileName: string): string {
    return $localize`:Button label:Preview PDF ${fileName}:fileName:`;
  }

  previewMarkdownLabel(fileName: string): string {
    return $localize`:Button label:Preview Markdown ${fileName}:fileName:`;
  }

  previewTextLabel(fileName: string): string {
    return $localize`:Button label:Preview text file ${fileName}:fileName:`;
  }

  previewHtmlLabel(fileName: string): string {
    return $localize`:Button label:Preview HTML ${fileName}:fileName:`;
  }

  discardPreservedDraft() {
    this.preservedDraft.set(null);
    this.saveError.set(null);
  }

  private async restoreNoteBodyDraft(n: WireNote | null) {
    if (!n || !this.canEdit()) return;
    const draft = this.editorDrafts.load(this.currentUserId(), "note-body", n.id);
    if (!draft) return;
    this.seedBodyDraft(n, draft);
    if (!this.recoveredBodyDraft()) return;

    if (this.lockedByOther()) {
      this.saveError.set($localize`This note is being edited by someone else.`);
      return;
    }

    const acquired = await this.syncLock(n);
    if (this.destroyed || this.note()?.id !== n.id) return;
    if (!acquired) {
      this.saveError.set($localize`This note is being edited by someone else.`);
      return;
    }

    if (this.note()?.id !== n.id) return;
    this.editing.set(true);
  }

  private seedBodyDraft(note: WireNote, draft: EditorDraft | null) {
    // A save can commit after navigation, when its acknowledgement no longer owns this editor.
    // If that exact draft is already published, retire it instead of reporting a false conflict.
    if (draft && this.bodyComparison(draft.markdown) === this.bodyComparison(note.content ?? "")) {
      this.editorDrafts.clear(this.currentUserId(), "note-body", note.id);
      draft = null;
    }
    this.editorInitialValue.set(draft?.markdown ?? note.content ?? "");
    this.bodyBaseMarkdown = draft?.baseMarkdown ?? note.content ?? "";
    this.bodyBaseUpdatedAt = draft ? draft.baseUpdatedAt : this.dateString(note.updatedAt);
    // Recovery must not bless an old draft with today's revision. Legacy drafts have only their
    // original body to compare; keep them recoverable, but refuse to silently replace newer text.
    this.bodyDraftConflict = Boolean(draft && (draft.baseUpdatedAt
      ? new Date(draft.baseUpdatedAt).getTime() !== new Date(note.updatedAt).getTime()
      : this.bodyComparison(draft.baseMarkdown) !== this.bodyComparison(note.content ?? "")));
    if (!this.bodyDraftConflict) this.bodyBaseUpdatedAt ??= this.dateString(note.updatedAt);
    this.editBaseUpdatedAt = this.bodyBaseUpdatedAt ?? this.dateString(note.updatedAt);
    this.recoveredBodyDraft.set(Boolean(draft));
    this.preservedDraft.set(null);
    this.saveError.set(this.bodyDraftConflict ? DRAFT_STALE : null);
  }

  private advanceEditBase(note: WireNote) {
    this.editBaseUpdatedAt = this.dateString(note.updatedAt);
    if (this.bodyBaseMarkdown === null || this.bodyDraftConflict) return;
    // An unguarded metadata save can succeed after a remote body edit. Its acknowledgement is
    // not permission to rebase our old body over that text, even though the metadata is ours.
    if (this.bodyComparison(note.content ?? "") !== this.bodyComparison(this.bodyBaseMarkdown)) return;
    this.bodyBaseUpdatedAt = this.editBaseUpdatedAt;
    // A successful sibling title/icon/colour write is part of this edit session. Persist its
    // revision immediately so reopening the body without another keystroke doesn't conflict.
    if (this.editing() || this.recoveredBodyDraft()) this.onBodyDraftChange(this.editorInitialValue());
  }

  private bodyComparison(markdown: string): string {
    // Media signatures rotate without changing the document. Compare only their stable path,
    // retaining all other text and URLs so a legacy draft never mistakes a real edit for a refresh.
    return markdown.replace(/(\/api\/media\/[^\s?"'<>()[\]]+)\?t=[\w%-]+&e=\d+(?:&s=share)?/g, "$1");
  }

  private releaseCurrentLock() {
    // Releasing the lock is not a session change: a title/body save whose request is still in
    // flight (the tab was hidden, or an idle release ran after a sibling save) must still apply its
    // acknowledgement, or the editor keeps a stale base timestamp and its next save conflicts.
    // Only note switches, destroy and renewal failure bump lockGeneration.
    this.acquiringLock.set(false);
    if (!this.currentLockedId) return;
    const id = this.currentLockedId;
    this.currentLockedId = null;
    this.stopHeartbeat();
    void this.queueLockRelease(id);
  }

  /**
   * Release the lock only when no edit is still in progress. The title input and
   * body editor can be open at the same time and share one lock, so saving or
   * cancelling one must not drop the lock out from under the other. Callers clear
   * their own edit flag before invoking this.
   */
  private releaseLockIfIdle() {
    if (this.editing() || this.editingTitle()) return;
    this.releaseCurrentLock();
  }

  private handleSaveError(err: unknown) {
    if (err instanceof ApiError) {
      if (err.status === 409) {
        this.lockError.emit("locked");
        this.preserveCurrentDraft();
        const body = err.body as { code?: string; lock?: WireNoteLock } | null;
        if (body?.lock) this.notesState.receiveLock(body.lock);
        this.saveError.set(body?.code === "NOTE_STALE"
          ? DRAFT_STALE
          : DRAFT_TAKEN);
        return;
      }
      if (err.status === 401) {
        this.saveError.set(SESSION_EXPIRED);
        return;
      }
      const body = err.body as { message?: string } | null;
      this.saveError.set(body?.message
        ? $localize`:Error banner on a note; the reason comes from the server:Failed to save: ${body.message}:reason:`
        : $localize`:Error banner on a note; status is an HTTP status code:Failed to save (${err.status}:status:).`);
      return;
    }
    this.saveError.set($localize`:Error banner on a note:Failed to save. Check your connection and try again.`);
  }

  private preserveCurrentDraft() {
    if (this.editing()) {
      this.preserveBodyDraft();
      return;
    }
    if (this.editingTitle()) this.preservedDraft.set(this.title());
  }

  private preserveBodyDraft(markdown = this.descriptionEditor()?.markdown() ?? this.editorInitialValue()) {
    const n = this.note();
    if (!n) return null;
    const draft = this.editorDrafts.save({
      userId: this.currentUserId(),
      kind: "note-body",
      entityId: n.id,
      noteId: n.id,
      markdown,
      baseMarkdown: this.bodyBaseMarkdown ?? n.content ?? "",
      baseUpdatedAt: this.bodyBaseUpdatedAt ?? (this.bodyDraftConflict ? undefined : this.dateString(n.updatedAt)),
    });
    this.editorInitialValue.set(draft?.markdown ?? markdown);
    this.recoveredBodyDraft.set(Boolean(draft));
    this.preservedDraft.set(null);
    return draft;
  }

  private handleRenewalFailure(err: unknown) {
    this.lockGeneration++;
    this.preserveCurrentDraft();
    this.stopHeartbeat();
    this.currentLockedId = null;
    this.editing.set(false);
    this.editingTitle.set(false);
    if (err instanceof ApiError && err.status === 401) {
      this.saveError.set($localize`:Error banner on a note when the sign-in session expired:Your session expired. Your draft was preserved.`);
      return;
    }
    this.saveError.set($localize`:Error banner on a note when its edit lock lapsed:Your edit session ended before saving. Your draft was preserved.`);
  }

  private async refreshBacklinks(noteId: string | null) {
    if (!noteId) {
      this.backlinks.set([]);
      return;
    }
    try {
      const response = await this.api.get<NoteBacklinksResponse>(`/notes/${noteId}/backlinks`);
      if (this.note()?.id === noteId) this.backlinks.set(response.backlinks ?? []);
    } catch {
      if (this.note()?.id === noteId) this.backlinks.set([]);
    }
  }

  private async refreshAttachments(noteId: string | null) {
    if (!noteId) {
      this.attachments.set([]);
      this.uploads.reset();
      return;
    }
    try {
      const rows = await this.api.get<NoteAttachmentRow[]>(`/notes/${noteId}/attachments`);
      if (this.note()?.id === noteId) this.attachments.set(rows);
    } catch {
      if (this.note()?.id === noteId) this.attachments.set([]);
    }
  }

  async onAttachmentSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    await this.uploadAttachmentFiles(files);
  }

  onDocumentAttachmentDragOver(event: DragEvent) {
    if (!this.canChangeAttachments()) return;
    this.onAttachmentDragOver(event);
  }

  async onDocumentAttachmentDrop(event: DragEvent) {
    if (!this.canChangeAttachments()) return;
    await this.onAttachmentDrop(event);
  }

  private readonly handleAttachmentDragCapture = (event: DragEvent) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    if (
      !this.canChangeAttachments()
      || !this.isDragInsideShell(event)
      || isEditorDropTarget(event.target)
      || isEditablePasteTarget(event.target)
    ) {
      this.attachmentDragActive.set(false);
    }
  };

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
    const current = this.shell()?.nativeElement ?? event.currentTarget as Node | null;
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

  async onNotePaste(event: ClipboardEvent) {
    if (event.defaultPrevented || !this.canChangeAttachments() || isEditablePasteTarget(event.target)) return;

    const files = clipboardAttachmentFiles(event.clipboardData);
    if (files.length === 0) return;

    event.preventDefault();
    await this.uploadAttachmentFiles(files);
  }

  private shouldHandleAttachmentDrag(event: DragEvent): boolean {
    if (event.defaultPrevented || !hasDraggedFiles(event.dataTransfer) || !this.isDragInsideShell(event)) return false;
    if (isEditorDropTarget(event.target) || isEditablePasteTarget(event.target)) {
      this.attachmentDragActive.set(false);
      return false;
    }
    return true;
  }

  private isDragInsideShell(event: DragEvent): boolean {
    const shell = this.shell()?.nativeElement;
    if (!shell) return false;
    const target = dragTargetElement(event);
    return Boolean(target && shell.contains(target));
  }

  private async uploadAttachmentFiles(files: File[]) {
    if (!this.note() || files.length === 0 || !this.canChangeAttachments()) return;
    // Validation, per-file progress, retry, and error formatting all live in the queue; on success
    // it prepends the new attachment via the onUploaded hook configured in the constructor.
    this.uploads.add(files);
  }

  async confirmDeleteAttachment(attachmentId: string, fileName: string) {
    const n = this.note();
    if (!n || !this.canChangeAttachments()) return;
    const row = this.attachments().find((item) => item.id === attachmentId);
    if (!row) return;
    const index = this.attachments().indexOf(row);
    const restore = () => this.attachments.update((rows) =>
      rows.some((item) => item.id === attachmentId) ? rows : [...rows.slice(0, index), row, ...rows.slice(index)]);
    // Undo instead of confirm: the row hides now and the DELETE waits for the toast (see card-detail).
    this.attachments.update((rows) => rows.filter((item) => item.id !== attachmentId));
    this.toasts.undoable({
      message: $localize`:Undo toast after deleting an attachment:"${fileName}:fileName:" deleted.`,
      icon: "trash",
      undo: restore,
      commit: async () => {
        try {
          await this.api.delete(`/notes/${n.id}/attachments/${attachmentId}`);
          await this.notesState.fetchOne(n.id).catch(() => undefined);
        } catch {
          restore();
          this.toasts.info($localize`:Toast when deleting an attachment failed:Couldn't delete "${fileName}:fileName:".`, "alert-triangle");
        }
      },
    });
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

  formatBytes(n: number): string {
    if (n < 1024) return $localize`:File size in bytes:${n}:size: B`;
    const format = new Intl.NumberFormat(appLocale(), SIZE_FORMAT_OPTIONS);
    if (n < 1024 * 1024) return $localize`:File size in kilobytes:${format.format(n / 1024)}:size: KB`;
    return $localize`:File size in megabytes:${format.format(n / 1024 / 1024)}:size: MB`;
  }

  isImageMime(mime: string): boolean {
    return mime.startsWith("image/");
  }

  isVideoMime(mime: string): boolean {
    return mime.startsWith("video/");
  }

  isAudioMime(mime: string): boolean {
    return attachmentPreviewType(mime) === "audio";
  }

  isPdfMime(mime: string): boolean {
    return attachmentPreviewType(mime) === "pdf";
  }

  isMarkdownAttachment(mime: string, fileName: string): boolean {
    return attachmentPreviewType(mime, fileName) === "markdown";
  }

  isTextAttachment(mime: string, fileName: string): boolean {
    return attachmentPreviewType(mime, fileName) === "text";
  }

  isHtmlAttachment(mime: string, fileName: string): boolean {
    return attachmentPreviewType(mime, fileName) === "html";
  }

  // Suppress an attachment image / lock avatar whose signed token has expired
  // (e.g. from a cached note payload) so it shows a placeholder rather than a 404.
  visibleMediaUrl(url: string | null | undefined): string | null {
    return visibleSignedMediaUrl(url);
  }

  attachmentIconClass(mimeType: string, fileName: string): string {
    return attachmentIconClass(mimeType, fileName);
  }

  formatFeedTime(value: string | Date): string {
    return formatDateTime(value, "short");
  }

  lastEditedTimeZone(): string {
    return this.auth.user()?.timezone?.trim()
      || viewerTimeZone();
  }

  formatLastEditedAt(value: string | Date): string {
    // The shared formatter falls back to the browser zone when a profile carries a zone this
    // browser does not know, so a legacy/externally provisioned profile still shows a timestamp.
    return formatDateTime(value, "medium", { timeZone: this.lastEditedTimeZone() });
  }

  async downloadAttachment(url: string, fileName: string) {
    await this.mediaDownloads.download(url, fileName);
  }

  backlinkHref(link: BacklinkSummary): string {
    if (link.kind === "card") return cardPath(link.organisationKey, link.key);
    if (link.kind === "board") return `/b/${link.boardId}`;
    return link.boardId
      ? `/b/${link.boardId}?view=notes&noteId=${link.id}`
      : `/w/${link.workspaceId}/notes?noteId=${link.id}`;
  }

  /** Plain clicks route in-app (guards run, notes state survives); modified clicks open the href. */
  openBacklink(event: MouseEvent, link: BacklinkSummary) {
    if (!isPlainPrimaryClick(event)) return;
    event.preventDefault();
    if (link.kind === "card") {
      // Same internal route the key URL resolves to, keeping the canonical key in the address bar.
      void this.router.navigate(["/b", link.boardId, "c", link.id], { browserUrl: cardPath(link.organisationKey, link.key) });
      return;
    }
    void this.router.navigateByUrl(this.backlinkHref(link));
  }

  backlinkIcon(link: BacklinkSummary): string {
    if (link.kind === "card") return link.icon || "cardboards";
    if (link.kind === "board") return link.icon || "layout-board";
    return link.icon || "file-text";
  }

  // Only notes carry a palette color; cards/boards keep their default icon tint here.
  backlinkColor(link: BacklinkSummary): string | null {
    return link.kind === "note" ? link.color : null;
  }

  backlinkHint(link: BacklinkSummary): string {
    if (link.kind === "card") return `${link.boardName} - ${link.listName}`;
    if (link.kind === "board") return $localize`:Backlink hint - the linking item is a board:Board`;
    return link.boardName ?? (link.scope === "personal"
      ? $localize`:Backlink hint - the linking item is a private note:Private note`
      : $localize`:Backlink hint - the linking item is a team note:Team note`);
  }

  async copyNoteLink(note: WireNote) {
    const path = note.boardId
      ? `/b/${note.boardId}?view=notes&noteId=${note.id}`
      : `/w/${note.workspaceId}/notes?noteId=${note.id}`;
    await navigator.clipboard?.writeText(new URL(path, window.location.origin).toString()).catch(() => undefined);
  }

  dateString(value: string | Date): string {
    return typeof value === "string" ? value : value.toISOString();
  }
}
