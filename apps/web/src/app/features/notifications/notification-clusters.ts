import type { ActivityChangeSummary } from "@kanera/shared/activity-summary";
import type { NotificationRow } from "@kanera/shared/dto";
import { localDateKey } from "../../shared/day-key.util";

// The summary shape is shared with the API, which reuses the same summariser to build
// watched-activity push bodies. Re-exported so drawer consumers keep importing it from here.
export type { ActivityChangeSummary };

/**
 * Which half of the Unread inbox a notification belongs to. The question is only "did a person do
 * this, or did time (or Kanera itself) do it?": people's notifications always lead, and Kanera's
 * own nudges sit below them as reminders.
 */
export type InboxSection = "people" | "kanera";

/**
 * `reminder`, `overdue` and `checklist_item_overdue` have no actor at all; they exist because a clock
 * passed. Anything else Kanera writes under its own name ("flagged this card as in progress for
 * more than 7 days", a scheduling conflict, an automation) carries the `system` actor kind. There is
 * no dedicated "in progress too long" reason: that flag is a `system` activity, so the actor check
 * is what files it here.
 */
export function notificationSection(row: NotificationRow): InboxSection {
  if (row.reason === "reminder" || row.reason === "overdue" || row.reason === "checklist_item_overdue") return "kanera";
  return row.activity?.actorKind === "system" ? "kanera" : "people";
}

export interface NotificationClusterEntry {
  notification: NotificationRow;
  /**
   * Summarised once, here, rather than in the template: the entry line renders the icon, text and
   * value separately, so a template-side `changeSummary(n)` would re-run the ~130-line switch three
   * times per entry on every change-detection pass. Same rationale as `CardFeedView` in the card
   * activity feed.
   */
  summary: ActivityChangeSummary;
}

/**
 * One rendered row in the drawer: everything currently grouped about one card. A notification that
 * joins nothing is a row with a single entry, so the template has one row shape, not two.
 */
export interface NotificationCardRow {
  key: string;
  /**
   * The entry the row leads with: the newest one from the row's own section, so a card that sits
   * under "From people" because someone commented leads with that comment rather than with an
   * overdue nudge that happened to arrive later. Supplies the card, board and organisation context.
   */
  head: NotificationRow;
  /** `head`'s precomputed summary. */
  summary: ActivityChangeSummary;
  /** Every grouped notification, newest first, `head` included. */
  entries: NotificationClusterEntry[];
  /**
   * The unread ids among `entries`. Opening the card, Mark read and Snooze all clear exactly these
   * in one request, so a reader never clears one update of a card and leaves the rest.
   */
  unreadIds: string[];
  /** People if any entry came from a person: a person's update outranks Kanera's nudge on the same card. */
  section: InboxSection;
}

/**
 * Decides which rows share a row in the drawer: rows with the same non-null key join; a null key
 * always renders alone.
 */
export type NotificationBucketKey = (row: NotificationRow) => string | null;

/**
 * The Unread inbox: one row per card, however many days its unread updates span, so the inbox reads
 * as a list of cards to deal with and its count can match the bell's (which counts cards). Read rows
 * and card-less rows (a person leaving a board) never join.
 */
export const byCard: NotificationBucketKey = (row) => (row.readAt || !row.cardId ? null : row.cardId);

/**
 * The history tabs (All, Mentions, Agent): unread updates on one card on one local day join, and read
 * rows stay individual, because those tabs are a timeline and their day bands must not swallow a
 * week of activity into the band of its newest member. Local day, never UTC: an evening notification
 * stays on the day the reader lived through, the same boundary the drawer's day bands use.
 */
export const byCardAndDay: NotificationBucketKey = (row) =>
  row.readAt || !row.cardId ? null : `${row.cardId}|${localDateKey(new Date(row.createdAt as unknown as string))}`;

/**
 * Projects a newest-first notification stream onto rendered rows. Each row takes the stream position
 * of its newest member, so relative ordering by recency survives while older members are pulled up
 * out of the flat list.
 *
 * Input must already be sorted newest first (the panel sorts before grouping).
 */
export function buildCardRows(
  rows: readonly NotificationRow[],
  summarise: (row: NotificationRow) => ActivityChangeSummary,
  bucketKey: NotificationBucketKey,
): NotificationCardRow[] {
  const slots: { key: string; rows: NotificationRow[] }[] = [];
  const byKey = new Map<string, NotificationRow[]>();

  for (const row of rows) {
    const key = bucketKey(row);
    const existing = key === null ? undefined : byKey.get(key);
    if (existing) {
      existing.push(row);
      continue;
    }
    const members = [row];
    if (key !== null) byKey.set(key, members);
    slots.push({ key: key === null ? `row:${row.id}` : `card:${key}`, rows: members });
  }

  return slots.map(({ key, rows: members }) => {
    const entries = members.map((notification) => ({ notification, summary: summarise(notification) }));
    const section: InboxSection = members.some((row) => notificationSection(row) === "people") ? "people" : "kanera";
    const lead = entries.find((entry) => notificationSection(entry.notification) === section) ?? entries[0]!;
    return {
      key,
      head: lead.notification,
      summary: lead.summary,
      entries,
      unreadIds: members.filter((row) => !row.readAt).map((row) => row.id),
      section,
    };
  });
}
