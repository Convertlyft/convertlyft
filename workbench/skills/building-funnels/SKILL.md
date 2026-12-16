---
name: building-funnels
description: Builds a funnel of pages and events on the people of the question on screen, reads where they leave, lists the newest people who dropped at each step with their recordings, and avoids the funnel shapes that run into the time limit. Use when asked where people leave, how many reach checkout or sign-up, to build a funnel, to compare a funnel between groups or periods, or to find the people who dropped at a step.
routing: funnel, drop off, drop-off, where do people leave, reach checkout, how many reach, steps to buy
---

# Building funnels

A funnel counts the people of the question on screen who did step 1, then step 2 later, and so on. Each
step's earliest event strictly after the step before, per person.

## Find the steps the site actually sends

Never guess event names: they differ by site and by shop platform.
1. List them: `wb events --site=<name>` (Ask: `workbench_events`): every event name the site sent in the dates on
   screen, busiest first, with how many were sent (on live data, bots and internal ones included, and a busy
   name says "more than 1,000"). A funnel step that names no such event, or keeps almost
   nobody of the step before, comes back with a note saying so: read it before the numbers.
2. To see them in order, read a converting person: `wb only converted Yes`, `wb users`, then `wb user <id>` (Ask:
   `workbench_filter`, `workbench_users`, `workbench_user`). Their events show the real names, in order
   (for example a product view, an add to cart, a checkout start, a purchase).
3. Undo the filter (`wb unfilter converted`) before the funnel: the funnel runs on whoever is on screen.

## Write the steps

- `page:/pricing`: viewed exactly that page.
- `page:/blog/*`: viewed any page under /blog/. Reads many more rows: see the limits below.
- `event:add_to_cart`: sent that event.
- 2 to 8 steps: `wb funnel page:/ event:add_to_cart event:checkout_start event:purchase` (Ask: `workbench_funnel`).

## Limits (built in; say them when they shape the answer)

- Live funnels cover at most 28 days.
- **Prefix steps over long windows can run into the 60-second limit** on a busy site. Start with 7 days
  (`wb range 7d`); widen only if 7 days answered in seconds. Prefer exact pages.
- Event steps on a busy site take tens of seconds; run one funnel at a time.
- If the answer says it took too long, shorten the dates or replace a prefix step with exact pages. Never
  run the same funnel again unchanged.

## Read it

1. **The step that loses the most people** (in people, not percent) is where to look first.
2. **Compare groups**: set a filter (`wb only device mobile`) and run the same funnel; then the other group.
   Report both with their people counts.
3. **Compare periods**: the same funnel with `wb fix` on two end days.
4. **The people who dropped**: the answer gives how many dropped before each step. On live data,
   `--people` (Ask: `people: true`) also lists the newest 20 who did the step before and not this one, and which
   have a recorded visit with its player link. Open two or three
   with `wb user <id>` and read what they did instead. For recordings, see finding-recordings.

## Report

Steps with their people counts, the share of step 1 and of the step before, the dates, the site, and the
filters in force. Name the biggest loss in people. Then checking-numbers.

## Example (invented data)

> example.com, 28 days to 23 Nov (live), phones only: viewed /pricing 2,400 → started sign-up 610 (25%) →
> finished sign-up 140 (23% of the step before). The biggest loss in people is the first step (1,790
> people). Of the newest 20 who left after starting sign-up, 14 have a recording.
