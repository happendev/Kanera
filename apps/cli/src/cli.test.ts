import assert from "node:assert/strict";
import test from "node:test";
import { EXIT, exitCodeForApiError } from "./errors.js";
import { run, TOOLS_WITH_URL_ARGUMENT } from "./cli.js";

/**
 * The credential resolver honours KANERA_API_KEY, so a developer with one exported would otherwise
 * see the "no credential" tests pass a real key through to a real API.
 */
async function withoutAmbientCredential<T>(body: () => T | Promise<T>): Promise<T> {
  const saved = process.env.KANERA_API_KEY;
  delete process.env.KANERA_API_KEY;
  try {
    return await body();
  } finally {
    if (saved !== undefined) process.env.KANERA_API_KEY = saved;
  }
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) }, out, err };
}

void test("leading passthrough separators from pnpm do not swallow the command line", async () => {
  // `pnpm cli -- --version` reaches the binary as `-- -- --version`, one per forwarding layer.
  const { io, out } = capture();
  assert.equal(await run(["--", "--", "--version"], io), EXIT.ok);
  assert.match(out.join(""), /^\d+\.\d+\.\d+/u);
});

void test("an unknown command is a usage error, not a generic failure", async () => {
  const { io, err } = capture();
  assert.equal(await run(["nope"], io), EXIT.usage);
  assert.match(err.join(""), /unknown command/u);
});

void test("a missing credential exits 3 and says how to fix it", async () => {
  const { io, err } = capture();
  // A profile name that cannot exist keeps this independent of the developer's own config file.
  assert.equal(await withoutAmbientCredential(() => run(["whoami", "--profile", "kanera-cli-test-absent-profile"], io)), EXIT.unauthenticated);
  assert.match(err.join(""), /kanera auth login/u);
});

void test("catalog and structured help work before authentication", async () => {
  const catalog = capture();
  assert.equal(await withoutAmbientCredential(() => run(["commands", "--profile", "kanera-cli-test-absent-profile", "--json"], catalog.io)), EXIT.ok);
  const catalogData = JSON.parse(catalog.out.join("")) as { data: { tools: { inputSchema?: unknown }[] } };
  assert.ok(catalogData.data.tools.length > 0);
  assert.ok(catalogData.data.tools.every((tool) => tool.inputSchema !== undefined));

  const help = capture();
  assert.equal(await withoutAmbientCredential(() => run(["card", "--help", "--profile", "kanera-cli-test-absent-profile", "--json"], help.io)), EXIT.ok);
  const helpData = JSON.parse(help.out.join("")) as { data: { tool: string; inputSchema: unknown } };
  assert.equal(helpData.data.tool, "cards.get");
  assert.ok(helpData.data.inputSchema);
});

void test("every catalog tool with a url argument claims --url from the API origin", async () => {
  // The CLI keeps a fixed list so `--url` needs no catalog session. A new tool with a `url` input
  // missing from it would read a link as the API origin and send the credential to that host.
  const catalog = capture();
  assert.equal(await withoutAmbientCredential(() => run(["commands", "--profile", "kanera-cli-test-absent-profile", "--json"], catalog.io)), EXIT.ok);
  const { data } = JSON.parse(catalog.out.join("")) as { data: { tools: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[] } };
  const withUrl = data.tools.filter((tool) => tool.inputSchema?.properties && "url" in tool.inputSchema.properties).map((tool) => tool.name);
  assert.deepEqual(new Set(withUrl), new Set(TOOLS_WITH_URL_ARGUMENT));
});

void test("surplus positionals and invalid JSON arguments are usage errors", async () => {
  const surplus = capture();
  assert.equal(await withoutAmbientCredential(() => run(["card", "MKT-42", "MKT-43"], surplus.io)), EXIT.usage);
  assert.match(surplus.err.join(""), /too many arguments/u);

  const invalidJson = capture();
  assert.equal(await run([
    "card", "MKT-42", "--api-key", "kanera_u_offline_catalog_probe", "--json-args", "[]",
  ], invalidJson.io), EXIT.usage);
  assert.match(invalidJson.err.join(""), /valid JSON object/u);
});

