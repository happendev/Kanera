import { ChangeDetectionStrategy, Component, computed, inject, input, signal, viewChild } from "@angular/core";
import type { OnInit } from "@angular/core";
import { disabled, form, FormField, submit, validate } from "@angular/forms/signals";
import { Router, RouterLink } from "@angular/router";
import { AuthService } from "../../core/auth/auth.service";
import { PublicAuthClient } from "../../core/auth/public-auth.client";
import { MFA_ENROLLMENT_HANDOFF_KEY, MFA_VERIFY_HANDOFF_KEY, parseAuthResponse } from "../../core/auth/auth-response";
import { LogoComponent } from "../../shared/logo.component";
import { mfaQrDataUrl } from "../../shared/mfa-qr";
import { LocaleSwitcherComponent } from "./locale-switcher.component";
import { ProviderSignInComponent } from "./provider-sign-in.component";

const INVALID_CODE_MESSAGE = $localize`Invalid or expired verification code`;

type KaneraEnvironment = "development" | "test" | "staging" | "production";

interface AuthConfigResponse {
  kaneraEnvironment: KaneraEnvironment;
}

@Component({
  selector: "k-login",
  standalone: true,
  imports: [RouterLink, LogoComponent, FormField, LocaleSwitcherComponent, ProviderSignInComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./login.page.html",
  styleUrl: "./login.page.scss",
})
export class LoginPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly publicAuth = inject(PublicAuthClient);
  private readonly router = inject(Router);

  readonly showPassword = signal(false);
  protected readonly showPasswordLabel = $localize`:Button — reveal the typed password:Show password`;
  protected readonly hidePasswordLabel = $localize`:Button — mask the typed password:Hide password`;
  private readonly providerSignIn = viewChild(ProviderSignInComponent);
  readonly challengeToken = signal("");
  readonly mfaEnrollment = signal(false);
  readonly mfaSecret = signal("");
  readonly mfaQrUrl = signal("");
  readonly recoveryCodes = signal<string[]>([]);
  readonly mfaModel = signal({ code: "" });
  readonly mfaForm = form(this.mfaModel, (verification) => {
    validate(verification.code, ({ value }) => {
      const code = value().trim();
      const message = this.mfaEnrollment()
        ? (/^\d{6}$/.test(code) ? null : $localize`Enter the six-digit code from your authenticator app.`)
        : (code ? null : $localize`Authenticator or recovery code is required.`);
      return validationError(message);
    });
    disabled(verification.code, { when: ({ state }) => state.submitting() });
  });
  readonly mfaCode = this.mfaForm.code().value;
  readonly loginModel = signal({ email: "", password: "" });
  readonly loginForm = form(this.loginModel, (credentials) => {
    validate(credentials.email, ({ value }) => validationError(validateEmail(value().trim())));
    validate(credentials.password, ({ value }) => validationError(value() ? null : $localize`Password is required.`));
    disabled(credentials.email, { when: ({ state }) => state.submitting() });
    disabled(credentials.password, { when: ({ state }) => state.submitting() });
  });
  readonly email = this.loginForm.email().value;
  readonly password = this.loginForm.password().value;
  private readonly workflowBusy = signal(false);
  private readonly workflowError = signal<string | null>(null);
  readonly busy = computed(() => this.loginForm().submitting() || this.mfaForm().submitting() || this.workflowBusy());
  readonly error = computed(() => this.workflowError() ?? (
    this.challengeToken() ? touchedFormError(this.mfaForm) : touchedFormError(this.loginForm)
  ));
  readonly kaneraEnvironment = signal<KaneraEnvironment>("production");
  readonly returnUrl = input<string>();
  // The reverse hop of the signup page's signInLink: a returnUrl that points at an invitation
  // acceptance page carries its token into signup, so "Create account" from login keeps the
  // organisation or board invitation instead of opening a plain public signup.
  private readonly returnInvite = computed(() => invitationInReturnUrl(this.returnUrl()));
  readonly signupLink = computed(() => {
    const invite = this.returnInvite();
    if (invite?.kind === "board") return `/signup?boardInviteToken=${encodeURIComponent(invite.token)}`;
    if (invite?.kind === "org") return `/signup?invite=${encodeURIComponent(invite.token)}`;
    return "/signup";
  });
  // A provider sign-in that turns out to be a new account must still join the invitation it came from.
  readonly providerInviteToken = computed(() => (this.returnInvite()?.kind === "org" ? this.returnInvite()!.token : null));
  readonly providerBoardInviteToken = computed(() => (this.returnInvite()?.kind === "board" ? this.returnInvite()!.token : null));
  readonly providerReturnUrl = computed(() => this.safeReturnUrl());
  readonly environmentBannerLabel = computed(() => environmentBannerLabel(this.kaneraEnvironment()));

  // Signup and invite acceptance can end in an organisation-mandated enrollment instead of a session.
  // They hand the challenge over through navigation state, which is only readable while that
  // navigation is current, so it is captured here and acted on in ngOnInit.
  private readonly handedOverChallenge = readHandedOverChallenge(this.router.currentNavigation()?.extras.state);
  // A Google / Microsoft / GitHub sign-in for an account with its own two-factor authentication
  // arrives here with the verification challenge, so the code step opens straight away.
  private readonly handedOverVerifyChallenge = readHandedOverToken(this.router.currentNavigation()?.extras.state, MFA_VERIFY_HANDOFF_KEY);

  constructor() {
    void this.publicAuth.get("/auth/config")
      .then(async (res) => (res.ok ? parseAuthConfigResponse(await res.json()) : { kaneraEnvironment: "production" as const }))
      .then((config) => this.kaneraEnvironment.set(config.kaneraEnvironment))
      .catch(() => this.kaneraEnvironment.set("production"));
  }

  async ngOnInit() {
    if (this.handedOverVerifyChallenge) {
      this.challengeToken.set(this.handedOverVerifyChallenge);
      return;
    }
    if (!this.handedOverChallenge) return;
    this.workflowBusy.set(true);
    try {
      await this.beginRequiredEnrollment(this.handedOverChallenge);
    } catch {
      this.workflowError.set($localize`Your organisation requires two-factor authentication. Sign in to set it up.`);
      this.challengeToken.set("");
      this.mfaEnrollment.set(false);
    } finally {
      this.workflowBusy.set(false);
    }
  }

  async submit(e: Event) {
    e.preventDefault();
    if (this.recoveryCodes().length) { await this.acknowledgeRequiredMfa(); return; }
    if (this.challengeToken()) {
      this.workflowError.set(null);
      await submit(this.mfaForm, async () => {
        await (this.mfaEnrollment() ? this.confirmRequiredMfa() : this.submitMfa());
        return undefined;
      });
      return;
    }
    this.workflowError.set(null);
    await submit(this.loginForm, async () => {
      let res: Response;
      try {
        res = await this.publicAuth.post("/auth/login", {
          email: this.email().trim(),
          password: this.password(),
        });
      } catch {
        return { kind: "network", message: $localize`Unable to reach the server. Check your connection and try again.` };
      }

      if (!res.ok) {
        if (await this.handleSsoRequired(res)) return undefined;
        return { kind: "credentials", message: $localize`Invalid credentials` };
      }
      const raw = await res.json() as { status?: string; challengeToken?: string };
      if (raw.status === "mfa_required" && typeof raw.challengeToken === "string") {
        this.challengeToken.set(raw.challengeToken);
        return undefined;
      }
      if (raw.status === "mfa_enrollment_required" && typeof raw.challengeToken === "string") {
        await this.beginRequiredEnrollment(raw.challengeToken);
        return undefined;
      }
      const json = parseAuthResponse(raw);
      this.auth.setSession(json.accessToken, json.user);
      await this.router.navigateByUrl(this.safeReturnUrl());
      return undefined;
    });
  }

  /**
   * The password was right but the organisation only accepts its own identity provider: explain,
   * and open "Continue with SSO" with the address already filled in.
   */
  private async handleSsoRequired(res: Response): Promise<boolean> {
    if (res.status !== 403) return false;
    const body = await res.clone().json().catch(() => null) as { code?: string } | null;
    if (body?.code !== "SSO_REQUIRED") return false;
    this.workflowError.set($localize`Your organisation requires single sign-on. Continue with SSO to sign in.`);
    this.providerSignIn()?.openSso(this.email().trim());
    return true;
  }

  private async beginRequiredEnrollment(challengeToken: string) {
    this.challengeToken.set(challengeToken);
    this.mfaEnrollment.set(true);
    const setup = await this.authPost<{ secret: string; otpauthUri: string }>("/auth/mfa/required/enroll", { challengeToken });
    this.mfaSecret.set(setup.secret);
    this.mfaQrUrl.set(mfaQrDataUrl(setup.otpauthUri));
  }

  private async submitMfa() {
    this.workflowBusy.set(true);
    this.workflowError.set(null);
    try {
      const res = await this.publicAuth.post("/auth/mfa/verify", { challengeToken: this.challengeToken(), code: this.mfaCode() });
      if (!res.ok) {
        if (await this.handleSsoRequired(res)) {
          this.challengeToken.set("");
          return;
        }
        this.workflowError.set(INVALID_CODE_MESSAGE);
        return;
      }
      const json = parseAuthResponse(await res.json());
      this.auth.setSession(json.accessToken, json.user);
      await this.router.navigateByUrl(this.safeReturnUrl());
    } finally { this.workflowBusy.set(false); }
  }

  private async confirmRequiredMfa() {
    this.workflowBusy.set(true); this.workflowError.set(null);
    try { const result = await this.authPost<{ recoveryCodes: string[] }>("/auth/mfa/required/enroll/confirm", { challengeToken: this.challengeToken(), code: this.mfaCode() }); this.recoveryCodes.set(result.recoveryCodes); }
    catch { this.workflowError.set(INVALID_CODE_MESSAGE); }
    finally { this.workflowBusy.set(false); }
  }

  private async acknowledgeRequiredMfa() {
    this.workflowBusy.set(true);
    try { const json = parseAuthResponse(await this.authPost("/auth/mfa/required/enroll/acknowledge", { challengeToken: this.challengeToken() })); this.auth.setSession(json.accessToken, json.user); await this.router.navigateByUrl(this.safeReturnUrl()); }
    finally { this.workflowBusy.set(false); }
  }

  private async authPost<T>(path: string, body: unknown): Promise<T> {
    const res = await this.publicAuth.post(path, body);
    if (!res.ok) throw new Error("Authentication failed");
    return res.json() as Promise<T>;
  }

  private safeReturnUrl() {
    const value = this.returnUrl();
    return value?.startsWith("/") && !value.startsWith("//") ? value : "/";
  }
}

