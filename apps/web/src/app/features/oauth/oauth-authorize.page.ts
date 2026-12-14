import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, inject, input, signal } from "@angular/core";
import type { OnInit } from "@angular/core";
import { ApiClient } from "../../core/api/api.client";

interface ConsentContext {
  clientName: string;
  scopes: string[];
  redirectUri: string;
  redirectOrigin: string;
  isLoopbackRedirect: boolean;
}

interface DenialContext {
  redirectUrl: string;
  redirectOrigin: string;
  isLoopbackRedirect: boolean;
}

@Component({
  selector: "k-oauth-authorize",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="consent-card">
      @if (denial(); as denied) {
        <i aria-hidden="true" class="ti ti-circle-x consent-icon"></i>
        <h1 i18n>Access not granted</h1>
        <p i18n>This client was not given access to your Kanera account.</p>
        <p class="destination-label" i18n>If you return to the client, your browser will open:</p>
        <code class="destination">{{ denied.redirectOrigin }}</code>
        <div class="actions">
          <button type="button" class="ghost" (click)="returnToClient()" i18n="Button">Return to client</button>
          <button type="button" (click)="stayInKanera()" i18n="Button">Stay in Kanera</button>
        </div>
      } @else {
        <i aria-hidden="true" class="ti ti-plug-connected consent-icon"></i>
        @if (context()?.clientName; as clientName) {
          <h1 i18n="Heading: connect an AI agent">Connect {{ clientName // i18n(ph="client") }}</h1>
        } @else {
          <h1 i18n="Heading: connect an AI agent whose name is unknown">Connect AI agent</h1>
        }
        @if (loading()) {
          <p i18n>Checking this connection…</p>
        } @else if (error(); as message) {
          <p class="error">{{ message }}</p>
        } @else {
          <p i18n>This agent will act as you in Kanera. It will be able to:</p>
          <ul>
            <li><i aria-hidden="true" class="ti ti-eye"></i> <span i18n="Permission granted to a connected agent">Read boards, cards, notes, comments, and activity you can access</span></li>
            @if (canWrite()) {
              <li><i aria-hidden="true" class="ti ti-edit"></i> <span i18n="Permission granted to a connected agent">Create and update board content wherever you are an editor</span></li>
              <li><i aria-hidden="true" class="ti ti-settings"></i> <span i18n="Permission granted to a connected agent">Create and administer workspaces wherever you are an administrator</span></li>
            }
            <li><i aria-hidden="true" class="ti ti-lock"></i> <span i18n="Permission granted to a connected client">Stay limited to your current Kanera permissions</span></li>
          </ul>
          <p class="destination-label" i18n>After approval, the authorization result will be sent to:</p>
          <code class="destination">{{ context()?.redirectOrigin }}</code>
          @if (context()?.isLoopbackRedirect) {
            <p class="muted" i18n>This callback returns to software running on this device.</p>
          }
          <p class="muted" i18n>Only continue if you started this connection. You can revoke it later from Settings → AI agents.</p>
          <div class="actions">
            <button type="button" class="ghost" (click)="cancel()" [disabled]="busy()" i18n="Button">Cancel</button>
            <button type="button" (click)="approve()" [disabled]="busy()">@if (busy()) { <ng-container i18n="Button state">Connecting…</ng-container> } @else { <ng-container i18n="Button">Allow access</ng-container> }</button>
          </div>
        }
      }
    </main>
  `,
  styles: [`
    :host { min-height: 100dvh; display: grid; place-items: center; background: var(--background); padding: 1rem; }
    .consent-card { width: min(480px, 100%); border: 1px solid var(--border); border-radius: 12px; padding: 2rem; background: var(--card); box-shadow: var(--shadow-lg); }
    @media (max-width: 480px) { .consent-card { padding: 1.25rem; } .actions { flex-direction: column; align-items: stretch; } }
    .consent-icon { font-size: 2rem; }
    h1 { margin: .75rem 0; font-size: 1.35rem; }
    p, li { color: var(--muted-foreground); line-height: 1.5; }
    ul { display: grid; gap: .65rem; padding: 0; list-style: none; }
    li { display: flex; gap: .55rem; align-items: flex-start; }
    .muted { font-size: .82rem; }
    .destination-label { margin-bottom: .4rem; font-size: .88rem; }
    .destination { display: block; overflow-wrap: anywhere; border: 1px solid var(--border); border-radius: 8px; padding: .65rem .75rem; background: var(--background); color: var(--foreground); }
    .error { color: var(--destructive, #dc2626); }
    .actions { display: flex; justify-content: flex-end; gap: .5rem; margin-top: 1.5rem; }
    button { border: 1px solid var(--border); border-radius: 8px; padding: .55rem .9rem; cursor: pointer; }
    button:not(.ghost) { background: var(--primary); color: var(--primary-foreground); }
    button:disabled { opacity: .6; cursor: default; }
  `],
})
export class OauthAuthorizePage implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly document = inject(DOCUMENT);

  readonly response_type = input.required<string>();
  readonly client_id = input.required<string>();
  readonly redirect_uri = input.required<string>();
  readonly code_challenge = input.required<string>();
  readonly code_challenge_method = input.required<string>();
  readonly state = input<string>();
  readonly scope = input("kanera:read kanera:write offline_access");
  readonly resource = input<string>();
  readonly context = signal<ConsentContext | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly denial = signal<DenialContext | null>(null);
  readonly canWrite = () => this.context()?.scopes.includes("kanera:write") ?? false;

  async ngOnInit() {
    try {
      this.context.set(await this.api.get<ConsentContext>(`/oauth/authorize/context?${this.params().toString()}`));
    } catch {
      this.error.set($localize`This connection request is invalid, expired, or no longer registered.`);
    } finally {
      this.loading.set(false);
    }
  }

  async approve() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const result = await this.api.post<{ redirectUrl: string }>("/oauth/authorize/consent", Object.fromEntries(this.params()));
      this.document.location.assign(result.redirectUrl);
    } catch {
      this.error.set($localize`Kanera could not authorize this agent. Check your plan and try again.`);
      this.busy.set(false);
    }
  }

  async cancel() {
    if (!this.context() || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      // The API revalidates the client and registered callback before constructing the denial URL.
      // Keep the user on Kanera until they explicitly choose to open that third-party destination.
      this.denial.set(await this.api.post<DenialContext>("/oauth/authorize/deny", Object.fromEntries(this.params())));
    } catch {
      this.error.set($localize`Kanera could not cancel this connection request. You can safely close this page.`);
    } finally {
      this.busy.set(false);
    }
  }

  returnToClient() {
    const denied = this.denial();
    if (denied) this.document.location.assign(denied.redirectUrl);
  }

  stayInKanera() {
    this.document.location.assign("/");
  }

  private params() {
    const params = new URLSearchParams({
      response_type: this.response_type(), client_id: this.client_id(), redirect_uri: this.redirect_uri(),
      code_challenge: this.code_challenge(), code_challenge_method: this.code_challenge_method(), scope: this.scope(),
    });
    if (this.state()) params.set("state", this.state()!);
    if (this.resource()) params.set("resource", this.resource()!);
    return params;
  }
}
