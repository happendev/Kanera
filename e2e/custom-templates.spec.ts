import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { createCardApi, json } from "./support/helpers";
import { cardTile, expectBoardLoaded } from "./support/ui";

interface Setup {
  workspace: { id: string; kind: string };
  lists: { id: string; name: string; inProgress: boolean }[];
  customFields: { id: string; name: string; type: string; showOnCard: boolean; options?: { label: string }[] }[];
  cardLabels: { id: string; name: string; color: string | null }[];
}
interface Rule { triggerType: string; triggerListId: string | null; enabled: boolean; actions: { type: string; config: Record<string, unknown> }[] }

const setupOf = async (api: APIRequestContext, workspaceId: string) => ({
  ...await json<Setup>(await api.get(`/api/workspaces/${workspaceId}`)),
  rules: await json<Rule[]>(await api.get(`/api/workspaces/${workspaceId}/automations`)),
});

/** The parts of a setup a template must carry over, with ids resolved to names. */
function comparable(setup: Awaited<ReturnType<typeof setupOf>>) {
  const listName = new Map(setup.lists.map((list) => [list.id, list.name]));
  const labelName = new Map(setup.cardLabels.map((label) => [label.id, label.name]));
  return {
    lists: setup.lists.map(({ name, inProgress }) => ({ name, inProgress })),
    fields: setup.customFields.map(({ name, type, showOnCard, options }) => ({ name, type, showOnCard, options: options?.map((option) => option.label) })),
    labels: setup.cardLabels.map(({ name, color }) => ({ name, color })),
    rules: setup.rules.map((rule) => ({
      trigger: rule.triggerType,
      list: listName.get(rule.triggerListId ?? ""),
      enabled: rule.enabled,
      actions: rule.actions.map((action) => ({ type: action.type, labels: (action.config.labelIds as string[] | undefined)?.map((id) => labelName.get(id)) })),
    })),
  };
}

