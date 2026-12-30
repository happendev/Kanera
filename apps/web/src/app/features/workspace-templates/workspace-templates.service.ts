import { computed, inject, Injectable } from "@angular/core";
import type {
  CreateWorkspaceTemplateBody,
  ReplaceWorkspaceTemplateContentBody,
  SavedWorkspaceTemplate,
  UpdateWorkspaceTemplateBody,
  WorkspaceTemplateDetail,
  WorkspaceTemplatePreview,
  WorkspaceTemplateSummary,
} from "@kanera/shared/dto";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";

/** The organisation's own templates. Nothing is cached: every dialog loads the current list. */
@Injectable({ providedIn: "root" })
export class WorkspaceTemplatesService {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);

  /** Whether to offer custom templates when creating. Without this only the built-in ones show. */
  readonly canUse = computed(() => this.auth.isOrgAdmin() && this.auth.customTemplatesAllowed());

  list(): Promise<WorkspaceTemplateSummary[]> {
    return this.api.get<WorkspaceTemplateSummary[]>("/workspace-templates");
  }

  /** For creation pickers, where a failed load must never get in the way of the built-in templates. */
  async listForPicker(): Promise<WorkspaceTemplateSummary[]> {
    return this.canUse() ? this.list().catch(() => []) : [];
  }

  get(id: string): Promise<WorkspaceTemplateDetail> {
    return this.api.get<WorkspaceTemplateDetail>(`/workspace-templates/${id}`);
  }

  preview({ workspaceId, cardsFromBoardId }: ReplaceWorkspaceTemplateContentBody): Promise<WorkspaceTemplatePreview> {
    const query = cardsFromBoardId ? `?cardsFromBoardId=${cardsFromBoardId}` : "";
    return this.api.get<WorkspaceTemplatePreview>(`/workspaces/${workspaceId}/template-preview${query}`);
  }

  create(body: Omit<CreateWorkspaceTemplateBody, "icon"> & { icon: string }): Promise<SavedWorkspaceTemplate> {
    return this.api.post<SavedWorkspaceTemplate>("/workspace-templates", body);
  }

  replace(id: string, body: ReplaceWorkspaceTemplateContentBody): Promise<SavedWorkspaceTemplate> {
    return this.api.put<SavedWorkspaceTemplate>(`/workspace-templates/${id}/content`, body);
  }

  update(id: string, body: UpdateWorkspaceTemplateBody): Promise<WorkspaceTemplateSummary> {
    return this.api.patch<WorkspaceTemplateSummary>(`/workspace-templates/${id}`, body);
  }

  delete(id: string): Promise<void> {
    return this.api.delete<void>(`/workspace-templates/${id}`);
  }
}
