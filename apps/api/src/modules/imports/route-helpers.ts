import { users, type ImportSourceName } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { db } from "../../db.js";
import { accountLocale } from "../../lib/i18n/request-locale.js";
import { env } from "../../env.js";
import { userAcceptsEmail } from "../../lib/lifecycle-emails.js";
import { evaluateWorkspaceAnalyticsMilestones } from "../../lib/analytics-milestones.js";
import { ANALYTICS_EVENT_VERSION, productAnalytics } from "../../lib/product-analytics.js";
import { emitManyToBoard, emitToBoardAudience, emitToWorkspace, type BoardEvent } from "../../realtime/emit.js";
import type { TrelloImportResult } from "./importer.js";
import type { KaneraBoardImportResult } from "./kanera-importer.js";

type ImportResult = TrelloImportResult | KaneraBoardImportResult;

async function emitImportResult(result: ImportResult, workspaceId: string, targetBoardId: string | null): Promise<void> {
  // Import replay publishes parents before dependent cards so durable webhook/outbox consumers can
  // rebuild a board without observing child rows before their workspace-scoped configuration.
  if (!targetBoardId) {
    await emitToBoardAudience(result.board.id, "board:created", { workspaceId, board: result.board }, { workspaceId });
  }
  for (const list of result.createdLists) await emitToWorkspace(workspaceId, "list:created", { workspaceId, list });
  for (const cardLabel of result.createdLabels) await emitToWorkspace(workspaceId, "cardLabel:created", { workspaceId, cardLabel });
  for (const customField of result.createdCustomFields) await emitToWorkspace(workspaceId, "customField:created", { workspaceId, customField });
  // A board's worth of events at once: published as one ordered run rather than one at a time.
  const boardId = result.board.id;
  const events: BoardEvent[] = [];
  for (const card of result.events.cardsCreated) events.push({ event: "card:created", payload: { boardId, card } });
  for (const { cardId, labelIds } of result.events.labelsSet) events.push({ event: "card:labels:set", payload: { boardId, cardId, labelIds } });
  for (const { cardId, assigneeIds } of result.events.assigneesSet) events.push({ event: "card:assignees:set", payload: { boardId, cardId, assigneeIds } });
  for (const value of result.events.customFieldValuesSet) events.push({ event: "card:customFieldValue:set", payload: { boardId, ...value } });
  for (const { cardId, checklist } of result.events.checklistsCreated) events.push({ event: "card:checklist:created", payload: { boardId, cardId, checklist } });
  const importedCardById = new Map(result.events.cardsCreated.map((card) => [card.id, card]));
  for (const { cardId, checklistId, checklistParentItemId, item } of result.events.checklistItemsCreated) events.push({ event: "card:checklistItem:created", payload: { boardId, cardId, cardTitle: importedCardById.get(cardId)?.title ?? "", listId: importedCardById.get(cardId)?.listId ?? "", checklistId, checklistParentItemId, item } });
  for (const { cardId, comment } of result.events.commentsCreated) events.push({ event: "comment:created", payload: { boardId, cardId, comment } });
  for (const { cardId, item } of result.events.commentsCreated) events.push({ event: "card:feedItem:created", payload: { boardId, cardId, item } });
  for (const { cardId, item } of result.events.activityFeedItemsCreated) events.push({ event: "card:feedItem:created", payload: { boardId, cardId, item } });
  for (const { cardId, attachment } of result.events.attachmentsCreated) events.push({ event: "card:attachment:created", payload: { boardId, cardId, attachment } });
  const reactions = "reactionsAdded" in result.events ? result.events.reactionsAdded : [];
  for (const { cardId, commentId, type, user } of reactions) events.push({ event: "comment:reaction:added", payload: { boardId, cardId, commentId, type, user } });
  for (const card of result.events.cardsUpdated) events.push({ event: "card:updated", payload: { boardId, card } });
  await emitManyToBoard(boardId, events);
}

/**
 * Everything that follows a committed import: realtime replay, analytics and the confirmation
 * email. The board already exists, so a failure here is logged and never reaches the caller, where
 * it would turn a finished import into an error the user answers by importing again.
 */
export async function publishCompletedImport(req: FastifyRequest, importId: string, result: ImportResult, workspaceId: string, targetBoardId: string | null, source: ImportSourceName): Promise<void> {
  await emitImportResult(result, workspaceId, targetBoardId)
    .catch((err: unknown) => req.log.error({ err, importId }, "failed to publish completed import"));
  await finishImportAnalytics(req, workspaceId, source)
    .catch((err: unknown) => req.log.error({ err, importId }, "failed to record completed import analytics"));
  await sendImportCompletedEmail(req, result, source);
}

async function finishImportAnalytics(req: FastifyRequest, workspaceId: string, category: ImportSourceName): Promise<void> {
  const supportSession = req.auth.authKind === "support";
  void productAnalytics.capture({
    event: "board_imported",
    distinctId: req.auth.sub,
    organizationId: req.auth.cid,
    supportSession,
    properties: {
      user_id: req.auth.sub,
      workspace_id: workspaceId,
      import_source_category: category,
      event_version: ANALYTICS_EVENT_VERSION,
    },
  });
  await evaluateWorkspaceAnalyticsMilestones({ workspaceId, actorId: req.auth.sub, supportSession });
}

/**
 * Migration support: confirms by email what transferred, so the importer can check it against the
 * source before retiring the old tool. Sent to the person who ran the import, never during a support
 * session (the customer did not start it). Best-effort: a mail failure is logged, not raised.
 */
async function sendImportCompletedEmail(req: FastifyRequest, result: ImportResult, source: ImportSourceName): Promise<void> {
  if (req.auth.authKind === "support") return;
  try {
    if (!await userAcceptsEmail(req.auth.sub)) return;
    const [user] = await db.select({ email: users.email, displayName: users.displayName, locale: users.locale }).from(users).where(eq(users.id, req.auth.sub)).limit(1);
    if (!user) return;
    const { summary } = result;
    await req.server.mailer.sendImportCompleted(user.email, {
      locale: accountLocale(user.locale, req),
      displayName: user.displayName,
      source,
      boardName: result.board.name,
      boardUrl: `${env.WEB_ORIGIN}/b/${result.board.id}`,
      // Lists are workspace-scoped, so an import may map onto lists that already existed.
      lists: summary.lists.created + summary.lists.reused,
      cards: summary.cards.created,
      checklistItems: summary.checklistItems,
      comments: summary.comments,
      attachmentsImported: summary.attachments.imported,
      attachmentsSkipped: summary.attachments.skipped,
      warningCount: summary.warnings.length,
    });
  } catch (err) {
    req.log.warn({ err }, "failed to queue import completed email");
  }
}
