import { EmptyStateComponent } from "../../../shared/empty-state.component";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { AvatarComponent } from "../../../shared/avatar.component";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { SearchFieldComponent } from "../../../shared/search-field.component";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { MembersSettingsService } from "./members-settings.service";

@Component({
  selector: "k-workspace-settings-members",
  standalone: true,
  imports: [EmptyStateComponent, AvatarComponent, DocsLinkComponent, SearchFieldComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [MembersSettingsService],
  templateUrl: "./members.page.html",
  styleUrl: "./members.page.scss",
})
export class WorkspaceSettingsMembersPage {
  private readonly ctx = inject(WorkspaceSettingsContext);
  readonly settings = inject(MembersSettingsService);

  protected readonly inheritedRoleHint = $localize`Inherited from organisation role`;

  protected noMatchText(query: string): string {
    return $localize`:Empty search result:Nothing matches “${query}:query:”.`;
  }

  constructor() {
    this.ctx.selectedTab.set("members");
  }
}
