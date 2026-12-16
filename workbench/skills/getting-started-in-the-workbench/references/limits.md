# Limits and what each answer covers

Every limit here is built into the workbench; an answer that hits one says so in words. Quote the limit
when it shapes a number.

## Live data
- Real visits only: bots and internal visits are left out, as everywhere in the product.
- One row per person for the dates on screen. "Converted" means any of their visits in the dates converted.
- Live fields: first channel, latest channel, first UTM source, first UTM campaign, first referring site,
  first landing page, device, browser, operating system, country, city, new or seen before, number of visits,
  furthest step, converted, hit an error. Not on live: language and order currency.
- Measures on live: users, visits, events, converted, rate, revenue and average order. Revenue is per currency,
  never added across currencies; an order whose currency could not be read is "currency unknown". With no filter,
  purchases no counted visit made (bots, internal) are their own last row, so the rows add up to the total.
- A rate on fewer than 20 conversions is marked `*`, on screen and in `wb`: a hint, not a finding.
- An earlier period with no users (before the site's data starts) says so: "no data before <day>".
- Some sites are read only from their own screen: `wb` and Ask refuse to read them or to move the screen there. That
  refusal guards `wb` and Ask; it is not a wall around the data, because the workbench window's own reads of such a
  site are answered. Never go around it.

## Time
- Days are whole days ending yesterday (today is still filling). They are UTC days, unless the answer says
  `Days are the site's` and names a time zone: that site counts its own days, as the app does.
- `wb range today` is today so far: from midnight (the site's, or UTC) up to now, hour by hour, read from visits.
  It is NOT complete: say "today so far" with every number from it. It is never compared with an earlier period
  and cannot be fixed; a visit still going is counted with what it has done so far.
- An answer on a site's own days also says where it was read: from the site's day tables, or from visits when a day
  is not built yet (slower, the same numbers). Hours, and so a single day, are always read from visits.
- Pages, clicks, scroll, outbound links, rage and dead clicks, and recordings use the answer's days: the site's own
  when the answer's are, else UTC days, and each names its zone. A site whose midnight is not a whole hour from UTC
  (UTC+5:30) reads them by whole UTC days, and says so. Previews use UTC days on every site.
- `wb fix <YYYY-MM-DD>` ends the days on a fixed day.
- Every live read stops at **60 seconds**, and the workbench does not run a stopped read again. The answer says so and
  suggests fewer days (a page read: fewer days or one device): do exactly that, never retry the same read.
- Between 04:45 and 06:30 UTC the database runs its own heavy work: live reads longer than 28 days are refused
  then. Use 28 days or fewer, or come back after 06:30 UTC.
- Live funnels cover at most 28 days.
- A page step written as a prefix (`page:/blog/*`) reads every page under it: start with 7 days, and only
  widen when 7 days answered in seconds. Exact pages (`page:/pricing`) and event steps are faster.

## Page tools
- Click counts come from stored hourly roll-ups that start on 13 Oct 2026; each answer says when its counts start.
- Element names come from the last 2 days of clicks: an element not clicked in those 2 days shows its key, not a name.
- One button can appear as several rows (same name and selector, different key). Read them together; their
  visit counts cannot be added (one visit can be in two rows).
- Visits per element are exact up to 4,096 distinct visits and an estimate above ("est.").
- Scroll reads at most the last 14 days of the range. On a busy page it reads fewer: the newest whole days it judges
  to fit about 20 seconds, taking a day to cost about 1.5 milliseconds for each visit that opened the page on the
  newest day. The answer says how many it read and why. Quote those days, not the range. A first read of a page can
  take longer than a repeat. Both usually read the same days; a page whose newest day took longer than its visits
  suggest can read more days on a repeat. A page whose single newest day does not fit still stops at 60 seconds.
- The scroll share counts visits that left no scroll reading as reaching nothing; say so, or quote the share of
  visits with a reading if the owner compares with the app.
- Dead clicks run high: a press that clears a field or starts a download counts as a click nothing answered (CVL-997).
- The rage and dead list keeps the 60 pages with the most rage and dead clicks.
- Outbound keeps the destination site only, never the link.

## Recordings
- Only recordings that can be played are listed.
- With no filter on the question, the recordings list looks at the newest 2,000 recordings that began in the dates
  and says how many it looked at. It lists 50 people at most, the newest first. A visit that began inside the dates
  whose recording began after their end is not listed. With a filter it lists those among the first 50 users of the
  question.
- The link opens the app's own player; the owner signs in there. The workbench cannot watch a recording.
