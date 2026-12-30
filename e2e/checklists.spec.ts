import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { openBoard, openCard } from "./support/ui";

// Items added one Enter at a time fold into a single "added N checklist items" activity row per
// checklist. The viewer's card was open before any add, so every assertion on it is realtime: the
// first add arriving as a new row, each later add updating that row in place.

function activityRows(detail: Locator, text: string | RegExp): Locator {
  return detail.locator(".activity-item").filter({ hasText: text });
}

test("checklist items added from card detail collapse into one live activity row per checklist", async ({ testWorkspace, page, signIn, pageAs, apiAs, uniqueName }) => {
  const title = uniqueName("E2E checklist activity");
  const launch = uniqueName("Launch");
  const followUp = uniqueName("Follow-up");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const boardId = testWorkspace.boardId;
  const board = (await (await api.get(`/api/boards/${boardId}?includeCards=false`)).json()) as { lists: { id: string; name: string }[] };
  const backlog = board.lists.find((list) => list.name === "Backlog")!;
  const created = await api.post(`/api/boards/${boardId}/lists/${backlog.id}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const cardId = ((await created.json()) as { id: string }).id;
  const checklistIds = new Map<string, string>();
  for (const checklistTitle of [launch, followUp]) {
    const checklist = await api.post(`/api/cards/${cardId}/checklists`, { data: { title: checklistTitle } });
    expect(checklist.ok(), await checklist.text()).toBe(true);
    checklistIds.set(checklistTitle, ((await checklist.json()) as { id: string }).id);
  }

  const viewer = await pageAs("marcus");
  await openBoard(viewer, testWorkspace.boardName);
  const viewerDetail = await openCard(viewer, title);

  await openBoard(page, testWorkspace.boardName);
  const detail = await openCard(page, title);
  const addItems = async (checklistTitle: string, texts: string[]) => {
    const checklist = detail.locator(`.checklist-block[data-checklist-id="${checklistIds.get(checklistTitle)}"]`);
    const input = checklist.getByPlaceholder("Add an item…");
    // The add form stays open after Enter for batch entry, so only open it when it is closed.
    if (!(await input.isVisible())) await checklist.getByRole("button", { name: "Add an item" }).click();
    for (const text of texts) {
      await input.fill(text);
      await input.press("Enter");
      await expect(checklist.getByText(text, { exact: true })).toBeVisible();
    }
  };

  await addItems(launch, ["Draft release note"]);
  await expect(activityRows(viewerDetail, "added checklist item Draft release note")).toHaveCount(1);

  const launchChecklist = detail.locator(`.checklist-block[data-checklist-id="${checklistIds.get(launch)}"]`);
  const nextItemInput = launchChecklist.getByPlaceholder("Add an item…");
  let releaseResponse!: () => void;
  const pendingResponse = new Promise<void>((resolve) => { releaseResponse = resolve; });
  const endpoint = `/api/cards/${cardId}/checklists/${checklistIds.get(launch)}/items`;
  await page.route(`**${endpoint}`, async (route) => {
    if (route.request().method() !== "POST" || (route.request().postDataJSON() as { text: string }).text !== "Tag the release") {
      await route.continue();
      return;
    }
    // Commit the item and deliver its realtime echo before its HTTP acknowledgement, matching CI.
    const response = await route.fetch();
    await pendingResponse;
    await route.fulfill({ response });
  });
  try {
    await addItems(launch, ["Tag the release"]);
    await nextItemInput.fill("Publish the build");
    const acknowledged = page.waitForResponse((response) => response.url().endsWith(endpoint)
      && response.request().method() === "POST" && (response.request().postDataJSON() as { text: string }).text === "Tag the release");
    releaseResponse();
    await (await acknowledged).finished();
    // Let the released fetch's signal update render before checking the next draft.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(nextItemInput).toHaveValue("Publish the build");
    await page.screenshot({ path: test.info().outputPath("next-checklist-draft-desktop.png") });
  } finally {
    releaseResponse();
  }
  await nextItemInput.press("Enter");
  await expect(launchChecklist.getByText("Publish the build", { exact: true })).toBeVisible();
  await addItems(followUp, ["Announce"]);

  for (const pane of [viewerDetail, detail]) {
    await expect(activityRows(pane, `added 3 checklist items to ${launch}`)).toHaveCount(1);
    await expect(activityRows(pane, "added checklist item Announce")).toHaveCount(1);
    // The first add's row was updated in place, not left beside the collapsed row.
    await expect(activityRows(pane, /added checklist item (Draft release note|Tag the release|Publish the build)/)).toHaveCount(0);
  }
  await viewer.screenshot({ path: test.info().outputPath("viewer-checklist-activity.png") });
});

// Converting a checklist item gives it a card of its own directly below its card. The item's notes
// become the card's description and its sub-checklists become the card's checklists. A second
// user watching the board is the observer, so the placement check is realtime.

function itemLabels(block: Locator): Locator {
  return block.locator(".checklist-items > .checklist-item .checklist-item-label");
}

test("a checklist item converts to a card below its card, taking its notes and sub-checklists", async ({ testWorkspace, page, signIn, pageAs, apiAs, uniqueName }) => {
  const sourceTitle = uniqueName("E2E convert source");
  const nextTitle = uniqueName("E2E convert next");
  const itemText = uniqueName("E2E converted item");
  const notes = "Cover both lossy and lossless output.";
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const boardId = testWorkspace.boardId;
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
  await openBoard(viewer, testWorkspace.boardName);
  const viewerLane = viewer.locator("k-list").filter({ hasText: "Backlog" });
  const viewerTitles = viewerLane.locator("k-card .card-title-text");
  await expect(viewerTitles).toHaveText([sourceTitle, nextTitle]);

  await openBoard(page, testWorkspace.boardName);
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

test("checklist items drag between checklists and between an item's sub-checklists, live for other viewers", async ({ testWorkspace, page, signIn, pageAs, apiAs, uniqueName }) => {
  const title = uniqueName("E2E checklist drag");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const boardId = testWorkspace.boardId;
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
  await openBoard(viewer, testWorkspace.boardName);
  const viewerDetail = await openCard(viewer, title);
  await openBoard(page, testWorkspace.boardName);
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

// Sub-items expand inline under their checklist item and tick there, and the item menu reorders by
// keyboard. A second user's open card is the observer, so every check on it is realtime.

function itemRow(block: Locator, text: string): Locator {
  return block.locator(".checklist-items > .checklist-item").filter({ has: block.page().locator(".checklist-item-label", { hasText: text }) });
}

test("sub-items tick inline and items reorder from the keyboard, live for other viewers", async ({ testWorkspace, page, signIn, pageAs, apiAs, uniqueName }) => {
  const title = uniqueName("E2E checklist sub-items");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const boardId = testWorkspace.boardId;
  const board = (await (await api.get(`/api/boards/${boardId}?includeCards=false`)).json()) as { lists: { id: string; name: string }[] };
  const backlog = board.lists.find((list) => list.name === "Backlog")!;
  const created = await api.post(`/api/boards/${boardId}/lists/${backlog.id}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const cardId = ((await created.json()) as { id: string }).id;
  const checklist = await api.post(`/api/cards/${cardId}/checklists`, {
    data: {
      title: "Release",
      items: [
        { text: "Write notes", subChecklists: [{ title: "Steps", items: [{ text: "Draft" }, { text: "Review", completed: true }] }] },
        { text: "Tag build" },
        { text: "Announce" },
      ],
    },
  });
  expect(checklist.ok(), await checklist.text()).toBe(true);
  const checklistId = ((await checklist.json()) as { id: string }).id;

  const viewer = await pageAs("marcus");
  await openBoard(viewer, testWorkspace.boardName);
  const viewerBlock = (await openCard(viewer, title)).locator(`.checklist-block[data-checklist-id="${checklistId}"]`);
  await openBoard(page, testWorkspace.boardName);
  const block = (await openCard(page, title)).locator(`.checklist-block[data-checklist-id="${checklistId}"]`);

  const notes = itemRow(block, "Write notes");
  const toggle = notes.getByRole("button", { name: "Sub-items" });
  await toggle.click();
  const draft = notes.locator(".checklist-subitem").filter({ hasText: "Draft" });
  await draft.locator(".checklist-check").click();
  await expect(draft.locator(".checklist-check")).toHaveClass(/checked/);
  await expect(toggle).toHaveText(/2\/2/);
  // The observer never expanded the row; its count still converges on the tick.
  await expect(itemRow(viewerBlock, "Write notes").getByRole("button", { name: "Sub-items" })).toHaveText(/2\/2/);

  // Keyboard reorder: a move returns focus to the moved row's menu button so the next step is one
  // key press away.
  const labels = block.locator(".checklist-items > .checklist-item .checklist-item-label");
  const announceMenu = itemRow(block, "Announce").getByRole("button", { name: "Checklist item actions" });
  await announceMenu.press("Enter");
  await page.getByRole("menuitem", { name: "Move up" }).press("Enter");
  await expect(labels).toHaveText(["Write notes", "Announce", "Tag build"]);
  await expect(itemRow(block, "Announce").getByRole("button", { name: "Checklist item actions" })).toBeFocused();
  await expect(viewerBlock.locator(".checklist-items > .checklist-item .checklist-item-label")).toHaveText(["Write notes", "Announce", "Tag build"]);

  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Move down" }).press("Enter");
  await expect(labels).toHaveText(["Write notes", "Tag build", "Announce"]);
  await expect(viewerBlock.locator(".checklist-items > .checklist-item .checklist-item-label")).toHaveText(["Write notes", "Tag build", "Announce"]);
});

// Once any item has a date or assignee, every row keeps those columns and an empty slot shows its
// add button on hover. The hiding rule once out-ranked the hover rule, so the buttons could be
// hovered (their tooltips appeared) but never seen. Opacity, because Playwright counts an
// opacity: 0 element as visible.
test("in a checklist with date and assignee columns, hovering an empty row shows its add buttons", async ({ testWorkspace, page, signIn, apiAs, uniqueName }, testInfo) => {
  const title = uniqueName("E2E checklist columns");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const amelia = (await (await api.get("/api/me")).json()) as { id: string };
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const cardId = ((await created.json()) as { id: string }).id;
  const checklist = await api.post(`/api/cards/${cardId}/checklists`, {
    data: {
      title: "Launch",
      items: [
        { text: "Book venue", assigneeId: amelia.id, dueDateLocalDate: "2030-01-15" },
        { text: "Send invites" },
        { text: "Prepare the rollback note for the database migration", dueDateLocalDate: "2030-01-16", subChecklists: [{ title: "Steps", items: [{ text: "Draft" }] }] },
        { text: "Sign off", dueDateLocalDate: "2030-09-28", dueDateSlot: "endOfWorkDay" },
      ],
    },
  });
  expect(checklist.ok(), await checklist.text()).toBe(true);
  const checklistId = ((await checklist.json()) as { id: string }).id;

  await openBoard(page, testWorkspace.boardName);
  const block = (await openCard(page, title)).locator(`.checklist-block[data-checklist-id="${checklistId}"]`);
  await expect(block.locator(".checklist-items")).toHaveClass(/has-due-column/);
  await expect(block.locator(".checklist-items")).toHaveClass(/has-assignee-column/);
  const empty = itemRow(block, "Send invites");
  const addDate = empty.getByRole("button", { name: "Add checklist item due date" });
  const assign = empty.getByRole("button", { name: "Assign checklist item" });
  await expect(addDate).toHaveCSS("opacity", "0");
  await expect(assign).toHaveCSS("opacity", "0");

  await empty.hover();
  await expect(addDate).toHaveCSS("opacity", "1");
  await expect(assign).toHaveCSS("opacity", "1");
  // The date column keeps its width while the row is hovered, so nothing in the row shifts.
  // Every row shares the width of the widest chip, here one with a year and a time, which a fixed
  // 96px column used to clip at both ends.
  const longChip = itemRow(block, "Sign off").locator(".checklist-item-due");
  const expectChipFits = async () => {
    await expect(longChip).toHaveText(/28 Sept? 2030 · \d{1,2}:\d{2}/);
    expect(await longChip.evaluate((chip) => chip.scrollWidth - chip.clientWidth)).toBeLessThanOrEqual(0);
    const [chip, slot] = [(await longChip.boundingBox())!, (await longChip.locator("..").boundingBox())!];
    expect(chip.width).toBeLessThanOrEqual(slot.width + 0.5);
    return slot.width;
  };
  const columnWidth = await expectChipFits();
  for (const wrap of await block.locator(".checklist-items > .checklist-item .checklist-duedate-wrap").all()) {
    expect(Math.abs((await wrap.boundingBox())!.width - columnWidth)).toBeLessThan(1);
  }
  await page.screenshot({ path: testInfo.outputPath("checklist-columns-hover.png") });

  // Phones leave empty date and assignee actions to the item drawer. The slots once stayed
  // invisible but tappable, and a dated item with sub-items kept a couple of letters of title.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(empty.locator(".checklist-duedate-wrap")).toHaveCSS("pointer-events", "none");
  await expect(empty.locator(".checklist-assignee-wrap")).toHaveCSS("pointer-events", "none");
  const crowded = itemRow(block, "Prepare the rollback note").locator(".checklist-item-text");
  await crowded.scrollIntoViewIfNeeded();
  expect((await crowded.boundingBox())!.width).toBeGreaterThan(200);
  await expectChipFits();
  // The date sits on its own line, starting where the title's text does, with the menu and grip
  // kept beside the title.
  const longRow = itemRow(block, "Sign off");
  const [rowTitle, rowChip, rowGrip] = [
    (await longRow.locator(".checklist-item-label").boundingBox())!,
    (await longChip.boundingBox())!,
    (await longRow.locator(".checklist-item-grip").boundingBox())!,
  ];
  expect(Math.abs(rowChip.x - rowTitle.x)).toBeLessThan(2);
  expect(rowChip.y).toBeGreaterThan(rowTitle.y + rowTitle.height);
  expect(rowGrip.y).toBeLessThan(rowChip.y);
  await page.screenshot({ path: testInfo.outputPath("checklist-columns-phone.png") });
});

test("browser back closes only the checklist item drawer and leaves the card open", async ({ testWorkspace, page, signIn, apiAs, uniqueName }, testInfo) => {
  const title = uniqueName("E2E checklist drawer back");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const cardId = ((await created.json()) as { id: string }).id;
  const checklist = await api.post(`/api/cards/${cardId}/checklists`, {
    data: { title: "Launch", items: [{ text: "Ship it", subChecklists: [{ title: "Steps", items: [{ text: "Draft" }] }] }] },
  });
  expect(checklist.ok(), await checklist.text()).toBe(true);

  await openBoard(page, testWorkspace.boardName);
  // Phones swipe back through browser history, which is what page.goBack() drives.
  await page.setViewportSize({ width: 390, height: 844 });
  const detail = await openCard(page, title);
  const cardUrl = page.url();
  const panel = page.locator(".checklist-item-panel");
  const openDrawer = async () => {
    await detail.locator(".checklist-item-text").filter({ hasText: "Ship it" }).click();
    await expect(panel).toBeVisible();
    await expect(panel.getByText("Steps")).toBeVisible();
  };

  await openDrawer();
  await page.screenshot({ path: testInfo.outputPath("checklist-drawer-phone.png") });
  await page.goBack();
  await expect(panel).toBeHidden();
  await expect(detail).toBeVisible();
  expect(page.url()).toBe(cardUrl);

  // Closing from the drawer's own button consumes its history entry, so the next back closes the card.
  await openDrawer();
  await panel.getByRole("button", { name: "Back to card", exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(detail).toBeVisible();
  await page.goBack();
  await expect(detail).toBeHidden();
});

test("adding a checklist names it Checklist and puts the caret in its first item", async ({ testWorkspace, page, signIn, apiAs, uniqueName }, testInfo) => {
  const title = uniqueName("E2E checklist quick add");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);

  await openBoard(page, testWorkspace.boardName);
  const detail = await openCard(page, title);
  await detail.locator(".checklist-actions").getByRole("button", { name: "Add checklist", exact: true }).click();

  const checklist = detail.locator(".checklist-block").filter({ has: page.locator(".checklist-title", { hasText: /^\s*Checklist\s*$/ }) });
  await expect(checklist).toHaveCount(1);
  const firstItem = checklist.getByPlaceholder("Add an item…");
  await expect(firstItem).toBeFocused();
  await page.keyboard.type("Ship it");
  await page.keyboard.press("Enter");
  await expect(checklist.locator(".checklist-item-text").filter({ hasText: "Ship it" })).toBeVisible();
  await expect(firstItem).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("checklist-quick-add.png") });

  // A sub-checklist added from the item drawer behaves the same way.
  await checklist.locator(".checklist-item-text").filter({ hasText: "Ship it" }).click();
  const panel = page.locator(".checklist-item-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Add checklist", exact: true }).click();
  const subChecklist = panel.locator(".checklist-block").filter({ has: page.locator(".checklist-title", { hasText: /^\s*Checklist\s*$/ }) });
  await expect(subChecklist).toHaveCount(1);
  await expect(subChecklist.getByPlaceholder("Add an item…")).toBeFocused();

  // The card's activity names the item the sub-checklist went on, so it does not read as a second
  // top-level checklist.
  await expect(activityRows(detail, "added sub-checklist Checklist on Ship it")).toHaveCount(1);
  await expect(activityRows(detail, /added checklist Checklist/)).toHaveCount(1);
});

