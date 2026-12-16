import { adminRoute, readJsonBody } from '../_lib/admin-guard.mjs';
import { BRIEF_LABELS, OWNER_LABELS, listBriefJudgements, listJudgements, setBriefTruth, setTruth } from '../_lib/admin-judgements-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * The Judgements tab (bug-hardening R5): the owner grades Jev's error-owner judgements.
 *
 * GET  /api/admin/judgements[?view=all] — Jev judgements (unjudged first, then newest; `all` = newest
 *      first), each with the issue title, workspace name, predicted owner, confidence (null when Jev
 *      sent none) and truth; counts (total / judged / right / wrong) from the same table.
 * POST /api/admin/judgements { id, truth } — set the true owner on that one row. `truth` is checked
 *      against the closed owner set here, server side. Audited in admin_audit in the same transaction.
 *      No step-up: it moves no money and changes nothing a customer sees.
 * CVL-626 B3 (0520), `scope=briefs`: Jev's answers about SEO content briefs (the kind, the sentence or page asked about, the
 *      search, Jev's answer and confidence, the owner's grade). POST { scope: 'briefs', id, truth } grades one; `truth`
 *      must be one of that kind's two answers. Grading touches the judgement only, never the brief.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (v) => (v ? new Date(v).toISOString() : null);

async function view(viewName) {
  const { rows, counts } = await listJudgements({ view: viewName });
  return {
    at: new Date().toISOString(),
    view: viewName,
    labels: OWNER_LABELS,
    counts,
    rows: rows.map((r) => ({
      id: r.id, workspaceId: r.workspace_id, workspaceName: r.workspace_name ?? null, fingerprint: r.fingerprint,
      title: r.title ?? null, predicted: r.predicted, reason: r.reason ?? null, rulesVersion: r.rules_version ?? null,
      confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence),
      predictedAt: iso(r.predicted_at), truth: r.truth ?? null, truthAt: iso(r.truth_at),
    })),
  };
}

async function briefView(viewName) {
  const { rows, counts } = await listBriefJudgements({ view: viewName });
  return {
    at: new Date().toISOString(),
    scope: 'briefs',
    view: viewName,
    labels: BRIEF_LABELS,
    counts,
    rows: rows.map((r) => ({
      id: String(r.id), briefId: r.brief_id, workspaceId: r.workspace_id, workspaceName: r.workspace_name ?? null, keyword: r.keyword,
      kind: r.kind, item: r.item, predicted: r.predicted,
      confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence),
      askedAt: iso(r.created_at), truth: r.truth ?? null, truthAt: iso(r.truth_at),
    })),
  };
}

export default adminRoute(async (req, res, { session, ip }) => {
  const params = new URL(req.url ?? '/', 'http://x').searchParams;
  const viewName = params.get('view') === 'all' ? 'all' : 'unjudged';
  if (params.get('scope') === 'briefs') {
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const id = typeof body?.id === 'string' && /^[1-9][0-9]{0,17}$/.test(body.id) ? body.id : '';
      if (!id) return json(res, 400, { error: 'bad_id' });
      if (typeof body?.truth !== 'string') return json(res, 400, { error: 'bad_label' });
      const done = await setBriefTruth({ id, truth: body.truth, session, ip, userAgent: req.headers?.['user-agent'] ?? null });
      if (done === 'bad_label') return json(res, 400, { error: 'bad_label' });
      if (!done) return json(res, 404, { error: 'not_found' });
    }
    return json(res, 200, await briefView(viewName));
  }
  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    const id = typeof body?.id === 'string' ? body.id : '';
    if (!UUID.test(id)) return json(res, 400, { error: 'bad_id' });
    if (!OWNER_LABELS.includes(body?.truth)) return json(res, 400, { error: 'bad_label' });
    const done = await setTruth({ id, truth: body.truth, session, ip, userAgent: req.headers?.['user-agent'] ?? null });
    if (!done) return json(res, 404, { error: 'not_found' });
  }
  return json(res, 200, await view(viewName));
}, { methods: ['GET', 'POST'] });
