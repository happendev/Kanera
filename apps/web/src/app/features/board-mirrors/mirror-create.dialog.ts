import { CdkTrapFocus } from "@angular/cdk/a11y";
import type { OnInit } from "@angular/core";
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from "@angular/core";
import type { MirrorTargetBoard } from "@kanera/shared/dto";
import type { List } from "@kanera/shared/schema";
import { ApiError } from "../../core/api/api.client";
import { BoardMirrorsService } from "./board-mirrors.service";
import { MirrorSceneComponent } from "./mirror-scene.component";

// Group label for boards that are not in a workspace.
const STANDALONE_BOARDS = $localize`:Group label in a board picker:Standalone boards`;

@Component({
  selector: "k-mirror-create-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkTrapFocus, MirrorSceneComponent],
  template: `
    <div class="backdrop" (click)="dismissed.emit()">
      <section class="dialog" role="dialog" cdkTrapFocus [cdkTrapFocusAutoCapture]="true" aria-modal="true" [attr.aria-label]="dialogTitle()" (click)="$event.stopPropagation()">
        <header>
          <div>
            <h2>{{ dialogTitle() }}</h2>
            <p>{{ dialogSubtitle() }}</p>
          </div>
          <button type="button" class="ghost icon" (click)="dismissed.emit()" aria-label="Close" i18n-aria-label="Button: close the dialog"><i aria-hidden="true" class="ti ti-x"></i></button>
        </header>
        <!-- Every first mirror starts here (the manage dialog only opens once a board has one), so
             this is where the explainer teaches the idea. It stays through loading so the dialog
             doesn't jump, and gives way on the list-mapping step, which needs the room. -->
        @if (step() === 1) {
          <k-mirror-scene class="explainer" />
        }
        <div class="direction-rule">
          <i aria-hidden="true" class="ti ti-arrow-right"></i>
          <div><strong i18n>One-way board mirror</strong><span>{{ directionCopy() }}</span></div>
        </div>
        @if (loading()) {
          <p class="state"><i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i> @if (inboundMode()) { <ng-container i18n>Loading source boards…</ng-container> } @else { <ng-container i18n>Loading target boards…</ng-container> }</p>
        } @else if (step() === 1) {
          @if (sourceBlockedByIncomingMirror()) {
            <div class="topology-error" role="alert">
              <i aria-hidden="true" class="ti ti-ban"></i>
              <div><strong i18n>This board is already a mirror target.</strong><span i18n>A mirror target cannot also be a mirror source. Delete its incoming mirror relationship first.</span></div>
            </div>
          } @else {
            <label class="field"><span>@if (inboundMode()) { <ng-container i18n="Form field label: board cards are copied from">Source board</ng-container> } @else { <ng-container i18n="Form field label: board cards are copied to">Target board</ng-container> }</span>
              <select [value]="targetBoardId()" [attr.aria-invalid]="error() ? 'true' : null" [attr.aria-describedby]="error() ? 'mirror-create-error' : null" (input)="chooseTarget($any($event.target).value)">
                <option value="" [selected]="!targetBoardId()" i18n="Select placeholder">Choose a board…</option>
                @for (group of targetGroups(); track group.id) {
                  <optgroup [label]="group.label">
                    @for (board of group.boards; track board.id) {
                      <option [value]="board.id" [selected]="board.id === targetBoardId()">{{ board.name }}</option>
                    }
                  </optgroup>
                }
              </select>
            </label>
            @if (targetGroups().length === 0) {
              <p class="state"><i aria-hidden="true" class="ti ti-info-circle"></i> @if (inboundMode()) { <ng-container i18n>No eligible source boards are available.</ng-container> } @else { <ng-container i18n>No eligible target boards are available.</ng-container> }</p>
            } @else {
              <p class="eligibility-note"><i aria-hidden="true" class="ti ti-shield-check"></i>{{ eligibilityCopy() }}</p>
            }
            @if (error(); as message) { <p id="mirror-create-error" class="error" role="alert"><i aria-hidden="true" class="ti ti-alert-circle"></i>{{ message }}</p> }
            <footer><button type="button" class="ghost" (click)="dismissed.emit()" i18n="Button: dismiss the dialog">Cancel</button><button type="button" (click)="step.set(2)" [disabled]="!targetBoardId()"><ng-container i18n="Button: go to the next step">Continue</ng-container> <i aria-hidden="true" class="ti ti-arrow-right"></i></button></footer>
          }
        } @else {
          <div class="step-copy">
            <strong i18n="Board mirror list-mapping editor heading">Choose source lists</strong>
            <span i18n>Cards become linked when created in or moved into a selected list.</span>
          </div>
          <div class="list-grid" [class.has-targets]="crossWorkspace()">
            @if (crossWorkspace()) {
              <div class="list-grid-heading" aria-hidden="true"><span i18n="Column heading: list on the source board of a mirror">Source list</span><span i18n="Column heading: list on the target board of a mirror">Target list</span></div>
            }
            @for (list of effectiveSourceLists(); track list.id) {
              <div class="list-row">
                <label class="list-choice"><input type="checkbox" [checked]="selectedListIds().has(list.id)" (change)="toggleList(list.id, $any($event.target).checked)" /><span>{{ list.name }}</span></label>
                @if (crossWorkspace()) {
                  <div class="target-list-field">
                    <select [value]="targetListIds()[list.id]" [disabled]="!selectedListIds().has(list.id)" [attr.aria-invalid]="validationAttempted() && selectedListIds().has(list.id) && !targetListIds()[list.id] ? 'true' : null" [attr.aria-label]="targetListLabel(list.name)" (input)="setTargetList(list.id, $any($event.target).value)">
                      <option value="" [selected]="!targetListIds()[list.id]" i18n="Select placeholder">Choose target list…</option>
                      @for (targetList of effectiveTargetLists(); track targetList.id) {
                        <option [value]="targetList.id" [selected]="targetList.id === targetListIds()[list.id]">{{ targetList.name }}</option>
                      }
                    </select>
                    @if (validationAttempted() && selectedListIds().has(list.id) && !targetListIds()[list.id]) { <span class="field-error" i18n="Validation error">Choose a target list.</span> }
                  </div>
                }
              </div>
            }
          </div>
          @if (error(); as message) { <p class="error" role="alert"><i aria-hidden="true" class="ti ti-alert-circle"></i>{{ message }}</p> }
          <footer><button type="button" class="ghost" (click)="step.set(1)"><i aria-hidden="true" class="ti ti-arrow-left"></i> <ng-container i18n="Button: go to the previous step">Back</ng-container></button><button type="button" (click)="create()" [disabled]="saving()">@if (saving()) { <i aria-hidden="true" class="ti ti-loader-2 kanera-spin"></i> } <ng-container i18n="Button: create the board mirror">Create mirror</ng-container></button></footer>
        }
      </section>
    </div>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; z-index: var(--z-modal, 1000); display: flex; align-items: center; justify-content: center; padding: 16px; background: rgb(0 0 0 / 52%); }
    .dialog { width: min(560px, 100%); max-height: min(760px, 90dvh); overflow: auto; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: 0 20px 50px rgb(0 0 0 / 18%); padding: 20px; }
    header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
    h2 { margin: 0 0 4px; color: var(--text); font-size: 18px; }
    header p, .step-copy span { margin: 0; color: var(--text-muted); font-size: var(--text-base); }
    .explainer { display: block; margin-bottom: 18px; }
    .direction-rule, .topology-error { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 18px; padding: 11px 12px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); }
    .direction-rule > i, .topology-error > i { flex: 0 0 auto; margin-top: 1px; font-size: 17px; }
    .direction-rule > i { color: var(--accent); }
    .direction-rule div, .topology-error div { display: flex; flex-direction: column; gap: 3px; }
    .direction-rule strong, .topology-error strong { color: var(--text); font-size: var(--text-base); }
    .direction-rule span, .topology-error span { color: var(--text-muted); font-size: var(--text-sm); line-height: 1.4; }
    .topology-error { border-color: color-mix(in srgb, var(--danger) 35%, var(--border)); background: color-mix(in srgb, var(--danger) 7%, var(--surface)); }
    .topology-error > i, .topology-error strong { color: var(--danger); }
    .field { display: grid; gap: 7px; color: var(--text); font-size: var(--text-base); font-weight: 600; }
    .step-copy { display: flex; flex-direction: column; gap: 4px; margin-bottom: 14px; }
    .step-copy strong { color: var(--text); font-size: var(--text-md); }
    .list-grid { display: grid; gap: 8px; }
    .list-grid-heading, .list-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(190px, 1fr); gap: 16px; align-items: center; }
    .list-grid-heading { padding: 0 12px; color: var(--text-muted); font-size: var(--text-xs); font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
    .list-row { min-height: 52px; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); }
    .list-grid:not(.has-targets) .list-row { grid-template-columns: 1fr; }
    .list-choice { display: flex; min-width: 0; align-items: center; gap: 10px; color: var(--text); font-size: var(--text-base); font-weight: 600; cursor: pointer; }
    .list-choice input { width: 16px; height: 16px; flex: 0 0 auto; }
    .list-choice span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .list-row select:disabled { opacity: .55; }
    .target-list-field { display: grid; gap: 4px; }
    .field-error { color: var(--danger); font-size: var(--text-xs); }
    select[aria-invalid="true"] { border-color: var(--danger); outline-color: var(--danger); }
    .state { display: flex; align-items: center; gap: 8px; min-height: 44px; margin: 0; color: var(--text-muted); font-size: var(--text-base); }
    .eligibility-note { display: flex; align-items: flex-start; gap: 6px; margin: 9px 0 0; color: var(--text-muted); font-size: var(--text-sm); line-height: 1.4; }
    .eligibility-note i { margin-top: 1px; color: var(--success); }
    .error { display: flex; align-items: center; gap: 6px; margin: 12px 0 0; color: var(--danger); font-size: var(--text-base); }
    footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 22px; }
    @media (max-width: 560px) {
      .backdrop { padding: 8px; }
      .dialog { max-height: calc(100dvh - 16px); }
      .list-grid-heading { display: none; }
      .list-grid-heading, .list-row { grid-template-columns: 1fr; gap: 8px; }
    }
  `],
})
export class MirrorCreateDialogComponent implements OnInit {
  private readonly mirrors = inject(BoardMirrorsService);
  readonly sourceBoardId = input.required<string>();
  readonly sourceWorkspaceId = input.required<string>();
  readonly sourceLists = input.required<List[]>();
  readonly mode = input<"outbound" | "inbound">("outbound");
  readonly dismissed = output<void>();
  readonly created = output<void>();
  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly sourceBlockedByIncomingMirror = signal(false);
  readonly validationAttempted = signal(false);
  readonly step = signal<1 | 2>(1);
  readonly targets = signal<MirrorTargetBoard[]>([]);
  readonly targetBoardId = signal("");
  readonly selectedListIds = signal(new Set<string>());
  readonly targetListIds = signal<Record<string, string>>({});
  readonly inboundMode = computed(() => this.mode() === "inbound");
  readonly selectedTarget = computed(() => this.targets().find((board) => board.id === this.targetBoardId()) ?? null);
  readonly effectiveSourceLists = computed(() => this.inboundMode() ? (this.selectedTarget()?.lists ?? []) : this.sourceLists());
  readonly effectiveTargetLists = computed(() => this.inboundMode() ? this.sourceLists() : (this.selectedTarget()?.lists ?? []));
  readonly crossWorkspace = computed(() => this.selectedTarget()?.workspaceId !== this.sourceWorkspaceId());
  readonly dialogTitle = computed(() => this.inboundMode() ? $localize`:Dialog heading:Mirror another board into this board` : $localize`:Dialog heading:Mirror this board`);
  readonly dialogSubtitle = computed(() => this.inboundMode() ? $localize`Add another one-way source to this target board.` : $localize`Create a one-way copy owned by the target board.`);
  readonly directionCopy = computed(() => this.inboundMode()
    ? $localize`Cards are copied from the selected source into this board only. This board remains a target and cannot become a source.`
    : $localize`Cards are copied from this board to the target only. Once linked, the target cannot be used as a source for another mirror.`);
  readonly eligibilityCopy = computed(() => this.inboundMode()
    ? $localize`Only editable sources are shown. Incoming, reverse, chained, and duplicate relationships are hidden.`
    : $localize`Only eligible targets are shown. Existing mirror sources and boards already targeted by this board are hidden.`);
  targetListLabel(listName: string) { return $localize`:Accessible name of a select choosing the target list:Target list for ${listName}:listName:`; }
  readonly targetGroups = computed(() => {
    const groups = new Map<string, { id: string; label: string; workspaceName: string; boards: MirrorTargetBoard[] }>();
    for (const board of this.targets().filter((candidate) => candidate.id !== this.sourceBoardId())) {
      // A standalone board is backed by a hidden, identically named one-board workspace. Grouping
      // those wrappers individually would render the board name twice in the native selector.
      const id = board.workspaceKind === "board"
        ? board.standaloneGroupId
          ? `standalone-group:${board.standaloneGroupId}`
          : `standalone:${board.organisationId}`
        : `workspace:${board.workspaceId}`;
      const group = groups.get(id) ?? {
        id,
        label: board.workspaceKind === "board"
          ? `${board.organisationName} / ${board.standaloneGroupTitle ?? STANDALONE_BOARDS}`
          : `${board.organisationName} / ${board.workspaceName}`,
        workspaceName: board.workspaceKind === "board" ? board.standaloneGroupTitle ?? STANDALONE_BOARDS : board.workspaceName,
        boards: [],
      };
      group.boards.push(board);
      groups.set(id, group);
    }
    return [...groups.values()];
  });
  readonly canCreate = computed(() => {
    if (!this.selectedTarget()) return false;
    if (this.selectedListIds().size === 0) return false;
    return !this.crossWorkspace() || [...this.selectedListIds()].every((id) => Boolean(this.targetListIds()[id]));
  });

