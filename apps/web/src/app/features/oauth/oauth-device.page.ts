import { ChangeDetectionStrategy, Component, inject, input, signal } from "@angular/core";
import type { OnInit } from "@angular/core";
import { ApiClient } from "../../core/api/api.client";

interface DeviceContext {
  clientName: string;
  scopes: string[];
  userCode: string;
  expiresAt: string;
}

@Component({
  selector: "k-oauth-device",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="device-card">
      <i aria-hidden="true" class="ti ti-device-desktop-code device-icon"></i>
      @if (completed(); as result) {
        @if (result === "approved") {
          <h1 i18n>Device connected</h1>
          <p i18n>You can return to your terminal. The client will finish connecting automatically.</p>
        } @else {
          <h1 i18n>Request denied</h1>
          <p i18n>The device was not given access to your Kanera account.</p>
        }
      } @else if (context(); as request) {
        <h1 i18n="Heading: connect a CLI or device client">Connect {{ request.clientName // i18n(ph="client") }}</h1>
        <p i18n>Confirm that the code shown in your terminal matches:</p>
        <div class="code">{{ request.userCode }}</div>
        <p i18n>This client will act as you in Kanera. It will be able to:</p>
        <ul>
          <li><i aria-hidden="true" class="ti ti-eye"></i> <span i18n="Permission granted to a connected client">Read work you can access</span></li>
          @if (request.scopes.includes("kanera:write")) {
            <li><i aria-hidden="true" class="ti ti-edit"></i> <span i18n="Permission granted to a connected client">Create and update work wherever you have permission</span></li>
          }
          <li><i aria-hidden="true" class="ti ti-lock"></i> <span i18n="Permission granted to a connected client">Stay limited to your current Kanera permissions</span></li>
        </ul>
        <p class="muted" i18n>Only approve this request if you started it. You can revoke it later from Settings → AI agents.</p>
        @if (error(); as message) { <p class="error">{{ message }}</p> }
        <div class="actions">
          <button type="button" class="ghost" (click)="decide('deny')" [disabled]="busy()" i18n="Button: refuse the connection request">Deny</button>
          <button type="button" (click)="decide('approve')" [disabled]="busy()">@if (busy()) { <ng-container i18n="Button state">Connecting…</ng-container> } @else { <ng-container i18n="Button">Allow access</ng-container> }</button>
        </div>
      } @else {
        <h1 i18n>Connect a device</h1>
        <p i18n>Enter the code shown by your CLI or headless client.</p>
        <form (submit)="lookup($event)">
          <input
            type="text"
            aria-label="Device code"
            i18n-aria-label
            autocomplete="one-time-code"
            autocapitalize="characters"
            placeholder="ABCD-2345"
            [value]="enteredCode()"
            (input)="enteredCode.set($any($event.target).value)"
            [disabled]="loading()"
          />
          <button type="submit" [disabled]="loading() || !enteredCode().trim()">@if (loading()) { <ng-container i18n="Button state">Checking…</ng-container> } @else { <ng-container i18n="Button">Continue</ng-container> }</button>
        </form>
        @if (error(); as message) { <p class="error">{{ message }}</p> }
      }
    </main>
  `,
  styles: [`
    :host { min-height: 100dvh; display: grid; place-items: center; background: var(--background); padding: 1rem; }
    .device-card { width: min(480px, 100%); border: 1px solid var(--border); border-radius: 12px; padding: 2rem; background: var(--card); box-shadow: var(--shadow-lg); }
    @media (max-width: 480px) { .device-card { padding: 1.25rem; } .actions { flex-direction: column; align-items: stretch; } }
    .device-icon { font-size: 2rem; }
    h1 { margin: .75rem 0; font-size: 1.35rem; }
    p, li { color: var(--muted-foreground); line-height: 1.5; }
    .code { margin: 1rem 0; border: 1px solid var(--border); border-radius: 8px; padding: .8rem; text-align: center; font: 600 1.25rem/1.2 monospace; letter-spacing: .12em; }
    ul { display: grid; gap: .65rem; padding: 0; list-style: none; }
    li { display: flex; gap: .55rem; align-items: flex-start; }
    form { display: flex; gap: .5rem; margin-top: 1.25rem; }
    input { min-width: 0; flex: 1; border: 1px solid var(--border); border-radius: 8px; padding: .6rem .75rem; background: var(--background); color: var(--foreground); text-transform: uppercase; }
    .muted { font-size: .82rem; }
    .error { color: var(--destructive, #dc2626); }
    .actions { display: flex; justify-content: flex-end; gap: .5rem; margin-top: 1.5rem; }
    button { border: 1px solid var(--border); border-radius: 8px; padding: .55rem .9rem; cursor: pointer; background: var(--primary); color: var(--primary-foreground); }
    button.ghost { background: transparent; color: var(--foreground); }
    button:disabled { opacity: .6; cursor: default; }
  `],
})
export class OauthDevicePage implements OnInit {
  private readonly api = inject(ApiClient);

  readonly user_code = input("");
  readonly enteredCode = signal("");
  readonly context = signal<DeviceContext | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly completed = signal<"approved" | "denied" | null>(null);

  async ngOnInit() {
    const initial = this.user_code().trim();
    if (!initial) return;
    this.enteredCode.set(initial);
    await this.loadContext(initial);
  }

  async lookup(event: Event) {
    event.preventDefault();
    await this.loadContext(this.enteredCode());
  }

  async decide(decision: "approve" | "deny") {
    const request = this.context();
    if (!request || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.post("/oauth/device/consent", { user_code: request.userCode, decision });
      this.completed.set(decision === "approve" ? "approved" : "denied");
      this.context.set(null);
    } catch {
      this.error.set($localize`This request is invalid, expired, or has already been completed.`);
      this.busy.set(false);
    }
  }

  private async loadContext(code: string) {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set(null);
    this.context.set(null);
    try {
      const params = new URLSearchParams({ user_code: code });
      this.context.set(await this.api.get<DeviceContext>(`/oauth/device/context?${params.toString()}`));
    } catch {
      this.error.set($localize`That device code is invalid or expired. Check the code and try again.`);
    } finally {
      this.loading.set(false);
    }
  }
}
