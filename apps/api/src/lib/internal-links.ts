import type { BacklinkSummary, LinkedInternalSummary } from "@kanera/shared/dto";
import { SERVER_EVENTS } from "@kanera/shared/events";
import { boards, cards, internalLinks, lists, notes, workspaces, type InternalLinkSourceType, type InternalLinkTargetType, type Note } from "@kanera/shared/schema";
import { and, eq, ilike, inArray, like, or, sql } from "drizzle-orm";
import type { AuthClaims } from "../auth/plugin.js";
import { db, type TxOnly as Tx } from "../db.js";
import { env } from "../env.js";
import { assignedCardVisibility, assertBoardAccess, assertCardAccess, assertWorkspaceAccess } from "./access.js";
import { resolveCardKey } from "./card-keys.js";
import { lockCardsForWrite } from "./card-write-lock.js";
import { emitToBoard, emitToUser, emitToWorkspace } from "../realtime/emit.js";

// These IDs can reach queries inside a write transaction. Catching a malformed UUID's SQL
// error would still abort that transaction, so validate its full structure during URL parsing.
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const CARD_KEY = "[A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]*";
const ORGANISATION_KEY = "[A-Fa-f0-9]{16}";
const URL_RE = new RegExp(`(?:https?:\\/\\/[^\\/\\s)<>]+)?(?:\\/o\\/${ORGANISATION_KEY}\\/c\\/${CARD_KEY}|\\/b\\/${UUID}(?:\\/c\\/${UUID})?|\\/w\\/${UUID}\\/notes)(?:[?#][^\\s)<>]*)?`, "g");
const BOARD_PATH_RE = new RegExp(`^/b/(${UUID})/?$`);
const CARD_PATH_RE = new RegExp(`^/b/(${UUID})/c/(${UUID})/?$`);
const CARD_KEY_PATH_RE = /^\/o\/([A-Fa-f0-9]{16})\/c\/([A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]*)(?:\/)?$/;
const WORKSPACE_NOTES_PATH_RE = new RegExp(`^/w/(${UUID})/notes/?$`);
const UUID_RE = new RegExp(`^${UUID}$`);

type DbLike = typeof db | Tx;

export type ParsedInternalLink =
  | { kind: "board"; boardId: string; href: string }
  | { kind: "card"; boardId: string; cardId: string; href: string }
  | { kind: "cardKey"; organisationKey: string; cardKey: string; href: string }
  | { kind: "note"; workspaceId: string; boardId: string | null; noteId: string; href: string };

function isLoopbackOrigin(origin: string): boolean {
  try {
    const hostname = new URL(origin).hostname;
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return false;
  }
}

function isAllowedInternalOrigin(origin: string): boolean {
  const webOrigin = new URL(env.WEB_ORIGIN).origin;
  if (origin === webOrigin) return true;
  // Dev servers may move between localhost/127.0.0.1 or ports. Treat those as
  // the same app only when the configured web origin is also loopback.
  return isLoopbackOrigin(webOrigin) && isLoopbackOrigin(origin);
}

