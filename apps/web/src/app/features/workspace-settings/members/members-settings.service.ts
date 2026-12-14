import { Injectable, computed, effect, inject, signal } from "@angular/core";
import { ApiClient } from "../../../core/api/api.client";
import { appLocale } from "../../../core/i18n/locale";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import type { MemberRow, WorkspaceRole } from "../workspace-settings.types";

@Injectable()
export class MembersSettingsService {
  private readonly api = inject(ApiClient);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly members = this.ctx.members;
  readonly orgUsers = this.ctx.orgUsers;
  readonly currentUserId = this.ctx.currentUserId;
  readonly isStandalone = this.ctx.isStandalone;
  readonly entityKind = this.ctx.entityKind;
  readonly workspaceId = this.ctx.workspaceId;

  readonly addMemberUserId = signal("");
  readonly addMemberRole = signal<WorkspaceRole>("member");
  readonly memberSearch = signal("");

  readonly availableOrgUsers = computed(() => {
    const memberIds = new Set(this.members().map((m) => m.userId));
    return this.orgUsers()
      .filter((u) => !memberIds.has(u.id))
      .sort(
        (a, b) =>
          a.displayName.localeCompare(b.displayName, appLocale(), { sensitivity: "base" })
          || a.email.localeCompare(b.email, appLocale(), { sensitivity: "base" }),
      );
  });

  readonly filteredMembers = computed(() => {
    const q = this.memberSearch().trim().toLowerCase();
    const matches = q
      ? this.members().filter((m) => m.displayName.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
      : this.members();
    return [...matches].sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, appLocale(), { sensitivity: "base" })
        || a.email.localeCompare(b.email, appLocale(), { sensitivity: "base" }),
    );
  });

  constructor() {
    effect(() => {
      const selectedUserId = this.addMemberUserId();
      const availableUsers = this.availableOrgUsers();
      if (availableUsers.length === 0) {
        this.addMemberUserId.set("");
        return;
      }
      if (!selectedUserId || !availableUsers.some((user) => user.id === selectedUserId)) {
        this.addMemberUserId.set(availableUsers[0]!.id);
      }
    });
  }

  isInheritedWorkspaceAdmin(member: MemberRow): boolean {
    return member.orgRole === "owner" || member.orgRole === "admin";
  }

  async updateMemberRole(userId: string, role: WorkspaceRole): Promise<void> {
    const existing = this.members().find((m) => m.userId === userId);
    if (!existing || this.isInheritedWorkspaceAdmin(existing)) return;
    const member = await this.api.patch<MemberRow>(`/workspaces/${this.workspaceId()}/members/${userId}`, { role });
    this.members.update((rows) => rows.map((r) => (r.userId === userId ? { ...r, role: member.role } : r)));
  }

  async addMember(e: Event): Promise<void> {
    e.preventDefault();
    const userId = this.addMemberUserId();
    if (!userId) return;
    const member = await this.api.post<MemberRow>(`/workspaces/${this.workspaceId()}/members`, {
      userId,
      role: this.addMemberRole(),
    });
    this.members.update((rows) => (rows.some((row) => row.userId === member.userId) ? rows : [...rows, member]));
    this.addMemberUserId.set("");
    this.addMemberRole.set("member");
  }

  async removeMember(userId: string): Promise<void> {
    const member = this.members().find((m) => m.userId === userId);
    if (!member || this.isInheritedWorkspaceAdmin(member)) return;
    const workspaceId = this.workspaceId();
    const index = this.members().indexOf(member);
    this.ctx.deferDelete({
      message: $localize`:Undo toast:${member.displayName}:person: removed from the workspace.`,
      icon: "user-minus",
      hide: () => this.members.update((rows) => rows.filter((r) => r.userId !== userId)),
      restore: () => this.members.update((rows) => [...rows.slice(0, index), member, ...rows.slice(index)]),
      request: () => this.api.delete(`/workspaces/${workspaceId}/members/${userId}`),
    });
  }
}
