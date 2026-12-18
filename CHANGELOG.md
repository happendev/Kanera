# Changelog

All notable changes to Kanera are documented here.

## [Unreleased]

### Added

- **Kanera plugin for Google Antigravity:** install the [plugin from a Kanera checkout](integrations/plugins/kanera/README.md) to get the Kanera skill and OAuth connection in one step.
- **Single sign-on (OIDC) for organisations** (Pro on hosted; every self-hosted organisation): owners and admins connect an OpenID Connect identity provider such as Okta, Microsoft Entra ID, Google Workspace or Keycloak under Settings → Security, and verify their email domains with a DNS TXT record. People at a verified domain choose **Continue with SSO** on the sign-in page. Optionally, new people the identity provider signs in join as members automatically (if a seat is free), and members can be required to sign in through it. Owners, members with other addresses and board guests keep their password, so the organisation can't be locked out.
- **See what an AI agent did in each run:** in a card's activity, everything an agent did during a run (its comments, its changes and the progress updates it posted) is grouped under that run's outcome, on a rail you can collapse. Your own comments and changes made while the run was going stay in the main feed. Progress updates are now kept as card history instead of being replaced by the next one; they never notify anyone.
- **Reorder a whole list in one call:** AI agents and integrations can rank a board's list in one request, with the `lists.reorder_items` MCP tool, `kanera list reorder` in the CLI, `lists.reorder()` in the SDK, or `POST /api/v1/boards/{boardId}/lists/{listId}/reorder`. It works like dragging each card and separator you list to the top in turn: they lead the list in that order, everything else stays where it was, and nothing appears in card activity or triggers automations.
- **Auto-queue Up next by due date:** due dates now sequence people's Up next for you. It's on for every workspace, new and existing; turn off **Auto-queue by due date** in a workspace's settings (General → Up next) where people order their queues entirely by hand. When one of the workspace's cards gets a due date, or someone is assigned to a dated card, it joins each assignee's Up next in due-date order: after the work they ordered by hand and any earlier-dated cards, before later-dated ones. On the day a queued card is due (in the queue owner's time zone), it moves up. Neither ever puts a card above one that is in progress or already due. A card dragged back down after moving up stays where it was put for that due date. Existing assignees who removed a card aren't given it back when someone else joins it, and a full queue (50 cards) isn't added to. The setting applies per workspace, so one person's queue can mix workspaces that use it and ones that don't.
- **Curate Up next from Team overview's panels:** with everyone in view, each person's Up next section lists their whole queue, not just its first few cards, and you can change it right there: drag a card in from their In progress or Assigned cards, drag rows to reorder, and remove one with its ×. The card stays assigned and goes back to Assigned. Selecting one teammate now always shows their queue beside their panel, and **Everyone** puts it away. On phones the queue stays in their panel instead. My overview's Up next section works the same way for your own queue.

- **Star your boards:** star the boards you use most with the star beside a board's name, or from a board's right-click menu in the sidebar. Starred boards get their own section at the top of the sidebar, above your workspaces, and you can drag them into the order you like. Stars are yours alone, follow you across your devices, and only show the boards you can open in the organisation you're in.
- **Turn a checklist item into a card:** choose **Convert to card** from a checklist item's menu to give it a card of its own, placed directly below the card it came from in the same list. The new card takes the item's text, description, assignee and due date, and the item's nested checklists become the card's checklists. The item is removed from the original checklist.
- **Kanera's MCP tools in Google Antigravity:** MCP hosts that only accept letters, digits, underscores and hyphens in tool names, such as Google Antigravity, can now enable every Kanera tool. Connect them to `https://mcp.kanera.app/mcp?tool_names=underscore` to get names like `cards_get` and `work_my_day` instead of `cards.get` and `work.my_day`. Kanera's OAuth details for that address name the address itself, which Antigravity requires before it offers **Authenticate**. Other hosts keep the usual names.
- **Preview checklist item notes on hover:** rest the mouse on a checklist item that has notes, or on its notes icon, to see the notes in a floating preview beside the pointer, without opening the item.

### Changed

