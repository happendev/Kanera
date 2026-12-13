import type { ElementRef } from "@angular/core";
import { Injectable, computed, inject, signal, type Signal } from "@angular/core";
import { ALLOWED_ATTACHMENT_EXTENSIONS, ALLOWED_ATTACHMENT_MIME } from "@kanera/shared/attachments";
import type { CardAttachmentRow, WireCard, WireCardSummary } from "@kanera/shared/events";
import { ApiClient } from "../../core/api/api.client";
import { MediaDownloadService } from "../../core/media/media-download.service";
import { visibleSignedMediaUrl } from "../../core/media/signed-media-url";
import { attachmentIconClass } from "../../shared/attachment-icons";
import { attachmentPreviewType, type AttachmentPreviewType } from "../../shared/attachment-preview";
import { openAttachmentPreview, toLightboxAttachments } from "../../shared/attachments/attachment-lightbox";
import { AttachmentUploadQueue } from "../../shared/attachments/attachment-upload-queue.service";
import {
  clipboardAttachmentFiles,
  dragTargetElement,
  fileDragActiveSignal,
  hasDraggedFiles,
  isEditablePasteTarget,
  isEditorDropTarget,
} from "../../shared/attachments/file-transfer";
import { formatFeedTime } from "../../shared/date-format";
import { ToastService } from "../../shared/toast.service";
import { BoardState } from "./board-state";
import { formatAttachmentBytes } from "./card-detail-text.util";
import type { ImageLightboxItem } from "./image-lightbox.component";
import { ImageLightboxService } from "./image-lightbox.service";

export interface CardDetailAttachmentsHost {
  card: Signal<WireCard | WireCardSummary>;
  canEdit: Signal<boolean>;
  attachments: Signal<CardAttachmentRow[]>;
  panel: Signal<ElementRef<HTMLElement> | undefined>;
}

/**
 * Owns attachment presentation, lightbox preview navigation across every card-detail surface,
 * drag/drop/paste upload handling, cover image selection, undoable deletion, and downloads.
 */
@Injectable()
export class CardDetailAttachmentsService {
  private readonly api = inject(ApiClient);
  private readonly state = inject(BoardState);
  private readonly toasts = inject(ToastService);
  private readonly mediaDownloads = inject(MediaDownloadService);
  readonly imageLightbox = inject(ImageLightboxService);
  readonly uploads = inject(AttachmentUploadQueue);

  private host!: CardDetailAttachmentsHost;