export function parseInternalUrl(raw: string): ParsedInternalLink | null {
  let url: URL;
  try {
    url = new URL(raw, env.WEB_ORIGIN);
  } catch {
    return null;
  }

  if (!isAllowedInternalOrigin(url.origin)) return null;

  const keyMatch = CARD_KEY_PATH_RE.exec(url.pathname);
  if (keyMatch) {
    return {
      kind: "cardKey",
      organisationKey: keyMatch[1]!.toUpperCase(),
      cardKey: keyMatch[2]!,
      href: `${url.pathname}${url.search}${url.hash}`,
    };
  }

  const cardMatch = CARD_PATH_RE.exec(url.pathname);
  if (cardMatch) {
    const [, boardId, cardId] = cardMatch;
    return { kind: "card", boardId: boardId!, cardId: cardId!, href: `${url.pathname}${url.search}${url.hash}` };
  }

  const boardMatch = BOARD_PATH_RE.exec(url.pathname);
  if (boardMatch) {
    const [, boardId] = boardMatch;
    const noteId = url.searchParams.get("noteId");
    if (url.searchParams.get("view") === "notes" && noteId && UUID_RE.test(noteId)) {
      return { kind: "note", workspaceId: "", boardId: boardId!, noteId, href: `${url.pathname}${url.search}${url.hash}` };
    }
    const cardId = url.searchParams.get("cardId");
    if (cardId && UUID_RE.test(cardId)) {
      return { kind: "card", boardId: boardId!, cardId, href: `${url.pathname}${url.search}${url.hash}` };
    }
    if (cardId || noteId) return null;
    return { kind: "board", boardId: boardId!, href: `${url.pathname}${url.search}${url.hash}` };
  }

  const workspaceNoteMatch = WORKSPACE_NOTES_PATH_RE.exec(url.pathname);
  if (workspaceNoteMatch) {
    const [, workspaceId] = workspaceNoteMatch;
    const noteId = url.searchParams.get("noteId");
    if (!noteId || !UUID_RE.test(noteId)) return null;
    return { kind: "note", workspaceId: workspaceId!, boardId: null, noteId, href: `${url.pathname}${url.search}${url.hash}` };
  }

  return null;
}

function extractInternalUrls(markdown: string | null | undefined): string[] {
  if (!markdown) return [];
  // Markdown autolinks (`<https://...>`) and ordinary prose punctuation can
  // sit directly beside a URL. Keep those delimiters out of persistence so
  // URLSearchParams sees the intended ids instead of `noteId=...>`.
  return [...new Set([...markdown.matchAll(URL_RE)].map((match) => match[0]!.replace(/[.,!?;:]+$/g, "")))];
}

async function targetForParsed(claims: AuthClaims, parsed: ParsedInternalLink, workspaceId: string, tx: DbLike) {
  try {
    if (parsed.kind === "board") {
      const ctx = await assertBoardAccess(claims, parsed.boardId);
      if (ctx.workspaceId !== workspaceId) return null;
      return { targetType: "board" as const, targetId: parsed.boardId };
    }
    if (parsed.kind === "card" || parsed.kind === "cardKey") {
      const resolved = parsed.kind === "cardKey"
        ? await resolveCardKey(tx, parsed.organisationKey, parsed.cardKey)
        : null;
      const cardId = resolved?.id ?? (parsed.kind === "card" ? parsed.cardId : null);
      const boardId = resolved?.boardId ?? (parsed.kind === "card" ? parsed.boardId : null);
      if (!cardId || !boardId) return null;
      const ctx = await assertCardAccess(claims, cardId);
      if (ctx.workspaceId !== workspaceId || ctx.boardId !== boardId) return null;
      const [card] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.id, cardId), eq(cards.boardId, boardId))).limit(1);
      return card ? { targetType: "card" as const, targetId: card.id } : null;
    }

    const [note] = await tx.select().from(notes).where(eq(notes.id, parsed.noteId)).limit(1);
    if (!note || note.workspaceId !== workspaceId) return null;
    if (parsed.boardId && note.boardId !== parsed.boardId) return null;
    if (!parsed.boardId && parsed.workspaceId && note.workspaceId !== parsed.workspaceId) return null;
    if (!(await canReadNote(claims, note))) return null;
    return { targetType: "note" as const, targetId: note.id };
  } catch {
    return null;
  }
}

/**
 * The cards and notes whose link presentation went stale: a card's "Linked items", a note's
 * backlinks, and the resolved link chips in either one's body. `emitInternalLinksChanged` turns it
 * into invalidation events once the writing transaction has committed.
 */
export type LinkFanout = { cardIds: string[]; noteIds: string[] };

export const EMPTY_LINK_FANOUT: LinkFanout = { cardIds: [], noteIds: [] };

export function mergeLinkFanout(...fanouts: LinkFanout[]): LinkFanout {
  return {
    cardIds: [...new Set(fanouts.flatMap((fanout) => fanout.cardIds))],
    noteIds: [...new Set(fanouts.flatMap((fanout) => fanout.noteIds))],
  };
}

