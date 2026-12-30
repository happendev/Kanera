import { Injectable, signal, computed, inject } from "@angular/core";
import type { Entitlements } from "@kanera/shared/dto";
import type { Accent, Theme } from "@kanera/shared/appearance";
import type { Locale } from "@kanera/shared/locales";
import { environment } from "../../../environments/environment";
import { STORAGE_KEYS } from "../browser/browser-contracts";
import { viewerTimeZone } from "../../shared/day-key.util";
import { appLocale, applyLocale } from "../i18n/locale";
import { SessionCleanupService } from "./session-cleanup.service";
import { SESSION_CLEANUP_KEY } from "../browser/session-storage";

export type OrgRole = "owner" | "admin" | "member";
export type KaneraEnvironment = "development" | "test" | "staging" | "production";

export interface AuthUser {
  id: string;
  clientId: string;
  activeClientId?: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  orgName: string;
  logoUrl: string | null;
  deploymentMode: "self_hosted" | "hosted";
  kaneraEnvironment?: KaneraEnvironment;
  hasWorkspace: boolean;
  inProgressEnabled?: boolean;
  role: OrgRole;
  organisations?: AuthOrganisation[];
  canCreateOrganisation?: boolean;
  timezone: string;
  showCardKeys?: boolean;
  showScratchpad?: boolean;
  // Account-scoped appearance. Null/undefined means never chosen here, in which case the device
  // cache or the OS preference stands — see ThemeService.hydrate().
  theme?: Theme | null;
  accent?: Accent | null;
  // Account-scoped interface language. Null on legacy accounts that never chose; see syncLocale().
  locale?: Locale | null;
  // True until the account dismisses the first-login welcome scene (see WelcomeSceneComponent).
  welcomePending?: boolean;
  storageUsage?: {
    usedBytes: number;
    quotaBytes: number | null;
    remainingBytes: number | null;
    limited: boolean;
    maxFileBytes: number;
  };
  entitlements?: Entitlements;
  analyticsExcluded?: boolean;
}

export interface AuthOrganisation {
  clientId: string;
  name: string;
  logoUrl: string | null;
  role: OrgRole;
  plan: "free" | "paid";
  billingStatus: "none" | "trialing" | "active" | "past_due" | "canceled";
  hasWorkspace: boolean;
  isHome: boolean;
  unreadCount: number;
}

/**
 * Enter through the shell route so workspaceGuard can distinguish a truly empty organisation from
 * one whose useful content is standalone or guest boards. `hasWorkspace` deliberately counts only
 * standard workspaces, so using it alone here would send standalone-only organisations to setup.
 */
export function authenticatedLandingPath(_user: Pick<AuthUser, "hasWorkspace" | "role"> | null | undefined): "/" {
  return "/";
}

interface RefreshResult {
  token: string | null;
  retryable: boolean;
}

const OFFLINE_IDENTITY_KEY = STORAGE_KEYS.OFFLINE_IDENTITY;
const OFFLINE_IDENTITY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const HYDRATION_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000] as const;

// Access tokens live five minutes (JWT_ACCESS_TTL). Renewing just before expiry spares the requests a
// long-lived tab fires on its own (socket events, focus refetches, a tab resumed from suspension, where
// timers never ran) a wasted 401 round-trip. The margin covers request latency and network delay.
const ACCESS_TOKEN_RENEW_MARGIN_MS = 30_000;

/**
 * Local wall-clock time at which an access token received at `receivedAt` lapses, or null when it
 * carries no usable lifetime. The lifetime comes from the token's own iat/exp and is anchored to local
 * receipt time rather than compared with exp directly: a device clock running minutes fast would
 * otherwise renew before every request, and one running slow would never renew early.
 */
function accessTokenLocalExpiry(token: string, receivedAt: number): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as { iat?: unknown; exp?: unknown };
    if (typeof claims.iat !== "number" || typeof claims.exp !== "number" || claims.exp <= claims.iat) return null;
    return receivedAt + (claims.exp - claims.iat) * 1_000;
  } catch {
    return null;
  }
}

