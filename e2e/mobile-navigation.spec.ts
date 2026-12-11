import type { Page } from "@playwright/test";
import { test, expect } from "./support/scenario";
import { expectBoardLoaded } from "./support/ui";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("unread notifications are one tap away on a phone", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);
  const bell = page.locator("k-page-header").first().locator(".ph-bell");
  const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
  // The board's phone header ends its row with the bell at all times, so it has a fixed place; with
  // nothing unread it is the plain bell with no count.
  await expect(bell).toBeVisible();
  await expect(bell).toHaveAccessibleName("Notifications");
  await expect(bell.locator(".ph-bell-count")).toHaveCount(0);

  // Arrives over realtime while the board is open: Marcus assigns Amelia a card.
  const amelia = await (await (await apiAs("amelia")).get("/api/me")).json() as { id: string };
  const created = await (await apiAs("marcus")).post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
    data: { title: uniqueName("E2E phone bell card"), assigneeIds: [amelia.id] },
  });
  expect(created.ok(), await created.text()).toBe(true);
  await expect(bell).toBeVisible();
  await expect(bell).toHaveAccessibleName("Notifications (1 unread)");
  await expect(bell.locator(".ph-bell-count")).toHaveText("1");

  await bell.click();
  await expect(panel).toBeVisible();
});

test("the phone drawer's tools row opens search, and workspace actions are visible without hover", async ({ page, signIn, testWorkspace }, testInfo) => {
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);
  await page.locator("k-page-header").first().getByRole("button", { name: "Expand sidebar" }).click();
  const drawer = page.locator("aside.sidebar");
  await expect(drawer).toHaveClass(/mobile-open/);

  // Search, scratchpad, Up next and notifications share one row under the logo.
  const tools = drawer.getByRole("toolbar", { name: "Personal tools" });
  await expect(tools.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  await expect(tools.getByRole("button", { name: /^Up next/ })).toBeVisible();
  await expect(tools.getByRole("button", { name: /^Notifications/ })).toBeVisible();

  // The workspace's actions sit on its row; touch has no hover to reveal them, so they always show.
  // Its Notes keep their own row under it.
  const group = drawer.locator(".ws-group").filter({ has: page.locator(`a.board-link[href="/b/${testWorkspace.boardId}"]`) });
  const settings = group.locator("a.ws-settings");
  await expect(settings).toBeVisible();
  await expect(settings).toHaveCSS("opacity", "1");
  await expect(group.locator(".ws-me a.board-link", { hasText: "Notes" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("phone-drawer.png"), animations: "disabled" });

  // The drawer stacks above the search dialog, so it closes as search opens.
  await tools.getByRole("button", { name: "Search", exact: true }).click();
  await expect(drawer).not.toHaveClass(/mobile-open/);
  await expect(page.getByRole("dialog", { name: "Search", exact: true })).toBeVisible();
});

/**
 * A finger drag through CDP's touch input: CDK starts a touch drag only after the 600ms long-press
 * (card-drag-scroll.ts) and a move past its threshold, and Playwright's mouse never produces touches.
 */
async function touchDrag(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  let at = { x: 0, y: 0 };
  return {
    async press(point: { x: number; y: number }) {
      at = point;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await page.waitForTimeout(750);
    },
    async moveTo(point: { x: number; y: number }, steps = 12) {
      const from = at;
      for (let step = 1; step <= steps; step += 1) {
        at = { x: from.x + ((point.x - from.x) * step) / steps, y: from.y + ((point.y - from.y) * step) / steps };
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at] });
      }
    },
    async release() {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    },
  };
}

