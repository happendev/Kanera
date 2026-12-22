# MCP release documentation

Every MCP release must update Kanera-site in the same release process.

1. In Kanera-site, run `npm run docs:mcp-sync` against the release checkout (`KANERA_PRODUCT_REPO`
   overrides `../Kanera`). This regenerates the tool inventory, server card, portable plugin version,
   and discovery catalog.
2. Review the MCP guides for changed behavior and regenerate translations with `npm run i18n:generate`.
3. Run `npm run docs:mcp-check`, `npm run i18n:check`, and `npm run test:agent-discovery`.
4. Commit and merge the site changes to Kanera-site `main`. Push the same reviewed commit to
   Kanera-site `production` to trigger deployment. Deploy the MCP service alongside the site.
   Publish the `mcp-vX.Y.Z` registry release after the deployed site serves the matching metadata
   and inventory.

Publishing checks the public deployed metadata and inventory against the release source
(`node scripts/check-mcp-site.mjs` in Kanera; `KANERA_SITE_URL` supports local verification). Site CI
also checks committed metadata against the product source.
