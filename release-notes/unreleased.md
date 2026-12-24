---
title: Follow what an AI agent is doing, step by step
summary: A card's Agents tab now shows what an agent is doing right now, the steps it has finished and a timeline of the whole run.
---

Open a card's **Agents** tab to see what an agent is doing now, which steps are finished and which are still to come. A step that needed several tries shows its attempt number, and any subagents helping with it are listed underneath. Agents that don't send steps get a shorter view too: their newest update, with the older ones folded away.

## See the whole run on a timeline

Choose **Timeline** on any run to see when each step started, how long it took and which attempts did not pass.

## New features

- [AI agents] See an agent's current activity, steps, retries and subagents in a card's **Agents** tab
- [AI agents] Open a timeline of any run, on desktop or phone
- [AI agents] Reply to an agent that needs you straight from its run
- [MCP] Agents can report `steps` and a `now` line on a run, also through the CLI, SDK and API

## Improvements

- [AI agents] A running agent's older progress updates fold under its newest one in card activity
- [AI agents] The Kanera skill and MCP server now ask agents to post milestones, not constant updates