  async ngOnInit() {
    try { await this.loadTargets(); }
    catch { this.error.set(this.inboundMode() ? $localize`Source boards could not be loaded.` : $localize`Target boards could not be loaded.`); }
    finally { this.loading.set(false); }
  }

  private async loadTargets() {
    if (this.inboundMode()) {
      const response = await this.mirrors.sourceBoards(this.sourceBoardId());
      this.targets.set(response.sources);
      this.sourceBlockedByIncomingMirror.set(false);
    } else {
      const response = await this.mirrors.targetBoards(this.sourceBoardId());
      this.targets.set(response.targets);
      this.sourceBlockedByIncomingMirror.set(response.sourceBlockedByIncomingMirror);
    }
  }

  chooseTarget(boardId: string) {
    if (boardId && !this.targets().some((board) => board.id === boardId)) {
      this.targetBoardId.set("");
      this.error.set(this.inboundMode() ? $localize`That board is not an eligible source. Choose one of the available boards.` : $localize`That board is not an eligible target. Choose one of the available boards.`);
      return;
    }
    this.targetBoardId.set(boardId);
    this.selectedListIds.set(new Set());
    this.targetListIds.set({});
    this.validationAttempted.set(false);
    this.error.set(null);
  }

  toggleList(sourceListId: string, checked: boolean) {
    this.selectedListIds.update((current) => {
      const next = new Set(current);
      if (checked) next.add(sourceListId); else next.delete(sourceListId);
      return next;
    });
    if (this.canCreate()) this.error.set(null);
    if (!checked || !this.crossWorkspace()) return;
    const sourceName = this.effectiveSourceLists().find((list) => list.id === sourceListId)?.name;
    const nameMatches = this.effectiveTargetLists().filter((list) => list.name === sourceName);
    if (nameMatches.length === 1) this.setTargetList(sourceListId, nameMatches[0]!.id);
  }

