import type { CdkDragDrop} from "@angular/cdk/drag-drop";
import { CdkDrag, CdkDropList, moveItemInArray } from "@angular/cdk/drag-drop";
import type { OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from "@angular/core";
import { Router } from "@angular/router";
import type { ColorToken } from "@kanera/shared/colors";
import type { CreateInviteBody, CustomFieldTypeName, WorkspaceTemplateDetail, WorkspaceTemplateSummary } from "@kanera/shared/dto";
import { CARD_LABEL_NAME_MAX_LENGTH, GENERAL_NAME_MAX_LENGTH, WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "@kanera/shared/dto/name-limits";
import type { Board, Workspace } from "@kanera/shared/schema";
import { DEFAULT_WORKSPACE_TEMPLATE, WORKSPACE_TEMPLATES } from "@kanera/shared/workspace-templates";
import { localizeWorkspaceTemplate } from "@kanera/shared/workspace-template-localize";
import type { WorkspaceTemplate, WorkspaceTemplateSeed } from "@kanera/shared/workspace-templates";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { markOnboardingSkipped } from "../../core/auth/onboarding-skip";
import { icu } from "../../core/i18n/icu";
import { translateTemplateText } from "../../core/i18n/workspace-template.messages";
import { SocketService } from "../../core/realtime/socket.service";
import { ColorPickerComponent } from "../../shared/color-picker.component";
import { IconPickerComponent } from "../../shared/icon-picker.component";
import { LogoComponent } from "../../shared/logo.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { WorkspaceModelSceneComponent } from "./workspace-model-scene.component";
import { standaloneBoardCreatePayload, workspaceTemplateSeedPayload } from "@kanera/shared/workspace-template-payload";
import { GlyphColorPipe } from "../../shared/glyph-color";
import { templateCountLabels } from "../workspace-templates/template-wording";
import { WorkspaceTemplatesService } from "../workspace-templates/workspace-templates.service";

interface DraftItem {
  id: string;
  name: string;
  icon?: string;
  color?: ColorToken | null;
  /** Lists only: work in this list is actively happening (drives time in progress). */
  inProgress?: boolean;
  type?: CustomFieldTypeName;
  allowMultiple?: boolean;
  /** Fields only: a saved template keeps whether the value shows on cards. */
  showOnCard?: boolean;
  options?: DraftFieldOption[];
}

interface DraftFieldOption {
  id: string;
  label: string;
  color?: ColorToken | null;
}

interface DraftLabel {
  name: string;
  color: ColorToken | null;
}

type OnboardingWorkspaceResponse = Workspace & { initialBoard?: Board };
type OnboardingStandaloneBoardResponse = Workspace & { initialBoard: Board };
type OnboardingHomeResponse = { groups: { boards: unknown[] }[] };
type OnboardingInviteResponse = { token: string };
type OnboardingClientResponse = { name: string };
// "invite" is the closing step, shown once the board or workspace exists.
type SetupKind = "choice" | "board" | "workspace" | "invite";

/** What setup just created; the invite step grants it and "Go to board" opens it. */
interface CreatedSetup {
  boardId: string | null;
  /** Standard workspaces only. A standalone board's backing workspace cannot be granted. */
  workspaceId: string | null;
}

// Matches the default on the organisation invite form, so a link made here behaves like any other.
const INVITE_EXPIRY_DAYS = 7;

// Templates are shown and created in the viewer's language. Every name the template's starter cards
// and automations refer to goes through the same translation, so the seed payload still resolves
// against the (possibly edited) lists, labels and fields the person keeps.
const LOCALIZED_TEMPLATES = WORKSPACE_TEMPLATES.map((template) => localizeWorkspaceTemplate(template, translateTemplateText));
const DEFAULT_TEMPLATE = LOCALIZED_TEMPLATES.find((template) => template.id === DEFAULT_WORKSPACE_TEMPLATE.id)!;

/** What setup needs from the chosen template, built-in or saved. */
type SetupTemplate = WorkspaceTemplateSeed & Pick<WorkspaceTemplate, "icon" | "workspaceName" | "initialBoardName"> & { id: string };

const setupFromSavedTemplate = ({ id, name, icon, content }: WorkspaceTemplateDetail): SetupTemplate => ({
  ...content, id, icon, workspaceName: name, initialBoardName: name,
});

const DUPLICATE_FIELD_NAME = $localize`Custom field names must be unique within a workspace.`;
const OFFLINE_ERROR = $localize`You're offline. Reconnect and try again.`;

const normalizeCustomFieldName = (name: string) => name.trim().toLocaleLowerCase();
const draftId = (prefix: string, index: number) => `${prefix}-${index + 1}`;
const draftListsFromTemplate = (template: SetupTemplate): DraftItem[] => template.lists.map((list, index) => ({
  ...list,
  id: draftId(`${template.id}-list`, index),
}));
const draftFieldsFromTemplate = (template: SetupTemplate): DraftItem[] => template.customFields.map((field, index) => ({
  ...field,
  id: draftId(`${template.id}-field`, index),
  options: field.options?.map((option, optionIndex) => ({ ...option, id: draftId(`${template.id}-field-${index + 1}-option`, optionIndex) })),
}));
const draftLabelsFromTemplate = (template: SetupTemplate): DraftLabel[] => template.labels.map((label) => ({ name: label.name, color: label.color ?? null }));

@Component({
  selector: "k-onboarding",
  standalone: true,
  imports: [GlyphColorPipe, CdkDropList, CdkDrag, LogoComponent, IconPickerComponent, ColorPickerComponent, TooltipDirective, WorkspaceModelSceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./onboarding.page.html",
  styleUrl: "./onboarding.page.scss",
})
export class OnboardingPage implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  protected readonly inProgressEnabled = computed(() => this.auth.user()?.inProgressEnabled !== false);
  private readonly router = inject(Router);
  private readonly sockets = inject(SocketService);
  private readonly upgradePrompt = inject(UpgradePromptService);
  private readonly savedTemplates = inject(WorkspaceTemplatesService);
  private draftSequence = 0;

  readonly mode = input<string | undefined>();
  // Existing workspace owners arrive here from an explicit "New workspace" action. Only an empty
  // account starts with the product-model choice, avoiding an extra click in the established flow.
  readonly setupKind = signal<SetupKind>(this.auth.user()?.hasWorkspace ? "workspace" : "choice");

  ngOnInit() {
    // Onboarding lives outside the app shell, so nothing else establishes the
    // socket here. Without a connection the offline guard in ApiClient flips to
    // "offline" after the debounce window and blocks the workspace-creation POST.
    this.sockets.connect();
    if (this.mode() === "workspace") this.setupKind.set("workspace");
    void this.refreshBoardHeadroom();
    void this.savedTemplates.listForPicker().then((templates) => this.customTemplates.set(templates));
  }

  readonly templates = LOCALIZED_TEMPLATES;
  /** The organisation's own templates, shown above the built-in ones. */
  readonly customTemplates = signal<WorkspaceTemplateSummary[]>([]);
  readonly step = signal<1 | 2 | 3 | 4 | 5 | 6>(1);
  private readonly selectedTemplate = signal<SetupTemplate>(DEFAULT_TEMPLATE);
  readonly selectedTemplateId = computed(() => this.selectedTemplate().id);
  /** A saved template whose contents are loading; the next steps edit them, so setup waits. */
  readonly loadingTemplateId = signal<string | null>(null);
  readonly boardTemplateId = signal<string>(DEFAULT_TEMPLATE.id);
  readonly boardIcon = signal(DEFAULT_TEMPLATE.icon);
  readonly boardIconColor = signal<ColorToken | null>(null);
  readonly hasEditedBoardIcon = signal(false);
  readonly boardName = signal("");
  readonly name = signal(DEFAULT_TEMPLATE.workspaceName);
  readonly icon = signal(DEFAULT_TEMPLATE.icon);
  readonly hasEditedWorkspaceIdentity = signal(false);
  readonly lists = signal<DraftItem[]>(draftListsFromTemplate(DEFAULT_TEMPLATE));
  readonly fields = signal<DraftItem[]>(draftFieldsFromTemplate(DEFAULT_TEMPLATE));
  readonly labels = signal<DraftLabel[]>(draftLabelsFromTemplate(DEFAULT_TEMPLATE));
  readonly boardCount = signal(0);
  readonly boardHeadroomLoaded = signal(false);
  readonly newList = signal("");
  readonly newField = signal("");
  readonly newFieldIcon = signal("forms");
  readonly newFieldType = signal<CustomFieldTypeName>("text");
  readonly newFieldAllowMultiple = signal(false);
  readonly editingFieldId = signal<string | null>(null);
  readonly editingFieldName = signal("");
  readonly newOptionLabel = signal<Record<string, string>>({});
  readonly newOptionColor = signal<Record<string, ColorToken | null>>({});
  readonly newLabel = signal("");
  readonly newLabelColor = signal<ColorToken | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly created = signal<CreatedSetup | null>(null);
  readonly orgNameDraft = signal("");
  readonly orgNameError = signal<string | null>(null);
  readonly orgNameMaxLength = GENERAL_NAME_MAX_LENGTH;
  readonly inviteUrl = signal<string | null>(null);
  readonly inviteBusy = signal(false);
  readonly inviteCopied = signal(false);
  readonly inviteError = signal<string | null>(null);
  readonly leavingInvite = signal(false);
  readonly inviteScopeHint = computed(() => {
    const created = this.created();
    if (created?.workspaceId && created.boardId) {
      return $localize`People who join with this link become members of this workspace and can edit its board. The link expires in 7 days.`;
    }
    if (created?.workspaceId) return $localize`People who join with this link become members of this workspace. The link expires in 7 days.`;
    return $localize`People who join with this link can edit this board. The link expires in 7 days.`;
  });
  readonly canCancel = computed(() => !!this.auth.user()?.hasWorkspace);
  // First-run users have nothing to cancel back to, so they get "Skip for now" instead: it records
  // the choice (see onboarding-skip.ts) so workspaceGuard lets them onto the blank home page.
  readonly canSkip = computed(() => !this.auth.user()?.hasWorkspace);
  readonly canReturnToSetupChoice = computed(() => !this.auth.user()?.hasWorkspace && this.mode() !== "workspace");
  readonly brandTitle = computed(() => {
    if (this.setupKind() === "choice") return $localize`:Onboarding page title:Get started`;
    if (this.setupKind() === "invite") return $localize`:Onboarding page title:Invite teammates`;
    return this.setupKind() === "board"
      ? $localize`:Onboarding page title:Create a Board`
      : $localize`:Onboarding page title:Create a Workspace`;
  });
  readonly createsInitialBoard = computed(() => this.selectedTemplateId() !== "blank");
  readonly boardLimitReached = computed(() => {
    const max = this.auth.maxBoards();
    return max !== null && this.boardCount() >= max;
  });
  readonly boardLimitMessage = computed(() => {
    const max = this.auth.maxBoards();
    return max === null
      ? $localize`Your plan's board limit has been reached. Upgrade to add more.`
      : icu($localize`:Shown when the plan's board limit blocks onboarding:{max, plural, one {Your plan allows # board.} other {Your plan allows # boards.}} Upgrade your plan to finish onboarding.`, { max });
  });
  readonly isBlankTemplate = computed(() => this.selectedTemplateId() === "blank");
  readonly canUseOnboarding = computed(() => this.boardHeadroomLoaded() && (!this.createsInitialBoard() || !this.boardLimitReached()));
  readonly canCreateStandaloneBoard = computed(() => this.boardHeadroomLoaded() && !this.boardLimitReached() && !!this.boardName().trim());
  // The organisation decided how many lists its own templates have, so those are never held back.
  readonly canContinueFromLists = computed(() =>
    this.isBlankTemplate() || !this.templates.some((template) => template.id === this.selectedTemplateId()) || this.lists().length >= 2,
  );
  readonly workspaceEntityNameMaxLength = WORKSPACE_ENTITY_NAME_MAX_LENGTH;
  readonly labelNameMaxLength = CARD_LABEL_NAME_MAX_LENGTH;
  readonly customFieldValidation = computed(() => {
    const name = this.newField().trim();
    if (!name) return null;
    return this.hasDuplicateFieldName(name) ? DUPLICATE_FIELD_NAME : null;
  });

  chooseSetupKind(kind: Exclude<SetupKind, "choice">) {
    this.error.set(null);
    this.setupKind.set(kind);
  }

  returnToSetupChoice() {
    if (!this.canReturnToSetupChoice()) return;
    this.error.set(null);
    this.setupKind.set("choice");
  }

  selectBoardTemplate(template: { id: string; icon: string }) {
    this.error.set(null);
    this.boardTemplateId.set(template.id);
    if (!this.hasEditedBoardIcon()) this.boardIcon.set(template.icon);
  }

  setBoardIcon(icon: string) {
    this.hasEditedBoardIcon.set(true);
    this.boardIcon.set(icon);
  }

  setBoardIconColor(color: ColorToken | null) {
    this.boardIconColor.set(color);
  }

  async selectSavedTemplate(id: string) {
    this.error.set(null);
    this.loadingTemplateId.set(id);
    try {
      const template = setupFromSavedTemplate(await this.savedTemplates.get(id));
      // Another choice made while this one loaded wins.
      if (this.loadingTemplateId() === id) this.selectTemplate(template);
    } catch (error) {
      if (this.loadingTemplateId() !== id) return;
      this.loadingTemplateId.set(null);
      this.error.set(this.describeError(error));
    }
  }

  selectTemplate(template: SetupTemplate) {
    this.error.set(null);
    this.loadingTemplateId.set(null);
    this.selectedTemplate.set(template);
    this.lists.set(draftListsFromTemplate(template));
    this.fields.set(draftFieldsFromTemplate(template));
    this.labels.set(draftLabelsFromTemplate(template));
    if (!this.hasEditedWorkspaceIdentity()) {
      this.name.set(template.workspaceName);
      this.icon.set(template.icon);
    }
  }

  setWorkspaceName(value: string) {
    this.hasEditedWorkspaceIdentity.set(true);
    this.name.set(value);
  }

  setWorkspaceIcon(value: string) {
    this.hasEditedWorkspaceIdentity.set(true);
    this.icon.set(value);
  }

  addList() {
    this.error.set(null);
    if (this.createsInitialBoard() && this.boardLimitReached()) {
      this.error.set(this.boardLimitMessage());
      return;
    }
    const name = this.newList().trim();
    if (!name) return;
    this.lists.update((items) => [...items, { id: this.nextDraftId("list"), name }]);
    this.newList.set("");
  }

  toggleListInProgress(index: number) {
    this.lists.update((items) => items.map((item, itemIndex) =>
      itemIndex === index ? { ...item, inProgress: !item.inProgress } : item
    ));
  }

  removeList(index: number) {
    this.error.set(null);
    this.lists.update((items) => items.filter((_, itemIndex) => itemIndex !== index));
  }

  addField() {
    this.error.set(null);
    const name = this.newField().trim();
    if (!name) return;
    if (this.hasDuplicateFieldName(name)) return;
    const type = this.newFieldType();
    const supportsMultiple = type === "select" || type === "user";
    this.fields.update((items) => [...items, {
      id: this.nextDraftId("field"),
      name,
      icon: this.newFieldIcon(),
      type,
      allowMultiple: supportsMultiple ? this.newFieldAllowMultiple() : false,
      options: type === "select" ? [] : undefined,
    }]);
    this.newField.set("");
    this.newFieldIcon.set("forms");
    this.newFieldType.set("text");
    this.newFieldAllowMultiple.set(false);
  }

  removeField(index: number) {
    this.error.set(null);
    this.fields.update((items) => items.filter((_, itemIndex) => itemIndex !== index));
  }

  setFieldIcon(index: number, icon: string) {
    this.error.set(null);
    this.fields.update((items) => items.map((field, itemIndex) => (itemIndex === index ? { ...field, icon } : field)));
  }

  startEditField(field: DraftItem) {
    this.editingFieldId.set(field.id);
    this.editingFieldName.set(field.name);
  }

  cancelEditField() {
    this.editingFieldId.set(null);
  }

  saveFieldName(fieldId: string) {
    const name = this.editingFieldName().trim();
    this.editingFieldId.set(null);
    if (!name) return;
    const current = this.fields().find((field) => field.id === fieldId);
    if (!current || current.name === name) return;
    if (this.fields().some((field) => field.id !== fieldId && normalizeCustomFieldName(field.name) === normalizeCustomFieldName(name))) {
      this.error.set(DUPLICATE_FIELD_NAME);
      return;
    }
    this.error.set(null);
    this.fields.update((items) => items.map((field) => (field.id === fieldId ? { ...field, name } : field)));
  }

  toggleFieldAllowMultiple(fieldId: string) {
    this.error.set(null);
    this.fields.update((items) =>
      items.map((field) =>
        field.id === fieldId && (field.type === "select" || field.type === "user")
          ? { ...field, allowMultiple: !field.allowMultiple }
          : field,
      ),
    );
  }

  optionDraft(fieldId: string): string {
    return this.newOptionLabel()[fieldId] ?? "";
  }

  setNewOptionLabel(fieldId: string, value: string) {
    this.newOptionLabel.update((map) => ({ ...map, [fieldId]: value }));
  }

  optionDraftColor(fieldId: string): ColorToken | null {
    return this.newOptionColor()[fieldId] ?? null;
  }

  setNewOptionColor(fieldId: string, value: ColorToken | null) {
    this.newOptionColor.update((map) => ({ ...map, [fieldId]: value }));
  }

  addOption(fieldId: string) {
    const label = this.optionDraft(fieldId).trim();
    if (!label) return;
    this.fields.update((items) =>
      items.map((field) =>
        field.id === fieldId
          ? { ...field, options: [...(field.options ?? []), { id: this.nextDraftId("option"), label, color: this.optionDraftColor(fieldId) }] }
          : field,
      ),
    );
    this.setNewOptionLabel(fieldId, "");
    this.setNewOptionColor(fieldId, null);
  }

  renameOption(fieldId: string, optionId: string, label: string) {
    const trimmed = label.trim();
    if (!trimmed) return;
    this.fields.update((items) =>
      items.map((field) =>
        field.id === fieldId
          ? { ...field, options: (field.options ?? []).map((option) => (option.id === optionId ? { ...option, label: trimmed } : option)) }
          : field,
      ),
    );
  }

  recolorOption(fieldId: string, optionId: string, color: ColorToken | null) {
    this.fields.update((items) =>
      items.map((field) =>
        field.id === fieldId
          ? { ...field, options: (field.options ?? []).map((option) => (option.id === optionId ? { ...option, color } : option)) }
          : field,
      ),
    );
  }

  deleteOption(fieldId: string, optionId: string) {
    this.fields.update((items) =>
      items.map((field) =>
        field.id === fieldId
          ? { ...field, options: (field.options ?? []).filter((option) => option.id !== optionId) }
          : field,
      ),
    );
  }

  dropOption(fieldId: string, event: CdkDragDrop<DraftFieldOption[]>) {
    if (event.previousIndex === event.currentIndex) return;
    this.fields.update((items) =>
      items.map((field) => {
        if (field.id !== fieldId) return field;
        const options = [...(field.options ?? [])];
        moveItemInArray(options, event.previousIndex, event.currentIndex);
        return { ...field, options };
      }),
    );
  }

  dropList(event: CdkDragDrop<DraftItem[]>) {
    this.lists.update((items) => {
      const next = [...items];
      moveItemInArray(next, event.previousIndex, event.currentIndex);
      return next;
    });
  }

  dropField(event: CdkDragDrop<DraftItem[]>) {
    this.fields.update((items) => {
      const next = [...items];
      moveItemInArray(next, event.previousIndex, event.currentIndex);
      return next;
    });
  }

  addLabel() {
    this.error.set(null);
    const name = this.newLabel().trim();
    if (!name) return;
    this.labels.update((items) => [...items, { name, color: this.newLabelColor() }]);
    this.newLabel.set("");
  }

  removeLabel(index: number) {
    this.error.set(null);
    this.labels.update((items) => items.filter((_, itemIndex) => itemIndex !== index));
  }

  dropLabel(event: CdkDragDrop<DraftLabel[]>) {
    this.labels.update((items) => {
      const next = [...items];
      moveItemInArray(next, event.previousIndex, event.currentIndex);
      return next;
    });
  }

  setLabelColor(index: number, color: ColorToken | null) {
    this.error.set(null);
    this.labels.update((items) => items.map((label, i) => (i === index ? { ...label, color } : label)));
  }

  private hasDuplicateFieldName(name: string) {
    const normalizedName = normalizeCustomFieldName(name);
    return this.fields().some((field) => normalizeCustomFieldName(field.name) === normalizedName);
  }

  continueFromLists() {
    if (!this.canUseOnboarding()) {
      this.error.set(this.boardLimitMessage());
      return;
    }
    if (!this.canContinueFromLists()) return;
    this.error.set(null);
    this.step.set(5);
  }

  async cancel() {
    if (this.busy()) return;
    await this.router.navigateByUrl("/");
  }

  async skip() {
    if (this.busy()) return;
    markOnboardingSkipped(this.auth.user());
    await this.router.navigateByUrl("/");
  }

  async finishStandaloneBoard() {
    await this.refreshBoardHeadroom();
    if (this.boardLimitReached()) {
      this.error.set(this.boardLimitMessage());
      return;
    }
    if (!this.auth.isOrgAdmin()) {
      await this.router.navigateByUrl("/");
      return;
    }
    const name = this.boardName().trim();
    if (!name) {
      this.error.set($localize`Enter a board name before finishing setup.`);
      return;
    }
    const templateId = this.boardTemplateId();
    this.busy.set(true);
    this.error.set(null);
    try {
      const template = this.templates.find((item) => item.id === templateId)
        ?? setupFromSavedTemplate(await this.savedTemplates.get(templateId));
      const created = await this.api.post<OnboardingStandaloneBoardResponse>(
        "/workspaces",
        standaloneBoardCreatePayload(name, template, {
          icon: this.boardIcon(),
          iconColor: this.boardIconColor(),
        }),
      );
      // A standalone board intentionally does not satisfy hasWorkspace; the shell guard resolves
      // its board access from /home/boards on this navigation and on future sign-ins.
      await this.showInviteStep({ boardId: created.initialBoard.id, workspaceId: null });
    } catch (error) {
      if (error instanceof ApiError && this.isPlanLimitError(error.body)) this.markBoardLimitReached();
      this.error.set(this.describeStandaloneBoardError(error));
    } finally {
      this.busy.set(false);
    }
  }

  async finish() {
    await this.refreshBoardHeadroom();
    const createsInitialBoard = this.createsInitialBoard();
    if (createsInitialBoard && this.boardLimitReached()) {
      this.error.set(this.boardLimitMessage());
      return;
    }
    if (!this.auth.isOrgAdmin()) {
      await this.router.navigateByUrl("/");
      return;
    }
    const name = this.name().trim();
    if (!name) {
      this.error.set($localize`Enter a workspace name before finishing setup.`);
      this.step.set(3);
      return;
    }
    const template = this.selectedTemplate();
    this.busy.set(true);
    this.error.set(null);
    try {
      const workspace = await this.api.post<OnboardingWorkspaceResponse>("/workspaces", {
        name,
        icon: this.icon(),
        ...(createsInitialBoard ? {
          initialBoard: {
            name: template.initialBoardName,
            icon: template.icon,
          },
        } : {}),
        lists: this.lists().map((list) => ({ name: list.name.trim(), icon: list.icon ?? null, color: list.color ?? null, inProgress: list.inProgress ?? false })),
        customFields: this.fields().map((field) => ({
          name: field.name.trim(),
          icon: field.icon ?? "forms",
          type: field.type ?? "text",
          allowMultiple: field.allowMultiple ?? false,
          ...(field.showOnCard !== undefined && { showOnCard: field.showOnCard }),
          ...(field.type === "select" && field.options?.length
            ? { options: field.options.map((option) => ({ label: option.label, color: option.color })) }
            : {}),
        })),
        labels: this.labels().map((label) => ({ name: label.name.trim(), color: label.color })),
        ...workspaceTemplateSeedPayload(
          template,
          this.lists().map((list) => list.name),
          this.labels().map((label) => label.name),
          this.fields().map((field) => ({
            name: field.name,
            options: field.options?.map((option) => option.label) ?? [],
          })),
        ),
      });
      if (!this.auth.user()?.hasWorkspace) {
        this.auth.updateUser((user) => ({ ...user, hasWorkspace: true }));
      }
      await this.showInviteStep({ boardId: workspace.initialBoard?.id ?? null, workspaceId: workspace.id });
    } catch (error) {
      if (error instanceof ApiError && this.isPlanLimitError(error.body)) this.markBoardLimitReached();
      this.error.set(this.describeError(error));
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Few new organisations ever invite anyone, and invite links name the organisation, which signup
   * now defaults to a placeholder. So setup closes on one skippable step that offers both, while the
   * person is already thinking about who the board is for. Only organisation admins may rename the
   * organisation or create invites; anyone else goes straight to the board.
   */
  private async showInviteStep(created: CreatedSetup) {
    this.created.set(created);
    if (!this.auth.isOrgAdmin()) {
      await this.router.navigateByUrl(this.landingUrl(), { replaceUrl: true });
      return;
    }
    this.orgNameDraft.set(this.auth.user()?.orgName ?? "");
    this.error.set(null);
    this.setupKind.set("invite");
    // The previous step may have been scrolled to its (sticky) footer on a phone.
    document.documentElement.scrollTop = 0;
  }

  private landingUrl(): string {
    const boardId = this.created()?.boardId;
    return boardId ? `/b/${boardId}` : "/";
  }

  async createInviteLink() {
    const created = this.created();
    if (!created || this.inviteBusy()) return;
    this.inviteBusy.set(true);
    this.inviteError.set(null);
    try {
      // The invite page shows the organisation name, so a rename typed first applies to this link.
      if (!(await this.saveOrgName())) return;
      // Workspace membership alone opens no board, so the link also grants the new board itself.
      const body: CreateInviteBody = {
        orgRole: "member",
        expiresInDays: INVITE_EXPIRY_DAYS,
        workspaces: created.workspaceId ? [{ workspaceId: created.workspaceId, role: "member" }] : [],
        boards: created.boardId ? [{ boardId: created.boardId, role: "editor" }] : [],
      };
      const invite = await this.api.post<OnboardingInviteResponse>("/clients/me/invites", body);
      this.inviteUrl.set(`${location.origin}/signup?invite=${invite.token}`);
      await this.copyInviteLink();
    } catch (error) {
      if (error instanceof ApiError && this.isMemberLimitError(error.body)) {
        await this.upgradePrompt.open({ reason: "member", source: "onboarding" });
        return;
      }
      this.inviteError.set(this.describeInviteError(error));
    } finally {
      this.inviteBusy.set(false);
    }
  }

  async copyInviteLink() {
    const url = this.inviteUrl();
    if (!url) return;
    this.inviteCopied.set(false);
    // Clipboard access can be refused (permissions, insecure origin); the link stays visible to copy by hand.
    await navigator.clipboard?.writeText(url).then(() => this.inviteCopied.set(true)).catch(() => { });
  }

  async continueFromInvite() {
    if (this.leavingInvite()) return;
    this.leavingInvite.set(true);
    try {
      if (!(await this.saveOrgName())) return;
      await this.router.navigateByUrl(this.landingUrl(), { replaceUrl: true });
    } finally {
      this.leavingInvite.set(false);
    }
  }

  async skipInvite() {
    if (this.leavingInvite()) return;
    await this.router.navigateByUrl(this.landingUrl(), { replaceUrl: true });
  }

  /** Saves an edited organisation name; false (with the error shown) when the save failed. */
  private async saveOrgName(): Promise<boolean> {
    const next = this.orgNameDraft().trim();
    // A cleared field keeps the current name rather than blocking the step.
    if (!next || next === this.auth.user()?.orgName) return true;
    this.orgNameError.set(null);
    try {
      const updated = await this.api.patch<OnboardingClientResponse>("/clients/me", { name: next });
      this.orgNameDraft.set(updated.name);
      this.auth.updateUser((user) => ({ ...user, orgName: updated.name }));
      return true;
    } catch (error) {
      this.orgNameError.set(this.describeOrgNameError(error));
      return false;
    }
  }

  private isMemberLimitError(body: unknown): boolean {
    if (!body || typeof body !== "object") return false;
    const record = body as Record<string, unknown>;
    return (record["code"] === "PLAN_LIMIT" && record["limit"] === "members") || record["code"] === "SEAT_LIMIT_REACHED";
  }

  private describeInviteError(error: unknown): string {
    if (error instanceof ApiError) {
      if (error.status === 0) return OFFLINE_ERROR;
      const message = this.messageFromBody(error.body);
      if (message) return message;
    }
    return $localize`Could not create the invite link. Try again.`;
  }

  private describeOrgNameError(error: unknown): string {
    if (error instanceof ApiError) {
      if (error.status === 0) return OFFLINE_ERROR;
      const message = this.messageFromBody(error.body);
      if (message) return message;
    }
    return $localize`Could not save the organisation name. Try again.`;
  }

  private describeError(error: unknown): string {
    if (error instanceof ApiError) {
      if (error.status === 0) return OFFLINE_ERROR;
      if (this.isPlanLimitError(error.body)) return this.boardLimitMessage();
      const message = this.messageFromBody(error.body);
      if (message) return message;
      if (error.status === 401) return $localize`Your session expired. Sign in again to finish setup.`;
      if (error.status === 403) return $localize`Only organisation admins can finish workspace setup.`;
      return $localize`:An HTTP status code follows:Setup failed with status ${error.status}:status:. Try again.`;
    }
    if (error instanceof Error && error.message) return error.message;
    return $localize`Setup failed. Try again.`;
  }

  private describeStandaloneBoardError(error: unknown): string {
    if (error instanceof ApiError) {
      if (error.status === 0) return OFFLINE_ERROR;
      if (this.isPlanLimitError(error.body)) return this.boardLimitMessage();
      const message = this.messageFromBody(error.body);
      if (message) return message;
      if (error.status === 401) return $localize`Your session expired. Sign in again to create the board.`;
      if (error.status === 403) return $localize`Only organisation admins can create boards.`;
      return $localize`:An HTTP status code follows:Board creation failed with status ${error.status}:status:. Try again.`;
    }
    if (error instanceof Error && error.message) return error.message;
    return $localize`Could not create the board. Try again.`;
  }

  private messageFromBody(body: unknown): string | null {
    if (!body || typeof body !== "object") return null;
    const record = body as Record<string, unknown>;
    if (typeof record["message"] === "string") return record["message"];
    if (typeof record["error"] === "string") return record["error"];
    return null;
  }

  private isPlanLimitError(body: unknown): boolean {
    if (!body || typeof body !== "object") return false;
    const record = body as Record<string, unknown>;
    return record["code"] === "PLAN_LIMIT" && record["limit"] === "boards";
  }

  private markBoardLimitReached() {
    const max = this.auth.maxBoards();
    if (max !== null) this.boardCount.set(max);
  }

  private async refreshBoardHeadroom(): Promise<void> {
    const max = this.auth.maxBoards();
    if (max === null) {
      this.boardHeadroomLoaded.set(true);
      return;
    }
    try {
      const home = await this.api.get<OnboardingHomeResponse>("/home/boards");
      this.boardCount.set(home.groups.reduce((sum, group) => sum + group.boards.length, 0));
    } catch {
      // If the headroom check cannot load, leave enforcement to the API transaction.
    } finally {
      this.boardHeadroomLoaded.set(true);
    }
  }

  savedTemplateDescription(template: WorkspaceTemplateSummary): string {
    return template.description || templateCountLabels(template.counts).join(" · ");
  }

  /** Accessible name and tooltip for the delete button beside a list, custom field or label. */
  deleteItemLabel(name: string): string {
    return $localize`:Button label; the name of a list, custom field or label follows:Delete ${name}:name:`;
  }

  inProgressToggleLabel(list: { name: string; inProgress?: boolean }): string {
    const name = list.name;
    return list.inProgress
      ? $localize`:Button label - stop treating this workflow stage as one where work is actively happening:Unmark ${name}:name: as in progress`
      : $localize`:Button label - treat this workflow stage as one where work is actively happening:Mark ${name}:name: as in progress`;
  }

  inProgressToggleTooltip(list: { inProgress?: boolean }): string {
    return list.inProgress
      ? $localize`:Tooltip on an active In progress toggle:In progress list: each card shows its time in progress`
      : $localize`:Tooltip on an inactive In progress toggle:Mark as In progress`;
  }

  multipleValuesTooltip(allowMultiple: boolean | undefined): string {
    return allowMultiple
      ? $localize`Multiple values allowed - click for single`
      : $localize`Single value - click to allow multiple`;
  }

  multipleValuesAriaLabel(allowMultiple: boolean | undefined): string {
    return allowMultiple ? $localize`Switch to single value` : $localize`Allow multiple values`;
  }

  private nextDraftId(prefix: string): string {
    this.draftSequence += 1;
    return `${prefix}-${this.draftSequence}`;
  }
}
