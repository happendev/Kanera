import { CdkTrapFocus } from "@angular/cdk/a11y";
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, input } from "@angular/core";
import { Router, RouterLink } from "@angular/router";
import { ApiClient } from "../../core/api/api.client";
import { MyPrioritiesService } from "../../core/priorities/my-priorities.service";
import { AnchoredPickerPopover } from "../../shared/anchored-picker.popover";
import { CardKeyDisplayService } from "../../shared/card-key-display.service";
import { BodyScrollLockService } from "../../shared/body-scroll-lock.service";
import { EmptyStateComponent } from "../../shared/empty-state.component";
import { priorityAddGroups } from "../../shared/priority-queue/priority-add-cards";
import { PriorityQueueComponent, type PriorityDatesMoved } from "../../shared/priority-queue/priority-queue.component";
import { TooltipDirective } from "../../shared/tooltip.directive";
import { UpNextSceneComponent } from "./up-next-scene.component";
import { isDueSoon, isOverdue } from "../board/due-date.util";
import { icu } from "../../core/i18n/icu";

/** How long the close animation runs; the drawer unmounts after it. Matches the notifications drawer. */
const CLOSE_ANIMATION_MS = 110;

/**
 * "Up next" as shell chrome: the viewer's own priority queue, one click from any page.
 *
 * Sits beside the notifications bell and behaves like it — a fixed circular trigger with a count
 * badge, a right-hand drawer with a backdrop, escape to close, and no stale data offline. The two
 * are the app's only always-reachable personal surfaces, so they deliberately share a shape: one is
 * "what happened", this is "what's next".
 *
 * It owns no queue state. Everything comes from `MyPrioritiesService`, which the My Cards dock and
 * Home's block also read, so a reorder made here is already correct on those surfaces the moment it
 * settles — there is no second copy to converge.
 */
