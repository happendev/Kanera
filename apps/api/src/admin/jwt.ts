import { adminRefreshTokens } from "@kanera/shared/schema";
import { env } from "../env.js";
import { newRefreshTokenValue, refreshFamilyRotator, type FreshRefreshToken } from "../lib/refresh-rotation.js";

// Admin sessions use their own table so admin and tenant sessions cannot be confused for one another;
// rotation and reuse-theft handling are shared with tenant sessions in lib/refresh-rotation.ts.
export { REFRESH_REUSE_GRACE_MS as ADMIN_REFRESH_REUSE_GRACE_MS } from "../lib/refresh-rotation.js";

type AdminRefreshRotationResult =
  | { status: "rotated"; adminUserId: string; fresh: FreshRefreshToken }
  | { status: "grace"; adminUserId: string }
  | { status: "reused"; adminUserId: string }
  | { status: "invalid" };

export function newAdminRefreshToken(): FreshRefreshToken {
  return newRefreshTokenValue(env.ADMIN_JWT_REFRESH_TTL_DAYS);
}

const rotateAdminFamily = refreshFamilyRotator({
  table: adminRefreshTokens,
  ownerColumn: adminRefreshTokens.adminUserId,
  ownerId: (row: typeof adminRefreshTokens.$inferSelect) => row.adminUserId,
  ttlDays: () => env.ADMIN_JWT_REFRESH_TTL_DAYS,
  successorValues: (row) => ({ adminUserId: row.adminUserId }),
});

export async function rotateAdminRefresh(oldRaw: string): Promise<AdminRefreshRotationResult> {
  const result = await rotateAdminFamily(oldRaw);
  if (result.status === "invalid") return result;
  const { adminUserId } = result.row;
  if (result.status === "rotated") return { status: "rotated", adminUserId, fresh: result.fresh };
  return { status: result.status, adminUserId };
}
