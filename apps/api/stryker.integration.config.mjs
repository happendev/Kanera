// StrykerJS config for mutating the API against its integration tests (*.itest.ts). Run it with
// `pnpm test:mutation api --integration`, which starts the test Postgres and Valkey and creates a
// database per concurrent test process; see docs/mutation-testing.md.
import { availableParallelism } from "node:os";
import { nodeTestConfig } from "../../scripts/mutation/stryker-base.mjs";
import unitConfig from "./stryker.config.mjs";

const config = nodeTestConfig({
  mutate: unitConfig.mutate,
  testFiles: process.env.KANERA_MUTATION_TESTS?.split(",") ?? "src/**/*.itest.ts",
  setupImports: ["./stryker/integration-slot.mjs", "./src/test/setup.integration.ts"],
});

export default {
  ...config,
  // Each test process boots the whole API and truncates every table before each test. At 15
  // processes on a 16-core machine, runs slowed past the timeout and surviving mutants were
  // reported as timeouts (counted as killed); 6 gave the same results as running them alone.
  // --concurrency overrides this, up to the 15 slots in stryker/integration-slot.mjs.
  concurrency: Math.min(6, Math.max(availableParallelism() - 1, 1)),
  // Stryker allows each mutant the dry run's time × 1.5 plus this. The dry run runs test files
  // alone, while mutants run several at once against one Postgres, so allow more than the 5 s
  // default or slow-but-passing runs are reported as timeouts, which count as kills.
  timeoutMS: 30_000,
  // Separate from the unit-test run's reports so neither overwrites the other's incremental file.
  htmlReporter: { fileName: "reports/mutation-integration/index.html" },
  jsonReporter: { fileName: "reports/mutation-integration/mutation.json" },
  incrementalFile: "reports/mutation-integration/stryker-incremental.json",
};
