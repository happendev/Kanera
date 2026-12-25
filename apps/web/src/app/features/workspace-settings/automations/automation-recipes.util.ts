import type { WorkspaceFeatures } from "@kanera/shared/workspace-features";
import type { AutomationActionBody, AutomationTriggerTypeDto, CustomFieldTypeName } from "@kanera/shared/dto";
import type { WireCardLabel, WireChecklistTemplate, WireCustomField } from "@kanera/shared/events";
import type { List } from "@kanera/shared/schema";

type AutomationTriggerTypeName = AutomationTriggerTypeDto;

// ─── Example automations ──────────────────────────────────────────────────────
//
// The catalogue behind the empty state and the toolbar's Examples menu. Each example follows a rule a
// real team would keep switched on, and most are the automations the workspace templates
// (`@kanera/shared/workspace-templates`) ship with, generalised to whatever the workspace named its
// lists, labels and fields. Not invented-for-the-UI filler.
//
// Two rules keep an example honest, both learned from getting it wrong:
//
//  1. Ingredients are matched by name or not used at all, and an example a workspace cannot build
//     realistically is greyed out rather than built from guesses. No "first label", "first text
//     field" or "first/last list" fallback: they produced rules such as "fill Branch with the current
//     month" or "give every Wishlist card a deadline of tomorrow". The one structural rule is that
//     review and done lists are looked for after the in-progress list.
//  2. The sentence is built from the actions that actually resolved, so what the menu promises and
//     what gets created cannot drift. An optional action that found no matching label simply drops
//     out of both. A recipe with nothing left to do, or an unresolvable trigger, is offered greyed
//     out with `requirement` naming the missing piece.
export type AutomationRecipeContext = {
  lists: List[];
  labels: WireCardLabel[];
  templates: WireChecklistTemplate[];
  fields: WireCustomField[];
  features: WorkspaceFeatures;
};
/** Trigger target + actions only; the trigger type is the recipe's own. Everything else on the create DTO takes its default. */
export type AutomationRecipeBody = {
  triggerListId?: string;
  triggerLabelId?: string;
  triggerThresholdSource?: "workspace" | "custom_field";
  triggerCustomFieldId?: string;
  triggerThresholdUnit?: "hours" | "days";
  applyOnCreate?: boolean;
  applyOnMove?: boolean;
  actions: AutomationActionBody[];
};
export const automationRecipeGroups = ["intake", "progress", "planning", "wrap-up"] as const;
export const automationRecipeGroupLabels: Record<(typeof automationRecipeGroups)[number], string> = {
  intake: $localize`:Group heading in the example automations menu:Intake`,
  progress: $localize`:Group heading in the example automations menu:In progress`,
  planning: $localize`:Group heading in the example automations menu - start dates and dependencies:Planning`,
  "wrap-up": $localize`:Group heading in the example automations menu:Wrap-up`,
};
export type AutomationRecipeGroup = (typeof automationRecipeGroups)[number];
export type AutomationRecipe = {
  id: string;
  group: AutomationRecipeGroup;
  icon: string;
  title: string;
  /**
   * Declared up front rather than inside `resolve` so the catalogue can drop an example whose
   * trigger needs a planning feature this workspace has switched off: the rule would never run, and
   * greying it out would advertise a feature the admin chose not to have.
   */
  triggerType: AutomationTriggerTypeName;
  /** Generic wording, shown when this workspace cannot build the example yet. */
  detail: string;
  /** The missing piece, phrased as what to add. Only surfaced when `resolve` returns null. */
  requirement: string | ((features: WorkspaceFeatures) => string);
  resolve: (ctx: AutomationRecipeContext) => { detail: string; body: AutomationRecipeBody } | null;
};
/** The resolved row the templates render. */
export type AutomationRecipeOption = {
  id: string;
  group: AutomationRecipeGroup;
  icon: string;
  title: string;
  detail: string;
  available: boolean;
  requirement: string;
};

/** Lower-cased words separated by single spaces, with a leading space so every word starts after one. */
function recipeMatchText(name: string): string {
  return ` ${name.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")}`;
}

/**
 * First item with a word that starts with one of `hints`. Hint order is preference order, so a
 * workspace with both "Review" and "QA" lists gets the one the recipe is really about.
 *
 * Word starts rather than substrings: "live" must not find "Delivery", nor "complete" find
 * "Incomplete", and a wrong match here is a rule that completes or re-dates the wrong cards.
 */
