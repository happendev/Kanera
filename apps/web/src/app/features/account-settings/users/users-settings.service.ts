import type { OnDestroy } from "@angular/core";
import { Injectable, computed, effect, inject, signal } from "@angular/core";
import { ApiClient } from "../../../core/api/api.client";
import { AuthService, type OrgRole } from "../../../core/auth/auth.service";
import { icu } from "../../../core/i18n/icu";
import { appLocale } from "../../../core/i18n/locale";
import { ConfirmService } from "../../../shared/confirm.service";
import { formatDate, formatDateTime } from "../../../shared/date-format";
import { UpgradePromptService } from "../../../shared/upgrade-prompt.service";
import { AccountSettingsContext, extractAccountSettingsError } from "../account-settings.context";

type WorkspaceGrant = { workspaceId: string; workspaceName: string; role: "admin" | "member" };
type BoardGrant = { boardId: string; boardName: string; role: "editor" | "observer" };

export interface OrgUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  role: OrgRole;
  createdAt: string;
  // Set when the member was suspended by a plan downgrade; they cannot sign in until the org upgrades.
  suspendedAt: string | null;
  workspaces: WorkspaceGrant[];
}

const ORG_ROLE_LABELS: Record<OrgRole, string> = {
  owner: $localize`:Organisation role:Owner`,
  admin: $localize`:Organisation role:Admin`,
  member: $localize`:Organisation role:Member`,
};

const ORG_ROLE_RANK: Record<OrgRole, number> = {
  owner: 0,
  admin: 1,
  member: 2,
};

interface OrgGuestSeat {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  lastOnlineAt?: string | Date | null;
  userClientId: string;
  createdAt: string;
  boards: Array<{
    boardId: string;
    boardName: string;
    workspaceId: string;
    workspaceName: string;
    role: "editor" | "observer";
  }>;
}

interface ArchivedWorkspace {
  id: string;
  name: string;
  archivedAt: string;
}

export interface OrgInvite {
  id: string;
  email: string | null;
  orgRole: OrgRole;
  expiresAt: string | null;
  createdAt: string;
  createdById: string;
  workspaces: WorkspaceGrant[];
  boards?: BoardGrant[];
  url?: string;
}

interface InviteWorkspaceSelection {
  workspaceId: string;
  workspaceName: string;
  selected: boolean;
  role: "admin" | "member";
}

interface InviteBoardSelection {
  boardId: string;
  boardName: string;
  // Null for standalone boards, whose hidden workspace is never shown to people.
  workspaceName: string | null;
  selected: boolean;
  role: "editor" | "observer";
}

interface OrgBoardOption {
  id: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "standard" | "board";
  clientId: string;
  clientName: string;
}

/**
 * Tab-scoped state for `/settings/users`. Provided on `AccountSettingsUsersPage` so member roster,
 * guest seats, invite composer, and org membership sockets load only when the Users tab is visited.
 */
