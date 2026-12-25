import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "../db.js";
import { hashOpaqueToken } from "./tokens.js";

const REFRESH_BYTES = 48;
const DAY_MS = 86_400_000;

/**
 * How long a just-rotated refresh token stays acceptable. A restored tab or reconnecting socket can
 * race a normal refresh with the same cookie; inside this window the old token is accepted without
 * rotating again, so the brand-new session the first request established is not revoked as theft.
 */
export const REFRESH_REUSE_GRACE_MS = 30_000;

export interface FreshRefreshToken {
  raw: string;
  hash: string;
  expiresAt: Date;
}

export function newRefreshTokenValue(ttlDays: number): FreshRefreshToken {
  const raw = crypto.randomBytes(REFRESH_BYTES).toString("base64url");
  return { raw, hash: hashOpaqueToken(raw), expiresAt: new Date(Date.now() + ttlDays * DAY_MS) };
}

/** Columns every refresh-token family table shares. */
interface RefreshFamilyRow {
  id: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
}

type RefreshFamilyTable = PgTable & {
  id: AnyPgColumn;
  tokenHash: AnyPgColumn;
  expiresAt: AnyPgColumn;
  revokedAt: AnyPgColumn;
  replacedById: AnyPgColumn;
};

export type RefreshRotation<Row> =
  | { status: "rotated"; row: Row; fresh: FreshRefreshToken }
  | { status: "grace"; row: Row }
  | { status: "reused"; row: Row }
  | { status: "invalid" };

interface RefreshFamilyStore<Table extends RefreshFamilyTable, Row extends RefreshFamilyRow> {
  table: Table;
  /** Column naming the family's owner; reuse revokes every live token it owns. */
  ownerColumn: AnyPgColumn;
  ownerId: (row: Row) => string;
  ttlDays: () => number;
  /** Columns the successor carries forward from the token it replaces (owner, sign-in method, …). */
  successorValues: (row: Row) => Record<string, unknown>;
}

/**
 * Rotation and reuse detection for one refresh-token table. Tenant sessions (`refresh_token`) and
 * admin sessions (`admin_refresh_token`) keep separate tables so the two can never be confused for
 * one another, but must share this logic exactly: a drift in the grace window or theft handling on
 * either surface would be a security bug.
 */
export function refreshFamilyRotator<Table extends RefreshFamilyTable, Row extends RefreshFamilyRow>(
  store: RefreshFamilyStore<Table, Row>,
) {
  const { table } = store;
  return async function rotate(oldRaw: string): Promise<RefreshRotation<Row>> {
    const oldHash = hashOpaqueToken(oldRaw);
    return db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(table as PgTable)
        .where(eq(table.tokenHash, oldHash))
        .limit(1)
        // Tabs can present the same cookie simultaneously. Serialize the read and replacement so
        // every follower sees the committed rotation and takes the grace path instead of forking it.
        .for("update") as unknown as Row[];

      if (!existing) return { status: "invalid" };

      if (existing.revokedAt) {
        // A revoked token that was never replaced was signed out, not rotated: plainly invalid.
        if (!existing.replacedById) return { status: "invalid" };

        if (existing.revokedAt.getTime() + REFRESH_REUSE_GRACE_MS > Date.now()) {
          const [replacement] = await tx
            .select({ id: table.id })
            .from(table as PgTable)
            .where(and(
              eq(table.id, existing.replacedById),
              eq(store.ownerColumn, store.ownerId(existing)),
              isNull(table.revokedAt),
              gt(table.expiresAt, new Date()),
            ))
            .limit(1);
          if (replacement) return { status: "grace", row: existing };
        }

        // A rotated token presented again after the grace window means the cookie was copied. Revoke
        // the owner's whole family so the thief and the victim both have to sign in again.
        await tx
          .update(table)
          .set({ revokedAt: new Date() } as never)
          .where(and(eq(store.ownerColumn, store.ownerId(existing)), isNull(table.revokedAt)));
        return { status: "reused", row: existing };
      }

      if (existing.expiresAt < new Date()) return { status: "invalid" };

      const fresh = newRefreshTokenValue(store.ttlDays());
      const [inserted] = await tx
        .insert(table)
        .values({ ...store.successorValues(existing), tokenHash: fresh.hash, expiresAt: fresh.expiresAt } as never)
        .returning({ id: table.id }) as { id: string }[];

      await tx
        .update(table)
        .set({ revokedAt: new Date(), replacedById: inserted!.id } as never)
        .where(eq(table.id, existing.id));

      return { status: "rotated", row: existing, fresh };
    });
  };
}
