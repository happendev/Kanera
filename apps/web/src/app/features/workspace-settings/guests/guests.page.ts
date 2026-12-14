import { EmptyStateComponent } from "../../../shared/empty-state.component";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { AvatarComponent } from "../../../shared/avatar.component";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { GuestAccessSceneComponent } from "./guest-access-scene.component";
import { GuestsSettingsService } from "./guests-settings.service";

@Component({
  selector: "k-workspace-settings-guests",
  standalone: true,
  imports: [EmptyStateComponent, AvatarComponent, DocsLinkComponent, TooltipDirective, GuestAccessSceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [GuestsSettingsService],
  templateUrl: "./guests.page.html",
  styleUrl: "./guests.page.scss",
})
export class WorkspaceSettingsGuestsPage {
  private readonly ctx = inject(WorkspaceSettingsContext);
  readonly settings = inject(GuestsSettingsService);

  constructor() {
    this.ctx.selectedTab.set("guests");
  }
}
