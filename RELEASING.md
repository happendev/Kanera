# Releasing Kanera

This document covers cutting a workspace release and publishing Kanera's agent-facing surfaces:
the hosted MCP server, `@kanera/cli`, `@kanera/sdk`, MCP Registry metadata, the OpenAI and Antigravity
plugins, the published Claude connector, and the public skill/discovery files on Kanera-site. Deploying the
hosted application itself is documented in [DEPLOY.md](DEPLOY.md).

## What ships where

| Artefact | Registry | Version | Workflow |
| -------- | -------- | ------- | -------- |
| `@kanera/cli` | npm | independent; published by workspace releases | `publish-npm.yml` |
| `@kanera/sdk` | npm | workspace version (`vX.Y.Z` tags) | `publish-npm.yml` |
| Self-host images and standalone `docker-compose.yml` | GHCR (`ghcr.io/happendev/kanera-*`) and GitHub release assets | workspace version (`vX.Y.Z` tags) | `publish-images.yml` |
| MCP server metadata | MCP registry | independent (`mcp-vX.Y.Z` tags) | `publish-mcp.yml` |
| OpenAI Kanera plugin | OpenAI universal Plugins Directory | MCP version (`mcp-vX.Y.Z` tags) | manual review and publish through the OpenAI plugin portal |
| Antigravity Kanera plugin | Google Antigravity Marketplace | independent | partner intake form and Google review |
| Kanera Agent Skill | GitHub and `www.kanera.app` | source snapshot | merge this repo, then deploy Kanera-site |
| Published Claude connector | Claude connector directory | live MCP server | deploy MCP; update the directory listing only when its public metadata or connection changes |
| Kanera docs and agent discovery | `www.kanera.app` | site commit | build and deploy the sibling Kanera-site repository |
| Release notes and public changelog | `release-notes/` here, `www.kanera.app/changelog` | workspace version | `pnpm release`, then `npm run changelog:sync` in Kanera-site |

## Self-host image security checks

`publish-images.yml` scans each freshly built amd64 and arm64 image by its exact digest before
creating release tags or attaching installer assets. Trivy reports all severities, including
findings without fixes, in the `security-*` workflow artifacts. These reports are informational;
a vulnerability's presence or an upstream package fix alone does not block publication.

The release gate runs the exact same `scripts/scan-image-updates.py` command as weekly
`image-scan.yml`: it blocks only when a newer compatible stable image tag removes high/critical
findings from a pinned image. Compatibility follows the weekly same-major, same-flavour and
stable-branch rules. Findings that remain in the newest compatible image do not block releases.
Registry or scanner failures still fail the workflow because coverage could not be established.

The workflow also scans the official PostgreSQL, Valkey and optional Caddy pins on both
architectures and retains `security-official-services`. Review those reports alongside the built
image reports; a green workflow does **not** mean zero known CVEs. The upgrade gate checks the
repository's image pins, not npm dependency updates or independently patched packages.

Runtime images install available Alpine package fixes during builds. The release workflow bypasses
the runtime-stage cache so same-tag base images still receive new package fixes. For local rebuilds,
use `docker buildx build --pull --no-cache-filter runtime` (or `docker compose build --pull --no-cache`)
when rechecking after new security updates. Record the scanner/database version, image digests, architecture and remaining
findings. See [the installer security review](docs/self-host-security.md) for the current baseline.

## Release order

For a change that touches agent routing, the CLI, or public setup guidance, release in this order:

1. Merge the Kanera and Kanera-site changes to each repository's `main` branch.
2. Deploy Kanera so `https://mcp.kanera.app/mcp` serves the new tool catalog and server
   instructions.
3. Deploy Kanera-site so its docs, setup prompt, Agent Skill, and discovery manifests are live.
4. Publish new npm versions when `@kanera/cli` or `@kanera/sdk` changed.
5. Publish a new MCP Registry version only when `apps/mcp/server.json` changed. Bump
   `apps/mcp/package.json`, `apps/mcp/server.json`, and
   `integrations/plugins/kanera/.codex-plugin/plugin.json` to the same version as part of that
   release.
