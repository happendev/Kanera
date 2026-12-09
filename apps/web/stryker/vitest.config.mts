// Runs the Angular-compiled unit-test bundles (stryker/build-test-bundles.mjs) the way the
// `@angular/build:unit-test` builder does, for Stryker's Vitest runner. See docs/mutation-testing.md.
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const [outputDir] = globSync(".angular/cache/*/web/unit-test/output-files", { cwd: webRoot }).map((dir) => join(webRoot, dir));
if (!outputDir) {
  throw new Error("No Angular test bundles found. Run `node stryker/build-test-bundles.mjs` first.");
}
// Spec source path (relative to apps/web) -> its compiled bundle in outputDir.
const specs: Record<string, string> = JSON.parse(readFileSync(join(outputDir, "stryker-specs.json"), "utf8"));
const bundleFor = (id: string) => specs[relative(webRoot, id).replaceAll("\\", "/")];

// Vitest loads each spec under its source path, so test results name the real spec file, but
// the module's code is the Angular bundle. Its `./chunk-*.js` imports resolve in outputDir.
const angularBundles: Plugin = {
  name: "kanera:angular-test-bundles",
  enforce: "pre",
  resolveId(id, importer) {
    if (importer && bundleFor(importer) && id.startsWith("./")) return join(outputDir, id);
    return undefined;
  },
  load(id) {
    const bundle = bundleFor(id);
    return bundle ? readFileSync(join(outputDir, bundle), "utf8") : undefined;
  },
};

// The setup files the builder runs before every spec, in its order.
const setupFiles = ["polyfills.js", "init-compiler.js", "init-testbed.js", "vitest-mock-patch.js", "setup-test-setup.js"]
  .map((file) => join(outputDir, file));

export default defineConfig({
  root: webRoot,
  plugins: [angularBundles],
  resolve: {
    mainFields: ["es2020", "module", "main"],
    conditions: ["es2015", "es2020", "module"],
  },
  test: {
    include: Object.keys(specs),
    setupFiles,
    sequence: { setupFiles: "list" },
    globals: true,
    isolate: false,
    environment: "jsdom",
  },
});
