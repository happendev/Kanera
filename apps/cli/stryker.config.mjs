// Mutation testing for the CLI unit tests. See docs/mutation-testing.md.
import { nodeTestConfig } from "../../scripts/mutation/stryker-base.mjs";

export default nodeTestConfig({
  mutate: ["src/**/*.ts", "!src/**/*.{test,itest,typecheck}.ts"],
});