@Injectable({ providedIn: "root" })
export class AuthService {
  private readonly cleanup = inject(SessionCleanupService);
  private readonly _user = signal<AuthUser | null>(null);
  private accessToken: string | null = null;
  private accessTokenExpiresAt: number | null = null;
  private refreshInFlight: Promise<RefreshResult> | null = null;
  private hydrateInFlight: Promise<void> | null = null;
  private refreshDisabled = false;
  // Every installed/cleared session invalidates work started with the previous credentials.
  // A boolean logout guard alone fails when another account signs in before an old response lands.
  private sessionRevision = 0;
  // Explicit sign-in/logout/support transitions replace an identity; routine token renewal does
  // not. Organisation switches may overlap renewal, but must never finish in a replacement login.
  private sessionGeneration = 0;
  private organisationSwitchRevision = 0;
  private readonly _organisationSwitchPending = signal(false);
  private readonly _supportSession = signal<{ sessionId: string; orgName: string } | null>(null);

  readonly offlineSession = signal(false);

  readonly user = this._user.asReadonly();
  // Remains true after a successful switch until the hard navigation replaces this app instance.
  // ApiClient uses it to ignore WRONG_ORG responses from the screen that is being torn down.
  readonly organisationSwitchPending = this._organisationSwitchPending.asReadonly();
  // True while the browser is running a superadmin support session (acting as another org). Drives
  // the persistent warning banner. Refresh stays disabled for the whole session (see below).
  readonly supportSession = this._supportSession.asReadonly();
  readonly isSupportSession = computed(() => this._supportSession() !== null);
  readonly isAuthenticated = computed(() => this._user() !== null);
  readonly isOrgAdmin = computed(() => {
    const u = this._user();
    return u !== null && (u.role === "owner" || u.role === "admin");
  });
  readonly isOrgOwner = computed(() => this._user()?.role === "owner");

  // Plan entitlements drive UI gating; the server still enforces every limit. Defaults are
  // permissive so self-hosted and any pre-entitlements session behave as unlimited.
  readonly entitlements = computed<Entitlements | null>(() => this._user()?.entitlements ?? null);
  readonly isPlanLimited = computed(() => this.entitlements()?.limited ?? false);
  readonly guestsAllowed = computed(() => this.entitlements()?.guestsAllowed ?? true);
  // Personal API keys and interactive agent connections are on every plan; only workspace keys and
  // unattended service agents are gated.
  readonly serviceAgentsAllowed = computed(() => this.entitlements()?.serviceAgentsAllowed ?? true);
  // Agent/API request limits per user on the active organisation's boards (they follow the
  // organisation that owns each board); null when the payload predates them.
  readonly apiRequestsPerSecond = computed(() => this.entitlements()?.apiRequestsPerSecond ?? null);
  readonly apiRequestsPerMinute = computed(() => this.entitlements()?.apiRequestsPerMinute ?? null);
  readonly webhooksAllowed = computed(() => this.entitlements()?.webhooksAllowed ?? true);
  readonly boardSyncAllowed = computed(() => this.entitlements()?.boardSyncAllowed ?? true);
  readonly customTemplatesAllowed = computed(() => this.entitlements()?.customTemplatesAllowed ?? true);
  readonly maxBoards = computed(() => this.entitlements()?.maxBoards ?? null);
  readonly maxOrgMembers = computed(() => this.entitlements()?.maxOrgMembers ?? null);
  readonly maxEnabledAutomations = computed(() => this.entitlements()?.maxEnabledAutomations ?? null);
  readonly maxAutomationExecutionsPerMonth = computed(() => this.entitlements()?.maxAutomationExecutionsPerMonth ?? null);

  /**
   * Kept behind an instance method so auth retry tests can supply a request boundary without
   * replacing the browser-wide fetch function used concurrently by other component specs.
   */
  protected request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    headers.set("Accept-Language", appLocale());
    return globalThis.fetch(input, { ...init, headers });
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  /**
   * The access token to send now, renewed first when it lapses within the margin. A failed renewal
   * still returns whatever token remains, so the request's own 401 handling decides what happens.
   * Support sessions have no refresh companion and always send their token as is.
   */
  async getFreshAccessToken(): Promise<string | null> {
    const token = this.accessToken;
    if (!token || this.refreshDisabled || this.accessTokenExpiresAt === null) return token;
    if (this.accessTokenExpiresAt - Date.now() > ACCESS_TOKEN_RENEW_MARGIN_MS) return token;
    return (await this.refresh()) ?? this.accessToken;
  }

  private setAccessToken(token: string | null): void {
    this.accessToken = token;
    this.accessTokenExpiresAt = token ? accessTokenLocalExpiry(token, Date.now()) : null;
  }

  getSessionGeneration(): number {
    return this.sessionGeneration;
  }

