import { dto } from "@kanera/shared";
import { cardPath } from "@kanera/shared/card-links";
import type { CardLinkedItemsResponse, ResolveInternalLinksResponse, ResolvedInternalLink } from "@kanera/shared/dto";
import { boards, cards, externalLinks, lists, notes, workspaces } from "@kanera/shared/schema";
import { and, eq, inArray, like } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { assignedCardVisibility, assertCardAccess } from "../../lib/access.js";
import { loadAccessibleBoards } from "../../lib/accessible-boards.js";
import { canReadNote, loadLinkedNotesForCard, parseInternalUrl, type ParsedInternalLink } from "../../lib/internal-links.js";
import { notFound } from "../../lib/errors.js";
import { resolveCardKey } from "../../lib/card-keys.js";
import { eqAnyUuid } from "../../lib/sql-arrays.js";

const MAX_URLS = 50;

export async function internalLinkRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  // Linked items on their own, so an open card can re-read them on `card:links:changed` without a
  // full /detail fetch — which would race the realtime revision guard and be discarded. App-only:
  // public API clients read the same list from card detail.
  app.get("/cards/:id/linked-items", async (req): Promise<CardLinkedItemsResponse> => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const [card] = await db.select({ id: cards.id, boardId: cards.boardId }).from(cards).where(eq(cards.id, id)).limit(1);
    if (!card) throw notFound();
    const ctx = await assertCardAccess(req.auth, card);
    return { linkedItems: await loadLinkedNotesForCard(req.auth, id, ctx.workspaceId) };
  });

  app.post("/internal-links/resolve", async (req): Promise<ResolveInternalLinksResponse> => {
    const body = dto.resolveInternalLinksBody.parse(req.body);
    const uniqueUrls = [...new Set(body.urls)].slice(0, MAX_URLS);
    const links: Record<string, ResolvedInternalLink> = {};

    const parsedEntries: Array<{ raw: string; parsed: ParsedInternalLink }> = [];
    for (const raw of uniqueUrls) {
      const parsed = parseInternalUrl(raw);
      if (parsed) parsedEntries.push({ raw, parsed });
    }
    if (parsedEntries.length === 0) return { links };

    const boardEntries = parsedEntries.filter((e): e is { raw: string; parsed: Extract<ParsedInternalLink, { kind: "board" }> } => e.parsed.kind === "board");
    const noteEntries = parsedEntries.filter((e): e is { raw: string; parsed: Extract<ParsedInternalLink, { kind: "note" }> } => e.parsed.kind === "note");
    const cardEntries = parsedEntries.filter((e): e is { raw: string; parsed: Extract<ParsedInternalLink, { kind: "card" }> } => e.parsed.kind === "card");
    const cardKeyEntries = parsedEntries.filter((e): e is { raw: string; parsed: Extract<ParsedInternalLink, { kind: "cardKey" }> } => e.parsed.kind === "cardKey");

    // Compute accessible boards once for the whole batch instead of calling assertBoardAccess /
    // assertCardAccess per URL (up to 50x 6-table joins per request).
    // A failed access lookup must not fail the batch: board and card links stay unresolved (shown as
    // plain links), as a failed per-link access check left them before batching.
    const accessibleBoards = await loadAccessibleBoards(req.auth).catch((error: unknown) => {
      req.log.warn({ err: error }, "internal link access lookup failed");
      return [];
    });
    const accessibleBoardById = new Map(accessibleBoards.map((board) => [board.id, board]));

    // 1. Resolve board links in one batched query.
    try {
      const visibleBoardIds = [...new Set(boardEntries.map((e) => e.parsed.boardId).filter((id) => accessibleBoardById.has(id)))];
      if (visibleBoardIds.length > 0) {
        const boardRows = await db
          .select({ id: boards.id, name: boards.name, icon: boards.icon, iconColor: boards.iconColor })
          .from(boards)
          .where(eqAnyUuid(boards.id, visibleBoardIds));
        const boardById = new Map(boardRows.map((row) => [row.id, row]));
        for (const { raw, parsed } of boardEntries) {
          const board = boardById.get(parsed.boardId);
          if (!board) continue;
          links[raw] = {
            kind: "board",
            title: board.name,
            boardId: board.id,
            icon: board.icon,
            iconColor: board.iconColor,
            href: parsed.href,
          };
        }
      }
    } catch (error) {
      // A failed lookup leaves only board links unresolved (shown as plain links), as the
      // per-link handling did before batching, and never reveals whether a target exists.
      req.log.warn({ err: error }, "internal link board resolution failed");
    }

    // 2. Resolve note links in one batched query (including workspace notesEnabled flag).
    try {
      if (noteEntries.length > 0) {
        const noteIds = [...new Set(noteEntries.map((e) => e.parsed.noteId))];
        const noteRows = await db
          .select({
            id: notes.id,
            title: notes.title,
            workspaceId: notes.workspaceId,
            boardId: notes.boardId,
            scope: notes.scope,
            ownerId: notes.ownerId,
            icon: notes.icon,
            color: notes.color,
            boardName: boards.name,
            notesEnabled: workspaces.notesEnabled,
          })
          .from(notes)
          .innerJoin(workspaces, eq(workspaces.id, notes.workspaceId))
          .leftJoin(boards, eq(boards.id, notes.boardId))
          .where(eqAnyUuid(notes.id, noteIds));
        const noteById = new Map(noteRows.map((row) => [row.id, row]));
        const readAllowedCache = new Map<string, boolean>();
        await Promise.all(noteEntries.map(async ({ raw, parsed }) => {
          const row = noteById.get(parsed.noteId);
          if (!row || !row.notesEnabled) return;
          if (parsed.boardId && row.boardId !== parsed.boardId) return;
          if (!parsed.boardId && parsed.workspaceId && row.workspaceId !== parsed.workspaceId) return;
          let allowed = readAllowedCache.get(row.id);
          if (allowed === undefined) {
            allowed = await canReadNote(req.auth, row);
            readAllowedCache.set(row.id, allowed);
          }
          if (!allowed) return;
          links[raw] = {
            kind: "note",
            title: row.title,
            noteId: row.id,
            workspaceId: row.workspaceId,
            boardId: row.boardId,
            boardName: row.boardName,
            scope: row.scope,
            icon: row.icon,
            color: row.color,
            href: parsed.href,
          };
        }));
      }
    } catch (error) {
      // A failed lookup leaves only note links unresolved (shown as plain links), as the
      // per-link handling did before batching, and never reveals whether a target exists.
      req.log.warn({ err: error }, "internal link note resolution failed");
    }

    // 3. Resolve card and cardKey links in batches.
    try {
      if (cardEntries.length > 0 || cardKeyEntries.length > 0) {
        const candidateCards: Array<{ raw: string; cardId: string; boardId: string }> = cardEntries.map(({ raw, parsed }) => ({
          raw,
          cardId: parsed.cardId,
          boardId: parsed.boardId,
        }));

        if (cardKeyEntries.length > 0) {
          const distinctKeys = new Map<string, { organisationKey: string; cardKey: string }>();
          for (const { parsed } of cardKeyEntries) {
            distinctKeys.set(`${parsed.organisationKey}:${parsed.cardKey.toUpperCase()}`, {
              organisationKey: parsed.organisationKey,
              cardKey: parsed.cardKey,
            });
          }
          // Batch direct current-key matches first; only fall back to resolveCardKey for misses
          // (historical renamed prefixes).
          const upperKeys = [...new Set([...distinctKeys.values()].map((k) => k.cardKey.toUpperCase()))];
          const orgKeys = [...new Set([...distinctKeys.values()].map((k) => k.organisationKey))];
          const directMatches = await db
            .select({ id: cards.id, boardId: cards.boardId, organisationKey: cards.organisationKey, key: cards.key })
            .from(cards)
            .where(and(inArray(cards.organisationKey, orgKeys), inArray(cards.key, upperKeys)));
          const resolvedByKey = new Map<string, { id: string; boardId: string }>();
          for (const row of directMatches) {
            resolvedByKey.set(`${row.organisationKey.toUpperCase()}:${row.key.toUpperCase()}`, { id: row.id, boardId: row.boardId });
          }
          const missed = [...distinctKeys.entries()].filter(([composite]) => !resolvedByKey.has(composite));
          if (missed.length > 0) {
            await Promise.all(missed.map(async ([composite, { organisationKey, cardKey }]) => {
              const resolved = await resolveCardKey(db, organisationKey, cardKey);
              if (resolved) resolvedByKey.set(composite, { id: resolved.id, boardId: resolved.boardId });
            }));
          }
          for (const { raw, parsed } of cardKeyEntries) {
            const hit = resolvedByKey.get(`${parsed.organisationKey}:${parsed.cardKey.toUpperCase()}`);
            if (hit) candidateCards.push({ raw, cardId: hit.id, boardId: hit.boardId });
          }
        }

        if (candidateCards.length > 0) {
          // Load every candidate card first so access is decided from the board the card is really on,
          // never from the board id written in the URL. Authorising by card id alone let a second URL
          // that paired a hidden card with an accessible board unlock the card's real-board URL.
          const cardRows = await db
            .select({
              cardId: cards.id,
              organisationKey: cards.organisationKey,
              cardKey: cards.key,
              title: cards.title,
              boardId: boards.id,
              boardName: boards.name,
              boardIcon: boards.icon,
              boardIconColor: boards.iconColor,
              listName: lists.name,
            })
            .from(cards)
            .innerJoin(boards, eq(boards.id, cards.boardId))
            .innerJoin(lists, eq(lists.id, cards.listId))
            .where(eqAnyUuid(cards.id, [...new Set(candidateCards.map((candidate) => candidate.cardId))]));
          const cardById = new Map(cardRows.map((row) => [row.cardId, row]));

          // Partition real cards into directly accessible, restricted-board (needs assignment check),
          // and denied (needs mirror provenance check), keyed on each card's actual board.
          const authorizedCardIds = new Set<string>();
          const restrictedCheckCardIds = new Set<string>();
          const deniedCheckCardIds = new Set<string>();

          for (const row of cardRows) {
            const board = accessibleBoardById.get(row.boardId);
            if (!board) {
              deniedCheckCardIds.add(row.cardId);
            } else if (!board.assignedItemsOnly) {
              authorizedCardIds.add(row.cardId);
            } else {
              restrictedCheckCardIds.add(row.cardId);
            }
          }

          // Single batched visibility query for all cards on restricted boards.
          if (restrictedCheckCardIds.size > 0) {
            const restrictedIds = [...restrictedCheckCardIds];
            const visibleRows = await db
              .select({ id: cards.id })
              .from(cards)
              .where(and(eqAnyUuid(cards.id, restrictedIds), assignedCardVisibility(req.auth.sub, cards.id)));
            const visibleSet = new Set(visibleRows.map((row) => row.id));
            for (const cardId of restrictedIds) {
              if (visibleSet.has(cardId)) authorizedCardIds.add(cardId);
              else deniedCheckCardIds.add(cardId);
            }
          }

          // Single batched mirror provenance fallback for denied card IDs. A readable mirror of a card
          // grants a preview of its source card itself, so this authorisation is per card.
          if (deniedCheckCardIds.size > 0 && accessibleBoards.length > 0) {
            const deniedIds = [...deniedCheckCardIds];
            const mirrorTargets = await db
              .selectDistinct({
                sourceCardId: externalLinks.externalId,
                targetCardId: cards.id,
                targetBoardId: cards.boardId,
              })
              .from(externalLinks)
              .innerJoin(cards, eq(cards.id, externalLinks.entityId))
              .where(and(
                eq(externalLinks.externalType, "card"),
                inArray(externalLinks.externalId, deniedIds),
                eq(externalLinks.entityType, "card"),
                like(externalLinks.provider, "mirror:%"),
              ));
            const restrictedMirrorTargets: Array<{ sourceCardId: string; targetCardId: string }> = [];
            for (const target of mirrorTargets) {
              const targetBoard = accessibleBoardById.get(target.targetBoardId);
              if (!targetBoard) continue;
              if (!targetBoard.assignedItemsOnly) {
                authorizedCardIds.add(target.sourceCardId);
              } else {
                restrictedMirrorTargets.push({ sourceCardId: target.sourceCardId, targetCardId: target.targetCardId });
              }
            }
            const remainingTargets = restrictedMirrorTargets.filter((t) => !authorizedCardIds.has(t.sourceCardId));
            if (remainingTargets.length > 0) {
              const visibleMirrorCards = await db
                .select({ id: cards.id })
                .from(cards)
                .where(and(
                  eqAnyUuid(cards.id, [...new Set(remainingTargets.map((t) => t.targetCardId))]),
                  assignedCardVisibility(req.auth.sub, cards.id),
                ));
              const visibleTargetSet = new Set(visibleMirrorCards.map((row) => row.id));
              for (const target of remainingTargets) {
                if (visibleTargetSet.has(target.targetCardId)) authorizedCardIds.add(target.sourceCardId);
              }
            }
          }

          if (authorizedCardIds.size > 0) {
            for (const candidate of candidateCards) {
              if (!authorizedCardIds.has(candidate.cardId)) continue;
              const row = cardById.get(candidate.cardId);
              if (!row || row.boardId !== candidate.boardId) continue;
              links[candidate.raw] = {
                kind: "card",
                title: row.title,
                boardName: row.boardName,
                listName: row.listName,
                boardId: row.boardId,
                boardIcon: row.boardIcon,
                boardIconColor: row.boardIconColor,
                cardId: row.cardId,
                // Legacy UUID/query links still resolve, but rich previews always point at the stable
                // human-readable route so clicking old stored prose cannot regenerate a legacy URL.
                href: cardPath(row.organisationKey, row.cardKey),
              };
            }
          }
        }
      }
    } catch (error) {
      // A failed lookup leaves only card links unresolved (shown as plain links), as the
      // per-link handling did before batching, and never reveals whether a target exists.
      req.log.warn({ err: error }, "internal link card resolution failed");
    }

    return { links };
  });
}
