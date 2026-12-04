import { ChangeDetectionStrategy, Component, HostListener, computed, inject, input, signal } from "@angular/core";
import { SegmentedComponent, type SegmentedOption } from "../../shared/segmented.component";
import type { OnDestroy } from "@angular/core";
import { RouterLink } from "@angular/router";
import type { ColorToken } from "@kanera/shared/colors";
import type { AnalyzeCsvImportResponse, AnalyzeImportResponse, AnalyzeKaneraBoardImportResponse, CommitImportBody, CsvColumnMapping, CsvColumnTarget, CsvColumnsResponse, CsvImportIssues, CsvImportManifest, CsvImportPreview, CustomFieldTypeName, ImportAttachmentProgress, ImportResultSummary, KaneraBoardImportManifest, ServiceImportAnalysisProgress, ServiceImportContainersResponse, ServiceImportManifest, ServiceImportStatusResponse, StartServiceImportResponse, TrelloImportManifest, TrelloImportStatusResponse } from "@kanera/shared/dto";
import { CSV_SINGLE_TARGETS } from "@kanera/shared/dto/csv-import-targets";
import { CARD_LABEL_NAME_MAX_LENGTH, WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import type { WireCardLabel, WireCustomField } from "@kanera/shared/events";
import type { List, WorkspaceMember } from "@kanera/shared/schema";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AnalyticsService } from "../../core/analytics/analytics.service";
import { ToastService } from "../../shared/toast.service";
import { fileDragActiveSignal } from "../../shared/attachments/file-transfer";
import { ColorPickerComponent } from "../../shared/color-picker.component";
import { IconPickerComponent } from "../../shared/icon-picker.component";
import { ImportNavigationGuardService } from "./import-navigation-guard.service";
import { findMatchingImportMember } from "./import-member-mapping.util";
import { viewerTimeZone } from "../../shared/day-key.util";
import { appLocale } from "../../core/i18n/locale";
import { icu } from "../../core/i18n/icu";

type MemberRow = WorkspaceMember & { email: string; displayName: string; avatarUrl: string | null };
type Step = "upload" | "columns" | "lists" | "labels" | "fields" | "members" | "options" | "result";
type Action = "create" | "map" | "skip";
export type ImportSource = "trello" | "kanera" | "csv" | "excel" | "azure-devops" | "clickup" | "github";
type ServiceSource = Extract<ImportSource, "azure-devops" | "clickup" | "github">;
type ImportManifest = TrelloImportManifest | KaneraBoardImportManifest | CsvImportManifest | ServiceImportManifest;
type ListMapping = { action: Action; targetListId?: string; name: string; icon: string | null; color: ColorToken | null };
type LabelMapping = { action: Action; targetLabelId?: string; name: string; color: ColorToken | null };
type FieldMapping = { action: Action; targetFieldId?: string; name: string; type: CustomFieldTypeName; icon: string };
type CommitListMapping = CommitImportBody["lists"][string];
type CommitLabelMapping = CommitImportBody["labels"][string];
type CommitFieldMapping = CommitImportBody["customFields"][string];
type TrelloAuthConfig = { enabled: boolean; apiKey?: string };

const DEFAULT_STEPS: Step[] = ["upload", "lists", "labels", "fields", "members", "options", "result"];
const CSV_STEPS: Step[] = ["upload", "columns", "lists", "labels", "fields", "members", "options", "result"];
const columnName = (index: number) => $localize`:Fallback name for an unnamed CSV column:Column ${index + 1}:number:`;
const cappedName = (value: string, maxLength: number) => value.trim().slice(0, maxLength);
// Names for the detected CSV delimiter, shown as "Detected UTF-8 · comma delimiter."
const DELIMITER_NAMES: Record<string, string> = {
  ",": $localize`:CSV delimiter name, shown in "{name} delimiter":comma`,
  ";": $localize`:CSV delimiter name, shown in "{name} delimiter":semicolon`,
  "\t": $localize`:CSV delimiter name, shown in "{name} delimiter":tab`,
  "|": $localize`:CSV delimiter name, shown in "{name} delimiter":pipe`,
};
// Same wording as the column-target <option>s in the template.
const CSV_TARGET_LABELS: Record<(typeof CSV_SINGLE_TARGETS)[number], string> = {
  description: $localize`:CSV column target option:Description`,
  list: $localize`:CSV column target option:List / status`,
  dueDate: $localize`:CSV column target option:Due date`,
  startDate: $localize`:CSV column target option:Start date`,
  completed: $localize`:CSV column target option:Completed`,
  archived: $localize`:CSV column target option:Archived`,
  createdAt: $localize`:CSV column target option:Created at`,
  cardId: $localize`:CSV column target option:Card ID / group`,
};
const STEP_COPY: Record<Step, { title: string; description: string }> = {
  upload: {
    title: $localize`:Import wizard step title:Upload Export`,
    description: $localize`Choose a JSON export so Kanera can inspect the board before anything is created.`,
  },
  columns: {
    title: $localize`:Import wizard step title:Map Columns`,
    description: $localize`Tell Kanera what each CSV column means. Title is required; everything else is optional.`,
  },
  lists: {
    title: $localize`:Import wizard step title:Mapping Lists`,
    description: $localize`Lists are shared across every board in this workspace. Create new lists, reuse matching workspace lists, or skip lists and their cards.`,
  },
  labels: {
    title: $localize`:Import wizard step title:Mapping Labels`,
    description: $localize`Choose whether source labels become new workspace labels, reuse existing labels, or are left off imported cards.`,
  },
  fields: {
    title: $localize`:Import wizard step title:Mapping Custom Fields`,
    description: $localize`Custom fields are workspace-wide in Kanera, so mapped fields must use a compatible type before values can be imported.`,
  },
  members: {
    title: $localize`:Import wizard step title:Mapping Members`,
    description: $localize`Assign source members to workspace members. Unmapped members are imported as unassigned cards and attributed comments.`,
  },
  options: {
    title: $localize`:Import wizard step title:Review Options`,
    description: $localize`Name the new board and choose optional source data.`,
  },
  result: {
    title: $localize`:Import wizard step title:Import Complete`,
    description: $localize`The Trello board has been imported into a new Kanera board.`,
  },
};

