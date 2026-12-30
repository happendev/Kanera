# E2E coverage map

Use this index to find a spec. Keep each entry to one short summary; detailed scenarios and
failure modes belong in test names and nearby comments. Update the relevant row only when coverage
changes. Do not add run history or pass/fail results.

See [README.md](README.md) for fixtures, execution, artifacts, and the limits of browser, touch,
offline/PWA, billing, and screenshot coverage. API-only assertions remain service-level coverage;
concurrent request bursts do not replace deterministic database race tests.

| Spec | Coverage |
|---|---|
| [agent-files](agent-files.spec.ts) | Agent scratchpad capture and uploaded files reaching an open browser through realtime. |
| [agent-runs](agent-runs.spec.ts) | An open card following a run's steps, retries, notes, question, reply and outcome live, its timeline, and runs without steps staying folded. |
| [angular-editor-races](angular-editor-races.spec.ts) | Pending or rejected saves preserving newer drafts, selections, uploads, note locks, and editor usability across navigation and backgrounding. |
| [angular-session-races](angular-session-races.spec.ts) | Logout isolating queues, late identity responses, offline identity, and appearance subscriptions between accounts. |
| [angular-settings-races](angular-settings-races.spec.ts) | Ordered automation saves, scratchpad reconnect convergence, caret preservation, and keyboard submission. |
| [angular-state-races](angular-state-races.spec.ts) | Stale navigation responses, foreground/realtime reconciliation, Home loading, retained pagination, composed selections, and newer remote field values. |
| [assignment-parity](assignment-parity.spec.ts) | Single and bulk labels/assignees preserving automation results, event order, idempotency, and live board/inbox delivery. |
| [attachment-reactions](attachment-reactions.spec.ts) | Attachment reactions, quoting, uploader notifications, removal, and persistence reaching other viewers live. |
| [attachments](attachments.spec.ts) | Note video preview and delete/undo, card preview and download behavior across four surfaces, decoded media and original file bytes, cover deletion/undo, and live activity. Storage filtering, selection/deletion, live attachment removal for another viewer, and phone layout. |
| [auth](auth.spec.ts) | Password login, invalid credentials, refresh-cookie proxying, reload persistence, private storage cleanup on explicit/rejected/cross-tab logout, silent cleanup failure recovery without blocking sign-in, incoming PWA shares, and durable logout when server revocation fails. New/existing invitees enrolling before session access, signed-in invitation handling, and navigation after enrollment. |
| [billing-realtime](billing-realtime.spec.ts) | Committed plan conversions updating live navigation through separate processes; rolled-back conversions emitting nothing. |
| [board](board.spec.ts) | Board and list changes, live sidebar updates, starred boards and workspace board order. |
| [board-invites](board-invites.spec.ts) | A board-only owner creating an invite link from the board members menu (phone and desktop), the newcomer signing up onto the board, and the open roster updating live. A standalone-board owner with no workspace creating an invite that grants the board, the newcomer signing up onto it, and the owner's open roster updating live. |
| [board-navigation](board-navigation.spec.ts) | Overview filters, keyboard shortcut help, phone notification access, and browser back closing the notifications and Up next drawers. |
| [card-dependencies](card-dependencies.spec.ts) | Dependency editing, blocked completion, cross-board fanout, archive/restore, notifications, ready automations, and relationship search. |
| [card-detail-performance](card-detail-performance.spec.ts) | Large-card request/cache budgets, checklist drag indices, collapse/expand state and responsiveness, 304 revisions, and first-open outbox reconciliation. |
| [card-follow](card-follow.spec.ts) | Reminder creation, scheduling, firing, clearing, watching, filters, and live drawer, tile, Home, and inbox updates. |
| [card-lifecycle](card-lifecycle.spec.ts) | Whole-list archive history, live undo of a whole-list archive or move, and settlement of bulk move and archive toasts. |
| [card-links](card-links.spec.ts) | Canonical clipboard links, two-way links and renames, SPA navigation, editor preservation, unlinking, and coalesced refreshes. |
| [card-move](card-move.spec.ts) | List/board moves converging across Kanban and table with correct transfer activity; rapid single/bulk list reversals remove live and persisted activity/inbox entries while forward moves stay separate. |
| [checklists](checklists.spec.ts) | Activity coalescing, conversion to cards, drag and keyboard reordering, and live sub-item updates. |
| [cli-oauth](cli-oauth.spec.ts) | Device consent, denial, token storage/rotation/revocation, read-only enforcement, catalogue reuse, logout, and live CLI/stdio writes. |
| [board-mirrors](board-mirrors.spec.ts) | Client comments/files syncing live while internal fields and discussion remain private and later updates remain ordered. Mirror creation/title/comment fanout, no historical backfill, pause enforcement, cursor-reset reconciliation, and persistence. |
| [comment-reply](comment-reply.spec.ts) | Caret and typed replies staying outside quotes in fresh, open, and existing-draft composers; long reply quotes collapsing until opened. |
| [correctness-scan](correctness-scan.spec.ts) | Concurrent refresh/checklist writes, transfer access cleanup, post-automation responses and comment context, and deleted-list fanout. |
| [dependency-automations](dependency-automations.spec.ts) | Cross-board MCP dependency triggers, retry suppression, reopen/restore/unlink transitions, and worker-chained mirror handoffs. |
| [dependency-map](dependency-map.spec.ts) | Cross-board graph and due-slot updates, rich-card remounts, dependency editing/undo, readiness, critical paths, date-axis layout, filters, and touch/phone geometry. |
| [drag-and-drop](drag-and-drop.spec.ts) | Pointer-driven lane scrolling and precise same-list/cross-list ordering reaching another viewer and surviving reload. Card/separator insertion anchors, precise live ordering, reload persistence, and tied positions across boards in My Cards. |
| [editor-content](editor-content.spec.ts) | Formatting shortcuts, inline image ordering, Mermaid rendering, code highlighting and copy, and sanitization of stored content. |
| [editor-recovery-audit](editor-recovery-audit.spec.ts) | Notes, descriptions, and new/edited comments retaining drafts across late saves, close/reopen, reconnect, failed reads, and rejected writes. Recovered drafts retaining their baseline and newer text across remote edits, delayed responses, locks, and navigation. |
| [editor-draft-ownership](editor-draft-ownership.spec.ts) | Draft ownership across tabs, delayed checklist saves, scratchpad foreground reads, reconnects and late acknowledgements. |
| [email-unsubscribe](email-unsubscribe.spec.ts) | Signed unsubscribe links, scanner-safe confirmation, one-click form posts, forged tokens, and independent notification preferences. |
| [guest-access](guest-access.spec.ts) | Cross-organisation board isolation, live revocation, and denied cached routes/sidebar entries. |
| [i18n](i18n.spec.ts) | Persisted account/chat languages, translated dates/errors/import warnings, request language headers, and localized PWA metadata. |
| [import-sources](import-sources.spec.ts) | Trello, GitHub TSV, Kanera and Excel wizard imports. The [CSV mapping suite](../apps/api/src/modules/imports/csv/derive.test.ts) checks additional export formats. |
| [in-progress-lists](in-progress-lists.spec.ts) | List flagging and moves updating clocks live; organisation/board switches stopping, preserving, and restoring tracking across views. |
| [live-card-edits](live-card-edits.spec.ts) | Another member’s edits converging across mounted detail, Kanban, table, Work done, My Cards, and Team Cards. |
| [mcp-events](mcp-events.spec.ts) | Event discovery/schema/filter validation, callback security, live tool writes, and revoked-credential rejection. |
| [mcp-protocol](mcp-protocol.spec.ts) | HTTP/stdio protocol eras, usable Draft 7 schemas, catalog-wide safety labels, replay guidance and OAuth scopes, live writes, resources/prompts, cancellation recovery, and distinct error shapes. Nested checklist plans and updates through MCP/CLI: realtime ordering, idempotency, atomic rejection, ambiguous targets, and audit activity. |
| [mentions](mentions.spec.ts) | Mention selection, live notifications, persisted read state, deep links, and coalesced badge updates across sessions. |
| [sso](sso.spec.ts) | Corporate OIDC setup, DNS/domain checks, Basic and POST client authentication, UserInfo subject binding, mailbox proof and reassigned addresses. Covers required SSO at signup and email change, invite roles under auto-join, MFA across organisations and guest boards, and invalidation of sessions and handoffs when an issuer is replaced or removed. |
| [notification-group-read](notification-group-read.spec.ts) | Marking day and board groups read while keeping other groups unread and updating open tabs. |
| [offline-surfaces](offline-surfaces.spec.ts) | Read-only offline reloads and reconnect recovery for Up next, Team overview and workspace notes. |
| [offline-views](offline-views.spec.ts) | Offline Timeline, Dependencies, Work done, and reports retaining data, disabling writes, isolating history queries, and recovering on reconnect. |
| [custom-templates](custom-templates.spec.ts) | Saving a workspace as a template, matching standalone boards and workspaces made from it (including a working copied rule), managing templates, and admin-only saving. |
| [onboarding](onboarding.spec.ts) | Workspace and standalone signup, shared configuration, template flags/colours, and correct onboarding completion state. Onboarding checklist guidance, automatic completion, hiding, account-menu access, and removal. |
| [performance-backend](performance-backend.spec.ts) | Permission-safe linked-item batching/revocation and child-activity timestamps. |
| [performance-frontend](performance-frontend.spec.ts) | Complete description diffs, coalesced bounded deep-table refreshes retaining exact IDs, and offline note persistence without unrelated rewrites. |
| [planning-features](planning-features.spec.ts) | Organisation/workspace feature switches changing live views, deep links, API access, and retained planning data. Workspace/standalone Notes switches updating navigation, API access, search, and linked items live while retaining stored notes. |
| [public-api](public-api.spec.ts) | Live public API writes and signed webhooks, invalid socket payloads, rejected-write isolation, and rich card creation through SDK, MCP and CLI. |
| [realtime-compression](realtime-compression.spec.ts) | Configured websocket negotiation and ordered, intact small/large updates through the real outbox/Valkey path. |
| [reconciliation](reconciliation.spec.ts) | Card move races and recovery of board, Global Work and agent updates after socket outages. |
| [recurring-cards](recurring-cards.spec.ts) | Completing a repeating card creating the next one live on a second client with new dates and unticked checklists; a weekly rule set through MCP creating its card on the date, then being cleared. |
| [scratchpad-capture](scratchpad-capture.spec.ts) | Empty-state typing without lost keystrokes, first-line page names, page search by text, ⌘K capture to the Inbox arriving live, the drawer opening beside the sidebar and closing with Escape, a click outside or back, and a scratchpad line opening the new-card form on and off a board. |
| [settings-sections](settings-sections.spec.ts) | Section lists under the selected tab in workspace, standalone board and account settings: matching the page's headings, jumping by mouse and keyboard, late sections, and the phone menu. |
| [shared-fields](shared-fields.spec.ts) | Shared field renames, transfer/filter persistence, no-op saves, and fractional values surviving creation/reload. |
| [team-overview](team-overview.spec.ts) | Correct activity/assignment attribution, counts, drill-downs, guest visibility, focused-person queues, dragging assigned/in-progress overview cards into personal and teammate queues, ranking, and live cross-session updates. |
| [time-tracking](time-tracking.spec.ts) | Working-hour totals, closing-time pauses, banked stints, short-total suppression, progress alerts and filtering. |
| [timeline](timeline.spec.ts) | Date/dependency editing, cross-board updates, filters, conflicts/critical paths, endless panning that keeps bars in place, the hover day column, observer/touch access, and bounded rendering for large boards with focused rows pinned across scrolling. |
| [timeline-notifications](timeline-notifications.spec.ts) | Progress-limit settings syncing live and worker-generated scheduling conflicts notifying the right person once. |
| [up-next](up-next.spec.ts) | A queue changed by someone else flagging its owner's Up next button and phone menu live, ignoring the owner's own changes, and clearing for good once opened; auto-queue on by default, placing newly dated cards live in due-date order without passing in-progress or due work, and stopping once turned off in workspace settings. |
| [user-profile](user-profile.spec.ts) | Popover lifecycle/focus, exact work counts and completion grid, assignee actions, person deep links, and guest privacy/revocation. |

