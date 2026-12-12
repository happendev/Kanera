import type { Locator } from "@playwright/test";
import { expect, test } from "./support/scenario";
import { boardIdOf, openBoard, openCard } from "./support/ui";

// Converting a checklist item gives it a card of its own directly below its card. The item's notes
// become the card's description and its sub-checklists become the card's checklists. A second
// user watching the board is the observer, so the placement check is realtime.

function itemLabels(block: Locator): Locator {
  return block.locator(".checklist-items > .checklist-item .checklist-item-label");
}

test("a checklist item converts to a card below its card, taking its notes and sub-checklists", async ({ page, signIn, pageAs, apiAs, uniqueName }) => {
  const sourceTitle = uniqueName("E2E convert source");
  const nextTitle = uniqueName("E2E convert next");
  const itemText = uniqueName("E2E converted item");
  const notes = "Cover both lossy and lossless output.";
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const boardId = await boardIdOf(page, "E2E primary board");
  const board = (await (await api.get(`/api/boards/${boardId}?includeCards=false`)).json()) as { lists: { id: string; name: string }[] };
  const backlog = board.lists.find((list) => list.name === "Backlog")!;
  // The neighbour below proves the new card is inserted under its source, not appended to the list.
  const sourceCard = await api.post(`/api/boards/${boardId}/lists/${backlog.id}/cards`, { data: { title: sourceTitle } });
  expect(sourceCard.ok(), await sourceCard.text()).toBe(true);
  const nextCard = await api.post(`/api/boards/${boardId}/lists/${backlog.id}/cards`, { data: { title: nextTitle } });
  expect(nextCard.ok(), await nextCard.text()).toBe(true);
  const sourceId = ((await sourceCard.json()) as { id: string }).id;
  const checklist = await api.post(`/api/cards/${sourceId}/checklists`, {
    data: {
      title: "Release",
      items: [
        { text: itemText, description: notes, subChecklists: [{ title: "Formats", items: [{ text: "Lossy" }, { text: "Lossless", completed: true }] }] },
        { text: "Stays behind" },
      ],
    },
  });
  expect(checklist.ok(), await checklist.text()).toBe(true);
  const checklistId = ((await checklist.json()) as { id: string }).id;

  const viewer = await pageAs("marcus");
  await openBoard(viewer, "E2E primary board");
  const viewerLane = viewer.locator("k-list").filter({ hasText: "Backlog" });
  const viewerTitles = viewerLane.locator("k-card .card-title-text");
  await expect(viewerTitles).toHaveText([sourceTitle, nextTitle]);

  await openBoard(page, "E2E primary board");
  const block = (await openCard(page, sourceTitle)).locator(`.checklist-block[data-checklist-id="${checklistId}"]`);
  await block.locator(".checklist-items > .checklist-item")
    .filter({ has: page.locator(".checklist-item-label", { hasText: itemText }) })
    .getByRole("button", { name: "Checklist item actions" })
    // The menu button is revealed on hover; the keyboard path reaches it directly.
    .press("Enter");
  await page.getByRole("menuitem", { name: "Convert to card" }).press("Enter");

  await expect(page.getByText(/Converted to card \S+\./)).toBeVisible();
  await expect(itemLabels(block)).toHaveText(["Stays behind"]);
  // Realtime: the observer sees the new card arrive between the source and its old neighbour.
  await expect(viewerTitles).toHaveText([sourceTitle, itemText, nextTitle]);

  const converted = await openCard(viewer, itemText);
  await expect(converted.locator(".description-viewer-wrap")).toContainText(notes);
  const formats = converted.locator(".checklist-block").filter({ hasText: "Formats" });
  await expect(itemLabels(formats)).toHaveText(["Lossy", "Lossless"]);
  await expect(formats.locator(".checklist-items > .checklist-item").filter({ hasText: "Lossless" }).locator(".checklist-check")).toHaveClass(/checked/);
});
