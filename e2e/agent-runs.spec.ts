import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { execE2eSql, json } from "./support/helpers";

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
  const runCard = detail.locator("k-card-activity .run-card").first();
  const section = detail.locator(".agent-runs");
  await expect(runCard).toContainText("Fix the slowdown");
  await expect(runCard).toContainText("Reading the profile");
  await expect(runCard.getByRole("img", { name: "0 of 2" })).toBeVisible();

  // Everything below arrives over the socket: the page is never reloaded.
  await patch({ now: "Timing empty frames" });
  await expect(runCard.locator(".run-now")).toHaveText("Timing empty frames");
  await expect(section.locator(".run-step")).toHaveCount(1);
  await expect(section.locator(".run-step")).toContainText("Find the cause");
  await patch({
    summary: "The parser runs twice",
    steps: [{ title: "Find the cause", status: "done" }, { title: "Pass the checks", status: "running" }, { title: "Time failed scans", status: "running", agent: "Profiler" }],
  });
  await expect(runCard).toContainText("Latest update");
  // The section above the description is the same card, so it follows along with only the current step.
  await expect(section.locator(".run-box")).toContainText("The parser runs twice");
  await expect(section.locator(".run-step")).toHaveCount(1);
  await expect(section.locator(".run-step")).toContainText("Pass the checks");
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
  await expect(runCard.locator(".run-box")).toContainText("Should I keep the old parser?");

  await patch({ status: "succeeded", summary: "Scans are twice as fast" });
  await expect(runCard.locator(".run-status")).toHaveText("Finished");
  // The outcome stays on the card, without the older failed run, the steps or the notes.
  await expect(section.locator(".run-card")).toHaveCount(1);
  await expect(section.locator(".run-status")).toHaveText("Finished");
  await expect(section.locator(".run-summary")).toContainText("Scans are twice as fast");
  await expect(section.locator(".run-step, .run-note, .run-box")).toHaveCount(0);
  await expect(runCard.locator(".run-summary")).toContainText("Scans are twice as fast");
  await expect(runCard).toContainText("Passed on attempt 2");

  await runCard.getByRole("button", { name: "Timeline" }).click();
  const timeline = page.getByRole("dialog", { name: "Fix the slowdown" });
  await expect(timeline.locator("li").nth(1).locator(".timeline-bar")).toHaveCount(2);
  // Escape closes the timeline only; the card stays open behind it.
  await page.keyboard.press("Escape");
  await expect(timeline).toHaveCount(0);
  await expect(detail).toBeVisible();

  // Completing the card and coming back later still shows what was done.
  await detail.getByRole("button", { name: /complete/i }).first().click();
  await page.reload();
  await expect(section.locator(".run-summary")).toContainText("Scans are twice as fast");
  await openAgentsTab(page, title);

  const earlierRow = detail.getByRole("button", { name: /Reproduce the slowdown/ });
  await expect(earlierRow).toContainText("Failed");
  await earlierRow.click();
  await expect(detail.locator(".earlier-run-body")).toContainText("Could not reproduce it");
  await earlierRow.click();
  await expect(detail.locator(".earlier-run-body")).toHaveCount(0);

  // From All, a finished run opens at its own place in the Agents tab.
  await detail.getByRole("button", { name: "All", exact: true }).click();
  await detail.locator(".feed .activity-item").filter({ hasText: "failed: Reproduce the slowdown" }).getByRole("button", { name: "View more" }).click();
  await expect(detail.locator(".earlier-run-body")).toContainText("Could not reproduce it");
  await expect(earlierRow).toBeInViewport();
});

