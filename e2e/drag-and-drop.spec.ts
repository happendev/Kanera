import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { boardIdOf, expectBoardLoaded, openBoard, cardTile, createCard, expectCardTileMounted } from "./support/ui";
import { execFileSync } from "node:child_process";
import path from "node:path";

/** A list's card drop container; `dl-<listId>` is the CDK drop-list id the board renders. */
function listCards(page: Page, listId: string): Locator {
  return page.locator(`[id="dl-${listId}"]`);
}

/** The given titles in the order their tiles render in the list; titles not in it are omitted. */
async function renderedOrder(page: Page, listId: string, titles: string[]): Promise<string[]> {
  const tiles = await listCards(page, listId).locator("k-card").allInnerTexts();
  return tiles.flatMap((text) => titles.filter((title) => text.includes(title)));
}

/**
 * Drags with real pointer events. The CDK needs movement past its 5px threshold before it starts a
 * drag, then intermediate moves so it can compute the sort position; a single jump would drop in
 * place. Mouse drags have no start delay (only touch waits 600ms, card-drag-scroll.ts).
 *
 * The pointer approaches the target from the side it should land on, the way a person lines up a
 * drop: CDK places the item by where the pointer enters a list, so a diagonal path that happens to
 * cross the lower half of the target first would legitimately land after it.
 */
async function dragCard(page: Page, card: Locator, target: Locator, side: "above" | "below") {
  await holdCardOver(page, card, target, side);
  await releaseCard(page);
}

/**
 * Starts a drag and parks the pointer over the target without releasing, so the test can act
 * mid-drag. `grab` is where the pointer goes down: the tile itself, or a table row's drag handle.
 */
async function holdCardOver(page: Page, grab: Locator, target: Locator, side: "above" | "below") {
  // Mouse coordinates do not scroll a tile into view like locator actions do.
  await target.scrollIntoViewIfNeeded();
  await grab.scrollIntoViewIfNeeded();
  await expect(grab).toBeInViewport();
  await expect(target).toBeInViewport();
  const from = (await grab.boundingBox())!;
  const to = (await target.boundingBox())!;
  const startX = from.x + from.width / 2;
  const startY = from.y + from.height / 2;
  const endX = to.x + to.width / 2;
  const endY = side === "below" ? to.y + to.height * 0.8 : to.y + to.height * 0.2;
  const approachY = side === "below" ? to.y + to.height + 12 : to.y - 12;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY + 8, { steps: 4 });
  await page.mouse.move(startX, approachY, { steps: 15 });
  await page.mouse.move(endX, approachY, { steps: 15 });
  await page.mouse.move(endX, endY, { steps: 10 });
}

async function releaseCard(page: Page) {
  const moved = page.waitForResponse((response) => /\/api\/cards\/[^/]+\/move$/.test(response.url()) && response.request().method() === "POST");
  await page.mouse.up();
  expect((await moved).ok()).toBe(true);
}

