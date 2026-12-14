import { Injectable, computed, effect, inject, signal } from "@angular/core";
import { ApiClient } from "../../../core/api/api.client";
import { appLocale } from "../../../core/i18n/locale";
import { copyToClipboard } from "../../../shared/clipboard";
import { ConfirmService } from "../../../shared/confirm.service";
import type { UpgradePromptReason } from "../../../shared/upgrade-prompt.service";
import { WorkspaceSettingsContext } from "../workspace-settings.context";
import {
  extractWorkspaceSettingsError,
  isSeatLimitReached,
  type AcceptedGuestRow,
  type BoardGuestRole,
  type GuestSeatPreviewResponse,
  type PendingGuestInviteRow,
  type RemoveGuestResponse,
} from "../workspace-settings.types";

@Injectable()
export class GuestsSettingsService {
  private readonly api = inject(ApiClient);
  private readonly confirm = inject(ConfirmService);
  private readonly ctx = inject(WorkspaceSettingsContext);

  readonly workspaceId = this.ctx.workspaceId;
  readonly guestsAllowed = this.ctx.guestsAllowed;
  readonly guestBoards = this.ctx.guestBoards;
  readonly acceptedGuests = this.ctx.acceptedGuests;
  readonly pendingGuestInvites = this.ctx.pendingGuestInvites;

  readonly guestBoardId = signal("");
  readonly guestEmail = signal("");
  readonly guestRole = signal<BoardGuestRole>("editor");
  readonly guestAssignedItemsOnly = signal(false);
  readonly guestError = signal<string | null>(null);
  readonly guestBusy = signal(false);
  readonly guestRemovingId = signal<string | null>(null);
  readonly guestAccessUpdatingId = signal<string | null>(null);
  readonly createdGuestInviteUrl = this.ctx.createdGuestInviteUrl;
  readonly guestInviteCopied = this.ctx.guestInviteCopied;

  readonly duplicatePendingGuestInvite = computed(() => {
    const boardId = this.guestBoardId();
    const email = this.guestEmail().trim().toLowerCase();
    if (!boardId || !email) return false;
    return this.pendingGuestInvites().some((invite) => {
      if (invite.email.toLowerCase() !== email) return false;
      const boards = invite.boards ?? [{ boardId: invite.boardId, boardName: invite.boardName, role: invite.role }];
      return boards.some((board) => board.boardId === boardId);
    });
  });

  readonly sortedAcceptedGuests = computed(() =>
    [...this.acceptedGuests()].sort(
      (a, b) =>
        a.displayName.localeCompare(b.displayName, appLocale(), { sensitivity: "base" })
        || a.email.localeCompare(b.email, appLocale(), { sensitivity: "base" })
        || a.boardName.localeCompare(b.boardName, appLocale(), { sensitivity: "base" }),
    ),
  );

  readonly sortedPendingGuestInvites = computed(() =>
    [...this.pendingGuestInvites()].sort(
      (a, b) =>
        a.email.localeCompare(b.email, appLocale(), { sensitivity: "base" })
        || a.boardName.localeCompare(b.boardName, appLocale(), { sensitivity: "base" }),
    ),
  );

  constructor() {
    effect(() => {
      const boards = this.guestBoards();
      const selected = this.guestBoardId();
      if (boards.length === 0) {
        this.guestBoardId.set("");
        return;
      }
      if (!selected || !boards.some((board) => board.id === selected)) {
        this.guestBoardId.set(boards[0]!.id);
      }
    });
  }

  openUpgradePrompt(reason: UpgradePromptReason): Promise<void> {
    return this.ctx.openUpgradePrompt(reason);
  }

  copyText(value: string | null): Promise<void> {
    return this.ctx.copyText(value);
  }

  async inviteGuest(e: Event): Promise<void> {
    e.preventDefault();
    await this.submitGuestInvite();
  }

