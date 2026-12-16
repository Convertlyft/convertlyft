// What one press on an Authority screen reserves, in US dollars, BEFORE it is
// pressed — the figure the "about $X" confirm shows and the figure the server
// hands to `paidPrelude` (the budget gate). One module so the two cannot
// drift: the screen imports it, `seo-actions-authority.mjs` imports it, and
// `tests/seo-authority-prices.test.ts` reads seo-actions-paid.mjs's own
// prelude expressions and fails if the three older checks stop matching.
//
// NO FIGURE HERE IS INVENTED. Each one is a published or measured rate:
//   BACKLINKS   $0.024 per request + $0.000036 per row. Read off the vendor's
//               own price map on 2026-08-18 for summary, domain_intersection,
//               domain_pages_summary and the timeseries endpoints
//               (.claude/skills/cvl-conversion-operator/reference/dataforseo.md
//               §2), and the uniform Backlinks API rate open-seo prices every
//               backlinks endpoint with (open-seo src/server/lib/dataforseo/
//               pricing.ts, BACKLINKS_TASK_USD / BACKLINKS_ROW_USD). It is
//               the formula refresh-backlinks and refresh-link-gap already
//               reserve with.
//   AI MENTIONS $0.10 per request + $0.001 per row (same reference §2, and
//               refresh-ai-visibility's prelude).
//   ANSWERS     One assistant's answer to one question, per assistant, with
//               and without web search. These are MEASURED billed costs, not a
//               list price: open-seo pricing.ts LLM_RESPONSE_USD, read Sep 2026
//               from the vendor's per-task bills at the 4,096-token answer cap
//               and padded about 1.25x, so they are an upper bound. The real
//               charge is metered from the vendor's own envelope afterwards,
//               as for every paid press.
// The real spend is never this figure: it is the `cost` the vendor's reply
// carries, written to the ledger by `meter`.

export const BACKLINKS_USD_PER_REQUEST = 0.024;
export const BACKLINKS_USD_PER_ROW = 0.000036;
export const AI_MENTIONS_USD_PER_REQUEST = 0.1;
export const AI_MENTIONS_USD_PER_ROW = 0.001;

/** Rows each check asks for, as the handlers send them. */
export const BACKLINK_SUMMARY_ROWS = 10; // refresh-backlinks: 0.024 + 0.000036 * 10
export const LINK_GAP_ROWS = 100; // refresh-link-gap: LINK_GAP_ROW_LIMIT
export const AI_MENTION_ROWS = 50; // refresh-ai-visibility: limit
/** P6 — one bought list is the 100 most important rows of that kind. */
export const BACKLINK_LIST_ROWS = 100;
/**
 * Wave 3 — the new-vs-lost history asks for this many days (one year up to
 * yesterday, both ends counted). Priced per day asked, as open-seo prices the
 * same endpoint (pricing.ts: `history: backlinksUsd(daysInclusive(...))`); the
 * reply is monthly, so this is an upper bound and the metered cost is lower.
 */
export const BACKLINK_HISTORY_DAYS = 366;

export const backlinksUsd = (rows) => BACKLINKS_USD_PER_REQUEST + BACKLINKS_USD_PER_ROW * rows;

/** P8 — measured upper bound per assistant (see the header). */
export const ANSWER_USD = Object.freeze({
  chat_gpt: Object.freeze({ webSearch: 0.09, noSearch: 0.05 }),
  claude: Object.freeze({ webSearch: 0.18, noSearch: 0.08 }),
  gemini: Object.freeze({ webSearch: 0.11, noSearch: 0.05 }),
  perplexity: Object.freeze({ webSearch: 0.04, noSearch: 0.04 }),
});

/** What asking these assistants one question reserves. Unknown names cost nothing because they are never sent. */
export function promptUsd(models, webSearch) {
  let total = 0;
  for (const m of new Set(models ?? [])) {
    const price = ANSWER_USD[m];
    if (price) total += webSearch ? price.webSearch : price.noSearch;
  }
  return Math.round(total * 1e6) / 1e6;
}

/**
 * Wave 4 (B) — one AI visibility check in depth, per answer source asked
 * (Google AI Overview everywhere, ChatGPT too in the US in English): the
 * answers ($0.10 + $0.001 x 50 rows), the per-source totals and the most
 * cited pages (one result row each, $0.101: open-seo pricing.ts
 * LLM_MENTIONS_ONE_ROW_USD, measured), and with rivals named one comparison
 * ($0.101 again). Same published rate as refresh-ai-visibility above.
 */
export const AI_ONE_ROW_USD = AI_MENTIONS_USD_PER_REQUEST + AI_MENTIONS_USD_PER_ROW;
export function aiLookupUsd(platforms, rivals = 0) {
  const per = AI_MENTIONS_USD_PER_REQUEST + AI_MENTIONS_USD_PER_ROW * AI_MENTION_ROWS + 2 * AI_ONE_ROW_USD + (rivals > 0 ? AI_ONE_ROW_USD : 0);
  return Math.round(per * new Set(platforms ?? []).size * 1e6) / 1e6;
}

/** The reservation for each Authority press, by action name. */
export function authorityCheckUsd(action, opts = {}) {
  switch (action) {
    case 'refresh-backlinks':
      return backlinksUsd(BACKLINK_SUMMARY_ROWS);
    case 'refresh-link-gap':
      return backlinksUsd(LINK_GAP_ROWS);
    case 'refresh-ai-visibility':
      return AI_MENTIONS_USD_PER_REQUEST + AI_MENTIONS_USD_PER_ROW * AI_MENTION_ROWS;
    case 'buy-backlink-list':
      return backlinksUsd(opts.kind === 'history' ? BACKLINK_HISTORY_DAYS : BACKLINK_LIST_ROWS);
    case 'ai-brand-lookup':
      return aiLookupUsd(opts.platforms, opts.rivals?.length ?? 0);
    case 'ask-assistants':
      return promptUsd(opts.models, opts.webSearch !== false);
    default:
      return null;
  }
}

/** "about $0.028" — two decimals from ten cents up, three below, never "$0.000". */
export function aboutUsd(usd) {
  const n = Number(usd);
  if (!Number.isFinite(n) || n <= 0) return null;
  const shown = n >= 0.1 ? n.toFixed(2) : n >= 0.001 ? n.toFixed(3) : '0.001';
  return `about $${shown}`;
}
