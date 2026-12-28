import { requestContext } from "@fastify/request-context";
import type { ColorToken } from "@kanera/shared/colors";
import type { WorkScope } from "@kanera/shared/dto";
import {
  boardGroups,
  boardMembers,
  boards,
  clientMembers,
  clients,
  standaloneBoardGroups,
  workspaceMembers,
  workspaces,
} from "@kanera/shared/schema";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { AuthClaims } from "../auth/plugin.js";
import { db } from "../db.js";
import { featureEnabledSql } from "./workspace-features.js";
import { isOrgAdmin } from "./access.js";
import { effectiveMcpPolicy } from "./mcp-policy.js";

declare module "@fastify/request-context" {
  interface RequestContextData {
    /** Per-request memo for `loadAccessibleBoards`, keyed by identity fingerprint. */
    accessibleBoardsCache?: Map<string, Promise<AccessibleBoard[]>>;
  }
}

export type AccessibleBoard = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceIcon: string | null;
  workspaceAccentColor: string | null;
  workspaceKind: "standard" | "board";
  clientId: string;
  clientName: string;
  name: string;
  icon: string | null;
  iconColor: ColorToken | null;
  viewerRole: "editor" | "observer";
  assignedItemsOnly: boolean;
  canAccessWorkspace: boolean;
  navigationOrder: number;
  inProgressEnabled: boolean;
  /** Effective optional planning features of the board's workspace (`lib/workspace-features.ts`). */
  dependenciesEnabled: boolean;
  timelineEnabled: boolean;
};

type UnorderedAccessibleBoard = Omit<AccessibleBoard, "navigationOrder">;

type NavigationMetadata = {
  workspaceCreatedAt: Date;
  boardPosition: string;
  boardGroupId: string | null;
  boardGroupPosition: string | null;
  standaloneGroupId: string | null;
  standaloneGroupTitle: string | null;
};

function compareText(a: string, b: string): number {
  return a.localeCompare(b);
}

function comparePosition(a: string | null, b: string | null): number {
  return Number(a ?? 0) - Number(b ?? 0);
}

// Navigation order metadata rides on every board query directly via left joins on board_group and
// standalone_board_group, avoiding a second round-trip across the same boards and workspaces.
type UnorderedBoardWithNavigation = {
  board: UnorderedAccessibleBoard;
  meta: NavigationMetadata;
};

function compareWorkspaceBoards(
  a: UnorderedBoardWithNavigation,
  b: UnorderedBoardWithNavigation,
): number {
  const aMeta = a.meta;
  const bMeta = b.meta;
  const aGrouped = Boolean(aMeta.boardGroupId && aMeta.boardGroupPosition !== null);
  const bGrouped = Boolean(bMeta.boardGroupId && bMeta.boardGroupPosition !== null);
  if (aGrouped !== bGrouped) return aGrouped ? -1 : 1;
  if (aGrouped && bGrouped) {
    const groupOrder = comparePosition(aMeta.boardGroupPosition, bMeta.boardGroupPosition);
    if (groupOrder) return groupOrder;
    const groupIdOrder = (aMeta.boardGroupId ?? "").localeCompare(bMeta.boardGroupId ?? "");
    if (groupIdOrder) return groupIdOrder;
  }
  return comparePosition(aMeta.boardPosition, bMeta.boardPosition)
    || a.board.id.localeCompare(b.board.id);
}