/**
 * Rebuilds the recorded links for one source from its Markdown and returns who must refresh: the
 * source itself when it is a card (its linked items list outgoing links too), plus every card or
 * note target that was added or removed — the far end of a two-way link has no other event telling
 * it. Callers emit the result *after* their transaction commits.
 */
export async function replaceInternalLinksForSource(params: {
  tx: Tx;
  claims: AuthClaims;
  workspaceId: string;
  sourceType: InternalLinkSourceType;
  sourceId: string;
  markdown: string | null | undefined;
}): Promise<LinkFanout> {
  const { tx, claims, workspaceId, sourceType, sourceId, markdown } = params;
  const targets = new Map<string, { targetType: InternalLinkTargetType; targetId: string }>();
  for (const raw of extractInternalUrls(markdown)) {
    const parsed = parseInternalUrl(raw);
    if (!parsed) continue;
    const target = await targetForParsed(claims, parsed, workspaceId, tx);
    if (!target) continue;
    if (target.targetType === sourceType && target.targetId === sourceId) continue;
    targets.set(`${target.targetType}:${target.targetId}`, target);
  }

  const existing = await tx
    .select({ targetType: internalLinks.targetType, targetId: internalLinks.targetId })
    .from(internalLinks)
    .where(and(eq(internalLinks.sourceType, sourceType), eq(internalLinks.sourceId, sourceId)));
  const existingKeys = new Set(existing.map((link) => `${link.targetType}:${link.targetId}`));

  // Detail and backlink reads call repair as a self-healing path, so unchanged
  // sources must avoid delete/reinsert churn on the read hot path.
  if (existingKeys.size === targets.size && [...targets.keys()].every((key) => existingKeys.has(key))) return EMPTY_LINK_FANOUT;

  const changed = [
    ...existing.filter((link) => !targets.has(`${link.targetType}:${link.targetId}`)),
    ...[...targets.entries()].filter(([key]) => !existingKeys.has(key)).map(([, target]) => target),
  ];
  const fanout = fanoutFor(changed.map((link) => ({ type: link.targetType, id: link.targetId })));
  if (sourceType === "card") fanout.cardIds.push(sourceId);

  // Both ends of a card link carry it in their detail, so the delete/insert pair bumps every card
  // involved. The caller's transaction holds them in one order through the entire replacement,
  // including background repairs, so no reader can observe a committed delete without its insert.
  await lockCardsForWrite(tx, [
    ...(sourceType === "card" ? [sourceId] : []),
    ...[...existing, ...targets.values()].filter((link) => link.targetType === "card").map((link) => link.targetId),
  ]);
  await tx.delete(internalLinks).where(and(eq(internalLinks.sourceType, sourceType), eq(internalLinks.sourceId, sourceId)));

  if (targets.size) {
    await tx.insert(internalLinks).values([...targets.values()].sort((a, b) => a.targetId.localeCompare(b.targetId)).map((target) => ({
      workspaceId,
      sourceType,
      sourceId,
      targetType: target.targetType,
      targetId: target.targetId,
    }))).onConflictDoNothing();
  }
  return mergeLinkFanout(fanout);
}

// Boards are link targets too, but have no linked-items or backlinks view to refresh.
function fanoutFor(entities: { type: string; id: string }[]): LinkFanout {
  return {
    cardIds: entities.filter((entity) => entity.type === "card").map((entity) => entity.id),
    noteIds: entities.filter((entity) => entity.type === "note").map((entity) => entity.id),
  };
}

/**
 * Everything linked to or from a card or note. Its title (and a note's icon/color) is denormalised
 * into those neighbours' linked items, backlinks and link chips, so a rename must refresh them all.
 */
