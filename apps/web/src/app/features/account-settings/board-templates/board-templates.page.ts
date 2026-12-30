import { ChangeDetectionStrategy, Component, inject, signal, type OnInit } from "@angular/core";
import type { WorkspaceTemplateSummary } from "@kanera/shared/dto";
import { WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import { extractApiOrFallback } from "../../../core/api/api-error.util";
import { AuthService } from "../../../core/auth/auth.service";
import { ConfirmService } from "../../../shared/confirm.service";
import { formatDate } from "../../../shared/date-format";
import { DocsLinkComponent } from "../../../shared/docs-link.component";
import { EmptyStateComponent } from "../../../shared/empty-state.component";
import { IconPickerComponent } from "../../../shared/icon-picker.component";
import { TooltipDirective } from "../../../shared/tooltip.directive";
import { SaveTemplateService } from "../../workspace-templates/save-template.service";
import { templateCountLabels } from "../../workspace-templates/template-wording";
import { WorkspaceTemplatesService } from "../../workspace-templates/workspace-templates.service";
import { AccountSettingsContext } from "../account-settings.context";

/** Organisation → Board templates. Checklist templates belong to one workspace and live in its settings. */
@Component({
  selector: "k-account-settings-board-templates",
  standalone: true,
  imports: [DocsLinkComponent, EmptyStateComponent, IconPickerComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./board-templates.page.html",
  styleUrl: "./board-templates.page.scss",
})
export class AccountSettingsBoardTemplatesPage implements OnInit {
  private readonly confirm = inject(ConfirmService);
  private readonly saveTemplate = inject(SaveTemplateService);
  private readonly templatesApi = inject(WorkspaceTemplatesService);
  readonly allowed = inject(AuthService).customTemplatesAllowed;

  readonly nameMaxLength = WORKSPACE_ENTITY_NAME_MAX_LENGTH;
  readonly templates = signal<WorkspaceTemplateSummary[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly name = signal("");
  readonly description = signal("");
  readonly icon = signal("");

  constructor() {
    inject(AccountSettingsContext).selectedTab.set("board-templates");
  }

  ngOnInit(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this.templates.set(await this.templatesApi.list());
    } catch (error) {
      this.error.set(extractApiOrFallback(error, $localize`Could not load your templates.`));
    }
  }

  summary(template: WorkspaceTemplateSummary): string {
    return [...templateCountLabels(template.counts), $localize`:When a template was last changed; a date follows:Updated ${formatDate(template.updatedAt)}:date:`].join(" · ");
  }

  startEdit(template: WorkspaceTemplateSummary): void {
    this.error.set(null);
    this.editingId.set(template.id);
    this.name.set(template.name);
    this.description.set(template.description);
    this.icon.set(template.icon);
  }

  async saveEdit(id: string): Promise<void> {
    const name = this.name().trim();
    if (!name || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.templatesApi.update(id, { name, description: this.description().trim(), icon: this.icon() });
      this.editingId.set(null);
      await this.load();
    } catch (error) {
      this.error.set(extractApiOrFallback(error, $localize`Could not update the template.`));
    } finally {
      this.busy.set(false);
    }
  }

  async openSave(replace?: WorkspaceTemplateSummary): Promise<void> {
    this.error.set(null);
    if (await this.saveTemplate.open({ source: "account_settings", ...(replace && { replace }) })) await this.load();
  }

  async remove(template: WorkspaceTemplateSummary): Promise<void> {
    const confirmed = await this.confirm.open({
      title: $localize`:Confirmation title; a template name follows:Delete ${template.name}:name:?`,
      message: $localize`Boards and workspaces already made from this template are not affected.`,
      confirmLabel: $localize`:Confirm button:Delete template`,
      danger: true,
    });
    if (!confirmed) return;
    this.error.set(null);
    try {
      await this.templatesApi.delete(template.id);
      this.templates.update((rows) => rows?.filter((row) => row.id !== template.id) ?? null);
    } catch (error) {
      this.error.set(extractApiOrFallback(error, $localize`Could not delete the template.`));
    }
  }
}