test("a card dragged onto a list name in the phone drop bar moves to the top of that list", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const backlog = testWorkspace.lists.get("Backlog")!;
  const readyForQa = testWorkspace.lists.get("Ready for QA")!;
  const title = uniqueName("E2E phone pill card");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${backlog}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const { id: cardId } = await created.json() as { id: string };
  // The destination already holds a card, so "top of the list" is a real position.
  const waiting = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${readyForQa}/cards`, { data: { title: uniqueName("E2E phone waiting card") } });
  expect(waiting.ok(), await waiting.text()).toBe(true);

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);

  // Browsing: the strip names every list, and the lane in view is the current one.
  const strip = page.getByRole("navigation", { name: "Lists", exact: true });
  await expect(strip.getByRole("button")).toHaveText([/Backlog/, /Wishlist/, /In Progress/, /Ready for QA/, /Done/]);
  await expect(strip.getByRole("button", { name: /Backlog/ })).toHaveAttribute("aria-current", "true");

  // Long-press lifts the card; the drop bar replaces the header with the list names as targets.
  // Ready for QA is three lists away: the pill gets it there without carrying it across the board.
  const tile = page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title });
  const box = (await tile.boundingBox())!;
  const finger = await touchDrag(page);
  await finger.press({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await finger.moveTo({ x: box.x + box.width / 2 + 10, y: box.y + box.height / 2 + 30 }, 4);
  const bar = page.locator(".drop-bar");
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("Moving");
  await expect(bar).toContainText("Drop on a list name to move it there");
  // The card's own list is not a target.
  await expect(bar.locator(".drop-pill", { hasText: "Backlog" })).toHaveClass(/is-unavailable/);

  const pill = bar.locator(".drop-pill", { hasText: "Ready for QA" });
  const pillBox = (await pill.boundingBox())!;
  await finger.moveTo({ x: pillBox.x + pillBox.width / 2, y: pillBox.y + pillBox.height / 2 });
  await expect(pill).toHaveClass(/is-over/);
  const moved = page.waitForResponse((response) => response.url().endsWith(`/api/cards/${cardId}/move`) && response.request().method() === "POST");
  await finger.release();
  expect((await moved).ok()).toBe(true);
  await expect(bar).toHaveCount(0);

  // It left Backlog and sits above the card that was already waiting in Ready for QA.
  await expect(page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title })).toHaveCount(0);
  await expect(page.locator(`[id="dl-${readyForQa}"] k-card`).first()).toContainText(title);
  const stored = await (await api.get(`/api/cards/${cardId}/detail`)).json() as { card: { listId: string } };
  expect(stored.card.listId).toBe(readyForQa);

  // The toast says where it went and Undo brings it back.
  const toast = page.locator(".toast").filter({ hasText: "Moved to Ready for QA." });
  const restored = page.waitForResponse((response) => response.url().endsWith(`/api/cards/${cardId}/move`) && response.request().method() === "POST");
  await toast.getByRole("button", { name: "Undo" }).click();
  expect((await restored).ok()).toBe(true);
  await expect(page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title })).toHaveCount(1);
});

test("Cancel in the phone drop bar returns the card without moving it", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const backlog = testWorkspace.lists.get("Backlog")!;
  const title = uniqueName("E2E phone cancel card");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${backlog}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);
  const tile = page.locator(`[id="dl-${backlog}"] k-card`).filter({ hasText: title });
  const box = (await tile.boundingBox())!;
  let moveRequests = 0;
  page.on("request", (request) => { if (/\/api\/cards\/[^/]+\/move$/.test(request.url())) moveRequests += 1; });

  const finger = await touchDrag(page);
  await finger.press({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await finger.moveTo({ x: box.x + box.width / 2 + 10, y: box.y + box.height / 2 + 30 }, 4);
  const cancel = page.locator(".drop-bar").getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeVisible();
  const cancelBox = (await cancel.boundingBox())!;
  // Releasing the card on Cancel is the one-finger way to call the drag off.
  await finger.moveTo({ x: cancelBox.x + cancelBox.width / 2, y: cancelBox.y + cancelBox.height / 2 });
  await finger.release();
  await expect(page.locator(".drop-bar")).toHaveCount(0);
  await expect(tile).toHaveCount(1);
  expect(moveRequests).toBe(0);
});