export async function linkNeighbours(workspaceId: string, type: "card" | "note", id: string): Promise<LinkFanout> {
  const rows = await db
    .select({ sourceType: internalLinks.sourceType, sourceId: internalLinks.sourceId, targetType: internalLinks.targetType, targetId: internalLinks.targetId })
    .from(internalLinks)
    .where(and(
      eq(internalLinks.workspaceId, workspaceId),
      or(
        and(eq(internalLinks.sourceType, type), eq(internalLinks.sourceId, id)),
        and(eq(internalLinks.targetType, type), eq(internalLinks.targetId, id)),
      ),
    ));
  return mergeLinkFanout(fanoutFor(rows.map((row) =>
    row.sourceType === type && row.sourceId === id ? { type: row.targetType, id: row.targetId } : { type: row.sourceType, id: row.sourceId },
  )));
}

/**
 * Tells every client showing one of these cards or notes to re-read its links. Invalidation only:
 * linked items and backlinks are filtered per viewer, so no single payload fits a whole room.
 * Notes route like their own events (personal → owner, board note → board, else workspace).
 * Must run after the writing transaction commits, or a fast client re-reads the old rows.
 */
export async function emitInternalLinksChanged(fanout: LinkFanout): Promise<void> {
  const cardIds = [...new Set(fanout.cardIds)];
  const noteIds = [...new Set(fanout.noteIds)];
  const [cardRows, noteRows] = await Promise.all([
    cardIds.length ? db.select({ id: cards.id, boardId: cards.boardId }).from(cards).where(inArray(cards.id, cardIds)) : [],
    noteIds.length
      ? db.select({ id: notes.id, scope: notes.scope, ownerId: notes.ownerId, workspaceId: notes.workspaceId, boardId: notes.boardId }).from(notes).where(inArray(notes.id, noteIds))
      : [],
  ]);
  await Promise.all(cardRows.map((row) => emitToBoard(row.boardId, SERVER_EVENTS.CARD_LINKS_CHANGED, { boardId: row.boardId, cardId: row.id })));
  for (const note of noteRows) {
    const payload = { noteId: note.id };
    if (note.scope === "personal") emitToUser(note.ownerId, SERVER_EVENTS.NOTE_LINKS_CHANGED, payload);
    else if (note.boardId) await emitToBoard(note.boardId, SERVER_EVENTS.NOTE_LINKS_CHANGED, payload);
    else await emitToWorkspace(note.workspaceId, SERVER_EVENTS.NOTE_LINKS_CHANGED, payload);
  }
}

/**
 * Whether a workspace's Notes feature is switched on. Deliberately not part of `canReadNote`: that
 * also gates link *recording* and repair, which run on every card open, so folding this in would
 * delete stored card↔note links while notes are off. Presentation paths check it instead, and the
 * links come back intact when notes are re-enabled.
 */
