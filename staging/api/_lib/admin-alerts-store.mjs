import { AdminStoreUnavailable, adminPool, audit, inTransaction } from './admin-store.mjs';

/**
 * The Alerts tab's statements (admin module A8, migration 0260), as cvl_admin.
 * Reads: each registered job's newest runs, the pg_cron runs through the
 * definer view, open incidents, recent fires, the owner's thresholds. One
 * write: a threshold, audited in the same transaction (fail closed).
 */

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

/** The thresholds the owner may set. Blank = not set = no alert; nothing ships a value. */
export const THRESHOLDS = Object.freeze([
  { key: 'platform_spend_usd_per_day', label: 'Platform vendor spend per UTC day', unit: 'USD' },
]);

/**
 * Newest two runs per job_runs job, plus the newest ok one. CVL-786: or a failed one marked partial, which did its work
 * (packages/db/src/job-registry.mjs DID_WORK_SQL, the same text; staging/tests/admin-alerts.test.mjs pins it).
 */
export async function jobRunRows(jobs) {
  const { rows } = await pool().query(
    `select j.job, r.ran_at, r.outcome, r.counts, r.detail, ok.ran_at as last_ok
       from unnest($1::text[]) as j(job)
       left join lateral (select ran_at, outcome, counts, detail from job_runs where job = j.job order by ran_at desc limit 2) r on true
       left join lateral (select ran_at from job_runs where job = j.job and (outcome = 'ok' or (outcome = 'failed' and counts->>'partial' = 'true')) order by ran_at desc limit 1) ok on true
      order by j.job, r.ran_at desc`,
    [jobs],
  );
  return rows;
}

/** Finished pg_cron runs from the definer view, newest first. */
export async function cronRunRows() {
  const { rows } = await pool().query(
    `select jobname, status, start_time from admin_private.cron_job_runs_v
      where status in ('succeeded', 'failed') order by start_time desc limit 500`);
  return rows;
}

export async function openIncidentRows() {
  const { rows } = await pool().query(
    `select id, rule, dedup_key, opened_at, notified_at, escalated_at, last_seen_at, detail
       from ops_alert_incidents where resolved_at is null order by opened_at desc limit 100`);
  return rows;
}

export async function recentFireRows(limit = 50) {
  const { rows } = await pool().query(
    `select id, at, rule, kind, delivery, message from ops_alert_fires order by at desc, id desc limit $1`, [limit]);
  return rows;
}

export async function thresholdRows() {
  const { rows } = await pool().query('select key, value::text as value, set_by, set_at from ops_alert_settings');
  return rows;
}

/** Whether A5's refund/dispute proposals exist yet (the refund_dispute hook). */
export async function moneyHookAvailable() {
  const { rows } = await pool().query(`select to_regclass('public.admin_money_proposals') is not null as ok`);
  return Boolean(rows[0]?.ok);
}

/**
 * Set (value) or clear (null) one threshold, with its admin_audit row in the
 * same transaction. Returns { before, after } as text values or null.
 */
export async function setThreshold({ key, value, session, ip, userAgent }) {
  return inTransaction(async (c) => {
    const { rows } = await c.query('select value::text as value from ops_alert_settings where key = $1 for update', [key]);
    const before = rows[0]?.value ?? null;
    if (value === null) {
      await c.query('delete from ops_alert_settings where key = $1', [key]);
    } else {
      await c.query(
        `insert into ops_alert_settings (key, value, set_by, set_at) values ($1, $2, $3, now())
         on conflict (key) do update set value = excluded.value, set_by = excluded.set_by, set_at = excluded.set_at`,
        [key, value, session.actorId]);
    }
    const after = value === null ? null : Number(value).toFixed(2);
    await audit({
      actorId: session.actorId, actorEmail: session.email, action: 'admin.alerts.threshold',
      targetType: 'alert_threshold', targetId: key, before: { value: before }, after: { value: after }, ip, userAgent,
    }, c);
    return { before, after };
  });
}
