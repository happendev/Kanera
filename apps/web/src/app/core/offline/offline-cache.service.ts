import { sessionStorageBlocked, CLEANUP_PENDING_KEY } from "../browser/session-storage";
import type { WorkspaceFeatures } from "@kanera/shared/workspace-features";
import { Injectable, signal } from "@angular/core";
import type { DependencyGraphResponse, HomeTodayResponse, PendingBoardInvitationSummary, SavedWorkView, WorkCatalog, WorkQueryResponse, WorkPrioritiesResponse, WorkViewDefinition } from "@kanera/shared/dto";
import type { CardAttachmentRow, CardFeedItem, WireBoardMemberUser, WireCard, WireCardDetail, WireCardLabel, WireCardSummary, WireChecklistTemplate, WireList, WireNote, WireSeparator } from "@kanera/shared/events";
import type {
  Board,
  BoardSeparator,
  BoardGroup,
  Card,
  CardAssignee,
  CardCustomFieldValue,
  CardLabel,
  CardLabelAssignment,
  CustomField,
  List,
  BoardRole,
  StandaloneBoardGroup,
  Workspace,
} from "@kanera/shared/schema";
import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction, type StoreValue } from "idb";

export type HomeWorkspaceMember = {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  role: "admin" | "member";
};

export type HomeBoardWithStats = {
  id: string;
  workspaceId: string;
  groupId: string | null;
  standaloneGroupId: string | null;
  name: string;
  icon: string | null;
  iconColor: string | null;
  backgroundGradient: string | null;
  position: string;
  /** Effective board permission returned by /home/boards. Older cached shells may omit it. */
  viewerRole?: BoardRole;
  /** Present only for downgrade-archived boards retained in the navigation directory. */
  disabledByPlan?: boolean;
  myCards: number;
  myOverdue: number;
};

export type HomeDueSoonCard = {
  // For cards, `id` is the card id. For checklist items, `id` is the item id (unique, used as
  // the track key) and `cardId` is the parent card to deep-link to (items have no own route).
  kind: "card" | "checklistItem";
  id: string;
  cardId?: string;
  cardTitle?: string;
  itemText?: string;
  boardId: string;
  workspaceId: string;
  title: string;
  boardName: string;
  boardIcon: string | null;
  dueDateLocalDate: string;
  dueDateSlot: "anyTime" | "morning" | "afternoon" | "endOfWorkDay" | null;
  dueDateTimezone: string | null;
};

export type HomeGroup = {
  workspace: Workspace & { role: string };
  boardGroups: BoardGroup[];
  boards: (Board | HomeBoardWithStats)[];
  members: HomeWorkspaceMember[];
};

export type GuestHomeGroup = {
  workspace: Workspace & { role: string };
  clientName: string;
  boardGroups: BoardGroup[];
  boards: HomeBoardWithStats[];
};

export type HomeResponse = {
  groups: HomeGroup[];
  guestGroups: GuestHomeGroup[];
  standaloneBoardGroups?: StandaloneBoardGroup[];
  /** The viewer's starred boards in sidebar order, already limited to boards in this directory. */
  starredBoardIds?: string[];
  dueSoon: HomeDueSoonCard[];
  // Count of overdue assigned checklist items across accessible boards. Kept separate from the
  // card-based per-board overdue stats so the UI can surface it as its own chip without
  // conflating the two entity types.
  overdueChecklistItems: number;
  /** Live bearer-token invitations are never persisted in OfflineShellEntry. */
  pendingBoardInvitations?: PendingBoardInvitationSummary[];
};

export type OfflineShellEntry = {
  groups: HomeGroup[];
  guestGroups?: GuestHomeGroup[];
  standaloneBoardGroups?: StandaloneBoardGroup[];
  starredBoardIds?: string[];
  cachedAt: string;
};

