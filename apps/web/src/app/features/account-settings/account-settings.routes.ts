import { inject } from "@angular/core";
import { Router, type CanActivateFn, type Routes } from "@angular/router";
import { AuthService } from "../../core/auth/auth.service";
import { unsavedWorkCanDeactivateGuard } from "../../core/browser/unsaved-work.service";

// Reject forbidden organisation/billing tabs before the lazy component mounts so non-admins never
// trigger 403 requests (e.g. /storage/overview) or emit pricing_viewed_in_app analytics events.
const orgAdminTabGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.isOrgAdmin() ? true : inject(Router).createUrlTree(["/settings", "profile"]);
};

const hostedOrgAdminTabGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.isOrgAdmin() && auth.user()?.deploymentMode === "hosted"
    ? true
    : inject(Router).createUrlTree(["/settings", "profile"]);
};

/**
 * Per-tab lazy child routes for `/settings/*`. Each tab is split into its own chunk so visiting
 * Profile does not load Notifications, Users, Billing, SMTP/GitHub, or Storage cleanup code.
 */
export const ACCOUNT_SETTINGS_CHILD_ROUTES: Routes = [
  { path: "", pathMatch: "full", redirectTo: "profile" },
  {
    path: "profile",
    canDeactivate: [unsavedWorkCanDeactivateGuard],
    loadComponent: () => import("./profile/profile.page").then((m) => m.AccountSettingsProfilePage),
  },
  {
    path: "account-security",
    loadComponent: () => import("./account-security/account-security.page").then((m) => m.AccountSettingsAccountSecurityPage),
  },
  {
    path: "preferences",
    loadComponent: () => import("./preferences/preferences.page").then((m) => m.AccountSettingsPreferencesPage),
  },
  {
    path: "notifications",
    canDeactivate: [unsavedWorkCanDeactivateGuard],
    loadComponent: () => import("./notifications/notifications.page").then((m) => m.AccountSettingsNotificationsPage),
  },
  {
    path: "api-keys",
    loadComponent: () => import("./api-keys/api-keys.page").then((m) => m.AccountSettingsApiKeysPage),
  },
  {
    path: "users",
    canActivate: [orgAdminTabGuard],
    loadComponent: () => import("./users/users.page").then((m) => m.AccountSettingsUsersPage),
  },
  {
    path: "org",
    canActivate: [orgAdminTabGuard],
    loadComponent: () => import("./org/org.page").then((m) => m.AccountSettingsOrgPage),
  },
  {
    path: "security",
    canActivate: [orgAdminTabGuard],
    loadComponent: () => import("./security/security.page").then((m) => m.AccountSettingsSecurityPage),
  },
  {
    path: "board-templates",
    canActivate: [orgAdminTabGuard],
    loadComponent: () => import("./board-templates/board-templates.page").then((m) => m.AccountSettingsBoardTemplatesPage),
  },
  {
    path: "integrations",
    canActivate: [orgAdminTabGuard],
    loadComponent: () => import("./integrations/integrations.page").then((m) => m.AccountSettingsIntegrationsPage),
  },
  {
    path: "storage",
    canActivate: [orgAdminTabGuard],
    loadComponent: () => import("./storage/storage.page").then((m) => m.AccountSettingsStoragePage),
  },
  { path: "account", pathMatch: "full", redirectTo: "account-plan" },
  {
    path: "account-plan",
    canActivate: [hostedOrgAdminTabGuard],
    loadComponent: () => import("./account-plan/account-plan.page").then((m) => m.AccountSettingsPlanPage),
  },
];
