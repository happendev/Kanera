import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";

// PostgreSQL text cannot store NUL; jsonb also rejects unpaired UTF-16 surrogates. Reject them
// before a write or its side effects, rather than silently changing user-authored text.
const unpairedSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const unpairedSurrogates = new RegExp(unpairedSurrogate.source, "g");

export function assertStorageSafeInput(value: unknown): void {
  // Replay fingerprinting and JSONB serialization recurse later. An otherwise valid 1 MB
  // request can contain thousands of nested arrays and overflow those call stacks.
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (pending.length) {
    const { value: current, depth } = pending.pop()!;
    if (depth > 128) throw new ZodError([{ code: "custom", path: [], message: "validation failed" }]);
    if (typeof current === "string") {
      if (current.includes("\0") || unpairedSurrogate.test(current)) throw new ZodError([{ code: "custom", path: [], message: "validation failed" }]);
    } else if (Array.isArray(current)) {
      for (const entry of current) pending.push({ value: entry, depth: depth + 1 });
    } else if (current && typeof current === "object" && !Buffer.isBuffer(current)) {
      for (const [key, entry] of Object.entries(current)) {
        if (key.includes("\0") || unpairedSurrogate.test(key)) throw new ZodError([{ code: "custom", path: [], message: "validation failed" }]);
        pending.push({ value: entry, depth: depth + 1 });
      }
    }
  }
}

/**
 * Text from an outside source (an imported service, a spreadsheet) exactly as it can be stored.
 * Unlike a request, there is no author to send it back to, and one bad string would fail a whole
 * import: NUL is dropped, an unpaired surrogate becomes U+FFFD, and cutting to `max` never leaves
 * half of an emoji behind.
 */
export function storableText(text: string, max = Infinity): string {
  let value = text.replaceAll("\0", "").replace(unpairedSurrogates, "\uFFFD");
  if (value.length > max) {
    value = value.slice(0, max);
    const last = value.charCodeAt(value.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) value = value.slice(0, -1);
  }
  return value;
}

export function registerInputTextValidation(app: FastifyInstance): void {
  app.addHook("preValidation", async (req) => {
    assertStorageSafeInput(req.params);
    assertStorageSafeInput(req.query);
    assertStorageSafeInput(req.body);
  });
}
