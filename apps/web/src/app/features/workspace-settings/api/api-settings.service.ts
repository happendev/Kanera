import { Injectable, inject, signal } from "@angular/core";
import { API_KEY_NAME_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import { ApiClient } from "../../../core/api/api.client";
import { ConfirmService } from "../../../shared/confirm.service";
import { formatDateTime } from "../../../shared/date-format";
import { KANERA_DOCS_URL } from "../../../shared/docs-link.component";
import type { UpgradePromptReason } from "../../../shared/upgrade-prompt.service";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import {
  extractWorkspaceSettingsError,
  sortWorkspaceApiKeys,
  type AgentConnectionRow,
  type ApiKeyScope,
  type WebhookDeliveryRow,
  type WebhookEndpointRow,
  type WorkspaceApiKeyRow,
} from "../workspace-settings.types";

@Injectable()
export class ApiSettingsService {
  private readonly api = inject(ApiClient);
  private readonly confirm = inject(ConfirmService);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly workspaceId = this.ctx.workspaceId;
  readonly isStandalone = this.ctx.isStandalone;
  readonly accentColor = this.ctx.accentColor;
  readonly boardList = this.ctx.boardList;
  readonly apiKeys = this.ctx.apiKeys;
  readonly agentConnections = this.ctx.agentConnections;
  readonly webhooks = this.ctx.webhooks;
  readonly serviceAgentsAllowed = this.ctx.serviceAgentsAllowed;
  readonly webhooksAllowed = this.ctx.webhooksAllowed;
  readonly planUpgradeHint = this.ctx.planUpgradeHint;
  readonly apiKeyNameMaxLength = API_KEY_NAME_MAX_LENGTH;
  readonly apiDocsUrl = `${KANERA_DOCS_URL}/api`;

  readonly webhookDeliveries = signal<Record<string, WebhookDeliveryRow[]>>({});
  readonly newApiKeyName = signal("");
  readonly newApiKeyScope = signal<ApiKeyScope>("write");
  readonly editingApiKeyId = signal<string | null>(null);
  readonly editingApiKeyName = signal("");
  readonly apiKeyError = signal<string | null>(null);
  readonly revealedApiKeySecret = this.ctx.revealedApiKeySecret;
  readonly newAgentConnectionName = signal("");
  readonly newAgentConnectionScope = signal<ApiKeyScope>("write");
  readonly agentConnectionError = signal<string | null>(null);
  readonly revealedAgentCredential = this.ctx.revealedAgentCredential;
  readonly newWebhookName = signal("");
  readonly newWebhookUrl = signal("");
  readonly newWebhookEventTypes = signal("");
  readonly webhookError = signal<string | null>(null);
  readonly revealedWebhookSecret = this.ctx.revealedWebhookSecret;

  openUpgradePrompt(reason: UpgradePromptReason): Promise<void> {
    return this.ctx.openUpgradePrompt(reason);
  }

  copyText(value: string | null): Promise<void> {
    return this.ctx.copyText(value);
  }

  async createApiKey(e: Event): Promise<void> {
    e.preventDefault();
    const name = this.newApiKeyName().trim();
    if (!name) return;
    this.apiKeyError.set(null);
    try {
      const created = await this.api.post<WorkspaceApiKeyRow & { secret: string }>(`/workspaces/${this.workspaceId()}/api-keys`, {
        name,
        scope: this.newApiKeyScope(),
      });
      this.apiKeys.update((keys) => sortWorkspaceApiKeys([...keys, created]));
      this.revealedApiKeySecret.set(created.secret);
      this.newApiKeyName.set("");
      this.newApiKeyScope.set("write");
    } catch (error) {
      this.apiKeyError.set(extractWorkspaceSettingsError(error));
    }
  }

  async deleteApiKey(id: string): Promise<void> {
    const key = this.apiKeys().find((item) => item.id === id);
    if (!key) return;
    if (!await this.confirm.open({
      title: $localize`:Confirm dialog title:Delete "${key.name}:apiKey:"?`,
      message: $localize`Systems using this key will lose access immediately.`,
    })) return;
    this.apiKeyError.set(null);
    try {
      await this.api.delete(`/workspaces/${this.workspaceId()}/api-keys/${id}`);
      this.apiKeys.update((keys) => keys.filter((item) => item.id !== id));
    } catch (error) {
      this.apiKeyError.set(extractWorkspaceSettingsError(error));
    }
  }

  startEditApiKey(key: WorkspaceApiKeyRow): void {
    this.editingApiKeyId.set(key.id);
    this.editingApiKeyName.set(key.name);
    this.apiKeyError.set(null);
  }

  cancelEditApiKey(): void {
    this.editingApiKeyId.set(null);
    this.editingApiKeyName.set("");
  }

  async saveApiKeyName(id: string): Promise<void> {
    const name = this.editingApiKeyName().trim();
    const current = this.apiKeys().find((key) => key.id === id);
    if (!current || !name) return;
    if (name === current.name) {
      this.cancelEditApiKey();
      return;
    }
    this.apiKeyError.set(null);
    try {
      const updated = await this.api.patch<WorkspaceApiKeyRow>(`/workspaces/${this.workspaceId()}/api-keys/${id}`, { name });
      this.apiKeys.update((keys) => keys.map((key) => (key.id === id ? updated : key)));
      this.cancelEditApiKey();
    } catch (error) {
      this.apiKeyError.set(extractWorkspaceSettingsError(error));
    }
  }

  async createAgentConnection(e: Event): Promise<void> {
    e.preventDefault();
    const name = this.newAgentConnectionName().trim();
    if (!name) return;
    this.agentConnectionError.set(null);
    try {
      const created = await this.api.post<AgentConnectionRow & { clientSecret: string; tokenEndpoint: string }>(`/workspaces/${this.workspaceId()}/agent-connections`, {
        name,
        scope: this.newAgentConnectionScope(),
      });
      this.agentConnections.update((items) => [created, ...items]);
      this.revealedAgentCredential.set({ clientId: created.clientId, clientSecret: created.clientSecret, tokenEndpoint: created.tokenEndpoint });
      this.newAgentConnectionName.set("");
      this.newAgentConnectionScope.set("write");
    } catch (error) {
      this.agentConnectionError.set(extractWorkspaceSettingsError(error));
    }
  }

  async deleteAgentConnection(clientId: string): Promise<void> {
    const connection = this.agentConnections().find((item) => item.clientId === clientId);
    if (!connection) return;
    if (!await this.confirm.open({
      title: $localize`:Confirm dialog title:Delete "${connection.name}:agent:"?`,
      message: $localize`This agent's OAuth tokens will stop working immediately.`,
    })) return;
    await this.api.delete(`/workspaces/${this.workspaceId()}/agent-connections/${clientId}`);
    this.agentConnections.update((items) => items.filter((item) => item.clientId !== clientId));
  }

  formatApiKeyLastUsed(value: string | Date | null | undefined): string {
    if (!value) return $localize`:Last used — never:Never`;
    return formatDateTime(value, "short") || $localize`:Last used — never:Never`;
  }

  formatWebhookLastSuccessful(value: string | Date | null | undefined): string {
    return this.formatApiKeyLastUsed(value);
  }

  updateWebhookUrl(value: string): void {
    this.newWebhookUrl.set(value);
    const url = value.trim();
    if (!url) {
      this.webhookError.set(null);
      return;
    }
    try {
      new URL(url);
      this.webhookError.set(null);
    } catch {
      this.webhookError.set($localize`Please enter a valid webhook URL.`);
    }
  }

  private parseWebhookEventTypes(value: string): string[] {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }

  webhookDeliveriesFor(endpointId: string): WebhookDeliveryRow[] {
    return this.webhookDeliveries()[endpointId] || [];
  }

  async createWebhook(e: Event): Promise<void> {
    e.preventDefault();
    const name = this.newWebhookName().trim();
    const url = this.newWebhookUrl().trim();
    if (!name || !url) return;
    try {
      new URL(url);
    } catch {
      this.webhookError.set($localize`Please enter a valid webhook URL.`);
      return;
    }
    this.webhookError.set(null);
    try {
      const created = await this.api.post<WebhookEndpointRow & { secret: string }>(`/workspaces/${this.workspaceId()}/webhooks`, {
        name,
        url,
        eventTypes: this.parseWebhookEventTypes(this.newWebhookEventTypes()),
        enabled: true,
      });
      this.webhooks.update((hooks) => [created, ...hooks]);
      this.revealedWebhookSecret.set(created.secret);
      this.newWebhookName.set("");
      this.newWebhookUrl.set("");
      this.newWebhookEventTypes.set("");
    } catch (error) {
      this.webhookError.set(extractWorkspaceSettingsError(error));
    }
  }

  async toggleWebhook(endpoint: WebhookEndpointRow): Promise<void> {
    this.webhookError.set(null);
    try {
      const updated = await this.api.patch<WebhookEndpointRow>(`/workspaces/${this.workspaceId()}/webhooks/${endpoint.id}`, {
        enabled: !endpoint.enabled,
      });
      this.webhooks.update((hooks) => hooks.map((hook) => (hook.id === endpoint.id ? updated : hook)));
    } catch (error) {
      this.webhookError.set(extractWorkspaceSettingsError(error));
    }
  }

  async deleteWebhook(id: string): Promise<void> {
    const hook = this.webhooks().find((item) => item.id === id);
    if (!hook) return;
    if (!await this.confirm.open({
      title: $localize`:Confirm dialog title:Delete webhook "${hook.name}:webhook:"?`,
      message: $localize`Queued deliveries for this endpoint will be removed.`,
    })) return;
    this.webhookError.set(null);
    try {
      await this.api.delete(`/workspaces/${this.workspaceId()}/webhooks/${id}`);
      this.webhooks.update((hooks) => hooks.filter((item) => item.id !== id));
    } catch (error) {
      this.webhookError.set(extractWorkspaceSettingsError(error));
    }
  }

  async regenerateWebhookSecret(id: string): Promise<void> {
    this.webhookError.set(null);
    try {
      const updated = await this.api.post<WebhookEndpointRow & { secret: string }>(`/workspaces/${this.workspaceId()}/webhooks/${id}/secret`, {});
      this.webhooks.update((hooks) => hooks.map((hook) => (hook.id === id ? updated : hook)));
      this.revealedWebhookSecret.set(updated.secret);
    } catch (error) {
      this.webhookError.set(extractWorkspaceSettingsError(error));
    }
  }

  async loadWebhookDeliveries(endpointId: string): Promise<void> {
    this.webhookError.set(null);
    try {
      const deliveries = await this.api.get<WebhookDeliveryRow[]>(`/workspaces/${this.workspaceId()}/webhooks/${endpointId}/deliveries?limit=25`);
      this.webhookDeliveries.update((current) => ({ ...current, [endpointId]: deliveries }));
    } catch (error) {
      this.webhookError.set(extractWorkspaceSettingsError(error));
    }
  }

  async retryWebhookDelivery(endpointId: string, deliveryId: string): Promise<void> {
    this.webhookError.set(null);
    try {
      await this.api.post(`/workspaces/${this.workspaceId()}/webhooks/${endpointId}/deliveries/${deliveryId}/retry`, {});
      await this.loadWebhookDeliveries(endpointId);
    } catch (error) {
      this.webhookError.set(extractWorkspaceSettingsError(error));
    }
  }
}
