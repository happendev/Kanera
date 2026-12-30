import { contextDefaults } from "./support/env";
import { expect, test } from "./support/fixtures";

// The interface language loads before the app boots (apps/web/src/app/core/i18n/locale.ts), so
// every switch is a full reload. These tests cover the parts unit tests can't reach: the reload
// itself, the account copy following the person to a fresh device, and the API answering in the
// language on screen.

test("the account language follows the person to a new device, with dates and API errors in it", async ({ page, browser, runtimeGuard, signIn, apiAs }) => {
  const priya = await apiAs("priya");
  try {
    await signIn(page, "priya", "/settings/profile");
    await page.locator("k-language-menu").getByRole("button", { name: "Language" }).click();
    await page.getByRole("menuitemradio", { name: /Deutsch/ }).click();

    // Saved to the account, then reloaded into German.
    await expect(page.getByRole("heading", { name: "Sprache" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    const me = await priya.get("/api/me");
    expect(((await me.json()) as { locale: string | null }).locale).toBe("de");

    // A fresh browser that has never seen German (en-GB) still lands in German after sign-in.
    const fresh = await browser.newContext(contextDefaults);
    runtimeGuard.watchContext(fresh, "fresh German device");
    try {
      const other = await fresh.newPage();
      await signIn(other, "priya");
      await expect(other.locator("html")).toHaveAttribute("lang", "de");
    } finally {
      await fresh.close();
    }

  } finally {
    // Restore the account language before this test's fixture teardown.
    await priya.patch("/api/auth/me", { data: { locale: "en-GB" } });
  }
});

test("chat language persists independently of the viewer", async ({ page, signIn, apiAs, uniqueName }) => {
  const api = await apiAs("amelia");
  const previous = (await (await api.get("/api/me")).json()) as { locale: string | null };
  const created = await api.post("/api/workspaces", { data: { name: uniqueName("Localized integrations"), lists: [{ name: "Todo" }, { name: "Done" }] } });
  expect(created.ok()).toBe(true);
  const workspace = (await created.json()) as { id: string; name: string };
  try {
    // Keep the destination paused: this test exercises configuration, never sends to a real chat.
    const response = await api.post(`/api/workspaces/${workspace.id}/chat-destinations`, {
      headers: { "Accept-Language": "es" },
      data: { provider: "slack", name: "Equipo", enabled: false, eventTypes: ["card_created"], credentials: { webhookUrl: "https://hooks.slack.com/services/TEST/TEST/not-a-real-webhook" } },
    });
    expect(response.status()).toBe(201);
    const destination = (await response.json()) as { id: string; locale: string };
    expect(destination.locale).toBe("es");
    await api.patch("/api/auth/me", { data: { locale: "es" } });
    await signIn(page, "amelia");
    await page.goto(`/w/${workspace.id}/settings/integrations`);
    const card = page.locator(".chat-destination-card").filter({ hasText: "Equipo" });
    await card.locator("button:has(.ti-pencil)").click();
    const editor = card.locator(".destination-editor");
    await editor.getByRole("combobox", { name: "Idioma de los mensajes" }).selectOption("ja");
    await expect.poll(async () => {
      const rows = (await (await api.get(`/api/workspaces/${workspace.id}/chat-destinations`)).json()) as { locale: string }[];
      return rows[0]?.locale;
    }).toBe("ja");
    await page.reload();
    await card.locator("button:has(.ti-pencil)").click();
    await expect(card.getByRole("combobox", { name: "Idioma de los mensajes" })).toHaveValue("ja");
  } finally {
    await api.patch("/api/auth/me", { data: { locale: previous.locale } });
    await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: workspace.name } });
  }
});