  broadcastLogout(): void {
    if (typeof window === "undefined") return;
    try { localStorage.setItem(STORAGE_KEYS.LOGOUT_SYNC, `${Date.now()}`); } catch { /* Local logout must still complete when storage is unavailable. */ }
  }

  setSession(accessToken: string, user: AuthUser): void {
    this.sessionGeneration += 1;
    this._organisationSwitchPending.set(false);
    this.installSession(accessToken, user);
  }

  private installSession(accessToken: string, user: AuthUser): void {
    try { localStorage.removeItem(SESSION_CLEANUP_KEY); } catch { /* Storage is optional. */ }
    this.invalidateSessionRequests();
    this.refreshDisabled = false;
    this.offlineSession.set(false);
    // Persist identity only: cookies and bearer tokens remain the server authentication boundary.
    try { localStorage.setItem(OFFLINE_IDENTITY_KEY, JSON.stringify({ user, cachedAt: Date.now() })); } catch { /* Storage is optional. */ }
    this.setAccessToken(accessToken);
    this._user.set(user);
    void this.syncTimezone(user);
    void this.syncLocale(user);
  }

  // Install a support-session token minted from the management portal
  // (POST /admin/orgs/:clientId/support-session). The token acts as the target org's owner and has NO
  // refresh companion, so refresh stays disabled for the whole session: a 401 (expiry) must NOT
  // auto-refresh, or it would silently swap the browser back to the operator's own org via their
  // kanera_rt cookie. When the token lapses the operator re-mints from the portal.
  enterSupportSession(accessToken: string, user: AuthUser, session: { sessionId: string; orgName: string }): void {
    this.sessionGeneration += 1;
    this._organisationSwitchPending.set(false);
    this.invalidateSessionRequests();
    this.forgetOfflineIdentity();
    // Suppress analytics before publishing the impersonated customer identity.
    this._supportSession.set(session);
    this.setAccessToken(accessToken);
    this._user.set(user);
    this.refreshDisabled = true;
  }

