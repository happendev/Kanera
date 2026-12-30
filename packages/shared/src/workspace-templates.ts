import type { ColorToken } from "./lib/colors.js";
import type { CardDueDateSlot } from "./lib/due-date-slots.js";

export type WorkspaceTemplateId =
  | "development-team"
  | "agent-workflow"
  | "marketing"
  | "simple-todo"
  | "product-team"
  | "sales-crm"
  | "operations-support"
  | "project-delivery"
  | "event-planning"
  | "client-onboarding"
  | "hiring-pipeline"
  | "blank";

export type WorkspaceTemplateCustomField = {
  name: string;
  icon: string;
  type: "text" | "number" | "checkbox" | "select" | "date" | "url" | "user";
  allowMultiple?: boolean;
  /** Omitted means shown. */
  showOnCard?: boolean;
  options?: { label: string; color?: ColorToken | null }[];
};

export type WorkspaceTemplateLabel = {
  name: string;
  color?: ColorToken | null;
};

export type WorkspaceTemplateChecklist = {
  title: string;
  items: string[];
};

export type WorkspaceTemplateCard = {
  title: string;
  description?: string;
  listName: string;
  labelNames?: string[];
  checklistTemplateTitles?: string[];
  /** Checklists of this card alone, as opposed to ones applied from a checklist template. */
  checklists?: {
    title: string;
    items: {
      text: string;
      description?: string;
      subChecklists?: { title: string; items: { text: string }[] }[];
    }[];
  }[];
};

export type WorkspaceTemplateAutomationTrigger =
  | { type: "card_enters_list"; listName: string; applyOnCreate?: boolean; applyOnMove?: boolean }
  | { type: "card_leaves_list"; listName: string }
  | { type: "due_date_arrives" }
  | { type: "due_date_approaching"; daysBefore: number }
  | { type: "start_date_arrives" }
  | { type: "all_checklist_items_complete" }
  | { type: "card_marked_complete" }
  | { type: "card_unblocked" }
  | { type: "card_blocked" }
  | { type: "scheduling_conflict_appears" }
  | { type: "critical_path_slips" }
  | { type: "card_label_set"; labelName: string }
  | { type: "card_becomes_inactive" }
  | {
      type: "card_in_progress_too_long";
      threshold?:
        | { source: "workspace" }
        | { source: "fixed"; amount: number; unit: "hours" | "days" }
        | { source: "custom_field"; fieldName: string; unit: "hours" | "days" };
      includeExisting?: boolean;
    }
  | {
      type: "custom_field_value_changed";
      fieldName: string;
      value:
        | { kind: "text"; text: string }
        | { kind: "number"; number: number }
        | { kind: "checkbox"; checked: boolean }
        | { kind: "date"; date: string }
        | { kind: "url"; url: string }
        | { kind: "select"; optionLabel: string };
    };

export type WorkspaceTemplateAutomationAction =
  | { type: "add_labels" | "remove_labels"; labelNames: string[] }
  | { type: "apply_checklists"; checklistTemplateTitles: string[] }
  | { type: "set_due_date"; offsetDays: number; slot?: CardDueDateSlot }
  | { type: "clear_due_date" | "move_to_top" | "move_to_bottom" }
  | { type: "set_completion"; completed: boolean }
  | { type: "move_to_list"; listName: string; placement?: "top" | "bottom" }
  | {
      type: "populate_custom_field";
      fieldName: string;
      onlyIfEmpty?: boolean;
      value:
        | { kind: "text"; text: string }
        | { kind: "text_current_date"; format: "date" | "month" | "month_long_short_year" | "month_long_year" | "datetime" }
        | { kind: "number"; number: number }
        | { kind: "date"; source: "fixed"; date: string }
        | { kind: "date"; source: "current" }
        | { kind: "checkbox"; checked: boolean }
        | { kind: "select"; optionLabels: string[] }
        | { kind: "field"; sourceFieldName: string };
    }
  | { type: "post_comment"; template: string };

export type WorkspaceTemplateAutomation = {
  /** Omitted means on. */
  enabled?: boolean;
  trigger: WorkspaceTemplateAutomationTrigger;
  actions: WorkspaceTemplateAutomationAction[];
};

/** The seed content of a template: what built-in templates and an organisation's saved ones share. */
export type WorkspaceTemplateSeed = {
  /**
   * `inProgress` marks the lists where someone is actively doing the work — not queues, waiting or
   * review hand-offs. Those drive "working on" and the time-in-progress clock across the product.
   */
  lists: { name: string; icon: string; color?: ColorToken | null; inProgress?: boolean }[];
  customFields: WorkspaceTemplateCustomField[];
  labels: WorkspaceTemplateLabel[];
  checklistTemplates?: WorkspaceTemplateChecklist[];
  cards?: WorkspaceTemplateCard[];
  automations?: WorkspaceTemplateAutomation[];
};