const SOURCE_COPY: Record<ImportSource, { title: string; hint: string; upload: string; fileError: string; importComplete: string }> = {
  trello: {
    title: $localize`:Import panel heading:Trello import`,
    hint: $localize`Import a Trello JSON export into a new Kanera board.`,
    upload: $localize`Choose a Trello JSON export`,
    fileError: $localize`Choose a Trello JSON export first.`,
    importComplete: $localize`The Trello board has been imported into a new Kanera board.`,
  },
  kanera: {
    title: $localize`:Import panel heading:Kanera board import`,
    hint: $localize`Import a Kanera board JSON export into a new board in this workspace.`,
    upload: $localize`Choose a Kanera board JSON export`,
    fileError: $localize`Choose a Kanera board JSON export first.`,
    importComplete: $localize`The Kanera board has been imported into a new board.`,
  },
  csv: {
    title: $localize`:Import panel heading:CSV import`,
    hint: $localize`Import cards from a CSV file into a new Kanera board.`,
    upload: $localize`Choose a CSV file`,
    fileError: $localize`Choose a CSV file first.`,
    importComplete: $localize`The CSV rows have been imported into a new Kanera board.`,
  },
  excel: {
    title: $localize`:Import panel heading:Excel import`,
    hint: $localize`Import cards from an Excel workbook (.xlsx) into a new Kanera board.`,
    upload: $localize`Choose an Excel workbook`,
    fileError: $localize`Choose an Excel workbook first.`,
    importComplete: $localize`The spreadsheet rows have been imported into a new Kanera board.`,
  },
  "azure-devops": {
    title: $localize`:Import panel heading:Azure DevOps import`,
    hint: $localize`Import an Azure DevOps project's work items into a new Kanera board.`,
    upload: $localize`Choose a CSV file exported from an Azure DevOps query`,
    fileError: $localize`Choose a CSV file first.`,
    importComplete: $localize`The Azure DevOps work items have been imported into a new Kanera board.`,
  },
  clickup: {
    title: $localize`:Import panel heading:ClickUp import`,
    hint: $localize`Import ClickUp lists into a new Kanera board.`,
    upload: $localize`Choose a CSV or Excel file exported from ClickUp`,
    fileError: $localize`Choose a CSV file first.`,
    importComplete: $localize`The ClickUp tasks have been imported into a new Kanera board.`,
  },
  github: {
    title: $localize`:Import panel heading:GitHub import`,
    hint: $localize`Import a GitHub project's issues, pull requests and drafts into a new Kanera board.`,
    upload: $localize`Choose a TSV file exported from a GitHub project view`,
    fileError: $localize`Choose a TSV or CSV file first.`,
    importComplete: $localize`The GitHub project items have been imported into a new Kanera board.`,
  },
};

const SOURCE_NAMES: Record<ImportSource, string> = {
  trello: "Trello", kanera: "Kanera", csv: "CSV", excel: "Excel", "azure-devops": "Azure DevOps", clickup: "ClickUp", github: "GitHub",
};
const SERVICE_POLL_MS = 1_500;

