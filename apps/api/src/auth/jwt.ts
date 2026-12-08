import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { refreshTokens, type AuthMethod } from "@kanera/shared/schema";
import { db } from "../db.js";
import { env } from "../env.js";
import { hashOpaqueToken } from "../lib/tokens.js";

const REFRESH_BYTES = 48;
export const REFRESH_REUSE_GRACE_MS = 30_000;

type RefreshRotationResult =
  | { status: "rotated"; userId: string; authMethod: AuthMethod; ssoConnectionId: string | null; fresh: { raw: string; hash: string; expiresAt: Date } }
  | { status: "grace"; userId: string; authMethod: AuthMethod; ssoConnectionId: string | null }
  | { status: "reused"; userId: string }
  | { status: "invalid" };

export function newRefreshToken(): { raw: string; hash: string; expiresAt: Date } {
  const raw = crypto.randomBytes(REFRESH_BYTES).toString("base64url");
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 86_400_000);
  return { raw, hash, expiresAt };
}

export async function rotateRefresh(oldRaw: string): Promise<RefreshRotationResult> {
  const oldHash = hashOpaqueToken(oldRaw);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, oldHash))
      .limit(1)
      // Tabs can present the same cookie simultaneously. Serialize the read and replacement so
      // every follower sees the committed rotation and takes the grace path instead of forking it.
      .for("update");

    if (!existing) {
      return { status: "invalid" };
    }

    if (existing.revokedAt) {
      if (existing.replacedById) {
        const graceExpiresAt = new Date(existing.revokedAt.getTime() + REFRESH_REUSE_GRACE_MS);
        if (graceExpiresAt > new Date()) {
          const [replacement] = await tx
            .select({ id: refreshTokens.id })
            .from(refreshTokens)
            .where(and(
              eq(refreshTokens.id, existing.replacedById),
              eq(refreshTokens.userId, existing.userId),
              isNull(refreshTokens.revokedAt),
              gt(refreshTokens.expiresAt, new Date()),
            ))
            .limit(1);
          // A restored tab or reconnecting socket can race a normal refresh with the same cookie.
          // During a tiny window, accept that old token without rotating again so we do not revoke
          // the brand-new session that the first request just established.
          if (replacement) return { status: "grace", userId: existing.userId, authMethod: existing.authMethod, ssoConnectionId: existing.ssoConnectionId };
        }

        await tx
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.userId, existing.userId), isNull(refreshTokens.revokedAt)));
        return { status: "reused", userId: existing.userId };
      }

      return { status: "invalid" };
    }

    if (existing.expiresAt < new Date()) {
      return { status: "invalid" };
    }

    const fresh = newRefreshToken();
    const [inserted] = await tx
      .insert(refreshTokens)
      // The replacement belongs to the same sign-in, so it keeps the family's auth method.
      .values({ userId: existing.userId, tokenHash: fresh.hash, expiresAt: fresh.expiresAt, authMethod: existing.authMethod, ssoConnectionId: existing.ssoConnectionId })
      .returning({ id: refreshTokens.id });

    await tx
      .update(refreshTokens)
      .set({ revokedAt: new Date(), replacedById: inserted!.id })
      .where(eq(refreshTokens.id, existing.id));

    return { status: "rotated", userId: existing.userId, authMethod: existing.authMethod, ssoConnectionId: existing.ssoConnectionId, fresh };
  });
}
