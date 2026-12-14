import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, type ElementRef, inject, Injector, input, signal, viewChild } from "@angular/core";
import type { OnInit } from "@angular/core";
import type { SignInProvider } from "@kanera/shared/schema";
import type { ProviderAuthPage } from "../../core/analytics/analytics-events";
import { AnalyticsService } from "../../core/analytics/analytics.service";
import { signupAcquisition } from "../../core/analytics/signup-attribution";
import { AuthConfigService } from "../../core/auth/auth-config.service";
import { PublicAuthClient } from "../../core/auth/public-auth.client";
import { CookieConsentService } from "../../core/consent/cookie-consent.service";
import { appLocale } from "../../core/i18n/locale";

const PROVIDER_ORDER: readonly SignInProvider[] = ["google", "microsoft", "github"];
export const PROVIDER_ICONS: Record<SignInProvider, string> = { google: "ti-brand-google", microsoft: "ti-brand-windows", github: "ti-brand-github" };
// Brand names are never translated.
export const PROVIDER_NAMES: Record<SignInProvider, string> = { google: "Google", microsoft: "Microsoft", github: "GitHub" };

type SignInOptions = { providers: SignInProvider[]; sso: boolean };

let optionsRequest: Promise<SignInOptions> | null = null;

/** The callback's `provider` query value, accepted only when it names a known provider or SSO. */
export function knownSignInProvider(value: string | null | undefined): SignInProvider | "sso" | undefined {
  return value === "sso" ? "sso" : PROVIDER_ORDER.find((provider) => provider === value);
}

function parseSignInOptions(body: Record<string, unknown> | null): SignInOptions {
  if (!body) return { providers: [], sso: false };
  return {
    providers: Array.isArray(body["signInProviders"])
      ? PROVIDER_ORDER.filter((provider) => (body["signInProviders"] as unknown[]).includes(provider))
      : [],
    sso: body["sso"] === true,
  };
}

/** /auth/config is static per deployment, so every auth page on screen shares one request. */
function loadSignInOptions(client: PublicAuthClient): Promise<SignInOptions> {
  optionsRequest ??= client.get("/auth/config")
    .then(async (res) => {
      if (res.ok) return parseSignInOptions(await res.json() as Record<string, unknown>);
      // Retry on the next page rather than hiding the provider buttons for the rest of the session.
      optionsRequest = null;
      return { providers: [], sso: false };
    })
    .catch(() => {
      optionsRequest = null;
      return { providers: [], sso: false };
    });
  return optionsRequest;
}

export async function loadSignInProviders(client: PublicAuthClient): Promise<SignInProvider[]> {
  return (await loadSignInOptions(client)).providers;
}

function providerButtonLabel(provider: SignInProvider): string {
  return $localize`:Button - sign in or sign up through a third-party account:Continue with ${PROVIDER_NAMES[provider]}:provider:`;
}

/**
 * "Continue with Google / Microsoft / GitHub" (hosted only: the API lists no providers when
 * self-hosted) and "Continue with SSO" (any deployment where an organisation has set up its own
 * identity provider). With neither, the component renders nothing.
 */
