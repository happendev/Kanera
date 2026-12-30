import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import type { Board, Workspace } from "@kanera/shared/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../../core/api/api.client";
import type { AuthUser } from "../../core/auth/auth.service";
import { AuthService } from "../../core/auth/auth.service";
import { SocketService } from "../../core/realtime/socket.service";
import { UpgradePromptService } from "../../shared/upgrade-prompt.service";
import { OnboardingPage } from "./onboarding.page";

function authUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "user-1",
    clientId: "client-1",
    email: "me@example.com",
    displayName: "Me User",
    avatarUrl: null,
    orgName: "Kanera",
    logoUrl: null,
    deploymentMode: "self_hosted",
    hasWorkspace: false,
    role: "owner",
    timezone: "UTC",
    ...overrides,
  };
}

function workspace(): Workspace {
  return {
    kind: "standard",
    id: "workspace-1",
    clientId: "client-1",
    name: "My workspace",
    cardKeyPrefix: "MYWORK",
    lastCardNumber: 0,
    icon: "rocket",
    accentColor: null,
    completedCardsActiveDays: 35,
    inactiveCardsDays: 14,
    inProgressAlertDays: 7, timeZone: "UTC",
    boardLinkingEnabled: true,
    notesEnabled: true,
    dependenciesEnabled: true,
    timelineEnabled: true,
    inProgressEnabled: true,
    autoQueueEnabled: false,
    createdAt: new Date("2026-05-28T00:00:00.000Z"),
    updatedAt: new Date("2026-05-28T00:00:00.000Z"),
    archivedAt: null,
  };
}

function starterList(): Board {
  return {
    id: "list-1",
    workspaceId: "workspace-1",
    groupId: null,
    standaloneGroupId: null,
    name: "Engineering",
    description: null,
    icon: "code",
    iconColor: null,
    backgroundGradient: null,
    inProgressEnabled: true,
    inProgressResumedAt: null,
    position: "1000.0000000000",
    archivedAt: null,
    createdAt: new Date("2026-05-28T00:00:00.000Z"),
    updatedAt: new Date("2026-05-28T00:00:00.000Z"),
  };
}