test("dragged cards reorder within and across lists for every viewer and after reload", async ({ page, testWorkspace, signIn, pageAs, apiAs, uniqueName }) => {
  const first = uniqueName("E2E drag first");
  const second = uniqueName("E2E drag second");
  const titles = [first, second];
  await signIn(page, "amelia");
  const boardId = await boardIdOf(page, testWorkspace.boardName);

  // Setup through the API: the subject is the drag, not card creation. Default placement is the
  // bottom of the list, so the two cards start adjacent and in creation order.
  const api = await apiAs("amelia");
  const board = await api.get(`/api/boards/${boardId}?includeCards=false`);
  const { lists } = (await board.json()) as { lists: { id: string; name: string }[] };
  const listId = (name: string) => lists.find((list) => list.name === name)!.id;
  const backlog = listId("Backlog");
  const wishlist = listId("Wishlist");
  for (const title of titles) {
    const created = await api.post(`/api/boards/${boardId}/lists/${backlog}/cards`, { data: { title } });
    expect(created.ok(), await created.text()).toBe(true);
  }

  const target = await api.post(`/api/boards/${boardId}/lists/${wishlist}/cards`, { data: { title: uniqueName("Wishlist anchor") } });
  expect(target.ok(), await target.text()).toBe(true);

  const viewer = await pageAs("marcus");
  await openBoard(page, testWorkspace.boardName);
  await openBoard(viewer, testWorkspace.boardName);
  await expect.poll(() => renderedOrder(page, backlog, titles)).toEqual([first, second]);
  await expect.poll(() => renderedOrder(viewer, backlog, titles)).toEqual([first, second]);

  const tile = (p: Page, title: string) => p.locator("k-card").filter({ hasText: title });

  // Reorder inside one list: the viewer's copy only changes through the server's card:moved event.
  await dragCard(page, tile(page, first), tile(page, second), "below");
  await expect.poll(() => renderedOrder(page, backlog, titles)).toEqual([second, first]);
  await expect.poll(() => renderedOrder(viewer, backlog, titles)).toEqual([second, first]);

  // Move across lists, onto the top of Wishlist.
  const wishlistTop = listCards(page, wishlist).locator("k-card").first();
  await dragCard(page, tile(page, first), wishlistTop, "above");
  await expect.poll(() => renderedOrder(page, wishlist, titles)).toEqual([first]);
  await expect.poll(() => renderedOrder(viewer, wishlist, titles)).toEqual([first]);
  await expect.poll(() => renderedOrder(viewer, backlog, titles)).toEqual([second]);
  const wishlistTitles = await listCards(viewer, wishlist).locator("k-card").allInnerTexts();
  expect(wishlistTitles[0], "dropped above the first Wishlist card").toContain(first);

  // Positions are persisted server-side, not just held in either client's state.
  for (const p of [page, viewer]) {
    await p.reload();
    await expectBoardLoaded(p, testWorkspace.boardName);
    await expect.poll(() => renderedOrder(p, wishlist, titles)).toEqual([first]);
    await expect.poll(() => renderedOrder(p, backlog, titles)).toEqual([second]);
    expect((await listCards(p, wishlist).locator("k-card").allInnerTexts())[0]).toContain(first);
  }
});

/**
 * A teammate's change landing mid-drag must not move the lanes under the pointer. CDK measured the
 * drop list when the drag started; a card inserted above the hover point shifts every tile down
 * while CDK still sorts against the old geometry, so the drop would commit one slot off from the
 * placeholder the person is looking at. Every surface that drags cards holds realtime changes for
 * the duration of the drag and converges with one refresh once the card is released: the board's
 * kanban and table through its socket bridge, My Cards' kanban and table through its own state.
 */
// `positional`: the surface orders rows by position, so the drop lands at an exact slot. My Cards'
// table always sorts by a field (due date by default), so a cross-list drop there only changes the
// card's list; its rows still must not shift under the pointer.
// One surface per state holder: the board's kanban (board socket bridge, positional drops) and My
// Cards' table (its own state, list-grouped rows, non-positional drops).
const MID_DRAG_SURFACES = [
  { name: "the board", route: "board", display: "kanban", positional: true },
  { name: "My Cards' table", route: "my-cards", display: "table", positional: false },
] as const;

