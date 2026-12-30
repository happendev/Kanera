import type { dto } from "@kanera/shared";
import type { CardRecurrenceRule } from "@kanera/shared/recurrence";
import { ACTIVITY_ACTION, cardRecurrenceRuns, cardRecurrences, cards, lists, type ActivityEvent, type CardRecurrenceSeries } from "@kanera/shared/schema";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import type { AuthClaims } from "../../auth/plugin.js";
import { db, type TxOnly } from "../../db.js";
import { assertCardAccess } from "../../lib/access.js";
import { recordActivity } from "../../lib/activity.js";
import { assertCardActive } from "../../lib/card-guards.js";
import { laterDate, publishedRecurrence, publishOnCard, seriesStateAfter } from "../../lib/card-recurrence.js";
import { lockWorkspaceRelations } from "../../lib/card-relations.js";
import { localDateInTimezone } from "../../lib/due-date.js";
import { AppError, badRequest, notFound } from "../../lib/errors.js";
import { assertRepeatingCardLimit } from "../../lib/tier-limits.js";
import { absoluteCardUrl } from "../../lib/wire-card.js";
import { actorTimezone } from "./route-support.js";

type Card = typeof cards.$inferSelect;
type CardAccessContext = Awaited<ReturnType<typeof assertCardAccess>>;

const RUN_HISTORY_LIMIT = 20;

/** The card and its series, locked in the order every other writer uses: graph, card, series. */
async function lockCardSeries(tx: TxOnly, card: Card): Promise<{ card: Card; series: CardRecurrenceSeries | null }> {
  await lockWorkspaceRelations(tx, card.workspaceId);
  const [locked] = await tx.select().from(cards).where(eq(cards.id, card.id)).for("update");
  if (!locked || locked.boardId !== card.boardId) throw notFound();
  assertCardActive(locked);
  const [series] = await tx.select().from(cardRecurrences).where(eq(cardRecurrences.currentCardId, card.id)).for("update");
  return { card: locked, series: series ?? null };
}

/**
 * Sets the whole repeat rule of a card. On an earlier card of a series this starts a series of its own:
 * the rule there moved on with the latest card.
 */
export async function setCardRecurrence({ auth, card: loaded, ctx, body }: {
  auth: AuthClaims;
  card: Card;
  ctx: CardAccessContext;
  body: dto.SetCardRecurrenceBody;
}): Promise<{ card: Card; activity: ActivityEvent }> {
  const timezone = await actorTimezone(auth.sub);
  return db.transaction(async (tx) => {
    const { card, series } = await lockCardSeries(tx, loaded);
    const now = new Date();
    const today = localDateInTimezone(now, timezone);
    const listId = body.listId ?? series?.rule.listId ?? card.listId;
    // A rule kept from before may name a list archived since; the worker falls back for that one.
    if (listId !== card.listId && listId !== series?.rule.listId) {
      const [list] = await tx.select({ id: lists.id }).from(lists).where(and(eq(lists.id, listId), eq(lists.workspaceId, ctx.workspaceId), isNull(lists.archivedAt))).limit(1);
      if (!list) throw badRequest("list is not in this workspace");
    }
    if (!series || series.stoppedReason) await assertRepeatingCardLimit(ctx.clientId, { excludeCardId: card.id }, tx);

    // "Every 2 weeks" keeps its rhythm while other parts of the rule are edited.
    const keepsPhase = series
      && series.rule.pattern.frequency === body.pattern.frequency
      && series.rule.pattern.interval === body.pattern.interval;
    const rule: CardRecurrenceRule = {
      ...(body.mode === "completion" ? { mode: body.mode, pattern: body.pattern } : { mode: body.mode, pattern: body.pattern }),
      workingDaysOnly: body.workingDaysOnly,
      ends: body.ends,
      skipIfOpen: body.skipIfOpen,
      listId,
      timezone,
      startsOn: keepsPhase ? series.rule.startsOn : card.dueDateLocalDate ?? card.startDateLocalDate ?? today,
    };
    // A rule set again after it ran out counts from zero; otherwise "after 5" could never restart.
    const created = series && series.stoppedReason !== "ended" ? series.occurrencesCreated : 0;
    // The current card stands for its own date, and dates already past are never caught up when a rule is set.
    const lastDate = laterDate(card.dueDateLocalDate ?? card.startDateLocalDate, series?.lastDate ?? null, today);
    const state = seriesStateAfter({ rule, card, lastDate, created, now });
    if (state.stoppedReason) throw badRequest("the rule ends before it would create a card");

    const values = { rule, ...state, occurrencesCreated: created, updatedAt: now };
    if (series) await tx.update(cardRecurrences).set(values).where(eq(cardRecurrences.id, series.id));
    else await tx.insert(cardRecurrences).values({ ...values, currentCardId: card.id, createdById: auth.sub });
    const published = publishedRecurrence({ rule, nextDate: state.nextDate, stoppedReason: null });
    const updated = await publishOnCard(tx, card.id, published, now);
    const activity = await recordActivity(tx, {
      boardId: card.boardId,
      workspaceId: ctx.workspaceId,
      actorId: auth.sub,
      entityType: "card",
      entityId: card.id,
      action: ACTIVITY_ACTION.RECURRENCE_SET,
      payload: { fromValue: card.recurrence, toValue: published },
    });
    return { card: updated, activity };
  });
}

