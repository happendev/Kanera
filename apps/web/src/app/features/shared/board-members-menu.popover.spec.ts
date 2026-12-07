import { computed, provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WireBoardMemberUser } from "@kanera/shared/events";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AuthService, type AuthUser, type OrgRole } from "../../core/auth/auth.service";
import { SocketService } from "../../core/realtime/socket.service";
import { ConfirmService } from "../../shared/confirm.service";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { BoardMembersMenu, type BoardAccessMemberRow } from "./board-members-menu.popover";
import { beforeEach, describe, expect, it, vi } from "vitest";

const member = (userId: string, clientId: string): WireBoardMemberUser => ({
  userId,
  clientId,
  displayName: userId,
  avatarUrl: null,
  lastOnlineAt: null,
  role: "editor",
  source: "board",
  isOrganisationMember: clientId.startsWith("owner"),
});

type Candidate = { userId: string; clientId: string; displayName: string; email: string; avatarUrl: null; isGuest?: boolean };

/** Answers the three reads the management view makes when it opens. */
function managementApi(members: unknown[], candidates: Candidate[] | unknown[] = [], scope: "workspace" | "organisation" = "workspace", invites: unknown[] = []) {
  return (path: string) => Promise.resolve(
    path.endsWith("/member-candidates") ? { scope, members: candidates }
    : path.endsWith("/invites") ? invites
    : members);
}