function matchNamed<T>(items: readonly T[], hints: readonly string[], nameOf: (item: T) => string): T | undefined {
  const named = items.map((item) => ({ item, text: recipeMatchText(nameOf(item)) }));
  for (const hint of hints) {
    const found = named.find((entry) => entry.text.includes(` ${hint}`));
    if (found) return found.item;
  }
  return undefined;
}

const matchRecipeList = (lists: List[], hints: readonly string[]) => matchNamed(lists, hints, (list) => list.name);
const matchRecipeLabel = (labels: WireCardLabel[], hints: readonly string[]) => matchNamed(labels, hints, (label) => label.name);
const matchRecipeTemplate = (templates: WireChecklistTemplate[], hints: readonly string[]) => matchNamed(templates, hints, (template) => template.title);
const matchRecipeField = (fields: WireCustomField[], type: CustomFieldTypeName, hints: readonly string[]) =>
  matchNamed(fields.filter((field) => field.type === type), hints, (field) => field.name);

// Vocabulary a workspace is likely to use for each workflow stage, taken from the workspace
// templates. Word prefixes, so "escalat" covers both "Escalated" and "Escalation". A hint that is a
// prefix of an unrelated common word ("late" → "Later", "check" → "Check-in") is left out.
const PROGRESS_LIST_HINTS = ["in progress", "progress", "doing", "build", "development", "working"];
const REVIEW_LIST_HINTS = ["review", "qa", "approval", "testing", "validation"];
// Not "live" or "launched": Marketing's Live list is followed by Reporting and Done.
const DONE_LIST_HINTS = ["done", "complete", "finished", "shipped", "resolved", "closed", "won"];
// Every list that ends a card's life, done or not. Ticking a card complete can only move it to the
// done list when there is one way for work to end: Sales has Won and Lost, Recruiting Hired and
// Rejected, and a lost deal ticked complete must not land in Won.
const TERMINAL_LIST_HINTS = [...DONE_LIST_HINTS, "lost", "rejected", "cancel", "abandon", "archive", "won t"];
// Queues for work that has come in from outside and owes someone a reply. Not "inbox" or "backlog":
// a personal inbox or a backlog has no response target.
const REQUEST_LIST_HINTS = ["intake", "support", "request", "ticket", "helpdesk", "incident"];
// Lists for work that has stopped moving (Project Delivery's Blocked, Sales's Follow-up).
const STALLED_LIST_HINTS = ["blocked", "on hold", "stalled", "stuck", "follow up"];
const ESCALATION_LIST_HINTS = ["escalat", "urgent", "expedite"];
const REVIEW_TEMPLATE_HINTS = ["review", "qa", "test", "acceptance", "sign off"];
const RISK_LABEL_HINTS = ["at risk", "risk", "stalled", "stuck"];
const OVERDUE_LABEL_HINTS = ["overdue", "at risk", "risk"];
const ESCALATION_LABEL_HINTS = ["escalat", "urgent", "critical", "expedite"];
const START_LABEL_HINTS = ["up next", "starting", "scheduled"];
const UNBLOCKED_LABEL_HINTS = ["blocked", "waiting", "on hold"];
const CONFLICT_LABEL_HINTS = ["conflict", "at risk", "risk"];
const ACTIVE_LABEL_HINTS = ["active", "in progress", "wip", "working", "started"];
const ESTIMATE_FIELD_HINTS = ["estimate", "planned hours", "budgeted hours"];

/**
 * The list the team works in: the one marked In progress, else one named like it. The marking only
 * counts while time in progress is on; switched off, the admin can no longer see it.
 */
function recipeProgressList({ lists, features }: AutomationRecipeContext): List | undefined {
  return (features.inProgress ? lists.find((list) => list.inProgress) : undefined) ?? matchRecipeList(lists, PROGRESS_LIST_HINTS);
}

/**
 * Lists after the in-progress list, where review and done belong. Searching only these keeps a
 * planning list such as "Planning / Review" from being taken for the review step that follows the
 * work. Without an in-progress list there is no anchor, so every list is searched.
 */
function recipeListsAfterWork(ctx: AutomationRecipeContext): List[] {
  const progress = recipeProgressList(ctx);
  return progress ? ctx.lists.slice(ctx.lists.indexOf(progress) + 1) : ctx.lists;
}

