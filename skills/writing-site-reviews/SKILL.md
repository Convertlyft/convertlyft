---
name: writing-site-reviews
description: Writes a site review an owner and their team can act on — monthly, weekly, or for any date range they pick — from measured Convertlyft data, where every item is a chain from what was seen, against a like-for-like baseline, to why, what it is worth, the fix, and how the next review will check it. Covers who really visited, where sales or enquiries come from, the funnel step that loses the most people, pages that sell below their kind, products that sell below their sister products, where paid visits land, where people struggle, what sits above the fold on phones, search, backlinks, briefs waiting, and what not to chase. Use when someone asks for a monthly or weekly review, a site report, "what should we fix this month", a review for a custom period, or a deck for a manager and an e-commerce team.
---

# Writing site reviews

A review is a short list of things worth doing, each one proven as far as the data
allows, written for two readers at once: a manager who reads the first page and the
action table, and the team who reads the evidence behind each item. It is never a
tour of every chart.

## The chain every item must survive

1. **What we saw** — a count with its denominator, its window and its evidence class
   ("12 adds to cart from 1,000 views, 1–14 Mar, measured"; made-up numbers). Measured
   is counted from this site's own visitors; indexed is read from Search Console, a
   crawl or a backlink check; estimated is a provider's figure, such as search volume,
   never a count, and is always said as "estimated".
2. **Compared with what** — the same kind of page, same device, same market, same
   window. Never an industry average.
3. **Why** — the element, page, product, campaign or sequence that explains it. Say
   "linked to" unless the mechanism is shown (a button that never answers, a page that
   shows "sold out").
4. **What it is worth** — orders, enquiries or sign-ups, and money at the site's own
   average value, labelled **Estimate** with the method; or **not measured** and why.
5. **Fix** — one concrete step, who does it, and the size (small, medium, large).
6. **How we will know** — the figure the next review repeats.

An item that cannot reach step 2 is not an item. Put it under "checked and fine", or
under "set up to unlock more" when the reader can switch on what is missing.

## Three kinds of review

| Kind | Range | Items | Leads with |
|---|---|---|---|
| Monthly | the last full month | up to 8, plus Search and the action table | the short version: one figure, top three |
| Weekly | the last Monday–Sunday | up to 4 | what changed against the week before, and last week's fixes |
| Custom | the dates the person picked | as monthly | the same as monthly, for their window |

For a weekly review, a figure only counts as a change when the week has enough to
compare: at least 30 visits in the segment, and say "too few to call" otherwise. Small
sites get monthly depth only.

## Order of work

### 0. Can the data be trusted?
- `cvl_whoami`, then `cvl_install_verify`: if the tag is not sending, the review is one
  line saying so and how to fix it. Stop there.
- `cvl_kpi` for the window and the one before it. Read each figure's state; a figure that
  is not "ok" does not exist, it is never zero.
- **Clean the base before judging any rate.** Visits that likely cannot buy pull every
  rate down and hide real leaks.
  - `cvl_traffic_breakdown` with `by` set to `country`, `hour`, `device`, `source` and
    `landing_page`: visits, visits that converted, the share of new visits and the
    median engaged time per row. `source` is one of the site's nine traffic sources (as
    Traffic › Sources shows them), not a referring site. Visits from countries the site
    does not serve cannot buy there; fixed hours with bursts of new visits and no results
    likely cannot buy.
  - `cvl_page_conversions` with `source` set to each large source from that read gives
    its landing pages with visits and results, but no engaged time. Put it beside the
    `landing_page` rows above, which carry engaged time across all sources: one source
    sending thousands of visits to one landing page with almost no engaged time and no
    results is likely a monitor, a scraper or a prefetch, not shoppers.
  - Name each group, take it out of every rate, and give the headline rate with and
    without it, each with its denominator. When the tools cannot separate a group, say
    so; never estimate its size.

**Big sites.** A read that would scan too much answers 409 and names a smaller window
that fits. Split the range into those windows, add up counts, and recompute rates from
the summed counts. Never average two rates. If a read fails with a fault on our side,
retry it on a shorter window and say which part could not be read.

### 1. Where results come from
- `cvl_page_baselines` with `type` home, category_listing, product, service or the
  site's own kinds: how each kind of landing page sells and which pages fall short.
  A page "falls short" only when the gap would happen by chance less than 1 in 20 times.
