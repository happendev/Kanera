import { Injectable, inject } from "@angular/core";
import { PublicAuthClient } from "./public-auth.client";

/**
 * Caches the deployment's `/auth/config` JSON payload for the lifetime of the app instance so
 * bootstrap, the login/signup/forgot-password pages and provider sign-in buttons share a single HTTP
 * request instead of firing 3–4 duplicate fetches on arrival. Failed responses are not cached.
 */
@Injectable({ providedIn: "root" })
export class AuthConfigService {
  private readonly publicAuth = inject(PublicAuthClient);
  private pending: Promise<Record<string, unknown> | null> | null = null;

  load(): Promise<Record<string, unknown> | null> {
    this.pending ??= this.publicAuth.get("/auth/config")
      .then(async (response) => {
        if (response.ok) return await response.json() as Record<string, unknown>;
        // Only a good answer is cached. A 502/429 during a deploy would otherwise leave every auth
        // page on fallbacks (no Turnstile key, self-hosted mode, no consent UI) until a hard reload.
        this.pending = null;
        return null;
      })
      .catch(() => {
        this.pending = null;
        return null;
      });
    return this.pending;
  }

  /** Clears the cached config; used by tests that remount against a changed deployment mode. */
  reset(): void {
    this.pending = null;
  }
}
