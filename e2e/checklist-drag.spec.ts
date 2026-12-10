import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/scenario";
import { boardIdOf, openBoard, openCard } from "./support/ui";

// Checklist items drag between sibling checklists: top-level checklists on the card, and an item's
// sub-checklists in its detail drawer. A second user's open card observes each move in realtime.

function labels(block: Locator): Locator {
  return block.locator(".checklist-items > .checklist-item .checklist-item-text");
}

function row(block: Locator, text: string): Locator {
  return block.locator(".checklist-items > .checklist-item").filter({ has: block.page().locator(".checklist-item-text", { hasText: new RegExp(`^${text}$`) }) });
}

/**
 * Drags an item by its grip with real pointer events, approaching the target from the side it
 * should land on (CDK sorts by where the pointer enters a list), then waits for the move request.
 */
async function dragItem(page: Page, item: Locator, target: Locator, side: "above" | "below" | "into") {
  const grip = item.locator(".checklist-item-grip");
  await target.scrollIntoViewIfNeeded();
  await grip.scrollIntoViewIfNeeded();
  const from = (await grip.boundingBox())!;
  const to = (await target.boundingBox())!;
  const startX = from.x + from.width / 2;
  const startY = from.y + from.height / 2;
  // "into" targets an empty item list, which has no height until the drag gives it one row.
  const endY = side === "into" ? to.y + 18 : side === "below" ? to.y + to.height * 0.8 : to.y + to.height * 0.2;
  const approachY = side === "into" ? endY : side === "below" ? to.y + to.height + 6 : to.y - 6;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 8, { steps: 4 });
  await page.mouse.move(startX, approachY, { steps: 20 });
  await page.mouse.move(startX, endY, { steps: 10 });
  const moved = page.waitForResponse((response) => /\/api\/cards\/[^/]+\/checklists\/[^/]+\/items\/[^/]+\/move$/.test(response.url()) && response.request().method() === "POST");
  await page.mouse.up();
  const response = await moved;
  expect(response.ok(), await response.text()).toBe(true);
}

test("checklist items drag between checklists and between an item's sub-checklists, live for other viewers", async ({ page, signIn, pageAs, apiAs, uniqueName }) => {
  const title = uniqueName("E2E checklist drag");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const boardId = await boardIdOf(page, "E2E primary board");
  const board = (await (await api.get(`/api/boards/${boardId}?includeCards=false`)).json()) as { lists: { id: string; name: string }[] };
  const backlog = board.lists.find((list) => list.name === "Backlog")!;
  const created = await api.post(`/api/boards/${boardId}/lists/${backlog.id}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const cardId = ((await created.json()) as { id: string }).id;
  const createChecklist = async (data: unknown) => {
    const response = await api.post(`/api/cards/${cardId}/checklists`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as { id: string; items: { id: string; text: string }[] };
  };
  // Empty and above the others, so reaching it means dragging up into a list with no height.
  const empty = await createChecklist({ title: "Empty" });
  const alpha = await createChecklist({
    title: "Alpha",
    items: [
      { text: "Parent", subChecklists: [{ title: "Steps", items: [{ text: "Draft" }, { text: "Review" }] }, { title: "Checks", items: [{ text: "Lint" }] }] },
      { text: "Mover" },
    ],
  });
  const beta = await createChecklist({ title: "Beta", items: [{ text: "First" }, { text: "Second" }] });
  const gamma = await createChecklist({ title: "Gamma" });

  const viewer = await pageAs("marcus");
  await openBoard(viewer, "E2E primary board");
  const viewerDetail = await openCard(viewer, title);
  await openBoard(page, "E2E primary board");
  const detail = await openCard(page, title);

  // Top level: an item leaves one checklist for a sibling.
  const alphaBlock = detail.locator(`.checklist-block[data-checklist-id="${alpha.id}"]`);
  const betaBlock = detail.locator(`.checklist-block[data-checklist-id="${beta.id}"]`);
  await dragItem(page, row(alphaBlock, "Mover"), row(betaBlock, "First"), "below");
  await expect(labels(alphaBlock)).toHaveText(["Parent"]);
  await expect(labels(betaBlock)).toHaveText(["First", "Mover", "Second"]);
  await expect(labels(viewerDetail.locator(`.checklist-block[data-checklist-id="${beta.id}"]`))).toHaveText(["First", "Mover", "Second"]);

  // Empty checklists accept a drop, below and above the source: an empty item list has no height
  // at rest, so it must gain a row before CDK measures it at drag start.
  const gammaBlock = detail.locator(`.checklist-block[data-checklist-id="${gamma.id}"]`);
  await dragItem(page, row(betaBlock, "Second"), gammaBlock.locator(".checklist-items"), "into");
  await expect(labels(betaBlock)).toHaveText(["First", "Mover"]);
  await expect(labels(gammaBlock)).toHaveText(["Second"]);
  const emptyBlock = detail.locator(`.checklist-block[data-checklist-id="${empty.id}"]`);
  await dragItem(page, row(betaBlock, "Mover"), emptyBlock.locator(".checklist-items"), "into");
  await expect(labels(betaBlock)).toHaveText(["First"]);
  await expect(labels(emptyBlock)).toHaveText(["Mover"]);

  // Sub-checklists: a leaf moves between two sub-checklists of the same item in its drawer. Moving
  // down, the list below shifts up a row as the item leaves, so the drop aims below its last row.
  await row(alphaBlock, "Parent").locator(".checklist-item-text").click();
  const drawer = page.getByRole("dialog", { name: "Checklist item detail: Parent" });
  await expect(drawer).toBeVisible();
  const steps = drawer.locator(".checklist-block").filter({ has: page.locator(".checklist-title", { hasText: "Steps" }) });
  const checks = drawer.locator(".checklist-block").filter({ has: page.locator(".checklist-title", { hasText: "Checks" }) });
  await dragItem(page, row(steps, "Review"), row(checks, "Lint"), "below");
  await expect(labels(steps)).toHaveText(["Draft"]);
  await expect(labels(checks)).toHaveText(["Lint", "Review"]);

  // The move persisted: a fresh read shows the same split.
  const after = (await (await api.get(`/api/cards/${cardId}/checklists`)).json()) as { checklists: { title: string; items: { text: string }[] }[] };
  const textsOf = (name: string) => after.checklists.find((checklist) => checklist.title === name)!.items.map((item) => item.text);
  expect(textsOf("Steps")).toEqual(["Draft"]);
  expect(textsOf("Checks")).toEqual(["Lint", "Review"]);
  expect(textsOf("Beta")).toEqual(["First"]);
  expect(textsOf("Empty")).toEqual(["Mover"]);
  expect(textsOf("Gamma")).toEqual(["Second"]);
});
