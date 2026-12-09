// Runs StrykerJS mutation testing for one package. See docs/mutation-testing.md.
//
//   pnpm test:mutation <api|web|mcp|cli|sdk> [file|dir|glob ...] [--since <ref>] [stryker options]
//   pnpm test:mutation api --integration [files ...] [--tests <itest glob>] [stryker options]
//
// Files limit which source is mutated (paths may start at the repo root or the package). With
// --since, the package's source files changed since <ref> (committed or not) are mutated. Other
// options, which go after any files, are passed to `stryker run`: --incremental, --concurrency 4.
//
// --integration mutates the API against its *.itest.ts files instead of its unit tests, using the
// same throwaway Postgres and Valkey containers as `pnpm test:api:integration` (so the two cannot
// run at once). --tests narrows which integration test files run.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const packages = {
  api: "apps/api",
  web: "apps/web",
  mcp: "apps/mcp",
  cli: "apps/cli",
  sdk: "packages/sdk",
};

const repoRoot = resolve(import.meta.dirname, "..");
// The containers, credentials and ports of docker-compose.test.yml, as scripts/test-api-integration.sh uses them.
const composeArgs = ["compose", "-p", "kanera-api-test", "-f", join(repoRoot, "docker-compose.test.yml")];
const testDatabaseUrl = "postgres://kanera_test:kanera_test@localhost:55433/kanera_test";
const [name, ...rest] = process.argv.slice(2).filter((arg) => arg !== "--");
const packageDir = packages[name];
if (!packageDir) {
  console.error(`Usage: pnpm test:mutation <${Object.keys(packages).join("|")}> [files...] [--since <ref>] [stryker options]`);
  console.error("       pnpm test:mutation api --integration [files...] [--tests <itest glob>] [stryker options]");
  process.exit(1);
}
const packageRoot = join(repoRoot, packageDir);

const strykerArgs = [];
const targets = [];
let since;
let integration = false;
const testPatterns = [];
let optionsStarted = false;
for (let index = 0; index < rest.length; index++) {
  const arg = rest[index];
  if (arg === "--since") {
    since = rest[++index];
    if (!since) throw new Error("--since needs a git ref, e.g. --since origin/main");
  } else if (arg === "--integration") {
    integration = true;
  } else if (arg === "--tests") {
    const pattern = rest[++index];
    if (!pattern) throw new Error("--tests needs a file or glob, e.g. --tests 'src/modules/cards/*.itest.ts'");
    testPatterns.push(toPackagePattern(pattern, "*.itest.ts"));
  } else if (optionsStarted || arg.startsWith("-")) {
    // Files come first; from the first option on, everything is Stryker's (values included).
    optionsStarted = true;
    strykerArgs.push(arg);
  } else {
    targets.push(toPackagePattern(arg));
  }
}

if (integration && name !== "api") throw new Error("--integration applies only to the api package");
if (testPatterns.length > 0 && !integration) throw new Error("--tests needs --integration");
const configFile = integration ? "stryker.integration.config.mjs" : "stryker.config.mjs";
const reportDir = integration ? "reports/mutation-integration" : "reports/mutation";

if (since) targets.push(...changedSourceFiles(since));

if (since && targets.length === 0) {
  console.log(`No ${packageDir} source changes since ${since}; nothing to mutate.`);
  process.exit(0);
}

if (targets.length > 0) {
  // Keep the config's exclusions (tests, translation catalogues, ...) when narrowing the scope.
  const { default: config } = await import(pathToFileURL(join(packageRoot, configFile)).href);
  const exclusions = (config.mutate ?? []).filter((pattern) => pattern.startsWith("!"));
  // Stryker splits --mutate on commas, so brace alternatives such as *.{test,itest}.ts must be
  // expanded first or they turn into broken patterns that exclude nothing.
  strykerArgs.push("--mutate", [...targets, ...exclusions].flatMap(expandBraces).join(","));
}

