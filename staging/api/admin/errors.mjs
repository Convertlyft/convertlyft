import { adminRoute } from '../_lib/admin-guard.mjs';
import { WINDOW_DAYS, errorsTab, windowDays } from '../_lib/admin-ops-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/errors?days=7&kind=&service=&q= — tab 7, Errors & API
 * (decisions §1.1, §9, §7 api_audit, C). platform_errors last seen in the
 * window (rail counts for the whole window, rows filtered), and api_audit:
 * raw for the days it still holds (90), its daily rollup before that. Read only.
 */
export default adminRoute(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  const days = windowDays(url.searchParams.get('days'));
  if (days === null) return json(res, 400, { error: 'bad_window', allowed: WINDOW_DAYS });
  const body = await errorsTab(days, {
    kind: url.searchParams.get('kind'),
    service: url.searchParams.get('service'),
    text: url.searchParams.get('q'),
  });
  return json(res, 200, body);
});
