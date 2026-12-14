import { provideZonelessChangeDetection } from "@angular/core";
import type { ComponentFixture } from "@angular/core/testing";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { NotificationsService } from "../../core/notifications/notifications.service";
import { readComposerDraft } from "./card-composer-draft";
import { CardComposerDialogComponent } from "./card-composer.dialog";

const LISTS = [
  { id: "list-1", name: "Doing", icon: null, color: null },
  { id: "list-2", name: "Done", icon: null, color: null },
];

describe("CardComposerDialogComponent", () => {
  let api: {
    createCard: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    patch: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
    request: ReturnType<typeof vi.fn>;
  };
  let fixture: ComponentFixture<CardComposerDialogComponent>;

  let configured: boolean;

  async function create(inputs: Record<string, unknown> = {}, { renderTemplate = false } = {}) {
    if (!configured) {
      if (!renderTemplate) TestBed.overrideComponent(CardComposerDialogComponent, { set: { template: "", imports: [] } });
      await TestBed.compileComponents();
      configured = true;
    }
    fixture = TestBed.createComponent(CardComposerDialogComponent);
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("lists", LISTS);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    configured = false;
    localStorage.clear();
    api = {
      createCard: vi.fn(async () => ({ id: "card-1" })),
      put: vi.fn(async () => ({})),
      patch: vi.fn(async () => ({})),
      post: vi.fn(async () => ({})),
      request: vi.fn(async () => ({ id: "attachment-1", url: "/media/a.png" })),
    };
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => document.body),
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: api },
        { provide: NotificationsService, useValue: { watchCreatedCardLocally: vi.fn() } },
      ],
    });
  });

  it("discards every staged value when Cancel is pressed", async () => {
    const component = await create({
      labels: [{ id: "label-1", name: "Launch blocker", color: "red", position: "1000" }],
    });
    const dismissed = vi.fn();
    component.dismissed.subscribe(dismissed);
    component.setTitle("Abandoned card");
    component.toggleLabel("label-1");
    component.toggleAssignee("user-1");
    component.setCheckboxField({ id: "field-1" } as never, true);

    component.cancel();

    expect(component.draft()).toEqual(expect.objectContaining({
      title: "",
      labelIds: [],
      assigneeIds: [],
      customFields: {},
    }));
    expect(readComposerDraft(component.storageKey())).toBeNull();
    expect(dismissed).toHaveBeenCalledOnce();
  });

  // Attachments are card-scoped server-side, so the composer stages files locally and flushes them
  // once the create returns. jsdom has no DataTransfer, so the drag/clipboard payloads are minimal
  // stand-ins carrying only what the handlers read.
  describe("staged attachments", () => {
    const png = () => new File(["binary"], "shot.png", { type: "image/png" });
    const blocked = () => new File(["x"], "payload.exe", { type: "application/x-msdownload" });

    function transfer(files: File[]) {
      return {
        types: ["Files"],
        items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
        files,
      };
    }

    function pasteOf(files: File[]) {
      return { clipboardData: transfer(files), preventDefault: vi.fn() } as unknown as ClipboardEvent;
    }

    it("stages pasted files and rejects types the server would refuse", async () => {
      const component = await create();

      component.onPaste(pasteOf([png(), blocked()]));

      expect(component.pendingAttachments().map((item) => item.file.name)).toEqual(["shot.png"]);
      expect(component.attachmentError()).toContain("1 file skipped");
    });

    it("uploads staged files to the card the create returned", async () => {
      const component = await create();
      component.setTitle("With a screenshot");
      component.onPaste(pasteOf([png()]));

      await component.submit();

      expect(api.request).toHaveBeenCalledWith("/cards/card-1/attachments", expect.objectContaining({ method: "POST" }));
      const [, init] = api.request.mock.calls[0] as [string, RequestInit];
      expect(((init.body as FormData).get("file") as File).name).toBe("shot.png");
      expect(component.pendingAttachments()).toEqual([]);
    });

    it("shows upload progress and keeps the modal open until the upload finishes", async () => {
      let finishUpload!: (value: unknown) => void;
      api.request.mockImplementation(() => new Promise((resolve) => { finishUpload = resolve; }));
      const component = await create({}, { renderTemplate: true });
      const dismissed = vi.fn();
      component.dismissed.subscribe(dismissed);
      component.setTitle("With a screenshot");
      component.onPaste(pasteOf([png()]));

      const submitting = component.submit();
      await vi.waitFor(() => expect(api.request).toHaveBeenCalledOnce());
      fixture.detectChanges();

      const element = fixture.nativeElement as HTMLElement;
      const submitButton = element.querySelector<HTMLButtonElement>(".cmp-submit")!;
      expect(submitButton.disabled).toBe(true);
      expect(submitButton.textContent).toContain("Uploading 1 of 1…");
      expect(submitButton.querySelector(".kanera-spin")).not.toBeNull();
      expect(element.querySelector(".cmp-dialog")?.getAttribute("aria-busy")).toBe("true");

      element.querySelector<HTMLElement>(".cmp-backdrop")!.click();
      element.querySelector<HTMLElement>(".cmp-backdrop")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      component.cancel();
      component.requestDismiss();
      const dropped = { dataTransfer: transfer([png()]), preventDefault: vi.fn() } as unknown as DragEvent;
      component.onDrop(dropped);
      expect(dropped.preventDefault).toHaveBeenCalledOnce();
      expect(component.pendingAttachments()).toHaveLength(1);
      await component.submit();
      expect(api.createCard).toHaveBeenCalledOnce();
      expect(dismissed).not.toHaveBeenCalled();

      finishUpload({ id: "attachment-1" });
      await submitting;
      expect(dismissed).toHaveBeenCalledOnce();
      expect(component.uploadProgress()).toBeNull();
    });

    it("reports an upload failure and keeps the file staged", async () => {
      api.request.mockRejectedValue(new Error("quota"));
      const component = await create();
      component.setTitle("With a screenshot");
      component.onPaste(pasteOf([png()]));

      await component.submit();

      expect(component.error()).toContain("shot.png");
      // The card exists; the file does not. Keeping it staged is what makes that recoverable.
      expect(component.pendingAttachments()).toHaveLength(1);
    });
  });

  describe("cross-board hosts", () => {
    const BOARD_GROUPS = [{
      id: "ws-1",
      label: "Delivery",
      options: [
        { id: "board-1", label: "Alpha", icon: "layout-kanban", color: null },
        { id: "board-2", label: "Beta", icon: "layout-kanban", color: null },
      ],
    }];

    it("keeps seeded assignees who are members of the newly selected board", async () => {
      const component = await create({
        boardGroups: BOARD_GROUPS,
        seed: { assigneeIds: ["user-1"] },
        members: [{
          userId: "user-1",
          displayName: "Current user",
          avatarUrl: null,
          role: "editor",
          source: "board",
        }],
      });

      fixture.componentRef.setInput("boardId", "board-2");
      fixture.detectChanges();
      await fixture.whenStable();

      expect(component.draft().assigneeIds).toEqual(["user-1"]);
    });

    it("does not restore a teammate draft into the viewer's first My Cards composer", async () => {
      const members = [
        { userId: "viewer", displayName: "Viewer", avatarUrl: null, role: "editor", source: "board" },
        { userId: "teammate", displayName: "Teammate", avatarUrl: null, role: "editor", source: "board" },
      ];
      const teamComposer = await create({
        boardGroups: BOARD_GROUPS,
        draftKey: "global-work:team:teammate",
        seed: { assigneeIds: ["teammate"] },
        members,
      });
      teamComposer.setTitle("Team draft");
      fixture.componentRef.setInput("boardId", "board-2");
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.destroy();

      const myComposer = await create({
        boardGroups: BOARD_GROUPS,
        draftKey: "global-work:my:viewer",
        seed: { assigneeIds: ["viewer"] },
        members,
      });

      expect(myComposer.draft().boardId).toBe("board-1");
      expect(myComposer.draft().assigneeIds).toEqual(["viewer"]);
    });

    // Lists, labels and custom fields are workspace-scoped and members are board-scoped, so a move
    // to another workspace has to drop selections the target cannot honour.
    it("clears workspace-scoped selections when the board moves to another workspace", async () => {
      const component = await create({ boardGroups: BOARD_GROUPS, workspaceId: "ws-1" });
      component.toggleLabel("label-1");
      component.toggleAssignee("user-1");
      component.setCheckboxField({ id: "field-1" } as never, true);

      fixture.componentRef.setInput("boardId", "board-2");
      fixture.componentRef.setInput("workspaceId", "ws-2");
      fixture.componentRef.setInput("lists", []);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(component.draft().labelIds).toEqual([]);
      expect(component.draft().assigneeIds).toEqual([]);
      expect(component.draft().customFields).toEqual({});
      expect(component.draft().boardId).toBe("board-2");
    });

    // Same workspace means the lists, labels and fields still exist; only board membership changed.
    it("keeps workspace-scoped selections when the board stays in the same workspace", async () => {
      const component = await create({ boardGroups: BOARD_GROUPS, workspaceId: "ws-1" });
      component.toggleLabel("label-1");
      component.toggleAssignee("user-1");

      fixture.componentRef.setInput("boardId", "board-2");
      fixture.detectChanges();
      await fixture.whenStable();

      expect(component.draft().labelIds).toEqual(["label-1"]);
      expect(component.draft().assigneeIds).toEqual([]);
    });
  });
});
