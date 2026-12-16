import { quoteSerpBatch } from './seo-client.mjs';

/**
 * What tracking a site in SEVERAL markets costs, per market and in total.
 *
 * THE OWNER ASKED TO SEE THIS. They asked for other countries, were told it
 * multiplies what the data provider charges, chose it anyway, and asked for the
 * cost to be visible. So the requirement here is narrower than "produce a
 * number": every figure on the screen has to be one an owner could reproduce,
 * and it has to name what it was computed from.
 *
 * NO NEW ARITHMETIC LIVES IN THIS FILE. `quoteSerpBatch` is the single-market
 * quote and has been since the depth screen shipped —
 *
 *     usdPerRun   = keywords x pagesForDepth(depth) x ratePerPage
 *     usdPerMonth = usdPerRun x runsPerMonth
 *
 * — and this calls it once per market and adds the results up. That is the
 * whole of the multi-market cost model. The rate is the vendor's own live price
 * (`price.serp.task_post.priority_normal`, per request) when the free
 * pre-flight read it, and the pinned $0.0006 measured 2026-08-13 when it did
 * not; `basis` says which, in the same breath as the figure, and there is only
 * one rate because there is only one account.
 *
 * WHY THE MARGINAL COST OF A MARKET NEEDS NO SEPARATE ESTIMATE. The total is a
 * plain sum over markets, so adding one changes the total by exactly that
 * market's own `usdPerMonth`. "Adding the United States costs $X a month on
 * top" is therefore the candidate market's own line, not a second calculation
 * that could disagree with the first. `rank-market-quote.test.ts` asserts the
 * additivity rather than leaving it as a claim in this comment.
 *
 * IT PRICES WHAT WILL ACTUALLY BE SAVED, NOT WHAT WAS TYPED. `keywordsPriced`
 * clamps to the same ceiling the server enforces, because a quote for 250
 * keywords is a price for a save the server then refuses — the owner reads a
 * real-looking figure for a thing that did not happen. The clamp is reported
 * (`keywordsOverCap`) so the screen can say the limit rather than hide it.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. It does not average anything across
 * markets, and nothing that does may be added to it. A COST is one of the few
 * quantities that legitimately adds up across markets; a POSITION is not, and
 * the refusals in `competitor-rollup.js` and `position-moves.js` are about
 * exactly that distinction.
 */

/**
 * How many rank checks an average month holds: one a week (`rank-cron`,
 * `0 2 * * 1`), 52 weeks over 12 months, about 4.33. A calendar month holds
 * four or five Mondays, so a figure priced on this is ABOUT a month, and the
 * screen says so.
 *
 * It was 30, one check a day, until 2026-10-06. S20 made the check weekly and
 * the monthly price stayed about seven times the bill. The browser's own quote
 * (`src/dashboard/seo/rank-market-view.js`) carries the same number, and
 * `tests/rank-quote-weekly.test.ts` holds the two equal.
 */
export const RANK_CHECKS_PER_MONTH = 52 / 12;

/**
 * Checks an average month holds AT EACH SCHEDULE (wave 2 P3; the batch asks
 * `rankMarketsDueOn`): daily every day, weekly on Mondays, monthly on the first
 * Monday, manual never. The browser's `rank-schedule.js` carries the same four.
 */
export const CHECKS_PER_MONTH_BY_SCHEDULE = { daily: 365 / 12, weekly: RANK_CHECKS_PER_MONTH, monthly: 1, manual: 0 };

/** Mirrors MAX_KEYWORDS in seo-guards.mjs — the server refuses above this. */
export const MAX_KEYWORDS_PER_MARKET = 200;

/** What will actually be saved for one market, and whether that is less than
 *  what was asked for. */
export function keywordsPriced(count) {
  const asked = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return {
    priced: Math.min(asked, MAX_KEYWORDS_PER_MARKET),
    over: Math.max(0, asked - MAX_KEYWORDS_PER_MARKET),
  };
}

/**
 * @param {{ markets: ReadonlyArray<{locationCode:number, languageCode:string,
 *           device:string, keywords:number, depth:number}>,
 *           runsPerMonth:number, usdPerPage?:number|null }} input
 */
export function quoteRankMarkets(input) {
  const markets = (input.markets ?? []).map((market) => {
    const { priced, over } = keywordsPriced(market.keywords);
    return {
      locationCode: market.locationCode,
      languageCode: market.languageCode,
      device: market.device,
      // How many of the keywords asked for did not fit. Zero on every ordinary
      // save; above zero the screen owes the owner the limit in words.
      keywordsOverCap: over,
      ...quoteSerpBatch({
        keywords: priced,
        depth: market.depth,
        // A market's OWN cadence when it names one; the caller's otherwise.
        runsPerMonth: market.runsPerMonth ?? input.runsPerMonth,
        usdPerPage: input.usdPerPage,
      }),
      ...(market.schedule ? { schedule: market.schedule } : {}),
    };
  });
  // The rate and its label belong to the ACCOUNT, not to a market, so they come
  // from a quote made on the same inputs rather than from the first market —
  // which would leave an owner tracking nothing with no rate named at all, and
  // nothing to price their first country against.
  const rate = quoteSerpBatch({
    keywords: 0,
    depth: 0,
    runsPerMonth: input.runsPerMonth,
    usdPerPage: input.usdPerPage,
  });
  return {
    markets,
    runsPerMonth: rate.runsPerMonth,
    usdPerRun: markets.reduce((total, market) => total + market.usdPerRun, 0),
    usdPerMonth: markets.reduce((total, market) => total + market.usdPerMonth, 0),
    // The dearest batch day: every scheduled market falls due on the first
    // Monday of a month, so this is what the daily ceiling has to hold.
    worstDayUsd: markets.reduce((total, market) => total + (market.runsPerMonth > 0 ? market.usdPerRun : 0), 0),
    keywordsOverCap: markets.reduce((total, market) => total + market.keywordsOverCap, 0),
    live: rate.live,
    basis: rate.basis,
  };
}
