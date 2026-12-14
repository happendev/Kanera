import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline";
import { test as base, expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { contextDefaults, TEST_PASSWORD, userDomain, users, webOrigin, type TestUser } from "./env";
import { skipWelcome } from "./ui";

type LoginResult = { status: string; accessToken?: string };

type Fixtures = {
  accounts: {
    /** Removes an organisation the test created (with its own accounts and work) in teardown. */
    removeWithTest: (clientId: string) => void;
  };
  workspaceOptions: { boardName?: string; lists?: { name: string; inProgress?: boolean }[] };
  /** An empty workspace owned by this test, removed even when an assertion fails. */
  testWorkspace: {
    id: string; name: string; boardId: string; boardName: string;
    lists: Map<string, string>;
    addBoard: (name: string) => Promise<string>;
  };
  /** Signs in through the API and opens the destination directly, avoiding an unused Home boot. */
  signIn: (page: Page, user: TestUser, destination?: string) => Promise<void>;
  /**
   * A signed-in page for another test user, in its own browser context (closed after the test).
   * `beforeSignIn` runs on the fresh context first, for routes that must exist before the app loads.
   * `destination` opens that route directly after API login, skipping an unused Home boot.
   */
  pageAs: (user: TestUser, options?: { beforeSignIn?: (context: BrowserContext) => Promise<void>; destination?: string }) => Promise<Page>;
  /** An authenticated app-API client for setup that is not the subject of the test; paths start with `/api/`. */
  apiAs: (user: TestUser) => Promise<APIRequestContext>;
  /** A name unique to this test and repeat, so `--repeat-each` and shared titles never collide. */
  uniqueName: (label: string) => string;
  /**
   * Creates a brand-new account and organisation through the signup form and stops at onboarding.
   * Returns the email, for API calls made as that account. The organisation is removed in teardown.
   * The first-login welcome is skipped on the way unless `keepWelcome` is set.
   */
  signUp: (page: Page, name: string, options?: { keepWelcome?: boolean }) => Promise<string>;
  runtimeGuard: RuntimeGuard;
};

// Browser-side failures that a user-flow assertion can miss: an uncaught exception or an API 5xx
// can leave the page looking right while the write was lost. Failed 4xx loads are deliberately not
// errors here: access-denial flows expect them, and the response listener already reports 5xx.
class RuntimeGuard {
  readonly problems: string[] = [];

  watchContext(context: BrowserContext, label: string) {
    for (const page of context.pages()) this.watchPage(page, label);
    context.on("page", (page) => this.watchPage(page, label));
  }

  private watchPage(page: Page, label: string) {
    page.on("pageerror", (error) => this.problems.push(`[${label}] uncaught page error: ${error.stack ?? error.message}`));
    page.on("console", (message) => {
      if (message.type() !== "error" || message.text().startsWith("Failed to load resource:")) return;
      // NG02955 is a dev-mode performance advisory (an unprioritised LCP image), not a runtime
      // failure; whether it fires depends on which card cover happens to be largest at load.
      if (message.text().startsWith("NG02955:")) return;
      this.problems.push(`[${label}] console.error: ${message.text()}`);
    });
    page.on("response", (response) => {
      if (response.status() >= 500) this.problems.push(`[${label}] HTTP ${response.status()} ${response.request().method()} ${response.url()}`);
    });
  }
}

async function login(request: APIRequestContext, user: TestUser): Promise<string> {
  const response = await request.post("/api/auth/login", { data: { email: users[user].email, password: TEST_PASSWORD } });
  expect(response.status(), `login as ${user}`).toBe(200);
  const body = (await response.json()) as LoginResult;
  expect(body.status, `login as ${user} should not need MFA`).toBe("authenticated");
  return body.accessToken!;
}

type AccountManifest = {
  clientIds: string[];
  password: string;
  users: { email: string; name: string; role: "owner" | "admin" | "member"; external: boolean }[];
};

class AccountHelperClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private stderrChunks: string[] = [];

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    this.stderrChunks = [];
    const child = spawn("pnpm", ["--filter", "@kanera/api", "exec", "tsx", "src/scripts/e2e-accounts.ts", "--daemon"], {
      cwd: path.resolve(__dirname, "../.."),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stderr.on("data", (chunk: Buffer) => { this.stderrChunks.push(chunk.toString("utf8")); });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      let msg: { id?: number; ok?: boolean; error?: string };
      try {
        msg = JSON.parse(line) as { id?: number; ok?: boolean; error?: string };
      } catch {
        return;
      }
      if (typeof msg.id !== "number") return;
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      this.pending.delete(msg.id);
      if (msg.ok) waiter.resolve();
      else waiter.reject(new Error(`e2e-accounts helper failed: ${msg.error ?? "unknown error"}`));
    });
    child.on("exit", (code, signal) => {
      if (this.child === child) this.child = null;
      const detail = this.stderrChunks.join("").trim();
      const err = new Error(`e2e-accounts helper exited (${signal ?? code ?? "unknown"})${detail ? `: ${detail}` : ""}`);
      for (const [id, waiter] of this.pending) {
        clearTimeout(waiter.timer);
        this.pending.delete(id);
        waiter.reject(err);
      }
    });
    return child;
  }

  run(action: "create" | "delete", manifest: AccountManifest): Promise<void> {
    const child = this.ensureStarted();
    const id = this.nextId++;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`e2e-accounts ${action} timed out after 30s`));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, action, manifest })}\n`);
    });
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
    });
  }
}

type WorkerFixtures = {
  accountHelper: AccountHelperClient;
};

export const test = base.extend<Fixtures, WorkerFixtures>({
  accountHelper: [async ({}, use) => {
    const client = new AccountHelperClient();
    try {
      await use(client);
    } finally {
      await client.close();
    }
  }, { scope: "worker" }],

  // Auto and a dependency of runtimeGuard: Playwright tears fixtures down in reverse setup order, so
  // the accounts must be set up before the default context/page and deleted only after them. Deleting
  // users while a page is still open with its socket connected can surface 5xx or console errors
  // that runtimeGuard then reports as a random test failure.
  accounts: [async ({ accountHelper }, use) => {
    const manifest: AccountManifest = {
      clientIds: [randomUUID(), randomUUID()],
      password: TEST_PASSWORD,
      users: Object.entries(users).map(([key, person]) => ({
        ...person,
        external: key === "maya",
        role: key === "amelia" || key === "maya" ? "owner" : key === "marcus" ? "admin" : "member",
      })),
    };
    // Organisations created through signup during the test. Deleting them also removes accounts
    // anchored there, which includes everyone who joined through one of their invites.
    const created: string[] = [];
    try {
      await accountHelper.run("create", manifest);
      await use({ removeWithTest: (clientId) => { created.push(clientId); } });
    } finally {
      const deleteManifest = created.length > 0
        ? { ...manifest, clientIds: [...manifest.clientIds, ...created] }
        : manifest;
      await accountHelper.run("delete", deleteManifest);
    }
  }, { auto: true }],
  workspaceOptions: [{}, { option: true }],
  testWorkspace: async ({ apiAs, workspaceOptions }, use, testInfo) => {
    const api = await apiAs("amelia");
    // Keep fixture names independent of the test's naming counter and short credential labels.
    const suffix = `${testInfo.testId.slice(0, 6)}-${testInfo.repeatEachIndex}`;
    const name = `E2E owned workspace ${suffix}`;
    const boardName = workspaceOptions.boardName ?? `E2E owned board ${suffix}`;
    const created = await api.post("/api/workspaces", { data: {
      name, initialBoard: { name: boardName, iconColor: "blue" },
      lists: workspaceOptions.lists ?? [{ name: "Backlog" }, { name: "Wishlist" }, { name: "In Progress", inProgress: true }, { name: "Done" }],
      customFields: [], labels: [], timeZone: "UTC",
    } });
    expect(created.ok(), await created.text()).toBe(true);
    const workspace = await created.json() as { id: string; initialBoard: { id: string } };
    try {
      // Workspace membership alone does not grant board access. Admin roles materialize pinned
      // board memberships; explicit memberships also make Marcus assignable, unlike an access override.
      const members = await Promise.all((["marcus", "priya"] as const).map(async (person) => {
        const profile = await (await apiAs(person)).get("/api/me");
        expect(profile.ok(), await profile.text()).toBe(true);
        return await profile.json() as { id: string };
      }));
      for (const user of members) {
        const member = await api.post(`/api/workspaces/${workspace.id}/members`, { data: { userId: user.id, role: "admin" } });
        expect(member.ok(), await member.text()).toBe(true);
      }
      const opened = await api.get(`/api/boards/${workspace.initialBoard.id}?includeCards=false`);
      expect(opened.ok(), await opened.text()).toBe(true);
      const board = await opened.json() as { lists: { id: string; name: string }[] };
      await use({
        id: workspace.id, name, boardId: workspace.initialBoard.id, boardName,
        lists: new Map(board.lists.map((list) => [list.name, list.id])),
        addBoard: async (name) => {
          const response = await api.post(`/api/workspaces/${workspace.id}/boards`, { data: { name } });
          expect(response.ok(), await response.text()).toBe(true);
          return (await response.json() as { id: string }).id;
        },
      });
    } finally {
      // Soft, so a failed cleanup is reported alongside a setup failure above instead of replacing it.
      const removed = await api.delete(`/api/workspaces/${workspace.id}`, { data: { confirmationName: name } });
      expect.soft(removed.ok(), await removed.text()).toBe(true);
    }
  },
  runtimeGuard: [
    async ({ context, accounts: _accounts }, use, testInfo) => {
      const guard = new RuntimeGuard();
      guard.watchContext(context, "page");
      await use(guard);
      if (guard.problems.length > 0) {
        await testInfo.attach("runtime-problems.txt", { body: guard.problems.join("\n"), contentType: "text/plain" });
        throw new Error(`Browser runtime problems during the test:\n${guard.problems.join("\n")}`);
      }
    },
    { auto: true },
  ],

  signIn: async ({ accounts: _accounts }, use) => {
    await use(async (page, user, destination = "/") => {
      // Password login through the form is covered once in auth.spec.ts. Everything else signs in
      // through the API: /auth/login is rate limited per IP, and a UI login per user per test made
      // the suite's headroom depend on how fast the machine ran it.
      await login(page.request, user);
      await page.goto(destination);
      await expect(page.locator("k-app-shell")).toBeVisible();
    });
  },

  pageAs: async ({ browser, runtimeGuard, signIn }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (user, options) => {
      const context = await browser.newContext(contextDefaults);
      contexts.push(context);
      runtimeGuard.watchContext(context, user);
      await options?.beforeSignIn?.(context);
      const page = await context.newPage();
      await signIn(page, user, options?.destination);
      return page;
    });
    for (const context of contexts) await context.close();
  },

  apiAs: async ({ playwright, accounts: _accounts }, use) => {
    const clients: APIRequestContext[] = [];
    // Setup calls for one user in one test share a session. Never share across tests or with
    // browser contexts: fresh-device, refresh-cookie and logout behavior still need real logins.
    const sessions = new Map<TestUser, Promise<APIRequestContext>>();
    const createClient = async (user: TestUser) => {
      const anonymous = await playwright.request.newContext({ baseURL: webOrigin });
      clients.push(anonymous);
      const accessToken = await login(anonymous, user);
      const client = await playwright.request.newContext({
        baseURL: webOrigin,
        extraHTTPHeaders: { authorization: `Bearer ${accessToken}` },
      });
      clients.push(client);
      return client;
    };
    await use((user) => {
      let session = sessions.get(user);
      if (!session) {
        session = createClient(user);
        sessions.set(user, session);
      }
      return session;
    });
    for (const client of clients) await client.dispose();
  },

  signUp: async ({ accounts }, use) => {
    await use(async (page, name, options) => {
      const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}@${userDomain}`;
      await page.goto("/signup");
      await page.locator("#dn").fill(name);
      await page.locator("#email").fill(email);
      await page.locator("#password").fill(TEST_PASSWORD);
      const signedUp = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/auth/signup");
      await page.locator("form").getByRole("button", { name: "Continue" }).click();
      const response = await signedUp;
      expect(response.ok(), await response.text()).toBe(true);
      accounts.removeWithTest(((await response.json()) as { user: { clientId: string } }).user.clientId);
      await expect(page).toHaveURL(/\/onboarding/);
      if (!options?.keepWelcome) await skipWelcome(page);
      return email;
    });
  },

  uniqueName: async ({}, use, testInfo) => {
    let counter = 0;
    const suffix = `${testInfo.testId.slice(0, 6)}${testInfo.repeatEachIndex ? `r${testInfo.repeatEachIndex}` : ""}`;
    await use((label) => `${label} ${suffix}${counter++ === 0 ? "" : `-${counter}`}`);
  },
});

export { expect };