const recipeReviewList = (ctx: AutomationRecipeContext) => matchRecipeList(recipeListsAfterWork(ctx), REVIEW_LIST_HINTS);
const recipeDoneList = (ctx: AutomationRecipeContext) => matchRecipeList(recipeListsAfterWork(ctx), DONE_LIST_HINTS);

/** Lower-cased words of a name with a trailing plural "s" dropped, so "Bugs" meets "Bug". */
function recipeNameWords(name: string): string[] {
  return recipeMatchText(name).trim().split(" ").map((word) => (word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word));
}

/**
 * A list and a label that name the same kind of work ("Bugs / Issues / Feedback" and "Issue / Bug"),
 * which is how the Development Team template labels everything that lands in its bug list. Short
 * words are ignored so "to", "for" and "QA" cannot pair unrelated names, and a label named exactly
 * like the list ("Training" in Training) is skipped: it would only repeat what the list already says.
 */
function matchListAndLabel(lists: List[], labels: WireCardLabel[]): { list: List; label: WireCardLabel } | undefined {
  for (const list of lists) {
    const words = new Set(recipeNameWords(list.name).filter((word) => word.length >= 4));
    const label = labels.find((candidate) =>
      recipeMatchText(candidate.name) !== recipeMatchText(list.name) && recipeNameWords(candidate.name).some((word) => words.has(word)));
    if (label) return { list, label };
  }
  return undefined;
}

