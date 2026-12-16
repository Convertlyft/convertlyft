import { AdminStoreUnavailable, adminPool, audit, inTransaction } from './admin-store.mjs';

/**
 * The Admin › Calibration tab's statements (CVL-388 S12b), as cvl_admin. Reads the calibration loop (0477): the
 * items waiting for a person (a dispute between the two checkers, a claim the code check cannot read, or an
 * agreed row picked for the human-confirmed share) and each group's newest floor. One write: a person's label
 * on ONE item, which becomes its label (source 'human'), audited in admin_audit in the same transaction.
 * The floors move at the next weekly run (scripts/insight/jev-calibrate.ts), never from here.
 */

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

/** The closed label set: claim_calibration's check constraints (0477) and do-line.ts ClaimLabel. */
export const CLAIM_LABELS = Object.freeze(['supported', 'contradicted', 'not_in_facts', 'unclear']);
export const QUEUE_LIMIT = 100;

/**
 * CVL-945 (owner, 16 Nov): "today's versions" are those of the newest claim group's floor (the weekly run fits only
 * today's); a waiting row on other versions feeds no floor, so it comes after today's and is marked old. None is old
 * before any claim group is calibrated. An advice sentence (a row the code check cannot read) waits for no one.
 */
const WAITING = `with cur as (select jev_version, word_model, prompt_version, playbook_version, facts_version from jev_floors
                   where kind not like 'brief:%' order by calibrated_at desc limit 1),
  waiting as (select k.*, (exists (select 1 from cur) and not exists (select 1 from cur c where c.jev_version = k.jev_version
                and c.word_model = k.word_model and c.prompt_version = k.prompt_version and c.playbook_version = k.playbook_version
                and c.facts_version = k.facts_version)) as old_version
                from claim_calibration k
               where k.variant is null and k.human_label is null and (k.disputed or (k.human_requested and k.code_label is not null)))`;

/** What waits for a person, today's versions then disputes first; and each group's newest floor row. */
export async function readCalibration({ limit = QUEUE_LIMIT } = {}) {
  const [queue, waiting, groups] = await Promise.all([
    pool().query(
      `${WAITING}
       select k.id, k.workspace_id, w.name as workspace_name, k.claim, k.facts, k.kind, k.language, k.site_type,
              k.jev_label, k.jev_confidence, k.checker_label, k.checker_model, k.code_label, k.disputed, k.created_at, k.old_version
         from waiting k left join workspaces w on w.id = k.workspace_id
        order by k.old_version, k.disputed desc, k.created_at, k.id
        limit $1`, [limit]),
    pool().query(
      `${WAITING}
       select count(*) filter (where disputed)::int as disputes, count(*)::int as waiting, count(*) filter (where old_version)::int as old
         from waiting`),
    pool().query(
      `select distinct on (kind, language, site_type) kind, language, site_type, floor, shown, wrong, upper95, target,
              human_confirmed, live, reason, jev_version, word_model, prompt_version, playbook_version, facts_version, calibrated_at
         from jev_floors order by kind, language, site_type, calibrated_at desc`),
  ]);
  return { queue: queue.rows, counts: waiting.rows[0], groups: groups.rows };
}

/** A person's label on one item. Null when there is no such real item. `label` is one of CLAIM_LABELS. */
export async function setLabel({ id, label, session, ip, userAgent }) {
  return inTransaction(async (c) => {
    const { rows } = await c.query(`select label, human_label from claim_calibration where id = $1 and variant is null for update`, [id]);
    if (!rows[0]) return null;
    const before = { label: rows[0].label, human_label: rows[0].human_label };
    await c.query(
      `update claim_calibration set human_label = $2, label = $2, label_source = 'human', labelled_by = $3, labelled_at = now() where id = $1`,
      [id, label, session.actorId]);
    await audit({
      actorId: session.actorId, actorEmail: session.email, action: 'admin.calibration.label',
      targetType: 'claim_calibration', targetId: String(id), before, after: { label }, ip, userAgent,
    }, c);
    return { before, after: { label } };
  });
}
