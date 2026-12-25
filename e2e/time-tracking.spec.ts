import { createCardApi } from "./support/helpers";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { expectBoardLoaded } from "./support/ui";

// Time in progress as time tracking: a card's total across every stint, counting working hours only
// (09:00-17:00, Monday to Friday, in the workspace's zone), stays on it after it leaves progress or is
// completed, reads above the description in card detail, shows in Work done, and sums or averages in
// the table. The workspace works in UTC and the running stint is exactly two weeks old: any 14 x 24
// hours holds exactly 80 working hours, so the numbers do not depend on when the suite runs. Hours and days of history cannot be produced by waiting, so they arrive
// the way a long-running board's history does: a Kanera export carrying each card's clock, imported
// into a workspace this test owns (flagging lists is a shared, workspace-wide change).

const HOUR_S = 60 * 60;
const DAY_S = 24 * HOUR_S;

type Workspace = { workspaceId: string; lists: Map<string, string> };

async function createWorkspace(api: APIRequestContext, name: string): Promise<Workspace> {
  const created = await api.post("/api/workspaces", {
    data: {
      name,
      lists: [{ name: "Todo", icon: "circle" }, { name: "Doing", icon: "progress", inProgress: true }, { name: "Done", icon: "circle-check" }],
      timeZone: "UTC",
      customFields: [],
      labels: [],
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const workspaceId = ((await created.json()) as { id: string }).id;
  const source = await api.post(`/api/workspaces/${workspaceId}/boards`, { data: { name: `${name} source` } });
  expect(source.ok(), await source.text()).toBe(true);
  const sourceId = ((await source.json()) as { id: string }).id;
  const detail = await api.get(`/api/boards/${sourceId}?includeCards=false`);
  const { lists } = (await detail.json()) as { lists: { id: string; name: string }[] };
  return { workspaceId, lists: new Map(lists.map((list) => [list.name, list.id])) };
}

type ImportedCard = { title: string; list: "Todo" | "Doing"; runningForSeconds: number | null; bankedSeconds: number };

/** Imports a board whose cards carry the given clocks; returns the new board's id. */
async function importTrackedBoard(api: APIRequestContext, ws: Workspace, boardName: string, cards: ImportedCard[], now = Date.now()): Promise<string> {
  const scratch = await api.post(`/api/workspaces/${ws.workspaceId}/boards`, { data: { name: `${boardName} export` } });
  expect(scratch.ok(), await scratch.text()).toBe(true);
  const scratchId = ((await scratch.json()) as { id: string }).id;
  for (const card of cards) {
    const created = await api.post(`/api/boards/${scratchId}/lists/${ws.lists.get("Todo")}/cards`, { data: { title: card.title } });
    expect(created.ok(), await created.text()).toBe(true);
  }
  const exported = await api.get(`/api/boards/${scratchId}/export`);
  expect(exported.ok(), await exported.text()).toBe(true);
  const archive = (await exported.json()) as { cards: Record<string, unknown>[] };
  const byTitle = new Map(cards.map((card) => [card.title, card]));
  archive.cards = archive.cards.map((row) => {
    const card = byTitle.get(row.title as string)!;
    const since = card.runningForSeconds === null ? null : new Date(now - card.runningForSeconds * 1000).toISOString();
    return { ...row, listId: ws.lists.get(card.list), listEnteredAt: since ?? row.listEnteredAt, inProgressSince: since, inProgressSeconds: card.bankedSeconds };
  });

  const analyzed = await api.post(`/api/workspaces/${ws.workspaceId}/imports/kanera-board/analyze`, {
    multipart: { file: { name: "board.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(archive)) } },
  });
  expect(analyzed.ok(), await analyzed.text()).toBe(true);
  const { importId, manifest } = (await analyzed.json()) as { importId: string; manifest: { lists: { id: string }[] } };
  const committed = await api.post(`/api/imports/kanera-board/${importId}/commit`, {
    data: {
      board: { name: boardName, icon: "layout-kanban" },
      lists: Object.fromEntries(manifest.lists.map((list) => [list.id, { action: "map", targetListId: list.id }])),
      labels: {},
      customFields: {},
      members: {},
      options: { includeArchived: false, importComments: false, importCustomFields: false, attachmentCopyMode: "skip" },
    },
  });
  expect(committed.ok(), await committed.text()).toBe(true);
  return ((await committed.json()) as { createdBoardId: string }).createdBoardId;
}

async function cardIdByTitle(api: APIRequestContext, boardId: string, title: string): Promise<string> {
  const response = await api.post(`/api/boards/${boardId}/open`);
  expect(response.ok(), await response.text()).toBe(true);
  const { cards } = (await response.json()) as { cards: { id: string; title: string }[] };
  return cards.find((card) => card.title === title)!.id;
}

function tile(page: Page, title: string): Locator {
  return page.locator("k-card").filter({ hasText: title });
}

test("time in progress accumulates across stints and shows on tiles, card detail and Work done", async ({ page, signIn, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const ws = await createWorkspace(api, uniqueName("E2E Track WS"));
  const boardName = uniqueName("E2E Track Board");
  // Two weeks into its current stint (80 working hours), on top of 16 hours from earlier stints:
  // 96 hours tracked.
  const running = uniqueName("E2E running 96 hours");
  // Three hours from earlier stints, not in progress now.
  const stopped = uniqueName("E2E stopped three hours");
  // Freeze only the browser's Date, not timers or the server. This makes the displayed working
  // time and exact table aggregates independent of how long navigation and assertions take.
  const now = Date.now();
  await page.clock.setFixedTime(new Date(now));
  const boardId = await importTrackedBoard(api, ws, boardName, [
    { title: running, list: "Doing", runningForSeconds: 14 * DAY_S, bankedSeconds: 16 * HOUR_S },
    { title: stopped, list: "Todo", runningForSeconds: null, bankedSeconds: 3 * HOUR_S },
  ], now);
  const runningId = await cardIdByTitle(api, boardId, running);

  await signIn(page, "amelia");
  await page.goto(`/b/${boardId}`);
  await expectBoardLoaded(page, boardName);

  // Tiles show the tracked total in hours (computed live on the client with the same working-hours
  // rule as the server): running in the accent, stopped muted but still there.
  const runningChip = tile(page, running).locator(".card-time-in-progress");
  const stoppedChip = tile(page, stopped).locator(".card-time-in-progress");
  await expect(runningChip).toHaveText(/^\s*96h\s*$/);
  await expect(stoppedChip).toHaveText(/^\s*3h\s*$/);

  // Card detail shows the tracked total for the card.
  await tile(page, running).click();
  const detail = page.getByRole("dialog", { name: `Card detail: ${running}` });
  const timer = detail.locator(".col-main .detail-time-in-progress");
  await expect(timer).toHaveAccessibleName(/^In progress since /);
  await expect(timer.locator("strong")).toHaveText(/^96h( \d+m)?$/);
  await page.screenshot({ path: test.info().outputPath("card-detail-time.png") });
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();

  // Leaving progress banks the stint's working time: the tile keeps its 96 hours, stopped, live.
  const moved = await api.post(`/api/cards/${runningId}/move`, { data: { listId: ws.lists.get("Done"), afterCardId: null } });
  expect(moved.ok(), await moved.text()).toBe(true);
  expect(((await moved.json()) as { inProgressSeconds: number }).inProgressSeconds).toBeGreaterThanOrEqual(96 * HOUR_S);
  await expect(runningChip).toHaveClass(/\bis-done\b/);
  await expect(runningChip).toHaveText(/^\s*96h\s*$/);
  await page.screenshot({ path: test.info().outputPath("board-stopped-time.png") });

  // Completing keeps the total, and Work done shows it beside what happened.
  const completed = await api.patch(`/api/cards/${runningId}/completion`, { data: { completed: true } });
  expect(completed.ok(), await completed.text()).toBe(true);
  await page.getByRole("button", { name: "Work done", exact: true }).click();
  const workDoneRow = page.locator(".wd-row").filter({ hasText: running });
  await expect(workDoneRow.first()).toBeVisible();
  const workDoneChip = workDoneRow.first().locator(".wd-chip--time");
  await expect(workDoneChip).toHaveText(/^\s*96h\s*$/);
  await expect(workDoneChip).not.toHaveClass(/\bis-running\b/);
  await page.screenshot({ path: test.info().outputPath("work-done-time.png") });
});

test("running clocks count working hours, pause at closing time and show Monday as the next opening", async ({ page, signIn, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const ws = await createWorkspace(api, uniqueName("E2E Hours WS"));
  const boardName = uniqueName("E2E Hours Board");
  const running = uniqueName("E2E working hours clock");
  const stopped = uniqueName("E2E stopped clock");
  const brief = uniqueName("E2E stopped under a minute");
  // Historical import provides a known Friday stint and a banked total without changing the
  // server's clock. Only read these cards: writes would bank time using the real server date.
  const friday = Date.parse("2026-10-30T16:30:00Z");
  await page.clock.setFixedTime(new Date(friday));
  const boardId = await importTrackedBoard(api, ws, boardName, [
    { title: running, list: "Doing", runningForSeconds: 30 * 60, bankedSeconds: 2 * HOUR_S },
    { title: stopped, list: "Todo", runningForSeconds: null, bankedSeconds: 3 * HOUR_S },
    { title: brief, list: "Todo", runningForSeconds: null, bankedSeconds: 30 },
  ], friday);
  const runningId = await cardIdByTitle(api, boardId, running);
  await signIn(page, "amelia");

  const cases = [
    { name: "friday-working", at: "2026-10-30T16:30:00Z", compact: "2h", total: "2h 30m", paused: false, resume: "" },
    { name: "friday-closed", at: "2026-10-30T17:00:00Z", compact: "3h", total: "3h", paused: true, resume: "Mon 2 Nov, 9:00" },
  ];
  for (const sample of cases) {
    await test.step(sample.name, async () => {
      await page.clock.setFixedTime(new Date(sample.at));
      // A fresh route reads the controlled Date into the app's clock without accelerating socket,
      // auth or retry timers. No backend responses or time-calculation code are mocked.
      await page.goto(`/b/${boardId}`);
      await expectBoardLoaded(page, boardName);
      const chip = tile(page, running).locator(".card-time-in-progress");
      await expect(chip).toHaveText(sample.compact);
      await expect(chip).not.toHaveClass(/\bis-done\b/);
      if (sample.paused) {
        await expect(chip).toHaveClass(/\bis-paused\b/);
        await expect(chip).toHaveAccessibleName(/paused outside working hours \(weekdays 09:00-17:00 UTC\), resumes /);
        await expect(chip).toHaveAccessibleName(new RegExp(`${sample.resume}$`));
      } else {
        await expect(chip).not.toHaveClass(/\bis-paused\b/);
        await expect(chip).not.toHaveAccessibleName(/paused outside working hours/);
      }
      // An exact imported short stint covers the suppression threshold without depending on
      // setup/navigation completing within a minute.
      await expect(tile(page, brief).locator(".card-time-in-progress")).toHaveCount(0);
      const stoppedChip = tile(page, stopped).locator(".card-time-in-progress");
      await expect(stoppedChip).toHaveText("3h");
      await expect(stoppedChip).toHaveClass(/\bis-done\b/);
      await expect(stoppedChip).not.toHaveClass(/\bis-paused\b/);

      await tile(page, running).click();
      const detail = page.getByRole("dialog", { name: `Card detail: ${running}` });
      const timer = detail.locator(".col-main .detail-time-in-progress");
      await expect(timer.locator(".detail-time-caption")).toHaveText(sample.paused ? `Paused until ${sample.resume}` : "In progress");
      await expect(timer.locator("strong")).toHaveText(sample.total);
      await page.screenshot({ animations: "disabled", path: test.info().outputPath(`${sample.name}.png`) });
      await page.keyboard.press("Escape");
      await expect(detail).toBeHidden();

      await page.getByRole("button", { name: "Table view" }).click();
      const tableChip = page.locator(`k-board-table-view .tv-row[data-card-id="${runningId}"] [data-col="inProgress"] .tv-time-in-progress`);
      await expect(tableChip).toHaveText(sample.compact);
      if (sample.paused) await expect(tableChip).toHaveClass(/\bis-paused\b/);
      else await expect(tableChip).not.toHaveClass(/\bis-paused\b/);
      // Return to the board view so the next sample starts from it.
      await page.getByRole("button", { name: "Board view" }).click();
    });
  }
});

// Work in progress too long: the workspace's time-in-progress alert, and the board's "In progress"
// quick filter. The test owns its workspace because the alert is a shared, workspace-wide setting. Aged work cannot be produced by waiting, so it arrives the way a
// long-running board's history does: a Kanera export carrying a card that has been in progress for
// two weeks, imported into this workspace (which also proves imports keep that clock). The workspace
// works in UTC, where any two weeks hold exactly 80 working hours whenever the suite runs.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Imports a board whose one card has been in "Doing" for two weeks; returns the new board's id. */
async function importAgedBoard(api: APIRequestContext, ws: Workspace, boardName: string, cardTitle: string): Promise<string> {
  const scratch = await api.post(`/api/workspaces/${ws.workspaceId}/boards`, { data: { name: `${boardName} export` } });
  expect(scratch.ok(), await scratch.text()).toBe(true);
  const scratchId = ((await scratch.json()) as { id: string }).id;
  const card = await api.post(`/api/boards/${scratchId}/lists/${ws.lists.get("Todo")}/cards`, { data: { title: cardTitle } });
  expect(card.ok(), await card.text()).toBe(true);
  const exported = await api.get(`/api/boards/${scratchId}/export`);
  expect(exported.ok(), await exported.text()).toBe(true);
  const archive = (await exported.json()) as { cards: Record<string, unknown>[] };
  const twoWeeksAgo = new Date(Date.now() - 14 * DAY_MS).toISOString();
  // As exported from a board where this card entered "Doing" two weeks ago.
  archive.cards = archive.cards.map((row) => ({ ...row, listId: ws.lists.get("Doing"), listEnteredAt: twoWeeksAgo, inProgressSince: twoWeeksAgo }));

  const analyzed = await api.post(`/api/workspaces/${ws.workspaceId}/imports/kanera-board/analyze`, {
    multipart: { file: { name: "board.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(archive)) } },
  });
  expect(analyzed.ok(), await analyzed.text()).toBe(true);
  const { importId, manifest } = (await analyzed.json()) as { importId: string; manifest: { lists: { id: string }[] } };
  const committed = await api.post(`/api/imports/kanera-board/${importId}/commit`, {
    data: {
      board: { name: boardName, icon: "layout-kanban" },
      lists: Object.fromEntries(manifest.lists.map((list) => [list.id, { action: "map", targetListId: list.id }])),
      labels: {},
      customFields: {},
      members: {},
      options: { includeArchived: false, importComments: false, importCustomFields: false, attachmentCopyMode: "skip" },
    },
  });
  expect(committed.ok(), await committed.text()).toBe(true);
  return ((await committed.json()) as { createdBoardId: string }).createdBoardId;
}

async function createCard(api: APIRequestContext, boardId: string, listId: string, title: string): Promise<string> {
  return (await createCardApi(api, boardId, listId, title)).id;
}

test("a board flags work in progress too long and filters to work in progress", async ({ page, signIn, pageAs, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const ws = await createWorkspace(api, uniqueName("E2E Limits Workspace"));
  const boardName = uniqueName("E2E Limits Board");
  const aged = uniqueName("E2E in progress two weeks");
  const boardId = await importAgedBoard(api, ws, boardName, aged);
  const fresh = uniqueName("E2E just started");
  const waiting = uniqueName("E2E not started");
  const freshId = await createCard(api, boardId, ws.lists.get("Todo")!, fresh);
  await createCard(api, boardId, ws.lists.get("Todo")!, waiting);

  await signIn(page, "amelia");
  await page.goto(`/b/${boardId}`);
  await expectBoardLoaded(page, boardName);

  // The imported clock survived, and two weeks is past the default 7-day alert. Two weeks tracks as
  // ten 8-hour working days.
  const agedChip = tile(page, aged).locator(".card-time-in-progress");
  await expect(agedChip).toHaveText(/^\s*80h\s*$/);
  await expect(agedChip).toHaveClass(/\bis-alert\b/);
  await expect(agedChip).toHaveAttribute("aria-label", /past the 7-day alert/);

  // A card that has just started is not past the alert: it reads the current stint.
  const moved = await api.post(`/api/cards/${freshId}/move`, { data: { listId: ws.lists.get("Doing"), afterCardId: null } });
  expect(moved.ok(), await moved.text()).toBe(true);
  await expect(tile(page, fresh).locator(".card-time-in-progress")).toBeVisible();
  await expect(tile(page, fresh).locator(".card-time-in-progress")).not.toHaveClass(/\bis-alert\b/);
  await page.screenshot({ path: test.info().outputPath("board-alert.png") });

  // Board overview counts the running clocks and, of those, the ones past the alert; "Too long"
  // drills the board down to exactly the amber card.
  // Board overview lives in the board's ··· menu.
  await page.getByRole("button", { name: "Board menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Board overview", exact: true }).click();
  const overview = page.getByRole("region", { name: "Board overview", exact: true });
  const tooLongTile = overview.getByRole("button", { name: "Too long 1", exact: true });
  await expect(overview.getByRole("button", { name: "In progress 2", exact: true })).toBeVisible();
  await expect(tooLongTile).toBeVisible();
  await tooLongTile.click();
  await expect(tile(page, aged)).toHaveCount(1);
  await expect(tile(page, fresh)).toHaveCount(0);
  await expect(tile(page, waiting)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("overview-too-long.png") });
  await tooLongTile.click();
  await page.keyboard.press("Escape");
  await expect(tile(page, fresh)).toHaveCount(1);

  // The "In progress" quick filter keeps only open work in In progress lists.
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.locator(".fb-row").filter({ hasText: "In progress" }).click();
  await page.keyboard.press("Escape");
  await expect(tile(page, waiting)).toHaveCount(0);
  await expect(tile(page, aged)).toHaveCount(1);
  await expect(tile(page, fresh)).toHaveCount(1);
  // With active filter chips showing, the bar's "Clear all" replaces the trigger's attached x.
  await page.locator("k-filter-bar").getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(tile(page, waiting)).toHaveCount(1);

  // Turning the alert off in General settings clears the flag live.
  const settings = await pageAs("amelia");
  await settings.goto(`/w/${ws.workspaceId}/settings/general`);
  const alert = settings.getByRole("spinbutton", { name: "Time in progress alert in days" });
  await expect(alert).toHaveValue("7");
  await alert.fill("0");
  await alert.press("Tab");
  await expect(agedChip).not.toHaveClass(/\bis-alert\b/);
  // Turning the alert off removes its accessible warning too. An after-hours pause explanation
  // may follow the tracked total; it is independent of the alert setting.
  await expect(agedChip).toHaveAccessibleName(/^In progress since .* \(2 weeks\) · 80 hours tracked/);
  await expect(agedChip).not.toHaveAccessibleName(/past the \d+-day alert/);
  await settings.screenshot({ path: test.info().outputPath("settings-alert.png") });
});
