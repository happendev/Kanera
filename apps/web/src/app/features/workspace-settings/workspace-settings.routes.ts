import type { Route, Routes } from "@angular/router";
import { unsavedWorkCanDeactivateGuard } from "../../core/browser/unsaved-work.service";
import { importNavigationCanActivateGuard } from "../import/import-navigation-guard.service";
import { standaloneExcludedTabs, workspaceSettingsTabs, type WorkspaceSettingsTab } from "./workspace-settings.types";

type TabLoader = NonNullable<Route["loadComponent"]>;

// Exhaustively typed against WorkspaceSettingsTab so a renamed or mistyped tab fails at compile time.
const TAB_LOADERS: Record<WorkspaceSettingsTab, TabLoader> = {
  general: () => import("./general/general.page").then((m) => m.WorkspaceSettingsGeneralPage),
  boards: () => import("./boards/boards.page").then((m) => m.WorkspaceSettingsBoardsPage),
  lists: () => import("./lists/lists.page").then((m) => m.WorkspaceSettingsListsPage),
  fields: () => import("./fields/fields.page").then((m) => m.WorkspaceSettingsFieldsPage),
  templates: () => import("./templates/templates.page").then((m) => m.WorkspaceSettingsTemplatesPage),
  automations: () => import("./automations/automations.page").then((m) => m.WorkspaceSettingsAutomationsPage),
  labels: () => import("./labels/labels.page").then((m) => m.WorkspaceSettingsLabelsPage),
  members: () => import("./members/members.page").then((m) => m.WorkspaceSettingsMembersPage),
  guests: () => import("./guests/guests.page").then((m) => m.WorkspaceSettingsGuestsPage),
  integrations: () => import("./integrations/integrations.page").then((m) => m.WorkspaceSettingsIntegrationsPage),
  api: () => import("./api/api.page").then((m) => m.WorkspaceSettingsApiPage),
  import: () => import("./import/import.page").then((m) => m.WorkspaceSettingsImportPage),
};

function tabRoute(tab: WorkspaceSettingsTab): Route {
  return {
    path: tab,
    ...(tab !== "import" ? { canActivate: [importNavigationCanActivateGuard] } : {}),
    ...(tab === "integrations" ? { canDeactivate: [unsavedWorkCanDeactivateGuard] } : {}),
    loadComponent: TAB_LOADERS[tab],
  };
}

/** Per-tab lazy child routes for `/w/:workspaceId/settings/*`. */
export const WORKSPACE_SETTINGS_CHILD_ROUTES: Routes = [
  { path: "", pathMatch: "full", redirectTo: "general" },
  ...workspaceSettingsTabs.map(tabRoute),
];

/** Per-tab lazy child routes for `/b/:boardId/settings/*` (standalone boards exclude Boards and Members). */
export const STANDALONE_BOARD_SETTINGS_CHILD_ROUTES: Routes = [
  { path: "", pathMatch: "full", redirectTo: "general" },
  ...[...standaloneExcludedTabs].map((path): Route => ({ path, pathMatch: "full", redirectTo: "general" })),
  ...workspaceSettingsTabs.filter((tab) => !standaloneExcludedTabs.has(tab)).map(tabRoute),
];
