import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./support/scenario";
import { boardIdOf, openBoard } from "./support/ui";

// The Dependencies view. The blocker lives on E2E secondary board and the chain is viewed from
// E2E primary board, so the map can only learn about it by walking across boards, and a second
// member's open map can only change through realtime from boards it joined for the walk.

type CreatedCard = { id: string; key: string; title: string; workspaceId: string };

async function createCardOnBoard(page: Page, api: APIRequestContext, boardName: string, title: string): Promise<CreatedCard> {
  const boardId = await boardIdOf(page, boardName);
  const board = await api.get(`/api/boards/${boardId}?includeCards=false`);
  const { lists } = (await board.json()) as { lists: { id: string; name: string }[] };
  const backlog = lists.find((list) => list.name === "Backlog") ?? lists[0]!;
  const created = await api.post(`/api/boards/${boardId}/lists/${backlog.id}/cards`, { data: { title, atTop: true } });
  expect(created.ok(), await created.text()).toBe(true);
  return (await created.json()) as CreatedCard;
}

async function block(api: APIRequestContext, blocker: CreatedCard, blocked: CreatedCard) {
  const response = await api.post(`/api/cards/${blocked.id}/relations`, { data: { targetCardId: blocker.id, direction: "blocked_by" } });
  expect(response.status(), await response.text()).toBe(201);
}

function mapTile(page: Page, title: string) {
  return page.locator("k-dependency-map .dm-tile").filter({ hasText: title });
}

