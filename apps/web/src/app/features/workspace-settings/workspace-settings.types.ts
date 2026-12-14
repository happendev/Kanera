import type { Board, WorkspaceMember } from "@kanera/shared/schema";
import { ApiError } from "../../core/api/api.client";
import { extractErrorMessage as extractApiError } from "../../core/api/api-error.util";
import { sortApiKeysByRecentUsage } from "../../shared/api-key-sort.util";
import { byPosition } from "../../shared/position-sort";

export type MemberRow = WorkspaceMember & {
  email: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  orgRole?: "owner" | "admin" | "member";
};
export type WorkspaceRole = "admin" | "member";
export type BoardGuestRole = "editor" | "observer";
export type ApiKeyScope = "read" | "write" | "admin";

export type WorkspaceSettingsTab =
  | "general"
  | "boards"
  | "lists"
  | "fields"
  | "templates"
  | "automations"
  | "labels"
  | "members"
  | "guests"
  | "integrations"
  | "api"
  | "import";

export type WorkspaceGuestBoard = Pick<Board, "id" | "name" | "icon" | "iconColor" | "position">;

export type AcceptedGuestRow = {
  boardId: string;
  boardName: string;
  userId: string;
  role: BoardGuestRole;
  assignedItemsOnly?: boolean;
  addedAt: string | Date;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  clientId: string;
  paidGuestSeat?: boolean;
};

export type PendingGuestInviteRow = {
  id: string;
  boardId: string;
  boardName: string;
  email: string;
  role: BoardGuestRole;
  assignedItemsOnly?: boolean;
  expiresAt: string | Date | null;
  createdAt: string | Date;
  url?: string;
  boards?: { boardId: string; boardName: string; role: BoardGuestRole }[];
};

export type WorkspaceGuestsResponse = {
  boards: WorkspaceGuestBoard[];
  acceptedGuests: AcceptedGuestRow[];
  pendingInvites: PendingGuestInviteRow[];
};

export type GuestSeatPreviewResponse = {
  paidGuestSeatRequired: boolean;
  paidGuestSeatActive: boolean;
};

export type RemoveGuestResponse = { paidGuestSeatRemoved?: boolean };

export type WorkspaceApiKeyRow = {
  id: string;
  workspaceId: string;
  createdById: string;
  createdByName: string;
  createdByEmail: string;
  name: string;
  keyPrefix: string;
  scope: ApiKeyScope;
  lastUsedAt: string | Date | null;
  createdAt: string | Date;
};

export type AgentConnectionRow = {
  clientId: string;
  name: string;
  maxScope: ApiKeyScope;
  lastUsedAt: string | Date | null;
  createdAt: string | Date;
};

export type WebhookEndpointRow = {
  id: string;
  workspaceId: string;
  name: string;
  url: string;
  eventTypes: string[];
  enabled: boolean;
  lastSuccessfulAt: string | Date | null;
  createdAt: string | Date;
  updatedAt: string | Date;
};

export type WebhookDeliveryRow = {
  id: string;
  eventType: string;
  status: "queued" | "delivering" | "success" | "failed";
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  createdAt: string | Date;
};

type ValidationIssue = { path?: (string | number)[]; message?: string };
type ErrorBody = { message?: string; issues?: ValidationIssue[]; code?: string };

export const workspaceSettingsTabs = [
  "general",
  "boards",
  "lists",
  "fields",
  "templates",
  "automations",
  "labels",
  "members",
  "guests",
  "integrations",
  "api",
  "import",
] as const;

export const standaloneExcludedTabs = new Set<WorkspaceSettingsTab>(["boards", "members"]);
export const proSettingsTabs = new Set<WorkspaceSettingsTab>(["guests", "integrations", "api"]);

export const workspaceSettingsTabLabels: Record<WorkspaceSettingsTab, string> = {
  general: $localize`:Workspace settings tab:General`,
  boards: $localize`:Workspace settings tab:Boards`,
  lists: $localize`:Workspace settings tab:Lists`,
  fields: $localize`:Workspace settings tab:Custom Fields`,
  templates: $localize`:Workspace settings tab:Checklists`,
  automations: $localize`:Workspace settings tab:Automations`,
  labels: $localize`:Workspace settings tab:Card Labels`,
  members: $localize`:Workspace settings tab:Members`,
  guests: $localize`:Workspace settings tab:Guests`,
  integrations: $localize`:Workspace settings tab:Integrations`,
  api: $localize`:Workspace settings tab:API`,
  import: $localize`:Workspace settings tab:Import`,
};

/** Tabler names, without the `ti-` prefix. Account settings labels its tabs the same way. */
export const workspaceSettingsTabIcons: Record<WorkspaceSettingsTab, string> = {
  general: "settings",
  boards: "layout-kanban",
  lists: "columns-3",
  fields: "forms",
  templates: "checklist",
  automations: "bolt",
  labels: "tags",
  members: "users",
  guests: "user-plus",
  integrations: "message-share",
  api: "plug-connected",
  import: "download",
};

export function isWorkspaceSettingsTab(tab: string | undefined): tab is WorkspaceSettingsTab {
  return !!tab && (workspaceSettingsTabs as readonly string[]).includes(tab);
}

export function extractWorkspaceSettingsError(error: unknown): string {
  return extractApiError(error, {
    includeIssues: true,
    fallback: $localize`Something went wrong. Please try again.`,
    formatIssue: (issue) => {
      const field = issue.path?.join(".");
      if (field === "url" && issue.message?.toLowerCase().includes("url")) {
        return $localize`Please enter a valid webhook URL.`;
      }
      if (issue.message) return issue.message;
      return field ? $localize`:Validation error; the name of the invalid field follows:Please check ${field}:field:.` : null;
    },
  });
}

// Adding this guest would cross the host org's free guest-board cap but its purchased seat pool is full
// (block-until-buy). The admin must buy more seats on the plan page before assigning this person.
export function isSeatLimitReached(error: unknown): boolean {
  return error instanceof ApiError && (error.body as ErrorBody | undefined)?.code === "SEAT_LIMIT_REACHED";
}

export function sortWorkspaceApiKeys(keys: WorkspaceApiKeyRow[]): WorkspaceApiKeyRow[] {
  return sortApiKeysByRecentUsage(keys);
}

export function sortBoards<T extends { position: string }>(boards: T[]): T[] {
  return [...boards].sort(byPosition);
}

export function toGuestBoard(board: Board): WorkspaceGuestBoard {
  return {
    id: board.id,
    name: board.name,
    icon: board.icon,
    iconColor: board.iconColor,
    position: board.position,
  };
}

export function sortBoardGroups<T extends { position: string }>(groups: T[]): T[] {
  return [...groups].sort(byPosition);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function automationTimestamp(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}