- `cvl_page_conversions` with `source` set to paid, then to each other source.
- `cvl_attribution` for which channels earn the results.

### 2. The funnel step that loses the most people
- `cvl_funnels_list`, then `cvl_funnel_report` with `device` phones and computers
  separately. Name the step with the largest loss against what is normal for this site,
  and say what people did instead (back to the list, search, cart opened and closed).
- Shops: `cvl_checkout_health` (do add to cart and payment work) and
  `cvl_checkout_values` with `bucket` 25 or 50. Compare the order rate below and above
  the free-delivery line the site states on its pages (read it with `cvl_page_content`).
- Lead sites: landing page → service page → enquiry tap. Name the page that turns
  visits into enquiries best.

### 3. Pages that sell below their kind — find the reason on the page
For each page that falls short, open it before guessing:
- `cvl_page_content` for its words. Check the description matches the product.
- `cvl_heatmap` with `device` mobile for what people tap. Many taps on "Notify me",
  "Sold out" or a waitlist button mean the item could not be bought, even when the shop's
  feed says it is in stock. Ads and Google Shopping keep sending people to such pages;
  say how many paid and Shopping landings went there.
- Test price, stock, description length and photo count against this site's own
  pages before naming any of them. Do not claim a cause the page does not show.

**Shops: products against their sister products.** A product can sell far below products
like it while its kind of page looks fine.
- `cvl_page_types` with `type` `["product"]` and `with_views` lists the busiest product
  pages. Its views are always the last 30 days, whatever the review's window: use them to
  pick pages, never quote them as the window's.
- For the top 20, `cvl_funnel_report` with `steps` (a `pageview` step whose `path` is
  the page, then `add_to_cart`) gives the share of visits that added to cart. A step's
  `path` matches every page whose path contains it, so `/products/shoe` also counts
  `/products/shoe-blue`: say so when a sister's path starts with the page's. If
  `add_to_cart` comes back in `unknown_events`, the site does not send it: report the
  check as not measured, never as zero.
- Compare each with its sisters on this site: the same brand, range or price band, read
  from each page with `cvl_page_content`. Flag a page with at least 100 visits whose add
  rate is under a fifth of its sisters' median, and quote both rates with their counts.
- Read a flagged page with `cvl_page_content`: a wrong description, name or tags, no
  price, out of stock, no images. If it gets paid visits, the ad or Shopping listing may
  promise what the page does not show: a thing to check, not a cause.

### 4. Where paid visits land, and whether to move them
- `cvl_page_conversions` with `source` paid, and `cvl_kpi` with `campaign` for each
  campaign.
- Compare campaigns **on the same landing page** before blaming the page. If one
  campaign sells and another does not on the same page, the problem is who the ad
  reaches, not the page: say so and do not move it to another page.
- Move paid visits only when the same audience sells better on another page; the worth
  is the difference in rates times the visits, labelled Estimate.
- Paid visits from countries the shop does not serve are waste; count them.
- Without the ad account's cost, say what each campaign brought, not what it cost.

### 5. Where people struggle — without claiming lost sales
- `cvl_behavior_report`, `cvl_dead_clicks` and `cvl_rage_clicks`.
- **Check for busy shoppers first.** Compare the order rate of visits with rage or dead
  clicks with similar visits on this site. If they buy as much or more, they are people
  about to buy, not lost sales. Never say that getting stuck costs sales unless a
  before-and-after or that comparison shows it.
- What is worth reporting: a control that never answers (an Add button that adds
  nothing, checked with `cvl_replay_moment` on that element), a swipe area that does not
  move, text people tap expecting a link (a price, a phone number, an address).
- When rage clicks show "element not recorded", place them by the page and the click
  just before; do not name an element.

### 6. Above the fold on phones
- `cvl_page_attention` for the share of phone visits that reach each part of the page,
  and `cvl_heatmap` for where the first taps land.
- `cvl_crawl_page` with `screenshot` for a picture of the page. Say plainly that the
  crawl does not yet record where each button sits on a phone screen; describe what the
  screenshot shows (price and Add to cart below the first screen, a header taking a third
  of it, a popup covering it) and how many visits never scroll to it.
- When a popup is on the page, check with `cvl_site_search` whether searches typed
  while it opens are sent less often than the rest.

