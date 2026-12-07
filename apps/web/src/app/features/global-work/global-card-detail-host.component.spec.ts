import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import type { WorkCard, WorkCatalog } from "@kanera/shared/dto";
import { expandCardSummary } from "@kanera/shared/events";
import { expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import { SocketService } from "../../core/realtime/socket.service";
import { BoardSocketBridge } from "../board/board-socket-bridge";
import { BoardState } from "../board/board-state";
import { GlobalCardDetailHostComponent } from "./global-card-detail-host.component";

const card: WorkCard = {
  id: "40000000-0000-4000-8000-000000000001",
  number: 1,
  key: "WORK-1",
  organisationKey: "0123456789ABCDEF",
  boardId: "30000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000001",
  listId: "50000000-0000-4000-8000-000000000001",
  title: "Ship it",
  position: "1000.0000000000",
  createdAt: new Date("2026-07-01T00:00:00.000Z"),
  updatedAt: new Date("2026-07-01T00:00:00.000Z"),
};

const catalog: WorkCatalog = {
  organisations: [{ id: "10000000-0000-4000-8000-000000000001", name: "Kanera", external: false }],
  workspaces: [{
    id: card.workspaceId,
    organisationId: "10000000-0000-4000-8000-000000000001",
    name: "Delivery",
    icon: null,
    accentColor: null,
    kind: "standard",
    viewerCanAccessWorkspace: true,
    inProgressAlertDays: 7, timeZone: "UTC",
  }],
  boards: [{
    id: card.boardId,
    workspaceId: card.workspaceId,
    name: "Roadmap",
    icon: "layout-kanban",
    iconColor: "blue",
    viewerRole: "editor",
    assignedItemsOnly: false, inProgressEnabled: true, dependenciesEnabled: true, timelineEnabled: true,
  }],
  lists: [{
    id: card.listId,
    workspaceId: card.workspaceId,
    name: "Next",
    icon: "list",
    color: null,
    inProgress: false,
    position: "1000.0000000000",
  }],
  labels: [],
  customFields: [],
  people: [{
    userId: "60000000-0000-4000-8000-000000000001",
    organisationId: "10000000-0000-4000-8000-000000000001",
    displayName: "Viewer",
    avatarUrl: null,
    boardIds: [card.boardId],
    guestBoardIds: [],
  }],
};


it.each([403, 404])("closes the drawer on %s before looking up any cached board", async (status) => {
  const cache = { loadBoard: vi.fn().mockResolvedValue({ board: { id: card.boardId } }), revokeBoardAccess: vi.fn().mockResolvedValue(undefined) };
  const state = { hydrate: vi.fn(), clear: vi.fn(), cardsById: signal(new Map([[card.id, expandCardSummary(card)]])) };
  await TestBed.configureTestingModule({ providers: [
    provideZonelessChangeDetection(),
    { provide: ApiClient, useValue: { get: vi.fn().mockRejectedValue(new ApiError(status, {})) } },
    { provide: AuthService, useValue: { user: () => ({ id: "viewer" }) } },
    { provide: OfflineCacheService, useValue: cache },
    { provide: SocketService, useValue: { connect: () => ({ on: vi.fn(), off: vi.fn() }) } },
  ] }).overrideComponent(GlobalCardDetailHostComponent, { set: { template: "", providers: [
    { provide: BoardState, useValue: state },
    { provide: BoardSocketBridge, useValue: { attach: () => vi.fn() } },
  ] } }).compileComponents();
  const fixture = TestBed.createComponent(GlobalCardDetailHostComponent);
  fixture.componentRef.setInput("card", card);
  fixture.componentRef.setInput("catalog", catalog);
  const closed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  fixture.detectChanges();
  await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  expect(cache.loadBoard).not.toHaveBeenCalled();
  expect(cache.revokeBoardAccess).toHaveBeenCalledWith(card.boardId);
  expect(state.clear).toHaveBeenCalled();
  expect(fixture.componentInstance.ready()).toBe(false);
  fixture.destroy();
});
