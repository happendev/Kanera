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
- [AI agents] See when an agent needs you, and what it needs
- [MCP] Agents can report `steps` and a `now` line on a run, also through the CLI, SDK and API

## Improvements

- [Appearance] Confirmation and error messages stand out from the board in every theme, stack neatly, and wait while you point at them
- [Appearance] A bar on the message shows how long **Undo** is still available
- [AI agents] The **Agent runs** section on a card shows the current step and latest two updates, with **View more** to open the full run
- [AI agents] In card activity, each run is one row naming its task, with **View more** to open the whole run
- [AI agents] A stalled agent stays in **Agent runs** on the card, and the **Agents** tab shows whether an agent is working, stalled or waiting for you
- [AI agents] The Kanera skill and MCP server now ask agents to post milestones, not constant updates
- [Boards] After **Move all cards to…**, choose **Undo** to put the cards back where they were

## Bug fixes

- [Notifications] Swiping back on a phone closes the notifications or **Up next** drawer instead of leaving the page behind it