export type OfflineBoardSnapshot = {
  boardId: string;
  cachedAt: string;
  board: Board;
  workspaceClientId?: string | null;
  workspaceKind?: "standard" | "board";
  workspaceInactiveCardsDays?: number;
  organisationInProgressEnabled?: boolean;
  features?: WorkspaceFeatures;
  workspaceInProgressAlertDays?: number;
  workspaceTimeZone?: string;
  workspaceCardKeyPrefixes?: string[];
  boardLinkingEnabled?: boolean;
  notesEnabled?: boolean;
  boardSyncAllowed?: boolean;
  hasMirrors?: boolean;
  lists: (List | WireList)[];
  workspaceLists: List[];
  cards: (Card | WireCard | WireCardSummary)[];
  separators?: (BoardSeparator | WireSeparator)[];
  customFields: CustomField[];
  customFieldValues: CardCustomFieldValue[];
  customFieldValuesComplete?: boolean;
  cardLabels: (CardLabel | WireCardLabel)[];
  checklistTemplates?: WireChecklistTemplate[];
  cardLabelAssignments: CardLabelAssignment[];
  members: WireBoardMemberUser[];
  cardAssignees: CardAssignee[];
  cardAttachments: CardAttachmentRow[];
  detailedCards: WireCardDetail[];
  commentCounts: [string, number][];
  viewerRole: BoardRole;
  viewerSource?: "board" | "workspace";
  viewerCanAccessWorkspace?: boolean;
  viewerIsWorkspaceAdmin?: boolean;
  viewerAssignedItemsOnly?: boolean;
};

export type OfflineCardDetailEntry = {
  cardId: string;
  cachedAt: string;
  detail: WireCardDetail;
  feed: CardFeedItem[];
};

export type OfflineNotesSnapshot = {
  key: string;
  cachedAt: string;
  workspaceId: string;
  boardId: string | null;
  notes: WireNote[];
};

export type OfflineGlobalWorkSnapshot = {
  key: string;
  cachedAt: string;
  definition: WorkViewDefinition;
  catalog: WorkCatalog;
  response: WorkQueryResponse;
  savedViews: SavedWorkView[];
  // Personal queues have their own user/organisation-scoped snapshot shared across surfaces.
};

export type OfflineHomeTodaySnapshot = {
  // Keyed by client *and user*: the agenda is personal, unlike the shell, which is per client.
  key: string;
  cachedAt: string;
  response: HomeTodayResponse;
};

export type OfflineDependencyGraphSnapshot = {
  // Keyed by client, user and request: the graph is filtered to the cards this viewer may open.
  key: string;
  cachedAt: string;
  response: DependencyGraphResponse;
};

type OfflinePriorityQueueSnapshot = {
  key: string;
  cachedAt: string;
  response: WorkPrioritiesResponse;
};

interface StoredNotesSnapshot extends Omit<OfflineNotesSnapshot, "notes"> {
  entries: { id: string; token: string; bytes: number }[];
}
interface StoredNoteEntry {
  snapshotKey: string;
  note: WireNote;
}

type CacheStore = "shell" | "boards" | "cardDetails" | "notes" | "globalWork" | "homeToday" | "dependencyGraphs" | "priorityQueues" | "viewQueries";
const CACHE_STORES: CacheStore[] = ["shell", "boards", "cardDetails", "notes", "globalWork", "homeToday", "dependencyGraphs", "priorityQueues", "viewQueries"];
const CACHE_BUDGET_BYTES = 32 * 1024 * 1024;
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface KaneraOfflineDb extends DBSchema {
  cacheMeta: {
    key: string;
    value: { store: CacheStore; key: string; bytes: number; savedAt: number };
  };
  shell: {
    key: string;
    value: OfflineShellEntry;
  };
  boards: {
    key: string;
    value: OfflineBoardSnapshot;
  };
  cardDetails: {
    key: string;
    value: OfflineCardDetailEntry;
    indexes: { boardId: string };
  };
  notes: {
    key: string;
    value: OfflineNotesSnapshot | StoredNotesSnapshot;
  };
  noteEntries: {
    key: string;
    value: StoredNoteEntry;
    indexes: { snapshotKey: string };
  };
  globalWork: {
    key: string;
    value: OfflineGlobalWorkSnapshot;
  };
  homeToday: {
    key: string;
    value: OfflineHomeTodaySnapshot;
  };
  viewQueries: {
    key: string;
    value: { key: string; cachedAt: string; response: unknown };
  };
  priorityQueues: {
    key: string;
    value: OfflinePriorityQueueSnapshot;
  };
  dependencyGraphs: {
    key: string;
    value: OfflineDependencyGraphSnapshot;
  };
}