for (const surface of MID_DRAG_SURFACES) {
  test(`a teammate's card arriving mid-drag on ${surface.name} waits until the drop, which lands where it was aimed`, async ({ page, testWorkspace, signIn, pageAs, apiAs, uniqueName }) => {
    const dragged = uniqueName("E2E mid-drag card");
    const anchor = uniqueName("E2E mid-drag anchor");
    const arriving = uniqueName("E2E mid-drag arrival");
    const titles = [dragged, anchor, arriving];
    await signIn(page, "amelia");
    const boardId = await boardIdOf(page, testWorkspace.boardName);

    const api = await apiAs("amelia");
    // My Cards shows the viewer's assigned cards, so every card in the scenario is Amelia's.
    const me = await api.get("/api/me");
    const { id: ameliaId } = (await me.json()) as { id: string };
    const board = await api.get(`/api/boards/${boardId}?includeCards=false`);
    const { lists } = (await board.json()) as { lists: { id: string; name: string }[] };
    const listId = (name: string) => lists.find((list) => list.name === name)!.id;
    const backlog = listId("Backlog");
    const wishlist = listId("Wishlist");
    for (const [list, title] of [[backlog, dragged], [wishlist, anchor]] as const) {
      const created = await api.post(`/api/boards/${boardId}/lists/${list}/cards`, { data: { title, assigneeIds: [ameliaId] } });
      expect(created.ok(), await created.text()).toBe(true);
    }

    // Marcus watches the board's kanban as the fan-out witness: once his board shows the arrival,
    // the server has emitted the event, so Amelia's socket has it too.
    const viewer = await pageAs("marcus");
    await openBoard(viewer, testWorkspace.boardName);
    await expect.poll(() => renderedOrder(viewer, wishlist, titles)).toEqual([anchor]);

    if (surface.route === "board") await openBoard(page, testWorkspace.boardName);
    else {
      // My Cards opens on the overview; its kanban is one switch away.
      await page.goto("/my-cards");
      await page.getByRole("button", { name: "Board view", exact: true }).click();
    }
    // Both surfaces now show their kanban. Wait for its lanes before switching: the board ignores a
    // view change until its payload has hydrated, and the heading alone renders earlier than that.
    await expect.poll(() => renderedOrder(page, wishlist, titles)).toEqual([anchor]);
    const table = surface.display === "table";
    if (table) {
      await page.getByRole("button", { name: /^Table( view)?$/ }).click();
      await expect(page.locator("k-board-table-view")).toBeVisible();
    }
    if (table && surface.route === "my-cards") {
      // My Cards groups by due date until told otherwise; only list groups accept a dropped row.
      await page.locator(".menu-anchor .k-toolbar-trigger").filter({ has: page.locator(".ti-layout-rows") }).click();
      await page.locator("k-anchored-picker").getByRole("option", { name: "List" }).click();
    }

    const item = (title: string) => table
      ? page.locator("k-board-table-view .tv-row").filter({ hasText: title })
      : page.locator("k-card").filter({ hasText: title });
    const grab = (title: string) => table ? item(title).locator(".tv-drag-handle") : item(title);
    // The table groups rows by list; the group is found through the anchor row it holds.
    const wishlistOrder = () => table
      ? page.locator("k-board-table-view .tv-run-rows").filter({ has: page.locator(".tv-row", { hasText: anchor }) }).locator(".tv-row").allInnerTexts()
        .then((rows) => rows.flatMap((text) => titles.filter((title) => text.includes(title))))
      : renderedOrder(page, wishlist, titles);
    await expect.poll(wishlistOrder).toEqual([anchor]);
    await expect(item(dragged)).toBeVisible();

    // Amelia lines up a drop directly above the anchor and holds there.
    await holdCardOver(page, grab(dragged), item(anchor), "above");

    // Marcus puts a new card at the top of the same list while she is still holding.
    const marcus = await apiAs("marcus");
    const arrived = await marcus.post(`/api/boards/${boardId}/lists/${wishlist}/cards`, { data: { title: arriving, atTop: true, assigneeIds: [ameliaId] } });
    expect(arrived.ok(), await arrived.text()).toBe(true);
    await expect.poll(() => renderedOrder(viewer, wishlist, titles)).toEqual([arriving, anchor]);
    // Her view must not shift under the pointer: the arrival stays out of the DOM until she lets go.
    await page.waitForTimeout(300);
    await expect(item(arriving)).toHaveCount(0);

    await releaseCard(page);

    // The drop lands where it was aimed (directly above the anchor), and the held arrival then shows.
    const settled = (order: string[]) => surface.positional ? order : [...order].sort();
    const expected = settled([arriving, dragged, anchor]);
    await expect.poll(async () => settled(await wishlistOrder())).toEqual(expected);
    if (surface.positional) await expect.poll(() => renderedOrder(viewer, wishlist, titles)).toEqual(expected);
    await expect(item(dragged)).toHaveCount(1);

    // Persisted, not just held in either client's state.
    const persisted = await api.post(`/api/boards/${boardId}/open`);
    expect(persisted.ok(), await persisted.text()).toBe(true);
    const { cards } = (await persisted.json()) as { cards: { title: string; listId: string; position: string }[] };
    const inWishlist = cards.filter((card) => card.listId === wishlist && titles.includes(card.title))
      .sort((a, b) => Number(a.position) - Number(b.position)).map((card) => card.title);
    expect(settled(inWishlist)).toEqual(expected);
  });
}

