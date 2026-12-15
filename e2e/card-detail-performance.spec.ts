import { json } from "./support/helpers";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { openCard } from "./support/ui";
import ports from "./ports.json";

async function dragItem(page: Page, source: Locator, target: Locator) {
  await source.scrollIntoViewIfNeeded();
  // The grip hangs outside the card and only shows on row hover, so reach it through the row as a
  // pointer does.
  await source.hover();
  const from = (await source.locator(".checklist-item-grip").boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 10, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * 0.8, { steps: 20 });
  const moved = page.waitForResponse((response) => /\/items\/[^/]+\/move$/.test(response.url()) && response.request().method() === "POST");
  await page.mouse.up();
  expect((await moved).ok()).toBe(true);
}

// Large checklists must still drag in order, both within a list and into another checklist, and
// accept a burst of live items without losing any of them.
test("checklist drags on a large card preserve order and live batch items reach the open detail", async ({ page, apiAs, signIn, testWorkspace, uniqueName }) => {
  test.setTimeout(180_000);
  const api = await apiAs("amelia");
  const card = await json<{ id: string; title: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title: uniqueName("Large card") } }));
  const checklist = await json<{ id: string; items: { id: string; text: string }[] }>(await api.post(`/api/cards/${card.id}/checklists`, {
    data: { title: "Large checklist", items: Array.from({ length: 150 }, (_, index) => ({ text: `Item ${String(index).padStart(3, "0")}` })) },
  }));
  const other = await json<{ id: string }>(await api.post(`/api/cards/${card.id}/checklists`, { data: { title: "Drop destination", items: [{ text: "Destination item" }] } }));
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  const detail = await openCard(page, card.title);
  await expect(detail.locator(".checklist-item")).toHaveCount(151);

  await detail.locator(".card-title").click();
  await detail.locator(".title-input").fill(`${card.title} draft`);
  await detail.locator(".title-input").press("Escape");
  await json(await api.patch(`/api/cards/${card.id}`, { data: { title: `${card.title} renamed` } }));
  await expect(detail.locator(".card-title")).toHaveText(`${card.title} renamed`);

  const block = detail.locator(`[data-checklist-id="${checklist.id}"]`);
  const rows = block.locator(".checklist-item");
  await dragItem(page, rows.nth(0), rows.nth(2));
  await expect(rows.nth(2)).toContainText("Item 000");
  // Scroll the source tail beside the destination. Both connected lists retain their full
  // indices while containment is active.
  const last = rows.last();
  await last.scrollIntoViewIfNeeded();
  const target = detail.locator(`[data-checklist-id="${other.id}"] .checklist-item`).first();
  await target.scrollIntoViewIfNeeded();
  await dragItem(page, last, target);
  await expect(detail.locator(`[data-checklist-id="${other.id}"] .checklist-item`)).toHaveCount(2);
  await expect(rows).toHaveCount(149);

  await json(await api.post(`/api/cards/${card.id}/checklists/${checklist.id}/items/batch`, {
    data: { items: Array.from({ length: 20 }, (_, index) => ({ text: `Burst ${index}` })) },
  }));
  await expect(block.locator(".checklist-item")).toHaveCount(169);
});

test("first-open revision race hydrates the latest cross-process edit without retrying detail", async ({ page, apiAs, signIn, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const card = await json<{ id: string; title: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title: uniqueName("Revision race") } }));
  const checklist = await json<{ id: string; items: { id: string }[] }>(await api.post(`/api/cards/${card.id}/checklists`, { data: { title: "Race checklist", items: [{ text: "Before request" }] } }));
  const key = await json<{ id: string; secret: string }>(await api.post(`/api/workspaces/${testWorkspace.id}/api-keys`, { data: { name: uniqueName("Revision key"), scope: "write" } }));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  let responseRevision = "0";
  let eventRevision = "0";
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    const frame = String(payload);
    if (frame.includes("card:checklistItem:updated") && frame.includes("After request")) {
      const revision = /"detailRevision":"(\d+)"/.exec(frame);
      if (revision) eventRevision = revision[1]!;
    }
  }));
  await page.route(`**/api/cards/${card.id}/detail`, async (route) => {
    const response = await route.fetch();
    responseRevision = ((await response.json()) as { revision: string }).revision;
    held = true;
    await gate;
    await route.fulfill({ response });
  });
  try {
    await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
    const opening = openCard(page, card.title);
    await expect.poll(() => held).toBe(true);
    const edited = await api.patch(`http://localhost:${ports.publicApi}/api/v1/cards/${card.id}/checklists/${checklist.id}/items/${checklist.items[0]!.id}`, {
      headers: { authorization: `Bearer ${key.secret}` }, data: { text: "After request" },
    });
    expect(edited.ok(), await edited.text()).toBe(true);
    await expect.poll(() => BigInt(eventRevision) > BigInt(responseRevision)).toBe(true);
    // Duplicate callers must keep the original journal, including this already-delivered edit.
    // The Retry button that calls retryDetail() only renders after a failed load, so call it through
    // Angular's dev-mode debugging API. That exists only because the e2e build is unoptimised
    // (angular.json `e2e` configuration); fail plainly rather than with a TypeError if that changes.
    const retried = await page.locator("k-card-detail").evaluate((element) => {
      const ng = (window as typeof window & { ng?: { getComponent: (element: Element) => { retryDetail: () => void } } }).ng;
      if (!ng) return false;
      const component = ng.getComponent(element);
      component.retryDetail();
      component.retryDetail();
      return true;
    });
    expect(retried, "window.ng is missing: the e2e web build must keep Angular's dev-mode debugging API").toBe(true);
    release();
    const detail = await opening;
    await expect(detail.locator(".checklist-item-text")).toHaveText("After request");
  } finally {
    release();
    await api.delete(`/api/workspaces/${testWorkspace.id}/api-keys/${key.id}`);
  }
});

// Board cards carry no description, so until detail loads the real one is unknown, not empty. A
// failed load once showed "Add a description…" in an editable box: the editor starts from that
// empty value, so saving would have replaced the real description. Now the description waits for
// detail, a failure shows one retryable error, and Retry brings the real text back.
test("a failed detail load never offers an empty, editable description and Retry recovers it", async ({ page, apiAs, signIn, testWorkspace, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const card = await json<{ id: string; title: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
    data: { title: uniqueName("Detail offline"), description: "Large workspaces take 4–6 seconds to show the board on a cold load." },
  }));
  let offline = true;
  await page.route(`**/api/cards/${card.id}/detail*`, (route) => (offline ? route.abort("internetdisconnected") : route.continue()));
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  const detail = await openCard(page, card.title);
  const error = detail.locator(".detail-body-error");
  await expect(error).toContainText("Couldn't load card details.", { timeout: 30_000 });
  await expect(detail.getByText("Add a description…")).toHaveCount(0);
  await expect(detail.locator(".description-viewer-wrap")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("detail-error-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await error.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("detail-error-phone.png") });

  offline = false;
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(detail.locator(".description-viewer-wrap")).toContainText("Large workspaces take");
});
