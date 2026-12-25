import { EmptyStateComponent } from "../../../shared/empty-state.component";
import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import { ApiSettingsService } from "./api-settings.service";
import { GlyphColorPipe } from "../../../shared/glyph-color";

@Component({
  selector: "k-workspace-settings-api",
  standalone: true,
  imports: [GlyphColorPipe, EmptyStateComponent, DocsLinkComponent, TooltipDirective],
  providers: [ApiSettingsService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./api.page.html",
})
export class WorkspaceSettingsApiPage {
  private readonly ctx = inject(WorkspaceSettingsContext);
  readonly settings = inject(ApiSettingsService);

  protected readonly pauseWebhookLabel = $localize`Pause webhook`;
  protected readonly enableWebhookLabel = $localize`Enable webhook`;
  protected readonly deliveringLabel = $localize`:Webhook delivery state:Delivering`;
  protected readonly queuedLabel = $localize`:Webhook delivery state:Queued`;

  protected copyWorkspaceIdLabel(): string {
    return this.settings.isStandalone() ? $localize`Copy board configuration ID` : $localize`Copy workspace ID`;
  }

  protected copyBoardIdLabel(boardName: string): string {
    return $localize`:Button aria-label:Copy ${boardName}:board: board ID`;
  }

  constructor() {
    this.ctx.selectedTab.set("api");
  }
}
