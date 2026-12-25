import { refreshTokens, type AuthMethod } from "@kanera/shared/schema";
import { env } from "../env.js";
import { newRefreshTokenValue, refreshFamilyRotator, type FreshRefreshToken } from "../lib/refresh-rotation.js";

export { REFRESH_REUSE_GRACE_MS } from "../lib/refresh-rotation.js";

type RefreshRotationResult =
  | { status: "rotated"; userId: string; authMethod: AuthMethod; ssoConnectionId: string | null; fresh: FreshRefreshToken }
  | { status: "grace"; userId: string; authMethod: AuthMethod; ssoConnectionId: string | null }
  | { status: "reused"; userId: string }
  | { status: "invalid" };

export function newRefreshToken(): FreshRefreshToken {
  return newRefreshTokenValue(env.JWT_REFRESH_TTL_DAYS);
}

const rotateTenantRefresh = refreshFamilyRotator({
  table: refreshTokens,
  ownerColumn: refreshTokens.userId,
  ownerId: (row: typeof refreshTokens.$inferSelect) => row.userId,
  ttlDays: () => env.JWT_REFRESH_TTL_DAYS,
  // The replacement belongs to the same sign-in, so it keeps the family's auth method.
  successorValues: (row) => ({ userId: row.userId, authMethod: row.authMethod, ssoConnectionId: row.ssoConnectionId }),
});

export async function rotateRefresh(oldRaw: string): Promise<RefreshRotationResult> {
  const result = await rotateTenantRefresh(oldRaw);
  if (result.status === "invalid") return result;
  const { userId, authMethod, ssoConnectionId } = result.row;
  if (result.status === "reused") return { status: "reused", userId };
  if (result.status === "grace") return { status: "grace", userId, authMethod, ssoConnectionId };
  return { status: "rotated", userId, authMethod, ssoConnectionId, fresh: result.fresh };
}
