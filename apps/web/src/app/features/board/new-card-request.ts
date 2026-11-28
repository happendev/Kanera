/**
 * The two ways something outside a board page asks that board to open its card composer. Kept in
 * one place because the shell sends them and the board page receives them, and neither may import
 * the other.
 *
 * - Already on the board: a window event, since the shell sits above the routed page and must not
 *   reach into route-scoped board state.
 * - Elsewhere: `?compose=card`, plus an optional title in history state (never the query string —
 *   it is the user's own text and has no business in a URL or in server logs).
 */
export const NEW_CARD_EVENT = "kanera:new-card";
export const COMPOSE_TITLE_STATE = "kaneraComposeTitle";

export interface NewCardRequest {
  /** Pre-filled card title, e.g. a scratchpad line. */
  title?: string;
}
