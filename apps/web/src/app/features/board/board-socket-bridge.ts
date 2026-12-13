import { Injectable, effect, inject } from "@angular/core";
import { CLIENT_EVENTS, expandWireCard, SERVER_EVENTS, type ServerToClientEvents } from "@kanera/shared/events";
import { AuthService } from "../../core/auth/auth.service";
import { registerSocketHandlers } from "../../core/realtime/socket-handlers";
import { SocketService, type AppSocket } from "../../core/realtime/socket.service";
import { BoardState } from "./board-state";
import { CardDragCoordinator } from "./card-drag-coordinator.service";
import { CardMotionService } from "./card-motion.service";

export type AttachOptions = {
  onJoined?: () => void;
  onDesync?: () => void;
  onWorkDoneChanged?: () => void;
  onBoardMirrorsChanged?: () => void;
  viewerUserId?: string | null;
  // Consolidated work already owns a ref-counted board-room subscription. Its temporary detail
  // state still needs these handlers, but must not emit a raw leave that would invalidate the
  // parent page's room ref when the drawer closes.
  manageRoom?: boolean;
  // Global Work hydrates a detail-only BoardState containing one card. Keep board/workspace
  // vocabulary live, but ignore collection events for other cards instead of misreading the
  // intentionally partial state as a desync and closing the open detail.
  partialCardId?: string;
};

@Injectable()
export class BoardSocketBridge {
  private readonly state = inject(BoardState);
  private readonly cardMotion = inject(CardMotionService);
  private readonly auth = inject(AuthService);
  private readonly cardDrag = inject(CardDragCoordinator);
  private readonly sockets = inject(SocketService);
  /**
   * A card drag is pointer-anchored: CDK measured the lanes when it started and sorts against that
   * geometry until the drop. A teammate's move, create or tile change applied mid-drag shifts the
   * tiles under the pointer while CDK keeps its stale indices, so the drop commits one slot off from
   * the placeholder the person is looking at. Events for the full board are therefore held while a
   * drag is in flight and, once the card is released, the page converges with one refresh.
   *
   * Refresh, not replay: a held move of the very card being dragged would land after the optimistic
   * drop, and the person's own move echo is then deduplicated as already applied, leaving the board
   * wrong until the next reload. Global Work and My Priorities defer the same way.
   */
  private heldWhileDragging = false;
  private releaseHeld: (() => void) | null = null;

  constructor() {
    effect(() => {
      if (this.cardDrag.active() || !this.heldWhileDragging) return;
      this.heldWhileDragging = false;
      this.releaseHeld?.();
    });
  }