### 7. Search
- `cvl_seo_overview`: is Search Console connected, how old is its data. Not connected is
  an item on its own when Google brings real visits.
- `cvl_seo_search_console` with `by` query and with `by` page: searches in positions 4–20,
  pages shown often and clicked rarely (read their title), several pages competing for
  one search.
- `cvl_seo_opportunities` and `cvl_seo_competitors`: searches with volume where rivals
  rank and the site does not, grouped into topics, each with the page that should own it.
- `cvl_seo_backlinks`: compare snapshots. When linking sites jump several times over
  between two snapshots, read the newest domains and their spam score before calling it
  growth. If they are spam, say so, suggest checking Search Console for a manual action,
  and keep a disavow file ready. Do not count spam as progress.
- `cvl_seo_drafts` and `cvl_seo_brief`: briefs and drafts that are ready and unused, their
  age, and whether the target page has changed since.
- Compare Google Shopping visits and orders with normal Google results on this site.
  When Shopping brings more, protect the product feed before chasing rankings.
- AI assistants: visits from them and how often they buy or enquire.

### 8. What not to chase
Name sources, countries, pages and searches that bring visits and almost never results,
and what growing them would and would not do: searches the business cannot serve (opening
hours it does not keep, products it does not sell, places it is not), markets it does not
deliver to, generic terms owned by marketplaces.

### 9. Write it — the page design

Build the review as pages, in this order:

1. **Cover** — the site, the window, three figures: results, the real result rate,
   and one more the owner cares about.
2. **The short version** (the manager's page) — three tiles (results; the result rate
   before and after cleaning; anything that makes every rate a floor) and a table:
   what to change · worth · effort · who. At most six rows.
3. **Can we trust the numbers?** — automated visits taken out, results the data cannot
   see (for example shoppers who reject cookies vanish from the cart and order
   counts), and when counting began. Say how each one moves the headline.
