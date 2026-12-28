import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

/** Compare only after access checks and shaping, including renewed signed media URLs. */
export function conditionalCardResponse<T extends { revision?: string }>(req: FastifyRequest, reply: FastifyReply, body: T): FastifyReply {
  const { revision, ...representation } = body;
  const serializedRepresentation = JSON.stringify(representation);
  const etag = `W/"${createHash("sha256").update(serializedRepresentation).digest("base64url")}"`;
  // The drawer owns a bounded in-memory copy. Do not leave private representations in shared or
  // browser HTTP caches; explicit If-None-Match still permits validation of that in-memory copy.
  reply.header("Cache-Control", "private, no-store");
  reply.header("ETag", etag);
  if (revision) reply.header("X-Card-Revision", revision);
  if (req.headers["if-none-match"]?.split(",").map((value) => value.trim()).includes(etag)) {
    // Returning the reply makes an async handler wait for onSend hooks; returning undefined
    // lets Fastify start a second send while the first 304 is still being prepared.
    return reply.code(304).send();
  }
  // Reuse the representation JSON already serialized for ETag hashing so Fastify does not run a
  // second full JSON.stringify of the same payload on every 200 response.
  const responseJson = revision === undefined
    ? serializedRepresentation
    : serializedRepresentation.length > 2
      ? `{"revision":${JSON.stringify(revision)},${serializedRepresentation.slice(1)}`
      : `{"revision":${JSON.stringify(revision)}}`;
  return reply.type("application/json; charset=utf-8").send(responseJson);
}
