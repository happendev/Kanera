import type {
  CreateWorkspaceTemplateInput,
  SavedWorkspaceTemplate,
  UpdateWorkspaceTemplateInput,
  Uuid,
  WorkspaceTemplate,
  WorkspaceTemplatePreview,
  WorkspaceTemplateSource,
  WorkspaceTemplateSummary,
} from "../types.js";
import type { CallOptions, ResourceContext } from "./base.js";

/**
 * The organisation's own workspace and board templates. Every call requires an organisation admin or
 * owner using a personal credential, and saving or reading one needs Pro on Kanera Cloud.
 *
 * ```ts
 * const { content, icon } = await kanera.workspaceTemplates.get(templateId);
 * await kanera.workspaces.create({ name: "Q4", icon, initialBoard: { name: "Q4" }, ...content });
 * ```
 */
export class WorkspaceTemplates {
  constructor(private readonly ctx: ResourceContext) {}

  list(options: CallOptions = {}): Promise<WorkspaceTemplateSummary[]> {
    return this.ctx.http.get<WorkspaceTemplateSummary[]>("/api/v1/workspace-templates", options);
  }

  /** A template with its content. */
  get(templateId: Uuid, options: CallOptions = {}): Promise<WorkspaceTemplate> {
    return this.ctx.http.get<WorkspaceTemplate>(`/api/v1/workspace-templates/${templateId}`, options);
  }

  /** What saving would include and leave out. Nothing is saved. */
  preview({ workspaceId, cardsFromBoardId }: WorkspaceTemplateSource, options: CallOptions = {}): Promise<WorkspaceTemplatePreview> {
    return this.ctx.http.get<WorkspaceTemplatePreview>(`/api/v1/workspaces/${workspaceId}/template-preview`, {
      ...options,
      query: { cardsFromBoardId: cardsFromBoardId ?? undefined },
    });
  }

  create(body: CreateWorkspaceTemplateInput, options: CallOptions = {}): Promise<SavedWorkspaceTemplate> {
    return this.ctx.http.post<SavedWorkspaceTemplate>("/api/v1/workspace-templates", body, options);
  }

  /** Overwrites the content and keeps the name, description and icon. */
  replaceContent(templateId: Uuid, body: WorkspaceTemplateSource, options: CallOptions = {}): Promise<SavedWorkspaceTemplate> {
    return this.ctx.http.put<SavedWorkspaceTemplate>(`/api/v1/workspace-templates/${templateId}/content`, body, options);
  }

  update(templateId: Uuid, body: UpdateWorkspaceTemplateInput, options: CallOptions = {}): Promise<WorkspaceTemplateSummary> {
    return this.ctx.http.patch<WorkspaceTemplateSummary>(`/api/v1/workspace-templates/${templateId}`, body, options);
  }

  /** Boards and workspaces already made from the template are not affected. */
  delete(templateId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/workspace-templates/${templateId}`, options);
  }
}
