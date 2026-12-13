import assert from "node:assert/strict";
import test from "node:test";
import { parseCardUrl } from "./card-reference-syntax.js";
import { createCardReferenceResolver, resolveCardReference } from "./card-reference.js";
import type { KaneraHttpClient } from "./client.js";
import { KaneraApiError } from "./errors.js";

const UUID = "01a04ae9-1526-72ed-9d34-ff4e9cffbe45";
const ORG = "FC6CC2BA92EE24ED";

function fakeHttp(routes: Record<string, unknown>) {
  const requested: string[] = [];
  const http = {
    get(path: string, options?: { query?: Record<string, unknown> }) {
      const key = options?.query ? `${path}?${new URLSearchParams(options.query as Record<string, string>).toString()}` : path;
      requested.push(key);
      if (!(key in routes)) return Promise.reject(new KaneraApiError(404, "NOT_FOUND", "missing"));
      return Promise.resolve(routes[key]);
    },
  } as unknown as KaneraHttpClient;
  return { http, requested };
}

void test("parses canonical card URLs and rejects lookalikes", () => {
  assert.deepEqual(parseCardUrl(`https://app.kanera.app/o/${ORG}/c/mkt-42`), { organisationKey: ORG, cardKey: "MKT-42" });
  assert.equal(parseCardUrl(`https://app.kanera.app/o/${ORG}/board/MKT-42`), null);
  assert.equal(parseCardUrl("javascript:alert(1)//o/x/c/y"), null);
});

void test("a canonical URL resolves through its own organisation, not a global search", async () => {
  // Tenant isolation: the URL names the organisation, so there is nothing to disambiguate.
  const { http, requested } = fakeHttp({ [`/api/v1/organisations/${ORG}/cards/by-key/MKT-42`]: { id: UUID } });
  assert.equal(await resolveCardReference(http, `https://app.kanera.app/o/${ORG}/c/MKT-42`), UUID);
  assert.deepEqual(requested, [`/api/v1/organisations/${ORG}/cards/by-key/MKT-42`]);
});

void test("a bare key resolves via search when exactly one organisation owns it", async () => {
  const { http } = fakeHttp({
    "/api/v1/search?q=MKT-42&limit=20": { cards: [{ cardId: UUID, cardKey: "MKT-42", organisationKey: ORG }] },
  });
  assert.equal(await resolveCardReference(http, "MKT-42"), UUID);
});

void test("a key visible in two organisations is refused rather than guessed at", async () => {
  const other = "01a04ae9-1526-72ed-9d34-ff4e9cffbe46";
  const { http } = fakeHttp({
    "/api/v1/search?q=MKT-42&limit=20": {
      cards: [
        { cardId: UUID, cardKey: "MKT-42", organisationKey: ORG },
        { cardId: other, cardKey: "MKT-42", organisationKey: "AAAAAAAAAAAAAAAA" },
      ],
    },
  });
  const error = await resolveCardReference(http, "MKT-42").catch((e: unknown) => e);
  assert.ok(error instanceof KaneraApiError);
  assert.match(error.message, /ambiguous/u);
});

void test("an incidental search hit is confirmed against its organisation before being accepted", async () => {
  // Search also matches titles and content. A row whose cardKey differs is only a hint about which
  // organisation to ask; it must never be returned as the resolution itself.
  const { http } = fakeHttp({
    "/api/v1/search?q=MKT-42&limit=20": { cards: [{ cardId: "wrong-id", cardKey: "OTHER-9", organisationKey: ORG }] },
    [`/api/v1/organisations/${ORG}/cards/by-key/MKT-42`]: { id: UUID },
  });
  assert.equal(await resolveCardReference(http, "MKT-42"), UUID);
});

