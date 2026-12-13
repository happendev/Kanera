# Kanera

`CLAUDE.md` imports this file. Edit guidance here. Run commands from the repo root.
Before working in an area, read its [API](apps/api/AGENTS.md), [web](apps/web/AGENTS.md)
or [E2E](e2e/README.md) guide.

## Boundaries

- Never verify against production. The Kanera connector may target `board.kanera.app`.
  Use it only for requested real-data work.
- Never edit committed migrations, modify `.env` files containing real secrets, commit
  credentials or force-push shared branches.
- Ask before adding a dependency, top-level package or realtime event family.
- Keep changes small and consistent with the architecture. Fix demonstrated problems directly.
  Before expanding scope for speculative failures, explain the risk, likelihood and maintenance
  and implementation costs, then get approval.

## Product rules

Comment where code relies on these rules. Explain non-obvious decisions about access,
realtime delivery, notification suppression, automation side effects, coalescing and ordering.

- Organisations (clients) contain workspaces, boards belong to workspaces, and cards belong
  to boards. All boards in a workspace share lists and custom fields.
- Board access requires `board_members` for ordinary users, including cross-organisation guests.
  Workspace membership alone is insufficient. Workspace and organisation admins get pinned
  board memberships. Organisation owners and admins also have an explicit access override.
- Email is globally unique. Users can join multiple organisations via `client_members`.
  Keep `users.clientId` as the original storage/media anchor. `activeClientId` selects the default organisation.
- Onboard when `me.hasWorkspace === false`. Use `users.locale` for web, email and push.
- Billing, plans and tier limits apply only with `KANERA_DEPLOYMENT_MODE=hosted`.
  Check which deployment modes your change affects.

## Cross-cutting changes

- Change contracts in `@kanera/shared` first (`/schema`, `/dto`, `/events`) and update both
  server and client together. After schema edits run `pnpm db:generate` and apply new
  migrations locally with `pnpm db:migrate:local`.
- Translate all user-facing text into every supported locale. For web copy run
  `pnpm i18n:extract` and follow the [translation guide](apps/web/src/locale/README.md).
  Server translations live in `apps/api/src/lib/i18n/`. Check changed emails with `pnpm email:preview`.
- For API environment variables update `apps/api/src/env.ts`, `docker-compose.yml`,
  `.env.full.example`, `.env.example` if required, `DEPLOY.md` and `DOKPLOY_DEPLOY.md`.
  Compose only forwards listed variables.
- Record substantial user-visible changes and fixes in `CHANGELOG.md`. For notable changes
  also update `release-notes/unreleased.md` per the [release guide](release-notes/README.md)
  and run `pnpm release-notes:check`.
- Before every MCP release, update and deploy Kanera-site per the [MCP release guide](docs/mcp-release.md).

## Verification

- Run `pnpm lint` and focused tests. Fix errors, minimise warnings and remove unused code
  and dependencies flagged by Knip. Report commands, failures and skipped checks.
- Prefer E2E for features and require it for realtime changes. Only E2E exercises real
  cross-process Valkey delivery. Report the reproduction command and `e2e/artifacts/` path.
- Add isolated tests only for concrete failures E2E cannot reliably catch. Before removing
  one, identify the failure it catches and confirm E2E covers it.
- Run `pnpm test:mutation <api|web|mcp|cli|sdk> <files>` on changed code.
  For API routes add `--integration --tests <itest>`. See [mutation testing](docs/mutation-testing.md).

Use bare spec filenames for web tests. Never pass `*.itest.ts` to `pnpm test:api`.
Only the integration runner starts test Postgres.

```bash
pnpm test:api:integration -- apps/api/src/modules/cards/routes.itest.ts
pnpm --filter @kanera/web test -- card-actions-menu.popover.spec.ts
pnpm test:e2e
```

### Visible changes

Exercise the running app in a real browser even when E2E passes. Capture desktop and phone
screenshots. Restore toggles and delete test data you created.

- Check for running servers first. Start missing services with `pnpm dev:db` and `pnpm dev`
  (API 3000, worker, web 4200). For MCP, CLI or SDK writes run `pnpm dev:public-api`
  (3001) and ensure the worker is running for user-scoped realtime.
- Sign in at `/login` as a seed user such as `priya@kanera.test` (Development Team admin).
  Find `DEV_SEED_SHARED_PASSWORD` in `apps/api/src/scripts/seed-data.ts`.
  Local API `POST /auth/login` returns an `accessToken` for setup and cleanup.

## Assigned Kanera cards

When asked to carry out a specific card, follow the connector instructions for the run,
active list, progress updates and outcome comment. Open the comment in plain language for
non-developers. Move the card according to the board's workflow and actual outcome.
If the destination is unclear, leave it in place and ask. Never infer it from list name or position alone.
