export const MCP_RESOURCE_SCOPES = ["kanera:read", "kanera:write"] as const;

export type McpToolNameStyle = "underscore";

/**
 * The resource identifier for the address a host connected through. Hosts such as Google
 * Antigravity require the protected-resource metadata's `resource` to equal the URL they were
 * configured with, query included (RFC 9728 section 3.3), and otherwise never offer sign-in. So
 * the `?tool_names=underscore` address advertises itself; the API binds both forms to the plain
 * resource, so tokens and the delegation exchange are unchanged.
 */
export function mcpResourceIdentifier(resource: string, toolNames?: McpToolNameStyle) {
  if (!toolNames) return resource;
  const url = new URL(resource);
  url.searchParams.set("tool_names", toolNames);
  return url.toString();
}

export function mcpAuthorizationChallenge(resource: string, error?: "invalid_token", toolNames?: McpToolNameStyle) {
  const metadata = new URL("/.well-known/oauth-protected-resource", resource);
  // Point an underscore-address host at metadata that names that address (see mcpResourceIdentifier).
  if (toolNames) metadata.searchParams.set("tool_names", toolNames);
  // The server exposes both reads and writes; requesting only read would strand an
  // interactive connection with a valid token that cannot perform approved writes.
  return `Bearer resource_metadata="${metadata.toString()}", scope="${MCP_RESOURCE_SCOPES.join(" ")}"${error ? ', error="invalid_token", error_description="Reconnect Kanera to renew your access token"' : ""}`;
}