  readonly acceptAttr = [
    ...Object.keys(ALLOWED_ATTACHMENT_MIME),
    ...ALLOWED_ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`),
  ].join(",");

  /**
   * Attachments whose delete is deferred behind an undo toast. They vanish from every surface
   * (list, lightbox, cover) at once while the DELETE waits for the toast to expire; Undo just
   * clears the id. Keyed locally because the store's rows are owned by the realtime feed.
   */
  readonly pendingDeletedAttachmentIds = signal<ReadonlySet<string>>(new Set());
  readonly visibleAttachments = computed(() => {
    const hidden = this.pendingDeletedAttachmentIds();
    const attachments = this.host.attachments();
    return hidden.size === 0 ? attachments : attachments.filter((a) => !hidden.has(a.id));
  });

  // Derived so the existing drag/paste guards and dropzone label keep working unchanged.
  readonly uploadingAttachment = computed(() => this.uploads.busy());
  readonly attachmentDragActive = fileDragActiveSignal();

  // Keep every format the shared lightbox can render in attachment order so navigation can cross
  // images, playback media, and documents without exposing download-only files in the sequence.
  readonly lightboxAttachments = computed(() => toLightboxAttachments(this.visibleAttachments()));
  readonly lightboxItems = computed<ImageLightboxItem[]>(() =>
    this.lightboxAttachments().map(({ id: _id, ...item }) => item),
  );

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
      subtitleParts: $localize`:Attachment details line - uploader, upload time and file size:${attachment.uploadedByName}:person: • ${formatFeedTime(attachment.createdAt)}:time: • ${this.formatBytes(attachment.byteSize)}:size:`.split(" • "),
    },
  ])));

  readonly coverUrl = computed((): string | null => {
    const card = this.host.card();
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

  attach(host: CardDetailAttachmentsHost): void {
    this.host = host;
    // path is read lazily at send time, so configuring here (before card() resolves) is safe.
    // Apply the upload response directly as well as the realtime echo, so a missed socket event
    // never leaves a successful upload looking like it failed (its progress row is already gone).
    this.uploads.configure({
      path: () => `/cards/${this.host.card().id}/attachments`,
      onUploaded: (row) => this.state.applyAttachmentCreated(row as CardAttachmentRow, "upload"),
    });
  }

  openCoverLightbox(event?: Event): void {
    const url = this.coverUrl();
    if (!url) return;

    const coverId = this.host.card().coverAttachmentId;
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

  openInlineAttachment(attachment: {
    src: string;
    fileName: string;
    mediaType: AttachmentPreviewType;
    mimeType: string;
  }, event?: Event): void {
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

  async onAttachmentSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    await this.uploadAttachmentFiles(files);
  }

  onDocumentAttachmentDragOver(event: DragEvent): void {
    if (!this.host.canEdit()) return;
    this.onAttachmentDragOver(event);
  }

  async onDocumentAttachmentDrop(event: DragEvent): Promise<void> {
    if (!this.host.canEdit()) return;
    await this.onAttachmentDrop(event);
  }

  handleAttachmentDragCapture(event: DragEvent): void {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    if (!this.host.canEdit() || !this.isDragInsidePanel(event) || isEditorDropTarget(event.target) || isEditablePasteTarget(event.target)) {
      this.attachmentDragActive.set(false);
    }
  }

  onAttachmentDragOver(event: DragEvent): void {
    if (!this.shouldHandleAttachmentDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (!this.uploadingAttachment()) this.attachmentDragActive.set(true);
  }

  async onAttachmentDrop(event: DragEvent): Promise<void> {
    if (!this.shouldHandleAttachmentDrag(event)) return;
    event.preventDefault();
    this.attachmentDragActive.set(false);
    await this.uploadAttachmentFiles(Array.from(event.dataTransfer?.files ?? []));
  }

  async onCardDetailPaste(event: ClipboardEvent): Promise<void> {
    if (event.defaultPrevented || !this.host.canEdit() || isEditablePasteTarget(event.target)) return;

    const files = clipboardAttachmentFiles(event.clipboardData);
    if (files.length === 0) return;

    event.preventDefault();
    await this.uploadAttachmentFiles(files);
  }

  async setCover(attachmentId: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const isCurrent = this.host.card().coverAttachmentId === attachmentId;
    await this.api.patch(`/cards/${this.host.card().id}/cover`, { attachmentId: isCurrent ? null : attachmentId });
  }

  async confirmDeleteAttachment(attachmentId: string, fileName: string): Promise<void> {
    if (!this.host.canEdit()) return;
    const cardId = this.host.card().id;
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
    return formatAttachmentBytes(n);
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

  async downloadAttachment(url: string, fileName: string): Promise<void> {
    await this.mediaDownloads.download(url, fileName);
  }

  private openAttachmentPreview(attachmentId: string, mediaType: AttachmentPreviewType, event?: Event): boolean {
    return openAttachmentPreview(this.imageLightbox, this.lightboxAttachments(), attachmentId, mediaType, event);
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
    const panel = this.host.panel()?.nativeElement;
    if (!panel) return false;
    const target = dragTargetElement(event);
    return Boolean(target && panel.contains(target));
  }

  private async uploadAttachmentFiles(files: File[]): Promise<void> {
    if (!this.host.canEdit() || files.length === 0) return;
    // Validation, per-file progress, retry, and error formatting all live in the queue; the new
    // attachment lands in attachments() via the card:attachment:created realtime event.
    this.uploads.add(files);
  }
}