function applyNavigationOrder(
  viewerClientId: string,
  accessibleBoards: UnorderedBoardWithNavigation[],
): AccessibleBoard[] {
  if (accessibleBoards.length === 0) return [];

  const sourceSection = (board: UnorderedAccessibleBoard): 0 | 1 | 2 => {
    if (board.clientId !== viewerClientId) return 2;
    return board.workspaceKind === "board" ? 1 : 0;
  };
  const sorted = [...accessibleBoards].sort((a, b) => {
    const sectionOrder = sourceSection(a.board) - sourceSection(b.board);
    if (sectionOrder) return sectionOrder;
    const aMeta = a.meta;
    const bMeta = b.meta;

    if (a.board.clientId === viewerClientId && a.board.workspaceKind === "standard") {
      const workspaceCreatedOrder =
        aMeta.workspaceCreatedAt.getTime() - bMeta.workspaceCreatedAt.getTime();
      if (workspaceCreatedOrder) return workspaceCreatedOrder;
      const workspaceOrder = a.board.workspaceId.localeCompare(b.board.workspaceId);
      return workspaceOrder || compareWorkspaceBoards(a, b);
    }

    if (a.board.clientId === viewerClientId) {
      const aGrouped = Boolean(aMeta.standaloneGroupId && aMeta.standaloneGroupTitle);
      const bGrouped = Boolean(bMeta.standaloneGroupId && bMeta.standaloneGroupTitle);
      if (aGrouped !== bGrouped) return aGrouped ? -1 : 1;
      if (aGrouped && bGrouped) {
        const groupTitleOrder = compareText(aMeta.standaloneGroupTitle ?? "", bMeta.standaloneGroupTitle ?? "");
        if (groupTitleOrder) return groupTitleOrder;
        const groupIdOrder = (aMeta.standaloneGroupId ?? "").localeCompare(bMeta.standaloneGroupId ?? "");
        if (groupIdOrder) return groupIdOrder;
      }
      return compareText(a.board.name, b.board.name) || a.board.id.localeCompare(b.board.id);
    }

    const organisationOrder = compareText(a.board.clientName, b.board.clientName) || a.board.clientId.localeCompare(b.board.clientId);
    if (organisationOrder) return organisationOrder;
    const aUngroupedStandalone = a.board.workspaceKind === "board"
      && !(aMeta.standaloneGroupId && aMeta.standaloneGroupTitle);
    const bUngroupedStandalone = b.board.workspaceKind === "board"
      && !(bMeta.standaloneGroupId && bMeta.standaloneGroupTitle);
    if (aUngroupedStandalone !== bUngroupedStandalone) return aUngroupedStandalone ? 1 : -1;
    if (aUngroupedStandalone && bUngroupedStandalone) {
      return compareText(a.board.name, b.board.name) || a.board.id.localeCompare(b.board.id);
    }

    // Guest navigation treats standard workspaces and standalone groups as one alphabetical
    // container list. Only metadata attached to an accessible board participates here.
    const aContainerName = a.board.workspaceKind === "board"
      ? aMeta.standaloneGroupTitle ?? a.board.name
      : a.board.workspaceName;
    const bContainerName = b.board.workspaceKind === "board"
      ? bMeta.standaloneGroupTitle ?? b.board.name
      : b.board.workspaceName;
    const containerOrder = compareText(aContainerName, bContainerName);
    if (containerOrder) return containerOrder;
    if (a.board.workspaceKind !== b.board.workspaceKind) return a.board.workspaceKind === "standard" ? -1 : 1;
    if (a.board.workspaceKind === "standard" && b.board.workspaceKind === "standard") {
      const workspaceOrder = a.board.workspaceId.localeCompare(b.board.workspaceId);
      return workspaceOrder || compareWorkspaceBoards(a, b);
    }
    const standaloneGroupOrder =
      (aMeta.standaloneGroupId ?? "").localeCompare(bMeta.standaloneGroupId ?? "");
    return standaloneGroupOrder || compareText(a.board.name, b.board.name) || a.board.id.localeCompare(b.board.id);
  });

  // Array order is the catalog contract consumed by Board and Portfolio. Keeping one canonical
  // rank here prevents those projections from reimplementing the sidebar's source hierarchy.
  return sorted.map((entry, navigationOrder) => ({ ...entry.board, navigationOrder }));
}

/**
 * Resolve board visibility once for cross-workspace projections. Board membership remains the
 * content boundary; organisation admins add implicit access only inside their own organisation.
 * Keeping this as a shared helper prevents Home, search-like projections, and global work queries
 * from quietly disagreeing about guests, archived sources, or assigned-items-only restrictions.
 */
/**
 * Identity fingerprint for the per-request memo below. Every claim that can change which boards come
 * back is part of the key, so a request that somehow resolves two different identities (support
 * sessions, a key-scoped sub-call) can never read another identity's cached answer.
 */
