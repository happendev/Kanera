import { readFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";

// Every import source in workspace settings, driven through the real wizard with a sample export
// (e2e/fixtures/imports). Service connectors (Azure DevOps, ClickUp, GitHub) also read live APIs
// with a token; those paths are covered by API integration tests with a stubbed service, since an
// E2E run cannot reach the real services. Here each service is imported from its own file export.
const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name));

interface ImportedCard { title: string; startDateLocalDate: string | null; dueDateLocalDate: string | null; completedAt: string | null; archivedAt: string | null }

interface Sample {
  source: RegExp;
  /** The service's file mode, for sources that default to connecting an account. */
  fileMode?: RegExp;
  file: { name: string; mimeType: string; buffer: Buffer };
  commitPath: RegExp;
  check: (cards: ImportedCard[]) => void;
}

const byTitle = (cards: ImportedCard[], title: string) => {
  const card = cards.find((entry) => entry.title.trim() === title);
  expect(card, `${title} in ${cards.map((entry) => entry.title).join(", ")}`).toBeTruthy();
  return card!;
};

const SAMPLES: Record<string, Sample> = {
  Trello: {
    source: /^Trello/,
    file: { name: "trello-board.json", mimeType: "application/json", buffer: fixture("imports/trello-board.json") },
    commitPath: /\/imports\/[^/]+\/commit$/,
    check: (cards) => {
      const homepage = byTitle(cards, "Design the homepage");
      expect(homepage.startDateLocalDate).toBe("2025-01-06");
      expect(homepage.dueDateLocalDate).toBe("2025-01-15");
      expect(byTitle(cards, "Pick a domain").completedAt).toBeTruthy();
      byTitle(cards, "Fix broken contact form");
      // Cards in a closed Trello list are left out unless archived items are included.
      expect(cards.some((card) => card.title === "Old idea")).toBe(false);
    },
  },
  "Azure DevOps": {
    source: /^Azure DevOps/,
    fileMode: /Upload CSV export/,
    file: { name: "azure-devops.csv", mimeType: "text/csv", buffer: fixture("imports/azure-devops.csv") },
    commitPath: /\/imports\/csv\/[^/]+\/commit$/,
    check: (cards) => {
      const checkout = byTitle(cards, "Checkout redesign");
      expect(checkout.startDateLocalDate).toBe("2025-05-01");
      expect(checkout.dueDateLocalDate).toBe("2025-05-30");
      byTitle(cards, "Saved cards");
      byTitle(cards, "Fix tax rounding");
    },
  },
  GitHub: {
    source: /^GitHub/,
    fileMode: /Upload TSV export/,
    file: { name: "github-project.tsv", mimeType: "text/tab-separated-values", buffer: fixture("imports/github-project.tsv") },
    commitPath: /\/imports\/csv\/[^/]+\/commit$/,
    check: (cards) => {
      const login = byTitle(cards, "Fix login redirect");
      expect(login.startDateLocalDate).toBe("2025-03-03");
      expect(login.dueDateLocalDate).toBe("2025-03-07");
      byTitle(cards, "Write API docs");
      byTitle(cards, "Ship dark mode");
    },
  },
  ClickUp: {
    source: /^ClickUp/,
    fileMode: /Upload CSV export/,
    file: { name: "clickup.csv", mimeType: "text/csv", buffer: fixture("imports/clickup.csv") },
    commitPath: /\/imports\/csv\/[^/]+\/commit$/,
    check: (cards) => {
      expect(byTitle(cards, "Write launch post").dueDateLocalDate).toMatch(/^2025-0(1-31|2-01)$/);
      byTitle(cards, "Record demo video");
      byTitle(cards, "Book podcast slot");
    },
  },
  CSV: {
    source: /^CSV/,
    file: { name: "cards.csv", mimeType: "text/csv", buffer: fixture("imports/cards.csv") },
    commitPath: /\/imports\/csv\/[^/]+\/commit$/,
    check: (cards) => {
      expect(byTitle(cards, "Plan the offsite").dueDateLocalDate).toBe("2025-04-10");
      expect(cards).toHaveLength(3);
    },
  },
  Kanera: {
    source: /^Kanera/,
    file: { name: "kanera-board.json", mimeType: "application/json", buffer: fixture("imports/kanera-board.json") },
    commitPath: /\/imports\/kanera-board\/[^/]+\/commit$/,
    check: (cards) => {
      byTitle(cards, "Prototype swipe actions for list cards");
      expect(cards).toHaveLength(6);
    },
  },
};