## Retained isolated coverage

These suites cover cases browser scheduling or the E2E environment cannot reliably exercise.
Check their failure-mode comments before removing or replacing tests.

| Area | Suite and boundary |
|---|---|
| API-only history and runs | [History pagination](../apps/api/src/modules/work/routes.itest.ts) checks request-generated events, cursors, move paths and summaries. [Agent runs](../apps/api/src/modules/agent-runs/routes.itest.ts) checks concurrent finish/heartbeat requests and deterministic rejection after completion; concurrency is smoke coverage, not a forced interleaving. |
| Card detail | [Persistence](../apps/web/src/app/features/board/card-detail-persistence.service.spec.ts), [detail](../apps/web/src/app/features/board/card-detail.component.spec.ts), and [board state](../apps/web/src/app/features/board/board-state.spec.ts): lifecycle, cancellation, revision and ordering races. [API](../apps/api/src/modules/cards/routes.itest.ts): database isolation, cascades and rollback. |
| Dependencies | [Relations](../apps/api/src/modules/cards/relations.itest.ts): concurrent blocker transitions, exactly-once actions, access and notification rules. [Graph](../apps/api/src/modules/cards/dependency-graph.itest.ts): visibility boundaries. |
| Working time | [In-progress integration](../apps/api/src/modules/lists/in-progress.itest.ts): aged/disabled intervals, write-path parity, flag-change races, imports, and once-per-stint triggers. |
| Layout and input | Web specs beside the dependency map, timeline, editor, keyboard, and time-zone helpers cover deterministic geometry, date arithmetic and modifier edge cases. |
| Notifications | API schedule-notification, daily-digest, assignee-email and attachment-reaction suites cover recurrence, recipients, privacy, email and delivery idempotency. |
| MCP callbacks | [Event integration](../apps/api/src/modules/integrations/mcp-events.itest.ts): signed delivery, filtering, identity, replay deduplication and privacy; E2E callback protections reject local receivers. |
| Lifecycle email | [Lifecycle integration](../apps/api/src/lib/lifecycle-emails.itest.ts): hosted eligibility, timing and deduplication requiring backdated history. |
| Billing | [Reliability](../apps/api/src/modules/billing/reliability.itest.ts): Stripe response ordering, duplicate Checkout and transaction failures. |
| Storage | [Storage integration](../apps/api/src/modules/clients/storage.itest.ts): usage, privacy/access, description cleanup and warning-email rearming. |
| Workspace deletion | [Deletion integration](../apps/api/src/lib/workspace-delete.itest.ts): forced outbox deadlock recovery, atomic notification deletion, bounded retries, and unrelated-error propagation. |
| Toasts | [Toast stack](../apps/web/src/app/shared/toast-stack.component.spec.ts) covers undo, expiry, dismissal and pagehide. |

## Additional checks

- [Hosted analytics](analytics/attribution.browser.ts), via `pnpm test:analytics`: consent, visitor identity and first-touch signup attribution in a separate production-configured build.
- [Production bundles](../benchmarks/web/bundle-loading.config.cjs), via `pnpm test:web:bundles`: cache headers, deferred views/icons, service-worker registration and cold offline reload against the seeded local API and Nginx.

## Browserless integration checks

Run these with `pnpm test:api:integration`.

- [Input validation](../apps/api/src/input-validation.itest.ts) covers app and public API errors, storage cleanup, cursor precision, search, imports and invalid writes.
- [Import validation](../apps/api/src/import-input-validation.itest.ts) checks rejected archives and legacy plans as well as valid round trips.
- [Push validation](../apps/api/src/outbound-input-validation.itest.ts) covers destination safety, ownership and rotation.
- [Service shutdown](../apps/api/src/shutdown.itest.ts) exercises SIGTERM, Valkey loss, presence cleanup and idle PostgreSQL recovery.
- [Media and exports](../apps/api/src/security-media-export.itest.ts) checks guest visibility, renewal after revocation, private attachments and expired URL imports.
