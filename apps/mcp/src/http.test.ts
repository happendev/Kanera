import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type IncomingMessage } from "node:http";
import { connect } from "node:net";
import { createMcpHttpHandler, McpTokenExchangeError, mcpAuthorizationChallenge, mcpClientIp, mcpRequestPathname } from "./http.js";
import { env } from "./env.js";
import { mcpAuthFailures } from "./metrics.js";

void test("MCP OAuth challenge requests both read and write resource scopes", () => {
  assert.equal(
    mcpAuthorizationChallenge("https://mcp.kanera.example/mcp"),
    'Bearer resource_metadata="https://mcp.kanera.example/.well-known/oauth-protected-resource", scope="kanera:read kanera:write"',
  );
  assert.match(mcpAuthorizationChallenge("https://mcp.kanera.example/mcp", "invalid_token"), /error="invalid_token"/u);
  assert.match(
    mcpAuthorizationChallenge("https://mcp.kanera.example/mcp", undefined, "underscore"),
    /resource_metadata="https:\/\/mcp\.kanera\.example\/\.well-known\/oauth-protected-resource\?tool_names=underscore"/u,
  );
});

void test("MCP trusts CF-Connecting-IP only from a Cloudflare peer", () => {
  const request = (remoteAddress: string) => ({
    headers: { "cf-connecting-ip": "203.0.113.10", "x-forwarded-for": "198.51.100.30" },
    socket: { remoteAddress },
  }) as unknown as IncomingMessage;

  assert.equal(mcpClientIp(request("173.245.48.5"), true), "203.0.113.10");
  assert.equal(mcpClientIp(request("192.0.2.20"), true), "198.51.100.30");
});

void test("MCP with a trusted hop count ignores X-Forwarded-For entries the client wrote itself", () => {
  const request = (forwardedFor: string | undefined) => ({
    headers: forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor },
    socket: { remoteAddress: "10.0.0.2" },
  }) as unknown as IncomingMessage;

  // An appending proxy keeps whatever the client sent on the left; only its own entry counts.
  assert.equal(mcpClientIp(request("203.0.113.66, 198.51.100.30"), 1), "198.51.100.30");
  assert.equal(mcpClientIp(request("203.0.113.66, 198.51.100.30, 10.0.0.9"), 2), "198.51.100.30");
  // Fewer entries than trusted hops: the furthest address there is, as Fastify resolves it.
  assert.equal(mcpClientIp(request("198.51.100.30"), 2), "198.51.100.30");
  assert.equal(mcpClientIp(request(undefined), 1), "10.0.0.2");
  assert.equal(mcpClientIp(request("203.0.113.66, 198.51.100.30"), false), "10.0.0.2");
});

async function withHttpServer(
  callback: (baseUrl: string) => Promise<void>,
  options: Parameters<typeof createMcpHttpHandler>[0] = {},
) {
  const server = createServer(createMcpHttpHandler(options));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

void test("HTTP MCP endpoint rejects missing and malformed API key authorization", async () => {
  const originalResource = env.MCP_SERVER_PUBLIC_URL;
  try {
    await withHttpServer(async (baseUrl) => {
      for (const publicUrl of [undefined, "https://mcp.kanera.test/mcp"]) {
        env.MCP_SERVER_PUBLIC_URL = publicUrl;
        for (const authorization of [undefined, "Basic abc", "Bearer wrong", "Bearer kanera_"]) {
          const response = await fetch(`${baseUrl}/mcp`, {
            method: "POST",
            headers: authorization ? { authorization } : undefined,
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
          });
          assert.equal(response.status, 401);
          assert.deepEqual(await response.json(), { error: "missing or invalid Kanera bearer token" });
          const challenge = response.headers.get("www-authenticate");
          if (!publicUrl) {
            // Without a public URL there is no resource to name, so no challenge is advertised.
            assert.equal(challenge, null);
          } else {
            assert.equal(
              challenge,
              mcpAuthorizationChallenge(publicUrl, authorization ? "invalid_token" : undefined),
              "a missing token asks for sign-in; a malformed one is an invalid token",
            );
          }
        }
      }
    });
  } finally {
    env.MCP_SERVER_PUBLIC_URL = originalResource;
  }
});

void test("HTTP handler publishes OAuth protected-resource metadata", async () => {
  await withHttpServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
    assert.equal(response.status, 200);
    const metadata = await response.json() as { authorization_servers: string[]; scopes_supported: string[] };
    assert.deepEqual(metadata.authorization_servers, ["http://localhost:3001"]);
    assert.ok(metadata.scopes_supported.includes("kanera:write"));
    assert.equal(metadata.scopes_supported.includes("offline_access"), false);
    const pathMetadata = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(pathMetadata.status, 200);
    assert.equal((await pathMetadata.json() as { resource: string }).resource, `${baseUrl}/mcp`);
  });
});

