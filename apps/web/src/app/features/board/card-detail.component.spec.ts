import { createComponentFixture, type HtmlComponentFixture } from "../../../test/component-fixture";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { TooltipDirective } from "../../shared/tooltip.directive";
import type { WireBoardMemberUser, WireCardChecklist, WireCardChecklistItem, WireCardDetail, WireCardLabel } from "@kanera/shared/events";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../core/api/api.client";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { KeyboardShortcutsService } from "../../core/keyboard/keyboard-shortcuts.service";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { ConfirmService } from "../../shared/confirm.service";
import { ToastService } from "../../shared/toast.service";
import { BoardState } from "./board-state";
import { CardDetailComponent } from "./card-detail.component";
import { DescriptionEditorComponent } from "./description-editor.component";
import { useCardTestBed, createCard, createCardDetail, deferred } from "../../../test/card-test-fixtures";

function createChecklistFixture(overrides: Partial<WireCardChecklist> = {}): WireCardChecklist {
  return {
    id: "checklist-1",
    cardId: "card-1",
    parentItemId: null,
    title: "Launch prep",
    position: "1000.0000000000",
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    items: [],
    ...overrides,
  };
}

function createChecklistItemFixture(overrides: Partial<WireCardChecklistItem> = {}): WireCardChecklistItem {
  return {
    id: "item-1",
    checklistId: "checklist-1",
    text: "Confirm launch copy",
    description: null,
    position: "1000.0000000000",
    assigneeId: null,
    dueDateLocalDate: null,
    dueDateSlot: null,
    dueDateTimezone: null,
    completedAt: null,
    completedById: null,
    createdAt: new Date("2026-05-21T00:00:00.000Z"),
    updatedAt: new Date("2026-05-21T00:00:00.000Z"),
    ...overrides,
  };
}

// Let the /cards/:id/detail fetch settle so the gated detail body renders, mirroring production where
// that body only appears after the async load. Flushing microtasks (rather than vi.waitFor) keeps this
// usable under fake timers, since the fetch resolves on the microtask queue, not a timer.
async function settleDetail(fixture: HtmlComponentFixture<CardDetailComponent>) {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  fixture.detectChanges();
}