function accessibleBoardsCacheKey(auth: AuthClaims): string {
  return [
    auth.sub,
    auth.cid,
    auth.authKind ?? "",
    auth.apiKeyKind ?? "",
    auth.apiKeyScope ?? "",
    auth.apiKeyWorkspaceId ?? "",
  ].join("|");
}

/**
 * Per-request memo, keyed by identity. This is a prelude to nearly every Global Work, Home, search
 * and portfolio request and costs two to three sequential queries with 25 call sites, several of
 * which run more than once while serving one request.
 *
 * Request-scoped only, and deliberately so: it lives in the `@fastify/request-context`
 * AsyncLocalStorage store, so it cannot outlive the request and an access change (a board share
 * revoked, a guest removed) takes effect on the very next request rather than at some cache expiry.
 * Outside a request — worker schedulers, scripts — `requestContext.get` returns undefined and every
 * call runs uncached.
 *
 * The promise is cached rather than the result so concurrent callers inside one request (a
 * `Promise.all` of projections) share a single in-flight load instead of racing three of them.
 */
export async function loadAccessibleBoards(auth: AuthClaims): Promise<AccessibleBoard[]> {
  let store: Map<string, Promise<AccessibleBoard[]>> | undefined;
  try {
    store = requestContext.get("accessibleBoardsCache");
    if (store === undefined) {
      store = new Map();
      requestContext.set("accessibleBoardsCache", store);
    }
  } catch {
    // No request context (worker, script, or a test calling this directly): run uncached.
    store = undefined;
  }
  if (!store) return loadAccessibleBoardsUncached(auth);

  const key = accessibleBoardsCacheKey(auth);
  const cached = store.get(key);
  if (cached) return cached;
  const pending = loadAccessibleBoardsUncached(auth);
  store.set(key, pending);
  // A rejected load must not be memoized, or one transient failure poisons the rest of the request.
  pending.catch(() => store?.delete(key));
  return pending;
}

// The board/workspace/organisation columns every access branch below selects before its own extras,
// including navigation-order metadata so `applyNavigationOrder` needs no extra round-trip.
const accessibleBoardColumns = {
  boardId: boards.id,
  workspaceId: boards.workspaceId,
  workspaceName: workspaces.name,
  workspaceIcon: workspaces.icon,
  workspaceAccentColor: workspaces.accentColor,
  workspaceKind: workspaces.kind,
  clientId: clients.id,
  clientName: clients.name,
  boardName: boards.name,
  boardIcon: boards.icon,
  boardIconColor: boards.iconColor,
  inProgressEnabled: sql<boolean>`${boards.inProgressEnabled} and ${workspaces.inProgressEnabled} and ${clients.inProgressEnabled}`,
  dependenciesEnabled: featureEnabledSql("dependencies"),
  timelineEnabled: featureEnabledSql("timeline"),
  workspaceCreatedAt: workspaces.createdAt,
  boardPosition: boards.position,
  boardGroupId: boards.groupId,
  boardGroupPosition: boardGroups.position,
  standaloneGroupId: boards.standaloneGroupId,
  standaloneGroupTitle: standaloneBoardGroups.title,
} as const;

function navigationMetaOf(row: {
  workspaceCreatedAt: Date;
  boardPosition: string;
  boardGroupId: string | null;
  boardGroupPosition: string | null;
  standaloneGroupId: string | null;
  standaloneGroupTitle: string | null;
}): NavigationMetadata {
  return {
    workspaceCreatedAt: row.workspaceCreatedAt,
    boardPosition: row.boardPosition,
    boardGroupId: row.boardGroupId,
    boardGroupPosition: row.boardGroupPosition,
    standaloneGroupId: row.standaloneGroupId,
    standaloneGroupTitle: row.standaloneGroupTitle,
  };
}

const workspaceKeyBoardsQuery = db
  .select({
    ...accessibleBoardColumns,
  })
  .from(boards)
  .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
  .innerJoin(clients, eq(clients.id, workspaces.clientId))
  .leftJoin(boardGroups, eq(boardGroups.id, boards.groupId))
  .leftJoin(standaloneBoardGroups, eq(standaloneBoardGroups.id, boards.standaloneGroupId))
  .innerJoin(workspaceMembers, and(
    eq(workspaceMembers.workspaceId, workspaces.id),
    eq(workspaceMembers.userId, sql.placeholder("userId")),
  ))
  .where(and(
    eq(workspaces.id, sql.placeholder("workspaceId")),
    isNull(clients.suspendedAt),
    isNull(clients.deletedAt),
    isNull(workspaces.archivedAt),
    isNull(boards.archivedAt),
  ))
  .orderBy(asc(boards.position))
  .prepare("accessibleBoardsWorkspaceKey");