void test("HTTP OAuth metadata names the underscore address it was requested for", async () => {
  // Antigravity offers sign-in only when the metadata's resource equals its configured URL.
  await withHttpServer(async (baseUrl) => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const response = await fetch(`${baseUrl}${path}?tool_names=underscore`);
      assert.equal(response.status, 200);
      assert.equal((await response.json() as { resource: string }).resource, `${baseUrl}/mcp?tool_names=underscore`);
    }
  });
});

void test("HTTP 401 challenges on the underscore address point at metadata naming that address", async () => {
  const originalResource = env.MCP_SERVER_PUBLIC_URL;
  env.MCP_SERVER_PUBLIC_URL = "https://mcp.kanera.test/mcp";
  const exchangedResources: string[] = [];
  const metadata = 'resource_metadata="https://mcp.kanera.test/.well-known/oauth-protected-resource?tool_names=underscore"';
  try {
    await withHttpServer(async (baseUrl) => {
      const missing = await fetch(`${baseUrl}/mcp?tool_names=underscore`, { method: "POST", body: "{}" });
      assert.equal(missing.status, 401);
      assert.ok(missing.headers.get("www-authenticate")?.includes(metadata));
      assert.ok(!missing.headers.get("www-authenticate")?.includes("error="));
      const rejected = await fetch(`${baseUrl}/mcp?tool_names=underscore`, { method: "POST", headers: { authorization: `Bearer kanera_mcp_${"A".repeat(43)}` }, body: "{}" });
      assert.equal(rejected.status, 401);
      assert.equal(rejected.headers.get("www-authenticate"), mcpAuthorizationChallenge("https://mcp.kanera.test/mcp", "invalid_token", "underscore"));
      assert.deepEqual(await rejected.json(), { error: "invalid or expired MCP access token" });
      // The token itself stays bound to the plain resource, which the API issued it for.
      assert.deepEqual(exchangedResources, ["https://mcp.kanera.test/mcp"]);
      // Without a public URL there is no resource to name, so a rejected token gets no challenge.
      env.MCP_SERVER_PUBLIC_URL = undefined;
      const unnamed = await fetch(`${baseUrl}/mcp?tool_names=underscore`, { method: "POST", headers: { authorization: `Bearer kanera_mcp_${"A".repeat(43)}` }, body: "{}" });
      assert.equal(unnamed.status, 401);
      assert.equal(unnamed.headers.get("www-authenticate"), null);
    }, {
      tokenExchange: async (_token, resource) => {
        exchangedResources.push(resource);
        throw new McpTokenExchangeError(false);
      },
    });
  } finally {
    env.MCP_SERVER_PUBLIC_URL = originalResource;
  }
});