// A sub-checklist item has no drawer of its own, so clicking its text renames it in place and its
// menu drops Rename. Top-level items still open their drawer on click and keep Rename in the menu.
test("clicking a sub-checklist item's text edits it in place", async ({ testWorkspace, page, signIn, apiAs, uniqueName }, testInfo) => {
  const title = uniqueName("E2E sub-item click to edit");
  await signIn(page, "amelia");
  const api = await apiAs("amelia");
  const created = await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } });
  expect(created.ok(), await created.text()).toBe(true);
  const cardId = ((await created.json()) as { id: string }).id;
  const checklist = await api.post(`/api/cards/${cardId}/checklists`, {
    data: { title: "Launch", items: [{ text: "Ship it", subChecklists: [{ title: "Steps", items: [{ text: "Draft" }, { text: "Review" }] }] }] },
  });
  expect(checklist.ok(), await checklist.text()).toBe(true);

  await openBoard(page, testWorkspace.boardName);
  const detail = await openCard(page, title);
  await detail.locator(".checklist-item-text").filter({ hasText: "Ship it" }).click();
  const panel = page.locator(".checklist-item-panel");
  await expect(panel).toBeVisible();

  // Rows are pinned by id: while editing, the text lives in the input's value, not the row's text.
  const rowFor = async (text: string) => {
    const id = await panel.locator(".checklist-item").filter({ hasText: text }).getAttribute("data-checklist-item-id");
    return panel.locator(`.checklist-item[data-checklist-item-id="${id}"]`);
  };
  const draftRow = await rowFor("Draft");
  await draftRow.locator(".checklist-item-text").click();
  const input = draftRow.locator(".checklist-item-input");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Draft");
  await page.screenshot({ path: testInfo.outputPath("sub-item-editing.png") });
  await input.fill("Draft the announcement");
  await input.press("Enter");
  await expect(panel.locator(".checklist-item-text").filter({ hasText: "Draft the announcement" })).toBeVisible();
  // Saved, not just shown: the card's detail carries the new text.
  await expect.poll(async () => (await (await api.get(`/api/cards/${cardId}/detail`)).text())).toContain("Draft the announcement");

  // Escape leaves the text as it was.
  const reviewRow = await rowFor("Review");
  await reviewRow.locator(".checklist-item-text").click();
  await reviewRow.locator(".checklist-item-input").fill("Changed my mind");
  await reviewRow.locator(".checklist-item-input").press("Escape");
  await expect(reviewRow.locator(".checklist-item-text")).toHaveText("Review");

  // The sub-item's menu no longer offers Rename.
  await reviewRow.getByRole("button", { name: "Checklist item actions" }).click();
  const subMenu = page.getByRole("menu");
  await expect(subMenu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  await expect(subMenu.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(subMenu).toBeHidden();

  // A top-level item keeps Rename, and its text still opens the drawer.
  await panel.getByRole("button", { name: "Back to card", exact: true }).click();
  await expect(panel).toBeHidden();
  const topRow = detail.locator(".checklist-item").filter({ hasText: "Ship it" });
  await topRow.getByRole("button", { name: "Checklist item actions" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Rename" })).toBeVisible();
});
