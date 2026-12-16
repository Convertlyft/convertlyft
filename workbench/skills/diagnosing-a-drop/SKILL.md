---
name: diagnosing-a-drop
description: Works out in the workbench why sales, sign-ups, enquiries or visits fell, by comparing two equal periods and narrowing the change to a channel, campaign, landing page, device or country, then reading the people inside it. Reports only what the counts prove. Use when someone says sales dropped, sign-ups are down, fewer leads came in, visits fell, or asks what changed since last week or last month.
routing: dropped, drop in, sales drop, traffic drop, visits drop, leads drop, sign-ups drop, conversions drop, fell, fewer leads, down since, what changed, sales are down, sign-ups are down, decline
---

# Diagnosing a drop

Method from the product skill diagnosing-conversion-drops, done with workbench commands.

## Steps

1. **Pin the two windows.** Same length, ending on a complete day. `wb range 7d` (or 28d), then
   `wb compare on` (Ask: `workbench_range`, `workbench_compare`). If the drop has a known start day, end
   the current window on it with `wb fix <YYYY-MM-DD>`.
2. **Split the drop into its two parts.** Fewer people (visits fell), or the same people converting less
   (rate fell), or both. `wb answer` gives users, converted and rate for both periods. Say which part
   carries the change, in counts.
3. **Find where it lives.** Group by one field at a time: first channel, landing page, device, country,
   campaign (`wb group <field>`). The group whose count moved by the most PEOPLE is the lead, not the
   one with the biggest percentage.
4. **Check it is not a measurement change.** A group that fell to zero, or a new group that appeared from
   nothing, usually means tagging changed (a campaign renamed, a channel re-sorted), not behaviour.
   `wb values first_campaign` in both periods shows renames. Say "this looks like a tracking change" when it does.
5. **Look at the funnel inside the group.** If converted users fell but people did not, run the site's
   main funnel on both periods (building-funnels) to find the step that lost them.
6. **Read the people.** `wb users` on the group, then two or three `wb user <id>`: did they reach the step
   and stop, hit an error, arrive on a different page?
7. **Check page behaviour if one page carries it.** reading-page-behaviour on that page: new rage or dead
   clicks, a link people now click that goes nowhere.
8. **Report.** What fell, by how many people, in which group, between which dates, and what the evidence
   suggests. Say what it does NOT show (no ad spend). Then checking-numbers.

## Traps

- **Short windows lie.** A week can swing on a holiday or a single campaign day. Prefer 28 days, or two
  weeks against the same two weeks before.
- **Do not chain percentages.** Report "visits fell by 820 people (19%)", not "a 19% drop that cost 4% of sales".
- **No cause without evidence.** "Coincides with" is the strongest word the counts allow; a recording or a
  test is what confirms.

## Example (invented data)

> example.com, 7 days to 23 Nov vs the 7 before (live): people 3,020 vs 3,410 (−390); converted 61 vs 88
> (−27). The rate fell too (2.0% vs 2.6%). Paid search carries 21 of the 27 lost conversions: its people held
> (720 vs 735) but its converted fell from 39 to 18. The checkout funnel for paid search loses them between
> the cart and the payment page.
