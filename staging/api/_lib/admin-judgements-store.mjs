import { AdminStoreUnavailable, adminPool, audit, inTransaction } from './admin-store.mjs';

/**
 * The Judgements tab's statements (bug-hardening R5), as cvl_admin. Reads Jev's error-owner
 * judgements (error_owner_predictions, source = 'jev') with the issue's title and the workspace's
 * name; one write: `truth` on ONE prediction row, audited in admin_audit in the same transaction
 * (fail closed).
 *
 * WHY NOT error-triage.ts answerIssueOwner. That is the customer's own answer: it rewrites
 * issue_groups.owner, closes every open prediction of the issue and may teach a global signature.
 * An admin judgement grades Jev only, so it touches the graded row and nothing a customer sees.
 */

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

/** The closed owner set — issue_groups_owner_check (0174) and error-owner.ts ErrorOwner. A test pins it to the constraint. */
export const OWNER_LABELS = Object.freeze(['yours', 'apps', 'platform', 'unknown', 'ours', 'browser', 'network']);

export const LIST_LIMIT = 200;

/**
 * Jev judgements, newest first; `unjudged` (the default) puts the ones with no truth on top.
 * Counts are over every Jev row, not only the listed ones.
 */
export async function listJudgements({ view = 'unjudged', limit = LIST_LIMIT } = {}) {
  const order = view === 'all' ? 'p.predicted_at desc, p.id' : '(p.truth is null) desc, p.predicted_at desc, p.id';
  const [list, counts] = await Promise.all([
    pool().query(
      // CVL-846 S42 (owner 8 Nov): graded blind. A row shows Jev's guess, its confidence and its reason only once its
      // truth is set, so the person grading cannot be led by them.
      `select p.id, p.workspace_id, w.name as workspace_name, p.fingerprint, g.title,
              case when p.truth is null then null else p.predicted end as predicted,
              case when p.truth is null then null else p.reason end as reason,
              p.rules_version, case when p.truth is null then null else p.confidence end as confidence,
              p.predicted_at, p.truth, p.truth_at
         from error_owner_predictions p
         left join workspaces w on w.id = p.workspace_id
         left join issue_groups g on g.workspace_id = p.workspace_id and g.fingerprint = p.fingerprint
        where p.source = 'jev'
        order by ${order}
        limit $1`, [limit]),
    pool().query(
      `select count(*)::int as total,
              count(*) filter (where truth is not null)::int as judged,
              count(*) filter (where truth = predicted)::int as right,
              count(*) filter (where truth is not null and truth <> predicted)::int as wrong
         from error_owner_predictions where source = 'jev'`),
  ]);
  return { rows: list.rows, counts: counts.rows[0] };
}

/**
 * Set the true owner on one Jev prediction. Returns null when there is no such Jev row.
 * `truth` must already be one of OWNER_LABELS (the route checks it).
 *
 * CVL-779 item 2 (owner decision 30 Oct, 0562): the grade also corrects the graded issue's label (owner, owner_source
 * 'judged', owner_reason 'judged'), the one issue of that prediction and those three columns only, in this audited
 * transaction. A site owner's own answer (owner_source 'owner') is never overwritten; the grade still scores Jev.
 */
