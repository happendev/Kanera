import type { WorkspaceTemplateCounts, WorkspaceTemplateOmission, WorkspaceTemplateSection } from "@kanera/shared/dto";
import { icu } from "../../core/i18n/icu";
import { automationTriggerEventLabel } from "../workspace-settings/automations/automation-presentation.util";

type OmittedAutomation = Extract<WorkspaceTemplateOmission, { kind: "automation" }>["automation"];
type OmittedStep = Extract<WorkspaceTemplateOmission, { kind: "automation_step" }>;

/** Everything that happened to one automation, or one kind of change to the rest of the setup. */
export interface OmissionGroup {
  title: string;
  details: string[];
}

function countLabel(section: WorkspaceTemplateSection, count: number): string {
  switch (section) {
    case "lists": return icu($localize`:What a template contains:{count, plural, one {# list} other {# lists}}`, { count });
    case "customFields": return icu($localize`:What a template contains:{count, plural, one {# field} other {# fields}}`, { count });
    case "labels": return icu($localize`:What a template contains:{count, plural, one {# label} other {# labels}}`, { count });
    case "checklistTemplates": return icu($localize`:What a template contains:{count, plural, one {# checklist} other {# checklists}}`, { count });
    case "automations": return icu($localize`:What a template contains:{count, plural, one {# automation} other {# automations}}`, { count });
    case "cards": return icu($localize`:What a template contains:{count, plural, one {# card} other {# cards}}`, { count });
  }
}

const SECTIONS: readonly WorkspaceTemplateSection[] = ["lists", "customFields", "labels", "checklistTemplates", "automations", "cards"];

/** "4 lists", "2 fields" and so on, leaving out what the template has none of. */
export function templateCountLabels(counts: WorkspaceTemplateCounts): string[] {
  return SECTIONS.filter((section) => counts[section] > 0).map((section) => countLabel(section, counts[section]));
}

function triggerLabel({ triggerType, target }: OmittedAutomation): string {
  switch (triggerType) {
    case "card_enters_list": return $localize`:Automation title; a list name follows:Card enters ${target ?? $localize`:Unconfigured automation trigger target:a list`}:list:`;
    case "card_leaves_list": return $localize`:Automation title; a list name follows:Card leaves ${target ?? $localize`:Unconfigured automation trigger target:a list`}:list:`;
    case "card_label_set": return $localize`:Automation title; a label name follows:Label set to ${target ?? $localize`:Unconfigured automation trigger target:a label`}:label:`;
    case "card_assigned_to_user": return $localize`:Automation title; member names follow:Card assigned to ${$localize`:Unconfigured automation trigger target:selected users`}:members:`;
    case "custom_field_value_changed": return $localize`:Automation title; "field = value" follows:Custom field changes to ${target ?? $localize`:Unconfigured automation trigger target:a selected value`}:condition:`;
    default: return automationTriggerEventLabel({ triggerType, applyOnCreate: false, applyOnMove: false });
  }
}

/** Only the steps a template can leave out need a name here. */
function stepLabel(type: OmittedStep["actionType"]): string {
  switch (type) {
    case "add_labels": return $localize`:Automation action option:Add labels`;
    case "remove_labels": return $localize`:Automation action option:Remove labels`;
    case "add_assignees": return $localize`:Automation action option:Add assignees`;
    case "remove_assignees": return $localize`:Automation action option:Remove assignees`;
    case "apply_checklists": return $localize`:Automation action option:Apply a checklist`;
    case "populate_custom_field": return $localize`:Automation action option:Set custom field`;
    case "call_webhook": return $localize`:Automation action option:Call a webhook`;
    default: return $localize`:Automation action option:Move to list`;
  }
}

function stepDetail({ actionType, reason }: OmittedStep): string {
  const step = stepLabel(actionType);
  switch (reason) {
    case "people": return $localize`:Why one step of an automation is not saved in a template:Step left out: ${step}:step: (names specific people)`;
    case "webhook": return $localize`:Why one step of an automation is not saved in a template:Step left out: ${step}:step: (webhooks stay with this setup)`;
    case "missing_item": return $localize`:Why one step of an automation is not saved in a template:Step left out: ${step}:step: (uses something that was deleted or not saved)`;
  }
}

function automationDetail(reason: Extract<WorkspaceTemplateOmission, { kind: "automation" }>["reason"]): string {
  switch (reason) {
    case "people": return $localize`:Why an automation is not saved in a template:Not saved: it depends on specific people`;
    case "missing_item": return $localize`:Why an automation is not saved in a template:Not saved: it uses something that was deleted or not saved`;
    case "no_steps": return $localize`:Why an automation is not saved in a template:Not saved: it has no steps left`;
  }
}

/** Words what a template leaves out or changes, with each automation's entries together. */
export function describeOmissions(omissions: readonly WorkspaceTemplateOmission[]): OmissionGroup[] {
  const groups = new Map<string, OmissionGroup>();
  const add = (key: string, title: string, detail: string) => {
    const group = groups.get(key);
    if (group) group.details.push(detail);
    else groups.set(key, { title, details: [detail] });
  };
  for (const omission of omissions) {
    switch (omission.kind) {
      case "automation":
      case "automation_step":
      case "mentions": {
        const { automation } = omission;
        const title = $localize`:Names one automation by its place in the list and what starts it:Automation ${automation.number}:number:: ${triggerLabel(automation)}:trigger:`;
        const detail = omission.kind === "automation" ? automationDetail(omission.reason)
          : omission.kind === "automation_step" ? stepDetail(omission)
          : $localize`:How a template changes a comment automation:Mentions in its comment become plain names`;
        add(`automation-${automation.number}`, title, detail);
        break;
      }
      case "over_limit":
        add("over_limit", $localize`:Heading above items that did not fit in a template:Too many to save`,
          $localize`:Items that did not fit in a template, e.g. 3 labels (the limit is 64):${countLabel(omission.section, omission.count)}:items: (the limit is ${omission.limit}:limit:)`);
        break;
      case "renamed":
        add("renamed", $localize`:Heading above items whose names a template changes:Renamed, because names must be unique`,
          $localize`:An item saved in a template under another name:${omission.from}:from: is saved as ${omission.to}:to:`);
        break;
      case "completed_cards":
        add("completed_cards", $localize`:Heading above the number of finished cards a template leaves out:Completed cards`, countLabel("cards", omission.count));
        break;
    }
  }
  return [...groups.values()];
}