async function finishWizard(page: Page, wizard: Locator, commitPath: RegExp) {
  for (let step = 0; step < 8 && !(await wizard.locator(".import-action button").isVisible()); step += 1) {
    const heading = wizard.getByRole("heading", { level: 3 });
    const previousStep = await heading.innerText();
    await wizard.getByRole("button", { name: "Next", exact: false }).click();
    await expect(heading).not.toHaveText(previousStep);
  }
  const committed = page.waitForResponse((response) => commitPath.test(response.url()));
  await wizard.locator(".import-action button").click();
  const response = await committed;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(page.locator('.toast[data-variant="success"]')).toContainText("Board imported.");
  return (await response.json()) as { createdBoardId: string };
}

for (const [name, sample] of Object.entries(SAMPLES)) {
  test(`${name} sample export imports into a new board`, async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
    const api = await apiAs("amelia");
    const created = await api.post("/api/workspaces", { data: { name: uniqueName("Import"), lists: [{ name: "To do" }, { name: "Doing" }] } });
    expect(created.ok(), await created.text()).toBe(true);
    const workspace = (await created.json()) as { id: string; name: string };
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await signIn(page, "amelia");
      await page.goto(`/w/${workspace.id}/settings/import`);
      await page.getByRole("radio", { name: sample.source }).click();
      const wizard = page.locator("k-trello-import");
      if (sample.fileMode) await wizard.getByRole("button", { name: sample.fileMode }).click();
      await wizard.locator('input[type="file"]').setInputFiles(sample.file);
      await wizard.locator('form button[type="submit"]').click();
      await expect(wizard.getByRole("heading", { level: 3 })).not.toContainText("Step 1");
      await page.screenshot({ path: testInfo.outputPath(`${name}-analysed.png`), fullPage: true });

      const result = await finishWizard(page, wizard, sample.commitPath);
      const boardResponse = await api.post(`/api/boards/${result.createdBoardId}/open`);
      expect(boardResponse.ok(), await boardResponse.text()).toBe(true);
      const { cards } = (await boardResponse.json()) as { cards: ImportedCard[] };
      sample.check(cards);
      await page.screenshot({ path: testInfo.outputPath(`${name}-imported.png`), fullPage: true });
    } finally {
      await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: workspace.name } });
    }
  });
}

// Excel goes through the same column-mapping wizard as CSV, plus a sheet choice that re-reads the
// stored workbook on the server. Only an end-to-end run covers the upload, the sheet switch
// re-rendering the column step and the commit labelling the board as an Excel import.
const workbook = fixture("sample.xlsx");

for (const width of [1280, 390]) {
  test(`Excel import reads the chosen sheet at ${width}px`, async ({ page, signIn, apiAs, uniqueName }, testInfo) => {
    const api = await apiAs("amelia");
    const created = await api.post("/api/workspaces", { data: { name: uniqueName("Excel import"), lists: [{ name: "To do" }, { name: "Doing" }] } });
    expect(created.ok(), await created.text()).toBe(true);
    const workspace = (await created.json()) as { id: string; name: string };
    try {
      await page.setViewportSize({ width, height: 900 });
      await signIn(page, "amelia");
      await page.goto(`/w/${workspace.id}/settings/import`);
      await page.getByRole("radio", { name: /Excel/ }).click();
      const wizard = page.locator("k-trello-import");
      await wizard.locator('input[type="file"]').setInputFiles({
        name: "plan.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: workbook,
      });
      await wizard.locator('button[type="submit"]').click();

      const sheet = wizard.getByLabel("Sheet");
      await expect(sheet).toHaveValue("Notes");
      await sheet.selectOption("Tasks");
      await expect(wizard.locator(".csv-column-row")).toHaveCount(5);
      await expect(wizard.locator(".csv-column-row").nth(2).locator("select").first()).toHaveValue("startDate");
      await page.screenshot({ path: testInfo.outputPath(`excel-columns-${width}.png`), fullPage: true });

      const result = await finishWizard(page, wizard, /\/imports\/csv\/[^/]+\/commit$/);
      expect(result.createdBoardId, JSON.stringify(result)).toBeTruthy();
      const boardResponse = await api.post(`/api/boards/${result.createdBoardId}/open`);
      expect(boardResponse.ok(), await boardResponse.text()).toBe(true);
      const { cards } = (await boardResponse.json()) as { cards: ImportedCard[] };
      const plan = cards.find((card) => card.title === "Draft the launch plan");
      expect(plan?.startDateLocalDate).toBe("2025-03-03");
      expect(plan?.dueDateLocalDate).toBe("2025-03-07");
      expect(cards.some((card) => card.title === "Planning notes")).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`excel-imported-${width}.png`), fullPage: true });
    } finally {
      await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: workspace.name } });
    }
  });
}