const personalKeyBoardsQuery = db
  .select({
    ...accessibleBoardColumns,
    clientRole: clientMembers.clientRole,
    clientSuspendedAt: clientMembers.suspendedAt,
    clientRemovedAt: clientMembers.removedAt,
    boardRole: boardMembers.role,
    assignedItemsOnly: boardMembers.assignedItemsOnly,
    workspaceMemberId: workspaceMembers.userId,
    mcpPolicy: clients.mcpPolicy,
  })
  .from(boards)
  .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
  .innerJoin(clients, eq(clients.id, workspaces.clientId))
  .leftJoin(boardGroups, eq(boardGroups.id, boards.groupId))
  .leftJoin(standaloneBoardGroups, eq(standaloneBoardGroups.id, boards.standaloneGroupId))
  .leftJoin(clientMembers, and(
    eq(clientMembers.clientId, workspaces.clientId),
    eq(clientMembers.userId, sql.placeholder("userId")),
  ))
  .leftJoin(boardMembers, and(eq(boardMembers.boardId, boards.id), eq(boardMembers.userId, sql.placeholder("userId"))))
  .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, sql.placeholder("userId"))))
  .where(and(
    isNull(workspaces.archivedAt),
    isNull(boards.archivedAt),
    isNull(clients.suspendedAt),
    isNull(clients.deletedAt),
    // Retained inactive memberships must block the board-member guest fallback.
    or(
      isNull(clientMembers.userId),
      and(isNull(clientMembers.suspendedAt), isNull(clientMembers.removedAt)),
    ),
    or(
      and(
        isNull(clientMembers.suspendedAt),
        isNull(clientMembers.removedAt),
        inArray(clientMembers.clientRole, ["owner", "admin"]),
      ),
      isNotNull(boardMembers.userId),
    ),
  ))
  .orderBy(asc(workspaces.createdAt), asc(boards.position))
  .prepare("accessibleBoardsPersonalKey");

const orgAdminBoardsQuery = db
  .select({
    ...accessibleBoardColumns,
  })
  .from(boards)
  .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
  .innerJoin(clients, eq(clients.id, workspaces.clientId))
  .leftJoin(boardGroups, eq(boardGroups.id, boards.groupId))
  .leftJoin(standaloneBoardGroups, eq(standaloneBoardGroups.id, boards.standaloneGroupId))
  .where(and(
    eq(workspaces.clientId, sql.placeholder("clientId")),
    isNull(clients.suspendedAt),
    isNull(clients.deletedAt),
    isNull(workspaces.archivedAt),
    isNull(boards.archivedAt),
  ))
  .orderBy(asc(workspaces.createdAt), asc(boards.position))
  .prepare("accessibleBoardsOrgAdmin");

// Org admins already receive every active board in their own organisation via orgAdminBoardsQuery.
// Fetching their pinned same-org board_member rows again only to drop them in JS wasted the
// largest share of `loadAccessibleBoards` time; query only external guest grants instead.
const explicitGuestBoardsQuery = db
  .select({
    ...accessibleBoardColumns,
    role: boardMembers.role,
    assignedItemsOnly: boardMembers.assignedItemsOnly,
  })
  .from(boardMembers)
  .innerJoin(boards, eq(boards.id, boardMembers.boardId))
  .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
  .innerJoin(clients, eq(clients.id, workspaces.clientId))
  .leftJoin(boardGroups, eq(boardGroups.id, boards.groupId))
  .leftJoin(standaloneBoardGroups, eq(standaloneBoardGroups.id, boards.standaloneGroupId))
  .leftJoin(clientMembers, and(
    eq(clientMembers.clientId, workspaces.clientId),
    eq(clientMembers.userId, sql.placeholder("userId")),
  ))
  .where(and(
    eq(boardMembers.userId, sql.placeholder("userId")),
    sql`${workspaces.clientId} <> ${sql.placeholder("clientId")}`,
    isNull(clients.suspendedAt),
    isNull(clients.deletedAt),
    isNull(clientMembers.userId),
    isNull(workspaces.archivedAt),
    isNull(boards.archivedAt),
  ))
  .orderBy(asc(workspaces.createdAt), asc(boards.position))
  .prepare("accessibleBoardsExplicitGuests");

