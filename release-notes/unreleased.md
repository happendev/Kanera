---
title: See what AI agents did, run by run
summary: A card's activity now groups everything an AI agent did in a run, including its progress updates, under that run's outcome.
shipsWith: CLI 3.0.0, MCP 5.0.0, SDK 1.13.0
---

When an AI agent works on a card, its card activity now shows the work run by run. Everything the agent did during a run (its comments, its changes and the progress updates it posted along the way) sits under that run's outcome, on a rail you can collapse. Your own comments from while the run was going stay in the main feed.

## Update scripts that call Kanera

MCP 5.0 and CLI 3.0 consolidate several tools. If your scripts call tools by name, see the [MCP 5.0 upgrade notes](https://github.com/happendev/Kanera/releases/tag/mcp-v5.0.0) for replacements. In the SDK, `automations.executions()` now takes `limit` and `offset` and returns an array. Use `automations.iterateExecutions()` to loop through all pages. Read labels from `cardLabels` on `workspaces.get()`, remove `atTop` from `lists.moveCards()` calls, and remove calls to the retired `notes.deleteAttachment()` method.

## New features

- [Onboarding] A short animated tour greets you by name the first time you sign in, and once for existing accounts after this update
- [AI agents] Install the Kanera plugin in Google Antigravity to get the Kanera skill and sign in with OAuth
- [AI agents] Card activity groups an agent's comments, changes and progress updates under each run
- [AI agents] Mentions and assignments from AI agents play their own notification sound, with three to choose from under **Agent sound** in notification settings
- [AI agents] Reorder a whole board list in one call with the new `lists.reorder_items` MCP tool, CLI command, SDK method and API endpoint
- [Team Cards] Reorder, add and remove cards in each person's Up next right in Team overview
- [Up next] Dated cards now join their assignees' Up next in due-date order and move up on the day they're due, without passing work already in progress or due. Turn off **Auto-queue by due date** in a workspace's settings to keep queues fully hand-ordered
- [Cards] Hover a checklist item to preview its notes without opening it
- [Cards] Convert a checklist item into its own card, placed right below the card it came from
- [Cards] Press **>** or **<** to move an open or selected card between lists
- [Boards] Star boards to pin them in a Starred section at the top of the sidebar, and drag them into your own order
- [Security] Single sign-on with your organisation's OpenID Connect identity provider, such as Okta, Microsoft Entra ID or Google Workspace, for people at your verified email domains. On Kanera Cloud it's part of Pro

## Improvements

- [Cards] Card history is easier to scan: each change has an icon on the person's avatar, with blockers, completions and failures in colour
- [Automations] The automations page is easier to scan: each rule reads as When / Then in one list, with duplicate and delete in a ⋯ menu and a simpler editor
- [SDK] The Kanera SDK and CLI are now licensed under Apache 2.0, so you can build them into any application or pipeline
- [MCP] Agents choose from fewer, broader tools.
- [AI agents] Google Antigravity and other MCP hosts that reject dots in tool names can enable every Kanera tool by connecting to `https://mcp.kanera.app/mcp?tool_names=underscore`
- [Performance] Live board updates, notification badges, link previews, My Day, list moves and imports are faster
- [Appearance] People without a profile photo get a new Kanera-designed avatar that reads well in every theme
- [Timeline] Scroll as far as you like in either direction, and see the date under your pointer highlighted down the chart
- [Editor] Code blocks in descriptions, comments and notes have syntax highlighting and a copy button

## Bug fixes

- [Cards] Card activity now names both changes when a card is renamed and its description edited at once, instead of only the rename
- [Notifications] Setting a due date that has already passed no longer sends you an overdue alert about it
- [Editor] Shift+Enter line breaks no longer leave stray backslashes after saving
- [AI agents] Google Antigravity and other MCP hosts no longer lose their Kanera connection when the sign-in token refreshes
- [Mobile] PDF attachments open in the preview on Android phones instead of showing a broken-file icon
- [Boards] Leaving a board no longer stops live updates in My priorities and the sidebar until you reload
- [Timeline] Month names in the header now stay in view as you scroll through a month
- [Boards] Guests from another organisation now see images inside card descriptions and comments
- [Cards] Failed card moves, duplicates and completions now show an error instead of silently snapping back
- [Security] One mistyped two-factor code after a lockout expires no longer locks you out again
- [CLI] `kanera` no longer sends your API key to the link passed to `notes.add_link --url`
- [Security] Removing a member, suspending an organisation or disconnecting an AI agent now takes effect everywhere immediately
- [AI agents] Creating a card with relations, or setting relations, no longer fails with a conflict when the agent passes an idempotency key
- [Appearance] Your theme and accent choice stay applied, even if saving fails
- [Mobile] Swiping back from a checklist item returns to its card

## Self-hosting

- Replace any trusted-proxy setting of `true` with the number of proxies in front of that service. With Dokploy's default routing, set `API_TRUST_PROXY=2`, `PUBLIC_API_TRUST_PROXY=1` and `MCP_TRUST_PROXY=1`.
- If you set `WORKER_PG_POOL_MAX`, use a value of at least `2`. The limit includes the database listener connection.
