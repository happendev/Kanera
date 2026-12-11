import type { NotificationRow } from "@kanera/shared/dto";
import { describe, expect, it } from "vitest";
import { buildCardRows, byCard, byCardAndDay, notificationSection, type ActivityChangeSummary } from "./notification-clusters";

/**
 * Local-time ISO builder. Blocks bucket by the viewer's local calendar day, so a hardcoded "…Z"
 * string would land on a different day depending on where the suite runs.
 */
function localAt(year: number, month: number, day: number, hour: number, minute = 0): Date {
  return new Date(year, month - 1, day, hour, minute);
}

function row(overrides: Partial<NotificationRow> & { id: string }): NotificationRow {
  return {
    userId: "user-1",
    clientId: "client-1",
    activityId: "activity-1",
    cardId: "card-1",
    checklistItemId: null,
    listId: "list-1",
    boardId: "board-1",
    workspaceId: "workspace-1",
    reason: "watching",
    readAt: null,
    createdAt: localAt(2026, 5, 21, 10),
    activity: null,
    actorName: "Ada",
    actorAvatarUrl: null,
    cardTitle: "Ship tests",
    cardKey: "WORK-1",
    organisationKey: "0123456789ABCDEF",
    cardCompletedAt: null,
    cardArchivedAt: null,
    cardDueDateLocalDate: null,
    cardDueDateSlot: null,
    cardDueDateTimezone: null,
    checklistItemText: null,
    checklistItemDueDateLocalDate: null,
    checklistItemDueDateSlot: null,
    checklistItemDueDateTimezone: null,
    viewerRole: "editor",
    listName: "Todo",
    listColor: null,
    listIcon: null,
    boardName: "Board",
    boardIcon: null,
    boardIconColor: null,
    workspaceName: "Workspace",
    workspaceIcon: null,
    workspaceAccentColor: null,
    orgName: "Kanera",
    orgLogoUrl: null,
    attachment: null,
    commentBody: null,
    viewerThumbsUp: false,
    ...overrides,
  } as NotificationRow;
}

const summarise = (n: NotificationRow): ActivityChangeSummary => ({ icon: "ti ti-history", text: `summary-${n.id}` });

const ids = (row: { entries: { notification: NotificationRow }[] }) => row.entries.map((entry) => entry.notification.id);

/** Newest first, the order the panel hands to buildCardRows. */
function history(rows: NotificationRow[]) {
  return buildCardRows(rows, summarise, byCardAndDay);
}

function inbox(rows: NotificationRow[]) {
  return buildCardRows(rows, summarise, byCard);
}

const system = { entityType: "card", action: "inProgress:tooLong", payload: { alertDays: 7 }, actorKind: "system", actorId: null } as unknown as NotificationRow["activity"];
const person = { entityType: "card", action: "commented", payload: {}, actorKind: "user", actorId: "user-2" } as unknown as NotificationRow["activity"];

describe("notificationSection", () => {
  it("files clock-driven reasons and anything Kanera raised under its own name as reminders", () => {
    expect(notificationSection(row({ id: "a", reason: "overdue" }))).toBe("kanera");
    expect(notificationSection(row({ id: "b", reason: "checklist_item_overdue" }))).toBe("kanera");
    expect(notificationSection(row({ id: "c", reason: "reminder" }))).toBe("kanera");
    // There is no "in progress too long" reason: the flag reaches watchers as a system activity.
    expect(notificationSection(row({ id: "d", reason: "watching", activity: system }))).toBe("kanera");
  });

  it("files everything a person did under people, whatever the reason", () => {
    for (const reason of ["mentioned", "assigned", "reacted", "watching", "dependency", "board_member_left"] as const) {
      expect(notificationSection(row({ id: reason, reason, activity: person }))).toBe("people");
    }
  });
});