- **Card history you can scan:** every history row in a card's activity now has a small icon on the person's avatar showing what kind of change it was, such as a lock for a new blocker, a tick for completion or a calendar for a due date. Outcomes are coloured (green when work is done or unblocked, red when it's blocked, overdue or failed, amber for warnings) and routine edits stay grey. A card named in a dependency row, such as "blocked by DEV-12", appears as a chip in the same colour.
- **A calmer automations page:** each automation reads as one **When** / **Then** row, with **Duplicate** and **Delete** in a **⋯** menu and a simpler editor.
- **Long quotes in replies are collapsed:** when a comment opens with a long quote, such as the comment it replies to, the quote shows as a short preview in the card and in the notifications drawer, so the reply itself is visible straight away. Click **Show full quote** to read it all.
- **Add a checklist in one click:** **Add checklist**, on a card or in a checklist item's details, now creates a checklist called "Checklist" straight away and puts the cursor in its first item, instead of asking for a title first. Click the title to rename it.
- **The SDK and CLI are now Apache 2.0:** `@kanera/sdk` (was MIT) and `@kanera/cli` (was ELv2), including the MCP code bundled into the CLI. The server and web app stay ELv2.
- **New look for people without a profile photo:** their generated avatar is now Kanera's own design, with brand-gradient colours, card-shaped characters and the odd smile. Everyone keeps a stable avatar of their own, and colours adjust to read well in every theme.
- **Faster everyday work:** cards open sooner, because the text editor now loads in the background after the card appears; live board updates, notification badges, link previews, My Day, moving a whole list of cards and imports now need fewer database queries and requests. Notification badges load in one request and fall back to loading each count separately if that fails. MCP `work.my_day` is answered in one request instead of seven or eight. New database indexes speed up common lookups, and expired-data cleanup deletes in small batches.
- **Endless scrolling and a crosshair on the Timeline:** the Timeline no longer stops a few weeks past your plan. Keep scrolling, dragging or zooming out and more calendar appears in either direction, up to five years beyond the planned work, without the chart jumping. With a mouse or pen, the day under the pointer is highlighted down the whole chart, and when the header shows weeks or months it also shows that day's date.
- MCP: fewer, broader tools (99, down from 106).
- Self-hosted: the worker's database pool is now exactly `WORKER_PG_POOL_MAX` (default `5`, minimum `2`), including its shared listener connection. Previously it used `max(2, budget - 2)`; the default now allows four concurrent worker queries instead of two, still within the documented connection budget.

### Fixed

- **Edit a sub-checklist item by clicking it:** in a checklist item's detail, clicking a sub-checklist item's text now edits it in place, so its menu no longer needs **Rename**. Pressing Escape while renaming any checklist item now only cancels the rename; it used to also close the item's detail or the card.
- **A checklist built in one go shows as one activity row:** when someone (often an AI agent) adds a checklist whose items already have their own sub-checklists, card activity now shows a single "added checklist …" row. It used to add another "added checklist" row for every sub-checklist, so a plan with seven phases looked like eight separate checklists. A sub-checklist added on its own, from a checklist item's detail or by an agent, now reads "added sub-checklist … on …" with the item it belongs to, in card activity and notifications, instead of looking like another top-level checklist.
- **Swiping back from a checklist item returns to its card:** on phones, swiping back (or pressing the browser's back button) while a checklist item's detail is open now closes just that item and leaves the card open. It used to close the card as well and return to the board.
- **Profile cards and Home agree on what you completed:** a profile card's **Done** tile now covers the last 28 days (**Done · 28d**), the same as Home's **Your progress**, so your own profile and Home show the same number. It was 30 days, which made the two look inconsistent.
- **Work done filtered by person counts automated completions:** when a board completes cards with an automation (for example "entering Done marks the card complete"), filtering a board's or Team Cards' Work done to a person now shows those completions for the card's assignees, in both the activity strip and the list, as Home and profile cards already did.
- **Card activity names every change in one edit:** when someone (often an AI agent) renames a card and edits its description in the same update, the activity row now says both, for example "renamed this card to … and updated the description", instead of only the rename. Its **View changes** button, which shows the description diff, now matches the line. Notifications for such edits name both changes too.
- **One avatar per person, everywhere:** comments and changes an AI agent makes for someone (marked "via Claude" or similar) now show that person's own avatar, online dot and profile card in card activity, and their avatar and online dot in notifications, including when grouped by person. Integrations that use an API key, such as Trello Sync, now show the same avatar in notifications as in card activity, instead of the face of whoever created the key. In Work done, an agent's work shows the person's avatar too. People without a profile photo also get the same generated avatar in board and table group headings (including your own "Me" group), Work done, the dependency map and related cards, instead of a different one there.
- **No overdue alert for a due date you just set in the past:** if you give a card a due date that has already passed, you no longer get an overdue notification, push or email about it. Everyone else watching the card or board, or assigned to it, is still told. A due date you set in the future still alerts you when it passes.
- Board, board group, label and custom field names in workspace settings and onboarding can now be renamed from the keyboard: Tab to the name and press Enter or Space.
- **No more empty space under short comments:** blank lines typed before or after a comment trimmed.
- Shift+Enter line breaks no longer leave stray `\` characters after saving. Older text with stray backslashes is repaired the next time it's saved.
- MCP hosts that leave out the `resource` parameter when refreshing an OAuth token, such as Google Antigravity, no longer disconnect when the access token expires.
- PDF attachments now open in the preview where the browser has no built-in PDF viewer and showed a broken-file icon.
- Leaving a board no longer stops live updates in My priorities or the sidebar for that board until the page is reloaded.
- Dragging a list, board, board group, label, custom field, select option, checklist template or automation between two neighbours that had been reordered many times no longer sometimes drops it one place too far. Moving a list also now saves its new position, any renumbering and its activity entry together.
- Removing someone from an organisation, suspending an organisation or ending a support session now also takes effect for workspace notes in search, the board-sync source picker, and connections the person already had open.
- Removing an AI agent connection now stops it at once, even if it was refreshing its sign-in at the same moment.
- The Timeline's month names now stay pinned to the left edge as you scroll. Before, a month's name scrolled out of view along with its first day, leaving the top header row blank.
- Deleting an attachment a board guest uploaded now removes the file and its inline images, instead of leaving them behind.
- Board guests from another organisation now see the host's images inside card descriptions and comments, along with images they uploaded themselves.
- Duplicating, completing, moving or copying a card now shows an error when it fails, instead of the card silently snapping back.
- One mistyped two-factor code after a lockout has expired no longer locks the account again straight away.
- Board guests are no longer asked to set up two-factor authentication because of an archived board or a suspended host organisation.
- Failed push notifications now wait before retrying instead of using up every retry at once.
- Deleting a list now also removes files that board guests attached to its cards.
- Self-hosted: an organisation admin can no longer replace or remove a GitHub App that other organisations are already using.
- Public API: requests signed in with a session are no longer counted twice against the per-address limit, and OAuth clients can authenticate with HTTP Basic when refreshing tokens or polling a device code.
- Server logs from the admin and public API processes now redact passwords, password-reset links, refresh tokens and two-factor setup secrets the same way the app API already did.
- MCP: `MCP_TRUST_PROXY` accepts the number of proxies in front of the server, so the client address used for rate limiting can't be forged.
- Self-hosted behind Cloudflare and another proxy (such as Dokploy's Traefik): rate limits now use each visitor's own address instead of putting everyone who reaches the same Cloudflare edge into one shared limit. The Dokploy guide now recommends proxy counts (`API_TRUST_PROXY=2`, `PUBLIC_API_TRUST_PROXY=1`, `MCP_TRUST_PROXY=1`) instead of `true`.
- CLI: `kanera notes.add_link --url <link>` no longer treats the link as the API address (which sent your API key to that host); `kanera cards.get MKT-42`, flags such as `kanera --json whoami`, `null` to clear a field, filtered `kanera commands` and `kanera doctor --json` all work as documented.
- SDK: file uploads are never retried automatically (a retry could attach the file twice), `signal` and `timeoutMs` now also apply to card-key lookups, and error messages are no longer empty over HTTP/2.
- AI agents creating a card with relations, or setting a card's relations, no longer fail with a conflict when they pass an `idempotencyKey`.
- SDK: `automations.executions()` now pages with `limit`/`offset` and returns the runs as an array (plus a new `iterateExecutions()`); `workspaces.get()` returns labels as `cardLabels`; the `Automation` type describes the real trigger fields; `lists.moveCards()` and `lists.archiveCards()` accept `boardId`, and `moveCards` no longer offers `atTop`, which the API never honoured; `notes.deleteAttachment()`, which the public API never served, is removed. The OpenAPI document now names an attachment's size `byteSize`, as the API returns it.

## [1.12.0] - 2026-12-07

CLI 2.4.0 and MCP 4.4.0 ship with this release. The SDK follows the workspace version.

### Added

- **Sign in with Google, Microsoft or GitHub** (hosted): sign up, sign in or accept an invite with one of those accounts instead of a password. An account the provider has verified is linked to your existing Kanera account with the same email automatically; otherwise Kanera emails you a code first. Connect or disconnect accounts, or add a password, under Account → Security. Signing in this way satisfies an organisation's two-factor requirement; if you turned on two-factor authentication yourself, you're still asked for the code.
- **Invite people straight onto boards:** an organisation invite can now grant specific boards as Editor or Observer, so the person lands on them when they join, and an invite no longer needs a workspace. Owners and admins can create one from a board's members menu, or, once they've created their first board or workspace, as an optional step in setup that also names the organisation.
- **Example cards in templates:** boards created from a template start with a few example cards in its lists, so there is something to move and edit straight away. Blank and Hiring Pipeline start empty.
- **Security emails:** Kanera now emails you when your password is changed or reset, two-factor authentication is turned on or off, recovery codes are regenerated, or your email address changes (sent to the old address). Members are also emailed when an organisation is deleted.
- **AI agents link the cards they create:** over MCP and the CLI, a new card can be created already blocking, blocked by or related to other cards, including other cards created in the same batch, so plans arrive with their dependencies instead of card numbers written in descriptions.
- **AI agents can send feedback** (hosted): a new `feedback.report` MCP tool, also in the CLI and as `POST /api/v1/feedback`, lets an agent report a Kanera error, a missing capability or a suggestion straight to the Kanera team.
- **HTML attachments:** `.html` files can be attached to cards, comments and notes, and open in the preview as a rendered page, with a download button. The page runs isolated from Kanera, so it can't reach your account or the board.
- **JSON attachment previews:** `.json` attachments open in the preview, pretty-printed, wherever they appear on a card. A file that isn't valid JSON is shown as stored.
- **See when someone changes your Up next:** when somebody else adds, moves or removes cards in your Up next, its button lights up until you open it (on phones, the menu button shows a dot), so there's no need to tell people their priorities changed. Opening Up next on one device clears it everywhere.
- **Copy prompt for coding agents:** a card's menu, and the ⋯ menu in an open card, can copy a ready-to-paste prompt with the card's key, link, title, description and checklists, asking a coding agent to carry out the card and track its work there through the Kanera MCP.
- **Emailed organisation invites:** add an address when creating an invite in Users and Kanera sends the invite link to it. The link still works however you share it.
- **Mark a group of notifications read:** every heading in the notifications drawer (a day, board, person or organisation, depending on how it's grouped) has a mark-read button that clears that group, including older notifications not yet scrolled into view, while keeping the current tab, board, user and search filters.
- **Scratchpad, quicker in and out:** press ⌘K/Ctrl+K, type, and choose **Add to scratchpad** to drop a task onto your scratchpad's Inbox page without opening it. From the scratchpad's ⋯ menu, **Create card from this line** opens a board's new-card form with that line as the title. Page search now looks inside pages too, and shows the line that matched.
- **Clickable totals on My Cards and Team Cards:** the overdue, due next 7 days and completed counts above the list are now buttons, like the Dependencies view's, that filter the list to exactly those cards. Click it again to clear the filter.
- **Completed-cards grid on My Cards and Team Cards:** My overview shows your own completed-cards grid, and picking a teammate on Team Cards shows theirs, as on the profile card. It covers boards you can open and shows as many weeks as fit the panel, up to a year. Click any day to open Work done on that day.
- **Import from Azure DevOps, ClickUp, GitHub and Excel:** workspace import now offers seven sources. Connect Azure DevOps with a personal access token and pick a project, connect ClickUp with an API token and combine up to 25 lists into one board, or connect GitHub with a personal access token and pick a project. Kanera reads work items, tasks or project items with their states, tags or labels, assignees, dates, custom fields, comments, attachments (including images and files in descriptions and comments) and, for Azure DevOps and ClickUp, checklists, and never stores the token. GitHub projects keep their board columns, iterations and other project fields, and each card links back to its issue or pull request. Each source can also import its own export (CSV, or TSV for GitHub project views), with columns recognised automatically. Excel `.xlsx` workbooks import like a CSV, with a choice of sheet. The source picker shows each service's logo.

### Changed

- **More faithful imports:** Trello imports keep start dates, due times (as the nearest due slot), creation dates and the right day on date fields, and cards in archived Trello lists stay archived. Images in imported descriptions and comments now point at the copied files. Archived lists are skipped by default for every source, and CSV imports can map a start date column. Kanera imports can map people to organisation owners and admins who aren't listed workspace members, instead of failing.
- **Work done reaches any day, and Back steps between displays:** Work done is no longer limited to the last 60 days; its activity strip pages back with the period you open. On My Cards and Team Cards the display is part of the address (`?view=`), so Back and Forward move between Overview, Board, Table and the rest, and a link opens on the same display.
- **Redesigned checklists:** each checklist on a card is now its own panel with a progress ring, a count of overdue items, and a progress bar under its title. Dates and assignees line up in columns, a finished item gets a solid green tick, and a finished checklist turns green so it reads as done even when collapsed. The bulk assign, set date and delete actions appear when you point at a checklist's header (they stay visible on touch screens), and on phones the header wraps so long titles stay readable. Sub-items now expand inline under their item, where you can tick them off without opening the item.
- **Redesigned board members menu:** one field searches the board and adds people. Type an email address to invite someone outside the organisation as a guest, or (owners and admins) to the organisation, without going to workspace settings. Existing guests from other boards can be added by name. Admins are listed separately with the reason they have access, each person has a single access control for role, assigned-items-only and removal, and pending invites for the board are listed and can be withdrawn.
- **Shorter signup:** creating an account asks only for your name, email and password. Your organisation starts as "Private" and can be renamed in settings, and the theme follows your device until you pick one.
- **Clearer emails:** subjects name the card or person, card emails have an Open card button, footers say why you got the email, and every email includes a plain-text version.
- On phones, setup keeps its Create board and Continue buttons in view instead of below every template.
- **Faster loading across the app:** the boards list, opening a card, notification badges and the notification list, Home, My Cards, priorities and search do less work on the server for each request, so pages load quicker and the server copes better when many people are busy at once.
- **Readable description changes:** View changes on a description edit now shows the description as it reads on the card, with headings, lists, links and diagrams drawn, instead of a line-by-line Markdown diff.

### Fixed

- The scratchpad no longer loses what you type straight after clicking "Start typing" on an empty scratchpad, and new pages open ready to write in instead of asking for a name. Pages are named after their first line until you rename them, and **Not saved** can be clicked to try again.
- Picking up a card on a board no longer makes it slide away from the cursor, which happened most on wide screens and on cards far from the top-left corner. The card you drag now looks exactly like the card on the board, at the same size, with everything in the same place.
- Signing out or losing a session clears offline copies, local drafts, recent history and pending shares from the browser. Cleanup failures recover automatically without interrupting sign-in.

- Security hardening: malformed IDs, dates, numbers and import data return validation errors, outbound integrations and push reject unsafe destinations, rich text, search results and CSV exports cannot inject markup or formulas, and self-hosted trust-proxy settings accept a proxy count.

## [1.11.0] - 2026-11-12

### Performance

- Card activity opens faster on busy boards, large notification inboxes page more efficiently, and board updates use fewer database writes for large audiences.
- Calendar measures its panel before rendering and folds crowded days behind “more”. Dependencies loads nearby chain contents as you scroll, keeping large maps and phone layouts responsive.

### Added

- Self-hosting now has a one-command installer with localhost and production modes, automatically generated secrets, optional automatic HTTPS through Caddy, and support for an existing reverse proxy.

- **Undo comment deletes:** deleting a comment shows a **Comment deleted** toast with **Undo**; the comment is only removed for everyone once the toast closes.
- **Up next:** drag cards directly from Assigned or In progress in My Cards and Team Cards overviews into the open queue.
- **Up next selection and Move to top:** Ctrl/⌘-click or Shift-click several Up next rows (or Not queued cards) to drag them as one; dragging a selection out removes it. Each row has a **Move to top** button, which moves the whole selection when used on a selected row. Board sections in Not queued can be collapsed.
- **Unlink on the Dependencies map:** hover a connector or either of its cards and an unlink button appears on the line; one click removes the dependency, with **Undo** in the toast. Clicking a connector and pressing Delete works too, the buttons are reachable with Tab, and on touch screens they're always shown.

- **Mermaid diagrams:** ```` ```mermaid ```` code blocks are drawn as diagrams in card descriptions, notes and Markdown attachment previews, using the app's theme, accent colours and rounded shapes. Wide diagrams scroll within their frame to keep labels readable; comments keep showing the source.
- **Mentions tab in notifications:** once someone has @-mentioned you, the notifications drawer gets a **Mentions** tab (with its unread count) listing every comment that mentions you, read or unread. On phones the drawer's Group, Board and User menus now share one row.
- **Thumbs-up from notifications:** a notification for a comment that @-mentions you has a thumbs-up button beside the read dot, so you can acknowledge it without opening the card. Reacting marks the notification read.
- **Agents filter in card activity:** cards an AI agent has commented on get an **Agents** tab beside All and Comments, showing only the comments and changes connected agents made and how their runs ended.
- **Richer card creation:** the public API, MCP, SDK and CLI accept custom-field values by ID and an external reference in single and bulk card creation. Each card, its values and its reference are saved atomically.

- **Timeline view:** a Gantt-style board view with one bar per card from its start date to its due date, grouped by list, assignee or label. Zoom smoothly from days to years with the zoom buttons, the slider, Ctrl + scroll or a trackpad pinch, **Fit all** to show every scheduled card at once (how the chart opens until you pick a zoom of your own), and drag the chart's background to pan. Each row shows the card's labels in full on a line under its title, so a blocking bug is visible without regrouping; drag the edge of the names column to widen it for long titles (double-click to reset). Drag a bar to reschedule it keeping its working-day length, pull an end to change its length, click an empty lane to place an unscheduled card, and drag from a bar's end onto another card to make it wait on the first. **Critical path** highlights the chain with no slack and shows how far each other card could slip; prerequisites planned to finish after their dependents start are flagged as scheduling conflicts. Keyboard shortcut `7`.
- **My overview:** My Cards has an **Overview** display like Team Cards', for just your own work: what you have in progress and for how long, what you recently touched, the head of your Up next, the rest of your open cards and what you finished in the last 7 days. The stats open each set of cards in full.
- **Timeline on My Cards and Team Cards:** the Timeline view is also a display on My Cards and Team Cards, over every board in scope. Rows group by board until you choose another grouping; dependency wires and the critical path follow chains within each workspace, and a card can be rescheduled or linked wherever you can edit its board.
- **Start dates:** cards can carry a planned start date next to the due date, shown in card detail with the working-day length, in a hidden-by-default **Start date** table column and sort, in exports and activity. A start can never sit after its due date: moving a due date earlier pulls the start along.
- **Automations:** new **Start date arrives**, **Scheduling conflict appears** and **Critical path slips** triggers, and `{{card.startDate}}`, `{{schedule.blocker}}` and `{{schedule.days}}` in comment templates. The scheduling triggers fire once per boundary: a card that gains its first conflict, or a critical-path card whose slip moves the board's projected finish.
- **Planning features on or off:** organisation and workspace admins can switch off **dependencies**, **start dates and the Timeline**, and **time in progress** (Organisation settings and workspace Settings → General, all on by default) for teams that don't need them. A feature that's off disappears everywhere at once, live on open boards, and is closed to MCP, the CLI, SDK and public API too (`DEPENDENCIES_DISABLED`, `TIMELINE_DISABLED`, `IN_PROGRESS_DISABLED`), with its automations and events paused. Nothing is deleted: turning it back on restores relations, start dates and recorded time.
- **AI agents and integrations:** start dates through MCP (`cards.create`, `cards.update`, `cards.bulk_create`, `cards.dependency_graph`), the CLI, SDK and public API; relative dates such as "next Monday" work for starts too. A new **`work.schedule`** tool (`kanera schedule`, `POST /api/v1/cards/schedule`) returns the Timeline's schedule for a board or workspace: planned bars, slack, critical path, conflicts, projected finish and slip against the latest due date. `work.my_day` adds the user's cards with scheduling conflicts and their critical-path cards, Portfolio rollups carry schedule health per board, and agents can subscribe to `schedule.conflict_detected`, `schedule.conflict_resolved` and `schedule.critical_path_slipped` events.
- **Timeline notifications:** assignees hear when a card's start date changes (one notification per edit; a due date that drags the start along names both). A card's assignees and watchers are told once when it first becomes planned to start before one of its blockers finishes, never when the conflict was their own edit, and not again until it clears and recurs; the conflict is also recorded in the card's activity. The daily digest and `work.my_day` list your cards that missed their planned start without going in progress.
- **Example automations reworked:** the automations Examples menu now offers rules real teams run, modelled on the workspace templates and matched to your own list, label and field names: label work by the list it lands in, set a response target for new requests, send finished checklists to review, escalate overdue work, flag stalled or over-estimate work as at risk, move ticked-off cards to Done, and a new **Planning** group for start dates, unblocked work and scheduling conflicts. Examples whose planning feature is switched off are not offered, and an example the workspace cannot build sensibly is shown greyed out with what it needs instead of guessing.
- **In-progress limits for automations:** **Card in progress too long** can use its own limit in hours or days, or a number field such as an estimate, firing when a card's tracked working time passes it (a working day is 8 hours). It fires once per card; raising an estimate runs it again only when the card passes that too. Cards already past the limit when a rule is turned on are skipped unless **Include cards already past the limit** is on.
- **Editor shortcuts:** in descriptions, comments, notes and the scratchpad, Ctrl + backtick toggles inline code on selected text (including keyboards where backtick is a dead key), Ctrl+K inserts or edits a link, and Ctrl+backslash clears inline formatting while preserving text, headings and lists. Command equivalents are also supported on Mac. Strikethrough now stays visible in rendered descriptions, comments and notes after saving.
- **GitHub pull requests on cards:** with the GitHub App connected, a pull request whose branch, title or description names a card key (such as `KAN-123`) appears in that card's new **Pull requests** section and activity, and its state stays current as it moves from draft to open, merged or closed. Pull requests from forks are ignored. **Copy branch name** in card detail and the card menu gives a branch that links itself. Self-hosted deployments set `GITHUB_APP_WEBHOOK_SECRET` and the App's webhook URL (see DEPLOY.md).

### Changed

- **Self-hosting:** the Docker Compose file now publishes the web app on `127.0.0.1:4200`, so a fresh `docker compose up -d` opens at <http://localhost:4200> without a proxy and your HTTPS proxy has a fixed target. Change the port with `WEB_BIND_PORT`; if something on the server already uses 4200, set it before upgrading.
- **Interface refresh:** a cleaner, more consistent look across boards, tables, Calendar, Timeline and Dependencies, Home, My Cards and Team Cards, notifications, menus, the new card dialog and card detail, with clearer light and dark themes. Phones get the full screen width, with navigation behind a menu button, and larger touch targets.
- **Faster card details:** sections render independently, large collections defer offscreen rendering, and realtime bursts share one offline-cache write. Detail/feed loads are cancellable and deduplicated, unchanged reconnects use conditional requests, and per-card revisions preserve live edits without retrying the initial detail load.

- **Onboarding templates:** lists now start with colors suited to their workflow stages, carried through to workspace and standalone boards.

- **Kanera's own messages:** notifications and card activity from Kanera itself (time-in-progress alerts, automations, scheduling conflicts) now show the Kanera logo mark instead of a generic avatar.

### Fixed
- **Pickers and menus are easier to read:** the date, reminder and period pickers, label, member and watcher popovers, and other menus now share one look in every theme. Shortcut and time buttons no longer fade into the panel on Dark and Carbon, and list names, "too long" counts and other amber warnings are readable on Light and Paper.
- **Archive all cards:** Undo now restores the archived cards instead of failing, and each card's activity records the archive, as it does when cards are archived one at a time or from a selection.
- **Moving cards:** a move that fails, or whose confirmation arrives late, no longer puts the card back over a teammate's newer move, on boards and in My Cards and Team Cards. A move from card detail that fails now returns the card to its list instead of leaving it where it was dropped.
- **Board mirrors:** completing a mirrored card clears the copy's overdue alert, and reopening it raises the alert again if the copy is still overdue, as for any other card.
- **Card activity:** archive and unarchive entries are shown in your language instead of untranslated English.
- **Offline notes:** reopening a previously viewed workspace note while offline now shows its contents instead of “No note selected”. The note updates automatically when you're back online.
- Rapidly reversing a list move now removes its activity and inbox notification. Forward moves remain separate, and every move still runs its events and automations. Applies to individual and bulk moves.
- Deleting a standalone board removes it from the sidebar straight away instead of leaving a dead link until the page is reloaded.
- **Numbered lists:** a numbered list interrupted by bullet points keeps its numbering after saving instead of restarting at 1.
- Demo seed card creations and recent list moves now record their human actors, so teammates' recent work appears in the activity overview.
- Updated application dependencies and monitoring images to resolve available high and critical security fixes.
- Conditional card detail and activity reads now finish their 304 response once, avoiding duplicate-send errors.
- API and worker shutdown now drain background work before closing realtime and shared connections, handle idle PostgreSQL connection errors, and finish connection cleanup when a dependency stops first.
- Workspace deletion now recovers from transient database deadlocks while realtime events are being dispatched.
- Fixed cases where text in Scratchpad, Notes, card and checklist descriptions, or comments could disappear or revert after reconnecting or reopening an editor. Older save responses no longer discard newer drafts, and failed background refreshes keep the current scratchpad text intact.
- **Comment saves:** failed saves now show an error and leave your draft available to retry.
- Lines that start with "1.", "-" or "#" after a Shift+Enter line break in a description, comment or note no longer reopen as a list or heading with a stray `\` left behind.
- A teammate's change that arrives while you're dragging a card no longer shifts the lists or table rows under your pointer, on a board or on My Cards and Team Cards, so the card lands exactly where you dropped it. The view catches up as soon as you let go.
- A card moved into progress outside working hours no longer looks stuck at "<1m": its time-in-progress chip shows a pause icon, card detail says **Paused until** the next working start, and the tooltip explains that only weekday 09:00–17:00 counts. Nothing tracked yet now reads "0m" on the tile and in card detail alike.
- **Agent comments:** comments an AI agent wrote on your behalf now show **Edit** and **Delete** alongside **Reply**, as your own comments do.
- **Comment actions on touch:** on phones and tablets, Reply, Edit, Delete and the thumbs-up under each comment are always visible with full-size tap targets, instead of appearing only on mouse hover.
- **Mention avatars:** @-mention chips in notification comment previews, and mentions of people no longer on the board, now show the person's profile picture instead of a generated placeholder.
- Offline, My Cards and Team Cards now say once that you're looking at a saved copy, in the page's banner, instead of repeating it inside Overview, Timeline, Dependencies and Work done.
- Cards completed by an automation (for example, moving a card to Done) now count as done for their assignees on the My Cards and Team Cards overviews and their Work done timelines, instead of disappearing from **Recently done** and the **Done** count.
- A teammate's change that arrives while you're searching on My Cards or Team Cards now shows up in the overview, Work done and Dependencies straight away, instead of waiting for the next change.
- On a board, a teammate's change made while archived cards, a completed date range or **Clear all** was reloading the board no longer gets reverted on your screen.
- Dragging several selected cards onto **Up next** on My Cards or Team Cards now queues them all where you drop them, in the order the view sorts them, instead of only the card you grabbed.
- The notification read dot now sits in the same spot on every notification, grouped or not, so you can clear the unread list by clicking down it without moving the pointer and accidentally opening a card. The timestamp moves onto the same line, beside the dot.

- **Mark all read** on the notifications Agent tab now clears only agent notifications, leaving the rest of your unread inbox alone.

- Saving unchanged card titles, descriptions, checklist titles/items or custom fields no longer inflates activity change counts or updates saved timestamps. Repeated empty clears are ignored, and unchanged custom fields do not retrigger automations.

- Adding checklist items in quick succession no longer lets an earlier save response erase the next item's draft.

- Deleting a cover attachment hides the card header immediately, with Undo restoring it. Original upload activity now indicates when the attachment has since been deleted.

- **OAuth setup:** malformed authorization and client-registration requests return validation errors instead of internal server errors.

- **Scratchpad:** text you were editing could be replaced by an older copy and the cursor thrown to the end of the page when the scratchpad reloaded in the background (switching back to the tab, or the connection dropping and returning), especially on slow connections or on pages with images.

- **Notifications:** deleting a comment now removes the comment, mention and reaction notifications it produced, instead of leaving an empty "commented" entry in people's inboxes.
- **Offline use:** Timeline, Dependencies, Work done, Team overview and personal or teammate Up next queues retain their last saved data across boards, My Cards, Team Cards, Home and the drawer. Cached content stays readable, with edits, dragging, undo and online-only account/navigation actions disabled until reconnecting. Reconnecting refreshes the data and restores controls. The offline notice no longer blocks taps on the phone account menu.
- Keyboard shortcuts respect open dialogs, Tab stays in search above a card, and E focuses the card title for editing. Navigation sequences no longer consume text after focus changes, and unavailable redo no longer falls through to undo.
- Toolbar and header buttons keep their text labels whenever their row has room, at any screen size, instead of turning icon-only below a fixed width. Space runs out in steps: the board's member avatars compact first, then labels drop one at a time from the end of the row. On a 320px phone every board view now fits on the view switch.


## [1.10.0] - 2026-10-24

Ships alongside **CLI 2.2.0** and **MCP 4.2.0**.

### Added

- **Card dependencies:** link cards as **blocked by**, **blocking** or **related**, including across boards in the same workspace. Manage links from card detail or the right-click menu, see blocked status live, use the **Blocked** filter on boards, My Cards and Team Cards, and see Blocked and At risk counts in the board overview and Portfolio.
  - **Dependencies view:** explore blocking chains across boards with a visual map, Timeline or Steps. Spot bottlenecks, at-risk work and the critical path; add or remove dependencies directly on the map with undo and redo. Works offline from your last saved copy.
  - **Notifications and handoffs:** assignees and watchers hear when work becomes blocked or ready to start, with configurable inbox, email and push notifications.
  - **Automations:** use the new **Card blocked** and **Card unblocked** triggers to act when work gets held up or becomes ready. Completing blocked work shows a warning you can override.
  - **AI agents and integrations:** manage dependencies, query blocking chains and filter blocked work through MCP, the CLI, SDK and public API.
- **Getting started checklist:** a guided checklist on Home that teaches cards, filters, notes, team setup and agents, ticking each step off as you do it. Hide it to your account menu or remove it for good; it retires itself after 35 days. Replaces the old "First steps" card.
- **Notification sounds:** choose the original chime, three new gentle Kanera sounds (Ripple, Bloom and Pebble), or None in Profile settings → Notifications.
- **Time in progress:** mark lists as **In progress** and each card in them tracks working time (09:00–17:00 weekdays), shown on the card, in card detail, the table and Work done. Cards in progress too long turn amber, notify their watchers and can trigger automations; admins can correct a card's time.
- **Team overview:** a new Team Cards display with one panel per teammate showing what they have in progress (longest-running first), what they recently worked on, the head of their Up next, their other open cards by due date, and what they finished in the last 7 days. Open, In progress, Overdue and Done 7d counts expand into the full list, in-progress work with no assignee gets its own panel, and quiet teammates fold into one row.
- **React to and comment on uploads:** when someone attaches a file, such as a screenshot of what they've built, the activity row now has a thumbs-up and a Comment button right under it. Comment starts a reply that links the file and mentions whoever uploaded it.
- **Thumbs-up notifications:** when someone gives your comment or uploaded file a thumbs-up, you now get an inbox notification and a push notification. Email is off by default; turn it on under Profile settings → Notifications ("Thumbs-up on your comment or file"). Removing the thumbs-up takes the notification back. Duplicated cards keep the thumbs-ups on their copied files.
- **Work done report:** Work done has a new **Report** layout on boards, My Cards and Team Cards: a plain-language summary of the period, the key counts with changes against the previous period, a daily flow chart, where open work sits, what needs attention right now with the cards named, activity and workload per person, and breakdowns by workspace, board, label, select field and checklist. Sections appear only when there is something to show.
- **Board counts in workspace settings:** the Boards list in workspace settings now shows, under each board's name, its done share as a thin bar, open and overdue counts, checklist progress, the next due date, when it was last updated and who is on it. The counts respect assigned-only access and match the Portfolio.
- **Date range presets:** the completed-cards, table and Work done date pickers now offer This week, Last week, This month, Last month and Last quarter alongside the Last N days shortcuts.
- **Picker shortcuts:** label, member and select pickers support arrow keys, Home/End and Enter, highlight the text you searched for, and workspace admins can create a missing label straight from the card's label picker.
- **Plan usage meters (hosted):** Account Plan settings show live usage of boards, members or seats, active automations and this month's automation executions against your plan, with a warning as you near a limit.
- **Kanera speaks your language:** the whole app, including onboarding, boards, cards, notifications, settings, emails and push notifications, is now available in English (US), English (UK), Spanish, Brazilian Portuguese, French, German, Japanese, Dutch, Norwegian Bokmål, Simplified Chinese and Traditional Chinese. Choose a language under Profile settings → Language (or from the sign-in page). It is saved to your account, so every device and every email follows it.

### Changed

- **Home:** restructured and showing blocked
- Adding checklist items in card detail now shows in the card's activity. Items you add to one checklist in quick succession are grouped into a single "added N checklist items" entry.

- **Appearance and visual polish:** new Comfortable and Compact density options, theme previews and accent swatches; clearer list icons and colours across calendars, activity and reports; consistent shadows, status tints and drawer motion; and tidier board icons and activity grouping.
- **Performance:** faster boards, tables, card details, global views, navigation, search, notifications and settings, with quicker member menus and fewer requests when returning to an open tab. Sorting, time formatting and progress chips do less repeated work; smaller parallel API query groups limit database contention, while AI-agent reads, realtime delivery and background jobs also run more efficiently.
- **More reliable agent handoffs:** Kanera skills, CLI setup instructions and MCP guidance now make live runs, outcome comments, verification and appropriate list moves part of carrying out a card, including boards with custom workflows.

- Account settings now have a Security page for two-factor authentication and password changes, and a Preferences page for Card Keys and Scratchpad visibility, with links to both guides.

- Plain text attachments (.txt, .log) now open in the preview viewer like images, PDFs and Markdown instead of downloading.

- Table view on tablets now stays a real table, with column headers and a pinned Title column you scroll sideways from, instead of stacking every row into a card. Only phones stack.
- On phones and tablets the board header keeps New card and the board menu beside the title; Board overview and Watch move into the board menu.
- Cards with unread activity now stand out on busy boards: alongside the bold title and dot, the tile gets a faint accent tint and an accent ring.
- Emails now show dates in the recipient's language and its date order, with the month named (for example "12 Oct 2026" in UK English), instead of US month-first order for everyone.

### Fixed

- Reordering inline images in descriptions, comments, notes and scratchpad no longer uploads a duplicate image.
- Calendar tiles no longer cut off the due time beside the card key; assignees sit top right in the label row so the title and its details get the full width.

- Closing a profile while it is still loading no longer causes an Angular error when the response arrives.
- Board mirrors now copy attachments uploaded by guests from another organisation, instead of failing to find the file and retrying the card indefinitely. A card that still can't sync (for example, its source file is gone) stops retrying after about a day and resumes when the source card changes or the mirror is resumed; one broken card no longer holds up the rest of the mirror.
- Emails to reserved test domains (`.test`, `.example`, `example.com` and similar) are no longer sent from production, and a recipient the mail server permanently refuses is marked failed straight away instead of being retried.
- Self-hosted monitoring: Alloy no longer re-sends old container logs that Loki rejects after a restart, and a new alert catches log entries Loki rejects (4xx) or Alloy drops, which the 5xx alert missed.

- Clarified translated card deselection, upcoming deadlines, assignment activity and copied email addresses; corrected Japanese relative time and the French purple colour label.

- Shared chat destinations now have a message language setting. Validation details, import warnings, note draft recovery messages and installed-app descriptions and shortcuts now follow the selected language.

- Deleting a note, board or workspace now removes the files attached to its notes from storage instead of leaving them behind. Files a duplicated note still shows are kept.
- Duplicated cards, duplicated notes and mirrored cards now own their images: inline images in the copy's description, note body, comments and checklist item details point at the copy's own files, so they keep working after the original's attachment or note is deleted. Duplicating a note now copies its attachments too.

- Copy card link now includes the organisation key, so links copied from card detail open the correct card.

- The import wizard now fits narrow screens, and the CSV import names its detected delimiter.
- On phones, pickers and menus (assignees, labels, dates, boards and others) now open right beside the button you tapped instead of at the bottom of the screen, leaving a gap.
- Tapping a push notification on Android now opens the card again, instead of leaving Kanera in the background.
- Default avatars now pick colours that suit the active theme, so near-black ones no longer vanish on dark themes and pale ones on light themes.
- @mention chips are now clearly tinted in each person's colour, and the palette no longer has near-identical neighbours (blue/indigo, teal/cyan), so different people's mentions are easier to tell apart.

## [1.9.0] - 2026-10-11

Ships alongside **CLI 2.1.0** and **MCP 4.1.0**.

### Added
- **Prebuilt self-host images:** releases publish amd64 and arm64 Docker images and attach a standalone Compose file plus example environment files.
- **Card reminders:** remind yourself about any card from card detail or its right-click menu, with quick picks (in an hour, tomorrow morning, next Monday) or any date and time within 8 weeks. Reminders are private, arrive once as a notification, email, push or personal channel, show as an alarm on the card tile, and are listed on Home. The board filter has a **Reminder set** quick filter, and completing a card clears its reminders.
- **Storage management:** Settings → Organisation → Storage shows usage by card attachments, notes, personal files and workspace. Admins can find large or old files, including those on archived cards, and delete up to 100 at a time. Hosted organisations get a warning email at 80% of their allowance; self-hosted deployments choose local disk or S3 here.
- **User profiles:** click a person's avatar for a profile card with their details and recent activity.
- **Hide Portfolio:** organisation admins can turn Portfolio off for the whole organisation.
- **Organisation AI agent policy (hosted):** admins set agent access to Off, Read only, or Read and write under Settings → Organisation → Security. It covers MCP connections and personal API keys, including board guests.
- **Agent Workflow template:** Backlog, Agent Working, Waiting on Me, Review and Done lists that AI agents move cards through as their runs start, block, resume and finish.
- **My day for agents:** MCP `work.my_day` and CLI `kanera my-day` return your overdue, due-this-week and stale cards across every board plus your "Up next" queue. A weekday-morning `my_day.ready` MCP event lets agents act on it unprompted.
- **Quick capture:** tell an agent "remind me to…" and it adds a task to your scratchpad Inbox (MCP `scratchpad.capture`, CLI `kanera capture`).
- **Reminders and watching for agents:** MCP `cards.set_reminder`, `cards.set_watching`, `reminders.list` and a `reminder.due` event, with matching CLI commands, SDK methods and public API routes.
- **Bulk card creation:** MCP `cards.bulk_create` (public API, SDK) creates up to 50 cards in one validated call. `workspaces.create` and `boards.create_standalone` accept seed `cards`, and `boards.create` can start a standalone board from a template.
- **Notification inbox for polling agents:** MCP `notifications.list` (CLI `kanera inbox`, SDK `cards.pollNotifications`) lets a local agent pick up replies and @mentions without a webhook.
- **Attachments for agents:** agents can read images and text-based attachments (`cards.get_attachment`) and upload local files through a single-use link (`cards.create_upload_link`, CLI `kanera card upload-link`).
- **Natural dates for agents:** MCP accepts "tomorrow 1pm" or "next friday", resolved in your time zone.
- **Copyable MCP setup snippets** for Claude Code, Cursor, VS Code / Copilot, Codex and Gemini CLI under Settings → API Keys.

### Changed
- Web bundle size warnings allow room for growth; Angular retains higher error limits, while compressed-size budgets are advisory.
- **Free plan includes AI agents:** Claude, ChatGPT, Cursor, the CLI, MCP and personal API keys now work on Free-plan boards. Workspace API keys, service agents and webhooks remain Pro-only.
- **Per-user API rate limits** apply per second and per minute at the plan of the organisation that owns the board, with a short queue for bursts.
- **You follow your AI agent's work:** cards an agent creates for you are watched automatically, and its activity reaches you as "You via Claude".
- **Leaner MCP:** the tool catalog is a fifth smaller, read-only connections see only read tools, and unknown fields now fail loudly instead of being ignored.
- **Settings reorganised** into **Your account** and **Organisation** tabs; old links still work.
- **Workspace team notes** can be edited by every workspace member.
- **Faster app:** fewer database queries, renders and transport round trips.

### Fixed
- Editor freezes, note saving, and Global Work refresh regressions.
- Organisation invitations could bypass mandatory MFA.
- Subscription handling for late cancellations, with reconciliation.
- Angular concurrency, state sync, invitation, due-date, realtime and integration bugs.
- Cards showing checkbox custom fields incorrectly.
- MCP tools now return a reauthorization challenge on expired or revoked credentials.

## [1.8.0] - 2026-10-07

Ships alongside **CLI 2.0.0** and **MCP 4.0.0**.

### Added
- **MCP:** MCP 2 and MCP events support, batch operations, a list event, a priority-changed event, and updated tools.
- **CLI:** OAuth login flow and an update check.
- Board Overview, replacing Board Health.
- Separators can be added between cards, the same way as new cards.
- More email notification triggers.
- A settings toggle for Notes.
- Better PWA install support.
- Build information shown for both hosted and self-hosted deployments.

### Changed
- Navigation menu has a clearer hierarchy. Guests with access to only one board get a simpler menu without the workspace level.
- Mobile cleanup: keyboard shortcuts are hidden on touch devices, and panels and attachment buttons are tidier.
- Table view: improvements to tabs, saving, and data processing.
- Board setup page puts groups at the bottom.
- Cancelling OAuth now asks for explicit confirmation.
- Mirror icons are updated across components.
- Node.js and service images are updated to the latest patch versions.

### Fixed
- Card-to-card links now work correctly; broken links show a toast.
- The comment editor places the cursor in the right position.
- Pinch-to-zoom works in the lightbox on mobile.
- Notification counts are accurate and aligned correctly.
- Pages no longer flicker on reload when you return to the tab.
- Card actions render above cover media.
- CLI auth route and Angular build warnings are fixed.

### Internal
- E2E test suite with parallel CI shards and reliability fixes.
- Lint cleanups and general project cleanup.

## [1.7.0] - 2026-09-10

### Added
- **Undo** support.
- **Themes:** new themes, accent colours, and theme sync.
- AI agent attribution and new automations.
- Command palette quick actions.
- Calendar: drag and drop to change dates.
- Board: add a new card between existing cards; drag and drop several selected cards to other lists.
- Board background and a compress-cards button.
- Table: sticky header.
- Drag and drop boards in the navigation.
- Leave a board.
- Forms autosave and warn about unsaved work.
- Toasts for bulk actions.
- MCP: separator control.

### Changed
- UX: empty states, loading states, menu primitives, focus trapping, panel positions, and contrast are more consistent.
- Keyboard shortcuts and background colours are refined, and Settings now uses tabs.
- Home page update and better mobile responsiveness.
- Toast system is consolidated, and the toast and notification panel load lazily.
- Shared date formatting.
- Note options are decluttered; the scratchpad and Up Next are tidier.
- Seed data tweaks; demo data no longer counts toward stats.

### Performance
- Faster board API queries, card rendering, and dragging.
- Table loading performance.
- Memory retention fixes.

### Fixed
- Security: SSRF and authorisation fixes.
- Budget limits, admin theme, and offline cache are fixed.
- Separators that aren't needed are hidden while searching or filtering.
- Up Next has an empty state and a loading state.
- New cards in Global Work get their assignee filled in.
- The notification drawer returns focus when it closes.
- The MCP registry description is shorter.
