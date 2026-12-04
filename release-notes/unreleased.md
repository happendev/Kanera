---
title: Sign in with Google, Microsoft or GitHub, and invites straight onto boards
summary: Sign in with Google, Microsoft or GitHub, invite people directly onto boards, start templates with example cards, and get emailed about security changes.
---

On Kanera Cloud, you can sign up, sign in or accept an invite with your Google, Microsoft or GitHub account instead of a password. An account the provider has verified links to your existing Kanera account with the same email; otherwise Kanera emails you a code first. Connect or disconnect accounts, or add a password, under **Account → Security**.

Signing in this way satisfies an organisation's two-factor requirement. If you turned on two-factor authentication yourself, you're still asked for the code.

## Invite people straight onto boards

An organisation invite can now grant specific boards as **Editor** or **Observer**, so the person lands on those boards when they join, and an invite no longer needs a workspace. Owners and admins can create one from a board's members menu. Add an email address when you create an invite in **Users** and Kanera sends the link to it.

## See what changed in a description

![The Description changes dialog: edited words marked in two paragraphs, a removed paragraph struck through on red, and a new section with a sequence diagram on green](media/unreleased/description-changes.jpg "medium")

**View changes** on a description edit now shows the description as it reads on the card, with headings, lists, images and diagrams drawn, instead of a line-by-line comparison of the raw text. New text has a green background, removed text is struck through in red, and an edited paragraph marks just the words that changed. A ticked checkbox, changed link or replaced image is outlined, and long unchanged stretches fold away until you ask for them.

## New features

- [Security] On Kanera Cloud, sign in with Google, Microsoft or GitHub
- [Members] Invites can grant specific boards as Editor or Observer
- [Members] Kanera emails an invite link to the address you add
- [Onboarding] Boards from a template start with a few example cards
- [Security] Emails when your password, two-factor settings or email address change
- [MCP] On Kanera Cloud, AI agents can report errors and suggestions to the Kanera team
- [Cards] JSON attachments open in the preview, pretty-printed
- [Cards] HTML files can be attached and open in the preview as a rendered page
- [Up next] Up next lights up when someone else changes it, until you open it
- [Cards] Copy prompt in the card menu hands a card to a coding agent, ready to paste
- [Scratchpad] Add to scratchpad from ⌘K, and turn a scratchpad line into a card
- [Team Cards] My overview, and any teammate you pick on Team Cards, shows a completed-cards grid of up to a year; click any day to open its Work done
- [Import] Import from Azure DevOps, ClickUp and GitHub Projects with an access token, or from their CSV or TSV exports, including attachments and images in descriptions and comments
- [Import] Import Excel workbooks, choosing which sheet to read

## Improvements

- [Cards] Redesigned checklists: each one is its own panel with a progress ring, overdue count and aligned date and assignee columns, and turns green when finished. Sub-items expand inline and can be ticked there
- [Members] A redesigned board members menu: search, add existing guests by name, invite guests by email, and see pending invites
- [Onboarding] Signing up asks only for your name, email and password
- [Notifications] Emails name the card or person, and card emails have an Open card button
- [Mobile] Setup keeps its Create board and Continue buttons in view on phones
- [Scratchpad] Pages are named after their first line, and page search looks inside pages
- [Boards] The board overview, profile cards and Team Cards panels show their counts in one consistent style
- [Team Cards] Back and Forward move between My Cards and Team Cards displays, and a copied link opens on the same one
- [Boards] Work done can show any past day, not just the last 60 days
- [Cards] View changes on a description shows the edit as the description reads, with new, removed and edited words highlighted in place
- [Import] Trello imports keep start dates, due times and creation dates, and images in imported descriptions and comments show the copied files

## Bug fixes

- [Security] Signing out clears offline copies, drafts, recent history and pending shares
- [Scratchpad] Typing into an empty scratchpad no longer loses the first words

- [Security] Malformed input returns validation errors, and exports can't inject formulas