describe("OnboardingPage", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  async function render(overrides: {
    renderTemplate?: boolean;
    user?: AuthUser;
    maxBoards?: ReturnType<typeof signal<number | null>>;
    get?: ReturnType<typeof vi.fn>;
    post?: ReturnType<typeof vi.fn>;
    patch?: ReturnType<typeof vi.fn>;
    navigateByUrl?: ReturnType<typeof vi.fn>;
    isOrgAdmin?: boolean;
  } = {}) {
    const user = signal(overrides.user ?? authUser());
    const maxBoards = overrides.maxBoards ?? signal<number | null>(null);
    const refresh = vi.fn();
    const updateUser = vi.fn((mutator: (current: AuthUser) => AuthUser) => user.set(mutator(user()!)));
    const get = overrides.get ?? vi.fn((path: string) => Promise.resolve(path === "/workspace-templates" ? [] : { groups: [] }));
    const post = overrides.post ?? vi.fn(() => Promise.resolve({ ...workspace(), initialBoard: starterList() }));
    const patch = overrides.patch ?? vi.fn((_path: string, body: { name: string }) => Promise.resolve({ name: body.name }));
    const navigateByUrl = overrides.navigateByUrl ?? vi.fn(() => Promise.resolve(true));
    const upgradePromptOpen = vi.fn(() => Promise.resolve());

    if (!overrides.renderTemplate) TestBed.overrideComponent(OnboardingPage, { set: { template: "", imports: [] } });
    await TestBed.configureTestingModule({
      imports: [OnboardingPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get, post, patch } },
        {
          provide: AuthService,
          useValue: {
            user,
            isOrgAdmin: signal(overrides.isOrgAdmin ?? true),
            customTemplatesAllowed: signal(true),
            maxBoards,
            refresh,
            updateUser,
          },
        },
        { provide: Router, useValue: { navigateByUrl } },
        { provide: SocketService, useValue: { connect: vi.fn() } },
        { provide: UpgradePromptService, useValue: { open: upgradePromptOpen } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(OnboardingPage);
    return { fixture, component: fixture.componentInstance, get, post, patch, navigateByUrl, refresh, user, maxBoards, upgradePromptOpen };
  }

  it("omits custom-field automation actions when that preset field is removed", async () => {
    const { component, post } = await render();
    component.selectTemplate(component.templates.find((template) => template.id === "development-team")!);
    component.removeField(component.fields().findIndex((field) => field.name === "Billing Month"));

    await component.finish();

    const payload = post.mock.calls[0]![1] as {
      automations: { actions: { type: string; fieldName?: string }[] }[];
    };
    const actions = payload.automations.flatMap((automation) => automation.actions);
    expect(actions).not.toContainEqual(expect.objectContaining({ type: "populate_custom_field", fieldName: "Billing Month" }));
    expect(actions).toContainEqual({ type: "set_completion", completed: true });
  });

  it("omits starter content references removed during workspace customization", async () => {
    const { component, post } = await render();
    component.selectTemplate(component.templates.find((template) => template.id === "project-delivery")!);
    const reviewIndex = component.lists().findIndex((list) => list.name === "Review");
    const riskIndex = component.labels().findIndex((label) => label.name === "Risk");
    component.removeList(reviewIndex);
    component.removeLabel(riskIndex);

    await component.finish();

    const payload = post.mock.calls[0]![1] as {
      cards: { title: string; listName: string; labelNames?: string[] }[];
      automations: { trigger: { type: string; listName?: string }; actions: { type: string; labelNames?: string[] }[] }[];
    };
    expect(payload.cards.some((card) => card.listName === "Review")).toBe(false);
    expect(payload.cards.flatMap((card) => card.labelNames ?? [])).not.toContain("Risk");
    expect(payload.automations.some((automation) => automation.trigger.listName === "Review")).toBe(false);
    expect(payload.automations.flatMap((automation) => automation.actions).flatMap((action) => action.labelNames ?? [])).not.toContain("Risk");
  });

  it("does not overwrite a manually edited workspace name when changing templates", async () => {
    const { component } = await render();

    component.setWorkspaceName("Acme Launch Room");
    component.selectTemplate(component.templates.find((template) => template.id === "marketing")!);

    expect(component.name()).toBe("Acme Launch Room");
    expect(component.icon()).toBe("code");
    expect(component.lists()[0]?.name).toBe("Ideas");
  });

  it("does not refresh the session after creating the first workspace", async () => {
    const { component, post, navigateByUrl, refresh, user } = await render();

    await component.finish();

    expect(post).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(user()?.hasWorkspace).toBe(true);
    expect(component.setupKind()).toBe("invite");
    await component.skipInvite();
    expect(navigateByUrl).toHaveBeenCalledWith("/b/list-1", { replaceUrl: true });
  });

  describe("closing invite step", () => {
    const standaloneBoard = () => ({ ...workspace(), kind: "board" as const, initialBoard: { ...starterList(), id: "board-9" } });

    async function createStandaloneBoard(overrides: Parameters<typeof render>[0] = {}) {
      const harness = await render({ post: vi.fn(() => Promise.resolve(standaloneBoard())), ...overrides });
      harness.component.chooseSetupKind("board");
      harness.component.boardName.set("Launch");
      await harness.component.finishStandaloneBoard();
      harness.fixture.detectChanges();
      await harness.fixture.whenStable();
      return harness;
    }

    it("creates a member invite that grants the new standalone board as editor", async () => {
      const { component, fixture, post } = await createStandaloneBoard({ renderTemplate: true });
      post.mockImplementation(() => Promise.resolve({ token: "tok-1" }));
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

      await component.createInviteLink();
      fixture.detectChanges();

      expect(post).toHaveBeenLastCalledWith("/clients/me/invites", {
        orgRole: "member",
        expiresInDays: 7,
        workspaces: [],
        boards: [{ boardId: "board-9", role: "editor" }],
      });
      expect(component.inviteUrl()).toBe(`${location.origin}/signup?invite=tok-1`);
      expect(writeText).toHaveBeenCalledWith(`${location.origin}/signup?invite=tok-1`);
      expect(component.inviteCopied()).toBe(true);
      expect((fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(".ob-invite-url")?.value).toContain("invite=tok-1");
    });

    it("grants a new workspace and its board, so invitees can open the board", async () => {
      const { component, post } = await render();
      await component.finish();
      post.mockImplementation(() => Promise.resolve({ token: "tok-2" }));

      await component.createInviteLink();

      expect(post).toHaveBeenLastCalledWith("/clients/me/invites", expect.objectContaining({
        workspaces: [{ workspaceId: "workspace-1", role: "member" }],
        boards: [{ boardId: "list-1", role: "editor" }],
      }));
    });

    it("opens the upgrade prompt when the plan has no room for another member", async () => {
      const { component, post, upgradePromptOpen } = await createStandaloneBoard();
      post.mockImplementation(() => Promise.reject(new ApiError(403, { code: "PLAN_LIMIT", limit: "members", current: 3, max: 3 })));

      await component.createInviteLink();

      expect(upgradePromptOpen).toHaveBeenCalledWith({ reason: "member", source: "onboarding" });
      expect(component.inviteError()).toBeNull();
      expect(component.inviteUrl()).toBeNull();
    });

    it("skips the step for people who cannot invite or rename the organisation", async () => {
      const { component, navigateByUrl } = await render({ isOrgAdmin: false });

      await (component as unknown as { showInviteStep(created: { boardId: string; workspaceId: null }): Promise<void> })
        .showInviteStep({ boardId: "board-9", workspaceId: null });

      expect(component.setupKind()).not.toBe("invite");
      expect(navigateByUrl).toHaveBeenCalledWith("/b/board-9", { replaceUrl: true });
    });
  });

  it("blocks first-run standalone creation when the organisation board cap is full", async () => {
    const maxBoards = signal<number | null>(1);
    const get = vi.fn(() => Promise.resolve({ groups: [{ boards: [{ id: "board-1" }] }] }));
    const { component, fixture, post } = await render({ maxBoards, get });
    component.chooseSetupKind("board");
    component.boardName.set("Blocked board");
    fixture.detectChanges();
    await fixture.whenStable();

    await component.finishStandaloneBoard();

    expect(component.canCreateStandaloneBoard()).toBe(false);
    expect(component.error()).toContain("Your plan allows 1 board");
    expect(post).not.toHaveBeenCalled();
  });
});
