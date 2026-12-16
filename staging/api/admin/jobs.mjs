import { adminRoute, readJsonBody } from '../_lib/admin-guard.mjs';
import { listJobs, rerunCrawl } from '../_lib/admin-jobs.mjs';
import { inTransaction } from '../_lib/admin-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET  /api/admin/jobs                         tab 8: job_runs, operator_runs, seo_audit_runs
 * POST /api/admin/jobs { action: 'rerun', run_id, reason? }
 *   re-run one failed spider crawl, free to the customer (click, audited;
 *   decisions §1.2). The refund is 0259's linked 'promo' row.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'GET') return json(res, 200, await listJobs());
  const body = await readJsonBody(req);
  if (body?.action !== 'rerun') return json(res, 400, { error: 'bad_action' });
  if (!UUID.test(String(body.run_id ?? ''))) return json(res, 400, { error: 'bad_run' });
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null;
  const meta = { userAgent: req.headers?.['user-agent'] ?? null };
  const result = await inTransaction((client) => rerunCrawl(client, { runId: body.run_id, reason }, ctx, meta));
  if (!result.ok) {
    return json(res, result.status, { error: result.error, ...(result.reason ? { reason: result.reason } : {}) });
  }
  return json(res, 200, result);
}, { methods: ['GET', 'POST'] });