@Component({
  selector: "k-my-priorities-panel",
  standalone: true,
  imports: [AnchoredPickerPopover, CdkTrapFocus, EmptyStateComponent, PriorityQueueComponent, RouterLink, TooltipDirective, UpNextSceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(document:keydown.escape)": "onEscape()" },
  templateUrl: "./my-priorities-panel.component.html",
  styleUrl: "./my-priorities-panel.component.scss",
})
export class MyPrioritiesPanelComponent {
  private readonly priorities = inject(MyPrioritiesService);
  private readonly router = inject(Router);
  private readonly bodyScrollLock = inject(BodyScrollLockService);
  private readonly api = inject(ApiClient);
  private readonly showCardKeys = inject(CardKeyDisplayService).showCardKeys;

  readonly open = signal(false);
  /**
   * True when the shell renders this panel's trigger in its sidebar utility row. The panel then
   * paints no fixed button of its own; the shell calls toggle() directly.
   */
  readonly embedded = input(false);

  readonly closing = signal(false);
  /** One clock reading shared by the strip and every row for the whole open drawer session. */
  readonly dueReferenceTime = signal(Date.now());

  readonly queue = this.priorities.queue;
  readonly items = this.priorities.items;
  readonly totalCount = this.priorities.totalCount;
  readonly loading = this.priorities.loading;
  readonly loadError = this.priorities.loadError;
  readonly online = this.priorities.online;
  readonly canEdit = this.priorities.canEdit;
  readonly offlineMessage = this.priorities.offlineMessage;
  readonly addableCards = this.priorities.addableCards;
  readonly addCandidatesLoading = this.priorities.addCandidatesLoading;
  readonly addCandidatesLoadError = this.priorities.addCandidatesLoadError;
  readonly changedSinceSeen = this.priorities.changedSinceSeen;

  readonly triggerLabel = computed(() => {
    const count = this.totalCount();
    return count > 0
      ? icu($localize`:Up next trigger button label with its queued card count:Up next ({count, plural, one {# card} other {# cards}})`, { count })
      : $localize`:Name of the personal priority queue drawer:Up next`;
  });

  /** Errors from drawer gestures render inside the drawer, above the row that failed. */
  readonly actionError = signal<string | null>(null);

  /** Nothing queued, but there is work that could be — the one case worth a "here's how" nudge. */
  readonly showEmptyWithWork = computed(
    () => this.canEdit() && this.items().length === 0 && this.addableCards().length > 0,
  );
  /** The first load, before anything has ever arrived: loading, not an empty state. */
  readonly showInitialLoading = computed(() => this.loading() && this.queue() === null);
  readonly showRows = computed(() => this.items().length > 0);

  /** "5 cards · 4 overdue" beside the title: the size of the queue and how much of it is late. */
  readonly headerSummary = computed(() => {
    const total = this.totalCount();
    if (total === 0) return null;
    const cards = icu($localize`:Up next header, how many cards are queued:{count, plural, one {# card} other {# cards}}`, { count: total });
    const overdue = this.duePressure()?.overdue ?? 0;
    return overdue
      ? { cards, overdue: icu($localize`:Up next header, how many queued cards are overdue:{count, plural, other {# overdue}}`, { count: overdue }) }
      : { cards, overdue: null };
  });

  /** The header's "+": the same picker the queue's own Add card button opens. */
  readonly addOpen = signal(false);
  readonly addGroups = computed(() => priorityAddGroups(this.addableCards(), { showCardKeys: this.showCardKeys() }));

  onAddPicked(cardId: string): void {
    this.addOpen.set(false);
    this.onAdded({ cardId, beforeId: null });
  }

  /**
   * How much of the queue is under time pressure, for the strip above the rows. The queue is an
   * order — that is the point — but an overdue card at rank 12 is below the fold with nothing saying
   * so, and this is the one fact worth stating before the reader scrolls.
   *
   * Counted with *exactly* the two predicates the rows colour their due chips with, so "2 overdue"
   * is the number of red chips below it and the strip is arithmetically verifiable. Deliberately not
   * the app's `today` bucket vocabulary: that bucket is a calendar-day comparison, while these chips
   * follow the slot-*instant* rule, so a card due today at `morning` read at 14:00 is red and
   * "today" at the same time. A header saying "3 due today" over a red row would be provably wrong.
   *
   * No clock ticker, deliberately. Ticking *this* alone would be worse than not ticking at all: it
   * would flip a card to "overdue" while the chip beneath it stayed amber, because `dueOverdue` on
   * the row is a template method re-evaluated only on change detection. Consistent staleness beats
   * inconsistent freshness, and the drawer recomputes on open, on reconnect, on every snapshot and
   * after every gesture. If it ever needs to be live, the fix is a shared `dueClockTick` signal in
   * `due-date.util.ts` that both this and the row read — not a timer here.
   *
   * `null` when both are zero so the template gates on one check.
   */
  readonly duePressure = computed<{ overdue: number; dueSoon: number } | null>(() => {
    const now = new Date(this.dueReferenceTime());
    let overdue = 0;
    let dueSoon = 0;
    for (const item of this.items()) {
      const card = item.card;
      // A redacted entry discloses nothing to count, and a completed or archived card carries no due
      // pressure — the same guard the row's own chip applies.
      if (!card || card.completedAt || card.archivedAt) continue;
      const localDate = card.dueDateLocalDate ?? null;
      const slot = card.dueDateSlot ?? null;
      const timezone = card.dueDateTimezone ?? null;
      // Disjoint by construction (overdue is `now >= due`, due-soon is `now < due`), so no card is
      // counted twice.
      if (isOverdue(localDate, slot, timezone, now)) overdue += 1;
      else if (isDueSoon(localDate, slot, timezone, now)) dueSoon += 1;
    }
    return overdue === 0 && dueSoon === 0 ? null : { overdue, dueSoon };
  });

  private drawerWasOffline = false;

  constructor() {
    // The shell mounts this once, so this is also where the app-wide queue starts listening.
    this.priorities.initialise();
    effect((onCleanup) => {
      if (!this.open()) return;
      onCleanup(this.bodyScrollLock.acquire());
    });
    // Reconnecting with the drawer open must repaint it, not leave an offline notice over live data.
    effect(() => {
      if (!this.open()) {
        this.drawerWasOffline = false;
        return;
      }
      if (!this.online()) {
        this.drawerWasOffline = true;
        return;
      }
      if (this.drawerWasOffline) {
        this.drawerWasOffline = false;
        void this.priorities.refresh();
        void this.priorities.loadAddCandidates();
      }
    });
    // Continuously while open, not just on toggle: a change that lands under an open drawer has been
    // seen, and must not pulse the trigger the moment it closes.
    effect(() => {
      if (!this.open()) return;
      // Read the items so this re-runs as the queue changes.
      this.items();
      this.priorities.markSeen();
    });
  }

  /** Where focus came from when the drawer opened, so closing hands it back rather than to <body>. */
  private returnFocusTo: HTMLElement | null = null;

  toggle(): void {
    if (this.open()) {
      this.close();
      return;
    }
    this.returnFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.actionError.set(null);
    this.closing.set(false);
    // A computed cannot observe wall-clock time. Refresh this dependency explicitly on each open so
    // a cached pressure summary and the newly-rendered row classes always evaluate the same instant.
    this.dueReferenceTime.set(Date.now());
    this.open.set(true);
    void this.priorities.refresh();
    // The candidate pool is two requests nobody who never opens this drawer should pay for.
    void this.priorities.loadAddCandidates();
  }

  close(): void {
    if (!this.open() || this.closing()) return;
    this.closing.set(true);
    setTimeout(() => {
      this.open.set(false);
      this.closing.set(false);
      // The focus trap leaves focus on a now-removed node, so the browser drops it on <body> and the
      // next Tab starts from the top of the page. Hand it back to the opener when nothing else has
      // taken it in the meantime (opening a card, for instance, moves focus on purpose).
      const target = this.returnFocusTo;
      this.returnFocusTo = null;
      if (target?.isConnected && (document.activeElement === document.body || document.activeElement === null)) {
        target.focus({ preventScroll: true });
      }
    }, CLOSE_ANIMATION_MS);
  }

  onEscape(): void {
    if (this.open()) this.close();
  }

  retry(): void {
    void this.priorities.refresh();
    void this.priorities.loadAddCandidates();
  }

  retryCandidates(): void {
    void this.priorities.loadAddCandidates();
  }

  /**
   * Open the card behind a row. Routed as `/b/:boardId/c/:cardId` with the shareable `/o/…/c/KEY`
   * form as the displayed URL — the same pattern Home and the notifications drawer use, so a card
   * opened from anywhere has one address.
   */
  openCard(event: { cardId: string; boardId: string; event: MouseEvent }): void {
    const browserUrl = this.priorities.cardBrowserUrl(event.cardId);
    // Middle-click and ⌘/Ctrl-click keep their new-tab meaning, as on every card surface — and the
    // drawer stays open, because the reader is collecting tabs rather than leaving.
    const wantsNewTab = event.event.button === 1 || event.event.metaKey || event.event.ctrlKey;
    if (wantsNewTab && browserUrl) {
      window.open(browserUrl, "_blank", "noopener");
      return;
    }
    this.close();
    void this.router.navigate(["/b", event.boardId, "c", event.cardId], {
      ...(browserUrl ? { browserUrl } : {}),
    });
  }

  onReordered(event: { priorityId: string; afterId?: string | null; beforeId?: string | null }): void {
    this.actionError.set(null);
    const { priorityId, ...anchor } = event;
    void this.priorities.movePriority(priorityId, anchor).catch(() => {
      this.actionError.set($localize`We couldn’t reorder that card. Its previous position has been restored.`);
    });
  }

  /** A selection moved as one. Awaited step by step: each step anchors on the one before it. */
  onReorderedMany(steps: { priorityId: string; afterId?: string | null; beforeId?: string | null }[]): void {
    this.actionError.set(null);
    void (async () => {
      for (const { priorityId, ...anchor } of steps) await this.priorities.movePriority(priorityId, anchor);
    })().catch(() => {
      this.actionError.set($localize`We couldn’t move every selected Up next card. Cards already moved were kept.`);
    });
  }

  onRemoved(event: { priorityId: string }): void {
    this.actionError.set(null);
    void this.priorities.removePriority(event.priorityId).catch(() => {
      this.actionError.set($localize`We couldn’t remove that card from Up next. It has been put back.`);
    });
  }

  onAdded(event: { cardId: string; afterId?: string | null; beforeId?: string | null }): void {
    this.actionError.set(null);
    const { cardId, ...anchor } = event;
    void this.priorities.addPriority(cardId, anchor).catch(() => {
      this.actionError.set($localize`We couldn’t add that card to Up next. Nothing has changed.`);
    });
  }

  onCompleted(event: { cardId: string; completed: boolean }): void {
    this.actionError.set(null);
    void this.priorities.setCardCompleted(event.cardId, event.completed).catch(() => {
      this.actionError.set($localize`We couldn’t update that card. Nothing has changed.`);
    });
  }

  /**
   * Move date on the now card, or Reschedule on the overdue banner. One card goes through the card
   * patch; several go through each board's bulk due-date route, since a queue spans boards. The
   * queue then reloads, because a card's due date reaches the queue through its card events and the
   * drawer should not wait on the echo to stop calling the card late.
   */
  async onDatesMoved(event: PriorityDatesMoved): Promise<void> {
    this.actionError.set(null);
    const body = { dueDateLocalDate: event.dueDateLocalDate || null, dueDateSlot: event.dueDateLocalDate ? event.dueDateSlot : null };
    try {
      if (event.cards.length === 1) {
        await this.api.patch(`/cards/${event.cards[0]!.id}`, body);
      } else {
        const byBoard = new Map<string, string[]>();
        for (const card of event.cards) byBoard.set(card.boardId, [...(byBoard.get(card.boardId) ?? []), card.id]);
        await Promise.all([...byBoard].map(([boardId, cardIds]) => this.api.patch(`/boards/${boardId}/cards/bulk/due-date`, { cardIds, ...body })));
      }
    } catch {
      this.actionError.set(icu($localize`:Up next error after a due date change failed:{count, plural, one {We couldn’t change that card’s due date.} other {We couldn’t change some of those due dates.}}`, { count: event.cards.length }));
    }
    void this.priorities.refresh();
  }
}
