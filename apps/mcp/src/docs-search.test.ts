import assert from "node:assert/strict";
import test from "node:test";
import { KaneraDocsSearch } from "./docs-search.js";

const index = {
  version: 1,
  entries: [
    {
      title: "Board Syncing",
      section: "How a board mirror works",
      url: "https://www.kanera.app/docs/board-syncing#how-a-board-mirror-works",
      text: "A board mirror sends selected source cards to a target board. Existing cards are not copied when the mirror is created.",
    },
    {
      title: "Automations",
      section: "Card enters list",
      url: "https://www.kanera.app/docs/automations#card-enters-list",
      text: "This trigger runs when a card enters a selected workspace list.",
    },
    {
      title: "Roles and Permissions",
      section: "Board roles",
      url: "https://www.kanera.app/docs/user-roles#board-roles",
      text: "Editors can change cards while Observers have read-only access.",
    },
  ],
};

function jsonResponse(body: unknown = index) {
  return new Response(JSON.stringify(body), { status: 200 });
}

void test("documentation search ranks section matches and returns bounded source excerpts", async () => {
  const search = new KaneraDocsSearch({ fetchImpl: async () => jsonResponse() });
  const result = await search.search("how do board mirrors work", 2);

  assert.equal(result.query, "how do board mirrors work");
  assert.equal(result.results.length, 2);
  assert.deepEqual(result.results[0], {
    title: "Board Syncing",
    section: "How a board mirror works",
    url: "https://www.kanera.app/docs/board-syncing#how-a-board-mirror-works",
    excerpt: "A board mirror sends selected source cards to a target board. Existing cards are not copied when the mirror is created.",
  });
});

void test("documentation search rejects malformed or untrusted indexes", async () => {
  const search = new KaneraDocsSearch({
    fetchImpl: async () => jsonResponse({
      version: 1,
      entries: [{ title: "Bad", section: null, url: "https://example.com/docs/bad", text: "bad" }],
    }),
  });

  await assert.rejects(() => search.search("bad", 5), (error: unknown) => (
    error instanceof Error
    && "code" in error
    && error.code === "DOCS_UNAVAILABLE"
  ));
});
