---
title: Repeating cards, your own templates, and following an AI agent step by step
summary: Cards can repeat, a board or workspace you like can become a template, and a card's Agents tab shows what an agent is doing right now.
---

Work that comes round again no longer needs copying by hand. Set **Repeat** on a card, and Kanera creates the next one for you.

## Cards that repeat

![The Repeat editor open from a card, set to every week on Monday, with the date of the next card above Save](media/unreleased/repeat-editor.jpg "medium")

Choose **On schedule** for work tied to the calendar, such as a report every Friday or an invoice on the last working day of the month. Choose **When completed** for work that should only come back once it's done. The next one appears a few seconds after you finish, due a set time later, such as three months. The next card keeps the description, labels, assignees and checklists, with every item unticked and the dates moved on. Comments and attachments stay on the original.

A repeating card shows an icon on the board, and you can filter a board down to the cards that repeat. The Free plan includes 3 repeating cards.

## Start from your own templates

Once a workspace or standalone board works the way you like, save it and start the next one from there. Organisation admins choose **Save as template** from the board menu or at the top of its settings. The template keeps the lists, labels, custom fields, checklist templates and automations, and you can include the open cards of one board too.

Some automation steps name a particular person or send to a webhook, so they can't be copied. The save screen lists everything it will leave out before you save. Your templates then appear under **Your templates**, above Kanera's own, whenever you create a workspace or standalone board. A template is a copy, so later changes to the original don't affect it.

On Kanera Cloud, saving and using your own templates is part of Pro.

## Follow an AI agent's steps

Open a card's **Agents** tab to see what an agent is doing now, which steps are finished and which are still to come. A step that needed several tries shows its attempt number, and any subagents helping with it are listed underneath. Agents that don't send steps get a shorter view too: their newest update, with the older ones folded away.

## See the whole run on a timeline

Choose **Timeline** on any run to see when each step started, how long it took and which attempts did not pass.

## New features

- [Cards] Repeat a card daily, weekly, monthly or yearly, on a schedule or when it's completed
- [Cards] End a repeat after a number of cards or on a date, and see its history
- [Boards] Filter a board or Global Work to **Repeating** cards
- [Boards] Save a workspace or standalone board as a template, and start new ones from it
- [Boards] Rename, replace and delete your templates under **Board templates** in Settings
- [AI agents] See an agent's current activity, steps, retries and subagents in a card's **Agents** tab
- [AI agents] Open a timeline of any run, on desktop or phone
- [AI agents] See when an agent needs you, and what it needs
- [MCP] Agents can set or stop a repeat in plain words, also through the CLI, SDK and API
- [MCP] Agents can save a template and create a workspace from it, also through the CLI, SDK and API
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
