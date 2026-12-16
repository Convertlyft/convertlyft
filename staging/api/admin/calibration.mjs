import { adminRoute, readJsonBody } from '../_lib/admin-guard.mjs';
import { CLAIM_LABELS, readCalibration, setLabel } from '../_lib/admin-calibration-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * The Calibration tab (CVL-388 S12b): the owner's weekly review of the Do-line calibration loop.
 *
 * GET  /api/admin/calibration — the items waiting for a person (disputes first), and per group (claim kind ×
 *      language × site type) its newest floor: shown, wrong, the wrong rate's 95% bound against its target,
 *      and whether owners read the worded line (live) or the playbook line, with why.
 * POST /api/admin/calibration { id, label } — a person's label on that one item, checked against the closed set here,
 *      server side; audited. No step-up: it moves no money and changes nothing a customer sees until the
 *      next weekly run re-fits the floors.
 */
const iso = (v) => (v ? new Date(v).toISOString() : null);
const num = (v) => (v === null || v === undefined ? null : Number(v));

async function view() {
  const { queue, counts, groups } = await readCalibration();
  return {
    at: new Date().toISOString(),
    labels: CLAIM_LABELS,
    counts,
    queue: queue.map((r) => ({
      id: Number(r.id), workspaceName: r.workspace_name ?? null, claim: r.claim, facts: r.facts, kind: r.kind,
      language: r.language ?? null, siteType: r.site_type ?? null, answerLabel: r.jev_label ?? null, answerConfidence: num(r.jev_confidence),
      checkerLabel: r.checker_label ?? null, checkerModel: r.checker_model ?? null, codeLabel: r.code_label ?? null,
      disputed: r.disputed === true, oldVersion: r.old_version === true, createdAt: iso(r.created_at),
    })),
    groups: groups.map((g) => ({
      kind: g.kind, language: g.language, siteType: g.site_type, floor: num(g.floor), shown: g.shown, wrong: g.wrong,
      upper95: num(g.upper95), target: num(g.target), humanConfirmed: g.human_confirmed, live: g.live === true, reason: g.reason ?? null,
      versions: { check: g.jev_version, wordModel: g.word_model, prompt: g.prompt_version, playbook: g.playbook_version, facts: g.facts_version },
      calibratedAt: iso(g.calibrated_at),
    })),
  };
}

export default adminRoute(async (req, res, { session, ip }) => {
  if (req.method === 'POST') {
    const body = await readJsonBody(req);
    const id = body?.id;
    if (!Number.isSafeInteger(id) || id <= 0) return json(res, 400, { error: 'bad_id' });
    if (!CLAIM_LABELS.includes(body?.label)) return json(res, 400, { error: 'bad_label' });
    const done = await setLabel({ id, label: body.label, session, ip, userAgent: req.headers?.['user-agent'] ?? null });
    if (!done) return json(res, 404, { error: 'not_found' });
  }
  return json(res, 200, await view());
}, { methods: ['GET', 'POST'] });