type CacheTransaction = IDBPTransaction<KaneraOfflineDb, (CacheStore | "cacheMeta" | "noteEntries")[], "readwrite">;

@Injectable({ providedIn: "root" })
export class OfflineCacheService {
  // Clearing must invalidate saves still waiting for IndexedDB, even if a new login enables
  // persistence before they resume. Transactions already started finish before the clear.
  private writeRevision = 0;
  private readonly failedWrites = new Set<string>();
  // Weak keys do not retain notes after their route closes. Tokens identify the exact object saved
  // by this tab; the persisted manifest prevents another tab or an eviction from fooling this memo.
  private readonly noteVersions = new WeakMap<WireNote, { token: string; bytes: number }>();
  readonly persistenceError = signal<string | null>(null);
  private dbPromise: Promise<IDBPDatabase<KaneraOfflineDb>> | null = null;

  async saveShell(clientId: string, groups: HomeGroup[], guestGroups: GuestHomeGroup[] = [], standaloneBoardGroups: StandaloneBoardGroup[] = [], starredBoardIds: string[] = []): Promise<void> {
    await this.put("shell", { groups, guestGroups, standaloneBoardGroups, starredBoardIds, cachedAt: new Date().toISOString() }, clientId);
  }

  async loadShell(clientId: string): Promise<OfflineShellEntry | null> {
    const db = await this.db();
    return (await db.get("shell", clientId)) ?? null;
  }

  async saveBoard(boardId: string, snapshot: Omit<OfflineBoardSnapshot, "boardId" | "cachedAt">): Promise<void> {
    // The snapshot already owns the live details. Detail/feed writes have a separate store and
    // must never read-modify-write a whole board (which can overwrite a newer board snapshot).
    await this.put("boards", { ...snapshot, boardId, cachedAt: new Date().toISOString() }, boardId);
  }

  async loadBoard(boardId: string): Promise<OfflineBoardSnapshot | null> {
    const db = await this.db();
    const tx = db.transaction(["boards", "cardDetails"]);
    const snapshot = await tx.objectStore("boards").get(boardId);
    if (!snapshot) return null;
    const details = new Map(snapshot.detailedCards.map((detail) => [detail.card.id, detail]));
    const entries = await tx.objectStore("cardDetails").index("boardId").getAll(boardId);
    const cardIds = new Set(snapshot.cards.map((card) => card.id));
    for (const entry of entries) {
      if (cardIds.has(entry.cardId) && (!details.has(entry.cardId) || entry.cachedAt > snapshot.cachedAt)) {
        details.set(entry.cardId, entry.detail);
      }
    }
    return { ...snapshot, detailedCards: [...details.values()] };
  }

