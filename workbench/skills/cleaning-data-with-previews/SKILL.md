---
name: cleaning-data-with-previews
description: Shows what a data fix would change before anyone makes it — visits sorted into the wrong channel, bots or internal visits counted as people, an event that should or should not count as a conversion, pages without a page type — using the workbench's previews, which never write. Use when numbers look polluted by bots or the team's own visits, a channel looks wrong, a conversion event is missing or counted wrongly, or pages need page types.
routing: bots, bot traffic, internal traffic, our own visits, wrong channel, retag, should count as a conversion, page type
---

# Cleaning data with previews

A preview answers "what would change if…" with counts now and after. **Nothing is written.** Applying a
change happens in the app, by the owner, with undo. Say "preview" every time you report one.

## Find the problem first

- **Bots or internal visits:** a referrer, country or landing page with many people and no engagement, or
  visits from the team's own places. `wb group first_referrer`, `wb values country`, then read two people.
- **Wrong channel:** visits carrying a campaign or source that is sorted into the wrong channel (paid
  visits counted as organic, social as referral). `wb group first_channel first_source`.
- **Conversion events:** an event the business counts as a sale or a lead that the site does not count,
  or the opposite. Read converting and non-converting people's events (`wb user <id>`).
- **Page types:** pages that answer questions by kind of page (products, posts) but have no type.

## Preview

Match visits with any of `--channel= --referrer= --source= --campaign= --landing=/path or /prefix/*
--country= --device=`.

| Change | Terminal | Ask |
|---|---|---|
| Give matching visits a new channel | `wb preview retag <match> --to="Paid social"` | `preview_retag` |
| Mark matching visits as bots | `wb preview bot <match>` | `preview_mark` (as bot) |
| Mark matching visits as internal | `wb preview internal <match>` | `preview_mark` (as internal) |
| Start or stop counting an event as a conversion | `wb preview event --event=<key> --as=conversion` | `preview_event_meaning` |
| Give matching pages a page type | `wb preview page --path=/x or /x/* --type=<type>` | `preview_page_type` |

Event and page previews cover 28 days at most.

## Report

How many visits match, the counts now and after, and what it does to the rate the owner cares about. Then
one line on applying it: the owner does it in the app. Never say it is done.

## Traps

- **Match narrowly.** A preview that moves a large share of all visits is usually too broad; tighten the match.
- **A referrer can be both.** Some referring sites send people and bots; prefer the narrowest match that
  catches the bots (a landing page, a country) over the whole referrer.
- **Internal is the team, not customers on the office network.** Say what the match catches.
