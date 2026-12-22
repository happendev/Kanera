import { ToastService } from "./shared/toast.service";
import { ToastStackComponent } from "./shared/toast-stack.component";
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterOutlet } from "@angular/router";
import { filter, map } from "rxjs";
import { AuthService } from "./core/auth/auth.service";
import { AuthSyncService } from "./core/auth/auth-sync.service";
import { CookieConsentComponent } from "./core/consent/cookie-consent.component";
import { DensityService } from "./core/theme/density.service";
import { ThemeService } from "./core/theme/theme.service";
import { WelcomeSceneComponent } from "./features/welcome/welcome-scene.component";

/**
 * Routes the first-login welcome never covers: sign-in and recovery pages, invite acceptance (it
 * plays once the person lands in the app), OAuth consent for an agent, support entry and the
 * scratchpad's share target. Everything else, onboarding included, is the app proper.
 */
const WELCOME_EXCLUDED_PATH = /^\/(login|signup|forgot-password|reset-password|email|board-invite|invite|support|trello-auth-callback|auth|oauth|scratchpad|share-target)(\/|\?|#|$)/;

@Component({
  selector: "k-root",
  standalone: true,
  imports: [RouterOutlet, CookieConsentComponent, ToastStackComponent, WelcomeSceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Keep CDK Overlay out of bootstrap; once loaded, retain the stack across route changes.
  // The welcome scene is deferred too: only a brand-new account ever downloads it.
  template: `<router-outlet /><k-cookie-consent />
    @defer (when toasts.rendered().length > 0) { <k-toast-stack /> }
    @if (showWelcome()) { @defer (on immediate) { <k-welcome-scene [preview]="welcomePreviewOnly()" (closed)="welcomePreview.set(false)" /> } }`,
})
export class AppComponent {
  readonly toasts = inject(ToastService);
  private readonly authSync = inject(AuthSyncService);
  private readonly auth = inject(AuthService);
  private readonly theme = inject(ThemeService);
  private readonly router = inject(Router);

  private readonly url = toSignal(
    this.router.events.pipe(filter((event) => event instanceof NavigationEnd), map((event) => event.urlAfterRedirects)),
    { initialValue: "" },
  );

  /**
   * Development only: add `?welcome` to any app URL to play the welcome scene while working on it.
   * It neither needs nor records the account's flag, so it replays on every reload.
   */
  readonly welcomePreview = signal(typeof location !== "undefined" && new URLSearchParams(location.search).has("welcome"));
  readonly welcomePreviewOnly = computed(() => this.auth.user()?.welcomePending !== true);

  /**
   * The first sign-in of an account (or a development preview), in the app proper. Never during a support session (the flag
   * belongs to the person, not the operator acting as them) or offline (nothing could record it),
   * and not before the first navigation settles, so a guard redirect can't flash it.
   */
  readonly showWelcome = computed(() =>
    (this.auth.user()?.welcomePending === true
      || (this.welcomePreview() && this.auth.user()?.kaneraEnvironment === "development"))
    && !this.auth.isSupportSession()
    && !this.auth.offlineSession()
    && this.url() !== ""
    && !WELCOME_EXCLUDED_PATH.test(this.url()));

  // Plain field, not a signal: the effect below writes it, and making it reactive would re-trigger
  // the effect that set it.
  private hadSession = false;

  constructor() {
    // Constructed here, not where the setting is edited, so the stored density is stamped before the
    // shell renders rather than when the user first opens Appearance.
    inject(DensityService);
    // Appearance lives on the account, so the session is what carries it: this covers first load,
    // a refreshed session and an organisation switch alike. The effect re-fires on every unrelated
    // change to the user (unread counts, entitlements), which is why hydrate() is idempotent and
    // writes nothing back — see ThemeService.hydrate(). Untracked because hydrate() reads the current
    // theme and accent: tracking them re-ran this on every pick and put the account's old value back
    // until the save landed, and for good if it failed.
    effect(() => {
      const user = this.auth.user();
      if (user) {
        this.hadSession = true;
        untracked(() => this.theme.hydrate(user.id, user.theme ?? null, user.accent ?? null));
        return;
      }
      // The session ended — an explicit log out, a cross-tab log out, or a refresh that failed.
      // Driving this off the user signal rather than the log out button catches all three.
      // Guarded on hadSession because this same effect runs with no user during the window before
      // a cold start hydrates, and the cache is exactly what stops a theme flash there.
      if (!this.hadSession) return;
      this.hadSession = false;
      this.theme.reset();
    });
  }
}
