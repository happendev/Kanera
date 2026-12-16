import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const canonicalSkillPath = new URL("../integrations/skills/kanera/SKILL.md", import.meta.url);
const canonicalOpenAiPath = new URL("../integrations/skills/kanera/agents/openai.yaml", import.meta.url);
const pluginRoot = new URL("../integrations/plugins/kanera/", import.meta.url);
const bundledSkillRoot = new URL("skills/kanera/", pluginRoot);

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

void test("the plugin shares Kanera workflows but excludes standalone CLI setup", async () => {
  const [canonicalSkill, bundledSkill, canonicalOpenAi, bundledOpenAi, workflows] = await Promise.all([
    readFile(canonicalSkillPath, "utf8"),
    readFile(new URL("SKILL.md", bundledSkillRoot), "utf8"),
    readFile(canonicalOpenAiPath, "utf8"),
    readFile(new URL("agents/openai.yaml", bundledSkillRoot), "utf8"),
    readFile(new URL("references/card-workflows.md", bundledSkillRoot), "utf8"),
  ]);

  // The directory package uses OAuth/MCP only; standalone skills retain CLI setup for coding agents.
  // Keep the shared project workflows aligned while validating the submission's transport boundary.
  const workflowHeading = "## Resolve context";
  assert.ok(bundledSkill.includes(workflowHeading));
  assert.ok(canonicalSkill.includes(workflowHeading));
  const bundledWorkflows = bundledSkill.slice(bundledSkill.indexOf(workflowHeading)).replace(
    /^Read \[Card workflows\]\(references\/card-workflows\.md\)[\s\S]*?\n\n/mu,
    workflows.replace(/^# Card workflows\n\n/u, "") + "\n",
  );
  assert.equal(
    bundledWorkflows,
    canonicalSkill.slice(canonicalSkill.indexOf(workflowHeading)),
  );
  assert.doesNotMatch(bundledSkill + workflows, /```(?:bash|sh)|\bnpx\b|npm install|kanera auth login|KANERA_API_KEY/u);
  assert.equal(bundledOpenAi, canonicalOpenAi);
  assert.match(canonicalSkill, /npx -y @kanera\/cli commands/u);
  assert.match(canonicalSkill, /npm install --global @kanera\/cli/u);
});

void test("the submission plugin declares the hosted Kanera MCP server", async () => {
  const [manifest, mcp, mcpPackage, server, files] = await Promise.all([
    readJson(new URL(".codex-plugin/plugin.json", pluginRoot)),
    readJson(new URL(".mcp.json", pluginRoot)),
    readJson(new URL("../apps/mcp/package.json", import.meta.url)),
    readJson(new URL("../apps/mcp/server.json", import.meta.url)),
    readdir(pluginRoot, { recursive: true }),
  ]);

  assert.equal(manifest.name, "kanera-projects", "The OpenAI upload must match the existing ChatGPT listing");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/u);
  assert.match(server.version, /^\d+\.\d+\.\d+$/u);
  assert.equal(mcpPackage.version, server.version);
  assert.equal(manifest.version, server.version);
  assert.equal(manifest.skills, "./skills/");
  assert.equal(manifest.apps, undefined);
  assert.equal(manifest.mcpServers, "./.mcp.json");
  assert.ok(!files.some((file) => file.endsWith(".app.json")));
  assert.deepEqual(manifest.interface.capabilities, ["Read", "Write"]);
  assert.ok(manifest.interface.defaultPrompt.some((prompt) => prompt.includes("Kanera")));
  assert.match(manifest.description, /cards/u);
  const review = manifest.extensions["com.openai"].review;
  assert.equal(review.test_cases.positive.length, 5);
  assert.equal(review.test_cases.negative.length, 3);
  for (const entry of review.test_cases.positive) {
    assert.ok(entry.description && entry.prompt && entry.tools_triggered && entry.expected_behavior);
  }
  for (const entry of review.test_cases.negative) assert.ok(entry.description && entry.prompt);
  assert.deepEqual(mcp.mcpServers, {
    kanera: {
      url: "https://mcp.kanera.app/mcp",
      extensions: {
        "com.openai": {
          auth: {
            type: "oauth",
            client: { mode: "dcr" },
            authorizationServerBase: "https://api.kanera.app",
            authorizationUrl: "https://api.kanera.app/oauth/authorize",
            tokenUrl: "https://api.kanera.app/oauth/token",
            registrationUrl: "https://api.kanera.app/oauth/register",
            resource: "https://mcp.kanera.app/mcp",
            baseScopes: ["kanera:read", "kanera:write"],
          },
        },
      },
    },
  });
});

void test("Antigravity gets the shared skill and underscore tools through OAuth discovery", async () => {
  const [manifest, mcp, openAiMcp, skill, files] = await Promise.all([
    readJson(new URL(".antigravity-plugin/plugin.json", pluginRoot)),
    readJson(new URL("mcp_config.json", pluginRoot)),
    readJson(new URL(".mcp.json", pluginRoot)),
    readFile(new URL("SKILL.md", bundledSkillRoot), "utf8"),
    readdir(pluginRoot, { recursive: true }),
  ]);
  assert.equal(manifest.name, "kanera");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/u);
  assert.ok(files.includes(manifest.logo));
  assert.ok(files.includes("README.md"));
  const endpoint = new URL(openAiMcp.mcpServers.kanera.url);
  endpoint.searchParams.set("tool_names", "underscore");
  assert.deepEqual(mcp.mcpServers, { kanera: { serverUrl: endpoint.href } });
  const body = skill.replace(/^---\n[\s\S]*?\n---\n/u, "");
  assert.ok(Buffer.byteLength(body) <= 24_000, "Antigravity truncates skill bodies over 24,000 bytes");
});

void test("MCP registry releases trigger the publishing workflow", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/publish-mcp.yml", import.meta.url),
    "utf8",
  );

  assert.match(workflow, /release:\s*\n\s+types: \[published\]/u);
  assert.match(workflow, /startsWith\(github\.event\.release\.tag_name, 'mcp-v'\)/u);
  assert.match(workflow, /integrations\/plugins\/kanera\/\.codex-plugin\/plugin\.json/u);
  assert.doesNotMatch(workflow, /github\.event_name == 'push'/u);
});