test("a run without steps stays short, and reads as one row among the card's other activity", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const title = uniqueName("Chatty agent card");
  const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } }));
  const run = await json<Run>(await api.post(`/api/cards/${card.id}/agent-runs`, { data: { title: "Long check" } }));
  // More notes than one feed page holds, so the full log must come from the run itself.
  for (let i = 1; i <= 60; i++) await json(await api.patch(`/api/agent-runs/${run.id}`, { data: { summary: `Check ${i} running` } }));

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}/c/${card.id}`);
  const detail = page.getByRole("dialog", { name: `Card detail: ${title}` });
  const section = detail.locator(".agent-runs");
  await expect(section.locator(".run-box")).toContainText("Check 60 running");
  await expect(section.locator(".run-note")).toHaveCount(1);
  await expect(section.locator(".run-note")).toContainText("Check 59 running");

  // All names the task and folds every note, instead of repeating the newest one.
  const feed = detail.locator(".feed");
  const row = feed.locator(".activity-item").filter({ hasText: "is working on: Long check" });
  await expect(row).toHaveCount(1);
  await expect(feed.getByText(/Check \d+ running/)).toHaveCount(0);
  await json(await api.patch(`/api/agent-runs/${run.id}`, { data: { summary: "Check 61 running" } }));
  await expect(section.locator(".run-box")).toContainText("Check 61 running");
  await expect(section.locator(".run-note")).toContainText("Check 60 running");
  await expect(row).toHaveCount(1);

  const agentsTab = detail.getByRole("button", { name: "Agents", exact: true });
  await expect(agentsTab.locator('[data-tone="busy"]')).toBeVisible();
  await row.getByRole("button", { name: "View more" }).click();
  await expect(agentsTab).toHaveAttribute("aria-pressed", "true");
  await detail.getByRole("button", { name: "All", exact: true }).click();
  await section.getByRole("button", { name: "View more" }).click();
  await expect(agentsTab).toHaveAttribute("aria-pressed", "true");
  const runCard = detail.locator("k-card-activity .run-card").first();
  await expect(runCard.locator(".run-note")).toHaveCount(3);
  await runCard.getByRole("button", { name: "57 earlier updates" }).click();
  await expect(runCard.locator(".run-note")).toHaveCount(20);
  await expect(runCard.getByRole("button", { name: "41 earlier updates" })).toBeVisible();

  // A run waiting on a person shows its question in All, and is no longer working.
  await json(await api.patch(`/api/agent-runs/${run.id}`, { data: { status: "blocked", summary: "Which machine should I use?" } }));
  await detail.getByRole("button", { name: "All", exact: true }).click();
  await expect(feed.locator(".activity-item").filter({ hasText: "is waiting for an answer: Long check" })).toContainText("Which machine should I use?");
  await expect(agentsTab.locator('[data-tone="busy"]')).toHaveCount(0);
  await expect(agentsTab.locator('[data-tone="warning"]')).toBeVisible();
});

test("on a phone, View more opens the run in the Activity tab", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  const api = await apiAs("amelia");
  const title = uniqueName("Phone agent card");
  const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } }));
  await json(await api.post(`/api/cards/${card.id}/agent-runs`, { data: { title: "Check on a phone", summary: "Reading the code" } }));

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}/c/${card.id}`);
  const detail = page.getByRole("dialog", { name: `Card detail: ${title}` });
  await detail.locator(".agent-runs").getByRole("button", { name: "View more" }).click();
  await expect(detail.locator("k-card-activity .run-card")).toBeVisible();
  await expect(detail.locator("k-card-activity .run-card")).toContainText("Check on a phone");
});

test("a stalled run stays in sight on the open card until the card is completed or the agent checks in", async ({ page, signIn, apiAs, testWorkspace, uniqueName }) => {
  // The worker looks for silent runs once a minute.
  test.setTimeout(180_000);
  const api = await apiAs("amelia");
  const title = uniqueName("Stalled agent card");
  const card = await json<{ id: string }>(await api.post(`/api/boards/${testWorkspace.boardId}/lists/${testWorkspace.lists.get("Backlog")}/cards`, { data: { title } }));
  const run = await json<Run>(await api.post(`/api/cards/${card.id}/agent-runs`, { data: { title: "Compare benchmarks" } }));
  for (const summary of ["Built both versions", "First group passed"]) await json(await api.patch(`/api/agent-runs/${run.id}`, { data: { summary } }));

  await signIn(page, "amelia", `/b/${testWorkspace.boardId}/c/${card.id}`);
  const detail = page.getByRole("dialog", { name: `Card detail: ${title}` });
  const section = detail.locator(".agent-runs");
  const agentsTab = detail.getByRole("button", { name: "Agents", exact: true });
  await expect(section.locator(".run-status")).toHaveText("Running");

  execE2eSql(`update agent_run set heartbeat_at = now() - interval '16 minutes' where id = '${run.id}'`);
  await expect(section.locator(".run-status")).toHaveText("Stalled", { timeout: 90_000 });
  await expect(section).toContainText("No check-in for 15 minutes.");
  // The last note is the summary, so only the one before it is listed.
  await expect(section.getByText("First group passed")).toHaveCount(1);
  await expect(section.locator(".run-note")).toHaveText([/Built both versions/]);
  await expect(agentsTab.locator('[data-tone="danger"]')).toBeVisible();
  await page.reload();
  await expect(section.locator(".run-status")).toHaveText("Stalled");

  await detail.getByRole("button", { name: /complete/i }).first().click();
  await expect(section).toHaveCount(0);
  await expect(agentsTab.locator("i")).toHaveCount(0);

  // A bare check-in is enough to show the agent is back.
  await json(await api.patch(`/api/agent-runs/${run.id}`, { data: {} }));
  await expect(section.locator(".run-status")).toHaveText("Running");
  await expect(agentsTab.locator('[data-tone="busy"]')).toBeVisible();
});