const explicitBoardsQuery = db
  .select({
    ...accessibleBoardColumns,
    role: boardMembers.role,
    assignedItemsOnly: boardMembers.assignedItemsOnly,
    workspaceMemberId: workspaceMembers.userId,
  })
  .from(boardMembers)
  .innerJoin(boards, eq(boards.id, boardMembers.boardId))
  .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
  .innerJoin(clients, eq(clients.id, workspaces.clientId))
  .leftJoin(boardGroups, eq(boardGroups.id, boards.groupId))
  .leftJoin(standaloneBoardGroups, eq(standaloneBoardGroups.id, boards.standaloneGroupId))
  .leftJoin(clientMembers, and(
    eq(clientMembers.clientId, workspaces.clientId),
    eq(clientMembers.userId, sql.placeholder("userId")),
  ))
  .leftJoin(workspaceMembers, and(
    eq(workspaceMembers.workspaceId, workspaces.id),
    eq(workspaceMembers.userId, sql.placeholder("userId")),
  ))
  .where(and(
    eq(boardMembers.userId, sql.placeholder("userId")),
    // An organisation deletion removes memberships synchronously and purges board rows in the
    // background. Keep the host status in the access predicate so an old board grant cannot be
    // reclassified as guest access in between those two operations.
    isNull(clients.suspendedAt),
    isNull(clients.deletedAt),
    or(
      and(
        eq(workspaces.clientId, sql.placeholder("clientId")),
        isNull(clientMembers.suspendedAt),
        isNull(clientMembers.removedAt),
      ),
      isNull(clientMembers.userId),
    ),
    isNull(workspaces.archivedAt),
    isNull(boards.archivedAt),
  ))
  .orderBy(asc(workspaces.createdAt), asc(boards.position))
  .prepare("accessibleBoardsExplicit");