  async revokeBoardAccess(boardId: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction([...CACHE_STORES, "cacheMeta", "noteEntries"], "readwrite");
    const shellStore = tx.objectStore("shell");
    const [shells, shellKeys] = await Promise.all([shellStore.getAll(), shellStore.getAllKeys()]);
    for (let index = 0; index < shells.length; index += 1) {
      const shell = shells[index]!;
      await shellStore.put({
        ...shell,
        groups: shell.groups.map((group) => ({
          ...group,
          boards: group.boards.filter((board) => board.id !== boardId),
        })),
        guestGroups: shell.guestGroups?.map((group) => ({
          ...group,
          boards: group.boards.filter((board) => board.id !== boardId),
        })).filter((group) => group.boards.length > 0),
      }, shellKeys[index]!);
    }
    await tx.objectStore("boards").delete(boardId);
    // Revocation must remove detail rows too; otherwise an inaccessible card can remain readable
    // from IndexedDB even after its containing board snapshot and navigation entry are gone.
    const notes = await tx.objectStore("notes").getAll();
    await Promise.all(notes.filter((entry) => entry.boardId === boardId).map((entry) => this.deleteEntry(tx, "notes", entry.key)));
    const cardDetails = await tx.objectStore("cardDetails").index("boardId").getAll(boardId);
    await Promise.all(cardDetails
      .filter((entry) => entry.detail.card.boardId === boardId)
      .map((entry) => tx.objectStore("cardDetails").delete(entry.cardId)));
    // A consolidated snapshot mixes multiple sources and aggregate counts. Clear it atomically on
    // any definitive revocation rather than trying to subtract one board and risk retaining its
    // metadata or leaking it indirectly through stale totals.
    await tx.objectStore("globalWork").clear();
    // Same reasoning for the home agenda: it mixes boards with aggregate counts and a completion
    // trend, so subtracting one board risks leaking it indirectly through stale totals.
    await tx.objectStore("homeToday").clear();
    // A dependency map follows chains across boards, so any snapshot may hold the revoked board's
    // cards; clear them all rather than prune one board out of each chain.
    await tx.objectStore("dependencyGraphs").clear();
    // Queues also mix boards, including server-resolved names and labels.
    await tx.objectStore("priorityQueues").clear();
    // Schedule and history queries can contain cards and aggregates from several boards.
    await tx.objectStore("viewQueries").clear();
    // Remove accounting for the same rows atomically, so revoked data does not consume the
    // budget and cause unrelated offline boards to be evicted prematurely.
    const metadata = tx.objectStore("cacheMeta");
    for (const row of await metadata.getAll()) {
      if (await tx.objectStore(row.store).getKey(row.key) === undefined) {
        await metadata.delete(`${row.store}:${row.key}`);
      }
    }
    await tx.done;
  }

  async saveCardDetail(cardId: string, detail: WireCardDetail, feed: CardFeedItem[]): Promise<void> {
    await this.put("cardDetails", { cardId, cachedAt: new Date().toISOString(), detail, feed }, cardId);
  }

  async loadCardDetail(cardId: string): Promise<OfflineCardDetailEntry | null> {
    const db = await this.db();
    return (await db.get("cardDetails", cardId)) ?? null;
  }

  async saveNotes(workspaceId: string, boardId: string | null, notes: WireNote[]): Promise<void> {
    const key = this.notesKey(workspaceId, boardId);
    const entries = notes.map((note) => {
      let version = this.noteVersions.get(note);
      if (!version) {
        // randomUUID is secure-context-only; getRandomValues also works on HTTP LAN installs.
        const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
        version = { token, bytes: JSON.stringify(note).length * 2 };
        this.noteVersions.set(note, version);
      }
      return { id: note.id, ...version };
    });
    const snapshot: StoredNotesSnapshot = { key, cachedAt: new Date().toISOString(), workspaceId, boardId, entries };
    // Keep complete offline snapshots and their existing budget/eviction semantics. Only the
    // physical storage is normalized: editing one title need not clone every other note body.
    const bytes = JSON.stringify(snapshot).length * 2 + entries.reduce((sum, entry) => sum + entry.bytes, 0);
    await this.put("notes", snapshot, key, {
      bytes,
      write: async (tx) => {
        const previous = await tx.objectStore("notes").get(key);
        const oldEntries = new Map(previous && "entries" in previous ? previous.entries.map((entry) => [entry.id, entry]) : []);
        const ids = new Set(entries.map((entry) => entry.id));
        const store = tx.objectStore("noteEntries");
        for (const id of oldEntries.keys()) if (!ids.has(id)) await store.delete(`${key}:${id}`);
        for (const [index, entry] of entries.entries()) {
          if (oldEntries.get(entry.id)?.token === entry.token) continue;
          await store.put({ snapshotKey: key, note: notes[index]! }, `${key}:${entry.id}`);
        }
        await tx.objectStore("notes").put(snapshot, key);
      },
    });
  }

