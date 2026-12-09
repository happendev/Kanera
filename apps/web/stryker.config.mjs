// Mutation testing for the Angular unit tests. See docs/mutation-testing.md.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { baseConfig } from "../../scripts/mutation/stryker-base.mjs";

// Read by stryker/build-test-bundles.mjs, which inherits Stryker's environment.
process.env.KANERA_STRYKER_WEB_DIR = dirname(fileURLToPath(import.meta.url));

export default {
  ...baseConfig,
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner", "./stryker/angular-ignorer.mjs"],
  ignorers: ["angular"],
  vitest: {
    configFile: "stryker/vitest.config.mts",
    // Specs run as Angular-compiled bundles, so Vite's module graph cannot map them back to sources.
    related: false,
  },
  // `ng test` compiles the instrumented sandbox once; every mutant is then switched on at runtime.
  buildCommand: "node stryker/build-test-bundles.mjs",
  // The build command links node_modules itself; Stryker would only do so after the build.
  symlinkNodeModules: false,
  mutate: [
    "src/**/*.ts",
    "!src/**/*.spec.ts",
    "!src/test/**",
    "!src/test-setup.ts",
    "!src/main.ts",
    "!src/environments/**",
    "!src/**/*.generated.ts",
  ],
};