async function notesEnabledForWorkspace(workspaceId: string): Promise<boolean> {
  const [workspace] = await db.select({ notesEnabled: workspaces.notesEnabled }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  return workspace?.notesEnabled === true;
}

export async function canReadNote(claims: AuthClaims, note: Pick<Note, "workspaceId" | "boardId" | "scope" | "ownerId">): Promise<boolean> {
  try {
    if (note.boardId) await assertBoardAccess(claims, note.boardId, "observer");
    else await assertWorkspaceAccess(claims, note.workspaceId, "member");
    return note.scope === "team" || note.ownerId === claims.sub;
  } catch {
    return false;
  }
}

/**
 * A link panel can reference many entities on one board. Resolve each scope once for this read;
 * never cache across requests, since membership changes must apply on the next panel refresh.
 * Assigned-items-only remains a per-card decision, checked in one batch after board authorization.
 */
function linkedEntityAccess(claims: AuthClaims) {
  const boardChecks = new Map<string, ReturnType<typeof assertBoardAccess>>();
  const workspaceChecks = new Map<string, ReturnType<typeof assertWorkspaceAccess>>();
  const boardAccess = (boardId: string) => {
    let check = boardChecks.get(boardId);
    if (!check) {
      check = assertBoardAccess(claims, boardId, "observer");
      boardChecks.set(boardId, check);
    }
    return check;
  };
  return {
    async canReadNote(note: Pick<Note, "workspaceId" | "boardId" | "scope" | "ownerId">): Promise<boolean> {
      try {
        if (note.boardId) await boardAccess(note.boardId);
        else {
          let check = workspaceChecks.get(note.workspaceId);
          if (!check) {
            check = assertWorkspaceAccess(claims, note.workspaceId, "member");
            workspaceChecks.set(note.workspaceId, check);
          }
          await check;
        }
        return note.scope === "team" || note.ownerId === claims.sub;
      } catch {
        return false;
      }
    },
    async readableCardIds(rows: { id: string; boardId: string }[]): Promise<Set<string>> {
      const visible = new Set<string>();
      const restricted = new Set<string>();
      await Promise.all(rows.map(async (row) => {
        try {
          const access = await boardAccess(row.boardId);
          if (access.assignedItemsOnly) restricted.add(row.id);
          else visible.add(row.id);
        } catch {
          // A link may outlive the viewer's membership; hide it rather than fail the whole panel.
        }
      }));
      if (restricted.size) {
        const assigned = await db.select({ id: cards.id }).from(cards).where(and(
          inArray(cards.id, [...restricted]),
          assignedCardVisibility(claims.sub),
        ));
        for (const row of assigned) visible.add(row.id);
      }
      return visible;
    },
  };
}

/**
 * The subset of these cards the viewer may open: board access plus the assigned-items-only rule,
 * the same check card detail applies. Inaccessible rows are dropped, never an error.
 */
export function readableCardIds(claims: AuthClaims, rows: { id: string; boardId: string }[]): Promise<Set<string>> {
  return linkedEntityAccess(claims).readableCardIds(rows);
}

// Linked notes and cards load on every card detail open; both queries are fixed-shape, so they are
// prepared once instead of being rebuilt by drizzle per request.
const linkedNoteRowsQuery = db
  .select({
    note: notes,
    boardName: boards.name,
  })
  .from(internalLinks)
  .innerJoin(notes, or(
    and(eq(internalLinks.sourceType, "card"), eq(internalLinks.sourceId, sql.placeholder("cardId")), eq(internalLinks.targetType, "note"), eq(internalLinks.targetId, notes.id)),
    and(eq(internalLinks.sourceType, "note"), eq(internalLinks.targetType, "card"), eq(internalLinks.targetId, sql.placeholder("cardId")), eq(internalLinks.sourceId, notes.id)),
  ))
  .leftJoin(boards, eq(boards.id, notes.boardId))
  .where(eq(internalLinks.workspaceId, sql.placeholder("workspaceId")))
  .prepare("cardLinkedNotes");

const linkedCardRowsQuery = db
  .select({
    id: cards.id,
    organisationKey: cards.organisationKey,
    key: cards.key,
    title: cards.title,
    boardId: boards.id,
    boardName: boards.name,
    boardIcon: boards.icon,
    boardIconColor: boards.iconColor,
    listName: lists.name,
  })
  .from(internalLinks)
  .innerJoin(cards, or(
    and(eq(internalLinks.sourceType, "card"), eq(internalLinks.sourceId, sql.placeholder("cardId")), eq(internalLinks.targetType, "card"), eq(internalLinks.targetId, cards.id)),
    and(eq(internalLinks.sourceType, "card"), eq(internalLinks.targetType, "card"), eq(internalLinks.targetId, sql.placeholder("cardId")), eq(internalLinks.sourceId, cards.id)),
  ))
  .innerJoin(boards, eq(boards.id, cards.boardId))
  .innerJoin(lists, eq(lists.id, cards.listId))
  .where(eq(internalLinks.workspaceId, sql.placeholder("workspaceId")))
  .prepare("cardLinkedCards");

export async function loadLinkedNotesForCard(
  claims: AuthClaims,
  cardId: string,
  workspaceId: string,
  notesEnabled?: boolean,
): Promise<LinkedInternalSummary[]> {
  // Both directions in one OR: the planner resolves this with a BitmapOr across the two directional
  // indexes (internal_links_workspace_source_idx / _target_idx), so it is already index-served —
  // splitting it into two queries per relation measured no faster and cost two extra round-trips.
  // Internal links never cross workspaces, so one switch decides every note row on this card.
  // The note and card halves are independent, so they run concurrently.
  const noteRowsQuery = (notesEnabled !== undefined ? Promise.resolve(notesEnabled) : notesEnabledForWorkspace(workspaceId))
    .then((enabled) => !enabled ? [] : linkedNoteRowsQuery.execute({ cardId, workspaceId }));
  const cardRowsQuery = linkedCardRowsQuery.execute({ cardId, workspaceId });

  const access = linkedEntityAccess(claims);
  // Access checks are memoised per board/workspace inside `access`, so starting them all at once
  // costs one check per distinct scope and the slowest scope sets the wait, not their sum.
  const [noteRows, { rows: cardRows, readable: readableCardIds }] = await Promise.all([
    noteRowsQuery.then((rows) => Promise.all(rows.map(async (row) => ({ ...row, readable: await access.canReadNote(row.note) })))),
    cardRowsQuery.then(async (rows) => ({ rows, readable: await access.readableCardIds(rows) })),
  ]);
  const seen = new Set<string>();
  const summaries: LinkedInternalSummary[] = [];
  for (const row of noteRows) {
    if (seen.has(`note:${row.note.id}`) || !row.readable) continue;
    seen.add(`note:${row.note.id}`);
    summaries.push({
      kind: "note",
      id: row.note.id,
      title: row.note.title,
      workspaceId: row.note.workspaceId,
      boardId: row.note.boardId,
      boardName: row.boardName,
      scope: row.note.scope,
      icon: row.note.icon,
      color: row.note.color,
    });
  }

  for (const row of cardRows) {
    if (row.id === cardId || seen.has(`card:${row.id}`) || !readableCardIds.has(row.id)) continue;
    seen.add(`card:${row.id}`);
    summaries.push({
      kind: "card",
      id: row.id,
      organisationKey: row.organisationKey,
      key: row.key,
      title: row.title,
      boardId: row.boardId,
      boardName: row.boardName,
      listName: row.listName,
      icon: row.boardIcon,
      iconColor: row.boardIconColor,
    });
  }

  return summaries.sort((a, b) => (a.title || "Untitled").localeCompare(b.title || "Untitled"));
}

/**
 * Repair is a self-healing safety net, not a read the UI waits on: both entry points are `void`-ed
 * by their routes. What made it expensive was frequency, not the work itself — it ran on *every*
 * card-detail open and every backlinks read, and in the overwhelming majority of those it finds
 * nothing to change.
 *
 * The scans below are genuinely unindexed (`like(content, '%<id>%')` over every note in the
 * workspace) and deliberately so: they discover sources that *mention* an id without having recorded
 * a link for it, which is the case the repair exists to fix and which no index on `internal_link` can
 * find — the row whose absence is the problem cannot be looked up. Narrowing discovery to already
 * linked sources loses stale-link cleanup outright (see the notes route integration test).
 *
 * So the fix is to stop repeating it. One attempt per target per window is enough for an
 * eventually-consistent repair, and it takes the seq scan off the hot read path: opening the same
 * card fifty times now costs one repair, not fifty. In-process and per-replica by design — this
 * records "recently attempted", never data, so a replica restart or an extra replica only means an
 * extra attempt, never a stale answer.
 */
const REPAIR_COALESCE_MS = 5 * 60 * 1000;
const REPAIR_COALESCE_MAX_ENTRIES = 5_000;
const recentRepairAttempts = new Map<string, number>();

function shouldAttemptRepair(key: string): boolean {
  const now = Date.now();
  const last = recentRepairAttempts.get(key);
  if (last !== undefined && now - last < REPAIR_COALESCE_MS) return false;
  // Bounded, and cheapest to prune when we are already writing. Expired entries go first; if every
  // entry is still live the oldest are dropped, which only costs an earlier re-attempt.
  if (recentRepairAttempts.size >= REPAIR_COALESCE_MAX_ENTRIES) {
    for (const [entryKey, attemptedAt] of recentRepairAttempts) {
      if (now - attemptedAt >= REPAIR_COALESCE_MS) recentRepairAttempts.delete(entryKey);
    }
    let overflow = recentRepairAttempts.size - REPAIR_COALESCE_MAX_ENTRIES + 1;
    for (const entryKey of recentRepairAttempts.keys()) {
      if (overflow-- <= 0) break;
      recentRepairAttempts.delete(entryKey);
    }
  }
  recentRepairAttempts.set(key, now);
  return true;
}

/** Test seam: the coalescer is process-global, so suites asserting repair must not inherit it. */
export function resetInternalLinkRepairCoalescing(): void {
  recentRepairAttempts.clear();
}

/**
 * Coalescing bounds how often one target repairs, not how many targets repair at once. An agent
 * fanning out reads over many cards started one repair per card, each a long run of sequential
 * queries, and together they held most of the 10-connection pool while the reads themselves waited.
 * A small per-process slot count keeps repair a trickle beside foreground traffic. Waiting happens in
 * the triggering request's own async chain, so request-scoped state (the outbox-only realtime flag,
 * the rate-limit meter) still belongs to that request. A full backlog drops the attempt and forgets
 * it, so the next open retries instead of losing the repair for a whole coalescing window.
 */
const REPAIR_CONCURRENCY = 2;
const REPAIR_BACKLOG_MAX = 200;
let activeRepairs = 0;
const repairWaiters: (() => void)[] = [];

async function withRepairSlot(key: string, run: () => Promise<void>): Promise<void> {
  if (activeRepairs < REPAIR_CONCURRENCY) activeRepairs += 1;
  else if (repairWaiters.length >= REPAIR_BACKLOG_MAX) {
    recentRepairAttempts.delete(key);
    return;
  } else await new Promise<void>((resolve) => repairWaiters.push(resolve));
  try {
    await run();
  } finally {
    // Hand the slot straight to the next waiter so a newcomer cannot overtake the backlog.
    const next = repairWaiters.shift();
    if (next) next();
    else activeRepairs -= 1;
  }
}

export async function repairInternalLinksAroundCard(claims: AuthClaims, cardId: string, workspaceId: string): Promise<void> {
  const key = `card:${cardId}`;
  if (!shouldAttemptRepair(key)) return;
  await withRepairSlot(key, () => repairAroundCard(claims, cardId, workspaceId));
}

async function repairAroundCard(claims: AuthClaims, cardId: string, workspaceId: string): Promise<void> {
  // The detail read that triggered this repair has usually answered already, so links healed here
  // reach the open card (and the other end of each link) through the invalidation event.
  const fanouts: LinkFanout[] = [];
  const [card] = await db.select({ id: cards.id, boardId: cards.boardId, description: cards.description, organisationKey: cards.organisationKey, key: cards.key }).from(cards).where(eq(cards.id, cardId)).limit(1);
  if (card) {
    try {
      await assertCardAccess(claims, card, "observer");
      fanouts.push(await db.transaction((tx) => replaceInternalLinksForSource({ tx, claims, workspaceId, sourceType: "card", sourceId: card.id, markdown: card.description })));
    } catch {
      // Detail reads should not leak or fail because a repair candidate is inaccessible.
    }
  }

  // Canonical card links carry the human key, not the UUID, so match both spellings. A key prefix
  // (KEY-1 inside KEY-12) over-matches harmlessly: the rebuild re-parses the note exactly.
  const noteCandidates = await db.select().from(notes).where(and(
    eq(notes.workspaceId, workspaceId),
    card
      ? or(like(notes.content, `%${cardId}%`), ilike(notes.content, `%/o/${card.organisationKey}/c/${card.key}%`))
      : like(notes.content, `%${cardId}%`),
  ));
  for (const note of noteCandidates) {
    if (!(await canReadNote(claims, note))) continue;
    fanouts.push(await db.transaction((tx) => replaceInternalLinksForSource({ tx, claims, workspaceId, sourceType: "note", sourceId: note.id, markdown: note.content })));
  }
  await emitInternalLinksChanged(mergeLinkFanout(...fanouts));
}

export async function repairInternalLinksAroundNote(claims: AuthClaims, note: Note): Promise<void> {
  const key = `note:${note.id}`;
  if (!shouldAttemptRepair(key)) return;
  await withRepairSlot(key, () => repairAroundNote(claims, note));
}

async function repairAroundNote(claims: AuthClaims, note: Note): Promise<void> {
  const fanouts: LinkFanout[] = [];
  const cardCandidates = await db
    .select({ id: cards.id, boardId: cards.boardId, description: cards.description })
    .from(cards)
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .where(and(eq(boards.workspaceId, note.workspaceId), like(cards.description, `%${note.id}%`)));
  for (const card of cardCandidates) {
    try {
      await assertCardAccess(claims, card, "observer");
      fanouts.push(await db.transaction((tx) => replaceInternalLinksForSource({ tx, claims, workspaceId: note.workspaceId, sourceType: "card", sourceId: card.id, markdown: card.description })));
    } catch {
      // Backlink reads should only repair sources visible to the viewer.
    }
  }

  const noteCandidates = await db.select().from(notes).where(and(eq(notes.workspaceId, note.workspaceId), like(notes.content, `%${note.id}%`)));
  for (const candidate of noteCandidates) {
    if (!(await canReadNote(claims, candidate))) continue;
    fanouts.push(await db.transaction((tx) => replaceInternalLinksForSource({ tx, claims, workspaceId: note.workspaceId, sourceType: "note", sourceId: candidate.id, markdown: candidate.content })));
  }
  await emitInternalLinksChanged(mergeLinkFanout(...fanouts));
}

export async function loadBacklinksForNote(claims: AuthClaims, note: Note): Promise<BacklinkSummary[]> {
  const rows = await db.select().from(internalLinks).where(and(eq(internalLinks.workspaceId, note.workspaceId), eq(internalLinks.targetType, "note"), eq(internalLinks.targetId, note.id)));
  const cardIds = rows.filter((r) => r.sourceType === "card").map((r) => r.sourceId);
  const noteIds = rows.filter((r) => r.sourceType === "note").map((r) => r.sourceId);
  const backlinks: BacklinkSummary[] = [];
  const access = linkedEntityAccess(claims);

  if (cardIds.length) {
    const cardRows = await db.select({
      id: cards.id,
      organisationKey: cards.organisationKey,
      key: cards.key,
      title: cards.title,
      boardId: boards.id,
      boardName: boards.name,
      boardIcon: boards.icon,
      boardIconColor: boards.iconColor,
      listName: lists.name,
    }).from(cards).innerJoin(boards, eq(boards.id, cards.boardId)).innerJoin(lists, eq(lists.id, cards.listId)).where(inArray(cards.id, cardIds));
    const readableCardIds = await access.readableCardIds(cardRows);
    for (const row of cardRows) {
      if (readableCardIds.has(row.id)) {
        backlinks.push({ kind: "card", id: row.id, organisationKey: row.organisationKey, key: row.key, title: row.title, boardId: row.boardId, boardName: row.boardName, listName: row.listName, icon: row.boardIcon, iconColor: row.boardIconColor });
      }
    }
  }

  if (noteIds.length) {
    const noteRows = await db.select({ note: notes, boardName: boards.name }).from(notes).leftJoin(boards, eq(boards.id, notes.boardId)).where(inArray(notes.id, noteIds));
    for (const row of noteRows) {
      if (!(await access.canReadNote(row.note))) continue;
      backlinks.push({ kind: "note", id: row.note.id, title: row.note.title, workspaceId: row.note.workspaceId, boardId: row.note.boardId, boardName: row.boardName, scope: row.note.scope, icon: row.note.icon, color: row.note.color });
    }
  }

  return backlinks.sort((a, b) => a.title.localeCompare(b.title));
}