const packageRequire = createRequire(join(packageRoot, "package.json"));
const env = { ...process.env };
if (integration) {
  await startIntegrationServices(env);
  if (testPatterns.length > 0) env.KANERA_MUTATION_TESTS = testPatterns.join(",");
}

const strykerBin = join(dirname(packageRequire.resolve("@stryker-mutator/core/package.json")), "bin", "stryker.js");
const child = spawn(process.execPath, [strykerBin, "run", configFile, ...strykerArgs], {
  cwd: packageRoot,
  stdio: "inherit",
  env,
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  if (integration) stopIntegrationServices();
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  if (code === 0) console.log(`\nReport: ${relative(process.cwd(), join(packageRoot, reportDir, "index.html"))}`);
  process.exit(code ?? 1);
});

function expandBraces(pattern) {
  const match = /\{([^{}]*)\}/.exec(pattern);
  if (!match) return [pattern];
  const [before, after] = [pattern.slice(0, match.index), pattern.slice(match.index + match[0].length)];
  return match[1].split(",").flatMap((option) => expandBraces(before + option + after));
}

function toPackagePattern(arg, directoryFiles = "*.ts") {
  const normalized = arg.replaceAll("\\", "/");
  const fromRoot = normalized.startsWith(`${packageDir}/`) ? normalized.slice(packageDir.length + 1) : normalized;
  const absolute = join(packageRoot, fromRoot);
  if (existsSync(absolute) && statSync(absolute).isDirectory()) return `${fromRoot.replace(/\/$/, "")}/**/${directoryFiles}`;
  return fromRoot;
}

/**
 * Starts the test containers, migrates the template database and creates one database per
 * concurrent test process (see apps/api/stryker/integration-slot.mjs, which claims them).
 */
async function startIntegrationServices(childEnv) {
  const compose = spawnSync("docker", [...composeArgs, "up", "-d", "--wait"], { stdio: "inherit" });
  if (compose.status !== 0) process.exit(compose.status ?? 1);

  const pg = packageRequire("pg");
  const admin = new pg.Client({ connectionString: testDatabaseUrl.replace(/\/kanera_test$/, "/postgres") });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await admin.connect();
      break;
    } catch (error) {
      if (Date.now() > deadline) {
        stopIntegrationServices();
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  try {
    const migrate = spawnSync("pnpm", ["--filter", "@kanera/api", "db:migrate"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: { ...childEnv, DATABASE_URL: testDatabaseUrl },
    });
    if (migrate.status !== 0) throw new Error("Migrating the test database failed");

    // One slot per Valkey database except 0 (Valkey has 16).
    const slots = 15;
    for (let slot = 1; slot <= slots; slot++) {
      const database = `"kanera_test_mutation_${slot}"`;
      await admin.query(`drop database if exists ${database} with (force)`);
      await admin.query(`create database ${database} template "kanera_test"`);
    }
    childEnv.KANERA_MUTATION_SLOTS = String(slots);
    childEnv.KANERA_MUTATION_DATABASE_URL = testDatabaseUrl;
  } catch (error) {
    stopIntegrationServices();
    throw error;
  } finally {
    await admin.end();
  }
}

function stopIntegrationServices() {
  // Removes the volumes too, which drops every database created above.
  spawnSync("docker", [...composeArgs, "down", "-v"], { stdio: "inherit" });
}

function changedSourceFiles(ref) {
  const git = (...args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).split("\n").filter(Boolean);
  const changed = [
    ...git("diff", "--name-only", "--diff-filter=d", ref, "--", `${packageDir}/src`),
    ...git("ls-files", "--others", "--exclude-standard", "--", `${packageDir}/src`),
  ];
  return [...new Set(changed)]
    .filter((file) => file.endsWith(".ts") && !/\.(spec|test|itest)\.ts$/.test(file))
    .map((file) => file.slice(packageDir.length + 1));
}