void test("HTTP server/discover with a revoked credential gets an invalid_token challenge", async () => {
  // Discovery is answered by the SDK without calling a tool, so this probe is the only place a
  // revoked key is caught before the host is shown a capability list.
  const api = createServer((_req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "revoked" } }));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const address = api.address();
  assert.ok(address && typeof address !== "string");
  const originalResource = env.MCP_SERVER_PUBLIC_URL;
  const revokedCount = async () => (await mcpAuthFailures.get()).values.find((value) => value.labels.reason === "revoked")?.value ?? 0;
  const revokedBefore = await revokedCount();
  try {
    await withHttpServer(async (baseUrl) => {
      for (const publicUrl of [undefined, "https://mcp.kanera.test/mcp"]) {
        env.MCP_SERVER_PUBLIC_URL = publicUrl;
        const response = await fetch(`${baseUrl}/mcp?tool_names=underscore`, {
          method: "POST",
          headers: { authorization: `Bearer kanera_u_test_${"V".repeat(43)}`, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
        });
        assert.equal(response.status, 401);
        assert.deepEqual(await response.json(), { error: "invalid or revoked Kanera credential" });
        assert.equal(
          response.headers.get("www-authenticate"),
          publicUrl ? mcpAuthorizationChallenge(publicUrl, "invalid_token", "underscore") : null,
        );
      }
      assert.equal(await revokedCount(), revokedBefore + 2);
    }, { publicApiUrl: `http://127.0.0.1:${address.port}` });
  } finally {
    env.MCP_SERVER_PUBLIC_URL = originalResource;
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
});

void test("HTTP MCP endpoint exchanges an audience-bound token before protocol handling", async () => {
  let exchanged: { token: string; resource: string } | undefined;
  await withHttpServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer kanera_mcp_${"A".repeat(43)}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "oauth-test", version: "1" } } }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(exchanged, { token: `kanera_mcp_${"A".repeat(43)}`, resource: `${baseUrl}/mcp` });
  }, {
    tokenExchange: async (token, resource) => {
      exchanged = { token, resource };
      return "kanera_delegate_test";
    },
  });
});

void test("HTTP MCP endpoint treats a delegation outage as retryable instead of revoking auth", async () => {
  await withHttpServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer kanera_mcp_${"A".repeat(43)}` },
      body: "{}",
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "1");
    assert.equal(response.headers.get("www-authenticate"), null);
  }, {
    tokenExchange: async () => { throw new McpTokenExchangeError(true); },
  });
});

void test("MCP metrics fail closed and expose protocol telemetry with the configured token", async () => {
  const previousEnabled = env.METRICS_ENABLED;
  const previousToken = env.METRICS_TOKEN;
  env.METRICS_ENABLED = true;
  env.METRICS_TOKEN = "metrics-test-token-32-characters";
  try {
    await withHttpServer(async (baseUrl) => {
      assert.equal((await fetch(`${baseUrl}/metrics`)).status, 404);
      const response = await fetch(`${baseUrl}/metrics`, {
        headers: { authorization: "Bearer metrics-test-token-32-characters" },
      });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /kanera_mcp_active_http_requests/u);
    });
  } finally {
    env.METRICS_ENABLED = previousEnabled;
    env.METRICS_TOKEN = previousToken;
  }
});

void test("HTTP MCP endpoint lists only read tools for a read-only credential", async () => {
  const api = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ userId: "u", scope: "read" }));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const address = api.address();
  assert.ok(address && typeof address !== "string");
  try {
    await withHttpServer(async (baseUrl) => {
      const listTools = async () => {
        const response = await fetch(`${baseUrl}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer kanera_u_test_${"R".repeat(43)}`,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-protocol-version": "2025-06-18",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        });
        assert.equal(response.status, 200);
        const text = await response.text();
        const payload = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6)) as { result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> } };
        return payload.result.tools;
      };
      const tools = await listTools();
      assert.ok(tools.some((tool) => tool.name === "cards.get"));
      assert.ok(!tools.some((tool) => tool.name === "cards.update"));
      assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true));
    }, { publicApiUrl: `http://127.0.0.1:${address.port}` });
  } finally {
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
});

