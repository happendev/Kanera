import { createCardApi, type CreatedCard } from "./support/helpers";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { users } from "./support/env";
import { openBoard } from "./support/ui";

// The board Timeline (Gantt) view. One member drags bars and draws a dependency; a second member
// keeps the same view open and only ever learns about it through realtime, which is the part no
// unit test can exercise. Dates are chosen relative to today so the bars sit inside the first
// screen of the chart and the schedule's working-day arithmetic is the real one.


function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The Monday at least a week ahead of today, so no bar starts in the past or on a weekend. */
function nextPlanningMonday(): Date {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + 7);
  while (date.getUTCDay() !== 1) date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

function plusDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

async function createScheduledCard(api: APIRequestContext, boardId: string, listId: string, title: string, start: Date, due: Date) {
  return createCardApi(api, boardId, listId, title, { atTop: true, startDateLocalDate: isoDate(start), dueDateLocalDate: isoDate(due) });
}

async function datesOf(api: APIRequestContext, boardId: string, cardId: string): Promise<{ start: string | null; due: string | null }> {
  const response = await api.post("/api/cards/dependency-graph", { data: { boardId } });
  expect(response.ok(), await response.text()).toBe(true);
  const { cards } = (await response.json()) as { cards: { id: string; startDateLocalDate: string | null; dueDateLocalDate: string | null }[] };
  const card = cards.find((candidate) => candidate.id === cardId);
  return { start: card?.startDateLocalDate ?? null, due: card?.dueDateLocalDate ?? null };
}

function wireBetween(page: Page, blocker: CreatedCard, dependent: CreatedCard) {
  return page.locator(`k-board-timeline-view .tl-wire-hit[aria-label="${dependent.key} waits on ${blocker.key}"]`);
}

function bar(page: Page, card: CreatedCard) {
  return page.locator(`k-board-timeline-view .tl-row-card[data-card-id="${card.id}"] .tl-bar`);
}

async function openTimeline(page: Page) {
  await page.getByRole("button", { name: "Timeline view", exact: true }).click();
  await expect(page).toHaveURL(/view=timeline/);
}