4. **One leak per page**, ranked:
   - A title that is the conclusion, with one number, about 15 words at most.
   - One comparison in big type with its counts underneath ("0.5% vs 1.0%", then
     "2,000 visits vs 30,000"; made-up numbers).
   - One chart that shows that comparison and nothing else.
   - The whole chain, one or two sentences a step (about 35 words at most), so the
     reader can follow the reasoning, not just the conclusion:
     **Saw** (the counts and their evidence class) · **Compared** (the baseline it is judged against) ·
     **Why** (the cause and the evidence for it) · **Ruled out** (what else could
     explain it and why it does not, or how likely the gap is luck; leave out when
     nothing) · **Worth** (labelled Estimate, measured or not measured, with the
     arithmetic on one line underneath) · **Fix** (who and how big) · **Check** (the
     figure, today's value, and what would show it worked).
   - A footnote: window, sample, method, and the plain question that rebuilds the
     page through the MCP ("Ask your AI: …").
   - A phone screenshot when the cause is visible on the page; say what the
     screenshot does and does not show.
5. **Checked and fine · not worth chasing · set up to unlock** — one page, three
   lists. Non-findings live here, worded as reassurance tied to the comparison that
   cleared them ("visits with repeated taps ordered at 2.1% against 1.9% for visits
   without them, made-up numbers; no sign the tapping loses orders"), never as a leak page
   whose title contradicts itself. "Set up to unlock" lists only what the reader can
   switch on today, in Convertlyft or their own tools (connect Search Console, tag ad
   links with campaign names, mark an event as the result, mark the team's own
   devices under Settings › Kept out of your numbers), each with what it
   unlocks. Never a Convertlyft gap (ad cost, AI-mention tracking, map-pack
   insights) and never waiting ("a few more weeks of data"); those go to the "our
   side" box or nowhere. No such item: drop the list.
6. **Do these next** — the ranked table with how each will be checked, and a separate
   "our side" box for faults in Convertlyft itself.
7. **Get this yourself** — the questions, in plain words, not tool names.

A weekly review keeps pages 2, 4 (at most four) and 6. A site with too little data
gets a short review that says so on its first page and leads with what is fixable.

Rules for the words:
- Plain words; no "matched peers", "PDP", "CLP", "z", "p75". Say "similar visits",
  "product page", "a 1-in-20 chance it is luck".
- No percentage without its counts. Money only as Estimate with its method.
- Every figure carries its evidence class. Never put a measured count and an indexed or
  estimated figure in one sentence without saying which is which; search volumes and
  traffic estimates are always "estimated".
- Every claim about the page itself (prices, opening hours, "sold out", stars,
  "since" a founding year) must be checked on the page. Badges with no source (stars, counts of
  staff, years) are questions for the owner, not facts to repeat.

### 10. Check every number
Before stating any number, run `cvl_check_claim` with the sentence and the receipts
of the answers it came from. Write the sentence with the figure named the way the
answer names it, and the figure copied exactly as returned; a plain-language
paraphrase of the figure's name can fail the check even when the number is right.
Drop a sentence that fails rather than soften it.

## Gotchas found in real runs

- Find a tool's exact name with `cvl_search_tools` before calling it; guessed names fail.
- `cvl_funnel_report` matches a step's `path` as part of the page path (`/products/shoe`
  also counts `/products/shoe-blue`). Do not rely on any other
  way of matching pages in a step; check the step counts look like page visits.
- `cvl_kpi` with a `campaign` that does not exist answers with zeros rather than an
  error. Take campaign names from an answer that listed them (for example
  `cvl_page_conversions` with `source` paid, or `cvl_attribution`) before filtering.
- Search Console data runs a few days behind and cannot take a custom range: label
  search figures with their own window, not the review's.
- A lead site rarely carries a value per enquiry: price leads only when the owner gives
  one, otherwise count enquiries.
- On a big site, reads over long windows can fail on our side instead of answering 409:
  retry on a shorter window and add up the counts.

## Tools

| MCP tool | REST twin | Scope |
|---|---|---|
| `cvl_whoami` | `GET https://convertlyft.example/api/tools/cvl_whoami` | none |
| `cvl_install_verify` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_install_verify` | `workspaces:read` |
| `cvl_kpi` | `GET https://convertlyft.example/api/tools/cvl_kpi` | `sessions:read`, `reports:read` |
| `cvl_traffic_breakdown` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_traffic_breakdown` | `sessions:read` |
| `cvl_page_baselines` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_page_baselines` | `sessions:read` |
| `cvl_page_conversions` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_page_conversions` | `sessions:read` |
| `cvl_page_types` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_page_types` | `reports:read` |
| `cvl_attribution` | `GET https://convertlyft.example/api/tools/cvl_attribution` | `sessions:read`, `reports:read` |
| `cvl_funnels_list` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_funnels_list` | `reports:read` |
| `cvl_funnel_report` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_funnel_report` | `reports:read` |
| `cvl_checkout_health` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_checkout_health` | `sessions:read` |
| `cvl_checkout_values` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_checkout_values` | `sessions:read` |
| `cvl_page_content` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_page_content` | `reports:read` |
| `cvl_heatmap` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_heatmap` | `sessions:read` |
| `cvl_page_attention` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_page_attention` | `sessions:read` |
| `cvl_behavior_report` | `GET https://convertlyft.example/api/tools/cvl_behavior_report` | `sessions:read` |
| `cvl_dead_clicks` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_dead_clicks` | `sessions:read` |
| `cvl_rage_clicks` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_rage_clicks` | `sessions:read` |
| `cvl_replay_moment` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_replay_moment` | `replays:read`, `sessions:read` |
| `cvl_crawl_page` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_crawl_page` | `reports:read` |
| `cvl_site_search` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_site_search` | `sessions:read` |
| `cvl_seo_overview` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_seo_overview` | `reports:read` |
| `cvl_seo_search_console` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_seo_search_console` | `reports:read` |
| `cvl_seo_opportunities` | `GET https://convertlyft.example/api/tools/cvl_seo_opportunities` | `reports:read` |
| `cvl_seo_competitors` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_seo_competitors` | `reports:read` |
| `cvl_seo_backlinks` | `GET https://convertlyft.example/api/tools/cvl_seo_backlinks` | `reports:read` |
| `cvl_seo_drafts` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_seo_drafts` | `reports:read` |
| `cvl_seo_brief` via `cvl_call_read` | `GET https://convertlyft.example/api/tools/cvl_seo_brief` | `reports:read` |
| `cvl_check_claim` | `GET https://convertlyft.example/api/tools/cvl_check_claim` | none |
| `cvl_search_tools` | none (MCP only) | none |
| `cvl_call_read` | none (MCP only) | none |