test("the dependencies view maps a cross-board chain, updates live and opens cards", async ({ page, signIn, pageAs, apiAs, uniqueName }) => {
  await signIn(page, "amelia");
  await openBoard(page, "E2E primary board");
  const api = await apiAs("amelia");
  const blocker = await createCardOnBoard(page, api, "E2E secondary board", uniqueName("E2E map upstream"));
  const blocked = await createCardOnBoard(page, api, "E2E primary board", uniqueName("E2E map launch"));
  const created: CreatedCard[] = [blocker, blocked];

  try {
    await block(api, blocker, blocked);

    const viewer = await pageAs("marcus");
    await openBoard(viewer, "E2E primary board");
    await viewer.getByRole("button", { name: "Dependencies view", exact: true }).click();
    await expect(viewer).toHaveURL(/view=dependencies/);

    // The board's card, and the blocker pulled in from the other board as dashed context.
    await expect(mapTile(viewer, blocked.title)).toHaveClass(/is-blocked/);
    await expect(mapTile(viewer, blocker.title)).toHaveClass(/is-context/);
    await expect(mapTile(viewer, blocker.title)).toContainText("E2E secondary board");
    await expect(mapTile(viewer, blocked.title)).toHaveAttribute("aria-label", new RegExp(`Waiting on ${blocker.key}`));

    // A new dependent added elsewhere joins the chain on the open map without a reload.
    const followUp = await createCardOnBoard(page, api, "E2E primary board", uniqueName("E2E map follow-up"));
    created.push(followUp);
    await block(api, blocked, followUp);
    await expect(mapTile(viewer, followUp.title)).toBeVisible();

    // Completing the blocker on the other board hands the card off: it reads Ready, live.
    expect((await api.patch(`/api/cards/${blocker.id}/completion`, { data: { completed: true } })).ok()).toBe(true);
    await expect(mapTile(viewer, blocked.title)).toHaveClass(/is-ready/);
    await expect(mapTile(viewer, blocker.title)).toHaveClass(/is-done/);

    // A tile opens the card in the board's drawer.
    await mapTile(viewer, followUp.title).click();
    await expect(viewer.locator("k-card-detail")).toContainText(followUp.title);
  } finally {
    for (const card of created) {
      expect((await api.patch(`/api/cards/${card.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
    }
  }
});

test("the dependencies map adds and removes dependencies in place, with critical path and timeline", async ({ page, signIn, pageAs, apiAs, uniqueName }) => {
  await signIn(page, "amelia");
  await openBoard(page, "E2E primary board");
  const api = await apiAs("amelia");
  // Two separate chains: first → middle, and other → last. Dragging first onto last joins them.
  const first = await createCardOnBoard(page, api, "E2E primary board", uniqueName("E2E edit first"));
  const middle = await createCardOnBoard(page, api, "E2E primary board", uniqueName("E2E edit middle"));
  const other = await createCardOnBoard(page, api, "E2E primary board", uniqueName("E2E edit other"));
  const last = await createCardOnBoard(page, api, "E2E primary board", uniqueName("E2E edit last"));
  const created = [first, middle, other, last];

  try {
    await block(api, first, middle);
    await block(api, other, last);

    // A second member keeps the map open; every change below reaches it through realtime alone.
    const viewer = await pageAs("marcus");
    await openBoard(viewer, "E2E primary board");
    await viewer.getByRole("button", { name: "Dependencies view", exact: true }).click();
    await expect(mapTile(viewer, last.title)).toBeVisible();

    await page.getByRole("button", { name: "Dependencies view", exact: true }).click();
    const map = page.locator("k-dependency-map");
    await expect(mapTile(page, last.title)).toBeVisible();

    // Drag from the first card's handle and drop on the last card: first now blocks last.
    await mapTile(page, first.title).hover();
    const handle = map.locator(`.dm-link-handle[aria-label="Add a card that ${first.key} blocks"]`);
    const from = (await handle.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y + 30, { steps: 4 });
    await expect(mapTile(page, middle.title)).toHaveClass(/is-link-muted/);
    const target = (await mapTile(page, last.title).boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
    await expect(mapTile(page, last.title)).toHaveClass(/is-link-over/);
    await page.mouse.up();
    // Every connector the viewer may remove carries its own unlink button, named after both cards.
    const connector = map.getByRole("button", { name: `Remove dependency - ${first.key} blocks ${last.key}`, exact: true });
    await expect(connector).toHaveCount(1);
    await expect(mapTile(viewer, last.title)).toHaveAttribute("aria-label", new RegExp(`Waiting on (${other.key}, ${first.key}|${first.key}, ${other.key})`));

    // Ctrl/⌘+Z takes the new dependency back and Ctrl/⌘+Shift+Z puts it back, live for the other viewer.
    await expect(page.getByRole("status").filter({ hasText: `${last.key} now waits on ${first.key}` })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(connector).toHaveCount(0);
    await expect(mapTile(viewer, last.title)).not.toHaveAttribute("aria-label", new RegExp(first.key));
    await expect(page.getByRole("status").filter({ hasText: `${last.key} no longer waits on ${first.key}` })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(connector).toHaveCount(1);
    await expect(mapTile(viewer, last.title)).toHaveAttribute("aria-label", new RegExp(first.key));

    // The critical path lights every longest open run: here first → middle, first → last and
    // other → last tie at two cards, so all four cards are on it.
    // Critical path is a Display menu toggle in the board's toolbar.
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Critical path", exact: true }).click();
    await page.keyboard.press("Escape");
    const chain = map.locator(".dm-chain").filter({ hasText: last.title });
    await expect(chain.locator(".dm-pill.is-critical")).toHaveText("4 cards on the critical path");
    await expect(mapTile(page, last.title)).toHaveClass(/is-critical/);
    // Critical path is a Display menu toggle in the board's toolbar.
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Critical path", exact: true }).click();
    await page.keyboard.press("Escape");

    // The unlink button stays out of the way until either card is hovered; one click removes the
    // dependency without opening a card, reaches the other viewer, and Undo puts it back.
    await mapTile(page, last.title).hover();
    await connector.click();
    await expect(connector).toHaveCount(0);
    await expect(mapTile(viewer, last.title)).not.toHaveAttribute("aria-label", new RegExp(first.key));
    const toast = page.getByRole("status").filter({ hasText: `${last.key} no longer waits on ${first.key}` });
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(connector).toHaveCount(1);
    await expect(mapTile(viewer, last.title)).toHaveAttribute("aria-label", new RegExp(first.key));

  } finally {
    for (const card of created) {
      expect((await api.patch(`/api/cards/${card.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
    }
  }
});
