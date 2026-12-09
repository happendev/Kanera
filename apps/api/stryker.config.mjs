// Mutation testing for the API unit tests (*.test.ts). See docs/mutation-testing.md.
import { nodeTestConfig } from "../../scripts/mutation/stryker-base.mjs";

export default nodeTestConfig({
  setupImports: ["./src/test/setup.ts"],
  // Greps the source for thrown messages, which instrumentation rewrites.
  excludeTestFiles: ["src/lib/i18n/errors/catalog.test.ts"],
  mutate: [
    "src/**/*.ts",
    "!src/**/*.{test,itest}.ts",
    "!src/test/**",
    "!src/scripts/**",
    // Translation catalogues and the generated OpenAPI document are data, not behaviour.
    "!src/lib/i18n/errors/!(translate).ts",
    "!src/lib/i18n/messages/!(index).ts",
    "!src/docs/public-openapi.ts",
  ],
});