// The hover strip between two lane items offers "add card" and "add separator" at that exact spot.
// The separator must be created with an `afterItem` anchor (not appended to the lane), open no
// title editor, reach another viewer in the same position, and keep that position after a reload.
test("a separator inserted between two cards lands there for every viewer", async ({ page, testWorkspace, signIn, pageAs, uniqueName }) => {
  const first = uniqueName("E2E insert above");
  const second = uniqueName("E2E insert below");
  await signIn(page, "amelia");
  const member = await pageAs("marcus");
  await openBoard(page, testWorkspace.boardName);
  await openBoard(member, testWorkspace.boardName);

  await createCard(page, first);
  await createCard(page, second);

  const firstTile = cardTile(page, first);
  // The strip is the lane child directly after the first card. Only hovering opens it.
  const strip = firstTile.locator("xpath=following-sibling::*[1][contains(@class, 'lane-insert')]");
  await strip.hover();
  const createResponse = page.waitForResponse((response) =>
    response.request().method() === "POST" && /\/boards\/[^/]+\/lists\/[^/]+\/separators$/.test(new URL(response.url()).pathname),
  );
  await strip.getByRole("button", { name: "Add separator here" }).click();
  const response = await createResponse;
  const body = response.request().postDataJSON() as { afterItem?: { type: string; id: string }; atTop?: boolean; color?: string | null };
  expect(body.afterItem?.type).toBe("card");
  expect(body.atTop).toBeUndefined();
  // Added ready-made: no title editor opens.
  await expect(page.getByPlaceholder("Separator title")).toHaveCount(0);

  const itemAfter = async (viewer: typeof page, title: string) =>
    cardTile(viewer, title).evaluate((tile) => {
      // Skip the insert strip; the next lane item is a k-card or k-separator.
      let next = tile.nextElementSibling;
      while (next && next.tagName !== "K-CARD" && next.tagName !== "K-SEPARATOR") next = next.nextElementSibling;
      return next?.tagName ?? null;
    });

  await expect.poll(() => itemAfter(page, first)).toBe("K-SEPARATOR");
  await expectCardTileMounted(member, first);
  await expect.poll(() => itemAfter(member, first)).toBe("K-SEPARATOR");

  await page.reload();
  await expectBoardLoaded(page, testWorkspace.boardName);
  await expectCardTileMounted(page, first);
  await expect.poll(() => itemAfter(page, first)).toBe("K-SEPARATOR");

  await firstTile.scrollIntoViewIfNeeded();
  await strip.hover();
  await page.screenshot({ path: test.info().outputPath("lane-insert-strip.png") });
});

