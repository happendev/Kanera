import { EmptyStateComponent } from "../../../shared/empty-state.component";
import { CdkDrag, CdkDragHandle, CdkDropList } from "@angular/cdk/drag-drop";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { AutofocusDirective } from "../../../shared/autofocus.directive";
import { ColorPickerComponent } from "../../../shared/color-picker.component";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { LabelsSettingsService } from "./labels-settings.service";

@Component({
  selector: "k-workspace-settings-labels",
  standalone: true,
  imports: [EmptyStateComponent, AutofocusDirective, CdkDrag, CdkDragHandle, CdkDropList, ColorPickerComponent, DocsLinkComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [LabelsSettingsService],
  templateUrl: "./labels.page.html",
})
export class WorkspaceSettingsLabelsPage {
  private readonly ctx = inject(WorkspaceSettingsContext);
  readonly settings = inject(LabelsSettingsService);

  constructor() {
    this.ctx.selectedTab.set("labels");
  }
}