describe("buildCardRows by card (the Unread inbox)", () => {
  it("joins every unread update on a card into one row, across days, at the newest row's position", () => {
    const rows = inbox([
      row({ id: "a2", cardId: "card-a", createdAt: localAt(2026, 5, 22, 9) }),
      row({ id: "b1", cardId: "card-b", createdAt: localAt(2026, 5, 21, 15) }),
      row({ id: "a1", cardId: "card-a", createdAt: localAt(2026, 5, 18, 14) }),
    ]);

    expect(rows.map(ids)).toEqual([["a2", "a1"], ["b1"]]);
    expect(rows[0]!.unreadIds).toEqual(["a2", "a1"]);
    // Summaries are precomputed here, not left to the template.
    expect(rows[0]!.entries.map((entry) => entry.summary.text)).toEqual(["summary-a2", "summary-a1"]);
  });

  it("puts a card a person touched under people, led by that person's update even when a nudge is newer", () => {
    const [card] = inbox([
      row({ id: "overdue", reason: "overdue", createdAt: localAt(2026, 5, 22, 9) }),
      row({ id: "comment", reason: "watching", activity: person, createdAt: localAt(2026, 5, 21, 15) }),
    ]);

    expect(card!.section).toBe("people");
    expect(card!.head.id).toBe("comment");
    expect(card!.summary.text).toBe("summary-comment");
    expect(ids(card!)).toEqual(["overdue", "comment"]);
  });

  it("leads a reminders-only card with its newest nudge", () => {
    const [card] = inbox([
      row({ id: "overdue", reason: "overdue", createdAt: localAt(2026, 5, 22, 9) }),
      row({ id: "stale", reason: "watching", activity: system, createdAt: localAt(2026, 5, 8, 9) }),
    ]);

    expect(card!.section).toBe("kanera");
    expect(card!.head.id).toBe("overdue");
  });

  it("keeps card-less rows on their own", () => {
    const rows = inbox([
      row({ id: "left-1", cardId: null, reason: "board_member_left", createdAt: localAt(2026, 5, 21, 15) }),
      row({ id: "left-2", cardId: null, reason: "board_member_left", createdAt: localAt(2026, 5, 21, 14) }),
    ]);

    expect(rows.map(ids)).toEqual([["left-1"], ["left-2"]]);
    expect(rows[0]!.key).not.toBe(rows[1]!.key);
  });
});

describe("buildCardRows by card and day (the history tabs)", () => {
  it("starts a fresh row when the same card's activity crosses local midnight", () => {
    const rows = history([
      row({ id: "today-late", createdAt: localAt(2026, 5, 22, 0, 30) }),
      row({ id: "today-early", createdAt: localAt(2026, 5, 22, 0, 5) }),
      row({ id: "yesterday-b", createdAt: localAt(2026, 5, 21, 23, 50) }),
      row({ id: "yesterday-a", createdAt: localAt(2026, 5, 21, 23, 10) }),
    ]);

    expect(rows.map(ids)).toEqual([["today-late", "today-early"], ["yesterday-b", "yesterday-a"]]);
    expect(rows[0]!.key).not.toBe(rows[1]!.key);
  });

  it("keeps read rows individual even when the card has unread updates that day", () => {
    const rows = history([
      row({ id: "unread-b", createdAt: localAt(2026, 5, 21, 14) }),
      row({ id: "read", createdAt: localAt(2026, 5, 21, 13), readAt: localAt(2026, 5, 21, 13, 5) }),
      row({ id: "unread-a", createdAt: localAt(2026, 5, 21, 12) }),
    ]);

    expect(rows.map(ids)).toEqual([["unread-b", "unread-a"], ["read"]]);
    expect(rows[1]!.unreadIds).toEqual([]);
  });

  it("keeps recency order between rows for interleaved cards", () => {
    const rows = history([
      row({ id: "a2", cardId: "card-a", createdAt: localAt(2026, 5, 21, 16) }),
      row({ id: "b2", cardId: "card-b", createdAt: localAt(2026, 5, 21, 15) }),
      row({ id: "a1", cardId: "card-a", createdAt: localAt(2026, 5, 21, 14) }),
      row({ id: "b1", cardId: "card-b", createdAt: localAt(2026, 5, 21, 13) }),
    ]);

    expect(rows.map((card) => card.head.id)).toEqual(["a2", "b2"]);
    expect(rows.map(ids)).toEqual([["a2", "a1"], ["b2", "b1"]]);
  });
});
