# Kanera for Google Antigravity

Find and update cards, manage checklists, and report on work across your Kanera boards.
The plugin bundles the Kanera skill and connects to Kanera Cloud using OAuth.

## Install

From the root of your Kanera checkout, run:

```bash
agy plugin install ./integrations/plugins/kanera
```

In the Antigravity App or IDE, you can also copy the entire `kanera` plugin directory, including
its hidden directories, into your workspace's `.agents/plugins/` directory.
Choose one installation method. If you previously added Kanera manually, remove that server
and standalone skill from Antigravity to avoid duplicates.

Authenticate Kanera under **Customizations → Installed → MCP Servers** in the App, through
**Manage MCP Servers** in the IDE, or through `/mcp` in the CLI. Finish the sign-in flow in
Antigravity and start a new conversation. Try asking “What Kanera cards are assigned to me?”

Kanera uses your existing board permissions and organisation AI policy. The bundled
connection uses underscore tool names such as `cards_get` for Antigravity compatibility.
For self-hosted Kanera and manual setup, see the [Antigravity setup guide](https://www.kanera.app/docs/ai-mcp-antigravity).
