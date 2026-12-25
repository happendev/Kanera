import { createComponentFixture } from "../../../test/component-fixture";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import type { CardFeedItem, WireAgentRun } from "@kanera/shared/events";
import { describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "../../core/browser/browser-contracts";
import { AvatarComponent } from "../../shared/avatar.component";
import { ToastService } from "../../shared/toast.service";
import { BoardState } from "./board-state";
import { activityGlyph, CardActivityComponent } from "./card-activity.component";
import { useCardTestBed, createComment, createActivity, createCardDetail, deferred } from "../../../test/card-test-fixtures";

describe("CardActivityComponent realtime regressions", () => {
  const mocks = useCardTestBed();

  it("does not merge a stale loadMore page into the feed after the card switches", async () => {
    const { api } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const loadMore = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") {
        return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "activity-card-1" }) }], nextCursor: "cursor-1" });
      }
      if (path === "/cards/card-1/feed?limit=50&cursor=cursor-1") return loadMore.promise;
      if (path === "/cards/card-2/feed?limit=50") {
        return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "activity-card-2" }) }], nextCursor: null });
      }
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-card-1"]));

    // Kick off a next-page load for card-1, then switch to card-2 before it resolves.
    const pending = fixture.componentInstance.loadMoreFeed();
    fixture.componentRef.setInput("cardId", "card-2");
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-card-2"]));

    // The stale page resolves after the switch — it must not append to card-2's feed.
    loadMore.resolve({ items: [{ type: "comment", data: createComment({ id: "comment-card-1-old" }) }], nextCursor: null });
    await pending;

    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-card-2"]);
  });

  it("union-merges the feed page with a realtime item that arrives mid-request", async () => {
    const { api, socket, socketService } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    // A realtime comment lands while the initial feed request is still in flight.
    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "comment", data: createComment({ id: "comment-live" }) },
    });

    // The server page (which predates the live comment) resolves and must not clobber it.
    feed.resolve({ items: [{ type: "activity", data: createActivity({ id: "activity-server" }) }], nextCursor: null });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().length).toBe(2));

    const ids = fixture.componentInstance.feedItems().map((item) => item.data.id);
    expect(ids).toContain("comment-live");
    expect(ids).toContain("activity-server");
  });

  it("applies a realtime reaction that arrives before its comment loads", async () => {
    const { api, socket, socketService } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    const user = { id: "user-3", displayName: "Grace Hopper", avatarUrl: null };
    socket.trigger("comment:reaction:added", {
      boardId: "board-1",
      cardId: "card-1",
      commentId: "comment-1",
      type: "thumbs_up",
      user,
    });

    // The request began before the reaction and returns the old comment snapshot.
    feed.resolve({ items: [{ type: "comment", data: createComment({ id: "comment-1", reactions: [] }) }], nextCursor: null });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().length).toBe(1));

    const [item] = fixture.componentInstance.feedItems();
    if (item?.type !== "comment") throw new Error("Expected comment feed item");
    expect(item.data.reactions).toEqual([{
      type: "thumbs_up",
      count: 1,
      userIds: ["user-3"],
      users: [user],
    }]);
  });

  it("does not let a stale feed page overwrite a realtime comment edit", async () => {
    const { api, socket, socketService } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    // A realtime edit updates the comment body while the initial page request is in flight.
    socket.trigger("card:feedItem:updated", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "comment", data: createComment({ id: "comment-1", body: "Edited live" }) },
    });

    // The page carries the pre-edit body; the current (realtime) value must win on the collision.
    feed.resolve({ items: [{ type: "comment", data: createComment({ id: "comment-1", body: "Stale body" }) }], nextCursor: null });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().length).toBe(1));

    const [item] = fixture.componentInstance.feedItems();
    if (item?.type !== "comment") throw new Error("Expected comment feed item");
    expect(item.data.body).toBe("Edited live");
  });

  it("does not let a stale feed page resurrect a realtime-deleted item", async () => {
    const { api, socket, socketService } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const feed = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return feed.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalled());

    // A realtime delete removes a comment mid-request. The page still contains it.
    socket.trigger("card:feedItem:deleted", {
      boardId: "board-1",
      cardId: "card-1",
      type: "comment",
      itemId: "comment-gone",
    });

    feed.resolve({
      items: [
        { type: "comment", data: createComment({ id: "comment-gone" }) },
        { type: "activity", data: createActivity({ id: "activity-server" }) },
      ],
      nextCursor: null,
    });
    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((i) => i.data.id)).toEqual(["activity-server"]));
    expect(fixture.componentInstance.feedItems().some((i) => i.data.id === "comment-gone")).toBe(false);
  });

  it("does not clear the new card's pagination loader when a stale page from the previous card resolves", async () => {
    const { api } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const loadMoreA = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    const loadMoreB = deferred<{ items: CardFeedItem[]; nextCursor: string | null }>();
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "a1" }) }], nextCursor: "cursor-a" });
      if (path === "/cards/card-1/feed?limit=50&cursor=cursor-a") return loadMoreA.promise;
      if (path === "/cards/card-2/feed?limit=50") return Promise.resolve({ items: [{ type: "activity", data: createActivity({ id: "b1" }) }], nextCursor: "cursor-b" });
      if (path === "/cards/card-2/feed?limit=50&cursor=cursor-b") return loadMoreB.promise;
      if (path.endsWith("/detail")) return Promise.resolve(createCardDetail());
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.feedHasMore()).toBe(true));

    // Start paginating card-1, switch to card-2, then start paginating card-2.
    const pendingA = fixture.componentInstance.loadMoreFeed();
    fixture.componentRef.setInput("cardId", "card-2");
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.feedHasMore()).toBe(true));
    const pendingB = fixture.componentInstance.loadMoreFeed();
    expect(fixture.componentInstance.feedLoadingMore()).toBe(true);

    // card-1's stale page resolves last; it must not release card-2's still-active loader.
    loadMoreA.resolve({ items: [{ type: "comment", data: createComment({ id: "a-old" }) }], nextCursor: null });
    await pendingA;
    expect(fixture.componentInstance.feedLoadingMore()).toBe(true);

    loadMoreB.resolve({ items: [{ type: "comment", data: createComment({ id: "b-old" }) }], nextCursor: null });
    await pendingB;
    expect(fixture.componentInstance.feedLoadingMore()).toBe(false);
  });

  it("persists a newly submitted comment into the offline feed snapshot", async () => {
    const { api, offlineCache } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const detail = createCardDetail();
    const state = TestBed.inject(BoardState) as unknown as { detailForCard: ReturnType<typeof vi.fn> };
    state.detailForCard.mockReturnValue(detail);
    api.post.mockResolvedValueOnce(createComment({ id: "comment-created", body: "Saved before disconnect" }));

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/cards/card-1/feed?limit=50", { signal: expect.any(AbortSignal) as unknown, conditional: expect.any(Object) as unknown }));
    offlineCache.saveCardDetail.mockClear();

    await fixture.componentInstance.submitComment({ markdown: "Saved before disconnect", attachmentIds: [] });

    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["comment-created"]);
    await vi.waitFor(() => expect(offlineCache.saveCardDetail).toHaveBeenCalledWith(
      "card-1",
      detail,
      [{ type: "comment", data: expect.objectContaining({ id: "comment-created", body: "Saved before disconnect" }) as unknown }],
    ));
  });

  it("keeps a second quote added while the deferred comment editor is still loading", async () => {
    mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    await TestBed.compileComponents();
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    const attachment = (fileName: string) => ({
      id: fileName, fileName, mimeType: "application/pdf", url: `/files/${fileName}`, uploadedById: "user-1", uploadedByName: "Me", reactions: [],
    });

    // No editor mounts under the empty template, matching the moment before its chunk resolves.
    fixture.componentInstance.startAttachmentComment(attachment("first.pdf"));
    fixture.componentInstance.startAttachmentComment(attachment("second.pdf"));

    expect(fixture.componentInstance.addingComment()).toBe(true);
    expect(fixture.componentInstance.newCommentInitialValue()).toBe("> [second.pdf](/files/second.pdf)\n\n> [first.pdf](/files/first.pdf)\n\n");
  });

  it("saves a new comment as a local draft when send is pressed offline", async () => {
    const { api, socketService } = mocks();
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startAddComment();
    socketService.displayedOnline.set(false);
    await fixture.componentInstance.submitComment({ markdown: "Offline comment", attachmentIds: [] });

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(api.post).not.toHaveBeenCalled();
    expect(fixture.componentInstance.addingComment()).toBe(false);
    expect(fixture.componentInstance.recoveredNewCommentDraft()).toBe(true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain("Offline comment");
    expect(root.querySelector("k-draft-banner")).not.toBeNull();
    expect(root.textContent).toContain("Saved as draft. Reconnect to publish.");
    expect(store["comment-new:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline comment",
      baseMarkdown: "",
    }));

    socketService.displayedOnline.set(true);
    fixture.detectChanges();
    root.querySelector<HTMLElement>(".comment-body.draft-preview")?.click();
    expect(fixture.componentInstance.newCommentInitialValue()).toBe("Offline comment");
    expect(fixture.componentInstance.addingComment()).toBe(true);
  });

  it("preserves and closes an open new comment composer when the card goes offline", async () => {
    const { socketService } = mocks();
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    fixture.componentInstance.startAddComment();
    fixture.componentInstance.onNewCommentDraftChange("Offline comment");
    socketService.displayedOnline.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.addingComment()).toBe(false));

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(fixture.componentInstance.recoveredNewCommentDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline comment");
    expect(store["comment-new:user-1:card-1"]).toEqual(expect.objectContaining({
      markdown: "Offline comment",
      baseMarkdown: "",
    }));
  });

  it("saves an edited comment as a local draft when save is pressed offline", async () => {
    const { api, socketService } = mocks();
    const comment = createComment({ id: "comment-1", body: "Saved comment" });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/cards/card-1/feed?limit=50", { signal: expect.any(AbortSignal) as unknown, conditional: expect.any(Object) as unknown }));
    fixture.componentInstance.feedItems.set([{ type: "comment", data: comment }]);

    fixture.componentInstance.startEditComment(comment);
    socketService.displayedOnline.set(false);
    await fixture.componentInstance.saveEditComment(comment.id, { markdown: "Offline edit", attachmentIds: [] });

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(api.patch).not.toHaveBeenCalled();
    expect(fixture.componentInstance.editingCommentId()).toBeNull();
    expect(fixture.componentInstance.recoveredEditCommentDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline edit");
    expect(store["comment-edit:user-1:comment-1"]).toEqual(expect.objectContaining({
      markdown: "Offline edit",
      baseMarkdown: "Saved comment",
    }));

    socketService.displayedOnline.set(true);
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(".comment-body.draft-preview")?.click();
    expect(fixture.componentInstance.editCommentBody()).toBe("Offline edit");
    expect(fixture.componentInstance.editingCommentId()).toBe(comment.id);
  });

  it("preserves and closes an open comment editor when the card goes offline", async () => {
    const { api, socketService } = mocks();
    const comment = createComment({ id: "comment-1", body: "Saved comment" });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("/cards/card-1/feed?limit=50", { signal: expect.any(AbortSignal) as unknown, conditional: expect.any(Object) as unknown }));
    fixture.componentInstance.feedItems.set([{ type: "comment", data: comment }]);

    fixture.componentInstance.startEditComment(comment);
    fixture.componentInstance.onEditCommentDraftChange(comment, "Offline edit");
    socketService.displayedOnline.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.editingCommentId()).toBeNull());

    const store = JSON.parse(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS) ?? "{}") as Record<string, { markdown?: string; baseMarkdown?: string }>;
    expect(fixture.componentInstance.recoveredEditCommentDraft()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Offline edit");
    expect(store["comment-edit:user-1:comment-1"]).toEqual(expect.objectContaining({
      markdown: "Offline edit",
      baseMarkdown: "Saved comment",
    }));
  });

  it("keeps the visible feed when going offline with an empty cached feed", async () => {
    const { api, offlineCache, socketService } = mocks();
    const onlineFeed: CardFeedItem[] = [{ type: "activity", data: createActivity({ id: "activity-online" }) }];
    api.get.mockImplementation((path: string) => {
      if (path.endsWith("/github-pulls")) return Promise.resolve({ pulls: [] });
      if (path === "/cards/card-1/feed?limit=50") return Promise.resolve({ items: onlineFeed, nextCursor: null });
      return Promise.resolve({ items: [], nextCursor: null });
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-online"]));

    offlineCache.loadCardDetail.mockResolvedValue({
      cardId: "card-1",
      cachedAt: new Date("2026-05-21T00:00:00.000Z").toISOString(),
      detail: createCardDetail(),
      feed: [],
    });
    socketService.displayedOnline.set(false);
    fixture.detectChanges();

    await vi.waitFor(() => expect(offlineCache.loadCardDetail).toHaveBeenCalledWith("card-1"));
    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-online"]);
    expect(fixture.nativeElement.querySelector(".activity-item")).not.toBeNull();
    expect(fixture.nativeElement.querySelector(".no-activity")).toBeNull();
  });

  it("renders cached activity when opened offline", async () => {
    const { api, offlineCache, socketService } = mocks();
    const cachedFeed: CardFeedItem[] = [{ type: "comment", data: createComment({ id: "comment-cached" }) }];
    socketService.displayedOnline.set(false);
    offlineCache.loadCardDetail.mockResolvedValue({
      cardId: "card-1",
      cachedAt: new Date("2026-05-21T00:00:00.000Z").toISOString(),
      detail: createCardDetail(),
      feed: cachedFeed,
    });

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", false);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["comment-cached"]));
    fixture.detectChanges();

    expect(api.get).not.toHaveBeenCalledWith("/cards/card-1/feed?limit=50");
    expect(fixture.componentInstance.feedHasMore()).toBe(false);
    expect(fixture.nativeElement.querySelector(".comment-author")?.textContent).toContain("Ada Lovelace");
  });

  it("restores a recovered new-comment draft", async () => {
    const key = "comment-new:user-1:card-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "comment-new",
        entityId: "card-1",
        cardId: "card-1",
        markdown: "Recovered comment",
        baseMarkdown: "",
        updatedAt: new Date().toISOString(),
      },
    }));

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    expect(fixture.componentInstance.addingComment()).toBe(true);
    expect(fixture.componentInstance.newCommentInitialValue()).toBe("Recovered comment");
    expect(fixture.nativeElement.textContent).toContain("Unsaved draft.");
  });

  it("restores a recovered edit-comment draft from the loaded feed", async () => {
    const key = "comment-edit:user-1:comment-1";
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, JSON.stringify({
      [key]: {
        key,
        userId: "user-1",
        kind: "comment-edit",
        entityId: "comment-1",
        cardId: "card-1",
        commentId: "comment-1",
        markdown: "Recovered edit",
        baseMarkdown: "Looks good to me.",
        updatedAt: new Date().toISOString(),
      },
    }));

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();
    fixture.componentInstance.feedItems.set([{ type: "comment", data: createComment() }]);
    fixture.detectChanges();

    await vi.waitFor(() => expect(fixture.componentInstance.editingCommentId()).toBe("comment-1"));
    expect(fixture.componentInstance.editCommentBody()).toBe("Recovered edit");
    expect(fixture.nativeElement.textContent).toContain("Unsaved draft.");
  });

  it("lets board administrators delete another author's comment without allowing edits", async () => {
    const { api, viewerIsWorkspaceAdmin } = mocks();
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    await fixture.whenStable();
    fixture.componentInstance.feedItems.set([{ type: "comment", data: createComment({ authorId: "user-2" }) }]);
    await fixture.whenStable();

    const actionLabels = () => Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(".comment-actions button"),
      (button) => button.textContent?.trim(),
    );
    expect(actionLabels()).toContain("Reply");
    expect(actionLabels()).not.toContain("Delete");

    viewerIsWorkspaceAdmin.set(true);
    await fixture.whenStable();
    expect(actionLabels()).toContain("Reply");
    expect(actionLabels()).toContain("Delete");
    expect(actionLabels()).not.toContain("Edit");

    const deleteButton = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(".comment-actions button"),
    ).find((button) => button.textContent?.trim() === "Delete");
    deleteButton?.click();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector(".comment")).toBeNull();
    expect(api.delete).not.toHaveBeenCalled();

    // Deletion stays local until the administrator dismisses the undo toast.
    const toasts = TestBed.inject(ToastService);
    const toast = toasts.messages().find((message) => message.message === "Comment deleted")!;
    expect(toast.action?.label).toBe("Undo");
    toasts.dismiss(toast.id);
    await fixture.whenStable();
    expect(api.delete).toHaveBeenCalledWith("/comments/comment-1");
    expect(fixture.componentInstance.feedItems()).toEqual([]);
  });

  it("lets the person an agent wrote for edit, delete and reply to that comment", async () => {
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    await fixture.whenStable();
    fixture.componentInstance.feedItems.set([
      { type: "comment", data: createComment({ id: "mine", authorId: "user-1", authorKind: "agent", agentName: "Codex" }) },
      { type: "comment", data: createComment({ id: "theirs", authorId: "user-2", authorKind: "agent", agentName: "Codex" }) },
    ]);
    await fixture.whenStable();

    const actionLabels = (index: number) => Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(".comment-actions")[index]!.querySelectorAll("button"),
      (button) => button.textContent?.trim(),
    );
    expect(actionLabels(0)).toEqual(["Reply", "Edit", "Delete"]);
    expect(actionLabels(1)).toEqual(["Reply"]);
  });

  it("draws an agent's comments and changes with the person's own avatar and online dot", async () => {
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", false);
    fixture.componentRef.setInput("members", [{ userId: "user-2" }]);
    await fixture.whenStable();
    fixture.componentInstance.feedItems.set([
      { type: "comment", data: createComment({ id: "own", authorId: "user-2", authorKind: "user" }) },
      { type: "comment", data: createComment({ id: "agent", authorId: "user-2", authorKind: "agent", agentName: "Claude" }) },
      { type: "activity", data: createActivity({ id: "agent-change", actorId: "user-2", actorKind: "agent", agentName: "Claude" }) },
    ]);
    await fixture.whenStable();

    const avatars = fixture.debugElement.queryAll(By.directive(AvatarComponent)).map((el) => el.componentInstance as AvatarComponent);
    expect(avatars).toHaveLength(3);
    for (const avatar of avatars) {
      expect(avatar.userId()).toBe("user-2");
      expect(avatar.showPresence()).toBe(true);
    }
    const art = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLImageElement>("img.avatar-art"), (img) => img.src);
    expect(new Set(art).size).toBe(1);
  });

  it("keeps API-key rows name-only and shows no online dot for people off the board", async () => {
    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", false);
    fixture.componentRef.setInput("members", [{ userId: "user-2" }]);
    await fixture.whenStable();
    fixture.componentInstance.feedItems.set([
      { type: "comment", data: createComment({ id: "key", authorId: "user-2", authorKind: "apiKey", apiKeyName: "Importer" }) },
      { type: "comment", data: createComment({ id: "guest-agent", authorId: "user-9", authorKind: "agent", agentName: "Claude" }) },
    ]);
    await fixture.whenStable();

    const [key, guest] = fixture.debugElement.queryAll(By.directive(AvatarComponent)).map((el) => el.componentInstance as AvatarComponent);
    expect(key!.userId()).toBeNull();
    expect(key!.showPresence()).toBe(false);
    expect(guest!.userId()).toBe("user-9");
    expect(guest!.showPresence()).toBe(false);
  });

  it("lists in the Agents tab every change a finished run stands in for in All", async () => {
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    await TestBed.compileComponents();
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 5, 9, minute));
    vi.mocked(TestBed.inject(BoardState).agentRunsForCard).mockReturnValue(["r1", "r2"].map((id) => ({
      id, cardId: "card-1", title: id, status: "succeeded", agentName: "Claude", createdAt: at(0), updatedAt: at(9), heartbeatAt: at(9), startedAt: at(0), endedAt: at(9),
    }) as unknown as WireAgentRun));
    const fixture = createComponentFixture(CardActivityComponent);
    const component = fixture.componentInstance;
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", false);
    fixture.componentRef.setInput("members", []);
    await fixture.whenStable();
    const agent = { actorKind: "agent" as const, agentName: "Claude" };
    const key = { actorKind: "apiKey" as const, apiKeyId: "key-1" };
    const row = (id: string, minute: number, overrides: Parameters<typeof createActivity>[0]) =>
      ({ type: "activity" as const, data: createActivity({ id, createdAt: at(minute), ...overrides }) });
    component.feedItems.set([
      row("key-end", 9, { ...key, action: "agentRun:ended", payload: { runId: "r2" } }),
      row("agent-end", 8, { ...agent, action: "agentRun:ended", payload: { runId: "r1" } }),
      row("person-edit", 5, {}),
      row("key-edit", 4, key),
      row("agent-edit", 3, agent),
      row("key-start", 2, { ...key, action: "agentRun:started", payload: { runId: "r2" } }),
      row("agent-start", 1, { ...agent, action: "agentRun:started", payload: { runId: "r1" } }),
    ]);
    const keys = () => component.feedViewItems().filter((item) => item.kind !== "day").map((item) => item.key);

    expect(keys()).toEqual(["key-end", "agent-end", "person-edit"]);
    component.showRun("r1");
    expect(keys()).toEqual(["key-edit", "agent-edit"]);
  });

  it("replaces and removes realtime activity feed items by id", async () => {
    const { socket, socketService } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const fixture = createComponentFixture(CardActivityComponent);

    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalledTimes(1));

    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity() },
    });
    socket.trigger("card:feedItem:updated", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity({ coalescedCount: 3 }) },
    });

    expect(fixture.componentInstance.feedItems()).toHaveLength(1);
    const [item] = fixture.componentInstance.feedItems();
    expect(item?.type).toBe("activity");
    if (item?.type !== "activity") throw new Error("Expected activity feed item");
    expect(item.data.coalescedCount).toBe(3);

    socket.trigger("card:feedItem:deleted", {
      boardId: "board-1",
      cardId: "card-1",
      type: "activity",
      itemId: "activity-1",
    });

    expect(fixture.componentInstance.feedItems()).toEqual([]);
  });

  it("keeps card-created activity before same-timestamp automation activity", async () => {
    const { socket, socketService } = mocks();
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    // The real template defers its editors, which leaves async metadata to resolve.
    await TestBed.compileComponents();
    const fixture = createComponentFixture(CardActivityComponent);

    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", true);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalledTimes(1));

    const createdAt = new Date("2026-05-21T00:00:00.000Z");
    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity({ id: "activity-labels", actorKind: "system", actorName: "Kanera", action: "labels:set", createdAt }) },
    });
    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: { type: "activity", data: createActivity({ id: "activity-created", action: "created", createdAt }) },
    });

    expect(fixture.componentInstance.feedItems().map((item) => item.data.id)).toEqual(["activity-created", "activity-labels"]);
  });

  it("hides comment reaction controls for observer viewers", async () => {
    const { socket, socketService, viewerRole } = mocks();
    viewerRole.set("observer");

    const fixture = createComponentFixture(CardActivityComponent);
    fixture.componentRef.setInput("cardId", "card-1");
    fixture.componentRef.setInput("canEdit", false);
    fixture.componentRef.setInput("members", []);
    fixture.detectChanges();

    await vi.waitFor(() => expect(socketService.connect).toHaveBeenCalledTimes(1));

    socket.trigger("card:feedItem:created", {
      boardId: "board-1",
      cardId: "card-1",
      item: {
        type: "comment",
        data: createComment({
          reactions: [{
            type: "thumbs_up",
            count: 1,
            userIds: ["user-3"],
            users: [{ id: "user-3", displayName: "Grace Hopper", avatarUrl: null }],
          }],
        }),
      },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.canViewReactions()).toBe(false);
    expect(fixture.componentInstance.canReact(createComment())).toBe(false);
    expect(fixture.nativeElement.querySelector(".reaction-chip")).toBeNull();
    expect(fixture.nativeElement.querySelector(".reaction-add")).toBeNull();
  });

  // One update can change several fields (an agent sets the title and the description in one
  // call); the row must name each change, not only the first, and keep the single-field wording.
  it("names every field one card update changed", async () => {
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    await TestBed.compileComponents();
    const component = createComponentFixture(CardActivityComponent).componentInstance;
    const text = (payload: Record<string, unknown>, coalescedCount = 1) =>
      component.activityText(createActivity({ payload, coalescedCount })).replace(/<[^>]+>/g, "");

    expect(text({ title: "New name" })).toBe(" renamed this card to New name");
    expect(text({ description: "Body" })).toBe(" updated the description");
    expect(text({ description: "Body" }, 3)).toBe(" updated the description 3 times");
    expect(text({ title: "New name", description: "Body" })).toBe(" renamed this card to New name and updated the description");
    expect(text({ title: "New name", description: "Body", dueDateLocalDate: null }))
      .toBe(" renamed this card to New name, updated the description and cleared the due date");
    expect(text({ dueDateLocalDate: null })).toBe(" cleared the due date");
    expect(text({ title: "New name", dueDateLocalDate: "2026-12-20" })).toMatch(/^ renamed this card to New name and set the due date to \S/);
    expect(text({})).toBe(" updated this card");
    // The already-built phrases keep their value markup when joined.
    expect(component.activityText(createActivity({ payload: { title: "A & B", description: "x" } })))
      .toContain('<span class="activity-value">A &amp; B</span> and updated');
  });
  // Colour on a row's badge means an outcome (done, blocked, failed); routine edits stay neutral so
  // a scan down the feed still finds the rows that matter. Accent is the person's own hue and read
  // as an alarm on routine rows, so only an agent's live progress uses it.
  it("badges each history row with its action's icon and outcome tone", () => {
    const cases: [string, Record<string, unknown>, string, string][] = [
      ["created", {}, "ti-plus", "neutral"],
      ["created", { duplicatedFromId: "x" }, "ti-copy", "neutral"],
      ["created", { duplicatedFromBoardName: "Other" }, "ti-copy", "neutral"],
      ["created", { importedFrom: "trello" }, "ti-file-import", "neutral"],
      ["updated", { dueDateLocalDate: "2026-12-24" }, "ti-calendar", "neutral"],
      ["updated", { title: "x" }, "ti-pencil", "neutral"],
      ["updated", { title: "x", dueDateLocalDate: null }, "ti-pencil", "neutral"],
      ["updated", {}, "ti-pencil", "neutral"],
      ["updated", { description: "x", dueDateLocalDate: null }, "ti-pencil", "neutral"],
      ["moved", {}, "ti-arrow-right", "neutral"],
      ["completed", {}, "ti-check", "success"],
      ["uncompleted", {}, "ti-arrow-back-up", "neutral"],
      ["completion:set", { toValue: true }, "ti-check", "success"],
      ["completion:set", { toValue: false }, "ti-arrow-back-up", "neutral"],
      ["archived", {}, "ti-archive", "neutral"],
      ["unarchived", {}, "ti-archive-off", "neutral"],
      ["deleted", {}, "ti-trash", "danger"],
      ["overdue", {}, "ti-alarm", "danger"],
      ["inProgress:tooLong", {}, "ti-hourglass", "warning"],
      ["schedule:conflict", {}, "ti-calendar-exclamation", "warning"],
      ["githubPull:linked", {}, "ti-git-pull-request", "neutral"],
      ["githubPull:stateChanged", { state: "open" }, "ti-git-pull-request", "neutral"],
      ["githubPull:stateChanged", { state: "merged" }, "ti-git-merge", "success"],
      ["githubPull:stateChanged", { state: "closed" }, "ti-git-pull-request-closed", "danger"],
      ["githubPull:stateChanged", { state: "draft" }, "ti-git-pull-request-draft", "neutral"],
      ["labels:set", {}, "ti-tag", "neutral"],
      ["assignees:set", {}, "ti-users", "neutral"],
      ["customFieldValue:set", {}, "ti-forms", "neutral"],
      ["customFieldValue:cleared", {}, "ti-forms", "neutral"],
      ["checklist:completed", {}, "ti-checklist", "success"],
      ["checklist:created", {}, "ti-checklist", "neutral"],
      ["checklist:deleted", {}, "ti-checklist", "neutral"],
      ["checklist:renamed", {}, "ti-checklist", "neutral"],
      ["checklistItem:completion", { toValue: true }, "ti-square-check", "success"],
      ["checklistItem:completion", { toValue: false }, "ti-square", "neutral"],
      ["checklistItem:assignee:set", {}, "ti-user", "neutral"],
      ["checklistItem:dueDate:set", {}, "ti-calendar", "neutral"],
      ["checklistItem:created", {}, "ti-list-check", "neutral"],
      ["checklistItem:deleted", {}, "ti-list-check", "neutral"],
      ["checklistItem:updated", {}, "ti-list-check", "neutral"],
      ["checklistItem:description:set", {}, "ti-list-check", "neutral"],
      ["attachment_added", {}, "ti-paperclip", "neutral"],
      ["attachment_removed", {}, "ti-paperclip", "neutral"],
      ["cover_set", {}, "ti-photo", "neutral"],
      ["cover_removed", {}, "ti-photo", "neutral"],
      ["inProgressTime:set", {}, "ti-clock-edit", "neutral"],
      ["relation:added", { direction: "blocked_by" }, "ti-lock", "danger"],
      ["relation:added", { direction: "blocks" }, "ti-hand-stop", "warning"],
      ["relation:added", { direction: "relates_to" }, "ti-link", "neutral"],
      ["relation:removed", { direction: "blocked_by" }, "ti-lock-open", "neutral"],
      ["relation:removed", { direction: "blocks" }, "ti-lock-open", "neutral"],
      ["relation:removed", { direction: "relates_to" }, "ti-unlink", "neutral"],
      ["blockers:cleared", {}, "ti-lock-open", "success"],
      ["blockers:reopened", {}, "ti-lock", "danger"],
      ["agentRun:progress", {}, "ti-message-dots", "accent"],
      ["agentRun:ended", { status: "succeeded" }, "ti-circle-check", "success"],
      ["agentRun:ended", { status: "failed" }, "ti-circle-x", "danger"],
      ["agentRun:ended", { status: "stalled" }, "ti-player-pause", "warning"],
      ["agentRun:ended", { status: "cancelled" }, "ti-circle-minus", "neutral"],
      ["some:futureAction", {}, "ti-point", "neutral"],
    ];
    for (const [action, payload, icon, tone] of cases) {
      expect(activityGlyph({ action, payload }), `${action} ${JSON.stringify(payload)}`).toEqual({ icon, tone });
    }
  });

  it("names another card by key in a chip toned like its row", async () => {
    TestBed.overrideComponent(CardActivityComponent, { set: { template: "", imports: [] } });
    await TestBed.compileComponents();
    const component = createComponentFixture(CardActivityComponent).componentInstance;
    const html = (action: string, payload: Record<string, unknown>) => component.activityText(createActivity({ action, payload }));
    const chip = (tone: string, key: string) => `<span class="activity-card-ref is-${tone}"><i aria-hidden="true" class="ti ti-id"></i><span>${key}</span></span>`;

    expect(html("relation:added", { direction: "blocked_by", otherCardKey: "DEV-1" })).toContain(chip("danger", "DEV-1"));
    expect(html("relation:added", { direction: "blocks", otherCardKey: "DEV-1" })).toContain(chip("warning", "DEV-1"));
    expect(html("relation:added", { direction: "relates_to", otherCardKey: "DEV-1" })).toContain(chip("neutral", "DEV-1"));
    expect(html("relation:removed", { direction: "blocked_by", otherCardKey: "DEV-1" })).toContain(chip("neutral", "DEV-1"));
    expect(html("blockers:cleared", { otherCardKey: "DEV-2" })).toContain(chip("success", "DEV-2"));
    expect(html("blockers:reopened", { otherCardKey: "DEV-2" })).toContain(chip("danger", "DEV-2"));
    expect(html("schedule:conflict", { otherCardKey: "DEV-3" })).toContain(chip("warning", "DEV-3"));
    // The sentence around the chip still says which way the link runs.
    const text = (action: string, direction: string) => html(action, { direction, otherCardKey: "DEV-1" }).replace(/<[^>]+>/g, "");
    expect(text("relation:added", "blocks")).toBe(" marked this card as blocking DEV-1");
    expect(text("relation:removed", "blocks")).toBe(" removed that this card blocks DEV-1");
    expect(text("relation:added", "blocked_by")).toBe(" marked this card as blocked by DEV-1");
    expect(text("relation:removed", "blocked_by")).toBe(" removed that this card is blocked by DEV-1");
    expect(text("relation:added", "relates_to")).toBe(" related this card to DEV-1");
    expect(text("relation:removed", "relates_to")).toBe(" removed the relation to DEV-1");
    // A row recorded without the other card's key still renders a chip rather than nothing.
    expect(html("relation:added", { direction: "blocked_by" })).toContain(chip("danger", "?"));
    expect(html("blockers:cleared", {})).toContain(chip("success", "?"));
    expect(html("blockers:reopened", {})).toContain(chip("danger", "?"));
    // The key is escaped like every other value, since this HTML goes through [innerHTML].
    expect(html("blockers:cleared", { otherCardKey: "<b>" })).toContain("<span>&lt;b&gt;</span>");
  });
});
