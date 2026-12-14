import { Injectable, computed, inject, signal } from "@angular/core";
import type { ColorToken } from "@kanera/shared/colors";
import type { ServerToClientEvents, WireNote, WireNoteLock } from "@kanera/shared/events";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { SocketService } from "../../core/realtime/socket.service";
import type { NoteScopeValue } from "./notes.types";

interface ScopeContext {
  workspaceId: string;
  boardId: string | null;
}

/**
 * Per-route NotesState. Holds both personal and team notes for whichever scope
 * (workspace or board) is active, fetches them, and consumes the realtime
 * events so multiple tabs stay in sync.
 *
 * Lifecycle:
 *   - call init(ctx) once when the view mounts.
 *   - call dispose() when the view tears down to detach socket handlers.
 */
@Injectable()
export class NotesState {
  private readonly api = inject(ApiClient);
  private readonly offlineCache = inject(OfflineCacheService);
  private readonly sockets = inject(SocketService);

  private ctx: ScopeContext | null = null;
  private detach: (() => void) | null = null;
  private initVersion = 0;
  private mutationVersion = 0;
  private refreshVersion = 0;
  private reconnectPending = false;

  readonly loading = signal(false);
  readonly notes = signal<WireNote[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly locks = signal<Record<string, WireNoteLock>>({});
  readonly online = this.sockets.displayedOnline;

  readonly personalNotes = computed(() => this.notes().filter((n) => n.scope === "personal"));
  readonly teamNotes = computed(() => this.notes().filter((n) => n.scope === "team"));

  context(): ScopeContext | null {
    return this.ctx;
  }

  async init(ctx: ScopeContext) {
    const initVersion = ++this.initVersion;
    this.detach?.();
    this.detach = null;
    this.ctx = ctx;
    this.notes.set([]);
    this.selectedId.set(null);
    this.locks.set({});
    this.loading.set(true);
    this.attachSocket();
    const mutation = this.mutationVersion;
    try {
      const [personal, team] = await Promise.all([
        this.fetchScope("personal", ctx),
        this.fetchScope("team", ctx),
      ]);
      // Route components can be reused while their board/workspace inputs change. Ignore a slower
      // response from the previous notes section so it cannot replace the current section's notes.
      if (initVersion !== this.initVersion) return;
      if (mutation !== this.mutationVersion) { this.reconnectPending = true; }
      else {
        this.notes.set([...personal, ...team]);
        this.persistSnapshot();
      }
    } catch (error) {
      if (error instanceof ApiError && [403, 404].includes(error.status)) {
        if (ctx.boardId) await this.offlineCache.revokeBoardAccess(ctx.boardId);
        throw error;
      }
      const cached = await this.offlineCache.loadNotes(ctx.workspaceId, ctx.boardId).catch(() => null);
      if (initVersion !== this.initVersion) return;
      if (!cached) throw error;
      this.notes.set(cached.notes);
    } finally {
      if (initVersion === this.initVersion) {
        this.loading.set(false);
        if (this.reconnectPending) { this.reconnectPending = false; void this.reconcile(); }
      }
    }
    if (initVersion !== this.initVersion) return;
  }

  // Socket events missed during an outage are not replayed. Replace both scopes after rejoining,
  // retaining the selection and refusing to overwrite mutations received during the request.
  private async reconcile(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const initVersion = this.initVersion;
    const request = ++this.refreshVersion;
    const mutation = this.mutationVersion;
    try {
      const [personal, team] = await Promise.all([this.fetchScope("personal", ctx), this.fetchScope("team", ctx)]);
      if (initVersion !== this.initVersion || request !== this.refreshVersion) return;
      if (mutation !== this.mutationVersion) { void this.reconcile(); return; }
      this.notes.set([...personal, ...team]);
      this.locks.set({});
      if (!this.notes().some((note) => note.id === this.selectedId())) this.selectedId.set(null);
      this.persistSnapshot();
    } catch (error) {
      if (initVersion !== this.initVersion || request !== this.refreshVersion) return;
      if (error instanceof ApiError && [403, 404].includes(error.status)) {
        this.notes.set([]);
        this.selectedId.set(null);
        if (ctx.boardId) await this.offlineCache.revokeBoardAccess(ctx.boardId).catch(() => undefined);
      }
    }
  }

  dispose() {
    this.initVersion++;
    this.detach?.();
    this.detach = null;
    this.ctx = null;
    this.notes.set([]);
    this.locks.set({});
    this.selectedId.set(null);
  }

  private basePath(ctx = this.ctx): string {
    if (!ctx) throw new Error("NotesState not initialised");
    return ctx.boardId
      ? `/boards/${ctx.boardId}/notes`
      : `/workspaces/${ctx.workspaceId}/notes`;
  }

  private async fetchScope(scope: NoteScopeValue, ctx: ScopeContext): Promise<WireNote[]> {
    return this.api.get<WireNote[]>(`${this.basePath(ctx)}?scope=${scope}`);
  }

  async createNote(input: {
    scope: NoteScopeValue;
    parentNoteId: string | null;
    title?: string;
    icon?: string | null;
  }): Promise<WireNote> {
    this.assertOnline();
    const note = await this.api.post<WireNote>(this.basePath(), {
      scope: input.scope,
      parentNoteId: input.parentNoteId,
      title: input.title ?? "",
      icon: input.icon ?? null,
    });
    if (this.upsertNote(note)) this.persistSnapshot();
    return note;
  }

  async updateNote(
    id: string,
    patch: { title?: string; content?: string; icon?: string | null; color?: ColorToken | null; baseUpdatedAt?: string },
  ): Promise<WireNote> {
    this.assertOnline();
    const note = await this.api.patch<WireNote>(`/notes/${id}`, patch);
    if (this.upsertNote(note)) this.persistSnapshot();
    return note;
  }

  async moveNote(
    id: string,
    parentNoteId: string | null,
    anchor: { afterNoteId?: string | null; beforeNoteId?: string | null },
  ): Promise<void> {
    this.assertOnline();
    const body = {
      parentNoteId,
      ...(anchor.afterNoteId !== undefined ? { afterNoteId: anchor.afterNoteId } : {}),
      ...(anchor.beforeNoteId !== undefined ? { beforeNoteId: anchor.beforeNoteId } : {}),
    };
    const moved = await this.api.patch<{ id: string; position: string; parentNoteId: string | null }>(
      `/notes/${id}/move`,
      body,
    );
    this.notes.update((rows) =>
      rows.map((n) => (n.id === id ? { ...n, position: moved.position, parentNoteId: moved.parentNoteId } : n)),
    );
    this.persistSnapshot();
  }

  /**
   * Take a note and its sub-notes out of the tree without deleting them yet. Returns the handles an
   * undo toast needs: `restore` puts every removed row back and re-selects the note, `commit` sends
   * the DELETE (the server cascades to descendants). A failed commit restores the rows so the tree
   * never shows less than what exists.
   */
  hideNote(id: string): { restore: () => void; commit: () => Promise<void> } {
    this.assertOnline();
    const removed = this.removeWithDescendants(id);
    const wasSelected = removed.some((n) => n.id === this.selectedId()) || this.selectedId() === null;
    this.persistSnapshot();
    const restore = () => {
      const present = new Set(this.notes().map((n) => n.id));
      this.notes.update((rows) => [...rows, ...removed.filter((n) => !present.has(n.id))]);
      if (wasSelected) this.selectedId.set(id);
      this.persistSnapshot();
    };
    return {
      restore,
      commit: async () => {
        try {
          await this.api.delete(`/notes/${id}`);
        } catch (error) {
          restore();
          throw error;
        }
      },
    };
  }

  async fetchOne(id: string): Promise<WireNote> {
    const note = await this.api.get<WireNote>(`/notes/${id}`);
    if (this.upsertNote(note)) this.persistSnapshot();
    return note;
  }

  async acquireLock(id: string): Promise<WireNoteLock> {
    this.assertOnline();
    const lock = await this.api.post<WireNoteLock>(`/notes/${id}/lock`, {});
    this.applyLock(lock);
    return lock;
  }

  async releaseLock(id: string): Promise<void> {
    if (!this.online()) return;
    await this.api.post<unknown>(`/notes/${id}/unlock`, {});
    this.clearLock(id);
  }

  lockFor(note: WireNote | null): WireNoteLock | null {
    if (!note?.editingUserId || !note.editingExpiresAt) return null;
    const expiresAt = typeof note.editingExpiresAt === "string" ? note.editingExpiresAt : note.editingExpiresAt.toISOString();
    const lock = this.locks()[note.id];
    return lock ?? {
      noteId: note.id,
      editingUserId: note.editingUserId,
      editingUserName: $localize`:Fallback name for an unknown person editing a note:Someone`,
      editingUserAvatarUrl: null,
      editingExpiresAt: expiresAt,
    };
  }

  isLockExpired(lock: Pick<WireNoteLock, "editingExpiresAt"> | null): boolean {
    if (!lock) return true;
    return new Date(lock.editingExpiresAt).getTime() <= Date.now();
  }

  receiveLock(lock: WireNoteLock) {
    this.applyLock(lock);
  }

  private receiveNote(note: WireNote) {
    if (!this.isCurrentScope(note)) return;
    if (this.upsertNote(note)) this.persistSnapshot();
  }

  private upsertNote(note: WireNote): boolean {
    const rows = this.notes();
    const existing = rows.findIndex((row) => row.id === note.id);
    const current = rows[existing];
    // Attachment reads, saves and realtime echoes can finish out of order. Never roll an
    // acknowledged body back. Equal revisions still carry fresh media URLs and lock metadata.
    if (current && new Date(note.updatedAt).getTime() < new Date(current.updatedAt).getTime()) return false;
    // A local HTTP result and its realtime echo describe the same complete row. Preserve identity
    // so neither the note tree/editor nor the offline cache process that acknowledgement twice.
    // Dates arrive as strings over HTTP/socket and as Dates from older IndexedDB snapshots.
    const comparable = (value: unknown) => value instanceof Date ? value.toISOString() : value;
    if (current && Object.keys(current).length === Object.keys(note).length
      && Object.entries(note).every(([key, value]) => comparable(current[key as keyof WireNote]) === comparable(value))) return false;
    if (existing === -1) this.notes.set([...rows, note]);
    else {
      const next = rows.slice();
      next[existing] = note;
      this.notes.set(next);
    }
    return true;
  }

  private persistSnapshot() {
    this.mutationVersion++;
    if (!this.ctx) return;
    void this.offlineCache.saveNotes(this.ctx.workspaceId, this.ctx.boardId, this.notes()).catch(() => undefined);
  }

  private assertOnline() {
    if (!this.online()) {
      throw new Error($localize`:Error shown when a change is attempted offline:You're offline - changes are paused`);
    }
  }

  private applyLock(lock: WireNoteLock) {
    this.locks.update((locks) => ({ ...locks, [lock.noteId]: lock }));
    this.notes.update((rows) =>
      rows.map((n) =>
        n.id === lock.noteId
          ? { ...n, editingUserId: lock.editingUserId, editingExpiresAt: new Date(lock.editingExpiresAt) as unknown as Date | null }
          : n,
      ),
    );
  }

  private clearLock(noteId: string) {
    this.locks.update((locks) => {
      const next = { ...locks };
      delete next[noteId];
      return next;
    });
    this.notes.update((rows) =>
      rows.map((n) => (n.id === noteId ? { ...n, editingUserId: null, editingExpiresAt: null } : n)),
    );
  }

  /** Drops the note and every descendant from the tree; returns the removed rows for restore. */
  private removeWithDescendants(id: string): WireNote[] {
    let removed: WireNote[] = [];
    this.notes.update((rows) => {
      const toRemove = new Set<string>([id]);
      let added = true;
      while (added) {
        added = false;
        for (const n of rows) {
          if (n.parentNoteId && toRemove.has(n.parentNoteId) && !toRemove.has(n.id)) {
            toRemove.add(n.id);
            added = true;
          }
        }
      }
      removed = rows.filter((n) => toRemove.has(n.id));
      return rows.filter((n) => !toRemove.has(n.id));
    });
    if (this.selectedId() && this.notes().every((n) => n.id !== this.selectedId())) {
      this.selectedId.set(null);
    }
    return removed;
  }

  private isCurrentScope(note: { workspaceId: string; boardId: string | null }): boolean {
    if (!this.ctx) return false;
    return note.workspaceId === this.ctx.workspaceId && note.boardId === this.ctx.boardId;
  }

  private attachSocket() {
    const socket = this.sockets.connect();
    let leaveWorkspace: (() => void) | null = null;
    let hiddenAt: number | null = null;
    const onConnect = () => {
      if (this.loading()) this.reconnectPending = true;
      else void this.reconcile();
    };
    const onVisible = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (document.visibilityState !== "visible") return;
      const shortHiddenSwitch = hiddenAt !== null && Date.now() - hiddenAt < 60_000;
      hiddenAt = null;
      // Skip redundant full note reloads on brief tab switches while the realtime socket stayed
      // connected; still reconcile after long absences, disconnects, or direct foreground events.
      if (!socket.connected || !shortHiddenSwitch) onConnect();
    };
    socket.on("connect", onConnect);
    document.addEventListener("visibilitychange", onVisible);
    const leaveBoard = this.ctx?.boardId ? this.sockets.joinBoard(this.ctx.boardId) : null;
    // Workspace-scoped team notes ride on the workspace room; board-scoped notes
    // ride on the board room (which the board page already joins).
    if (!this.ctx?.boardId && this.ctx) {
      leaveWorkspace = this.sockets.joinWorkspace(this.ctx.workspaceId);
    }

    const handlers: Partial<ServerToClientEvents> = {
      "note:created": ({ note }) => {
        if (!this.isCurrentScope(note)) return;
        if (this.upsertNote(note)) this.persistSnapshot();
      },
      "note:updated": ({ note }) => {
        if (!this.isCurrentScope(note)) return;
        if (this.upsertNote(note)) this.persistSnapshot();
      },
      "note:attachment:created": ({ note }) => this.receiveNote(note),
      "note:attachment:deleted": ({ note }) => this.receiveNote(note),
      "note:moved": ({ noteId, parentNoteId, position }) => {
        if (!this.notes().some((n) => n.id === noteId)) return;
        this.notes.update((rows) =>
          rows.map((n) => (n.id === noteId ? { ...n, parentNoteId, position } : n)),
        );
        this.persistSnapshot();
      },
      "note:rebalanced": ({ positions }) => {
        const byId = new Map(positions.map((p) => [p.id, p.position]));
        if (!this.notes().some((n) => byId.has(n.id))) return;
        this.notes.update((rows) =>
          rows.map((n) => {
            const position = byId.get(n.id);
            return position ? { ...n, position } : n;
          }),
        );
        this.persistSnapshot();
      },
      "note:deleted": ({ noteId }) => {
        if (!this.notes().some((n) => n.id === noteId)) return;
        this.removeWithDescendants(noteId);
        this.persistSnapshot();
      },
      "note:locked": (lock) => this.applyLock(lock),
      "note:unlocked": ({ noteId }) => {
        this.clearLock(noteId);
      },
    };

    for (const [event, handler] of Object.entries(handlers)) {
      socket.on(event as keyof ServerToClientEvents, handler as never);
    }

    this.detach = () => {
      socket.off("connect", onConnect);
      document.removeEventListener("visibilitychange", onVisible);
      leaveBoard?.();
      for (const [event, handler] of Object.entries(handlers)) {
        socket.off(event as keyof ServerToClientEvents, handler as never);
      }
      leaveWorkspace?.();
    };
  }
}
