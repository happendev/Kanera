import { usageError } from "./errors.js";

// Same top-level-await import as the bundled MCP tools, so the CLI bundle keeps one module shape.
const { DEFAULT_WORKSPACE_TEMPLATE } = await import("@kanera/shared/workspace-templates");

/**
 * Ergonomic command names for the tools people reach for constantly.
 *
 * This is a convenience layer, not the command surface: every tool remains reachable through
 * `kanera call <tool>`, and `kanera commands --json` catalogs all of them. Aliases exist so the
 * common path reads like a CLI ("kanera card done MKT-42") instead of an RPC call, and so a new
 * tool never has to be wired up here before it can be used.
 */
export interface CommandAlias {
  /** Command path, matched longest-first so `card done` wins over `card`. */
  path: string[];
  tool: string;
  summary: string;
  /** Positional arguments assigned, in order, to these tool arguments. */
  positionals?: string[];
  /** Arguments the alias fixes; explicit flags still win. */
  defaults?: Record<string, unknown>;
  group: string;
}

export const COMMAND_ALIASES: CommandAlias[] = [
  { path: ["whoami"], tool: "session.get", summary: "Show the credential, user, and scope in effect", group: "Account" },

  { path: ["workspaces"], tool: "workspaces.list", summary: "List accessible standard workspaces", group: "Discovery" },
  { path: ["boards"], tool: "boards.list_accessible", summary: "List every accessible board, including standalone and guest boards", group: "Discovery" },
  { path: ["board"], tool: "boards.get", summary: "Read a board with its lists, labels, fields, and members", positionals: ["boardId"], group: "Discovery" },
  { path: ["members"], tool: "workspaces.list_members", summary: "List a workspace's members", positionals: ["workspaceId"], group: "Discovery" },
  { path: ["search"], tool: "search.content", summary: "Search live cards, comments, notes, and attachments", positionals: ["query"], group: "Discovery" },
  { path: ["docs"], tool: "search.docs", summary: "Search the Kanera product documentation", positionals: ["query"], group: "Discovery" },

  { path: ["templates"], tool: "workspaces.list_templates", summary: "List workspace templates, built-in and your own, and what each one seeds", group: "Setup" },
  { path: ["template", "save"], tool: "workspaces.save_template", summary: "Save a workspace, or a standalone board with --boardId, as a template; --preview true shows what is left out", positionals: ["name"], group: "Setup" },
  { path: ["workspace", "create"], tool: "workspaces.create", summary: "Create a standard workspace, optionally from --templateId", positionals: ["name"], group: "Setup" },
  { path: ["standalone", "create"], tool: "boards.create", summary: "Create a standalone board, optionally from --templateId", positionals: ["name"], defaults: { templateId: DEFAULT_WORKSPACE_TEMPLATE.id }, group: "Setup" },
  { path: ["board", "create"], tool: "boards.create", summary: "Add a board to a workspace, or a standalone board from --templateId", positionals: ["workspaceId", "name"], group: "Setup" },

  { path: ["cards"], tool: "cards.list", summary: "List one page of cards from one workflow list", positionals: ["boardId", "listId"], group: "Cards" },
  { path: ["card"], tool: "cards.get", summary: "Read a card by id, key (MKT-42), or URL", positionals: ["cardId"], group: "Cards" },
  { path: ["card", "create"], tool: "cards.create", summary: "Create a card in a list", positionals: ["title"], group: "Cards" },
  { path: ["card", "update"], tool: "cards.update", summary: "Change card fields, for example --changes.title", positionals: ["cardId"], group: "Cards" },
  { path: ["card", "move"], tool: "cards.move", summary: "Move or reorder a card", positionals: ["cardId"], group: "Cards" },
  { path: ["card", "done"], tool: "cards.set_completion", summary: "Mark a card complete", positionals: ["cardId"], defaults: { completed: true }, group: "Cards" },
  { path: ["card", "reopen"], tool: "cards.set_completion", summary: "Mark a card incomplete", positionals: ["cardId"], defaults: { completed: false }, group: "Cards" },
  { path: ["card", "archive"], tool: "cards.archive", summary: "Archive a card", positionals: ["cardId"], group: "Cards" },
  // Dependencies read left to right: "card block API-1 WEB-2" means API-1 blocks WEB-2.
  { path: ["card", "block"], tool: "cards.set_relations", summary: "Mark a card as blocking another, e.g. card block API-1 WEB-2", positionals: ["cardId", "otherCardIds"], defaults: { direction: "blocks" }, group: "Cards" },
  { path: ["card", "unblock"], tool: "cards.set_relations", summary: "Remove a blocking relation added with card block", positionals: ["cardId", "otherCardIds"], defaults: { direction: "blocks", remove: true }, group: "Cards" },
  { path: ["card", "relate"], tool: "cards.set_relations", summary: "Relate two cards without an order", positionals: ["cardId", "otherCardIds"], defaults: { direction: "relates_to" }, group: "Cards" },
  { path: ["card", "repeat"], tool: "cards.set_recurrence", summary: "Make a card repeat, e.g. card repeat MKT-42 \"every other friday\"", positionals: ["cardId", "repeat"], group: "Cards" },
  { path: ["card", "repeat", "stop"], tool: "cards.clear_recurrence", summary: "Stop a card repeating", positionals: ["cardId"], group: "Cards" },
  { path: ["deps"], tool: "cards.dependency_graph", summary: "Map what blocks a card and what it holds up; --boardId or --workspaceId maps a whole scope", positionals: ["cardId"], group: "Cards" },
  { path: ["card", "history"], tool: "cards.list_history", summary: "List a card's activity and comments", positionals: ["cardId"], group: "Cards" },
  { path: ["card", "upload-link"], tool: "cards.create_upload_link", summary: "Get a one-time URL to attach a local file with curl -T", positionals: ["cardId", "fileName"], group: "Cards" },
  { path: ["card", "attachment"], tool: "cards.get_attachment", summary: "Read an attachment's text or image contents", positionals: ["cardId", "attachmentId"], group: "Cards" },

  { path: ["separator", "create"], tool: "separators.create", summary: "Add a titled, optionally colored divider to a board list", positionals: ["boardId", "listId", "title"], group: "Cards" },
  { path: ["separator", "update"], tool: "separators.update", summary: "Change a separator's title or color", positionals: ["separatorId"], group: "Cards" },
  { path: ["separator", "move"], tool: "separators.move", summary: "Move a separator relative to a card, separator, or list edge", positionals: ["separatorId", "listId"], group: "Cards" },
  { path: ["separator", "delete"], tool: "separators.delete", summary: "Delete a separator without changing cards", positionals: ["separatorId"], group: "Cards" },
  { path: ["list", "reorder"], tool: "lists.reorder_items", summary: "Put cards and separators at the top of a board list in the given order", positionals: ["boardId", "listId"], group: "Cards" },

  { path: ["comment"], tool: "comments.add", summary: "Comment on a card", positionals: ["cardId", "body"], group: "Discussion" },
  { path: ["comments"], tool: "cards.list_history", summary: "List a card's comments", positionals: ["cardId"], defaults: { include: "comments" }, group: "Discussion" },
  { path: ["activity"], tool: "activity.list", summary: "List a board's recent activity", positionals: ["boardId"], group: "Discussion" },

  { path: ["work"], tool: "work.query_cards", summary: "List your work across every accessible board", defaults: { lens: "my" }, group: "Work" },
  { path: ["work", "history"], tool: "work.query_history", summary: "Report one person's actions over a date range", group: "Work" },
  { path: ["my-day"], tool: "work.my_day", summary: "Overdue, due-this-week, stale, schedule-attention, and Up next work in one view", group: "Work" },
  { path: ["portfolio"], tool: "work.portfolio_summary", summary: "Roll up work by organisation, workspace, and board, with schedule health", group: "Work" },
  { path: ["schedule"], tool: "work.schedule", summary: "Project a board's schedule: critical path, slack, conflicts, and projected finish; --workspaceId for a whole workspace", positionals: ["boardId"], group: "Work" },
  { path: ["priorities"], tool: "priorities.list", summary: "Read an \"Up next\" priority queue", group: "Work" },
  { path: ["priority", "add"], tool: "priorities.add", summary: "Add a card to an \"Up next\" queue", positionals: ["cardId"], group: "Work" },
  { path: ["priority", "move"], tool: "priorities.move", summary: "Reorder an \"Up next\" queue entry", positionals: ["priorityId"], group: "Work" },
  { path: ["priority", "remove"], tool: "priorities.remove", summary: "Remove an \"Up next\" queue entry", positionals: ["priorityId"], group: "Work" },
  { path: ["watch"], tool: "cards.set_watching", summary: "Watch a card so its activity reaches your inbox", positionals: ["cardId"], defaults: { watching: true }, group: "Work" },
  { path: ["unwatch"], tool: "cards.set_watching", summary: "Stop watching a card", positionals: ["cardId"], defaults: { watching: false }, group: "Work" },
  { path: ["remind"], tool: "cards.set_reminder", summary: "Remind yourself about a card, e.g. remind MKT-42 \"friday 3pm\"", positionals: ["cardId", "remindAt"], group: "Work" },
  { path: ["remind", "clear"], tool: "cards.set_reminder", summary: "Clear your reminder on a card", positionals: ["cardId"], defaults: { remindAt: null }, group: "Work" },
  { path: ["reminders"], tool: "reminders.list", summary: "List your pending card reminders", group: "Work" },
  { path: ["inbox"], tool: "notifications.list", summary: "Poll your notification inbox; pass --since <cursor> for only what is new", group: "Work" },

  { path: ["notes"], tool: "notes.list", summary: "List note metadata for a workspace or board", group: "Notes" },
  { path: ["note"], tool: "notes.get", summary: "Read a note", positionals: ["noteId"], group: "Notes" },
  { path: ["note", "create"], tool: "notes.create", summary: "Create a personal or team note", group: "Notes" },
  { path: ["capture"], tool: "scratchpad.capture", summary: "Add a task to your private scratchpad Inbox, no board needed", positionals: ["text"], group: "Notes" },
  { path: ["scratchpad"], tool: "scratchpad.list", summary: "List your private scratchpad pages", group: "Notes" },

  // The run loop is what makes an agent's work visible on the board ("agent working" chip, card
  // detail, activity), so it gets the same one-line ergonomics as card commands.
  { path: ["runs"], tool: "runs.list", summary: "List a card's agent runs, to avoid working a card another agent holds", positionals: ["cardId"], group: "Agent runs" },
  { path: ["run", "start"], tool: "runs.start", summary: "Show a live \"agent working\" chip on a card", positionals: ["cardId", "title"], group: "Agent runs" },
  { path: ["run", "update"], tool: "runs.update", summary: "Check in, or report --now, --steps, a --summary milestone or --status blocked", positionals: ["runId"], group: "Agent runs" },
  { path: ["run", "done"], tool: "runs.update", summary: "End a run as succeeded with a one-line outcome", positionals: ["runId", "summary"], defaults: { status: "succeeded" }, group: "Agent runs" },
];

export interface AliasMatch {
  alias: CommandAlias;
  /** Tokens left over after the command path, assigned to the alias positionals. */
  rest: string[];
}

export function matchAlias(positionals: string[]): AliasMatch | null {
  // Longest path first so a two-word alias is never shadowed by its one-word prefix.
  for (const length of [2, 1]) {
    if (positionals.length < length) continue;
    const candidate = positionals.slice(0, length);
    const alias = COMMAND_ALIASES.find(
      (entry) => entry.path.length === length && entry.path.every((part, index) => part === candidate[index]),
    );
    if (alias) return { alias, rest: positionals.slice(length) };
  }
  return null;
}

export function applyPositionals(alias: CommandAlias, rest: string[]): Record<string, unknown> {
  const assigned: Record<string, unknown> = { ...alias.defaults };
  const names = alias.positionals ?? [];
  if (rest.length > names.length) {
    const command = `kanera ${alias.path.join(" ")}`;
    throw usageError(
      `too many arguments for "${command}"`,
      `Expected: ${[command, ...names.map((name) => `<${name}>`)].join(" ")}`,
    );
  }
  rest.forEach((value, index) => {
    const name = names[index];
    if (name) assigned[name] = value;
  });
  return assigned;
}