6. Scan, submit, and publish the OpenAI plugin when its MCP metadata or bundled skill changed.
7. Verify the published Claude connector against the deployed server. Its listing does not need a
   new submission for an implementation-only MCP deployment.

The GitHub repository secrets currently required by the automated workflows are `NPM_TOKEN`,
`MCP_PRIVATE_KEY`, and `GITLEAKS_LICENSE`. Image publishing uses the built-in `GITHUB_TOKEN`.

The CLI versions independently: bump `apps/cli/package.json` explicitly before a workspace
release when shipping CLI changes, and optionally add a `cli-vX.Y.Z` GitHub release to document
them. The workspace release publishes the CLI version in that manifest alongside the SDK; a
CLI tag alone does not trigger npm publishing.

The workspace release script deliberately leaves `apps/cli/package.json`, `apps/mcp/package.json`, `apps/mcp/server.json`,
and `integrations/plugins/kanera/.codex-plugin/plugin.json` unchanged. MCP releases bump all three
together and use their own `mcp-vX.Y.Z` tag; a CLI or SDK release must not bump them.

The CLI bundles the `@kanera/mcp` tool layer with esbuild at build time, so the published tarball
has **zero runtime dependencies**. The SDK is compiled with `tsc` to plain ESM plus type
declarations and also has no runtime dependencies.

The CLI is licensed **Elastic-2.0**, matching the repository. Its bundle contains third-party
MIT/Apache-2.0/BSD/ISC code, so its build generates `dist/THIRD_PARTY_NOTICES.md` from the bundle's
metafile — every bundled package's license text ships with the executable, and the package test
fails if it goes missing.

The SDK is licensed **MIT** (`packages/sdk/LICENSE`) so that embedding it in an integrator's
application passes open-source-only dependency policies and license scanners; the server remains
Elastic-2.0, which is where the managed-service protection lives. The SDK bundles nothing, so its
own LICENSE — which npm includes in the tarball automatically — is sufficient. Both package suites (`pnpm test:cli`,
`pnpm test:sdk`) pack the real tarball and verify a clean `npm install` of it, so a broken publish
fails in CI rather than on an integrator's machine.

## Cutting a release

Every release needs release notes. Keep `release-notes/unreleased.md` (and any screenshots in
`release-notes/media/unreleased/`) up to date as work lands, following
[release-notes/README.md](release-notes/README.md), and check it with `pnpm release-notes:check`.
Those notes become the GitHub release description and the public changelog at
<https://www.kanera.app/changelog>; `CHANGELOG.md` remains the full technical record.

Releases run from `main` with a clean tree:

```bash
pnpm release
```

The script:

1. Refuses to start unless `release-notes/unreleased.md` exists and is valid.
2. Prompts for major/minor/patch (or a manual version).
3. Rewrites the version in the app, SDK, and shared workspace manifests **and** the `SDK_VERSION` User-Agent constant
   in `packages/sdk/src/client.ts` — that constant is hardcoded because the SDK also runs on
   browsers and Workers, and the SDK package test fails if it ever drifts from `package.json`.
4. Publishes the draft as `release-notes/<version>.md` with today's date, moving its screenshots
   to `release-notes/media/<version>/`.
5. Runs `pnpm install --lockfile-only`, `pnpm lint`, and `pnpm test`, rolling everything back on
   failure.
6. Commits, and optionally creates the annotated `vX.Y.Z` tag.

Then push and create the GitHub release:

```bash
git push origin main
git push origin vX.Y.Z
node scripts/release-notes.mjs github X.Y.Z > /tmp/kanera-vX.Y.Z.md
gh release create vX.Y.Z --title "Kanera vX.Y.Z" --notes-file /tmp/kanera-vX.Y.Z.md --verify-tag
```

The description's screenshots load from the pushed tag, so push the tag first. Then publish the
changelog: in Kanera-site run `npm run changelog:sync`, commit the generated changes, and deploy.
Start the next release with a fresh `release-notes/unreleased.md`.

