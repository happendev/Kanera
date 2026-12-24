import type { CardRelationsResponse } from "@kanera/shared/dto";
import type { WireAgentRun, WireCard, WireCardSummary } from "@kanera/shared/events";
import type { AgentRunStepStatus } from "@kanera/shared/schema";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { icu } from "../../core/i18n/icu";
import { appLocale } from "../../core/i18n/locale";
import { formatDateTime } from "../../shared/date-format";
import type { SegmentedOption } from "../../shared/segmented.component";
import { blockerStatus, hiddenBlockersLabel } from "./card-relations.util";

const CHECKLIST_DRAG_SCROLL_EDGE_PX = 80;
const CHECKLIST_DRAG_SCROLL_MAX_STEP_PX = 20;

const BYTES_FORMAT = new Intl.NumberFormat(appLocale());
const SIZE_FORMAT = new Intl.NumberFormat(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const CARD_DETAIL_TAB_OPTIONS: SegmentedOption<"detail" | "comments">[] = [
  { id: "detail", icon: "file-text", label: $localize`:Tab in card detail on small screens - fields, checklists and attachments:Detail` },
  { id: "comments", icon: "message-circle", label: $localize`:Tab in card detail on small screens - comments and history:Activity` },
];

/** Text the card-detail template binds (tooltips and aria labels that switch with state or carry a name). */
export const CARD_DETAIL_LABELS = {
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

// The detail column is its own scroller, so CDK's document auto-scroll cannot reveal checklist
// rows above or below the viewport. Increase the nudge as the pointer approaches either edge.
// The scroller carries `cdkScrollable` so CDK tracks it as a scrollable parent: that is what makes
// each manual scrollTop change re-sort the drag against the newly revealed rows. Without the
// registration CDK ignores the scroll event and the drop indicator freezes at its pre-scroll slot.
export function checklistDragScrollStep(pointerY: number, top: number, bottom: number): number {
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

export function formatAttachmentBytes(n: number): string {
  // One decimal for KB and MB ("1.5 MB", "1,5 MB"), in the viewer's number format. A no-break space
  // keeps the unit with its number when the attachment subtitle wraps on a phone ("679 / B").
  if (n < 1024) return `${BYTES_FORMAT.format(n)}\u00a0B`;
  if (n < 1024 * 1024) return `${SIZE_FORMAT.format(n / 1024)}\u00a0KB`;
  return `${SIZE_FORMAT.format(n / 1024 / 1024)}\u00a0MB`;
}

export function agentRunStatusLabel(run: WireAgentRun): string {
  switch (run.status) {
    case "running": return $localize`:AI agent run status:Running`;
    case "blocked": return $localize`:AI agent run status - the agent needs input from a person:Needs you`;
    case "succeeded": return $localize`:AI agent run status:Finished`;
    case "failed": return $localize`:AI agent run status:Failed`;
    case "cancelled": return $localize`:AI agent run status:Cancelled`;
    case "stalled": return $localize`:AI agent run status - the agent stopped reporting progress:Stalled`;
  }
}

export function agentRunStartedLabel(run: WireAgentRun): string {
  return $localize`:Tooltip on an AI agent run's last-update time - when the run started:Started ${formatDateTime(run.startedAt)}:time:`;
}

export function agentRunStatusIcon(run: WireAgentRun): string {
  switch (run.status) {
    case "running": return "loader-2";
    case "blocked": return "message-question";
    case "succeeded": return "check";
    case "failed": return "x";
    case "cancelled": return "circle-x";
    case "stalled": return "clock-pause";
  }
}

export interface DependencyChip {
  kind: "blocked" | "clear" | "blocking" | "blocks" | "related";
  icon: string;
  label: string;
  tooltip: string;
}

/**
 * The dependency summary for the status row above the description, beside the time in progress:
 * whether the card can be started, and what else hangs off it, is read before anything else. The
 * Dependencies section further down lists the cards; each chip jumps there. Done work (completed or
 * archived) is not waiting on anything, matching the board tile's Blocked chip, so its blocker
 * status is left out rather than shown as blocked.
 */
export function computeDependencyChips(
  card: WireCard | WireCardSummary,
  relations: CardRelationsResponse["relations"],
  hiddenBlockerCount: number,
): DependencyChip[] {
  const chips: DependencyChip[] = [];
  const status = blockerStatus(relations, hiddenBlockerCount);
  if (status && !(status.blocked && (card.completedAt || card.archivedAt))) {
    chips.push({
      kind: status.blocked ? "blocked" : "clear",
      icon: status.blocked ? "ti-lock" : "ti-lock-open",
      label: status.title,
      tooltip: hiddenBlockerCount ? `${status.title} · ${hiddenBlockersLabel(hiddenBlockerCount)}` : status.title,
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
}

export function initialHideCompletedChecklistItems(): boolean {
  return localStorage.getItem(STORAGE_KEYS.HIDE_COMPLETED_CHECKLIST_ITEMS) === "1";
}

function readCollapsedChecklistsStorage(): Record<string, string[]> | string[] {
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

export function initialCollapsedChecklistIds(cardId: string): Set<string> {
  const stored = readCollapsedChecklistsStorage();
  if (Array.isArray(stored)) return new Set(stored);
  return new Set(stored[cardId] ?? []);
}

export function persistCollapsedChecklistIds(cardId: string, ids: Set<string>): void {
  const stored = readCollapsedChecklistsStorage();
  const next = Array.isArray(stored) ? {} : { ...stored };
  if (ids.size) {
    next[cardId] = [...ids];
  } else {
    delete next[cardId];
  }
  localStorage.setItem(STORAGE_KEYS.COLLAPSED_CHECKLISTS, JSON.stringify(next));
}

export function focusableElements(root: HTMLElement): HTMLElement[] {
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

export function agentRunStepIcon(status: AgentRunStepStatus): string {
  switch (status) {
    case "running": return "loader-2";
    case "done": return "circle-check";
    case "failed": return "circle-x";
    case "skipped": return "circle-minus";
    case "pending": return "circle-dashed";
  }
}

export function agentRunStepStatusLabel(status: AgentRunStepStatus): string {
  switch (status) {
    case "running": return $localize`:Status of one step in an AI agent run:Running`;
    case "done": return $localize`:Status of one step in an AI agent run:Done`;
    case "failed": return $localize`:Status of one step in an AI agent run:Did not pass`;
    case "skipped": return $localize`:Status of one step in an AI agent run:Skipped`;
    case "pending": return $localize`:Status of one step in an AI agent run:Not started`;
  }
}