  // Leave a support session and restore the operator's own session. Best-effort stamps the audit
  // row closed with the support token, then clears in-memory state and RE-ENABLES refresh so the
  // authGuard can rehydrate the operator's own org from their still-valid kanera_rt cookie (the
  // support session never touched cookies).
  async exitSupportSession(): Promise<void> {
    this.sessionGeneration += 1;
    const revision = this.invalidateSessionRequests();
    const session = this._supportSession();
    const token = this.accessToken;
    if (session && token) {
      try {
        await this.request(`${environment.apiUrl}/auth/support-session/${session.sessionId}/end`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // The request revokes the token server-side. Local state is still cleared if it fails so the
        // operator cannot accidentally continue acting in the support session from this browser.
      }
    }
    if (revision !== this.sessionRevision) return;
    this._supportSession.set(null);
    this.setAccessToken(null);
    this._user.set(null);
    this.refreshDisabled = false;
  }

  updateUser(mutator: (user: AuthUser) => AuthUser): void {
    const current = this._user();
    if (current) this._user.set(mutator(current));
  }

  private forgetOfflineIdentity(): void {
    this.offlineSession.set(false);
    try { localStorage.removeItem(OFFLINE_IDENTITY_KEY); } catch { /* Storage is optional. */ }
  }

  private restoreOfflineIdentity(): boolean {
    if (this.refreshDisabled) return false;
    try {
      if (localStorage.getItem(SESSION_CLEANUP_KEY)) return false;
      const cached = JSON.parse(localStorage.getItem(OFFLINE_IDENTITY_KEY) ?? "null") as { user?: AuthUser; cachedAt?: number } | null;
      if (!cached?.user?.id || !cached.user.clientId || typeof cached.cachedAt !== "number"
        || cached.cachedAt > Date.now() || Date.now() - cached.cachedAt > OFFLINE_IDENTITY_MAX_AGE_MS) return false;
      this.setAccessToken(null);
      this.offlineSession.set(true);
      this._user.set(cached.user);
      return true;
    } catch { return false; }
  }

  clearSession(options: { disableRefresh?: boolean; broadcast?: boolean; preserveIncomingShare?: boolean; beforeSignIn?: Promise<unknown> } = {}): Promise<void> {
    this.sessionGeneration += 1;
    this.invalidateSessionRequests();
    this.forgetOfflineIdentity();
    if (options.disableRefresh) this.refreshDisabled = true;
    this.setAccessToken(null);
    this._user.set(null);
    this._organisationSwitchPending.set(false);
    this._supportSession.set(null);
    if (options.broadcast) this.broadcastLogout();
    return this.cleanup.clear({ preserveIncomingShare: options.preserveIncomingShare, beforeSignIn: options.beforeSignIn });
  }

  async refresh(): Promise<string | null> {
    return (await this.refreshOnce()).token;
  }

  private invalidateSessionRequests(): number {
    this.refreshInFlight = null;
    this.hydrateInFlight = null;
    return ++this.sessionRevision;
  }

  private async refreshOnce(): Promise<RefreshResult> {
    if (this.refreshDisabled) return { token: null, retryable: false };
    if (this.refreshInFlight) return this.refreshInFlight;
    const revision = this.sessionRevision;
    const pending = (async () => {
      try { await this.cleanup.ready(); } catch { return { token: null, retryable: false }; }
      // Local logout remains authoritative after a reload, including when offline logout could
      // not revoke the httpOnly cookie. Only an explicit successful sign-in removes this marker.
      try {
        if (localStorage.getItem(SESSION_CLEANUP_KEY)) return { token: null, retryable: false };
      } catch { /* Browser storage is optional for online authentication. */ }
      if (revision !== this.sessionRevision) return { token: null, retryable: false };
      if (this.refreshDisabled) return { token: null, retryable: false };
      try {
        const requestedClientId = this._user()?.activeClientId ?? this._user()?.clientId;
        let res = await this.request(`${environment.apiUrl}/auth/refresh`, {
          method: "POST",
          signal: AbortSignal.timeout(5_000),
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestedClientId ? { clientId: requestedClientId } : {}),
        });
        if (revision !== this.sessionRevision) return { token: null, retryable: false };
        // A forced eviction can mean this membership was removed. The rotated cookie is already
        // returned on the 403, so retry once without the stale tab preference and let the server
        // choose the next active organisation.
        if (res.status === 403 && requestedClientId) {
          res = await this.request(`${environment.apiUrl}/auth/refresh`, {
            method: "POST",
            signal: AbortSignal.timeout(5_000),
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
        }
        if (this.refreshDisabled || revision !== this.sessionRevision) return { token: null, retryable: false };
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            // A share launched while already signed out belongs to the incoming login flow.
            // Rejecting a previous identity must still erase that identity's abandoned shares.
            let preserveIncomingShare = false;
            try { preserveIncomingShare = !this._user() && !localStorage.getItem(OFFLINE_IDENTITY_KEY); } catch { /* Clear on uncertainty. */ }
            void this.clearSession({ disableRefresh: true, broadcast: true, preserveIncomingShare });
          }
          return { token: null, retryable: res.status === 502 || res.status === 503 || res.status === 504 };
        }
        const json = (await res.json()) as { accessToken: string; user: AuthUser };
        if (revision !== this.sessionRevision) return { token: null, retryable: false };
        this.installSession(json.accessToken, json.user);
        return { token: json.accessToken, retryable: false };
      } catch {
        return { token: null, retryable: revision === this.sessionRevision };
      }
    })().finally(() => {
      if (this.refreshInFlight === pending) this.refreshInFlight = null;
    });
    this.refreshInFlight = pending;
    return pending;
  }

