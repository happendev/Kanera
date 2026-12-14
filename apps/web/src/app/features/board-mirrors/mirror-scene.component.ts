import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component } from "@angular/core";
import { translateTemplateText } from "../../core/i18n/workspace-template.messages";

/**
 * Animated explainer for board mirrors, shown in the mirrors dialog while a board has none.
 *
 * One SVG plays a single loop by itself (CSS keyframes, no timers or paging), matching the
 * onboarding workspace scene. It tells the story kanera-site's board-sync diagram tells: a client
 * board's bugs list feeding an internal Development board's queue.
 *   1. A mirror links the client board's bugs list to the Development board's queue.
 *   2. A card lands in the bugs list and a copy travels along the link into the queue.
 *   3. A comment and an attachment added on the source follow it to the copy.
 *   4. The Development team assigns the copy; that change heads back and is stopped, because
 *      syncing is one-way. Assignees are deliberately not a mirror facet (see converge.ts in the
 *      API), so this is the honest example of a target-side edit that stays on the target.
 *
 * Every element is drawn at its finished position and the keyframes only describe how it gets
 * there, so the layout never moves and the dialog's height stays fixed while it plays. Reduced
 * motion drops the animation and shows that finished picture. The SVG is decorative; the captions
 * under it all stay in the DOM, so screen readers get the whole story as text in one pass.
 */

const CAPTIONS: readonly string[] = [
  $localize`:Board mirror explainer animation caption, step 1 of 4:A mirror links a list on one board to a list on another board.`,
  $localize`:Board mirror explainer animation caption, step 2 of 4:Cards created in or moved into that list are copied to the target board.`,
  $localize`:Board mirror explainer animation caption, step 3 of 4:Comments, attachments, checklists and descriptions keep syncing to the copy.`,
  $localize`:Board mirror explainer animation caption, step 4 of 4:Changes made on the copy never flow back to the source.`,
];

@Component({
  selector: "k-mirror-scene",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  templateUrl: "./mirror-scene.component.html",
  styleUrl: "./mirror-scene.component.scss",
})
export class MirrorSceneComponent {
  // Board names reuse strings that are already translated: the example client board from the
  // onboarding scene and the Development name from the built-in workspace templates.
  protected readonly sourceName = $localize`:Example board name in a diagram:Client A`;
  protected readonly targetName = translateTemplateText("Development");
  protected readonly captions = CAPTIONS;
}
