import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTrelloExport } from "./parser.js";

void test("parseTrelloExport normalizes a Trello export manifest and source", () => {
  const parsed = parseTrelloExport({
      id: "board-1",
      name: "Launch",
      desc: "Ship it",
      lists: [
        { id: "list-done", name: "Done", closed: false, pos: 2 },
        { id: "list-todo", name: "Todo", closed: false, pos: 1 },
      ],
      labels: [{ id: "label-1", name: "Important", color: "red_dark" }],
      members: [{ id: "member-1", fullName: "Ada Lovelace", username: "ada", email: "ada@example.com" }],
      customFields: [{
        id: "field-1",
        name: "Status",
        type: "list",
        options: [{ id: "option-1", value: { text: "Ready" }, color: "green" }],
      }],
      checklists: [{
        id: "checklist-1",
        name: "Prep",
        pos: 1,
        checkItems: [{ id: "item-1", name: "Review", pos: 1, state: "complete" }],
      }],
      cards: [{
        id: "card-1",
        name: "Write copy",
        desc: "Draft",
        idList: "list-todo",
        pos: 1,
        closed: false,
        due: "2026-01-01T09:00:00.000Z",
        dueComplete: false,
        idAttachmentCover: "attachment-2",
        idLabels: ["label-1"],
        idMembers: ["member-1"],
        idChecklists: ["checklist-1"],
        customFieldItems: [{ idCustomField: "field-1", idValue: "option-1" }],
        attachments: [
          { id: "attachment-1", name: "Spec", url: "https://example.com/spec", isUpload: false, mimeType: "text/plain", bytes: 12 },
          { id: "attachment-2", name: "Upload", url: "https://trello.com/file", isUpload: true, mimeType: "image/png", bytes: 24 },
        ],
      }],
      actions: [{
        id: "comment-1",
        type: "commentCard",
        idMemberCreator: "member-1",
        date: "2026-01-02T10:00:00.000Z",
        memberCreator: { fullName: "Ada Lovelace" },
        data: { text: "Looks good", card: { id: "card-1" } },
      }],
  });

  assert.equal(parsed.manifest.board.name, "Launch");
  assert.deepEqual(parsed.manifest.lists.map((list) => list.id), ["list-todo", "list-done"]);
  assert.equal(parsed.manifest.lists[0]?.cardCount, 1);
  assert.equal(parsed.manifest.labels[0]?.suggestedToken, "red");
  assert.equal(parsed.manifest.customFields[0]?.suggestedType, "select");
  assert.equal(parsed.manifest.members[0]?.email, "ada@example.com");
  assert.equal(parsed.manifest.counts.linkAttachments, 1);
  assert.equal(parsed.manifest.counts.uploadedAttachments, 1);
  assert.equal(parsed.source.comments[0]?.text, "Looks good");
  assert.equal(parsed.source.cards[0]?.customFieldItems[0]?.optionId, "option-1");
  assert.equal(parsed.source.cards[0]?.coverAttachmentId, "attachment-2");
});
