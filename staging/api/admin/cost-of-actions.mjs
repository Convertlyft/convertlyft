import { adminRoute } from '../_lib/admin-guard.mjs';
import { windowDays, WINDOW_DAYS } from '../_lib/admin-ops-store.mjs';
import { AdminStoreUnavailable, adminPool } from '../_lib/admin-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/cost-of-actions?days=7[&ws=<uuid>] — what one action really costs us (SEO
 * marginal gains S2c; owner ruling 2026-10-15, grill Q15). Per action kind (0330
 * vendor_calls.action_kind): how many actions, the typical / 1-in-10 / dearest vendor cost of one,
 * what we paid, what the accounts were charged, and what we absorbed. Platform-wide, or one site
 * with ?ws=. Read only, as cvl_admin, through admin_private.cost_of_actions (0332). Whole UTC days.
 */
export const SOURCE = 'vendor_calls with an action (0330), grouped per action; charged = ceil(billed $ × 3000) once per action, absorbed = billed to Convertlyft';
export const KINDS = ['plan', 'crawl', 'rank-check', 'research', 'ai-visibility', 'background'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v) => (v === null || v === undefined ? null : Number(v));

export async function costOfActions(pool, days, ws = null) {
  const { rows } = await pool.query(
    `select kind, actions, typical_usd, p90_usd, max_usd, cost_usd, charged_credits, absorbed_usd, workspaces,
            (now() at time zone 'UTC')::date - ($1::int - 1) as from_day
       from admin_private.cost_of_actions((now() at time zone 'UTC')::date - ($1::int - 1), $2::uuid)`,
    [days, ws],
  );
  return {
    days, ws, source: SOURCE,
    from: rows[0]?.from_day ? String(rows[0].from_day).slice(0, 10) : null,
    kinds: rows.map((r) => ({
      kind: r.kind, actions: Number(r.actions), typicalUsd: num(r.typical_usd), p90Usd: num(r.p90_usd), maxUsd: num(r.max_usd),
      costUsd: num(r.cost_usd), chargedCredits: Number(r.charged_credits ?? 0), absorbedUsd: num(r.absorbed_usd), workspaces: Number(r.workspaces),
    })),
  };
}

export default adminRoute(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  const days = windowDays(url.searchParams.get('days'));
  if (days === null) return json(res, 400, { error: 'bad_window', allowed: WINDOW_DAYS });
  const wsRaw = url.searchParams.get('ws');
  if (wsRaw && !UUID.test(wsRaw)) return json(res, 400, { error: 'bad_workspace' });
  const pool = adminPool();
  if (!pool) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return json(res, 200, await costOfActions(pool, days, wsRaw || null));
});
