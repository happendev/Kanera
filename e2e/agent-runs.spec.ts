import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { json } from "./support/helpers";

interface Run { id: string }

async function openAgentsTab(page: Page, title: string): Promise<Locator> {
  const detail = page.getByRole("dialog", { name: `Card detail: ${title}` });
  await expect(detail).toBeVisible();
  const activityTab = detail.locator(".col-tabs").getByRole("button", { name: "Activity" });
  if (await activityTab.isVisible()) await activityTab.click();
  await detail.getByRole("button", { name: "Agents", exact: true }).click();
  return detail;
}

test("an agent's steps, notes and question update live on the open card, then settle into an outcome", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const title = uniqueName("Agent run card");
  const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } }));
  const earlier = await json<Run>(await api.post(`/api/cards/${card.id}/agent-runs`, { data: { title: "Reproduce the slowdown" } }));
  await json(await api.patch(`/api/agent-runs/${earlier.id}`, { data: { status: "failed", summary: "Could not reproduce it" } }));
  const run = await json<Run>(await api.post(`/api/cards/${card.id}/agent-runs`, {
    data: { title: "Fix the slowdown", now: "Reading the profile", steps: [{ title: "Find the cause", status: "running" }, { title: "Pass the checks", status: "pending" }] },
  }));
  const patch = (data: Record<string, unknown>) => api.patch(`/api/agent-runs/${run.id}`, { data }).then((response) => json(response));

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}/c/${card.id}`);
  const detail = await openAgentsTab(page, title);
  const runCard = detail.locator(".run-card").first();
  await expect(runCard).toContainText("Fix the slowdown");
  await expect(runCard).toContainText("Reading the profile");
  await expect(runCard.getByRole("img", { name: "0 of 2" })).toBeVisible();

  // Everything below arrives over the socket: the page is never reloaded.
  await patch({ now: "Timing empty frames" });
  await expect(runCard.locator(".run-now")).toHaveText("Timing empty frames");
  await patch({
    summary: "The parser runs twice",
    steps: [{ title: "Find the cause", status: "done" }, { title: "Pass the checks", status: "running" }, { title: "Time failed scans", status: "running", agent: "Profiler" }],
  });
  await expect(runCard).toContainText("Latest update");
  await expect(runCard.locator(".run-subagent")).toContainText("Profiler Time failed scans");
  await expect(runCard.getByRole("button", { name: "Steps 1 of 2" })).toHaveAttribute("aria-pressed", "true");
  await patch({ steps: [{ title: "Find the cause", status: "done" }, { title: "Pass the checks", status: "failed", detail: "13 of 15 passed" }] });
  await patch({ now: "Trying again", steps: [{ title: "Find the cause", status: "done" }, { title: "Pass the checks", status: "running" }] });
  await expect(runCard).toContainText("Attempt 2");
  // The note is filed under the step it finished, not the one that started with it.
  await runCard.getByRole("button", { name: /Find the cause/ }).click();
  await expect(runCard.locator(".run-step").first().locator(".run-note")).toContainText("The parser runs twice");
  await runCard.getByRole("button", { name: "Full log 1" }).click();
  await expect(runCard.locator(".run-log .run-note")).toHaveCount(1);

  await patch({ status: "blocked", summary: "Should I keep the old parser?" });
  await expect(runCard.locator(".run-status")).toHaveText("Needs you");
  await runCard.getByRole("button", { name: "Reply" }).click();
  await expect(detail.locator("k-description-editor .tiptap[contenteditable='true'] blockquote")).toContainText("Should I keep the old parser?");
  await detail.getByRole("button", { name: "Cancel", exact: true }).click();

  await patch({ status: "succeeded", summary: "Scans are twice as fast" });
  await expect(runCard.locator(".run-status")).toHaveText("Finished");
  await expect(runCard.locator(".run-summary")).toContainText("Scans are twice as fast");
  await expect(runCard).toContainText("Passed on attempt 2");

  await runCard.getByRole("button", { name: "Timeline" }).click();
  const timeline = page.getByRole("dialog", { name: "Fix the slowdown" });
  await expect(timeline.locator("li").nth(1).locator(".timeline-bar")).toHaveCount(2);
  // Escape closes the timeline only; the card stays open behind it.
  await page.keyboard.press("Escape");
  await expect(timeline).toHaveCount(0);
  await expect(detail).toBeVisible();

  const earlierRow = detail.getByRole("button", { name: /Reproduce the slowdown/ });
  await expect(earlierRow).toContainText("Failed");
  await earlierRow.click();
  await expect(detail.locator(".earlier-run-body")).toContainText("Could not reproduce it");
});

test("a run without steps stays short, and folds to one row among the card's other activity", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const title = uniqueName("Chatty agent card");
  const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } }));
  const run = await json<Run>(await api.post(`/api/cards/${card.id}/agent-runs`, { data: { title: "Long check" } }));
  // More notes than one feed page holds, so the full log must come from the run itself.
  for (let i = 1; i <= 60; i++) await json(await api.patch(`/api/agent-runs/${run.id}`, { data: { summary: `Check ${i} running` } }));

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}/c/${card.id}`);
  const detail = await openAgentsTab(page, title);
  const runCard = detail.locator(".run-card").first();
  await expect(runCard.locator(".run-box")).toContainText("Check 60 running");
  await expect(runCard.locator(".run-note")).toHaveCount(3);
  await runCard.getByRole("button", { name: "56 earlier updates" }).click();
  await expect(runCard.locator(".run-note")).toHaveCount(20);
  await expect(runCard.getByRole("button", { name: "40 earlier updates" })).toBeVisible();

  await detail.getByRole("button", { name: "All", exact: true }).click();
  const feed = detail.locator(".feed");
  await expect(feed.locator(".activity-item").filter({ hasText: /Check \d+ running/ })).toHaveCount(1);
  await feed.locator(".run-toggle").click();
  await expect(feed.locator(".activity-item").filter({ hasText: "Check 59 running" })).toBeVisible();
});