  async loadNotes(workspaceId: string, boardId: string | null): Promise<OfflineNotesSnapshot | null> {
    const db = await this.db();
    const tx = db.transaction(["notes", "noteEntries"]);
    const snapshot = await tx.objectStore("notes").get(this.notesKey(workspaceId, boardId));
    if (!snapshot) return null;
    // Version-10 snapshots stay readable without a migration that rewrites every document body.
    if ("notes" in snapshot) return snapshot;
    const rows = await Promise.all(snapshot.entries.map((entry) => tx.objectStore("noteEntries").get(`${snapshot.key}:${entry.id}`)));
    if (rows.some((row) => !row)) return null;
    const notes = rows.map((row, index) => {
      const note = row!.note;
      const { token, bytes } = snapshot.entries[index]!;
      this.noteVersions.set(note, { token, bytes });
      return note;
    });
    const { entries: _entries, ...metadata } = snapshot;
    return { ...metadata, notes };
  }

  async saveGlobalWork(
    key: string,
    definition: WorkViewDefinition,
    catalog: WorkCatalog,
    response: WorkQueryResponse,
    savedViews: SavedWorkView[],
  ): Promise<void> {
    await this.put("globalWork", {
      key,
      cachedAt: new Date().toISOString(),
      definition,
      catalog,
      response,
      savedViews,
    }, key);
  }

  async loadGlobalWork(key: string): Promise<OfflineGlobalWorkSnapshot | null> {
    const db = await this.db();
    const snapshot = await db.get("globalWork", key);
    if (!snapshot) return null;
    // Version-7 snapshots predate Global Work separators. Preserve their useful card/catalog data
    // while supplying the new lane fields so an offline board view never reads `undefined`.
    return {
      ...snapshot,
      response: {
        ...snapshot.response,
        separators: snapshot.response.separators ?? [],
        separatorWorkspaceIds: snapshot.response.separatorWorkspaceIds ?? [],
      },
    };
  }

  async saveHomeToday(key: string, response: HomeTodayResponse): Promise<void> {
    await this.put("homeToday", { key, cachedAt: new Date().toISOString(), response }, key);
  }

  async loadHomeToday(key: string): Promise<OfflineHomeTodaySnapshot | null> {
    const db = await this.db();
    return (await db.get("homeToday", key)) ?? null;
  }

  async savePriorityQueue(key: string, response: WorkPrioritiesResponse, cachedAt: string): Promise<void> {
    await this.put("priorityQueues", { key, cachedAt, response }, key);
  }

  async loadPriorityQueue(key: string): Promise<OfflinePriorityQueueSnapshot | null> {
    const db = await this.db();
    return (await db.get("priorityQueues", key)) ?? null;
  }

  async saveViewQuery(key: string, response: unknown): Promise<void> {
    await this.put("viewQueries", { key, cachedAt: new Date().toISOString(), response }, key);
  }

  async loadViewQuery(key: string): Promise<{ response: unknown; cachedAt: string } | null> {
    const db = await this.db();
    return (await db.get("viewQueries", key)) ?? null;
  }

  async saveDependencyGraph(key: string, response: DependencyGraphResponse): Promise<void> {
    await this.put("dependencyGraphs", { key, cachedAt: new Date().toISOString(), response }, key);
  }

  async loadDependencyGraph(key: string): Promise<OfflineDependencyGraphSnapshot | null> {
    const db = await this.db();
    return (await db.get("dependencyGraphs", key)) ?? null;
  }

  async clearAll(): Promise<void> {
    this.writeRevision += 1;
    this.failedWrites.clear();
    this.persistenceError.set(null);
    const db = await this.db(true);
    const tx = db.transaction([...CACHE_STORES, "cacheMeta", "noteEntries"], "readwrite");
    await Promise.all([...CACHE_STORES, "cacheMeta" as const, "noteEntries" as const].map((store) => tx.objectStore(store).clear()));
    await tx.done;
  }

