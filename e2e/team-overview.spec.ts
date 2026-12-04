import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { users } from "./support/env";
import { expect, test } from "./support/scenario";
import { boardHref } from "./support/ui";

// Team Cards → Team overview: a manager (Amelia, owner) reads what a teammate (Marcus) is working
// on and what is next for him, from in-progress lists, his own activity, his queue and his other
// assigned cards, and drills into one set of his cards from the panel's stats.

// Each test owns its accounts and workspace; archive cards before workspace teardown as well.
const createdCardIds: string[] = [];
test.afterEach(async ({ apiAs }) => {
  if (!createdCardIds.length) return;
  const api = await apiAs("amelia");
  for (const id of createdCardIds.splice(0)) {
    const archived = await api.patch(`/api/cards/${id}/archive`, { data: { archived: true } });
    expect(archived.ok(), await archived.text()).toBe(true);
  }
});

type BoardLists = { boardId: string; lists: Map<string, string> };

async function scenarioBoard(page: Page, api: APIRequestContext): Promise<BoardLists> {
  const boardId = (await boardHref(page, "E2E primary board")).split("/")[2]!;
  const response = await api.get(`/api/boards/${boardId}?includeCards=false`);
  const { lists } = (await response.json()) as { lists: { id: string; name: string }[] };
  return { boardId, lists: new Map(lists.map((list) => [list.name, list.id])) };
}

async function userId(api: APIRequestContext): Promise<string> {
  const me = await api.get("/api/me");
  expect(me.ok(), await me.text()).toBe(true);
  const body = (await me.json()) as { id?: string; user?: { id: string } };
  return body.user?.id ?? body.id!;
}

async function createCard(api: APIRequestContext, board: BoardLists, title: string, assigneeIds: string[]): Promise<string> {
  const created = await api.post(`/api/boards/${board.boardId}/lists/${board.lists.get("Backlog")}/cards`, { data: { title, assigneeIds } });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = await created.json() as { id: string };
  createdCardIds.push(id);
  return id;
}

async function moveToList(api: APIRequestContext, cardId: string, listId: string) {
  // `afterCardId: null` is the head of the destination list.
  const moved = await api.post(`/api/cards/${cardId}/move`, { data: { listId, afterCardId: null } });
  expect(moved.ok(), await moved.text()).toBe(true);
}

function personPanel(page: Page, name: string): Locator {
  return page.locator("k-team-overview section.person").filter({ has: page.locator(".person-name", { hasText: name }) });
}

function section(panel: Locator, title: "In progress" | "Recently active" | "Up next" | "Assigned" | "Recently done"): Locator {
  return panel.locator(".section").filter({ has: panel.page().locator(".section-title", { hasText: title }) });
}

function stat(panel: Locator, label: "Open" | "In progress" | "Overdue" | "Done 7d"): Locator {
  return panel.locator(".person-stats button.stat").filter({ has: panel.page().locator(".stat-label", { hasText: label }) });
}

function row(scope: Locator, title: string): Locator {
  return scope.locator("button.row").filter({ has: scope.page().locator(".row-title", { hasText: title }) });
}