void test("HTTP MCP endpoint lists Kanera Cloud-only tools only when the API reports a hosted deployment", async () => {
  const selfHostedToken = `kanera_u_test_${"S".repeat(43)}`;
  const api = createServer((req, res) => {
    const deploymentMode = req.headers.authorization === `Bearer ${selfHostedToken}` ? "self_hosted" : "hosted";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ userId: "u", scope: "write", deploymentMode }));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const address = api.address();
  assert.ok(address && typeof address !== "string");
  try {
    await withHttpServer(async (baseUrl) => {
      const toolNames = async (token: string, query = "") => {
        const response = await fetch(`${baseUrl}/mcp${query}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-protocol-version": "2025-06-18",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        });
        assert.equal(response.status, 200);
        const text = await response.text();
        const payload = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6)) as { result: { tools: Array<{ name: string }> } };
        return payload.result.tools.map((tool) => tool.name);
      };
      // A self-hosted operator is not the Kanera team, so its agents never see feedback.report.
      const selfHosted = await toolNames(selfHostedToken);
      assert.ok(selfHosted.includes("cards.update"));
      assert.ok(!selfHosted.includes("feedback.report"));
      assert.ok((await toolNames(`kanera_u_test_${"H".repeat(43)}`)).includes("feedback.report"));
      // The URL flag for hosts that reject dotted tool names must reach the per-request server
      // alongside the deployment verdict, and an unknown value must keep the canonical names.
      const underscore = await toolNames(`kanera_u_test_${"H".repeat(43)}`, "?tool_names=underscore");
      assert.ok(underscore.includes("feedback_report"));
      assert.ok(underscore.every((name) => /^[A-Za-z0-9_-]+$/u.test(name)));
      assert.ok(!(await toolNames(selfHostedToken, "?tool_names=underscore")).includes("feedback_report"));
      assert.ok((await toolNames(selfHostedToken, "?tool_names=snake")).includes("cards.update"));
    }, { publicApiUrl: `http://127.0.0.1:${address.port}` });
  } finally {
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
});

void test("HTTP MCP endpoint caps request bodies and sends security headers", async () => {
  const server = createServer(createMcpHttpHandler({ bodyMaxBytes: 32 }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer kanera_test_${"A".repeat(43)}` },
      body: "x".repeat(33),
    });
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await response.json(), { error: "request body too large" });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

void test("HTTP MCP endpoint rate limits unauthenticated requests", async () => {
  const server = createServer(createMcpHttpHandler({ ipRateLimitPerMinute: 1, rateLimitWindowMs: 60_000 }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const url = `http://127.0.0.1:${address.port}/mcp`;
    assert.equal((await fetch(url, { method: "POST" })).status, 401);
    const limited = await fetch(url, { method: "POST" });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("retry-after"));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

void test("HTTP MCP endpoint gives bearer keys the public API key allowance", async () => {
  const server = createServer(createMcpHttpHandler({ ipRateLimitPerMinute: 1, keyRateLimitPerMinute: 2, rateLimitWindowMs: 60_000 }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const url = `http://127.0.0.1:${address.port}/mcp`;
    const headers = {
      authorization: `Bearer kanera_test_${"A".repeat(43)}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    };
    for (let request = 0; request < 2; request += 1) {
      const response = await fetch(url, { method: "POST", headers, body: "{}" });
      assert.notEqual(response.status, 429);
    }
    assert.equal((await fetch(url, { method: "POST", headers, body: "{}" })).status, 429);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

void test("HTTP MCP endpoint honors a shared replica-wide rate-limit result", async () => {
  await withHttpServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/mcp`, { method: "POST" });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "60");
  }, {
    ipRateLimitPerMinute: 1,
    rateLimitCheck: async (_key, _limit, _windowMs, now) => ({ count: 2, resetAt: now + 60_000 }),
  });
});

// Failure this catches: an unparseable request target threw inside the async handler, which Node
// does not catch, so one unauthenticated request ended the process.
void test("HTTP handler answers an unparseable request target instead of throwing", async () => {
  assert.equal(mcpRequestPathname("//"), null);
  assert.equal(mcpRequestPathname("//["), null);
  await withHttpServer(async (baseUrl) => {
    const { port } = new URL(baseUrl);
    const status = await new Promise<number>((resolve, reject) => {
      const socket = connect(Number(port), "127.0.0.1", () => socket.write("GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"));
      let data = "";
      socket.on("data", (chunk) => { data += chunk.toString(); });
      socket.on("end", () => resolve(Number(data.split(" ")[1])));
      socket.on("error", reject);
    });
    assert.equal(status, 400);
    assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  });
});