// Each recipe's resolved sentence is one translatable message per combination of optional actions
// (never clauses joined in code), so a translator can reorder the whole sentence. The patterns follow
// the automations the workspace templates ship with, which are what real boards on Kanera run.
export const automationRecipeCatalogue: readonly AutomationRecipe[] = [
  {
    id: "label-by-list",
    group: "intake",
    icon: "ti-tag",
    title: $localize`:Example automation title:Label work by where it lands`,
    triggerType: "card_enters_list",
    detail: $localize`:Example automation description:When a card enters a list for one kind of work, such as bugs, add the matching label.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs a list and a label for the same kind of work, such as a Bugs list and a Bug label.`,
    resolve: ({ lists, labels }) => {
      const pair = matchListAndLabel(lists, labels);
      if (!pair) return null;
      return {
        detail: $localize`:Example automation description:When a card enters ${pair.list.name}:list:, add the ${pair.label.name}:label: label.`,
        // Created and moved: the label says what the work is, however it got into the list.
        body: { triggerListId: pair.list.id, applyOnCreate: true, applyOnMove: true, actions: [{ type: "add_labels", config: { labelIds: [pair.label.id] } }] },
      };
    },
  },
  {
    id: "request-response-target",
    group: "intake",
    icon: "ti-calendar-plus",
    title: $localize`:Example automation title:Set a response target for requests`,
    triggerType: "card_enters_list",
    detail: $localize`:Example automation description:When a request is created in your intake or support list, set its due date to 2 days from now.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs an intake, support or requests list.`,
    resolve: ({ lists }) => {
      const intake = matchRecipeList(lists, REQUEST_LIST_HINTS);
      if (!intake) return null;
      return {
        detail: $localize`:Example automation description:When a card is created in ${intake.name}:list:, set its due date to 2 days from now.`,
        body: {
          triggerListId: intake.id,
          // Created only: set_due_date overwrites, so a request moved back to intake would lose the
          // deadline someone agreed with the requester.
          applyOnCreate: true,
          applyOnMove: false,
          actions: [{ type: "set_due_date", config: { offsetDays: 2, slot: "endOfWorkDay" } }],
        },
      };
    },
  },
  {
    id: "start-review",
    group: "progress",
    icon: "ti-checkup-list",
    title: $localize`:Example automation title:Start review consistently`,
    triggerType: "card_enters_list",
    detail: $localize`:Example automation description:When a card enters your review list, apply your review checklist.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs a review or QA list and a review checklist template.`,
    resolve: (ctx) => {
      const review = recipeReviewList(ctx);
      const template = matchRecipeTemplate(ctx.templates, REVIEW_TEMPLATE_HINTS);
      if (!review || !template) return null;
      return {
        detail: $localize`:Example automation description:When a card enters ${review.name}:list:, apply the ${template.title}:checklist: checklist.`,
        // Moves back into review apply nothing new: the server applies a template to a card once.
        body: { triggerListId: review.id, applyOnCreate: true, applyOnMove: true, actions: [{ type: "apply_checklists", config: { templateIds: [template.id] } }] },
      };
    },
  },
  {
    id: "checklists-to-review",
    group: "progress",
    icon: "ti-checkbox",
    title: $localize`:Example automation title:Send finished work to review`,
    triggerType: "all_checklist_items_complete",
    detail: $localize`:Example automation description:When every checklist item on a card is ticked, move it to your review list.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs a review or QA list after your in-progress list.`,
    resolve: (ctx) => {
      // Review, never done: ticking the last item says the work is ready to check, not accepted.
      const review = recipeReviewList(ctx);
      if (!review) return null;
      return {
        detail: $localize`:Example automation description:When every checklist item on a card is ticked, move it to the top of ${review.name}:list:.`,
        body: { actions: [{ type: "move_to_list", config: { listId: review.id, placement: "top" } }] },
      };
    },
  },
  {
    id: "escalate-overdue",
    group: "progress",
    icon: "ti-alarm",
    title: $localize`:Example automation title:Escalate overdue work`,
    triggerType: "due_date_arrives",
    detail: $localize`:Example automation description:When a card's due date arrives, move it to your escalation list, or to the top of its own list.`,
    requirement: $localize`:What an example automation needs before it can be used:Add a list first.`,
    resolve: ({ lists, labels, fields }) => {
      if (!lists.length) return null;
      // The Operations / Support template's SLA rule: an Escalated lane, and a checkbox recording that
      // it happened. Without the lane, the card is pulled to the top of the list it is in.
      const escalation = matchRecipeList(lists, ESCALATION_LIST_HINTS);
      if (escalation) {
        const flag = matchRecipeField(fields, "checkbox", ["escalat"]);
        const actions: AutomationActionBody[] = [{ type: "move_to_list", config: { listId: escalation.id, placement: "top" } }];
        if (flag) actions.push({ type: "populate_custom_field", config: { fieldId: flag.id, onlyIfEmpty: true, value: { kind: "checkbox", checked: true } } });
        return {
          detail: flag
            ? $localize`:Example automation description:When a card's due date arrives, move it to the top of ${escalation.name}:list: and tick ${flag.name}:field:.`
            : $localize`:Example automation description:When a card's due date arrives, move it to the top of ${escalation.name}:list:.`,
          body: { actions },
        };
      }
      const label = matchRecipeLabel(labels, OVERDUE_LABEL_HINTS);
      const actions: AutomationActionBody[] = [{ type: "move_to_top", config: {} }];
      if (label) actions.push({ type: "add_labels", config: { labelIds: [label.id] } });
      return {
        detail: label
          ? $localize`:Example automation description:When a card's due date arrives, move it to the top of its list and add the ${label.name}:label: label.`
          : $localize`:Example automation description:When a card's due date arrives, move it to the top of its list.`,
        body: { actions },
      };
    },
  },
  {
    id: "flag-stalled",
    group: "progress",
    icon: "ti-alert-triangle",
    title: $localize`:Example automation title:Flag stalled work as at risk`,
    triggerType: "card_enters_list",
    detail: $localize`:Example automation description:When a card moves into your blocked or follow-up list, add your at-risk label.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs a blocked or follow-up list and a label like At risk.`,
    resolve: ({ lists, labels }) => {
      // Sales flags a deal in Follow-up as At Risk, and Project Delivery flags Blocked work as Risk,
      // so the risk shows on the card wherever it is viewed. Finish work cleanly takes it off again.
      const stalled = matchRecipeList(lists, STALLED_LIST_HINTS);
      const label = matchRecipeLabel(labels, RISK_LABEL_HINTS);
      if (!stalled || !label) return null;
      return {
        detail: $localize`:Example automation description:When a card enters ${stalled.name}:list:, add the ${label.name}:label: label.`,
        body: { triggerListId: stalled.id, applyOnCreate: true, applyOnMove: true, actions: [{ type: "add_labels", config: { labelIds: [label.id] } }] },
      };
    },
  },
  {
    id: "flag-long-running",
    group: "progress",
    icon: "ti-hourglass-high",
    title: $localize`:Example automation title:Flag work that is dragging on`,
    triggerType: "card_in_progress_too_long",
    detail: $localize`:Example automation description:When a card has been in progress longer than this workspace's limit, flag it and comment on the card.`,
    // Time is only tracked in lists marked In progress, so without one the rule could never fire.
    requirement: $localize`:What an example automation needs before it can be used:Needs a list marked In progress.`,
    resolve: ({ lists, labels, fields }) => {
      if (!lists.some((list) => list.inProgress)) return null;
      const label = matchRecipeLabel(labels, RISK_LABEL_HINTS);
      // With an estimate field the limit is the card's own estimate, which is the question a team with
      // estimates actually asks. Hours unless the field says days.
      const estimate = matchRecipeField(fields, "number", ESTIMATE_FIELD_HINTS);
      const unit = estimate && recipeNameWords(estimate.name).some((word) => word.startsWith("day")) ? "days" : "hours";
      const actions: AutomationActionBody[] = [];
      if (label) actions.push({ type: "add_labels", config: { labelIds: [label.id] } });
      if (estimate) {
        actions.push({ type: "post_comment", config: { template: $localize`:Comment an example automation posts on a card - written in the admin's language when they create the rule:Tracked time on this card has passed its estimate. Check whether the estimate or the scope needs to change.` } });
        return {
          detail: label
            ? $localize`:Example automation description:When tracked time on a card passes its ${estimate.name}:field:, add the ${label.name}:label: label and comment on the card.`
            : $localize`:Example automation description:When tracked time on a card passes its ${estimate.name}:field:, comment on the card.`,
          body: { triggerThresholdSource: "custom_field", triggerCustomFieldId: estimate.id, triggerThresholdUnit: unit, actions },
        };
      }
      actions.push({ type: "post_comment", config: { template: $localize`:Comment an example automation posts on a card - written in the admin's language when they create the rule:This card has been in progress longer than this workspace's limit. Check whether it is stuck or needs splitting up.` } });
      return {
        detail: label
          ? $localize`:Example automation description:When a card has been in progress longer than this workspace's limit, add the ${label.name}:label: label and comment on the card.`
          : $localize`:Example automation description:When a card has been in progress longer than this workspace's limit, comment on the card.`,
        // The workspace's own alert limit (Settings, General), so the rule and the amber chip on the
        // card agree; cards already past it when the rule is switched on are skipped by default.
        body: { triggerThresholdSource: "workspace", actions },
      };
    },
  },
  {
    id: "escalate-consistently",
    group: "progress",
    icon: "ti-flag",
    title: $localize`:Example automation title:Escalate consistently`,
    triggerType: "card_label_set",
    detail: $localize`:Example automation description:When an escalation label is added, pull the card to the top of its list and stamp when it happened.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs a label like Escalated, Urgent or Critical.`,
    resolve: ({ labels, fields }) => {
      // Not "Blocked": blocked work cannot be picked up, so pulling it to the top helps nobody.
      const label = matchRecipeLabel(labels, ESCALATION_LABEL_HINTS);
      if (!label) return null;
      // A date field named for the escalation itself ("Escalation Date"); a generic date field would
      // be stamped with a date that means nothing.
      const sinceField = matchRecipeField(fields, "date", ["escalat", "flagged", "raised"]);
      const actions: AutomationActionBody[] = [{ type: "move_to_top", config: {} }];
      if (sinceField) {
        actions.push({ type: "populate_custom_field", config: { fieldId: sinceField.id, onlyIfEmpty: true, value: { kind: "date", source: "current" } } });
      }
      return {
        detail: sinceField
          ? $localize`:Example automation description:When the ${label.name}:label: label is added, move the card to the top of its list and set ${sinceField.name}:field: to today.`
          : $localize`:Example automation description:When the ${label.name}:label: label is added, move the card to the top of its list.`,
        body: { triggerLabelId: label.id, actions },
      };
    },
  },
  {
    id: "surface-on-start-date",
    group: "planning",
    icon: "ti-player-play",
    title: $localize`:Example automation title:Surface work on its start date`,
    triggerType: "start_date_arrives",
    detail: $localize`:Example automation description:When a card's start date arrives, move it to the top of its list so it is picked up on time.`,
    requirement: $localize`:What an example automation needs before it can be used:Add a list first.`,
    resolve: ({ lists, labels }) => {
      if (!lists.length) return null;
      // Not a move into the in-progress list: the trigger also fires for every open card whose start
      // is already past when the rule is switched on, and a card in review would be dragged backwards.
      const label = matchRecipeLabel(labels, START_LABEL_HINTS);
      const actions: AutomationActionBody[] = [{ type: "move_to_top", config: {} }];
      if (label) actions.push({ type: "add_labels", config: { labelIds: [label.id] } });
      return {
        detail: label
          ? $localize`:Example automation description:When a card's start date arrives, move it to the top of its list and add the ${label.name}:label: label.`
          : $localize`:Example automation description:When a card's start date arrives, move it to the top of its list.`,
        body: { actions },
      };
    },
  },
  {
    id: "pick-up-unblocked",
    group: "planning",
    icon: "ti-lock-open",
    title: $localize`:Example automation title:Pick up unblocked work`,
    triggerType: "card_unblocked",
    detail: $localize`:Example automation description:When a card's last blocker is finished, move it to the top of its list and comment that it is ready.`,
    requirement: $localize`:What an example automation needs before it can be used:Add a list first.`,
    resolve: ({ lists, labels }) => {
      if (!lists.length) return null;
      // A label a team uses to mark waiting work by hand goes once the wait is really over.
      const label = matchRecipeLabel(labels, UNBLOCKED_LABEL_HINTS);
      const actions: AutomationActionBody[] = [{ type: "move_to_top", config: {} }];
      if (label) actions.push({ type: "remove_labels", config: { labelIds: [label.id] } });
      actions.push({ type: "post_comment", config: { template: $localize`:Comment an example automation posts on a card - written in the admin's language when they create the rule:Everything this card was waiting on is finished, so it is ready to pick up.` } });
      return {
        detail: label
          ? $localize`:Example automation description:When a card's last blocker is finished, move it to the top of its list, remove the ${label.name}:label: label and comment that it is ready.`
          : $localize`:Example automation description:When a card's last blocker is finished, move it to the top of its list and comment that it is ready.`,
        body: { actions },
      };
    },
  },
  {
    id: "catch-scheduling-conflicts",
    group: "planning",
    icon: "ti-calendar-exclamation",
    title: $localize`:Example automation title:Catch scheduling conflicts`,
    triggerType: "scheduling_conflict_appears",
    detail: $localize`:Example automation description:When a card is planned to start before one of its blockers finishes, flag it and comment on the card.`,
    requirement: $localize`:What an example automation needs before it can be used:Add a list first.`,
    resolve: ({ lists, labels }) => {
      if (!lists.length) return null;
      const label = matchRecipeLabel(labels, CONFLICT_LABEL_HINTS);
      const actions: AutomationActionBody[] = [];
      if (label) actions.push({ type: "add_labels", config: { labelIds: [label.id] } });
      // No {{schedule.blocker}}: the server blanks it when the blocker sits on another board, and
      // the sentence has to read correctly either way.
      actions.push({ type: "post_comment", config: { template: $localize`:Comment an example automation posts on a card - written in the admin's language when they create the rule:This card is planned to start before one of its blockers finishes. Adjust the dates on the Timeline.` } });
      return {
        detail: label
          ? $localize`:Example automation description:When a card is planned to start before one of its blockers finishes, add the ${label.name}:label: label and comment on the card.`
          : $localize`:Example automation description:When a card is planned to start before one of its blockers finishes, comment on the card.`,
        body: { actions },
      };
    },
  },
  {
    id: "finish-cleanly",
    group: "wrap-up",
    icon: "ti-circle-check",
    title: $localize`:Example automation title:Finish work cleanly`,
    triggerType: "card_enters_list",
    detail: $localize`:Example automation description:When a card reaches your done list, mark it complete and take off any at-risk label.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs a list named Done, Complete or similar.`,
    resolve: (ctx) => {
      // Matched by name only: the last list is as often Archive or Won't do as it is Done.
      const done = recipeDoneList(ctx);
      if (!done) return null;
      // A finished card is no longer at risk, as Sales does for Won and Lost. The due date stays: a
      // finished card's dates are its record on the Timeline, and completed cards never show as overdue.
      const label = matchRecipeLabel(ctx.labels, RISK_LABEL_HINTS);
      const actions: AutomationActionBody[] = [{ type: "set_completion", config: { completed: true } }];
      if (label) actions.push({ type: "remove_labels", config: { labelIds: [label.id] } });
      return {
        detail: label
          ? $localize`:Example automation description:When a card enters ${done.name}:list:, mark it complete and remove the ${label.name}:label: label.`
          : $localize`:Example automation description:When a card enters ${done.name}:list:, mark it complete.`,
        body: { triggerListId: done.id, applyOnCreate: true, applyOnMove: true, actions },
      };
    },
  },
  {
    id: "complete-to-done",
    group: "wrap-up",
    icon: "ti-checks",
    title: $localize`:Example automation title:Move completed work to the done list`,
    triggerType: "card_marked_complete",
    detail: $localize`:Example automation description:When someone ticks a card complete, move it to your done list.`,
    requirement: $localize`:What an example automation needs before it can be used:Needs exactly one list where work ends, such as Done.`,
    resolve: (ctx) => {
      // Only with one way for work to end. Sales has Won and Lost, Support has Resolved and Closed: a
      // ticked card could belong in either, and guessing would file a lost deal under Won.
      const terminal = ctx.lists.filter((list) => matchRecipeList([list], TERMINAL_LIST_HINTS));
      const done = recipeDoneList(ctx);
      if (!done || terminal.length !== 1) return null;
      return {
        detail: $localize`:Example automation description:When someone ticks a card complete, move it to the top of ${done.name}:list:.`,
        // "Someone": automated completions do not fire card_marked_complete, so this cannot chase
        // Finish work cleanly in a loop.
        body: { actions: [{ type: "move_to_list", config: { listId: done.id, placement: "top" } }] },
      };
    },
  },
  {
    id: "reopen-on-return",
    group: "wrap-up",
    icon: "ti-rotate-2",
    title: $localize`:Example automation title:Reopen work that moves back`,
    triggerType: "card_enters_list",
    detail: $localize`:Example automation description:When a completed card returns to your in-progress list, mark it incomplete again.`,
    // The list the workspace marked In progress is the answer; the name hints only cover workspaces
    // that have not marked one yet, or have time in progress switched off (the marking is then
    // hidden, so neither it nor a requirement that names it means anything to the admin). No
    // positional fallback: marking cards incomplete in the wrong list is a destructive guess.
    requirement: (features) => features.inProgress
      ? $localize`:What an example automation needs before it can be used:Needs a list marked In progress.`
      : $localize`:What an example automation needs before it can be used:Needs a list named In progress, Doing or similar.`,
    resolve: (ctx) => {
      const progress = recipeProgressList(ctx);
      if (!progress) return null;
      const label = matchRecipeLabel(ctx.labels, ACTIVE_LABEL_HINTS);
      const actions: AutomationActionBody[] = [{ type: "set_completion", config: { completed: false } }];
      if (label) actions.push({ type: "add_labels", config: { labelIds: [label.id] } });
      return {
        detail: label
          ? $localize`:Example automation description:When a card moves back into ${progress.name}:list:, mark it incomplete and add the ${label.name}:label: label.`
          : $localize`:Example automation description:When a card moves back into ${progress.name}:list:, mark it incomplete.`,
        body: {
          triggerListId: progress.id,
          // Moved only: a card created straight into the in-progress list was never complete.
          applyOnCreate: false,
          applyOnMove: true,
          actions,
        },
      };
    },
  },
  {
    id: "stamp-completion-month",
    group: "wrap-up",
    icon: "ti-calendar-stats",
    title: $localize`:Example automation title:Stamp the month work finished`,
    triggerType: "card_enters_list",
    detail: $localize`:Example automation description:When a card reaches your done list, record the month in your billing or reporting field.`,
    // Only a field that names a month: a text field grabbed by position gets stamped with a value
    // that means nothing to whoever reads the column later.
    requirement: $localize`:What an example automation needs before it can be used:Needs a done list and a text field named for a month or period.`,
    resolve: (ctx) => {
      // The done list rather than card_marked_complete, as the Development Team template does:
      // completions made by Finish work cleanly never fire card_marked_complete.
      const done = recipeDoneList(ctx);
      const field = matchRecipeField(ctx.fields, "text", ["month", "period", "billing"]);
      if (!done || !field) return null;
      return {
        detail: $localize`:Example automation description:When a card enters ${done.name}:list:, fill ${field.name}:field: with the current month.`,
        body: {
          triggerListId: done.id,
          applyOnCreate: true,
          applyOnMove: true,
          // onlyIfEmpty: a card can be reopened and finished again; the month the work first landed
          // in is the one billing wants.
          actions: [{ type: "populate_custom_field", config: { fieldId: field.id, onlyIfEmpty: true, value: { kind: "text_current_date", format: "month" } } }],
        },
      };
    },
  },
];
