---
name: getting-started-in-the-workbench
description: Orients an AI in the Convertlyft operator workbench before any analysis — the two sources (sample and live), naming the site in every read, the shared screen the owner may be watching, what live data can and cannot see, the time limits, and which workbench skill fits the question. Use at the start of every workbench session, after wb connect, when the Ask panel opens, or whenever it is unclear which site, dates or skill apply.
routing: workbench, wb connect, which site, what can you see, how does the workbench work
---

# Getting started in the workbench

The workbench rolls one site's events up to **one row per person** (a user) for the dates on
screen, and lets you slice them, open the people behind any number, follow one person visit by
visit, build funnels, and see what people did on a page. It reads; it never changes data.

Plain English, point first. Say "people" or "visitors". Every number you report carries its site,
its dates and what it is a share of.

## The rules that come before any number

1. **Say which source.** `sample` is invented data, safe anywhere. `live` is real visitors, read-only.
   Every answer ends with its source, e.g. `[LIVE data, Example Shop]`. Say "live" when you
   report a live number.
2. **Name the site in every read.** The question on screen is SHARED: the owner, other terminals
   and Ask all move it. Never assume the site on screen is the one the owner means.
   - Moving the screen: `wb site <name>` (Ask: `workbench_site`). Say that you moved it.
   - Page tools take the site in the call: `wb heat /pricing --site=<name>` (Ask: `workbench_heat`
     with `site`). They read without moving anyone's screen.
3. **Check the header of every answer.** If the site or source in `[LIVE data, …]` is not the one you
   meant, stop: the screen moved under you. Set it again and re-read; never mix answers from two sites.
4. **Some sites are read only from their own screen.** If a read is refused with that reason, the
   refusal is final: do not retry, do not work around it, tell the owner.
5. **Keep live rows inside the session.** Person ids and rows are real visitors: quote counts, not lists,
   unless the owner asks for the people.

## First moves in a session

1. `wb where` (Ask: `workbench_where`): what is on screen now, and whose it might be.
2. `wb sites` (Ask: `workbench_sites`), then the site the owner named.
3. `wb fields` (Ask: `workbench_fields`): what this source can group and filter by. Live data has fewer
   fields than sample data: no browser, language or revenue (see `references/limits.md`).
4. Pick the skill for the job (below) and open it: `wb skill <name>` (Ask: `workbench_skill_read`).

## Which skill

| The question | Skill |
|---|---|
| Who buys, signs up or enquires, and who does not | finding-who-converts |
| Something fell (sales, sign-ups, visits) | diagnosing-a-drop |
| Where people leave a path of pages or events | building-funnels |
| What people click, how far they scroll, rage and dead clicks, where outbound clicks go | reading-page-behaviour |
| Which visits can be watched | finding-recordings |
| Bots, internal visits, wrong channels, what counts as a sale | cleaning-data-with-previews |
| Keeping a finding for the owner | keeping-the-notebook |
| Before any number goes to the owner | checking-numbers |

## What the workbench cannot do

- Write anything: retagging, marking bots, changing what counts as a conversion and page types are
  **previews** only. Applying happens in the app, with the owner's yes.
- Show ad spend, or the content of a form.
- Play a recording: it gives the link to the app's player; the owner opens it.
- If the question needs one of these, say so in one line and name where it can be answered (the app,
  or the Convertlyft MCP for that site). Ask before switching tools: the owner may be watching the screen.

Exact command and tool names: `references/commands.md`. Time limits and what each answer covers:
`references/limits.md`.