test("Team overview shows each teammate's in-progress work, own activity, queue and agenda, live", async ({ page, signIn, apiAs, uniqueName }) => {
  const amelia = await apiAs("amelia");
  const marcus = await apiAs("marcus");
  await signIn(page, "amelia");
  const board = await scenarioBoard(page, amelia);
  const marcusId = await userId(marcus);
  // The scenario marks only "In Progress" as active work; "Ready for QA" is not.
  const inProgress = board.lists.get("In Progress")!;
  const readyForQa = board.lists.get("Ready for QA")!;

  const workedOn = uniqueName("E2E overview started by Marcus");
  const triaged = uniqueName("E2E overview started by manager");
  const handedOff = uniqueName("E2E overview handed off by Marcus");
  const managerHandoff = uniqueName("E2E overview handed off by manager");
  const queued = uniqueName("E2E overview queued");
  const overdue = uniqueName("E2E overview overdue");
  const shipped = uniqueName("E2E overview shipped");
  const live = uniqueName("E2E overview live move");
  const unowned = uniqueName("E2E overview nobody owns");
  // Every title above shares uniqueName's per-test suffix. Searching for it narrows the overview's
  // card-derived sections to the selected scenario cards.
  const suffix = workedOn.split(" ").at(-1)!;

  const workedOnId = await createCard(amelia, board, workedOn, [marcusId]);
  const triagedId = await createCard(amelia, board, triaged, [marcusId]);
  const handedOffId = await createCard(amelia, board, handedOff, [marcusId]);
  const managerHandoffId = await createCard(amelia, board, managerHandoff, [marcusId]);
  const queuedId = await createCard(amelia, board, queued, [marcusId]);
  const overdueId = await createCard(amelia, board, overdue, [marcusId]);
  const shippedId = await createCard(amelia, board, shipped, [marcusId]);
  const liveId = await createCard(amelia, board, live, [marcusId]);
  const unownedId = await createCard(amelia, board, unowned, []);

  // Marcus's own work: a card started, one handed off, a completion, and the head of his Up next.
  await moveToList(marcus, workedOnId, inProgress);
  await moveToList(marcus, handedOffId, readyForQa);
  const completed = await marcus.patch(`/api/cards/${shippedId}/completion`, { data: { completed: true } });
  expect(completed.ok(), await completed.text()).toBe(true);
  const queuedResponse = await marcus.post(`/api/work/priorities/${marcusId}/cards`, { data: { cardId: queuedId, afterId: null } });
  expect(queuedResponse.ok(), await queuedResponse.text()).toBe(true);
  // The manager's moves: "in progress" is list state, so a card the manager started is still work
  // Marcus has in progress; but the manager's hand-off is the manager's activity, not Marcus's.
  await moveToList(amelia, triagedId, inProgress);
  await moveToList(amelia, managerHandoffId, readyForQa);
  // Started, but assigned to nobody: no teammate panel can show it.
  await moveToList(amelia, unownedId, inProgress);
  const dated = await amelia.patch(`/api/cards/${overdueId}`, { data: { dueDateLocalDate: "2020-01-06" } });
  expect(dated.ok(), await dated.text()).toBe(true);
  // Overdue *and* in progress: listed under "In progress", so it must carry its own due chip there.
  const overdueInProgress = await amelia.patch(`/api/cards/${workedOnId}`, { data: { dueDateLocalDate: "2020-01-07" } });
  expect(overdueInProgress.ok(), await overdueInProgress.text()).toBe(true);

  await page.goto("/team-cards");
  await page.getByRole("button", { name: "Team overview" }).click();
  await page.getByRole("searchbox", { name: "Search cards" }).fill(suffix);
  const panel = personPanel(page, "Marcus Cole");
  await expect(panel).toBeVisible();

  // Nothing but the stats between the header and the sections: no workflow stage bar.
  await expect(panel.locator(".stages, .stage-bar, .stage-legend")).toHaveCount(0);

  const inProgressSection = section(panel, "In progress");
  await expect(row(inProgressSection, workedOn).locator(".row-time.is-running")).toHaveText(/^\s*(<1|\d+)m\s*$/);
  await expect(row(inProgressSection, workedOn).locator(".row-context")).toContainText("In Progress");
  await expect(row(inProgressSection, triaged).locator(".row-time.is-running")).toBeVisible();
  await expect(stat(panel, "In progress")).toHaveClass(/\btone-accent\b/);
  await expect(stat(panel, "In progress").locator(".stat-value")).toHaveText("2");

  const recent = section(panel, "Recently active");
  await expect(row(recent, handedOff).locator(".row-note")).toHaveText(/^Moved /);
  await expect(row(recent, handedOff).locator(".row-context")).toContainText("Ready for QA");
  await expect(row(recent, managerHandoff)).toHaveCount(0);
  // An in-progress card is not repeated under "Recently active" even though Marcus moved it.
  await expect(row(recent, workedOn)).toHaveCount(0);

  const upNext = section(panel, "Up next");
  await expect(row(upNext, queued).locator(".row-rank")).toHaveText("1");

  // "Assigned" (formerly "Coming up"): the rest of his open cards, soonest due first.
  const assigned = section(panel, "Assigned");
  await expect(row(assigned, overdue).locator(".row-due")).toHaveClass(/\boverdue\b/);
  // The overdue count names both cards: one under "Assigned", the other flagged where it is shown.
  await expect(stat(panel, "Overdue")).toHaveClass(/\btone-danger\b/);
  await expect(stat(panel, "Overdue").locator(".stat-value")).toHaveText("2");
  await expect(row(inProgressSection, workedOn).locator(".row-due.overdue")).toBeVisible();
  await expect(row(assigned, workedOn)).toHaveCount(0);

  // Chips share the wrapping meta line under the title (after board · list), never beside the title.
  const chip = row(inProgressSection, workedOn).locator(".row-context .row-due");
  await expect(chip).toBeVisible();
  const chipBox = await chip.boundingBox();
  const titleBox = await row(inProgressSection, workedOn).locator(".row-title").boundingBox();
  expect(chipBox!.y).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height - 1);

  await expect(row(section(panel, "Recently done"), shipped)).toBeVisible();

  // The stats are toggles: Overdue swaps the summary for every overdue card, and back again.
  await stat(panel, "Overdue").click();
  await expect(stat(panel, "Overdue")).toHaveAttribute("aria-pressed", "true");
  const drillDown = panel.locator(".section.drill-down");
  await expect(drillDown.locator(".section-title")).toContainText("Overdue");
  await expect(row(drillDown, overdue)).toBeVisible();
  await expect(row(drillDown, workedOn)).toBeVisible();
  await expect(row(drillDown, queued)).toHaveCount(0);
  await expect(section(panel, "Assigned")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("team-overview-overdue.png"), fullPage: true });
  await stat(panel, "Done 7d").click();
  await expect(row(drillDown, shipped)).toBeVisible();
  await stat(panel, "Done 7d").click();
  await expect(drillDown).toHaveCount(0);
  await expect(section(panel, "Assigned")).toBeVisible();

  // In-progress work nobody owns gets its own panel instead of disappearing.
  const unownedPanel = page.locator("k-team-overview section.unowned");
  await expect(row(unownedPanel, unowned).locator(".row-time.is-running")).toBeVisible();
  await expect(row(panel, unowned)).toHaveCount(0);

  // Realtime: Marcus starts another card while the overview is open, and it arrives without a reload.
  await moveToList(marcus, liveId, inProgress);
  await expect(row(inProgressSection, live).locator(".row-time.is-running")).toBeVisible();
  await expect(stat(panel, "In progress").locator(".stat-value")).toHaveText("3");
  await page.screenshot({ path: test.info().outputPath("team-overview.png"), fullPage: true });
  // Wide screens: never more than three panels to a row, so none gets compressed.
  await page.setViewportSize({ width: 2400, height: 1000 });
  const columns = await page.locator("k-team-overview .overview-grid").evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length);
  expect(columns).toBeLessThanOrEqual(3);
  await page.screenshot({ path: test.info().outputPath("team-overview-wide.png") });
  // Phone width: panels stack into one column without horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("team-overview-phone.png") });
  await page.setViewportSize({ width: 1440, height: 900 });

  // A row opens the card over the overview.
  await row(inProgressSection, workedOn).click();
  await expect(page.getByRole("dialog", { name: `Card detail: ${workedOn}` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: `Card detail: ${workedOn}` })).toBeHidden();

  // The panel's open action lands on Marcus's own board, focused on him.
  await panel.getByRole("button", { name: "Open Marcus Cole’s cards" }).click();
  await expect(page.locator("section.workspace-board").first()).toBeVisible();
  await expect(page.locator("k-card").filter({ hasText: workedOn })).toHaveCount(1);
  await expect(page.locator("button.k-toolbar-trigger.is-set").filter({ hasText: "Marcus Cole" })).toBeVisible();
});

