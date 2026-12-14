import { DIRECTORY_OFFSET_MAX_LIMIT, paginateOffset, type PageIterator } from "../pagination.js";
import type { AccessibleBoard, CreatedWorkspace, CreateWorkspaceInput, CustomField, Label, List, Member, Uuid, Workspace } from "../types.js";
import type { CallOptions, ResourceContext } from "./base.js";

export interface WorkspaceDetail {
  workspace: Workspace;
  lists: List[];
  customFields: CustomField[];
  /** The workspace's card labels (the API field name). */
  cardLabels: Label[];
}

/**
 * An automation rule. Its trigger is stored flat: `triggerType` plus the `trigger*` fields that
 * type uses (the rest are null). Rules have no name; the UI describes them from trigger and actions.
 */
export interface Automation {
  id: Uuid;
  workspaceId: Uuid;
  enabled: boolean;
  position: string;
  triggerType: string;
  triggerListId: Uuid | null;
  triggerUserIds: Uuid[] | null;
  triggerLabelId: Uuid | null;
  triggerCustomFieldId: Uuid | null;
  triggerCustomFieldValue: unknown;
  triggerDaysBefore: number | null;
  triggerThresholdSource: string | null;
  triggerThresholdAmount: number | null;
  triggerThresholdUnit: string | null;
  triggerIncludeExisting: boolean;
  applyOnCreate: boolean;
  applyOnMove: boolean;
  actions: unknown[];
  createdAt: string;
  updatedAt: string;
}

/** One retained run of an automation, newest first from {@link Automations.executions}. */
export interface AutomationExecution {
  id: Uuid;
  outcome: "effectful" | "noop" | "failed";
  /** The card the run acted on; null once the card is deleted or for runs older than this field. */
  cardId: Uuid | null;
  /** The action that failed, or the rule's first action for successful and no-op runs. */
  actionType: string | null;
  /** Truncated failure message; null unless outcome is `failed`. */
  error: string | null;
  ranAt: string;
}

export class Workspaces {
  constructor(private readonly ctx: ResourceContext) {}

  /** One page of accessible standard workspaces. Prefer {@link iterate} unless you are paging yourself. */
  list(options: { limit?: number; offset?: number } & CallOptions = {}): Promise<Workspace[]> {
    const { limit, offset, ...call } = options;
    return this.ctx.http.get<Workspace[]>("/api/v1/workspaces", { ...call, query: { limit, offset } });
  }

  iterate(options: { pageSize?: number } & CallOptions = {}): PageIterator<Workspace> {
    const { pageSize, ...call } = options;
    return paginateOffset((limit, offset) => this.list({ limit, offset, ...call }), pageSize, DIRECTORY_OFFSET_MAX_LIMIT);
  }

  /**
   * Bootstrap a workspace in one request: lists, custom fields, labels, checklist templates,
   * starter cards, automations, and an initial board are created in a single transaction.
   *
   * Requires an organisation admin or owner using a write-capable personal credential; a
   * workspace-scoped key is refused with 403. Pass `kind: "board"` plus `initialBoard` to create a
   * standalone board, which is hidden from {@link list} and appears in `boards.list()`.
   */
  create(body: CreateWorkspaceInput, options: CallOptions = {}): Promise<CreatedWorkspace> {
    return this.ctx.http.post<CreatedWorkspace>("/api/v1/workspaces", body, options);
  }

  /** A workspace with the lists, custom fields, and labels shared across all of its boards. */
  get(workspaceId: Uuid, options: CallOptions = {}): Promise<WorkspaceDetail> {
    return this.ctx.http.get<WorkspaceDetail>(`/api/v1/workspaces/${workspaceId}`, options);
  }

  boards(workspaceId: Uuid, options: CallOptions = {}): Promise<AccessibleBoard[]> {
    return this.ctx.http.get<AccessibleBoard[]>(`/api/v1/workspaces/${workspaceId}/boards`, options);
  }

  members(workspaceId: Uuid, options: { limit?: number; offset?: number } & CallOptions = {}): Promise<Member[]> {
    const { limit, offset, ...call } = options;
    return this.ctx.http.get<Member[]>(`/api/v1/workspaces/${workspaceId}/members`, { ...call, query: { limit, offset } });
  }

  iterateMembers(workspaceId: Uuid, options: { pageSize?: number } & CallOptions = {}): PageIterator<Member> {
    const { pageSize, ...call } = options;
    return paginateOffset((limit, offset) => this.members(workspaceId, { limit, offset, ...call }), pageSize, DIRECTORY_OFFSET_MAX_LIMIT);
  }

  /** Requires workspace-admin authority. */
  automations(workspaceId: Uuid, options: CallOptions = {}): Promise<Automation[]> {
    return this.ctx.http.get<Automation[]>(`/api/v1/workspaces/${workspaceId}/automations`, options);
  }

  createAutomation(workspaceId: Uuid, body: Record<string, unknown>, options: CallOptions = {}): Promise<Automation> {
    return this.ctx.http.post<Automation>(`/api/v1/workspaces/${workspaceId}/automations`, body, options);
  }
}

export class Automations {
  constructor(private readonly ctx: ResourceContext) {}

  update(automationId: Uuid, body: Record<string, unknown>, options: CallOptions = {}): Promise<Automation> {
    return this.ctx.http.patch<Automation>(`/api/v1/automations/${automationId}`, body, options);
  }

  delete(automationId: Uuid, options: CallOptions = {}): Promise<void> {
    return this.ctx.http.delete<void>(`/api/v1/automations/${automationId}`, options);
  }

  /** One page of retained runs, newest first. Prefer {@link iterateExecutions} unless you are paging yourself. */
  executions(
    automationId: Uuid,
    options: { limit?: number; offset?: number } & CallOptions = {},
  ): Promise<AutomationExecution[]> {
    const { limit, offset, ...call } = options;
    return this.ctx.http.get<AutomationExecution[]>(`/api/v1/automations/${automationId}/executions`, { ...call, query: { limit, offset } });
  }

  iterateExecutions(automationId: Uuid, options: { pageSize?: number } & CallOptions = {}): PageIterator<AutomationExecution> {
    const { pageSize, ...call } = options;
    return paginateOffset((limit, offset) => this.executions(automationId, { limit, offset, ...call }), pageSize, DIRECTORY_OFFSET_MAX_LIMIT);
  }
}