  async switchOrg(clientId: string): Promise<AuthUser> {
    const operation = ++this.organisationSwitchRevision;
    const generation = this.sessionGeneration;
    this._organisationSwitchPending.set(true);
    const assertCurrentSwitch = () => {
      if (operation !== this.organisationSwitchRevision || generation !== this.sessionGeneration) {
        throw new Error("session changed");
      }
    };
    try {
      let token = this.accessToken ?? await this.refresh();
      assertCurrentSwitch();
      if (!token) throw new Error("not authenticated");

      const requestSwitch = (accessToken: string) => this.request(`${environment.apiUrl}/auth/switch-org`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ clientId }),
      });

      let res = await requestSwitch(token);
      assertCurrentSwitch();
      if (res.status === 401) {
        // Organisation switching uses the auth transport directly rather than ApiClient. Mirror its
        // single refresh-and-retry boundary so a five-minute access-token expiry cannot make the
        // selector appear to switch before silently restoring the organisation being left.
        token = await this.refresh();
        assertCurrentSwitch();
        if (!token) throw new Error("not authenticated");
        res = await requestSwitch(token);
        assertCurrentSwitch();
      }
      if (!res.ok) throw new Error(`organisation switch failed (${res.status})`);
      const session = (await res.json()) as { accessToken: string; user: AuthUser };
      assertCurrentSwitch();
      this.setSession(session.accessToken, session.user);
      this._organisationSwitchPending.set(true);
      return session.user;
    } catch (error) {
      // A rejected switch leaves the existing shell usable and allows another attempt.
      if (operation === this.organisationSwitchRevision) this._organisationSwitchPending.set(false);
      throw error;
    }
  }

  async hydrate(): Promise<void> {
    if (this._user()) return;
    if (this.hydrateInFlight) return this.hydrateInFlight;
    const revision = this.sessionRevision;
    const pending = (async () => {
      // A browser-declared outage can open cached routes immediately. A failed transport below
      // also supports outages where navigator.onLine still reports a working network interface.
      if (typeof navigator !== "undefined" && !navigator.onLine && this.restoreOfflineIdentity()) return;
      let result = await this.refreshOnce();
      if (result.token || revision !== this.sessionRevision) return;
      if (result.retryable && this.restoreOfflineIdentity()) return;
      // Dev rebuilds can reload the browser while the API watcher is briefly between processes.
      // Keep route guards pending through that transient gap, but never retry a rejected cookie.
      for (const delay of HYDRATION_RETRY_DELAYS_MS) {
        if (result.token || !result.retryable || this.refreshDisabled || revision !== this.sessionRevision) return;
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (revision !== this.sessionRevision) return;
        result = await this.refreshOnce();
      }
    })();
    this.hydrateInFlight = pending;
    try {
      await pending;
    } finally {
      if (this.hydrateInFlight === pending) this.hydrateInFlight = null;
    }
  }

  async reloadMe(options: { refreshToken?: boolean } = {}): Promise<boolean> {
    const load = async (token: string | null): Promise<Response> => {
      const headers = new Headers();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      return this.request(`${environment.apiUrl}/me`, { headers, credentials: "include" });
    };

    // Permission changes require a newly signed JWT; /me can return fresh profile data while an
    // existing token still carries stale organisation-role claims.
    let token = options.refreshToken ? await this.refresh() : this.accessToken ?? await this.refresh();
    if (!token) return false;
    let revision = this.sessionRevision;
    let res = await load(token);
    if (revision !== this.sessionRevision) return false;
    if (res.status === 401) {
      token = await this.refresh();
      if (!token) return false;
      revision = this.sessionRevision;
      res = await load(token);
      if (revision !== this.sessionRevision) return false;
    }
    if (res.status === 401) {
      await this.clearSession({ disableRefresh: true, broadcast: true });
      return false;
    }
    if (!res.ok) return false;

    const user = (await res.json()) as AuthUser;
    if (revision !== this.sessionRevision) return false;
    this.installSession(token, user);
    return true;
  }

  isLogoutSyncEvent(event: StorageEvent): boolean {
    return event.key === STORAGE_KEYS.LOGOUT_SYNC && event.newValue !== null;
  }

  /**
   * The account's language wins over this device's copy, so choosing a language on one device
   * carries to the next one at sign-in. An account that has never chosen records the language this
   * device resolved from the browser, because mail and push have no browser to ask.
   */
  private async syncLocale(user: AuthUser): Promise<void> {
    if (user.locale) {
      applyLocale(user.locale);
      return;
    }
    const locale = appLocale();
    const revision = this.sessionRevision;
    try {
      const res = await this.request(`${environment.apiUrl}/auth/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.accessToken}` },
        credentials: "include",
        body: JSON.stringify({ locale }),
      });
      if (res?.ok && revision === this.sessionRevision) this.updateUser((current) => ({ ...current, locale }));
    } catch {
      // Best-effort, like the timezone sync: the account simply stays unset until the next session.
    }
  }

  private async syncTimezone(user: AuthUser): Promise<void> {
    const timezone = viewerTimeZone();
    if (user.timezone === timezone) return;
    const revision = this.sessionRevision;
    try {
      const res = await this.request(`${environment.apiUrl}/auth/me`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.accessToken}`,
        },
        credentials: "include",
        body: JSON.stringify({ timezone }),
      });
      if (!res.ok) return;
      const updated = (await res.json()) as AuthUser;
      if (revision !== this.sessionRevision) return;
      // This response only acknowledges timezone; preserve profile/permission events received since
      // it started instead of replacing the whole live user with its earlier snapshot.
      this.updateUser((current) => ({ ...current, timezone: updated.timezone }));
    } catch {
      // Timezone sync is best-effort; auth should not fail if the browser blocks it.
    }
  }
}
