import type { ElementRef } from "@angular/core";
import { ChangeDetectionStrategy, Component, afterNextRender, input, output, viewChild } from "@angular/core";
import { DescriptionViewerComponent } from "./description-viewer.component";

/**
 * Stands in for `k-description-editor` while its chunk loads (`@loading`) or after it failed to
 * load (`@error`). The editor is deferred because TipTap is the largest chunk in the app, so the
 * first edit in a session can wait on it.
 *
 * It holds focus in a visually hidden, read-only text field. Without one, entering edit mode
 * removed the viewer and left focus on the card panel, so early typing reached the card's
 * single-key shortcuts ("e" edits the title, "s" watches the card). A text field makes them stand
 * down. The editor takes focus itself when it arrives. Meanwhile the current text is shown
 * formatted, in a frame sized like the editor, so the swap neither flashes raw markdown nor moves
 * the page. On failure it offers the only way out, as Cancel otherwise lives inside the editor.
 */
@Component({
  selector: "k-editor-pending",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DescriptionViewerComponent],
  template: `
    <!-- mousedown keeps focus in the field: the frame is not focusable, so a click would move it to the panel. -->
    <div class="ep-frame" [class.is-compact]="compact()" [attr.aria-busy]="failed() ? null : 'true'" (mousedown)="$event.preventDefault()">
      <textarea #field class="ep-field" readonly [value]="text()" aria-label="Loading the editor" i18n-aria-label="Accessible name of the read-only text shown while the text editor loads"
        (keydown.escape)="cancel.emit(); $event.stopPropagation()"></textarea>
      @if (text().trim()) {
      <k-description-viewer [value]="text()" [handleImageClicks]="false" />
      }
    </div>
    @if (failed()) {
    <div class="ep-failed" role="alert">
      <span i18n="Shown in place of the text editor when it could not be downloaded">Couldn't load the editor. Check your connection and try again.</span>
      <button type="button" class="ghost sm" (click)="cancel.emit()" i18n="Button: leave editing when the text editor could not load">Cancel</button>
    </div>
    }
  `,
  styles: `
    :host { display: block; }

    /* Framed and sized like the editor's shell and content area. */
    .ep-frame {
      position: relative;
      min-height: 160px;
      max-height: 60dvh;
      padding: 10px 12px;
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-md, 8px);
      background: var(--surface);
      overflow-y: auto;
      box-sizing: border-box;
      cursor: progress;
    }

    .ep-frame.is-compact {
      min-height: 72px;
    }

    /* Visually hidden but focusable. Compound selector: the global textarea reset out-ranks a bare class. */
    textarea.ep-field {
      position: absolute;
      width: 1px;
      height: 1px;
      min-height: 0;
      padding: 0;
      border: 0;
      opacity: 0;
      overflow: hidden;
      clip-path: inset(50%);
      pointer-events: none;
    }

    .ep-failed {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 8px;
      color: var(--text-muted);
      font-size: var(--text-sm);
    }
  `,
})
export class EditorPendingComponent {
  /** The text being edited (markdown), shown formatted while the editor loads. */
  readonly text = input("");
  /** Comment and checklist editors are compact, like their editors. */
  readonly compact = input(false);
  /** The editor's chunk failed to load: say so and offer Cancel. */
  readonly failed = input(false);
  readonly cancel = output();

  private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement>>("field");

  constructor() {
    // preventScroll: the field sits at the frame's top, and the frame itself should not jump.
    afterNextRender(() => this.field().nativeElement.focus({ preventScroll: true }));
  }
}
