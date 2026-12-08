import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import type { OnInit } from "@angular/core";
import { RouterLink } from "@angular/router";
import type { SsoConnectionBody, SsoSettingsResponse } from "@kanera/shared/dto";
import { ApiClient, ApiError } from "../../../core/api/api.client";
import { AuthService } from "../../../core/auth/auth.service";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { formatDateTime } from "../../../shared/date-format";

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const message = (err.body as { message?: unknown } | null)?.message;
    if (message === "validation failed") return $localize`Check the details and try again.`;
    if (typeof message === "string" && message.trim()) return message;
  }
  return $localize`Something went wrong. Try again.`;
}

/**
 * Organisation → Security → Single sign-on: the organisation's own OpenID Connect identity provider
 * and the email domains it may sign people in for. Admin-only (the Security tab already is).
 */
@Component({
  selector: "k-sso-settings",
  standalone: true,
  imports: [DocsLinkComponent, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="settings-section sso-settings">
      <h3 class="settings-section-title"><i aria-hidden="true" class="ti ti-key"></i><span i18n="Settings section heading">Single sign-on (SSO)</span></h3>
      <p class="settings-section-help" i18n>Let members sign in through your organisation's identity provider, such as Okta, Microsoft Entra ID, Google Workspace or Keycloak, using OpenID Connect.</p>
      <k-docs-link path="organisation-sso" label="Single sign-on setup guide" i18n-label />

      @if (loadError()) {
        <p class="form-error">{{ loadError() }}</p>
      } @else if (settings(); as s) {
        @if (!s.available) {
          <p class="sso-plan-note">
            <i aria-hidden="true" class="ti ti-lock"></i>
            <ng-container i18n>Single sign-on is available on Pro.</ng-container>
            <a routerLink="/settings/account-plan" i18n="Link to the plan settings">Review plans</a>
          </p>
        }

        <div class="sso-block">
          <h4 class="sso-subheading" i18n="Settings subheading - the organisation's OpenID Connect provider">Identity provider</h4>
          <div class="settings-field">
            <span i18n="Field label - the URL to register as the redirect URI in the identity provider">Redirect URI</span>
            <div class="sso-copy-row">
              <code class="sso-value">{{ s.redirectUri }}</code>
              <button type="button" class="ghost sm" (click)="copy(s.redirectUri, 'redirect')">
                <i aria-hidden="true" [class]="copied() === 'redirect' ? 'ti ti-check' : 'ti ti-copy'"></i>
                <ng-container i18n="Button">Copy</ng-container>
              </button>
            </div>
            <p class="sso-hint" i18n>Register this redirect URI in your identity provider when you create the application.</p>
          </div>
          <label class="settings-field">
            <span i18n="Field label - OpenID Connect issuer URL">Issuer URL</span>
            <input type="url" placeholder="https://login.example.com" i18n-placeholder="Example identity provider URL" autocomplete="off"
              [value]="issuer()" (input)="issuer.set($any($event.target).value)" [disabled]="!s.available || saving()" />
          </label>
          <label class="settings-field">
            <span i18n="Field label - OpenID Connect client ID">Client ID</span>
            <input type="text" autocomplete="off" [value]="clientId()" (input)="clientId.set($any($event.target).value)" [disabled]="!s.available || saving()" />
          </label>
          <label class="settings-field">
            <span i18n>Token endpoint authentication</span>
            <select [value]="tokenAuthMethod() ?? ''" (change)="setTokenAuthMethod($any($event.target).value)" [disabled]="!s.available || saving()">
              <option value="" [selected]="!tokenAuthMethod()" i18n>Automatic</option>
              <option value="client_secret_basic" [selected]="tokenAuthMethod() === 'client_secret_basic'">client_secret_basic</option>
              <option value="client_secret_post" [selected]="tokenAuthMethod() === 'client_secret_post'">client_secret_post</option>
            </select>
          </label>
          <label class="settings-field">
            <span i18n="Field label - OpenID Connect client secret">Client secret</span>
            <input type="password" autocomplete="new-password" [placeholder]="s.connection ? storedSecretPlaceholder : ''"
              [value]="clientSecret()" (input)="clientSecret.set($any($event.target).value)" [disabled]="!s.available || saving()" />
          </label>

          <label class="push-toggle-row">
            <input type="checkbox" [checked]="enabled()" (change)="enabled.set($any($event.target).checked)" [disabled]="!s.available || saving()" />
            <span class="push-toggle-copy">
              <span class="push-toggle-title" i18n>Turn on single sign-on</span>
              <span class="push-toggle-help" i18n>People with an email address in a verified domain can choose Continue with SSO on the sign-in page.</span>
            </span>
          </label>
          <label class="push-toggle-row">
            <input type="checkbox" [checked]="autoJoin()" (change)="autoJoin.set($any($event.target).checked)" [disabled]="!s.available || saving()" />
            <span class="push-toggle-copy">
              <span class="push-toggle-title" i18n>Add new people automatically</span>
              <span class="push-toggle-help" i18n>Anyone your identity provider signs in with a verified-domain address joins as a member, if a seat is free. Otherwise they need an invitation.</span>
            </span>
          </label>
          <label class="push-toggle-row">
            <input type="checkbox" [checked]="requireSso()" (change)="requireSso.set($any($event.target).checked)" [disabled]="!s.available || saving()" />
            <span class="push-toggle-copy">
              <span class="push-toggle-title" i18n>Require single sign-on</span>
              <span class="push-toggle-help" i18n>Members with a verified-domain address must sign in through your identity provider. Owners, members with other addresses and board guests can still use their password, so you can't be locked out.</span>
            </span>
          </label>
          @if (requireSsoBlocked()) {
            <p class="sso-hint" i18n>To require single sign-on as an admin, first sign out and sign back in with Continue with SSO.</p>
          }
          @if (replacesConnection()) {
            <p class="sso-hint" i18n>Changing the issuer URL or client ID replaces this connection: everyone signed in through single sign-on is signed out and links their account again at their next sign-in.</p>
          }

          @if (s.connection?.lastSignInAt; as last) {
            <p class="sso-hint" i18n>Last sign-in through single sign-on: {{ formatWhen(last) // i18n(ph="when") }}</p>
          }
          @if (saveError()) { <p class="form-error">{{ saveError() }}</p> }
          <div class="button-row">
            <button class="sm" type="button" (click)="save()" [disabled]="!s.available || saving() || !canSave()">
              @if (saving()) { <ng-container i18n="Button state">Saving...</ng-container> } @else { <ng-container i18n="Button">Save single sign-on</ng-container> }
            </button>
            @if (s.connection) {
              <button class="ghost sm danger-text" type="button" (click)="remove()" [disabled]="saving()" i18n="Button - delete the organisation's single sign-on settings">Remove single sign-on</button>
            }
          </div>
        </div>

        @if (s.connection) {
          <div class="sso-block">
            <h4 class="sso-subheading" i18n="Settings subheading - clear a member's link to the identity provider">Reset a member's link</h4>
            <p class="sso-hint" i18n>If a member's account at your identity provider was recreated, they can no longer sign in. Reset their link, and they confirm their email address at their next sign-in.</p>
            <form class="sso-inline-form" (submit)="resetLink($event)">
              <input type="email" autocomplete="off" placeholder="name@example.com" i18n-placeholder="Example member email address" aria-label="Member's email address" i18n-aria-label
                [value]="resetEmail()" (input)="resetEmail.set($any($event.target).value)" [disabled]="resetBusy()" />
              <button class="secondary sm" type="submit" [disabled]="resetBusy() || !resetEmail().trim()" i18n="Button - clear a member's link to the identity provider">Reset link</button>
            </form>
            @if (resetError()) { <p class="form-error">{{ resetError() }}</p> }
            @if (resetDone()) { <p class="sso-hint" role="status" i18n>Link reset. They can sign in with single sign-on again.</p> }
          </div>
        }

        <div class="sso-block">
          <h4 class="sso-subheading" i18n="Settings subheading - email domains verified for single sign-on">Verified domains</h4>
          <p class="sso-hint" i18n>Single sign-on only works for email addresses in domains you verify. To verify one, add a TXT record to its DNS.</p>
          @if (s.domains.length) {
            <ul class="sso-domains">
              @for (domain of s.domains; track domain.id) {
                <li class="sso-domain">
                  <div class="sso-domain-head">
                    <span class="sso-domain-name">{{ domain.domain }}</span>
                    @if (domain.verifiedAt) {
                      <span class="sso-status verified"><i aria-hidden="true" class="ti ti-circle-check"></i><ng-container i18n="Domain status">Verified</ng-container></span>
                    } @else {
                      <span class="sso-status pending"><i aria-hidden="true" class="ti ti-clock"></i><ng-container i18n="Domain status - DNS record not found yet">Not verified</ng-container></span>
                    }
                    <span class="sso-domain-actions">
                      @if (!domain.verifiedAt) {
                        <button class="secondary sm" type="button" (click)="verify(domain.id)" [disabled]="domainBusy() !== null || !s.available">
                          @if (domainBusy() === domain.id) { <i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i> }
                          <ng-container i18n="Button - check the domain's DNS record">Verify</ng-container>
                        </button>
                      }
                      <button class="icon sm ghost" type="button" (click)="removeDomain(domain.id)" [disabled]="domainBusy() !== null"
                        [attr.aria-label]="removeDomainLabel(domain.domain)" [attr.title]="removeDomainLabel(domain.domain)">
                        <i aria-hidden="true" class="ti ti-trash"></i>
                      </button>
                    </span>
                  </div>
                  @if (!domain.verifiedAt) {
                    <dl class="sso-record">
                      <dt i18n="DNS record field">Type</dt><dd><code>TXT</code></dd>
                      <dt i18n="DNS record field - the record's host name">Name</dt>
                      <dd class="sso-copy-row"><code class="sso-value">{{ domain.txtName }}</code>
                        <button type="button" class="ghost sm icon" (click)="copy(domain.txtName, domain.id + ':name')" [attr.aria-label]="copyLabel">
                          <i aria-hidden="true" [class]="copied() === domain.id + ':name' ? 'ti ti-check' : 'ti ti-copy'"></i>
                        </button></dd>
                      <dt i18n="DNS record field - the record's content">Value</dt>
                      <dd class="sso-copy-row"><code class="sso-value">{{ domain.txtValue }}</code>
                        <button type="button" class="ghost sm icon" (click)="copy(domain.txtValue, domain.id + ':value')" [attr.aria-label]="copyLabel">
                          <i aria-hidden="true" [class]="copied() === domain.id + ':value' ? 'ti ti-check' : 'ti ti-copy'"></i>
                        </button></dd>
                    </dl>
                  }
                </li>
              }
            </ul>
          }
          <form class="sso-inline-form" (submit)="addDomain($event)">
            <input type="text" placeholder="example.com" i18n-placeholder="Example email domain" aria-label="Domain" i18n-aria-label
              [value]="newDomain()" (input)="newDomain.set($any($event.target).value)" [disabled]="!s.available || domainBusy() !== null" />
            <button class="secondary sm" type="submit" [disabled]="!s.available || domainBusy() !== null || !newDomain().trim()" i18n="Button - add an email domain">Add domain</button>
          </form>
          @if (domainError()) { <p class="form-error">{{ domainError() }}</p> }
        </div>
      } @else {
        <p class="sso-hint"><i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i></p>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .sso-settings { display: flex; flex-direction: column; gap: 12px; }
    .sso-block { display: flex; flex-direction: column; gap: 12px; padding-top: 4px; }
    .sso-block + .sso-block { border-top: 1px solid var(--divider); padding-top: 16px; }
    .sso-subheading { margin: 0; font-size: var(--text-md); font-weight: 600; color: var(--text); }
    .sso-hint { margin: 0; font-size: var(--text-sm); color: var(--text-muted); line-height: 1.45; }
    .sso-plan-note {
      display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 0;
      padding: 10px 12px; border-radius: var(--radius); background: var(--accent-soft); color: var(--text); font-size: var(--text-base);
    }
    .sso-copy-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .sso-value {
      flex: 1; min-width: 0; overflow-wrap: anywhere; padding: 6px 8px; border: 1px solid var(--border);
      border-radius: var(--radius); background: var(--surface-2); font-size: var(--text-sm);
    }
    .sso-copy-row button { flex: none; }
    .sso-domains { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: var(--radius); }
    .sso-domain { display: flex; flex-direction: column; gap: 10px; padding: 10px 12px; }
    .sso-domain + .sso-domain { border-top: 1px solid var(--divider); }
    .sso-domain-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
    .sso-domain-name { font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
    .sso-status { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px; font-size: var(--text-xs); font-weight: 600; }
    .sso-status.verified { background: var(--success-soft); color: var(--success); }
    .sso-status.pending { background: var(--warning-soft); color: var(--warning); }
    .sso-domain-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; }
    .sso-record { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 12px; align-items: center; margin: 0; }
    .sso-record dt { font-size: var(--text-sm); color: var(--text-muted); }
    .sso-record dd { margin: 0; min-width: 0; }
    .sso-inline-form { display: flex; gap: 8px; }
    .sso-inline-form input { flex: 1; min-width: 0; height: var(--h-md); }
    @media (hover: none), (pointer: coarse), (any-pointer: coarse) {
      .sso-inline-form input { height: 44px; }
    }
  `],
})
export class SsoSettingsComponent implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);

  protected readonly settings = signal<SsoSettingsResponse | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly issuer = signal("");
  protected readonly clientId = signal("");
  protected readonly tokenAuthMethod = signal<NonNullable<SsoConnectionBody["tokenAuthMethod"]> | null>(null);
  protected readonly clientSecret = signal("");
  protected readonly enabled = signal(false);
  protected readonly autoJoin = signal(false);
  protected readonly requireSso = signal(false);
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly newDomain = signal("");
  protected readonly domainBusy = signal<string | null>(null);
  protected readonly domainError = signal<string | null>(null);
  protected readonly copied = signal<string | null>(null);
  protected readonly resetEmail = signal("");
  protected readonly resetBusy = signal(false);
  protected readonly resetError = signal<string | null>(null);
  protected readonly resetDone = signal(false);

  protected readonly storedSecretPlaceholder = $localize`:Placeholder - a client secret is already stored:Saved. Leave blank to keep it.`;
  protected readonly copyLabel = $localize`:Button label - copy a value:Copy`;
  protected readonly formatWhen = (iso: string) => formatDateTime(iso, "medium");

  /**
   * A changed issuer or client ID makes the API replace the connection (a fresh one that has signed
   * nobody in), which needs the client secret again and drops every link and SSO session.
   */
  protected readonly replacesConnection = computed(() => {
    const connection = this.settings()?.connection;
    return !!connection && (this.issuer().trim() !== connection.issuer || this.clientId().trim() !== connection.clientId);
  });
  /** The API refuses Require SSO from an admin's password session; say why before they try. */
  protected readonly requireSsoBlocked = computed(() => {
    const s = this.settings();
    // Owners are exempt from the requirement, so the API lets them turn it on from any session.
    if (!s || !this.requireSso() || this.auth.isOrgOwner()) return false;
    // Nobody has signed in through a replaced connection yet, so the same proof is asked for again.
    return this.replacesConnection() || (!s.connection?.requireSso && !s.signedInWithSso);
  });
  protected readonly canSave = computed(() => {
    const s = this.settings();
    if (!s || !this.issuer().trim() || !this.clientId().trim()) return false;
    return !(this.replacesConnection() || !s.connection) || !!this.clientSecret();
  });

  async ngOnInit() {
    try {
      this.apply(await this.api.get<SsoSettingsResponse>("/clients/me/sso"));
    } catch (err) {
      this.loadError.set(errorMessage(err));
    }
  }

  protected removeDomainLabel(domain: string): string {
    return $localize`:Button label:Remove ${domain}:domain:`;
  }

  protected setTokenAuthMethod(value: string) {
    this.tokenAuthMethod.set(value === "client_secret_post" || value === "client_secret_basic" ? value : null);
  }

  protected async save() {
    this.saving.set(true);
    this.saveError.set(null);
    try {
      this.apply(await this.api.put<SsoSettingsResponse>("/clients/me/sso", {
        issuer: this.issuer().trim(),
        clientId: this.clientId().trim(),
        tokenAuthMethod: this.tokenAuthMethod(),
        ...(this.clientSecret() ? { clientSecret: this.clientSecret() } : {}),
        enabled: this.enabled(),
        autoJoin: this.autoJoin(),
        requireSso: this.requireSso(),
      }));
    } catch (err) {
      this.saveError.set(errorMessage(err));
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove() {
    if (!confirm($localize`Remove single sign-on? Members will sign in with their passwords or other sign-in methods instead.`)) return;
    this.saving.set(true);
    this.saveError.set(null);
    try {
      this.apply(await this.api.delete<SsoSettingsResponse>("/clients/me/sso"));
    } catch (err) {
      this.saveError.set(errorMessage(err));
    } finally {
      this.saving.set(false);
    }
  }

  protected async addDomain(event: Event) {
    event.preventDefault();
    const domain = this.newDomain().trim().toLowerCase().replace(/^@/, "");
    if (!domain) return;
    await this.domainAction("new", async () => {
      this.apply(await this.api.post<SsoSettingsResponse>("/clients/me/sso/domains", { domain }), true);
      this.newDomain.set("");
    });
  }

  protected async verify(domainId: string) {
    await this.domainAction(domainId, async () => {
      this.apply(await this.api.post<SsoSettingsResponse>(`/clients/me/sso/domains/${domainId}/verify`, {}), true);
    });
  }

  protected async removeDomain(domainId: string) {
    await this.domainAction(domainId, async () => {
      this.apply(await this.api.delete<SsoSettingsResponse>(`/clients/me/sso/domains/${domainId}`), true);
    });
  }

  protected async resetLink(event: Event) {
    event.preventDefault();
    const email = this.resetEmail().trim();
    if (!email) return;
    this.resetBusy.set(true);
    this.resetError.set(null);
    this.resetDone.set(false);
    try {
      this.apply(await this.api.post<SsoSettingsResponse>("/clients/me/sso/reset-link", { email }), true);
      this.resetEmail.set("");
      this.resetDone.set(true);
    } catch (err) {
      this.resetError.set(errorMessage(err));
    } finally {
      this.resetBusy.set(false);
    }
  }

  protected async copy(value: string, key: string) {
    await navigator.clipboard.writeText(value).then(() => {
      this.copied.set(key);
      setTimeout(() => { if (this.copied() === key) this.copied.set(null); }, 1500);
    }).catch(() => { });
  }

  private async domainAction(key: string, action: () => Promise<void>) {
    this.domainBusy.set(key);
    this.domainError.set(null);
    try {
      await action();
    } catch (err) {
      this.domainError.set(errorMessage(err));
    } finally {
      this.domainBusy.set(null);
    }
  }

  /** `domainsOnly` keeps unsaved connection edits when a domain action refreshes the settings. */
  private apply(settings: SsoSettingsResponse, domainsOnly = false) {
    this.settings.set(settings);
    if (domainsOnly) return;
    const connection = settings.connection;
    this.issuer.set(connection?.issuer ?? "");
    this.clientId.set(connection?.clientId ?? "");
    this.tokenAuthMethod.set(connection?.tokenAuthMethod ?? null);
    this.clientSecret.set("");
    this.enabled.set(connection?.enabled ?? false);
    this.autoJoin.set(connection?.autoJoin ?? false);
    this.requireSso.set(connection?.requireSso ?? false);
  }
}
