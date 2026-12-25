import { timingSafeEqual } from "node:crypto";

/**
 * Compare secrets (signatures, tokens, shared secrets) without leaking how many leading bytes match.
 * `crypto.timingSafeEqual` throws on a length mismatch, so the length check comes first; that reveals
 * only the length, which every caller's format already fixes or makes public.
 */
export function constantTimeEqual(left: string | Buffer, right: string | Buffer): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
