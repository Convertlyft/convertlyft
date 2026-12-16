---
name: checking-numbers
description: Checks a workbench number before it goes to the owner — the right site and source, the dates, what it is a share of, whether the sample is large enough, whether filters or the shared screen changed under it, and that nothing is claimed beyond what the counts show. Use before reporting any number, rate or comparison from the workbench, and whenever two numbers disagree.
routing: check this number, is this right, double check, verify, numbers disagree, doesn't match
---

# Checking numbers

Never invent a number. Every figure the owner reads comes from an answer in this session, quoted as it
was answered.

## The checklist (each number)

1. **Site and source.** The answer's header says `[LIVE data, <site>]`, and it is the site the owner means.
   If the screen moved under you, re-read on the right site.
2. **Dates.** The answer's own dates: whole UTC days, or the site's own days when the answer says so and names a
   time zone. Say them, with the zone.
3. **What it is a share of.** A rate names both counts: "31 of 610 people (5.1%)". Never a rate alone.
4. **Enough to read.** Under 30 converted people in a group, or under 30 clicks on an element: say "too few
   to compare" with the real count.
5. **Filters in force.** `wb where` lists them. A number from a filtered screen says so.
6. **The limits it carries.** Names from 2 days, scroll at most 14 days (fewer on a busy page: the answer says
   how many), dead clicks running high, estimates above 4,096 visits, revenue per currency and never added
   across currencies (getting-started-in-the-workbench, references/limits.md).
   A rate marked `*` rests on fewer than 20 conversions: give the count with it ("6 of 151") and call it a
   hint, never a finding or a winner.
7. **No cause beyond the counts.** "Coincides with", "suggests", "a recording would confirm". Never
   "because", unless a test or a recording showed it.

## When two numbers disagree

Ask which differs before calling either wrong:
- **Unit:** people (users) versus visits versus events. The workbench counts people; most reports count visits.
- **Dates and zone:** the workbench uses whole UTC days ending yesterday, unless the answer says the days are the
  site's; the app uses the site's own time zone. Page reads (clicks, scroll) use the same days and name their zone.
- **Who is counted:** real visits only (bots and internal left out) in both; filters only in one.
- **Rounding and estimates:** "est." figures are estimates.
Report the difference and its likely reason; do not pick the bigger number.

## Before sending

Read the whole message once against the answers it came from. Every numeral in it must appear in an answer
from this session.
