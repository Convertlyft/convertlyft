---
name: finding-who-converts
description: Finds which groups of people buy, sign up or enquire on a site and which do not, by grouping, filtering and comparing users in the workbench, then opening the people behind a number and reading one person's visits. Use when asked who converts, which channel, campaign, landing page, device or country brings buyers, why a rate is low, or to "slice" or "segment" users.
routing: who converts, who buys, which channel, which campaign, segment, slice, conversion rate by, best traffic
---

# Finding who converts

The unit is the person: one row per user for the dates on screen. A rate is converted users out of all
users in that group. Every rate you report names both numbers.

## Steps

1. **Set the frame.** Site and dates first (getting-started-in-the-workbench). 28 days is the usual
   window; a small site may need 90 (`wb range 90d`).
2. **Read the whole first.** `wb answer` (Ask: `workbench_answer`): users, visits, converted, rate for
   the site. This is the baseline every group is compared against.
3. **Group by one field.** `wb group first_channel` (Ask: `workbench_group`). Then landing page, device,
   country, new or seen before. One field at a time; two only to explain one finding.
4. **Find what dilutes.** A large group that almost never converts drags every rate down (for example
   visitors from outside the countries the site sells to, or direct desktop visits from a country the
   site does not serve). Check `wb values country` and `wb values first_channel` early. If one group is
   large and converts near zero, say so and offer to leave it out (`wb exclude country <value>`), then
   re-read the baseline. Never leave a group out silently.
5. **Rank by people touched, not by rate alone.** A group with a high rate and 12 users is a note, not a
   finding. Below 30 converted users in a group, call the rate "too few to compare".
6. **Compare periods when it helps.** `wb compare on`: each group gains the period before. Use it to
   tell a steady weak group from one that just fell (then use diagnosing-a-drop).
7. **Open the people.** `wb users` (Ask: `workbench_users`) lists the people behind the
   number on screen. Read two or three with `wb user <id>` (Ask: `workbench_user`): their channel, landing
   page, the order of their visits and events. Stories explain; they never prove. Quote them as examples.
8. **Write the finding.** What group, how many people, its rate against the baseline, the dates, and what
   it suggests. Then checking-numbers, then keeping-the-notebook if the owner wants it kept.

## Traps

- **Revenue is per currency and never added across currencies.** "Best traffic" by money names the currency;
  by people it means converted users. Say which.
- **Small numbers.** A rate marked `*` rests on fewer than 20 conversions. Sort by rate (`wb sort rate`) only
  to find candidates; report the counts behind each, and never call a group the best on a few sales.
- **First channel is the first visit in the period**, not the first ever, on live data.
- **"Hit an error" can be Yes for most people** on a site whose pages throw small errors everywhere; it
  then splits nothing. Check its values before using it.
- **Filters stack.** `wb where` shows every filter in force; read it before reporting a rate.
- **Moving the screen moves the owner's window.** Say what you moved.

## Example (invented data)

> On example.com, 28 days to 23 Nov (live): 4,180 people, 96 converted (2.3%). Paid search brought 610
> people and 31 conversions (5.1%), more than twice the site's rate; social brought 1,240 people and 6
> conversions (0.5%). Social is the larger group and the weakest: worth a look at where it lands.
