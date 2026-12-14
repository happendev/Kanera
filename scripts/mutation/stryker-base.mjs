// Shared StrykerJS settings (https://stryker-mutator.io/docs/stryker-js/configuration/) for each
// package's stryker.config.mjs. Run through `pnpm test:mutation <package>`
// (scripts/mutation-test.mjs); see docs/mutation-testing.md.
import { globSync } from "node:fs";
import { availableParallelism } from "node:os";

export const baseConfig = {
  coverageAnalysis: "perTest",
  // Static mutants (module-level code) are covered by every test that imports the module, so
  // each one reruns the whole suite. They are skipped to keep runs practical.
  ignoreStatic: true,
  // Stryker defaults to one test process per core, which saturates large machines and slows
  // every mutant toward its timeout (reported as Timeout, counted as killed). Cap at 6;
  // `--concurrency` overrides it.
  concurrency: Math.min(6, Math.max(availableParallelism() - 1, 1)),
  reporters: ["clear-text", "progress", "html", "json"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  incrementalFile: "reports/mutation/stryker-incremental.json",
  // Every package sits two levels below the repo root (apps/*, packages/*), and its tsconfig,
  // `@kanera/shared` paths and build scripts reach the root through `../../`. Putting the
  // sandboxes in <repo>/.stryker-tmp/sandbox-* keeps those relative paths pointing at the repo.
  tempDirName: "../../.stryker-tmp",
  // Stryker rewrites tsconfig `extends`/`include` paths that leave the package by prefixing `../..`,
  // assuming the sandbox sits inside the package. With the sandbox placed as above the original
  // paths are already right, and the rewrite would detach tsconfig.base.json (and its `paths`
  // aliases, such as `@kanera/sdk/card-reference-syntax`, which tsx applies at runtime). Only that
  // preprocessor reads `tsconfigFile` (no TypeScript checker is configured), so naming a file that
  // does not exist turns the rewrite off.
  tsconfigFile: "stryker-no-tsconfig-rewrite.json",
  ignorePatterns: ["/dist", "/.tmp", "/.angular", "/uploads"],
  // No `break` threshold yet: scores are a signal for reviewing tests, not a CI gate.
  thresholds: { high: 80, low: 60, break: null },
};

/**
 * Config for packages whose unit tests use `node:test` through tsx. The TAP runner starts one
 * Node process per test file, so coverage (and therefore test selection) is per file.
 *
 * `excludeTestFiles` is for tests that read source files as text: in the sandbox they would see
 * instrumented code. Paths are relative to the package, which is Stryker's working directory.
 *
 * @param {{ mutate: string[], testFiles?: string | string[], setupImports?: string[], excludeTestFiles?: string[] }} options
 */
export function nodeTestConfig({ mutate, testFiles = "src/**/*.test.ts", setupImports = [], excludeTestFiles = [] }) {
  return {
    ...baseConfig,
    testRunner: "tap",
    // pnpm's isolated node_modules hides sibling plugins from Stryker's auto-discovery.
    plugins: ["@stryker-mutator/tap-runner"],
    tap: {
      testFiles: globSync(testFiles, { exclude: excludeTestFiles }),
      // The file must run in this process (not `node --test`, which forks) so Stryker's hook
      // sees the coverage. node:test prints TAP when asked for it.
      nodeArgs: [
        "--test-reporter=tap",
        "-r",
        "{{hookFile}}",
        "--import",
        "tsx",
        ...setupImports.flatMap((file) => ["--import", file]),
        "{{testFile}}",
      ],
      forceBail: true,
    },
    mutate,
  };
}