// Legacy cross-board positions can tie, but today's API/import paths deliberately avoid creating
// ties. Set up that historical state directly in the isolated E2E database, on test-owned cards
// only. The mutation under test still travels through the UI/API and must rebalance all neighbours.
test("a card inserted between two tied cross-board cards in My Cards lands there", async ({ page, testWorkspace, apiAs, signIn, uniqueName }) => {
  const api = await apiAs("amelia");
  const me = await (await api.get("/api/me")).json() as { id: string };
  const boardIds = [testWorkspace.boardId];
  for (const index of [2, 3]) boardIds.push(await testWorkspace.addBoard(uniqueName(`Tied board ${index}`)));
  const cardIds: string[] = [];
  for (const [index, boardId] of boardIds.entries()) {
    const created = await api.post(`/api/boards/${boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
      data: { title: uniqueName(`Tied card ${index}`), assigneeIds: [me.id] },
    });
    expect(created.ok(), await created.text()).toBe(true);
    cardIds.push((await created.json() as { id: string }).id);
  }
  for (const id of cardIds) expect(id).toMatch(/^[0-9a-f-]{36}$/);
  const output = execFileSync("docker", [
    "compose", "-p", "kanera-e2e", "-f", path.join(__dirname, "../docker-compose.e2e.yml"),
    "exec", "-T", "postgres", "psql", "-U", "kanera_test", "-d", "kanera_test_e2e", "-v", "ON_ERROR_STOP=1", "-At", "-c",
    `UPDATE card SET position = 1000 WHERE id IN (${cardIds.map((id) => `'${id}'`).join(",")}) RETURNING id`,
  ], { encoding: "utf8", timeout: 10_000 });
  expect(output).toContain("UPDATE 3");
  const title = uniqueName("E2E My Cards insert");
  await signIn(page, "amelia", "/my-cards");
  await page.getByRole("button", { name: "Board view" }).click();
  // A single-workspace view omits the heading; scope by its stable workspace ID.
  const lane = page
    .locator(`#workspace-board-${testWorkspace.id}`)
    .locator("k-list")
    .filter({ hasText: "Backlog" });
  await expect(lane.locator("k-card")).toHaveCount(3);

  const laneTitles = () => lane.locator("k-card .card-title-text").allInnerTexts();
  const before = await laneTitles();
  const below = before[1]!;
  const opened = await api.post(`/api/boards/${boardIds[0]}/open`);
  expect((await opened.json() as { cards: { position: string }[] }).cards[0]!.position).toBe("1000.0000000000");

  // The strip directly above the lower card is the "between" insert point.
  const strip = lane.locator("k-card").filter({ hasText: below }).locator("xpath=preceding-sibling::*[1][contains(@class, 'lane-insert')]");
  await strip.hover();
  await strip.getByRole("button", { name: "Add card here" }).click();
  const composer = page.getByRole("dialog", { name: "New card" });
  await composer.locator("textarea.cmp-title-input").fill(title);
  const createRequest = page.waitForRequest((request) =>
    request.method() === "POST" && /\/boards\/[^/]+\/lists\/[^/]+\/cards$/.test(new URL(request.url()).pathname),
  );
  await composer.getByRole("button", { name: "Create card" }).click();
  const body = (await createRequest).postDataJSON() as { afterItem?: { type: string }; globalWorkUserId?: string };
  expect(body.afterItem?.type).toBe("card");
  expect(body.globalWorkUserId).toBeTruthy();
  await expect(composer).toBeHidden();

  // The new card sits between its two neighbours, and the rebalance that made room for it did not
  // reorder anything else in the merged lane.
  const expected = [...before.slice(0, before.indexOf(below)), title, ...before.slice(before.indexOf(below))];
  await expect.poll(laneTitles).toEqual(expected);

  await page.reload();
  await expect(lane.locator("k-card").filter({ hasText: title })).toBeVisible();
  await expect.poll(laneTitles).toEqual(expected);
  await lane.screenshot({ path: test.info().outputPath("my-cards-lane-insert.png") });
});

// A bulk reorder (MCP lists.reorder, CLI, SDK) reaches open boards only through the rebalance
// events clients already apply. Another viewer must see the new lane order live, separators
// included, and it must survive a reload.
test("reordering a list in one request updates another viewer's board live", async ({ testWorkspace, apiAs, pageAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const listId = testWorkspace.lists.get("Backlog");
  const titles = [uniqueName("E2E rank one"), uniqueName("E2E rank two"), uniqueName("E2E rank three")];
  const cardIds: string[] = [];
  for (const title of titles) {
    const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/cards`, { data: { title } });
    expect(created.ok(), await created.text()).toBe(true);
    cardIds.push((await created.json() as { id: string }).id);
  }
  const separatorTitle = uniqueName("E2E rank divider");
  const separator = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/separators`, { data: { title: separatorTitle } });
  expect(separator.ok(), await separator.text()).toBe(true);
  const separatorId = (await separator.json() as { id: string }).id;

  const member = await pageAs("marcus");
  await openBoard(member, testWorkspace.boardName);
  for (const title of titles) await expectCardTileMounted(member, title);

  const laneOrder = (viewer: Page) => viewer.locator("k-list").filter({ hasText: titles[0]! }).evaluate((list, names) => {
    const items = Array.from(list.querySelectorAll("k-card, k-separator"), (element) => element.textContent ?? "");
    return items.map((text) => names.find((name) => text.includes(name))).filter((name): name is string => Boolean(name));
  }, [...titles, separatorTitle]);
  await expect.poll(async () => (await laneOrder(member)).length).toBe(4);

  const reordered = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${listId}/reorder`, {
    data: { items: [{ type: "card", id: cardIds[0] }, { type: "separator", id: separatorId }, { type: "card", id: cardIds[1] }] },
  });
  expect(reordered.ok(), await reordered.text()).toBe(true);

  const expected = [titles[0], separatorTitle, titles[1], titles[2]];
  await expect.poll(() => laneOrder(member)).toEqual(expected);
  await member.screenshot({ path: test.info().outputPath("lane-reorder-live.png") });

  await member.reload();
  await expectBoardLoaded(member, testWorkspace.boardName);
  await expectCardTileMounted(member, titles[0]!);
  await expect.poll(() => laneOrder(member)).toEqual(expected);
});
