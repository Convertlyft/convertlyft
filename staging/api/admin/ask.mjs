import { adminRoute } from '../_lib/admin-guard.mjs';
import { WINDOW_DAYS, askTab, windowDays } from '../_lib/admin-ops-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/ask?days=7 — tab 9, Ask & MCP (decisions §1.1, Q11). Turns,
 * refusals and entry from ask_turns (never the question or the answer); MCP
 * tool calls and their OAuth client from api_audit + its rollup.
 *
 * Ask is switched off by the owner (packages/db/src/ask-switch.ts: on only when
 * CVL_ASK_ENABLED=1). That is a decision, not an outage, so the tab says
 * "Off (by owner)". This reads the switch as this deployment sees it, the same
 * variable staging/api/s/[token].mjs reads.
 *
 * Cost per turn comes from the metering lane's vendor_calls (0265), read as
 * sums through admin_private.vendor_call_costs (0262). A call whose vendor did
 * not report a cost is counted apart, never as $0.
 */
export function askState(env = process.env) {
  return { state: env.CVL_ASK_ENABLED === '1' ? 'on' : 'off_by_owner', switch: 'CVL_ASK_ENABLED' };
}

export default adminRoute(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  const days = windowDays(url.searchParams.get('days'));
  if (days === null) return json(res, 400, { error: 'bad_window', allowed: WINDOW_DAYS });
  const tab = await askTab(days);
  return json(res, 200, {
    ...tab,
    ask: askState(),
  });
});