test("Team overview focuses one teammate with their Up next docked, curated from Not queued, live for them", async ({ page, signIn, apiAs, pageAs, uniqueName }) => {
  const amelia = await apiAs("amelia");
  const marcus = await apiAs("marcus");
  await signIn(page, "amelia");
  const board = await scenarioBoard(page, amelia);
  const marcusId = await userId(marcus);

  const head = uniqueName("E2E dock head");
  const sooner = uniqueName("E2E dock due sooner");
  const later = uniqueName("E2E dock due later");
  const suffix = head.split(" ").at(-1)!;
  const headId = await createCard(amelia, board, head, [marcusId]);
  // The focus/fold assertions below need another non-viewer with matching work.
  await createCard(amelia, board, uniqueName("E2E dock other teammate"), [await userId(await apiAs("priya"))]);
  // Exercise appending after an existing queue, without inheriting demo priorities.
  for (let index = 0; index < 2; index++) {
    const cardId = await createCard(amelia, board, uniqueName(`E2E queued background ${index}`), [marcusId]);
    const added = await marcus.post(`/api/work/priorities/${marcusId}/cards`, { data: { cardId, afterId: null } });
    expect(added.ok(), await added.text()).toBe(true);
  }
  const soonerId = await createCard(amelia, board, sooner, [marcusId]);
  const laterId = await createCard(amelia, board, later, [marcusId]);
  for (const [id, due] of [[soonerId, "2099-01-05"], [laterId, "2099-03-05"]] as const) {
    const dated = await amelia.patch(`/api/cards/${id}`, { data: { dueDateLocalDate: due } });
    expect(dated.ok(), await dated.text()).toBe(true);
  }
  const queued = await marcus.post(`/api/work/priorities/${marcusId}/cards`, { data: { cardId: headId, afterId: null } });
  expect(queued.ok(), await queued.text()).toBe(true);
  // The two background cards plus the new head form the complete initial queue.
  expect(((await queued.json()) as { totalCount: number }).totalCount).toBe(3);
  const queueSize = 3;

  // Marcus keeps his own Up next open in the shell drawer: Amelia's edits must reach it live.
  const marcusPage = await pageAs("marcus");
  await marcusPage.getByRole("button", { name: /^Up next/ }).first().click();
  const marcusQueue = marcusPage.locator("k-my-priorities-panel");
  await expect(marcusQueue.locator(".panel-row").filter({ hasText: head })).toBeVisible();

  await page.goto("/team-cards");
  await page.getByRole("button", { name: "Team overview" }).click();
  // The retired Up next display is gone from the display switch.
  await expect(page.getByRole("button", { name: "Up next view" })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search cards" }).fill(suffix);
  const panel = personPanel(page, "Marcus Cole");
  await section(panel, "Up next").getByRole("button", { name: "Edit Up next for Marcus Cole" }).click();

  const dock = page.locator("k-up-next-panel");
  await expect(dock.locator(".panel-target")).toHaveText("Marcus Cole");
  await expect(panel).toHaveClass(/\bis-docked\b/);
  // Edit focuses the overview on Marcus: his panel alone, and his chip pressed in the person strip.
  await expect(page.locator("k-team-overview section.person")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Show everyone instead of Marcus Cole" }).first()).toHaveAttribute("aria-pressed", "true");
  // Search, scope and Filter stay together in the query bar; the strip is a row of its own.
  // boundingBox() does not wait, so settle both first or a re-render reads as null.
  const searchInput = page.getByRole("searchbox", { name: "Search cards" });
  const stripNav = page.locator("k-team-overview .person-strip");
  await expect(searchInput).toBeVisible();
  await expect(stripNav).toBeVisible();
  const searchBox = (await searchInput.boundingBox())!;
  const strip = (await stripNav.boundingBox())!;
  expect(strip.y).toBeGreaterThan(searchBox.y + searchBox.height);
  const queueRow = (title: string) => dock.locator("k-priority-queue .panel-row").filter({ hasText: title });
  const notQueuedRow = (title: string) => dock.locator(".not-queued-row").filter({ hasText: title });
  await expect(queueRow(head).locator(".row-rank")).toHaveText("1");

  // Not queued ignores the overview's search (the queue does too), and puts the sooner due first.
  await expect(notQueuedRow(sooner)).toBeVisible();
  // The search entered above can still be settling. During that foreground refresh the dock
  // disables editing and hides candidates; boundingBox itself does not wait for them to return.
  await expect.poll(async () => {
    const soonerBox = await notQueuedRow(sooner).boundingBox();
    const laterBox = await notQueuedRow(later).boundingBox();
    return !!soonerBox && !!laterBox && soonerBox.y < laterBox.y;
  }).toBe(true);
  await expect(notQueuedRow(head)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("team-overview-dock.png") });

  // + appends: last in the dock, counted in the overview's queue head, and live in Marcus's drawer.
  await notQueuedRow(sooner).getByRole("button", { name: "Add to Up next" }).click();
  await expect(queueRow(sooner).locator(".row-rank")).toHaveText(String(queueSize + 1));
  await expect(notQueuedRow(sooner)).toHaveCount(0);
  // While docked, his panel's own Up next section steps aside: the dock is the one list of it.
  await expect(section(panel, "Up next")).toHaveCount(0);
  await expect(marcusQueue.locator(".panel-row").filter({ hasText: sooner }).locator(".row-rank")).toHaveText(String(queueSize + 1));

  // Dragging a Not queued card onto the head of the queue ranks it first.
  const source = notQueuedRow(later);
  const target = queueRow(head);
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(from.x + 40, from.y + from.height / 2 + ((to.y + 4) - (from.y + from.height / 2)) * (step / 12));
  }
  await page.mouse.up();
  await expect(queueRow(later).locator(".row-rank")).toHaveText("1");
  await expect(queueRow(head).locator(".row-rank")).toHaveText("2");
  await expect(marcusQueue.locator(".panel-row").filter({ hasText: later }).locator(".row-rank")).toHaveText("1");

  // Removing returns the card to Not queued.
  await queueRow(sooner).hover();
  await queueRow(sooner).getByRole("button", { name: "Remove from Up next" }).click();
  await expect(notQueuedRow(sooner)).toBeVisible();
  await expect(marcusQueue.locator(".panel-row").filter({ hasText: sooner })).toHaveCount(0);

  // Phone width: the dock is a bottom sheet over Marcus's panel, with no horizontal overflow, and
  // closing it leaves his panel in view.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dock).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("team-overview-dock-phone.png") });
  await dock.getByRole("button", { name: "Close Up next" }).click();
  await expect(dock).toHaveCount(0);
  await expect(panel).toBeVisible();
  // Closed, the section is back, counting what the dock added (sooner went in and out; later stayed).
  await expect(section(panel, "Up next").locator(".section-count")).toHaveText(String(queueSize + 1));
  await page.setViewportSize({ width: 1440, height: 900 });

  // Everyone brings every panel back; another teammate's name focuses them instead.
  await page.locator("k-team-overview .strip-everyone").click();
  await expect(page.locator("k-team-overview section.person").nth(1)).toBeVisible();
  const teammates = page.locator("k-team-overview section.person:not(.unowned)");
  const other = teammates.filter({ hasNot: page.locator(".person-name", { hasText: "Marcus Cole" }) }).first();
  const otherName = (await other.locator(".person-name").textContent())!.trim();
  await other.locator(".person-focus").click();
  await expect(teammates).toHaveCount(1);
  await expect(page.locator("k-team-overview section.unowned")).toHaveCount(0);
  await expect(page.locator("k-team-overview .person-name")).toHaveText(otherName);
  // A picked teammate's panel carries their completed-cards grid, the same one as their profile card.
  const completed = teammates.locator(".section-completed");
  // It fills the section with as many weeks as fit at the profile's cell size, and says how many.
  await expect(completed.locator(".ag-weeks[aria-label]")).toBeVisible();
  const shownWeeks = await completed.locator(".ag-week").count();
  expect(shownWeeks).toBeGreaterThanOrEqual(18);
  await expect(completed.locator(".section-summary")).toContainText(`in ${shownWeeks} weeks`);
  await completed.screenshot({ path: test.info().outputPath("team-overview-completed.png") });
  // Their avatar opens their profile card, as avatars do everywhere else.
  await teammates.locator("k-avatar").first().click();
  await expect(page.getByRole("dialog", { name: `${otherName} profile` })).toBeVisible();
  await page.keyboard.press("Escape");
  // Any day in it opens Work done on that day, however far back, still about them alone; the URL
  // records the display, so Back returns to their overview.
  const oldest = completed.locator(".ag-cell.is-selectable").first();
  await oldest.click();
  await expect(page).toHaveURL(/[?&]view=history\b/);
  await expect(page.locator("k-work-done-view .wd-range-label")).not.toHaveText("Today");
  // Loaded, not refused: an old day used to be rejected by the server.
  await expect(page.locator("k-work-done-view .wd-empty")).not.toContainText("could not be loaded");
  await expect(page.locator("k-activity-strip header")).not.toContainText("Past");
  await page.goBack();
  await expect(page).toHaveURL(/[?&]view=overview\b/);
  await expect(page.locator("k-team-overview .person-name")).toHaveText(otherName);
  await page.locator("k-team-overview .person-focus").click();
  await expect(page.locator("k-team-overview section.person").nth(1)).toBeVisible();

  // Folding a section folds it in every panel, and the fold survives a reload.
  const assignedToggles = page.locator("k-team-overview .section.tone-assigned .section-toggle");
  await expect(assignedToggles.nth(1)).toHaveAttribute("aria-expanded", "true");
  await assignedToggles.first().click();
  for (const toggle of await assignedToggles.all()) await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("k-team-overview .section.tone-assigned .row")).toHaveCount(0);
  await page.reload();
  await expect(assignedToggles.first()).toHaveAttribute("aria-expanded", "false");
  await assignedToggles.first().click();
  await expect(assignedToggles.first()).toHaveAttribute("aria-expanded", "true");

  // Any panel header's fold-all button folds every section in every panel, then unfolds them.
  const sectionToggles = page.locator("k-team-overview .section-toggle");
  await page.getByRole("button", { name: "Collapse all sections" }).nth(1).click();
  for (const toggle of await sectionToggles.all()) await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Expand all sections" }).first().click();
  for (const toggle of await sectionToggles.all()) await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test("Team overview hides guests from other organisations by default, and remembers the toggle", async ({ page, signIn, apiAs, testWorkspace }) => {
  const owner = await apiAs("amelia");
  const granted = await owner.post(`/api/workspaces/${testWorkspace.id}/guests/invitations`, {
    data: { boardId: testWorkspace.boardId, email: users.maya.email, role: "editor" },
  });
  expect(granted.ok(), await granted.text()).toBe(true);
  await signIn(page, "amelia");
  await page.goto("/team-cards");
  await page.getByRole("button", { name: "Team overview" }).click();
  const strip = page.locator("k-team-overview .person-strip");
  const toggle = strip.getByRole("button", { name: "Hide guests" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(strip.locator(".strip-chip", { hasText: "Maya" })).toHaveCount(0);
  await expect(page.locator("k-team-overview .person-name", { hasText: "Maya Chen" })).toHaveCount(0);
  await expect(strip.locator(".strip-chip", { hasText: "Marcus" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("team-overview-hide-guests.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  // On a phone the strip scrolls sideways; the toggle at its far end must still be reachable.
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("team-overview-hide-guests-phone.png") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(strip.locator(".strip-chip", { hasText: "Maya" })).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(strip.locator(".strip-chip", { hasText: "Maya" })).toBeVisible();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(strip.locator(".strip-chip", { hasText: "Maya" })).toBeVisible();

  // Hiding a focused guest returns focus to everyone still visible.
  await strip.locator(".strip-chip", { hasText: "Maya" }).click();
  await expect(strip.locator(".strip-chip", { hasText: "Maya" })).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(strip.locator(".strip-everyone")).toHaveAttribute("aria-pressed", "true");
  await expect(strip.locator(".strip-chip", { hasText: "Maya" })).toHaveCount(0);
});

test("Team overview hides hosts of boards the viewer visits as a guest", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const owner = await apiAs("amelia");
  const granted = await owner.post(`/api/workspaces/${testWorkspace.id}/guests/invitations`, {
    data: { boardId: testWorkspace.boardId, email: users.maya.email, role: "editor" },
  });
  expect(granted.ok(), await granted.text()).toBe(true);
  const title = uniqueName("E2E guest host work");
  const card = await owner.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: {
    title, assigneeIds: [await userId(await apiAs("marcus"))],
  } });
  expect(card.ok(), await card.text()).toBe(true);

  await signIn(page, "maya", "/team-cards");
  await page.getByRole("button", { name: "Team overview" }).click();
  const strip = page.locator("k-team-overview .person-strip");
  const toggle = strip.getByRole("button", { name: "Hide guests" });
  // Explicitly enable hiding before checking the reverse relationship, so the regression also
  // catches host misclassification independently of the default preference.
  if (await toggle.getAttribute("aria-pressed") === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(strip.locator(".strip-chip", { hasText: "Marcus" })).toHaveCount(0);
  await expect(personPanel(page, "Marcus Cole")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("team-overview-guest-hosts.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("team-overview-guest-hosts-phone.png") });
  await page.setViewportSize({ width: 1440, height: 900 });

  await toggle.click();
  await expect(strip.locator(".strip-chip", { hasText: "Marcus" })).toBeVisible();
  await expect(row(personPanel(page, "Marcus Cole"), title)).toBeVisible();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(strip.locator(".strip-chip", { hasText: "Marcus" })).toBeVisible();
});

test("My overview shows only the viewer's panel, live, and docks their own Up next", async ({ page, signIn, apiAs, uniqueName }) => {
  const amelia = await apiAs("amelia");
  const marcus = await apiAs("marcus");
  await signIn(page, "marcus");
  const board = await scenarioBoard(page, marcus);
  const marcusId = await userId(marcus);
  const ameliaId = await userId(amelia);
  const inProgress = board.lists.get("In Progress")!;

  const started = uniqueName("E2E my overview started");
  const queued = uniqueName("E2E my overview queued");
  const live = uniqueName("E2E my overview live move");
  const theirs = uniqueName("E2E my overview someone else's");
  const unowned = uniqueName("E2E my overview nobody owns");
  const suffix = started.split(" ").at(-1)!;

  const startedId = await createCard(amelia, board, started, [marcusId]);
  const queuedId = await createCard(amelia, board, queued, [marcusId]);
  const liveId = await createCard(amelia, board, live, [marcusId]);
  const theirsId = await createCard(amelia, board, theirs, [ameliaId]);
  const unownedId = await createCard(amelia, board, unowned, []);
  await moveToList(marcus, startedId, inProgress);
  await moveToList(amelia, theirsId, inProgress);
  await moveToList(amelia, unownedId, inProgress);
  const queuedResponse = await marcus.post(`/api/work/priorities/${marcusId}/cards`, { data: { cardId: queuedId, afterId: null } });
  expect(queuedResponse.ok(), await queuedResponse.text()).toBe(true);

  await page.goto("/my-cards");
  await page.getByRole("button", { name: "My overview", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search cards" }).fill(suffix);
  const panel = personPanel(page, "Marcus Cole");
  await expect(panel).toBeVisible();

  // One panel, the viewer's: no person strip, no unowned panel, nobody else's work.
  await expect(page.locator("k-team-overview section.person")).toHaveCount(1);
  await expect(page.locator("k-team-overview .person-strip")).toHaveCount(0);
  await expect(page.locator("k-team-overview section.unowned")).toHaveCount(0);
  await expect(page.getByText(theirs)).toHaveCount(0);
  await expect(page.getByText(unowned)).toHaveCount(0);
  // The viewer's own completed-cards grid, as on their profile card.
  await expect(panel.locator(".section-completed .ag-weeks[aria-label]")).toBeVisible();

  const inProgressSection = section(panel, "In progress");
  await expect(row(inProgressSection, started).locator(".row-time.is-running")).toBeVisible();
  // The dock is the lens's own, so it may already be open from the board display's remembered
  // preference; while it is, the panel leaves its Up next section out rather than listing the queue
  // twice, and the toolbar's Up next control (kept on My overview) puts the dock away.
  const upNextToggle = page.locator("k-global-work .up-next-toggle");
  await expect(upNextToggle).toBeVisible();
  if (await page.locator("k-up-next-panel").count()) {
    await expect(section(panel, "Up next")).toHaveCount(0);
    await upNextToggle.click();
  }
  await expect(row(section(panel, "Up next"), queued).locator(".row-rank")).toHaveText("1");

  // Realtime: someone else moves one of the viewer's cards in, and it arrives without a reload.
  await moveToList(amelia, liveId, inProgress);
  await expect(row(inProgressSection, live).locator(".row-time.is-running")).toBeVisible();
  await expect(stat(panel, "In progress").locator(".stat-value")).toHaveText("2");

  // Edit docks the viewer's own queue beside the panel, and the dock's Close puts it away again.
  await expect(page.locator("k-up-next-panel")).toHaveCount(0);
  await section(panel, "Up next").getByRole("button", { name: "Edit your Up next" }).click();
  const dock = page.locator("k-up-next-panel");
  await expect(dock.getByText(queued).first()).toBeVisible();
  await expect(section(panel, "Up next")).toHaveCount(0);
  await expect(upNextToggle).toHaveClass(/\bis-set\b/);
  // The only panel needs no ring tying it to the dock.
  await expect(panel).not.toHaveClass(/\bis-docked\b/);
  await page.screenshot({ path: test.info().outputPath("my-overview.png"), fullPage: true });
  await dock.getByRole("button", { name: "Close Up next" }).click();
  await expect(dock).toHaveCount(0);
  await expect(row(section(panel, "Up next"), queued)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("my-overview-phone.png") });

  // A recent day in the viewer's grid opens their Work done on that day.
  await panel.locator(".section-completed .ag-cell.is-selectable").last().click();
  await expect(page.locator("k-work-done-view .wd-range-label")).toHaveText("Today");
});

test("Overview credits an automation's completion to the card's assignees, live", async ({ page, signIn, apiAs, pageAs, testWorkspace, uniqueName }) => {
  const amelia = await apiAs("amelia");
  const marcus = await apiAs("marcus");
  await signIn(page, "amelia");
  const board = await scenarioBoard(page, amelia);
  const marcusId = await userId(marcus);
  const done = board.lists.get("Done")!;
  // The common setup: entering Done completes the card. The automation, not a person, records the
  // completion, so the activity row has no actor.
  const rule = await amelia.post(`/api/workspaces/${testWorkspace.id}/automations`, { data: {
    enabled: true, triggerType: "card_enters_list", triggerListId: done, applyOnCreate: false,
    actions: [{ type: "set_completion", config: { completed: true } }],
  } });
  expect(rule.ok(), await rule.text()).toBe(true);

  const shipped = uniqueName("E2E overview shipped by automation");
  const suffix = shipped.split(" ").at(-1)!;
  const shippedId = await createCard(amelia, board, shipped, [marcusId]);

  await page.goto("/team-cards");
  await page.getByRole("button", { name: "Team overview", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search cards" }).fill(suffix);
  const marcusPanel = personPanel(page, "Marcus Cole");
  // The searched view has settled once the card is listed as his open work.
  await expect(row(section(marcusPanel, "Assigned"), shipped)).toBeVisible();
  await expect(section(marcusPanel, "Recently done")).toHaveCount(0);

  // Amelia drags Marcus's card into Done: the completion is Marcus's delivery, not Amelia's.
  await moveToList(amelia, shippedId, done);
  const detail = await amelia.get(`/api/cards/${shippedId}/detail`);
  expect((await detail.json() as { card: { completedAt: string | null } }).card.completedAt).not.toBeNull();
  await expect(row(section(marcusPanel, "Recently done"), shipped)).toBeVisible();
  await expect(stat(marcusPanel, "Done 7d").locator(".stat-value")).toHaveText("1");
  const ameliaPanel = personPanel(page, "Amelia");
  await expect(row(section(ameliaPanel, "Recently done"), shipped)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("team-overview-automated-done.png"), fullPage: true });

  // The My lens reads the same feed through the viewer's own filter.
  const marcusPage = await pageAs("marcus");
  await marcusPage.goto("/my-cards");
  await marcusPage.getByRole("button", { name: "My overview", exact: true }).click();
  await marcusPage.getByRole("searchbox", { name: "Search cards" }).fill(suffix);
  await expect(row(section(personPanel(marcusPage, "Marcus Cole"), "Recently done"), shipped)).toBeVisible();
});

for (const lens of ["my", "team"] as const) {
  test(`${lens} overview drags assigned and in-progress cards into Up next`, async ({ page, signIn, apiAs, pageAs, uniqueName }, testInfo) => {
    const amelia = await apiAs("amelia");
    const marcus = await apiAs("marcus");
    await signIn(page, lens === "my" ? "marcus" : "amelia");
    const board = await scenarioBoard(page, amelia);
    const marcusId = await userId(marcus);
    const assigned = uniqueName("E2E drag assigned");
    const started = uniqueName("E2E drag started");
    await createCard(amelia, board, assigned, [marcusId]);
    const startedId = await createCard(amelia, board, started, [marcusId]);
    await moveToList(amelia, startedId, board.lists.get("In Progress")!);

    const observer = await pageAs("marcus");
    await observer.getByRole("button", { name: /^Up next/ }).first().click();
    const liveQueue = observer.locator("k-my-priorities-panel");
    await page.goto(`/${lens}-cards`);
    await page.getByRole("button", { name: lens === "my" ? "My overview" : "Team overview", exact: true }).click();
    const panel = personPanel(page, "Marcus Cole");
    if (lens === "team") {
      await panel.getByRole("button", { name: "Edit Up next for Marcus Cole" }).click();
    } else if (!await page.locator("k-up-next-panel").count()) {
      await page.locator("k-global-work .up-next-toggle").click();
    }
    const dock = page.locator("k-up-next-panel");
    const queueRows = dock.locator(".panel-row");
    await expect(dock).toBeVisible();

    for (const [title, sectionName] of [[assigned, "Assigned"], [started, "In progress"]] as const) {
      const source = row(section(panel, sectionName), title);
      await expect(source).toBeVisible();
      await expect(source).not.toHaveClass(/cdk-drag-disabled/);
      const from = (await source.boundingBox())!;
      const target = (await dock.locator(".panel-rows").boundingBox())!;
      await page.mouse.move(from.x + 40, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + 50, from.y + from.height / 2);
      await page.mouse.move(target.x + 60, target.y + 8, { steps: 20 });
      await page.mouse.up();
      await expect(queueRows.first()).toContainText(title);
      await expect(liveQueue.locator(".panel-row").first()).toContainText(title);
      // Queueing copies the card; it neither moves its workflow list nor removes the source row.
      await expect(source).toBeVisible();
      await expect(source).toHaveClass(/cdk-drag-disabled/);
    }
    await expect(queueRows).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath(`${lens}-overview-drag-desktop.png`), animations: "disabled" });
    await page.reload();
    if (lens === "team") {
      await panel.getByRole("button", { name: "Edit Up next for Marcus Cole" }).click();
    }
    await expect(dock.locator(".panel-row").first()).toContainText(started);
    await expect(dock.locator(".panel-row").nth(1)).toContainText(assigned);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${lens}-overview-drag-phone.png`), animations: "disabled" });
  });
}
