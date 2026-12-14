import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from "@angular/core";
import type { PublicClientResponse } from "@kanera/shared/dto";
import type { ClientMcpPolicy } from "@kanera/shared/schema";
import { ApiClient } from "../../../core/api/api.client";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { SegmentedComponent, type SegmentedOption } from "../../../shared/segmented.component";
import { AccountSettingsContext, extractAccountSettingsError } from "../account-settings.context";
import { SsoSettingsComponent } from "./sso-settings.component";

/** Organisation → Security: sign-in policy and what AI agents may do with the organisation's data. */
@Component({
  selector: "k-account-settings-security",
  standalone: true,
  imports: [DocsLinkComponent, SegmentedComponent, SsoSettingsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./security.page.html",
})
export class AccountSettingsSecurityPage {
  private readonly api = inject(ApiClient);
  protected readonly ctx = inject(AccountSettingsContext);

  readonly requireMfaDraft = signal(false);
  readonly requireMfaSaving = signal(false);
  readonly requireMfaError = signal<string | null>(null);
  // Hosted-only organisation cap on AI agent (MCP) credentials; the API enforces it per resource.
  readonly mcpPolicyDraft = signal<ClientMcpPolicy>("write");
  readonly mcpPolicySaving = signal(false);
  readonly mcpPolicyError = signal<string | null>(null);

  protected readonly mcpPolicyOptions: readonly SegmentedOption<ClientMcpPolicy>[] = [
    { id: "off", icon: "plug-connected-x", label: $localize`:AI agent access option:Off` },
    { id: "read", icon: "eye", label: $localize`:AI agent access option:Read only` },
    { id: "write", icon: "pencil", label: $localize`:AI agent access option:Read and write` },
  ];
  protected readonly mcpPolicyHelp = computed(() => {
    switch (this.mcpPolicyDraft()) {
      case "off": return $localize`Agents cannot see or change anything in this organisation. Existing connections stay listed, but their requests are refused.`;
      case "read": return $localize`Agents can read boards, cards and notes but cannot change them, even for members who can.`;
      case "write": return $localize`Agents act with the same permissions as the member who connected them.`;
    }
  });

  constructor() {
    this.ctx.selectedTab.set("security");
    effect(() => {
      const client = this.ctx.client();
      if (!client) return;
      this.requireMfaDraft.set(client.requireMfa);
      this.mcpPolicyDraft.set(client.mcpPolicy);
    });
  }

  async saveRequireMfa(): Promise<void> {
    const current = this.ctx.client();
    if (!current || current.requireMfa === this.requireMfaDraft()) return;
    this.requireMfaSaving.set(true);
    this.requireMfaError.set(null);
    try {
      this.ctx.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", { requireMfa: this.requireMfaDraft() }));
    } catch (err) {
      this.requireMfaDraft.set(current.requireMfa);
      this.requireMfaError.set(extractAccountSettingsError(err));
    } finally {
      this.requireMfaSaving.set(false);
    }
  }

  async saveMcpPolicy(): Promise<void> {
    const current = this.ctx.client();
    if (!current || current.mcpPolicy === this.mcpPolicyDraft()) return;
    this.mcpPolicySaving.set(true);
    this.mcpPolicyError.set(null);
    try {
      this.ctx.applyClient(await this.api.patch<PublicClientResponse>("/clients/me", { mcpPolicy: this.mcpPolicyDraft() }));
    } catch (err) {
      this.mcpPolicyDraft.set(current.mcpPolicy);
      this.mcpPolicyError.set(extractAccountSettingsError(err));
    } finally {
      this.mcpPolicySaving.set(false);
    }
  }
}