  private async put<S extends CacheStore>(
    store: S, value: StoreValue<KaneraOfflineDb, S>, key: string,
    options?: { bytes: number; write: (tx: CacheTransaction) => Promise<void> },
  ): Promise<void> {
    const revision = this.writeRevision;
    if (sessionStorageBlocked()) return;
    try {
      // A conservative UTF-16 estimate bounds stored payloads without scanning/cloning every
      // cached board. Metadata and data eviction commit together, including across browser tabs.
      const bytes = options?.bytes ?? JSON.stringify(value).length * 2;
      if (bytes > CACHE_BUDGET_BYTES) throw new Error("Snapshot exceeds offline cache capacity");
      const db = await this.db();
      const write = async (budget: number) => {
        if (revision !== this.writeRevision || sessionStorageBlocked()) return;
        const tx = db.transaction([...CACHE_STORES, "cacheMeta", "noteEntries"], "readwrite");
        try {
          const meta = tx.objectStore("cacheMeta");
          const id = `${store}:${key}`;
          const rows = (await meta.getAll()).sort((a, b) => a.savedAt - b.savedAt);
          let total = rows.reduce((sum, row) => sum + (row.store === store && row.key === key ? 0 : row.bytes), bytes);
          for (const row of rows) {
            if (row.store === store && row.key === key) continue;
            if (total <= budget && Date.now() - row.savedAt <= CACHE_MAX_AGE_MS) continue;
            await this.deleteEntry(tx, row.store, row.key);
            await meta.delete(`${row.store}:${row.key}`);
            total -= row.bytes;
          }
          if (options) await options.write(tx);
          else await tx.objectStore(store).put(value, key);
          await meta.put({ store, key, bytes, savedAt: Date.now() }, id);
          await tx.done;
        } catch (error) {
          try { tx.abort(); } catch { /* The browser may already have aborted on quota failure. */ }
          await tx.done.catch(() => undefined);
          throw error;
        }
      };
      try { await write(CACHE_BUDGET_BYTES); } catch (error) {
        if (!(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error;
        // The origin may share its quota with media/service-worker assets. Commit eviction first
        // so browsers can reclaim space before retrying the failed write once.
        const tx = db.transaction([...CACHE_STORES, "cacheMeta", "noteEntries"], "readwrite");
        const rows = (await tx.objectStore("cacheMeta").getAll()).sort((a, b) => a.savedAt - b.savedAt);
        for (const row of rows.slice(0, Math.max(1, Math.ceil(rows.length / 2)))) {
          await this.deleteEntry(tx, row.store, row.key);
          await tx.objectStore("cacheMeta").delete(`${row.store}:${row.key}`);
        }
        await tx.done;
        await write(CACHE_BUDGET_BYTES / 2);
      }
      this.failedWrites.delete(`${store}:${key}`);
      if (this.failedWrites.size === 0) this.persistenceError.set(null);
    } catch (error) {
      this.failedWrites.add(`${store}:${key}`);
      this.persistenceError.set($localize`Offline copies could not be updated. Keep this tab open and free browser storage before going offline.`);
      throw error;
    }
  }

  private async deleteEntry(tx: CacheTransaction, store: CacheStore, key: string): Promise<void> {
    if (store === "notes") {
      // A manifest and all its bodies share one lifetime and transaction. Budget eviction or
      // access revocation must never leave an incomplete offline tree or orphaned private notes.
      const entries = tx.objectStore("noteEntries");
      const keys = await entries.index("snapshotKey").getAllKeys(key);
      await Promise.all(keys.map((entryKey) => entries.delete(entryKey)));
    }
    await tx.objectStore(store).delete(key);
  }

  private notesKey(workspaceId: string, boardId: string | null): string {
    return `${workspaceId}:${boardId ?? "workspace"}`;
  }

  private db(forCleanup = false): Promise<IDBPDatabase<KaneraOfflineDb>> {
    // A failed erase must never expose the previous account’s snapshots to a new login.
    if (!forCleanup && localStorage.getItem(CLEANUP_PENDING_KEY)) return Promise.reject(new Error("Offline cache is awaiting cleanup"));
    // Version 5 added `homeToday`; version 6 invalidates the older client-scoped Global Work
    // snapshots. Those projections are permission- and user-specific, so they must not survive the
    // move to client+user+lens keys even on a shared browser. Version 7 removes the cache store for
    // the retired workspace-scoped work page. Version 9 drops `homePriorities` and deletes the
    // stored queue from Global Work snapshots. Version 13 restores personal queues in a dedicated,
    // user/organisation-scoped store, with a visible timestamp and read-only offline presentation.
    this.dbPromise ??= openDB<KaneraOfflineDb>("kanera-offline", 14, {
      upgrade(db, oldVersion, _newVersion, transaction) {
        // Version 14 retains exact Timeline and Work done queries, including empty responses.
        if (!db.objectStoreNames.contains("viewQueries")) db.createObjectStore("viewQueries");
        if (!db.objectStoreNames.contains("priorityQueues")) db.createObjectStore("priorityQueues");
        // Version 12 adds offline Dependencies view snapshots.
        if (!db.objectStoreNames.contains("dependencyGraphs")) db.createObjectStore("dependencyGraphs");
        // Version 11 splits note bodies from their complete snapshot manifest. Existing snapshots
        // remain readable and are converted atomically on their next successful live save.
        if (!db.objectStoreNames.contains("noteEntries")) {
          db.createObjectStore("noteEntries").createIndex("snapshotKey", "snapshotKey");
        }
        // Version 10 adds bounded storage accounting and an indexed card-to-board lookup.
        if (!db.objectStoreNames.contains("cacheMeta")) db.createObjectStore("cacheMeta");
        if (!db.objectStoreNames.contains("shell")) db.createObjectStore("shell");
        if (!db.objectStoreNames.contains("boards")) db.createObjectStore("boards");
        if (!db.objectStoreNames.contains("cardDetails")) db.createObjectStore("cardDetails");
        if (!db.objectStoreNames.contains("notes")) db.createObjectStore("notes");
        if (!db.objectStoreNames.contains("globalWork")) db.createObjectStore("globalWork");
        if (!db.objectStoreNames.contains("homeToday")) db.createObjectStore("homeToday");
        if (oldVersion < 10) {
          transaction.objectStore("cardDetails").createIndex("boardId", "detail.card.boardId");
          // Account for existing snapshots without invalidating useful offline data on upgrade.
          for (const store of CACHE_STORES) {
            void transaction.objectStore(store).openCursor().then(async function account(cursor): Promise<void> {
              while (cursor) {
                await transaction.objectStore("cacheMeta").put({ store, key: String(cursor.key), bytes: JSON.stringify(cursor.value).length * 2, savedAt: Date.parse(cursor.value.cachedAt) || 0 }, `${store}:${cursor.key}`);
                cursor = await cursor.continue();
              }
            });
          }
        }
        if (oldVersion < 6) void transaction.objectStore("globalWork").clear();
        const legacyDb = db as unknown as { objectStoreNames: DOMStringList; deleteObjectStore(name: string): void };
        if (oldVersion < 7 && legacyDb.objectStoreNames.contains("assignedWork")) {
          legacyDb.deleteObjectStore("assignedWork");
        }
        // Delete rather than leave orphaned: the store holds a person's ordered work, and an
        // abandoned copy of it is exactly the durable stale sequence this change exists to remove.
        if (oldVersion < 9 && legacyDb.objectStoreNames.contains("homePriorities")) {
          legacyDb.deleteObjectStore("homePriorities");
        }
        // Existing Global Work snapshots still carry a `priorities` blob the code no longer reads.
        // Clearing the store is the cheap way to be sure none of it can be resurrected.
        if (oldVersion < 9 && db.objectStoreNames.contains("globalWork")) {
          void transaction.objectStore("globalWork").clear();
        }
      },
    }).catch((error: unknown) => {
      this.dbPromise = null;
      throw error;
    });
    return this.dbPromise;
  }
}
