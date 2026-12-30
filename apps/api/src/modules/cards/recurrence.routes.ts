import { dto } from "@kanera/shared";
import { cards } from "@kanera/shared/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { assertCardAccess } from "../../lib/access.js";
import { assertCardActive } from "../../lib/card-guards.js";
import { emitRecurrenceCard } from "../../lib/card-recurrence.js";
import { notFound } from "../../lib/errors.js";
import { boardMediaTenants } from "../../lib/media-keys.js";
import { clearCardRecurrence, getCardRecurrence, setCardRecurrence } from "./card-recurrence.js";
import { loadEditableCard } from "./route-support.js";

/** A card's repeat rule. Called from `cardRoutes`, so the public API exposes the same handlers. */
export function cardRecurrenceRoutes(app: FastifyInstance) {
  app.get("/cards/:id/recurrence", async (req): Promise<dto.CardRecurrenceDetail> => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const [card] = await db.select().from(cards).where(eq(cards.id, id)).limit(1);
    if (!card) throw notFound();
    await assertCardAccess(req.auth, card);
    return getCardRecurrence({ auth: req.auth, card });
  });

  app.put("/cards/:id/recurrence", async (req): Promise<dto.CardRecurrenceDetail> => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const body = dto.setCardRecurrenceBody.parse(req.body);
    const { card, ctx } = await loadEditableCard(req.auth, id);
    assertCardActive(card);
    const result = await setCardRecurrence({ auth: req.auth, card, ctx, body });
    await emitRecurrenceCard(result.card, result.activity, boardMediaTenants(ctx.clientId, req.auth.cid));
    return getCardRecurrence({ auth: req.auth, card: result.card });
  });

  app.delete("/cards/:id/recurrence", async (req): Promise<dto.CardRecurrenceDetail> => {
    const { id } = dto.uuidParams("id").parse(req.params);
    const { card, ctx } = await loadEditableCard(req.auth, id);
    assertCardActive(card);
    const result = await clearCardRecurrence({ auth: req.auth, card, ctx });
    if (result.activity) await emitRecurrenceCard(result.card, result.activity, boardMediaTenants(ctx.clientId, req.auth.cid));
    return getCardRecurrence({ auth: req.auth, card: result.card });
  });
}