  setTargetList(sourceListId: string, targetListId: string) {
    this.targetListIds.update((rows) => ({ ...rows, [sourceListId]: targetListId }));
    if (this.canCreate()) this.error.set(null);
  }

  async create() {
    if (this.saving()) return;
    this.validationAttempted.set(true);
    if (!this.selectedTarget()) {
      this.step.set(1);
      this.error.set(this.inboundMode() ? $localize`Choose an eligible source board.` : $localize`Choose an eligible target board.`);
      return;
    }
    if (this.selectedListIds().size === 0) {
      this.error.set($localize`Select at least one source list to mirror.`);
      return;
    }
    if (!this.canCreate()) {
      this.error.set($localize`Choose a target list for every selected source list.`);
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      const sourceBoardId = this.inboundMode() ? this.targetBoardId() : this.sourceBoardId();
      const targetBoardId = this.inboundMode() ? this.sourceBoardId() : this.targetBoardId();
      await this.mirrors.create(sourceBoardId, {
        targetBoardId,
        lists: [...this.selectedListIds()].map((sourceListId) => ({ sourceListId, ...(this.crossWorkspace() && { targetListId: this.targetListIds()[sourceListId] }) })),
      });
      this.created.emit();
      this.dismissed.emit();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // The topology may have changed while this dialog was open. Drop the now-stale selection
        // and refresh server-filtered targets instead of inviting the user to submit it again.
        this.step.set(1);
        this.targetBoardId.set("");
        this.selectedListIds.set(new Set());
        this.targetListIds.set({});
        this.validationAttempted.set(false);
        this.loading.set(true);
        try { await this.loadTargets(); }
        catch { /* Keep the actionable topology conflict below; reopening retries discovery. */ }
        finally { this.loading.set(false); }
        this.error.set(this.inboundMode()
          ? $localize`That source is no longer available. Reverse, chained, and duplicate board mirrors are not allowed. Choose another eligible board.`
          : $localize`That target is no longer available. Reverse, chained, and duplicate board mirrors are not allowed. Choose another eligible board.`);
      } else {
        this.error.set(error instanceof ApiError && error.body && typeof error.body === "object" && "message" in error.body ? String(error.body.message) : $localize`The mirror could not be created.`);
      }
    } finally { this.saving.set(false); }
  }
}
