# Mutation testing

Coverage says which code the tests ran; mutation testing says whether they would notice if it were
wrong. [StrykerJS](https://stryker-mutator.io/docs/stryker-js/introduction/) makes small changes
("mutants") to the source, such as `<` to `<=`, `&&` to `||`, a string to `""` or a block emptied,
and reruns the tests that cover each one. A mutant the tests fail on is **killed**. One they still
pass on **survived**, which means no test pins that behaviour down.

## Running it

```bash
pnpm test:mutation api apps/api/src/lib/card-summary.ts     # one file
pnpm test:mutation web apps/web/src/app/core/analytics      # a directory
pnpm test:mutation api --since origin/main                  # source changed on this branch
pnpm test:mutation sdk                                      # a whole package
pnpm test:mutation api --integration apps/api/src/modules/scratchpad \
  --tests apps/api/src/modules/scratchpad/routes.itest.ts   # against integration tests
```

The first argument is the package: `api`, `web`, `mcp`, `cli` or `sdk`. Paths may start at the
repo root or the package. `--since <ref>` mutates the package's source files that differ from that
ref, including uncommitted and untracked ones. Options after the files go to `stryker run`, for
example `--concurrency 4`, `--incremental` or `--logLevel debug`. Every package runs at most 6
test processes at once (one fewer than the core count on smaller machines); `--concurrency`
overrides that.

Each run writes `<package>/reports/mutation/index.html` (open it in a browser) and `mutation.json`.
Both are git-ignored. Sandboxes live in `.stryker-tmp/` at the repo root and are removed after a
successful run. A failed run leaves its sandbox there for debugging.

Use it on the code you are changing, and before trusting a test you are about to delete. A whole
package takes a long time (see [Cost](#cost)).

## Reading the report

- **Survived**: the tests passed with the mutant in place. Either add an assertion that fails for
  it, or decide the mutant is equivalent (no observable difference, such as reordering
  independent statements) and leave it.
- **No coverage**: no test in the run executed this code. For the API, try an
  [integration run](#api-integration-tests); E2E tests are never used (see [Scope](#scope)).
- **Timeout**: the mutant made a test hang, usually an infinite loop. This counts as killed.
- **Runtime error**: the mutant crashed a test file before any test reported, usually while it
  was being imported. It is left out of the score; the tests did notice it.
- **Ignored**: excluded on purpose (see below).

The score is killed and timed-out mutants over all valid ones. "Covered" leaves out the
no-coverage ones, so it rates the tests that exist. For the Node packages, coverage is recorded per
test file, so code that only runs when a test file imports it (module-level constants, schemas)
counts as covered even if no test exercises it. There is no pass/fail threshold yet. Treat
surviving mutants as review prompts, not as a target to chase.

To accept a specific surviving mutant, put a comment with the reason above the line:

```ts
// Stryker disable next-line all: the order of these two writes is not observable
```

## Scope

By default, mutants are tested against each package's unit tests:

| Package             | Tests              | Runner                                                 |
| ------------------- | ------------------ | ------------------------------------------------------ |
| `api`               | `src/**/*.test.ts` | TAP runner over `node:test`, one process per test file |
| `mcp`, `cli`, `sdk` | `src/**/*.test.ts` | TAP runner over `node:test`                            |
| `web`               | `src/**/*.spec.ts` | Vitest runner over the Angular-compiled test bundles   |

Not included:

- API integration tests (`*.itest.ts`), unless you pass `--integration` (see
  [API integration tests](#api-integration-tests)). Much of the API's route behaviour is only
  covered there, so expect low unit-test scores for route modules.
- MCP integration tests, which need the API running.
- The E2E suite, which needs the whole stack running per mutant.
- The CLI and SDK packaging tests (`test/*.test.mjs`), which check the published bundle rather
  than behaviour.
- Translation catalogues, `$localize` copy, the generated OpenAPI document, test helpers and
  scripts. Blanking copy tests wording rather than behaviour.

## API integration tests

`pnpm test:mutation api --integration [files]` tests mutants against `apps/api/src/**/*.itest.ts`
instead of the unit tests, using `apps/api/stryker.integration.config.mjs`. `--tests <file|dir|glob>`
(repeatable) limits which integration test files run; a directory means its `*.itest.ts` files.

The wrapper starts the Postgres and Valkey containers from `docker-compose.test.yml`, migrates the
template database, creates `kanera_test_mutation_1` to `_15`, and removes the containers and their
volumes when Stryker exits. It shares those containers with `pnpm test:api:integration`, so don't
run both at once.

Every itest truncates all tables and flushes Valkey before each test, so concurrent test processes
must not share either. `apps/api/stryker/integration-slot.mjs` runs first in each test process and
claims a free slot by taking a Postgres advisory lock that it holds until the process exits,
however it exits. Slot _n_ uses database `kanera_test_mutation_n` and Valkey database _n_, which
caps concurrency at 15. Each process's pool is limited to 5 connections to stay under Postgres's
connection limit.

Concurrency is capped at 6, as for every package. Each test process boots the whole API, so running more at once slows
every run down, and a run that exceeds Stryker's timeout is reported as **Timeout**, which counts
as killed. On a 16-core machine, 15 at once turned 36 surviving mutants into timeouts. If a report
shows many timeouts, rerun with a lower `--concurrency` before trusting the score.

Reports go to `apps/api/reports/mutation-integration/`, separate from the unit-test run.

Pass every integration test file that exercises the code, not just the one next to it: find them
with `grep -rl <module> apps/api/src --include=*.itest.ts`. With only `scratchpad/routes.itest.ts`,
checks that `cards/agent-files.itest.ts` covers through the public API were reported as surviving.

Stryker copies only `apps/api` into its sandbox, so a test that imports another app's source by
relative path cannot run there. `modules/integrations/mcp-events.itest.ts` imports `apps/mcp` this
way: leave it out, or the first pass fails with `ERR_MODULE_NOT_FOUND`.

An integration run uses the same test containers as `pnpm test:api:integration`, and either one
removes them when it finishes. Don't run both at once: mutants tested after the containers go
away are reported as runtime errors, not as survivors or kills.

Always pass `--tests` for a focused run. Stryker's first pass runs every selected test file one
after another to find out what each covers; for the whole integration suite that is about 13
minutes before any mutant runs.

## How the web run works

The Angular unit-test builder compiles specs with esbuild before Vitest sees them, so Stryker's
Vitest runner cannot drive `ng test` directly. Instead, `apps/web/stryker/build-test-bundles.mjs`
runs as Stryker's build command inside the sandbox. It compiles the instrumented sources once,
using the builder's `dumpVirtualFiles` option, with `NG_BUILD_TYPE_CHECK=0` because mutants change
inferred types. `apps/web/stryker/vitest.config.mts` then runs those bundles with the same Vitest
settings the builder uses, loading each bundle under its spec's source path so reports and
`--incremental` refer to the real spec files. Every mutant is compiled in, and each one is
switched on at runtime.

`apps/web/stryker/angular-ignorer.mjs` skips code the Angular compiler reads statically: decorator
metadata, signal `input()`/`viewChild()`-style field initializers, and top-level `*_STYLES`
constants used in `styles: [...]`. Mutating these breaks the compile. If an Angular upgrade or a
new pattern makes the mutation build fail with a "could not be determined statically" error,
extend that ignorer.

`dumpVirtualFiles` is an undocumented builder option. If an Angular upgrade removes it, the web
mutation build will fail before any mutant runs.

## Cost

A run takes the build time plus roughly _covered mutants × covering test time ÷ cores_. On a
16-core machine:

| Run                                   | Mutants | Time                   | Score (total / covered) |
| ------------------------------------- | ------: | ---------------------- | ----------------------- |
| `sdk` (whole package, concurrency 4)  |     935 | 1 min                  | 35% / 71%               |
| `web src/app/core`                    |   8,974 | 17 min                 | 35% / 53%               |
| `mcp src/relative-dates.ts`           |     572 | 11 min (concurrency 4) | 73%                     |
| `api` (whole package)                 |  59,665 | 66 min                 | 11% / 58%               |
| `api --integration` scratchpad module |     340 | 20 min                 | 68% / 74%               |

The whole-API total is low because most route and service code is only exercised by integration
tests, which the default run does not use; 48k of its 60k mutants have no unit-test coverage. The
scratchpad module shows the difference: its unit tests reach 20 of its 340 mutants, while the four
integration test files that use it reach 312 and kill 74% of them. A whole-web run (85k mutants) was not
timed; mutate a folder or `--since` instead.

The Node packages select tests per file: a mutant reruns every test file that loads its module,
not just the tests that call the mutated function. A module imported by a slow test file, such as
the MCP server contract test, is therefore slower to mutate.

`--incremental` reuses results from the previous run's `stryker-incremental.json`
for mutants whose code and tests are unchanged. It helps when repeating a run on the same package.
Use `--force` to ignore it.