test("a workspace saved as a template creates a matching standalone board and workspace", async ({ page, signIn, apiAs, pageAs, testWorkspace, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const workspaceId = testWorkspace.id;
  const done = testWorkspace.lists.get("Done")!;
  const { id: ameliaId } = await json<{ id: string }>(await api.get("/api/me"));

  const label = await json<{ id: string }>(await api.post(`/api/workspaces/${workspaceId}/card-labels`, { data: { name: "Urgent", color: "red" } }));
  await json(await api.post(`/api/workspaces/${workspaceId}/custom-fields`, { data: { name: "Size", type: "select", showOnCard: true, options: [{ label: "Small" }, { label: "Large" }] } }));
  await json(await api.post(`/api/workspaces/${workspaceId}/automations`, { data: {
    enabled: true, triggerType: "card_enters_list", triggerListId: done, applyOnCreate: true, applyOnMove: true,
    actions: [{ type: "add_labels", config: { labelIds: [label.id] } }, { type: "add_assignees", config: { userIds: [ameliaId] } }],
  } }));
  const cardTitle = uniqueName("Template card");
  await createCardApi(api, testWorkspace.boardId, testWorkspace.lists.get("Backlog")!, cardTitle);

  // Save it from the board's own menu. What cannot be saved is named before anything is written.
  const templateName = uniqueName("Our setup");
  await signIn(page, "amelia", `/b/${testWorkspace.boardId}`);
  await page.getByRole("button", { name: "Board menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Save workspace as template" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("link", { name: "Learn more about templates" })).toHaveAttribute("href", "https://www.kanera.app/docs/board-templates");
  await expect(dialog.getByText("4 lists")).toBeVisible();
  await expect(dialog.locator(".left-out")).toContainText("Automation 1: Card enters Done");
  await expect(dialog.locator(".left-out")).toContainText("Step left out: Add assignees (names specific people)");
  await expect(dialog.getByRole("checkbox", { name: "Include open cards" })).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: "Include open cards" }).check();
  await expect(dialog.getByText("1 card", { exact: true })).toBeVisible();
  await dialog.getByLabel("Template name").fill(templateName);
  await page.screenshot({ path: testInfo.outputPath("save-template-desktop.png") });
  await dialog.getByRole("button", { name: "Save template" }).click();
  await expect(dialog).toBeHidden();

  // A template is a snapshot: this rename must not reach anything created from it.
  await json(await api.patch(`/api/lists/${done}`, { data: { name: "Shipped" } }));

  const boardName = uniqueName("From template").slice(0, 35);
  await page.goto("/");
  await page.getByRole("button", { name: "New standalone board" }).first().click();
  await dialog.getByLabel("Board name").fill(boardName);
  const picker = dialog.getByLabel("Starting template");
  await expect(picker.locator("optgroup").first()).toHaveAttribute("label", "Your templates");
  await picker.selectOption({ label: templateName });
  await expect(dialog.locator(".template-preview")).toContainText("4 lists");
  await page.screenshot({ path: testInfo.outputPath("pick-template-desktop.png") });
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expectBoardLoaded(page, boardName);
  await expect(cardTile(page, cardTitle)).toBeVisible();

  const boardId = new URL(page.url()).pathname.split("/").pop()!;
  const { board: { workspaceId: soloWorkspaceId } } = await json<{ board: { workspaceId: string } }>(await api.get(`/api/boards/${boardId}?includeCards=false`));
  const solo = await setupOf(api, soloWorkspaceId);
  expect(comparable(solo)).toEqual({
    lists: [{ name: "Backlog", inProgress: false }, { name: "Wishlist", inProgress: false }, { name: "In Progress", inProgress: true }, { name: "Done", inProgress: false }],
    fields: [{ name: "Size", type: "select", showOnCard: true, options: ["Small", "Large"] }],
    labels: [{ name: "Urgent", color: "red" }],
    rules: [{ trigger: "card_enters_list", list: "Done", enabled: true, actions: [{ type: "add_labels", labels: ["Urgent"] }] }],
  });
  // A standalone board has its own setup, so its menu and every tab of its settings offer it too.
  await page.getByRole("button", { name: "Board menu", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Save as template" })).toBeVisible();
  await page.keyboard.press("Escape");
  // The copied rule works: it points at the new board's own list and label.
  const finishedTitle = uniqueName("Finished");
  await createCardApi(api, boardId, solo.lists.find((list) => list.name === "Done")!.id, finishedTitle);
  await expect(cardTile(page, finishedTitle)).toContainText("Urgent");

  // The same template in full workspace setup, where its lists and fields can still be changed.
  const workspaceName = uniqueName("Template workspace");
  await page.goto("/onboarding?mode=workspace");
  await page.getByRole("button", { name: "Set up workspace" }).last().click();
  await page.locator(".ob-template-option").filter({ hasText: templateName }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator('input[name="name"]').fill(workspaceName);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const [created] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/workspaces"),
    page.getByRole("button", { name: "Finish setup" }).click(),
  ]);
  const { id: secondId } = await created.json() as { id: string };
  expect(comparable(await setupOf(api, secondId))).toEqual(comparable(solo));

  // Saving and managing templates is for organisation admins; Priya administers only the workspace.
  await page.goto(`/w/${workspaceId}/settings/lists`);
  await page.getByRole("button", { name: "Save as template" }).click();
  await expect(dialog.getByLabel("Template name")).toHaveValue(testWorkspace.name);
  await dialog.getByRole("link", { name: "Manage templates" }).click();
  await expect(page).toHaveURL(/\/settings\/board-templates$/);
  await expect(dialog).toBeHidden();

  const priya = await pageAs("priya", { destination: `/w/${workspaceId}/settings/general` });
  await expect(priya.getByText("Allow boards in this workspace to create and receive board links.")).toBeVisible();
  await expect(priya.getByRole("button", { name: "Save as template" })).toHaveCount(0);
  await priya.goto(`/b/${testWorkspace.boardId}`);
  await priya.getByRole("button", { name: "Board menu", exact: true }).click();
  await expect(priya.getByRole("menuitem", { name: "Change background" })).toBeVisible();
  await expect(priya.getByRole("menuitem", { name: "Save workspace as template" })).toHaveCount(0);
});

test("templates can be renamed, replaced and deleted without touching boards made from them", async ({ page, signIn, apiAs, testWorkspace, uniqueName }, testInfo) => {
  const api = await apiAs("amelia");
  const name = uniqueName("Managed template");
  const renamed = `${name} v2`;
  await json(await api.post("/api/workspace-templates", { data: { workspaceId: testWorkspace.id, name } }));

  await signIn(page, "amelia", "/settings/board-templates");
  const row = page.locator(".template-row").filter({ hasText: name });
  await expect(row).toContainText("4 lists");
  await row.getByRole("button", { name: "Rename template" }).click();
  await page.getByRole("textbox", { name: "Template name" }).fill(renamed);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".template-row").filter({ hasText: renamed })).toBeVisible();

  await json(await api.post(`/api/workspaces/${testWorkspace.id}/lists`, { data: { name: "Added later" } }));
  await expect(row).toContainText("4 lists");
  await row.getByRole("button", { name: "Replace template" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Copy the setup from").selectOption({ label: testWorkspace.name });
  await expect(dialog.getByText("5 lists")).toBeVisible();
  await dialog.getByRole("button", { name: "Replace template" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".template-row").filter({ hasText: renamed })).toContainText("5 lists");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath("manage-templates-phone.png") });
  await row.getByRole("button", { name: "Delete template" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("No templates yet")).toBeVisible();
});
