import type { CdkDragDrop } from "@angular/cdk/drag-drop";
import { Injectable, inject, signal } from "@angular/core";
import type { WireChecklistTemplate } from "@kanera/shared/events";
import { ApiClient } from "../../../core/api/api.client";
import { byPosition } from "../../../shared/position-sort";
import { moveAnchorBody, reorderByIndex } from "../../../shared/reorder";
import { WorkspaceSettingsContext } from "../workspace-settings.context";

@Injectable()
export class TemplatesSettingsService {
  private readonly api = inject(ApiClient);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly templates = this.ctx.templates;
  readonly newTemplate = signal("");
  readonly editingTemplateId = signal<string | null>(null);
  readonly editingTemplateName = signal("");
  readonly expandedTemplateIds = signal<ReadonlySet<string>>(new Set());
  readonly newTemplateItem = signal<Record<string, string>>({});

  private sortTemplates(templates: WireChecklistTemplate[]): WireChecklistTemplate[] {
    return [...templates].sort(byPosition);
  }

  private replaceTemplate(template: WireChecklistTemplate): void {
    this.templates.update((ts) => ts.map((t) => (t.id === template.id ? template : t)));
  }

  isTemplateExpanded(id: string): boolean {
    return this.expandedTemplateIds().has(id);
  }

  toggleTemplateExpanded(id: string): void {
    this.expandedTemplateIds.update((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async addTemplate(e: Event): Promise<void> {
    e.preventDefault();
    const title = this.newTemplate().trim();
    if (!title) return;
    const template = await this.api.post<WireChecklistTemplate>(
      `/workspaces/${this.ctx.workspaceId()}/checklist-templates`,
      { title, items: [] },
    );
    this.templates.update((ts) => this.sortTemplates([...ts.filter((t) => t.id !== template.id), template]));
    this.newTemplate.set("");
    this.expandedTemplateIds.update((set) => new Set(set).add(template.id));
  }

  startEditTemplate(template: WireChecklistTemplate): void {
    this.editingTemplateId.set(template.id);
    this.editingTemplateName.set(template.title);
  }

  cancelEditTemplate(): void {
    this.editingTemplateId.set(null);
  }

  async saveTemplateName(id: string): Promise<void> {
    const title = this.editingTemplateName().trim();
    this.editingTemplateId.set(null);
    if (!title) return;
    const current = this.templates().find((t) => t.id === id);
    if (!current || title === current.title) return;
    const template = await this.api.patch<WireChecklistTemplate>(`/checklist-templates/${id}`, { title });
    this.replaceTemplate(template);
  }

  async deleteTemplate(id: string): Promise<void> {
    const template = this.templates().find((t) => t.id === id);
    if (!template) return;
    const index = this.templates().indexOf(template);
    this.ctx.deferDelete({
      message: $localize`:Undo toast:Template "${template.title}:template:" deleted.`,
      icon: "trash",
      hide: () => this.templates.update((ts) => ts.filter((t) => t.id !== id)),
      restore: () => this.templates.update((ts) => [...ts.slice(0, index), template, ...ts.slice(index)]),
      request: () => this.api.delete(`/checklist-templates/${id}`),
    });
  }

  newTemplateItemText(id: string): string {
    return this.newTemplateItem()[id] ?? "";
  }

  setNewTemplateItem(id: string, value: string): void {
    this.newTemplateItem.update((map) => ({ ...map, [id]: value }));
  }

  private async saveTemplateItemTexts(id: string, texts: string[]): Promise<void> {
    const items = texts.map((t) => t.trim()).filter(Boolean);
    const updated = await this.api.patch<WireChecklistTemplate>(`/checklist-templates/${id}`, { items });
    this.replaceTemplate(updated);
  }

  async addTemplateItem(e: Event, id: string): Promise<void> {
    e.preventDefault();
    const text = this.newTemplateItemText(id).trim();
    if (!text) return;
    const template = this.templates().find((t) => t.id === id);
    if (!template) return;
    this.setNewTemplateItem(id, "");
    await this.saveTemplateItemTexts(id, [...template.items.map((i) => i.text), text]);
  }

  updateTemplateItemText(id: string, index: number, value: string): void {
    this.templates.update((ts) =>
      ts.map((t) =>
        t.id === id
          ? { ...t, items: t.items.map((item, i) => (i === index ? { ...item, text: value } : item)) }
          : t,
      ),
    );
  }

  async saveTemplateItem(id: string): Promise<void> {
    const template = this.templates().find((t) => t.id === id);
    if (!template) return;
    await this.saveTemplateItemTexts(id, template.items.map((i) => i.text));
  }

  async removeTemplateItem(id: string, index: number): Promise<void> {
    const template = this.templates().find((t) => t.id === id);
    if (!template) return;
    await this.saveTemplateItemTexts(id, template.items.filter((_, i) => i !== index).map((i) => i.text));
  }

  async dropTemplateItem(event: CdkDragDrop<unknown>, id: string): Promise<void> {
    const template = this.templates().find((t) => t.id === id);
    if (!template) return;
    const move = reorderByIndex(template.items, event.previousIndex, event.currentIndex);
    if (!move) return;
    const { reordered } = move;
    this.replaceTemplate({ ...template, items: reordered });
    await this.saveTemplateItemTexts(id, reordered.map((i) => i.text));
  }

  async dropTemplate(event: CdkDragDrop<WireChecklistTemplate[]>): Promise<void> {
    const move = reorderByIndex(this.templates(), event.previousIndex, event.currentIndex);
    if (!move) return;
    const { moved, reordered } = move;
    this.templates.set(reordered);
    const body = moveAnchorBody(reordered, event.currentIndex, "beforeTemplateId", "afterTemplateId");
    const result = await this.api.post<{ id: string; position: string }>(`/checklist-templates/${moved.id}/move`, body);
    this.templates.update((ts) => this.sortTemplates(ts.map((t) => (t.id === result.id ? { ...t, position: result.position } : t))));
  }
}
