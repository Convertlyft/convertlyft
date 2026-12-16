// Agent Surface S11 (D26, Q9; owner 2026-10-08) — the room's own actions with the
// room's own chain behind them, for the machine door. `cvl_seo_run_flow` and
// `cvl_seo_make_brief` run exactly what the room's buttons run, and every purchase
// passes the chain's gate (`spend` in seo-flow-chain.mjs: 0245's platform ceiling,
// then this site's daily ceiling) and is metered like the room's.
//
// A MODULE OF ITS OWN, handed to the catalogue by the MCP doors
// (apps/mcp-server/lib/tools/seo-room.ts `provideRoomChain`) rather than imported
// by it: the catalogue is also bundled into connect-server for Ask, and the chain
// reaches modules that name tables that pool's role must never touch (0211).
import { DataForSeoError, DFS_BASE, hasDataForSeoCredentials } from './seo-client.mjs';
import { createFlowChain } from './seo-flow-chain.mjs';
import { budgetGate, DEFAULT_DAILY_OPERATOR_COST_CAP_USD, holdForAction, withPlatformHolds } from './seo-guards.mjs';
import { createRankActions } from './seo-actions-rank.mjs';
import { meterRunCost } from './seo-meter.mjs';
import { createRoomActions } from './seo-room-actions.mjs';

/** seo-server.mjs SEO_RUN_TYPE, spelled here so the door does not load the room's server. */
const SEO_RUN_TYPE = 'seo_manual_pull';

/**
 * CVL-388 S2: Check now (`run-rank-now`) for cvl_seo_check_now, behind the gates the room's
 * press passes (seo-server.mjs paidPrelude): configured, 0245's block, this site's day.
 */
function rankDoor({ pool, env, dfsCtx, configured }) {
  const meter = (ws, costUsd, facts) => meterRunCost(pool, ws, SEO_RUN_TYPE, costUsd, facts);
  async function paidPrelude(ws, usdMax, holdUsd = usdMax) {
    if (!configured) return { status: 503, body: { error: 'not_configured', reason: 'The search-data provider is not configured on this machine, so nothing was bought.' } };
    // CVL-712: the platform hold first, as spendBlock was (the room's press takes it the same way), held until the action ends.
    // Never below the press's own figure (review of the stack, finding 6; as the chain's spend() since #1928 r2).
    const blocked = await holdForAction(pool, ws, Math.max(usdMax, holdUsd), env);
    if (blocked) return { status: 402, body: blocked };
    const { rows: [s] } = await pool.query(
      `select cvl_site_day_spend($1)::text as spend, (select operator_daily_cost_cap_usd::text from workspaces where id = $1) as cap`, [ws]);
    const capUsd = s?.cap != null ? Number(s.cap) : DEFAULT_DAILY_OPERATOR_COST_CAP_USD;
    const verdict = budgetGate({ spendUsd: Number(s?.spend ?? 0), capUsd, usdMax });
    return verdict.action === 'abort' ? { status: 402, body: { error: 'budget_exceeded', reason: verdict.reason } } : null;
  }
  async function meterRefusal(ws, error, facts) {
    const charged = error instanceof DataForSeoError ? error.envelope?.costUsd : null;
    if (typeof charged === 'number' && Number.isFinite(charged) && charged > 0) await meter(ws, charged, facts);
  }
  const actions = createRankActions({ pool, dfsCtx, bust: () => {}, meter, meterRefusal, paidPrelude });
  return Object.fromEntries(Object.entries(actions).map(([name, fn]) => [name, (...args) => withPlatformHolds(pool, () => fn(...args))]));
}

/** @param deps { pool (pg-shaped: query -> {rows}), env, isFlagOn? (the door's runtime flag reader; none reads off) } */
export function doorRoomActions({ pool, env, isFlagOn }) {
  const dfsCtx = { env, baseUrl: env.DATAFORSEO_BASE_URL ?? DFS_BASE };
  const configured = hasDataForSeoCredentials(env);
  const chain = createFlowChain({ pool, env, dfsCtx, configured, isFlagOn });
  return { ...createRoomActions({ pool, bust: () => {}, chain }), ...rankDoor({ pool, env, dfsCtx, configured }) };
}
