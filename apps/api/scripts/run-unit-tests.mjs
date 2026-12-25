import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const integrationArg = args.find((arg) => arg.includes(".itest."));

if (integrationArg) {
  console.error(`Integration test file passed to the unit-test runner: ${integrationArg}`);
  console.error("Use: pnpm test:api:integration -- apps/api/src/path/to/file.itest.ts");
  process.exit(1);
}

// A focused run names its files; only fall back to the whole suite when none are given, or the
// glob would run every unit test alongside the requested ones.
const namesFiles = args.some((arg) => /\.test\.[cm]?[jt]s$/u.test(arg));
const child = spawn("tsx", ["--import", "./src/test/setup.ts", "--test", ...(namesFiles ? [] : ["src/**/*.test.ts"]), ...args], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