Publishing the release starts `publish-images.yml`, which builds `kanera-api`, `kanera-web`,
`kanera-mcp`, and `kanera-db-backup` for amd64 and arm64, tags them `X.Y.Z`, `X.Y`, and `X`, and
attaches `docker-compose.yml`, `docker-compose.https.yml`, `install.sh`, `env.example`, and
`env.full.example` to the release. Self-hosters install and update from those assets, so check that
all five are attached before announcing the release. Rerun it for an existing tag from the Actions
tab (workflow_dispatch with the tag).

Self-hosted install and update instructions download from `releases/latest/download/...`, so the
newest `vX.Y.Z` release must keep GitHub's **Latest** badge. `publish-images.yml` claims it for the
highest workspace tag, but a CLI or MCP release created afterwards would take it back and break those
links. Create `cli-vX.Y.Z` and `mcp-vX.Y.Z` releases with `--latest=false`:

```bash
gh release create mcp-vX.Y.Z --title "MCP vX.Y.Z" --generate-notes --verify-tag --latest=false
```

Write release notes for operators as well as users: a self-hosted deployment can jump several
releases at once, so call out any new required setting, one-time reconnect, or manual step under the
release that introduces it.

One-time setup: after the first run, set each of the four GHCR packages to **Public** under the
organisation's Packages settings and link it to this repository. New GHCR packages start private, so
anonymous `docker compose pull` fails until then.

## Publishing to npm

Publishing the `vX.Y.Z` GitHub release triggers `.github/workflows/publish-npm.yml`, which:

- refuses to run when the tag does not match the `packages/sdk` manifest version (the CLI versions independently);
- runs the MCP tool-layer tests (the CLI embeds that layer), then publishes `@kanera/sdk` and
  `@kanera/cli` — each package's `prepublishOnly` reruns its own build-pack-install suite;
- publishes with npm **provenance**, and skips any version that is already on the registry, so a
  partially failed run can simply be re-run.

It can also be started by hand from the Actions tab (`workflow_dispatch`), including with the
`dry-run` input to validate everything without publishing.

### One-time setup

1. Create the `kanera` organisation on npmjs.com (both packages are scoped `@kanera/...` and
   published with `--access public`).
2. Create a granular npm access token with **read and write** permission for the `@kanera` scope
   and store it as the `NPM_TOKEN` repository secret.
3. Provenance requires nothing extra beyond the workflow's `id-token: write` permission, but the
   repository must be public for the attestation link to resolve.

### Manual publish (fallback)

```bash
pnpm --filter @kanera/sdk publish --access public
pnpm --filter @kanera/cli publish --access public
```

`prepublishOnly` runs each package's full test suite, including the packed-tarball install check.
Use `pnpm publish`, not `npm publish`: pnpm rewrites the `workspace:*` ranges in the manifest it
uploads.

## Publishing MCP registry metadata

MCP metadata versions independently from workspace releases. Before tagging, bump
`apps/mcp/package.json`, `apps/mcp/server.json`, and
`integrations/plugins/kanera/.codex-plugin/plugin.json` to the same version. Tag `mcp-vX.Y.Z`
releases, or run `publish-mcp.yml` manually; it needs the `MCP_PRIVATE_KEY` repository secret. See
that workflow for details. `pnpm test:integrations` rejects version drift between the MCP Registry
metadata and the Codex plugin manifest.

## Publishing the OpenAI Kanera plugin

`integrations/plugins/kanera` is the source package for the installed Kanera plugin. It references
the registered Kanera app and bundles the canonical Kanera skill, so app tools and routing guidance
arrive together. `pnpm test:integrations` prevents the bundled skill from drifting from
`integrations/skills/kanera`. The plugin manifest tracks the MCP release version so installed
clients can correlate its bundled guidance with the server catalog. A skill-only plugin submission
does not require an MCP Registry release, but the next MCP release still bumps the plugin manifest
in lockstep.

After changing the app metadata, skill, or MCP catalog:

