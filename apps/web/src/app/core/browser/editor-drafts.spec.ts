import { beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "./browser-contracts";
import { EditorDrafts } from "./editor-drafts";

describe("EditorDrafts", () => {
  let drafts: EditorDrafts;

  beforeEach(() => {
    localStorage.clear();
    drafts = new EditorDrafts();
  });

  it("saves, loads, and clears active drafts", () => {
    drafts.save({
      userId: "user-1",
      kind: "card-description",
      entityId: "card-1",
      cardId: "card-1",
      markdown: "Draft",
      baseMarkdown: "Base",
    });

    expect(drafts.load("user-1", "card-description", "card-1")).toEqual(expect.objectContaining({
      key: "card-description:user-1:card-1",
      markdown: "Draft",
      baseMarkdown: "Base",
      cardId: "card-1",
    }));

    drafts.clear("user-1", "card-description", "card-1");

    expect(drafts.load("user-1", "card-description", "card-1")).toBeNull();
  });

  it("ignores unchanged drafts", () => {
    drafts.save({
      userId: "user-1",
      kind: "comment-new",
      entityId: "card-1",
      markdown: "Same\n",
      baseMarkdown: "Same",
    });

    expect(drafts.load("user-1", "comment-new", "card-1")).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toBeNull();
  });

  it("ignores drafts that hold only editor whitespace", () => {
    drafts.save({
      userId: "user-1",
      kind: "comment-new",
      entityId: "card-1",
      // What the editor serialises for a few blank lines and hard breaks.
      markdown: "\\\n\n  \n\\\n",
      baseMarkdown: "",
    });

    expect(drafts.load("user-1", "comment-new", "card-1")).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.EDITOR_DRAFTS)).toBeNull();
  });

  it("keeps a draft that empties a document with real content", () => {
    drafts.save({
      userId: "user-1",
      kind: "card-description",
      entityId: "card-1",
      markdown: "",
      baseMarkdown: "Published description",
    });

    expect(drafts.load("user-1", "card-description", "card-1")).toEqual(expect.objectContaining({ markdown: "" }));
  });

  it("handles invalid JSON and storage write failures", () => {
    localStorage.setItem(STORAGE_KEYS.EDITOR_DRAFTS, "{");

    expect(drafts.load("user-1", "card-description", "card-1")).toBeNull();

    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(() => drafts.save({
      userId: "user-1",
      kind: "card-description",
      entityId: "card-1",
      markdown: "Draft",
      baseMarkdown: "",
    })).not.toThrow();
    setItem.mockRestore();
  });
});
