import { DIALOG_DATA, DialogRef } from "@angular/cdk/dialog";
import { ChangeDetectionStrategy, Component, computed, inject, signal, type OnInit } from "@angular/core";
import { RouterLink } from "@angular/router";
import { WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import type { WorkspaceTemplatePreview, WorkspaceTemplateSummary } from "@kanera/shared/dto";
import { extractApiOrFallback } from "../../core/api/api-error.util";
import { DocsLinkComponent } from "../../shared/docs-link.component";
import { IconPickerComponent } from "../../shared/icon-picker.component";
import { describeOmissions, templateCountLabels } from "./template-wording";
import { WorkspaceTemplatesService } from "./workspace-templates.service";

/** A workspace or standalone board whose setup can be saved. */
export interface TemplateSourceOption {
  workspaceId: string;
  name: string;
  icon: string | null;
  boards: { id: string; name: string }[];
}

export interface SaveTemplateDialogData {
  /** One when opened from its settings; several when the person still has to choose. */
  sources: TemplateSourceOption[];
  /** Offered first when including cards. */
  cardsBoardId?: string;
  /** Set to replace this template's content rather than choosing between new and existing. */
  replace?: WorkspaceTemplateSummary;
}

const DESCRIPTION_MAX_LENGTH = 300;
const DEFAULT_ICON = "rocket";

/**
 * Saves a setup as a template. What the template will leave out is loaded and shown before Save is
 * available, so nobody finds out from a board they have already created.
 */
@Component({
  selector: "k-save-template-dialog",
  standalone: true,
  imports: [DocsLinkComponent, IconPickerComponent, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./save-template.dialog.html",
  styleUrl: "./save-template.dialog.scss",
})
export class SaveTemplateDialogComponent implements OnInit {
  private readonly templates = inject(WorkspaceTemplatesService);
  private readonly dialogRef = inject<DialogRef<WorkspaceTemplateSummary | undefined>>(DialogRef);
  readonly data = inject<SaveTemplateDialogData>(DIALOG_DATA);

  readonly nameMaxLength = WORKSPACE_ENTITY_NAME_MAX_LENGTH;
  readonly descriptionMaxLength = DESCRIPTION_MAX_LENGTH;
  readonly existing = signal<WorkspaceTemplateSummary[]>([]);
  readonly replaceId = signal(this.data.replace?.id ?? "");
  readonly source = signal(this.data.sources[0]!);
  readonly name = signal("");
  readonly description = signal("");
  readonly icon = signal(DEFAULT_ICON);
  readonly includeCards = signal(false);
  readonly cardsBoardId = signal("");
  readonly preview = signal<WorkspaceTemplatePreview | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  private previewRequest = 0;

  readonly counts = computed(() => templateCountLabels(this.preview()?.counts ?? { lists: 0, customFields: 0, labels: 0, checklistTemplates: 0, automations: 0, cards: 0 }));
  readonly leftOut = computed(() => describeOmissions(this.preview()?.leftOut ?? []));
  readonly canSave = computed(() => !this.busy() && !!this.preview() && (!!this.replaceId() || !!this.name().trim()));

  constructor() {
    this.useSource(this.data.sources[0]!);
  }

  ngOnInit(): void {
    void this.loadPreview();
    // Offered as "replace" targets. Saving a new template works without them.
    if (!this.data.replace) void this.templates.list().then((rows) => this.existing.set(rows)).catch(() => undefined);
  }

  private useSource(source: TemplateSourceOption): void {
    this.source.set(source);
    this.name.set(source.name.slice(0, this.nameMaxLength));
    this.icon.set(source.icon ?? DEFAULT_ICON);
    const board = source.boards.find(({ id }) => id === this.data.cardsBoardId) ?? source.boards[0];
    this.cardsBoardId.set(board?.id ?? "");
    if (!source.boards.length) this.includeCards.set(false);
  }

  selectSource(workspaceId: string): void {
    const source = this.data.sources.find((option) => option.workspaceId === workspaceId);
    if (!source) return;
    this.useSource(source);
    void this.loadPreview();
  }

  setIncludeCards(include: boolean): void {
    this.includeCards.set(include);
    void this.loadPreview();
  }

  selectCardsBoard(boardId: string): void {
    this.cardsBoardId.set(boardId);
    void this.loadPreview();
  }

  private selection() {
    return { workspaceId: this.source().workspaceId, cardsFromBoardId: this.includeCards() ? this.cardsBoardId() : null };
  }

  async loadPreview(): Promise<void> {
    // Switching source or cards quickly must not leave an earlier answer under the later choice.
    const request = ++this.previewRequest;
    this.preview.set(null);
    this.error.set(null);
    try {
      const preview = await this.templates.preview(this.selection());
      if (request === this.previewRequest) this.preview.set(preview);
    } catch (error) {
      if (request !== this.previewRequest) return;
      this.error.set(extractApiOrFallback(error, $localize`Could not check what this template will include.`));
    }
  }

  close(): void {
    this.dialogRef.close();
  }

  async save(): Promise<void> {
    if (!this.canSave()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const { template } = this.replaceId()
        ? await this.templates.replace(this.replaceId(), this.selection())
        : await this.templates.create({ ...this.selection(), name: this.name().trim(), description: this.description().trim(), icon: this.icon() });
      this.dialogRef.close(template);
    } catch (error) {
      this.error.set(extractApiOrFallback(error, $localize`Could not save the template.`));
    } finally {
      this.busy.set(false);
    }
  }
}