1. Run `pnpm test:integrations` and validate `integrations/plugins/kanera` with the bundled Codex
   `plugin-creator` validator.
2. Deploy the production MCP server and confirm its OAuth flow and tool scan succeed.
3. Open `https://platform.openai.com/plugins` and create or update the **With MCP** submission.
4. Use the universal MCP URL `https://mcp.kanera.app/mcp`, select the verified publisher identity,
   complete domain verification if requested, and select **Scan Tools**.
5. Upload the final `integrations/skills/kanera` directory as the skill bundle.
6. Review the tool annotations, add realistic starter prompts, and supply at least five positive
   and three negative test cases with reviewer-ready credentials when authentication is required.
7. Complete the public listing, privacy, terms, support, availability, and release-note fields,
   then submit it for review.
8. After approval, publish it from the portal. Approval alone does not make the plugin public.
9. Install the published version and test it in a new ChatGPT conversation and a new Codex task.

The portal submission is the public release. The local plugin directory is the validated source
package used for development and review; committing it alone does not replace an installed remote
plugin or its reviewed skill snapshot.

## Publishing the Antigravity Kanera plugin

The Antigravity manifest in `integrations/plugins/kanera/.antigravity-plugin/plugin.json`
has its own version. Bump it for each Antigravity release, including changes to the shared
skill or icon.

1. Run `pnpm test:integrations` and `agy plugin validate ./integrations/plugins/kanera`.
   The Antigravity validator may warn about the OpenAI `.mcp.json` in the shared package.
   Resolve all Antigravity findings before submission.
2. Verify local installation and OAuth tool discovery against a test deployment.
3. Give Google a public, commit-pinned link to the plugin documentation and source under
   `integrations/plugins/kanera`. A company representative with authority to make Google's
   commitments should submit the [partner intake form](https://forms.gle/2EX5RFYPoJe1UgxR9).
4. Once Google approves the listing and it appears in the Marketplace, add its install link
   to Kanera's Antigravity guide. See [Google's publishing guide](https://antigravity.google/docs/build-plugins/#publish-to-the-antigravity-marketplace).

## Verifying the published Claude connector

Kanera is already published as a Claude connector, so no separate Claude Code plugin package is
required. After deploying MCP changes:

1. Find Kanera under **Customize -> Connectors** in Claude and confirm OAuth still reaches the
   Kanera consent screen.
2. Start a fresh conversation with Kanera enabled and make a read-only request using an exact card
   key. Confirm Claude uses Kanera tools rather than opening the Kanera web interface.
3. In Claude Code signed in with the same account, run `claude mcp list` and inspect `/mcp`. Add the
   remote server manually only when the published connector is not delivered to that account.
4. Update the Anthropic directory submission only when the connector's public listing,
   authentication, production URL, or declared capabilities changed.

## Publishing Kanera-site discovery

The sibling `Kanera-site` repository publishes the portable Agent Plugin manifest, MCP manifest,
digest-pinned Agent Skill, setup prompt, and client documentation.

This repository is the source of truth for the Kanera skill. Kanera-site keeps its own committed
copy under `skills/kanera`, and no test spans the two repositories, so after changing
`integrations/skills/kanera` copy it across explicitly:

```bash
cp -r integrations/skills/kanera/. ../Kanera-site/skills/kanera/
```

Then run `npm run test:agent-discovery` in Kanera-site, which regenerates the published copy and
digest under `public/` and verifies they match. Follow its `RELEASING.md`, then verify these
production URLs:

```text
https://www.kanera.app/plugin.json
https://www.kanera.app/mcp.json
https://www.kanera.app/.well-known/agent-skills/index.json
https://www.kanera.app/.well-known/agent-skills/kanera/SKILL.md
https://www.kanera.app/docs/ai-mcp
```

## Consumer requirements

- `@kanera/cli` requires Node **22+** (`npm install --global @kanera/cli`).
- `@kanera/sdk` requires Node **18+**, or any runtime with global `fetch` (Bun, Deno, Workers,
  browsers).
