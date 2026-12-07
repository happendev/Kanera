import { test, expect } from "./support/scenario";
import { expectBoardLoaded } from "./support/ui";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("unread notifications are one tap away on a phone", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await expectBoardLoaded(page, testWorkspace.boardName);
  const bell = page.locator("k-page-header").first().locator(".ph-bell");
  const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
  await expect(bell).toHaveCount(0);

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
