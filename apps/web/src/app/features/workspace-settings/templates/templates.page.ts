import { EmptyStateComponent } from "../../../shared/empty-state.component";
import { CdkDrag, CdkDragHandle, CdkDropList } from "@angular/cdk/drag-drop";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { AutofocusDirective } from "../../../shared/autofocus.directive";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { TemplatesSettingsService } from "./templates-settings.service";

@Component({
  selector: "k-workspace-settings-templates",
  standalone: true,
  imports: [EmptyStateComponent, AutofocusDirective, CdkDrag, CdkDragHandle, CdkDropList, DocsLinkComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [TemplatesSettingsService],
  templateUrl: "./templates.page.html",
})
export class WorkspaceSettingsTemplatesPage {
  private readonly ctx = inject(WorkspaceSettingsContext);
  readonly settings = inject(TemplatesSettingsService);

  protected readonly collapseLabel = $localize`Collapse template`;
  protected readonly expandLabel = $localize`Expand template`;

  constructor() {
    this.ctx.selectedTab.set("templates");
  }
}