export async function setTruth({ id, truth, session, ip, userAgent }) {
  return inTransaction(async (c) => {
    const { rows } = await c.query(
      `select truth, predicted, workspace_id, fingerprint from error_owner_predictions where id = $1 and source = 'jev' for update`, [id]);
    if (!rows[0]) return null;
    const { workspace_id: ws, fingerprint: fp } = rows[0];
    const { rows: labels } = await c.query(
      `select owner, owner_source from issue_groups where workspace_id = $1 and fingerprint = $2 for update`, [ws, fp]);
    const label = labels[0] ? { owner: labels[0].owner, owner_source: labels[0].owner_source } : null;
    const before = { truth: rows[0].truth, predicted: rows[0].predicted, ...(label ? { label } : {}) };
    await c.query(
      `update error_owner_predictions set truth = $2, truth_at = now(), truth_by = $3 where id = $1`,
      [id, truth, session.actorId]);
    let labelAfter = label;
    if (label && label.owner_source === 'owner') {
      labelAfter = { ...label, kept: 'the site owner answered' };
    } else if (label) {
      await c.query(
        `update issue_groups set owner = $3, owner_source = 'judged', owner_reason = 'judged'
          where workspace_id = $1 and fingerprint = $2 and owner_source <> 'owner'`,
        [ws, fp, truth]);
      labelAfter = { owner: truth, owner_source: 'judged' };
    }
    const after = { truth, ...(labelAfter ? { label: labelAfter } : {}) };
    await audit({
      actorId: session.actorId, actorEmail: session.email, action: 'admin.judgements.truth',
      targetType: 'error_owner_prediction', targetId: id, before, after, ip, userAgent,
    }, c);
    return { before, after };
  });
}

// ------------------------------------------------------------------------------------- brief judgements ---
// CVL-626 B3 (0520): Jev's verdicts on SEO content briefs. The owner grades each answer Jev gave (an unsure one has
// nothing to grade); the weekly calibration fits a floor per kind from these grades, and nothing acts on a kind until
// it is live. Grading touches seo_brief_judgements.truth only, never the brief.

/** The brief kinds and their closed answers: 0520's seo_brief_judgements_labels check (a test pins them equal). */
export const BRIEF_LABELS = Object.freeze({
  'brief:blank': Object.freeze(['real_gap', 'false_blank']),
  'brief:fabrication': Object.freeze(['supported', 'unsupported']),
  'brief:competitor': Object.freeze(['competitor', 'not_competitor']),
});

/** Jev's answered brief questions, newest first; `unjudged` (the default) puts the ungraded ones on top. */
export async function listBriefJudgements({ view = 'unjudged', limit = LIST_LIMIT } = {}) {
  const order = view === 'all' ? 'j.created_at desc, j.id desc' : '(j.truth is null) desc, j.created_at desc, j.id desc';
  const [list, counts] = await Promise.all([
    pool().query(
      `select j.id, j.brief_id, j.workspace_id, w.name as workspace_name, j.keyword, j.kind, j.item, j.predicted,
              j.confidence, j.created_at, j.truth, j.truth_at
         from seo_brief_judgements j
         left join workspaces w on w.id = j.workspace_id
        where j.predicted is not null
        order by ${order}
        limit $1`, [limit]),
    pool().query(
      `select count(*)::int as total,
              count(*) filter (where truth is not null)::int as judged,
              count(*) filter (where truth = predicted)::int as right,
              count(*) filter (where truth is not null and truth <> predicted)::int as wrong
         from seo_brief_judgements where predicted is not null`),
  ]);
  return { rows: list.rows, counts: counts.rows[0] };
}

/**
 * Grade one of Jev's brief answers. Null when there is no such answered row, 'bad_label' when `truth` is not one of
 * that row's kind's answers. Audited in admin_audit in the same transaction (fail closed).
 */
export async function setBriefTruth({ id, truth, session, ip, userAgent }) {
  return inTransaction(async (c) => {
    const { rows } = await c.query(
      `select kind, truth, predicted from seo_brief_judgements where id = $1 and predicted is not null for update`, [id]);
    if (!rows[0]) return null;
    if (!(BRIEF_LABELS[rows[0].kind] ?? []).includes(truth)) return 'bad_label';
    const before = { truth: rows[0].truth, predicted: rows[0].predicted };
    await c.query(`update seo_brief_judgements set truth = $2, truth_at = now(), truth_by = $3 where id = $1`, [id, truth, session.actorId]);
    await audit({
      actorId: session.actorId, actorEmail: session.email, action: 'admin.judgements.brief_truth',
      targetType: 'seo_brief_judgement', targetId: String(id), before, after: { truth }, ip, userAgent,
    }, c);
    return { before, after: { truth } };
  });
}
