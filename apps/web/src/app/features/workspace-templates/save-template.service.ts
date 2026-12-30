import { Dialog } from "@angular/cdk/dialog";
import { inject, Injectable } from "@angular/core";
import type { WorkspaceTemplateSummary } from "@kanera/shared/dto";
import { firstValueFrom } from "rxjs";
import type { UpgradeSource } from "../../core/analytics/analytics-events";
import { ApiClient } from "../../core/api/api.client";
import { extractApiOrFallback } from "../../core/api/api-error.util";
import { AuthService } from "../../core/auth/auth.service";
import { ToastService } from "../../shared/toast.service";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import type { SaveTemplateDialogData, TemplateSourceOption } from "./save-template.dialog";

type HomeSources = {
  groups: {
    workspace: { id: string; kind: string; name: string; icon: string | null };
    boards: { id: string; name: string; icon: string | null; disabledByPlan: boolean }[];
  }[];
};

export interface SaveTemplateOptions {
  /** Where the upgrade prompt was reached from. */
  source: UpgradeSource;
  /** Save this workspace's setup. Without it the person chooses one in the dialog. */
  workspaceId?: string;
  /** The board the person is on, offered first when including cards. */
  boardId?: string;
  /** Replace this template's content instead of saving a new one. */
  replace?: WorkspaceTemplateSummary;
}

/** Opens the save dialog from a board, its settings or the list of templates. */
@Injectable({ providedIn: "root" })
export class SaveTemplateService {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly dialog = inject(Dialog);
  private readonly toast = inject(ToastService);
  private readonly upgradePrompt = inject(UpgradePromptService);
  private opening = false;

  /**
   * Only organisation admins can save, and a template goes to the organisation being used, so a
   * workspace reached from another one cannot be saved. The API refuses both too.
   */
  canSave(workspaceClientId: string | null | undefined): boolean {
    const user = this.auth.user();
    return !!user && !!workspaceClientId && this.auth.isOrgAdmin() && workspaceClientId === (user.activeClientId ?? user.clientId);
  }

  /** Whether a template was saved. */
  async open({ source, workspaceId, boardId, replace }: SaveTemplateOptions): Promise<boolean> {
    if (this.opening) return false;
    this.opening = true;
    try {
      if (!this.auth.customTemplatesAllowed()) {
        await this.upgradePrompt.open({ reason: "template", source });
        return false;
      }
      const [all, { SaveTemplateDialogComponent }] = await Promise.all([this.loadSources(), import("./save-template.dialog")]);
      const sources = workspaceId ? all.filter((option) => option.workspaceId === workspaceId) : all;
      if (!sources.length) {
        this.toast.error($localize`Create a board or workspace first, then save it as a template.`);
        return false;
      }
      const data: SaveTemplateDialogData = { sources, ...(boardId && { cardsBoardId: boardId }), ...(replace && { replace }) };
      const ref = this.dialog.open<WorkspaceTemplateSummary>(SaveTemplateDialogComponent, { data, ariaLabelledBy: "save-template-title", maxWidth: "100vw" });
      this.opening = false;
      if (!(await firstValueFrom(ref.closed, { defaultValue: undefined }))) return false;
      this.toast.success($localize`:Toast after saving a template:Template saved`, "template");
      return true;
    } catch (error) {
      this.toast.error(extractApiOrFallback(error, $localize`Could not load your boards and workspaces.`));
      return false;
    } finally {
      this.opening = false;
    }
  }

  private async loadSources(): Promise<TemplateSourceOption[]> {
    const { groups } = await this.api.get<HomeSources>("/home/boards");
    return groups.flatMap(({ workspace, boards }) => {
      const open = boards.filter((board) => !board.disabledByPlan);
      if (workspace.kind !== "board") return [{ workspaceId: workspace.id, name: workspace.name, icon: workspace.icon, boards: open }];
      // A standalone board's backing workspace is never shown, so it goes by the board's own name.
      return open.slice(0, 1).map((board) => ({ workspaceId: workspace.id, name: board.name, icon: board.icon, boards: [board] }));
    });
  }
}
