import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, Router } from "@angular/router";
import type { WireNote } from "@kanera/shared/events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../core/api/api.client";
import { AuthService } from "../../core/auth/auth.service";
import { notesSelectionKey, notesTabKey } from "../../core/browser/browser-contracts";
import { UnsavedWorkService } from "../../core/browser/unsaved-work.service";
import { ConfirmService } from "../../shared/confirm.service";
import { NotesState } from "./notes.service";
import { NotesViewComponent } from "./notes-view.component";

describe("NotesViewComponent", () => {
  beforeEach(() => localStorage.clear());

  async function create(initialNotes: WireNote[] = []) {
    const router = { navigate: vi.fn(() => Promise.resolve(true)) };
    const state = {
      online: signal(true),
      notes: signal(initialNotes),
      selectedId: signal<string | null>(null),
      init: vi.fn((_ctx: { workspaceId: string; boardId: string | null }) => Promise.resolve()),
      dispose: vi.fn(),
    };
    await TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ApiClient, useValue: { get: vi.fn() } },
        { provide: AuthService, useValue: { user: signal(null) } },
        { provide: ConfirmService, useValue: {} },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: {} },
        { provide: UnsavedWorkService, useValue: { confirmNavigation: vi.fn(() => true) } },
      ],
    })
      .overrideComponent(NotesViewComponent, {
        set: {
          template: "",
          providers: [{
            provide: NotesState,
            useValue: state,
          }],
        },
      })
      .compileComponents();

    return { fixture: TestBed.createComponent(NotesViewComponent), router, state };
  }

  it("reloads notes and restores selection when the board section changes", async () => {
    const boardOneNotes = [createNote({ id: "board-1-note", boardId: "board-1" })];
    const boardTwoNotes = [
      createNote({ id: "board-2-personal", boardId: "board-2" }),
      createNote({ id: "board-2-team", boardId: "board-2", scope: "team" }),
    ];
    localStorage.setItem(notesTabKey("board-2", "workspace-1"), "team");
    localStorage.setItem(
      notesSelectionKey("board-2", "workspace-1", "team"),
      "board-2-team",
    );
    const { fixture, state } = await create(boardOneNotes);
    state.init.mockImplementation(async ({ boardId }) => {
      state.notes.set(boardId === "board-2" ? boardTwoNotes : boardOneNotes);
    });
    fixture.componentRef.setInput("workspaceId", "workspace-1");
    fixture.componentRef.setInput("boardId", "board-1");
    fixture.componentRef.setInput("mentionMembers", []);
    fixture.detectChanges();
    await fixture.whenStable();

    fixture.componentRef.setInput("boardId", "board-2");
    fixture.detectChanges();
    await fixture.whenStable();

    expect(state.init).toHaveBeenLastCalledWith({
      workspaceId: "workspace-1",
      boardId: "board-2",
    });
    expect(fixture.componentInstance.activeTab()).toBe("team");
    expect(state.selectedId()).toBe("board-2-team");
  });
});

function createNote(overrides: Partial<WireNote> = {}): WireNote {
  return {
    id: "note-1",
    workspaceId: "workspace-1",
    boardId: "board-1",
    parentNoteId: null,
    scope: "personal",
    ownerId: "user-1",
    lastEditedById: "user-1",
    lastEditedByName: "Owner",
    lastEditedByAvatarUrl: null,
    lastEditedAt: new Date("2026-07-01T00:00:00.000Z"),
    title: "Note",
    content: "",
    icon: null,
    color: null,
    position: "1000.0000000000",
    editingUserId: null,
    editingExpiresAt: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  };
}