  private async submitGuestInvite(): Promise<void> {
    const boardId = this.guestBoardId();
    const email = this.guestEmail().trim();
    if (!boardId || !email || this.guestBusy()) return;
    if (this.duplicatePendingGuestInvite()) {
      this.guestError.set($localize`There is already a pending invite for this email and board.`);
      return;
    }
    this.guestBusy.set(true);
    this.guestError.set(null);
    try {
      const preview = await this.api.post<GuestSeatPreviewResponse>(`/workspaces/${this.workspaceId()}/guests/seat-preview`, {
        boardId,
        email,
        role: this.guestRole(),
        assignedItemsOnly: this.guestAssignedItemsOnly(),
      });
      if (preview.paidGuestSeatRequired) {
        // Paid guest seats come from the org's pre-purchased pool. Explain that before the mutation,
        // because the next request will allocate the seat immediately for existing external users.
        const confirmed = await this.confirm.open({
          title: $localize`Use a paid seat for this guest?`,
          message: $localize`A guest's first board is free. Adding their second board uses one of your purchased seats; further boards reuse that seat. Your bill will not change right now, and the seat becomes available again when their access returns to one board.`,
          confirmLabel: $localize`:Confirm button:Use seat`,
          danger: false,
        });
        if (!confirmed) return;
      }
      const result = await this.api.post<{
        status: "added" | "invited";
        guest?: AcceptedGuestRow | null;
        invite?: PendingGuestInviteRow;
        token?: string;
      }>(`/workspaces/${this.workspaceId()}/guests/invitations`, {
        boardId,
        email,
        role: this.guestRole(),
        assignedItemsOnly: this.guestAssignedItemsOnly(),
      });
      if (result.guest) {
        this.acceptedGuests.update((rows) => {
          const nextRows = rows
            .filter((row) => !(row.boardId === result.guest!.boardId && row.userId === result.guest!.userId))
            .map((row) => (row.userId === result.guest!.userId && result.guest!.paidGuestSeat ? { ...row, paidGuestSeat: true } : row));
          return [...nextRows, result.guest!];
        });
      }
      if (result.invite) {
        const inviteUrl = result.token ? `${location.origin}/board-invite?token=${encodeURIComponent(result.token)}` : result.invite.url;
        const invite = inviteUrl ? { ...result.invite, url: inviteUrl } : result.invite;
        this.pendingGuestInvites.update((rows) => {
          const matchIndex = rows.findIndex((row) => row.id === invite.id);
          if (matchIndex === -1) return [...rows, invite];
          const next = [...rows];
          const existing = next[matchIndex]!;
          const existingBoards = existing.boards ?? [{ boardId: existing.boardId, boardName: existing.boardName, role: existing.role }];
          const addedBoards = invite.boards ?? [{ boardId: invite.boardId, boardName: invite.boardName, role: invite.role }];
          const boardMap = new Map(existingBoards.map((board) => [board.boardId, board]));
          for (const board of addedBoards) boardMap.set(board.boardId, board);
          next[matchIndex] = {
            ...existing,
            ...invite,
            url: invite.url ?? existing.url,
            boardId: existing.boardId,
            boardName: existing.boardName,
            role: existing.role,
            boards: [...boardMap.values()],
          };
          return next;
        });
        if (inviteUrl) {
          this.createdGuestInviteUrl.set(inviteUrl);
          this.guestInviteCopied.set(false);
          if (typeof navigator !== "undefined" && navigator.clipboard) {
            await navigator.clipboard.writeText(inviteUrl).then(() => this.guestInviteCopied.set(true)).catch(() => { });
          }
        }
      } else {
        this.createdGuestInviteUrl.set(null);
        this.guestInviteCopied.set(false);
      }
      this.guestEmail.set("");
      this.guestRole.set("editor");
      this.guestAssignedItemsOnly.set(false);
    } catch (error) {
      if (isSeatLimitReached(error)) {
        this.guestError.set($localize`Adding this guest needs a seat, but all purchased seats are in use. Buy more seats on the Account Plan page, then try again.`);
        return;
      }
      this.guestError.set(extractWorkspaceSettingsError(error));
    } finally {
      this.guestBusy.set(false);
    }
  }

  async copyGuestInviteUrl(value: string | null): Promise<void> {
    if (!value) return;
    await copyToClipboard(value);
    this.guestInviteCopied.set(true);
  }

  async removeGuest(boardId: string, userId: string): Promise<void> {
    const guest = this.acceptedGuests().find((row) => row.boardId === boardId && row.userId === userId);
    if (!guest) return;
    const workspaceId = this.workspaceId();
    const index = this.acceptedGuests().indexOf(guest);
    this.guestError.set(null);
    this.ctx.deferDelete({
      message: $localize`:Undo toast:${guest.displayName}:person: removed from "${guest.boardName}:board:".`,
      icon: "user-minus",
      hide: () => this.acceptedGuests.update((rows) => rows.filter((row) => !(row.boardId === boardId && row.userId === userId))),
      restore: () => this.acceptedGuests.update((rows) => [...rows.slice(0, index), guest, ...rows.slice(index)]),
      request: async () => {
        const result = await this.api.delete<RemoveGuestResponse>(`/workspaces/${workspaceId}/guests/${boardId}/${userId}`);
        if (result?.paidGuestSeatRemoved) {
          this.acceptedGuests.update((rows) => rows.map((row) => (row.userId === userId ? { ...row, paidGuestSeat: false } : row)));
        }
      },
    });
  }

  async updateGuestAssignedItemsOnly(guest: AcceptedGuestRow, assignedItemsOnly: boolean): Promise<void> {
    if (this.guestAccessUpdatingId()) return;
    if (guest.assignedItemsOnly === assignedItemsOnly) return;
    const key = `${guest.boardId}:${guest.userId}`;
    const previous = this.acceptedGuests();
    this.guestAccessUpdatingId.set(key);
    this.guestError.set(null);
    this.acceptedGuests.update((rows) =>
      rows.map((row) => (row.boardId === guest.boardId && row.userId === guest.userId ? { ...row, assignedItemsOnly } : row)),
    );
    try {
      await this.api.patch(`/boards/${guest.boardId}/members/${guest.userId}`, {
        role: guest.role,
        assignedItemsOnly,
      });
    } catch (error) {
      this.acceptedGuests.set(previous);
      this.guestError.set(extractWorkspaceSettingsError(error));
    } finally {
      this.guestAccessUpdatingId.set(null);
    }
  }

  async revokeGuestInvite(invitationId: string): Promise<void> {
    const invite = this.pendingGuestInvites().find((row) => row.id === invitationId);
    if (!invite) return;
    if (!await this.confirm.open({
      title: $localize`:Confirm dialog title:Revoke invite for ${invite.email}:email:?`,
      message: $localize`:Confirm dialog; the board name(s) follow:This invitation to ${this.pendingInviteBoardLabel(invite)}:boards: will stop working.`,
    })) return;
    this.guestRemovingId.set(invitationId);
    this.guestError.set(null);
    try {
      await this.api.delete(`/workspaces/${this.workspaceId()}/guests/invitations/${invitationId}`);
      this.pendingGuestInvites.update((rows) => rows.filter((row) => row.id !== invitationId));
    } catch (error) {
      this.guestError.set(extractWorkspaceSettingsError(error));
    } finally {
      this.guestRemovingId.set(null);
    }
  }

  pendingInviteBoardLabel(invite: PendingGuestInviteRow): string {
    const boards = invite.boards ?? [{ boardId: invite.boardId, boardName: invite.boardName, role: invite.role }];
    return boards.map((board) => board.boardName).join(", ");
  }
}