function readHandedOverChallenge(state: Record<string, unknown> | undefined): string | null {
  return readHandedOverToken(state, MFA_ENROLLMENT_HANDOFF_KEY);
}

function readHandedOverToken(state: Record<string, unknown> | undefined, key: string): string | null {
  const token = state?.[key];
  return typeof token === "string" && token.length > 0 ? token : null;
}

function invitationInReturnUrl(value: string | undefined): { kind: "org" | "board"; token: string } | null {
  if (!value?.startsWith("/") || value.startsWith("//")) return null;
  try {
    const parsed = new URL(value, "https://kanera.local");
    const token = parsed.searchParams.get("token")?.trim();
    if (!token) return null;
    if (parsed.pathname === "/board-invite") return { kind: "board", token };
    if (parsed.pathname === "/invite") return { kind: "org", token };
    return null;
  } catch {
    return null;
  }
}

function parseAuthConfigResponse(value: unknown): AuthConfigResponse {
  if (!value || typeof value !== "object") throw new Error("Invalid auth config response");
  const config = value as Partial<AuthConfigResponse>;
  if (!isKaneraEnvironment(config.kaneraEnvironment)) throw new Error("Invalid auth config response");
  return { kaneraEnvironment: config.kaneraEnvironment };
}

function isKaneraEnvironment(value: unknown): value is KaneraEnvironment {
  return value === "development" || value === "test" || value === "staging" || value === "production";
}

function environmentBannerLabel(value: KaneraEnvironment): string | null {
  switch (value) {
    case "production": return null;
    case "development": return $localize`:Banner naming a non-production deployment:Development`;
    case "test": return $localize`:Banner naming a non-production deployment:Test`;
    case "staging": return $localize`:Banner naming a non-production deployment:Staging`;
  }
}

function validateEmail(email: string): string | null {
  if (!email) return $localize`Email is required.`;
  if (email.length > 254) return $localize`Email must be 254 characters or fewer.`;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return $localize`Enter a valid email address.`;
  return null;
}

function validationError(message: string | null) {
  return message ? { kind: "validation", message } : undefined;
}

function touchedFormError(formTree: () => { touched(): boolean; errorSummary(): readonly { message?: string }[] }): string | null {
  return formTree().touched() ? formTree().errorSummary()[0]?.message ?? null : null;
}
