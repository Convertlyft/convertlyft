import { adminRoute } from '../_lib/admin-guard.mjs';
import { askTurnTrail } from '../_lib/admin-ops-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/ask-turn?turn=<uuid> — one runner turn's full research trail (CVL-652, Ask S8; the "One answer" view
 * and the kill-test harness's trail read). Through the one admin guard, so the admin host on production, a session
 * with TOTP, GET only. G6/G7: the research trail is admin-only; it carries the steps as stored and the turn's
 * vendor_calls rows, and no member identity (0551 ask_turn_trail selects none).
 *
 *   200 { turn, steps, calls }   steps [] = the turn ran no step yet; calls [] = no model or Jev call was metered
 *   400 bad_turn                 not a uuid
 *   404 no_such_turn             no runner turn with that id (a Chat turn is not one)
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default adminRoute(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  const turn = url.searchParams.get('turn') ?? '';
  if (!UUID.test(turn)) return json(res, 400, { error: 'bad_turn' });
  const trail = await askTurnTrail(turn.toLowerCase());
  if (trail === null) return json(res, 404, { error: 'no_such_turn' });
  return json(res, 200, { source: 'admin_private.ask_turn_trail (0551)', ...trail });
});