test("the timeline draws bars, reschedules by drag, flags conflicts and draws dependencies, live for a second member", async ({ testWorkspace, page, signIn, pageAs, apiAs, uniqueName }) => {
  const backlogId = testWorkspace.lists.get("Backlog")!;
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const api = await apiAs("amelia");
  const boardId = testWorkspace.boardId;
  const monday = nextPlanningMonday();
  // first: Mon–Wed; second: Thu–Fri of the same week and waiting on first; third: the next Monday.
  const first = await createScheduledCard(api, testWorkspace.boardId, backlogId, uniqueName("E2E timeline first"), monday, plusDays(monday, 2));
  const second = await createScheduledCard(api, testWorkspace.boardId, backlogId, uniqueName("E2E timeline second"), plusDays(monday, 3), plusDays(monday, 4));
  const third = await createScheduledCard(api, testWorkspace.boardId, backlogId, uniqueName("E2E timeline third"), plusDays(monday, 7), plusDays(monday, 8));
  const created = [first, second, third];

  try {
    const link = await api.post(`/api/cards/${second.id}/relations`, { data: { targetCardId: first.id, direction: "blocked_by" } });
    expect(link.status(), await link.text()).toBe(201);
    // A second member watches the same chart; nothing below reloads their page.
    const viewer = await pageAs("marcus");
    await openBoard(viewer, testWorkspace.boardName);
    await openTimeline(viewer);
    await expect(bar(viewer, first)).toBeVisible();
    const viewerBefore = (await bar(viewer, first).boundingBox())!;
    // The chart opens fitted to the plan, so the scale depends on the board; read it off the
    // three-day bar rather than assuming one.
    const viewerPxPerDay = viewerBefore.width / 3;
    // The only initial wire is the dependency created above.
    const wires = viewer.locator("k-board-timeline-view .tl-wire-hit");
    await expect(wireBetween(viewer, first, second)).toHaveCount(1);
    await expect(wires).toHaveCount(1);
    const baselineWires = 1;
    await expect(bar(viewer, second)).not.toHaveClass(/has-conflict/);

    await openTimeline(page);
    // Drag the first bar two days later. It keeps its working-day length, so Mon–Wed becomes
    // Wed–Fri, and its dependent (Thu–Fri) now starts before it finishes: a conflict.
    const box = (await bar(page, first).boundingBox())!;
    const pxPerDay = box.width / 3;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + pxPerDay, box.y + box.height / 2, { steps: 3 });
    await page.mouse.move(box.x + box.width / 2 + pxPerDay * 2, box.y + box.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect.poll(() => datesOf(api, boardId, first.id)).toEqual({ start: isoDate(plusDays(monday, 2)), due: isoDate(plusDays(monday, 4)) });
    await expect(page.locator("k-board-timeline-view .tl-corner-count.is-warning")).toContainText(/scheduling conflict/);
    await expect(bar(page, second)).toHaveClass(/has-conflict/);

    // The other member's bar moved by the same two days, and their chart flags the conflict too.
    await expect.poll(async () => (await bar(viewer, first).boundingBox())!.x - viewerBefore.x).toBeCloseTo(viewerPxPerDay * 2, 0);
    await expect(bar(viewer, second)).toHaveClass(/has-conflict/);

    // Critical path: the chained cards light up, the unchained third stays plain.
    // Critical path is a Display menu toggle in the board's toolbar.
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Critical path", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(bar(page, first)).toHaveClass(/is-critical/);
    await expect(bar(page, second)).toHaveClass(/is-critical/);
    await expect(bar(page, third)).not.toHaveClass(/is-critical/);
    // Filtering is presentation-only: hiding the blocker must retain its conflict and critical path.
    const search = page.getByRole("searchbox", { name: "Search cards", exact: true });
    await search.fill(second.title);
    await expect(bar(page, first)).toHaveCount(0);
    await expect(bar(page, second)).toHaveClass(/has-conflict/);
    await expect(bar(page, second)).toHaveClass(/is-critical/);
    await search.fill("");
    // Critical path is a Display menu toggle in the board's toolbar.
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Critical path", exact: true }).click();
    await page.keyboard.press("Escape");

    // Draw a dependency: from the second bar's handle onto the third card's bar. Both rows are
    // brought on screen first; the pointer only finds a target it can actually hit.
    await bar(page, third).scrollIntoViewIfNeeded();
    await bar(page, second).scrollIntoViewIfNeeded();
    await bar(page, second).hover();
    const handle = page.locator(`k-board-timeline-view .tl-row-card[data-card-id="${second.id}"] .tl-link-handle`);
    const from = (await handle.boundingBox())!;
    const target = (await bar(page, third).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 });
    await expect(bar(page, third)).toHaveClass(/is-link-target/);
    await page.mouse.up();
    const newWire = wireBetween(page, second, third);
    await expect(newWire).toHaveCount(1);
    await expect(wires).toHaveCount(baselineWires + 1);

    // Selecting a wire offers to remove it; the other member's wire goes with it.
    await newWire.scrollIntoViewIfNeeded();
    // An elbow wire's bounding-box centre need not touch its stroke. Click the actual path.
    // Leave the bar first so its tooltip cannot cover the wire.
    await page.mouse.move(0, 0);
    const point = await newWire.evaluate((element) => {
      const path = element as SVGPathElement;
      const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
      return { x: point.x, y: point.y };
    });
    await page.mouse.click(point.x, point.y);
    await page.getByRole("button", { name: "Remove dependency", exact: true }).click();
    await expect(newWire).toHaveCount(0);
    await expect(wires).toHaveCount(baselineWires);

  } finally {
    for (const card of created) {
      expect((await api.patch(`/api/cards/${card.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
    }
  }
});

test("the timeline keeps scrolling past the plan without moving the bars, and lights the day under the pointer", async ({ testWorkspace, page, signIn, apiAs, uniqueName }) => {
  const backlogId = testWorkspace.lists.get("Backlog")!;
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const api = await apiAs("amelia");
  const monday = nextPlanningMonday();
  const card = await createScheduledCard(api, testWorkspace.boardId, backlogId, uniqueName("E2E timeline endless"), monday, plusDays(monday, 2));

  try {
    await openTimeline(page);
    await expect(bar(page, card)).toBeVisible();
    const scroller = page.locator("k-board-timeline-view .tl-scroller");
    const scroll = () => scroller.evaluate((element) => ({ left: element.scrollLeft, width: element.scrollWidth }));
    const barX = async () => (await bar(page, card).boundingBox())!.x;

    // Scrolling to the very start grows the scale earlier. The scroll moves by what was added, so
    // the view stays where the viewer left it: the bar ends up exactly as far right as scrolled.
    const before = await scroll();
    const xBefore = await barX();
    await scroller.evaluate((element) => { element.scrollLeft = 0; });
    await expect.poll(async () => (await scroll()).width).toBeGreaterThan(before.width);
    const grown = await scroll();
    expect(grown.left).toBeGreaterThan(0);
    expect(Math.abs(await barX() - (xBefore + before.left))).toBeLessThan(2);

    // And at the far end it grows later, so there is always more calendar to pan into.
    await scroller.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
    await expect.poll(async () => (await scroll()).width).toBeGreaterThan(grown.width);

    // The crosshair: the day column under the pointer, across the header and the lanes.
    // Bring the bar back to the middle of the chart, past the sticky name pane.
    await bar(page, card).evaluate((element) => {
      const chart = element.closest<HTMLElement>(".tl-scroller")!;
      chart.scrollLeft += element.getBoundingClientRect().left - chart.getBoundingClientRect().left - chart.clientWidth * 0.6;
    });
    await expect(bar(page, card)).toBeInViewport();
    const box = (await bar(page, card).boundingBox())!;
    const pointerX = box.x + box.width / 2;
    await page.mouse.move(pointerX, box.y + box.height / 2);
    const column = page.locator("k-board-timeline-view .tl-bands .tl-hover-day");
    await expect(column).toBeVisible();
    const columnBox = (await column.boundingBox())!;
    expect(columnBox.x).toBeLessThanOrEqual(pointerX);
    expect(columnBox.x + columnBox.width).toBeGreaterThan(pointerX);
    await expect(page.locator("k-board-timeline-view .tl-header-lane .tl-hover-day")).toHaveCount(1);
    // Leaving the chart clears it.
    await page.mouse.move(0, 0);
    await expect(column).toHaveCount(0);
  } finally {
    expect((await api.patch(`/api/cards/${card.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
  }
});

test("off-board constraints refresh live and observers can open bars", async ({ testWorkspace, page, signIn, pageAs, apiAs, uniqueName }) => {
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const api = await apiAs("amelia");
  const existing = testWorkspace.boardId;
  const { board, lists } = await (await api.get(`/api/boards/${existing}?includeCards=false`)).json() as { board: { workspaceId: string }; lists: { id: string }[] };
  const createdBoards: string[] = [];
  const monday = nextPlanningMonday();
  try {
    for (const name of ["Timeline upstream", "Timeline dependent"]) {
      const response = await api.post(`/api/workspaces/${board.workspaceId}/boards`, { data: { name: uniqueName(name) } });
      expect(response.ok(), await response.text()).toBe(true);
      createdBoards.push(((await response.json()) as { id: string }).id);
    }
    const [upstream, downstream] = createdBoards;
    const create = async (boardId: string, name: string, offset: number) => {
      const response = await api.post(`/api/boards/${boardId}/lists/${lists[0]!.id}/cards`, { data: { title: uniqueName(name), startDateLocalDate: isoDate(plusDays(monday, offset)), dueDateLocalDate: isoDate(plusDays(monday, offset + 1)) } });
      expect(response.ok(), await response.text()).toBe(true);
      return await response.json() as CreatedCard;
    };
    const blocker = await create(upstream!, "External blocker", 0);
    const dependent = await create(downstream!, "Dependent", 3);
    expect((await api.post(`/api/cards/${blocker.id}/relations`, { data: { targetCardId: dependent.id, direction: "blocks" } })).ok()).toBe(true);
    const viewer = await pageAs("marcus");
    await viewer.goto(`/b/${downstream}?view=timeline`);
    await expect(bar(viewer, dependent)).toBeVisible();
    await expect(bar(viewer, dependent)).not.toHaveClass(/has-conflict/);
    // Wait for the external graph read/room join before sending a change on that other board.
    // Critical path is a Display menu toggle in the board's toolbar.
    await viewer.getByRole("button", { name: "Display", exact: true }).click();
    await viewer.getByRole("menuitemcheckbox", { name: "Critical path", exact: true }).click();
    await viewer.keyboard.press("Escape");
    await expect(bar(viewer, dependent)).toHaveClass(/is-critical/);
    expect((await api.patch(`/api/cards/${blocker.id}`, { data: { dueDateLocalDate: isoDate(plusDays(monday, 4)) } })).ok()).toBe(true);
    await expect(bar(viewer, dependent)).toHaveClass(/has-conflict/);
    expect((await api.patch(`/api/cards/${blocker.id}`, { data: { dueDateLocalDate: isoDate(plusDays(monday, 1)) } })).ok()).toBe(true);
    await expect(bar(viewer, dependent)).not.toHaveClass(/has-conflict/);

    expect((await api.post(`/api/workspaces/${board.workspaceId}/guests/invitations`, { data: { boardId: downstream, email: users.maya.email, role: "observer" } })).ok()).toBe(true);
    const observer = await pageAs("maya");
    await observer.goto(`/b/${downstream}?view=timeline`);
    await expect(bar(observer, dependent)).toBeVisible();
    await expect(bar(observer, dependent).locator(".tl-handle")).toHaveCount(0);
    await bar(observer, dependent).click();
    await expect(observer.locator("k-card-detail")).toContainText(dependent.title);
    await observer.keyboard.press("Escape");
    await expect(observer.locator("k-card-detail")).toHaveCount(0);

  } finally {
    for (const id of createdBoards.reverse()) expect((await api.delete(`/api/boards/${id}`)).ok()).toBe(true);
  }
});

test("Team Cards offers the Timeline over every board, live for a second member", async ({ testWorkspace, page, signIn, pageAs, apiAs, uniqueName }) => {
  const backlogId = testWorkspace.lists.get("Backlog")!;
  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const api = await apiAs("amelia");
  const monday = nextPlanningMonday();
  const card = await createScheduledCard(api, testWorkspace.boardId, backlogId, uniqueName("E2E team timeline"), monday, plusDays(monday, 2));
  // Fixed boundaries keep the chart's date axis stable while the middle card moves. All three
  // share the search prefix, so filtering does not discard the anchors and refit the chart.
  const earlier = await createScheduledCard(api, testWorkspace.boardId, backlogId, `${card.title} earlier boundary`, plusDays(monday, -28), plusDays(monday, -24));
  const later = await createScheduledCard(api, testWorkspace.boardId, backlogId, `${card.title} later boundary`, plusDays(monday, 56), plusDays(monday, 60));
  const scheduled = [card, earlier, later];
  // Team Cards is the team's assigned work minus the viewer's own, so the card belongs to a third
  // teammate before either member's chart shows it.
  const priya = (await (await (await apiAs("priya")).get("/api/me")).json()) as { id?: string; user?: { id: string } };
  for (const assigned of scheduled) {
    expect((await api.put(`/api/cards/${assigned.id}/assignees`, { data: { userIds: [priya.user?.id ?? priya.id!] } })).ok()).toBe(true);
  }

  try {
    // A second member keeps the Team Cards Timeline open; the date change below reaches it live.
    const viewer = await pageAs("marcus");
    await viewer.goto("/team-cards");
    await viewer.getByRole("button", { name: "Timeline view", exact: true }).click();
    // Keep both charts scoped to the moving card and its two date boundaries.
    await viewer.getByRole("searchbox", { name: "Search cards", exact: true }).fill(card.title);
    await expect(bar(viewer, card)).toBeVisible();
    // Measure against the unchanged boundary, so initial auto-fit/scroll cannot masquerade as
    // a date change. The moving bar spans three inclusive days at the chart's current scale.
    const offsetDays = () => viewer.locator("k-board-timeline-view").evaluateAll((timelines, ids) => {
      // Search is debounced: the old chart can still be visible before its loading skeleton
      // replaces the rows. Read both bars in one render, and retry through that loading state.
      // Separate boundingBox calls can retain a detached bar or mix two different chart scales.
      const timeline = timelines[0];
      const moving = timeline?.querySelector(`.tl-row-card[data-card-id="${ids.card}"] .tl-bar`);
      const boundary = timeline?.querySelector(`.tl-row-card[data-card-id="${ids.earlier}"] .tl-bar`);
      if (!moving?.getClientRects().length || !boundary?.getClientRects().length) return Number.NaN;
      const movingBox = moving.getBoundingClientRect();
      const boundaryBox = boundary.getBoundingClientRect();
      return (movingBox.x - boundaryBox.x) / (movingBox.width / 3);
    }, { card: card.id, earlier: earlier.id });
    await expect.poll(offsetDays).toBeCloseTo(28, 1);

    await page.goto("/team-cards");
    await page.getByRole("button", { name: "Timeline view", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search cards", exact: true }).fill(card.title);
    // Rescheduling from the API moves the other member's bar without a reload.
    const moved = await api.patch(`/api/cards/${card.id}`, { data: { startDateLocalDate: isoDate(plusDays(monday, 2)), dueDateLocalDate: isoDate(plusDays(monday, 4)) } });
    expect(moved.ok(), await moved.text()).toBe(true);
    await expect.poll(offsetDays).toBeCloseTo(30, 1);

  } finally {
    for (const owned of scheduled) {
      expect((await api.patch(`/api/cards/${owned.id}/archive`, { data: { archived: true } })).ok()).toBe(true);
    }
  }
});