describe("BoardMembersMenu", () => {
  const socket = { on: vi.fn(), off: vi.fn() };
  const api = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() };
  const joinBoard = vi.fn(() => vi.fn());
  const authUser = signal<AuthUser | null>(null);
  const upgradePrompt = { open: vi.fn() };
  const signInAs = (role: OrgRole, activeClientId = "owner") => authUser.set({ id: "self", clientId: "home", activeClientId, role, timezone: "UTC" } as AuthUser);

  beforeEach(() => {
    vi.clearAllMocks();
    authUser.set(null);
    TestBed.configureTestingModule({
      imports: [BoardMembersMenu],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
        { provide: ConfirmService, useValue: { open: vi.fn() } },
        { provide: AuthService, useValue: { user: authUser, isOrgAdmin: computed(() => ["owner", "admin"].includes(authUser()?.role ?? "")), guestsAllowed: () => true } },
        { provide: UpgradePromptService, useValue: upgradePrompt },
        { provide: SocketService, useValue: { activeWorkspaceIds: signal(new Set<string>()), connect: () => socket, joinBoard, joinWorkspace: () => vi.fn() } },
      ],
    });
  });

  it("keeps membership on cancellation, unsaved rejection, and API failure; emits success once", async () => {
    const fixture = TestBed.createComponent(BoardMembersMenu);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("currentUserId", "self");
    const self = member("self", "owner");
    const component = fixture.componentInstance;
    const confirm = vi.mocked(TestBed.inject(ConfirmService).open);
    const unsaved = vi.spyOn(TestBed.inject(UnsavedWorkService), "confirmNavigation");
    const removed = vi.fn();
    component.memberRemoved.subscribe(removed);
    confirm.mockResolvedValue(false);
    await component.leaveMembership(self);
    expect(api.delete).not.toHaveBeenCalled();
    expect(unsaved).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    unsaved.mockReturnValue(false);
    await component.leaveMembership(self);
    expect(api.delete).not.toHaveBeenCalled();
    unsaved.mockReturnValue(true);
    api.delete.mockRejectedValueOnce(new Error("Cannot leave"));
    await component.leaveMembership(self);
    expect(component.error()).toBe("Cannot leave");
    expect(removed).not.toHaveBeenCalled();
    let resolve!: () => void;
    api.delete.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
    const pending = component.leaveMembership(self);
    await Promise.resolve();
    expect(component.busy()).toBe(true);
    await component.leaveMembership(self);
    expect(api.delete).toHaveBeenCalledTimes(2);
    resolve();
    await pending;
    expect(removed).toHaveBeenCalledExactlyOnceWith("self");
    expect(component.busy()).toBe(false);
    expect(component.confirmingRemoval()).toBe(false);
  });

  it("groups inherited admins apart, says why they have access, and gives them no controls", async () => {
    const inheritedAdmin: BoardAccessMemberRow = {
      boardId: "standalone-board-1",
      userId: "org-admin",
      clientId: "owner",
      displayName: "Organisation Admin",
      email: "admin@example.com",
      avatarUrl: null,
      role: "editor",
      pinned: true,
      isOrganisationMember: true,
      accessSource: "organisation_admin",
      addedAt: new Date(),
    };
    const workspaceAdmin: BoardAccessMemberRow = { ...inheritedAdmin, userId: "ws-admin", displayName: "Workspace Admin", accessSource: "workspace_admin" };
    api.get.mockImplementation(managementApi([inheritedAdmin, workspaceAdmin], [], "organisation"));
    const fixture = TestBed.createComponent(BoardMembersMenu);
    fixture.componentRef.setInput("boardId", "standalone-board-1");
    fixture.componentRef.setInput("ownerClientId", "owner");
    fixture.componentRef.setInput("canManage", true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    const admins = host.querySelector<HTMLElement>(".bmp-section");
    expect(admins?.querySelector(".bmp-section-title")?.textContent).toBe("Admins");
    expect(admins?.textContent).toContain("Organisation admin");
    expect(admins?.textContent).toContain("Workspace admin");
    expect(host.querySelectorAll(".bmp-role-admin")).toHaveLength(2);
    expect(host.querySelector(".bmp-access")).toBeNull();
    expect(host.querySelector(".bmp-remove")).toBeNull();
    // Only the admins section renders: an empty Members heading under them would read as a gap.
    expect(host.querySelectorAll(".bmp-section")).toHaveLength(1);
    expect(fixture.componentInstance.adminHint(workspaceAdmin)).toContain("workspace settings");
    expect(fixture.componentInstance.adminHint(inheritedAdmin)).toContain("organisation settings");
  });

  describe("search and add", () => {
    const ben: Candidate = { userId: "ben", clientId: "owner", displayName: "Ben Ortega", email: "ben@example.com", avatarUrl: null };
    const maya: Candidate = { userId: "maya", clientId: "guest-org", displayName: "Maya Chen", email: "maya@external.test", avatarUrl: null, isGuest: true };
    const onBoard: BoardAccessMemberRow = { boardId: "board-1", userId: "nina", clientId: "owner", displayName: "Nina Park", email: "nina@example.com", avatarUrl: null, role: "editor", pinned: false, isOrganisationMember: true, addedAt: new Date() };
    const pending = { id: "invite-1", kind: "guest", email: "sam@client.test", role: "editor", assignedItemsOnly: false, expiresAt: null, createdAt: "2026-11-18T10:00:00.000Z" };

    async function renderManager() {
      api.get.mockImplementation(managementApi([onBoard], [ben, maya, { ...onBoard, avatarUrl: null }], "workspace", [pending]));
      const fixture = TestBed.createComponent(BoardMembersMenu);
      fixture.componentRef.setInput("boardId", "board-1");
      fixture.componentRef.setInput("workspaceId", "workspace-1");
      fixture.componentRef.setInput("ownerClientId", "owner");
      fixture.componentRef.setInput("canManage", true);
      fixture.detectChanges();
      await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
      fixture.detectChanges();
      return { fixture, host: fixture.nativeElement as HTMLElement };
    }
    const search = (fixture: ReturnType<typeof TestBed.createComponent<BoardMembersMenu>>, text: string) => { fixture.componentInstance.query.set(text); fixture.detectChanges(); };

    it("treats an add that lost a race as done when a refresh shows the person on the board", async () => {
      signInAs("member");
      const { fixture } = await renderManager();
      const benOnBoard = { ...onBoard, userId: "ben", displayName: "Ben Ortega", email: "ben@example.com" };
      api.post.mockRejectedValueOnce(new ApiError(400, { message: "user is already a board member" }));
      api.get.mockImplementation(managementApi([onBoard, benOnBoard], [ben, maya], "workspace", []));
      const added = vi.fn();
      fixture.componentInstance.memberAdded.subscribe(added);
      await fixture.componentInstance.addCandidate(ben);
      expect(fixture.componentInstance.error()).toBeNull();
      expect(added).toHaveBeenCalledWith(expect.objectContaining({ userId: "ben" }));
    });

    it("offers an email invitation only for an address nobody here owns or has been sent", async () => {
      signInAs("member");
      const { fixture, host } = await renderManager();
      for (const known of ["ben@example.com", "NINA@example.com", "sam@client.test"]) {
        search(fixture, known);
        expect(fixture.componentInstance.inviteEmail()).toBeNull();
      }
      search(fixture, "New.Client@Example.com");
      expect(fixture.componentInstance.inviteEmail()).toBe("new.client@example.com");
      expect(host.querySelector(".bmp-results")?.textContent).toContain("Invite new.client@example.com as a guest");
      // Organisation invites stay with organisation admins; a workspace admin still gets the guest route.
      expect(host.querySelector(".bmp-results")?.textContent).not.toContain("to your organisation");

      signInAs("owner");
      fixture.detectChanges();
      expect(host.querySelector(".bmp-results")?.textContent).toContain("Invite new.client@example.com to your organisation");
    });

    it("previews the seat, confirms a paid one, then sends the guest invitation with the chosen access", async () => {
      signInAs("member");
      const { fixture } = await renderManager();
      const confirm = vi.mocked(TestBed.inject(ConfirmService).open);
      api.post.mockImplementation((path: string): Promise<unknown> => Promise.resolve(path.endsWith("/seat-preview") ? { paidGuestSeatRequired: true } : { status: "invited" }));
      fixture.componentInstance.addRole.set("observer");
      fixture.componentInstance.addAssignedItemsOnly.set(true);

      confirm.mockResolvedValueOnce(false);
      await fixture.componentInstance.inviteGuest("new@client.test");
      expect(api.post).toHaveBeenCalledTimes(1);

      confirm.mockResolvedValueOnce(true);
      await fixture.componentInstance.inviteGuest("new@client.test");
      expect(api.post).toHaveBeenLastCalledWith("/workspaces/workspace-1/guests/invitations", { boardId: "board-1", email: "new@client.test", role: "observer", assignedItemsOnly: true });
      expect(fixture.componentInstance.query()).toBe("");
      expect(fixture.componentInstance.addAssignedItemsOnly()).toBe(false);
    });

    it("sends a plan without guests to the upgrade prompt instead of the API", async () => {
      signInAs("member");
      const auth = TestBed.inject(AuthService) as unknown as { guestsAllowed: () => boolean };
      auth.guestsAllowed = () => false;
      const { fixture } = await renderManager();
      await fixture.componentInstance.inviteGuest("new@client.test");
      expect(api.post).not.toHaveBeenCalled();
      expect(upgradePrompt.open).toHaveBeenCalledExactlyOnceWith({ reason: "guest", source: "board_members" });
    });

    it("adds an existing guest only after the seat check", async () => {
      signInAs("member");
      const { fixture } = await renderManager();
      api.post.mockImplementation((path: string): Promise<unknown> => Promise.resolve(path.endsWith("/seat-preview") ? { paidGuestSeatRequired: false } : undefined));
      await fixture.componentInstance.addCandidate(maya);
      expect(api.post.mock.calls.map((call) => String(call[0]))).toEqual(["/workspaces/workspace-1/guests/seat-preview", "/boards/board-1/members"]);

      api.post.mockClear();
      await fixture.componentInstance.addCandidate(ben);
      expect(api.post.mock.calls.map((call) => String(call[0]))).toEqual(["/boards/board-1/members"]);
    });

    it("lists pending invites and withdraws one, restoring it if the server refuses", async () => {
      signInAs("member");
      const { fixture, host } = await renderManager();
      expect(host.querySelector(".bmp-invites")?.textContent).toContain("sam@client.test");
      expect(host.querySelector(".bmp-invites")?.textContent).toContain("Guest invite · Editor");

      api.delete.mockRejectedValueOnce(new ApiError(404, { message: "Not found" }));
      await fixture.componentInstance.revokeInvite(pending as never);
      expect(fixture.componentInstance.invites()).toHaveLength(1);
      expect(fixture.componentInstance.error()).toBe("Not found");

      api.delete.mockResolvedValueOnce(undefined);
      await fixture.componentInstance.revokeInvite(pending as never);
      expect(api.delete).toHaveBeenLastCalledWith("/boards/board-1/invites/invite-1?kind=guest");
      expect(fixture.componentInstance.invites()).toHaveLength(0);
      // Organisation invites are withdrawn by organisation admins only.
      expect(fixture.componentInstance.canRevoke({ ...pending, kind: "member" } as never)).toBe(false);
    });
  });

  describe("invite by link", () => {
    // A brand-new owner's board: nobody else in the organisation, so the add form has no candidates.
    async function renderEmptyBoard() {
      api.get.mockImplementation(managementApi([], [], "organisation"));
      const fixture = TestBed.createComponent(BoardMembersMenu);
      fixture.componentRef.setInput("boardId", "board-1");
      fixture.componentRef.setInput("ownerClientId", "owner");
      fixture.componentRef.setInput("canManage", true);
      fixture.detectChanges();
      await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
      fixture.detectChanges();
      return { fixture, host: fixture.nativeElement as HTMLElement };
    }

    it("creates a member invite granting only this board with the chosen role, then shows the link", async () => {
      signInAs("owner");
      vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
      api.post.mockResolvedValue({ id: "invite-1", token: "tok-123", expiresAt: "2026-11-23T10:00:00.000Z" });
      const { fixture, host } = await renderEmptyBoard();

      const invite = host.querySelector<HTMLElement>(".bmp-invite");
      expect(invite?.querySelector<HTMLSelectElement>(".bmp-invite-role")?.value).toBe("editor");
      fixture.componentInstance.inviteRole.set("observer");
      host.querySelector<HTMLButtonElement>(".bmp-invite-create")!.click();
      await vi.waitFor(() => expect(fixture.componentInstance.createdInvite()).not.toBeNull());
      fixture.detectChanges();

      expect(api.post).toHaveBeenCalledExactlyOnceWith("/clients/me/invites", {
        orgRole: "member", workspaces: [], boards: [{ boardId: "board-1", role: "observer" }], expiresInDays: 7,
      });
      expect(host.querySelector<HTMLInputElement>(".bmp-invite-url")?.value).toBe(`${location.origin}/signup?invite=tok-123`);
      expect(host.querySelector(".bmp-invite-hint")?.textContent).toContain("Anyone with this link can join this board as an observer. It expires on");
      expect(host.querySelector(".bmp-invite-copy")?.textContent).toContain("Copied");
      vi.unstubAllGlobals();
    });

    it("hides the action from board managers who are not organisation admins, or on another organisation's board", async () => {
      signInAs("member");
      const { fixture, host } = await renderEmptyBoard();
      expect(host.querySelector(".bmp-invite")).toBeNull();

      signInAs("admin", "other-org");
      fixture.detectChanges();
      expect(host.querySelector(".bmp-invite-create")).toBeNull();
      expect(fixture.componentInstance.canInvite()).toBe(false);
    });

    it("shows the error, and opens the upgrade prompt when the hosted member limit refuses the invite", async () => {
      signInAs("admin");
      const { fixture, host } = await renderEmptyBoard();
      api.post.mockRejectedValueOnce(new ApiError(400, { message: "board not in your organisation" }));
      await fixture.componentInstance.createInvite();
      fixture.detectChanges();
      expect(host.querySelector(".bmp-invite .bmp-error")?.textContent).toContain("board not in your organisation");
      expect(fixture.componentInstance.busy()).toBe(false);

      api.post.mockRejectedValueOnce(new ApiError(403, { code: "PLAN_LIMIT", limit: "members", current: 3, max: 3 }));
      await fixture.componentInstance.createInvite();
      expect(upgradePrompt.open).toHaveBeenCalledExactlyOnceWith({ reason: "member", source: "board_members", projectedSeats: 4 });
      expect(fixture.componentInstance.inviteError()).toBeNull();
      expect(fixture.componentInstance.createdInvite()).toBeNull();
    });
  });
});
