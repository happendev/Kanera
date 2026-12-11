import { provideZonelessChangeDetection, signal } from "@angular/core";
import type { ComponentFixture } from "@angular/core/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import type { HomeActivityItem, HomeGettingStartedResponse, HomeItem, HomeTodayResponse } from "@kanera/shared/dto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { PendingInvitationsService } from "../../core/board-invitations/pending-invitations.service";
import { organisationStorageKey, STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { OfflineCacheService } from "../../core/offline/offline-cache.service";
import type { AppSocket } from "../../core/realtime/socket.service";
import { SocketService } from "../../core/realtime/socket.service";
import { WorkspaceService } from "../../core/workspace/workspace.service";
import { MyPrioritiesService } from "../../core/priorities/my-priorities.service";
import { HomePage } from "./home.page";

class SocketStub {
  readonly handlers = new Map<string, (...args: unknown[]) => void>();
  readonly on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    this.handlers.set(event, handler);
    return this;
  });
  readonly off = vi.fn(() => this);

  asSocket(): AppSocket {
    return this as unknown as AppSocket;
  }
}

function item(overrides: Partial<HomeItem> = {}): HomeItem {
  return {
    kind: "card",
    id: "card-1",
    cardId: "card-1",
    cardKey: "WORK-1",
    title: "Ship the thing",
    cardTitle: null,
    bucket: "today",
    boardId: "board-1",
    boardName: "Roadmap",
    boardIcon: null,
    boardIconColor: null,
    workspaceId: "workspace-1",
    workspaceName: "Delivery",
    guestOrganisationName: null,
    listId: "list-1",
    listName: "Doing",
    labels: [],
    dueDateLocalDate: "2026-07-26",
    dueDateSlot: "anyTime",
    dueDateTimezone: "UTC",
    ...overrides,
    organisationKey: overrides.organisationKey ?? "0123456789ABCDEF",
  };
}

function payload(overrides: Partial<HomeTodayResponse> = {}): HomeTodayResponse {
  return {
    timeZone: "UTC",
    today: "2026-07-26",
    horizonEnd: "2026-08-02",
    counts: {
      overdueCards: 1,
      overdueChecklistItems: 0,
      dueTodayCards: 1,
      dueTodayChecklistItems: 0,
      dueTomorrowCards: 0,
      dueTomorrowChecklistItems: 0,
      dueLaterThisWeekCards: 1,
      dueLaterThisWeekChecklistItems: 0,
      dueWithin7DaysCards: 2,
      dueWithin7DaysChecklistItems: 0,
      assignedCards: 5,
      assignedChecklistItems: 0,
      blockedCards: 2,
      blockedDueWithin7DaysCards: 1,
    },
    items: [
      item({ id: "card-overdue", cardId: "card-overdue", bucket: "overdue", title: "Late thing" }),
      item(),
      item({ id: "card-later", cardId: "card-later", bucket: "laterThisWeek", title: "Later thing" }),
    ],
    itemsTruncated: false,
    trend: {
      days: 28,
      byDay: [{ date: "2026-07-25", completedCards: 2 }],
      thisWeek: { completedCards: 5 },
      lastWeek: { completedCards: 3 },
    },
    boardCount: 3,
    automationExecutionsRemaining: null,
    proUsage: null,
    ...overrides,
  };
}

/** What home receives once the checklist is closed; the default so other tests never see it. */
const CLOSED_CHECKLIST: HomeGettingStartedResponse = { dismissed: true, hidden: false, steps: [], teamTarget: null, notesWorkspaceId: null, timelineBoardId: null };

const BOARD_SUMMARIES: Record<string, { name: string; icon: string | null; iconColor: string | null }> = {
  "board-1": { name: "Roadmap", icon: null, iconColor: null },
  "board-2": { name: "Hiring Plan", icon: null, iconColor: null },
  "board-3": { name: "Launch", icon: null, iconColor: null },
  "board-4": { name: "Research", icon: null, iconColor: null },
  "board-5": { name: "Operations", icon: null, iconColor: null },
  "board-6": { name: "Archive", icon: null, iconColor: null },
};