void test("arguments the tool schema rejects are usage errors, not Kanera failures", async () => {
  // The in-process server validates against the tool schema before any network call, so an offline
  // key is enough. The v2 SDK returns the rejection as an isError tool result; the CLI must still
  // report exit 2 with the schema hint, as it did when the v1 SDK threw InvalidParams.
  const rejected = capture();
  assert.equal(await run(["card", "create", "--api-key", "kanera_u_offline_catalog_probe", "--json-args", "{\"boardId\":\"11111111-1111-4111-8111-111111111111\"}", "--json"], rejected.io), EXIT.usage);
  const failure = JSON.parse(rejected.err.join("")) as { error: { exitCode: number; message: string; hint?: string } };
  assert.equal(failure.error.exitCode, EXIT.usage);
  assert.match(failure.error.message, /listId/u);
  assert.match(failure.error.hint ?? "", /kanera help cards\.create/u);
});

void test("missing tool arguments are a usage error, not a generic failure", async () => {
  const missing = capture();
  assert.equal(await run(["card", "--api-key", "kanera_u_offline_catalog_probe", "--json"], missing.io), EXIT.usage);
  assert.equal((JSON.parse(missing.err.join("")) as { error: { exitCode: number } }).error.exitCode, EXIT.usage);
});

void test("failures are written to stderr so redirected stdout stays clean", async () => {
  const { io, out, err } = capture();
  await withoutAmbientCredential(() => run(["whoami", "--profile", "kanera-cli-test-absent-profile", "--json"], io));
  assert.equal(out.join(""), "");
  assert.equal((JSON.parse(err.join("")) as { ok: boolean }).ok, false);
});

void test("a bare dotted tool name runs that tool, like kanera call", async () => {
  // Missing-argument validation runs in process, so reaching it proves the tool was dispatched
  // without any network call.
  const { io, err } = capture();
  assert.equal(await run(["cards.get", "--api-key", "kanera_u_offline_catalog_probe", "--json"], io), EXIT.usage);
  const failure = JSON.parse(err.join("")) as { error: { message: string } };
  assert.doesNotMatch(failure.error.message, /unknown command/u);
  assert.match(failure.error.message, /missing required argument for cards\.get: --cardId/u);
});

void test("--url is a tool's own argument when the tool declares one, never the API origin", async () => {
  // notes.add_link takes a link url. Read as the API origin, the credential would go to that host.
  const link = capture();
  assert.equal(await run([
    "call", "notes.add_link", "--url", "http://link.example", "--api-key", "kanera_u_offline_catalog_probe", "--json",
  ], link.io), EXIT.usage);
  const failure = JSON.parse(link.err.join("")) as { error: { message: string } };
  assert.doesNotMatch(failure.error.message, /Kanera API URL/u);
  assert.match(failure.error.message, /missing required argument for notes\.add_link: --noteId$/u);

  // Every other command still reads --url as the API origin (and refuses an insecure one).
  const origin = capture();
  assert.equal(await run(["whoami", "--url", "http://link.example", "--api-key", "kanera_u_offline_catalog_probe"], origin.io), EXIT.usage);
  assert.match(origin.err.join(""), /insecure Kanera API URL/u);
});

void test("a filter narrows the human command listing, not just the tool count", async () => {
  const { io, out } = capture();
  assert.equal(await run(["commands", "reminder"], io), EXIT.ok);
  const text = out.join("");
  assert.match(text, /kanera remind clear/u);
  assert.match(text, /kanera call cards\.set_reminder/u);
  assert.doesNotMatch(text, /kanera workspaces/u);
});

void test("doctor --json reports failing checks as data", async () => {
  const { io, err } = capture();
  assert.equal(await withoutAmbientCredential(() => run(["doctor", "--profile", "kanera-cli-test-absent-profile", "--json"], io)), EXIT.failed);
  const failure = JSON.parse(err.join("")) as { ok: boolean; error: { message: string; details?: { checks: { name: string; status: string }[] } } };
  assert.equal(failure.ok, false);
  assert.equal(failure.error.message, "1 doctor check failed: credential");
  assert.deepEqual(failure.error.details?.checks.find((check) => check.name === "credential")?.status, "fail");
});

void test("maps API problem codes onto distinct exit codes", () => {
  // A read-scoped credential must be distinguishable from a generic failure, so an agent can stop
  // trying to write instead of retrying.
  assert.equal(exitCodeForApiError(403, "FORBIDDEN"), EXIT.forbidden);
  assert.equal(exitCodeForApiError(401, "UNAUTHORIZED"), EXIT.unauthenticated);
  assert.equal(exitCodeForApiError(404, "NOT_FOUND"), EXIT.notFound);
  assert.equal(exitCodeForApiError(429, "RATE_LIMITED"), EXIT.rateLimited);
  assert.equal(exitCodeForApiError(500, "INTERNAL"), EXIT.failed);
});