/** Removes a card's rule and its history. Clearing a card that has no rule of its own changes nothing. */
export async function clearCardRecurrence({ auth, card: loaded, ctx }: { auth: AuthClaims; card: Card; ctx: CardAccessContext }): Promise<{ card: Card; activity: ActivityEvent | null }> {
  return db.transaction(async (tx) => {
    const { card, series } = await lockCardSeries(tx, loaded);
    if (!series) return { card, activity: null };
    await tx.delete(cardRecurrences).where(eq(cardRecurrences.id, series.id));
    const updated = await publishOnCard(tx, card.id, null, new Date());
    const activity = await recordActivity(tx, {
      boardId: card.boardId,
      workspaceId: ctx.workspaceId,
      actorId: auth.sub,
      entityType: "card",
      entityId: card.id,
      action: ACTIVITY_ACTION.RECURRENCE_CLEARED,
      payload: { fromValue: card.recurrence },
    });
    return { card: updated, activity };
  });
}

/** A card's series and its history, found from the current card or any earlier one. */
export async function getCardRecurrence({ auth, card }: { auth: AuthClaims; card: Card }): Promise<dto.CardRecurrenceDetail> {
  const none: dto.CardRecurrenceDetail = { recurrence: null, currentCard: null, runs: [] };
  const series = await findSeries(card.id);
  if (!series) return none;
  let currentCard: dto.CardRecurrenceDetail["currentCard"] = null;
  if (series.currentCardId !== card.id) {
    const [current] = await db.select().from(cards).where(eq(cards.id, series.currentCardId)).limit(1);
    if (!current) return none;
    try {
      // The series may have moved to a board this reader cannot open.
      await assertCardAccess(auth, current);
    } catch (error) {
      if (error instanceof AppError) return none;
      throw error;
    }
    currentCard = cardRef(current);
  }
  const runs = await db
    .select({ run: cardRecurrenceRuns, card: { id: cards.id, key: cards.key, organisationKey: cards.organisationKey } })
    .from(cardRecurrenceRuns)
    .leftJoin(cards, eq(cards.id, cardRecurrenceRuns.cardId))
    .where(eq(cardRecurrenceRuns.recurrenceId, series.id))
    .orderBy(desc(cardRecurrenceRuns.occurrenceDate))
    .limit(RUN_HISTORY_LIMIT);
  return {
    recurrence: { ...series.rule, nextDate: series.nextDate, created: series.occurrencesCreated, stopped: series.stoppedReason },
    currentCard,
    runs: runs.map(({ run, card: made }) => ({
      date: run.occurrenceDate,
      status: run.status,
      reason: run.reason,
      card: made && cardRef(made),
      createdAt: run.createdAt.toISOString(),
    })),
  };
}

async function findSeries(cardId: string): Promise<CardRecurrenceSeries | null> {
  const [own] = await db.select().from(cardRecurrences).where(eq(cardRecurrences.currentCardId, cardId)).limit(1);
  if (own) return own;
  const [earlier] = await db
    .select({ series: cardRecurrences })
    .from(cardRecurrenceRuns)
    .innerJoin(cardRecurrences, eq(cardRecurrences.id, cardRecurrenceRuns.recurrenceId))
    .where(and(eq(cardRecurrenceRuns.status, "created"), or(eq(cardRecurrenceRuns.sourceCardId, cardId), eq(cardRecurrenceRuns.cardId, cardId))))
    .orderBy(desc(cardRecurrenceRuns.createdAt))
    .limit(1);
  return earlier?.series ?? null;
}

function cardRef(card: Pick<Card, "id" | "key" | "organisationKey">) {
  return { id: card.id, key: card.key, url: absoluteCardUrl(card.organisationKey, card.key) };
}
