// Compiles the Angular unit-test bundles that stryker/vitest.config.mts runs. Stryker calls this
// as its buildCommand inside the sandbox, after writing the instrumented sources, so the bundles
// carry every mutant and each one is switched on at runtime. See docs/mutation-testing.md.
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Stryker links node_modules into the sandbox only after the build command has run, but
// the Angular build needs it now. stryker.config.mjs exports the real apps/web path.
const sourceDir = process.env.KANERA_STRYKER_WEB_DIR;
if (sourceDir && !existsSync("node_modules")) {
  symlinkSync(join(sourceDir, "node_modules"), "node_modules", "junction");
}

// Remove bundles from an earlier build so stale chunks can never be picked up.
for (const dir of globSync(".angular/cache/*/web/unit-test/output-files")) {
  rmSync(dir, { recursive: true, force: true });
}

// Same generated inputs that scripts/test.mjs prepares before `ng test`.
execFileSync(process.execPath, ["scripts/write-build-info.mjs"], { stdio: "inherit" });
execFileSync(process.execPath, ["scripts/generate-tabler-webfont-css.mjs"], { stdio: "inherit" });

// The Angular unit-test builder only exposes its compiled bundles through the (hidden)
// dumpVirtualFiles option. A test-name filter that matches nothing skips every test, so this
// costs one compile instead of a full suite run.
execFileSync(
  join("node_modules", ".bin", "ng"),
  [
    "test",
    "--no-watch",
    "--no-progress",
    "--dump-virtual-files",
    "--filter",
    "^stryker-build-only$",
  ],
  {
    stdio: "inherit",
    shell: process.platform === "win32",
    // Mutants change inferred types (`[]` becomes `["Stryker was here"]`, an object becomes `{}`),
    // which template type-checking rejects. Stryker already marks instrumented files @ts-nocheck;
    // this does the same for templates. The normal `pnpm test` build still type-checks everything.
    env: { ...process.env, NG_BUILD_TYPE_CHECK: "0" },
  },
);

// Record which spec source each bundle was compiled from (its source map lists it), so Vitest can
// run the bundles under their source paths. Stryker then reports tests against real spec files,
// which is also what `--incremental` compares between runs.
const [outputDir] = globSync(".angular/cache/*/web/unit-test/output-files");
const specs = {};
for (const map of outputDir ? globSync("spec-*.js.map", { cwd: outputDir }) : []) {
  const { sources } = JSON.parse(readFileSync(join(outputDir, map), "utf8"));
  const spec = sources.find((source) => /\.spec\.ts$/.test(source));
  if (spec) specs[spec] = map.slice(0, -".map".length);
}
if (Object.keys(specs).length === 0) {
  throw new Error("The Angular unit-test build produced no spec bundles.");
}
writeFileSync(join(outputDir, "stryker-specs.json"), `${JSON.stringify(specs, null, 2)}\n`);