async function loadAccessibleBoardsUncached(auth: AuthClaims): Promise<AccessibleBoard[]> {
  const readOnlyCredential = auth.apiKeyKind === "personal" && auth.apiKeyScope === "read";
  const byId = new Map<string, UnorderedBoardWithNavigation>();

  if (auth.authKind === "apiKey" && auth.apiKeyKind !== "personal") {
    const rows = await workspaceKeyBoardsQuery.execute({ userId: auth.sub, workspaceId: auth.apiKeyWorkspaceId! });
    return applyNavigationOrder(auth.cid, rows.map((row) => ({
      board: {
        id: row.boardId,
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        workspaceIcon: row.workspaceIcon,
        workspaceAccentColor: row.workspaceAccentColor,
        workspaceKind: row.workspaceKind,
        clientId: row.clientId,
        clientName: row.clientName,
        name: row.boardName,
        icon: row.boardIcon,
        iconColor: row.boardIconColor,
        inProgressEnabled: row.inProgressEnabled,
        dependenciesEnabled: row.dependenciesEnabled,
        timelineEnabled: row.timelineEnabled,
        viewerRole: auth.apiKeyScope === "read" ? "observer" : "editor",
        assignedItemsOnly: false,
        canAccessWorkspace: true,
      },
      meta: navigationMetaOf(row),
    })));
  }

  if (auth.apiKeyKind === "personal") {
    const rows = await personalKeyBoardsQuery.execute({ userId: auth.sub });

    // Personal credentials reach boards in Free organisations too; only unattended workspace
    // credentials are restricted to paid organisations (enforced at authentication). Each board's
    // owning organisation applies its MCP policy: `off` hides the board, `read` makes it observe-only.
    // The credential's own scope is read before any per-organisation cap left on the claims.
    const grantedReadOnly = (auth.apiKeyGrantedScope ?? auth.apiKeyScope) === "read";
    return applyNavigationOrder(auth.cid, rows.flatMap((row) => {
      const policy = effectiveMcpPolicy(row.mcpPolicy);
      if (policy === "off") return [];
      const readOnly = grantedReadOnly || policy === "read";
      const orgAdmin = row.clientRole === "owner" || row.clientRole === "admin";
      return [{
        board: {
          id: row.boardId,
          workspaceId: row.workspaceId,
          workspaceName: row.workspaceName,
          workspaceIcon: row.workspaceIcon,
          workspaceAccentColor: row.workspaceAccentColor,
          workspaceKind: row.workspaceKind,
          clientId: row.clientId,
          clientName: row.clientName,
          name: row.boardName,
          icon: row.boardIcon,
          iconColor: row.boardIconColor,
          inProgressEnabled: row.inProgressEnabled,
          dependenciesEnabled: row.dependenciesEnabled,
          timelineEnabled: row.timelineEnabled,
          viewerRole: readOnly ? "observer" as const : orgAdmin ? "editor" as const : row.boardRole!,
          assignedItemsOnly: orgAdmin ? false : row.assignedItemsOnly ?? false,
          canAccessWorkspace: Boolean(row.clientRole && (orgAdmin || row.workspaceMemberId)),
        },
        meta: navigationMetaOf(row),
      }];
    }));
  }

  const orgAdmin = isOrgAdmin(auth);
  // Admin and explicit grants are independent reads. For org admins, same-org boards all come from
  // `orgAdminBoardsQuery`, so the explicit query only needs external guest grants.
  const [adminRows, explicitRows] = await Promise.all([
    orgAdmin ? orgAdminBoardsQuery.execute({ clientId: auth.cid }) : [],
    orgAdmin
      ? explicitGuestBoardsQuery.execute({ userId: auth.sub, clientId: auth.cid })
      : explicitBoardsQuery.execute({ userId: auth.sub, clientId: auth.cid }),
  ]);

  for (const row of adminRows) {
    byId.set(row.boardId, {
      board: {
        id: row.boardId,
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        workspaceIcon: row.workspaceIcon,
        workspaceAccentColor: row.workspaceAccentColor,
        workspaceKind: row.workspaceKind,
        clientId: row.clientId,
        clientName: row.clientName,
        name: row.boardName,
        icon: row.boardIcon,
        iconColor: row.boardIconColor,
        inProgressEnabled: row.inProgressEnabled,
        dependenciesEnabled: row.dependenciesEnabled,
        timelineEnabled: row.timelineEnabled,
        viewerRole: readOnlyCredential ? "observer" : "editor",
        assignedItemsOnly: false,
        canAccessWorkspace: true,
      },
      meta: navigationMetaOf(row),
    });
  }

  for (const row of explicitRows) {
    if (byId.has(row.boardId)) continue;
    byId.set(row.boardId, {
      board: {
        id: row.boardId,
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        workspaceIcon: row.workspaceIcon,
        workspaceAccentColor: row.workspaceAccentColor,
        workspaceKind: row.workspaceKind,
        clientId: row.clientId,
        clientName: row.clientName,
        name: row.boardName,
        icon: row.boardIcon,
        iconColor: row.boardIconColor,
        inProgressEnabled: row.inProgressEnabled,
        dependenciesEnabled: row.dependenciesEnabled,
        timelineEnabled: row.timelineEnabled,
        viewerRole: readOnlyCredential ? "observer" : row.role,
        assignedItemsOnly: row.assignedItemsOnly,
        canAccessWorkspace: "workspaceMemberId" in row && row.clientId === auth.cid && Boolean(row.workspaceMemberId),
      },
      meta: navigationMetaOf(row),
    });
  }

  return applyNavigationOrder(auth.cid, [...byId.values()]);
}

export function applyWorkScope(boardsInScope: AccessibleBoard[], scope: WorkScope | undefined): AccessibleBoard[] {
  if (!scope || scope.allAccessible) return boardsInScope;
  const organisationIds = new Set(scope.organisationIds);
  const workspaceIds = new Set(scope.workspaceIds);
  const boardIds = new Set(scope.boardIds);
  return boardsInScope.filter((board) =>
    organisationIds.has(board.clientId) || workspaceIds.has(board.workspaceId) || boardIds.has(board.id)
  );
}
