export const APP_DOM_EVENTS = {
  CARD_ACTIONS_MENU_OPEN: "kanera:card-actions-menu-open",
  CARD_DRAG_LEAVE_LIST: "kanera:card-drag-leave-list",
  CARD_DRAG_OVER_LIST: "kanera:card-drag-over-list",
  CARD_DRAG_STATE: "kanera:card-drag-state",
  CARD_DROP_TARGET: "kanera:card-drop-target",
  CARD_DROP_SOURCE_COMMITTED: "kanera:card-drop-source-committed",
  PUSH_SUBSCRIPTION_CHANGED: "kanera:pushsubscriptionchange",
} as const;

export const STORAGE_KEYS = {
  BOARD_GROUPS_COLLAPSED: "kanera_board_groups_collapsed",
  ACTIVE_CARD_VIEWS: "kanera:active-card-views",
  CARD_COMPOSER_DRAFTS: "kanera:card-composer-drafts",
  CARD_DETAIL_MODE: "kanera:card-detail-mode",
  CARD_LABELS_COMPRESSED: "kanera:card-labels-compressed",
  COLLAPSED_CHECKLISTS: "kanera:collapsed-checklists",
  EDITOR_DRAFTS: "kanera:editor-drafts",
  // "expanded" or "collapsed" once the viewer has chosen; absent, home picks by progress. Per device,
  // like the other chrome preferences: a phone and a desktop want different amounts of home.
  GETTING_STARTED_LAYOUT: "kanera:getting-started-layout",
  HIDE_COMPLETED_CHECKLIST_ITEMS: "kanera:hide-completed-checklist-items",
  // One explainer shown on in-progress list columns until dismissed; device-level like the chrome
  // preferences around it, since it teaches a concept rather than recording a choice.
  IN_PROGRESS_HINT_DISMISSED: "kanera:in-progress-hint-dismissed",
  OFFLINE_IDENTITY: "kanera:offline-identity",
  LOGOUT_SYNC: "kanera-auth-logout",
  NOTES_SELECTION_PREFIX: "kanera.notes.selection",
  NOTES_TAB_PREFIX: "kanera.notes.tab",
  NOTIFICATION_BOARD_FILTER: "kanera:notif-board-filter",
  ONBOARDING_SKIPPED_PREFIX: "kanera.onboarding.skipped",
  NOTIFICATION_GROUP_BY: "kanera:notif-group-by",
  NOTIFICATION_SOUND: "kanera:notification-sound",
  AGENT_NOTIFICATION_SOUND: "kanera:agent-notification-sound",
  MENTION_SOUND_ENABLED: "kanera:mention-sound-enabled",
  NOTIFICATION_USER_FILTER: "kanera:notif-user-filter",
  PUSH_OPT_IN_PENDING: "kanera:push-opt-in-pending",
  RECENT_BOARDS: "kanera:recent-boards",
  // Panel open state and width are device-level (a wide monitor and a laptop want different widths),
  // so they are deliberately NOT per-user. The active tab is per-user and organisation — see
  // scratchpadActiveNoteKey.
  SCRATCHPAD_OPEN: "kanera:scratchpad-open",
  SCRATCHPAD_WIDTH: "kanera:scratchpad-width",
  // Sheet height is the phone-shaped counterpart to width: the same device-level geometry, for the
  // form the panel takes below the dock breakpoint.
  SCRATCHPAD_SHEET_HEIGHT: "kanera:scratchpad-sheet-height",
  SCRATCHPAD_ACTIVE_PREFIX: "kanera.scratchpad.active",
  SHARE_TARGET_DESTINATION: "kanera:share-target-destination",
  SIDEBAR_COLLAPSED: "kanera_sidebar_collapsed",
  WORKSPACES_COLLAPSED: "kanera_workspaces_collapsed",
  // Board sections folded in Up next's Not queued list; per device, like the sidebar's groups.
  UP_NEXT_COLLAPSED_BOARDS: "kanera:up-next-collapsed-boards",
  THEME: "kanera-theme",
  // Accent (primary colour) choice, stored per device alongside THEME. Read by the index.html
  // pre-paint script as well as ThemeService, so the literal is duplicated there intentionally.
  ACCENT: "kanera-accent",
  // Interface density (comfortable / compact), per device like the scratchpad geometry: it answers
  // "how big is this screen", not "who is signed in". Read by the index.html pre-paint script too.
  DENSITY: "kanera-density",
  // Which account the two keys above were last painted for. Without it, signing in as someone who
  // has never chosen an appearance leaves the previous user's theme on screen.
  APPEARANCE_OWNER: "kanera-appearance-owner",
  // Interface language last shown on this device. The account's choice is the source of truth; this
  // copy only lets the next load pick the right translations before /me answers (and before sign-in).
  LOCALE: "kanera-locale",
  VIEW_PREFIX: "kanera.view",
} as const;

export type StorageKey =
  | (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS]
  | `kanera.notes.selection:${string}:${string}:${"personal" | "team"}`
  | `kanera.notes.tab:${string}:${string}`
  | `kanera.onboarding.skipped:${string}:${string}`
  | `kanera.scratchpad.active:${string}:${string}`
  | `kanera.view.${"aggregates" | "aggregateSplit" | "background" | "calendarSlim" | "collapsedSections" | "columnOrder" | "columnWidths" | "columns" | "compactCards" | "completed" | "definition" | "filters" | "groupBy" | "dependencyMap" | "timeline" | "hideGuests" | "mode" | "sort" | "upNextSeen"}:${string}`;

export function organisationStorageKey(key: StorageKey, clientId: string | null | undefined): string {
  return `${key}:${clientId ?? "anonymous"}`;
}

/**
 * Remembers that a first-run admin chose "Skip for now" on onboarding. Keyed by user and
 * organisation for the same reasons as scratchpadActiveNoteKey: a shared machine and an organisation
 * switch must each see their own decision.
 */
export function onboardingSkippedKey(userId: string, clientId: string): StorageKey {
  return `${STORAGE_KEYS.ONBOARDING_SKIPPED_PREFIX}:${userId}:${clientId}`;
}

export function notesTabKey(scopeId: string, workspaceId: string): StorageKey {
  return `${STORAGE_KEYS.NOTES_TAB_PREFIX}:${scopeId}:${workspaceId}`;
}

export function notesSelectionKey(
  scopeId: string,
  workspaceId: string,
  section: "personal" | "team",
): StorageKey {
  return `${STORAGE_KEYS.NOTES_SELECTION_PREFIX}:${scopeId}:${workspaceId}:${section}`;
}

/**
 * The remembered scratchpad tab, keyed by user and organisation.
 *
 * Both parts matter: a shared machine must not reuse another user's page id, and one user switching
 * organisations must not leave the new organisation's panel pointing at the old organisation's page.
 */
export function scratchpadActiveNoteKey(userId: string, clientId: string): StorageKey {
  return `${STORAGE_KEYS.SCRATCHPAD_ACTIVE_PREFIX}:${userId}:${clientId}`;
}

export function viewPreferenceKey(
  preference: "aggregates" | "aggregateSplit" | "background" | "calendarSlim" | "collapsedSections" | "columnOrder" | "columnWidths" | "columns" | "compactCards" | "completed" | "definition" | "filters" | "groupBy" | "dependencyMap" | "timeline" | "hideGuests" | "mode" | "sort" | "upNextSeen",
  scope: string,
): StorageKey {
  return `${STORAGE_KEYS.VIEW_PREFIX}.${preference}:${scope}`;
}