@Injectable()
export class UsersSettingsService implements OnDestroy {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthService);
  private readonly confirm = inject(ConfirmService);
  private readonly upgradePrompt = inject(UpgradePromptService);
  private readonly ctx = inject(AccountSettingsContext);
  private readonly unregisterOrgRealtime: () => void;

  readonly user = this.ctx.user;
  readonly isHosted = this.ctx.isHosted;
  readonly isClientAdmin = this.ctx.isClientAdmin;
  readonly isOrgOwner = this.ctx.isOrgOwner;
  readonly planTier = this.ctx.planTier;
  readonly usedSeats = this.ctx.usedSeats;
  readonly purchasedSeats = this.ctx.purchasedSeats;
  readonly availableSeats = this.ctx.availableSeats;

  readonly orgUsers = signal<OrgUser[]>([]);
  readonly orgGuestSeats = signal<OrgGuestSeat[]>([]);
  readonly orgGuestSeatRows = computed(() =>
    this.orgGuestSeats().map((guest) => ({
      ...guest,
      workspaces: Array.from(
        new Map(guest.boards.map((board) => [board.workspaceId, board.workspaceName])).entries(),
        ([workspaceId, workspaceName]) => ({ workspaceId, workspaceName }),
      ),
    })),
  );
  readonly orgUserSearch = signal("");
  readonly filteredOrgUsers = computed(() => {
    const q = this.orgUserSearch().trim().toLowerCase();
    const users = q
      ? this.orgUsers().filter(
        (u) => u.displayName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q),
      )
      : this.orgUsers();
    return [...users].sort(
      (a, b) => ORG_ROLE_RANK[a.role] - ORG_ROLE_RANK[b.role]
        || a.displayName.localeCompare(b.displayName, appLocale(), { sensitivity: "base" }),
    );
  });
  readonly orgInvites = signal<OrgInvite[]>([]);
  readonly orgUsersError = signal<string | null>(null);
  // Workspaces a plan downgrade archived. Hidden everywhere else; shown read-only here so admins can
  // see why they vanished. Restored automatically when the org upgrades, so there is no manual action.
  readonly archivedWorkspaces = signal<ArchivedWorkspace[]>([]);
  // Members suspended by a downgrade are surfaced with a badge and excluded from the active count.
  readonly suspendedMemberCount = computed(() => this.orgUsers().filter((u) => u.suspendedAt).length);
  // Free-tier hosted orgs cap the number of people. Gates the invite form; API still enforces.
  // Counts active members only, matching the server (pending invites and suspended members don't reserve slots).
  readonly memberLimitReached = computed(() => {
    if (!this.isHosted()) return false;
    const max = this.auth.maxOrgMembers();
    return max !== null && this.orgUsers().filter((u) => !u.suspendedAt).length >= max;
  });

  readonly inviteOrgRole = signal<"member" | "admin">("member");
  readonly inviteExpiresInDays = signal<number | null>(7);
  /** Optional: when filled, the API also emails the invite link to this address. */
  readonly inviteEmail = signal("");
  /** The address the last created invite was emailed to, for the confirmation under the form. */
  readonly inviteSentTo = signal<string | null>(null);
  readonly inviteWorkspaces = signal<InviteWorkspaceSelection[]>([]);
  // Workspace membership alone opens no board, so the invite can also name the boards the person
  // will work on. Admin invites skip this: organisation admins already open every board.
  readonly inviteBoards = signal<InviteBoardSelection[]>([]);
  readonly createdInviteUrl = this.ctx.createdInviteUrl;
  readonly inviteCopied = this.ctx.inviteCopied;
  readonly inviteBusy = signal(false);
  readonly inviteError = signal<string | null>(null);
  // Per-row copy confirmation for the pending-invite list. The raw token only exists client-side for
  // invites created in this session, so the copy affordance is per-invite rather than page-wide.
  readonly inviteCopiedId = signal<string | null>(null);

  constructor() {
    this.unregisterOrgRealtime = this.ctx.registerOrgRealtimeListener({
      onProfileUpdated: ({ userId, displayName, avatarUrl }) => {
        this.orgUsers.update((users) => users.map((user) => user.id === userId ? { ...user, displayName, avatarUrl } : user));
        this.orgGuestSeats.update((guests) => guests.map((guest) => guest.userId === userId ? { ...guest, displayName, avatarUrl } : guest));
      },
      onUserAdded: () => void this.loadOrgUsers(),
      onUserRoleChanged: () => void this.loadOrgUsers(),
      onUserRemoved: () => void this.loadOrgUsers(),
      onInviteCreated: (invite) =>
        this.orgInvites.update((invites) =>
          invites.some((i) => i.id === invite.id) ? invites : [...invites, {
            ...invite,
            expiresAt: invite.expiresAt as string | null,
            createdAt: invite.createdAt as string,
            // The event carries ids only; names come from the pickers this page already loaded.
            workspaces: invite.workspaces.map((w) => ({ ...w, workspaceName: this.inviteWorkspaces().find((row) => row.workspaceId === w.workspaceId)?.workspaceName ?? "" })),
            boards: (invite.boards ?? []).map((b) => ({ ...b, boardName: this.inviteBoards().find((row) => row.boardId === b.boardId)?.boardName ?? "" })),
          }],
        ),
      onInviteRevoked: ({ id }) =>
        this.orgInvites.update((invites) => invites.filter((i) => i.id !== id)),
    });
    effect(() => {
      if (this.ctx.settingsScope() && this.isClientAdmin()) {
        void this.loadOrgUsers();
      }
    });
  }

  ngOnDestroy(): void {
    this.unregisterOrgRealtime();
  }

  private async loadOrgUsers(): Promise<void> {
    this.orgUsersError.set(null);
    try {
      const [users, invites, workspaces, archived, boards] = await Promise.all([
        this.api.get<OrgUser[]>("/clients/me/users"),
        this.api.get<OrgInvite[]>("/clients/me/invites"),
        this.api.get<{ id: string; name: string }[]>("/workspaces"),
        this.api.get<ArchivedWorkspace[]>("/clients/me/archived-workspaces"),
        this.api.get<OrgBoardOption[]>("/boards"),
      ]);
      const guestSeats = this.isHosted() ? await this.api.get<OrgGuestSeat[]>("/clients/me/guest-seats") : [];
      this.orgUsers.set(users);
      this.orgGuestSeats.set(guestSeats);
      this.orgInvites.set(invites);
      this.archivedWorkspaces.set(archived);
      const existing = new Map(this.inviteWorkspaces().map((w) => [w.workspaceId, w]));
      this.inviteWorkspaces.set(
        workspaces.map((w) => existing.get(w.id) ?? { workspaceId: w.id, workspaceName: w.name, selected: false, role: "member" }),
      );
      // /boards spans every organisation the identity belongs to; an invite can only grant this one's.
      const orgBoards = boards.filter((board) => board.clientId === this.user()?.clientId);
      const existingBoards = new Map(this.inviteBoards().map((b) => [b.boardId, b]));
      this.inviteBoards.set(orgBoards.map((board) => existingBoards.get(board.id) ?? {
        boardId: board.id,
        boardName: board.name,
        workspaceName: board.workspaceKind === "board" ? null : board.workspaceName,
        // A single-board organisation (typically one that started with "Create a board") has only one
        // place to invite someone to, so that is the default.
        selected: orgBoards.length === 1,
        role: "editor",
      }));
    } catch (err) {
      this.orgUsersError.set(extractAccountSettingsError(err));
    }
  }

  orgUserPresenceWorkspaceId(orgUser: OrgUser): string | null {
    // Presence is workspace-scoped, so the org-wide users list subscribes through one shared
    // workspace when available while still using the user-level lastOnlineAt for offline tooltips.
    return orgUser.workspaces[0]?.workspaceId ?? null;
  }

  toggleInviteWorkspace(workspaceId: string): void {
    this.inviteWorkspaces.update((rows) =>
      rows.map((r) => (r.workspaceId === workspaceId ? { ...r, selected: !r.selected } : r)),
    );
  }

  setInviteWorkspaceRole(workspaceId: string, role: "admin" | "member"): void {
    this.inviteWorkspaces.update((rows) =>
      rows.map((r) => (r.workspaceId === workspaceId ? { ...r, role } : r)),
    );
  }

  toggleInviteBoard(boardId: string): void {
    this.inviteBoards.update((rows) =>
      rows.map((r) => (r.boardId === boardId ? { ...r, selected: !r.selected } : r)),
    );
  }

  setInviteBoardRole(boardId: string, role: "editor" | "observer"): void {
    this.inviteBoards.update((rows) =>
      rows.map((r) => (r.boardId === boardId ? { ...r, role } : r)),
    );
  }

  async changeOrgRole(userId: string, role: OrgRole): Promise<void> {
    this.orgUsersError.set(null);
    try {
      await this.api.patch(`/clients/me/users/${userId}`, { role });
      await this.loadOrgUsers();
    } catch (err) {
      this.orgUsersError.set(extractAccountSettingsError(err));
    }
  }

  async removeOrgUser(userId: string): Promise<void> {
    this.orgUsersError.set(null);
    const orgUser = this.orgUsers().find((u) => u.id === userId);
    if (!orgUser) return;
    if (orgUser.role === "owner" && !this.isOrgOwner()) return;
    if (!await this.confirm.open({
      title: $localize`Remove ${orgUser.displayName}:person: from the organisation?`,
      message: $localize`They will lose access to every workspace and board in this organisation.`,
      confirmLabel: $localize`:Confirm button:Remove`,
      danger: true,
    })) return;
    try {
      await this.api.delete(`/clients/me/users/${userId}`);
      this.orgUsers.update((users) => users.filter((u) => u.id !== userId));
      if (this.isHosted()) void this.ctx.loadBillingInfo();
    } catch (err) {
      this.orgUsersError.set(extractAccountSettingsError(err));
    }
  }

  async createInvite(e: Event): Promise<void> {
    e.preventDefault();
    this.inviteError.set(null);
    if (this.memberLimitReached()) {
      // The attempted invite is the commercial context: quote the resulting team, not a generic
      // plan card detached from what the admin was trying to accomplish.
      await this.upgradePrompt.open({ reason: "member", source: "organisation_users", projectedSeats: this.usedSeats() + 1 });
      return;
    }
    // Workspaces and boards are both optional: an organisation that only has standalone boards has
    // no workspace to offer, and an organisation-only invite is a valid starting point.
    this.inviteBusy.set(true);
    try {
      const orgRole = this.inviteOrgRole();
      const email = this.inviteEmail().trim();
      const body = {
        orgRole,
        ...(email ? { email } : {}),
        expiresInDays: this.inviteExpiresInDays(),
        workspaces: this.inviteWorkspaces()
          .filter((w) => w.selected)
          .map((w) => ({ workspaceId: w.workspaceId, role: w.role })),
        boards: orgRole === "admin" ? [] : this.inviteBoards()
          .filter((b) => b.selected)
          .map((b) => ({ boardId: b.boardId, role: b.role })),
      };
      const res = await this.api.post<{ id: string; token: string }>("/clients/me/invites", body);
      const inviteUrl = `${location.origin}/signup?invite=${res.token}`;
      this.createdInviteUrl.set(inviteUrl);
      this.inviteSentTo.set(email || null);
      this.inviteEmail.set("");
      this.inviteCopied.set(false);
      await navigator.clipboard.writeText(inviteUrl).then(() => this.inviteCopied.set(true)).catch(() => { });
      this.inviteWorkspaces.update((rows) => rows.map((r) => ({ ...r, selected: false })));
      this.inviteBoards.update((rows) => rows.map((r) => ({ ...r, selected: rows.length === 1, role: "editor" })));
      await this.loadOrgUsers();
      this.orgInvites.update((invites) => invites.map((i) => (i.id === res.id ? { ...i, url: inviteUrl } : i)));
    } catch (err) {
      this.inviteError.set(extractAccountSettingsError(err));
    } finally {
      this.inviteBusy.set(false);
    }
  }

  async copyInviteUrl(): Promise<void> {
    const url = this.createdInviteUrl();
    if (!url) return;
    await navigator.clipboard.writeText(url).catch(() => { });
    this.inviteCopied.set(true);
  }

  async copyInviteLink(invite: OrgInvite): Promise<void> {
    if (!invite.url) return;
    await navigator.clipboard.writeText(invite.url).catch(() => { });
    this.inviteCopiedId.set(invite.id);
  }

  async revokeInvite(id: string): Promise<void> {
    // Revoking is irreversible and instantly breaks a link that may already be in someone's inbox,
    // so it is confirmed like the other destructive membership actions on this page.
    if (!await this.confirm.open({
      title: $localize`Revoke this invite link?`,
      message: $localize`Anyone who still has the link will no longer be able to join. People who already accepted it keep their access.`,
      confirmLabel: $localize`:Confirm button — revoke an invite link:Revoke`,
      danger: true,
    })) return;
    try {
      await this.api.delete(`/invites/${id}`);
      this.orgInvites.update((invites) => invites.filter((i) => i.id !== id));
    } catch (err) {
      this.orgUsersError.set(extractAccountSettingsError(err));
    }
  }

  // Pending org invites are link-only (no invitee email), so the row leans on expiry urgency for
  // scannability. The API already filters out expired invites, but an open admin session can hold a
  // row past its expiry, hence the "Expired" branch.
  inviteExpiry(invite: OrgInvite): { label: string; tooltip: string; urgent: boolean } {
    if (!invite.expiresAt) return { label: $localize`:Invite expiry — the link never expires:Never`, tooltip: $localize`This link stays valid until it is revoked.`, urgent: false };
    const expiresAt = new Date(invite.expiresAt);
    const absolute = formatDateTime(expiresAt, "medium");
    const days = Math.ceil((expiresAt.getTime() - Date.now()) / 86_400_000);
    const expiresTooltip = $localize`:Invite expiry tooltip:Expires ${absolute}:date:.`;
    if (days < 0) return { label: $localize`:Invite expiry status:Expired`, tooltip: $localize`:Invite expiry tooltip:Expired ${absolute}:date:.`, urgent: true };
    if (days === 0) return { label: $localize`:Invite expiry — expires today:Today`, tooltip: expiresTooltip, urgent: true };
    if (days === 1) return { label: $localize`:Invite expiry — expires tomorrow:Tomorrow`, tooltip: expiresTooltip, urgent: true };
    return { label: icu($localize`:Invite expiry — days until the link expires:{count, plural, one {In # day} other {In # days}}`, { count: days }), tooltip: expiresTooltip, urgent: days <= 3 };
  }

  // Attribution resolves against the already-loaded roster; falls back to the bare date when the
  // creator has since been removed from the organisation.
  inviteCreatedLabel(invite: OrgInvite): string {
    const created = formatDate(invite.createdAt, "medium");
    const author = this.orgUsers().find((u) => u.id === invite.createdById)?.displayName;
    return author ? $localize`:Invite creation date and creator:Created ${created}:date: by ${author}:person:` : $localize`:Invite creation date:Created ${created}:date:`;
  }

  orgRoleLabel(role: OrgRole): string {
    return ORG_ROLE_LABELS[role];
  }
}
