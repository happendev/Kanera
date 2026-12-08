import { z } from "zod";
import { colorTokenSchema } from "./_colors.js";

export const separatorAnchorItem = z.object({
  type: z.enum(["card", "separator"]),
  id: z.uuid(),
});
export type SeparatorAnchorItem = z.infer<typeof separatorAnchorItem>;

export const createSeparatorBody = z.object({
  title: z.string().max(500).optional(),
  color: colorTokenSchema.nullable().optional(),
  atTop: z.boolean().optional(),
  afterItem: separatorAnchorItem.nullable().optional(),
  beforeItem: separatorAnchorItem.nullable().optional(),
}).refine(
  (v) => !(v.afterItem !== undefined && v.beforeItem !== undefined),
  "provide at most one of afterItem or beforeItem",
).refine(
  (v) => !(v.atTop !== undefined && (v.afterItem !== undefined || v.beforeItem !== undefined)),
  "use either atTop or a typed item anchor",
);
export type CreateSeparatorBody = z.infer<typeof createSeparatorBody>;

export const updateSeparatorBody = z.object({
  title: z.string().max(500).optional(),
  color: colorTokenSchema.nullable().optional(),
}).refine((v) => v.title !== undefined || v.color !== undefined, "provide title or color");
export type UpdateSeparatorBody = z.infer<typeof updateSeparatorBody>;

export const moveSeparatorBody = z
  .object({
    listId: z.uuid(),
    afterItem: separatorAnchorItem.nullable().optional(),
    beforeItem: separatorAnchorItem.nullable().optional(),
  })
  .refine(
    (v) => v.afterItem !== undefined || v.beforeItem !== undefined,
    "provide afterItem or beforeItem",
  )
  .refine(
    (v) => !(v.afterItem !== undefined && v.beforeItem !== undefined),
    "provide only one of afterItem or beforeItem",
  );
export type MoveSeparatorBody = z.infer<typeof moveSeparatorBody>;

/**
 * Bulk reorder of one board's lane in one workflow list, with the outcome of dragging each listed
 * card and separator to the top in turn: they lead the list in the given order and every item left
 * out keeps its position, so a caller can rank the first few items without listing the whole lane.
 */
export const reorderLaneBody = z.object({
  items: z.array(separatorAnchorItem).min(1).max(200),
}).refine(
  (v) => new Set(v.items.map((item) => `${item.type}:${item.id}`)).size === v.items.length,
  "each item may appear only once",
);
export type ReorderLaneBody = z.infer<typeof reorderLaneBody>;

export interface ReorderLaneResponse {
  boardId: string;
  listId: string;
  /** Listed items that moved: all of them, or 0 when the list already started in this order. */
  changed: number;
  /** The listed items in their new order, with their new positions. */
  items: { type: SeparatorAnchorItem["type"]; id: string; position: string }[];
}
