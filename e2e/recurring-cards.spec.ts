import { randomUUID } from "node:crypto";
import ports from "./ports.json";
import { expect, test } from "./support/fixtures";
import { createCardApi, execE2eSql, json } from "./support/helpers";
import { cardTile, completeCard, expectBoardLoaded, openBoard, openCard } from "./support/ui";

type CardRow = { id: string; key: string; title: string; dueDateLocalDate: string | null; recurrence: { nextDate: string | null } | null };

const DAY_MS = 86_400_000;
const dateFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);

// Browser completion -> app API -> worker sweep -> outbox -> another person's browser. Catches a
// series that stays on the finished card, a copy that keeps its ticks or its old due date, and a
// next card that only appears after a reload.
test("completing a repeating card creates the next one live for everyone", async ({ page, testWorkspace, signIn, pageAs, apiAs, uniqueName }) => {
  test.setTimeout(90_000);
  const api = await apiAs("amelia");
  const title = uniqueName("Repeat when completed");
  const due = dateFromNow(2);
  const card = await createCardApi(api, testWorkspace.boardId, testWorkspace.lists.get("Backlog")!, title, { dueDateLocalDate: due });
  const checklist = await json<{ id: string }>(await api.post(`/api/cards/${card.id}/checklists`, { data: { title: "Steps" } }));
  const item = await json<{ id: string }>(await api.post(`/api/cards/${card.id}/checklists/${checklist.id}/items`, { data: { text: "Collect the numbers" } }));
  await json(await api.patch(`/api/cards/${card.id}/checklists/${checklist.id}/items/${item.id}`, { data: { completed: true } }));

  await signIn(page, "amelia");
  await openBoard(page, testWorkspace.boardName);
  const teammate = await pageAs("marcus", { destination: `/b/${testWorkspace.boardId}` });
  await expectBoardLoaded(teammate, testWorkspace.boardName);
  await expect(cardTile(teammate, title)).toHaveCount(1);
  await expect(cardTile(teammate, title).locator(".card-repeat")).toHaveCount(0);

  const detail = await openCard(page, title);
  await detail.getByRole("button", { name: "Add repeat" }).click();
  const editor = page.getByRole("dialog", { name: "Repeat", exact: true });
  await editor.getByText("When completed", { exact: true }).click();
  await expect(editor.getByRole("group", { name: "Weekdays" })).toHaveCount(0);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  await expect(detail.locator(".recurrence-wrap")).toContainText("When completed, due 1 week later");
  await expect(cardTile(teammate, title).locator(".card-repeat")).toBeVisible();

  await completeCard(detail);
  // The first copy waits ten seconds so an accidental completion can be undone.
  await expect(cardTile(teammate, title)).toHaveCount(2, { timeout: 40_000 });
  await expect(cardTile(teammate, title).locator(".card-repeat")).toHaveCount(1);
  await expect(detail.locator(".recurrence-wrap")).toContainText("Add repeat");

  const board = await json<{ cards: CardRow[] }>(await api.post(`/api/boards/${testWorkspace.boardId}/open?includeCompleted=true`));
  const next = board.cards.find((row) => row.title === title && row.id !== card.id)!;
  // A week from completing it, not from the day it was due.
  expect(next.dueDateLocalDate).toBe(dateFromNow(7));
  expect(next.recurrence).not.toBeNull();
  const copied = await json<{ checklists: { items: { text: string; completedAt: string | null }[] }[] }>(await api.get(`/api/cards/${next.id}/detail`));
  expect(copied.checklists.flatMap((list) => list.items)).toEqual([expect.objectContaining({ text: "Collect the numbers", completedAt: null })]);
  await teammate.screenshot({ path: test.info().outputPath("repeated-card-live.png"), animations: "disabled" });
});

// MCP -> public API -> outbox -> browser, then the worker's own schedule. The previous card stays
// open: a schedule does not wait for it.
test("a weekly rule set by an agent creates the next card on its date", async ({ page, testWorkspace, signIn, apiAs, playwright, uniqueName }) => {
  test.setTimeout(90_000);
  const api = await apiAs("amelia");
  const title = uniqueName("Repeat every week");
  const card = await createCardApi(api, testWorkspace.boardId, testWorkspace.lists.get("Backlog")!, title, { dueDateLocalDate: dateFromNow(-8) });
  const key = await json<{ id: string; secret: string }>(await api.post(`/api/workspaces/${testWorkspace.id}/api-keys`, { data: { name: uniqueName("Repeat key").slice(0, 25), scope: "write" } }));
  const agent = await playwright.request.newContext({ extraHTTPHeaders: { authorization: `Bearer ${key.secret}`, "MCP-Protocol-Version": "2026-07-28" } });
  const tool = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const body = await json<{ result: { isError?: boolean; structuredContent: T } }>(await agent.post(`http://localhost:${ports.mcp}/mcp`, {
      headers: { "Mcp-Method": "tools/call", "Mcp-Name": name },
      data: { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } },
    }));
    expect(body.result.isError, JSON.stringify(body.result)).not.toBe(true);
    return body.result.structuredContent;
  };
  try {
    await signIn(page, "amelia");
    await openBoard(page, testWorkspace.boardName);
    await expect(cardTile(page, title)).toHaveCount(1);
    await tool("cards.set_recurrence", { cardId: card.id, repeat: "weekly" });
    await expect(cardTile(page, title).locator(".card-repeat")).toBeVisible();
    const read = await tool<{ card: CardRow }>("cards.get", { cardId: card.id });
    expect(read.card.recurrence?.nextDate).toBe(dateFromNow(6));

    // The API never schedules a date that has passed, so move the due run back a week.
    execE2eSql(`update card_recurrence set last_date = '${dateFromNow(-8)}', next_date = '${dateFromNow(-1)}', next_run_at = '${dateFromNow(-1)}T07:00:00Z' where current_card_id = '${card.id}'`);
    await expect(cardTile(page, title)).toHaveCount(2, { timeout: 30_000 });
    await expect(cardTile(page, title).locator(".card-repeat")).toHaveCount(1);
    const board = await json<{ cards: CardRow[] }>(await api.post(`/api/boards/${testWorkspace.boardId}/open`));
    const next = board.cards.find((row) => row.title === title && row.id !== card.id)!;
    expect(next).toMatchObject({ dueDateLocalDate: dateFromNow(-1), recurrence: { nextDate: dateFromNow(6) } });

    await tool("cards.clear_recurrence", { cardId: next.id });
    await expect(cardTile(page, title).locator(".card-repeat")).toHaveCount(0);
  } finally {
    await api.delete(`/api/workspaces/${testWorkspace.id}/api-keys/${key.id}`);
    await agent.dispose();
  }
});
