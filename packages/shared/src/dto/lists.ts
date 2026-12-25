import { z } from "zod";
import { colorTokenSchema } from "./_colors.js";
import { WORKSPACE_ENTITY_NAME_MAX_LENGTH } from "./name-limits.js";
import { createIconSchema, DEFAULT_LIST_ICON, updateIconSchema } from "./_icons.js";

export const createListBody = z.object({
  name: z.string().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH),
  icon: createIconSchema(DEFAULT_LIST_ICON),
  color: colorTokenSchema.nullable().optional(),
  /** Cards in an in-progress list count as actively being worked on and carry a time-in-progress clock. */
  inProgress: z.boolean().optional(),
});
export type CreateListBody = z.infer<typeof createListBody>;

export const updateListBody = z.object({
  name: z.string().min(1).max(WORKSPACE_ENTITY_NAME_MAX_LENGTH).optional(),
  icon: updateIconSchema(DEFAULT_LIST_ICON),
  color: colorTokenSchema.nullable().optional(),
  inProgress: z.boolean().optional(),
});
export type UpdateListBody = z.infer<typeof updateListBody>;

// Matches the numeric(20,10) position columns.
const movedListCard = z.object({ id: z.uuid(), position: z.string().regex(/^-?\d{1,10}(\.\d{1,10})?$/) });
export type MovedListCard = z.infer<typeof movedListCard>;

export const moveListCardsBody = z.object({
  targetListId: z.uuid(),
  boardId: z.uuid().optional(),
  /** Return the moved cards with the positions they left, in the shape `cards` accepts to undo the move. */
  includeCards: z.boolean().optional(),
  /**
   * Move only these cards, to these exact positions, instead of the whole list to the target's top.
   * Undoes an earlier move: cards that have since left the list, or been archived, are skipped.
   */
  cards: z.array(movedListCard).min(1).max(10_000).optional(),
});
export interface MoveListCardsResponse {
  moved: number;
  cards?: MovedListCard[];
}
export type MoveListCardsBody = z.infer<typeof moveListCardsBody>;

export const archiveListCardsBody = z.object({
  boardId: z.uuid().optional(),
});
export type ArchiveListCardsBody = z.infer<typeof archiveListCardsBody>;

export const moveListBody = z
  .object({
    afterListId: z.uuid().nullable().optional(),
    beforeListId: z.uuid().nullable().optional(),
  })
  .refine(
    (v) => v.afterListId !== undefined || v.beforeListId !== undefined,
    "provide afterListId or beforeListId",
  );
export type MoveListBody = z.infer<typeof moveListBody>;