describe("HomePage", () => {
  let fixture: ComponentFixture<HomePage>;

  async function render(options: {
    response?: HomeTodayResponse;
    apiFails?: boolean;
    /** Never resolves, so the loading branch stays on screen. */
    pending?: boolean;
    cached?: { key: string; cachedAt: string; response: HomeTodayResponse } | null;
    hasWorkspace?: boolean;
    /** Boards the shell has registered, which the board strip falls back to with no visit history. */
    registeredBoards?: { id: string; name: string; icon: string | null; iconColor: string | null }[];
    isOrgAdmin?: boolean;
    entitlements?: unknown;
    deploymentMode?: "hosted" | "self_hosted";
    role?: "owner" | "admin" | "member";
    /** Defaults to a closed checklist, so tests about other sections never see it. */
    gettingStarted?: HomeGettingStartedResponse;
    /** Rows for My recent activity; unset leaves the feed unanswered, so the panel stays hidden. */
    activity?: HomeActivityItem[];
    pendingInvitations?: Array<{
      id: string;
      orgName: string;
      invitedByName: string;
      expiresAt: string | null;
      boards: Array<{ boardId: string; boardName: string; workspaceName: string; role: "editor" | "observer"; assignedItemsOnly: boolean }>;
    }>;
  } = {}) {
    const socket = new SocketStub();
    const get = vi.fn(async (path: string) => {
      if (path.startsWith("/home/today")) {
        if (options.pending) return new Promise<never>(() => undefined);
        if (options.apiFails) throw new Error("offline");
        return options.response ?? payload();
      }
      if (path === "/home/getting-started") {
        return options.gettingStarted ?? CLOSED_CHECKLIST;
      }
      if (path === "/home/activity" && options.activity) {
        return { items: options.activity };
      }
      if (path === "/me/agent-connection-config") {
        return { mcpUrl: "https://mcp.example.test/mcp" };
      }
      if (path.startsWith("/work/priorities/")) {
        // The queue is shell-wide state; Home reads MyPrioritiesService rather than fetching it.
        // Served here only so an accidental fetch would not throw and mask the regression.
        return { targetUserId: "user-1", items: [], totalCount: 0, hiddenCount: 0, canReorder: true, reorderableWorkspaceIds: [] };
      }
      return {};
    });

    const patch = vi.fn(async () => ({}));

    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get, patch } },
        {
          provide: AuthService,
          useValue: {
            user: signal({
              id: "user-1",
              clientId: "client-1",
              displayName: "Me User",
              hasWorkspace: options.hasWorkspace ?? true,
              deploymentMode: options.deploymentMode ?? "hosted",
              role: options.role ?? (options.isOrgAdmin ? "admin" : "member"),
            }),
            isOrgAdmin: signal(options.isOrgAdmin ?? false),
            entitlements: signal(options.entitlements ?? null),
            maxBoards: signal((options.entitlements as { maxBoards?: number | null } | undefined)?.maxBoards ?? null),
          },
        },
        {
          provide: OfflineCacheService,
          useValue: {
            savePriorityQueue: vi.fn(async () => undefined),
            loadPriorityQueue: vi.fn(async () => null),
            saveHomeToday: vi.fn(async () => undefined),
            loadHomeToday: vi.fn(async () => options.cached ?? null),
          },
        },
        provideRouter([]),
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(() => socket.asSocket()),
            joinBoard: vi.fn(() => vi.fn()),
            joinWorkspace: vi.fn(() => vi.fn()),
            online: signal(true),
            displayedOnline: signal(true),
            reconnecting: signal(false),
            accessRefreshing: signal(false),
          },
        },
        {
          provide: WorkspaceService,
          useValue: {
            boardSummaryFor: vi.fn((id: string) => BOARD_SUMMARIES[id] ?? null),
            workspaceIdForBoard: vi.fn((id: string) => (BOARD_SUMMARIES[id] ? "ws-1" : null)),
            boards: signal(options.registeredBoards ?? []),
          },
        },
      ],
    }).compileComponents();

    TestBed.inject(PendingInvitationsService).setFromHome({
      guestGroups: [],
      pendingBoardInvitations: options.pendingInvitations ?? [],
    });
    fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    await settle();
    return { get, patch, socket };
  }

  /**
   * `whenStable()` alone can resolve mid-way through HomeState's load chain (network → signal →
   * cache write), so flush a macrotask too before asserting on the rendered branch.
   */
  async function settle(): Promise<void> {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function host(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function text(): string {
    return host().textContent ?? "";
  }

  it("navigates to the card for a card row and to the parent card for a checklist row", async () => {
    await render({
      response: payload({
        items: [
          item(),
          item({ kind: "checklistItem", id: "item-9", cardId: "parent-card", cardKey: "WORK-9", cardTitle: "Parent card", title: "A step" }),
        ],
      }),
    });
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, "navigate").mockResolvedValue(true);

    const rows = host().querySelectorAll<HTMLButtonElement>(".agenda-row");
    expect(rows[0].querySelector(".agenda-kind i")?.classList).toContain("ti-layout-kanban");
    expect(rows[1].querySelector(".agenda-kind i")?.classList).toContain("ti-list-check");
    rows[0].click();
    expect(navigate).toHaveBeenLastCalledWith(["/b", "board-1", "c", "card-1"], { browserUrl: "/o/0123456789ABCDEF/c/WORK-1" });

    // The checklist row deep-links to its parent card, not to its own id.
    rows[1].click();
    expect(navigate).toHaveBeenLastCalledWith(["/b", "board-1", "c", "parent-card"], { browserUrl: "/o/0123456789ABCDEF/c/WORK-9" });
  });

  it("opens on overdue work, filters by segment, and leaves zero segments disabled", async () => {
    await render();

    const segments = () => [...host().querySelectorAll<HTMLButtonElement>("button.home-filter-segment")];
    const titles = () => [...host().querySelectorAll(".agenda-title")].map((title) => title.textContent?.trim());
    expect(segments().map((segment) => segment.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    expect(titles()).toEqual(["Late thing"]);
    expect(host().querySelector(".home-summary")?.textContent).toContain("1 card is overdue.");
    expect(host().querySelector(".home-summary")?.textContent).toContain("1 is due today. 2 are due this week. 2 cards are blocked.");

    segments()[2].click();
    fixture.detectChanges();
    expect(titles()).toEqual(["Ship the thing", "Later thing"]);
    // Blocked leaves for My Cards: blocked work is often undated, so it is not on this agenda.
    expect(host().querySelector<HTMLAnchorElement>("a.home-filter-segment")?.getAttribute("href")).toBe("/my-cards?filter=blocked");

    fixture.destroy();
    TestBed.resetTestingModule();
    await render({ response: payload({ counts: { ...payload().counts, dueTodayCards: 0, dueWithin7DaysCards: 1 }, items: [item({ id: "card-overdue", cardId: "card-overdue", bucket: "overdue" }), item({ id: "card-later", cardId: "card-later", bucket: "laterThisWeek" })] }) });
    expect(segments()[1].disabled).toBe(true);
  });

  it("completes an overdue card from its row and removes it at once", async () => {
    const { patch } = await render();

    const done = [...host().querySelectorAll<HTMLButtonElement>(".agenda-action")].find((button) => button.textContent?.includes("Done"))!;
    done.click();
    await settle();

    expect(patch).toHaveBeenCalledWith("/cards/card-overdue/completion", { completed: true });
    expect(text()).not.toContain("Late thing");
  });

  it("moves an overdue checklist item's date through the item-addressed route", async () => {
    const { patch } = await render({
      response: payload({
        items: [item({ kind: "checklistItem", id: "item-1", cardId: "card-7", cardTitle: "Parent", title: "Late step", bucket: "overdue", dueDateLocalDate: "2026-07-20" })],
      }),
    });

    expect(host().querySelector(".agenda-due")?.textContent?.trim()).toBe("6d late");
    const move = [...host().querySelectorAll<HTMLButtonElement>(".agenda-action")].find((button) => button.textContent?.includes("Move date"))!;
    move.click();
    fixture.detectChanges();
    host().querySelector<HTMLButtonElement>(".dp-shortcuts button")!.click();
    fixture.detectChanges();
    host().querySelector<HTMLButtonElement>(".dp-apply")!.click();
    await settle();

    expect(patch).toHaveBeenCalledWith("/cards/card-7/checklist-items/item-1", expect.objectContaining({ dueDateSlot: "anyTime" }));
  });

  it("shows the offline banner instead of an error when a cached day is available", async () => {
    await render({
      apiFails: true,
      cached: { key: "client-1:user-1", cachedAt: "2026-07-26T08:00:00.000Z", response: payload() },
    });

    expect(host().querySelector(".error-state")).toBeNull();
    expect(host().querySelector(".offline-banner")).not.toBeNull();
    // The page stays useful — the agenda still renders from the snapshot.
    expect(host().querySelectorAll(".agenda-row").length).toBeGreaterThan(0);
  });

  it("resolves recent boards through WorkspaceService and drops unknown ids", async () => {
    localStorage.setItem(organisationStorageKey(STORAGE_KEYS.RECENT_BOARDS, "client-1"), JSON.stringify(["missing-board", "board-2", "board-1"]));

    await render();

    const chips = [...host().querySelectorAll(".recent-chip")].map((chip) => chip.textContent?.trim());
    expect(chips).toEqual(["Hiring Plan", "Roadmap"]);
    expect(text()).toContain("Recent boards");
    // The agenda leads; with no Up next queue, Your progress follows it, then recent boards.
    const sections = [...host().querySelectorAll("section")].map((section) => section.className);
    expect(sections.indexOf("agenda-section")).toBe(0);
    expect(sections.indexOf("progress-section")).toBeGreaterThan(sections.indexOf("agenda-section"));
    expect(sections.indexOf("recent-section")).toBeGreaterThan(sections.indexOf("progress-section"));
  });

  it("shows organisation admins a trial-status banner with an upgrade action", async () => {
    await render({
      isOrgAdmin: true,
      entitlements: {
        tier: "trial",
        billingStatus: "trialing",
        trialEndsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      },
    });

    expect(text()).toContain("Pro trial");
    expect(text()).toContain("Your Pro trial is active");
    expect(text()).toContain("5 days left");
    const action = host().querySelector<HTMLAnchorElement>(".account-status-action");
    expect(action?.textContent).toContain("Choose Pro");
    expect(action?.getAttribute("href")).toBe("/settings/account-plan");
  });

  it("shows free, paid, and past-due account states with contextual actions", async () => {
    await render({
      isOrgAdmin: true,
      entitlements: { tier: "free", billingStatus: "none", maxBoards: 3 },
    });
    expect(text()).toContain("Your organisation is on Kanera Free");
    expect(text()).toContain("3 boards active");
    expect(text()).toContain("Upgrade to Pro");

    TestBed.resetTestingModule();
    await render({
      isOrgAdmin: true,
      entitlements: { tier: "paid", billingStatus: "active" },
    });
    expect(text()).toContain("Kanera Pro is active");
    expect(text()).toContain("Manage plan");

    TestBed.resetTestingModule();
    await render({
      isOrgAdmin: true,
      entitlements: { tier: "paid", billingStatus: "past_due" },
    });
    expect(text()).toContain("Payment issue");
    expect(text()).toContain("payment needs attention");
    expect(text()).toContain("Review billing");
  });

  it("shows owners the concrete Pro value their team has used", async () => {
    await render({
      isOrgAdmin: true,
      role: "owner",
      response: payload({
        proUsage: {
          capabilityCount: 7,
          memberCount: 6,
          boardCount: 4,
          automationCount: 3,
          apiConnection: true,
          guestCount: 2,
        },
      }),
      entitlements: { tier: "trial", billingStatus: "trialing" },
    });

    expect(text()).toContain("Your team has used 7 Pro capabilities this month");
    expect(text()).toContain("6 users · 4 boards · 3 automations · API connection · 2 guests");
  });

  it("does not turn paid or past-due account status into a usage comparison", async () => {
    const proUsage = {
      capabilityCount: 7,
      memberCount: 6,
      boardCount: 4,
      automationCount: 3,
      apiConnection: true,
      guestCount: 2,
    };

    await render({
      isOrgAdmin: true,
      role: "owner",
      response: payload({ proUsage }),
      entitlements: { tier: "paid", billingStatus: "active" },
    });
    expect(text()).toContain("Kanera Pro is active");
    expect(text()).not.toContain("Your team has used");

    TestBed.resetTestingModule();
    await render({
      isOrgAdmin: true,
      role: "owner",
      response: payload({ proUsage }),
      entitlements: { tier: "paid", billingStatus: "past_due" },
    });
    expect(text()).toContain("Payment issue");
    expect(text()).not.toContain("Your team has used");
  });

  it("shows Free automation executions remaining to organisation owners", async () => {
    await render({
      isOrgAdmin: true,
      role: "owner",
      response: payload({ automationExecutionsRemaining: 72 }),
      entitlements: { tier: "free", billingStatus: "none", maxBoards: 3 },
    });

    expect(text()).toContain("72 automation executions left this month");
  });

  it("does not show Free automation executions remaining to organisation admins", async () => {
    await render({
      isOrgAdmin: true,
      role: "admin",
      response: payload({ automationExecutionsRemaining: 72 }),
      entitlements: { tier: "free", billingStatus: "none", maxBoards: 3 },
    });

    expect(text()).not.toContain("72 automation executions left this month");
  });

  it("shows self-hosted status to admins and hides account status from regular members", async () => {
    await render({
      isOrgAdmin: true,
      deploymentMode: "self_hosted",
      entitlements: { tier: "paid", billingStatus: "none" },
    });
    expect(text()).toContain("Self-hosted");
    expect(text()).toContain("Unlimited access is active");
    expect(text()).toContain("Account settings");

    TestBed.resetTestingModule();
    await render({
      isOrgAdmin: false,
      entitlements: { tier: "trial", billingStatus: "trialing" },
    });
    expect(host().querySelector(".account-status-banner")).toBeNull();
  });

  it("offers workspace creation and an agent connection to admins with nothing yet, but not to members", async () => {
    await render({ hasWorkspace: false, isOrgAdmin: true, response: payload({ boardCount: 0 }) });

    expect(text()).toContain("Create workspace");
    expect(host().querySelector("k-agent-connect-card")).not.toBeNull();
    expect(text()).toContain("https://mcp.example.test/mcp");
    expect(text()).toContain("Copy agent setup prompt");

    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, "navigateByUrl").mockResolvedValue(true);
    host().querySelector<HTMLButtonElement>(".no-boards-actions .action-workspace")!.click();
    // Straight into the workspace flow: the card already made the workspace-or-standalone choice.
    expect(navigate).toHaveBeenCalledWith("/onboarding?mode=workspace");

    TestBed.resetTestingModule();
    await render({ hasWorkspace: false, isOrgAdmin: false, response: payload({ boardCount: 0 }) });
    expect(text()).toContain("Ask an administrator");
    expect(host().querySelector("k-agent-connect-card")).toBeNull();
    expect(text()).not.toContain("Create workspace");
  });

  it("offers the agent connection on the Free plan, where interactive agents are included", async () => {
    await render({
      hasWorkspace: false,
      isOrgAdmin: true,
      entitlements: { tier: "free", billingStatus: "none", serviceAgentsAllowed: false },
      response: payload({ boardCount: 0 }),
    });

    expect(text()).toContain("Copy agent setup prompt");
    expect(host().querySelector("k-agent-connect-card .pro-marker")).toBeNull();
    expect(text()).not.toContain("part of Kanera Pro");
  });

  it("renders the full page for a standalone-only account, which reports no workspace", async () => {
    // Regression guard: `hasWorkspace` excludes standalone and guest boards, so gating the empty
    // state on it hid a real agenda behind a "no workspaces" lock.
    await render({
      hasWorkspace: false,
      isOrgAdmin: true,
      response: payload({ boardCount: 1 }),
      registeredBoards: [{ id: "board-1", name: "Roadmap", icon: null, iconColor: null }],
    });

    expect(text()).not.toContain("Welcome to Kanera");
    expect(host().querySelectorAll(".home-filter-segment")).toHaveLength(4);
    expect(host().querySelector(".agenda-panel")).not.toBeNull();
    expect(host().querySelector(".progress-panel")).not.toBeNull();
    // No visit history in this fixture, so the strip falls back to the registered board list.
    expect(text()).toContain("Recent boards");
    expect([...host().querySelectorAll(".recent-chip")].map((chip) => chip.textContent?.trim())).toEqual(["Roadmap"]);
  });

  it("blocks workspace creation and explains the board limit", async () => {
    await render({
      hasWorkspace: false,
      isOrgAdmin: true,
      entitlements: { maxBoards: 0 },
      response: payload({ boardCount: 0 }),
    });

    host().querySelector<HTMLButtonElement>(".no-boards-actions .action-workspace")!.click();
    fixture.detectChanges();

    expect(text()).toContain("Your plan allows 0 boards. Upgrade to add another workspace.");
  });

  it("keeps the queue visible and read-only offline", async () => {
    await render();
    const priorities = TestBed.inject(MyPrioritiesService);
    priorities.queue.set({
      targetUserId: "user-1",
      items: [{
        id: "p1",
        position: "1000.0000000000",
        rank: 1,
        card: {
          id: "card-1",
          number: 1,
          key: "WORK-1",
          organisationKey: "0123456789ABCDEF",
          boardId: "board-1",
          workspaceId: "workspace-1",
          listId: "list-1",
          title: "Ranked 1",
          position: "1000.0000000000",
          createdAt: new Date("2026-07-01T00:00:00.000Z"),
          updatedAt: new Date("2026-07-01T00:00:00.000Z"),
        },
        context: { boardName: "Launch", boardIcon: null, boardIconColor: null, listName: "Doing", listIcon: null, listColor: null, workspaceName: "Delivery", labels: [] },
      }],
      totalCount: 1,
      hiddenCount: 0,
      canReorder: true,
      reorderableWorkspaceIds: ["workspace-1"],
    });
    fixture.detectChanges();
    expect(host().querySelector(".priorities-section")).not.toBeNull();

    (priorities.online as ReturnType<typeof signal<boolean>>).set(false);
    fixture.detectChanges();
    expect(host().querySelector(".priorities-section")).not.toBeNull();
    expect(host().querySelector(".panel-row.cdk-drag-disabled")).not.toBeNull();
    expect(host().querySelector(".priorities-section .row-tools")).toBeNull();
  });

  it("blocks standalone board creation and explains the board limit", async () => {
    await render({
      hasWorkspace: false,
      isOrgAdmin: true,
      entitlements: { maxBoards: 0 },
      response: payload({ boardCount: 0 }),
    });

    // Guided setup comes first and is never plan-gated; "New standalone board" is the second action.
    host().querySelector<HTMLButtonElement>(".no-boards-actions .action-standalone")!.click();
    fixture.detectChanges();

    expect(text()).toContain("Your plan allows 0 boards. Upgrade to add another board.");
  });

  it("renders pending board invitations even before the user has a board", async () => {
    await render({
      hasWorkspace: false,
      response: payload({ boardCount: 0 }),
      pendingInvitations: [{
        id: "invite-1",
        orgName: "Acme",
        invitedByName: "Alex",
        expiresAt: null,
        boards: [{ boardId: "board-1", boardName: "Delivery", workspaceName: "Product", role: "editor", assignedItemsOnly: false }],
      }],
    });

    expect(text()).toContain("Pending invitations");
    expect(text()).toContain("Acme");
    expect(text()).toContain("Delivery · invited by Alex");
    expect(host().querySelector<HTMLButtonElement>(".invitation-row button")?.textContent).toContain("Accept");
  });
});
