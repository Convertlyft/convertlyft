// THE VENDOR-COST METER — one statement for every vendor dollar a workspace's
// day is charged with.
//
// Upsert-and-add on (workspace, run_type, run_date): the day's row accumulates
// and a duplicate fire never creates a second. `operator_runs.cost_usd` is the
// ledger the per-workspace daily ceiling sums whatever the run_type
// (seo-server.mjs daySpend + budgetGate; workspaces.operator_daily_cost_cap_usd,
// $5 platform default), so anything metered here counts against that ceiling.
//
// Moved out of seo-server.mjs `meter()`, which now calls it, so the judgement
// model's spend goes through the SAME write as the SEO pulls rather than a
// copy of it. `pool` is anything with query(sql, params): the pg.Pool the SEO
// service holds, or the PgDriver the watcher sweep holds.

import { recordVendorCall, vendorOfRunType } from './vendor-calls.mjs';

/**
 * C18: credits per vendor dollar, mirrored from packages/db/src/plans.ts for the
 * SEO service (plain Node, no TypeScript) — the rate the 0265 trigger charges
 * at. tests/seo-rank-check-now-quote.test.ts holds the two equal.
 */
export const CREDITS_PER_VENDOR_USD = 3_000;

/** usage.ts creditsFor, mirrored: what a vendor dollar figure costs in credits. */
export const creditsForUsd = (usd) => Math.ceil(Number((usd * CREDITS_PER_VENDOR_USD).toFixed(6)));

/** The crawler's model passes, metered from its run's `jev.costUsd` when the crawl lands done: since PT23 the five judgements only (jevCostOf; owner rulings PT-Q2 and PT-Q8 (a)). */
export const JEV_CRAWL_RUN_TYPE = 'jev_crawl';

/** The errors room's owner placement (apps/connect-server/lib/error-owner-jev.ts). */
export const JEV_ERROR_OWNER_RUN_TYPE = 'error_owner_jev';

/**
 * 0265: the call is RECORDED first (vendor_calls — the row that charges
 * credits and that the reconciliation sums), then the legacy figure lands on
 * operator_runs for the per-site daily valve. `facts` is whatever the caller
 * knows beyond the cost (endpoint, task id, tokens, the served model); the
 * vendor is derived from the run type when the caller does not name one.
 */
export async function meterRunCost(pool, ws, runType, costUsd, facts = {}) {
  if (!(costUsd > 0)) return; // zero-cost (sandbox, free readbacks) lands nothing
  const vendor = facts.vendor ?? vendorOfRunType(runType);
  await recordVendorCall(pool, {
    ...facts,
    workspaceId: ws,
    vendor,
    feature: `run:${runType}`,
    costUsd,
    // Jev returns tokens, not a price: its cost is ours, at the published rate.
    costSource: facts.costSource ?? (vendor === 'typesafe' ? 'estimated' : 'vendor'),
  });
  await pool.query(
    `insert into operator_runs (workspace_id, run_type, run_date, status, attempt, cost_usd)
     values ($1, $2, current_date, 'published', 1, $3)
     on conflict (workspace_id, run_type, run_date)
     do update set cost_usd = operator_runs.cost_usd + excluded.cost_usd, updated_at = now()`,
    [ws, runType, costUsd],
  );
}

/** Jev's spend (the crawler's, by default), through the same write. */
export function meterJevCost(pool, ws, usd, runType = JEV_CRAWL_RUN_TYPE, facts = {}) {
  return meterRunCost(pool, ws, runType, usd, facts);
}

/**
 * What a crawl spent at Jev, from the crawler's own `/api/crawl/status` `jev`
 * [removed when published: a note that named a real site or a private business detail]
 * published price, computed by the crawler that made the calls. 0 for a run
 * that did not say — a crawler from before the meter, a free scan — or said
 * something that is not a dollar figure: nothing is billed on a guess.
 *
 * PT23 — LESS THE PAGE-TYPE PASS. The crawler's bill covers two passes, the
 * page-type pass and the five judgements, and names the page-type share as
 * `jev.pageType`. Owner ruling PT-Q2: Convertlyft types pages itself (PT7), so
 * that share is never charged to the customer. Owner ruling PT-Q8 (a): the
 * five judgements are still charged, under this same action. A crawler from
 * before PT23 names no share, and a share whose price is not a figure is
 * ignored: either way the bill is taken whole, never guessed at.
 */
export function jevCostOf(status) {
  const usd = status?.jev?.costUsd;
  if (!(typeof usd === 'number' && Number.isFinite(usd) && usd > 0)) return 0;
  const share = pageTypeShare(status).costUsd;
  return Math.max(0, Number((usd - share).toFixed(9)));
}

/** PT23 — the page-type pass's share of the crawler's bill; zeros when it named none. */
function pageTypeShare(status) {
  const p = status?.jev?.pageType ?? {};
  // A share without a usable price is no share at all: its counts are not taken off either.
  if (!(typeof p.costUsd === 'number' && Number.isFinite(p.costUsd) && p.costUsd >= 0)) {
    return { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  }
  const whole = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  return { calls: whole(p.calls), inputTokens: whole(p.inputTokens), outputTokens: whole(p.outputTokens), costUsd: p.costUsd };
}

/**
 * 0265: the rest of the crawler's `jev` block — its token counts and call
 * count — plus the crawler's run id, for the ledger row beside the cost.
 */
export function jevFactsOf(status, runId) {
  const j = status?.jev ?? {};
  // PT23: the facts describe what is charged, so the page-type share is left out of them too.
  const pt = pageTypeShare(status);
  const whole = (v, less) => (Number.isSafeInteger(v) && v >= 0 ? Math.max(0, v - less) : null);
  return {
    endpoint: '/v1/systemone',
    vendorRequestId: typeof runId === 'string' && runId !== '' ? runId : null,
    inputTokens: whole(j.inputTokens, pt.inputTokens),
    outputTokens: whole(j.outputTokens, pt.outputTokens),
    meta: { calls: whole(j.calls, pt.calls), capped: j.capped === true, ...judgementCountsOf(j.judgements) },
  };
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * noConfidence, buckets in tenths), so a floor is fitted from crawls without asking again. Only whole counts and
 * ten buckets are kept; anything else is left out, never guessed at. Nothing when the crawler sent none.
 */
function judgementCountsOf(judgements) {
  if (!judgements || typeof judgements !== 'object') return {};
  const count = (v) => Number.isSafeInteger(v) && v >= 0;
  const kept = Object.fromEntries(Object.entries(judgements).filter(([, c]) =>
    count(c?.answered) && count(c?.belowFloor) && count(c?.noConfidence)
    && Array.isArray(c?.buckets) && c.buckets.length === 10 && c.buckets.every(count)));
  return Object.keys(kept).length > 0 ? { judgements: kept } : {};
}