describe("CardDetailComponent realtime regressions", () => {
  const mocks = useCardTestBed();

  async function useEmptyTemplate() {
    TestBed.overrideComponent(CardDetailComponent, { set: { template: "", imports: [] } });
    await TestBed.compileComponents();
  }

  it("invalidates an open card mirror badge on relationship realtime events", async () => {
    const { api, socket } = mocks();
    let status = { asSource: [] as Array<Record<string, string>>, asTarget: [] as Array<Record<string, string>> };
    api.get.mockImplementation((path: string) => path.endsWith("/detail")
      ? Promise.resolve(createCardDetail())
      : path.endsWith("/mirrors")
        ? Promise.resolve(status)
        : Promise.resolve({ items: [], nextCursor: null }));
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    await settleDetail(fixture);

    status = { asSource: [], asTarget: [{ mirrorId: "m1", cardId: "source", boardId: "board-2", boardName: "Source", workspaceName: "Delivery", organisationName: "Kanera" }] };
    socket.trigger("cardMirror:linked", { mirrorId: "m1", sourceCardId: "source", sourceBoardId: "board-2", targetCardId: "card-1", targetBoardId: "board-1" });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(host.textContent).toContain("Mirrored from Source");
    });
  });

  it("clears stale mirror status immediately when switching cards offline", async () => {
    const { api, socketService } = mocks();
    api.get.mockImplementation((path: string) => path.endsWith("/detail")
      ? Promise.resolve(createCardDetail())
      : path.endsWith("/mirrors")
        ? Promise.resolve({ asTarget: [], asSource: [{ mirrorId: "m1", cardId: "copy", boardId: "board-2", boardName: "Target", workspaceName: "Delivery", organisationName: "Kanera" }] })
        : Promise.resolve({ items: [], nextCursor: null }));
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    await settleDetail(fixture);
    expect(fixture.componentInstance.mirrorStatus()?.asSource).toHaveLength(1);

    socketService.displayedOnline.set(false);
    fixture.componentRef.setInput("card", createCard({ id: "card-2" }));
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.mirrorStatus()).toBeNull());
    expect(host.textContent).not.toContain("Mirrored to Target");
  });

  it("uses restored board detail when opening a card offline", async () => {
    const { offlineCache, socketService } = mocks();
    await useEmptyTemplate();
    const restoredDetail = {
      card: createCard({ description: "Cached board detail" }),
      customFieldValues: [],
      labelIds: [],
      assigneeIds: [],
      attachments: [],
      checklists: [],
      appliedChecklistTemplateIds: [], linkedNotes: [], relations: [], hiddenBlockerCount: 0,
    };
    const boardState = TestBed.inject(BoardState) as unknown as { detailForCard: ReturnType<typeof vi.fn> };
    boardState.detailForCard.mockReturnValue(restoredDetail);
    socketService.displayedOnline.set(false);

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: null }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(fixture.componentInstance.draftDescription()).toBe("Cached board detail");
    });
    expect(offlineCache.loadCardDetail).not.toHaveBeenCalled();
  });

  it("cleans up the active card view on destroy", async () => {
    const { notifications } = mocks();
    await useEmptyTemplate();
    const cleanup = vi.fn();
    notifications.beginViewingCard.mockReturnValue(cleanup);
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ id: "card-opened" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(notifications.beginViewingCard).toHaveBeenCalled());
    fixture.destroy();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("moves the active card view when the open card changes", async () => {
    const { notifications } = mocks();
    await useEmptyTemplate();
    const firstCleanup = vi.fn();
    const secondCleanup = vi.fn();
    notifications.beginViewingCard
      .mockReturnValueOnce(firstCleanup)
      .mockReturnValueOnce(secondCleanup);
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ id: "card-opened" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(notifications.beginViewingCard).toHaveBeenCalledWith("card-opened", "board-1"));

    fixture.componentRef.setInput("card", createCard({ id: "card-next" }));
    fixture.detectChanges();

    await vi.waitFor(() => expect(notifications.beginViewingCard).toHaveBeenCalledWith("card-next", "board-1"));
    expect(firstCleanup).toHaveBeenCalledTimes(1);
    expect(secondCleanup).not.toHaveBeenCalled();
  });

  it("defers oversized card attachments to the server's per-file limit (host-pays)", async () => {
    const { api } = mocks();
    await useEmptyTemplate();
    // Per-file size is no longer pre-blocked client-side: the limit belongs to the board OWNER's org
    // (a free guest may upload large files to a paid host board), so the client sends the file and the
    // server's FILE_TOO_LARGE response — carrying the owner's maxFileBytes — drives the error.
    api.upload.mockRejectedValueOnce(
      new ApiError(400, { code: "FILE_TOO_LARGE", maxFileBytes: 250 * 1024 * 1024 }),
    );
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    const file = new File(["x"], "large.mp4", { type: "video/mp4" });
    Object.defineProperty(file, "size", { value: 250 * 1024 * 1024 + 1 });
    await fixture.componentInstance.attachmentsService.onAttachmentSelected({
      target: { files: [file], value: "C:\\fakepath\\large.mp4" },
    } as unknown as Event);

    expect(api.upload).toHaveBeenCalled();
    // The failed upload becomes a retryable queue item carrying the server-driven size message.
    await vi.waitFor(() => expect(fixture.componentInstance.attachmentsService.uploads.items()[0]?.error).toBe("File is too large (max 250 MB)"));
  });

  it("shows the planned start beside the due date with its working-day length", async () => {
    const { api } = mocks();
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ startDateLocalDate: "2026-05-11", dueDateLocalDate: "2026-05-15", dueDateSlot: "anyTime", dueDateTimezone: "UTC" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector(".start-picker-wrap .due-badge")?.textContent).toContain("Start");
    expect(element.querySelector(".due-arrow")).not.toBeNull();
    // Mon 11 May to Fri 15 May 2026: five working days, as the Timeline measures the bar.
    expect(element.querySelector(".due-duration-hint")?.textContent?.trim()).toBe("5 working days");

    api.patch.mockResolvedValueOnce(createCard({ startDateLocalDate: null, dueDateLocalDate: "2026-05-15" }));
    await fixture.componentInstance.metadataService.setStartDate("");
    expect(api.patch).toHaveBeenCalledWith("/cards/card-1", { startDateLocalDate: null });
  });

  it("does not submit stale removed assignee ids when assigning from card detail", async () => {
    const { api } = mocks();
    await useEmptyTemplate();
    const state = TestBed.inject(BoardState);
    state.viewerRole.set("editor");
    const fixture = createComponentFixture(CardDetailComponent);
    const members: WireBoardMemberUser[] = [
      { userId: "user-1", displayName: "Owner", avatarUrl: null, role: "editor", source: "workspace" },
      { userId: "user-2", displayName: "Ada Lovelace", avatarUrl: null, role: "editor", source: "workspace" },
    ];

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", members);
    fixture.componentRef.setInput("assigneeIds", ["removed-user", "user-1"]);
    fixture.detectChanges();

    await fixture.componentInstance.metadataService.toggleAssignee("user-2");

    expect(api.put).toHaveBeenCalledWith("/cards/card-1/assignees", { userIds: ["user-1", "user-2"] });
  });

  it("reports failed card actions instead of rejecting, and keeps the drawer on a card that did not move", async () => {
    const { api } = mocks();
    await useEmptyTemplate();
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("assigneeIds", []);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const closed = vi.fn();
    component.close.subscribe(closed);
    const toasts = TestBed.inject(ToastService);
    const errors = () => toasts.messages().filter((toast) => toast.variant === "error").map((toast) => toast.message);
    api.patch.mockRejectedValue(new ApiError(500, null));
    api.post.mockImplementation((path: string) => path === "/cards/completion-warning"
      ? Promise.resolve({ blockedCardCount: 0 })
      : Promise.reject(new ApiError(403, { message: "That board is read-only." })));

    await expect(component.metadataService.toggleCompletion()).resolves.toBeUndefined();
    expect(component.metadataService.completionTickedCardId()).toBeNull();
    expect(component.metadataService.savingCompletion()).toBe(false);

    await expect(component.metadataService.duplicateCard()).resolves.toBeUndefined();
    expect(component.metadataService.duplicating()).toBe(false);
    await expect(component.metadataService.copyToBoard({ boardId: "board-2", listId: "list-2" })).resolves.toBeUndefined();
    await expect(component.metadataService.moveToBoard({ boardId: "board-2", listId: "list-2" })).resolves.toBeUndefined();

    expect(closed).not.toHaveBeenCalled();
    expect(errors()).toEqual([
      "Couldn't mark the card complete. Try again.",
      "That board is read-only.",
      "That board is read-only.",
      "That board is read-only.",
    ]);
  });

  it("registers next/previous list keys that move through the picker's path and stand down without edit access", async () => {
    const { canEditLive } = mocks();
    await useEmptyTemplate();
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const move = vi.spyOn(fixture.componentInstance.metadataService, "moveToAdjacentList").mockImplementation(() => undefined);
    const binding = (keys: string) => TestBed.inject(KeyboardShortcutsService).bindings().find((entry) => entry.keys === keys)!;

    binding(">").run();
    binding("<").run();
    expect(move.mock.calls).toEqual([[1], [-1]]);
    expect(binding(">").when?.()).toBe(true);
    canEditLive.set(false);
    expect(binding(">").when?.()).toBe(false);
    expect(binding("<").when?.()).toBe(false);
  });

  it("lets only workspace admins create a label from the picker, then applies it to the card", async () => {
    const { api, viewerIsWorkspaceAdmin } = mocks();
    await useEmptyTemplate();
    const created = { id: "label-new", workspaceId: "workspace-1", name: "Urgent", color: null, position: "9" } as WireCardLabel;
    api.post.mockResolvedValue(created);
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", ["label-1"]);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const component = fixture.componentInstance;

    expect(component.metadataService.canCreateLabels()).toBe(false);
    await component.metadataService.createLabel("Urgent");
    expect(api.post).not.toHaveBeenCalled();

    viewerIsWorkspaceAdmin.set(true);
    expect(component.metadataService.canCreateLabels()).toBe(true);
    await component.metadataService.createLabel("Urgent");

    expect(api.post).toHaveBeenCalledWith("/workspaces/workspace-1/card-labels", { name: "Urgent" });
    // Known to BoardState before the assignment echo, so that echo does not force a board resync.
    expect(TestBed.inject(BoardState).cardLabels()).toEqual([created]);
    expect(api.put).toHaveBeenCalledWith("/cards/card-1/labels", { labelIds: ["label-1", "label-new"] });
  });

  it("auto-opens a recovered card description draft and clears it after save", async () => {
    const { api } = mocks();
    const key = "card-description:user-1:card-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "card-description",
        entityId: "card-1",
        cardId: "card-1",
        markdown: "Recovered description",
        baseMarkdown: "Saved description",
        updatedAt: new Date().toISOString(),
      },
    }));
    api.patch.mockResolvedValueOnce(createCard({ description: "Recovered description" }));

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    expect(fixture.componentInstance.editingDescription()).toBe(true);
    expect(fixture.componentInstance.editorInitialValue()).toBe("Recovered description");
    expect(fixture.nativeElement.textContent).toContain("Unsaved draft.");

    await fixture.componentInstance.onSaveDescription({ markdown: "Recovered description", attachmentIds: [] });

    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toBe("{}");
  });

  it("saves a card description as a local draft when save is pressed offline", async () => {
    const { api, canEditLive } = mocks();
    // Detail is unloaded on open (default), so the card summary's description is the draft baseline.
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    canEditLive.set(false);
    await fixture.componentInstance.onSaveDescription({ markdown: "Offline description", attachmentIds: [] });

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(api.patch).not.toHaveBeenCalled();
    expect(fixture.componentInstance.editingDescription()).toBe(false);
    expect(fixture.componentInstance.recoveredDescriptionDraft()).toBe(true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("Offline description");
    expect(root.querySelector("k-draft-banner")).not.toBeNull();
    expect(root.textContent).toContain("Saved as draft. Reconnect to publish.");
    expect(store["card-description:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline description",
      baseMarkdown: "Saved description",
    }));

    canEditLive.set(true);
    fixture.detectChanges();
    root.querySelector<HTMLElement>(".description-viewer-wrap")?.click();
    expect(fixture.componentInstance.editingDescription()).toBe(true);
    expect(fixture.componentInstance.editorInitialValue()).toBe("Offline description");
  });

  it("preserves and closes an open card description editor when the card goes offline", async () => {
    const { canEditLive } = mocks();
    // Detail is unloaded on open (default), so the card summary's description is the draft baseline.
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.componentInstance.onDescriptionDraftChange("Offline description");
    canEditLive.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.editingDescription()).toBe(false));

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(fixture.componentInstance.recoveredDescriptionDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline description");
    expect(store["card-description:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline description",
      baseMarkdown: "Saved description",
    }));
  });

  // Closing the drawer asks, and Angular then runs the route's canDeactivate guard for the URL
  // change that close causes — the card id is a path segment, so the guard fires even though the
  // board component is reused. One click must not produce two identical prompts.
  it("prompts once when closing with a dirty description, leaving nothing for the route guard to ask", () => {
    const unsavedWork = TestBed.inject(UnsavedWorkService);
    const fixture = createComponentFixture(CardDetailComponent);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.detectChanges();
    const editor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    editor.setMarkdown("Live draft");
    fixture.detectChanges();
    expect(unsavedWork.hasUnsavedWork()).toBe(true);

    fixture.componentInstance.requestClose();
    fixture.detectChanges();

    expect(confirm).toHaveBeenCalledOnce();
    // Stands in for unsavedWorkCanDeactivateGuard running on the resulting navigation.
    expect(unsavedWork.confirmNavigation()).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("keeps a live card description draft if the editor remounts", async () => {
    const { viewerRole } = mocks();
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: "Saved description" }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.detectChanges();
    const firstEditor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    firstEditor.setMarkdown("Live draft");

    viewerRole.set("observer");
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector("k-description-editor")).toBeNull();

    viewerRole.set("editor");
    fixture.detectChanges();
    const remountedEditor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    expect(fixture.componentInstance.editorInitialValue()).toBe("Live draft");
    expect(remountedEditor.markdown()).toBe("Live draft");
  });

  it("hydrates a clean open description editor when detail arrives late", async () => {
    const { api } = mocks();
    const detail = deferred<WireCardDetail>();
    api.get.mockImplementation((path: string) =>
      path.endsWith("/github-pulls") ? Promise.resolve({ pulls: [] }) : path.endsWith("/detail")
        ? detail.promise
        : path.endsWith("/mirrors")
          ? Promise.resolve({ asSource: [], asTarget: [] })
          : Promise.resolve({ items: [], nextCursor: null }),
    );

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard({ description: null }));
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startEditDescription();
    fixture.detectChanges();
    const editor = fixture.debugElement.query((de) => de.componentInstance instanceof DescriptionEditorComponent)
      .componentInstance as DescriptionEditorComponent;
    expect(editor.markdown()).toBe("");

    detail.resolve(createCardDetail({ card: createCard({ description: "Loaded description" }) }));
    await settleDetail(fixture);

    expect(fixture.componentInstance.draftDescription()).toBe("Loaded description");
    expect(fixture.componentInstance.editorInitialValue()).toBe("Loaded description");
    expect(editor.markdown()).toBe("Loaded description");
    expect(editor.isDirty()).toBe(false);
  });

  it("does not let a stale /detail response revert a realtime mutation that landed mid-fetch", async () => {
    const { api, boardStateDetail } = mocks();
    await useEmptyTemplate();
    const refreshDetail = deferred<WireCardDetail>();
    // Hold the reconnect response after the initial open has settled.
    let deferRefresh = false;
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path.endsWith("/detail")) return deferRefresh ? refreshDetail.promise : Promise.resolve(createCardDetail());
      if (path === "/workspaces/workspace-1") return Promise.resolve({ checklistTemplates: [] });
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await settleDetail(fixture);
    expect(boardStateDetail()).not.toBeNull();

    // Trigger a background refresh (as a reconnect would), which re-fetches /detail.
    deferRefresh = true;
    const coordinator = TestBed.inject(BoardState).beginCardDetailRead as ReturnType<typeof vi.fn>;
    coordinator.mockReturnValueOnce({ cancel: vi.fn(), apply: () => boardStateDetail()! });
    fixture.componentInstance.retryDetail();

    // A realtime label/assignee/etc. event lands while that refresh is in flight: BoardState records
    // the mutation (bumping the revision) and now holds the newer detail.
    const newer = createCardDetail({ card: createCard({ description: "Newer realtime body" }) });
    boardStateDetail.set(newer);
    (TestBed.inject(BoardState) as unknown as { noteCardDetailRealtimeMutation: (id: string) => void })
      .noteCardDetailRealtimeMutation("card-1");

    // The stale response (built before the realtime event) resolves — it must not be mirrored back.
    refreshDetail.resolve(createCardDetail({ card: createCard({ description: "Stale response body" }) }));
    for (let i = 0; i < 5; i++) await Promise.resolve();

    expect(boardStateDetail()).toBe(newer);
    expect(boardStateDetail()?.card.description).toBe("Newer realtime body");
  });

  it("still confirms before deleting a checklist containing items", async () => {
    const { api } = mocks();
    await useEmptyTemplate();
    const fixture = createComponentFixture(CardDetailComponent);
    const checklist = createChecklistFixture({ items: [createChecklistItemFixture()] });
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), "open").mockResolvedValue(false);
    fixture.componentRef.setInput("card", createCard());

    await fixture.componentInstance.checklistsService.deleteChecklist(checklist);

    expect(confirm).toHaveBeenCalledWith({
      title: `Delete "${checklist.title}"?`,
      message: "Checklist items will be removed from this card.",
      danger: true,
    });
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("confirms before deleting an item that contains detail content", async () => {
    const { api } = mocks();
    const item = createChecklistItemFixture({ description: "Do not lose this context" });
    const checklist = createChecklistFixture({ items: [item] });
    const nested = createChecklistFixture({ id: "nested-1", parentItemId: item.id });
    const fixture = createComponentFixture(CardDetailComponent);
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), "open")
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist, nested]);
    fixture.detectChanges();
    await settleDetail(fixture);
    fixture.componentRef.setInput("checklists", [checklist, nested]);
    fixture.componentInstance.itemDrawerService.openChecklistItemDetail(item);
    fixture.detectChanges();

    const deleteButton = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(".checklist-item-panel-delete");
    deleteButton?.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(api.delete).not.toHaveBeenCalled();
    expect(fixture.componentInstance.itemDrawerService.openChecklistItemId()).toBe(item.id);

    deleteButton?.click();
    await vi.waitFor(() => expect(api.delete).toHaveBeenCalledWith(
      "/cards/card-1/checklists/checklist-1/items/item-1",
    ));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.itemDrawerService.openChecklistItemId()).toBeNull();
  });

  it("closes the checklist item drawer on browser back without letting its own back close a reopen", async () => {
    mocks();
    const item = createChecklistItemFixture();
    const checklist = createChecklistFixture({ items: [item] });
    const fixture = createComponentFixture(CardDetailComponent);
    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.detectChanges();
    await settleDetail(fixture);
    const drawer = fixture.componentInstance.itemDrawerService;
    const popState = () => new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));

    // A back gesture pops the drawer's own history entry and closes only the drawer.
    drawer.openChecklistItemDetail(item);
    let popped = popState();
    history.back();
    await popped;
    expect(drawer.openChecklistItemId()).toBeNull();

    // Closing from the drawer steps back asynchronously; reopening before that popstate lands
    // must not be undone by it.
    drawer.openChecklistItemDetail(item);
    popped = popState();
    drawer.closeChecklistItemDetail();
    drawer.openChecklistItemDetail(item);
    await popped;
    expect(drawer.openChecklistItemId()).toBe(item.id);
  });

  it("persists checklist item description drafts and guards every drawer close path", async () => {
    const { api } = mocks();
    const item = createChecklistItemFixture({ description: "Published description" });
    const checklist = createChecklistFixture({ items: [item] });
    const fixture = createComponentFixture(CardDetailComponent);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.detectChanges();
    await settleDetail(fixture);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.componentInstance.itemDrawerService.openChecklistItemDetail(item);
    fixture.detectChanges();
    fixture.componentInstance.itemDrawerService.startEditChecklistItemDescription();
    fixture.detectChanges();
    // The editor sits in an @defer block, so it mounts once its chunk resolves.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.componentInstance.checklistItemDescriptionEditor()).toBeDefined();
    });

    fixture.componentInstance.checklistItemDescriptionEditor()?.setMarkdown("Local item draft");
    fixture.detectChanges();

    const drafts = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(drafts["checklist-item-description:user-1:item-1"]).toEqual(expect.objectContaining({
      markdown: "Local item draft",
      baseMarkdown: "Published description",
    }));
    expect(TestBed.inject(UnsavedWorkService).hasUnsavedWork()).toBe(true);

    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(".checklist-item-panel-scrim")?.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.itemDrawerService.openChecklistItemId()).toBe(item.id);

    fixture.componentInstance.onDocumentKeydown(new KeyboardEvent("keydown", { key: "Escape" }));
    fixture.detectChanges();
    expect(fixture.componentInstance.itemDrawerService.openChecklistItemId()).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.patch).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toContain("Local item draft");
  });

  it("recovers and publishes a checklist item description draft", async () => {
    const { api } = mocks();
    const item = createChecklistItemFixture({ description: "Published description" });
    const checklist = createChecklistFixture({ items: [item] });
    const key = "checklist-item-description:user-1:item-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "checklist-item-description",
        entityId: item.id,
        cardId: "card-1",
        markdown: "Recovered item draft",
        baseMarkdown: "Published description",
        updatedAt: new Date().toISOString(),
      },
    }));
    const updated = { ...item, description: "Recovered item draft" };
    api.patch.mockResolvedValueOnce(updated);
    const fixture = createComponentFixture(CardDetailComponent);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.detectChanges();
    await settleDetail(fixture);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.componentInstance.itemDrawerService.openChecklistItemDetail(item);
    fixture.detectChanges();

    expect(fixture.componentInstance.itemDrawerService.editingChecklistItemDescription()).toBe(true);
    expect(fixture.componentInstance.itemDrawerService.checklistItemDescriptionInitialValue()).toBe("Recovered item draft");
    expect((fixture.nativeElement as HTMLElement).textContent).toContain("Unsaved draft.");

    await fixture.componentInstance.itemDrawerService.saveChecklistItemDescription({ markdown: "Recovered item draft", attachmentIds: [] });

    expect(api.patch).toHaveBeenCalledWith("/cards/card-1/checklists/checklist-1/items/item-1", {
      description: "Recovered item draft",
    });
    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toBe("{}");
    expect(fixture.componentInstance.itemDrawerService.recoveredChecklistItemDescriptionDraft()).toBe(false);
  });

  it("bulk assigns every checklist item, including completed items hidden by the filter", async () => {
    const { api } = mocks();
    await useEmptyTemplate();
    const itemA = createChecklistItemFixture({ id: "item-1", assigneeId: null });
    const itemB = createChecklistItemFixture({ id: "item-2", assigneeId: "user-2", completedAt: new Date("2026-05-21T01:00:00.000Z") });
    const checklist = createChecklistFixture({ items: [itemA, itemB] });
    const fixture = createComponentFixture(CardDetailComponent);
    const boardState = TestBed.inject(BoardState) as unknown as { updateChecklistItem: ReturnType<typeof vi.fn> };
    api.patch.mockResolvedValue({});

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("members", []);
    fixture.componentRef.setInput("checklists", [checklist]);
    fixture.detectChanges();
    fixture.componentInstance.checklistsService.hideCompletedChecklistItems.set(true);
    api.patch.mockResolvedValue({
      items: [
        { ...itemA, assigneeId: "user-3" },
        { ...itemB, assigneeId: "user-3" },
      ],
    });

    await fixture.componentInstance.checklistsService.bulkSetChecklistItemAssignee(checklist, "user-3");

    expect(api.patch).toHaveBeenCalledWith("/cards/card-1/checklists/checklist-1/items/bulk", { assigneeId: "user-3" });
    expect(boardState.updateChecklistItem).toHaveBeenCalledWith("card-1", "checklist-1", expect.objectContaining({ id: "item-1", assigneeId: "user-3" }));
    expect(boardState.updateChecklistItem).toHaveBeenCalledWith("card-1", "checklist-1", expect.objectContaining({ id: "item-2", assigneeId: "user-3" }));
  });

  it("renders only one tooltip for each assignee", () => {
    const assignee = {
      userId: "user-2",
      displayName: "Ada Lovelace",
      avatarUrl: null,
      role: "editor" as const,
      source: "workspace" as const,
    };
    const fixture = createComponentFixture(CardDetailComponent);

    fixture.componentRef.setInput("card", createCard());
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("customFields", []);
    fixture.componentRef.setInput("customFieldValues", []);
    fixture.componentRef.setInput("cardLabels", []);
    fixture.componentRef.setInput("cardLabelIds", []);
    fixture.componentRef.setInput("assigneeIds", [assignee.userId]);
    fixture.componentRef.setInput("members", [assignee]);
    fixture.componentRef.setInput("checklists", []);
    fixture.detectChanges();

    const wrapper = fixture.nativeElement.querySelector(".member-avatar") as HTMLElement;
    expect(wrapper.tagName).toBe("SPAN");
    const member = fixture.debugElement.query(By.css(".member-avatar"));
    const tooltips = [member, ...member.queryAll(By.directive(TooltipDirective))]
      .filter((element) => element.providerTokens.includes(TooltipDirective))
      .map((element) => element.injector.get(TooltipDirective).kTooltip())
      .filter(Boolean);
    expect(tooltips).toEqual(["Ada Lovelace"]);
  });
});
