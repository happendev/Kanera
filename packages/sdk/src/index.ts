import { createCardReferenceResolver } from "./card-reference.js";
import { KaneraHttpClient, type KaneraClientOptions } from "./client.js";
import type { CallOptions, ResourceContext } from "./resources/base.js";
import { Boards, Lists } from "./resources/boards.js";
import { Cards } from "./resources/cards.js";
import { Comments } from "./resources/comments.js";
import { Notes } from "./resources/notes.js";
import { Runs } from "./resources/runs.js";
import { Search } from "./resources/search.js";
import { Separators } from "./resources/separators.js";
import { WebhookEndpoints } from "./resources/webhook-endpoints.js";
import { Work } from "./resources/work.js";
import { WorkspaceTemplates } from "./resources/workspace-templates.js";
import { Automations, Workspaces } from "./resources/workspaces.js";
import type { Session } from "./types.js";

/**
 * The Kanera API client.
 *
 * ```ts
 * const kanera = new Kanera({ apiKey: process.env.KANERA_API_KEY! });
 *
 * const session = await kanera.session();
 * if (session.scope === "read") throw new Error("this credential cannot write");
 *
 * for await (const card of kanera.work.iterateCards()) console.log(card.key, card.title);
 * await kanera.cards.setCompletion("MKT-42", true);
 * ```
 *
 * Card arguments accept a UUID, a human key such as `MKT-42`, or a canonical card URL; keys are
 * memoized in a bounded per-client cache.
 */
export class Kanera {
  readonly http: KaneraHttpClient;
  readonly workspaces: Workspaces;
  readonly workspaceTemplates: WorkspaceTemplates;
  readonly boards: Boards;
  readonly lists: Lists;
  readonly cards: Cards;
  readonly comments: Comments;
  readonly notes: Notes;
  readonly runs: Runs;
  readonly search: Search;
  readonly separators: Separators;
  readonly work: Work;
  readonly automations: Automations;
  readonly webhookEndpoints: WebhookEndpoints;

  constructor(options: KaneraClientOptions) {
    this.http = new KaneraHttpClient(options);
    const ctx: ResourceContext = {
      http: this.http,
      resolveCard: createCardReferenceResolver(this.http),
    };
    this.workspaces = new Workspaces(ctx);
    this.workspaceTemplates = new WorkspaceTemplates(ctx);
    this.boards = new Boards(ctx);
    this.lists = new Lists(ctx);
    this.cards = new Cards(ctx);
    this.comments = new Comments(ctx);
    this.notes = new Notes(ctx);
    this.runs = new Runs(ctx);
    this.search = new Search(ctx);
    this.separators = new Separators(ctx);
    this.work = new Work(ctx);
    this.automations = new Automations(ctx);
    this.webhookEndpoints = new WebhookEndpoints(ctx);
  }

  /**
   * Describe the credential in use. Check `scope` once at start-up: a `read` credential refuses
   * every mutation, and finding that out here is cheaper than finding it out mid-migration.
   */
  session(options: CallOptions = {}): Promise<Session> {
    return this.http.get<Session>("/api/v1/session", options);
  }
}

export default Kanera;

export { KaneraHttpClient } from "./client.js";
export type { KaneraClientOptions, Query, QueryValue, RequestOptions } from "./client.js";
export { KaneraApiError, KaneraConnectionError, isKaneraApiError } from "./errors.js";
export { createCardReferenceResolver, resolveCardReference, type ResolveCardOptions } from "./card-reference.js";
export { isCardReference, parseCardUrl, type CanonicalCardReference } from "./card-reference-syntax.js";
export { paginateCursor, paginateOffset, type OffsetPage, type PageIterator } from "./pagination.js";
export type { CallOptions, ResourceContext } from "./resources/base.js";
export { Boards, Lists, type BoardDetail, type OpenBoardOptions } from "./resources/boards.js";
export {
  BulkCards, CardAttachments, Cards, Checklists,
  type CardExternalRefInput, type BulkCreateCardInput, type ChecklistItemUpdate, type CreateCardInput, type CreateChecklistInput, type CreateChecklistItemInput,
  type CustomFieldValueInput, type DependencyGraphScope, type MoveCardInput, type NewChecklistItemInput, type NewSubChecklistInput,
  type NewSubChecklistItemInput, type UpdateAllChecklistItemsInput, type UpdateCardInput, type UpdateChecklistItemInput,
} from "./resources/cards.js";
export { Comments } from "./resources/comments.js";
export { Notes, type CreateNoteInput, type NoteTarget, type UpdateNoteInput } from "./resources/notes.js";
export { Runs, type RunStepInput, type StartRunInput, type UpdateRunInput } from "./resources/runs.js";
export { Search, type SearchInput } from "./resources/search.js";
export {
  Separators,
  type CreateSeparatorInput, type MoveSeparatorInput, type SeparatorMoveResult, type UpdateSeparatorInput,
} from "./resources/separators.js";
export { Work, type ScheduleScope, type WorkCardsInput, type WorkHistoryInput } from "./resources/work.js";
export { WorkspaceTemplates } from "./resources/workspace-templates.js";
export { Automations, Workspaces, type Automation, type AutomationExecution, type WorkspaceDetail } from "./resources/workspaces.js";
export {
  WebhookEndpoints,
  type CreatedWebhookEndpoint, type CreateWebhookEndpointInput, type UpdateWebhookEndpointInput, type WebhookDelivery, type WebhookEndpoint,
} from "./resources/webhook-endpoints.js";
export * from "./types.js";
export {
  parseWebhook, verifyWebhookSignature, WebhookVerificationError,
  WEBHOOK_EVENT_ID_HEADER, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_TIMESTAMP_HEADER,
  type ParseWebhookInput, type VerifyWebhookInput,
} from "./webhooks.js";
