---
name: reading-page-behaviour
description: Reads what people did on one page from the workbench's page tools — the elements they clicked, rage and dead clicks, how far they scrolled and where outbound clicks went — by device, with the sample size and the known limits of each figure, and turns it into a hypothesis for the page. Use when asked what people click on a page, why nobody clicks a button, where people get stuck on a page, whether people scroll to a section, which pages frustrate people, or where outbound clicks go.
routing: heatmap, click map, what do people click, rage click, dead click, scroll, how far do people scroll, outbound, where do clicks go, stuck on the page
---

# Reading page behaviour

Behaviour shows WHERE people clicked, scrolled and stalled. It never shows WHY. Every reading here is a
hypothesis until a recording or a test confirms it. Method from the product skills reading-behaviour-data
and finding-ux-friction.

Every page tool names its site: `--site=<name>` in the terminal, `site` in Ask. The dates are the screen's.

## Steps

1. **Pick the page.** `wb pages --site=<name>` (Ask: `workbench_pages`): the pages with the most clicks. Or
   start from the friction list (step 4) or a funnel step that loses people.
2. **What was clicked.** `wb heat <path> --site=<name>` (Ask: `workbench_heat`), then once per device
   (`--device=desktop`, `--device=mobile`). Each row: the element's name, its selector, clicks, rage
   clicks, dead clicks, and the visits that clicked it. The header gives the visits that clicked anything.
3. **How far people scrolled.** `wb scroll <path> --site=<name>` (Ask: `workbench_scroll`): of the visits
   that opened the page, how many reached 25, 50, 75, 90 and 100 percent. This is also the page's
   denominator: visits that opened it.
4. **Where people are frustrated.** `wb friction --site=<name>` (Ask: `workbench_friction`): rage and dead
   clicks per page, busiest first.
5. **Where outbound clicks go.** `wb outbound --site=<name>` for the whole site, or `wb outbound <path>
   --site=<name>` from one page (Ask: `workbench_outbound`): destination sites only.
6. **Turn it into a hypothesis.** One sentence each: what people did, on how many visits, what it might mean,
   and what would confirm it (a recording, a test, a funnel). Then checking-numbers.

## Read each figure honestly

- **Sample size first.** Under 30 clicks on an element, say "too few clicks to read". Quote the visits and dates.
- **Names cover 2 days.** A row without a name (it shows its key) was not clicked in the last 2 days of the
  range; its counts are still right.
- **One button, several rows.** The same name and selector can appear on several rows (the page drew it in
  different places or states). Read them together; do not add their visits (one visit can be in both).
- **Share of what.** Clicks per element against visits that CLICKED is not the share of visits that opened
  the page. For "how many visitors used the button", divide the element's visits by the scroll answer's
  visits that opened the page, and say which denominator you used.
- **Dead clicks run high.** A press that clears a field or starts a download counts as a click nothing
  answered. Read dead clicks on links, buttons and images; distrust them on form fields and download links.
- **Rage clicks** (fast repeated presses) are the stronger signal of a control that did not answer.
- **Scroll share** counts visits that left no scroll reading as reaching nothing. When comparing with the
  app, say the app counts only visits with a reading.
- **Estimates.** Visits marked "est." are estimates above 4,096 distinct visits.
- **Counts start** on the day the answer names; a range that starts earlier has no counts before it.
- **A slow or refused answer** (60-second limit) means fewer days or one device: do that, never retry unchanged.

## Example (invented data)

> example.com /pricing, 28 days (live), desktop: 1,840 visits clicked something. The top element is the
> plan switch (`button#billing-toggle`): 2,210 clicks from 960 visits, 140 rage clicks. Scroll: 3,100 visits
> opened the page; 1,200 (39%) reached the plan table at 50%. Hypothesis: the plan switch does not answer
> fast enough on desktop (140 rage clicks); a recording of a rage-click visit would confirm.
