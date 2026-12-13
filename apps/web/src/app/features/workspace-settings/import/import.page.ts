import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { DocsLinkComponent, type DocsPath } from "../../../shared/docs-link.component";
import { LogoComponent } from "../../../shared/logo.component";
import { TrelloImportPage, type ImportSource } from "../../import/trello-import.page";
import { WorkspaceSettingsContext } from "../workspace-settings.context";

interface SourceOption {
  id: ImportSource;
  /** The product's own logo, or a Tabler glyph when the source has no brand (CSV) or is Kanera. */
  logo: { kind: "image"; src: string } | { kind: "mono"; src: string } | { kind: "kanera" } | { kind: "icon"; icon: string };
  label: string;
  hint: string;
}

const LOGOS = "/assets/import-sources";

@Component({
  selector: "k-workspace-settings-import",
  standalone: true,
  imports: [DocsLinkComponent, LogoComponent, TrelloImportPage],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./import.page.html",
  styleUrl: "./import.page.scss",
})
export class WorkspaceSettingsImportPage {
  protected readonly settings = inject(WorkspaceSettingsContext);
  protected readonly source = signal<ImportSource>("trello");
  protected readonly docsPath = computed<DocsPath>(() => this.source() === "csv" || this.source() === "excel" ? "csv-import" : "trello-import");
  /**
   * A tile grid rather than the segmented switch: seven labelled sources overflow a phone-width
   * segment row, and each tile can say what it reads. Product names stay untranslated.
   */
  protected readonly sourceOptions: SourceOption[] = [
    { id: "trello", logo: { kind: "image", src: `${LOGOS}/trello.svg` }, label: "Trello", hint: $localize`:Import source hint:JSON export` },
    { id: "azure-devops", logo: { kind: "image", src: `${LOGOS}/azure-devops.svg` }, label: "Azure DevOps", hint: $localize`:Import source hint:Project or CSV export` },
    // GitHub's mark is single-colour; it is drawn as a mask so it follows the theme's text colour.
    { id: "github", logo: { kind: "mono", src: `${LOGOS}/github.svg` }, label: "GitHub", hint: $localize`:Import source hint:Project or TSV export` },
    { id: "clickup", logo: { kind: "image", src: `${LOGOS}/clickup.svg` }, label: "ClickUp", hint: $localize`:Import source hint:Lists or CSV export` },
    { id: "excel", logo: { kind: "image", src: `${LOGOS}/excel.svg` }, label: "Excel", hint: $localize`:Import source hint:.xlsx workbook` },
    { id: "csv", logo: { kind: "icon", icon: "file-type-csv" }, label: "CSV", hint: $localize`:Import source hint:Any spreadsheet tool` },
    { id: "kanera", logo: { kind: "kanera" }, label: "Kanera", hint: $localize`:Import source hint:Board JSON export` },
  ];

  constructor() {
    this.settings.selectedTab.set("import");
  }

  protected setSource(source: ImportSource) {
    this.source.set(source);
  }

  /** Arrow keys move between tiles, as in any radio group. */
  protected moveSource(event: KeyboardEvent, index: number) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + this.sourceOptions.length) % this.sourceOptions.length;
    this.source.set(this.sourceOptions[next]!.id);
    const group = (event.currentTarget as HTMLElement).parentElement;
    (group?.children[next] as HTMLElement | undefined)?.focus();
  }
}