@Component({
  selector: "k-provider-sign-in",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (providers().length || ssoAvailable()) {
      <div class="providers">
        @for (provider of providers(); track provider) {
          <button type="button" class="provider-btn" [disabled]="busy() !== null" (click)="begin(provider)">
            @if (busy() === provider) {
              <i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i>
            } @else {
              <i aria-hidden="true" [class]="'ti ' + icons[provider]"></i>
            }
            <span>{{ label(provider) }}</span>
          </button>
        }
        @if (ssoAvailable()) {
          @if (ssoOpen()) {
            <form class="sso-form" (submit)="beginSso($event)">
              <label for="sso-email" i18n="Field label - the address the organisation's single sign-on recognises">Work email</label>
              <div class="sso-row">
                <input #ssoEmailInput id="sso-email" type="email" autocomplete="email" placeholder="you@company.com" i18n-placeholder="Example work email address"
                  [value]="ssoEmail()" (input)="ssoEmail.set($any($event.target).value)" />
                <button type="submit" class="sso-continue" [disabled]="busy() !== null">
                  @if (busy() === "sso") { <i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i> }
                  <ng-container i18n="Button - continue to the organisation's identity provider">Continue</ng-container>
                </button>
              </div>
            </form>
          } @else {
            <button type="button" class="provider-btn" [disabled]="busy() !== null" (click)="openSso()">
              <i aria-hidden="true" class="ti ti-key"></i>
              <span i18n="Button - sign in through the organisation's own identity provider (single sign-on)">Continue with SSO</span>
            </button>
          }
        }
      </div>
      @if (error()) {
        <p class="provider-error" role="alert"><i aria-hidden="true" class="ti ti-alert-circle"></i> {{ error() }}</p>
      }
      <div class="divider" aria-hidden="true"><span i18n="Separator between third-party sign-in buttons and the email form">or</span></div>
    }
  `,
  styles: [`
    :host { display: block; }
    :host([hidden]) { display: none; }
    .providers { display: flex; flex-direction: column; gap: 8px; }
    /* The icon sits at a fixed inset and the label centres across the whole button, so the three
       brand marks line up in one column whatever the label length. */
    button.provider-btn {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      padding-inline: 44px;
      height: var(--h-lg);
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border);
      font-weight: 500;
    }
    button.provider-btn:hover:not(:disabled) { background: var(--surface-hover); color: var(--text); }
    /* Centred with a margin rather than a transform, which the loading spinner's rotation would replace. */
    button.provider-btn i { position: absolute; left: 16px; top: 50%; margin-top: -0.5em; font-size: 17px; line-height: 1; }
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      button.provider-btn { height: 44px; }
    }
    .sso-form { display: flex; flex-direction: column; gap: 6px; }
    .sso-form label { font-size: var(--text-sm); font-weight: 500; color: var(--text); }
    .sso-row { display: flex; gap: 8px; }
    .sso-row input { flex: 1; min-width: 0; }
    .sso-row button.sso-continue { flex: none; display: inline-flex; align-items: center; gap: 6px; padding-inline: 14px; }
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .sso-row input, .sso-row button.sso-continue { height: 44px; }
    }
    .provider-error {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 10px 0 0;
      color: var(--danger);
      font-size: var(--text-sm);
    }
    .divider {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 18px 0;
      color: var(--text-muted);
      font-size: var(--text-sm);
    }
    .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--divider); }
  `],
})
export class ProviderSignInComponent implements OnInit {
  private readonly publicAuth = inject(PublicAuthClient);
  private readonly authConfig = inject(AuthConfigService);
  private readonly consent = inject(CookieConsentService);
  private readonly analytics = inject(AnalyticsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  /** Where to land after signing in, e.g. an invite page waiting for an accept click. */
  readonly returnUrl = input<string | null>(null);
  readonly inviteToken = input<string | null>(null);
  readonly boardInviteToken = input<string | null>(null);
  /** Which auth page hosts the buttons, so PostHog can tell signup clicks from sign-in clicks. */
  readonly authPage = input.required<ProviderAuthPage>();

  protected readonly providers = signal<SignInProvider[]>([]);
  // An existing employee can authenticate with their home IdP before accepting a guest board.
  protected readonly ssoAvailable = signal(false);
  protected readonly ssoOpen = signal(false);
  protected readonly ssoEmail = signal("");
  private readonly ssoEmailInput = viewChild<ElementRef<HTMLInputElement>>("ssoEmailInput");
  protected readonly busy = signal<SignInProvider | "sso" | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly icons = PROVIDER_ICONS;
  protected readonly label = providerButtonLabel;

  async ngOnInit() {
    // Going Back from the provider restores this page from the back/forward cache exactly as it was
    // left, spinner included, without re-running anything. Reset the buttons when that happens.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) this.busy.set(null);
    };
    window.addEventListener("pageshow", onPageShow);
    this.destroyRef.onDestroy(() => window.removeEventListener("pageshow", onPageShow));
    const options = parseSignInOptions(await this.authConfig.load());
    this.providers.set(options.providers);
    this.ssoAvailable.set(options.sso);
  }

  /** Opens the work-email field, prefilled when the host page already knows the address. */
  openSso(email?: string) {
    if (!this.ssoAvailable()) return;
    if (email) this.ssoEmail.set(email);
    this.ssoOpen.set(true);
    this.error.set(null);
    // After the next render, when the field exists.
    afterNextRender(() => this.ssoEmailInput()?.nativeElement.focus(), { injector: this.injector });
  }

  protected async beginSso(event: Event) {
    event.preventDefault();
    const email = this.ssoEmail().trim();
    if (!email.includes("@")) {
      this.error.set($localize`Enter your work email address.`);
      return;
    }
    this.busy.set("sso");
    this.error.set(null);
    this.analytics.track("sign_in_provider_selected", { provider: "sso", auth_page: this.authPage(), event_version: 1 });
    const returnUrl = this.returnUrl();
    try {
      const res = await this.publicAuth.post("/auth/sso/begin", {
        email,
        ...(returnUrl?.startsWith("/") && !returnUrl.startsWith("//") ? { returnUrl } : {}),
        ...(this.inviteToken() ? { inviteToken: this.inviteToken() } : {}),
        locale: appLocale(),
        ...(this.consent.analyticsAllowed() ? { analyticsAttribution: signupAcquisition() } : {}),
      });
      const body = await res.json().catch(() => null) as { authorizeUrl?: string; code?: string; message?: string } | null;
      if (!res.ok || !body?.authorizeUrl) {
        this.busy.set(null);
        this.error.set(body?.code === "SSO_NOT_CONFIGURED"
          ? $localize`Single sign-on isn't set up for that email domain. Sign in another way, or ask your admin.`
          : body?.message?.trim() || $localize`Couldn't reach your organisation's single sign-on. Try again.`);
        return;
      }
      window.location.assign(body.authorizeUrl);
    } catch {
      this.busy.set(null);
      this.error.set($localize`Couldn't reach your organisation's single sign-on. Try again.`);
    }
  }

  protected async begin(provider: SignInProvider) {
    this.busy.set(provider);
    this.error.set(null);
    // Recorded before leaving for the provider: the redirect unloads the page, and a person who
    // abandons at the provider's consent screen never comes back to report it.
    this.analytics.track("sign_in_provider_selected", { provider, auth_page: this.authPage(), event_version: 1 });
    const returnUrl = this.returnUrl();
    try {
      const res = await this.publicAuth.post(`/auth/providers/${provider}/begin`, {
        ...(returnUrl?.startsWith("/") && !returnUrl.startsWith("//") ? { returnUrl } : {}),
        ...(this.inviteToken() ? { inviteToken: this.inviteToken() } : {}),
        ...(this.boardInviteToken() ? { boardInviteToken: this.boardInviteToken() } : {}),
        locale: appLocale(),
        // Same consent rule as the email signup form: acquisition only with analytics consent.
        ...(this.consent.analyticsAllowed() ? { analyticsAttribution: signupAcquisition() } : {}),
      });
      if (!res.ok) throw new Error("begin failed");
      const { authorizeUrl } = await res.json() as { authorizeUrl: string };
      window.location.assign(authorizeUrl);
    } catch {
      this.busy.set(null);
      this.error.set($localize`Couldn't reach ${PROVIDER_NAMES[provider]}:provider:. Try again.`);
    }
  }
}