@Component({
  selector: "k-trello-import",
  standalone: true,
  imports: [RouterLink, IconPickerComponent, ColorPickerComponent, SegmentedComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./trello-import.page.html",
  styleUrl: "./trello-import.page.scss",
})
export class TrelloImportPage implements OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly toasts = inject(ToastService);
  private readonly analytics = inject(AnalyticsService);
  private readonly importNavigationGuard = inject(ImportNavigationGuardService);
  private importStatusPollId: number | null = null;
  private importStatusPollBusy = false;

  readonly actionOptions: SegmentedOption<Action>[] = [
    { id: "create", label: $localize`:Import mapping choice - create a new item:Create` },
    { id: "map", label: $localize`:Import mapping choice - map to an existing item:Map` },
    { id: "skip", label: $localize`:Import mapping choice - do not import:Skip` },
  ];

  readonly workspaceId = input.required<string>();
  readonly standalone = input(false);
  readonly source = input<ImportSource>("trello");
  readonly lists = input<List[]>([]);
  readonly labels = input<WireCardLabel[]>([]);
  readonly fields = input<WireCustomField[]>([]);
  readonly members = input<MemberRow[]>([]);

  readonly step = signal<Step>("upload");
  readonly importId = signal<string | null>(null);
  readonly manifest = signal<ImportManifest | null>(null);
  readonly fileName = signal<string | null>(null);
  readonly selectedFile = signal<File | null>(null);
  readonly uploadDragActive = fileDragActiveSignal();
  readonly boardName = signal("");
  readonly boardIcon = signal("layout-kanban");
  readonly boardIconColor = signal<ColorToken | null>(null);
  readonly listMappings = signal<Record<string, ListMapping>>({});
  readonly labelMappings = signal<Record<string, LabelMapping>>({});
  readonly fieldMappings = signal<Record<string, FieldMapping>>({});
  readonly memberMappings = signal<Record<string, string | null>>({});
  readonly includeArchived = signal(false);
  readonly importComments = signal(true);
  readonly importCustomFields = signal(true);
  readonly busy = signal(false);
  readonly slowImport = signal(false);
  readonly error = signal<string | null>(null);
  readonly result = signal<ImportResultSummary | null>(null);
  readonly trelloAuthConfig = signal<TrelloAuthConfig>({ enabled: false });
  readonly trelloToken = signal<string | null>(null);
  readonly attachmentProgress = signal<ImportAttachmentProgress | null>(null);
  readonly csvPreview = signal<CsvImportPreview | null>(null);
  readonly csvDelimiterName = computed(() => {
    const delimiter = this.csvPreview()?.delimiter ?? "";
    return DELIMITER_NAMES[delimiter] ?? `"${delimiter}"`;
  });
  readonly csvMapping = signal<CsvColumnMapping | null>(null);
  readonly csvIssues = signal<CsvImportIssues | null>(null);
  /** Azure DevOps, ClickUp and GitHub read live with a token, or from their export like any table. */
  readonly serviceMode = signal<"connect" | "file">("connect");
  readonly serviceOrganization = signal("");
  /** Held in memory only: sent to list and analyse, and again on commit to copy attachments. */
  readonly serviceToken = signal("");
  readonly serviceAccount = signal<ServiceImportContainersResponse | null>(null);
  readonly serviceSelection = signal<string[]>([]);
  readonly serviceFilter = signal("");
  readonly serviceIncludeComments = signal(true);
  readonly serviceAnalysis = signal<ServiceImportAnalysisProgress | null>(null);
  private destroyed = false;
  readonly isService = computed(() => this.source() === "azure-devops" || this.source() === "clickup" || this.source() === "github");
  readonly isConnect = computed(() => this.isService() && this.serviceMode() === "connect");
  /** Rows from a file (CSV, Excel, or a service's export) go through column mapping first. */
  readonly isTable = computed(() => this.source() === "csv" || this.source() === "excel" || (this.isService() && this.serviceMode() === "file"));
  readonly serviceModeOptions = computed<SegmentedOption<"connect" | "file">[]>(() => [
    { id: "connect", icon: "plug-connected", label: $localize`:Import mode - read directly from the service with a token:Connect account` },
    {
      id: "file",
      icon: "file-upload",
      // GitHub project views export as tab-separated values rather than CSV.
      label: this.source() === "github" ? $localize`:Import mode - upload the GitHub project view export:Upload TSV export` : $localize`:Import mode - upload the service's CSV export:Upload CSV export`,
    },
  ]);
  readonly filterProjectsPlaceholder = $localize`:Search placeholder for Azure DevOps projects:Filter projects`;
  readonly filterListsPlaceholder = $localize`:Search placeholder for ClickUp lists:Filter lists`;
  /** A service's file mode takes either format, since both offer CSV and Excel exports. */
  readonly fileAccept = computed(() => {
    const xlsx = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (this.source() === "excel") return xlsx;
    // Tab-separated files share the CSV pipeline; the parser detects the delimiter.
    const table = ".csv,.tsv,text/csv,text/tab-separated-values,text/plain";
    if (this.source() === "csv" || this.source() === "github") return table;
    if (this.isService()) return `${table},${xlsx}`;
    return ".json,application/json";
  });
  readonly fileIcon = computed(() => {
    if (this.source() === "excel" || /\.xlsx$/i.test(this.fileName() ?? "")) return "file-type-xls";
    return this.isTable() ? "file-type-csv" : "file-type-json";
  });
  readonly serviceContainers = computed(() => {
    const filter = this.serviceFilter().trim().toLocaleLowerCase();
    const containers = this.serviceAccount()?.containers ?? [];
    return filter ? containers.filter((container) => `${container.path ?? ""} ${container.name}`.toLocaleLowerCase().includes(filter)) : containers;
  });
  readonly serviceSelectionLimit = computed(() => this.source() === "clickup" ? 25 : 1);
  readonly serviceAnalysisPct = computed(() => {
    const progress = this.serviceAnalysis();
    return progress && progress.total > 0 ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0;
  });
  readonly serviceAnalysisTitle = computed(() => {
    const progress = this.serviceAnalysis();
    if (!progress) return $localize`:Import progress heading:Connecting`;
    if (progress.phase === "attachments") return icu($localize`:Import progress heading:{count, plural, other {Reading attachments - # of {total}}}`, { count: progress.processed, total: progress.total });
    if (progress.phase === "comments") return icu($localize`:Import progress heading:{count, plural, other {Reading comments - # of {total}}}`, { count: progress.processed, total: progress.total });
    if (progress.phase === "building") return $localize`:Import progress heading:Preparing the import`;
    if (this.source() === "github") return icu($localize`:Import progress heading:{count, plural, other {Reading project items - # of {total}}}`, { count: progress.processed, total: progress.total });
    return this.source() === "azure-devops"
      ? icu($localize`:Import progress heading:{count, plural, other {Reading work items - # of {total}}}`, { count: progress.processed, total: progress.total })
      : icu($localize`:Import progress heading:{count, plural, other {Reading tasks - # so far}}`, { count: progress.processed });
  });
  private readonly analyzedMembers = signal<MemberRow[]>([]);
  /** Serialized column mapping last accepted by the server; unchanged mappings skip re-initialising workspace mappings. */
  private appliedCsvMappingJson: string | null = null;

  readonly steps = computed(() => this.isTable() ? CSV_STEPS : DEFAULT_STEPS);
  readonly workspaceEntityNameMaxLength = WORKSPACE_ENTITY_NAME_MAX_LENGTH;
  readonly labelNameMaxLength = CARD_LABEL_NAME_MAX_LENGTH;
  readonly sourceCopy = computed(() => {
    const copy = SOURCE_COPY[this.source()];
    if (!this.standalone()) return copy;
    const sourceName = SOURCE_NAMES[this.source()];
    const fromFile = this.source() === "csv" || this.source() === "excel";
    return {
      ...copy,
      hint: this.source() === "csv"
        ? $localize`Import cards from a CSV file into this board. Existing cards and board settings remain.`
        : this.source() === "excel"
          ? $localize`Import cards from an Excel workbook into this board. Existing cards and board settings remain.`
          : this.isService()
            ? $localize`Import ${sourceName}:source: work into this board. Existing cards and board settings remain.`
            : $localize`Import a ${sourceName}:source: board JSON export into this board. Existing cards and board settings remain.`,
      importComplete: fromFile ? $localize`The CSV rows have been imported into this board.` : $localize`The ${sourceName}:source: board has been imported into this board.`,
    };
  });
  /** The attachment line of the review summary; Trello and Kanera exports lead with the count. */
  readonly attachmentSummary = computed(() => {
    const manifest = this.manifest();
    const count = manifest ? manifest.counts.linkAttachments + manifest.counts.uploadedAttachments : 0;
    if (this.source() === "excel" || (this.isService() && this.serviceMode() === "file")) return $localize`attachments are not imported from spreadsheets`;
    if (this.isService()) return icu($localize`:Import summary line:{count, plural, other {# attachments will be copied when possible}}`, { count });
    switch (this.source()) {
      case "csv": return $localize`attachments are not imported from CSV`;
      case "kanera": return icu($localize`:Import summary line:{count, plural, other {# attachments will be copied when possible}}`, { count });
      default: return icu($localize`:Import summary line:{count, plural, other {# attachment links will be preserved}}`, { count });
    }
  });
  readonly copy = {
    chooseBoardList: $localize`:Select placeholder:Choose a board list`,
    chooseWorkspaceList: $localize`:Select placeholder:Choose a workspace list`,
    chooseBoardLabel: $localize`:Select placeholder:Choose a board label`,
    chooseWorkspaceLabel: $localize`:Select placeholder:Choose a workspace label`,
    chooseBoardField: $localize`:Select placeholder:Choose a board field`,
    chooseWorkspaceField: $localize`:Select placeholder:Choose a workspace field`,
    unnamedLabel: $localize`:Shown for a source label without a name:Unnamed label`,
    noSourceColor: $localize`:Shown for a source label without a colour:No source color`,
    noUsername: $localize`:Shown for a source member without a username:No username`,
  };
  private readonly megabytes = new Intl.NumberFormat(appLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  fileSizeMb(bytes: number): string {
    return this.megabytes.format(bytes / 1024 / 1024);
  }
  readonly stepIndex = computed(() => this.steps().indexOf(this.step()));
  readonly stepTitle = computed(() => {
    const title = this.step() === "upload" && this.isConnect() ? $localize`:Import wizard step title:Connect Account` : STEP_COPY[this.step()].title;
    return $localize`:Import wizard heading, e.g. "Step 2 - Mapping Lists":Step ${this.stepIndex() + 1}:number: - ${title}:title:`;
  });
  readonly stepDescription = computed(() => {
    if (this.step() === "result") return this.sourceCopy().importComplete;
    if (this.step() === "upload" && this.isConnect()) {
      return this.source() !== "clickup"
        ? $localize`Connect with a personal access token, then choose the project to import. Kanera reads it once and does not keep the token.`
        : $localize`Connect with a personal API token, then choose the lists to import. Kanera reads them once and does not keep the token.`;
    }
    if (this.step() === "upload" && this.source() === "excel") return $localize`Choose an Excel workbook so Kanera can inspect its columns before anything is created.`;
    if (!this.standalone()) {
      if (this.step() === "upload" && this.isTable()) return $localize`Choose a CSV file so Kanera can inspect its columns before anything is created.`;
      return STEP_COPY[this.step()].description;
    }
    switch (this.step()) {
      case "upload": return this.isTable() ? $localize`Choose a CSV file so Kanera can inspect it before adding anything to this board.` : $localize`Choose a JSON export so Kanera can inspect it before adding anything to this board.`;
      case "columns": return $localize`Tell Kanera what each CSV column means before mapping workspace data.`;
      case "lists": return $localize`Create new board lists, reuse matching lists, or skip lists and their cards.`;
      case "labels": return $localize`Choose whether source labels become new board labels, reuse existing labels, or are left off imported cards.`;
      case "fields": return $localize`Create or reuse compatible custom fields before their values are imported into this board.`;
      case "members": return $localize`Assign source members to people with access to this board. Unmapped cards stay unassigned.`;
      case "options": return $localize`Review optional source data before adding cards to this board.`;
      case "result": return this.sourceCopy().importComplete;
    }
  });
  readonly skippedCardCount = computed(() => {
    const manifest = this.manifest();
    if (!manifest) return 0;
    const mappings = this.listMappings();
    return manifest.lists.reduce((sum, list) => sum + (mappings[list.id]?.action === "skip" ? list.cardCount : 0), 0);
  });
  readonly incompatibleFieldMaps = computed(() => {
    const mappings = this.fieldMappings();
    return this.manifest()?.customFields.filter((field) => {
      const mapping = mappings[field.id];
      if (!mapping || mapping.action !== "map") return false;
      const target = this.fields().find((candidate) => candidate.id === mapping.targetFieldId);
      return !!target && target.type !== field.suggestedType;
    }) ?? [];
  });
  readonly hasTrelloUploadedAttachments = computed(() => (this.manifest()?.counts.uploadedAttachments ?? 0) > 0);
  readonly canConnectTrello = computed(() => this.source() === "trello" && this.hasTrelloUploadedAttachments() && this.trelloAuthConfig().enabled && !!this.trelloAuthConfig().apiKey);
  readonly trelloAttachmentCopyEnabled = computed(() => this.canConnectTrello() && !!this.trelloToken());
  readonly attachmentProgressPct = computed(() => {
    const progress = this.attachmentProgress();
    return progress && progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0;
  });
  readonly attachmentProgressTitle = computed(() => this.attachmentProgress()?.phase === "finalizing" ? $localize`:Import progress heading:Finalizing imported cards` : $localize`:Import progress heading:Copying Trello uploaded files`);
  readonly csvColumnNames = computed(() => {
    const preview = this.csvPreview();
    const mapping = this.csvMapping();
    if (!preview || !mapping) return [];
    return preview.columns.map((column) => mapping.hasHeaderRow ? preview.firstRows[0]?.[column.index]?.trim() || columnName(column.index) : columnName(column.index));
  });
  readonly csvAmbiguousDates = computed(() => (this.csvIssues()?.ambiguousDateColumns.length ?? 0) > 0);
  readonly csvMappingErrors = computed(() => {
    const mapping = this.csvMapping();
    if (!mapping) return [$localize`Choose how the CSV columns should be imported.`];
    const entries = Object.values(mapping.columns);
    const errors: string[] = [];
    if (!entries.some((entry) => entry.target === "title")) errors.push($localize`Choose at least one Title column.`);
    for (const target of CSV_SINGLE_TARGETS) {
      if (entries.filter((entry) => entry.target === target).length > 1) errors.push($localize`:CSV mapping error; target is a column target name such as "Due date":Only one ${CSV_TARGET_LABELS[target]}:target: column can be mapped.`);
    }
    const names = new Set<string>();
    for (const entry of entries) {
      if (entry.target !== "customField") continue;
      const name = entry.name.trim().toLocaleLowerCase();
      if (!name) errors.push($localize`Every custom field needs a name.`);
      else if (names.has(name)) errors.push($localize`Custom field names must be unique: ${entry.name}:name:.`);
      names.add(name);
    }
    return errors;
  });

  ngOnDestroy(): void {
    this.destroyed = true;
    this.stopImportStatusPolling();
    this.importNavigationGuard.setImportRunning(false);
  }

  @HostListener("window:beforeunload", ["$event"])
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!this.busy()) return;
    event.preventDefault();
  }

  async analyze(event: Event) {
    event.preventDefault();
    const file = this.selectedFile();
    if (!file) {
      this.error.set(this.sourceCopy().fileError);
      return;
    }
    const form = new FormData();
    form.set("file", file);
    this.analytics.track("import_started", { import_source: this.source() });
    this.busy.set(true);
    this.importNavigationGuard.setImportRunning(true);
    this.slowImport.set(false);
    this.error.set(null);
    try {
      // Excel workbooks and service CSV exports share the CSV pipeline; the server tells them apart.
      const endpoint = this.source() === "kanera" ? "kanera-board" : this.isTable() ? "csv" : this.source();
      const response = await this.api.request<AnalyzeImportResponse | AnalyzeKaneraBoardImportResponse | AnalyzeCsvImportResponse>(`/workspaces/${this.workspaceId()}/imports/${endpoint}/analyze`, {
        method: "POST",
        body: form,
      });
      this.fileName.set(file.name);
      this.importId.set(response.importId);
      this.manifest.set(response.manifest);
      this.boardName.set(cappedName(response.manifest.board.name, WORKSPACE_ENTITY_NAME_MAX_LENGTH));
      this.boardIcon.set("icon" in response.manifest.board ? response.manifest.board.icon ?? "layout-kanban" : "layout-kanban");
      this.boardIconColor.set("iconColor" in response.manifest.board ? response.manifest.board.iconColor ?? null : null);
      this.includeArchived.set(this.source() !== "trello");
      this.serviceToken.set("");
      this.trelloToken.set(null);
      this.attachmentProgress.set(null);
      if (this.source() === "trello" && response.manifest.counts.uploadedAttachments > 0) {
        this.trelloAuthConfig.set(await this.api.get<TrelloAuthConfig>("/imports/trello/auth-config"));
      } else {
        this.trelloAuthConfig.set({ enabled: false });
      }
      const members = await this.loadMembers();
      if (this.isTable() && "preview" in response) {
        this.applyCsvAnalysis(response);
        this.step.set("columns");
      } else {
        this.csvPreview.set(null);
        this.csvMapping.set(null);
        this.csvIssues.set(null);
        this.initializeMappings(response.manifest, members);
        this.step.set("lists");
      }
    } catch (error) {
      this.error.set(this.describeError(error));
    } finally {
      this.busy.set(false);
      this.slowImport.set(false);
    }
  }

  private async loadMembers(): Promise<MemberRow[]> {
    const members = this.members().length
      ? this.members()
      : await this.api.get<MemberRow[]>(`/workspaces/${this.workspaceId()}/members`);
    this.analyzedMembers.set(members);
    return members;
  }

  private applyCsvAnalysis(response: AnalyzeCsvImportResponse) {
    this.importId.set(response.importId);
    this.manifest.set(response.manifest);
    this.csvPreview.set(response.preview);
    this.csvIssues.set(response.issues);
    this.appliedCsvMappingJson = null;
    this.csvMapping.set({
      ...response.preview.suggestedMapping,
      timezone: viewerTimeZone(),
      dateOrder: response.issues.ambiguousDateColumns.length
        // Only a starting guess for ambiguous dates (the user confirms it on this step). The
        // interface language is the viewer's explicit choice between US and UK English and
        // falls back to the browser language, so it is the better signal for how they write dates.
        ? appLocale() === "en-US" ? "mdy" : "dmy"
        : "auto",
    });
  }

  /** Re-reads the uploaded workbook from another worksheet; that sheet's columns are mapped afresh. */
  async switchSheet(sheet: string) {
    const importId = this.importId();
    if (!importId || sheet === this.csvPreview()?.sheetName) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      this.applyCsvAnalysis(await this.api.request<AnalyzeCsvImportResponse>(`/imports/csv/${importId}/sheet`, { method: "POST", body: JSON.stringify({ sheet }) }));
    } catch (error) {
      this.error.set(this.describeError(error));
    } finally {
      this.busy.set(false);
    }
  }

  setServiceMode(mode: "connect" | "file") {
    this.serviceMode.set(mode);
    this.error.set(null);
  }

  async connectService(event: Event) {
    event.preventDefault();
    const source = this.source() as ServiceSource;
    const token = this.serviceToken().trim();
    if (!token || (source === "azure-devops" && !this.serviceOrganization().trim())) {
      this.error.set(source === "azure-devops" ? $localize`Enter your organization and a personal access token.` : source === "github" ? $localize`Enter a GitHub personal access token.` : $localize`Enter a ClickUp API token.`);
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const path = source === "azure-devops" ? "azure-devops/projects" : source === "github" ? "github/projects" : "clickup/lists";
      const body = source === "azure-devops" ? { organization: this.serviceOrganization().trim(), token } : { token };
      const account = await this.api.request<ServiceImportContainersResponse>(`/workspaces/${this.workspaceId()}/imports/${path}`, { method: "POST", body: JSON.stringify(body) });
      this.serviceAccount.set(account);
      this.serviceSelection.set(account.containers.length === 1 ? [account.containers[0]!.id] : []);
      this.serviceFilter.set("");
    } catch (error) {
      this.error.set(this.describeError(error));
    } finally {
      this.busy.set(false);
    }
  }

  disconnectService() {
    this.serviceAccount.set(null);
    this.serviceSelection.set([]);
    this.serviceToken.set("");
    this.error.set(null);
  }

  toggleServiceContainer(id: string, checked: boolean) {
    if (this.serviceSelectionLimit() === 1) {
      this.serviceSelection.set(checked ? [id] : []);
      return;
    }
    this.serviceSelection.update((selected) => checked
      ? selected.includes(id) || selected.length >= this.serviceSelectionLimit() ? selected : [...selected, id]
      : selected.filter((entry) => entry !== id));
  }

  async analyzeService() {
    const source = this.source() as ServiceSource;
    const selection = this.serviceSelection();
    if (!selection.length) {
      this.error.set(source === "clickup" ? $localize`Choose at least one list to import.` : $localize`Choose a project to import.`);
      return;
    }
    this.analytics.track("import_started", { import_source: source });
    this.busy.set(true);
    this.importNavigationGuard.setImportRunning(true);
    this.error.set(null);
    this.serviceAnalysis.set(null);
    try {
      const options = { token: this.serviceToken().trim(), includeComments: this.serviceIncludeComments(), timezone: viewerTimeZone() };
      const body = source === "azure-devops"
        ? { ...options, organization: this.serviceOrganization().trim(), projectId: selection[0] }
        : source === "github" ? { ...options, projectId: selection[0] } : { ...options, listIds: selection };
      const { importId } = await this.api.request<StartServiceImportResponse>(`/workspaces/${this.workspaceId()}/imports/${source}/analyze`, { method: "POST", body: JSON.stringify(body) });
      // Reading a large project is rate-limited by the service and can take minutes, so the server
      // works in the background and this polls its progress.
      let status: ServiceImportStatusResponse;
      for (;;) {
        status = await this.api.get<ServiceImportStatusResponse>(`/imports/service/${importId}`);
        this.serviceAnalysis.set(status.analysis);
        if (status.status !== "analyzing" || this.destroyed) break;
        await new Promise((resolve) => window.setTimeout(resolve, SERVICE_POLL_MS));
      }
      if (this.destroyed) return;
      if (status.status !== "ready" || !status.manifest) throw new Error(status.error ?? $localize`Import failed. Try again.`);
      const manifest = status.manifest;
      this.importId.set(importId);
      this.manifest.set(manifest);
      this.fileName.set(status.sourceName);
      this.boardName.set(cappedName(manifest.board.name, WORKSPACE_ENTITY_NAME_MAX_LENGTH));
      this.boardIcon.set("layout-kanban");
      this.boardIconColor.set(null);
      this.includeArchived.set(false);
      this.attachmentProgress.set(null);
      this.csvPreview.set(null);
      this.csvMapping.set(null);
      this.csvIssues.set(null);
      this.initializeMappings(manifest, await this.loadMembers());
      this.step.set("lists");
    } catch (error) {
      this.error.set(this.describeError(error));
    } finally {
      this.busy.set(false);
      this.serviceAnalysis.set(null);
      this.importNavigationGuard.setImportRunning(false);
    }
  }

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.setSelectedFile(input.files?.[0] ?? null);
  }

  onUploadDragEnter(event: DragEvent) {
    if (!this.eventHasFiles(event)) return;
    event.preventDefault();
    this.uploadDragActive.set(true);
  }

  onUploadDragOver(event: DragEvent) {
    if (!this.eventHasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    this.uploadDragActive.set(true);
  }

  onUploadDragLeave(event: DragEvent) {
    event.preventDefault();
    const current = event.currentTarget as HTMLElement | null;
    if (!current?.contains(event.relatedTarget as Node | null)) this.uploadDragActive.set(false);
  }

  onUploadDrop(event: DragEvent) {
    if (!this.eventHasFiles(event)) return;
    event.preventDefault();
    this.uploadDragActive.set(false);
    this.setSelectedFile(event.dataTransfer?.files?.[0] ?? null);
  }

  async next() {
    if (this.step() === "columns") {
      await this.applyColumns();
      return;
    }
    const index = this.stepIndex();
    const steps = this.steps();
    if (index >= 0 && index < steps.length - 2) this.step.set(steps[index + 1]!);
  }

  previous() {
    const index = this.stepIndex();
    const steps = this.steps();
    if (index > 1) this.step.set(steps[index - 1]!);
    else this.step.set("upload");
  }

  csvSamples(index: number): string[] {
    const preview = this.csvPreview();
    const mapping = this.csvMapping();
    if (!preview || !mapping) return [];
    const rows = mapping.hasHeaderRow ? preview.firstRows.slice(1) : preview.firstRows;
    return rows.map((row) => row[index]?.trim() ?? "").filter(Boolean).slice(0, 3);
  }

  setCsvColumnTarget(index: number, target: CsvColumnTarget["target"]): void {
    const mapping = this.csvMapping();
    if (!mapping) return;
    const current = mapping.columns[String(index)];
    const next: CsvColumnTarget = target === "customField"
      ? current?.target === "customField" ? current : { target, name: cappedName(this.csvColumnNames()[index] ?? columnName(index), WORKSPACE_ENTITY_NAME_MAX_LENGTH), type: "text" }
      : { target };
    this.csvMapping.set({ ...mapping, columns: { ...mapping.columns, [String(index)]: next } });
  }

  updateCsvCustomField(index: number, patch: Partial<Extract<CsvColumnTarget, { target: "customField" }>>): void {
    const mapping = this.csvMapping();
    const current = mapping?.columns[String(index)];
    if (!mapping || current?.target !== "customField") return;
    this.csvMapping.set({ ...mapping, columns: { ...mapping.columns, [String(index)]: { ...current, ...patch, target: "customField" } } });
  }

  setCsvOption(patch: Partial<Pick<CsvColumnMapping, "hasHeaderRow" | "multiValueDelimiter" | "dateOrder">>): void {
    const mapping = this.csvMapping();
    if (mapping) this.csvMapping.set({ ...mapping, ...patch });
  }

  async applyColumns(): Promise<void> {
    const importId = this.importId();
    const mapping = this.csvMapping();
    if (!importId || !mapping || this.csvMappingErrors().length) return;
    const mappingJson = JSON.stringify(mapping);
    // Going Back to Columns and forward again without changes must not wipe the user's list,
    // label, field and member decisions, which initializeMappings rebuilds from defaults.
    if (mappingJson === this.appliedCsvMappingJson) {
      this.step.set("lists");
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const response = await this.api.request<CsvColumnsResponse>(`/imports/csv/${importId}/columns`, { method: "POST", body: mappingJson });
      this.manifest.set(response.manifest);
      this.csvIssues.set(response.issues);
      this.initializeMappings(response.manifest, this.analyzedMembers());
      this.appliedCsvMappingJson = mappingJson;
      this.step.set("lists");
    } catch (error) {
      this.error.set(this.describeError(error));
    } finally {
      this.busy.set(false);
    }
  }

  setListAction(id: string, action: Action) {
    this.listMappings.update((all) => ({ ...all, [id]: { ...all[id]!, action } }));
  }

  updateList(id: string, patch: Partial<ListMapping>) {
    this.listMappings.update((all) => ({ ...all, [id]: { ...all[id]!, ...patch } }));
  }

  setLabelAction(id: string, action: Action) {
    this.labelMappings.update((all) => ({ ...all, [id]: { ...all[id]!, action } }));
  }

  updateLabel(id: string, patch: Partial<LabelMapping>) {
    this.labelMappings.update((all) => ({ ...all, [id]: { ...all[id]!, ...patch } }));
  }

  setFieldAction(id: string, action: Action) {
    this.fieldMappings.update((all) => ({ ...all, [id]: { ...all[id]!, action } }));
  }

  updateField(id: string, patch: Partial<FieldMapping>) {
    this.fieldMappings.update((all) => ({ ...all, [id]: { ...all[id]!, ...patch } }));
  }

  updateMember(id: string, userId: string) {
    this.memberMappings.update((all) => ({ ...all, [id]: userId || null }));
  }

  async commit() {
    const importId = this.importId();
    const manifest = this.manifest();
    if (!importId || !manifest) return;
    if (!this.standalone() && !this.boardName().trim()) {
      this.error.set($localize`Enter a board name before importing.`);
      return;
    }
    const incompatible = this.incompatibleFieldMaps();
    if (incompatible.length) {
      this.error.set($localize`Mapped custom fields must use compatible field types.`);
      this.step.set("fields");
      return;
    }
    if (this.canConnectTrello() && !this.trelloToken()) {
      await this.connectTrello();
      if (!this.trelloToken()) return;
    }
    this.busy.set(true);
    this.importNavigationGuard.setImportRunning(true);
    this.slowImport.set(false);
    this.attachmentProgress.set(this.trelloAttachmentCopyEnabled() ? { phase: "attachments", total: this.manifest()?.counts.uploadedAttachments ?? 0, processed: 0, imported: 0, skipped: 0 } : null);
    this.error.set(null);
    const slowTimer = window.setTimeout(() => {
      if (this.busy()) this.slowImport.set(true);
    }, 30_000);
    try {
      if (this.source() === "trello" && this.trelloAttachmentCopyEnabled()) this.startImportStatusPolling(importId);
      await this.toasts.promise(async () => {
        try {
          const body = this.buildCommitBody();
          const endpoint = this.source() === "kanera"
            ? `/imports/kanera-board/${importId}/commit`
            : this.isTable() ? `/imports/csv/${importId}/commit`
              : this.isService() ? `/imports/service/${importId}/commit` : `/imports/${importId}/commit`;
          const headers = new Headers();
          if (this.source() === "trello" && this.trelloToken()) headers.set("X-Trello-Token", this.trelloToken()!);
          // Service files download only with the token (each service keeps them private to its
          // members); the server never stored it, so it comes again with the commit.
          if (this.isConnect() && this.serviceToken().trim()) headers.set("X-Service-Token", this.serviceToken().trim());
          const result = await this.api.request<ImportResultSummary>(endpoint, { method: "POST", body: JSON.stringify(body), headers });
          this.result.set(result);
          this.step.set("result");
        } catch (error) {
          // A lost response can follow a durable import. Reconcile before settling the toast.
          if ((this.source() === "trello" || this.isConnect()) && await this.applyTerminalImportStatus(importId)) {
            if (this.result()) return;
            throw new Error(this.error() ?? this.describeError(error), { cause: error });
          }
          throw error;
        }
      }, {
        loading: $localize`Importing board…`,
        success: $localize`Board imported.`,
        error: (error) => this.describeError(error),
        icon: "download",
      });
    } catch (error) {
      this.error.set(this.describeError(error));
    } finally {
      window.clearTimeout(slowTimer);
      this.stopImportStatusPolling();
      this.busy.set(false);
      this.importNavigationGuard.setImportRunning(false);
      this.slowImport.set(false);
    }
  }

  async connectTrello() {
    const apiKey = this.trelloAuthConfig().apiKey;
    if (!apiKey) {
      this.error.set($localize`Trello attachment copying is not configured for this Kanera deployment.`);
      return;
    }
    this.error.set(null);
    try {
      const token = await this.openTrelloAuthorize(apiKey);
      this.trelloToken.set(token);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : $localize`Trello authorization failed.`);
    }
  }

  private initializeMappings(manifest: ImportManifest, existingMembers = this.members()) {
    const existingLists = this.lists();
    const existingLabels = this.labels();
    const existingFields = this.fields();
    this.listMappings.set(Object.fromEntries(manifest.lists.map((list) => {
      const target = existingLists.find((candidate) => candidate.name.toLowerCase() === list.name.toLowerCase());
      return [list.id, {
        // Closed (archived or removed) source lists are offered but skipped by default, whatever the
        // source: recreating them as live lists is rarely what a migration wants.
        action: list.closed ? "skip" : target ? "map" : "create",
        targetListId: target?.id,
        name: cappedName(list.name, WORKSPACE_ENTITY_NAME_MAX_LENGTH),
        icon: "list",
        color: list.color ?? null,
      } satisfies ListMapping];
    })));
    this.labelMappings.set(Object.fromEntries(manifest.labels.map((label) => {
      const target = existingLabels.find((candidate) => candidate.name.toLowerCase() === label.name.toLowerCase());
      return [label.id, {
        action: target ? "map" : "create",
        targetLabelId: target?.id,
        name: cappedName(label.name || $localize`:Default name for an imported label without a name:Imported label`, CARD_LABEL_NAME_MAX_LENGTH),
        color: label.suggestedToken,
      } satisfies LabelMapping];
    })));
    this.fieldMappings.set(Object.fromEntries(manifest.customFields.map((field) => {
      const target = existingFields.find((candidate) => candidate.name.toLowerCase() === field.name.toLowerCase() && candidate.type === field.suggestedType);
      return [field.id, {
        action: target ? "map" : "create",
        targetFieldId: target?.id,
        name: cappedName(field.name, WORKSPACE_ENTITY_NAME_MAX_LENGTH),
        type: field.suggestedType,
        icon: "forms",
      } satisfies FieldMapping];
    })));
    this.memberMappings.set(Object.fromEntries(manifest.members.map((member) => {
      const target = findMatchingImportMember(member, existingMembers);
      return [member.id, target?.userId ?? null];
    })));
  }

  private setSelectedFile(file: File | null) {
    this.error.set(null);
    if (!file) {
      this.selectedFile.set(null);
      this.fileName.set(null);
      return;
    }
    // The upload panel already names the chosen file; the header chip appears only once
    // analysis succeeds, so choosing a file doesn't shift the panel down on narrow screens.
    this.selectedFile.set(file);
  }

  private eventHasFiles(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes("Files");
  }

  private buildCommitBody(): CommitImportBody {
    const lists: Record<string, CommitListMapping> = {};
    for (const [id, mapping] of Object.entries(this.listMappings())) {
      if (mapping.action === "map") lists[id] = { action: "map", targetListId: mapping.targetListId! };
      else if (mapping.action === "skip") lists[id] = { action: "skip" };
      else lists[id] = { action: "create", name: cappedName(mapping.name, WORKSPACE_ENTITY_NAME_MAX_LENGTH), icon: mapping.icon ?? "list", color: mapping.color };
    }
    const labels: Record<string, CommitLabelMapping> = {};
    for (const [id, mapping] of Object.entries(this.labelMappings())) {
      if (mapping.action === "map") labels[id] = { action: "map", targetLabelId: mapping.targetLabelId! };
      else if (mapping.action === "skip") labels[id] = { action: "skip" };
      else labels[id] = { action: "create", name: cappedName(mapping.name, CARD_LABEL_NAME_MAX_LENGTH), color: mapping.color };
    }
    const customFields: Record<string, CommitFieldMapping> = {};
    for (const [id, mapping] of Object.entries(this.fieldMappings())) {
      if (mapping.action === "map") customFields[id] = { action: "map", targetFieldId: mapping.targetFieldId! };
      else if (mapping.action === "skip") customFields[id] = { action: "skip" };
      else customFields[id] = { action: "create", name: cappedName(mapping.name, WORKSPACE_ENTITY_NAME_MAX_LENGTH), type: mapping.type, icon: mapping.icon };
    }
    return {
      board: {
        // The shared commit DTO still carries board identity for standard-workspace imports. In
        // standalone mode the server deliberately ignores it, but a blank source name must still
        // produce a valid compatibility payload because there is no hidden name field to repair.
        name: cappedName(this.boardName(), WORKSPACE_ENTITY_NAME_MAX_LENGTH) || $localize`:Default name for an imported board:Imported board`,
        icon: this.boardIcon(),
        iconColor: this.boardIconColor(),
      },
      lists,
      labels,
      customFields,
      members: this.memberMappings(),
      options: {
        includeArchived: this.includeArchived(),
        importComments: this.importComments(),
        importCustomFields: this.importCustomFields(),
        attachmentCopyMode: this.source() === "kanera" || this.isConnect() || (this.source() === "trello" && this.trelloAttachmentCopyEnabled()) ? "copy" : "skip",
      },
    };
  }

  private openTrelloAuthorize(apiKey: string): Promise<string> {
    const requestId = this.randomRequestId();
    const url = new URL("https://trello.com/1/authorize");
    url.searchParams.set("expiration", "1day");
    url.searchParams.set("name", "Kanera Trello import");
    url.searchParams.set("scope", "read");
    url.searchParams.set("response_type", "token");
    url.searchParams.set("key", apiKey);
    url.searchParams.set("callback_method", "fragment");
    url.searchParams.set("return_url", `${window.location.origin}/trello-auth-callback?requestId=${encodeURIComponent(requestId)}`);
    const popup = window.open(url.toString(), "kanera-trello-auth", "width=620,height=720");
    if (!popup) return Promise.reject(new Error($localize`Allow popups to connect Trello.`));

    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const cleanup = () => {
        window.clearInterval(timer);
        window.removeEventListener("message", onMessage);
      };
      const finish = (token: string) => {
        cleanup();
        popup.close();
        resolve(token);
      };
      const onMessage = (event: MessageEvent<unknown>) => {
        if (event.origin !== window.location.origin) return;
        const data = event.data;
        if (!isTrelloTokenMessage(data) || data.requestId !== requestId) return;
        finish(data.token);
      };
      const timer = window.setInterval(() => {
        if (popup.closed) {
          cleanup();
          reject(new Error($localize`Trello authorization was cancelled.`));
          return;
        }
        if (Date.now() - startedAt > 5 * 60_000) {
          cleanup();
          popup.close();
          reject(new Error($localize`Trello authorization timed out.`));
        }
      }, 250);
      window.addEventListener("message", onMessage);
    });
  }

  private randomRequestId(): string {
    return window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  private startImportStatusPolling(importId: string): void {
    this.stopImportStatusPolling();
    const poll = async () => {
      if (this.importStatusPollBusy) return;
      this.importStatusPollBusy = true;
      try {
        const status = await this.api.get<TrelloImportStatusResponse>(`/imports/${importId}/status`);
        if (status.progress) this.attachmentProgress.set(status.progress);
        if (this.applyStatus(status)) this.stopImportStatusPolling();
      } catch {
        // The commit request remains authoritative; progress polling is best-effort UI feedback.
      } finally {
        this.importStatusPollBusy = false;
      }
    };
    void poll();
    this.importStatusPollId = window.setInterval(() => void poll(), 1_000);
  }

  private stopImportStatusPolling(): void {
    if (this.importStatusPollId === null) return;
    window.clearInterval(this.importStatusPollId);
    this.importStatusPollId = null;
    this.importStatusPollBusy = false;
  }

  private async applyTerminalImportStatus(importId: string): Promise<boolean> {
    try {
      if (this.isConnect()) {
        // The proxy can time out while private files are still copying. Keep watching the same
        // session until its board transaction finishes, without submitting another commit.
        let consecutiveErrors = 0;
        while (!this.destroyed) {
          try {
            const status = await this.api.get<ServiceImportStatusResponse>(`/imports/service/${importId}`);
            if (this.destroyed) return false;
            if (status.status !== "importing") return this.applyStatus(status);
            consecutiveErrors = 0;
          } catch (error) {
            // A dropped connection can affect the first status read as well as the original POST.
            if (error instanceof ApiError && error.status > 0 && error.status < 500) return false;
            if (++consecutiveErrors >= 3) return false;
          }
          await new Promise((resolve) => window.setTimeout(resolve, SERVICE_POLL_MS));
        }
        return false;
      }
      return this.applyStatus(await this.api.get<TrelloImportStatusResponse>(`/imports/${importId}/status`));
    } catch {
      return false;
    }
  }

  private applyStatus(status: TrelloImportStatusResponse | ServiceImportStatusResponse): boolean {
    if (status.progress) this.attachmentProgress.set(status.progress);
    if (status.status === "completed" && status.result) {
      this.result.set(status.result);
      this.step.set("result");
      this.busy.set(false);
      this.slowImport.set(false);
      this.importNavigationGuard.setImportRunning(false);
      return true;
    }
    if (status.status === "failed") {
      this.error.set(status.error ?? $localize`Import failed. Try again.`);
      this.busy.set(false);
      this.slowImport.set(false);
      this.importNavigationGuard.setImportRunning(false);
      return true;
    }
    return false;
  }

  private describeError(error: unknown): string {
    if (error instanceof ApiError) {
      if (error.status === 413) {
        if (this.source() === "excel") return $localize`That spreadsheet is over the 20MB import limit.`;
        if (this.isTable()) return $localize`That CSV file is over the 20MB import limit.`;
        return this.source() === "kanera" ? $localize`That Kanera board export is over the 50MB import limit.` : $localize`That Trello export is over the 50MB import limit.`;
      }
      const body = error.body as { message?: string } | undefined;
      return body?.message ?? $localize`Import failed with status ${error.status}:status:.`;
    }
    return error instanceof Error ? error.message : $localize`Import failed. Try again.`;
  }
}

function isTrelloTokenMessage(data: unknown): data is { type: "kanera:trello-token"; token: string; requestId: string } {
  if (!data || typeof data !== "object") return false;
  const record = data as Record<string, unknown>;
  return record["type"] === "kanera:trello-token" && typeof record["token"] === "string" && typeof record["requestId"] === "string";
}
