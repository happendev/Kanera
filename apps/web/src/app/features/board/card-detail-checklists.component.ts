import { CdkDrag, CdkDragHandle, CdkDragPreview, CdkDropList } from "@angular/cdk/drag-drop";
import type { OverlayRef } from "@angular/cdk/overlay";
import { Overlay } from "@angular/cdk/overlay";
import { TemplatePortal } from "@angular/cdk/portal";
import { NgTemplateOutlet } from "@angular/common";
import type { ElementRef, OnDestroy, TemplateRef } from "@angular/core";
import { ChangeDetectionStrategy, Component, ViewContainerRef, inject, input, signal, viewChild } from "@angular/core";
import type { WireCardChecklist, WireCardChecklistItem } from "@kanera/shared/events";
import { AnchoredPanelDirective } from "../../shared/anchored-panel.directive";
import { AvatarComponent } from "../../shared/avatar.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { DatePickerPopover } from "./date-picker.popover";
import { DescriptionViewerComponent } from "./description-viewer.component";
import { MemberPickerPopover } from "./member-picker.popover";

import type { CardDetailChecklistsModel } from "./card-detail-view-model";

/** Long enough that sweeping the pointer down the list doesn't flash a preview on every row. */
const NOTES_PREVIEW_DELAY_MS = 450;

@Component({
  selector: "k-card-detail-checklists",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, CdkDropList, CdkDrag, CdkDragHandle, CdkDragPreview, AnchoredPanelDirective, AvatarComponent, MemberPickerPopover, DatePickerPopover, TooltipDirective, DescriptionViewerComponent],
  templateUrl: "./card-detail-checklists.component.html",
  styles: `
    :host { display: contents; }
    /* Rendered in the overlay container, outside :host, but still carries this component's scoping attribute. */
    .checklist-notes-preview {
      width: min(380px, calc(100vw - 16px));
      max-height: min(360px, 60dvh);
      overflow: hidden;
      padding: 10px 12px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius);
      background: var(--surface-overlay);
      color: var(--text);
      box-shadow: var(--shadow-pop);
      /* A reading aid only: the pointer passes through, so it never steals the row's hover or clicks. */
      pointer-events: none;
      /* Long notes fade out rather than scroll; the drawer is where they are read in full. */
      mask-image: linear-gradient(to bottom, #000 calc(100% - 32px), transparent);
      animation: checklist-notes-preview-in var(--motion-fast) ease-out;
    }
    .checklist-notes-preview-title {
      margin: 0 0 6px;
      font-size: var(--text-sm);
      font-weight: 600;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }
    @keyframes checklist-notes-preview-in { from { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .checklist-notes-preview { animation: none; } }
  `,
})
export class CardDetailChecklistsComponent implements OnDestroy {
  private readonly overlay = inject(Overlay);
  private readonly viewContainerRef = inject(ViewContainerRef);

  readonly model = input.required<CardDetailChecklistsModel>();
  readonly addItemInput = viewChild<ElementRef<HTMLInputElement>>("addItemInput");
  readonly addChecklistInput = viewChild<ElementRef<HTMLInputElement>>("addChecklistInput");
  readonly checklistTitleInput = viewChild<ElementRef<HTMLInputElement>>("checklistTitleInput");
  readonly checklistItemInput = viewChild<ElementRef<HTMLInputElement>>("checklistItemInput");
  readonly checklistList = viewChild.required<TemplateRef<{ checklists: WireCardChecklist[]; showItemMeta: boolean }>>("checklistList");
  private readonly notesPreviewTemplate = viewChild.required<TemplateRef<unknown>>("notesPreview");

  /** The item whose notes are previewed under the pointer. */
  readonly notesPreviewItem = signal<WireCardChecklistItem | null>(null);
  private notesPreviewRef: OverlayRef | null = null;
  private notesPreviewTimer: number | null = null;
  private pointer = { x: 0, y: 0 };

  /**
   * Hovering an item that has notes previews them at the pointer, so they can be skimmed without
   * opening the drawer. Mouse only: touch has no hover, and a tap already opens the drawer.
   */
  startNotesPreview(event: PointerEvent, item: WireCardChecklistItem) {
    if (event.pointerType !== "mouse" || event.buttons !== 0 || !item.description?.trim()) return;
    this.hideNotesPreview();
    this.pointer = { x: event.clientX, y: event.clientY };
    this.notesPreviewTimer = window.setTimeout(() => this.showNotesPreview(item), NOTES_PREVIEW_DELAY_MS);
  }

  /** Until it shows, the preview follows the pointer; once shown it stays put so it can be read. */
  trackNotesPreview(event: PointerEvent) {
    this.pointer = { x: event.clientX, y: event.clientY };
  }

  hideNotesPreview() {
    if (this.notesPreviewTimer !== null) window.clearTimeout(this.notesPreviewTimer);
    this.notesPreviewTimer = null;
    this.notesPreviewRef?.dispose();
    this.notesPreviewRef = null;
    this.notesPreviewItem.set(null);
  }

  ngOnDestroy() {
    this.hideNotesPreview();
  }

  private showNotesPreview(item: WireCardChecklistItem) {
    this.notesPreviewTimer = null;
    this.notesPreviewItem.set(item);
    const offset = 14;
    // Below-right of the pointer first, then flipped to whichever side has room; push keeps a long
    // preview on screen when no side fits it whole.
    const positionStrategy = this.overlay.position()
      .flexibleConnectedTo(this.pointer)
      .withPositions([
        { originX: "start", originY: "bottom", overlayX: "start", overlayY: "top", offsetX: offset, offsetY: offset },
        { originX: "start", originY: "top", overlayX: "start", overlayY: "bottom", offsetX: offset, offsetY: -offset },
        { originX: "start", originY: "bottom", overlayX: "end", overlayY: "top", offsetX: -offset, offsetY: offset },
        { originX: "start", originY: "top", overlayX: "end", overlayY: "bottom", offsetX: -offset, offsetY: -offset },
      ])
      .withViewportMargin(8)
      .withPush(true);
    this.notesPreviewRef = this.overlay.create({ positionStrategy, scrollStrategy: this.overlay.scrollStrategies.close() });
    this.notesPreviewRef.attach(new TemplatePortal(this.notesPreviewTemplate(), this.viewContainerRef));
  }
}