  attach(socket: AppSocket, boardId: string, options: AttachOptions = {}) {
    const state = this.state;
    const isCurrentWorkspace = (workspaceId: string) => state.board()?.workspaceId === workspaceId;
    const acceptsCard = (cardId: string) => options.partialCardId === undefined || options.partialCardId === cardId;
    const acceptsCollection = () => options.partialCardId === undefined;
    // A detail-only state (Global Work's drawer) renders no lanes, so nothing there can shift under
    // a drag; it keeps applying events live.
    const holdsDuringDrag = () => options.partialCardId === undefined && this.cardDrag.active();
    const requestResync = () => {
      if (holdsDuringDrag()) {
        this.heldWhileDragging = true;
        return;
      }
      options.onDesync?.();
    };
    this.releaseHeld = () => {
      // Held events may have included creations, moves and completions the Work done view lists.
      options.onDesync?.();
      options.onWorkDoneChanged?.();
    };
    const joinBoard = () => {
      socket.emit(CLIENT_EVENTS.BOARD_JOIN, boardId, (ok) => {
        if (!ok) console.warn("board:join rejected", boardId);
        else options.onJoined?.();
      });
    };
    const handlers: Partial<ServerToClientEvents> = {
      // Lists, labels, and custom fields are workspace-scoped, so ignore events from
      // other workspaces even if the socket connection itself remains alive.
      [SERVER_EVENTS.BOARD_UPDATED]: ({ board, organisationInProgressEnabled, features }) => {
        if (board.id !== boardId) return;
        const changed = state.board()?.inProgressEnabled !== board.inProgressEnabled
          || organisationInProgressEnabled !== undefined
          || features !== undefined;
        state.board.set(board);
        if (organisationInProgressEnabled !== undefined) state.organisationInProgressEnabled.set(organisationInProgressEnabled);
        // An organisation or workspace switched a planning feature. The server now reports (or stops
        // reporting) its blocked counts, start dates and clocks, so the resync below refetches them.
        if (features !== undefined) state.features.set(features);
        // The database reconciles all clocks; refetch rather than guessing elapsed working time.
        if (changed) requestResync();
      },
      [SERVER_EVENTS.WORKSPACE_UPDATED]: ({ workspace }) => {
        if (!isCurrentWorkspace(workspace.id)) return;
        // The app shell joins owned workspace rooms while this bridge joins the board room. Consume
        // workspace settings here so an open board updates its governance and inactivity signals
        // immediately, without waiting for a board refresh.
        state.boardLinkingEnabled.set(workspace.boardLinkingEnabled !== false);
        state.notesEnabled.set(workspace.notesEnabled !== false);
        state.inactiveCardsDays.set(workspace.inactiveCardsDays);
        state.inProgressAlertDays.set(workspace.inProgressAlertDays);
        state.workspaceTimeZone.set(workspace.timeZone ?? "UTC");
        if (workspace.boardLinkingEnabled === false) state.hasMirrorsAtHydration.set(false);
        state.updateCardKeyPrefix(workspace.cardKeyPrefix);
      },
      [SERVER_EVENTS.BOARD_MIRROR_CREATED]: ({ mirror }) => {
        if (mirror.sourceBoardId === boardId || mirror.targetBoardId === boardId) options.onBoardMirrorsChanged?.();
      },
      [SERVER_EVENTS.BOARD_MIRROR_UPDATED]: ({ mirror }) => {
        if (mirror.sourceBoardId === boardId || mirror.targetBoardId === boardId) options.onBoardMirrorsChanged?.();
      },
      [SERVER_EVENTS.BOARD_MIRROR_DELETED]: ({ sourceBoardId, targetBoardId }) => {
        if (sourceBoardId === boardId || targetBoardId === boardId) options.onBoardMirrorsChanged?.();
      },
      [SERVER_EVENTS.LIST_CREATED]: ({ workspaceId, list }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.lists.update((ls) => [...ls.filter((l) => l.id !== list.id), list]);
      },
      [SERVER_EVENTS.LIST_UPDATED]: ({ workspaceId, list }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        const previous = state.lists().find((l) => l.id === list.id);
        state.lists.update((ls) => ls.map((l) => (l.id === list.id ? list : l)));
        // Flagging a list back-fills its cards' time-in-progress start from move history on the
        // server (list_backfill_in_progress), which the client cannot reproduce. Resync once.
        if (previous && previous.inProgress !== list.inProgress) requestResync();
      },
      [SERVER_EVENTS.LIST_MOVED]: ({ workspaceId, listId, position }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.lists.update((ls) => ls.map((l) => (l.id === listId ? { ...l, position } : l)));
      },
      [SERVER_EVENTS.LIST_REBALANCED]: ({ workspaceId, positions }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        const positionsById = new Map(positions.map((p) => [p.id, p.position]));
        state.lists.update((ls) =>
          ls.map((l) => {
            const position = positionsById.get(l.id);
            return position ? { ...l, position } : l;
          }),
        );
      },
      [SERVER_EVENTS.LIST_DELETED]: ({ workspaceId, listId }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.lists.update((ls) => ls.filter((l) => l.id !== listId));
        // Deleting a workspace list cascades to its cards and separators in the database. The
        // server emits one list event, so also clear the table/detail caches and recent-card
        // retention here; removing only the lane leaves ghost cards until the next reload.
        for (const card of state.cards().filter((card) => card.listId === listId)) state.removeCard(card.id);
        state.separators.update((items) => items.filter((item) => item.listId !== listId));
      },

      // Both run events carry the full run; a terminal/stalled status in `updated` ends it. Runs are
      // card-scoped detail state, but the tile chip reads them too, so they are stored on BoardState
      // rather than inside the detail object.
      [SERVER_EVENTS.AGENT_RUN_STARTED]: ({ boardId: eventBoardId, cardId, run }) => {
        if (eventBoardId === boardId && acceptsCard(cardId)) state.upsertAgentRun(run);
      },
      [SERVER_EVENTS.AGENT_RUN_UPDATED]: ({ boardId: eventBoardId, cardId, run }) => {
        if (eventBoardId === boardId && acceptsCard(cardId)) state.upsertAgentRun(run);
      },

      [SERVER_EVENTS.CARD_CREATED]: ({ boardId: eventBoardId, card, blockedByCount }) => {
        if (eventBoardId !== boardId || !acceptsCard(card.id)) return;
        // Someone else's new card washes in rather than appearing. Our own may echo back before the
        // POST response, and needs no announcing.
        const arrived = !state.hasCard(card.id) && card.createdById !== this.auth.user()?.id;
        state.addCard(expandWireCard(card), blockedByCount);
        if (arrived) this.cardMotion.land([card.id]);
        // Work done lists creations, list moves and completions. Completions arrive as card:updated;
        // creations and moves only as these events, so each of the three must refresh the view.
        options.onWorkDoneChanged?.();
      },
      [SERVER_EVENTS.CARD_UPDATED]: ({ boardId: eventBoardId, card, blockedByCount }) => {
        if (eventBoardId !== boardId || !acceptsCard(card.id)) return;
        state.updateCard(expandWireCard(card), blockedByCount);
        state.noteCardDetailRealtimeMutation(card.id);
        options.onWorkDoneChanged?.();
      },
      [SERVER_EVENTS.CARD_MOVED]: ({ boardId: eventBoardId, cardId, toListId, position, ...clock }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId) || !state.lists().some((list) => list.id === toListId)) {
          requestResync();
          return;
        }
        // Our own drops already moved the card optimistically, so only a move into a different list
        // is someone else's. Same-list reorders from others stay quiet: the tile barely moves.
        const arrived = state.cardsById().get(cardId)?.listId !== toListId;
        state.moveCard(cardId, toListId, position, clock);
        if (arrived) this.cardMotion.land([cardId]);
        state.touchCardActivity(cardId, false);
        // A concurrent detail fetch contains the card's list/position too. Mark the move so that
        // stale detail cannot put the card back after this realtime event has been applied.
        state.noteCardDetailRealtimeMutation(cardId);
        options.onWorkDoneChanged?.();
      },
      [SERVER_EVENTS.CARD_REBALANCED]: ({ boardId: eventBoardId, positions }) => {
        if (eventBoardId !== boardId) return;
        const acceptedPositions = positions.filter((position) => acceptsCard(position.id));
        if (acceptedPositions.length === 0) return;
        if (acceptedPositions.some((p) => !state.hasCard(p.id))) {
          requestResync();
          return;
        }
        state.rebalanceCards(acceptedPositions);
        // Rebalancing changes every listed card's detail-level position. Track each card separately
        // because detail requests and their stale-response guards are scoped per card.
        for (const { id } of acceptedPositions) state.noteCardDetailRealtimeMutation(id);
      },
      [SERVER_EVENTS.CARD_DELETED]: ({ boardId: eventBoardId, cardId }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId)) {
          requestResync();
          return;
        }
        state.removeCard(cardId);
        if (options.partialCardId === cardId) requestResync();
      },
      [SERVER_EVENTS.CARD_VISIBILITY_GRANTED]: ({ boardId: eventBoardId, cardId }) => {
        if (eventBoardId === boardId && acceptsCard(cardId)) requestResync();
      },
      [SERVER_EVENTS.CARD_VISIBILITY_REVOKED]: ({ boardId: eventBoardId, cardId }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (state.hasCard(cardId)) state.removeCard(cardId);
        // The page owns the open-detail route and closes it as part of its normal resync.
        requestResync();
      },
      [SERVER_EVENTS.SEPARATOR_CREATED]: ({ boardId: eventBoardId, separator }) => {
        if (eventBoardId === boardId && acceptsCollection()) state.addSeparator(separator);
      },
      [SERVER_EVENTS.SEPARATOR_UPDATED]: ({ boardId: eventBoardId, separator }) => {
        if (eventBoardId === boardId && acceptsCollection()) state.updateSeparator(separator);
      },
      [SERVER_EVENTS.SEPARATOR_MOVED]: ({ boardId: eventBoardId, separatorId, toListId, position }) => {
        if (eventBoardId !== boardId || !acceptsCollection()) return;
        if (!state.separatorsById().has(separatorId) || !state.lists().some((list) => list.id === toListId)) {
          requestResync();
          return;
        }
        state.moveSeparator(separatorId, toListId, position);
      },
      [SERVER_EVENTS.SEPARATOR_REBALANCED]: ({ boardId: eventBoardId, positions }) => {
        if (eventBoardId !== boardId || !acceptsCollection()) return;
        if (positions.some((p) => !state.separatorsById().has(p.id))) {
          requestResync();
          return;
        }
        state.rebalanceSeparators(positions);
      },
      [SERVER_EVENTS.SEPARATOR_DELETED]: ({ boardId: eventBoardId, separatorId }) => {
        if (eventBoardId !== boardId || !acceptsCollection()) return;
        if (!state.separatorsById().has(separatorId)) {
          requestResync();
          return;
        }
        state.removeSeparator(separatorId);
      },
      [SERVER_EVENTS.CARD_CUSTOM_FIELD_VALUE_SET]: ({ boardId: eventBoardId, cardId, fieldId, valueText, valueNumber, valueCheckbox, valueDate, valueUrl, valueOptionIds, valueUserIds }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId) || !state.customFields().some((field) => field.id === fieldId)) {
          requestResync();
          return;
        }
        // Optimistic apply and realtime reconcile share the same state mutation path.
        state.upsertCustomFieldValue({
          cardId,
          fieldId,
          valueText: valueText ?? null,
          valueNumber: valueNumber ?? null,
          valueCheckbox: valueCheckbox ?? null,
          valueDate: valueDate ?? null,
          valueUrl: valueUrl ?? null,
          valueOptionIds: valueOptionIds ?? null,
          valueUserIds: valueUserIds ?? null,
          updatedAt: new Date(),
        });
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CUSTOM_FIELD_VALUE_CLEARED]: ({ boardId: eventBoardId, cardId, fieldId }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId)) {
          requestResync();
          return;
        }
        state.clearCustomFieldValue(cardId, fieldId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CUSTOM_FIELD_CREATED]: ({ workspaceId, customField }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.customFields.update((fields) => state.sortCustomFields([...fields.filter((f) => f.id !== customField.id), customField]));
      },
      [SERVER_EVENTS.CUSTOM_FIELD_UPDATED]: ({ workspaceId, customField }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.customFields.update((fields) => state.sortCustomFields(fields.map((f) => (f.id === customField.id ? customField : f))));
      },
      [SERVER_EVENTS.CUSTOM_FIELD_MOVED]: ({ workspaceId, fieldId, position }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.customFields.update((fields) => state.sortCustomFields(fields.map((f) => (f.id === fieldId ? { ...f, position } : f))));
      },
      [SERVER_EVENTS.CUSTOM_FIELD_REBALANCED]: ({ workspaceId, positions }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        const positionsById = new Map(positions.map((p) => [p.id, p.position]));
        state.customFields.update((fields) =>
          state.sortCustomFields(
            fields.map((f) => {
              const position = positionsById.get(f.id);
              return position ? { ...f, position } : f;
            }),
          ),
        );
      },
      [SERVER_EVENTS.CUSTOM_FIELD_DELETED]: ({ workspaceId, fieldId }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.customFields.update((fields) => fields.filter((f) => f.id !== fieldId));
        state.customFieldValues.update((values) => values.filter((v) => v.fieldId !== fieldId));
      },
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_CREATED]: ({ workspaceId, fieldId, option }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.updateFieldOptions(fieldId, (options) => [...options.filter((o) => o.id !== option.id), option]);
      },
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_UPDATED]: ({ workspaceId, fieldId, option }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.updateFieldOptions(fieldId, (options) => options.map((o) => (o.id === option.id ? option : o)));
      },
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_MOVED]: ({ workspaceId, fieldId, optionId, position }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.updateFieldOptions(fieldId, (options) => options.map((o) => (o.id === optionId ? { ...o, position } : o)));
      },
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_REBALANCED]: ({ workspaceId, fieldId, positions }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        const positionsById = new Map(positions.map((p) => [p.id, p.position]));
        state.updateFieldOptions(fieldId, (options) =>
          options.map((o) => {
            const position = positionsById.get(o.id);
            return position ? { ...o, position } : o;
          }),
        );
      },
      [SERVER_EVENTS.CUSTOM_FIELD_OPTION_DELETED]: ({ workspaceId, fieldId, optionId }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.updateFieldOptions(fieldId, (options) => options.filter((o) => o.id !== optionId));
      },
      [SERVER_EVENTS.CARD_LABELS_SET]: ({ boardId: eventBoardId, cardId, labelIds }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId) || labelIds.some((labelId) => !state.cardLabels().some((label) => label.id === labelId))) {
          requestResync();
          return;
        }
        state.cardLabelAssignments.update((as) => [
          ...as.filter((a) => a.cardId !== cardId),
          ...labelIds.map((labelId) => ({ cardId, labelId, assignedAt: new Date() })),
        ]);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_ASSIGNEES_SET]: ({ boardId: eventBoardId, cardId, assigneeIds }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId) || assigneeIds.some((userId) => !state.assignableMembers().some((member) => member.userId === userId))) {
          requestResync();
          return;
        }
        state.setCardAssignees(cardId, assigneeIds);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      // Comment events only carry card identity, so the board state keeps a local count
      // map and folds those deltas back into summary cards when needed.
      [SERVER_EVENTS.COMMENT_CREATED]: ({ boardId: eventBoardId, cardId, comment }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId)) {
          requestResync();
          return;
        }
        if (!state.tryMarkCommentCreate(comment.id)) return;
        state.commentCounts.update((m) => {
          const next = new Map(m);
          next.set(cardId, (next.get(cardId) ?? 0) + 1);
          return next;
        });
      },
      [SERVER_EVENTS.COMMENT_DELETED]: ({ boardId: eventBoardId, cardId, commentId }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId)) {
          requestResync();
          return;
        }
        if (!state.tryMarkCommentDelete(commentId)) return;
        state.commentCounts.update((m) => {
          const prev = m.get(cardId) ?? 0;
          if (prev <= 1) {
            const next = new Map(m);
            next.delete(cardId);
            return next;
          }
          const next = new Map(m);
          next.set(cardId, prev - 1);
          return next;
        });
      },
      [SERVER_EVENTS.CARD_ATTACHMENT_CREATED]: ({ boardId: eventBoardId, attachment }) => {
        if (eventBoardId !== boardId || !acceptsCard(attachment.cardId)) return;
        if (!state.hasCard(attachment.cardId)) {
          requestResync();
          return;
        }
        state.applyAttachmentCreated(attachment, "realtime");
      },
      [SERVER_EVENTS.CARD_ATTACHMENT_DELETED]: ({ boardId: eventBoardId, cardId, attachmentId }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId)) {
          requestResync();
          return;
        }
        if (!state.tryMarkAttachmentDelete(attachmentId)) return;
        state.decrementAttachmentCount(cardId);
        state.cardAttachments.update((as) => as.filter((a) => a.id !== attachmentId));
        state.noteCardDetailRealtimeMutation(cardId);
      },
      // Reactions ride on the detail attachment rows (not the feed) so the activity row, which
      // reads live attachments for its preview, reflects them without a feed refetch.
      [SERVER_EVENTS.CARD_ATTACHMENT_REACTION_ADDED]: ({ boardId: eventBoardId, cardId, attachmentId, type, user }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.cardAttachments.update((as) => as.map((a) => {
          if (a.id !== attachmentId) return a;
          const reactions = [...(a.reactions ?? [])];
          const idx = reactions.findIndex((r) => r.type === type);
          if (idx === -1) {
            reactions.push({ type, count: 1, userIds: [user.id], users: [user] });
          } else if (!reactions[idx].userIds.includes(user.id)) {
            const existing = reactions[idx];
            reactions[idx] = { ...existing, count: existing.count + 1, userIds: [...existing.userIds, user.id], users: [...existing.users, user] };
          } else {
            return a;
          }
          return { ...a, reactions };
        }));
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_ATTACHMENT_REACTION_REMOVED]: ({ boardId: eventBoardId, cardId, attachmentId, type, userId }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.cardAttachments.update((as) => as.map((a) => {
          if (a.id !== attachmentId || !a.reactions?.some((r) => r.type === type && r.userIds.includes(userId))) return a;
          const reactions = a.reactions
            .map((r) => r.type !== type ? r : {
              ...r,
              count: r.count - 1,
              userIds: r.userIds.filter((id) => id !== userId),
              users: r.users.filter((u) => u.id !== userId),
            })
            .filter((r) => r.count > 0);
          return { ...a, reactions };
        }));
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_CREATED]: ({ boardId: eventBoardId, cardId, checklist }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        if (!state.hasCard(cardId)) {
          requestResync();
          return;
        }
        state.addChecklist(cardId, checklist);
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_UPDATED]: ({ boardId: eventBoardId, cardId, checklist }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.updateChecklist(cardId, checklist);
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_MOVED]: ({ boardId: eventBoardId, cardId, checklistId, position }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.moveChecklist(cardId, checklistId, position);
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_REBALANCED]: ({ boardId: eventBoardId, cardId, positions }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        for (const position of positions) state.moveChecklist(cardId, position.id, position.position);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_DELETED]: ({ boardId: eventBoardId, cardId, checklistId, checklistParentItemId, itemCount, completedItemCount }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.removeChecklist(cardId, checklistId, { checklistParentItemId, itemCount, completedItemCount });
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_CREATED]: ({ boardId: eventBoardId, cardId, checklistId, checklistParentItemId, item }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.addChecklistItem(cardId, checklistId, item, checklistParentItemId);
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_UPDATED]: ({ boardId: eventBoardId, cardId, checklistId, checklistParentItemId, item, prevCompletedAt }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.updateChecklistItem(cardId, checklistId, item, prevCompletedAt, checklistParentItemId);
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
        options.onWorkDoneChanged?.();
      },
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_MOVED]: ({ boardId: eventBoardId, cardId, itemId, fromChecklistId, toChecklistId, position }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.moveChecklistItem(cardId, itemId, fromChecklistId, toChecklistId, position);
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_REBALANCED]: ({ boardId: eventBoardId, cardId, checklistId, positions }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.rebalanceChecklistItems(cardId, checklistId, positions);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.CARD_CHECKLIST_ITEM_DELETED]: ({ boardId: eventBoardId, cardId, checklistId, checklistParentItemId, itemId, completedAt }) => {
        if (eventBoardId !== boardId || !acceptsCard(cardId)) return;
        state.removeChecklistItem(cardId, checklistId, itemId, completedAt, checklistParentItemId);
        state.touchCardActivity(cardId);
        state.noteCardDetailRealtimeMutation(cardId);
      },
      [SERVER_EVENTS.BOARD_MEMBER_ADDED]: ({ boardId: eventBoardId, member, user }) => {
        if (eventBoardId !== boardId) return;
        state.upsertBoardMember({
          ...user,
          role: member.role,
          source: "board",
          pinned: member.pinned,
          assignedItemsOnly: member.assignedItemsOnly,
        });
      },
      [SERVER_EVENTS.BOARD_MEMBER_UPDATED]: ({ boardId: eventBoardId, member, user }) => {
        if (eventBoardId !== boardId) return;
        // Board roles drive both edit affordances and assignment eligibility. Apply the full
        // member payload everywhere immediately so an open card detail cannot retain stale access.
        const effectiveUser = {
          ...user,
          role: member.role,
          source: "board" as const,
          pinned: member.pinned,
          assignedItemsOnly: member.assignedItemsOnly,
        };
        state.upsertBoardMember(effectiveUser);
        if (user.userId === options.viewerUserId && (user.role === "editor" || user.role === "observer")) {
          state.viewerRole.set(user.role);
          if (state.viewerAssignedItemsOnly() !== member.assignedItemsOnly) {
            state.viewerAssignedItemsOnly.set(member.assignedItemsOnly);
            requestResync();
          }
        }
      },
      [SERVER_EVENTS.BOARD_MEMBER_REMOVED]: ({ boardId: eventBoardId, userId }) => {
        if (eventBoardId !== boardId) return;
        state.removeBoardMember(userId);
      },
      [SERVER_EVENTS.CARD_LABEL_CREATED]: ({ workspaceId, cardLabel }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.cardLabels.update((ls) => [...ls.filter((l) => l.id !== cardLabel.id), cardLabel]);
      },
      [SERVER_EVENTS.CARD_LABEL_UPDATED]: ({ workspaceId, cardLabel }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.cardLabels.update((ls) => ls.map((l) => (l.id === cardLabel.id ? cardLabel : l)));
      },
      [SERVER_EVENTS.CARD_LABEL_MOVED]: ({ workspaceId, labelId, position }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.cardLabels.update((ls) => ls.map((l) => (l.id === labelId ? { ...l, position } : l)));
      },
      [SERVER_EVENTS.CARD_LABEL_REBALANCED]: ({ workspaceId, positions }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        const positionsById = new Map(positions.map((p) => [p.id, p.position]));
        state.cardLabels.update((ls) =>
          ls.map((l) => {
            const position = positionsById.get(l.id);
            return position ? { ...l, position } : l;
          }),
        );
      },
      [SERVER_EVENTS.CARD_LABEL_DELETED]: ({ workspaceId, labelId }) => {
        if (!isCurrentWorkspace(workspaceId)) return;
        state.cardLabels.update((ls) => ls.filter((l) => l.id !== labelId));
        // The server cascades the label's assignments without a per-card event. Left behind, they
        // would ride along in the next label PUT for those cards and keep counting in label filters.
        state.cardLabelAssignments.update((as) => as.some((a) => a.labelId === labelId) ? as.filter((a) => a.labelId !== labelId) : as);
      },
    };

    // Capture the same reducers that normally reconcile realtime, avoiding a second implementation
    // of checklist/attachment tombstones. Only mutations of a card with a pending read are retained.
    // Mirror events only refresh a status count outside the lanes, so they need no holding.
    const passesDuringDrag = new Set<keyof ServerToClientEvents>([
      SERVER_EVENTS.BOARD_MIRROR_CREATED, SERVER_EVENTS.BOARD_MIRROR_UPDATED, SERVER_EVENTS.BOARD_MIRROR_DELETED,
    ]);
    for (const event of Object.keys(handlers) as Array<keyof ServerToClientEvents>) {
      const handler = handlers[event] as (payload: Parameters<ServerToClientEvents[typeof event]>[0]) => void;
      handlers[event] = ((payload: Parameters<ServerToClientEvents[typeof event]>[0]) => {
        if (!passesDuringDrag.has(event) && holdsDuringDrag()) {
          this.heldWhileDragging = true;
          return;
        }
        state.reconcileDetailEvent(() => handler(payload), (cardId) => {
          // A board rebalance also touches other cards. Replaying it must not revert their later
          // moves just because this one drawer was loading.
          handler(event === SERVER_EVENTS.CARD_REBALANCED && "positions" in payload
            ? { ...payload, positions: payload.positions.filter((position) => position.id === cardId) }
            : payload);
        }, (cardId) => "detailRevisions" in payload ? payload.detailRevisions?.[cardId] : "detailRevision" in payload ? payload.detailRevision : undefined);
      }) as never;
    }
    const unregisterHandlers = registerSocketHandlers(socket, handlers);

    const manageRoom = options.manageRoom !== false;
    // Room membership is ref-counted in SocketService: My Priorities and the app shell may watch
    // this board too, and a raw board:leave from here would eject the socket while their refs still
    // read as joined, silently stopping their realtime until reconnect. The bridge's own join below
    // is only for its acknowledgement (onJoined); joining an already-joined room is a no-op.
    const releaseRoom = manageRoom ? this.sockets.joinBoard(boardId) : null;
    if (manageRoom) {
      socket.on("connect", joinBoard);
      if (socket.connected) joinBoard();
    }

    return () => {
      if (manageRoom) {
        socket.off("connect", joinBoard);
        releaseRoom?.();
      }
      unregisterHandlers();
      this.releaseHeld = null;
      this.heldWhileDragging = false;
    };
  }
}
