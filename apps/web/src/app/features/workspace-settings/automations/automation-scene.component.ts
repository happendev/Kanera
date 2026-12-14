import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component } from "@angular/core";
import { translateTemplateText } from "../../../core/i18n/workspace-template.messages";

/**
 * Animated explainer for the automations empty state: what one automation does, in a glance.
 *
 * One SVG plays a single loop by itself (CSS keyframes, no timers or paging), in the same spirit as
 * the onboarding workspace explainer. It tells the story with the product's real vocabulary: a
 * "Card enters a list" event, then the "Add labels", "Add assignees" and "Set due date" actions.
 *   1. A rule strip with empty slots fills in its trigger: a card entering Review.
 *   2. Its three actions drop into place.
 *   3. A card is dragged from Doing into Review. The rule fires, a pulse runs from it to the card,
 *      and the card picks up the label, the assignee and the due date by itself.
 *   4. A second card follows and gets exactly the same, because the automation runs every time.
 *
 * Every element is drawn at its finished position and the keyframes only describe how it gets
 * there, so the layout never moves and the page height stays fixed while it plays. Reduced motion
 * drops the animation and shows that finished picture (both cards in Review, fully set up). The SVG
 * is decorative; the captions under it all stay in the DOM, so screen readers get the story as text.
 */

interface SceneColumn {
  key: "doing" | "review" | "done";
  name: string;
  color: string;
  x: number;
}

// Board geometry, in SVG units: three 116-wide columns with 10 gaps inside a 392-wide board, so the
// gutter between Review and Done sits at x 303, which is where the rule's pulse runs down.
const COLUMNS: readonly SceneColumn[] = [
  // Template list names, so they arrive already translated.
  { key: "doing", name: translateTemplateText("Doing"), color: "var(--color-blue)", x: 56 },
  { key: "review", name: translateTemplateText("Review"), color: "var(--color-amber)", x: 182 },
  { key: "done", name: translateTemplateText("Done"), color: "var(--color-green)", x: 308 },
];

interface StaticCard {
  x: number;
  y: number;
  /** Title bar width, so the cards don't all look the same. */
  title: number;
  label?: string;
  avatar?: string;
  /** Already in Review, so it carries the rule's results like the cards that follow it. */
  ruled?: boolean;
}

// Cards that never move. Card positions are column x + 8 and rows at y 124 / 176 / 228.
const STATIC_CARDS: readonly StaticCard[] = [
  { x: 190, y: 124, title: 58, ruled: true },
  { x: 316, y: 124, title: 56, label: "var(--color-green)" },
  { x: 316, y: 176, title: 70, avatar: "var(--color-rose)" },
];

const CAPTIONS: readonly string[] = [
  $localize`:Automations explainer animation caption, step 1 of 4:Pick a trigger, such as a card entering a list.`,
  $localize`:Automations explainer animation caption, step 2 of 4:Add the actions it should take, like a label, an assignee and a due date.`,
  $localize`:Automations explainer animation caption, step 3 of 4:When a card enters the list, the automation applies its actions.`,
  $localize`:Automations explainer animation caption, step 4 of 4:Kanera does the rest, every time.`,
];

@Component({
  selector: "k-automation-scene",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  templateUrl: "./automation-scene.component.html",
  styleUrl: "./automation-scene.component.scss",
})
export class AutomationSceneComponent {
  protected readonly columns = COLUMNS;
  protected readonly review = COLUMNS[1];
  protected readonly staticCards = STATIC_CARDS;
  protected readonly captions = CAPTIONS;
}
