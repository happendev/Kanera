import type {
  OnChanges,
  OnDestroy,
  OnInit,
  SimpleChanges,
} from "@angular/core";
import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from "@angular/core";
import type { TemplateRef } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { ActivatedRoute, Router } from "@angular/router";
import type { WireBoardMemberUser, WireWorkspaceMember } from "@kanera/shared/events";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { ApiError } from "../../core/api/api.client";
import { notesSelectionKey, notesTabKey } from "../../core/browser/browser-contracts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { SegmentedComponent, type SegmentedOption } from "../../shared/segmented.component";
import { ToastService } from "../../shared/toast.service";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { NoteEditorComponent } from "./note-editor.component";
import { NotesTreeComponent } from "./notes-tree.component";
import type { NoteMoveRequest } from "./note-tree-drop";
import { NotesState } from "./notes.service";
import type { NoteScopeValue } from "./notes.types";
import { appLocale } from "../../core/i18n/locale";

// Also the title given to new notes, so it is written in the creator's language.
const UNTITLED = $localize`:Fallback title for a note without one:Untitled`;

/**
 * Shared two-pane Notes view used by both the board Notes view and the
 * workspace-level Notes page. Owns scope tab state (My / Team) and a single
 * selected-note signal.
 */
@Component({
  selector: "k-notes-view",
  standalone: true,
  imports: [NgTemplateOutlet, SegmentedComponent, NotesTreeComponent, NoteEditorComponent, TooltipDirective],
  providers: [NotesState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="nv-shell" [class.sidebar-open]="sidebarOpen()">
      <div class="nv-backdrop" (click)="closeSidebar()" aria-hidden="true"></div>
      <aside class="nv-sidebar">
        <!-- A host with a page toolbar (the board) renders the scope switch and New note there
             (hostRendersControls), so the board's header keeps its two rows on Notes too. -->
        @if (!hostRendersControls()) {
        <div class="nv-tabs">
          <ng-container [ngTemplateOutlet]="scopeTemplate" />
        </div>
        }
        <div class="nv-tab-description">
          {{ tabDescription() }}
        </div>
        @if (!hostRendersControls()) {
        <div class="nv-toolbar">
          <button class="nv-new-btn" type="button" (click)="createRoot()" [disabled]="!canEdit()" [kTooltip]="editRestrictionMessage()">
            <i aria-hidden="true" class="ti ti-plus"></i>
            <span i18n="Button: create a note">New note</span>
          </button>
        </div>
        }
        @if (editRestrictionMessage(); as message) {
          <div class="nv-readonly-notice" role="status">
            <i aria-hidden="true" class="ti ti-lock"></i>
            <span>{{ message }}</span>
          </div>
        }
        <div class="nv-tree">
          @if (state.loading()) {
            <div class="nv-loading">
              <i aria-hidden="true" class="ti ti-loader-2"></i>
              <span i18n="Loading indicator">Loading…</span>
            </div>
          } @else {
            <k-notes-tree
              [items]="visibleNotes()"
              [selectedId]="state.selectedId()"
              [currentUserId]="currentUserId()"
              [canEdit]="canEdit()"
              (selectNote)="selectNote($event)"
              (newChild)="createChild($event)"
              (noteDuplicate)="duplicateNote($event)"
              (noteDelete)="deleteNote($event)"
              (move)="moveNote($event)" />
          }
        </div>
      </aside>
      <section class="nv-main">
        <button
          type="button"
          class="nv-sidebar-toggle"
          (click)="toggleSidebar()"
          [attr.aria-label]="sidebarOpen() ? closeSidebarLabel : openSidebarLabel">
          <i aria-hidden="true" [class]="sidebarOpen() ? 'ti ti-x' : 'ti ti-notes'"></i>
          @if (sidebarOpen()) {
            <span i18n="Button: close the notes sidebar">Close</span>
          } @else {
            <span i18n="Button: open the notes sidebar on small screens">Notes menu</span>
          }
        </button>
        <k-note-editor [note]="selectedNote()" [mentionMembers]="editorMentionMembers()" [canEdit]="canEdit()" />
      </section>
    </div>

    <ng-template #scopeTemplate>
      <k-segmented
        [options]="tabOptions"
        [value]="activeTab()"
        [showLabels]="true"
        ariaLabel="Notes"
        i18n-ariaLabel="Label for the Team / My notes switch"
        (valueChange)="setTab($event)"
      />
    </ng-template>

    <ng-template #newNoteTemplate>
      <span class="nv-host-new" [kTooltip]="editRestrictionMessage()">
        <button class="k-toolbar-btn is-primary nv-host-new-btn" type="button" (click)="createRoot()" [disabled]="!canEdit()">
          <i aria-hidden="true" class="ti ti-plus"></i>
          <span i18n="Button: create a note">New note</span>
        </button>
      </span>
    </ng-template>
  `,
  styleUrl: "./notes-view.component.scss",
})
export class NotesViewComponent implements OnInit, OnChanges, OnDestroy {
  protected readonly state = inject(NotesState);
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly toasts = inject(ToastService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly unsavedWork = inject(UnsavedWorkService);

  readonly workspaceId = input.required<string>();
  readonly boardId = input<string | null>(null);
  readonly contextName = input("");
  readonly noteId = input<string | undefined>();
  readonly mentionMembers = input<WireBoardMemberUser[] | null>(null);
  // Team-note mutations use different API gates depending on the host (board editor versus any
  // workspace member), so the host supplies the effective role instead of this shared view guessing.
  readonly canEditTeamRole = input(false);
  /**
   * On where the host places the scope switch (`scope`) and New note (`newNote`) in its own page
   * toolbar, so the notes sidebar no longer repeats them.
   */
  readonly hostRendersControls = input(false);
  /** Narrows the tree to notes whose title matches, keeping their parents so each match stays in place. */
  readonly searchQuery = input("");
  private readonly scopeTemplate = viewChild.required<TemplateRef<unknown>>("scopeTemplate");
  private readonly newNoteTemplate = viewChild.required<TemplateRef<unknown>>("newNoteTemplate");
  private readonly hostRendered = signal(false);
  /** Null until rendered once, so the host never renders the templates before the inputs are bound. */
  readonly hostControls = computed(() =>
    this.hostRendered() ? { scope: this.scopeTemplate(), newNote: this.newNoteTemplate() } : null,
  );

  // Shared team notes come first and open by default; a viewer's last-picked tab still wins (restoreActiveTab).
  readonly activeTab = signal<NoteScopeValue>("team");
  readonly tabOptions: SegmentedOption<NoteScopeValue>[] = [
    { id: "team", icon: "users", label: $localize`:Notes tab - notes shared with the team:Team` },
    { id: "personal", icon: "user", label: $localize`:Notes tab - the viewer's private notes:My notes` },
  ];
  readonly sidebarOpen = signal(false);
  protected readonly closeSidebarLabel = $localize`:Button label:Close notes sidebar`;
  protected readonly openSidebarLabel = $localize`:Button label:Open notes sidebar`;
  readonly tabDescription = computed(() => {
    if (this.activeTab() === "team") return $localize`:Description under the Team notes tab:Notes shared with the team`;
    const name = this.contextName().trim();
    if (this.boardId()) {
      return name
        ? $localize`:Description under the My notes tab on a board:Your private notes for board ${name}:boardName:`
        : $localize`:Description under the My notes tab on a board:Your private notes for this board`;
    }
    return name
      ? $localize`:Description under the My notes tab on a workspace:Your private notes for workspace ${name}:workspaceName:`
      : $localize`:Description under the My notes tab on a workspace:Your private notes for this workspace`;
  });
  readonly workspaceMentionMembers = signal<WireBoardMemberUser[]>([]);
  readonly currentUserId = computed(() => this.auth.user()?.id ?? null);
  readonly canEditPersonal = computed(() => this.state.online());
  readonly canEditTeam = computed(() => this.state.online() && this.canEditTeamRole());
  readonly canEdit = computed(() =>
    this.activeTab() === "personal" ? this.canEditPersonal() : this.canEditTeam(),
  );
  readonly editRestrictionMessage = computed(() => {
    if (!this.state.online()) return $localize`:Notice while offline:You're offline - changes are paused.`;
    if (this.activeTab() !== "team" || this.canEditTeamRole()) return null;
    return $localize`:Notice to board observers on the Team notes tab:Team notes are read-only for board observers.`;
  });
  readonly editorMentionMembers = computed(() => this.mentionMembers() ?? this.workspaceMentionMembers());

  readonly visibleNotes = computed(() => {
    const tab = this.activeTab();
    const inScope = this.state.notes().filter((n) => n.scope === tab);
    const query = this.searchQuery().trim().toLocaleLowerCase(appLocale());
    if (!query) return inScope;
    // A match keeps its ancestors, so it shows where it lives in the tree rather than as an orphan.
    const byId = new Map(inScope.map((note) => [note.id, note]));
    const keep = new Set<string>();
    for (const note of inScope) {
      if (!(note.title || UNTITLED).toLocaleLowerCase(appLocale()).includes(query)) continue;
      let current: typeof note | undefined = note;
      while (current && !keep.has(current.id)) {
        keep.add(current.id);
        current = current.parentNoteId ? byId.get(current.parentNoteId) : undefined;
      }
    }
    return inScope.filter((note) => keep.has(note.id));
  });

  readonly selectedNote = computed(() => {
    const id = this.state.selectedId();
    if (!id) return null;
    return this.state.notes().find((n) => n.id === id) ?? null;
  });

  constructor() {
    afterNextRender(() => this.hostRendered.set(true));
  }

  private initialized = false;
  private loadVersion = 0;

  async ngOnInit() {
    this.initialized = true;
    await this.loadSection();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (!this.initialized) return;
    if (changes["workspaceId"] || changes["boardId"]) {
      void this.loadSection();
      return;
    }
    if (changes["noteId"] && !changes["noteId"].firstChange) {
      this.restoreSelectedNote();
    }
  }

  private async loadSection() {
    const loadVersion = ++this.loadVersion;
    const wsId = this.workspaceId();
    const boardId = this.boardId();
    this.activeTab.set("team");
    this.restoreActiveTab();
    if (!this.mentionMembers()) this.workspaceMentionMembers.set([]);
    try {
      await this.state.init({ workspaceId: wsId, boardId });
      if (loadVersion !== this.loadVersion) return;
      this.restoreSelectedNote();
      // Mention suggestions need the network; reading a cached note must not wait for them or
      // lose its selection when that optional request fails during an outage.
      if (!this.mentionMembers()) await this.loadWorkspaceMentionMembers(wsId).catch(() => undefined);
    } catch (err) {
      if (loadVersion !== this.loadVersion) return;
      console.error("Failed to load notes", err);
    }
  }

  ngOnDestroy() {
    this.loadVersion++;
    this.state.dispose();
  }

  private storageKey(): string | null {
    const wsId = this.workspaceId();
    if (!wsId) return null;
    const boardId = this.boardId();
    return notesTabKey(boardId ?? "ws", wsId);
  }

  private selectionStorageKey(section: NoteScopeValue): string | null {
    const wsId = this.workspaceId();
    if (!wsId) return null;
    return notesSelectionKey(this.boardId() ?? "ws", wsId, section);
  }

  private restoreActiveTab() {
    const key = this.storageKey();
    const stored = key ? localStorage.getItem(key) : null;
    if (stored === "team" || stored === "personal") this.activeTab.set(stored);
  }

  setTab(tab: NoteScopeValue) {
    if (tab === this.activeTab() || !this.unsavedWork.confirmNavigation()) return;
    this.activeTab.set(tab);
    const key = this.storageKey();
    if (key) localStorage.setItem(key, tab);
    this.restoreSectionSelection(tab);
  }

  toggleSidebar() {
    this.sidebarOpen.update((v) => !v);
  }

  closeSidebar() {
    this.sidebarOpen.set(false);
  }

  selectNote(id: string) {
    if (id === this.state.selectedId() || !this.unsavedWork.confirmNavigation()) return;
    this.state.selectedId.set(id);
    this.rememberSelection(this.activeTab(), id);
    this.writeSelectedNoteToUrl(id);
    this.closeSidebar();
  }

  async createRoot() {
    if (!this.canEdit() || !this.unsavedWork.confirmNavigation()) return;
    try {
      const note = await this.state.createNote({
        scope: this.activeTab(),
        parentNoteId: null,
        title: UNTITLED,
      });
      this.state.selectedId.set(note.id);
      this.rememberSelection(note.scope, note.id);
      this.writeSelectedNoteToUrl(note.id);
    } catch (err) {
      console.error("Failed to create note", err);
    }
  }

  async createChild(parentId: string | null) {
    if (!this.canEdit() || !this.unsavedWork.confirmNavigation()) return;
    try {
      const note = await this.state.createNote({
        scope: this.activeTab(),
        parentNoteId: parentId,
        title: UNTITLED,
      });
      this.state.selectedId.set(note.id);
      this.rememberSelection(note.scope, note.id);
      this.writeSelectedNoteToUrl(note.id);
    } catch (err) {
      console.error("Failed to create note", err);
    }
  }

  async duplicateNote(id: string) {
    if (!this.canEdit() || !this.unsavedWork.confirmNavigation()) return;
    const source = this.state.notes().find((n) => n.id === id);
    if (!source) return;
    try {
      const note = await this.state.createNote({
        scope: source.scope,
        parentNoteId: source.parentNoteId,
        title: this.duplicateTitle(source.title),
        icon: source.icon,
      });
      if (source.content) {
        await this.state.updateNote(note.id, {
          content: source.content,
          baseUpdatedAt: this.wireTimestamp(note.updatedAt),
        });
      }
      this.state.selectedId.set(note.id);
      this.activeTab.set(note.scope);
      const key = this.storageKey();
      if (key) localStorage.setItem(key, note.scope);
      this.rememberSelection(note.scope, note.id);
      this.writeSelectedNoteToUrl(note.id);
    } catch (err) {
      console.error("Failed to duplicate note", err);
    }
  }

  async deleteNote(id: string) {
    if (!this.canEdit()) return;
    const note = this.state.notes().find((n) => n.id === id);
    const title = note?.title?.trim() || UNTITLED;
    const hasChildren = this.state.notes().some((n) => n.parentNoteId === id);
    // Undo instead of confirm: the note (and its sub-notes) leave the tree at once and the DELETE
    // waits for the toast. Undo restores the rows and the selection.
    const wasSelected = this.state.selectedId() === id;
    const { restore, commit } = this.state.hideNote(id);
    if (this.state.selectedId() === null) this.restoreSectionSelection(this.activeTab());
    this.toasts.undoable({
      message: hasChildren
        ? $localize`:Undo toast after deleting a note with sub-notes:Note "${title}:title:" and its sub-notes deleted.`
        : $localize`:Undo toast after deleting a note:Note "${title}:title:" deleted.`,
      icon: "trash",
      undo: () => {
        restore();
        if (wasSelected) this.writeSelectedNoteToUrl(id);
      },
      commit: async () => {
        try {
          await commit();
        } catch (err) {
          console.error("Failed to delete note", err);
          this.toasts.info($localize`:Toast when deleting a note failed:Couldn't delete "${title}:title:".`, "alert-triangle");
        }
      },
    });
  }

  async moveNote(request: NoteMoveRequest) {
    if (!this.canEdit()) return;
    try {
      await this.state.moveNote(request.noteId, request.newParentId, {
        afterNoteId: request.afterNoteId,
        beforeNoteId: request.beforeNoteId,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Cycle or other conflict — refetch a clean snapshot.
        console.warn("Note move rejected:", err.body);
      } else {
        console.error("Failed to move note", err);
      }
    }
  }

  private restoreSelectedNote() {
    const noteId = this.noteId();
    if (noteId) {
      const note = this.state.notes().find((candidate) => candidate.id === noteId);
      if (note) {
        this.activeTab.set(note.scope);
        const key = this.storageKey();
        if (key) localStorage.setItem(key, note.scope);
        this.state.selectedId.set(note.id);
        this.rememberSelection(note.scope, note.id);
        return;
      }
    }
    this.restoreSectionSelection(this.activeTab());
  }

  /**
   * Each My/Team section remembers its own note within a board or workspace. Falling back to the
   * first note prevents a previously unvisited or deleted selection from opening an empty editor.
   */
  private restoreSectionSelection(section: NoteScopeValue) {
    const notes = this.state.notes().filter((note) => note.scope === section);
    const key = this.selectionStorageKey(section);
    const rememberedId = key ? localStorage.getItem(key) : null;
    const note = notes.find((candidate) => candidate.id === rememberedId) ?? notes[0] ?? null;
    this.state.selectedId.set(note?.id ?? null);
    if (note) {
      this.rememberSelection(section, note.id);
    } else if (key) {
      localStorage.removeItem(key);
    }
    this.writeSelectedNoteToUrl(note?.id ?? null);
  }

  private rememberSelection(section: NoteScopeValue, noteId: string) {
    const key = this.selectionStorageKey(section);
    if (key) localStorage.setItem(key, noteId);
  }

  private writeSelectedNoteToUrl(noteId: string | null) {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { noteId },
      queryParamsHandling: "merge",
      replaceUrl: true,
    });
  }

  private duplicateTitle(title: string): string {
    const base = title.trim() || UNTITLED;
    const copyOf = (text: string) => $localize`:Title of a duplicated note:${text}:title: copy`;
    // Note titles are capped at 200 characters; trim the original rather than the translated suffix.
    const full = copyOf(base);
    if (full.length <= 200) return full;
    const overflow = full.length - 200;
    return copyOf(base.slice(0, base.length - overflow).trimEnd());
  }

  private wireTimestamp(value: string | Date): string {
    return value instanceof Date ? value.toISOString() : value;
  }

  private async loadWorkspaceMentionMembers(workspaceId: string) {
    const rows = await this.api.get<WireWorkspaceMember[]>(`/workspaces/${workspaceId}/members`);
    this.workspaceMentionMembers.set(rows
      .map((row) => ({
        userId: row.userId,
        displayName: row.displayName ?? row.email ?? "",
        avatarUrl: row.avatarUrl ?? null,
        role: row.role,
        source: "workspace" as const,
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, appLocale())));
  }
}
