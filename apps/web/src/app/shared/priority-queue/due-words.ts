import { icu } from "../../core/i18n/icu";
import { dueDateTimestamp, formatDueDate, isDueSoon, isOverdue, type DueDateSlot } from "../../features/board/due-date.util";

const DAY_MS = 24 * 60 * 60 * 1000;

type DueCard = {
  dueDateLocalDate?: string | null;
  dueDateSlot?: DueDateSlot | null;
  dueDateTimezone?: string | null;
  completedAt?: Date | string | null;
  archivedAt?: Date | string | null;
};

/**
 * A due date said in words rather than as a coloured date chip: "10d late", "Due 14 Dec".
 *
 * Two dates side by side, one red and one grey, read alike at a glance; "10d late" says both that
 * the card is late and by how much, which is what ordering a queue or a teammate's work turns on.
 * Shared by the Up next surfaces and Team Cards' lanes so a late card is described the same way
 * wherever it is ranked. The tone uses the same slot-instant predicates as every due chip.
 */
export type DueWords = {
  tone: "overdue" | "soon" | "muted";
  /** Compact, for a row's trailing column: "10d late", "Late today", "Due 14 Dec". */
  short: string;
  /** Spelled out, for a focus card: "10 days late". Same as `short` for a card not yet due. */
  long: string;
  /** Whole days past the due instant; 0 for a card due within the last day or not yet due. */
  daysLate: number;
};

export function dueWords(card: DueCard, now: Date = new Date()): DueWords | null {
  const { dueDateLocalDate: date, dueDateSlot: slot, dueDateTimezone: zone } = card;
  if (!date) return null;
  // Completed and archived cards carry no due pressure, the same guard the queue's own chip applies.
  const done = !!card.completedAt || !!card.archivedAt;
  if (!done && isOverdue(date, slot, zone, now)) {
    const dueAt = dueDateTimestamp(date, slot, zone) ?? now.getTime();
    const count = Math.max(0, Math.floor((now.getTime() - dueAt) / DAY_MS));
    return {
      tone: "overdue",
      short: icu($localize`:Compact lateness of a card past its due date, e.g. 10d late:{count, plural, =0 {Late today} other {#d late}}`, { count }),
      long: icu($localize`:Lateness of a card past its due date:{count, plural, =0 {Late today} one {# day late} other {# days late}}`, { count }),
      daysLate: count,
    };
  }
  const text = $localize`:A card's due date, e.g. Due 14 Dec:Due ${formatDueDate(date, slot, zone)}:date:`;
  return { tone: !done && isDueSoon(date, slot, zone, now) ? "soon" : "muted", short: text, long: text, daysLate: 0 };
}