export type WorkspaceTemplate = WorkspaceTemplateSeed & {
  id: WorkspaceTemplateId;
  name: string;
  description: string;
  icon: string;
  workspaceName: string;
  initialBoardName: string;
};

export const WORKSPACE_TEMPLATES: WorkspaceTemplate[] = [
  {
    id: "development-team",
    name: "Development Team",
    description: "Plan product work, bugs, QA handoffs, and releases for an engineering team.",
    icon: "code",
    workspaceName: "Development",
    initialBoardName: "Engineering",
    lists: [
      { name: "Wishlist", color: "purple", icon: "star" },
      { name: "Planning / Review", color: "violet", icon: "clipboard-list" },
      { name: "Backlog", color: "gray", icon: "list" },
      { name: "Bugs / Issues / Feedback", color: "red", icon: "bug" },
      { name: "Awaiting Feedback", color: "amber", icon: "message-dots" },
      { name: "In Progress", color: "blue", icon: "progress", inProgress: true },
      { name: "Ready for QA", color: "teal", icon: "checklist" },
      { name: "Complete", color: "green", icon: "circle-check" },
    ],
    customFields: [
      { name: "Branch", icon: "git-branch", type: "text" },
      { name: "Billing Hours", icon: "clock-hour-4", type: "number" },
      { name: "Billing Month", icon: "calendar-month", type: "text" },
    ],
    labels: [
      { name: "Support", color: "yellow" },
      { name: "Reporting", color: "orange" },
      { name: "Issue / Bug", color: "red" },
      { name: "Chore", color: "purple" },
      { name: "Feature / Enhancement", color: "blue" },
    ],
    // Example cards (here and in the templates below) give a new board something to look at and
    // move on day one. They are written in the creation transaction and flagged as template-seeded,
    // so they never count as the person's own work, notify anyone or fire automations. Keep them
    // out of lists whose automations would have changed them (terminal lanes that complete cards)
    // and give them the label such an entry rule would have added.
    cards: [
      {
        title: "Plan the next release",
        description: "Agree what ships, who reviews it, and when it goes out.",
        listName: "Planning / Review",
      },
      {
        title: "Set up the project repository",
        description: "Create the repository, branch rules, and CI so the team can start shipping.",
        listName: "Backlog",
        labelNames: ["Chore"],
      },
      {
        title: "Fix the login error on Safari",
        description: "Reproduce the blank screen after sign-in, fix it, and add a regression test.",
        listName: "Bugs / Issues / Feedback",
        labelNames: ["Issue / Bug"],
      },
      {
        title: "Add CSV export to reports",
        description: "Let people download the report table as a CSV file.",
        listName: "In Progress",
        labelNames: ["Feature / Enhancement", "Reporting"],
      },
    ],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Bugs / Issues / Feedback" },
        actions: [{ type: "add_labels", labelNames: ["Issue / Bug"] }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Complete" },
        actions: [
          { type: "set_completion", completed: true },
          {
            type: "populate_custom_field",
            fieldName: "Billing Month",
            onlyIfEmpty: true,
            value: { kind: "text_current_date", format: "month" },
          },
        ],
      },
    ],
  },
  // The lists mirror the agent run lifecycle so a board reads the same as the run chips on its
  // cards: running → Agent Working, blocked → Waiting on Me, succeeded → Review. The Kanera skill
  // and MCP tool descriptions tell agents to move cards into these lists as they change run status;
  // runs themselves never move cards, so people can still drag work wherever they need it.
  {
    id: "agent-workflow",
    name: "Agent Workflow",
    description: "Hand work to AI agents and see at a glance what they are doing, what needs you, and what is ready to review.",
    icon: "robot",
    workspaceName: "Agents",
    initialBoardName: "Agent Work",
    lists: [
      { name: "Backlog", color: "gray", icon: "inbox" },
      { name: "Agent Working", color: "blue", icon: "robot" },
      { name: "Waiting on Me", color: "amber", icon: "user-question" },
      { name: "Review", color: "violet", icon: "eye" },
      { name: "Done", color: "green", icon: "circle-check" },
    ],
    customFields: [
      { name: "Pull Request", icon: "git-pull-request", type: "url" },
    ],
    labels: [
      { name: "Feature", color: "blue" },
      { name: "Bug", color: "red" },
      { name: "Chore", color: "purple" },
      { name: "Research", color: "teal" },
    ],
    cards: [
      {
        title: "Describe a task for your agent",
        description:
          "Write the outcome you want and any constraints, then ask your agent to pick it up. It moves the card to Agent Working while it runs, to Waiting on Me when it needs a decision, and to Review when it is done.",
        listName: "Backlog",
      },
      {
        title: "Research options for error monitoring",
        description: "Compare two or three tools and summarise cost, setup effort, and trade-offs.",
        listName: "Backlog",
        labelNames: ["Research"],
      },
      {
        title: "Update dependencies to the latest minor versions",
        description: "Run the tests after each upgrade and note anything that needed a code change.",
        listName: "Backlog",
        labelNames: ["Chore"],
      },
    ],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Done" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "marketing",
    name: "Marketing",
    description: "Coordinate campaigns, creative production, publishing, approvals, and launch reporting.",
    icon: "speakerphone",
    workspaceName: "Marketing",
    initialBoardName: "Campaigns",
    lists: [
      { name: "Ideas", color: "purple", icon: "bulb" },
      { name: "Briefing", color: "sky", icon: "clipboard" },
      { name: "Copy / Creative", color: "blue", icon: "pencil", inProgress: true },
      { name: "Review", color: "violet", icon: "eye" },
      { name: "Scheduled", color: "cyan", icon: "calendar-event" },
      { name: "Live", color: "emerald", icon: "broadcast" },
      { name: "Reporting", color: "teal", icon: "chart-bar" },
      { name: "Done", color: "green", icon: "circle-check" },
    ],
    customFields: [
      {
        name: "Channel",
        icon: "broadcast",
        type: "select",
        options: [
          { label: "Social", color: "sky" },
          { label: "Email", color: "violet" },
          { label: "Paid", color: "orange" },
          { label: "Content", color: "green" },
          { label: "Event", color: "rose" },
        ],
      },
      { name: "Campaign", icon: "ad", type: "text" },
      { name: "Launch Date", icon: "calendar-event", type: "date" },
      { name: "Budget", icon: "cash", type: "number" },
      { name: "Asset URL", icon: "link", type: "url" },
      { name: "Approved", icon: "checkbox", type: "checkbox" },
    ],
    // The Channel select already classifies the medium, so labels describe intent instead of
    // repeating Social/Email/Paid as a second taxonomy that has to be kept in sync.
    labels: [
      { name: "Campaign", color: "blue" },
      { name: "Launch", color: "rose" },
      { name: "Evergreen", color: "green" },
      { name: "Brand", color: "violet" },
      { name: "Urgent", color: "red" },
    ],
    // Nothing starts in Scheduled: its entry rule ticks Approved, which a seeded card would skip.
    cards: [
      {
        title: "Refresh the social media profile images",
        listName: "Ideas",
        labelNames: ["Brand"],
      },
      {
        title: "Spring product launch campaign",
        description: "Write the brief with the audience, key message, channels, and budget.",
        listName: "Briefing",
        labelNames: ["Campaign", "Launch"],
      },
      {
        title: "Customer story blog post",
        description: "Interview one happy customer and draft a short story about their results.",
        listName: "Copy / Creative",
        labelNames: ["Evergreen"],
      },
      {
        title: "Monthly newsletter",
        description: "Check links, spelling, and the send list before it is scheduled.",
        listName: "Review",
        labelNames: ["Campaign"],
      },
    ],
    automations: [
      {
        // Scheduling is the approval gate, so record it on the card without a manual tick.
        trigger: { type: "card_enters_list", listName: "Scheduled" },
        actions: [
          { type: "populate_custom_field", fieldName: "Approved", onlyIfEmpty: true, value: { kind: "checkbox", checked: true } },
        ],
      },
      {
        trigger: { type: "card_enters_list", listName: "Done" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "simple-todo",
    name: "Simple Todo",
    description: "A lightweight workflow for personal work, small teams, admin tasks, and quick follow-ups.",
    icon: "list-check",
    workspaceName: "Todo",
    initialBoardName: "My Tasks",
    lists: [
      { name: "To Do", color: "gray", icon: "circle" },
      { name: "Doing", color: "blue", icon: "progress", inProgress: true },
      { name: "Waiting", color: "amber", icon: "clock-pause" },
      { name: "Done", color: "green", icon: "circle-check" },
    ],
    customFields: [
      {
        name: "Priority",
        icon: "flag",
        type: "select",
        options: [
          { label: "High", color: "red" },
          { label: "Medium", color: "amber" },
          { label: "Low", color: "green" },
        ],
      },
      // Deadlines use the card's native due date (reminders, overdue notifications, and
      // due-date automations all key off it), so the preset does not add a competing date field.
      { name: "Blocked", icon: "alert-triangle", type: "checkbox" },
    ],
    labels: [
      { name: "Personal", color: "sky" },
      { name: "Admin", color: "gray" },
      { name: "Follow-up", color: "amber" },
      { name: "Quick Win", color: "green" },
    ],
    cards: [
      {
        title: "Book a venue for the team offsite",
        listName: "To Do",
        labelNames: ["Admin"],
      },
      {
        title: "Renew the domain name",
        listName: "To Do",
        labelNames: ["Quick Win"],
      },
      {
        title: "Draft the weekly update",
        listName: "Doing",
      },
      {
        title: "Reply to the supplier about the invoice",
        description: "Waiting for them to confirm the corrected amount.",
        listName: "Waiting",
        labelNames: ["Follow-up"],
      },
    ],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Done" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "product-team",
    name: "Product Team",
    description: "Shape ideas through discovery, design, delivery, validation, and release decisions.",
    icon: "chart-dots",
    workspaceName: "Product",
    initialBoardName: "Roadmap",
    lists: [
      { name: "Ideas", color: "purple", icon: "bulb" },
      { name: "Discovery", color: "sky", icon: "compass", inProgress: true },
      { name: "Spec Ready", color: "cyan", icon: "file-check" },
      { name: "Design", color: "violet", icon: "palette", inProgress: true },
      { name: "Build", color: "blue", icon: "hammer", inProgress: true },
      { name: "Validation", color: "teal", icon: "circle-check" },
      { name: "Shipped", color: "green", icon: "rocket" },
    ],
    customFields: [
      {
        name: "Impact",
        icon: "chart-bar",
        type: "select",
        options: [
          { label: "High", color: "green" },
          { label: "Medium", color: "amber" },
          { label: "Low", color: "gray" },
        ],
      },
      {
        name: "Effort",
        icon: "timeline",
        type: "select",
        options: [
          { label: "Small", color: "green" },
          { label: "Medium", color: "amber" },
          { label: "Large", color: "red" },
        ],
      },
      { name: "Target Release", icon: "calendar-stats", type: "date" },
      { name: "Customer Request", icon: "users", type: "checkbox" },
      { name: "Product Owner", icon: "user", type: "user" },
    ],
    labels: [
      { name: "Roadmap", color: "blue" },
      { name: "UX", color: "purple" },
      { name: "Research", color: "teal" },
      { name: "Experiment", color: "orange" },
      { name: "Customer", color: "rose" },
    ],
    cards: [
      {
        title: "Saved filters for the dashboard",
        description: "Several customers asked to save and share their filter settings.",
        listName: "Ideas",
        labelNames: ["Customer"],
      },
      {
        title: "Interview five customers about onboarding",
        description: "Find where new customers get stuck in their first week.",
        listName: "Discovery",
        labelNames: ["Research", "Customer"],
      },
      {
        title: "Redesign the settings page",
        listName: "Design",
        labelNames: ["UX"],
      },
      {
        title: "Test a shorter signup form",
        description: "Compare completion rates with the current form for two weeks.",
        listName: "Validation",
        labelNames: ["Experiment"],
      },
    ],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Shipped" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "sales-crm",
    name: "Sales CRM",
    description: "Track opportunities from lead intake through proposals, negotiation, and closed outcomes.",
    icon: "briefcase",
    workspaceName: "Sales",
    initialBoardName: "Pipeline",
    lists: [
      { name: "Leads", color: "gray", icon: "user-plus" },
      { name: "Qualified", color: "sky", icon: "user-check", inProgress: true },
      { name: "Proposal", color: "blue", icon: "file-description" },
      { name: "Negotiation", color: "violet", icon: "message-dollar", inProgress: true },
      { name: "Won", color: "green", icon: "trophy" },
      { name: "Lost", color: "red", icon: "circle-x" },
      { name: "Follow-up", color: "amber", icon: "refresh" },
    ],
    customFields: [
      { name: "Deal Value", icon: "currency-dollar", type: "number" },
      { name: "Close Date", icon: "calendar-dollar", type: "date" },
      {
        name: "Stage Confidence",
        icon: "chart-funnel",
        type: "select",
        options: [
          { label: "High", color: "green" },
          { label: "Medium", color: "amber" },
          { label: "Low", color: "red" },
        ],
      },
      { name: "Account Owner", icon: "user", type: "user" },
      {
        name: "Source",
        icon: "radar",
        type: "select",
        options: [
          { label: "Inbound", color: "sky" },
          { label: "Outbound", color: "violet" },
          { label: "Referral", color: "green" },
          { label: "Partner", color: "orange" },
        ],
      },
    ],
    labels: [
      { name: "New Business", color: "blue" },
      { name: "Renewal", color: "green" },
      { name: "Expansion", color: "violet" },
      { name: "At Risk", color: "red" },
      { name: "Partner", color: "orange" },
    ],
    // Example deals use made-up company names; none starts in Follow-up, whose entry rule adds At Risk.
    cards: [
      {
        title: "Acme Logistics - 25 seat pilot",
        description: "Inbound demo request. Book a discovery call to confirm their needs and timeline.",
        listName: "Leads",
        labelNames: ["New Business"],
      },
      {
        title: "Harbour Studio - second team",
        description: "Send the proposal for ten more seats with onboarding support.",
        listName: "Proposal",
        labelNames: ["Expansion"],
      },
      {
        title: "Brightside Dental - annual renewal",
        description: "Their contract ends next month and they asked about a two-year discount.",
        listName: "Negotiation",
        labelNames: ["Renewal"],
      },
    ],
    automations: [
      // Follow-up flags a stalled deal as At Risk; the closed lanes clear that flag again so a
      // recovered or lost deal is not reported as still at risk.
      {
        trigger: { type: "card_enters_list", listName: "Won" },
        actions: [
          { type: "set_completion", completed: true },
          { type: "remove_labels", labelNames: ["At Risk"] },
        ],
      },
      {
        trigger: { type: "card_enters_list", listName: "Lost" },
        actions: [
          { type: "set_completion", completed: true },
          { type: "remove_labels", labelNames: ["At Risk"] },
        ],
      },
      {
        trigger: { type: "card_enters_list", listName: "Follow-up" },
        actions: [{ type: "add_labels", labelNames: ["At Risk"] }],
      },
    ],
  },
  {
    id: "operations-support",
    name: "Operations / Support",
    description: "Manage intake, triage, escalations, SLAs, internal requests, and customer resolutions.",
    icon: "headset",
    workspaceName: "Operations",
    initialBoardName: "Support Queue",
    lists: [
      { name: "Intake", color: "gray", icon: "inbox" },
      { name: "Triage", color: "orange", icon: "route" },
      { name: "Assigned", color: "blue", icon: "user-check", inProgress: true },
      { name: "Waiting", color: "amber", icon: "clock-pause" },
      { name: "Escalated", color: "red", icon: "urgent", inProgress: true },
      { name: "Resolved", color: "green", icon: "circle-check" },
      { name: "Closed", color: "gray", icon: "archive" },
    ],
    customFields: [
      {
        name: "Severity",
        icon: "alert-triangle",
        type: "select",
        options: [
          { label: "Critical", color: "red" },
          { label: "High", color: "orange" },
          { label: "Medium", color: "amber" },
          { label: "Low", color: "green" },
        ],
      },
      {
        name: "Request Type",
        icon: "clipboard-list",
        type: "select",
        options: [
          { label: "Incident", color: "red" },
          { label: "Request", color: "blue" },
          { label: "Question", color: "sky" },
          { label: "Maintenance", color: "gray" },
        ],
      },
      // The SLA deadline is the card's native due date: the escalation automation below fires on
      // it, so a separate date field would be a second deadline that nothing enforces.
      { name: "Customer", icon: "building-store", type: "text" },
      { name: "Escalated", icon: "urgent", type: "checkbox" },
    ],
    labels: [
      { name: "Incident", color: "red" },
      { name: "Request", color: "blue" },
      { name: "Internal", color: "gray" },
      { name: "Customer", color: "teal" },
      { name: "Compliance", color: "purple" },
    ],
    cards: [
      {
        title: "Annual access review",
        description: "Confirm who still needs admin access to each system.",
        listName: "Intake",
        labelNames: ["Compliance", "Internal"],
      },
      {
        title: "Customer cannot reset their password",
        description: "Reset emails are not arriving. Check the mail logs and reply to the customer.",
        listName: "Triage",
        labelNames: ["Incident", "Customer"],
      },
      {
        title: "Laptop for a new starter on Monday",
        listName: "Assigned",
        labelNames: ["Request", "Internal"],
      },
      {
        title: "Refund a duplicate charge",
        description: "Waiting for finance to confirm the refund.",
        listName: "Waiting",
        labelNames: ["Request", "Customer"],
      },
    ],
    automations: [
      {
        trigger: { type: "due_date_arrives" },
        actions: [
          { type: "move_to_list", listName: "Escalated", placement: "top" },
          { type: "populate_custom_field", fieldName: "Escalated", onlyIfEmpty: true, value: { kind: "checkbox", checked: true } },
        ],
      },
      // Both terminal lanes complete the card. The due-date sweep only escalates incomplete cards,
      // so without this a Resolved ticket with a past SLA would be dragged back into Escalated.
      {
        trigger: { type: "card_enters_list", listName: "Resolved" },
        actions: [{ type: "set_completion", completed: true }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Closed" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "project-delivery",
    name: "Project Delivery",
    description: "Plan and deliver a finite project with clear ownership, reviews, risks, and handoff.",
    icon: "clipboard-check",
    workspaceName: "Project Delivery",
    initialBoardName: "Delivery Plan",
    lists: [
      { name: "Backlog", color: "gray", icon: "list" },
      { name: "Planned", color: "sky", icon: "calendar-event" },
      { name: "In Progress", color: "blue", icon: "progress", inProgress: true },
      { name: "Blocked", color: "red", icon: "alert-triangle" },
      { name: "Review", color: "violet", icon: "eye" },
      { name: "Done", color: "green", icon: "circle-check" },
    ],
    customFields: [
      { name: "Project Lead", icon: "user", type: "user" },
      {
        name: "Workstream",
        icon: "category",
        type: "select",
        options: [
          { label: "Planning", color: "blue" },
          { label: "Delivery", color: "violet" },
          { label: "Quality", color: "teal" },
          { label: "Handoff", color: "orange" },
        ],
      },
      { name: "Target Date", icon: "calendar-due", type: "date" },
      { name: "Estimate", icon: "clock", type: "number" },
    ],
    labels: [
      { name: "Deliverable", color: "blue" },
      { name: "Decision", color: "violet" },
      { name: "Risk", color: "red" },
      { name: "Change Request", color: "orange" },
    ],
    checklistTemplates: [
      {
        title: "Project kickoff",
        items: [
          "Confirm the goal and success criteria",
          "Agree the scope and exclusions",
          "Identify owners and stakeholders",
          "Set milestones and communication cadence",
        ],
      },
      {
        title: "Delivery review",
        items: [
          "Validate the acceptance criteria",
          "Complete quality checks",
          "Update documentation and handoff notes",
          "Capture stakeholder approval",
        ],
      },
    ],
    cards: [
      {
        title: "Confirm scope and success criteria",
        description: "Align everyone on the outcome, boundaries, and evidence that will show the project is complete.",
        listName: "Planned",
        labelNames: ["Deliverable", "Decision"],
        checklistTemplateTitles: ["Project kickoff"],
      },
      {
        title: "Build the delivery plan",
        description: "Break the work into milestones, identify owners, and record the important dependencies.",
        listName: "Planned",
        labelNames: ["Deliverable"],
      },
      {
        title: "Review risks and dependencies",
        description: "Record the risks most likely to affect scope, timing, quality, or handoff and decide how to manage them.",
        listName: "Backlog",
        labelNames: ["Risk", "Decision"],
      },
      {
        title: "Prepare the stakeholder review",
        description: "Bring together the completed work, open decisions, and evidence needed for sign-off.",
        listName: "Review",
        labelNames: ["Deliverable"],
        checklistTemplateTitles: ["Delivery review"],
      },
    ],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Blocked" },
        actions: [{ type: "add_labels", labelNames: ["Risk"] }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Review" },
        actions: [{ type: "apply_checklists", checklistTemplateTitles: ["Delivery review"] }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Done" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "event-planning",
    name: "Event Planning",
    description: "Coordinate an event from its first brief through suppliers, final readiness, and follow-up.",
    icon: "calendar-event",
    workspaceName: "Events",
    initialBoardName: "Event Plan",
    lists: [
      { name: "Ideas", color: "purple", icon: "bulb" },
      { name: "Planning", color: "sky", icon: "clipboard-list" },
      { name: "Booked", color: "cyan", icon: "building-store" },
      { name: "In Progress", color: "blue", icon: "progress", inProgress: true },
      { name: "Ready", color: "teal", icon: "checklist" },
      { name: "Event Day", color: "orange", icon: "calendar-event" },
      { name: "Complete", color: "green", icon: "circle-check" },
    ],
    customFields: [
      { name: "Event Date", icon: "calendar-event", type: "date" },
      { name: "Owner", icon: "user", type: "user" },
      { name: "Vendor", icon: "building-store", type: "text" },
      { name: "Budget", icon: "cash", type: "number" },
      {
        name: "Workstream",
        icon: "category",
        type: "select",
        options: [
          { label: "Venue", color: "blue" },
          { label: "Programme", color: "violet" },
          { label: "Promotion", color: "rose" },
          { label: "Logistics", color: "orange" },
        ],
      },
    ],
    // Workstream already covers Venue/Programme/Promotion/Logistics, so labels carry the
    // cross-cutting concerns instead of duplicating that taxonomy.
    labels: [
      { name: "Sponsors", color: "green" },
      { name: "Speakers", color: "violet" },
      { name: "Contract", color: "blue" },
      { name: "Decision", color: "amber" },
      { name: "Urgent", color: "red" },
    ],
    checklistTemplates: [
      {
        title: "Event brief",
        items: [
          "Define the audience and event goal",
          "Confirm the format, date, and capacity",
          "Set the budget and approval owner",
          "Agree how success will be measured",
        ],
      },
      {
        title: "Event-day readiness",
        items: [
          "Confirm the venue and supplier arrival times",
          "Share the final run of show",
          "Test equipment and presentation materials",
          "Confirm attendee communications",
          "Assign day-of contacts and escalation owners",
        ],
      },
    ],
    cards: [
      {
        title: "Write the event brief",
        description: "Capture the audience, purpose, format, budget, and measures of success before booking begins.",
        listName: "Planning",
        labelNames: ["Decision"],
        checklistTemplateTitles: ["Event brief"],
      },
      {
        title: "Confirm venue and key suppliers",
        description: "Compare options, confirm availability and costs, and keep contracts or booking links attached here.",
        listName: "Planning",
        labelNames: ["Contract"],
      },
      {
        title: "Build the run of show",
        description: "Create the event timeline with owners, transitions, speaker cues, and contingency notes.",
        listName: "In Progress",
        labelNames: ["Speakers"],
      },
      {
        title: "Complete the final readiness check",
        description: "Use this as the final cross-team check before the event moves to Event Day.",
        listName: "Ready",
        checklistTemplateTitles: ["Event-day readiness"],
      },
    ],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Ready" },
        actions: [{ type: "apply_checklists", checklistTemplateTitles: ["Event-day readiness"] }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Complete" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "client-onboarding",
    name: "Client Onboarding",
    description: "Move a new client from internal handoff through setup, training, go-live, and follow-up.",
    icon: "user-check",
    workspaceName: "Client Onboarding",
    initialBoardName: "Onboarding",
    lists: [
      { name: "Internal Prep", color: "gray", icon: "clipboard" },
      { name: "Kickoff", color: "sky", icon: "presentation" },
      { name: "Setup", color: "blue", icon: "settings", inProgress: true },
      { name: "Training", color: "violet", icon: "school", inProgress: true },
      { name: "Go Live", color: "emerald", icon: "rocket" },
      { name: "Follow-up", color: "amber", icon: "message-circle" },
      { name: "Complete", color: "green", icon: "circle-check" },
    ],
    customFields: [
      { name: "Client", icon: "building", type: "text" },
      { name: "Account Owner", icon: "user", type: "user" },
      { name: "Go-live Date", icon: "calendar-event", type: "date" },
      {
        name: "Health",
        icon: "heart-rate-monitor",
        type: "select",
        options: [
          { label: "On Track", color: "green" },
          { label: "Needs Attention", color: "amber" },
          { label: "At Risk", color: "red" },
        ],
      },
      { name: "Contract URL", icon: "link", type: "url" },
    ],
    labels: [
      { name: "Access", color: "blue" },
      { name: "Data", color: "violet" },
      { name: "Training", color: "teal" },
      { name: "Billing", color: "orange" },
      { name: "Blocked", color: "red" },
    ],
    checklistTemplates: [
      {
        title: "Client kickoff",
        items: [
          "Confirm goals and success measures",
          "Introduce the delivery team and owners",
          "Agree the timeline and communication cadence",
          "Confirm required access, data, and dependencies",
        ],
      },
      {
        title: "Go-live readiness",
        items: [
          "Complete configuration and data checks",
          "Confirm user access and permissions",
          "Deliver training and support guidance",
          "Agree the go-live owner and escalation path",
          "Schedule the post-launch check-in",
        ],
      },
    ],
    cards: [
      {
        title: "Prepare the client handoff",
        description: "Bring together the signed scope, client contacts, goals, commitments, and open sales questions.",
        listName: "Internal Prep",
        labelNames: ["Access", "Billing"],
      },
      {
        title: "Run the client kickoff",
        description: "Align the client and internal team on outcomes, responsibilities, timing, and next steps.",
        listName: "Kickoff",
        labelNames: ["Training"],
        checklistTemplateTitles: ["Client kickoff"],
      },
      {
        title: "Configure access and data",
        description: "Track accounts, permissions, source data, imports, and any client-side dependencies needed for setup.",
        listName: "Setup",
        labelNames: ["Access", "Data"],
      },
      {
        title: "Confirm go-live readiness",
        description: "Complete the final configuration, enablement, support, and ownership checks before launch.",
        listName: "Go Live",
        labelNames: ["Access", "Training"],
        checklistTemplateTitles: ["Go-live readiness"],
      },
    ],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Kickoff" },
        actions: [{ type: "apply_checklists", checklistTemplateTitles: ["Client kickoff"] }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Go Live" },
        actions: [{ type: "apply_checklists", checklistTemplateTitles: ["Go-live readiness"] }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Complete" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "hiring-pipeline",
    name: "Hiring Pipeline",
    description: "Manage candidates consistently from application and interviews through offers and onboarding.",
    icon: "user-search",
    workspaceName: "Hiring",
    initialBoardName: "Candidates",
    lists: [
      { name: "Applied", color: "gray", icon: "inbox" },
      { name: "Screening", color: "sky", icon: "phone", inProgress: true },
      { name: "Interview", color: "blue", icon: "calendar-event", inProgress: true },
      { name: "Decision", color: "amber", icon: "scale" },
      { name: "Offer", color: "violet", icon: "file-description" },
      { name: "Hired", color: "green", icon: "user-check" },
      { name: "Rejected", color: "red", icon: "user-x" },
    ],
    customFields: [
      { name: "Role", icon: "briefcase", type: "text" },
      {
        name: "Source",
        icon: "radar",
        type: "select",
        options: [
          { label: "Direct", color: "blue" },
          { label: "Referral", color: "green" },
          { label: "Agency", color: "orange" },
          { label: "Job Board", color: "violet" },
        ],
      },
      { name: "Interview Date", icon: "calendar-event", type: "date" },
      { name: "Hiring Manager", icon: "user", type: "user" },
      { name: "Score", icon: "star", type: "number" },
    ],
    labels: [
      { name: "Priority", color: "red" },
      { name: "Referral", color: "green" },
      { name: "Remote", color: "blue" },
      { name: "Follow-up", color: "amber" },
    ],
    checklistTemplates: [
      {
        title: "Candidate interview",
        items: [
          "Confirm the interview panel and focus areas",
          "Share the candidate brief with interviewers",
          "Collect independent feedback",
          "Hold the hiring decision review",
          "Communicate the next step to the candidate",
        ],
      },
      {
        title: "New hire onboarding",
        items: [
          "Confirm the signed offer and start date",
          "Prepare accounts and equipment",
          "Share the first-week plan",
          "Assign an onboarding contact",
          "Schedule the first check-in",
        ],
      },
    ],
    // Candidate cards contain personal information, so this preset deliberately starts empty.
    cards: [],
    automations: [
      {
        trigger: { type: "card_enters_list", listName: "Interview" },
        actions: [{ type: "apply_checklists", checklistTemplateTitles: ["Candidate interview"] }],
      },
      {
        trigger: { type: "card_enters_list", listName: "Hired" },
        actions: [{ type: "apply_checklists", checklistTemplateTitles: ["New hire onboarding"] }],
      },
      // Rejected is a terminal outcome, so complete the card and take it out of active work and
      // overdue views (as Sales does for Lost). Hired deliberately stays open: it just received the
      // onboarding checklist, and completing it there would hide work that has not happened yet.
      {
        trigger: { type: "card_enters_list", listName: "Rejected" },
        actions: [{ type: "set_completion", completed: true }],
      },
    ],
  },
  {
    id: "blank",
    name: "Blank",
    description: "Start empty and add only the workflow and setup you need later.",
    icon: "layout-kanban",
    workspaceName: "Workspace",
    initialBoardName: "Board",
    lists: [],
    customFields: [],
    labels: [],
  },
];

export const DEFAULT_WORKSPACE_TEMPLATE = WORKSPACE_TEMPLATES[0]!;

// Derived views of the default template, used by the API when it creates a workspace without an
// explicit template and by the seed scripts.
export const DEFAULT_WORKSPACE_LIST_NAMES = DEFAULT_WORKSPACE_TEMPLATE.lists.map((list) => list.name);
/** The default workflow with its in-progress flags, for workspaces created without explicit lists. */
export const DEFAULT_WORKSPACE_LISTS = DEFAULT_WORKSPACE_TEMPLATE.lists;

export const DEFAULT_WORKSPACE_LABELS: WorkspaceTemplateLabel[] =
  DEFAULT_WORKSPACE_TEMPLATE.labels.map((label) => ({ ...label }));

export type DefaultWorkspaceCustomField = {
  name: string;
  icon: string;
  type: "text" | "number" | "checkbox";
};

// The default template's fields are narrowed to the three types the seed and workspace-creation
// paths know how to insert without options.
export const DEFAULT_WORKSPACE_CUSTOM_FIELDS: DefaultWorkspaceCustomField[] =
  DEFAULT_WORKSPACE_TEMPLATE.customFields.map((field) => ({
    name: field.name,
    icon: field.icon,
    type: field.type as DefaultWorkspaceCustomField["type"],
  }));
