import { expect, test } from "./support/fixtures";
import { createCard, expectCardTileMounted, openBoard, openCard } from "./support/ui";

test("a reply lands below the quoted comment, and an open composer keeps its draft", async ({ page, signIn, pageAs, uniqueName, testWorkspace }) => {
  const title = uniqueName("E2E reply card");
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await createCard(page, title);

  // Reply is offered only on someone else's comment, so a second member posts the original.
  const author = await pageAs("marcus");
  await openBoard(author, testWorkspace.boardName);
  await expectCardTileMounted(author, title);
  const authorDetail = await openCard(author, title);
  await authorDetail.getByRole("button", { name: /Comments/ }).click();
  await authorDetail.getByRole("button", { name: "Write a comment..." }).click();
  await authorDetail.locator("k-description-editor .tiptap[contenteditable='true']").fill("Original question");
  await authorDetail.getByRole("button", { name: "Send" }).click();
  await expect(authorDetail.locator(".comment").filter({ hasText: "Original question" })).toHaveCount(1);

  const detail = await openCard(page, title);
  const activityTab = detail.locator(".col-tabs").getByRole("button", { name: "Activity" });
  if (await activityTab.isVisible()) await activityTab.click();
  // The tab carries its comment count ("Comments 1").
  await detail.getByRole("button", { name: /^Comments( \d+)?$/ }).click();
  const editor = detail.locator("k-description-editor .tiptap[contenteditable='true']");
  const original = detail.locator(".comment").filter({ hasText: "Original question" });
  await expect(original).toHaveCount(1);

  await original.getByRole("button", { name: "Reply" }).click();
  await expect(editor.locator("blockquote")).toContainText("Original question");
  await expect(editor).toBeFocused();
  await page.keyboard.type("My reply");
  await expect(editor.locator(":scope > blockquote + p")).toHaveText("My reply");
  await detail.getByRole("button", { name: "Send" }).click();

  const reply = detail.locator(".comment").filter({ hasText: "My reply" });
  await expect(reply).toHaveCount(1);
  await expect(reply.locator("blockquote")).toContainText("Original question");
  await expect(reply.locator("blockquote")).not.toContainText("My reply");
  // A one-line quote already reads at a glance, so it is not collapsed.
  await expect(reply.locator(".dv-quote-toggle")).toHaveCount(0);

  // An already-open composer keeps its draft, and the reply lands after the quote.
  await detail.getByRole("button", { name: "Write a comment..." }).click();
  await editor.fill("Existing draft");
  await original.getByRole("button", { name: "Reply" }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.type(" continued");
  await expect(editor.locator(":scope > blockquote + p")).toHaveText("Existing draft continued");
  await detail.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("a long quoted comment collapses in the reply until it is opened", async ({ page, signIn, apiAs, testWorkspace }) => {
  const created = await (await apiAs("amelia")).post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
    data: { title: "Long reply quote" },
  });
  expect(created.ok()).toBe(true);
  const card = await created.json() as { id: string };
  const original = ["Moving password hashes onto the user table.", "", ...Array.from({ length: 6 }, (_, i) => `- Step ${i + 1}: switch a call site and check login still works.`)].join("\n");
  expect((await (await apiAs("marcus")).post(`/api/cards/${card.id}/comments`, { data: { body: original } })).ok()).toBe(true);

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}/c/${card.id}`);
  const detail = page.getByRole("dialog", { name: "Card detail: Long reply quote" });
  await expect(detail).toBeVisible();
  const activityTab = detail.locator(".col-tabs").getByRole("button", { name: "Activity" });
  if (await activityTab.isVisible()) await activityTab.click();
  const editor = detail.locator("k-description-editor .tiptap[contenteditable='true']");
  await detail.locator(".comment").filter({ hasText: "Moving password hashes" }).getByRole("button", { name: "Reply" }).click();
  await expect(editor.locator("blockquote")).toContainText("Moving password hashes");
  await expect(editor).toBeFocused();
  await page.keyboard.type("Please test this on dev.");
  await expect(editor.locator(":scope > blockquote + p")).toHaveText("Please test this on dev.");
  await detail.getByRole("button", { name: "Send" }).click();

  const reply = detail.locator(".comment").filter({ hasText: "Please test this on dev." });
  const quote = reply.locator("blockquote");
  const toggle = reply.getByRole("button", { name: "Show full quote" });
  await expect(quote).toHaveClass(/is-collapsed/);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  // Clamped to a preview, so the reply below it shows without scrolling past the whole quote.
  expect((await quote.boundingBox())!.height).toBeLessThan(120);
  await expect(reply.getByText("Please test this on dev.")).toBeInViewport();

  await toggle.click();
  await expect(quote).not.toHaveClass(/is-collapsed/);
  await expect(quote.getByText("Step 6: switch a call site")).toBeVisible();
  // Opening the quote must not open the comment for editing.
  await expect(reply.locator("k-description-editor")).toHaveCount(0);
  await reply.getByRole("button", { name: "Hide quote" }).click();
  await expect(quote).toHaveClass(/is-collapsed/);
});

test("a long quote in a reply notification collapses in the drawer without opening the card", async ({ page, signIn, apiAs, testWorkspace }) => {
  const amelia = await apiAs("amelia");
  const created = await amelia.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, {
    data: { title: "Long quote notification" },
  });
  expect(created.ok()).toBe(true);
  const card = await created.json() as { id: string };
  const me = await (await amelia.get("/api/me")).json() as { id: string; displayName: string };
  // The shape the Reply button writes: the quoted author's mention, then their whole comment.
  const quoted = ["Moving password hashes onto the user table.", "", ...Array.from({ length: 6 }, (_, i) => `- Step ${i + 1}: switch a call site and check login still works.`)];
  const body = [`> @[${me.displayName}](kanera-user:${me.id}) wrote:`, ">", ...quoted.map((line) => `> ${line}`), "", "Please test this on dev."].join("\n");

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  expect((await (await apiAs("marcus")).post(`/api/cards/${card.id}/comments`, { data: { body } })).ok()).toBe(true);
  await page.getByRole("button", { name: "Notifications (1 unread)", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Notifications", exact: true });
  const item = panel.locator(".notif-comment-body").filter({ hasText: "Please test this on dev." });
  await expect(item).toHaveCount(1);

  const quote = item.locator("blockquote");
  await expect(quote).toHaveClass(/is-collapsed/);
  expect((await quote.boundingBox())!.height).toBeLessThan(120);
  const url = page.url();
  // The row is one big link to the card; the toggle must win over it.
  await item.getByRole("button", { name: "Show full quote" }).click();
  await expect(quote).not.toHaveClass(/is-collapsed/);
  await expect(quote.getByText("Step 6: switch a call site")).toBeVisible();
  await expect(panel).toBeVisible();
  expect(page.url()).toBe(url);
  await item.getByRole("button", { name: "Hide quote" }).click();
  await expect(quote).toHaveClass(/is-collapsed/);
});

test("blank lines typed around a comment are not saved or shown", async ({ page, signIn, uniqueName, testWorkspace }) => {
  const title = uniqueName("E2E blank comment card");
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  await createCard(page, title);
  const detail = await openCard(page, title);
  const activityTab = detail.locator(".col-tabs").getByRole("button", { name: "Activity" });
  if (await activityTab.isVisible()) await activityTab.click();
  await detail.getByRole("button", { name: /^Comments( \d+)?$/ }).click();
  await detail.getByRole("button", { name: "Write a comment..." }).click();
  const editor = detail.locator("k-description-editor .tiptap[contenteditable='true']");
  await expect(editor).toBeFocused();

  // Each Enter leaves an empty paragraph that the editor saves as `&nbsp;`; they used to survive
  // `trim()` and pad the comment and its notification quote.
  await page.keyboard.press("Enter");
  await page.keyboard.type("great to hear!");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  const posted = page.waitForResponse((res) => res.request().method() === "POST" && /\/cards\/[^/]+\/comments$/.test(res.url()));
  await detail.getByRole("button", { name: "Send" }).click();
  const response = await posted;
  expect(response.status()).toBe(201);
  expect((await response.json() as { body: string }).body).toBe("great to hear!");

  const comment = detail.locator(".comment").filter({ hasText: "great to hear!" });
  await expect(comment).toHaveCount(1);
  await expect(comment.locator(".comment-body p")).toHaveCount(1);
});
