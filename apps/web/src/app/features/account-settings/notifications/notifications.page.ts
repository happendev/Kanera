import { EmptyStateComponent } from "../../../shared/empty-state.component";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { AutosaveStatusComponent } from "../../../shared/autosave-status.component";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { AccountSettingsContext } from "../account-settings.context";
import { NotificationsSettingsService } from "./notifications-settings.service";

@Component({
  selector: "k-account-settings-notifications",
  standalone: true,
  imports: [AutosaveStatusComponent, EmptyStateComponent, DocsLinkComponent],
  providers: [NotificationsSettingsService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./notifications.page.html",
  styleUrl: "./notifications.page.scss",
})
export class AccountSettingsNotificationsPage {
  private readonly ctx = inject(AccountSettingsContext);
  readonly settings = inject(NotificationsSettingsService);
  protected readonly savedTokenPlaceholder = $localize`:Placeholder for a token field that already has a saved value:Saved — leave blank to keep`;
  protected readonly optionalTokenPlaceholder = $localize`:Placeholder for the ntfy token field:Optional access token`;
  protected readonly requiredAppTokenPlaceholder = $localize`:Placeholder for the Gotify token field:Required app token`;

  protected toggleAllTypesLabel(channel: string): string {
    return $localize`:Checkbox label; channel is Email, Push, ntfy, Gotify or Webhook:Toggle all ${channel}:channel: notification types`;
  }

  protected typeViaChannelLabel(type: string, channel: string): string {
    return $localize`:Checkbox label, e.g. "Card assigned via Email":${type}:type: via ${channel}:channel:`;
  }

  constructor() {
    this.ctx.selectedTab.set("notifications");
  }
}