void test("a failed resolution is not cached, so a later lookup retries once the card exists", async () => {
  // One long-lived SDK instance: the first lookup runs before the card exists (or before access is
  // granted / while the API is unreachable). Remembering that rejection would pin the instance to
  // "not found" forever; only successes are worth memoising.
  const routes: Record<string, unknown> = {};
  const { http, requested } = fakeHttp(routes);
  const resolve = createCardReferenceResolver(http);

  const first = await resolve("MKT-42").catch((e: unknown) => e);
  assert.ok(first instanceof KaneraApiError);
  assert.equal(first.isNotFound, true);

  routes["/api/v1/search?q=MKT-42&limit=20"] = { cards: [{ cardId: UUID, cardKey: "MKT-42", organisationKey: ORG }] };
  assert.equal(await resolve("MKT-42"), UUID);
  assert.equal(requested.filter((path) => path.startsWith("/api/v1/search")).length, 2);

  // Successes still memoise: a third call issues no request.
  assert.equal(await resolve("mkt-42"), UUID);
  assert.equal(requested.filter((path) => path.startsWith("/api/v1/search")).length, 2);
});

// A long-lived SDK process must keep resolving the right card after its reference cache evicts.
void test("large reference streams evict old keys but retain hot references", async () => {
  const requests: string[] = [];
  const http = { get: async (path: string) => { requests.push(path); return { id: path.split("/").at(-1) }; } } as unknown as KaneraHttpClient;
  const resolve = createCardReferenceResolver(http);
  const url = (n: number) => `https://app.kanera.app/o/${ORG}/c/MKT-${n}`;
  for (let n = 1; n <= 1_100; n += 1) {
    assert.equal(await resolve(url(n)), `MKT-${n}`);
    assert.equal(await resolve(url(1)), "MKT-1");
  }
  assert.equal(requests.filter((path) => path.endsWith("/MKT-1")).length, 1);
  assert.equal(await resolve(url(2)), "MKT-2");
  assert.equal(requests.filter((path) => path.endsWith("/MKT-2")).length, 2);
});


function hangingFetch() {
  const requested: string[] = [];
  // Never answers; settles only when the request's own signal aborts or times out.
  const fetchImpl = ((url: string, init?: RequestInit) => {
    requested.push(url);
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, requested };
}

void test("a card method's signal and timeout also bound the key resolution it starts", async () => {
  // Resolving MKT-42 is a search round trip before the card request itself. A caller that cancels,
  // or asks for a short deadline, must not be left waiting on that hidden first request.
  const { Kanera } = await import("./index.js");
  const { KaneraConnectionError } = await import("./errors.js");

  const cancelled = hangingFetch();
  const kanera = new Kanera({ apiKey: "kanera_u_test", baseUrl: "https://api.example.test", fetch: cancelled.fetchImpl, maxRetries: 0, timeoutMs: 2_000 });
  const controller = new AbortController();
  const reason = new Error("caller gave up");
  const pending = kanera.cards.get("MKT-42", { signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(pending, (error: unknown) => error === reason);

  const slow = hangingFetch();
  const timed = new Kanera({ apiKey: "kanera_u_test", baseUrl: "https://api.example.test", fetch: slow.fetchImpl, maxRetries: 0, timeoutMs: 2_000 });
  await assert.rejects(timed.cards.get("MKT-43", { timeoutMs: 20 }), (error: unknown) =>
    error instanceof KaneraConnectionError && error.timedOut && error.message.includes("20ms"));
});

void test("one caller cancelling a shared resolution does not fail the others waiting on it", async () => {
  let answer!: (value: unknown) => void;
  const http = {
    get: () => new Promise((resolve) => { answer = resolve; }),
  } as unknown as KaneraHttpClient;
  const resolve = createCardReferenceResolver(http);
  const controller = new AbortController();
  const first = resolve(`https://app.kanera.app/o/${ORG}/c/MKT-42`, { signal: controller.signal });
  const second = resolve(`https://app.kanera.app/o/${ORG}/c/MKT-42`);
  controller.abort(new Error("first caller gave up"));
  await assert.rejects(first, /first caller gave up/u);
  answer({ id: UUID });
  assert.equal(await second, UUID);
});

void test("the standalone resolver forwards the signal and timeout to its requests", async () => {
  const seen: unknown[] = [];
  const http = {
    get: (_path: string, options: unknown) => { seen.push(options); return Promise.resolve({ id: UUID }); },
  } as unknown as KaneraHttpClient;
  const signal = new AbortController().signal;
  assert.equal(await resolveCardReference(http, `https://app.kanera.app/o/${ORG}/c/MKT-42`, { signal, timeoutMs: 50 }), UUID);
  assert.deepEqual(seen, [{ signal, timeoutMs: 50 }]);
});
